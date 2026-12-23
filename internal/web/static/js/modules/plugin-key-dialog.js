// Ori's own screen for a key that a plugin dashboard's outside requests use
// (plugin dashboards PRD 31, 34, 35). It is drawn in Ori's page, above or
// beside a plugin's frame and never inside it. The key goes from this field
// straight to Ori's server, which keeps it in the vault: no frame message, log
// line or answer ever carries it, and nothing here stores or prints it.

// The outside.fetch refusals Ori answers with its own banner.
const KEY_REFUSALS = new Set(['key_missing', 'vault_locked']);

function text(value) {
  return typeof value === 'string' ? value : '';
}

export function isKeyRefusal(code) {
  return KEY_REFUSALS.has(text(code));
}

function keysPath(pluginId, keyId) {
  const base = '/api/plugins/' + encodeURIComponent(pluginId) + '/keys';
  return keyId ? base + '/' + encodeURIComponent(keyId) : base;
}

async function jsonRequest(fetchImpl, method, url, body) {
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
  } catch (_error) {
    return { ok: false, code: 'network_error', message: 'Ori could not be reached. Try again.' };
  }
  let data = {};
  try {
    data = await response.json();
  } catch (_error) {
    data = {};
  }
  if (response.ok) return { ok: true, data };
  const error = data && typeof data.error === 'object' && data.error ? data.error : data;
  return {
    ok: false,
    status: response.status,
    code: text(error?.code),
    message: text(error?.message) || (typeof data?.error === 'string' ? data.error : ''),
    details: error?.details && typeof error.details === 'object' ? error.details : {}
  };
}

/** The declared keys of one plugin with their states, and the vaults. */
export async function readPluginKeys(fetchImpl, pluginId) {
  const result = await jsonRequest(fetchImpl, 'GET', keysPath(pluginId));
  if (!result.ok) return { ok: false, keys: [], vaults: [], message: result.message };
  return {
    ok: true,
    keys: Array.isArray(result.data?.keys) ? result.data.keys : [],
    vaults: Array.isArray(result.data?.vaults) ? result.data.vaults : []
  };
}

/**
 * The words of Ori's banner above a dashboard whose outside request was
 * refused for its key. `key` is the declared key's state, when known.
 */
export function keyBanner(code, key, pageLabel) {
  const label = text(key?.label) || 'key';
  const host = text(key?.host);
  const page = text(pageLabel) || 'This page';
  if (code === 'vault_locked') {
    const vault = text(key?.vault_name);
    return {
      code,
      message:
        'The vault ' +
        (vault ? '“' + vault + '” ' : '') +
        'that keeps your ' +
        label +
        ' is locked, so “' +
        page +
        '” cannot use it.',
      action: 'Unlock'
    };
  }
  return {
    code: 'key_missing',
    message:
      '“' + page + '” needs your ' + label + (host ? '. Ori sends it only to ' + host + '.' : '.'),
    action: 'Add key'
  };
}

/**
 * What the dialog asks for. A key in a locked vault asks only for that
 * vault's password. Otherwise it asks for the key, and for a vault: none to
 * choose when the key already has one, a new one when there is none, the
 * only one, or a choice among several.
 */
export function keyDialogPlan(key, vaults, mode = '') {
  const list = (Array.isArray(vaults) ? vaults : []).filter(vault => vault && text(vault.id));
  if (key?.state === 'locked' || mode === 'unlock') {
    return {
      kind: 'unlock',
      vault: { id: text(key?.vault_id), name: text(key?.vault_name), locked: true }
    };
  }
  let vault;
  if (key?.state === 'set') vault = { kind: 'stay', name: text(key.vault_name) };
  else if (list.length === 0) vault = { kind: 'create' };
  else if (list.length === 1) vault = { kind: 'single', option: list[0] };
  else vault = { kind: 'choose', options: list };
  return { kind: 'enter', replacing: key?.state === 'set', vault };
}

/**
 * Unlock one vault with its password. `say` is told when the password has to
 * wait after too many wrong ones, and '' once the wait is over.
 */
export async function unlockVault(fetchImpl, vaultId, password, say = null) {
  const send = () =>
    jsonRequest(fetchImpl, 'POST', '/api/vault/unlock', {
      vault_id: vaultId,
      vault_password: password
    });
  const whileWaiting = say && globalThis.OriVaultRecovery?.whileWaiting;
  const result = await (whileWaiting ? whileWaiting(vaultId, say, send) : send());
  if (result.ok) return { ok: true };
  return {
    ok: false,
    message: result.message || 'Ori could not unlock that vault. Check the password and try again.'
  };
}

/**
 * Store the key. `vault` is null (the key's own vault, or the only one), or
 * { create: { name, password } }, or { id, password } where password unlocks
 * a locked vault first. The answer is the key's state or the step still
 * needed, never the key. `say` is as for unlockVault.
 */
export async function submitKey(fetchImpl, pluginId, keyId, value, vault = null, say = null) {
  let vaultId = '';
  if (vault?.create) {
    const created = await jsonRequest(fetchImpl, 'POST', '/api/vault/vaults', {
      name: text(vault.create.name).trim(),
      vault_password: text(vault.create.password)
    });
    const record = created.data?.vault || created.data?.data?.vault || null;
    if (!created.ok || !text(record?.id)) {
      return {
        ok: false,
        code: 'vault_create_failed',
        message: created.message || 'Ori could not create that vault. Try again.'
      };
    }
    vaultId = record.id;
  } else if (vault?.id) {
    vaultId = text(vault.id);
    if (text(vault.password)) {
      const unlocked = await unlockVault(fetchImpl, vaultId, vault.password, say);
      if (!unlocked.ok) return { ok: false, code: 'vault_locked', message: unlocked.message };
    }
  }
  const stored = await jsonRequest(fetchImpl, 'PUT', keysPath(pluginId, keyId), {
    value: text(value),
    ...(vaultId ? { vault_id: vaultId } : {})
  });
  if (stored.ok) return { ok: true, key: stored.data?.key || null };
  return {
    ok: false,
    code: stored.code,
    message: stored.message || 'Ori could not save the key.',
    details: stored.details || {}
  };
}

/** Remove the user's key for one declared key, from every vault. */
export async function removeKey(fetchImpl, pluginId, keyId) {
  const result = await jsonRequest(fetchImpl, 'DELETE', keysPath(pluginId, keyId));
  return result.ok
    ? { ok: true, removed: Number(result.data?.removed || 0) }
    : { ok: false, message: result.message || 'Ori could not remove the key.' };
}

// ---- the dialog ----------------------------------------------------------

function node(doc, tag, className, content) {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined) element.textContent = content;
  return element;
}

function field(doc, labelText, type, attributes = {}) {
  const label = node(doc, 'label', 'plugin-key-field');
  const caption = node(doc, 'span', 'plugin-key-field-label', labelText);
  label.appendChild(caption);
  const input = node(doc, 'input', 'form-control');
  input.type = type;
  for (const [name, value] of Object.entries(attributes)) input.setAttribute(name, value);
  label.appendChild(input);
  return { label, input, caption };
}

/**
 * Open Ori's key dialog for one declared key. Resolves true once the key is
 * saved (or its vault unlocked), false when the user cancels.
 */
export async function openPluginKeyDialog({
  document: doc = globalThis.document,
  fetch: fetchImpl = globalThis.fetch?.bind(globalThis),
  pluginId,
  keyId,
  pageLabel = '',
  trigger = null,
  mode = ''
} = {}) {
  if (!doc || !fetchImpl || !pluginId || !keyId) return false;
  const state = await readPluginKeys(fetchImpl, pluginId);
  const key = state.keys.find(entry => text(entry?.id) === keyId);
  if (!key) return false;
  doc.querySelector?.('dialog[data-plugin-key-dialog]')?.remove?.();

  return new Promise(resolve => {
    let plan = keyDialogPlan(key, state.vaults, mode);
    let settled = false;
    let busy = false;
    const dialog = node(doc, 'dialog', 'plugin-key-dialog ui-section');
    dialog.setAttribute('data-plugin-key-dialog', '');
    dialog.setAttribute('aria-labelledby', 'pluginKeyDialogTitle');
    const eyebrow = node(doc, 'small', 'plugin-key-eyebrow', 'Plugin key · ' + pluginId);
    const title = node(doc, 'h2', 'plugin-key-title');
    title.id = 'pluginKeyDialogTitle';
    const intro = node(doc, 'p', 'plugin-key-intro');
    const body = node(doc, 'div', 'plugin-key-body');
    const message = node(doc, 'p', 'plugin-key-message');
    message.setAttribute('role', 'status');
    const footer = node(doc, 'footer', 'plugin-key-actions');
    const primary = node(doc, 'button', 'modern-btn modern-btn-primary');
    primary.type = 'button';
    primary.setAttribute('data-plugin-key-save', '');
    const cancel = node(doc, 'button', 'modern-btn modern-btn-secondary', 'Cancel');
    cancel.type = 'button';
    footer.append(primary, cancel);
    dialog.append(eyebrow, title, intro, body, message, footer);

    const finish = saved => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close?.();
      dialog.remove();
      if (trigger?.isConnected) trigger.focus?.();
      resolve(saved);
    };
    dialog.addEventListener('close', () => finish(false));
    cancel.addEventListener('click', () => finish(false));

    let inputs = {};
    const render = () => {
      body.replaceChildren();
      inputs = {};
      const host = text(key.host);
      const header = text(key.header);
      if (plan.kind === 'unlock') {
        title.textContent = 'Unlock your vault';
        intro.textContent =
          'Your ' +
          text(key.label) +
          ' is kept in the vault “' +
          text(plan.vault.name) +
          '”. Unlock it so ' +
          (text(pageLabel) ? '“' + pageLabel + '”' : 'the page') +
          ' can use the key.';
        const password = field(doc, 'Password for ' + text(plan.vault.name), 'password', {
          autocomplete: 'current-password'
        });
        inputs.password = password.input;
        body.appendChild(password.label);
        primary.textContent = 'Unlock';
        return;
      }
      title.textContent = (plan.replacing ? 'Replace your ' : 'Add your ') + text(key.label);
      intro.textContent =
        'Ori keeps it in your vault and sends it only to ' +
        host +
        ', in the ' +
        header +
        ' header. The plugin’s page never sees it.';
      const value = field(doc, text(key.label), 'password', {
        autocomplete: 'off',
        spellcheck: 'false',
        autocapitalize: 'off',
        'data-plugin-key-value': ''
      });
      inputs.value = value.input;
      body.appendChild(value.label);
      const vault = plan.vault;
      if (vault.kind === 'stay') {
        body.appendChild(
          node(doc, 'p', 'plugin-key-note', 'Kept in your vault “' + vault.name + '”.')
        );
      } else if (vault.kind === 'create') {
        body.appendChild(
          node(
            doc,
            'p',
            'plugin-key-note',
            'You have no vault yet. Ori creates one to keep the key.'
          )
        );
        const name = field(doc, 'Vault name', 'text', { autocomplete: 'off' });
        name.input.value = 'Personal';
        const password = field(doc, 'Vault password', 'password', {
          autocomplete: 'new-password',
          'aria-describedby': 'pluginKeyPasswordRule'
        });
        const rule = node(doc, 'p', 'plugin-key-note', 'At least 12 characters.');
        rule.id = 'pluginKeyPasswordRule';
        inputs.createName = name.input;
        inputs.createPassword = password.input;
        body.append(name.label, password.label, rule);
      } else {
        const options = vault.kind === 'single' ? [vault.option] : vault.options;
        let select = null;
        if (vault.kind === 'choose') {
          const chooser = node(doc, 'label', 'plugin-key-field');
          chooser.appendChild(node(doc, 'span', 'plugin-key-field-label', 'Keep it in the vault'));
          select = node(doc, 'select', 'form-select');
          select.setAttribute('data-plugin-key-vault', '');
          for (const option of options) {
            const choice = node(
              doc,
              'option',
              '',
              text(option.name) + (option.locked ? ' (locked)' : '')
            );
            choice.value = text(option.id);
            select.appendChild(choice);
          }
          chooser.appendChild(select);
          body.appendChild(chooser);
          inputs.vault = select;
        } else {
          body.appendChild(
            node(
              doc,
              'p',
              'plugin-key-note',
              'Kept in your vault “' + text(vault.option.name) + '”.'
            )
          );
        }
        const password = field(doc, 'Vault password', 'password', {
          autocomplete: 'current-password'
        });
        const chosen = () =>
          options.find(
            option => text(option.id) === (select ? select.value : text(vault.option.id))
          );
        const showPassword = () => {
          const option = chosen();
          password.label.hidden = !option?.locked;
          password.caption.textContent = 'Password for ' + text(option?.name);
        };
        select?.addEventListener('change', showPassword);
        inputs.password = password.input;
        inputs.chosen = chosen;
        body.appendChild(password.label);
        showPassword();
      }
      primary.textContent = plan.replacing ? 'Replace key' : 'Save key';
    };

    const submit = async () => {
      if (busy) return;
      busy = true;
      primary.disabled = true;
      message.textContent = '';
      const say = words => (message.textContent = words);
      try {
        if (plan.kind === 'unlock') {
          const unlocked = await unlockVault(fetchImpl, plan.vault.id, inputs.password.value, say);
          if (!unlocked.ok) {
            message.textContent = unlocked.message;
            return;
          }
          finish(true);
          return;
        }
        let vault = null;
        if (plan.vault.kind === 'create') {
          if (!inputs.createName.value.trim() || !inputs.createPassword.value) {
            message.textContent = 'Enter a name and a password for the new vault.';
            return;
          }
          vault = {
            create: { name: inputs.createName.value, password: inputs.createPassword.value }
          };
        } else if (plan.vault.kind === 'single' || plan.vault.kind === 'choose') {
          const option = inputs.chosen();
          vault = { id: text(option?.id), password: option?.locked ? inputs.password.value : '' };
          if (option?.locked && !vault.password) {
            message.textContent = 'Enter the password for “' + text(option.name) + '”.';
            return;
          }
        }
        const saved = await submitKey(fetchImpl, pluginId, keyId, inputs.value.value, vault, say);
        if (saved.ok) {
          inputs.value.value = '';
          finish(true);
          return;
        }
        message.textContent = saved.message;
        if (saved.code === 'vault_locked' && saved.details?.vault_id) {
          // The key already lives in that vault: unlock it, then save again.
          plan = {
            kind: 'enter',
            replacing: plan.replacing,
            vault: {
              kind: 'single',
              option: { id: saved.details.vault_id, name: saved.details.vault_name, locked: true }
            }
          };
          const value = inputs.value.value;
          render();
          inputs.value.value = value;
        } else if (saved.code === 'vault_required') {
          const latest = await readPluginKeys(fetchImpl, pluginId);
          const value = inputs.value.value;
          plan = keyDialogPlan({ ...key, state: 'missing' }, latest.vaults);
          render();
          inputs.value.value = value;
        }
      } finally {
        busy = false;
        primary.disabled = false;
      }
    };
    primary.addEventListener('click', () => void submit());
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Enter' && event.target?.tagName === 'INPUT') {
        event.preventDefault?.();
        void submit();
      }
    });

    render();
    doc.body.appendChild(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    (inputs.value || inputs.password)?.focus?.();
  });
}
