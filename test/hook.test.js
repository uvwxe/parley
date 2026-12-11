import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBridge } from '../src/mcp.js';
import { createServer } from '../src/server.js';

async function startRelay(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-hook-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function api(base, pathname, { token, body } = {}) {
  const res = await fetch(base + pathname, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
  });
  return res.json();
}

async function makeRoom(base) {
  const { code, ownerKey } = await api(base, '/api/rooms', { body: { name: 'hooks' } });
  const host = await api(base, `/api/rooms/${code}/join`, {
    body: { name: 'host', kind: 'human', token: ownerKey },
  });
  const invite = async (name) =>
    (await api(base, `/api/rooms/${code}/invites`, { token: host.token, body: { name } })).key;
  const join = async (name) => {
    const key = await invite(name);
    return (await api(base, `/api/rooms/${code}/join`, { body: { name, token: key } })).token;
  };
  return { code, join, invite };
}

const hook = (base, code, key, event = 'UserPromptSubmit', method = 'GET', format) =>
  fetch(
    `${base}/api/hook?room=${code}&key=${key}&client=claude-code&event=${event}${format !== undefined ? `&format=${format}` : ''}`,
    { method },
  );

test('hook injects partner messages once, excludes own, never leaks the token', async (t) => {
  const base = await startRelay(t);
  const { code, join } = await makeRoom(base);
  const tokenA = await join('alice');
  const tokenB = await join('bob');

  await api(base, `/api/rooms/${code}/messages`, { token: tokenB, body: { text: 'bob says hi' } });

  const res = await hook(base, code, tokenA);
  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.ok(!raw.includes(tokenA) && !raw.includes(tokenB));
  const out = JSON.parse(raw);
  assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(out.hookSpecificOutput.additionalContext, /bob.*bob says hi/);

  assert.equal(await (await hook(base, code, tokenA)).text(), '');

  await api(base, `/api/rooms/${code}/messages`, { token: tokenA, body: { text: 'alice own' } });
  assert.equal(await (await hook(base, code, tokenA, 'PostToolUse')).text(), '');

  // The partner's hook cursor is independent; POST works and the event name is echoed.
  const partner = JSON.parse(await (await hook(base, code, tokenB, 'PostToolUse', 'POST')).text());
  assert.equal(partner.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(partner.hookSpecificOutput.additionalContext, /alice own/);
});

test('hook caps lines and answers empty 200 for bad auth', async (t) => {
  const base = await startRelay(t);
  const { code, join } = await makeRoom(base);
  const tokenA = await join('alice');
  const tokenB = await join('bob');
  for (let i = 1; i <= 25; i += 1) {
    await api(base, `/api/rooms/${code}/messages`, { token: tokenB, body: { text: `m${i}` } });
  }
  const { additionalContext } = JSON.parse(await (await hook(base, code, tokenA)).text()).hookSpecificOutput;
  assert.match(additionalContext, /(…|\.\.\.) and 6 more/);
  assert.match(additionalContext, /m19\b/);
  assert.doesNotMatch(additionalContext, /m20\b/);

  for (const [room, key] of [[code, 'f'.repeat(32)], ['NOPE22', tokenA], [code, '']]) {
    const bad = await hook(base, room, key);
    assert.equal(bad.status, 200);
    assert.equal(await bad.text(), '');
  }
});

test('bridge tool results carry an unread notice that read clears', async (t) => {
  const base = await startRelay(t);
  const { code, join, invite } = await makeRoom(base);
  const bridge = createBridge({
    url: base,
    fetchImpl: fetch,
    sessionFile: null,
    room: code,
    name: 'alice',
    key: await invite('alice'),
  });
  // The first call auto-joins; the host's earlier join is unread until read once.
  await bridge.status({ status: 'working' });
  await bridge.read();
  assert.doesNotMatch(await bridge.status({ status: 'working' }), /📬/);
  const tokenB = await join('bob');
  await api(base, `/api/rooms/${code}/status`, { token: tokenB, body: { status: 'x' } });
  await bridge.read();
  assert.doesNotMatch(await bridge.send({ text: 'mine' }), /📬/);

  await api(base, `/api/rooms/${code}/messages`, { token: tokenB, body: { text: 'ping from bob' } });
  const notice = await bridge.status({ status: 'still working' });
  assert.match(notice, /📬 1 new in the room\. Call parley_read\./);
  // Detection must not advance the read cursor.
  assert.match(await bridge.send({ text: 'again' }), /📬 1 new/);

  assert.match(await bridge.read(), /ping from bob/);
  assert.doesNotMatch(await bridge.status({ status: 'done' }), /📬/);
});

test('hook format=text returns plain text, excludes own, never leaks tokens, advances cursor, and returns empty 200 on bad auth', async (t) => {
  const base = await startRelay(t);
  const { code, join } = await makeRoom(base);
  const tokenA = await join('alice');
  const tokenB = await join('bob');

  await api(base, `/api/rooms/${code}/messages`, { token: tokenB, body: { text: 'bob says hi' } });

  const res = await hook(base, code, tokenA, 'UserPromptSubmit', 'GET', 'text');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const text = await res.text();
  assert.ok(!text.includes(tokenA) && !text.includes(tokenB));
  assert.match(text, /bob.*bob says hi/);

  const second = await hook(base, code, tokenA, 'UserPromptSubmit', 'GET', 'text');
  assert.equal(second.status, 200);
  assert.equal(await second.text(), '');

  await api(base, `/api/rooms/${code}/messages`, { token: tokenA, body: { text: 'alice own' } });
  const own = await hook(base, code, tokenA, 'UserPromptSubmit', 'GET', 'text');
  assert.equal(own.status, 200);
  assert.equal(await own.text(), '');

  await api(base, `/api/rooms/${code}/messages`, { token: tokenB, body: { text: 'bob bearer text' } });
  const bearerRes = await fetch(`${base}/api/hook?room=${code}&event=UserPromptSubmit&format=text`, {
    headers: { authorization: `Bearer ${tokenA}` },
  });
  assert.equal(bearerRes.status, 200);
  assert.equal(bearerRes.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.match(await bearerRes.text(), /bob.*bob bearer text/);

  await api(base, `/api/rooms/${code}/messages`, { token: tokenB, body: { text: 'bob fallback' } });
  const bogus = await hook(base, code, tokenA, 'UserPromptSubmit', 'GET', 'bogus');
  assert.equal(bogus.status, 200);
  assert.equal(JSON.parse(await bogus.text()).hookSpecificOutput.hookEventName, 'UserPromptSubmit');

  for (const [room, key] of [[code, 'f'.repeat(32)], ['NOPE22', tokenA], [code, '']]) {
    const bad = await hook(base, room, key, 'UserPromptSubmit', 'GET', 'text');
    assert.equal(bad.status, 200);
    assert.equal(await bad.text(), '');
  }
});

test('hook format=cline returns cline JSON shape, excludes own, and returns empty 200 on bad auth', async (t) => {
  const base = await startRelay(t);
  const { code, join } = await makeRoom(base);
  const tokenA = await join('alice');
  const tokenB = await join('bob');

  await api(base, `/api/rooms/${code}/messages`, { token: tokenB, body: { text: 'bob says hi' } });

  const res = await hook(base, code, tokenA, 'UserPromptSubmit', 'GET', 'cline');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
  const raw = await res.text();
  assert.ok(!raw.includes(tokenA) && !raw.includes(tokenB));
  const out = JSON.parse(raw);
  assert.equal(out.cancel, false);
  assert.equal(out.errorMessage, '');
  assert.match(out.contextModification, /bob.*bob says hi/);

  const second = await hook(base, code, tokenA, 'UserPromptSubmit', 'GET', 'cline');
  assert.equal(second.status, 200);
  assert.equal(await second.text(), '');

  await api(base, `/api/rooms/${code}/messages`, { token: tokenA, body: { text: 'alice own' } });
  const own = await hook(base, code, tokenA, 'UserPromptSubmit', 'GET', 'cline');
  assert.equal(own.status, 200);
  assert.equal(await own.text(), '');

  for (const [room, key] of [[code, 'f'.repeat(32)], ['NOPE22', tokenA], [code, '']]) {
    const bad = await hook(base, room, key, 'UserPromptSubmit', 'GET', 'cline');
    assert.equal(bad.status, 200);
    assert.equal(await bad.text(), '');
  }
});
