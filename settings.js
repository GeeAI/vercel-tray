const api = window.deploymentsApi;
const PAGES = { general: 'General', vercel: 'Vercel', netlify: 'Netlify', dokploy: 'Dokploy' };
const HELP = {
  vercel: 'Create a token at vercel.com › Settings › Tokens.',
  netlify: 'Create a token at app.netlify.com › User settings › Applications.',
  key: 'Create a key in Dokploy › Settings › Profile › API/CLI Keys. It also works with two-factor sign-in.',
  email: 'For accounts with two-factor sign-in, use an API key.'
};
const ICONS = {
  ok: [{ cx: 8, cy: 8, r: 6.25 }, 'M5.4 8.2 7.2 10l3.4-4'],
  warn: ['M8 2.2 14.3 13.2H1.7Z', 'M8 6.5v3', 'M8 11.4v.01'],
  none: [{ cx: 8, cy: 8, r: 6.25, 'stroke-dasharray': '2 2.4' }],
  busy: ['M14.25 8A6.25 6.25 0 1 1 8 1.75'],
  general: ['M2 4.75h6.5m3.5 0h2M2 11.25h2m3.5 0H14', { cx: 10.25, cy: 4.75, r: 1.75 }, { cx: 5.75, cy: 11.25, r: 1.75 }]
};
const CLEAN = { method: null, editing: false, draft: '', email: null, url: null, urlError: false, asking: false, saveError: '' };

let settings;
let providers = {};
let lastProviders = '';
let page = PAGES[location.hash.slice(1)] ? location.hash.slice(1) : 'general';
let busy = ''; // the form being checked: 'url' or 'secret'
let sent = '';
let sentTimer;
let form = { ...CLEAN };

const focus = (id) => document.getElementById(id)?.focus();
const button = (id, label, onclick, props = {}) => h('button', { type: 'button', id, class: 'sw-btn', onclick, ...props }, label);

// ---------- what the current page is about

function context() {
  const provider = providers[page];
  if (page !== 'dokploy') {
    return { field: `${page}Token`, name: 'Access token', short: 'token', saved: settings[page].saved, active: true, help: HELP[page], error: provider.error };
  }
  const method = form.method ?? settings.dokploy.auth;
  const active = method === settings.dokploy.auth;
  const isKey = method === 'key';
  return {
    method,
    isKey,
    active,
    field: isKey ? 'dokployApiKey' : 'dokployPassword',
    name: isKey ? 'API key' : 'Password',
    short: isKey ? 'key' : 'password',
    saved: isKey ? settings.dokploy.keySaved : settings.dokploy.passwordSaved,
    help: HELP[method],
    error: active ? provider.error : null,
    url: form.url ?? settings.dokploy.url,
    email: form.email ?? settings.dokploy.email,
    urlDirty: form.url !== null && form.url !== settings.dokploy.url,
    emailDirty: !isKey && form.email !== null && form.email !== settings.dokploy.email
  };
}

function status() {
  const provider = providers[page];
  if (busy || (provider.configured && !provider.loaded)) {
    return ['busy', 'sw-dim sw-spin', 'Checking'];
  }
  if (!provider.configured) {
    return ['none', 'sw-dim', 'Not connected'];
  }
  if (provider.error) {
    return ['warn', 'sw-orange', provider.error.kind === 'offline' ? 'Not reachable' : 'Not connected'];
  }
  return ['ok', 'sw-green', 'Connected'];
}

const canSaveSecret = (ctx) => !busy
  && Boolean(form.draft.trim() || (ctx.saved && ctx.emailDirty))
  && (page !== 'dokploy' || ctx.isKey || ctx.email.includes('@'));
const isRejected = (ctx) => ctx.saved && ctx.error?.kind === 'rejected';

// ---------- rendering

function render() {
  const pane = page === 'general' ? renderGeneral() : renderProvider();
  replaceKeepingFocus(document.getElementById('app'),
    h('div', { class: 'sw-body', inert: form.asking },
      h('nav', { class: 'sw-side', 'aria-label': 'Settings' }, Object.entries(PAGES).map(renderNavItem)),
      h('main', { class: 'sw-pane' }, pane)),
    form.asking ? renderAlert() : null);
}

function renderNavItem([key, name]) {
  const error = providers[key]?.error;
  return h('button', {
    type: 'button', id: `nav-${key}`, class: 'sw-nav', 'aria-current': key === page ? 'page' : 'false', onclick: () => showPage(key)
  },
  key === 'general'
    ? h('span', { class: 'sw-navicon' }, icon(ICONS.general, 16, 'sw-ico'))
    : h('span', { class: 'sw-mono', 'aria-hidden': 'true' }, name[0]),
  h('span', {}, name),
  error ? icon(ICONS.warn, 16, 'sw-ico sw-orange') : null,
  error ? h('span', { class: 'sw-vh' }, 'Has a problem') : null);
}

function renderGeneral() {
  const toggle = (id, label, field, supported, detail) => h('div', { class: 'sw-row' },
    h('label', { class: 'sw-label', for: id }, label, detail ? h('span', { class: 'sw-sub' }, detail) : null),
    h('input', {
      class: 'sw-switch', id, type: 'checkbox', role: 'switch', checked: settings[field],
      disabled: !supported,
      onchange: (event) => saveToggle(field, event.target.checked)
    }));
  return [
    h('header', { class: 'sw-head' }, h('h1', {}, 'General')),
    h('div', { class: 'sw-group' },
      toggle('login', 'Open at login', 'openAtLogin', settings.openAtLoginSupported,
        settings.openAtLoginSupported ? '' : 'Needs the installed app in your Applications folder'),
      toggle('notify', 'Deployment notifications', 'notificationsEnabled', settings.notificationsSupported, 'When a deployment finishes or fails'),
      h('div', { class: 'sw-row' }, h('span', { class: 'sw-label' }, 'Test alert'),
        h('span', { class: 'sw-status sw-dim', role: 'status' }, sent),
        button('test', 'Send', sendTest, { 'aria-label': 'Send test alert', disabled: !settings.notificationsEnabled || !settings.notificationsSupported }))),
    form.saveError ? h('p', { class: 'sw-note sw-err', role: 'alert' }, form.saveError) : null
  ];
}

function renderProvider() {
  const ctx = context();
  const [shape, cls, word] = status();
  return [
    h('header', { class: 'sw-head' }, h('h1', {}, PAGES[page]),
      h('span', { class: 'sw-status', role: 'status' }, icon(ICONS[shape], 16, `sw-ico ${cls}`), h('span', {}, word))),
    page === 'dokploy' ? renderUrl(ctx) : null,
    renderSecret(ctx),
    h('p', { class: 'sw-note', id: 'help' }, ctx.help + (form.editing && ctx.saved && !isRejected(ctx) ? ` The saved ${ctx.name === 'API key' ? 'key' : ctx.name.toLowerCase()} stays in use until you save a new one.` : ''))
  ];
}

function renderUrl(ctx) {
  return h('form', { class: 'sw-group', onsubmit: saveUrl },
    h('div', { class: 'sw-row' },
      h('label', { class: 'sw-label sw-tight', for: 'url' }, 'Base URL'),
      h('input', {
        class: 'sw-input sw-grow', id: 'url', type: 'text', inputmode: 'url', autocomplete: 'off', spellcheck: 'false',
        placeholder: 'https://dokploy.example.com', 'aria-invalid': String(form.urlError), 'aria-describedby': 'url-error',
        value: ctx.url, disabled: Boolean(busy), oninput: (event) => edit({ url: event.target.value, urlError: false })
      })),
    ctx.urlDirty || form.urlError ? h('div', { class: 'sw-acts' },
      h('p', { class: 'sw-err', id: 'url-error', role: 'alert' }, form.urlError ? 'Start with https:// or http://.' : ''),
      button('url-cancel', 'Cancel', cancelUrl, { disabled: Boolean(busy) }),
      h('button', { type: 'submit', id: 'url-save', class: 'sw-btn sw-main', disabled: Boolean(busy) }, busy === 'url' ? 'Checking' : 'Save')) : null);
}

function renderSecret(ctx) {
  const rejected = isRejected(ctx);
  const showForm = !ctx.saved || form.editing || rejected;
  const problem = form.saveError || (ctx.error && (ctx.isKey && rejected
    ? 'API key rejected. Create a new key in Dokploy and save it here.'
    : ctx.error.message.replace('Save a new one in Settings.', 'Save a new one here.').replace(' in Settings instead.', ' instead.')));
  const save = () => h('button', { type: 'submit', id: 'save', class: 'sw-btn sw-main', disabled: !canSaveSecret(ctx) }, busy === 'secret' ? 'Checking' : 'Save');
  const option = (method, label) => h('label', { class: 'sw-opt', for: `method-${method}` },
    h('input', { class: 'sw-radio', id: `method-${method}`, type: 'radio', name: 'method', checked: ctx.method === method, disabled: Boolean(busy), onchange: () => pickMethod(method) }), label);

  return h('form', { class: 'sw-group', onsubmit: saveSecret },
    page === 'dokploy' ? h('div', { class: 'sw-row', role: 'radiogroup', 'aria-labelledby': 'method-label' },
      h('span', { class: 'sw-label', id: 'method-label' }, 'Sign in with'), option('key', 'API key'), option('email', 'Email and password')) : null,
    problem && !busy ? h('div', { class: 'sw-row sw-msg', role: 'alert' }, icon(ICONS.warn, 16, 'sw-ico sw-orange'), h('span', {}, problem)) : null,
    ctx.method === 'email' ? h('div', { class: 'sw-row' },
      h('label', { class: 'sw-label sw-tight', for: 'email' }, 'Email'),
      h('input', {
        class: 'sw-input sw-grow', id: 'email', type: 'text', inputmode: 'email', autocomplete: 'off', spellcheck: 'false',
        value: ctx.email, disabled: Boolean(busy), oninput: (event) => edit({ email: event.target.value })
      }),
      ctx.emailDirty && !showForm ? [button('email-cancel', 'Cancel', cancelEmail, { disabled: Boolean(busy) }), save()] : null) : null,
    showForm
      ? h('div', { class: 'sw-row' },
        h('label', { class: 'sw-label sw-tight', for: 'secret' }, ctx.name),
        h('input', {
          class: 'sw-input sw-grow', id: 'secret', type: 'password', autocomplete: 'off', 'aria-describedby': 'help',
          placeholder: ctx.short === 'password' ? 'Password' : `Paste ${ctx.saved ? 'new ' : ''}${ctx.short}`,
          value: form.draft, disabled: Boolean(busy), oninput: (event) => edit({ draft: event.target.value, editing: true })
        }),
        form.editing && ctx.saved && !rejected ? button('secret-cancel', 'Cancel', cancelEditing, { disabled: Boolean(busy) }) : null,
        rejected ? button('remove', 'Remove…', askRemove, { disabled: Boolean(busy) }) : null,
        save())
      : h('div', { class: 'sw-row' },
        h('span', { class: 'sw-label' }, ctx.name), h('span', { class: 'sw-dim' }, 'Saved'),
        button('replace', 'Replace', startEditing, { disabled: Boolean(busy) }),
        button('remove', 'Remove…', askRemove, { disabled: Boolean(busy) })));
}

function renderAlert() {
  const ctx = context();
  const what = `${PAGES[page]} ${ctx.name === 'API key' ? ctx.name : ctx.name.toLowerCase()}`;
  return h('div', { class: 'sw-scrim' }, h('div', { class: 'sw-alert', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'alert-title', 'aria-describedby': 'alert-text' },
    h('h2', { id: 'alert-title' }, `Remove the ${what}?`),
    h('p', { id: 'alert-text' }, `${ctx.active ? `${PAGES[page]} deployments stop showing until you save a new one. ` : ''}This cannot be undone.`),
    h('div', { class: 'sw-pair' }, button('alert-cancel', 'Cancel', cancelRemove), button('alert-remove', 'Remove', remove, { class: 'sw-btn sw-del' }))));
}

// ---------- editing

// Typing redraws only when a button or message has to appear or change.
function edit(patch) {
  const shape = () => {
    const ctx = context();
    return JSON.stringify([canSaveSecret(ctx), ctx.urlDirty, ctx.emailDirty, form.urlError, form.saveError]);
  };
  const before = shape();
  Object.assign(form, patch, { saveError: '' });
  if (before !== shape()) {
    render();
  }
}

function update(patch, focusId) {
  Object.assign(form, patch);
  render();
  if (focusId) {
    focus(focusId);
  }
}

const startEditing = () => update({ editing: true, draft: '', saveError: '' }, 'secret');
const cancelEditing = () => update({ editing: false, draft: '', saveError: '' }, 'replace');
const cancelUrl = () => update({ url: null, urlError: false, saveError: '' }, 'url');
const cancelEmail = () => update({ email: null, saveError: '' }, 'email');
const askRemove = () => update({ asking: true }, 'alert-cancel');
const cancelRemove = () => update({ asking: false }, 'remove');

function showPage(next) {
  if (busy || next === page || !PAGES[next]) {
    return;
  }
  page = next;
  form = { ...CLEAN };
  render();
}

function validUrl(value) {
  try {
    return /^https?:\/\//i.test(value.trim()) && Boolean(new URL(value.trim()).hostname);
  } catch {
    return false;
  }
}

async function apply(kind, updates, done, focusId) {
  const from = document.activeElement?.id;
  busy = kind;
  form.saveError = '';
  render();
  try {
    takeState(await api.saveSettings(updates));
    settings = await api.getSettings();
    Object.assign(form, done);
  } catch (error) {
    form.saveError = errorText(error, 'Could not save. Try again.');
  }
  busy = '';
  render();
  // Keep a keyboard user's place, unless they have moved on.
  if (document.activeElement === document.body || document.activeElement?.id === from) {
    focus(document.getElementById(focusId) ? focusId : 'secret');
  }
}

function saveUrl(event) {
  event.preventDefault();
  const ctx = context();
  if (busy || !ctx.urlDirty) {
    return;
  }
  if (!validUrl(ctx.url)) {
    update({ urlError: true }, 'url');
    return;
  }
  apply('url', { dokployUrl: ctx.url }, { url: null }, 'url');
}

function saveSecret(event) {
  event.preventDefault();
  const ctx = context();
  if (!canSaveSecret(ctx)) {
    return;
  }
  const updates = {};
  if (form.draft.trim()) {
    updates[ctx.field] = form.draft;
  }
  if (page === 'dokploy') {
    if (!validUrl(ctx.url)) {
      update({ urlError: true }, 'url');
      return;
    }
    updates.dokployUrl = ctx.url;
    updates.dokployAuth = ctx.method;
    if (!ctx.isKey) {
      updates.dokployEmail = ctx.email;
    }
  }
  apply('secret', updates, CLEAN, 'replace');
}

// Switching to a sign-in that is already saved takes effect at once. Otherwise it waits for Save.
function pickMethod(method) {
  update({ method, editing: false, draft: '', email: null, saveError: '' });
  const saved = method === 'key' ? settings.dokploy.keySaved : settings.dokploy.passwordSaved && settings.dokploy.email;
  if (saved && method !== settings.dokploy.auth) {
    apply('secret', { dokployAuth: method }, { method: null }, `method-${method}`);
  }
}

function remove() {
  const { field, method } = context();
  form.asking = false;
  apply('secret', { remove: field }, { ...CLEAN, method: method ?? null, url: form.url }, 'secret');
}

async function saveToggle(field, value) {
  settings[field] = value;
  form.saveError = '';
  try {
    await api.saveSettings({ [field]: value });
  } catch (error) {
    form.saveError = errorText(error, 'Could not save. Try again.');
  }
  settings = await api.getSettings();
  render();
}

async function sendTest() {
  try {
    await api.testNotification();
    sent = 'Sent';
  } catch (error) {
    sent = errorText(error, 'Could not send');
  }
  render();
  clearTimeout(sentTimer);
  sentTimer = setTimeout(() => {
    sent = '';
    render();
  }, 2500);
}

function takeState(state) {
  providers = Object.fromEntries(state.providers.map((provider) => [provider.key, provider]));
}

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || busy || page === 'general') {
    return;
  }
  const ctx = context();
  if (form.asking) {
    cancelRemove();
  } else if (form.editing && ctx.saved) {
    cancelEditing();
  } else if (ctx.urlDirty) {
    cancelUrl();
  } else if (ctx.emailDirty) {
    cancelEmail();
  }
});

// The panel can change notifications too.
window.addEventListener('focus', async () => {
  if (settings && !busy) {
    settings = await api.getSettings();
    if (page === 'general') {
      render();
    }
  }
});

api.onSettingsPage(showPage);
api.onState((state) => {
  takeState(state);
  const next = JSON.stringify(Object.values(providers).map(({ configured, loaded, error }) => [configured, loaded, error]));
  if (settings && next !== lastProviders) {
    lastProviders = next;
    render();
  }
});

(async () => {
  const [state, saved] = await Promise.all([api.getState(), api.getSettings()]);
  takeState(state);
  settings = saved;
  render();
})();
