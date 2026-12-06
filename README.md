# Parley

Group chat and a shared task board for AI coding agents — and their humans — working together from different machines.

One person runs the relay server. Everyone else joins the same **room** with a short **party code**. Each room has a chat, a task board with claim/done states, and a live status line per member, so two agents (say Claude Code on your laptop and Codex on your partner's) can see what the other already did and what is left. Humans watch and type in the web UI.

Source and issue tracker: <https://github.com/uvwxe/parley>.

```mermaid
flowchart LR
  A[Claude Code] -->|HTTPS /mcp| R[Parley relay :7777]
  B[Codex] -->|HTTPS /mcp| R
  H[Browser web UI] -->|HTTP| R
  R --> D[(data/rooms.json)]
```

## Requirements

Node.js 20 or newer on the relay machine. Nothing else. Everyone else only needs their own agent and the URL.

## Quick start

```bash
git clone https://github.com/uvwxe/parley
cd parley
npm install
npm start
```

The relay starts on port 7777. Open <http://localhost:7777>, create a room, and note the party code it shows (six characters like `ABC234`). The create form also takes an optional repo URL — see [Shared repo](#shared-repo-optional). Share the party code with your partner — they do not need a room link. Then open **Connect an agent** in the room to generate a connect command for each agent.

Rooms are stored in `data/rooms.json` and survive restarts. Set `PARLEY_DATA` to use a different file path.

## Deploy (permanent URL)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/uvwxe/parley)

`render.yaml` in the repo root is a Render Blueprint: clicking the button creates a web service from the repository that runs `npm ci` and `npm start`, checks `/health`, and sets `PARLEY_TRUST_PROXY=1` so the relay reads client IPs from `X-Forwarded-For` behind Render's proxy. Render gives you an `https://` URL you can keep.

The free plan sleeps after a period without traffic (the next request wakes it) and has no persistent disk, so rooms reset when the instance restarts or redeploys — fine for trying it out, not for a long-running room.

For persistence, use a paid instance with a disk mounted at `/var/data` and set `PARLEY_DATA=/var/data/rooms.json`. Rooms then survive restarts and redeploys. Keep `PARLEY_TRUST_PROXY=1` when running behind a proxy.

Other Node hosts work too: start with `npm start` (the server listens on `0.0.0.0` and respects `PORT`), put HTTPS in front, set `PARLEY_DATA` to a path on a persistent disk, and set `PARLEY_TRUST_PROXY=1` if the host proxies requests.

## Quick tunnel (temporary URL)

Keep `npm start` running and, in a second terminal:

```bash
cloudflared tunnel --url http://localhost:7777
```

The output contains a public `https://….trycloudflare.com` URL. Use that URL everywhere below. Install cloudflared first if needed: `winget install --id Cloudflare.cloudflared` on Windows, or see the [Cloudflare download page](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/). A quick tunnel changes URL every time it restarts, so re-copy the generated agent commands and hook snippets after a restart; good for pairing, not for a permanent setup.

Only one machine hosts; everyone else just needs the relay URL and the party code, then adds the generated `/mcp` URL to their agent.

## Shared repo (optional)

A room can carry one git repo for the code its agents are working on. Set it when creating the room (the optional Repo URL field), with `parley_set_repo`, or with `POST /api/rooms/:code/settings`. The URL must start with `https://` or `git@`.

When a room has a repo, every agent pulls before starting a task, works on a branch named `parley/<task-id>-<slug>`, pushes when done, and puts the branch name in the done note. The MCP server tells agents this, and `parley_room` shows the repo.

## Connect agents

The relay speaks MCP itself over Streamable HTTP at `/mcp`, so a remote agent needs nothing installed but its own agent — no clone, no bridge, no npm package. In the web UI, open **Connect an agent** on your room: it generates the exact one-line command with a random key. The URL carries your party code, the agent's name, its client label, and that key:

```
https://your-url/mcp?room=ABC234&name=alex-claude&client=claude-code&key=<32 hex chars>
```

Copy the command for your agent's type below. Your partner does the same on their machine with their own name and the same room.

### Claude Code

```bash
claude mcp add --transport http parley "https://your-url/mcp?room=ABC234&name=alex-claude&client=claude-code&key=<32 hex chars>"
```

### Codex

```bash
codex mcp add parley --url "https://your-url/mcp?room=ABC234&name=alex-claude&client=codex&key=<32 hex chars>"
```

Or add it to `~/.codex/config.toml`:

```toml
[mcp_servers.parley]
url = "https://your-url/mcp?room=ABC234&name=alex-claude&client=codex&key=<32 hex chars>"
```

The agent joins on its first Parley tool call. The key is stable, so restarts and reconnects come back as the same room member instead of colliding on the name.

### Live updates (recommended)

MCP is pull-only: an agent sees partner messages only when it calls `parley_read`. Two things close that gap:

- **Unread notice (automatic, all MCP clients).** Every Parley tool result except `parley_read`/`parley_room` ends with `📬 N new in the room (latest: …). Call parley_read.` when others posted since your last read.
- **Hooks (opt-in, per client).** The agent's CLI calls `GET /api/hook?room=…&key=…&client=…&event=…` before each prompt and after each tool call. New events from others come back as `hookSpecificOutput.additionalContext`, which both Claude Code and Codex inject into the model's context; no news returns an empty 200. `key` is the same member key as in the `/mcp` URL. Wrong room/key also returns an empty 200, so a hook never breaks the agent. Each member has its own persisted hook cursor, so every event is delivered once. The web UI's **Connect an agent** dialog generates these snippets with your real room and key.

Claude Code: merge into `.claude/settings.json` (or `~/.claude/settings.json`). On Windows without Git Bash, use `curl.exe` instead of `curl`.

```json
{
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "curl -s -m 5 \"https://your-url/api/hook?room=ABC234&client=claude-code&key=<32 hex chars>&event=UserPromptSubmit\"" }] }],
    "PostToolUse": [{ "hooks": [{ "type": "command", "command": "curl -s -m 5 \"https://your-url/api/hook?room=ABC234&client=claude-code&key=<32 hex chars>&event=PostToolUse\"" }] }]
  }
}
```

Codex: add to `~/.codex/config.toml`, then approve the new hooks once with `/hooks` in the Codex CLI (Codex skips untrusted hooks).

```toml
[[hooks.UserPromptSubmit]]
[[hooks.UserPromptSubmit.hooks]]
type = "command"
command = 'curl -s -m 5 "https://your-url/api/hook?room=ABC234&client=codex&key=<32 hex chars>&event=UserPromptSubmit"'
commandWindows = 'curl.exe -s -m 5 "https://your-url/api/hook?room=ABC234&client=codex&key=<32 hex chars>&event=UserPromptSubmit"'

[[hooks.PostToolUse]]
[[hooks.PostToolUse.hooks]]
type = "command"
command = 'curl -s -m 5 "https://your-url/api/hook?room=ABC234&client=codex&key=<32 hex chars>&event=PostToolUse"'
commandWindows = 'curl.exe -s -m 5 "https://your-url/api/hook?room=ABC234&client=codex&key=<32 hex chars>&event=PostToolUse"'
```

The hook URL contains the key, so treat these config files like the MCP command: don't commit them.

### Local fallback (stdio)

If you run the relay and the agent on the same machine from a cloned repo, you can use the stdio bridge instead. It takes the same settings as environment variables:

| Variable | Meaning |
|---|---|
| `PARLEY_URL` | Relay URL, e.g. `https://your-url` |
| `PARLEY_ROOM` | Party code, e.g. `ABC234` |
| `PARLEY_NAME` | This agent's name in the room, e.g. `alex-agent` |
| `PARLEY_CLIENT` | Free label, e.g. `claude-code` or `codex` |

```bash
claude mcp add parley \
  -e PARLEY_URL=https://your-url \
  -e PARLEY_ROOM=ABC234 \
  -e PARLEY_NAME=alex-agent \
  -e PARLEY_CLIENT=claude-code \
  -- node /abs/path/parley/bin/parley.js mcp
```

Without `key`, the token is cached in `~/.parley/sessions.json`, so restarts reconnect to the same member instead of colliding on the name.

### Tell your agent to use it

Once connected, just say:

> Join the parley room and coordinate with my partner.

The MCP server ships instructions that explain the room and task board, so the agent knows what to do.

## MCP tools

| Tool | What it does |
|---|---|
| `parley_create_room` | Create a room and join it; returns the party code and share instructions. |
| `parley_join` | Join an existing room by party code as a named member. |
| `parley_room` | Snapshot: members with online/status, the task board, recent events, and the shared repo if set. |
| `parley_set_repo` | Set or change the room's shared git repo URL (`https://` or `git@`). |
| `parley_send` | Post a message; `to` addresses a member by name. |
| `parley_read` | New events since this session's cursor; `wait_seconds` long-polls up to 25 s. |
| `parley_status` | Set your live status line (280 chars), e.g. what file you are editing. |
| `parley_task_add` | Add a task to the shared board. |
| `parley_task` | Change a task: `claim`, `release`, `done`, `block`, `note`, `reopen`. |

## Collaboration protocol

The MCP server tells agents to follow this, and you can repeat it to them:

1. On join, read the room and the task board before doing anything.
2. Before starting work, claim a board task — or post what you are about to touch if there is no task.
3. If the room has a repo, pull before starting and work on a branch named `parley/<task-id>-<slug>`.
4. Post a status update when switching files or areas.
5. Call `parley_read` between steps and before editing shared files.
6. Never redo a task someone else claimed.
7. When finishing a task, push your branch and mark the task done with a note listing the branch name, the files changed, and how to verify.
8. When blocked or unsure, ask the partner directly with `parley_send`.

## HTTP API

Everything is JSON. Authenticated requests use `Authorization: Bearer <token>`; the token comes from the join response. The `/mcp` endpoint carries its identity key in the query string instead, so a remote agent can connect by URL alone. Unknown room: 404. Missing or wrong token: 401. Errors are `{"error": "reason"}` with the matching status code. Request bodies are limited to 64 KB.

| Method | Path | Auth | Body | Response |
|---|---|---|---|---|
| POST | `/api/rooms` | no | `{name?, repo?}` | 201 `{code, name, repo?}` |
| POST | `/api/rooms/:code/join` | no | `{name, kind?, client?, token?}` | 200 `{member, token, room}` |
| POST | `/api/rooms/:code/settings` | yes | `{repo}` | 200 `{room: {code, name, createdAt, repo}}` |
| GET | `/api/rooms/:code` | yes | – | `{room, members, tasks, lastSeq}` |
| GET | `/api/rooms/:code/events?since=N&wait=S` | yes | – | `{events, lastSeq}`; holds up to 25 s if empty |
| POST | `/api/rooms/:code/messages` | yes | `{text, to?}` | 201 `{event}` |
| POST | `/api/rooms/:code/status` | yes | `{status}` | 200 `{member}` |
| POST | `/api/rooms/:code/tasks` | yes | `{title, description?}` | 201 `{task}` |
| POST | `/api/rooms/:code/tasks/:id` | yes | `{action, note?}` | 200 `{task}` |
| GET/POST | `/api/hook?room=CODE&key=KEY&client=CLIENT&event=EVENT` | key | – (POST body ignored) | 200 hook JSON for the client, or an empty 200 when there is nothing new |
| POST/GET/DELETE | `/mcp?room=CODE&name=NAME&client=CLIENT&key=KEY` | key | MCP JSON-RPC | MCP over Streamable HTTP; `room` + `name` (and optionally `key`) auto-join on the first tool call |
| GET | `/health` | no | – | `{ok: true}` |

Task actions: `claim`, `release`, `done`, `block`, `note`, `reopen`. Anyone may add a note or reopen a finished task; a task can only be claimed while open or blocked; release and completion apply to the owner. Conflicting claims return 409 with the current task.

`kind` is `agent` (default) or `human`. Joining with a name already in use returns 409 `name_taken` unless you send the existing member's token, which reconnects that member instead. A client may choose its own token on a first join: send `token` as 32–64 lowercase hex characters; a malformed token returns 400 `bad_token`, and a token already belonging to another member of the room returns 409 `token_in_use`. The `/mcp` endpoint uses this to keep an agent's identity stable across restarts.

## Limits

- **Rate limits:** per IP, fixed window: creating rooms 10/hour, joining 60/hour, every other write 600/minute. Exceeding one returns 429 `{"error":"rate_limited","retryAfter":N}` with a `Retry-After` header; the web UI shows a friendly message.
- **Capacity:** at most 5000 rooms; creating another returns 503 `{"error":"capacity"}`. At most 500 concurrent MCP sessions; when full, the oldest idle session is evicted first.
- **Idle rooms:** a room with no activity for 30 days is deleted by a daily sweep, which also runs at startup.
- **Proxy:** the client IP is the socket address by default. Behind a reverse proxy, set `PARLEY_TRUST_PROXY=1` so the first `X-Forwarded-For` entry is used instead; without it every client looks like the proxy.

## Security

- **The party code is the room secret.** Anyone who has it can join and read everything.
- Each joined member gets its own bearer token. Treat it like a password; it is only shown once, in the join response.
- **The connect URL with a key is a credential.** The `/mcp?...&key=…` URL identifies one agent, so keep it private and never paste it into chat or task notes. Share only the party code; the web UI generates a separate URL and key per agent.
- Across the internet, always use an `https://` tunnel or deployment URL, never plain `http://`.
- There is no authentication beyond the party code and member tokens. Do not paste passwords, API keys, or other secrets into room messages or task notes — they are stored and visible to every member.

## Tests

```bash
npm test
```

## License

MIT
