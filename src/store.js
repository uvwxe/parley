import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { claimsHuman, mentionsName, nameKey } from './names.js';
import { ALERT_EVENTS, ALERT_FORMATS, AlertError, detectFormat, maskAlertUrl, validateAlertUrl } from './alerts.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_EVENTS = 2000;
const MAX_NOTE_CHARS = 20000;
const ONLINE_MS = 60_000;
const DEFAULT_MAX_ROOMS = 5000;
const DEFAULT_ROOM_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const LIMITS = {
  name: 40,
  client: 40,
  roomName: 80,
  status: 280,
  text: 8000,
  title: 200,
  description: 4000,
  note: 4000,
  members: 20,
  pending: 10,
  invites: 20,
  repo: 300,
  filePath: 200,
  filesPerMember: 20,
  question: 500,
  option: 80,
  context: 2000,
  branch: 120,
};

const PRIORITIES = new Set(['low', 'normal', 'high', 'urgent']);

// Resolved and cancelled decisions are both finished: they retire and trim like resolved ones.
const isResolvedDecision = (decision) =>
  decision.status === 'resolved' || decision.status === 'cancelled';

const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
const SAVE_DELAY_MS = 250;
const BACKUP_REFRESH_MS = 60 * 60 * 1000;
const LAST_SEEN_SAVE_MS = 60_000;
const MAX_BLOCKED_BY = 10;
const MAX_PLAN_TASKS = 25;
const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };

function defaultStaleMs() {
  const minutes = Number(process.env.PARLEY_STALE_MINUTES);
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : 15 * 60_000;
}
// Claims of a member silent this long go back to the room. 0 (or 'off') disables.
function defaultReleaseMs() {
  const raw = process.env.PARLEY_RELEASE_MINUTES;
  if (raw === undefined || raw === '') return 120 * 60_000;
  const minutes = Number(raw);
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : 0;
}
const MAX_WAITERS_PER_MEMBER = 4;
const REDACTED = '[redacted secret]';

const now = () => new Date().toISOString();

const byteLength = (value) => Buffer.byteLength(value, 'utf8');
// Byte length of the '{"rooms":[]}' shell; each extra room adds its JSON plus one comma.
const WRAPPER_BYTES = byteLength('{"rooms":[]}');

export class ApiError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function publicMember(member, stale = false) {
  return {
    id: member.id,
    name: member.name,
    kind: member.kind,
    client: member.client,
    role: member.role,
    state: member.state,
    verified: member.verified !== false,
    status: member.status,
    files: Array.isArray(member.files) ? [...member.files] : [],
    joinedAt: member.joinedAt,
    lastSeen: member.lastSeen,
    online: Date.now() - Date.parse(member.lastSeen) < ONLINE_MS,
    stale: Boolean(stale),
  };
}

export function publicInvite(invite) {
  return {
    name: invite.name,
    client: invite.client ?? '',
    expiresAt: invite.expiresAt,
    createdBy: invite.createdBy ?? null,
  };
}

const DIGEST_CAP = 20;

function eventsSince(room, since) {
  return room.events.filter((event) => event.seq > since);
}

// Token prefixes need a left boundary: `risk-assessment` ends in `sk-` and must stay readable.
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY( BLOCK)?-----|$)/g,
  /(?<![A-Za-z0-9_-])gh[pousr]_[A-Za-z0-9]{36,}/g,
  /(?<![A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{50,}/g,
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/g,
  /(?<![A-Za-z0-9_-])[sr]k_(?:live|test)_\w{16,}/g,
  /(?<![A-Za-z0-9_-])A[KS]IA[0-9A-Z]{16}/g,
  /(?<![A-Za-z0-9_-])xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}/g,
  // bot123456789:AA… keeps the id's left boundary at `t` in `bot`.
  /(?<!\d)\d{8,10}:[A-Za-z0-9_-]{35}/g,
  // The lookbehind keeps a run like `eyJeyJ…` from restarting the scan at every `eyJ` (quadratic).
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];
// The scheme is bounded and must not continue a longer word: an unbounded `[a-z0-9+.-]*`
// backtracks quadratically over long letter runs (~70 ms for 8 KB) on the shared event loop.
const URL_USERINFO = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,63}:\/\/)([^/\s@]+)@/gi;

// Applied before anything is stored or broadcast.
// Bidirectional override and isolate controls can make text display in a different order than
// it is stored ("Trojan Source"): a file name or command that reads as harmless can hide another.
// They are never needed in a chat line, so they are removed before anything is stored.
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

export function redact(value) {
  if (typeof value !== 'string') return value;
  value = value.replace(BIDI_CONTROLS, '');
  // Any scheme://user:pass@; a bare user (ssh://git@host) is only a credential over http(s).
  let out = value.replace(URL_USERINFO, (match, scheme, userinfo) =>
    userinfo.includes(':') || /^https?:\/\/$/i.test(scheme) ? `${scheme}${REDACTED}@` : match,
  );
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, REDACTED);
  return out;
}

// A client is a short tool label such as claude-code, codex or cursor, shown next to the
// member's name. It is folded to a plain slug ("Claude Code" becomes "Claude-Code") so it cannot
// carry punctuation that fakes a label, and the word "human" is refused: only the member's
// kind decides whether Parley calls someone a human.
function cleanClient(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ApiError(400, 'invalid_client');
  const raw = value.trim();
  if (raw.length > LIMITS.client) throw new ApiError(400, 'client_too_long');
  const client = raw
    .normalize('NFKC')
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._+-]/g, '')
    .replace(/^[^A-Za-z0-9]+/, '');
  if (claimsHuman(client)) throw new ApiError(400, 'invalid_client');
  if (raw && !client) throw new ApiError(400, 'invalid_client');
  return redact(client);
}

// Room names are single-line text: invisible format characters (bidi overrides, zero-width
// spaces) are dropped and control or line-separator characters become spaces.
function cleanRoomName(value) {
  if (typeof value !== 'string') return 'Untitled room';
  const name = value
    .replace(/\p{Cf}/gu, '')
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .trim();
  if (!name) return 'Untitled room';
  if (name.length > LIMITS.roomName) throw new ApiError(400, 'name_too_long');
  return redact(name);
}

const INVALID_NAME = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

// Names are compared after NFKC folding, so a full-width or stylised copy of a name ("ａlex",
// "𝐚𝐥𝐞𝐱") counts as the same name and is refused as taken.
export { nameKey };

// A name that mixes Latin with Cyrillic or Greek letters is almost always a lookalike of
// another member ("аlex" with a Cyrillic а), so it is refused.
const LATIN = /\p{Script=Latin}/u;
const LOOKALIKE_SCRIPTS = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;

// Member and invite-seat names must be non-empty single-line text with no
// control, format or line-separator characters.
function validateName(name) {
  if (!name || name === '.' || name === '..') throw new ApiError(400, 'invalid_name');
  if (INVALID_NAME.test(name)) throw new ApiError(400, 'invalid_name');
  if (name.length > LIMITS.name) throw new ApiError(400, 'name_too_long');
  const folded = name.normalize('NFKC');
  if (LATIN.test(folded) && LOOKALIKE_SCRIPTS.test(folded)) throw new ApiError(400, 'invalid_name');
  // A name made only of invisible or blank characters would look like no name at all.
  if (!nameKey(name)) throw new ApiError(400, 'invalid_name');
}

// Task events carry only the latest note, so a long note history is not re-sent with every change.
// Decision events must not share the live object: a later resolve would rewrite the `opened` event.
const eventDecision = (decision) => ({ ...decision, options: [...decision.options] });

const boardBytes = (tasks, decisions) => byteLength(JSON.stringify({ tasks, decisions }));

// Claims, collisions and releases compare lowercased paths; the stored form keeps its case.
const fileKey = (filePath) => filePath.toLowerCase();

function cleanFilePath(raw) {
  if (typeof raw !== 'string') throw new ApiError(400, 'invalid_file_path');
  const collapsed = raw.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!collapsed || collapsed.startsWith('/') || /^[A-Za-z]:/.test(collapsed)) {
    throw new ApiError(400, 'invalid_file_path');
  }
  const segments = collapsed.split('/').filter((segment) => segment !== '.' && segment !== '');
  if (!segments.length || segments.includes('..')) {
    throw new ApiError(400, 'invalid_file_path');
  }
  const p = segments.join('/');
  if (INVALID_NAME.test(p) || p.length > LIMITS.filePath) {
    throw new ApiError(400, 'invalid_file_path');
  }
  return redact(p);
}

function cleanFilesList(rawFiles) {
  if (rawFiles === undefined || rawFiles === null) return [];
  if (!Array.isArray(rawFiles)) throw new ApiError(400, 'invalid_files');
  const seen = new Set();
  const out = [];
  for (const item of rawFiles) {
    const cleaned = cleanFilePath(item);
    const key = fileKey(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  if (out.length > LIMITS.filesPerMember) throw new ApiError(400, 'too_many_files');
  return out;
}

function cleanBranch(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw new ApiError(400, 'invalid_branch');
  const branch = value.trim();
  if (!branch) return '';
  if (
    branch.length > LIMITS.branch ||
    !/^[A-Za-z0-9._/-]+$/.test(branch) ||
    /^[-/.]/.test(branch) ||
    /[/.]$/.test(branch) ||
    branch.endsWith('.lock') ||
    branch.includes('..') ||
    branch.includes('//') ||
    branch.split('/').some((part) => part.startsWith('.')) ||
    redact(branch) !== branch
  ) {
    throw new ApiError(400, 'invalid_branch');
  }
  return branch;
}

export function validateRepo(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new ApiError(400, 'invalid_repo');
  const repo = value.trim();
  if (!repo) return null;
  if (repo.length > LIMITS.repo) throw new ApiError(400, 'invalid_repo');
  if (!repo.startsWith('https://') && !repo.startsWith('git@')) {
    throw new ApiError(400, 'invalid_repo');
  }
  if (/^https:\/\/[^/]*@/.test(repo)) throw new ApiError(400, 'repo_has_credentials');
  return repo;
}

const DATA_FILE_MODE = 0o600;

function copyPrivate(from, to) {
  fs.copyFileSync(from, to);
  fs.chmodSync(to, DATA_FILE_MODE);
}

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

function hashMatches(storedHash, candidateHash) {
  if (typeof storedHash !== 'string' || typeof candidateHash !== 'string') return false;
  const left = Buffer.from(storedHash);
  const right = Buffer.from(candidateHash);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

// Admins are the owner and any promoted member; agents and plain humans never are
// (a prompt-injected agent must not admit anyone, and a knocked human stays a member).
export const isAdmin = (member) =>
  member.state === 'admitted' && (member.role === 'owner' || member.role === 'admin');

const admittedCount = (room) => room.members.filter((member) => member.state === 'admitted').length;

function pruneInvites(room) {
  const cutoff = Date.now();
  room.invites = room.invites.filter((invite) => Date.parse(invite.expiresAt) > cutoff);
}

function newestEventTs(events) {
  return events.reduce((latest, event) => {
    const ts = Date.parse(event?.ts);
    return Number.isFinite(ts) && (!latest || ts > latest) ? ts : latest;
  }, 0);
}

// A hand-edited file must not make a task action throw: normalize the fields the store trusts.
function cleanLoadedTask(raw) {
  const task = raw && typeof raw === 'object' ? raw : {};
  const priority = PRIORITIES.has(task.priority) ? task.priority : 'normal';
  let branch = '';
  try {
    branch = cleanBranch(task.branch);
  } catch {
    branch = '';
  }
  const files = [];
  if (Array.isArray(task.files)) {
    const seen = new Set();
    for (const item of task.files) {
      if (typeof item !== 'string') continue;
      try {
        const cleaned = cleanFilePath(item);
        const key = fileKey(cleaned);
        if (!seen.has(key)) {
          seen.add(key);
          files.push(cleaned);
        }
      } catch {}
      if (files.length >= LIMITS.filesPerMember) break;
    }
  }
  const notes = Array.isArray(task.notes)
    ? task.notes.filter((entry) => entry && typeof entry === 'object' && typeof entry.text === 'string')
    : [];
  const blockedBy = Array.isArray(task.blockedBy)
    ? [...new Set(task.blockedBy.filter((value) => Number.isInteger(value) && value > 0 && value !== task.id))].slice(0, MAX_BLOCKED_BY)
    : [];
  return { ...task, priority, branch, files, notes, blockedBy };
}

function isLoadedDecision(decision) {
  return (
    decision &&
    typeof decision === 'object' &&
    Number.isFinite(decision.id) &&
    decision.id > 0 &&
    typeof decision.question === 'string' &&
    Array.isArray(decision.options) &&
    decision.options.length >= 2 &&
    decision.options.length <= 5 &&
    decision.options.every((option) => typeof option === 'string') &&
    ['open', 'resolved', 'cancelled'].includes(decision.status)
  );
}

const AUDIT_MAX = 200;
const AUDIT_ACTIONS = new Set([
  'room_claimed', 'admit', 'deny', 'remove', 'promote', 'demote', 'invite_created', 'invite_revoked',
  'locked', 'unlocked', 'settings', 'decision_resolved', 'decision_cancelled', 'alert_set', 'alert_removed',
]);

function normalizeAudit(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (entry) =>
        entry && typeof entry === 'object' && typeof entry.ts === 'string' && AUDIT_ACTIONS.has(entry.action),
    )
    .slice(-AUDIT_MAX)
    .map((entry) => ({
      ts: entry.ts,
      action: entry.action,
      by: typeof entry.by === 'string' ? entry.by : null,
      byName: typeof entry.byName === 'string' ? entry.byName : '',
      ...(typeof entry.target === 'string' ? { target: entry.target } : {}),
      ...(typeof entry.detail === 'string' ? { detail: entry.detail } : {}),
    }));
}

function normalizeAlert(raw) {
  if (!raw || typeof raw !== 'object') return null;
  try {
    const url = validateAlertUrl(raw.url);
    const format = ALERT_FORMATS.includes(raw.format) ? raw.format : detectFormat(url);
    const events = Array.isArray(raw.events) ? raw.events.filter((event) => ALERT_EVENTS.includes(event)) : [...ALERT_EVENTS];
    return {
      url,
      format,
      events,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now(),
      lastSentAt: typeof raw.lastSentAt === 'string' ? raw.lastSentAt : null,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    };
  } catch {
    return null;
  }
}

function publicAlert(alert) {
  if (!alert) return null;
  return {
    url: maskAlertUrl(alert.url),
    format: alert.format,
    events: [...alert.events],
    createdAt: alert.createdAt,
    lastSentAt: alert.lastSentAt,
    lastError: alert.lastError,
  };
}

function normalizeRoom(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.code !== 'string') return null;
  const members = Array.isArray(raw.members)
    ? raw.members
        .filter(
          (member) =>
            member && (typeof member.token === 'string' || typeof member.tokenHash === 'string'),
        )
        .map((member) => {
          const { token, ...rest } = member;
          let files = [];
          if (Array.isArray(member.files)) {
            const seen = new Set();
            for (const item of member.files) {
              if (typeof item !== 'string') continue;
              try {
                const cleaned = cleanFilePath(item);
                const key = fileKey(cleaned);
                if (!seen.has(key)) {
                  seen.add(key);
                  files.push(cleaned);
                }
              } catch {}
              if (files.length >= LIMITS.filesPerMember) break;
            }
          }
          return {
            ...rest,
            files,
            tokenHash: typeof token === 'string' ? hashToken(token) : member.tokenHash,
            state: member.state === 'pending' ? 'pending' : 'admitted',
            role:
              member.role === 'owner'
                ? 'owner'
                : member.role === 'admin'
                  ? 'admin'
                  : 'member',
            verified:
              typeof member.verified === 'boolean' ? member.verified : member.state !== 'pending',
          };
        })
    : [];
  if (!members.some((member) => member.role === 'owner')) {
    const first = members.find((member) => member.kind === 'human' && member.state === 'admitted');
    if (first) first.role = 'owner';
  }
  const invites = Array.isArray(raw.invites)
    ? raw.invites.filter(
        (invite) =>
          invite && typeof invite.tokenHash === 'string' && typeof invite.name === 'string',
      )
    : [];
  const tasks = Array.isArray(raw.tasks)
    ? raw.tasks.filter((item) => item && typeof item === 'object').map(cleanLoadedTask)
    : [];
  const decisions = Array.isArray(raw.decisions) ? raw.decisions.filter(isLoadedDecision) : [];
  const events = Array.isArray(raw.events) ? raw.events.slice(-MAX_EVENTS) : [];
  let repo = null;
  try {
    repo = validateRepo(raw.repo);
  } catch {
    repo = null;
  }
  const eventTs = newestEventTs(events);
  const rawActivity = Date.parse(raw.lastActivity);
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : now();
  // A legacy room carries ownerKeyExpiresAt; once past, the old agent-printed claim
  // link must not revive (the ownerKey no longer expires, but old links still do).
  const ownerKeyExpired =
    typeof raw.ownerKeyExpiresAt === 'string' && Date.parse(raw.ownerKeyExpiresAt) <= Date.now();
  const room = {
    code: raw.code.toUpperCase(),
    name: typeof raw.name === 'string' && raw.name ? raw.name : 'Untitled room',
    createdAt,
    repo,
    locked: raw.locked === true,
    ownerKeyHash:
      typeof raw.ownerKeyHash === 'string' && !ownerKeyExpired ? raw.ownerKeyHash : null,
    lastActivity: Number.isFinite(rawActivity)
      ? raw.lastActivity
      : eventTs
        ? new Date(eventTs).toISOString()
        : createdAt,
    members,
    invites,
    tasks,
    decisions,
    events,
    audit: normalizeAudit(raw.audit),
    alert: normalizeAlert(raw.alert),
    seq: Number.isFinite(raw.seq) ? raw.seq : 0,
  };
  const lastEventSeq = room.events.reduce(
    (max, event) => Math.max(max, Number(event.seq) || 0),
    0,
  );
  room.seq = Math.max(room.seq, lastEventSeq);
  const maxTaskId = tasks.reduce((max, item) => Math.max(max, Number(item?.id) || 0), 0);
  // Retired tasks survive only in retained events; their ids must never be handed out again.
  const maxEventTaskId = events.reduce(
    (max, event) => Math.max(max, Number(event?.task?.id) || 0),
    0,
  );
  room.nextTaskId = Math.max(
    Number.isFinite(raw.nextTaskId) ? raw.nextTaskId : 1,
    maxTaskId + 1,
    maxEventTaskId + 1,
  );
  const maxDecisionId = decisions.reduce((max, item) => Math.max(max, Number(item?.id) || 0), 0);
  const maxEventDecisionId = events.reduce(
    (max, event) => Math.max(max, Number(event?.decision?.id) || 0),
    0,
  );
  room.nextDecisionId = Math.max(
    Number.isFinite(raw.nextDecisionId) ? raw.nextDecisionId : 1,
    maxDecisionId + 1,
    maxEventDecisionId + 1,
  );
  return room;
}

// Parses a persisted store file: { rooms: [...] } or a bare array.
function parseRooms(raw) {
  try {
    const data = JSON.parse(raw);
    const rooms = Array.isArray(data) ? data : data && data.rooms;
    if (!Array.isArray(rooms)) return { ok: false, error: 'no rooms array' };
    return { ok: true, rooms };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

function isSameBlockedBySet(current, incoming) {
  const curSet = new Set(Array.isArray(current) ? current : []);
  const raw = incoming === null ? [] : incoming;
  if (!Array.isArray(raw)) return false;
  const nextSet = new Set();
  for (const dep of raw) {
    if (!Number.isInteger(dep) || dep <= 0 || nextSet.has(dep)) return false;
    nextSet.add(dep);
  }
  if (nextSet.size !== curSet.size) return false;
  for (const dep of curSet) {
    if (!nextSet.has(dep)) return false;
  }
  return true;
}

// Shared by single tasks and plans: the same fields, limits and error codes.
function cleanTaskFields({ title, description = '', priority = 'normal', branch = '', files = [] } = {}) {
  const taskTitle = typeof title === 'string' ? title.trim() : '';
  if (!taskTitle) throw new ApiError(400, 'invalid_title');
  if (taskTitle.length > LIMITS.title) throw new ApiError(400, 'title_too_long');
  if (description === null || description === undefined) description = '';
  if (typeof description !== 'string') throw new ApiError(400, 'invalid_description');
  if (description.length > LIMITS.description) throw new ApiError(400, 'description_too_long');
  const taskPriority =
    priority === undefined || priority === null || priority === '' ? 'normal' : priority;
  if (!PRIORITIES.has(taskPriority)) throw new ApiError(400, 'invalid_priority');
  return {
    title: taskTitle,
    description,
    priority: taskPriority,
    branch: cleanBranch(branch),
    files: cleanFilesList(files),
  };
}

export class Store {
  constructor({ dataFile, limits = {} } = {}) {
    this.dataFile =
      dataFile || process.env.PARLEY_DATA || path.resolve('data', 'rooms.json');
    this.limits = {
      maxRooms: DEFAULT_MAX_ROOMS,
      roomTtlMs: DEFAULT_ROOM_TTL_MS,
      maxTasks: 200,
      maxDecisions: 50,
      maxNotes: 50,
      maxRoomEventBytes: 1024 * 1024,
      maxRoomTaskBytes: 1024 * 1024,
      maxPersistBytes: 50 * 1024 * 1024,
      maxPendingPerSource: 3,
      staleMs: defaultStaleMs(),
      releaseMs: defaultReleaseMs(),
      ...limits,
    };
    this.rooms = new Map();
    this.knockKey = crypto.randomBytes(32);
    this.waiters = new Map();
    this.timer = null;
    this.lastSeenSavedAt = new WeakMap();
    this.persistedBytes = 0;
    this.eventBytes = new WeakMap();
    // Per-room serialized JSON; a room is re-stringified only after markDirty(room).
    this.roomJson = new WeakMap();
    this.serializeCount = 0;
    this.lastWriteMs = 0;
    this.lastBackupMs = 0;
    this.backupDue = false;
    this.trimActive = false;
    // Called with (room, event) after every event; alerts hook in here.
    this.listeners = new Set();
    this.deleteListeners = new Set();
    // Time the relay was down is not time a member was away: inactivity counts from start-up.
    this.startedAt = Date.now();
    this.saveFailures = 0;
    this.memberRemovedListeners = new Set();
    this.load();
  }

  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.dataFile, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') {
        // An unreadable file must not be overwritten later: fail fast instead.
        throw new Error(`cannot read data file ${this.dataFile}: ${error.message}`);
      }
      return;
    }

    const parsed = parseRooms(raw);
    if (!parsed.ok) {
      this.restoreFromBackup(parsed.error);
      return;
    }

    this.applyRooms(parsed.rooms);
    // Seed the gate from the loaded file so it is correct before the first write.
    this.persistedBytes = byteLength(raw);

    // Room data holds chat and token hashes: owner-only, also for files written by older releases.
    try {
      fs.chmodSync(this.dataFile, DATA_FILE_MODE);
    } catch {}

    // Keep a known-good copy so a later corruption can be recovered from.
    try {
      copyPrivate(this.dataFile, `${this.dataFile}.bak`);
      this.lastBackupMs = Date.now();
    } catch (error) {
      console.error(`parley: cannot back up data file: ${error.message}`);
    }
  }

  restoreFromBackup(reason) {
    // Move the bad file aside first so a later write cannot clobber it; if it cannot be moved,
    // refuse to start rather than overwrite it.
    try {
      fs.renameSync(this.dataFile, `${this.dataFile}.corrupt-${Date.now()}`);
    } catch (error) {
      throw new Error(`data file ${this.dataFile} is corrupt (${reason}) and cannot be moved aside: ${error.message}`);
    }

    const backup = `${this.dataFile}.bak`;
    let recovered = false;
    try {
      const parsed = parseRooms(fs.readFileSync(backup, 'utf8'));
      if (parsed.ok) {
        this.applyRooms(parsed.rooms);
        recovered = true;
        // Persist the restored data immediately: a crash before the next save
        // must not leave the relay with no data file at all.
        this.write();
      }
    } catch (error) {
      // A missing backup is fine (start empty); an unreadable one must not be
      // silently swallowed into an empty store.
      if (error.code !== 'ENOENT') throw error;
    }
    console.error(
      `parley: data file ${this.dataFile} is corrupt (${reason}); ${recovered ? 'restored from backup' : 'starting with an empty store'}`,
    );
  }

  applyRooms(rooms) {
    let migrated = false;
    for (const rawRoom of rooms) {
      const room = normalizeRoom(rawRoom);
      if (!room) continue;
      // A tampered file must not leave a room holding more decisions than the live cap.
      if (room.decisions.length > this.limits.maxDecisions) {
        room.decisions = room.decisions.slice(-this.limits.maxDecisions);
      }
      this.rooms.set(room.code, room);
      if (rawRoom.members?.some?.((member) => typeof member?.token === 'string')) {
        migrated = true;
      }
    }
    // Plaintext tokens from older files are replaced by hashes on disk right away.
    if (migrated) this.write();
  }

  // Throttled, not debounced: a steady stream of requests must not postpone the write forever.
  markDirty(room) {
    if (room) this.roomJson.delete(room);
  }

  serializeRoom(room) {
    let json = this.roomJson.get(room);
    if (json === undefined) {
      json = JSON.stringify(room);
      this.serializeCount += 1;
      this.roomJson.set(room, json);
    }
    return json;
  }

  // Pass the mutated room so only it is re-serialized; with no room nothing is marked dirty.
  save(room) {
    this.markDirty(room);
    if (this.timer) return;
    // A huge store must not spin the CPU: back off after a slow write.
    const delay = Math.max(SAVE_DELAY_MS, 4 * this.lastWriteMs);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.write();
    }, delay);
    this.timer.unref?.();
  }

  // Past 90% of the budget no new rooms are created, so one visitor cannot fill the store with
  // empty rooms. Rooms that already exist keep working until the store is completely full:
  // write() trims the largest rooms first, so an attacker's own rooms give way before others.
  isOverBudget() {
    return this.persistedBytes > 0.9 * this.limits.maxPersistBytes;
  }

  isFull() {
    return this.persistedBytes >= this.limits.maxPersistBytes;
  }

  // Refresh the .bak from the current (still-good) data file, at most once per hour.
  refreshBackup() {
    const nowMs = Date.now();
    if (nowMs - this.lastBackupMs < BACKUP_REFRESH_MS) return;
    try {
      copyPrivate(this.dataFile, `${this.dataFile}.bak`);
      this.lastBackupMs = nowMs;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.lastBackupMs = nowMs;
        console.error(`parley: cannot refresh backup: ${error.message}`);
      }
    }
  }

  write() {
    const started = Date.now();
    try {
      fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
      const rooms = [...this.rooms.values()];
      const serialized = rooms.map((room) => this.serializeRoom(room));
      const sizes = serialized.map(byteLength);
      let total =
        WRAPPER_BYTES + (serialized.length ? serialized.length - 1 : 0) + sizes.reduce((a, b) => a + b, 0);
      let trimmed = false;
      if (total > this.limits.maxPersistBytes) {
        const target = this.limits.maxPersistBytes * 0.9;
        // Halve the largest room's data (events, then the admin log, then tasks) until it fits;
        // never refuse to save.
        while (total > target) {
          let largest = -1;
          for (let i = 0; i < rooms.length; i += 1) {
            const room = rooms[i];
            if (!room.events.length && !room.audit.length && !room.tasks.length && !room.decisions.length) continue;
            if (largest < 0 || sizes[i] > sizes[largest]) largest = i;
          }
          if (largest < 0) break;
          const room = rooms[largest];
          if (room.events.length) {
            room.events.splice(0, room.events.length - Math.floor(room.events.length / 2));
            // The running byte count no longer matches: recompute lazily on the next emit.
            this.eventBytes.delete(room);
          } else if (room.audit.length) {
            room.audit.splice(0, Math.ceil(room.audit.length / 2));
          } else if (room.tasks.length) {
            this.trimTasks(room);
          } else {
            this.trimDecisions(room);
          }
          this.markDirty(room);
          serialized[largest] = this.serializeRoom(room);
          const next = byteLength(serialized[largest]);
          total += next - sizes[largest];
          sizes[largest] = next;
          trimmed = true;
        }
      }
      if (trimmed && !this.trimActive) {
        console.error(
          `parley: trimming room data to fit the ${this.limits.maxPersistBytes}-byte persistence budget`,
        );
      }
      this.trimActive = trimmed;

      const json = serialized.length
        ? `{"rooms":[${serialized.join(',')}]}`
        : '{"rooms":[]}';
      this.refreshBackup();
      const tmp = `${this.dataFile}.tmp`;
      const fd = fs.openSync(tmp, 'w', DATA_FILE_MODE);
      try {
        // A .tmp left by a crash keeps its old mode when reopened, so set the mode explicitly,
        // and write through writeFileSync, which loops until every byte is written.
        if (process.platform !== 'win32') fs.fchmodSync(fd, DATA_FILE_MODE);
        fs.writeFileSync(fd, json);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, this.dataFile);
      this.persistedBytes = byteLength(json);
      // A revocation must not be undone by restoring an older .bak: back up the file just written.
      if (this.backupDue) {
        copyPrivate(this.dataFile, `${this.dataFile}.bak`);
        this.backupDue = false;
        this.lastBackupMs = Date.now();
      }
      this.saveFailures = 0;
    } catch (error) {
      console.error(`parley: cannot save rooms: ${error.message}`);
      // Nothing else may change for a while, so try again on our own: after 1 s, then doubling
      // up to a minute, until a write succeeds.
      this.saveFailures += 1;
      if (!this.timer && !this.closed) {
        const delay = Math.min(60_000, 1000 * 2 ** (this.saveFailures - 1));
        this.timer = setTimeout(() => {
          this.timer = null;
          this.write();
        }, delay);
        this.timer.unref?.();
      }
    } finally {
      this.lastWriteMs = Date.now() - started;
    }
  }

  // Drop the oldest half (at least one) of a room's tasks, preferring finished ones.
  trimTasks(room) {
    const drop = Math.max(1, Math.floor(room.tasks.length / 2));
    const done = room.tasks.filter((task) => task.status === 'done');
    const live = room.tasks.filter((task) => task.status !== 'done');
    const remove = new Set();
    for (const task of done) {
      if (remove.size >= drop) break;
      remove.add(task);
    }
    for (const task of live) {
      if (remove.size >= drop) break;
      remove.add(task);
    }
    if (remove.size) room.tasks = room.tasks.filter((task) => !remove.has(task));
  }

  // Drop the oldest half (at least one) of a room's decisions, preferring resolved ones.
  trimDecisions(room) {
    const drop = Math.max(1, Math.floor(room.decisions.length / 2));
    const resolved = room.decisions.filter(isResolvedDecision);
    const open = room.decisions.filter((decision) => !isResolvedDecision(decision));
    const remove = new Set();
    for (const decision of resolved) {
      if (remove.size >= drop) break;
      remove.add(decision);
    }
    for (const decision of open) {
      if (remove.size >= drop) break;
      remove.add(decision);
    }
    if (remove.size) room.decisions = room.decisions.filter((decision) => !remove.has(decision));
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.write();
  }

  close() {
    this.flush();
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  sweepInactive(nowMs = Date.now()) {
    const cutoff = nowMs - this.limits.roomTtlMs;
    let removed = 0;
    for (const [code, room] of this.rooms) {
      const activity = Date.parse(room.lastActivity ?? room.createdAt);
      if (!Number.isFinite(activity) || activity >= cutoff) continue;
      this.rooms.delete(code);
      this.cancelWaiters(code);
      this.roomDeleted(code);
      removed += 1;
    }
    if (removed) {
      // The .bak must not bring expired rooms back after a restart.
      this.backupDue = true;
      this.save();
    }
    return removed;
  }

  // A member that vanished (crashed agent, closed laptop) must not hold tasks and files forever:
  // after releaseMs of silence their claimed tasks reopen and their file claims are cleared.
  // Blocked tasks keep their owner: "blocked" already tells the room the work is waiting.
  releaseAbandonedClaims(nowMs = Date.now()) {
    const releaseMs = this.limits.releaseMs;
    if (!(releaseMs > 0)) return 0;
    const minutes = Math.round(releaseMs / 60_000);
    let released = 0;
    for (const room of this.rooms.values()) {
      for (const member of room.members) {
        if (member.state !== 'admitted') continue;
        const seen = this.seenAt(member);
        if (!Number.isFinite(seen) || nowMs - seen <= releaseMs) continue;
        for (const task of room.tasks) {
          if (task.owner !== member.id || task.status !== 'claimed') continue;
          task.status = 'open';
          task.owner = null;
          task.updatedAt = now();
          released += 1;
          this.emit(room, 'task', null, {
            task: this.eventTask(room, task),
            action: 'released',
            auto: { reason: 'inactive', member: member.id, minutes },
          });
        }
        const files = Array.isArray(member.files) ? member.files : [];
        if (files.length) {
          const removed = [...files];
          member.files = [];
          released += removed.length;
          this.emit(room, 'files', member.id, {
            action: 'clear',
            paths: [],
            added: [],
            removed,
            conflicts: [],
            auto: { reason: 'inactive', member: member.id, minutes },
          });
        }
      }
    }
    return released;
  }

  // When a member was last seen, for inactivity: never earlier than this relay's start-up, so a
  // relay that was off for hours does not treat everyone as gone the moment it comes back.
  seenAt(member) {
    const seen = Date.parse(member.lastSeen);
    return Number.isFinite(seen) ? Math.max(seen, this.startedAt) : seen;
  }

  // Admitted, holding a claimed task or a file claim, and silent for longer than staleMs. Flag only.
  isStale(room, member, nowMs = Date.now()) {
    if (member.state !== 'admitted') return false;
    const seen = this.seenAt(member);
    if (!Number.isFinite(seen) || nowMs - seen <= this.limits.staleMs) return false;
    const holdsFiles = Array.isArray(member.files) && member.files.length > 0;
    return (
      holdsFiles ||
      room.tasks.some((task) => task.owner === member.id && task.status === 'claimed')
    );
  }

  publicMember(room, member) {
    return publicMember(member, this.isStale(room, member));
  }

  // Ids in blockedBy that still exist and are not done. Missing (retired) tasks no longer block.
  openBlockers(room, task) {
    const blockers = [];
    for (const dep of Array.isArray(task.blockedBy) ? task.blockedBy : []) {
      const other = room.tasks.find((item) => item.id === dep);
      if (other && other.status !== 'done') blockers.push(dep);
    }
    return blockers;
  }

  publicTask(room, task) {
    const owner =
      task.status === 'claimed' && task.owner
        ? room.members.find((candidate) => candidate.id === task.owner)
        : null;
    return {
      ...task,
      blockedBy: Array.isArray(task.blockedBy) ? [...task.blockedBy] : [],
      ready: this.openBlockers(room, task).length === 0,
      ownerStale: Boolean(owner && this.isStale(room, owner)),
    };
  }

  // Live task decorated with computed ready/ownerStale, for REST responses.
  taskView(code, task) {
    return this.publicTask(this.room(code), task);
  }

  eventTask(room, task) {
    return { ...this.publicTask(room, task), notes: task.notes.slice(-1) };
  }

  // Validates a blockedBy list for a task (existing or about to be created with id `selfId`).
  cleanBlockedBy(room, selfId, raw) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.length > MAX_BLOCKED_BY) {
      throw new ApiError(400, 'invalid_dependency');
    }
    const nextId = Math.max(
      Number.isFinite(room.nextTaskId) ? room.nextTaskId : 1,
      room.tasks.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1,
    );
    const seen = new Set();
    for (const dep of raw) {
      if (!Number.isInteger(dep) || dep <= 0 || dep === selfId || seen.has(dep)) {
        throw new ApiError(400, 'invalid_dependency');
      }
      if (!room.tasks.some((item) => item.id === dep)) {
        // Retired or trimmed tasks no longer exist; drop them instead of breaking edits.
        if (dep < nextId) continue;
        throw new ApiError(400, 'invalid_dependency');
      }
      seen.add(dep);
    }
    // A cycle exists if any dependency can reach selfId through blockedBy links.
    const visited = new Set();
    const stack = [...seen];
    while (stack.length) {
      const id = stack.pop();
      if (id === selfId) throw new ApiError(400, 'invalid_dependency');
      if (visited.has(id)) continue;
      visited.add(id);
      const item = room.tasks.find((candidate) => candidate.id === id);
      if (item && Array.isArray(item.blockedBy)) stack.push(...item.blockedBy);
    }
    return [...seen];
  }

  room(code) {
    const room = this.rooms.get(String(code || '').toUpperCase());
    if (!room) throw new ApiError(404, 'room_not_found');
    return room;
  }

  newCode() {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      let code = '';
      for (const byte of crypto.randomBytes(8)) code += ALPHABET[byte & 31];
      if (!this.rooms.has(code)) return code;
    }
    throw new ApiError(500, 'could_not_create_room');
  }

  // Creating a room hands back the one-time ownerKey for the human host; an agent must never see it.
  createRoom({ name, repo } = {}) {
    if (this.isOverBudget?.()) throw new ApiError(503, 'capacity');
    if (this.rooms.size >= this.limits.maxRooms) {
      throw new ApiError(503, 'capacity');
    }
    const roomRepo = validateRepo(repo);
    const roomName = cleanRoomName(name);
    const code = this.newCode();
    const timestamp = now();
    const ownerKey = crypto.randomBytes(32).toString('hex');
    const room = {
      code,
      name: roomName,
      createdAt: timestamp,
      repo: roomRepo,
      locked: false,
      ownerKeyHash: hashToken(ownerKey),
      lastActivity: timestamp,
      members: [],
      invites: [],
      tasks: [],
      nextTaskId: 1,
      decisions: [],
      nextDecisionId: 1,
      events: [],
      audit: [],
      alert: null,
      seq: 0,
    };
    const created = { code, name: room.name, repo: room.repo, ownerKey };
    this.rooms.set(code, room);
    this.lastSeenSavedAt.set(room, Date.now());
    this.save(room);
    return created;
  }

  // Admission: the party code alone only knocks. Admitted instantly: the ownerKey claimant
  // (becomes owner) and invite key holders (agent seats). Everyone else is pending until an
  // admin lets them in; with no owner yet, knocks wait for the claim.
  // `source` is the caller's grouped client IP, so one address cannot fill every pending slot.
  join(code, { name, kind = 'agent', client = '', token } = {}, { source = '' } = {}) {
    const room = this.room(code);
    const memberName = typeof name === 'string' ? name.trim() : '';
    if (kind !== 'agent' && kind !== 'human') throw new ApiError(400, 'invalid_kind');
    const memberClient = cleanClient(client);

    const suppliedToken = typeof token === 'string' && token ? token : '';
    const hash = suppliedToken ? hashToken(suppliedToken) : '';
    const lower = nameKey(memberName);
    // Only a keyed hash of the knocking address is kept, and only while the member is pending. The key
    // lives in memory, so a stored tag cannot be reversed by hashing every address; after a restart
    // old knocks no longer count per address (the room-wide pending cap still applies).
    const sourceTag = source
      ? crypto.createHmac('sha256', this.knockKey).update(source).digest('hex').slice(0, 16)
      : '';
    const cutoff = Date.now() - PENDING_TTL_MS;
    room.members = room.members.filter(
      (member) => member.state !== 'pending' || Date.parse(member.joinedAt) > cutoff,
    );
    // Rooms saved before names were folded can hold two members whose names now share a key
    // ("José" and "Jose"): the one whose key matches is the one reconnecting.
    const sameName = room.members.filter((member) => nameKey(member.name) === lower);
    let existing =
      (suppliedToken && sameName.find((member) => hashMatches(member.tokenHash, hash))) || sameName[0];

    if (existing && suppliedToken && hashMatches(existing.tokenHash, hash)) {
      existing.lastSeen = now();
      if (memberClient) existing.client = memberClient;
      this.save(room);
      return this.joinResponse(room, existing, suppliedToken);
    }

    // Only new names are validated: a returning member may carry a name saved by an
    // older release that predates the control/format-character check.
    validateName(memberName);

    // Owner claim: the one-time ownerKey from room creation turns a human into the host.
    const claiming = Boolean(
      suppliedToken && room.ownerKeyHash && hashMatches(room.ownerKeyHash, hash),
    );
    if (claiming && kind !== 'human') throw new ApiError(400, 'invalid_kind');

    pruneInvites(room);
    const invite =
      suppliedToken && !claiming
        ? room.invites.find((candidate) => hashMatches(candidate.tokenHash, hash)) ?? null
        : null;
    if (suppliedToken && !claiming && !invite) {
      throw new ApiError(existing ? 409 : 400, existing ? 'name_taken' : 'bad_token');
    }
    if (invite && nameKey(invite.name) !== lower) {
      throw new ApiError(403, 'invite_name_mismatch');
    }

    const admitted = Boolean(invite) || claiming;
    if (existing) {
      // A key holder outranks a stranger's knock that squatted on the same name.
      if (!(admitted && existing.state === 'pending')) throw new ApiError(409, 'name_taken');
      room.members.splice(room.members.indexOf(existing), 1);
      this.memberRemoved(room.code, existing.id);
      this.emit(room, 'leave', null, {
        member: this.publicMember(room, existing),
        by: null,
        adminOnly: true,
      });
      existing = null;
    }

    if (admitted) {
      if (admittedCount(room) >= LIMITS.members) throw new ApiError(400, 'room_full');
    } else {
      // A live invite reserves its seat name against anyone who has not got the key.
      if (room.invites.some((candidate) => nameKey(candidate.name) === lower)) {
        throw new ApiError(409, 'name_reserved');
      }
      if (room.locked) throw new ApiError(403, 'room_locked');
      const pending = room.members.filter((member) => member.state === 'pending').length;
      if (pending >= LIMITS.pending) throw new ApiError(429, 'too_many_pending');
      if (sourceTag) {
        const mine = room.members.filter(
          (member) => member.state === 'pending' && member.knockSource === sourceTag,
        ).length;
        if (mine >= this.limits.maxPendingPerSource) throw new ApiError(429, 'too_many_pending');
      }
    }

    // The owner gets a fresh token: the claim key travels through the creating agent's context.
    const plainToken = claiming
      ? crypto.randomBytes(32).toString('hex')
      : invite
        ? suppliedToken
        : crypto.randomBytes(16).toString('hex');
    const timestamp = now();
    const member = {
      id: crypto.randomBytes(4).toString('hex'),
      name: memberName,
      kind: invite ? 'agent' : kind,
      client: memberClient || invite?.client || '',
      role: claiming ? 'owner' : 'member',
      state: admitted ? 'admitted' : 'pending',
      verified: admitted,
      tokenHash: hashToken(plainToken),
      joinedAt: timestamp,
      lastSeen: timestamp,
      status: '',
      files: [],
      hookSeq: room.seq,
    };
    if (!admitted && sourceTag) member.knockSource = sourceTag;
    if (invite || claiming) this.backupDue = true;
    if (invite) room.invites.splice(room.invites.indexOf(invite), 1);
    if (claiming) {
      room.ownerKeyHash = null;
    }
    room.members.push(member);
    this.emit(room, admitted ? 'join' : 'knock', member.id, { member: this.publicMember(room, member) });
    if (claiming) this.audit(room, member, 'room_claimed');
    return this.joinResponse(room, member, plainToken);
  }

  // `readSeq` is the member's parley_read cursor, so an agent whose MCP session was lost
  // (relay restart, idle eviction) resumes where it left off instead of re-reading history.
  joinResponse(room, member, token) {
    const response = {
      member: this.publicMember(room, member),
      token,
      room: { code: room.code, name: room.name },
      readSeq: Number.isFinite(member.readSeq) ? member.readSeq : 0,
    };
    if (member.state === 'pending') response.pending = true;
    return response;
  }

  // Cursor advances dirty the room so the next write includes them; the save itself is throttled.
  markRead(room, member, seq) {
    if (Number.isFinite(seq) && seq > (member.readSeq ?? 0)) {
      member.readSeq = seq;
      this.save(room);
    }
  }

  // The caller's own cursor set verbatim (a shorter rendered window pulls it back).
  setReadSeq(room, member, seq) {
    const next = Math.min(Math.max(0, Math.trunc(seq)), room.seq);
    if (member.readSeq === next) return;
    member.readSeq = next;
    this.save(room);
  }

  // Deterministic catch-up over retained events newer than `since` (default: the caller's cursor).
  digest(code, token, { since } = {}) {
    const { room, member } = this.auth(code, token);
    const rawSince = since === undefined || since === null || since === '' ? NaN : Number(since);
    const from = Number.isFinite(rawSince)
      ? Math.max(0, Math.trunc(rawSince))
      : Number.isFinite(member.readSeq) ? member.readSeq : 0;
    const oldest = room.events.length ? room.events[0].seq : room.seq + 1;
    const out = {
      since: from,
      lastSeq: room.seq,
      messages: { total: 0, byAuthor: [] },
      tasks: { created: [], claimed: [], done: [], reopened: [], blocked: [], released: [] },
      decisions: { opened: [], resolved: [], cancelled: [] },
      members: { joined: [], left: [] },
      mentionsOfYou: 0,
    };
    if (from + 1 < oldest && room.seq > from) out.truncated = true;

    const everyone = [...room.members, ...this.formerMembers(room)];
    const nameOf = (id) => everyone.find((m) => m.id === id)?.name ?? id ?? null;
    const authors = new Map();
    const more = {};
    const openedDecisions = [];
    const closedDecisionIds = new Set();
    const lists = {
      tasks: out.tasks,
      decisions: out.decisions,
      members: out.members,
    };
    const push = (group, key, value) => {
      const list = lists[group][key];
      if (list.length >= DIGEST_CAP) {
        const k = `${group}.${key}`;
        more[k] = (more[k] ?? 0) + 1;
      } else {
        list.push(value);
      }
    };

    // Where each task ended up, so a task claimed and then released while you were away is
    // listed as released, not also as in progress (and the other way round).
    const lastTaskAction = new Map();

    for (const event of this.visibleEvents(member, room.events.filter((e) => e.seq > from))) {
      if (event.type === 'task' && event.task) lastTaskAction.set(event.task.id, event.action);
      if (event.type === 'message') {
        out.messages.total += 1;
        const entry = authors.get(event.from) ?? { id: event.from, name: nameOf(event.from), count: 0 };
        entry.count += 1;
        authors.set(event.from, entry);
        if (event.from !== member.id && (event.to === member.id || mentionsName(event.text ?? '', member.name))) {
          out.mentionsOfYou += 1;
        }
      } else if (event.type === 'task' && event.task) {
        const t = event.task;
        const owner = t.owner ? nameOf(t.owner) : nameOf(event.from);
        if (event.action === 'created') push('tasks', 'created', { id: t.id, title: t.title });
        else if (event.action === 'claimed') push('tasks', 'claimed', { id: t.id, title: t.title, owner });
        else if (event.action === 'done') {
          push('tasks', 'done', { id: t.id, title: t.title, owner, branch: t.branch ?? null });
        } else if (event.action === 'reopened') push('tasks', 'reopened', { id: t.id, title: t.title });
        else if (event.action === 'blocked') push('tasks', 'blocked', { id: t.id, title: t.title, owner });
        else if (event.action === 'released') {
          // A released task is open again and may be yours to pick up.
          const from = event.auto?.member ? nameOf(event.auto.member) : nameOf(event.from);
          push('tasks', 'released', { id: t.id, title: t.title, from, ...(event.auto ? { auto: true } : {}) });
        }
      } else if (event.type === 'decision' && event.decision) {
        const d = event.decision;
        if (event.action === 'opened') openedDecisions.push({ id: d.id, question: d.question });
        else if (event.action === 'resolved') {
          closedDecisionIds.add(d.id);
          push('decisions', 'resolved', { id: d.id, question: d.question, choice: d.choice });
        } else if (event.action === 'cancelled') {
          closedDecisionIds.add(d.id);
          push('decisions', 'cancelled', { id: d.id, question: d.question });
        }
      } else if (event.type === 'join' && event.member?.name) {
        push('members', 'joined', event.member.name);
      } else if (event.type === 'leave' && event.member?.name) {
        push('members', 'left', event.member.name);
      }
    }
    for (const item of openedDecisions) {
      if (!closedDecisionIds.has(item.id)) push('decisions', 'opened', item);
    }
    const endedAs = (id, actions) => actions.includes(lastTaskAction.get(id));
    out.tasks.claimed = out.tasks.claimed.filter((x) => !endedAs(x.id, ['released', 'reopened']));
    out.tasks.released = out.tasks.released.filter((x) => !endedAs(x.id, ['claimed', 'blocked', 'done']));
    out.messages.byAuthor = [...authors.values()].sort((a, b) => b.count - a.count);
    const authorMore = Math.max(0, out.messages.byAuthor.length - DIGEST_CAP);
    out.messages.byAuthor = out.messages.byAuthor.slice(0, DIGEST_CAP);
    if (authorMore) out.messages.more = authorMore;
    for (const [k, n] of Object.entries(more)) {
      const [group, key] = k.split('.');
      lists[group].more = { ...(lists[group].more ?? {}), [key]: n };
    }
    return out;
  }

  // Pending members may only call `me`; everyone else needs admission.
  auth(code, token, { allowPending = false } = {}) {
    // An unknown room answers like a bad token so room codes cannot be enumerated.
    const room = this.rooms.get(String(code || '').toUpperCase());
    // Hash before the room check so an unknown room and a bad key cost the same time.
    const hash = typeof token === 'string' && token ? hashToken(token) : '';
    const member = room && hash
      ? room.members.find((candidate) => hashMatches(candidate.tokenHash, hash))
      : undefined;
    if (!member) throw new ApiError(401, 'unauthorized');
    if (member.state === 'pending' && !allowPending) {
      throw new ApiError(403, 'pending_approval');
    }
    const nowMs = Date.now();
    member.lastSeen = new Date(nowMs).toISOString();
    // lastSeen alone is not worth a disk write on every request.
    const lastSaved = this.lastSeenSavedAt.get(room) ?? 0;
    if (nowMs - lastSaved >= LAST_SEEN_SAVE_MS) {
      this.lastSeenSavedAt.set(room, nowMs);
      this.save(room);
    }
    return { room, member };
  }

  me(code, token) {
    const { room, member } = this.auth(code, token, { allowPending: true });
    return {
      member: this.publicMember(room, member),
      admin: isAdmin(member),
      room: { code: room.code, name: room.name },
      readSeq: Number.isFinite(member.readSeq) ? member.readSeq : 0,
    };
  }

  // What this member may see: nothing while pending, `knock` (and admin-only) events for admins only.
  visibleEvents(member, events) {
    if (member.state !== 'admitted') return [];
    if (isAdmin(member)) return events;
    return events.filter((event) => event.type !== 'knock' && !event.adminOnly);
  }

  // Members who were removed but still have events in the room's history, so their messages and
  // finished tasks keep a name. Taken from the retained `leave` events: a member's removal is always
  // newer than anything they posted, so it is trimmed later. Denied knocks never posted anything.
  formerMembers(room) {
    const current = new Set(room.members.map((member) => member.id));
    const former = new Map();
    for (const event of room.events) {
      const gone = event.type === 'leave' && !event.adminOnly ? event.member : null;
      if (!gone?.id || current.has(gone.id)) continue;
      former.set(gone.id, { id: gone.id, name: gone.name, kind: gone.kind, client: gone.client ?? '', former: true });
    }
    return [...former.values()];
  }

  // How much a member has not read yet, without sending the events themselves.
  unread(code, token, since) {
    const { room, member } = this.auth(code, token);
    const events = this.visibleEvents(
      member,
      room.events.filter((event) => event.seq > since && event.from !== member.id),
    );
    return {
      unread: {
        total: events.length,
        decisions: events.filter((event) => event.type === 'decision').length,
      },
      lastSeq: room.seq,
    };
  }

  visibleMembers(room, member) {
    const list = isAdmin(member)
      ? room.members
      : room.members.filter((candidate) => candidate.state === 'admitted');
    return list.map((candidate) => this.publicMember(room, candidate));
  }

  // Events from others since this member's hook cursor; advances the cursor (persisted).
  // Members saved before hookSeq existed start at "now" so they are not flooded with history.
  hookPoll(code, token) {
    const { room, member } = this.auth(code, token);
    const since = Number.isFinite(member.hookSeq) ? member.hookSeq : room.seq;
    const events = this.visibleEvents(
      member,
      eventsSince(room, since).filter((event) => event.from !== member.id),
    );
    if (member.hookSeq !== room.seq) {
      member.hookSeq = room.seq;
      this.save(room);
    }
    return {
      events,
      members: [...this.visibleMembers(room, member), ...this.formerMembers(room)],
      selfId: member.id,
      code: room.code,
    };
  }

  getRoom(code, token) {
    const { room, member } = this.auth(code, token);
    pruneInvites(room);
    const admin = isAdmin(member);
    const response = {
      room: {
        code: room.code,
        name: room.name,
        createdAt: room.createdAt,
        repo: room.repo ?? null,
        locked: room.locked,
      },
      members: this.visibleMembers(room, member),
      formerMembers: this.formerMembers(room),
      tasks: room.tasks.map((task) => this.publicTask(room, task)),
      decisions: room.decisions,
      lastSeq: room.seq,
      admin,
    };
    if (admin) response.invites = room.invites.map(publicInvite);
    return response;
  }

  updateSettings(code, token, body = {}) {
    const { room, member } = this.requireOwner(code, token);
    const input = body && typeof body === 'object' ? body : {};
    // A typo like `repos` must not clear the repo: only a recognized key changes anything.
    if (!('name' in input) && !('repo' in input)) {
      throw new ApiError(400, 'nothing_to_update');
    }
    let hasName = false;
    let nextName = room.name;
    if ('name' in input && input.name !== undefined) {
      const trimmed = typeof input.name === 'string' ? input.name.trim() : '';
      if (!trimmed) throw new ApiError(400, 'invalid_name');
      if (trimmed.length > LIMITS.roomName) throw new ApiError(400, 'name_too_long');
      if (INVALID_NAME.test(trimmed)) throw new ApiError(400, 'invalid_name');
      hasName = true;
      nextName = redact(trimmed);
    }
    const hasRepo = 'repo' in input || !('name' in input);
    const nextRepo = hasRepo ? validateRepo(input.repo) : room.repo;

    const changed = {};
    if (hasName) {
      room.name = nextName;
      changed.name = nextName;
    }
    if (hasRepo) {
      room.repo = nextRepo;
      changed.repo = nextRepo;
    }
    this.emit(room, 'settings', member.id, changed);
    this.audit(room, member, 'settings', {
      detail: Object.entries(changed)
        .map(([key, value]) => `${key}: ${value ?? 'none'}`)
        .join('; '),
    });
    return {
      code: room.code,
      name: room.name,
      createdAt: room.createdAt,
      repo: room.repo,
    };
  }

  setRepo(code, token, body) {
    return this.updateSettings(code, token, body);
  }

  revokeInvite(code, token, name) {
    const { room, member } = this.requireAdmin(code, token);
    pruneInvites(room);
    const targetName = nameKey(String(name ?? '').trim());
    const idx = room.invites.findIndex((invite) => nameKey(invite.name) === targetName);
    if (idx < 0) throw new ApiError(404, 'invite_not_found');
    const [removed] = room.invites.splice(idx, 1);
    this.backupDue = true;
    this.emit(room, 'settings', member.id, { inviteRevoked: removed.name, adminOnly: true });
    this.audit(room, member, 'invite_revoked', { target: removed.name });
    return { revoked: true, name: removed.name };
  }

  // Collisions for one member's claims, compared by lowercased path.
  fileConflicts(room, member) {
    const byKey = new Map();
    for (const candidate of room.members) {
      if (candidate.id === member.id || candidate.state !== 'admitted') continue;
      if (!Array.isArray(candidate.files)) continue;
      for (const file of candidate.files) {
        const key = fileKey(file);
        const holders = byKey.get(key);
        if (holders) holders.push(candidate);
        else byKey.set(key, [candidate]);
      }
    }
    const conflicts = [];
    for (const file of Array.isArray(member.files) ? member.files : []) {
      const matches = byKey.get(fileKey(file));
      if (matches) {
        conflicts.push({ path: file, holders: matches.map((m) => ({ id: m.id, name: m.name })) });
      }
    }
    return conflicts;
  }

  emitFiles(room, member, actorId, action, added, removed, task = null) {
    if (!added.length && !removed.length) return null;
    const conflicts = this.fileConflicts(room, member).map((conflict) => ({
      path: conflict.path,
      holders: conflict.holders.map((holder) => holder.id),
    }));
    const payload = {
      action,
      paths: [...member.files],
      added: [...added],
      removed: [...removed],
      conflicts,
    };
    if (task) payload.task = task.id;
    if (actorId && actorId !== member.id) payload.by = actorId;
    return this.emit(room, 'files', member.id, payload);
  }

  // Files of a held task that its owner has no claim on, because the per-member cap was reached.
  // Reported to the caller: the collision radar does not cover these files.
  unclaimedTaskFiles(code, task) {
    const owner = this.room(code).members.find((candidate) => candidate.id === task.owner);
    if (!owner || (task.status !== 'claimed' && task.status !== 'blocked')) return [];
    const held = new Set((Array.isArray(owner.files) ? owner.files : []).map(fileKey));
    return task.files.filter((file) => !held.has(fileKey(file)));
  }

  // A task claim drags the task's files into the claimer's claims, stopping at the cap
  // (unclaimedTaskFiles tells the caller what was left out).
  addTaskClaims(room, member, task, actorId) {
    const current = Array.isArray(member.files) ? member.files : [];
    const held = new Set(current.map(fileKey));
    const added = [];
    for (const file of task.files) {
      if (current.length + added.length >= LIMITS.filesPerMember) break;
      const key = fileKey(file);
      if (held.has(key)) continue;
      held.add(key);
      added.push(file);
    }
    if (!added.length) return;
    member.files = [...current, ...added];
    this.emitFiles(room, member, actorId, 'claim', added, [], task);
  }

  // Finished or released tasks take their files (matched by key) out of the former owner's claims.
  removeTaskClaims(room, member, task, actorId) {
    // Files another task this member still holds also lists stay claimed.
    const stillNeeded = this.heldTaskFileKeys(room, member, task);
    const keys = new Set(task.files.map(fileKey).filter((key) => !stillNeeded.has(key)));
    const current = Array.isArray(member.files) ? member.files : [];
    const removed = current.filter((file) => keys.has(fileKey(file)));
    if (!removed.length) return;
    const removedKeys = new Set(removed.map(fileKey));
    member.files = current.filter((file) => !removedKeys.has(fileKey(file)));
    this.emitFiles(room, member, actorId, 'release', [], removed, task);
  }

  // An edited task file list moves the owner's claims with it: dropped files released, new ones claimed.
  // Keys of the files listed by the tasks a member holds (claimed or blocked), except `skip`.
  heldTaskFileKeys(room, member, skip) {
    const keys = new Set();
    for (const other of room.tasks) {
      if (other === skip || other.owner !== member.id) continue;
      if (other.status !== 'claimed' && other.status !== 'blocked') continue;
      for (const file of Array.isArray(other.files) ? other.files : []) keys.add(fileKey(file));
    }
    return keys;
  }

  syncTaskClaims(room, member, task, beforeFiles, actorId) {
    const stillNeeded = this.heldTaskFileKeys(room, member, task);
    const beforeKeys = new Set(beforeFiles.map(fileKey).filter((key) => !stillNeeded.has(key)));
    const afterKeys = new Set(task.files.map(fileKey));
    const removed = member.files.filter(
      (file) => beforeKeys.has(fileKey(file)) && !afterKeys.has(fileKey(file)),
    );
    const removedKeys = new Set(removed.map(fileKey));
    const next = member.files.filter((file) => !removedKeys.has(fileKey(file)));
    const held = new Set(next.map(fileKey));
    const added = [];
    for (const file of task.files) {
      const key = fileKey(file);
      if (held.has(key)) continue;
      if (next.length + added.length >= LIMITS.filesPerMember) break;
      held.add(key);
      added.push(file);
    }
    if (!added.length && !removed.length) return;
    member.files = [...next, ...added];
    this.emitFiles(room, member, actorId, 'set', added, removed, task);
  }

  setFiles(code, token, { action = 'claim', paths = [], member: targetId } = {}) {
    const { room, member } = this.auth(code, token);
    if (!['claim', 'release', 'set', 'clear'].includes(action)) {
      throw new ApiError(400, 'invalid_action');
    }
    let target = member;
    if (typeof targetId === 'string' && targetId && targetId !== member.id) {
      if (!isAdmin(member)) throw new ApiError(403, 'forbidden');
      if (action !== 'clear') throw new ApiError(400, 'invalid_action');
      target = room.members.find((candidate) => candidate.id === targetId);
      if (!target) throw new ApiError(404, 'member_not_found');
    }
    let cleaned = [];
    if (action !== 'clear') {
      if (!Array.isArray(paths)) throw new ApiError(400, 'invalid_files');
      const seen = new Set();
      for (const raw of paths) {
        const p = cleanFilePath(raw);
        const key = fileKey(p);
        if (!seen.has(key)) {
          seen.add(key);
          cleaned.push(p);
        }
      }
    }
    const current = Array.isArray(target.files) ? target.files : [];
    const currentKeys = new Set(current.map(fileKey));
    let next;
    if (action === 'clear') {
      next = [];
    } else if (action === 'set') {
      next = cleaned;
    } else if (action === 'claim') {
      next = [...current];
      for (const p of cleaned) {
        const key = fileKey(p);
        if (currentKeys.has(key)) continue;
        currentKeys.add(key);
        next.push(p);
      }
    } else {
      const cleanedKeys = new Set(cleaned.map(fileKey));
      next = current.filter((p) => !cleanedKeys.has(fileKey(p)));
    }
    if (next.length > LIMITS.filesPerMember) throw new ApiError(400, 'too_many_files');
    const beforeKeys = new Set(current.map(fileKey));
    const afterKeys = new Set(next.map(fileKey));
    const added = next.filter((p) => !beforeKeys.has(fileKey(p)));
    const removed = current.filter((p) => !afterKeys.has(fileKey(p)));
    target.files = next;

    const conflicts = this.fileConflicts(room, target);
    this.emitFiles(room, target, member.id, action, added, removed);
    return { member: this.publicMember(room, target), files: [...target.files], conflicts };
  }

  createDecision(code, token, { question, options, context = '' } = {}) {
    const { room, member } = this.auth(code, token);
    if (this.isFull()) throw new ApiError(503, 'capacity');
    if (typeof question !== 'string') throw new ApiError(400, 'invalid_question');
    const collapsedQuestion = question.replace(/[\r\n\u2028\u2029\u0085\v\f]+/g, ' ').trim();
    if (!collapsedQuestion) throw new ApiError(400, 'invalid_question');
    if (collapsedQuestion.length > LIMITS.question) {
      throw new ApiError(400, 'question_too_long');
    }
    const cleanQuestion = redact(collapsedQuestion);

    if (context === null || context === undefined) context = '';
    if (typeof context !== 'string') throw new ApiError(400, 'invalid_context');
    if (context.length > LIMITS.context) throw new ApiError(400, 'context_too_long');
    const cleanContext = redact(context);

    const rawOptions = options === undefined || options === null ? ['Approve', 'Reject'] : options;
    if (!Array.isArray(rawOptions) || rawOptions.length < 2 || rawOptions.length > 5) {
      throw new ApiError(400, 'invalid_options');
    }
    const cleanOptions = [];
    const seenOptions = new Set();
    for (const rawOpt of rawOptions) {
      if (typeof rawOpt !== 'string') throw new ApiError(400, 'invalid_options');
      const collapsed = rawOpt
        .replace(/[\r\n\u2028\u2029\u0085\v\f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!collapsed || collapsed.length > LIMITS.option) {
        throw new ApiError(400, 'invalid_options');
      }
      const cleanOpt = redact(collapsed);
      const lowerOpt = cleanOpt.toLowerCase();
      if (seenOptions.has(lowerOpt)) throw new ApiError(400, 'invalid_options');
      seenOptions.add(lowerOpt);
      cleanOptions.push(cleanOpt);
    }

    const retireIndex =
      room.decisions.length >= this.limits.maxDecisions
        ? room.decisions.findIndex(isResolvedDecision)
        : -1;
    if (room.decisions.length >= this.limits.maxDecisions && retireIndex < 0) {
      throw new ApiError(409, 'too_many_decisions');
    }

    const id = Math.max(
      Number.isFinite(room.nextDecisionId) ? room.nextDecisionId : 1,
      room.decisions.reduce((m, d) => Math.max(m, Number(d.id) || 0), 0) + 1,
    );
    const decision = {
      id,
      question: cleanQuestion,
      context: cleanContext,
      options: cleanOptions,
      status: 'open',
      choice: null,
      note: '',
      createdBy: member.id,
      createdAt: now(),
      resolvedBy: null,
      resolvedAt: null,
    };
    const candidateDecisions =
      retireIndex >= 0 ? room.decisions.filter((_, idx) => idx !== retireIndex) : room.decisions;
    if (boardBytes(room.tasks, [...candidateDecisions, decision]) > this.limits.maxRoomTaskBytes) {
      throw new ApiError(409, 'board_too_large');
    }
    if (retireIndex >= 0) room.decisions.splice(retireIndex, 1);
    room.decisions.push(decision);
    room.nextDecisionId = id + 1;
    this.emit(room, 'decision', member.id, { decision: eventDecision(decision), action: 'opened' });
    return decision;
  }

  resolveDecision(code, token, id, { action = 'resolve', choice, note = '' } = {}) {
    const { room, member } = this.requireAdmin(code, token);
    const decision = room.decisions.find((d) => String(d.id) === String(id));
    if (!decision) throw new ApiError(404, 'decision_not_found');
    if (action !== 'resolve' && action !== 'cancel') throw new ApiError(400, 'invalid_action');
    if (decision.status !== 'open') throw new ApiError(409, 'already_resolved');
    if (action === 'resolve' && (typeof choice !== 'string' || !decision.options.includes(choice))) {
      throw new ApiError(400, 'invalid_choice');
    }
    if (note === null || note === undefined) note = '';
    if (typeof note !== 'string') throw new ApiError(400, 'invalid_note');
    if (note.length > LIMITS.note) throw new ApiError(400, 'note_too_long');
    const cleanNote = redact(note.trim());
    if (cleanNote && this.isFull()) throw new ApiError(503, 'capacity');

    const resolvedTs = now();
    const status = action === 'cancel' ? 'cancelled' : 'resolved';
    const nextChoice = action === 'cancel' ? null : choice;
    const projectedDecisions = room.decisions.map((d) =>
      d === decision
        ? {
            ...d,
            status,
            choice: nextChoice,
            note: cleanNote,
            resolvedBy: member.id,
            resolvedAt: resolvedTs,
          }
        : d,
    );
    if (boardBytes(room.tasks, projectedDecisions) > this.limits.maxRoomTaskBytes) {
      throw new ApiError(409, 'board_too_large');
    }

    decision.status = status;
    decision.choice = nextChoice;
    decision.note = cleanNote;
    decision.resolvedBy = member.id;
    decision.resolvedAt = resolvedTs;
    this.emit(room, 'decision', member.id, { decision: eventDecision(decision), action: status });
    this.audit(room, member, status === 'cancelled' ? 'decision_cancelled' : 'decision_resolved', {
      target: `#${decision.id} ${decision.question}`.slice(0, 200),
      ...(nextChoice ? { detail: nextChoice } : {}),
    });
    return decision;
  }

  emit(room, type, from, payload = {}) {
    const event = {
      seq: room.seq + 1,
      ts: now(),
      type,
      from: from ?? null,
      ...payload,
    };
    room.seq = event.seq;
    room.lastActivity = event.ts;
    room.events.push(event);
    this.markDirty(room);
    this.enforceEventBudget(room, event);
    this.resolveWaiters(room);
    this.save(room);
    for (const listener of this.listeners) {
      try {
        listener(room, event);
      } catch (error) {
        console.error(`parley: event listener failed: ${error?.message}`);
      }
    }
    return event;
  }

  onEvent(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // Called with the room code whenever a room is gone for good (owner deleted it, or it expired),
  // so the server can drop agent connections that still point at it.
  onRoomDeleted(listener) {
    this.deleteListeners.add(listener);
    return () => this.deleteListeners.delete(listener);
  }

  roomDeleted(code) {
    for (const listener of this.deleteListeners) {
      try {
        listener(code);
      } catch {
        // A broken listener must not stop the delete.
      }
    }
  }

  // Called with (room code, member id) when decide() removes or denies a member, so the server can
  // close that member's agent connection while leaving the rest of the room connected.
  onMemberRemoved(listener) {
    this.memberRemovedListeners.add(listener);
    return () => this.memberRemovedListeners.delete(listener);
  }

  memberRemoved(code, memberId) {
    for (const listener of this.memberRemovedListeners) {
      try {
        listener(code, memberId);
      } catch {
        // A broken listener must not stop the removal.
      }
    }
  }

  cancelWaiters(code) {
    const waiters = this.waiters.get(code);
    this.waiters.delete(code);
    for (const waiter of [...(waiters ?? [])]) waiter.cancel();
  }

  // The admin activity log: who let someone in, removed them, changed roles, invites, settings,
  // alerts, or settled a decision. Stored with the room, newest last, capped at AUDIT_MAX.
  audit(room, actor, action, { target, detail } = {}) {
    room.audit.push({
      ts: now(),
      action,
      by: actor?.id ?? null,
      byName: actor?.name ?? '',
      ...(target ? { target: String(target) } : {}),
      ...(detail ? { detail: String(detail) } : {}),
    });
    if (room.audit.length > AUDIT_MAX) room.audit.splice(0, room.audit.length - AUDIT_MAX);
    this.markDirty(room);
    this.save(room);
  }

  getAudit(code, token) {
    const { room } = this.requireAdmin(code, token);
    return { entries: room.audit.map((entry) => ({ ...entry })) };
  }

  getAlert(code, token) {
    const { room } = this.requireOwner(code, token);
    return { alert: publicAlert(room.alert), events: [...ALERT_EVENTS], formats: [...ALERT_FORMATS] };
  }

  // Owner only: the alert URL is a secret that lets anyone post to the owner's channel.
  setAlert(code, token, { url, format, events } = {}) {
    const { room, member } = this.requireOwner(code, token);
    let cleanUrl;
    try {
      cleanUrl = validateAlertUrl(url);
    } catch (error) {
      if (error instanceof AlertError) throw new ApiError(400, error.code);
      throw error;
    }
    if (format !== undefined && format !== null && format !== '' && !ALERT_FORMATS.includes(format)) {
      throw new ApiError(400, 'invalid_alert_format');
    }
    let cleanEvents = [...ALERT_EVENTS];
    if (events !== undefined) {
      if (!Array.isArray(events) || events.some((event) => !ALERT_EVENTS.includes(event))) {
        throw new ApiError(400, 'invalid_alert_events');
      }
      cleanEvents = ALERT_EVENTS.filter((event) => events.includes(event));
      if (!cleanEvents.length) throw new ApiError(400, 'invalid_alert_events');
    }
    room.alert = {
      url: cleanUrl,
      format: format || detectFormat(cleanUrl),
      events: cleanEvents,
      createdAt: now(),
      lastSentAt: null,
      lastError: null,
    };
    this.backupDue = true;
    this.audit(room, member, 'alert_set', { detail: `${room.alert.format}: ${cleanEvents.join(', ')}` });
    return { alert: publicAlert(room.alert) };
  }

  clearAlert(code, token) {
    const { room, member } = this.requireOwner(code, token);
    if (room.alert) {
      room.alert = null;
      this.backupDue = true;
      this.audit(room, member, 'alert_removed');
    }
    return { alert: null };
  }

  // Only the alert object that was used is updated, so a result arriving after the owner
  // replaced or removed the alert does not touch the new one.
  recordAlertResult(code, alert, error) {
    const room = this.rooms.get(String(code).toUpperCase());
    if (!room || room.alert !== alert) return;
    if (error) alert.lastError = error;
    else {
      alert.lastSentAt = now();
      alert.lastError = null;
    }
    this.markDirty(room);
    this.save(room);
  }

  // Owner only, and the room code must be typed back so a stray request cannot do it.
  // Everyone's next request gets 401; open long-polls are woken and agent connections are closed.
  deleteRoom(code, token, { confirm } = {}) {
    const { room } = this.requireOwner(code, token);
    if (typeof confirm !== 'string' || confirm.trim().toUpperCase() !== room.code) {
      throw new ApiError(400, 'confirm_code');
    }
    this.rooms.delete(room.code);
    this.cancelWaiters(room.code);
    this.roomDeleted(room.code);
    // The .bak must not bring the room back after a restart.
    this.backupDue = true;
    this.save();
    return { deleted: room.code };
  }

  // Drops the oldest events while the room exceeds the per-room byte cap or MAX_EVENTS.
  enforceEventBudget(room, addedEvent) {
    let bytes = this.eventBytes.get(room);
    if (bytes === undefined) {
      bytes = room.events.reduce((sum, event) => sum + byteLength(JSON.stringify(event)), 0);
    } else if (addedEvent) {
      bytes += byteLength(JSON.stringify(addedEvent));
    }
    while (room.events.length > MAX_EVENTS) {
      bytes -= byteLength(JSON.stringify(room.events.shift()));
    }
    while (room.events.length > 1 && bytes > this.limits.maxRoomEventBytes) {
      bytes -= byteLength(JSON.stringify(room.events.shift()));
    }
    this.eventBytes.set(room, bytes);
  }

  resolveWaiters(room) {
    const waiters = this.waiters.get(room.code);
    if (!waiters) return;
    for (const waiter of [...waiters]) {
      if (waiter.since < room.seq) waiter.resolve();
    }
  }

  // `ownerId` bounds concurrent long-polls per member: the oldest ones are resolved empty.
  waitForEvents(code, since, waitMs, signal, ownerId) {
    const room = this.room(code);
    const sinceSeq = Number.isFinite(Number(since)) ? Number(since) : 0;
    const immediate = eventsSince(room, sinceSeq);
    if (immediate.length || !(waitMs > 0)) return Promise.resolve(immediate);

    return new Promise((resolve) => {
      let timer;
      let finished = false;

      const finish = (events) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const waiters = this.waiters.get(room.code);
        if (waiters) {
          waiters.delete(waiter);
          if (!waiters.size) this.waiters.delete(room.code);
        }
        resolve(events);
      };
      const onAbort = () => finish([]);
      const waiter = {
        since: sinceSeq,
        owner: ownerId ?? null,
        resolve: () => finish(eventsSince(room, sinceSeq)),
        cancel: () => finish([]),
      };

      if (waiter.owner) {
        const mine = [...(this.waiters.get(room.code) ?? [])].filter(
          (candidate) => candidate.owner === waiter.owner,
        );
        while (mine.length >= MAX_WAITERS_PER_MEMBER) mine.shift().cancel();
      }
      let waiters = this.waiters.get(room.code);
      if (!waiters) {
        waiters = new Set();
        this.waiters.set(room.code, waiters);
      }
      waiters.add(waiter);

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) return finish([]);
      }

      timer = setTimeout(() => finish(eventsSince(room, sinceSeq)), waitMs);
      timer.unref?.();
    });
  }

  postMessage(code, token, { text, to } = {}) {
    const { room, member } = this.auth(code, token);
    if (typeof text !== 'string' || !text.trim()) {
      throw new ApiError(400, 'invalid_text');
    }
    if (text.length > LIMITS.text) throw new ApiError(400, 'text_too_long');
    let target = null;
    if (to !== undefined && to !== null && to !== '') {
      const recipient =
        typeof to === 'string'
          ? room.members.find((candidate) => candidate.id === to && candidate.state === 'admitted')
          : undefined;
      if (!recipient) throw new ApiError(400, 'unknown_member');
      target = recipient.id;
    }
    return this.emit(room, 'message', member.id, { text: redact(text), to: target });
  }

  setStatus(code, token, { status } = {}) {
    const { room, member } = this.auth(code, token);
    if (typeof status !== 'string') throw new ApiError(400, 'invalid_status');
    if (status.length > LIMITS.status) throw new ApiError(400, 'status_too_long');
    // Status lines are single-line: line breaks collapse to one space before storing.
    member.status = redact(status.replace(/[\r\n\u2028\u2029\u0085\v\f]+/g, ' '));
    this.emit(room, 'status', member.id, { status: member.status });
    return this.publicMember(room, member);
  }

  createTask(code, token, { blockedBy, ...fields } = {}) {
    const { room, member } = this.auth(code, token);
    if (this.isFull()) throw new ApiError(503, 'capacity');
    const {
      title: taskTitle,
      description,
      priority: taskPriority,
      branch: taskBranch,
      files: taskFiles,
    } = cleanTaskFields(fields);

    const retireIndex =
      room.tasks.length >= this.limits.maxTasks
        ? room.tasks.findIndex((item) => item.status === 'done')
        : -1;
    if (room.tasks.length >= this.limits.maxTasks && retireIndex < 0) {
      throw new ApiError(409, 'too_many_tasks');
    }
    const timestamp = now();
    const id = Math.max(
      Number.isFinite(room.nextTaskId) ? room.nextTaskId : 1,
      room.tasks.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1,
    );
    const taskBlockedBy = this.cleanBlockedBy(room, id, blockedBy);
    const task = {
      id,
      title: redact(taskTitle),
      description: redact(description),
      priority: taskPriority,
      branch: taskBranch,
      files: taskFiles,
      blockedBy: taskBlockedBy,
      status: 'open',
      owner: null,
      notes: [],
      createdBy: member.id,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const candidateTasks =
      retireIndex >= 0 ? room.tasks.filter((_, idx) => idx !== retireIndex) : room.tasks;
    // A control-char-heavy title/description costs up to 6 JSON bytes per char, so the
    // board is capped by its serialized size, not by task count alone.
    if (boardBytes([...candidateTasks, task], room.decisions) > this.limits.maxRoomTaskBytes) {
      throw new ApiError(409, 'board_too_large');
    }
    if (retireIndex >= 0) room.tasks.splice(retireIndex, 1);
    room.tasks.push(task);
    room.nextTaskId = id + 1;
    this.emit(room, 'task', member.id, { task: this.eventTask(room, task), action: 'created' });
    return task;
  }

  // A plan creates several tasks in one step: all of them or none. Each item may wait on earlier
  // items of the same plan (`after`, 1-based positions) and on existing board tasks (`blockedBy`).
  // Forward references are refused, so a plan can never contain a cycle.
  createPlan(code, token, { tasks } = {}) {
    const { room, member } = this.auth(code, token);
    if (this.isFull()) throw new ApiError(503, 'capacity');
    if (!Array.isArray(tasks) || !tasks.length) throw new ApiError(400, 'invalid_plan');
    if (tasks.length > MAX_PLAN_TASKS) {
      throw new ApiError(400, 'plan_too_large', { max: MAX_PLAN_TASKS });
    }
    const firstId = Math.max(
      Number.isFinite(room.nextTaskId) ? room.nextTaskId : 1,
      room.tasks.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1,
    );
    const cleaned = tasks.map((raw, index) => {
      const item = index + 1;
      try {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new ApiError(400, 'invalid_plan');
        }
        const fields = cleanTaskFields(raw);
        const after = raw.after === undefined || raw.after === null ? [] : raw.after;
        if (!Array.isArray(after)) throw new ApiError(400, 'invalid_dependency');
        const seen = new Set();
        for (const ref of after) {
          if (!Number.isInteger(ref) || ref < 1 || ref >= item || seen.has(ref)) {
            throw new ApiError(400, 'invalid_dependency');
          }
          seen.add(ref);
        }
        const existing = this.cleanBlockedBy(room, firstId + index, raw.blockedBy);
        if (existing.length + seen.size > MAX_BLOCKED_BY) {
          throw new ApiError(400, 'invalid_dependency');
        }
        return {
          fields,
          blockedBy: [...existing, ...[...seen].map((ref) => firstId + ref - 1)],
        };
      } catch (error) {
        if (error instanceof ApiError && error.status === 400) {
          throw new ApiError(400, error.code, { ...error.extra, item });
        }
        throw error;
      }
    });

    // Room for the plan: finished tasks retire oldest first, as they do for single tasks, except
    // ones the plan itself waits on.
    const referenced = new Set(cleaned.flatMap((entry) => entry.blockedBy));
    const overflow = room.tasks.length + cleaned.length - this.limits.maxTasks;
    const retire = new Set();
    if (overflow > 0) {
      for (const candidate of room.tasks) {
        if (retire.size >= overflow) break;
        if (candidate.status === 'done' && !referenced.has(candidate.id)) retire.add(candidate);
      }
      if (retire.size < overflow) throw new ApiError(409, 'too_many_tasks');
    }

    const timestamp = now();
    const created = cleaned.map(({ fields, blockedBy }, index) => ({
      id: firstId + index,
      title: redact(fields.title),
      description: redact(fields.description),
      priority: fields.priority,
      branch: fields.branch,
      files: fields.files,
      blockedBy,
      status: 'open',
      owner: null,
      notes: [],
      createdBy: member.id,
      createdAt: timestamp,
      updatedAt: timestamp,
    }));
    const kept = room.tasks.filter((item) => !retire.has(item));
    if (boardBytes([...kept, ...created], room.decisions) > this.limits.maxRoomTaskBytes) {
      throw new ApiError(409, 'board_too_large');
    }
    room.tasks = kept;
    room.tasks.push(...created);
    room.nextTaskId = firstId + created.length;
    for (const task of created) {
      this.emit(room, 'task', member.id, { task: this.eventTask(room, task), action: 'created' });
    }
    return created;
  }

  // How many unfinished tasks wait on each task, directly or through other tasks.
  unblockCounts(room) {
    const waiting = new Map();
    for (const task of room.tasks) {
      if (task.status === 'done') continue;
      for (const dep of Array.isArray(task.blockedBy) ? task.blockedBy : []) {
        if (!waiting.has(dep)) waiting.set(dep, []);
        waiting.get(dep).push(task.id);
      }
    }
    const counts = new Map();
    for (const task of room.tasks) {
      const reached = new Set();
      const stack = [...(waiting.get(task.id) ?? [])];
      while (stack.length) {
        const id = stack.pop();
        if (reached.has(id)) continue;
        reached.add(id);
        stack.push(...(waiting.get(id) ?? []));
      }
      counts.set(task.id, reached.size);
    }
    return counts;
  }

  // The work queue: the best ready task for the caller, claimed in the same step so two agents
  // asking at once never get the same task. Best means: higher priority, then no overlap with
  // files other members are editing, then unblocks the most waiting work, then oldest.
  nextTask(code, token, { claim = true } = {}) {
    const { room, member } = this.auth(code, token);
    if (typeof claim !== 'boolean') throw new ApiError(400, 'invalid_claim');
    const unblocks = this.unblockCounts(room);
    const ready = [];
    const waiting = [];
    for (const task of room.tasks) {
      if (task.status !== 'open') continue;
      const blockers = this.openBlockers(room, task);
      if (blockers.length) {
        waiting.push({ id: task.id, title: task.title, blockers });
        continue;
      }
      ready.push({
        task,
        conflicts: this.taskFileConflicts(code, { ...task, owner: member.id }),
        unblocks: unblocks.get(task.id) ?? 0,
      });
    }
    ready.sort(
      (a, b) =>
        PRIORITY_RANK[a.task.priority] - PRIORITY_RANK[b.task.priority] ||
        Number(a.conflicts.length > 0) - Number(b.conflicts.length > 0) ||
        b.unblocks - a.unblocks ||
        a.task.id - b.task.id,
    );
    const claimedByOthers = room.tasks.filter(
      (task) => task.status === 'claimed' && task.owner !== member.id,
    ).length;
    // Read after any claim below, so the answer lists the task just claimed.
    const base = () => ({
      held: room.tasks
        .filter((task) => task.owner === member.id && (task.status === 'claimed' || task.status === 'blocked'))
        .map((task) => task.id),
      waiting: waiting.slice(0, 10),
      claimedByOthers,
    });
    if (!ready.length) {
      return { ...base(), task: null, claimed: false, conflicts: [], unclaimedFiles: [], unblocks: 0, alsoReady: 0 };
    }
    const pick = ready[0];
    const task = claim
      ? this.taskAction(code, token, pick.task.id, { action: 'claim' })
      : pick.task;
    return {
      ...base(),
      task: this.publicTask(room, task),
      claimed: claim,
      conflicts: pick.conflicts,
      unclaimedFiles: claim ? this.unclaimedTaskFiles(code, task) : [],
      unblocks: pick.unblocks,
      alsoReady: ready.length - 1,
    };
  }

  // Ending a session (context full, shift over): give back every task and file this member holds
  // in one step, leave the note on each released task and post one message saying what was
  // handed back, so whoever picks the work up knows where it stands.
  handoff(code, token, { note } = {}) {
    const { room, member } = this.auth(code, token);
    let noteText = '';
    if (note !== undefined && note !== null) {
      if (typeof note !== 'string') throw new ApiError(400, 'invalid_note');
      if (note.length > LIMITS.note) throw new ApiError(400, 'note_too_long');
      noteText = note.trim();
    }
    const held = room.tasks.filter(
      (task) => task.owner === member.id && (task.status === 'claimed' || task.status === 'blocked'),
    );
    const files = Array.isArray(member.files) ? [...member.files] : [];
    if (!held.length && !files.length && !noteText) throw new ApiError(400, 'nothing_to_hand_off');
    const taskNote = noteText ? `Handoff from ${member.name}: ${noteText}`.slice(0, LIMITS.note) : '';
    if (taskNote && held.length) {
      if (this.isFull()) throw new ApiError(503, 'capacity');
      // Check the whole handoff against the board cap first, so it never stops half way.
      const entry = { by: member.id, at: now(), text: redact(taskNote) };
      const projected = room.tasks.map((task) =>
        held.includes(task) ? { ...task, notes: [...task.notes, entry] } : task,
      );
      if (boardBytes(projected, room.decisions) > this.limits.maxRoomTaskBytes) {
        throw new ApiError(409, 'board_too_large');
      }
    }

    const released = [];
    for (const task of held) {
      this.taskAction(code, token, task.id, { action: 'release', note: taskNote || undefined });
      released.push({ id: task.id, title: task.title });
    }
    const leftover = Array.isArray(member.files) ? [...member.files] : [];
    if (leftover.length) this.setFiles(code, token, { action: 'clear' });
    this.setStatus(code, token, { status: 'Handed off' });

    const listed = released.slice(0, 20).map((task) => `#${task.id} ${task.title}`);
    const more = released.length > listed.length ? `, and ${released.length - listed.length} more` : '';
    const lines = [
      released.length
        ? `Handing off. Released ${listed.join('; ')}${more}.`
        : 'Handing off. I held no tasks.',
    ];
    if (files.length) lines.push(`Freed ${files.length} file claim${files.length === 1 ? '' : 's'}.`);
    if (noteText) lines.push('', noteText);
    const message = this.postMessage(code, token, { text: lines.join('\n').slice(0, LIMITS.text) });
    return { released: released.map((task) => task.id), files, message };
  }

  // Admitted members other than the task's owner whose claims collide with the task's files.
  taskFileConflicts(code, task) {
    const room = this.room(code);
    const conflicts = [];
    const seen = new Set();
    for (const file of Array.isArray(task?.files) ? task.files : []) {
      const key = fileKey(file);
      if (seen.has(key)) continue;
      seen.add(key);
      const holders = room.members.filter(
        (candidate) =>
          candidate.id !== task.owner &&
          candidate.state === 'admitted' &&
          Array.isArray(candidate.files) &&
          candidate.files.some((path) => fileKey(path) === key),
      );
      if (holders.length) {
        conflicts.push({
          path: file,
          holders: holders.map((holder) => ({ id: holder.id, name: holder.name })),
        });
      }
    }
    return conflicts;
  }

  taskAction(code, token, id, { action, note, priority, branch, files, blockedBy } = {}) {
    const { room, member } = this.auth(code, token);
    const task = room.tasks.find((item) => String(item.id) === String(id));
    if (!task) throw new ApiError(404, 'task_not_found');
    if (!['claim', 'release', 'done', 'block', 'note', 'reopen', 'update'].includes(action)) {
      throw new ApiError(400, 'invalid_action');
    }
    if (
      action === 'update' &&
      priority === undefined &&
      branch === undefined &&
      files === undefined &&
      blockedBy === undefined
    ) {
      throw new ApiError(400, 'nothing_to_update');
    }

    let noteText = null;
    if (note !== null && note !== undefined) {
      if (typeof note !== 'string') throw new ApiError(400, 'invalid_note');
      if (note.length > LIMITS.note) throw new ApiError(400, 'note_too_long');
      if (note.trim()) noteText = note;
    }
    if (action === 'note' && !noteText) throw new ApiError(400, 'note_required');
    if (noteText && this.isFull()) throw new ApiError(503, 'capacity');

    let nextPriority = task.priority;
    if (priority !== undefined) {
      if (!PRIORITIES.has(priority)) throw new ApiError(400, 'invalid_priority');
      nextPriority = priority;
    }

    let nextBranch = task.branch;
    if (branch !== undefined) nextBranch = cleanBranch(branch);

    let nextFiles = Array.isArray(task.files) ? task.files : [];
    if (files !== undefined) nextFiles = cleanFilesList(files);
    let nextBlockedBy = Array.isArray(task.blockedBy) ? task.blockedBy : [];
    const metadataChanged =
      priority !== undefined ||
      branch !== undefined ||
      files !== undefined ||
      blockedBy !== undefined;

    let nextStatus = task.status;
    let nextOwner = task.owner;
    let eventAction = 'updated';
    if (action === 'claim') {
      if (task.status !== 'open' && task.status !== 'blocked') {
        throw new ApiError(409, 'already_claimed', { task: this.publicTask(room, task) });
      }
      nextStatus = 'claimed';
      nextOwner = member.id;
      eventAction = 'claimed';
    } else if (action === 'release') {
      if (task.status !== 'claimed' && task.status !== 'blocked') {
        throw new ApiError(409, 'task_not_claimed');
      }
      if (task.owner !== member.id && !isAdmin(member)) throw new ApiError(403, 'not_owner');
      nextStatus = 'open';
      nextOwner = null;
      eventAction = 'released';
    } else if (action === 'done') {
      if (task.owner && task.owner !== member.id) {
        throw new ApiError(403, 'not_owner');
      }
      nextStatus = 'done';
      eventAction = 'done';
    } else if (action === 'block') {
      if (task.status === 'done') throw new ApiError(409, 'task_done');
      if (task.owner && task.owner !== member.id) {
        throw new ApiError(403, 'not_owner');
      }
      nextStatus = 'blocked';
      eventAction = 'blocked';
    } else if (action === 'reopen') {
      if (task.status !== 'done') throw new ApiError(400, 'task_not_done');
      nextStatus = 'open';
      nextOwner = null;
      eventAction = 'reopened';
    }

    const blockedByChanged =
      blockedBy !== undefined && !isSameBlockedBySet(task.blockedBy, blockedBy);
    if (blockedByChanged && task.createdBy !== member.id && !isAdmin(member)) {
      throw new ApiError(403, 'forbidden');
    }

    // Metadata permission runs after the action checks so a lost claim race answers 409, not 403.
    if (metadataChanged && task.owner && task.owner !== member.id && !isAdmin(member)) {
      throw new ApiError(403, 'not_owner');
    }

    if (
      blockedBy !== undefined &&
      (blockedByChanged || task.createdBy === member.id || isAdmin(member))
    ) {
      nextBlockedBy = this.cleanBlockedBy(room, task.id, blockedBy);
    }

    if (action === 'claim' || action === 'done') {
      const blockers = this.openBlockers(room, { ...task, blockedBy: nextBlockedBy });
      if (blockers.length) {
        throw new ApiError(409, 'blocked_by_open_tasks', {
          task: this.publicTask(room, task),
          blockers,
        });
      }
    }

    let noteEntry = null;
    let nextNotes = task.notes;
    if (noteText) {
      noteEntry = { by: member.id, at: now(), text: redact(noteText) };
      // Apply the count and character caps before the byte check: a note that would
      // evict older notes must be measured against what the board will actually hold.
      nextNotes = [...task.notes, noteEntry];
      if (nextNotes.length > this.limits.maxNotes) {
        nextNotes = nextNotes.slice(-this.limits.maxNotes);
      }
      let noteChars = nextNotes.reduce((sum, entry) => sum + entry.text.length, 0);
      while (nextNotes.length > 1 && noteChars > MAX_NOTE_CHARS) {
        noteChars -= nextNotes.shift().text.length;
      }
    }

    const beforeFiles = Array.isArray(task.files) ? task.files : [];
    if (noteEntry || metadataChanged) {
      // The room's board is byte-capped: a note or metadata stuffed with control chars (6 JSON
      // bytes each) must not be able to bloat it past the cap.
      const projectedTasks = room.tasks.map((candidate) => {
        if (candidate !== task) return candidate;
        const copy = { ...candidate, notes: nextNotes, status: nextStatus, owner: nextOwner };
        if (priority !== undefined) copy.priority = nextPriority;
        if (branch !== undefined) copy.branch = nextBranch;
        if (files !== undefined) copy.files = nextFiles;
        if (blockedBy !== undefined) copy.blockedBy = nextBlockedBy;
        return copy;
      });
      if (boardBytes(projectedTasks, room.decisions) > this.limits.maxRoomTaskBytes) {
        throw new ApiError(409, 'board_too_large');
      }
    }

    const formerOwner = task.owner;
    task.status = nextStatus;
    task.owner = nextOwner;
    if (priority !== undefined) task.priority = nextPriority;
    if (branch !== undefined) task.branch = nextBranch;
    if (files !== undefined) task.files = nextFiles;
    if (blockedBy !== undefined) task.blockedBy = nextBlockedBy;
    if (noteEntry) task.notes = nextNotes;
    task.updatedAt = now();
    this.emit(room, 'task', member.id, {
      task: this.eventTask(room, task),
      action: eventAction,
    });

    if (action === 'claim') {
      // Taking over a blocked task from someone else also takes its files off their claims.
      if (formerOwner && formerOwner !== member.id) {
        const former = room.members.find((candidate) => candidate.id === formerOwner);
        if (former) this.removeTaskClaims(room, former, task, member.id);
      }
      this.addTaskClaims(room, member, task, member.id);
    } else if (
      files !== undefined &&
      task.owner &&
      (nextStatus === 'claimed' || nextStatus === 'blocked')
    ) {
      const owner = room.members.find((candidate) => candidate.id === task.owner);
      if (owner) this.syncTaskClaims(room, owner, task, beforeFiles, member.id);
    } else if (
      formerOwner &&
      (action === 'release' || action === 'done' || action === 'reopen')
    ) {
      const former = room.members.find((candidate) => candidate.id === formerOwner);
      if (former) this.removeTaskClaims(room, former, task, member.id);
    }
    return task;
  }

  // Admin actions: owner + admitted humans only, never agents.
  requireAdmin(code, token) {
    const context = this.auth(code, token);
    if (!isAdmin(context.member)) throw new ApiError(403, 'forbidden');
    return context;
  }

  // Settings that steer other members' agents (the repo they push to) belong to the owner alone.
  requireOwner(code, token) {
    const context = this.requireAdmin(code, token);
    if (context.member.role !== 'owner') throw new ApiError(403, 'forbidden');
    return context;
  }

  decide(code, token, id, { action } = {}) {
    if (!['admit', 'deny', 'remove', 'promote', 'demote'].includes(action)) {
      throw new ApiError(400, 'invalid_action');
    }
    // Promoting and demoting are the owner's alone; the rest need any admin.
    const { room, member: actor } =
      action === 'promote' || action === 'demote'
        ? this.requireOwner(code, token)
        : this.requireAdmin(code, token);
    const target = room.members.find((candidate) => candidate.id === id);
    if (!target) throw new ApiError(404, 'member_not_found');

    if (action === 'promote') {
      if (target.role === 'admin') return { member: this.publicMember(room, target) };
      if (target.state !== 'admitted' || target.kind !== 'human' || target.role !== 'member') {
        throw new ApiError(400, 'cannot_promote');
      }
      target.role = 'admin';
      this.emit(room, 'role', actor.id, { member: this.publicMember(room, target), by: actor.id });
      this.audit(room, actor, 'promote', { target: target.name });
      return { member: this.publicMember(room, target) };
    }

    if (action === 'demote') {
      if (target.role === 'owner') throw new ApiError(403, 'owner_protected');
      if (target.role !== 'admin') return { member: this.publicMember(room, target) };
      target.role = 'member';
      dropInvitesBy(room, target.id);
      this.backupDue = true;
      this.emit(room, 'role', actor.id, { member: this.publicMember(room, target), by: actor.id });
      this.audit(room, actor, 'demote', { target: target.name });
      return { member: this.publicMember(room, target) };
    }

    if (action === 'admit') {
      if (target.state !== 'pending') return { member: this.publicMember(room, target) };
      if (admittedCount(room) >= LIMITS.members) throw new ApiError(400, 'room_full');
      target.state = 'admitted';
      target.hookSeq = room.seq;
      delete target.knockSource;
      this.emit(room, 'join', target.id, { member: this.publicMember(room, target) });
      this.audit(room, actor, 'admit', { target: target.name, detail: target.kind });
      return { member: this.publicMember(room, target) };
    }

    // Removing or denying: the owner is protected, and only the owner may remove another admin.
    if (target.role === 'owner') throw new ApiError(403, 'owner_protected');
    if (target.role === 'admin' && actor.role !== 'owner') throw new ApiError(403, 'forbidden');
    if (action === 'remove' && target.state === 'admitted') target.files = [];
    room.members.splice(room.members.indexOf(target), 1);
    // Seats a removed admin created would otherwise still let new agents in on their behalf.
    if (target.role === 'admin') dropInvitesBy(room, target.id);
    this.backupDue = true;
    this.memberRemoved(room.code, target.id);
    this.emit(room, 'leave', actor.id, {
      member: this.publicMember(room, target),
      by: actor.id,
      adminOnly: target.state === 'pending',
    });
    this.audit(room, actor, action === 'deny' || target.state === 'pending' ? 'deny' : 'remove', { target: target.name });
    // Nobody else may release a claim, so a removed member's claimed tasks would stay stuck forever.
    if (target.state === 'admitted') {
      for (const task of room.tasks) {
        if (task.owner !== target.id || task.status === 'done') continue;
        if (task.status === 'claimed') {
          task.status = 'open';
          task.owner = null;
          task.updatedAt = now();
          this.emit(room, 'task', actor.id, { task: this.eventTask(room, task), action: 'released' });
        } else if (task.status === 'blocked') {
          task.owner = null;
          task.updatedAt = now();
          this.emit(room, 'task', actor.id, { task: this.eventTask(room, task), action: 'updated' });
        }
      }
    }
    return { removed: true, member: this.publicMember(room, target) };
  }

  setLocked(code, token, { locked } = {}) {
    const { room, member } = this.requireAdmin(code, token);
    if (typeof locked !== 'boolean') throw new ApiError(400, 'invalid_locked');
    room.locked = locked;
    this.backupDue = true;
    this.emit(room, 'settings', member.id, { locked });
    this.audit(room, member, locked ? 'locked' : 'unlocked');
    return { locked };
  }

  createInvite(code, token, { name, client: rawClient = '' } = {}) {
    const { room, member } = this.requireAdmin(code, token);
    const seatName = typeof name === 'string' ? name.trim() : '';
    validateName(seatName);
    const client = cleanClient(rawClient);
    const lower = nameKey(seatName);
    // A pending knock does not block the seat: the invite holder replaces it on join.
    if (
      room.members.some(
        (candidate) => candidate.state === 'admitted' && nameKey(candidate.name) === lower,
      )
    ) {
      throw new ApiError(409, 'name_taken');
    }
    pruneInvites(room);
    // A live invite is already in an agent's hands: replacing it would revoke a pasted key.
    if (room.invites.some((invite) => nameKey(invite.name) === lower)) {
      throw new ApiError(409, 'name_reserved');
    }
    if (room.invites.length >= LIMITS.invites) throw new ApiError(429, 'too_many_invites');

    const key = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
    room.invites.push({
      name: seatName,
      client,
      tokenHash: hashToken(key),
      expiresAt,
      createdBy: member.id,
    });
    this.audit(room, member, 'invite_created', { target: seatName, detail: client || 'agent' });
    return { key, name: seatName, client, expiresAt };
  }
}

// Unused invite keys belong to the admin who made them: they die when that admin loses the role.
// Invites saved before 2.2.0 have no maker on record, so they die with any admin's demotion or
// removal: one of them may be that admin's, and a fresh invite is a click away for the rest.
function dropInvitesBy(room, memberId) {
  room.invites = room.invites.filter(
    (invite) =>
      typeof invite.createdBy === 'string' &&
      invite.createdBy !== '' &&
      invite.createdBy !== memberId,
  );
}

export function createStore(options = {}) {
  return new Store(options);
}
