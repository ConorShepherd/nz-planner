# Trip companion sync server

A small server for the trip companion prototype in `../next`. It fetches one person's own
Garmin Connect activities with their Personal API key and returns them to the app.

- Every data route needs the app's sync token, which the app derives from the trip passphrase.
- Secrets live only in the host's environment settings: `GARMIN_API_KEY`, `SYNC_TOKEN_HASH`, `ALLOW_ORIGIN`.
- Nothing is stored on disk. The app keeps what it has synced on the phone.
- `npm test` runs it against a stand-in for Garmin.
