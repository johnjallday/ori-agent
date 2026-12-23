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
