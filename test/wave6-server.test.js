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

  // An invite join is always an agent seat, so a real human knocks on the party code and is admitted.
  const human = await knockAndAdmit(base, code, ownerJoin.body.token, 'partner');
  const humanAdmin = await knockAndAdmit(base, code, ownerJoin.body.token, 'warden');
  const promote = await call(base, `/api/rooms/${code}/members/${humanAdmin.member.id}`, {
    method: 'POST',
    token: ownerJoin.body.token,
    body: { action: 'promote' },
  });
  assert.equal(promote.status, 200);
  assert.equal(promote.body.member.role, 'admin');

  return {
    code,
    owner: ownerJoin.body,
    agent: agentJoin.body,
    human,
    humanAdmin,
  };
}

async function knockAndAdmit(base, code, ownerToken, name) {
  const knock = await call(base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name, kind: 'human' },
  });
  assert.equal(knock.status, 202);
  assert.equal(knock.body.member.kind, 'human');
  assert.equal(knock.body.pending, true);
  const admit = await call(base, `/api/rooms/${code}/members/${knock.body.member.id}`, {
    method: 'POST',
    token: ownerToken,
    body: { action: 'admit' },
  });
  assert.equal(admit.status, 200);
  assert.equal(admit.body.member.state, 'admitted');
  return knock.body;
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
  const { code, owner, agent, human, humanAdmin } = await setupRoom(relay.base);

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

  const humanResolve = await call(relay.base, `/api/rooms/${code}/decisions/${id}`, {
    method: 'POST',
    token: human.token,
    body: { choice: 'Yes' },
  });
  assert.equal(humanResolve.status, 403);

  const ownerResolve = await call(relay.base, `/api/rooms/${code}/decisions/${id}`, {
    method: 'POST',
    token: owner.token,
    body: { choice: 'Yes' },
  });
  assert.equal(ownerResolve.status, 200);
  assert.equal(ownerResolve.body.decision.choice, 'Yes');

  // A promoted human admin resolves too.
  const second = await call(relay.base, `/api/rooms/${code}/decisions`, {
    method: 'POST',
    token: agent.token,
    body: { question: 'Ship it?', options: ['Yes', 'No'] },
  });
  assert.equal(second.status, 201);
  const adminResolve = await call(relay.base, `/api/rooms/${code}/decisions/${second.body.decision.id}`, {
    method: 'POST',
    token: humanAdmin.token,
    body: { choice: 'No' },
  });
  assert.equal(adminResolve.status, 200);
  assert.equal(adminResolve.body.decision.resolvedBy, humanAdmin.member.id);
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

test('POST /settings needs a name or repo key and keeps the repo on a typo (C9)', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner } = await setupRoom(relay.base);

  const repo = 'https://github.com/acme/parley';
  const initial = await call(relay.base, `/api/rooms/${code}/settings`, {
    method: 'POST',
    token: owner.token,
    body: { name: 'Wave 6', repo },
  });
  assert.equal(initial.status, 200);

  const renamed = await call(relay.base, `/api/rooms/${code}/settings`, {
    method: 'POST',
    token: owner.token,
    body: { name: 'Wave 6 Renamed' },
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.room.repo, repo);

  for (const body of [{}, { repos: 'https://github.com/acme/evil' }]) {
    const rejected = await call(relay.base, `/api/rooms/${code}/settings`, {
      method: 'POST',
      token: owner.token,
      body,
    });
    assert.equal(rejected.status, 400, `settings ${JSON.stringify(body)} should return 400`);
    assert.equal(rejected.body?.error, 'nothing_to_update');
  }

  const after = await call(relay.base, `/api/rooms/${code}`, { token: owner.token });
  assert.equal(after.body.room.name, 'Wave 6 Renamed');
  assert.equal(after.body.room.repo, repo);
});

test('invite names "." and ".." are rejected as invalid_name (C10)', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner } = await setupRoom(relay.base);

  for (const name of ['.', '..']) {
    const res = await call(relay.base, `/api/rooms/${code}/invites`, {
      method: 'POST',
      token: owner.token,
      body: { name, client: 'test' },
    });
    assert.equal(res.status, 400, `invite named ${JSON.stringify(name)} should return 400`);
    assert.equal(res.body?.error, 'invalid_name');
  }
});

test('POST /tasks reports file conflicts and claiming the task copies its files into the claims (C4)', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner, agent } = await setupRoom(relay.base);

  const agentClaim = await call(relay.base, `/api/rooms/${code}/files`, {
    method: 'POST',
    token: agent.token,
    body: { action: 'claim', paths: ['src/one.js'] },
  });
  assert.equal(agentClaim.status, 200);

  const created = await call(relay.base, `/api/rooms/${code}/tasks`, {
    method: 'POST',
    token: owner.token,
    body: { title: 'Wire it up', files: ['src/one.js', 'src/two.js'] },
  });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.conflicts, [
    { path: 'src/one.js', holders: [{ id: agent.member.id, name: 'codex' }] },
  ]);

  const ownerClaim = await call(relay.base, `/api/rooms/${code}/files`, {
    method: 'POST',
    token: owner.token,
    body: { action: 'claim', paths: ['src/two.js'] },
  });
  assert.equal(ownerClaim.status, 200);

  const claimed = await call(relay.base, `/api/rooms/${code}/tasks/${created.body.task.id}`, {
    method: 'POST',
    token: agent.token,
    body: { action: 'claim' },
  });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body.task.owner, agent.member.id);
  assert.deepEqual(claimed.body.conflicts, [
    { path: 'src/two.js', holders: [{ id: owner.member.id, name: 'owner' }] },
  ]);

  const snapshot = await call(relay.base, `/api/rooms/${code}`, { token: owner.token });
  const agentRow = snapshot.body.members.find((member) => member.id === agent.member.id);
  assert.deepEqual([...agentRow.files].sort(), ['src/one.js', 'src/two.js']);
});

test('POST /files clear lets an admin clear another member\'s claims only (C5)', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner, agent, human } = await setupRoom(relay.base);

  const claimed = await call(relay.base, `/api/rooms/${code}/files`, {
    method: 'POST',
    token: agent.token,
    body: { action: 'claim', paths: ['src/a.js', 'src/b.js'] },
  });
  assert.equal(claimed.status, 200);

  const byHuman = await call(relay.base, `/api/rooms/${code}/files`, {
    method: 'POST',
    token: human.token,
    body: { action: 'clear', member: agent.member.id },
  });
  assert.equal(byHuman.status, 403);
  assert.equal(byHuman.body?.error, 'forbidden');

  const badAction = await call(relay.base, `/api/rooms/${code}/files`, {
    method: 'POST',
    token: owner.token,
    body: { action: 'claim', member: agent.member.id },
  });
  assert.equal(badAction.status, 400);
  assert.equal(badAction.body?.error, 'invalid_action');

  const unknown = await call(relay.base, `/api/rooms/${code}/files`, {
    method: 'POST',
    token: owner.token,
    body: { action: 'clear', member: 'nope' },
  });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body?.error, 'member_not_found');

  const cleared = await call(relay.base, `/api/rooms/${code}/files`, {
    method: 'POST',
    token: owner.token,
    body: { action: 'clear', member: agent.member.id },
  });
  assert.equal(cleared.status, 200);

  const snapshot = await call(relay.base, `/api/rooms/${code}`, { token: owner.token });
  assert.deepEqual(snapshot.body.members.find((member) => member.id === agent.member.id).files, []);

  const events = await call(relay.base, `/api/rooms/${code}/events?since=0`, { token: owner.token });
  const clearEvent = events.body.events.find((event) => event.type === 'files' && event.action === 'clear');
  assert.equal(clearEvent.from, agent.member.id);
  assert.equal(clearEvent.by, owner.member.id);
  assert.deepEqual(clearEvent.paths, []);
});

test('POST /decisions/:id cancel resolves as cancelled and only humans may do it (C6)', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner, agent, human, humanAdmin } = await setupRoom(relay.base);

  const created = await call(relay.base, `/api/rooms/${code}/decisions`, {
    method: 'POST',
    token: agent.token,
    body: { question: 'Ship it?', options: ['Yes', 'No'] },
  });
  assert.equal(created.status, 201);
  const id = created.body.decision.id;

  const humanCancel = await call(relay.base, `/api/rooms/${code}/decisions/${id}`, {
    method: 'POST',
    token: human.token,
    body: { action: 'cancel' },
  });
  assert.equal(humanCancel.status, 403);

  const badAction = await call(relay.base, `/api/rooms/${code}/decisions/${id}`, {
    method: 'POST',
    token: owner.token,
    body: { action: 'nope' },
  });
  assert.equal(badAction.status, 400);
  assert.equal(badAction.body?.error, 'invalid_action');

  const cancelled = await call(relay.base, `/api/rooms/${code}/decisions/${id}`, {
    method: 'POST',
    token: humanAdmin.token,
    body: { action: 'cancel', note: 'superseded' },
  });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.decision.status, 'cancelled');
  assert.equal(cancelled.body.decision.choice, null);
  assert.equal(cancelled.body.decision.note, 'superseded');
  assert.equal(cancelled.body.decision.resolvedBy, humanAdmin.member.id);
  assert.ok(cancelled.body.decision.resolvedAt);

  const again = await call(relay.base, `/api/rooms/${code}/decisions/${id}`, {
    method: 'POST',
    token: owner.token,
    body: { action: 'cancel' },
  });
  assert.equal(again.status, 409);
  assert.equal(again.body?.error, 'already_resolved');

  const second = await call(relay.base, `/api/rooms/${code}/decisions`, {
    method: 'POST',
    token: agent.token,
    body: { question: 'Still useful?', options: ['Yes', 'No'] },
  });
  assert.equal(second.status, 201);
  const ownerCancel = await call(relay.base, `/api/rooms/${code}/decisions/${second.body.decision.id}`, {
    method: 'POST',
    token: owner.token,
    body: { action: 'cancel' },
  });
  assert.equal(ownerCancel.status, 200);
  assert.equal(ownerCancel.body.decision.status, 'cancelled');

  const events = await call(relay.base, `/api/rooms/${code}/events?since=0`, { token: owner.token });
  const cancelledEvent = events.body.events.find(
    (event) => event.type === 'decision' && event.action === 'cancelled',
  );
  assert.equal(cancelledEvent.from, humanAdmin.member.id);
  assert.equal(cancelledEvent.decision.status, 'cancelled');
});

test('decision events keep the decision as it looked when emitted (C7)', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, owner, agent } = await setupRoom(relay.base);

  const created = await call(relay.base, `/api/rooms/${code}/decisions`, {
    method: 'POST',
    token: agent.token,
    body: { question: 'Snapshot?', options: ['Yes', 'No'] },
  });
  assert.equal(created.status, 201);
  const id = created.body.decision.id;

  const resolved = await call(relay.base, `/api/rooms/${code}/decisions/${id}`, {
    method: 'POST',
    token: owner.token,
    body: { choice: 'No' },
  });
  assert.equal(resolved.status, 200);

  const events = await call(relay.base, `/api/rooms/${code}/events?since=0`, { token: owner.token });
  const opened = events.body.events.find((event) => event.type === 'decision' && event.action === 'opened');
  assert.equal(opened.decision.status, 'open');
  assert.equal(opened.decision.choice, null);
  assert.deepEqual(opened.decision.options, ['Yes', 'No']);
  const closed = events.body.events.find((event) => event.type === 'decision' && event.action === 'resolved');
  assert.equal(closed.decision.status, 'resolved');
  assert.equal(closed.decision.choice, 'No');
});

test('GET /events readSeq sets the caller cursor within [0, room.seq] after ack, and /me reports it', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, agent } = await setupRoom(relay.base);

  const readSeq = async () => {
    const me = await call(relay.base, `/api/rooms/${code}/me`, { token: agent.token });
    assert.equal(me.status, 200);
    return me.body.readSeq;
  };

  const acked = await call(relay.base, `/api/rooms/${code}/events?since=0&ack=1`, { token: agent.token });
  assert.equal(acked.status, 200);
  const lastSeq = acked.body.lastSeq;
  assert.ok(lastSeq > 2);
  assert.equal(await readSeq(), lastSeq);

  // readSeq applies after ack, so a truncated reader pulls the cursor back to what it rendered.
  const lowered = await call(relay.base, `/api/rooms/${code}/events?since=0&ack=1&readSeq=2`, {
    token: agent.token,
  });
  assert.equal(lowered.status, 200);
  assert.equal(await readSeq(), 2);

  // Non-numeric values are ignored; out-of-range values clamp to [0, room.seq].
  await call(relay.base, `/api/rooms/${code}/events?since=${lastSeq}&readSeq=not-a-number`, {
    token: agent.token,
  });
  assert.equal(await readSeq(), 2);

  await call(relay.base, `/api/rooms/${code}/events?since=${lastSeq}&readSeq=${lastSeq + 100}`, {
    token: agent.token,
  });
  assert.equal(await readSeq(), lastSeq);

  await call(relay.base, `/api/rooms/${code}/events?since=${lastSeq}&readSeq=-5`, {
    token: agent.token,
  });
  assert.equal(await readSeq(), 0);
});
