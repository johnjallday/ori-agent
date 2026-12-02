import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  addedFilesSentence,
  linkFolderSentence,
  linkedFolderSign,
  linkWritableFolder
} from './workspace-link-folder.js';

test('the sentence names the commander only when they could change files', () => {
  const write = { access: 'write', commander: true };
  assert.equal(
    linkFolderSentence('afse Manager', write),
    'afse Manager works in the folder where it is. It can add, change, overwrite and move files there.'
  );
  for (const [commander, preview] of [
    ['', { access: 'write' }],
    ['afse Manager', { access: 'write' }],
    ['', undefined]
  ])
    assert.equal(
      linkFolderSentence(commander, preview),
      'Agents in this workspace work in the folder where it is. They can add, change, overwrite and move files there.'
    );
});

test('a workspace that cannot give write access says so before a folder is chosen', () => {
  const sentence = linkFolderSentence('afse Manager', {
    access: 'read',
    reason: 'File changes are turned off in this workspace’s tool connections.'
  });
  assert.match(
    sentence,
    /^Agents in this workspace can read the folder where it is\. File changes/
  );
  assert.doesNotMatch(sentence, /add|overwrite|move/);
});

// FR-10: the words must match the tools the grant gives. The server's list is
// the source; if a tool that deletes is ever added, the sentence has to say so.
test('the words match the tools the server grants', () => {
  const source = readFileSync(
    new URL('../../../../workspace/linked_folder_access.go', import.meta.url),
    'utf8'
  );
  const list = /workspaceFilesWriteTools = \[\]string\{([^}]*)\}/.exec(source)[1];
  const tools = [...list.matchAll(/"([a-z_]+)"/g)].map(match => match[1]);
  const verbs = {
    write_file: ['add', 'overwrite'],
    append_file: ['change'],
    edit_file: ['change'],
    create_directory: ['add'],
    move_file: ['move'],
    copy_file: ['add']
  };
  assert.deepEqual(tools.sort(), Object.keys(verbs).sort());
  const sentence = linkFolderSentence('', { access: 'write' });
  for (const verb of new Set(Object.values(verbs).flat())) assert.match(sentence, new RegExp(verb));
  assert.doesNotMatch(sentence, /delete|remove/);
});

test('who can use what is added, and the sign a folder carries', () => {
  assert.equal(
    addedFilesSentence('afse Manager'),
    'afse Manager can read and work with what you add.'
  );
  assert.equal(
    addedFilesSentence(''),
    'Agents in this workspace can read and work with what you add.'
  );
  assert.equal(linkedFolderSign('write'), 'Linked folder');
  assert.equal(linkedFolderSign('read'), 'Linked folder · read only');
  assert.equal(linkedFolderSign(undefined), 'Linked folder');
});

test('the door asks for write by the picker’s selection, never by a path', async () => {
  const calls = [];
  const linked = await linkWritableFolder('ws 1', 'token', async (url, init) => {
    calls.push([url, init.method, JSON.parse(init.body)]);
    return new Response(
      JSON.stringify({
        directory: { id: 'd1', name: 'Demos' },
        note: 'Linked Demos as read-only.'
      }),
      { status: 201 }
    );
  });
  assert.deepEqual(calls, [
    ['/api/workspaces/ws%201/directories', 'POST', { selection_token: 'token', access: 'write' }]
  ]);
  assert.equal(linked.directory.id, 'd1');
  assert.equal(linked.note, 'Linked Demos as read-only.');
});

test('a refused or unconfirmed link is a failure with the server’s words', async () => {
  await assert.rejects(
    linkWritableFolder('ws', '', () => assert.fail('nothing is sent without a selection')),
    /Choose the folder again/
  );
  for (const [body, status, says] of [
    [{ message: 'Demos is already linked here.' }, 409, /already linked/],
    [{ directory: {} }, 201, /could not be linked/]
  ])
    await assert.rejects(
      linkWritableFolder('ws', 'token', async () => new Response(JSON.stringify(body), { status })),
      says
    );
});
