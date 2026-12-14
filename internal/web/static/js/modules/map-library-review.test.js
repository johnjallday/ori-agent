import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TAKE_LIMIT,
  assistantRow,
  countNoun,
  leftOutLine,
  otherTeamLine,
  reviewTake,
  reviewWords,
  takenLine,
  teamSplit
} from './map-library-review.js';

const song = { one: 'song', many: 'songs' };
const rows = [
  { id: 'a', name: 'Album-1', kind: 'setup', files: ['Album-1.rpp'], file: 'Album-1.rpp' },
  { id: 'b', name: 'Album-2', kind: 'setup', files: ['Album-2.rpp', 'Album-2 old.rpp'] },
  { id: 'c', name: 'Mixed', kind: 'file_choice', files: ['Mixed.rpp', 'Mixed.logicx'] },
  { id: 'd', name: 'On map', kind: 'connected', files: [] },
  { id: 'e', name: 'Logic Sketch', kind: 'dashboard', files: [], state: 'unsupported_format' },
  {
    id: 'f',
    name: 'Needs REAPER',
    kind: 'dashboard',
    files: [],
    state: 'project_provider_unavailable',
    integration: { display_name: 'REAPER' }
  },
  {
    id: 'g',
    name: 'Gone',
    kind: 'dashboard',
    files: [],
    state: 'unavailable',
    reason: 'The last scan did not find its folder.'
  }
];

test('the review takes what can go on the map and names the rest with its reason', () => {
  const view = reviewTake(rows);
  assert.deepEqual(
    view.take.map(item => [item.id, item.file]),
    [
      ['a', 'Album-1.rpp'],
      ['b', 'Album-2.rpp']
    ]
  );
  assert.deepEqual(
    view.leftOut.map(item => [item.name, item.reason]),
    [
      ['Mixed', 'its project file has to be chosen between apps'],
      ['Logic Sketch', 'no app on this Base opens it'],
      ['Needs REAPER', 'it needs the REAPER integration'],
      ['Gone', 'the last scan did not find its folder']
    ]
  );
  assert.deepEqual(
    view.onMap.map(item => item.id),
    ['d']
  );
  assert.equal(view.over, 0);
});

test('ticked songs are the only ones taken; a chosen file takes a file-choice song', () => {
  const view = reviewTake(rows, { only: new Set(['b', 'c', 'e']), chosen: { c: 'Mixed.rpp' } });
  assert.deepEqual(
    view.take.map(item => [item.id, item.file]),
    [
      ['b', 'Album-2.rpp'],
      ['c', 'Mixed.rpp']
    ]
  );
  assert.deepEqual(
    view.leftOut.map(item => item.id),
    ['e']
  );
  // A file the song does not have is never taken.
  assert.deepEqual(reviewTake(rows, { only: new Set(['c']), chosen: { c: 'Other.rpp' } }).take, []);
});

test('one song from its row is asked for its file instead of being left out', () => {
  const view = reviewTake([rows[2]], { single: true });
  assert.equal(view.take.length, 0);
  assert.equal(view.leftOut.length, 0);
  assert.deepEqual(
    view.choosing.map(item => item.id),
    ['c']
  );
});

test('a press takes at most the one-action limit and counts the rest', () => {
  const many = Array.from({ length: TAKE_LIMIT + 7 }, (_, i) => ({
    id: `s${i}`,
    name: `Song ${i}`,
    kind: 'setup',
    files: ['x.rpp']
  }));
  const view = reviewTake(many);
  assert.equal(view.take.length, TAKE_LIMIT);
  assert.equal(view.over, 7);
  assert.equal(
    takenLine({ taken: TAKE_LIMIT, over: 7, unread: 33, noun: song }),
    'This press takes 100 songs. 40 more are left in your list for another press.'
  );
  assert.equal(takenLine({ taken: 3 }), '');
});

test('the left-out line groups names by reason and keeps them in the list', () => {
  assert.equal(leftOutLine([]), '');
  assert.equal(
    leftOutLine([{ name: 'Logic Sketch', reason: 'no app on this Base opens it' }]),
    'Not included: Logic Sketch (no app on this Base opens it). It stays in your list.'
  );
  const seven = Array.from({ length: 7 }, (_, i) => ({ name: `S${i}`, reason: 'r' }));
  assert.equal(
    leftOutLine([...seven, { name: 'X', reason: 'q' }]),
    'Not included: S0, S1, S2, S3, S4 and 2 more (r); X (q). They stay in your list.'
  );
});

test('the title and the press say "on the map" in the Base’s words', () => {
  assert.deepEqual(reviewWords(rows.slice(0, 2), song), {
    title: 'Put 2 songs on the map',
    button: 'Put 2 on the map'
  });
  assert.deepEqual(reviewWords([rows[0]], song), {
    title: 'Put Album-1 on the map',
    button: 'Put on the map'
  });
  assert.equal(reviewWords([], song).title, 'Nothing to put on the map');
  assert.equal(countNoun(1, song), '1 song');
  assert.equal(countNoun(3), '3 projects');
});

test('the assistant row joins, hires once, or gives the reason with no switch', () => {
  const digest = 'd'.repeat(64);
  const join = assistantRow(
    {
      plan: 'join',
      agentName: 'REAPER Assistant',
      roleLabel: 'REAPER Assistant',
      teamDigest: digest
    },
    7,
    { noun: song }
  );
  assert.equal(join.title, 'REAPER Assistant joins these 7');
  assert.ok(join.can && join.on);
  assert.match(join.detail, /No new agent is made/);
  const create = assistantRow(
    {
      plan: 'create',
      agentName: 'REAPER Assistant',
      roleLabel: 'REAPER Assistant',
      teamDigest: digest
    },
    7,
    { noun: song }
  );
  assert.equal(create.title, 'Hire REAPER Assistant for these 7');
  assert.match(create.detail, /made with the first song and shared by all 7/);
  const off = assistantRow(
    {
      plan: 'off',
      roleLabel: 'REAPER Assistant',
      message: 'Adding the shared assistant is switched off on this Base.'
    },
    7,
    { noun: song }
  );
  assert.equal(off.can, false);
  assert.equal(off.title, 'No REAPER Assistant on these 7');
  assert.match(off.detail, /switched off/);
  // Never asked: the press folds in the Base's first approval; the row says
  // who is hired, what else the approval covers and where to turn it off.
  const first = assistantRow(
    {
      plan: 'none',
      canReviewSharing: true,
      agentName: 'REAPER Assistant 2',
      roleLabel: 'REAPER Assistant',
      teamDigest: digest
    },
    7,
    { noun: song }
  );
  assert.equal(first.kind, 'first');
  assert.ok(first.can && first.on && first.first);
  assert.equal(first.title, 'Hire REAPER Assistant for these 7');
  assert.match(first.detail, /“REAPER Assistant 2”/);
  assert.match(first.detail, /also joins songs you put on the map from this Base later/);
  assert.match(first.detail, /Turn that off in Team and settings/);
  const firstOff = assistantRow(
    { plan: 'none', canReviewSharing: true, roleLabel: 'REAPER Assistant', teamDigest: digest },
    7,
    { on: false, noun: song }
  );
  assert.match(firstOff.detail, /Nothing is approved and nobody is hired/);
  // No first grant without the team it would approve.
  assert.equal(
    assistantRow({ plan: 'none', canReviewSharing: true, roleLabel: 'REAPER Assistant' }, 7).can,
    false
  );
  const switchedOff = assistantRow(
    {
      plan: 'join',
      agentName: 'REAPER Assistant',
      roleLabel: 'REAPER Assistant',
      teamDigest: digest
    },
    1,
    { on: false, noun: song }
  );
  assert.equal(switchedOff.title, 'No REAPER Assistant on this song');
  assert.equal(switchedOff.on, false);
});

// plain-song-team R16: each song gets its own team's assistant, so a review of
// several songs counts each team's songs and says who joins which.
const REAPER_TEAM = 'plugin:reaper-plugin:reaper-song';
const PLAIN_TEAM = 'plugin:music-project-management:plain-song';
const songAssistantPlan = {
  plan: 'join',
  agentName: 'Song Assistant',
  roleLabel: 'Song Assistant',
  teamDigest: 'e'.repeat(64),
  blueprintId: PLAIN_TEAM
};
const reaperPlan = {
  plan: 'join',
  agentName: 'REAPER Assistant',
  roleLabel: 'REAPER Assistant',
  teamDigest: 'c'.repeat(64),
  blueprintId: REAPER_TEAM,
  others: [songAssistantPlan]
};

test('teamSplit counts each team’s songs and keeps the press on the main team', () => {
  const take = [
    { id: 'a', blueprintId: REAPER_TEAM },
    { id: 'b', blueprintId: REAPER_TEAM },
    { id: 'c', blueprintId: PLAIN_TEAM }
  ];
  const mixed = teamSplit(reaperPlan, take);
  assert.equal(mixed.main, reaperPlan);
  assert.equal(mixed.mainCount, 2);
  assert.deepEqual(mixed.others, [{ plan: songAssistantPlan, count: 1 }]);
  // Songs of one other team alone are that team's own review.
  const plainOnly = teamSplit(reaperPlan, [take[2]]);
  assert.equal(plainOnly.main, songAssistantPlan);
  assert.equal(plainOnly.mainCount, 1);
  assert.deepEqual(plainOnly.others, []);
  // A Base with one team, or rows with no team read, count as before.
  const { others: _, ...single } = reaperPlan;
  assert.deepEqual(teamSplit(single, take), { main: single, mainCount: 3, others: [] });
  assert.equal(teamSplit(reaperPlan, [{ id: 'x' }]).mainCount, 1);
});

test('otherTeamLine joins only an assistant the Base already has, with the press asking', () => {
  assert.deepEqual(otherTeamLine(songAssistantPlan, 1, { noun: song }), {
    joins: true,
    name: 'Song Assistant',
    title: 'Song Assistant joins this song',
    detail: 'Your Base already has it. No new agent is made.'
  });
  const off = otherTeamLine(songAssistantPlan, 2, { on: false, noun: song });
  assert.equal(off.joins, false);
  assert.equal(off.title, 'No Song Assistant on these 2');
  const notHired = otherTeamLine({ ...songAssistantPlan, plan: 'create' }, 2, { noun: song });
  assert.equal(notHired.joins, false);
  assert.equal(notHired.detail, 'It is not hired yet. Add it in Team and settings.');
  const never = otherTeamLine(
    { ...songAssistantPlan, plan: 'none', message: 'Sharing is off for this Base.' },
    1,
    { noun: song }
  );
  assert.equal(never.title, 'No Song Assistant on this song');
  assert.equal(never.detail, 'Sharing is off for this Base.');
});
