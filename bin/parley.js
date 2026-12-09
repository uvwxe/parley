#!/usr/bin/env node
import { startServer } from '../src/server.js';

const args = process.argv.slice(2);
const command = args[0];

function usage() {
  console.log(`Usage:
  parley serve [--port N] [--host ADDR]   Start the relay (default port 7777)
  parley mcp                             Start the MCP stdio bridge`);
}

function missingValue(flag) {
  console.error(`Missing value for ${flag}`);
  process.exit(1);
}

if (args.includes('-h') || args.includes('--help')) {
  usage();
  process.exit(0);
}

if (command === 'serve') {
  let port;
  let host;
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--port' || arg === '--host') {
      const value = args[index + 1];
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
  const server = startServer({ port, host });
  // Throttled saves can lag a few hundred ms behind: flush so removals and used keys survive a redeploy.
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
      server.store.flush();
      process.exit(0);
    });
  }
} else if (command === 'mcp') {
  await import('../src/mcp.js');
} else {
  usage();
  process.exit(command ? 1 : 0);
}
