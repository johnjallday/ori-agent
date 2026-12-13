// A host-written chat card, never a message or an attachment. Only the
// server's opaque reviews go back on confirmation; paths are display only.
const folders = {
  documents: ['Documents', 'Projects and records'],
  downloads: ['Downloads', 'An inbox for new files'],
  desktop: ['Desktop', 'Screenshots and work in progress']
};

export function welcomeAllowed({ hq, welcome, seen, search, hash, busy, draft, conversation }) {
  if (!hq || hq !== welcome || seen || hash || busy || draft || conversation) return false;
  const params = new URLSearchParams(search);
  return [...params.keys()].every(
    key =>
      key === 'home' ||
      (key === 'view' && params.get(key) === 'map') ||
      (key === 'quest' && params.get(key) === 'build-hq')
  );
}

export function selectedReviews(rows, checked) {
  return Object.fromEntries(
    rows
      .filter(row => row.review && !row.workspace_id && !row.problem && checked.has(row.key))
      .map(row => [row.key, row.review])
  );
}

export function setupLabel(count) {
  return `Set up ${count} workspace${count === 1 ? '' : 's'}`;
}

// Retry only the original witnesses that still lack a verified workspace.
// A replacement at the same location must never inherit the old selection.
export function setupResult(rows, selected, additions = new Set()) {
  const retry = {};
  const added = [];
  const existing = [];
  const problems = [];
  const next = new Set(additions);
  for (const row of rows) {
    const name = folders[row.key][0];
    if (row.workspace_id) {
      if (row.added) next.add(row.workspace_id);
      (next.has(row.workspace_id) ? added : existing).push(name);
    } else if (selected[row.key]) {
      retry[row.key] = selected[row.key];
      problems.push(`${name}: ${row.problem || 'Not confirmed.'}`);
    }
  }
  const summary = [
    added.length && `Added: ${added.join(', ')}.`,
    existing.length && `Already connected: ${existing.join(', ')}.`,
    ...problems
  ]
    .filter(Boolean)
    .join(' ');
  return { summary, retry, additions: next };
}

async function request(hq, action, extra = {}) {
  const response = await fetch('/api/personal-assistant/everyday-folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hq, action, ...extra })
  });
  if (!response.ok) throw new Error('Quick setup unavailable');
  const result = await response.json();
  if (!Array.isArray(result.folders)) throw new Error('Could not check folders');
  return result.folders;
}

function init() {
  const card = document.getElementById('everydayFolders');
  if (!card) return;
  const title = document.getElementById('everydayTitle');
  const status = document.getElementById('everydayStatus');
  const choices = document.getElementById('everydayChoices');
  const access = document.getElementById('everydayAccess');
  const actions = document.getElementById('everydayActions');
  const panel = window.PersonalAssistantPanel;
  const input = document.getElementById('personalAssistantInput');
  let hq = '';
  let welcome = '';
  let pending = false;
  let generation = 0;
  let timer;
  const shown = new Set();
  function seen(id, record = false) {
    const key = `ori.everyday.welcome.${id}`;
    if (record) shown.add(id);
    try {
      if (record) localStorage.setItem(key, '1');
      return shown.has(id) || localStorage.getItem(key) === '1';
    } catch (_) {
      return shown.has(id);
    }
  }

  function allowed() {
    return welcomeAllowed({
      hq,
      welcome,
      seen: seen(hq),
      search: panel.arrivalSearch(),
      hash: location.hash,
      busy:
        document.hidden ||
        panel.conversationLocked() ||
        window.PersonalAssistantRecipient?.current()?.kind !== 'personal' ||
        window.PersonalAssistantFolderContext?.hasFolder?.() ||
        window.PersonalAssistantLink?.hasLink?.() ||
        document.querySelector(
          '.modal.show, #personalAssistantFolderChooser:not([hidden]), #personalAssistantFolderOffer:not([hidden]), #personalAssistantSecondBrain[data-placement="thread"]:not([hidden])'
        ),
      draft: input.value || panel._state.draft,
      conversation:
        window.PersonalAssistantConversation?.currentId?.() ||
        document.querySelector('#homeAssistantConversation [data-message-role]')
    });
  }
  function close() {
    generation++;
    card.hidden = true;
    choices.replaceChildren();
    actions.replaceChildren();
    pending = false;
  }
  function button(label, run, primary = false) {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = `modern-btn modern-btn-sm modern-btn-${primary ? 'primary' : 'secondary'}`;
    control.textContent = label;
    control.addEventListener('click', run);
    actions.append(control);
    return control;
  }
  function later() {
    close();
    input.focus();
  }
  function present() {
    card.hidden = false;
    title.focus({ preventScroll: true });
    card.scrollIntoView({ block: 'start' });
  }
  function review(rows) {
    const checked = new Set();
    choices.replaceChildren();
    actions.replaceChildren();
    access.hidden = false;
    const ready = rows.every(row => row.workspace_id);
    title.textContent = ready
      ? 'All three workspaces are ready'
      : 'Add everyday folders to your map';
    status.textContent = ready
      ? 'Your managers and permissions are unchanged.'
      : 'Choose the folders you want on Home. Your files stay where they are.';
    const selected = () => selectedReviews(rows, checked);
    const submit = button('', () => void confirm(selected()), true);
    submit.hidden = ready;
    const update = () => {
      const count = Object.keys(selected()).length;
      submit.textContent = setupLabel(count);
      submit.disabled = count === 0;
    };
    for (const row of rows) {
      const [name, purpose] = folders[row.key];
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = row.key;
      box.disabled = Boolean(!row.review || row.workspace_id || row.problem);
      box.checked = !box.disabled;
      if (box.checked) checked.add(row.key);
      box.addEventListener('change', () => {
        if (box.checked) checked.add(row.key);
        else checked.delete(row.key);
        update();
      });
      const copy = document.createElement('span');
      const heading = document.createElement('strong');
      heading.textContent = name;
      copy.append(heading, ` · ${purpose}`);
      const existing =
        row.workspace_id && `Already connected${row.manager ? ` · ${row.manager}` : ''}`;
      for (const line of [row.path, row.problem || existing]) {
        if (!line) continue;
        const note = document.createElement('small');
        note.textContent = line;
        copy.append(note);
      }
      label.append(box, copy);
      choices.append(label);
    }
    update();
    button(ready ? 'Done' : 'Maybe later', later);
    button('Show me a project folder', () => {
      close();
      window.PersonalAssistantFolder?.openChooser?.();
    });
    present();
  }
  function result(rows, outcome) {
    title.textContent = Object.keys(outcome.retry).length
      ? 'Some folders still need attention'
      : 'Your map is ready';
    choices.replaceChildren();
    actions.replaceChildren();
    status.textContent = outcome.summary;
    access.hidden = true;
    if (Object.keys(outcome.retry).length) {
      button(
        `Retry ${Object.keys(outcome.retry)
          .map(key => folders[key][0])
          .join(', ')}`,
        () => void confirm(outcome.retry, outcome.additions),
        true
      );
    }
    button('Done', later);
    present();
  }
  async function confirm(selected, additions) {
    if (pending || !Object.keys(selected).length) return;
    pending = true;
    const version = generation;
    for (const field of card.querySelectorAll('input, button')) field.disabled = true;
    status.textContent = 'Checking your selections…';
    try {
      const rows = await request(hq, 'setup', { selected });
      if (version === generation) result(rows, setupResult(rows, selected, additions));
    } catch (_) {
      if (version !== generation) return;
      status.textContent = 'Couldn’t confirm the result. Retry to check these same folders.';
      actions.replaceChildren();
      button('Retry', () => void confirm(selected, additions), true);
      button('Close', later);
      present();
    } finally {
      if (version === generation) pending = false;
    }
  }
  async function open() {
    if (pending || !allowed()) return;
    const version = ++generation;
    pending = true;
    try {
      const rows = await request(hq, 'review');
      if (version !== generation || !allowed()) return;
      seen(hq, true);
      window.PersonalAssistantHQCard.finishWelcome();
      if (
        !panel.isOpen() &&
        !panel.open(document.getElementById('personalAssistantLauncher'), {
          focus: false,
          preserveConversation: true
        })
      )
        return;
      review(rows);
    } catch (_) {
      // The existing HQ welcome remains usable when the review is unavailable.
    } finally {
      if (version === generation) pending = false;
    }
  }
  function schedule() {
    if (!welcome || welcome !== hq || seen(hq) || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void open();
    }, 1000);
  }
  function relationship(pa) {
    const next = pa?.state === 'active' ? pa.hq_workspace_id : '';
    if (next !== hq) close();
    hq = next;
    schedule();
  }
  document.addEventListener('personal-assistant:hq-receipt', event => {
    welcome = event.detail?.welcome;
    schedule();
  });
  document.addEventListener('personal-assistant:status', event =>
    relationship(event.detail.personalAssistant)
  );
  for (const event of [
    'personal-assistant:sent',
    'personal-assistant:folder-started',
    'personal-assistant:closed'
  ])
    document.addEventListener(event, close);
  relationship(panel?._state.personalAssistant);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
