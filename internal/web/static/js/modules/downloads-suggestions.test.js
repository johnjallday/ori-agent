import test from 'node:test';
import assert from 'node:assert/strict';
import { keptSuggestions, offerAgain, savedSteps } from './downloads-suggestions.js';

// Enough of a page to draw a suggestion and press its buttons.
function page(answers = {}) {
  const all = el => [el, ...(el.children || []).flatMap(all)];
  const node = (tag, text = '', className = '') => ({
    tag,
    textContent: text,
    className,
    children: [],
    attributes: {},
    append(...more) {
      this.children.push(...more.filter(Boolean));
    },
    replaceChildren(...next) {
      this.children = next.filter(Boolean);
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    focus() {
      room.focused = this;
    }
  });
  const room = { requests: [], focused: null };
  room.node = node;
  room.button = (label, onclick, className) =>
    Object.assign(node('button', label, className), { onclick });
  room.request = async (path, body) => {
    room.requests.push({ path, body });
    const answer = answers[body.action];
    const result = typeof answer === 'function' ? await answer(body) : answer;
    if (result instanceof Error) throw result;
    return result;
  };
  room.text = el =>
    all(el)
      .map(one => one.textContent)
      .join('\n');
  room.press = (el, label) =>
    all(el).find(one => one.tag === 'button' && one.textContent === label);
  return room;
}

const offered = {
  lead: 'Avery',
  to: 'sarah@example.com',
  for: 'PDF files whose names start with “northstar invoice”',
  offer: { id: 'r1', token: 't', to: 'sarah@example.com', words: ['northstar', 'invoice'] }
};
const refused = (status, message) => Object.assign(new Error(message), { status });

test('nothing offered draws nothing', () => {
  const room = page();
  for (const suggestion of [undefined, null, {}, { lead: 'Avery' }])
    assert.equal(offerAgain({ ...room, base: '/d', suggestion }), null);
});

test('the offer names the agent, the address and the files, and what is still asked', () => {
  const room = page();
  const box = offerAgain({ ...room, base: '/d', suggestion: offered });
  const said = room.text(box);
  assert.match(said, /Offer this again\?/);
  assert.match(
    said,
    /Avery will suggest drafting an email to sarah@example\.com for PDF files whose names start with “northstar invoice”/
  );
  assert.match(said, /keeps only this step, the address, the file type and those words/);
  assert.match(said, /You still decide whether to read, attach and send/);
  assert.ok(room.press(box, 'Remember suggestion'));
  assert.ok(room.press(box, 'Just this once'));
  assert.equal(room.requests.length, 0);
});

test('Remember sends back the offer exactly, then offers Forget beside what was saved', async () => {
  const room = page({
    remember: { saved: { id: 's1', to: 'sarah@example.com', for: offered.for } },
    forget: { on: true, saved: [] }
  });
  const box = offerAgain({ ...room, base: '/d', suggestion: offered });
  await room.press(box, 'Remember suggestion').onclick();
  assert.deepEqual(room.requests, [
    { path: '/d/download-suggestions', body: { action: 'remember', offer: offered.offer } }
  ]);
  assert.match(room.text(box), /Suggestion saved/);
  assert.match(room.text(box), /Avery will offer drafting an email to sarah@example\.com/);
  assert.equal(room.focused.textContent, 'Suggestion saved');
  await room.press(box, 'Forget suggestion').onclick();
  assert.deepEqual(room.requests[1].body, { action: 'forget', id: 's1' });
  assert.match(room.text(box), /Suggestion forgotten/);
  assert.equal(room.press(box, 'Forget suggestion'), undefined);
});

test('Just this once keeps nothing and asks nothing of Ori', () => {
  const room = page();
  const box = offerAgain({ ...room, base: '/d', suggestion: offered });
  room.press(box, 'Just this once').onclick();
  assert.match(room.text(box), /Just this once\nNothing was saved\./);
  assert.equal(room.press(box, 'Remember suggestion'), undefined);
  assert.equal(room.requests.length, 0);
});

test('a refused Remember says why and offers nothing more', async () => {
  const room = page({
    remember: refused(409, 'Casey helps with Downloads now, not Avery. Nothing was saved.')
  });
  const box = offerAgain({ ...room, base: '/d', suggestion: offered });
  await room.press(box, 'Remember suggestion').onclick();
  assert.match(
    room.text(box),
    /Not saved\nCasey helps with Downloads now, not Avery\. Nothing was saved\./
  );
  assert.equal(room.press(box, 'Remember suggestion'), undefined);
});

test('an unanswered Remember can be pressed again: it is kept once either way', async () => {
  let calls = 0;
  const room = page({
    remember: () =>
      ++calls === 1 ? new Error('offline') : { saved: { id: 's1', to: 'x', for: 'y' } }
  });
  const box = offerAgain({ ...room, base: '/d', suggestion: offered });
  await room.press(box, 'Remember suggestion').onclick();
  assert.match(
    room.text(box),
    /Maybe saved\nOri didn’t answer, so this suggestion may have been saved/
  );
  // It may be saved now: "Nothing was saved" is no longer offered.
  assert.equal(room.press(box, 'Just this once'), undefined);
  assert.equal(room.focused.textContent, 'Maybe saved');
  const again = room.press(box, 'Remember suggestion');
  assert.equal(again.disabled, false);
  await again.onclick();
  assert.match(room.text(box), /Suggestion saved/);
});

test('a step saved already is said, not asked', () => {
  const room = page();
  const box = offerAgain({
    ...room,
    base: '/d',
    suggestion: {
      ...offered,
      offer: undefined,
      saved: { id: 's1', to: offered.to, for: offered.for }
    }
  });
  assert.match(room.text(box), /Already a saved suggestion/);
  assert.match(room.text(box), /Nothing new was saved/);
  assert.equal(room.press(box, 'Remember suggestion'), undefined);
});

const step = {
  id: 's1',
  to: 'sarah@example.com',
  for: 'PDF files whose names start with “northstar invoice”'
};

function card(room) {
  const host = room.node('div');
  const used = [];
  const said = [];
  const open = { now: true };
  const args = {
    node: room.node,
    button: room.button,
    base: '/d',
    request: room.request,
    name: 'Northstar-Invoice-1043.pdf',
    host,
    current: () => open.now,
    use: to => used.push(to),
    said: text => said.push(text)
  };
  return { host, used, said, open, draw: () => savedSteps(args) };
}

test('a similar file shows each saved step with its address, and nothing else', async () => {
  const room = page({
    match: { on: true, saved: [step, { ...step, id: 's2', to: 'ap@example.com' }] }
  });
  const { host, draw } = card(room);
  await draw();
  assert.deepEqual(room.requests, [
    {
      path: '/d/download-suggestions',
      body: { action: 'match', name: 'Northstar-Invoice-1043.pdf' }
    }
  ]);
  assert.equal(host.children.length, 2);
  assert.equal(
    room.text(host.children[0]),
    '\nDraft an email to sarah@example.com\nSaved for PDF files whose names start with “northstar invoice”'
  );
  assert.match(room.text(host.children[1]), /ap@example\.com/);
});

test('using a step asks Ori first, then drafts with To filled in', async () => {
  const room = page({ match: { saved: [step] }, use: { to: 'sarah@example.com' } });
  const { host, used, draw } = card(room);
  await draw();
  await host.children[0].onclick();
  assert.deepEqual(room.requests[1].body, {
    action: 'use',
    id: 's1',
    name: 'Northstar-Invoice-1043.pdf'
  });
  assert.deepEqual(used, ['sarah@example.com']);
});

test('a step forgotten in another tab says so, does nothing and leaves the card', async () => {
  let matched = 0;
  const room = page({
    match: () => ({ saved: ++matched === 1 ? [step] : [] }),
    use: refused(409, 'This suggestion was forgotten. Nothing was drafted.')
  });
  const { host, used, said, draw } = card(room);
  await draw();
  await host.children[0].onclick();
  await new Promise(go => setTimeout(go));
  assert.deepEqual(used, []);
  assert.deepEqual(said, ['This suggestion was forgotten. Nothing was drafted.']);
  assert.equal(host.children.length, 0);
});

test('a card left meanwhile is not drawn on or drafted from', async () => {
  const room = page({ match: { saved: [step] }, use: { to: 'sarah@example.com' } });
  const c = card(room);
  c.open.now = false;
  await c.draw();
  assert.equal(c.host.children.length, 0);
  c.open.now = true;
  await c.draw();
  c.open.now = false;
  await c.host.children[0].onclick();
  assert.deepEqual(c.used, []);
});

test('When to help lists the assigned agent’s suggestions, says how far the switch reaches', async () => {
  const room = page({ list: { on: true, lead: 'Avery', saved: [step] } });
  const { box, ready } = keptSuggestions({ ...room, base: '/d' });
  await ready;
  const said = room.text(box);
  assert.match(said, /Suggest actions from previous choices/);
  assert.match(
    said,
    /This switch is for this workspace’s Downloads, whichever agent helps here\. Another workspace that links Downloads has its own\./
  );
  assert.doesNotMatch(said, /kept for another agent/);
  assert.match(said, /Draft an email to sarah@example\.com\nFor PDF files whose names start/);
  assert.ok(room.press(box, 'Forget suggestion'));
});

test('off keeps what is saved, listed to forget; on brings it back', async () => {
  let on = true;
  const room = page({
    list: () => ({ on, lead: 'Avery', saved: [step] }),
    switch: body => {
      on = body.on;
      return { on, lead: 'Avery', saved: [step] };
    }
  });
  const { box, ready } = keptSuggestions({ ...room, base: '/d' });
  await ready;
  const all = el => [el, ...(el.children || []).flatMap(all)];
  const checkbox = () => all(box).find(el => el.tag === 'input');
  checkbox().checked = false;
  await checkbox().onchange();
  assert.deepEqual(room.requests.at(-1).body, { action: 'switch', on: false });
  assert.equal(checkbox().checked, false);
  assert.match(room.text(box), /Off: no saved step shows on a file/);
  assert.match(room.text(box), /Saved ones stay here until you forget them/);
  assert.ok(room.press(box, 'Forget suggestion'));
  assert.equal(room.focused, checkbox());
  checkbox().checked = true;
  await checkbox().onchange();
  assert.doesNotMatch(room.text(box), /Off:/);
});

test('Forget removes one for good and says nothing else changed', async () => {
  const room = page({
    list: { on: true, lead: 'Avery', saved: [step] },
    forget: { on: true, lead: 'Avery', saved: [] }
  });
  const { box, ready } = keptSuggestions({ ...room, base: '/d' });
  await ready;
  await room.press(box, 'Forget suggestion').onclick();
  assert.deepEqual(room.requests.at(-1).body, { action: 'forget', id: 's1' });
  assert.match(room.text(box), /Forgotten\. No file, ticket, draft or sent email changed\./);
  assert.match(room.text(box), /Nothing saved for Avery/);
});

test('a Forget refused or unanswered shows what is actually saved', async () => {
  for (const failure of [refused(409, 'Not now.'), new Error('offline')]) {
    let listed = 0;
    const room = page({
      list: () => ({ on: true, lead: 'Avery', saved: ++listed === 1 ? [step] : [] }),
      forget: failure
    });
    const { box, ready } = keptSuggestions({ ...room, base: '/d' });
    await ready;
    await room.press(box, 'Forget suggestion').onclick();
    // Read again: another tab had forgotten it meanwhile.
    assert.equal(room.press(box, 'Forget suggestion'), undefined);
    assert.match(room.text(box), failure.status ? /Not now\./ : /Ori didn’t answer/);
  }
});

test('what is kept for other agents is counted, not shown, and can be forgotten', async () => {
  const room = page({
    list: { on: true, lead: 'Casey', saved: [], others: 2 },
    'forget-others': { on: true, lead: 'Casey', saved: [], others: 0 }
  });
  const { box, ready } = keptSuggestions({ ...room, base: '/d' });
  await ready;
  assert.match(room.text(box), /2 more suggestions are kept for another agent that helped here/);
  assert.match(room.text(box), /Nothing saved for Casey/);
  await room.press(box, 'Forget them').onclick();
  assert.deepEqual(room.requests.at(-1).body, { action: 'forget-others' });
  assert.doesNotMatch(room.text(box), /kept for another agent/);
  assert.match(room.text(box), /Forgotten\. No file, ticket, draft or sent email changed\./);
});

test('with no agent, nothing is listed and the switch stays', async () => {
  const room = page({ list: { on: true, saved: [] } });
  const { box, ready } = keptSuggestions({ ...room, base: '/d' });
  await ready;
  assert.match(room.text(box), /No agent helps with Downloads here/);
  assert.match(room.text(box), /Suggest actions from previous choices/);
});

test('a card whose suggestions cannot be read still works, without them', async () => {
  const room = page({ match: new Error('offline') });
  const { host, draw } = card(room);
  await draw();
  assert.equal(host.children.length, 0);
});
