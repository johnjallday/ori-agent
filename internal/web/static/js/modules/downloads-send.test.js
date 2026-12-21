import test from 'node:test';
import assert from 'node:assert/strict';
import { emailSending, fixLink, sendsSinceThen, sentFolder, unfinished } from './downloads-send.js';

// A browser's localStorage, as far as sending uses it.
function storage() {
  const items = new Map();
  return {
    getItem: k => (items.has(k) ? items.get(k) : null),
    setItem: (k, v) => items.set(k, String(v)),
    removeItem: k => items.delete(k),
    items
  };
}

test('only ids, times and the folder of a send under way are kept', () => {
  const store = storage();
  unfinished.add(store, { id: 'a', at: 1, base: '/d' });
  unfinished.add(store, { id: 'b', at: 2, base: '/d' });
  assert.deepEqual(
    unfinished.read(store).map(one => one.id),
    ['a', 'b']
  );
  unfinished.drop(store, 'a');
  unfinished.drop(store, 'b');
  assert.equal(store.items.size, 0);
  store.setItem('ori.downloads.emails', '{not json');
  assert.deepEqual(unfinished.read(store), []);
  assert.deepEqual(unfinished.read(undefined), []);
});

test('a reloaded page learns how each send ended, once', async () => {
  const store = storage();
  unfinished.add(store, { id: 'sent', at: Date.UTC(2026, 11, 20, 14, 31), base: '/d' });
  unfinished.add(store, { id: 'going', at: Date.UTC(2026, 11, 20, 14, 32), base: '/d' });
  unfinished.add(store, { id: 'elsewhere', at: 0, base: '/other' });
  const states = { sent: { state: 'sent', message: 'Sent.' }, going: { state: 'sending' } };
  const request = async (path, { id }) => {
    assert.equal(path, '/d/download-email/outcome');
    return states[id];
  };
  const first = await sendsSinceThen({ base: '/d', request, store });
  assert.equal(first.lines.length, 2);
  assert.match(first.lines[0], /^Your email of .+: Sent\.$/);
  assert.match(first.lines[1], /still being sent/);
  // Nothing is forgotten until it was on screen.
  assert.equal(unfinished.read(store).length, 3);
  first.seen();
  assert.deepEqual(
    unfinished.read(store).map(one => one.id),
    ['going', 'elsewhere']
  );
  // Ori unavailable: asked again next time.
  const offline = await sendsSinceThen({
    base: '/d',
    store,
    request: async () => {
      throw new Error('offline');
    }
  });
  offline.seen();
  assert.deepEqual(offline.lines, []);
  assert.equal(unfinished.read(store).length, 2);
});

test('the place that fixes sending opens in a new tab, and only Ori’s own pages', () => {
  const node = (tag, text) => ({ tag, textContent: text });
  const link = fixLink(node, { fix: 'Enable sending', href: '/settings#google-account' });
  assert.equal(link.textContent, 'Enable sending ↗');
  assert.equal(link.href, '/settings#google-account');
  assert.equal(link.target, '_blank');
  for (const href of [
    'https://evil.example/',
    '//evil.example/x',
    'javascript:alert(1)',
    '',
    undefined
  ])
    assert.equal(fixLink(node, { fix: 'Go', href }), null, String(href));
  assert.equal(fixLink(node, { href: '/vaults' }), null);
  assert.equal(fixLink(node, undefined), null);
});

test('the Sent folder opens on the account that sent', () => {
  assert.equal(
    sentFolder('jamie+bills@example.com'),
    'https://mail.google.com/mail/?authuser=jamie%2Bbills%40example.com#sent'
  );
});

// Enough of the Mailroom to review and send one email.
function mailroom({ answers }) {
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
    focus() {}
  });
  const room = {
    views: [],
    requests: [],
    store: storage(),
    edits: [],
    done: 0,
    clock: 1_000_000,
    waited: 0
  };
  const button = (label, onclick, className) =>
    Object.assign(node('button', label, className), { onclick });
  const view = (title, back) => {
    const screen = {
      title,
      panel: node('section'),
      status: node('p'),
      footer: node('footer'),
      current: () => room.views.at(-1) === screen,
      guard: ask => (screen.ask = ask),
      leave: () => (screen.ask ? screen.ask(back) : back())
    };
    room.views.push(screen);
    return screen;
  };
  const row = {
    label: 'Northstar-Invoice-1042.pdf',
    meta: { path: 'Northstar-Invoice-1042.pdf', chatSelection: 's1' }
  };
  const flow = emailSending({
    base: '/d',
    node,
    button,
    view,
    atDesk: () => {},
    request: async (path, body) => {
      room.requests.push({ path, body });
      const answer = answers[path.split('/').pop()];
      const result = typeof answer === 'function' ? await answer(body) : answer;
      if (result instanceof Error) throw result;
      return result;
    },
    find: async () => ({ row }),
    fileLine: shown => node('div', `${shown.label} · Preview`, 'dm-file'),
    done: () => room.done++,
    store: room.store,
    win: { addEventListener() {}, removeEventListener() {} },
    // A clock that moves only while the page waits.
    now: () => room.clock,
    pause: async ms => {
      room.clock += ms;
      room.waited += ms;
    }
  });
  room.screen = () => room.views.at(-1);
  room.text = () =>
    all(room.screen().panel)
      .concat(all(room.screen().status))
      .map(el => el.textContent)
      .join('\n');
  room.button = label => all(room.screen().footer).find(el => el.textContent === label);
  room.sends = () => room.requests.filter(r => r.path.endsWith('/send'));
  room.review = draft => flow.review(row, draft, extra => room.edits.push(extra));
  return room;
}

const draft = () => ({
  to: 'sarah@example.com',
  subject: 'Invoice 1042',
  message: 'Could you approve it?',
  kept: 'x'
});
const reviewed = {
  review: { id: 'r1', token: 't' },
  from: { name: 'Jamie Lee', address: 'jamie@example.com' },
  to: 'sarah@example.com',
  subject: 'Invoice 1042',
  message: 'Could you approve it?'
};
const refused = (status, code, message, details) =>
  Object.assign(new Error(message), { status, code, details });

test('the review shows the email as it goes out, and Send sends it once', async () => {
  let release;
  const room = mailroom({
    answers: {
      review: reviewed,
      send: () => new Promise(go => (release = go))
    }
  });
  await room.review(draft());
  assert.equal(room.screen().title, 'Review email');
  assert.match(room.text(), /Jamie Lee <jamie@example\.com>/);
  assert.match(room.text(), /No attachment/);
  assert.equal(room.sends().length, 0);
  room.button('Send').onclick();
  // The words take Send's place: there is nothing to press twice.
  assert.deepEqual(
    room.screen().footer.children.map(el => el.textContent),
    ['Sending…']
  );
  // A second press, and every way out, does nothing while it goes.
  room.screen().leave();
  assert.equal(room.edits.length, 0);
  assert.equal(room.sends().length, 1);
  assert.deepEqual(room.sends()[0].body.review, reviewed.review);
  assert.equal(unfinished.read(room.store).length, 1);
  release({ id: 'r1', state: 'sent', message: 'Sent.' });
  await new Promise(go => setTimeout(go));
  assert.equal(room.screen().title, 'Email receipt');
  assert.match(room.text(), /Northstar-Invoice-1042\.pdf is still in Downloads/);
  assert.equal(unfinished.read(room.store).length, 0);
  // A sent draft no longer asks before it is left.
  assert.equal(room.screen().ask, undefined);
  room.button('Done').onclick();
  assert.equal(room.done, 1);
});

test('a change found at Send goes back to the draft, with what changed', async () => {
  const room = mailroom({
    answers: {
      review: reviewed,
      send: refused(
        409,
        'email_changed',
        'Casey helps with Downloads now, not Avery. Nothing was sent.',
        {
          what: 'agent'
        }
      )
    }
  });
  await room.review(draft());
  room.button('Send').onclick();
  await new Promise(go => setTimeout(go));
  assert.deepEqual(room.edits, [
    { note: 'Casey helps with Downloads now, not Avery. Nothing was sent.' }
  ]);
  assert.equal(unfinished.read(room.store).length, 0);
});

test('a field the server refuses is named on the draft, and nothing is reviewed', async () => {
  const room = mailroom({
    answers: {
      review: refused(400, 'email_field', 'Type one email address in To.', { field: 'to' })
    }
  });
  await room.review(draft());
  assert.deepEqual(room.edits, [{ note: 'Type one email address in To.', field: 'to' }]);
});

test('a review that finds sending impossible leaves the reason to the draft', async () => {
  const room = mailroom({
    answers: {
      review: refused(409, 'email_unavailable', 'The vault is locked.', { reason: 'vault_locked' })
    }
  });
  await room.review(draft());
  assert.deepEqual(room.edits, [{}]);
});

test('not sent, and not known, each start a new review to try again', async () => {
  for (const [state, title] of [
    ['not_sent', 'Email not sent'],
    ['unknown', 'Email may have been sent']
  ]) {
    const room = mailroom({
      answers: { review: reviewed, send: { id: 'r1', state, message: 'Why.' } }
    });
    await room.review(draft());
    room.button('Send').onclick();
    await new Promise(go => setTimeout(go));
    assert.equal(room.screen().title, title);
    assert.match(room.text(), /Why\./);
    room.button('Review again').onclick();
    await new Promise(go => setTimeout(go));
    assert.equal(room.screen().title, 'Review email');
    assert.equal(room.requests.filter(r => r.path.endsWith('/review')).length, 2);
    assert.equal(room.sends().length, 1);
  }
});

test('a lost answer is learned from Ori, never by sending again', async () => {
  let asked = 0;
  const room = mailroom({
    answers: {
      review: reviewed,
      send: new Error('Failed to fetch'),
      outcome: () => (++asked < 3 ? { id: 'r1', state: 'sending' } : { id: 'r1', state: 'sent' })
    }
  });
  await room.review(draft());
  room.button('Send').onclick();
  await new Promise(go => setTimeout(go, 10));
  assert.equal(room.sends().length, 1);
  assert.equal(room.screen().title, 'Email receipt');

  const gone = mailroom({
    answers: {
      review: reviewed,
      send: new Error('Failed to fetch'),
      outcome: new Error('Failed to fetch')
    }
  });
  await gone.review(draft());
  gone.button('Send').onclick();
  await new Promise(go => setTimeout(go, 10));
  assert.equal(gone.screen().title, 'Email may have been sent');
  assert.match(gone.text(), /Sent folder/);
  // Kept, so the Inbox can say how it ended.
  assert.equal(unfinished.read(gone.store).length, 1);
});

const suggestion = {
  lead: 'Avery',
  to: 'sarah@example.com',
  for: 'PDF files whose names start with “northstar invoice”',
  offer: { id: 'r1', token: 't' }
};

test('the receipt asks whether to offer the step again only after Send’s own answer', async () => {
  const room = mailroom({
    answers: { review: reviewed, send: { id: 'r1', state: 'sent', message: 'Sent.', suggestion } }
  });
  await room.review(draft());
  room.button('Send').onclick();
  await new Promise(go => setTimeout(go));
  assert.equal(room.screen().title, 'Email receipt');
  assert.match(room.text(), /Offer this again\?/);
  assert.match(room.text(), /Avery will suggest drafting an email to sarah@example\.com/);
  assert.equal(room.requests.filter(r => r.path.endsWith('/download-suggestions')).length, 0);

  // A send learned of later, from what Ori recorded: no offer, whatever it says.
  const later = mailroom({
    answers: {
      review: reviewed,
      send: new Error('Failed to fetch'),
      outcome: { id: 'r1', state: 'sent', suggestion }
    }
  });
  await later.review(draft());
  later.button('Send').onclick();
  await new Promise(go => setTimeout(go, 10));
  assert.equal(later.screen().title, 'Email receipt');
  assert.doesNotMatch(later.text(), /Offer this again|Remember/);

  // Nothing offered: the receipt is as it was.
  const plain = mailroom({ answers: { review: reviewed, send: { id: 'r1', state: 'sent' } } });
  await plain.review(draft());
  plain.button('Send').onclick();
  await new Promise(go => setTimeout(go));
  assert.doesNotMatch(plain.text(), /Offer this again|Remember/);
});

test('no other try is offered while Ori may still be sending', async () => {
  let asked = 0;
  // A send of a file, slow to upload: still going after two and a half minutes.
  const room = mailroom({
    answers: {
      review: { ...reviewed, send_within: 600 },
      send: new Error('Failed to fetch'),
      outcome: () => (++asked <= 100 ? { id: 'r1', state: 'sending' } : { id: 'r1', state: 'sent' })
    }
  });
  await room.review(draft());
  room.button('Send').onclick();
  await new Promise(go => setTimeout(go, 10));
  assert.ok(room.waited >= 150_000, `waited ${room.waited} ms`);
  assert.deepEqual(
    room.views.map(view => view.title),
    ['Review email', 'Email receipt']
  );
  assert.equal(room.sends().length, 1);
  // Each question names when Send was pressed, for a truthful "no record".
  assert.equal(room.requests.find(r => r.path.endsWith('/outcome')).body.since, 1_000_000);
});

test('no record of a send is said only once Ori can no longer be sending it', async () => {
  const unrecorded = {
    id: 'r1',
    state: 'unknown',
    reason: 'unrecorded',
    message: 'Ori has no record of sending this email: your Send may never have reached it.'
  };
  const room = mailroom({
    answers: {
      review: { ...reviewed, send_within: 120 },
      send: new Error('Failed to fetch'),
      outcome: unrecorded
    }
  });
  await room.review(draft());
  room.button('Send').onclick();
  await new Promise(go => setTimeout(go, 10));
  assert.ok(room.waited >= 135_000 - 1500, `waited ${room.waited} ms`);
  assert.equal(room.screen().title, 'Email may have been sent');
  assert.match(room.text(), /no record of sending this email/);
});

test('who would send says Ori’s own reason when it answers', async () => {
  const flow = emailSending({
    base: '/d',
    request: async () => {
      throw refused(503, 'Service Unavailable', 'Sending email is unavailable here.');
    }
  });
  assert.equal((await flow.from()).unavailable.message, 'Sending email is unavailable here.');
  const silent = emailSending({
    base: '/d',
    request: async () => {
      throw new Error('Failed to fetch');
    }
  });
  assert.equal(
    (await silent.from()).unavailable.message,
    'Ori didn’t answer, so it can’t send now.'
  );
});

test('an attached original is named with its preview, sent with the review and on the receipt', async () => {
  const room = mailroom({
    answers: {
      review: { ...reviewed, attachment: { name: 'Northstar-Invoice-1042.pdf', bytes: 248000 } },
      send: { id: 'r1', state: 'sent', message: 'Sent.' }
    }
  });
  await room.review({ ...draft(), attach: true });
  assert.equal(room.requests[0].body.attach, true);
  assert.match(room.text(), /Attached\nNorthstar-Invoice-1042\.pdf · Preview/);
  assert.doesNotMatch(room.text(), /No attachment/);
  room.button('Send').onclick();
  await new Promise(go => setTimeout(go));
  assert.equal(room.sends()[0].body.attach, true);
  assert.match(room.text(), /Attachment\nNorthstar-Invoice-1042\.pdf/);
  // Not attached: neither asked nor sent.
  const plain = mailroom({ answers: { review: reviewed } });
  await plain.review(draft());
  assert.equal('attach' in plain.requests[0].body, false);
});

test('a replayed review shows how the first send ended', async () => {
  const room = mailroom({
    answers: {
      review: reviewed,
      send: refused(409, 'email_used', 'This review was already used.', {
        id: 'r1',
        state: 'sent',
        message: 'Sent.'
      })
    }
  });
  await room.review(draft());
  room.button('Send').onclick();
  await new Promise(go => setTimeout(go));
  assert.equal(room.screen().title, 'Email receipt');
  assert.equal(room.sends().length, 1);
});
