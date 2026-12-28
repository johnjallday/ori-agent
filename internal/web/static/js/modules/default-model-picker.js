/*
 * default-model-picker.js — which AI Ori thinks with: a card for each one that
 * is already set up, its models, and for Codex a reasoning level.
 *
 * The Mission 01 hire preset uses it to ask which AI the assistant thinks
 * with, and the Today banner uses it to choose a model for an assistant hired
 * without one. Either way the answer becomes Settings → Default model; this
 * module only collects it. The caller saves it (the hire request, or
 * POST /api/settings/system-model) and emits systemModel:changed.
 *
 * The AIs come from GET /api/providers (only those available on this server),
 * models from GET /api/settings/available-models. The Default model already in
 * place is preselected; without one a plan comes first, then an API key, then
 * a local program, with the model marked recommended.
 *
 * The roster controller is a classic script, so createDefaultModelPicker is
 * also published on window.OriDefaultModelPicker at the end of this file.
 */
import { createLocalChoice, LOCAL_CHOICE_DETAIL, LOCAL_CHOICE_TITLE } from './local-ai-choice.js';

// The local programs, by the names their makers give them.
const LOCAL_LABELS = Object.freeze({ ollama: 'Ollama', lmstudio: 'LM Studio', mlx_lm: 'MLX-LM' });
export const LOCAL_PROVIDERS = Object.freeze(Object.keys(LOCAL_LABELS));

// Codex's reasoning levels, in the order Settings lists them.
export const REASONING_LEVELS = Object.freeze([
  { value: 'medium', label: 'Medium (Recommended)' },
  { value: 'high', label: 'High' },
  { value: 'low', label: 'Low' },
  { value: 'xhigh', label: 'XHigh (Deepest)' }
]);
export const DEFAULT_REASONING_EFFORT = 'medium';
const REASONING_VALUES = new Set(REASONING_LEVELS.map(level => level.value));

export const OTHER_LABEL = 'Set up something else';
export const BACK_LABEL = 'Back to what is already set up';
const OTHER_OPENED_TEXT = 'The other ways to connect an AI are shown.';
export const LOADING_AIS_TEXT = 'Looking for an AI that is already set up…';
export const LOADING_MODELS_TEXT = 'Loading models…';
export const CONNECT_NOTE_TEXT =
  'Saving a key stores it in Ori’s settings now. Nothing else happens until you press the button below.';
export const KEY_SAVED_TEXT = 'Key saved.';
// The cloud providers a key can connect: the field POST /api/api-key expects,
// the name GET /api/providers gives it, and the company's own pages for keys
// and prices. The addresses are fixed here and never built from input.
export const API_KEY_TABS = Object.freeze([
  {
    name: 'openai',
    provider: 'openai',
    label: 'OpenAI',
    field: 'openai_api_key',
    placeholder: 'sk-…',
    keysURL: 'https://platform.openai.com/api-keys',
    pricingURL: 'https://openai.com/api/pricing/'
  },
  {
    name: 'anthropic',
    provider: 'claude',
    label: 'Anthropic',
    field: 'anthropic_api_key',
    placeholder: 'sk-ant-…',
    keysURL: 'https://platform.claude.com/settings/keys',
    pricingURL: 'https://platform.claude.com/docs/en/about-claude/pricing'
  },
  {
    name: 'gemini',
    provider: 'gemini',
    label: 'Gemini',
    field: 'gemini_api_key',
    placeholder: 'Google AI Studio API key…',
    keysURL: 'https://aistudio.google.com/apikey',
    pricingURL: 'https://ai.google.dev/gemini-api/docs/pricing'
  }
]);
// The tools that run on a plan the person already pays for, by the name GET
// /api/settings/plan-tools gives them. Addresses and commands are the
// companies' own, fixed here and never built from input. Both installers put
// the tool in ~/.local/bin, which a Terminal that was open before does not
// search yet, so the sign-in command names that folder.
export const PLAN_TOOLS = Object.freeze([
  {
    provider: 'codex',
    plan: 'ChatGPT',
    company: 'OpenAI',
    tool: 'Codex',
    install: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    signIn: 'PATH=~/.local/bin:$PATH codex login',
    pageURL: 'https://learn.chatgpt.com/docs/codex/cli'
  },
  {
    provider: 'claude_code',
    plan: 'Claude',
    company: 'Anthropic',
    tool: 'Claude Code',
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    signIn: 'PATH=~/.local/bin:$PATH claude auth login',
    pageURL: 'https://code.claude.com/docs/en/setup'
  }
]);
const PLAN_STATES = new Set(['found', 'not_installed', 'not_signed_in', 'unreadable', 'api_key']);
const PLAN_LOOKING_TEXT = 'Looking for Codex and Claude Code…';
const PLAN_NEXT_TEXT = 'Follow the steps for the plan you have, then look again.';
const PLAN_FAILED_TEXT =
  'Ori could not look right now. You can look again, or connect an AI later.';
const PROVIDERS_ERROR_TEXT = 'Ori could not load the AI providers. Reload the page to try again.';
const MODELS_ERROR_TEXT =
  'Ori could not load the models for this AI. Reload the page to try again.';
const NO_MODELS_TEXT = 'This AI has no models available right now.';

// The order of the cards and of the first pick, when no Default model says
// otherwise: the plan someone already pays for, a key they gave Ori, then a
// local program. An AI the tables here do not know comes last.
const KIND_ORDER = ['plan', 'key', 'local', 'other'];

// describeAI says what one AI from GET /api/providers is, in plain words:
//
//   kind    'plan' | 'key' | 'local' | 'other'
//   title   its card's title
//   detail  what it is and who bills for it, never an amount or a time
//   phrase  the same AI inside a sentence
export function describeAI(provider = {}, name = 'your assistant') {
  const plan = PLAN_TOOLS.find(tool => tool.provider === provider.name);
  if (plan)
    return {
      kind: 'plan',
      title: `Your ${plan.plan} plan`,
      detail: `${plan.tool} is signed in on this computer. No key, and Ori adds no fee.`,
      phrase: `your ${plan.plan} plan`
    };
  const key = API_KEY_TABS.find(tab => tab.provider === provider.name);
  if (key)
    return {
      kind: 'key',
      title: `Your ${key.label} API key`,
      detail: `Ori already has it. ${key.label} bills you for what ${name} uses.`,
      phrase: `your ${key.label} API key`
    };
  const local = LOCAL_LABELS[provider.name];
  if (local) {
    const count = Array.isArray(provider.models) ? provider.models.length : 0;
    const running = count
      ? `Running with ${count} model${count === 1 ? '' : 's'}.`
      : 'Running on this computer.';
    const now = provider.ready === false ? 'Not running with a model right now.' : running;
    return {
      kind: 'local',
      title: `${local}, on this computer`,
      detail: `${now} ${LOCAL_CHOICE_DETAIL}`,
      phrase: local
    };
  }
  const label = provider.display_name || provider.name || '';
  return { kind: 'other', title: label, detail: 'Already connected to Ori.', phrase: label };
}

function inOrder(providers) {
  const rank = provider => KIND_ORDER.indexOf(describeAI(provider).kind);
  return [...providers].sort((a, b) => rank(a) - rank(b));
}

function reasoningFor(provider, effort) {
  if (provider !== 'codex') return '';
  const value = String(effort || '')
    .trim()
    .toLowerCase();
  return REASONING_VALUES.has(value) ? value : DEFAULT_REASONING_EFFORT;
}

// normalizeModelOptions accepts the server's model_options (preferred) or its
// plain models list, and returns { id, label, description, recommended }.
export function normalizeModelOptions(rawModelOptions, fallbackModels) {
  if (Array.isArray(rawModelOptions) && rawModelOptions.length > 0) {
    return rawModelOptions
      .filter(option => option && typeof option.id === 'string' && option.id.length > 0)
      .map(option => ({
        id: option.id,
        label:
          typeof option.label === 'string' && option.label.length > 0 ? option.label : option.id,
        description: typeof option.description === 'string' ? option.description : '',
        recommended: Boolean(option.recommended)
      }));
  }
  const models = Array.isArray(fallbackModels) ? fallbackModels : [];
  return models
    .filter(model => typeof model === 'string' && model.length > 0)
    .map(model => ({
      id: model,
      label: model,
      description: '',
      recommended: model.includes('haiku') || model.includes('4o-mini')
    }));
}

export function formatModelOptionText(modelOption) {
  const recommended = modelOption.recommended ? ' (Recommended)' : '';
  if (modelOption.description) {
    return `${modelOption.label}${recommended} — ${modelOption.description}`;
  }
  return `${modelOption.label}${recommended}`;
}

// chooseProvider picks the AI to start from: the one already in place when it
// is still available, else a plan, then a key, then a local program.
export function chooseProvider(available = [], initialProvider = '') {
  if (initialProvider && available.some(provider => provider.name === initialProvider))
    return initialProvider;
  return inOrder(available)[0]?.name || '';
}

// chooseModel picks the model to start from: the one already in place, else
// the recommended one, else the first.
export function chooseModel(options = [], initialModel = '') {
  if (initialModel && options.some(option => option.id === initialModel)) return initialModel;
  const recommended = options.find(option => option.recommended);
  return (recommended || options[0] || {}).id || '';
}

async function getJSON(fetchImpl, url) {
  const response = await fetchImpl(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

// createDefaultModelPicker renders the picker into host and starts loading.
//
//   host        the element the picker fills (its children are replaced)
//   idPrefix    ids: <prefix>-ais, <prefix>-ai-<provider>, <prefix> (the
//               Model list), <prefix>-reasoning
//   initial     { provider, model, reasoning_effort } already in place, or null
//   assistantName  who the connection text is about; "your assistant" if none
//   onChange    called with selection() after every change, loads included
//
// It returns { ready, selection, status, setName, reload, focus }. ready settles
// after the first load; focus() goes to the first control there is, and answers
// whether there was one. selection() is { provider, model, reasoning_effort } or null
// while loading or when nothing usable is chosen. status() says which of those
// it is: a caller must not read "still loading" or "could not load" as "no AI".
//
// With an AI set up, "Set up something else" shows the ways to connect in
// place of the cards. The AI that was selected stays selected, so both answers
// keep naming it and a hire or a save still uses it: a press must never hire
// with no model by accident. While something is being connected from there both
// say "loading", because the answer is about to change.
//
//   { state, modelLabel, defaultModel, downloading }
//   state        'loading' | 'failed' | 'none' (no provider) | 'no-models'
//                (this provider lists none) | 'ready' (selection() is set)
//   modelLabel   the chosen model as the picker names it
//   provider, approvedMemoryAllowed   ready only, for display, never a permission change
//   ai           the chosen AI inside a sentence, as its card names it
//   thinksWith   what the assistant would think with, naming that AI
//   notRunning   the chosen local program, when it is not running
//   defaultModel { provider, model } already set in Ori, or null
//   downloading  a model for this computer is on its way. It is no AI yet and
//                nothing to wait for: state says what holds without it
export function createDefaultModelPicker({
  host,
  idPrefix = 'default-model',
  fetchImpl = globalThis.fetch,
  initial = null,
  assistantName = '',
  onChange = () => {},
  documentImpl = globalThis.document,
  timers = globalThis
} = {}) {
  const doc = documentImpl;
  const state = {
    loading: true,
    providers: [],
    provider: '',
    models: [],
    model: '',
    approvedMemoryAllowed: undefined,
    reasoning: reasoningFor(initial?.provider, initial?.reasoning_effort),
    message: '',
    failed: false,
    modelsFailed: false,
    // A key is being saved: until that ends, nobody knows if there is an AI.
    savingKey: false,
    // The list of AIs is being read. The cards on screen stay, and one pressed
    // meanwhile is what the person wants when the new list is here.
    listing: false,
    pressed: '',
    // The ways to connect are open beside AIs that are already set up.
    choosing: false,
    // The same while Ori looks for a signed-in tool, or connects one.
    looking: false,
    // What connecting left to say, until another provider is chosen.
    notice: '',
    // The provider the notice is about, when it holds for that one only.
    noticeFor: '',
    // The tool being connected, so a key is not saved over it half way.
    connecting: '',
    defaultModel: initial?.provider && initial?.model ? { ...initial } : null
  };
  let who = String(assistantName || '').trim();
  const named = [];
  // The AI to start from, and the model each one goes back to: the Default
  // model on its own AI, and elsewhere what was chosen there.
  let initialProvider = String(initial?.provider || '').trim();
  const keptModels = new Map();
  if (initialProvider && initial?.model)
    keptModels.set(initialProvider, String(initial.model).trim());
  let generation = 0;
  let listReads = 0;
  // Which opening of the choices this is. What is connected from one opening
  // must not close, or write into, the next.
  let opening = 0;
  let connectingFrom = 0;
  // The opening a download on this computer was last pressed in.
  let downloadFrom = 0;

  const el = (tag, className = '') => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    return node;
  };
  const field = (id, labelText) => {
    const wrap = el('div', 'mb-3 default-model-picker__field');
    const label = el('label', 'form-label');
    label.setAttribute('for', id);
    label.textContent = labelText;
    const select = el('select', 'form-select modern-input');
    select.id = id;
    wrap.appendChild(label);
    wrap.appendChild(select);
    return { wrap, select };
  };
  const fillSelect = (select, options) => {
    select.replaceChildren();
    options.forEach(({ value, text }) => {
      const option = el('option');
      option.value = value;
      option.textContent = text;
      select.appendChild(option);
    });
  };

  const root = el('div', 'default-model-picker');
  const found = buildFound();
  const modelField = field(idPrefix, 'Model');
  const reasoningField = field(`${idPrefix}-reasoning`, 'Reasoning level');
  const status = el('p', 'form-helper default-model-picker__status');
  status.id = `${idPrefix}-status`;
  status.setAttribute('role', 'status');
  const connection = buildConnectionPanel();
  const other = linkButton(`${idPrefix}-other`, OTHER_LABEL, openChoices);
  // Heard and not seen: what opened, and what connecting did.
  const heard = el('p', 'visually-hidden');
  heard.id = `${idPrefix}-heard`;
  heard.setAttribute('role', 'status');
  root.appendChild(heard);
  root.appendChild(connection.panel);
  root.appendChild(found.part);
  root.appendChild(modelField.wrap);
  root.appendChild(reasoningField.wrap);
  root.appendChild(status);
  root.appendChild(other);
  if (host) host.replaceChildren(root);

  // Text that names the assistant. setName fills it in again as the name is
  // typed, so nothing is rebuilt and nobody loses their place.
  function namedText(tag, className, write) {
    const node = el(tag, className);
    const fill = () => {
      node.textContent = write(who || 'your assistant');
    };
    named.push(fill);
    fill();
    return node;
  }

  function providerNamed(name) {
    return state.providers.find(provider => provider.name === name);
  }

  // What is already set up: one card in words, or a choice of cards. The nodes
  // stay while the same AIs are there, so nobody loses their place.
  function buildFound() {
    const part = el('div', 'default-model-picker__found');
    part.id = `${idPrefix}-found`;
    const lead = el('p', 'default-model-picker__lead');
    lead.id = `${idPrefix}-found-lead`;
    const group = el('div', 'default-model-picker__choices');
    group.id = `${idPrefix}-ais`;
    part.appendChild(lead);
    part.appendChild(group);
    let cards = [];
    let drawn = '';

    const drawCard = (name, many) => {
      const wrap = el('div');
      const label = el(many ? 'label' : 'div', 'default-model-picker__choice-label');
      const card = { name, wrap, radio: null, title: el('strong'), detail: el('small') };
      if (many) {
        card.radio = el('input', 'form-check-input');
        card.radio.type = 'radio';
        card.radio.name = `${idPrefix}-ai`;
        card.radio.id = `${idPrefix}-ai-${name}`;
        card.radio.value = name;
        card.radio.addEventListener('change', () => pickAI(name));
        label.setAttribute('for', card.radio.id);
        label.appendChild(card.radio);
      } else {
        wrap.id = `${idPrefix}-ai-${name}`;
        const tick = el('span', 'default-model-picker__tick');
        tick.setAttribute('aria-hidden', 'true');
        tick.textContent = '✓';
        label.appendChild(tick);
      }
      const text = el('span', 'default-model-picker__choice-text');
      text.appendChild(card.title);
      text.appendChild(card.detail);
      label.appendChild(text);
      wrap.appendChild(label);
      return card;
    };
    // Answers whether a card that is gone now held the focus.
    const draw = many => {
      const held = cards.some(card => card.radio && card.radio === doc.activeElement);
      cards = state.providers.map(({ name }) => drawCard(name, many));
      group.replaceChildren(...cards.map(card => card.wrap));
      // One AI is a statement; only several are a choice.
      group.setAttribute('role', many ? 'radiogroup' : 'group');
      group.setAttribute('aria-labelledby', lead.id);
      return held;
    };

    const leadText = () => {
      const count = state.providers.length;
      const said = shownNotice();
      if (!count) return LOADING_AIS_TEXT;
      if (count > 1)
        return `${said || `Ori found ${count} AIs already set up on this computer.`} Choose the one ${who || 'your assistant'} thinks with.`;
      if (said) return said;
      // Said only once it is true: its models may not load, or there are none.
      const can = selection() ? ` ${who || 'Your assistant'} can think straight away.` : '';
      return `Ori found an AI already set up on this computer.${can}`;
    };

    return {
      part,
      paint() {
        const many = state.providers.length > 1;
        const key = JSON.stringify(state.providers.map(provider => provider.name));
        const held = key !== drawn && draw(many);
        drawn = key;
        lead.textContent = leadText();
        cards.forEach(card => {
          const on = card.name === state.provider;
          const words = describeAI(providerNamed(card.name), who || 'your assistant');
          card.title.textContent = words.title;
          card.detail.textContent = words.detail;
          card.wrap.className = `default-model-picker__choice${on ? ' is-chosen' : ''}`;
          if (card.radio) card.radio.checked = on;
        });
        if (held) focusCard();
      },
      checked: () => cards.find(card => card.radio?.checked)?.radio || null
    };
  }

  // One press on a card switches to it.
  function pickAI(name) {
    if (!name || name === state.provider) return;
    state.provider = name;
    state.notice = '';
    if (state.listing) {
      state.pressed = name;
      state.models = [];
      state.model = '';
      changed();
      return;
    }
    void loadModels(name);
  }

  function focusCard() {
    const model = modelField.select.disabled ? null : modelField.select;
    const target = found.checked() || model || (other.hidden ? null : other);
    target?.focus?.();
    return !!target;
  }

  function linkButton(id, text, onPress) {
    const button = el('button', 'default-model-picker__link');
    button.type = 'button';
    button.id = id;
    button.textContent = text;
    button.addEventListener('click', onPress);
    return button;
  }

  // Shows the ways to connect in place of the cards. It starts nothing.
  function openChoices() {
    opening += 1;
    state.choosing = true;
    state.notice = '';
    connection.reset();
    changed();
    heard.textContent = OTHER_OPENED_TEXT;
    connection.focus();
  }

  // Back to the cards, with the same one selected. What is being connected
  // meanwhile goes on, and gets its card without taking the selection.
  function closeChoices() {
    state.choosing = false;
    if (state.listing) state.pressed = state.provider;
    connection.reset();
    heard.textContent = '';
    changed();
    focusCard();
    void recheck();
  }

  // Whether something is being connected that the selection will move to.
  function moving() {
    return Boolean((state.savingKey || state.connecting) && !leftSince(connectingFrom));
  }

  // The person went back to the cards after that opening of the choices, and
  // may have opened them again since.
  function leftSince(from) {
    return state.providers.length > 0 && (!state.choosing || from !== opening);
  }

  // The no-provider state: nothing is connected, so the selects have nothing
  // to offer. It asks one question with a choice for each way to connect, and
  // chooses none of them. Another way to connect is another entry in choices.
  function buildConnectionPanel() {
    const panel = el('div', 'default-model-picker__connect');
    panel.id = `${idPrefix}-connect`;
    panel.hidden = true;
    const back = linkButton(`${idPrefix}-back`, BACK_LABEL, closeChoices);
    const still = el('p', 'default-model-picker__lead');
    still.id = `${idPrefix}-still`;
    const lead = namedText('p', 'form-helper', () =>
      state.choosing
        ? 'Choose how to connect another AI.'
        : `${who || 'Your assistant'} needs an AI to think with.`
    );
    lead.id = `${idPrefix}-connect-lead`;
    const group = el('div', 'default-model-picker__choices');
    group.id = `${idPrefix}-choices`;
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-labelledby', lead.id);
    // Says what a choice opened: the part itself is long, and only seen to appear.
    const opened = el('p', 'visually-hidden');
    opened.id = `${idPrefix}-choice-status`;
    opened.setAttribute('role', 'status');

    const keyEntry = buildKeyEntry();
    const plan = buildPlanEntry();
    const local = buildLocalEntry();
    const choices = [
      {
        id: 'have-key',
        title: 'Use an API key',
        detail: name => `Paste it, and ${name} can think straight away.`,
        opened: 'A place to paste your API key is shown below.',
        body: keyEntry.body
      },
      {
        id: 'no-key',
        title: 'Get an API key',
        detail: () => 'See what one is and where to get it. You can also connect later.',
        opened: 'What an API key is and how to get one is shown below.',
        body: buildKeyHelp()
      },
      {
        id: 'plan',
        title: 'Use my ChatGPT or Claude plan',
        detail: () => 'The plan you already pay for. No key is needed.',
        opened: 'Ori is looking for Codex and Claude Code. What it finds is shown below.',
        body: plan.body,
        open: plan.look
      },
      {
        id: 'local',
        title: LOCAL_CHOICE_TITLE,
        detail: () => LOCAL_CHOICE_DETAIL,
        opened: 'Ori is looking for programs that run AI here. What it finds is shown below.',
        body: local.body,
        open: local.open
      }
    ];
    const localChoice = choices[choices.length - 1];
    const chosen = () => choices.find(choice => choice.radio.checked);
    const show = next => {
      choices.forEach(choice => {
        const on = choice === next;
        choice.radio.checked = on;
        choice.wrap.className = `default-model-picker__choice${on ? ' is-chosen' : ''}`;
        choice.body.hidden = !on;
      });
      keyEntry.sayPageOpen('');
      opened.textContent = next ? next.opened : '';
    };
    choices.forEach(choice => {
      choice.wrap = el('div', 'default-model-picker__choice');
      const label = el('label', 'default-model-picker__choice-label');
      choice.radio = el('input', 'form-check-input');
      choice.radio.type = 'radio';
      choice.radio.name = `${idPrefix}-connect-choice`;
      choice.radio.id = `${idPrefix}-choice-${choice.id}`;
      choice.radio.value = choice.id;
      choice.radio.addEventListener('change', () => {
        show(choice);
        void choice.open?.();
      });
      label.setAttribute('for', choice.radio.id);
      const text = el('span', 'default-model-picker__choice-text');
      const title = el('strong');
      title.textContent = choice.title;
      text.appendChild(title);
      text.appendChild(namedText('small', '', choice.detail));
      label.appendChild(choice.radio);
      label.appendChild(text);
      choice.body.id = `${idPrefix}-choice-${choice.id}-body`;
      choice.wrap.appendChild(label);
      choice.wrap.appendChild(choice.body);
      group.appendChild(choice.wrap);
    });
    show(null);

    // Why there is no local choice, on a computer with too little memory.
    const notOffered = el('p', 'form-helper');
    notOffered.id = `${idPrefix}-local-not-offered`;
    [back, still, lead, group, opened, notOffered].forEach(node => panel.appendChild(node));
    return {
      panel,
      local,
      shown: () => chosen()?.id || '',
      reset() {
        show(null);
        keyEntry.clear();
        local.leave();
      },
      // beside is true while there are AIs set up to go back to. The
      // walkthrough reads data-beside: then the panel does not mean "no AI".
      paint(beside) {
        panel.setAttribute('data-beside', beside ? 'true' : 'false');
        back.hidden = !beside;
        still.hidden = !beside;
        const selected = describeAI(providerNamed(state.provider)).phrase;
        still.textContent = beside
          ? [
              shownNotice(),
              `Selected now: ${selected}. It stays selected until you connect something else.`
            ]
              .filter(Boolean)
              .join(' ')
          : '';
        const why = local.notOffered(
          state.providers.some(({ name, ready }) => LOCAL_LABELS[name] && ready !== false)
        );
        notOffered.textContent = why;
        notOffered.hidden = !why;
        // Once open it stays, with its way to look again.
        localChoice.wrap.hidden = chosen() !== localChoice && (!!why || !local.offerRead());
        named.forEach(fill => fill());
      },
      focus() {
        const radio = (chosen() || choices[0]).radio;
        (back.hidden ? radio : back).focus?.();
      },
      // The company's page is open: the place to paste its key opens here.
      paste(tab) {
        show(choices.find(choice => choice.id === 'have-key'));
        keyEntry.openFor(tab);
      },
      // Opens a choice without starting what choosing it starts.
      show: id => show(choices.find(choice => choice.id === id))
    };
  }

  // "Use an API key": a tab for each company, one field, and Save key. Saving
  // stores the key in Ori's settings and nothing else; Ori asks the company
  // about it first, and a key it refuses is not stored.
  function buildKeyEntry() {
    const body = el('div', 'default-model-picker__choice-body');
    const tabs = el('div', 'nav nav-tabs api-key-tabs mb-3');
    tabs.setAttribute('role', 'tablist');
    const alert = el('div', 'alert alert-danger py-2 mb-2');
    alert.id = `${idPrefix}-key-error`;
    alert.setAttribute('role', 'alert');
    alert.hidden = true;
    const pageOpen = el('p');
    pageOpen.id = `${idPrefix}-key-page`;
    pageOpen.hidden = true;
    // Both describe the field, so what is hidden must not keep its words.
    const sayPageOpen = text => {
      pageOpen.textContent = text;
      pageOpen.hidden = !text;
    };
    const quiet = () => {
      alert.textContent = '';
      alert.hidden = true;
    };
    const inputs = {};
    const tabButtons = {};
    let current = API_KEY_TABS[0];
    const select = tab => {
      current = tab;
      quiet();
      sayPageOpen('');
      API_KEY_TABS.forEach(({ name }) => {
        const active = name === tab.name;
        inputs[name].wrap.hidden = !active;
        tabButtons[name].className = active ? 'nav-link active' : 'nav-link';
        tabButtons[name].setAttribute('aria-selected', active ? 'true' : 'false');
      });
    };
    API_KEY_TABS.forEach(tab => {
      const button = el('button', 'nav-link');
      button.type = 'button';
      button.id = `${idPrefix}-tab-${tab.name}`;
      button.setAttribute('role', 'tab');
      button.textContent = tab.label;
      button.addEventListener('click', () => select(tab));
      tabs.appendChild(button);
      tabButtons[tab.name] = button;
      const wrap = el('div', 'mb-2');
      wrap.setAttribute('role', 'tabpanel');
      const input = el('input', 'form-control');
      input.type = 'password';
      input.id = `${idPrefix}-key-${tab.name}`;
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('spellcheck', 'false');
      input.setAttribute('placeholder', tab.placeholder);
      input.setAttribute('aria-label', `${tab.label} API key`);
      input.setAttribute('aria-describedby', `${pageOpen.id} ${alert.id}`);
      // Enter saves the key. It must not submit the form around the picker.
      // A company's link pressed with Enter moves the focus here while that key
      // is still down, so its repeats and its key press end here too.
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        if (!event.repeat) void saveKey();
      });
      input.addEventListener('keypress', event => {
        if (event.key === 'Enter') event.preventDefault();
      });
      wrap.appendChild(input);
      inputs[tab.name] = { wrap, input };
    });
    const save = el('button', 'btn btn-primary btn-sm');
    save.type = 'button';
    save.id = `${idPrefix}-save-key`;
    save.textContent = 'Save key';
    const note = el('p', 'form-helper');
    note.textContent = CONNECT_NOTE_TEXT;

    const clear = () => {
      quiet();
      API_KEY_TABS.forEach(({ name }) => {
        inputs[name].input.value = '';
      });
    };
    const refuse = (tab, text) => {
      alert.textContent = text;
      alert.hidden = false;
      // The person may be at another company by now; they keep their place.
      if (tab === current) inputs[tab.name].input.focus?.();
      alert.scrollIntoView?.({ block: 'nearest' });
    };
    async function saveKey() {
      if (state.savingKey) return;
      const tab = current;
      const key = String(inputs[tab.name].input.value || '').trim();
      quiet();
      if (!key) {
        refuse(tab, 'Enter an API key first.');
        return;
      }
      if (state.connecting) {
        refuse(tab, `Ori is still connecting ${state.connecting}. Save the key when it is done.`);
        return;
      }
      state.savingKey = true;
      const from = (connectingFrom = opening);
      save.disabled = true;
      save.textContent = 'Checking…';
      changed();
      let failure = '';
      let unchecked = false;
      try {
        const response = await fetchImpl('/api/api-key', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [tab.field]: key })
        });
        const answer = await response.json().catch(() => ({}));
        if (response.ok) unchecked = answer?.unchecked?.includes?.(tab.provider) === true;
        else if (answer?.code === 'key_refused')
          failure = `${tab.label} did not accept that key, so nothing was saved. Check it and try again.`;
        else if (answer?.code === 'key_needs_workspace')
          failure =
            'That Anthropic key needs a workspace ID, so nothing was saved. Save the ID in Settings first, then the key.';
        else failure = 'Ori could not save that key. Check it and try again.';
      } catch (_) {
        failure = 'Ori could not save that key. Try again.';
      }
      const stays = leftSince(from);
      // Whatever the answer, that key does not stay in the page, and a saved
      // one takes the rest with it. After a refusal a key pasted for another
      // company meanwhile is still there to save. Going back emptied them all,
      // so what is there after that was pasted since.
      if (failure && !stays) inputs[tab.name].input.value = '';
      else if (!stays) clear();
      state.savingKey = false;
      save.disabled = false;
      save.textContent = 'Save key';
      if (failure && stays) {
        tell(failure);
        return;
      }
      if (failure) {
        changed();
        refuse(tab, failure);
        return;
      }
      state.noticeFor = '';
      state.notice = unchecked
        ? `${KEY_SAVED_TEXT} Ori could not check it with ${tab.label} right now.`
        : KEY_SAVED_TEXT;
      if (stays) {
        await addCard();
        return;
      }
      // The company just connected is what they mean to use, even when the
      // Default model names a local AI that is not running.
      await loadProviders(tab.provider, from);
      if (state.choosing && from === opening) {
        state.choosing = false;
        connection.reset();
        changed();
      }
      arrived(from);
    }
    save.addEventListener('click', () => void saveKey());

    body.appendChild(tabs);
    body.appendChild(pageOpen);
    API_KEY_TABS.forEach(tab => body.appendChild(inputs[tab.name].wrap));
    [alert, save, note].forEach(node => body.appendChild(node));
    select(current);
    return {
      body,
      clear,
      sayPageOpen,
      openFor(tab) {
        select(tab);
        sayPageOpen(
          `${tab.label}’s page for keys is open in your browser: paste the key here when you have it.`
        );
        inputs[tab.name].input.focus?.();
      }
    };
  }

  // Says something about connecting above the cards, and aloud.
  function tell(text) {
    state.notice = text;
    state.noticeFor = '';
    changed();
    heard.textContent = text;
  }

  // Something was connected. The panel that held the focus is gone, and the
  // model is what comes next; someone who went back keeps their place.
  function arrived(from) {
    heard.textContent = state.notice;
    if (from === opening && !state.pressed && selection()) modelField.select.focus?.();
  }

  // Something was connected after the person went back. Its card comes, and
  // nothing else moves: not the selection, the focus or an open choice.
  async function addCard() {
    const notice = state.notice;
    tell(notice);
    if (!(await refresh()))
      tell(`${notice} Its card is not here yet: Ori could not read the list of AIs.`);
  }

  // A link to a company's own page, opened outside Ori.
  function link(href, text) {
    const node = el('a');
    node.href = href;
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    node.textContent = text;
    return node;
  }

  // "Use my ChatGPT or Claude plan": Ori looks for Codex and Claude Code
  // when this opens and when asked again, never by itself. A tool signed in on
  // a plan is one press away; for any other, the steps are words, commands to
  // copy and a link. Nothing here takes a password, and nothing is saved.
  function buildPlanEntry() {
    const body = el('div', 'default-model-picker__choice-body');
    const says = el('p');
    says.id = `${idPrefix}-plan-status`;
    says.setAttribute('role', 'status');
    const results = el('div', 'default-model-picker__plans');
    results.id = `${idPrefix}-plan-results`;
    const again = el('button', 'btn btn-outline-secondary btn-sm');
    again.type = 'button';
    again.id = `${idPrefix}-plan-look`;
    again.textContent = 'Look again';
    const cost = namedText(
      'p',
      'default-model-picker__plan-cost',
      name =>
        `What it costs: ${name} uses the plan you already pay for, within that plan’s own limits. Ori adds no fee and never asks for your password.`
    );
    let looked = false;

    // The buttons stay in place and keep the focus; a press while Ori is busy
    // does nothing.
    const busy = on => {
      state.looking = on;
      [again, ...pressable].forEach(button =>
        button.setAttribute('aria-disabled', on ? 'true' : 'false')
      );
    };
    let pressable = [];

    const paragraph = text => {
      const node = el('p');
      node.textContent = text;
      return node;
    };
    // A command to run in Terminal. Ori shows it and never runs it.
    const command = (text, what) => {
      const row = el('div', 'default-model-picker__command');
      const code = el('code');
      code.textContent = text;
      const copy = el('button', 'btn btn-outline-secondary btn-sm');
      copy.type = 'button';
      copy.textContent = 'Copy';
      copy.setAttribute('aria-label', `Copy the command to ${what}`);
      copy.addEventListener('click', async () => {
        try {
          await globalThis.navigator.clipboard.writeText(text);
          says.textContent = 'Command copied.';
        } catch (_) {
          says.textContent = 'Ori could not copy it. Select the command and copy it yourself.';
        }
      });
      row.appendChild(code);
      row.appendChild(copy);
      return row;
    };
    const signInStep = tool => command(tool.signIn, `sign in to ${tool.tool}`);
    const steps = {
      found(tool, row) {
        row.appendChild(paragraph(`${tool.tool} is on this computer and signed in.`));
        const use = el('button', 'btn btn-primary btn-sm');
        use.type = 'button';
        use.id = `${idPrefix}-plan-use-${tool.provider}`;
        use.textContent = `Use my ${tool.plan} plan`;
        use.addEventListener('click', () => void connect(tool));
        pressable.push(use);
        row.appendChild(use);
      },
      not_installed(tool, row) {
        const list = el('ol');
        const step = (text, ...more) => {
          const item = el('li');
          item.appendChild(paragraph(text));
          more.forEach(node => item.appendChild(node));
          list.appendChild(item);
        };
        step(
          `Open Terminal and run ${tool.company}’s installer for ${tool.tool}:`,
          command(tool.install, `install ${tool.tool}`)
        );
        step(
          `Then sign in with your ${tool.plan} account. ${tool.company}’s own page opens in your browser:`,
          signInStep(tool)
        );
        step('Come back here and press “Look again”.');
        row.appendChild(list);
      },
      not_signed_in(tool, row) {
        row.appendChild(
          paragraph(
            `${tool.tool} is on this computer and not signed in. Open Terminal and sign in with your ${tool.plan} account. ${tool.company}’s own page opens in your browser:`
          )
        );
        row.appendChild(signInStep(tool));
      },
      api_key(tool, row) {
        row.appendChild(
          paragraph(
            `${tool.tool} is signed in with an API key, not a plan. To use your plan, open Terminal and sign in again with your ${tool.plan} account:`
          )
        );
        row.appendChild(signInStep(tool));
      },
      unreadable(tool, row) {
        row.appendChild(
          paragraph(
            `${tool.tool} is on this computer, but Ori could not read its sign-in. If your computer asks to let Ori read it, allow it. If your keychain is locked, unlock it. Then look again.`
          )
        );
      }
    };

    const names = found => found.map(({ tool }) => tool.tool).join(' and ');
    const summary = tools => {
      const found = tools.filter(item => item.state === 'found');
      if (found.length > 1) return `Ori found ${names(found)}. Choose the plan to use.`;
      if (found.length) return `Ori found ${names(found)}.`;
      if (tools.some(item => item.state === 'unreadable'))
        return 'Ori could not read whether you are signed in.';
      return looked
        ? `Ori looked again and still found no tool signed in to a plan. ${PLAN_NEXT_TEXT}`
        : `Ori found no tool signed in to a plan. ${PLAN_NEXT_TEXT}`;
    };
    // What can be pressed comes first.
    const draw = tools => {
      pressable = [];
      results.replaceChildren();
      [...tools]
        .sort((a, b) => (b.state === 'found') - (a.state === 'found'))
        .forEach(({ tool, state: found }) => {
          const row = el('section', 'default-model-picker__plan');
          const title = el('h4');
          title.id = `${idPrefix}-plan-${tool.provider}`;
          title.textContent = tool.plan;
          row.setAttribute('aria-labelledby', title.id);
          row.appendChild(title);
          steps[found](tool, row);
          if (found !== 'found')
            row.appendChild(link(tool.pageURL, `${tool.company}’s page about ${tool.tool}`));
          results.appendChild(row);
        });
    };
    const read = answer =>
      PLAN_TOOLS.map(tool => ({
        tool,
        state: (Array.isArray(answer) ? answer : []).find(item => item?.provider === tool.provider)
          ?.state
      })).filter(item => PLAN_STATES.has(item.state));

    async function look() {
      if (state.looking) return;
      busy(true);
      says.textContent = PLAN_LOOKING_TEXT;
      changed();
      let tools = [];
      try {
        tools = read((await getJSON(fetchImpl, '/api/settings/plan-tools'))?.tools);
      } catch (_) {
        // Said below, as an answer with nothing in it is.
      }
      draw(tools);
      says.textContent = tools.length ? summary(tools) : PLAN_FAILED_TEXT;
      if (tools.length) looked = true;
      busy(false);
      changed();
    }

    async function connect(tool) {
      if (state.looking || state.connecting) return;
      if (state.savingKey) {
        says.textContent = 'Ori is still checking your key. Try again when it is done.';
        return;
      }
      state.connecting = tool.tool;
      const from = (connectingFrom = opening);
      busy(true);
      says.textContent = `Connecting ${tool.tool}…`;
      changed();
      let answer = null;
      try {
        const response = await fetchImpl('/api/settings/plan-tools', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: tool.provider })
        });
        if (response.ok) answer = await response.json();
      } catch (_) {
        // Said below.
      }
      state.connecting = '';
      busy(false);
      const stays = leftSince(from);
      const gone = `Ori could not connect ${tool.tool}. Look again when it is ready.`;
      if (!answer?.connected) {
        // It is not there any more, or could not be read this time.
        const tools = read([answer]);
        if (tools.length) draw(tools);
        says.textContent = tools.length ? gone : PLAN_FAILED_TEXT;
        if (stays) {
          tell(`Ori could not connect ${tool.tool}.`);
          return;
        }
        changed();
        again.focus?.();
        return;
      }
      state.notice = `Connected to ${tool.tool}, on your ${tool.plan} plan.`;
      state.noticeFor = stays ? '' : tool.provider;
      // The tool just pressed is what they mean to use. A Default model already
      // set on it stays the choice.
      if (stays) {
        says.textContent = '';
        await addCard();
        // Its choice may be open again, and still show what was found before.
        if (state.choosing && !body.hidden) void look();
        return;
      }
      await loadProviders(tool.provider, from);
      if (!providerNamed(tool.provider) && !state.failed) {
        // It went again before the list was read.
        draw([]);
        says.textContent = gone;
        if (leftSince(from)) {
          tell(`Ori could not connect ${tool.tool}.`);
          return;
        }
        connection.show('plan');
        changed();
        again.focus?.();
        return;
      }
      arrived(from);
    }

    again.addEventListener('click', () => void look());
    [says, results, again, cost].forEach(node => body.appendChild(node));
    return { body, look };
  }

  // "Run AI on this computer with local models". What it shows and asks is in
  // local-ai-choice.js; here is what a press on "Use" and a finished download
  // do to the cards.
  function buildLocalEntry() {
    const local = createLocalChoice({
      el,
      link,
      namedText,
      idPrefix,
      fetchImpl,
      root,
      doc,
      timers,
      preferred: provider => keptModels.get(provider) || '',
      onUse: use,
      onStarted: () => {
        downloadFrom = opening;
      },
      onDownloaded: downloaded,
      onChange: changed,
      hear: text => {
        heard.textContent = text;
      }
    });

    async function use({ provider, label, model }) {
      const busy = state.connecting || (state.savingKey ? 'your key' : '');
      if (busy) {
        local.say(`Ori is still connecting ${busy}. Try again when it is done.`);
        return;
      }
      state.connecting = label;
      const from = (connectingFrom = opening);
      local.setBusy(true);
      local.say(`Connecting ${label}…`);
      changed();
      const there = await local.stillReady(provider);
      state.connecting = '';
      local.setBusy(false);
      const refuse = () => {
        local.draw();
        local.say(`${label} is not running with a model any more. Look again when it is ready.`);
        if (leftSince(from)) {
          tell(`Ori could not connect ${label}.`);
          return;
        }
        connection.show('local');
        changed();
        local.focus();
      };
      if (!there) {
        refuse();
        return;
      }
      const stays = leftSince(from);
      state.notice = `Connected to ${label}, on this computer.`;
      state.noticeFor = stays ? '' : provider;
      if (stays) {
        await addCard();
        return;
      }
      await loadProviders(provider, from, model);
      if (!providerNamed(provider) && !state.failed) {
        refuse();
        return;
      }
      arrived(from);
    }

    // The model is in Ollama. Someone who went on to something else keeps
    // that, and Ollama's card comes beside it.
    async function downloaded(model) {
      const from = downloadFrom;
      const shown = connection.shown();
      const busy =
        leftSince(from) || state.savingKey || state.connecting || (shown && shown !== 'local');
      const inside = root.contains?.(doc.activeElement);
      state.notice = `${model} is downloaded.`;
      state.noticeFor = '';
      if (busy) {
        if (!keptModels.has('ollama')) keptModels.set('ollama', model);
        // With no AI until now, its card would close what they are doing.
        if (!state.providers.length) state.choosing = true;
        await addCard();
        return;
      }
      await loadProviders('ollama', from, model);
      heard.textContent = state.notice;
      // Only from inside the picker: a name may be half typed above it.
      if (inside && from === opening && !state.pressed && selection()) modelField.select.focus?.();
    }
    return local;
  }

  // "Get an API key": what a key is, how to get one and who bills for
  // it. No minutes and no amounts: both are the company's to change.
  function buildKeyHelp() {
    const body = el('div', 'default-model-picker__choice-body');
    body.appendChild(
      namedText(
        'p',
        '',
        name =>
          `An API key is a password from an AI company. It lets ${name} use their AI from this computer.`
      )
    );
    const steps = el('ol');
    [
      'Choose a company below. Its page for keys opens in your browser.',
      'Make an account there, or sign in, and create a key.',
      'Paste it here. Ori opens the place for it when you choose the company.'
    ].forEach(text => {
      const step = el('li');
      step.textContent = text;
      steps.appendChild(step);
    });
    body.appendChild(steps);
    body.appendChild(
      namedText(
        'p',
        '',
        name =>
          `What it costs: the company bills you for what ${name} uses, at its own prices. Ori adds no fee.`
      )
    );
    const links = el('ul', 'default-model-picker__companies');
    API_KEY_TABS.forEach(tab => {
      const item = el('li');
      const get = link(tab.keysURL, `Get a key from ${tab.label}`);
      // The browser opens the page by itself: the press is never stopped. A
      // middle click opens it too, and is not a click event.
      get.addEventListener('click', () => connection.paste(tab));
      get.addEventListener('auxclick', event => {
        if (event.button === 1) connection.paste(tab);
      });
      item.appendChild(get);
      item.appendChild(link(tab.pricingURL, `${tab.label} prices`));
      links.appendChild(item);
    });
    body.appendChild(links);
    return body;
  }

  function selection() {
    if (state.loading || moving() || !state.provider || !state.model) return null;
    return {
      provider: state.provider,
      model: state.model,
      reasoning_effort: reasoningFor(state.provider, state.reasoning)
    };
  }

  // Two AIs can offer a model of the same name, so the AI is always named too.
  function thinksWith(ai, modelLabel) {
    if (ai.kind === 'plan') return ai.phrase;
    if (ai.kind === 'key') return `${modelLabel}, using ${ai.phrase}`;
    if (ai.kind === 'local') return `${modelLabel} in ${ai.phrase}, on this computer`;
    return `${modelLabel} from ${ai.phrase}`;
  }

  // What connecting left to say, while it still holds.
  function shownNotice() {
    if (state.loading || (state.noticeFor && state.noticeFor !== state.provider)) return '';
    return state.notice;
  }

  function pickerStatus() {
    let name = 'no-models';
    // A look is waited for only while nothing is chosen: a key saved meanwhile
    // is an answer already.
    const looking = state.looking || connection.local.looking();
    if (state.loading || moving() || (looking && !selection())) name = 'loading';
    else if (selection()) name = 'ready';
    else if (state.failed || state.modelsFailed) name = 'failed';
    else if (!state.providers.length) name = 'none';
    const modelLabel = state.models.find(option => option.id === state.model)?.label || '';
    const provider = providerNamed(state.provider);
    const ai = provider ? describeAI(provider) : null;
    return {
      state: name,
      modelLabel,
      ...(ai ? { ai: ai.phrase } : {}),
      ...(name === 'ready' && ai
        ? {
            thinksWith: thinksWith(ai, modelLabel),
            provider: state.provider,
            approvedMemoryAllowed: state.approvedMemoryAllowed
          }
        : {}),
      // The chosen model's local AI is not running: right to keep, not usable yet.
      ...(name === 'ready' && provider?.ready === false ? { notRunning: ai.phrase } : {}),
      defaultModel: state.defaultModel
        ? { provider: state.defaultModel.provider, model: state.defaultModel.model }
        : null,
      ...(connection.local.downloading() ? { downloading: true } : {})
    };
  }

  function render() {
    const modelSelect = modelField.select;
    if (state.models.length) {
      fillSelect(
        modelSelect,
        state.models.map(option => ({ value: option.id, text: formatModelOptionText(option) }))
      );
      modelSelect.value = state.model;
      modelSelect.disabled = state.loading;
    } else {
      const text = state.loading ? LOADING_MODELS_TEXT : 'No model to choose';
      fillSelect(modelSelect, [{ value: '', text }]);
      modelSelect.disabled = true;
    }

    const codex = state.provider === 'codex';
    fillSelect(
      reasoningField.select,
      REASONING_LEVELS.map(level => ({ value: level.value, text: level.label }))
    );
    reasoningField.select.value = reasoningFor('codex', state.reasoning);
    reasoningField.select.disabled = !codex;
    reasoningField.wrap.hidden = !codex || state.choosing;

    // Nothing connected (and not just a failed load): offer the ways to connect.
    const connected = state.providers.length > 0;
    const needsConnection = !state.loading && !connected && !state.failed;
    connection.panel.hidden = !needsConnection && !state.choosing;
    connection.paint(state.choosing);
    found.part.hidden = needsConnection || state.failed || state.choosing;
    modelField.wrap.hidden = !connected || state.choosing;
    other.hidden = !connected || state.choosing;
    found.paint();

    // What connecting left to say stands above the cards, where there are any.
    const message = [connected ? '' : shownNotice(), state.message].filter(Boolean).join(' ');
    status.textContent = message;
    status.hidden = !message || state.choosing;
    root.setAttribute('data-state', state.loading ? 'loading' : selection() ? 'ready' : 'empty');
  }

  function changed() {
    render();
    try {
      onChange(selection());
    } catch (_) {
      // A caller's handler must not break the picker.
    }
  }

  // Every load takes a new generation; an answer that arrives after a newer
  // load started is dropped, so a slow provider cannot overwrite a later pick.
  async function loadModels(provider) {
    const mine = ++generation;
    state.loading = true;
    state.models = [];
    state.model = '';
    state.approvedMemoryAllowed = undefined;
    state.message = '';
    state.modelsFailed = false;
    changed();
    let options = [];
    try {
      const data = await getJSON(
        fetchImpl,
        `/api/settings/available-models?provider=${encodeURIComponent(provider)}`
      );
      if (mine !== generation) return;
      if (data?.provider === provider && typeof data.approved_memory_allowed === 'boolean')
        state.approvedMemoryAllowed = data.approved_memory_allowed;
      options =
        data?.available === false ? [] : normalizeModelOptions(data?.model_options, data?.models);
      if (!options.length) state.message = NO_MODELS_TEXT;
    } catch (_) {
      if (mine !== generation) return;
      state.message = MODELS_ERROR_TEXT;
      state.modelsFailed = true;
    }
    // The model already in place stays selectable even when the provider no
    // longer lists it, so preselecting it never silently changes the choice.
    const kept = keptModels.get(provider) || '';
    if (kept && !options.some(option => option.id === kept))
      options = [{ id: kept, label: kept, description: '', recommended: false }, ...options];
    state.models = options;
    state.model = chooseModel(options, kept);
    state.loading = false;
    changed();
  }

  // The AIs that are set up, in the order of their cards.
  async function readProviders() {
    const data = await getJSON(fetchImpl, '/api/providers');
    const listed = (Array.isArray(data?.providers) ? data.providers : []).filter(
      provider => provider && provider.available && provider.name
    );
    // A local server is always listed; `ready` is false while it is not
    // running, and then it is not an AI anyone can think with. The one the
    // Default model names stays beside the others all the same: leaving it
    // out would quietly move the Default model to another company.
    if (!listed.some(provider => provider.ready !== false)) return [];
    return inOrder(
      listed.filter(provider => provider.ready !== false || provider.name === initialProvider)
    );
  }

  // Reads the AIs again. connected is one the person connected just now, and
  // what they mean to use, unless they left the opening it was connected from;
  // otherwise what was chosen stays while it is there.
  async function loadProviders(connected = '', from = opening, model = '') {
    const mine = ++generation;
    listReads += 1;
    if (state.provider && state.model) keptModels.set(state.provider, state.model);
    // The model chosen while connecting is the one its card starts from.
    if (connected && model) keptModels.set(connected, model);
    state.loading = true;
    state.listing = true;
    state.pressed = '';
    state.message = '';
    state.failed = false;
    state.modelsFailed = false;
    changed();
    let available = [];
    try {
      available = await readProviders();
      if (mine !== generation) return;
    } catch (_) {
      if (mine !== generation) return;
      state.providers = [];
      state.provider = '';
      state.models = [];
      state.model = '';
      state.loading = false;
      state.listing = false;
      state.choosing = false;
      state.failed = true;
      state.message = PROVIDERS_ERROR_TEXT;
      changed();
      return;
    }
    state.listing = false;
    await useProviders(available, from === opening ? connected : '');
  }

  async function useProviders(available, connected = '') {
    const before = state.provider;
    const has = name => !!name && available.some(provider => provider.name === name);
    const wanted = [state.pressed, connected, before, initialProvider].find(has);
    // An AI that went is named: another one stands in its place now.
    if (before && !has(before) && !has(connected) && available.length) {
      state.notice = `${describeAI(providerNamed(before)).title} isn’t available any more.`;
      state.noticeFor = '';
      // Another AI, and perhaps another bill: heard as well as seen.
      const next = available.find(({ name }) => name === chooseProvider(available, wanted));
      heard.textContent = `${state.notice} Selected now: ${describeAI(next).phrase}.`;
    }
    const inside = root.contains?.(doc.activeElement);
    // Connected: back to the cards. Nothing left: only the ways to connect.
    if (has(connected) || !available.length) state.choosing = false;
    state.providers = available;
    state.provider = chooseProvider(available, wanted);
    if (!state.provider) {
      state.models = [];
      state.model = '';
      state.loading = false;
      // Whatever a choice showed before this load may not hold now.
      connection.reset();
      changed();
      if (inside) connection.focus();
      return;
    }
    // Back at the cards: no key pasted before stays in a hidden field.
    if (!state.choosing) connection.reset();
    await loadModels(state.provider);
  }

  // Going back looks once whether the cards still hold: a plan can be signed
  // out and a local program closed while the ways to connect are open.
  async function recheck() {
    if (state.loading) return;
    if (state.models.length) await refresh();
    else await loadProviders();
  }

  // Reads the AIs again and keeps everything that still holds. It is quiet:
  // nothing changes unless the answer did, and a failed read changes nothing.
  // Answers false only for a failed read.
  async function refresh() {
    const mine = ++listReads;
    let available;
    try {
      available = await readProviders();
    } catch (_) {
      return mine !== listReads;
    }
    // A later read has the newer answer.
    if (mine !== listReads) return true;
    const seen = list => JSON.stringify(list.map(item => describeAI(item)));
    if (!state.listing && seen(available) === seen(state.providers)) return true;
    if (!state.listing && available.some(provider => provider.name === state.provider)) {
      state.providers = available;
      changed();
      return true;
    }
    // The selected AI went, or a list asked for earlier is still on its way.
    generation += 1;
    state.listing = false;
    await useProviders(available);
    return true;
  }

  modelField.select.addEventListener('change', () => {
    state.model = String(modelField.select.value || '');
    keptModels.set(state.provider, state.model);
    changed();
  });
  reasoningField.select.addEventListener('change', () => {
    state.reasoning = String(reasoningField.select.value || DEFAULT_REASONING_EFFORT);
    changed();
  });

  // A Default model already configured (set in Settings first, or kept across
  // a re-hire) wins over the recommendation. A caller that passes `initial`
  // has already decided; a failed read just falls back to the recommendation.
  async function loadInitial() {
    if (initial) return;
    try {
      const data = await getJSON(fetchImpl, '/api/settings/system-model');
      if (data?.configured && data.provider && data.model) {
        initialProvider = String(data.provider).trim();
        const model = String(data.model).trim();
        state.defaultModel = { provider: initialProvider, model };
        keptModels.set(initialProvider, model);
        state.reasoning = reasoningFor(initialProvider, data.reasoning_effort);
      }
    } catch (_) {
      // Nothing configured that we can read: the recommendation stands.
    }
  }

  // A picker opened while a model downloads shows it, where nothing is set up.
  function showDownload() {
    if (!connection.local.downloading()) return;
    if (state.loading || state.failed || state.providers.length || connection.shown()) return;
    connection.local.draw();
    connection.show('local');
    changed();
  }

  render();
  const ready = loadInitial()
    .then(() => loadProviders())
    .then(showDownload);
  // This computer's memory, and a download that runs. Nobody waits for it.
  void connection.local.readOffer().then(showDownload);

  return {
    ready,
    selection,
    status: pickerStatus,
    // setName follows the name field without redrawing anything.
    setName(name) {
      who = String(name || '').trim();
      named.forEach(fill => fill());
      found.paint();
    },
    // The first control there is: the AI already chosen, its models, or the
    // first way to connect one.
    focus() {
      if (connection.panel.hidden) return focusCard();
      connection.focus();
      return true;
    },
    // reload starts over from GET /api/providers, keeping what was chosen
    // when it is still available.
    reload: () => loadProviders(),
    element: root
  };
}

if (typeof window !== 'undefined') {
  window.OriDefaultModelPicker = Object.freeze({
    LOCAL_PROVIDERS,
    REASONING_LEVELS,
    DEFAULT_REASONING_EFFORT,
    normalizeModelOptions,
    formatModelOptionText,
    describeAI,
    chooseProvider,
    chooseModel,
    API_KEY_TABS,
    PLAN_TOOLS,
    createDefaultModelPicker
  });
}
