import test from 'node:test';
import assert from 'node:assert/strict';
import { guideManager, baseGuideHTML, guideRequest } from './base-guide.js';
import {
  sourceMaterials,
  materialSummary,
  sourceLabels,
  reviewNames,
  copySources,
  folderReceipt
} from './base-guide-sources.js';

function staffed() {
  const role = {
    state: 'filled',
    role_id: 'group-manager',
    scope: 'home',
    primary: true,
    agent: { name: 'Alex' }
  };
  return {
    page: { interestBase: true },
    workspaceId: () => 'a',
    roleRoster: { workspace_id: 'a', entry_agent_name: 'Alex', roles: [role] },
    baseGuide: { id: 'a', manager: 'Alex', data: { manager: 'Alex', revision: '1' } }
  };
}

test('the offer belongs to this Base and its current primary manager', () => {
  const c = staffed();
  assert.equal(guideManager(c), 'Alex');
  assert.match(baseGuideHTML(c), /Let’s set up/);
  for (const patch of [
    { role_id: 'manager' },
    { scope: 'project' },
    { read_only: true },
    { needs_clear: true },
    { primary: false },
    { state: 'empty' },
    { agent: null }
  ]) {
    const other = staffed();
    Object.assign(other.roleRoster.roles[0], patch);
    assert.equal(baseGuideHTML(other), '');
  }
  c.page.interestBase = false;
  assert.equal(baseGuideHTML(c), '');
  c.page.interestBase = true;
  c.roleRoster.workspace_id = 'b';
  assert.equal(baseGuideHTML(c), '');
  c.roleRoster.workspace_id = 'a';
  c.baseGuide.manager = 'old';
  assert.equal(baseGuideHTML(c), '');
});
test('later is quiet, a draft stays off Overview, confirmed choices are escaped', () => {
  const c = staffed();
  c.baseGuide.data.later = true;
  assert.match(baseGuideHTML(c), /Set up with Alex/);
  assert.doesNotMatch(baseGuideHTML(c), /Maybe later/);
  c.baseGuide.data = { manager: 'Alex', draft: { purpose: 'Secret' }, step: 2 };
  assert.match(baseGuideHTML(c), /Step 2 of 4/);
  assert.doesNotMatch(baseGuideHTML(c), /Secret/);
  c.baseGuide.data = { manager: 'Alex', confirmed: { purpose: '<img>', areas: ['<script>'] } };
  assert.match(baseGuideHTML(c), /Edit setup/);
  assert.doesNotMatch(baseGuideHTML(c), /<img>|<script>/);
});
test('only eligible display names, never contents, addresses, paths or vault labels', () => {
  const page = {
    workspaceId: 'b',
    files: [
      { file_meta: { name: 'costs.csv' }, body: 'hidden' },
      { file_meta: { name: 'BACKLOG.md', relative_path: 'BACKLOG.md' } },
      { file_meta: { name: 'vault' }, vault_reference: { id: 'x' } }
    ],
    directories: [
      { source: 'reference', path: '/private/Quotes' },
      { source: 'reference', internal: true, name: 'System' }
    ],
    membersPanel: { group: { id: 'b', children: [{ name: 'Flooring' }] } }
  };
  const materials = sourceMaterials(page, [
    { kind: 'reference', title: 'Faucet', address: 'https://example.com', text: 'notes' },
    { kind: 'idea', title: 'faucet' }
  ]);
  assert.equal(materialSummary(materials), '1 folder, 1 file, 1 web link, 1 note and 1 workspace');
  assert.deepEqual(sourceLabels(materials), [
    { kind: 'Link', title: 'Faucet' },
    { kind: 'Folder', title: 'Quotes' },
    { kind: 'File', title: 'costs.csv' },
    { kind: 'Workspace', title: 'Flooring' }
  ]);
  page.membersPanel.readFailed = true;
  assert.equal(
    sourceLabels(sourceMaterials(page)).some(l => l.title === 'Flooring'),
    false
  );
});
test('guide reads never send a body, writes carry review and handle refusal', async () => {
  await guideRequest('a/b', null, async (url, init) => {
    assert.equal(url, '/api/workspaces/a%2Fb/base-guide');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.body, undefined);
    return Response.json({ manager: 'Alex', revision: 'one' });
  });
  const action = { action: 'suggest', review: 'yes', titles: ['OK'] };
  await assert.rejects(
    guideRequest('a', action, async (url, init) => {
      assert.deepEqual(JSON.parse(init.body), action);
      return Response.json({ error: 'changed' }, { status: 409 });
    }),
    /changed/
  );
  await assert.rejects(
    guideRequest('a', { action: 'preview' }, async () => Response.json({})),
    /verify/
  );
});
test('copies use the requested Base only, stop on a lost response or navigation', async () => {
  const files = [new Blob(['first']), new Blob(['second'])];
  let sent = 0;
  const request = async (url, init) => {
    sent++;
    assert.equal(url, '/api/workspaces/b/files');
    assert.deepEqual([...init.body.keys()], ['file']);
    return Response.json({ workspace: 'b', attachment: { id: 'stored' } });
  };
  assert.equal(await copySources('b', files, () => !sent, request), 1);
  assert.equal(sent, 1);
  await assert.rejects(
    copySources(
      'b',
      files,
      () => true,
      async () => Response.json({ workspace: 'other', attachment: { id: 'wrong' } })
    ),
    /Check Files/
  );
});

test('the folder receipt distinguishes an existing write grant from a new read link', () => {
  assert.equal(
    folderReceipt({ directory: { access: 'read' } }),
    'Folder linked. Agents have read-only access.'
  );
  assert.equal(
    folderReceipt({ directory: { access: 'write' }, reused: true }),
    'Folder already linked. Agents already have permission to change files here.'
  );
  assert.match(folderReceipt({ directory: { access: 'write' } }), /permission to change/);
  assert.match(folderReceipt({ directory: {} }), /Check access/);
});

test('material counts reflect saved items even when names repeat or cannot be shared', () => {
  assert.equal(materialSummary([]), '');
  assert.equal(
    materialSummary([{ kind: 'File' }, { kind: 'Folder' }, { kind: 'Link' }]),
    '1 folder, 1 file and 1 web link'
  );
  const items = sourceMaterials({}, [
    { kind: 'idea', title: 'Plan' },
    { kind: 'idea', title: 'plan' },
    { kind: 'reference', title: 'a'.repeat(161) },
    { kind: 'reference', title: 'x\u0007y' }
  ]);
  assert.equal(materialSummary(items), '2 web links and 2 notes');
  assert.deepEqual(sourceLabels(items), [{ kind: 'Note', title: 'Plan' }]);
});

test('review starts with the first 20 names and never fills a removed slot silently', () => {
  const labels = Array.from({ length: 22 }, (_, i) => ({ kind: 'Link', title: 'Link ' + i }));
  const omitted = new Set();
  assert.deepEqual(reviewNames(labels, omitted).included, labels.slice(0, 20));
  omitted.add('link 0');
  const fewer = reviewNames(labels, omitted);
  assert.deepEqual(fewer.included, labels.slice(1, 20));
  assert.deepEqual(fewer.excluded, [labels[0], labels[20], labels[21]]);
  omitted.delete('link 21');
  assert.deepEqual(reviewNames(labels, omitted).included, [...labels.slice(1, 20), labels[21]]);
  assert.equal(reviewNames([{ title: 'LINK 0' }], omitted).included.length, 0);
});

test('only a confirmed goal offers a first note and the draft remains editable text', async () => {
  const { firstNote } = await import('./base-guide.js');
  const c = staffed();
  assert.doesNotMatch(baseGuideHTML(c), /Draft a note/);
  c.baseGuide.data.confirmed = { purpose: 'Explore the coast' };
  assert.match(baseGuideHTML(c), /Draft a note/);
  const note = firstNote(c.baseGuide.data.confirmed.purpose);
  assert.match(note.text, /^Explore the coast/);
  note.text = 'Different';
  assert.equal(c.baseGuide.data.confirmed.purpose, 'Explore the coast');
  c.baseGuide.data.draft = { purpose: 'Hidden' };
  assert.doesNotMatch(baseGuideHTML(c), /Draft a note|Hidden/);
});

test('identical reviewed names remain separate items with stable local labels', async () => {
  const { reviewRows } = await import('./base-groups.js');
  const labels = [
    { title: 'Plan', kind: 'File', key: 'file:1' },
    { title: 'Plan', kind: 'File', key: 'file:2' }
  ];
  assert.deepEqual(reviewRows([...labels].reverse()).reverse(), reviewRows(labels));
  assert.deepEqual(
    reviewRows(labels).map(row => [row.key, row.detail]),
    [
      ['file:1', 'File · 1 of 2'],
      ['file:2', 'File · 2 of 2']
    ]
  );
});

test('review remains available beside names-only grouping without exposing the draft', () => {
  const c = staffed();
  assert.doesNotMatch(baseGuideHTML(c), /Review my Base/);
  c.page.directories = [{ source: 'reference', id: 'project', name: 'Atlas' }];
  for (const settings of [
    {},
    { later: true },
    { draft: { purpose: 'private' }, step: 3 },
    { confirmed: { purpose: 'Public' } }
  ]) {
    c.baseGuide.data = { manager: 'Alex', ...settings };
    const html = baseGuideHTML(c);
    assert.match(html, /Review my Base/);
    assert.match(html, /Review names/);
    assert.doesNotMatch(html, /private/);
  }
  c.page.interestBase = false;
  assert.doesNotMatch(baseGuideHTML(c), /Review my Base/);
});

test('first look uses a cancellable, uncached request and rejects an unbound catalog', async () => {
  const { signal } = new AbortController();
  await assert.rejects(
    guideRequest(
      'b',
      { action: 'look_sources', look: {} },
      async (_, init) => {
        assert.equal(init.signal, signal);
        assert.equal(init.cache, 'no-store');
        return Response.json({ labels: [] });
      },
      signal
    ),
    /verify/
  );
});

test('local first-look counts separate uninspected folders from actual coverage', async () => {
  const { lookCounts } = await import('./base-look.js');
  const labels = [
    { kind: 'Folder', status: 'Partial' },
    { kind: 'Folder', status: 'Pending' },
    { kind: 'Folder', status: 'Unavailable' },
    { kind: 'Folder', status: 'Skipped' },
    { kind: 'File' },
    { kind: 'File' },
    { kind: 'Note' }
  ];
  assert.equal(lookCounts({ labels }), '1 folder · 2 files · 1 note');
});

test('manager citations use the reviewed subset, including duplicate names', async () => {
  const { lookChoices } = await import('./base-look.js');
  const plan = {
    positions: [2, 4, 6],
    payload: JSON.stringify({
      items: [{ title: 'Atlas' }, { title: 'Roadmap.md' }, { title: 'Atlas' }]
    })
  };
  const labels = [
    'Other',
    'Atlas (Folder · 1 of 2)',
    'Private',
    'Atlas › Roadmap.md',
    'Ignored',
    'Atlas (Folder · 2 of 2)'
  ].map(trail => ({ location: { trail } }));
  const choices = lookChoices({ choices: [{ action: 'explore', evidence: [2, 3] }] }, plan, labels);
  assert.deepEqual(choices[0].titles, ['Atlas › Roadmap.md', 'Atlas (Folder · 2 of 2)']);
});

test('documents stay distinguishable after exclusions without sending local labels', async () => {
  const { lookLocations } = await import('./base-look.js');
  const catalog = ['folder:two', 'folder:one'].map(key => ({
    key,
    kind: 'Folder',
    title: 'Atlas'
  }));
  const labels = [
    catalog[0],
    { parent: 1, kind: 'Folder', title: 'Docs' },
    { parent: 2, kind: 'File', title: 'Roadmap.md' }
  ];
  const locations = lookLocations(labels, catalog, new Set(['folder:two']));
  assert.equal(locations[2].parent, 'Atlas (Folder · 2 of 2) › Docs');
  assert.equal(labels[0].title, 'Atlas');
});

test('a projects folder offers disjoint choices with recognizable projects first', async () => {
  const { folderOptions, directCounts, folderSignals } = await import('./base-look-overview.js');
  const result = {
    labels: [{}, { parent: 1 }, { parent: 1 }, { parent: 1 }, { parent: 3 }],
    folders: [
      { id: 1, files: 0, subfolders: 3 },
      { id: 2, files: 8, subfolders: 0 },
      { id: 3, files: 3, subfolders: 1 },
      { id: 4, files: 1, subfolders: 2, readme: true },
      { id: 5, files: 5, subfolders: 1, markers: ['Go module'], readme: true }
    ]
  };
  const rows = folderOptions(result);
  assert.deepEqual(
    rows.map(row => row.id),
    [5, 4, 2]
  );
  assert.equal(folderSignals(rows[0]), 'Go module · README');
  assert.equal(directCounts(rows[0]), '5 files · 1 subfolder');
  assert.equal(directCounts({ files: 1 }), '1 file');
  assert.equal(directCounts({}), 'No examples shown');
  assert.deepEqual(folderOptions({ labels: [] }), []);
});

test('independent projects get a turn before siblings and exclusions narrow coverage', async () => {
  const { introductionOptions } = await import('./base-project-guide.js');
  const labels = [{ title: 'Projects' }, { title: 'North', parent: 1 }];
  const result = { labels, introductions: [], folders: [] };
  for (const [parent, title] of [
    [1, 'Standalone'],
    [1, 'Other'],
    [1, 'More'],
    [2, 'Beacon'],
    [2, 'Atlas']
  ]) {
    const id = labels.push({ parent, title });
    result.folders.push({ id, markers: ['Go module'] });
    result.introductions.push(labels.push({ parent: id, title: 'README.md' }));
  }
  const offer = introductionOptions(result, {});
  assert.equal(offer.total, 5);
  assert.deepEqual(
    offer.suggested.map(row => row.project.title),
    ['Standalone', 'Other', 'More', 'Beacon', 'Atlas']
  );
  const reduced = introductionOptions(result, { omit: [2] });
  assert.equal(reduced.total, 3);
  assert.deepEqual(
    reduced.options.map(row => row.project.title),
    ['Standalone', 'Other', 'More']
  );
  const single = introductionOptions(result, { focus: [3] });
  assert.equal(single.total, 1);
  assert.deepEqual(
    single.suggested.map(row => row.project.title),
    ['Standalone']
  );
  assert.equal(introductionOptions(result, { focus: [3], omit: [4] }), null);
  assert.equal(introductionOptions({ labels: [] }, {}), null);
});

test('a large project family cannot crowd out standalone projects or other links', async () => {
  const { introductionOptions } = await import('./base-project-guide.js');
  const labels = [{ title: 'Projects' }, { title: 'Suite', parent: 1 }];
  const result = { labels, introductions: [], folders: [{ id: 1 }, { id: 2 }] };
  function add(parent, title, readme = true) {
    const id = labels.push({ parent, title });
    result.folders.push({ id, markers: ['Go module'] });
    if (readme) {
      for (const file of ['Overview.txt', 'README.md'])
        result.introductions.push(labels.push({ parent: id, title: file }));
    }
  }
  for (let i = 1; i <= 9; i++) add(2, 'Module ' + i);
  add(1, 'Book');
  add(1, 'Garden');
  add(1, 'Audio', false);
  const offer = introductionOptions(result, {});
  assert.equal(offer.total, 12);
  assert.equal(offer.readable, 11);
  assert.deepEqual(
    offer.withoutIntro.map(row => row.folder.title),
    ['Audio']
  );
  assert.deepEqual(
    offer.suggested.map(row => row.project.title),
    ['Module 1', 'Book', 'Garden', 'Module 2', 'Module 3', 'Module 4']
  );
  assert.ok(offer.suggested.every(row => row.file.title === 'README.md'));
  add(0, 'Another link');
  assert.ok(
    introductionOptions(result, {}).suggested.some(row => row.project.title === 'Another link')
  );
});

test('the folder report saves only the selected findings without assuming an alias', async () => {
  const { reportGuide } = await import('./base-project-guide.js');
  const { guideMeaning } = await import('./base-guide-editor.js');
  const active = ['Atlas', 'Beacon'].map(title => ({
    project: { title },
    parent: { title: 'North' },
    group: 2,
    file: { title: 'README.md' }
  }));
  const draft = {
    overview: 'Two journals',
    connections: 'Beacon maps the journeys in Atlas.',
    first: 2,
    reason: 'Explore its maps.',
    projects: [
      { description: 'Travel', quote: 'private' },
      { description: 'Journal', quote: 'maps' }
    ]
  };
  const report = reportGuide(active, draft);
  assert.deepEqual(report, {
    name: 'North',
    scope: 'context',
    overview: 'Two journals',
    connections: 'Beacon maps the journeys in Atlas.',
    first: 2,
    reason: 'Explore its maps.',
    projects: [
      { title: 'Atlas', description: 'Travel' },
      { title: 'Beacon', description: 'Journal' }
    ]
  });
  assert.equal(guideMeaning(report), '');
  active[1].group = 3;
  assert.equal(reportGuide(active, draft).name, 'My projects');
});

test('the saved guide is reachable with no goal and reveals no private text on Overview', () => {
  const c = staffed();
  c.baseGuide.data.later = true;
  c.baseGuide.data.project_guide = {
    name: 'Journal',
    projects: [{ title: 'Atlas', description: 'My private description' }]
  };
  const html = baseGuideHTML(c);
  assert.match(html, /data-guide="guide"/);
  assert.match(html, /Talk to Alex/);
  assert.doesNotMatch(html, /Atlas|Journal|private description/);
});

test('a copied or changed guide is offered for review without suggesting it is approved', async () => {
  const c = staffed();
  for (const file of ['found', 'changed']) {
    Object.assign(c.baseGuide.data, {
      later: true,
      guide_file: file,
      guide_path: '/Private folder/BASE.md',
      file_approved: file === 'changed'
    });
    const html = baseGuideHTML(c);
    assert.match(html, /Review BASE\.md/);
    assert.doesNotMatch(html, /guide is ready|Private folder/);
  }
  const request = { action: 'preview_guide_file', revision: '1' };
  await assert.rejects(guideRequest('a', request, async () => Response.json({ guide: {} })));
  const preview = { review: 'verified', guide: { projects: [{ title: 'Atlas' }] } };
  assert.deepEqual(await guideRequest('a', request, async () => Response.json(preview)), preview);
});

test('manager scope follows the reviewed project name and answer', async () => {
  const { guideMeaning } = await import('./base-guide-editor.js');
  const guide = { name: 'North', projects: [{ title: 'Atlas' }, { title: 'Beacon' }] };
  assert.match(guideMeaning({ ...guide, scope: 'ask' }), /ask which projects/);
  assert.equal(guideMeaning({ ...guide, scope: 'one', primary: 2 }), '“North” means just Beacon.');
  assert.equal(guideMeaning({ ...guide, scope: 'all' }), '“North” means all 2 projects together.');
});
