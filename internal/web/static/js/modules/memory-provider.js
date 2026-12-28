import { button, memoryDialog, memoryRequest, node } from './memory-dialog.js';

const names = {
  claude: 'Claude',
  anthropic: 'Claude',
  claude_code: 'Claude Code',
  openai: 'OpenAI',
  codex: 'Codex',
  gemini: 'Gemini',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  mlx_lm: 'MLX LM'
};
const reasons = {
  space: 'No room after other HQ memory and the request limit',
  source: 'Source could not be verified',
  canonical: 'Saved wording needs review',
  sensitive: 'Sensitive text withheld'
};

export function fitSummary(facts) {
  const included = facts.filter(fact => !fact.omitted);
  const skipped = facts.filter(fact => fact.omitted);
  return { included, skipped };
}

// The personal assistant is hired before Personal HQ can preview any facts.
// A returning user may already have a saved choice for this provider.
export function hireMemoryNotice(provider, allowed) {
  if (!provider) return '';
  const target = names[provider] || provider;
  if (typeof allowed !== 'boolean')
    return `Hiring keeps your setting for sharing approved facts with ${target}. Review it later in My Memory.`;
  return `Sharing approved facts with ${target} is ${allowed ? 'on' : 'off'}. You can change this later in My Memory.`;
}

// Folder and workspace hires can fill an unset Default model. These forms own the hire only,
// so the existing per-provider choice is visible and never modified here.
export function reviewHireModel({ provider, model }) {
  return reviewProviderMemory({ provider, model, linked: true });
}

// Without a proposed model this is an independent local comparison. In a
// model editor, return to its own save path only after an explicit decision.
export function reviewProviderMemory(selection = null) {
  const { dialog, show, status, cancel } = memoryDialog('Provider preview');
  const modelChange = Boolean(selection);
  const linked = selection?.linked === true;
  let generation = 0;
  let confirmation = null;
  const read = provider =>
    memoryRequest(
      '/api/personal-assistant/knowledge/provider-preview?provider=' + encodeURIComponent(provider)
    );
  const done = new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(confirmation));
  });
  function accept(choice) {
    confirmation = choice;
    dialog.close('confirm');
  }
  async function load(provider, stale = false) {
    const request = ++generation;
    const title = modelChange
      ? 'Before changing the Default model'
      : 'What could another AI receive?';
    const context = node(
      'p',
      'The Default model powers your assistant’s replies, new agents and other AI features. This local preview sends nothing.'
    );
    const label = node(
      'strong',
      selection ? (names[selection.provider] || selection.provider) + ' · ' + selection.model : ''
    );
    show(title, [label, context], []);
    status.textContent = 'Checking approved facts…';
    let data;
    try {
      data = await read(provider);
      if (!Array.isArray(data.facts) || !data.review || typeof data.allowed !== 'boolean')
        throw new Error();
    } catch {
      if (request !== generation || !dialog.open) return;
      const controls = [button('Refresh', () => load(provider))];
      if (modelChange) controls.push(button('Keep memory settings and continue', () => accept({})));
      show(title, [label, context], controls);
      status.textContent =
        'My Memory is unavailable. Check your assistant and Personal HQ in Profile. The facts that would fit are unknown.';
      return;
    }
    if (request !== generation || !dialog.open) return;
    const selector = node('select', '', 'form-select mb-3');
    selector.setAttribute('aria-label', 'AI provider');
    for (const key of data.providers) {
      const option = node('option', names[key] || key);
      option.value = key;
      selector.append(option);
    }
    selector.value = data.provider;
    selector.onchange = () => load(selector.value);
    const { included, skipped } = fitSummary(data.facts);
    const preview = node('div', '', 'memory-fit');
    function list(heading, items) {
      if (!items.length) return;
      const entries = node('ul');
      for (const fact of items) {
        const row = node('li', fact.text || 'Fact withheld');
        if (fact.omitted) row.append(node('small', reasons[fact.omitted] || 'Unavailable'));
        entries.append(row);
      }
      preview.append(node('h3', heading), entries);
    }
    list('Likely to fit · ' + included.length, included);
    list('Left out · ' + skipped.length, skipped);
    if (data.unavailable) {
      preview.append(
        node(
          'p',
          'My Memory is unavailable. Check your assistant and Personal HQ in Profile. The facts that would fit are unknown.'
        )
      );
    } else if (!data.facts.length) preview.append(node('p', 'No approved facts yet.'));
    const note = node(
      'p',
      'Estimate for an ordinary Home reply with approved memory on. Other HQ entries use space first. Your profile, workspace memory, recent conversation and connected sources may still accompany a request.',
      'reviewed-knowledge-footnote'
    );
    const choice = node('div', '', 'memory-choices');
    const toggle = node('input');
    toggle.type = 'checkbox';
    toggle.checked = data.allowed;
    const readOnly = linked || (data.unavailable && !data.allowed);
    toggle.disabled = readOnly;
    const target = names[data.provider] || data.provider;
    const permission = node('label');
    permission.append(toggle, node('strong', 'Use approved facts with ' + target));
    const detail = node('p', '', 'mb-0');
    choice.append(permission, detail);
    if (linked)
      choice.append(
        node('small', 'This change keeps the saved choice. You can change it in My Memory.')
      );
    const refresh = button('Refresh', () => load(data.provider));
    const confirm = button(
      modelChange ? 'Continue with this model' : 'Save choice',
      async () => {
        const decision = { allowed: toggle.checked, review: data.review };
        const check = ++generation;
        confirm.disabled = refresh.disabled = selector.disabled = toggle.disabled = true;
        if (modelChange) {
          try {
            const fresh = await read(data.provider);
            if (check !== generation || !dialog.open) return;
            if (fresh.review === data.review) return accept(linked ? {} : { memory: decision });
          } catch {
            /* Reopen with current state if the preview cannot be verified. */
          }
          if (check === generation && dialog.open) void load(data.provider, true);
          return;
        }
        cancel.disabled = true;
        dialog.oncancel = event => event.preventDefault();
        try {
          const result = await memoryRequest('/api/personal-assistant/knowledge/provider-choice', {
            provider: data.provider,
            ...decision
          });
          if (!result.saved) throw new Error();
          await load(data.provider);
          if (generation === check + 1 && dialog.open && !status.textContent)
            status.textContent =
              'Saved. Approved memory is ' +
              (decision.allowed ? 'on' : 'off') +
              ' for ' +
              target +
              '.';
        } catch (error) {
          if (error.status === 409) return void load(data.provider, true);
          status.textContent = 'Could not confirm the save. Refresh to check or try again.';
          confirm.disabled = refresh.disabled = selector.disabled = toggle.disabled = false;
        } finally {
          cancel.disabled = false;
          dialog.oncancel = null;
        }
      },
      true
    );
    function describe() {
      status.textContent = '';
      confirm.disabled = !modelChange && toggle.checked === data.allowed;
      if (data.unavailable) {
        detail.textContent = toggle.checked
          ? 'Access is on for ' +
            target +
            '. Turning it off also stops use in workspace chat and tickets.'
          : 'Off for ' + target + '. A working preview is needed to turn access on.';
        return;
      }
      detail.textContent = toggle.checked
        ? 'Your assistant can use approved facts with ' +
          target +
          ', including facts you approve later.'
        : 'Off for ' +
          target +
          '. Your facts stay saved in Ori. Turn this on to use the facts that fit.';
    }
    toggle.onchange = describe;
    describe();
    if (!modelChange) cancel.textContent = 'Close';
    show(
      title,
      [modelChange ? label : selector, context, choice, preview, note],
      [confirm, refresh]
    );
    if (stale) status.textContent = 'Memory changed. Review the updated preview before confirming.';
  }
  void load(selection?.provider || '');
  return done;
}
