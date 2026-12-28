import { baseTeam, hireBaseManager } from './first-base-team.js';
import { discoveryList } from './workspace-destination.js';
import { firstSetup } from './first-setup.js';
import { firstSuggestion, screenshotAction, suggestionCard } from './first-suggestion.js';
import { startScreenshots, desktopIdentity } from './first-desktop.js';
import { musicTeam, hireMusicManager, resumeMusic } from './first-music.js';
import { button, node, sheet } from './personal-vault.js';
import { welcomeReference, hireManager, teamOptions, proposedName } from './workspace-welcome.js';
import { everydayRequest } from './everyday-folders.js';
import { verifiedFolders, folderRole, hireFolder, reviewFirstLook } from './first-folders.js';
import { building } from './first-checklist.js';
import { interestIcon } from './workspace-discovery.js';
import { focusPaused } from './workspace-focus.js';
import { arrival, beginHiring, overview } from './first-team-arrival.js';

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
    // The tab keeps creation receipts. Scan observations live only on this page.
    observations: new Map(),
    data,
    save(stage, added = []) {
      data.stage = stage;
      for (const { id, operation, digest, folder, vacancy, music, base, interest } of added) {
        if (!data.refs.some(row => row.id === id))
          data.refs.push(
            music
              ? { id, music: true }
              : folder
                ? { id, folder, vacancy }
                : base
                  ? { id, operation, digest, base: true, interest }
                  : { id, operation, digest }
          );
      }
      try {
        sessionStorage.setItem(key, JSON.stringify(data));
      } catch {
        /* Keep the in-memory copy. */
      }
    },
    // Returning from First activity offers roles only for this new batch.
    // Keep earlier receipts for the map without reopening the style interview.
    additions(first = data.refs.length) {
      return {
        get data() {
          return { refs: data.refs.slice(first) };
        },
        save(stage, added) {
          if (added?.length) data.latest = first;
          if (stage === 'team') data.adding = first;
          else delete data.adding;
          team.save('choices', added);
        },
        rows(refs = this.data.refs) {
          return team.rows(refs);
        }
      };
    },
    async rows(refs = data.refs) {
      if (!refs.length) return [];
      const [list, roots] = await Promise.all([
        discoveryList(hq),
        refs.some(ref => ref.folder)
          ? everydayRequest(hq, 'review', { first_steps: true }).catch(() => [])
          : []
      ]);
      const { workspaces, groups } = list;
      return [
        ...verifiedFolders(hq, refs, workspaces, roots),
        ...(await musicTeam(
          hq,
          refs.filter(ref => groups[ref.id]?.kind === 'music'),
          workspaces
        )),
        ...(await baseTeam(
          refs.filter(ref => ref.base),
          list
        )),
        ...verifiedWorkspaces(hq, refs, workspaces)
      ];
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
    if (ref.base || ref.folder || ref.music) continue;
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
    const name = draft.name.trim().replace(/\s+/g, ' ');
    const key = name.toLowerCase();
    if (!name) errors.set(draft, 'Enter a manager name.');
    else if (name.length > 60 || !/^[a-zA-Z0-9 _-]+$/.test(name))
      errors.set(draft, 'Use up to 60 letters (A–Z), numbers, spaces, hyphens or underscores.');
    else if (existing.has(key) && (receipt.base || receipt.music || receipt.pending !== name))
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
  proceed,
  onward = 'Working style'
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
      if (!rows.length) throw Error('Your map changed. Review your workspaces on the map.');
    } catch (e) {
      if (!active()) return;
      status.textContent = e.message || 'Couldn’t load the team. You can hire later.';
      error.textContent = [...failures.values()].join(' ');
      actions.append(later, again);
      return;
    }
    if (!active()) return;
    if (rows.length !== team.data.refs.length) {
      const warning = node('div', '', 'first-between');
      warning.append(
        node('small', 'Some workspaces couldn’t be verified. You can continue with the others.'),
        again
      );
      body.append(warning);
    }
    const model = options.models?.find(m => m.default);
    const existing = options.taken || [];
    const taken = [...existing];
    const fresh = rows.filter(
      ws =>
        !ws.manager &&
        (ws.music || ws.base ? ws.canHire : ws.root ? ws.root.hire_review : ws.agent_count === 0)
    );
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
      const interest = ws.music ? 'audio' : ws.interest || ws.shared_data?.discovery_interest;
      const proposal = ws.root ? folderRole(ws.root) : options.discovery_roles?.[interest];
      if (!proposal) continue;
      const role = ws.music
        ? {
            ...proposal,
            role: ws.managerLabel,
            pitch:
              'I’ll guide you through your song library, studio preferences and first session goal. You decide which folders to link.'
          }
        : ws.base
          ? {
              ...proposal,
              role: ws.managerLabel,
              pitch: ws.description || 'Open the Base to check your team.'
            }
          : proposal;
      const receipt = team.data.refs.find(ref => ref.id === ws.id);
      const draft = drafts.get(ws.id) || {
        selected: true,
        name: receipt.pending || proposedName(role.name, taken)
      };
      // A profile may already be saved for this exact vacancy. The
      // server can finish attaching it, but a retry cannot rename it.
      const pending = ws.root?.pending_name;
      if (pending) {
        draft.name = pending;
        receipt.pending = pending;
      }
      drafts.set(ws.id, draft);
      const open = !!model && fresh.includes(ws);
      if (fresh.includes(ws)) taken.push(draft.name.trim());
      const card = node('div', '', 'first-candidate');
      const copy = node('div');
      const who = node('div', '', 'first-who');
      const title = ws.managerLabel || role.role + (interest === 'custom' ? ' · ' + ws.name : '');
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
        field.readOnly = !!pending;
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
        if (pending) {
          copy.append(
            node('small', 'Finish the earlier hire with this saved name, or uncheck to skip.')
          );
        } else if (
          receipt.pending &&
          existing.some(name => name.toLowerCase() === receipt.pending.toLowerCase())
        ) {
          row.hint = node('div', '', 'first-between first-name-conflict');
          const alternate = proposedName(role.name, taken);
          row.hint.append(
            node(
              'small',
              receipt.pending +
                (ws.base || ws.music
                  ? ' exists. Choose another name or skip this hire.'
                  : ' exists. Retry to finish the same hire or choose a new name.')
            ),
            button('Use ' + alternate, () => {
              field.value = alternate;
              field.oninput();
              field.focus();
            })
          );
          // The retry or rename controls explain this conflict in place.
          if (!ws.base && !ws.music) failures.delete(ws.id);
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
    for (const ws of rows) if (ws.manager) failures.delete(ws.id);
    error.textContent = [...failures.values()].join(' ');
    const selected = () => available.filter(row => row.draft.selected);
    const hire = button(
      'Hire managers',
      () =>
        run(async () => {
          const arrivals = [];
          const failures = new Map();
          const picks = selected();
          const hiring = beginHiring(
            hq,
            dialog,
            active,
            picks.map(({ ws }) => ws.id)
          );
          try {
            for (const { ws, draft, role, receipt } of picks) {
              if (!active()) break;
              const name = draft.name.trim().replace(/\s+/g, ' ');
              status.textContent = 'Hiring ' + name + '…';
              hiring.progress(status.textContent, ws.name);
              try {
                const choice = {
                  mode: 'create',
                  name,
                  provider: model.provider,
                  model: model.model,
                  appearance: { mode: 'character', character: { catalog_id: role.character } }
                };
                const [live, choices] = await Promise.all([team.rows([receipt]), teamOptions()]);
                const current = live.find(row => row.id === ws.id);
                if (
                  !active() ||
                  !current ||
                  current.manager ||
                  current.name !== ws.name ||
                  current.folder_slug !== ws.folder_slug ||
                  ((ws.base || ws.music) && !current.canHire) ||
                  !choices.models?.some(
                    m => m.default && m.provider === model.provider && m.model === model.model
                  )
                )
                  throw Error('The team or default model changed. Review again.');
                receipt.pending = name;
                team.save('team');
                const agent = ws.base
                  ? await hireBaseManager(hq, receipt, choice)
                  : ws.music
                    ? await hireMusicManager(ws.id, choice, active, hq)
                    : ws.root
                      ? await hireFolder(hq, ws.root, name, model)
                      : await hireManager(ws.id, welcomeReference(ws), { choice });
                delete receipt.pending;
                team.save('team');
                arrivals.push(arrival(ws, agent, role));
              } catch (e) {
                failures.set(ws.id, name + ' · ' + e.message);
              }
            }
          } finally {
            await hiring.finish(arrivals);
          }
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
        const name = draft.name.trim().replace(/\s+/g, ' ');
        input.setAttribute(
          'aria-label',
          [name, role.role, ws.base ? '' : ws.name].filter(Boolean).join(' · ')
        );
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
      (rows.length === 1 && rows[0].music
        ? 'Your Music Base is ready. '
        : rows.length === 1
          ? rows[0].base
            ? 'Your Base is ready. '
            : 'Your workspace is ready. '
          : 'Your workspaces are ready. ') +
      (missing
        ? 'Choose a default model in Settings before hiring.'
        : inputs.length
          ? 'Edit the names and choose who you’d like to hire.'
          : 'Open a workspace to meet its team.');
    summary.hidden = false;
    summary.textContent =
      rows.length && rows.every(ws => (ws.base || ws.music) && ws.manager)
        ? rows.length === 1
          ? 'Your manager is ready. Open your Base for optional guided setup.'
          : 'Your managers are ready. Open a Base for optional guided setup.'
        : (inputs.length ? (model.label || model.model) + ' · ' : '') +
          (rows.length === 1 && rows[0].music
            ? 'Hire for guided setup, or set up your studio yourself. Hiring grants no folder access.'
            : 'No folder access. You can hire later in each workspace.');
    if (inputs.length) actions.append(later, hire);
    else {
      if (missing) actions.append(button('Check again', () => run(load)));
      actions.append(button(onward, ready, true));
    }
  }
  await load();
}

export async function workspaceStarts(hq, body, dialog, { back, activityButtons, result, style }) {
  const team = firstTeam(hq);
  // A receipt describes completed decisions. Workspace verification gates new
  // actions, never the person's ability to see the outcome of those decisions.
  const rows = await team.rows().catch(() => []);
  const assistant = () => window.PersonalAssistantPanel?._state?.personalAssistant;
  const active = () =>
    dialog.open && assistant()?.state === 'active' && assistant().hq_workspace_id === hq;
  if (!active()) return;
  const pa = assistant();
  async function addWorkspaces(resume = false) {
    const { discoveryStep } = await import('./first-interview-discovery.js');
    if (!dialog.open) return;
    dialog.close();
    const surface = sheet('Add workspaces');
    discoveryStep(
      surface,
      hq,
      null,
      () => {
        surface.dialog.close();
        back();
      },
      rows,
      resume
    );
  }
  const resuming = firstSetup(hq).current?.adding || Number.isInteger(team.data.adding);
  const add = button(
    resuming ? 'Resume setup' : rows.length ? 'Add workspaces' : 'Choose workspaces',
    () => addWorkspaces()
  );
  const later =
    !resuming && resumeMusic(hq) && !rows.some(ws => ws.music)
      ? [button('Resume Music setup', () => addWorkspaces(true))]
      : [];
  const map = button('Explore my map', () => {
    dialog.close();
    window.OriHomeCockpit?.setView('map');
  });
  const warning =
    rows.length !== team.data.refs.length
      ? node('small', 'Some workspaces couldn’t be verified. Reopen First steps to check again.')
      : null;
  const pick = result ? null : firstSuggestion(pa, rows, team.observations);
  const others = node('details');
  others.append(node('summary', 'Other ways to start'), ...body.children);
  others.open = !rows.length;
  const primary = [],
    extra = [];
  const recent = new Set(team.data.refs.slice(team.data.latest).map(ref => ref.id));
  function first(folder) {
    const candidates = rows.filter(ws => Boolean(ws.root) === folder);
    const fresh = candidates.filter(ws => recent.has(ws.id));
    const group = fresh.length ? fresh : candidates;
    return group.find(ws => ws.manager) || group[0];
  }
  const folder = pick?.ws || first(true);
  const blank = first(false);
  let featured;
  let screenshots;
  const actions = dialog.querySelector('.pv-actions');
  for (const ws of rows) {
    const look = ws.manager && ws.root?.look_review;
    const meet =
      !ws.root &&
      !ws.music &&
      !ws.base &&
      ws.manager &&
      !ws.shared_data?.workspace_focus?.length &&
      !focusPaused(welcomeReference(ws));
    const label =
      ws.music || ws.base
        ? 'Open Base'
        : look
          ? 'Review access with ' + ws.manager
          : meet
            ? 'Meet ' + ws.manager
            : ws.manager
              ? 'Open'
              : 'Open solo';
    async function open(cleanup = false) {
      if (start.disabled) return;
      start.disabled = true;
      try {
        const current = (await firstTeam(hq).rows()).find(row => row.id === ws.id);
        if (
          !current ||
          current.manager !== ws.manager ||
          (cleanup &&
            (current.root?.key !== 'desktop' ||
              desktopIdentity(current)?.link !== desktopIdentity(ws)?.link ||
              current.quick_setup_manager_id !== ws.quick_setup_manager_id)) ||
          (!cleanup && look && current.root?.look_review !== look)
        )
          throw Error();
        if (!active()) return;
        if (cleanup) return await startScreenshots(hq, current, dialog);
        if (look) return reviewFirstLook(hq, current, dialog, back);
        location.assign(overview(current, meet));
      } catch {
        if (!dialog.open) return;
        start.disabled = false;
        dialog.querySelector('.pv-error').textContent =
          'This workspace changed or can’t be opened. Check your map and try again.';
      }
    }
    const start = button('', () => open());
    start.className = 'first-start';
    start.append(
      building({
        folder: ws.root?.key,
        id: ws.music ? 'audio' : ws.interest || ws.shared_data?.discovery_interest,
        name: ws.name
      }),
      node('strong', look ? 'What’s in ' + ws.name + '?' : meet ? label : ws.name),
      node('small', (meet ? ws.name + ' · Choose a focus' : label) + ' →')
    );
    if (ws.root?.key === 'desktop' && desktopIdentity(ws)) {
      screenshots = screenshotAction(ws, () => open(true), result?.remaining);
      if (look) {
        start.querySelector('strong').textContent = 'Request a separate first look';
        start.querySelector('small').textContent =
          'Review access with ' + ws.manager + ' · May share names with a model';
      }
      if (pick?.ws === ws) featured = screenshots;
    }
    if (pick?.ws === ws && !featured) featured = start;
    else if (ws.base || ws.music || !folder || ws === folder || ws === blank) primary.push(start);
    else extra.push(start);
  }
  if (pick && !featured && !pick.ws) {
    featured = activityButtons.get(pick.kind);
  }
  if (pick && (pick.kind === 'goal' || featured))
    primary.unshift(suggestionCard(hq, pa, pick, featured, dialog));
  if (result) {
    dialog.classList.add('first-guided');
    dialog.querySelector('.pv-eyebrow').textContent =
      'Desktop · ' + (pa.display_name || 'Personal HQ');
    dialog.querySelector('.pv-activity-title').textContent = 'Welcome back.';
    const recap = node('div', '', 'first-receipt');
    for (const [key, label] of [
      ['kept', 'Marked to keep'],
      ['moved', 'Moved to linked folders'],
      ['trashed', 'Sent to Trash'],
      ['left', 'Still on Desktop']
    ]) {
      if (!Number.isSafeInteger(result[key]) || (key !== 'left' && !result[key])) continue;
      const line = node('div', label);
      line.append(node('b', String(result[key])));
      recap.append(line);
    }
    if (!recap.childElementCount)
      recap.textContent = 'You can return to your Desktop review anytime.';
    primary.unshift(recap);
  }
  if (screenshots && screenshots !== featured) {
    if (result) primary.splice(1, 0, screenshots);
    else primary.push(screenshots);
  }
  if (rows.some(ws => ws.root)) void style();
  if (rows.length) primary.push(...later, map);
  else actions.prepend(...later, map);
  if (extra.length) {
    const more = node('details');
    more.append(
      node('summary', extra.length + ' more workspace' + (extra.length > 1 ? 's' : '')),
      ...extra
    );
    primary.push(more);
  }
  if (warning) primary.splice(result ? 1 : 0, 0, warning);
  body.replaceChildren(...primary, others);
  actions.prepend(add);
}
