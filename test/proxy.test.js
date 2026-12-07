import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clientIp, createServer } from '../src/server.js';

function req(remoteAddress, headers) {
  return { socket: { remoteAddress }, headers };
}

test('clientIp trusts CF headers on a Render peer (trustProxy cloudflare)', () => {
  const ip = clientIp(
    req('10.19.6.53', {
      'cf-connecting-ip': '1.1.1.1',
      'true-client-ip': '1.1.1.1',
      'x-forwarded-for': '6.6.6.6, 1.1.1.1, 172.70.1.1, 10.19.6.53',
    }),
    'cloudflare',
  );
  assert.equal(ip, '1.1.1.1');
});

test('clientIp ignores CF headers from a non-Cloudflare private peer', () => {
  const ip = clientIp(
    req('10.19.6.53', {
      'cf-connecting-ip': '1.1.1.1',
      'x-forwarded-for': '6.6.6.6, 192.168.1.50',
    }),
    true,
  );
  assert.equal(ip, '192.168.1.50');
});

test('clientIp reads only the rightmost X-Forwarded-For entry', () => {
  const ip = clientIp(
    req('127.0.0.1', {
      'x-forwarded-for': '6.6.6.6, 192.168.1.50',
    }),
    true,
  );
  assert.equal(ip, '192.168.1.50');
});

test('clientIp falls back to the peer when the rightmost XFF entry is not an IP', () => {
  const ip = clientIp(
    req('10.19.6.53', {
      'x-forwarded-for': '6.6.6.6, 192.168.1.50:8080',
    }),
    true,
  );
  assert.equal(ip, '10.19.6.53');
});

test('clientIp honours CF header from a loopback cloudflared peer', () => {
  const ip = clientIp(
    req('127.0.0.1', { 'cf-connecting-ip': '203.0.113.7' }),
    true,
  );
  assert.equal(ip, '203.0.113.7');
});

test('clientIp ignores proxy headers when the peer is public', () => {
  const ip = clientIp(
    req('8.8.8.8', {
      'cf-connecting-ip': '1.1.1.1',
      'x-forwarded-for': '1.1.1.1, 172.70.1.1',
    }),
    true,
  );
  assert.equal(ip, '8.8.8.8');
});

test('clientIp ignores proxy headers when trustProxy is false', () => {
  const ip = clientIp(
    req('10.19.6.53', {
      'cf-connecting-ip': '1.1.1.1',
      'x-forwarded-for': '1.1.1.1, 172.70.1.1, 10.19.6.53',
    }),
    false,
  );
  assert.equal(ip, '10.19.6.53');
});

async function startRelay(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-proxy-'));
  const server = createServer({ dataFile: path.join(dir, 'rooms.json'), ...options });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    server,
    base,
    async close() {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections?.();
      });
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function initialize(base) {
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1.0.0' },
      },
    }),
  });
  return { status: response.status, sessionId: response.headers.get('mcp-session-id') };
}

test('MCP session flood evicts the least-recently-used session at the global cap', async () => {
  const relay = await startRelay({ limits: { maxMcpSessions: 2, maxMcpSessionsPerIp: 10 } });
  try {
    const first = await initialize(relay.base);
    assert.equal(first.status, 200);
    assert.ok(first.sessionId);

    const second = await initialize(relay.base);
    assert.equal(second.status, 200);
    assert.ok(second.sessionId);

    const third = await initialize(relay.base);
    assert.equal(third.status, 200);
    assert.ok(third.sessionId);

    const evicted = await fetch(`${relay.base}/mcp`, {
      method: 'GET',
      headers: { 'mcp-session-id': first.sessionId },
    });
    assert.equal(evicted.status, 404);
  } finally {
    await relay.close();
  }
});
