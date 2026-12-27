import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStore } from '../src/store.js';
import { createServer } from '../src/server.js';
import { createBridge } from '../src/mcp.js';

function makeStore(t, limits = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-deps-'));
  const dataFile = path.join(dir, 'rooms.json');
  const stores = [];
  t.after(() => {
    for (const store of stores) store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const open = (extra = {}) => {
    const store = createStore({ dataFile, limits: { ...limits, ...extra } });
    // These tests age lastSeen by hand, as if the relay had been running all along.
    store.startedAt = 0;
    stores.push(store);
    return store;
  };
  return { store: open(), dataFile, open };
}

function hostRoom(store) {
  const created = store.createRoom({ name: 'Dependencies' });
  const owner = store.join(created.code, { name: 'owner', kind: 'human', token: created.ownerKey });
  return { code: created.code, owner };
}

function inviteAgent(store, code, adminToken, name) {
  const invite = store.createInvite(code, adminToken, { name });
  return store.join(code, { name, kind: 'agent', token: invite.key });
}

const ApiCode = (code, extra = {}) => (error) =>
  error.code === code && Object.entries(extra).every(([k, v]) => error.status === v || k !== 'status');

// --- dirty tracking ---------------------------------------------------------

test('write() re-serializes only rooms changed since the last write', (t) => {
  const { store, dataFile, open } = makeStore(t);
  const a = hostRoom(store);
  const b = hostRoom(store);
  store.flush();
  const baseline = store.serializeCount;

  store.flush();
  assert.equal(store.serializeCount, baseline, 'nothing changed: nothing re-serialized');

  store.postMessage(a.code, a.owner.token, { text: 'hello' });
  store.flush();
  assert.equal(store.serializeCount, baseline + 1, 'only the mutated room is re-serialized');

  store.createTask(b.code, b.owner.token, { title: 'persist me' });
  store.flush();
  assert.equal(store.serializeCount, baseline + 2);

  const reopened = open();
  assert.ok(reopened.room(a.code).events.some((e) => e.text === 'hello'));
  assert.equal(reopened.room(b.code).tasks[0].title, 'persist me');
  assert.ok(fs.existsSync(dataFile));
});

// --- task dependencies ------------------------------------------------------

test('blockedBy validation, ready flag, claim refusal and persistence', (t) => {
  const { store, open } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const agent = inviteAgent(store, code, owner.token, 'bot');

  const t1 = store.createTask(code, owner.token, { title: 'first' });
  assert.deepEqual(store.taskView(code, t1).blockedBy, []);
  assert.equal(store.taskView(code, t1).ready, true);
  const t2 = store.createTask(code, owner.token, { title: 'second', blockedBy: [t1.id] });
  assert.deepEqual(t2.blockedBy, [t1.id]);

  const bad = (body) =>
    assert.throws(() => store.createTask(code, owner.token, { title: 'x', ...body }), ApiCode('invalid_dependency'));
  bad({ blockedBy: [999] });
  bad({ blockedBy: [t1.id, t1.id] });
  bad({ blockedBy: 'nope' });
  bad({ blockedBy: ['1'] });
  bad({ blockedBy: Array.from({ length: 11 }, (_, i) => i + 1) });

  const upd = (id, blockedBy) => store.taskAction(code, owner.token, id, { action: 'update', blockedBy });
  assert.throws(() => upd(t1.id, [t1.id]), ApiCode('invalid_dependency'));
  assert.throws(() => upd(t1.id, [t2.id]), ApiCode('invalid_dependency'), 'cycle');
  const t3 = store.createTask(code, owner.token, { title: 'third', blockedBy: [t2.id] });
  assert.throws(() => upd(t1.id, [t3.id]), ApiCode('invalid_dependency'), 'indirect cycle');

  // snapshot flags
  let snap = store.getRoom(code, owner.token).tasks;
  assert.equal(snap.find((x) => x.id === t1.id).ready, true);
  assert.equal(snap.find((x) => x.id === t2.id).ready, false);

  // claim refused while blocker open
  assert.throws(
    () => store.taskAction(code, agent.token, t2.id, { action: 'claim' }),
    (error) =>
      error.status === 409 &&
      error.code === 'blocked_by_open_tasks' &&
      JSON.stringify(error.extra.blockers) === JSON.stringify([t1.id]) &&
      error.extra.task.id === t2.id,
  );

  store.taskAction(code, agent.token, t1.id, { action: 'claim' });
  store.taskAction(code, agent.token, t1.id, { action: 'done' });
  snap = store.getRoom(code, owner.token).tasks;
  assert.equal(snap.find((x) => x.id === t2.id).ready, true);
  store.taskAction(code, agent.token, t2.id, { action: 'claim' });

  // clearing, and persistence round trip
  assert.deepEqual(upd(t3.id, null).blockedBy, []);
  upd(t3.id, [t2.id]);
  store.flush();
  const reopened = open();
  assert.deepEqual(reopened.room(code).tasks.find((x) => x.id === t3.id).blockedBy, [t2.id]);

  // a retired (missing) blocker no longer blocks
  const room = reopened.room(code);
  room.tasks = room.tasks.filter((x) => x.id !== t2.id);
  const view = reopened.getRoom(code, owner.token).tasks.find((x) => x.id === t3.id);
  assert.equal(view.ready, true);
});

test('old tasks on disk load with blockedBy []', (t) => {
  const { store, dataFile, open } = makeStore(t);
  const { code, owner } = hostRoom(store);
  store.createTask(code, owner.token, { title: 'legacy' });
  store.flush();
  const data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  delete data.rooms[0].tasks[0].blockedBy;
  fs.writeFileSync(dataFile, JSON.stringify(data));
  const reopened = open();
  assert.deepEqual(reopened.room(code).tasks[0].blockedBy, []);
  assert.equal(reopened.getRoom(code, owner.token).tasks[0].ready, true);
});

// --- stale flag -------------------------------------------------------------

test('stale members and ownerStale tasks are flagged; the flag itself releases nothing', (t) => {
  const { store } = makeStore(t, { staleMs: 60_000 });
  const { code, owner } = hostRoom(store);
  const agent = inviteAgent(store, code, owner.token, 'bot');
  const idle = inviteAgent(store, code, owner.token, 'idle');
  const task = store.createTask(code, owner.token, { title: 'work' });
  store.taskAction(code, agent.token, task.id, { action: 'claim' });

  const room = store.room(code);
  const old = new Date(Date.now() - 5 * 60_000).toISOString();
  for (const m of room.members) m.lastSeen = old;

  const members = store.visibleMembers(room, room.members[0]);
  const byName = Object.fromEntries(members.map((m) => [m.name, m]));
  assert.equal(byName.bot.stale, true);
  assert.equal(byName.idle.stale, false, 'no claims, not stale');
  assert.equal(byName.owner.stale, false);

  const view = store.taskView(code, room.tasks[0]);
  assert.equal(view.ownerStale, true);
  assert.equal(room.tasks[0].status, 'claimed', 'the stale flag alone does not release');
  assert.equal(room.tasks[0].owner, agent.member.id);

  // a file claim alone also counts; activity clears it
  store.setFiles(code, idle.token, { paths: ['a.js'] });
  for (const m of room.members) m.lastSeen = old;
  assert.equal(store.visibleMembers(room, room.members[0]).find((m) => m.name === 'idle').stale, true);
  store.auth(code, agent.token);
  assert.equal(store.visibleMembers(room, room.members[0]).find((m) => m.name === 'bot').stale, false);
  assert.equal(store.taskView(code, room.tasks[0]).ownerStale, false);
});

// --- REST -------------------------------------------------------------------

test('REST: blockedBy on create/update, ready, claim 409, ownerStale', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-deps-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const call = async (p, { method = 'GET', token, body } = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => undefined) };
  };

  const created = await call('/api/rooms', { method: 'POST', body: { name: 'R' } });
  const code = created.body.code;
  const joined = await call(`/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name: 'owner', kind: 'human', token: created.body.ownerKey },
  });
  const token = joined.body.token;

  const a = await call(`/api/rooms/${code}/tasks`, { method: 'POST', token, body: { title: 'A' } });
  assert.equal(a.status, 201);
  assert.deepEqual(a.body.task.blockedBy, []);
  assert.equal(a.body.task.ready, true);
  assert.equal(a.body.task.ownerStale, false);
  const b = await call(`/api/rooms/${code}/tasks`, {
    method: 'POST',
    token,
    body: { title: 'B', blockedBy: [a.body.task.id] },
  });
  assert.equal(b.status, 201);
  assert.equal(b.body.task.ready, false);

  const invalid = await call(`/api/rooms/${code}/tasks`, {
    method: 'POST',
    token,
    body: { title: 'C', blockedBy: [42] },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error, 'invalid_dependency');

  const cycle = await call(`/api/rooms/${code}/tasks/${a.body.task.id}`, {
    method: 'POST',
    token,
    body: { action: 'update', blockedBy: [b.body.task.id] },
  });
  assert.equal(cycle.status, 400);
  assert.equal(cycle.body.error, 'invalid_dependency');

  const claim = await call(`/api/rooms/${code}/tasks/${b.body.task.id}`, {
    method: 'POST',
    token,
    body: { action: 'claim' },
  });
  assert.equal(claim.status, 409);
  assert.equal(claim.body.error, 'blocked_by_open_tasks');
  assert.deepEqual(claim.body.blockers, [a.body.task.id]);
  assert.equal(claim.body.task.id, b.body.task.id);

  await call(`/api/rooms/${code}/tasks/${a.body.task.id}`, { method: 'POST', token, body: { action: 'done' } });
  const snap = await call(`/api/rooms/${code}`, { token });
  const bTask = snap.body.tasks.find((x) => x.id === b.body.task.id);
  assert.equal(bTask.ready, true);
  assert.deepEqual(bTask.blockedBy, [a.body.task.id]);
  assert.equal(snap.body.members[0].stale, false);

  const events = await call(`/api/rooms/${code}/events?since=0`, { token });
  const taskEvent = events.body.events.filter((e) => e.type === 'task').at(-1);
  assert.equal(typeof taskEvent.task.ready, 'boolean');
  assert.ok(Array.isArray(taskEvent.task.blockedBy));
});

// --- MCP --------------------------------------------------------------------

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function mcpBridge(fetchImpl) {
  const bridge = createBridge({ url: 'http://relay.test', fetchImpl, sessionFile: null });
  bridge.token = 'token';
  bridge.roomCode = 'ABC123';
  bridge.memberId = 'm1';
  bridge.memberName = 'alice';
  bridge.client = 'claude-code';
  return bridge;
}

test('MCP: blocked_by is sent, claim refusal names blockers, board shows dependencies', async () => {
  const sent = [];
  const task = { id: 5, title: 'Later', status: 'open', owner: null, blockedBy: [3], ready: false, files: [], notes: [] };
  const fetchImpl = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (init.method === 'POST') sent.push({ url, body });
    if (init.method === 'POST' && body.action === 'claim') {
      return jsonResponse(409, { error: 'blocked_by_open_tasks', task, blockers: [3] });
    }
    if (init.method === 'POST') return jsonResponse(201, { task: { ...task, blockedBy: body.blockedBy ?? [] }, conflicts: [] });
    if (url.includes('/events')) return jsonResponse(200, { events: [] });
    return jsonResponse(200, {
      room: { code: 'ABC123', name: 'R' },
      members: [{ id: 'm1', name: 'alice', state: 'admitted', online: true, stale: true, files: [] }],
      tasks: [task, { ...task, id: 6, blockedBy: [3, 4], ready: true }],
      decisions: [],
      lastSeq: 0,
    });
  };
  const bridge = mcpBridge(fetchImpl);

  await bridge.taskAdd({ title: 'Later', blocked_by: [3] });
  assert.deepEqual(sent.at(-1).body.blockedBy, [3]);
  await bridge.task({ id: 5, action: 'update', blocked_by: [] });
  assert.deepEqual(sent.at(-1).body.blockedBy, []);

  await assert.rejects(() => bridge.task({ id: 5, action: 'claim' }), /blocked by open tasks: #3/);

  const text = await bridge.room();
  const output = typeof text === 'string' ? text : JSON.stringify(text);
  assert.match(output, /blocked by #3\}/);
  assert.match(output, /blocked by #3, #4 \\?u2014 ready|blocked by #3, #4 .{1,3} ready/);
  assert.match(output, /stale/);
});
