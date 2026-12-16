// Shared by the full Vault page, Settings and the compact Vault explorer.
(() => {
  const generations = new WeakMap();
  async function locations(element, status, item, request) {
    if (!element) return;
    const token = {};
    generations.set(element, token);
    element.replaceChildren();
    element.hidden = !item?.private_items || !status?.available || status.locked;
    if (element.hidden) return;
    element.textContent = 'Checking private workspaces…';
    try {
      const { items } = await request('/api/vault/private-index', {
        method: 'POST',
        body: { vault_id: item.id }
      });
      if (generations.get(element) !== token) return;
      element.textContent = 'Private workspaces: ';
      for (const entry of items) {
        const link = document.createElement('a');
        link.textContent = entry.name + (entry.draft ? ' (draft)' : '');
        link.href =
          '/workspace-app#' + encodeURIComponent(entry.id) + '::' + encodeURIComponent(item.id);
        element.append(link, ' ');
      }
      if (items.length < item.private_items)
        element.append('Some original workspaces are unavailable.');
    } catch {
      if (generations.get(element) === token)
        element.textContent = 'Private workspace list unavailable.';
    }
  }
  async function restore(request, body) {
    const options = { method: 'POST', body };
    const { result } = await request('/api/vault/import?preview=true', options);
    if (result.conflict) throw new Error(result.conflict);
    const coverage =
      result.version === 1
        ? 'Older bundle: no private collections or drafts.'
        : `${result.collections} private collections · ${result.drafts} drafts`;
    const message = `Restore ${result.source_vault_name || 'Vault'}?\n${result.record_count} entries · ${coverage}\n\nEntries are added as copies. Private data can only be restored in a new Vault for the same workspaces. No grants, source connections or routines will be restored.`;
    if (!window.confirm(message)) return null;
    return request('/api/vault/import?confirm_private=true', options);
  }
  // A notification may only close a view; unlocking always requires a new
  // server-side check. Opaque frames are removed by their same-origin host.
  const channel = window.BroadcastChannel ? new BroadcastChannel('ori-vault-lock') : null;
  const clear = id => {
    if (typeof id === 'string' && id)
      window.dispatchEvent(new CustomEvent('ori:vault-locked', { detail: id }));
  };
  if (channel) channel.onmessage = event => clear(event.data);
  function locked(id) {
    clear(id);
    channel?.postMessage(id);
  }
  window.OriVaultRecovery = { locations, restore, locked };
})();
