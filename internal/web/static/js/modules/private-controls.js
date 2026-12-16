import {
  api,
  button,
  catalog,
  link,
  node,
  progress,
  refreshBuilding,
  setup,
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
  if (!status?.available || status.vault_id !== item.id) return unavailable;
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
export function controls(hq, chosen = progress(hq).id) {
  if (document.querySelector('.pv-sheet[open]')) return;
  const { dialog, body, actions, run } = sheet('Privacy & Controls', 'On this computer');
  const vault = node('div', '', 'pv-controls');
  const global = node('div', '', 'pv-controls');
  body.append(vault, global);
  let serial = 0;
  async function current() {
    const version = ++serial;
    const list = await safe(catalog());
    if (!dialog.open || serial !== version) return;
    const item =
      list?.find(v => v.id === chosen) || (!chosen && list?.length === 1 ? list[0] : null);
    const id = item?.id;
    const response = id
      ? await safe(api('/api/vault/privacy?vault_id=' + encodeURIComponent(id)))
      : null;
    const status = response?.vault_id === id && !item?.file_missing ? response : null;
    if (!dialog.open || serial !== version) return;
    const select = node('select');
    select.setAttribute('aria-label', 'Selected Vault');
    if (!item) select.add(new Option(chosen ? 'Selected Vault unavailable' : 'Choose a Vault', ''));
    for (const v of list || []) select.add(new Option(v.name, v.id));
    select.value = id || '';
    select.disabled = !list?.length;
    select.onchange = () => {
      chosen = select.value;
      void current();
    };
    const state = node(
      'strong',
      !list ? unavailable : chosen && !item ? 'Vault unavailable' : accessLabel(item, status)
    );
    const manage = '/vault#vault=' + encodeURIComponent(id || '');
    const switches = node('div', '', 'pv-actions');
    if (status?.available && !status.locked)
      switches.append(
        button(
          'Lock Vault',
          () =>
            run(async () => {
              await api('/api/vault/lock?vault_id=' + encodeURIComponent(id), {});
              window.OriVaultRecovery.locked(id);
              void refreshBuilding();
              await current();
            }),
          true
        )
      );
    if (hq && list)
      switches.append(
        button(
          status?.available && status.locked && item?.password_protected && !item.auto_unlock
            ? 'Unlock and select'
            : 'Choose personal storage',
          () => {
            dialog.close();
            setup(hq, next => controls(hq, next), item && !item.auto_unlock ? id : '');
          }
        )
      );
    switches.append(link('Manage Vaults', manage));
    const summary = node('div');
    summary.append(select, state, switches);
    const protection = item?.password_protected
      ? 'Entries, private workspace records and drafts are encrypted. Vault names and storage locations are not.'
      : 'Select a password-protected Vault to check storage.';
    const mail = Number.isInteger(status?.mailboxes)
      ? `${status.mailboxes} saved email account(s)`
      : 'Saved email accounts unavailable';
    vault.replaceChildren(
      summary,
      section('Vault storage', protection + ' ' + mail + '.'),
      section(
        'Agent permissions',
        Number.isInteger(status?.grants)
          ? `${status.grants} access grants in this Vault. Grants do not open private workspace collections.`
          : unavailable,
        link('Review grants', manage + '&tab=grants')
      ),
      section(
        'Backup & recovery',
        backupLabel(status) +
          ' Restore private data to a new Vault with the original workspaces. No password reset.',
        link('Export or restore', manage)
      )
    );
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
  window.addEventListener('focus', refresh);
  window.addEventListener('ori:vault-locked', refresh);
  dialog.addEventListener(
    'close',
    () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('ori:vault-locked', refresh);
    },
    { once: true }
  );
  void current();
  void shared();
}
