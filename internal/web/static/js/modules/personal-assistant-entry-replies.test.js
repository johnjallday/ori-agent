import test from 'node:test';
import assert from 'node:assert/strict';

import {
  KEEP_LABEL,
  NAME_REQUIRED,
  SAVE_FAILED,
  SAVE_UNCONFIRMED,
  decorateEntryReplies,
  defaultNoteName,
  isStructuredReply,
  keepOutcome,
  keepableRow,
  plainLine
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

function respond(status, body) {
  return Promise.resolve({ status, ok: status >= 200 && status < 300, json: async () => body });
}

test('the latest reply says Keep as a note; earlier replies get the icon alone', () => {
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
  assert.equal(earlier.getAttribute('aria-label'), KEEP_LABEL);
  assert.match(earlier.className, /--icon/);
  assert.equal(now.getAttribute('aria-label'), null);
  assert.equal(now.textContent, KEEP_LABEL);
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
  assert.equal(next.querySelector('[data-reply-keep-open]').textContent, KEEP_LABEL);
});

test('Keep opens a filled, selected name field; Escape and Cancel save nothing and return focus', () => {
  const doc = fakeDoc();
  const calls = [];
  const conversation = thread(doc, [{ id: 'a1', text: MENU, author: 'Duck Course Manager' }]);
  decorateEntryReplies(conversation, {
    doc,
    win: {},
    fetchImpl: (...args) => (calls.push(args), respond(500, null))
  });
  const row = conversation.children[0];
  row.querySelector('[data-reply-keep-open]').fire('click');
  const line = row.querySelector('[data-reply-keep]');
  assert.equal(line.dataset.replyKeepState, 'naming');
  const input = doc.activeElement;
  assert.equal(input.tagName, 'INPUT');
  assert.equal(input.value, 'This looks like a good three-course duck dinner for four');
  assert.equal(input.selected, true);
  assert.equal(input.getAttribute('aria-label'), 'Note name');

  const escape = line.children[0].fire('keydown', { key: 'Escape' });
  assert.ok(escape.defaultPrevented && escape.propagationStopped, 'Escape never closes the drawer');
  assert.equal(line.dataset.replyKeepState, 'control');
  assert.equal(doc.activeElement, row.querySelector('[data-reply-keep-open]'));

  row.querySelector('[data-reply-keep-open]').fire('click');
  const cancel = line.children[0].children.find(node => node.textContent === 'Cancel');
  cancel.fire('click');
  assert.equal(line.dataset.replyKeepState, 'control');
  assert.equal(doc.activeElement, row.querySelector('[data-reply-keep-open]'));
  assert.equal(calls.length, 0, 'nothing was sent');
});

test('an empty name is refused beside the field and nothing is sent', async () => {
  const doc = fakeDoc();
  const calls = [];
  const conversation = thread(doc, [{ id: 'a1', text: MENU }]);
  decorateEntryReplies(conversation, {
    doc,
    win: {},
    fetchImpl: (...args) => (calls.push(args), respond(201, {}))
  });
  conversation.children[0].querySelector('[data-reply-keep-open]').fire('click');
  const form = conversation.children[0].querySelector('[data-reply-keep]').children[0];
  form.children[0].value = '   ';
  form.fire('submit');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 0);
  assert.equal(form.children[3].textContent, NAME_REQUIRED);
  assert.equal(doc.activeElement, form.children[0]);
  // The field says it is invalid and points at the sentence that says why.
  assert.equal(form.children[0].getAttribute('aria-invalid'), 'true');
  assert.equal(form.children[0].getAttribute('aria-describedby'), form.children[3].id);
});

test('Enter saves by id and name only; the receipt links the note and takes focus', async () => {
  const doc = fakeDoc();
  const calls = [];
  const conversation = thread(doc, [{ id: 'msg-1', session: 'sess-9', text: MENU }]);
  const win = { crypto: { randomUUID: () => 'op-fixed' } };
  decorateEntryReplies(conversation, {
    doc,
    win,
    fetchImpl: (...args) => {
      calls.push(args);
      return respond(201, {
        receipt: {
          message_id: 'msg-1',
          note_id: 'note-1',
          name: 'Menu',
          href: '/notes/note-1',
          created: true
        }
      });
    }
  });
  conversation.children[0].querySelector('[data-reply-keep-open]').fire('click');
  const form = conversation.children[0].querySelector('[data-reply-keep]').children[0];
  form.children[0].value = '  Menu ';
  form.fire('submit');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  const [url, init] = calls[0];
  assert.equal(url, '/api/sessions/sess-9/reply-notes');
  assert.equal(init.method, 'POST');
  // The browser never sends the reply's text or a workspace.
  assert.deepEqual(JSON.parse(init.body), {
    message_id: 'msg-1',
    name: 'Menu',
    operation_id: 'op-fixed'
  });
  const line = conversation.children[0].querySelector('[data-reply-keep]');
  assert.equal(line.dataset.replyKeepState, 'kept');
  assert.equal(line.textContent, 'Kept as a note: Menu');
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
  const bodies = [];
  const answers = [respond(503, { error: 'note_save_failed', message: SAVE_FAILED })];
  const conversation = thread(doc, [{ id: 'msg-1', text: MENU }]);
  let ops = 0;
  decorateEntryReplies(conversation, {
    doc,
    win: { crypto: { randomUUID: () => `op-${++ops}` } },
    fetchImpl: (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return (
        answers.shift() ||
        respond(200, { receipt: { note_id: 'note-1', name: 'Typed', href: '/notes/note-1' } })
      );
    }
  });
  conversation.children[0].querySelector('[data-reply-keep-open]').fire('click');
  const form = conversation.children[0].querySelector('[data-reply-keep]').children[0];
  form.children[0].value = 'Typed';
  form.fire('submit');
  await new Promise(resolve => setImmediate(resolve));
  const problem = form.children[3];
  assert.match(problem.textContent, /The note could not be saved\. Nothing was saved\./);
  assert.equal(form.children[0].value, 'Typed');
  const again = problem.children.find(node => node.textContent === 'Try again');
  again.fire('click');
  await new Promise(resolve => setImmediate(resolve));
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
  assert.equal(line.textContent, 'Kept as a note: Renamed menu');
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
