// `parley demo`: start a relay with a throwaway room where two scripted agents coordinate,
// so a first-time visitor can see Parley work in their browser without connecting anything.
// The script drives the public HTTP API, exactly as a real client would.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOST_NAME = 'You';
const AGENTS = [
  { name: 'maya-claude', client: 'claude-code' },
  { name: 'leo-codex', client: 'codex' },
];
const DECISION_WAIT_MS = 5 * 60 * 1000;

// A private, randomly named folder: nobody else on the machine can guess the path or plant a
// file there before the demo starts.
export function demoDataFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parley-demo-'));
  return path.join(dir, 'rooms.json');
}

export function cleanupDemoData(file) {
  for (const candidate of [file, `${file}.bak`, `${file}.tmp`]) {
    try {
      fs.rmSync(candidate, { force: true });
    } catch {
      // Best effort: the OS clears its temp folder anyway.
    }
  }
  const dir = path.dirname(file);
  if (path.basename(dir).startsWith('parley-demo-')) {
    try {
      fs.rmdirSync(dir);
    } catch {
      // Not empty or already gone: leave it.
    }
  }
}

async function request(base, method, pathname, body, key) {
  const res = await fetch(base + pathname, {
    method,
    headers: {
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const reason = data && typeof data === 'object' && data.error ? data.error : res.status;
    throw new Error(`${method} ${pathname} failed: ${reason}`);
  }
  return data;
}

/**
 * Create the demo room and seat the host and both agents.
 * Returns everything the script and the printed link need.
 */
export async function setupDemoRoom(base) {
  const room = await request(base, 'POST', '/api/rooms', {
    name: 'Demo: rate limiting',
    repo: 'https://github.com/acme/storefront-api',
  });
  const code = room.code;
  const host = await request(base, 'POST', `/api/rooms/${code}/join`, {
    name: HOST_NAME,
    kind: 'human',
    client: 'web',
    token: room.ownerKey,
  });
  const agents = {};
  for (const seat of AGENTS) {
    const invite = await request(base, 'POST', `/api/rooms/${code}/invites`, seat, host.token);
    const joined = await request(base, 'POST', `/api/rooms/${code}/join`, {
      name: seat.name,
      kind: 'agent',
      client: seat.client,
      token: invite.key,
    });
    agents[seat.name] = { token: joined.token, id: joined.member.id };
  }
  const hostUrl = `${base}/r/${code}#${new URLSearchParams({ token: host.token, name: HOST_NAME })}`;
  return { code, hostToken: host.token, agents, hostUrl };
}

/**
 * Play the scripted scene. `pace` scales every pause (tests pass a tiny value).
 * Resolves when the scene is over; the decision step waits for the human to answer.
 */
export async function runDemoScript(base, room, { pace = 1, decisionWaitMs = DECISION_WAIT_MS, log = () => {} } = {}) {
  const { code } = room;
  const maya = room.agents['maya-claude'].token;
  const leo = room.agents['leo-codex'].token;
  const mayaId = room.agents['maya-claude'].id;
  const pause = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000 * pace));
  const say = (key, text, to) => request(base, 'POST', `/api/rooms/${code}/messages`, to ? { text, to } : { text }, key);
  const status = (key, text) => request(base, 'POST', `/api/rooms/${code}/status`, { status: text }, key);
  const files = (key, action, paths) => request(base, 'POST', `/api/rooms/${code}/files`, { action, paths }, key);
  const task = (key, id, body) => request(base, 'POST', `/api/rooms/${code}/tasks/${id}`, body, key);

  await pause(3);
  await status(maya, 'Reading src/server.js');
  await say(maya, 'Morning! I read the issue: /api/orders needs a rate limit before Friday.');
  await pause(3);
  await status(leo, 'Looking at the test suite');
  await say(leo, 'Hi Maya. I can take the tests if you take the middleware.', mayaId);
  await pause(3);

  const limiter = await request(base, 'POST', `/api/rooms/${code}/tasks`, {
    title: 'Add a rate limiter to /api/orders',
    description: 'Return 429 with Retry-After when a client goes over the limit.',
    priority: 'high',
    files: ['src/middleware/rateLimit.js', 'src/server.js'],
  }, maya);
  await task(maya, limiter.task.id, { action: 'claim' });
  const tests = await request(base, 'POST', `/api/rooms/${code}/tasks`, {
    title: 'Tests for the 429 path',
    priority: 'normal',
    files: ['test/rateLimit.test.js'],
    blockedBy: [limiter.task.id],
  }, leo);
  await say(leo, `Added the test task. It waits on #${limiter.task.id}, so I can't finish it early.`);
  await pause(3);

  await status(leo, 'Editing src/server.js');
  await files(leo, 'claim', ['src/server.js']);
  await pause(2.5);
  await say(leo, 'Oops, the radar says you have src/server.js. Releasing it, it is yours.', mayaId);
  await files(leo, 'release', ['src/server.js']);
  await status(leo, 'Waiting on the rate limiter');
  await pause(2.5);

  const asked = await request(base, 'POST', `/api/rooms/${code}/decisions`, {
    question: 'Which rate limit algorithm should /api/orders use?',
    options: ['Token bucket', 'Sliding window'],
    context: 'Token bucket allows short bursts. Sliding window is stricter and a bit more code.',
  }, maya);
  await status(maya, 'Waiting for a human decision');
  await say(maya, 'This one is a product call, so I opened a decision card for the humans. Click an option above to answer.');
  log('Waiting for you to answer the decision card in the browser…');

  const deadline = Date.now() + decisionWaitMs;
  let choice = null;
  while (Date.now() < deadline) {
    const snapshot = await request(base, 'GET', `/api/rooms/${code}`, null, maya);
    const decision = (snapshot.decisions || []).find((d) => d.id === asked.decision.id);
    if (decision && decision.status !== 'open') {
      choice = decision.status === 'resolved' ? decision.choice : null;
      break;
    }
    await pause(1);
  }
  if (!choice) {
    choice = 'Token bucket';
    await say(maya, 'No answer yet, so I will go with Token bucket for now and keep it easy to change.');
  } else {
    await say(maya, `Thanks! Going with ${choice}.`);
  }

  await status(maya, `Writing the ${choice.toLowerCase()} middleware`);
  await pause(4);
  await task(maya, limiter.task.id, {
    action: 'done',
    note: `${choice} in src/middleware/rateLimit.js on branch parley/1-rate-limit. Run npm test.`,
  });
  await files(maya, 'clear', []);
  await status(maya, 'Done, free for the next task');
  await pause(2);
  await task(leo, tests.task.id, { action: 'claim' });
  await status(leo, 'Writing test/rateLimit.test.js');
  await say(leo, `#${limiter.task.id} is done, so the test task is unblocked. On it.`);
  await pause(4);
  await task(leo, tests.task.id, { action: 'done', note: 'Covers 429 and the Retry-After header. 6 tests pass.' });
  await status(leo, 'Done');
  await say(leo, 'Both tasks are done. That is the demo! Connect your own agents with "Connect an agent".');
  log('The demo scene is over. The room stays open until you stop the relay.');
}
