import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../src/server.js';

async function listen(server) {
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(0, '127.0.0.1');
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function stop(server) {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function makeServer(dataFile) {
  const server = createServer({ dataFile });
  const base = await listen(server);
  return { server, base };
}

async function makeTestServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-test-'));
  const dataFile = path.join(dir, 'rooms.json');
  const { server, base } = await makeServer(dataFile);
  return {
    server,
    base,
    dir,
    dataFile,
    async cleanup() {
      await stop(server);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function call(base, pathname, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(base + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json;
  try {
    json = await response.json();
  } catch {
    json = undefined;
  }
  return { status: response.status, body: json };
}

async function setupRoom(base, names) {
  const created = await call(base, '/api/rooms', {
    method: 'POST',
    body: { name: 'Project' },
  });
  assert.equal(created.status, 201);
  const code = created.body.code;
  const members = {};
  // The first name is the human owner; the rest are agents seated through invite keys.
  for (const [index, name] of names.entries()) {
    const body = { name, client: 'test' };
    if (index === 0) {
      body.kind = 'human';
      body.token = created.body.ownerKey;
    } else {
      const invite = await call(base, `/api/rooms/${code}/invites`, {
        method: 'POST',
        token: members[names[0]].token,
        body: { name, client: 'test' },
      });
      assert.equal(invite.status, 201, `invite ${name}`);
      body.token = invite.body.key;
    }
    const joined = await call(base, `/api/rooms/${code}/join`, { method: 'POST', body });
    assert.equal(joined.status, 200, `join ${name}`);
    members[name] = joined.body;
  }
  return { code, members, room: created.body };
}

test('creates a room and joins a member', async () => {
  const testServer = await makeTestServer();
  try {
    const created = await call(testServer.base, '/api/rooms', {
      method: 'POST',
      body: { name: 'Pairing' },
    });
    assert.equal(created.status, 201);
    assert.match(created.body.code, /^[A-HJ-NP-Z2-9]{8}$/);
    assert.equal(created.body.name, 'Pairing');

    const joined = await call(
      testServer.base,
      `/api/rooms/${created.body.code.toLowerCase()}/join`,
      {
        method: 'POST',
        body: { name: 'alice', kind: 'human', client: 'web', token: created.body.ownerKey },
      },
    );
    assert.equal(joined.status, 200);
    assert.equal(joined.body.room.code, created.body.code);
    assert.equal(joined.body.room.name, 'Pairing');
    assert.equal(joined.body.member.name, 'alice');
    assert.equal(joined.body.member.kind, 'human');
    assert.equal(joined.body.member.role, 'owner');
    assert.equal(joined.body.member.client, 'web');
    assert.equal(joined.body.member.online, true);
    assert.equal(joined.body.member.token, undefined);
    assert.notEqual(joined.body.token, created.body.ownerKey);
    assert.match(joined.body.token, /^[0-9a-f]{64}$/);
    assert.match(created.body.ownerKey, /^[0-9a-f]{64}$/);
  } finally {
    await testServer.cleanup();
  }
});

test('reconnects with a token and rejects a taken name', async () => {
  const testServer = await makeTestServer();
  try {
    const { code, members } = await setupRoom(testServer.base, ['alice']);

    const conflict = await call(testServer.base, `/api/rooms/${code}/join`, {
      method: 'POST',
      body: { name: 'alice' },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.error, 'name_taken');

    const reconnected = await call(testServer.base, `/api/rooms/${code}/join`, {
      method: 'POST',
      body: { name: 'alice', token: members.alice.token },
    });
    assert.equal(reconnected.status, 200);
    assert.equal(reconnected.body.member.id, members.alice.member.id);
    assert.equal(reconnected.body.token, members.alice.token);
  } finally {
    await testServer.cleanup();
  }
});

test('an invite key seats an agent and doubles as its reconnect token', async () => {
  const testServer = await makeTestServer();
  try {
    const { code, members } = await setupRoom(testServer.base, ['alice']);
    const invite = await call(testServer.base, `/api/rooms/${code}/invites`, {
      method: 'POST',
      token: members.alice.token,
      body: { name: 'bob', client: 'codex' },
    });
    assert.equal(invite.status, 201);
    const key = invite.body.key;

    const joined = await call(testServer.base, `/api/rooms/${code}/join`, {
      method: 'POST',
      body: { name: 'bob', client: 'codex', token: key },
    });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.token, key);
    assert.equal(joined.body.member.name, 'bob');

    const snapshot = await call(testServer.base, `/api/rooms/${code}`, { token: key });
    assert.equal(snapshot.status, 200);
    assert.equal(
      snapshot.body.members.find((member) => member.name === 'bob')?.id,
      joined.body.member.id,
    );

    const rejoined = await call(testServer.base, `/api/rooms/${code}/join`, {
      method: 'POST',
      body: { name: 'bob', client: 'codex', token: key },
    });
    assert.equal(rejoined.status, 200);
    assert.equal(rejoined.body.member.id, joined.body.member.id);
    assert.equal(rejoined.body.token, key);
  } finally {
    await testServer.cleanup();
  }
});

test('rejects malformed and already-used join tokens', async () => {
  const testServer = await makeTestServer();
  try {
    const { code, members } = await setupRoom(testServer.base, ['alice']);

    const malformed = await call(testServer.base, `/api/rooms/${code}/join`, {
      method: 'POST',
      body: { name: 'bob', token: 'not-a-token' },
    });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.error, 'bad_token');

    const reused = await call(testServer.base, `/api/rooms/${code}/join`, {
      method: 'POST',
      body: { name: 'bob', token: members.alice.token },
    });
    assert.equal(reused.status, 400);
    assert.equal(reused.body.error, 'bad_token');

    const snapshot = await call(testServer.base, `/api/rooms/${code}`, {
      token: members.alice.token,
    });
    assert.equal(snapshot.body.members.length, 1);
  } finally {
    await testServer.cleanup();
  }
});

test('requires a valid token and returns 404 for unknown rooms', async () => {
  const testServer = await makeTestServer();
  try {
    const { code, members } = await setupRoom(testServer.base, ['alice']);

    const missing = await call(testServer.base, `/api/rooms/${code}`);
    assert.equal(missing.status, 401);

    const bad = await call(testServer.base, `/api/rooms/${code}`, { token: 'nope' });
    assert.equal(bad.status, 401);

    const unknown = await call(testServer.base, '/api/rooms/000000', {
      token: members.alice.token,
    });
    assert.equal(unknown.status, 401);

    const unknownJoin = await call(testServer.base, '/api/rooms/000000/join', {
      method: 'POST',
      body: { name: 'bob' },
    });
    assert.equal(unknownJoin.status, 404);
  } finally {
    await testServer.cleanup();
  }
});

test('posts messages and exposes events without tokens', async () => {
  const testServer = await makeTestServer();
  try {
    const { code, members } = await setupRoom(testServer.base, ['alice', 'bob']);
    const alice = members.alice;
    const bob = members.bob;

    const before = await call(testServer.base, `/api/rooms/${code}`, {
      token: alice.token,
    });
    assert.equal(before.status, 200);
    assert.ok(Array.isArray(before.body.members));
    assert.ok(Array.isArray(before.body.tasks));
    assert.equal(typeof before.body.lastSeq, 'number');
    const snapshotJson = JSON.stringify(before.body);
    assert.ok(!snapshotJson.includes(alice.token));
    assert.ok(!snapshotJson.includes(bob.token));

    const sent = await call(testServer.base, `/api/rooms/${code}/messages`, {
      method: 'POST',
      token: alice.token,
      body: { text: 'hello from alice', to: bob.member.id },
    });
    assert.equal(sent.status, 201);
    assert.equal(sent.body.event.type, 'message');
    assert.equal(sent.body.event.text, 'hello from alice');
    assert.equal(sent.body.event.to, bob.member.id);
    assert.equal(sent.body.event.from, alice.member.id);
    assert.equal(sent.body.event.seq, before.body.lastSeq + 1);

    const events = await call(
      testServer.base,
      `/api/rooms/${code}/events?since=${before.body.lastSeq}`,
      { token: bob.token },
    );
    assert.equal(events.status, 200);
    assert.equal(events.body.events.length, 1);
    assert.equal(events.body.events[0].text, 'hello from alice');
    assert.equal(events.body.lastSeq, sent.body.event.seq);
    assert.ok(!JSON.stringify(events.body).includes(alice.token));

    const none = await call(
      testServer.base,
      `/api/rooms/${code}/events?since=${sent.body.event.seq}`,
      { token: bob.token },
    );
    assert.equal(none.status, 200);
    assert.deepEqual(none.body.events, []);

    const status = await call(testServer.base, `/api/rooms/${code}/status`, {
      method: 'POST',
      token: alice.token,
      body: { status: 'editing src/auth.js' },
    });
    assert.equal(status.status, 200);
    assert.equal(status.body.member.status, 'editing src/auth.js');
  } finally {
    await testServer.cleanup();
  }
});

test('long-poll resolves promptly when another member posts', async () => {
  const testServer = await makeTestServer();
  try {
    const { code, members } = await setupRoom(testServer.base, ['alice', 'bob']);
    const before = await call(testServer.base, `/api/rooms/${code}`, {
      token: members.bob.token,
    });

    const started = Date.now();
    const polling = call(
      testServer.base,
      `/api/rooms/${code}/events?since=${before.body.lastSeq}&wait=5`,
      { token: members.bob.token },
    );
    for (
      let attempt = 0;
      attempt < 100 && testServer.server.store.waiters.size === 0;
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(testServer.server.store.waiters.size > 0, 'long-poll registered');
    await call(testServer.base, `/api/rooms/${code}/messages`, {
      method: 'POST',
      token: members.alice.token,
      body: { text: 'wake up' },
    });
    const polled = await polling;
    const elapsed = Date.now() - started;

    assert.equal(polled.status, 200);
    assert.ok(elapsed < 2000, `long-poll took ${elapsed}ms`);
    assert.equal(polled.body.events.length, 1);
    assert.equal(polled.body.events[0].text, 'wake up');
    assert.equal(polled.body.events[0].seq, before.body.lastSeq + 1);
  } finally {
    await testServer.cleanup();
  }
});

test('runs the task lifecycle and enforces ownership', async () => {
  const testServer = await makeTestServer();
  try {
    const { code, members } = await setupRoom(testServer.base, ['alice', 'bob']);
    const alice = members.alice;
    const bob = members.bob;

    const added = await call(testServer.base, `/api/rooms/${code}/tasks`, {
      method: 'POST',
      token: alice.token,
      body: { title: 'Fix login', description: 'Session cookie is dropped' },
    });
    assert.equal(added.status, 201);
    assert.equal(added.body.task.id, 1);
    assert.equal(added.body.task.status, 'open');
    assert.equal(added.body.task.owner, null);
    assert.equal(added.body.task.createdBy, alice.member.id);

    const claimed = await call(testServer.base, `/api/rooms/${code}/tasks/1`, {
      method: 'POST',
      token: alice.token,
      body: { action: 'claim' },
    });
    assert.equal(claimed.status, 200);
    assert.equal(claimed.body.task.status, 'claimed');
    assert.equal(claimed.body.task.owner, alice.member.id);

    const secondClaim = await call(testServer.base, `/api/rooms/${code}/tasks/1`, {
      method: 'POST',
      token: bob.token,
      body: { action: 'claim' },
    });
    assert.equal(secondClaim.status, 409);
    assert.equal(secondClaim.body.error, 'already_claimed');
    assert.equal(secondClaim.body.task.id, 1);

    const forbidden = await call(testServer.base, `/api/rooms/${code}/tasks/1`, {
      method: 'POST',
      token: bob.token,
      body: { action: 'done', note: 'bob tried' },
    });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.error, 'not_owner');

    const done = await call(testServer.base, `/api/rooms/${code}/tasks/1`, {
      method: 'POST',
      token: alice.token,
      body: { action: 'done', note: 'changed src/login.js' },
    });
    assert.equal(done.status, 200);
    assert.equal(done.body.task.status, 'done');
    assert.equal(done.body.task.notes.length, 1);
    assert.equal(done.body.task.notes[0].by, alice.member.id);
    assert.equal(done.body.task.notes[0].text, 'changed src/login.js');

    const snapshot = await call(testServer.base, `/api/rooms/${code}`, {
      token: bob.token,
    });
    assert.equal(snapshot.body.tasks[0].status, 'done');
  } finally {
    await testServer.cleanup();
  }
});

test('persists rooms and tokens across a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-test-'));
  const dataFile = path.join(dir, 'rooms.json');
  let first;
  let code;
  let token;
  let memberId;

  try {
    first = await makeServer(dataFile);
    const { code: roomCode, members } = await setupRoom(first.base, ['alice']);
    code = roomCode;
    token = members.alice.token;
    memberId = members.alice.member.id;

    const sent = await call(first.base, `/api/rooms/${code}/messages`, {
      method: 'POST',
      token,
      body: { text: 'persist me' },
    });
    assert.equal(sent.status, 201);

    await first.server.store.flush();
    await stop(first.server);
    first = null;

    const second = await makeServer(dataFile);
    try {
      const snapshot = await call(second.base, `/api/rooms/${code}`, { token });
      assert.equal(snapshot.status, 200);
      assert.equal(snapshot.body.room.code, code);
      assert.equal(snapshot.body.room.name, 'Project');
      assert.equal(snapshot.body.members.length, 1);
      assert.equal(snapshot.body.members[0].id, memberId);
      assert.ok(snapshot.body.lastSeq >= 2);

      const events = await call(
        second.base,
        `/api/rooms/${code}/events?since=0`,
        { token },
      );
      assert.equal(events.status, 200);
      assert.ok(events.body.events.some((event) => event.text === 'persist me'));

      const reconnected = await call(
        second.base,
        `/api/rooms/${code}/join`,
        { method: 'POST', body: { name: 'alice', token } },
      );
      assert.equal(reconnected.status, 200);
      assert.equal(reconnected.body.member.id, memberId);
      assert.equal(reconnected.body.token, token);

      const conflict = await call(
        second.base,
        `/api/rooms/${code}/join`,
        { method: 'POST', body: { name: 'alice' } },
      );
      assert.equal(conflict.status, 409);
    } finally {
      await stop(second.server);
    }
  } finally {
    if (first) await stop(first.server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects oversized messages', async () => {
  const testServer = await makeTestServer();
  try {
    const { code, members } = await setupRoom(testServer.base, ['alice']);

    const tooLong = await call(testServer.base, `/api/rooms/${code}/messages`, {
      method: 'POST',
      token: members.alice.token,
      body: { text: 'x'.repeat(8001) },
    });
    assert.equal(tooLong.status, 400);

    const tooBig = await call(testServer.base, `/api/rooms/${code}/messages`, {
      method: 'POST',
      token: members.alice.token,
      body: { text: 'x'.repeat(70 * 1024) },
    });
    assert.equal(tooBig.status, 413);
  } finally {
    await testServer.cleanup();
  }
});
