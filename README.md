# Vercel Tray

A lightweight macOS menu bar app that monitors deployments from Vercel, Netlify, and Dokploy in real time, with instant notifications when deployments succeed or fail.

![macOS](https://img.shields.io/badge/platform-macOS-lightgrey)
![Electron](https://img.shields.io/badge/built%20with-Electron-47848f)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/tray-dark.png">
  <img src="docs/tray-light.png" width="340" alt="The tray panel: provider status at the top, then search and the list of recent deployments">
</picture>

## Features

- Real-time polling for Vercel, Netlify, and Dokploy deployments every 10 seconds
- macOS notifications with success and failure sounds
- A menu bar dot that shows the overall state, with the age of the deployment behind it
- One merged feed with search, plus filters by provider and by state
- Vercel preview promotion from the feed, with a confirmation step
- A separate settings window, and light and dark mode
- Netlify deploy monitoring with personal access token authentication
- Dokploy sign-in with an API key (works with two-factor accounts) or with email and password
- Zero runtime dependencies for tray icons

## Provider Setup

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/settings-dark.png">
  <img src="docs/settings-light.png" width="592" alt="The settings window on the Dokploy page, signed in with an API key">
</picture>

### Vercel

1. Generate a token at [vercel.com/account/tokens](https://vercel.com/account/tokens)
2. Open **Settings… > Vercel**, paste it and save

### Netlify

1. Generate a personal access token from Netlify user settings, under Applications
2. Open **Settings… > Netlify**, paste it and save
3. The app loads your sites, polls recent deploys for the most recently updated sites, and merges them into the deployment feed

### Dokploy

Open **Settings… > Dokploy**, enter your base URL and choose how to sign in:

**API key (recommended, required for accounts with two-factor on)**

1. In Dokploy, open Settings > Profile > API/CLI Keys and create a key for your organization
2. Leave rate limiting off for the key, or allow more than 6 requests per minute, because the app polls every 10 seconds
3. Choose **API key**, paste the key and save

The app polls `/api/deployment.allCentralized` with the key in the `x-api-key` header. Email and password are not needed and not used.

**Email and password**

1. Choose **Email and password**, enter both and save
2. The app signs in through Dokploy's standard `/api/auth/sign-in/email` flow and polls the same endpoint with the returned session cookie

Notes:

- Saved keys, tokens and passwords are never shown again. Use **Replace** to save a new one or **Remove…** to delete it
- The app can keep both an API key and a password. The **Sign in with** choice decides which one is used
- Changing the base URL keeps the saved key and password and sends them to the new address, so check it before saving
- The feed includes the Dokploy deployments that the key or signed-in user can see

Troubleshooting:

- **API key rejected**: the key was deleted, has expired or hit its rate limit. Create a new one and save it
- **Panel not reachable**: if your panel is only available over Tailscale, check that Tailscale is connected on this Mac. An API key replaces the password, not the network connection
- The app keeps retrying and recovers on its own. After a gap of more than 5 minutes, deployments that finished in the meantime appear in the feed without a notification
- A Dokploy problem does not affect Vercel or Netlify

## Install

Build the app, then drag it from the disk image to Applications and open it from there:

```bash
npm install
npm run build
open dist/*.dmg
```

It then opens by itself each time you log in to your Mac. You can turn this off in **Settings… > General**.

To run it from source while developing, use `npm start`. Opening at login does not work in that mode.

## Usage

The menu bar item is a small shape and a time. When several apply, the first in this list is shown:

| Shape | Meaning | Time next to it |
| --- | --- | --- |
| Red diamond | The newest deployment of a project failed in the last 3 days | Since that deployment |
| Orange triangle | A provider cannot be reached or refused the sign-in | Since the latest deployment |
| Blue half-filled circle | A deployment is building | Since it started |
| Green circle | The latest deployment succeeded in the last hour | Since that deployment |
| Outline circle | Nothing needs attention | Since the latest deployment |

Click it to open the feed. Click a provider to show only its deployments, and click a deployment to open it in the browser.

## macOS Startup and Notifications

Open **Settings… > General**:

- **Open at login** is on by default. It needs the installed app in Applications, not `npm start` or the disk image.
- Turn on **Deployment notifications** to allow deployment success/failure alerts.
- Click **Send** next to **Test alert** once after installing the app. macOS may show the notification permission prompt the first time.

If notifications do not appear, open:

```text
System Settings > Notifications > Deployments Tray
```

Then allow notifications for the app.

## Project Structure

```text
vercel-tray/
├── main.js          # polling, menu bar item, windows, saved settings
├── preload.js       # the calls the windows may make
├── index.html       # deployment feed
├── panel.js
├── settings.html    # settings window
├── settings.js
├── ui.js            # helpers shared by both windows
├── package.json
├── docs/            # README screenshots
└── README.md
```

## Configuration

Settings are stored in:

```text
~/Library/Application Support/vercel-tray/settings.json
```

Stored settings currently include plaintext provider metadata plus encrypted credentials:

- `dokployUrl`
- `dokployEmail`
- `dokployAuth` (`key` or `email`)
- encrypted `vercelToken`
- encrypted `netlifyToken`
- encrypted `dokployPassword`
- encrypted `dokployCookie`
- encrypted `dokployApiKey`

Older plaintext settings are migrated the next time settings are saved.

## Release

### Local test build

Use this when you only need a DMG for yourself or trusted testers:

```bash
npm install
npm run build
open dist/
```

The unsigned DMG is created in `dist/`. macOS may warn testers because this build is not signed with an Apple Developer ID certificate.

### Public macOS release

Before distributing publicly, you need:

1. An active Apple Developer Program account.
2. Xcode installed and opened at least once.
3. A `Developer ID Application` certificate installed in Keychain Access.
4. An app-specific password for your Apple ID.
5. Your Apple Developer Team ID.

Set the signing and notarization environment variables before running the release build:

```bash
export CSC_NAME="Developer ID Application: Your Name (TEAMID)"
export APPLE_ID="you@example.com"
export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"
export APPLE_TEAM_ID="TEAMID"
npm run release:mac
```

When configured correctly, electron-builder signs the app, submits it to Apple's notary service, staples the notarization ticket, and writes the DMG to `dist/`.

If the build output says `falling back to ad-hoc signature` or `skipped macOS notarization`, the app is not ready for public distribution yet.

## License

MIT
