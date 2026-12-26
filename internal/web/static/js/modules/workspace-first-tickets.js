import { chromeText as text } from './workspace-command-chrome.js';
import { bindFocus } from './workspace-focus.js';
import { openInterview } from './workspace-checklist-interview.js';
import { confirmHire, welcomeSheet, reviewManager, welcomeReference } from './workspace-welcome.js';

// Slot identity belongs to Ori, not the model. A rewritten ticket no longer
// carries the specialist suggestion made for the original work.
export function checklistItem(operation, slot, item, value, manager) {
  const title = value.trim();
  const suggestion =
    item.specialist && item.title === title ? { specialist: item.specialist, manager } : {};
  return { slot, title, key: `welcome:${operation}:${slot}`, ...suggestion };
}

const base = id => `/api/workspaces/${encodeURIComponent(id)}`;
async function receipts(id, operation, fetcher = fetch) {
  const response = await fetcher(`${base(id)}/welcome/tickets`, { cache: 'no-store' });
  const data = response.ok && (await response.json());
  if (data?.workspace_id !== id || data.operation !== operation || !data.saved)
    throw Error('Could not verify these tickets. Check Overview again.');
  return data;
}

// Once submitted the selection is frozen. Retry only unresolved slots, using
// the very same keys even when the last status read also failed.
export async function saveChecklist(id, reference, selected, fetcher = fetch) {
  for (const item of selected) {
    if (item.saved || item.conflict) continue;
    try {
      const response = await fetcher(`${base(id)}/welcome/tickets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...reference,
          request_id: crypto.randomUUID(),
          slot: item.slot,
          title: item.title,
          specialist: item.specialist,
          manager: item.manager
        })
      });
      const ticket = response.ok && (await response.json());
      if (
        ticket?.id &&
        ticket.owning_workspace_id === id &&
        ticket.source_id === item.key &&
        ticket.title === item.title
      )
        item.saved = true;
    } catch {
      /* Transport failure is not proof of a missing ticket. */
    }
  }
  const snapshot = await receipts(id, reference.operation, fetcher);
  for (const item of selected) {
    const title = snapshot.saved[item.key];
    if (!item.saved && title) {
      if (title === item.title) item.saved = true;
      else item.conflict = true;
    }
  }
  return snapshot;
}

async function reviewChecklist(ws, reference) {
  const sheet = welcomeSheet('Your first checklist');
  const { dialog, content, back, confirm } = sheet;
  back.textContent = 'Maybe later';
  content.textContent = 'Checking for existing tickets…';
  let data;
  try {
    data = await receipts(ws.id, reference.operation);
  } catch (err) {
    content.textContent = err.message;
    return;
  }
  if (!dialog.open) return;
  const saved = Object.values(data.saved);
  if (saved.length) {
    content.innerHTML = `<p>Already in Tickets:</p><ul>${saved.map(title => `<li>${text(title)}</li>`).join('')}</ul>`;
    confirm.hidden = true;
    back.textContent = 'Close';
    return;
  }
  const show = (items, manager, revise) =>
    editChecklist(sheet, ws.id, reference, items, manager, revise);
  if (ws.entry_agent_name || ws.shared_data.entry_agent_name) {
    await openInterview(ws.id, reference, sheet, show);
  } else show([{ title: '' }]);
}

function editChecklist(sheet, id, reference, items, manager, revise) {
  const { form, content, back, confirm, error, lock } = sheet;
  const heading = form.querySelector('h2');
  heading.textContent = manager ? `${manager}’s proposed checklist` : 'Write your checklist';
  error.textContent = '';
  content.innerHTML = `<p>Edit or uncheck any item. Only checked items become tickets. Nothing runs.</p>
    <div data-items></div><button type="button" class="journey-switch" data-add>Add item</button>
    ${
      revise
        ? `<details><summary>Refine with ${text(manager)}</summary>
      <label>What should change?<input class="form-control" maxlength="600" autocomplete="off" data-feedback></label>
      <p class="journey-disclosure">Send checked titles, feedback and interview answers to the same model.</p>
      <button type="button" class="modern-btn modern-btn-secondary" data-revise>Revise draft</button></details>`
        : ''
    }`;
  const rows = [];
  const add = content.querySelector('[data-add]');
  const feedback = content.querySelector('[data-feedback]');
  const reviseButton = content.querySelector('[data-revise]');
  function append(item, i) {
    const row = document.createElement('div');
    row.innerHTML = `<div class="journey-item"><input type="checkbox" checked aria-label="Include item ${i + 1}"><textarea class="form-control" rows="1" maxlength="300" aria-label="Ticket ${i + 1}">${text(item.title)}</textarea></div>
      ${item.specialist ? `<small>Optional ${text(item.specialist)} help after saving</small>` : ''}`;
    rows.push(row);
    content.querySelector('[data-items]').append(row);
    add.hidden = rows.length >= 6;
  }
  items.forEach(append);
  add.onclick = () => {
    const item = { title: '' };
    append(item, items.length);
    items.push(item);
    rows.at(-1).querySelector('textarea').focus();
    paint();
  };
  function selection() {
    return rows.flatMap((row, index) => {
      const toggle = row.querySelector('input');
      const title = row.querySelector('textarea');
      title.disabled = !toggle.checked;
      // Show every word being approved, including on a narrow screen.
      title.style.height = 'auto';
      title.style.height = `${title.scrollHeight + 2}px`;
      const item = checklistItem(
        reference.operation,
        index,
        items[index],
        title.value.replace(/[\r\n]+/g, ' '),
        manager
      );
      const hint = row.querySelector('small');
      if (hint) hint.hidden = !toggle.checked || !item.specialist;
      return toggle.checked ? [item] : [];
    });
  }
  let pending;
  function paint() {
    if (pending) return;
    const chosen = selection();
    confirm.textContent = `Create ${chosen.length} ticket${chosen.length === 1 ? '' : 's'}`;
    confirm.disabled = !chosen.length || chosen.some(item => !item.title);
    if (reviseButton) reviseButton.disabled = confirm.disabled || !feedback.value.trim();
  }
  if (reviseButton) {
    reviseButton.onclick = () =>
      revise(
        selection().map(item => item.title),
        feedback.value.trim()
      );
    feedback.onkeydown = event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        reviseButton.click();
      }
    };
  }
  form.oninput = paint;
  paint();
  heading.focus();
  form.onsubmit = async event => {
    event.preventDefault();
    if (confirm.disabled || back.disabled || content.inert) return;
    pending ??= selection();
    lock(true);
    error.textContent = 'Saving your tickets…';
    try {
      await saveChecklist(id, reference, pending);
      if (pending.every(item => item.saved)) {
        window.location.reload();
        return;
      }
    } catch {
      /* Keep the exact confirmed set for a manual retry. */
    }
    const conflict = pending.some(item => item.conflict);
    const retryable = pending.some(item => !item.saved && !item.conflict);
    error.textContent = `${pending.filter(item => item.saved).length} of ${pending.length} confirmed. ${conflict ? 'Another edit was saved. Check Tickets before adding anything else.' : 'Retry checks the same tickets.'}`;
    for (const row of rows)
      for (const input of row.querySelectorAll('input, textarea')) input.disabled = true;
    add.hidden = true;
    if (reviseButton) reviseButton.closest('details').hidden = true;
    back.textContent = 'Close';
    confirm.hidden = !retryable;
    confirm.textContent = 'Retry tickets';
    lock(false);
  };
}

export async function inviteSpecialist(id, reference, offer, draft, fetcher = fetch) {
  const name = draft.choice.name;
  const receipt = await confirmHire(
    base(id),
    'specialist',
    { ...reference, offer, ...draft },
    fetcher
  );
  if (receipt?.workspace_id === id && receipt.ticket === offer.ticket && receipt.assignee === name)
    return;
  const observed = await fetcher(`${base(id)}/tickets/${encodeURIComponent(offer.ticket)}`, {
    cache: 'no-store'
  });
  const t = observed.ok && (await observed.json());
  if (
    t?.id !== offer.ticket ||
    t.owning_workspace_id !== id ||
    t.assignee !== name ||
    !t.awaiting_execution_intent
  )
    throw Error('The ticket, team or model may have changed. Reopen Overview before trying again.');
}

function offerSpecialist(host, ws, reference, offer) {
  const key = `ori.welcome.declined:${ws.id}:${offer.ticket}`;
  let hidden = false;
  try {
    hidden = localStorage.getItem(key) === 'yes';
  } catch {
    /* Use the current view only. */
  }
  function render() {
    host.innerHTML = hidden
      ? '<button class="journey-switch" data-invite>Invite a specialist</button>'
      : `<p><strong>${text(offer.name)} · ${text(offer.role)}</strong><br>${text(offer.name)} can ${text(offer.help)} for “${text(offer.title)}”. Hiring adds a teammate here and assigns this ticket. It doesn’t start work or publish anything.</p><button class="modern-btn modern-btn-secondary" data-invite>Meet ${text(offer.name)}</button> <button class="journey-switch" data-decline>Not now</button>`;
    const decline = host.querySelector('[data-decline]');
    if (decline)
      decline.onclick = () => {
        hidden = true;
        try {
          localStorage.setItem(key, 'yes');
        } catch {
          /* No permission to persist. */
        }
        render();
        host.querySelector('button').focus();
      };
    host.querySelector('[data-invite]').onclick = () =>
      reviewManager({
        name: ws.name,
        specialist: {
          name: offer.name,
          role: offer.role,
          pitch: `I can ${offer.help}. Hiring adds me to this workspace and assigns “${offer.title}” to me for later.`
        },
        onConfirm: async draft => {
          await inviteSpecialist(ws.id, reference, offer, draft);
          window.location.reload();
        }
      });
  }
  render();
}

export function bindFirstTickets(c, root) {
  const ws = c.page?.workspace;
  const reference = welcomeReference(ws);
  if (!reference) return;
  const start = root.querySelector('[data-first-checklist]');
  if (!start) return;
  start.onclick = () => reviewChecklist(ws, reference);
  const host = root.querySelector('[data-first-offer]');
  // Overview is rebuilt often. Share the read across paints of the same list,
  // and never let a late answer populate a different workspace.
  if (c.firstTickets?.id !== ws.id || c.firstTickets.tasks !== c.page.tasks) {
    c.firstTickets = { id: ws.id, tasks: c.page.tasks, read: receipts(ws.id, reference.operation) };
  }
  c.firstTickets.read
    .then(data => {
      if (!host.isConnected) return;
      bindFocus(root, ws, reference, data);
      const count = Object.keys(data.saved).length;
      if (count) {
        start.textContent = 'Review checklist';
        root.querySelector('[data-planning-intro]')?.remove();
      }
      if (data.offer) offerSpecialist(host, ws, reference, data.offer);
      else if (count)
        host.textContent = `${count} checklist ticket${count === 1 ? '' : 's'} saved. Open Tickets to review.`;
    })
    .catch(() => {
      c.firstTickets = null;
    });
}
