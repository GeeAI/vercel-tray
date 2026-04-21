# Vercel Tray

A lightweight macOS menu bar app that monitors deployments from Vercel, Netlify, and Dokploy in real time, with instant notifications when deployments succeed or fail.

![macOS](https://img.shields.io/badge/platform-macOS-lightgrey)
![Electron](https://img.shields.io/badge/built%20with-Electron-47848f)

## Features

- Real-time polling for Vercel, Netlify, and Dokploy deployments every 10 seconds
- macOS notifications with success and failure sounds
- Single merged deployment feed sorted by most recent activity
- Provider badges so Vercel, Netlify, and Dokploy deployments are easy to distinguish
- Vercel preview promotion still available from the tray
- Netlify deploy monitoring with personal access token authentication
- Dokploy login via normal email/password session, no API key required
- Zero runtime dependencies for tray icons

## Provider Setup

### Vercel

1. Generate a token at [vercel.com/account/tokens](https://vercel.com/account/tokens)
2. Open the tray window and paste it into the Vercel section

### Netlify

1. Generate a personal access token from Netlify user settings, under Applications
2. Open the tray window and paste it into the Netlify section
3. The app loads your sites, polls recent deploys for the most recently updated sites, and merges them into the deployment feed

### Dokploy

1. Use your Dokploy base URL, email, and password in the Dokploy section
2. The app signs in through Dokploy's standard `/api/auth/sign-in/email` flow
3. It then polls `/api/deployment.allCentralized` with the returned session cookie

Notes:

- Dokploy API keys are not required
- Dokploy accounts with 2FA are not supported yet
- The merged feed includes all Dokploy deployments visible to the signed-in user

## Usage

```bash
npm install
npm start
```

The tray icon turns:

- Gray when nothing is configured
- Yellow while any deployment is building
- Green when the latest completed deployment succeeded
- Red when the latest completed deployment failed

## Project Structure

```text
vercel-tray/
├── main.js
├── preload.js
├── index.html
├── package.json
└── README.md
```

## Configuration

Settings are stored in:

```text
~/Library/Application Support/vercel-tray/settings.json
```

Stored settings currently include:

- `vercelToken`
- `netlifyToken`
- `dokployUrl`
- `dokployEmail`
- `dokployPassword`
- `dokployCookie`

## License

MIT
