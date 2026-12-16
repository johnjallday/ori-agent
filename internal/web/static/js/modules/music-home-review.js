import { setupIntroElement } from './home-experience.js';

// A decision card, not a second trust report. Always keep the complete host
// disclosure; only purely descriptive contributions may sit behind Details.
// Answers the model the owner picked on the step that asks for one
// (pickedModel, null until then) and lets the caller follow the pick.
export function renderHomeChoice(doc, copy, choice, lifecycle) {
  const make = maker(doc);
  let picked = null;
  const followers = [];
  const picks = {
    pickedModel: () => picked,
    onModelChange: fn => followers.push(fn)
  };
  if (choice.notice && choice.sections)
    copy.append(make('small', choice.notice, 'music-choice-ready'));
  for (const line of choice.lines || []) copy.append(make('p', line));
  for (const section of choice.sections || []) {
    const row = make('section', '', 'music-choice-row');
    row.append(make('h4', section.heading));
    for (const line of section.lines || []) row.append(make('p', line));
    for (const person of section.people || []) {
      const member = make('div', '', 'music-choice-person');
      member.append(
        make('span', person.name),
        make('small', person.change, person.lead ? 'music-choice-lead' : '')
      );
      row.append(member);
    }
    copy.append(row);
  }
  // Ori has no default model: the step asks for one, and the one picked
  // becomes the default (hire-asks-for-model).
  if (choice.models?.length) {
    const field = make('label', '', 'music-choice-model');
    field.append(make('span', 'Model'));
    const list = make('select', '', 'form-select form-select-sm');
    list.dataset.homeChoiceModel = 'true';
    const none = make('option', 'Choose a model');
    none.value = '';
    none.disabled = true;
    none.selected = true;
    list.append(none);
    choice.models.forEach((model, index) => {
      const option = make('option', model.label || model.model);
      option.value = String(index);
      list.append(option);
    });
    list.addEventListener('change', () => {
      picked = list.value === '' ? null : choice.models[Number(list.value)] || null;
      followers.forEach(fn => fn(picked));
    });
    field.append(list);
    copy.append(field);
  }
  if (choice.details?.length) {
    const more = details(doc, copy, 'Setup details');
    for (const line of choice.details) more.append(make('p', line));
  }
  if (choice.plugin_disclosure) appendPluginDisclosure(doc, copy, choice, lifecycle);
  if (choice.next) copy.append(make('p', choice.next, 'music-choice-next'));
  return picks;
}

// The one-press set-up (base-setup-one-press): the steps the press runs, in
// order, what it keeps, how folder access changes, and the plugin it needs.
// Everything comes from the server's plan, the same one the press runs.
export function renderBaseSetupPlan(
  doc,
  copy,
  choice,
  lifecycle,
  { picture = null, assistantRow = null, phase = '' } = {}
) {
  const make = maker(doc);
  const plan = choice.plan || {};
  if (choice.notice) copy.append(make('small', choice.notice, 'music-choice-ready'));
  // A step is just another view of the same digest-bound plan. Trust and
  // approval belong together, after the team and access comparison.
  if (!phase || phase === 'intro') {
    const intro = setupIntroElement(doc, plan.intro);
    if (intro) copy.append(intro);
    if (phase === 'intro') {
      if (!intro) throw new Error('This introduction changed. Review setup again.');
      copy.append(
        make(
          'p',
          'Your notes, tickets and conversations stay here. Files stay where they are.',
          'base-guide-note'
        )
      );
      return;
    }
  }
  if (picture) copy.append(picture);
  if (phase === 'team') {
    if (assistantRow) copy.append(assistantRow);
    const lead = plan.steps?.find(step => step.kind === 'lead');
    for (const step of [
      lead,
      ...(plan.steps || []).filter(step => step.kind === 'hire' || step.kind === 'songs')
    ]) {
      if (!step) continue;
      const row = make('p', step.detail, 'base-guide-note');
      if (step.chip) row.append(make('span', step.chip, 'music-setup-chip'));
      copy.append(row);
    }
    if (plan.access) copy.append(make('p', plan.access, 'music-setup-access'));
    return;
  }
  if (phase === 'review') {
    if (
      (plan.plugin?.step !== 'none' && !choice.plugin_disclosure) ||
      (plan.tools?.step && !plan.tools.trust)
    ) {
      throw new Error('Plugin details are unavailable. Review setup again.');
    }
    if (plan.plugin?.step === 'none') {
      copy.append(
        make(
          'p',
          [plan.plugin.name, plan.plugin.version, 'Already enabled'].filter(Boolean).join(' · '),
          'base-guide-plugin'
        )
      );
    }
  }
  copy.append(make('p', phase ? 'What Set up Base will do' : 'This press', 'music-setup-label'));
  const steps = make('ol', '', 'music-setup-steps');
  steps.dataset.baseSetupSteps = 'true';
  (plan.steps || []).forEach((step, index) => {
    const item = make('li', '', 'music-setup-step');
    item.dataset.step = String(step.kind || '');
    const mark = make('span', String(index + 1), 'music-setup-step__mark');
    mark.setAttribute('aria-hidden', 'true');
    const body = make('div', '', 'music-setup-step__body');
    const head = make('b', step.title);
    if (step.chip) head.append(make('span', step.chip, 'music-setup-chip'));
    body.append(head);
    if (step.detail) body.append(make('small', step.detail));
    item.append(mark, body);
    steps.append(item);
  });
  copy.append(steps);
  // The Base's assistant (base-hires-assistant): its face, what the approval
  // covers, and the switch that leaves it out. Drawn by the caller.
  if (assistantRow) copy.append(assistantRow);
  if (plan.kept?.length) {
    const kept = make('div', '', 'music-setup-kept');
    kept.append(make('span', 'Kept:'));
    plan.kept.forEach(name => kept.append(make('span', name, 'music-setup-chip')));
    copy.append(kept);
  }
  if (plan.access) {
    const access = make('p', '', 'music-setup-access');
    access.append(make('b', 'Folder access: '), make('span', plan.access));
    copy.append(access);
  }
  if (choice.plugin_disclosure) appendPluginDisclosure(doc, copy, choice, lifecycle);
  if (plan.tools) appendToolsDisclosure(doc, copy, plan.tools, lifecycle);
  if (choice.next) copy.append(make('p', choice.next, 'music-choice-next'));
  return steps;
}

// The songs' integration (base-hires-assistant): what its own install review
// shows before consent, here before the press — what it is and is not, what it
// does not touch, its source, release and platform, and its full trust report,
// which stays in view because the integration runs on this computer. When the
// press installs none, only why.
export function appendToolsDisclosure(doc, copy, tools, lifecycle) {
  const make = maker(doc);
  const section = make('section', '', 'music-setup-tools');
  section.dataset.baseSetupTools = tools.step || 'none';
  if (!tools.step) {
    if (tools.why) {
      section.append(make('p', tools.why, 'music-setup-why'));
      copy.append(section);
    }
    return section;
  }
  if (typeof lifecycle?.renderTrustReport !== 'function')
    throw new Error('The plugin review could not load. Reopen setup to try again.');
  section.append(make('h4', tools.name || 'Its tools', 'music-setup-tools__title'));
  let source = '';
  try {
    const url = new URL(tools.source_url);
    source =
      url.hostname === 'github.com'
        ? `by ${url.pathname.split('/')[1]} on GitHub`
        : `from ${url.hostname}`;
  } catch (_) {
    source = tools.source ? `from ${tools.source}` : '';
  }
  const facts = [
    tools.version && `Version ${tools.version}`,
    source,
    tools.source_url && 'Reviewed release'
  ].filter(Boolean);
  if (facts.length) {
    const chips = make('p', '', 'music-setup-kept music-choice-meta');
    chips.dataset.toolsFacts = 'true';
    facts.forEach(fact => chips.append(make('span', fact, 'music-setup-chip')));
    section.append(chips);
  }
  for (const line of [tools.about, tools.scope, tools.release_note])
    if (line) section.append(make('p', line, 'music-setup-tools__line'));
  const rows = [
    ['Publisher', tools.publisher],
    ['Source', tools.source_url || tools.source],
    ['Installed version', tools.installed_version],
    ['Release version', tools.version],
    ['Minimum reviewed version', tools.minimum_version],
    ['Platform', (tools.platforms || []).join(', ')],
    ['Integration', tools.plugin_id],
    ['Required host features', (tools.host_features || []).join(', ')]
  ].filter(([, value]) => value);
  if (rows.length) {
    const list = make('dl', '', 'music-setup-tools__facts');
    for (const [label, value] of rows) list.append(make('dt', label), make('dd', value));
    section.append(list);
  }
  section.append(lifecycle.renderTrustReport(tools.trust || {}, { summary: false }));
  copy.append(section);
  return section;
}

// The plan as the press runs it with the assistant switched off: the server's
// steps and agents without exactly the ones it marked optional.
export function planWithoutAssistant(plan) {
  if (!plan) return plan;
  return {
    ...plan,
    steps: (plan.steps || []).filter(step => !step.optional),
    after: plan.after
      ? { ...plan.after, agents: (plan.after.agents || []).filter(agent => !agent.optional) }
      : plan.after
  };
}

function maker(doc) {
  return (tag, text, cls = '') => {
    const node = doc.createElement(tag);
    node.className = cls;
    node.textContent = text || '';
    return node;
  };
}

function details(doc, copy, name) {
  const make = maker(doc);
  const node = make('details', '', 'music-choice-details');
  node.append(make('summary', name));
  copy.append(node);
  return node;
}

// The plugin the step installs or changes: an illustrative Songs page, its
// version and source, and its full trust report. A page of the plugin's own
// reads workspace data, so its disclosure is never folded away.
function appendPluginDisclosure(doc, copy, choice, lifecycle) {
  const make = maker(doc);
  if (typeof lifecycle?.renderTrustReport !== 'function')
    throw new Error('The plugin review could not load. Reopen setup to try again.');
  const model = lifecycle.trustModel?.(choice.plugin_disclosure);
  const columns = model?.dashboard?.fileTree?.columns;
  if (columns?.length) {
    const preview = make('div', '', 'music-choice-preview');
    const table = make('table');
    const header = make('tr');
    const example = make('tr');
    const examples = { 'Last saved': 'Yesterday', Tempo: '92 BPM', Length: '3:41', Tracks: '14' };
    for (const [i, column] of ['Song', ...columns].entries()) {
      header.append(make('th', column));
      example.append(make('td', i ? examples[column] || '—' : 'Example song'));
    }
    table.append(make('caption', 'Songs page, example'), header, example);
    preview.append(table);
    copy.append(preview);
  }
  let source = '';
  try {
    const url = new URL(choice.source);
    source =
      url.hostname === 'github.com'
        ? `by ${url.pathname.split('/')[1]} on GitHub`
        : `from ${url.hostname}`;
  } catch (_) {
    /* The full reviewed source remains in details. */
  }
  // The plugin's facts as chips: its name, version and where it comes from.
  const facts = [
    choice.plan?.plugin?.name,
    choice.version && `Version ${choice.version}`,
    source,
    choice.source && 'Reviewed release'
  ].filter(Boolean);
  if (facts.length) {
    const chips = make('p', '', 'music-setup-kept music-choice-meta');
    chips.dataset.pluginFacts = 'true';
    facts.forEach(fact => chips.append(make('span', fact, 'music-setup-chip')));
    copy.append(chips);
  }
  const more = details(doc, copy, 'About this plugin');
  if (choice.source) more.append(make('p', `Reviewed source: ${choice.source}`));
  const report = lifecycle.renderTrustReport(choice.plugin_disclosure, { summary: false });
  const plain =
    model &&
    (!model.dashboard || (columns && !model.dashboard.label)) &&
    [
      'mcpCommands',
      'services',
      'artifacts',
      'scopes',
      'unsupported',
      'warnings',
      'surfaces',
      'capabilities'
    ].every(key => model[key]?.length === 0);
  (plain ? more : copy).append(report);
}
