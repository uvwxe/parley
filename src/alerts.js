// Room alerts: when something in a room needs a person (a decision card, someone knocking, a
// message to a human), the relay posts a short notice to a chat or phone service the owner set
// up: Discord, Slack, ntfy or any HTTPS endpoint that takes JSON.
//
// The relay makes this request on the owner's behalf, so it must never be usable to reach
// machines that only the relay can see (cloud metadata, the LAN, localhost). Every delivery:
// - goes only to https on port 443, with no user name or password in the URL;
// - resolves the host name and refuses if any address is private, loopback, link-local,
//   multicast, CGNAT, documentation or otherwise not public;
// - connects to the exact address that was checked (no second DNS lookup to rebind);
// - follows no redirects, waits at most 5 s and ignores the response body;
// - carries only a short, plain-text summary; message text is cut and mentions are disabled.
import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import { mentionsName } from './names.js';

export const ALERT_EVENTS = ['decision', 'knock', 'mention'];
export const ALERT_FORMATS = ['discord', 'slack', 'ntfy', 'json'];
const URL_MAX = 500;
const TIMEOUT_MS = 5000;
// The whole delivery (DNS, connect, TLS, response) must finish within this, however slowly a
// server trickles bytes: the socket timeout alone only fires on silence.
const DEADLINE_MS = 8000;
const PREVIEW = 180;
// Per room: at most BURST alerts at once, refilled at one every REFILL_MS.
const BURST = 6;
const REFILL_MS = 60 * 1000;
const MAX_IN_FLIGHT = 8;

export class AlertError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

// Two lists: Node matches an IPv6 ::ffff:0:0/96 rule against every IPv4 address, so mixing
// families in one list would block the whole IPv4 internet.
const blocked4 = new net.BlockList();
const blocked6 = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]) {
  blocked4.addSubnet(address, prefix, 'ipv4');
}
for (const [address, prefix] of [
  ['::', 96], // unspecified, loopback and the old IPv4-compatible form (::127.0.0.1)
  ['::1', 128],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
]) {
  blocked6.addSubnet(address, prefix, 'ipv6');
}

// True only for an address on the public internet.
export function isPublicAddress(address) {
  const ip = String(address ?? '').trim().toLowerCase().split('%')[0];
  const type = net.isIP(ip);
  if (type === 4) return !blocked4.check(ip, 'ipv4');
  if (type === 6) return !blocked6.check(ip, 'ipv6');
  return false;
}

// Checks the shape of an alert URL without any network access.
export function validateAlertUrl(raw) {
  if (typeof raw !== 'string') throw new AlertError('invalid_alert_url');
  const value = raw.trim();
  if (!value || value.length > URL_MAX) throw new AlertError('invalid_alert_url');
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new AlertError('invalid_alert_url');
  }
  if (url.protocol !== 'https:') throw new AlertError('alert_url_not_https');
  if (url.username || url.password) throw new AlertError('alert_url_has_credentials');
  if (url.port && url.port !== '443') throw new AlertError('alert_url_bad_port');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new AlertError('invalid_alert_url');
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new AlertError('alert_url_private');
  } else if (!host.includes('.') || /\.(local|localhost|internal|lan|home|corp|intranet)$/i.test(host) || /^localhost$/i.test(host)) {
    throw new AlertError('alert_url_private');
  }
  url.hash = '';
  return url.toString();
}

export function detectFormat(urlString) {
  const host = new URL(urlString).hostname.toLowerCase();
  if (host === 'discord.com' || host === 'discordapp.com' || host.endsWith('.discord.com')) return 'discord';
  if (host === 'hooks.slack.com') return 'slack';
  if (host === 'ntfy.sh' || host.startsWith('ntfy.')) return 'ntfy';
  return 'json';
}

// Shown to admins instead of the URL: webhook URLs carry their secret in the path.
export function maskAlertUrl(urlString) {
  try {
    const url = new URL(urlString);
    const first = url.pathname.split('/').filter(Boolean)[0];
    return `${url.protocol}//${url.host}/${first ? `${first}/` : ''}…`;
  } catch {
    return '…';
  }
}

// Plain single-line text: no control or format characters, no markup that a chat app would
// turn into a ping or a link preview.
function plain(value, max = PREVIEW) {
  const text = String(value ?? '')
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Decide whether an event deserves an alert and describe it. Returns null for everything else.
export function describeEvent(room, event, enabled = ALERT_EVENTS) {
  const nameOf = (id) => plain(room.members.find((member) => member.id === id)?.name ?? 'someone', 60);
  const roomName = plain(room.name, 80);
  if (event.type === 'decision' && event.action === 'opened' && enabled.includes('decision')) {
    return {
      kind: 'decision',
      title: `Decision needed in ${roomName}`,
      text: `${nameOf(event.from)} asks: ${plain(event.decision?.question)} (${(event.decision?.options ?? []).map((o) => plain(o, 40)).join(' / ')})`,
    };
  }
  if (event.type === 'knock' && enabled.includes('knock')) {
    return {
      kind: 'knock',
      title: `Someone wants to join ${roomName}`,
      text: `${plain(event.member?.name, 60)} is waiting for an admin to let them in.`,
    };
  }
  if (event.type === 'message' && enabled.includes('mention')) {
    const sender = room.members.find((member) => member.id === event.from);
    const humans = room.members.filter(
      (member) => member.kind === 'human' && member.state === 'admitted' && member.id !== event.from,
    );
    const text = String(event.text ?? '');
    const target = humans.find((member) => event.to === member.id || mentionsName(text, member.name));
    if (!target || !sender || sender.kind === 'human') return null;
    return {
      kind: 'mention',
      title: `${plain(sender.name, 60)} needs ${plain(target.name, 60)} in ${roomName}`,
      text: plain(text),
    };
  }
  return null;
}

function escapeSlack(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Discord renders Markdown; a backslash before each special character keeps agent text from
// becoming masked links or formatting. Pings are switched off with allowed_mentions.
// "#" and "-" would start a heading or list at the start of a line, "<" a channel, role or
// timestamp tag, ":" a custom emoji, and "@" is escaped as well so nothing even looks like a ping.
function escapeMarkdown(text) {
  return text.replace(/([\\`*_~|>[\]()<#:@-])/g, '\\$1');
}

export function buildRequest(format, notice, { roomCode, link } = {}) {
  const suffix = link ? ` ${link}` : '';
  if (format === 'discord') {
    return {
      contentType: 'application/json',
      body: JSON.stringify({
        username: 'Parley',
        content: `**${escapeMarkdown(notice.title)}**\n${escapeMarkdown(notice.text)}${suffix}`,
        allowed_mentions: { parse: [] },
        // No link previews: a link an agent wrote must not pull a page into the channel.
        flags: 4,
      }),
    };
  }
  if (format === 'slack') {
    return {
      contentType: 'application/json',
      body: JSON.stringify({
        text: `*${escapeSlack(notice.title)}*\n${escapeSlack(notice.text)}${suffix}`,
        unfurl_links: false,
        unfurl_media: false,
      }),
    };
  }
  if (format === 'ntfy') {
    return {
      contentType: 'text/plain; charset=utf-8',
      body: `${notice.title}\n${notice.text}${suffix}`,
      headers: { 'X-Tags': 'speech_balloon' },
    };
  }
  return {
    contentType: 'application/json',
    body: JSON.stringify({
      source: 'parley',
      event: notice.kind,
      room: roomCode,
      title: notice.title,
      text: notice.text,
      ...(link ? { link } : {}),
    }),
  };
}

// Resolve a host name and return one address, only if every address it resolves to is public.
export async function resolvePublic(hostname, lookup = dns.lookup) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new AlertError('alert_url_private');
    return { address: host, family: net.isIP(host) };
  }
  let addresses;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new AlertError('alert_host_not_found');
  }
  if (!Array.isArray(addresses) || !addresses.length) throw new AlertError('alert_host_not_found');
  if (addresses.some((entry) => !isPublicAddress(entry.address))) throw new AlertError('alert_url_private');
  return { address: addresses[0].address, family: addresses[0].family };
}

// One HTTPS POST to a checked, pinned address. Resolves with the HTTP status.
// `port` and `ca` exist only so tests can stand in a local TLS server.
export function postPinned(urlString, pinned, request, { timeoutMs = TIMEOUT_MS, port = 443, ca, signal } = {}) {
  const url = new URL(urlString);
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: 'https:',
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port,
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        // The TLS certificate is still checked against the real host name.
        servername: net.isIP(url.hostname) ? undefined : url.hostname,
        lookup: (_host, options, callback) => {
          if (options?.all) callback(null, [{ address: pinned.address, family: pinned.family }]);
          else callback(null, pinned.address, pinned.family);
        },
        headers: {
          'content-type': request.contentType,
          'content-length': Buffer.byteLength(request.body),
          'user-agent': 'parley-relay',
          ...(request.headers ?? {}),
        },
        timeout: timeoutMs,
        agent: false,
        ...(ca ? { ca } : {}),
      },
      (res) => {
        // Only the status matters: drop the body rather than wait for it.
        resolve(res.statusCode ?? 0);
        res.destroy();
      },
    );
    req.on('timeout', () => req.destroy(new AlertError('alert_timeout')));
    if (signal) {
      if (signal.aborted) req.destroy(new AlertError('alert_timeout'));
      else signal.addEventListener('abort', () => req.destroy(new AlertError('alert_timeout')), { once: true });
    }
    req.on('error', (error) => reject(error instanceof AlertError ? error : new AlertError('alert_unreachable')));
    req.end(request.body);
  });
}

export async function deliver(urlString, request, { lookup, post = postPinned, deadlineMs = DEADLINE_MS } = {}) {
  const url = new URL(validateAlertUrl(urlString));
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new AlertError('alert_timeout'));
    }, deadlineMs);
  });
  const attempt = (async () => {
    const pinned = await resolvePublic(url.hostname, lookup);
    if (controller.signal.aborted) throw new AlertError('alert_timeout');
    return post(url.toString(), pinned, request, { signal: controller.signal });
  })();
  attempt.catch(() => {});
  try {
    const status = await Promise.race([attempt, deadline]);
    if (status < 200 || status >= 300) throw new AlertError(`alert_http_${status}`);
    return status;
  } finally {
    clearTimeout(timer);
  }
}

export function alertsEnabled(env = process.env) {
  return !/^(0|false|no|off)$/i.test(String(env.PARLEY_ALERTS ?? '').trim());
}

// Watches store events and sends alerts for rooms that set one up.
export function createAlerter({ store, enabled = alertsEnabled(), publicUrl = process.env.PARLEY_PUBLIC_URL, lookup, post, log = console.error } = {}) {
  const buckets = new Map();
  let inFlight = 0;
  const base = (() => {
    try {
      const url = new URL(String(publicUrl ?? ''));
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : '';
    } catch {
      return '';
    }
  })();

  // One budget per room and kind of alert, so a flood of knocks cannot use up the budget a
  // decision needs.
  function take(code, kind) {
    const nowMs = Date.now();
    const key = `${code}:${kind}`;
    const bucket = buckets.get(key) ?? { tokens: BURST, at: nowMs };
    bucket.tokens = Math.min(BURST, bucket.tokens + (nowMs - bucket.at) / REFILL_MS);
    bucket.at = nowMs;
    buckets.set(key, bucket);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  async function send(room, notice) {
    const alert = room.alert;
    const request = buildRequest(alert.format, notice, {
      roomCode: room.code,
      link: base ? `${base}/r/${room.code}` : '',
    });
    try {
      await deliver(alert.url, request, { lookup, post });
      store.recordAlertResult(room.code, alert, null);
      return { ok: true };
    } catch (error) {
      const code = error instanceof AlertError ? error.code : 'alert_failed';
      store.recordAlertResult(room.code, alert, code);
      return { ok: false, error: code };
    }
  }

  function handle(room, event) {
    if (!enabled || !room.alert) return;
    const notice = describeEvent(room, event, room.alert.events);
    if (!notice) return;
    if (inFlight >= MAX_IN_FLIGHT || !take(room.code, notice.kind)) return;
    inFlight += 1;
    send(room, notice)
      .catch((error) => log(`parley: alert failed: ${error?.message}`))
      .finally(() => {
        inFlight -= 1;
      });
  }

  // The owner's "Send a test alert" button. Uses the same checks and the same rate budget.
  async function test(room) {
    if (!enabled) return { ok: false, error: 'alerts_disabled' };
    if (!room.alert) return { ok: false, error: 'no_alert' };
    if (!take(room.code, 'test')) return { ok: false, error: 'alert_rate_limited' };
    return send(room, {
      kind: 'test',
      title: `Parley alerts are on for ${plain(room.name, 80)}`,
      text: 'This is a test. You will get a short note here when a decision needs you, someone knocks, or an agent mentions a person.',
    });
  }

  return { handle, test, enabled };
}
