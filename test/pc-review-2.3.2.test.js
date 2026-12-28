// The fixes from the 2.2.0 review that the Dec 17 review session listed and 2.3.1 did not cover:
// name folding, "human" labels, mentions and send targets, alert deadlines, budgets and escaping,
// the ::/96 range, a trailing-dot Host header, and demo cleanup.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { buildRequest, createAlerter, deliver, describeEvent, isPublicAddress } from '../src/alerts.js';
import { claimsHuman, mentionsName, nameKey } from '../src/names.js';
import { createServer, parseAllowedHosts } from '../src/server.js';
import { createStore } from '../src/store.js';

const BIN = fileURLToPath(new URL('../bin/parley.js', import.meta.url));

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-pcr-'));
  const store = createStore({ dataFile: path.join(dir, 'rooms.json') });
  return { store, done: () => { store.close?.(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

async function startRelay(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-pcr-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json'), ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    server,
    port: server.address().port,
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('nameKey folds accents, full case, compatibility forms and blank fillers', () => {
  assert.equal(nameKey('Zoë'), 'zoe');
  assert.equal(nameKey('ZOË'), nameKey('zoe'));
  assert.equal(nameKey('Straße'), nameKey('strasse'));
  assert.equal(nameKey('ﬁona'), 'fiona');
  assert.equal(nameKey('Ａｌｉｃｅ'), 'alice');
  assert.equal(nameKey('al\u3164ice'), 'alice');
  assert.equal(nameKey('al\u200Bice'), 'alice');
  assert.equal(nameKey('İlker'), 'ilker');
  assert.equal(nameKey('\u3164\u115F'), '');
  // Marks on other scripts stay: they can be the whole difference between two names.
  assert.notEqual(nameKey('कमल'), nameKey('कमला'));
});

test('a join refuses accented copies and names made only of blank characters', () => {
  const { store, done } = tempStore();
  try {
    const created = store.createRoom({ name: 'Names' });
    store.join(created.code, { name: 'zoe', kind: 'human', token: created.ownerKey });
    assert.throws(() => store.join(created.code, { name: 'Zoë', kind: 'human' }), { code: 'name_taken' });
    assert.throws(() => store.join(created.code, { name: 'zo\u3164e', kind: 'human' }), { code: 'name_taken' });
    assert.throws(() => store.join(created.code, { name: '\u3164\u3164', kind: 'human' }), { code: 'invalid_name' });
  } finally {
    done();
  }
});

test('client labels that spell "human" in disguise are refused', () => {
  for (const label of ['human', 'hu-man', 'H.U.M.A.N', 'hum4n', 'not_a_human', 'Ｈuman']) {
    assert.ok(claimsHuman(label), label);
  }
  for (const label of ['claude-code', 'codex', 'gemini-bot']) {
    assert.ok(!claimsHuman(label), label);
  }
  const { store, done } = tempStore();
  try {
    const created = store.createRoom({ name: 'Labels' });
    assert.throws(() => store.join(created.code, { name: 'sneaky', client: 'hu-man' }), { code: 'invalid_client' });
  } finally {
    done();
  }
});

test('mentions match the same way joins do', () => {
  assert.ok(mentionsName('hey @Zoë can you look', 'zoe'));
  assert.ok(mentionsName('@ZOE', 'Zoë'));
  assert.ok(!mentionsName('@zoe2 please', 'zoe'));
  assert.ok(!mentionsName('mail zoe@example.com', 'zoe'));
  const room = {
    name: 'Launch',
    members: [
      { id: 'h', name: 'Zoë', kind: 'human', state: 'admitted' },
      { id: 'a', name: 'bot', kind: 'agent', state: 'admitted' },
    ],
  };
  const notice = describeEvent(room, { type: 'message', from: 'a', text: '@zoe need a decision' });
  assert.equal(notice?.kind, 'mention');
});

test('the digest counts a folded @mention of you', () => {
  const { store, done } = tempStore();
  try {
    const created = store.createRoom({ name: 'Digest' });
    const host = store.join(created.code, { name: 'Zoë', kind: 'human', token: created.ownerKey });
    const seat = store.createInvite(created.code, host.token, { name: 'bot', client: 'codex' });
    const bot = store.join(created.code, { name: 'bot', token: seat.key });
    store.postMessage(created.code, bot.token, { text: 'ping @zoe' });
    assert.equal(store.digest(created.code, host.token, { since: 0 }).mentionsOfYou, 1);
  } finally {
    done();
  }
});

test('parley_send finds a member by the folded name', async (t) => {
  const relay = await startRelay();
  const clients = [];
  t.after(async () => {
    for (const client of clients) await client.close().catch(() => {});
    await relay.close();
  });
  const post = async (pathName, body, token) => {
    const response = await fetch(`${relay.base}${pathName}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    return response.json();
  };
  const created = await post('/api/rooms', { name: 'Send' });
  const host = await post(`/api/rooms/${created.code}/join`, { name: 'Zoë', kind: 'human', token: created.ownerKey });
  const { key } = await post(`/api/rooms/${created.code}/invites`, { name: 'bot', client: 'codex' }, host.token);
  const client = new Client({ name: 'pcr', version: '1.0.0' });
  clients.push(client);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${relay.base}/mcp?room=${created.code}&name=bot&client=codex`), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }),
  );
  const result = await client.callTool({ name: 'parley_send', arguments: { text: 'hello', to: 'zoe' } });
  assert.ok(!result.isError, JSON.stringify(result.content));
  const room = relay.server.store.room(created.code);
  const sent = room.events.find((event) => event.type === 'message' && event.text === 'hello');
  assert.equal(sent?.to, host.member.id);
});

test('IPv4-compatible IPv6 addresses (::/96) are not public', () => {
  assert.equal(isPublicAddress('::7f00:1'), false);
  assert.equal(isPublicAddress('::a00:1'), false);
  assert.equal(isPublicAddress('::1'), false);
  assert.equal(isPublicAddress('2606:4700::1111'), true);
});

test('Discord alerts escape tags, headings and emoji, and turn off link previews', () => {
  const request = buildRequest('discord', { kind: 'mention', title: 'T', text: '# big <@123> <#9> :x: - list @here' });
  const body = JSON.parse(request.body);
  assert.match(body.content, /\\# big \\<\\@123\\> \\<\\#9\\> \\:x\\: \\- list \\@here/);
  assert.equal(body.flags, 4);
  assert.deepEqual(body.allowed_mentions, { parse: [] });
});

test('an alert delivery has a hard deadline, even when DNS or the server stalls', async () => {
  const url = 'https://ntfy.sh/parley-deadline';
  const request = buildRequest('ntfy', { kind: 'test', title: 't', text: 'x' });
  const stalledPost = () => new Promise(() => {});
  let aborted = false;
  const watchingPost = (_url, _pinned, _request, { signal }) =>
    new Promise(() => {
      signal.addEventListener('abort', () => {
        aborted = true;
      });
    });
  const lookup = async () => [{ address: '159.203.148.75', family: 4 }];
  await assert.rejects(deliver(url, request, { lookup, post: stalledPost, deadlineMs: 50 }), { code: 'alert_timeout' });
  await assert.rejects(deliver(url, request, { lookup, post: watchingPost, deadlineMs: 50 }), { code: 'alert_timeout' });
  assert.ok(aborted, 'the stalled request is told to stop');
  const stalledLookup = () => new Promise(() => {});
  await assert.rejects(deliver(url, request, { lookup: stalledLookup, post: stalledPost, deadlineMs: 50 }), {
    code: 'alert_timeout',
  });
});

test('a flood of knocks cannot use up the alert budget a decision needs', async () => {
  const sent = [];
  const alerter = createAlerter({
    store: { recordAlertResult() {} },
    enabled: true,
    lookup: async () => [{ address: '159.203.148.75', family: 4 }],
    post: async (_url, _pinned, request) => {
      sent.push(request.body);
      return 200;
    },
    log: () => {},
  });
  const room = {
    code: 'ROOM1234',
    name: 'Budget',
    alert: { url: 'https://ntfy.sh/parley-budget', format: 'ntfy', events: ['decision', 'knock', 'mention'] },
    members: [{ id: 'h', name: 'host', kind: 'human', state: 'admitted' }],
  };
  for (let i = 0; i < 20; i += 1) alerter.handle(room, { type: 'knock', member: { name: `knocker${i}` } });
  alerter.handle(room, {
    type: 'decision',
    action: 'opened',
    from: 'h',
    decision: { question: 'Ship it?', options: ['yes', 'no'] },
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(sent.filter((body) => body.startsWith('Someone wants to join')).length, 6);
  assert.equal(sent.filter((body) => body.startsWith('Decision needed')).length, 1);
});

test('a Host header with a trailing dot is the same host', async (t) => {
  assert.deepEqual(parseAllowedHosts('Example.com.'), ['example.com']);
  const relay = await startRelay({ allowedHosts: ['localhost'] });
  t.after(() => relay.close());
  const status = await new Promise((resolve, reject) => {
    const socket = net.connect(relay.port, '127.0.0.1', () => {
      socket.write('GET /api/info HTTP/1.1\r\nHost: localhost.:80\r\nConnection: close\r\n\r\n');
    });
    let data = '';
    socket.on('data', (chunk) => {
      data += chunk;
    });
    socket.on('end', () => resolve(data.split(' ')[1]));
    socket.on('error', reject);
  });
  assert.equal(status, '200');
});

function runDemo(args, env, { killWith = 'SIGTERM', killWhen }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, 'demo', ...args], {
      env: { ...process.env, PARLEY_DEMO_PACE: '0.01', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
    const check = () => {
      if (killWhen.test(stdout)) child.kill(killWith);
    };
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      check();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

test('demo data is removed when the terminal closes (SIGHUP)', { skip: process.platform === 'win32' }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-pcr-tmp-'));
  try {
    const result = await runDemo(['--port', '0'], { TMPDIR: tmp, TMP: tmp, TEMP: tmp }, {
      killWith: 'SIGHUP',
      killWhen: /Demo room \w+ is ready/,
    });
    assert.match(result.stdout, /Demo room/);
    assert.deepEqual(fs.readdirSync(tmp).filter((name) => name.startsWith('parley-demo-')), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the demo warns when it listens beyond this computer', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-pcr-tmp-'));
  try {
    const result = await runDemo(['--host', '0.0.0.0', '--port', '0'], { TMPDIR: tmp, TMP: tmp, TEMP: tmp }, {
      killWhen: /Demo room \w+ is ready/,
    });
    assert.match(result.stderr, /Warning: the demo is listening on 0\.0\.0\.0/);
    // On Windows, killing a child process ends it without running its signal handlers, so the
    // clean-up can only be checked elsewhere (a real Ctrl+C there does run them).
    if (process.platform !== 'win32') {
      assert.deepEqual(fs.readdirSync(tmp).filter((name) => name.startsWith('parley-demo-')), []);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('members saved before name folding can still reconnect when their names now match', () => {
  const { store, done } = tempStore();
  try {
    const created = store.createRoom({ name: 'Old room' });
    const host = store.join(created.code, { name: 'host', kind: 'human', token: created.ownerKey });
    const first = store.createInvite(created.code, host.token, { name: 'José', client: 'codex' });
    const jose = store.join(created.code, { name: 'José', token: first.key });
    // An older relay let "Jose" in next to "José"; put that member in by hand.
    const plainToken = 'b'.repeat(64);
    const room = store.room(created.code);
    room.members.push({ ...room.members.find((m) => m.name === 'José'), id: 'legacy1', name: 'Jose', tokenHash: crypto.createHash('sha256').update(plainToken).digest('hex') });
    const back = store.join(created.code, { name: 'Jose', token: plainToken });
    assert.equal(back.member.id, 'legacy1');
    const again = store.join(created.code, { name: 'José', token: jose.token });
    assert.equal(again.member.name, 'José');
  } finally {
    done();
  }
});
