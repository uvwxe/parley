import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../src/server.js';

async function startRelay(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-wave6-'));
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

async function call(base, pathname, { method = 'GET', token, body, rawBody, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (token !== undefined) requestHeaders.authorization = `Bearer ${token}`;
  let payload;
  if (rawBody !== undefined) {
    payload = rawBody;
  } else if (body !== undefined) {
    if (!Object.keys(requestHeaders).some((k) => k.toLowerCase() === 'content-type')) {
      requestHeaders['content-type'] = 'application/json';
    }
    payload = JSON.stringify(body);
  }
  const response = await fetch(base + pathname, {
    method,
    headers: requestHeaders,
    body: payload,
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
  const created = await call(base, '/api/rooms', { method: 'POST', body: { name: 'Wave 6' } });
  assert.equal(created.status, 201);
  const { code, ownerKey } = created.body;

  const ownerJoin = await call(base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name: 'owner', kind: 'human', token: ownerKey },
  });
  assert.equal(ownerJoin.status, 200);

  const agentInvite = await call(base, `/api/rooms/${code}/invites`, {
    method: 'POST',
    token: ownerJoin.body.token,
    body: { name: 'codex', client: 'test' },
  });
  assert.equal(agentInvite.status, 201);
  const agentJoin = await call(base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name: 'codex', kind: 'agent', token: agentInvite.body.key },
  });
  assert.equal(agentJoin.status, 200);

  const humanInvite = await call(base, `/api/rooms/${code}/invites`, {
    method: 'POST',
    token: ownerJoin.body.token,
    body: { name: 'partner', client: 'test' },
  });
  assert.equal(humanInvite.status, 201);
  const humanJoin = await call(base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name: 'partner', kind: 'human', token: humanInvite.body.key },
  });
  assert.equal(humanJoin.status, 200);

  return {
    code,
    owner: ownerJoin.body,
    agent: agentJoin.body,
    human: humanJoin.body,
  };
}

test('new Wave 6 routes reject unsupported HTTP methods with 404 not_found', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner } = await setupRoom(relay.base);

  for (const [method, pathname, body] of [
    ['GET', `/api/rooms/${code}/invites/alice`],
    ['POST', `/api/rooms/${code}/invites/alice`, {}],
    ['GET', `/api/rooms/${code}/files`],
    ['DELETE', `/api/rooms/${code}/files`],
    ['GET', `/api/rooms/${code}/decisions`],
    ['DELETE', `/api/rooms/${code}/decisions`],
    ['GET', `/api/rooms/${code}/decisions/1`],
    ['DELETE', `/api/rooms/${code}/decisions/1`],
    ['GET', `/api/rooms/${code}/settings`],
    ['DELETE', `/api/rooms/${code}/settings`],
  ]) {
    const res = await call(relay.base, pathname, { method, token: owner.token, body });
    assert.equal(res.status, 404, `${method} ${pathname} should return 404`);
    assert.equal(res.body?.error, 'not_found');
  }
});

test('POST routes enforce Content-Type: application/json', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner } = await setupRoom(relay.base);

  for (const pathname of [
    `/api/rooms/${code}/files`,
    `/api/rooms/${code}/decisions`,
    `/api/rooms/${code}/decisions/1`,
    `/api/rooms/${code}/settings`,
  ]) {
    const plain = await call(relay.base, pathname, {
      method: 'POST',
      token: owner.token,
      rawBody: '{"ok":true}',
      headers: { 'content-type': 'text/plain' },
    });
    assert.equal(plain.status, 415, `POST ${pathname} with text/plain should return 415`);
    assert.equal(plain.body?.error, 'unsupported_media_type');

    const missing = await call(relay.base, pathname, {
      method: 'POST',
      token: owner.token,
      rawBody: '',
    });
    assert.equal(missing.status, 415, `POST ${pathname} without content-type should return 415`);
    assert.equal(missing.body?.error, 'unsupported_media_type');
  }
});

test('DELETE /invites/%ZZ returns 400 bad_path', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner } = await setupRoom(relay.base);

  const res = await call(relay.base, `/api/rooms/${code}/invites/%ZZ`, {
    method: 'DELETE',
    token: owner.token,
  });
  assert.equal(res.status, 400);
  assert.equal(res.body?.error, 'bad_path');
});

test('DELETE /invites/:name is rate-limited in the write bucket', async (t) => {
  const relay = await startRelay({ limits: { writesPerMinute: 2 } });
  t.after(() => relay.close());

  const created = await call(relay.base, '/api/rooms', { method: 'POST', body: { name: 'Rate' } });
  assert.equal(created.status, 201);
  const { code, ownerKey } = created.body;

  const ownerJoin = await call(relay.base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name: 'owner', kind: 'human', token: ownerKey },
  });
  assert.equal(ownerJoin.status, 200);

  // Write #1: create invite
  const invite = await call(relay.base, `/api/rooms/${code}/invites`, {
    method: 'POST',
    token: ownerJoin.body.token,
    body: { name: 'bob', client: 'test' },
  });
  assert.equal(invite.status, 201);

  // Write #2: revoke invite
  const firstDelete = await call(relay.base, `/api/rooms/${code}/invites/bob`, {
    method: 'DELETE',
    token: ownerJoin.body.token,
  });
  assert.equal(firstDelete.status, 200);
  assert.deepEqual(firstDelete.body, { revoked: true, name: 'bob' });

  // Write #3: rate-limited
  const limited = await call(relay.base, `/api/rooms/${code}/invites/bob`, {
    method: 'DELETE',
    token: ownerJoin.body.token,
  });
  assert.equal(limited.status, 429);
  assert.equal(limited.body?.error, 'rate_limited');
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);
});

test('DELETE /invites/:name enforces admin auth and decodes URL-encoded names', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner, agent, human } = await setupRoom(relay.base);

  const invite = await call(relay.base, `/api/rooms/${code}/invites`, {
    method: 'POST',
    token: owner.token,
    body: { name: 'agent one', client: 'test' },
  });
  assert.equal(invite.status, 201);

  const unauth = await call(relay.base, `/api/rooms/${code}/invites/agent%20one`, {
    method: 'DELETE',
  });
  assert.equal(unauth.status, 401);

  const byAgent = await call(relay.base, `/api/rooms/${code}/invites/agent%20one`, {
    method: 'DELETE',
    token: agent.token,
  });
  assert.equal(byAgent.status, 403);

  const byHuman = await call(relay.base, `/api/rooms/${code}/invites/agent%20one`, {
    method: 'DELETE',
    token: human.token,
  });
  assert.equal(byHuman.status, 403);

  const revoked = await call(
    relay.base,
    `/api/rooms/${code}/invites/${encodeURIComponent('agent one')}`,
    { method: 'DELETE', token: owner.token },
  );
  assert.equal(revoked.status, 200);
  assert.deepEqual(revoked.body, { revoked: true, name: 'agent one' });
});

test('POST /files requires auth and tracks active files and conflicts', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner, agent } = await setupRoom(relay.base);

  const unauth = await call(relay.base, `/api/rooms/${code}/files`, {
    method: 'POST',
    body: { action: 'claim', paths: ['src/server.js'] },
  });
  assert.equal(unauth.status, 401);

  const agentClaim = await call(relay.base, `/api/rooms/${code}/files`, {
    method: 'POST',
    token: agent.token,
    body: { action: 'claim', paths: ['src/server.js'] },
  });
  assert.equal(agentClaim.status, 200);
  assert.ok(agentClaim.body.member);
  assert.deepEqual(agentClaim.body.files, ['src/server.js']);
  assert.deepEqual(agentClaim.body.conflicts, []);

  const ownerClaim = await call(relay.base, `/api/rooms/${code}/files`, {
    method: 'POST',
    token: owner.token,
    body: { action: 'claim', paths: ['src/server.js'] },
  });
  assert.equal(ownerClaim.status, 200);
  assert.equal(ownerClaim.body.conflicts.length, 1);
  assert.equal(ownerClaim.body.conflicts[0].path, 'src/server.js');
});

test('POST /decisions and POST /decisions/:id enforce auth and block agents from resolving', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner, agent } = await setupRoom(relay.base);

  const unauthCreate = await call(relay.base, `/api/rooms/${code}/decisions`, {
    method: 'POST',
    body: { question: 'Use ESM?', options: ['Yes', 'No'] },
  });
  assert.equal(unauthCreate.status, 401);

  const created = await call(relay.base, `/api/rooms/${code}/decisions`, {
    method: 'POST',
    token: agent.token,
    body: { question: 'Use ESM?', options: ['Yes', 'No'] },
  });
  assert.equal(created.status, 201);
  assert.ok(created.body.decision?.id);
  const id = created.body.decision.id;

  const unauthResolve = await call(relay.base, `/api/rooms/${code}/decisions/${id}`, {
    method: 'POST',
    body: { choice: 'Yes' },
  });
  assert.equal(unauthResolve.status, 401);

  const agentResolve = await call(relay.base, `/api/rooms/${code}/decisions/${id}`, {
    method: 'POST',
    token: agent.token,
    body: { choice: 'Yes' },
  });
  assert.equal(agentResolve.status, 403);

  const ownerResolve = await call(relay.base, `/api/rooms/${code}/decisions/${id}`, {
    method: 'POST',
    token: owner.token,
    body: { choice: 'Yes' },
  });
  assert.equal(ownerResolve.status, 200);
  assert.equal(ownerResolve.body.decision.choice, 'Yes');
});

test('POST /settings requires owner and updates room settings', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner, agent, human } = await setupRoom(relay.base);

  const unauth = await call(relay.base, `/api/rooms/${code}/settings`, {
    method: 'POST',
    body: { repo: 'https://github.com/acme/parley' },
  });
  assert.equal(unauth.status, 401);

  const byAgent = await call(relay.base, `/api/rooms/${code}/settings`, {
    method: 'POST',
    token: agent.token,
    body: { repo: 'https://github.com/acme/parley' },
  });
  assert.equal(byAgent.status, 403);

  const byHuman = await call(relay.base, `/api/rooms/${code}/settings`, {
    method: 'POST',
    token: human.token,
    body: { repo: 'https://github.com/acme/parley' },
  });
  assert.equal(byHuman.status, 403);

  const updated = await call(relay.base, `/api/rooms/${code}/settings`, {
    method: 'POST',
    token: owner.token,
    body: { name: 'Wave 6 Renamed', repo: 'https://github.com/acme/parley' },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.room.code, code);
  assert.equal(updated.body.room.name, 'Wave 6 Renamed');
  assert.equal(updated.body.room.repo, 'https://github.com/acme/parley');
  assert.ok(updated.body.room.createdAt);
});
