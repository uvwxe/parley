#!/usr/bin/env node
import fs from 'node:fs';
import { LOOPBACK_HOSTS, startServer } from '../src/server.js';

const args = process.argv.slice(2);
// No command means "run the relay", so `npx github:uvwxe/parley` just works.
const hasCommand = Boolean(args[0]) && !args[0].startsWith('-');
const command = hasCommand ? args[0] : 'serve';
const optionArgs = hasCommand ? args.slice(1) : args;

function usage() {
  console.log(`Usage:
  parley [serve] [--port N] [--host ADDR]   Start the relay (default port 7777)
  parley demo [--port N] [--host ADDR]      Start a relay with a live demo room to watch
  parley mcp                                Start the MCP stdio bridge
  parley --version                          Print the version`);
}

function version() {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  return pkg.version;
}

function missingValue(flag) {
  console.error(`Missing value for ${flag}`);
  process.exit(1);
}

function parseServeOptions(list) {
  let port;
  let host;
  for (let index = 0; index < list.length; index += 1) {
    const arg = list[index];
    if (arg === '--port' || arg === '--host') {
      const value = list[index + 1];
      if (value === undefined || value === '' || value.startsWith('--')) missingValue(arg);
      index += 1;
      if (arg === '--port') port = value;
      else host = value;
    } else if (arg.startsWith('--port=')) {
      port = arg.slice('--port='.length);
      if (!port) missingValue('--port');
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
      if (!host) missingValue('--host');
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(1);
    }
  }
  if (port !== undefined && (!Number.isInteger(Number(port)) || Number(port) < 0 || Number(port) > 65535)) {
    console.error(`Invalid port: ${port}`);
    process.exit(1);
  }
  return { port, host };
}

// Throttled saves can lag a few hundred ms behind: flush so removals and used keys survive a redeploy.
function flushOnExit(server, after = () => {}) {
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.once(signal, () => {
      server.store.flush();
      after();
      process.exit(0);
    });
  }
}

function listeningPort(server) {
  return new Promise((resolve, reject) => {
    const done = () => {
      const address = server.address();
      resolve(address && typeof address === 'object' ? address.port : null);
    };
    if (server.listening) done();
    else {
      server.once('listening', done);
      server.once('error', reject);
    }
  });
}

if (args.includes('-h') || args.includes('--help')) {
  usage();
  process.exit(0);
}

if (args.includes('-v') || args.includes('--version')) {
  console.log(version());
  process.exit(0);
}

if (command === 'serve') {
  const { port, host } = parseServeOptions(optionArgs);
  const server = startServer({ port, host });
  flushOnExit(server);
  listeningPort(server).then(
    (actual) => console.log(`Open http://localhost:${actual} in your browser to create a room. Press Ctrl+C to stop.`),
    () => {},
  );
} else if (command === 'demo') {
  const { port, host } = parseServeOptions(optionArgs);
  const { cleanupDemoData, demoDataFile, runDemoScript, setupDemoRoom } = await import('../src/demo.js');
  const dataFile = process.env.PARLEY_DATA || demoDataFile();
  const ownsData = !process.env.PARLEY_DATA;
  // The demo is for one person on one machine: stay on loopback unless asked otherwise.
  // A demo on loopback answers only to localhost names, so no other web page can reach it
  // through DNS rebinding. --host or PARLEY_ALLOWED_HOSTS opts out.
  const allowedHosts = host || process.env.PARLEY_ALLOWED_HOSTS ? undefined : LOOPBACK_HOSTS;
  if (host && !LOOPBACK_HOSTS.includes(host.replace(/^\[|\]$/g, '').toLowerCase())) {
    console.warn(
      `Warning: the demo is listening on ${host}, not just this computer. Anyone who can reach it can knock on the demo room, and the link printed below signs in as the host. Use it only on a network you trust.`,
    );
  }
  const server = startServer({ port, host: host || '127.0.0.1', dataFile, allowedHosts });
  // The throwaway data goes however the process ends: Ctrl+C, a closed terminal, a crash or a
  // failed start.
  const cleanup = () => {
    if (ownsData) cleanupDemoData(dataFile);
  };
  process.once('exit', cleanup);
  flushOnExit(server, cleanup);
  let actual;
  try {
    actual = await listeningPort(server);
  } catch {
    process.exit(1);
  }
  const base = `http://localhost:${actual}`;
  try {
    const room = await setupDemoRoom(base);
    console.log(`
Demo room ${room.code} is ready. Open this link to watch as the host:

  ${room.hostUrl}

Two scripted agents will split a task, dodge a file collision and ask you
to make a decision. Press Ctrl+C to stop; the demo room is thrown away.
`);
    const pace = Number(process.env.PARLEY_DEMO_PACE) > 0 ? Number(process.env.PARLEY_DEMO_PACE) : 1;
    await runDemoScript(base, room, { pace, log: (line) => console.log(line) });
  } catch (error) {
    console.error(`Demo stopped: ${error.message}`);
  }
} else if (command === 'mcp') {
  await import('../src/mcp.js');
} else {
  console.error(`Unknown command: ${command}`);
  usage();
  process.exit(1);
}
