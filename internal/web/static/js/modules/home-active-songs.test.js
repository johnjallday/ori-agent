// Tests for home-active-songs.js: the picker's paging while the library is
// written (music-base-active-songs).
//   node --test internal/web/static/js/modules/home-active-songs.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextNewPage, projectPath, remainingSongs } from './home-active-songs.js';

const stale = () => Object.assign(new Error('Project library changed'), { status: 409 });

test('Show more reads the next page with its cursor', async () => {
  const asked = [];
  const page = await nextNewPage(
    async query => {
      asked.push(query.toString());
      return { rows: [{ id: 'c' }], next_cursor: '' };
    },
    'k2',
    new Set(['a', 'b']),
    2
  );
  assert.deepEqual(asked, ['page_size=2&cursor=k2']);
  assert.deepEqual(
    page.rows.map(r => r.id),
    ['c']
  );
});

test('a library write since the last page starts over until a page shows a new song', async () => {
  const pages = {
    '': { rows: [{ id: 'a' }, { id: 'b' }], next_cursor: 'n1' },
    n1: { rows: [{ id: 'c' }, { id: 'd' }], next_cursor: 'n2' }
  };
  const asked = [];
  const page = await nextNewPage(
    async query => {
      const cursor = query.get('cursor') || '';
      asked.push(cursor);
      if (cursor === 'old') throw stale();
      return pages[cursor];
    },
    'old',
    new Set(['a', 'b']),
    2
  );
  assert.deepEqual(asked, ['old', '', 'n1']);
  assert.deepEqual(
    page.rows.map(r => r.id),
    ['c', 'd']
  );
});

test('the first page, or any other refusal, is not retried', async () => {
  await assert.rejects(
    nextNewPage(
      async () => {
        throw stale();
      },
      '',
      new Set()
    ),
    /changed/
  );
  await assert.rejects(
    nextNewPage(
      async () => {
        throw Object.assign(new Error('offline'), { status: 0 });
      },
      'k',
      new Set()
    ),
    /offline/
  );
});

test('Select all includes later pages once, even after a stale cursor and overlapping active songs', async () => {
  const initial = new Map([
    ['a', { id: 'a' }],
    ['active', { id: 'active' }]
  ]);
  const pages = {
    '': { rows: [{ id: 'a' }], next_cursor: 'c2' },
    c2: { rows: [{ id: 'active' }, { id: 'b' }], next_cursor: 'c3' },
    c3: { rows: [{ id: 'c' }] }
  };
  const pending = await remainingSongs(
    async query => {
      const cursor = query.get('cursor') || '';
      if (cursor === 'old') throw stale();
      return pages[cursor];
    },
    'old',
    initial
  );
  assert.deepEqual(pending, [{ id: 'b' }, { id: 'c' }]);
  assert.equal(initial.size, 2);
});

test('Select all stages no partial change on a read failure, malformed page or repeated cursor', async () => {
  for (const last of [new Error('offline'), {}, { rows: [], next_cursor: 'again' }]) {
    const initial = new Map([['a', { id: 'a' }]]);
    await assert.rejects(
      remainingSongs(
        async query => {
          if (query.get('cursor') === 'first') return { rows: [{ id: 'b' }], next_cursor: 'again' };
          if (last instanceof Error) throw last;
          return last;
        },
        'first',
        initial
      ),
      /offline|could not be read|list changed/
    );
    assert.deepEqual([...initial.keys()], ['a']);
  }
});

test('paths distinguish equal folder names and fall back to the owner label without a root', () => {
  const roots = new Map([
    ['a', '/disk1/Music/'],
    ['b', '/disk2/Music'],
    ['c', 'D:\\Music\\']
  ]);
  const path = (root_id, relative_path) =>
    projectPath({ project_location: { root_id, relative_path } }, roots);
  assert.equal(path('a', 'Mix/Take.rpp'), '/disk1/Music/Mix/Take.rpp');
  assert.equal(path('b', 'Mix/Take.rpp'), '/disk2/Music/Mix/Take.rpp');
  assert.equal(path('c', 'Mix\\Take.rpp'), 'D:\\Music\\Mix\\Take.rpp');
  assert.equal(path('b', ''), '/disk2/Music');
  assert.equal(projectPath({ folder_label: 'Music / Song' }, roots), 'Music / Song');
  assert.equal(path('revoked', 'hidden'), '');
  assert.equal(projectPath({}, roots), '');
});
