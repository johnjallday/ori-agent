// Only presentation choices live here. Every open rechecks the catalog and
// the selected Vault's own lock. No password, path, record or draft is stored.
const prefix = 'ori.private-home.';
const memory = new Map();
export function progress(hq) {
  try {
    return JSON.parse(localStorage.getItem(prefix + hq)) || {};
  } catch {
    return memory.get(hq) || {};
  }
}
export function remember(hq, patch) {
  const state = { ...progress(hq), ...patch };
  memory.set(hq, state);
  try {
    localStorage.setItem(prefix + hq, JSON.stringify(state));
  } catch {
    /* session only */
  }
}
export async function api(path, data) {
  const response = await fetch(path, {
    cache: 'no-store',
    ...(data
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        }
      : {})
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result)
    throw new Error(
      result?.error?.message ||
        result?.error ||
        'Ori could not verify this change. Check the Vault list before trying again.'
    );
  return result;
}
export async function home() {
  const { status } = await api('/api/personal-hq/status');
  const id = status?.workspace_id || status?.workspace?.id;
  if (typeof status?.valid !== 'boolean' || (status.valid && !id))
    throw new Error('Could not verify your personal HQ. Refresh to try again.');
  return status.valid ? id : '';
}
export function personalChoices(items) {
  return items.filter(v => v.password_protected && !v.auto_unlock);
}
// A route or remembered destination is an identity, not a hint. Never show a
// different vault's contents when the requested one has disappeared.
export function viewedVault(items, requested, personal) {
  if (requested) return requested;
  if (personal) return personal;
  return personalChoices(items)[0]?.id || items.find(v => !v.auto_unlock)?.id || items[0]?.id || '';
}
export function vaultLink(id, tab = 'contents') {
  return '/vaults#' + new URLSearchParams({ vault: id || '', tab });
}
export async function catalog() {
  const { vaults } = await api('/api/vault/vaults');
  if (!Array.isArray(vaults)) throw new Error('Vault list unavailable.');
  return vaults;
}
export const statusOf = id => api('/api/vault/status?vault_id=' + encodeURIComponent(id));
export function node(tag, text, css) {
  const el = document.createElement(tag);
  el.textContent = text || '';
  if (css) el.className = css;
  return el;
}
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const use = document.createElementNS(ns, 'use');
  svg.classList.add('pv-icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '/icons/vault-ui.svg#' + name);
  svg.append(use);
  return svg;
}
export function button(text, fn, primary = false) {
  const b = node('button', text, primary ? 'pv-primary' : '');
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
}
export function link(text, href) {
  const a = node('a', text);
  a.href = href;
  return a;
}
export function sheet(title, eyebrow = 'Personal HQ') {
  const dialog = node('dialog', '', 'pv-sheet');
  dialog.setAttribute('aria-labelledby', 'pv-title');
  const heading = node('h2', title);
  heading.id = 'pv-title';
  const close = button('Close', () => {
    if (!busy) dialog.close();
  });
  close.className = 'pv-close';
  const body = node('div', '', 'pv-body');
  const error = node('p', '', 'pv-error');
  error.setAttribute('role', 'alert');
  const actions = node('div', '', 'pv-actions');
  dialog.append(close, node('div', eyebrow, 'pv-eyebrow'), heading, body, error, actions);
  document.body.append(dialog);
  dialog.showModal();
  let busy = false;
  const run = async fn => {
    if (busy || !dialog.open) return;
    busy = true;
    error.textContent = '';
    dialog.setAttribute('aria-busy', 'true');
    body.inert = actions.inert = true;
    try {
      await fn();
    } catch (e) {
      error.textContent = e.message || 'Unavailable. Try again.';
    } finally {
      busy = false;
      dialog.removeAttribute('aria-busy');
      body.inert = actions.inert = false;
    }
  };
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener(
    'close',
    () => {
      dialog.replaceChildren();
      dialog.remove();
    },
    { once: true }
  );
  return { dialog, body, actions, error, heading, run };
}
function field(label, type = 'text', value = '') {
  const wrap = node('label', label);
  const input = node('input');
  input.type = type;
  input.value = value;
  input.required = true;
  wrap.append(input);
  return { wrap, input };
}
export function buildingState(items, id, status) {
  if (!id) return 'proposed';
  const target = personalChoices(items).find(v => v.id === id);
  if (
    !target ||
    target.file_missing ||
    !status?.available ||
    status.vault_id !== id ||
    typeof status.locked !== 'boolean'
  )
    return 'missing';
  return status.locked ? 'locked' : 'open';
}
let check = 0;
export async function refreshBuilding(assemble = false) {
  const building = document.querySelector('[data-private-site]');
  if (!building) return;
  const serial = ++check;
  const id = progress(building.dataset.privateSite).id;
  let state = 'missing';
  let name;
  try {
    if (id) {
      const items = await catalog();
      name = personalChoices(items).find(v => v.id === id)?.name;
      state = buildingState(items, id, await statusOf(id));
    } else state = 'proposed';
  } catch {
    /* fail closed */
  }
  if (check !== serial || !building.isConnected) return;
  building.dataset.state = state;
  const label = {
    proposed: 'Set up my Vault',
    open: 'Unlocked',
    locked: 'Locked',
    missing: 'Check storage'
  }[state];
  building.querySelector('strong').textContent = name || 'Personal Vault';
  building.querySelector('small').textContent = label;
  building.title = `${name || 'Personal Vault'} · ${label}`;
  if (assemble && !matchMedia('(prefers-reduced-motion: reduce)').matches)
    building.classList.add('pv-assemble');
}
export function selectVault(hq, id) {
  const first = !progress(hq).id;
  remember(hq, { id, deferred: false, pendingVault: '' });
  try {
    localStorage.setItem('ori-selected-vault-id', id);
  } catch {
    /* optional */
  }
  window.dispatchEvent(new Event('ori:vault-default'));
  void refreshBuilding(first);
}
// One explicit confirmation, including when reusing an already unlocked Vault.
// A dismissed form has no effect. The caller retains its original private intent.
export function setup(hq, onReady, preferred = '') {
  if (document.querySelector('.pv-sheet[open]')) return;
  const { dialog, body, actions, run } = sheet(
    progress(hq).id ? 'Change personal storage' : 'Set up my Vault',
    'Personal Vault'
  );
  dialog.classList.add('pv-setup');
  const form = node('form');
  form.id = 'pv-form';
  // Do not present the create fields until existing destinations are known.
  form.hidden = true;
  const destination = node('label', 'Destination');
  const select = node('select');
  destination.append(select);
  const name = field('Vault name', 'text', 'Personal');
  const location = node('label', 'Storage');
  const mode = node('select');
  location.append(mode);
  mode.add(new Option('Managed by Ori on this computer', 'managed'));
  mode.add(new Option('Choose a location…', 'custom_dir'));
  const path = field('Folder on this computer');
  path.wrap.append(
    button('Browse', () =>
      run(async () => {
        const result = await api('/api/folder-picker/select-path', {
          title: 'Choose a folder for your Vault'
        });
        if (result.selected) path.input.value = result.path;
      })
    )
  );
  const password = field('Vault password', 'password');
  // Only a new Vault's password is held to it.
  const rule = node('p', 'At least 12 characters.', 'pv-note');
  rule.id = 'pv-password-rule';
  const repeat = field('Repeat password', 'password');
  repeat.input.autocomplete = 'new-password';
  const notice = node('p', 'Checking available Vaults…', 'pv-note');
  notice.setAttribute('role', 'status');
  const confirm = node('button', 'Confirm and create', 'pv-primary');
  confirm.type = 'submit';
  confirm.setAttribute('form', form.id);
  confirm.disabled = true;
  actions.append(
    confirm,
    button('Cancel', () => dialog.close()),
    link('Manage Vaults', '/vaults')
  );
  body.append(
    node(
      'p',
      'Confirming sets the default for new private work in this HQ. Nothing is moved. Keep the password safe: Ori cannot reset it. Back up with a separate export password and keep the original workspaces.'
    ),
    form
  );
  form.append(
    destination,
    notice,
    name.wrap,
    location,
    path.wrap,
    password.wrap,
    rule,
    repeat.wrap
  );
  function visible(control, show) {
    control.wrap.hidden = !show;
    control.input.disabled = !show;
  }
  let items = [];
  async function update() {
    confirm.disabled = true;
    const item = items.find(v => v.id === select.value);
    const create = !item;
    visible(name, create);
    location.hidden = !create;
    visible(path, create && mode.value === 'custom_dir');
    password.input.value = repeat.input.value = '';
    visible(password, create);
    rule.hidden = !create;
    if (create) password.input.setAttribute('aria-describedby', rule.id);
    else password.input.removeAttribute('aria-describedby');
    visible(repeat, create);
    password.input.autocomplete = create ? 'new-password' : 'current-password';
    notice.textContent = create
      ? 'Automatically opened Email Vaults are separate. No accounts or agents gain access.'
      : 'Checking access…';
    confirm.textContent = 'Confirm and create';
    if (item) {
      const state = await statusOf(item.id);
      if (state.vault_id !== item.id)
        throw new Error('Could not verify this Vault. Refresh and try again.');
      notice.textContent = state.available
        ? state.locked
          ? 'Locked · enter its password to use it.'
          : 'Unlocked · existing records stay in place.'
        : 'Storage unavailable. Relink in Manage Vaults or select a different destination.';
      visible(password, state.available && state.locked);
      if (!state.available) {
        confirm.textContent = 'Storage unavailable';
        return;
      }
      confirm.textContent = state.locked
        ? 'Unlock and use this Vault'
        : 'Confirm and use this Vault';
    }
    confirm.disabled = false;
  }
  async function load() {
    items = personalChoices(await catalog());
    select.replaceChildren(new Option('Create a new Vault', ''));
    for (const item of items)
      select.add(new Option(item.name + (item.file_missing ? ' · missing' : ''), item.id));
    const choice = progress(hq).pendingVault || preferred || progress(hq).id;
    select.value = items.some(v => v.id === choice) ? choice : '';
    if (!choice && items.length === 1) select.value = items[0].id;
    else if (!choice && items.some(v => v.name.toLowerCase() === 'personal'))
      select.value = items.find(v => v.name.toLowerCase() === 'personal').id;
    form.hidden = false;
    await update();
    requestAnimationFrame(() => select.focus());
  }
  select.onchange = mode.onchange = () => void run(update);
  form.onsubmit = event => {
    event.preventDefault();
    if (confirm.disabled) return;
    void run(async () => {
      const selected = select.value;
      let id = selected;
      const pass = password.input.value;
      if (!selected) {
        if (!pass.trim() || pass !== repeat.input.value)
          throw new Error('Enter the same non-empty password twice.');
        const storage = { mode: mode.value };
        if (storage.mode === 'custom_dir') storage.directory = path.input.value.trim();
        const { vault } = await api('/api/vault/vaults', {
          name: name.input.value.trim(),
          vault_password: pass,
          storage
        });
        id = vault.id;
        items.push(vault);
        // If verification is interrupted, resume the existing vault rather than creating twice.
        remember(hq, { pendingVault: id });
        select.add(new Option(vault.name, id));
        select.value = id;
        await update();
      } else {
        const targets = personalChoices(await catalog());
        if (!targets.some(v => v.id === id && !v.file_missing))
          throw new Error('Check this Vault in Manage Vaults.');
        if (!password.input.disabled) {
          const before = notice.textContent;
          await window.OriVaultRecovery.whileWaiting(
            id,
            message => (notice.textContent = message || before),
            () => api('/api/vault/unlock', { vault_id: id, vault_password: pass })
          );
        }
      }
      const verified = await statusOf(id);
      if (!verified.available || verified.locked !== false || verified.vault_id !== id)
        throw new Error('Vault is not unlocked. Refresh and try again.');
      // Local Observe revokes its old destination before switching. A remote
      // browser's presentation choice is not authority over the local pairing.
      if (['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname))
        await api('/api/observe', { action: 'select', hq, vault: id });
      selectVault(hq, id);
      dialog.close();
      onReady?.(id);
    });
  };
  actions.append(button('Refresh', () => run(load)));
  void run(load);
}
