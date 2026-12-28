import { node } from './personal-vault.js';
import { savedCreationReference } from './workspace-creation-operation.js';
import { savedGroupedCreationReference } from './grouped-creation-operation.js';

const endpoint = '/api/personal-assistant/music-base';
const pluginID = 'music-project-management';
const steps = {
  install: [
    'Download & set up',
    'Download, install and enable',
    'Downloading and enabling Music Project Management…'
  ],
  update: [
    'Update & set up',
    'Update and enable',
    'Updating and enabling Music Project Management…'
  ],
  enable: ['Enable & set up', 'Enable the installed plugin', 'Enabling Music Project Management…'],
  ready: ['Create', 'Already enabled']
};
async function request(hq, action, digest, receipt, manager) {
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hq, action, digest, request: receipt, base_manager: manager })
    });
  } catch {
    throw Error('Connection interrupted. Check your map before retrying Music setup.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data)
    throw Error(
      data?.error?.message ||
        data?.message ||
        data?.error ||
        'Couldn’t verify Music Production setup. Try again.'
    );
  return data;
}

function checked(plan) {
  const p = plan?.plugin;
  if (
    !Object.hasOwn(steps, plan?.step) ||
    !plan.name ||
    !plan.digest ||
    p?.plugin_id !== pluginID ||
    !p.version ||
    p.ready !== (plan.step === 'ready') ||
    (!p.ready &&
      (!p.source ||
        !p.disclosure?.Fingerprint ||
        p.disclosure.Name !== pluginID ||
        p.disclosure.Version !== p.version))
  )
    throw Error('Couldn’t verify the Music plugin. Review setup again.');
  return plan;
}

export async function musicPlan(hq) {
  return checked(await request(hq, 'review'));
}
export function musicAction(plan, subject = 'Base') {
  return steps[plan.step][0] + ' ' + subject;
}

export function musicCard(plan) {
  const p = plan.plugin;
  const lifecycle = window.PluginLifecycle;
  const box = node('section', '', 'first-music');
  const name = node('div', '', 'first-music-name');
  const copy = node('div');
  const version = (p.update ? 'v' + p.installed_version + ' → ' : '') + 'v' + p.version;
  copy.append(
    node('strong', 'Music Project Management'),
    node('small', version + ' · ' + steps[plan.step][1])
  );
  const art = lifecycle?.icon?.(p.disclosure);
  if (art) name.append(art);
  name.append(copy);
  box.append(
    node('small', 'Required plugin', 'pv-eyebrow'),
    name,
    node('p', 'Adds Songs, studio setup and the Music Portfolio Manager role.')
  );
  if (!p.ready) {
    if (!lifecycle?.renderTrustReport)
      throw Error('Plugin permissions could not load. Reload Ori before installing.');
    const details = node('details');
    details.append(
      node('summary', 'Source and permissions'),
      node('p', p.source),
      lifecycle.renderTrustReport(p.disclosure, { summary: false })
    );
    const model = lifecycle.trustModel(p.disclosure);
    details.open = [
      'mcpCommands',
      'services',
      'artifacts',
      'scopes',
      'unsupported',
      'warnings',
      'surfaces',
      'capabilities'
    ].some(k => model[k]?.length);
    box.append(details);
  }
  const optional = plan.project_app
    ? `The ${plan.project_app} plugin is optional.`
    : 'Project plugins are optional.';
  box.append(node('small', 'You choose folders later. ' + optional));
  return box;
}

// Only this tab can resume. Store no path, project name, review or install
// authority. Resuming always asks for a brand-new plan.
export function resumeMusic(hq, pending) {
  const key = 'ori.music.pending.' + hq;
  try {
    if (pending === undefined) return sessionStorage.getItem(key) === '1';
    if (pending) sessionStorage.setItem(key, '1');
    else sessionStorage.removeItem(key);
  } catch {
    /* The ordinary Add workspaces route remains available. */
  }
  return false;
}

export function rememberSurvey(id, token) {
  if (!id || !token) return;
  try {
    sessionStorage.setItem('ori.music.scan.' + id, token);
  } catch {
    /* The native picker remains available. */
  }
}

// The server repeats the reviewed evidence at each boundary. A stale or
// interrupted review never falls through to creating a blank workspace.
export async function setUpMusic(
  hq,
  plan,
  active,
  progress,
  send = request,
  storage = localStorage
) {
  const guard = () => {
    if (!active()) throw Error('Your assistant changed. Reopen setup.');
    if (
      savedCreationReference(storage) ||
      savedGroupedCreationReference(storage) ||
      storage.getItem('ori:managed-home-operation:v1')
    )
      throw Error('Check the previous request in Add workspace before continuing.');
  };
  guard();
  checked(plan);
  const receipt = plan.request;
  const manager = plan.manager;
  if (!manager) throw Error('Choose a Music Portfolio Manager before setting up Music.');
  if (plan.step !== 'ready') {
    progress(steps[plan.step][2], 'Step 1 of 2 · Your folders stay unlinked.');
    const next = checked(await send(hq, 'install', plan.digest));
    if (
      next.step !== 'ready' ||
      next.name !== plan.name ||
      next.plugin.version !== plan.plugin.version ||
      next.plugin.source !== plan.plugin.source
    )
      throw Error('The plugin changed. Review setup again.');
    globalThis.window?.PluginLifecycle?.announceChanged?.(pluginID);
    plan = next;
  }
  guard();
  progress(
    'Building ' + plan.name + ' Base…',
    'Music Project Management enabled · 0 linked folders'
  );
  const home = await send(hq, 'create', plan.digest, receipt, manager);
  if (!home?.id || home.name !== plan.name || !home.folder_slug)
    throw Error('Couldn’t verify your Base. Check your map.');
  resumeMusic(hq, false);
  return { id: home.id, name: home.name, music: true, slug: home.folder_slug };
}

async function roster(id) {
  const base = '/api/workspaces/' + encodeURIComponent(id);
  const [status, list] = await Promise.all(
    ['group-template', 'roles'].map(async suffix => {
      const res = await fetch(base + '/' + suffix, { cache: 'no-store' });
      if (res.ok) return res.json();
    })
  );
  const group = status?.group_template;
  const role = list?.roles?.roles?.find(row => row.primary && row.role_id === 'portfolio_manager');
  if (
    group?.workspace_id !== id ||
    group.kind !== 'managed_home' ||
    group.provider?.plugin_id !== pluginID ||
    group.program_id !== 'music-producer-assistant' ||
    !group.home_experience ||
    list?.roles?.workspace_id !== id ||
    !role
  )
    throw Error('Check the Music Production team on your map.');
  return role;
}

export async function musicTeam(hq, refs, list) {
  const owner = list.find(ws => ws.id === hq)?.owner_user_id;
  const ref = refs.find(row => row.music);
  if (!owner || !ref) return [];
  const ws = list.find(
    w =>
      w.id === ref.id &&
      w.owner_user_id === owner &&
      w.id !== hq &&
      w.kind === 'group' &&
      w.folder_slug &&
      !['trashed', 'missing'].includes(w.status)
  );
  if (!ws) return [];
  try {
    const role = await roster(ws.id);
    return [
      {
        ...ws,
        music: true,
        manager: role.agent?.name,
        managerLabel: role.label,
        canHire: role.state === 'empty' && !role.read_only && !role.needs_clear
      }
    ];
  } catch {
    return [];
  }
}
export async function hireMusicManager(id, choice, active, hq) {
  const role = await roster(id);
  if (role.state !== 'empty' || role.read_only || role.needs_clear || !active())
    throw Error('Review your Base team again.');
  const response = await fetch(
    '/api/workspaces/' + encodeURIComponent(id) + '/roles/' + encodeURIComponent(role.role_id),
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Ori-Discovery-HQ': hq },
      body: JSON.stringify(choice)
    }
  );
  const result = await response.json().catch(() => null);
  const manager = result?.roles?.roles?.find(
    row => row.role_id === role.role_id && row.state === 'filled'
  )?.agent;
  if (!response.ok || result?.roles?.workspace_id !== id || manager?.name !== choice.name)
    throw Error(
      result?.error?.message ||
        result?.error ||
        'Couldn’t confirm the manager. Check Team in the Base.'
    );
  return manager;
}
