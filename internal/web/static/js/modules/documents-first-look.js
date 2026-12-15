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
    if (data.members?.length)
      panel.append(node('p', `Shared first word: ${data.prefix} · ${data.members.join(' · ')}`));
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
