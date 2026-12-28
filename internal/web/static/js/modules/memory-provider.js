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

// Without a proposed model this is an independent local comparison. In a
// model editor, return to its own save path only after an explicit decision.
export function reviewProviderMemory(selection = null) {
  const { dialog, show, status, cancel } = memoryDialog('Provider preview');
  const modelChange = Boolean(selection);
  let generation = 0;
  const read = provider =>
    memoryRequest(
      '/api/personal-assistant/knowledge/provider-preview?provider=' + encodeURIComponent(provider)
    );
  const done = new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'));
  });
  function accept() {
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
      if (!Array.isArray(data.facts) || !data.review) throw new Error();
    } catch {
      if (request !== generation || !dialog.open) return;
      const controls = [button('Refresh', () => load(provider))];
      if (modelChange) controls.push(button('Keep memory settings and continue', accept));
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
    if (!data.facts.length) preview.append(node('p', 'No approved facts yet.'));
    const note = node(
      'p',
      'Estimate for an ordinary Home reply with approved memory on. Other HQ entries use space first. Your profile, workspace memory, recent conversation and connected sources may still accompany a request.',
      'reviewed-knowledge-footnote'
    );
    const controls = [button('Refresh', () => load(data.provider))];
    if (modelChange) {
      const confirm = button(
        'Continue with this model',
        async () => {
          confirm.disabled = true;
          const check = ++generation;
          try {
            const fresh = await read(data.provider);
            if (check !== generation || !dialog.open) return;
            if (fresh.review === data.review) return accept();
          } catch {
            /* A read failure must go through a fresh review. */
          }
          if (check === generation && dialog.open) void load(data.provider, true);
        },
        true
      );
      controls.unshift(confirm);
    } else cancel.textContent = 'Close';
    show(title, [modelChange ? label : selector, context, preview, note], controls);
    if (stale) status.textContent = 'Memory changed. Review the updated preview before confirming.';
  }
  void load(selection?.provider || '');
  return done;
}
