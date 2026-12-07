import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStore } from '../src/store.js';

// Each store lives in its own temp dir so parallel tests cannot collide.
function makeStore(limits = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-persist-'));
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

test('an over-budget store is trimmed and still written, never refused', () => {
  const { store, dataFile, dir } = makeStore({ maxPersistBytes: 200_000 });
  const { code, token } = hostRoom(store);
  const text = (i) => 'x'.repeat(7990) + String(i).padStart(10, '0');
  for (let i = 0; i < 30; i += 1) store.postMessage(code, token, { text: text(i) });
  store.flush();

  const data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  assert.ok(Array.isArray(data.rooms), 'file still parses');
  const room = data.rooms.find((candidate) => candidate.code === code);
  assert.ok(room);
  assert.ok(room.events.some((event) => event.text === text(29)), 'newest message survives');
  assert.ok(fs.statSync(dataFile).size <= 200_000, 'file is under the budget');
  assert.ok(store.persistedBytes <= 200_000);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('isOverBudget reflects the last write and gates createTask with 503 capacity', () => {
  const { store, dataFile, dir } = makeStore({ maxPersistBytes: 30_000 });
  const { code, token } = hostRoom(store);
  store.flush();
  // Rooms are not trimmed by write(), so enough of them latch the 503 gate.
  for (let i = 0; i < 400; i += 1) store.createRoom({ name: `r${i}` });
  store.flush();

  assert.ok(store.isOverBudget());
  assert.ok(fs.existsSync(dataFile), 'over-budget data was still written');
  assert.throws(
    () => store.createTask(code, token, { title: 'blocked' }),
    (error) => error.status === 503 && error.code === 'capacity',
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a note is refused with 503 while over budget; a noteless action is allowed', () => {
  const { store, dir } = makeStore();
  const { code, token } = hostRoom(store);
  const task = store.createTask(code, token, { title: 'do' });
  // Simulate a last write that exceeded 90% of the budget.
  store.persistedBytes = store.limits.maxPersistBytes;
  assert.ok(store.isOverBudget());
  assert.throws(
    () => store.taskAction(code, token, task.id, { action: 'note', note: 'hello' }),
    (error) => error.status === 503 && error.code === 'capacity',
  );
  assert.equal(store.taskAction(code, token, task.id, { action: 'claim' }).status, 'claimed');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ratchet: task trimming preserves victim events and reopens the budget gate', () => {
  const { store, dir } = makeStore({ maxPersistBytes: 300_000 });
  const victim = hostRoom(store);
  const attacker = hostRoom(store);
  for (let i = 0; i < 10; i += 1) {
    store.postMessage(victim.code, victim.token, { text: `v${i} ${'a'.repeat(500)}` });
  }
  store.flush();
  const victimEvents = store.rooms.get(victim.code).events.length;
  assert.ok(victimEvents > 0);

  // Fill the attacker room with large tasks (each createTask also emits a task event).
  for (let i = 0; i < 80; i += 1) {
    store.createTask(attacker.code, attacker.token, { title: `t${i}`, description: 'd'.repeat(4000) });
  }
  store.flush();

  assert.ok(store.rooms.get(attacker.code).tasks.length < 80, 'attacker tasks were trimmed');
  assert.equal(store.rooms.get(victim.code).events.length, victimEvents, 'victim events survive');
  assert.equal(store.isOverBudget(), false, 'gate reopens after trimming');
  assert.doesNotThrow(() => store.createRoom({ name: 'new' }));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the per-room task board is byte-capped with 409 board_too_large', () => {
  const { store, dir } = makeStore({ maxRoomTaskBytes: 6000 });
  const { code, token } = hostRoom(store);
  const first = store.createTask(code, token, { title: 'one', description: 'd'.repeat(3000) });
  assert.ok(first);
  assert.throws(
    () => store.createTask(code, token, { title: 'two', description: 'd'.repeat(3000) }),
    (error) => error.status === 409 && error.code === 'board_too_large',
  );
  assert.throws(
    () => store.taskAction(code, token, first.id, { action: 'note', note: 'n'.repeat(4000) }),
    (error) => error.status === 409 && error.code === 'board_too_large',
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('emit trims oldest events to stay under the per-room byte cap', () => {
  const { store, dir } = makeStore({ maxRoomEventBytes: 300 });
  const room = {
    code: 'TEST',
    name: 'Test',
    createdAt: new Date().toISOString(),
    repo: null,
    locked: false,
    ownerKeyHash: null,
    ownerKeyExpiresAt: null,
    lastActivity: new Date().toISOString(),
    members: [],
    invites: [],
    tasks: [],
    events: [],
    seq: 0,
  };
  store.rooms.set(room.code, room);

  for (let i = 0; i < 10; i += 1) {
    store.emit(room, 'message', 'me', { text: 'y'.repeat(100) });
  }

  assert.ok(room.events.length < 10, 'old events were dropped');
  assert.equal(room.events[room.events.length - 1].seq, 10, 'newest event survives');
  const bytes = room.events.reduce(
    (sum, event) => sum + Buffer.byteLength(JSON.stringify(event), 'utf8'),
    0,
  );
  assert.ok(bytes <= 300, 'events fit the per-room byte cap');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('task notes are capped by count and by total characters, dropping the oldest', () => {
  const { store, dir } = makeStore({ maxNotes: 50 });
  const { code, token } = hostRoom(store);
  const room = store.room(code);

  const many = store.createTask(code, token, { title: 'many' });
  for (let i = 0; i < 60; i += 1) {
    store.taskAction(code, token, many.id, { action: 'note', note: `k${i}` });
  }
  const manyStored = room.tasks.find((candidate) => candidate.id === many.id);
  assert.equal(manyStored.notes.length, 50, 'note count capped');
  assert.equal(manyStored.notes[manyStored.notes.length - 1].text, 'k59', 'newest note kept');

  const noteText = (i) => 'x'.repeat(3996) + String(i).padStart(4, '0');
  const long = store.createTask(code, token, { title: 'long' });
  for (let i = 0; i < 7; i += 1) {
    store.taskAction(code, token, long.id, { action: 'note', note: noteText(i) });
  }
  const longStored = room.tasks.find((candidate) => candidate.id === long.id);
  assert.equal(longStored.notes.length, 5, '7 x 4000 chars collapses to 5 notes');
  assert.equal(longStored.notes[0].text, noteText(2), 'oldest notes dropped first');
  assert.equal(
    longStored.notes.reduce((sum, entry) => sum + entry.text.length, 0),
    20000,
    'total note characters capped',
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a corrupt data file restores from .bak, writes it back, and moves the bad file aside', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-persist-'));
  const dataFile = path.join(dir, 'rooms.json');
  const goodRoom = {
    code: 'BACKUP',
    name: 'Backup',
    createdAt: new Date().toISOString(),
    lastActivity: new Date().toISOString(),
    members: [
      {
        id: 'a1',
        name: 'host',
        kind: 'human',
        role: 'owner',
        state: 'admitted',
        tokenHash: 'ab'.repeat(32),
        verified: true,
        joinedAt: new Date().toISOString(),
        lastSeen: new Date().toISOString(),
      },
    ],
    invites: [],
    tasks: [],
    events: [],
    seq: 0,
  };
  fs.writeFileSync(`${dataFile}.bak`, JSON.stringify({ rooms: [goodRoom] }));
  const corrupt = '{ not valid json';
  fs.writeFileSync(dataFile, corrupt);

  const store = createStore({ dataFile });
  assert.ok(store.rooms.has('BACKUP'), 'loaded from backup');

  // The restored rooms are written straight back to disk, not left in memory only.
  assert.ok(fs.existsSync(dataFile), 'rooms.json is recreated from the backup');
  const onDisk = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  assert.ok(Array.isArray(onDisk.rooms));
  assert.equal(onDisk.rooms[0].code, 'BACKUP');

  const corruptFiles = fs.readdirSync(dir).filter((name) => name.startsWith('rooms.json.corrupt-'));
  assert.equal(corruptFiles.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, corruptFiles[0]), 'utf8'), corrupt);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a corrupt data file without backup is moved aside and the store starts empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-persist-'));
  const dataFile = path.join(dir, 'rooms.json');
  const original = '{"rooms":[';
  fs.writeFileSync(dataFile, original);

  const store = createStore({ dataFile });
  assert.equal(store.rooms.size, 0);
  const corruptFiles = fs.readdirSync(dir).filter((name) => name.startsWith('rooms.json.corrupt-'));
  assert.equal(corruptFiles.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, corruptFiles[0]), 'utf8'), original);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an unreadable data path (a directory) makes the constructor throw', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-persist-'));
  assert.throws(() => createStore({ dataFile: dir }), /cannot read data file/);
  fs.rmSync(dir, { recursive: true, force: true });
});
