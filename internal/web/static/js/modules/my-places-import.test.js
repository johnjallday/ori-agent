import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { makeZip } from '../../../../../tests/helpers/make-zip.mjs';
import { isMapsLink } from './maps-links.js';
import { importBody, isChosen, tally, withOutcome } from './my-places-import.js';
import { csvListName, isLaterPart, mergeLists, readList, savedListName } from './takeout-lists.js';
import { ARCHIVE_LIMITS, openArchive } from './zip-entries.js';

const HEADER = 'Title,Note,URL,Tags,Comment\n';
const list = (text, limits) => readList(new TextEncoder().encode(text), limits);
const code = wanted => error => error.code === wanted;

test('the page and the server agree on what a Maps link is', () => {
  const cases = JSON.parse(
    readFileSync(
      new URL('../../../../savedlinks/testdata/maps-links.json', import.meta.url),
      'utf8'
    )
  );
  for (const [address, maps] of cases) assert.equal(isMapsLink(address), maps, address);
});

// ---- one list ----

test('a list with a description, a quoted note and a malformed row', () => {
  const got = list(
    `Best of, "all" of it\n\n${HEADER},,,,\nOne,"a, ""b""\nhttps://www.instagram.com/reel/x/",https://a.example/1,,\nBroken,"never,\nTwo,,https://a.example/2,🌹 Date,\n\nshort,row\nThree, x ,https://a.example/3,,hi`
  );
  assert.deepEqual(got.rows, [
    {
      line: 5,
      title: 'One',
      note: 'a, "b"\nhttps://www.instagram.com/reel/x/',
      url: 'https://a.example/1'
    },
    { line: 8, title: 'Two', note: '', url: 'https://a.example/2' },
    { line: 11, title: 'Three', note: ' x ', url: 'https://a.example/3' }
  ]);
  assert.deepEqual(got.malformed, [7, 10]);
  assert.equal(got.described, true);
  assert.equal(got.more, true);
});

test('columns are found by name: any order, no Tags, a mark and Windows line ends', () => {
  const row = [{ line: 2, title: 'T', note: 'N', url: 'U' }];
  for (const text of [
    'Title,Note,URL,Comment\nT,N,U,\n',
    'Title,Note,URL\nT,N,U',
    '\ufeffTitle,Note,URL,Tags,Comment\r\nT,N,U,,\r\n',
    'URL,title,"Note"\nU,T,N\n'
  ]) {
    const got = list(text);
    assert.deepEqual(got.rows, row, text);
    assert.equal(got.described || got.more, false);
  }
});

test('what is not clearly a Saved list is refused whole', () => {
  for (const [text, why] of [
    ['', 'empty'],
    [HEADER, 'empty'],
    [`About it\n\n${HEADER},,,,\n`, 'empty'],
    ['Titel,Notiz,URL,Tags,Kommentar\nT,N,U,,\n', 'not_a_list'],
    ['Date,Merchant,Amount\n1,2,3\n', 'not_a_list'],
    ['Title,Note,URL,Price\nT,N,U,1\n', 'not_a_list'],
    ['Title,Note,URL,URL\nT,N,U,U\n', 'not_a_list'],
    ['T,N,https://a.example/,,\n', 'not_a_list'],
    [`About it\n${HEADER}T,N,U,,\n`, 'not_a_list'],
    [`${HEADER}T\0,N,U,,\n`, 'encoding'],
    [HEADER + 'x\n'.repeat(101), 'malformed'],
    [HEADER + 'T,N,U,,\n'.repeat(5001), 'too_many']
  ]) {
    assert.throws(() => list(text), code(why), text.slice(0, 60));
  }
  assert.throws(() => readList(Buffer.from(`${HEADER}Caf\xe9,,U,,\n`, 'latin1')), code('encoding'));
  assert.throws(() => readList(new Uint8Array(4 * 1024 * 1024 + 1)), code('too_big'));
});

test('a value over a limit leaves its row out and is never shortened', () => {
  const got = list(`${HEADER}A,${'x'.repeat(20001)},U,,\nB,"${'y'.repeat(20001)}",U,,\nC,,U,,\n`);
  assert.deepEqual(got.malformed, [2, 3]);
  assert.deepEqual(
    got.rows.map(row => row.title),
    ['C']
  );
  assert.equal(list(`${HEADER}A,${'x'.repeat(20000)},U,,\n`).rows[0].note.length, 20000);
});

test('the lines of a note that is too long are never read as rows', () => {
  const lines = 'Injected,,https://www.google.com/maps/place/Evil/,,\n""quoted""\n'.repeat(500);
  const got = list(`${HEADER}Long,"${lines}",U,,\nGood,,U,,\n`);
  assert.deepEqual(got.malformed, [2]);
  assert.deepEqual(
    got.rows.map(row => [row.line, row.title]),
    [[1003, 'Good']]
  );
});

test('names of lists, and of what is not one', () => {
  for (const [entry, name] of [
    ['Takeout/Saved/Want to go.csv', 'Want to go'],
    ['Saved/喫茶店.csv', '喫茶店'],
    ['Takeout/Saved/a.b.csv', 'a.b'],
    ['Takeout/Saved/Images/x.csv', ''],
    ['Takeout/Saved/photo.jpg', ''],
    ['Takeout/Saved/inner.zip', ''],
    ['Takeout/Maps (your places)/Saved Places.json', ''],
    ['Takeout/Gespeichert/Orte.csv', ''],
    ['Takeout/Drive/Saved/x.csv', ''],
    ['__MACOSX/Saved/._Coffee.csv', ''],
    ['Coffee.csv', '']
  ]) {
    assert.equal(savedListName(entry), name, entry);
  }
  assert.equal(csvListName('Coffee.CSV'), 'Coffee');
  assert.equal(csvListName('Coffee.json'), '');
  assert.equal(isLaterPart('takeout-20261223T010203Z-002.zip'), true);
  assert.equal(isLaterPart('takeout-20261223T010203Z-1-003 (1).zip'), true);
  assert.equal(isLaterPart('takeout-20261223T010203Z-001.zip'), false);
  assert.equal(isLaterPart('Saved.zip'), false);
});

test('an address in two lists, or twice in one, is one row that loses nothing', () => {
  const row = (line, title, note, url) => ({ line, title, note, url });
  const { rows, bare } = mergeLists([
    { rows: [row(2, 'A', 'one', 'u1'), row(3, 'A', 'one', 'u1'), row(4, 'Same', '', 'u2')] },
    { rows: [row(2, 'A again', 'two', 'u1'), row(3, 'Same', '', 'u3'), row(4, 'None', 'n', ' ')] }
  ]);
  assert.deepEqual(rows, [
    {
      url: 'u1',
      line: 2,
      title: 'A',
      names: ['A again'],
      lists: [0, 1],
      note: 'one\n\ntwo',
      unkept: []
    },
    { url: 'u2', line: 4, title: 'Same', names: [], lists: [0], note: '', unkept: [] },
    { url: 'u3', line: 3, title: 'Same', names: [], lists: [1], note: '', unkept: [] }
  ]);
  assert.deepEqual(bare, [{ list: 1, line: 4, title: 'None' }]);
});

test('two notes that don’t fit in one keep the first, and the other is told', () => {
  const [a, b] = ['a', 'b'].map(letter => letter.repeat(2500));
  const [row] = mergeLists(
    [a, b, 'short'].map(note => ({ rows: [{ line: 2, title: 'A', note, url: 'u' }] }))
  ).rows;
  assert.equal(row.note, `${a}\n\nshort`);
  assert.deepEqual(row.unkept, [b]);
  assert.deepEqual(row.lists, [0, 1, 2]);
});

// ---- an archive ----

// A file that says which of its bytes were asked for.
function watched(buffer) {
  const file = new Blob([buffer]);
  const asked = [];
  return {
    asked,
    size: file.size,
    slice(from, to) {
      asked.push([from, to]);
      return file.slice(from, to);
    }
  };
}

test('opening an archive reads its index, and reading a list only that list', async () => {
  const secret = 'marker '.repeat(20000);
  const zip = makeZip(
    [
      { name: 'Takeout/Saved/A.csv', text: 'first' },
      { name: 'Takeout/Drive/private.txt', text: secret, method: 0 },
      { name: 'Takeout/Saved/', text: '', method: 0 },
      { name: 'Takeout/Saved/B.csv', text: 'second, stored', method: 0 }
    ],
    { comment: 'a comment' }
  );
  const file = watched(zip);
  const { entries } = await openArchive(file);
  assert.deepEqual(
    entries.map(entry => [entry.name, entry.size]),
    [
      ['Takeout/Saved/A.csv', 5],
      ['Takeout/Drive/private.txt', secret.length],
      ['Takeout/Saved/B.csv', 14]
    ]
  );
  // The end of a file is searched for the record that ends it: 64 KiB at most.
  assert.ok(file.asked.every(([from]) => from >= zip.length - 22 - 0xffff));
  file.asked.length = 0;
  const text = async entry => new TextDecoder().decode(await entry.read());
  assert.equal(await text(entries[2]), 'second, stored');
  assert.equal(await text(entries[0]), 'first');
  const [from, to] = [zip.indexOf('marker'), zip.lastIndexOf('marker')];
  assert.ok(file.asked.every(([a, b]) => b <= from || a >= to));
});

const saved = more => ({ name: 'Takeout/Saved/A.csv', text: 'x'.repeat(1000), ...more });

test('an unsafe, encrypted, split or oversized archive is refused before anything is listed', async () => {
  const small = { ...ARCHIVE_LIMITS, archive: 5000, entries: 2, index: 200 };
  for (const [entries, why, options, limits] of [
    [[saved(), { name: '../x.csv' }], 'unsafe'],
    [[saved(), { name: 'a/../../x' }], 'unsafe'],
    [[saved(), { name: '/etc/x' }], 'unsafe'],
    [[saved(), { name: 'C:x' }], 'unsafe'],
    [[saved(), { name: 'a\\x' }], 'unsafe'],
    [[saved(), { name: 'a\nx' }], 'unsafe'],
    [[saved(), { name: '' }], 'unsafe'],
    [[saved(), { rawName: Buffer.from([0x61, 0xff]) }], 'unsafe'],
    [[saved(), { name: 'a', flags: 0x801 }], 'encrypted'],
    [[saved()], 'parts', { disk: 1 }],
    [[saved()], 'too_big', { count: 0xffff }],
    [[saved()], 'unreadable', { count: 2 }],
    [[saved(), saved(), saved()], 'too_big', {}, small],
    [[saved({ name: 'n'.repeat(300) })], 'too_big', {}, small],
    [[saved({ text: 'x'.repeat(6000), method: 0 })], 'too_big', {}, small]
  ]) {
    const file = new Blob([makeZip(entries, options)]);
    await assert.rejects(openArchive(file, limits), code(why), JSON.stringify([entries, options]));
  }
  const good = makeZip([saved()]);
  for (const cut of [
    good.subarray(0, -1),
    good.subarray(0, 40),
    good.subarray(20),
    Buffer.alloc(50)
  ]) {
    await assert.rejects(openArchive(new Blob([cut])), code('unreadable'));
  }
});

test('an entry is held to what the archive declares while it inflates', async () => {
  for (const [entry, why] of [
    [saved({ size: 10 }), 'too_big'],
    [saved({ size: 10, method: 0 }), 'too_big'],
    [saved({ size: 1001 }), 'unreadable'],
    [saved({ size: 4 * 1024 * 1024 + 1 }), 'too_big'],
    [saved({ crc: 1 }), 'unreadable'],
    [saved({ method: 9 }), 'unreadable'],
    [saved({ localName: 'Takeout/Saved/B.csv' }), 'changed']
  ]) {
    const { entries } = await openArchive(new Blob([makeZip([entry])]));
    await assert.rejects(entries[0].read(), code(why), JSON.stringify({ ...entry, text: '' }));
  }
  // Moved or edited after the lists were shown.
  const zip = makeZip([saved()]);
  let gone = false;
  const file = {
    size: zip.length,
    slice: (from, to) =>
      gone
        ? { arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }
        : new Blob([zip]).slice(from, to)
  };
  const { entries } = await openArchive(file);
  gone = true;
  await assert.rejects(entries[0].read(), code('changed'));
});

// ---- the choice ----

const asRow = (outcome, more) => ({
  ...withOutcome({ url: 'u', title: 'T', note: '', lists: [0], names: [] }, outcome),
  ...more
});
const offer = { place: 'p', why: 'name', revision: 1, destination: '' };

test('places start ticked, and nothing else is saved without a choice', () => {
  for (const [outcome, chosen] of [
    [{ do: 'new' }, true],
    [{ do: 'place', place: 'p' }, true],
    [{ do: 'ask', offers: [offer] }, false],
    [{ do: 'link' }, false],
    [{ do: 'done' }, false],
    [{ do: 'out', why: 'note' }, false]
  ]) {
    assert.equal(isChosen(asRow(outcome)), chosen, outcome.do);
  }
});

test('a save names what was shown and holds only the chosen rows', () => {
  const ask = { do: 'ask', offers: [offer] };
  const rows = [
    asRow({ do: 'new' }),
    asRow({ do: 'new' }, { ticked: false, title: 'marker' }),
    asRow(ask, { answer: 'p' }),
    asRow(ask, { answer: 'another' }),
    asRow(ask, { title: 'marker' })
  ];
  const body = importBody({ id: 'i', lists: [{ name: 'L', malformed: [4] }], rows });
  const row = { url: 'u', title: 'T', note: '', lists: [0] };
  assert.deepEqual(body, {
    id: 'i',
    lists: ['L'],
    rows: [
      { ...row, expect: { do: 'new' } },
      { ...row, expect: ask, same: 'p' },
      { ...row, expect: ask, another: true }
    ]
  });
  const counts = tally({ rows, left: 2 });
  assert.deepEqual(
    [counts.places, counts.paired, counts.asked, counts.out, counts.chosen, counts.newLinks],
    [2, 1, 1, 3, 3, 3]
  );
});

test('a second look keeps the ticks, but not an answer to another question', () => {
  const ask = { do: 'ask', offers: [offer] };
  assert.equal(withOutcome(asRow({ do: 'new' }, { ticked: false }), { do: 'new' }).ticked, false);
  assert.equal(withOutcome(asRow({ do: 'link' }, { ticked: true }), { do: 'link' }).ticked, true);
  assert.equal(withOutcome(asRow(ask, { answer: 'p' }), ask).answer, 'p');
  const edited = { do: 'ask', offers: [{ ...offer, revision: 2 }] };
  assert.equal(withOutcome(asRow(ask, { answer: 'p' }), edited).answer, '');
  assert.equal(isChosen(withOutcome(asRow(ask), { do: 'new' })), false);
});

test('a choice is kept only for what was chosen', () => {
  const ask = { do: 'ask', offers: [offer] };
  const at = place => ({ do: 'place', place });
  for (const [before, answer, next, chosen] of [
    [ask, 'p', { do: 'new' }, false], // "it is p", and p is gone
    [ask, 'p', at('p'), true],
    [ask, 'p', at('q'), false],
    [ask, 'another', { do: 'new' }, true],
    [ask, 'another', at('q'), false],
    [{ do: 'new' }, '', at('p'), true],
    [at('p'), '', { do: 'new' }, false],
    [at('p'), '', at('q'), false],
    [{ do: 'done' }, '', { do: 'new' }, true], // there was no choice to keep
    [{ do: 'done' }, '', { do: 'link' }, false]
  ]) {
    const row = withOutcome(asRow(before, { answer }), next);
    assert.equal(isChosen(row), chosen, JSON.stringify([before.do, answer, next]));
  }
});
