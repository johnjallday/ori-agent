import assert from 'node:assert/strict';
import test from 'node:test';
import { bindProjectDiscovery } from './documents-project-discovery.js';

test('closing the picker invalidates a pending listing, including after opening the same manager again', async t => {
  const original = globalThis.document;
  globalThis.document = { createElement: () => ({}) };
  t.after(() => (original ? (globalThis.document = original) : delete globalThis.document));
  let resolve;
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    () =>
      new Promise(r => {
        resolve = r;
      })
  );
  const trigger = {};
  const panel = {
    replaceChildren(...children) {
      this.children = children;
    }
  };
  const close = bindProjectDiscovery(trigger, panel, 'ws', true);
  assert.equal(fetch.mock.callCount(), 0);
  const pending = trigger.onclick();
  assert.equal(fetch.mock.callCount(), 1);
  close();
  bindProjectDiscovery(trigger, panel, 'ws', true);
  resolve({ ok: true, json: async () => ({ folders: [] }) });
  await pending;
  assert.equal(panel.hidden, true);
  assert.deepEqual(panel.children, []);
  bindProjectDiscovery(trigger, panel, 'ws', false);
  assert.equal(trigger.onclick, null);
});
