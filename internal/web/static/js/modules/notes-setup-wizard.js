// First-time setup owns a native modal, not a turn in the assistant drawer.
import { notesRequest, notesPost } from './notes-api.js';
import {
  createFolderPathEntry,
  folderDialogOffNote,
  FOLDER_PATH_ENDPOINT
} from './folder-path-entry.js';
import {
  DEFAULT_SECOND_BRAIN_NAME,
  newRequestID,
  secondBrainError,
  secondBrainFolderNameProblem,
  secondBrainSetupDefaultView,
  secondBrainSetupWhereView,
  secondBrainSetupConfirmView
} from './personal-assistant-second-brain.js';

const steps = ['What it is', 'Where it lives', 'Setting up', 'Ready'];
export const notebookLayout = {
  'I write here': [
    ['Inbox/', 'Captures from chat, your open follow-ups, and anything not sorted yet.'],
    ['Daily/', 'One note per day, from your HQ Journal.'],
    ['People/', 'One note per person you tell me about.'],
    ['Projects/', 'A note for each of your workspaces.'],
    ['What Ori knows about you.md', 'What I know about you, in one note.']
  ],
  'Yours. I never write here': [
    ['Areas/', 'Ongoing responsibilities.'],
    ['Resources/', 'Reference material.'],
    ['Archive/', 'Finished projects and areas.'],
    ['Anything else', 'Whatever you add to the folder.']
  ]
};

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(text, fn, primary = false) {
  const b = el('button', text, `modern-btn modern-btn-${primary ? 'primary' : 'secondary'}`);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
function changed(view) {
  document.dispatchEvent(
    new CustomEvent('personal-assistant:second-brain', { detail: { secondBrain: view } })
  );
}

export function openNotesSetup({
  trigger = document.activeElement,
  restoreFocus,
  known,
  saveIdea
} = {}) {
  if (document.querySelector('#notesSetupWizard')) return;
  const dialog = el('dialog', null, 'notes-wizard');
  dialog.id = 'notesSetupWizard';
  dialog.setAttribute('aria-labelledby', 'notes-wizard-title');
  const closeButton = button('×', () => close());
  closeButton.setAttribute('aria-label', 'Close Notes setup');
  const header = el('header');
  header.append(el('span', 'PERSONAL HQ  /  NOTES'), closeButton);
  const progress = el('ol');
  progress.setAttribute('aria-label', 'Setup progress');
  const body = el('section');
  const title = el('h2', 'Checking your notes…');
  title.id = 'notes-wizard-title';
  title.tabIndex = -1;
  const footer = el('footer');
  dialog.append(header, progress, body, footer);
  body.append(title);
  document.body.append(dialog);
  dialog.showModal();
  let page = 0,
    locked = false,
    view,
    parent,
    custom,
    message = '',
    placeMessage = '',
    name = DEFAULT_SECOND_BRAIN_NAME;
  const requestId = newRequestID('notes-setup');
  let source;
  function close() {
    if (locked) return;
    dialog.close();
    dialog.remove();
    (trigger?.isConnected ? trigger : restoreFocus?.())?.focus?.({ preventScroll: true });
  }
  dialog.addEventListener('cancel', e => {
    e.preventDefault();
    close();
  });
  function frame(index, heading) {
    page = index;
    closeButton.disabled = locked;
    progress.replaceChildren(
      ...steps.map((name, i) => {
        const li = el('li', name);
        if (index === i) li.setAttribute('aria-current', 'step');
        return li;
      })
    );
    title.textContent = heading;
    body.replaceChildren(title);
    body.scrollTop = 0;
    footer.replaceChildren();
    title.focus({ preventScroll: true });
  }
  function about() {
    frame(0, 'Notes: a folder you own, that I keep up to date');
    const columns = el('div', null, 'notes-wizard-layout');
    for (const [heading, entries] of Object.entries(notebookLayout)) {
      const section = el('section');
      const list = el('dl');
      for (const [label, detail] of entries) list.append(el('dt', label), el('dd', detail));
      section.append(el('h3', heading), list);
      columns.append(section);
    }
    const [, seed, markdown] = secondBrainSetupDefaultView(view.setup_default, {
      preview: view.setup_preview
    }).lines;
    body.append(
      columns,
      el('p', 'I never change a note you edited.'),
      el('p', markdown),
      el('p', seed)
    );
    footer.append(button('Not now', close), button('Next: where it lives', where, true));
  }
  function picker(label, heading, apply) {
    // Ignore a late selection if the person went back, closed or switched choices.
    const host = el('div');
    const selected = selection => {
      if (!host.isConnected || !selection.selectionToken) return;
      apply({ ...selection, name: selection.path.split(/[\\/]/).filter(Boolean).pop() });
    };
    const entry = createFolderPathEntry({
      title: heading,
      placeholder: '~/Documents',
      onSelect: selected
    });
    const choose = button(label, async () => {
      choose.disabled = true;
      try {
        const res = await fetch(FOLDER_PATH_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: heading })
        });
        const data = await res.json();
        const off = folderDialogOffNote(data);
        if (off) {
          entry.setNote(off);
          choose.hidden = true;
          entry.focus();
        } else if (!res.ok) throw Error(secondBrainError(data));
        else if (data.selected) selected({ path: data.path, selectionToken: data.selection_token });
      } catch (e) {
        entry.setError(e.message);
      } finally {
        choose.disabled = false;
      }
    });
    host.append(choose, entry.element);
    return host;
  }
  function where() {
    frame(1, 'Where should your notes live?');
    body.append(el('h3', 'A new folder, set up for me'));
    const path = el('p', view.setup_default?.path, 'notes-wizard-path');
    const submit = button('Set it up', create, true);
    if (!custom) {
      body.append(
        path,
        button('Somewhere else…', () => {
          custom = true;
          where();
        })
      );
    } else {
      const whereView = secondBrainSetupWhereView();
      const confirm = secondBrainSetupConfirmView(parent, name);
      const field = el('label', confirm.nameLabel);
      const input = el('input', null, 'modern-input');
      input.value = name;
      field.append(input);
      const problem = el('p');
      function update() {
        name = input.value;
        problem.textContent = secondBrainFolderNameProblem(name);
        path.textContent = parent
          ? `${parent.path.replace(/[\\/]$/, '')}${parent.path.includes('\\') ? '\\' : '/'}${name.trim()}`
          : '';
        submit.disabled = !parent || !!problem.textContent;
      }
      input.oninput = update;
      update();
      body.append(
        el('p', whereView.note),
        picker(whereView.pickLabel, 'Choose where to set up your notes', p => {
          parent = p;
          placeMessage = '';
          where();
        }),
        field,
        problem,
        path
      );
    }
    if (placeMessage) body.append(el('p', placeMessage, 'notes-wizard-error'));
    body.append(el('p', 'Nothing is written until you press Set it up.'));
    if (message) body.append(el('p', message, 'notes-wizard-error'));
    footer.append(button('Back', about), button('Not now', close), submit);
  }
  function working(done = false) {
    frame(2, 'Setting up your notes');
    const list = el('ul', null, 'notes-wizard-work');
    for (const row of [
      'Make the folder',
      'Add the folders, each with a short README',
      'Write the README that says what is whose',
      'Turn on Notes in My HQ'
    ])
      list.append(el('li', `${done ? '✓' : '○'}  ${row}`));
    body.append(list);
  }
  async function create() {
    if (locked || page !== 1 || (custom && (!parent || secondBrainFolderNameProblem(name)))) return;
    locked = true;
    message = placeMessage = '';
    working();
    try {
      const result = await notesPost(
        '/create',
        custom ? { selection_token: parent.selectionToken, name: name.trim() } : {},
        requestId
      );
      source = result.second_brain?.source;
      if (!source) throw Error('I could not confirm setup. Try again to check the result.');
      changed(result.second_brain);
      working(true);
      requestAnimationFrame(() => requestAnimationFrame(ready));
    } catch (e) {
      locked = false;
      if (e.payload?.needs_pick || e.payload?.repair === 'choose_folder') {
        custom = true;
        parent = null;
        placeMessage = e.message;
      } else message = e.message;
      where();
    }
  }
  function ready() {
    locked = false;
    frame(3, `${source.name} is ready`);
    body.append(el('p', source.path, 'notes-wizard-path'));
    footer.append(
      button('Done', close),
      button('Open My Notes', () => {
        close();
        window.location.assign('/my-notes');
      }),
      button(
        'Save an idea',
        () => {
          close();
          if (saveIdea) saveIdea();
          else window.location.assign('/my-notes?view=inbox');
        },
        true
      )
    );
  }
  async function load() {
    try {
      view = known || (await notesRequest()).second_brain;
      if (!dialog.open) return;
      if (view?.status !== 'not_connected') {
        close();
        window.location.assign('/my-notes');
        return;
      }
      custom = !view.setup_default?.path;
      about();
    } catch (e) {
      if (!dialog.open) return;
      frame(0, 'I couldn’t check Notes');
      body.append(el('p', e.message));
      footer.append(button('Not now', close), button('Try again', load));
    }
  }
  void load();
}
