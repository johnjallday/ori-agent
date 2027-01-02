import test from 'node:test';
import assert from 'node:assert/strict';
import { destinationHTML, isBase } from './workspace-navigation.js';

const ordinary = {
  id: 'ordinary',
  name: 'Music',
  folder_slug: 'same',
  kind: 'group',
  group_template: { kind: 'managed_home' },
  entry_agent_name: 'Producer'
};
const base = {
  ...ordinary,
  id: 'base',
  folder_slug: 'music',
  navigation_kind: 'music',
  children: []
};

test('a verified empty Base has an Overview link and no made-up children', () => {
  const html = destinationHTML([ordinary, base]);
  assert.match(html, /Bases.+href="\/workspaces\/music\?mode=details"/);
  assert.match(html, /0<span class="visually-hidden"> workspaces/);
  assert.match(html, /Workspaces.+href="\/workspaces\/same"/);
  assert.ok(!isBase(ordinary));
  assert.ok(!isBase({ ...ordinary, navigation_kind: 'unknown' }));
  assert.ok(!isBase({ ...base, kind: 'workspace' }));
  assert.ok(isBase({ ...base, navigation_kind: 'provider' }));
});

test('active IDs expand nested groups while preserving explicit disclosure choices', () => {
  const project = { id: 'p', folder_slug: 'p', name: '<song>' };
  const tree = [{ ...ordinary, children: [{ ...base, children: [project, project] }] }];
  const html = destinationHTML(tree, 'p');
  assert.equal(html.match(/aria-expanded="true"/g).length, 2);
  assert.equal(html.match(/data-destination="p"/g).length, 1);
  assert.match(html, /href="\/workspaces\/p" aria-current="page"/);
  assert.match(html, /&lt;song&gt;/);
  assert.doesNotMatch(html, /<song>/);
  assert.match(
    destinationHTML(tree, 'p', new Map([['ordinary', false]])),
    /data-expand="ordinary"[^>]+aria-expanded="false"/
  );
});

test('an everyday folder is a verified link, never a name, artwork, or setup hint', () => {
  const desktop = {
    name: 'Desktop',
    id: 'one',
    everyday_folder: 'desktop',
    quick_setup_ready_folder: 'desktop'
  };
  const html = destinationHTML([
    desktop,
    { ...desktop, id: 'two', name: 'Desk', folder_slug: 'desk', navigation_kind: 'desktop' }
  ]);
  assert.match(html, /Everyday folders.+data-destination="two" href="\/workspaces\/desk"/);
  assert.match(html, /Workspaces.+data-destination="one" aria-disabled="true"/);
  assert.doesNotMatch(html, /workspaces\/one/);
});

test('saved categories sit between places and workspaces, including escaped empty labels', () => {
  const tree = [ordinary, { id: 'docs', navigation_kind: 'documents', name: 'Documents' }];
  assert.doesNotMatch(destinationHTML(tree), /data-categor/);
  const categories = [
    { name: '"Live" & <shows>', count: 1, findings: 0 },
    { name: 'Tax', count: 0, findings: 1 }
  ];
  const html = destinationHTML(tree, '', new Map(), categories);
  assert.match(html, /Everyday folders[\s\S]*data-categories-toggle[\s\S]*Workspaces/);
  assert.match(html, /data-category="&quot;Live&quot; &amp; &lt;shows&gt;"/);
  assert.doesNotMatch(html, /<shows>|data-destination="Tax"|href="[^"]*Tax/);
  assert.match(html, /0<span class="visually-hidden"> findings/);
  assert.match(html, /1<span class="visually-hidden"> finding</);
  assert.match(
    destinationHTML(tree, '', new Map(), categories, false),
    /data-categories-toggle aria-expanded="false"[\s\S]*<ul hidden>/
  );
});

test('category badge counts findings while the shortcuts distinguish connections and ideas', () => {
  const name = 'Music & <mix>';
  const items = [{ name, count: 1, findings: 3 }];
  const html = expanded => destinationHTML([], '', new Map(), items, true, expanded);
  assert.doesNotMatch(html(), /data-category-ideas/);
  const opened = html(new Map([[name, { ideas: 4, saved: 1 }]]));
  for (const key of ['findings', 'folders', 'ideas', 'saved'])
    assert.ok(opened.includes('data-category-' + key + '="Music &amp; &lt;mix&gt;"'));
  assert.match(opened, /title="3 saved findings">3/);
  assert.match(opened, /Findings<\/span><small>3/);
  assert.match(opened, /Connected folders<\/span><small>1/);
  assert.match(opened, /Ideas<\/span><small>4/);
  assert.match(opened, /Saved ideas<\/span><small>1/);
  assert.doesNotMatch(opened, /<mix>/);
  assert.doesNotMatch(html(new Map([[name, null]])), /Saved ideas<\/span><small>/);
});

test('Places without an Assistant drawer keeps folder shortcuts and omits Ideas', () => {
  const entries = [{ name: 'Software', count: 1, findings: 2 }];
  const expanded = new Map([['Software', null]]);
  const html = destinationHTML([], '', new Map(), entries, true, expanded, false);
  assert.match(html, /data-category-findings/);
  assert.match(html, /data-category-folders/);
  assert.doesNotMatch(html, /data-category-(ideas|saved)/);
});
