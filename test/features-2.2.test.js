// 2.2.0 features: phone and chat alerts, the admin log, and deleting a room.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  AlertError,
  buildRequest,
  deliver,
  describeEvent,
  detectFormat,
  isPublicAddress,
  maskAlertUrl,
  resolvePublic,
  validateAlertUrl,
} from '../src/alerts.js';
import { createServer } from '../src/server.js';
import { createStore } from '../src/store.js';

const SECRET_URL = 'https://discord.com/api/webhooks/123456/very-secret-token';
const publicLookup = async () => [{ address: '162.159.135.232', family: 4 }];

async function startRelay(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-feat22-'));
  const dataFile = path.join(dir, 'rooms.json');
  const sent = [];
  const alerts = {
    lookup: publicLookup,
    post: async (url, pinned, request) => {
      sent.push({ url, pinned, request });
      return options.status ?? 204;
    },
    ...(options.alerts ?? {}),
  };
  const server = createServer({ dataFile, alerts });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    server,
    dataFile,
    sent,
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

async function call(base, pathname, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, body: json, text };
}

async function setup(base) {
  const created = await call(base, '/api/rooms', { method: 'POST', body: { name: 'Launch' } });
  const code = created.body.code;
  const host = await call(base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name: 'aham', kind: 'human', client: 'web', token: created.body.ownerKey },
  });
  const seat = await call(base, `/api/rooms/${code}/invites`, {
    method: 'POST',
    token: host.body.token,
    body: { name: 'bot', client: 'claude-code' },
  });
  const agent = await call(base, `/api/rooms/${code}/join`, {
    method: 'POST',
    body: { name: 'bot', kind: 'agent', token: seat.body.key },
  });
  return { code, host: host.body, agent: { ...agent.body, key: seat.body.key } };
}

const until = async (check, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return check();
};

test('alert URLs must be public https with no credentials or odd ports', () => {
  assert.equal(validateAlertUrl(` ${SECRET_URL}#frag `), SECRET_URL);
  for (const [url, code] of [
    ['http://discord.com/api/webhooks/1/x', 'alert_url_not_https'],
    ['https://user:pw@example.com/hook', 'alert_url_has_credentials'],
    ['https://example.com:8443/hook', 'alert_url_bad_port'],
    ['https://127.0.0.1/hook', 'alert_url_private'],
    ['https://[::1]/hook', 'alert_url_private'],
    ['https://169.254.169.254/latest/meta-data', 'alert_url_private'],
    ['https://localhost/hook', 'alert_url_private'],
    ['https://printer.local/hook', 'alert_url_private'],
    ['https://intranet/hook', 'alert_url_private'],
    ['not a url', 'invalid_alert_url'],
    [`https://example.com/${'a'.repeat(600)}`, 'invalid_alert_url'],
  ]) {
    assert.throws(() => validateAlertUrl(url), (error) => error instanceof AlertError && error.code === code, url);
  }
});

test('only public addresses pass', () => {
  for (const ip of ['8.8.8.8', '162.159.135.232', '2606:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
  for (const ip of [
    '10.1.2.3', '172.20.0.1', '192.168.1.1', '127.0.0.1', '0.0.0.0', '100.64.0.1', '169.254.169.254',
    '224.0.0.1', '255.255.255.255', '198.18.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1',
    '64:ff9b::a00:1', '2002:7f00:1::', 'ff02::1', 'not-an-ip',
  ]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
});

test('a host that resolves to any private address is refused (DNS rebinding)', async () => {
  await assert.rejects(
    resolvePublic('evil.example', async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.5', family: 4 }]),
    (error) => error.code === 'alert_url_private',
  );
  await assert.rejects(resolvePublic('gone.example', async () => { throw new Error('ENOTFOUND'); }), (error) => error.code === 'alert_host_not_found');
  assert.deepEqual(await resolvePublic('ok.example', publicLookup), { address: '162.159.135.232', family: 4 });

  // deliver() connects to the address it checked, and treats non-2xx as a failure.
  const seen = [];
  const status = await deliver(SECRET_URL, { contentType: 'application/json', body: '{}' }, {
    lookup: publicLookup,
    post: async (url, pinned) => {
      seen.push({ url, pinned });
      return 204;
    },
  });
  assert.equal(status, 204);
  assert.deepEqual(seen[0].pinned, { address: '162.159.135.232', family: 4 });
  await assert.rejects(
    deliver(SECRET_URL, { contentType: 'application/json', body: '{}' }, { lookup: publicLookup, post: async () => 404 }),
    (error) => error.code === 'alert_http_404',
  );
});

test('formats are detected and payloads cannot ping or link', () => {
  assert.equal(detectFormat(SECRET_URL), 'discord');
  assert.equal(detectFormat('https://hooks.slack.com/services/T/B/X'), 'slack');
  assert.equal(detectFormat('https://ntfy.sh/parley-topic'), 'ntfy');
  assert.equal(detectFormat('https://example.com/hook'), 'json');
  assert.equal(maskAlertUrl(SECRET_URL), 'https://discord.com/api/…');

  const notice = { kind: 'mention', title: 'bot needs aham in Launch', text: '@everyone [click](https://evil.example) <!channel> *bold*' };
  const discord = JSON.parse(buildRequest('discord', notice).body);
  assert.deepEqual(discord.allowed_mentions, { parse: [] });
  assert.match(discord.content, /\\\[click\\\]\\\(https/);
  assert.match(discord.content, /\\\*bold\\\*/);
  const slack = JSON.parse(buildRequest('slack', notice).body);
  assert.match(slack.text, /&lt;!channel&gt;/);
  assert.equal(slack.unfurl_links, false);
  const ntfy = buildRequest('ntfy', notice);
  assert.match(ntfy.contentType, /^text\/plain/);
  const json = JSON.parse(buildRequest('json', notice, { roomCode: 'ABCD1234', link: 'https://parley.example/r/ABCD1234' }).body);
  assert.equal(json.room, 'ABCD1234');
  assert.equal(json.link, 'https://parley.example/r/ABCD1234');
});

test('only decisions, knocks and agent messages to a person make a notice', () => {
  const room = {
    name: 'Launch‮',
    members: [
      { id: 'h', name: 'aham', kind: 'human', state: 'admitted' },
      { id: 'a', name: 'bot', kind: 'agent', state: 'admitted' },
      { id: 'b', name: 'otherbot', kind: 'agent', state: 'admitted' },
    ],
  };
  const decision = describeEvent(room, { type: 'decision', action: 'opened', from: 'a', decision: { question: 'Ship?', options: ['Yes', 'No'] } });
  assert.equal(decision.title, 'Decision needed in Launch');
  assert.match(decision.text, /bot asks: Ship\? \(Yes \/ No\)/);
  assert.equal(describeEvent(room, { type: 'decision', action: 'resolved', from: 'h', decision: {} }), null);
  assert.match(describeEvent(room, { type: 'knock', member: { name: 'stranger' } }).text, /stranger is waiting/);
  assert.equal(describeEvent(room, { type: 'message', from: 'a', text: 'hey @aham can you look' }).kind, 'mention');
  assert.equal(describeEvent(room, { type: 'message', from: 'a', to: 'h', text: 'direct' }).kind, 'mention');
  assert.equal(describeEvent(room, { type: 'message', from: 'a', text: 'hey @otherbot' }), null);
  assert.equal(describeEvent(room, { type: 'message', from: 'a', text: 'email aham@x.com' }), null);
  assert.equal(describeEvent(room, { type: 'message', from: 'h', text: '@aham note to self' }), null);
  assert.equal(describeEvent(room, { type: 'knock', member: { name: 'x' } }, ['decision']), null);
  const long = describeEvent(room, { type: 'message', from: 'a', to: 'h', text: 'x'.repeat(1000) });
  assert.ok(long.text.length <= 180);
});

test('only the host can set alerts; the URL is never shown back', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host, agent } = await setup(relay.base);

  const byAgent = await call(relay.base, `/api/rooms/${code}/alert`, { method: 'POST', token: agent.token, body: { url: SECRET_URL } });
  assert.equal(byAgent.status, 403);
  const bad = await call(relay.base, `/api/rooms/${code}/alert`, { method: 'POST', token: host.token, body: { url: 'https://10.0.0.1/x' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'alert_url_private');

  const saved = await call(relay.base, `/api/rooms/${code}/alert`, {
    method: 'POST',
    token: host.token,
    body: { url: SECRET_URL, events: ['decision', 'mention'] },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.alert.format, 'discord');
  assert.deepEqual(saved.body.alert.events, ['decision', 'mention']);
  const read = await call(relay.base, `/api/rooms/${code}/alert`, { token: host.token });
  assert.doesNotMatch(read.text, /very-secret-token/);
  const room = await call(relay.base, `/api/rooms/${code}`, { token: host.token });
  assert.doesNotMatch(room.text, /very-secret-token/);
  const events = await call(relay.base, `/api/rooms/${code}/events`, { token: agent.token });
  assert.doesNotMatch(events.text, /very-secret-token/);
});

test('an agent decision and an agent mention send alerts; knocks are skipped when not chosen', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host, agent } = await setup(relay.base);
  await call(relay.base, `/api/rooms/${code}/alert`, {
    method: 'POST',
    token: host.token,
    body: { url: SECRET_URL, events: ['decision', 'mention'] },
  });

  await call(relay.base, `/api/rooms/${code}/decisions`, {
    method: 'POST',
    token: agent.token,
    body: { question: 'Use token bucket?', options: ['Yes', 'No'] },
  });
  await call(relay.base, `/api/rooms/${code}/join`, { method: 'POST', body: { name: 'stranger', kind: 'human' } });
  await call(relay.base, `/api/rooms/${code}/messages`, { method: 'POST', token: agent.token, body: { text: '@aham the tests pass' } });
  await call(relay.base, `/api/rooms/${code}/messages`, { method: 'POST', token: agent.token, body: { text: 'no mention here' } });

  assert.ok(await until(() => relay.sent.length >= 2), `sent ${relay.sent.length}`);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(relay.sent.length, 2);
  const [first, second] = relay.sent.map((entry) => JSON.parse(entry.request.body));
  assert.match(first.content, /Decision needed in Launch/);
  assert.match(second.content, /bot needs aham in Launch/);
  assert.equal(relay.sent[0].url, SECRET_URL);

  const status = await call(relay.base, `/api/rooms/${code}/alert`, { token: host.token });
  assert.ok(status.body.alert.lastSentAt);
  assert.equal(status.body.alert.lastError, null);
});

test('alerts are rate limited per room and kind, and a failure is reported to the host', async (t) => {
  const relay = await startRelay({ status: 404 });
  t.after(() => relay.close());
  const { code, host, agent } = await setup(relay.base);
  await call(relay.base, `/api/rooms/${code}/alert`, { method: 'POST', token: host.token, body: { url: SECRET_URL } });
  for (let i = 0; i < 12; i += 1) {
    await call(relay.base, `/api/rooms/${code}/messages`, { method: 'POST', token: agent.token, body: { text: `@aham ping ${i}` } });
  }
  await until(() => relay.sent.length >= 6);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(relay.sent.length, 6, 'a burst of 6, then nothing until the budget refills');
  const status = await call(relay.base, `/api/rooms/${code}/alert`, { token: host.token });
  assert.equal(status.body.alert.lastError, 'alert_http_404');
  // Each kind of alert has its own budget, so used-up mentions do not block the test button.
  const testSend = await call(relay.base, `/api/rooms/${code}/alert/test`, { method: 'POST', token: host.token, body: {} });
  assert.equal(testSend.status, 502);
  assert.equal(testSend.body.error, 'alert_http_404');
  assert.equal(relay.sent.length, 7);
});

test('the test button sends one note and turning alerts off stops them', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host, agent } = await setup(relay.base);
  const none = await call(relay.base, `/api/rooms/${code}/alert/test`, { method: 'POST', token: host.token, body: {} });
  assert.equal(none.body.error, 'no_alert');
  await call(relay.base, `/api/rooms/${code}/alert`, { method: 'POST', token: host.token, body: { url: 'https://ntfy.sh/parley-abc123xyz' } });
  const sentTest = await call(relay.base, `/api/rooms/${code}/alert/test`, { method: 'POST', token: host.token, body: {} });
  assert.equal(sentTest.status, 200);
  assert.match(relay.sent[0].request.body, /^Parley alerts are on for Launch/);
  const off = await call(relay.base, `/api/rooms/${code}/alert`, { method: 'DELETE', token: host.token });
  assert.equal(off.body.alert, null);
  await call(relay.base, `/api/rooms/${code}/messages`, { method: 'POST', token: agent.token, body: { text: '@aham hello' } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(relay.sent.length, 1);
});

test('PARLEY_ALERTS=0 switches alerts off for the whole relay', async (t) => {
  const relay = await startRelay({ alerts: { enabled: false } });
  t.after(() => relay.close());
  const { code, host } = await setup(relay.base);
  const info = await call(relay.base, '/api/info');
  assert.equal(info.body.alerts, false);
  const set = await call(relay.base, `/api/rooms/${code}/alert`, { method: 'POST', token: host.token, body: { url: SECRET_URL } });
  assert.equal(set.status, 403);
  assert.equal(set.body.error, 'alerts_disabled');
});

test('the admin log records host and admin actions and is hidden from agents', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host, agent } = await setup(relay.base);
  const knock = await call(relay.base, `/api/rooms/${code}/join`, { method: 'POST', body: { name: 'sam', kind: 'human', client: 'web' } });
  await call(relay.base, `/api/rooms/${code}/members/${knock.body.member.id}`, { method: 'POST', token: host.token, body: { action: 'admit' } });
  await call(relay.base, `/api/rooms/${code}/members/${knock.body.member.id}`, { method: 'POST', token: host.token, body: { action: 'promote' } });
  await call(relay.base, `/api/rooms/${code}/lock`, { method: 'POST', token: host.token, body: { locked: true } });
  const decision = await call(relay.base, `/api/rooms/${code}/decisions`, {
    method: 'POST',
    token: agent.token,
    body: { question: 'Merge?', options: ['Yes', 'No'] },
  });
  await call(relay.base, `/api/rooms/${code}/decisions/${decision.body.decision?.id ?? decision.body.id}`, {
    method: 'POST',
    token: host.token,
    body: { action: 'resolve', choice: 'Yes' },
  });
  await call(relay.base, `/api/rooms/${code}/alert`, { method: 'POST', token: host.token, body: { url: SECRET_URL } });

  assert.equal((await call(relay.base, `/api/rooms/${code}/audit`, { token: agent.token })).status, 403);
  const log = await call(relay.base, `/api/rooms/${code}/audit`, { token: host.token });
  assert.equal(log.status, 200);
  const actions = log.body.entries.map((entry) => entry.action);
  assert.deepEqual(actions, ['room_claimed', 'invite_created', 'admit', 'promote', 'locked', 'decision_resolved', 'alert_set']);
  assert.equal(log.body.entries[2].target, 'sam');
  assert.equal(log.body.entries[2].byName, 'aham');
  assert.equal(log.body.entries[5].detail, 'Yes');
  assert.doesNotMatch(log.text, /very-secret-token/);

  // The promoted admin can read it too.
  const sam = knock.body.token;
  assert.equal((await call(relay.base, `/api/rooms/${code}/audit`, { token: sam })).status, 200);
});

test('the admin log is capped and survives a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-feat22-'));
  const dataFile = path.join(dir, 'rooms.json');
  try {
    const store = createStore({ dataFile });
    const created = store.createRoom({ name: 'Cap' });
    const host = store.join(created.code, { name: 'host', kind: 'human', token: created.ownerKey });
    for (let i = 0; i < 230; i += 1) store.setLocked(created.code, host.token, { locked: i % 2 === 0 });
    store.flush();
    store.close();
    const reloaded = createStore({ dataFile });
    const { entries } = reloaded.getAudit(created.code, host.token);
    assert.equal(entries.length, 200);
    assert.equal(entries.at(-1).action, 'unlocked');
    reloaded.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only the host can delete a room, and only by typing its code', async (t) => {
  const relay = await startRelay();
  t.after(() => relay.close());
  const { code, host, agent } = await setup(relay.base);

  assert.equal((await call(relay.base, `/api/rooms/${code}`, { method: 'DELETE', token: agent.token, body: { confirm: code } })).status, 403);
  const wrong = await call(relay.base, `/api/rooms/${code}`, { method: 'DELETE', token: host.token, body: { confirm: 'NOPE' } });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error, 'confirm_code');

  // A member waiting on new events is answered as soon as the room goes.
  const started = Date.now();
  const waiting = call(relay.base, `/api/rooms/${code}/events?since=999&wait=20`, { token: agent.token });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const deleted = await call(relay.base, `/api/rooms/${code}`, { method: 'DELETE', token: host.token, body: { confirm: code.toLowerCase() } });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.deleted, code);
  const ended = await waiting;
  // A missing room answers like a bad key (401), so room codes cannot be probed.
  assert.equal(ended.status, 401);
  assert.ok(Date.now() - started < 5000);

  assert.equal((await call(relay.base, `/api/rooms/${code}`, { token: host.token })).status, 401);

  // Gone for good: not in the data file or its backup after a restart.
  relay.server.store.flush();
  const reloaded = createStore({ dataFile: relay.dataFile });
  assert.equal(reloaded.rooms.has(code), false);
  reloaded.close();
  for (const file of [relay.dataFile, `${relay.dataFile}.bak`]) {
    if (fs.existsSync(file)) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), new RegExp(code));
  }
});

test('postPinned connects to the checked address, verifies TLS for the real name and ignores redirects', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const https = await import('node:https');
  const { postPinned } = await import('../src/alerts.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-tls-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const made = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=alerts.parley.test',
    '-addext', 'subjectAltName=DNS:alerts.parley.test',
    '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'),
  ], { stdio: 'ignore' });
  if (made.error || made.status !== 0) {
    t.skip('openssl is not available');
    return;
  }
  const key = fs.readFileSync(path.join(dir, 'key.pem'));
  const cert = fs.readFileSync(path.join(dir, 'cert.pem'));
  const received = [];
  const server = https.createServer({ key, cert }, (req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      received.push({ host: req.headers.host, path: req.url, body, type: req.headers['content-type'] });
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'https://169.254.169.254/' });
        res.end();
        return;
      }
      res.writeHead(204);
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const pinned = { address: '127.0.0.1', family: 4 };
  const request = { contentType: 'application/json', body: '{"ok":true}' };

  // The name never resolves anywhere: the connection goes to the pinned address only.
  assert.equal(await postPinned('https://alerts.parley.test/hook?x=1', pinned, request, { port, ca: cert }), 204);
  assert.equal(received[0].path, '/hook?x=1');
  assert.equal(received[0].body, '{"ok":true}');
  assert.match(received[0].host, /^alerts\.parley\.test/);

  // A redirect is reported as a failure status and never followed.
  assert.equal(await postPinned('https://alerts.parley.test/redirect', pinned, request, { port, ca: cert }), 302);
  assert.equal(received.length, 2);

  // The certificate must match the URL's host name.
  await assert.rejects(postPinned('https://other.parley.test/hook', pinned, request, { port, ca: cert }), (error) => error.code === 'alert_unreachable');
  // And an untrusted certificate is refused.
  await assert.rejects(postPinned('https://alerts.parley.test/hook', pinned, request, { port }), (error) => error.code === 'alert_unreachable');
});
