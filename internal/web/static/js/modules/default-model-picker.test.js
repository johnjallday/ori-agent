import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  chooseModel,
  chooseProvider,
  createDefaultModelPicker,
  formatModelOptionText,
  normalizeModelOptions
} from './default-model-picker.js';

class FakeElement {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.id = '';
    this.textContent = '';
    this.listeners = {};
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  replaceChildren(...children) {
    this.children = children;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }
  dispatch(type) {
    (this.listeners[type] || []).forEach(handler => handler({ target: this }));
  }
}

const fakeDocument = { createElement: tag => new FakeElement(tag) };

function find(node, id) {
  if (node.id === id) return node;
  for (const child of node.children) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function optionTexts(select) {
  return select.children.map(option => option.textContent);
}

// fakeFetch answers by URL; a function value is called so a test can hold an
// answer back. Unknown URLs fail like a 404.
function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(url);
    let body = routes[url];
    if (typeof body === 'function') body = await body();
    if (body === undefined) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => body };
  };
  return { fetchImpl, calls };
}

const PROVIDERS = {
  providers: [
    { name: 'openai', display_name: 'OpenAI', available: true },
    { name: 'codex', display_name: 'Codex', available: true },
    { name: 'claude', display_name: 'Claude', available: false }
  ]
};
const MODELS = provider => `/api/settings/available-models?provider=${provider}`;

function mount({ routes, initial = null } = {}) {
  const host = new FakeElement('div');
  const changes = [];
  const { fetchImpl, calls } = fakeFetch(routes);
  const picker = createDefaultModelPicker({
    host,
    idPrefix: 'cr-model',
    fetchImpl,
    initial,
    documentImpl: fakeDocument,
    onChange: selection => changes.push(selection)
  });
  return { host, picker, changes, calls };
}

test('normalizeModelOptions prefers model_options and falls back to plain names', () => {
  assert.deepEqual(normalizeModelOptions([{ id: 'a', label: 'A', recommended: 1 }, { id: '' }]), [
    { id: 'a', label: 'A', description: '', recommended: true }
  ]);
  assert.deepEqual(
    normalizeModelOptions([], ['gpt-4o-mini', 'gpt-4o']).map(o => [o.id, o.recommended]),
    [
      ['gpt-4o-mini', true],
      ['gpt-4o', false]
    ]
  );
  assert.equal(
    formatModelOptionText({ label: 'Fast', recommended: true, description: 'cheap' }),
    'Fast (Recommended) — cheap'
  );
});

test('chooseProvider keeps the provider in place, else a local runtime, else the first', () => {
  const available = [{ name: 'openai' }, { name: 'ollama' }, { name: 'codex' }];
  assert.equal(chooseProvider(available, 'codex'), 'codex');
  assert.equal(chooseProvider(available, 'claude'), 'ollama');
  assert.equal(chooseProvider([{ name: 'openai' }, { name: 'codex' }]), 'openai');
  assert.equal(chooseProvider([]), '');
});

test('chooseModel keeps the model in place, else the recommended one, else the first', () => {
  const options = [{ id: 'a' }, { id: 'b', recommended: true }];
  assert.equal(chooseModel(options, 'a'), 'a');
  assert.equal(chooseModel(options, 'missing'), 'b');
  assert.equal(chooseModel([{ id: 'only' }]), 'only');
  assert.equal(chooseModel([]), '');
});

test('the picker preselects the recommended model and reports it', async () => {
  const { host, picker, changes } = mount({
    routes: {
      '/api/providers': PROVIDERS,
      [MODELS('openai')]: {
        available: true,
        model_options: [
          { id: 'gpt-big', label: 'Big' },
          { id: 'gpt-small', label: 'Small', recommended: true }
        ]
      }
    }
  });
  assert.equal(picker.selection(), null, 'nothing is selected while loading');
  await picker.ready;
  assert.deepEqual(picker.selection(), {
    provider: 'openai',
    model: 'gpt-small',
    reasoning_effort: ''
  });
  const providerSelect = find(host, 'cr-model-provider');
  assert.deepEqual(
    optionTexts(providerSelect),
    ['OpenAI', 'Codex'],
    'unavailable providers hidden'
  );
  const modelSelect = find(host, 'cr-model');
  assert.equal(modelSelect.value, 'gpt-small');
  assert.deepEqual(optionTexts(modelSelect), ['Big', 'Small (Recommended)']);
  assert.equal(find(host, 'cr-model-reasoning').disabled, true);
  assert.deepEqual(changes.at(-1), picker.selection());
  assert.ok(
    changes.some(selection => selection === null),
    'loading is reported as null'
  );
});

test('a local runtime wins the first pick', async () => {
  const { picker } = mount({
    routes: {
      '/api/providers': {
        providers: [
          { name: 'openai', display_name: 'OpenAI', available: true },
          { name: 'lmstudio', display_name: 'LM Studio', available: true }
        ]
      },
      [MODELS('lmstudio')]: { available: true, models: ['qwen'] }
    }
  });
  await picker.ready;
  assert.equal(picker.selection().provider, 'lmstudio');
  assert.equal(picker.selection().model, 'qwen');
});

test('the reasoning level shows and counts for Codex only', async () => {
  let release;
  const held = new Promise(resolve => (release = resolve));
  const { host, picker } = mount({
    routes: {
      '/api/providers': PROVIDERS,
      [MODELS('openai')]: { available: true, models: ['gpt-small'] },
      [MODELS('codex')]: () =>
        held.then(() => ({ available: true, model_options: [{ id: 'gpt-codex', label: 'Codex' }] }))
    }
  });
  await picker.ready;
  const reasoning = find(host, 'cr-model-reasoning');
  const reasoningField = host.children[0].children[3];
  assert.equal(reasoningField.hidden, true);

  const providerSelect = find(host, 'cr-model-provider');
  providerSelect.value = 'codex';
  providerSelect.dispatch('change');
  assert.equal(picker.selection(), null, 'switching providers reloads models');
  assert.equal(optionTexts(find(host, 'cr-model'))[0], 'Loading models…');
  release();
  await held;
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(reasoningField.hidden, false);
  assert.deepEqual(picker.selection(), {
    provider: 'codex',
    model: 'gpt-codex',
    reasoning_effort: 'medium'
  });
  reasoning.value = 'high';
  reasoning.dispatch('change');
  assert.equal(picker.selection().reasoning_effort, 'high');
});

test('the Default model in place wins over the recommendation', async () => {
  const { picker } = mount({
    initial: { provider: 'codex', model: 'gpt-old', reasoning_effort: 'xhigh' },
    routes: {
      '/api/providers': PROVIDERS,
      [MODELS('codex')]: {
        available: true,
        model_options: [{ id: 'gpt-new', label: 'New', recommended: true }]
      }
    }
  });
  await picker.ready;
  // gpt-old is no longer listed, but it stays the choice rather than silently
  // switching to the recommendation.
  assert.deepEqual(picker.selection(), {
    provider: 'codex',
    model: 'gpt-old',
    reasoning_effort: 'xhigh'
  });
});

test('no available provider leaves nothing selected', async () => {
  const { host, picker } = mount({
    routes: { '/api/providers': { providers: [{ name: 'openai', available: false }] } }
  });
  await picker.ready;
  assert.equal(picker.selection(), null);
  assert.equal(find(host, 'cr-model-provider').disabled, true);
});

test('a failed provider load says so and selects nothing', async () => {
  const { host, picker } = mount({ routes: {} });
  await picker.ready;
  assert.equal(picker.selection(), null);
  assert.match(find(host, 'cr-model-status').textContent, /could not load the AI providers/);
});

test('status tells no AI apart from loading and from a failed load', async () => {
  const stopped = { name: 'ollama', display_name: 'Ollama', available: true, ready: false };
  const down = mount({
    routes: {
      '/api/providers': { providers: [stopped] },
      '/api/settings/system-model': { configured: true, provider: 'ollama', model: 'llama3.2' }
    }
  });
  assert.equal(down.picker.status().state, 'loading');
  await down.picker.ready;
  // A local server that is not running is not a connected AI.
  assert.deepEqual(down.picker.status(), {
    state: 'none',
    modelLabel: '',
    defaultModel: { provider: 'ollama', model: 'llama3.2' }
  });

  // With another AI connected, the Default model stays the one preselected: a
  // hire must not move it to a company that bills, only because it is stopped.
  const beside = mount({
    routes: {
      '/api/providers': {
        providers: [
          { name: 'lmstudio', display_name: 'LM Studio', available: true, ready: false },
          { name: 'openai', display_name: 'OpenAI', available: true },
          stopped
        ]
      },
      '/api/settings/system-model': { configured: true, provider: 'ollama', model: 'llama3.2' },
      [MODELS('ollama')]: { available: true, models: ['llama2'] }
    }
  });
  await beside.picker.ready;
  assert.equal(beside.picker.selection().provider, 'ollama');
  assert.equal(beside.picker.selection().model, 'llama3.2');
  assert.equal(beside.picker.status().notRunning, 'Ollama');

  const failed = mount({ routes: {} });
  await failed.picker.ready;
  assert.equal(failed.picker.status().state, 'failed');

  const noAnswer = mount({ routes: { '/api/providers': PROVIDERS } });
  await noAnswer.picker.ready;
  assert.equal(noAnswer.picker.status().state, 'failed', 'the models did not load');

  const empty = mount({
    routes: { '/api/providers': PROVIDERS, [MODELS('openai')]: { available: true, models: [] } }
  });
  await empty.picker.ready;
  assert.equal(empty.picker.status().state, 'no-models');

  const ready = mount({
    routes: {
      '/api/providers': PROVIDERS,
      [MODELS('openai')]: { available: true, model_options: [{ id: 'gpt-small', label: 'Small' }] }
    }
  });
  await ready.picker.ready;
  assert.deepEqual(ready.picker.status(), {
    state: 'ready',
    modelLabel: 'Small',
    defaultModel: null
  });
});

// A fetch whose /api/providers answer can change, and which records bodies.
function connectFetch() {
  const state = { connected: false, posts: [], fail: false, answer: {} };
  const fetchImpl = async (url, options = {}) => {
    const json = body => ({ ok: true, status: 200, json: async () => body });
    if (url === '/api/api-key') {
      state.posts.push(JSON.parse(options.body));
      if (state.fail) return { ok: false, status: 400, json: async () => state.answer };
      state.connected = true;
      return json(state.answer);
    }
    if (url === '/api/providers') {
      return json({
        providers: state.connected
          ? [{ name: 'claude', display_name: 'Claude', available: true }]
          : [{ name: 'openai', display_name: 'OpenAI', available: false }]
      });
    }
    if (url === MODELS('claude')) {
      return json({
        available: true,
        model_options: [{ id: 'claude-x', label: 'X', recommended: true }]
      });
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { state, fetchImpl };
}

function mountConnect(fetchImpl, onChange = () => {}) {
  const host = new FakeElement('div');
  const picker = createDefaultModelPicker({
    host,
    idPrefix: 'cr-model',
    fetchImpl,
    documentImpl: fakeDocument,
    onChange
  });
  return { host, picker };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 10));

const textOf = node => [node.textContent, ...node.children.map(textOf)].join(' ');
const all = (node, tag) => [
  ...(node.tagName === tag ? [node] : []),
  ...node.children.flatMap(child => all(child, tag))
];
const choose = (host, id) => find(host, `cr-model-choice-${id}`).dispatch('change');

test('with no AI connected the picker offers two choices and chooses neither', async () => {
  const { host, picker } = mountConnect(connectFetch().fetchImpl);
  await picker.ready;
  assert.equal(picker.selection(), null);
  const connect = find(host, 'cr-model-connect');
  assert.equal(connect.hidden, false);
  assert.equal(connect.children[0].textContent, 'Your assistant needs an AI to think with.');
  const have = find(host, 'cr-model-choice-have-key');
  const none = find(host, 'cr-model-choice-no-key');
  const bodies = ['have-key', 'no-key'].map(id => find(host, `cr-model-choice-${id}-body`));
  assert.deepEqual([have.checked, none.checked], [false, false]);
  assert.deepEqual(
    bodies.map(body => body.hidden),
    [true, true]
  );
  assert.match(textOf(connect), /Paste it, and your assistant can think/);
  // Local AI stays named under both.
  assert.match(connect.children.at(-1).textContent, /Ollama, LM Studio, or MLX-LM/);

  choose(host, 'no-key');
  assert.deepEqual(
    bodies.map(body => body.hidden),
    [true, false]
  );
  assert.match(find(host, 'cr-model-choice-status').textContent, /how to get one is shown below/);
  choose(host, 'have-key');
  assert.deepEqual([have.checked, none.checked], [true, false]);
  assert.deepEqual(
    bodies.map(body => body.hidden),
    [false, true]
  );
  assert.deepEqual(
    ['openai', 'anthropic', 'gemini'].map(name => find(host, `cr-model-tab-${name}`).textContent),
    ['OpenAI', 'Anthropic', 'Gemini']
  );
  assert.match(textOf(bodies[0]), /Nothing else happens until you press the button below\./);
});

test('the help promises no time and no price, and links only to fixed company pages', async () => {
  const { host, picker } = mountConnect(connectFetch().fetchImpl);
  await picker.ready;
  picker.setName('<b>Atlas</b>');
  const help = find(host, 'cr-model-choice-no-key-body');
  const text = textOf(help);
  assert.match(text, /the company bills you for what <b>Atlas<\/b> uses.*Ori adds no fee\./);
  assert.doesNotMatch(text, /minute|free|\$|€|£|\d/);
  assert.deepEqual(
    all(help, 'A').map(link => [link.textContent, link.href, link.target, link.rel]),
    [
      ['Get a key from OpenAI', 'https://platform.openai.com/api-keys'],
      ['OpenAI prices', 'https://openai.com/api/pricing/'],
      ['Get a key from Anthropic', 'https://platform.claude.com/settings/keys'],
      ['Anthropic prices', 'https://platform.claude.com/docs/en/about-claude/pricing'],
      ['Get a key from Gemini', 'https://aistudio.google.com/apikey'],
      ['Gemini prices', 'https://ai.google.dev/gemini-api/docs/pricing']
    ].map(link => [...link, '_blank', 'noopener noreferrer'])
  );
});

test('setName follows the name without rebuilding or closing a choice', async () => {
  const { host, picker } = mountConnect(connectFetch().fetchImpl);
  await picker.ready;
  choose(host, 'have-key');
  const input = find(host, 'cr-model-key-openai');
  input.value = 'half-typed';
  picker.setName('Atlas');
  assert.equal(
    find(host, 'cr-model-connect').children[0].textContent,
    'Atlas needs an AI to think with.'
  );
  assert.equal(find(host, 'cr-model-key-openai'), input);
  assert.equal(input.value, 'half-typed');
  assert.equal(find(host, 'cr-model-choice-have-key-body').hidden, false);
});

const pressSave = async host => {
  find(host, 'cr-model-save-key').listeners.click[0]();
  await settle();
};

test('saving a key posts only that key, then reloads providers in place', async () => {
  const { state, fetchImpl } = connectFetch();
  const changes = [];
  const { host, picker } = mountConnect(fetchImpl, selection => changes.push(selection));
  await picker.ready;

  // Nothing typed: no request, an error.
  await pressSave(host);
  assert.equal(state.posts.length, 0);
  assert.equal(find(host, 'cr-model-key-error').textContent, 'Enter an API key first.');

  find(host, 'cr-model-key-openai').value = 'left in another tab';
  find(host, 'cr-model-tab-anthropic').dispatch('click');
  assert.equal(find(host, 'cr-model-key-error').hidden, true);
  find(host, 'cr-model-key-anthropic').value = ' sk-ant-123 ';
  find(host, 'cr-model-save-key').listeners.click[0]();
  // Until the answer, nobody knows whether there is an AI.
  assert.equal(picker.status().state, 'loading');
  await settle();
  assert.deepEqual(state.posts, [{ anthropic_api_key: 'sk-ant-123' }]);
  for (const name of ['openai', 'anthropic', 'gemini'])
    assert.equal(find(host, `cr-model-key-${name}`).value, '', 'no key is kept in the page');
  assert.equal(find(host, 'cr-model-connect').hidden, true);
  assert.equal(find(host, 'cr-model-status').textContent, 'Key saved.');
  assert.deepEqual(picker.selection(), {
    provider: 'claude',
    model: 'claude-x',
    reasoning_effort: ''
  });
  assert.deepEqual(changes.at(-1), picker.selection());
});

test('a key the company could not be asked about is saved, and never called wrong', async () => {
  const { state, fetchImpl } = connectFetch();
  state.answer = { success: true, unchecked: ['claude'] };
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  find(host, 'cr-model-tab-anthropic').dispatch('click');
  find(host, 'cr-model-key-anthropic').value = 'sk-ant-123';
  await pressSave(host);
  assert.equal(
    find(host, 'cr-model-status').textContent,
    'Key saved. Ori could not check it with Anthropic right now.'
  );
  assert.equal(picker.status().state, 'ready');
});

test('a refused key says so, leaves the page, and connects nothing', async () => {
  const { state, fetchImpl } = connectFetch();
  state.fail = true;
  state.answer = { code: 'key_refused', provider: 'openai' };
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  const input = find(host, 'cr-model-key-openai');
  input.value = 'bad';
  // Enter in the field saves it, and does not submit the form around it.
  let prevented = false;
  input.listeners.keydown[0]({ key: 'Enter', preventDefault: () => (prevented = true) });
  await settle();
  assert.equal(prevented, true);
  assert.equal(
    find(host, 'cr-model-key-error').textContent,
    'OpenAI did not accept that key, so nothing was saved. Check it and try again.'
  );
  assert.equal(input.value, '');
  assert.equal(find(host, 'cr-model-connect').hidden, false);
  assert.equal(picker.status().state, 'none');

  // Any other refusal is Ori's own.
  state.answer = {};
  input.value = 'bad';
  await pressSave(host);
  assert.match(find(host, 'cr-model-key-error').textContent, /^Ori could not save that key\./);
});

test('a configured Default model wins over the recommendation without an initial', async () => {
  const { picker } = mount({
    routes: {
      '/api/settings/system-model': {
        provider: 'codex',
        model: 'gpt-chosen',
        reasoning_effort: 'high',
        configured: true
      },
      '/api/providers': PROVIDERS,
      [MODELS('codex')]: {
        available: true,
        model_options: [
          { id: 'gpt-chosen', label: 'Chosen' },
          { id: 'gpt-rec', label: 'Rec', recommended: true }
        ]
      }
    }
  });
  await picker.ready;
  assert.deepEqual(picker.selection(), {
    provider: 'codex',
    model: 'gpt-chosen',
    reasoning_effort: 'high'
  });
});

test('every non-Codex provider sends an empty reasoning level', async () => {
  const { picker } = mount({
    initial: { provider: 'openai', model: 'gpt-small', reasoning_effort: 'xhigh' },
    routes: {
      '/api/providers': PROVIDERS,
      [MODELS('openai')]: { available: true, models: ['gpt-small'] }
    }
  });
  await picker.ready;
  assert.equal(picker.selection().reasoning_effort, '');
});
