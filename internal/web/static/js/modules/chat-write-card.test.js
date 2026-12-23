import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const script = await readFile(new URL('../utils/write-card.js', import.meta.url), 'utf8');
class Element {
  style = {};
  children = [];
  isConnected = true;
  constructor(tag) {
    this.tag = tag;
  }
  set innerHTML(_html) {
    throw new Error('server values must be plain text');
  }
  setAttribute() {}
  append(child) {
    this.children.push(child);
  }
  replaceChildren() {
    this.children = [];
  }
  addEventListener(event, callback) {
    this[event] = callback;
  }
  querySelectorAll(tag) {
    return this.children.flatMap(child => [
      ...(child.tag === tag ? [child] : []),
      ...child.querySelectorAll(tag)
    ]);
  }
}

test('write confirmation shows every argument as text and sends only the scoped decision', async () => {
  const card = {
    id: 'c1',
    session_id: 's1',
    workspace_id: 'w1',
    agent: 'Editor',
    state: 'Waiting',
    calls: [
      {
        connection: 'Notebook',
        tool: '<untrusted tool>',
        arguments: JSON.stringify({ title: '<img onerror=never>', body: 'x'.repeat(5000) }),
        state: 'Waiting'
      }
    ]
  };
  const requests = [];
  const context = {
    window: {},
    document: { createElement: tag => new Element(tag) },
    setTimeout: () => 0,
    clearTimeout: () => {},
    fetch: async (url, opts) => {
      const body = JSON.parse(opts.body);
      requests.push([url, opts.headers['X-Session-ID'], body]);
      return {
        ok: true,
        json: async () =>
          body.choice === 'status'
            ? { write_card: { ...card, state: 'Ran' } }
            : { response: 'Saved.' }
      };
    }
  };
  vm.runInNewContext(script, context);
  const host = new Element('div');
  context.window.OriWriteCard.mount(host, card);
  assert.equal(host.querySelectorAll('pre')[0].textContent, card.calls[0].arguments);
  assert.deepEqual(
    host.querySelectorAll('button').map(b => b.textContent),
    ['Decline', 'Confirm']
  );
  await host.querySelectorAll('button')[1].click();
  assert.deepEqual(requests[0], ['/api/chat/write-card', 's1', { id: 'c1', choice: 'confirm' }]);
  assert.equal(host.querySelectorAll('button').length, 0);
  assert.equal(host.children.at(-1).textContent, 'Saved.');
});

const text = element => [element.textContent, ...element.children.map(text)].join(' ');
const messageCard = (state, message = {}) => ({
  id: 'c1',
  session_id: 's1',
  state,
  calls: [
    {
      state,
      message: {
        asked: 'Dana',
        text: 'On my way',
        max_text: 2000,
        people: [
          { key: 'k1', name: '<b>Dana Kim</b>', app: 'WhatsApp', last_talked: new Date() },
          { key: 'k2', name: 'Dana Okafor', app: 'Signal' }
        ],
        ...message
      }
    }
  ]
});

test('a message card asks which person as text and keeps the pick and the words over a redraw', async () => {
  let saved = messageCard('Waiting');
  const requests = [];
  let poll;
  const context = {
    window: {},
    document: { createElement: tag => new Element(tag) },
    setTimeout: callback => (poll = callback),
    clearTimeout: () => {},
    fetch: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      requests.push(body);
      if (body.choice === 'decline') saved = messageCard('Not sent', { line: 'Not sent.' });
      return { ok: true, json: async () => ({ write_card: saved }) };
    }
  };
  vm.runInNewContext(script, context);
  const host = new Element('div');
  context.window.OriWriteCard.mount(host, saved);
  assert.match(text(host), /Which Dana\?/);
  assert.match(text(host), /<b>Dana Kim<\/b>.*WhatsApp · last talked today/);
  const radios = () => host.querySelectorAll('input');
  const checked = () => radios().map(radio => radio.checked);
  assert.deepEqual(checked(), [false, false]);
  radios()[1].change();
  const box = () => host.querySelectorAll('textarea')[0];
  assert.equal(box().maxLength, 2000);
  box().value = 'Ten minutes late';
  box().input();
  saved = messageCard('Waiting', { line: 'Something changed.' });
  await poll();
  assert.match(text(host), /Something changed\./);
  assert.equal(box().value, 'Ten minutes late');
  assert.deepEqual(checked(), [false, true]);
  const cancel = host.querySelectorAll('button').find(b => b.textContent === 'Cancel');
  await cancel.click();
  assert.deepEqual(requests.at(-1), { id: 'c1', choice: 'decline' });
  assert.match(text(host), /Not sent\./);
  assert.equal(host.querySelectorAll('button').length, 0);
  assert.equal(host.querySelectorAll('textarea').length, 0);
});

// drawer mounts a message card over a scripted Ori. answers maps a choice to
// what the route says, or to a function that does.
function drawer(card, answers, { open } = {}) {
  const seen = { requests: [], opened: 0, tab: null, poll: null, reads: [] };
  const context = {
    TypeError,
    window: {
      PersonalAssistantConversation: {
        renderServerReads: (_host, reads) => reads && seen.reads.push(reads)
      },
      open: () => {
        seen.opened++;
        if (open === 'blocked') return null;
        seen.tab = { opener: {}, location: { replace: to => (seen.tab.at = to) } };
        seen.tab.close = () => (seen.tab.closed = true);
        return seen.tab;
      }
    },
    document: { createElement: tag => new Element(tag) },
    setTimeout: callback => (seen.poll = callback),
    clearTimeout: () => {},
    fetch: async (url, opts) => {
      const body = opts.body ? JSON.parse(opts.body) : {};
      seen.requests.push([url, body]);
      const said = answers[body.choice || url];
      const reply = typeof said === 'function' ? said() : said;
      return { ok: !reply.refused, json: async () => reply };
    }
  };
  vm.runInNewContext(script, context);
  const host = new Element('div');
  context.window.OriWriteCard.mount(host, card);
  seen.labels = () => host.querySelectorAll('button').map(b => b.textContent);
  seen.press = async label => {
    const button = host.querySelectorAll('button').find(b => b.textContent === label);
    await button.click();
    await new Promise(resolve => setImmediate(resolve));
  };
  seen.pick = at => host.querySelectorAll('input')[at].change();
  seen.text = () => text(host);
  seen.links = () => host.querySelectorAll('a').map(a => [a.textContent, a.href]);
  return seen;
}

test('Send opens the tab with the press and sends only the words and the person', async () => {
  const page = 'http://127.0.0.1:1/oauth/authorize?x';
  const asking = messageCard('Waiting', { person: 'k1', asks_beeper: true, asking: true });
  const ui = drawer(messageCard('Waiting', { person: 'k1', asks_beeper: true }), {
    send: { write_card: asking, approval_url: page },
    status: { write_card: messageCard('Sent', { line: 'Sent to Dana Kim on WhatsApp.' }) }
  });
  assert.match(ui.text(), /asks you once whether Ori may send/);
  await ui.press('Send');
  assert.deepEqual(ui.requests, [
    ['/api/chat/write-card', { id: 'c1', choice: 'send', person: 'k1', text: 'On my way' }]
  ]);
  assert.equal(ui.tab.at, page);
  assert.equal(ui.tab.opener, null);
  assert.deepEqual(ui.labels(), ['Cancel']); // no second Send while it waits
  assert.deepEqual(ui.links(), [['Show Beeper’s page', page]]);
  await ui.poll();
  assert.match(ui.text(), /Sent to Dana Kim on WhatsApp\./);
  assert.deepEqual(ui.labels(), []);
});

test('a blocked tab leaves a link, and a Send that needs no page opens none', async () => {
  const waiting = messageCard('Waiting', { person: 'k1', asks_beeper: true });
  const asking = messageCard('Waiting', { person: 'k1', asks_beeper: true, asking: true });
  const send = { write_card: asking, approval_url: 'http://127.0.0.1:1/' };
  const blocked = drawer(waiting, { send }, { open: 'blocked' });
  await blocked.press('Send');
  assert.equal(blocked.links().length, 1);

  // Ori thought it had to ask and did not: the empty tab goes away.
  const closed = {
    write_card: messageCard('Waiting', { line: 'Beeper isn’t open.', fix: 'open' })
  };
  const ui = drawer(waiting, { send: closed, '/api/contacts/open-beeper': { opened: true } });
  await ui.press('Send');
  assert.equal(ui.tab.closed, true);
  assert.deepEqual(ui.labels(), ['Send', 'Open Beeper', 'Cancel']);
  await ui.press('Open Beeper');
  assert.match(ui.text(), /Press Send once Beeper is open/);

  const sends = drawer(messageCard('Waiting', { person: 'k1' }), {
    send: { write_card: messageCard('Sent', { line: 'Sent.' }) }
  });
  await sends.press('Send');
  assert.equal(sends.opened, 0);
});

test('Send needs a person, and a failed request reads the card again', async () => {
  const nobody = drawer(messageCard('Waiting'), {});
  await nobody.press('Send');
  assert.match(nobody.text(), /Pick who it goes to first/);
  assert.equal(nobody.requests.length, 0);

  const waiting = messageCard('Waiting', { person: 'k1' });
  const refused = drawer(waiting, {
    send: { refused: true, message: 'Write a message first. Nothing was sent.' },
    status: { write_card: waiting }
  });
  await refused.press('Send');
  assert.match(refused.text(), /Write a message first/);
  assert.deepEqual(refused.labels(), ['Send', 'Cancel']);

  // The press counted although its answer never came: no button is left.
  const lost = drawer(waiting, {
    send: () => {
      throw new TypeError('Failed to fetch');
    },
    status: { write_card: messageCard('Sent', { line: 'Sent to Dana Kim on WhatsApp.' }) }
  });
  await lost.press('Send');
  assert.match(lost.text(), /Sent to Dana Kim/);
  assert.deepEqual(lost.labels(), []);
});

test('setup receipts share the text-only renderer and never offer an always-allow choice', () => {
  const setup = {
    action: 'install',
    icon_png: 'reviewed',
    name: 'Notebook',
    version: '1',
    source: 'https://example.org/notes',
    workspace: 'Song notes',
    commands: ['node ' + 'x'.repeat(1800)],
    skills: ['<literal>'],
    unsupported: ['hook'],
    warnings: ['missing command']
  };
  const card = {
    id: 'card',
    session_id: 'session',
    agent: 'Ava',
    calls: [{ setup, read_choice: 'not-for-setup' }]
  };
  const context = {
    window: { PluginLifecycle: { icon: row => new Element(row.icon_png) } },
    document: { createElement: tag => new Element(tag) },
    setTimeout: () => 0,
    clearTimeout: () => {}
  };
  vm.runInNewContext(script, context);
  for (const state of ['Waiting', 'Running', 'Failed', 'Ran']) {
    const host = new Element('div');
    context.window.OriWriteCard.mount(host, { ...card, state });
    assert.deepEqual(
      host.querySelectorAll('button').map(b => b.textContent),
      state === 'Waiting' ? ['Decline', 'Install'] : []
    );
    assert.equal(host.querySelectorAll('reviewed').length, 1);
    assert.equal(host.querySelectorAll('pre')[0].textContent, setup.commands[0]);
    const text = host
      .querySelectorAll('p')
      .map(p => p.textContent)
      .join('\n');
    assert.match(text, /not given to the agent.*<literal>/);
    if (state === 'Running') assert.match(text, /Installing and checking/);
  }
});

test("a card pressed in another tab shows who that press goes to, not this page's pick", async () => {
  let card = messageCard('Waiting');
  const ui = drawer(card, { status: () => ({ write_card: card, approval_url: 'http://b/' }) });
  ui.pick(1);
  card = messageCard('Waiting', { person: 'k1', asking: true });
  await ui.poll();
  assert.match(ui.text(), /To\s+<b>Dana Kim<\/b>/);
  assert.doesNotMatch(ui.text(), /Okafor/);
  card = messageCard('Sent', { person: 'k1', line: 'Sent.' });
  await ui.poll();
  assert.doesNotMatch(ui.text(), /Okafor/);
});

test('a message card says that older chats were skipped, and what was read for it', () => {
  const one = messageCard('Waiting', { person: 'k1', partial: true });
  one.calls[0].message.people.length = 1;
  one.server_reads = [{ connection: 'Calendar', tool: 'next', arguments: '{}' }];
  const ui = drawer(one, {});
  assert.match(ui.text(), /Ori did not look through older chats/);
  assert.deepEqual(ui.reads, [one.server_reads]);
});
