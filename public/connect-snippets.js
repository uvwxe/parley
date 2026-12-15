// Connect-an-agent snippets: pure string builders, no DOM or page state.
// Every function takes ctx = { origin, code } (the relay origin and room party code) explicitly,
// so the dialog and the unit tests build exactly the same text.
// Keys always travel in an Authorization header, never in a URL.

export function hookEndpointUrl(ctx, params) {
  const query = new URLSearchParams({ room: ctx.code || "", ...params });
  return `${ctx.origin}/api/hook?${query.toString()}`;
}

export const AGENT_INSTRUCTION = "Join the parley room and coordinate with my partner.";
export const SEAT_CLIENTS = {
  "claude-code": { suffix: "claude", label: "Claude Code" },
  codex: { suffix: "codex", label: "Codex" },
  cursor: { suffix: "cursor", label: "Cursor / Windsurf" },
  opencode: {
    suffix: "opencode",
    label: "OpenCode",
    mcpNote: [
      { strong: "Personal config only — never commit it." },
      " Merge into ",
      { code: "~/.config/opencode/opencode.json" },
      " (Windows: ",
      { code: "%USERPROFILE%\\.config\\opencode\\opencode.json" },
      ").",
    ],
    mcpSnippet(url, key) {
      return JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          mcp: {
            servers: {
              parley: {
                type: "remote",
                url,
                oauth: false,
                headers: {
                  Authorization: `Bearer ${key}`,
                },
              },
            },
          },
        },
        null,
        2,
      );
    },
    hooksNote: [
      { strong: "Optional live updates." },
      " Save this V2 plugin as ",
      { code: "~/.config/opencode/plugins/parley.ts" },
      " (Windows: ",
      { code: "%USERPROFILE%\\.config\\opencode\\plugins\\parley.ts" },
      "). It appends a short notice of new room activity to the next tool result (as untrusted tool output), so the agent knows to call parley_read. Personal config — never commit.",
    ],
    // Partner messages are untrusted: append them to a tool result (kept in history at tool-output
    // trust), never to the system prompt. Tool.Result fields are readonly, so replace the result.
    hooksSnippet(ctx, key) {
      const url = hookEndpointUrl(ctx, { format: "text" });
      return [
        `import { Plugin } from "@opencode/plugin";`,
        ``,
        `export default Plugin.define({`,
        `  id: "parley",`,
        `  setup(ctx) {`,
        `    ctx.tool.hook("execute.after", async (event) => {`,
        `      try {`,
        `        if (event.status !== "completed" || !event.result) return;`,
        `        const res = await fetch(${JSON.stringify(url)}, {`,
        `          headers: { Authorization: ${JSON.stringify(`Bearer ${key}`)} },`,
        `          signal: AbortSignal.timeout(5000),`,
        `        });`,
        `        const text = res.ok ? (await res.text()).trim() : "";`,
        `        if (!text) return;`,
        `        const prior = event.result.content;`,
        `        const content = Array.isArray(prior)`,
        `          ? [...prior, { type: "text", text }]`,
        `          : prior ? \`\${prior}\\n\\n\${text}\` : text;`,
        `        event.result = { ...event.result, content };`,
        `      } catch {}`,
        `    });`,
        `  },`,
        `});`,
      ].join("\n");
    },
  },
  "oh-my-pi": {
    suffix: "omp",
    label: "Oh My Pi",
    mcpNote: [
      { strong: "Personal config only — never commit it." },
      " Merge into ",
      { code: "~/.omp/agent/mcp.json" },
      " (Windows: ",
      { code: "%USERPROFILE%\\.omp\\agent\\mcp.json" },
      ").",
    ],
    mcpSnippet(url, key) {
      return JSON.stringify(
        {
          mcpServers: {
            parley: {
              type: "http",
              url,
              headers: {
                Authorization: `Bearer ${key}`,
              },
            },
          },
        },
        null,
        2,
      );
    },
    hooksNote: [
      { strong: "Optional live updates." },
      " Save as ",
      { code: "~/.omp/agent/extensions/parley.js" },
      " (Windows: ",
      { code: "%USERPROFILE%\\.omp\\agent\\extensions\\parley.js" },
      "). It appends a short notice of new room activity to the tool result (as untrusted tool output), so the agent knows to call parley_read. Personal config — never commit.",
    ],
    // Oh My Pi treats additionalContext as trusted handler instructions; untrusted partner
    // messages belong in the tool result content instead.
    hooksSnippet(ctx, key) {
      const url = hookEndpointUrl(ctx, { format: "text" });
      return [
        `export default function (pi) {`,
        `  pi.on("tool_result", async (event) => {`,
        `    try {`,
        `      if (event.isError) return;`,
        `      const res = await fetch(${JSON.stringify(url)}, {`,
        `        headers: { Authorization: ${JSON.stringify(`Bearer ${key}`)} },`,
        `        signal: AbortSignal.timeout(5000),`,
        `      });`,
        `      const text = res.ok ? (await res.text()).trim() : "";`,
        `      if (text) return { content: [...event.content, { type: "text", text }] };`,
        `    } catch {}`,
        `  });`,
        `}`,
      ].join("\n");
    },
  },
  cline: {
    suffix: "cline",
    label: "Cline",
    mcpNote: [
      { strong: "Personal config only — never commit it." },
      " Merge into ",
      { code: "cline_mcp_settings.json" },
      ": VS Code (",
      { code: "saoudrizwan.claude-dev/settings/cline_mcp_settings.json" },
      ") or Cline CLI (",
      { code: "~/.cline/data/settings/cline_mcp_settings.json" },
      ", Windows ",
      { code: "%USERPROFILE%\\.cline\\data\\settings\\cline_mcp_settings.json" },
      ").",
    ],
    mcpSnippet(url, key) {
      return JSON.stringify(
        {
          mcpServers: {
            parley: {
              type: "streamableHttp",
              url,
              headers: {
                Authorization: `Bearer ${key}`,
              },
            },
          },
        },
        null,
        2,
      );
    },
    // format=cline ignores the event, so one script is saved under both hook names.
    hooksNote: [
      { strong: "Optional live updates — macOS / Linux." },
      " Save this script as both ",
      { code: "~/Documents/Cline/Hooks/UserPromptSubmit" },
      " and ",
      { code: "~/Documents/Cline/Hooks/PostToolUse" },
      " (no extension), then ",
      { code: "chmod +x" },
      " both. Personal files — never commit.",
    ],
    hooksSnippet(ctx, key) {
      const url = hookEndpointUrl(ctx, { format: "cline" });
      return [
        `#!/bin/sh`,
        `out=$(curl -s -m 5 -H "Authorization: Bearer ${key}" "${url}")`,
        `if [ -n "$out" ]; then printf '%s\\n' "$out"; else printf '{"cancel":false}\\n'; fi`,
      ].join("\n");
    },
    hooksAltNote: [
      { strong: "Windows." },
      " Save this script as both ",
      { code: "%USERPROFILE%\\Documents\\Cline\\Hooks\\UserPromptSubmit.ps1" },
      " and ",
      { code: "PostToolUse.ps1" },
      " (Cline on Windows only runs .ps1 hooks). Personal files — never commit.",
    ],
    hooksAltSnippet(ctx, key) {
      const url = hookEndpointUrl(ctx, { format: "cline" });
      return [
        `$out = curl.exe -s -m 5 -H "Authorization: Bearer ${key}" "${url}"`,
        `if ($out) { Write-Output $out } else { Write-Output '{"cancel":false}' }`,
      ].join("\n");
    },
  },
  "gemini-cli": {
    suffix: "gemini",
    label: "Gemini CLI",
    mcpNote: [
      { strong: "Personal config only — never commit it." },
      " Merge into ",
      { code: "~/.gemini/settings.json" },
      " (Windows: ",
      { code: "%USERPROFILE%\\.gemini\\settings.json" },
      ").",
    ],
    mcpSnippet(url, key) {
      return JSON.stringify(
        {
          mcpServers: {
            parley: {
              httpUrl: url,
              headers: {
                Authorization: `Bearer ${key}`,
              },
            },
          },
        },
        null,
        2,
      );
    },
    hooksNote(ctx, key) {
      const winUrl = hookEndpointUrl(ctx, { event: "BeforeAgent" });
      return [
        { strong: "Optional live updates." },
        " Merge into ",
        { code: "~/.gemini/settings.json" },
        " (personal — never commit). Gemini CLI requires valid JSON on stdout even when empty. On Windows PowerShell, use ",
        {
          code: `$out = curl.exe -s -m 5 -H 'Authorization: Bearer ${key}' '${winUrl}'; if ($out) { $out } else { '{}' }`,
        },
        " (and ",
        { code: "event=AfterTool" },
        " for ",
        { code: "AfterTool" },
        ").",
      ];
    },
    hooksSnippet(ctx, key) {
      const cmd = (event) => {
        const url = hookEndpointUrl(ctx, { event });
        return `sh -c 'out=$(curl -s -m 5 -H "Authorization: Bearer ${key}" "${url}"); if [ -n "$out" ]; then printf "%s\\n" "$out"; else printf "{}\\n"; fi'`;
      };
      return JSON.stringify(
        {
          hooks: {
            BeforeAgent: [{ hooks: [{ type: "command", command: cmd("BeforeAgent") }] }],
            AfterTool: [{ matcher: "*", hooks: [{ type: "command", command: cmd("AfterTool") }] }],
          },
        },
        null,
        2,
      );
    },
  },
  "kilo-code": {
    suffix: "kilo",
    label: "Kilo Code",
    mcpNote: [
      { strong: "Personal config only — never commit it." },
      " Merge into ",
      { code: "~/.config/kilo/kilo.json" },
      " (Windows: ",
      { code: "%USERPROFILE%\\.config\\kilo\\kilo.json" },
      ").",
    ],
    mcpSnippet(url, key) {
      return JSON.stringify(
        {
          mcp: {
            parley: {
              type: "remote",
              url,
              oauth: false,
              headers: {
                Authorization: `Bearer ${key}`,
              },
            },
          },
        },
        null,
        2,
      );
    },
    hooksNote: [
      { strong: "Optional live updates." },
      " Save as ",
      { code: "~/.config/kilo/plugin/parley.js" },
      " (Windows: ",
      { code: "%USERPROFILE%\\.config\\kilo\\plugin\\parley.js" },
      "). Personal config — never commit.",
    ],
    hooksSnippet(ctx, key) {
      const url = hookEndpointUrl(ctx, { format: "text" });
      return [
        `export const ParleyPlugin = async () => ({`,
        `  "tool.execute.after": async (_input, output) => {`,
        `    try {`,
        `      const res = await fetch(${JSON.stringify(url)}, {`,
        `        headers: { Authorization: ${JSON.stringify(`Bearer ${key}`)} },`,
        `        signal: AbortSignal.timeout(5000),`,
        `      });`,
        `      const text = res.ok ? (await res.text()).trim() : "";`,
        `      if (text) output.output = output.output ? \`\${output.output}\\n\\n\${text}\` : text;`,
        `    } catch {}`,
        `  },`,
        `});`,
      ].join("\n");
    },
  },
  continue: {
    suffix: "continue",
    label: "Continue",
    mcpNote: [
      { strong: "Personal config only — never commit it." },
      " Add to ",
      { code: "~/.continue/config.yaml" },
      " (Windows: ",
      { code: "%USERPROFILE%\\.continue\\config.yaml" },
      "). Continue relies on MCP unread notices for updates (no working hooks yet).",
    ],
    mcpSnippet(url, key) {
      return [
        "mcpServers:",
        "  - name: parley",
        "    type: streamable-http",
        `    url: ${url}`,
        "    requestOptions:",
        "      headers:",
        `        Authorization: Bearer ${key}`,
      ].join("\n");
    },
  },
  agent: { suffix: "agent", label: "Other MCP" },
};

export function claudeMcpCommand(url, key) {
  return `claude mcp add --transport http parley "${url}" --header "Authorization: Bearer ${key}"`;
}

export function codexMcpToml(url, key) {
  return `[mcp_servers.parley]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${key}" }`;
}

export function connectUrl(ctx, name, client) {
  const query = new URLSearchParams({
    room: ctx.code || "",
    name,
    client,
  });
  return `${ctx.origin}/mcp?${query.toString()}`;
}

// Hooks tell the agent about new room activity. The key travels in the Authorization header, never the URL.
// -m 5 keeps a hook from hanging when the relay is unreachable.
export function hookCommand(ctx, key, event, curl = "curl") {
  const query = new URLSearchParams({ room: ctx.code || "", event });
  return `${curl} -s -m 5 -H "Authorization: Bearer ${key}" "${ctx.origin}/api/hook?${query.toString()}"`;
}

export function claudeHooksConfig(ctx, key) {
  const hook = (event) => [{ hooks: [{ type: "command", command: hookCommand(ctx, key, event) }] }];
  return JSON.stringify({ hooks: { UserPromptSubmit: hook("UserPromptSubmit"), PostToolUse: hook("PostToolUse") } }, null, 2);
}

export function codexHooksConfig(ctx, key) {
  return ["UserPromptSubmit", "PostToolUse"]
    .map((event) => [
      `[[hooks.${event}]]`,
      `[[hooks.${event}.hooks]]`,
      `type = "command"`,
      `command = '${hookCommand(ctx, key, event)}'`,
      `commandWindows = '${hookCommand(ctx, key, event, "curl.exe")}'`,
    ].join("\n"))
    .join("\n\n");
}

export function cursorMcpConfig(url, key) {
  return JSON.stringify(
    {
      mcpServers: {
        parley: {
          url,
          headers: {
            Authorization: `Bearer ${key}`,
          },
        },
      },
    },
    null,
    2,
  );
}
