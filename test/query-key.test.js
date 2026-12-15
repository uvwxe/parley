import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createServer } from '../src/server.js';

async function startRelay(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-qkey-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json'), ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function post(base, pathname, body, token) {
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

async function roomWithAgent(base) {
  const { code, ownerKey } = await post(base, '/api/rooms', { name: 'keys' });
  const host = await post(base, `/api/rooms/${code}/join`, { name: 'host', kind: 'human', token: ownerKey });
  const key = (await post(base, `/api/rooms/${code}/invites`, { name: 'bot' }, host.token)).key;
  const bot = await post(base, `/api/rooms/${code}/join`, { name: 'bot', token: key });
  await post(base, `/api/rooms/${code}/messages`, { text: 'hello bot' }, host.token);
  return { code, botToken: bot.token };
}

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } },
};

const mcpPost = (base, query, headers = {}) =>
  fetch(`${base}/mcp?${query}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify(initialize),
  });

test('MCP refuses a key in the URL and says how to fix it', async (t) => {
  const base = await startRelay(t);
  const { code, botToken } = await roomWithAgent(base);
  const res = await mcpPost(base, `room=${code}&name=bot&key=${botToken}`);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error.message, /Authorization: Bearer/);
  assert.ok(!JSON.stringify(body).includes(botToken));

  // The same key in a header is accepted.
  const ok = await mcpPost(base, `room=${code}&name=bot`, { authorization: `Bearer ${botToken}` });
  assert.equal(ok.status, 200);
});

test('hook ignores a key in the URL: empty answer, cursor not advanced', async (t) => {
  const base = await startRelay(t);
  const { code, botToken } = await roomWithAgent(base);
  const viaQuery = await fetch(`${base}/api/hook?room=${code}&key=${botToken}`);
  assert.equal(viaQuery.status, 200);
  assert.equal(await viaQuery.text(), '');

  // The message is still unread for the header-authenticated hook.
  const viaHeader = await fetch(`${base}/api/hook?room=${code}&mode=full`, {
    headers: { authorization: `Bearer ${botToken}` },
  });
  assert.match(await viaHeader.text(), /hello bot/);
});

test('allowQueryKey keeps old URL-key configs working', async (t) => {
  const base = await startRelay(t, { allowQueryKey: true });
  const { code, botToken } = await roomWithAgent(base);
  const hook = await fetch(`${base}/api/hook?room=${code}&key=${botToken}&mode=full`);
  assert.match(await hook.text(), /hello bot/);
  const res = await mcpPost(base, `room=${code}&name=bot&key=${botToken}`);
  assert.equal(res.status, 200);
});
