import test from 'node:test';
import assert from 'node:assert/strict';
import { bindNoteReviews, decideReview, noteReviewsHTML } from './note-reviews.js';

const ticket = {
  id: 'list',
  run_id: 'now',
  title: '<List>',
  number: 3,
  state: 'review',
  version: 4,
  legal_transitions: ['done', 'in_progress'],
  notes: [{ id: 'a/b', name: 'A & B', summary: '<script>milk</script>' }]
};
const expanded = JSON.stringify(['list', 'now', 4, 'a/b']);

test('Review leads; only a finished note expands, and only for the exact attempt', () => {
  const writing = { ...ticket, id: 'other', state: 'in_progress' };
  const html = noteReviewsHTML({ tickets: [writing, ticket] });
  assert.match(html, /Notes to review.*Ticket #3 · &lt;List&gt;.*Review.*Being written/s);
  assert.doesNotMatch(html, /milk|Open the note/);
  assert.doesNotMatch(noteReviewsHTML({ tickets: [writing], expanded }), /<button|<a |milk/);
  assert.doesNotMatch(
    noteReviewsHTML({ tickets: [{ ...ticket, run_id: 'later' }], expanded }),
    /milk/
  );
  const open = noteReviewsHTML({ tickets: [ticket], expanded, slug: 'test kitchen' });
  assert.match(open, /A &amp; B/);
  assert.match(open, /&lt;script&gt;milk&lt;\/script&gt;/);
  assert.match(open, /href="\/workspaces\/test%20kitchen\/notes\/a%2Fb"/);
  const list = { ...ticket, notes: [{ id: 'a/b', summary: '# Buy\n- [ ] Tea\n- Coffee' }] };
  assert.match(noteReviewsHTML({ tickets: [list], expanded }), /Buy · Tea · Coffee/);
});

test('expanded changes show actual names and passages as text, not the excerpt or HTML', () => {
  const note = {
    ...ticket.notes[0],
    changes: [
      { name: true, removed: '<Old>', added: 'A & B' },
      { removed: '2 lemons', added: '4 lemons' },
      { added: '<img onerror=alert()>' }
    ]
  };
  const tickets = [{ ...ticket, notes: [note] }];
  assert.doesNotMatch(noteReviewsHTML({ tickets }), /lemons/);
  const html = noteReviewsHTML({ tickets, expanded });
  assert.match(html, /Old name.*&lt;Old&gt;.*New name.*A &amp; B/s);
  assert.match(html, /Removed.*2 lemons.*Added.*4 lemons.*&lt;img/s);
  assert.doesNotMatch(html, /<img|milk/);
  assert.match(html, /Open the note.*Looks good.*Ask for changes/s);
});

test('a ticket named for its one output lists the note title once', () => {
  const html = noteReviewsHTML({ tickets: [{ ...ticket, title: 'A & B' }] });
  assert.equal(html.split('A &amp; B').length, 2);
  assert.match(html, /Ticket #3/);
});

test('empty lists are quiet and unavailable notes leave no stale actions', () => {
  assert.equal(noteReviewsHTML({ tickets: [] }), '');
  const failed = noteReviewsHTML({ tickets: [ticket], expanded, failed: true });
  assert.match(failed, /Retry/);
  assert.doesNotMatch(failed, /data-review-toggle|Open the note/);
  const missing = noteReviewsHTML({
    tickets: [{ ...ticket, notes: [{ unavailable: true }] }],
    expanded
  });
  assert.match(missing, /Note unavailable/);
  assert.doesNotMatch(missing, /<button|<a /);
  const empty = { ...ticket, notes: [{ id: 'a/b' }] };
  assert.match(noteReviewsHTML({ tickets: [empty], expanded }), /This note is empty/);
});

test('decisions cover a ticket and require its legal moves, readable outputs and version', () => {
  const multi = { ...ticket, notes: [...ticket.notes, { id: 'b', name: 'Backup' }] };
  const html = t => noteReviewsHTML({ tickets: [t], expanded });
  assert.match(html(multi), /all 2 notes on this ticket/);
  assert.match(html(multi), /Looks good.*Ask for changes/s);
  assert.doesNotMatch(html({ ...ticket, legal_transitions: ['done'] }), /Ask for changes/);
  assert.doesNotMatch(html({ ...ticket, version: 0 }), /data-review-move/);
  assert.doesNotMatch(
    html({ ...multi, notes: [...multi.notes, { unavailable: true }] }),
    /data-review-move/
  );
});

test('both decisions use only the versioned owning ticket transition; stale or foreign previews do nothing', async t => {
  const moves = [];
  let data = { workspace_id: 'w', tickets: [ticket] };
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/workspaces/w/note-reviews');
    return { ok: true, json: async () => data };
  });
  const api = {
    transition: async (...args) => {
      moves.push(args);
      return { id: ticket.id, owningWorkspaceId: 'w', state: args[2] };
    }
  };
  const move = (to, current = true) => decideReview(api, 'w', ticket, to, () => current);
  await move('in_progress');
  await move('done');
  await move('done', false);
  await move('cancelled');
  for (const change of [
    { version: 5 },
    { run_id: 'new' },
    { notes: [{ unavailable: true }] },
    { notes: [{ ...ticket.notes[0], updated_at: 'later' }] }
  ]) {
    data.tickets = [{ ...ticket, ...change }];
    await assert.rejects(move('done'), /Review changed/);
  }
  data = { workspace_id: 'other', tickets: [ticket] };
  await assert.rejects(move('done'), /Wrong workspace/);
  assert.deepEqual(moves, [
    ['w', 'list', 'in_progress', { version: 4, noteReviewRunId: 'now' }],
    ['w', 'list', 'done', { version: 4, noteReviewRunId: 'now' }]
  ]);
});

test('restore submits identifiers once and reopens the restored note without a stale action', async t => {
  const previous = globalThis.document;
  globalThis.document = { activeElement: null };
  t.after(() => {
    globalThis.document = previous;
  });
  const changed = { ...ticket.notes[0], changes: [{ removed: 'two', added: 'four' }] };
  let latest = { ...ticket, notes: [changed, { id: 'sibling' }] };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.method === 'POST') {
      requests.push([url, JSON.parse(options.body)]);
      latest = { ...ticket, notes: [{ id: changed.id, restored: true }, { id: 'sibling' }] };
      return { status: 204 };
    }
    return { ok: true, json: async () => ({ workspace_id: 'w', tickets: [latest] }) };
  });
  let click;
  const host = {
    isConnected: true,
    contains: () => false,
    addEventListener: (_, handler) => (click = handler)
  };
  const c = {
    container: { querySelector: () => host },
    workspaceId: () => 'w',
    workspaceSlug: () => 'kitchen',
    viewMode: 'details'
  };
  bindNoteReviews(c);
  t.after(() => c.noteReviews.stop());
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  const press = dataset =>
    click({ target: { closest: () => ({ dataset, hasAttribute: () => false }) } });
  press({ reviewToggle: expanded });
  assert.match(host.innerHTML, /Put it back/);
  press({ reviewRestore: expanded });
  press({ reviewRestore: expanded });
  await settle();
  assert.deepEqual(requests, [
    [
      '/api/workspaces/w/note-reviews/restore',
      { ticket_id: 'list', version: 4, run_id: 'now', note_id: 'a/b' }
    ]
  ]);
  assert.match(host.innerHTML, /Put back as approved.*Open the note.*all 2 notes/s);
  assert.doesNotMatch(host.innerHTML, /Put it back/);
  let decision;
  await decideReview(
    {
      transition: (...args) => {
        decision = args[3];
        return { id: 'list', owningWorkspaceId: 'w', state: 'done' };
      }
    },
    'w',
    latest,
    'done',
    () => true
  );
  assert.deepEqual(decision.restoredNoteIds, ['a/b']);
});

test('an open preview survives a normal refresh but cannot silently adopt another version', async t => {
  const previous = globalThis.document;
  globalThis.document = { activeElement: null };
  t.after(() => {
    globalThis.document = previous;
  });
  let latest = ticket;
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ workspace_id: 'w', tickets: [latest] })
  }));
  const host = { isConnected: true, contains: () => false, addEventListener: () => {} };
  const c = {
    container: { querySelector: () => host },
    workspaceId: () => 'w',
    workspaceSlug: () => 'kitchen',
    viewMode: 'details'
  };
  bindNoteReviews(c);
  t.after(() => c.noteReviews.stop());
  await new Promise(resolve => setImmediate(resolve));
  c.noteReviews.expanded = expanded;
  await c.noteReviews.refresh();
  assert.match(host.innerHTML, /Looks good/);
  latest = { ...ticket, version: 5 };
  await c.noteReviews.refresh();
  assert.doesNotMatch(host.innerHTML, /Looks good/);
  assert.match(host.innerHTML, /changed/);
});
