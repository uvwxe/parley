import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBridge } from '../src/mcp.js';
import { createServer } from '../src/server.js';

async function startRelay(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-hardening-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json'), ...options });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    server,
    base,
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
  let json;
  try {
    json = await response.json();
  } catch {
    json = undefined;
  }
  return { status: response.status, headers: response.headers, body: json };
}

async function createRoom(base, body = { name: 'Project' }) {
  const created = await call(base, '/api/rooms', { method: 'POST', body });
  assert.equal(created.status, 201);
  return created.body;
}

async function joinRoom(base, code, name, ownerKey) {
  const joined = await call(base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name, client: 'test', kind: 'human', token: ownerKey },
  });
  assert.equal(joined.status, 200);
  return joined.body;
}

test('sets, validates, and clears the room repo with a settings event', async () => {
  const relay = await startRelay();
  try {
    const created = await createRoom(relay.base, {
      name: 'Shared repo',
      repo: 'https://github.com/acme/parley.git',
    });
    assert.equal(created.repo, 'https://github.com/acme/parley.git');

    const invalidCreate = await call(relay.base, '/api/rooms', {
      method: 'POST',
      body: { repo: 'ssh://github.com/acme/parley.git' },
    });
    assert.equal(invalidCreate.status, 400);
    assert.equal(invalidCreate.body.error, 'invalid_repo');

    const { code } = created;
    const alice = await joinRoom(relay.base, code, 'alice', created.ownerKey);

    const invalid = await call(relay.base, `/api/rooms/${code}/settings`, {
      method: 'POST',
      token: alice.token,
      body: { repo: 'http://github.com/acme/parley.git' },
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error, 'invalid_repo');

    const updated = await call(relay.base, `/api/rooms/${code}/settings`, {
      method: 'POST',
      token: alice.token,
      body: { repo: 'git@github.com:acme/other.git' },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.room.code, code);
    assert.equal(updated.body.room.repo, 'git@github.com:acme/other.git');

    const snapshot = await call(relay.base, `/api/rooms/${code}`, { token: alice.token });
    assert.equal(snapshot.body.room.repo, 'git@github.com:acme/other.git');

    const events = await call(relay.base, `/api/rooms/${code}/events?since=0`, {
      token: alice.token,
    });
    const settings = events.body.events.find((event) => event.type === 'settings');
    assert.equal(settings.repo, 'git@github.com:acme/other.git');
    assert.equal(settings.from, alice.member.id);

    const cleared = await call(relay.base, `/api/rooms/${code}/settings`, {
      method: 'POST',
      token: alice.token,
      body: { repo: '' },
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.room.repo, null);
  } finally {
    await relay.close();
  }
});

test('rate-limits room creation per forwarded IP with Retry-After', async () => {
  const relay = await startRelay({
    trustProxy: true,
    limits: { createPerHour: 2 },
  });
  const headers = { 'x-forwarded-for': '198.51.100.20' };
  try {
    const first = await call(relay.base, '/api/rooms', { method: 'POST', body: {}, headers });
    const second = await call(relay.base, '/api/rooms', { method: 'POST', body: {}, headers });
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);

    const limited = await call(relay.base, '/api/rooms', { method: 'POST', body: {}, headers });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error, 'rate_limited');
    assert.ok(limited.body.retryAfter >= 1);
    assert.equal(limited.headers.get('retry-after'), String(limited.body.retryAfter));

    const otherIp = await call(relay.base, '/api/rooms', {
      method: 'POST',
      body: {},
      headers: { 'x-forwarded-for': '198.51.100.21' },
    });
    assert.equal(otherIp.status, 201);

  } finally {
    await relay.close();
  }
});

test('returns 503 capacity when the room limit is reached', async () => {
  const relay = await startRelay({ limits: { maxRooms: 1 } });
  try {
    await createRoom(relay.base);
    const full = await call(relay.base, '/api/rooms', { method: 'POST', body: {} });
    assert.equal(full.status, 503);
    assert.equal(full.body.error, 'capacity');
  } finally {
    await relay.close();
  }
});

test('the expiry sweep removes only rooms inactive past the TTL', async () => {
  const relay = await startRelay();
  try {
    const old = await createRoom(relay.base, { name: 'Old' });
    const active = await createRoom(relay.base, { name: 'Active' });
    const oldRoom = relay.server.store.rooms.get(old.code);
    oldRoom.lastActivity = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();

    assert.equal(relay.server.store.sweepInactive(), 1);
    assert.equal(relay.server.store.rooms.has(old.code), false);
    assert.equal(relay.server.store.rooms.has(active.code), true);

    const gone = await call(relay.base, `/api/rooms/${old.code}`, { token: 'x'.repeat(32) });
    assert.equal(gone.status, 401);
  } finally {
    await relay.close();
  }
});

test('parley_set_repo is host-only: agents get a clear error, the human can set it', async () => {
  const relay = await startRelay();
  const repo = 'git@github.com:acme/team.git';
  try {
    const { code, ownerKey } = await createRoom(relay.base, { name: 'Bridge repo' });
    const host = await joinRoom(relay.base, code, 'host', ownerKey);
    const invite = await call(relay.base, `/api/rooms/${code}/invites`, {
      method: 'POST',
      token: host.token,
      body: { name: 'alice', client: 'claude-code' },
    });
    const bridge = createBridge({
      url: relay.base,
      fetchImpl: fetch,
      sessionFile: null,
      room: code,
      name: 'alice',
      key: invite.body.key,
    });
    await assert.rejects(
      () => bridge.setRepo({ repo }),
      /Only a human host can set the repo in the web UI/,
    );
    const denied = await call(relay.base, `/api/rooms/${code}/settings`, {
      method: 'POST',
      token: bridge.token,
      body: { repo },
    });
    assert.equal(denied.status, 403);

    const set = await call(relay.base, `/api/rooms/${code}/settings`, {
      method: 'POST',
      token: host.token,
      body: { repo },
    });
    assert.equal(set.status, 200);
    assert.match(await bridge.room(), /Repo: git@github\.com:acme\/team\.git/);
    assert.match(await bridge.read(), /repo set to git@github\.com:acme\/team\.git by host/);
  } finally {
    await relay.close();
  }
});
