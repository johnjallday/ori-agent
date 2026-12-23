import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  afterPress,
  changesLineHTML,
  endedWords,
  nextChange,
  openReview,
  readableNumber,
  reviewHTML
} from './contacts-changes.js';
import { ContactsStation } from './contacts-station.js';

const text = html =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const DANA = {
  key: 'k-dana',
  kind: 'number',
  name: 'Dana Kim',
  number: '+15550199142',
  app: 'WhatsApp',
  account: 'iCloud'
};
const OMAR = {
  key: 'k-omar',
  kind: 'contact',
  name: 'Omar <Reyes>',
  number: '+15550199145',
  app: 'Signal'
};
const answer = (changes, added = [], more = {}) => ({
  state: 'ready',
  count: changes.length,
  undoable: added.length,
  changes,
  added,
  ...more
});

test('the line counts only when Ori could look', () => {
  const line = (state, count = 0, more = {}) => text(changesLineHTML({ state, count, ...more }));
  assert.equal(line('ready', 3), '3 numbers you talk to often have no contact. Review');
  assert.equal(line('ready', 1), '1 number you talk to often has no contact. Review');
  assert.equal(line('ready'), '');
  assert.equal(
    line('ready', 0, { undoable: 1 }),
    'Ori added 1 number to your Mac’s Contacts app. Show'
  );
  assert.equal(line('none'), '');
  assert.equal(changesLineHTML(null), '');
  assert.equal(line('no_helper'), 'Contacts access needs the Ori app.');
  for (const state of ['ask', 'asking', 'denied', 'restricted', 'failed', 'numbers']) {
    assert.doesNotMatch(line(state, 3), /\d/, state);
  }
});

test('each state offers the one way on that it has', () => {
  const actions = (state, view) =>
    [...changesLineHTML({ state, count: 0 }, view).matchAll(/data-cmd-modal-action="([^"]+)"/g)]
      .map(match => match[1])
      .join(' ');
  assert.equal(actions('ask'), 'contacts-allow');
  assert.equal(actions('ask', { allowing: true }), '');
  assert.equal(actions('asking'), 'contacts-look');
  assert.equal(actions('denied'), 'contacts-privacy contacts-look');
  assert.equal(actions('restricted'), '');
  assert.equal(actions('no_helper'), '');
  assert.equal(actions('failed'), 'contacts-look');
  assert.equal(actions('numbers'), 'contacts-look');
  // The panel already says that Beeper is closed.
  assert.equal(changesLineHTML({ state: 'numbers', count: 0 }, { connected: false }), '');
});

test('a change says who, which number, from where and where it is saved', () => {
  const review = openReview(answer([DANA, OMAR]));
  const said = text(reviewHTML(review));
  assert.match(said, /Contact change 1 of 2 Add a number to Dana Kim\?/);
  assert.match(said, /mobile \+1 555 019 9142/);
  assert.match(said, /The number you two talk on in WhatsApp\./);
  assert.match(said, /Saved to: your Mac’s Contacts app \(iCloud\)\./);
  assert.match(said, /Not now Add Ori proposes\. Nothing changes until you press Add\./);
  const omar = reviewHTML(openReview(answer([OMAR])));
  assert.match(omar, /Add Omar &lt;Reyes&gt; as a new contact\?/);
  assert.match(text(omar), /Saved to: your Mac’s Contacts app\./);
});

test('a number keeps every digit', () => {
  assert.equal(readableNumber('+15550199142'), '+1 555 019 9142');
  assert.equal(readableNumber('+442079460018'), '+442079460018');
});

test('one at a time: added, taken back, the next one, not now', () => {
  let review = openReview(answer([DANA, OMAR]));
  review = afterPress(review, 'add', 'k-dana', answer([OMAR], [DANA], { outcome: 'added' }));
  let html = reviewHTML(review);
  assert.match(text(html), /Contact change 1 of 2 Dana Kim .* Added\. Undo Next change/);
  assert.doesNotMatch(html, /contacts-change-add/);
  assert.doesNotMatch(html, /Added by Ori/); // it is the card itself

  const back = { ...DANA, key: 'k-dana-2' };
  review = afterPress(review, 'undo', 'k-dana', answer([back, OMAR], [], { outcome: 'removed' }));
  html = reviewHTML(review);
  assert.match(text(html), /Contact change 1 of 2 Add a number to Dana Kim\? .*Taken back\./);
  assert.match(html, /contacts-change-add" data-cmd-id="k-dana-2"/);

  review = afterPress(review, 'not-now', 'k-dana-2', answer([OMAR], [], { outcome: 'put_away' }));
  assert.match(text(reviewHTML(review)), /Contact change 2 of 2 Add Omar/);
  review = afterPress(review, 'add', 'k-omar', answer([], [OMAR], { outcome: 'added' }));
  assert.doesNotMatch(text(reviewHTML(review)), /Next change/);
  assert.match(text(reviewHTML(nextChange(review))), /Nothing to decide on\. Added by Ori/);
});

test('Added is said only when it was added', () => {
  const press = (outcome, more = {}, changes = [OMAR]) =>
    text(
      reviewHTML(
        afterPress(openReview(answer([DANA, OMAR])), 'add', 'k-dana', {
          ...answer(changes),
          outcome,
          ...more
        })
      )
    );
  for (const outcome of ['changed', 'refused', 'unclear', 'no_access']) {
    assert.doesNotMatch(press(outcome), /Added\.|Undo/, outcome);
    assert.doesNotMatch(press(outcome), /Not now Add |Add a number to/, outcome);
  }
  assert.match(press('unclear'), /could not tell whether it was added\. Look in the Contacts app/);
  assert.match(press('no_access', { state: 'denied' }), /Not added\. Ori may not look/);
  // Offered in another way by now: that is the card, with what happened.
  const other = press('changed', {}, [{ ...DANA, key: 'k-new', kind: 'contact' }, OMAR]);
  assert.match(other, /Add Dana Kim as a new contact\? .*Ori added nothing\. Not now Add/);
  assert.match(endedWords('undo', { outcome: 'changed' }), /removed nothing/);
});

test('what Ori added earlier can be taken back from the list', () => {
  let review = openReview(answer([OMAR], [DANA]));
  assert.match(
    reviewHTML(review),
    /aria-label="Undo Dana Kim, \+1 555 019 9142"|data-cmd-id="k-dana"/
  );
  const back = { ...DANA, key: 'k-dana-2' };
  const undone = answer([back, OMAR], [], { outcome: 'removed' });
  review = afterPress(review, 'undo', 'k-dana', undone, 'Dana Kim');
  // Said over the card: it is not about Omar.
  assert.match(text(reviewHTML(review)), /Dana Kim: Taken back\. Contact change 1 of 2 Add Omar/);

  // Also over a card that was added itself, which keeps its own words and Undo.
  review = openReview(answer([DANA, OMAR]));
  review = afterPress(review, 'add', 'k-dana', answer([OMAR], [DANA], { outcome: 'added' }));
  review = nextChange(review);
  review = afterPress(review, 'add', 'k-omar', answer([], [OMAR, DANA], { outcome: 'added' }));
  review = afterPress(
    review,
    'undo',
    'k-dana',
    answer([back], [OMAR], { outcome: 'removed' }),
    'Dana Kim'
  );
  const said = text(reviewHTML(review));
  assert.match(said, /Dana Kim: Taken back\. Contact change 1 of 2 Omar .* Added\. Undo Next/);
});

test('an answer about one change is never said of another', () => {
  // Add on Dana, Back, and Review again before the answer: the card is Omar.
  const reopened = openReview(answer([OMAR]));
  const added = answer([OMAR], [DANA], { outcome: 'added' });
  const said = text(reviewHTML(afterPress(reopened, 'add', 'k-dana', added, 'Dana Kim')));
  assert.match(said, /Dana Kim: Added\. Contact change 1 of 1 Add Omar <?.* Not now Add /);
  assert.match(said, /Added by Ori Dana Kim/);
  // The card shown is gone by then too.
  const gone = afterPress(reopened, 'add', 'k-dana', answer([], [], { outcome: 'refused' }), 'D');
  assert.match(text(reviewHTML(gone)), /D: Not added\..* Nothing to decide on\./);
});

test('a number that is there without an answer has no Undo', () => {
  const found = afterPress(openReview(answer([DANA])), 'add', 'k-dana', {
    ...answer([]),
    outcome: 'found'
  });
  const html = reviewHTML(found);
  assert.match(text(html), /The number is in your Mac’s Contacts app\./);
  assert.doesNotMatch(html, /contacts-change-(undo|add)/);
});

const HELD = {
  state: 'connected',
  connected: true,
  accounts: [{ key: 'b', name: 'Signal', chosen: true }]
};
const LIST = { revision: 1, read_at: '2026-12-23T09:00:00Z', close: [], others: [], picks: 'own' };

const settle = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};

async function withStation(answers, run) {
  const original = { fetch: globalThis.fetch, document: globalThis.document };
  const calls = [];
  globalThis.document = { activeElement: null };
  globalThis.fetch = async (path, options = {}) => {
    const key = `${options.method || 'GET'} ${path}`;
    calls.push(options.body ? `${key} ${options.body}` : key);
    const found = await answers[key];
    const { status = 200, ...body } = found || { status: 500 };
    return { ok: status < 400, status, json: async () => body };
  };
  const station = new ContactsStation({ isShown: () => true, redraw() {}, panel: () => null });
  try {
    await run(station, calls);
  } finally {
    station.closed();
    clearTimeout(station.timer);
    Object.assign(globalThis, original);
  }
}

const base = () => ({
  'GET /api/contacts/status': { ...HELD, list: { close: 0, quiet: 0, revision: 1 } },
  'GET /api/contacts/people': LIST,
  'POST /api/contacts/people/read': LIST,
  'POST /api/contacts/changes/look': { state: 'ready', count: 2 },
  'GET /api/contacts/changes': { state: 'ready', count: 2 },
  'GET /api/contacts/changes/review': answer([DANA, OMAR])
});

test('the list does not wait for the look, and opening never asks for access', async () => {
  let release;
  const answers = base();
  answers['POST /api/contacts/changes/look'] = new Promise(resolve => (release = resolve));
  await withStation(answers, async (station, calls) => {
    station.opened();
    await settle();
    assert.match(station.panelHTML(), /Nobody to show yet/);
    assert.doesNotMatch(station.panelHTML(), /data-contacts-changes/);
    // A line asked for meanwhile waits for the look.
    answers['GET /api/contacts/changes'] = { state: 'ask', count: 0 };
    void station.askLine('/api/contacts/changes', 'GET');
    await settle();
    assert.ok(!calls.includes('GET /api/contacts/changes'));
    release({ state: 'ready', count: 9 });
    await settle();
    assert.ok(calls.includes('GET /api/contacts/changes'));
    assert.match(station.panelHTML(), /contacts-allow/);
    assert.ok(!calls.some(call => call.includes('/allow')));
    answers['POST /api/contacts/changes/look'] = { state: 'ready', count: 2 };
    answers['POST /api/contacts/changes/allow'] = { state: 'ready', count: 0 };
    await station.act('contacts-allow');
    await settle();
    assert.equal(calls.filter(call => call.includes('/allow')).length, 1);
    assert.match(text(station.panelHTML()), /2 numbers you talk to often have no contact/);
  });
});

test('a press sends a key and nothing else, once', async () => {
  const answers = base();
  answers['POST /api/contacts/changes/k-dana/add'] = answer([OMAR], [DANA], { outcome: 'added' });
  await withStation(answers, async (station, calls) => {
    station.opened();
    await settle();
    await station.act('contacts-review');
    assert.match(station.panelHTML(), /Contact change/);
    const both = [
      station.act('contacts-change-add', 'k-dana'),
      station.act('contacts-change-add', 'k-dana')
    ];
    await Promise.all(both);
    assert.deepEqual(
      calls.filter(call => call.includes('k-dana')),
      ['POST /api/contacts/changes/k-dana/add']
    );
    assert.match(text(station.panelHTML()), /Added\. Undo/);
    await station.act('contacts-review-close');
    assert.match(text(station.panelHTML()), /1 number you talk to often has no contact/);
  });
});

test('after a yes the line does not ask again while Ori looks', async () => {
  const answers = base();
  answers['POST /api/contacts/changes/look'] = { state: 'ask', count: 0 };
  answers['POST /api/contacts/changes/allow'] = { state: 'ready', count: 0 };
  await withStation(answers, async station => {
    station.opened();
    await settle();
    let release;
    answers['POST /api/contacts/changes/look'] = new Promise(resolve => (release = resolve));
    const allowed = station.act('contacts-allow');
    await settle();
    assert.doesNotMatch(station.panelHTML(), /contacts-allow/);
    release({ state: 'ready', count: 2 });
    await allowed;
    assert.match(station.panelHTML(), /contacts-review/);
  });
});

test('one status that cannot be read leaves the line and the open Review', async () => {
  const answers = base();
  await withStation(answers, async station => {
    station.opened();
    await settle();
    await station.act('contacts-review');
    const status = answers['GET /api/contacts/status'];
    answers['GET /api/contacts/status'] = { status: 500 };
    await station.read();
    answers['GET /api/contacts/status'] = status;
    await station.read();
    await settle();
    assert.match(station.panelHTML(), /Contact change/);
    await station.act('contacts-review-close');
    assert.match(text(station.panelHTML()), /2 numbers/);
  });
});

test('an answer without a count is followed by a look', async () => {
  const answers = base();
  answers['POST /api/contacts/changes/k-dana/undo'] = {
    ...answer([], [], { outcome: 'removed' }),
    state: 'none'
  };
  await withStation(answers, async (station, calls) => {
    station.opened();
    await settle();
    await station.act('contacts-review');
    const looks = () => calls.filter(call => call.endsWith('/look')).length;
    const before = looks();
    await station.act('contacts-change-undo', 'k-dana');
    assert.equal(looks(), before + 1);
  });
});

test('a change that is gone says so and shows what is there', async () => {
  const answers = base();
  answers['POST /api/contacts/changes/k-dana/add'] = {
    status: 404,
    message: 'That change is not there any more.'
  };
  await withStation(answers, async station => {
    station.opened();
    await settle();
    await station.act('contacts-review');
    answers['GET /api/contacts/changes/review'] = answer([OMAR]);
    await station.act('contacts-change-add', 'k-dana');
    const said = text(station.panelHTML());
    assert.match(said, /That change is not there any more\. Contact change 1 of 1 Add Omar/);
  });
});
