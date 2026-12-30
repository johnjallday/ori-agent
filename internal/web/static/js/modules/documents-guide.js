// Match sessionhttp's Base guide outline. Each field occupies one line.
// User edits and the generated file stay in the dialog until copy/download.
const clean = value => value.replace(/\p{Cc}+/gu, ' ').trim();
const escape = value => clean(value).replace(/[\\*_[\x60\]<>#&~|]|^[-+]/gu, '\\$&');

export function guideExport(rows) {
  const chosen = rows.filter(row => row.checked);
  if (!chosen.length) return { error: 'Choose at least one section.' };
  for (const { title, body } of chosen) {
    if (!clean(body)) return { error: `Add guidance for “${title}” or uncheck it.` };
    if (Array.from(clean(body)).length > 240)
      return { error: `Shorten “${title}” to 240 characters or fewer.` };
  }
  const sections = chosen
    .map(row => '### ' + escape(row.title) + '\n\n' + escape(row.body))
    .join('\n\n');
  return {
    text:
      '# Base guide · Documents\n\nHow to handle the selected folders in Documents.\n\n## Projects\n\n' +
      sections +
      '\n\n## Start with ' +
      escape(chosen[0].title) +
      '\n\nReview this guidance before changing related files.\n'
  };
}

export function documentsGuide({ node, button, panel, start, back }, guide, plan) {
  const input = JSON.parse(plan.payload);
  const covered = new Set(guide.sections.flatMap(s => s.names));
  const remaining = (input.folder_names || []).filter(name => !covered.has(name));
  const rows = guide.sections.map(s => ({
    title: s.title,
    body: s.names.join(', ') + ' — ' + s.guidance,
    checked: true
  }));
  let expanded = 0;
  function actions(...controls) {
    const bar = node('div', '', 'doc-actions');
    bar.append(...controls);
    panel.append(bar);
  }
  function prompt() {
    start('Your request', 'guide');
    panel.append(node('pre', plan.instructions), node('pre', plan.payload));
    actions(button('Back to guide', show));
  }
  function show() {
    start('A guide to Documents', 'guide');
    panel.append(
      node('p', guide.overview, 'doc-lead'),
      node('small', 'Based on selected names only. Check these suggestions before using them.')
    );
    const list = node('div', '', 'doc-guide');
    guide.sections.forEach((s, i) => {
      const section = node('details', '');
      section.name = 'documents-guide';
      section.open = i === expanded;
      section.ontoggle = () => {
        if (section.open) expanded = i;
        else if (expanded === i) expanded = -1;
      };
      const header = node('summary', '');
      const icon = node(
        'i',
        '',
        'bi bi-' + ['folder2-open', 'files', 'journal-text', 'archive'][i % 4]
      );
      icon.setAttribute('aria-hidden', 'true');
      const label = node('span', '');
      label.append(node('strong', s.title), node('small', s.names.join(' · ')));
      header.append(icon, label);
      const tip = node('blockquote', '');
      tip.append(node('strong', 'Suggested guidance'), node('p', s.guidance));
      section.append(header, node('p', s.observation), tip);
      list.append(section);
    });
    panel.append(list);
    const loose = (input.loose_files || []).filter(name => !covered.has(name));
    if (loose.length)
      panel.append(
        node(
          'p',
          (loose.length === 1 ? 'Loose file' : 'Loose files') +
            ' outside the draft · ' +
            loose.join(' · '),
          'doc-note'
        )
      );
    if (remaining.length) panel.append(node('p', 'Outside this draft · ' + remaining.join(' · ')));
    if (guide.question) panel.append(node('p', guide.question, 'doc-lead'));
    actions(
      button('Back to report', back),
      button('View prompt', prompt),
      button('Review BASE.md', review, true)
    );
  }
  function review() {
    start('What should I remember?', 'guide');
    panel.append(
      node(
        'p',
        'Choose what to include in BASE.md for Documents. Edit any section here.',
        'doc-lead'
      )
    );
    const list = node('div', '', 'doc-guide');
    const source = node('details', '');
    const preview = node('pre', '');
    source.append(node('summary', 'View BASE.md'), preview);
    const count = node('small', '');
    count.setAttribute('role', 'status');
    const status = node('p', '', 'doc-status');
    status.setAttribute('role', 'status');
    const manual = node('textarea', '', 'form-control');
    manual.readOnly = true;
    manual.setAttribute('aria-label', 'Guide to copy');
    const copy = button('Copy', async () => {
      const text = preview.textContent;
      try {
        await navigator.clipboard.writeText(text);
        if (text === preview.textContent) copy.textContent = 'Copied';
      } catch {
        if (text !== preview.textContent) return;
        manual.hidden = false;
        manual.value = text;
        manual.focus();
        manual.select();
        status.textContent = 'Copy the selected text with ⌘C or Ctrl+C.';
      }
    });
    const save = button(
      'Save as BASE.md',
      () => {
        const link = node('a', '');
        const url = URL.createObjectURL(
          new Blob([preview.textContent], { type: 'text/markdown;charset=utf-8' })
        );
        link.download = 'BASE.md';
        link.href = url;
        panel.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        status.textContent = 'BASE.md download requested.';
      },
      true
    );
    function update() {
      const { text, error } = guideExport(rows);
      count.textContent = `${rows.filter(r => r.checked).length} of ${rows.length} sections`;
      source.hidden = copy.disabled = save.disabled = Boolean(error);
      preview.textContent = text || '';
      status.textContent = error || '';
      copy.textContent = 'Copy';
      manual.hidden = true;
      manual.value = '';
    }
    for (const row of rows) {
      const part = node('section', '');
      const bar = node('div', '', 'doc-between');
      const label = node('label', '');
      const box = node('input', '');
      box.type = 'checkbox';
      box.checked = row.checked;
      label.append(box, node('strong', row.title));
      const body = node('div', '', 'doc-guide-body');
      const text = node('p', row.body);
      const area = node('textarea', '', 'form-control');
      area.rows = 4;
      area.value = row.body;
      area.setAttribute('aria-label', 'Guidance for ' + row.title);
      const edit = button('Edit', () => display(area.hidden));
      function display(editing) {
        edit.hidden = body.hidden = !row.checked;
        edit.textContent = editing ? 'Done' : 'Edit';
        if (!editing) edit.prepend(node('i', '', 'bi bi-pencil me-1'));
        edit.setAttribute('aria-label', (editing ? 'Done editing ' : 'Edit ') + row.title);
        edit.setAttribute('aria-expanded', String(editing));
        text.hidden = editing;
        area.hidden = !editing;
        if (editing) area.focus();
      }
      box.onchange = () => {
        row.checked = box.checked;
        display(false);
        update();
      };
      area.oninput = () => {
        row.body = text.textContent = area.value;
        update();
      };
      area.onkeydown = e => {
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          display(false);
          edit.focus();
        }
      };
      display(false);
      bar.append(label, edit);
      body.append(text, area);
      part.append(bar, body);
      list.append(part);
    }
    panel.append(
      list,
      source,
      node('small', 'Saving downloads a file. It doesn’t change Documents or update memory.'),
      status,
      manual
    );
    actions(button('Back', show), count, copy, save);
    update();
  }
  show();
}
