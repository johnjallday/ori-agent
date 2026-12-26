import assert from 'node:assert/strict';
import test from 'node:test';
import { olderCaptures } from './desktop-workbench.js';
import { checkedShots, pendingCollection, recentWork } from './assistant-folder-results.js';

test('offer only an unsaved collection from a versioned first look', () => {
  const folders = ['Studio audio', 'Studio keys'];
  const saved = { id: 'old', group: { collection_id: 'stored' }, folders };
  const suggested = { id: 'offer', name: 'Sessions', folders };
  const report = {
    revision: 'today',
    folders,
    suggestions: [saved, suggested],
    group: saved.group
  };
  const choice = pendingCollection(report);
  assert.equal(choice.suggestion.id, 'offer');
  assert.equal(choice.group_name, 'Sessions');
  assert.deepEqual(choice.members, folders);
  assert.equal(choice.revision, 'today');
  assert.equal(pendingCollection({ ...report, revision: '' }), null);
  assert.equal(pendingCollection({ ...report, suggestions: [saved] }), null);
  assert.equal(
    pendingCollection({ revision: 'old', members: folders, folders, suggestions: [saved] }),
    null
  );
  assert.equal(pendingCollection(null), null);
});

test('resume the newest active project and keep pinned files and captures out of loose work', () => {
  const file = (name, day, props) => ({ name, modified: '2026-01-0' + day, ...props });
  const rows = [
    file('old', 1, { work_id: 'early' }),
    file('new', 5, { work_id: 'current' }),
    file('older', 2, { work_id: 'current' }),
    file('done', 6, { work_id: 'archive' }),
    file('pinned', 8, { kept: true }),
    file('shot', 7, { capture: true }),
    file('draft', 3),
    file('latest', 4)
  ];
  const { groups, loose } = recentWork({
    work: [{ id: 'early' }, { id: 'current' }, { id: 'archive', finished: true }],
    rows
  });
  assert.deepEqual(
    groups.map(g => g.id),
    ['current', 'early']
  );
  assert.deepEqual(
    groups[0].rows.map(r => r.name),
    ['new', 'older']
  );
  assert.deepEqual(
    loose.map(r => r.name),
    ['latest', 'draft']
  );
  assert.equal(rows[0].name, 'old');
});

test('older captures follow the saved Desktop cutoff and exclude pins and project members', () => {
  const recent = { capture: true, name: 'Screenshot 2020-01-01.png' };
  const older = { capture: true, name: 'Screenshot.png', group: 'Screenshots' };
  assert.deepEqual(
    olderCaptures([recent, { ...older, kept: true }, { ...older, work_id: 'active' }, older]),
    [older]
  );
});

test('the chat answer states the saved wait in its own unit', () => {
  assert.match(checkedShots({ wait: '30 minutes' }), /more than 30 minutes ago\./);
  assert.match(checkedShots({ wait: '1 day' }), /more than 1 day ago\./);
  assert.doesNotMatch(checkedShots(undefined), /undefined|\d/);
});
