// The server owns identity and permissions. A review is only valid for the
// Base, team, choice and profile the owner saw. Nothing is sent on dismissal.
export function adviceReview(plan) {
  if (!plan?.review || plan.notice) return null;
  return {
    title: plan.name,
    model: `${plan.provider} · ${plan.model}`,
    scope: plan.sharing
      ? 'Song sharing stays on. No songs are opened or changed here.'
      : 'Song sharing stays off. You can turn it on separately.',
    action: plan.hired ? 'Ask about setup' : `Hire ${plan.name}`
  };
}

function node(tag, text = '', className = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function button(text, click, primary = false) {
  const el = node('button', text, `modern-btn modern-btn-${primary ? 'primary' : 'secondary'}`);
  el.type = 'button';
  el.addEventListener('click', click);
  return el;
}

export async function sharedAssistantRequest(homeId, action) {
  const res = await fetch(
    `/api/workspaces/${encodeURIComponent(homeId)}/assistant-program/shared-assistant`,
    {
      method: action ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: action ? JSON.stringify(action) : undefined
    }
  );
  const result = await res.json();
  if (!res.ok)
    throw new Error(result.message || result.error || 'Reload to review the current team.');
  return result.data ?? result;
}

export async function mountSharedAssistant(homeId, root) {
  if (!root || !homeId) return;
  const render = plan => {
    const view = adviceReview(plan);
    root.hidden = !view && !plan.notice;
    root.replaceChildren();
    if (root.hidden) return;
    root.append(node('span', 'Base / Setup advice', 'assistant-program-role-id'));
    if (!view) {
      root.append(node('p', plan.notice));
      return;
    }
    root.append(
      node('h3', view.title),
      node('p', view.model),
      node('p', 'Advice only. No settings, files or private drafts are read or changed.')
    );
    const status = node('p');
    status.setAttribute('role', 'status');
    const controls = node('div', '', 'shared-assistant-actions');
    root.append(controls, status);
    if (!plan.hired) {
      const review = () => {
        const confirm = button(
          view.action,
          async () => {
            confirm.disabled = cancel.disabled = true;
            try {
              render(await sharedAssistantRequest(homeId, { action: 'hire', review: plan.review }));
            } catch (error) {
              status.textContent = error.message;
              controls.replaceChildren(
                button('Review again', () => mountSharedAssistant(homeId, root))
              );
            }
          },
          true
        );
        const cancel = button('Not now', () => {
          controls.replaceChildren(open);
          open.focus();
        });
        controls.replaceChildren(node('p', view.scope), confirm, cancel);
        cancel.focus();
      };
      const open = button('Review hire', review);
      controls.append(open);
      return;
    }
    const form = node('form');
    const question = node('textarea', '', 'form-control');
    question.setAttribute('aria-label', 'Setup question');
    question.placeholder = 'What buffer size should I try for recording vocals?';
    question.maxLength = 4000;
    question.required = true;
    form.noValidate = true;
    const ask = node('button', view.action, 'modern-btn modern-btn-primary');
    ask.type = 'submit';
    form.append(question, ask);
    controls.append(form);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (ask.disabled) return;
      if (!question.value.trim()) {
        status.textContent = 'Enter a setup question first.';
        question.focus();
        return;
      }
      ask.disabled = question.disabled = true;
      status.textContent = 'Asking…';
      try {
        const reply = await sharedAssistantRequest(homeId, {
          action: 'ask',
          review: plan.review,
          question: question.value.trim()
        });
        status.textContent = reply.answer;
        question.value = '';
      } catch (error) {
        status.textContent = error.message;
      } finally {
        ask.disabled = question.disabled = false;
        question.focus();
      }
    });
  };
  try {
    render(await sharedAssistantRequest(homeId));
  } catch {
    render({ notice: 'Setup advice is unavailable. You can still set up this Base yourself.' });
  }
}
