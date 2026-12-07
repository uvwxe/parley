import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../src/server.js';
import { createStore } from '../src/store.js';

async function startRelay(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-roles-'));
  const dataFile = path.join(dir, 'rooms.json');
  const server = createServer({ dataFile, ...options });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    server,
    dataFile,
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections?.();
      });
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function call(base, pathname, { method = 'GET', token, body, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (token !== undefined) requestHeaders.authorization = `Bearer ${token}`;
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  const response = await fetch(base + pathname, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, body: json, text };
}

const post = (base, pathname, body, token) => call(base, pathname, { method: 'POST', token, body });

// Room with a human owner; helpers to knock, invite and add agents.
async function makeRoom(base) {
  const created = await post(base, '/api/rooms', { name: 'Roles' });
  assert.equal(created.status, 201);
  const code = created.body.code;
  const host = await post(base, `/api/rooms/${code}/join`, {
    name: 'host',
    kind: 'human',
    token: created.body.ownerKey,
  });
  assert.equal(host.status, 200);
  assert.equal(host.body.member.role, 'owner');
  const invite = async (name, client = 'claude-code') => {
    const made = await post(base, `/api/rooms/${code}/invites`, { name, client }, host.body.token);
    assert.equal(made.status, 201);
    return made.body;
  };
  const addAgent = async (name) => {
    const { key } = await invite(name);
    const joined = await post(base, `/api/rooms/${code}/join`, { name, kind: 'agent', token: key });
    assert.equal(joined.status, 200);
    return { ...joined.body, key };
  };
  const knock = (name, kind = 'human') =>
    post(base, `/api/rooms/${code}/join`, { name, kind });
  return { code, host: host.body, ownerKey: created.body.ownerKey, invite, addAgent, knock };
}

test('an admitted human knock is a plain member, not an admin', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host, knock } = await makeRoom(relay.base);

  const eve = await knock('eve');
  assert.equal(eve.status, 202);
  assert.equal(eve.body.pending, true);

  const admitted = await post(
    relay.base,
    `/api/rooms/${code}/members/${eve.body.member.id}`,
    { action: 'admit' },
    host.token,
  );
  assert.equal(admitted.status, 200);
  assert.equal(admitted.body.member.role, 'member');

  for (const [body, suffix] of [
    [{ name: 'x' }, '/invites'],
    [{ locked: true }, '/lock'],
  ]) {
    const res = await post(relay.base, `/api/rooms/${code}${suffix}`, body, eve.body.token);
    assert.equal(res.status, 403, suffix);
    assert.equal(res.body.error, 'forbidden');
  }

  const frank = await knock('frank');
  const admit = await post(
    relay.base,
    `/api/rooms/${code}/members/${frank.body.member.id}`,
    { action: 'admit' },
    eve.body.token,
  );
  assert.equal(admit.status, 403);
  assert.equal(admit.body.error, 'forbidden');
});

test('a promoted member can admit, lock and invite but not own owner-only actions', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host, knock } = await makeRoom(relay.base);

  const eve = await knock('eve');
  await post(relay.base, `/api/rooms/${code}/members/${eve.body.member.id}`, { action: 'admit' }, host.token);
  const promoted = await post(
    relay.base,
    `/api/rooms/${code}/members/${eve.body.member.id}`,
    { action: 'promote' },
    host.token,
  );
  assert.equal(promoted.status, 200);
  assert.equal(promoted.body.member.role, 'admin');

  // Admin powers.
  const made = await post(relay.base, `/api/rooms/${code}/invites`, { name: 'gadget' }, eve.body.token);
  assert.equal(made.status, 201);
  const frank = await knock('frank');
  const admit = await post(
    relay.base,
    `/api/rooms/${code}/members/${frank.body.member.id}`,
    { action: 'admit' },
    eve.body.token,
  );
  assert.equal(admit.status, 200);
  const locked = await post(relay.base, `/api/rooms/${code}/lock`, { locked: true }, eve.body.token);
  assert.equal(locked.status, 200);

  // Owner-only actions stay refused.
  const repo = await post(
    relay.base,
    `/api/rooms/${code}/settings`,
    { repo: 'https://github.com/a/b.git' },
    eve.body.token,
  );
  assert.equal(repo.status, 403);
  assert.equal(repo.body.error, 'forbidden');

  const promoteOther = await post(
    relay.base,
    `/api/rooms/${code}/members/${frank.body.member.id}`,
    { action: 'promote' },
    eve.body.token,
  );
  assert.equal(promoteOther.status, 403);
  assert.equal(promoteOther.body.error, 'forbidden');

  // An admin cannot remove another admin; only the owner can.
  await post(relay.base, `/api/rooms/${code}/members/${frank.body.member.id}`, { action: 'promote' }, host.token);
  const removeByAdmin = await post(
    relay.base,
    `/api/rooms/${code}/members/${frank.body.member.id}`,
    { action: 'remove' },
    eve.body.token,
  );
  assert.equal(removeByAdmin.status, 403);
  assert.equal(removeByAdmin.body.error, 'forbidden');
  const removeByOwner = await post(
    relay.base,
    `/api/rooms/${code}/members/${frank.body.member.id}`,
    { action: 'remove' },
    host.token,
  );
  assert.equal(removeByOwner.status, 200);
  assert.equal(removeByOwner.body.removed, true);
});

test('demote revokes admin powers', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host, knock } = await makeRoom(relay.base);

  const eve = await knock('eve');
  await post(relay.base, `/api/rooms/${code}/members/${eve.body.member.id}`, { action: 'admit' }, host.token);
  await post(relay.base, `/api/rooms/${code}/members/${eve.body.member.id}`, { action: 'promote' }, host.token);

  const demoted = await post(
    relay.base,
    `/api/rooms/${code}/members/${eve.body.member.id}`,
    { action: 'demote' },
    host.token,
  );
  assert.equal(demoted.status, 200);
  assert.equal(demoted.body.member.role, 'member');

  const made = await post(relay.base, `/api/rooms/${code}/invites`, { name: 'x' }, eve.body.token);
  assert.equal(made.status, 403);
  assert.equal(made.body.error, 'forbidden');
});

test('an agent member cannot be promoted', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host, addAgent } = await makeRoom(relay.base);

  const agent = await addAgent('bot');
  const promoted = await post(
    relay.base,
    `/api/rooms/${code}/members/${agent.member.id}`,
    { action: 'promote' },
    host.token,
  );
  assert.equal(promoted.status, 400);
  assert.equal(promoted.body.error, 'cannot_promote');
});

test('a non-owner admin cannot promote', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host, knock } = await makeRoom(relay.base);

  const eve = await knock('eve');
  await post(relay.base, `/api/rooms/${code}/members/${eve.body.member.id}`, { action: 'admit' }, host.token);
  await post(relay.base, `/api/rooms/${code}/members/${eve.body.member.id}`, { action: 'promote' }, host.token);

  const frank = await knock('frank');
  await post(relay.base, `/api/rooms/${code}/members/${frank.body.member.id}`, { action: 'admit' }, host.token);

  const res = await post(
    relay.base,
    `/api/rooms/${code}/members/${frank.body.member.id}`,
    { action: 'promote' },
    eve.body.token,
  );
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'forbidden');
});

test('creating a room returns no seatKey', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());

  const res = await post(relay.base, '/api/rooms', { name: 'NoSeat', seat: 'agent', client: 'claude' });
  assert.equal(res.status, 201);
  assert.equal(res.body.seatKey, undefined);
  assert.ok(res.body.ownerKey);
});

test('ownerKey has no expiry: persisted without a deadline and still claims', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());

  const created = await post(relay.base, '/api/rooms', { name: 'NoExpiry' });
  assert.equal(created.status, 201);
  const { code, ownerKey } = created.body;

  relay.server.store.flush();
  const data = JSON.parse(fs.readFileSync(relay.dataFile, 'utf8'));
  const room = data.rooms.find((candidate) => candidate.code === code);
  assert.ok(room);
  assert.equal('ownerKeyExpiresAt' in room, false);
  assert.equal(typeof room.ownerKeyHash, 'string');

  const host = await post(relay.base, `/api/rooms/${code}/join`, {
    name: 'host',
    kind: 'human',
    token: ownerKey,
  });
  assert.equal(host.status, 200);
  assert.equal(host.body.member.role, 'owner');
});

test('a member or seat name with a line break is refused', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host } = await makeRoom(relay.base);

  const joined = await post(relay.base, `/api/rooms/${code}/join`, { name: 'a\nb', kind: 'human' });
  assert.equal(joined.status, 400);
  assert.equal(joined.body.error, 'invalid_name');

  const invited = await post(relay.base, `/api/rooms/${code}/invites`, { name: 'a\nb' }, host.token);
  assert.equal(invited.status, 400);
  assert.equal(invited.body.error, 'invalid_name');
});

test('a status line is stored as single-line text', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host } = await makeRoom(relay.base);

  const res = await post(relay.base, `/api/rooms/${code}/status`, { status: 'line one\r\nline two' }, host.token);
  assert.equal(res.status, 200);
  assert.equal(res.body.member.status, 'line one line two');
});

test('a persisted member with a format character in their name still reconnects via join', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-roles-'));
  const dataFile = path.join(dir, 'rooms.json');
  const token = 'a'.repeat(32);
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const ts = new Date().toISOString();
  const name = 'Ana \u200D'; // a zero-width joiner (format char) accepted by an older release
  fs.writeFileSync(
    dataFile,
    JSON.stringify({
      rooms: [
        {
          code: 'ABCDEFGH',
          name: 'old',
          createdAt: ts,
          lastActivity: ts,
          members: [
            {
              id: 'h1',
              name,
              kind: 'human',
              client: 'web',
              role: 'owner',
              state: 'admitted',
              tokenHash: hash,
              joinedAt: ts,
              lastSeen: ts,
              status: '',
            },
          ],
          invites: [],
          tasks: [],
          events: [],
          seq: 0,
        },
      ],
    }),
  );

  const store = createStore({ dataFile });
  const joined = store.join('ABCDEFGH', { name, kind: 'human', client: 'web', token });
  assert.equal(joined.member.id, 'h1');
  assert.equal(joined.member.role, 'owner');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a legacy room with an expired ownerKeyExpiresAt cannot be claimed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-roles-'));
  const dataFile = path.join(dir, 'rooms.json');
  const ownerKey = 'c'.repeat(64);
  const seat = 's'.repeat(64);
  const h = (t) => crypto.createHash('sha256').update(t).digest('hex');
  const created = new Date(Date.now() - 10 * 86400e3).toISOString();
  fs.writeFileSync(
    dataFile,
    JSON.stringify({
      rooms: [
        {
          code: 'QRSTUVWX',
          name: 'agents',
          createdAt: created,
          lastActivity: new Date().toISOString(),
          ownerKeyHash: h(ownerKey),
          ownerKeyExpiresAt: new Date(Date.parse(created) + 86400e3).toISOString(),
          members: [
            {
              id: 'a1',
              name: 'claude',
              kind: 'agent',
              client: 'claude-code',
              role: 'member',
              state: 'admitted',
              tokenHash: h(seat),
              joinedAt: created,
              lastSeen: created,
              status: '',
            },
          ],
          invites: [],
          tasks: [],
          events: [{ seq: 1, ts: created, type: 'message', from: 'a1', text: 'notes', to: null }],
          seq: 1,
        },
      ],
    }),
  );

  const store = createStore({ dataFile });
  assert.equal(store.rooms.get('QRSTUVWX').ownerKeyHash, null, 'expired claim link is dropped');
  assert.throws(
    () => store.join('QRSTUVWX', { name: 'whoever', kind: 'human', token: ownerKey }),
    (error) => error.status === 400 && error.code === 'bad_token',
  );
  fs.rmSync(dir, { recursive: true, force: true });
});
