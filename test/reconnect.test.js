import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createServer } from '../src/server.js';

async function listen(dataFile, port = 0) {
  const server = createServer({ dataFile });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return server;
}

function stop(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections?.();
  });
}

test('a keyed agent keeps working after a relay restart without reconnecting by hand', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'parley-reconnect-'));
  const dataFile = path.join(dir, 'rooms.json');
  let server = await listen(dataFile);
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const post = async (pathname, body, token) => {
    const res = await fetch(`${base}${pathname}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  let client;
  try {
    const { code, ownerKey } = (await post('/api/rooms', { name: 'Restart' })).body;
    const host = (await post(`/api/rooms/${code}/join`, { name: 'host', kind: 'human', token: ownerKey })).body;
    const key = (await post(`/api/rooms/${code}/invites`, { name: 'alice' }, host.token)).body.key;

    const url = new URL(`${base}/mcp?room=${code}&name=alice&client=codex`);
    client = new Client({ name: 'alice', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    });
    await client.connect(transport);
    const sessionId = transport.sessionId;
    assert.ok(sessionId);

    await post(`/api/rooms/${code}/messages`, { text: 'before restart' }, host.token);
    const first = await client.callTool({ name: 'parley_read', arguments: {} });
    assert.match(first.content[0].text, /before restart/);

    await stop(server);
    server = await listen(dataFile, port);
    // Let the client pools notice their sockets to the old process are gone.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await post(`/api/rooms/${code}/messages`, { text: 'after restart' }, host.token);

    // Same client, same (now unknown) session id: served statelessly as the same member,
    // and the server-side read cursor means old messages are not delivered again.
    const second = await client.callTool({ name: 'parley_read', arguments: {} });
    assert.equal(second.isError, undefined);
    assert.match(second.content[0].text, /after restart/);
    assert.doesNotMatch(second.content[0].text, /before restart/);

    const sent = await client.callTool({ name: 'parley_send', arguments: { text: 'still here' } });
    assert.equal(sent.isError, undefined);
    const room = await (await fetch(`${base}/api/rooms/${code}`, { headers: { authorization: `Bearer ${host.token}` } })).json();
    assert.equal(room.members.filter((member) => member.name === 'alice').length, 1);

    const stream = await fetch(`${base}/mcp`, {
      headers: { accept: 'text/event-stream', 'mcp-session-id': sessionId, authorization: `Bearer ${key}` },
    });
    assert.equal(stream.status, 405);

    const anonymous = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-session-id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(anonymous.status, 404);
  } finally {
    await client?.close().catch(() => {});
    await stop(server).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});
