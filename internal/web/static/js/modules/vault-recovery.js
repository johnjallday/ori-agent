// Shared by the full Vault page, Settings and the compact Vault explorer.
(() => {
  const generations = new WeakMap();
  async function locations(element, status, item, request) {
    if (!element) return;
    const token = {};
    generations.set(element, token);
    if (element.dataset) delete element.dataset.complete;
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
      let complete = items.length >= (item.private_items || 0);
      for (const entry of items) {
        const link = document.createElement('a');
        link.textContent = (entry.draft ? 'Draft · ' : 'Workspace · ') + entry.name;
        if (entry.draft) {
          // The private index also contains applied designs and cancellation
          // markers. Only the workspace guide knows which can be resumed.
          const guide =
            entry.slug &&
            (await request('/api/workspace-app', {
              method: 'POST',
              body: { workspace: entry.id, action: 'guide', mode: 'status', vault: item.id }
            }).catch(() => null));
          if (generations.get(element) !== token) return;
          if (!guide || !Number.isInteger(guide.draft)) {
            complete = false;
            element.append('Draft status unavailable. ');
          }
          if (!guide?.id || !Number.isInteger(guide.draft)) continue;
        }
        link.href =
          entry.draft && entry.slug
            ? '/workspaces/' +
              encodeURIComponent(entry.slug) +
              '#design-vault=' +
              encodeURIComponent(item.id)
            : '/workspace-app#' + encodeURIComponent(entry.id) + '::' + encodeURIComponent(item.id);
        if (element.id === 'vaultPagePrivate') {
          const art = document.createElement('img');
          art.src = entry.draft ? '/icons/vault-draft.svg' : '/icons/vault-workspace.svg';
          art.alt = '';
          const label = document.createElement('strong');
          label.textContent = entry.name;
          const action = document.createElement('span');
          action.textContent = entry.draft ? 'Resume draft →' : 'Open workspace →';
          link.className = entry.draft ? 'pv-place pv-draft' : 'pv-place';
          link.replaceChildren(art, label, action);
        }
        element.append(link, ' ');
      }
      if (element.dataset && complete) element.dataset.complete = 'true';
      if (!element.textContent) element.textContent = 'No private workspaces or drafts yet. ';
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
  const importLimit = 100 * 1024 * 1024;
  function exportNotice(blob) {
    return blob.size > importLimit
      ? 'This download exceeds the 100 MiB restore limit. It cannot be restored here. Export smaller workspace backups.'
      : '';
  }
  function canRestoreInto(item, status) {
    return Boolean(
      item?.id &&
      !item.auto_unlock &&
      status?.vault_id === item.id &&
      status.available &&
      status.locked === false
    );
  }
  async function restore(request, body, review = message => window.confirm(message)) {
    if (body.get?.('file')?.size > importLimit)
      throw new Error('This backup exceeds the 100 MiB restore limit. Nothing was restored.');
    const options = { method: 'POST', body };
    const { result } = await request('/api/vault/import?preview=true', options);
    const validCount = n => Number.isSafeInteger(n) && n >= 0;
    if (
      !result ||
      ![1, 2].includes(result.version) ||
      !validCount(result.record_count) ||
      (result.version === 2 && (!validCount(result.collections) || !validCount(result.drafts)))
    )
      throw new Error('Could not verify this backup. Nothing was restored.');
    if (result.conflict) throw new Error(`${coverage(result)}. ${result.conflict}`);
    const message = `Restore ${result.source_vault_name || 'Vault'}?\n${coverage(result)}\n\nEntries are added as copies. Private data can only be restored in a new Vault for the same workspaces. No grants, source connections or routines will be restored.`;
    if (!(await review(message))) return null;
    try {
      return await request('/api/vault/import?confirm_private=true', options);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      const warning = new Error(
        'Restore not confirmed. A vault, folders or items may already have been added. Check the vault before retrying to avoid duplicates. ' +
          error.message
      );
      warning.partialRestore = true;
      throw warning;
    }
  }
  // Publish a folder tree only with its matching complete record list. A
  // partial tree would make destructive actions appear safe on a loading folder.
  async function inventory(request, url, id) {
    const [{ folders }, { records }] = await Promise.all([
      request(url('/api/vault/folders')),
      request(url('/api/vault/records'))
    ]);
    if (!Array.isArray(folders) || !Array.isArray(records) || records.some(r => r.vault_id !== id))
      throw new Error('Saved items and folders unavailable.');
    return { folders, records, recordIndex: new Map(records.map(r => [r.id, r])) };
  }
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
    try {
      const response = await fetch('/api/vault/lock?vault_id=' + encodeURIComponent(id), {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        body: '{}',
        headers: { 'Content-Type': 'application/json' }
      });
      if (!response.ok) throw new Error('Could not confirm lock. Check this vault and try again.');
    } finally {
      // The server may already have locked before a failed or lost reply.
      // This notification only conceals data; viewers reverify with the server.
      locked(id);
    }
  }
  window.OriVaultRecovery = {
    locations,
    inventory,
    restore,
    coverage,
    exportNotice,
    canRestoreInto,
    session,
    verify,
    lock,
    locked
  };
})();
