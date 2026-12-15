// The owner sees the saved listing, never a live directory browser. Keep the
// revision with the controls that showed it; a map repaint is not a refresh.
export function mountDocumentsFirstLook(host, draft) {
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
        const response = await fetch(
          `/api/workspaces/${encodeURIComponent(draft.workspace_id)}/documents-first-look`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ revision, action, ...fields })
          }
        );
        if (!response.ok) throw Error();
        const next = await response.json();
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
        `${folders.length} folders · ${files.length} loose files · ${pending.length} folders not listed inside. No file contents read.`,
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
    if (files.length) {
      const loose = node('details', '');
      loose.append(
        node('summary', `Loose files · ${files.length}`),
        node('p', files.map(file => file.name).join(' · '))
      );
      panel.append(loose);
    }
  }
  draw(report);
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
