// This panel asks Ori about one local grant. It never knows a configuration
// path or sends a project selection, and never polls in the background.
const reasons = {
  incomplete: 'The application’s list could not be checked completely.',
  ambiguous_candidates: 'Two library locations could not be told apart.',
  over_limit: 'This library has more than 256 exact path spellings. No partial check was made.',
  no_candidates: 'No eligible project files are available in this library.',
  provider_unavailable: 'Compatible Home and project reader plugins are needed on this computer.',
  library_changed: 'The compared library locations have changed.'
};

export function recentSummary(view) {
  const reason = reasons[view.reason];
  if (!view.enabled) return reason || 'Not connected.';
  if (view.state === 'no_match') return 'No compared library project matched the list.';
  if (view.state === 'stale')
    return `Showing the previous check. ${reason || 'Refresh to check again.'}`;
  if (view.state === 'matches')
    return `Library matches, in the order ${view.project_app?.name || 'the application'} last wrote them.`;
  return `No successful check yet.${reason ? ` ${reason}` : ''}`;
}

export function mountRecentProjects(panel, client, renderRow) {
  const node = (tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  };
  panel.className = 'ws-music-recent';
  const heading = node('h3', 'Recent Projects');
  panel.setAttribute('aria-label', heading.textContent);
  const status = node('p', 'Checking local permissions…');
  status.setAttribute('role', 'status');
  status.tabIndex = -1; // After offline Forget there may be no remaining button.
  const rows = node('ol', '');
  const controls = node('div', '');
  panel.append(heading, status, rows, controls);
  const post = (action, epoch) => client.post('/recent-projects', { action, epoch });
  let turn = 0,
    initialView = true,
    left = false,
    disposed = false;
  function button(label, action) {
    const b = node('button', label);
    b.type = 'button';
    b.className = 'ws-cmd-nav-btn';
    b.onclick = action;
    return b;
  }
  function show(view, focus) {
    const app = view.project_app;
    const name = app?.name || 'the application';
    panel.id = app?.recent_panel_id || 'recent-projects';
    heading.textContent = app?.name ? `${name} Recent Projects` : 'Recent Projects';
    panel.setAttribute('aria-label', heading.textContent);
    const date = view.last_checked
      ? ` Last checked: ${new Date(view.last_checked).toLocaleString()}.`
      : '';
    status.textContent = recentSummary(view) + date;
    rows.replaceChildren();
    const more = button('Show more matches', () => appendRows(true));
    function appendRows(moveFocus) {
      const start = rows.children.length;
      for (const row of view.rows.slice(start, start + 5)) {
        const item = node('li', '');
        rows.append(item);
        renderRow(item, row, app);
        if (moveFocus && rows.children.length === start + 1) {
          item.tabIndex = -1;
          item.focus();
        }
      }
      more.hidden = rows.children.length >= view.rows.length;
    }
    appendRows(false);
    controls.replaceChildren(more);
    const buttons = node('div', '');
    buttons.className = 'ws-music-actions';
    const add = (label, action) =>
      buttons.append(button(label, () => void run(action, view.epoch, true)));
    if (!view.enabled) {
      if (view.available) {
        controls.append(
          node(
            'p',
            `Allow Ori to compare this Home’s library with ${name}’s last-written Recent Projects on this computer, now and when you return. Ori keeps one list of matches, not paths or an activity log. Nothing is shared with chat.`
          )
        );
        add('Allow for this Home', 'allow');
      }
    } else {
      controls.append(
        node(
          'small',
          `A list position is not an open, save or edit time. Forget removes Ori’s list and both permissions, not ${name}’s history.`
        )
      );
      if (view.available) add(`Refresh from ${name}`, 'refresh');
      add('Forget', 'forget');
      if (view.shared) add('Stop sharing with Manager', 'unshare');
      else if (view.available) {
        controls.append(
          node(
            'p',
            'Optional: share up to five catalog titles and IDs in list order, the result and the check time with the Portfolio Manager and its model provider in this Home’s chat. Forget stops future access; it doesn’t erase chat replies.'
          )
        );
        add('Share with Manager', 'share');
      }
    }
    controls.append(buttons);
    if (focus) (buttons.querySelector('button') || status).focus();
  }
  // A later owner action wins in the UI too. Leave Forget operable while
  // a refresh is running; the server invalidates the in-flight generation.
  async function run(action, epoch, focus = false, visit = false) {
    const token = ++turn;
    const current = () => !disposed && token === turn && panel.isConnected;
    try {
      let view = await post(action, epoch);
      if (!current()) return;
      if (initialView && view.project_app?.recent_panel_id) {
        focus ||= window.location?.hash === `#${view.project_app.recent_panel_id}`;
      }
      initialView = false;
      show(view, focus);
      if ((visit || action === 'allow') && view.enabled && view.available && !document.hidden) {
        status.textContent += ' Checking the last-written list…';
        view = await post('refresh', view.epoch);
        if (current()) show(view, focus && panel.contains(document.activeElement));
      }
    } catch {
      if (!current()) return;
      // Never leave a previous tab's grant/rows visible after a conflict.
      rows.replaceChildren();
      status.textContent = 'Recent Projects could not be loaded. Check this Home again.';
      controls.replaceChildren(
        button('Check local permission', () => void run('view', undefined, true))
      );
    }
  }
  const leave = () => {
    left = true;
  };
  const back = () => {
    if (!left || document.hidden || !panel.isConnected) return;
    left = false;
    rows.replaceChildren();
    controls.replaceChildren();
    status.textContent = 'Checking local permissions…';
    void run('view', undefined, false, true);
  };
  const lifecycle = new AbortController();
  const listen = (target, name, fn) =>
    target.addEventListener(name, fn, { signal: lifecycle.signal });
  listen(window, 'blur', leave);
  listen(window, 'focus', back);
  listen(window, 'pagehide', leave);
  listen(window, 'pageshow', back);
  listen(document, 'visibilitychange', () => (document.hidden ? leave() : back()));
  // A Song assistant's link points to this panel, which mounts after the
  // initial page load. Focus its owner control; the usual visit policy applies.
  void run('view', undefined, false, true);
  return () => {
    disposed = true;
    lifecycle.abort();
  };
}
