import { looksOffer } from './everyday-looks.js';
import { reportHQ, requestTeam } from './team-report.js';

// Keep the active dialog separate from command view repaints.
function openDialog(office, action, markup) {
  const dialog = document.createElement('dialog');
  office.dialog = dialog;
  dialog.className = 'office-dialog office-' + action;
  dialog.setAttribute('aria-labelledby', 'office-dialog-title');
  dialog.innerHTML = markup;
  dialog.addEventListener('close', () => {
    dialog.remove();
    office.dialog = null;
    if (!office.current()) return;
    const opener =
      office.host.querySelector(`[data-office-action="${action}"]`) ||
      office.host.querySelector('.office-spot[aria-pressed=true]');
    opener?.focus({ preventScroll: true });
  });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

// Quick setup owns the disclosures, checkbox choices, approval and progress.
async function reviewLooks(office) {
  const card = openDialog(
    office,
    'looks',
    `<h3 id="office-dialog-title" tabindex="-1">Review first look</h3>
    <p role="status">Checking your managers…</p>
    <div data-choices></div><div class="office-actions"></div>
    <button type="button" class="office-link">Close</button>`
  );
  const status = card.querySelector('p');
  const title = card.querySelector('h3');
  card.querySelector('button').onclick = () => card.close();
  card.addEventListener('close', () => void office.refresh());
  const view = looksOffer(
    {
      card,
      title,
      status,
      choices: card.querySelector('[data-choices]'),
      actions: card.querySelector('.office-actions'),
      access: document.createElement('div'),
      control(label, run, primary) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = primary ? 'office-primary' : 'office-secondary';
        button.textContent = label;
        button.onclick = run;
        return button;
      },
      present() {
        card.scrollTop = 0;
        title.focus({ preventScroll: true });
      },
      openReport() {
        card.close();
        if (office.current() && reportHQ() === office.hq)
          void window.PersonalAssistantPanel.openTeamReport(
            office.host.querySelector('.office-brief')
          );
      }
    },
    async (action, extra) => {
      if (!card.open || !office.current() || reportHQ() !== office.hq) throw Error('HQ changed');
      return requestTeam(office.hq, action, extra);
    }
  );
  try {
    const review = await view.review(() => card.close());
    if (!card.open || !office.current()) return;
    if (review.open) review.open();
    else status.textContent = review.notice;
  } catch {
    status.textContent = 'First looks are unavailable. Close this window and try again.';
  }
}

function addFollowUp(office) {
  const dialog = openDialog(
    office,
    'add-follow',
    `<form>
    <h3 id="office-dialog-title">Add follow-up</h3>
    <label>What needs following up?
      <input name="title" maxlength="200" required autofocus>
    </label>
    <label>Category
      <select name="category">
        <option value="i_owe">I owe someone</option>
        <option value="waiting_on">Waiting on someone</option>
        <option value="needs_decision">Needs a decision</option>
        <option value="recurring_check_in">Recurring check-in</option>
      </select>
    </label>
    <p>Follow-ups you add go to Email Ops if it’s set up, otherwise to Personal HQ.</p>
    <p role="status"></p>
    <div class="office-actions"><button type="button" class="office-secondary">Cancel</button>
    <button type="submit" class="office-primary">Add follow-up</button></div>
  </form>`
  );
  const form = dialog.querySelector('form');
  const status = dialog.querySelector('[role=status]');
  const cancel = form.querySelector('[type=button]');
  const save = form.querySelector('[type=submit]');
  cancel.onclick = () => dialog.close();
  dialog.addEventListener('cancel', event => {
    if (cancel.disabled) event.preventDefault();
  });
  form.onsubmit = async event => {
    event.preventDefault();
    const title = form.elements.namedItem('title').value.trim();
    const category = form.elements.namedItem('category').value;
    if (!title) {
      status.textContent = 'Enter a title.';
      return;
    }
    if (save.disabled || !office.current()) return;
    if (reportHQ() !== office.hq) {
      status.textContent = 'Reopen your active Personal HQ before adding a follow-up.';
      return;
    }
    for (const field of form.elements) field.disabled = true;
    status.textContent = 'Saving…';
    try {
      const response = await fetch('/api/personal-hq/followups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, category })
      });
      if (response.status === 400) {
        status.textContent = 'Check the title and category and try again.';
        for (const field of form.elements) field.disabled = false;
        return;
      }
      if (!response.ok) throw Error('Save not confirmed');
      const { followup } = await response.json();
      if (!followup?.id) throw Error('Save not confirmed');
      if (!office.current()) return;
      void window.WorkspaceFollowUps?.reload();
      if (followup.workspace_id === office.hq) {
        dialog.close();
        window.Toast?.success('Follow-up added.');
        return;
      }
      status.textContent = followup.workspace_id
        ? 'Follow-up added to Email Ops.'
        : 'Follow-up added. Check your assistant for details.';
    } catch {
      // A lost reply can still mean a saved entry. Never repeat the POST.
      status.textContent = 'Couldn’t confirm the save. Check your follow-ups before trying again.';
      if (office.current()) void window.WorkspaceFollowUps?.reload();
    } finally {
      cancel.disabled = false;
      if (save.disabled) {
        cancel.textContent = 'Close';
        save.hidden = true;
      }
    }
  };
}
export { reviewLooks, addFollowUp };
