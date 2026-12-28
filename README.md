# MuseApp

A Windows-first desktop shell for a persistent, user-controlled Muse web session.

## Status
Early foundation. The app scaffolding is not yet a verified production integration with Muse. DOM selectors and message submission must be validated against the current Muse web UI before relying on it.

## Requirements
- Windows 10/11
- Node.js 20+
- npm

## Development
```bash
npm install
npm run check
npm test
npm start
```

## Build
```bash
npm run build:win
```

## Session model
MuseApp uses a dedicated persistent Electron partition. The user signs in through the in-app browser once; the session is retained locally. The app can hide the browser window while monitoring the session. It does not import browser cookies or bypass Muse authentication.

## Security
- Renderer has no Node.js integration.
- Context isolation and sandboxing are enabled.
- IPC is exposed through a narrow preload bridge.
- Navigation is restricted to HTTPS and approved Muse origins.
- Session data remains in the local Electron profile.
- Do not commit credentials, cookies, tokens, or session data.

## Current limitations
- Muse page selectors are heuristic and may change.
- Actual login persistence and message round-trip require live testing.
- No claim of official extension compatibility or guaranteed unattended operation.
