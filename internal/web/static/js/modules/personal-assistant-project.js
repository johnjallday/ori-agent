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
    card.replaceChildren(element('small', 'New workspace'), title, details);
    if (!review.model)
      card.append(element('p', 'The manager can’t work until you choose a model.'));
    actions.replaceChildren();
    if (review.result) {
      card.dataset.result = '';
      const { workspace_id, manager, goal, note, retry_note } = review.result;
      status.textContent =
        workspace_id && manager && goal && note
          ? 'Workspace set up. No work started.'
          : 'Setup is not fully verified. Reopen this conversation to check the result.';
      if (retry_note) button('Retry note', true, () => post('setup'));
    } else {
      card.append(
        element('p', 'Your project description will be saved as a note. No work will start.')
      );
      button('Set it up', true, () => post('setup'));
      button('Change…', false, edit);
    }
    card.append(actions, status);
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
    const controls = card.querySelectorAll('button, input, textarea');
    for (const control of controls) control.disabled = true;
    status.textContent = 'Checking the review…';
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
      actions.querySelector('button:not(:disabled)')?.focus();
    } catch {
      status.textContent =
        'The reply was interrupted. Reopen the conversation to check the saved result.';
    } finally {
      busy = false;
      for (const control of controls) control.disabled = false;
    }
  }
  paint();
}
