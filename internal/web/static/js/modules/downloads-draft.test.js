import test from 'node:test';
import assert from 'node:assert/strict';
import { addressIn, draftText, editDraft } from './downloads-draft.js';

test('only one address the person typed is a recipient, never a name or a choice', () => {
  assert.equal(addressIn('email sarah@example.com for approval.'), 'sarah@example.com');
  assert.equal(
    addressIn('Send it to <Sarah.Lee+pay@mail.example.co.uk>'),
    'Sarah.Lee+pay@mail.example.co.uk'
  );
  for (const text of [
    'sarah@example.com, please approve',
    'sarah@example.com: ask for approval',
    'Read it and email Sarah at sarah@example.com',
    'forward this to my accountant, sarah@example.com',
    'Email Sarah (sarah@example.com) the total',
    'email sarah@example.com the bill from billing@example.org',
    'Reply to sarah@example.com, then write to sarah@example.com again'
  ])
    assert.equal(addressIn(text), 'sarah@example.com', text);
  for (const text of [
    '',
    'email Sarah for payment approval',
    'ask sarah@ or @sarah',
    'email sarah@localhost',
    'email sarah@example.com and bob@example.com',
    // An address the person named for another reason.
    'Email Sarah for approval of the bill from billing@northstar.example',
    'Email Sarah, not bob@old.example',
    'Ask whether to pay billing@northstar.example',
    'Tell Sarah about the invoice sent by billing@northstar.example'
  ])
    assert.equal(addressIn(text), '', text);
});

test('a copy is the fields as they stand, with no empty recipient', () => {
  const draft = { to: ' ', subject: ' Invoice 1042 ', message: 'Hi,\n\nThanks,' };
  assert.equal(draftText(draft), 'Subject: Invoice 1042\n\nHi,\n\nThanks,');
  assert.equal(
    draftText({ ...draft, to: 'sarah@example.com' }),
    'To: sarah@example.com\nSubject: Invoice 1042\n\nHi,\n\nThanks,'
  );
});

// Enough of a page to fill in, copy and leave a draft.
function page({ clipboard }) {
  const events = new EventTarget();
  const node = (tag, text = '') => ({
    tag,
    textContent: text,
    value: '',
    children: [],
    attributes: {},
    append(...more) {
      this.children.push(...more);
    },
    replaceChildren(...next) {
      this.children = next;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    focus() {
      page.focused = this;
    },
    select() {
      this.selectionStart = 0;
      this.selectionEnd = this.value.length;
    }
  });
  const page = {
    win: {
      navigator: { clipboard },
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events)
    },
    open: true,
    left: 0
  };
  let ask;
  page.footer = node('footer');
  page.panel = node('section');
  const screen = {
    panel: page.panel,
    footer: page.footer,
    current: () => page.open,
    guard: next => (ask = next),
    leave: () =>
      ask(() => {
        page.open = false;
        page.left++;
      })
  };
  editDraft(screen, {
    node,
    button: (label, onclick) => Object.assign(node('button', label), { onclick }),
    to: '',
    draft: { subject: 'Invoice', message: 'Hi,' },
    win: page.win
  });
  const all = el => [el, ...el.children.flatMap(all)];
  page.button = label => all(page.footer).find(el => el.textContent === label);
  page.field = label => all(page.panel).find(el => el.textContent === label).children[0];
  page.leave = screen.leave;
  page.unload = () => !events.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  return page;
}

test('an edited draft is never lost without a word', async () => {
  const copies = [];
  const draft = page({ clipboard: { writeText: async text => void copies.push(text) } });
  draft.field('Message').value = 'Hi Sarah,';
  assert.equal(draft.unload(), true);
  draft.leave();
  draft.leave(); // pressing again does not answer the question
  assert.equal(draft.left, 0);
  assert.ok(draft.button('Your changes are not copied or saved.'));
  draft.button('Keep editing').onclick();
  assert.equal(draft.field('Message').value, 'Hi Sarah,');
  await draft.button('Copy draft').onclick();
  assert.deepEqual(copies, ['Subject: Invoice\n\nHi Sarah,']);
  assert.equal(draft.unload(), false);
  draft.leave();
  assert.equal(draft.left, 1);
});

test('an untouched draft, or one the person gives up, is left at once', () => {
  const untouched = page({ clipboard: {} });
  untouched.leave();
  assert.equal(untouched.left, 1);
  const given = page({ clipboard: {} });
  given.field('To').value = 'sarah@example.com';
  given.leave();
  given.button('Leave without them').onclick();
  assert.equal(given.left, 1);
  assert.equal(given.unload(), false);
});

test('a refused clipboard leaves the whole draft selected, and edited until it is copied', async () => {
  const draft = page({ clipboard: undefined });
  draft.field('Subject').value = 'Approval';
  await draft.button('Copy draft').onclick();
  const whole = draft.field('Your browser didn’t allow the copy. Press ⌘C to copy this text.');
  assert.equal(whole.value, 'Subject: Approval\n\nHi,');
  assert.equal(draft.focused, whole);
  draft.leave();
  assert.equal(draft.left, 0);
  draft.button('Keep editing').onclick();
  whole.select();
  whole.oncopy();
  await new Promise(done => setTimeout(done));
  draft.leave();
  assert.equal(draft.left, 1);
});
