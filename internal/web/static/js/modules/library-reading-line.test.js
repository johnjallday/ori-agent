// Tests for library-reading-line.js and the review's intro: the Songs list's
// one line about the reading, and what an asked read says once it ends.
//   node --test internal/web/static/js/modules/library-reading-line.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askedEndWords, readingLineView } from './library-reading-line.js';
import { reviewIntro } from './library-reading-review.js';

const WORDS = {
  source: 'package',
  noun: 'Song',
  noun_plural: 'Songs',
  roster_title: 'Songs and assistants',
  facts: [],
  fields: []
};

test('the line counts the songs no reading covers and offers Suggest groups', () => {
  assert.deepEqual(readingLineView({ uncovered: 40, waiting: 0 }, { words: WORDS }), {
    visible: true,
    text: '40 songs are in folders no reading covers.',
    ask: true
  });
  assert.equal(
    readingLineView({ uncovered: 1 }, { words: WORDS }).text,
    '1 song is in folders no reading covers.'
  );
  // With nothing to read there is no line.
  assert.deepEqual(readingLineView({ uncovered: 0, waiting: 0 }, { words: WORDS }), {
    visible: false
  });
  assert.deepEqual(readingLineView(null, { words: WORDS }), { visible: false });
  // A read-only Home says so and offers nothing.
  const readOnly = readingLineView({ uncovered: 3 }, { words: WORDS, readOnly: true });
  assert.equal(readOnly.ask, undefined);
  assert.match(readOnly.text, /can’t be changed right now/);
});

test('while the manager reads the line says so, and a waiting review is opened from it', () => {
  assert.deepEqual(readingLineView({ uncovered: 40 }, { words: WORDS, asking: true }), {
    visible: true,
    text: 'Your manager is reading your folders…',
    busy: true
  });
  assert.equal(
    readingLineView({ uncovered: 40, asked: { status: 'started' } }, { words: WORDS }).busy,
    true
  );
  assert.deepEqual(readingLineView({ uncovered: 40, waiting: 1 }, { words: WORDS }), {
    visible: true,
    text: 'A review of how your songs are organised is waiting.',
    open: true
  });
  // What a press ended with is said, with the way to a review when one waits.
  const refused = readingLineView(
    { uncovered: 40 },
    { words: WORDS, message: 'This Home has no manager yet.' }
  );
  assert.deepEqual(refused, { visible: true, text: 'This Home has no manager yet.', open: false });
});

test('a read that ended at a limit or on an error says so; a finished one says nothing extra', () => {
  assert.match(
    askedEndWords({ status: 'finished', reason: 'token_limit' }),
    /stopped at its limit/
  );
  assert.match(askedEndWords({ status: 'skipped', reason: 'model_error' }), /did not answer/);
  assert.equal(askedEndWords({ status: 'finished', reason: '' }), '');
  assert.equal(askedEndWords({ status: 'started' }), '');
  assert.equal(askedEndWords(null), '');
});

test('the review says who it is from and how the asked read ended', () => {
  const ori = { root_id: 'r', folder: 'Song Library', review: { pictures: [] } };
  assert.equal(reviewIntro(ori), 'What Ori found.');
  assert.equal(
    reviewIntro(ori, { asked: { status: 'finished', agent_name: 'Portfolio Manager' } }),
    'Portfolio Manager read your folders and suggested nothing new. Here is what Ori found.'
  );
  assert.match(
    reviewIntro(ori, { several: true, asked: { status: 'finished', reason: 'time_limit' } }),
    /^Your manager’s read stopped at its limit before it suggested anything\. Here is what Ori found in Song Library\.$/
  );
  const suggested = { ...ori, review: { suggested_by: 'Portfolio Manager', pictures: [] } };
  assert.equal(reviewIntro(suggested), 'Suggested by Portfolio Manager.');
  assert.equal(
    reviewIntro(suggested, { asked: { status: 'finished', reason: 'step_limit' } }),
    'Suggested by Portfolio Manager. Its read stopped at its limit; this is what it found.'
  );
});
