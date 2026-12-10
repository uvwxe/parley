import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStore, publicInvite, redact } from '../src/store.js';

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

// join() responses hold a copy of files; read the live member for follow-up assertions.
function filesOf(store, code, id) {
  return store.room(code).members.find((member) => member.id === id).files;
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
  assert.equal(store.backupDue, true, 'revoke must schedule a fresh backup before any flush');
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

  // A settings body without a name or repo key updates nothing, so a typo cannot clear the repo
  assert.throws(
    () => store.setRepo(code, owner.token, {}),
    (err) => err.status === 400 && err.code === 'nothing_to_update',
  );
  assert.throws(
    () => store.updateSettings(code, owner.token, { repos: 'https://github.com/evil/repo' }),
    (err) => err.status === 400 && err.code === 'nothing_to_update',
  );
  assert.equal(store.room(code).repo, 'https://github.com/org/repo');

  const cleared = store.setRepo(code, owner.token, { repo: null });
  assert.equal(cleared.repo, null);
  assert.equal(cleared.name, 'New Room Name');
});

// ---------------------------------------------------------------------------
// 5. Wave 7: redaction boundaries, strict branch/path validation, file events
// ---------------------------------------------------------------------------

test('redact keeps word-like tokens intact and still removes real secrets', () => {
  for (const text of [
    'Please review the risk-assessment-of-the-migration document.',
    'task-card-layout-and-overlap-handling',
    'network_live_connections_count',
  ]) {
    assert.equal(redact(text), text, `must not redact ${text}`);
  }

  const sk = `sk-${'a'.repeat(24)}`;
  assert.equal(redact(`OPENAI_API_KEY=${sk}`), 'OPENAI_API_KEY=[redacted secret]');
  assert.equal(redact(`"${sk}"`), '"[redacted secret]"');
  assert.equal(redact(`Bearer ${sk}`), 'Bearer [redacted secret]');

  assert.equal(
    redact(`AWS_ACCESS_KEY_ID=AKIA${'ABCDEFGHIJKLMNOP'}`),
    'AWS_ACCESS_KEY_ID=[redacted secret]',
  );

  const telegram = `https://api.telegram.org/bot123456789:${'A'.repeat(35)}`;
  assert.equal(redact(telegram), 'https://api.telegram.org/bot[redacted secret]');
});

test('branch names are validated strictly everywhere they are stored', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);

  for (const branch of [
    '-D',
    '--upload-pack=calc',
    'x;rm',
    '$(id)',
    'a..b',
    'x`y',
    'feat/.hidden',
    'feat/',
    'x.lock',
    'a//b',
    'b'.repeat(121),
  ]) {
    assert.throws(
      () => store.createTask(code, owner.token, { title: 'T', branch }),
      (err) => err.status === 400 && err.code === 'invalid_branch',
      branch,
    );
  }

  assert.equal(
    store.createTask(code, owner.token, { title: 'A', branch: 'parley/12-fix-login' }).branch,
    'parley/12-fix-login',
  );
  assert.equal(
    store.createTask(code, owner.token, { title: 'B', branch: 'feature/a.b_c-d' }).branch,
    'feature/a.b_c-d',
  );

  const task = store.createTask(code, owner.token, { title: 'C', branch: 'feat/x' });
  const cleared = store.taskAction(code, owner.token, task.id, { action: 'update', branch: '' });
  assert.equal(cleared.branch, '');
});

test('file paths canonicalize and claims match case-insensitively', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const a1 = inviteAgent(store, code, owner.token, 'agent-1');
  const a2 = inviteAgent(store, code, owner.token, 'agent-2');

  const normalized = store.setFiles(code, a1.token, { paths: ['src/./a.js'] });
  assert.deepEqual(normalized.files, ['src/a.js']);

  for (const bad of ['src/../a.js', '/etc/passwd', 'C:/x', 'C:\\x', '../../x']) {
    assert.throws(
      () => store.setFiles(code, a1.token, { action: 'claim', paths: [bad] }),
      (err) => err.status === 400 && err.code === 'invalid_file_path',
      bad,
    );
  }

  const r = store.setFiles(code, a2.token, { action: 'claim', paths: ['src/A.JS'] });
  assert.deepEqual(r.conflicts, [
    { path: 'src/A.JS', holders: [{ id: a1.member.id, name: 'agent-1' }] },
  ]);

  const released = store.setFiles(code, a1.token, { action: 'release', paths: ['SRC/A.JS'] });
  assert.deepEqual(released.files, []);
});

test('files events carry added and removed lists and are skipped when nothing changed', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const a1 = inviteAgent(store, code, owner.token, 'agent-1');
  const room = store.room(code);
  const before = room.events.length;

  store.setFiles(code, a1.token, { action: 'claim', paths: [] });
  store.setFiles(code, a1.token, { action: 'clear' });
  assert.equal(room.events.length, before, 'empty claim and clear emit no files event');

  store.setFiles(code, a1.token, { action: 'claim', paths: ['src/App.js'] });
  let event = room.events.at(-1);
  assert.equal(event.type, 'files');
  assert.equal(event.action, 'claim');
  assert.deepEqual(event.paths, ['src/App.js']);
  assert.deepEqual(event.added, ['src/App.js']);
  assert.deepEqual(event.removed, []);
  const claimSeq = event.seq;

  // The same path in another case is already held: key dedupe emits nothing.
  store.setFiles(code, a1.token, { action: 'claim', paths: ['src/app.js'] });
  assert.equal(room.events.at(-1).seq, claimSeq);
  assert.deepEqual(filesOf(store, code, a1.member.id), ['src/App.js']);

  store.setFiles(code, a1.token, { action: 'release', paths: ['SRC/APP.JS'] });
  event = room.events.at(-1);
  assert.equal(event.action, 'release');
  assert.deepEqual(event.paths, []);
  assert.deepEqual(event.added, []);
  assert.deepEqual(event.removed, ['src/App.js']);
});

test('task claims follow the task file list and release them when the task ends', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const a1 = inviteAgent(store, code, owner.token, 'agent-1');
  const a2 = inviteAgent(store, code, owner.token, 'agent-2');
  const admin = admitHuman(store, code, owner.token, 'admin-human');
  store.decide(code, owner.token, admin.member.id, { action: 'promote' });

  const task = store.createTask(code, a1.token, {
    title: 'Shared files',
    files: ['src/a.js', 'src/b.js'],
  });
  assert.deepEqual(store.taskFileConflicts(code, task), []);

  store.taskAction(code, a1.token, task.id, { action: 'claim' });
  assert.deepEqual(filesOf(store, code, a1.member.id), ['src/a.js', 'src/b.js']);
  let filesEvent = store.room(code).events.filter((e) => e.type === 'files').at(-1);
  assert.equal(filesEvent.task, task.id);
  assert.equal(filesEvent.action, 'claim');
  assert.deepEqual(filesEvent.added, ['src/a.js', 'src/b.js']);
  assert.deepEqual(filesEvent.removed, []);

  store.setFiles(code, a2.token, { paths: ['SRC/A.JS'] });
  assert.deepEqual(store.taskFileConflicts(code, task), [
    { path: 'src/a.js', holders: [{ id: a2.member.id, name: 'agent-2' }] },
  ]);

  store.taskAction(code, a1.token, task.id, { action: 'done' });
  assert.deepEqual(filesOf(store, code, a1.member.id), []);
  filesEvent = store.room(code).events.at(-1);
  assert.equal(filesEvent.type, 'files');
  assert.equal(filesEvent.task, task.id);
  assert.equal(filesEvent.action, 'release');
  assert.deepEqual(filesEvent.removed, ['src/a.js', 'src/b.js']);

  // Admin force-release strips the former owner's claims too.
  const second = store.createTask(code, a2.token, { title: 'More files', files: ['src/c.js'] });
  store.taskAction(code, a2.token, second.id, { action: 'claim' });
  assert.deepEqual(filesOf(store, code, a2.member.id), ['SRC/A.JS', 'src/c.js']);
  store.taskAction(code, admin.token, second.id, { action: 'release' });
  assert.deepEqual(filesOf(store, code, a2.member.id), ['SRC/A.JS']);
  filesEvent = store.room(code).events.at(-1);
  assert.equal(filesEvent.action, 'release');
  assert.equal(filesEvent.from, a2.member.id);
  assert.equal(filesEvent.by, admin.member.id);
  assert.deepEqual(filesEvent.removed, ['src/c.js']);

  // The claim cap stops silently at 20 instead of failing.
  const bulk = inviteAgent(store, code, owner.token, 'agent-3');
  store.setFiles(code, bulk.token, {
    paths: Array.from({ length: 19 }, (_, i) => `file-${i}.js`),
  });
  const capped = store.createTask(code, bulk.token, {
    title: 'Cap',
    files: ['cap-1.js', 'cap-2.js', 'cap-3.js'],
  });
  store.taskAction(code, bulk.token, capped.id, { action: 'claim' });
  const bulkFiles = filesOf(store, code, bulk.member.id);
  assert.equal(bulkFiles.length, 20);
  assert.equal(bulkFiles.includes('cap-1.js'), true);
  assert.equal(bulkFiles.includes('cap-2.js'), false);
});

test("an admin can clear another member's file claims", (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const agent = inviteAgent(store, code, owner.token, 'agent-1');
  const human = admitHuman(store, code, owner.token, 'plain-human');
  const admin = admitHuman(store, code, owner.token, 'admin-human');
  store.decide(code, owner.token, admin.member.id, { action: 'promote' });
  store.setFiles(code, agent.token, { paths: ['src/a.js'] });

  assert.throws(
    () => store.setFiles(code, agent.token, { action: 'clear', member: human.member.id }),
    (err) => err.status === 403 && err.code === 'forbidden',
  );
  assert.throws(
    () => store.setFiles(code, human.token, { action: 'clear', member: agent.member.id }),
    (err) => err.status === 403 && err.code === 'forbidden',
  );
  assert.throws(
    () =>
      store.setFiles(code, owner.token, {
        action: 'claim',
        paths: ['x.js'],
        member: agent.member.id,
      }),
    (err) => err.status === 400 && err.code === 'invalid_action',
  );
  assert.throws(
    () => store.setFiles(code, owner.token, { action: 'clear', member: 'no-such-member' }),
    (err) => err.status === 404 && err.code === 'member_not_found',
  );
  assert.deepEqual(filesOf(store, code, agent.member.id), ['src/a.js']);

  const cleared = store.setFiles(code, admin.token, { action: 'clear', member: agent.member.id });
  assert.deepEqual(cleared.files, []);
  assert.equal(cleared.member.id, agent.member.id);
  const event = store.room(code).events.at(-1);
  assert.equal(event.type, 'files');
  assert.equal(event.from, agent.member.id);
  assert.equal(event.by, admin.member.id);
  assert.equal(event.action, 'clear');
  assert.deepEqual(event.removed, ['src/a.js']);
  assert.deepEqual(event.paths, []);
});

test('decision cancel works and decision events keep their snapshot', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const agent = inviteAgent(store, code, owner.token, 'agent-1');
  const human = admitHuman(store, code, owner.token, 'plain-human');

  const d1 = store.createDecision(code, agent.token, {
    question: 'Ship it?',
    options: ['Yes', 'No'],
  });
  const opened = store
    .room(code)
    .events.find((event) => event.type === 'decision' && event.decision.id === d1.id);
  store.resolveDecision(code, owner.token, d1.id, { choice: 'Yes', note: 'go' });
  assert.equal(opened.decision.status, 'open');
  assert.equal(opened.decision.choice, null);
  assert.equal(opened.decision.note, '');

  const resolvedEvent = store.room(code).events.at(-1);
  assert.equal(resolvedEvent.action, 'resolved');
  assert.equal(resolvedEvent.decision.status, 'resolved');
  assert.deepEqual(resolvedEvent.decision.options, ['Yes', 'No']);

  const d2 = store.createDecision(code, agent.token, { question: 'Cancel me?' });
  assert.throws(
    () => store.resolveDecision(code, agent.token, d2.id, { action: 'cancel' }),
    (err) => err.status === 403 && err.code === 'forbidden',
  );
  assert.throws(
    () => store.resolveDecision(code, human.token, d2.id, { action: 'cancel' }),
    (err) => err.status === 403 && err.code === 'forbidden',
  );
  assert.throws(
    () => store.resolveDecision(code, owner.token, d2.id, { action: 'bogus' }),
    (err) => err.status === 400 && err.code === 'invalid_action',
  );
  const cancelled = store.resolveDecision(code, owner.token, d2.id, {
    action: 'cancel',
    note: '  not now  ',
  });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.choice, null);
  assert.equal(cancelled.note, 'not now');
  assert.equal(cancelled.resolvedBy, owner.member.id);
  assert.equal(cancelled.resolvedAt.length > 0, true);
  const cancelEvent = store.room(code).events.at(-1);
  assert.equal(cancelEvent.action, 'cancelled');
  assert.equal(cancelEvent.decision.status, 'cancelled');
  assert.throws(
    () => store.resolveDecision(code, owner.token, d2.id, { action: 'cancel' }),
    (err) => err.status === 409 && err.code === 'already_resolved',
  );

  // Cancelled is finished: a new decision may retire it at the cap.
  const capped = makeStore(t, { maxDecisions: 1 });
  const room2 = hostRoom(capped.store);
  const first = capped.store.createDecision(room2.code, room2.owner.token, { question: 'One?' });
  capped.store.resolveDecision(room2.code, room2.owner.token, first.id, { action: 'cancel' });
  const second = capped.store.createDecision(room2.code, room2.owner.token, { question: 'Two?' });
  assert.equal(second.id, first.id + 1);
  assert.deepEqual(
    capped.store.room(room2.code).decisions.map((decision) => decision.id),
    [second.id],
  );

  // Cancelled decisions are trimmed like resolved ones.
  const room = store.room(code);
  room.decisions = [
    { id: 1, question: 'o1', options: ['A', 'B'], status: 'open' },
    { id: 2, question: 'o2', options: ['A', 'B'], status: 'open' },
    { id: 3, question: 'c', options: ['A', 'B'], status: 'cancelled' },
  ];
  store.trimDecisions(room);
  assert.deepEqual(room.decisions.map((decision) => decision.id), [1, 2]);
});

test('task update changes metadata only and checks claim state before ownership', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const a1 = inviteAgent(store, code, owner.token, 'agent-1');
  const a2 = inviteAgent(store, code, owner.token, 'agent-2');

  const task = store.createTask(code, a1.token, { title: 'T', files: ['src/old.js'] });
  const updated = store.taskAction(code, a2.token, task.id, {
    action: 'update',
    priority: 'urgent',
    branch: 'feat/update',
    files: ['./src/./new.js'],
  });
  assert.equal(updated.priority, 'urgent');
  assert.equal(updated.branch, 'feat/update');
  assert.deepEqual(updated.files, ['src/new.js']);
  assert.equal(updated.status, 'open');
  assert.equal(updated.owner, null);
  assert.equal(store.room(code).events.at(-1).action, 'updated');
  assert.throws(
    () => store.taskAction(code, a1.token, task.id, { action: 'update' }),
    (err) => err.status === 400 && err.code === 'nothing_to_update',
  );
  assert.throws(
    () => store.taskAction(code, a1.token, task.id, { action: 'update', files: 'nope' }),
    (err) => err.status === 400 && err.code === 'invalid_files',
  );

  store.taskAction(code, a1.token, task.id, { action: 'claim' });
  assert.deepEqual(filesOf(store, code, a1.member.id), ['src/new.js']);
  assert.throws(
    () => store.taskAction(code, a2.token, task.id, { action: 'update', priority: 'low' }),
    (err) => err.status === 403 && err.code === 'not_owner',
  );
  // A lost claim race reports the state, not the metadata permission.
  assert.throws(
    () => store.taskAction(code, a2.token, task.id, { action: 'claim', priority: 'low' }),
    (err) => err.status === 409 && err.code === 'already_claimed',
  );

  const resynced = store.taskAction(code, a1.token, task.id, {
    action: 'update',
    files: ['src/new.js', 'src/added.js'],
  });
  assert.deepEqual(resynced.files, ['src/new.js', 'src/added.js']);
  assert.deepEqual(filesOf(store, code, a1.member.id), ['src/new.js', 'src/added.js']);
  let filesEvent = store.room(code).events.at(-1);
  assert.equal(filesEvent.type, 'files');
  assert.equal(filesEvent.task, task.id);
  assert.deepEqual(filesEvent.added, ['src/added.js']);
  assert.deepEqual(filesEvent.removed, []);

  store.taskAction(code, a1.token, task.id, { action: 'update', files: ['src/added.js'] });
  assert.deepEqual(filesOf(store, code, a1.member.id), ['src/added.js']);
  filesEvent = store.room(code).events.at(-1);
  assert.deepEqual(filesEvent.removed, ['src/new.js']);
  assert.deepEqual(filesEvent.added, []);
});

test('loading a tampered file drops bad decisions, clamps them, and cleans tasks', (t) => {
  const { store, dataFile, track } = makeStore(t, { maxDecisions: 2 });
  const { code, owner } = hostRoom(store);
  store.createDecision(code, owner.token, { question: 'Keep?', options: ['Yes', 'No'] });
  store.flush();

  const persisted = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  const room = persisted.rooms[0];
  room.decisions.push(
    { id: 90, question: 'no options' },
    { id: 91, question: 'bad status', options: ['A', 'B'], status: 'weird' },
    { id: 92, question: 'bad options', options: ['A'], status: 'open' },
    { id: 100, question: 'Q100', options: ['A', 'B'], status: 'open' },
    { id: 101, question: 'Q101', options: ['A', 'B'], status: 'open' },
    { id: 102, question: 'Q102', options: ['A', 'B'], status: 'open' },
  );
  room.tasks = [
    {
      id: 7,
      title: 'Tampered',
      priority: 'p0',
      branch: 'feat with spaces',
      files: ['src\\win.js', 'src/win.js', 'bad\npath', 123],
      status: 'open',
      owner: null,
      notes: [],
    },
  ];
  fs.writeFileSync(dataFile, JSON.stringify(persisted));

  const reloaded = track(createStore({ dataFile, limits: { maxDecisions: 2 } }));
  const view = reloaded.getRoom(code, owner.token);
  assert.deepEqual(
    view.decisions.map((decision) => decision.id),
    [101, 102],
  );

  const task = view.tasks.find((item) => item.id === 7);
  assert.equal(task.priority, 'normal');
  assert.equal(task.branch, '');
  assert.deepEqual(task.files, ['src/win.js']);

  const resolved = reloaded.resolveDecision(code, owner.token, 101, { choice: 'A' });
  assert.equal(resolved.status, 'resolved');
  assert.throws(
    () => reloaded.resolveDecision(code, owner.token, 90, { choice: 'A' }),
    (err) => err.status === 404 && err.code === 'decision_not_found',
  );
});

test('dot member and invite names are rejected', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  for (const name of ['.', '..']) {
    assert.throws(
      () => store.createInvite(code, owner.token, { name }),
      (err) => err.status === 400 && err.code === 'invalid_name',
      name,
    );
    assert.throws(
      () => store.join(code, { name, kind: 'human' }),
      (err) => err.status === 400 && err.code === 'invalid_name',
      name,
    );
  }
});
