import { node, button } from './personal-vault.js';

export function guideMeaning(guide) {
  const label = '“' + guide.name + '”';
  if (guide.scope === 'ask') return 'When you say ' + label + ', I’ll ask which projects you mean.';
  if (guide.scope === 'one')
    return label + ' means just ' + guide.projects[guide.primary - 1].title + '.';
  if (guide.projects.length === 1) return label + ' means ' + guide.projects[0].title + '.';
  return label + ' means all ' + guide.projects.length + ' projects together.';
}

function descriptions(guide, source) {
  const list = node('div', '', 'guide-descriptions');
  for (const [i, p] of guide.projects.entries()) {
    const line = node(source ? 'details' : 'div', '', 'guide-description');
    const title = node(source ? 'summary' : 'div');
    title.append(node('strong', p.title), node('span', p.description));
    line.append(title);
    if (source) {
      line.append(
        node('small', 'From ' + source.active[i].file.location.trail),
        node('blockquote', source.answer.draft.projects[i].quote, 'look-quote')
      );
    }
    list.append(line);
  }
  return list;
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
  const n = guide.projects.length;
  option(
    'all',
    n === 1 ? guide.projects[0].title : n === 2 ? 'Both projects' : 'All ' + n + ' projects'
  );
  if (n > 1) option('one', 'Just one project');
  option('ask', 'Ask me first');
  box.append(pick);
  return box;
}

function editable(guide, update) {
  const form = node('div', '', 'guide-edits');
  const title = node('label', 'Name to use in chat');
  const name = node('input');
  name.value = guide.name;
  name.maxLength = 160;
  name.oninput = () => {
    guide.name = name.value.trim();
    update();
  };
  title.append(name);
  form.append(title);
  for (const p of guide.projects) {
    const label = node('label', p.title);
    const input = node('textarea');
    input.rows = 2;
    input.maxLength = 240;
    input.value = p.description;
    input.oninput = () => {
      p.description = input.value.replace(/\s+/g, ' ').trim();
      update();
    };
    label.append(input);
    form.append(label);
  }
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
    body.append(node('p', guideMeaning(guide), 'look-lead'), descriptions(guide));
    body.append(
      node(
        'small',
        'These names, descriptions and your answer are available to ' +
          manager +
          ' in future chats for this Base.',
        'guide-privacy'
      )
    );
    const controls = node('div', '', 'guide-edit-actions');
    controls.append(
      button('Edit guide', () => draft(structuredClone(guide))),
      button('Refresh guide', refresh),
      button('Forget guide', () => {
        screen('Forget this guide?');
        body.append(
          node(
            'p',
            'Remove these saved descriptions and your answer from future chats. Your files, setup and previous chats will stay as they are.'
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

  function draft(guide, source, editing = !source) {
    const existing = savedGuide();
    const replacing = source && existing;
    const title =
      guide.projects.length === 1
        ? 'What I learned about ' + guide.name
        : /projects$/i.test(guide.name)
          ? 'How these projects fit together'
          : 'How ' + guide.name + ' fits together';
    screen(editing ? 'Edit guide' : source ? title : 'Review your guide');
    footer.replaceChildren(button(source ? 'Back to preview' : 'Cancel', source?.back || open));
    const label = editing
      ? 'Review changes'
      : replacing
        ? 'Replace saved guide'
        : 'Save to this Base';
    const next = primary(label, () => {
      if (editing) return draft(guide, source, false);
      return run('Saving your guide…', async () => {
        await saveGuide(
          source ? 'look_guide_save' : 'edit_guide',
          guide,
          source?.look,
          source?.answer.proof
        );
        if (current()) open();
      });
    });
    function update() {
      next.disabled =
        !guide.name || guide.projects.some(p => !p.description) || (!editing && !guide.scope);
    }
    if (editing) {
      body.append(editable(guide, update));
    } else {
      if (source) body.append(node('p', source.answer.draft.overview, 'look-lead'));
      const head = node('div', '', 'look-folder-header');
      head.append(
        node(
          'strong',
          source
            ? 'Draft guide · ' +
                guide.projects.length +
                ' source' +
                (guide.projects.length === 1 ? '' : 's')
            : 'Project descriptions'
        ),
        button('Edit guide', () => draft(guide, source, true))
      );
      body.append(head, descriptions(guide, source));
      if (replacing) {
        const old = node('details', '', 'guide-previous');
        const dropped = existing.projects.filter(
          p => !guide.projects.some(row => row.title === p.title)
        );
        old.append(
          node('summary', 'Compare with the saved guide for ' + existing.name),
          node('p', guideMeaning(existing)),
          descriptions(existing)
        );
        const changes = dropped.length
          ? 'Replacing the guide removes ' + dropped.map(p => p.title).join(', ') + ' from it.'
          : 'Replacing the guide updates the project descriptions.';
        const meaning =
          existing.name === guide.name
            ? ' It also updates what “' + existing.name + '” means in chat.'
            : ' It also removes the saved meaning of “' + existing.name + '” from future chats.';
        body.append(old, node('small', changes + meaning));
      }
      body.append(askMeaning(guide, update));
      footer.prepend(
        node(
          'small',
          'Future chats in this Base will use these names, descriptions and your answer. Descriptions may repeat source text.',
          'look-safety'
        )
      );
    }
    update();
  }
  return { open, draft };
}
