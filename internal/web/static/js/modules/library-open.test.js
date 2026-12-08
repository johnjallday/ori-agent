import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseSongFile,
  lastSavedLabel,
  libraryOpenedMessage,
  libraryRequestError,
  lowerNoun,
  NEUTRAL_WORDS,
  openInAppChoices,
  openLibrarySong,
  openSongInAppOutcome,
  projectWords,
  RECENT_SONGS_QUERY,
  recentSongs,
  songFactsLabel,
  songLineText,
  unheldFocus
} from './library-open.js';
import * as library from './project-library.js';

// Local calendar times, so the buckets hold in any time zone the tests run in.
const now = new Date(2026, 9, 2, 15, 30);
const ago = (days, hour = 10) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, hour).toISOString();

test('the saved label speaks in calendar days, weeks, months, then a month and year', () => {
  assert.equal(lastSavedLabel(ago(0, 1), now), 'Saved today');
  assert.equal(
    lastSavedLabel(ago(0, 23), now),
    'Saved today',
    'a clock ahead of ours is still today'
  );
  assert.equal(lastSavedLabel(ago(-3), now), 'Saved today', 'a future time is never "in 3 days"');
  assert.equal(lastSavedLabel(ago(1, 23), now), 'Saved yesterday');
  assert.equal(lastSavedLabel(ago(2), now), 'Saved 2 days ago');
  assert.equal(lastSavedLabel(ago(3), now), 'Saved 3 days ago');
  assert.equal(lastSavedLabel(ago(13), now), 'Saved 13 days ago');
  assert.equal(lastSavedLabel(ago(14), now), 'Saved 2 weeks ago');
  assert.equal(lastSavedLabel(ago(44), now), 'Saved 6 weeks ago');
  assert.equal(lastSavedLabel(ago(45), now), 'Saved 1 month ago');
  assert.equal(lastSavedLabel(ago(122), now), 'Saved 4 months ago');
  assert.equal(lastSavedLabel(ago(334), now), 'Saved 11 months ago');
  assert.equal(
    lastSavedLabel(new Date(2025, 9, 31, 12).toISOString(), now),
    'Saved Oct 2025',
    'about eleven months and older names the month'
  );
  assert.equal(lastSavedLabel(new Date(2024, 2, 9, 12).toISOString(), now), 'Saved Mar 2024');
});

test('the saved label is empty for a missing, unreadable or unknown time', () => {
  for (const value of [undefined, null, '', 'not a date', 42, '0001-01-01T00:00:00Z']) {
    assert.equal(lastSavedLabel(value, now), '', String(value));
  }
});

test('both recent-song lists read one page of the library, newest save first', () => {
  assert.equal(RECENT_SONGS_QUERY, 'sort=last_saved&direction=desc&page_size=25');
});

test('recent songs keep openable, dated rows in the order given, six at most', () => {
  const dated = ago(1);
  const rows = [
    { id: 'a', can_open: true, last_saved_at: dated },
    { id: 'b', can_open: false, last_saved_at: dated },
    { id: 'c', can_open: true },
    { id: 'd', can_open: true, last_saved_at: '0001-01-01T00:00:00Z' },
    ...['e', 'f', 'g', 'h', 'i', 'j'].map(id => ({ id, can_open: true, last_saved_at: dated }))
  ];
  assert.deepEqual(
    recentSongs(rows).map(row => row.id),
    ['a', 'e', 'f', 'g', 'h', 'i']
  );
  assert.deepEqual(
    recentSongs(rows, 2).map(row => row.id),
    ['a', 'e']
  );
  assert.deepEqual(recentSongs(null), []);
  assert.deepEqual(recentSongs([null, {}]), []);
});

function fakeFetch(status, body) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (body === undefined) throw new Error('no body');
        return body;
      }
    };
  };
  return { calls, fetchImpl };
}

test('opening a song posts the existing open request and returns its result', async () => {
  const { calls, fetchImpl } = fakeFetch(200, { route: '/workspaces/song-1', created: true });
  const result = await openLibrarySong('home 1', 'entry/1', { requestID: 'open-1', fetchImpl });
  assert.deepEqual(result, { route: '/workspaces/song-1', created: true });
  assert.equal(
    calls[0].url,
    '/api/workspaces/home%201/assistant-program/library/projects/entry%2F1/open'
  );
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(calls[0].body, { request_id: 'open-1' });

  await openLibrarySong('home', 'entry', { requestID: 'open-1', selectedFile: 'B.rpp', fetchImpl });
  assert.deepEqual(calls[1].body, { request_id: 'open-1', selected_file: 'B.rpp' });
});

test('a song with several project files throws needs_choice with the file list', async () => {
  const body = {
    error: 'Choose which project file to open',
    reason: 'needs_choice',
    needs_choice: true,
    project_files: ['A.rpp', 'B.rpp']
  };
  const { fetchImpl } = fakeFetch(409, body);
  await assert.rejects(
    openLibrarySong('home', 'entry', { requestID: 'open-1', fetchImpl }),
    error => {
      assert.equal(error.message, 'Choose which project file to open');
      assert.equal(error.status, 409);
      assert.equal(error.reason, 'needs_choice');
      assert.deepEqual(error.payload, body);
      assert.deepEqual(library.libraryOpenChoices(error), ['A.rpp', 'B.rpp']);
      return true;
    }
  );
});

test('any other failure carries the server message, or a plain one when there is none', async () => {
  const conflict = fakeFetch(409, { error: 'Set up a model first', reason: 'needs_model' });
  await assert.rejects(
    openLibrarySong('home', 'entry', { requestID: 'r', fetchImpl: conflict.fetchImpl }),
    { message: 'Set up a model first', reason: 'needs_model' }
  );
  const empty = fakeFetch(502, undefined);
  await assert.rejects(
    openLibrarySong('home', 'entry', { requestID: 'r', fetchImpl: empty.fetchImpl }),
    { message: 'Library request failed (502)', reason: '' }
  );
});

// The words the Music Project Management 0.5.0 candidate declares.
const MUSIC_WORDS = {
  source: 'package',
  noun: 'Song',
  noun_plural: 'Songs',
  roster_title: 'Songs and assistants',
  facts: [
    { kind: 'track_count', unit: 'tracks', unit_one: 'track' },
    { kind: 'tempo', unit: 'BPM' },
    { kind: 'length' }
  ],
  fields: []
};

test('song facts read as tracks, tempo and length under the package words, leaving out what is unknown', () => {
  const label = facts => songFactsLabel(facts, MUSIC_WORDS);
  assert.equal(
    label({ track_count: 14, tempo_bpm: 92, length_seconds: 221 }),
    '14 tracks · 92 BPM · 3:41'
  );
  assert.equal(label({ track_count: 1 }), '1 track');
  assert.equal(label({ tempo_bpm: 92, tempo_varies: true }), '92 BPM, varies');
  assert.equal(label({ tempo_bpm: 128.5 }), '128.5 BPM');
  assert.equal(label({ length_seconds: 59.6 }), '1:00', 'rounded to the second');
  assert.equal(label({ length_seconds: 3725.5 }), '1:02:06', 'h:mm:ss from an hour on');
  assert.equal(label({ length_seconds: 3600 }), '1:00:00');
  assert.equal(label({ length_seconds: 7 }), '0:07');
  assert.equal(label({ tempo_bpm: 92, length_seconds: 200 }), '92 BPM · 3:20');
  for (const none of [
    undefined,
    null,
    {},
    'facts',
    { track_count: 0, tempo_bpm: 0, length_seconds: 0 },
    { track_count: -2, tempo_bpm: Number.NaN, length_seconds: Infinity },
    { track_count: '14', tempo_bpm: '92' },
    { track_count: 1.5 },
    { length_seconds: 0.2 },
    { tempo_varies: true }
  ]) {
    assert.equal(songFactsLabel(none, MUSIC_WORDS), '', JSON.stringify(none));
    assert.equal(songFactsLabel(none), '', `neutral ${JSON.stringify(none)}`);
  }
});

test('song facts under the neutral words are label-and-value pairs in the host order (PRD #792 FR6)', () => {
  const facts = { track_count: 14, tempo_bpm: 92, length_seconds: 221 };
  assert.equal(songFactsLabel(facts), 'Tracks 14 · Tempo 92 · 3:41');
  assert.equal(songFactsLabel(facts, NEUTRAL_WORDS), 'Tracks 14 · Tempo 92 · 3:41');
  assert.equal(songFactsLabel({ tempo_bpm: 92, tempo_varies: true }), 'Tempo 92, varies');
  assert.equal(songFactsLabel({ track_count: 1 }), 'Tracks 1');
  // Incomplete words fall back to neutral, never a blank.
  assert.equal(songFactsLabel(facts, { noun: 'Song' }), 'Tracks 14 · Tempo 92 · 3:41');
  // A package that declares the words but no facts gets the neutral facts.
  assert.equal(songFactsLabel(facts, { ...MUSIC_WORDS, facts: [] }), 'Tracks 14 · Tempo 92 · 3:41');
  // Declared order wins; a kind left out is not shown; unknown kinds are ignored.
  assert.equal(
    songFactsLabel(facts, {
      ...MUSIC_WORDS,
      facts: [{ kind: 'length' }, { kind: 'tempo', unit: 'bpm' }, { kind: 'key', unit: 'x' }]
    }),
    '3:41 · 92 bpm'
  );
  assert.equal(projectWords(null), NEUTRAL_WORDS);
  assert.equal(projectWords(MUSIC_WORDS).noun, 'Song');
  assert.equal(lowerNoun(MUSIC_WORDS, { plural: true }), 'songs');
  assert.equal(lowerNoun(undefined), 'project');
});

// FR11: the card, roster, tile and status-line words carry no domain word
// under the neutral words. "Tracks" is the host's label for the track_count
// kind (FR6), so the lower-case unit words are what is checked for tracks.
function hasDomainWord(text) {
  return /\b(songs?|bpm)\b/i.test(text) || /\btracks?\b/.test(text);
}

test('neutral facts carry no domain word (PRD #792 FR11)', () => {
  for (const facts of [
    { track_count: 14, tempo_bpm: 92, length_seconds: 221 },
    { track_count: 1, tempo_bpm: 92, tempo_varies: true }
  ]) {
    assert.equal(hasDomainWord(songFactsLabel(facts)), false, songFactsLabel(facts));
  }
  assert.equal(hasDomainWord(songFactsLabel({ track_count: 2 }, MUSIC_WORDS)), true);
});

test('a song line keeps each fact whole and wraps only between facts', () => {
  assert.equal(
    songLineText('Saved 3 days ago', '14 tracks · 92 BPM, varies · 3:41'),
    'Saved 3 days ago · 14\xa0tracks · 92\xa0BPM,\xa0varies · 3:41'
  );
  assert.equal(songLineText('Saved today', ''), 'Saved today', 'no facts: the save time unchanged');
  assert.equal(songLineText('', '1 track'), '1\xa0track');
  assert.equal(songLineText('', ''), '');
});

test('the Home library still exports the open helpers it always had', () => {
  for (const name of [
    'lastSavedLabel',
    'libraryOpenAction',
    'libraryOpenChoices',
    'libraryOpenRoute',
    'libraryOpenedMessage'
  ]) {
    assert.equal(typeof library[name], 'function', name);
  }
});

test('an opened song without its assistant is never called ready', () => {
  assert.match(
    libraryOpenedMessage('Album-1', { staffing: 'added', agent_name: 'REAPER Assistant' }),
    /^Album-1 is ready\. REAPER Assistant was added/
  );
  for (const staffing of [
    'off',
    'consent_stale',
    'assistant_missing',
    'needs_model',
    'reconcile',
    'unsettled',
    'failed',
    'none'
  ]) {
    const message = libraryOpenedMessage('Album-1', { staffing, created: true });
    assert.doesNotMatch(message, /\bready\b/, staffing);
    assert.match(message, /^Album-1 is open/, staffing);
  }
});

// A song with several project files: every open asks which one.
const severalFiles = (files, extra = {}) =>
  libraryRequestError(
    { status: 409 },
    {
      error: 'This project has several project files. Choose the one to open.',
      reason: 'needs_choice',
      needs_choice: true,
      project_files: files.map(file => file.name),
      files,
      ...extra
    }
  );

// A Home that answers an open with its files until one of them is named.
function severalFilesClient(files, second = { suppressed: true }) {
  const posts = [];
  return {
    posts,
    post: async (path, body) => {
      posts.push([path, body]);
      if (!body.selected_file) throw severalFiles(files);
      if (second instanceof Error) throw second;
      return second;
    }
  };
}

test('the files to open come from the Home’s answer, in its order, by their exact names', () => {
  const files = [
    { name: 'Song v3.rpp', saved_at: ago(0) },
    { name: ' Song v2.rpp', saved_at: ago(3) },
    { name: 'Song.rpp', saved_at: '0001-01-01T00:00:00Z' }
  ];
  assert.deepEqual(openInAppChoices(severalFiles(files)), [
    { name: 'Song v3.rpp', savedAt: ago(0) },
    { name: ' Song v2.rpp', savedAt: ago(3) },
    { name: 'Song.rpp', savedAt: '0001-01-01T00:00:00Z' }
  ]);
  // An answer with names only still asks.
  assert.deepEqual(
    openInAppChoices(severalFiles(files, { files: undefined })).map(file => file.name),
    ['Song v3.rpp', ' Song v2.rpp', 'Song.rpp']
  );
  // A name that is not a plain file name, or comes twice, is not offered.
  assert.deepEqual(
    openInAppChoices(
      severalFiles([
        { name: '../Elsewhere.rpp' },
        { name: 'sub\\Other.rpp' },
        { name: '' },
        { name: 7 },
        { name: 'Song.rpp' },
        { name: 'Song.rpp' }
      ])
    ).map(file => file.name),
    ['Song.rpp']
  );
  // Any other refusal offers nothing.
  const refusal = libraryRequestError({ status: 409 }, { error: 'No.', files });
  assert.deepEqual(openInAppChoices(refusal), []);
  assert.deepEqual(openInAppChoices(null), []);
});

test('a song with several project files asks which one, then opens the one picked', async () => {
  const files = [
    { name: 'Song v2.rpp', saved_at: ago(0) },
    { name: 'Song.rpp', saved_at: ago(9) }
  ];
  const args = { entryId: 'song 1', workspaceId: 'ws-1', app: 'REAPER', name: 'Night Drive' };
  const asked = [];
  const client = severalFilesClient(files);
  const outcome = await openSongInAppOutcome(client, {
    ...args,
    choose: async ask => {
      asked.push(ask);
      return 'Song.rpp';
    }
  });
  assert.deepEqual(outcome, {
    opened: true,
    asked: true,
    text: 'Request verified. Desktop launches are disabled in this sandbox.'
  });
  assert.deepEqual(client.posts, [
    ['/projects/song%201/open-in-app', { workspace_id: 'ws-1' }],
    ['/projects/song%201/open-in-app', { workspace_id: 'ws-1', selected_file: 'Song.rpp' }]
  ]);
  assert.deepEqual(asked, [
    {
      files: [
        { name: 'Song v2.rpp', savedAt: ago(0) },
        { name: 'Song.rpp', savedAt: ago(9) }
      ],
      name: 'Night Drive',
      app: 'REAPER'
    }
  ]);

  // Closing the chooser opens nothing and sends nothing more.
  const closed = severalFilesClient(files);
  assert.deepEqual(await openSongInAppOutcome(closed, { ...args, choose: async () => '' }), {
    opened: false,
    asked: true,
    text: 'Nothing was opened.'
  });
  assert.equal(closed.posts.length, 1);

  // A file that went away between the list and the press is the Home's own refusal.
  const gone = severalFilesClient(files, new Error('That project file is no longer there.'));
  assert.deepEqual(await openSongInAppOutcome(gone, { ...args, choose: async () => 'Song.rpp' }), {
    opened: false,
    asked: true,
    text: 'That project file is no longer there.'
  });

  // A song with one project file never asks.
  const one = {
    post: async () => ({})
  };
  const never = async () => assert.fail('a song with one file was asked about');
  assert.deepEqual(await openSongInAppOutcome(one, { ...args, choose: never }), {
    opened: true,
    text: 'Open requested in REAPER.'
  });
});

// The least of a document the chooser needs.
function chooserDocument() {
  const doc = { focused: null };
  const within = element => element.children.flatMap(child => [child, ...within(child)]);
  doc.createElement = tag => {
    const element = {
      tag,
      children: [],
      dataset: {},
      attributes: {},
      listeners: {},
      className: '',
      textContent: '',
      append(...nodes) {
        for (const node of nodes) {
          node.parent = element;
          element.children.push(node);
        }
      },
      remove() {
        element.parent.children = element.parent.children.filter(child => child !== element);
      },
      setAttribute(name, value) {
        element.attributes[name] = String(value);
      },
      addEventListener(type, listener) {
        (element.listeners[type] ||= []).push(listener);
      },
      fire(type) {
        for (const listener of element.listeners[type] || []) listener({ type });
      },
      focus() {
        doc.focused = element;
      },
      querySelector: selector => within(element).find(node => node.tag === selector) || null,
      all: selector => within(element).filter(node => node.tag === selector)
    };
    if (tag === 'dialog') {
      element.showModal = () => {
        element.open = true;
      };
      element.close = () => {
        element.open = false;
        element.fire('close');
      };
    }
    return element;
  };
  doc.body = doc.createElement('body');
  return doc;
}

test('the file chooser lists the files newest first and one press picks', async () => {
  const files = [
    { name: 'Song v2.rpp', savedAt: ago(0) },
    { name: 'Song.rpp', savedAt: ago(9) },
    { name: 'Undated.rpp', savedAt: '0001-01-01T00:00:00Z' }
  ];
  const doc = chooserDocument();
  const picked = chooseSongFile({ files, name: 'Night Drive', app: 'REAPER', doc, now });
  const dialog = doc.body.children[0];
  assert.equal(dialog.tag, 'dialog');
  assert.equal(dialog.open, true);
  const [title, lead] = dialog.children;
  assert.equal(title.textContent, 'Open which file?');
  assert.equal(dialog.attributes['aria-labelledby'], title.id);
  assert.equal(
    lead.textContent,
    'Night Drive has 3 project files. Pick the one to open in REAPER.'
  );
  const buttons = dialog.all('button');
  assert.deepEqual(
    buttons.map(button => [
      button.dataset.openFile || button.textContent,
      button.children.map(child => child.textContent)
    ]),
    [
      ['Song v2.rpp', ['Song v2.rpp', 'Saved today']],
      ['Song.rpp', ['Song.rpp', 'Saved 9 days ago']],
      ['Undated.rpp', ['Undated.rpp']],
      ['Cancel', []]
    ]
  );
  assert.equal(doc.focused, buttons[0], 'the newest saved file has the focus');
  buttons[1].fire('click');
  assert.equal(await picked, 'Song.rpp');
  assert.deepEqual(doc.body.children, [], 'the chooser leaves the page when it closes');

  // Cancel, or Escape (the dialog's own close), picks nothing.
  const cancelled = chooseSongFile({ files, doc, now });
  doc.body.children[0].all('button').at(-1).fire('click');
  assert.equal(await cancelled, '');
  const escaped = chooseSongFile({ files, doc, now });
  assert.match(doc.body.children[0].children[1].textContent, /^This project has 3 project files/);
  doc.body.children[0].close();
  assert.equal(await escaped, '');

  // Nowhere to show it, or nothing to show: nothing is picked.
  assert.equal(await chooseSongFile({ files, doc: null }), '');
  assert.equal(await chooseSongFile({ files: [], doc }), '');
  assert.deepEqual(doc.body.children, []);
});

test('a file the Home holds numbers for shows them under its name, in the Home’s words', async () => {
  const takeB = { tempo_bpm: 96, tempo_varies: true, length_seconds: 75, track_count: 3 };
  const takeA = { tempo_bpm: 120, length_seconds: 30, track_count: 1 };
  const answered = [
    { name: 'Take B.rpp', saved_at: ago(0), facts: takeB },
    { name: 'Take A.rpp', saved_at: ago(2), facts: takeA },
    { name: 'Take 0.rpp', saved_at: ago(9) },
    // Numbers that are not an object of numbers are not carried.
    { name: 'Odd.rpp', saved_at: ago(10), facts: 'fast' },
    { name: 'List.rpp', saved_at: ago(11), facts: [96] },
    // An object that holds none of the three says nothing.
    { name: 'Empty.rpp', saved_at: ago(12), facts: {} }
  ];
  const files = openInAppChoices(severalFiles(answered));
  assert.deepEqual(files, [
    { name: 'Take B.rpp', savedAt: ago(0), facts: takeB },
    { name: 'Take A.rpp', savedAt: ago(2), facts: takeA },
    { name: 'Take 0.rpp', savedAt: ago(9) },
    { name: 'Odd.rpp', savedAt: ago(10) },
    { name: 'List.rpp', savedAt: ago(11) },
    { name: 'Empty.rpp', savedAt: ago(12), facts: {} }
  ]);

  // What each file's button holds: its name, when it was saved, its numbers.
  const shown = async words => {
    const doc = chooserDocument();
    const picked = chooseSongFile({ files, name: 'Alternates', app: 'REAPER', words, doc, now });
    const dialog = doc.body.children[0];
    const rows = dialog
      .all('button')
      .slice(0, -1)
      .map(button => button.children.map(child => [child.className, child.textContent]));
    dialog.close();
    assert.equal(await picked, '');
    return rows;
  };
  const row = (name, saved, facts) => [
    ['library-open-file-name', name],
    ['library-open-file-saved', saved],
    ...(facts ? [['library-open-file-facts', facts]] : [])
  ];
  assert.deepEqual(await shown(MUSIC_WORDS), [
    row('Take B.rpp', 'Saved today', '3 tracks · 96 BPM, varies · 1:15'),
    row('Take A.rpp', 'Saved 2 days ago', '1 track · 120 BPM · 0:30'),
    row('Take 0.rpp', 'Saved 9 days ago'),
    row('Odd.rpp', 'Saved 10 days ago'),
    row('List.rpp', 'Saved 11 days ago'),
    row('Empty.rpp', 'Saved 12 days ago')
  ]);
  // Without the Home's words, the host's own, which name no kind of work.
  assert.deepEqual((await shown(undefined)).slice(0, 2), [
    row('Take B.rpp', 'Saved today', 'Tracks 3 · Tempo 96, varies · 1:15'),
    row('Take A.rpp', 'Saved 2 days ago', 'Tracks 1 · Tempo 120 · 0:30')
  ]);

  // The open hands the Home's words to the chooser with the files.
  const asked = [];
  const outcome = await openSongInAppOutcome(severalFilesClient(answered), {
    entryId: 'song-1',
    workspaceId: 'ws-1',
    app: 'REAPER',
    name: 'Alternates',
    words: MUSIC_WORDS,
    choose: async ask => {
      asked.push(ask);
      return 'Take A.rpp';
    }
  });
  assert.equal(outcome.opened, true);
  assert.deepEqual(asked, [{ files, name: 'Alternates', app: 'REAPER', words: MUSIC_WORDS }]);
});

test('focus is unheld on the page or on a dialog as a whole, never on a control', () => {
  const body = { tagName: 'BODY' };
  const html = { tagName: 'HTML' };
  const doc = element => ({ body, documentElement: html, activeElement: element });
  assert.equal(unheldFocus(doc(body)), true);
  assert.equal(unheldFocus(doc(html)), true);
  assert.equal(unheldFocus(doc(null)), true);
  assert.equal(unheldFocus(doc({ tagName: 'DIALOG' })), true);
  assert.equal(unheldFocus(doc({ tagName: 'INPUT' })), false);
  assert.equal(unheldFocus(doc({ tagName: 'BUTTON' })), false);
});

// assistant-reads-projects FR18: a Home never asked says so and where to fix it,
// instead of a bare "is ready."
test('a song opened in a Base never asked says why no assistant was added', () => {
  const message = libraryOpenedMessage('Album-1', { staffing: 'none', created: true });
  assert.equal(
    message,
    'Album-1 is open. No assistant was added: this Base has not been asked yet. Turn on "Add my assistant to songs I open" on this Base to add one.'
  );
});
