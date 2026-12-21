import { codexLookNotice } from './project-first-look.js';

// A transport success or an operation ID alone never earns a tick.
export function projectReceipt(review) {
  const result = review?.result;
  if (!result) return null;
  const workspace = Boolean(result.workspace_id);
  const lines = [
    [workspace, 'Workspace created', 'Workspace not verified'],
    [
      workspace && result.manager === true,
      `${review.manager} added`,
      'Manager and model not verified'
    ],
    [workspace && result.goal === true, 'Brief saved as the goal', 'Goal not verified'],
    [
      workspace && result.note === true,
      'Project description saved as a note',
      'Original note not verified'
    ]
  ];
  const complete = lines.every(([ok]) => ok);
  return {
    lines: lines.map(([ok, yes, no]) => ({ ok, text: ok ? yes : no })),
    message: complete
      ? 'Setup complete. No work started.'
      : 'Setup is incomplete or could not be verified. Check the original workspace before trying again.',
    retry: workspace && !result.note && result.retry_note === true,
    route: workspace && /^\/workspaces\/[^/?#\\]+$/.test(result.route) ? result.route : ''
  };
}

// The bubble and a reloaded conversation both draw the server's saved review.
// Change never authorizes creation, even when the form is submitted with Enter.
export function renderProject(row, initial, currentId) {
  if (
    !initial?.id ||
    !initial.revision ||
    !row?.ownerDocument ||
    row.dataset.messageId !== initial.message_id
  )
    return;
  const doc = row.ownerDocument;
  const bubble = row.firstElementChild || row;
  const element = (tag, text = '', className = '') => {
    const node = doc.createElement(tag);
    node.textContent = text;
    node.className = className;
    return node;
  };
  const card = element('section', '', 'pa-project');
  card.setAttribute('aria-label', 'Workspace setup');
  const status = element('p', '', 'personal-assistant-hire__status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const actions = element('div', '', 'personal-assistant-hire__actions');
  const button = (label, primary, click) => {
    const control = element('button', label);
    control.type = 'button';
    if (primary) control.dataset.hirePrimary = '';
    control.addEventListener('click', click);
    actions.append(control);
    return control;
  };
  let review = initial;
  let busy = false;
  bubble.style.maxWidth = '100%';
  bubble.append(card);

  function paint() {
    const title = element('h4', review.name);
    const details = element('dl');
    const model = review.model ? `${review.model} · ${review.provider}` : 'No model yet';
    for (const [label, value] of [
      ['Manager', review.manager],
      ['Model', model],
      ['Brief', review.brief]
    ]) {
      details.append(element('dt', label), element('dd', value));
    }
    const receipt = projectReceipt(review);
    card.replaceChildren(
      element('small', receipt ? 'Workspace setup' : 'New workspace'),
      title,
      details
    );
    if (!review.model)
      card.append(element('p', 'The manager can’t work until you choose a model.'));
    else if (review.destination)
      card.append(
        element(
          'p',
          `On first open, your manager will read the goal and Project description using ${review.destination} · ${review.model}. You choose which notes to start.`
        )
      );
    else card.append(element('p', 'This model isn’t available for a tool-free first look.'));
    if (review.codex_cli)
      card.append(element('p', `${codexLookNotice} The first look times out after 60 seconds.`));
    actions.replaceChildren();
    if (receipt) {
      card.dataset.result = '';
      const list = element('ul');
      for (const line of receipt.lines) {
        const item = element('li', line.text);
        if (line.ok) item.dataset.verified = '';
        list.append(item);
      }
      card.append(list);
      status.textContent = receipt.message;
      if (receipt.retry) button('Retry note', true, () => post('setup'));
      if (receipt.route) {
        const link = element('a', `Open ${review.name}`);
        link.href = `${receipt.route}?mode=details&panel=project-review`;
        actions.append(link);
      }
    } else {
      card.append(
        element('p', 'Your project description will be saved as a note. No work will start.')
      );
      button('Set it up', true, () => post('setup'));
      button('Change…', false, edit);
    }
    card.append(status, actions);
  }

  function edit() {
    const form = element('form');
    const field = (label, value, tag, max) => {
      const wrapper = element('label', label);
      const input = element(tag);
      input.required = true;
      input.maxLength = max;
      input.value = value;
      wrapper.append(input);
      form.append(wrapper);
      return input;
    };
    const name = field('Workspace name', review.name, 'input', 80);
    const brief = field('Brief · up to 300 characters', review.brief, 'textarea', 300);
    brief.rows = 4;
    form.addEventListener('submit', event => {
      event.preventDefault();
      post('change', { name: name.value, brief: brief.value });
    });
    status.textContent = '';
    actions.replaceChildren();
    const submit = element('button', 'Review changes');
    submit.type = 'submit';
    submit.dataset.hirePrimary = '';
    actions.append(submit);
    button('Cancel', false, () => {
      status.textContent = '';
      paint();
    });
    form.append(actions);
    card.replaceChildren(form, status);
    brief.focus();
  }

  async function post(action, fields = {}) {
    if (busy || !card.isConnected || currentId() !== review.conversation_id) return;
    busy = true;
    // A subsequent reply may retire an idle review, but not an acceptance
    // whose first effects and receipt are still in flight.
    if (action === 'setup') card.setAttribute('aria-busy', 'true');
    const controls = card.querySelectorAll('button, input, textarea');
    for (const control of controls) control.disabled = true;
    status.textContent = action === 'setup' ? 'Checking workspace setup…' : 'Checking the review…';
    try {
      const response = await fetch(
        `/api/personal-assistant/projects/${encodeURIComponent(review.id)}/${action}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversation_id: review.conversation_id,
            revision: review.revision,
            ...fields
          })
        }
      );
      const next = await response.json();
      if (!card.isConnected || currentId() !== review.conversation_id) return;
      if (!response.ok) {
        status.textContent = next.message || 'Reopen the conversation to check this review.';
        return;
      }
      if (
        next.id !== review.id ||
        next.conversation_id !== review.conversation_id ||
        !next.revision
      )
        throw new Error('Unexpected review');
      review = next;
      status.textContent = '';
      paint();
      actions.querySelector('button:not(:disabled), a')?.focus();
      actions.scrollIntoView({ block: 'nearest' });
    } catch {
      status.textContent =
        'The reply was interrupted. Reopen the conversation to check the saved result.';
    } finally {
      busy = false;
      card.removeAttribute('aria-busy');
      for (const control of controls) control.disabled = false;
    }
  }
  paint();
}
