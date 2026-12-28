import assert from 'node:assert/strict';
import test from 'node:test';
import { destination, destinationKey } from './workspace-destination.js';
import {
  activeIdeas,
  interestPreferences,
  workspaceIdeas,
  namedInterest
} from './workspace-discovery.js';

test('suggest one broad workspace per interest, favoring local evidence', () => {
  const hints = [
    { interest: 'audio', evidence: 'I found 2 REAPER projects.' },
    { interest: 'code', evidence: 'I found 6 software projects.' }
  ];
  const rows = [
    { suggested: true, interest: 'audio', why: 'Another project', label: 'Album' },
    { suggested: true, interest: 'learning', why: 'Course folders', label: 'Biology' },
    { suggested: true, interest: 'travel', why: 'A trip', problem: 'unavailable' },
    { suggested: true, interest: '__proto__', why: 'Untrusted' },
    { interest: 'finance', why: 'Missing suggestion' }
  ];
  assert.deepEqual(workspaceIdeas(hints, rows), [
    { id: 'audio', name: 'Music Production', evidence: 'I found 2 REAPER projects.' },
    { id: 'code', name: 'Software Development', evidence: 'I found 6 software projects.' },
    { id: 'learning', name: 'Learning', evidence: 'Assistant suggestion · Course folders' }
  ]);
  assert.deepEqual(workspaceIdeas(), []);
});

test('manual interests collapse known names and reject blank or overlong choices', () => {
  assert.deepEqual(namedInterest(' music   production '), {
    id: 'audio',
    name: 'Music Production'
  });
  assert.deepEqual(namedInterest(' My Garden '), { name: 'My Garden' });
  assert.equal(namedInterest('  '), null);
  assert.equal(namedInterest('x'.repeat(61)), null);
});

test('deferrals, hidden interests and opt-in memory are separate per HQ without scan evidence', () => {
  const store = new Map();
  const storage = { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) };
  const prefs = interestPreferences('hq', storage);
  const scan = [{ id: 'code', name: 'Software Development', evidence: 'Private folder' }];
  assert.deepEqual(activeIdeas([], prefs.saved()), []);
  assert.ok(prefs.change('code', { disposition: 'later' }));
  assert.ok(prefs.change('notes', { remembered: true }));
  assert.deepEqual(
    activeIdeas(scan, prefs.saved()).map(i => i.id),
    ['notes']
  );
  assert.equal(activeIdeas(scan, interestPreferences('other', storage).saved())[0].id, 'code');
  assert.ok(prefs.change('notes', { disposition: 'hidden' }));
  assert.deepEqual(activeIdeas(scan, prefs.saved()), []);
  assert.ok(prefs.change('code', { disposition: '' }));
  assert.deepEqual(activeIdeas(scan, prefs.saved()), scan);
  assert.ok(prefs.change('notes', { disposition: '', remembered: false }));
  assert.deepEqual(activeIdeas([], prefs.saved()), []);
  assert.ok(!JSON.stringify([...store]).includes('Private'));
  assert.equal(interestPreferences('hq', {}).change('audio', { remembered: true }), false);
});

test('only live classified Bases match across rename, with collisions kept separate', () => {
  const idea = namedInterest('Writing');
  const row = {
    id: 'a',
    name: 'Essays',
    owner_user_id: 'me',
    status: 'active',
    kind: 'group',
    folder_slug: 'essays'
  };
  const same = {
    ...row,
    id: 'b',
    name: idea.name,
    folder_slug: 'writing',
    kind: 'workspace',
    shape: 'managed',
    shared_data: { discovery_interest: 'manuscript', interest_base_v1: 'b:me' }
  };
  function find(workspaces, groups = {}, choice = idea) {
    return destination(choice, { workspaces, owner: 'me', hq: 'hq', groups });
  }
  const groups = { a: { kind: 'base', original_name: 'Writing' } };
  const matched = find([same, row], groups);
  assert.equal(matched.kind, 'base');
  assert.equal(matched.id, 'a');
  assert.equal(matched.url, '/workspaces/essays?mode=details');
  assert.equal(matched.matches[1].kind, 'workspace');
  assert.equal(find([same]).kind, 'conflict');
  assert.equal(find([{ ...same, kind: 'group' }], { b: { kind: 'group' } }).kind, 'conflict');
  assert.equal(find([{ ...same, name: 'Journal' }]).kind, 'new');
  assert.equal(find([{ ...row, owner_user_id: 'else' }], groups).kind, 'new');
  assert.equal(
    find([row, { ...same, kind: 'group' }], { ...groups, b: { kind: 'base' } }).kind,
    'ambiguous'
  );
  assert.throws(() => find([row], { a: { kind: 'unavailable' } }), /verify/);
  for (const change of [{ id: 'other' }, { name: 'Changed' }, { folder_slug: 'different' }]) {
    const other = { ...row, ...change };
    assert.notEqual(
      destinationKey(matched),
      destinationKey(find([same, other], { [other.id]: groups.a }))
    );
  }
});

test('a generic Base or a legacy interest can never become the Music Home', () => {
  const idea = namedInterest('Music Production');
  const row = {
    id: 'a',
    name: idea.name,
    kind: 'group',
    status: 'active',
    owner_user_id: 'me',
    folder_slug: 'studio'
  };
  const find = (kind, name = idea.name) =>
    destination(idea, {
      hq: 'hq',
      owner: 'me',
      groups: { a: { kind } },
      workspaces: [{ ...row, name }]
    });
  assert.equal(find('base').kind, 'conflict');
  assert.equal(find('group', 'Other').kind, 'new-music');
  assert.equal(find('music', 'Studio').kind, 'music');
  assert.throws(() => find('music-unavailable', 'Studio'), /verify/);
});

test('Away suggestions start off and stay specific to this HQ on this device', () => {
  const store = new Map();
  const storage = { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) };
  const preferences = interestPreferences('hq', storage);
  assert.equal(preferences.duringAway(), false);
  assert.ok(preferences.setDuringAway(true));
  assert.equal(interestPreferences('hq', storage).duringAway(), true);
  assert.equal(interestPreferences('other', storage).duringAway(), false);
  assert.deepEqual(activeIdeas([], preferences.saved()), []);
  assert.ok(preferences.setDuringAway(false));
  assert.equal(preferences.duringAway(), false);
});

test('a failed browser write disarms the Away default for this visit', () => {
  const storage = {
    getItem: () => '{"duringAway":true}',
    setItem: () => {
      throw new Error('quota');
    }
  };
  const prefs = interestPreferences('unwritable', storage);
  assert.equal(prefs.duringAway(), true);
  assert.equal(prefs.setDuringAway(false), false);
  assert.equal(interestPreferences('unwritable', storage).duringAway(), false);
});

test('a chosen Base interest matches even if both names differ', () => {
  const list = {
    workspaces: [
      {
        id: 'a',
        name: 'Lab',
        owner_user_id: 'me',
        status: 'active',
        kind: 'group',
        folder_slug: 'lab'
      }
    ],
    owner: 'me',
    groups: { a: { kind: 'base', original_name: 'Workshop', interest: 'code' } }
  };
  assert.equal(destination({ id: 'code', name: 'Software Development' }, list).id, 'a');
  assert.equal(destination({ name: 'Software Development' }, list).kind, 'new');
});
