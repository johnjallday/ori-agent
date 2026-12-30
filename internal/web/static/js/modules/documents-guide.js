import { guideRequest } from './base-guide-request.js';

// Match sessionhttp's Base guide outline. Each field occupies one line.
// Edits stay in the dialog until the owner saves the reviewed guide.
const clean = value => value.replace(/\p{Cc}+/gu, ' ').trim();
const escape = value => clean(value).replace(/[\\*_[\x60\]<>#&~|]|^[-+]/gu, '\\$&');

function markdown(guide) {
  const sections = guide.projects
    .map(p => '### ' + escape(p.title) + '\n\n' + escape(p.description))
    .join('\n\n');
  let text =
    '# Base guide · Documents\n\n' +
    escape(guide.overview) +
    '\n\n## Projects\n\n' +
    sections +
    '\n';
  if (guide.connections) text += '\n## How they connect\n\n' + escape(guide.connections) + '\n';
  return (
    text +
    '\n## Start with ' +
    escape(guide.projects[guide.first - 1].title) +
    '\n\n' +
    escape(guide.reason) +
    '\n'
  );
}

export function guideExport(rows, original) {
  const chosen = rows.filter(row => row.checked);
  if (!chosen.length) return { error: 'Choose at least one section.' };
  for (const { title, body } of chosen) {
    if (!clean(body)) return { error: `Add guidance for “${title}” or uncheck it.` };
    if (Array.from(clean(body)).length > 240)
      return { error: `Shorten “${title}” to 240 characters or fewer.` };
  }
  const projects = chosen.map(row => ({ title: row.title, description: clean(row.body) }));
  const first = original?.projects[original.first - 1]?.title;
  const index = projects.findIndex(p => p.title === first);
  const guide = {
    name: 'Documents',
    scope: 'context',
    projects,
    overview: original?.overview || 'How to handle the selected folders in Documents.',
    first: index < 0 ? 1 : index + 1,
    reason: index < 0 ? 'Review this guidance before changing related files.' : original.reason
  };
  if (original?.connections && original.projects.length === projects.length)
    guide.connections = original.connections;
  return { guide, text: markdown(guide) };
}

export function documentsGuide(ui, guide, plan) {
  const { node, button, panel, start, back, id, manager, saved, draft } = ui;
  const input = plan ? JSON.parse(plan.payload) : {};
  const covered = new Set(guide?.sections.flatMap(s => s.names));
  const remaining = (input.folder_names || []).filter(name => !covered.has(name));
  let rows = guide?.sections.map(s => ({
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
      button('Review BASE.md', open, true)
    );
  }
  function workspaceLocation(state) {
    const row = node('div', '', 'doc-between doc-guide-location');
    if (!state.workspace_path) {
      row.hidden = true;
      return row;
    }
    const location = node('div', '');
    const icon = node('i', '', 'bi bi-folder2-open me-2');
    icon.setAttribute('aria-hidden', 'true');
    location.append(icon, node('strong', 'Documents workspace'), node('bdi', state.workspace_path));
    const platform = (navigator.platform || navigator.userAgent || '').toLowerCase();
    const label = platform.includes('mac')
      ? 'Open in Finder'
      : platform.includes('win')
        ? 'Open in Explorer'
        : 'Open folder';
    const notice = node('small', '');
    notice.setAttribute('role', 'status');
    const openFolder = button(label, async () => {
      openFolder.disabled = true;
      notice.textContent = '';
      try {
        const result = await guideRequest(id, {
          action: 'open_guide_folder',
          revision: state.revision
        });
        if (!result.opened)
          notice.textContent = 'Opening folders is disabled. You can copy the path above.';
      } catch (e) {
        notice.textContent =
          e.status === 409
            ? 'The workspace or guide changed. Reopen BASE.md to check its location.'
            : e.message;
      } finally {
        openFolder.disabled = false;
      }
    });
    row.append(location, openFolder, notice);
    return row;
  }
  function finish(result) {
    if (
      result.guide_file !== 'saved' ||
      !result.file_approved ||
      !result.project_guide ||
      result.manager !== manager
    )
      throw Error('Couldn’t confirm BASE.md. Reopen the guide to check.');
    saved();
  }
  async function open() {
    const title = start('Opening BASE.md…', 'guide');
    const previous = () => (guide ? show() : back());
    try {
      const state = await guideRequest(id);
      if (!panel.contains(title)) return;
      if (state.manager !== manager || state.guide_file === 'unavailable')
        throw Error('Check the Documents workspace and manager, then reopen BASE.md.');
      if (['found', 'changed'].includes(state.guide_file)) {
        title.textContent = 'Review BASE.md';
        panel.append(
          node(
            'p',
            (state.guide_file === 'changed'
              ? 'BASE.md changed outside Ori.'
              : 'This workspace already has a BASE.md file.') +
              ` ${manager} won’t use it until you approve this version.`,
            'doc-lead'
          )
        );
        const status = node('p', '', 'doc-status');
        status.setAttribute('role', 'status');
        panel.append(workspaceLocation(state), status);
        const view = button(
          'View current file',
          async () => {
            view.disabled = true;
            try {
              const check = await guideRequest(id, {
                action: 'preview_guide_file',
                revision: state.revision
              });
              if (!panel.contains(title)) return;
              status.before(node('pre', markdown(check.guide)));
              view.textContent = 'Approve BASE.md';
              view.disabled = false;
              view.onclick = async () => {
                view.disabled = true;
                try {
                  const result = await guideRequest(id, {
                    action: 'approve_guide_file',
                    revision: state.revision,
                    review: check.review
                  });
                  if (!panel.contains(title)) return;
                  if (guide) review(result);
                  else finish(result);
                } catch (e) {
                  status.textContent = e.message;
                }
              };
            } catch (e) {
              status.textContent = e.message;
            }
          },
          true
        );
        actions(button('Back', previous), view);
        return;
      }
      if (!guide && state.guide_file !== 'saved') {
        title.textContent = 'Documents guide';
        panel.append(
          node(
            'p',
            `Draft a BASE.md guide with ${manager} using the names you choose. You can edit it before saving it in this workspace.`,
            'doc-lead'
          )
        );
        panel.append(workspaceLocation(state));
        actions(button('Back to report', back), button('Draft BASE.md', draft, true));
        return;
      }
      review(state);
    } catch (e) {
      if (!panel.contains(title)) return;
      title.textContent = 'Couldn’t open BASE.md';
      panel.append(node('p', e.message));
      actions(button('Back', previous), button('Try again', open));
    }
  }
  function review(state) {
    const replacing = state.guide_file === 'saved';
    const original = guide ? null : state.project_guide;
    if (original)
      rows = original.projects.map(p => ({ title: p.title, body: p.description, checked: true }));
    const title = start(guide ? 'What should I remember?' : 'Documents guide', 'guide');
    panel.append(
      node(
        'p',
        guide
          ? 'Choose what to include in BASE.md for Documents. Edit any section here.'
          : 'Edit the guidance for this workspace. Uncheck a section to remove it.',
        'doc-lead'
      )
    );
    if (replacing && guide) {
      const current = node('details', '');
      current.open = true;
      current.append(
        node('summary', 'Current BASE.md'),
        node('pre', markdown(state.project_guide))
      );
      panel.append(current);
    }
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
      replacing && guide ? 'Replace BASE.md' : 'Save BASE.md',
      async () => {
        const { guide: project } = guideExport(rows, original);
        const controls = [...panel.querySelectorAll('button,input,textarea')].filter(
          el => !el.disabled
        );
        for (const control of controls) control.disabled = true;
        status.textContent = 'Saving BASE.md…';
        try {
          const result = await guideRequest(id, {
            action: replacing ? 'replace_documents_guide' : 'save_documents_guide',
            revision: state.revision,
            write_base_md: true,
            project_guide: project
          });
          if (panel.contains(title)) finish(result);
        } catch (e) {
          if (!panel.contains(title)) return;
          for (const control of controls) control.disabled = false;
          status.textContent =
            e.status === 409
              ? 'BASE.md or the workspace changed. Copy your edits, then reopen BASE.md to review the latest version.'
              : e.message;
        }
      },
      true
    );
    function update() {
      const { text, error } = guideExport(rows, original);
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
      workspaceLocation(state),
      node(
        'small',
        `${manager} can use BASE.md in your chats here. Your Documents folder stays unchanged.`
      ),
      status,
      manual
    );
    actions(button('Back', guide ? show : back), count, copy, save);
    update();
  }
  if (guide) show();
  else open();
}
