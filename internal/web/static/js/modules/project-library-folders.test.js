// Tests for project-library-folders.js: the Songs list's foot line and the
// words of the picture of a linked folder after its folders follow the groups.
//   node --test internal/web/static/js/modules/project-library-folders.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  closeFirstLine,
  destinationText,
  foldersLineView,
  moveLabel,
  movedReceipt,
  pictureSummary,
  planLine,
  scanText,
  setUpMoving,
  stayReason,
  ticked,
  unableText,
  undoneReceipt,
  workingText
} from './project-library-folders.js';

const WORDS = {
  source: 'package',
  noun: 'Song',
  noun_plural: 'Songs',
  roster_title: 'Songs and assistants',
  facts: [],
  fields: []
};

const songsOf = (...names) => names.map(name => ({ name }));

// The acceptance demo's picture: three new year folders and the older versions.
const PICTURE = {
  root_id: 'music',
  label: 'Music Projects',
  id: 'f_1',
  scanned_at: '2026-12-05T12:00:00Z',
  folders: [
    { name: 'Albums', songs: 15 },
    { name: 'Clients', songs: 6 }
  ],
  loose: 19,
  destinations: [
    {
      id: 'd_2025',
      name: '2025',
      kind: 'year',
      new: true,
      songs: [
        { name: 'Glass Hours' },
        { name: 'Loose Idea', set_up: true },
        { name: 'Paper Moons' },
        { name: 'Second Wind' }
      ]
    },
    { id: 'd_2024', name: '2024', kind: 'year', new: true, songs: songsOf('A', 'B', 'C', 'D') },
    {
      id: 'd_2023',
      name: '2023',
      kind: 'year',
      new: true,
      songs: songsOf('E', 'F', 'G', 'H', 'I')
    },
    {
      id: 'd_older',
      name: 'Older versions',
      kind: 'older',
      new: true,
      songs: songsOf('a', 'b', 'c', 'd', 'e', 'f')
    }
  ],
  stays: [],
  moves: 19
};

test('the foot line shows under a list grouped by Year or by Folder when something would move', () => {
  const answer = { folders: [{ root_id: 'music', label: 'Music Projects', moves: 19 }] };
  for (const grouping of ['year', 'folder']) {
    const view = foldersLineView(answer, { grouping });
    assert.equal(view.visible, true);
    assert.equal(
      view.text,
      'The folders on this Mac can follow these groups. Nothing moves until you say so.'
    );
    assert.equal(view.button, 'Make the folders match');
    assert.equal(view.disabled, false);
    assert.equal(view.reason, '');
  }
  // No grouping, the tags grouping, nothing to move, or the picture open: no line.
  for (const [given, options] of [
    [answer, { grouping: '' }],
    [answer, { grouping: 'tags' }],
    [{ folders: [{ root_id: 'music', label: 'Music Projects', moves: 0 }] }, { grouping: 'year' }],
    [{ folders: [] }, { grouping: 'year' }],
    [null, { grouping: 'year' }],
    [answer, { grouping: 'year', open: true }]
  ]) {
    assert.deepEqual(foldersLineView(given, options), { visible: false });
  }
});

test('the link is disabled with one line that says why when no linked folder can move from here', () => {
  const view = foldersLineView(
    { folders: [{ root_id: 'music', label: 'Music Projects', moves: 4, unable: 'away' }] },
    { grouping: 'year' }
  );
  assert.equal(view.visible, true);
  assert.equal(view.disabled, true);
  assert.equal(view.reason, 'Music Projects isn’t connected right now, so its folders can’t move.');
  // One folder that can move is enough for the link.
  const several = foldersLineView(
    {
      folders: [
        { root_id: 'a', label: 'A', moves: 2, unable: 'away' },
        { root_id: 'b', label: 'B', moves: 3 }
      ]
    },
    { grouping: 'folder' }
  );
  assert.equal(several.disabled, false);
  assert.equal(several.folders.length, 2);
  assert.equal(
    unableText('read_only'),
    'This Base can’t be changed right now, so its folders can’t move.'
  );
  assert.equal(
    unableText('not_this_mac'),
    'Folders move only from Ori on the Mac that holds them.'
  );
  assert.equal(
    unableText('not_browsable', 'Music Projects'),
    'Files can’t open Music Projects, so its folders can’t move from here.'
  );
  assert.equal(unableText(''), '');
});

test('each folder of the move says whether it is new and how many move in, or that they stay', () => {
  const [y2025, , , older] = PICTURE.destinations;
  assert.equal(destinationText(y2025, true, WORDS), '2025 · new folder · 4 songs move in');
  assert.equal(
    destinationText(older, true, WORDS),
    'Older versions · new folder · 6 older versions move in'
  );
  assert.equal(
    destinationText({ ...y2025, new: false, songs: songsOf('One') }, true, WORDS),
    '2025 · already there · 1 song moves in'
  );
  assert.equal(
    destinationText(PICTURE.destinations[2], false, WORDS),
    '2023 · not made · 5 songs stay where they are'
  );
});

test('unticking a folder takes its songs out of the button and the line that says how many go where', () => {
  assert.equal(moveLabel(ticked(PICTURE, new Set()).moves), 'Move 19 folders');
  assert.equal(
    planLine(PICTURE, new Set()),
    '4 folders go into 2025, 4 into 2024, 5 into 2023 and 6 into Older versions.'
  );
  const off = new Set(['d_2023']);
  assert.equal(moveLabel(ticked(PICTURE, off).moves), 'Move 14 folders');
  assert.equal(
    planLine(PICTURE, off),
    '4 folders go into 2025, 4 into 2024 and 6 into Older versions.'
  );
  const all = new Set(PICTURE.destinations.map(dest => dest.id));
  assert.equal(ticked(PICTURE, all).moves, 0);
  assert.equal(planLine(PICTURE, all), 'Every folder is unticked, so nothing would move.');
  assert.equal(moveLabel(1), 'Move 1 folder');
});

test('a set-up song that moves gets the line a move in Files shows', () => {
  assert.deepEqual(setUpMoving(PICTURE, new Set()), ['Loose Idea']);
  assert.equal(
    closeFirstLine(setUpMoving(PICTURE, new Set()), 'REAPER'),
    'Close “Loose Idea” in REAPER first, or it may be saved back to the old place.'
  );
  assert.deepEqual(setUpMoving(PICTURE, new Set(['d_2025'])), []);
  assert.equal(closeFirstLine([]), '');
  assert.equal(
    closeFirstLine(['A', 'B']),
    'Close “A” and “B” first, or they may be saved back to the old place.'
  );
});

test('each song that stays says why', () => {
  const cases = [
    [{ reason: 'away' }, 'its folder wasn’t found at the last scan'],
    [{ reason: 'no_save_date' }, 'it has no save date, so it has no year'],
    [{ reason: 'pair' }, 'it looks like a version of another song here; review them first'],
    [{ reason: 'name_taken', into: '2024' }, '2024 already holds a folder with its name'],
    [{ reason: 'song_named', into: '2023' }, 'a project folder is already named 2023'],
    [
      { reason: 'limit' },
      'one move takes at most 500 folders; make the folders match again for the rest'
    ],
    [
      { reason: 'side_by_side' },
      'its project sits beside others in one folder, and moving that folder would move them too'
    ]
  ];
  for (const [stay, words] of cases) assert.equal(stayReason(stay, WORDS), words);
});

test('the picture says which scan it is drawn from and that nothing has moved', () => {
  const said = scanText('2026-12-05T12:00:00Z', 'en-GB');
  assert.match(said, /^Drawn from the scan of 5 December 2026 at \d\d:\d\d\. Nothing has moved\.$/);
  assert.equal(
    scanText(''),
    'Drawn from what Ori last saved about this folder. Nothing has moved.'
  );
});

test('the receipt says how many folders moved, with Undo all, and names each one that stayed', () => {
  const undo = { workspace_id: 'station', dir_id: 'anchor', move_id: 'm1', text: 'Moved 14 items' };
  assert.deepEqual(movedReceipt({ moved: 14, total: 14, outcomes: [], undo }), {
    text: '14 folders moved',
    undo,
    details: []
  });
  const partial = movedReceipt({
    moved: 13,
    total: 14,
    undo,
    unmatched: ['Low Tide'],
    outcomes: [
      {
        name: 'Glass Hours',
        result: 'stayed',
        message: 'It was renamed, moved or replaced since the picture was drawn.'
      },
      { name: 'Loose Idea', result: 'moved' }
    ]
  });
  assert.equal(partial.text, '13 of 14 folders moved');
  assert.deepEqual(partial.details, [
    '“Glass Hours” stayed where it is: It was renamed, moved or replaced since the picture was drawn.',
    'Ori could not match “Low Tide” at the new place; it shows as not available until a Rescan finds it.'
  ]);
  // Nothing moved: no Undo to offer.
  const none = movedReceipt({ moved: 0, total: 2, outcomes: [], undo: null });
  assert.equal(none.text, 'Nothing was moved.');
  assert.equal(none.undo, null);
  // An Undo line missing what names it is not offered.
  assert.equal(movedReceipt({ moved: 1, total: 1, undo: { move_id: 'm1' } }).undo, null);
});

test('Undo all says every folder is back, or which stayed and why', () => {
  assert.equal(
    undoneReceipt({ back: 14, not_back: 0, outcomes: [] }).text,
    'Undone: all 14 folders are back where they were'
  );
  assert.equal(
    undoneReceipt({ back: 1, not_back: 0 }).text,
    'Undone: the folder is back where it was'
  );
  const partial = undoneReceipt({
    back: 13,
    not_back: 1,
    outcomes: [
      { name: 'Song', result: 'stayed', message: 'Its old place is taken.' },
      {
        name: '2024',
        result: 'kept',
        message: 'The new folder “2024” stays because something else is in it now.'
      }
    ]
  });
  assert.equal(partial.text, 'Undone: 13 of 14 folders put back');
  assert.deepEqual(partial.details, [
    '“Song” stayed where it is: Its old place is taken.',
    'The new folder “2024” stays because something else is in it now.'
  ]);
  assert.equal(undoneReceipt({ back: 0, not_back: 2 }).text, 'Nothing was put back.');
});

test('a long move says it takes a while', () => {
  assert.equal(workingText('Moving', 14), 'Moving 14 folders…');
  assert.equal(
    workingText('Moving', 60),
    'Moving 60 folders… This takes a few seconds. Keep this window open.'
  );
  assert.equal(
    workingText('Putting back', 500),
    'Putting back 500 folders… This can take a minute. Keep this window open.'
  );
  assert.equal(workingText('Putting back', 0), 'Putting back the folders…');
});

test('the picture is said in words for a screen reader', () => {
  assert.equal(
    pictureSummary(PICTURE, new Set(['d_2023']), WORDS),
    'Now Music Projects holds Albums with 15 songs, Clients with 6 songs, 19 folders directly inside. ' +
      'After the move: 2025 · new folder · 4 songs move in; 2024 · new folder · 4 songs move in; ' +
      '2023 · not made · 5 songs stay where they are; Older versions · new folder · 6 older versions move in.'
  );
});
