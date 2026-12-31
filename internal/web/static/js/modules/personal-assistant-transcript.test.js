import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTranscript,
  replyViewportTop,
  survivingAnchor
} from './personal-assistant-transcript.js';

function fixture(heights = [100, 100]) {
  const frames = new Map();
  let id = 0;
  let prefix = 0;
  let open = true;
  const doc = { activeElement: null };
  const listeners = new Map();
  const events = name => ({
    addEventListener(type, fn) {
      listeners.set(`${name}:${type}`, fn);
    },
    removeEventListener(type) {
      listeners.delete(`${name}:${type}`);
    }
  });
  const pane = {
    ...events('pane'),
    scrollTop: 0,
    clientHeight: 300,
    offsetHeight: 300,
    contains: row => transcript.contains(row) || transcript.contains(row?.ownerRow),
    get scrollHeight() {
      return prefix + transcript.children.reduce((sum, row) => sum + row.height, 0);
    },
    getBoundingClientRect: () => ({ top: 50, bottom: 350, height: 300 })
  };
  const transcript = {
    children: [],
    ownerDocument: doc,
    contains: row => transcript.children.includes(row),
    append(row) {
      transcript.children.push(row);
    }
  };
  const row = (height = 100, role = 'assistant') => ({
    dataset: { messageRole: role },
    height,
    getBoundingClientRect() {
      const top =
        50 +
        prefix +
        transcript.children
          .slice(0, transcript.children.indexOf(this))
          .reduce((sum, row) => sum + row.height, 0) -
        pane.scrollTop;
      return { top, bottom: top + this.height, height: this.height };
    },
    remove() {
      transcript.children.splice(transcript.children.indexOf(this), 1);
    },
    setAttribute() {},
    focus() {
      doc.activeElement = this;
    }
  });
  doc.createElement = () => row(30, 'pending');
  heights.forEach(height => transcript.append(row(height)));
  const jump = { ...events('jump'), hidden: true, ownerDocument: doc };
  const announce = { textContent: '' };
  const owner = createTranscript({
    pane,
    transcript,
    jump,
    announce,
    frame(fn) {
      frames.set(++id, fn);
      return id;
    },
    cancel: key => frames.delete(key),
    isOpen: () => open
  });
  return {
    owner,
    pane,
    transcript,
    jump,
    announce,
    doc,
    row,
    listeners,
    prefix(value) {
      prefix = value;
    },
    open(value) {
      open = value;
    },
    flush() {
      for (let i = 0; frames.size && i < 20; i++) {
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach(fn => fn());
      }
      assert.equal(frames.size, 0);
    },
    scroll(top) {
      listeners.get('pane:wheel')();
      pane.scrollTop = top;
      listeners.get('pane:scroll')();
    },
    click() {
      doc.activeElement = jump;
      listeners.get('jump:click')();
    }
  };
}

test('short reply follows the batch; long reply reveals its beginning, not its last paragraph', () => {
  assert.equal(replyViewportTop({ top: 250, height: 100, viewportHeight: 300, bottom: 50 }), 50);
  assert.equal(replyViewportTop({ top: 250, height: 1000, viewportHeight: 300, bottom: 950 }), 242);
  const f = fixture();
  f.owner.send();
  f.owner.prepareAppend();
  const short = f.row(100);
  f.transcript.append(short);
  f.owner.reply(short);
  f.flush();
  assert.equal(f.pane.scrollTop, 0);
  f.owner.send();
  f.owner.prepareAppend();
  const long = f.row(1000);
  f.transcript.append(long);
  f.owner.reply(long);
  f.flush();
  assert.equal(f.pane.scrollTop, 292);
  assert.equal(f.jump.hidden, true);
  // Late cards before that answer preserve the readable beginning.
  f.owner.beforeChange();
  f.transcript.children[0].height += 150;
  f.owner.changed();
  f.flush();
  assert.equal(f.pane.scrollTop, 442);
  assert.equal(f.doc.activeElement, null);
});

test('intentional scroll-away preserves a row/offset and focus; only a reply becomes unread', () => {
  const f = fixture(Array(8).fill(100));
  f.owner.send();
  f.flush();
  assert.equal(f.pane.scrollTop, 500);
  f.scroll(25);
  const input = {};
  f.doc.activeElement = input;
  f.owner.beforeChange();
  const answer = f.row();
  f.transcript.append(answer);
  f.owner.reply(answer);
  f.flush();
  assert.equal(f.pane.scrollTop, 25);
  assert.equal(f.jump.hidden, false);
  assert.equal(f.announce.textContent, 'New reply available.');
  assert.equal(f.doc.activeElement, input);
  // Independent metadata/Today reflow has no new unread identity.
  f.prefix(150);
  f.owner.changed();
  f.flush();
  assert.equal(f.pane.scrollTop, 175);
  assert.equal(f.jump.hidden, false);
  f.click();
  assert.equal(f.jump.hidden, true);
  assert.equal(f.doc.activeElement, answer);
  assert.equal(f.pane.scrollTop, 750);
});

test('a card tapped in the thread can shrink without losing sight of what follows it', () => {
  const f = fixture(Array(8).fill(100));
  f.owner.send();
  f.flush();
  assert.equal(f.pane.scrollTop, 500);
  // The tap, then the card without its buttons: the browser clamps the pane.
  f.listeners.get('pane:pointerdown')();
  f.transcript.children.at(-1).height = 20;
  f.owner.send();
  f.pane.scrollTop = 420;
  const next = f.row(200);
  f.transcript.append(next);
  f.owner.reply(next);
  f.listeners.get('pane:scroll')();
  f.flush();
  assert.equal(f.pane.scrollTop, 620);
  assert.equal(f.jump.hidden, true);
});

test('native setup focus while waiting preserves its within-row offset through metadata reflow', () => {
  const f = fixture(Array(8).fill(100));
  f.owner.send();
  f.flush();
  const ownerRow = f.transcript.children[6];
  let inset = 20;
  const control = {
    ownerRow,
    closest: () => ({}),
    getBoundingClientRect() {
      const top = ownerRow.getBoundingClientRect().top + inset;
      return { top, bottom: top + 30, height: 30 };
    }
  };
  f.doc.activeElement = control;
  f.listeners.get('pane:focusin')({ target: control });
  const position = control.getBoundingClientRect().top;
  f.owner.beforeChange();
  inset += 50;
  ownerRow.height += 50;
  const answer = f.row();
  f.transcript.append(answer);
  f.owner.reply(answer);
  f.flush();
  assert.equal(control.getBoundingClientRect().top, position);
  assert.equal(f.doc.activeElement, control);
  assert.equal(f.jump.hidden, false);
});

test('history trimming uses a surviving neighbour, not a removed anchor or a bottom snap', () => {
  const a = {},
    b = {};
  assert.equal(survivingAnchor([{ row: a }, { row: b }], row => row === b).row, b);
  const f = fixture(Array(8).fill(100));
  f.owner.send();
  f.flush();
  f.scroll(125);
  const neighbour = f.transcript.children[2];
  const offset = neighbour.getBoundingClientRect().top;
  f.owner.beforeChange();
  f.transcript.children[1].remove();
  f.owner.changed();
  f.flush();
  assert.equal(neighbour.getBoundingClientRect().top, offset);
  assert.equal(f.jump.hidden, true);
});

test('hydration reveals newest exchange once; close/reopen preserves intentional reading', () => {
  const f = fixture();
  f.owner.reset();
  f.owner.beginHydration();
  f.owner.prepareAppend();
  const answer = f.row(1000);
  f.transcript.append(answer);
  f.owner.reply(answer);
  f.owner.endHydration();
  f.flush();
  assert.equal(f.pane.scrollTop, 192);
  assert.equal(f.jump.hidden, true);
  f.scroll(40);
  f.open(false);
  f.owner.closed();
  f.flush();
  f.open(true);
  f.owner.opened();
  f.flush();
  assert.equal(f.pane.scrollTop, 40);
});

test('a fresh drawer reveals saved setup recovery once, never overriding later reading', () => {
  const f = fixture([20]);
  f.transcript.children[0].dataset.messageRole = ''; // the empty-thread placeholder is not a reply
  f.prefix(880);
  const attention = { getBoundingClientRect: () => ({ top: 130 - f.pane.scrollTop, height: 650 }) };
  f.pane.querySelector = () => attention;
  f.pane.scrollTop = 600;
  f.owner.opened();
  f.flush();
  assert.equal(f.pane.scrollTop, 72);
  f.scroll(300);
  f.owner.changed();
  f.flush();
  assert.equal(f.pane.scrollTop, 300);
  f.scroll(600);
  f.owner.changed();
  f.flush();
  assert.equal(f.pane.scrollTop, 600);
  assert.equal(f.doc.activeElement, null);
});

test('a fresh drawer shows the first-visit greeting from its top, each time it appears; replies follow again once it is gone', () => {
  const f = fixture([20]);
  f.transcript.children[0].dataset.messageRole = ''; // the empty-thread placeholder is not a reply
  f.prefix(600); // the greeting card and what is above it are taller than the pane
  let shown = true;
  const greeting = { getBoundingClientRect: () => ({ top: 90 - f.pane.scrollTop, height: 435 }) };
  f.pane.querySelector = selector =>
    selector.includes('personalAssistantHQGreeting') && shown ? greeting : null;
  // A drawer opens pinned to the end of its content: that would clip the top.
  f.pane.scrollTop = 320;
  f.owner.opened();
  f.flush();
  assert.equal(f.pane.scrollTop, 0, 'from the top, so its heading and author are visible');
  assert.equal(f.doc.activeElement, null, 'scrolling never takes focus');

  // The person reads on: a later change does not snap them back, either way.
  f.scroll(150);
  f.owner.changed();
  f.flush();
  assert.equal(f.pane.scrollTop, 150);

  // They send a message: the greeting goes, and the reply is followed again.
  shown = false;
  f.transcript.append(f.row(100, 'user'));
  f.owner.changed();
  f.flush();
  assert.equal(f.pane.scrollTop, 420, 'back to following the end of the conversation');

  // A new empty conversation brings the greeting back: from its top again.
  f.transcript.children.pop();
  shown = true;
  f.owner.changed();
  f.flush();
  assert.equal(f.pane.scrollTop, 0);
});

test('without a greeting a fresh drawer still pins to the end', () => {
  const f = fixture([20]);
  f.transcript.children[0].dataset.messageRole = '';
  f.prefix(600);
  f.pane.querySelector = () => null;
  f.pane.scrollTop = 0;
  f.owner.opened();
  f.flush();
  assert.equal(f.pane.scrollTop, 320);
});

test('hydration reveals the current folder review, but a later reply still wins', () => {
  const f = fixture([100, 650]);
  const row = f.transcript.children[1];
  row.dataset.messageRole = 'folder_context';
  const review = {
    ownerRow: row,
    getBoundingClientRect() {
      const bounds = row.getBoundingClientRect();
      return { top: bounds.top + 80, bottom: bounds.bottom, height: 570 };
    }
  };
  row.contains = node => node === review;
  f.transcript.querySelector = () => review;
  f.transcript.contains = node => f.transcript.children.includes(node) || node === review;
  const focus = {};
  f.doc.activeElement = focus;
  f.owner.beginHydration();
  f.owner.endHydration();
  f.flush();
  assert.equal(f.pane.scrollTop, 172);
  assert.equal(f.doc.activeElement, focus);
  const later = f.row(100);
  f.owner.beginHydration();
  f.transcript.append(later);
  f.owner.endHydration();
  f.flush();
  assert.ok(later.getBoundingClientRect().bottom <= f.pane.getBoundingClientRect().bottom);
  assert.equal(f.doc.activeElement, focus);
});

test('explicit local choice navigation reveals its control beginning without changing focus', () => {
  const f = fixture([80, 80, 280]);
  f.owner.revealControl(f.transcript.children[1], true);
  assert.equal(
    f.transcript.children[1].getBoundingClientRect().top - f.pane.getBoundingClientRect().top,
    8
  );
  assert.equal(f.doc.activeElement, null);
});

test('resize recovery reveals the beginning of an oversized focused review, never its tail', () => {
  const f = fixture([80, 900]);
  const review = f.transcript.children[1];
  f.owner.revealControl(review);
  assert.equal(review.getBoundingClientRect().top - f.pane.getBoundingClientRect().top, 8);
  assert.equal(f.doc.activeElement, null);
  f.scroll(400);
  f.owner.revealControl(review);
  assert.equal(review.getBoundingClientRect().top - f.pane.getBoundingClientRect().top, 8);
});

test('revealing an unread target never hides its focused jump control or steals focus', () => {
  const f = fixture(Array(8).fill(100));
  f.owner.send();
  f.flush();
  f.scroll(25);
  const answer = f.row();
  f.owner.prepareAppend();
  f.transcript.append(answer);
  f.owner.reply(answer);
  f.flush();
  f.doc.activeElement = f.jump;
  f.scroll(600);
  assert.equal(f.jump.hidden, false);
  assert.equal(f.doc.activeElement, f.jump);
  f.doc.activeElement = {};
  f.listeners.get('jump:blur')();
  assert.equal(f.jump.hidden, true);
  assert.equal(f.announce.textContent, '');
});

test('one pending row is retired before answer; reset/teardown cancel old callbacks', () => {
  const f = fixture();
  f.owner.pendingReply(true);
  f.owner.pendingReply(true);
  f.flush();
  assert.equal(f.transcript.children.filter(row => 'pendingReply' in row.dataset).length, 1);
  f.owner.prepareAppend();
  assert.equal(f.transcript.children.length, 2);
  const answer = f.row(1000);
  f.transcript.append(answer);
  f.owner.reply(answer);
  f.owner.reset();
  f.transcript.children = [];
  f.owner.reply(answer); // a disconnected callback from the previous thread
  f.flush();
  assert.equal(f.jump.hidden, true);
  assert.equal(f.pane.scrollTop, 0);
  f.owner.dispose();
  assert.equal(f.listeners.size, 0);
});
