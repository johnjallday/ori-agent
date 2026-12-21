import test from 'node:test';
import assert from 'node:assert/strict';
import { bindFirstLook, firstLookHTML } from './project-first-look.js';
import { assistantPanelOpenIntent } from './personal-assistant-panel.js';

const view = {
  state: 'offered',
  manager: 'Dinner Manager',
  provider: 'Claude',
  model: 'Sonnet',
  summary: '<img src=x>',
  questions: 'When?',
  notes: ['Recipes', 'List <script>']
};

test('the project link keeps the drawer off Overview without changing ordinary arrivals', () => {
  const intent = search => assistantPanelOpenIntent(search, true, '/workspaces/dinner');
  assert.equal(intent('?mode=details&panel=project-review').restoreAllowed, false);
  assert.equal(intent('?mode=details').restoreAllowed, true);
  assert.equal(intent('?panel=assistant').requestedOpen, true);
});

test('the manager discloses both drafting requests and the limits of CLI isolation', () => {
  const html = firstLookHTML({ ...view, codex_cli: true }, new Set([0]));
  assert.match(html, /two requests/);
  assert.match(html, /CLI sign-in/);
  assert.match(html, /may retry/);
  assert.match(html, /final endpoint/);
  assert.doesNotMatch(firstLookHTML(view, new Set()), /CLI sign-in/);
  assert.doesNotMatch(firstLookHTML({ state: 'setup' }), /button|input/);
});

test('hidden tabs wait and a lost decision observes the winning selection without reposting', async t => {
  const previous = {
    document: globalThis.document,
    requestAnimationFrame: globalThis.requestAnimationFrame
  };
  const doc = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  globalThis.document = doc;
  globalThis.requestAnimationFrame = fn => fn();
  const handlers = {};
  const host = {
    isConnected: true,
    addEventListener: (name, fn) => (handlers[name] = fn),
    querySelector: () => ({})
  };
  const c = {
    active: true,
    viewMode: 'details',
    workspaceId: () => 'w',
    container: { querySelector: () => host, getClientRects: () => [{}] }
  };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push([url, init]);
    if (url.endsWith('/decide')) throw new Error('lost reply');
    return {
      ok: true,
      json: async () => (url.endsWith('/open') ? { ...view, revision: 'v' } : { state: 'later' })
    };
  });
  bindFirstLook(c);
  t.after(() => {
    c.firstLook.stop();
    Object.assign(globalThis, previous);
  });
  assert.equal(requests.length, 0);
  doc.visibilityState = 'visible';
  doc.dispatchEvent(new Event('visibilitychange'));
  await new Promise(resolve => setImmediate(resolve));
  handlers.change({
    target: { hasAttribute: () => true, dataset: { lookNote: '0' }, checked: false }
  });
  bindFirstLook(c);
  assert.doesNotMatch(host.innerHTML, /data-look-note="0" checked/);
  for (let i = 0; i < 2; i++)
    handlers.click({ target: { closest: () => ({ dataset: { lookAction: 'start' } }) } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(
    requests.map(([url, init]) => [url.split('/').pop(), init.method]),
    [
      ['open', 'POST'],
      ['decide', 'POST'],
      ['first-look', 'GET']
    ]
  );
  assert.deepEqual(JSON.parse(requests[1][1].body).selected, [view.notes[1]]);
  assert.ok(host.hidden);
});

test('manager text stays inert and each proposed note has its own check', () => {
  const html = firstLookHTML(view, new Set([0]));
  assert.doesNotMatch(html, /<script>|<img/);
  assert.match(html, /Recipes/);
  assert.match(html, /List &lt;script&gt;/);
  assert.match(html, /data-look-note="0" checked/);
  assert.doesNotMatch(html, /data-look-note="1" checked/);
  assert.doesNotMatch(firstLookHTML({ state: 'unavailable' }), /input/);
});

test('only a nonempty selection enables Start these; later and refused are quiet', () => {
  assert.match(firstLookHTML(view, new Set()), /data-look-action="start" disabled/);
  assert.doesNotMatch(firstLookHTML(view, new Set([1])), /data-look-action="start" disabled/);
  assert.match(firstLookHTML(view, new Set([1]), true), /data-look-action="start" disabled/);
  assert.equal(firstLookHTML({ state: 'later' }), '');
  const result = firstLookHTML({
    state: 'decided',
    work: [
      { title: 'Recipes', state: 'refused' },
      { title: 'List', state: 'starting' }
    ]
  });
  assert.match(result, /Recipes · Not started/);
  assert.match(result, /List · Checking start/);
  assert.doesNotMatch(result, /Being written|Run started|Start these/);
});
