# MuseApp

A Windows desktop companion that keeps a separate, persistent Muse browser session inside the application.

> MuseApp is an independent companion. It is not an official Muse product and does not bypass Muse authentication.

## Current status

This repository provides an embedded-browser and verified-chat foundation. It is not yet a replacement for the full MuseDesktop computer-control engine.

### Available

- Sign in to Muse in a dedicated Chromium window inside MuseApp.
- Keep the session in the persistent \`persist:museapp\` profile between app restarts.
- Hide the browser after signing in. Requests can be sent while the browser stays hidden.
- Detect the chat composer using visible, ranked selectors, not by treating any text input as proof of login.
- Wait for a changed assistant message and stable response text before reporting success.
- Serialize requests so submissions cannot overwrite each other.
- Pause monitoring without deleting the saved login, or explicitly clear the local session.
- Keep the renderer isolated from Node.js and expose a narrow IPC API.
- Publish a private, bearer-authenticated localhost bridge for MuseDesktop, with a per-launch random token in the current Windows user's AppData profile.
- Accept MuseDesktop text prompts and optional PNG/JPEG screenshots, then return only a verified Muse reply. The bridge is loopback-only, has no browser CORS access, and is removed on clean shutdown.

### Not included yet

MuseApp itself does not execute desktop actions, capture the Windows screen, or control other applications. It provides a private local bridge for the existing [MuseDesktop](https://github.com/huzaifa818/MuseDesktop) action engine. When MuseDesktop is configured to use Muse and MuseApp is running, MuseDesktop can send its prompt and its already-approved screenshot to MuseApp, receive the verified Muse reply, then continue through MuseDesktop's own action parser, policy checks and approval flow. A successful Muse chat reply alone must never be treated as proof that a PC action was performed.

## Requirements

- Windows 10 or Windows 11, 64-bit
- Node.js 22+
- npm

## Development

\`\`\`powershell
npm install
npm run check
npm test
npm start
\`\`\`

## Windows builds

\`\`\`powershell
npm run build:win
\`\`\`

The build creates an NSIS installer and a portable executable in \`release/\`.

## First sign-in

1. Start MuseApp and choose **Sign in to Muse**.
2. Complete normal Muse sign-in in the app's browser window.
3. Wait until the status reports that the Muse session is ready.
4. Hide the browser. MuseApp keeps its isolated local session and can send messages in the background.

Sign-in providers may open secure HTTPS pages during the sign-in flow. Page automation is restricted to supported Muse origins. If Muse changes its page structure, the app fails closed rather than guessing which input to use or reporting an unverified reply.

## Session and privacy model

- MuseApp uses its own persistent Electron session partition; it does not read or import Chrome or Edge cookies.
- Sign-in data remains in the current Windows user's Electron profile.
- The Muse browser is hidden by default and is only shown when the user opens it.
- Sending a message does not automatically make the browser visible.
- The app does not capture the desktop or upload screen frames in this version.
- The user can pause monitoring or clear the saved Muse session from the UI.
- No passwords, cookies, access tokens, or message contents are written to the activity log.

## Security notes

- \`nodeIntegration\` is disabled, \`contextIsolation\` is enabled, and the preload is sandboxed.
- IPC handlers reject messages that do not originate from the local application window.
- The embedded browser blocks insecure navigation and untrusted popups. Secure identity-provider navigation is allowed only during a user-started sign-in flow.
- Browser permissions are denied by default except Muse-origin notifications.
- The browser session is not exposed through a remote debugging port.

## Known limitations

Muse's website is not a stable automation API. Composer and assistant-response selectors are based on the current web interface and can change. Message sending is only reported as successful after a new assistant response is detected and remains stable. If the page cannot be identified safely, MuseApp returns an error and does not silently retry the user's message.

Desktop actions are executed by MuseDesktop, not by MuseApp. Start MuseApp and sign in first, then open MuseDesktop and select its Muse provider. The local bridge uses a random token shared through the current Windows user's AppData directory; it binds only to 127.0.0.1 and does not enable CORS. Screenshots are forwarded only when MuseDesktop includes an image in its request, so MuseDesktop's own screen-sharing and approval controls remain authoritative.
