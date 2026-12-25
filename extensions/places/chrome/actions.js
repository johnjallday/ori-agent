// Only the action popup reads the tab URL, under Chrome's temporary activeTab grant.
export function pageKind(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return {};
  }
  if (url.username || url.password) return {};
  if (
    url.protocol === 'http:' &&
    ['localhost', '127.0.0.1'].includes(url.hostname) &&
    url.port &&
    url.pathname === '/'
  )
    return { home: url.origin };
  if (url.protocol !== 'https:' || url.port) return {};
  const maps =
    url.hostname === 'maps.google.com' ||
    (['google.com', 'www.google.com'].includes(url.hostname) &&
      /^\/maps(?:\/|$)/.test(url.pathname));
  return maps ? { maps: true } : {};
}

// Same dropped-pin exclusions as Ori’s maps-links.js. The unpacked extension is standalone.
const PLUS_CODE = /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}(?:\s|,|$)/i;
const DEGREES = /\p{Nd}\s*°.*\p{Nd}/u;
const NUMBER_PAIR =
  /^[^\p{L}\p{Nd}]*\p{Nd}{1,3}(?:[.,٫]\p{Nd}+)?[^\p{L}\p{Nd}]*[NSEW]?[^\p{L}\p{Nd}]+\p{Nd}{1,3}(?:[.,٫]\p{Nd}+)?[^\p{L}\p{Nd}]*[NSEW]?$/iu;

// Rebuild a destination rather than handing over a signed-in browsing URL.
// Keep only the public place name and, if present, one Maps feature number.
// Never carry an account, camera position, directions, query or fragment.
export function placeDraft(raw) {
  if (!pageKind(raw).maps) return null;
  const { pathname } = new URL(raw);
  const match = /^\/maps\/(?:u\/\d+\/)?place\/([^/]+)(?:\/|$)/.exec(pathname);
  if (!match) return null;
  let name, suffix;
  try {
    suffix = decodeURIComponent(pathname.slice(match[0].length));
    name = decodeURIComponent(match[1].replaceAll('+', ' ')).trim();
  } catch {
    return null;
  }
  if (
    !name ||
    [...name].length > 200 ||
    PLUS_CODE.test(name) ||
    DEGREES.test(name) ||
    (/[.,٫]/.test(name) && NUMBER_PAIR.test(name)) ||
    /[\p{Cc}\p{Cf}\\/?#]/u.test(name) ||
    /^(?:@|data=|[+\-\d.°' "]+[,°]|0x[\da-f]+:)/i.test(name)
  )
    return null;
  const ids = new Set();
  for (const part of suffix.matchAll(/!1s0x([^!/?#]+)/gi)) {
    const id = /^[0-9a-f]{1,16}:(0x[0-9a-f]{1,16})$/i.exec(part[1]);
    if (!id) return null;
    ids.add(BigInt(id[1]).toString());
  }
  if (ids.size > 1 || ids.has('0')) return null;
  const path = ids.size
    ? '?cid=' + [...ids][0]
    : '/place/' + encodeURIComponent(name).replaceAll('%20', '+');
  return { name, url: 'https://www.google.com/maps' + path };
}

// A single popup press allows this exact top-level document to ask if the
// popup is still present, then collect the draft once the dialog is ready.
// No place data travels with the initial injection or survives the popup.
export function deliveryListener(home, request, draft, connected, extensionId) {
  let phase = 'check';
  return (message, sender, respond) => {
    if (
      !phase ||
      message?.nonce !== request.nonce ||
      message.phase !== phase ||
      sender.id !== extensionId ||
      sender.frameId !== 0 ||
      sender.tab?.id !== home.tabId ||
      sender.documentId !== home.documentId ||
      sender.origin !== home.origin ||
      Date.now() >= request.expires
    )
      return false;
    const sending = phase === 'deliver';
    phase = null;
    connected().then(
      ok => {
        if (!ok || Date.now() >= request.expires) return respond(null);
        if (!sending) phase = 'deliver';
        respond({ allowed: true, draft: sending ? draft : null });
      },
      () => respond(null)
    );
    return true;
  };
}

// Executed by Chrome only in the selected local Home document. This function
// has no closure when injected. It never clicks Save or accesses a site's DOM.
export async function onHome(origin, action, request) {
  if (self !== top || location.origin !== origin || location.pathname !== '/') return 'stale';
  const modal = document.querySelector('body > #savedLinksModal');
  const saved = document.querySelector('.saved-links-control [data-saved-links="library"]');
  const places = modal?.querySelector('[data-pane-button="places"]');
  const lists = modal?.querySelector('[data-import-button]');
  if (!saved || !places || !lists || !modal.querySelector('#savedLinksForm')) return 'stale';
  if (Date.now() >= request.expires) return 'expired';
  let session;
  try {
    const response = await fetch('/api/saved-links/connection', {
      method: 'HEAD',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(1800)
    });
    session = response.headers.get('X-Ori-Saved-Session');
    if (response.status !== 204 || !/^[a-f0-9]{64}$/.test(session)) return 'stale';
  } catch {
    return 'stale';
  }
  if (modal.dataset.oriSession && session !== modal.dataset.oriSession) return 'stale';
  if (action === 'connect') return { session };
  if (session !== request.session) return 'stale';
  const ask = async phase => {
    try {
      if (Date.now() >= request.expires) return null;
      const answer = await chrome.runtime.sendMessage({ nonce: request.nonce, phase });
      if (answer?.allowed && Date.now() < request.expires) return answer;
    } catch {
      // Closing the popup ends this delivery, even if this tab was frozen.
    }
    return null;
  };
  if (!(await ask('check'))) return 'expired';
  const single = action === 'place';
  if (!single && action !== 'lists') return 'stale';
  const trigger = single
    ? document.querySelector('.saved-links-control [data-saved-links="save"]')
    : saved;
  const link = modal.querySelector('#savedLinksUrl');
  const title = modal.querySelector('#savedLinksName');
  const check = modal.querySelector('#savedLinksPlace');
  if (!trigger || (single && (!link || !title || !check))) return 'stale';
  const occupied = () =>
    [...modal.querySelectorAll('#savedLinksForm input, #savedLinksForm textarea')].some(
      field => field.disabled || (field.type === 'checkbox' ? field.checked : field.value !== '')
    );
  if (single && occupied()) return 'draft';
  if (
    document.querySelector('.modal.show, .modal-backdrop, dialog[open]') ||
    document.body.classList.contains('modal-open')
  )
    return 'busy';

  modal.dataset.oriSession = session;
  // Bootstrap can defer showing a modal. Give up without queuing any future action.
  const shown = await new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      modal.removeEventListener('shown.bs.modal', done);
      resolve(false);
    }, 1800);
    modal.addEventListener('shown.bs.modal', done, { once: true });
    trigger.click();
  });
  if (!shown || !modal.classList.contains('show')) return 'busy';
  const approval = await ask('deliver');
  if (!approval || !modal.classList.contains('show')) return 'expired';
  if (single) {
    const draft = approval.draft;
    if (!draft) return 'expired';
    if (occupied() || modal.querySelector('[data-pane="save"]').hidden) return 'draft';
    check.checked = true;
    check.dispatchEvent(new Event('change', { bubbles: true }));
    link.value = draft.url;
    link.dispatchEvent(new Event('input', { bubbles: true }));
    if (!title.value) {
      title.value = draft.name;
      title.dispatchEvent(new Event('input', { bubbles: true }));
    }
    title.focus();
    return 'opened';
  }
  places.click();
  lists.click();
  return modal.querySelector('[data-import] input[type=file]') ? 'opened' : 'busy';
}
