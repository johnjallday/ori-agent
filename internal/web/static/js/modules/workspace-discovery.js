// The survey and optional assistant supply evidence, never a workspace name,
// path, grant or creation payload. Keep all suggested destinations host-owned.
const interests = new Map([
  ['audio', ['Music Production', 'music-note-beamed']],
  ['code', ['Software Development', 'code-slash']],
  ['notes', ['Personal Knowledge', 'journal-bookmark']],
  ['manuscript', ['Writing', 'pen']],
  ['corpus', ['Research', 'search']],
  ['finance', ['Personal Finance', 'wallet2']],
  ['learning', ['Learning', 'book']],
  ['travel', ['Travel', 'compass']]
]);

export function workspaceIdeas(hints = [], rows = []) {
  const result = new Map();
  function add(id, evidence) {
    if (!interests.has(id) || !evidence || result.has(id)) return;
    result.set(id, { id, name: interests.get(id)[0], evidence });
  }
  for (const hint of hints) add(hint.interest, hint.evidence);
  for (const row of rows) {
    if (row.suggested && !row.problem && row.why)
      add(row.interest, 'Assistant suggestion · ' + row.why);
  }
  return [...result.values()];
}

export function namedInterest(value) {
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name || name.length > 60) return null;
  for (const [id, [title]] of interests) {
    if (title.toLowerCase() === name.toLowerCase()) return { id, name: title };
  }
  return { name };
}

function icon(id) {
  const glyph = document.createElement('i');
  glyph.className = 'bi bi-' + (interests.get(id)?.[1] || 'stars') + ' discovery-icon';
  glyph.setAttribute('aria-hidden', 'true');
  return glyph;
}

// Reuse the ordinary creation dialog. Its existing operation guard decides if
// the draft can be accepted. Leave the caller open if the request is blocked.
export function openWorkspaceDraft(trigger) {
  const form = document.getElementById('nameWorkspaceModal');
  const dialog = window.bootstrap.Modal.getOrCreateInstance(form);
  let opening;
  const onShow = event => (opening = event);
  form.addEventListener('show.bs.modal', onShow);
  dialog.show(trigger);
  form.removeEventListener('show.bs.modal', onShow);
  return Boolean(opening && !opening.defaultPrevented);
}

export function discoveryView({
  title,
  status,
  choices,
  actions,
  access,
  element,
  control,
  button,
  present,
  close,
  finish
}) {
  function screen(heading, description) {
    choices.replaceChildren();
    actions.replaceChildren();
    access.hidden = true;
    title.textContent = heading;
    status.textContent = description;
  }

  function preview(idea, back) {
    screen('Set up ' + idea.name + '?', 'Start with an empty workspace on your map.');
    const line = element('div', '', 'discovery-idea');
    const body = element('div');
    body.append(
      element('strong', 'Nothing linked'),
      element(
        'small',
        'No folders, projects or goals. You can add them with a workspace agent later.'
      )
    );
    line.append(icon(idea.id), body);
    choices.append(line);
    const start = button(
      'Review workspace',
      () => {
        if (openWorkspaceDraft(start)) finish();
        else
          status.textContent =
            'Check the previous request in Add workspace first. Nothing was created.';
      },
      true
    );
    start.dataset.projectName = idea.name;
    button('Back', back);
    present();
  }

  function choose(back) {
    screen(
      'What interests you?',
      'Pick an area or name your own. You can review it before creating anything.'
    );
    const grid = element('div', '', 'discovery-interests');
    const again = () => choose(back);
    for (const [id, [name]] of interests) {
      const item = control(name, () => preview({ id, name }, again));
      item.prepend(icon(id));
      grid.append(item);
    }
    const form = element('form', '', 'discovery-custom');
    const label = element('label', 'Something else?', 'everyday-project-field');
    const input = element('input', '', 'form-control form-control-sm');
    input.placeholder = 'e.g. Gardening';
    input.maxLength = 60;
    label.append(input);
    const submit = control('Preview', null, true);
    submit.type = 'submit';
    submit.disabled = true;
    input.addEventListener('input', () => {
      submit.disabled = !namedInterest(input.value);
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      const idea = namedInterest(input.value);
      if (idea) preview(idea, again);
    });
    form.append(label, submit);
    choices.append(grid, form);
    button('Back', back);
    present();
  }

  function results({ ideas, details, folders, again }) {
    screen(
      'Workspaces for you',
      ideas.length
        ? 'Which of these would you like on your map? Each starts empty.'
        : 'No clear matches this time. You can choose an interest yourself.'
    );
    const back = () => results({ ideas, details, folders, again });
    for (const idea of ideas) {
      const card = element('article', '', 'discovery-idea');
      const body = element('div');
      const action = control('Set up', () => preview(idea, back));
      action.setAttribute('aria-label', 'Set up ' + idea.name);
      body.append(element('strong', idea.name), element('small', idea.evidence), action);
      card.append(icon(idea.id), body);
      choices.append(card);
    }
    if (details.length) {
      const more = element('details', '', 'everyday-more everyday-scan');
      more.append(
        element('summary', 'Scan details'),
        ...details.map(text => element('small', text))
      );
      choices.append(more);
    }
    button(
      ideas.length ? 'Add another interest' : 'Choose interests',
      () => choose(back),
      !ideas.length
    );
    button('Review folders', folders);
    button('Look again', again);
    button('Done', close);
    present();
  }
  return { choose, results };
}
