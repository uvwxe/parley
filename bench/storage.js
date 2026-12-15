// Measures what the single-JSON-file store costs at a given size.
//   node bench/storage.js [rooms] [messagesPerRoom] [tasksPerRoom]
// Prints file size, a full cold write, a write after one room changes (the common case),
// startup load time, and heap use. Runs in a temp dir and deletes it afterwards.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/store.js';

const rooms = Number(process.argv[2] ?? 100);
const messages = Number(process.argv[3] ?? 500);
const tasks = Number(process.argv[4] ?? 50);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-bench-'));
const dataFile = path.join(dir, 'rooms.json');
const text = 'Refactored the session cache; tests pass locally. Next: wire the retry path into the bridge. '.repeat(2);

const time = (fn) => {
  const start = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - start) / 1e6;
};

try {
  const store = createStore({ dataFile, limits: { maxRooms: rooms + 10, maxTasks: Math.max(200, tasks) } });
  const handles = [];
  for (let r = 0; r < rooms; r += 1) {
    const created = store.createRoom({ name: `room ${r}` });
    const owner = store.join(created.code, { name: 'host', kind: 'human', token: created.ownerKey });
    for (let i = 0; i < messages; i += 1) store.postMessage(created.code, owner.token, { text });
    for (let i = 0; i < tasks; i += 1) store.createTask(created.code, owner.token, { title: `task ${i}`, description: text });
    handles.push({ code: created.code, token: owner.token });
  }

  const cold = time(() => store.flush());
  const bytes = fs.statSync(dataFile).size;
  const hot = [];
  for (let i = 0; i < 20; i += 1) {
    const { code, token } = handles[i % handles.length];
    store.postMessage(code, token, { text: 'one more' });
    hot.push(time(() => store.flush()));
  }
  hot.sort((a, b) => a - b);
  store.close();

  let reloaded;
  const load = time(() => {
    reloaded = createStore({ dataFile, limits: { maxRooms: rooms + 10 } });
  });
  reloaded.close();

  const mb = (n) => (n / 1024 / 1024).toFixed(1);
  console.log(
    JSON.stringify({
      rooms,
      messagesPerRoom: messages,
      tasksPerRoom: tasks,
      fileMB: Number(mb(bytes)),
      coldWriteMs: Math.round(cold),
      oneRoomChangedWriteMs: { median: Math.round(hot[10]), max: Math.round(hot.at(-1)) },
      startupLoadMs: Math.round(load),
      heapMB: Number(mb(process.memoryUsage().heapUsed)),
    }),
  );
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
