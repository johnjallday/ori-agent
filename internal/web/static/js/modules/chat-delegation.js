// A suggestion belongs to one saved turn. Only pressing the enabled review
// button submits a write; check, hydration and refresh are read-only.
let active;
const work = new Map();
let poll;
let generation = 0;
export function restoreOffer(row) {
  const message = row.dataset.leadMessageId || row.dataset.messageId;
  const conversation = row.dataset.leadSessionId || row.dataset.conversationId;
  const data = work.get(message);
  const bubble = row.firstElementChild;
  if (!bubble) return;
  if (data && data.conversation === conversation) {
    let host = bubble.querySelector('.chat-delegation');
    if (!host) {
      host = element('div');
      host.className = 'chat-delegation';
      bubble.append(host);
    }
    if (
      !host.querySelector('input,textarea,fieldset:disabled') &&
      host.dataset.snapshot !== snapshot(data)
    )
      receipt(host, data);
  } else if (active && message === active.message && conversation === active.conversation)
    bubble.append(active.host);
}
function snapshot(data) {
  return JSON.stringify([
    data.status,
    data.version,
    data.next,
    data.runs,
    data.title,
    data.agent,
    data.reason,
    data.slug
  ]);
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
  let response, result;
  try {
    response = await fetch('/api/chat/delegation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...data, action }),
      signal: AbortSignal.timeout(30000)
    });
    result = await response.json();
  } catch {
    throw new Error('No reply from Ori. Check your connection.');
  }
  if (!response.ok)
    throw new Error(
      result.message || result.error?.message || 'Check the saved request and try again.'
    );
  return result;
}
function nextLabel(next, zone) {
  return (
    new Date(next).toLocaleString(undefined, {
      timeZone: zone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    }) +
    ' · ' +
    zone
  );
}
function timing(parent, initial, changed) {
  const cadence = field(parent, 'Repeat');
  cadence.add(new Option('Daily', 'daily'));
  cadence.add(new Option('Weekly', 'weekly'));
  cadence.value = initial.type;
  const day = field(parent, 'Day');
  ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].forEach(
    (name, i) => day.add(new Option(name, String(i)))
  );
  day.value = String(initial.day_of_week || 0);
  const clock = field(parent, 'Time', 'input');
  clock.type = 'time';
  clock.value = initial.time_of_day;
  const zone = field(parent, 'Time zone', 'input');
  zone.value = initial.time_zone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  day.parentElement.hidden = cadence.value === 'daily';
  cadence.onchange = () => {
    day.parentElement.hidden = cadence.value === 'daily';
    changed();
  };
  day.onchange = clock.oninput = zone.oninput = changed;
  return () => ({
    cadence: cadence.value,
    day: Number(day.value),
    clock: clock.value,
    zone: zone.value
  });
}
function scheduleControls(host, data) {
  const origin = {
    conversation: data.conversation,
    message: data.message,
    manager: data.manager,
    workspace: data.workspace,
    version: data.version
  };
  const controls = element('fieldset');
  host.append(controls);
  const notice = element('p');
  notice.setAttribute('role', 'status');
  const update = async (action, fields = {}) => {
    controls.disabled = true;
    try {
      receipt(host, await request(action, { ...origin, ...fields }));
    } catch (error) {
      notice.textContent = error.message;
      controls.disabled = false;
    }
  };
  function edit() {
    controls.replaceChildren();
    const save = button('Save schedule', () => update('edit', values()), true);
    let revision = 0;
    const refresh = async () => {
      const key = ++revision;
      save.disabled = true;
      try {
        const { next } = await request('timing', { ...origin, ...values() });
        if (key !== revision) return;
        notice.textContent =
          (data.enabled ? 'Next: ' : 'If resumed: ') + nextLabel(next, values().zone);
        save.disabled = false;
      } catch (error) {
        if (key === revision) notice.textContent = error.message;
      }
    };
    const values = timing(controls, data.schedule, refresh);
    controls.append(
      notice,
      save,
      button('Back', () => receipt(host, data))
    );
    refresh();
    controls.querySelector('select').focus();
  }
  controls.append(
    button(data.enabled ? 'Pause' : 'Resume', () => update(data.enabled ? 'pause' : 'resume')),
    button('Edit schedule', edit),
    button('Cancel schedule', () => update('cancel')),
    notice
  );
}
function showRuns(host, data) {
  for (const run of [...data.runs].reverse()) {
    const details = element('details');
    details.dataset.run = run.key;
    const label = run.status === 'success' ? 'Open result' : 'Run · ' + run.status;
    const summary = element('summary', label + ' · ' + new Date(run.at).toLocaleString());
    const body = element('p');
    details.append(summary, body);
    details.ontoggle = async () => {
      if (!details.open || body.dataset.loaded) return;
      body.textContent = 'Loading…';
      try {
        const result = await request('result', {
          message: data.message,
          manager: data.manager,
          conversation: data.conversation,
          workspace: data.workspace,
          run: run.key
        });
        body.textContent = result.result;
        body.dataset.loaded = 'yes';
      } catch (error) {
        body.textContent = error.message;
      }
    };
    host.append(details);
  }
}
function receipt(host, data) {
  const previous = work.get(data.message);
  work.set(data.message, data);
  if (!previous || snapshot(previous) !== snapshot(data)) {
    // A poll started before the write must not erase its receipt.
    generation++;
    schedulePoll(500);
  }
  host.dataset.snapshot = snapshot(data);
  host.dataset.chatWork = data.ticket;
  const opened = Array.from(host.querySelectorAll('details[open]'));
  const link = element('a', 'Open ticket');
  link.href = `/workspaces/${encodeURIComponent(data.slug)}?ticket=${encodeURIComponent(data.ticket)}`;
  link.addEventListener('click', event => {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      window.PersonalAssistantPanel?.close({ restoreFocus: false });
    }
  });
  if (active?.host === host) active = null;
  const schedule = data.schedule
    ? data.enabled
      ? 'Scheduled · Next: ' + nextLabel(data.next, data.schedule.time_zone)
      : 'Schedule paused'
    : data.scheduled
      ? 'Schedule cancelled'
      : '';
  const progress = element(
    'p',
    [
      data.agent,
      ['Paused', 'Scheduled'].includes(data.status) ? '' : data.status,
      schedule,
      data.reason
    ]
      .filter(Boolean)
      .join(' · ')
  );
  progress.setAttribute('role', 'status');
  const focused = host.contains(document.activeElement);
  host.replaceChildren(element('strong', data.title), progress, link);
  showRuns(host, data);
  for (const disclosure of opened) {
    const same = Array.from(host.querySelectorAll('details')).find(
      d => d.dataset.run === disclosure.dataset.run
    );
    same?.replaceWith(disclosure);
  }
  if (data.schedule) scheduleControls(host, data);
  if (focused && !host.contains(document.activeElement)) link.focus({ preventScroll: true });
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
        review(host, origin, data, status, dismiss, offer);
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

function review(host, origin, data, status, dismiss, offer) {
  const form = element('fieldset');
  form.append(element('legend', offer.cadence ? 'Review schedule' : 'Review work'));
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
  const downloads = /\b(downloads|clean ?up)\b/i.test(data.brief);
  const clock = data.brief.match(/\b(?:at |@)(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  const hour = clock
    ? (clock[3] ? Number(clock[1]) % 12 : Number(clock[1])) + (/pm/i.test(clock[3]) ? 12 : 0)
    : 9;
  const when = offer.cadence
    ? timing(
        form,
        {
          type: offer.cadence,
          day_of_week: offer.day,
          time_of_day: `${String(hour).padStart(2, '0')}:${clock?.[2] || '00'}`
        },
        refresh
      )
    : () => ({});
  let revision = 0;
  let approval;
  let timer;
  function input() {
    return {
      ...origin,
      ...when(),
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
    offer.cadence ? 'Schedule review' : 'Start work',
    async () => {
      if (!approval || form.disabled) return;
      form.disabled = true;
      dismiss.disabled = true;
      start.disabled = true;
      status.textContent = 'Saving…';
      try {
        receipt(host, await request('confirm', approval));
      } catch (error) {
        status.textContent = error.message + ' Check saved work before trying again.';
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
    if (downloads && !fields.directory) {
      status.textContent = 'Link Downloads in Files first. No access was granted.';
      return;
    }
    if (!downloads && fields.directory && (!fields.files.length || fields.files.length > 2)) {
      status.textContent = 'Choose one or two files.';
      return;
    }
    status.textContent = 'Checking access…';
    timer = setTimeout(async () => {
      try {
        const result = await request('preview', fields);
        if (key !== revision || !host.isConnected) return;
        const access = result.downloads
          ? 'Only file sizes and dates in Downloads. No file contents, AI calls, moves or deletions.'
          : `${result.model} receives only this brief${fields.files.length ? ' and the selected text' : ''}. No tools or file changes.`;
        status.textContent =
          (result.next ? 'Next: ' + nextLabel(result.next, fields.zone) + '. No run now. ' : '') +
          access;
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
    options(
      folder,
      choice?.folders?.filter(dir => dir.id !== choice.downloads),
      'Brief only'
    );
    folder.disabled = downloads;
    if (downloads) {
      folder.replaceChildren(new Option('Downloads · metadata only', choice?.downloads || ''));
    }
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
function schedulePoll(delay) {
  clearTimeout(poll);
  poll = setTimeout(refreshWork, delay);
}
export function mapLabels(rows) {
  const labels = Object.create(null);
  const priority = [
    'Needs input',
    'Blocked',
    'Running',
    'Failed',
    'Starting',
    'Queued',
    'Scheduled',
    'Paused',
    'Finished'
  ];
  const rank = row => {
    const idx = priority.indexOf(row.status);
    return idx < 0 ? priority.length : idx;
  };
  for (const row of [...rows].sort((a, b) => rank(a) - rank(b)))
    labels[row.workspace] ??= row.status;
  return labels;
}
async function refreshWork() {
  if (document.hidden || !document.getElementById('personalAssistantPanel')) return;
  const key = ++generation;
  try {
    const { work: rows } = await request('activity', {});
    if (key !== generation) return;
    work.clear();
    for (const data of rows) work.set(data.message, data);
    document.querySelectorAll('#homeAssistantConversation [data-chat-work]').forEach(host => {
      if (!rows.some(data => data.ticket === host.dataset.chatWork)) host.remove();
    });
    document
      .querySelectorAll(
        '#homeAssistantConversation [data-message-id], #homeAssistantConversation [data-lead-message-id]'
      )
      .forEach(restoreOffer);
    window.OriWorkspaceMap?.updateChatWork?.(mapLabels(rows));
    const target = new URL(location.href).searchParams.get('chatWork');
    if (target && window.PersonalAssistantPanel?.openFolderReport) {
      const url = new URL(location.href);
      url.searchParams.delete('chatWork');
      history.replaceState(null, '', url);
      const item = rows.find(row => row.ticket === target);
      if (item) await visit(item);
    }
    const fast = rows.some(
      data =>
        ['Queued', 'Running', 'Starting'].includes(data.status) ||
        (data.next && Date.parse(data.next) < Date.now() + 20000)
    );
    schedulePoll(fast ? 2500 : 15000);
  } catch {
    if (key !== generation) return;
    document.querySelectorAll('[data-chat-work] > [role=status]').forEach(status => {
      status.textContent = 'Reconnecting…';
      status.closest('[data-chat-work]').dataset.snapshot = '';
    });
    schedulePoll(6000);
  }
}
async function visit(data, trigger) {
  const panel = window.PersonalAssistantPanel;
  const conversations = window.PersonalAssistantConversation;
  const input = document.getElementById('personalAssistantInput');
  if (
    (input?.value || window.OriAskRouting?.getState?.().busy) &&
    (data.manager || conversations?.currentId() !== data.conversation)
  ) {
    panel.open(trigger);
    conversations.notify('Finish your draft before switching conversations.');
    return;
  }
  if (data.manager) {
    const path = `/workspaces/${encodeURIComponent(data.slug)}`;
    if (location.pathname !== path) {
      location.assign(path + '?chatWork=' + encodeURIComponent(data.ticket));
      return;
    }
    await panel.openFolderReport(
      data.workspace,
      { sessionID: data.conversation, messageID: data.message, chatWork: true },
      trigger
    );
  } else {
    panel.open(trigger);
    if (!panel.choosePersonal()) return;
    if (conversations.currentId() !== data.conversation)
      await conversations.resume(data.conversation, { beforeNavigate: () => !input?.value });
  }
  const target = document.querySelector(`[data-chat-work="${CSS.escape(data.ticket)}"]`);
  if (target) {
    (target.querySelector('summary') || target.querySelector('a'))?.focus();
    target.scrollIntoView({ block: 'nearest' });
  } else if (!conversations?.isLoading?.()) {
    conversations?.notify?.('This message isn’t available here. Check Tickets in the workspace.');
  }
}
function openWork(id, trigger) {
  const rows = Array.from(work.values()).filter(row => row.workspace === id);
  if (rows.length === 1) {
    void visit(rows[0], trigger);
    return;
  }
  const dialog = element('dialog');
  dialog.className = 'chat-work-list ui-section';
  dialog.setAttribute('aria-label', 'Work from chat');
  dialog.append(element('h2', 'Work from chat'));
  for (const row of rows)
    dialog.append(
      button(row.status + ' · ' + row.title, () => {
        dialog.close();
        void visit(row, trigger);
      })
    );
  dialog.append(button('Close', () => dialog.close()));
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
if (typeof window !== 'undefined') {
  window.OriChatDelegation = { offerWork, restoreOffer, openWork };
  document.addEventListener('visibilitychange', () => schedulePoll(0));
  document.addEventListener('personal-assistant:opened', () => schedulePoll(0));
  window.addEventListener('online', () => schedulePoll(0));
  window.addEventListener('pageshow', () => schedulePoll(0));
  schedulePoll(250);
}
