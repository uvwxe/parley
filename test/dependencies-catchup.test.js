import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readFileSync as readPkg } from 'node:fs';
const PKG_VERSION = JSON.parse(readPkg(new URL('../package.json', import.meta.url), 'utf8')).version;
import { catchupSince, formatCatchupSummary, parseTaskNumbers } from '../public/ui-helpers.js';
import { createBridge, createMcpServer } from '../src/mcp.js';
import { createServer } from '../src/server.js';
import { createStore } from '../src/store.js';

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
    stores.push(store);
    return store;
  };
  return { store: open(), dataFile, open };
}

function hostRoom(store, name = 'Dependencies') {
  const created = store.createRoom({ name });
  const owner = store.join(created.code, { name: 'owner', kind: 'human', token: created.ownerKey });
  return { code: created.code, owner };
}

function inviteAgent(store, code, adminToken, name) {
  const invite = store.createInvite(code, adminToken, { name });
  return store.join(code, { name, kind: 'agent', token: invite.key });
}

async function startRelay(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-deps-srv-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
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

const isApiError = (status, code) => (error) =>
  error.status === status && error.code === code;

// --- 1. catchupSince --------------------------------------------------------

test('catchupSince returns seenAtEnter when strictly within (0, lastSeq) and falls back otherwise', () => {
  assert.equal(catchupSince(12, 80), 12);
  assert.equal(catchupSince(1, 2), 1);

  assert.equal(catchupSince(80, 80), 30);
  assert.equal(catchupSince(120, 80), 30);
  assert.equal(catchupSince(0, 80), 30);

  // Clamps at 0 when lastSeq < 50
  assert.equal(catchupSince(20, 20), 0);
  assert.equal(catchupSince(35, 20), 0);
  assert.equal(catchupSince(0, 20), 0);
  assert.equal(catchupSince(0, 0), 0);
  assert.equal(catchupSince(0, 80, 10), 70);
});

// --- 2. store.digest() + Bridge.catchup() decisions -------------------------

test('digest tracks cancelled decisions and omits same-window closed decisions from opened past DIGEST_CAP', async (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const bot = inviteAgent(store, code, owner.token, 'bot');

  // Open and close >20 decisions (12 resolved, 12 cancelled = 24 closed) in one window
  const closedIds = [];
  for (let i = 0; i < 12; i += 1) {
    const dRes = store.createDecision(code, bot.token, { question: `Resolve Q${i}?`, options: ['yes', 'no'] });
    store.resolveDecision(code, owner.token, dRes.id, { action: 'resolve', choice: 'yes' });
    closedIds.push(dRes.id);

    const dCan = store.createDecision(code, bot.token, { question: `Cancel Q${i}?`, options: ['yes', 'no'] });
    store.resolveDecision(code, owner.token, dCan.id, { action: 'cancel' });
    closedIds.push(dCan.id);
  }
  // Open one decision and leave it open after >20 closed ones
  const stillOpen = store.createDecision(code, bot.token, { question: 'Still open?', options: ['a', 'b'] });

  const d = store.digest(code, bot.token, { since: 0 });
  assert.equal(d.decisions.resolved.length, 12);
  assert.equal(d.decisions.cancelled.length, 12);
  assert.deepEqual(d.decisions.opened.map((x) => x.id), [stillOpen.id]);
  for (const id of closedIds) {
    assert.ok(!d.decisions.opened.some((x) => x.id === id), `closed decision #${id} omitted from opened`);
  }

  // Also check >20 cancelled decisions triggers decisions.more.cancelled
  for (let i = 0; i < 10; i += 1) {
    const extra = store.createDecision(code, bot.token, { question: `Extra Cancel ${i}?`, options: ['a', 'b'] });
    store.resolveDecision(code, owner.token, extra.id, { action: 'cancel' });
  }
  const d2 = store.digest(code, bot.token, { since: 0 });
  assert.equal(d2.decisions.cancelled.length, 20);
  assert.equal(d2.decisions.more.cancelled, 2);
  assert.deepEqual(d2.decisions.opened.map((x) => x.id), [stillOpen.id]);

  // Verify Bridge.catchup() over REST renders Decisions cancelled and omits closed from Decisions opened
  const base = await startRelay(t);
  const api = async (p, { method = 'GET', token, body } = {}) => {
    const r = await fetch(base + p, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, json: await r.json() };
  };
  const room = (await api('/api/rooms', { method: 'POST', body: { name: 'CatchupDec' } })).json;
  const adm = (await api(`/api/rooms/${room.code}/join`, { method: 'POST', body: { name: 'owner', kind: 'human', token: room.ownerKey } })).json;
  const inv = (await api(`/api/rooms/${room.code}/invites`, { method: 'POST', token: adm.token, body: { name: 'bot', client: 'x' } })).json;
  const agt = (await api(`/api/rooms/${room.code}/join`, { method: 'POST', body: { name: 'bot', kind: 'agent', token: inv.key } })).json;

  const r1 = (await api(`/api/rooms/${room.code}/decisions`, { method: 'POST', token: agt.token, body: { question: 'Resolved Q?', options: ['y', 'n'] } })).json.decision;
  assert.equal((await api(`/api/rooms/${room.code}/decisions/${r1.id}`, { method: 'POST', token: adm.token, body: { action: 'resolve', choice: 'y' } })).status, 200);
  const c1 = (await api(`/api/rooms/${room.code}/decisions`, { method: 'POST', token: agt.token, body: { question: 'Cancelled Q?', options: ['y', 'n'] } })).json.decision;
  assert.equal((await api(`/api/rooms/${room.code}/decisions/${c1.id}`, { method: 'POST', token: adm.token, body: { action: 'cancel' } })).status, 200);
  const o1 = (await api(`/api/rooms/${room.code}/decisions`, { method: 'POST', token: agt.token, body: { question: 'Open Q?', options: ['y', 'n'] } })).json.decision;

  const bridge = createBridge({ url: base, sessionFile: null });
  bridge.token = agt.token;
  bridge.roomCode = room.code;
  bridge.memberId = agt.member.id;
  bridge.memberName = 'bot';

  const text = await bridge.catchup({ since: 0 });
  const openedLine = text.split('\n').find((l) => l.startsWith('Decisions opened:'));
  assert.ok(openedLine);
  assert.match(openedLine, new RegExp(`#${o1.id} Open Q\\?`));
  assert.doesNotMatch(openedLine, new RegExp(`#${r1.id}|#${c1.id}`));
  assert.match(text, new RegExp(`Decisions resolved: #${r1.id} Resolved Q\\? → y$`, 'm'));
  assert.match(text, new RegExp(`Decisions cancelled: #${c1.id} Cancelled Q\\?$`, 'm'));
});

// --- 3. formatCatchupSummary ------------------------------------------------

test('formatCatchupSummary reports every non-empty activity type and returns Nothing new happened. only when empty', () => {
  assert.equal(formatCatchupSummary({}), 'Nothing new happened.');
  assert.equal(
    formatCatchupSummary({
      messages: { total: 0, byAuthor: [] },
      tasks: { created: [], claimed: [], done: [], reopened: [], blocked: [] },
      decisions: { opened: [], resolved: [], cancelled: [] },
      members: { joined: [], left: [] },
    }),
    'Nothing new happened.',
  );

  const nonEmptyCases = [
    { tasks: { created: [{ id: 1, title: 'T' }] } },
    { tasks: { claimed: [{ id: 1, title: 'T', owner: 'bob' }] } },
    { tasks: { reopened: [{ id: 1, title: 'T' }] } },
    { tasks: { blocked: [{ id: 1, title: 'T', owner: 'bob' }] } },
    { decisions: { resolved: [{ id: 1, question: 'Q', choice: 'Yes' }] } },
    { decisions: { cancelled: [{ id: 1, question: 'Q' }] } },
    { members: { joined: ['alice'], left: [] } },
    { members: { joined: [], left: ['bob'] } },
    // .more counts alone when lists are empty
    { tasks: { created: [], more: { created: 3 } } },
    { tasks: { claimed: [], more: { claimed: 3 } } },
    { tasks: { reopened: [], more: { reopened: 3 } } },
    { tasks: { blocked: [], more: { blocked: 3 } } },
    { tasks: { done: [], more: { done: 3 } } },
    { decisions: { opened: [], more: { opened: 3 } } },
    { decisions: { resolved: [], more: { resolved: 3 } } },
    { decisions: { cancelled: [], more: { cancelled: 3 } } },
    { members: { joined: [], left: [], more: { joined: 3 } } },
    { members: { joined: [], left: [], more: { left: 3 } } },
  ];

  for (const digest of nonEmptyCases) {
    const summary = formatCatchupSummary(digest);
    assert.equal(typeof summary, 'string');
    assert.ok(summary.length > 0);
    assert.notEqual(summary, 'Nothing new happened.');
  }
  assert.equal(formatCatchupSummary({ tasks: { created: [], more: { created: 3 } } }), '3 new tasks');
  assert.equal(formatCatchupSummary({ decisions: { cancelled: [], more: { cancelled: 2 } } }), '2 decisions cancelled');
  assert.equal(formatCatchupSummary({ members: { joined: [], left: [], more: { joined: 1, left: 2 } } }), '1 person joined · 2 people left');
});

// --- 4. parseTaskNumbers ----------------------------------------------------

test('parseTaskNumbers validates task IDs, selfId, duplicates, and >10 IDs', () => {
  assert.deepEqual(parseTaskNumbers('#3, 5'), { ids: [3, 5], error: '' });
  assert.deepEqual(parseTaskNumbers(''), { ids: [], error: '' });
  assert.deepEqual(parseTaskNumbers('1, 2, 3, 4, 5, 6, 7, 8, 9, 10'), {
    ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    error: '',
  });

  const badInputs = [
    ['abc'],
    ['3, nope'],
    ['0'],
    ['-1'],
    ['4', 4],
    ['#4', '4'],
    ['3, 3'],
    ['1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11'],
  ];
  for (const args of badInputs) {
    const res = parseTaskNumbers(...args);
    assert.deepEqual(res.ids, [], `expected empty ids for ${JSON.stringify(args)}`);
    assert.equal(typeof res.error, 'string');
    assert.ok(res.error.length > 0, `expected error for ${JSON.stringify(args)}`);
  }
});

// --- 5. taskAction claim with blockedBy checks NEW blockedBy ----------------

test('taskAction claim with blockedBy checks the new blockers and leaves task open/unclaimed on 409', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const bot = inviteAgent(store, code, owner.token, 'bot');

  const openTask = store.createTask(code, owner.token, { title: 'Blocker' });
  const botTask = store.createTask(code, bot.token, { title: 'Waiter' });
  const adminTask = store.createTask(code, owner.token, { title: 'Admin waiter' });

  // Creator claiming with a new open blocker fails 409 without mutating task
  assert.throws(
    () => store.taskAction(code, bot.token, botTask.id, { action: 'claim', blockedBy: [openTask.id] }),
    (err) =>
      err.status === 409 &&
      err.code === 'blocked_by_open_tasks' &&
      JSON.stringify(err.extra.blockers) === JSON.stringify([openTask.id]),
  );
  const afterBot = store.room(code).tasks.find((x) => x.id === botTask.id);
  assert.equal(afterBot.status, 'open');
  assert.equal(afterBot.owner, null);
  assert.deepEqual(afterBot.blockedBy, []);

  // Admin claiming with a new open blocker also fails 409 without mutating task
  assert.throws(
    () => store.taskAction(code, owner.token, adminTask.id, { action: 'claim', blockedBy: [openTask.id] }),
    (err) =>
      err.status === 409 &&
      err.code === 'blocked_by_open_tasks' &&
      JSON.stringify(err.extra.blockers) === JSON.stringify([openTask.id]),
  );
  const afterAdmin = store.room(code).tasks.find((x) => x.id === adminTask.id);
  assert.equal(afterAdmin.status, 'open');
  assert.equal(afterAdmin.owner, null);
  assert.deepEqual(afterAdmin.blockedBy, []);
});

// --- 6. taskAction done enforces open blockers + MCP error message ----------

test('taskAction done refuses unowned and claimed tasks with open blockers and succeeds once done', async (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const bot = inviteAgent(store, code, owner.token, 'bot');

  const blocker = store.createTask(code, owner.token, { title: 'Blocker' });
  const unownedBlocked = store.createTask(code, owner.token, { title: 'Unowned', blockedBy: [blocker.id] });
  const claimedBlocked = store.createTask(code, owner.token, { title: 'Claimed' });
  store.taskAction(code, bot.token, claimedBlocked.id, { action: 'claim' });
  store.taskAction(code, owner.token, claimedBlocked.id, { action: 'update', blockedBy: [blocker.id] });

  assert.throws(
    () => store.taskAction(code, owner.token, unownedBlocked.id, { action: 'done' }),
    (err) =>
      err.status === 409 &&
      err.code === 'blocked_by_open_tasks' &&
      JSON.stringify(err.extra.blockers) === JSON.stringify([blocker.id]),
  );
  assert.throws(
    () => store.taskAction(code, bot.token, claimedBlocked.id, { action: 'done' }),
    (err) =>
      err.status === 409 &&
      err.code === 'blocked_by_open_tasks' &&
      JSON.stringify(err.extra.blockers) === JSON.stringify([blocker.id]),
  );

  store.taskAction(code, owner.token, blocker.id, { action: 'done' });
  assert.equal(store.taskAction(code, owner.token, unownedBlocked.id, { action: 'done' }).status, 'done');
  assert.equal(store.taskAction(code, bot.token, claimedBlocked.id, { action: 'done' }).status, 'done');

  // MCP bridge.task({ action: 'done' }) names blockers and says "finishing"
  const bridge = mcpBridge(async () =>
    jsonResponse(409, {
      error: 'blocked_by_open_tasks',
      task: { id: 5 },
      blockers: [3, 4],
    }),
  );
  await assert.rejects(
    () => bridge.task({ id: 5, action: 'done' }),
    (err) => /#3, #4/.test(err.message) && /finishing/.test(err.message),
  );
});

// --- 7. cleanBlockedBy drops retired IDs, rejects never-existent IDs --------

test('cleanBlockedBy silently drops retired IDs (< nextTaskId) and rejects never-existent IDs (>= nextTaskId)', (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);

  const t1 = store.createTask(code, owner.token, { title: 'Retired' });
  const t2 = store.createTask(code, owner.token, { title: 'Live' });
  const t3 = store.createTask(code, owner.token, { title: 'Target' });

  // Simulate t1 being retired/trimmed from room.tasks while nextTaskId stays ahead of t1.id
  const room = store.room(code);
  room.tasks = room.tasks.filter((item) => item.id !== t1.id);
  assert.ok(t1.id < room.nextTaskId);

  const t4 = store.createTask(code, owner.token, { title: 'Created', blockedBy: [t1.id, t2.id] });
  assert.deepEqual(t4.blockedBy, [t2.id]);

  const updated = store.taskAction(code, owner.token, t3.id, { action: 'update', blockedBy: [t1.id, t2.id] });
  assert.deepEqual(updated.blockedBy, [t2.id]);

  assert.throws(
    () => store.createTask(code, owner.token, { title: 'Bad1', blockedBy: [room.nextTaskId] }),
    isApiError(400, 'invalid_dependency'),
  );
  assert.throws(
    () => store.taskAction(code, owner.token, t3.id, { action: 'update', blockedBy: [999] }),
    isApiError(400, 'invalid_dependency'),
  );
});

// --- 8. blockedBy creator/admin permission check ----------------------------

test('non-creator non-admin cannot change blockedBy on update or claim; creator, admin, and MCP behave properly', async (t) => {
  const { store } = makeStore(t);
  const { code, owner } = hostRoom(store);
  const botA = inviteAgent(store, code, owner.token, 'botA');
  const botB = inviteAgent(store, code, owner.token, 'botB');

  const dep = store.createTask(code, owner.token, { title: 'Dep' });
  const ownerTask = store.createTask(code, owner.token, { title: 'Owner created', blockedBy: [dep.id] });
  const botATask = store.createTask(code, botA.token, { title: 'BotA created' });
  const botATaskBlocked = store.createTask(code, botA.token, { title: 'BotA blocked', blockedBy: [dep.id] });

  // Non-creator non-admin blocked when changing blockedBy (clearing to [], adding, or probing invalid IDs)
  assert.throws(
    () => store.taskAction(code, botA.token, ownerTask.id, { action: 'update', blockedBy: [] }),
    isApiError(403, 'forbidden'),
  );
  assert.throws(
    () => store.taskAction(code, botA.token, ownerTask.id, { action: 'claim', blockedBy: [] }),
    isApiError(403, 'forbidden'),
  );
  assert.throws(
    () => store.taskAction(code, botB.token, botATask.id, { action: 'update', blockedBy: [dep.id] }),
    isApiError(403, 'forbidden'),
  );
  assert.throws(
    () => store.taskAction(code, botB.token, botATaskBlocked.id, { action: 'claim', blockedBy: [] }),
    isApiError(403, 'forbidden'),
  );
  assert.throws(
    () => store.taskAction(code, botB.token, botATask.id, { action: 'update', blockedBy: [999] }),
    isApiError(403, 'forbidden'),
  );
  assert.equal(store.room(code).tasks.find((x) => x.id === ownerTask.id).status, 'open');
  assert.deepEqual(store.room(code).tasks.find((x) => x.id === ownerTask.id).blockedBy, [dep.id]);
  assert.deepEqual(store.room(code).tasks.find((x) => x.id === botATask.id).blockedBy, []);
  assert.deepEqual(store.room(code).tasks.find((x) => x.id === botATaskBlocked.id).blockedBy, [dep.id]);

  // Task creator succeeds
  const updCreator = store.taskAction(code, botA.token, botATask.id, { action: 'update', blockedBy: [dep.id] });
  assert.deepEqual(updCreator.blockedBy, [dep.id]);
  const claimCreator = store.taskAction(code, botA.token, botATask.id, { action: 'claim', blockedBy: [] });
  assert.equal(claimCreator.status, 'claimed');
  assert.deepEqual(claimCreator.blockedBy, []);

  // Human admin (non-creator) succeeds
  const botATask2 = store.createTask(code, botA.token, { title: 'BotA created 2' });
  const updAdmin = store.taskAction(code, owner.token, botATask2.id, { action: 'update', blockedBy: [dep.id] });
  assert.deepEqual(updAdmin.blockedBy, [dep.id]);
  const claimAdmin = store.taskAction(code, owner.token, botATask2.id, { action: 'claim', blockedBy: [] });
  assert.equal(claimAdmin.status, 'claimed');
  assert.deepEqual(claimAdmin.blockedBy, []);

  // MCP bridge.task surfaces clear creator/admin error on 403 forbidden when blocked_by is sent
  const bridge = mcpBridge(async () => jsonResponse(403, { error: 'forbidden' }));
  await assert.rejects(
    () => bridge.task({ id: 5, action: 'update', blocked_by: [] }),
    /task creator or a human admin.*blocked_by/i,
  );
  await assert.rejects(
    () => bridge.task({ id: 5, action: 'claim', blocked_by: [] }),
    /task creator or a human admin.*blocked_by/i,
  );
  await assert.rejects(
    () => bridge.task({ id: 5, action: 'update', note: 'hi' }),
    (err) => !/blocked_by/i.test(err.message),
  );
});

// --- 9. Nits ----------------------------------------------------------------

test('Bridge.catchup sanitizes control chars and includes messages.more; MCP version matches package.json', async () => {
  const server = createMcpServer({});
  assert.equal(server.server._serverInfo.version, PKG_VERSION);

  const digestPayload = {
    since: 1,
    lastSeq: 10,
    messages: {
      total: 42,
      byAuthor: [{ id: 'm1', name: 'bad\nauthor\u2028name\x07', count: 5 }],
      more: 4,
    },
    tasks: {
      created: [{ id: 1, title: 'Create\nline\rbreak' }],
      claimed: [{ id: 2, title: 'Claim\nline', owner: 'bob\nspoof' }],
      done: [{ id: 3, title: 'Done\nline', owner: 'carol\rspoof', branch: 'feat/x\ninjected' }],
      reopened: [{ id: 4, title: 'Reopen\nline' }],
      blocked: [{ id: 5, title: 'Block\nline', owner: 'dave\u2029spoof' }],
    },
    decisions: {
      opened: [{ id: 6, question: 'Open\nquestion?' }],
      resolved: [{ id: 7, question: 'Resolved\nquestion?', choice: 'Choice\nA' }],
      cancelled: [{ id: 8, question: 'Cancelled\nquestion?' }],
    },
    members: {
      joined: ['join\nuser'],
      left: ['left\ruser'],
    },
  };

  const bridge = mcpBridge(async () => jsonResponse(200, digestPayload));
  const output = await bridge.catchup({ since: 1 });
  const bodyLines = output.split('\n').slice(1, -1);

  assert.ok(bodyLines.some((l) => l === 'Messages: 42 (bad author name  5, +4 more)'));
  assert.ok(bodyLines.some((l) => l === 'Tasks created: #1 Create line break'));
  assert.ok(bodyLines.some((l) => l === 'Tasks claimed: #2 Claim line (bob spoof)'));
  assert.ok(bodyLines.some((l) => l === 'Tasks done: #3 Done line (carol spoof, branch feat/x injected)'));
  assert.ok(bodyLines.some((l) => l === 'Tasks reopened: #4 Reopen line'));
  assert.ok(bodyLines.some((l) => l === 'Tasks blocked: #5 Block line (dave spoof)'));
  assert.ok(bodyLines.some((l) => l === 'Decisions opened: #6 Open question?'));
  assert.ok(bodyLines.some((l) => l === 'Decisions resolved: #7 Resolved question? → Choice A'));
  assert.ok(bodyLines.some((l) => l === 'Decisions cancelled: #8 Cancelled question?'));
  assert.ok(bodyLines.some((l) => l === 'Joined: join user'));
  assert.ok(bodyLines.some((l) => l === 'Left: left user'));
});

test('per-room lastSeen save throttle marks two rooms dirty independently', (t) => {
  const { store } = makeStore(t);
  const a = hostRoom(store, 'Room A');
  const b = hostRoom(store, 'Room B');
  store.flush();
  const baseline = store.serializeCount;

  const roomA = store.room(a.code);
  const roomB = store.room(b.code);
  const expired = Date.now() - 61_000;
  store.lastSeenSavedAt.set(roomA, expired);
  store.lastSeenSavedAt.set(roomB, expired);

  // Authenticating roomA expires only roomA's throttle and marks roomA dirty
  store.auth(a.code, a.owner.token);
  store.flush();
  assert.equal(store.serializeCount, baseline + 1);

  // Immediately authenticating roomB within 60s still marks roomB dirty independently
  store.auth(b.code, b.owner.token);
  store.flush();
  assert.equal(store.serializeCount, baseline + 2);

  // Immediate repeats within 60s do not re-serialize either room
  store.auth(a.code, a.owner.token);
  store.auth(b.code, b.owner.token);
  store.flush();
  assert.equal(store.serializeCount, baseline + 2);
});

// --- 10. Follow-ups: set-equal blockedBy & README done-while-blocked note ----

test('REST: non-creator update allows unchanged blockedBy set (any order) and rejects changed lists with 403 before cleanBlockedBy', async (t) => {
  const base = await startRelay(t);
  const api = async (p, { method = 'GET', token, body } = {}) => {
    const r = await fetch(base + p, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, json: await r.json() };
  };

  const created = (await api('/api/rooms', { method: 'POST', body: { name: 'SetEq' } })).json;
  const owner = (await api(`/api/rooms/${created.code}/join`, {
    method: 'POST',
    body: { name: 'owner', kind: 'human', token: created.ownerKey },
  })).json;
  const inv = (await api(`/api/rooms/${created.code}/invites`, {
    method: 'POST',
    token: owner.token,
    body: { name: 'bot', client: 'codex' },
  })).json;
  const bot = (await api(`/api/rooms/${created.code}/join`, {
    method: 'POST',
    body: { name: 'bot', kind: 'agent', token: inv.key },
  })).json;

  const d1 = (await api(`/api/rooms/${created.code}/tasks`, { method: 'POST', token: owner.token, body: { title: 'D1' } })).json.task;
  const d2 = (await api(`/api/rooms/${created.code}/tasks`, { method: 'POST', token: owner.token, body: { title: 'D2' } })).json.task;
  const target = (await api(`/api/rooms/${created.code}/tasks`, {
    method: 'POST',
    token: owner.token,
    body: { title: 'Target', blockedBy: [d1.id, d2.id] },
  })).json.task;

  // Unchanged list in the same order -> 200
  const sameOrder = await api(`/api/rooms/${created.code}/tasks/${target.id}`, {
    method: 'POST',
    token: bot.token,
    body: { action: 'update', priority: 'high', blockedBy: [d1.id, d2.id] },
  });
  assert.equal(sameOrder.status, 200);
  assert.equal(sameOrder.json.task.priority, 'high');
  assert.deepEqual(sameOrder.json.task.blockedBy, [d1.id, d2.id]);

  // Unchanged list in a different order -> 200 (keeps stored order)
  const diffOrder = await api(`/api/rooms/${created.code}/tasks/${target.id}`, {
    method: 'POST',
    token: bot.token,
    body: { action: 'update', priority: 'urgent', blockedBy: [d2.id, d1.id] },
  });
  assert.equal(diffOrder.status, 200);
  assert.equal(diffOrder.json.task.priority, 'urgent');
  assert.deepEqual(diffOrder.json.task.blockedBy, [d1.id, d2.id]);

  // Changed lists from a non-creator -> 403 forbidden (before cleanBlockedBy)
  for (const bad of [[d1.id], [], [d1.id, d2.id, 999], [d1.id, d1.id, d2.id]]) {
    const res = await api(`/api/rooms/${created.code}/tasks/${target.id}`, {
      method: 'POST',
      token: bot.token,
      body: { action: 'update', blockedBy: bad },
    });
    assert.equal(res.status, 403, `expected 403 for ${JSON.stringify(bad)}`);
    assert.equal(res.json.error, 'forbidden');
  }
});

test('README documents done-while-blocked rule for already-claimed tasks', () => {
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const section = readme.slice(readme.indexOf('## Task dependencies & stale claims'));
  assert.match(section, /already claimed/i);
  assert.match(section, /cannot mark it `done`/i);
  assert.match(section, /`block` or `release`/i);
});
