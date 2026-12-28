import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { PACKAGE_VERSION, createBridge, createMcpServer, formatEvent, wrapUntrusted } from './mcp.js';
import { createAlerter } from './alerts.js';
import { ApiError, createStore } from './store.js';

const MAX_BODY = 64 * 1024;
const MCP_IDLE_MS = 60 * 60 * 1000;
const MCP_ANON_IDLE_MS = 10 * 60 * 1000;
const MCP_SWEEP_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOOK_MAX_LINES = 20;
const HOOK_MAX_LINE = 400;
const HOOK_LOG_INTERVAL_MS = 60 * 1000;
export function isEphemeral(env = process.env) {
  return /^(1|true|yes)$/i.test(String(env.PARLEY_EPHEMERAL || '').trim());
}

const PUBLIC_DIR = path.resolve(fileURLToPath(new URL('../public/', import.meta.url)));

const DEFAULT_LIMITS = {
  createPerHour: 10,
  createPerDay: 20,
  joinPerHour: 60,
  writesPerMinute: 600,
  readsPerMinute: 300,
  maxRooms: 5000,
  maxRateEntries: 100_000,
  maxRateOverflowEntries: 4096,
  maxMcpSessions: 500,
  maxMcpSessionsPerIp: 10,
  mcpIdleMs: MCP_IDLE_MS,
  mcpAnonIdleMs: MCP_ANON_IDLE_MS,
  roomTtlMs: 30 * DAY_MS,
};

const RATE_WINDOWS = {
  create: { limit: 'createPerHour', windowMs: 60 * 60 * 1000 },
  createDay: { limit: 'createPerDay', windowMs: DAY_MS },
  join: { limit: 'joinPerHour', windowMs: 60 * 60 * 1000 },
  write: { limit: 'writesPerMinute', windowMs: 60 * 1000 },
  read: { limit: 'readsPerMinute', windowMs: 60 * 1000 },
};

const INTERNAL_HEADER = 'x-parley-internal';
const CLIENT_IP_HEADER = 'x-parley-client-ip';
const CSP =
  "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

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

// PARLEY_TRUST_PROXY: '1' trusts proxy headers from a loopback/private peer; 'cloudflare' also
// honours CF-Connecting-IP / True-Client-IP. Render sits behind Cloudflare and sets RENDER, so a
// truthy setting there is upgraded to 'cloudflare' automatically (covers older '1' deploys).
// Keys in a URL end up in proxy logs, shell history and browser history. They are refused
// unless the operator opts in for old configs with PARLEY_ALLOW_QUERY_KEY=1.
function resolveAllowQueryKey(option) {
  if (option !== undefined && option !== null) return Boolean(option);
  return process.env.PARLEY_ALLOW_QUERY_KEY === '1';
}

const QUERY_KEY_REFUSED =
  'Keys in the URL (?key=) are refused because URLs end up in logs and history. Send the key as an "Authorization: Bearer <key>" header instead (the relay operator can allow old configs with PARLEY_ALLOW_QUERY_KEY=1).';

function resolveTrustProxy(option) {
  let trust = option;
  if (trust === undefined || trust === null) {
    if (process.env.PARLEY_TRUST_PROXY === '1') trust = true;
    else if (process.env.PARLEY_TRUST_PROXY === 'cloudflare') trust = 'cloudflare';
    else trust = false;
  }
  return trust && process.env.RENDER === 'true' ? 'cloudflare' : trust;
}

// PARLEY_ALLOWED_HOSTS: comma-separated host names the relay answers to (no ports). When set,
// a request for any other Host gets 421, which stops DNS-rebinding pages from talking to a relay
// on localhost. Unset means any Host is accepted, as before.
export function parseAllowedHosts(value) {
  if (Array.isArray(value)) value = value.join(',');
  if (typeof value !== 'string' || !value.trim()) return null;
  const hosts = value
    .split(',')
    .map((entry) => entry.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, ''))
    .filter(Boolean);
  return hosts.length ? hosts : null;
}

export const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '::1'];

function requestHostname(req) {
  const raw = String(req.headers.host ?? '').trim().toLowerCase();
  if (raw.startsWith('[')) return raw.slice(1, raw.indexOf(']') > 0 ? raw.indexOf(']') : undefined);
  // "localhost." is the same name as "localhost" (a fully qualified name ends in a dot).
  return raw.replace(/:\d*$/, '').replace(/\.$/, '');
}

export function createServer({ dataFile, limits = {}, trustProxy, allowQueryKey, allowedHosts, alerts = {} } = {}) {
  const config = { ...DEFAULT_LIMITS, ...limits };
  const store = createStore({ dataFile, limits: config });
  const alerter = createAlerter({ store, ...alerts });
  store.onEvent(alerter.handle);
  const sessions = new Map();
  // A deleted or expired room ends the agent connections that point at it, instead of leaving
  // them open until they go idle.
  const closeSessions = (matches) => {
    for (const [sessionId, entry] of sessions) {
      if (!matches(entry.bridge)) continue;
      sessions.delete(sessionId);
      Promise.resolve(entry.server.close()).catch(() => {});
    }
  };
  store.onRoomDeleted((code) => {
    closeSessions(
      (bridge) => String(bridge.roomCode ?? bridge.autoRoom ?? '').trim().toUpperCase() === code,
    );
  });
  // A removed or denied member loses its agent connection at once, while the rest of the room stays.
  store.onMemberRemoved((code, memberId) => {
    closeSessions(
      (bridge) =>
        bridge.memberId === memberId &&
        String(bridge.roomCode ?? bridge.autoRoom ?? '').trim().toUpperCase() === code,
    );
  });
  const rate = new Map();
  const context = {
    server: null,
    sessions,
    opening: [],
    hookLog: { at: 0, suppressed: 0 },
    limits: config,
    trustProxy: resolveTrustProxy(trustProxy),
    allowQueryKey: resolveAllowQueryKey(allowQueryKey),
    allowedHosts: parseAllowedHosts(allowedHosts ?? process.env.PARLEY_ALLOWED_HOSTS),
    queryKeyWarned: false,
    rate,
    lastRateSweep: 0,
    rateOverflow: new Map(),
    lastOverflowSweep: 0,
    internalSecret: crypto.randomBytes(24).toString('hex'),
    alerter,
  };
  const expired = store.sweepInactive();
  if (expired) console.error(`parley: removed ${expired} inactive room(s)`);

  const server = http.createServer((req, res) => {
    setSecurityHeaders(res);
    handle(req, res, store, context).catch((error) => fail(res, error));
  });
  context.server = server;
  server.store = store;
  server.rate = rate;
  server.rateOverflow = context.rateOverflow;
  server.sessions = sessions;
  server.limits = config;

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [sessionId, entry] of sessions) {
      // Only a session attached to an admitted member keeps the long idle window.
      const trusted = entry.bridge.token && !entry.bridge.pending;
      const idleMs = trusted ? config.mcpIdleMs : config.mcpAnonIdleMs;
      if (entry.lastUsed >= now - idleMs) continue;
      sessions.delete(sessionId);
      Promise.resolve(entry.server.close()).catch(() => {});
    }
    for (const table of [rate, context.rateOverflow]) {
      for (const [key, entry] of table) {
        if (entry.resetAt <= now) table.delete(key);
      }
    }
    store.releaseAbandonedClaims(now);
  }, MCP_SWEEP_MS);
  sweep.unref?.();

  const daily = setInterval(() => store.sweepInactive(), DAY_MS);
  daily.unref?.();

  server.on('close', () => {
    clearInterval(sweep);
    clearInterval(daily);
    for (const entry of sessions.values()) {
      Promise.resolve(entry.server.close()).catch(() => {});
    }
    sessions.clear();
    store.close();
  });
  return server;
}

export function startServer({ port, dataFile, host, allowedHosts } = {}) {
  const server = createServer({ dataFile, allowedHosts });
  const configured = port === undefined || port === null || port === ''
    ? process.env.PORT
    : port;
  const listenPort = configured === undefined || configured === ''
    ? 7777
    : Number(configured);
  // Behind a tunnel, bind to 127.0.0.1 so the relay is only reachable through it.
  const listenHost = host || process.env.PARLEY_HOST || '0.0.0.0';

  server.on('error', (error) => {
    console.error(`Parley relay failed: ${error.message}`);
    process.exitCode = 1;
  });
  server.listen(listenPort, listenHost, () => {
    const address = server.address();
    const actualPort = address && typeof address === 'object' ? address.port : listenPort;
    const boundHost = address && typeof address === 'object' ? address.address : listenHost;
    console.log(`Parley relay on http://localhost:${actualPort} (listening on ${boundHost})`);
  });
  return server;
}

async function handle(req, res, store, context) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    throw new ApiError(400, 'bad_request');
  }
  if (url.pathname === '/health') {
    if (req.method !== 'GET') throw new ApiError(404, 'not_found');
    sendJson(res, 200, { ok: true });
    return;
  }

  // The in-process MCP bridge always calls 127.0.0.1 and proves itself with the secret header.
  if (
    context.allowedHosts &&
    !context.allowedHosts.includes(requestHostname(req)) &&
    !isInternal(req, context.internalSecret)
  ) {
    throw new ApiError(421, 'unknown_host');
  }

  if (url.pathname === '/api/info') {
    if (req.method !== 'GET') throw new ApiError(404, 'not_found');
    // Public, unauthenticated facts the landing page needs: which version runs, and whether
    // this relay forgets rooms on restart (e.g. a free host with no disk).
    sendJson(res, 200, { version: PACKAGE_VERSION, ephemeral: isEphemeral(), alerts: context.alerter.enabled });
    return;
  }

  const parts = url.pathname.split('/').filter(Boolean);
  const isHook = parts[0] === 'api' && parts[1] === 'hook';
  if (url.searchParams.has('key') && (isHook || url.pathname === '/mcp')) {
    if (!context.allowQueryKey) {
      if (url.pathname === '/mcp') {
        req.resume();
        sendMcpError(res, 400, QUERY_KEY_REFUSED);
        return;
      }
      // Hooks never break the agent: answer empty, and tell the operator why.
      req.resume();
      logHookRejection(context, new Error('key sent in the URL; use an Authorization header'));
      res.writeHead(200);
      res.end();
      return;
    }
    if (!context.queryKeyWarned) {
      context.queryKeyWarned = true;
      console.error('parley: a client sent its key in the URL (?key=), which is deprecated; move it to an Authorization header');
    }
  }
  if (req.method === 'POST' && ((parts[0] === 'api' && !isHook) || url.pathname === '/mcp')) {
    requireJsonContentType(req);
  }
  if (parts[0] === 'api') {
    await handleApi(req, res, store, url, parts, context);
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

function waitSeconds(url) {
  const requested = Number(url.searchParams.get('wait') ?? '0');
  return Number.isFinite(requested) && requested > 0 ? Math.min(requested, 25) : 0;
}

async function handleApi(req, res, store, url, parts, context) {
  const [, resource, rawCode, sub, rawId, ...rest] = parts;
  if (resource === 'hook' && !rawCode) return handleHook(req, res, store, url, context);
  if (resource !== 'rooms' || rest.length) throw new ApiError(404, 'not_found');

  const bucket = rateBucket(req.method, rawCode, sub);
  if (bucket) enforceRate(req, res, context, bucket);

  if (!rawCode) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    enforceRate(req, res, context, 'createDay');
    return sendJson(res, 201, store.createRoom(await readJson(req)));
  }

  const code = rawCode;
  if (req.method === 'POST' && sub === 'join' && !rawId) {
    const joined = store.join(code, await readJson(req), { source: requestIp(req, context) });
    return sendJson(res, joined.pending ? 202 : 200, joined);
  }

  const token = bearerToken(req);

  if (!sub) {
    if (req.method === 'DELETE') return sendJson(res, 200, store.deleteRoom(code, token, await readJson(req)));
    if (req.method !== 'GET') throw new ApiError(404, 'not_found');
    return sendJson(res, 200, store.getRoom(code, token));
  }

  if (sub === 'audit' && !rawId) {
    if (req.method !== 'GET') throw new ApiError(404, 'not_found');
    return sendJson(res, 200, store.getAudit(code, token));
  }

  if (sub === 'alert' && !rawId) {
    if (req.method === 'GET') return sendJson(res, 200, store.getAlert(code, token));
    if (req.method === 'DELETE') return sendJson(res, 200, store.clearAlert(code, token));
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    if (!context.alerter.enabled) throw new ApiError(403, 'alerts_disabled');
    return sendJson(res, 200, store.setAlert(code, token, await readJson(req)));
  }

  if (sub === 'alert' && rawId === 'test') {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    const { room } = store.requireOwner(code, token);
    const result = await context.alerter.test(room);
    return sendJson(res, result.ok ? 200 : 502, result);
  }

  // Pending members poll this until an admin admits (or denies, which makes it 401) them.
  if (sub === 'me' && !rawId) {
    if (req.method !== 'GET') throw new ApiError(404, 'not_found');
    let result = store.me(code, token);
    const wait = waitSeconds(url);
    if (result.member.state === 'pending' && wait) {
      const controller = new AbortController();
      req.on('close', () => controller.abort());
      const deadline = Date.now() + wait * 1000;
      while (result.member.state === 'pending' && Date.now() < deadline && !controller.signal.aborted) {
        const woke = await store.waitForEvents(
          code,
          store.room(code).seq,
          deadline - Date.now(),
          controller.signal,
          result.member.id,
        );
        result = store.me(code, token);
        // An empty wake means this poll was aborted or displaced by a newer poll from the same
        // member. Re-waiting would displace that poll in turn: a synchronous microtask chain
        // that starves the event loop until the deadline. Answer instead.
        if (!woke.length) break;
      }
    }
    return sendJson(res, 200, result);
  }

  if (sub === 'events' && !rawId) {
    if (req.method !== 'GET') throw new ApiError(404, 'not_found');
    const { room, member } = store.auth(code, token);
    const since = Number.parseInt(url.searchParams.get('since') ?? '0', 10);
    const sinceSeq = Number.isFinite(since) ? since : 0;
    // Counts only: the unread notice after every tool call must not transfer the whole backlog.
    if (url.searchParams.get('unread') === '1') {
      return sendJson(res, 200, store.unread(code, token, sinceSeq));
    }
    const waitMs = waitSeconds(url) * 1000;
    const controller = new AbortController();
    req.on('close', () => controller.abort());
    const visible = () => store.visibleEvents(member, room.events.filter((event) => event.seq > sinceSeq));
    let events = visible();
    if (!events.length && waitMs > 0) {
      const deadline = Date.now() + waitMs;
      // Invisible events (stranger knocks, denials) advance room.seq but wake nobody: resume the
      // wait from the latest seq so the poll neither returns empty nor spins on its own wakeup.
      let waitSince = Math.max(sinceSeq, room.seq);
      while (!events.length && Date.now() < deadline && !controller.signal.aborted) {
        const woke = await store.waitForEvents(
          code,
          waitSince,
          deadline - Date.now(),
          controller.signal,
          member.id,
        );
        // A member removed (or denied) during the wait gets nothing from it.
        store.auth(code, token);
        events = visible();
        waitSince = room.seq;
        // An empty wake means this poll was aborted or displaced by a newer poll from the same
        // member. Re-waiting would displace that poll in turn and spin until the deadline.
        if (!woke.length) break;
      }
    }
    // A caller that hung up (a cancelled tool call) never sees these events: acking them would
    // skip them for good.
    if (url.searchParams.get('ack') === '1' && room.seq > sinceSeq && !controller.signal.aborted) {
      // Ack the room cursor, not just the last visible event, so invisible events are skipped too.
      store.markRead(room, member, room.seq);
    }
    const rawReadSeq = url.searchParams.get('readSeq');
    const readSeq = rawReadSeq === null || rawReadSeq.trim() === '' ? NaN : Number(rawReadSeq);
    if (Number.isFinite(readSeq)) {
      // The caller's own cursor: a shorter rendered window pulls it back, which only re-delivers.
      store.setReadSeq(room, member, readSeq);
    }
    return sendJson(res, 200, { events, lastSeq: room.seq });
  }

  if (sub === 'digest' && !rawId) {
    if (req.method !== 'GET') throw new ApiError(404, 'not_found');
    return sendJson(res, 200, store.digest(code, token, { since: url.searchParams.get('since') ?? undefined }));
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

  if (sub === 'settings' && !rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    const room = store.updateSettings(code, token, await readJson(req));
    return sendJson(res, 200, { room });
  }

  if (sub === 'lock' && !rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    return sendJson(res, 200, store.setLocked(code, token, await readJson(req)));
  }

  if (sub === 'invites' && !rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    return sendJson(res, 201, store.createInvite(code, token, await readJson(req)));
  }

  if (sub === 'invites' && rawId) {
    if (req.method !== 'DELETE') throw new ApiError(404, 'not_found');
    let decodedName;
    try {
      decodedName = decodeURIComponent(rawId);
    } catch {
      throw new ApiError(400, 'bad_path');
    }
    return sendJson(res, 200, store.revokeInvite(code, token, decodedName));
  }

  if (sub === 'files' && !rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    return sendJson(res, 200, store.setFiles(code, token, await readJson(req)));
  }

  if (sub === 'decisions' && !rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    return sendJson(res, 201, { decision: store.createDecision(code, token, await readJson(req)) });
  }

  if (sub === 'decisions' && rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    return sendJson(res, 200, { decision: store.resolveDecision(code, token, Number(rawId), await readJson(req)) });
  }

  if (sub === 'members' && rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    return sendJson(res, 200, store.decide(code, token, rawId, await readJson(req)));
  }

  if (sub === 'plan' && !rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    const tasks = store.createPlan(code, token, await readJson(req));
    const conflicts = tasks.flatMap((task) =>
      store.taskFileConflicts(code, task).map((conflict) => ({ task: task.id, ...conflict })),
    );
    return sendJson(res, 201, { tasks: tasks.map((task) => store.taskView(code, task)), conflicts });
  }

  if (sub === 'handoff' && !rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    return sendJson(res, 200, store.handoff(code, token, await readJson(req)));
  }

  // Before /tasks/:id, which would read "next" as a task id.
  if (sub === 'tasks' && rawId === 'next') {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    return sendJson(res, 200, store.nextTask(code, token, await readJson(req)));
  }

  if (sub === 'tasks' && !rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    const task = store.createTask(code, token, await readJson(req));
    return sendJson(res, 201, { task: store.taskView(code, task), conflicts: store.taskFileConflicts(code, task) });
  }

  if (sub === 'tasks' && rawId) {
    if (req.method !== 'POST') throw new ApiError(404, 'not_found');
    const body = await readJson(req);
    const task = store.taskAction(code, token, Number(rawId), body);
    return sendJson(res, 200, {
      task: store.taskView(code, task),
      conflicts: store.taskFileConflicts(code, task),
      // Only when this call changed the claims: a file released on purpose is not worth a warning.
      unclaimedFiles: body.action === 'claim' || body.files !== undefined ? store.unclaimedTaskFiles(code, task) : [],
    });
  }

  throw new ApiError(404, 'not_found');
}

function rateBucket(method, rawCode, sub) {
  if (method === 'GET') return 'read';
  if (method === 'DELETE') return 'write';
  if (method !== 'POST') return null;
  if (!rawCode) return 'create';
  return sub === 'join' ? 'join' : 'write';
}

function unmapIp(address) {
  const ip = String(address ?? '').trim().toLowerCase().split('%')[0];
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  return mapped ? mapped[1] : ip;
}

function isPrivateIp(address) {
  const ip = unmapIp(address);
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map((part) => Number(part));
    if (a === 127 || a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::1') return true;
    if (/^f[cd][0-9a-f]/.test(ip)) return true; // fc00::/7
    if (/^fe[89ab]/.test(ip)) return true; // fe80::/10
    return false;
  }
  return false;
}

function isLoopback(ip) {
  return ip === '127.0.0.1' || ip === '::1';
}

// IPv6 clients are limited per /64: one subscriber holds billions of addresses.
function groupIp(ip) {
  if (!net.isIPv6(ip)) return ip;
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail === undefined ? [] : tail ? tail.split(':') : [];
  const groups =
    tail === undefined
      ? left
      : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((group) => Number.parseInt(group || '0', 16).toString(16)).join(':')}::/64`;
}

// CF-Connecting-IP / True-Client-IP / X-Forwarded-For are client-controlled unless set by a
// trusted proxy, so they count only when trustProxy is set AND the peer is loopback or private
// (cloudflared, Render). Only the rightmost X-Forwarded-For entry is read: the proxy appended it,
// and anything further left is client-controlled. CF headers are honoured only when trustProxy is
// 'cloudflare' or the peer is the loopback cloudflared tunnel.
export function clientIp(req, trustProxy) {
  const peer = unmapIp(req.socket.remoteAddress);
  if (!trustProxy || !isPrivateIp(peer)) return groupIp(peer);

  if (trustProxy === 'cloudflare' || isLoopback(peer)) {
    const cf = req.headers['cf-connecting-ip'];
    if (typeof cf === 'string') {
      const ip = unmapIp(cf.trim());
      if (net.isIP(ip)) return groupIp(ip);
    }
    const trueClient = req.headers['true-client-ip'];
    if (typeof trueClient === 'string') {
      const ip = unmapIp(trueClient.trim());
      if (net.isIP(ip)) return groupIp(ip);
    }
  }

  const forwarded = req.headers['x-forwarded-for'];
  const chain = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const rightmost = chain[chain.length - 1];
  if (rightmost) {
    const ip = unmapIp(rightmost);
    if (net.isIP(ip)) return groupIp(ip);
  }
  return groupIp(peer);
}

function isInternal(req, secret) {
  const supplied = req.headers[INTERNAL_HEADER];
  if (typeof supplied !== 'string') return false;
  const left = Buffer.from(supplied);
  const right = Buffer.from(secret);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// The in-process MCP bridge reports the real client behind each tool call (secret-authenticated),
// so bridged create/join/write traffic is limited like any other request from that address.
function requestIp(req, { trustProxy, internalSecret }) {
  if (isInternal(req, internalSecret)) {
    const reported = req.headers[CLIENT_IP_HEADER];
    return typeof reported === 'string' && reported ? reported : 'internal';
  }
  return clientIp(req, trustProxy);
}

const RATE_OVERFLOW = 'overflow';
const RATE_OVERFLOW_FACTOR = 20;
// Room creation is tighter per network: 20x would let one /24 or /48 make 200 rooms an hour.
const RATE_OVERFLOW_CREATE_FACTOR = 4;
const RATE_CREATE_BUCKETS = new Set(['create', 'createDay']);

// The network an address belongs to: /24 for IPv4, /48 for IPv6. When the limiter is full, new
// clients are counted per network instead of all together, so one flood cannot use up the
// allowance of every newcomer.
export function rateNetwork(ip) {
  let address = String(ip ?? '');
  // Clients already grouped by clientIp() arrive as a /64 CIDR (sometimes with a zone suffix,
  // which can sit before or after the prefix length once parsed).
  address = address.replace(/%[^/]*$/, '').replace(/\/\d+$/, '').replace(/%[^/]*$/, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) address = mapped[1];
  const type = net.isIP(address);
  if (type === 4) return `${address.split('.').slice(0, 3).join('.')}.0/24`;
  if (type === 6) {
    const [head, tail = ''] = address.toLowerCase().split('::');
    const left = head ? head.split(':') : [];
    const right = address.includes('::') && tail ? tail.split(':') : [];
    const missing = address.includes('::') ? 8 - left.length - right.length : 0;
    const groups = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
    return `${groups.slice(0, 3).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}::/48`;
  }
  return address || 'unknown';
}

function overflowEntry(context, bucket, ip, nowMs) {
  const { rateOverflow, limits } = context;
  const networkKey = `${bucket}:${rateNetwork(ip)}`;
  const existing = rateOverflow.get(networkKey);
  if (existing) return { key: networkKey, entry: existing };
  // Swept at most once per 10 s, like the main table, so a flood stays cheap.
  if (rateOverflow.size >= limits.maxRateOverflowEntries && nowMs - context.lastOverflowSweep >= 10_000) {
    context.lastOverflowSweep = nowMs;
    for (const [candidate, candidateEntry] of rateOverflow) {
      if (candidateEntry.resetAt <= nowMs) rateOverflow.delete(candidate);
    }
  }
  // Too many networks at once as well: the rest share one counter, as before.
  const key = rateOverflow.size >= limits.maxRateOverflowEntries ? `${bucket}:${RATE_OVERFLOW}` : networkKey;
  return { key, entry: rateOverflow.get(key) };
}

function enforceRate(req, res, context, bucket) {
  const { limits, rate } = context;
  const ip = requestIp(req, context);

  const spec = RATE_WINDOWS[bucket];
  const nowMs = Date.now();
  let key = `${bucket}:${ip}`;
  let limit = limits[spec.limit];
  let entry = rate.get(key);
  let table = rate;
  if (!entry && rate.size >= limits.maxRateEntries) {
    // Sweep expired entries at most once per 10 s so a full map under flood stays O(1).
    if (nowMs - context.lastRateSweep >= 10_000) {
      context.lastRateSweep = nowMs;
      for (const [candidate, candidateEntry] of rate) {
        if (candidateEntry.resetAt <= nowMs) rate.delete(candidate);
      }
    }
    if (rate.size >= limits.maxRateEntries) {
      // Still full: live counters are never evicted, or a flood of addresses would reset a
      // client's own count. New addresses are counted per network, in a separate smaller table,
      // with a larger limit, since one network may hold many people.
      table = context.rateOverflow;
      ({ key, entry } = overflowEntry(context, bucket, ip, nowMs));
      const shared = key === `${bucket}:${RATE_OVERFLOW}`;
      const factor =
        !shared && RATE_CREATE_BUCKETS.has(bucket) ? RATE_OVERFLOW_CREATE_FACTOR : RATE_OVERFLOW_FACTOR;
      limit *= factor;
    }
  }
  if (!entry || entry.resetAt <= nowMs) {
    entry = { count: 0, resetAt: nowMs + spec.windowMs };
    table.set(key, entry);
  }
  entry.count += 1;

  if (entry.count <= limit) return;
  const retryAfter = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
  res.setHeader('Retry-After', String(retryAfter));
  throw new ApiError(429, 'rate_limited', { retryAfter });
}

// Hooks must never break the agent: every failure is an empty 200 (logged without the key, and
// at most once a minute so a flood of bad hooks cannot fill the log).
// Both Claude Code and Codex inject `hookSpecificOutput.additionalContext` into the model context.
function logHookRejection(context, error) {
  const log = context.hookLog;
  const nowMs = Date.now();
  if (nowMs - log.at < HOOK_LOG_INTERVAL_MS) {
    log.suppressed += 1;
    return;
  }
  const more = log.suppressed ? ` (+${log.suppressed} more since the last report)` : '';
  console.error(
    `parley: hook rejected (${error instanceof ApiError ? error.code : error?.message})${more}`,
  );
  log.at = nowMs;
  log.suppressed = 0;
}

const HOOK_KIND_LABELS = {
  join: ['member join', 'member joins'],
  knock: ['join request waiting for admission', 'join requests waiting for admission'],
  message: ['message', 'messages'],
  task: ['task update', 'task updates'],
  decision: ['decision update', 'decision updates'],
  files: ['file claim change', 'file claim changes'],
};

// Metadata only: what changed and who changed it. Names are member-chosen, so they stay inside
// the untrusted markers; message text is never included.
function hookNotice(events, members, selfId, code) {
  const counts = new Map();
  let toYou = 0;
  const senders = new Map();
  const byId = new Map(members.map((member) => [member.id, member]));
  for (const event of events) {
    const kind = HOOK_KIND_LABELS[event.type] ? event.type : 'other';
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    if (event.type === 'message' && event.to === selfId) toYou += 1;
    const member = byId.get(event.from);
    if (member && !senders.has(member.id)) {
      senders.set(member.id, `${member.name}${member.kind === 'human' ? ' (human)' : ''}`);
    }
  }
  const parts = [];
  for (const [kind, count] of counts) {
    const [one, many] = HOOK_KIND_LABELS[kind] ?? ['other update', 'other updates'];
    parts.push(`${count} ${count === 1 ? one : many}`);
  }
  const lines = [
    `Parley room ${code}: ${events.length} new (${parts.join(', ')})${toYou ? `, ${toYou} addressed to you` : ''}.`,
  ];
  if (senders.size) {
    const names = [...senders.values()].slice(0, HOOK_MAX_LINES).join(', ');
    lines.push(`From:\n${wrapUntrusted(names)}`);
  }
  lines.push('Call parley_read when convenient to see them.');
  return lines.join('\n');
}

function handleHook(req, res, store, url, context) {
  if (req.method !== 'GET' && req.method !== 'POST') throw new ApiError(404, 'not_found');
  req.resume();
  const query = url.searchParams;
  const rawEvent = query.get('event') ?? '';
  const eventName = /^[A-Za-z]{1,40}$/.test(rawEvent) ? rawEvent : 'UserPromptSubmit';
  const format = query.get('format') ?? '';
  // Default 'notify': counts and senders only, so room text never rides into every turn.
  // 'full' (opt-in) injects the message text itself, wrapped as untrusted content.
  const mode = query.get('mode') === 'full' ? 'full' : 'notify';

  let text = '';
  try {
    enforceRate(req, res, context, 'read');
    const { events, members, selfId, code } = store.hookPoll(
      query.get('room'),
      bearerToken(req) ?? query.get('key'),
    );
    if (events.length && mode !== 'full') {
      text = hookNotice(events, members, selfId, code);
    } else if (events.length) {
      const lines = events.slice(0, HOOK_MAX_LINES).map((event) => {
        const line = formatEvent(event, members, selfId);
        return line.length > HOOK_MAX_LINE ? `${line.slice(0, HOOK_MAX_LINE - 1)}…` : line;
      });
      const more = events.length - lines.length;
      if (more > 0) lines.push(`… and ${more} more`);
      text = [
        `Parley room ${code}: ${events.length} new from the room:`,
        wrapUntrusted(lines.join('\n')),
        'Call parley_read for the full log.',
      ].join('\n');
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) res.removeHeader('Retry-After');
    else logHookRejection(context, error);
  }

  if (!text) {
    res.writeHead(200);
    res.end();
    return;
  }
  if (format === 'text') {
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
    });
    res.end(text);
    return;
  }
  if (format === 'cline') {
    sendJson(res, 200, { cancel: false, contextModification: text, errorMessage: '' });
    return;
  }
  sendJson(res, 200, { hookSpecificOutput: { hookEventName: eventName, additionalContext: text } });
}

// Sessions are never refused at the global cap: the least-recently-used one is evicted instead,
// so a flood of anonymous initializes cannot disconnect every agent or block new ones.
// Sessions not attached to an admitted member go first, so a flood of fresh anonymous
// sessions evicts its own kind instead of admitted agents (a keyless agent cannot rejoin).
function evictLruMcpSession(sessions) {
  let oldestId = null;
  let oldestRank = Infinity;
  for (const [sessionId, entry] of sessions) {
    const trusted = entry.bridge.token && !entry.bridge.pending;
    const rank = (trusted ? 1e15 : 0) + entry.lastUsed;
    if (rank < oldestRank) {
      oldestRank = rank;
      oldestId = sessionId;
    }
  }
  if (oldestId == null) return false;
  const entry = sessions.get(oldestId);
  sessions.delete(oldestId);
  Promise.resolve(entry.server.close()).catch(() => {});
  return true;
}

function refuseMcpSession(res, { sessions, opening, limits }, ip) {
  let mine = opening.filter((candidate) => candidate === ip).length;
  for (const entry of sessions.values()) if (entry.ip === ip) mine += 1;
  if (mine >= limits.maxMcpSessionsPerIp) {
    sendMcpError(res, 429, 'Too many MCP sessions from this address.');
    return true;
  }
  if (sessions.size + opening.length >= limits.maxMcpSessions && !evictLruMcpSession(sessions)) {
    sendMcpError(res, 503, 'Parley has too many MCP sessions open right now. Try again later.');
    return true;
  }
  return false;
}

async function handleMcp(req, res, context, url) {
  const { sessions } = context;
  const rawSessionId = req.headers['mcp-session-id'];
  const sessionId = Array.isArray(rawSessionId) ? rawSessionId[0] : rawSessionId;

  if (req.method === 'POST') {
    enforceRate(req, res, context, 'write');
    const body = await readJson(req, { allowArray: true });
    // JSON-RPC batches would let one request fan out into many tool calls past the rate limiter.
    if (Array.isArray(body)) {
      sendMcpError(res, 400, 'Bad Request: JSON-RPC batch requests are not supported');
      return;
    }

    if (!sessionId) {
      if (!isInitialize(body)) {
        if (mcpKey(req, url)) return handleStatelessMcp(req, res, context, url, body);
        sendMcpError(res, 400, 'Bad Request: Mcp-Session-Id header is required');
        return;
      }
      const ip = requestIp(req, context);
      if (refuseMcpSession(res, context, ip)) return;
      context.opening.push(ip);
      try {
        await openMcpSession(req, res, context, url, body, ip);
      } finally {
        context.opening.splice(context.opening.indexOf(ip), 1);
      }
      return;
    }

    const entry = boundSession(sessions, sessionId, req, url);
    if (!entry) {
      // The session died with a relay restart or was evicted: a keyed agent keeps working
      // without reconnecting by hand, served one request at a time as the same member.
      if (mcpKey(req, url)) return handleStatelessMcp(req, res, context, url, body);
      sendMcpError(res, 404, 'Session not found');
      return;
    }
    entry.lastUsed = Date.now();
    await entry.transport.handleRequest(req, res, body);
    return;
  }

  if (req.method === 'GET' || req.method === 'DELETE') {
    enforceRate(req, res, context, req.method === 'GET' ? 'read' : 'write');
    if (!sessionId) {
      sendMcpError(res, 400, 'Bad Request: Mcp-Session-Id header is required');
      return;
    }
    const entry = boundSession(sessions, sessionId, req, url);
    if (!entry) {
      // No standalone event stream for a recovered session; tool calls still work over POST.
      if (req.method === 'GET' && mcpKey(req, url)) {
        res.setHeader('Allow', 'POST');
        sendMcpError(res, 405, 'Method Not Allowed');
        return;
      }
      sendMcpError(res, 404, 'Session not found');
      return;
    }
    entry.lastUsed = Date.now();
    await entry.transport.handleRequest(req, res);
    return;
  }

  throw new ApiError(404, 'not_found');
}

// A session id is only honoured with the key that opened the session: a keyless request can only
// use a session that was opened keyless, and anything else is an unknown session (a keyed request
// is then served statelessly as its own member).
function boundSession(sessions, sessionId, req, url) {
  const entry = sessions.get(sessionId);
  if (!entry) return undefined;
  const key = mcpKey(req, url);
  if (!key) return entry.bridge.key ? undefined : entry;
  const left = crypto.createHash('sha256').update(key).digest();
  const right = crypto.createHash('sha256').update(entry.bridge.key || '').digest();
  return crypto.timingSafeEqual(left, right) ? entry : undefined;
}

function isInitialize(body) {
  return body?.method === 'initialize';
}

const mcpKey = (req, url) => bearerToken(req) ?? url.searchParams.get('key') ?? '';

function buildMcpServer(req, { server, internalSecret }, url, ip) {
  const bridge = createBridge({
    url: 'http://127.0.0.1',
    fetchImpl: loopbackFetch(server, internalSecret, () => ip),
    sessionFile: null,
    room: url.searchParams.get('room') ?? '',
    name: url.searchParams.get('name') ?? '',
    client: url.searchParams.get('client') ?? 'agent',
    key: mcpKey(req, url),
  });
  return { bridge, mcpServer: createMcpServer(bridge) };
}

async function openMcpSession(req, res, context, url, body, ip) {
  const { sessions } = context;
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

  const { bridge, mcpServer } = buildMcpServer(req, context, url, ip);
  entry = { transport, server: mcpServer, bridge, lastUsed: Date.now(), ip };

  try {
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (error) {
    sessions.delete(transport.sessionId);
    await mcpServer.close().catch(() => {});
    throw error;
  }
}

// Stateless one-shot: fresh transport and bridge per request; the bridge reattaches with the key.
async function handleStatelessMcp(req, res, context, url, body) {
  const ip = requestIp(req, context);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const { mcpServer } = buildMcpServer(req, context, url, ip);
  res.on('close', () => {
    Promise.resolve(mcpServer.close()).catch(() => {});
  });
  await mcpServer.connect(transport);
  await transport.handleRequest(req, res, body);
}

// Resolve the port at request time: createServer returns before listen().
// The secret header exempts nothing: it only lets the limiter attribute the call to the real client IP.
function loopbackHost(address) {
  const host = String(address.address ?? '');
  if (!host || host === '0.0.0.0') return '127.0.0.1';
  if (host === '::') return '[::1]';
  return net.isIPv6(host) ? `[${host}]` : host;
}

function loopbackFetch(server, secret, clientIpOf) {
  return (input, init = {}) => {
    const address = server.address();
    if (!address || typeof address !== 'object') {
      return Promise.reject(new Error('Parley relay is not listening.'));
    }
    // Talk to the address the relay actually listens on: a relay bound to one interface
    // (PARLEY_HOST=192.168.1.5 or ::1) does not answer on 127.0.0.1.
    const target = String(input).replace(/^http:\/\/127\.0\.0\.1/, `http://${loopbackHost(address)}:${address.port}`);
    return fetch(target, {
      ...init,
      headers: { ...init.headers, [INTERNAL_HEADER]: secret, [CLIENT_IP_HEADER]: clientIpOf() },
    });
  };
}

function sendMcpError(res, status, message) {
  sendJson(res, status, {
    jsonrpc: '2.0',
    error: { code: status === 404 ? -32001 : -32000, message },
    id: null,
  });
}

async function readJson(req, { allowArray = false } = {}) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;

  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BODY) tooLarge = true;
  if (!tooLarge && !req.readableEnded) {
    // Stop reading at the limit: draining a huge upload would keep the server busy for nothing.
    // The stream is paused, not destroyed, so the 413 still reaches the client before the
    // connection closes (fail() sends Connection: close).
    tooLarge = await new Promise((resolve, reject) => {
      const onData = (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          cleanup();
          req.pause();
          chunks.length = 0;
          resolve(true);
          return;
        }
        chunks.push(chunk);
      };
      const onEnd = () => {
        cleanup();
        resolve(false);
      };
      const onError = (error) => {
        cleanup();
        reject(error);
      };
      const cleanup = () => {
        req.off('data', onData);
        req.off('end', onEnd);
        req.off('error', onError);
      };
      req.on('data', onData);
      req.on('end', onEnd);
      req.on('error', onError);
    });
  }

  if (tooLarge) throw new ApiError(413, 'payload_too_large');
  if (size === 0) return {};

  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ApiError(400, 'invalid_json');
  }
  if (!data || typeof data !== 'object' || (Array.isArray(data) && !allowArray)) {
    throw new ApiError(400, 'invalid_json');
  }
  return data;
}

// A cross-site form or fetch cannot send application/json without a CORS preflight, which we never grant.
function requireJsonContentType(req) {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new ApiError(415, 'unsupported_media_type');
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

  const type = path.extname(file).toLowerCase();
  const etag = '"' + crypto.createHash('sha256').update(content).digest('hex').slice(0, 16) + '"';
  if (isNotModified(req.headers['if-none-match'], etag)) {
    const headers = { 'Cache-Control': 'no-cache', ETag: etag };
    if (type === '.html') headers['Content-Security-Policy'] = CSP;
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const headers = {
    'Content-Type': CONTENT_TYPES[type] || 'application/octet-stream',
    'Content-Length': content.length,
    'Cache-Control': 'no-cache',
    ETag: etag,
  };
  if (type === '.html') headers['Content-Security-Policy'] = CSP;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : content);
}

// If-None-Match lists weak or strong validators; our ETags are strong and unchanged by W/.
function isNotModified(header, etag) {
  if (typeof header !== 'string') return false;
  return header.split(',').some((candidate) => {
    const value = candidate.trim().replace(/^W\//, '');
    return value === '*' || value === etag;
  });
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
}

function sendJson(res, status, data) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function fail(res, error) {
  if (res.writableEnded || res.destroyed) return;
  if (error instanceof ApiError) {
    // The rest of an oversized body is never read: close the connection once the answer is sent.
    if (error.status === 413) res.setHeader('Connection', 'close');
    sendJson(res, error.status, { error: error.code, ...error.extra });
    return;
  }
  console.error('parley: request failed', error);
  sendJson(res, 500, { error: 'internal_error' });
}
