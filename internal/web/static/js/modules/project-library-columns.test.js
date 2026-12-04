import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LAST_SAVED_COLUMN,
  ProjectLibraryPanel,
  isNumberColumn,
  rangeLabel,
  rangeParams,
  rangeValue
} from './project-library.js';
import { navigationIntent, rangesIntent } from './project-library-browser.js';

// Sort and filter by the Home's own columns (home-songs-list B6–B8). The
// columns, their IDs and labels come from the Home's declared tree.

const tempo = { id: 'tempo_bpm', label: 'Tempo', kind: 'tempo' };
const length = { id: 'length_seconds', label: 'Length', kind: 'length' };
const tracks = { id: 'track_count', label: 'Tracks', kind: 'track_count' };
const columns = [LAST_SAVED_COLUMN, tempo, length, tracks];

test('only the number kinds sort and range by a value', () => {
  assert.deepEqual(columns.map(isNumberColumn), [false, true, true, true]);
});

test('a typed end is a number, or m:ss for a length; empty is open, nonsense is refused', () => {
  assert.equal(rangeValue('', 'tempo'), null);
  assert.equal(rangeValue('  ', 'tempo'), null);
  assert.equal(rangeValue('120', 'tempo'), 120);
  assert.equal(rangeValue('92.5', 'tempo'), 92.5);
  assert.ok(Number.isNaN(rangeValue('fast', 'tempo')));
  assert.ok(Number.isNaN(rangeValue('-3', 'track_count')));
  assert.equal(rangeValue('3:41', 'length'), 221);
  assert.equal(rangeValue('1:02:05', 'length'), 3725);
  assert.equal(rangeValue('4', 'length'), 240, 'a bare length is minutes');
  assert.ok(Number.isNaN(rangeValue('3:4x', 'length')));
  assert.ok(Number.isNaN(rangeValue('1:2:3:4', 'length')));
});

test('typed ranges become the request’s lowest and highest values', () => {
  assert.deepEqual(
    rangeParams(
      { tempo_bpm: { min: '100', max: '130' }, length_seconds: { max: '4:00' } },
      columns
    ),
    {
      params: { min_tempo_bpm: '100', max_tempo_bpm: '130', max_length_seconds: '240' },
      column: '',
      error: ''
    }
  );
  assert.deepEqual(
    rangeParams({ tempo_bpm: { min: '100' } }, columns).params,
    { min_tempo_bpm: '100' },
    'a range with only one end'
  );
  assert.deepEqual(
    rangeParams({ bpm: { min: '1' }, last_saved: { min: '1' } }, columns).params,
    {},
    'a column the Home does not show, or one that is not a number, sends nothing'
  );
});

test('a lowest above the highest, or an end that cannot be read, sends nothing and says why', () => {
  assert.deepEqual(rangeParams({ tempo_bpm: { min: '140', max: '100' } }, columns), {
    params: {},
    column: 'tempo_bpm',
    error: 'The lowest Tempo is above the highest.'
  });
  assert.deepEqual(rangeParams({ length_seconds: { min: 'long' } }, columns), {
    params: {},
    column: 'length_seconds',
    error: 'Length: enter a number or m:ss.'
  });
  assert.equal(
    rangeParams({ track_count: { max: 'many' } }, columns).error,
    'Tracks: enter a number.'
  );
});

test('the applied filters line says each range in the Home’s words', () => {
  assert.equal(rangeLabel(tempo, { min: '100', max: '130' }), 'Tempo 100–130');
  assert.equal(rangeLabel(tempo, { min: '100' }), 'Tempo from 100');
  assert.equal(rangeLabel(length, { max: '4:00' }), 'Length up to 4:00');
  assert.equal(rangeLabel(tempo, {}), '');
});

test('a remembered column sort and ranges survive; anything malformed is dropped', () => {
  const intent = navigationIntent({
    query: {
      sort: 'tempo_bpm',
      direction: 'desc',
      ranges: {
        tempo_bpm: { min: '100', max: '130' },
        length_seconds: { max: '/etc/passwd' },
        'Bad Column': { min: '1' },
        track_count: { min: 5 }
      }
    }
  });
  assert.equal(intent.query.sort, 'tempo_bpm');
  assert.equal(intent.query.direction, 'desc');
  assert.deepEqual(intent.query.ranges, { tempo_bpm: { min: '100', max: '130' } });
  assert.deepEqual(rangesIntent(['not', 'an', 'object']), {});
  assert.deepEqual(
    rangesIntent({ a: {}, b: { min: '1' }, c: { min: '2' }, d: { min: '3' } }),
    { b: { min: '1' }, c: { min: '2' } },
    'at most three entries are read; one with no end is dropped'
  );
});

// A fake page for the dialog's own controls.
function fakeSelect(options, value) {
  return {
    options,
    disabled: false,
    _value: value,
    get value() {
      return this._value;
    },
    set value(next) {
      this._value = this.options.includes(next) ? next : '';
    }
  };
}

function fakeElement(tag) {
  return {
    tag,
    attributes: {},
    dataset: {},
    textContent: '',
    className: '',
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    }
  };
}

function songsPanel(t, elements = {}, inputs = []) {
  const prior = globalThis.document;
  globalThis.document = {
    getElementById: id => elements[id] || null,
    querySelector: () => null,
    querySelectorAll: selector => (selector === '[data-range-column]' ? inputs : []),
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
  panel.columns = columns;
  panel.messages = [];
  panel.status = text => panel.messages.push(text);
  return panel;
}

test('a heading sorts by its column and a second press reverses it', t => {
  const sort = fakeSelect(['name', 'last_saved', 'tempo_bpm'], 'last_saved');
  const direction = fakeSelect(['asc', 'desc'], 'desc');
  const panel = songsPanel(t, { projectLibrarySort: sort, projectLibraryDirection: direction });
  let searches = 0;
  panel.search = async () => {
    searches++;
  };
  panel.sortBy('tempo_bpm');
  assert.deepEqual([sort.value, direction.value, searches], ['tempo_bpm', 'asc', 1]);
  panel.sortBy('tempo_bpm');
  assert.deepEqual([sort.value, direction.value, searches], ['tempo_bpm', 'desc', 2]);
  panel.sortBy('last_saved');
  assert.deepEqual(
    [sort.value, direction.value, searches],
    ['last_saved', 'desc', 3],
    'newest first'
  );
  panel.sortBy('name');
  assert.deepEqual([sort.value, direction.value, searches], ['name', 'asc', 4]);
  panel.sortBy('length_seconds');
  assert.equal(searches, 4, 'a column that is not a choice here asks for nothing');
  sort.disabled = true; // the Recently saved view
  panel.sortBy('name');
  assert.equal(searches, 4);
});

test('a remembered sort by a column the Home no longer shows opens on the last save', t => {
  const sort = fakeSelect(['name', 'last_saved'], '');
  const direction = fakeSelect(['asc', 'desc'], 'asc');
  const panel = songsPanel(t, { projectLibrarySort: sort, projectLibraryDirection: direction });
  const query = panel.browserQuery();
  assert.equal(query.sort, 'last_saved');
  assert.equal(query.direction, 'desc');
});

test('typed ranges are kept only when every one can be read and is in order', t => {
  const input = (column, end, value) => ({
    value,
    dataset: { rangeColumn: column, rangeEnd: end },
    focused: 0,
    focus() {
      this.focused++;
    }
  });
  const low = input('tempo_bpm', 'min', '140');
  const high = input('tempo_bpm', 'max', '100');
  const panel = songsPanel(t, {}, [low, high, input('length_seconds', 'min', '')]);
  panel.ranges = { track_count: { min: '2' } };
  assert.equal(panel.readRanges(), false);
  assert.equal(panel.messages.at(-1), 'The lowest Tempo is above the highest.');
  assert.equal(low.focused, 1, 'focus goes to that column’s lowest');
  assert.deepEqual(panel.ranges, { track_count: { min: '2' } }, 'nothing is kept');
  high.value = '150';
  assert.equal(panel.readRanges(), true);
  assert.deepEqual(panel.ranges, { tempo_bpm: { min: '140', max: '150' } });
  assert.deepEqual(panel.browserQuery().ranges, { tempo_bpm: { min: '140', max: '150' } });
});

test('a cell shows its saved value, or a dash that says it is not known', t => {
  const panel = songsPanel(t);
  const row = { facts: { tempo_bpm: 124, tempo_varies: true, length_seconds: 221 } };
  const cell = column => panel.columnCell(row, column);
  assert.equal(cell(tempo).textContent, '124, varies');
  assert.equal(cell(length).textContent, '3:41');
  assert.equal(cell(length).dataset.columnLabel, 'Length');
  const unknown = cell(tracks);
  assert.equal(unknown.textContent, '—');
  assert.equal(unknown.attributes['aria-label'], 'Tracks not known');
  const saved = cell(LAST_SAVED_COLUMN);
  assert.equal(saved.textContent, '—');
  assert.equal(saved.attributes['aria-label'], 'Last saved not known');
  assert.match(
    panel.columnCell({ last_saved_at: new Date().toISOString() }, LAST_SAVED_COLUMN).textContent,
    /^Saved today$/
  );
});
