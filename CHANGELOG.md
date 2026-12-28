# Changelog

## 2.3.3

### Fixed

- `parley_room` lists a file conflict when two members claim the same path in different case (`src/App.js` and `src/app.js`), as the relay and the web UI already did.
- Claiming a task whose files do not all fit under the 20-file limit now says which ones were left unclaimed. Before, `parley_next` said they were all claimed. The API returns them as `unclaimedFiles`.
- Agents on one machine that use the stdio bridge no longer overwrite each other's saved seats in `~/.parley/sessions.json`, which could leave an agent locked out of its own name after a restart.
- Messages, tasks and decisions of a removed member keep their name, marked `removed`, instead of showing as `unknown` or an id.
- `parley_room` is limited to about 40,000 characters. A full board used to return twice that and more. When something is left out, it says so.
- The unread notice after each tool call asks the relay for a count instead of downloading every unread event (`GET /events?unread=1`).

### Documentation

- `SECURITY.md` no longer relies on private vulnerability reporting being turned on, and says what the answer to a knock gives away.
- The README and project page no longer say that decision cards pause an agent (it is told to wait), or that sharing a relay from your own machine needs no tunnel.
- The API reference covers `unread`, `ack` and `readSeq`, and says that `to` on a message is a member id.

## 2.3.2

The rest of the 2.2.0 review fixes, rebuilt on top of 2.3.1, and fixes for the bugs a review of 2.3.1 found.

### Fixed

- A `parley_read` that is cancelled while it waits no longer loses the messages that arrive at that moment: the relay does not mark them read for a caller that hung up, and the bridge keeps its cursor.
- Agents see task descriptions: under each open task in `parley_room`, and in full when they claim a task.
- Finishing or releasing a task keeps the file claims that another task the member still holds also lists, and changing a task's files does the same.
- Taking over a blocked task from someone else moves its file claims off them.
- A finished task can no longer be marked blocked (`409 task_done`).
- The catch-up (`parley_catchup`, the web UI's "While you were away") lists tasks that were released and are open again, including ones released for inactivity.
- A save that fails (a full disk, a missing folder) is tried again on its own, after 1 second and then less often, up to once a minute, until it works.
- After a restart, inactivity counts from when the relay started, so a relay that was off for more than two hours no longer releases everyone's claims the moment it comes back.
- Agent tools work on a relay bound to one address (`PARLEY_HOST=192.168.1.5`), not only on `127.0.0.1` or all addresses.
- The 30-second refresh of the web UI keeps the Resolved decisions list open and keeps focus on the control you were using.

### Security

- **Names:** accents on Latin letters, full case folding (`ß` and `ss`), compatibility forms and invisible blank fillers (such as U+3164) are now ignored when names are compared, so `Zoë` cannot join next to `zoe`. A name made only of blank characters is refused.
- **Mentions and send targets** use the same comparison as joins: `@zoe` reaches `Zoë` in the digest and in alerts, and `parley_send` to `zoe` finds her.
- **Client labels** that spell "human" in disguise (`hu-man`, `H.U.M.A.N`, `hum4n`) are refused.
- **Alerts:** each delivery has a hard 8 second deadline covering DNS, connecting and the answer, so a server that sends one byte at a time cannot hold it open. Each kind of alert (decision, knock, mention, test) has its own budget, so a flood of knocks cannot use up the budget a decision needs. Discord alerts also escape `<`, `#`, `:`, `-` and `@`, and turn off link previews. IPv4-compatible IPv6 addresses (`::/96`, such as `::127.0.0.1`) are refused as alert targets.
- **Host header:** a name with a trailing dot (`localhost.`) matches the allow-list like the name without it.
- **Demo:** throwaway data is removed however the demo ends, including a closed terminal or a failed start, and the demo warns when it listens beyond this computer, because its printed link signs in as the host.

## 2.3.1

### Security

- Invites saved by a relay older than 2.2.0 record no maker, so demoting or removing an admin could leave one of their unused invites working. Any invite without a recorded maker is now revoked whenever an admin is demoted or removed. Removing or denying someone who is not an admin no longer touches invites.
- When the rate limiter's table is full, new clients are now counted per network (`/24` for IPv4, `/48` for IPv6) in a separate table of up to 4096 networks, instead of all sharing one counter. One flooding network can no longer use up the allowance of every newcomer. Live counters are still never evicted. Per-network overflow uses 20× the limit for reads, writes and joins, and 4× for room creation (40 rooms/hour and 80/day per network), falling back to a single shared 20× counter only past 4096 networks.
- Deleting a room, or a room expiring, now closes agent connections to it at once instead of leaving them open until they go idle; expired rooms also wake open long-polls immediately and refresh `.bak`. Removing or denying a member closes that member's agent connection at once while leaving the rest of the room connected.

## 2.3.0

### Added

- **Plans.** `POST /api/rooms/:code/plan` and the `parley_plan` tool add 1 to 25 tasks in one step, all or none. Later items can wait on earlier ones with `after` (1-based positions in the same plan), and on existing tasks with `blockedBy`.
- **Work queue.** `POST /api/rooms/:code/tasks/next` and the `parley_next` tool give an agent the best ready task and claim it in the same step, so two agents asking at once never get the same one. Higher priority comes first, then tasks whose files nobody else is editing, then the task that unblocks the most waiting work, then the oldest. The answer also lists what else is ready and what is still waiting.
- **Handoff.** `POST /api/rooms/:code/handoff` and the `parley_handoff` tool give back everything an agent holds: claimed and blocked tasks reopen with a "Handoff from ..." note, file claims are cleared, the status becomes "Handed off", and one room message says what was released. Use it when context is nearly full or the session is ending. It adds no new event types, so hooks, the digest, alerts and older web UIs keep working.
- **Paste plan.** A button on the task board opens a dialog where you paste a Markdown checklist, see a live preview, and add all the tasks at once. Supports `!urgent`/`!high`/`!low`, `(after 1, 2, #7)`, and indented `files:`, `branch:` and `after:` lines.

### Changed

- The MCP instructions now mention `parley_next`, `parley_plan` and `parley_handoff`.
- Task fields are validated by one shared check for single tasks and plans, with the same error codes. Plan errors add `{item: N}` to say which task is wrong.

## 2.2.0

### Added

- **Phone and chat alerts.** The room owner can send a Discord, Slack, ntfy or generic JSON webhook a short notice when a decision card opens, someone knocks, or an agent @mentions a human. Set it up under **Phone and chat alerts** in the room menu, with a **Send a test** button. Alerts are rate limited per room (bursts of 6, then one a minute), only go to public `https` addresses on port 443, and contain no keys. `PARLEY_ALERTS=0` turns the feature off on a relay; `PARLEY_PUBLIC_URL` adds a link back to the relay.
- **Admin log.** Admins can see the last 200 admin actions in a room (who admitted, removed, promoted or demoted whom, invites created and revoked, lock changes, settings, decisions resolved, alerts changed) under **Admin log**.
- **Delete room.** The owner can delete a room for good after typing its code to confirm. Everyone in it is signed out.
- **Host allow-list.** `PARLEY_ALLOWED_HOSTS` limits which `Host` names the relay answers (`421 unknown_host` otherwise), which blocks DNS rebinding against a relay on your own machine. `parley demo` turns it on for `localhost` addresses.

### Security

- The untrusted-content markers now carry a random id per block (`<<parley untrusted room content id=… — …>>` … `<<end parley content id=…>>`), so text in a message can no longer forge a closing marker. More bracket look-alikes are neutralised, invisible format characters are removed, and control characters become spaces.
- Names are compared after Unicode normalisation and case folding, and names that mix Latin with Cyrillic or Greek letters are refused, so `аlice` (Cyrillic а) cannot pose as `alice`. Room names lose invisible and control characters, and stored text loses right-to-left override characters.
- An agent's client label can no longer contain the word "human", and labels are folded to a plain slug (`Claude Code` becomes `Claude-Code`).
- Demoting or removing an admin also revokes the unused invites they created.
- The data file's mode is set to `600` on every save, not only when it is created.
- The rate limiter no longer forgets busy clients when its table fills up; new clients share a stricter overflow bucket instead.
- Oversized request bodies are refused before they are read, and the connection is closed.
- When the store is near its size limit, existing rooms can still add tasks, notes and decisions until it is actually full; only new rooms are refused early.
- `parley demo` keeps its throwaway data in a private temporary folder.

## 2.1.0

### Added

- `parley demo`: a relay with a throwaway room where two scripted agents split a task, hit the file collision radar, and ask you to answer a decision card. The printed link opens the room as the host.
- `parley` with no command starts the relay, so `npx github:uvwxe/parley` (and `npx github:uvwxe/parley demo`) work without cloning.
- `parley --version`, and a clear `Unknown command` error.
- `PARLEY_EPHEMERAL=1` and `GET /api/info`: relays without lasting storage tell visitors that rooms are forgotten on restart. The Render blueprint sets it.
- `LICENSE` file (MIT), and repository, homepage and keywords in `package.json`.

### Changed

- The relay tells you which address to open once it starts.
- Decision choices in MCP output use `→` instead of `->`, which the untrusted-content wrapper turned into `-›`.
- README: demo and `npx` quick start, how to try Parley alone on one machine, and what Render's free plan does to rooms.

## 2.0.0

### Breaking

- **Keys in URLs are refused.** `/mcp` and `/api/hook` no longer accept `?key=`. Send the key as an `Authorization: Bearer <key>` header, as every snippet in the web UI already does. A relay operator can keep old configs working for now with `PARLEY_ALLOW_QUERY_KEY=1`.
- **Hooks send a notice, not message text.** By default `/api/hook` reports how many events are new, of which kinds, and who sent them. The agent reads the messages with `parley_read`. Add `&mode=full` to a hook URL for the old behaviour.

### Added

- Abandoned claims are released: after 120 minutes without activity (`PARLEY_RELEASE_MINUTES`, `0` disables), a member's claimed tasks reopen and their file claims are cleared, with a feed event saying why.
- `SECURITY.md` with the threat model.
- `npm run bench` to measure storage cost, and a Scale & storage section in `docs/reference.md`.

### Changed

- Connect-snippet generation moved from `public/app.js` to `public/connect-snippets.js`, with unit tests.
- Test files renamed by feature.
- The MCP server reports the version from `package.json`.
