const { app, BrowserWindow, Tray, nativeImage, Notification, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { execFile } = require('child_process');

const VERCEL_API = 'https://api.vercel.com';
const NETLIFY_API = 'https://api.netlify.com/api/v1';
const NETLIFY_SITE_LIMIT = 30;
const NETLIFY_DEPLOYS_PER_SITE = 3;
const POLL_MS = 10_000;
const ICON_SIZE = 32;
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
  dokployCookie: ''
};

const KNOWN_BUILD_STATES = new Set(['BUILDING', 'QUEUED']);
const SUCCESS_STATES = new Set(['READY']);
const ERROR_STATES = new Set(['ERROR']);

let tray;
let mainWindow;
let pollTimer;
let knownStates = new Map();
let deployments = [];
let settings;

app.dock?.hide();
app.whenReady().then(init);
app.on('window-all-closed', (event) => event.preventDefault());

function init() {
  settings = loadSettings();
  createTray();
  createWindow();
  startPolling();
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    return {
      ...DEFAULT_SETTINGS,
      ...raw,
      vercelToken: raw.vercelToken || raw.token || ''
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettingsToDisk(nextSettings) {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(nextSettings, null, 2));
  settings = nextSettings;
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

function createIcon(status) {
  const px = Buffer.alloc(ICON_SIZE * ICON_SIZE * 4);
  const colors = {
    idle: [140, 140, 140],
    success: [76, 175, 80],
    building: [255, 152, 0],
    error: [244, 67, 54]
  };
  const [r, g, b] = colors[status] || colors.idle;
  const cx = ICON_SIZE / 2;
  const cy = ICON_SIZE / 2;
  const radius = ICON_SIZE / 2 - 4;

  for (let y = 0; y < ICON_SIZE; y++) {
    for (let x = 0; x < ICON_SIZE; x++) {
      const i = (y * ICON_SIZE + x) * 4;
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

  const img = nativeImage.createFromBuffer(createPng(ICON_SIZE, ICON_SIZE, px), { scaleFactor: 2.0 });
  img.setTemplateImage(false);
  return img;
}

function createTray() {
  tray = new Tray(createIcon('idle'));
  tray.setToolTip('Deployments');
  tray.on('click', toggleWindow);
}

function updateTray(status, lastTime) {
  tray.setImage(createIcon(status));
  tray.setTitle(lastTime ? ` ${timeAgo(lastTime)}` : '');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 404,
    height: 640,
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
    return;
  }
  positionWindow();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send('window-shown');
}

function positionWindow() {
  const trayBounds = tray.getBounds();
  const windowBounds = mainWindow.getBounds();
  mainWindow.setPosition(
    Math.round(trayBounds.x + trayBounds.width / 2 - windowBounds.width / 2),
    trayBounds.y + trayBounds.height + 4
  );
}

function hasConfiguredProvider() {
  return Boolean(settings.vercelToken || settings.netlifyToken || (settings.dokployUrl && settings.dokployEmail && settings.dokployPassword));
}

function startPolling() {
  stopPolling();
  poll();
  pollTimer = setInterval(poll, POLL_MS);
}

function stopPolling() {
  if (!pollTimer) {
    return;
  }
  clearInterval(pollTimer);
  pollTimer = null;
}

async function poll() {
  try {
    if (!hasConfiguredProvider()) {
      deployments = [];
      updateTray('idle');
      mainWindow?.webContents.send('deployments', deployments);
      mainWindow?.webContents.send('error', '');
      return;
    }

    const allDeployments = [];
    const errors = [];

    if (settings.vercelToken) {
      try {
        const vercelDeployments = await fetchVercelDeployments();
        allDeployments.push(...vercelDeployments);
      } catch (error) {
        errors.push(`Vercel: ${error.message}`);
      }
    }

    if (settings.netlifyToken) {
      try {
        const netlifyDeployments = await fetchNetlifyDeployments();
        allDeployments.push(...netlifyDeployments);
      } catch (error) {
        errors.push(`Netlify: ${error.message}`);
      }
    }

    if (settings.dokployUrl && settings.dokployEmail && settings.dokployPassword) {
      try {
        const dokployDeployments = await fetchDokployDeployments();
        allDeployments.push(...dokployDeployments);
      } catch (error) {
        errors.push(`Dokploy: ${error.message}`);
      }
    }

    allDeployments.sort((a, b) => b.created - a.created);
    processDeployments(allDeployments);
    mainWindow?.webContents.send('error', errors.join(' | '));
  } catch (error) {
    console.error('Poll error:', error);
    mainWindow?.webContents.send('error', error.message || 'Polling failed');
  }
}

async function fetchVercelDeployments() {
  const res = await fetch(`${VERCEL_API}/v6/deployments?limit=20`, {
    headers: {
      Authorization: `Bearer ${settings.vercelToken}`
    }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const data = await res.json();
  return (data.deployments || []).map(normalizeVercelDeployment).filter(Boolean);
}

function normalizeVercelDeployment(deployment) {
  return {
    id: `vercel:${deployment.uid}`,
    provider: 'Vercel',
    providerKey: 'vercel',
    sourceId: deployment.uid,
    projectId: deployment.projectId || deployment.name,
    name: deployment.name || 'Unnamed deployment',
    state: deployment.state,
    created: Number(deployment.created) || Date.now(),
    badgeText: deployment.target === 'production' ? 'production' : 'preview',
    badgeTone: deployment.target === 'production' ? 'production' : 'preview',
    detailText: deployment.meta?.githubCommitMessage || '',
    subdetailText: '',
    inspectorUrl: deployment.inspectorUrl || '',
    promoteAvailable: deployment.state === 'READY' && deployment.target !== 'production'
  };
}

async function fetchNetlifyDeployments() {
  const sitesRes = await fetch(`${NETLIFY_API}/sites?per_page=100`, {
    headers: netlifyHeaders()
  });
  if (!sitesRes.ok) {
    const message = await safeErrorMessage(sitesRes);
    throw new Error(message || `HTTP ${sitesRes.status}`);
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
    const deploysRes = await fetch(`${NETLIFY_API}/sites/${encodeURIComponent(site.id || site.name)}/deploys?per_page=${NETLIFY_DEPLOYS_PER_SITE}`, {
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
  const state = mapNetlifyState(deployment.state);
  const created = Date.parse(deployment.created_at || deployment.updated_at || '') || Date.now();
  const name = deployment.name || deployment.site_name || site.name || 'Netlify deployment';
  const badgeText = getNetlifyBadgeText(deployment);
  const detailText = getNetlifyDetailText(deployment);
  const subdetailText = getNetlifySubdetailText(deployment, badgeText);

  return {
    id: `netlify:${deployment.id}`,
    provider: 'Netlify',
    providerKey: 'netlify',
    sourceId: deployment.id,
    name,
    state,
    created,
    badgeText,
    badgeTone: badgeText === 'production' ? 'production' : 'preview',
    detailText,
    subdetailText: subdetailText === detailText ? '' : subdetailText,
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

function getNetlifyBadgeText(deployment) {
  const context = String(deployment.context || '').toLowerCase();
  if (context === 'production') {
    return 'production';
  }
  return deployment.branch || deployment.context || 'deploy';
}

function getNetlifyDetailText(deployment) {
  return deployment.title || deployment.commit_message || deployment.summary?.message || '';
}

function getNetlifySubdetailText(deployment, badgeText) {
  const parts = [
    deployment.context,
    deployment.branch,
    deployment.commit_ref ? deployment.commit_ref.slice(0, 7) : ''
  ].filter(Boolean);

  return parts
    .filter((part, index) => parts.indexOf(part) === index)
    .filter((part) => part !== badgeText)
    .join(' • ');
}

function getNetlifyInspectorUrl(site, deployment) {
  const siteName = site.name || deployment.name || deployment.site_name;
  if (siteName && deployment.id) {
    return `https://app.netlify.com/sites/${encodeURIComponent(siteName)}/deploys/${deployment.id}`;
  }
  return deployment.deploy_ssl_url || deployment.deploy_url || deployment.ssl_url || deployment.url || '';
}

async function fetchDokployDeployments() {
  const sessionCookie = await ensureDokploySession();
  let res = await fetchDokployEndpoint(sessionCookie);

  if (res.status === 401) {
    const refreshedCookie = await loginToDokploy();
    res = await fetchDokployEndpoint(refreshedCookie);
  }

  if (!res.ok) {
    const message = await safeErrorMessage(res);
    throw new Error(message || `HTTP ${res.status}`);
  }

  const data = await res.json();
  if (!Array.isArray(data)) {
    throw new Error('Unexpected deployment response');
  }
  return data.map((deployment) => normalizeDokployDeployment(settings.dokployUrl, deployment)).filter(Boolean);
}

async function fetchDokployEndpoint(cookieHeader) {
  const { origin, referer } = dokployRequestContext();
  return fetch(`${settings.dokployUrl}/api/deployment.allCentralized`, {
    headers: {
      Accept: 'application/json',
      Origin: origin,
      Referer: referer,
      Cookie: cookieHeader
    }
  });
}

async function ensureDokploySession() {
  if (settings.dokployCookie) {
    return settings.dokployCookie;
  }
  return loginToDokploy();
}

async function loginToDokploy() {
  const { origin, referer } = dokployRequestContext();
  const res = await fetch(`${settings.dokployUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: origin,
      Referer: referer
    },
    body: JSON.stringify({
      email: settings.dokployEmail,
      password: settings.dokployPassword
    })
  });

  const body = await safeJson(res);
  if (!res.ok) {
    throw new Error(body?.message || `Login failed (${res.status})`);
  }
  if (body?.twoFactorRedirect) {
    throw new Error('2FA-protected Dokploy accounts are not supported yet');
  }

  const cookieHeader = extractCookieHeader(res.headers);
  if (!cookieHeader) {
    throw new Error('Dokploy login did not return a session cookie');
  }

  saveSettingsToDisk({ ...settings, dokployCookie: cookieHeader });
  return cookieHeader;
}

function dokployRequestContext() {
  const origin = sanitizeBaseUrl(settings.dokployUrl);
  return {
    origin,
    referer: `${origin}/`
  };
}

function normalizeDokployDeployment(baseUrl, deployment) {
  const serviceInfo = getDokployServiceInfo(deployment);
  const state = mapDokployState(deployment.status);
  const created = Date.parse(deployment.createdAt || deployment.startedAt || '') || Date.now();
  const detailText = '';
  const subdetailText = getDokployMessage(deployment, serviceInfo.name);

  return {
    id: `dokploy:${deployment.deploymentId}`,
    provider: 'Dokploy',
    providerKey: 'dokploy',
    sourceId: deployment.deploymentId,
    name: serviceInfo.name || deployment.title || 'Deployment',
    state,
    created,
    badgeText: serviceInfo.type,
    badgeTone: serviceInfo.type === 'Compose' ? 'preview' : 'production',
    detailText,
    subdetailText: subdetailText === detailText ? '' : subdetailText,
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
      projectName: application.environment.project.name,
      environmentName: application.environment.name,
      href: `/dashboard/project/${application.environment.project.projectId}/environment/${application.environment.environmentId}/services/application/${application.applicationId}`
    };
  }

  if (compose?.environment?.project && compose.environment) {
    return {
      type: 'Compose',
      name: compose.name,
      projectName: compose.environment.project.name,
      environmentName: compose.environment.name,
      href: `/dashboard/project/${compose.environment.project.projectId}/environment/${compose.environment.environmentId}/services/compose/${compose.composeId}`
    };
  }

  return {
    type: 'Deploy',
    name: deployment.title || 'Deployment',
    projectName: '',
    environmentName: '',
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

function processDeployments(nextDeployments) {
  const nextKnownStates = new Map();

  for (const deployment of nextDeployments) {
    const prevState = knownStates.get(deployment.id);
    if (prevState && prevState !== deployment.state) {
      if (SUCCESS_STATES.has(deployment.state)) {
        notify(`${deployment.provider}: ${deployment.name}`, 'Deployment successful — ready to review', 'success');
      }
      if (ERROR_STATES.has(deployment.state)) {
        notify(`${deployment.provider}: ${deployment.name}`, 'Deployment failed — check logs', 'error');
      }
    }
    nextKnownStates.set(deployment.id, deployment.state);
  }

  knownStates = nextKnownStates;
  deployments = nextDeployments;

  const hasBuilding = nextDeployments.some((deployment) => KNOWN_BUILD_STATES.has(deployment.state));
  const latest = nextDeployments[0];
  const trayStatus = hasBuilding
    ? 'building'
    : latest?.state === 'READY'
      ? 'success'
      : latest?.state === 'ERROR'
        ? 'error'
        : 'idle';

  updateTray(trayStatus, latest?.created);
  mainWindow?.webContents.send('deployments', deployments);
}

function notify(title, body, type) {
  new Notification({ title, body, silent: true }).show();
  const sound = SOUNDS[type];
  if (sound) {
    execFile('afplay', [sound]);
  }
}

ipcMain.handle('get-deployments', () => deployments);

ipcMain.handle('get-settings-status', () => ({
  vercel: settings.vercelToken ? `••••${settings.vercelToken.slice(-4)}` : '',
  netlify: settings.netlifyToken ? `••••${settings.netlifyToken.slice(-4)}` : '',
  dokploy: settings.dokployUrl && settings.dokployEmail
    ? `${safeHost(settings.dokployUrl)} • ${settings.dokployEmail}`
    : ''
}));

ipcMain.handle('get-settings-form', () => ({
  vercelConfigured: Boolean(settings.vercelToken),
  netlifyConfigured: Boolean(settings.netlifyToken),
  dokployUrl: settings.dokployUrl || '',
  dokployEmail: settings.dokployEmail || '',
  dokployConfigured: Boolean(settings.dokployUrl && settings.dokployEmail && settings.dokployPassword)
}));

ipcMain.handle('save-settings', async (_, updates) => {
  const nextSettings = normalizeSettings(settings, updates);
  saveSettingsToDisk(nextSettings);
  knownStates.clear();
  deployments = [];
  startPolling();
  return true;
});

ipcMain.handle('promote', async (_, deploymentId) => {
  const deployment = deployments.find((item) => item.id === deploymentId);
  if (!deployment || deployment.providerKey !== 'vercel') {
    throw new Error('Promotion is only available for Vercel preview deployments');
  }

  const res = await fetch(`${VERCEL_API}/v1/projects/${deployment.projectId}/rollback/${deployment.sourceId}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${settings.vercelToken}`
    }
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Promote failed (${res.status}): ${body}`);
  }
  poll();
  return true;
});

ipcMain.handle('open-url', (_, url) => shell.openExternal(url));
ipcMain.handle('quit', () => app.quit());

function normalizeSettings(currentSettings, updates) {
  const merged = {
    ...currentSettings,
    ...updates
  };

  if (merged.dokployUrl) {
    merged.dokployUrl = sanitizeBaseUrl(merged.dokployUrl);
  }

  const previousDokployIdentity = [
    currentSettings.dokployUrl,
    currentSettings.dokployEmail,
    currentSettings.dokployPassword
  ].join('|');
  const nextDokployIdentity = [
    merged.dokployUrl,
    merged.dokployEmail,
    merged.dokployPassword
  ].join('|');

  if (previousDokployIdentity !== nextDokployIdentity || !merged.dokployUrl || !merged.dokployEmail || !merged.dokployPassword) {
    merged.dokployCookie = '';
  }

  merged.vercelToken = (merged.vercelToken || '').trim();
  merged.netlifyToken = (merged.netlifyToken || '').trim();
  merged.dokployEmail = (merged.dokployEmail || '').trim();
  merged.dokployPassword = merged.dokployPassword || '';
  merged.dokployUrl = merged.dokployUrl || '';

  return merged;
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

function safeHost(value) {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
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
  return body?.message || '';
}

function timeAgo(ts) {
  const seconds = Math.floor((Date.now() - ts) / 1000);
  if (seconds < 60) {
    return 'just now';
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  return `${Math.floor(hours / 24)}d ago`;
}
