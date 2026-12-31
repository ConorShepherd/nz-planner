# Trip companion prototype

A separate, experimental app that opens on Today, with Plan, Map and Journal tabs.
It is not linked from the live planner and does not read or write the live plan.

- `data.js` holds an encrypted copy of the trip and a simplified coastline for the offline map. The app asks for the passphrase once per phone.
- Everything a person changes here (ticks, moved days, notes, GPX tracks, photos) is kept in that browser only.
- `sw.js` keeps the files on the phone so the app opens with no signal.
- No build step: serve this folder from any static host.
