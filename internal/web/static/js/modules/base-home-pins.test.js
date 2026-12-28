import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinChoice } from './base-home-pins.js';

const group = {
  id: 'base',
  owner_user_id: 'local',
  kind: 'group',
  navigation_kind: 'base',
  home_pins: { ids: ['b', 'a'], version: 'first' },
  children: ['a', 'b', 'c', 'd'].map(id => ({ id, owner_user_id: 'local' }))
};
test('the current Base pair and selected workspace come only from live members', () => {
  const choice = pinChoice({ group }, 'base', 'c');
  assert.equal(choice.selected.id, 'c');
  assert.equal(choice.pinned, false);
  assert.deepEqual(
    choice.pair.map(row => row.id),
    ['b', 'a']
  );
  assert.equal(pinChoice({ group }, 'base', 'a').pinned, true);
  assert.equal(pinChoice({ group }, 'base', 'elsewhere').selected, undefined);
  assert.equal(pinChoice({ group }, 'other', 'd'), null);
  assert.equal(pinChoice({ group, readFailed: true }, 'base', 'd'), null);
  for (const changes of [
    { navigation_kind: '' },
    { home_pins: null },
    { home_pins: { ids: ['b', 'b'], version: 'v' } },
    { home_pins: { ids: ['b', 'gone'], version: 'v' } },
    { children: group.children.slice(0, 3) },
    { children: [...group.children.slice(0, 3), { id: 'd', owner_user_id: 'other' }] },
    {
      children: [...group.children.slice(0, 3), { id: 'd', owner_user_id: 'local', kind: 'group' }]
    }
  ])
    assert.equal(pinChoice({ group: { ...group, ...changes } }, 'base', 'c'), null);
});
