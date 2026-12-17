# Changelog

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
