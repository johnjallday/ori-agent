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
  // A refused answer as an error that still says which refusal it was.
  function refusal(response, data) {
    const error = new Error(
      data?.error?.message ||
        data?.error ||
        data?.message ||
        response.statusText ||
        'Request failed'
    );
    error.status = response.status;
    error.code = String(data?.code || '');
    error.details = data?.details || {};
    return error;
  }
  // After too many wrong passwords the server makes a password wait before it
  // checks it. task sends one; say is told about the wait while it lasts, and ''
  // once it is over. A password that is only early must not look wrong, or the
  // page frozen.
  async function whileWaiting(vaultID, say, task) {
    let over = false;
    let said = false;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/vault/status?vault_id=' + encodeURIComponent(vaultID), {
          cache: 'no-store'
        });
        const seconds = Number((await response.json()).password_wait_seconds);
        if (over || !(seconds > 0)) return;
        said = true;
        say(
          `Too many wrong passwords for this vault. Ori waits ${seconds} second${seconds === 1 ? '' : 's'} before it checks this one.`
        );
      } catch {
        // The answer to the password itself says what is wrong.
      }
    }, 700);
    try {
      return await task();
    } finally {
      over = true;
      clearTimeout(timer);
      if (said) say('');
    }
  }
  // An answer that says how long a password waited or has to wait.
  const aboutWaiting = error => error.code === 'vault_password_wait';
  const escape = text =>
    String(text || '').replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
  const withheld = 'Ori uses these itself and does not show them.';
  // Nobody can type the password of the vault Ori opens by itself.
  function opensItself(item, status) {
    return Boolean(item?.auto_unlock || status?.contents_access === 'never');
  }
  // Why an open vault asks for its password. ended is what the server says
  // about a password this browser typed before.
  function whyAsked(ended) {
    return ended === 'idle'
      ? 'This vault has not been used here for a while, so Ori asks for its password again.'
      : 'This browser has not typed this vault’s password yet.';
  }
  // One record's contents, held from Reveal to Hide and nowhere else. The
  // server answers them only to a browser where the vault's password was
  // typed; any other browser is asked for it here.
  function contents({ request, url, vault, changed }) {
    let revision = 0;
    let current = null;
    // A password that still waits is taken back when nobody waits for its
    // answer: it would keep the next one waiting, or open what was hidden.
    let typed = null;
    const about = id => (id && current?.id === id ? current : null);
    function clear() {
      typed?.abort();
      revision++;
      current = null;
    }
    // A status that says the password is needed again takes back what is still
    // on screen. A password being typed stays.
    function heard(status) {
      if (current?.state !== 'shown' || status?.contents_access !== 'password') return;
      if (status.vault_id !== current.vaultID) return;
      clear();
      changed();
    }
    async function show(id) {
      typed?.abort();
      const vaultID = vault();
      const started = ++revision;
      current = { id, vaultID, state: 'loading' };
      changed();
      let next;
      try {
        const record = await request(url('/api/vault/records/' + encodeURIComponent(id)));
        if (record?.id !== id || record.vault_id !== vaultID || record.payload === undefined)
          throw new Error('Could not read this item. Refresh to try again.');
        next = { state: 'shown', record };
      } catch (error) {
        if (error.name === 'AbortError') return;
        if (started === revision && error.status === 423) {
          // Locked somewhere else, or Ori restarted, since this page looked.
          clear();
          locked(vaultID);
          return;
        }
        next =
          error.code === 'vault_password_needed'
            ? { state: 'password', ended: error.details?.contents_ended }
            : error.code === 'vault_contents_withheld'
              ? { state: 'failed', message: withheld }
              : { state: 'failed', message: error.message || 'Could not read this item.' };
      }
      if (started !== revision) return;
      current = { id, vaultID, ...next };
      changed();
    }
    async function unlock(password) {
      if (current?.state !== 'password' || current.busy) return;
      const { id, vaultID, ended } = current;
      if (!String(password || '').trim()) {
        current.message = 'Type the vault’s password first.';
        changed();
        return;
      }
      const started = ++revision;
      current = { id, vaultID, ended, state: 'password', busy: true };
      changed();
      const { signal } = (typed = new AbortController());
      const say = message => {
        if (started !== revision) return;
        current.message = message;
        changed();
      };
      try {
        await whileWaiting(vaultID, say, () =>
          request(url('/api/vault/unlock'), {
            method: 'POST',
            signal,
            body: { vault_id: vaultID, vault_password: password }
          })
        );
      } catch (error) {
        if (started !== revision || error.name === 'AbortError') return;
        const message =
          error.status === 401 && !aboutWaiting(error)
            ? 'That is not this vault’s password.'
            : error.message;
        current = { id, vaultID, ended, state: 'password', message };
        changed();
        return;
      }
      if (started === revision) await show(id);
    }
    // The line, and when it helps the password box, that stand in for contents.
    function notice(id) {
      const entry = about(id);
      if (entry?.state === 'failed') return `<p role="alert">${escape(entry.message)}</p>`;
      if (entry?.state !== 'password') return '';
      const off = entry.busy ? ' disabled' : '';
      return `<form class="vault-contents-ask" data-vault-contents-ask>
        <label>${whyAsked(entry.ended)} Type it to see what is saved here.
          <input type="password" class="form-control vault-modal-input" autocomplete="current-password"${off}></label>
        <button type="submit" class="modern-btn modern-btn-primary"${off}>${entry.busy ? 'Checking…' : 'Show contents'}</button>
        <p role="alert">${escape(entry.message)}</p>
      </form>`;
    }
    function submit(event) {
      const form = event.target.closest?.('[data-vault-contents-ask]');
      if (!form) return;
      event.preventDefault();
      const input = form.querySelector('input');
      const password = input.value;
      input.value = '';
      void unlock(password);
    }
    return {
      show,
      unlock,
      clear,
      heard,
      notice,
      submit,
      // Loading, asking or shown: the button beside it says Hide.
      open: id => Boolean(about(id) && current.state !== 'failed'),
      record: id => about(id)?.record || null
    };
  }
  const notExported =
    'This vault cannot be exported. Ori opens it itself with a password nobody has. On another Mac, connect its accounts again.';
  // current_vault_password opens the vault; bundle_password locks the file.
  // say is told about a wait, as in whileWaiting.
  async function exportBundle(request, { id, workspace, vaultPassword, bundlePassword, say }) {
    const send = () =>
      request('/api/vault/export', {
        method: 'POST',
        body: {
          vault_id: id,
          workspace_id: workspace,
          current_vault_password: vaultPassword,
          bundle_password: bundlePassword,
          confirm: true
        }
      });
    const prove = async () => {
      try {
        return await send();
      } catch (error) {
        if (error.code !== 'vault_password_needed') throw error;
        // Opened from another browser, or not used here for a while: the
        // password just typed answers for this one.
        await request('/api/vault/unlock', {
          method: 'POST',
          body: { vault_id: id, vault_password: vaultPassword }
        });
        return await send();
      }
    };
    try {
      return await (say ? whileWaiting(id, say, prove) : prove());
    } catch (error) {
      if (error.code === 'vault_contents_withheld') throw new Error(notExported);
      if (aboutWaiting(error)) throw new Error(error.message + ' Nothing was exported.');
      if (error.status === 401)
        throw new Error('That is not this vault’s password. Nothing was exported.');
      if (error.status === 423) {
        locked(id);
        throw new Error('This vault is locked. Unlock it, then export again.');
      }
      throw error;
    }
  }
  window.OriVaultRecovery = {
    exportBundle,
    notExported,
    refusal,
    contents,
    whileWaiting,
    whyAsked,
    opensItself,
    withheld,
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
