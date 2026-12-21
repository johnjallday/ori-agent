import test from 'node:test';
import assert from 'node:assert/strict';
import { noteReviewsHTML } from './note-reviews.js';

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
const expanded = JSON.stringify(['list', 'now', 'a/b']);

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
  const open = noteReviewsHTML({ tickets: [ticket], expanded });
  assert.match(open, /A &amp; B/);
  assert.match(open, /&lt;script&gt;milk&lt;\/script&gt;/);
  assert.match(open, /href="\/notes\/a%2Fb"/);
  const list = { ...ticket, notes: [{ id: 'a/b', summary: '# Buy\n- [ ] Tea\n- Coffee' }] };
  assert.match(noteReviewsHTML({ tickets: [list], expanded }), /Buy · Tea · Coffee/);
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
