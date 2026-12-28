import { chromeText as text } from './workspace-command-chrome.js';
import { firstLookDisclosure, lookAroundPending } from './hire-look.js';

export function welcomeReference(workspace) {
  const data = workspace?.shared_data;
  return data?.manual_agentless_workspace === true &&
    data.workspace_creation_operation_id &&
    data.workspace_creation_operation_digest
    ? {
        operation: data.workspace_creation_operation_id,
        digest: data.workspace_creation_operation_digest
      }
    : null;
}

export function managerProposal(name, goal) {
  const purpose = `${name} ${goal}`;
  if (/\b(album|music|ep|recording|single)\b/i.test(purpose))
    return {
      name: 'Milo',
      role: 'Release manager',
      pitch: 'I can organize the track list, artwork and promotion into a release plan.'
    };
  if (/\b(writing|book|essay|draft|novel)\b/i.test(purpose))
    return {
      name: 'Kit',
      role: 'Editorial manager',
      pitch: 'I can help you outline, revise and prepare the final draft.'
    };
  return {
    name: 'Robin',
    role: 'Workspace manager',
    pitch: goal
      ? `I can turn “${goal}” into a checklist and help you track progress.`
      : `I can help you choose the first steps for ${name} and keep tickets organized.`
  };
}

export function currentChoice(draft, options, mayResume = false) {
  const { choice, revision } = draft;
  if (choice.mode === 'assign')
    return options.saved?.some(a => a.name === choice.name && a.revision === revision);
  return (
    choice.name &&
    (mayResume || !options.taken?.some(name => name.toLowerCase() === choice.name.toLowerCase())) &&
    options.models?.some(m => m.provider === choice.provider && m.model === choice.model)
  );
}

export function proposedName(base, taken) {
  let name = base;
  for (let i = 2; taken.some(item => item.toLowerCase() === name.toLowerCase()); i++)
    name = base + ' ' + i;
  return name;
}

export async function teamOptions() {
  const response = await fetch('/api/workspace-team-options', { cache: 'no-store' });
  if (!response.ok) throw Error('Team options are unavailable. You can still work solo.');
  return response.json();
}

// A native sheet keeps the complete underlying draft (including File objects)
// alive. Mount inside the Bootstrap focus boundary but outside its form.
export function welcomeSheet(title) {
  const dialog = document.createElement('dialog');
  dialog.className = 'journey-sheet';
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `<form><h2 tabindex="-1">${text(title)}</h2><section></section><p role="alert"></p><footer><button type="button" class="modern-btn modern-btn-secondary">Back</button><button type="submit" class="modern-btn modern-btn-primary" disabled>Confirm</button></footer></form>`;
  const form = dialog.querySelector('form');
  const [back, confirm] = form.querySelectorAll('button');
  const error = form.querySelector('[role=alert]');
  const content = form.querySelector('section');
  back.onclick = () => dialog.close();
  dialog.addEventListener('cancel', e => {
    if (back.disabled) e.preventDefault();
  });
  dialog.addEventListener('keydown', e => {
    if (e.key === 'Escape') e.stopPropagation();
    if (e.repeat && ['Enter', ' '].includes(e.key)) e.preventDefault();
  });
  dialog.onclose = () => dialog.remove();
  (document.querySelector('#nameWorkspaceModal.show') || document.body).append(dialog);
  dialog.showModal();
  form.querySelector('h2').focus();
  function lock(value) {
    back.disabled = confirm.disabled = content.inert = value;
  }
  return { dialog, form, content, error, back, confirm, lock };
}

export async function reviewManager({
  name,
  goal,
  linked,
  creating,
  prior,
  remember,
  onConfirm,
  specialist,
  interest,
  base,
  standalone = false
}) {
  const { dialog, form, content, error, confirm, back, lock } = welcomeSheet(
    base?.heading || (specialist ? 'Invite a specialist' : 'Meet your manager')
  );
  content.textContent = 'Checking available models and agents…';
  let options;
  const catalog = window.CharacterCatalog;
  try {
    [options] = await Promise.all([teamOptions(), catalog?.load()]);
  } catch {
    if (base && dialog.open) {
      content.textContent = 'Couldn’t check your managers. Go back and try again.';
      await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
      return;
    }
    content.textContent = 'Could not load this team. Go back to work solo or try again.';
    return;
  }
  if (!dialog.open) return;
  const interestRole = options.discovery_roles?.[interest];
  const suggested = base
    ? {
        ...base.proposal,
        name: interestRole && interest !== 'custom' ? interestRole.name : base.proposal.name,
        character: interestRole?.character
      }
    : interestRole;
  if (base) options.taken = [...(options.taken || []), ...base.reserved];
  const proposal = specialist || suggested || managerProposal(name, goal);
  const saved = specialist ? [] : options.saved || [];
  const models = options.models || [];
  const characters = catalog?.working() || [];
  const choice = prior?.choice;
  const suffix = creating
    ? 'Create & hire'
    : standalone
      ? 'Hire specialist'
      : specialist
        ? 'Hire & assign'
        : 'Hire manager';
  content.innerHTML = `<div class="journey-intro"><img alt="" hidden><div><strong>${text(proposal.role)} · ${text(name)}</strong><p>${text(proposal.pitch)}</p></div></div>
    <label ${saved.length ? '' : 'hidden'}>${base ? 'Manager' : 'Team member'}<select class="form-select" data-source><option value="">New hire</option></select></label>
    <fieldset><label>Name<input class="form-control" required maxlength="60" autocomplete="off"></label>
    <label>Appearance<select class="form-select" data-face><option value="">Generated portrait</option></select></label>
    <label>Model<select class="form-select" required data-model><option value="">Choose a connected model</option></select></label></fieldset>
    <p data-existing></p><p data-availability></p>
    ${base ? '<p>' + text(base.disclosure) + '</p>' : ''}
    <p>${linked ? (creating ? 'First Ori creates the workspace solo and links the folder read-only. Then it adds the manager. ' : '') + 'A first look is a separate choice. ' : ''}${base ? 'Creating the Base won’t start a chat or schedule work.' : 'Nothing runs, gets scheduled or is published.'}</p>`;
  const source = form.querySelector('[data-source]');
  const field = form.querySelector('fieldset');
  const input = form.querySelector('input');
  const face = form.querySelector('[data-face]');
  const model = form.querySelector('[data-model]');
  const image = form.querySelector('img');
  saved.forEach(a => source.add(new Option(a.name, a.name)));
  characters.forEach(c => face.add(new Option(c.name, c.id)));
  models.forEach((m, i) => model.add(new Option(m.label, String(i))));
  if (choice?.mode === 'assign') source.value = choice.name;
  input.value =
    choice?.mode === 'create'
      ? choice.name
      : suggested || standalone
        ? proposedName(proposal.name, options.taken || [])
        : proposal.name;
  face.value = choice?.appearance
    ? choice.appearance.character?.catalog_id || ''
    : proposal.character || characters[specialist ? 1 : 0]?.id || '';
  const selected = models.findIndex(m =>
    choice?.model ? m.provider === choice.provider && m.model === choice.model : m.default
  );
  if (selected >= 0) model.value = String(selected);
  else if (base && !choice && models.length === 1) model.value = '0';
  const existing = () => saved.find(a => a.name === source.value);
  function paint() {
    const agent = existing();
    field.hidden = field.disabled = !!agent;
    const id = agent ? agent.character : face.value;
    const url = catalog?.assetFor(catalog.get(id), 'portrait');
    image.hidden = !url;
    if (url) image.src = url;
    form.querySelector('[data-existing]').textContent = agent
      ? `${agent.provider} · ${agent.model}. Their existing appearance, model and instructions stay unchanged.`
      : '';
    const availability = form.querySelector('[data-availability]');
    availability.textContent =
      !agent && !models.length
        ? base
          ? saved.length
            ? 'Choose a saved manager or connect a model in Settings.'
            : 'Connect a model in Settings, then come back to choose your manager.'
          : 'No connected model. Add a provider in Settings, or go back and work solo.'
        : !options.complete
          ? 'Some saved agents could not be checked.'
          : '';
    if (base && !agent && !models.length) {
      const settings = document.createElement('a');
      settings.href = '/settings';
      settings.target = '_blank';
      settings.rel = 'noopener';
      settings.textContent = 'Open Settings';
      availability.append(' ', settings);
    }
    const taken =
      base &&
      !agent &&
      options.taken.some(n => n.toLowerCase() === input.value.trim().toLowerCase());
    if (taken)
      availability.textContent =
        'That name is taken. Enter another name or choose a saved manager.';
    confirm.textContent =
      base?.action || (agent ? (creating ? 'Create & assign' : 'Assign manager') : suffix);
    confirm.disabled =
      !agent && (taken || !models.length || !input.value.trim() || model.value === '');
  }
  function draft() {
    const agent = existing();
    if (agent) return { choice: { mode: 'assign', name: agent.name }, revision: agent.revision };
    const m = models[model.value];
    return {
      choice: {
        mode: 'create',
        name: input.value.trim(),
        provider: m?.provider,
        model: m?.model,
        appearance: face.value
          ? { mode: 'character', character: { catalog_id: face.value } }
          : { mode: 'generated' }
      }
    };
  }
  form.oninput = paint;
  paint();
  dialog.addEventListener('close', () => remember?.(draft()));
  form.onsubmit = async event => {
    event.preventDefault();
    if (confirm.disabled || back.disabled) return;
    const next = draft();
    lock(true);
    try {
      if (!currentChoice(next, await teamOptions(), !creating))
        throw Error(
          'This name is taken or the selection changed. Check the name, or go back and review again.'
        );
      await onConfirm(next, suggested);
      dialog.close();
    } catch (err) {
      error.textContent = err.message || 'Check the current team before trying again.';
      lock(false);
    }
  };
  await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
}

// Only a lost reply needs observation. A name match in a concurrent tab
// does not prove that our reviewed profile was the one that was bound.
export async function confirmHire(base, kind, body, fetcher) {
  const requestID = crypto.randomUUID();
  let response, data;
  try {
    response = await fetcher(`${base}/welcome/${kind}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, request_id: requestID })
    });
    data = await response.json();
  } catch {
    // A transport failure can follow an accepted write.
  }
  if (response && !response.ok)
    throw Error(
      typeof data?.error === 'string'
        ? data.error
        : 'The team changed. Check Overview and review again.'
    );
  if (data) return data;
  const observed = await fetcher(`${base}/welcome/tickets`, { cache: 'no-store' });
  const snapshot = observed.ok && (await observed.json());
  if (snapshot?.operation !== body.operation || snapshot?.[`${kind}_receipt`] !== requestID)
    throw Error('Hire unconfirmed. Check the team before trying again.');
  return null;
}

export async function hireManager(id, reference, draft, fetcher = fetch) {
  const base = `/api/workspaces/${encodeURIComponent(id)}`;
  const verified = payload => {
    const roster = payload?.roles;
    if (roster?.workspace_id !== id || roster.entry_agent_name !== draft.choice.name) return null;
    return roster.roles?.find(
      row =>
        row.role_id === 'manager' && row.state === 'filled' && row.agent?.name === draft.choice.name
    )?.agent;
  };
  const payload = await confirmHire(base, 'manager', { ...reference, ...draft }, fetcher);
  if (verified(payload)) return verified(payload);
  const observed = await fetcher(`${base}/roles`, { cache: 'no-store' });
  const agent = observed.ok && verified(await observed.json());
  if (!agent) throw Error('Hire unconfirmed. Check the team or review the hire again.');
  return agent;
}

export function welcomeGoal(c) {
  return c.missionSummary?.().mission ?? c.page?.workspace?.mission ?? '';
}

export function welcomeHTML(c) {
  const ws = c.page?.workspace;
  if (!welcomeReference(ws)) return '';
  const manager = ws.entry_agent_name || ws.shared_data.entry_agent_name;
  const folder =
    manager &&
    lookAroundPending(c.page.linkedLookOffer, c.linkedLookViews?.()).find(
      f => f.review && f.lead === manager && !c.dismissedLooks?.has(f.id)
    );
  const studio = window.OriWorkspaceBuildingArt?.variantForWorkspace(ws) === 'recording';
  const goal = welcomeGoal(c);
  const art = studio
    ? window.OriWorkspaceBuildingArt.svgForVariant('recording', { context: 'catalog' })
    : '';
  return `<section class="journey-welcome ${studio ? 'journey-studio' : ''}">${art}
    <small>${studio ? 'Recording studio' : 'Workspace'} · ${manager ? `${text(manager)} · Workspace manager` : 'Solo'}</small>
    <h3>Welcome to ${text(ws.name)}</h3>
    ${goal ? `<p>${text(goal)}</p>` : ''}
    ${manager ? '' : '<p>Jot down a first idea, or meet someone who can help plan the work.</p><button class="modern-btn modern-btn-primary" data-welcome-note>Start a note</button> <button class="modern-btn modern-btn-secondary" data-welcome-manager>Meet a manager</button>'}
    ${manager && ws.shared_data.discovery_interest ? '<div data-workspace-focus></div>' : ''}
    <div>${manager ? `<p data-planning-intro>Let’s figure out your first steps. I can ask a few questions or draft a checklist now.</p>` : ''}<button class="modern-btn modern-btn-secondary" data-first-checklist>${manager ? `Plan with ${text(manager)}` : 'Write a checklist'}</button></div>
    <div data-first-offer></div>
    ${folder ? `<p>${text(firstLookDisclosure(folder))}</p><button class="modern-btn modern-btn-primary" data-welcome-look="${text(folder.id)}" data-review="${text(folder.review)}">Allow first look</button> <button class="modern-btn modern-btn-secondary" data-decline-look="${text(folder.id)}">Not now</button>` : ''}</section>`;
}

export function bindWelcome(c, root) {
  const ws = c.page?.workspace;
  const reference = welcomeReference(ws);
  if (!reference) return;
  const note = root.querySelector('[data-welcome-note]');
  if (note) note.onclick = () => c.page.showNoteModal();
  const hire = root.querySelector('[data-welcome-manager]');
  if (hire)
    hire.onclick = () =>
      reviewManager({
        name: ws.name,
        goal: welcomeGoal(c),
        linked: !!ws.directory_references?.length,
        interest: ws.shared_data.discovery_interest,
        onConfirm: async (draft, role) => {
          const agent = await hireManager(ws.id, reference, draft);
          if (role) {
            const { afterSoloHire } = await import('./first-team-arrival.js');
            return afterSoloHire(ws, reference, agent, role);
          }
          window.location.reload();
        }
      });
  const decline = root.querySelector('[data-decline-look]');
  if (decline)
    decline.onclick = () => {
      (c.dismissedLooks ??= new Set()).add(decline.dataset.declineLook);
      c.render();
    };
  const look = root.querySelector('[data-welcome-look]');
  if (look)
    look.onclick = () => {
      if (!c.lookAroundOffered(look.dataset.welcomeLook)) return;
      look.disabled = true;
      void c.lookAroundFolder(look.dataset.welcomeLook, look, look.dataset.review);
    };
}
