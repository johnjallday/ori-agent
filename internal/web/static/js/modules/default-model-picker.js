/*
 * default-model-picker.js — the provider / model / reasoning picker for Ori's
 * Default model.
 *
 * The Mission 01 hire preset uses it to ask which AI the assistant thinks
 * with, and the Today banner uses it to choose a model for an assistant hired
 * without one. Either way the answer becomes Settings → Default model; this
 * module only collects it. The caller saves it (the hire request, or
 * POST /api/settings/system-model) and emits systemModel:changed.
 *
 * Providers come from GET /api/providers (only those available on this
 * server), models from GET /api/settings/available-models. A local runtime is
 * preferred, then the first available provider; the model marked recommended
 * is preselected, unless the caller passes the Default model already in place.
 *
 * The roster controller is a classic script, so createDefaultModelPicker is
 * also published on window.OriDefaultModelPicker at the end of this file.
 */

// Local runtimes need no key and keep data on the machine, so they win the
// first pick, as the onboarding wizard's Model step did.
export const LOCAL_PROVIDERS = Object.freeze(['ollama', 'lmstudio', 'mlx_lm']);

// Codex's reasoning levels, in the order Settings lists them.
export const REASONING_LEVELS = Object.freeze([
  { value: 'medium', label: 'Medium (Recommended)' },
  { value: 'high', label: 'High' },
  { value: 'low', label: 'Low' },
  { value: 'xhigh', label: 'XHigh (Deepest)' }
]);
export const DEFAULT_REASONING_EFFORT = 'medium';
const REASONING_VALUES = new Set(REASONING_LEVELS.map(level => level.value));

export const LOADING_PROVIDERS_TEXT = 'Loading providers…';
export const LOADING_MODELS_TEXT = 'Loading models…';
export const NO_PROVIDER_TEXT = 'No AI provider is connected to Ori yet.';
export const CONNECT_NOTE_TEXT =
  'Saving a key stores it in Ori’s settings now. Nothing else happens until you press the button below.';
export const CONNECT_LOCAL_TEXT =
  'Or run Ollama, LM Studio, or MLX-LM on this computer for local AI.';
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
const MODELS_ERROR_TEXT = 'Ori could not load this provider’s models. Choose it again to retry.';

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

// chooseProvider picks the provider to start from: the one already in place
// when it is still available, else a local runtime, else the first.
export function chooseProvider(available = [], initialProvider = '') {
  const names = available.map(provider => provider.name);
  if (initialProvider && names.includes(initialProvider)) return initialProvider;
  const local = names.find(name => LOCAL_PROVIDERS.includes(name));
  return local || names[0] || '';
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
//   idPrefix    ids: <prefix>-provider, <prefix>, <prefix>-reasoning
//   initial     { provider, model, reasoning_effort } already in place, or null
//   assistantName  who the connection text is about; "your assistant" if none
//   onChange    called with selection() after every change, loads included
//
// It returns { ready, selection, status, setName, reload }. ready settles after the
// first load; selection() is { provider, model, reasoning_effort } or null
// while loading or when nothing usable is chosen. status() says which of those
// it is: a caller must not read "still loading" or "could not load" as "no AI".
//
//   { state, modelLabel, defaultModel }
//   state        'loading' | 'failed' | 'none' (no provider) | 'no-models'
//                (this provider lists none) | 'ready' (selection() is set)
//   modelLabel   the chosen model as the picker names it
//   defaultModel { provider, model } already set in Ori, or null
export function createDefaultModelPicker({
  host,
  idPrefix = 'default-model',
  fetchImpl = globalThis.fetch,
  initial = null,
  assistantName = '',
  onChange = () => {},
  documentImpl = globalThis.document
} = {}) {
  const doc = documentImpl;
  const state = {
    loading: true,
    providers: [],
    provider: '',
    models: [],
    model: '',
    reasoning: reasoningFor(initial?.provider, initial?.reasoning_effort),
    message: '',
    failed: false,
    modelsFailed: false,
    // A key is being saved: until that ends, nobody knows if there is an AI.
    savingKey: false,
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
  let initialProvider = String(initial?.provider || '').trim();
  let initialModel = String(initial?.model || '').trim();
  let generation = 0;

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
  const providerField = field(`${idPrefix}-provider`, 'Provider');
  const modelField = field(idPrefix, 'Model');
  const reasoningField = field(`${idPrefix}-reasoning`, 'Reasoning level');
  const status = el('p', 'form-helper default-model-picker__status');
  status.id = `${idPrefix}-status`;
  status.setAttribute('role', 'status');
  const connection = buildConnectionPanel();
  root.appendChild(connection.panel);
  root.appendChild(providerField.wrap);
  root.appendChild(modelField.wrap);
  root.appendChild(reasoningField.wrap);
  root.appendChild(status);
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

  // The no-provider state: nothing is connected, so the selects have nothing
  // to offer. It asks one question with a choice for each way to connect, and
  // chooses none of them. Another way to connect is another entry in choices.
  function buildConnectionPanel() {
    const panel = el('div', 'default-model-picker__connect');
    panel.id = `${idPrefix}-connect`;
    panel.hidden = true;
    const lead = namedText(
      'p',
      'form-helper',
      () => `${who || 'Your assistant'} needs an AI to think with.`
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

    const plan = buildPlanEntry();
    const choices = [
      {
        id: 'have-key',
        title: 'I have a key',
        detail: name => `Paste it, and ${name} can think straight away.`,
        opened: 'A place to paste your key is shown below.',
        body: buildKeyEntry()
      },
      {
        id: 'no-key',
        title: 'I don’t have one yet',
        detail: () => 'See how to get one. You can also connect later.',
        opened: 'What a key is and how to get one is shown below.',
        body: buildKeyHelp()
      },
      {
        id: 'plan',
        title: 'I already pay for ChatGPT or Claude',
        detail: () => 'Use the plan you have, with no key.',
        opened: 'Ori is looking for Codex and Claude Code. What it finds is shown below.',
        body: plan.body,
        open: plan.look
      }
    ];
    const show = chosen => {
      choices.forEach(choice => {
        const on = choice === chosen;
        choice.radio.checked = on;
        choice.wrap.className = `default-model-picker__choice${on ? ' is-chosen' : ''}`;
        choice.body.hidden = !on;
      });
      opened.textContent = chosen ? chosen.opened : '';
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

    const local = el('p', 'form-helper');
    local.textContent = CONNECT_LOCAL_TEXT;
    [lead, group, opened, local].forEach(node => panel.appendChild(node));
    return {
      panel,
      reset: () => show(null),
      // Opens a choice without starting what choosing it starts.
      show: id => show(choices.find(choice => choice.id === id))
    };
  }

  // "I have a key": a tab for each company, one field, and Save key. Saving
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
    const inputs = {};
    const tabButtons = {};
    let current = API_KEY_TABS[0];
    const select = tab => {
      current = tab;
      alert.hidden = true;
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
      input.setAttribute('aria-describedby', alert.id);
      // Enter saves the key. It must not submit the form around the picker.
      input.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        void saveKey();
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

    const refuse = (tab, text) => {
      alert.textContent = text;
      alert.hidden = false;
      inputs[tab.name].input.focus?.();
      alert.scrollIntoView?.({ block: 'nearest' });
    };
    async function saveKey() {
      if (state.savingKey) return;
      const tab = current;
      const key = String(inputs[tab.name].input.value || '').trim();
      alert.hidden = true;
      if (!key) {
        refuse(tab, 'Enter an API key first.');
        return;
      }
      if (state.connecting) {
        refuse(tab, `Ori is still connecting ${state.connecting}. Save the key when it is done.`);
        return;
      }
      state.savingKey = true;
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
      // Whatever the answer, no key stays in the page.
      API_KEY_TABS.forEach(({ name }) => {
        inputs[name].input.value = '';
      });
      state.savingKey = false;
      save.disabled = false;
      save.textContent = 'Save key';
      if (failure) {
        changed();
        refuse(tab, failure);
        return;
      }
      state.noticeFor = '';
      state.notice = unchecked
        ? `${KEY_SAVED_TEXT} Ori could not check it with ${tab.label} right now.`
        : KEY_SAVED_TEXT;
      // The company just connected is what they mean to use, even when the
      // Default model names a local AI that is not running.
      initialProvider = tab.provider;
      initialModel = '';
      await reloadProviders();
      // The panel that held the focus is gone; the model is what comes next.
      if (selection()) modelField.select.focus?.();
    }
    save.addEventListener('click', () => void saveKey());

    body.appendChild(tabs);
    API_KEY_TABS.forEach(tab => body.appendChild(inputs[tab.name].wrap));
    [alert, save, note].forEach(node => body.appendChild(node));
    select(current);
    return body;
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

  // "I already pay for ChatGPT or Claude": Ori looks for Codex and Claude Code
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
      if (state.looking) return;
      if (state.savingKey) {
        says.textContent = 'Ori is still checking your key. Try again when it is done.';
        return;
      }
      state.connecting = tool.tool;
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
      const gone = `Ori could not connect ${tool.tool}. Look again when it is ready.`;
      if (!answer?.connected) {
        // It is not there any more, or could not be read this time.
        const tools = read([answer]);
        if (tools.length) draw(tools);
        says.textContent = tools.length ? gone : PLAN_FAILED_TEXT;
        changed();
        again.focus?.();
        return;
      }
      state.notice = `Connected to ${tool.tool}, on your ${tool.plan} plan.`;
      state.noticeFor = tool.provider;
      // The tool just pressed is what they mean to use. A Default model already
      // set on it stays the choice.
      initialProvider = tool.provider;
      initialModel = state.defaultModel?.provider === tool.provider ? state.defaultModel.model : '';
      await reloadProviders();
      if (state.provider !== tool.provider && !state.failed) {
        // It went again before the list was read.
        draw([]);
        says.textContent = gone;
        if (!state.provider) {
          connection.show('plan');
          changed();
          again.focus?.();
          return;
        }
        state.notice = gone;
        state.noticeFor = state.provider;
        changed();
      }
      // The panel that held the focus is gone; the model is what comes next.
      if (selection()) modelField.select.focus?.();
    }

    again.addEventListener('click', () => void look());
    [says, results, again, cost].forEach(node => body.appendChild(node));
    return { body, look };
  }

  // "I don't have one yet": what a key is, how to get one and who bills for
  // it. No minutes and no amounts: both are the company's to change.
  function buildKeyHelp() {
    const body = el('div', 'default-model-picker__choice-body');
    body.appendChild(
      namedText(
        'p',
        '',
        name =>
          `A key is a password from an AI company. It lets ${name} use their AI from this computer.`
      )
    );
    const steps = el('ol');
    [
      'Choose a company below.',
      'Make an account there and create a key.',
      'Come back and paste it under “I have a key”.'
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
      item.appendChild(link(tab.keysURL, `Get a key from ${tab.label}`));
      item.appendChild(link(tab.pricingURL, `${tab.label} prices`));
      links.appendChild(item);
    });
    body.appendChild(links);
    return body;
  }

  // Reload from the providers list, keeping what was chosen while it is still
  // available. Declared here so the key panel can call it after a save.
  function reloadProviders() {
    if (state.provider) initialProvider = state.provider;
    if (state.model) initialModel = state.model;
    return loadProviders();
  }

  function selection() {
    if (state.loading || !state.provider || !state.model) return null;
    return {
      provider: state.provider,
      model: state.model,
      reasoning_effort: reasoningFor(state.provider, state.reasoning)
    };
  }

  function pickerStatus() {
    let name = 'no-models';
    // A look is waited for only while nothing is chosen: a key saved meanwhile
    // is an answer already.
    if (state.loading || state.savingKey || (state.looking && !selection())) name = 'loading';
    else if (selection()) name = 'ready';
    else if (state.failed || state.modelsFailed) name = 'failed';
    else if (!state.providers.length) name = 'none';
    const chosen = state.models.find(option => option.id === state.model);
    const provider = state.providers.find(item => item.name === state.provider);
    return {
      state: name,
      modelLabel: chosen?.label || '',
      // The chosen model's local AI is not running: right to keep, not usable yet.
      ...(name === 'ready' && provider?.ready === false
        ? { notRunning: provider.display_name || provider.name }
        : {}),
      defaultModel: state.defaultModel
        ? { provider: state.defaultModel.provider, model: state.defaultModel.model }
        : null
    };
  }

  function render() {
    const providerSelect = providerField.select;
    if (state.providers.length) {
      fillSelect(
        providerSelect,
        state.providers.map(provider => ({
          value: provider.name,
          text: provider.display_name || provider.name
        }))
      );
      providerSelect.value = state.provider;
      providerSelect.disabled = false;
    } else {
      fillSelect(providerSelect, [
        { value: '', text: state.loading ? LOADING_PROVIDERS_TEXT : NO_PROVIDER_TEXT }
      ]);
      providerSelect.disabled = true;
    }

    const modelSelect = modelField.select;
    if (state.models.length) {
      fillSelect(
        modelSelect,
        state.models.map(option => ({ value: option.id, text: formatModelOptionText(option) }))
      );
      modelSelect.value = state.model;
      modelSelect.disabled = state.loading;
    } else {
      const text =
        state.loading && state.provider ? LOADING_MODELS_TEXT : 'Choose a provider first';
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
    reasoningField.wrap.hidden = !codex;

    // Nothing connected (and not just a failed load): offer the ways to connect
    // instead of selects with nothing in them.
    const needsConnection = !state.loading && !state.providers.length && !state.failed;
    connection.panel.hidden = !needsConnection;
    providerField.wrap.hidden = needsConnection;
    modelField.wrap.hidden = needsConnection;

    const holds = !state.loading && (!state.noticeFor || state.noticeFor === state.provider);
    const message = [holds ? state.notice : '', state.message].filter(Boolean).join(' ');
    status.textContent = message;
    status.hidden = !message;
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
      options =
        data?.available === false ? [] : normalizeModelOptions(data?.model_options, data?.models);
      if (!options.length) state.message = 'This provider has no models available right now.';
    } catch (_) {
      if (mine !== generation) return;
      state.message = MODELS_ERROR_TEXT;
      state.modelsFailed = true;
    }
    // The model already in place stays selectable even when the provider no
    // longer lists it, so preselecting it never silently changes the choice.
    if (provider === initialProvider && initialModel && !options.some(o => o.id === initialModel)) {
      options = [
        { id: initialModel, label: initialModel, description: '', recommended: false },
        ...options
      ];
    }
    state.models = options;
    state.model = chooseModel(options, provider === initialProvider ? initialModel : '');
    state.loading = false;
    changed();
  }

  async function loadProviders() {
    const mine = ++generation;
    state.loading = true;
    state.providers = [];
    state.provider = '';
    state.models = [];
    state.model = '';
    state.message = '';
    state.failed = false;
    state.modelsFailed = false;
    changed();
    let available = [];
    try {
      const data = await getJSON(fetchImpl, '/api/providers');
      if (mine !== generation) return;
      const listed = (Array.isArray(data?.providers) ? data.providers : []).filter(
        provider => provider && provider.available && provider.name
      );
      // A local server is always listed; `ready` is false while it is not
      // running, and then it is not an AI anyone can think with. The one the
      // Default model names stays beside the others all the same: leaving it
      // out would quietly move the Default model to another company.
      if (listed.some(provider => provider.ready !== false))
        available = listed.filter(
          provider => provider.ready !== false || provider.name === initialProvider
        );
    } catch (_) {
      if (mine !== generation) return;
      state.loading = false;
      state.failed = true;
      state.message = PROVIDERS_ERROR_TEXT;
      changed();
      return;
    }
    state.providers = available;
    state.provider = chooseProvider(available, initialProvider);
    if (!state.provider) {
      state.loading = false;
      // Whatever a choice showed before this load may not hold now.
      connection.reset();
      changed();
      return;
    }
    await loadModels(state.provider);
  }

  providerField.select.addEventListener('change', () => {
    const provider = String(providerField.select.value || '');
    if (!provider || provider === state.provider) return;
    state.provider = provider;
    state.notice = '';
    loadModels(provider);
  });
  modelField.select.addEventListener('change', () => {
    state.model = String(modelField.select.value || '');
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
        initialModel = String(data.model).trim();
        state.defaultModel = { provider: initialProvider, model: initialModel };
        state.reasoning = reasoningFor(initialProvider, data.reasoning_effort);
      }
    } catch (_) {
      // Nothing configured that we can read: the recommendation stands.
    }
  }

  render();
  const ready = loadInitial().then(loadProviders);

  return {
    ready,
    selection,
    status: pickerStatus,
    // setName follows the name field without redrawing anything.
    setName(name) {
      who = String(name || '').trim();
      named.forEach(fill => fill());
    },
    // reload starts over from GET /api/providers, keeping what was chosen
    // when it is still available.
    reload: reloadProviders,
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
    chooseProvider,
    chooseModel,
    API_KEY_TABS,
    PLAN_TOOLS,
    createDefaultModelPicker
  });
}
