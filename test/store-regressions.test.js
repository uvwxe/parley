import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStore } from '../src/store.js';

// Each store lives in its own temp dir so parallel tests cannot collide. Every store is
// closed before the dir is removed, or a throttled save recreates it after the test.
function makeStore(t, limits = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-fixes-'));
  const dataFile = path.join(dir, 'rooms.json');
  const stores = [];
  const track = (store) => {
    stores.push(store);
    return store;
  };
  t.after(() => {
    for (const store of stores) store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { store: track(createStore({ dataFile, limits })), dataFile, dir, track };
}

// A room with an admitted human owner, returned with the owner's fresh token.
function hostRoom(store) {
  const created = store.createRoom({ name: 'Test' });
  const joined = store.join(created.code, { name: 'host', kind: 'human', token: created.ownerKey });
  return { code: created.code, token: joined.token };
}

// An admitted agent member via an owner-issued invite seat.
function inviteMember(store, code, ownerToken, name) {
  const invite = store.createInvite(code, ownerToken, { name });
  return store.join(code, { name, kind: 'agent', token: invite.key });
}

test('removing a member releases their claimed task so another member can claim it', (t) => {
  const { store } = makeStore(t);
  const created = store.createRoom({ name: 'Release' });
  const owner = store.join(created.code, { name: 'host', kind: 'human', token: created.ownerKey });
  const worker = inviteMember(store, created.code, owner.token, 'worker');

  const claimed = store.createTask(created.code, owner.token, { title: 'claimed' });
  store.taskAction(created.code, worker.token, claimed.id, { action: 'claim' });
  const blocked = store.createTask(created.code, owner.token, { title: 'blocked' });
  store.taskAction(created.code, worker.token, blocked.id, { action: 'claim' });
  store.taskAction(created.code, worker.token, blocked.id, { action: 'block' });

  const removed = store.decide(created.code, owner.token, worker.member.id, { action: 'remove' });
  assert.equal(removed.removed, true);

  const room = store.room(created.code);
  const claimedAfter = room.tasks.find((task) => task.id === claimed.id);
  assert.equal(claimedAfter.status, 'open');
  assert.equal(claimedAfter.owner, null);
  const blockedAfter = room.tasks.find((task) => task.id === blocked.id);
  assert.equal(blockedAfter.status, 'blocked');
  assert.equal(blockedAfter.owner, null);

  // A different member can now claim the released task.
  const replacement = inviteMember(store, created.code, owner.token, 'replacement');
  const reClaimed = store.taskAction(created.code, replacement.token, claimed.id, {
    action: 'claim',
  });
  assert.equal(reClaimed.status, 'claimed');
  assert.equal(reClaimed.owner, replacement.member.id);

  const releasedEvents = room.events.filter(
    (event) => event.type === 'task' && event.action === 'released',
  );
  assert.equal(releasedEvents.length, 1);
  assert.equal(releasedEvents[0].task.id, claimed.id);
  const updatedEvents = room.events.filter(
    (event) => event.type === 'task' && event.action === 'updated',
  );
  assert.equal(updatedEvents.length, 1);
  assert.equal(updatedEvents[0].task.id, blocked.id);
});

test('removing a member keeps the tasks it finished but releases its claimed task', (t) => {
  const { store } = makeStore(t);
  const { code, token } = hostRoom(store);
  const worker = inviteMember(store, code, token, 'worker');

  const finished = store.createTask(code, token, { title: 'finished' });
  store.taskAction(code, worker.token, finished.id, { action: 'claim' });
  store.taskAction(code, worker.token, finished.id, { action: 'done' });
  const claimed = store.createTask(code, token, { title: 'claimed' });
  store.taskAction(code, worker.token, claimed.id, { action: 'claim' });

  store.decide(code, token, worker.member.id, { action: 'remove' });

  const room = store.room(code);
  const finishedAfter = room.tasks.find((task) => task.id === finished.id);
  assert.equal(finishedAfter.status, 'done');
  assert.equal(finishedAfter.owner, worker.member.id, 'a finished task keeps its owner');
  const claimedAfter = room.tasks.find((task) => task.id === claimed.id);
  assert.equal(claimedAfter.status, 'open');
  assert.equal(claimedAfter.owner, null);
});

test('a live invite reserves its seat name until it is used or expires', (t) => {
  const { store } = makeStore(t);
  const { code, token } = hostRoom(store);
  const first = store.createInvite(code, token, { name: 'hamme-claude' });

  assert.throws(
    () => store.createInvite(code, token, { name: 'HAMME-CLAUDE' }),
    (error) => error.status === 409 && error.code === 'name_reserved',
  );
  assert.equal(store.room(code).invites.length, 1, 'the live invite was not replaced');

  const joined = store.join(code, { name: 'hamme-claude', kind: 'agent', token: first.key });
  assert.equal(joined.member.state, 'admitted', 'the first key still joins');

  // The key is spent, so the name now belongs to the admitted member.
  assert.throws(
    () => store.createInvite(code, token, { name: 'hamme-claude' }),
    (error) => error.status === 409 && error.code === 'name_taken',
  );
  const other = store.createInvite(code, token, { name: 'other' });
  assert.equal(other.name, 'other');

  // An expired invite no longer holds its name against a new one.
  const stale = store.createInvite(code, token, { name: 'stale' });
  const staleInvite = store.room(code).invites.find((invite) => invite.name === 'stale');
  staleInvite.expiresAt = new Date(Date.now() - 1000).toISOString();
  const replacement = store.createInvite(code, token, { name: 'STALE' });
  assert.equal(replacement.name, 'STALE');
  assert.throws(
    () => store.join(code, { name: 'stale', kind: 'agent', token: stale.key }),
    (error) => error.status === 400 && error.code === 'bad_token',
  );
  const joinedStale = store.join(code, { name: 'stale', kind: 'agent', token: replacement.key });
  assert.equal(joinedStale.member.state, 'admitted');
});

test('nextTaskId is monotonic across trimTasks and a restart', (t) => {
  const { store, dataFile, track } = makeStore(t);
  const { code, token } = hostRoom(store);
  const room = store.room(code);

  const ids = [];
  for (let i = 0; i < 3; i += 1) {
    ids.push(store.createTask(code, token, { title: `t${i}` }).id);
  }
  assert.deepEqual(ids, [1, 2, 3]);

  store.trimTasks(room);
  assert.equal(room.nextTaskId, 4, 'nextTaskId survives trimming');

  const fourth = store.createTask(code, token, { title: 't3' });
  assert.equal(fourth.id, 4, 'a dropped id is never reused');
  store.flush();

  const restarted = track(createStore({ dataFile }));
  const reloaded = restarted.room(code);
  assert.ok(
    reloaded.nextTaskId > Math.max(...reloaded.tasks.map((task) => Number(task.id))),
    'persisted nextTaskId stays ahead of existing task ids',
  );
  const fifth = restarted.createTask(code, token, { title: 't4' });
  assert.equal(fifth.id, 5, 'nextTaskId persists across a restart');
});

test('nextTaskId accounts for tasks retired before ids were persisted that survive only in events', (t) => {
  const { store, dataFile, track } = makeStore(t);
  const { code, token } = hostRoom(store);
  store.createTask(code, token, { title: 'retired' });
  store.createTask(code, token, { title: 'retained' });
  store.flush();

  // An old-format file: no nextTaskId, one retained task, and events for the ids it lost.
  const data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  const room = data.rooms.find((candidate) => candidate.code === code);
  room.tasks = room.tasks.filter((task) => task.id === 2);
  delete room.nextTaskId;
  room.events = Array.from({ length: 9 }, (_, index) => ({
    seq: index + 1,
    ts: new Date().toISOString(),
    type: 'task',
    task: { id: index + 1 },
    action: 'created',
  }));
  fs.writeFileSync(dataFile, JSON.stringify(data));

  const restarted = track(createStore({ dataFile }));
  assert.equal(restarted.room(code).nextTaskId, 10, 'retired event ids are not reused');
  const created = restarted.createTask(code, token, { title: 'new' });
  assert.equal(created.id, 10);
});

test('a done task retired by the board cap is never reused as a new task id', (t) => {
  const { store, dataFile, track } = makeStore(t, { maxTasks: 2 });
  const { code, token } = hostRoom(store);

  const first = store.createTask(code, token, { title: 'first' });
  const second = store.createTask(code, token, { title: 'second' });
  store.taskAction(code, token, second.id, { action: 'done' });
  const third = store.createTask(code, token, { title: 'third' });

  assert.equal(third.id, 3, 'the retired done task id is not reused');
  assert.deepEqual(
    store.room(code).tasks.map((task) => task.id),
    [first.id, third.id],
    'the done task was retired',
  );
  store.flush();

  const restarted = track(createStore({ dataFile }));
  assert.equal(restarted.room(code).nextTaskId, 4);
  const fourth = restarted.createTask(code, token, { title: 'fourth' });
  assert.equal(fourth.id, 4);
});

test('a failed board_too_large keeps the oldest done task intact', (t) => {
  const { store } = makeStore(t, { maxTasks: 1, maxRoomTaskBytes: 1000 });
  const { code, token } = hostRoom(store);
  const done = store.createTask(code, token, {
    title: 'keep',
    description: 'a'.repeat(400),
  });
  store.taskAction(code, token, done.id, { action: 'done' });

  assert.throws(
    () => store.createTask(code, token, { title: 'overflow', description: 'b'.repeat(1500) }),
    (error) => error.status === 409 && error.code === 'board_too_large',
  );

  const room = store.room(code);
  assert.equal(room.tasks.length, 1, 'the done task was not spliced out before validation');
  assert.equal(room.tasks[0].id, done.id);
  assert.equal(room.tasks[0].status, 'done');
  assert.equal(room.nextTaskId, 2, 'nextTaskId is not advanced on a failed create');
});

test('a note that evicts older notes fits the board and is stored', (t) => {
  const { store } = makeStore(t, { maxNotes: 1, maxRoomTaskBytes: 6000 });
  const { code, token } = hostRoom(store);
  const task = store.createTask(code, token, { title: 'notes' });

  store.taskAction(code, token, task.id, { action: 'note', note: 'a'.repeat(4000) });
  store.taskAction(code, token, task.id, { action: 'note', note: 'b'.repeat(4000) });

  const stored = store.room(code).tasks.find((candidate) => candidate.id === task.id);
  assert.equal(stored.notes.length, 1, 'old note evicted, new note kept');
  assert.equal(stored.notes[0].text, 'b'.repeat(4000));
});

test('reopen emits action reopened', (t) => {
  const { store } = makeStore(t);
  const { code, token } = hostRoom(store);
  const task = store.createTask(code, token, { title: 'cycle' });
  store.taskAction(code, token, task.id, { action: 'done' });

  const reopened = store.taskAction(code, token, task.id, { action: 'reopen' });
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.owner, null);

  const room = store.room(code);
  const event = room.events[room.events.length - 1];
  assert.equal(event.type, 'task');
  assert.equal(event.action, 'reopened');
  assert.equal(event.task.id, task.id);
});
