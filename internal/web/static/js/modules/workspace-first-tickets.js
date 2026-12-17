import { chromeText as text } from './workspace-command-chrome.js';
import { welcomeSheet, reviewManager, welcomeReference } from './workspace-welcome.js';

// Local suggestions only. Do not read the folder, prompt a model, or persist a
// plan just because Overview opened. Slot keys outlive edits and lost replies.
export function checklist(name, goal, operation) {
  const purpose = `${name} ${goal || ''}`;
  let items;
  if (/\b(album|music|ep|recording|single)\b/i.test(purpose)) {
    items = [
      'Finalize the track list and masters',
      'Check artwork and credits',
      'Plan promotion for release week',
      'Choose a release date and distribution channels'
    ];
  } else if (/\b(book|novel|writing|essay)\b/i.test(purpose)) {
    items = [
      'Outline the opening and key sections',
      'Finish a first draft',
      'Review edits with a reader',
      'Plan promotion for launch'
    ];
  } else {
    const subject = (goal || name).replace(/\s+/g, ' ').slice(0, 180);
    items = [
      `Define success for “${subject}”`,
      `List what’s needed for “${subject}”`,
      'Choose a first milestone and review date'
    ];
  }
  return items.map((title, slot) => ({ title, key: `welcome:${operation}:${slot}` }));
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
export async function saveChecklist(id, operation, selected, fetcher = fetch) {
  for (const item of selected) {
    if (item.saved || item.conflict) continue;
    try {
      const response = await fetcher(`${base(id)}/tickets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: 'ready',
          title: item.title,
          idempotency_key: item.key,
          start: false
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
  const snapshot = await receipts(id, operation, fetcher);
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
  const { form, dialog, content, back, confirm, error, lock } =
    welcomeSheet('Your first checklist');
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
  const goal = ws.mission || ws.shared_data.workspace_bootstrap?.goal;
  const items = checklist(ws.name, goal, reference.operation).filter(item => !data.saved[item.key]);
  if (!items.length) {
    content.textContent = 'These tickets are already in your workspace.';
    confirm.hidden = true;
    return;
  }
  content.innerHTML =
    `<p>${text(goal || ws.name)}</p><p>Edit or uncheck any item. Only checked items become tickets. No work starts.</p>` +
    items
      .map(
        (item, i) =>
          `<div class="journey-item"><input type="checkbox" checked aria-label="Include item ${i + 1}"><input class="form-control" type="text" maxlength="300" aria-label="Ticket ${i + 1}" value="${text(item.title)}"></div>`
      )
      .join('');
  const rows = Array.from(content.querySelectorAll('.journey-item'));
  function selection() {
    return rows.flatMap((row, index) => {
      const [toggle, title] = row.querySelectorAll('input');
      title.disabled = !toggle.checked;
      return toggle.checked ? [{ ...items[index], title: title.value.trim() }] : [];
    });
  }
  let pending;
  function paint() {
    if (pending) return;
    const chosen = selection();
    confirm.textContent = `Create ${chosen.length} ticket${chosen.length === 1 ? '' : 's'}`;
    confirm.disabled = !chosen.length || chosen.some(item => !item.title);
  }
  form.oninput = paint;
  paint();
  form.onsubmit = async event => {
    event.preventDefault();
    if (confirm.disabled || back.disabled) return;
    pending ??= selection();
    lock(true);
    error.textContent = 'Saving your tickets…';
    try {
      await saveChecklist(ws.id, reference.operation, pending);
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
      for (const input of row.querySelectorAll('input')) input.disabled = true;
    back.textContent = 'Close';
    confirm.hidden = !retryable;
    confirm.textContent = 'Retry tickets';
    lock(false);
  };
}

export async function inviteSpecialist(id, reference, offer, draft, fetcher = fetch) {
  const name = draft.choice.name;
  try {
    const response = await fetcher(`${base(id)}/welcome/specialist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...reference, offer, ...draft })
    });
    const receipt = response.ok && (await response.json());
    if (
      receipt?.workspace_id === id &&
      receipt.ticket === offer.ticket &&
      receipt.assignee === name
    )
      return;
  } catch {
    /* Read the exact ticket; do not issue another hire. */
  }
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
      : `<p><strong>June · Promotion specialist</strong><br>June can draft outreach for “${text(offer.title)}”. Hiring adds her here and assigns this ticket. It doesn’t start work or publish anything.</p><button class="modern-btn modern-btn-secondary" data-invite>Meet June</button> <button class="journey-switch" data-decline>Not now</button>`;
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
          name: 'June',
          role: 'Promotion specialist',
          pitch: `I can draft outreach. Hiring adds me to this workspace and assigns “${offer.title}” to me for later.`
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
      const count = Object.keys(data.saved).length;
      if (count) start.textContent = 'Review checklist';
      if (data.offer) offerSpecialist(host, ws, reference, data.offer);
      else if (count)
        host.textContent = `${count} checklist ticket${count === 1 ? '' : 's'} saved. Open Tickets to review.`;
    })
    .catch(() => {
      c.firstTickets = null;
    });
}
