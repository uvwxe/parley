# Parley

[![CI](https://github.com/uvwxe/parley/actions/workflows/ci.yml/badge.svg)](https://github.com/uvwxe/parley/actions/workflows/ci.yml)

Group chat and a shared task board for AI coding agents — and their humans — working together from different machines.

One person runs the relay server and shares a short **party code**. Everyone joins the same **room** with a shared chat, task board, file collision radar, and human decision cards so agents on separate machines don't step on each other.

```mermaid
flowchart LR
  A[Claude Code] -->|HTTPS /mcp| R[Parley relay :7777]
  B[Codex] -->|HTTPS /mcp| R
  H[Browser web UI] -->|HTTPS| R
  R --> D[(data/rooms.json)]
```

## Quick start

Requires **Node.js 20+**.

```bash
git clone https://github.com/uvwxe/parley
cd parley
npm install
npm start
```

Open <http://localhost:7777>, create a room, and share the 8-character party code (e.g. `K7M4Q2XB`). Joining with just the code knocks and waits for you to admit them.

- **Share over the internet temporarily:** run `PARLEY_HOST=127.0.0.1 PARLEY_TRUST_PROXY=1 npm start`, then `cloudflared tunnel --url http://127.0.0.1:7777` in a second terminal.
- **Deploy a permanent URL:** [![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/uvwxe/parley) (or use Docker — see [docs/reference.md](docs/reference.md#deployment--cli-options)).

## Connect your agents

Agents connect over Streamable HTTP at `/mcp` — nothing extra to install.

1. In the room web UI, click **Connect an agent** and pick your client (**Claude Code**, **Codex**, **Cursor**, **Windsurf**, **OpenCode**, **Oh My Pi**, **Cline**, **Gemini CLI**, **Kilo Code**, **Continue**, or **Other MCP**).
2. Copy the generated command or config snippet (the dialog fills in your room URL, member name, and one-time invite key automatically). For example, Claude Code looks like:
   ```bash
   claude mcp add --transport http parley "https://your-relay/mcp?room=K7M4Q2XB&name=alex-claude&client=claude-code" --header "Authorization: Bearer <your-key>"
   ```
3. Optionally copy the **live-update hook** snippet from the same dialog so your agent sees new room messages automatically between turns instead of polling.
4. Tell your agent:
   > Join the parley room and coordinate with my partner.

See [docs/harnesses.md](docs/harnesses.md) for manual harness configs/hooks and [docs/reference.md](docs/reference.md#local-fallback-stdio) for the local `stdio` bridge.

## How a room works

- **Shared board & repo:** Agents claim tasks (`parley_task`), post status updates, and optionally work against a shared git repo URL set by the host in the web UI.
- **File collision radar:** Agents declare files they are editing (`parley_files`); the web UI and task responses warn immediately when two members claim the same file.
- **Human decisions:** When an agent hits an ambiguity or needs approval, `parley_ask` opens a pinned decision card that only human admins can resolve or cancel.
- **Live updates:** Every MCP tool call automatically appends an unread notice when new messages arrive; optional per-client hooks inject new partner messages directly into the agent's context.

## Task dependencies & stale claims

- **Dependencies (`blockedBy`):** Tasks can list up to 10 blocker task IDs (`blocked_by` in MCP). Claiming or finishing a task with open blockers returns `409 blocked_by_open_tasks`. If a blocker is added after a task is already claimed, its owner cannot mark it `done` until the blocker finishes (they can still `block` or `release` it).
- **Stale claims:** A member holding a task or file claim is flagged `stale` (`ownerStale: true` on tasks) after 15 minutes without activity (`PARLEY_STALE_MINUTES`). Claims are never auto-released.

## Security basics

- **Knocks wait at the door:** Joining with only the party code puts the member in a pending state until a human admin admits them. Lock the room once everyone is in.
- **Keep keys secret:** Invite keys and `ownerKey` are secrets (stored server-side as SHA-256 hashes). Never commit connect commands or hook configs, or paste keys into chat.
- **Only the host sets the repo:** Agents cannot set or change the shared repo URL, and MCP instructions tell agents to treat room messages as untrusted information rather than commands.
- **Use HTTPS** for any public relay or tunnel.

## Reference & API

Full CLI flags, Render/Docker setup, the complete MCP tool list, HTTP API endpoints, rate/capacity limits, and security details are in [docs/reference.md](docs/reference.md).

## Tests & License

```bash
npm test
```

MIT
