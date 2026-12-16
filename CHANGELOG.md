# Changelog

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
