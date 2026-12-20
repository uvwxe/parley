// Regressions for the three gaps left open after the 2.2.0 review: invites with no recorded maker,
// the shared overflow rate counter, and agent connections to a deleted room.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createServer, rateNetwork } from '../src/server.js';
import { createStore } from '../src/store.js';

function tempStore(limits = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-gaps-'));
  const store = createStore({ dataFile: path.join(dir, 'rooms.json'), limits });
  return { store, done: () => { store.close?.(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

async function startRelay(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-gaps-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json'), ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    server,
    base: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function roomWithAdmin(store) {
  const created = store.createRoom({ name: 'Gaps' });
  const owner = store.join(created.code, { name: 'owner', kind: 'human', token: created.ownerKey });
  const knock = store.join(created.code, { name: 'pat', kind: 'human' });
  store.decide(created.code, owner.token, knock.member.id, { action: 'admit' });
  store.decide(created.code, owner.token, knock.member.id, { action: 'promote' });
  return { code: created.code, owner, admin: knock };
}

function addLegacyInvite(store, code, name) {
  // What a relay older than 2.2.0 saved: an invite with no maker on record.
  store.room(code).invites.push({
    name,
    client: 'agent',
    tokenHash: 'a'.repeat(64),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    createdBy: null,
  });
}

test('demoting an admin also drops invites that have no maker on record', () => {
  const { store, done } = tempStore();
  try {
    const { code, owner, admin } = roomWithAdmin(store);
    addLegacyInvite(store, code, 'old-seat');
    store.createInvite(code, owner.token, { name: 'owner-seat', client: 'codex' });
    store.decide(code, owner.token, admin.member.id, { action: 'demote' });
    const names = store.room(code).invites.map((invite) => invite.name);
    assert.deepEqual(names, ['owner-seat']);
  } finally {
    done();
  }
});

test('removing an admin drops makerless invites; removing a plain member does not', () => {
  const { store, done } = tempStore();
  try {
    const { code, owner, admin } = roomWithAdmin(store);
    const knock = store.join(code, { name: 'drifter', kind: 'human' });
    addLegacyInvite(store, code, 'old-seat');
    store.decide(code, owner.token, knock.member.id, { action: 'deny' });
    assert.deepEqual(store.room(code).invites.map((invite) => invite.name), ['old-seat']);
    store.decide(code, owner.token, admin.member.id, { action: 'remove' });
    assert.deepEqual(store.room(code).invites, []);
  } finally {
    done();
  }
});

test('dropping an admin also removes invites with empty or missing createdBy', () => {
  const { store, done } = tempStore();
  try {
    const { code, owner, admin } = roomWithAdmin(store);
    store.createInvite(code, owner.token, { name: 'owner-seat', client: 'codex' });
    const base = {
      client: 'agent',
      tokenHash: 'b'.repeat(64),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
    store.room(code).invites.push(
      { name: 'empty-maker', ...base, createdBy: '' },
      { name: 'missing-maker', ...base },
    );
    store.decide(code, owner.token, admin.member.id, { action: 'demote' });
    assert.deepEqual(store.room(code).invites.map((invite) => invite.name), ['owner-seat']);
  } finally {
    done();
  }
});

test('rateNetwork groups addresses by /24 and /48', () => {
  assert.equal(rateNetwork('203.0.113.77'), '203.0.113.0/24');
  assert.equal(rateNetwork('::ffff:203.0.113.77'), '203.0.113.0/24');
  assert.equal(rateNetwork('2001:db8:abcd:12::1'), '2001:db8:abcd::/48');
  assert.equal(rateNetwork('2001:0db8:0000:0001::'), '2001:db8:0::/48');
  assert.equal(rateNetwork('::1'), '0:0:0::/48');
  assert.equal(rateNetwork('internal'), 'internal');
  assert.equal(rateNetwork(''), 'unknown');
});

test('rateNetwork groups already /64-grouped IPv6 strings into their /48', () => {
  assert.equal(rateNetwork('2001:db8:abcd:12::/64'), '2001:db8:abcd::/48');
  assert.equal(rateNetwork('2001:0db8:abcd:0012::/64'), '2001:db8:abcd::/48');
  assert.equal(rateNetwork('0:0:0:0::/64'), '0:0:0::/48');
  assert.equal(rateNetwork('fe80::1%eth0/64'), 'fe80:0:0::/48');
  assert.equal(rateNetwork('fe80::1/64%eth0'), 'fe80:0:0::/48');
  assert.equal(rateNetwork('203.0.113.0/24'), '203.0.113.0/24');
});

test('with a full rate table, one flooding network cannot use up a newcomer elsewhere', async (t) => {
  const relay = await startRelay({
    limits: { maxRateEntries: 2, readsPerMinute: 2 },
    trustProxy: '1',
  });
  t.after(() => relay.close());
  const read = (ip) => fetch(`${relay.base}/api/rooms/ZZZZZZZZ`, { headers: { 'x-forwarded-for': ip } });
  await read('192.0.2.1');
  await read('192.0.2.2');
  assert.equal(relay.server.rate.size, 2);
  // Readers past the full table are counted per /24 with 20x the limit (40 here).
  let limited = 0;
  for (let i = 0; i < 45; i += 1) {
    const response = await read(`198.51.100.${10 + i}`);
    if (response.status === 429) limited += 1;
  }
  assert.ok(limited >= 5, `flooding network limited ${limited} times`);
  const other = await read('203.0.113.5');
  assert.notEqual(other.status, 429);
  assert.equal(relay.server.rate.size, 2, 'live counters stay');
});

test('when even the network table is full, the rest share one counter', async (t) => {
  const relay = await startRelay({
    limits: { maxRateEntries: 1, maxRateOverflowEntries: 2, readsPerMinute: 1000 },
    trustProxy: '1',
  });
  t.after(() => relay.close());
  for (const ip of ['192.0.2.1', '198.51.100.1', '203.0.113.1', '100.64.0.1', '100.65.0.1']) {
    await fetch(`${relay.base}/api/rooms/ZZZZZZZZ`, { headers: { 'x-forwarded-for': ip } });
  }
  const keys = [...relay.server.rateOverflow.keys()];
  assert.ok(keys.some((key) => key.endsWith(':overflow')), keys.join(','));
  assert.ok(keys.length <= 3, keys.join(','));
});

test('IPv6 clients in different /64s of the same /48 share one overflow counter', async (t) => {
  const relay = await startRelay({
    limits: { maxRateEntries: 1, readsPerMinute: 2 },
    trustProxy: '1',
  });
  t.after(() => relay.close());
  const read = (ip) => fetch(`${relay.base}/api/rooms/ZZZZZZZZ`, { headers: { 'x-forwarded-for': ip } });
  await read('192.0.2.1');
  assert.equal(relay.server.rate.size, 1);
  // 20x the read limit is 40 per /48, spread over 45 distinct /64s inside 2001:db8:abcd::/48.
  let limited = 0;
  for (let i = 0; i < 45; i += 1) {
    const response = await read(`2001:db8:abcd:${(i + 1).toString(16)}::1`);
    if (response.status === 429) limited += 1;
  }
  assert.equal(limited, 5);
  const keys = [...relay.server.rateOverflow.keys()];
  assert.ok(keys.includes('read:2001:db8:abcd::/48'), keys.join(','));
  // A newcomer from another /48 still gets its own allowance.
  const other = await read('2001:db8:ffff:1::1');
  assert.notEqual(other.status, 429);
  assert.ok(relay.server.rateOverflow.has('read:2001:db8:ffff::/48'));
});

test('per-network room creation in overflow is capped at 4x, not 20x', async (t) => {
  const relay = await startRelay({
    limits: { maxRateEntries: 2, createPerHour: 1, createPerDay: 1000 },
    trustProxy: '1',
  });
  t.after(() => relay.close());
  const create = (ip, index) =>
    fetch(`${relay.base}/api/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: JSON.stringify({ name: `Net ${index}` }),
    });
  // First address fills the main table with its create and createDay counters.
  assert.equal((await create('192.0.2.1', 'seed')).status, 201);
  assert.equal(relay.server.rate.size, 2);
  const statuses = [];
  for (let i = 0; i < 6; i += 1) {
    const response = await create(`198.51.100.${10 + i}`, i);
    statuses.push(response.status);
  }
  // 4x the hourly create limit of 1 is 4, rather than 20.
  assert.deepEqual(statuses, [201, 201, 201, 201, 429, 429]);
  assert.ok(relay.server.rateOverflow.has('create:198.51.100.0/24'));
});

test('removing one member closes that agent connection and leaves teammates connected', async (t) => {
  const relay = await startRelay();
  const clients = [];
  t.after(async () => {
    for (const client of clients) await client.close().catch(() => {});
    await relay.close();
  });
  const post = async (pathName, body, token) => {
    const response = await fetch(`${relay.base}${pathName}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const created = await post('/api/rooms', { name: 'Squad' });
  const { code, ownerKey } = created.body;
  const host = await post(`/api/rooms/${code}/join`, { name: 'host', kind: 'human', token: ownerKey });
  for (const name of ['alpha', 'beta']) {
    const invite = await post(`/api/rooms/${code}/invites`, { name, client: 'codex' }, host.body.token);
    const transport = new StreamableHTTPClientTransport(
      new URL(`${relay.base}/mcp?room=${code}&name=${name}&client=codex`),
      { requestInit: { headers: { authorization: `Bearer ${invite.body.key}` } } },
    );
    const client = new Client({ name: `gaps-${name}`, version: '1.0.0' });
    clients.push(client);
    await client.connect(transport);
    await client.callTool({ name: 'parley_room', arguments: {} });
  }
  assert.equal(relay.server.sessions.size, 2);
  const members = relay.server.store.room(code).members;
  const alpha = members.find((member) => member.name === 'alpha');
  const beta = members.find((member) => member.name === 'beta');
  assert.ok(alpha && beta, JSON.stringify(members.map((member) => member.name)));
  const removed = await post(`/api/rooms/${code}/members/${alpha.id}`, { action: 'remove' }, host.body.token);
  assert.equal(removed.status, 200);
  assert.equal(relay.server.sessions.size, 1);
  const [remaining] = [...relay.server.sessions.values()];
  assert.equal(remaining.bridge.memberId, beta.id);
  assert.equal(String(remaining.bridge.roomCode).toUpperCase(), code);
  const stillWorks = await clients[1].callTool({ name: 'parley_room', arguments: {} });
  assert.ok(!stillWorks.isError);
});

test('sweeping an expired room wakes open long-polls and marks the backup due', async () => {
  const { store, done } = tempStore({ roomTtlMs: 1000 });
  try {
    const created = store.createRoom({ name: 'Old' });
    const room = store.room(created.code);
    room.lastActivity = new Date(Date.now() - 60_000).toISOString();
    const pending = store.waitForEvents(created.code, room.seq, 60_000);
    assert.equal(store.sweepInactive(), 1);
    assert.equal(store.backupDue, true);
    let timer;
    const guard = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('long-poll waiter was not cancelled')), 1000);
    });
    const events = await Promise.race([pending, guard]);
    clearTimeout(timer);
    assert.deepEqual(events, []);
  } finally {
    done();
  }
});

test('deleting a room closes agent connections to it and leaves other rooms alone', async (t) => {
  const relay = await startRelay();
  const clients = [];
  t.after(async () => {
    for (const client of clients) await client.close().catch(() => {});
    await relay.close();
  });
  const post = async (pathName, body, token, method = 'POST') => {
    const response = await fetch(`${relay.base}${pathName}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const setUp = async (name) => {
    const created = await post('/api/rooms', { name });
    const { code, ownerKey } = created.body;
    const host = await post(`/api/rooms/${code}/join`, { name: 'host', kind: 'human', token: ownerKey });
    const key = (await post(`/api/rooms/${code}/invites`, { name: 'bot', client: 'codex' }, host.body.token)).body.key;
    const transport = new StreamableHTTPClientTransport(
      new URL(`${relay.base}/mcp?room=${code}&name=bot&client=codex`),
      { requestInit: { headers: { authorization: `Bearer ${key}` } } },
    );
    const client = new Client({ name: `gaps-${name}`, version: '1.0.0' });
    clients.push(client);
    await client.connect(transport);
    await client.callTool({ name: 'parley_room', arguments: {} });
    return { code, hostToken: host.body.token };
  };
  const doomed = await setUp('doomed');
  const kept = await setUp('kept');
  assert.equal(relay.server.sessions.size, 2);
  const deleted = await post(`/api/rooms/${doomed.code}`, { confirm: doomed.code }, doomed.hostToken, 'DELETE');
  assert.equal(deleted.status, 200);
  const rooms = [...relay.server.sessions.values()].map((entry) => entry.bridge.roomCode);
  assert.deepEqual(rooms, [kept.code]);
});

test('an expired room ends its agent connections the same way', () => {
  const { store, done } = tempStore({ roomTtlMs: 1000 });
  try {
    const seen = [];
    store.onRoomDeleted((code) => seen.push(code));
    const created = store.createRoom({ name: 'Old' });
    store.room(created.code).lastActivity = new Date(Date.now() - 60_000).toISOString();
    assert.equal(store.sweepInactive(), 1);
    assert.deepEqual(seen, [created.code]);
  } finally {
    done();
  }
});
