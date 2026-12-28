import { test } from 'node:test';
import assert from 'node:assert/strict';
import { musicAction, setUpMusic, musicTeam } from './first-music.js';
import { newBases } from './first-workspaces.js';

const manager = { mode: 'create', name: 'Remy', provider: 'local', model: 'test' };
const plugin_id = 'music-project-management';
function plan(step = 'install') {
  return {
    name: 'Music Production',
    manager,
    digest: step + '-review',
    step,
    plugin: {
      plugin_id,
      version: '0.17.0',
      ready: step === 'ready',
      source: 'reviewed',
      disclosure: { Name: plugin_id, Version: '0.17.0', Fingerprint: 'fingerprint' }
    }
  };
}
const storage = { getItem: () => null };
const home = { id: 'base', name: 'Music Production', folder_slug: 'music' };
const yes = () => true,
  noop = () => {};
test('Music is never a blank, including before the plugin is installed', () => {
  assert.deepEqual(
    newBases([{ idea: { id: 'audio', name: home.name }, target: { kind: 'new' } }], new Set()),
    []
  );
  assert.equal(musicAction(plan()), 'Download & set up Base');
  assert.equal(musicAction(plan('enable')), 'Enable & set up Base');
  assert.equal(musicAction(plan('update')), 'Update & set up Base');
  assert.equal(musicAction(plan('ready')), 'Create Base');
});
test('the reviewed installation runs once and creation uses its new receipt', async () => {
  for (const step of ['install', 'update', 'enable', 'ready']) {
    const calls = [];
    const send = async (...args) => {
      calls.push(args);
      return args[1] === 'install' ? plan('ready') : home;
    };
    const ref = await setUpMusic('hq', plan(step), yes, noop, send, storage);
    assert.deepEqual(ref, { id: 'base', name: home.name, music: true, slug: 'music' });
    assert.deepEqual(calls, [
      ...(step === 'ready' ? [] : [['hq', 'install', step + '-review']]),
      ['hq', 'create', 'ready-review', undefined, manager]
    ]);
  }
});
test('an absent manager blocks installation and creation', async () => {
  const calls = [];
  await assert.rejects(
    setUpMusic(
      'hq',
      { ...plan(), manager: undefined },
      yes,
      noop,
      async (...args) => calls.push(args),
      storage
    ),
    /Manager/
  );
  assert.deepEqual(calls, []);
});
test('a pending operation, interrupted install, different pin or switched owner stops creation', async () => {
  const calls = [];
  for (const scenario of ['pending', 'interrupted', 'different', 'owner', 'wrong-plugin']) {
    const initial = plan();
    if (scenario === 'wrong-plugin') initial.plugin.plugin_id = 'other';
    let active = true;
    const send = async (hq, action) => {
      calls.push(action);
      if (scenario === 'interrupted') throw Error('offline');
      if (scenario === 'owner') active = false;
      const next = plan('ready');
      if (scenario === 'different') next.plugin.version = 'new';
      return next;
    };
    await assert.rejects(
      setUpMusic('hq', initial, () => active, noop, send, {
        getItem: k =>
          scenario === 'pending' && k === 'ori:managed-home-operation:v1' ? 'in progress' : null
      })
    );
  }
  assert.deepEqual(calls, ['install', 'install', 'install']);
});
test('a receipt cannot hire into another owner’s team or an ordinary workspace', async () => {
  const refs = [{ id: home.id, music: true }];
  const hq = { id: 'hq', owner_user_id: 'me' };
  for (const other of [
    { kind: 'workspace', owner_user_id: 'me' },
    { kind: 'group', owner_user_id: 'other' }
  ])
    assert.deepEqual(await musicTeam('hq', refs, [hq, { ...home, ...other }]), []);
});
