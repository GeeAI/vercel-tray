const api = window.deploymentsApi;
const $ = (id) => document.getElementById(id);

const KINDS = { BUILDING: 'building', QUEUED: 'building', INITIALIZING: 'building', READY: 'ready', ERROR: 'failed' };
const STATES = { all: 'All states', building: 'Building', failed: 'Failed', ready: 'Ready', canceled: 'Canceled' };
const CHECK = 'M3.5 8.5l3 3 6-7';
const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const fullFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

let data = { deployments: [], providers: [] };
let notificationsOn = true;
const view = { provider: '', filter: 'all', query: '', menu: '', asking: '', promoting: new Set(), retrying: false };
let toastTimer;
let lastList = '';
const drawn = {}; // what each part last showed

const kindOf = (deployment) => KINDS[deployment.state] || 'canceled';

function age(ts) {
  const minutes = Math.floor((Date.now() - ts) / 60_000);
  if (minutes < 1) {
    return 'Just now';
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  if (minutes < 24 * 60) {
    return `${Math.floor(minutes / 60)}h ago`;
  }
  const startOfDay = (value) => new Date(value).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / 86_400_000);
  return days <= 1 ? 'Yesterday' : days < 7 ? `${days}d ago` : dayFormat.format(ts);
}

function elapsed(ts) {
  const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 24 * 60) {
    return `${Math.floor(minutes / 1440)}d ${Math.floor(minutes / 60) % 24}h`;
  }
  if (minutes >= 60) {
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  }
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

const timeText = (deployment) => (kindOf(deployment) === 'building' ? elapsed : age)(deployment.created);

function symbol(kind, size) {
  const svg = h('svg', { class: `b-icon ${kind}`, width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': 'true' });
  svg.append(h('use', { href: `#b-${kind}` }));
  return svg;
}

// ---------- rendering

// Polling redraws a part only when it changed, so a click, a text selection or an animation is never cut off.
function changed(part, ...values) {
  const signature = JSON.stringify(values);
  const isNew = drawn[part] !== signature;
  drawn[part] = signature;
  return isNew;
}

function render() {
  renderModules();
  renderNote();
  renderHead();
  renderList();
  const parts = [];
  const total = (field) => data.providers.reduce((sum, provider) => sum + provider[field], 0);
  if (total('failed')) {
    parts.push(`${total('failed')} failed`);
  }
  if (total('building')) {
    parts.push(`${total('building')} building`);
  }
  if (problems().length) {
    parts.push(`${problems().length} connection problem${problems().length > 1 ? 's' : ''}`);
  }
  $('summary').textContent = parts.join(', ') || 'No problems';
}

const problems = () => data.providers.filter((provider) => provider.error);

function moduleState(provider) {
  if (!provider.configured) {
    return ['none', 'Not set up'];
  }
  if (provider.error) {
    return ['problem', { offline: 'Not reachable', rejected: 'Sign-in failed' }[provider.error.kind] || 'Problem'];
  }
  if (!provider.loaded) {
    return ['loading', 'Checking'];
  }
  if (provider.failed) {
    return ['failed', `${provider.failed} failed`];
  }
  if (provider.building) {
    return ['building', `${provider.building} building`];
  }
  return ['ready', 'No problems'];
}

function renderModules() {
  if (!changed('modules', data.providers, view.provider)) {
    return;
  }
  replaceKeepingFocus($('modules'), data.providers.map((provider) => {
    const [kind, text] = moduleState(provider);
    const on = view.provider === provider.key;
    return h('button', {
      type: 'button',
      id: `module-${provider.key}`,
      class: `b-module${on ? ' on' : ''}`,
      'aria-pressed': provider.configured ? String(on) : null,
      title: !provider.configured ? `Set up ${provider.label}` : on ? 'Show all providers' : `Show only ${provider.label}`,
      onclick: () => {
        if (!provider.configured) {
          api.openSettings(provider.key);
          return;
        }
        view.provider = on ? '' : provider.key;
        view.asking = '';
        render();
      }
    },
    h('span', { class: 'b-mtop' }, h('span', {}, provider.label), symbol(kind, 14)),
    h('span', { class: `b-mstate ${kind}` }, text));
  }));
}

function renderNote() {
  const failing = problems();
  if (!changed('note', failing, view.retrying)) {
    return;
  }
  const note = $('note');
  note.className = failing.length ? `b-note${failing.length > 1 ? ' many' : ''}` : '';
  if (!failing.length) {
    note.replaceChildren();
    return;
  }
  note.style.setProperty('--col', data.providers.indexOf(failing[0]));
  const single = failing.length === 1 ? failing[0] : null;
  replaceKeepingFocus(note,
    failing.map((provider) => h('p', {}, single ? provider.error.message : `${provider.label}: ${provider.error.message}`)),
    h('div', { class: 'b-acts' },
      h('button', { type: 'button', id: 'retry', class: 'b-btn', onclick: retry }, view.retrying ? 'Checking' : 'Try again'),
      h('button', { type: 'button', id: 'note-settings', class: 'b-btn', onclick: () => api.openSettings(failing[0].key) },
        single ? `${single.label} settings` : 'Settings…')));
}

const inProvider = () => data.deployments.filter((deployment) => !view.provider || deployment.providerKey === view.provider);

function renderHead() {
  $('states-name').textContent = STATES[view.filter];
  $('states').setAttribute('aria-label', `Filter by state, ${STATES[view.filter]}`);
  $('states').className = `b-pop${view.menu === 'states' ? ' open' : ''}${view.filter !== 'all' ? ' set' : ''}`;
  $('more').classList.toggle('open', view.menu === 'more');
  for (const name of ['states', 'more']) {
    $(name).setAttribute('aria-expanded', String(view.menu === name));
    $(`${name}-menu`).hidden = view.menu !== name;
  }
  $('veil').hidden = !view.menu;
  $('search-clear').hidden = !view.query;

  const scope = inProvider();
  if (!changed('menu', view.menu, view.filter, notificationsOn, scope.map(kindOf))) {
    return;
  }

  if (view.menu === 'states') {
    replaceKeepingFocus($('states-menu'), Object.entries(STATES).map(([key, name]) => h('button', {
      type: 'button', id: `state-${key}`, class: 'b-mi', role: 'menuitemradio', 'aria-checked': String(view.filter === key),
      onclick: () => {
        view.filter = key;
        view.asking = '';
        closeMenu();
      }
    }, tick(view.filter === key), h('span', {}, name),
    h('span', { class: 'b-count' }, String(key === 'all' ? scope.length : scope.filter((deployment) => kindOf(deployment) === key).length)))));
  }

  if (view.menu === 'more') {
    const item = (id, name, onclick, checked) => h('button', {
      type: 'button', id, class: 'b-mi', onclick,
      role: checked === undefined ? 'menuitem' : 'menuitemcheckbox',
      'aria-checked': checked === undefined ? null : String(checked)
    }, tick(checked), h('span', {}, name));
    replaceKeepingFocus($('more-menu'),
      item('more-notify', 'Deployment notifications', toggleNotifications, notificationsOn),
      item('more-test', 'Send test alert', testAlert),
      h('div', { class: 'b-sep', role: 'separator' }),
      item('more-quit', 'Quit Deployments Tray', () => api.quit()));
  }
}

const tick = (on) => h('span', { class: 'b-tick' }, on ? icon([CHECK], 14) : null);

function visibleRows() {
  const query = view.query.trim().toLowerCase();
  return inProvider()
    .filter((deployment) => view.filter === 'all' || kindOf(deployment) === view.filter)
    .filter((deployment) => !query || [deployment.name, deployment.provider, deployment.target, deployment.message, deployment.branch, STATES[kindOf(deployment)]]
      .join(' ').toLowerCase().includes(query));
}

function renderList() {
  const rows = visibleRows();
  // Rebuild only when something visible changed, so polling never disturbs hover, focus or scrolling.
  const signature = JSON.stringify([rows, view.asking, [...view.promoting], rows.length ? '' : emptyMessage()]);
  if (signature === lastList) {
    updateTimes();
    return;
  }
  lastList = signature;
  replaceKeepingFocus($('list'), rows.length ? rows.map(renderRow) : renderEmpty());
}

function renderRow(deployment) {
  const kind = kindOf(deployment);
  const asking = view.asking === deployment.id;
  const promoting = view.promoting.has(deployment.id);
  const can = deployment.promoteAvailable && !asking && !promoting;
  const word = kind === 'ready' ? '' : deployment.state === 'QUEUED' ? 'Queued' : STATES[kind];
  const message = asking ? 'Promote to production?' : promoting ? 'Promoting to production' : deployment.message;
  const promoteLabel = `Promote ${deployment.name} preview to production`;

  return h('li', { class: `b-li${can ? ' can' : ''}${asking ? ' ask' : ''}${asking || promoting ? ' busy' : ''}` },
    h('button', {
      type: 'button', id: `row-${deployment.id}`, class: 'b-row',
      title: [deployment.message, deployment.branch && `Branch ${deployment.branch}`, fullFormat.format(deployment.created)].filter(Boolean).join('\n'),
      'aria-label': `${deployment.name}, ${word || 'Ready'}, ${timeText(deployment)}, ${deployment.provider} ${deployment.target}${deployment.branch ? `, branch ${deployment.branch}` : ''}, ${deployment.message}. Open in browser`,
      onclick: () => openDeployment(deployment)
    },
    symbol(kind, 16),
    h('span', { class: 'b-body' },
      h('span', { class: 'b-l1' },
        h('span', { class: 'b-name' }, h('span', {}, deployment.name),
          deployment.branch ? h('span', { class: 'b-branch' }, icon([{ cx: 4.5, cy: 3.5, r: 1.8 }, { cx: 4.5, cy: 12.5, r: 1.8 }, { cx: 11.5, cy: 5, r: 1.8 }, 'M4.5 5.3v5.4M11.5 6.8c0 2.2-2.6 2-5 2.6-1.2.3-2 .8-2 1.3'], 11), h('span', {}, deployment.branch)) : null,
          deployment.inspectorUrl ? icon(['M4 12l8-8M6 4h6v6'], 11, 'b-open') : null),
        h('span', { class: 'b-time' }, word ? h('span', { class: `b-word ${kind}` }, word) : null, ' ',
          h('span', { 'data-id': deployment.id }, timeText(deployment)))),
      h('span', { class: 'b-l2' },
        h('span', { class: 'b-msg' }, message),
        h('span', { class: 'b-meta' },
          can ? icon([{ cx: 8, cy: 8, r: 6.25 }, 'M8 11V5.2M5.6 7.4L8 5l2.4 2.4'], 12) : null,
          h('span', {}, `${deployment.provider} ${deployment.target}`))))),
    can ? h('div', { class: 'b-side lazy' }, h('button', {
      type: 'button', id: `promote-${deployment.id}`, class: 'b-btn', 'aria-label': promoteLabel,
      onclick: () => {
        view.asking = deployment.id;
        render();
        $('promote-cancel')?.focus();
      }
    }, 'Promote…')) : null,
    asking ? h('div', { class: 'b-side' },
      h('button', { type: 'button', id: 'promote-cancel', class: 'b-btn', onclick: cancelPromote }, 'Cancel'),
      h('button', { type: 'button', id: 'promote-confirm', class: 'b-btn main', 'aria-label': promoteLabel, onclick: () => promote(deployment) }, 'Promote')) : null);
}

function emptyMessage() {
  const configured = data.providers.filter((provider) => provider.configured);
  if (data.providers.length && !configured.length) {
    return ['Connect Vercel, Netlify or Dokploy to see deployments here.', 'Open Settings', () => api.openSettings()];
  }
  if (configured.some((provider) => !provider.loaded && (!view.provider || provider.key === view.provider))) {
    return ['Loading deployments'];
  }
  if (!view.provider && problems().length === configured.length) {
    return ['Deployments will show here when the connection works again.'];
  }
  const failing = problems().find((provider) => provider.key === view.provider);
  if (failing) {
    return [`${failing.label} deployments will show here when the connection works again.`, 'Show all', resetFilters];
  }
  if (view.query.trim()) {
    return ['No deployments match your search.', 'Show all', resetFilters];
  }
  if (view.provider || view.filter !== 'all') {
    return ['No deployments match this filter.', 'Show all', resetFilters];
  }
  return ['No deployments yet.'];
}

function renderEmpty() {
  const [text, action, onclick] = emptyMessage();
  return [h('li', { class: 'b-empty' }, h('p', {}, text), action ? h('button', { type: 'button', id: 'empty-action', class: 'b-btn', onclick }, action) : null)];
}

function updateTimes() {
  const byId = new Map(data.deployments.map((deployment) => [deployment.id, deployment]));
  document.querySelectorAll('[data-id]').forEach((el) => {
    const deployment = byId.get(el.dataset.id);
    const text = deployment && timeText(deployment);
    if (text && el.textContent !== text) {
      el.textContent = text;
    }
  });
}

// ---------- actions

function openDeployment(deployment) {
  if (!deployment.inspectorUrl) {
    say('This deployment has no page to open');
    return;
  }
  api.openUrl(deployment.inspectorUrl).then(() => api.hidePanel(), (error) => say(errorText(error, 'Could not open the page')));
}

function cancelPromote() {
  const id = view.asking;
  view.asking = '';
  render();
  $(`row-${id}`)?.focus();
}

async function promote(deployment) {
  view.asking = '';
  view.promoting.add(deployment.id);
  render();
  $(`row-${deployment.id}`)?.focus();
  try {
    await api.promote(deployment.id);
    say('Promoted to production');
  } catch (error) {
    say(errorText(error, 'Promotion failed'), 6000);
  }
  view.promoting.delete(deployment.id);
  render();
}

async function retry() {
  if (view.retrying) {
    return;
  }
  view.retrying = true;
  renderNote();
  const labels = problems().map((provider) => provider.label);
  try {
    data = await api.retry();
    const still = problems().filter((provider) => labels.includes(provider.label));
    say(still.length ? `${still.map((provider) => provider.label).join(' and ')} still not connected` : 'Connected');
  } finally {
    view.retrying = false;
    render();
  }
}

async function toggleNotifications() {
  closeMenu();
  const next = !notificationsOn;
  try {
    await api.saveSettings({ notificationsEnabled: next });
    notificationsOn = next;
    say(next ? 'Notifications on' : 'Notifications off');
  } catch (error) {
    say(errorText(error, 'Could not save'));
  }
}

function testAlert() {
  closeMenu();
  api.testNotification().then(() => say('Test alert sent'), (error) => say(errorText(error, 'Could not send an alert'), 4000));
}

function say(text, ms = 2000) {
  $('toast').textContent = text;
  $('toast').title = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $('toast').hidden = true;
  }, ms);
}

function resetFilters() {
  Object.assign(view, { provider: '', filter: 'all', query: '' });
  $('search').value = '';
  render();
  $('search').focus();
}

function setQuery(value) {
  view.query = value;
  view.asking = '';
  render();
}

function openMenu(name, focusId) {
  view.menu = view.menu === name ? '' : name;
  render();
  if (view.menu) {
    $(focusId())?.focus();
  }
}

function closeMenu() {
  const opener = view.menu;
  view.menu = '';
  render();
  if (opener) {
    $(opener).focus();
  }
}

$('search').addEventListener('input', (event) => setQuery(event.target.value));
$('search-clear').addEventListener('click', () => {
  $('search').value = '';
  setQuery('');
  $('search').focus();
});
$('states').addEventListener('click', () => openMenu('states', () => `state-${view.filter}`));
$('more').addEventListener('click', () => openMenu('more', () => 'more-notify'));
$('veil').addEventListener('click', closeMenu);
$('settings').addEventListener('click', () => api.openSettings());

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    if (view.menu) {
      closeMenu();
    } else if (view.asking) {
      cancelPromote();
    } else if (view.query) {
      $('search').value = '';
      setQuery('');
    } else {
      api.hidePanel();
    }
  } else if (event.metaKey && event.key === 'f') {
    event.preventDefault();
    if (view.menu) {
      closeMenu();
    }
    $('search').focus();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const items = [...document.querySelectorAll(view.menu ? '.b-menu:not([hidden]) .b-mi' : '.b-row')];
    if (!items.length) {
      return;
    }
    event.preventDefault();
    const at = items.indexOf(document.activeElement);
    const next = event.key === 'ArrowDown' ? at + 1 : at < 0 ? items.length - 1 : at - 1;
    items[(next + items.length) % items.length].focus();
  }
});

async function refresh() {
  const [state, settings] = await Promise.all([api.getState(), api.getSettings()]);
  data = state;
  notificationsOn = settings.notificationsEnabled;
  render();
}

api.onState((state) => {
  data = state;
  if (view.provider && !state.providers.some((provider) => provider.key === view.provider && provider.configured)) {
    view.provider = '';
  }
  render();
});
api.onWindowShown(() => {
  view.menu = '';
  view.asking = '';
  document.activeElement?.blur();
  refresh();
});
new ResizeObserver(() => api.setPanelHeight($('panel').getBoundingClientRect().height)).observe($('panel'));
setInterval(updateTimes, 1000);
refresh();
