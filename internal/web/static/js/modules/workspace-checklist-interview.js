import { chromeText as text } from './workspace-command-chrome.js';

// Preview resolves the workspace manager's model without sending it anything.
// Each subsequent turn is a separate click. Answers never enter browser storage.
export async function planningTurn(id, reference, turn, signal, fetcher = fetch) {
  const response = await fetcher(`/api/workspaces/${encodeURIComponent(id)}/welcome/plan`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...reference, request_id: crypto.randomUUID(), ...turn }),
    signal
  });
  const data = await response.json();
  if (!response.ok) throw Error(data?.message || data?.error || 'Check the manager and try again.');
  return data;
}

export function openInterview(id, reference, sheet, onDraft) {
  const { dialog, content, confirm, error, form } = sheet;
  const heading = form.querySelector('h2');
  const controller = new AbortController();
  dialog.addEventListener('close', () => controller.abort(), { once: true });
  let preview;
  const manual = () => onDraft([{ title: '' }]);
  const manualButton =
    '<button type="button" class="journey-switch" data-manual>Write my own checklist</button>';
  const skipButton =
    '<button type="button" class="journey-switch" data-skip>Draft a plan now</button>';

  function render(title, html, label, submit) {
    heading.textContent = title;
    content.innerHTML = html;
    error.textContent = '';
    confirm.textContent = label;
    confirm.disabled = false;
    confirm.hidden = false;
    form.oninput = null;
    form.onsubmit = event => {
      event.preventDefault();
      if (!confirm.disabled) submit();
    };
    content.querySelector('[data-manual]').onclick = manual;
    heading.focus();
  }

  function intro() {
    const { manager, provider, model, name, goal, focus } = preview;
    render(
      `Plan with ${manager}`,
      `<p class="journey-brief">${text(name)}${goal ? `<br>${text(goal)}` : ''}${focus?.length ? `<br>Focus · ${text(focus.join(', '))}` : ''}</p>
      <p>I can ask a few questions, one at a time, or draft a checklist now. You decide what becomes a ticket.</p>
      <p class="journey-disclosure">Starting or drafting sends this workspace name, goal${focus?.length ? ', focus' : ''} and your interview replies to ${text(provider)} · ${text(model)}. No files or notes are read. Closing discards the draft.</p>
      ${preview.codex_cli ? '<p class="journey-disclosure">Each turn uses your Codex sign-in without tools. Codex controls the connection and may retry. Ori can’t verify the final endpoint or limit generated tokens. Timeout: 45 seconds. Replies up to 16 KiB.</p>' : ''}
      <div class="journey-alternatives"><span>Skip interview · ${skipButton}</span>${manualButton}</div>`,
      'Start interview',
      () => send('interview', [])
    );
    content.querySelector('[data-skip]').onclick = () => send('draft', []);
  }

  function ask({ question, options }, answers) {
    const n = answers.length + 1;
    const reply = () => [...answers, { question, answer: input.value.trim() }];
    render(
      `${preview.manager} asks`,
      `<small>Question ${n} of up to 4</small><p class="journey-question">${text(question)}</p>
       <div class="journey-replies">${options.map(option => `<button type="button" class="modern-btn modern-btn-secondary">${text(option)}</button>`).join('')}</div>
       <label>Your answer<input class="form-control" maxlength="600" autocomplete="off" placeholder="Choose above or type your own"></label>
       <div class="journey-alternatives">${skipButton}${manualButton}</div>`,
      n === 4 ? 'Draft checklist' : 'Continue',
      () => send('interview', reply())
    );
    const input = content.querySelector('input');
    form.oninput = () => {
      confirm.disabled = !input.value.trim();
    };
    confirm.disabled = true;
    for (const button of content.querySelectorAll('.journey-replies button')) {
      button.onclick = () => {
        input.value = button.textContent;
        confirm.disabled = false;
        input.focus();
      };
    }
    content.querySelector('[data-skip]').onclick = () =>
      send('draft', input.value.trim() ? reply() : answers);
  }

  async function send(action, answers, changes = {}) {
    if (content.inert) return;
    const label = confirm.textContent;
    const disabled = confirm.disabled;
    content.inert = confirm.disabled = true;
    confirm.textContent = action === 'preview' ? 'Checking…' : 'Thinking…';
    error.textContent = '';
    try {
      const turn = { action, review: preview?.review, answers, ...changes };
      if (preview?.codex_cli) turn.codex_cli = true;
      const result = await planningTurn(id, reference, turn, controller.signal);
      if (!dialog.open) return;
      content.inert = false;
      if (action === 'preview') {
        preview = result;
        intro();
      } else if (result.question) {
        ask(result, answers);
      } else {
        onDraft(result.items, preview.manager, (draft, feedback) =>
          send('draft', answers, { draft, feedback })
        );
      }
    } catch (err) {
      if (!dialog.open) return;
      content.inert = false;
      confirm.disabled = disabled;
      confirm.textContent = label;
      if (action === 'preview') {
        render('Plan your first steps', manualButton, 'Try again', () => send('preview', []));
      }
      error.textContent = err.message || 'No reply. Your checklist has not been saved.';
    }
  }

  return send('preview', []);
}
