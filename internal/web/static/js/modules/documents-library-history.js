// A decision is evidence about this view, not about the user's habits. Only
// the current Memory entry can explain an organizing preference.
const minus = (names, others) => names.filter(name => !others.includes(name));

export function correctionDraft(data, previous) {
  const group = data.group;
  if (!previous || !group?.folders || !data.history?.length || previous.group?.at === group.at)
    return '';
  if (previous.suggestion?.id !== data.suggestion?.id) return '';
  const latest = data.history.at(-1);
  if (latest.undone || !['edit_collection', 'save_collection'].includes(latest.action)) return '';
  const before = previous.group || data.suggestion;
  if (!before?.folders) return '';
  const removed = minus(before.folders, group.folders);
  const added = minus(group.folders, before.folders);
  const lines = [];
  if (removed.length) lines.push(`leave ${removed.join(', ')} separate`);
  if (added.length) lines.push(`include ${added.join(', ')}`);
  if (lines.length) return `For “${group.name}”, ${lines.join(' and ')}.`;
  if (before.name !== group.name)
    return `I call this group “${group.name}” rather than “${before.name}”.`;
  return '';
}

const labels = {
  keep: 'Kept in First look',
  dismiss: 'Skipped',
  separate: 'Left separate',
  save_collection: 'Saved',
  convert_group: 'Saved from First look',
  edit_collection: 'Edited',
  remove_collection: 'Removed'
};
function historyOf({ node }, data) {
  const history = node('details', '');
  history.append(node('summary', 'Collection history'));
  const suggestion = data.suggestion;
  if (suggestion)
    history.append(
      node(
        'p',
        `${suggestion.manual ? 'You chose' : 'Suggested'} “${suggestion.name}”: ${suggestion.folders.join(' · ')}`
      ),
      node('small', suggestion.reason)
    );
  for (const item of data.history) {
    const title = item.name ? ` “${item.name}”: ${item.folders.join(' · ')}` : '';
    const exceptions = item.folders && suggestion ? minus(suggestion.folders, item.folders) : [];
    history.append(node('p', `${labels[item.action]}${title}${item.undone ? ' · Undone' : ''}`));
    if (exceptions.length)
      history.append(node('small', `Left separate: ${exceptions.join(' · ')}`));
    history.append(node('small', new Date(item.at).toLocaleString()));
  }
  return history;
}

export function collectionContext(ui, data, previous) {
  const { body, node, button, id } = ui;
  const slot = node('div', '');
  slot.className = 'collection-context';
  if (data.history?.length) {
    const history = historyOf(ui, data);
    history.className = 'collection-history';
    body.append(slot, history);
  } else body.append(slot);
  if (!data.members?.length || (data.group && !data.group.folders)) return;
  const endpoint = `/api/workspaces/${encodeURIComponent(id)}/documents-preference`;
  const draft = correctionDraft(data, previous);
  const status = node('p', '');
  status.setAttribute('role', 'status');
  const fail = () =>
    slot.replaceChildren(
      node(
        'p',
        'Could not verify workspace Memory. Reopen the collection to check the current preference.'
      )
    );
  async function read() {
    const result = await fetch(endpoint, { cache: 'no-store' });
    if (!result.ok) throw Error();
    const p = await result.json();
    if (p.report_revision !== data.revision) throw Error();
    return p;
  }
  async function write(p, text) {
    slot.replaceChildren(status);
    status.textContent = 'Checking workspace Memory…';
    try {
      const result = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: p.revision, action: text ? 'save' : 'forget', text })
      });
      if (!result.ok) throw Error();
      const current = await read();
      if (current.text !== (text || undefined)) throw Error();
      show(current);
      status.textContent = text
        ? 'Saved in workspace Memory. No files changed.'
        : 'Preference forgotten.';
      slot.append(status);
    } catch {
      fail();
    }
  }
  function review(p, wording) {
    const input = node('textarea', '');
    input.className = 'form-control';
    input.setAttribute('aria-label', 'Preference wording');
    input.value = wording;
    const save = button(
      'Save preference',
      () => {
        const text = input.value.trim();
        if (!text || new TextEncoder().encode(text).length > 320 || /[\r\n]/.test(text)) {
          status.textContent = 'Use one short line (up to 320 bytes).';
          return;
        }
        write(p, text);
      },
      true
    );
    slot.replaceChildren(
      node(
        'p',
        p.text
          ? `Replace this preference in workspace Memory? “${p.text}”`
          : 'Review the wording for workspace Memory. This won’t move files or change permissions.'
      ),
      input,
      save,
      button('Cancel', () => show(p)),
      status
    );
    input.focus();
  }
  function show(p, offer = false) {
    slot.replaceChildren();
    if (offer) {
      slot.append(
        node('p', 'Use this change for future suggestions? Nothing has been added to Memory.'),
        button('Remember preference', () => review(p, draft)),
        button('Just this collection', () => {
          show(p);
          status.textContent = 'Only this collection changed. Memory is unchanged.';
          slot.append(status);
        })
      );
    } else if (p.text) {
      slot.append(node('p', `Your organizing preference: ${p.text}`));
      if (!data.group) {
        const mentioned = data.members.filter(name =>
          p.text.toLowerCase().includes(name.toLowerCase())
        );
        slot.append(
          node(
            'small',
            mentioned.length
              ? `Also in this suggestion: ${mentioned.join(' · ')}. Check whether to leave these separate before saving.`
              : 'Compare these suggested links with your preference. Uncheck exceptions before saving.'
          )
        );
        body.querySelector('.folder-collection-editor')?.before(slot);
      }
      slot.append(
        button('Correct preference', () => review(p, p.text)),
        button('Forget preference', () => {
          if (window.confirm('Remove this preference from workspace Memory?')) write(p, '');
        })
      );
    }
  }
  read()
    .then(p => show(p, Boolean(draft)))
    .catch(() => {
      if (draft) fail();
    });
}
