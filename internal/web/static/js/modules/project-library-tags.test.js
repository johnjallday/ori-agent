import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TAG_OFFERS,
  collapseTag,
  editableFields,
  noTagsText,
  storedTagValues,
  tagKey,
  tagOffers,
  tagSavedText,
  tagSkippedText,
  tagUses,
  tagsField,
  typedTags
} from './project-library-tags.js';
import { ProjectLibraryPanel, extraFieldRows, fieldsPatchLines } from './project-library.js';

// home-songs-style: the card's tags field (Tags on a Music Home).

const songWords = (withTags = true) => ({
  source: 'package',
  noun: 'Song',
  noun_plural: 'Songs',
  roster_title: 'Songs and assistants',
  facts: [],
  fields: [
    { id: 'key', label: 'Key', kind: 'text' },
    { id: 'mix_notes', label: 'Mix notes', kind: 'text' },
    ...(withTags ? [{ id: 'tags', label: 'Tags', kind: 'tags' }] : [])
  ]
});
const tags = { id: 'tags', label: 'Tags' };

test('the tags field and the words built from its declared name', () => {
  assert.deepEqual(tagsField(songWords()), tags);
  assert.equal(tagsField(songWords(false)), null);
  assert.equal(tagsField({ fields: [{ id: 'moods', label: ' ', kind: 'tags' }] }), null);
  assert.equal(noTagsText({ id: 'moods', label: 'Moods' }), 'No moods');
  assert.equal(noTagsText(tags), 'No tags');
  assert.equal(tagSavedText(['hiphop', 'beat'], []), 'Added #hiphop #beat.');
  assert.equal(tagSavedText([], ['beat']), 'Removed #beat.');
  assert.match(
    tagSkippedText(tags, 'revision_changed', 'song'),
    /^This song was changed somewhere else/
  );
  assert.match(tagSkippedText(tags, 'not_found', 'project'), /^This project is no longer/);
  assert.equal(
    tagSkippedText(tags, 'too_many_tags', 'song'),
    'This song already has 8 tags. Remove one first.'
  );
  assert.deepEqual(
    editableFields(songWords().fields).map(field => field.id),
    ['key', 'mix_notes'],
    'the tags are never a text or list control'
  );
});

test('typed tags, sameness and the offers', () => {
  assert.equal(collapseTag('  #Melodic \t techno '), 'Melodic techno');
  assert.equal(tagKey('#HipHop'), tagKey('hiphop'));
  assert.notEqual(tagKey('beat'), tagKey('beats'));
  assert.deepEqual(typedTags(' hiphop, #beat ,melodic, HIPHOP'), {
    tags: ['hiphop', 'beat', 'melodic']
  });
  assert.deepEqual(typedTags(' , # '), { error: 'empty' });
  assert.deepEqual(typedTags('x'.repeat(33)), { error: 'invalid' });
  assert.deepEqual(typedTags('a,b,c,d,e,f,g,h,i'), { error: 'invalid' });
  assert.deepEqual(typedTags('é'.repeat(32)), { tags: ['é'.repeat(32)] });
  const uses = tagUses({
    tags: [
      { value: 'hiphop', count: 6 },
      { value: 'beat', count: 2 },
      { value: '', count: 1 },
      { value: 'Bad', count: 0 },
      null
    ]
  });
  assert.deepEqual(
    uses.map(use => use.value),
    ['hiphop', 'beat']
  );
  assert.deepEqual(
    tagOffers(uses, ['HipHop']).map(use => use.value),
    ['beat'],
    'a tag the song holds is not offered'
  );
  const many = Array.from({ length: 200 }, (_, i) => ({ value: `tag ${i}`, count: 200 - i }));
  assert.equal(tagOffers(many, []).length, TAG_OFFERS, 'two hundred tags offer the most used few');
  assert.deepEqual(storedTagValues({ extra: { tags: ['hiphop', 'beat'] } }, tags), [
    'hiphop',
    'beat'
  ]);
  assert.deepEqual(storedTagValues({}, tags), []);
});

test('the Edit dialog’s lines and the pane’s plugin rows leave the tags out', () => {
  const rows = extraFieldRows({ key: ['F'], tags: ['hiphop'] }, songWords());
  assert.deepEqual(
    rows.map(([name]) => name),
    ['Key', 'Mix notes']
  );
  assert.deepEqual(fieldsPatchLines({ extra: { key: ['G'] } }, songWords()), [
    'Key: G',
    'Mix notes: None'
  ]);
});

// A small DOM: enough for the pane's tags block and a list row.
function fakeElement(tag) {
  return {
    tag,
    attributes: {},
    dataset: {},
    children: [],
    listeners: {},
    className: '',
    style: {},
    _text: '',
    get textContent() {
      return (
        this._text +
        this.children.map(child => (typeof child === 'string' ? child : child.textContent)).join('')
      );
    },
    set textContent(value) {
      this._text = String(value);
      this.children = [];
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    getAttribute(name) {
      return this.attributes[name] ?? null;
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    addEventListener(type, listener) {
      (this.listeners[type] ||= []).push(listener);
    },
    setCustomValidity(message) {
      this.validity = message;
    },
    focus() {}
  };
}

function all(element, predicate, found = []) {
  if (!element || typeof element === 'string') return found;
  if (predicate(element)) found.push(element);
  for (const child of element.children) all(child, predicate, found);
  return found;
}

function tagsPanel(t, { words = songWords(), readOnly = false, uses = [] } = {}) {
  const prior = globalThis.document;
  globalThis.document = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: fakeElement
  };
  t.after(() => {
    globalThis.document = prior;
  });
  const panel = new ProjectLibraryPanel({
    workspaceId: 'home',
    workspaceSlug: 'h',
    surface: 'songs'
  });
  panel.summary = { words };
  panel.state = { provider_read_only: readOnly };
  panel.tagUses = uses;
  panel.messages = [];
  panel.status = text => panel.messages.push(text);
  return panel;
}

const detail = (extra = {}) => ({
  row: { id: 'one', name: 'One', fields_revision: 3 },
  fields: { extra }
});

test('the pane shows the tags with nothing to pick yet, then the tags in use', t => {
  const empty = tagsPanel(t).tagsPanel(detail());
  assert.equal(all(empty, el => el.tag === 'h4')[0].textContent, 'Tags');
  assert.equal(
    all(empty, el => el.className === 'project-library-tags-current')[0].textContent,
    'No tags'
  );
  assert.equal(all(empty, el => el.dataset.libraryTagOffer).length, 0);
  assert.equal(all(empty, el => el.tag === 'input').length, 1, 'a way to type the first one');

  const uses = [
    { value: 'hiphop', count: 6 },
    { value: 'beat', count: 2 }
  ];
  const held = tagsPanel(t, { uses }).tagsPanel(detail({ tags: ['beat'] }));
  const offers = all(held, el => el.tag === 'button' && el.dataset.libraryTagOffer);
  assert.deepEqual(
    offers.map(button => button.textContent),
    ['#hiphop']
  );
  assert.equal(offers[0].attributes['aria-label'], 'Add hiphop to tags');
  const remove = all(held, el => el.className === 'project-library-tag-remove');
  assert.equal(remove.length, 1);
  assert.equal(remove[0].attributes['aria-label'], 'Remove beat from tags');
  assert.deepEqual(
    all(held, el => el.tag === 'option').map(option => option.value),
    ['hiphop', 'beat'],
    'every tag in use can be typed'
  );
});

test('a full song offers no more; a read-only Home shows chips only; no tags field, no block', t => {
  const eight = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const full = tagsPanel(t, { uses: [{ value: 'z', count: 1 }] }).tagsPanel(
    detail({ tags: eight })
  );
  assert.equal(all(full, el => el.tag === 'input' || el.dataset.libraryTagOffer).length, 0);
  assert.match(
    all(full, el => el.className === 'project-library-note')[0].textContent,
    /at most 8 tags/
  );
  const shown = tagsPanel(t, { readOnly: true, uses: [{ value: 'x', count: 1 }] }).tagsPanel(
    detail({ tags: ['<b>hiphop</b>'] })
  );
  assert.match(
    all(shown, el => el.className === 'project-library-tags-current')[0].textContent,
    /<b>hiphop<\/b>/,
    'the owner’s words are text, never markup'
  );
  assert.equal(all(shown, el => el.tag === 'button' || el.tag === 'input').length, 0);
  assert.equal(tagsPanel(t, { words: songWords(false) }).tagsPanel(detail()), null);
});

test('one press is the bulk write with one song and its revision, and says what happened', async t => {
  const panel = tagsPanel(t, { uses: [{ value: 'HipHop', count: 6 }] });
  const posts = [];
  let refreshes = 0;
  panel.post = async (path, body) => {
    posts.push({ path, body });
    if (posts.length === 1)
      return {
        updated: [
          { entry_id: 'one', fields: { revision: 4, extra: { key: ['F'], tags: ['HipHop'] } } }
        ],
        skipped: []
      };
    if (posts.length === 2)
      return {
        updated: [{ entry_id: 'one', fields: { revision: 5, extra: { key: ['F'] } } }],
        skipped: []
      };
    return { updated: [], skipped: [{ entry_id: 'one', reason: 'too_many_tags' }] };
  };
  panel.refreshBrowserMetadata = async () => {
    refreshes++;
  };
  panel.rows = [{ id: 'one', fields_revision: 3 }];
  await panel.editSongTags(detail(), { add: ['hiphop'] }, null);
  assert.equal(posts[0].path, '/projects/fields/bulk');
  assert.deepEqual(posts[0].body.entries, [{ entry_id: 'one', if_fields_revision: 3 }]);
  assert.deepEqual(posts[0].body.patch, { tags: { id: 'tags', add: ['hiphop'] } });
  assert.match(posts[0].body.idempotency_key, /^library-tags-/);
  assert.deepEqual(panel.rows[0].tags, ['HipHop'], 'the row takes the Home’s spelling');
  assert.equal(panel.messages.at(-1), 'Added #HipHop.');
  await panel.editSongTags(
    { ...detail(), row: { id: 'one', fields_revision: 4 } },
    { remove: ['HipHop'] },
    null
  );
  assert.deepEqual(posts[1].body.patch, { tags: { id: 'tags', remove: ['HipHop'] } });
  assert.deepEqual(panel.rows[0].tags, []);
  assert.equal(panel.messages.at(-1), 'Removed #HipHop.');
  await panel.editSongTags(
    { ...detail(), row: { id: 'one', fields_revision: 5 } },
    { add: ['x'] },
    null
  );
  assert.equal(panel.messages.at(-1), 'This song already has 8 tags. Remove one first.');
  assert.equal(refreshes, 3, 'the list and the pane are read again each time');
});

test('a list row shows its tags beside its folder as chips, named by the declared name', t => {
  const panel = tagsPanel(t);
  panel.browser = { selected: '' };
  panel.columns = [];
  const row = panel.rowNode(
    { id: 'one', name: 'One', group: 'Album', tags: ['hiphop', 'beat'], fields_revision: 1 },
    []
  );
  const meta = all(row, el => el.className === 'project-library-group')[0];
  assert.equal(meta.textContent, 'Album · Tags: #hiphop #beat');
  assert.equal(
    all(meta, el => el.className === 'project-library-meta-separator')[0].attributes['aria-hidden'],
    'true'
  );
  assert.equal(
    all(meta, el => el.className === 'project-library-tag-hash')[0].attributes['aria-hidden'],
    'true'
  );
  assert.equal(
    all(meta, el => el.className === 'project-library-tag-remove').length,
    0,
    'rows have no ×'
  );
  const off = tagsPanel(t, { words: songWords(false) });
  off.browser = { selected: '' };
  off.columns = [];
  const plain = off.rowNode(
    { id: 'one', name: 'One', group: 'Album', tags: ['hiphop'], fields_revision: 1 },
    []
  );
  assert.equal(all(plain, el => el.className === 'project-library-group')[0].textContent, 'Album');
});
