import test from 'node:test';
import assert from 'node:assert/strict';
import { firstLookHTML } from './project-first-look.js';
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
