import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStore } from '../src/store.js';

// Each store lives in its own temp dir so parallel tests cannot collide.
function makeStore(limits = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-fixes-'));
  const dataFile = path.join(dir, 'rooms.json');
  const store = createStore({ dataFile, limits });
  return { store, dataFile, dir };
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

test('removing a member releases their claimed task so another member can claim it', () => {
  const { store, dir } = makeStore();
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
  fs.rmSync(dir, { recursive: true, force: true });
});

test('nextTaskId is monotonic across trimTasks and a restart', () => {
  const { store, dataFile, dir } = makeStore();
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

  const restarted = createStore({ dataFile });
  const reloaded = restarted.room(code);
  assert.ok(
    reloaded.nextTaskId > Math.max(...reloaded.tasks.map((task) => Number(task.id))),
    'persisted nextTaskId stays ahead of existing task ids',
  );
  const fifth = restarted.createTask(code, token, { title: 't4' });
  assert.equal(fifth.id, 5, 'nextTaskId persists across a restart');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a failed board_too_large keeps the oldest done task intact', () => {
  const { store, dir } = makeStore({ maxTasks: 1, maxRoomTaskBytes: 1000 });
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
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a note that evicts older notes fits the board and is stored', () => {
  const { store, dir } = makeStore({ maxNotes: 1, maxRoomTaskBytes: 6000 });
  const { code, token } = hostRoom(store);
  const task = store.createTask(code, token, { title: 'notes' });

  store.taskAction(code, token, task.id, { action: 'note', note: 'a'.repeat(4000) });
  store.taskAction(code, token, task.id, { action: 'note', note: 'b'.repeat(4000) });

  const stored = store.room(code).tasks.find((candidate) => candidate.id === task.id);
  assert.equal(stored.notes.length, 1, 'old note evicted, new note kept');
  assert.equal(stored.notes[0].text, 'b'.repeat(4000));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('reopen emits action reopened', () => {
  const { store, dir } = makeStore();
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
  fs.rmSync(dir, { recursive: true, force: true });
});
