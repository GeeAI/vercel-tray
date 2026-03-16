const { app, BrowserWindow, Tray, nativeImage, Notification, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { execFile } = require('child_process');

// ─── Constants ──────────────────────────────────────────
const VERCEL_API = 'https://api.vercel.com';
const POLL_MS = 10_000;
const ICON_SIZE = 32; // @2x for Retina
const SOUNDS = {
  success: '/System/Library/Sounds/Glass.aiff',
  error: '/System/Library/Sounds/Sosumi.aiff'
};

// ─── State ──────────────────────────────────────────────
let tray, mainWindow, pollTimer;
let knownStates = new Map();
let deployments = [];
let settings;

// ─── App Lifecycle ──────────────────────────────────────
app.dock?.hide();
app.whenReady().then(init);
app.on('window-all-closed', e => e.preventDefault());

function init() {
  settings = loadSettings();
  createTray();
  createWindow();
  if (settings.token) startPolling();
}

// ─── Settings Persistence ───────────────────────────────
function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); }
  catch { return { token: '' }; }
}

function saveSettingsToDisk(data) {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(data, null, 2));
  settings = data;
}

// ─── PNG Icon Generation (zero dependencies) ────────────
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (c & 1 ? 0xEDB88320 : 0);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

function createPng(w, h, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0; // filter: none
    rgba.copy(raw, y * (1 + w * 4) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function createIcon(status) {
  const s = ICON_SIZE;
  const px = Buffer.alloc(s * s * 4);
  const colors = {
    idle: [140, 140, 140],
    success: [76, 175, 80],
    building: [255, 152, 0],
    error: [244, 67, 54]
  };
  const [r, g, b] = colors[status] || colors.idle;
  const cx = s / 2, cy = s / 2, radius = s / 2 - 4;

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const i = (y * s + x) * 4;
      const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
      if (dist <= radius + 1) {
        const alpha = Math.max(0, Math.min(1, radius + 1 - dist));
        px[i] = r;
        px[i + 1] = g;
        px[i + 2] = b;
        px[i + 3] = Math.round(255 * alpha);
      }
    }
  }

  const buf = createPng(s, s, px);
  const img = nativeImage.createFromBuffer(buf, { scaleFactor: 2.0 });
  img.setTemplateImage(false);
  return img;
}

// ─── Tray ───────────────────────────────────────────────
function createTray() {
  tray = new Tray(createIcon('idle'));
  tray.setToolTip('Vercel Deployments');
  tray.on('click', toggleWindow);
}

function updateTray(status, lastTime) {
  tray.setImage(createIcon(status));
  tray.setTitle(lastTime ? ` ${timeAgo(lastTime)}` : '');
}

// ─── Window ─────────────────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 360,
    height: 480,
    show: false,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    transparent: true,
    vibrancy: 'menu',
    hasShadow: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  let hideTimeout;
  mainWindow.on('blur', () => {
    hideTimeout = setTimeout(() => mainWindow.hide(), 150);
  });
  mainWindow._clearHide = () => clearTimeout(hideTimeout);
}

function toggleWindow() {
  mainWindow._clearHide();
  if (mainWindow.isVisible()) {
    mainWindow.hide();
  } else {
    positionWindow();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('window-shown');
  }
}

function positionWindow() {
  const tb = tray.getBounds();
  const wb = mainWindow.getBounds();
  mainWindow.setPosition(
    Math.round(tb.x + tb.width / 2 - wb.width / 2),
    tb.y + tb.height + 4
  );
}

// ─── Vercel API Polling ─────────────────────────────────
function startPolling() {
  poll();
  pollTimer = setInterval(poll, POLL_MS);
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

async function poll() {
  if (!settings.token) return;
  try {
    const res = await fetch(`${VERCEL_API}/v6/deployments?limit=20`, {
      headers: { Authorization: `Bearer ${settings.token}` }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    processDeployments(data.deployments || []);
  } catch (err) {
    console.error('Poll error:', err.message);
    mainWindow?.webContents.send('error', err.message);
  }
}

function processDeployments(deps) {
  for (const d of deps) {
    const prev = knownStates.get(d.uid);
    if (prev && prev !== d.state) {
      if (d.state === 'READY') {
        notify(`${d.name} deployed`, 'Deployment successful — ready to review', 'success');
      }
      if (d.state === 'ERROR') {
        notify(`${d.name} failed`, 'Deployment error — check logs', 'error');
      }
    }
    knownStates.set(d.uid, d.state);
  }

  deployments = deps;

  const building = deps.some(d => d.state === 'BUILDING' || d.state === 'QUEUED');
  const status = building ? 'building'
    : deps[0]?.state === 'READY' ? 'success'
    : deps[0]?.state === 'ERROR' ? 'error'
    : 'idle';

  updateTray(status, deps[0]?.created);
  mainWindow?.webContents.send('deployments', deps);
}

// ─── Notifications & Sound ──────────────────────────────
function notify(title, body, type) {
  new Notification({ title, body, silent: true }).show();
  const sound = SOUNDS[type];
  if (sound) execFile('afplay', [sound]);
}

// ─── IPC Handlers ───────────────────────────────────────
ipcMain.handle('get-deployments', () => deployments);

ipcMain.handle('get-token-status', () =>
  settings.token ? `••••${settings.token.slice(-4)}` : ''
);

ipcMain.handle('save-token', (_, token) => {
  saveSettingsToDisk({ ...settings, token });
  stopPolling();
  knownStates.clear();
  startPolling();
  return true;
});

ipcMain.handle('promote', async (_, deploymentId) => {
  const dep = deployments.find(d => d.uid === deploymentId);
  if (!dep) throw new Error('Deployment not found');
  const projectId = dep.projectId || dep.name;
  const res = await fetch(`${VERCEL_API}/v1/projects/${projectId}/rollback/${deploymentId}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${settings.token}`
    }
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Promote failed (${res.status}): ${body}`);
  }
  poll(); // refresh immediately
  return true;
});

ipcMain.handle('open-url', (_, url) => shell.openExternal(url));
ipcMain.handle('quit', () => app.quit());

// ─── Utilities ──────────────────────────────────────────
function timeAgo(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}
