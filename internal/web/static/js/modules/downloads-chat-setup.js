import { workspaceRootURL } from './workspace-routes.js';

// The server checks isolation and the API destination or CLI sign-in. The catalog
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

/** While a model is being chosen, Escape cancels that and not the view. */
export function cancelOnEscape(panel, cancel) {
  panel.onkeydown = cancel
    ? event => {
        if (
          event.key !== 'Escape' ||
          event.isComposing ||
          event.defaultPrevented ||
          !cancel.isConnected
        )
          return;
        event.preventDefault();
        cancel.click();
      }
    : null;
}

// `chat` says whether a conversation would start over. A request from a file's
// card has none: it waits there until it is allowed.
export function offerInboxModel(
  setup,
  {
    workspaceId,
    manager,
    slug,
    request,
    node,
    button,
    slot,
    recovery,
    current,
    check,
    model,
    editing,
    chat = true
  }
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
  const edit = button(model ? 'Edit model' : 'Configure', open, 'dm-edit-model');
  if (!model) edit.setAttribute('aria-label', `Configure ${lead}`);
  edit.setAttribute('aria-expanded', 'false');
  slot.append(edit);
  if (!model) recovery.append(keys);

  async function open() {
    const previous = Array.from(recovery.childNodes);
    const note = node('p', 'Checking available models…', 'dm-note');
    note.setAttribute('role', 'status');
    const back = button('Cancel', () => {
      editing(false);
      recovery.replaceChildren(...previous);
      edit.setAttribute('aria-expanded', 'false');
      edit.focus();
    });
    edit.setAttribute('aria-expanded', 'true');
    editing(true, back);
    const recheck = button('Check again', () => check());
    recovery.replaceChildren(note, back, keys);
    back.focus();
    // A shared profile uses the existing editor. No global write from Inbox.
    if (!setup.workspace_copy) {
      note.textContent = chat
        ? `After editing ${lead} in the workspace, check again to start a new conversation. Your draft stays here.`
        : `After editing ${lead} in the workspace, check again. Your request stays here.`;
      if (slug) {
        const search = new URLSearchParams({ editAgentModel: lead });
        recovery.insertBefore(
          link('Open workspace editor', workspaceRootURL(slug, { search })),
          back
        );
      }
      recovery.append(recheck);
      return;
    }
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
        'No compatible models are available. Check your Codex sign-in, add an API key or set up a local model, then check again.';
      recovery.append(recheck);
      return;
    }
    note.textContent =
      `This changes ${lead}’s model for the whole workspace. ` +
      (model && chat
        ? 'Saving starts a new conversation and clears read access. Your draft stays here.'
        : 'Saving won’t send your question or files.');
    const select = node('select');
    select.setAttribute('aria-label', `Model for ${lead}`);
    select.append(node('option', 'Choose a model…'));
    for (const choice of choices) select.append(node('option', choice.label));
    const selected =
      choices.findIndex(c => c.model === model && c.provider === setup.provider_id) + 1;
    select.selectedIndex = selected;
    const save = button(
      'Save model',
      async () => {
        const choice = choices[select.selectedIndex - 1];
        if (!choice || !active() || save.disabled) return;
        save.disabled = back.disabled = select.disabled = true;
        try {
          const url = `/api/workspaces/${encodeURIComponent(workspaceId)}/agents/${encodeURIComponent(lead)}`;
          await request(
            url,
            { model: choice.model, llm_provider: choice.provider, ...(manager ? { manager } : {}) },
            'PATCH'
          );
          if (active())
            void check(
              chat
                ? 'Model saved. Review the recipient and permissions before sending.'
                : 'Model saved. Nothing was sent.'
            );
        } catch {
          if (!active()) return;
          note.textContent = 'Couldn’t confirm the change. Check again before sending.';
          recovery.replaceChildren(note, recheck);
          recheck.focus();
        }
      },
      'dm-primary'
    );
    save.disabled = true;
    select.onchange = () => {
      save.disabled = select.selectedIndex === 0 || select.selectedIndex === selected;
    };
    recovery.replaceChildren(note, select, save, back, keys);
    select.focus();
  }
}
