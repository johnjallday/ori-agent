import { categoryStateLine, formatDate } from './resource-catalog.js';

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
    action: plan.resume
      ? plan.studio
        ? 'Finish hire and assign'
        : 'Finish hire'
      : plan.previous
        ? plan.hired
          ? `Switch to ${plan.name}`
          : `Hire ${plan.name} and switch`
        : plan.studio
          ? plan.assigned
            ? 'Ask about the catalog'
            : plan.hired
              ? `Use ${plan.name}`
              : `Hire ${plan.name} for this Base`
          : plan.hired
            ? 'Ask about setup'
            : `Hire ${plan.name}`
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

export function catalogSummary(catalog) {
  const count = catalog.results.length;
  return [
    count
      ? `Showing ${count} of ${catalog.total} ${catalog.total === 1 ? 'match' : 'matches'} in approved sources.`
      : 'No matches in the approved catalog.',
    'Saved observations may be out of date. A listing does not verify contents or availability.',
    ...catalog.coverage.map(item => `${item.label}: ${categoryStateLine(item)}`)
  ].join('\n');
}

function showCatalog(status, catalog) {
  status.textContent = catalogSummary(catalog);
  const list = node('ul');
  for (const item of catalog.results) {
    const row = node('li');
    const link = node('a', item.name);
    link.href = item.studio_url;
    row.append(
      link,
      document.createTextNode(
        ` · ${item.kind_label} · ${item.source_label} · ${item.state === 'present' ? 'seen' : 'no longer found, last seen'} ${formatDate(item.observed_at)}`
      )
    );
    list.append(row);
  }
  if (list.childElementCount) status.append(list);
}

export async function sharedAssistantRequest(homeId, action, studio = false) {
  const endpoint = studio ? 'resource-catalog/assistant' : 'assistant-program/shared-assistant';
  const res = await fetch(`/api/workspaces/${encodeURIComponent(homeId)}/${endpoint}`, {
    method: action ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: action ? JSON.stringify(action) : undefined
  });
  const result = await res.json();
  if (!res.ok)
    throw new Error(result.message || result.error || 'Reload to review the current team.');
  return result.data ?? result;
}

export async function mountSharedAssistant(homeId, root, studio = false) {
  if (!root || !homeId) return;
  const request = action => sharedAssistantRequest(homeId, action, studio);
  const render = (plan, draft = '') => {
    const view = adviceReview(plan);
    root.hidden = !view && !plan.notice;
    root.replaceChildren();
    if (root.hidden) return;
    root.append(
      node(
        'span',
        studio ? 'Studio / Catalog questions' : 'Base / Setup advice',
        'assistant-program-role-id'
      )
    );
    if (!view) {
      if (plan.previous) root.append(node('h3', plan.previous));
      root.append(node('p', plan.notice));
      return;
    }
    root.append(
      node('h3', view.title),
      node('p', view.model),
      node(
        'p',
        studio
          ? 'Only approved catalog entries. No sources are inspected or approved here.'
          : 'Advice only. No settings, files or private drafts are read or changed.'
      )
    );
    if (plan.resume)
      root.append(
        node(
          'p',
          'Setup was interrupted. Finish adding the declared skills to the existing assistant.'
        )
      );
    if (plan.previous)
      root.append(node('p', `Currently answering in ${plan.studio}: ${plan.previous}.`));
    if (plan.destinations?.length) {
      const nav = node('nav', '', 'shared-assistant-actions');
      nav.setAttribute('aria-label', 'Ask in another workspace');
      for (const place of plan.destinations) {
        const link = node('a', place.name);
        link.href = place.url;
        nav.append(link);
      }
      root.append(nav);
    }
    const status = node('div');
    status.setAttribute('role', 'status');
    const controls = node('div', '', 'shared-assistant-actions');
    root.append(controls, status);
    if (studio ? !plan.assigned : !plan.hired) {
      const review = () => {
        const confirm = button(
          view.action,
          async () => {
            confirm.disabled = cancel.disabled = true;
            try {
              render(await request({ action: studio ? 'assign' : 'hire', review: plan.review }));
            } catch (error) {
              status.textContent = error.message;
              controls.replaceChildren(
                button('Review again', () => mountSharedAssistant(homeId, root, studio))
              );
            }
          },
          true
        );
        const cancel = button('Not now', () => {
          controls.replaceChildren(open);
          open.focus();
        });
        const change = plan.previous
          ? `In ${plan.studio}, replace ${plan.previous} with ${plan.name} for catalog questions only. ${plan.previous} stays saved with its settings and past chats. No messages are transferred. Songs, catalog notes and source permissions stay as they are. `
          : studio
            ? `${plan.hired ? 'Reuse this Base’s assistant' : 'Hire once for this Base'} in ${plan.studio}. `
            : '';
        controls.replaceChildren(node('p', change + view.scope), confirm, cancel);
        cancel.focus();
      };
      const open = button(
        plan.previous ? 'Review switch' : studio ? 'Review catalog assistant' : 'Review hire',
        review
      );
      controls.append(open);
      return;
    }
    const form = node('form');
    const question = node('textarea', '', 'form-control');
    question.setAttribute('aria-label', studio ? 'Catalog question' : 'Setup question');
    question.placeholder = studio
      ? 'Which templates are listed?'
      : 'What buffer size should I try for recording vocals?';
    question.value = draft;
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
        status.textContent = 'Enter a question first.';
        question.focus();
        return;
      }
      ask.disabled = question.disabled = true;
      status.textContent = 'Asking…';
      try {
        const reply = await request({
          action: 'ask',
          review: plan.review,
          question: question.value.trim()
        });
        if (reply.catalog) showCatalog(status, reply.catalog);
        else status.textContent = reply.answer;
        question.value = '';
      } catch (error) {
        status.textContent = error.message;
        const refresh = button('Review again', async () => {
          refresh.disabled = true;
          try {
            // Refresh the choice, never replay a question to a changed model.
            render(await request(), question.value);
          } catch {
            refresh.disabled = false;
            status.textContent = 'Review unavailable. Reload before asking again.';
          }
        });
        status.append(refresh);
      } finally {
        ask.disabled = question.disabled = false;
        question.focus();
      }
    });
  };
  try {
    render(await request());
  } catch {
    if (studio) root.hidden = true;
    else
      render({ notice: 'Setup advice is unavailable. You can still set up this Base yourself.' });
  }
}
