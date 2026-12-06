import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createBridge, createMcpServer } from './mcp.js';
import { ApiError, createStore } from './store.js';

const MAX_BODY = 64 * 1024;
const MCP_IDLE_MS = 60 * 60 * 1000;
const MCP_SWEEP_MS = 60 * 1000;
const PUBLIC_DIR = path.resolve(fileURLToPath(new URL('../public/', import.meta.url)));

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export function createServer({ dataFile } = {}) {
  const store = createStore({ dataFile });
  const sessions = new Map();
  const server = http.createServer((req, res) => {
    handle(req, res, store, { server, sessions }).catch((error) => fail(res, error));
  });
  server.store = store;

  const sweep = setInterval(() => {
    const cutoff = Date.now() - MCP_IDLE_MS;
    for (const [sessionId, entry] of sessions) {
      if (entry.lastUsed >= cutoff) continue;
      sessions.delete(sessionId);
      Promise.resolve(entry.server.close()).catch(() => {});
    }
  }, MCP_SWEEP_MS);
  sweep.unref?.();

  server.on('close', () => {
    clearInterval(sweep);
    for (const entry of sessions.values()) {
      Promise.resolve(entry.server.close()).catch(() => {});
    }
    sessions.clear();
    store.close();
  });
  return server;
}

export function startServer({ port, dataFile } = {}) {
  const server = createServer({ dataFile });
  const configured = port === undefined || port === null || port === ''
    ? process.env.PORT
    : port;
  const listenPort = configured === undefined || configured === ''
    ? 7777
    : Number(configured);

  server.on('error', (error) => {
    console.error(`Parley relay failed: ${error.message}`);
    process.exitCode = 1;
  });
  server.listen(listenPort, '0.0.0.0', () => {
    const address = server.address();
    const actualPort = address && typeof address === 'object' ? address.port : listenPort;
    console.log(`Parley relay on http://localhost:${actualPort}`);
  });
  return server;
}

async function handle(req, res, store, context) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') {
    if (req.method !== 'GET') throw new ApiError(404, 'not_found');
    sendJson(res, 200, { ok: true });
    return;
  }

  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[0] === 'api') {
    await handleApi(req, res, store, url, parts);
    return;
  }

  if (url.pathname === '/mcp') {
    await handleMcp(req, res, context, url);
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    serveStatic(req, res, url.pathname);
    return;
  }
  throw new ApiError(404, 'not_found');
}

async function handleApi(req, res, store, url, parts) {
  const [, resource, rawCode, sub, rawId, ...rest] = parts;
  if (resource !== 'rooms' || rest.length) throw new ApiError(404, 'not_found');

  if (!rawCode) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    return sendJson(res, 201, store.createRoom(await readJson(req)));
  }

  const code = rawCode;
  if (req.method === 'POST' && sub === 'join' && !rawId) {
    return sendJson(res, 200, store.join(code, await readJson(req)));
  }

  const token = bearerToken(req);

  if (!sub) {
    if (req.method !== 'GET') throw new ApiError(404, 'not_found');
    return sendJson(res, 200, store.getRoom(code, token));
  }

  if (sub === 'events' && !rawId) {
    if (req.method !== 'GET') throw new ApiError(404, 'not_found');
    const { room } = store.auth(code, token);
    const since = Number.parseInt(url.searchParams.get('since') ?? '0', 10);
    const requestedWait = Number(url.searchParams.get('wait') ?? '0');
    const wait = Number.isFinite(requestedWait) && requestedWait > 0
      ? Math.min(requestedWait, 25)
      : 0;

    const controller = new AbortController();
    req.on('close', () => controller.abort());
    const sinceSeq = Number.isFinite(since) ? since : 0;
    await store.waitForEvents(code, sinceSeq, wait * 1000, controller.signal);
    const events = room.events.filter((event) => event.seq > sinceSeq);
    return sendJson(res, 200, { events, lastSeq: room.seq });
  }

  if (sub === 'messages' && !rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    const event = store.postMessage(code, token, await readJson(req));
    return sendJson(res, 201, { event });
  }

  if (sub === 'status' && !rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    const member = store.setStatus(code, token, await readJson(req));
    return sendJson(res, 200, { member });
  }

  if (sub === 'tasks' && !rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    const task = store.createTask(code, token, await readJson(req));
    return sendJson(res, 201, { task });
  }

  if (sub === 'tasks' && rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    const task = store.taskAction(code, token, Number(rawId), await readJson(req));
    return sendJson(res, 200, { task });
  }

  throw new ApiError(404, 'not_found');
}

async function handleMcp(req, res, { server, sessions }, url) {
  const rawSessionId = req.headers['mcp-session-id'];
  const sessionId = Array.isArray(rawSessionId) ? rawSessionId[0] : rawSessionId;

  if (req.method === 'POST') {
    const body = await readJson(req);

    if (!sessionId) {
      if (!isInitialize(body)) {
        sendMcpError(res, 400, 'Bad Request: Mcp-Session-Id header is required');
        return;
      }
      await openMcpSession(req, res, { server, sessions }, url, body);
      return;
    }

    const entry = sessions.get(sessionId);
    if (!entry) {
      sendMcpError(res, 404, 'Session not found');
      return;
    }
    entry.lastUsed = Date.now();
    await entry.transport.handleRequest(req, res, body);
    return;
  }

  if (req.method === 'GET' || req.method === 'DELETE') {
    if (!sessionId) {
      sendMcpError(res, 400, 'Bad Request: Mcp-Session-Id header is required');
      return;
    }
    const entry = sessions.get(sessionId);
    if (!entry) {
      sendMcpError(res, 404, 'Session not found');
      return;
    }
    entry.lastUsed = Date.now();
    await entry.transport.handleRequest(req, res);
    return;
  }

  throw new ApiError(404, 'not_found');
}

function isInitialize(body) {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some((message) => message?.method === 'initialize');
}

async function openMcpSession(req, res, { server, sessions }, url, body) {
  let entry;
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    onsessioninitialized: (sessionId) => {
      if (entry) sessions.set(sessionId, entry);
    },
    onsessionclosed: (sessionId) => {
      sessions.delete(sessionId);
    },
  });
  transport.onclose = () => {
    if (transport.sessionId) sessions.delete(transport.sessionId);
  };

  const bridge = createBridge({
    url: 'http://127.0.0.1',
    fetchImpl: loopbackFetch(server),
    sessionFile: null,
    room: url.searchParams.get('room') ?? '',
    name: url.searchParams.get('name') ?? '',
    client: url.searchParams.get('client') ?? 'agent',
    key: url.searchParams.get('key') ?? '',
  });
  const mcpServer = createMcpServer(bridge);
  entry = { transport, server: mcpServer, lastUsed: Date.now() };

  try {
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (error) {
    sessions.delete(transport.sessionId);
    await mcpServer.close().catch(() => {});
    throw error;
  }
}

// Resolve the port at request time: createServer returns before listen().
function loopbackFetch(server) {
  return (input, init) => {
    const address = server.address();
    if (!address || typeof address !== 'object') {
      return Promise.reject(new Error('Parley relay is not listening.'));
    }
    const target = String(input).replace(
      /^http:\/\/127\.0\.0\.1/,
      `http://127.0.0.1:${address.port}`,
    );
    return fetch(target, init);
  };
}

function sendMcpError(res, status, message) {
  sendJson(res, status, {
    jsonrpc: '2.0',
    error: { code: status === 404 ? -32001 : -32000, message },
    id: null,
  });
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;

  for await (const chunk of req) {
    if (tooLarge) continue;
    size += chunk.length;
    if (size > MAX_BODY) {
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(chunk);
  }

  if (tooLarge) throw new ApiError(413, 'payload_too_large');
  if (size === 0) return {};

  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ApiError(400, 'invalid_json');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError(400, 'invalid_json');
  }
  return data;
}

function bearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : undefined;
}

function serveStatic(req, res, pathname) {
  let relative;
  if (pathname === '/' || /^\/r\/[^/]+\/?$/.test(pathname)) {
    relative = 'index.html';
  } else {
    try {
      relative = decodeURIComponent(pathname).replace(/^\/+/, '');
    } catch {
      throw new ApiError(400, 'bad_path');
    }
    if (!relative || relative.endsWith('/')) relative += 'index.html';
  }

  const file = path.resolve(PUBLIC_DIR, relative);
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
    throw new ApiError(404, 'not_found');
  }

  let content;
  try {
    content = fs.readFileSync(file);
  } catch {
    throw new ApiError(404, 'not_found');
  }

  res.writeHead(200, {
    'Content-Type': CONTENT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': content.length,
    'Cache-Control': 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : content);
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Authorization, Content-Type, Mcp-Session-Id',
  );
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, status, data) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function fail(res, error) {
  if (res.writableEnded || res.destroyed) return;
  if (error instanceof ApiError) {
    sendJson(res, error.status, { error: error.code, ...error.extra });
    return;
  }
  console.error('parley: request failed', error);
  sendJson(res, 500, { error: 'internal_error' });
}
