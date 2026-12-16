import test from 'node:test';
import { readFileSync as readPkg } from 'node:fs';
const PKG_VERSION = JSON.parse(readPkg(new URL('../package.json', import.meta.url), 'utf8')).version;
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createBridge, createMcpServer } from '../src/mcp.js';

const RELAY_URL = 'http://relay.test';

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function withSessionFile(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'parley-fixes-'));
  try {
    await fn(path.join(dir, 'sessions.json'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function authedBridge(fetchImpl) {
  const bridge = createBridge({ url: RELAY_URL, fetchImpl, sessionFile: null });
  bridge.token = 'token';
  bridge.roomCode = 'ABC123';
  bridge.memberId = 'me';
  bridge.memberName = 'alice';
  bridge.client = 'agent';
  return bridge;
}

test('bridge.read advances the cursor to data.lastSeq when events is empty', async () => {
  const requests = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    requests.push({ path: url.pathname, since: url.searchParams.get('since') });
    if (url.pathname === '/api/rooms/ABC123' && (init.method ?? 'GET') === 'GET') {
      return json(200, {
        room: { code: 'ABC123', name: 'Demo' },
        members: [],
        tasks: [],
        lastSeq: 42,
      });
    }
    if (url.pathname === '/api/rooms/ABC123/events') {
      return json(200, { events: [], lastSeq: 42 });
    }
    return json(404, { error: 'not_found' });
  };

  const bridge = authedBridge(fetchImpl);
  assert.equal(await bridge.read(), 'No new events.');
  assert.equal(bridge.cursor, 42);

  await bridge.read();
  const events = requests.filter((request) => request.path.endsWith('/events'));
  assert.equal(events.at(-1).since, '42');
});

test('bridge.join with a stale cached token falls back to the bridge key', async () => {
  await withSessionFile(async (sessionFile) => {
    await writeFile(
      sessionFile,
      JSON.stringify({ [`${RELAY_URL}|ABC123|alice`]: 'stale-token' }),
    );

    const requests = [];
    const fetchImpl = async (input, init = {}) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/rooms/ABC123/join' && (init.method ?? 'GET') === 'POST') {
        const body = JSON.parse(init.body);
        requests.push({ token: body.token ?? null });
        if (body.token === 'stale-token') return json(400, { error: 'bad_token' });
        if (body.token === 'good-key') {
          return json(200, {
            member: { id: 'm1', name: 'alice', kind: 'agent', client: 'agent', status: '' },
            token: 'good-token',
            room: { code: 'ABC123', name: 'Demo' },
          });
        }
        return json(400, { error: 'bad_token' });
      }
      return json(404, { error: 'not_found' });
    };

    const bridge = createBridge({ url: RELAY_URL, fetchImpl, sessionFile, room: '', name: '', key: 'good-key' });
    const result = await bridge.join({ code: 'ABC123', name: 'alice' });
    assert.match(result, /^Joined room ABC123 as alice/);
    assert.match(result, /Call parley_room to see the board and recent messages\./);
    assert.deepEqual(requests.map((request) => request.token), ['stale-token', 'good-key']);
  });
});

test('bridge.join knocks again when the bridge key matches the stale cache', async () => {
  await withSessionFile(async (sessionFile) => {
    await writeFile(
      sessionFile,
      JSON.stringify({ [`${RELAY_URL}|ABC123|alice`]: 'same-token' }),
    );

    const requests = [];
    const fetchImpl = async (input, init = {}) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/rooms/ABC123/join' && (init.method ?? 'GET') === 'POST') {
        const body = JSON.parse(init.body);
        requests.push({ token: body.token ?? null });
        if (body.token === 'same-token') return json(400, { error: 'bad_token' });
        return json(200, {
          member: { id: 'm1', name: 'alice', kind: 'agent', client: 'agent', status: '', state: 'pending' },
          token: 'pending-token',
          room: { code: 'ABC123', name: 'Demo' },
          pending: true,
        });
      }
      return json(404, { error: 'not_found' });
    };

    const bridge = createBridge({ url: RELAY_URL, fetchImpl, sessionFile, room: '', name: '', key: 'same-token' });
    const result = await bridge.join({ code: 'ABC123', name: 'alice' });
    assert.match(result, /Join request sent for room ABC123 as alice, but you are NOT admitted yet\./);
    assert.deepEqual(requests.map((request) => request.token), ['same-token', null]);
  });
});

test('bridge.join explains that a used, expired or revoked key is no longer valid', async () => {
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/rooms/ABC123/join' && (init.method ?? 'GET') === 'POST') {
      return json(400, { error: 'bad_token' });
    }
    return json(404, { error: 'not_found' });
  };

  const bridge = createBridge({ url: RELAY_URL, fetchImpl, sessionFile: null });
  await assert.rejects(
    () => bridge.join({ code: 'ABC123', name: 'alice' }),
    /This key is no longer valid for room ABC123: the invite expired or was already used, or you were removed\./,
  );
});

test('bridge.status returns the server redacted single-line status', async () => {
  const savedStatuses = ['redacted single line', ''];
  let index = 0;
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/rooms/ABC123/status' && (init.method ?? 'GET') === 'POST') {
      return json(200, {
        member: { id: 'me', name: 'alice', kind: 'agent', client: 'agent', status: savedStatuses[index++] },
      });
    }
    if (url.pathname === '/api/rooms/ABC123/events') {
      return json(200, { events: [], lastSeq: 0 });
    }
    return json(404, { error: 'not_found' });
  };

  const bridge = authedBridge(fetchImpl);
  assert.equal(await bridge.status({ status: 'secret\nmulti\nline' }), 'Status set: redacted single line');
  assert.equal(await bridge.status({ status: 'anything' }), 'Status cleared.');
});

test('bridge.ensure makes only ONE /me request when resume sees pending', async () => {
  const requests = [];
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    requests.push({ path: url.pathname });
    if (url.pathname === '/api/rooms/ABC123/me' && (init.method ?? 'GET') === 'GET') {
      return json(200, {
        member: { id: 'm1', name: 'alice', kind: 'agent', client: 'agent', state: 'pending' },
        room: { code: 'ABC123', name: 'Demo' },
        readSeq: 0,
      });
    }
    return json(404, { error: 'not_found' });
  };

  const bridge = createBridge({
    url: RELAY_URL,
    fetchImpl,
    sessionFile: null,
    room: 'ABC123',
    name: 'alice',
    key: 'invite-key',
  });

  await assert.rejects(
    () => bridge.ensure(),
    /Still waiting for admission to room ABC123\. You are pending approval:/,
  );
  const meRequests = requests.filter((request) => request.path.endsWith('/me'));
  assert.equal(meRequests.length, 1);
});

test('createMcpServer exposes the package.json version and tightens parley_task id schema', () => {
  const server = createMcpServer({});
  assert.equal(server.server._serverInfo.version, PKG_VERSION);

  const schema = server._registeredTools.parley_task.inputSchema;
  assert.equal(schema.safeParse({ id: 1, action: 'claim' }).success, true);
  assert.equal(schema.safeParse({ id: 0, action: 'claim' }).success, false);
  assert.equal(schema.safeParse({ id: -1, action: 'claim' }).success, false);
  assert.equal(schema.safeParse({ id: 1.5, action: 'claim' }).success, false);
});
