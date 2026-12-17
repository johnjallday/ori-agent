// Shared by the full Vault page, Settings and the compact Vault explorer.
(() => {
  const generations = new WeakMap();
  async function locations(element, status, item, request) {
    if (!element) return;
    const token = {};
    generations.set(element, token);
    element.replaceChildren();
    element.hidden =
      !item || status?.vault_id !== item.id || !status?.available || status.locked !== false;
    if (element.hidden) return;
    element.textContent = 'Checking private workspaces…';
    try {
      const { items } = await request('/api/vault/private-index', {
        method: 'POST',
        body: { vault_id: item.id }
      });
      if (generations.get(element) !== token) return;
      if (!Array.isArray(items)) throw new Error('Private index unavailable');
      element.replaceChildren();
      if (!items.length && !item.private_items) {
        element.textContent = 'No private workspaces or drafts yet.';
        if (element.id === 'vaultModalPrivate') element.hidden = true;
        else if (item.password_protected && !item.auto_unlock) {
          const { home } = await import('./personal-vault.js');
          const hq = await home().catch(() => '');
          if (hq && generations.get(element) === token) {
            const start = document.createElement('a');
            start.href =
              '/workspace-app#' +
              encodeURIComponent(hq) +
              '::' +
              encodeURIComponent(item.id) +
              ':first';
            start.textContent = 'Start in personal HQ';
            element.append(start);
          }
        }
      }
      for (const entry of items) {
        const link = document.createElement('a');
        link.textContent = (entry.draft ? 'Draft · ' : 'Workspace · ') + entry.name;
        if (entry.draft && !entry.slug) {
          element.append('Draft unavailable. ');
          continue;
        }
        link.href =
          entry.draft && entry.slug
            ? '/workspaces/' +
              encodeURIComponent(entry.slug) +
              '#design-vault=' +
              encodeURIComponent(item.id)
            : '/workspace-app#' + encodeURIComponent(entry.id) + '::' + encodeURIComponent(item.id);
        element.append(link, ' ');
      }
      if (items.length < item.private_items)
        element.append(
          'Source connections and unavailable workspaces are not listed. Connections are excluded from exports.'
        );
    } catch {
      if (generations.get(element) === token)
        element.textContent = 'Private workspace list unavailable.';
    }
  }
  function coverage(result) {
    const count = (n, noun, plural = noun + 's') =>
      Number.isInteger(n) && n >= 0 ? `${n} ${n === 1 ? noun : plural}` : `${plural}: unknown`;
    const entries = count(result.record_count, 'entry', 'entries');
    if (result.version === 1) return entries + ' · Older bundle: no private collections or drafts.';
    return [
      entries,
      count(result.collections, 'private collection'),
      count(result.drafts, 'workspace design or draft', 'workspace designs or drafts')
    ].join(' · ');
  }
  async function restore(request, body, review = message => window.confirm(message)) {
    const options = { method: 'POST', body };
    const { result } = await request('/api/vault/import?preview=true', options);
    if (!result || ![1, 2].includes(result.version) || !Number.isInteger(result.record_count))
      throw new Error('Could not verify this backup. Nothing was restored.');
    if (result.conflict) throw new Error(`${coverage(result)}. ${result.conflict}`);
    const message = `Restore ${result.source_vault_name || 'Vault'}?\n${coverage(result)}\n\nEntries are added as copies. Private data can only be restored in a new Vault for the same workspaces. No grants, source connections or routines will be restored.`;
    if (!(await review(message))) return null;
    return request('/api/vault/import?confirm_private=true', options);
  }
  // A notification may only close a view; unlocking always requires a new
  // server-side check. Opaque frames are removed by their same-origin host.
  // Invalidate outstanding reads *before* clearing a view. A late response
  // (including a successful response from before a lock) must never repaint it.
  function session() {
    let revision = 0;
    return {
      reset() {
        revision++;
      },
      guard() {
        const start = revision;
        return () => {
          if (revision !== start) throw new DOMException('Vault view closed.', 'AbortError');
        };
      }
    };
  }
  function verify(status, id) {
    if (!id || status?.vault_id !== id || typeof status.locked !== 'boolean')
      throw new Error('Could not verify this vault. Refresh to try again.');
    return status;
  }
  // The channel carries only an ID, never unlocked data or authority.
  const channel = window.BroadcastChannel ? new BroadcastChannel('ori-vault-lock') : null;
  const clear = id => {
    if (typeof id === 'string' && id)
      window.dispatchEvent(new CustomEvent('ori:vault-locked', { detail: id }));
  };
  if (channel) channel.onmessage = event => clear(event.data);
  else
    window.addEventListener('storage', e => {
      if (e.key === 'ori.vault.lock') clear(e.newValue);
    });
  function locked(id) {
    if (channel) channel.postMessage(id);
    else {
      try {
        localStorage.setItem('ori.vault.lock', id);
        localStorage.removeItem('ori.vault.lock');
      } catch {
        /* storage unavailable; also recheck on focus */
      }
    }
    clear(id);
  }
  async function lock(id) {
    if (!id) throw new Error('Choose a vault first.');
    const response = await fetch('/api/vault/lock?vault_id=' + encodeURIComponent(id), {
      method: 'POST',
      body: '{}',
      headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new Error('Could not lock this vault. Try again.');
    locked(id);
  }
  window.OriVaultRecovery = { locations, restore, coverage, session, verify, lock, locked };
})();
