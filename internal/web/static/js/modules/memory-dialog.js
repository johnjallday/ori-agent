// Small native dialogs shared by the shelf, Profile and the assistant drawer.
// All memory text (including Markdown) is inert.
export function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}

export function button(label, action, primary = false) {
  const el = node('button', label, 'modern-btn modern-btn-' + (primary ? 'primary' : 'secondary'));
  el.type = 'button';
  el.onclick = action;
  return el;
}

export async function memoryRequest(url, body) {
  const response = await fetch(url, {
    cache: 'no-store',
    ...(body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
  });
  const data = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(data.message || data.error), { status: response.status });
  return data;
}

export function memoryDialog(label) {
  const dialog = node('dialog', '', 'memory-dialog memory-flow');
  dialog.setAttribute('aria-label', label);
  const heading = node('h2', label);
  heading.tabIndex = -1;
  const content = node('div');
  const status = node('p', '', 'user-knowledge-status');
  status.setAttribute('role', 'status');
  const actions = node('div', '', 'reviewed-knowledge-actions');
  const cancel = button('Cancel', () => dialog.close());
  dialog.append(heading, content, status, actions);
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  function show(title, nodes, controls) {
    heading.textContent = title;
    status.textContent = '';
    content.replaceChildren(...nodes);
    actions.replaceChildren(...controls, cancel);
    dialog.scrollTop = 0;
    heading.focus();
  }
  return { dialog, content, actions, cancel, status, show };
}
