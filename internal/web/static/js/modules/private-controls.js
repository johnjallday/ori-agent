import {
  api,
  button,
  catalog,
  link,
  node,
  progress,
  personalChoices,
  setup,
  vaultLink,
  sheet,
  icon
} from './personal-vault.js';

import { observePanel } from './observe.js';

const unavailable = 'Unavailable';
const safe = promise => promise.catch(() => null);
export function checkIn(brief) {
  if (!brief?.schedule_enabled || !brief.next_generation_at) return '';
  const next = new Date(brief.next_generation_at);
  return Number.isFinite(next.getTime()) && next.getTime() > Date.now()
    ? next.toLocaleString()
    : '';
}
export function backupLabel(status) {
  if (!status?.available) return unavailable;
  if (!status.last_export) return 'No unfiltered export recorded. Keep a separate encrypted copy.';
  return `Export generated ${new Date(status.last_export).toLocaleDateString()}. Download and recovery not verified.`;
}
export function accessLabel(item, status) {
  if (!item) return 'No Vault selected';
  if (item.file_missing || status?.file_missing) return 'Storage missing';
  if (!status?.available || status.vault_id !== item.id || typeof status.locked !== 'boolean')
    return unavailable;
  return `${status.locked ? 'Locked' : 'Unlocked'} · ${item.auto_unlock ? 'opens automatically for email' : item.password_protected ? 'password protected' : 'legacy protection'}`;
}
async function folderCount() {
  const response = await fetch('/api/file-search/sources', {
    cache: 'no-store',
    headers: { 'X-Ori-Search': '1' }
  });
  if (!response.ok) return null;
  const data = await response.json();
  return Array.isArray(data) ? data.length : null;
}
function accountState(google, github) {
  const states = {
    connected: 'connected',
    partially_connected: 'partly connected',
    not_connected: 'not connected'
  };
  const git = github?.connected
    ? 'connected'
    : github?.error_category === 'not_connected'
      ? 'not connected'
      : unavailable;
  return `Google: ${states[google?.state] || unavailable} · GitHub: ${git}`;
}
export function overview(items, requested) {
  const choices = personalChoices(items);
  return {
    choices,
    item: requested ? choices.find(v => v.id === requested) : choices[0],
    email: items.filter(v => v.auto_unlock)
  };
}

function row(glyph, title, target, tail = '', description = '', tone = '') {
  const control = typeof target === 'string' ? link('', target) : button('', target);
  control.className = 'pv-row';
  const badge = node('span', '', 'pv-badge ' + tone);
  badge.append(icon(glyph));
  const copy = node('span', '', 'pv-row-copy');
  copy.append(node('strong', title));
  if (description) copy.append(node('small', description));
  control.append(badge, copy);
  if (tail) control.append(node('span', tail, 'pv-tail'));
  control.append(icon('next'));
  return control;
}

function details(title, text, ...links) {
  const { dialog, body, actions } = sheet(title, 'Privacy & Controls');
  dialog.classList.add('pv-info');
  body.append(node('p', text));
  actions.append(...links);
  actions.addEventListener('click', event => {
    if (event.target.closest('a')) dialog.close();
  });
}

async function outside(panel, signal) {
  const [knowledge, folders, pa, google, github, notes, hqInfo] = await Promise.all(
    [
      api('/api/personal-assistant/knowledge?summary=true'),
      folderCount(),
      api('/api/personal-assistant'),
      api('/api/connections/google/status'),
      api('/api/connections/github/status'),
      api('/api/personal-assistant/second-brain'),
      api('/api/personal-hq/status')
    ].map(safe)
  );
  if (signal.aborted) return;
  const brief = pa?.personal_assistant?.daily_brief;
  const next = checkIn(brief);
  const cadence = next
    ? 'Next Daily Brief: ' + next
    : brief?.schedule_enabled === false
      ? 'Daily Brief off'
      : brief?.schedule_enabled
        ? 'Daily Brief enabled · next time unavailable'
        : 'Daily Brief unavailable';
  const slug = hqInfo?.status?.workspace?.folder_slug;
  const count = hqInfo?.status?.workspace?.directory_references?.length;
  const memory = Number.isInteger(knowledge?.approved)
    ? `${knowledge.approved} approved · ${knowledge.pending} to review${knowledge.unavailable ? ` · ${knowledge.unavailable} unavailable` : ''}`
    : unavailable;
  const noteState = notes?.second_brain?.status;
  panel.replaceChildren(
    node('h2', 'Outside the vault'),
    node('p', 'These settings stay active when you lock your vault.'),
    row('memory', 'Assistant memory', '/profile#personalHQKnowledge', '', memory, 'plum'),
    row(
      'notebook',
      'Notes',
      '/settings#notes',
      '',
      `Notebook: ${noteState?.replaceAll('_', ' ') || unavailable}`,
      'amber'
    ),
    row(
      'folder',
      'Folder access',
      '/search',
      '',
      `Search locations: ${folders ?? unavailable} · HQ links: ${count ?? unavailable}`,
      'sky'
    ),
    row(
      'link',
      'Connected accounts',
      () =>
        details(
          'Connected accounts',
          'Manage each connection separately from your Personal Vault.',
          link('Google', '/settings#google-account'),
          link('GitHub', '/settings#github-account')
        ),
      '',
      accountState(google, github)
    ),
    row(
      'clock',
      'Background routines',
      () =>
        details(
          'Background routines',
          'Manage private routines in their workspace. Locking a vault pauses access to its private records.',
          ...(slug
            ? [
                link(
                  'Daily Brief settings',
                  '/workspaces/' + encodeURIComponent(slug) + '?station=daily-brief'
                )
              ]
            : [])
        ),
      '',
      cadence,
      'rust'
    )
  );
}

// Settings owns a full page. The map uses just the named vault and shortcuts.
export function controls(hq, page, firstSetup) {
  if (document.querySelector('.pv-sheet[open]') || (page && !page.hidden)) return;
  const quick = page ? null : sheet('Personal Vault', 'Workspace map');
  const host = page || quick.dialog;
  const controller = new AbortController();
  const { signal } = controller;
  const vault = node('section', '', 'pv-inside');
  const other = node('section', 'Checking other controls…', 'pv-outside pv-panel');
  const footer = node('footer', '', 'pv-footnote');
  const error = quick?.error || node('p', '', 'pv-error');
  error.setAttribute('role', 'alert');
  let chosen = progress(hq).id;
  let serial = 0;
  if (page) {
    const top = node('header', '', 'pv-heading');
    const text = node('div');
    const title = node('h1', 'Privacy & Controls');
    title.id = 'privacyTitle';
    title.tabIndex = -1;
    text.append(
      title,
      node('p', 'See what your vault protects and what Ori can access elsewhere.')
    );
    const help = button('How privacy works', () =>
      details(
        'How privacy works',
        'Saved items, attachments, private workspace records and drafts are encrypted. Vault names and storage locations are not. Close leaves the vault unlocked. Lock clears private views across tabs. Assistant memory and notes are separate.'
      )
    );
    help.prepend(icon('help'));
    const back = button('Settings', () => {
      if (history.state?.privacyControls) history.back();
      else location.hash = 'vault-directory';
    });
    back.prepend(icon('back'));
    const buttons = node('div', '', 'pv-inline');
    buttons.append(help, back);
    top.append(text, buttons);
    const grid = node('div', '', 'pv-overview-grid');
    vault.classList.add('pv-panel');
    grid.append(vault, other);
    // Manage the server's pairing even if this browser lost its local default.
    if (hq) grid.append(observePanel(hq, 'settings'));
    page.replaceChildren(top, error, grid, footer);
    page.hidden = false;
    window.scrollTo(0, 0);
    title.focus({ preventScroll: true });
    void outside(other, signal);
  } else {
    host.classList.add('pv-quick');
    quick.body.append(vault);
    const privacy = link('Privacy & Controls', '/settings#privacy-controls');
    privacy.prepend(icon('shield'));
    quick.actions.append(privacy);
  }
  function choose(id) {
    if (quick) quick.dialog.close();
    setup(hq, quick && !chosen ? firstSetup : null, id);
    const form = document.querySelector('#pv-form')?.closest('dialog');
    form?.addEventListener(
      'close',
      () => {
        if (page && !signal.aborted) {
          chosen = progress(hq).id;
          refresh();
        }
      },
      { once: true }
    );
  }
  async function current() {
    const version = ++serial;
    const list = await safe(catalog());
    if (signal.aborted || serial !== version) return;
    // An unconfigured Map lot always offers setup, even if other vaults exist.
    const { choices, item, email } = overview(quick && !chosen ? [] : list || [], chosen);
    const id = item?.id;
    const response =
      id && !item.file_missing
        ? await safe(api('/api/vault/privacy?vault_id=' + encodeURIComponent(id)))
        : null;
    if (signal.aborted || serial !== version) return;
    const status =
      response?.vault_id === id && typeof response?.locked === 'boolean' ? response : null;
    const open = status?.available && !status.locked;
    const first = list && !chosen && !item;
    const label = first ? 'Personal Vault' : item?.name || 'Vault unavailable';
    const state = first
      ? 'Optional setup'
      : item
        ? accessLabel(item, status).split(' · ')[0]
        : unavailable;
    const tag = node('span', state, 'pv-tag' + (open ? '' : ' amber'));
    tag.prepend(icon(open ? 'open' : 'locked'));
    const intro = node('div', '', page ? 'pv-land pv-hero' : 'pv-quick-top');
    const copy = node('div', '', 'pv-hero-copy');
    copy.append(tag);
    const actions = node('div', '', 'pv-inline');
    if (page) {
      if (choices.length > 1 || (!item && choices.length)) {
        const select = node('select', '', 'pv-switch');
        select.setAttribute('aria-label', 'View personal vault');
        if (!item) select.add(new Option('Vault unavailable', ''));
        for (const v of choices) select.add(new Option(v.name, v.id));
        select.value = id || '';
        select.onchange = () => {
          chosen = select.value;
          vault.textContent = 'Checking vault…';
          void current().then(() => vault.querySelector('select')?.focus());
        };
        copy.append(select);
      } else copy.append(node('h2', label));
      const description = first
        ? 'Keep private notes, secrets and workspace records together.'
        : !list
          ? 'Could not check storage. Refresh to try again.'
          : !item
            ? 'Choose another vault or reconnect your personal storage.'
            : !status?.available
              ? 'Check this vault’s storage before continuing.'
              : open
                ? 'Your private items are available on this device until you lock the vault.'
                : 'Your private items are encrypted on this device. Unlock to view them.';
      copy.append(node('p', description));
      const art = node('img');
      art.src = open ? '/icons/personal-vault-open.svg' : '/icons/personal-vault.svg';
      art.alt = '';
      intro.append(copy, art);
    } else {
      quick.heading.textContent = label;
      intro.append(tag, actions);
    }
    const visit = item
      ? link(
          !status?.available ? 'Check storage' : open ? 'Open vault' : 'Unlock vault',
          vaultLink(id)
        )
      : !list
        ? button('Refresh', refresh)
        : hq
          ? button(first ? 'Set up Personal Vault' : 'Choose personal storage', () => choose(''))
          : link('Build your HQ', '/');
    visit.className = 'pv-btn pv-solid';
    visit.append(icon('arrow'));
    actions.append(visit);
    if (page) copy.append(actions);
    quick?.actions.querySelector('.pv-lock')?.remove();
    if (open) {
      const lock = button('Lock Vault', async () => {
        error.textContent = '';
        lock.disabled = true;
        try {
          await window.OriVaultRecovery.lock(id);
        } catch {
          error.textContent = 'Could not confirm the lock. Check this vault and try again.';
        }
      });
      lock.className = 'pv-lock';
      lock.prepend(icon('locked'));
      lock.title = 'Lock clears private views in other tabs. Close leaves this vault unlocked.';
      if (page) actions.append(lock);
      else quick.actions.prepend(lock);
    }
    const rows = node('div', '', 'pv-rows');
    if (item) {
      const grants = open ? status.grants : null;
      const backup = !status?.available
        ? unavailable
        : !open
          ? 'Unlock to check'
          : status.last_export
            ? 'Exported ' + new Date(status.last_export).toLocaleDateString()
            : 'No export yet';
      const recovery = row('backUp', 'Backup & recovery', vaultLink(id, 'backup'), backup);
      recovery.title = open
        ? backupLabel(status)
        : 'Ori cannot reset a lost vault or export password.';
      if (open && !status.last_export) recovery.classList.add('pv-warning');
      rows.append(
        row(
          'box',
          'Vault contents',
          vaultLink(id),
          open ? 'View contents' : status?.available ? 'Hidden while locked' : unavailable
        ),
        row(
          'team',
          'Access & permissions',
          vaultLink(id, 'access'),
          Number.isInteger(grants)
            ? `${grants} ${grants === 1 ? 'permission' : 'permissions'}`
            : status?.available && !open
              ? 'Unlock to review'
              : unavailable
        ),
        recovery,
        row(
          'settings',
          'Vault settings',
          vaultLink(id, 'settings'),
          id === progress(hq).id ? 'Default for this HQ' : 'On this device'
        )
      );
    } else {
      rows.append(
        row('backUp', 'Restore a backup', '/vaults#action=restore'),
        row('folder', 'Attach an existing vault', '/vaults#action=manage')
      );
      if (!hq) rows.prepend(row('plus', 'Create a vault', '/vaults#action=create'));
    }
    vault.replaceChildren(intro, rows);
    if (!page) return;
    const mail = button('Email Vault', () =>
      details(
        'Email Vault',
        'This separate storage opens automatically for connected email. It is not a personal storage choice.',
        ...email.map(v => link(v.name, vaultLink(v.id, 'settings'))),
        link('Email connections', '/settings#google-account')
      )
    );
    const line = node('span', 'Your ');
    line.append(mail, ' is separate. It opens automatically for connected email.');
    footer.replaceChildren(icon('mail'), line);
    if (item && hq) footer.append(button('Choose personal storage', () => choose(id)));
  }
  function refresh() {
    void current();
  }
  function invalidate() {
    vault.textContent = 'Checking vault…';
    quick?.actions.querySelector('.pv-lock')?.remove();
    refresh();
  }
  window.addEventListener('focus', refresh, { signal });
  window.addEventListener('pageshow', invalidate, { signal });
  window.addEventListener(
    'pagehide',
    () => {
      serial++;
      vault.replaceChildren();
      if (quick) quick.dialog.close();
    },
    { signal }
  );
  window.addEventListener(
    'ori:vault-default',
    () => {
      chosen = progress(hq).id;
      invalidate();
    },
    { signal }
  );
  window.addEventListener('ori:vault-locked', invalidate, { signal });
  host.addEventListener(
    'close',
    () => {
      controller.abort();
      if (page) {
        document.querySelector('.pv-info[open],.pv-setup[open]')?.close();
        page.hidden = true;
        page.replaceChildren();
        document.querySelector('[data-private-controls]')?.focus({ preventScroll: true });
      }
    },
    { once: true }
  );
  invalidate();
}
