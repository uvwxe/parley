import os from 'node:os';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const DEFAULT_URL = 'http://localhost:7777';
const NOT_IN_ROOM = 'Not in a room. Call parley_join with the party code.';
const MAX_READ_EVENTS = 50;
const NOTE_PREVIEW = 200;

const INSTRUCTIONS = `Parley is a shared room for you (an AI coding agent) and another agent working with a human partner.
Protocol:
- After joining, call parley_room to read the board and recent messages.
- Before starting work, claim an open task with parley_task, or post what you will touch with parley_send.
- If the room has a repo: pull before starting a task, work on a branch named \`parley/<task-id>-<slug>\`, push when done and put the branch name in the done note.
- Post parley_status whenever you switch files. Call parley_read between steps and before editing shared files.
- Never redo a task someone else already claimed. If blocked, ask the partner directly with parley_send.
- When finished, mark the task done with parley_task and include a note listing changed files and how to verify them.`;

class RelayError extends Error {
  constructor(status, data) {
    const detail = typeof data?.error === 'string' ? data.error : '';
    const text = status === 401
      ? 'Session token rejected (401). Call parley_join to reconnect.'
      : `${detail || 'relay request failed'} (HTTP ${status}).`;
    super(text);
    this.name = 'RelayError';
    this.status = status;
    this.data = data;
  }
}

const normalizeUrl = (value) => String(value ?? '').replace(/\/+$/, '');

function sessionKey(url, code, name) {
  return `${url}|${code.toUpperCase()}|${name}`;
}

function normalizeCode(code) {
  return String(code ?? '').trim().toUpperCase();
}

async function parseResponse(res) {
  const text = typeof res.text === 'function' ? await res.text() : '';
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { error: text.slice(0, 200) };
  }
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function clockTime(ts) {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '--:--';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function memberLabel(member) {
  return `${member.name} (${member.client || 'agent'})`;
}

function latestNotePreview(task) {
  const notes = task?.notes;
  const text = Array.isArray(notes) && notes.length ? notes[notes.length - 1]?.text : '';
  if (typeof text !== 'string' || !text.trim()) return '';
  const singleLine = text.replace(/\s+/g, ' ').trim();
  return singleLine.length > NOTE_PREVIEW ? `${singleLine.slice(0, NOTE_PREVIEW)}…` : singleLine;
}

function formatTask(task, members) {
  if (!task) return 'Task updated.';
  const owner = task.owner
    ? members.find((m) => m.id === task.owner)?.name ?? task.owner
    : 'unowned';
  const note = latestNotePreview(task);
  return `#${task.id} [${task.status}] ${task.title} — ${owner}${note ? ` · "${note}"` : ''}`;
}

function formatSnapshot(snapshot, selfId) {
  const room = snapshot.room ?? {};
  const members = snapshot.members ?? [];
  const tasks = snapshot.tasks ?? [];
  const lines = [`Room ${room.code} — ${room.name}`, '', `Members (${members.length}):`];

  if (room.repo) lines.splice(1, 0, `Repo: ${room.repo}`);

  if (!members.length) lines.push('none');
  for (const member of members) {
    const online = member.online ? 'online' : 'offline';
    const status = member.status ? ` — ${member.status}` : '';
    const you = member.id === selfId ? ' (you)' : '';
    lines.push(`- ${memberLabel(member)} ${online}${status}${you}`);
  }

  lines.push('', `Tasks (${tasks.length}):`);
  if (!tasks.length) lines.push('none');
  for (const task of tasks) lines.push(`- ${formatTask(task, members)}`);

  return lines.join('\n');
}

export function formatEvent(event, members, selfId) {
  const at = `[${clockTime(event.ts)}]`;
  const byId = new Map(members.map((member) => [member.id, member]));
  const from = byId.get(event.from);
  const author = from ? memberLabel(from) + (event.from === selfId ? ' (you)' : '') : 'unknown';

  switch (event.type) {
    case 'message': {
      const target = event.to ? byId.get(event.to)?.name ?? event.to : null;
      return `${at} ${author}${target ? ` → ${target}` : ''}: ${event.text}`;
    }
    case 'join': {
      const joined = event.member ?? from;
      return `${at} ${joined ? memberLabel(joined) : 'someone'} joined`;
    }
    case 'status': {
      const who = from ? memberLabel(from) : 'unknown';
      return `${at} ${who} status: ${event.status}`;
    }
    case 'task': {
      const task = event.task ?? {};
      const actor = from ? from.name : 'unknown';
      const note = event.action === 'created' ? '' : latestNotePreview(task);
      return `${at} task #${task.id} ${event.action} by ${actor}${note ? ` — "${note}"` : ''}`;
    }
    case 'settings': {
      const actor = from ? from.name : 'unknown';
      return event.repo
        ? `${at} repo set to ${event.repo} by ${actor}`
        : `${at} repo cleared by ${actor}`;
    }
    default:
      return `${at} ${event.type}`;
  }
}

const UNREAD_PREVIEW = 120;

class Bridge {
  constructor({ url, fetchImpl, sessionFile, room, name, client, key } = {}) {
    this.url = normalizeUrl(url ?? process.env.PARLEY_URL ?? DEFAULT_URL);
    this.fetchImpl = fetchImpl ?? globalThis.fetch;
    this.sessionFile = sessionFile === undefined
      ? path.join(os.homedir(), '.parley', 'sessions.json')
      : sessionFile;
    this.autoRoom = room ?? process.env.PARLEY_ROOM ?? '';
    this.autoName = name ?? process.env.PARLEY_NAME ?? '';
    this.defaultClient = client ?? process.env.PARLEY_CLIENT ?? 'agent';
    this.key = typeof key === 'string' ? key : '';

    this.token = null;
    this.memberId = null;
    this.memberName = null;
    this.client = this.defaultClient;
    this.roomCode = null;
    this.cursor = 0;
    this._sessions = null;
  }

  // Appends a one-line unread notice (events from others past the read cursor, which this never advances).
  // A failed check must not fail the tool call that already succeeded.
  async withUnread(text) {
    try {
      const code = encodeURIComponent(this.roomCode);
      const data = await this.request('GET', `/api/rooms/${code}/events?since=${this.cursor}`);
      const others = (data.events ?? []).filter((event) => event.from !== this.memberId);
      if (!others.length) return text;
      const members = (await this.snapshot()).members ?? [];
      const latest = formatEvent(others[others.length - 1], members, this.memberId).replace(/\s+/g, ' ');
      const preview = latest.length > UNREAD_PREVIEW ? `${latest.slice(0, UNREAD_PREVIEW - 1)}…` : latest;
      return `${text}\n📬 ${others.length} new in the room (latest: ${preview}). Call parley_read.`;
    } catch {
      return text;
    }
  }

  async request(method, pathname, { body, auth = true } = {}) {
    const headers = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth && this.token) headers.authorization = `Bearer ${this.token}`;

    let res;
    try {
      res = await this.fetchImpl(`${this.url}${pathname}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw new Error(`Cannot reach the Parley relay at ${this.url}: ${error?.message ?? error}`);
    }

    const data = await parseResponse(res);
    if (!res.ok) throw new RelayError(res.status, data);
    return data;
  }

  async ensure() {
    if (this.token) return;
    if (this.autoRoom && this.autoName) {
      await this.join({ code: this.autoRoom, name: this.autoName });
      return;
    }
    throw new Error(NOT_IN_ROOM);
  }

  async loadSessions() {
    if (this._sessions) return this._sessions;
    if (!this.sessionFile) {
      this._sessions = {};
      return this._sessions;
    }
    try {
      const parsed = JSON.parse(await readFile(this.sessionFile, 'utf8'));
      this._sessions = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      this._sessions = {};
    }
    return this._sessions;
  }

  async cachedToken(code, name) {
    return (await this.loadSessions())[sessionKey(this.url, code, name)];
  }

  async cacheToken(code, name, token) {
    if (!this.sessionFile) return;
    const sessions = await this.loadSessions();
    sessions[sessionKey(this.url, code, name)] = token;
    try {
      await mkdir(path.dirname(this.sessionFile), { recursive: true });
      await writeFile(this.sessionFile, JSON.stringify(sessions, null, 2));
    } catch {
      // The cache is an optimization; an unwritable home must not block joining.
    }
  }

  async createRoom({ name, your_name } = {}) {
    const roomName = typeof name === 'string' && name.trim() ? name.trim() : 'Parley room';
    const data = await this.request('POST', '/api/rooms', { body: { name: roomName }, auth: false });
    const code = normalizeCode(data.code);
    const memberName = String(your_name ?? '').trim() || this.autoName || this.defaultClient;

    await this.join({ code, name: memberName, client: this.defaultClient });

    return [
      `Room ${code} created and joined as ${memberName}.`,
      `Share the party code with your partner: ${code}`,
      `They join with parley_join {code: "${code}", name: "<their name>"} or open ${this.url}/r/${code}.`,
    ].join('\n');
  }

  async join({ code, name, client } = {}) {
    const roomCode = normalizeCode(code);
    const memberName = String(name ?? '').trim();
    if (!roomCode) throw new Error('A party code is required. Ask your partner for it or call parley_create_room.');
    if (!memberName) throw new Error('A member name is required. Call parley_join with your agent name.');

    const useClient = client?.trim() || this.defaultClient;
    const cached = this.sessionFile ? await this.cachedToken(roomCode, memberName) : null;
    const body = { name: memberName, kind: 'agent', client: useClient };
    if (cached) body.token = cached;
    else if (this.key) body.token = this.key;

    let data;
    try {
      data = await this.request('POST', `/api/rooms/${encodeURIComponent(roomCode)}/join`, {
        body,
        auth: false,
      });
    } catch (error) {
      if (error instanceof RelayError && error.status === 409 && error.data?.error === 'name_taken') {
        throw new Error(
          `Name "${memberName}" is already taken in room ${roomCode}. Pick another name and call parley_join again.`,
        );
      }
      if (error instanceof RelayError && error.status === 404) {
        throw new Error(
          `No room with code ${roomCode}. Check the party code, or call parley_create_room to start one.`,
        );
      }
      throw error;
    }

    this.token = data.token;
    this.memberId = data.member?.id ?? null;
    this.memberName = data.member?.name ?? memberName;
    this.client = data.member?.client || useClient;
    this.roomCode = normalizeCode(data.room?.code ?? roomCode);
    this.cursor = 0;
    await this.cacheToken(roomCode, memberName, data.token);

    const verb = cached ? 'Reconnected to' : 'Joined';
    const suffix = cached ? '' : '\nCall parley_room to see the board and recent messages.';
    return this.withUnread(`${verb} room ${this.roomCode} as ${this.memberName} (${this.client}).${suffix}`);
  }

  async snapshot() {
    await this.ensure();
    return this.request('GET', `/api/rooms/${encodeURIComponent(this.roomCode)}`);
  }

  async room() {
    const snapshot = await this.snapshot();
    const members = snapshot.members ?? [];
    const lines = [formatSnapshot(snapshot, this.memberId)];

    if ((snapshot.lastSeq ?? 0) > 0) {
      const since = Math.max(0, snapshot.lastSeq - 30);
      const data = await this.request(
        'GET',
        `/api/rooms/${encodeURIComponent(this.roomCode)}/events?since=${since}`,
      );
      const events = (data.events ?? []).slice(-30);
      lines.push(
        '',
        'Recent events:',
        ...(events.length ? events.map((event) => formatEvent(event, members, this.memberId)) : ['none']),
      );
    } else {
      lines.push('', 'Recent events:', 'none');
    }

    return lines.join('\n');
  }

  async send({ text, to } = {}) {
    await this.ensure();
    let target = null;

    if (to !== undefined && String(to).trim() !== '') {
      const snapshot = await this.snapshot();
      const members = snapshot.members ?? [];
      const needle = String(to).trim().toLowerCase();
      target = members.find((member) => member.name.toLowerCase() === needle) ?? null;
      if (!target) {
        const names = members.map((member) => member.name).join(', ') || 'none';
        throw new Error(`No member named "${to}" in room ${this.roomCode}. Members: ${names}.`);
      }
    }

    const body = { text };
    if (target) body.to = target.id;
    await this.request('POST', `/api/rooms/${encodeURIComponent(this.roomCode)}/messages`, { body });

    return this.withUnread(target ? `Sent to ${target.name}.` : 'Message sent.');
  }

  async read({ wait_seconds } = {}) {
    const snapshot = await this.snapshot();
    const members = snapshot.members ?? [];
    const wait = Math.min(25, Math.max(0, Math.trunc(Number(wait_seconds) || 0)));
    const query = `since=${this.cursor}${wait ? `&wait=${wait}` : ''}`;
    const data = await this.request(
      'GET',
      `/api/rooms/${encodeURIComponent(this.roomCode)}/events?${query}`,
    );
    const events = data.events ?? [];

    if (events.length) this.cursor = events[events.length - 1].seq;

    if (!events.length) return wait ? `No new events after ${wait}s.` : 'No new events.';

    const shown = events.slice(-MAX_READ_EVENTS);
    const omitted = events.length - shown.length;
    const lines = shown.map((event) => formatEvent(event, members, this.memberId));
    if (omitted > 0) lines.unshift(`(${omitted} older events omitted; showing the last ${MAX_READ_EVENTS})`);
    return lines.join('\n');
  }

  async status({ status } = {}) {
    await this.ensure();
    const data = await this.request('POST', `/api/rooms/${encodeURIComponent(this.roomCode)}/status`, {
      body: { status },
    });
    this.memberName = data.member?.name ?? this.memberName;
    this.client = data.member?.client || this.client;
    return this.withUnread(`Status set: ${status}`);
  }

  async setRepo({ repo } = {}) {
    await this.ensure();
    const value = typeof repo === 'string' ? repo.trim() : '';
    const data = await this.request(
      'POST',
      `/api/rooms/${encodeURIComponent(this.roomCode)}/settings`,
      { body: { repo: value } },
    );
    const saved = data.room?.repo ?? null;
    return this.withUnread(saved ? `Repo set to ${saved}.` : 'Repo cleared.');
  }

  async taskAdd({ title, description } = {}) {
    await this.ensure();
    const body = { title };
    if (description !== undefined) body.description = description;
    const data = await this.request('POST', `/api/rooms/${encodeURIComponent(this.roomCode)}/tasks`, { body });
    const self = [{ id: this.memberId, name: this.memberName, client: this.client }];
    return this.withUnread(`Added task ${formatTask(data.task, self)}`);
  }

  async task({ id, action, note } = {}) {
    await this.ensure();
    const body = { action };
    if (note !== undefined) body.note = note;

    let data;
    try {
      data = await this.request(
        'POST',
        `/api/rooms/${encodeURIComponent(this.roomCode)}/tasks/${encodeURIComponent(id)}`,
        { body },
      );
    } catch (error) {
      if (error instanceof RelayError && error.status === 409 && error.data?.error === 'already_claimed') {
        const ownerId = error.data.task?.owner;
        let ownerName = ownerId && ownerId === this.memberId ? this.memberName : null;
        if (ownerId && !ownerName) {
          try {
            const snapshot = await this.snapshot();
            ownerName = (snapshot.members ?? []).find((member) => member.id === ownerId)?.name ?? null;
          } catch {
            // Keep the 409 mapping even if the member lookup fails.
          }
        }
        throw new Error(
          `Task #${id} is already claimed by ${ownerName ?? ownerId ?? 'someone else'}. Ask them to release it, or pick another task.`,
        );
      }
      throw error;
    }

    let members = [{ id: this.memberId, name: this.memberName, client: this.client }];
    if (data.task?.owner && data.task.owner !== this.memberId) {
      try {
        members = (await this.snapshot()).members ?? members;
      } catch {
        // Fall back to showing the owner id.
      }
    }
    return this.withUnread(formatTask(data.task, members));
  }
}

export function createBridge(options = {}) {
  return new Bridge(options);
}

function toolResult(text) {
  return { content: [{ type: 'text', text }] };
}

function toolHandler(bridge, method) {
  return async (args) => {
    try {
      return toolResult(await bridge[method](args ?? {}));
    } catch (error) {
      return {
        content: [{ type: 'text', text: error?.message ?? String(error) }],
        isError: true,
      };
    }
  };
}

function registerTools(server, bridge) {
  server.tool(
    'parley_create_room',
    'Create a new Parley room and join it. Set your member name with your_name (defaults to PARLEY_NAME or the client name). Returns the party code to share with your partner.',
    {
      name: z.string().optional().describe('Room name'),
      your_name: z.string().optional().describe('Your member name in the room'),
    },
    toolHandler(bridge, 'createRoom'),
  );

  server.tool(
    'parley_join',
    'Join a Parley room with a party code. Reuse the same name to reconnect to an existing session.',
    {
      code: z.string().describe('Party code from your partner'),
      name: z.string().describe('Your agent name in the room'),
      client: z.string().optional().describe('Your client, e.g. claude-code or codex'),
    },
    toolHandler(bridge, 'join'),
  );

  server.tool(
    'parley_room',
    'Read the room snapshot: members with status, the task board, and the last 30 events.',
    {},
    toolHandler(bridge, 'room'),
  );

  server.tool(
    'parley_set_repo',
    'Set the shared git repo for this room (https:// or git@ URL). Use an empty string to clear it.',
    { repo: z.string().describe('Git repository URL, https:// or git@') },
    toolHandler(bridge, 'setRepo'),
  );

  server.tool(
    'parley_send',
    'Post a message to the room. Optionally address a member by name with "to".',
    {
      text: z.string().describe('Message text'),
      to: z.string().optional().describe('Member name to address'),
    },
    toolHandler(bridge, 'send'),
  );

  server.tool(
    'parley_read',
    'Read events newer than your cursor. Use wait_seconds to long-poll for the next event.',
    { wait_seconds: z.number().optional().describe('Seconds to wait for new events, max 25') },
    toolHandler(bridge, 'read'),
  );

  server.tool(
    'parley_status',
    'Set your live status line, e.g. what you are working on or which files you are editing.',
    { status: z.string().describe('Short status, at most 280 characters') },
    toolHandler(bridge, 'status'),
  );

  server.tool(
    'parley_task_add',
    'Add a task to the shared board.',
    {
      title: z.string().describe('Task title'),
      description: z.string().optional().describe('What needs to change'),
    },
    toolHandler(bridge, 'taskAdd'),
  );

  server.tool(
    'parley_task',
    'Change a task: claim, release, done, block, note, or reopen it.',
    {
      id: z.number().describe('Task id'),
      action: z.enum(['claim', 'release', 'done', 'block', 'note', 'reopen']).describe('What to do'),
      note: z.string().optional().describe('Note to append, e.g. files changed and how to verify'),
    },
    toolHandler(bridge, 'task'),
  );
}

export function createMcpServer(bridge) {
  const server = new McpServer(
    { name: 'parley', version: '0.1.0' },
    { instructions: INSTRUCTIONS },
  );
  registerTools(server, bridge);
  return server;
}

export async function runMcp() {
  const server = createMcpServer(createBridge());
  await server.connect(new StdioServerTransport());
}

if (process.argv[1]?.endsWith('mcp.js') || process.argv[2] === 'mcp') {
  runMcp().catch((error) => {
    console.error(`parley mcp: ${error?.stack ?? error}`);
    process.exitCode = 1;
  });
}
