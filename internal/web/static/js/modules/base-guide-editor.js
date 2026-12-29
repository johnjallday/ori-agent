import { node, button } from './personal-vault.js';

export function guideMeaning(guide) {
  if (guide.scope === 'context') return '';
  const label = '“' + guide.name + '”';
  if (guide.scope === 'ask') return 'When you say ' + label + ', I’ll ask which projects you mean.';
  if (guide.scope === 'one')
    return label + ' means just ' + guide.projects[guide.primary - 1].title + '.';
  if (guide.projects.length === 1) return label + ' means ' + guide.projects[0].title + '.';
  return label + ' means all ' + guide.projects.length + ' projects together.';
}

// The saved guide contains the approved report, never the evidence drawer.
function report(guide) {
  const box = node('div', '', 'init-report');
  if (guide.overview) box.append(node('p', guide.overview));
  const multiple = guide.projects.length > 1;
  const heading = multiple
    ? ['one', 'ask'].includes(guide.scope) || /^(my )?projects$/i.test(guide.name)
      ? 'What each project does'
      : 'Projects in ' + guide.name
    : 'About ' + guide.name;
  box.append(node('h3', heading));
  for (const p of guide.projects) {
    const line = node('p');
    line.append(node('strong', p.title), ' · ', p.description);
    box.append(line);
  }
  if (guide.connections) box.append(node('h3', 'How they connect'), node('p', guide.connections));
  if (guide.first) {
    const first = node('p');
    first.append(node('strong', guide.projects[guide.first - 1].title), ' · ', guide.reason);
    box.append(node('h3', 'Where I’d start'), first);
  }
  if (guideMeaning(guide)) box.append(node('p', guideMeaning(guide), 'init-meaning'));
  return box;
}

function sources({ active, answer, total, partial }) {
  const n = active.length;
  const label = 'Reviewed ' + n + ' of ' + total + (total === 1 ? ' project' : ' projects');
  const details = node('details', '', 'init-sources');
  details.append(node('summary', label + (partial ? ' · Partial coverage' : '')));
  details.append(
    node(
      'small',
      'Based on the approved introductions. Quotes show the original evidence, including after edits.'
    )
  );
  active.forEach((row, i) => {
    details.append(
      node('strong', row.file.location.trail),
      node('blockquote', answer.draft.projects[i].quote, 'look-quote')
    );
  });
  details.ontoggle = () => {
    if (details.open) details.scrollIntoView({ block: 'start' });
  };
  return details;
}

function compare(existing, guide) {
  const old = node('details', '', 'guide-previous init-compare');
  old.append(
    node('summary', 'Compare with the saved guide for ' + existing.name),
    report(existing)
  );
  const dropped = existing.projects.filter(p => !guide.projects.some(row => row.title === p.title));
  const names = dropped.map(p => p.title).join(', ');
  const changes = dropped.length
    ? 'Replacing the guide removes ' +
      (names.length < 48
        ? names
        : dropped.length + (dropped.length === 1 ? ' project' : ' projects')) +
      '.'
    : 'Replacing the guide updates the saved report.';
  const meaning = existing.name.length < 40 ? ' of “' + existing.name + '”' : '';
  const warning =
    guideMeaning(existing) && guideMeaning(guide) !== guideMeaning(existing)
      ? changes + ' It also removes the saved meaning' + meaning + '.'
      : changes;
  return { old, warning };
}

function askMeaning(guide, update) {
  const box = node('fieldset', '', 'project-guide-box');
  const legend = node('legend', 'When you say “' + guide.name + '”, what should I include?');
  const options = node('div', '', 'guide-scope');
  box.append(legend, options);
  const pick = node('select');
  pick.setAttribute('aria-label', 'Which project');
  guide.projects.forEach((p, i) => pick.add(new Option(p.title, String(i + 1))));
  pick.value = String(guide.primary || 1);
  pick.onchange = () => {
    guide.primary = Number(pick.value);
    update();
  };
  pick.hidden = guide.scope !== 'one';
  function option(scope, text) {
    const label = node('label');
    const input = node('input');
    input.type = 'radio';
    input.name = 'project-meaning';
    input.checked = guide.scope === scope;
    input.onchange = () => {
      guide.scope = scope;
      pick.hidden = scope !== 'one';
      if (scope === 'one') guide.primary = Number(pick.value);
      else delete guide.primary;
      update();
    };
    label.append(input, node('span', text));
    options.append(label);
  }
  if (guide.overview) option('context', 'No shorthand');
  const n = guide.projects.length;
  option(
    'all',
    n === 1 ? guide.projects[0].title : n === 2 ? 'Both projects' : 'All ' + n + ' projects'
  );
  if (n > 1) option('one', 'Just one project');
  option('ask', 'Ask me first');
  box.append(pick);
  return { box, legend };
}

function editable(guide, next) {
  const form = node('div', '', 'guide-edits');
  const name = node('input');
  name.value = guide.name;
  name.maxLength = 160;
  const title = node('label', 'Guide name');
  title.append(name);
  form.append(title);
  function update() {
    next.disabled =
      !guide.name ||
      guide.projects.some(p => !p.description) ||
      Boolean(guide.first && (!guide.overview || !guide.reason));
  }
  function area(label, item, key, limit) {
    const field = node('label', label);
    const input = node('textarea');
    input.rows = 2;
    input.maxLength = limit;
    input.value = item[key] || '';
    input.oninput = () => {
      item[key] = input.value.replace(/\s+/g, ' ').trim();
      update();
    };
    field.append(input);
    form.append(field);
  }
  if (guide.first) area('Overview', guide, 'overview', 480);
  for (const p of guide.projects) area(p.title, p, 'description', 240);
  if (guide.first) {
    if (guide.projects.length > 1) area('Connections (optional)', guide, 'connections', 320);
    const label = node('label', 'Where I’d start');
    const first = node('select');
    guide.projects.forEach((p, i) => first.add(new Option(p.title, String(i + 1))));
    first.value = String(guide.first);
    first.onchange = () => {
      guide.first = Number(first.value);
    };
    label.append(first);
    form.append(label);
    area('Why start here', guide, 'reason', 320);
  }
  const more = node('details', '', 'guide-previous');
  const { box, legend } = askMeaning(guide, update);
  more.append(node('summary', 'How to use this name in chat'), box);
  form.append(more);
  name.oninput = () => {
    guide.name = name.value.trim();
    legend.textContent = 'When you say “' + guide.name + '”, what should I include?';
    update();
  };
  update();
  return form;
}

export function guideEditor({
  body,
  footer,
  screen,
  primary,
  run,
  current,
  leave,
  manager,
  savedGuide,
  subject,
  saveGuide,
  refresh
}) {
  function open() {
    const guide = savedGuide();
    if (!guide) {
      screen('No saved guide');
      body.append(node('p', 'You can create a guide by reviewing your Base.'));
      footer.replaceChildren(button('Done', () => leave()));
      primary('Review my Base', refresh);
      return;
    }
    screen('What ' + manager + ' remembers');
    body.append(report(guide));
    body.append(
      node(
        'small',
        'This guide is available to ' + manager + ' in future chats for this Base.',
        'guide-privacy'
      )
    );
    const controls = node('div', '', 'guide-edit-actions');
    controls.append(
      button('Edit guide', () => edit(guide)),
      button('Refresh guide', refresh),
      button('Forget guide', () => {
        screen('Forget this guide?');
        body.append(
          node(
            'p',
            'Remove this guide from future chats. Your files, setup and previous chats will stay as they are.'
          )
        );
        footer.replaceChildren(button('Cancel', open));
        primary('Forget guide', () =>
          run('Removing the guide…', async () => {
            await saveGuide('forget_guide');
            if (current()) open();
          })
        );
      })
    );
    body.append(controls);
    footer.replaceChildren(button('Done', () => leave()));
    primary('Talk to ' + manager, () => leave(true));
  }

  function edit(guide, source) {
    screen('Edit guide', source && 'Editing');
    const changes = structuredClone(guide);
    footer.replaceChildren(button('Cancel', () => (source ? draft(guide, source) : open())));
    const next = primary('Review changes', () => draft(changes, source));
    body.append(editable(changes, next));
  }

  function draft(guide, source) {
    const existing = savedGuide();
    const replacing = source && existing;
    const phase =
      source && source.active.length < source.total
        ? 'Reviewed ' + source.active.length + ' of ' + source.total
        : 'Complete';
    screen(source ? 'What I found in ' + subject() : 'Review your guide', source && phase);
    body.append(report(guide));
    const controls = node('div', '', 'init-controls');
    if (source) controls.append(sources(source));
    else controls.append(button('Cancel', open));
    controls.append(button('Edit', () => edit(guide, source)));
    body.append(controls);
    footer.replaceChildren();
    if (replacing) {
      const { old, warning } = compare(existing, guide);
      body.append(old);
      footer.append(node('small', warning, 'init-warning look-safety'));
    }
    footer.append(
      node(
        'small',
        'Save this report for future chats in this Base. It may repeat source text.',
        'init-note'
      )
    );
    primary(replacing ? 'Replace saved guide' : 'Save to Base', () =>
      run('Saving your guide…', async () => {
        await saveGuide(
          source ? 'look_guide_save' : 'edit_guide',
          guide,
          source?.look,
          source?.answer.proof
        );
        if (current()) open();
      })
    );
  }
  return { open, draft };
}
