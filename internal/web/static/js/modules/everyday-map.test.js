import assert from 'node:assert/strict';
import test from 'node:test';
import { playEveryday } from './everyday-map.js';
import { createCreationTransition } from './workspace-creation-transition.js';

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
