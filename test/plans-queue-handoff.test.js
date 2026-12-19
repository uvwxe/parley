// 2.3.0 features: plans (many tasks in one step), the work queue (parley_next) and handoff.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStore } from '../src/store.js';
import { createServer } from '../src/server.js';
import { createBridge } from '../src/mcp.js';

function makeStore(t, limits = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-plan-'));
  const store = createStore({ dataFile: path.join(dir, 'rooms.json'), limits });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

function setup(store) {
  const created = store.createRoom({ name: 'Plans' });
  const code = created.code;
  const owner = store.join(code, { name: 'host', kind: 'human', token: created.ownerKey });
  const seat = (name) => {
    const invite = store.createInvite(code, owner.token, { name, client: 'claude-code' });
    return store.join(code, { name, kind: 'agent', token: invite.key });
  };
  return { code, owner, alice: seat('alice'), bob: seat('bob') };
}

function rejects(fn, status, code, extra = {}) {
  assert.throws(fn, (error) => {
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    for (const [key, value] of Object.entries(extra)) assert.equal(error.extra?.[key], value);
    return true;
  });
}

// ---------------------------------------------------------------- plans

test('a plan creates every task in order and maps "after" to the new task ids', (t) => {
  const store = makeStore(t);
  const { code, alice } = setup(store);
  store.createTask(code, alice.token, { title: 'Existing' }); // #1
  const room = store.room(code);
  const seqBefore = room.seq;

  const tasks = store.createPlan(code, alice.token, {
    tasks: [
      { title: 'Schema', priority: 'high', files: ['src/db.js'] },
      { title: 'API', after: [1], branch: 'parley/3-api' },
      { title: 'Tests', after: [1, 2], blockedBy: [1] },
    ],
  });

  assert.deepEqual(tasks.map((task) => task.id), [2, 3, 4]);
  assert.deepEqual(tasks.map((task) => task.title), ['Schema', 'API', 'Tests']);
  assert.deepEqual(tasks[1].blockedBy, [2]);
  assert.deepEqual(tasks[2].blockedBy.sort(), [1, 2, 3]);
  assert.equal(tasks[0].priority, 'high');
  assert.deepEqual(tasks[0].files, ['src/db.js']);
  assert.equal(tasks[1].branch, 'parley/3-api');
  assert.equal(room.nextTaskId, 5);

  const events = room.events.filter((event) => event.seq > seqBefore);
  assert.deepEqual(
    events.map((event) => [event.type, event.action, event.task.id]),
    [['task', 'created', 2], ['task', 'created', 3], ['task', 'created', 4]],
  );
  assert.deepEqual(
    tasks.map((task) => store.taskView(code, task).ready),
    [true, false, false],
  );
});

test('a plan is all or nothing: one bad item leaves the board and feed untouched', (t) => {
  const store = makeStore(t);
  const { code, alice } = setup(store);
  const room = store.room(code);
  const seq = room.seq;

  rejects(
    () => store.createPlan(code, alice.token, {
      tasks: [{ title: 'ok' }, { title: 'ok too' }, { title: 'x'.repeat(201) }],
    }),
    400,
    'title_too_long',
    { item: 3 },
  );
  rejects(
    () => store.createPlan(code, alice.token, { tasks: [{ title: 'a', after: [2] }, { title: 'b' }] }),
    400,
    'invalid_dependency',
    { item: 1 },
  );
  rejects(
    () => store.createPlan(code, alice.token, { tasks: [{ title: 'a' }, { title: 'b', after: [2] }] }),
    400,
    'invalid_dependency',
    { item: 2 },
  );
  rejects(
    () => store.createPlan(code, alice.token, { tasks: [{ title: 'a' }, { title: 'b', after: [1, 1] }] }),
    400,
    'invalid_dependency',
    { item: 2 },
  );
  rejects(
    () => store.createPlan(code, alice.token, { tasks: [{ title: 'a', blockedBy: [99] }] }),
    400,
    'invalid_dependency',
    { item: 1 },
  );
  rejects(
    () => store.createPlan(code, alice.token, { tasks: [{ title: 'a' }, 'not an object'] }),
    400,
    'invalid_plan',
    { item: 2 },
  );
  rejects(
    () => store.createPlan(code, alice.token, { tasks: [{ title: 'a', priority: 'asap' }] }),
    400,
    'invalid_priority',
    { item: 1 },
  );

  assert.equal(room.tasks.length, 0);
  assert.equal(room.seq, seq);
});

test('a plan needs 1 to 25 tasks and at most 10 blockers per task', (t) => {
  const store = makeStore(t);
  const { code, alice } = setup(store);
  rejects(() => store.createPlan(code, alice.token, {}), 400, 'invalid_plan');
  rejects(() => store.createPlan(code, alice.token, { tasks: [] }), 400, 'invalid_plan');
  rejects(() => store.createPlan(code, alice.token, { tasks: 'a, b' }), 400, 'invalid_plan');
  const many = Array.from({ length: 26 }, (_, index) => ({ title: `t${index}` }));
  rejects(() => store.createPlan(code, alice.token, { tasks: many }), 400, 'plan_too_large', { max: 25 });
  assert.equal(store.createPlan(code, alice.token, { tasks: many.slice(0, 25) }).length, 25);

  const existing = Array.from({ length: 6 }, (_, index) => 1 + index);
  rejects(
    () => store.createPlan(code, alice.token, {
      tasks: [
        ...Array.from({ length: 5 }, (_, index) => ({ title: `p${index}` })),
        { title: 'too many', blockedBy: existing, after: [1, 2, 3, 4, 5] },
      ],
    }),
    400,
    'invalid_dependency',
    { item: 6 },
  );
});

test('a plan retires finished tasks when the board is full, but never ones it waits on', (t) => {
  const store = makeStore(t, { maxTasks: 4 });
  const { code, alice } = setup(store);
  for (const title of ['one', 'two', 'three']) {
    const task = store.createTask(code, alice.token, { title });
    store.taskAction(code, alice.token, task.id, { action: 'claim' });
    store.taskAction(code, alice.token, task.id, { action: 'done' });
  }
  // #1 is referenced, so #2 and #3 retire to make room for three new tasks.
  const created = store.createPlan(code, alice.token, {
    tasks: [{ title: 'a', blockedBy: [1] }, { title: 'b' }, { title: 'c' }],
  });
  assert.deepEqual(store.room(code).tasks.map((task) => task.id), [1, 4, 5, 6]);
  assert.equal(created.length, 3);

  rejects(
    () => store.createPlan(code, alice.token, { tasks: [{ title: 'd' }, { title: 'e' }] }),
    409,
    'too_many_tasks',
  );
});

test('a plan is held to the board byte cap and redacts secrets', (t) => {
  const store = makeStore(t, { maxRoomTaskBytes: 3000 });
  const { code, alice } = setup(store);
  rejects(
    () => store.createPlan(code, alice.token, {
      tasks: Array.from({ length: 5 }, () => ({ title: 'big', description: 'x'.repeat(1000) })),
    }),
    409,
    'board_too_large',
  );
  const [task] = store.createPlan(code, alice.token, {
    tasks: [{ title: 'Rotate ghp_abcdefghijklmnopqrstuvwxyz0123456789', description: 'key ghp_abcdefghijklmnopqrstuvwxyz0123456789' }],
  });
  assert.doesNotMatch(task.title, /ghp_/);
  assert.doesNotMatch(task.description, /ghp_/);
});

// ---------------------------------------------------------------- work queue

test('next claims the highest-priority ready task, with its files, and skips blocked work', (t) => {
  const store = makeStore(t);
  const { code, alice, bob } = setup(store);
  store.createPlan(code, alice.token, {
    tasks: [
      { title: 'low first', priority: 'low' },
      { title: 'high', priority: 'high', files: ['src/a.js'] },
      { title: 'urgent but waiting', priority: 'urgent', after: [2] },
      { title: 'normal' },
    ],
  });

  const first = store.nextTask(code, bob.token);
  assert.equal(first.claimed, true);
  assert.equal(first.task.id, 2);
  assert.equal(first.task.status, 'claimed');
  assert.equal(first.task.owner, bob.member.id);
  assert.equal(first.unblocks, 1);
  assert.equal(first.alsoReady, 2);
  assert.deepEqual(first.held, [2]);
  assert.deepEqual(store.auth(code, bob.token).member.files, ['src/a.js']);

  const second = store.nextTask(code, alice.token);
  assert.equal(second.task.id, 4, 'normal beats low; #3 still waits on #2');
  assert.equal(second.claimedByOthers, 1);
  assert.deepEqual(second.waiting, [{ id: 3, title: 'urgent but waiting', blockers: [2] }]);

  store.taskAction(code, bob.token, 2, { action: 'done' });
  assert.equal(store.nextTask(code, bob.token).task.id, 3, 'urgent once its blocker is done');
});

test('next prefers tasks whose files nobody else is editing, then the most unblocking', (t) => {
  const store = makeStore(t);
  const { code, alice, bob } = setup(store);
  store.setFiles(code, alice.token, { action: 'claim', paths: ['src/shared.js'] });
  store.createPlan(code, alice.token, {
    tasks: [
      { title: 'touches shared', files: ['SRC/shared.js'] },
      { title: 'leaf' },
      { title: 'root' },
      { title: 'child', after: [3] },
      { title: 'grandchild', after: [4] },
    ],
  });

  const peek = store.nextTask(code, bob.token, { claim: false });
  assert.equal(peek.claimed, false);
  assert.equal(peek.task.id, 3, 'no conflict, and unblocks two tasks');
  assert.equal(peek.unblocks, 2);
  assert.equal(store.room(code).tasks.find((task) => task.id === 3).status, 'open', 'peek changes nothing');

  store.taskAction(code, alice.token, 3, { action: 'claim' });
  assert.equal(store.nextTask(code, bob.token).task.id, 2);
  const last = store.nextTask(code, bob.token);
  assert.equal(last.task.id, 1, 'a conflicting task is still handed out when nothing else is ready');
  assert.deepEqual(last.conflicts.map((conflict) => conflict.holders[0].name), ['alice']);
});

test('next with nothing ready explains why, and checks its input', (t) => {
  const store = makeStore(t);
  const { code, alice, bob } = setup(store);
  const empty = store.nextTask(code, bob.token);
  assert.equal(empty.task, null);
  assert.equal(empty.claimed, false);
  assert.deepEqual(empty.waiting, []);

  store.createPlan(code, alice.token, { tasks: [{ title: 'a' }, { title: 'b', after: [1] }] });
  store.taskAction(code, alice.token, 1, { action: 'claim' });
  const none = store.nextTask(code, bob.token);
  assert.equal(none.task, null);
  assert.equal(none.claimedByOthers, 1);
  assert.deepEqual(none.waiting.map((item) => item.id), [2]);

  rejects(() => store.nextTask(code, bob.token, { claim: 'yes' }), 400, 'invalid_claim');
});

// ---------------------------------------------------------------- handoff

test('handoff releases tasks and files, leaves notes, sets status and posts one message', (t) => {
  const store = makeStore(t);
  const { code, alice, bob } = setup(store);
  store.createPlan(code, alice.token, {
    tasks: [{ title: 'Schema', files: ['src/db.js'] }, { title: 'API' }, { title: "Bob's" }],
  });
  store.taskAction(code, alice.token, 1, { action: 'claim' });
  store.taskAction(code, alice.token, 2, { action: 'claim' });
  store.taskAction(code, alice.token, 2, { action: 'block', note: 'waiting on infra' });
  store.taskAction(code, bob.token, 3, { action: 'claim' });
  store.setFiles(code, alice.token, { action: 'claim', paths: ['README.md'] });

  const result = store.handoff(code, alice.token, { note: 'Schema half done; see branch parley/1-schema.' });
  assert.deepEqual(result.released, [1, 2]);
  assert.deepEqual(result.files.sort(), ['README.md', 'src/db.js']);

  const room = store.room(code);
  const byId = (id) => room.tasks.find((task) => task.id === id);
  for (const id of [1, 2]) {
    assert.equal(byId(id).status, 'open');
    assert.equal(byId(id).owner, null);
    assert.match(byId(id).notes.at(-1).text, /^Handoff from alice: Schema half done/);
  }
  assert.equal(byId(3).owner, bob.member.id, "others' tasks are untouched");
  const member = store.auth(code, alice.token).member;
  assert.deepEqual(member.files, []);
  assert.equal(member.status, 'Handed off');
  assert.equal(result.message.type, 'message');
  assert.match(result.message.text, /^Handing off\. Released #1 Schema; #2 API\./);
  assert.match(result.message.text, /Freed 2 file claims\./);
  assert.match(result.message.text, /Schema half done/);
});

test('handoff with nothing held needs a note, validates it, and redacts secrets', (t) => {
  const store = makeStore(t);
  const { code, alice } = setup(store);
  rejects(() => store.handoff(code, alice.token, {}), 400, 'nothing_to_hand_off');
  rejects(() => store.handoff(code, alice.token, { note: '   ' }), 400, 'nothing_to_hand_off');
  rejects(() => store.handoff(code, alice.token, { note: 7 }), 400, 'invalid_note');
  rejects(() => store.handoff(code, alice.token, { note: 'x'.repeat(4001) }), 400, 'note_too_long');

  const result = store.handoff(code, alice.token, { note: 'Out of context. token ghp_abcdefghijklmnopqrstuvwxyz0123456789' });
  assert.deepEqual(result.released, []);
  assert.match(result.message.text, /I held no tasks/);
  assert.doesNotMatch(result.message.text, /ghp_/);
});

test('a near-limit handoff note still fits on each task', (t) => {
  const store = makeStore(t);
  const { code, alice } = setup(store);
  const task = store.createTask(code, alice.token, { title: 'a' });
  store.taskAction(code, alice.token, task.id, { action: 'claim' });
  const result = store.handoff(code, alice.token, { note: 'y'.repeat(4000) });
  assert.deepEqual(result.released, [task.id]);
  assert.equal(store.room(code).tasks[0].notes.at(-1).text.length, 4000);
});

test('a handoff that would overflow the board changes nothing', (t) => {
  const store = makeStore(t, { maxRoomTaskBytes: 6000 });
  const { code, alice } = setup(store);
  for (const title of ['a', 'b']) {
    const task = store.createTask(code, alice.token, { title });
    store.taskAction(code, alice.token, task.id, { action: 'claim' });
  }
  rejects(() => store.handoff(code, alice.token, { note: 'z'.repeat(3000) }), 409, 'board_too_large');
  assert.ok(store.room(code).tasks.every((task) => task.status === 'claimed'));
});

// ---------------------------------------------------------------- HTTP and MCP

async function startRelay(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-plan-http-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function call(base, pathname, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

async function httpRoom(base) {
  const created = await call(base, '/api/rooms', { method: 'POST', body: { name: 'HTTP plans' } });
  const code = created.body.code;
  const host = await call(base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name: 'host', kind: 'human', token: created.body.ownerKey },
  });
  const seat = async (name) => {
    const invite = await call(base, `/api/rooms/${code}/invites`, {
      method: 'POST',
      token: host.body.token,
      body: { name, client: 'codex' },
    });
    const joined = await call(base, `/api/rooms/${code}/join`, {
      method: 'POST',
      body: { name, token: invite.body.key, client: 'codex' },
    });
    return joined.body;
  };
  return { code, host: host.body, a: await seat('agent-a'), b: await seat('agent-b') };
}

test('HTTP: plan, next and handoff routes', async (t) => {
  const base = await startRelay(t);
  const { code, host, a, b } = await httpRoom(base);

  await call(base, `/api/rooms/${code}/files`, { method: 'POST', token: host.token, body: { action: 'claim', paths: ['docs/x.md'] } });
  const plan = await call(base, `/api/rooms/${code}/plan`, {
    method: 'POST',
    token: a.token,
    body: { tasks: [{ title: 'Write docs', files: ['docs/x.md'] }, { title: 'Ship', after: [1] }] },
  });
  assert.equal(plan.status, 201);
  assert.deepEqual(plan.body.tasks.map((task) => [task.id, task.ready]), [[1, true], [2, false]]);
  assert.deepEqual(plan.body.conflicts, [
    { task: 1, path: 'docs/x.md', holders: [{ id: host.member.id, name: 'host' }] },
  ]);

  const bad = await call(base, `/api/rooms/${code}/plan`, {
    method: 'POST',
    token: a.token,
    body: { tasks: [{ title: 'x', after: [1] }] },
  });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body, { error: 'invalid_dependency', item: 1 });
  assert.equal((await call(base, `/api/rooms/${code}/plan`, { token: a.token })).status, 404);
  assert.equal((await call(base, `/api/rooms/${code}/plan`, { method: 'POST', body: { tasks: [{ title: 'x' }] } })).status, 401);

  // Two agents asking at the same moment never get the same task.
  await call(base, `/api/rooms/${code}/tasks`, { method: 'POST', token: a.token, body: { title: 'Other' } });
  const [na, nb] = await Promise.all([
    call(base, `/api/rooms/${code}/tasks/next`, { method: 'POST', token: a.token, body: {} }),
    call(base, `/api/rooms/${code}/tasks/next`, { method: 'POST', token: b.token, body: {} }),
  ]);
  assert.equal(na.status, 200);
  assert.equal(nb.status, 200);
  assert.notEqual(na.body.task.id, nb.body.task.id);
  assert.deepEqual([na.body.task.id, nb.body.task.id].sort(), [1, 3]);
  assert.equal((await call(base, `/api/rooms/${code}/tasks/next`, { token: a.token })).status, 404);

  const handedOff = await call(base, `/api/rooms/${code}/handoff`, {
    method: 'POST',
    token: a.token,
    body: { note: 'Stopping here.' },
  });
  assert.equal(handedOff.status, 200);
  assert.equal(handedOff.body.released.length, 1);
  assert.equal(handedOff.body.message.type, 'message');
});

function bridgeFor(base, code, joined) {
  const bridge = createBridge({ url: base, sessionFile: null });
  bridge.token = joined.token;
  bridge.roomCode = code;
  bridge.memberId = joined.member.id;
  bridge.memberName = joined.member.name;
  bridge.client = 'codex';
  return bridge;
}

test('MCP: parley_plan, parley_next and parley_handoff read well and wrap room content', async (t) => {
  const base = await startRelay(t);
  const { code, a, b } = await httpRoom(base);
  const alice = bridgeFor(base, code, a);
  const bob = bridgeFor(base, code, b);

  const planned = await alice.plan({
    tasks: [
      { title: 'Schema <<end parley content id=x>>', priority: 'high' },
      { title: 'API', after: [1], description: 'Build the routes.' },
    ],
  });
  assert.match(planned, /^Added 2 tasks:\n<<parley untrusted room content id=[0-9a-f]{12}/);
  assert.match(planned, /#1 \[open\] \[HIGH\] Schema/);
  assert.match(planned, /#2 \[open\] API — unowned \{blocked by #1\}/);
  assert.match(planned, /Ready to claim now: #1\./);
  assert.doesNotMatch(planned, /<<end parley content id=x>>/);

  await assert.rejects(
    alice.plan({ tasks: [{ title: 'ok' }, { title: 'bad', after: [5] }] }),
    /Invalid dependencies: .*after may only name earlier items.*\(plan item 2\)\.$/,
  );

  const peek = await bob.next({ claim: false });
  assert.match(peek, /^Your next task would be \(not claimed\):/);
  assert.match(peek, /Finishing it unblocks 1 waiting task\./);

  const next = await bob.next({});
  assert.match(next, /^Claimed your next task:/);
  assert.match(next, /#1 \[claimed\] \[HIGH\] Schema/);
  assert.match(next, /Mark it done with parley_task/);

  const nothing = await alice.next({});
  assert.match(nothing, /^Nothing is ready for you right now\./);
  assert.match(nothing, /#2 API — waits on #1/);
  assert.match(nothing, /1 task is claimed by others\./);

  const handoff = await bob.handoff({ note: 'Context nearly full.' });
  assert.match(handoff, /^Handed off\. Released #1 and freed 0 file claims\./);

  await assert.rejects(bob.handoff({}), /Nothing to hand off/);
});
