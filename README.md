# MuseApp

A Windows desktop companion with its own persistent Muse browser session and automatic local integration with MuseDesktop.

> MuseApp is an independent companion. It is not an official Muse product and does not bypass Muse authentication.

## What it does

- Sign in to Muse once in a dedicated Chromium window inside MuseApp.
- Keep the session in the persistent Electron partition between app restarts.
- Hide the Muse browser after sign-in. Requests can continue while it stays hidden.
- Detect the chat composer using ranked, visible selectors and fail closed when the page is ambiguous.
- Verify a new, stable assistant reply before reporting a request as successful.
- Serialize requests so messages cannot overwrite one another.
- Pause monitoring without deleting the saved login, or explicitly clear the local session.
- Keep the renderer isolated from Node.js and expose a narrow, validated IPC API.
- Automatically connect to the existing MuseDesktop local provider at 127.0.0.1:8766 (or MUSEDESKTOP_PORT), pair locally, read queued tasks, and return Muse replies.

## MuseDesktop integration

Start MuseApp and sign in to Muse. Then start MuseDesktop and select its Muse provider. MuseApp automatically retries the local connection, pairs with MuseDesktop's existing loopback service, and relays the provider's prompts and optional screenshots through the saved Muse session. No Chrome or Edge bridge extension or additional browser window is required for this built-in integration.

MuseDesktop remains responsible for capturing/approving screenshots, interpreting action blocks, applying policy checks, asking for user approval, and executing desktop actions. MuseApp only sends the queued prompt and any screenshot already supplied by MuseDesktop to Muse, then returns the verified text response. A successful Muse reply is not proof that a desktop action was executed.

The built-in client uses the existing MuseDesktop local provider protocol and its default port 8766. Set MUSEDESKTOP_PORT if MuseDesktop is configured to use a different port. Keep MuseApp running while using the Muse provider. If a separate legacy browser bridge extension is also running, disable it while using the built-in client so two clients do not compete for the same queue.

## Requirements

- Windows 10 or Windows 11, 64-bit
- Node.js 22+
- npm

## Development

```powershell
npm install
npm run check
npm test
npm start
```

## Windows builds

```powershell
npm run build:win
```

The build creates an NSIS installer and a portable executable in release/.

## First sign-in

1. Start MuseApp and choose Sign in to Muse.
2. Complete normal Muse sign-in in the app's browser window.
3. Wait until the status reports that the Muse session is ready.
4. Hide the browser. MuseApp retains its isolated local session and can send messages in the background.
5. Start MuseDesktop and select its Muse provider. The integration status in MuseApp changes from waiting to connected when the local provider is available.

Sign-in providers may open secure HTTPS pages during the sign-in flow. Page automation is restricted to supported Muse origins. If Muse changes its page structure, MuseApp fails closed rather than guessing which input to use or reporting an unverified reply.

## Session and privacy model

- MuseApp uses its own persistent Electron session partition; it does not read or import Chrome or Edge cookies.
- Muse sign-in data remains in the current Windows user's Electron profile.
- The Muse browser is shown only when the user opens it; sending a message does not automatically make it visible.
- MuseApp does not capture the Windows desktop or execute desktop actions.
- MuseApp only receives screenshots included in the local MuseDesktop task queue. MuseDesktop's own screen-sharing and approval controls remain authoritative.
- The local integration binds to 127.0.0.1 and communicates with the existing MuseDesktop local service. Pairing credentials are held in memory by MuseApp and are not written to activity logs.
- The user can pause monitoring or clear the saved Muse session from the UI.
- Passwords, cookies, access tokens, and message contents are not written to the activity log.

## Security notes

- nodeIntegration is disabled, contextIsolation is enabled, and the preload is sandboxed.
- IPC handlers reject messages that do not originate from the local application window.
- The embedded browser blocks insecure navigation and untrusted popups. Secure identity-provider navigation is allowed only during a user-started sign-in flow.
- Browser permissions are denied by default except Muse-origin notifications.
- The browser session is not exposed through a remote debugging port.
- The MuseDesktop integration connects to loopback only, pairs using the existing local provider protocol, and retries when MuseDesktop is unavailable.

## Known limitations

Muse's website is not a stable automation API. Composer and assistant-response selectors are based on the current web interface and can change. Message sending is only reported as successful after a new assistant response is detected and remains stable. If the page cannot be identified safely, MuseApp returns an error and does not silently retry the user's message.

MuseApp does not execute mouse/keyboard actions, capture the desktop, or control other applications. All desktop actions continue through MuseDesktop's existing parser, policy, approval, and action engine.
