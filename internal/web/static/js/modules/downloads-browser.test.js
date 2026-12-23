import test from 'node:test';
import assert from 'node:assert/strict';
import { browserRequest, browserWords } from './downloads-browser.js';

test('where Ori sees the extension, Connect Chrome comes first and no steps show', () => {
  const here = { here: true };
  const off = { available: true, connected: false };
  // Nothing flashes before Ori has looked.
  assert.deepEqual(browserWords(off, '', { here: undefined }), browserWords(undefined));

  const seen = browserWords(off, '', here);
  assert.equal(seen.text, 'Chrome isn’t connected.');
  assert.equal(seen.load, undefined);
  assert.deepEqual(seen.actions, ['connect', 'pair']);
  for (const failure of ['expired', 'interrupted'])
    assert.match(
      browserWords({ ...off, failure }, '', here).text,
      /\. Press Connect Chrome to try again\.$/
    );
  assert.deepEqual(browserWords({ available: false, connected: false }, '', here).actions, []);

  const waiting = { ...off, pairing: true, expires_in: 299 };
  const opened = browserWords(waiting, 'c0de', { here: true, opened: true });
  assert.equal(opened.text, 'Chrome isn’t connected yet.');
  assert.equal(opened.code, undefined, 'the code is in the tab, not on the page');
  assert.deepEqual(opened.actions, ['connect']);
  // A pasted code still shows, with the shorter way beside it.
  const pasted = browserWords(waiting, 'c0de', here);
  assert.equal(pasted.code, 'c0de');
  assert.equal(pasted.load, undefined);
  assert.deepEqual(pasted.actions, ['connect', 'cancel']);
  assert.deepEqual(browserWords(waiting, '', here).actions, ['connect', 'cancel']);
  // The extension went away after its tab opened: the code can be pasted.
  assert.equal(browserWords(waiting, 'c0de', { here: false, opened: false }).code, 'c0de');

  const connected = { available: true, connected: true, reachable: true };
  assert.deepEqual(browserWords(connected, '', here).actions, ['disconnect', 'connect']);
  assert.equal(browserWords(connected, '', here).text, 'Chrome is connected.');
  const again = browserWords({ ...connected, pairing: true }, 'c0de', { here: true, opened: true });
  assert.deepEqual(again.actions, ['connect', 'disconnect']);
  assert.match(again.text, /stays connected with its earlier pairing/);
  // Paired since 1.0.0: pairing again by code says the extension may need a reload.
  assert.equal(browserWords({ ...connected, pairing: true }, 'c0de').unseen, true);
  assert.equal(browserWords(connected).unseen, undefined);
  // Downloads was unlinked while a code waits: Chrome cannot use it.
  const unlinked = browserWords({ ...waiting, available: false }, 'c0de', {
    here: true,
    opened: true
  });
  assert.match(unlinked.text, /^Link Downloads to a workspace/);
  assert.deepEqual(unlinked.actions, ['cancel']);
  // A paired folder that is no longer linked: nothing can be paired.
  assert.deepEqual(browserWords({ available: false, connected: true }, '', here).actions, [
    'disconnect',
    'pair'
  ]);
});

test('each state says where Chrome stands and offers only what can be done', () => {
  assert.deepEqual(browserWords(undefined).actions, []);
  assert.deepEqual(browserWords(null).actions, ['retry']);

  const off = browserWords({ available: true, connected: false });
  assert.equal(off.text, 'Chrome isn’t connected.');
  assert.match(off.detail, /small Chrome extension that tells Ori which download it just finished/);
  assert.equal(off.load, 'first', 'how to get the extension comes before the code');
  assert.match(off.then, /paste it into Downloads for Ori’s options/);
  assert.deepEqual(off.actions, ['pair']);

  const unlinked = browserWords({ available: false, connected: false });
  assert.equal(unlinked.load, undefined);
  assert.deepEqual(unlinked.actions, []);
  assert.match(unlinked.text, /Link Downloads/);

  const waiting = { available: true, pairing: true, expires_in: 299 };
  const mine = browserWords(waiting, 'c0de');
  assert.equal(mine.code, 'c0de');
  assert.match(mine.text, /within 5 minutes\. It works once\. Keep it private\./);
  assert.deepEqual(mine.actions, ['cancel']);
  assert.match(browserWords({ ...waiting, expires_in: 40 }, 'c0de').text, /within a minute/);
  const elsewhere = browserWords(waiting);
  assert.equal(elsewhere.code, undefined, 'a code shown in another window');
  assert.deepEqual(elsewhere.actions, ['pair', 'cancel']);
  // A person may find only now that there is nothing to paste it into.
  assert.deepEqual([mine.load, elsewhere.load], ['after', 'after']);

  for (const [failure, words] of [
    ['expired', /expired before Chrome used it/],
    ['interrupted', /began pairing and didn’t finish/]
  ]) {
    const failed = browserWords({ available: true, connected: false, failure });
    assert.match(failed.text, words);
    assert.deepEqual(failed.actions, ['pair']);
    assert.equal(failed.load, 'first');
  }

  const connected = browserWords({ available: true, connected: true, reachable: true });
  assert.equal(connected.text, 'Chrome is connected.');
  assert.match(connected.last, /hasn’t reported a download since Ori started/);
  assert.deepEqual(connected.actions, ['disconnect', 'pair']);
  const reported = browserWords({
    available: true,
    connected: true,
    reachable: true,
    failure: 'expired',
    last: { name: 'Invoice 1042.pdf', at: '2026-12-21T10:00:00Z' }
  });
  assert.equal(reported.last, 'Last download Chrome reported: Invoice 1042.pdf');
  assert.match(reported.detail, /stays connected with its earlier pairing/);
  // Reports are turned away unless the browser is the choice.
  assert.match(reported.detail, /turns Chrome’s reports away unless “When the browser finishes”/);
  const listened = browserWords({ available: true, connected: true, reachable: true, wants: true });
  assert.match(listened.detail, /offers help with each download Chrome finishes/);
  assert.match(listened.detail, /doesn’t read, move or send a file unless you ask/);
  assert.doesNotMatch(listened.detail, /turns Chrome’s reports away/);

  // A pairing Ori cannot use is never shown as working, and can be ended.
  for (const status of [
    { available: true, connected: true },
    { available: false, connected: true }
  ]) {
    const stuck = browserWords(status);
    assert.match(stuck.text, /Downloads folder Ori can’t reach now/);
    assert.doesNotMatch(stuck.text, /Chrome is connected/);
    assert.equal(stuck.last, undefined);
    assert.deepEqual(stuck.actions, ['disconnect', 'pair']);
  }

  // A code waiting beside a working pairing keeps Disconnect within reach.
  const replacing = { available: true, connected: true, reachable: true, pairing: true };
  const own = browserWords({ ...replacing, expires_in: 120 }, 'c0de');
  assert.match(own.text, /stays connected with its earlier pairing until it uses this code/);
  assert.deepEqual(own.actions, ['cancel', 'disconnect']);
  assert.deepEqual(browserWords(replacing).actions, ['pair', 'cancel', 'disconnect']);
  for (const words of [connected, own, browserWords(replacing)])
    assert.equal(words.load, undefined, 'a connected Chrome has the extension');
});

test('reads are not cached, actions post nothing but an empty body', async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push([url, init]);
    return {
      ok: url.endsWith('/pair'),
      status: 409,
      json: async () => ({ message: 'Link first.' })
    };
  };
  await assert.rejects(browserRequest('', fetcher), { status: 409 });
  assert.deepEqual(calls[0], ['/api/downloads/browser', { cache: 'no-store' }]);
  await browserRequest('/pair', fetcher);
  assert.equal(calls[1][0], '/api/downloads/browser/pair');
  assert.equal(calls[1][1].method, 'POST');
  assert.equal(calls[1][1].body, '{}');
  await assert.rejects(browserRequest('/disconnect', fetcher), { message: 'Link first.' });
  // Quick setup's card alone says what connecting with its code also chooses.
  await browserRequest('/pair', fetcher, { choose_browser: true });
  assert.equal(calls[3][1].body, '{"choose_browser":true}');
});
