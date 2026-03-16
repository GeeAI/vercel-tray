# Vercel Tray

A lightweight macOS menu bar app that monitors your Vercel deployments in real time. Get instant notifications with distinct sounds when deployments succeed or fail.

![macOS](https://img.shields.io/badge/platform-macOS-lightgrey)
![Electron](https://img.shields.io/badge/built%20with-Electron-47848f)

## Features

- **Real-time monitoring** — polls the Vercel API every 10 seconds for deployment changes
- **Sound notifications** — distinct audio cues for success (Glass chime) and failure (Sosumi alert)
- **macOS native notifications** — system notifications with deployment name and status
- **Menu bar status** — colored dot icon (green/yellow/red/gray) + time since last deployment
- **Deployment details** — project name, status, target environment, commit message, and relative timestamp
- **Click to open** — click any deployment to open it directly in Vercel's dashboard
- **Zero runtime dependencies** — tray icons are generated programmatically using Node's built-in `zlib`

## Prerequisites

- macOS 11+ (Big Sur or later)
- [Node.js](https://nodejs.org/) 18+
- A [Vercel account](https://vercel.com) with an API token

## Installation

```bash
# Clone the repository
git clone <your-repo-url> vercel-tray
cd vercel-tray

# Install dependencies
npm install
```

## Getting a Vercel API Token

1. Go to [vercel.com/account/tokens](https://vercel.com/account/tokens)
2. Click **Create Token**
3. Name it (e.g. `tray-app`), set scope to your account, and choose an expiration
4. Copy the generated token

## Usage

```bash
# Start the app
npm start
```

1. A **colored dot** appears in your macOS menu bar
2. Click it to open the deployment panel
3. Click **Settings** at the bottom
4. Paste your Vercel API token and click **Save**
5. Deployments will start appearing immediately

### Menu Bar Indicators

| Icon Color | Meaning |
|------------|---------|
| Gray | Idle / no token configured |
| Yellow (pulsing) | Deployment building or queued |
| Green | Latest deployment succeeded |
| Red | Latest deployment failed |

The menu bar also shows the time since the last deployment (e.g. `3m ago`).

### Sounds

| Event | Sound |
|-------|-------|
| Deployment succeeded | Glass chime (`/System/Library/Sounds/Glass.aiff`) |
| Deployment failed | Sosumi alert (`/System/Library/Sounds/Sosumi.aiff`) |

### Deployment Panel

Each deployment entry shows:
- **Status dot** with color matching the deployment state
- **Project name**
- **State label** (Ready, Building, Queued, Error, Canceled)
- **Relative time** (e.g. `5m ago`)
- **Target environment** badge (production, preview)
- **Git commit message** (for GitHub-linked projects)

Click any deployment to open its detail page on Vercel.

## Building a Standalone App

To package as a native `.app` bundle:

```bash
# Install electron-builder (included as devDependency)
npm run build
```

This creates a distributable app in the `dist/` folder.

## Project Structure

```
vercel-tray/
├── main.js          # Electron main process — tray, polling, notifications, icon generation
├── preload.js       # Context bridge for secure IPC between main and renderer
├── index.html       # Dropdown UI — deployment list, settings, styling
├── package.json     # Dependencies and build configuration
└── README.md
```

## How It Works

1. **Authentication** — uses a Vercel Personal Access Token stored locally in `~/Library/Application Support/vercel-tray/settings.json`
2. **Polling** — fetches `GET /v6/deployments?limit=20` every 10 seconds
3. **State tracking** — compares each deployment's current state against the previously known state
4. **Notifications** — when a state transition is detected (e.g. `BUILDING` → `READY` or `BUILDING` → `ERROR`), a macOS notification is shown and a sound plays
5. **Tray icon** — PNG icons are generated at runtime from raw RGBA pixel data using a zero-dependency PNG encoder built on Node's `zlib`

## Configuration

Settings are stored at:
```
~/Library/Application Support/vercel-tray/settings.json
```

Currently supported settings:
- `token` — your Vercel API token

## License

MIT
