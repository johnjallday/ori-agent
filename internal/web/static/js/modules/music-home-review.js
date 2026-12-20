import { setupIntroElement } from './home-experience.js';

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
  // The last guided step follows the team and folder review. Keep the
  // complete ordered plan available without repeating it above the plugins.
  const plugins = phase === 'review' ? changes(plan) : [];
  const compact = plugins.length > 0;
  if (compact) {
    appendPluginReview(doc, copy, choice, lifecycle, plugins);
    const hires = (plan.after?.agents || []).filter(agent => agent.new).map(agent => agent.name);
    if (hires.length) {
      const names = new Intl.ListFormat('en').format(hires);
      copy.append(make('p', `${names} will join your team.`, 'base-guide-note'));
    }
  } else {
    copy.append(make('p', phase ? 'What Set up Base will do' : 'This press', 'music-setup-label'));
  }
  const recap = compact ? details(doc, copy, 'All setup steps') : copy;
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
  recap.append(steps);
  // The Base's assistant (base-hires-assistant): its face, what the approval
  // covers, and the switch that leaves it out. Drawn by the caller.
  if (assistantRow) copy.append(assistantRow);
  if (plan.kept?.length) {
    const kept = make('div', '', 'music-setup-kept');
    kept.append(make('span', 'Kept:'));
    plan.kept.forEach(name => kept.append(make('span', name, 'music-setup-chip')));
    recap.append(kept);
  }
  if (plan.access) {
    const access = make('p', '', 'music-setup-access');
    access.append(make('b', 'Folder access: '), make('span', plan.access));
    recap.append(access);
  }
  if (!compact && choice.plugin_disclosure) appendPluginDisclosure(doc, copy, choice, lifecycle);
  if (plan.tools && (!compact || !plan.tools.step))
    appendToolsDisclosure(doc, copy, plan.tools, lifecycle);
  if (choice.next) copy.append(make('p', choice.next, 'music-choice-next'));
  return steps;
}

function changes(plan) {
  return [plan.plugin, plan.tools].filter(plugin => plugin?.step && plugin.step !== 'none');
}

export function baseReviewTitle(plan) {
  const plugins = changes(plan);
  const count = plugins.filter(plugin => plugin.step === 'install').length;
  if (count) return `Ori will install ${count} ${count === 1 ? 'plugin' : 'plugins'}`;
  return plugins.length ? 'Review plugin changes' : 'Review Base setup';
}

// First stable Ori release supporting each reviewed manifest. Music floors
// are recorded in independent-program-homes.md. REAPER 0.14.0 and 0.14.1 need
// home_sheet_v1, first shipped in Ori 0.0.138. The server still decides
// compatibility. Never infer an app version from a plugin's minimum_version.
const firstOriRelease = new Map([
  ['music-project-management@0.14.0', '0.0.143'],
  ['music-project-management@0.15.0', '0.0.144'],
  ['music-project-management@0.16.0', '0.0.145'],
  ['reaper-plugin@0.14.0', '0.0.138'],
  ['reaper-plugin@0.14.1', '0.0.138']
]);

function appendPluginReview(doc, copy, choice, lifecycle, plugins) {
  const make = maker(doc);
  const group = make('div', '', 'music-plugin-review');
  const versions = [];
  // A retry may only have REAPER left to install. The Base still needs Music.
  const current = choice.plan.plugin;
  if (current?.step === 'none') {
    versions.push(firstOriRelease.get(`music-project-management@${current.version}`));
  }
  const installing = plugins.every(plugin => plugin.step === 'install');
  for (const plugin of plugins) {
    const music = plugin === choice.plan.plugin;
    const id = music ? 'music-project-management' : plugin.plugin_id;
    const trust = music ? choice.plugin_disclosure : plugin.trust;
    const model = lifecycle?.trustModel?.(trust);
    const reviewed =
      model &&
      id === model.name &&
      (!music || plugin.version === choice.version) &&
      plugin.version === (trust?.Version || trust?.version) &&
      lifecycle.reviewedFingerprint?.({ trust });
    const minimum = reviewed && firstOriRelease.get(`${id}@${plugin.version}`);
    versions.push(minimum);

    const row = make('details', '', 'music-plugin-row');
    const summary = make('summary');
    const body = make('span');
    const action = { install: 'Install', update: 'Update', enable: 'Turn on' }[plugin.step];
    const name = installing || !action ? plugin.name : `${action} ${plugin.name}`;
    body.append(make('b', name));
    const description = minimum && pluginPurpose(model, plugin);
    if (description) body.append(make('small', description));
    // Keep new or more powerful requests in full view before approval.
    row.open = !description || Boolean(plugin.release_note);
    summary.append(
      icon(make, music ? 'music-note-list' : 'soundwave'),
      body,
      icon(make, 'chevron-down')
    );
    row.append(summary);
    const report = make('div', '', 'music-plugin-report');
    if (music) appendPluginDisclosure(doc, report, choice, lifecycle, { showTitle: false });
    else appendToolsDisclosure(doc, report, plugin, lifecycle, { showTitle: false });
    row.append(report);
    group.append(row);
  }
  copy.append(group);
  // A partial answer could understate the requirement for the other plugin.
  if (versions.every(Boolean)) {
    const minimum = versions.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
    copy.append(make('p', `Requires Ori Agent ${minimum} or later`, 'music-setup-compatible'));
  }
}

// From each tagged REAPER manifest's service artifact. This only decides
// whether to fold the report; Ori still verifies the download at install.
const reaperArtifacts = new Map([
  ['0.14.0', '145f13282667d2aac2c16221c3c3f51dc367e5a91f99b54c2827fee84e9f84b2'],
  ['0.14.1', '96c8a9e2b89df058071f6af94091c8dc952627a5ad61099edcd3967404be035a']
]);

// Only the familiar, fully summarized access starts folded. An extra
// permission, command, warning or external connection opens the full report.
function pluginPurpose(model, { step, version }) {
  if (
    model.mcpCommands.length ||
    model.scopes.length ||
    model.warnings.length ||
    model.unsupported.length
  )
    return '';
  if (model.name === 'reaper-plugin') {
    if (
      model.dashboard ||
      model.services.length !== 1 ||
      model.services[0].id !== 'reaper-service' ||
      model.services[0].transport !== 'mcp_stdio' ||
      model.services[0].executable !== 'reaper-plugin-darwin-arm64 serve' ||
      model.artifacts.length !== 1 ||
      model.artifacts[0].id !== 'reaper-plugin-darwin-arm64' ||
      model.artifacts[0].platform !== 'darwin/arm64' ||
      model.artifacts[0].sha256 !== reaperArtifacts.get(version) ||
      model.capabilities.some(name => name !== 'reaper-live-control — REAPER Live Control') ||
      model.surfaces.some(
        surface =>
          surface.capability !== 'reaper-live-control' ||
          !['REAPER Live Control', 'Tidy up project'].includes(surface.label)
      )
    )
      return '';
    const action = step === 'enable' ? 'Runs' : 'Downloads and runs';
    return `${action} a local service for REAPER project access and live control.`;
  }
  const tab = model.dashboard;
  if (
    model.services.length ||
    model.artifacts.length ||
    model.surfaces.length ||
    model.capabilities.length ||
    tab?.label !== 'Songs' ||
    tab.hosts.length ||
    tab.sendsReads ||
    tab.keys.length ||
    tab.operations.length ||
    new Set(tab.reads.map(item => item.id)).size !== baseReads.size ||
    tab.reads.some(item => !baseReads.has(item.id)) ||
    tab.screens.some(item => !baseScreens.has(item.id))
  )
    return '';
  return 'Adds a Songs tab that reads project details, tags, groups and progress.';
}

function icon(make, name) {
  const node = make('i', '', `bi bi-${name}`);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function appendRelease(doc, section, { name, version, url, fallback, kind }) {
  const make = maker(doc);
  if (name) section.append(make('h4', name, 'music-setup-tools__title'));
  let source = '';
  try {
    const parsed = new URL(url);
    source =
      parsed.hostname === 'github.com'
        ? `by ${parsed.pathname.split('/')[1]} on GitHub`
        : `from ${parsed.hostname}`;
  } catch (_) {
    if (fallback) source = `from ${fallback}`;
  }
  const facts = [version && `Version ${version}`, source, url && 'Reviewed release'].filter(
    Boolean
  );
  if (!facts.length) return;
  const line = make('p', '', 'music-setup-kept music-choice-meta');
  line.dataset[kind] = 'true';
  for (const fact of facts) line.append(make('span', fact, 'music-setup-chip'));
  section.append(line);
}

function appendFacts(doc, section, rows) {
  const make = maker(doc);
  const list = make('dl', '', 'music-setup-tools__facts');
  for (const [label, value] of rows) {
    if (value) list.append(make('dt', label), make('dd', value));
  }
  if (list.children.length) section.append(list);
}

// The songs' integration (base-hires-assistant): what its own install review
// shows before consent, here before the press — what it is and is not, what it
// does not touch, its source, release and platform, and its full trust report,
// including the executable and download digest. When the press installs
// none, only why.
export function appendToolsDisclosure(doc, copy, tools, lifecycle, { showTitle = true } = {}) {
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
  appendRelease(doc, section, {
    name: showTitle ? tools.name || 'Its tools' : '',
    version: tools.version,
    url: tools.source_url,
    fallback: tools.source,
    kind: 'toolsFacts'
  });
  for (const line of [tools.about, tools.scope])
    if (line) section.append(make('p', line, 'music-setup-tools__line'));
  if (tools.release_note) section.append(make('p', tools.release_note, 'plugin-trust-warning'));
  appendFacts(doc, section, [
    ['Publisher', tools.publisher],
    ['Source', tools.source_url || tools.source],
    ['Installed version', tools.installed_version],
    [
      'Runs on',
      tools.platforms
        ?.map(platform => (platform === 'darwin/arm64' ? 'Mac with Apple silicon' : platform))
        .join(', ')
    ]
  ]);
  section.append(
    lifecycle.renderTrustReport(tools.trust || {}, { summary: false, groupAdditions: true })
  );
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

// Only summarize groups whose complete scope we can show. New permissions
// and screens use the open, verbatim disclosure until they have a preview.
const baseReads = new Map([
  [
    'home.projects',
    [
      'Projects',
      'Name, stage, status, next action, priority, connection status and last saved time'
    ]
  ],
  ['home.sheet', ['Song details', 'Saved numbers such as tempo and track count']],
  ['home.labels', ['Tags & groups', 'Your tags and each song’s folder name']],
  [
    'home.fill',
    ['Progress', 'How many songs still need details and whether Ori is working or needs your help']
  ]
]);
const baseScreens = new Map([
  ['home.project', 'the project you pick'],
  ['home.project_list', 'the project list'],
  ['home.fill', 'a prompt to fill in missing details']
]);

function baseTabPreview(doc, dashboard) {
  if (!dashboard) return null;
  const { fileTree, label, reads = [], screens = [] } = dashboard;
  if (reads.some(row => !baseReads.has(row.id)) || screens.some(row => !baseScreens.has(row.id)))
    return null;
  const make = maker(doc);
  const preview = make('div', '', 'music-choice-preview');
  function tab(symbol, title, change, example) {
    const frame = make('div', '', 'music-preview-tab');
    const head = make('div', '', 'music-preview-heading');
    head.append(icon(make, symbol), make('b', title), make('span', change));
    if (example) head.append(make('small', 'Example'));
    frame.append(head);
    preview.append(frame);
    return frame;
  }
  if (fileTree) {
    const files = tab('folder2-open', 'Files', 'New columns', true);
    const scroll = make('div', '', 'music-preview-columns');
    const table = make('table');
    table.setAttribute('aria-label', 'Example Files tab with added columns');
    const header = make('tr');
    const row = make('tr');
    header.append(make('th', 'Name'));
    row.append(make('td', 'Example song'));
    const examples = { 'Last saved': 'Yesterday', Tempo: '92 BPM', Length: '3:41', Tracks: '14' };
    for (const column of fileTree.columns) {
      const th = make('th', column);
      th.setAttribute('aria-label', `New column, ${column}`);
      header.append(th);
      row.append(make('td', Object.hasOwn(examples, column) ? examples[column] : '—'));
    }
    table.append(header, row);
    scroll.append(table);
    files.append(scroll);
    preview.append(
      make(
        'p',
        'Ori displays Files. The plugin runs no code here and receives no data from this tab.',
        'music-preview-note'
      )
    );
  }
  if (!label) return preview;
  const example =
    reads.some(row => row.id === 'home.projects') && reads.some(row => row.id === 'home.sheet');
  const page = tab('music-note-list', label, 'New tab', example);
  if (example) {
    const song = make('div', '', 'music-preview-song');
    const title = make('div');
    title.append(make('b', 'First Light'), make('small', '92 BPM · 3:41 · 14 tracks'));
    song.append(icon(make, 'soundwave'), title, make('span', 'Mixing'));
    page.append(song);
  }
  if (reads.length) {
    preview.append(make('b', `What ${label} can read in this Base`));
    const access = make('dl', '', 'music-preview-access');
    for (const read of reads) {
      const [title, scope] = baseReads.get(read.id);
      access.append(make('dt', title), make('dd', scope));
    }
    preview.append(access);
  } else {
    preview.append(make('p', `${label} reads no workspace data.`));
  }
  if (screens.length) {
    const names = screens.map(row => baseScreens.get(row.id));
    const list = new Intl.ListFormat('en', { type: 'disjunction' }).format(names);
    const replaces = screens.some(row => row.id === 'home.project_list')
      ? ` ${label} replaces the project list button.`
      : '';
    preview.append(
      make(
        'p',
        `On request, Ori shows ${list}.${replaces} The tab can’t make changes through these screens.`
      )
    );
  }
  return preview;
}

// Keep the source and exact disclosure available alongside the examples.
function appendPluginDisclosure(doc, copy, choice, lifecycle, { showTitle = true } = {}) {
  const make = maker(doc);
  if (typeof lifecycle?.renderTrustReport !== 'function')
    throw new Error('The plugin review could not load. Reopen setup to try again.');
  const model = lifecycle.trustModel?.(choice.plugin_disclosure);
  const preview = baseTabPreview(doc, model?.dashboard);
  appendRelease(doc, copy, {
    name: showTitle ? choice.plan?.plugin?.name : '',
    version: choice.version,
    url: choice.source,
    kind: 'pluginFacts'
  });
  const more = details(doc, copy, 'About this plugin');
  if (choice.source) more.append(make('p', `Reviewed source: ${choice.source}`));
  const plain =
    model &&
    (!model.dashboard || (model.dashboard.fileTree && !model.dashboard.label)) &&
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
  if (plain && preview) copy.append(preview);
  const report = lifecycle.renderTrustReport(choice.plugin_disclosure, {
    summary: false,
    groupAdditions: true,
    dashboardPreview: plain ? null : preview
  });
  (plain ? more : copy).append(report);
}
