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
  sheet
} from './personal-vault.js';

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
function section(title, text, ...links) {
  const row = node('section');
  row.append(node('h3', title), node('p', text));
  if (links.length) row.append(...links);
  return row;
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
export function controls(hq, chosen = progress(hq).id) {
  if (document.querySelector('.pv-sheet[open]')) return;
  const { dialog, body, actions, run } = sheet('Privacy & Controls', 'On this computer');
  dialog.classList.add('pv-overview');
  const vault = node('div', '', 'pv-controls pv-inside');
  const global = node('div', '', 'pv-controls pv-outside');
  body.append(vault, global);
  let settingUp = false;
  let serial = 0;
  async function current() {
    const version = ++serial;
    const list = await safe(catalog());
    if (!dialog.open || serial !== version) return;
    const { choices, item, email } = overview(list || [], chosen);
    const id = item?.id;
    const response =
      id && !item.file_missing
        ? await safe(api('/api/vault/privacy?vault_id=' + encodeURIComponent(id)))
        : null;
    if (!dialog.open || serial !== version) return;
    const status =
      response?.vault_id === id && typeof response?.locked === 'boolean' ? response : null;
    const open = status?.available && !status.locked;
    const first = list && !chosen && !item;
    const summary = node('div', '', 'pv-protected');
    summary.append(node('div', 'Personal Vault', 'pv-eyebrow'));
    if (choices.length > 1 || (!item && choices.length)) {
      const select = node('select');
      select.setAttribute('aria-label', 'View personal vault');
      if (!item) select.add(new Option('Selected vault unavailable', ''));
      for (const v of choices) select.add(new Option(v.name, v.id));
      select.value = id || '';
      select.onchange = () => {
        chosen = select.value;
        vault.textContent = 'Checking vault…';
        void current().then(() => vault.querySelector('select')?.focus());
      };
      summary.append(select);
    } else {
      summary.append(
        node('h3', first ? 'A private place for your records' : item?.name || 'Vault unavailable')
      );
    }
    if (item)
      summary.append(
        node(
          'strong',
          accessLabel(item, status) + (id === progress(hq).id ? ' · Default for this HQ' : '')
        )
      );
    summary.append(
      node(
        'p',
        !list
          ? 'Could not check storage. Refresh to try again.'
          : chosen && !item
            ? 'Your personal storage was not found. Choose another vault or reconnect storage.'
            : 'Saved items, attachments, private workspace records and drafts are encrypted here. Vault names and storage locations are not.'
      )
    );
    const switches = node('div', '', 'pv-actions');
    if (item) {
      const visit = link(
        !status?.available ? 'Check storage' : open ? 'Open vault' : 'Unlock vault',
        vaultLink(id)
      );
      visit.className = 'pv-primary';
      switches.append(visit);
    }
    if (open)
      switches.append(button('Lock Vault', () => run(() => window.OriVaultRecovery.lock(id))));
    if (hq && list)
      switches.append(
        button(
          first ? 'Set up Personal Vault' : 'Choose personal storage',
          () => {
            settingUp = true;
            dialog.close();
            setup(hq, null, id);
            const form = document.querySelector('#pv-form')?.closest('dialog');
            form?.classList.add('pv-from-controls');
            form?.addEventListener(
              'close',
              () => {
                if (location.pathname !== '/settings' || location.hash === '#privacy-controls')
                  controls(hq);
              },
              { once: true }
            );
          },
          first
        )
      );
    if (!hq && first)
      switches.append(link('Build your HQ', '/'), link('Create a vault', '/vaults'));
    summary.append(switches);
    if (open)
      summary.append(
        node('small', 'Close leaves this vault unlocked. Lock clears private views in other tabs.')
      );
    vault.replaceChildren(summary);
    if (item) {
      vault.append(
        section(
          'Access',
          open && Number.isInteger(status.grants)
            ? `${status.grants} persistent grants. Private workspace records are separate.`
            : 'Unlock to review workspace, agent and plugin permissions.',
          link('Review access', vaultLink(id, 'access'))
        ),
        section(
          'Backup & recovery',
          open
            ? backupLabel(status)
            : 'Keep an encrypted export and its password. Ori cannot reset a lost password.',
          link('Backup & recovery', vaultLink(id, 'backup'))
        ),
        link('Vault settings', vaultLink(id, 'settings'))
      );
    } else vault.append(link('Manage or restore vaults', '/vaults'));
    const automatic = section(
      'Email Vault',
      'Separate storage that opens automatically for email. It is not a personal storage choice.',
      ...email.map(v => link(v.name, vaultLink(v.id, 'settings')))
    );
    automatic.className = 'pv-mail';
    if (!email.length) automatic.append(link('Email connections', '/settings#google-account'));
    vault.append(automatic);
  }
  async function shared() {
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
    if (!dialog.open) return;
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
    global.replaceChildren(
      node('div', 'Outside the Vault', 'pv-eyebrow'),
      section(
        'Assistant memory',
        `${memory}. Remembered facts are separate from private records.`,
        link('Review memory', '/profile#personalHQKnowledge')
      ),
      section(
        'Notes',
        `Notebook: ${noteState?.replaceAll('_', ' ') || unavailable}. Notes are files, not Vault entries.`,
        link('Notes settings', '/settings#notes')
      ),
      section(
        'Folder access',
        `Files search locations: ${folders ?? unavailable}. HQ folder links: ${count ?? unavailable}. Search and workspace access are separate.`,
        link('Search folders', '/search')
      ),
      section(
        'Connected accounts',
        accountState(google, github),
        link('Google', '/settings#google-account'),
        link('GitHub', '/settings#github-account')
      ),
      section(
        'Background routines',
        cadence +
          '. Private routines are managed in each workspace and blocked while its Vault is locked.',
        ...(slug
          ? [
              link(
                'Daily Brief settings',
                '/workspaces/' + encodeURIComponent(slug) + '?station=daily-brief'
              )
            ]
          : [])
      )
    );
  }
  vault.textContent = 'Checking Vault status…';
  global.textContent = 'Checking other controls…';
  actions.append(button('Refresh', () => run(() => Promise.all([current(), shared()]))));
  const refresh = () => void current();
  const invalidate = () => {
    vault.textContent = 'Checking vault…';
    refresh();
  };
  window.addEventListener('focus', refresh);
  window.addEventListener('pageshow', invalidate);
  window.addEventListener('ori:vault-default', refresh);
  window.addEventListener('ori:vault-locked', invalidate);
  dialog.addEventListener(
    'close',
    () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('ori:vault-locked', invalidate);
      window.removeEventListener('ori:vault-default', refresh);
      window.removeEventListener('pageshow', invalidate);
      if (!settingUp && !dialog.dataset.historyClose && location.hash === '#privacy-controls') {
        if (history.state?.privacyControls) history.back();
        else history.replaceState(null, '', location.pathname + location.search);
      }
    },
    { once: true }
  );
  void current();
  void shared();
}
