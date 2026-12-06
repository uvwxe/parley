import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_EVENTS = 2000;
const ONLINE_MS = 60_000;

const LIMITS = {
  name: 40,
  status: 280,
  text: 8000,
  title: 200,
  description: 4000,
  note: 4000,
  members: 20,
};

const now = () => new Date().toISOString();

export class ApiError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function publicMember(member) {
  return {
    id: member.id,
    name: member.name,
    kind: member.kind,
    client: member.client,
    status: member.status,
    joinedAt: member.joinedAt,
    lastSeen: member.lastSeen,
    online: Date.now() - Date.parse(member.lastSeen) < ONLINE_MS,
  };
}

function eventsSince(room, since) {
  return room.events.filter((event) => event.seq > since);
}

function normalizeRoom(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.code !== 'string') return null;
  const room = {
    code: raw.code.toUpperCase(),
    name: typeof raw.name === 'string' && raw.name ? raw.name : 'Untitled room',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now(),
    members: Array.isArray(raw.members)
      ? raw.members.filter((member) => member && typeof member.token === 'string')
      : [],
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
    events: Array.isArray(raw.events) ? raw.events.slice(-MAX_EVENTS) : [],
    seq: Number.isFinite(raw.seq) ? raw.seq : 0,
  };
  const lastEventSeq = room.events.reduce(
    (max, event) => Math.max(max, Number(event.seq) || 0),
    0,
  );
  room.seq = Math.max(room.seq, lastEventSeq);
  return room;
}

export class Store {
  constructor({ dataFile } = {}) {
    this.dataFile =
      dataFile || process.env.PARLEY_DATA || path.resolve('data', 'rooms.json');
    this.rooms = new Map();
    this.waiters = new Map();
    this.timer = null;
    this.load();
  }

  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.dataFile, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.error(`parley: cannot read ${this.dataFile}: ${error.message}`);
      }
      return;
    }

    try {
      const data = JSON.parse(raw);
      const rooms = Array.isArray(data) ? data : data && data.rooms;
      if (!Array.isArray(rooms)) return;
      for (const rawRoom of rooms) {
        const room = normalizeRoom(rawRoom);
        if (room) this.rooms.set(room.code, room);
      }
    } catch (error) {
      console.error(`parley: cannot parse ${this.dataFile}: ${error.message}`);
    }
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.write();
    }, 250);
    this.timer.unref?.();
  }

  write() {
    try {
      fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
      const tmp = `${this.dataFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ rooms: [...this.rooms.values()] }));
      fs.renameSync(tmp, this.dataFile);
    } catch (error) {
      console.error(`parley: cannot save rooms: ${error.message}`);
    }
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
  }

  room(code) {
    const room = this.rooms.get(String(code || '').toUpperCase());
    if (!room) throw new ApiError(404, 'room_not_found');
    return room;
  }

  newCode() {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      let code = '';
      for (const byte of crypto.randomBytes(6)) code += ALPHABET[byte & 31];
      if (!this.rooms.has(code)) return code;
    }
    throw new ApiError(500, 'could_not_create_room');
  }

  createRoom({ name } = {}) {
    const code = this.newCode();
    const room = {
      code,
      name: typeof name === 'string' && name.trim() ? name.trim() : 'Untitled room',
      createdAt: now(),
      members: [],
      tasks: [],
      events: [],
      seq: 0,
    };
    this.rooms.set(code, room);
    this.save();
    return { code, name: room.name };
  }

  join(code, { name, kind = 'agent', client = '', token } = {}) {
    const room = this.room(code);
    const memberName = typeof name === 'string' ? name.trim() : '';
    if (!memberName) throw new ApiError(400, 'invalid_name');
    if (memberName.length > LIMITS.name) throw new ApiError(400, 'name_too_long');
    if (kind !== 'agent' && kind !== 'human') throw new ApiError(400, 'invalid_kind');

    const suppliedToken = typeof token === 'string' && token ? token : '';
    const existing = room.members.find(
      (member) => member.name.toLowerCase() === memberName.toLowerCase(),
    );

    if (existing) {
      if (suppliedToken && existing.token === suppliedToken) {
        existing.lastSeen = now();
        if (typeof client === 'string' && client) existing.client = client;
        this.save();
        return this.joinResponse(room, existing);
      }
      throw new ApiError(409, 'name_taken');
    }

    if (suppliedToken) {
      if (!/^[a-f0-9]{32,64}$/.test(suppliedToken)) {
        throw new ApiError(400, 'bad_token');
      }
      if (room.members.some((member) => member.token === suppliedToken)) {
        throw new ApiError(409, 'token_in_use');
      }
    }

    if (room.members.length >= LIMITS.members) {
      throw new ApiError(400, 'room_full');
    }

    const timestamp = now();
    const member = {
      id: crypto.randomBytes(4).toString('hex'),
      name: memberName,
      kind,
      client: typeof client === 'string' ? client : '',
      token: suppliedToken || crypto.randomBytes(16).toString('hex'),
      joinedAt: timestamp,
      lastSeen: timestamp,
      status: '',
    };
    room.members.push(member);
    this.emit(room, 'join', member.id, { member: publicMember(member) });
    return this.joinResponse(room, member);
  }

  joinResponse(room, member) {
    return {
      member: publicMember(member),
      token: member.token,
      room: { code: room.code, name: room.name },
    };
  }

  auth(code, token) {
    const room = this.room(code);
    const member =
      typeof token === 'string' && token
        ? room.members.find((candidate) => candidate.token === token)
        : undefined;
    if (!member) throw new ApiError(401, 'unauthorized');
    member.lastSeen = now();
    this.save();
    return { room, member };
  }

  getRoom(code, token) {
    const { room } = this.auth(code, token);
    return {
      room: { code: room.code, name: room.name, createdAt: room.createdAt },
      members: room.members.map(publicMember),
      tasks: room.tasks,
      lastSeq: room.seq,
    };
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
    room.events.push(event);
    if (room.events.length > MAX_EVENTS) {
      room.events.splice(0, room.events.length - MAX_EVENTS);
    }
    this.resolveWaiters(room);
    this.save();
    return event;
  }

  resolveWaiters(room) {
    const waiters = this.waiters.get(room.code);
    if (!waiters) return;
    for (const waiter of [...waiters]) {
      if (waiter.since < room.seq) waiter.resolve();
    }
  }

  waitForEvents(code, since, waitMs, signal) {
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
        resolve: () => finish(eventsSince(room, sinceSeq)),
      };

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
    return this.emit(room, 'message', member.id, {
      text,
      to: typeof to === 'string' && to ? to : null,
    });
  }

  setStatus(code, token, { status } = {}) {
    const { room, member } = this.auth(code, token);
    if (typeof status !== 'string') throw new ApiError(400, 'invalid_status');
    if (status.length > LIMITS.status) throw new ApiError(400, 'status_too_long');
    member.status = status;
    this.emit(room, 'status', member.id, { status });
    return publicMember(member);
  }

  createTask(code, token, { title, description = '' } = {}) {
    const { room, member } = this.auth(code, token);
    const taskTitle = typeof title === 'string' ? title.trim() : '';
    if (!taskTitle) throw new ApiError(400, 'invalid_title');
    if (taskTitle.length > LIMITS.title) throw new ApiError(400, 'title_too_long');
    if (description === null || description === undefined) description = '';
    if (typeof description !== 'string') {
      throw new ApiError(400, 'invalid_description');
    }
    if (description.length > LIMITS.description) {
      throw new ApiError(400, 'description_too_long');
    }

    const timestamp = now();
    const task = {
      id: room.tasks.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1,
      title: taskTitle,
      description,
      status: 'open',
      owner: null,
      notes: [],
      createdBy: member.id,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    room.tasks.push(task);
    this.emit(room, 'task', member.id, { task: structuredClone(task), action: 'created' });
    return task;
  }

  taskAction(code, token, id, { action, note } = {}) {
    const { room, member } = this.auth(code, token);
    const task = room.tasks.find((item) => String(item.id) === String(id));
    if (!task) throw new ApiError(404, 'task_not_found');
    if (!['claim', 'release', 'done', 'block', 'note', 'reopen'].includes(action)) {
      throw new ApiError(400, 'invalid_action');
    }

    let noteText = null;
    if (note !== null && note !== undefined) {
      if (typeof note !== 'string') throw new ApiError(400, 'invalid_note');
      if (note.length > LIMITS.note) throw new ApiError(400, 'note_too_long');
      if (note.trim()) noteText = note;
    }
    if (action === 'note' && !noteText) throw new ApiError(400, 'note_required');

    let eventAction = 'updated';
    if (action === 'claim') {
      if (task.status !== 'open' && task.status !== 'blocked') {
        throw new ApiError(409, 'already_claimed', { task });
      }
      task.status = 'claimed';
      task.owner = member.id;
      eventAction = 'claimed';
    } else if (action === 'release') {
      if (task.owner !== member.id) throw new ApiError(403, 'not_owner');
      task.status = 'open';
      task.owner = null;
      eventAction = 'released';
    } else if (action === 'done') {
      if (task.owner && task.owner !== member.id) {
        throw new ApiError(403, 'not_owner');
      }
      task.status = 'done';
      eventAction = 'done';
    } else if (action === 'block') {
      if (task.owner && task.owner !== member.id) {
        throw new ApiError(403, 'not_owner');
      }
      task.status = 'blocked';
      eventAction = 'blocked';
    } else if (action === 'reopen') {
      if (task.status !== 'done') throw new ApiError(400, 'task_not_done');
      task.status = 'open';
      task.owner = null;
    }

    if (noteText) {
      task.notes.push({ by: member.id, at: now(), text: noteText });
    }
    task.updatedAt = now();
    this.emit(room, 'task', member.id, {
      task: structuredClone(task),
      action: eventAction,
    });
    return task;
  }
}

export function createStore(options = {}) {
  return new Store(options);
}
