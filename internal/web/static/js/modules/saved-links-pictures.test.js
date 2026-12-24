import { test } from 'node:test';
import assert from 'node:assert/strict';

import { planRun, planText, reasonOf, runText } from './saved-links-picture-run.js';
import { hasPicture, nothingFound, pictureIn, picturePath } from './saved-links-pictures.js';

const save = (id, rest = {}) => ({
  id,
  host: `${id}.example.org`,
  readable: true,
  picture: '',
  ...rest
});

test('a picture is asked of Ori by the save’s id, never by an address', () => {
  assert.equal(picturePath(save('a/b')), '/api/saved-links/a%2Fb/picture');
  assert.equal(hasPicture(save('a')), false);
  assert.equal(hasPicture(save('a', { picture: 'v1' })), true);
});

test('a read tells apart a picture, the same one, none, and a page that was not read', () => {
  const read = picture => pictureIn({ ok: true, picture });
  assert.deepEqual(read({ host: 'cdn.example.org', data: 'AAAA' }), {
    data: 'AAAA',
    host: 'cdn.example.org',
    same: false,
    why: ''
  });
  assert.equal(read({ same: true }).same, true);
  assert.equal(read({ problem: 'none' }).why, 'That page names no picture.');
  // A reason this page does not know is still said to be one.
  assert.match(read({ problem: 'new' }).why, /couldn’t reach/);
  const reasons = ['none', 'blocked', 'too_large', 'unusable', 'timeout', 'refused', 'unreachable'];
  assert.equal(new Set(reasons.map(problem => read({ problem }).why)).size, reasons.length);
  assert.equal(pictureIn({ ok: true, problem: 'timeout' }).why, '');
  assert.equal(pictureIn({ ok: false, picture: { data: 'AAAA' } }).data, '');
});

test('with nothing to offer, one line says so for the name and the picture', () => {
  const none = { same: false, why: 'That page names no picture.' };
  const known = { host: 'a.example.org', name: 'A', why: '' };
  assert.equal(
    nothingFound(known, none),
    'a.example.org gives it the name it already has. That page names no picture.'
  );
  assert.match(nothingFound(known, { same: true, why: '' }), /name it already has\. It has this/);
  const unread = { host: 'a.example.org', name: '', why: 'It took too long.' };
  assert.equal(nothingFound(unread, { same: false, why: '' }), 'It took too long.');
});

test('the number said before a run leaves out what will not be read', () => {
  const items = [
    save('a'),
    save('b', { host: 'a.example.org' }),
    save('c', { picture: 'v1' }),
    save('d', { readable: false }),
    save('e')
  ];
  const plan = planRun(items, { inUse: item => item.id === 'e' });
  assert.deepEqual(
    plan.items.map(item => item.id),
    ['a', 'b']
  );
  assert.deepEqual(plan.sites, ['a.example.org']);
  const text = planText(plan);
  assert.match(text, /^Ori will read 2 saves, one at a time, each once\./);
  assert.match(
    text,
    /1 save already has a picture\. .*1 save\. 1 save you have open is left out\./
  );
  assert.match(planText(planRun([save('a')])), /^Ori will read 1 save,/);
});

test('a run with nothing to read says that nothing was requested', () => {
  assert.equal(
    planText(planRun([save('a', { picture: 'v' })])),
    'Every save on screen has a picture already. Nothing was requested.'
  );
  assert.match(planText(planRun([save('a', { readable: false })])), /won’t read.*Nothing was req/);
});

test('a run ends with one line, by reason, and says when it was stopped', () => {
  const line = (rest, ...reasons) =>
    runText({ total: 5, found: 0, stopped: false, reasons: new Map(reasons), ...rest });
  assert.equal(line({ found: 5 }), '5 of 5 saves gave a picture.');
  assert.equal(
    line({ found: 2 }, ['none', 2], ['timeout', 1]),
    '2 of 5 saves gave a picture. 2 named no picture, 1 took too long.'
  );
  assert.equal(
    line({}, ['unreachable', 5]),
    'None of 5 saves gave a picture. 5 couldn’t be reached.'
  );
  assert.equal(
    line({ found: 1, stopped: true }),
    'Stopped after 1 of 5 saves. 1 of 1 save gave a picture.'
  );
  assert.equal(line({ stopped: true }), 'Stopped after 0 of 5 saves. Nothing was found.');
});

test('each way to give no picture is one of the reasons a run counts', () => {
  assert.equal(reasonOf({ ok: true, problem: 'timeout' }), 'timeout');
  assert.equal(reasonOf({ ok: true, problem: 'no_title', picture: { problem: 'none' } }), 'none');
  assert.equal(reasonOf({ ok: true, title: 'A', picture: { problem: 'too_large' } }), 'too_large');
  assert.equal(reasonOf({ ok: true, picture: { same: true } }), 'changed');
  assert.equal(reasonOf({ ok: true, problem: 'something new' }), 'unfinished');
  assert.equal(reasonOf({ ok: false, code: 'not_found' }), 'not_found');
  assert.equal(reasonOf({ ok: false, code: 'unconfirmed' }), 'unfinished');
});
