import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DISMISS_FAILED,
  NOT_NOW,
  dismissOffer,
  isLatestMessage,
  offerView,
  showOffer,
  withdrawOffers
} from './personal-assistant-reply-offer.js';

// Elements with dataset, attributes, children, listeners and [attr] lookup.
function fakeDoc() {
  const doc = {};
  doc.createElement = tag => {
    const node = {
      tagName: tag.toUpperCase(),
      className: '',
      dataset: {},
      attributes: {},
      children: [],
      parent: null,
      listeners: {},
      disabled: false,
      textContent: '',
      innerHTML: undefined,
      get firstElementChild() {
        return node.children[0] || null;
      },
      setAttribute(name, value) {
        node.attributes[name] = String(value);
      },
      append(...kids) {
        for (const kid of kids) {
          kid.remove?.();
          kid.parent = node;
          node.children.push(kid);
        }
      },
      remove() {
        if (!node.parent) return;
        node.parent.children.splice(node.parent.children.indexOf(node), 1);
        node.parent = null;
      },
      addEventListener(type, fn) {
        (node.listeners[type] ||= []).push(fn);
      },
      click() {
        for (const fn of node.listeners.click || []) fn({ type: 'click' });
      },
      all() {
        return node.children.flatMap(child => [child, ...child.all()]);
      },
      querySelectorAll(selector) {
        const attr = selector.slice(1, -1);
        return node.all().filter(child => child.attributes[attr] !== undefined);
      }
    };
    return node;
  };
  return doc;
}

function threadWith(doc, roles) {
  const conversation = doc.createElement('div');
  for (const role of roles) {
    const row = doc.createElement('div');
    row.dataset.messageRole = role;
    row.append(doc.createElement('div'));
    conversation.append(row);
  }
  return conversation;
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const OFFER = {
  message_id: 'msg-2',
  question: 'Want the shopping list?',
  reply: 'Make a shopping list for four from this menu'
};

test('an offer needs its button text; both texts are trimmed', () => {
  assert.equal(offerView(null), null);
  assert.equal(offerView({ reply: '   ' }), null);
  // A drawer command would run a host action; an offer only sends words.
  assert.equal(offerView({ reply: ' /task Buy two ducks' }), null);
  assert.deepEqual(offerView({ message_id: ' m ', question: ' Q? ', reply: ' Go ' }), {
    messageID: 'm',
    question: 'Q?',
    reply: 'Go'
  });
});

test('an offer shows only under the latest message, as plain text', () => {
  const doc = fakeDoc();
  const conversation = threadWith(doc, ['user', 'assistant', 'user']);
  const [, reply, latest] = conversation.children;
  assert.equal(isLatestMessage(conversation, reply), false);
  assert.equal(
    showOffer(conversation, reply, OFFER, { doc }),
    null,
    'the owner already wrote again'
  );
  // A host card after the latest row is not a message.
  const card = doc.createElement('div');
  conversation.append(card);
  assert.equal(isLatestMessage(conversation, latest), true);

  const thread = threadWith(doc, ['user', 'assistant']);
  const box = showOffer(thread, thread.children[1], { ...OFFER, reply: '<b>Make</b> it' }, { doc });
  const [question, actions] = box.children;
  assert.equal(question.textContent, 'Want the shopping list?');
  const [press, later] = actions.children;
  assert.equal(press.textContent, '<b>Make</b> it');
  assert.equal(press.innerHTML, undefined, 'never set as markup');
  assert.match(press.className, /btn-primary/);
  assert.equal(later.textContent, NOT_NOW);
  assert.doesNotMatch(later.className, /btn-primary/);
});

test('pressing sends exactly the button text and the offer leaves', async () => {
  const doc = fakeDoc();
  const conversation = threadWith(doc, ['user', 'assistant']);
  const sent = [];
  let closed = 0;
  const box = showOffer(conversation, conversation.children[1], OFFER, {
    doc,
    send: async value => (sent.push(value), true),
    afterClose: () => closed++
  });
  box.children[1].children[0].click();
  box.children[1].children[0].click(); // a double press sends once
  await tick();
  assert.deepEqual(sent, ['Make a shopping list for four from this menu']);
  assert.equal(box.parent, null);
  assert.equal(closed, 1);
});

test('a press the drawer could not send keeps the offer', async () => {
  const doc = fakeDoc();
  const conversation = threadWith(doc, ['user', 'assistant']);
  const box = showOffer(conversation, conversation.children[1], OFFER, {
    doc,
    send: async () => false
  });
  const press = box.children[1].children[0];
  press.click();
  await tick();
  assert.ok(box.parent, 'still shown');
  assert.equal(press.disabled, false);
});

test('Not now records the dismissal and sends nothing; a failure says so and keeps it', async () => {
  const doc = fakeDoc();
  const conversation = threadWith(doc, ['user', 'assistant']);
  const sent = [];
  const answers = [false, true];
  const dismissed = [];
  const box = showOffer(conversation, conversation.children[1], OFFER, {
    doc,
    send: async value => (sent.push(value), true),
    dismiss: async view => (dismissed.push(view.messageID), answers.shift())
  });
  const [, later] = box.children[1].children;
  later.click();
  await tick();
  assert.ok(box.parent);
  assert.equal(box.children[2].textContent, DISMISS_FAILED);
  later.click();
  await tick();
  assert.equal(box.parent, null);
  assert.deepEqual(dismissed, ['msg-2', 'msg-2']);
  assert.deepEqual(sent, []);
});

test('the owner sending anything else withdraws every offer', () => {
  const doc = fakeDoc();
  const conversation = threadWith(doc, ['user', 'assistant']);
  showOffer(conversation, conversation.children[1], OFFER, { doc });
  assert.equal(conversation.querySelectorAll('[data-reply-offer]').length, 1);
  withdrawOffers(conversation);
  assert.equal(conversation.querySelectorAll('[data-reply-offer]').length, 0);
});

test('Not now posts the reply id to the conversation it belongs to', async () => {
  const calls = [];
  const ok = await dismissOffer('sess 1', 'msg-2', {
    fetchImpl: async (url, init) => (calls.push([url, init]), { ok: true })
  });
  assert.equal(ok, true);
  assert.equal(calls[0][0], '/api/sessions/sess%201/reply-offer/dismiss');
  assert.equal(calls[0][1].method, 'POST');
  assert.deepEqual(JSON.parse(calls[0][1].body), { message_id: 'msg-2' });
  assert.equal(await dismissOffer('s', 'm', { fetchImpl: async () => ({ ok: false }) }), false);
  assert.equal(
    await dismissOffer('s', 'm', {
      fetchImpl: async () => {
        throw new Error('offline');
      }
    }),
    false
  );
  assert.equal(await dismissOffer('', 'm', { fetchImpl: async () => ({ ok: true }) }), false);
});
