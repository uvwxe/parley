import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStore } from '../src/store.js';
import { formatEvent } from '../src/mcp.js';

function makeStore(t, limits = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-release-'));
  const store = createStore({ dataFile: path.join(dir, 'rooms.json'), limits });
  // These tests age lastSeen by hand, as if the relay had been running all along.
  store.startedAt = 0;
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

function setup(store) {
  const created = store.createRoom({ name: 'Release' });
  const owner = store.join(created.code, { name: 'owner', kind: 'human', token: created.ownerKey });
  const seat = (name) => {
    const invite = store.createInvite(created.code, owner.token, { name });
    return store.join(created.code, { name, kind: 'agent', token: invite.key });
  };
  return { code: created.code, owner, seat };
}

const ago = (ms) => new Date(Date.now() - ms).toISOString();

test('claims of a long-silent member are released, with an explanatory event', (t) => {
  const store = makeStore(t, { releaseMs: 60 * 60_000 });
  const { code, owner, seat } = setup(store);
  const ghost = seat('ghost');
  const live = seat('live');
  const claimed = store.createTask(code, owner.token, { title: 'claimed by ghost' });
  const blocked = store.createTask(code, owner.token, { title: 'blocked by ghost' });
  const mine = store.createTask(code, owner.token, { title: 'claimed by live' });
  store.taskAction(code, ghost.token, claimed.id, { action: 'claim' });
  store.taskAction(code, ghost.token, blocked.id, { action: 'claim' });
  store.taskAction(code, ghost.token, blocked.id, { action: 'block', note: 'waiting on API key' });
  store.taskAction(code, live.token, mine.id, { action: 'claim' });
  store.setFiles(code, ghost.token, { paths: ['src/a.js', 'src/b.js'] });

  const room = store.room(code);
  const ghostMember = room.members.find((m) => m.name === 'ghost');
  ghostMember.lastSeen = ago(2 * 60 * 60_000);
  const seqBefore = room.seq;

  assert.equal(store.releaseAbandonedClaims(), 3, 'one task and two files');

  const byTitle = Object.fromEntries(room.tasks.map((task) => [task.title, task]));
  assert.equal(byTitle['claimed by ghost'].status, 'open');
  assert.equal(byTitle['claimed by ghost'].owner, null);
  assert.equal(byTitle['blocked by ghost'].status, 'blocked', 'blocked work keeps its owner');
  assert.equal(byTitle['blocked by ghost'].owner, ghostMember.id);
  assert.equal(byTitle['claimed by live'].status, 'claimed', 'active members keep claims');
  assert.deepEqual(ghostMember.files, []);

  const events = room.events.filter((event) => event.seq > seqBefore);
  const taskEvent = events.find((event) => event.type === 'task');
  assert.equal(taskEvent.action, 'released');
  assert.equal(taskEvent.from, null);
  assert.deepEqual(taskEvent.auto, { reason: 'inactive', member: ghostMember.id, minutes: 60 });
  const members = store.visibleMembers(room, room.members[0]);
  assert.match(formatEvent(taskEvent, members, null), /released automatically: ghost was inactive for over 60 min/);

  const filesEvent = events.find((event) => event.type === 'files');
  assert.deepEqual(filesEvent.removed, ['src/a.js', 'src/b.js']);
  assert.match(formatEvent(filesEvent, members, null), /file claims released automatically .*src\/a\.js, src\/b\.js/);

  // Idempotent: nothing left to release.
  assert.equal(store.releaseAbandonedClaims(), 0);
});

test('a member seen inside the window keeps their claims', (t) => {
  const store = makeStore(t, { releaseMs: 60 * 60_000 });
  const { code, owner, seat } = setup(store);
  const bot = seat('bot');
  const task = store.createTask(code, owner.token, { title: 'work' });
  store.taskAction(code, bot.token, task.id, { action: 'claim' });
  store.room(code).members.find((m) => m.name === 'bot').lastSeen = ago(30 * 60_000);
  assert.equal(store.releaseAbandonedClaims(), 0);
  assert.equal(store.room(code).tasks[0].status, 'claimed');
});

test('releaseMs 0 turns auto-release off', (t) => {
  const store = makeStore(t, { releaseMs: 0 });
  const { code, owner, seat } = setup(store);
  const bot = seat('bot');
  const task = store.createTask(code, owner.token, { title: 'work' });
  store.taskAction(code, bot.token, task.id, { action: 'claim' });
  store.room(code).members.find((m) => m.name === 'bot').lastSeen = ago(365 * 24 * 60 * 60_000);
  assert.equal(store.releaseAbandonedClaims(), 0);
  assert.equal(store.room(code).tasks[0].status, 'claimed');
});

test('PARLEY_RELEASE_MINUTES sets the default window', (t) => {
  const previous = process.env.PARLEY_RELEASE_MINUTES;
  t.after(() => {
    if (previous === undefined) delete process.env.PARLEY_RELEASE_MINUTES;
    else process.env.PARLEY_RELEASE_MINUTES = previous;
  });
  process.env.PARLEY_RELEASE_MINUTES = '30';
  assert.equal(makeStore(t).limits.releaseMs, 30 * 60_000);
  process.env.PARLEY_RELEASE_MINUTES = '0';
  assert.equal(makeStore(t).limits.releaseMs, 0);
  delete process.env.PARLEY_RELEASE_MINUTES;
  assert.equal(makeStore(t).limits.releaseMs, 120 * 60_000);
});
