import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADD_FILES_LABEL,
  AddFilesDialog,
  addDialogBodyHTML,
  addedWhere,
  addFilesButtonHTML
} from './workspace-add-dialog.js';
import { OverlayCoordinator } from './workspace-overlay-coordinator.js';

test('the door is an icon whose name and tooltip are the same words', () => {
  const html = addFilesButtonHTML();
  assert.equal(ADD_FILES_LABEL, 'Add files or a folder');
  assert.match(html, /^<button type="button"/);
  assert.match(html, /aria-label="Add files or a folder" title="Add files or a folder"/);
  assert.match(html, /aria-haspopup="dialog"/);
  // No visible words: only the icon, which is hidden from assistive tech.
  assert.equal(html.replace(/<[^>]+>/g, '').trim(), '');
  assert.match(html, /<svg[^>]*aria-hidden="true"/);
});

test('the dialog names the commander, and only when they could change files', () => {
  const named = addDialogBodyHTML({
    commander: 'afse Manager',
    preview: { access: 'write', commander: true },
    local: true,
    copyFolder: true
  });
  assert.match(named, /afse Manager can read and work with what you add\./);
  assert.match(
    named,
    /afse Manager works in the folder where it is\. It can add, change, overwrite and move files there\./
  );
  assert.match(named, /Shows under Stored in Ori/);
  assert.match(named, /Shows under Folders on this Mac/);
  assert.match(named, /Ori keeps its own copy\. The original stays where it is, untouched\./);

  const generic = addDialogBodyHTML({ commander: '', preview: undefined, local: false });
  assert.match(generic, /Agents in this workspace can read and work with what you add\./);
  assert.match(generic, /Agents in this workspace work in the folder where it is\. They can/);
  assert.match(generic, /Shows under Linked folders/);
});

// home-songs-first: on a Home whose Files lists its songs first, a copy shows
// under Home files and notes and a linked folder under Other folders, on any
// device; everywhere else the words are today's.
test('the dialog names the sections a songs-first Home’s Files has', () => {
  const songs = addDialogBodyHTML({ local: true, songsFirst: true });
  assert.match(songs, /Shows under Home files and notes/);
  assert.match(songs, /Shows under Other folders/);
  assert.doesNotMatch(songs, /Stored in Ori|Folders on this Mac|Linked folders/);
  assert.deepEqual(addedWhere({ local: false, songsFirst: true }), {
    copy: 'Home files and notes',
    link: 'Other folders'
  });
  assert.deepEqual(addedWhere({ local: false, songsFirst: false }), {
    copy: 'Stored in Ori',
    link: 'Linked folders'
  });
});

test('a link that would be read-only says so before a folder is chosen', () => {
  const html = addDialogBodyHTML({
    commander: 'afse Manager',
    preview: {
      access: 'read',
      reason: 'File changes are turned off in this workspace’s tool connections.'
    }
  });
  assert.match(
    html,
    /Agents in this workspace can read the folder where it is\. File changes are turned off/
  );
  assert.doesNotMatch(html, /overwrite/);
});

test('copying a folder is offered only where the workspace can do it: absent, not disabled', () => {
  const managed = addDialogBodyHTML({ copyFolder: true });
  const other = addDialogBodyHTML({ copyFolder: false });
  assert.equal((managed.match(/Choose a folder…/g) || []).length, 2);
  assert.match(managed, /data-add-copy-folder/);
  assert.doesNotMatch(other, /data-add-copy-folder/);
  assert.doesNotMatch(other, /disabled/);
  assert.match(other, /data-add-copy-files[^>]*>Choose files…</);
  assert.match(other, /data-add-link[^>]*>Choose a folder…</);
});

test('a Home that can be fed points to its own folder action, which this dialog never runs', () => {
  assert.doesNotMatch(addDialogBodyHTML({}), /data-add-feed/);
  const home = addDialogBodyHTML({ feedHome: true });
  assert.match(home, /data-add-feed[^>]*>From a folder…</);
  assert.match(home, /under Add workspace/);
});

function dialogHarness() {
  const status = { textContent: '' };
  const calls = [];
  const command = {
    workspaceId: () => 'ws',
    container: null,
    announceAdded: (message, options) => calls.push(['announce', message, options]),
    folderLinked: (directory, message) => calls.push(['linked', directory.id, message])
  };
  const coordinator = {
    ids: ['workspace-add-files'],
    open() {},
    close(id) {
      this.ids = this.ids.filter(key => key !== id);
      calls.push(['close', id]);
    },
    openIds() {
      return this.ids;
    }
  };
  const dialog = new AddFilesDialog(command, coordinator);
  dialog.node = { hidden: false, querySelector: () => status };
  dialog.open_ = true;
  return { dialog, status, calls };
}

// FR-17, FR-18: a failure keeps the dialog open and counts only what the
// server confirmed; a success closes it and says what was added.
test('what an upload confirmed decides whether the dialog stays', () => {
  let { dialog, status, calls } = dialogHarness();
  assert.equal(
    dialog.finish({
      kind: 'files',
      added: 1,
      total: 3,
      error: 'Failed to add Take 2.wav to the workspace'
    }),
    false
  );
  assert.equal(
    status.textContent,
    '1 of 3 files was added. Failed to add Take 2.wav to the workspace'
  );
  assert.equal(dialog.isOpen(), true);
  assert.deepEqual(calls, []);

  ({ dialog, status, calls } = dialogHarness());
  assert.equal(dialog.finish({ kind: 'files', added: 0, total: 2, error: 'Upload failed' }), false);
  assert.equal(status.textContent, 'Upload failed');

  ({ dialog, calls } = dialogHarness());
  assert.equal(
    dialog.finish({ kind: 'files', added: 3, total: 3, error: '', paths: ['a.txt', 'b.txt'] }),
    true
  );
  assert.equal(dialog.isOpen(), false);
  // View in Files lands on the first file that was added.
  assert.deepEqual(calls.at(-1), [
    'announce',
    'Added 3 files.',
    { viewFiles: true, path: 'a.txt' }
  ]);
});

test('a copied or linked folder closes the dialog with its own message', () => {
  let { dialog, calls } = dialogHarness();
  assert.equal(dialog.finish({ kind: 'copy' }), true);
  assert.deepEqual(calls.at(-1), [
    'announce',
    'Copied the folder into this workspace.',
    { viewFiles: true }
  ]);

  ({ dialog, calls } = dialogHarness());
  dialog.finish({ kind: 'link', directory: { id: 'd1', name: 'Demos' }, note: '' });
  assert.deepEqual(calls.at(-1), ['linked', 'd1', 'Linked Demos.']);

  ({ dialog, calls } = dialogHarness());
  dialog.finish({
    kind: 'link',
    directory: { id: 'd2', name: 'Inbox' },
    note: 'Linked Inbox as read-only. It overlaps a folder Filing manages.'
  });
  assert.deepEqual(calls.at(-1), [
    'linked',
    'd2',
    'Linked Inbox as read-only. It overlaps a folder Filing manages.'
  ]);
});

// FR-14: coming back from a picker that changed nothing keeps the dialog.
// The coordinator makes the page inert again for a resumed dialog after its
// onResume runs. A dialog that closes itself there must not leave the page
// inert behind it (seen in the 2.0 demo: the toast's button was unclickable).
test('closing after a picker added something leaves nothing inert', async () => {
  const inert = new Set();
  const coordinator = new OverlayCoordinator({
    setInert: container => inert.add(container),
    releaseInert: container => inert.delete(container)
  });
  const calls = [];
  const dialog = new AddFilesDialog(
    { workspaceId: () => 'ws', announceAdded: message => calls.push(message) },
    coordinator
  );
  dialog.node = { hidden: false, querySelector: () => ({ textContent: '' }) };
  dialog.open_ = true;
  coordinator.open({
    id: 'workspace-add-files',
    kind: 'modal',
    container: dialog.node,
    onResume: () => dialog.resume()
  });
  dialog.adoptChild({ id: 'hubAddFileModal' }, 'bootstrap');
  dialog.outcome = { kind: 'files', added: 2, total: 2, error: '' };
  dialog.releaseChild();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(dialog.isOpen(), false);
  assert.deepEqual(coordinator.openIds(), []);
  assert.equal(inert.size, 0);
  assert.deepEqual(calls, ['Added 2 files.']);
});

test('a cancelled picker leaves the dialog open and changes nothing', () => {
  const { dialog, calls } = dialogHarness();
  let focused = false;
  dialog.opener = { isConnected: true, focus: () => (focused = true) };
  dialog.resume();
  assert.equal(dialog.isOpen(), true);
  assert.equal(focused, true);
  assert.deepEqual(calls, []);
});
