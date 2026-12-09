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
  return { code, host: host.body, bob: bob.body };
}

async function waitFor(check, label, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`${label} did not happen within ${timeoutMs}ms`);
}

test('non-admin long-poll ignores invisible knocks and ack advances readSeq', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host, bob } = await setupRoom(relay.base);

  const before = await call(relay.base, `/api/rooms/${code}`, { token: bob.token });
  assert.equal(before.status, 200);
  const since = before.body.lastSeq;

  const started = Date.now();
  const polling = call(relay.base, `/api/rooms/${code}/events?since=${since}&wait=3`, {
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
  assert.ok(elapsed < 2500, `poll woke promptly (${elapsed}ms)`);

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
  const result = await new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, 'serve', '--port'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('close', (code) => resolve({ code, stderr }));
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Missing value for --port/);
});

test('bin/parley.js starts with --host 127.0.0.1 --port 0', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-cli-'));
  const child = spawn(
    process.execPath,
    [BIN, 'serve', '--host', '127.0.0.1', '--port', '0'],
    {
      env: { ...process.env, PARLEY_DATA: path.join(dir, 'rooms.json') },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  try {
    const port = await new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(
        () => reject(new Error(`CLI did not start: ${stdout} ${stderr}`)),
        10_000,
      );
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
        const match = /Parley relay on http:\/\/localhost:(\d+)/.exec(stdout);
        if (match) {
          clearTimeout(timer);
          resolve(Number(match[1]));
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`CLI exited ${code}: ${stderr}`));
      });
    });

    const health = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('close', resolve));
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
