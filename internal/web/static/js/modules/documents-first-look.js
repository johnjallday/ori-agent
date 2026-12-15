// The owner sees the saved listing, never a live directory browser. Keep the
// revision with the controls that showed it; a map repaint is not a refresh.
export function mountDocumentsFirstLook(host, draft, openLibrary) {
  const panel = host.querySelector('[data-documents-report]');
  const report = draft.first_look;
  panel.hidden = !report;
  if (!report) {
    panel.replaceChildren?.();
    return;
  }
  if (host.open && panel.dataset.lookTicket === draft.look_ticket && panel.childElementCount)
    return;
  panel.dataset.folderAgentCard = 'reported';
  panel.dataset.workspaceId = draft.workspace_id;
  panel.dataset.lookTicket = draft.look_ticket;
  const node = (tag, text, style = '') => {
    const el = host.ownerDocument.createElement(tag);
    el.className = style;
    el.textContent = text;
    return el;
  };
  function button(label, fn, primary = false) {
    const control = node(
      'button',
      label,
      `btn btn-sm ${primary ? 'btn-primary' : 'btn-outline-secondary'}`
    );
    control.type = 'button';
    control.onclick = fn;
    return control;
  }
  async function request(fields) {
    const response = await fetch(
      `/api/workspaces/${encodeURIComponent(draft.workspace_id)}/documents-first-look`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fields)
      }
    );
    if (!response.ok) throw Error();
    return response.json();
  }
  function draw(data, message = '') {
    const folders = data.folders || [],
      files = data.files || [];
    const pending = folders.filter(name => !Object.hasOwn(data.listed || {}, name));
    const title = node('h2', 'First look · Documents');
    title.tabIndex = -1;
    const status = node('p', message, 'form-text');
    status.setAttribute('role', 'status');
    async function choose(action, fields, receipt) {
      const revision = data.revision;
      panel.querySelectorAll('button, input').forEach(el => {
        el.disabled = true;
      });
      status.textContent =
        action === 'review_names' ? 'Reviewing the saved names…' : 'Checking your selection…';
      try {
        const next = await request({ revision, action, ...fields });
        host.ownerDocument.dispatchEvent(
          new CustomEvent('ori:documents-look-changed', {
            detail: { workspaceID: draft.workspace_id }
          })
        );
        // Closing the dialog while the model works must not leave the old
        // revision in the next opening. Never replace a newer editor.
        if (draft.first_look?.revision === revision) draft.first_look = next;
        if (!panel.contains(title)) return;
        draw(next, receipt);
        panel.querySelector('h2').focus();
      } catch {
        status.textContent =
          'I couldn’t confirm that choice. Reload to check the saved report and folder identities.';
        status.append(button('Reload report', () => location.reload()));
      }
    }
    panel.replaceChildren(
      title,
      node('p', data.observation, 'documents-observation'),
      node(
        'p',
        `${countOf(folders.length, 'folder')} · ${countOf(files.length, 'loose file')} · ${countOf(pending.length, 'folder')} not listed inside. The first look read no file contents.`,
        'form-text'
      ),
      status
    );
    if (data.partial)
      panel.append(node('p', 'Partial view. Some names were skipped or beyond the listing limit.'));
    if (data.basis) panel.append(node('p', data.basis, 'form-text'));
    if (data.can_ask) {
      const retry = node('details', '');
      retry.append(
        node('summary', 'Review saved names with the manager’s model'),
        node(
          'p',
          'With a model configured, send it only the saved top-level folder and file names. No new scan, file contents or changes to your files.'
        ),
        button('Review saved names', () => choose('review_names', {}, ''), true)
      );
      panel.append(retry);
    }
    renderGroup({ panel, node, button, choose, data, folders });
    if (data.question && draft.organizing_interview) {
      const ask = node('div', '', 'documents-question');
      ask.append(
        node('p', data.question),
        button(
          `Answer ${draft.manager.name}`,
          () => host.querySelector('[data-documents-organize]').click(),
          !data.members?.length
        )
      );
      panel.append(ask);
    }
    if (folders.length) {
      const suggested = (data.next || []).filter(name => pending.includes(name));
      const list = node('details', '');
      list.append(
        node(
          'summary',
          suggested.length
            ? `Choose folders to list next · ${suggested.length} suggested`
            : 'Choose folders to list next'
        ),
        node(
          'p',
          'Pick up to three. I’ll list one level of names and dates, not file contents. Nothing is indexed.',
          'form-text'
        )
      );
      const boxes = [];
      const submit = button('List selected folders', () =>
        choose(
          'list',
          { folders: boxes.filter(b => b.checked).map(b => b.value) },
          'Saved the selected listings.'
        )
      );
      submit.disabled = true;
      for (const name of [...suggested, ...folders.filter(f => !suggested.includes(f))]) {
        if (!pending.includes(name)) {
          const row = data.listed[name];
          list.append(
            node('strong', name),
            node('p', (row.names || []).map(n => n.name).join(' · ') || 'No visible names.')
          );
          if (row.partial) list.append(node('p', 'Partial listing · up to 40 names shown.'));
          continue;
        }
        const label = node('label', '');
        const box = node('input', '');
        box.type = 'checkbox';
        box.value = name;
        boxes.push(box);
        box.onchange = () => {
          const count = boxes.filter(b => b.checked).length;
          submit.disabled = !count;
          for (const b of boxes) b.disabled = !b.checked && count >= 3;
        };
        label.append(box, name);
        if (suggested.includes(name)) label.append(node('small', 'Suggested', 'form-text'));
        list.append(label);
      }
      if (pending.length) list.append(submit);
      panel.append(list);
    }
    renderShortcuts({
      panel,
      node,
      button,
      choose,
      data,
      request,
      openLibrary: draft.library_unavailable ? null : openLibrary
    });
  }
  draw(report);
}

function countOf(n, label) {
  return `${n} ${label}${n === 1 ? '' : 's'}`;
}

export function savedDocumentNames(data) {
  const rows = [...(data.files || [])];
  for (const [folder, listing] of Object.entries(data.listed || {})) {
    for (const row of listing.names || []) {
      if (!row.folder) rows.push({ ...row, name: `${folder}/${row.name}` });
    }
  }
  return rows;
}

export function weeklyEvidence(data, now = Date.now()) {
  const recent = savedDocumentNames(data)
    .filter(row => {
      const age = now - Date.parse(row.modified);
      return age >= 0 && age < 7 * 86400000;
    })
    .sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified));
  return {
    recent,
    unlisted: (data.folders?.length || 0) - Object.keys(data.listed || {}).length,
    partial: data.partial || Object.values(data.listed || {}).some(row => row.partial)
  };
}

export function renderRecent(body, node, weekly) {
  body.append(
    node('h4', 'Modified in the last seven days'),
    node(
      'p',
      `From saved names and modification dates only. ${countOf(weekly.unlisted, 'folder')} not listed inside. This is not a new scan or a scheduled review.`
    )
  );
  if (weekly.partial)
    body.append(node('p', 'Some names were skipped or beyond the listing limit.'));
  for (const file of weekly.recent.slice(0, 20))
    body.append(node('p', `${file.name} · ${new Date(file.modified).toLocaleDateString()}`));
  if (!weekly.recent.length) body.append(node('p', 'No recent dates in the available names.'));
  if (weekly.recent.length > 20)
    body.append(node('small', `Showing 20 of ${weekly.recent.length}.`));
}

function renderShortcuts({ panel, node, button, choose, data, request, openLibrary }) {
  const files = savedDocumentNames(data);
  const favorites = data.favorites || [];
  const find = node('details', '');
  find.append(
    node(
      'summary',
      `Find by name · ${files.length} saved · ${countOf(favorites.length, 'favorite')}`
    ),
    node(
      'p',
      `From the first look on ${new Date(data.observed_at).toLocaleDateString()} and folders you listed. These are saved names, not live files. Favorites appear first and never open a file.`,
      'form-text'
    )
  );
  const search = node('input', '', 'form-control my-2');
  search.type = 'search';
  search.placeholder = 'Filter saved names';
  search.setAttribute('aria-label', 'Find by name');
  const results = node('div', '');
  const access = () => openLibrary({ access: true });
  const draw = () => {
    results.replaceChildren();
    const term = search.value.trim().toLowerCase();
    const hits = files
      .filter(f => f.name.toLowerCase().includes(term))
      .sort((a, b) => Number(favorites.includes(b.name)) - Number(favorites.includes(a.name)));
    if (!hits.length)
      results.append(
        node(
          'p',
          openLibrary
            ? 'No matches in this snapshot. Check filename access for a wider search.'
            : 'No matches in this snapshot.'
        )
      );
    for (const { name, modified } of hits.slice(0, 32)) {
      const row = node('article', '', 'my-2');
      const favorite = favorites.includes(name);
      const controls = node('div', '', 'documents-look__actions');
      const base = name.split('/').pop();
      controls.append(
        button(favorite ? 'Remove favorite' : 'Save favorite', () =>
          choose(
            favorite ? 'unfavorite' : 'favorite',
            { name },
            favorite ? 'Shortcut removed.' : 'Favorite saved.'
          )
        )
      );
      if (openLibrary)
        controls.append(button('Find in Library', () => openLibrary({ term: base })));
      if (!favorite && favorites.length >= 32) controls.firstChild.disabled = true;
      row.append(
        node('strong', name),
        node('p', `Modified ${new Date(modified).toLocaleString()}`, 'form-text'),
        controls
      );
      results.append(row);
      if (name.includes('/') || !/\.(pdf|docx|md|csv|txt)$/i.test(name)) continue;
      const preview = node('div', '');
      row.append(preview);
      async function read(approval) {
        preview.replaceChildren(node('p', approval ? 'Reading locally…' : 'Checking access…'));
        try {
          const result = await request({
            revision: data.revision,
            action: approval ? 'read_once' : 'review_read',
            name,
            approval
          });
          if (!preview.isConnected) return;
          if (approval) {
            preview.replaceChildren(
              node('blockquote', result.text),
              node('p', result.truncated ? 'Partial excerpt.' : 'Local excerpt.'),
              button('Clear excerpt', () => preview.replaceChildren())
            );
          } else {
            preview.replaceChildren(
              node(
                'p',
                `Read ${name} once on this computer? Up to 1 MiB, showing a short excerpt. No indexing, model or saved text.`
              ),
              button('Read once', () => read(result.approval), true),
              button('Cancel read', () => preview.replaceChildren())
            );
          }
        } catch {
          preview.replaceChildren(
            node(
              'p',
              'Check the original version and workspace read access. No excerpt is available.'
            )
          );
          if (openLibrary) preview.append(button('Folder access', access));
        }
      }
      controls.append(button('Review one-time read', () => read()));
    }
    if (hits.length > 32) results.append(node('p', 'Showing 32 matches. Narrow your search.'));
    if (favorites.length >= 32) results.append(node('p', 'Remove a favorite to save another.'));
  };
  search.oninput = draw;
  find.ontoggle = () => {
    if (find.open) draw();
    else results.replaceChildren();
  };
  find.append(search, results);
  if (!openLibrary) {
    const week = node('details', '');
    const recent = node('div', '');
    week.append(node('summary', 'Weekly review'), recent);
    week.ontoggle = () => {
      recent.replaceChildren();
      if (week.open) renderRecent(recent, node, weeklyEvidence(data));
    };
    panel.append(
      find,
      week,
      node(
        'p',
        'Library search and indexed dates are unavailable here. Your saved names are still available.',
        'form-text'
      )
    );
    return;
  }
  const actions = node('div', '', 'documents-look__actions');
  actions.append(
    button('Documents Library', () => openLibrary({})),
    button('Weekly review', () => openLibrary({ weekly: weeklyEvidence(data) })),
    button('Folder access', access)
  );
  const library = node('details', '');
  library.append(node('summary', 'Library, weekly review and access'), actions);
  panel.append(find, library);
}

function renderGroup({ panel, node, button, choose, data, folders }) {
  const kept = data.group?.action === 'keep' && data.group;
  const actions = node('div', '', 'documents-look__actions');
  const quiet = () => choose('separate', {}, 'Folders kept separate. Nothing moved.');
  if (kept) {
    const group = node('div', '', 'documents-kept');
    group.append(
      node('strong', `${kept.name} · ${kept.folders.length} folders`),
      node('p', kept.folders.join(' · '))
    );
    panel.append(group);
  }
  const separate = folders.filter(name => !kept || !kept.folders.includes(name));
  if (data.group && separate.length) panel.append(node('p', `Separate: ${separate.join(' · ')}`));
  if (data.members?.length) {
    const edit = () => {
      const form = node('fieldset', '');
      const name = node('input', '');
      name.type = 'text';
      name.maxLength = 64;
      name.className = 'form-control';
      name.setAttribute('aria-label', 'Group name');
      name.value = kept?.name || data.group_name || data.prefix;
      form.append(
        node('legend', 'Group name', 'h6'),
        name,
        node(
          'p',
          `${data.prefix ? `Shared first word: ${data.prefix}. ` : ''}Uncheck exceptions. Keep at least two folders.`,
          'form-text'
        )
      );
      const boxes = data.members.map(member => {
        const label = node('label', '');
        const box = node('input', '');
        box.type = 'checkbox';
        box.checked = !kept || kept.folders.includes(member);
        box.value = member;
        label.append(box, member);
        form.append(label);
        return box;
      });
      const picked = () => boxes.filter(b => b.checked).map(b => b.value);
      const save = button(
        kept ? 'Save changes' : 'Keep group',
        () =>
          choose(
            'keep',
            { name: name.value.trim(), folders: picked() },
            'Saved in Ori only. Nothing moved.'
          ),
        true
      );
      const update = () => {
        save.disabled =
          !name.value.trim() ||
          picked().length < 2 ||
          (kept &&
            name.value.trim() === kept.name &&
            JSON.stringify(picked()) === JSON.stringify(kept.folders));
      };
      form.oninput = update;
      update();
      const controls = node('div', '', 'documents-look__actions');
      controls.append(
        save,
        button('Cancel', () => {
          form.remove();
          actions.hidden = false;
          actions.querySelector('button').focus();
        })
      );
      form.append(controls);
      actions.hidden = true;
      actions.before(form);
      name.focus();
    };
    if (!kept && data.group_name)
      panel.append(
        node(
          'p',
          `Suggested group: ${data.group_name} · ${countOf(data.members.length, 'folder')}`,
          'fw-semibold'
        )
      );
    panel.append(
      node('p', 'Only your view in Ori changes. No files move and no rule is saved.', 'form-text')
    );
    actions.append(
      button(kept ? 'Edit group' : 'Review group', edit, true),
      button('Leave separate', quiet)
    );
    if (!kept)
      actions.append(
        button('Dismiss suggestion', () => choose('dismiss', {}, 'Dismissed for this report.'))
      );
  }
  if (data.group)
    actions.append(
      button(kept ? 'Undo group' : 'Undo decision', () =>
        choose('undo', {}, 'Restored the previous view.')
      )
    );
  panel.append(actions);
  if (data.history?.length) {
    const history = node('details', '');
    history.append(node('summary', 'Group history'));
    for (const item of [...data.history].reverse()) {
      const text =
        item.action === 'keep'
          ? `${item.name}: ${item.folders.join(' · ')}`
          : item.action === 'dismiss'
            ? 'Dismissed'
            : 'Left separate';
      history.append(
        node(
          'p',
          `${new Date(item.at).toLocaleString()} · ${text}${item.undone ? ' · Undone' : ''}`
        )
      );
    }
    panel.append(history);
  }
}
