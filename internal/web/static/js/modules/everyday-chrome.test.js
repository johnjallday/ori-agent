import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CONNECT, TELLS, chosenWords, offerWords, offers } from './everyday-chrome.js';

const off = { available: true, connected: false };
const on = { available: true, connected: true, reachable: true };

test('Chrome is offered only while Ori says it can be paired and is not', () => {
  assert.equal(offers(off), true);
  assert.equal(offers({ ...off, pairing: true }), true);
  for (const status of [undefined, null, {}, { available: false }, on, { ...on, available: false }])
    assert.equal(offers(status), false);
});

test('neither the steps nor Connect Chrome show before both answers', () => {
  for (const words of [offerWords(undefined, { here: true }), offerWords(off, {})]) {
    assert.equal(words.text, 'Checking Chrome…');
    assert.ok(!words.load && !words.connect && !words.cancel);
  }
  const seen = offerWords(off, { here: true });
  assert.deepEqual([seen.connect, seen.load], [true, false]);
  const unseen = offerWords(off, { here: false });
  assert.deepEqual([unseen.connect, unseen.load], [false, true]);
});

test('the button names the choice before it is pressed', () => {
  assert.equal(CONNECT, 'Connect Chrome and choose “When the browser finishes”');
});

test('a code that ended says why, that nothing was chosen, and the offer stands', () => {
  for (const [status, ended, why] of [
    [{ ...off, failure: 'expired' }, '', /code expired before Chrome used it/],
    [{ ...off, failure: 'interrupted' }, '', /began pairing and didn’t finish/],
    [off, 'Pairing cancelled.', /^Pairing cancelled\./]
  ]) {
    const words = offerWords(status, { here: true, ended, mode: 'manual' });
    assert.match(words.text, why);
    assert.match(words.text, /isn’t connected, and nothing was chosen\.$/);
    assert.equal(words.connect, true);
    // Used and disconnected between two questions: Ori did make the choice.
    const chosen = offerWords(status, { here: true, ended, mode: 'browser' });
    assert.match(chosen.text, /isn’t connected, so “When the browser finishes” waits for it\.$/);
    const unknown = offerWords(status, { here: true, ended });
    assert.match(unknown.text, /Chrome isn’t connected\.$/);
  }
});

test('a waiting code can be withdrawn, whoever asked for it', () => {
  const waiting = { ...off, pairing: true, code_id: 'one' };
  // Connect Chrome shows its own Cancel pairing beside Open it again.
  const opened = offerWords(waiting, { here: true, opened: true });
  assert.deepEqual([opened.connect, !!opened.cancel], [true, false]);
  const other = offerWords(waiting, { here: true, opened: false });
  assert.deepEqual([other.connect, other.cancel], [true, true]);
  assert.match(other.text, /already waiting.*start a new one here/);
  const unseen = offerWords(waiting, { here: false });
  assert.deepEqual([unseen.connect, unseen.load, unseen.cancel], [false, true, true]);
  assert.doesNotMatch(unseen.text, /start a new one/);
  // Downloads went out of reach meanwhile.
  const away = offerWords({ ...waiting, available: false }, { here: true, opened: true });
  assert.ok(away.cancel && !away.connect && !away.load);
});

test('once connected the card names the choice as Ori has it, never as pressed', () => {
  const words = offerWords({ ...on, wants: true }, { here: false, mode: 'browser' });
  assert.equal(words.done, true);
  assert.ok(!words.connect && !words.load && !words.cancel);
  assert.match(words.text, /“When the browser finishes” is chosen.*When to help.*changes it/);
  // Paired by a plain code, or the choice could not be saved.
  const still = chosenWords(on, 'manual');
  assert.match(still, /The choice is still “Only when I ask”/);
  assert.match(still, /choose “When the browser finishes” in When to help/);
  assert.match(chosenWords({ ...on, reachable: false }, 'browser'), /can’t reach Downloads now/);
  const unknown = chosenWords(on, undefined);
  assert.doesNotMatch(unknown, /is chosen|still|undefined/);
});

test('what Chrome tells Ori is said as the extension and its README say it', async () => {
  const read = async path =>
    (
      await readFile(
        new URL(`../../../../../extensions/downloads/${path}`, import.meta.url),
        'utf8'
      )
    )
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ');
  const options = await read('options.html');
  for (const claim of [
    'When a download finishes in Chrome,',
    'asks Ori on this computer whether it wants to know',
    'answers yes does it send where the file was saved',
    'never sends web addresses, page titles or file contents',
    'it never reports private windows'
  ]) {
    assert.ok(options.includes(claim), `the extension no longer says “${claim}”`);
    assert.ok(TELLS.includes(claim), `the card no longer says “${claim}”`);
  }
  assert.equal(TELLS.match(/\./g).length, 1, 'one sentence');
  assert.match(
    await read('README.md'),
    /never sends web addresses, referrers, page titles or file/
  );
});
