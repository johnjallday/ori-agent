import test from 'node:test';
import assert from 'node:assert/strict';
import { STAR_FAILED, STAR_HELD, saveStar, starLabel } from './library-stars.js';
import { shortlistPanel } from './music-base-overview.js';
import { ProjectLibraryPanel } from './project-library.js';
import { navigationIntent } from './project-library-browser.js';

const words = { noun: 'Song', noun_plural: 'Songs', roster_title: 'Songs' };
const answer =
  (ok, body = {}) =>
  async () => ({ ok, json: async () => body });

test('a star says what it should be, by the song’s ID, and nothing else', async () => {
  const sent = [];
  await saveStar('base', 'a/b', true, async (url, options) => {
    sent.push([url, options.method, options.body]);
    return { ok: true };
  });
  assert.deepEqual(sent, [
    [
      '/api/workspaces/base/assistant-program/library/projects/a%2Fb/star',
      'POST',
      '{"starred":true}'
    ]
  ]);
  const refused = { reason: 'not_current', error: 'Link its folder to star it.' };
  await assert.rejects(saveStar('b', 'a', true, answer(false, refused)), /Link its folder/);
  await assert.rejects(saveStar('b', 'a', true, answer(false, { error: 'raw' })), {
    message: STAR_FAILED
  });
  await assert.rejects(
    saveStar('b', 'a', true, async () => {
      throw new TypeError('network');
    }),
    { message: STAR_FAILED }
  );
  assert.equal(starLabel('Night', false), 'Add Night to the shortlist');
  assert.equal(starLabel('Night', true), 'Remove Night from the shortlist');
});

test('Overview shows the shortlist as literal text, and only a writable Base can change it', () => {
  const view = { words, library: { total: 0 } };
  assert.match(shortlistPanel(view, true), /Shortlist \(0\)[\s\S]*once you link the folders/);
  view.library = { total: 48, shortlist: { total: 0, projects: [] } };
  assert.match(shortlistPanel(view, true), /data-home-press="list">Choose from all songs/);
  assert.doesNotMatch(shortlistPanel(view, false), /<button/);
  view.library.shortlist = {
    total: 7,
    projects: [{ id: 's1', name: '<b>Night', folder: 'Music', app: 'REAPER' }]
  };
  const html = shortlistPanel(view, true);
  assert.match(html, /Shortlist \(7\)[\s\S]*data-home-press="shortlist"/);
  assert.match(html, /&lt;b&gt;Night<\/strong><small>Music · REAPER/);
  assert.match(html, /aria-pressed="true" data-home-press="unstar-s1"/);
  assert.doesNotMatch(shortlistPanel(view, false), /unstar-/);
});

function element(tag) {
  const el = {
    tag,
    attributes: {},
    dataset: {},
    listeners: {},
    setAttribute: (name, value) => (el.attributes[name] = String(value)),
    getAttribute: name => el.attributes[name] ?? null,
    removeAttribute: name => delete el.attributes[name],
    addEventListener: (type, fn) => (el.listeners[type] = fn),
    replaceWith: next => (el.replacedBy = next),
    remove: () => (el.removed = true),
    focus: () => (globalThis.document.activeElement = el),
    parentElement: { querySelector: () => el.inspect }
  };
  return el;
}

function songsPanel(t, fetchImpl) {
  const prior = globalThis.document;
  const scope = element('button');
  globalThis.document = {
    getElementById: () => null,
    querySelector: selector => (selector.includes('shortlist') ? scope : null),
    querySelectorAll: () => [],
    createElement: element
  };
  t.after(() => (globalThis.document = prior));
  const panel = new ProjectLibraryPanel({ workspaceId: 'base', surface: 'songs', fetchImpl });
  panel.state = { provider_read_only: false };
  panel.said = [];
  panel.status = text => panel.said.push(text);
  panel.shortlist = 1;
  panel.selectedProjects.add('s1');
  return { panel, scope };
}

test('a press stars one song and leaves picks, rows and filters alone', async t => {
  const bodies = [];
  const { panel, scope } = songsPanel(t, async (_url, options) => {
    bodies.push(options.body);
    return { ok: true };
  });
  panel.search = () => assert.fail('a star reads no list');
  const row = { id: 's1', name: 'Night', can_star: true };
  const button = panel.starNode(row);
  assert.equal(button.attributes['aria-pressed'], 'false');
  globalThis.document.activeElement = button;
  await Promise.all([panel.toggleStar(row, button), panel.toggleStar(row, button)]);
  assert.deepEqual(bodies, ['{"starred":true}'], 'a second press while saving sends nothing');
  assert.equal(button.replacedBy.attributes['aria-pressed'], 'true');
  assert.equal(globalThis.document.activeElement, button.replacedBy);
  assert.equal(scope.textContent, 'Shortlist (2)');
  assert.deepEqual([...panel.selectedProjects], ['s1']);
  assert.match(panel.said.at(-1), /Night is on the shortlist/);
});

test('rows read while a star was being saved are read again, not drawn', async t => {
  let release;
  const { panel } = songsPanel(t, () => new Promise(resolve => (release = resolve)));
  const row = { id: 's1', name: 'Night', can_star: true };
  let reads = 0;
  let pressed;
  let saved = false;
  const read = async () => {
    // The press lands while the first answer is on its way.
    if (++reads === 1) pressed = panel.toggleStar(row, panel.starNode(row));
    return { starred: saved };
  };
  const answer = panel.readWithStars(() => true, read);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1, 'the second read waits for the save');
  saved = true;
  release({ ok: true });
  assert.deepEqual(await answer, { starred: true });
  await pressed;
  assert.equal(reads, 2);
  assert.equal(panel.starSaves.size, 0);
});

test('a refused star changes nothing shown', async t => {
  const { panel } = songsPanel(t, answer(false));
  const row = { id: 's1', name: 'Night', can_star: true };
  const button = panel.starNode(row);
  await panel.toggleStar(row, button);
  assert.equal(row.starred, undefined);
  assert.equal(panel.shortlist, 1);
  assert.equal(button.getAttribute('aria-busy'), null);
  assert.equal(panel.said.at(-1), STAR_FAILED);
});

test('a star without a linked folder can only come off, and is not counted', async t => {
  const { panel } = songsPanel(t, answer(true));
  assert.equal(panel.starNode({ id: 's2', can_star: false }), null);
  const row = { id: 's2', name: 'Old', starred: true, can_star: false };
  const button = panel.starNode(row);
  button.inspect = element('button');
  globalThis.document.activeElement = button;
  await panel.toggleStar(row, button);
  assert.equal(button.removed, true);
  assert.equal(globalThis.document.activeElement, button.inspect);
  assert.equal(panel.shortlist, 1);
  assert.match(STAR_HELD, /no linked folder lists it now/);
  panel.state.provider_read_only = true;
  assert.equal(panel.starNode({ id: 's1', starred: true, can_star: true }).tag, 'span');
  panel.shortlist = null;
  assert.equal(panel.starNode({ id: 's1', starred: true, can_star: true }), null);
});

test('the Shortlist view is remembered like the others', () => {
  assert.equal(navigationIntent({ query: { view: 'shortlist' } }).query.view, 'shortlist');
});

test('asking for the shortlist or for all songs overrides what the dialog showed last', async t => {
  const { panel } = songsPanel(t, answer(true));
  const inputs = {};
  globalThis.document.getElementById = id => (inputs[id] ||= element('input'));
  panel.search = async () => true;
  panel.renderRanges = panel.saveBrowserNavigation = () => {};
  const show = async (view, remembered) => {
    panel.viewArrival = view;
    panel.pendingBrowserIntent = { query: remembered, pages: 3 };
    await panel.restoreBrowserResults();
    return [inputs.projectLibraryView.value, inputs.projectLibrarySearch.value];
  };
  const typed = { view: 'archived', text: 'old', sort: 'name', direction: 'asc' };
  assert.deepEqual(await show('shortlist', typed), ['shortlist', '']);
  assert.equal(inputs.projectLibrarySort.value, 'name');
  assert.deepEqual(await show('all', { view: 'shortlist', text: '' }), ['all', '']);
  assert.deepEqual(await show('all', typed), ['archived', 'old'], 'other filters are remembered');
  assert.deepEqual(await show('suggested', typed), ['suggested', '']);
  for (const view of ['suggested', 'untagged']) {
    const saved = navigationIntent({ query: { view, text: 'Dawn' } }).query;
    assert.equal(saved.view, view);
    assert.deepEqual(await show('', saved), [view, 'Dawn'], 'Songs remembers the review');
    assert.deepEqual(await show('all', saved), ['all', ''], 'Browse songs leaves the tag filter');
  }
});
