import { request, scopeNames } from './search-desk.js';
import { fileFilters } from './file-filters.js';

// This is a local owner's review, never a tool in an agent's ambient toolset.
// Closing, changing a filter, or declining retires the single-use proposal.
export function reviewFileQuestion(target, question) {
  const dialog = document.createElement('dialog');
  dialog.className = 'search-palette-dialog file-agent-review';
  dialog.setAttribute('aria-labelledby', 'fileReviewTitle');
  dialog.innerHTML = `<header class="find-header"><h2 id="fileReviewTitle">Find files</h2><button type="button" data-close>Close</button></header>
    <form autocomplete="off">
      <p data-who>Checking which folders are available…</p>
      <label>One folder for this request<select name="folder" required><option value="">Choose a folder…</option></select></label>
      <label>Filename words<input name="term" required maxlength="128" spellcheck="false"></label>
      <label><input type="checkbox" name="history"> Look in confirmed Filing history instead</label>
      <div data-filters></div>
      <p class="file-review-note">Names and dates only. No file contents, desktop actions or Documents access. Nothing goes to a provider until you choose Share once.</p>
      <button type="submit" class="modern-btn modern-btn-secondary" disabled>Review matches locally</button>
    </form>
    <section aria-label="Sharing review"><p role="status"></p><ol></ol>
      <div data-decisions hidden><button class="modern-btn modern-btn-primary" data-share>Share once</button><button class="modern-btn modern-btn-secondary" data-decline>Keep local</button></div>
    </section>`;
  const $ = selector => dialog.querySelector(selector);
  const form = $('form'),
    folder = form.elements.folder,
    history = form.elements.history,
    term = form.elements.term;
  const status = $('[role=status]'),
    list = $('ol'),
    actions = $('[data-decisions]');
  const filters = fileFilters(question);
  $('[data-filters]').append(filters.el);
  term.value = question.term;
  history.checked = !!question.history;
  filters.el.hidden = history.checked;
  let token = '',
    epoch = 0,
    recipient = '';
  function discard() {
    epoch++;
    if (token) void request('agent-decline', { token }).catch(() => {});
    token = '';
    actions.hidden = true;
  }
  function changed() {
    discard();
    list.replaceChildren();
    status.textContent = '';
    filters.el.hidden = history.checked;
  }
  form.addEventListener('input', changed);
  $('[data-close]').onclick = () => dialog.close();
  const channel =
    typeof BroadcastChannel === 'function' ? new BroadcastChannel('ori-file-search-v1') : null;
  channel?.addEventListener('message', () => dialog.close());
  dialog.addEventListener(
    'close',
    () => {
      discard();
      channel?.close();
      dialog.remove();
    },
    { once: true }
  );
  $('[data-decline]').onclick = () => {
    discard();
    status.textContent = 'Kept on this device. No metadata shared.';
    term.focus();
  };
  $('[data-share]').onclick = async () => {
    if (!token) return;
    const current = epoch,
      approved = token;
    token = '';
    actions.hidden = true;
    status.textContent = `Asking ${recipient} about these matches…`;
    try {
      const choice = await request('agent-share', { token: approved });
      if (epoch !== current) return;
      const row = list.children[choice - 1];
      row.setAttribute('aria-current', 'true');
      status.textContent = `${recipient} suggests match ${choice}. ${history.checked ? 'This is a Filing record, not proof of a current location.' : 'See the location and its verification status below.'} Access has ended.`;
      row.scrollIntoView({ block: 'nearest' });
    } catch {
      if (epoch === current)
        status.textContent =
          'The request expired, changed or could not be answered. Review again to retry.';
    }
  };
  form.onsubmit = async event => {
    event.preventDefault();
    changed();
    const current = epoch;
    status.textContent = 'Checking this folder…';
    try {
      const preview = await request('agent-review', {
        target,
        source: folder.value,
        term: term.value.trim(),
        history: history.checked,
        ...(history.checked ? {} : filters.read())
      });
      if (current !== epoch) {
        if (preview.token) void request('agent-decline', { token: preview.token }).catch(() => {});
        return;
      }
      const coverage = preview.partial ? ' Coverage is incomplete.' : '';
      if (!preview.items.length) {
        status.textContent = `No matching ${history.checked ? 'Filing records' : 'filenames'}. Try different words or dates.${coverage}`;
        return;
      }
      for (const [i, item] of preview.items.entries()) {
        const row = document.createElement('li');
        const title = document.createElement('strong');
        title.textContent = item.name;
        const fields = document.createElement('p');
        fields.textContent = Object.entries(item)
          .filter(([key]) => key !== 'name')
          .map(([key, value]) => `${key.replace('_', ' ')}: ${value}`)
          .join(' · ');
        const local = document.createElement('small');
        local.textContent = `Only on this device: ${preview.local[i]}`;
        row.append(title, fields, local);
        list.append(row);
      }
      token = preview.token || '';
      const intro = token
        ? `Share these names and fields with ${preview.provider} (${preview.model}) for one reply?`
        : 'Local results only. No supported model is configured for this agent.';
      status.textContent =
        intro +
        coverage +
        (preview.more ? ' Showing three matches. Narrow the filters to be more specific.' : '');
      actions.hidden = !token;
      (token ? actions : status).scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (current === epoch) status.textContent = error.message;
    }
  };
  document.body.append(dialog);
  dialog.showModal();
  void request('agent-folders', target)
    .then(answer => {
      recipient = answer.name;
      const names = scopeNames(answer.sources);
      for (const source of answer.sources)
        folder.add(
          new Option(
            [
              names.get(source.id),
              source.workspace?.name,
              source.state === 'offline' ? 'Offline' : ''
            ]
              .filter(Boolean)
              .join(' · '),
            source.id
          )
        );
      $('[data-who]').textContent = answer.sources.length
        ? `For ${recipient} · Choose a folder and check the filename and dates.`
        : 'No approved folder in this scope. Manage searchable folders in Files.';
      $('[type=submit]').disabled = !answer.sources.length;
      if (dialog.open) folder.focus();
    })
    .catch(() => {
      $('[data-who]').textContent =
        'This recipient is unavailable. Nothing shared. You can still search in Files.';
    });
}
