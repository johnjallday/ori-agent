// Tests for home-active-songs.js: the picker's paging while the library is
// written (music-base-active-songs).
//   node --test internal/web/static/js/modules/home-active-songs.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { nextNewPage } from './home-active-songs.js';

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
