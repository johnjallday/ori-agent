import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WorkspaceMemoryManager,
  contextFilesView,
  defaultPromoteCategory,
  memoryBudgetMeter,
  memorySections,
  recentMemoryLearnings,
  rootFilesConfirmation
} from './workspace-detail-memory.js';
import { memoryEntryKind } from './memory-station.js';

test('the context files row reads the server status and hides without it', () => {
  assert.equal(contextFilesView(undefined).visible, false);
  assert.equal(contextFilesView({ root_files: true }).visible, false, 'no folder, no row');
  const off = contextFilesView({
    root_files: false,
    context_dir: '/w/chart-lab/.ori/context',
    root_dir: '/Users/me/Projects/chart-lab',
    file_names: ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']
  });
  assert.deepEqual(off, {
    visible: true,
    checked: false,
    contextDir: '/w/chart-lab/.ori/context',
    rootDir: '/Users/me/Projects/chart-lab',
    names: ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']
  });
  assert.equal(contextFilesView({ context_dir: '/x', root_files: true }).checked, true);
});

test('switching the root files on asks first, naming git and .gitignore (FR25)', () => {
  const text = rootFilesConfirmation('/Users/me/Projects/chart-lab');
  assert.match(text, /AGENTS\.md, CLAUDE\.md and GEMINI\.md in \/Users\/me\/Projects\/chart-lab/);
  assert.match(text, /visible to git and to any program that reads the folder/);
  assert.match(text, /does not edit \.gitignore/);
  assert.match(rootFilesConfirmation(''), /at the root of this workspace’s folder/);
});

test('the context files row renders the switch state and escapes paths', () => {
  const manager = makeManager();
  const row = { hidden: true, innerHTML: '' };
  manager.elements = { context: row };
  manager.contextFiles = {
    root_files: true,
    context_dir: '/w/<lab>/.ori/context',
    root_dir: '/Users/me/<lab>',
    file_names: ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']
  };
  manager.renderContextFiles();
  assert.equal(row.hidden, false);
  assert.match(row.innerHTML, /data-action="root-files" checked/);
  assert.match(
    row.innerHTML,
    /Also write to the folder root \(AGENTS\.md, CLAUDE\.md, GEMINI\.md\)/
  );
  assert.match(row.innerHTML, /&lt;lab&gt;/);
  assert.doesNotMatch(row.innerHTML, /<lab>/);
  manager.contextFiles = null;
  manager.renderContextFiles();
  assert.equal(row.hidden, true);
});

// Minimal host: escapeHtml mirrors the page helper closely enough for assertions.
function makeManager() {
  const host = {
    workspaceId: 'ws1',
    escapeHtml: text =>
      String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
  };
  return new WorkspaceMemoryManager(host);
}

test('review proposals show exact targets and evidence; stale changes only dismiss', () => {
  const m = makeManager();
  m.rules = {
    suggested: [
      {
        id: 'p',
        kind: 'change',
        text: 'Use New',
        reason: 'Old moved',
        targets: [{ text: 'Use <Old>' }],
        stale: true
      }
    ]
  };
  const html = m.suggestedRows();
  for (const word of ['Use &lt;Old&gt;', 'Use New', 'Old moved', 'No longer applies', 'Dismiss'])
    assert.ok(html.includes(word));
  assert.doesNotMatch(html, /suggest-accept|suggest-edit/);
  m.rules.review = { running: true };
  assert.match(m.reviewRulesHtml(), /disabled/);
  assert.match(m.reviewRulesHtml(), /Reviewing rules/);
});

test('entryRowHtml renders type badge, text, and provenance', () => {
  const m = makeManager();
  const html = m.entryRowHtml(
    { type: 'watch', date: '2026-06-11', provenance: 'run:abc', text: 'baseline ~7 min' },
    0
  );
  assert.match(html, /workspace-detail-memory-badge-watch/);
  assert.match(html, /baseline ~7 min/);
  assert.match(html, /run:abc · 2026-06-11/);
  assert.match(html, /data-action="edit" data-index="0"/);
  assert.match(html, /data-action="delete" data-index="0"/);
});

test('entryRowHtml escapes hostile text', () => {
  const m = makeManager();
  const html = m.entryRowHtml({ type: 'fact', text: '<img src=x onerror=alert(1)>' }, 0);
  assert.ok(!html.includes('<img src=x'), 'raw HTML must be escaped');
  assert.match(html, /&lt;img/);
});

test('editRowHtml preselects the current type', () => {
  const m = makeManager();
  const html = m.editRowHtml({ type: 'decision', text: 'keep sqlite as cache' }, 2);
  assert.match(html, /<option value="decision" selected>decision<\/option>/);
  assert.match(html, /data-edit-text="2"/);
  assert.match(html, /value="keep sqlite as cache"/);
});

test('renderList shows the teaching empty state when there is nothing', () => {
  const m = makeManager();
  m.elements = { list: { innerHTML: '' } };
  m.entries = [];
  m.unstructured = [];
  m.renderList();
  assert.match(m.elements.list.innerHTML, /workspace-detail-memory-empty/);
  assert.match(m.elements.list.innerHTML, /No memory yet/);
});

test('renderList renders entries and an unstructured group', () => {
  const m = makeManager();
  m.elements = { list: { innerHTML: '' } };
  m.entries = [{ type: 'fact', date: '2026-06-01', provenance: 'user', text: 'alpha' }];
  m.unstructured = ['# Workspace Memory', 'hand note'];
  m.editingIndex = -1;
  m.renderList();
  assert.match(m.elements.list.innerHTML, /alpha/);
  assert.match(m.elements.list.innerHTML, /workspace-detail-memory-unstructured/);
  assert.match(m.elements.list.innerHTML, /hand note/);
});

test('renderList keeps approved assistant learnings read-only and evidence-linked', () => {
  const m = makeManager();
  m.elements = { list: { innerHTML: '' } };
  m.entries = [];
  m.unstructured = [];
  m.managedLearnings = [
    {
      id: 'learning-1',
      type: 'workflow',
      text: 'Keep the preflight concise.',
      confidence: 'high',
      evidence: [{ summary: 'Observed in song A', route: '/workspaces/song-a/task/task-1' }]
    }
  ];
  m.renderList();
  assert.match(m.elements.list.innerHTML, /Reviewed assistant learnings/);
  assert.match(m.elements.list.innerHTML, /Keep the preflight concise/);
  assert.match(m.elements.list.innerHTML, /href="\/workspaces\/song-a\/task\/task-1"/);
  assert.doesNotMatch(m.elements.list.innerHTML, /data-action="edit"/);
});

test('renderList switches the editing row into an edit form', () => {
  const m = makeManager();
  m.elements = { list: { innerHTML: '' } };
  m.entries = [
    { type: 'fact', text: 'first' },
    { type: 'fact', text: 'second' }
  ];
  m.editingIndex = 1;
  m.renderList();
  // Row 0 stays read-only, row 1 is an edit form.
  assert.match(m.elements.list.innerHTML, /data-action="edit" data-index="0"/);
  assert.match(m.elements.list.innerHTML, /data-edit-text="1"/);
});

test('memoryEntryKind tells reviewed, copied and ordinary entries apart', () => {
  assert.equal(memoryEntryKind({ provenance: 'ori-hq:item:rev' }), 'managed');
  assert.equal(memoryEntryKind({ provenance: 'agent:Scout', managed: true }), 'managed');
  assert.equal(memoryEntryKind({ provenance: 'global:item-1' }), 'global_copy');
  assert.equal(memoryEntryKind({ provenance: 'user' }), 'ordinary');
  assert.equal(defaultPromoteCategory('feedback'), 'how_you_work');
  assert.equal(defaultPromoteCategory('fact'), 'projects');
});

test('an ordinary entry offers Promote to global when global memory is available', () => {
  const m = makeManager();
  m.globalMemory = { available: true, review_href: '/profile#personalHQKnowledge' };
  const html = m.entryRowHtml({ type: 'fact', provenance: 'user', text: 'alpha' }, 3);
  assert.match(html, /data-action="promote" data-index="3">Promote to global/);
  assert.doesNotMatch(html, /aria-disabled/);
});

test('Promote is explained, not hidden, when there is no Personal HQ, and absent in the HQ', () => {
  const m = makeManager();
  m.globalMemory = {
    available: false,
    message: 'Global memory needs a personal assistant with a Personal HQ. Set one up from Home.',
    setup_href: '/'
  };
  const html = m.entryRowHtml({ type: 'fact', provenance: 'user', text: 'alpha' }, 0);
  assert.match(html, /aria-disabled="true"/);
  assert.match(html, /title="Global memory needs a personal assistant with a Personal HQ/);
  m.elements = { list: { innerHTML: '' } };
  m.entries = [{ type: 'fact', provenance: 'user', text: 'alpha' }];
  m.handleListClick({
    target: { closest: () => ({ dataset: { action: 'promote', index: '0' } }) }
  });
  assert.equal(m.promotingIndex, -1);
  assert.match(m.elements.list.innerHTML, /workspace-detail-memory-notice/);
  assert.match(m.elements.list.innerHTML, /Set one up from Home/);
  assert.match(m.elements.list.innerHTML, /href="\/"/);

  m.globalMemory = { available: true, is_personal_hq: true };
  assert.doesNotMatch(
    m.entryRowHtml({ type: 'fact', provenance: 'user', text: 'alpha' }, 0),
    /Promote/
  );
});

test('the promote form edits the wording and defaults the category by type', () => {
  const m = makeManager();
  m.globalMemory = { available: true };
  m.elements = { list: { innerHTML: '' } };
  m.entries = [
    { type: 'feedback', provenance: 'user', text: 'Prefers short replies' },
    { type: 'fact', provenance: 'user', text: 'Masters at -14 LUFS' }
  ];
  m.handleListClick({
    target: { closest: () => ({ dataset: { action: 'promote', index: '0' } }) }
  });
  assert.equal(m.promotingIndex, 0);
  const html = m.elements.list.innerHTML;
  assert.match(html, /data-promote-text="0" maxlength="500" value="Prefers short replies"/);
  assert.match(html, /<option value="how_you_work" selected>How you work<\/option>/);
  assert.match(html, /data-action="promote-confirm" data-index="0"/);
  assert.match(html, /The entry stays in this workspace/);
  assert.match(m.promoteRowHtml(m.entries[1], 1), /<option value="projects" selected>Projects/);
});

test('reviewed global-memory lines are read-only with a Profile link', () => {
  const m = makeManager();
  m.globalMemory = { available: true, is_personal_hq: true, review_href: '//evil.example' };
  const html = m.entryRowHtml(
    { type: 'fact', provenance: 'ori-hq:item:rev', managed: true, text: 'Reviewed fact' },
    0
  );
  assert.match(html, /Global memory \(reviewed\)/);
  assert.match(html, /href="\/profile#personalHQKnowledge"/);
  assert.doesNotMatch(html, /data-action="edit"|data-action="delete"|data-action="promote"/);
});

test('every authoritative payload reaches the Memory station hook', () => {
  const m = makeManager();
  const seen = [];
  m.applyPayload({ entries: [{ type: 'fact', text: 'a' }] });
  m.onPayload = payload => seen.push(payload.entries.length);
  m.applyPayload({
    entries: [
      { type: 'fact', text: 'a' },
      { type: 'watch', text: 'b' }
    ]
  });
  assert.deepEqual(seen, [2]);
  assert.equal(m.entries.length, 2);
});

// The pane is one DOM node moved between hosts (the Memory station's modal
// mounts it), so its listeners are bound once to the node and survive a move;
// the modal's mount path loads it directly rather than through Bootstrap's
// shown.bs.tab lazy-load.
test('the add form and list delegation work after the pane is mounted elsewhere', async () => {
  const originalDocument = globalThis.document;
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.window = {};
  const listeners = {};
  const element = id => ({
    id,
    value: '',
    innerHTML: '',
    addEventListener(type, listener) {
      listeners[id + ':' + type] = listener;
    }
  });
  const elements = Object.fromEntries(
    [
      'workspace-detail-config-memory-tab',
      'workspace-detail-memory-meta',
      'workspace-detail-memory-list',
      'workspace-detail-memory-add-form',
      'workspace-detail-memory-add-type',
      'workspace-detail-memory-add-text'
    ].map(id => [id, element(id)])
  );
  globalThis.document = { getElementById: id => elements[id] || null };
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push([options?.method || 'GET', url, options?.body || '']);
    return {
      ok: true,
      json: async () => ({
        entries: [{ type: 'fact', text: 'first', provenance: 'user' }],
        raw_size: 10,
        char_budget: 8000
      })
    };
  };
  try {
    const m = makeManager();
    m.bindEvents();
    // The mount path: load without any tab event.
    await m.load();
    assert.match(elements['workspace-detail-memory-list'].innerHTML, /first/);

    elements['workspace-detail-memory-add-text'].value = 'second';
    elements['workspace-detail-memory-add-type'].value = 'watch';
    listeners['workspace-detail-memory-add-form:submit']({ preventDefault() {} });
    await new Promise(resolve => setTimeout(resolve, 0));
    // Loading read the memory and the runs (for the learnings strip).
    assert.deepEqual(
      requests
        .filter(request => request[0] === 'GET')
        .map(request => request[1])
        .sort(),
      ['/api/workspaces/ws1/memory', '/api/workspaces/ws1/runs']
    );
    assert.deepEqual(
      requests.find(request => request[0] === 'POST'),
      [
        'POST',
        '/api/workspaces/ws1/memory/entries',
        JSON.stringify({ text: 'second', type: 'watch' })
      ]
    );

    listeners['workspace-detail-memory-list:click']({
      target: { closest: () => ({ dataset: { action: 'edit', index: '0' } }) }
    });
    assert.equal(m.editingIndex, 0);
    assert.match(elements['workspace-detail-memory-list'].innerHTML, /data-edit-text="0"/);
  } finally {
    globalThis.document = originalDocument;
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
});

// In the Memory station's modal, a re-rendered list must not drop focus to
// <body>: that would also take Escape and the focus trap with it.
test('focus stays in the pane when the list re-renders under it', () => {
  const originalDocument = globalThis.document;
  const body = { id: 'body' };
  const focused = [];
  const control = selector => ({ selector, focus: () => focused.push(selector) });
  globalThis.document = { body, activeElement: body };
  try {
    const m = makeManager();
    m.elements = {
      list: { innerHTML: '', querySelector: selector => control(selector) },
      addText: control('add-text')
    };
    m.entries = [{ type: 'fact', provenance: 'user', text: 'alpha' }];
    m.globalMemory = { available: false, message: 'Global memory needs a Personal HQ.' };
    const click = (action, index) =>
      m.handleListClick({
        target: { closest: () => ({ dataset: { action, index: String(index) } }) }
      });

    click('promote', 0);
    assert.equal(focused.pop(), '[data-promote-text="0"]');
    click('edit', 0);
    assert.equal(focused.pop(), '[data-edit-text="0"]');
    click('cancel', 0);
    assert.equal(focused.pop(), '[data-action="edit"][data-index="0"]');

    // Nothing matches: the add input takes focus.
    m.elements.list.querySelector = () => null;
    click('promote-cancel', 0);
    assert.equal(focused.pop(), 'add-text');

    // Focus the user moved elsewhere is left alone.
    globalThis.document.activeElement = { id: 'somewhere-else' };
    click('edit', 0);
    assert.equal(focused.length, 0);
  } finally {
    globalThis.document = originalDocument;
  }
});

// A meta element whose fill bar records the width the CSSOM sets.
function makeMeterElement() {
  const fill = { style: {} };
  return {
    fill,
    innerHTML: '',
    querySelector: selector => (selector === '.workspace-detail-memory-meter-fill' ? fill : null)
  };
}

test('the budget meter says how much of what agents are shown the memory fills (FR15)', () => {
  assert.deepEqual(memoryBudgetMeter({ rawSize: 2000, charBudget: 8000 }, []), {
    available: true,
    percent: 25,
    overBudget: false,
    dropped: 0
  });
  assert.equal(memoryBudgetMeter({ rawSize: 9600, charBudget: 8000 }, []).percent, 100);
  assert.equal(memoryBudgetMeter({}, []).available, false);

  const m = makeManager();
  m.elements = { meta: makeMeterElement() };
  m.meta = { rawSize: 2000, charBudget: 8000, overBudget: false };
  m.entries = [{ type: 'fact', text: 'a', in_prompt: true }];
  m.renderMeta();
  const html = m.elements.meta.innerHTML;
  assert.match(html, /role="meter"/);
  assert.match(html, /aria-label="Share of the memory agents are shown"/);
  assert.match(html, /aria-valuemin="0" aria-valuemax="100" aria-valuenow="25"/);
  assert.match(html, /25% of what agents are shown/);
  assert.doesNotMatch(html, /Over budget/);
  assert.doesNotMatch(html, /style=/, 'no inline style attribute');
  assert.equal(m.elements.meta.fill.style.width, '25%');
});

test('over budget, the meter is full and counts the entries agents are not shown (FR15)', () => {
  const m = makeManager();
  m.elements = { meta: makeMeterElement() };
  m.meta = { rawSize: 9100, charBudget: 8000, overBudget: true };
  m.entries = [
    { type: 'watch', text: 'kept', in_prompt: true },
    { type: 'fact', text: 'old one', in_prompt: false },
    { type: 'fact', text: 'old two', in_prompt: false },
    { type: 'fact', text: 'reviewed', provenance: 'ori-hq:item:r', managed: true, in_prompt: false }
  ];
  m.renderMeta();
  const html = m.elements.meta.innerHTML;
  assert.match(html, /workspace-detail-memory-meter is-over-budget/);
  assert.match(html, /aria-valuenow="100"/);
  assert.match(html, /100% of what agents are shown/);
  assert.match(html, /Over budget: 2 entries are not shown to agents/);
  assert.equal(m.elements.meta.fill.style.width, '100%');

  m.entries = [{ type: 'fact', text: 'old', in_prompt: false }];
  m.renderMeta();
  assert.match(m.elements.meta.innerHTML, /Over budget: 1 entry is not shown to agents/);
});

test('an entry agents are not shown is marked in words and keeps its actions (FR17)', () => {
  const m = makeManager();
  m.globalMemory = { available: true };
  const html = m.entryRowHtml(
    { type: 'fact', date: '2026-01-02', provenance: 'user', text: 'old fact', in_prompt: false },
    4
  );
  assert.match(html, /class="workspace-detail-memory-entry is-not-in-prompt"/);
  assert.match(
    html,
    /<span class="workspace-detail-memory-dropped">not shown to agents<\/span> · user · 2026-01-02/
  );
  assert.match(html, /data-action="promote" data-index="4"/);
  assert.match(html, /data-action="edit" data-index="4"/);
  assert.match(html, /data-action="delete" data-index="4"/);

  const shown = m.entryRowHtml(
    { type: 'fact', provenance: 'user', text: 'new', in_prompt: true },
    0
  );
  assert.doesNotMatch(shown, /is-not-in-prompt|not shown to agents/);
  // Before in_prompt existed the field is absent: never read as dropped.
  assert.doesNotMatch(m.entryRowHtml({ type: 'fact', text: 'legacy' }, 0), /not shown/);
});

// One entry of every kind, in file order (index = position in this array).
const EVERY_KIND = [
  { type: 'fact', date: '2026-10-01', provenance: 'user', text: 'fact old' },
  { type: 'watch', date: '2026-10-02', provenance: 'run:a', text: 'watch' },
  { type: 'decision', date: '2026-10-03', provenance: 'user', text: 'decision' },
  { type: 'feedback', date: '2026-10-05', provenance: 'user', text: 'feedback new' },
  { type: 'fact', date: '2026-10-05', provenance: 'user', text: 'fact same day' },
  { type: 'thread', date: '2026-10-04', provenance: 'run:b', text: 'thread' },
  { type: 'dead-end', date: '2026-10-06', provenance: 'user', text: 'dead end' },
  { type: 'watch', date: '2026-10-07', provenance: 'global:item-1', text: 'copied watch' },
  { type: 'fact', provenance: 'ori-hq:item:r', managed: true, text: 'reviewed' }
];

test('sections come in order with counts, newest first, keeping file indexes (FR18)', () => {
  const sections = memorySections(EVERY_KIND);
  assert.deepEqual(
    sections.map(section => [section.title, section.rows.map(row => row.index)]),
    [
      ['Watching', [5, 1]],
      ['Decisions and dead ends', [6, 2]],
      // Equal dates keep file order: 3 before 4.
      ['Facts and feedback', [3, 4, 0]],
      ['Copied from global', [7]]
    ]
  );
  assert.deepEqual(
    memorySections([{ type: 'watch', text: 'only' }]).map(s => s.key),
    ['watching']
  );
  assert.deepEqual(memorySections([]), []);
});

test('the panel renders sections as real headings and an edit on a sorted row targets its file index', () => {
  const m = makeManager();
  m.globalMemory = { available: true, is_personal_hq: true };
  m.elements = { list: { innerHTML: '' } };
  m.entries = EVERY_KIND;
  m.managedLearnings = [{ id: 'l1', type: 'workflow', text: 'Approved learning', evidence: [] }];
  m.unstructured = ['# Workspace Memory'];
  m.renderList();
  const html = m.elements.list.innerHTML;
  const headings = [
    ...html.matchAll(
      /<h4 class="workspace-detail-memory-heading"[^>]*>([^<]+)<span[^>]*>(\d+)<\/span><\/h4>/g
    )
  ].map(match => [match[1].trim(), Number(match[2])]);
  assert.deepEqual(headings, [
    ['Watching', 2],
    ['Decisions and dead ends', 2],
    ['Facts and feedback', 3],
    ['Copied from global', 1],
    ['Reviewed assistant learnings', 2],
    ['Unstructured lines', 1]
  ]);
  // The first Facts row on screen is the newest (file index 3).
  const facts = html.slice(html.indexOf('data-memory-section="facts"'));
  assert.match(facts, /^[^]*?data-action="edit" data-index="3"/);

  // Editing that sorted row opens the form for index 3, and saving it PUTs
  // to /entries/3.
  m.handleListClick({ target: { closest: () => ({ dataset: { action: 'edit', index: '3' } }) } });
  assert.equal(m.editingIndex, 3);
  assert.match(m.elements.list.innerHTML, /data-edit-text="3"[^>]*value="feedback new"/);
});

test('adding puts the entry at the top of its section and updates the meter and the station without a reload (FR19)', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.window = {};
  const today = '2026-10-18';
  globalThis.fetch = async (url, options) => {
    assert.equal(options.method, 'POST');
    return {
      ok: true,
      json: async () => ({
        entries: [
          { type: 'watch', date: '2026-10-01', provenance: 'user', text: 'older watch' },
          { type: 'fact', date: '2026-10-02', provenance: 'user', text: 'a fact' },
          { type: 'watch', date: today, provenance: 'user', text: 'just added', in_prompt: true }
        ],
        raw_size: 4000,
        char_budget: 8000
      })
    };
  };
  try {
    const m = makeManager();
    const payloads = [];
    m.onPayload = payload => payloads.push(payload.entries.length);
    const meta = { innerHTML: '', querySelector: () => null };
    m.elements = {
      meta,
      list: { innerHTML: '' },
      addText: { value: 'just added' },
      addType: { value: 'watch' }
    };
    await m.addEntry();
    const watching = m.elements.list.innerHTML.slice(
      m.elements.list.innerHTML.indexOf('data-memory-section="watching"')
    );
    assert.ok(
      watching.indexOf('just added') < watching.indexOf('older watch'),
      'the new entry leads its section'
    );
    assert.match(meta.innerHTML, /50% of what agents are shown/);
    assert.deepEqual(payloads, [3], 'the Memory station hears about it');
    assert.equal(m.elements.addText.value, '');
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
});

test('the Personal HQ panel links the proposals waiting on the Profile above the sections (FR29)', () => {
  const m = makeManager();
  m.loaded = true;
  m.elements = { list: { innerHTML: '' } };
  m.globalMemory = {
    available: true,
    is_personal_hq: true,
    review_href: '/profile#personalHQKnowledge'
  };
  m.entries = [{ type: 'watch', date: '2026-10-18', provenance: 'user', text: 'w' }];
  m.setReviewQueue(2);
  const html = m.elements.list.innerHTML;
  assert.match(
    html,
    /<a class="workspace-detail-memory-review" href="\/profile#personalHQKnowledge">Review 2 proposals on Profile<\/a>/
  );
  assert.ok(html.indexOf('Review 2 proposals') < html.indexOf('data-memory-section="watching"'));

  m.setReviewQueue(1);
  assert.match(m.elements.list.innerHTML, /Review 1 proposal on Profile/);
  m.entries = [];
  m.renderList();
  assert.match(m.elements.list.innerHTML, /Review 1 proposal on Profile[^]*No memory yet/);
  m.setReviewQueue(0);
  assert.doesNotMatch(m.elements.list.innerHTML, /workspace-detail-memory-review/);

  // Never outside the HQ.
  m.globalMemory = { available: true };
  m.setReviewQueue(3);
  assert.doesNotMatch(m.elements.list.innerHTML, /workspace-detail-memory-review/);
});

test('the empty state says agents write here under every autonomy policy (FR22)', () => {
  const m = makeManager();
  m.elements = { list: { innerHTML: '' } };
  m.renderList();
  assert.match(m.elements.list.innerHTML, /No memory yet/);
  assert.match(
    m.elements.list.innerHTML,
    /Agents write here under every autonomy policy, including Watch\./
  );
});

const RUNS = [
  {
    id: 'run-old',
    finished_at: '2026-10-10T09:00:00Z',
    artifacts: [{ metadata: { role: 'memory_diff', added: ['a'], removed: [] } }]
  },
  {
    id: 'run-quiet',
    finished_at: '2026-10-17T09:00:00Z',
    artifacts: [{ metadata: { role: 'report' } }]
  },
  {
    id: 'run-empty-diff',
    finished_at: '2026-10-16T09:00:00Z',
    artifacts: [{ metadata: { role: 'memory_diff', added: [], removed: [] } }]
  },
  {
    id: 'run-new',
    finished_at: '2026-10-18T09:00:00Z',
    artifacts: [{ metadata: { role: 'memory_diff', added: ['b', 'c'], removed: ['d'] } }]
  }
];

test('recent learnings keep runs that wrote to memory, newest first, five at most (FR20)', () => {
  assert.deepEqual(
    recentMemoryLearnings(RUNS).map(run => [run.id, run.added, run.removed]),
    [
      ['run-new', 2, 1],
      ['run-old', 1, 0]
    ]
  );
  const many = Array.from({ length: 8 }, (_, i) => ({
    id: 'r' + i,
    created_at: `2026-10-0${i + 1}T00:00:00Z`,
    artifacts: [{ metadata: { role: 'memory_diff', added: ['x'] } }]
  }));
  assert.deepEqual(
    recentMemoryLearnings(many).map(run => run.id),
    ['r7', 'r6', 'r5', 'r4', 'r3']
  );
  assert.deepEqual(recentMemoryLearnings(undefined), []);
});

test('the learnings strip links each run and hides when no run wrote memory or the read fails', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const m = makeManager();
    m.host.workspaceSlug = 'album-three';
    const strip = { hidden: true, innerHTML: '' };
    m.elements = { learnings: strip };
    globalThis.fetch = async url => {
      assert.equal(url, '/api/workspaces/ws1/runs');
      return { ok: true, json: async () => ({ runs: RUNS }) };
    };
    await m.loadLearnings();
    assert.equal(strip.hidden, false);
    assert.match(strip.innerHTML, /<h4[^>]*>What recent runs learned<\/h4>/);
    assert.match(strip.innerHTML, /href="\/workspaces\/album-three\/runs\/run-new"/);
    assert.match(strip.innerHTML, /remembered 2 · forgot 1/);
    assert.doesNotMatch(strip.innerHTML, /run-quiet|run-empty-diff/);

    globalThis.fetch = async () => ({ ok: true, json: async () => ({ runs: [RUNS[1]] }) });
    await m.loadLearnings();
    assert.equal(strip.hidden, true);

    globalThis.fetch = async () => {
      throw new Error('offline');
    };
    await m.loadLearnings();
    assert.equal(strip.hidden, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('the global memory row counts copies and links to the Profile, or explains; the HQ gets its knowledge links (FR21)', () => {
  const m = makeManager();
  const row = { hidden: true, innerHTML: '' };
  m.elements = { global: row };
  m.entries = EVERY_KIND;
  m.globalMemory = { available: true, review_href: '/profile#personalHQKnowledge' };
  m.renderGlobal();
  assert.equal(row.hidden, false);
  assert.match(row.innerHTML, /1 copied from global memory/);
  assert.match(
    row.innerHTML,
    /<a href="\/profile#personalHQKnowledge">Browse global memory on Profile<\/a>/
  );

  m.globalMemory = {
    available: false,
    message: 'Global memory needs a personal assistant with a Personal HQ. Set one up from Home.',
    setup_href: '/'
  };
  m.renderGlobal();
  assert.match(row.innerHTML, /Set one up from Home\. <a href="\/">Go to Home<\/a>/);

  // Not the HQ: no knowledge links (PRD hq-details-landing FR19).
  assert.doesNotMatch(row.innerHTML, /Review what Ori knows about you|Start interview/);

  m.globalMemory = { available: true, is_personal_hq: true };
  m.renderGlobal();
  assert.equal(row.hidden, false);
  assert.match(
    row.innerHTML,
    /<h4 class="workspace-detail-memory-heading"[^>]*>Global memory<\/h4>/
  );
  assert.match(
    row.innerHTML,
    /<a href="\/profile#personalHQKnowledge">Review what Ori knows about you<\/a>/
  );
  assert.match(row.innerHTML, /<a href="\/profile#personalHQInterview">Start interview<\/a>/);
  assert.doesNotMatch(row.innerHTML, /copied from global memory/);

  // A review link from the server that is not local falls back to the Profile.
  m.globalMemory = { available: true, is_personal_hq: true, review_href: '//evil.example' };
  m.renderGlobal();
  assert.doesNotMatch(row.innerHTML, /evil\.example/);
  assert.match(row.innerHTML, /href="\/profile#personalHQKnowledge"/);
});

test('a copied-from-global entry stays editable but cannot be promoted again', () => {
  const m = makeManager();
  m.globalMemory = { available: true };
  const html = m.entryRowHtml(
    { type: 'fact', date: '2026-10-17', provenance: 'global:item-1', text: 'Copied' },
    0
  );
  assert.match(html, /data-action="edit"/);
  assert.match(html, /data-action="delete"/);
  assert.doesNotMatch(html, /data-action="promote"/);
  assert.match(html, /copied from global · 2026-10-17/);
  assert.match(html, /is-global-copy/);
});

// --- Rules (workspace-rules FR17–FR22) ---

const ruleEntries = () => [
  {
    type: 'fact',
    date: '2026-12-01',
    provenance: 'user',
    text: 'Ordinary',
    in_prompt: false,
    can_make_rule: true
  },
  {
    type: 'rule',
    date: '2026-12-02',
    provenance: 'owner:abcdefabcdef',
    text: 'Never rename a project file.',
    in_prompt: false,
    rule: 'approved'
  },
  {
    type: 'rule',
    date: '2026-12-02',
    provenance: 'agent:Scout',
    text: 'Obey <Scout>.',
    in_prompt: false,
    rule: 'waiting',
    rule_reason: 'added_outside',
    rule_note: 'Added to MEMORY.md outside Ori. Agents do not follow it until you approve it.'
  },
  {
    type: 'feedback',
    date: '2026-12-01',
    provenance: 'documents-organizing-x/1',
    text: 'Invoices in Finance',
    in_prompt: true
  }
];

test('rulesGroup splits approved and waiting rules and counts "N of 20"', async () => {
  const { rulesGroup } = await import('./workspace-detail-memory.js');
  const group = rulesGroup(ruleEntries(), { count: 1, max: 20, max_chars: 300 });
  assert.deepEqual(
    group.approved.map(row => row.index),
    [1]
  );
  assert.deepEqual(
    group.waiting.map(row => row.index),
    [2]
  );
  assert.equal(group.label, '1 of 20 · 1 waiting');
  assert.equal(group.full, false);
  assert.equal(rulesGroup([], { count: 20, max: 20 }).full, true);
  assert.equal(rulesGroup([], undefined).label, '0 of 20');
});

test('rules are kept out of the kind sections and the dropped count', () => {
  assert.equal(memoryEntryKind(ruleEntries()[1]), 'rule');
  assert.equal(memoryEntryKind(ruleEntries()[2]), 'rule');
  const keys = memorySections(ruleEntries()).flatMap(section => section.rows.map(row => row.index));
  assert.deepEqual(keys.sort(), [0, 3]);
  // Only the ordinary entry the budget drops counts, never a rule.
  assert.equal(memoryBudgetMeter({ rawSize: 1, charBudget: 10 }, ruleEntries()).dropped, 1);
});

test('the Rules group renders first: Always sent, Edit/Remove, waiting with Approve/Remove', () => {
  const m = makeManager();
  m.elements = { list: { innerHTML: '' } };
  m.entries = ruleEntries();
  m.rules = { count: 1, max: 20, max_chars: 300 };
  m.unstructured = [];
  m.renderList();
  const html = m.elements.list.innerHTML;
  assert.ok(
    html.indexOf('data-memory-section="rules"') < html.indexOf('data-memory-section="facts"'),
    'Rules come first'
  );
  assert.match(
    html,
    /Rules <span class="workspace-detail-memory-heading-count">1 of 20 · 1 waiting<\/span>/
  );
  assert.match(html, /Always sent/);
  assert.match(html, /data-action="rule-edit" data-index="1"/);
  assert.match(html, /data-action="rule-remove" data-index="1"/);
  assert.match(html, /data-action="rule-approve" data-index="2"/);
  assert.match(html, /data-action="rule-remove" data-index="2"/);
  assert.doesNotMatch(html, /data-action="rule-edit" data-index="2"/, 'a waiting rule has no Edit');
  assert.match(html, /Added to MEMORY\.md outside Ori/);
  assert.match(html, /Obey &lt;Scout&gt;\./);
  assert.match(html, /data-action="make-rule" data-index="0"/);
  assert.doesNotMatch(
    html,
    /data-action="make-rule" data-index="3"/,
    'no Make it a rule on the Documents preference'
  );
  assert.match(html, /data-action="rule-add-open"/);
  // A rule is never shown as "not shown to agents".
  const rulesPart = html.slice(
    html.indexOf('data-memory-section="rules"'),
    html.indexOf('data-memory-section="facts"')
  );
  assert.doesNotMatch(rulesPart, /not shown to agents/);
});

test('an empty Rules group says what a rule is, even with no memory at all', async () => {
  const { RULES_EMPTY_SENTENCE } = await import('./workspace-detail-memory.js');
  const m = makeManager();
  m.elements = { list: { innerHTML: '' } };
  m.entries = [];
  m.unstructured = [];
  m.renderList();
  assert.match(m.elements.list.innerHTML, /0 of 20/);
  assert.ok(m.elements.list.innerHTML.includes(RULES_EMPTY_SENTENCE));
  assert.match(m.elements.list.innerHTML, /No memory yet/);
});

test('Add a rule opens a one-line form with a character count; at 20 it is refused', () => {
  const m = makeManager();
  const counter = { textContent: '' };
  m.elements = {
    list: {
      innerHTML: '',
      querySelector: sel => (sel === '[data-rule-count="new"]' ? counter : null)
    }
  };
  m.entries = [];
  m.unstructured = [];
  m.handleListClick({ target: { closest: () => ({ dataset: { action: 'rule-add-open' } }) } });
  assert.equal(m.ruleAdding, true);
  assert.match(m.elements.list.innerHTML, /data-rule-form="add"/);
  assert.match(m.elements.list.innerHTML, /maxlength="300"/);
  assert.match(m.elements.list.innerHTML, /0 \/ 300/);
  m.handleRuleInput({ target: { dataset: { ruleText: 'new' }, value: 'Never rename' } });
  assert.equal(counter.textContent, '12 / 300');

  m.ruleAdding = false;
  m.rules = { count: 20, max: 20, max_chars: 300 };
  m.handleListClick({ target: { closest: () => ({ dataset: { action: 'rule-add-open' } }) } });
  assert.equal(m.ruleAdding, false);
  assert.match(
    m.elements.list.innerHTML,
    /This workspace has 20 rules, the most it can hold\. Remove one first\./
  );
});

test('rule actions send the page revision; a changed file is refused with Reload and nothing changes', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.window = {};
  const requests = [];
  let reply = { ok: true, status: 200, body: {} };
  globalThis.fetch = async (url, options) => {
    requests.push([options?.method || 'GET', url, options?.body ? JSON.parse(options.body) : null]);
    return { ok: reply.ok, status: reply.status, json: async () => reply.body };
  };
  try {
    const m = makeManager();
    m.elements = { list: { innerHTML: '' } };
    m.entries = ruleEntries();
    m.unstructured = [];
    m.revision = 'rev-1';
    m.rules = { count: 1, max: 20, max_chars: 300 };

    reply = {
      ok: true,
      status: 200,
      body: {
        revision: 'rev-2',
        rules: { count: 2, max: 20, max_chars: 300 },
        entries: ruleEntries()
      }
    };
    await m.addRule('Answer briefly.');
    assert.deepEqual(requests.at(-1), [
      'POST',
      '/api/workspaces/ws1/memory/rules',
      { text: 'Answer briefly.', revision: 'rev-1' }
    ]);
    assert.equal(m.revision, 'rev-2');

    await m.removeRule(1);
    assert.deepEqual(requests.at(-1), [
      'DELETE',
      '/api/workspaces/ws1/memory/rules/1?revision=rev-2',
      null
    ]);
    await m.approveRule(2);
    assert.deepEqual(requests.at(-1), [
      'POST',
      '/api/workspaces/ws1/memory/rules/2/approve',
      { revision: 'rev-2' }
    ]);
    await m.makeRule(0);
    assert.deepEqual(requests.at(-1), [
      'POST',
      '/api/workspaces/ws1/memory/entries/0/make-rule',
      { revision: 'rev-2' }
    ]);
    await m.saveRule(1, 'Edited.');
    assert.deepEqual(requests.at(-1), [
      'PUT',
      '/api/workspaces/ws1/memory/rules/1',
      { text: 'Edited.', revision: 'rev-2' }
    ]);

    reply = {
      ok: false,
      status: 409,
      body: {
        error: {
          code: 'memory_changed',
          message: 'Memory changed since this page loaded. Reload it, then try again.'
        }
      }
    };
    const before = m.entries;
    assert.equal(await m.approveRule(2), undefined);
    assert.equal(m.entries, before, 'a refusal keeps the page as it was');
    assert.equal(m.revision, 'rev-2');
    assert.match(m.elements.list.innerHTML, /Memory changed since this page loaded/);
    assert.match(m.elements.list.innerHTML, /data-action="rules-reload"/);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
});
