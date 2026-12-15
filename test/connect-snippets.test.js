import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGENT_INSTRUCTION,
  SEAT_CLIENTS,
  claudeHooksConfig,
  claudeMcpCommand,
  codexHooksConfig,
  codexMcpToml,
  connectUrl,
  cursorMcpConfig,
  hookCommand,
} from '../public/connect-snippets.js';

const ctx = { origin: 'https://relay.example', code: 'K7M4Q2XB' };
const KEY = 'a'.repeat(64);

// Every snippet each client can show, as the connect dialog would build it.
function allSnippets() {
  const out = [];
  for (const [client, spec] of Object.entries(SEAT_CLIENTS)) {
    const url = connectUrl(ctx, `alex-${spec.suffix}`, client);
    out.push([client, 'url', url]);
    if (spec.mcpSnippet) out.push([client, 'mcp', spec.mcpSnippet(url, KEY)]);
    if (spec.hooksSnippet) out.push([client, 'hooks', spec.hooksSnippet(ctx, KEY)]);
    if (spec.hooksAltSnippet) out.push([client, 'hooksAlt', spec.hooksAltSnippet(ctx, KEY)]);
    if (typeof spec.hooksNote === 'function') {
      const parts = spec.hooksNote(ctx, KEY);
      out.push([client, 'hooksNote', parts.map((p) => (typeof p === 'string' ? p : p.code ?? p.strong)).join('')]);
    }
  }
  out.push(['claude-code', 'mcp', claudeMcpCommand(connectUrl(ctx, 'a', 'claude-code'), KEY)]);
  out.push(['claude-code', 'hooks', claudeHooksConfig(ctx, KEY)]);
  out.push(['codex', 'mcp', codexMcpToml(connectUrl(ctx, 'a', 'codex'), KEY)]);
  out.push(['codex', 'hooks', codexHooksConfig(ctx, KEY)]);
  out.push(['cursor', 'mcp', cursorMcpConfig(connectUrl(ctx, 'a', 'cursor'), KEY)]);
  out.push(['agent', 'hook', hookCommand(ctx, KEY, 'UserPromptSubmit')]);
  return out;
}

test('no snippet for any client puts the key in a URL', () => {
  for (const [client, kind, text] of allSnippets()) {
    for (const url of text.match(/https?:\/\/[^\s"'`]+/g) ?? []) {
      assert.ok(!url.includes(KEY), `${client} ${kind} has the key in ${url}`);
      assert.ok(!/[?&]key=/.test(url), `${client} ${kind} uses ?key= in ${url}`);
    }
  }
});

test('every snippet that carries the key sends it as a Bearer Authorization header', () => {
  for (const [client, kind, text] of allSnippets()) {
    if (!text.includes(KEY)) continue;
    assert.match(text, new RegExp(`Authorization["']?\\s*[:=]?\\s*["']?Bearer ${KEY}`), `${client} ${kind}`);
  }
});

test('MCP URLs carry room, seat name and client', () => {
  const url = new URL(connectUrl(ctx, 'alex claude', 'claude-code'));
  assert.equal(url.origin + url.pathname, 'https://relay.example/mcp');
  assert.equal(url.searchParams.get('room'), 'K7M4Q2XB');
  assert.equal(url.searchParams.get('name'), 'alex claude');
  assert.equal(url.searchParams.get('client'), 'claude-code');
});

test('hook snippets use the default notify mode and the right format per harness', () => {
  for (const [client, kind, text] of allSnippets()) {
    if (!/hook/i.test(kind)) continue;
    assert.doesNotMatch(text, /mode=full/, `${client} ${kind} must not opt into full content`);
  }
  assert.match(SEAT_CLIENTS.opencode.hooksSnippet(ctx, KEY), /format=text/);
  assert.match(SEAT_CLIENTS.cline.hooksSnippet(ctx, KEY), /format=cline/);
  assert.match(hookCommand(ctx, KEY, 'PostToolUse', 'curl.exe'), /^curl\.exe -s -m 5 .*event=PostToolUse/);
});

test('generated JSON configs parse', () => {
  JSON.parse(claudeHooksConfig(ctx, KEY));
  JSON.parse(cursorMcpConfig('https://relay.example/mcp', KEY));
  for (const client of ['opencode', 'oh-my-pi', 'cline', 'gemini-cli', 'kilo-code']) {
    JSON.parse(SEAT_CLIENTS[client].mcpSnippet('https://relay.example/mcp', KEY));
  }
  JSON.parse(SEAT_CLIENTS['gemini-cli'].hooksSnippet(ctx, KEY));
});

test('every client has a unique seat suffix and a label', () => {
  const suffixes = Object.values(SEAT_CLIENTS).map((spec) => spec.suffix);
  assert.equal(new Set(suffixes).size, suffixes.length);
  for (const spec of Object.values(SEAT_CLIENTS)) assert.ok(spec.label);
  assert.match(AGENT_INSTRUCTION, /parley/i);
});
