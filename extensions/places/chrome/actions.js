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

// Executed by Chrome only in the selected local Home document. This function
// has no closure when injected. It never clicks Save or accesses a site's DOM.
export async function onHome(origin, action) {
  if (self !== top || location.origin !== origin || location.pathname !== '/') return 'stale';
  const modal = document.querySelector('body > #savedLinksModal');
  const saved = document.querySelector('.saved-links-control [data-saved-links="library"]');
  const places = modal?.querySelector('[data-pane-button="places"]');
  const lists = modal?.querySelector('[data-import-button]');
  if (!saved || !places || !lists || !modal.querySelector('#savedLinksForm')) return 'stale';
  if (action === 'connect') return 'ready';
  if (action !== 'lists') return 'stale';
  if (
    document.querySelector('.modal.show, .modal-backdrop, dialog[open]') ||
    document.body.classList.contains('modal-open')
  )
    return 'busy';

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
    saved.click();
  });
  if (!shown || !modal.classList.contains('show')) return 'busy';
  places.click();
  lists.click();
  return modal.querySelector('[data-import] input[type=file]') ? 'opened' : 'busy';
}
