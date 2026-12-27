import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityOptions } from './first-checklist.js';
import { scanWorkspaceHints } from './everyday-folders.js';
import { interestPreferences } from './workspace-discovery.js';
import { newBases, createReviewed } from './first-workspaces.js';
import { replyExamples, replyStyles, styleDraft, styleRequest } from './first-reply-style.js';

test('interview scan is local and exposes only host-defined interests with evidence', async t => {
  const controller = new AbortController();
  const hints = [
    { interest: 'audio', evidence: 'I found 2 REAPER projects.' },
    { interest: 'audio', evidence: 'Duplicates' },
    { interest: 'unknown', evidence: 'Unsupported' }
  ];
  const lines = [
    { started: true },
    { progress: { done: 1, total: 3 } },
    {
      scan: { hints, token: 'private', end: 'limit' },
      folders: [
        { key: 'desktop', workspace_id: 'hidden' },
        { key: 'downloads', path: '/user', review: 'witness', note: 'Only in the cloud.' },
        { name: 'Private', suggested: true, why: 'Ignored', interest: 'code' }
      ]
    }
  ];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/personal-assistant/everyday-folders');
    assert.equal(options.method, 'POST');
    assert.equal(options.signal, controller.signal);
    assert.deepEqual(JSON.parse(options.body), { hq: 'home', action: 'scan' });
    return new Response(lines.map(line => JSON.stringify(line)).join('\n'));
  });
  const seen = [];
  const result = await scanWorkspaceHints('home', controller.signal, progress =>
    seen.push(progress)
  );
  assert.deepEqual(seen, [lines[1].progress]);
  assert.deepEqual(result, {
    end: 'limit',
    roots: [
      {
        key: 'downloads',
        review: 'witness',
        problem: undefined,
        note: 'Only in the cloud.',
        linked: false
      },
      { key: 'desktop', review: undefined, problem: undefined, note: undefined, linked: true }
    ],
    ideas: [{ id: 'audio', name: 'Music Production', evidence: hints[0].evidence }]
  });
});

test('an interrupted survey is distinct from a successful scan without evidence', async t => {
  const response = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('{"started":true}\n{"failed":true}')
  );
  await assert.rejects(scanWorkspaceHints('home'), /No scan result/);
  response.mock.mockImplementation(async () => new Response('{"scan":{}}'));
  assert.deepEqual((await scanWorkspaceHints('home')).ideas, []);
});

test('the unscanned checklist has eight options and no inferred selections', () => {
  const all = interestPreferences('home', { getItem: () => null }).saved();
  const options = activityOptions([], all);
  assert.equal(options.length, 8);
  assert.ok(options.every(o => !o.evidence && o.label && o.name));
  const hints = all.map(item => ({ id: item.id, evidence: 'App installed' }));
  all.find(item => item.id === 'notes').disposition = 'hidden';
  all.find(item => item.id === 'code').disposition = 'later';
  const visible = activityOptions(hints, all);
  assert.equal(visible.length, 6);
  assert.ok(
    visible.every(item => item.evidence === 'App installed' && !['notes', 'code'].includes(item.id))
  );
});

test('only included, new general Bases are candidates for the batch', () => {
  const rows = [
    { kind: 'new' },
    { kind: 'base', url: '/already' },
    { kind: 'new-music' },
    undefined,
    { kind: 'new' }
  ].map((target, i) => ({ idea: { name: String(i) }, target }));
  assert.deepEqual(
    newBases(rows, new Set(['4'])).map(row => row.idea),
    [{ name: '0' }]
  );
});

test('an owner change prevents the first submission and every later one', async () => {
  const attempted = [];
  const rows = ['A', 'B'].map(name => ({ idea: { name }, target: { kind: 'new' } }));
  const result = await createReviewed(
    rows,
    new Set(),
    'hq',
    () => false,
    name => attempted.push(name)
  );
  assert.deepEqual(attempted, ['A']);
  assert.deepEqual(result.added, []);
  assert.match(result.problem, /assistant changed/);
});

test('each everyday question has a distinct reply for every style', () => {
  const questions = new Set(replyExamples.map(example => example.question));
  assert.ok(questions.size > 1);
  assert.equal(questions.size, replyExamples.length);
  for (const { question, replies } of replyExamples) {
    assert.ok(question.trim());
    assert.equal(replies.length, replyStyles.length);
    assert.equal(new Set(replies).size, replies.length);
    assert.ok(replies.every(reply => reply.trim()));
  }
});

test('only the reviewed reply goes to Personal HQ and skipping cannot build a request', () => {
  assert.throws(() => styleRequest(null, 45), /Select/);
  assert.equal(replyStyles.length, 4);
  for (const [index, style] of replyStyles.entries()) {
    const request = styleRequest(index, 45);
    assert.equal(request.state_version, 45);
    assert.ok(request.request_id);
    assert.deepEqual(request.rows, [
      {
        row_id: 'communication',
        destination: 'personal_hq',
        category: 'how_you_work',
        text: style.line
      }
    ]);
    assert.doesNotMatch(
      JSON.stringify(request.rows),
      /REAPER|song|routine|priority|personal finance|travel/i
    );
  }
});

test('resume is confined to one HQ and keeps only the choice index', () => {
  const store = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  try {
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: key => store.get(key) ?? null,
        setItem: (key, value) => store.set(key, value),
        removeItem: key => store.delete(key)
      }
    });
    const draft = styleDraft('hq');
    draft.save(null);
    assert.deepEqual(draft.read(), { index: null });
    draft.save(2);
    assert.deepEqual([...store.values()], ['2']);
    assert.deepEqual(draft.read(), { index: 2 });
    assert.equal(styleDraft('another').read(), null);
    draft.clear();
    assert.equal(draft.read(), null);
  } finally {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else delete globalThis.sessionStorage;
  }
});
