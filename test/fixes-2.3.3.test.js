// The bugs fixed in 2.3.3: collisions that differ only by case in parley_room, task files left
// unclaimed at the cap, the shared stdio session cache, names of removed members, and the size of
// parley_room and of the unread check.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBridge } from '../src/mcp.js';
import { createServer } from '../src/server.js';

async function withRelay(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-233-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json'), alerts: { enabled: false } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const { store } = server;
  const created = store.createRoom({ name: 'Fixes' });
  const host = store.join(created.code, { name: 'host', kind: 'human', token: created.ownerKey });
  const seat = (name) => {
    const invite = store.createInvite(created.code, host.token, { name, client: 'codex' });
    return store.join(created.code, { name, token: invite.key });
  };
  const bridge = (member, fetchImpl) =>
    createBridge({ url, sessionFile: null, room: created.code, name: member.member.name, key: member.token, client: 'codex', fetchImpl });
  try {
    await fn({ dir, url, store, code: created.code, host, seat, bridge });
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('parley_room lists a collision between paths that differ only by case', async () => {
  await withRelay(async ({ store, code, seat, bridge }) => {
    const ann = seat('ann');
    const bob = seat('bob');
    store.setFiles(code, ann.token, { paths: ['src/App.js', 'src/only-ann.js'] });
    store.setFiles(code, bob.token, { paths: ['src/app.js'] });
    const out = await bridge(ann).room();
    assert.match(out, /File conflicts:\n- src\/App\.js: ann, bob/);
    assert.doesNotMatch(out, /- src\/only-ann\.js:/);
  });
});

test('claiming past the 20-file cap says which task files are not claimed', async () => {
  await withRelay(async ({ store, code, seat, bridge }) => {
    const ann = seat('ann');
    store.setFiles(code, ann.token, { paths: Array.from({ length: 18 }, (_, i) => `held-${i}.js`) });
    const files = ['a.js', 'b.js', 'c.js', 'd.js', 'e.js'];
    store.createTask(code, ann.token, { title: 'By queue', files, priority: 'high' });
    store.createTask(code, ann.token, { title: 'By id', files: ['z.js'] });

    const next = await bridge(ann).next();
    assert.match(next, /3 files of this task are NOT claimed for you:\n.*\nc\.js\nd\.js\ne\.js\n/);
    assert.doesNotMatch(next, /Its files are claimed for you/);

    const byId = await bridge(ann).task({ id: 2, action: 'claim' });
    assert.match(byId, /1 file of this task is NOT claimed for you:\n.*\nz\.js\n/);

    // A note on the same task did not touch the claims, so it does not repeat the warning.
    assert.doesNotMatch(await bridge(ann).task({ id: 2, action: 'note', note: 'hi' }), /NOT claimed/);
  });
});

test('a claim that fits says so, and a task without files makes no promise about them', async () => {
  await withRelay(async ({ store, code, seat, bridge }) => {
    const ann = seat('ann');
    store.createTask(code, ann.token, { title: 'With files', files: ['a.js'], priority: 'high' });
    store.createTask(code, ann.token, { title: 'Without files' });
    assert.match(await bridge(ann).next(), /Its files are claimed for you\. Mark it done/);
    const second = await bridge(ann).next();
    assert.match(second, /Without files/);
    assert.doesNotMatch(second, /files are claimed for you|NOT claimed/);
  });
});

test('stdio bridges sharing a session file keep each other\'s seats', async () => {
  await withRelay(async ({ dir, url, code }) => {
    const sessionFile = path.join(dir, 'home', 'sessions.json');
    const stdio = () => createBridge({ url, sessionFile, room: '', name: '', client: 'codex' });
    const early = stdio();
    await early.loadSessions();
    await stdio().join({ code, name: 'two' });
    // Joins that overlap, one of them from a bridge that looked at the file before "two" existed.
    await Promise.all([early.join({ code, name: 'one' }), stdio().join({ code, name: 'three' })]);

    const saved = Object.keys(JSON.parse(fs.readFileSync(sessionFile, 'utf8'))).map((key) => key.split('|').at(-1));
    assert.deepEqual(saved.sort(), ['one', 'three', 'two']);
    // The restarted agent is recognised as itself instead of being told its name is taken.
    assert.match(await stdio().join({ code, name: 'two' }), /as two/);
    assert.deepEqual(fs.readdirSync(path.dirname(sessionFile)), ['sessions.json'], 'no lock or temp file stays');
    if (process.platform !== 'win32') assert.equal(fs.statSync(sessionFile).mode & 0o777, 0o600);
  });
});

test('a session lock left by a crashed bridge is taken over', async () => {
  await withRelay(async ({ dir, url, code }) => {
    const sessionFile = path.join(dir, 'sessions.json');
    const lock = `${sessionFile}.lock`;
    fs.writeFileSync(lock, '');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    await createBridge({ url, sessionFile, room: '', name: '', client: 'codex' }).join({ code, name: 'one' });
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(sessionFile, 'utf8'))).length, 1);
    assert.equal(fs.existsSync(lock), false);
  });
});

test('messages and tasks of a removed member keep their name, marked as removed', async () => {
  await withRelay(async ({ url, store, code, host, seat, bridge }) => {
    const ann = seat('ann');
    const bob = seat('bob');
    store.postMessage(code, bob.token, { text: 'I changed the schema' });
    store.createTask(code, bob.token, { title: 'Schema' });
    store.taskAction(code, bob.token, 1, { action: 'claim' });
    store.taskAction(code, bob.token, 1, { action: 'done' });
    store.decide(code, host.token, bob.member.id, { action: 'remove' });

    const label = /bob \(codex, removed\): I changed the schema/;
    const room = await bridge(ann).room();
    assert.match(room, label);
    assert.match(room, /#1 \[done\] Schema — bob/);
    assert.match(room, /Members \(2\):/);
    assert.match(await bridge(ann).catchup(), /Messages: 1 \(bob 1\)/);
    const hook = await fetch(`${url}/api/hook?room=${code}&mode=full&format=text`, {
      headers: { authorization: `Bearer ${ann.token}` },
    });
    assert.match(await hook.text(), label);
    assert.match(await bridge(ann).read(), label);

    // They are history, not members: nobody can be sent to them, and a denied knock never shows up.
    await assert.rejects(bridge(ann).send({ text: 'hi', to: 'bob' }), /No member named "bob"/);
    const knock = store.join(code, { name: 'stranger' });
    store.decide(code, host.token, knock.member.id, { action: 'deny' });
    assert.deepEqual(store.getRoom(code, ann.token).formerMembers.map((member) => member.name), ['bob']);
  });
});

test('parley_room stays within its size on a full room and keeps what matters', async () => {
  await withRelay(async ({ store, code, host, seat, bridge }) => {
    const ann = seat('ann');
    const bob = seat('bob');
    const filler = (n) => 'x'.repeat(n);
    for (let i = 1; i <= 200; i += 1) {
      store.createTask(code, bob.token, { title: `T${i} ${filler(150)}`, description: filler(600), priority: i === 150 ? 'urgent' : 'normal' });
    }
    for (let i = 1; i <= 60; i += 1) store.taskAction(code, bob.token, i, { action: 'done', note: filler(190) });
    store.taskAction(code, ann.token, 199, { action: 'claim' });
    for (let i = 1; i <= 50; i += 1) {
      const card = store.createDecision(code, bob.token, { question: `Q${i} ${filler(450)}` });
      if (i < 50) store.resolveDecision(code, host.token, card.id, { choice: 'Approve' });
    }
    for (let i = 0; i < 30; i += 1) store.postMessage(code, bob.token, { text: `M${i} ${filler(7000)}` });

    const out = await bridge(ann).room();
    assert.ok(out.length < 42_000, `parley_room is ${out.length} characters`);
    assert.match(out, /#199 \[claimed\] T199 /, "the agent's own task is shown");
    assert.match(out, /#150 \[open\] \[URGENT\] T150 /, 'so is urgent work');
    assert.match(out, /\(\d+ unfinished and \d+ done tasks not shown/);
    assert.match(out, /#50 \[open\] Q50 /, 'open decisions come first');
    assert.match(out, /\d+ more decisions not shown/);
    assert.match(out, /M29 /, 'the latest message is shown');
    assert.match(out, /earlier events not shown/);
  });
});

test('a small board is shown whole and in order', async () => {
  await withRelay(async ({ store, code, seat, bridge }) => {
    const ann = seat('ann');
    for (let i = 1; i <= 20; i += 1) store.createTask(code, ann.token, { title: `T${i}`, description: `about ${i}` });
    const out = await bridge(ann).room();
    const ids = [...out.matchAll(/^- #(\d+) \[open\]/gm)].map((match) => Number(match[1]));
    assert.deepEqual(ids, Array.from({ length: 20 }, (_, i) => i + 1));
    assert.match(out, /about 20/);
    assert.doesNotMatch(out, /not shown|left out/);
  });
});

test('the unread notice asks for counts only, and still works with an older relay', async () => {
  await withRelay(async ({ store, code, seat, bridge }) => {
    const ann = seat('ann');
    const bob = seat('bob');
    for (let i = 0; i < 300; i += 1) store.postMessage(code, bob.token, { text: 'm'.repeat(400) });
    store.createDecision(code, bob.token, { question: 'Ship?' });
    const before = store.unread(code, ann.token, 0).unread;

    let largest = 0;
    const measured = async (input, init) => {
      const res = await fetch(input, init);
      const text = await res.text();
      largest = Math.max(largest, text.length);
      return new Response(text, { status: res.status });
    };
    const notice = new RegExp(`📬 ${before.total} new in the room \\(1 decision update\\)`);
    assert.match(await bridge(ann, measured).status({ status: 'working' }), notice);
    assert.ok(largest < 2000, `largest response was ${largest} characters`);

    const older = (input, init) => fetch(String(input).replace('&unread=1', ''), init);
    assert.match(await bridge(ann, older).status({ status: 'working' }), notice);
  });
});
