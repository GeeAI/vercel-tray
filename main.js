const { app, BrowserWindow, Menu, Tray, nativeImage, nativeTheme, Notification, ipcMain, screen, shell, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { execFile } = require('child_process');

const VERCEL_API = 'https://api.vercel.com';
const NETLIFY_API = 'https://api.netlify.com/api/v1';
const NETLIFY_SITE_LIMIT = 30;
const NETLIFY_DEPLOYS_PER_SITE = 3;
const POLL_MS = 10_000;
const REQUEST_TIMEOUT_MS = 15_000;
const DOKPLOY_TIMEOUT_MS = 8_000;
// After a longer gap (panel offline, Mac asleep) the feed is re-read silently instead of notifying about old results.
const NOTIFY_GAP_MS = 5 * 60_000;
// A failure needs attention until the project deploys again, or for this long.
const FAILURE_ATTENTION_MS = 3 * 24 * 60 * 60_000;
// The menu bar dot stays green for this long after a deployment, then turns idle.
const READY_MS = 60 * 60_000;
const PANEL_WIDTH = 340;
const ICON_POINTS = 16;
const SOUNDS = {
  success: '/System/Library/Sounds/Glass.aiff',
  error: '/System/Library/Sounds/Sosumi.aiff'
};

const DEFAULT_SETTINGS = {
  vercelToken: '',
  netlifyToken: '',
  dokployUrl: '',
  dokployEmail: '',
  dokployPassword: '',
  dokployCookie: '',
  dokployApiKey: '',
  dokployAuth: 'email',
  openAtLogin: true,
  notificationsEnabled: true
};
const SECRET_FIELDS = ['vercelToken', 'netlifyToken', 'dokployPassword', 'dokployCookie', 'dokployApiKey'];

const KNOWN_BUILD_STATES = new Set(['BUILDING', 'QUEUED', 'INITIALIZING']);
const SUCCESS_STATES = new Set(['READY']);
const ERROR_STATES = new Set(['ERROR']);

let tray;
let mainWindow;
let settingsWindow;
let deployments = [];
let settings;
const unreadSecrets = {}; // encrypted values that could not be read, for example while the keychain is locked
const generations = new Map(); // provider key -> number, raised when its settings change
const inFlight = new Map(); // provider key -> { generation, promise }
const feeds = new Map(); // provider key -> latest deployments
const providerErrors = new Map(); // provider key -> { kind, message }
const knownStates = new Map(); // provider key -> { at, states }

const PROVIDERS = [
  { key: 'vercel', label: 'Vercel', fields: ['vercelToken'], isConfigured: () => Boolean(settings.vercelToken), fetchDeployments: fetchVercelDeployments },
  { key: 'netlify', label: 'Netlify', fields: ['netlifyToken'], isConfigured: () => Boolean(settings.netlifyToken), fetchDeployments: fetchNetlifyDeployments },
  { key: 'dokploy', label: 'Dokploy', fields: ['dokployUrl', 'dokployAuth'], isConfigured: () => isDokployConfigured(settings), fetchDeployments: fetchDokployDeployments }
];

app.dock?.hide();
app.whenReady().then(init);
app.on('window-all-closed', (event) => event.preventDefault());

function init() {
  settings = loadSettings();
  syncOpenAtLogin();
  createAppMenu();
  createTray();
  createWindow();
  nativeTheme.on('updated', updateTray);
  startPolling();
}

// macOS registers the running .app. From source that is the bare Electron app, and from a disk image
// or a quarantined download it is a temporary path, so neither would open Deployments Tray at login.
function canOpenAtLogin() {
  return app.isPackaged && !/^\/Volumes\/|\/AppTranslocation\//.test(app.getPath('exe'));
}

function syncOpenAtLogin() {
  app.setLoginItemSettings({
    openAtLogin: canOpenAtLogin() && settings.openAtLogin !== false,
    openAsHidden: true
  });
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    const encryptedSecrets = raw.encryptedSecrets || {};
    const dokployApiKey = decryptSecret(encryptedSecrets.dokployApiKey);
    // Keep what cannot be read now, so saving another setting does not erase it. A session is simply renewed.
    for (const field of SECRET_FIELDS) {
      if (field !== 'dokployCookie' && encryptedSecrets[field] && !decryptSecret(encryptedSecrets[field])) {
        unreadSecrets[field] = encryptedSecrets[field];
      }
    }
    return {
      ...DEFAULT_SETTINGS,
      dokployUrl: raw.dokployUrl || '',
      dokployEmail: raw.dokployEmail || '',
      vercelToken: decryptSecret(encryptedSecrets.vercelToken) || raw.vercelToken || raw.token || '',
      netlifyToken: decryptSecret(encryptedSecrets.netlifyToken) || raw.netlifyToken || '',
      dokployPassword: decryptSecret(encryptedSecrets.dokployPassword) || raw.dokployPassword || '',
      dokployCookie: decryptSecret(encryptedSecrets.dokployCookie) || raw.dokployCookie || '',
      dokployApiKey,
      dokployAuth: raw.dokployAuth || (encryptedSecrets.dokployApiKey ? 'key' : 'email'),
      openAtLogin: raw.openAtLogin !== false,
      notificationsEnabled: raw.notificationsEnabled !== false
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettingsToDisk(nextSettings) {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(serializeSettings(nextSettings), null, 2));
  settings = nextSettings;
}

function serializeSettings(nextSettings) {
  const encryptedSecrets = {};

  for (const field of SECRET_FIELDS) {
    encryptedSecrets[field] = encryptSecret(nextSettings[field]) || unreadSecrets[field] || '';
  }

  return {
    version: 2,
    dokployUrl: nextSettings.dokployUrl || '',
    dokployEmail: nextSettings.dokployEmail || '',
    dokployAuth: nextSettings.dokployAuth,
    openAtLogin: nextSettings.openAtLogin !== false,
    notificationsEnabled: nextSettings.notificationsEnabled !== false,
    encryptedSecrets
  };
}

function encryptSecret(value) {
  if (!value) {
    return '';
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('macOS secure storage is not available. Try again after unlocking your keychain.');
  }
  return safeStorage.encryptString(value).toString('base64');
}

function decryptSecret(value) {
  if (!value || !safeStorage.isEncryptionAvailable()) {
    return '';
  }
  try {
    return safeStorage.decryptString(Buffer.from(value, 'base64'));
  } catch {
    return '';
  }
}

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let j = 0; j < 8; j++) {
      c = (c >>> 1) ^ (c & 1 ? 0xEDB88320 : 0);
    }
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
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0;
    rgba.copy(raw, y * (1 + w * 4) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// Each state has its own shape as well as its own colour. Shapes are in points on a 10 x 10 grid.
const inCircle = (x, y, r) => Math.hypot(x - 5, y - 5) <= r;
const DOTS = {
  idle: (x, y) => inCircle(x, y, 4.25) && !inCircle(x, y, 2.75),
  building: (x, y) => inCircle(x, y, 4.25) && (x >= 5 || !inCircle(x, y, 2.75)),
  ready: (x, y) => inCircle(x, y, 4.25),
  failed: (x, y) => Math.abs(x - 5) + Math.abs(y - 5) <= 4.6,
  problem: (x, y) => y >= 1 && y <= 9 && Math.abs(x - 5) <= (y - 1) * 0.58
};
const DOT_COLORS = {
  light: { building: [0, 104, 214], ready: [27, 127, 55], failed: [207, 19, 34], problem: [179, 83, 0] },
  dark: { building: [64, 156, 255], ready: [50, 209, 88], failed: [255, 90, 80], problem: [255, 159, 10] }
};

function drawDot(status, rgb, scale) {
  const size = ICON_POINTS * scale;
  const samples = 8;
  const offset = (ICON_POINTS - 10) / 2;
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let hits = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          if (DOTS[status]((x + (sx + 0.5) / samples) / scale - offset, (y + (sy + 0.5) / samples) / scale - offset)) {
            hits++;
          }
        }
      }
      px.set([...rgb, Math.round(255 * hits / (samples * samples))], (y * size + x) * 4);
    }
  }
  return createPng(size, size, px);
}

const iconCache = new Map();

function createIcon(status) {
  const theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  const cacheKey = `${theme}:${status}`;
  if (!iconCache.has(cacheKey)) {
    const rgb = DOT_COLORS[theme][status] || [0, 0, 0];
    const img = nativeImage.createEmpty();
    for (const scale of [1, 2]) {
      img.addRepresentation({ scaleFactor: scale, width: ICON_POINTS * scale, height: ICON_POINTS * scale, buffer: drawDot(status, rgb, scale) });
    }
    // The idle ring has no colour of its own, so macOS tints it to match the menu bar.
    img.setTemplateImage(status === 'idle');
    iconCache.set(cacheKey, img);
  }
  return iconCache.get(cacheKey);
}

function createTray() {
  tray = new Tray(createIcon('idle'));
  tray.setToolTip('Deployments Tray');
  tray.on('click', toggleWindow);
}

const isBuilding = (deployment) => KNOWN_BUILD_STATES.has(deployment.state);

// Failures that still matter: the newest deployment of its project, and recent.
function openFailures() {
  const seen = new Set();
  return deployments.filter((deployment) => {
    const isNewest = !seen.has(deployment.groupKey);
    seen.add(deployment.groupKey);
    return isNewest && ERROR_STATES.has(deployment.state) && Date.now() - deployment.created < FAILURE_ATTENTION_MS;
  });
}

function updateTray() {
  if (!tray) {
    return;
  }
  const failed = openFailures();
  const building = deployments.filter(isBuilding);
  const latest = deployments[0];
  let status = 'idle';
  let shown = latest;
  let tip = 'Deployments Tray';

  if (failed.length) {
    status = 'failed';
    shown = failed[0];
    tip = `${failed.length} failed`;
  } else if (providerErrors.size) {
    status = 'problem';
    tip = `${PROVIDERS.filter((provider) => providerErrors.has(provider.key)).map((provider) => provider.label).join(', ')}: connection problem`;
  } else if (building.length) {
    status = 'building';
    shown = building[0];
    tip = `${building.length} building`;
  } else if (latest?.state === 'READY' && Date.now() - latest.created < READY_MS) {
    status = 'ready';
  }

  tray.setImage(createIcon(status));
  tray.setTitle(shown ? shortAge(shown.created) : '', { fontType: 'monospacedDigit' });
  tray.setToolTip(tip);
}

// Only the shortcuts this app needs. The menu itself stays hidden because the app has no Dock icon.
function createAppMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'Deployments Tray',
      submenu: [
        { label: 'Settings…', accelerator: 'Command+,', click: () => openSettings() },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    { label: 'Window', submenu: [{ label: 'Close', accelerator: 'Command+W', click: closeFocusedWindow }] }
  ]));
}

function closeFocusedWindow() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused === mainWindow) {
    mainWindow.hide();
  } else {
    focused?.close();
  }
}

const WEB_PREFERENCES = {
  preload: path.join(__dirname, 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false
};

function createWindow() {
  mainWindow = new BrowserWindow({
    width: PANEL_WIDTH,
    height: 640,
    show: false,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    transparent: true,
    hasShadow: true,
    webPreferences: WEB_PREFERENCES
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  let hideTimeout;
  mainWindow.on('blur', () => {
    hideTimeout = setTimeout(() => mainWindow.hide(), 150);
  });
  mainWindow._clearHide = () => clearTimeout(hideTimeout);
}

function openSettings(page = '') {
  mainWindow?.hide();
  if (settingsWindow) {
    if (page) {
      settingsWindow.webContents.send('settings-page', page);
    }
    settingsWindow.show();
    app.focus({ steal: true });
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 592,
    height: 328,
    useContentSize: true,
    show: false,
    title: 'Deployments Tray Settings',
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 20, y: 20 },
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1f21' : '#ffffff',
    webPreferences: WEB_PREFERENCES
  });
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'), { hash: page });
  settingsWindow.once('ready-to-show', () => {
    settingsWindow?.show();
    app.focus({ steal: true });
  });
  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });
}

function toggleWindow() {
  mainWindow._clearHide();
  if (mainWindow.isVisible()) {
    mainWindow.hide();
    return;
  }
  positionWindow();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send('window-shown');
}

function positionWindow() {
  const trayBounds = tray.getBounds();
  const { workArea } = screen.getDisplayMatching(trayBounds);
  const centered = Math.round(trayBounds.x + trayBounds.width / 2 - PANEL_WIDTH / 2);
  mainWindow.setPosition(
    Math.max(workArea.x + 8, Math.min(centered, workArea.x + workArea.width - PANEL_WIDTH - 8)),
    trayBounds.y + trayBounds.height + 6
  );
}

// Changing the Dokploy sign-in that is not in use leaves the connection alone.
function activeFields(provider) {
  if (provider.key !== 'dokploy') {
    return provider.fields;
  }
  return [...provider.fields, ...(settings.dokployAuth === 'key' ? ['dokployApiKey'] : ['dokployEmail', 'dokployPassword'])];
}

function isDokployConfigured(config) {
  return Boolean(config.dokployUrl && (config.dokployAuth === 'key'
    ? config.dokployApiKey
    : config.dokployEmail && config.dokployPassword));
}

function startPolling() {
  poll();
  setInterval(poll, POLL_MS);
}

async function poll() {
  await Promise.all(PROVIDERS.map(pollProvider));
  publish();
}

// Each provider is polled on its own, so a slow or unreachable one never delays the others.
function pollProvider(provider) {
  if (!provider.isConfigured()) {
    return Promise.resolve();
  }
  const generation = generations.get(provider.key) || 0;
  const running = inFlight.get(provider.key);
  if (running?.generation === generation) {
    return running.promise;
  }

  const promise = refreshProvider(provider, () => generation === (generations.get(provider.key) || 0))
    .finally(() => {
      if (inFlight.get(provider.key)?.promise === promise) {
        inFlight.delete(provider.key);
      }
    });
  inFlight.set(provider.key, { generation, promise });
  return promise;
}

async function refreshProvider(provider, isCurrent) {
  try {
    const next = await provider.fetchDeployments();
    if (!isCurrent()) {
      return;
    }
    notifyChanges(provider.key, next);
    feeds.set(provider.key, next);
    providerErrors.delete(provider.key);
  } catch (error) {
    if (!isCurrent()) {
      return;
    }
    feeds.delete(provider.key);
    providerErrors.set(provider.key, describeError(error));
  }
  publish();
}

function resetProvider(key) {
  generations.set(key, (generations.get(key) || 0) + 1);
  feeds.delete(key);
  providerErrors.delete(key);
  knownStates.delete(key);
}

function providerError(kind, message) {
  return Object.assign(new Error(message), { kind });
}

// kind: 'offline' (no answer), 'rejected' (credential refused) or 'other'.
function describeError(error) {
  if (error.kind) {
    return { kind: error.kind, message: error.message };
  }
  if (error.name === 'TimeoutError' || error.cause) {
    return { kind: 'offline', message: 'No answer. Check the internet connection on this Mac.' };
  }
  return { kind: 'other', message: error.message || 'Could not load deployments.' };
}

async function throwHttpError(res) {
  if (res.status === 401 || res.status === 403) {
    throw providerError('rejected', 'Access token rejected. Save a new one in Settings.');
  }
  throw new Error(await safeErrorMessage(res) || `Could not load deployments (HTTP ${res.status}).`);
}

function fetchWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
}

async function fetchVercelDeployments() {
  const res = await fetchWithTimeout(`${VERCEL_API}/v6/deployments?limit=20`, {
    headers: {
      Authorization: `Bearer ${settings.vercelToken}`
    }
  });
  if (!res.ok) {
    await throwHttpError(res);
  }

  const data = await res.json();
  return (data.deployments || []).map(normalizeVercelDeployment).filter(Boolean);
}

function normalizeVercelDeployment(deployment) {
  const target = deployment.target === 'production' ? 'production' : 'preview';
  const meta = deployment.meta || {};
  const branch = target === 'preview' ? meta.githubCommitRef || meta.gitlabCommitRef || meta.bitbucketCommitRef || '' : '';
  const projectId = deployment.projectId || deployment.name;

  return {
    id: `vercel:${deployment.uid}`,
    provider: 'Vercel',
    providerKey: 'vercel',
    sourceId: deployment.uid,
    projectId,
    groupKey: `vercel:${projectId}:${target}:${branch}`,
    name: deployment.name || 'Unnamed deployment',
    state: deployment.state,
    created: Number(deployment.created) || Date.now(),
    target,
    branch,
    message: firstLine(meta.githubCommitMessage || meta.gitlabCommitMessage || meta.bitbucketCommitMessage),
    inspectorUrl: deployment.inspectorUrl || '',
    promoteAvailable: deployment.state === 'READY' && target !== 'production'
  };
}

async function fetchNetlifyDeployments() {
  const sitesRes = await fetchWithTimeout(`${NETLIFY_API}/sites?per_page=100`, {
    headers: netlifyHeaders()
  });
  if (!sitesRes.ok) {
    await throwHttpError(sitesRes);
  }

  const sites = await sitesRes.json();
  if (!Array.isArray(sites)) {
    throw new Error('Unexpected sites response');
  }

  const recentSites = sites
    .slice()
    .sort((a, b) => netlifySiteTimestamp(b) - netlifySiteTimestamp(a))
    .slice(0, NETLIFY_SITE_LIMIT);

  const deploymentsBySite = await Promise.all(recentSites.map(async (site) => {
    const deploysRes = await fetchWithTimeout(`${NETLIFY_API}/sites/${encodeURIComponent(site.id || site.name)}/deploys?per_page=${NETLIFY_DEPLOYS_PER_SITE}`, {
      headers: netlifyHeaders()
    });
    if (!deploysRes.ok) {
      const message = await safeErrorMessage(deploysRes);
      throw new Error(`${site.name || site.id}: ${message || `HTTP ${deploysRes.status}`}`);
    }
    const deploys = await deploysRes.json();
    if (!Array.isArray(deploys)) {
      throw new Error(`${site.name || site.id}: unexpected deploys response`);
    }
    return deploys.map((deployment) => normalizeNetlifyDeployment(site, deployment)).filter(Boolean);
  }));

  return deploymentsBySite
    .flat()
    .sort((a, b) => b.created - a.created)
    .slice(0, 20);
}

function netlifyHeaders() {
  return {
    Accept: 'application/json',
    Authorization: `Bearer ${settings.netlifyToken}`,
    'User-Agent': 'vercel-tray'
  };
}

function netlifySiteTimestamp(site) {
  return Date.parse(site.updated_at || site.created_at || '') || 0;
}

function normalizeNetlifyDeployment(site, deployment) {
  const target = String(deployment.context || '').toLowerCase() === 'production' ? 'production' : 'preview';
  const branch = target === 'preview' ? deployment.branch || '' : '';

  return {
    id: `netlify:${deployment.id}`,
    provider: 'Netlify',
    providerKey: 'netlify',
    sourceId: deployment.id,
    groupKey: `netlify:${site.id || site.name}:${target}:${branch}`,
    name: deployment.name || deployment.site_name || site.name || 'Netlify deployment',
    state: mapNetlifyState(deployment.state),
    created: Date.parse(deployment.created_at || deployment.updated_at || '') || Date.now(),
    target,
    branch,
    message: firstLine(deployment.title || deployment.commit_message || deployment.summary?.message)
      || (deployment.commit_ref ? `Commit ${deployment.commit_ref.slice(0, 7)}` : ''),
    inspectorUrl: getNetlifyInspectorUrl(site, deployment),
    promoteAvailable: false
  };
}

function mapNetlifyState(state) {
  switch (String(state || '').toLowerCase()) {
    case 'ready':
    case 'old':
    case 'current':
    case 'published':
      return 'READY';
    case 'error':
    case 'failed':
      return 'ERROR';
    case 'canceled':
    case 'cancelled':
    case 'skipped':
      return 'CANCELED';
    default:
      return 'BUILDING';
  }
}

function getNetlifyInspectorUrl(site, deployment) {
  const siteName = site.name || deployment.name || deployment.site_name;
  if (siteName && deployment.id) {
    return `https://app.netlify.com/sites/${encodeURIComponent(siteName)}/deploys/${deployment.id}`;
  }
  return deployment.deploy_ssl_url || deployment.deploy_url || deployment.ssl_url || deployment.url || '';
}

async function fetchDokployDeployments() {
  const config = settings;
  const { res, body } = config.dokployAuth === 'key'
    ? await fetchDokployWithApiKey(config)
    : await fetchDokployWithSession(config);

  if (!res.ok) {
    throw new Error(body?.message || `HTTP ${res.status}`);
  }
  if (!Array.isArray(body)) {
    throw new Error('Unexpected deployment response');
  }
  return body.map((deployment) => normalizeDokployDeployment(config.dokployUrl, deployment)).filter(Boolean);
}

async function fetchDokployWithApiKey(config) {
  const result = await dokployRequest(config, '/api/deployment.allCentralized', {
    headers: { 'x-api-key': config.dokployApiKey }
  });

  if (result.res.status === 401) {
    throw providerError('rejected', 'API key rejected. Create a new key in Dokploy and save it in Settings.');
  }
  if (result.res.status === 403) {
    throw new Error('This API key is not allowed to read deployments. Check the permissions of the Dokploy user it belongs to.');
  }
  return result;
}

async function fetchDokployWithSession(config) {
  const request = (cookie) => dokployRequest(config, '/api/deployment.allCentralized', { headers: { Cookie: cookie } });
  const result = await request(config.dokployCookie || await loginToDokploy(config));
  return result.res.status === 401 ? request(await loginToDokploy(config)) : result;
}

async function loginToDokploy(config) {
  const { res, body } = await dokployRequest(config, '/api/auth/sign-in/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: config.dokployEmail,
      password: config.dokployPassword
    })
  });

  if (!res.ok) {
    throw providerError(res.status === 401 ? 'rejected' : 'other', body?.message || `Sign-in failed (HTTP ${res.status}).`);
  }
  if (body?.twoFactorRedirect) {
    throw new Error('This account uses two-factor sign-in. Use a Dokploy API key in Settings instead.');
  }

  const cookieHeader = extractCookieHeader(res.headers);
  if (!cookieHeader) {
    throw new Error('Dokploy login did not return a session cookie');
  }

  // Skip saving if the settings changed while this login was running.
  if (settings.dokployUrl === config.dokployUrl
    && settings.dokployEmail === config.dokployEmail
    && settings.dokployPassword === config.dokployPassword) {
    saveSettingsToDisk({ ...settings, dokployCookie: cookieHeader });
  }
  return cookieHeader;
}

// Error text is built here from status and error codes only, so it can never contain a credential.
async function dokployRequest(config, pathname, options) {
  const origin = sanitizeBaseUrl(config.dokployUrl);
  let res;
  let text;
  try {
    res = await fetchWithTimeout(`${origin}${pathname}`, {
      ...options,
      // Following a redirect could hand the key or password to another host.
      redirect: 'manual',
      headers: {
        Accept: 'application/json',
        Origin: origin,
        Referer: `${origin}/`,
        ...options.headers
      }
    }, DOKPLOY_TIMEOUT_MS);
    text = await res.text();
  } catch (error) {
    const code = String(error?.cause?.code || '');
    if (/CERT|TLS|SSL|SIGNATURE/.test(code)) {
      throw new Error(`Secure connection to the panel failed (${code}). Check the Base URL and its certificate.`);
    }
    throw providerError('offline', 'Panel not reachable. Check that Tailscale is connected on this Mac.');
  }

  if (res.status >= 300 && res.status < 400) {
    throw new Error('The panel redirected to another address. Check that the Base URL is exact, including https.');
  }

  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Dokploy answers in JSON. Anything else comes from a proxy or firewall in front of it.
    throw providerError('offline', `No valid answer from the panel (HTTP ${res.status}). Check that Tailscale is connected on this Mac and that Dokploy is running.`);
  }
  return { res, body };
}

function normalizeDokployDeployment(baseUrl, deployment) {
  const serviceInfo = getDokployServiceInfo(deployment);
  const name = serviceInfo.name || deployment.title || 'Deployment';

  return {
    id: `dokploy:${deployment.deploymentId}`,
    provider: 'Dokploy',
    providerKey: 'dokploy',
    sourceId: deployment.deploymentId,
    groupKey: `dokploy:${deployment.applicationId || deployment.composeId || name}`,
    name,
    state: mapDokployState(deployment.status),
    created: Date.parse(deployment.createdAt || deployment.startedAt || '') || Date.now(),
    target: serviceInfo.type.toLowerCase(),
    branch: '',
    message: firstLine(getDokployMessage(deployment, serviceInfo.name)),
    inspectorUrl: serviceInfo.href ? `${baseUrl}${serviceInfo.href}` : '',
    promoteAvailable: false
  };
}

function getDokployMessage(deployment, serviceName) {
  const title = (deployment.title || '').trim();
  const description = (deployment.description || '').trim();

  if (title && !isGenericDokployTitle(title) && title !== serviceName) {
    return title;
  }

  if (description && !isDokployCommitHashDescription(description)) {
    return description;
  }

  if (title && title !== serviceName) {
    return title;
  }

  return '';
}

function isGenericDokployTitle(value) {
  return /^(deployment|manual deployment|rebuild deployment|preview deployment|rebuild preview deployment|backup)$/i.test(value);
}

function isDokployCommitHashDescription(value) {
  return /^commit:\s*[0-9a-f]{7,64}$/i.test(value);
}

function getDokployServiceInfo(deployment) {
  const application = deployment.application;
  const compose = deployment.compose;

  if (application?.environment?.project && application.environment) {
    return {
      type: 'Application',
      name: application.name,
      href: `/dashboard/project/${application.environment.project.projectId}/environment/${application.environment.environmentId}/services/application/${application.applicationId}`
    };
  }

  if (compose?.environment?.project && compose.environment) {
    return {
      type: 'Compose',
      name: compose.name,
      href: `/dashboard/project/${compose.environment.project.projectId}/environment/${compose.environment.environmentId}/services/compose/${compose.composeId}`
    };
  }

  return {
    type: 'Deploy',
    name: deployment.title || 'Deployment',
    href: ''
  };
}

function mapDokployState(status) {
  switch (status) {
    case 'running':
      return 'BUILDING';
    case 'done':
      return 'READY';
    case 'error':
      return 'ERROR';
    case 'cancelled':
      return 'CANCELED';
    default:
      return 'QUEUED';
  }
}

function notifyChanges(providerKey, nextDeployments) {
  const previous = knownStates.get(providerKey);
  const states = new Map();
  const canNotify = previous && Date.now() - previous.at < NOTIFY_GAP_MS;

  for (const deployment of nextDeployments) {
    const prevState = previous?.states.get(deployment.id);
    if (canNotify && prevState && prevState !== deployment.state) {
      if (SUCCESS_STATES.has(deployment.state)) {
        notify(`${deployment.provider}: ${deployment.name}`, 'Deployment successful — ready to review', 'success');
      }
      if (ERROR_STATES.has(deployment.state)) {
        notify(`${deployment.provider}: ${deployment.name}`, 'Deployment failed — check logs', 'error');
      }
    }
    states.set(deployment.id, deployment.state);
  }

  knownStates.set(providerKey, { at: Date.now(), states });
}

function publish() {
  deployments = [...feeds.values()].flat().sort((a, b) => b.created - a.created);
  updateTray();
  const state = snapshot();
  mainWindow?.webContents.send('state', state);
  settingsWindow?.webContents.send('state', state);
}

function snapshot() {
  const failed = openFailures();
  return {
    deployments,
    providers: PROVIDERS.map(({ key, label, isConfigured }) => ({
      key,
      label,
      configured: isConfigured(),
      loaded: feeds.has(key) || providerErrors.has(key),
      error: providerErrors.get(key) || null,
      failed: failed.filter((deployment) => deployment.providerKey === key).length,
      building: deployments.filter((deployment) => deployment.providerKey === key && isBuilding(deployment)).length
    }))
  };
}

function notify(title, body, type) {
  if (settings.notificationsEnabled === false || !Notification.isSupported()) {
    return;
  }
  new Notification({ title, body, silent: true }).show();
  const sound = SOUNDS[type];
  if (sound) {
    execFile('afplay', [sound]);
  }
}

ipcMain.handle('get-state', () => snapshot());

// Secrets never leave this process: the windows only learn whether one is saved.
ipcMain.handle('get-settings', () => ({
  vercel: { saved: Boolean(settings.vercelToken) },
  netlify: { saved: Boolean(settings.netlifyToken) },
  dokploy: {
    url: settings.dokployUrl,
    email: settings.dokployEmail,
    auth: settings.dokployAuth,
    keySaved: Boolean(settings.dokployApiKey),
    passwordSaved: Boolean(settings.dokployPassword)
  },
  openAtLogin: app.getLoginItemSettings().openAtLogin,
  openAtLoginSupported: canOpenAtLogin(),
  notificationsEnabled: settings.notificationsEnabled !== false,
  notificationsSupported: Notification.isSupported()
}));

ipcMain.handle('save-settings', async (_, updates) => {
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    throw new Error('Settings update must be an object');
  }
  const previous = settings;
  saveSettingsToDisk(normalizeSettings(previous, updates));
  if (updates.openAtLogin !== undefined) {
    syncOpenAtLogin();
  }

  const changed = PROVIDERS.filter((provider) => activeFields(provider).some((field) => previous[field] !== settings[field]));
  changed.forEach((provider) => resetProvider(provider.key));
  if (changed.length) {
    publish();
    // Wait for the first answer, so the window can say whether the new sign-in works.
    await Promise.all(changed.map(pollProvider));
  }
  return snapshot();
});

ipcMain.handle('retry', async () => {
  await poll();
  return snapshot();
});

ipcMain.handle('open-settings', (_, page) => openSettings(PROVIDERS.some(({ key }) => key === page) ? page : ''));
ipcMain.handle('hide-panel', () => mainWindow.hide());
ipcMain.on('panel-height', (_, height) => {
  if (Number.isFinite(height) && height > 0) {
    mainWindow.setSize(PANEL_WIDTH, Math.min(Math.ceil(height), 900));
    mainWindow.invalidateShadow();
  }
});

ipcMain.handle('test-notification', () => {
  if (!Notification.isSupported()) {
    throw new Error('Notifications are not supported on this Mac.');
  }
  if (settings.notificationsEnabled === false) {
    throw new Error('Turn on deployment notifications first.');
  }
  notify('Deployments Tray', 'Notifications are ready.', 'success');
  return true;
});

ipcMain.handle('promote', async (_, deploymentId) => {
  const deployment = deployments.find((item) => item.id === deploymentId);
  if (!deployment || deployment.providerKey !== 'vercel') {
    throw new Error('Promotion is only available for Vercel preview deployments');
  }

  let res;
  try {
    res = await fetchWithTimeout(`${VERCEL_API}/v1/projects/${deployment.projectId}/rollback/${deployment.sourceId}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.vercelToken}`
      }
    });
  } catch {
    throw new Error('No answer from Vercel. Check there before trying again.');
  }
  if (!res.ok) {
    const body = await safeJson(res);
    throw new Error(body?.error?.message || `Promotion failed (HTTP ${res.status}).`);
  }
  poll();
  return true;
});

ipcMain.handle('open-url', (_, url) => shell.openExternal(normalizeExternalUrl(url)));
ipcMain.handle('quit', () => app.quit());

// Only known fields are taken from a window. A secret changes when a new value is sent,
// and is deleted only when its field name is sent as `remove`.
function normalizeSettings(current, updates) {
  const next = { ...current };

  for (const field of ['vercelToken', 'netlifyToken', 'dokployApiKey']) {
    const value = String(updates[field] || '').trim();
    if (value && !/^[\x21-\x7e]+$/.test(value)) {
      throw new Error('This contains spaces or unsupported characters. Copy it again.');
    }
    next[field] = value || current[field];
  }
  next.dokployPassword = updates.dokployPassword || current.dokployPassword;
  if (SECRET_FIELDS.includes(updates.remove)) {
    next[updates.remove] = '';
    delete unreadSecrets[updates.remove];
  }

  if (updates.dokployUrl !== undefined) {
    next.dokployUrl = sanitizeBaseUrl(String(updates.dokployUrl));
  }
  if (updates.dokployEmail !== undefined) {
    next.dokployEmail = String(updates.dokployEmail).trim();
  }
  if (['key', 'email'].includes(updates.dokployAuth)) {
    next.dokployAuth = updates.dokployAuth;
  }
  for (const field of ['openAtLogin', 'notificationsEnabled']) {
    if (updates[field] !== undefined) {
      next[field] = Boolean(updates[field]);
    }
  }

  // A session belongs to one panel and one account.
  if (['dokployUrl', 'dokployEmail', 'dokployPassword'].some((field) => next[field] !== current[field])) {
    next.dokployCookie = '';
  }
  return next;
}

function sanitizeBaseUrl(value) {
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error('Dokploy URL must be a valid http(s) URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Dokploy URL must use http or https');
  }
  return parsed.origin;
}

function normalizeExternalUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value || '').trim());
  } catch {
    throw new Error('URL must be valid');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Only http(s) URLs can be opened');
  }
  return parsed.toString();
}

function extractCookieHeader(headers) {
  const setCookies = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : parseCombinedSetCookie(headers.get('set-cookie'));

  const cookiePairs = setCookies
    .map((cookie) => cookie.split(';')[0].trim())
    .filter(Boolean);

  return cookiePairs.join('; ');
}

function parseCombinedSetCookie(headerValue) {
  if (!headerValue) {
    return [];
  }
  return headerValue.split(/,(?=\s*[^;, ]+=)/);
}

async function safeJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function safeErrorMessage(res) {
  const body = await safeJson(res);
  return body?.message || body?.error?.message || '';
}

function firstLine(value) {
  return String(value || '').trim().split('\n')[0];
}

// Menu bar time: whole minutes, so the item rarely changes width.
function shortAge(ts) {
  const minutes = Math.floor((Date.now() - ts) / 60_000);
  if (minutes < 1) {
    return '<1m';
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
