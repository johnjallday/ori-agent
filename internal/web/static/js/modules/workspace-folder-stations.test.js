import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FOLDER_BUILDING_LIMIT,
  folderBuildings,
  folderStationKey,
  folderStationPosition,
  folderStationNarrowPosition,
  folderStationState
} from './workspace-folder-stations.js';

const dir = (id, extra = {}) => ({ id, name: id, source: 'reference', access: 'write', ...extra });

// FR-28: a pending or failed read draws no folder buildings, and is never "no
// folders".
test('nothing is drawn before the folders were read', () => {
  for (const loaded of [false, undefined])
    assert.deepEqual(folderBuildings({ directories: [dir('a')], loaded }), { shown: [], more: 0 });
  assert.deepEqual(folderBuildings({ directories: null, loaded: true }), { shown: [], more: 0 });
});

// FR-21, FR-22: every folder linked directly gets one, the anchored folder
// first; the workspace's own folder, a folder already drawn as a workspace and
// a legacy attachment do not.
test('which folders get a building, anchored folder first', () => {
  const { shown, more } = folderBuildings({
    loaded: true,
    anchorId: 'anchor',
    directories: [
      dir('own', { internal: true }),
      dir('demos'),
      dir('fed', { on_map: true }),
      dir('legacy', { source: 'attachment' }),
      dir('anchor', { access: 'read' })
    ]
  });
  assert.deepEqual(
    shown.map(d => d.id),
    ['anchor', 'demos']
  );
  assert.equal(more, 0);
});

// FR-25: at most four, the rest behind "More folders".
test('a fifth folder goes behind More folders', () => {
  const directories = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => dir(id));
  const { shown, more } = folderBuildings({ loaded: true, directories });
  assert.equal(FOLDER_BUILDING_LIMIT, 4);
  assert.deepEqual(
    shown.map(d => d.id),
    ['a', 'b', 'c', 'd']
  );
  assert.equal(more, 2);
});

// FR-26, FR-63: the sign says what agents can do, or that the folder is away.
test('what a building says', () => {
  assert.equal(folderStationState(dir('a')).sign, 'Linked folder');
  assert.equal(folderStationState(dir('a', { access: 'read' })).sign, 'Linked folder · read only');
  assert.equal(
    folderStationState(dir('a', { access: 'read' }), { anchored: true }).sign,
    'Anchored folder'
  );
  const away = folderStationState(dir('a', { missing: true }), { anchored: true });
  assert.equal(away.sign, 'Folder not found');
  assert.match(away.description, /Relink/);
  assert.equal(folderStationKey('d1'), 'folder:d1');
});

// The demos found a bottom row under a group map's zoom controls and below the
// fold, then a single column whose buildings touched on a short map: two
// columns three high stay above the controls and apart.
test('on a narrow map, unmoved buildings take rows below the commander’s card', () => {
  const spots = [0, 1, 2, 3, 4].map(folderStationNarrowPosition);
  for (const spot of spots) {
    assert.ok(spot.y >= 0.68, `y=${spot.y} below the card (58% of the field + half a building)`);
    assert.ok(spot.y <= 0.905, `y=${spot.y} inside the field's clamp`);
  }
  assert.equal(new Set(spots.map(spot => `${spot.x},${spot.y}`)).size, 5);
  assert.deepEqual(folderStationNarrowPosition(9), folderStationNarrowPosition(4));
});

test('new buildings stand apart at the left, above the bottom controls', () => {
  const spots = [0, 1, 2, 3, 4].map(folderStationPosition);
  for (const spot of spots) {
    assert.ok(spot.x <= 0.25, `x=${spot.x} clear of the right-hand column`);
    assert.ok(spot.y >= 0.22 && spot.y <= 0.7, `y=${spot.y} above the bottom controls`);
  }
  for (const [i, a] of spots.entries())
    for (const b of spots.slice(i + 1))
      assert.ok(
        Math.abs(a.x - b.x) >= 0.15 || Math.abs(a.y - b.y) >= 0.22,
        'buildings keep their distance'
      );
  assert.equal(new Set(spots.map(spot => `${spot.x},${spot.y}`)).size, 5);
});
