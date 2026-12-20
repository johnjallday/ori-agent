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
function page({ clipboard, sending }) {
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
    draft: (page.draft = { subject: 'Invoice', message: 'Hi,' }),
    sending,
    win: page.win
  });
  const all = el => [el, ...el.children.flatMap(all)];
  page.all = () => all(page.panel);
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

test('the original is attached only when the person ticks it, and never past Gmail’s limit', async () => {
  const file = { size: '248 KiB', bytes: 248000 };
  const from = { from: { name: 'Jamie Lee', address: 'jamie@example.com' }, max_file_bytes: 25e6 };
  let reviewed;
  const small = page({
    clipboard: {},
    sending: { from, file, review: d => (reviewed = { ...d }) }
  });
  await new Promise(go => setTimeout(go));
  const box = small.all().find(el => el.type === 'checkbox');
  assert.equal(box.checked, false);
  assert.ok(small.all().some(el => el.textContent === 'Attach original · 248 KiB'));
  assert.ok(small.all().some(el => el.textContent === 'From Jamie Lee <jamie@example.com>'));
  small.field('To').value = 'sarah@example.com';
  box.checked = true;
  box.onchange();
  small.button('Review email').onclick();
  assert.equal(reviewed.attach, true);
  assert.equal(reviewed.to, 'sarah@example.com');

  const big = page({
    clipboard: {},
    sending: { from, file: { size: '24.8 MiB', bytes: 26e6 }, review() {} }
  });
  big.draft.attach = true;
  await new Promise(go => setTimeout(go));
  const off = big.all().find(el => el.type === 'checkbox');
  assert.equal(off.disabled, true);
  assert.equal(big.draft.attach, false);
  // One unit for both, as the file's own size is shown.
  const said = 'Gmail sends attachments up to 23.8 MiB. This file is 24.8 MiB.';
  assert.ok(big.all().some(el => el.textContent === said));
  const edge = page({
    clipboard: {},
    sending: { from, file: { size: '23.8 MiB', bytes: 25e6 + 1 }, review() {} }
  });
  await new Promise(go => setTimeout(go));
  assert.ok(
    edge.all().some(el => el.textContent.endsWith('23.8 MiB, and this file is just over that.'))
  );
});

test('without a way to send, the draft says why and Copy is the one thing to do', async () => {
  let why;
  const draft = page({
    clipboard: {},
    sending: {
      from: { unavailable: { reason: 'no_hq', message: 'There is no Personal HQ.' } },
      review() {},
      cannot: (_panel, unavailable) => (why = unavailable.message)
    }
  });
  await new Promise(go => setTimeout(go));
  assert.equal(why, 'There is no Personal HQ.');
  assert.equal(draft.button('Review email'), undefined);
  assert.equal(draft.button('Copy draft').className, 'dm-primary');
  // Keep editing brings back the same choices, still without Review email.
  draft.field('Message').value = 'Changed';
  draft.leave();
  draft.button('Keep editing').onclick();
  assert.equal(draft.button('Review email'), undefined);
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
