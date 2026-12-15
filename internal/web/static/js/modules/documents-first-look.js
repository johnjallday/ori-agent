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
      status.textContent = 'Checking your selection…';
      try {
        const next = await request({ revision, action, ...fields });
        if (!panel.contains(title)) return;
        draft.first_look = next;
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
        `${folders.length} folders · ${files.length} loose files · ${pending.length} folders not listed inside. The first look read no file contents.`,
        'form-text'
      ),
      status
    );
    if (data.partial)
      panel.append(node('p', 'Partial view. Some names were skipped or beyond the listing limit.'));
    renderGroup({ panel, node, button, choose, data, folders });
    if (folders.length) {
      const list = node('details', '');
      list.append(
        node('summary', 'Choose folders to list next'),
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
      for (const name of folders) {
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
        list.append(label);
      }
      if (pending.length) list.append(submit);
      panel.append(list);
    }
    renderShortcuts({ panel, node, button, choose, data, request, openLibrary });
  }
  draw(report);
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

function renderShortcuts({ panel, node, button, choose, data, request, openLibrary }) {
  const files = savedDocumentNames(data);
  const favorites = data.favorites || [];
  const find = node('details', '');
  find.append(
    node('summary', `Find by name · ${files.length} saved · ${favorites.length} favorites`),
    node(
      'p',
      `From the first look on ${new Date(data.observed_at).toLocaleDateString()} and folders you listed. These are saved names, not live files. Favorites repeat a Library search, never open a file.`,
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
        node('p', 'No matches in this snapshot. Check filename access for a wider search.')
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
        ),
        button('Find in Library', () => openLibrary({ term: base }))
      );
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
              'Check the original version and workspace read access. For wider coverage, review Library permissions separately.'
            ),
            button('Folder access', access)
          );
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
  const actions = node('div', '', 'documents-look__actions');
  actions.append(
    button('Documents Library', () => openLibrary({})),
    button('Weekly review', () => openLibrary({ weekly: weeklyEvidence(data) })),
    button('Folder access', access)
  );
  panel.append(find, actions);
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
      name.value = kept?.name || data.prefix;
      form.append(
        node('legend', 'Group name', 'h6'),
        name,
        node(
          'p',
          `Shared first word: ${data.prefix}. Uncheck exceptions. Keep at least two folders.`,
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
    panel.append(
      node(
        'p',
        'Only your view in Ori changes. No files move, no contents are read and no rule is saved.',
        'form-text'
      )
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
