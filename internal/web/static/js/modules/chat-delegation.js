// A suggestion belongs to one saved turn. Only pressing the enabled review
// button submits a write; check, hydration and refresh are read-only.
let active;
export function restoreOffer(row) {
  if (
    active &&
    row.dataset.leadMessageId === active.message &&
    row.dataset.leadSessionId === active.conversation
  )
    row.firstElementChild?.append(active.host);
}
function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function button(text, click, primary = false) {
  const node = element('button', text);
  node.type = 'button';
  node.className = `modern-btn modern-btn-${primary ? 'primary' : 'secondary'}`;
  node.onclick = click;
  return node;
}
function options(select, rows = [], label = 'Choose…') {
  select.replaceChildren(new Option(label, ''));
  for (const { id, name } of rows || []) select.add(new Option(name, id));
}
function field(parent, label, tag = 'select') {
  const wrap = element('label', label);
  const control = element(tag);
  control.className = tag === 'select' ? 'form-select' : 'form-control';
  wrap.append(control);
  parent.append(wrap);
  return control;
}
async function request(action, data) {
  const response = await fetch('/api/chat/delegation', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...data, action })
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      result.message || result.error?.message || 'Check the saved request and try again.'
    );
  return result;
}
function receipt(host, data) {
  const link = element('a', 'Open ticket');
  link.href = `/workspaces/${encodeURIComponent(data.slug)}/task/${encodeURIComponent(data.ticket)}`;
  host.replaceChildren(
    element('strong', data.title),
    element('p', data.reason || `Saved for ${data.agent}. Check the ticket for progress.`),
    link
  );
}
export function offerWork(row, offer, origin) {
  if (!row || !offer || offer.clarify || !origin.message || !origin.conversation) return;
  const bubble = row.firstElementChild;
  if (!bubble || bubble.querySelector('.chat-delegation')) return;
  const host = element('div');
  host.className = 'chat-delegation';
  active?.host.remove();
  active = { ...origin, host };
  const status = element('p');
  status.setAttribute('role', 'status');
  const dismiss = button('Keep chatting', () => {
    active = null;
    host.remove();
    document.getElementById('personalAssistantInput')?.focus();
  });
  const open = button(
    offer.cadence ? 'Review schedule' : 'Work in background',
    async () => {
      open.disabled = true;
      try {
        const data = await request('choices', origin);
        if (!host.isConnected) return;
        if (data.ticket) return receipt(host, data);
        if (!data.choices?.length) {
          status.textContent = 'Add an agent to an active workspace first.';
          return;
        }
        review(host, origin, data, status, dismiss);
      } catch (error) {
        status.textContent = error.message;
      } finally {
        open.disabled = false;
      }
    },
    true
  );
  host.append(open, dismiss, status);
  bubble.append(host);
}

function review(host, origin, data, status, dismiss) {
  const form = element('fieldset');
  form.append(element('legend', 'Review work'));
  const brief = field(form, 'Outcome', 'textarea');
  brief.maxLength = 4000;
  brief.rows = 3;
  brief.value = data.brief;
  const destination = field(form, 'Workspace');
  options(destination, data.choices, 'Choose a workspace');
  destination.value = origin.workspace || (data.choices.length === 1 ? data.choices[0].id : '');
  destination.disabled = !!origin.manager;
  const agent = field(form, 'Agent');
  const folder = field(form, 'Read from');
  const sources = element('div');
  form.append(sources);
  let revision = 0;
  let approval;
  let timer;
  function input() {
    return {
      ...origin,
      brief: brief.value,
      workspace: destination.value,
      instance: agent.value,
      directory: folder.value,
      files: Array.from(sources.querySelectorAll('input:checked'), node => node.value)
    };
  }
  const check = button('Check saved work', async () => {
    check.disabled = true;
    try {
      const saved = await request('check', approval);
      if (saved.ticket) return receipt(host, saved);
      form.disabled = false;
      dismiss.disabled = false;
      check.hidden = true;
      refresh();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      check.disabled = false;
    }
  });
  check.hidden = true;
  const start = button(
    'Start work',
    async () => {
      if (!approval || form.disabled) return;
      form.disabled = true;
      dismiss.disabled = true;
      start.disabled = true;
      status.textContent = 'Saving…';
      try {
        receipt(host, await request('confirm', approval));
      } catch (error) {
        status.textContent = error.message + ' Check before trying again.';
        check.hidden = false;
        check.focus();
      }
    },
    true
  );
  function invalidate() {
    clearTimeout(timer);
    revision++;
    approval = null;
    start.disabled = true;
  }
  function refresh() {
    invalidate();
    const key = revision;
    const fields = input();
    if (!fields.workspace || !fields.instance || !fields.brief.trim()) {
      status.textContent = 'Choose a workspace, agent and outcome.';
      return;
    }
    if (fields.directory && (!fields.files.length || fields.files.length > 2)) {
      status.textContent = 'Choose one or two files.';
      return;
    }
    status.textContent = 'Checking access…';
    timer = setTimeout(async () => {
      try {
        const result = await request('preview', fields);
        if (key !== revision || !host.isConnected) return;
        status.textContent = `${result.model} receives only this brief${fields.files.length ? ' and the selected text' : ''}. No tools or file changes.`;
        approval = { ...fields, token: result.token };
        start.disabled = false;
      } catch (error) {
        if (key === revision) status.textContent = error.message;
      }
    }, 200);
  }
  function roster() {
    const choice = data.choices.find(item => item.id === destination.value);
    options(agent, choice?.agents, 'Choose an agent');
    if (choice?.agents.length === 1) agent.selectedIndex = 1;
    options(folder, choice?.folders, 'Brief only');
    sources.replaceChildren();
    refresh();
  }
  folder.onchange = async () => {
    sources.replaceChildren();
    if (!folder.value) return refresh();
    invalidate();
    const chosen = folder.value;
    status.textContent = 'Checking folder…';
    try {
      const { files } = await request('files', input());
      if (chosen !== folder.value) return;
      for (const name of files) {
        const item = element('label', name);
        const box = element('input');
        box.type = 'checkbox';
        box.value = name;
        item.prepend(box);
        sources.append(item);
      }
      if (!files.length)
        sources.append(element('p', 'No available .txt, .md or .csv files under 16 KB.'));
      refresh();
    } catch (error) {
      if (chosen === folder.value) status.textContent = error.message;
    }
  };
  destination.onchange = roster;
  brief.oninput = agent.onchange = sources.onchange = refresh;
  host.replaceChildren(form, status, start, check, dismiss);
  roster();
  brief.focus();
}
if (typeof window !== 'undefined') window.OriChatDelegation = { offerWork, restoreOffer };
