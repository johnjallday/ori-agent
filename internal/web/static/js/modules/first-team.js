import { button, node, api } from './personal-vault.js';
import { welcomeReference, hireManager, teamOptions, proposedName } from './workspace-welcome.js';
import { interestIcon } from './workspace-discovery.js';
import { focusPaused } from './workspace-focus.js';
import { arrival, walkTeam, overview } from './first-team-arrival.js';

const session = new Map();
export function firstTeam(hq) {
  const key = 'ori.firstSteps.team.v1.' + hq;
  if (session.has(key)) return session.get(key);
  let data = { refs: [] };
  try {
    const stored = JSON.parse(sessionStorage.getItem(key));
    if (Array.isArray(stored?.refs)) data = stored;
  } catch {
    /* No persistence needed to review in this tab. */
  }
  const team = {
    data,
    save(stage, added = []) {
      data.stage = stage;
      for (const { id, operation, digest } of added) {
        if (!data.refs.some(row => row.id === id)) data.refs.push({ id, operation, digest });
      }
      try {
        sessionStorage.setItem(key, JSON.stringify(data));
      } catch {
        /* Keep the in-memory copy. */
      }
    },
    async rows() {
      if (!data.refs.length) return [];
      const { workspaces } = await api('/api/workspaces');
      return verifiedWorkspaces(hq, data.refs, workspaces);
    }
  };
  session.set(key, team);
  return team;
}

// Reopening First steps never recruits by name, slug or matching category.
export function verifiedWorkspaces(hq, refs, list) {
  const owner = list.find(row => row.id === hq)?.owner_user_id;
  if (!owner) return [];
  const rows = [];
  for (const ref of refs) {
    const ws = list.find(row => row.id === ref.id);
    const receipt = welcomeReference(ws);
    if (
      !receipt ||
      ws.owner_user_id !== owner ||
      ws.id === hq ||
      ws.kind !== 'workspace' ||
      ws.shape !== 'managed' ||
      !ws.folder_slug ||
      ['trashed', 'missing'].includes(ws.status) ||
      !ws.shared_data.discovery_interest ||
      receipt.operation !== ref.operation ||
      receipt.digest !== ref.digest
    )
      continue;
    rows.push({ ...ws, manager: ws.entry_agent_name || ws.shared_data.entry_agent_name });
  }
  return rows;
}

function portrait(id, interest) {
  const holder = node('span', '', 'first-face');
  holder.setAttribute('aria-hidden', 'true');
  const src = window.CharacterCatalog?.get(id)?.assets.static;
  if (src) {
    const image = node('img');
    image.src = src;
    image.alt = '';
    holder.append(image);
  }
  holder.append(interestIcon(interest));
  return holder;
}

// Validate only the selected hires. A submitted name can refer to an
// interrupted hire. The server checks its original profile before binding it.
export function managerNameErrors(rows, taken) {
  const existing = new Set(taken.map(name => name.toLowerCase()));
  const seen = new Map();
  const errors = new Map();
  for (const { draft, receipt } of rows) {
    if (!draft.selected) continue;
    const name = draft.name.trim();
    const key = name.toLowerCase();
    if (!name) errors.set(draft, 'Enter a manager name.');
    else if (name.length > 60 || !/^[a-zA-Z0-9 _-]+$/.test(name))
      errors.set(draft, 'Use up to 60 letters (A–Z), numbers, spaces, hyphens or underscores.');
    else if (existing.has(key) && receipt.pending !== name)
      errors.set(draft, 'That name is already in use.');
    else if (seen.has(key)) {
      const message = 'Choose a different name for each manager.';
      errors.set(seen.get(key), message);
      errors.set(draft, message);
    }
    seen.set(key, draft);
  }
  return errors;
}

export async function reviewTeam(
  { body, actions, error, status, summary, run, dialog },
  hq,
  team,
  drafts,
  active,
  proceed
) {
  let joined = 0;
  const ready = () => proceed(joined);
  const again = button('Try again', () => run(load));
  const later = button('I’ll decide later', ready);
  async function load(failures = new Map()) {
    body.replaceChildren();
    summary.hidden = true;
    summary.replaceChildren();
    actions.replaceChildren();
    error.textContent = '';
    let rows, options;
    try {
      [rows, options] = await Promise.all([
        team.rows(),
        teamOptions(),
        window.CharacterCatalog?.load()
      ]);
      if (rows.length !== team.data.refs.length)
        throw Error('Your map changed. Review your workspaces on the map.');
    } catch (e) {
      if (!active()) return;
      status.textContent = e.message || 'Couldn’t load the team. You can hire later.';
      error.textContent = [...failures.values()].join(' ');
      actions.append(later, again);
      return;
    }
    if (!active()) return;
    const model = options.models?.find(m => m.default);
    const existing = options.taken || [];
    const taken = [...existing];
    const fresh = rows.filter(ws => !ws.manager && ws.agent_count === 0);
    const available = [];
    const inputs = [];
    joined = rows.filter(ws => ws.manager).length;
    const total = node('strong');
    total.setAttribute('role', 'status');
    const all = button('Clear all', () => {
      const clear = inputs.every(input => input.checked);
      inputs.forEach(input => {
        input.checked = !clear;
        input.onchange();
      });
    });
    const bar = node('div', '', 'first-between');
    bar.append(total, all);
    body.append(bar);
    for (const ws of rows) {
      const interest = ws.shared_data.discovery_interest;
      const role = options.discovery_roles?.[interest];
      if (!role) continue;
      const receipt = team.data.refs.find(ref => ref.id === ws.id);
      const draft = drafts.get(ws.id) || {
        selected: true,
        name: receipt.pending || proposedName(role.name, taken)
      };
      drafts.set(ws.id, draft);
      const open = !!model && fresh.includes(ws);
      if (fresh.includes(ws)) taken.push(draft.name.trim());
      const card = node('div', '', 'first-candidate');
      const copy = node('div');
      const who = node('div', '', 'first-who');
      const title = role.role + (interest === 'custom' ? ' · ' + ws.name : '');
      copy.append(who, node('small', ws.manager ? 'Joined ' + ws.name : role.pitch));
      card.append(portrait(role.character, interest), copy);
      body.append(card);
      if (open) {
        const input = node('input');
        input.type = 'checkbox';
        input.id = 'first-hire-' + inputs.length;
        input.checked = draft.selected;
        input.onchange = () => {
          draft.selected = input.checked;
          update();
        };
        const label = node('label', title);
        label.htmlFor = input.id;
        const field = node('input', '', 'first-manager-name');
        field.type = 'text';
        field.autocomplete = 'off';
        field.maxLength = 60;
        field.value = draft.name;
        field.setAttribute('aria-label', title + ' name');
        const note = node('small', '', 'first-name-error');
        note.id = input.id + '-error';
        note.setAttribute('aria-live', 'polite');
        field.setAttribute('aria-describedby', note.id);
        field.oninput = () => {
          draft.name = field.value;
          update();
        };
        who.append(field, label);
        copy.append(note);
        card.append(input);
        inputs.push(input);
        const row = { ws, draft, role, receipt, input, field, note };
        available.push(row);
        if (
          receipt.pending &&
          existing.some(name => name.toLowerCase() === receipt.pending.toLowerCase())
        ) {
          row.hint = node('div', '', 'first-between first-name-conflict');
          const alternate = proposedName(role.name, taken);
          row.hint.append(
            node(
              'small',
              receipt.pending + ' exists. Retry to finish the same hire or choose a new name.'
            ),
            button('Use ' + alternate, () => {
              field.value = alternate;
              field.oninput();
              field.focus();
            })
          );
          // The retry or rename controls explain this conflict in place.
          failures.delete(ws.id);
          row.hint.setAttribute('role', 'status');
          body.append(row.hint);
        }
      } else {
        who.append(node('b', ws.manager || draft.name), node('span', title));
        card.append(node('b', ws.manager ? 'Hired' : fresh.includes(ws) ? 'Solo' : 'Check team'));
      }
      if (ws.manager && receipt.pending) {
        delete receipt.pending;
        team.save('team');
      }
    }
    error.textContent = [...failures.values()].join(' ');
    const selected = () => available.filter(row => row.draft.selected);
    const hire = button(
      'Hire managers',
      () =>
        run(async () => {
          const arrivals = [];
          const failures = new Map();
          for (const { ws, draft, role, receipt } of selected()) {
            if (!active()) break;
            const name = draft.name.trim();
            status.textContent = 'Hiring ' + name + '…';
            try {
              const choice = {
                mode: 'create',
                name,
                provider: model.provider,
                model: model.model,
                appearance: { mode: 'character', character: { catalog_id: role.character } }
              };
              receipt.pending = name;
              team.save('team');
              const agent = await hireManager(ws.id, welcomeReference(ws), { choice });
              delete receipt.pending;
              team.save('team');
              arrivals.push(arrival(ws, agent, role));
            } catch (e) {
              failures.set(ws.id, name + ' · ' + e.message);
            }
          }
          if (active()) await walkTeam(hq, arrivals, active, dialog);
          if (!active()) return;
          if (failures.size) return load(failures);
          proceed(joined + arrivals.length);
        }),
      true
    );
    function update() {
      const picks = selected();
      total.textContent = inputs.length ? picks.length + ' of ' + inputs.length + ' selected' : '';
      all.hidden = inputs.length < 2;
      all.textContent = picks.length === inputs.length ? 'Clear all' : 'Select all';
      const errors = managerNameErrors(available, existing);
      for (const { draft, receipt, field, input, note, hint, role, ws } of available) {
        const name = draft.name.trim();
        input.setAttribute('aria-label', [name, role.role, ws.name].filter(Boolean).join(' · '));
        const message = errors.get(draft) || '';
        field.setAttribute('aria-invalid', String(Boolean(message)));
        note.textContent = message;
        note.hidden = !message;
        if (hint) hint.hidden = !draft.selected || name !== receipt.pending;
      }
      hire.disabled = !picks.length || errors.size > 0;
      const single = picks.length === 1 && picks[0].draft.name.trim();
      hire.textContent =
        picks.length === 1
          ? single && single.length <= 16 && !errors.size
            ? 'Hire ' + single
            : 'Hire manager'
          : picks.length
            ? 'Hire ' + picks.length + ' managers'
            : 'Hire managers';
    }
    update();
    const missing = !model && fresh.length;
    status.textContent =
      (rows.length === 1 ? 'Your workspace is ready. ' : 'Your workspaces are ready. ') +
      (missing
        ? 'Choose a default model in Settings before hiring.'
        : inputs.length
          ? 'Edit the names and choose who you’d like to hire.'
          : 'Open a workspace to meet its team.');
    summary.hidden = false;
    summary.textContent =
      (inputs.length ? (model.label || model.model) + ' · ' : '') +
      'No folder access. You can hire later in each workspace.';
    if (inputs.length) actions.append(later, hire);
    else {
      if (missing) actions.append(button('Check again', () => run(load)));
      actions.append(button('Working style', ready, true));
    }
  }
  await load();
}

export async function workspaceStarts(hq, body) {
  const rows = await firstTeam(hq).rows();
  if (!rows.length || !body.isConnected) return;
  const others = node('details');
  others.append(node('summary', 'Other ways to start'), ...body.children);
  const buttons = rows.map(ws => {
    const meet =
      ws.manager && !ws.shared_data.workspace_focus?.length && !focusPaused(welcomeReference(ws));
    const label = meet ? 'Meet ' + ws.manager : ws.manager ? 'Open' : 'Open solo';
    const start = button('', async () => {
      if (start.disabled) return;
      start.disabled = true;
      try {
        const current = (await firstTeam(hq).rows()).find(row => row.id === ws.id);
        if (!current) throw Error();
        if (body.isConnected)
          location.assign(overview(current, meet && current.manager === ws.manager));
      } catch {
        start.disabled = false;
        start.querySelector('small').textContent = 'Check the map and try again';
      }
    });
    start.className = 'first-start';
    start.append(
      interestIcon(ws.shared_data.discovery_interest),
      node('strong', ws.name),
      node('small', label + ' →')
    );
    return start;
  });
  body.replaceChildren(...buttons, others);
}
