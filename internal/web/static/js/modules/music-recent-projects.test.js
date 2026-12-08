import assert from 'node:assert/strict';
import test from 'node:test';
import { mountRecentProjects, recentSummary } from './music-recent-projects.js';

test('an unavailable check is not an empty list or a fresh observation', () => {
  assert.match(
    recentSummary({ enabled: true, state: 'no_match' }),
    /No compared library project matched/
  );
  for (const state of ['unknown', 'stale']) {
    for (const reason of [
      'over_limit',
      'no_candidates',
      'provider_unavailable',
      'ambiguous_candidates',
      'incomplete',
      'library_changed'
    ]) {
      const text = recentSummary({ enabled: true, state, reason });
      assert.doesNotMatch(text, /No compared library|no recent projects/i);
      assert.match(text, state === 'stale' ? /previous check/i : /No successful check/i);
    }
  }
});

test('list matches name the reviewed app instead of assuming a particular provider', () => {
  assert.equal(
    recentSummary({ enabled: true, state: 'matches', project_app: { name: 'Sketch Fixture' } }),
    'Library matches, in the order Sketch Fixture last wrote them.'
  );
});

// Request/state regression using lightweight DOM stand-ins, not a Chromium pass.
test('only the opted-in desk refreshes on a distinct return; Forget wins over a late answer', async t => {
  class Element {
    children = [];
    isConnected = true;
    constructor(tag) {
      this.tag = tag;
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      this.children = nodes;
    }
    setAttribute() {}
    contains(node) {
      return node === this || this.children.some(c => c.contains(node));
    }
    querySelector(tag) {
      return this.children.find(c => c.tag === tag);
    }
    focus() {
      doc.activeElement = this;
    }
    action(text) {
      if (this.tag === 'button' && this.textContent === text) return this;
      for (const c of this.children) {
        const found = c.action(text);
        if (found) return found;
      }
    }
  }
  const doc = Object.assign(new EventTarget(), {
    createElement: tag => new Element(tag),
    hidden: false
  });
  const win = Object.assign(new EventTarget(), { location: { hash: '#reaper-recent-projects' } });
  const origDoc = globalThis.document,
    origWin = globalThis.window;
  globalThis.document = doc;
  globalThis.window = win;
  t.after(() => {
    if (origDoc) globalThis.document = origDoc;
    else delete globalThis.document;
    if (origWin) globalThis.window = origWin;
    else delete globalThis.window;
  });
  const panel = new Element('section');
  const calls = [];
  let view = {
    epoch: '',
    project_app: { name: 'REAPER', format: 'reaper', recent_panel_id: 'reaper-recent-projects' },
    enabled: false,
    available: true,
    shared: false,
    state: 'unknown',
    rows: []
  };
  let answer;
  const client = {
    post: async (_, { action, epoch }) => {
      calls.push(action);
      if (action !== 'view') assert.equal(epoch, view.epoch);
      switch (action) {
        case 'allow':
          view = { ...view, epoch: 'allow1', enabled: true };
          break;
        case 'refresh':
          return new Promise(resolve => {
            answer = resolve;
          });
        case 'forget':
          view = { ...view, epoch: 'off2', enabled: false, state: 'unknown', rows: [] };
          break;
      }
      return { ...view };
    }
  };
  const drawn = [];
  const stop = mountRecentProjects(panel, client, (_, row) => drawn.push(row.id));
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  assert.deepEqual(calls, ['view']);
  assert.equal(panel.id, 'reaper-recent-projects');
  assert.equal(panel.children[0].textContent, 'REAPER Recent Projects');
  assert.equal(doc.activeElement, panel.action('Allow for this Base'));
  win.dispatchEvent(new Event('focus'));
  assert.deepEqual(calls, ['view']);
  panel.action('Allow for this Base').onclick();
  await flush();
  assert.deepEqual(calls, ['view', 'allow', 'refresh']);
  view = { ...view, state: 'matches', rows: [{ id: 'b' }] };
  answer(view);
  await flush();
  assert.equal(drawn.at(-1), 'b');
  win.dispatchEvent(new Event('blur'));
  win.dispatchEvent(new Event('focus'));
  win.dispatchEvent(new Event('focus'));
  await flush();
  assert.deepEqual(calls.slice(3), ['view', 'refresh']);
  const late = { ...view, rows: [{ id: 'must-not-appear' }] };
  panel.action('Forget').onclick();
  await flush();
  answer(late);
  await flush();
  assert.ok(!drawn.includes('must-not-appear'));
  assert.ok(panel.action('Allow for this Base'));
  win.dispatchEvent(new Event('blur'));
  win.dispatchEvent(new Event('focus'));
  await flush();
  assert.equal(calls.at(-1), 'view');
  assert.equal(calls.filter(x => x === 'refresh').length, 2);
  view = { ...view, enabled: true, available: false, state: 'stale' };
  win.dispatchEvent(new Event('blur'));
  win.dispatchEvent(new Event('focus'));
  await flush();
  panel.action('Forget').onclick();
  await flush();
  assert.equal(doc.activeElement.tag, 'p');
  assert.equal(doc.activeElement.tabIndex, -1);
  assert.equal(calls.at(-1), 'forget');
  stop();
  win.dispatchEvent(new Event('blur'));
  win.dispatchEvent(new Event('focus'));
  await flush();
  assert.equal(calls.at(-1), 'forget');
});
