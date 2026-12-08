import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GroupedList,
  TAGS_GROUPING,
  activeGrouping,
  headingLabel
} from './project-library-groups.js';
import { ProjectLibraryPanel } from './project-library.js';

// home-songs-style 3.0: Group by the Home's tags field.

const words = (withTags = true) => ({
  source: 'package',
  noun: 'Song',
  noun_plural: 'Songs',
  roster_title: 'Songs and assistants',
  facts: [],
  fields: withTags ? [{ id: 'tags', label: 'Tags', kind: 'tags' }] : []
});

// A Group by select with None, Year and Folder, as the template draws it.
function groupSelect() {
  const option = value => ({
    value,
    textContent: value,
    remove() {
      select.options = select.options.filter(item => item !== this);
    }
  });
  const select = {
    options: [option(''), option('year'), option('folder')],
    _value: '',
    get value() {
      return this._value;
    },
    set value(next) {
      this._value = this.options.some(item => item.value === next) ? next : '';
    },
    querySelector(selector) {
      const match = /value="([^"]*)"/.exec(selector);
      return this.options.find(item => item.value === match?.[1]) || null;
    },
    append(item) {
      item.remove = function () {
        select.options = select.options.filter(other => other !== item);
      };
      this.options.push(item);
    }
  };
  return select;
}

function groupPanel(t, select, withTags) {
  const prior = globalThis.document;
  globalThis.document = {
    getElementById: id => (id === 'projectLibraryGroup' ? select : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: tag => ({ tag, value: '', textContent: '' })
  };
  t.after(() => {
    globalThis.document = prior;
  });
  const panel = new ProjectLibraryPanel({
    workspaceId: 'home',
    workspaceSlug: 'h',
    surface: 'songs'
  });
  panel.summary = { words: words(withTags) };
  return panel;
}

test('Group by offers the tags under their declared name, and loses them with the field', t => {
  const select = groupSelect();
  const panel = groupPanel(t, select, true);
  panel.renderGroupByOptions();
  assert.deepEqual(
    select.options.map(option => [option.value, option.textContent]),
    [
      ['', ''],
      ['year', 'year'],
      ['folder', 'folder'],
      ['tags', 'Tags']
    ]
  );
  panel.renderGroupByOptions();
  assert.equal(select.options.length, 4, 'drawn once');
  assert.equal(panel.headingNone('tags'), 'No tags');
  assert.equal(panel.headingNone('year'), '');
  select.value = 'tags';
  panel.summary = { words: words(false) };
  panel.renderGroupByOptions();
  assert.equal(select.options.length, 3);
  assert.equal(select.value, '', 'a list grouped by tags opens on None');
  assert.equal(panel.headingNone('tags'), '');
});

test('a list grouped by tags that the server now refuses reads its words again and shows ungrouped', async t => {
  const select = groupSelect();
  const panel = groupPanel(t, select, true);
  panel.renderGroupByOptions();
  select.value = 'tags';
  const reads = [];
  let summaries = 0;
  panel.loadSummary = async () => {
    summaries++;
    panel.summary = { words: words(false) };
    panel.renderGroupByOptions();
    return panel.summary;
  };
  const statuses = [];
  panel.status = text => statuses.push(text);
  const original = panel.runSearch.bind(panel);
  panel.runSearch = async (more, options = {}) => {
    reads.push(options.relabelled ? 'again' : 'first');
    // What runSearch's catch does with a 409 for the tags grouping.
    if (!options.relabelled) return original(more, options);
    return true;
  };
  panel.hasSongs = true;
  panel.browserQuery = () => ({ group: select.value, text: '', ranges: {}, collectionID: '' });
  panel.renderAppliedFilters = () => {};
  panel.request = async () => {
    const error = new Error('conflict');
    error.status = 409;
    throw error;
  };
  const tbody = { replaceChildren() {} };
  const more = { hidden: true, disabled: false };
  globalThis.document.getElementById = id =>
    ({ projectLibraryGroup: select, projectLibraryRows: tbody, projectLibraryMore: more })[id] ||
    null;
  await panel.runSearch(false, {});
  assert.deepEqual(reads, ['first', 'again']);
  assert.equal(summaries, 1);
  assert.equal(select.value, '');
  assert.equal(
    statuses.at(-1),
    'Grouping by Tags is not available on this Base now, so the list is not grouped.'
  );
});

test('the tags grouping counts only on a Home that declares tags', () => {
  assert.equal(TAGS_GROUPING, 'tags');
  assert.equal(activeGrouping({ group: 'tags', text: '' }, { tags: true }), 'tags');
  assert.equal(
    activeGrouping({ group: 'tags', text: '' }),
    '',
    'a choice remembered on a Home that no longer has tags opens on None'
  );
  assert.equal(
    activeGrouping({ group: 'tags', text: 'night' }, { tags: true }),
    '',
    'text makes the list flat'
  );
  assert.equal(activeGrouping({ group: 'label', text: '' }, { tags: true }), '');
  assert.equal(activeGrouping({ group: 'year', text: '' }, { tags: true }), 'year');
});

test('a tag heading reads its value, and the last one the declared "No …"', () => {
  assert.equal(headingLabel('tags', { id: 'tag-abc', label: 'hiphop' }), 'hiphop');
  assert.equal(headingLabel('tags', { id: 'none' }, 'No tags'), 'No tags');
  assert.equal(headingLabel('year', { id: 'none' }, ''), 'No save date');
});

// A song under two open tag headings is one song for selection, counts and
// More.
test('a song under two open headings counts once', () => {
  const groups = [
    { id: 'tag-b', label: 'beat', count: 2 },
    { id: 'tag-h', label: 'hiphop', count: 1 }
  ];
  const list = new GroupedList('tags', {
    group: 'tags',
    revision: 3,
    total: 2,
    groups,
    heading: 'tag-b',
    rows: [{ id: 'one' }, { id: 'two' }]
  });
  assert.equal(
    list.take('tag-h', { group: 'tags', revision: 3, heading: 'tag-h', rows: [{ id: 'one' }] }),
    true
  );
  assert.deepEqual(
    list.rows().map(row => row.id),
    ['one', 'two']
  );
  assert.equal(list.hasMore(), false);
});

// The selected song's new tag sits under a closed heading: the re-read keeps
// the open headings and opens the one that now holds it.
test('a re-read opens the closed heading that now holds the song to show', async t => {
  const panel = groupPanel(t, groupSelect(), true);
  const groups = [
    { id: 'tag-a', label: 'ambient', count: 1 },
    { id: 'tag-h', label: 'hiphop', count: 2 },
    { id: 'none', count: 1 }
  ];
  const asked = [];
  panel.request = async path => {
    const query = new URLSearchParams(path.split('?')[1]);
    asked.push([query.get('heading') || '', query.get('song') || '']);
    const heading = query.get('heading') || (query.get('song') ? 'tag-h' : 'tag-a');
    const rows = { 'tag-a': [{ id: 'one' }], 'tag-h': [{ id: 'two' }, { id: 'moved' }] }[heading];
    return { group: 'tags', revision: 9, total: 4, groups, heading, rows };
  };
  const read = await panel.readGrouped({ folderSections: true }, 'tags', {
    current: () => true,
    song: 'moved',
    headings: [{ id: 'tag-a', pages: 1 }]
  });
  assert.deepEqual(asked, [
    ['tag-a', ''],
    ['', 'moved']
  ]);
  assert.equal(read.list.isOpen('tag-a'), true, 'the open heading stays open');
  assert.equal(read.list.isOpen('tag-h'), true, 'the song’s new heading opens');
  assert.equal(
    read.list.rows().some(row => row.id === 'moved'),
    true
  );
});
