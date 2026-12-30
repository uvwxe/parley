// The bugs a Dec 24 review of 2.3.1 found: claims on handover and finish, blocking done tasks,
// released tasks in the catch-up, failed saves, restarts, reads that are cancelled, task
// descriptions for agents, and a relay bound to one address.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createBridge } from '../src/mcp.js';
import { createServer } from '../src/server.js';
import { createStore } from '../src/store.js';

function tempStore(t, limits = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-r11-'));
  const dataFile = path.join(dir, 'rooms.json');
  const store = createStore({ dataFile, limits });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { store, dir, dataFile };
}

function room(store) {
  const created = store.createRoom({ name: 'Review' });
  const host = store.join(created.code, { name: 'host', kind: 'human', token: created.ownerKey });
  const seat = (name) => {
    const invite = store.createInvite(created.code, host.token, { name, client: 'codex' });
    return store.join(created.code, { name, token: invite.key });
  };
  return { code: created.code, host, seat };
}

const filesOf = (store, code, name) => store.room(code).members.find((m) => m.name === name).files;

test('taking over a blocked task moves its file claims off the old owner', (t) => {
  const { store } = tempStore(t);
  const { code, seat } = room(store);
  const ann = seat('ann');
  const bob = seat('bob');
  const task = store.createTask(code, ann.token, { title: 'API', files: ['src/api.js'] });
  store.taskAction(code, ann.token, task.id, { action: 'claim' });
  store.taskAction(code, ann.token, task.id, { action: 'block', note: 'waiting on a key' });
  store.taskAction(code, bob.token, task.id, { action: 'claim' });
  assert.deepEqual(filesOf(store, code, 'ann'), []);
  assert.deepEqual(filesOf(store, code, 'bob'), ['src/api.js']);
});

test('finishing one task keeps the files another held task still lists', (t) => {
  const { store } = tempStore(t);
  const { code, seat } = room(store);
  const ann = seat('ann');
  const one = store.createTask(code, ann.token, { title: 'one', files: ['src/shared.js', 'src/one.js'] });
  const two = store.createTask(code, ann.token, { title: 'two', files: ['src/shared.js'] });
  store.taskAction(code, ann.token, one.id, { action: 'claim' });
  store.taskAction(code, ann.token, two.id, { action: 'claim' });
  store.taskAction(code, ann.token, one.id, { action: 'done' });
  assert.deepEqual(filesOf(store, code, 'ann'), ['src/shared.js']);
  store.taskAction(code, ann.token, two.id, { action: 'release' });
  assert.deepEqual(filesOf(store, code, 'ann'), []);
});

test("changing a held task's files keeps those another held task lists", (t) => {
  const { store } = tempStore(t);
  const { code, seat } = room(store);
  const ann = seat('ann');
  const one = store.createTask(code, ann.token, { title: 'one', files: ['src/shared.js'] });
  const two = store.createTask(code, ann.token, { title: 'two', files: ['src/shared.js'] });
  store.taskAction(code, ann.token, one.id, { action: 'claim' });
  store.taskAction(code, ann.token, two.id, { action: 'claim' });
  store.taskAction(code, ann.token, one.id, { action: 'update', files: ['src/other.js'] });
  assert.deepEqual([...filesOf(store, code, 'ann')].sort(), ['src/other.js', 'src/shared.js']);
});

test('a finished task cannot be marked blocked', (t) => {
  const { store } = tempStore(t);
  const { code, seat } = room(store);
  const ann = seat('ann');
  const task = store.createTask(code, ann.token, { title: 'done thing' });
  store.taskAction(code, ann.token, task.id, { action: 'claim' });
  store.taskAction(code, ann.token, task.id, { action: 'done' });
  assert.throws(() => store.taskAction(code, ann.token, task.id, { action: 'block' }), { code: 'task_done' });
  assert.equal(store.room(code).tasks[0].status, 'done');
});

test('the catch-up lists released tasks, also ones released for inactivity', (t) => {
  const { store } = tempStore(t, { releaseMs: 60_000 });
  store.startedAt = 0;
  const { code, host, seat } = room(store);
  const ann = seat('ann');
  const ghost = seat('ghost');
  const a = store.createTask(code, ann.token, { title: 'handed back' });
  const b = store.createTask(code, ann.token, { title: 'abandoned' });
  store.taskAction(code, ann.token, a.id, { action: 'claim' });
  store.taskAction(code, ghost.token, b.id, { action: 'claim' });
  const since = store.room(code).seq;
  store.taskAction(code, ann.token, a.id, { action: 'release' });
  store.room(code).members.find((m) => m.name === 'ghost').lastSeen = new Date(Date.now() - 3_600_000).toISOString();
  store.releaseAbandonedClaims();
  const released = store.digest(code, host.token, { since }).tasks.released;
  assert.deepEqual(
    released.map((x) => [x.title, x.from, Boolean(x.auto)]),
    [
      ['handed back', 'ann', false],
      ['abandoned', 'ghost', true],
    ],
  );
});

test('a failed save is tried again on its own', async (t) => {
  const { store, dir, dataFile } = tempStore(t);
  const blocker = path.join(dir, 'not-a-folder');
  fs.writeFileSync(blocker, 'x');
  const errors = [];
  t.mock.method(console, 'error', (line) => errors.push(line));
  store.dataFile = path.join(blocker, 'rooms.json');
  store.createRoom({ name: 'Unsaved' });
  store.flush();
  assert.ok(errors.some((line) => /cannot save rooms/.test(line)));
  store.dataFile = dataFile;
  await new Promise((resolve) => setTimeout(resolve, 1300));
  const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  assert.ok(saved.rooms.some((r) => r.name === 'Unsaved'), 'the retry wrote the room');
});

test('a restart does not count the time the relay was off as inactivity', (t) => {
  const first = tempStore(t, { releaseMs: 2 * 3_600_000 });
  const { code, seat } = room(first.store);
  const ann = seat('ann');
  const task = first.store.createTask(code, ann.token, { title: 'long job' });
  first.store.taskAction(code, ann.token, task.id, { action: 'claim' });
  first.store.room(code).members.find((m) => m.name === 'ann').lastSeen = new Date(Date.now() - 5 * 3_600_000).toISOString();
  first.store.flush();
  const restarted = createStore({ dataFile: first.dataFile, limits: { releaseMs: 2 * 3_600_000 } });
  t.after(() => restarted.close());
  assert.equal(restarted.releaseAbandonedClaims(), 0, 'nothing is released right after start-up');
  assert.equal(restarted.room(code).tasks[0].status, 'claimed');
  assert.equal(restarted.releaseAbandonedClaims(Date.now() + 2 * 3_600_000 + 1000), 1, 'released once they stay away');
});

function fakeRelay(onEvents) {
  const calls = [];
  const reply = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
  const fetchImpl = async (url, init = {}) => {
    calls.push(url);
    if (url.includes('/events?since=0&ack=1')) return onEvents(init);
    if (url.includes('/events?')) return reply({ events: [], lastSeq: 1 });
    return reply({ members: [], tasks: [], decisions: [], lastSeq: 1, room: { code: 'ROOM' } });
  };
  const bridge = createBridge({ url: 'http://relay', fetchImpl, sessionFile: null });
  Object.assign(bridge, { token: 'k', roomCode: 'ROOM', memberId: 'me', memberName: 'me', cursor: 0 });
  return { bridge, calls, reply };
}

test('a cancelled parley_read keeps its cursor and pulls the read mark back', async () => {
  const controller = new AbortController();
  const { bridge, calls, reply } = fakeRelay(() => {
    controller.abort();
    return reply({ events: [{ seq: 1, ts: new Date().toISOString(), type: 'message', from: 'x', text: 'hi' }], lastSeq: 1 });
  });
  await assert.rejects(bridge.read({ wait_seconds: 5 }, { signal: controller.signal }), /cancelled/);
  assert.equal(bridge.cursor, 0);
  assert.ok(calls.some((url) => /readSeq=0/.test(url)), calls.join('\n'));
});

async function startRelay(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-r11-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json') });
  await new Promise((resolve) => server.listen(0, options.host ?? '127.0.0.1', resolve));
  const host = options.host ?? '127.0.0.1';
  const base = `http://${host}:${server.address().port}`;
  const clients = [];
  t.after(async () => {
    for (const client of clients) await client.close().catch(() => {});
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const post = async (pathName, body, token) => {
    const response = await fetch(`${base}${pathName}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    return response.json();
  };
  const agent = async () => {
    const created = await post('/api/rooms', { name: 'Agents' });
    const host = await post(`/api/rooms/${created.code}/join`, { name: 'host', kind: 'human', token: created.ownerKey });
    const { key } = await post(`/api/rooms/${created.code}/invites`, { name: 'bot', client: 'codex' }, host.token);
    const client = new Client({ name: 'r11', version: '1.0.0' });
    clients.push(client);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp?room=${created.code}&name=bot&client=codex`), {
        requestInit: { headers: { authorization: `Bearer ${key}` } },
      }),
    );
    return { client, code: created.code, hostToken: host.token, post };
  };
  return { agent };
}

test('agents see task descriptions in the room and in full when they claim', async (t) => {
  const relay = await startRelay(t);
  const { client, code, hostToken, post } = await relay.agent();
  const task = await post(`/api/rooms/${code}/tasks`, { title: 'Fix login', description: 'Use the new OAuth callback URL.' }, hostToken);
  const roomText = (await client.callTool({ name: 'parley_room', arguments: {} })).content[0].text;
  assert.match(roomText, /Fix login[^\n]*\n\s+\| Use the new OAuth callback URL\./);
  const claimed = await client.callTool({ name: 'parley_task', arguments: { id: task.task.id, action: 'claim' } });
  assert.match(claimed.content[0].text, /\| Use the new OAuth callback URL\./);
});

const otherAddress = Object.values(os.networkInterfaces())
  .flat()
  .find((entry) => entry && entry.family === 'IPv4' && !entry.internal)?.address;

test('agent tools work when the relay listens on one address', { skip: !otherAddress && 'no non-loopback IPv4 address' }, async (t) => {
  const relay = await startRelay(t, { host: otherAddress });
  const { client } = await relay.agent();
  const result = await client.callTool({ name: 'parley_room', arguments: {} });
  assert.ok(!result.isError, result.content[0].text);
  assert.match(result.content[0].text, /Agents/);
});

test('the catch-up lists a task under where it ended up, not every step', (t) => {
  const { store } = tempStore(t);
  const { code, host, seat } = room(store);
  const ann = seat('ann');
  const a = store.createTask(code, ann.token, { title: 'claimed then released' });
  const b = store.createTask(code, ann.token, { title: 'still in progress' });
  const since = store.room(code).seq;
  store.taskAction(code, ann.token, a.id, { action: 'claim' });
  store.taskAction(code, ann.token, b.id, { action: 'claim' });
  store.taskAction(code, ann.token, a.id, { action: 'release' });
  const tasks = store.digest(code, host.token, { since }).tasks;
  assert.deepEqual(tasks.claimed.map((x) => x.title), ['still in progress']);
  assert.deepEqual(tasks.released.map((x) => x.title), ['claimed then released']);
});
