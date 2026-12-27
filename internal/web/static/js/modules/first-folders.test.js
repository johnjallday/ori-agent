import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  folderIdeas,
  reviewFolders,
  links,
  linkReviewed,
  verifiedFolders,
  hireFolder
} from './first-folders.js';
import { applySuggestions, recommended } from './first-checklist.js';
import { newBases } from './first-workspaces.js';
import { firstTeam, managerNameErrors } from './first-team.js';

const roots = [
  { key: 'downloads', review: 'same' },
  { key: 'documents', review: 'older', linked: true },
  { key: 'desktop', problem: 'Denied' }
];
const audio = { id: 'audio', name: 'Music Production', evidence: '2 projects' };

test('only eligible scanned folders and evidenced interests default on, including after Back', () => {
  assert.deepEqual(recommended(folderIdeas()), []);
  const options = [...folderIdeas(roots), audio, { name: 'Travel' }];
  const chosen = new Map();
  const omitted = new Set();
  applySuggestions(chosen, options, [], omitted);
  assert.deepEqual([...chosen.keys()], ['Downloads', 'Music Production']);
  chosen.delete('Downloads');
  omitted.add('Downloads');
  applySuggestions(chosen, folderIdeas([]), [], omitted);
  applySuggestions(chosen, options, [], omitted);
  assert.deepEqual([...chosen.keys()], ['Music Production']);
  omitted.delete('Downloads');
  chosen.set('Downloads', options[0]);
  const custom = { name: 'Photography' };
  chosen.set(custom.name, custom);
  const later = [
    ...folderIdeas([
      { key: 'downloads', review: 'replaced' },
      { key: 'desktop', review: 'ok' }
    ]),
    { ...audio, evidence: undefined }
  ];
  applySuggestions(chosen, later, [custom], omitted);
  assert.deepEqual([...chosen.keys()], ['Photography', 'Desktop']);
});

function answer(t, respond) {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/personal-assistant/everyday-folders');
    const result = respond(JSON.parse(options.body));
    return Response.json({ folders: result });
  });
}

test('review binds only live unlinked folders and leaves Bases and excluded items separate', async t => {
  answer(t, request => {
    assert.deepEqual(request, { hq: 'hq', action: 'review', first_steps: true });
    return [
      { key: 'downloads', path: '/tmp/Downloads', review: 'different' },
      { key: 'documents', workspace_id: 'already', path: '/tmp/Documents' },
      { key: 'desktop', path: '/tmp/Desktop', review: 'desk' }
    ];
  });
  const ideas = folderIdeas();
  ideas[0].review = 'original';
  const rows = await reviewFolders('hq', ideas);
  assert.match(rows[0].problem, /changed/);
  assert.ok(rows[1].existing);
  const code = { id: 'code', name: 'Software Development' };
  rows.push({ idea: audio, target: { kind: 'new' } }, { idea: code, target: { kind: 'new' } });
  assert.deepEqual(
    links(rows, new Set()).map(row => row.review),
    ['desk']
  );
  assert.deepEqual(links(rows, new Set(['Desktop'])), []);
  assert.deepEqual(
    newBases(rows, new Set()).map(row => row.idea),
    [code]
  );
});

const ref = { folder: 'downloads', id: 'dl', vacancy: 'open' };
const offered = { key: 'downloads', workspace_id: 'dl', hire_review: 'open', character: 'clerk' };
test('partial setup remembers only confirmed additions and never submits a path, reader or scan token', async t => {
  answer(t, request => {
    assert.deepEqual(request, {
      hq: 'hq',
      action: 'setup',
      selected: { downloads: 'same', desktop: 'new' }
    });
    return [
      { ...offered, added: true },
      { key: 'desktop', problem: 'Moved' },
      { key: 'documents', added: true, workspace_id: 'other' }
    ];
  });
  const saved = [];
  const problem = await linkReviewed(
    'hq',
    [
      { ...roots[0], path: '/private' },
      { key: 'desktop', review: 'new' },
      { key: 'other', review: 'unused' }
    ],
    row => saved.push(row)
  );
  assert.match(problem, /Desktop.*Moved/);
  assert.deepEqual(saved, [ref]);
});

test('a resume requires the same owner, anchor, root and vacancy, or a confirmed manager', () => {
  const home = { id: 'hq', owner_user_id: 'owner' };
  const ws = { ...home, id: 'dl', kind: 'workspace', shape: 'anchored', folder_slug: 'downloads' };
  const verify = (changes, root = offered) =>
    verifiedFolders('hq', [ref], [home, { ...ws, ...changes }], [root]);
  assert.equal(verify({}).length, 1);
  for (const change of [
    { owner_user_id: 'other' },
    { status: 'trashed' },
    { shape: 'managed' },
    { folder_slug: '' }
  ])
    assert.deepEqual(verify(change), []);
  for (const change of [
    { key: 'documents' },
    { workspace_id: 'another' },
    { problem: 'missing' },
    { hire_review: 'new' }
  ])
    assert.deepEqual(verify({}, { ...offered, ...change }), []);
  assert.equal(verify({}, { ...offered, hire_review: '', manager: 'Finn' })[0].manager, 'Finn');
});

test('adding a workspace later never reselects skipped managers or persists a folder path', () => {
  const all = firstTeam('again');
  all.save('choices', [{ ...ref, path: '/private', evidence: 'notes' }]);
  const next = all.additions();
  assert.deepEqual(next.data.refs, []);
  const created = { id: 'other', operation: 'op', digest: 'digest' };
  next.save('team', [created]);
  assert.deepEqual(all.data.refs, [ref, created]);
  assert.deepEqual(next.data.refs, [created]);
  assert.equal(all.data.stage, 'choices');
});

test('folder hiring uses the reviewed vacancy without first-look permission and normalizes names across roles', async t => {
  const picks = [' Jo  Lee ', 'jo lee'].map(name => ({
    draft: { name, selected: true },
    receipt: {}
  }));
  assert.equal(managerNameErrors(picks, []).size, 2);
  const model = { provider: 'lmstudio', model: 'local' };
  answer(t, request => {
    assert.deepEqual(request, {
      hq: 'hq',
      action: 'hire',
      first_steps: true,
      hires: {
        downloads: {
          workspace_id: 'dl',
          review: 'open',
          name: 'Jo Lee',
          character: 'clerk',
          ...model
        }
      }
    });
    return [{ ...offered, hired: true, manager: 'Jo Lee' }];
  });
  assert.deepEqual(await hireFolder('hq', offered, ' Jo  Lee ', model), { name: 'Jo Lee' });
  await assert.rejects(
    hireFolder('hq', { ...offered, manager: 'Someone' }, 'Other', model),
    /changed/
  );
});
