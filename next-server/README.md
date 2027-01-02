# Trip companion sync server

A small server for the trip companion prototype in `../next`. It fetches one person's own
Garmin Connect activities with their Personal API key and returns them to the app.

- Every data route needs the app's sync token, which the app derives from the trip passphrase.
- Secrets live only in the host's environment settings: `GARMIN_API_KEY`, `SYNC_TOKEN_HASH`, `ALLOW_ORIGIN`.
- Recorded walks (figures and lines) are kept in the private database, table `workouts`, because Garmin allows only a few requests a day. When Garmin says wait, the saved copy is given with `wait` and `at`. Phones hand over what they already have with `POST /workouts`.
- `npm test` runs it against a stand-in for Garmin.

## Claude and other assistants (`mcp/`)

`POST /mcp` is a Model Context Protocol server: a person connects Claude to their trip and can ask about it or have
it changed by chatting. Changes are saved as the same entries the phones write, so phones pick them up at the next sync.

- `mcp/oauth.js`: sign-in. The person types the trip's phrase on a page served here. Tokens are sealed by this server; the phrase is never stored. `mcp_grants` has a row per connection (`off` cuts it off).
- `mcp/trip.js`: reads a trip from its entries and writes changes, refusing and retrying if a phone saved first. `state()` and `staleCamps()` mirror `buildState` and `dropStaleCamps` in `next/app.js`: change them together.
- `mcp/rules.js`, `mcp/engine-host.js`: run the app's own `engine.html` (fetched from `ALLOW_ORIGIN`) in a separate process with none of the server's settings, for drive times, campsites, warnings and Move days.
- `mcp/tools.js`: what an assistant can do. Every change is logged in `mcp_changes` and can be undone.
- No new settings are needed. `PUBLIC_URL` overrides the address if it isn't Render's own. Test: `TEST_DATABASE_URL=… node test-mcp.js`.
