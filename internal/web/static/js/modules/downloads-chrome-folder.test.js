import test from 'node:test';
import assert from 'node:assert/strict';
import { chromeFolder, folderWords } from './downloads-chrome-folder.js';

const FOLDER = '/data/downloads-for-ori-chrome-extension';

function element(tag, text = '', className = '') {
  const attributes = {};
  return {
    tag,
    textContent: text,
    className,
    children: [],
    dataset: {},
    classList: { add() {} },
    append(...items) {
      this.children.push(...items);
    },
    setAttribute: (name, value) => (attributes[name] = value),
    removeAttribute: name => delete attributes[name],
    getAttribute: name => attributes[name]
  };
}

function piece(request) {
  const presses = [];
  const button = (label, action) => {
    const made = element('button', label);
    presses.push(Object.assign(made, { action }));
    return made;
  };
  const made = chromeFolder({ node: element, button }, request);
  const [press, status, where] = made.box.children;
  return { ...made, press, status, where, path: where.children[0], copy: presses[1] };
}

const settled = () => new Promise(resolve => setImmediate(resolve));

test('Finder is named as showing the folder only when it did', () => {
  assert.match(folderWords({ shown: true }), /Finder shows the folder/);
  const quiet = folderWords({ shown: false });
  assert.match(quiet, /Finder didn’t show it/);
  assert.match(quiet, /⌘⇧G.*⌘↑/, 'pasting a path opens the folder; dragging needs the one above');
});

test('the path shows once the folder is there, on this visit and later ones', async () => {
  const asked = [];
  const room = piece(async path => {
    asked.push(path);
    return { folder: FOLDER, shown: true };
  });
  assert.equal(room.where.hidden, true);
  assert.equal(room.press.textContent, 'Get Downloads for Ori');
  assert.deepEqual(asked, [], 'showing the piece asks for nothing');
  room.press.action();
  await settled();
  assert.deepEqual(asked, ['/folder']);
  assert.equal(room.path.textContent, FOLDER);
  assert.equal(room.where.hidden, false);
  assert.equal(room.press.textContent, 'Show the folder in Finder');

  const later = piece(async () => assert.fail('nothing was pressed'));
  later.set(FOLDER);
  assert.equal(later.path.textContent, FOLDER);
  assert.equal(later.where.hidden, false);
  later.set(undefined);
  assert.equal(later.where.hidden, true, 'a folder that is gone or not whole');
});

test('a refusal is said and shows no path', async () => {
  for (const [error, words] of [
    [Object.assign(new Error('Something is in the way.'), { status: 409 }), /in the way/],
    [new TypeError('fetch failed'), /Couldn’t reach Ori/]
  ]) {
    const room = piece(async () => {
      throw error;
    });
    room.press.action();
    await settled();
    assert.match(room.status.textContent, words);
    assert.equal(room.where.hidden, true);
    assert.equal(room.press.getAttribute('aria-disabled'), undefined, 'it can be pressed again');
  }
});

test('a refusal takes away a path shown before it, and outlasts the next status', async () => {
  const room = piece(async () => {
    throw Object.assign(new Error('Something is in the way.'), { status: 409 });
  });
  room.set(FOLDER);
  room.press.action();
  await settled();
  assert.equal(room.where.hidden, true);
  for (const folder of ['', FOLDER]) {
    room.set(folder);
    assert.match(room.status.textContent, /in the way/);
  }
  assert.equal(room.where.hidden, false, 'a folder that is whole after all is shown');
});

test('an answer from before the press does not undo it', async () => {
  let finish;
  const room = piece(() => new Promise(resolve => (finish = resolve)));
  const before = room.turn();
  room.press.action();
  room.press.action(); // a second press while the first runs is the same press
  const during = room.turn();
  room.set('', before);
  finish({ folder: FOLDER, shown: false });
  await settled();
  room.set('', before);
  room.set('', during);
  assert.equal(room.path.textContent, FOLDER);
  assert.match(room.status.textContent, /Finder didn’t show it/);
  room.set(FOLDER);
  assert.match(room.status.textContent, /Finder didn’t show it/, 'the same folder keeps the words');
  room.set('');
  assert.equal(room.where.hidden, true);
  assert.equal(room.status.textContent, '');
});
