import assert from 'node:assert/strict';
import test from 'node:test';
import { departureLanes, playEveryday } from './everyday-map.js';
import { createCreationTransition } from './workspace-creation-transition.js';

test('group departures follow map order even when the hire order differs', t => {
  const old = { document: globalThis.document, CSS: globalThis.CSS };
  t.after(() => Object.assign(globalThis, old));
  globalThis.CSS = { escape: id => id };
  globalThis.document = {
    querySelector: selector => ({
      getBoundingClientRect: () => ({
        width: 80,
        left: selector.includes('west') ? 10 : selector.includes('east') ? 200 : 100,
        top: 0
      })
    })
  };
  const [east, west, center] = ['east', 'west', 'center'].map(workspace_id => ({ workspace_id }));
  const lanes = departureLanes([east, west, center]);
  assert.deepEqual([lanes.get(west), lanes.get(center), lanes.get(east)], [-1, 0, 1]);
  assert.equal(departureLanes([west]).size, 0);
});

test('group playback starts in one turn and waits for the last motion with shared controls', async t => {
  const old = { window: globalThis.window, document: globalThis.document };
  t.after(() => Object.assign(globalThis, old));
  let view;
  const transition = createCreationTransition({
    panel: { suspend: () => true, resume() {} },
    status: {
      show: v => {
        view = v;
      },
      hide: () => {
        view = null;
      }
    }
  });
  globalThis.window = { OriCreationTransition: transition, matchMedia: () => ({ matches: false }) };
  globalThis.document = { addEventListener() {}, querySelector: () => null };
  const motions = [];
  const run = completed =>
    playEveryday({
      completed,
      steps: ['a', 'missing', 'b'].map(workspace_id => ({ workspace_id })),
      group: { title: 'Building workspaces' },
      version: 1,
      current: () => true,
      frame: () => true,
      start: row => {
        if (row.workspace_id === 'missing') return null;
        const motion = {
          paused: false,
          skipped: false,
          pause(value) {
            this.paused = value;
          },
          skip() {
            this.skipped = true;
            this.finish();
          }
        };
        motion.done = new Promise(resolve => {
          motion.finish = resolve;
        });
        motions.push(motion);
        return motion;
      }
    });
  const play = run();
  assert.equal(motions.length, 2);
  assert.equal(view.title, 'Building workspaces');
  view.actions[0].run();
  assert.ok(motions.every(m => m.paused));
  view.actions[0].run();
  assert.ok(motions.every(m => !m.paused));
  motions[0].finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(transition.blocksReveal(), true);
  motions[1].finish();
  await play;
  assert.equal(view, null);
  motions.length = 0;
  let arrivals = 0;
  const completed = () => {
    arrivals++;
    return 'Team arrived';
  };
  const landing = run(completed);
  motions.forEach(motion => motion.finish());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.title, 'Team arrived');
  assert.equal(view.actions[0].label, 'Continue');
  view.actions[0].run();
  await landing;
  assert.equal(view, null);
  motions.length = 0;
  const interrupted = run(completed);
  view.actions[1].run();
  await interrupted;
  assert.equal(motions.length, 2);
  assert.ok(motions.every(m => m.skipped));
  assert.equal(arrivals, 1, 'Skip goes straight to the receipt');
  assert.equal(transition.blocksReveal(), false);
});

test('playback only visits confirmed steps and pause, skip and reduced motion always release the drawer', async () => {
  let view;
  let reduced = false;
  let resumes = 0;
  const played = [];
  const transition = createCreationTransition({
    panel: {
      suspend: () => true,
      resume: ({ reveal }) => {
        assert.ok(reveal);
        resumes++;
      }
    },
    status: {
      show: v => {
        view = v;
      },
      hide: () => {
        view = null;
      }
    }
  });
  const old = { window: globalThis.window, document: globalThis.document };
  globalThis.window = {
    OriCreationTransition: transition,
    matchMedia: () => ({ matches: reduced })
  };
  globalThis.document = { addEventListener: () => {}, querySelector: () => null };
  const run = () =>
    playEveryday({
      steps: [
        { workspace_id: 'a', title: 'Building Documents' },
        { workspace_id: 'b', title: 'Building Downloads' }
      ],
      version: 1,
      current: () => true,
      frame: () => true,
      start: row => {
        played.push(row.workspace_id);
        let skip;
        const done = new Promise(resolve => {
          skip = resolve;
        });
        return {
          done,
          skip,
          pause(value) {
            this.paused = value;
          }
        };
      }
    });
  try {
    const play = run();
    assert.equal(view.title, '1 of 2 · Building Documents');
    view.actions[0].run();
    assert.equal(view.actions[0].label, 'Resume');
    view.actions[0].run();
    assert.equal(view.actions[0].label, 'Pause');
    view.actions[1].run();
    await play;
    assert.equal(transition.blocksReveal(), false);
    const replay = run();
    transition.requestOpen();
    await replay;
    reduced = true;
    await run();
    assert.deepEqual(played, ['a', 'a']);
    assert.equal(resumes, 2);
  } finally {
    Object.assign(globalThis, old);
  }
});
