import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectLibraryPanel } from './project-library.js';
import {
  TAG_CHOICE_NEW,
  tagAddOptions,
  tagBulkResultText,
  tagChoice,
  tagRemoveOptions
} from './project-library-tags.js';

// home-songs-style 2.0: Add to / Remove from tags for the ticked songs,
// through the bulk edit's own write, with its cap, skips and Undo.

const tags = { id: 'tags', label: 'Tags' };
const words = (withTags = true) => ({
  source: 'package',
  noun: 'Song',
  noun_plural: 'Songs',
  roster_title: 'Songs and assistants',
  facts: [],
  fields: [
    { id: 'key', label: 'Key', kind: 'text' },
    ...(withTags ? [{ id: 'tags', label: 'Tags', kind: 'tags' }] : [])
  ]
});

test('the bar adds a tag in use or a new one, and removes one the ticked songs hold', () => {
  const add = tagAddOptions(tags, [
    { value: 'hiphop', count: 6 },
    { value: 'beat', count: 2 }
  ]);
  assert.deepEqual(
    add.map(option => option.text),
    ['Add to tags…', '#hiphop', '#beat', 'New…']
  );
  assert.deepEqual(tagChoice(add[1].value), { kind: 'tag', value: 'hiphop' });
  assert.deepEqual(tagChoice(TAG_CHOICE_NEW), { kind: 'new', value: '' });
  assert.equal(tagChoice(''), null);
  assert.equal(tagChoice('tag:'), null);
  // A tag named like a choice is still a tag.
  assert.deepEqual(tagChoice(tagAddOptions(tags, [{ value: 'new', count: 1 }])[1].value), {
    kind: 'tag',
    value: 'new'
  });
  const remove = tagRemoveOptions(tags, [
    { tags: ['melodic', 'beat'] },
    { tags: ['Beat'] },
    { tags: [] },
    {}
  ]);
  assert.deepEqual(
    remove.map(option => option.text),
    ['Remove from tags…', '#beat', '#melodic']
  );
  assert.equal(tagBulkResultText('add', 'hiphop', '6 songs'), 'Added #hiphop to 6 songs');
  assert.equal(
    tagBulkResultText('remove', 'beat', '5 songs', ' · 1 skipped (changed elsewhere)'),
    'Removed #beat from 5 songs · 1 skipped (changed elsewhere)'
  );
});

function element(id) {
  return {
    id,
    hidden: true,
    disabled: false,
    textContent: '',
    value: '',
    dataset: {},
    attributes: {},
    children: [],
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    replaceChildren(...nodes) {
      this.children = nodes;
    },
    setCustomValidity() {},
    focus() {}
  };
}

function barDom(t) {
  const elements = new Map();
  for (const id of [
    'projectLibraryBulk',
    'projectLibraryBulkCount',
    'projectLibraryBulkStage',
    'projectLibraryBulkStatus',
    'projectLibraryBulkPriority',
    'projectLibraryBulkTagAdd',
    'projectLibraryBulkTagRemove',
    'projectLibraryBulkTagNew',
    'projectLibraryBulkTagNewLabel',
    'projectLibraryBulkTagInput',
    'projectLibraryBulkTagApply',
    'projectLibraryBulkResult',
    'projectLibraryBulkResultText',
    'projectLibraryBulkUndo'
  ])
    elements.set(id, element(id));
  const prior = globalThis.document;
  globalThis.document = {
    getElementById: id => elements.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: tag => ({ tag, ...element(''), textContent: '' })
  };
  const timers = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  globalThis.setTimeout = () => 1;
  globalThis.clearTimeout = () => {};
  t.after(() => {
    globalThis.document = prior;
    globalThis.setTimeout = timers.set;
    globalThis.clearTimeout = timers.clear;
  });
  return elements;
}

function barPanel(rows, { withTags = true, uses = [] } = {}) {
  const panel = new ProjectLibraryPanel({
    workspaceId: 'home',
    workspaceSlug: 'h',
    surface: 'songs'
  });
  panel.summary = { words: words(withTags) };
  panel.state = { provider_read_only: false };
  panel.tagUses = uses;
  panel.rows = rows;
  for (const row of rows) {
    panel.selectedProjects.add(row.id);
    panel.selectedRows.set(row.id, row);
  }
  panel.status = () => {};
  panel.renderRows = () => {};
  panel.refreshBrowserMetadata = async () => {};
  return panel;
}

const song = (id, extra = {}) => ({ id, name: `Song ${id}`, fields_revision: 1, ...extra });

test('Add and Remove show only on a Home that declares tags, named by them', t => {
  const elements = barDom(t);
  const panel = barPanel([song('a', { tags: ['beat'] })], {
    uses: [{ value: 'hiphop', count: 2 }]
  });
  panel.renderBulkControls();
  const add = elements.get('projectLibraryBulkTagAdd');
  const remove = elements.get('projectLibraryBulkTagRemove');
  assert.equal(add.hidden, false);
  assert.equal(add.disabled, false);
  assert.equal(add.attributes['aria-label'], 'Add to tags of the selected songs');
  assert.deepEqual(
    add.children.map(option => option.textContent),
    ['Add to tags…', '#hiphop', 'New…']
  );
  assert.deepEqual(
    remove.children.map(option => option.textContent),
    ['Remove from tags…', '#beat']
  );
  assert.equal(remove.disabled, false);
  assert.equal(elements.get('projectLibraryBulkTagNewLabel').textContent, 'Add to tags');
  const untagged = barPanel([song('a')]);
  untagged.renderBulkControls();
  assert.equal(remove.disabled, true, 'nothing to remove from untagged songs');
  const none = barPanel([song('a')], { withTags: false });
  none.renderBulkControls();
  assert.equal(add.hidden, true, 'a Home without tags has no Add or Remove');
  assert.equal(remove.hidden, true);
});

test('one press adds a tag to every ticked song, and Undo puts back each one’s own tags', async t => {
  const elements = barDom(t);
  const rows = [
    song('a', { tags: ['beat'], fields_revision: 3 }),
    song('b', { fields_revision: 1 }),
    song('c', { tags: ['beat'], fields_revision: 7 })
  ];
  const panel = barPanel(rows);
  const posts = [];
  panel.post = async (path, body) => {
    posts.push({ path, body: JSON.parse(JSON.stringify(body)) });
    if (posts.length === 1)
      return {
        updated: [
          {
            entry_id: 'a',
            fields: { revision: 4, extra: { key: ['F'], tags: ['beat', 'HipHop'] } }
          },
          { entry_id: 'b', fields: { revision: 2, extra: { tags: ['HipHop'] } } }
        ],
        skipped: [{ entry_id: 'c', reason: 'too_many_tags' }]
      };
    return {
      updated: body.entries.map(entry => ({
        entry_id: entry.entry_id,
        fields: {
          revision: entry.if_fields_revision + 1,
          extra: body.patch.tags.set.length ? { tags: body.patch.tags.set } : {}
        }
      })),
      skipped: []
    };
  };
  await panel.applyBulkTags('add', ['hiphop'], null);
  assert.equal(posts[0].path, '/projects/fields/bulk');
  assert.deepEqual(posts[0].body.entries, [
    { entry_id: 'a', if_fields_revision: 3 },
    { entry_id: 'b', if_fields_revision: 1 },
    { entry_id: 'c', if_fields_revision: 7 }
  ]);
  assert.deepEqual(posts[0].body.patch, { tags: { id: 'tags', add: ['hiphop'] } });
  assert.deepEqual(rows[0].tags, ['beat', 'HipHop']);
  assert.deepEqual(rows[2].tags, ['beat'], 'a skipped song keeps what the list showed');
  assert.equal(panel.selectedProjects.size, 0);
  assert.equal(
    elements.get('projectLibraryBulkResultText').textContent,
    'Added #HipHop to 2 songs · 1 skipped (already full)'
  );
  assert.equal(elements.get('projectLibraryBulkUndo').hidden, false);

  await panel.undoBulk(null);
  const undos = posts.slice(1).map(post => post.body);
  assert.deepEqual(
    undos.map(body => [body.patch, body.entries]),
    [
      [{ tags: { id: 'tags', set: ['beat'] } }, [{ entry_id: 'a', if_fields_revision: 4 }]],
      [{ tags: { id: 'tags', set: [] } }, [{ entry_id: 'b', if_fields_revision: 2 }]]
    ]
  );
  assert.deepEqual(rows[0].tags, ['beat']);
  assert.deepEqual(rows[1].tags, [], 'a song with no earlier tags has none again');
  assert.equal(elements.get('projectLibraryBulkResultText').textContent, 'Undid: restored 2 songs');
});

test('Remove sends the tag, and a read-only Home or no ticked song sends nothing', async t => {
  barDom(t);
  const panel = barPanel([song('a', { tags: ['beat'] })]);
  const bodies = [];
  panel.post = async (_, body) => {
    bodies.push(body);
    return { updated: [{ entry_id: 'a', fields: { revision: 2, extra: {} } }], skipped: [] };
  };
  await panel.applyBulkTags('remove', ['beat'], null);
  assert.deepEqual(bodies[0].patch, { tags: { id: 'tags', remove: ['beat'] } });
  const readOnly = barPanel([song('a')]);
  readOnly.state = { provider_read_only: true };
  readOnly.post = panel.post;
  await readOnly.applyBulkTags('add', ['x'], null);
  const empty = barPanel([]);
  empty.post = panel.post;
  await empty.applyBulkTags('add', ['x'], null);
  assert.equal(bodies.length, 1);
});

test('inline tags use only the reviewed row and Undo restores it without changing other picks', async t => {
  const elements = barDom(t);
  const row = song('a', { suggested_tags: ['beat'] });
  const panel = barPanel([row, song('b')]);
  panel.tagReview = { all: 2, suggested: 1 };
  panel.browserQuery = () => ({ view: 'suggested' });
  const writes = [];
  panel.post = async (path, body) => {
    assert.equal(path, '/projects/fields/bulk');
    writes.push(body);
    return {
      updated: [
        {
          entry_id: 'a',
          fields: {
            revision: writes.length + 1,
            extra: { tags: body.patch?.tags.add || body.entries[0].tags.set }
          }
        }
      ]
    };
  };
  await panel.answerTagAsk(row, { tags: ['jazz', 'live'] }, null, { inline: true });
  assert.deepEqual(writes[0].patch, { tags: { id: 'tags', add: ['jazz', 'live'] } });
  assert.deepEqual(writes[0].entries, [{ entry_id: 'a', if_fields_revision: 1 }]);
  assert.equal(elements.get('projectLibraryBulkUndo').hidden, false);
  assert.deepEqual([...panel.selectedProjects], ['b']);
  assert.equal(row.suggested_tags, undefined);
  await panel.undoBulk();
  assert.equal(writes[1].patch, undefined);
  assert.deepEqual(writes[1].entries, [
    { entry_id: 'a', if_fields_revision: 2, tags: { id: 'tags', set: [] } }
  ]);
  assert.deepEqual(row.tags, []);
});

test('inline dismissal keeps tags empty and can only undo the exact pass', async t => {
  barDom(t);
  const row = song('a', { suggested_tags: ['beat'] });
  const panel = barPanel([row]);
  const writes = [];
  const stamp = { at: '2026-12-27T15:00:00Z' };
  panel.post = async (path, body) => {
    writes.push(body);
    return {
      updated: [
        {
          entry_id: 'a',
          fields: { revision: 1 },
          tags_passed: writes.length === 1,
          undo_pass: writes.length === 1 ? stamp : null
        }
      ]
    };
  };
  const dismiss = target => panel.answerTagAsk(target, { pass: true }, null, { inline: true });
  await dismiss(row);
  panel.tagReview = { all: 1, suggested: 1 };
  await dismiss({ ...row });
  panel.state.provider_read_only = true;
  await dismiss(row);
  assert.equal(writes.length, 0);
  panel.state.provider_read_only = false;
  await dismiss(row);
  assert.deepEqual(writes[0].entries, [{ entry_id: 'a', if_fields_revision: 1, pass: true }]);
  assert.equal(writes[0].patch, undefined);
  assert.equal(row.tags_passed, true);
  assert.deepEqual(row.tags, []);
  await panel.undoBulk();
  assert.deepEqual(writes[1].entries, [
    { entry_id: 'a', if_fields_revision: 1, pass: false, undo_pass: stamp }
  ]);
  assert.equal(writes[1].patch, undefined);
  assert.equal(row.tags_passed, false);
});

test('a stale tag review refreshes the row and offers no undo of somebody else’s edit', async t => {
  const elements = barDom(t);
  const row = song('a', { suggested_tags: ['beat'] });
  const panel = barPanel([row]);
  panel.tagReview = { all: 1, suggested: 1 };
  let refreshed = 0;
  let message;
  panel.status = s => {
    message = s;
  };
  panel.refreshBrowserMetadata = async () => {
    refreshed++;
  };
  panel.post = async () => ({ skipped: [{ entry_id: 'a', reason: 'revision_changed' }] });
  await panel.answerTagAsk(row, { tags: ['beat'] }, null, { inline: true });
  assert.equal(refreshed, 1);
  assert.match(message, /changed somewhere else/);
  assert.equal(elements.get('projectLibraryBulkUndo').hidden, true);
  assert.equal(panel.bulkUndo, null);
});
