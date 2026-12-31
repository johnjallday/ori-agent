import { guideRequest } from './base-guide-request.js';
import {
  guideChanges,
  guideLimit,
  guideRows,
  interview,
  maxSections,
  namesOf,
  oneLine,
  openTopic,
  sameMatter,
  settledTopics,
  size,
  skippedTopic,
  undecided
} from './documents-questions.js';
import { guidanceField, questionPage } from './documents-question-page.js';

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
  if (/[/\\?#@]/.test(title)) return 'Leave out / \\ ? # and @.';
  if (taken.some(name => name.toLowerCase() === title.toLowerCase()))
    return `“${title}” is already in the guide. Edit it above.`;
  return '';
}

// With a draft, the owner answers what its names could not settle and reviews
// the result. Without one, they teach the manager in their own words.
export function documentsGuide(ui, guide, plan) {
  const { node, button, panel, back, id, manager, saved, draft } = ui;
  const input = plan ? JSON.parse(plan.payload) : {};
  const sections = guide?.sections || [];
  const covered = new Set(sections.flatMap(s => s.names));
  const remaining = (input.folder_names || []).filter(name => !covered.has(name));
  const talk = interview(guide?.questions);
  const reopened = []; // sections of the questions the owner came back to
  const kept = new Map(); // edits and exclusions, by section title
  const own = []; // guidance the owner added
  let adding = null;
  let state;
  let at;
  let expanded = 0;
  let unrecorded = false;

  const start = label => ui.start(label, guide ? 'guide' : 'teach');
  const teachTitle = `Teach ${manager}`;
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
  const isFile = name =>
    input.loose_files ? input.loose_files.includes(name) : /\.[a-z0-9]{1,5}$/i.test(name);
  const before = result => (state?.topics || []).filter(t => t.state === result);
  const build = () =>
    guideRows({
      saved: state?.project_guide?.projects,
      sections: [...sections, ...reopened],
      dismissed: before('skipped').map(t => t.question),
      settled: before('answered').map(t => t.question),
      talk,
      own,
      kept
    });
  const asking = () => talk.plan().filter(q => !talk.opened(q));

  async function load() {
    const next = await guideRequest(id);
    if (next.manager !== manager || next.guide_file === 'unavailable')
      throw Error('Check the Documents workspace and manager, then reopen BASE.md.');
    state = next;
    // An answer that is asked again replaces the words of the earlier one.
    for (const q of guide?.questions || [])
      q.earlier = state.topics?.find(t => sameMatter(namesOf(t.question), namesOf(q)))?.question;
    return next;
  }

  async function begin() {
    const title = start('A guide to Documents');
    // The questions still work when the saved guide can't be read. Saving
    // checks it again.
    await load().catch(() => {});
    if (panel.contains(title)) ask(asking()[0]);
  }

  function ask(q) {
    at = q;
    talk.show(q);
    const opened = talk.opened(q);
    start(opened ? teachTitle : 'A guide to Documents');
    const row = build().find(r => r.questions?.includes(q));
    const bar = node('div', '', 'doc-between doc-question-bar');
    const place = node('small', '');
    bar.append(node('strong', q.section), place);
    if (!opened) bar.append(button('View draft', show));
    panel.append(bar);
    const following = () => {
      if (opened) {
        const next = talk.followUp(q);
        return next && !talk.answered(next) ? next : undefined;
      }
      const list = asking();
      return list[list.indexOf(q) + 1];
    };
    const heading = questionPage(ui, {
      q,
      talk,
      isFile,
      now: row?.saved,
      neutral: undecided(namesOf(q)),
      changed: update
    });
    const preview = node('details', '', 'doc-guide-preview');
    const text = node('pre', '');
    preview.append(node('summary', 'Preview BASE.md'), text);
    const note = node('p', 'Your answer stays in the draft until you save the guide.', 'doc-aside');
    note.prepend(icon('lock', 'me-2'));
    panel.append(preview, note);

    const next = button('', () => (following() ? ask(following()) : open()), true);
    const left = node('div', '');
    const right = node('div', '');
    const early = button('Review now', open);
    const position = asking().indexOf(q);
    if (opened)
      left.append(
        button('Back', () => {
          talk.clear(q);
          open();
        })
      );
    else {
      if (position > 0) left.append(button('Back', () => ask(asking()[position - 1])));
      left.append(button('Skip this question', () => skip(q)));
    }
    right.append(early, next);
    actions(left, right).classList.add('doc-question-actions');

    function update() {
      const total = asking().length;
      const more = following();
      place.textContent = opened ? '' : `Question ${position + 1} of ${total}`;
      early.hidden = opened || !more;
      next.textContent = more ? 'Next question' : opened ? 'Use this answer' : 'Review BASE.md';
      next.disabled = !talk.answered(q);
      const { text: md } = guideExport(build(), state?.project_guide);
      preview.hidden = !md;
      text.textContent = md || '';
    }
    update();
    heading.focus({ preventScroll: true });
  }

  // A dismissal is kept at once, so it holds even when no guide is saved.
  function skip(q) {
    const topic = skippedTopic(talk, q);
    const list = asking();
    const next = list[list.indexOf(q) + 1];
    talk.skip(q);
    if (!state) unrecorded = true;
    else
      guideRequest(id, {
        action: 'skip_guide_topic',
        revision: state.revision,
        topics: [topic],
        ...(guide?.evidence && { evidence: guide.evidence })
      }).then(
        result => {
          if (state.revision === result.revision) state.topics = result.topics;
        },
        () => {
          unrecorded = true;
          const notice = panel.querySelector('[data-skip-notice]');
          if (notice) notice.hidden = false;
        }
      );
    // A follow-up goes with the answer it belonged to.
    if (next && asking().includes(next)) ask(next);
    else open();
  }

  function reopen(topic) {
    const names = namesOf(topic.question);
    const match = sections.find(s => sameMatter(s.names, names));
    const next = openTopic(topic, match?.title);
    const open = talk
      .questions()
      .find(
        q =>
          talk.opened(q) &&
          Boolean(q.parent) === Boolean(next.parent) &&
          sameMatter(namesOf(q.parent || q), names)
      );
    if (open) return ask(open);
    const q = talk.add(next);
    if (!match)
      reopened.push({ title: q.section, names, guidance: undecided(names), opened: true });
    ask(q);
  }

  function prompt() {
    start('Your request');
    panel.append(node('pre', plan.instructions), node('pre', plan.payload));
    actions(button('Back to guide', show));
  }
  function show() {
    start('A guide to Documents');
    panel.append(
      node('p', guide.overview, 'doc-lead'),
      node('small', 'Based on selected names only. Check these suggestions before using them.')
    );
    const list = node('div', '', 'doc-guide');
    sections.forEach((s, i) => {
      const section = node('details', '');
      section.name = 'documents-guide';
      section.open = i === expanded;
      section.ontoggle = () => {
        if (section.open) expanded = i;
        else if (expanded === i) expanded = -1;
      };
      const header = node('summary', '');
      const label = node('span', '');
      label.append(node('strong', s.title), node('small', s.names.join(' · ')));
      header.append(icon(['folder2-open', 'files', 'journal-text', 'archive'][i % 4]), label);
      const answers = talk.plan().filter(q => q.section === s.title && talk.answered(q));
      const tip = node('blockquote', '');
      tip.append(
        node('strong', answers.length ? 'Your answer' : 'Suggested guidance'),
        node('p', answers.map(q => talk.text(q)).join(' ') || s.guidance)
      );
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
    actions(
      asking().length
        ? button('Back to questions', () => ask(asking().includes(at) ? at : asking()[0]))
        : button('Back to report', back),
      button('View prompt', prompt),
      button('Review BASE.md', open, true)
    );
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
  const pending = () => guide || own.length || kept.size || talk.questions().length;
  const previous = () => {
    if (!guide) return back();
    const list = asking();
    return list.length ? ask(list.includes(at) ? at : list.at(-1)) : show();
  };

  async function open() {
    const title = start('Opening BASE.md…');
    try {
      await load();
      if (!panel.contains(title)) return;
      if (['found', 'changed'].includes(state.guide_file)) approve(title);
      else review();
    } catch (e) {
      if (!panel.contains(title)) return;
      title.textContent = 'Couldn’t open BASE.md';
      panel.append(node('p', e.message));
      actions(button('Back', previous), button('Try again', open));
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
              if (!pending()) return finish(result);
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
    actions(button('Back', previous), view);
  }

  function review(focusOn) {
    const replacing = state.guide_file === 'saved';
    const original = state.project_guide;
    const rows = build();
    const title = start(guide ? 'What should I remember?' : teachTitle);
    panel.append(
      node(
        'p',
        guide
          ? `Choose what ${manager} can use in your chats here. Nothing is saved until you do.`
          : rows.length
            ? 'Edit the guidance for this workspace. Uncheck a section to remove it.'
            : `Tell ${manager} how you work with Documents. Add guidance in your own words${draft ? ', or draft it from names you choose' : ''}.`,
        'doc-lead'
      )
    );
    const notice = node(
      'p',
      'Couldn’t save that you skipped a question. Ori may ask it again unless you save the guide.',
      'doc-note'
    );
    notice.dataset.skipNotice = '';
    notice.setAttribute('role', 'status');
    notice.hidden = !unrecorded;
    panel.append(notice);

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
      replacing && guide ? 'Replace BASE.md' : 'Save BASE.md',
      async () => {
        const { guide: project } = guideExport(rows, original);
        const topics = settledTopics(talk, rows);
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
            project_guide: project,
            ...(topics.length && { topics }),
            ...(topics.length && guide?.evidence && { evidence: guide.evidence })
          });
          if (panel.contains(title)) finish(result);
        } catch (e) {
          if (!panel.contains(title)) return;
          for (const control of controls) control.disabled = false;
          status.textContent = e.message;
          if (e.status !== 409) return;
          status.textContent =
            'BASE.md or the workspace changed, so nothing was saved. Your draft is still here. ';
          const latest = button('Review the latest version', open);
          status.append(latest);
          save.disabled = true;
          latest.focus();
        }
      },
      true
    );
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
    panel.append(list, addition(rows));
    if (!guide) panel.append(...questionLists());
    if (replacing && guide) {
      const current = node('details', '', 'doc-guide-preview');
      current.append(node('summary', 'Current BASE.md'), node('pre', markdown(original)));
      panel.append(changes, source, current);
    } else panel.append(changes, source);
    panel.append(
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
      button(guide ? 'Back' : draft ? 'Back to report' : 'Close', previous),
      count,
      ...(!guide && draft ? [button('Draft BASE.md', draft)] : []),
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

  // One section of the guide: include it, edit it, or answer what is open.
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
    if (row.answered) label.append(node('small', 'Your answer', 'doc-guide-badge'));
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
    const restore = button(row.saved ? 'Undo edit' : 'Restore suggestion', () => {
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
    for (const [source, words] of [
      ['Your earlier edit', row.earlierEdit],
      ['From these names', row.suggestion]
    ]) {
      if (!words) continue;
      const offer = node('div', '', 'doc-guide-aside');
      const use = button('Use this instead', () => {
        area.value = words;
        area.oninput();
        offer.remove();
        edit.focus();
      });
      use.setAttribute('aria-label', `Use this for ${row.title}: ${words}`);
      offer.append(node('small', `${source} · ${words}`), use);
      body.append(offer);
    }
    if (row.overlap)
      part.append(
        node(
          'p',
          `This also mentions “${row.overlap}”. Check that it still fits your new answer.`,
          'doc-guide-aside'
        )
      );
    const waiting = row.skipped[0] || row.dismissed;
    if (waiting) {
      const aside = node('div', '', 'doc-guide-aside');
      const answer = button('Answer', () =>
        row.skipped[0]
          ? ask(row.skipped[0])
          : reopen(before('skipped').find(t => t.question === row.dismissed))
      );
      answer.setAttribute('aria-label', `Answer: ${waiting.question}`);
      aside.append(
        node(
          'small',
          (row.skipped.length ? 'You skipped: ' : 'You skipped this before: ') +
            waiting.question +
            (row.saved || row.answered ? '' : ' Nothing is assumed until you answer.')
        ),
        answer
      );
      part.append(aside);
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
        button('Add to draft', () => {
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

  // What the owner skipped or answered before. Only they can bring it back.
  function questionLists() {
    const topics = state.topics || [];
    const waiting = t => t.state !== 'answered' || t.follow_up === 'skipped';
    return [
      ['Questions you skipped', topics.filter(waiting), 'Answer'],
      ['Questions you answered', topics.filter(t => t.state === 'answered'), 'Answer again']
    ]
      .filter(([, list]) => list.length)
      .map(([label, list, action]) => {
        const box = node('details', '', 'doc-guide-topics');
        box.open = action === 'Answer';
        box.append(node('summary', `${label} · ${list.length}`));
        for (const topic of list) {
          const again = action !== 'Answer';
          const { question } = again
            ? topic.question
            : openTopic(topic).parent
              ? openTopic(topic)
              : topic.question;
          const row = node('div', '', 'doc-between');
          const control = button(action, () =>
            reopen(again ? { question: topic.question, state: 'answered' } : topic)
          );
          control.setAttribute('aria-label', `${action}: ${question}`);
          row.append(node('span', question), control);
          box.append(row);
        }
        return box;
      });
  }

  if (!guide) open();
  else if (asking().length) begin();
  else show();
}
