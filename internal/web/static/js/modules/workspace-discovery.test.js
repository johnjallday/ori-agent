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

test('only an exact Music program can provide the Base, including after rename', () => {
  const idea = namedInterest('Music Production');
  const hq = { id: 'home', owner_user_id: 'me' };
  const provider = { plugin_id: 'music-project-management' };
  const template = {
    id: 'tpl',
    kind: 'managed_home',
    provider,
    program_id: 'music-producer-assistant',
    availability: { state: 'creatable' },
    home: { state: 'absent' }
  };
  const find = (list = [], tpl = template) =>
    destination(idea, hq.id, [hq, ...list], { group_templates: [tpl] });
  assert.deepEqual(find(), { base: template });
  assert.deepEqual(find([], { ...template, program_id: 'other' }), {});
  const ws = {
    id: 'studio',
    owner_user_id: 'me',
    kind: 'workspace',
    shape: 'managed',
    name: idea.name,
    folder_slug: 'studio'
  };
  const byName = find([ws]);
  assert.equal(byName.sameName, true);
  assert.notEqual(destinationKey(byName), destinationKey(find([{ ...ws, id: 'other' }])));
  const renamed = {
    ...ws,
    id: 'renamed',
    name: 'Studio',
    shared_data: { discovery_interest: 'audio' }
  };
  assert.equal(find([ws, renamed]).id, 'renamed');
  assert.throws(
    () =>
      find([], {
        ...template,
        availability: { state: 'unavailable' },
        home: { state: 'unreadable' }
      }),
    /Couldn’t verify/
  );
  for (const other of [
    { shape: 'anchored' },
    { status: 'trashed' },
    { owner_user_id: 'someone else' }
  ])
    assert.deepEqual(find([{ ...ws, ...other }]), { base: template });
  const group = {
    ...ws,
    kind: 'group',
    name: 'Renamed',
    group_template: { ...provider, kind: template.kind, program_id: template.program_id }
  };
  assert.equal(find([group]).url, '/workspaces/studio');
  assert.throws(() => find([ws, { ...ws, id: 'second' }]), /Several/);
  assert.throws(() => destination(idea, 'gone', [hq]), /Home changed/);
  assert.throws(
    () => destination(idea, 'hq', [{ id: 'hq' }, { ...ws, owner_user_id: undefined }]),
    /Home changed/
  );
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
