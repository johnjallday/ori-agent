import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  chooseModel,
  chooseProvider,
  createDefaultModelPicker,
  describeAI,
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
    child.parent = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...children) {
    children.forEach(child => (child.parent = this));
    this.children = children;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }
  contains(node) {
    return this === node || this.children.some(child => child.contains(node));
  }
  // As in a browser: what is hidden or disabled does not take the focus.
  focus() {
    if (this.disabled) return;
    for (let node = this; node; node = node.parent) if (node.hidden) return;
    fakeDocument.activeElement = this;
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
const ONE_KEY = { providers: PROVIDERS.providers.filter(({ name }) => name !== 'codex') };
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

const settle = () => new Promise(resolve => setTimeout(resolve, 10));

const textOf = node => [node.textContent, ...node.children.map(textOf)].join(' ');
const all = (node, tag) => [
  ...(node.tagName === tag ? [node] : []),
  ...node.children.flatMap(child => all(child, tag))
];
const lead = host => find(host, 'cr-model-found-lead').textContent;
const focusedId = () => fakeDocument.activeElement?.id;
const cards = host => all(find(host, 'cr-model-ais'), 'STRONG').map(title => title.textContent);
const pick = (host, name) => find(host, `cr-model-ai-${name}`).dispatch('change');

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

test('chooseProvider keeps the AI in place, else a plan, then a key, then a local program', () => {
  const available = [
    { name: 'mystery' },
    { name: 'ollama' },
    { name: 'openai' },
    { name: 'codex' }
  ];
  assert.equal(chooseProvider(available, 'ollama'), 'ollama');
  assert.equal(chooseProvider(available, 'claude'), 'codex');
  assert.equal(chooseProvider(available.slice(0, 3)), 'openai');
  assert.equal(chooseProvider(available.slice(0, 2)), 'ollama');
  assert.equal(chooseProvider(available.slice(0, 1)), 'mystery');
  assert.equal(chooseProvider([]), '');
});

test('describeAI says what each AI is and who bills for it, never an amount or a time', () => {
  const words = (provider, name) => {
    const { title, detail } = describeAI(provider, name);
    return [title, detail];
  };
  assert.deepEqual(words({ name: 'claude_code' }), [
    'Your Claude plan',
    'Claude Code is signed in on this computer. No key, and Ori adds no fee.'
  ]);
  assert.deepEqual(words({ name: 'claude' }, 'Atlas'), [
    'Your Anthropic API key',
    'Ori already has it. Anthropic bills you for what Atlas uses.'
  ]);
  const local = 'Free and private. Slower, and less capable on bigger jobs.';
  assert.deepEqual(words({ name: 'ollama', ready: true, models: [{}] }), [
    'Ollama, on this computer',
    `Running with 1 model. ${local}`
  ]);
  assert.match(words({ name: 'mlx_lm', ready: true, models: [{}, {}] })[1], /with 2 models\./);
  assert.equal(
    words({ name: 'lmstudio', ready: false, models: [] })[1],
    `Not running with a model right now. ${local}`
  );
  assert.deepEqual(words({ name: 'new_ai', display_name: 'New AI' }), [
    'New AI',
    'Already connected to Ori.'
  ]);
  assert.equal(words({ name: 'new_ai' })[0], 'new_ai');
});

test('chooseModel keeps the model in place, else the recommended one, else the first', () => {
  const options = [{ id: 'a' }, { id: 'b', recommended: true }];
  assert.equal(chooseModel(options, 'a'), 'a');
  assert.equal(chooseModel(options, 'missing'), 'b');
  assert.equal(chooseModel([{ id: 'only' }]), 'only');
  assert.equal(chooseModel([]), '');
});

test('one AI is a card in words, with its recommended model chosen', async () => {
  const { host, picker, changes } = mount({
    routes: {
      '/api/providers': ONE_KEY,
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
  assert.equal(
    lead(host),
    'Ori found an AI already set up on this computer. Your assistant can think straight away.'
  );
  assert.deepEqual(cards(host), ['Your OpenAI API key'], 'an unavailable one is left out');
  assert.equal(all(find(host, 'cr-model-found'), 'INPUT').length, 0, 'not a lone radio button');
  assert.equal(find(host, 'cr-model-ais').attributes.role, 'group');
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

test('several AIs are one choice, a plan first, and one press switches', async () => {
  let release;
  const held = new Promise(resolve => (release = resolve));
  const { host, picker } = mount({
    routes: {
      '/api/providers': {
        providers: [
          { name: 'mystery', display_name: 'Mystery', available: true },
          { name: 'ollama', available: true, ready: true, models: [{}] },
          ...PROVIDERS.providers
        ]
      },
      [MODELS('codex')]: () =>
        held.then(() => ({
          provider: 'codex',
          approved_memory_allowed: false,
          available: true,
          models: ['same']
        })),
      [MODELS('openai')]: {
        provider: 'openai',
        approved_memory_allowed: true,
        available: true,
        models: ['same', 'other']
      },
      [MODELS('ollama')]: { available: true, models: ['same'] },
      [MODELS('mystery')]: { available: true, models: ['same'] }
    }
  });
  await settle();
  assert.deepEqual(cards(host), [
    'Your ChatGPT plan',
    'Your OpenAI API key',
    'Ollama, on this computer',
    'Mystery'
  ]);
  const group = find(host, 'cr-model-ais');
  assert.equal(group.attributes.role, 'radiogroup');
  assert.equal(group.attributes['aria-labelledby'], 'cr-model-found-lead');
  assert.equal(
    lead(host),
    'Ori found 4 AIs already set up on this computer. Choose the one your assistant thinks with.'
  );
  assert.equal(find(host, 'cr-model-ai-codex').checked, true);
  assert.equal(picker.selection(), null, 'its models are not here yet');
  assert.equal(optionTexts(find(host, 'cr-model'))[0], 'Loading models…');

  // The plan's slow answer arrives after the person moved on.
  const radio = find(host, 'cr-model-ai-openai');
  pick(host, 'openai');
  await settle();
  release();
  await settle();
  assert.equal(picker.selection().provider, 'openai');
  assert.equal(picker.status().approvedMemoryAllowed, true, 'ignore the late Codex response');
  assert.equal(Object.hasOwn(picker.selection(), 'approvedMemoryAllowed'), false);
  assert.equal(find(host, 'cr-model-ai-openai'), radio, 'the cards are not drawn again');
  assert.deepEqual(
    all(group, 'INPUT').map(input => input.checked),
    [false, true, false, false]
  );

  // The same model name on each: what the assistant thinks with still differs.
  const said = [];
  const permissions = [];
  for (const name of ['codex', 'openai', 'ollama', 'mystery']) {
    pick(host, name);
    assert.equal(picker.status().approvedMemoryAllowed, undefined, 'no stale value while loading');
    await settle();
    permissions.push(picker.status().approvedMemoryAllowed);
    said.push(picker.status().thinksWith);
  }
  assert.deepEqual(permissions, [false, true, undefined, undefined]);
  assert.deepEqual(said, [
    'your ChatGPT plan',
    'same, using your OpenAI API key',
    'same in Ollama, on this computer',
    'same from Mystery'
  ]);
});

test('a card goes back to the model that was chosen on it', async () => {
  const { host, picker } = mount({
    routes: {
      '/api/providers': PROVIDERS,
      '/api/settings/system-model': { configured: true, provider: 'codex', model: 'kept' },
      [MODELS('codex')]: { available: true, models: ['new'] },
      [MODELS('openai')]: { available: true, models: ['a', 'b'] }
    }
  });
  await picker.ready;
  assert.equal(picker.selection().model, 'kept');
  pick(host, 'openai');
  await settle();
  find(host, 'cr-model').value = 'b';
  find(host, 'cr-model').dispatch('change');
  pick(host, 'codex');
  await settle();
  assert.equal(picker.selection().model, 'kept', 'the Default model on its own AI');
  pick(host, 'openai');
  await settle();
  assert.equal(picker.selection().model, 'b');
});

test('a card pressed while the AIs are read again stays the choice', async () => {
  const world = { hold: null, providers: PROVIDERS };
  const { host, picker } = mount({
    routes: {
      '/api/providers': () => Promise.resolve(world.hold).then(() => world.providers),
      [MODELS('codex')]: { available: true, models: ['gpt-a'] },
      [MODELS('openai')]: { available: true, models: ['gpt-b'] }
    }
  });
  await picker.ready;
  let release;
  world.hold = new Promise(resolve => (release = resolve));
  const reloaded = picker.reload();
  assert.deepEqual(cards(host).length, 2, 'the cards stay while Ori reads');
  assert.equal(picker.status().state, 'loading');
  pick(host, 'openai');
  release();
  await reloaded;
  assert.equal(picker.selection().provider, 'openai');

  // One that went is named, because another stands in its place.
  world.providers = { providers: [PROVIDERS.providers[1]] };
  await picker.reload();
  assert.equal(picker.selection().provider, 'codex');
  assert.equal(lead(host), 'Your OpenAI API key isn’t available any more.');
});

test('the reasoning level shows and counts for Codex only', async () => {
  const { host, picker } = mount({
    routes: {
      '/api/providers': PROVIDERS,
      [MODELS('openai')]: { available: true, models: ['gpt-small'] },
      [MODELS('codex')]: { available: true, models: ['gpt-codex'] }
    }
  });
  await picker.ready;
  const reasoning = find(host, 'cr-model-reasoning');
  const reasoningField = host.children[0].children.find(child =>
    child.children.includes(reasoning)
  );
  assert.equal(reasoningField.hidden, false);
  assert.equal(picker.selection().reasoning_effort, 'medium');
  reasoning.value = 'high';
  reasoning.dispatch('change');
  assert.equal(picker.selection().reasoning_effort, 'high');

  pick(host, 'openai');
  assert.equal(picker.selection(), null, 'switching reloads models');
  await settle();
  assert.equal(reasoningField.hidden, true);
  assert.equal(picker.selection().reasoning_effort, '');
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
  assert.equal(find(host, 'cr-model-found').hidden, true);
});

test('a failed provider load says so and selects nothing', async () => {
  const { host, picker } = mount({ routes: {} });
  await picker.ready;
  assert.equal(picker.selection(), null);
  assert.match(find(host, 'cr-model-status').textContent, /could not load the AI providers/);
  assert.equal(find(host, 'cr-model-found').hidden, true);
  assert.equal(picker.focus(), false, 'there is nothing to focus');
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
  assert.deepEqual(cards(beside.host), ['Your OpenAI API key', 'Ollama, on this computer']);
  assert.match(textOf(find(beside.host, 'cr-model-ais')), /Not running with a model right now\./);
  // It stays listed when the person looks at another card and Ori reads again.
  pick(beside.host, 'openai');
  await settle();
  await beside.picker.reload();
  assert.equal(cards(beside.host).length, 2);

  const failed = mount({ routes: {} });
  await failed.picker.ready;
  assert.equal(failed.picker.status().state, 'failed');

  const noAnswer = mount({ routes: { '/api/providers': PROVIDERS } });
  await noAnswer.picker.ready;
  assert.equal(noAnswer.picker.status().state, 'failed', 'the models did not load');

  const empty = mount({
    routes: { '/api/providers': ONE_KEY, [MODELS('openai')]: { available: true, models: [] } }
  });
  await empty.picker.ready;
  assert.equal(empty.picker.status().state, 'no-models');
  assert.equal(empty.picker.status().ai, 'your OpenAI API key');
  assert.equal(lead(empty.host), 'Ori found an AI already set up on this computer.');

  const ready = mount({
    routes: {
      '/api/providers': ONE_KEY,
      [MODELS('openai')]: { available: true, model_options: [{ id: 'gpt-small', label: 'Small' }] }
    }
  });
  await ready.picker.ready;
  assert.deepEqual(ready.picker.status(), {
    state: 'ready',
    modelLabel: 'Small',
    provider: 'openai',
    approvedMemoryAllowed: undefined,
    ai: 'your OpenAI API key',
    thinksWith: 'Small, using your OpenAI API key',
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

const choose = (host, id) => find(host, `cr-model-choice-${id}`).dispatch('change');

test('with no AI connected the picker offers four choices and chooses none', async () => {
  const { host, picker } = mountConnect(connectFetch().fetchImpl);
  await picker.ready;
  assert.equal(picker.selection(), null);
  const connect = find(host, 'cr-model-connect');
  assert.equal(connect.hidden, false);
  assert.equal(find(host, 'cr-model-back').hidden, true, 'there is nothing to go back to');
  assert.equal(find(host, 'cr-model-other').hidden, true);
  assert.equal(connect.attributes['data-beside'], 'false');
  assert.equal(
    find(host, 'cr-model-connect-lead').textContent,
    'Your assistant needs an AI to think with.'
  );
  const have = find(host, 'cr-model-choice-have-key');
  const none = find(host, 'cr-model-choice-no-key');
  const bodies = ['have-key', 'no-key'].map(id => find(host, `cr-model-choice-${id}-body`));
  assert.deepEqual([have.checked, none.checked], [false, false]);
  const plan = find(host, 'cr-model-choice-plan');
  assert.equal(plan.checked, false);
  assert.equal(find(host, 'cr-model-choice-plan-body').hidden, true);
  assert.match(
    textOf(connect),
    /Use my ChatGPT or Claude plan The plan you already pay for\. No key is needed\./
  );
  assert.deepEqual(
    bodies.map(body => body.hidden),
    [true, true]
  );
  assert.match(textOf(connect), /Use an API key Paste it, and your assistant can think/);
  assert.match(textOf(connect), /Get an API key See what one is and where to get it\./);
  assert.match(
    textOf(connect),
    /Run AI on this computer with local models Free and private\. Slower, and less capable on bigger jobs\./
  );
  assert.equal(find(host, 'cr-model-choice-local').checked, false);
  assert.equal(find(host, 'cr-model-choice-local-body').hidden, true);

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

test('a company’s link also opens the place to paste its key', async () => {
  const { state, fetchImpl } = connectFetch();
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  const links = all(find(host, 'cr-model-choice-no-key-body'), 'A');
  const note = find(host, 'cr-model-key-page');
  for (const [index, name, label] of [
    [0, 'openai', 'OpenAI'],
    [2, 'anthropic', 'Anthropic'],
    [4, 'gemini', 'Gemini']
  ]) {
    choose(host, 'no-key');
    assert.equal(note.textContent, '', 'another choice takes the sentence away');
    // The handler gets no way to stop the press: the browser opens the page.
    links[index].listeners.click[0]();
    assert.equal(find(host, 'cr-model-choice-have-key').checked, true);
    assert.equal(find(host, `cr-model-tab-${name}`).attributes['aria-selected'], 'true');
    assert.equal(focusedId(), `cr-model-key-${name}`);
    assert.equal(note.hidden, false);
    assert.match(note.textContent, new RegExp(`^${label}’s page for keys is open`));
  }
  find(host, 'cr-model-tab-openai').dispatch('click');
  assert.equal(note.hidden, true, 'and so does another tab');

  choose(host, 'no-key');
  links[1].dispatch('click');
  links[0].listeners.auxclick[0]({ button: 2 });
  assert.equal(find(host, 'cr-model-choice-no-key').checked, true, 'prices only open their page');
  links[0].listeners.auxclick[0]({ button: 1 });
  assert.equal(find(host, 'cr-model-choice-have-key').checked, true, 'a middle click opens both');
  assert.deepEqual(state.posts, []);
});

test('a link pressed while a key is checked keeps what is pasted when that key is refused', async () => {
  const { state, fetchImpl } = connectFetch();
  state.fail = true;
  state.answer = { code: 'key_refused' };
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  const field = find(host, 'cr-model-key-openai');
  field.value = 'bad';
  // Enter held down on a link is not a save, and never submits the form.
  let stopped = 0;
  const enter = { key: 'Enter', repeat: true, preventDefault: () => (stopped += 1) };
  field.listeners.keydown[0](enter);
  field.listeners.keypress[0](enter);
  assert.deepEqual([stopped, state.posts.length], [2, 0]);

  find(host, 'cr-model-save-key').listeners.click[0]();
  all(find(host, 'cr-model-choice-no-key-body'), 'A')[2].listeners.click[0]();
  find(host, 'cr-model-key-anthropic').value = 'next';
  await settle();
  assert.match(find(host, 'cr-model-key-error').textContent, /^OpenAI did not accept/);
  assert.equal(field.value, '');
  assert.equal(find(host, 'cr-model-key-anthropic').value, 'next');
  assert.equal(focusedId(), 'cr-model-key-anthropic');
});

test('setName follows the name without rebuilding or closing a choice', async () => {
  const { host, picker } = mountConnect(connectFetch().fetchImpl);
  await picker.ready;
  choose(host, 'have-key');
  const input = find(host, 'cr-model-key-openai');
  input.value = 'half-typed';
  picker.setName('Atlas');
  assert.equal(find(host, 'cr-model-connect-lead').textContent, 'Atlas needs an AI to think with.');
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
  assert.equal(lead(host), 'Key saved.');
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
  assert.equal(lead(host), 'Key saved. Ori could not check it with Anthropic right now.');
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

// A server where the look answers with `tools`, and a press connects.
function planFetch({ tools = {}, defaultModel = null } = {}) {
  const state = {
    tools,
    looks: 0,
    posts: [],
    connected: '',
    // One that was connected before the form opened.
    already: '',
    hold: null,
    holdPress: null,
    down: false,
    goes: false,
    keySaved: false
  };
  const json = body => ({ ok: true, status: 200, json: async () => body });
  const fetchImpl = async (url, options = {}) => {
    if (url === '/api/settings/plan-tools') {
      if (options.method === 'POST') {
        const { provider } = JSON.parse(options.body);
        state.posts.push(provider);
        if (state.holdPress) await state.holdPress;
        const found = state.tools[provider] === 'found';
        if (found && !state.goes) state.connected = provider;
        return json({ provider, state: state.tools[provider], connected: found });
      }
      state.looks += 1;
      if (state.hold) await state.hold;
      if (state.down) return { ok: false, status: 500, json: async () => ({}) };
      return json({
        tools: Object.entries(state.tools).map(([provider, found]) => ({ provider, state: found }))
      });
    }
    if (url === '/api/settings/system-model' && defaultModel) return json(defaultModel);
    if (url === '/api/api-key') {
      state.keySaved = true;
      return json({ success: true });
    }
    if (url === '/api/providers')
      return json({
        providers: [...new Set([state.keySaved ? 'openai' : '', state.already, state.connected])]
          .filter(Boolean)
          .map(name => ({ name, available: true, ready: true }))
      });
    if (url === MODELS('openai')) return json({ available: true, models: ['gpt-key'] });
    if (url === MODELS('claude_code'))
      return json({
        available: true,
        model_options: [
          { id: 'opus', label: 'Opus' },
          { id: 'haiku', label: 'Haiku', recommended: true }
        ]
      });
    if (url === MODELS('codex')) return json({ available: true, models: ['gpt-a', 'gpt-b'] });
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { state, fetchImpl };
}

const planStatus = host => find(host, 'cr-model-plan-status').textContent;
const press = async (host, id) => {
  find(host, id).dispatch('click');
  await settle();
};

test('opening the plan choice looks once, and one press connects the tool it finds', async () => {
  const { state, fetchImpl } = planFetch({
    tools: { codex: 'not_installed', claude_code: 'found' }
  });
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  assert.equal(state.looks, 0, 'nobody asked yet');

  let release;
  state.hold = new Promise(resolve => (release = resolve));
  choose(host, 'plan');
  assert.equal(picker.status().state, 'loading', 'a hire waits for the answer');
  assert.match(planStatus(host), /^Looking for/);
  find(host, 'cr-model-plan-look').dispatch('click');
  assert.equal(state.looks, 1, 'a second look while one runs does nothing');
  release();
  await settle();

  assert.equal(picker.status().state, 'none', 'found is not connected yet');
  assert.equal(planStatus(host), 'Ori found Claude Code.');
  const results = find(host, 'cr-model-plan-results');
  assert.deepEqual(
    results.children.map(row => row.children[0].textContent),
    ['Claude', 'ChatGPT'],
    'what can be pressed comes first'
  );
  find(host, 'cr-model-plan-use-claude_code').dispatch('click');
  assert.equal(picker.status().state, 'loading');
  await settle();
  assert.deepEqual(state.posts, ['claude_code']);
  assert.deepEqual(picker.selection(), {
    provider: 'claude_code',
    model: 'haiku',
    reasoning_effort: ''
  });
  assert.equal(find(host, 'cr-model-connect').hidden, true);
  assert.equal(lead(host), 'Connected to Claude Code, on your Claude plan.');
});

test('with both found the person picks, and a Default model on that tool stays', async () => {
  const { fetchImpl } = planFetch({
    tools: { codex: 'found', claude_code: 'found' },
    defaultModel: { configured: true, provider: 'codex', model: 'gpt-b', reasoning_effort: 'high' }
  });
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  choose(host, 'plan');
  await settle();
  assert.equal(planStatus(host), 'Ori found Codex and Claude Code. Choose the plan to use.');
  assert.equal(picker.selection(), null, 'neither is chosen for them');
  await press(host, 'cr-model-plan-use-codex');
  assert.deepEqual(picker.selection(), {
    provider: 'codex',
    model: 'gpt-b',
    reasoning_effort: 'high'
  });
});

test('with nothing signed in the choice shows the steps, and looking again finds the tool', async () => {
  const { state, fetchImpl } = planFetch({
    tools: { codex: 'not_installed', claude_code: 'not_signed_in' }
  });
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  picker.setName('Atlas');
  choose(host, 'plan');
  await settle();
  const body = find(host, 'cr-model-choice-plan-body');
  const [chatgpt, claude] = find(host, 'cr-model-plan-results').children;
  assert.deepEqual(
    all(chatgpt, 'CODE').map(code => code.textContent),
    ['curl -fsSL https://chatgpt.com/codex/install.sh | sh', 'PATH=~/.local/bin:$PATH codex login']
  );
  // Installed already: only the sign-in.
  assert.deepEqual(
    all(claude, 'CODE').map(code => code.textContent),
    ['PATH=~/.local/bin:$PATH claude auth login']
  );
  assert.deepEqual(
    all(body, 'A').map(link => [link.href, link.target, link.rel]),
    [
      ['https://learn.chatgpt.com/docs/codex/cli', '_blank', 'noopener noreferrer'],
      ['https://code.claude.com/docs/en/setup', '_blank', 'noopener noreferrer']
    ]
  );
  assert.equal(all(body, 'INPUT').length, 0, 'no field for an email, a password or a code');
  assert.match(textOf(body), /Atlas uses the plan you already pay for, within that plan’s own/);
  assert.doesNotMatch(textOf(body), /minute|\bfree\b|\$\d|€|£|Plus|Pro\b|Max\b/);
  assert.equal(picker.status().state, 'none', 'hiring without an AI stays possible');

  assert.match(planStatus(host), /^Ori found no tool/);
  await press(host, 'cr-model-plan-look');
  assert.match(planStatus(host), /^Ori looked again and still found no tool/);

  state.tools = { codex: 'found', claude_code: 'not_signed_in' };
  await press(host, 'cr-model-plan-look');
  assert.equal(planStatus(host), 'Ori found Codex.');
  await press(host, 'cr-model-plan-use-codex');
  assert.equal(picker.selection().provider, 'codex');
});

test('an unread sign-in and an API key are said to be that', async () => {
  const { fetchImpl } = planFetch({ tools: { codex: 'unreadable', claude_code: 'api_key' } });
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  choose(host, 'plan');
  await settle();
  assert.equal(planStatus(host), 'Ori could not read whether you are signed in.');
  const [chatgpt, claude] = find(host, 'cr-model-plan-results').children;
  assert.match(textOf(chatgpt), /could not read its sign-in/);
  assert.doesNotMatch(textOf(chatgpt), /not signed in/);
  assert.match(textOf(claude), /signed in with an API key, not a plan/);
});

test('a look that fails, or a tool that went before the press, leaves hiring possible', async () => {
  const { state, fetchImpl } = planFetch({ tools: { codex: 'found' } });
  state.down = true;
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  choose(host, 'plan');
  await settle();
  assert.match(planStatus(host), /^Ori could not look right now/);
  assert.equal(picker.status().state, 'none');

  state.down = false;
  await press(host, 'cr-model-plan-look');
  state.tools = { codex: 'not_installed' };
  await press(host, 'cr-model-plan-use-codex');
  assert.match(planStatus(host), /^Ori could not connect Codex/);
  assert.equal(find(host, 'cr-model-plan-use-codex'), null);
  assert.equal(picker.status().state, 'none');
  assert.equal(picker.selection(), null);
});

test('a tool that goes after it was connected is not still called connected', async () => {
  const { state, fetchImpl } = planFetch({ tools: { codex: 'found' } });
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  choose(host, 'plan');
  await settle();
  await press(host, 'cr-model-plan-use-codex');
  assert.match(lead(host), /^Connected to Codex/);

  // Save was refused because it went, and the dialog reloads the picker.
  state.connected = '';
  await picker.reload();
  assert.equal(find(host, 'cr-model-status').textContent, '');
  assert.equal(picker.status().state, 'none');
  assert.equal(find(host, 'cr-model-connect').hidden, false);
});

test('a tool that goes before the list is read leaves the choice open and says so', async () => {
  const { state, fetchImpl } = planFetch({ tools: { codex: 'found' } });
  state.goes = true;
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  choose(host, 'plan');
  await settle();
  await press(host, 'cr-model-plan-use-codex');
  assert.equal(find(host, 'cr-model-choice-plan').checked, true);
  assert.equal(find(host, 'cr-model-choice-plan-body').hidden, false);
  assert.match(planStatus(host), /^Ori could not connect Codex/);
  assert.equal(find(host, 'cr-model-plan-use-codex'), null);
  assert.equal(state.looks, 1, 'opening it again did not look by itself');
});

test('a key is not saved over a plan that is still connecting', async () => {
  const { state, fetchImpl } = planFetch({ tools: { codex: 'found' } });
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  choose(host, 'plan');
  await settle();
  let release;
  state.holdPress = new Promise(resolve => (release = resolve));
  find(host, 'cr-model-plan-use-codex').dispatch('click');
  choose(host, 'have-key');
  find(host, 'cr-model-key-openai').value = 'sk-invented';
  await press(host, 'cr-model-save-key');
  assert.equal(state.keySaved, false);
  assert.match(find(host, 'cr-model-key-error').textContent, /^Ori is still connecting Codex/);
  release();
  await settle();
  assert.equal(picker.selection().provider, 'codex');
  assert.match(lead(host), /^Connected to Codex/);
});

test('a key saved while Ori looks is ready at once', async () => {
  const { state, fetchImpl } = planFetch({ tools: { codex: 'found' } });
  const { host, picker } = mountConnect(fetchImpl);
  await picker.ready;
  let release;
  state.hold = new Promise(resolve => (release = resolve));
  choose(host, 'plan');
  choose(host, 'have-key');
  find(host, 'cr-model-key-openai').value = 'sk-invented';
  await press(host, 'cr-model-save-key');
  assert.equal(picker.selection().provider, 'openai');
  assert.equal(picker.status().state, 'ready');
  release();
  await settle();
  assert.equal(picker.selection().provider, 'openai');
  assert.equal(lead(host), 'Key saved.');
});

// The plan server with a key already saved and Codex already connected.
async function mountBoth(options = {}) {
  const { state, fetchImpl } = planFetch({
    tools: { codex: 'found', claude_code: 'found' },
    ...options
  });
  state.keySaved = true;
  state.already = 'codex';
  const mounted = mountConnect(fetchImpl);
  await mounted.picker.ready;
  return { state, ...mounted };
}
const said = host => find(host, 'cr-model-heard').textContent;

test('the other ways to connect open beside what is set up, and nothing is lost', async () => {
  const { state, host, picker } = await mountBoth();
  await pick(host, 'openai');
  await settle();
  const before = [picker.selection(), picker.status()];
  const connect = find(host, 'cr-model-connect');
  assert.equal(before[1].state, 'ready');

  await press(host, 'cr-model-other');
  assert.equal(connect.hidden, false);
  assert.equal(connect.attributes['data-beside'], 'true', 'the walkthrough reads this');
  assert.equal(find(host, 'cr-model-found').hidden, true);
  assert.equal(find(host, 'cr-model-other').hidden, true);
  assert.deepEqual([picker.selection(), picker.status()], before, 'the answers do not change');
  assert.match(find(host, 'cr-model-still').textContent, /^Selected now: your OpenAI API key\./);
  assert.equal(focusedId(), 'cr-model-back');
  assert.match(said(host), /are shown\.$/);
  for (const id of ['have-key', 'no-key', 'plan'])
    assert.equal(find(host, `cr-model-choice-${id}`).checked, false);
  assert.deepEqual([state.looks, state.posts], [0, []], 'opening starts nothing');

  choose(host, 'have-key');
  find(host, 'cr-model-key-gemini').value = 'half-typed';
  await press(host, 'cr-model-back');
  assert.equal(connect.hidden, true);
  assert.deepEqual([picker.selection(), picker.status()], before);
  assert.equal(focusedId(), 'cr-model-ai-openai');
  assert.equal(find(host, 'cr-model-key-gemini').value, '', 'no key stays in a hidden field');
});

test('connecting from there returns to the cards with the new one selected', async () => {
  const { state, host, picker } = await mountBoth();
  await press(host, 'cr-model-other');
  choose(host, 'plan');
  await settle();
  let release;
  state.holdPress = new Promise(resolve => (release = resolve));
  find(host, 'cr-model-plan-use-claude_code').dispatch('click');
  // A press of Hire now would use the AI the person is leaving.
  assert.equal(picker.selection(), null);
  assert.equal(picker.status().state, 'loading');
  release();
  await settle();
  assert.equal(picker.selection().provider, 'claude_code');
  assert.equal(find(host, 'cr-model-connect').hidden, true);
  assert.equal(
    lead(host),
    'Connected to Claude Code, on your Claude plan. Choose the one your assistant thinks with.'
  );
  assert.equal(said(host), 'Connected to Claude Code, on your Claude plan.');
  assert.equal(focusedId(), 'cr-model');

  // A key for a company Ori already has one for is not a second card.
  await press(host, 'cr-model-other');
  choose(host, 'have-key');
  find(host, 'cr-model-key-openai').value = 'sk-invented';
  const count = cards(host).length;
  await press(host, 'cr-model-save-key');
  assert.equal(cards(host).length, count);
  assert.equal(picker.selection().provider, 'openai');
  assert.match(lead(host), /^Key saved\. Choose/);
});

test('a plan that is already connected can be used from its choice', async () => {
  const { host, picker } = await mountBoth();
  pick(host, 'openai');
  await settle();
  await press(host, 'cr-model-other');
  choose(host, 'plan');
  await settle();
  assert.equal(picker.status().state, 'ready', 'a look does not hold up a hire');
  await press(host, 'cr-model-plan-use-codex');
  assert.equal(picker.selection().provider, 'codex');
  assert.equal(cards(host).length, 2);
});

test('going back while something connects keeps the selection, and its card still comes', async () => {
  const { state, host, picker } = await mountBoth();
  await press(host, 'cr-model-other');
  choose(host, 'plan');
  await settle();
  let release;
  state.holdPress = new Promise(resolve => (release = resolve));
  find(host, 'cr-model-plan-use-claude_code').dispatch('click');
  await press(host, 'cr-model-back');
  assert.equal(picker.selection().provider, 'codex', 'a hire is possible again');
  release();
  await settle();
  assert.equal(picker.selection().provider, 'codex');
  assert.equal(cards(host).length, 3);
  assert.match(lead(host), /^Connected to Claude Code/);
  assert.equal(focusedId(), 'cr-model-ai-codex');

  // The same press, when the tool has gone.
  state.connected = '';
  await press(host, 'cr-model-other');
  choose(host, 'plan');
  await settle();
  state.tools = { codex: 'found', claude_code: 'not_installed' };
  state.holdPress = new Promise(resolve => (release = resolve));
  find(host, 'cr-model-plan-use-claude_code').dispatch('click');
  await press(host, 'cr-model-back');
  release();
  await settle();
  assert.match(lead(host), /^Ori could not connect Claude Code\. Choose/);
  assert.equal(picker.selection().provider, 'codex');
});

test('a key refused after going back says so above the cards', async () => {
  let release;
  const held = new Promise(resolve => (release = resolve));
  const plan = planFetch({ tools: {} });
  plan.state.already = 'codex';
  const { host, picker } = mountConnect(async (url, options) => {
    if (url !== '/api/api-key') return plan.fetchImpl(url, options);
    await held;
    return { ok: false, status: 400, json: async () => ({ code: 'key_refused' }) };
  });
  await picker.ready;
  await press(host, 'cr-model-other');
  choose(host, 'have-key');
  find(host, 'cr-model-key-openai').value = 'bad';
  await press(host, 'cr-model-save-key');
  assert.equal(picker.status().state, 'loading');
  await press(host, 'cr-model-back');
  release();
  await settle();
  assert.match(lead(host), /^OpenAI did not accept that key, so nothing was saved\./);
  assert.equal(picker.status().state, 'ready');
});

test('going back finds what went meanwhile', async () => {
  const { state, host, picker } = await mountBoth();
  await press(host, 'cr-model-other');
  state.already = '';
  await press(host, 'cr-model-back');
  assert.equal(picker.selection().provider, 'openai');
  assert.equal(lead(host), 'Your ChatGPT plan isn’t available any more.');
  assert.equal(find(host, 'cr-model-found').hidden, false);

  // The last one: only the ways to connect are left, with no Back.
  await press(host, 'cr-model-other');
  state.keySaved = false;
  await picker.reload();
  assert.equal(find(host, 'cr-model-connect').hidden, false);
  assert.equal(find(host, 'cr-model-back').hidden, true);
  assert.equal(find(host, 'cr-model-still').hidden, true);
  assert.equal(picker.status().state, 'none');
  assert.equal(focusedId(), 'cr-model-choice-have-key', 'the focus did not go with Back');
});

test('a reload while the ways to connect are open leaves them open', async () => {
  const { state, host, picker } = await mountBoth();
  await press(host, 'cr-model-other');
  state.already = '';
  await picker.reload();
  assert.equal(find(host, 'cr-model-connect').hidden, false);
  assert.match(
    find(host, 'cr-model-still').textContent,
    /^Your ChatGPT plan isn’t available any more\. Selected now: your OpenAI API key\./
  );
  assert.equal(picker.selection().provider, 'openai');
});

test('a tool that goes before the list is read leaves the choices open beside the rest', async () => {
  const { state, host, picker } = await mountBoth();
  await press(host, 'cr-model-other');
  choose(host, 'plan');
  await settle();
  state.goes = true;
  await press(host, 'cr-model-plan-use-claude_code');
  assert.equal(find(host, 'cr-model-connect').hidden, false);
  assert.equal(find(host, 'cr-model-choice-plan-body').hidden, false);
  assert.match(planStatus(host), /^Ori could not connect Claude Code/);
  assert.equal(picker.selection().provider, 'codex');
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

// Codex is connected. `on` answers a URL itself, or undefined to pass it on.
async function mountHeld(on) {
  const plan = planFetch({ tools: { codex: 'found', claude_code: 'found' } });
  plan.state.already = 'codex';
  const mounted = mountConnect(
    async (url, options) => (await on(url)) ?? plan.fetchImpl(url, options)
  );
  await mounted.picker.ready;
  return { state: plan.state, ...mounted };
}
function gate() {
  let open;
  const held = new Promise(resolve => (open = resolve));
  return { held, open };
}
async function saveOpenAIKey(host) {
  await press(host, 'cr-model-other');
  choose(host, 'have-key');
  find(host, 'cr-model-key-openai').value = 'first';
  await press(host, 'cr-model-save-key');
}

test('a key saved after going back leaves choices opened since as they are', async () => {
  const key = gate();
  const list = gate();
  let slow = false;
  const { host, picker } = await mountHeld(async url => {
    if (url === '/api/api-key') await key.held;
    if (url === '/api/providers' && slow) await list.held;
  });
  await saveOpenAIKey(host);
  await press(host, 'cr-model-back');
  slow = true;
  key.open();
  await settle();
  await press(host, 'cr-model-other');
  assert.equal(picker.status().state, 'ready', 'the selected AI can be hired with');
  choose(host, 'have-key');
  find(host, 'cr-model-key-gemini').value = 'second';
  list.open();
  await settle();
  assert.equal(find(host, 'cr-model-connect').hidden, false);
  assert.equal(find(host, 'cr-model-key-gemini').value, 'second');
  assert.equal(picker.selection().provider, 'codex');
  await press(host, 'cr-model-back');
  assert.equal(cards(host).length, 2);
  assert.equal(find(host, 'cr-model-key-gemini').value, '');
});

test('choices opened while a new key’s models load stay open', async () => {
  const models = gate();
  const { host, picker } = await mountHeld(async url => {
    if (url === MODELS('openai')) await models.held;
  });
  await saveOpenAIKey(host);
  await press(host, 'cr-model-other');
  models.open();
  await settle();
  assert.equal(find(host, 'cr-model-connect').hidden, false);
  assert.equal(focusedId(), 'cr-model-back');
  assert.equal(picker.selection().provider, 'openai');
});

test('a plan that connects takes a pasted key out of the page', async () => {
  const { host } = await mountBoth();
  await press(host, 'cr-model-other');
  choose(host, 'have-key');
  find(host, 'cr-model-key-gemini').value = 'pasted';
  choose(host, 'plan');
  await settle();
  await press(host, 'cr-model-plan-use-claude_code');
  assert.equal(find(host, 'cr-model-connect').hidden, true);
  assert.equal(find(host, 'cr-model-key-gemini').value, '');
});

test('a refusal is seen and heard when the choices were opened again meanwhile', async () => {
  const key = gate();
  const { host, picker } = await mountHeld(async url => {
    if (url !== '/api/api-key') return undefined;
    await key.held;
    return { ok: false, status: 400, json: async () => ({ code: 'key_refused' }) };
  });
  await saveOpenAIKey(host);
  await press(host, 'cr-model-back');
  await press(host, 'cr-model-other');
  assert.equal(picker.status().state, 'ready');
  key.open();
  await settle();
  const refused = /^OpenAI did not accept that key, so nothing was saved\./;
  assert.match(find(host, 'cr-model-still').textContent, refused);
  assert.match(said(host), refused);
  assert.equal(find(host, 'cr-model-key-error').hidden, true);
  assert.equal(focusedId(), 'cr-model-back');
});

test('a plan that connects after its choice was opened again is not left connecting', async () => {
  const { state, host, picker } = await mountBoth();
  await press(host, 'cr-model-other');
  choose(host, 'plan');
  await settle();
  const pressed = gate();
  state.holdPress = pressed.held;
  await press(host, 'cr-model-plan-use-claude_code');
  await press(host, 'cr-model-back');
  await press(host, 'cr-model-other');
  choose(host, 'plan');
  pressed.open();
  await settle();
  assert.match(planStatus(host), /^Ori found/);
  assert.match(find(host, 'cr-model-still').textContent, /^Connected to Claude Code/);
  assert.equal(picker.selection().provider, 'codex');
});

test('a list that cannot be read after going back takes nothing away', async () => {
  const key = gate();
  let down = false;
  const { host, picker } = await mountHeld(async url => {
    if (url === '/api/api-key') await key.held;
    if (url === '/api/providers' && down) throw new Error('down');
  });
  await saveOpenAIKey(host);
  await press(host, 'cr-model-back');
  down = true;
  key.open();
  await settle();
  assert.equal(picker.status().state, 'ready');
  assert.equal(picker.selection().provider, 'codex');
  assert.match(lead(host), /^Key saved\. Its card is not here yet/);

  // Going there and back looks again.
  down = false;
  await press(host, 'cr-model-other');
  await press(host, 'cr-model-back');
  assert.equal(cards(host).length, 2);
});

test('an AI that went is said aloud with the one that is selected now', async () => {
  const { state, host } = await mountBoth();
  await press(host, 'cr-model-other');
  state.already = '';
  await press(host, 'cr-model-back');
  assert.equal(
    said(host),
    'Your ChatGPT plan isn’t available any more. Selected now: your OpenAI API key.'
  );
});

test('a local program that stops is kept only for the Default model', async () => {
  for (const kept of [false, true]) {
    let ready = true;
    const { host, picker } = mount({
      routes: {
        '/api/providers': () => ({
          providers: [
            { name: 'codex', available: true, ready: true },
            { name: 'ollama', available: true, ready, models: [{}] }
          ]
        }),
        '/api/settings/system-model': kept
          ? { configured: true, provider: 'ollama', model: 'llama' }
          : { configured: false },
        [MODELS('codex')]: { available: true, models: ['gpt'] },
        [MODELS('ollama')]: { available: true, models: ['llama'] }
      }
    });
    await picker.ready;
    if (!kept) pick(host, 'ollama');
    await settle();
    await press(host, 'cr-model-other');
    ready = false;
    await press(host, 'cr-model-back');
    assert.equal(picker.selection().provider, kept ? 'ollama' : 'codex');
  }
});

test('going back while Ori looks for a plan holds up nothing', async () => {
  const { state, host, picker } = await mountBoth();
  const look = gate();
  state.hold = look.held;
  await press(host, 'cr-model-other');
  choose(host, 'plan');
  await press(host, 'cr-model-back');
  assert.equal(picker.status().state, 'ready');
  look.open();
  await settle();
  assert.equal(find(host, 'cr-model-connect').hidden, true);
  assert.equal(focusedId(), 'cr-model-ai-codex');
});

// ---- "Run AI on this computer with local models" ----

const LOCAL = '/api/device/local-ai';
const SUGGESTED = { name: 'small:4b', memory_gb: 8, download_gb: 4 };
const program = (provider, state = 'unknown', more = {}) => ({
  provider,
  state,
  models: [],
  can_open: false,
  ...more
});
const running = (provider, ...models) => program(provider, 'ready', { models });

// A computer with its local programs, an Ori that downloads, and a clock that
// moves only when a test says so.
async function mountLocal({
  programs = [],
  cards = [],
  memory = '16 GB',
  suggested = SUGGESTED,
  download = { state: 'idle' },
  defaultModel = null
} = {}) {
  const state = {
    programs,
    cards,
    suggested,
    download,
    opened: true,
    fail: {},
    calls: [],
    hold: null
  };
  const answer = (body, ok = true, status = 500) => ({
    ok,
    status: ok ? 200 : status,
    json: async () => body
  });
  const fetchImpl = async (url, options = {}) => {
    const call = `${options.method || 'GET'} ${url}`;
    state.calls.push(call);
    const offer = {
      memory_known: !!memory,
      memory,
      suggested: state.suggested,
      download: state.download
    };
    if (state.hold && call === state.hold.call) await state.hold.held;
    if (state.fail[call]) return answer({}, false);
    if (url === LOCAL) return answer(offer);
    if (call === `POST ${LOCAL}/opened`) {
      if (state.newer !== undefined) state.suggested = state.newer;
      return answer({ ...offer, suggested: state.suggested });
    }
    if (url === `${LOCAL}/programs`) return answer({ programs: state.programs });
    if (url === `${LOCAL}/open-ollama`) return answer({ opened: state.opened });
    if (url.startsWith(`${LOCAL}/download`)) {
      if (options.method === 'POST') {
        // As Ori does: it goes on with what was stopped, or starts what it
        // suggests, and only when the page named that one.
        const shown = new URL(url, 'http://ori').searchParams.get('shown');
        const kept = ['stopped', 'failed'].includes(state.download.state) && state.download.model;
        if (!shown || ![kept, state.suggested?.name].includes(shown)) return answer({}, false, 409);
        state.download = {
          state: 'downloading',
          model: shown,
          completed: state.download.completed || 0,
          total: state.download.total || 0
        };
      }
      if (options.method === 'DELETE') state.download = { ...state.download, state: 'stopped' };
      return answer(state.download);
    }
    if (url === '/api/settings/system-model' && defaultModel) return answer(defaultModel);
    if (url === '/api/providers')
      return answer({
        providers: [
          ...state.cards.map(name => ({ name, available: true })),
          ...state.programs.map(({ provider, state: now, models }) => ({
            name: provider,
            available: true,
            ready: now === 'ready' && !state.hidden,
            models
          }))
        ]
      });
    const provider = new URL(url, 'http://ori').searchParams.get('provider');
    const local = state.programs.find(item => item.provider === provider);
    if (url.startsWith('/api/settings/available-models'))
      return answer({ available: true, models: local ? local.models : ['cloud-model'] });
    return answer({}, false);
  };
  const waiting = new Map();
  let ids = 0;
  const timers = {
    setTimeout: run => (waiting.set(++ids, run), ids),
    clearTimeout: id => waiting.delete(id)
  };
  const host = new FakeElement('div');
  const picker = createDefaultModelPicker({
    host,
    idPrefix: 'cr-model',
    fetchImpl,
    documentImpl: fakeDocument,
    timers
  });
  await picker.ready;
  await settle();
  return {
    host,
    picker,
    state,
    waiting,
    results: () => textOf(find(host, 'cr-model-local-results')),
    says: () => find(host, 'cr-model-local-status').textContent,
    async tick() {
      const due = [...waiting.values()];
      waiting.clear();
      due.forEach(run => run());
      await settle();
    },
    async open() {
      choose(host, 'local');
      await settle();
    },
    // What a press asked for. That the choice was opened is told apart.
    writes: () =>
      state.calls.filter(call => !call.startsWith('GET ') && call !== `POST ${LOCAL}/opened`),
    openings: () => state.calls.filter(call => call === `POST ${LOCAL}/opened`).length,
    finish(model = SUGGESTED.name) {
      state.programs = [running('ollama', model)];
      state.download = { state: 'done', model, completed: 4e9, total: 4e9 };
    }
  };
}

const NOTHING = [program('ollama', 'absent'), program('lmstudio', 'absent'), program('mlx_lm')];
const EMPTY = [program('ollama', 'empty'), program('lmstudio', 'absent'), program('mlx_lm')];

test('the local choice looks only when it is opened, and a look writes nothing', async () => {
  const t = await mountLocal({ programs: NOTHING });
  assert.ok(!t.state.calls.includes(`GET ${LOCAL}/programs`), 'nobody asked yet');
  const look = gate();
  t.state.hold = { call: `GET ${LOCAL}/programs`, held: look.held };
  choose(t.host, 'local');
  assert.match(t.says(), /^Looking for Ollama, LM Studio and MLX-LM/);
  assert.equal(t.picker.status().state, 'loading', 'a hire waits for the answer');
  look.open();
  await settle();
  assert.equal(t.picker.status().state, 'none');
  assert.match(t.says(), /None is running with a model yet\.$/);
  assert.match(t.results(), /It is not on this computer yet\. Get Ollama/);
  assert.match(t.results(), /Ori also works with LM Studio and MLX-LM\./);
  const get = find(t.host, 'cr-model-local-get');
  assert.equal(get.href, 'https://ollama.com/download');
  assert.equal(get.target, '_blank');
  await press(t.host, 'cr-model-local-look');
  assert.equal(t.state.calls.filter(call => call === `GET ${LOCAL}/programs`).length, 2);
  assert.deepEqual(t.writes(), []);
});

const NEWER = { name: 'better:7b', memory_gb: 12, download_gb: 5.5 };

test('only opening the choice tells Ori so, and what it suggests then is shown', async () => {
  const t = await mountLocal({ cards: ['openai'], programs: EMPTY });
  t.state.newer = NEWER;
  await press(t.host, 'cr-model-other');
  choose(t.host, 'have-key');
  await settle();
  assert.equal(t.openings(), 0, 'drawing the picker, or another choice, is no opening');
  await t.open();
  assert.equal(t.openings(), 1);
  assert.match(t.results(), /Ori suggests better:7b, a 5\.5 GB download\./);
  assert.deepEqual(t.writes(), [], 'and nothing is downloaded');
  await press(t.host, 'cr-model-local-look');
  assert.equal(t.openings(), 1, 'Look again is no opening');
  assert.match(t.results(), /better:7b/);
  await press(t.host, 'cr-model-local-download');
  assert.deepEqual(t.writes(), [`POST ${LOCAL}/download?shown=better%3A7b`]);
});

test('a suggestion that changed since it was shown is shown before it can start', async () => {
  const t = await mountLocal({ programs: EMPTY });
  await t.open();
  t.state.suggested = NEWER; // another picker was opened
  await press(t.host, 'cr-model-local-download');
  await settle();
  assert.equal(t.state.download.state, 'idle', 'nothing started');
  assert.match(t.says(), /^Your press started nothing: what Ori suggests here has changed\./);
  assert.match(t.results(), /Ori suggests better:7b, a 5\.5 GB download\./);
  await press(t.host, 'cr-model-local-download');
  assert.match(t.results(), /Downloading better:7b\./);
  assert.doesNotMatch(t.says(), /started nothing/, 'it did start now');
});

test('a refused press finds a model another page downloaded meanwhile', async () => {
  const t = await mountLocal({ programs: EMPTY });
  await t.open();
  t.finish();
  t.state.suggested = NEWER;
  await press(t.host, 'cr-model-local-download');
  await settle();
  assert.match(t.results(), /Use Ollama/);
  assert.doesNotMatch(t.results(), /no AI model yet/);
});

test('a refused press whose offer cannot be read again claims nothing new', async () => {
  const t = await mountLocal({ programs: EMPTY });
  await t.open();
  t.state.suggested = NEWER;
  t.state.fail[`GET ${LOCAL}`] = true;
  await press(t.host, 'cr-model-local-download');
  await settle();
  assert.equal(t.says(), 'Ori could not start the download. Try again.');
});

test('a download that failed leaves a way to the model suggested since', async () => {
  const t = await mountLocal({
    programs: EMPTY,
    download: { state: 'failed', model: 'gone:4b', completed: 0, total: 0, reason: 'other' }
  });
  t.state.newer = NEWER;
  await t.open();
  assert.equal(find(t.host, 'cr-model-local-download').textContent, 'Continue gone:4b');
  assert.match(t.results(), /Ori suggests better:7b now, a 5\.5 GB download\./);
  await press(t.host, 'cr-model-local-download-newer');
  assert.match(t.results(), /Downloading better:7b\./);
});

test('Continue goes on with the model that was stopped, whatever is suggested by then', async () => {
  const t = await mountLocal({ programs: EMPTY });
  await t.open();
  await press(t.host, 'cr-model-local-download');
  await press(t.host, 'cr-model-local-stop');
  t.state.newer = NEWER;
  choose(t.host, 'have-key');
  await t.open();
  assert.equal(t.state.suggested, NEWER);
  assert.equal(find(t.host, 'cr-model-local-download').textContent, 'Continue small:4b');
  await press(t.host, 'cr-model-local-download');
  assert.match(t.results(), /Downloading small:4b\./);
});

test('newer suggestions with none for this computer leave nothing to download', async () => {
  const t = await mountLocal({ programs: EMPTY });
  t.state.newer = null;
  await t.open();
  assert.equal(find(t.host, 'cr-model-local-download'), null);
  assert.match(find(t.host, 'cr-model-local-not-offered').textContent, /it has 16 GB of memory/);
});

test('a running program is one press, with the model chosen there', async () => {
  const t = await mountLocal({ cards: ['openai'], programs: [running('lmstudio', 'a', 'b')] });
  await press(t.host, 'cr-model-other');
  await t.open();
  assert.equal(t.says(), 'Ori found LM Studio running.');
  assert.match(t.results(), /LM Studio is running on this computer with 2 models\./);
  find(t.host, 'cr-model-local-model-lmstudio').value = 'b';
  await press(t.host, 'cr-model-local-use-lmstudio');
  assert.deepEqual([t.picker.selection().provider, t.picker.selection().model], ['lmstudio', 'b']);
  assert.equal(find(t.host, 'cr-model-connect').hidden, true, 'back at the cards');
  assert.equal(focusedId(), 'cr-model');
  assert.deepEqual(t.writes(), [], 'Hire and Save are what save it');
});

test('a program that closes before the press is said to have', async () => {
  const t = await mountLocal({ cards: ['openai'], programs: [running('lmstudio', 'a')] });
  await press(t.host, 'cr-model-other');
  await t.open();
  t.state.programs = [program('lmstudio', 'closed', { can_open: true })];
  await press(t.host, 'cr-model-local-use-lmstudio');
  assert.match(t.says(), /^LM Studio is not running with a model any more\./);
  assert.match(t.results(), /its local server is off\. Turn the server on in LM Studio/);
  assert.equal(find(t.host, 'cr-model-local-use-lmstudio'), null);
  assert.equal(t.picker.selection().provider, 'openai');
  assert.equal(focusedId(), 'cr-model-local-look');
});

test('a press that answers after going back moves nothing', async () => {
  const t = await mountLocal({ cards: ['openai'], programs: [running('lmstudio', 'a')] });
  await press(t.host, 'cr-model-other');
  await t.open();
  const look = gate();
  t.state.hold = { call: `GET ${LOCAL}/programs`, held: look.held };
  await press(t.host, 'cr-model-local-use-lmstudio');
  await press(t.host, 'cr-model-back');
  look.open();
  await settle();
  assert.equal(t.picker.selection().provider, 'openai');
  assert.match(lead(t.host), /Connected to LM Studio, on this computer\./);
});

test('a failed look says so and leaves the choice to look again', async () => {
  const t = await mountLocal({ programs: NOTHING });
  t.state.fail[`GET ${LOCAL}/programs`] = true;
  await t.open();
  assert.match(t.says(), /^Ori could not look right now\./);
  assert.equal(t.picker.status().state, 'none');
  t.state.fail = {};
  await press(t.host, 'cr-model-local-look');
  assert.match(t.results(), /Get Ollama/);
});

test('under the memory line the choice is not there, and one sentence says why', async () => {
  const under = { memory: '4 GB', suggested: null };
  const none = await mountLocal({ ...under, programs: NOTHING });
  assert.equal(find(none.host, 'cr-model-choice-local').parent.parent.hidden, true);
  const why = find(none.host, 'cr-model-local-not-offered');
  assert.equal(why.hidden, false);
  assert.match(why.textContent, /^Local models are not offered .* it has 4 GB of memory/);

  // With a program that runs a model it is there, with no walk for Ollama.
  const some = await mountLocal({
    ...under,
    programs: [program('ollama', 'empty'), running('lmstudio', 'a')]
  });
  await press(some.host, 'cr-model-other');
  assert.equal(find(some.host, 'cr-model-choice-local').parent.parent.hidden, false);
  assert.equal(find(some.host, 'cr-model-local-not-offered').hidden, true);
  await some.open();
  assert.ok(find(some.host, 'cr-model-local-use-lmstudio'));
  assert.equal(find(some.host, 'cr-model-local-download'), null);
});

test('memory Ori could not read leaves the choice, and suggests no model', async () => {
  const t = await mountLocal({ memory: '', suggested: null, programs: EMPTY });
  assert.equal(find(t.host, 'cr-model-local-not-offered').hidden, true);
  await t.open();
  assert.match(t.results(), /Ori could not read how much memory this computer has/);
  assert.equal(find(t.host, 'cr-model-local-download'), null);
});

test('after Get Ollama Ori keeps looking, until it answers or is told to stop', async () => {
  const t = await mountLocal({ programs: NOTHING });
  await t.open();
  await press(t.host, 'cr-model-local-get');
  assert.match(t.results(), /Ori is looking for it and goes on by itself\. Stop looking/);
  await press(t.host, 'cr-model-local-stop-looking');
  assert.equal(t.waiting.size, 0);
  assert.match(t.results(), /Get Ollama/);
  await press(t.host, 'cr-model-local-get');
  await t.tick();
  assert.equal(t.waiting.size, 1, 'still looking');
  t.state.programs = EMPTY;
  await t.tick();
  assert.match(
    t.results(),
    /This computer has 16 GB of memory\. Ori suggests small:4b, a 4 GB download\./
  );
  assert.equal(t.waiting.size, 0);
});

test('whatever repeats ends when the picker leaves the page', async () => {
  const waits = await mountLocal({ programs: NOTHING });
  await waits.open();
  await press(waits.host, 'cr-model-local-get');
  waits.picker.element.isConnected = false;
  await waits.tick();
  assert.equal(waits.waiting.size, 0);

  const loads = await mountLocal({ programs: EMPTY });
  await loads.open();
  await press(loads.host, 'cr-model-local-download');
  assert.equal(loads.waiting.size, 1);
  loads.picker.element.isConnected = false;
  await loads.tick();
  assert.equal(loads.waiting.size, 0);
});

test('Open Ollama says when it was not opened, and keeps the button', async () => {
  const closed = [program('ollama', 'closed', { can_open: true })];
  const t = await mountLocal({ programs: closed });
  await t.open();
  t.state.opened = false;
  await press(t.host, 'cr-model-local-open');
  assert.match(t.results(), /may not open apps\. Open Ollama yourself/);
  assert.ok(find(t.host, 'cr-model-local-open'));
  t.state.fail[`POST ${LOCAL}/open-ollama`] = true;
  await press(t.host, 'cr-model-local-open');
  assert.match(t.results(), /Ori could not open Ollama\./);
  t.state.fail = {};
  t.state.opened = true;
  await press(t.host, 'cr-model-local-open');
  assert.match(t.results(), /Opening Ollama…/);
  t.state.programs = EMPTY;
  await t.tick();
  assert.ok(find(t.host, 'cr-model-local-download'));
});

test('a download shows its amount, stops, goes on, and ends on the selected card', async () => {
  const t = await mountLocal({ programs: EMPTY });
  await t.open();
  await press(t.host, 'cr-model-local-download');
  const status = t.picker.status();
  assert.deepEqual([status.state, status.downloading, status.modelLabel], ['none', true, '']);
  assert.equal(t.picker.selection(), null, 'no model can answer yet');
  t.state.download = { ...t.state.download, completed: 1.2e9, total: 4e9 };
  const heard = find(t.host, 'cr-model-heard').textContent;
  await t.tick();
  assert.match(t.results(), /1\.2 of 4\.0 GB/);
  assert.equal(find(t.host, 'cr-model-heard').textContent, heard, 'progress is not read aloud');

  await press(t.host, 'cr-model-local-stop');
  assert.match(t.results(), /Stopped at 1\.2 of 4\.0 GB\. Ollama keeps the parts that finished\./);
  assert.equal(t.waiting.size, 0);
  assert.equal(t.picker.status().downloading, undefined);
  await press(t.host, 'cr-model-local-download');
  assert.match(t.results(), /1\.2 of 4\.0 GB/);
  t.finish();
  await t.tick();
  await settle();
  assert.deepEqual(
    [t.picker.selection().provider, t.picker.selection().model],
    ['ollama', 'small:4b']
  );
  assert.equal(t.picker.status().thinksWith, 'small:4b in Ollama, on this computer');
  assert.deepEqual(t.writes(), [
    `POST ${LOCAL}/download?shown=small%3A4b`,
    `DELETE ${LOCAL}/download`,
    `POST ${LOCAL}/download?shown=small%3A4b`
  ]);
});

test('a finished download leaves the focus where someone is typing', async () => {
  const t = await mountLocal({ programs: EMPTY });
  await t.open();
  await press(t.host, 'cr-model-local-download');
  const name = new FakeElement('input');
  name.id = 'name';
  name.focus();
  t.finish();
  await t.tick();
  await settle();
  assert.equal(t.picker.selection().provider, 'ollama');
  assert.equal(focusedId(), 'name');
});

test('a model that is there already is ready at the first look after the press', async () => {
  const t = await mountLocal({ programs: EMPTY });
  await t.open();
  // Ori answers "downloading" to every press, also when Ollama has it all.
  await press(t.host, 'cr-model-local-download');
  t.finish();
  await t.tick();
  assert.equal(t.picker.selection().model, 'small:4b');
});

test('a choice that is open again when its download ends offers the model', async () => {
  const t = await mountLocal({ cards: ['openai'], programs: EMPTY });
  await press(t.host, 'cr-model-other');
  await t.open();
  await press(t.host, 'cr-model-local-download');
  await press(t.host, 'cr-model-back');
  await press(t.host, 'cr-model-other');
  await t.open();
  t.finish();
  await t.tick();
  await settle();
  assert.doesNotMatch(t.results(), /no AI model yet/);
  assert.equal(find(t.host, 'cr-model-local-download'), null);
  assert.match(t.results(), /Use Ollama/);
});

test('an Ollama that opens after going back starts no looking and says nothing', async () => {
  const t = await mountLocal({
    cards: ['openai'],
    programs: [program('ollama', 'closed', { can_open: true })]
  });
  await press(t.host, 'cr-model-other');
  await t.open();
  let release;
  t.state.hold = {
    call: `POST ${LOCAL}/open-ollama`,
    held: new Promise(done => (release = done))
  };
  await press(t.host, 'cr-model-local-open');
  await press(t.host, 'cr-model-back');
  release();
  await settle();
  assert.equal(t.waiting.size, 0);
  assert.doesNotMatch(textOf(t.host), /Opening Ollama/);
});

test('an Ollama that is too old for the model says to update it', async () => {
  const t = await mountLocal({
    programs: EMPTY,
    download: { state: 'failed', model: 'small:4b', completed: 0, total: 0, reason: 'ollama_old' }
  });
  await t.open();
  assert.match(t.results(), /needs a newer Ollama\. Update Ollama/);
});

test('a download that ends after going back adds a card and moves nothing', async () => {
  const t = await mountLocal({ cards: ['openai'], programs: EMPTY });
  await press(t.host, 'cr-model-other');
  await t.open();
  await press(t.host, 'cr-model-local-download');
  await press(t.host, 'cr-model-back');
  t.finish();
  await t.tick();
  await settle();
  assert.equal(t.picker.selection().provider, 'openai');
  assert.deepEqual(cards(t.host), ['Your OpenAI API key', 'Ollama, on this computer']);
  assert.match(lead(t.host), /small:4b is downloaded\./);
});

test('a download that ends while a key is pasted leaves the key', async () => {
  const t = await mountLocal({ programs: EMPTY });
  await t.open();
  await press(t.host, 'cr-model-local-download');
  choose(t.host, 'have-key');
  find(t.host, 'cr-model-key-openai').value = 'sk-half';
  t.finish();
  await t.tick();
  await settle();
  assert.equal(find(t.host, 'cr-model-key-openai').value, 'sk-half');
  assert.equal(find(t.host, 'cr-model-connect').hidden, false);
  assert.equal(t.picker.selection().provider, 'ollama', 'the only AI there is');
});

test('a failed download says why, keeps the amount and selects nothing', async () => {
  const words = {
    network: /could not reach its library/,
    no_space: /not enough room on this computer’s disk/,
    ollama_closed: /Ollama stopped answering/,
    other: /ended before it was done/
  };
  for (const [reason, said] of Object.entries(words)) {
    const t = await mountLocal({ programs: EMPTY });
    await t.open();
    await press(t.host, 'cr-model-local-download');
    t.state.download = {
      state: 'failed',
      reason,
      model: 'small:4b',
      completed: 1e9,
      total: 4e9
    };
    if (reason === 'ollama_closed')
      t.state.programs = [program('ollama', 'closed', { can_open: true })];
    await t.tick();
    await settle();
    assert.match(t.results(), said);
    assert.match(t.results(), /It got to 1\.0 of 4\.0 GB/);
    assert.equal(find(t.host, 'cr-model-local-download').textContent, 'Continue');
    assert.equal(!!find(t.host, 'cr-model-local-open'), reason === 'ollama_closed');
    assert.equal(t.picker.selection(), null);
    assert.match(find(t.host, 'cr-model-heard').textContent, said, 'heard once');
  }
});

test('Ori started again claims no progress, and one that is gone says so', async () => {
  const again = await mountLocal({ programs: EMPTY });
  await again.open();
  await press(again.host, 'cr-model-local-download');
  again.state.download = { state: 'idle' };
  await again.tick();
  await settle();
  assert.equal(find(again.host, 'cr-model-local-download').textContent, 'Download small:4b');

  const gone = await mountLocal({ programs: EMPTY });
  await gone.open();
  await press(gone.host, 'cr-model-local-download');
  gone.state.fail[`GET ${LOCAL}/download`] = true;
  for (let i = 0; i < 4; i += 1) await gone.tick();
  assert.match(gone.results(), /Ori stopped answering/);
  assert.equal(gone.waiting.size, 0);
});

test('a stop Ori did not take is not called stopped', async () => {
  const t = await mountLocal({ programs: EMPTY });
  await t.open();
  await press(t.host, 'cr-model-local-download');
  t.state.fail[`DELETE ${LOCAL}/download`] = true;
  await press(t.host, 'cr-model-local-stop');
  assert.match(t.results(), /Downloading small:4b\./);
  assert.equal(t.picker.status().downloading, true);
  assert.equal(t.waiting.size, 1, 'and it is still followed');
});

test('a picker opened during a download shows it and can stop it', async () => {
  const t = await mountLocal({
    programs: EMPTY,
    download: { state: 'downloading', model: 'small:4b', completed: 2e9, total: 4e9 }
  });
  assert.equal(find(t.host, 'cr-model-choice-local').checked, true);
  assert.match(t.results(), /2\.0 of 4\.0 GB Stop/);
  assert.ok(!t.state.calls.includes(`GET ${LOCAL}/programs`), 'showing it is not a look');
  await press(t.host, 'cr-model-local-stop');
  assert.deepEqual(t.writes(), [`DELETE ${LOCAL}/download`]);
  assert.match(t.results(), /Continue/);

  // Beside AIs that are set up, the cards stay.
  const beside = await mountLocal({
    cards: ['openai'],
    programs: EMPTY,
    download: { state: 'downloading', model: 'small:4b', completed: 2e9, total: 4e9 }
  });
  assert.equal(find(beside.host, 'cr-model-connect').hidden, true);
  assert.equal(beside.picker.status().state, 'ready');
});
