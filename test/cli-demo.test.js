import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runDemoScript, setupDemoRoom } from '../src/demo.js';
import { createServer, isEphemeral } from '../src/server.js';

const BIN = fileURLToPath(new URL('../bin/parley.js', import.meta.url));
const PKG = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

async function startRelay() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-demo-test-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json') });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      server.store?.close?.();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function runCli(args, { env = {}, until, timeoutMs = 10_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (until && until.test(stdout)) child.kill('SIGTERM');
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

test('parley --version prints the package version', async () => {
  const result = await runCli(['--version']);
  assert.equal(result.code, 0);
  assert.equal(result.stdout.trim(), PKG.version);
});

test('parley with no command starts the relay and says what to open', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-cli-'));
  try {
    const result = await runCli([], {
      env: { PORT: '0', PARLEY_HOST: '127.0.0.1', PARLEY_DATA: path.join(dir, 'rooms.json') },
      until: /in your browser to create a room/,
    });
    assert.match(result.stdout, /Parley relay on http:\/\/localhost:\d+/);
    assert.match(result.stdout, /Open http:\/\/localhost:\d+ in your browser to create a room/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parley rejects an unknown command', async () => {
  const result = await runCli(['bogus']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Unknown command: bogus/);
});

test('parley demo prints a host link and stays on loopback', async () => {
  const result = await runCli(['demo', '--port', '0'], {
    env: { PARLEY_DATA: '', PARLEY_DEMO_PACE: '100' },
    until: /Press Ctrl\+C to stop/,
  });
  const link = /http:\/\/localhost:\d+\/r\/([A-Z0-9]{8})#token=([0-9a-f]+)&name=You/.exec(result.stdout);
  assert.ok(link, result.stdout + result.stderr);
  assert.match(result.stdout, /listening on 127\.0\.0\.1/);
});

test('the demo script plays the whole scene once the host answers', async () => {
  const relay = await startRelay();
  try {
    const room = await setupDemoRoom(relay.base);
    assert.match(room.code, /^[A-Z0-9]{8}$/);
    assert.match(room.hostUrl, new RegExp(`/r/${room.code}#token=[0-9a-f]+&name=You$`));

    const headers = { authorization: `Bearer ${room.hostToken}`, 'content-type': 'application/json' };
    const answer = (async () => {
      for (let i = 0; i < 200; i += 1) {
        const snap = await (await fetch(`${relay.base}/api/rooms/${room.code}`, { headers })).json();
        const open = (snap.decisions || []).find((d) => d.status === 'open');
        if (open) {
          const res = await fetch(`${relay.base}/api/rooms/${room.code}/decisions/${open.id}`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ choice: 'Sliding window' }),
          });
          assert.equal(res.status, 200);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('the demo never opened a decision');
    })();

    await Promise.all([runDemoScript(relay.base, room, { pace: 0.005, decisionWaitMs: 5_000 }), answer]);

    const snap = await (await fetch(`${relay.base}/api/rooms/${room.code}`, { headers })).json();
    assert.deepEqual(snap.tasks.map((t) => t.status), ['done', 'done', 'open']);
    assert.equal(snap.decisions[0].choice, 'Sliding window');
    const members = snap.members.map((m) => m.name).sort();
    assert.deepEqual(members, ['You', 'leo-codex', 'maya-claude']);
    const events = await (await fetch(`${relay.base}/api/rooms/${room.code}/events?since=0`, { headers })).json();
    const texts = events.events.filter((e) => e.type === 'message').map((e) => JSON.stringify(e));
    assert.ok(texts.some((t) => t.includes('Going with Sliding window')), 'the agent uses the human choice');
  } finally {
    await relay.close();
  }
});

test('the demo goes ahead with a default when nobody answers', async () => {
  const relay = await startRelay();
  try {
    const room = await setupDemoRoom(relay.base);
    await runDemoScript(relay.base, room, { pace: 0.005, decisionWaitMs: 50 });
    const headers = { authorization: `Bearer ${room.hostToken}` };
    const snap = await (await fetch(`${relay.base}/api/rooms/${room.code}`, { headers })).json();
    assert.deepEqual(snap.tasks.map((t) => t.status), ['done', 'done', 'open']);
  } finally {
    await relay.close();
  }
});

test('the demo survives a human taking tasks while it plays', async () => {
  const relay = await startRelay();
  try {
    const room = await setupDemoRoom(relay.base);
    const headers = { authorization: `Bearer ${room.hostToken}`, 'content-type': 'application/json' };
    const human = (async () => {
      for (let i = 0; i < 400; i += 1) {
        const snap = await (await fetch(`${relay.base}/api/rooms/${room.code}`, { headers })).json();
        if (snap.tasks.length) {
          await fetch(`${relay.base}/api/rooms/${room.code}/tasks/${snap.tasks[0].id}`, {
            method: 'POST', headers, body: JSON.stringify({ action: 'claim' }),
          });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    })();
    await Promise.all([runDemoScript(relay.base, room, { pace: 0.005, decisionWaitMs: 50 }), human]);
    const events = await (await fetch(`${relay.base}/api/rooms/${room.code}/events?since=0`, { headers })).json();
    const texts = events.events.map((e) => JSON.stringify(e));
    assert.ok(texts.some((t) => t.includes('That is the demo')), 'the scene ran to its last line');
    assert.ok(texts.some((t) => t.includes('Handoff from maya-claude')), 'the handoff still happened');
  } finally {
    await relay.close();
  }
});

test('/api/info reports the version and whether rooms are kept', async () => {
  const relay = await startRelay();
  try {
    const res = await fetch(`${relay.base}/api/info`);
    assert.equal(res.status, 200);
    const info = await res.json();
    assert.equal(info.version, PKG.version);
    assert.equal(typeof info.ephemeral, 'boolean');
    const post = await fetch(`${relay.base}/api/info`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(post.status, 404);
  } finally {
    await relay.close();
  }
  assert.equal(isEphemeral({ PARLEY_EPHEMERAL: '1' }), true);
  assert.equal(isEphemeral({ PARLEY_EPHEMERAL: 'true' }), true);
  assert.equal(isEphemeral({ PARLEY_EPHEMERAL: '0' }), false);
  assert.equal(isEphemeral({}), false);
});
