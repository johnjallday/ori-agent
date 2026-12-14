import { workspaceRootURL } from './workspace-routes.js';

// The server checks isolation and the actual destination. The general catalog
// supplies labels and models only, never permission to use another provider.
export function inboxModelChoices(allowed, catalog) {
  const names = new Set(allowed);
  return catalog.flatMap(provider => {
    if (!provider.available || !names.has(provider.name)) return [];
    return (provider.models || [])
      .filter(model => model.value && model.provider === provider.name)
      .map(model => ({
        label: `${provider.display_name || provider.name} · ${model.label || model.value}`,
        model: model.value,
        provider: provider.name
      }));
  });
}

export function offerInboxModel(
  setup,
  { workspaceId, slug, request, node, button, recovery, current, check }
) {
  const { lead, providers = [] } = setup;
  function link(label, href) {
    const a = node('a', label + ' ↗');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }
  const keys = link('API Keys', '/settings#api-keys');
  const title = `Configure ${lead}`;
  // Never change a shared library profile from the Inbox. Its existing editor
  // opens separately so the draft and attachments stay in this dialog.
  if (!setup.workspace_copy) {
    if (slug) {
      const search = new URLSearchParams({ editAgentModel: lead });
      recovery.prepend(link(title, workspaceRootURL(slug, { search })));
    }
    recovery.append(
      keys,
      node('p', 'After saving, return here and choose Check again.', 'dm-note')
    );
    return;
  }
  const configure = button(title, open, 'dm-primary');
  recovery.prepend(configure);
  recovery.append(keys);
  async function open() {
    const note = node('p', 'Checking available models…', 'dm-note');
    note.setAttribute('role', 'status');
    const back = button('Cancel', () => {
      recovery.replaceChildren(
        configure,
        button('Check again', () => check()),
        keys
      );
      configure.focus();
    });
    recovery.replaceChildren(note, back, keys);
    back.focus();
    const active = () => current() && recovery.contains(note);
    let choices;
    try {
      const catalog = providers.length ? (await request('/api/providers')).providers : [];
      choices = inboxModelChoices(providers, catalog);
    } catch {
      if (active()) note.textContent = 'Couldn’t load models. Cancel and try again.';
      return;
    }
    if (!active()) return;
    if (!choices.length) {
      note.textContent =
        'No compatible models are available. Add an API key or set up a local model, then check again.';
      recovery.replaceChildren(
        note,
        keys,
        button('Check again', () => check())
      );
      return;
    }
    note.textContent = `This changes ${lead}’s model for the whole workspace. Saving won’t send your question or files.`;
    const select = node('select');
    select.setAttribute('aria-label', `Model for ${lead}`);
    select.append(node('option', 'Choose a model…'));
    for (const choice of choices) select.append(node('option', choice.label));
    const save = button(
      'Save model',
      async () => {
        const choice = choices[select.selectedIndex - 1];
        if (!choice || !active()) return;
        save.disabled = back.disabled = select.disabled = true;
        try {
          const url = `/api/workspaces/${encodeURIComponent(workspaceId)}/agents/${encodeURIComponent(lead)}`;
          await request(url, { model: choice.model, llm_provider: choice.provider }, 'PATCH');
          if (active())
            void check('Model saved. Review the recipient and permissions before sending.');
        } catch {
          if (!active()) return;
          note.textContent =
            'Couldn’t confirm the change. Cancel and check again. Nothing was sent to the agent.';
          back.disabled = false;
          back.focus();
        }
      },
      'dm-primary'
    );
    save.disabled = true;
    select.onchange = () => {
      save.disabled = select.selectedIndex === 0;
    };
    recovery.replaceChildren(note, select, save, back, keys);
    select.focus();
  }
}
