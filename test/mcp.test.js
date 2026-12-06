import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createServer } from '../src/server.js';
import { createBridge } from '../src/mcp.js';

const RELAY_URL = 'http://relay.test';

function now() {
  return new Date().toISOString();
}

function createFakeRelay() {
  const rooms = new Map();
  const requests = [];

  const json = (status, body) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  const publicMember = (member) => {
    const { token, ...pub } = member;
    return { ...pub, online: true };
  };

  function emit(room, type, from, payload = {}) {
    room.seq += 1;
    const event = { seq: room.seq, ts: now(), type, from, ...payload };
    room.events.push(event);
    return event;
  }

  function makeRoom(code, name) {
    const room = {
      code,
      name,
      createdAt: now(),
      members: [],
      tasks: [],
      events: [],
      seq: 0,
    };
    rooms.set(code, room);
    return room;
  }

  function addMember(code, { name, client = 'agent', token = `token-${name}` }) {
    const room = rooms.get(code);
    const member = {
      id: `m${room.members.length + 1}`,
      name,
      kind: 'agent',
      client,
      token,
      joinedAt: now(),
      lastSeen: now(),
      status: '',
    };
    room.members.push(member);
    emit(room, 'join', member.id, { member: publicMember(member) });
    return member;
  }

  function findRoom(code) {
    return rooms.get(String(code).toUpperCase()) ?? null;
  }

  function authed(room, headers = {}) {
    const raw = headers.authorization ?? headers.Authorization ?? '';
    const token = raw.replace(/^Bearer\s+/i, '');
    return room.members.find((member) => member.token === token) ?? null;
  }

  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    const headers = init.headers ?? {};
    requests.push({ method, path: url.pathname, search: url.searchParams, body, headers });

    let match;

    if (method === 'POST' && url.pathname === '/api/rooms') {
      const room = makeRoom('ABC123', body?.name ?? 'Parley room');
      return json(201, { code: room.code, name: room.name, ownerKey: 'f'.repeat(64) });
    }

    if ((match = url.pathname.match(/^\/api\/rooms\/([^/]+)\/join$/)) && method === 'POST') {
      const room = findRoom(match[1]);
      if (!room) return json(404, { error: 'not_found' });
      const existing = room.members.find(
        (member) => member.name.toLowerCase() === body.name.trim().toLowerCase(),
      );
      if (existing) {
        if (body.token !== existing.token) return json(409, { error: 'name_taken' });
        existing.lastSeen = now();
        return json(200, {
          member: publicMember(existing),
          token: existing.token,
          room: { code: room.code, name: room.name },
        });
      }
      const member = addMember(room.code, { name: body.name.trim(), client: body.client });
      return json(200, {
        member: publicMember(member),
        token: member.token,
        room: { code: room.code, name: room.name },
      });
    }

    if ((match = url.pathname.match(/^\/api\/rooms\/([^/]+)\/messages$/)) && method === 'POST') {
      const room = findRoom(match[1]);
      if (!room) return json(404, { error: 'not_found' });
      const member = authed(room, headers);
      if (!member) return json(401, { error: 'unauthorized' });
      const event = emit(room, 'message', member.id, { text: body.text, to: body.to ?? null });
      return json(201, { event });
    }

    if ((match = url.pathname.match(/^\/api\/rooms\/([^/]+)\/events$/)) && method === 'GET') {
      const room = findRoom(match[1]);
      if (!room) return json(404, { error: 'not_found' });
      if (!authed(room, headers)) return json(401, { error: 'unauthorized' });
      const since = Number(url.searchParams.get('since') ?? 0);
      return json(200, {
        events: room.events.filter((event) => event.seq > since),
        lastSeq: room.seq,
      });
    }

    if ((match = url.pathname.match(/^\/api\/rooms\/([^/]+)\/status$/)) && method === 'POST') {
      const room = findRoom(match[1]);
      if (!room) return json(404, { error: 'not_found' });
      const member = authed(room, headers);
      if (!member) return json(401, { error: 'unauthorized' });
      member.status = body.status;
      member.lastSeen = now();
      emit(room, 'status', member.id, { status: body.status });
      return json(200, { member: publicMember(member) });
    }

    if ((match = url.pathname.match(/^\/api\/rooms\/([^/]+)\/tasks$/)) && method === 'POST') {
      const room = findRoom(match[1]);
      if (!room) return json(404, { error: 'not_found' });
      const member = authed(room, headers);
      if (!member) return json(401, { error: 'unauthorized' });
      const task = {
        id: room.tasks.length + 1,
        title: body.title,
        description: body.description ?? '',
        status: 'open',
        owner: null,
        notes: [],
        createdBy: member.id,
        createdAt: now(),
        updatedAt: now(),
      };
      room.tasks.push(task);
      emit(room, 'task', member.id, { task, action: 'created' });
      return json(201, { task });
    }

    if ((match = url.pathname.match(/^\/api\/rooms\/([^/]+)\/tasks\/(\d+)$/)) && method === 'POST') {
      const room = findRoom(match[1]);
      if (!room) return json(404, { error: 'not_found' });
      const member = authed(room, headers);
      if (!member) return json(401, { error: 'unauthorized' });
      const task = room.tasks.find((candidate) => candidate.id === Number(match[2]));
      if (!task) return json(404, { error: 'not_found' });
      if (body.action === 'claim' && task.status !== 'open') {
        return json(409, { error: 'already_claimed', task });
      }
      if (body.action === 'claim') {
        task.status = 'claimed';
        task.owner = member.id;
      }
      task.updatedAt = now();
      emit(room, 'task', member.id, { task, action: body.action });
      return json(200, { task });
    }

    if ((match = url.pathname.match(/^\/api\/rooms\/([^/]+)$/)) && method === 'GET') {
      const room = findRoom(match[1]);
      if (!room) return json(404, { error: 'not_found' });
      const member = authed(room, headers);
      if (!member) return json(401, { error: 'unauthorized' });
      member.lastSeen = now();
      return json(200, {
        room: { code: room.code, name: room.name, createdAt: room.createdAt },
        members: room.members.map(publicMember),
        tasks: room.tasks,
        lastSeq: room.seq,
      });
    }

    return json(404, { error: 'not_found' });
  };

  return { rooms, requests, fetchImpl, makeRoom, addMember, emit };
}

async function withSessionFile(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'parley-mcp-'));
  try {
    await fn(path.join(dir, 'sessions.json'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function bridgeFor(relay, sessionFile, extra = {}) {
  return createBridge({
    url: RELAY_URL,
    fetchImpl: relay.fetchImpl,
    sessionFile,
    room: '',
    name: '',
    ...extra,
  });
}

test('join caches the token and a second bridge reconnects with it', async () => {
  await withSessionFile(async (sessionFile) => {
    const relay = createFakeRelay();
    relay.makeRoom('ABC123', 'Demo');

    const first = bridgeFor(relay, sessionFile);
    const joined = await first.join({ code: 'abc123', name: 'alice', client: 'claude-code' });
    assert.match(joined, /ABC123/);

    const saved = JSON.parse(await readFile(sessionFile, 'utf8'));
    const token = saved[`${RELAY_URL}|ABC123|alice`];
    assert.match(token, /^token-alice$/);

    const joins = relay.requests.filter((request) => request.path.endsWith('/join'));
    assert.equal(joins.length, 1);
    assert.equal(joins[0].body.token, undefined);

    const second = bridgeFor(relay, sessionFile);
    await second.join({ code: 'ABC123', name: 'alice', client: 'claude-code' });

    const after = relay.requests.filter((request) => request.path.endsWith('/join'));
    assert.equal(after.length, 2);
    assert.equal(after[1].body.token, token);
    assert.equal(relay.rooms.get('ABC123').members.length, 1);
  });
});

test('create_room joins under your_name', async () => {
  await withSessionFile(async (sessionFile) => {
    const relay = createFakeRelay();
    const bridge = bridgeFor(relay, sessionFile, { client: 'claude-code' });

    const result = await bridge.createRoom({ name: 'Login sprint', your_name: 'alice' });

    assert.match(result, /ABC123/);
    assert.match(result, /\/r\/ABC123#claim=f{64}/);
    assert.match(result, /Don't share it/);
    const room = relay.rooms.get('ABC123');
    assert.equal(room.name, 'Login sprint');
    assert.equal(room.members.length, 1);
    assert.equal(room.members[0].name, 'alice');
    assert.equal(room.members[0].client, 'claude-code');
  });
});

test('send resolves a member name to its id', async () => {
  await withSessionFile(async (sessionFile) => {
    const relay = createFakeRelay();
    relay.makeRoom('ABC123', 'Demo');
    const bob = relay.addMember('ABC123', { name: 'bob', client: 'codex' });

    const bridge = bridgeFor(relay, sessionFile);
    await bridge.join({ code: 'ABC123', name: 'alice', client: 'claude-code' });
    const result = await bridge.send({ text: 'hello', to: 'bob' });

    assert.match(result, /Sent to bob/);
    const message = relay.requests.find((request) => request.path.endsWith('/messages'));
    assert.equal(message.body.text, 'hello');
    assert.equal(message.body.to, bob.id);
  });
});

test('read advances the cursor and returns only newer events', async () => {
  await withSessionFile(async (sessionFile) => {
    const relay = createFakeRelay();
    const room = relay.makeRoom('ABC123', 'Demo');
    const bob = relay.addMember('ABC123', { name: 'bob', client: 'codex' });
    relay.emit(room, 'message', bob.id, { text: 'hello alice', to: null });

    const bridge = bridgeFor(relay, sessionFile);
    await bridge.join({ code: 'ABC123', name: 'alice', client: 'claude-code' });

    const first = await bridge.read();
    assert.match(first, /hello alice/);

    relay.emit(room, 'message', bob.id, { text: 'second message', to: null });
    const second = await bridge.read();
    assert.match(second, /second message/);
    assert.doesNotMatch(second, /hello alice/);
  });
});

test('room and read show the latest task note and member status', async () => {
  await withSessionFile(async (sessionFile) => {
    const relay = createFakeRelay();
    const room = relay.makeRoom('ABC123', 'Demo');
    const bob = relay.addMember('ABC123', { name: 'bob', client: 'codex' });
    bob.status = 'reviewing auth';
    room.tasks.push({
      id: 1,
      title: 'Build login API',
      description: '',
      status: 'done',
      owner: bob.id,
      notes: [
        { by: bob.id, at: '2026-01-01T00:00:00.000Z', text: 'initial note' },
        { by: bob.id, at: '2026-01-01T00:01:00.000Z', text: 'files: src/auth.js' },
      ],
      createdBy: bob.id,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:01:00.000Z',
    });
    relay.emit(room, 'task', bob.id, { task: room.tasks[0], action: 'done' });

    const bridge = bridgeFor(relay, sessionFile);
    await bridge.join({ code: 'ABC123', name: 'alice', client: 'claude-code' });

    const board = await bridge.room();
    assert.ok(board.includes('#1 [done] Build login API — bob · "files: src/auth.js"'));
    assert.match(board, /bob \(codex\) online — reviewing auth/);
    assert.doesNotMatch(board, /initial note/);

    const events = await bridge.read();
    assert.match(events, /task #1 done by bob — "files: src\/auth\.js"/);
    assert.doesNotMatch(events, /initial note/);
  });
});

test('claiming a task claimed by someone else names the owner', async () => {
  await withSessionFile(async (sessionFile) => {
    const relay = createFakeRelay();
    const room = relay.makeRoom('ABC123', 'Demo');
    const bob = relay.addMember('ABC123', { name: 'bob', client: 'codex' });
    room.tasks.push({
      id: 1,
      title: 'Fix auth',
      description: '',
      status: 'claimed',
      owner: bob.id,
      notes: [],
      createdBy: bob.id,
      createdAt: now(),
      updatedAt: now(),
    });

    const bridge = bridgeFor(relay, sessionFile);
    await bridge.join({ code: 'ABC123', name: 'alice', client: 'claude-code' });

    await assert.rejects(
      () => bridge.task({ id: 1, action: 'claim' }),
      (error) => {
        assert.match(error.message, /already claimed by:[\s\S]*bob/);
        return true;
      },
    );
  });
});

test('sending before joining reports the not-in-room error', async () => {
  await withSessionFile(async (sessionFile) => {
    const relay = createFakeRelay();
    const bridge = bridgeFor(relay, sessionFile);

    await assert.rejects(
      () => bridge.send({ text: 'hello' }),
      /Not in a room\. Call parley_join with the party code\./,
    );
  });
});

async function startHttpRelay() {
  const dir = await mkdtemp(path.join(tmpdir(), 'parley-http-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json') });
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
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('serves MCP over Streamable HTTP with invite keys (Bearer header or query)', async () => {
  const relay = await startHttpRelay();
  const clients = [];
  try {
    const post = async (pathname, body, token) => {
      const res = await fetch(`${relay.base}${pathname}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const created = await post('/api/rooms', { name: 'Remote pair' });
    assert.equal(created.status, 201);
    const { code, ownerKey } = created.body;
    const host = await post(`/api/rooms/${code}/join`, { name: 'host', kind: 'human', token: ownerKey });
    const seat = async (name) =>
      (await post(`/api/rooms/${code}/invites`, { name }, host.body.token)).body.key;

    const keyA = await seat('alice');
    const keyB = await seat('bob');
    const connect = async (name, key, viaHeader) => {
      const url = new URL(`${relay.base}/mcp?room=${code}&name=${name}&client=claude-code${viaHeader ? '' : `&key=${key}`}`);
      const transport = new StreamableHTTPClientTransport(
        url,
        viaHeader ? { requestInit: { headers: { authorization: `Bearer ${key}` } } } : {},
      );
      const client = new Client({ name: `test-${name}`, version: '1.0.0' });
      clients.push(client);
      await client.connect(transport);
      return client;
    };

    const alice = await connect('alice', keyA, true);
    const listed = await alice.listTools();
    assert.deepEqual(
      listed.tools.map((tool) => tool.name).sort(),
      [
        'parley_create_room',
        'parley_join',
        'parley_read',
        'parley_room',
        'parley_send',
        'parley_set_repo',
        'parley_status',
        'parley_task',
        'parley_task_add',
      ],
    );

    const sent = await alice.callTool({
      name: 'parley_send',
      arguments: { text: 'hello from alice' },
    });
    assert.equal(sent.isError, undefined);
    assert.match(sent.content[0].text, /Message sent\./);

    const bob = await connect('bob', keyB, false);
    const read = await bob.callTool({ name: 'parley_read', arguments: {} });
    assert.equal(read.isError, undefined);
    assert.match(read.content[0].text, /hello from alice/);

    const reconnect = await connect('alice', keyA, true);
    const room = await reconnect.callTool({ name: 'parley_room', arguments: {} });
    assert.equal(room.isError, undefined);
    assert.doesNotMatch(room.content[0].text, /name_taken/);

    const snapshot = await fetch(`${relay.base}/api/rooms/${code}`, {
      headers: { authorization: `Bearer ${keyA}` },
    });
    assert.equal(snapshot.status, 200);
    const body = await snapshot.json();
    assert.equal(body.members.length, 3);
    assert.equal(body.members.filter((member) => member.name === 'alice').length, 1);
  } finally {
    for (const client of clients) await client.close().catch(() => {});
    await relay.close();
  }
});
