import assert from 'node:assert/strict';
import test from 'node:test';
import {
  askedAgain,
  foundPlaces,
  nameOf,
  questionParts,
  readLines,
  scanLines,
  selectedReviews,
  setupLabel,
  setupResult,
  suggestionsLine,
  hiredRows,
  lookLine,
  lookOutcome,
  freshRole,
  waitingLooks,
  welcomeAllowed
} from './everyday-folders.js';

test('a hire’s answer keeps what only the list knew, and drops a role that is gone', () => {
  const rows = hiredRows(
    [
      { key: 'documents', manager: 'Arthur' },
      { key: 'found-1', manager: 'Maestro', look_review: 'l', workspace_id: 'w' },
      { key: 'found-2', hire_problem: 'Look again.' }
    ],
    [
      { key: 'found-1', name: 'Music', holds: '2 projects', hire_review: 'old' },
      { key: 'found-2', name: 'Code', hire_review: 'old' },
      { key: 'found-3', name: 'Trashed', hire_review: 'old', workspace_id: 'gone' },
      { key: 'found-4', name: 'Studio', manager: 'My producer', workspace_id: 's' }
    ]
  );
  assert.deepEqual(
    rows.map(row => row.name),
    [undefined, 'Music', 'Code', 'Studio']
  );
  assert.equal(rows[1].holds, '2 projects');
  assert.equal(rows[1].hire_review, undefined);
  assert.equal(rows[2].hire_problem, 'Look again.');
});

test('each place waits for its own look; Downloads keeps its own button', () => {
  const look = { workspace_id: 'w', look_review: 'r' };
  const rows = [
    { key: 'downloads', ...look },
    { key: 'found-1', ...look },
    { key: 'found-2', ...look, look_review: '', look_state: 'reported' }
  ];
  assert.deepEqual(
    waitingLooks(rows).map(row => row.key),
    ['found-1']
  );
  assert.equal(lookLine(undefined), '');
  assert.match(lookLine('looking'), /in progress/);
  assert.match(lookLine('looking', true), /^Waiting to look/);
  assert.match(lookLine('failed'), /didn’t finish/);
  assert.match(lookLine('set_up'), /report/);
});

test('a press on Allow says what became of it, and a failed look never started well', () => {
  const said = (ok, now) => lookOutcome('Music', ok, now).join(' ');
  assert.match(said(true, { look_state: 'looking' }), /^First look started Its ticket/);
  assert.match(said(false, { look_state: 'looking' }), /^First look started/);
  assert.match(said(true, { look_state: 'looking', look_waiting: true }), /^The first look waits/);
  assert.match(said(true, { look_state: 'reported' }), /Its report is in the Music workspace/);
  for (const ok of [true, false])
    assert.match(said(ok, { look_state: 'failed' }), /^The first look didn’t finish/);
  assert.match(said(false, { look_review: 'new' }), /didn’t start Nothing was listed/);
  assert.match(said(false, {}), /didn’t start/);
  assert.match(said(false, null), /^Couldn’t confirm/);
  // Downloads' row is not read again.
  assert.match(said(true, null), /^First look started Check the Music workspace/);
});

test('an offer after a refusal names the manager the place has now', () => {
  const row = { key: 'found-1', name: 'Music', path: '/a', manager: 'Old', look_review: 'old' };
  const key = 'found-1';
  freshRole(row, { key, manager: 'New', character: 'c', path: '/b', look_review: 'new' });
  assert.deepEqual(
    [row.name, row.manager, row.character, row.path, row.look_review],
    ['Music', 'New', 'c', '/b', 'new']
  );
  for (const gone of [{}, null]) {
    row.look_review = 'new';
    freshRole(row, gone);
    assert.deepEqual([row.manager, row.look_review], ['New', '']);
  }
  freshRole(row, { key, hire_review: 'open', manager_name: 'Music Manager' });
  assert.deepEqual([row.manager, row.look_review, row.hire_review], [undefined, undefined, 'open']);
});

test('a found place goes by its own name, and only its key and review are sent', () => {
  const rows = [
    { key: 'documents', workspace_id: 'a', added: true },
    { key: 'found-1', name: 'Music', workspace_id: 'b', added: true },
    { key: 'found-2', name: 'Code', path: '/x', review: 'r', problem: 'Moved.' },
    { key: 'found-3' }
  ];
  const { summary, retry } = setupResult(rows, { 'found-1': 'q', 'found-2': 'r' });
  assert.equal(summary, 'Added: Documents, Music. Code: Moved.');
  assert.deepEqual(retry, { 'found-2': 'r' });
  assert.equal(nameOf(rows[3]), 'This folder');
  assert.deepEqual(
    selectedReviews(
      [{ key: 'found-1', name: 'Music', path: '/x', review: 'q' }],
      new Set(['found-1'])
    ),
    { 'found-1': 'q' }
  );
  assert.equal(setupLabel(1, 'Add'), 'Add 1 workspace');
});

test('ticked, connected and refused places stay in sight; the rest wait under More found', () => {
  const keys = list => list.map(row => row.key);
  const { main, more } = foundPlaces([
    { key: 'documents', problem: 'Missing' },
    { key: 'ticked', ticked: true, holds: '1 vault' },
    { key: 'connected', workspace_id: 'w', holds: '1 vault' },
    { key: 'refused', problem: 'No permission' },
    { key: 'plain', review: 'r', holds: '1 vault' },
    { key: 'unsafe', problem: 'Not safe', holds: '1 vault' }
  ]);
  assert.deepEqual(keys(main), ['ticked', 'connected', 'refused']);
  assert.deepEqual(keys(more), ['plain', 'unsafe']);
});

test('a suggestion keeps to its own section, and each way of having none says its own thing', () => {
  const { main, more, suggested } = foundPlaces([
    { key: 'found', holds: '1 vault', review: 'r' },
    { key: 'taxes', suggested: true, review: 'r' },
    { key: 'added', suggested: true, workspace_id: 'w' },
    { key: 'gone', suggested: true, problem: 'Moved.' }
  ]);
  assert.deepEqual(
    [main, more, suggested].map(list => list.map(row => row.key)),
    [[], ['found'], ['taxes', 'added', 'gone']]
  );
  const lines = ['nothing', 'unavailable', 'stopped', 'full'].map(suggestionsLine);
  assert.equal(new Set(lines).size, 4);
  assert.match(lines[1], /not available/);
  assert.doesNotMatch(lines[0], /not available/);
  assert.equal(suggestionsLine('listed'), undefined);
});

test('the question names the model the folder names go to, or says nothing about an AI', () => {
  const words = parts => parts.flat(2).join(' ');
  assert.match(words(questionParts('a model (here)')), /top two levels.*go to a model \(here\)/);
  assert.match(words(questionParts('m')), /File names and what is inside files are never sent/);
  assert.doesNotMatch(words(questionParts()), /AI|sent|assistant/);
  assert.equal(questionParts().length, 2);
});

test('the line under the list says only what the scan reported', () => {
  assert.deepEqual(scanLines({ nothing: 0 }), []);
  assert.deepEqual(scanLines({ nothing: 1, more: 1 }), [
    '1 folder held nothing Ori recognises.',
    '1 more place is not listed here.'
  ]);
  const cut = scanLines({ end: 'stopped', nothing: 2, left_out: ['Library', 'hidden folders'] });
  assert.match(cut[0], /stopped the look early/);
  assert.equal(cut[1], '2 folders held nothing Ori recognises.');
  assert.equal(cut[2], 'Not looked at: Library, hidden folders.');
  assert.match(scanLines({ end: 'limit', nothing: 0 })[0], /Time ran out/);
});

test('a scan is read line by line, however its bytes arrive', async () => {
  const bytes = new TextEncoder().encode('{"a":"음악"}\n{"b":2}\n\n{"c":3}');
  for (const size of [1, 7, 1000]) {
    const seen = [];
    const body = new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
        controller.close();
      }
    });
    await readLines({ body }, line => seen.push(line));
    assert.deepEqual(seen, [{ a: '음악' }, { b: 2 }, { c: 3 }]);
  }
});

test('an individual retry preserves additions, refuses a replacement and excludes unselected folders', () => {
  const existing = { key: 'documents', workspace_id: 'existing' };
  const added = { key: 'downloads', workspace_id: 'new', added: true };
  const selected = { downloads: 'original', desktop: 'old' };
  const partial = setupResult(
    [existing, added, { key: 'desktop', review: 'new', problem: 'Missing' }],
    selected
  );
  assert.deepEqual(partial.retry, { desktop: 'old' });
  const done = setupResult(
    [existing, { ...added, added: false }, { key: 'desktop', workspace_id: 'last', added: true }],
    partial.retry,
    partial.additions
  );
  assert.deepEqual(done.retry, {});
  assert.equal(done.summary, 'Added: Downloads, Desktop. Already connected: Documents.');
});

test('only the fresh HQ welcome can take an empty personal conversation', () => {
  const fresh = { hq: 'hq', welcome: 'hq' };
  assert.ok(welcomeAllowed(fresh));
  for (const other of [
    { hq: '' },
    { welcome: 'previous' },
    { seen: true },
    { busy: true },
    { draft: 'hello' },
    { conversation: 'thread' },
    { hash: '#notes' },
    { search: '?panel=today' },
    { search: '?quest=show-folder' },
    { search: '?view=tree' },
    { search: '?workspace=123' }
  ])
    assert.equal(welcomeAllowed({ ...fresh, ...other }), false);
});

test('the question comes back blaming the model only when it is another one', () => {
  assert.match(askedAgain('one', 'two'), /model changed/);
  assert.match(askedAgain('one', undefined), /model changed/);
  assert.doesNotMatch(askedAgain('one', 'one'), /changed/);
});

test('confirmation carries only checked, available review witnesses, never paths', () => {
  const rows = [
    { key: 'documents', workspace_id: 'mine', review: 'already' },
    { key: 'downloads', review: 'one', path: 'private' },
    { key: 'desktop', problem: 'missing' }
  ];
  assert.deepEqual(selectedReviews(rows, new Set(rows.map(row => row.key))), { downloads: 'one' });
  assert.deepEqual(selectedReviews(rows, new Set()), {});
  assert.equal(setupLabel(0), 'Set up 0 workspaces');
  assert.equal(setupLabel(1), 'Set up 1 workspace');
  assert.equal(setupLabel(3), 'Set up 3 workspaces');
});
