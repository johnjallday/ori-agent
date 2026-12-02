import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  WORKSPACE_NOTES_STATION,
  WorkspaceNotesPanel,
  notesSnapshot,
  notesStationState,
  noteTitle
} from './workspace-notes-station.js';

// ---- a small element tree: enough of the DOM for the panel's own code -------

function makeDoc() {
  const doc = { activeElement: null };
  class Node {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.className = '';
      this.ownText = '';
      this.type = '';
      this.hidden = false;
      this.checked = false;
      this.attributes = {};
      this.childNodes = [];
      this.parentNode = null;
      this.listeners = {};
    }
    get textContent() {
      return this.ownText + this.childNodes.map(child => child.textContent).join('');
    }
    set textContent(value) {
      this.childNodes = [];
      this.ownText = String(value);
    }
    get isConnected() {
      let node = this;
      while (node.parentNode) node = node.parentNode;
      return node === doc.body;
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    }
    getAttribute(name) {
      return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
    }
    hasAttribute(name) {
      return Object.hasOwn(this.attributes, name);
    }
    append(...nodes) {
      for (let node of nodes) {
        if (typeof node === 'string') {
          const text = new Node('#text');
          text.ownText = node;
          node = text;
        }
        node.parentNode = this;
        this.childNodes.push(node);
      }
    }
    appendChild(node) {
      this.append(node);
      return node;
    }
    replaceChildren(...nodes) {
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = [];
      this.ownText = '';
      this.append(...nodes);
    }
    contains(node) {
      for (let n = node; n; n = n.parentNode) if (n === this) return true;
      return false;
    }
    closest(selector) {
      const tag = selector.toUpperCase();
      for (let n = this; n; n = n.parentNode) if (n.tagName === tag) return n;
      return null;
    }
    querySelectorAll(selector) {
      const attr = /^\[([^\]]+)\]$/.exec(selector)?.[1];
      const found = [];
      const walk = node => {
        for (const child of node.childNodes) {
          if (attr && child.hasAttribute(attr)) found.push(child);
          walk(child);
        }
      };
      walk(this);
      return found;
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    dispatch(type, target = this) {
      for (let n = target; n; n = n.parentNode)
        for (const fn of n.listeners[type] || []) fn({ type, target });
    }
    focus() {
      doc.activeElement = this;
    }
  }
  doc.createElement = tag => new Node(tag);
  doc.body = new Node('body');
  return doc;
}

const find = (root, attr, value) =>
  root
    .querySelectorAll(`[${attr}]`)
    .find(node => value === undefined || node.getAttribute(attr) === value);

function mountPanel(snapshot) {
  const doc = makeDoc();
  const calls = [];
  const state = { snapshot };
  const panel = new WorkspaceNotesPanel({
    doc,
    doors: {
      snapshot: () => state.snapshot,
      newNote: trigger => calls.push(['new', trigger]),
      editNote: (id, trigger) => calls.push(['edit', id, trigger]),
      copyNotes: async ids => calls.push(['copy', ids]),
      deleteNotes: async ids => {
        calls.push(['delete', ids]);
        state.snapshot = {
          status: 'ready',
          notes: state.snapshot.notes.filter(note => !ids.includes(String(note.id)))
        };
      },
      retry: () => calls.push(['retry']),
      openInFiles: trigger => calls.push(['files', trigger])
    }
  });
  const root = panel.ensureRoot();
  doc.body.append(root);
  return { doc, panel, root, calls, state };
}

const notes = [
  {
    id: 'n1',
    name: 'Track list',
    content: '# Track list\n1. Intro',
    updated_at: '2026-12-01T10:00:00Z'
  },
  { id: 'n2', name: '', preview: 'Mix notes for the bridge' }
];

test('the snapshot waits for this workspace’s notes and never calls a failed read empty', () => {
  assert.equal(WORKSPACE_NOTES_STATION, 'workspace-notes');
  assert.deepEqual(notesSnapshot(null, 'ws'), { status: 'loading', notes: [] });
  assert.equal(notesSnapshot({ notes: [], notesLoadedFor: 'other' }, 'ws').status, 'loading');
  assert.equal(
    notesSnapshot({ notes: [], notesLoadedFor: 'ws', notesLoadFailed: true }, 'ws').status,
    'failed'
  );
  assert.deepEqual(notesSnapshot({ notes, notesLoadedFor: 'ws' }, 'ws'), {
    status: 'ready',
    notes
  });
});

test('the building reads the count, says when it is reading and when it failed', () => {
  assert.equal(notesStationState({ status: 'loading', notes: [] }).tone, 'loading');
  assert.deepEqual(notesStationState({ status: 'failed', notes: [] }), {
    value: 'Unavailable',
    description: 'notes could not be read',
    tone: 'degraded'
  });
  assert.deepEqual(notesStationState({ status: 'ready', notes: [] }), {
    value: 'No notes yet',
    description: 'No notes yet'
  });
  assert.equal(notesStationState({ status: 'ready', notes }).description, '2 notes');
  assert.equal(notesStationState({ status: 'ready', notes: [notes[0]] }).value, '1 note');
});

test('each note is a row: pick it, or press its title to edit it', () => {
  const { root, calls } = mountPanel({ status: 'ready', notes });
  assert.equal(noteTitle(notes[1]), 'Untitled note');
  const edits = root.querySelectorAll('[data-note-edit]');
  assert.deepEqual(
    edits.map(node => node.getAttribute('aria-label')),
    ['Edit Track list', 'Edit Untitled note']
  );
  assert.match(edits[0].textContent, /Track list.*Track list 1\. Intro/);
  assert.match(edits[1].textContent, /Mix notes for the bridge/);
  edits[0].dispatch('click');
  assert.deepEqual(calls[0].slice(0, 2), ['edit', 'n1']);
  find(root, 'data-notes-new').dispatch('click');
  assert.equal(calls[1][0], 'new');
  find(root, 'data-notes-files').dispatch('click');
  assert.equal(calls[2][0], 'files');
});

test('picking notes offers Copy and Delete for exactly those notes', async () => {
  const { root, calls, panel } = mountPanel({ status: 'ready', notes });
  const copy = find(root, 'data-notes-copy');
  const del = find(root, 'data-notes-delete');
  assert.ok(copy.hidden && del.hidden, 'nothing picked, nothing to copy or delete');
  for (const id of ['n1', 'n2']) {
    const box = find(root, 'data-note-pick', id);
    box.checked = true;
    box.dispatch('change');
  }
  assert.equal(copy.hidden, false);
  assert.equal(copy.textContent, 'Copy 2 notes');
  assert.equal(del.textContent, 'Delete 2 notes…');
  copy.dispatch('click');
  assert.deepEqual(calls.at(-1), ['copy', ['n1', 'n2']]);
  del.dispatch('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), ['delete', ['n1', 'n2']]);
  // Deleted notes are gone from the list and from what is picked.
  assert.equal(root.querySelectorAll('[data-note-edit]').length, 0);
  assert.ok(del.hidden);
  assert.match(panel.status.textContent, /No notes yet/);
});

test('reading, failed and empty are three different things', () => {
  const { root, panel, state, calls } = mountPanel({ status: 'loading', notes: [] });
  assert.equal(panel.status.textContent, 'Reading notes…');
  assert.equal(panel.count.textContent, '—');
  state.snapshot = { status: 'failed', notes: [] };
  panel.render();
  assert.match(panel.status.textContent, /could not be read/);
  find(root, 'data-notes-retry').dispatch('click');
  assert.deepEqual(calls.at(-1), ['retry']);
  state.snapshot = { status: 'ready', notes: [] };
  panel.render();
  assert.equal(panel.status.textContent, 'No notes yet.');
  assert.equal(panel.count.textContent, '0');
});

test('a repaint keeps what was picked and where focus was', () => {
  const { doc, root, panel } = mountPanel({ status: 'ready', notes });
  const box = find(root, 'data-note-pick', 'n2');
  box.checked = true;
  box.dispatch('change');
  find(root, 'data-note-edit', 'n2').focus();
  panel.render();
  assert.equal(find(root, 'data-note-pick', 'n2').checked, true);
  assert.equal(doc.activeElement, find(root, 'data-note-edit', 'n2'));
  // Opening again starts with nothing picked.
  panel.open();
  assert.equal(find(root, 'data-note-pick', 'n2').checked, false);
});
