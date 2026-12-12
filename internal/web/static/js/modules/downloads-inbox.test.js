import test from 'node:test';
import assert from 'node:assert/strict';
import { inboxGroups, matchPlace } from './downloads-inbox.js';
import { downloadsAnswer } from './downloads-answer.js';

const row = (label, size = 10, asks = true) => ({ label, meta: { size, asks } });
const night = { name: 'Night Drive', dir_id: 'n' };

test('a whole-word match is explicit and ambiguity never silently picks a destination', () => {
  const name = 'Night Drive - Vocals.zip';
  assert.equal(matchPlace(name, [night]), night);
  assert.equal(matchPlace('Midnight Drive - Vocals.zip', [night]), null);
  assert.equal(matchPlace(name, [night, { name: 'Night' }]), null);
  assert.equal(matchPlace(name, [night, { ...night, dir_id: 'other' }]), null);
  assert.equal(matchPlace('night_drive.wav', [night]), night);
});

test('decisions come first and an eligible name is counted once across overlapping groups', () => {
  const big = 100 * 1024 * 1024;
  const page = {
    reviewed: true,
    partial: true,
    rows: [
      row('mix (1).wav', big),
      row('Night Drive - Vocals.zip', big),
      row('mix.wav'),
      row('notes.txt'),
      row('movie.mp4', big),
      row('reviewed.txt', 1, false),
      { kind: 'status' }
    ]
  };
  const groups = inboxGroups(page, [night]);
  assert.deepEqual(
    groups.map(group => group.title),
    ['Decisions', 'Organize', 'Possible copies', 'Large files']
  );
  assert.deepEqual(
    groups[2].items.map(item => item.row.label),
    ['mix (1).wav', 'mix.wav']
  );
  assert.match(groups[2].note, /No duplicates verified/);
  const all = groups.flatMap(group => group.items.map(item => item.row));
  assert.equal(all.length, downloadsAnswer(page).count);
  assert.equal(new Set(all).size, 5);
  assert.equal(downloadsAnswer(page).heading, '5 new files · partial');
});

test('copy suffixes alone and different extensions do not establish a pair', () => {
  const groups = inboxGroups({
    rows: [row('Proof copy.pdf'), row('Proof.txt'), row('Archive (2).wav')]
  });
  assert.deepEqual(
    groups.map(group => group.title),
    ['Organize']
  );
  assert.deepEqual(inboxGroups({ rows: [] }), []);
});
