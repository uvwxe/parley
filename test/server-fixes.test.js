import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from '../src/server.js';

const BIN = fileURLToPath(new URL('../bin/parley.js', import.meta.url));

async function startRelay(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-fixes-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json'), ...options });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    server,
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
  return { status: response.status, headers: response.headers, body: json, text };
}

async function setupRoom(base) {
  const created = await call(base, '/api/rooms', { method: 'POST', body: { name: 'Fixes' } });
  assert.equal(created.status, 201);
  const { code, ownerKey } = created.body;
  const host = await call(base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name: 'host', kind: 'human', token: ownerKey },
  });
  assert.equal(host.status, 200);
  const invite = await call(base, `/api/rooms/${code}/invites`, {
    method: 'POST',
    token: host.body.token,
    body: { name: 'bob', client: 'test' },
  });
  assert.equal(invite.status, 201);
  const bob = await call(base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name: 'bob', kind: 'agent', token: invite.body.key },
  });
  assert.equal(bob.status, 200);
  return { code, host: host.body, bob: { ...bob.body, key: invite.body.key } };
}

async function waitFor(check, label, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`${label} did not happen within ${timeoutMs}ms`);
}

function spawnCli(args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-cli-'));
  const child = spawn(process.execPath, [BIN, ...args], {
    env: { ...process.env, PARLEY_DATA: path.join(dir, 'rooms.json') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = { stdout: '', stderr: '' };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    output.stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output.stderr += chunk;
  });
  const exited = new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  return {
    child,
    output,
    exited,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function runCli(args) {
  const cli = spawnCli(args);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    cli.child.kill();
  }, 10_000);
  try {
    const status = await cli.exited;
    assert.equal(timedOut, false, `CLI did not exit: ${cli.output.stdout}${cli.output.stderr}`);
    return { ...status, ...cli.output };
  } finally {
    clearTimeout(timer);
    await cli.stop();
  }
}

const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
};

test('concurrent events long-polls from one member do not spin the event loop', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, bob } = await setupRoom(relay.base);
  const { store } = relay.server;
  let waits = 0;
  const original = store.waitForEvents;
  store.waitForEvents = (...args) => {
    waits += 1;
    return original.apply(store, args);
  };
  try {
    const snapshot = await call(relay.base, `/api/rooms/${code}`, { token: bob.token });
    const controller = new AbortController();
    const polls = Array.from({ length: 6 }, () =>
      fetch(
        `${relay.base}/api/rooms/${code}/events?since=${snapshot.body.lastSeq}&wait=3`,
        { headers: { authorization: `Bearer ${bob.token}` }, signal: controller.signal },
      ).catch(() => null),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));

    // A displaced poll used to re-wait at once and displace the next one: a microtask chain
    // that ran until the deadline and starved every other request.
    assert.ok(waits < 50, `waitForEvents ran ${waits} times`);
    assert.equal((await call(relay.base, '/health')).status, 200);
    controller.abort();
    await Promise.all(polls);
  } finally {
    store.waitForEvents = original;
  }
});

test('a keyed MCP session is not usable without its key', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, bob } = await setupRoom(relay.base);
  const headers = { accept: 'application/json, text/event-stream' };

  const opened = await call(relay.base, `/mcp?room=${code}&name=bob&client=test`, {
    method: 'POST',
    token: bob.key,
    body: INIT,
    headers,
  });
  assert.equal(opened.status, 200);
  const sessionId = opened.headers.get('mcp-session-id');
  assert.ok(sessionId);
  const session = { ...headers, 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-06-18' };
  await call(relay.base, '/mcp', {
    method: 'POST',
    token: bob.key,
    body: { jsonrpc: '2.0', method: 'notifications/initialized' },
    headers: session,
  });

  const before = await call(relay.base, `/api/rooms/${code}`, { token: bob.token });
  const send = {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'parley_send', arguments: { text: 'keyless leak' } },
  };
  const keyless = await call(relay.base, '/mcp', { method: 'POST', body: send, headers: session });
  assert.equal(keyless.status, 404);
  const quiet = await call(relay.base, `/api/rooms/${code}/events?since=${before.body.lastSeq}`, {
    token: bob.token,
  });
  assert.deepEqual(quiet.body.events, []);

  const keyed = await call(relay.base, '/mcp', {
    method: 'POST',
    token: bob.key,
    body: send,
    headers: session,
  });
  assert.equal(keyed.status, 200);
  const after = await call(relay.base, `/api/rooms/${code}/events?since=${before.body.lastSeq}`, {
    token: bob.token,
  });
  assert.ok(
    after.body.events.some((event) => event.type === 'message' && event.text === 'keyless leak'),
  );
});

test('non-admin long-poll ignores invisible knocks and ack advances readSeq', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host, bob } = await setupRoom(relay.base);

  const before = await call(relay.base, `/api/rooms/${code}`, { token: bob.token });
  assert.equal(before.status, 200);
  const since = before.body.lastSeq;

  const started = Date.now();
  const polling = call(relay.base, `/api/rooms/${code}/events?since=${since}&wait=10`, {
    token: bob.token,
  });
  await waitFor(() => relay.server.store.waiters.size > 0, 'long-poll registration');

  // A stranger knocks: the event exists but is invisible to bob, so the poll must keep waiting.
  const knock = await call(relay.base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name: 'eve', kind: 'human' },
  });
  assert.equal(knock.status, 202);

  const early = await Promise.race([
    polling.then(() => 'resolved'),
    new Promise((resolve) => setTimeout(() => resolve('waiting'), 200)),
  ]);
  assert.equal(early, 'waiting', 'invisible knock must not wake the non-admin poll');

  const message = await call(relay.base, `/api/rooms/${code}/messages`, {
    method: 'POST',
    token: host.token,
    body: { text: 'hello after knock' },
  });
  assert.equal(message.status, 201);

  const resolved = await polling;
  const elapsed = Date.now() - started;
  assert.equal(resolved.status, 200);
  assert.equal(resolved.body.events.length, 1);
  assert.equal(resolved.body.events[0].text, 'hello after knock');
  assert.ok(elapsed < 5000, `poll woke promptly (${elapsed}ms)`);

  // ack=1 must advance readSeq past a later invisible knock even when no visible event follows.
  const snapshot = await call(relay.base, `/api/rooms/${code}`, { token: bob.token });
  const sinceKnock = snapshot.body.lastSeq;
  const secondKnock = await call(relay.base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name: 'mallory', kind: 'human' },
  });
  assert.equal(secondKnock.status, 202);

  const acked = await call(relay.base, `/api/rooms/${code}/events?since=${sinceKnock}&ack=1`, {
    token: bob.token,
  });
  assert.equal(acked.status, 200);
  assert.deepEqual(acked.body.events, []);
  assert.ok(acked.body.lastSeq > sinceKnock);
  const me = await call(relay.base, `/api/rooms/${code}/me`, { token: bob.token });
  assert.ok(
    me.body.readSeq >= acked.body.lastSeq,
    `readSeq ${me.body.readSeq} advanced past knock seq ${acked.body.lastSeq}`,
  );
});

test('GET and DELETE /mcp are rate-limited with Retry-After', async (t) => {
  const relay = await startRelay({ limits: { readsPerMinute: 1, writesPerMinute: 1 } });
  t.after(() => relay.close());

  const firstGet = await call(relay.base, '/mcp');
  const limitedGet = await call(relay.base, '/mcp');
  assert.equal(firstGet.status, 400);
  assert.equal(limitedGet.status, 429);
  assert.equal(limitedGet.body.error, 'rate_limited');
  assert.ok(Number(limitedGet.headers.get('retry-after')) >= 1);

  const firstDelete = await call(relay.base, '/mcp', { method: 'DELETE' });
  const limitedDelete = await call(relay.base, '/mcp', { method: 'DELETE' });
  assert.equal(firstDelete.status, 400);
  assert.equal(limitedDelete.status, 429);
  assert.equal(limitedDelete.body.error, 'rate_limited');
  assert.ok(Number(limitedDelete.headers.get('retry-after')) >= 1);
});

test('rate map never exceeds maxRateEntries', async (t) => {
  const relay = await startRelay({
    trustProxy: true,
    limits: { maxRateEntries: 5, readsPerMinute: 1000 },
  });
  t.after(() => relay.close());

  for (let index = 0; index < 20; index += 1) {
    const response = await call(relay.base, '/api/rooms/ZZZZZZZZ', {
      headers: { 'x-forwarded-for': `198.51.100.${index + 1}` },
    });
    assert.equal(response.status, 401);
    assert.ok(
      relay.server.rate.size <= 5,
      `rate map size ${relay.server.rate.size} exceeds maxRateEntries`,
    );
  }
  assert.equal(relay.server.limits.maxRateEntries, 5);
  assert.equal(relay.server.rate.size, 5);
});

test('static files send ETag and honour If-None-Match with 304', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());

  const index = await call(relay.base, '/');
  assert.equal(index.status, 200);
  const etag = index.headers.get('etag');
  assert.match(etag, /^"[0-9a-f]{16}"$/);
  assert.equal(index.headers.get('cache-control'), 'no-cache');
  assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(index.headers.get('x-content-type-options'), 'nosniff');

  const cachedIndex = await call(relay.base, '/', { headers: { 'if-none-match': etag } });
  assert.equal(cachedIndex.status, 304);
  assert.equal(cachedIndex.headers.get('etag'), etag);
  assert.equal(cachedIndex.headers.get('cache-control'), 'no-cache');
  assert.match(cachedIndex.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(cachedIndex.headers.get('x-content-type-options'), 'nosniff');

  const weakList = await call(relay.base, '/', {
    headers: { 'if-none-match': `"stale", W/${etag}` },
  });
  assert.equal(weakList.status, 304);

  const app = await call(relay.base, '/app.js');
  assert.equal(app.status, 200);
  const appEtag = app.headers.get('etag');
  assert.match(appEtag, /^"[0-9a-f]{16}"$/);
  assert.match(app.headers.get('content-type'), /javascript/);

  const cachedApp = await call(relay.base, '/app.js', { headers: { 'if-none-match': appEtag } });
  assert.equal(cachedApp.status, 304);
  assert.equal(cachedApp.headers.get('etag'), appEtag);
  assert.equal(cachedApp.headers.get('content-security-policy'), null);
});

test('bin/parley.js rejects a --port without a value', async () => {
  const result = await runCli(['serve', '--port']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Missing value for --port/);
});

test('bin/parley.js rejects unknown serve options instead of starting', async () => {
  const result = await runCli(['serve', '--hots', '127.0.0.1']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Unknown option: --hots/);
});

test('bin/parley.js prints usage for --help and starts nothing', async () => {
  for (const args of [['--help'], ['serve', '--help']]) {
    const result = await runCli(args);
    assert.equal(result.code, 0, args.join(' '));
    assert.match(result.stdout, /Usage/);
    assert.doesNotMatch(result.stdout, /Parley relay on/);
  }
});

test('bin/parley.js starts with --host 127.0.0.1 --port 0', async () => {
  const cli = spawnCli(['serve', '--host', '127.0.0.1', '--port', '0']);
  const timer = setTimeout(() => cli.child.kill(), 10_000);
  try {
    const banner = await new Promise((resolve, reject) => {
      const poll = setInterval(() => {
        const match =
          /Parley relay on http:\/\/localhost:(\d+) \(listening on ([^)\n]+)\)/.exec(cli.output.stdout);
        if (match) {
          clearInterval(poll);
          resolve(match);
        } else if (cli.child.exitCode !== null || cli.child.signalCode !== null) {
          clearInterval(poll);
          reject(new Error(`CLI exited early: ${cli.output.stderr}`));
        }
      }, 20);
    });

    assert.equal(banner[2], '127.0.0.1');
    const health = await fetch(`http://127.0.0.1:${banner[1]}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
  } finally {
    clearTimeout(timer);
    await cli.stop();
  }
});
