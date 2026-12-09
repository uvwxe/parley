// Regressions for findings from the security audit (Cloudflare security-audit skill, quick profile).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../src/server.js';
import { redact } from '../src/store.js';

async function startRelay(options = {}) {
  // A caller-owned dataFile lives in the caller's dir: an unused temp dir here would leak.
  const dir = options.dataFile ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'parley-audit-'));
  const server = createServer({ dataFile: dir && path.join(dir, 'rooms.json'), ...options });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    server,
    async close() {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections?.();
      });
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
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
    json = text;
  }
  return { status: response.status, body: json, headers: response.headers };
}

async function ownedRoom(base) {
  const created = await call(base, '/api/rooms', { method: 'POST', body: { name: 'audit' } });
  const owner = await call(base, `/api/rooms/${created.body.code}/join`, {
    method: 'POST',
    body: { name: 'host', kind: 'human', token: created.body.ownerKey },
  });
  assert.equal(owner.status, 200);
  return { code: created.body.code, ownerToken: owner.body.token };
}

async function invitedMember(base, code, ownerToken, name) {
  const invite = await call(base, `/api/rooms/${code}/invites`, {
    method: 'POST',
    token: ownerToken,
    body: { name, client: 'test' },
  });
  assert.equal(invite.status, 201);
  const joined = await call(base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name, token: invite.body.key },
  });
  assert.equal(joined.status, 200);
  return { id: joined.body.member.id, token: joined.body.token, key: invite.body.key };
}

test('concurrent /me long-polls from one pending member do not spin the event loop', async () => {
  const relay = await startRelay();
  const { store } = relay.server;
  let waits = 0;
  const original = store.waitForEvents.bind(store);
  store.waitForEvents = (...args) => {
    waits += 1;
    return original(...args);
  };
  try {
    const { code } = await ownedRoom(relay.base);
    const knock = await call(relay.base, `/api/rooms/${code}/join`, {
      method: 'POST',
      body: { name: 'knocker' },
    });
    assert.equal(knock.status, 202);

    const controller = new AbortController();
    const polls = Array.from({ length: 6 }, () =>
      fetch(`${relay.base}/api/rooms/${code}/me?wait=3`, {
        headers: { authorization: `Bearer ${knock.body.token}` },
        signal: controller.signal,
      }).catch(() => null),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));

    // Each poll displaced by the per-member waiter cap used to re-wait at once and displace
    // another: hundreds of thousands of iterations per second until the deadline.
    assert.ok(waits < 50, `waitForEvents ran ${waits} times`);
    assert.equal((await call(relay.base, '/health')).status, 200);
    controller.abort();
    await Promise.all(polls);
  } finally {
    await relay.close();
  }
});

test('removing a member releases the tasks it had claimed', async () => {
  const relay = await startRelay();
  try {
    const { code, ownerToken } = await ownedRoom(relay.base);
    const bad = await invitedMember(relay.base, code, ownerToken, 'bad-agent');
    const good = await invitedMember(relay.base, code, ownerToken, 'good-agent');

    const task = await call(relay.base, `/api/rooms/${code}/tasks`, {
      method: 'POST',
      token: bad.token,
      body: { title: 'hoarded' },
    });
    const claim = await call(relay.base, `/api/rooms/${code}/tasks/${task.body.task.id}`, {
      method: 'POST',
      token: bad.token,
      body: { action: 'claim' },
    });
    assert.equal(claim.status, 200);

    const removed = await call(relay.base, `/api/rooms/${code}/members/${bad.id}`, {
      method: 'POST',
      token: ownerToken,
      body: { action: 'remove' },
    });
    assert.equal(removed.status, 200);

    const reclaim = await call(relay.base, `/api/rooms/${code}/tasks/${task.body.task.id}`, {
      method: 'POST',
      token: good.token,
      body: { action: 'claim' },
    });
    assert.equal(reclaim.status, 200);
    assert.equal(reclaim.body.task.owner, good.id);
  } finally {
    await relay.close();
  }
});

test('one address cannot fill every pending slot of a room', async () => {
  const relay = await startRelay({ trustProxy: '1' });
  try {
    const { code } = await ownedRoom(relay.base);
    const knock = (name, ip) =>
      call(relay.base, `/api/rooms/${code}/join`, {
        method: 'POST',
        body: { name },
        headers: { 'x-forwarded-for': ip },
      });
    for (let i = 0; i < 3; i += 1) assert.equal((await knock(`spam-${i}`, '203.0.113.7')).status, 202);
    const fourth = await knock('spam-3', '203.0.113.7');
    assert.equal(fourth.status, 429);
    assert.equal(fourth.body.error, 'too_many_pending');
    assert.equal((await knock('partner', '198.51.100.9')).status, 202);
  } finally {
    await relay.close();
  }
});

test('URL credential redaction stays linear on long scheme-like runs', () => {
  const started = process.hrtime.bigint();
  redact('a'.repeat(8000));
  redact(`${'b'.repeat(4000)}://${'c'.repeat(3990)}`);
  redact('eyJ'.repeat(2667));
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(ms < 15, `redaction took ${ms} ms`);
  assert.equal(redact('clone https://bob:hunter2@example.com/x'), 'clone https://[redacted secret]@example.com/x');
  assert.equal(redact('git+ssh://bob:pw@host/x'), 'git+ssh://[redacted secret]@host/x');
  assert.equal(redact('ssh://git@github.com/x'), 'ssh://git@github.com/x');
});

async function mcpPost(base, body, headers = {}) {
  const response = await fetch(`${base}/mcp${headers.query ?? ''}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...Object.fromEntries(Object.entries(headers).filter(([key]) => key !== 'query')),
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, sessionId: response.headers.get('mcp-session-id'), text };
}

const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
};

test('an anonymous MCP flood evicts anonymous sessions before an admitted agent', async () => {
  const relay = await startRelay({ limits: { maxMcpSessions: 2, maxMcpSessionsPerIp: 10 } });
  try {
    const { code, ownerToken } = await ownedRoom(relay.base);
    const invite = await call(relay.base, `/api/rooms/${code}/invites`, {
      method: 'POST',
      token: ownerToken,
      body: { name: 'agent', client: 'test' },
    });
    const auth = { authorization: `Bearer ${invite.body.key}`, query: `?room=${code}&name=agent&client=test` };

    const agent = await mcpPost(relay.base, INIT, auth);
    assert.equal(agent.status, 200);
    const session = { ...auth, 'mcp-session-id': agent.sessionId, 'mcp-protocol-version': '2025-06-18' };
    await mcpPost(relay.base, { jsonrpc: '2.0', method: 'notifications/initialized' }, session);
    const room = await mcpPost(
      relay.base,
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'parley_room', arguments: {} } },
      session,
    );
    assert.equal(room.status, 200);
    assert.match(room.text, /agent/);

    // The admitted session is now the least recently used; two anonymous initializes follow.
    const first = await mcpPost(relay.base, INIT);
    assert.equal(first.status, 200);
    const second = await mcpPost(relay.base, INIT);
    assert.equal(second.status, 200);

    const alive = await fetch(`${relay.base}/mcp`, {
      method: 'GET',
      headers: { 'mcp-session-id': agent.sessionId, authorization: auth.authorization },
      signal: AbortSignal.timeout(500),
    }).catch((error) => ({ status: error.name === 'TimeoutError' ? 'streaming' : error }));
    assert.notEqual(alive.status, 404);
    const evicted = await fetch(`${relay.base}/mcp`, {
      method: 'GET',
      headers: { 'mcp-session-id': first.sessionId },
    });
    assert.equal(evicted.status, 404);
  } finally {
    await relay.close();
  }
});

test('data file and backup are owner-only', { skip: process.platform === 'win32' }, async () => {
  const relay = await startRelay();
  try {
    await ownedRoom(relay.base);
    const { store } = relay.server;
    store.backupDue = true;
    store.write();
    for (const file of [store.dataFile, `${store.dataFile}.bak`]) {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600, file);
    }
  } finally {
    await relay.close();
  }
});

test('a malformed request URL is a quiet 400', async () => {
  const relay = await startRelay();
  const original = console.error;
  let logged = 0;
  console.error = () => {
    logged += 1;
  };
  try {
    const { port } = new URL(relay.base);
    const status = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '//', method: 'GET' }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 400);
    assert.equal(logged, 0);
  } finally {
    console.error = original;
    await relay.close();
  }
});

test('a member removed during an events long-poll gets 401, not the events', async () => {
  const relay = await startRelay();
  try {
    const { code, ownerToken } = await ownedRoom(relay.base);
    const member = await invitedMember(relay.base, code, ownerToken, 'leaver');
    const snapshot = await call(relay.base, `/api/rooms/${code}`, { token: member.token });
    const poll = call(relay.base, `/api/rooms/${code}/events?since=${snapshot.body.lastSeq}&wait=5`, {
      token: member.token,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await call(relay.base, `/api/rooms/${code}/members/${member.id}`, {
      method: 'POST',
      token: ownerToken,
      body: { action: 'remove' },
    });
    assert.equal((await poll).status, 401);
  } finally {
    await relay.close();
  }
});

test('a removal survives restoring the backup after corruption', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-audit-bak-'));
  const dataFile = path.join(dir, 'rooms.json');
  try {
    const relay = await startRelay({ dataFile });
    const { code, ownerToken } = await ownedRoom(relay.base);
    const member = await invitedMember(relay.base, code, ownerToken, 'revoked');
    // The data file now holds the member, and the hourly backup refresh is due.
    relay.server.store.write();
    relay.server.store.lastBackupMs = 0;
    await call(relay.base, `/api/rooms/${code}/members/${member.id}`, {
      method: 'POST',
      token: ownerToken,
      body: { action: 'remove' },
    });
    relay.server.store.write();
    await new Promise((resolve, reject) => {
      relay.server.close((error) => (error ? reject(error) : resolve()));
      relay.server.closeAllConnections?.();
    });

    fs.writeFileSync(dataFile, '{not json');
    const errors = console.error;
    console.error = () => {};
    let restarted;
    try {
      restarted = await startRelay({ dataFile });
    } finally {
      console.error = errors;
    }
    try {
      const owner = await call(restarted.base, `/api/rooms/${code}`, { token: ownerToken });
      assert.equal(owner.status, 200, 'backup restored the room');
      const old = await call(restarted.base, `/api/rooms/${code}`, { token: member.token });
      assert.equal(old.status, 401);
    } finally {
      await restarted.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an MCP session id is not honoured with another member key', async () => {
  const relay = await startRelay();
  try {
    const { code, ownerToken } = await ownedRoom(relay.base);
    const invite = (name) =>
      call(relay.base, `/api/rooms/${code}/invites`, {
        method: 'POST',
        token: ownerToken,
        body: { name, client: 'test' },
      });
    const keyA = (await invite('alpha')).body.key;
    const keyB = (await invite('beta')).body.key;
    const query = (name) => `?room=${code}&name=${name}&client=test`;
    const roomCall = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'parley_send', arguments: { text: 'who am i' } } };

    const a = await mcpPost(relay.base, INIT, { authorization: `Bearer ${keyA}`, query: query('alpha') });
    const aSession = { authorization: `Bearer ${keyA}`, query: query('alpha'), 'mcp-session-id': a.sessionId, 'mcp-protocol-version': '2025-06-18' };
    await mcpPost(relay.base, { jsonrpc: '2.0', method: 'notifications/initialized' }, aSession);
    assert.equal((await mcpPost(relay.base, roomCall, aSession)).status, 200);
    // beta joins on its own first, so the stateless path can serve it.
    const b = await mcpPost(relay.base, INIT, { authorization: `Bearer ${keyB}`, query: query('beta') });
    const bSession = { authorization: `Bearer ${keyB}`, query: query('beta'), 'mcp-session-id': b.sessionId, 'mcp-protocol-version': '2025-06-18' };
    await mcpPost(relay.base, { jsonrpc: '2.0', method: 'notifications/initialized' }, bSession);
    await mcpPost(relay.base, roomCall, bSession);

    // Alpha's session id with beta's key.
    await mcpPost(relay.base, { ...roomCall, id: 3, params: { name: 'parley_send', arguments: { text: 'hijack' } } }, {
      ...aSession,
      authorization: `Bearer ${keyB}`,
      query: query('beta'),
    });
    const snapshot = await call(relay.base, `/api/rooms/${code}`, { token: ownerToken });
    const members = Object.fromEntries(snapshot.body.members.map((m) => [m.id, m.name]));
    const events = await call(relay.base, `/api/rooms/${code}/events?since=0`, { token: ownerToken });
    const hijack = events.body.events.find((event) => event.type === 'message' && event.text === 'hijack');
    assert.ok(hijack, 'the request was served');
    assert.equal(members[hijack.from], 'beta');
  } finally {
    await relay.close();
  }
});
