import test from 'node:test';
import assert from 'node:assert/strict';
import { askAgainIn, createDownloadsHelp, listsByItself, opensOri } from './downloads-help.js';
import { noticeWords } from './downloads-notice.js';

// One browser with a shared localStorage and as many Ori tabs as a test opens.
function browser(answer) {
  const storage = new Map();
  const requests = [];
  function tab({ type = 'navigate', referrer = '', hidden = false } = {}) {
    const on = {};
    const target = {
      addEventListener: (name, fn) => (on[name] ||= []).push(fn)
    };
    const doc = { ...target, hidden, referrer, focused: !hidden, hasFocus: () => doc.focused };
    const win = {
      ...target,
      location: { origin: 'http://localhost:8765' },
      performance: { getEntriesByType: () => [{ type }] },
      localStorage: {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key)
      },
      setTimeout: (fn, ms) => (ms === 0 ? fn() : 0),
      clearTimeout() {},
      async fetch(url, init) {
        const path = url.replace('/api/downloads/help', '') || 'read';
        requests.push(init.body ? `${path} ${init.body}` : path);
        return answer(path, init);
      }
    };
    const help = createDownloadsHelp(win, doc);
    const fire = (name, event) => (on[name] || []).forEach(fn => fn(event));
    return {
      help,
      // The browser tells the other tabs of a change one tab made.
      hear: newValue => fire('storage', { key: 'ori.downloads.away', newValue }),
      start: () => help.start(),
      leave() {
        doc.focused = false;
        fire('blur');
      },
      back() {
        doc.hidden = false;
        doc.focused = true;
        fire('focus');
      }
    };
  }
  return { tab, requests, storage };
}
const says = status => async () => new Response(JSON.stringify(status));
const settle = () => new Promise(resolve => setImmediate(() => setImmediate(resolve)));
const count = (requests, path) => requests.filter(r => r.startsWith(path)).length;

test('the page asks often only while a notice can appear', () => {
  assert.equal(askAgainIn({ available: true, mode: 'arrival' }), 5000);
  assert.equal(askAgainIn({ available: true, mode: 'manual' }), 30000);
  assert.equal(askAgainIn({ available: true, mode: 'return' }, 10000), 5000);
  assert.equal(askAgainIn({ available: false }), 60000);
  assert.equal(askAgainIn(undefined), 60000);
});

test('only arrival mode lets a page list Downloads by itself', () => {
  assert.equal(listsByItself(undefined), undefined);
  assert.equal(listsByItself(null), false);
  assert.equal(listsByItself({ available: true, mode: 'arrival' }), true);
  assert.equal(listsByItself({ available: true, mode: 'return' }), false);
  assert.equal(listsByItself({ available: true, mode: 'manual' }), false);
  assert.equal(listsByItself({ available: false }), true);
  // The choice holds while the folder is away, and waits while Ori starts.
  assert.equal(listsByItself({ available: false, mode: 'manual' }), false);
  assert.equal(listsByItself({ available: false, mode: 'arrival' }), true);
  assert.equal(listsByItself({ available: false, starting: true }), undefined);
  assert.equal(askAgainIn({ available: false, starting: true }), 2000);
});

test('opening Ori is a return; moving around inside it is not', () => {
  const origin = 'http://localhost:8765';
  assert.equal(opensOri({ type: 'navigate', referrer: '', origin }), true);
  assert.equal(opensOri({ type: 'navigate', referrer: 'https://example.com/', origin }), true);
  assert.equal(opensOri({ type: 'navigate', referrer: origin + '/agents', origin }), false);
  assert.equal(opensOri({ type: 'reload', referrer: '', origin }), false);
  assert.equal(opensOri({ type: 'back_forward', referrer: '', origin }), false);
});

test('one return is one check, however many tabs are open', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { tab, requests } = browser(says({ available: true, mode: 'return' }));
  const inOri = { referrer: 'http://localhost:8765/' };
  const a = tab(inOri);
  const b = tab({ ...inOri, hidden: true });
  a.start();
  b.start();
  await settle();
  assert.equal(count(requests, '/return'), 0);
  // Switching tabs blurs one and focuses the other at once.
  a.leave();
  b.back();
  await settle();
  assert.equal(count(requests, '/return'), 0);
  b.leave();
  t.mock.timers.setTime(1_060_000);
  a.back();
  b.back();
  await settle();
  assert.equal(count(requests, '/return'), 1);
});

test('arrival and manual modes never check on a return', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  for (const mode of ['arrival', 'manual']) {
    const { tab, requests } = browser(says({ available: true, mode }));
    const a = tab();
    a.start();
    await settle();
    a.leave();
    t.mock.timers.tick(60000);
    a.back();
    await settle();
    assert.equal(count(requests, '/return'), 0, mode);
  }
});

test('a slow old answer never replaces a newer one, and another computer stops asking', async () => {
  let release;
  const slow = new Promise(resolve => (release = resolve));
  let first = true;
  const { tab } = browser(async path => {
    if (path === 'read' && first) {
      first = false;
      await slow;
      return new Response(
        JSON.stringify({ available: true, mode: 'arrival', notice: { count: 2 } })
      );
    }
    return new Response(JSON.stringify({ available: true, mode: 'manual' }));
  });
  const { help } = tab();
  const reading = help.refresh();
  await help.choose('manual');
  release();
  await reading;
  assert.equal(help.status().mode, 'manual');

  const away = browser(async () => new Response('{}', { status: 403 }));
  const remote = away.tab().help;
  await remote.refresh();
  await remote.refresh();
  assert.equal(away.requests.length, 1);
  assert.equal(remote.lists(), false);
});

test('leaving names the notice that was shown, so a later file is not swept away', async () => {
  const { tab, requests } = browser(says({ available: true, mode: 'arrival' }));
  const { help } = tab();
  await help.leave({ id: 'n', through: 4, count: 2 });
  // From a listing: exactly the files it showed, whatever the count said.
  await help.leave({ id: 'n', through: 4 }, ['a', 'b']);
  assert.deepEqual(requests, [
    '/leave {"notice":"n","through":4}',
    '/leave {"notice":"n","files":["a","b"]}'
  ]);
});

test('a tab asks again before it lists, when another tab may have chosen meanwhile', async () => {
  let mode = 'arrival';
  let down = false;
  const { tab, requests } = browser(async () => {
    if (down) throw new TypeError('offline');
    return new Response(JSON.stringify({ available: true, mode }));
  });
  const a = tab();
  a.start();
  await settle();
  assert.equal(await a.help.mayList(), true);
  assert.equal(count(requests, 'read'), 1); // fresh enough: nothing more to ask
  a.leave();
  mode = 'manual'; // chosen in another tab while this one was not looked at
  a.back();
  // What else woke up with the page shares its one question.
  const answers = await Promise.all([a.help.mayList(), a.help.mayList()]);
  assert.deepEqual(answers, [false, false]);
  assert.equal(count(requests, 'read'), 2);
  // With no answer, the old one is no permission either.
  mode = 'arrival';
  await a.help.refresh();
  assert.equal(await a.help.mayList(), true);
  a.leave();
  down = true;
  a.back();
  assert.equal(await a.help.mayList(), false);
});

test('a tab left behind cannot claim the person went away', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { tab, requests, storage } = browser(says({ available: true, mode: 'return' }));
  const inOri = { referrer: 'http://localhost:8765/' };
  const a = tab(inOri);
  const b = tab({ ...inOri, hidden: true });
  a.start();
  b.start();
  await settle();
  // The new tab is heard first, and only then the one that was left.
  b.back();
  a.leave();
  b.hear(storage.get('ori.downloads.away'));
  t.mock.timers.setTime(1_060_000);
  b.leave();
  a.back();
  await settle();
  assert.equal(count(requests, '/return'), 0);
});

test('one file is named and several are counted', () => {
  const links = [{ workspace_id: 'w' }];
  assert.equal(noticeWords(undefined), null);
  assert.equal(noticeWords({ available: true, links }), null);
  assert.equal(
    noticeWords({ links, notice: { count: 1, name: 'Northstar-Invoice-1042.pdf' } }).title,
    'Northstar-Invoice-1042.pdf'
  );
  const many = noticeWords({ links, notice: { count: 3 } });
  assert.equal(many.title, '3 new downloads');
  assert.equal(many.action, 'Choose a file');
});
