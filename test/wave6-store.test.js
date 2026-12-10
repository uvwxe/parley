import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStore, publicInvite } from '../src/store.js';

function makeStore(t, limits = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-wave6-'));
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

function hostRoom(store, opts = {}) {
  const created = store.createRoom({ name: 'Wave 6 Room', ...opts });
  const owner = store.join(created.code, { name: 'owner', kind: 'human', token: created.ownerKey });
  return { code: created.code, owner };
}

function inviteAgent(store, code, adminToken, name, client = '') {
  const invite = store.createInvite(code, adminToken, { name, client });
  return store.join(code, { name, kind: 'agent', token: invite.key });
}

function admitHuman(store, code, adminToken, name) {
  const knocked = store.join(code, { name, kind: 'human' });
  store.decide(code, adminToken, knocked.member.id, { action: 'admit' });
  return knocked;
}

// ---------------------------------------------------------------------------
// 1. Active Invite Visibility & Revocation
// ---------------------------------------------------------------------------

test('getRoom exposes active invites (never tokenHash) to admins only and prunes expired ones', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const agent = inviteAgent(store, code, owner.token, 'worker-1', 'claude');
  const humanAdmin = admitHuman(store, code, owner.token, 'cohost');
  store.decide(code, owner.token, humanAdmin.member.id, { action: 'promote' });

  const live = store.createInvite(code, owner.token, { name: 'worker-2', client: 'codex' });
  store.createInvite(code, owner.token, { name: 'expired-seat', client: 'gemini' });
  const rawExpired = store.room(code).invites.find((inv) => inv.name === 'expired-seat');
  rawExpired.expiresAt = new Date(Date.now() - 1000).toISOString();

  const ownerView = store.getRoom(code, owner.token);
  assert.equal(ownerView.invites.length, 1);
  assert.deepEqual(ownerView.invites[0], {
    name: 'worker-2',
    client: 'codex',
    expiresAt: live.expiresAt,
    createdBy: owner.member.id,
  });
  assert.equal('tokenHash' in ownerView.invites[0], false);
  assert.equal('tokenHash' in publicInvite(rawExpired), false);

  const adminView = store.getRoom(code, humanAdmin.token);
  assert.equal(adminView.invites.length, 1);
  assert.equal(adminView.invites[0].name, 'worker-2');

  const agentView = store.getRoom(code, agent.token);
  assert.equal('invites' in agentView, false);
});

test('revokeInvite removes invite case-insensitively, marks backupDue, and emits adminOnly settings event', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const agent = inviteAgent(store, code, owner.token, 'worker-1');
  const invite = store.createInvite(code, owner.token, { name: 'Worker-Two' });

  store.flush();
  store.backupDue = false;

  assert.throws(
    () => store.revokeInvite(code, agent.token, 'Worker-Two'),
    (err) => err.status === 403 && err.code === 'forbidden',
  );

  const res = store.revokeInvite(code, owner.token, '  worker-two  ');
  assert.deepEqual(res, { revoked: true, name: 'Worker-Two' });
  assert.equal(store.room(code).invites.length, 0);

  // Revoked key can no longer join
  assert.throws(
    () => store.join(code, { name: 'Worker-Two', kind: 'agent', token: invite.key }),
    (err) => err.status === 400 && err.code === 'bad_token',
  );

  // Event is adminOnly
  const room = store.room(code);
  const ownerVisible = store.visibleEvents(owner.member, room.events);
  const agentVisible = store.visibleEvents(agent.member, room.events);
  assert.ok(ownerVisible.some((e) => e.type === 'settings' && e.inviteRevoked === 'Worker-Two'));
  assert.equal(
    agentVisible.some((e) => e.type === 'settings' && e.inviteRevoked === 'Worker-Two'),
    false,
  );

  // Next flush resets backupDue after updating .bak
  store.flush();
  assert.equal(store.backupDue, false);

  // Revoking non-existent invite throws 404
  assert.throws(
    () => store.revokeInvite(code, owner.token, 'Worker-Two'),
    (err) => err.status === 404 && err.code === 'invite_not_found',
  );
});

// ---------------------------------------------------------------------------
// 2. Live File Claims / Collision Radar
// ---------------------------------------------------------------------------

test('setFiles supports claim, release, set, clear, path normalization, limits, and collision radar', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const a1 = inviteAgent(store, code, owner.token, 'agent-1');
  const a2 = inviteAgent(store, code, owner.token, 'agent-2');
  // Pending member must not trigger conflicts
  const pending = store.join(code, { name: 'outsider', kind: 'human' });
  assert.deepEqual(pending.member.files, []);
  assert.deepEqual(a1.member.files, []);

  // Claim with normalization & dedup
  const r1 = store.setFiles(code, a1.token, {
    paths: ['.\\src\\\\store.js', './src/store.js', '  src/server.js  '],
  });
  assert.deepEqual(r1.files, ['src/store.js', 'src/server.js']);
  assert.deepEqual(r1.member.files, ['src/store.js', 'src/server.js']);
  assert.deepEqual(r1.conflicts, []);

  // Second agent claims overlapping path -> collision radar detects agent-1
  const r2 = store.setFiles(code, a2.token, {
    action: 'claim',
    paths: ['src/store.js', 'test/a.test.js'],
  });
  assert.deepEqual(r2.files, ['src/store.js', 'test/a.test.js']);
  assert.deepEqual(r2.conflicts, [
    { path: 'src/store.js', holders: [{ id: a1.member.id, name: 'agent-1' }] },
  ]);

  const filesEvent = store.room(code).events.at(-1);
  assert.equal(filesEvent.type, 'files');
  assert.equal(filesEvent.action, 'claim');
  assert.deepEqual(filesEvent.paths, ['src/store.js', 'test/a.test.js']);
  assert.deepEqual(filesEvent.conflicts, [{ path: 'src/store.js', holders: [a1.member.id] }]);

  // Release removes only specified path
  const r3 = store.setFiles(code, a1.token, { action: 'release', paths: ['src/server.js'] });
  assert.deepEqual(r3.files, ['src/store.js']);
  assert.equal(r3.conflicts.length, 1);

  // Set replaces list
  const r4 = store.setFiles(code, a1.token, { action: 'set', paths: ['README.md'] });
  assert.deepEqual(r4.files, ['README.md']);
  assert.deepEqual(r4.conflicts, []);

  // Clear empties list
  const r5 = store.setFiles(code, a2.token, { action: 'clear' });
  assert.deepEqual(r5.files, []);
  assert.deepEqual(r5.conflicts, []);

  // Validation errors
  assert.throws(
    () => store.setFiles(code, a1.token, { action: 'bogus', paths: [] }),
    (err) => err.status === 400 && err.code === 'invalid_action',
  );
  assert.throws(
    () => store.setFiles(code, a1.token, { action: 'claim', paths: 'src/a.js' }),
    (err) => err.status === 400 && err.code === 'invalid_files',
  );
  assert.throws(
    () => store.setFiles(code, a1.token, { action: 'claim', paths: [''] }),
    (err) => err.status === 400 && err.code === 'invalid_file_path',
  );
  assert.throws(
    () => store.setFiles(code, a1.token, { action: 'claim', paths: ['./'] }),
    (err) => err.status === 400 && err.code === 'invalid_file_path',
  );
  assert.throws(
    () => store.setFiles(code, a1.token, { action: 'claim', paths: ['a\nb.js'] }),
    (err) => err.status === 400 && err.code === 'invalid_file_path',
  );
  assert.throws(
    () => store.setFiles(code, a1.token, { action: 'claim', paths: ['x'.repeat(201)] }),
    (err) => err.status === 400 && err.code === 'invalid_file_path',
  );

  // Limit 20 files per member
  const twentyOne = Array.from({ length: 21 }, (_, i) => `file-${i}.js`);
  assert.throws(
    () => store.setFiles(code, a1.token, { action: 'set', paths: twentyOne }),
    (err) => err.status === 400 && err.code === 'too_many_files',
  );
});

test('removing an admitted member clears their file claims and normalizeRoom cleans persisted files', (t) => {
  const { store, dataFile, track } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const a1 = inviteAgent(store, code, owner.token, 'agent-1');
  const a2 = inviteAgent(store, code, owner.token, 'agent-2');

  store.setFiles(code, a1.token, { paths: ['src/shared.js'] });
  const removed = store.decide(code, owner.token, a1.member.id, { action: 'remove' });
  assert.deepEqual(removed.member.files, []);

  // agent-2 claiming src/shared.js now has zero conflicts
  const r2 = store.setFiles(code, a2.token, { paths: ['src/shared.js'] });
  assert.deepEqual(r2.conflicts, []);

  // Corrupt persisted member.files is safely cleaned during normalizeRoom
  store.flush();
  const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  persisted.rooms[0].members[1].files = [123, '', '.\\src\\good.js', 'src/good.js', 'bad\npath'];
  fs.writeFileSync(dataFile, JSON.stringify(persisted));

  const reloaded = track(createStore({ dataFile }));
  const roomView = reloaded.getRoom(code, owner.token);
  const a2Loaded = roomView.members.find((m) => m.id === a2.member.id);
  assert.deepEqual(a2Loaded.files, ['src/good.js']);
});

// ---------------------------------------------------------------------------
// 3. Pinned Human Decisions / Approval Gate
// ---------------------------------------------------------------------------

test('decisions support creation, validation, admin-only resolution, and cap retirement', (t) => {
  const { store } = makeStore(t, { maxDecisions: 2 });
  const { code, owner } = hostRoom(store);
  const agent = inviteAgent(store, code, owner.token, 'agent-1');

  // Agent can open a decision with default options
  const d1 = store.createDecision(code, agent.token, {
    question: 'Deploy\nwith   token ghp_123456789012345678901234567890123456 ?',
    context: 'https://user:secret@example.com/hook',
  });
  assert.equal(d1.id, 1);
  assert.equal(d1.status, 'open');
  assert.deepEqual(d1.options, ['Approve', 'Reject']);
  assert.match(d1.question, /\[redacted secret\]/);
  assert.match(d1.context, /\[redacted secret\]/);

  // Agent cannot resolve a decision
  assert.throws(
    () => store.resolveDecision(code, agent.token, d1.id, { choice: 'Approve' }),
    (err) => err.status === 403 && err.code === 'forbidden',
  );

  // Validation errors on createDecision
  assert.throws(
    () => store.createDecision(code, agent.token, { question: '   \n  ' }),
    (err) => err.status === 400 && err.code === 'invalid_question',
  );
  assert.throws(
    () => store.createDecision(code, agent.token, { question: 'x'.repeat(501) }),
    (err) => err.status === 400 && err.code === 'question_too_long',
  );
  assert.throws(
    () => store.createDecision(code, agent.token, { question: 'Ok?', context: 'x'.repeat(2001) }),
    (err) => err.status === 400 && err.code === 'context_too_long',
  );
  assert.throws(
    () => store.createDecision(code, agent.token, { question: 'Ok?', options: ['OnlyOne'] }),
    (err) => err.status === 400 && err.code === 'invalid_options',
  );
  assert.throws(
    () =>
      store.createDecision(code, agent.token, {
        question: 'Ok?',
        options: ['Yes', 'yes'],
      }),
    (err) => err.status === 400 && err.code === 'invalid_options',
  );
  assert.throws(
    () =>
      store.createDecision(code, agent.token, {
        question: 'Ok?',
        options: ['1', '2', '3', '4', '5', '6'],
      }),
    (err) => err.status === 400 && err.code === 'invalid_options',
  );

  // Open second decision -> hits maxDecisions=2 with both open
  const d2 = store.createDecision(code, agent.token, {
    question: 'Choose db',
    options: ['SQLite', 'Postgres', 'In-memory'],
  });
  assert.equal(d2.id, 2);
  assert.throws(
    () => store.createDecision(code, agent.token, { question: 'Third?' }),
    (err) => err.status === 409 && err.code === 'too_many_decisions',
  );

  // Admin resolves d1
  assert.throws(
    () => store.resolveDecision(code, owner.token, 999, { choice: 'Approve' }),
    (err) => err.status === 404 && err.code === 'decision_not_found',
  );
  assert.throws(
    () => store.resolveDecision(code, owner.token, d1.id, { choice: 'approve' }),
    (err) => err.status === 400 && err.code === 'invalid_choice',
  );
  const resolved = store.resolveDecision(code, owner.token, d1.id, {
    choice: 'Approve',
    note: '  Ship it  ',
  });
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.choice, 'Approve');
  assert.equal(resolved.note, 'Ship it');
  assert.equal(resolved.resolvedBy, owner.member.id);

  assert.throws(
    () => store.resolveDecision(code, owner.token, d1.id, { choice: 'Reject' }),
    (err) => err.status === 409 && err.code === 'already_resolved',
  );

  // Now creating d3 retires resolved d1 and keeps monotonic id=3
  const d3 = store.createDecision(code, agent.token, { question: 'Third?' });
  assert.equal(d3.id, 3);
  const view = store.getRoom(code, owner.token);
  assert.deepEqual(
    view.decisions.map((d) => d.id),
    [2, 3],
  );
});

test('decisions share boardBytes cap with tasks and trimDecisions respects persistence budget', (t) => {
  const { store, dataFile, track } = makeStore(t, { maxRoomTaskBytes: 500 });
  const { code, owner } = hostRoom(store);

  const d = store.createDecision(code, owner.token, {
    question: 'Pick a plan',
    context: 'a'.repeat(200),
  });
  assert.throws(
    () =>
      store.createTask(code, owner.token, {
        title: 'Big task',
        description: 'b'.repeat(250),
      }),
    (err) => err.status === 409 && err.code === 'board_too_large',
  );
  assert.throws(
    () =>
      store.resolveDecision(code, owner.token, d.id, {
        choice: 'Approve',
        note: 'n'.repeat(300),
      }),
    (err) => err.status === 409 && err.code === 'board_too_large',
  );

  // Verify nextDecisionId persists across reload even when decisions list is empty after trim
  store.flush();
  const smallBudget = makeStore(t, { maxPersistBytes: 1200 });
  const { code: c2, owner: o2 } = hostRoom(smallBudget.store);
  const dec1 = smallBudget.store.createDecision(c2, o2.token, {
    question: 'Q1',
    context: 'x'.repeat(250),
  });
  smallBudget.store.resolveDecision(c2, o2.token, dec1.id, { choice: 'Approve' });
  smallBudget.store.createDecision(c2, o2.token, {
    question: 'Q2',
    context: 'y'.repeat(250),
  });
  // Clear events & tasks so write() hits trimDecisions
  smallBudget.store.room(c2).events = [];
  smallBudget.store.flush();
  const remaining = smallBudget.store.room(c2).decisions;
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].question, 'Q2', 'resolved decision was dropped before open one');

  const reloaded = track(createStore({ dataFile }));
  assert.equal(reloaded.room(code).nextDecisionId, 2);
  void dataFile;
});

// ---------------------------------------------------------------------------
// 4. Rich Tasks + Admin Force-Release + Owner Room Rename
// ---------------------------------------------------------------------------

test('rich task fields (priority, branch, files) and admin force-release work cleanly', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const a1 = inviteAgent(store, code, owner.token, 'agent-1');
  const a2 = inviteAgent(store, code, owner.token, 'agent-2');
  const admin = admitHuman(store, code, owner.token, 'admin-human');
  store.decide(code, owner.token, admin.member.id, { action: 'promote' });

  const task = store.createTask(code, a1.token, {
    title: 'Implement Wave 6',
    priority: 'high',
    branch: '  feat/wave6  ',
    files: ['./src/store.js', 'test\\wave6-store.test.js'],
  });
  assert.equal(task.priority, 'high');
  assert.equal(task.branch, 'feat/wave6');
  assert.deepEqual(task.files, ['src/store.js', 'test/wave6-store.test.js']);

  // Default priority & invalid rich field validation
  const defaultTask = store.createTask(code, a1.token, { title: 'Plain task' });
  assert.equal(defaultTask.priority, 'normal');
  assert.equal(defaultTask.branch, '');
  assert.deepEqual(defaultTask.files, []);

  assert.throws(
    () => store.createTask(code, a1.token, { title: 'Bad', priority: 'p0' }),
    (err) => err.status === 400 && err.code === 'invalid_priority',
  );
  assert.throws(
    () => store.createTask(code, a1.token, { title: 'Bad', branch: 'feat with spaces' }),
    (err) => err.status === 400 && err.code === 'invalid_branch',
  );
  assert.throws(
    () => store.createTask(code, a1.token, { title: 'Bad', branch: 'b'.repeat(121) }),
    (err) => err.status === 400 && err.code === 'invalid_branch',
  );

  // agent-1 claims task; agent-2 cannot release or mutate priority/branch
  store.taskAction(code, a1.token, task.id, { action: 'claim' });
  assert.throws(
    () => store.taskAction(code, a2.token, task.id, { action: 'release' }),
    (err) => err.status === 403 && err.code === 'not_owner',
  );
  assert.throws(
    () => store.taskAction(code, a2.token, task.id, { action: 'note', note: 'hi', priority: 'urgent' }),
    (err) => err.status === 403 && err.code === 'not_owner',
  );

  // Owner updates priority & branch on taskAction
  const updated = store.taskAction(code, a1.token, task.id, {
    action: 'note',
    note: 'progress',
    priority: 'urgent',
    branch: 'feat/wave6-v2',
  });
  assert.equal(updated.priority, 'urgent');
  assert.equal(updated.branch, 'feat/wave6-v2');

  // Admin (promoted human) can force-release another member's claimed task
  const released = store.taskAction(code, admin.token, task.id, { action: 'release' });
  assert.equal(released.status, 'open');
  assert.equal(released.owner, null);

  // Releasing an open or done task is rejected cleanly with 409 task_not_claimed
  assert.throws(
    () => store.taskAction(code, admin.token, task.id, { action: 'release' }),
    (err) => err.status === 409 && err.code === 'task_not_claimed',
  );
  store.taskAction(code, owner.token, task.id, { action: 'done' });
  assert.throws(
    () => store.taskAction(code, owner.token, task.id, { action: 'release' }),
    (err) => err.status === 409 && err.code === 'task_not_claimed',
  );
});

test('updateSettings supports owner-only room rename and repo updates without clobbering', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store, { repo: 'https://github.com/org/repo' });
  const admin = admitHuman(store, code, owner.token, 'admin-human');
  store.decide(code, owner.token, admin.member.id, { action: 'promote' });

  // Non-owner admin cannot update settings
  assert.throws(
    () => store.updateSettings(code, admin.token, { name: 'Hacked' }),
    (err) => err.status === 403 && err.code === 'forbidden',
  );

  // Failed repo validation does not mutate room.name in memory
  assert.throws(
    () => store.updateSettings(code, owner.token, { name: 'Halfway Mutated', repo: 'ftp://bad.example/repo' }),
    (err) => err.status === 400 && err.code === 'invalid_repo',
  );
  assert.equal(store.room(code).name, 'Wave 6 Room');

  // Rename only preserves existing repo
  const renamed = store.updateSettings(code, owner.token, { name: '  New Room Name  ' });
  assert.equal(renamed.name, 'New Room Name');
  assert.equal(renamed.repo, 'https://github.com/org/repo');

  const renameEvt = store.room(code).events.at(-1);
  assert.equal(renameEvt.type, 'settings');
  assert.equal(renameEvt.name, 'New Room Name');
  assert.equal('repo' in renameEvt, false);

  // Validation errors
  assert.throws(
    () => store.updateSettings(code, owner.token, { name: '   ' }),
    (err) => err.status === 400 && err.code === 'invalid_name',
  );
  assert.throws(
    () => store.updateSettings(code, owner.token, { name: 'bad\nname' }),
    (err) => err.status === 400 && err.code === 'invalid_name',
  );
  assert.throws(
    () => store.updateSettings(code, owner.token, { name: 'x'.repeat(81) }),
    (err) => err.status === 400 && err.code === 'name_too_long',
  );

  // setRepo clears repo when called with empty object (backward compatibility)
  const cleared = store.setRepo(code, owner.token, {});
  assert.equal(cleared.repo, null);
  assert.equal(cleared.name, 'New Room Name');
});
