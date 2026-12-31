import { guideRequest } from './base-guide-request.js';
import { guidanceField } from './documents-guidance-field.js';
import { checkWords, typedWords } from './documents-private-words.js';
import {
  guideChanges,
  guideLimit,
  guideRows,
  maxSections,
  oneLine,
  openTopic,
  openTopics,
  size
} from './documents-questions.js';

// Match sessionhttp's Base guide outline. Each field occupies one line.
// Edits stay in the dialog until the owner saves the reviewed guide.
const escape = value => oneLine(value).replace(/[\\*_[\x60\]<>#&~|]|^[-+]/gu, '\\$&');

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
  if (chosen.length > maxSections)
    return { error: `Choose up to ${maxSections} sections. Uncheck one to continue.` };
  for (const { title, body } of chosen) {
    if (!oneLine(body)) return { error: `Add guidance for “${title}” or uncheck it.` };
    if (size(body) > guideLimit)
      return { error: `Shorten “${title}” to ${guideLimit} characters or fewer.` };
  }
  const projects = chosen.map(row => ({ title: row.title, description: oneLine(row.body) }));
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

// The host accepts a short plain title, without paths or addresses.
export function titleProblem(value, taken) {
  const title = oneLine(value);
  if (!title) return 'Name what this guidance is about.';
  if (Array.from(title).length > 80) return 'Use a shorter name.';
  if (/[/\\?#@:]/.test(title)) return 'Leave out / \\ ? # @ and :';
  if (/[\p{L}\p{N}-]\.[\p{L}\p{N}-]|www\./iu.test(title))
    return 'Leave out dots inside words, as in a web address or a file name.';
  if (taken.some(name => name.toLowerCase() === title.toLowerCase()))
    return `“${title}” is already in the guide. Edit it above.`;
  return '';
}

// The whole guide in one window: read it, edit it, add to it, and approve a
// BASE.md that came from outside Ori. Questions are asked in the chat (`talk`).
export function documentsGuide({
  node,
  button,
  panel,
  start,
  back,
  id,
  manager,
  saved,
  talk,
  drafts = {}
}) {
  // Edits last as long as the window. Going to the chat from here keeps them
  // for the way back.
  const {
    kept,
    own,
    adding: unfinished = null
  } = drafts.kept ? drafts : { kept: new Map(), own: [] };
  const resumed = Boolean(kept.size || own.length || unfinished);
  for (const key of Object.keys(drafts)) delete drafts[key];
  let adding = unfinished;
  let state;
  const ask = topic => {
    Object.assign(drafts, { kept, own, adding });
    talk(topic);
  };

  const icon = (name, style = '') => {
    const art = node('i', '', `bi bi-${name} ${style}`);
    art.setAttribute('aria-hidden', 'true');
    return art;
  };
  function actions(...controls) {
    const bar = node('div', '', 'doc-actions');
    bar.append(...controls);
    panel.append(bar);
    return bar;
  }

  async function load() {
    const next = await guideRequest(id);
    if (next.manager !== manager || next.guide_file === 'unavailable')
      throw Error('Check the Documents workspace and manager, then reopen BASE.md.');
    state = next;
  }

  function workspaceLocation() {
    const row = node('div', '', 'doc-between doc-guide-location');
    if (!state.workspace_path) {
      row.hidden = true;
      return row;
    }
    const location = node('div', '');
    location.append(
      icon('folder2-open', 'me-2'),
      node('strong', 'Documents workspace'),
      node('bdi', state.workspace_path)
    );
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
    const title = start('Opening BASE.md…', 'teach');
    try {
      await load();
      if (!panel.contains(title)) return;
      if (['found', 'changed'].includes(state.guide_file)) approve(title);
      else review();
    } catch (e) {
      if (!panel.contains(title)) return;
      title.textContent = 'Couldn’t open BASE.md';
      panel.append(node('p', e.message));
      actions(button('Close', back), button('Try again', open));
    }
  }

  function approve(title) {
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
    panel.append(workspaceLocation(), status);
    const { revision } = state;
    const view = button(
      'View current file',
      async () => {
        view.disabled = true;
        try {
          const check = await guideRequest(id, { action: 'preview_guide_file', revision });
          if (!panel.contains(title)) return;
          status.before(node('pre', markdown(check.guide)));
          view.textContent = 'Approve BASE.md';
          view.disabled = false;
          view.onclick = async () => {
            view.disabled = true;
            try {
              const result = await guideRequest(id, {
                action: 'approve_guide_file',
                revision,
                review: check.review
              });
              if (!panel.contains(title)) return;
              if (!own.length && !kept.size) return finish(result);
              state = result;
              review();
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
    actions(button('Close', back), view);
  }

  function review(focusOn) {
    const replacing = state.guide_file === 'saved';
    const original = state.project_guide;
    const rows = guideRows({ saved: original?.projects, own, kept });
    const title = start(`What ${manager} knows`, 'teach');
    panel.append(
      node(
        'p',
        rows.length
          ? 'Edit the guidance for this workspace. Uncheck a section to remove it.'
          : `Nothing yet. Add guidance in your own words, or let ${manager} ask you.`,
        'doc-lead'
      )
    );
    if (resumed) panel.append(node('p', 'Your unsaved changes are still here.', 'doc-note'));

    const list = node('div', '', 'doc-guide');
    const source = node('details', '', 'doc-guide-preview');
    const preview = node('pre', '');
    source.append(node('summary', 'View BASE.md'), preview);
    const changes = node('section', '', 'doc-guide-changes');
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
      'Save BASE.md',
      () =>
        checkWords(typedWords(rows), {
          manager,
          status,
          button,
          save: write,
          back: () => save.focus()
        }),
      true
    );
    async function write() {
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
        status.textContent = e.message;
        if (e.status !== 409) return;
        status.textContent =
          'BASE.md or the workspace changed, so nothing was saved. Your changes are still here. ';
        const latest = button('Review the latest version', open);
        status.append(latest);
        save.disabled = true;
        latest.focus();
      }
    }
    function update() {
      const { guide: project, text, error } = guideExport(rows, original);
      const total = rows.filter(r => r.checked).length;
      count.textContent = rows.length ? `${total} of ${rows.length} sections` : '';
      source.hidden = copy.disabled = save.disabled = Boolean(error);
      copy.hidden = !rows.length;
      preview.textContent = text || '';
      status.textContent = rows.length ? error || '' : '';
      copy.textContent = 'Copy';
      manual.hidden = true;
      manual.value = '';
      changes.replaceChildren();
      const altered = original && project ? guideChanges(original.projects, project.projects) : [];
      changes.hidden = !altered.length;
      if (altered.length) changes.append(node('strong', 'What changes in BASE.md'));
      for (const { title: name, before, after } of altered) {
        const item = node('div', '', 'doc-guide-change');
        item.append(
          node('strong', name),
          node(
            'small',
            before === undefined ? 'Added' : after === undefined ? 'Removed' : 'Changed'
          )
        );
        if (before !== undefined) item.append(node('del', before));
        if (after !== undefined) item.append(node('ins', after));
        changes.append(item);
      }
    }
    for (const row of rows) list.append(section(row, update));
    list.hidden = !rows.length;
    panel.append(
      list,
      addition(rows),
      ...questionLists(),
      changes,
      source,
      workspaceLocation(),
      node(
        'small',
        `${manager} can use BASE.md in your chats here. It never gives permission to open, share or change files. Your Documents folder stays unchanged.`
      ),
      manual
    );
    // The bar stays in view, so a refused save is never out of sight.
    actions(
      status,
      button('Close', back),
      count,
      ...(talk ? [button(`Talk with ${manager}`, () => ask())] : []),
      copy,
      save
    );
    update();
    if (focusOn) {
      const box = [...list.querySelectorAll('input')].find(el => el.value === focusOn);
      box?.focus();
      box?.scrollIntoView({ block: 'nearest' });
    }
  }

  // One section of the guide: keep it, edit it or leave it out.
  function section(row, update) {
    const remember = change => kept.set(row.title, { ...kept.get(row.title), ...change });
    const part = node('section', '');
    const bar = node('div', '', 'doc-between');
    const label = node('label', '');
    const box = node('input', '');
    box.type = 'checkbox';
    box.checked = row.checked;
    box.value = row.title;
    label.append(box, node('strong', row.title));
    const body = node('div', '', 'doc-guide-body');
    const text = node('p', row.body);
    const setBody = value => {
      row.body = text.textContent = value;
      remember({ edits: { ...kept.get(row.title)?.edits, [row.text]: value } });
      restore.hidden = value === row.text;
      update();
    };
    const { field, area } = guidanceField(node, {
      value: row.body,
      label: 'Guidance for ' + row.title,
      rows: 3,
      oninput: setBody,
      onleave: () => {
        display(false);
        edit.focus();
      }
    });
    const edit = button('Edit', () => display(field.hidden));
    const restore = button('Undo edit', () => {
      area.value = row.text;
      area.oninput();
      area.focus();
    });
    restore.hidden = row.body === row.text;
    field.append(restore);
    function display(editing) {
      edit.hidden = body.hidden = !row.checked;
      edit.textContent = editing ? 'Done' : 'Edit';
      if (!editing) edit.prepend(icon('pencil', 'me-1'));
      edit.setAttribute('aria-label', (editing ? 'Done editing ' : 'Edit ') + row.title);
      edit.setAttribute('aria-expanded', String(editing));
      text.hidden = editing;
      field.hidden = !editing;
      if (editing) area.focus();
    }
    box.onchange = () => {
      row.checked = box.checked;
      remember({ checked: row.checked });
      display(false);
      update();
    };
    display(false);
    bar.append(label, edit);
    body.append(text, field);
    part.append(bar, body);
    if (row.earlierEdit) {
      const offer = node('div', '', 'doc-guide-aside');
      const use = button('Use this instead', () => {
        area.value = row.earlierEdit;
        area.oninput();
        offer.remove();
        edit.focus();
      });
      use.setAttribute('aria-label', `Use this for ${row.title}: ${row.earlierEdit}`);
      offer.append(node('small', `Your earlier edit · ${row.earlierEdit}`), use);
      body.append(offer);
    }
    return part;
  }

  function addition(rows) {
    const box = node('section', '', 'doc-guide-add');
    const closed = () => {
      adding = null;
      const add = button('Add guidance', () => opened(true));
      add.prepend(icon('plus-lg', 'me-1'));
      box.replaceChildren(add);
      return add;
    };
    function opened(focus) {
      adding ||= { title: '', text: '' };
      const name = node('input', '', 'form-control');
      const label = node('label', 'What is it about?');
      name.id = 'documentsGuideTopic';
      label.htmlFor = name.id;
      name.value = adding.title;
      name.maxLength = 80;
      name.placeholder = 'For example, Invoices';
      name.oninput = () => {
        adding.title = name.value;
      };
      const { field, area } = guidanceField(node, {
        value: adding.text,
        label: 'Your guidance',
        placeholder: `What should ${manager} know?`,
        rows: 3,
        oninput: value => {
          adding.text = value;
        },
        onleave: () => closed().focus()
      });
      name.onkeydown = event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          closed().focus();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          area.focus();
        }
      };
      const problem = node('p', '', 'doc-status');
      problem.setAttribute('role', 'alert');
      const bar = node('div', '', 'doc-between');
      bar.append(
        button('Cancel', () => closed().focus()),
        button('Add to guide', () => {
          const wrong = titleProblem(
            name.value,
            rows.map(r => r.title)
          );
          const long = size(area.value) > guideLimit || !size(area.value);
          problem.textContent =
            wrong || (long ? `Write guidance of up to ${guideLimit} characters.` : '');
          if (wrong) return name.focus();
          if (long) return area.focus();
          own.push({ title: oneLine(name.value), text: oneLine(area.value) });
          adding = null;
          review(own.at(-1).title);
        })
      );
      box.replaceChildren(label, name, field, problem, bar);
      if (focus) name.focus();
    }
    if (adding) opened(false);
    else closed();
    return box;
  }

  // What the owner left open or answered before. The chat asks it again.
  function questionLists() {
    if (!talk) return [];
    const topics = state.topics || [];
    return [
      ['Questions still open', openTopics(topics), 'Answer'],
      ['Questions you answered', topics.filter(t => t.state === 'answered'), 'Answer again']
    ]
      .filter(([, list]) => list.length)
      .map(([label, list, action]) => {
        const box = node('details', '', 'doc-guide-topics');
        box.open = action === 'Answer';
        box.append(node('summary', `${label} · ${list.length}`));
        for (const saved of list) {
          const topic =
            action === 'Answer' ? saved : { question: saved.question, state: 'answered' };
          const { question } = openTopic(topic);
          const row = node('div', '', 'doc-between');
          const control = button(action, () => ask(topic));
          control.setAttribute('aria-label', `${action}: ${question}`);
          row.append(node('span', question), control);
          box.append(row);
        }
        return box;
      });
  }

  open();
}
