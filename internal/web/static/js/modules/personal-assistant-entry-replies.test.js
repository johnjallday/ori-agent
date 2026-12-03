import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ADDING,
  ADD_A_NOTE,
  ADD_CHANGED,
  ADD_FAILED,
  NEW_NOTE_LABEL,
  addLabel,
  addOutcome,
  announceNotesChanged,
  NAME_REQUIRED,
  NOTE_GONE,
  ORGANIZE_FAILED,
  SAVE_FAILED,
  SAVE_UNCONFIRMED,
  TURN_LABEL,
  UNDO_CHANGED,
  UNDO_FAILED,
  UNDO_LABEL,
  decorateEntryReplies,
  defaultNoteName,
  draftOutcome,
  isStructuredReply,
  keepOutcome,
  keepableRow,
  plainLine,
  undoOutcome
} from './personal-assistant-entry-replies.js';
import { rememberMessageText } from './reply-markdown.js';

// A DOM just big enough for the Keep line: elements with dataset, attributes,
// classes, children, listeners, focus, and [attr] / [attr="v"] selectors.
function fakeDoc() {
  const doc = { activeElement: null };
  const camel = name => name.replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const matches = (node, selector) =>
    node.nodeType === 1 &&
    [...selector.matchAll(/\[([a-z-]+)(?:="([^"]*)")?\]/g)].every(([, attr, value]) => {
      const have = attr.startsWith('data-') ? node.dataset[camel(attr)] : node.attributes[attr];
      return value === undefined ? have !== undefined : have === value;
    });
  const text = value => ({ nodeType: 3, parent: null, textContent: String(value), remove() {} });
  doc.createTextNode = text;
  doc.createElement = tag => {
    const node = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      className: '',
      dataset: {},
      attributes: {},
      childNodes: [],
      parent: null,
      listeners: {},
      disabled: false,
      readOnly: false,
      value: '',
      selected: false,
      classList: {
        add: (...names) => {
          node.className = [...new Set([...node.className.split(' '), ...names])].join(' ').trim();
        },
        remove: name => {
          node.className = node.className
            .split(' ')
            .filter(n => n !== name)
            .join(' ');
        }
      },
      get children() {
        return node.childNodes.filter(child => child.nodeType === 1);
      },
      get firstElementChild() {
        return node.children[0] || null;
      },
      get parentElement() {
        return node.parent;
      },
      get textContent() {
        return node.childNodes.map(child => child.textContent).join('');
      },
      set textContent(value) {
        node.childNodes = [];
        if (value) node.append(text(value));
      },
      setAttribute(name, value) {
        if (name.startsWith('data-')) node.dataset[camel(name)] = String(value);
        else node.attributes[name] = String(value);
      },
      getAttribute(name) {
        return node.attributes[name] ?? null;
      },
      append(...kids) {
        for (const kid of kids.map(k => (typeof k === 'string' ? text(k) : k))) {
          kid.remove?.();
          kid.parent = node;
          node.childNodes.push(kid);
        }
      },
      replaceChildren(...kids) {
        node.childNodes.forEach(kid => {
          kid.parent = null;
        });
        node.childNodes = [];
        node.append(...kids);
      },
      remove() {
        if (!node.parent) return;
        node.parent.childNodes.splice(node.parent.childNodes.indexOf(node), 1);
        node.parent = null;
      },
      addEventListener(type, fn) {
        (node.listeners[type] ||= []).push(fn);
      },
      fire(type, init = {}) {
        const event = {
          type,
          defaultPrevented: false,
          propagationStopped: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {
            this.propagationStopped = true;
          },
          ...init
        };
        for (const fn of node.listeners[type] || []) fn(event);
        return event;
      },
      focus() {
        doc.activeElement = node;
      },
      select() {
        node.selected = true;
      },
      all() {
        return node.children.flatMap(child => [child, ...child.all()]);
      },
      querySelectorAll(selector) {
        return node.all().filter(child => matches(child, selector));
      },
      querySelector(selector) {
        return node.querySelectorAll(selector)[0] || null;
      }
    };
    return node;
  };
  return doc;
}

// A thread as the drawer draws it: rows with a bubble, stored text kept beside.
function thread(doc, rows) {
  const conversation = doc.createElement('div');
  for (const spec of rows) {
    const row = doc.createElement('div');
    row.dataset.messageRole = spec.role || 'assistant';
    if (spec.id) row.dataset.leadMessageId = spec.id;
    if (spec.session !== null) row.dataset.leadSessionId = spec.session || 'sess-1';
    if (spec.author) row.dataset.messageAuthor = spec.author;
    const bubble = doc.createElement('div');
    bubble.append(spec.text);
    row.append(bubble);
    rememberMessageText(row, spec.text);
    conversation.append(row);
  }
  return conversation;
}

const MENU =
  'This looks like a good three-course duck dinner for four.\n\n| Course |\n|---|\n| **Main** |';

test('the name field starts with the first heading, else the first line, else the agent', () => {
  assert.equal(
    defaultNoteName(`Intro line.\n\n## How I'd serve it\n\ntext`, 'M'),
    "How I'd serve it"
  );
  assert.equal(defaultNoteName('# **Duck** menu #', 'M'), 'Duck menu');
  assert.equal(
    defaultNoteName(MENU, 'M'),
    'This looks like a good three-course duck dinner for four'
  );
  // Cut at a word boundary to 60 characters, without trailing punctuation.
  const long =
    'Here is everything I would change about the menu, course by course, before Saturday.';
  const name = defaultNoteName(long, 'M');
  assert.ok(Array.from(name).length <= 60, name);
  assert.equal(name, 'Here is everything I would change about the menu, course by');
  assert.equal(
    defaultNoteName('**Appetizer**: duck rillettes, on toast!', 'M'),
    'Appetizer: duck rillettes, on toast'
  );
  assert.equal(defaultNoteName('| Course | How |\n|---|---|', 'M'), 'Course How');
  assert.equal(
    defaultNoteName('\n\n   \n', 'Duck Course Manager'),
    'Note from Duck Course Manager'
  );
  assert.equal(defaultNoteName('', ''), 'Note');
});

test('Markdown marks are removed from a line, but words with underscores survive', () => {
  assert.equal(
    plainLine('> - Use `sous-vide` and [the recipe](https://e.com) ![duck](d.png)'),
    'Use sous-vide and the recipe duck'
  );
  assert.equal(
    plainLine('1. *cold* pan and _slow_ render with file_name.txt ~~not~~'),
    'cold pan and slow render with file_name.txt not'
  );
});

test('only a stored entry-agent reply with words can be kept', () => {
  const doc = fakeDoc();
  const conversation = thread(doc, [
    { id: 'u1', role: 'user', text: 'How does this look?' },
    { id: 'a1', text: MENU },
    { id: 'a2', text: '{"status": "ok"}' },
    { id: '', text: 'No stored id' },
    { id: 'a3', session: null, text: 'No session' },
    { id: 'a4', text: '   ' },
    { id: 'a5', text: 'The folder report' }
  ]);
  const card = doc.createElement('div');
  card.setAttribute('data-folder-agent-chat-card', '');
  card.dataset.messageId = 'a5';
  conversation.append(card);
  const keepable = conversation.children.filter(keepableRow).map(row => row.dataset.leadMessageId);
  assert.deepEqual(keepable, ['a1']);
  assert.equal(isStructuredReply('[1, 2]'), true);
  assert.equal(isStructuredReply('{not json'), false);
});

test('a save answer becomes the line the owner sees', () => {
  const receipt = { note_id: 'n1', name: 'Menu', href: '/notes/n1' };
  assert.deepEqual(keepOutcome(201, { receipt }), { kind: 'kept', receipt });
  assert.deepEqual(keepOutcome(200, { receipt }), { kind: 'kept', receipt });
  assert.equal(keepOutcome(422, { error: 'note_name_required' }).message, NAME_REQUIRED);
  const gone = keepOutcome(404, {
    error: 'reply_missing',
    message: 'This reply is no longer in the conversation, so it cannot be kept. Nothing was saved.'
  });
  assert.equal(gone.retry, false);
  assert.match(gone.message, /no longer in the conversation/);
  assert.deepEqual(keepOutcome(503, { error: 'note_save_failed', message: SAVE_FAILED }), {
    kind: 'failed',
    message: SAVE_FAILED,
    retry: true
  });
  assert.deepEqual(keepOutcome(500, null), { kind: 'failed', message: SAVE_FAILED, retry: true });
  // No answer at all: whether it was saved is not known.
  assert.deepEqual(keepOutcome(0, null), {
    kind: 'failed',
    message: SAVE_UNCONFIRMED,
    retry: true
  });
});

test('an organizing answer becomes the line the owner sees', () => {
  assert.deepEqual(draftOutcome(200, { draft: { title: ' Menu ', content: ' ## A \n' } }), {
    kind: 'draft',
    draft: { title: 'Menu', content: '## A' }
  });
  assert.equal(draftOutcome(200, { draft: { title: 'Menu', content: '  ' } }).kind, 'failed');
  // A reply that is gone cannot be organized or saved as written.
  const gone = draftOutcome(404, { error: 'reply_missing', message: 'Gone. Nothing was saved.' });
  assert.deepEqual(gone, {
    kind: 'refused',
    message: 'Gone. Nothing was saved.',
    retry: false,
    asWritten: false
  });
  assert.deepEqual(draftOutcome(503, { error: 'organize_unavailable', message: 'No model.' }), {
    kind: 'failed',
    message: 'No model.',
    retry: true,
    asWritten: true
  });
  assert.deepEqual(draftOutcome(0, null), {
    kind: 'failed',
    message: ORGANIZE_FAILED,
    retry: true,
    asWritten: true
  });
});

function respond(status, body) {
  return Promise.resolve({ status, ok: status >= 200 && status < 300, json: async () => body });
}

const DRAFT = {
  message_id: 'msg-1',
  title: 'Duck Course menu',
  content: '## Appetizer\n- Duck rillettes'
};

// The drawer's two requests: the agent organizing the reply, then the save.
function router({
  draft = () => respond(200, { draft: DRAFT }),
  save = () => respond(500, null)
} = {}) {
  const calls = [];
  return {
    calls,
    saves: () => calls.filter(([url]) => url.endsWith('/reply-notes')),
    fetchImpl: (url, init) => {
      calls.push([url, init]);
      return url.endsWith('/reply-notes/draft') ? draft(init) : save(init);
    }
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

// Presses Turn into a note and waits for the name field.
async function openField(row) {
  row.querySelector('[data-reply-keep-open]').fire('click');
  await settle();
  return row.querySelector('[data-reply-keep]').children[0];
}

test('the latest reply says Turn into a note; earlier replies get the icon alone', () => {
  const doc = fakeDoc();
  const conversation = thread(doc, [
    { id: 'a1', text: 'First reply' },
    { id: 'u1', role: 'user', text: 'More?' },
    { id: 'a2', text: MENU }
  ]);
  decorateEntryReplies(conversation, { doc, win: {}, fetchImpl: () => respond(500, null) });
  const [first, , latest] = conversation.children;
  const earlier = first.querySelector('[data-reply-keep-open]');
  const now = latest.querySelector('[data-reply-keep-open]');
  assert.equal(earlier.getAttribute('aria-label'), TURN_LABEL);
  assert.match(earlier.className, /--icon/);
  assert.equal(now.getAttribute('aria-label'), null);
  assert.equal(now.textContent, TURN_LABEL);
  assert.equal(
    conversation.children[1].querySelector('[data-reply-keep]'),
    null,
    'never on the owner'
  );

  // A new reply arrives: the earlier latest becomes icon-only.
  const next = doc.createElement('div');
  next.dataset.messageRole = 'assistant';
  next.dataset.leadMessageId = 'a3';
  next.dataset.leadSessionId = 'sess-1';
  const bubble = doc.createElement('div');
  bubble.append('A newer reply');
  next.append(bubble);
  rememberMessageText(next, 'A newer reply');
  conversation.append(next);
  decorateEntryReplies(conversation, { doc, win: {}, fetchImpl: () => respond(500, null) });
  assert.match(latest.querySelector('[data-reply-keep-open]').className, /--icon/);
  assert.equal(next.querySelector('[data-reply-keep-open]').textContent, TURN_LABEL);
});

test('Turn into a note asks the agent first, then opens its title in the name field; Escape and Cancel save nothing', async () => {
  const doc = fakeDoc();
  const route = router();
  const conversation = thread(doc, [
    { id: 'msg-1', session: 'sess-9', text: MENU, author: 'Duck Course Manager' }
  ]);
  decorateEntryReplies(conversation, { doc, win: {}, fetchImpl: route.fetchImpl });
  const row = conversation.children[0];
  const line = row.querySelector('[data-reply-keep]');
  row.querySelector('[data-reply-keep-open]').fire('click');

  // While the agent works the line says so, and focus sits on the way out.
  assert.equal(line.dataset.replyKeepState, 'organizing');
  assert.match(line.textContent, /Organizing the note…/);
  assert.equal(doc.activeElement.textContent, 'Cancel');
  const [url, init] = route.calls[0];
  assert.equal(url, '/api/sessions/sess-9/reply-notes/draft');
  assert.deepEqual(JSON.parse(init.body), { message_id: 'msg-1' });

  await settle();
  assert.equal(line.dataset.replyKeepState, 'naming');
  const input = doc.activeElement;
  assert.equal(input.tagName, 'INPUT');
  assert.equal(input.value, 'Duck Course menu', 'the agent named it');
  assert.equal(input.selected, true);
  assert.equal(input.getAttribute('aria-label'), 'Note name');

  const escape = line.children[0].fire('keydown', { key: 'Escape' });
  assert.ok(escape.defaultPrevented && escape.propagationStopped, 'Escape never closes the drawer');
  assert.equal(line.dataset.replyKeepState, 'control');
  assert.equal(doc.activeElement, row.querySelector('[data-reply-keep-open]'));

  // Pressing again reopens the agent's note without asking it again.
  row.querySelector('[data-reply-keep-open]').fire('click');
  assert.equal(line.dataset.replyKeepState, 'naming');
  const cancel = line.children[0].children.find(node => node.textContent === 'Cancel');
  cancel.fire('click');
  assert.equal(line.dataset.replyKeepState, 'control');
  assert.equal(doc.activeElement, row.querySelector('[data-reply-keep-open]'));
  assert.equal(route.calls.length, 1, 'one model call, and nothing saved');
});

test('Cancel or Escape while organizing returns to the button, and a late answer is ignored', async () => {
  const doc = fakeDoc();
  const answers = [];
  const route = router({ draft: () => new Promise(resolve => answers.push(resolve)) });
  const conversation = thread(doc, [{ id: 'msg-1', text: MENU }]);
  decorateEntryReplies(conversation, { doc, win: {}, fetchImpl: route.fetchImpl });
  const row = conversation.children[0];
  const line = row.querySelector('[data-reply-keep]');

  row.querySelector('[data-reply-keep-open]').fire('click');
  line.children[0].children.find(node => node.textContent === 'Cancel').fire('click');
  assert.equal(line.dataset.replyKeepState, 'control');
  assert.equal(route.calls[0][1].signal.aborted, true, 'the request is stopped');
  answers[0]({ status: 200, json: async () => ({ draft: DRAFT }) });
  await settle();
  assert.equal(line.dataset.replyKeepState, 'control');

  row.querySelector('[data-reply-keep-open]').fire('click');
  const escape = line.children[0].fire('keydown', { key: 'Escape' });
  assert.ok(escape.propagationStopped, 'Escape never closes the drawer');
  assert.equal(line.dataset.replyKeepState, 'control');
  assert.equal(route.saves().length, 0);
});

test('when the agent cannot organize, the owner can try again or save the reply as written', async () => {
  const doc = fakeDoc();
  const answers = [respond(502, { error: 'organize_failed', message: ORGANIZE_FAILED })];
  const route = router({
    draft: () =>
      answers.shift() ||
      respond(503, {
        error: 'organize_unavailable',
        message:
          'This agent’s model is not available, so the reply could not be organized. Nothing was saved.'
      }),
    save: () => respond(201, { receipt: { note_id: 'n1', name: 'As written', href: '/notes/n1' } })
  });
  const conversation = thread(doc, [{ id: 'msg-1', text: MENU }]);
  decorateEntryReplies(conversation, {
    doc,
    win: { crypto: { randomUUID: () => 'op-1' } },
    fetchImpl: route.fetchImpl
  });
  const row = conversation.children[0];
  const line = row.querySelector('[data-reply-keep]');
  row.querySelector('[data-reply-keep-open]').fire('click');
  await settle();
  assert.equal(line.dataset.replyKeepState, 'organize-failed');
  assert.match(line.textContent, /The reply could not be organized\. Nothing was saved\./);
  assert.equal(doc.activeElement.textContent, 'Try again');

  doc.activeElement.fire('click');
  await settle();
  assert.equal(route.calls.length, 2, 'Try again asks the agent again');
  assert.match(line.textContent, /model is not available/);

  line.children[0].children.find(node => node.textContent === 'Save as written').fire('click');
  assert.equal(line.dataset.replyKeepState, 'naming');
  // The host names a reply saved as written.
  assert.equal(doc.activeElement.value, 'This looks like a good three-course duck dinner for four');
  line.children[0].fire('submit');
  await settle();
  // As written: no content is sent, so the server saves the stored reply.
  assert.deepEqual(JSON.parse(route.saves()[0][1].body), {
    message_id: 'msg-1',
    name: 'This looks like a good three-course duck dinner for four',
    operation_id: 'op-1'
  });
  assert.equal(line.dataset.replyKeepState, 'kept');
});

test('an empty name is refused beside the field and nothing is sent', async () => {
  const doc = fakeDoc();
  const route = router({ save: () => respond(201, {}) });
  const conversation = thread(doc, [{ id: 'msg-1', text: MENU }]);
  decorateEntryReplies(conversation, { doc, win: {}, fetchImpl: route.fetchImpl });
  const form = await openField(conversation.children[0]);
  form.children[0].value = '   ';
  form.fire('submit');
  await settle();
  assert.equal(route.saves().length, 0);
  assert.equal(form.children[3].textContent, NAME_REQUIRED);
  assert.equal(doc.activeElement, form.children[0]);
  // The field says it is invalid and points at the sentence that says why.
  assert.equal(form.children[0].getAttribute('aria-invalid'), 'true');
  assert.equal(form.children[0].getAttribute('aria-describedby'), form.children[3].id);
});

test('Enter saves the agent’s note with the reply’s id; the receipt links the note and takes focus', async () => {
  const doc = fakeDoc();
  const route = router({
    save: () =>
      respond(201, {
        receipt: {
          message_id: 'msg-1',
          note_id: 'note-1',
          name: 'Menu',
          href: '/notes/note-1',
          created: true
        }
      })
  });
  const conversation = thread(doc, [{ id: 'msg-1', session: 'sess-9', text: MENU }]);
  const win = { crypto: { randomUUID: () => 'op-fixed' } };
  decorateEntryReplies(conversation, { doc, win, fetchImpl: route.fetchImpl });
  const form = await openField(conversation.children[0]);
  form.children[0].value = '  Menu ';
  form.fire('submit');
  await settle();
  assert.equal(route.saves().length, 1);
  const [url, init] = route.saves()[0];
  assert.equal(url, '/api/sessions/sess-9/reply-notes');
  assert.equal(init.method, 'POST');
  // The organized note goes with the reply's id; never a workspace.
  assert.deepEqual(JSON.parse(init.body), {
    message_id: 'msg-1',
    name: 'Menu',
    operation_id: 'op-fixed',
    content: DRAFT.content
  });
  const line = conversation.children[0].querySelector('[data-reply-keep]');
  assert.equal(line.dataset.replyKeepState, 'kept');
  assert.equal(line.textContent, 'Turned into a note: Menu');
  const link = doc.activeElement;
  assert.equal(link.tagName, 'A');
  assert.equal(link.href, '/notes/note-1');

  // A plain click opens the note the way notes open elsewhere.
  const opened = [];
  win.sessionManager = { openNote: id => opened.push(id) };
  const click = link.fire('click', { button: 0 });
  assert.ok(click.defaultPrevented);
  assert.deepEqual(opened, ['note-1']);
  // A modified click is left to the browser.
  assert.equal(link.fire('click', { button: 0, metaKey: true }).defaultPrevented, false);
});

test('a failed save keeps the typed name and Try again repeats the same save', async () => {
  const doc = fakeDoc();
  const answers = [respond(503, { error: 'note_save_failed', message: SAVE_FAILED })];
  const route = router({
    save: () =>
      answers.shift() ||
      respond(200, { receipt: { note_id: 'note-1', name: 'Typed', href: '/notes/note-1' } })
  });
  const conversation = thread(doc, [{ id: 'msg-1', text: MENU }]);
  let ops = 0;
  decorateEntryReplies(conversation, {
    doc,
    win: { crypto: { randomUUID: () => `op-${++ops}` } },
    fetchImpl: route.fetchImpl
  });
  const form = await openField(conversation.children[0]);
  form.children[0].value = 'Typed';
  form.fire('submit');
  await settle();
  const problem = form.children[3];
  assert.match(problem.textContent, /The note could not be saved\. Nothing was saved\./);
  assert.equal(form.children[0].value, 'Typed');
  const again = problem.children.find(node => node.textContent === 'Try again');
  again.fire('click');
  await settle();
  const bodies = route.saves().map(([, init]) => JSON.parse(init.body));
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].operation_id, bodies[1].operation_id, 'one operation for every retry');
  assert.equal(
    conversation.children[0].querySelector('[data-reply-keep]').dataset.replyKeepState,
    'kept'
  );
});

test('a reload shows receipts with the current name, and a deleted note makes the reply keepable again', () => {
  const doc = fakeDoc();
  const conversation = thread(doc, [
    { id: 'a1', text: MENU },
    { id: 'a2', text: 'Later' }
  ]);
  const options = { doc, win: {}, fetchImpl: () => respond(500, null) };
  decorateEntryReplies(conversation, {
    ...options,
    notes: [{ message_id: 'a1', note_id: 'n1', name: 'Renamed menu', href: '/notes/n1' }]
  });
  const line = conversation.children[0].querySelector('[data-reply-keep]');
  assert.equal(line.textContent, 'Turned into a note: Renamed menu');
  assert.equal(
    conversation.children[1].querySelector('[data-reply-keep]').dataset.replyKeepState,
    'control'
  );

  // A new reply's redraw (no notes) leaves the receipt alone.
  decorateEntryReplies(conversation, options);
  assert.equal(line.dataset.replyKeepState, 'kept');

  // The next session read no longer lists the note.
  decorateEntryReplies(conversation, { ...options, notes: [] });
  assert.equal(line.dataset.replyKeepState, 'control');
});

test('a row that comes to carry the folder report card loses its Keep line', () => {
  const doc = fakeDoc();
  const conversation = thread(doc, [{ id: 'a1', text: 'The report' }]);
  const options = { doc, win: {}, fetchImpl: () => respond(500, null) };
  decorateEntryReplies(conversation, options);
  assert.ok(conversation.children[0].querySelector('[data-reply-keep]'));
  const card = doc.createElement('div');
  card.setAttribute('data-folder-agent-chat-card', '');
  card.dataset.messageId = 'a1';
  conversation.append(card);
  decorateEntryReplies(conversation, options);
  assert.equal(conversation.children[0].querySelector('[data-reply-keep]'), null);
});

// conversation-note group 1: the notes a turn saved.

test('a reply whose turn saved notes lists each one with its own words and no button', () => {
  const doc = fakeDoc();
  const conversation = thread(doc, [
    { id: 'a1', text: MENU },
    { id: 'u1', role: 'user', text: 'Dashi?' },
    { id: 'a2', text: 'Mix one part dashi to two parts duck stock.' }
  ]);
  const options = { doc, win: {}, fetchImpl: () => respond(500, null) };
  decorateEntryReplies(conversation, options);
  // The new reply's turn created one note and changed another (FR3, FR5).
  decorateEntryReplies(conversation, {
    ...options,
    newNotes: [
      { message_id: 'a2', note_id: 'n2', name: 'Stock ratios', href: '/notes/n2', kind: 'saved' },
      {
        message_id: 'a2',
        note_id: 'n1',
        name: 'Duck dinner for four',
        href: '/notes/n1',
        kind: 'updated',
        undo: true
      }
    ]
  });
  const latest = conversation.children[2].querySelector('[data-reply-keep]');
  assert.equal(latest.dataset.replyKeepState, 'kept');
  assert.deepEqual(
    latest.children.map(entry => entry.textContent),
    ['Saved as a note: Stock ratios', 'Updated: Duck dinner for four Undo']
  );
  assert.equal(latest.querySelector('[data-reply-keep-open]'), null, 'no button (FR4)');
  assert.equal(latest.children[1].dataset.replyNoteKind, 'updated');
  // The earlier reply keeps its button.
  assert.equal(
    conversation.children[0].querySelector('[data-reply-keep]').dataset.replyKeepState,
    'control'
  );
});

test('a typed save puts its receipt on the reply it saved; a reload shows every kind', () => {
  const doc = fakeDoc();
  const conversation = thread(doc, [
    { id: 'a1', text: MENU },
    { id: 'u1', role: 'user', text: 'add it to the note' },
    { id: 'a2', text: 'Added the previous answer to note "Menu".' }
  ]);
  const options = { doc, win: {}, fetchImpl: () => respond(500, null) };
  decorateEntryReplies(conversation, {
    ...options,
    newNotes: [{ message_id: 'a1', note_id: 'n1', name: 'Menu', kind: 'added', undo: true }]
  });
  const [first, , confirming] = conversation.children;
  assert.equal(first.querySelector('[data-reply-keep]').textContent, 'Added to: Menu Undo');
  assert.equal(
    first.querySelector('[data-reply-keep]').children[0].children[0].href,
    '/notes/n1',
    'a record without an href still links its note'
  );
  assert.equal(confirming.querySelector('[data-reply-keep]').dataset.replyKeepState, 'control');

  const kinds = {
    turned: 'Turned into a note: ',
    saved: 'Saved as a note: ',
    updated: 'Updated: '
  };
  for (const [kind, words] of Object.entries(kinds)) {
    decorateEntryReplies(conversation, {
      ...options,
      notes: [{ message_id: 'a1', note_id: 'n1', name: 'Menu', kind }]
    });
    assert.equal(first.querySelector('[data-reply-keep]').textContent, `${words}Menu`);
  }
  // An older record without a kind is a turned reply (#946).
  decorateEntryReplies(conversation, {
    ...options,
    notes: [{ message_id: 'a1', note_id: 'n1', name: 'Menu' }]
  });
  assert.equal(first.querySelector('[data-reply-keep]').textContent, 'Turned into a note: Menu');
});

// conversation-note group 2: Undo, once, from the reply that changed the note.

function undoThread(doc) {
  return thread(doc, [
    { id: 'a1', text: MENU },
    { id: 'u1', role: 'user', text: 'Dashi?' },
    { id: 'a2', session: 'sess-9', text: 'Use 3 parts duck stock to 1 part dashi.' }
  ]);
}

const UPDATED = {
  message_id: 'a2',
  note_id: 'n1',
  name: 'Duck dinner for four',
  href: '/notes/n1',
  kind: 'updated',
  undo: true
};

test('Undo shows after a changed note while the change stands, never on a created note', () => {
  const doc = fakeDoc();
  const conversation = undoThread(doc);
  const options = { doc, win: {}, fetchImpl: () => respond(500, null) };
  decorateEntryReplies(conversation, {
    ...options,
    notes: [{ message_id: 'a1', note_id: 'n2', name: 'Stock', kind: 'saved', undo: true }, UPDATED]
  });
  const [first, , latest] = conversation.children;
  assert.equal(first.querySelector('[data-reply-note-undo]'), null, 'a created note has no Undo');
  const undoButton = latest.querySelector('[data-reply-note-undo]');
  assert.equal(undoButton.textContent, UNDO_LABEL);
  assert.equal(undoButton.getAttribute('aria-label'), 'Undo the change to Duck dinner for four');
  assert.match(undoButton.className, /keep-undo/);

  // A reload after an edit elsewhere: the receipt stays, Undo goes (FR13).
  decorateEntryReplies(conversation, { ...options, notes: [{ ...UPDATED, undo: false }] });
  assert.equal(latest.querySelector('[data-reply-note-undo]'), null);
  assert.equal(
    latest.querySelector('[data-reply-keep]').textContent,
    'Updated: Duck dinner for four'
  );
});

test('Undo puts the note back, says so, and the reply shows its button with focus', async () => {
  const doc = fakeDoc();
  const calls = [];
  let release;
  const fetchImpl = (url, init) => {
    calls.push([url, init]);
    return new Promise(resolve => {
      release = () =>
        resolve({
          status: 200,
          json: async () => ({
            undone: { message_id: 'a2', note_id: 'n1', name: 'Duck dinner' },
            reply_notes: []
          })
        });
    });
  };
  const conversation = undoThread(doc);
  decorateEntryReplies(conversation, { doc, win: {}, fetchImpl, notes: [UPDATED] });
  const latest = conversation.children[2];
  const undoButton = latest.querySelector('[data-reply-note-undo]');
  undoButton.fire('click');
  undoButton.fire('click'); // a double press sends once (FR17)
  assert.equal(calls.length, 1);
  assert.equal(undoButton.disabled, true);
  const [url, init] = calls[0];
  assert.equal(url, '/api/sessions/sess-9/reply-notes/undo');
  assert.deepEqual(JSON.parse(init.body), { message_id: 'a2', note_id: 'n1' });
  release();
  await settle();
  const line = latest.querySelector('[data-reply-keep]');
  assert.equal(line.dataset.replyKeepState, 'control');
  assert.equal(
    line.querySelector('[data-reply-keep-notice]').textContent,
    'Undone. Duck dinner is as it was before.'
  );
  assert.equal(line.querySelector('[data-reply-keep-notice]').getAttribute('role'), 'status');
  assert.equal(
    doc.activeElement,
    line.querySelector('[data-reply-keep-open]'),
    'focus on the button'
  );
});

test('a stale Undo says the note changed and takes Undo away; a failure keeps it', async () => {
  const doc = fakeDoc();
  const answers = [
    respond(503, { error: 'undo_failed' }),
    respond(409, { error: 'note_changed', message: 'server words' })
  ];
  const conversation = undoThread(doc);
  decorateEntryReplies(conversation, {
    doc,
    win: {},
    fetchImpl: () => answers.shift(),
    notes: [UPDATED]
  });
  const latest = conversation.children[2];
  latest.querySelector('[data-reply-note-undo]').fire('click');
  await settle();
  const line = latest.querySelector('[data-reply-keep]');
  assert.equal(line.querySelector('[data-reply-keep-notice]').textContent, UNDO_FAILED);
  const again = latest.querySelector('[data-reply-note-undo]');
  assert.ok(again, 'a failure keeps Undo');
  assert.equal(doc.activeElement.tagName, 'A', 'focus stays in the line, on the link');

  again.fire('click');
  await settle();
  assert.equal(line.querySelector('[data-reply-keep-notice]').textContent, UNDO_CHANGED);
  assert.equal(latest.querySelector('[data-reply-note-undo]'), null, 'Undo goes away (FR15)');
  assert.equal(line.dataset.replyKeepState, 'kept');
  assert.match(line.textContent, /Updated: Duck dinner for four/);
});

test('Undo on a note deleted meanwhile drops its receipt and keeps the others', async () => {
  const doc = fakeDoc();
  const conversation = undoThread(doc);
  decorateEntryReplies(conversation, {
    doc,
    win: {},
    fetchImpl: () => respond(404, { error: 'note_missing' }),
    notes: [{ message_id: 'a2', note_id: 'n2', name: 'Stock', kind: 'saved' }, UPDATED]
  });
  const latest = conversation.children[2];
  latest.querySelector('[data-reply-note-undo]').fire('click');
  await settle();
  const line = latest.querySelector('[data-reply-keep]');
  assert.equal(line.querySelector('[data-reply-keep-notice]').textContent, NOTE_GONE);
  assert.deepEqual(
    line.querySelectorAll('[data-reply-note-id]').map(entry => entry.textContent),
    ['Saved as a note: Stock']
  );
  assert.deepEqual(undoOutcome(0, null), { kind: 'failed', message: UNDO_FAILED });
});

// conversation-note group 3: add a reply to the conversation's note.

const CONVERSATION_NOTE = { note_id: 'n1', name: 'Duck dinner for four', href: '/notes/n1' };

// Turn 1 saved the note; replies a2 and a3 have no record.
function addThread(doc) {
  return thread(doc, [
    { id: 'a1', text: MENU },
    { id: 'u1', role: 'user', text: 'Dashi?' },
    { id: 'a2', text: 'Use 3 parts duck stock to 1 part dashi.' },
    { id: 'u2', role: 'user', text: 'Rice?' },
    { id: 'a3', text: 'Serve short-grain rice.' }
  ]);
}

function decorateWithNote(conversation, options) {
  return decorateEntryReplies(conversation, {
    ...options,
    notes: [{ ...CONVERSATION_NOTE, message_id: 'a1', kind: 'saved' }],
    conversationNote: CONVERSATION_NOTE
  });
}

test('with a conversation note, the latest reply offers Add to <note> and New note instead; earlier ones an icon', () => {
  const doc = fakeDoc();
  const conversation = addThread(doc);
  decorateWithNote(conversation, { doc, win: {}, fetchImpl: () => respond(500, null) });
  const [, , earlier, , latest] = conversation.children;
  const add = latest.querySelector('[data-reply-keep-add]');
  assert.equal(add.textContent, 'Add to Duck dinner for four');
  assert.equal(add.getAttribute('aria-label'), 'Add to Duck dinner for four');
  assert.equal(latest.querySelector('[data-reply-keep-new]').textContent, NEW_NOTE_LABEL);
  assert.equal(latest.querySelector('[data-reply-keep-open]'), null, 'no Turn into a note');
  const choose = earlier.querySelector('[data-reply-keep-choose]');
  assert.equal(choose.getAttribute('aria-label'), ADD_A_NOTE);
  assert.equal(earlier.querySelector('[data-reply-keep-add]'), null);
  // Pressing the icon opens the pair and Cancel; Escape closes it again.
  choose.fire('click');
  const line = earlier.querySelector('[data-reply-keep]');
  assert.equal(line.dataset.replyKeepState, 'choosing');
  assert.equal(doc.activeElement, earlier.querySelector('[data-reply-keep-add]'));
  assert.ok(line.children[0].children.some(node => node.textContent === 'Cancel'));
  line.children[0].fire('keydown', { key: 'Escape' });
  assert.equal(doc.activeElement, earlier.querySelector('[data-reply-keep-choose]'));
  // Without a conversation note it is #946's button.
  decorateEntryReplies(conversation, {
    doc,
    win: {},
    fetchImpl: () => respond(500, null),
    notes: [],
    conversationNote: null
  });
  assert.equal(latest.querySelector('[data-reply-keep-open]').textContent, TURN_LABEL);
});

test('a long note name is cut at 40 characters in the button; the accessible name keeps it whole', () => {
  const long = 'Duck dinner for four with dashi and cherry port sauce';
  assert.equal(addLabel(long), 'Add to Duck dinner for four with dashi and cher…');
  assert.equal(Array.from('Duck dinner for four with dashi and cher').length, 40);
  assert.equal(addLabel('Short'), 'Add to Short');
  const doc = fakeDoc();
  const conversation = addThread(doc);
  decorateEntryReplies(conversation, {
    doc,
    win: {},
    fetchImpl: () => respond(500, null),
    conversationNote: { ...CONVERSATION_NOTE, name: long }
  });
  const add = conversation.children[4].querySelector('[data-reply-keep-add]');
  assert.equal(add.getAttribute('aria-label'), `Add to ${long}`);
});

test('Add to sends one request naming the reply and the note, shows Adding…, then Added to with Undo and focus on the link', async () => {
  const doc = fakeDoc();
  const calls = [];
  let release;
  const fetchImpl = (url, init) => {
    calls.push([url, init]);
    return new Promise(resolve => {
      release = () =>
        resolve({
          status: 200,
          json: async () => ({
            receipt: {
              message_id: 'a3',
              note_id: 'n1',
              name: 'Duck dinner for four',
              kind: 'added',
              undo: true
            },
            reply_notes: [{ ...CONVERSATION_NOTE, message_id: 'a3', kind: 'added', undo: true }],
            conversation_note: CONVERSATION_NOTE
          })
        });
    });
  };
  const conversation = addThread(doc);
  decorateWithNote(conversation, {
    doc,
    win: { crypto: { randomUUID: () => 'op-add' } },
    fetchImpl
  });
  const latest = conversation.children[4];
  latest.querySelector('[data-reply-keep-add]').fire('click');
  const line = latest.querySelector('[data-reply-keep]');
  assert.equal(line.dataset.replyKeepState, 'adding');
  assert.match(line.textContent, new RegExp(ADDING));
  assert.equal(doc.activeElement.textContent, 'Cancel', 'Cancel has focus (FR24)');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/api/sessions/sess-1/reply-notes/add');
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    message_id: 'a3',
    note_id: 'n1',
    operation_id: 'op-add'
  });
  release();
  await settle();
  assert.equal(line.dataset.replyKeepState, 'kept');
  assert.equal(line.textContent, 'Added to: Duck dinner for four Undo');
  assert.equal(doc.activeElement.tagName, 'A', 'focus on the link (FR30)');
  // The other reply still offers Add to the same note.
  assert.ok(conversation.children[2].querySelector('[data-reply-keep-choose]'));
});

test('Cancel or Escape while adding changes nothing on the line and ignores a late answer', async () => {
  const doc = fakeDoc();
  let release;
  const fetchImpl = () =>
    new Promise(resolve => {
      release = () =>
        resolve({ status: 200, json: async () => ({ receipt: { note_id: 'n1', name: 'x' } }) });
    });
  const conversation = addThread(doc);
  decorateWithNote(conversation, { doc, win: {}, fetchImpl });
  const latest = conversation.children[4];
  latest.querySelector('[data-reply-keep-add]').fire('click');
  const line = latest.querySelector('[data-reply-keep]');
  line.children[0].fire('keydown', { key: 'Escape' });
  assert.equal(line.dataset.replyKeepState, 'control');
  assert.equal(doc.activeElement, latest.querySelector('[data-reply-keep-add]'));
  release();
  await settle();
  assert.equal(line.dataset.replyKeepState, 'control', 'a late answer is ignored');
});

test('a failed add offers Try again with the same operation, New note instead and Cancel', async () => {
  const doc = fakeDoc();
  const answers = [
    respond(502, { error: 'add_failed', message: 'server words' }),
    respond(409, { error: 'note_changed_while_adding' })
  ];
  const bodies = [];
  const conversation = addThread(doc);
  let ops = 0;
  decorateWithNote(conversation, {
    doc,
    win: { crypto: { randomUUID: () => `op-${++ops}` } },
    fetchImpl: (url, init) => {
      bodies.push(JSON.parse(init.body));
      return answers.shift();
    }
  });
  const latest = conversation.children[4];
  latest.querySelector('[data-reply-keep-add]').fire('click');
  await settle();
  const line = latest.querySelector('[data-reply-keep]');
  assert.equal(line.dataset.replyKeepState, 'add-failed');
  const wrap = line.children[0];
  assert.equal(wrap.children[0].textContent, ADD_FAILED);
  assert.deepEqual(
    wrap.children.slice(1).map(node => node.textContent),
    ['Try again', NEW_NOTE_LABEL, 'Cancel']
  );
  assert.equal(doc.activeElement.textContent, 'Try again');
  wrap.children[1].fire('click');
  await settle();
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].operation_id, bodies[1].operation_id, 'Try again repeats the same add');
  // The note changed meanwhile (FR27): its own words, and Try again.
  assert.equal(line.children[0].children[0].textContent, ADD_CHANGED);
  assert.deepEqual(
    line.children[0].children.slice(1).map(node => node.textContent),
    ['Try again', 'Cancel']
  );
});

test('a note deleted meanwhile says so and the reply offers what the conversation now has', async () => {
  const doc = fakeDoc();
  const conversation = addThread(doc);
  decorateWithNote(conversation, {
    doc,
    win: {},
    fetchImpl: () => respond(404, { error: 'note_missing', message: 'x' })
  });
  const latest = conversation.children[4];
  latest.querySelector('[data-reply-keep-add]').fire('click');
  await settle();
  const line = latest.querySelector('[data-reply-keep]');
  assert.equal(line.querySelector('[data-reply-keep-notice]').textContent, NOTE_GONE);
  // No note left: Turn into a note, here and on the other reply too (FR31).
  assert.equal(line.querySelector('[data-reply-keep-open]').textContent, TURN_LABEL);
  assert.equal(doc.activeElement, line.querySelector('[data-reply-keep-open]'));
  assert.ok(conversation.children[2].querySelector('[data-reply-keep-open]'));
  assert.equal(conversation.children[2].querySelector('[data-reply-keep-choose]'), null);
});

test('New note instead is Turn into a note, and the new note becomes the one Add to names', async () => {
  const doc = fakeDoc();
  const route = router({
    save: () =>
      respond(201, {
        receipt: {
          message_id: 'a3',
          note_id: 'n2',
          name: 'Rice',
          href: '/notes/n2',
          created: true
        },
        conversation_note: { note_id: 'n2', name: 'Rice', href: '/notes/n2' }
      })
  });
  const conversation = addThread(doc);
  decorateWithNote(conversation, { doc, win: {}, fetchImpl: route.fetchImpl });
  const latest = conversation.children[4];
  latest.querySelector('[data-reply-keep-new]').fire('click');
  await settle();
  const form = latest.querySelector('[data-reply-keep]').children[0];
  assert.equal(form.children[0].value, DRAFT.title, 'the organizing call, as #946');
  form.fire('submit');
  await settle();
  assert.equal(latest.querySelector('[data-reply-keep]').textContent, 'Turned into a note: Rice');
  // The earlier reply now offers the new note (FR23).
  const earlier = conversation.children[2];
  earlier.querySelector('[data-reply-keep-choose]').fire('click');
  assert.equal(earlier.querySelector('[data-reply-keep-add]').textContent, 'Add to Rice');
});

test('a receipt from another tab ends an add in progress; a double press sends once', async () => {
  const doc = fakeDoc();
  const calls = [];
  const conversation = addThread(doc);
  const options = {
    doc,
    win: {},
    fetchImpl: (url, init) => {
      calls.push(init);
      return new Promise(() => {});
    }
  };
  decorateWithNote(conversation, options);
  const latest = conversation.children[4];
  const add = latest.querySelector('[data-reply-keep-add]');
  add.fire('click');
  add.fire('click'); // the button is gone from the line: nothing more is sent
  assert.equal(calls.length, 1);
  decorateEntryReplies(conversation, {
    ...options,
    notes: [
      { ...CONVERSATION_NOTE, message_id: 'a1', kind: 'saved' },
      { ...CONVERSATION_NOTE, message_id: 'a3', kind: 'added', undo: true }
    ],
    conversationNote: CONVERSATION_NOTE
  });
  const line = latest.querySelector('[data-reply-keep]');
  assert.equal(line.dataset.replyKeepState, 'kept');
  assert.ok(calls[0].signal === undefined || calls[0].signal.aborted !== false);
  assert.deepEqual(addOutcome(0, null), {
    kind: 'failed',
    message: ADD_FAILED,
    conversationNote: undefined
  });
});

// The workspace page reloads its notes on note:created / note:updated
// (workspace-detail.js), so a reply's save, change, Undo or add shows in the
// workspace's Notes without a reload.
test('the page hears each save, change, Undo and add a reply makes, and nothing else', async () => {
  const doc = fakeDoc();
  const heard = [];
  const win = { EventBus: { emit: (name, data) => heard.push([name, data]) } };
  const conversation = addThread(doc);
  const answers = [
    // "Add to" on the latest reply.
    respond(200, {
      receipt: {
        message_id: 'a3',
        note_id: 'n1',
        name: 'Duck dinner for four',
        kind: 'added',
        undo: true
      },
      reply_notes: [{ ...CONVERSATION_NOTE, message_id: 'a3', kind: 'added', undo: true }],
      conversation_note: CONVERSATION_NOTE
    }),
    // Undo of that add.
    respond(200, {
      undone: { message_id: 'a3', note_id: 'n1', name: 'Duck dinner for four' },
      reply_notes: [],
      conversation_note: CONVERSATION_NOTE
    })
  ];
  const options = { doc, win, fetchImpl: () => answers.shift() };
  // A session read draws receipts but announces nothing: nothing changed.
  decorateWithNote(conversation, options);
  assert.deepEqual(heard, []);

  // A new reply whose turn created a note, and one whose turn changed it.
  decorateEntryReplies(conversation, {
    ...options,
    newNotes: [{ ...CONVERSATION_NOTE, message_id: 'a2', kind: 'saved' }]
  });
  decorateEntryReplies(conversation, {
    ...options,
    newNotes: [{ ...CONVERSATION_NOTE, message_id: 'a2', kind: 'updated', undo: true }]
  });
  // A new reply that saved nothing: no event.
  decorateEntryReplies(conversation, { ...options, offer: null });
  assert.deepEqual(
    heard.map(([name]) => name),
    ['note:created', 'note:updated']
  );

  const latest = conversation.children[4];
  latest.querySelector('[data-reply-keep-add]').fire('click');
  await settle();
  latest.querySelector('[data-reply-note-undo]').fire('click');
  await settle();
  assert.deepEqual(
    heard.map(([name]) => name),
    ['note:created', 'note:updated', 'note:updated', 'note:updated']
  );
  // No workspace is named, so the page beside the drawer reloads its own.
  assert.deepEqual(heard[0][1], {});

  // No bus on the page, or a listener that throws: the line still works.
  assert.doesNotThrow(() => announceNotesChanged({}, true));
  assert.doesNotThrow(() =>
    announceNotesChanged(
      {
        EventBus: {
          emit: () => {
            throw new Error('listener');
          }
        }
      },
      false
    )
  );
});
