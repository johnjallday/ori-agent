import { button, link, node, progress, vaultLink } from './personal-vault.js';
import { sections, weeklyView, editor } from './observe-week.js';

const privacy = '/settings#privacy-controls';
const disclosure =
  'On sites you allow, Observe checks only the address of a focused documentation page after you opt in. No titles, page contents, private windows, history or AI. Addresses stay in Chrome and are discarded. After 12 active seconds Ori keeps one encrypted mark per topic per day for 90 days.';

export function observePanel(hq, surface) {
  const el = node('ori-observe');
  el.hq = hq;
  el.surface = surface;
  return el;
}

function chooser(state, act) {
  const fields = node('fieldset');
  fields.append(node('legend', 'Categories'));
  const choice = (text, checked) => {
    const label = node('label');
    const input = node('input');
    input.type = 'checkbox';
    input.checked = checked;
    label.append(input, text);
    fields.append(label);
    return input;
  };
  const web = choice('Web · developer.mozilla.org', state.web);
  const python = choice('Python · docs.python.org', state.python);
  const values = () => ({ web: web.checked, python: python.checked });
  const code = button(
    state.paired ? 'Replace pairing' : 'Get pairing code',
    () => act('pair', values()),
    true
  );
  const check = () => {
    code.disabled = !web.checked && !python.checked;
  };
  fields.onchange = check;
  check();
  if (state.paired) fields.append(button('Update categories', () => act('categories', values())));
  fields.append(code);
  return fields;
}

function controls(state, act) {
  const details = node('details');
  details.open = Boolean(state.code);
  details.append(
    node('summary', state.paired ? 'Manage Observe' : 'Set up Observe'),
    node('p', disclosure),
    node(
      'p',
      'Locking or pausing stops new visits. Missed visits are never added later. Chrome access is separate: use the extension to grant or remove each site.'
    )
  );
  if (state.paired) {
    details.append(
      button(state.paused ? 'Resume' : 'Pause', () => act(state.paused ? 'resume' : 'pause')),
      button('Disconnect', () => act('disconnect'))
    );
  }
  if (state.days)
    details.append(
      button('Clear private activity', () => {
        if (
          window.confirm(
            'Erase Observe days and reflections from this Vault? Global memory will not change.'
          )
        )
          act('clear');
      })
    );
  if (state.code) {
    const input = node('input');
    input.readOnly = true;
    input.setAttribute('aria-label', 'One-time pairing code');
    input.value = `${location.port || '80'}.${state.code}`;
    input.onclick = () => input.select();
    details.append(
      node('p', 'Paste into Observe for Ori within five minutes. Keep this code private.'),
      input,
      button('Cancel pairing', () => act('cancel'))
    );
  } else {
    details.append(
      node(
        'p',
        'In Chrome → Extensions, turn on Developer mode and load the unpacked Observe for Ori 1.x folder. Open its options, allow the matching sites, then paste a code from here.'
      ),
      chooser(state, act)
    );
  }
  return details;
}

// A moved or closed station owns no long-lived private state. The stream
// carries invalidations only; render exclusively from a fresh authorized read.
export function mountObserve(host) {
  const { hq, surface } = host;
  const controller = new AbortController();
  const { signal } = controller;
  let section = 'Overview';
  const memory = surface === 'memory';
  let serial = 0,
    stream,
    timer;
  function clear() {
    serial++;
    clearTimeout(timer);
    host.replaceChildren();
  }
  function navigation() {
    if (!memory) return;
    host.dataset.view = section;
    const nav = node('nav');
    nav.setAttribute('aria-label', 'Memory views');
    for (const name of sections) {
      const item = button(name, () => {
        section = name;
        clear();
        refresh();
      });
      item.setAttribute('aria-pressed', String(name === section));
      nav.append(item);
    }
    host.append(nav);
  }
  function unavailable(message, href = privacy) {
    clear();
    navigation();
    if (memory && section === 'Saved') host.append(weeklyView({}, section));
    host.append(
      node('strong', 'Observe · Chrome'),
      node('p', message),
      link('Privacy & Controls', href),
      button('Refresh', refresh)
    );
  }
  async function load(action = 'view', extra = {}, version = '') {
    const id = progress(hq).id;
    if (!id) {
      unavailable(
        'Optional weekly reflections. Choose an unlocked Personal Vault to begin. ' + disclosure
      );
      return;
    }
    const moveFocus = host.contains(document.activeElement);
    if (['confirm', 'cancel-review'].includes(action)) clear();
    const token = ++serial;
    try {
      const response = await fetch('/api/observe', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, hq, vault: id, version, ...extra })
      });
      const state = await response.json();
      if (signal.aborted || token !== serial || id !== progress(hq).id) return;
      if (response.status === 423) {
        unavailable(
          'Unlock your Personal Vault to see private activity. Global memory is still available.'
        );
        host.append(link('Unlock Vault', vaultLink(id)));
        return;
      }
      if (!response.ok || !state.version) throw new Error();
      const open = host.querySelector('details')?.open;
      clear();
      const act = (name, data) => void load(name, data, state.version);
      if (action === 'confirm') {
        section = 'Saved';
        host.dispatchEvent(new Event('observe-saved', { bubbles: true }));
      }
      navigation();
      if (state.review) {
        host.append(editor(state, extra.index, act));
        host.querySelector('input').focus();
        timer = setTimeout(() => {
          clear();
          refresh();
        }, 300000);
        return;
      }
      if (memory) host.append(weeklyView(state, section, act));
      if (action === 'confirm') {
        const notice = node('p', 'Saved to Global memory.');
        notice.setAttribute('role', 'status');
        host.prepend(notice);
      }
      const title = node(
        'strong',
        `Observe · ${state.paired ? (state.paused ? 'Paused' : 'Chrome paired') : 'Not connected'}`
      );
      const panel = controls(state, act);
      panel.open ||= open || surface === 'onboarding';
      host.append(title, panel);
      if (state.code) {
        host.querySelector('input[readonly]').select();
        timer = setTimeout(refresh, 300000);
      } else if (moveFocus && memory)
        host.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
    } catch {
      if (token === serial && !signal.aborted)
        unavailable(
          ['review', 'confirm'].includes(action)
            ? 'Review expired or Global memory unavailable. Check Global memory before trying again.'
            : 'Could not verify this view. Check your selected Vault and refresh.'
        );
    }
  }
  function refresh() {
    void load();
  }
  function stop() {
    stream?.close();
    stream = null;
    clear();
  }
  function start() {
    stop();
    if (!progress(hq).id) return refresh();
    stream = new EventSource('/api/observe/changes');
    stream.onmessage = () => {
      clear();
      refresh();
    };
    stream.onerror = () => unavailable('Connection lost. Private activity is hidden.');
  }
  window.addEventListener('ori:vault-locked', start, { signal });
  window.addEventListener('ori:vault-default', start, { signal });
  window.addEventListener(
    'storage',
    e => {
      if (e.key === 'ori.private-home.' + hq) start();
    },
    { signal }
  );
  window.addEventListener('pagehide', stop, { signal });
  window.addEventListener(
    'pageshow',
    e => {
      if (e.persisted) start();
    },
    { signal }
  );
  window.addEventListener(
    'focus',
    () => {
      if (!host.querySelector('details')) start();
    },
    { signal }
  );
  start();
  return () => {
    controller.abort();
    stop();
  };
}

if (typeof customElements !== 'undefined' && !customElements.get('ori-observe')) {
  customElements.define(
    'ori-observe',
    class extends HTMLElement {
      connectedCallback() {
        this.stop = mountObserve(this);
      }
      disconnectedCallback() {
        this.stop?.();
      }
    }
  );
}
