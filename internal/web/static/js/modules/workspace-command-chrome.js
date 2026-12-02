// Presentation only. WorkspaceCommandView and the existing managers own actions,
// form state, URL state and permissions. Never derive plugin identity from a name.
export function chromeText(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
}

// The header holds the workspace's own views, then the user's own dashboard,
// then any plugin dashboards (`pluginDashboards`: [{ mode, label }], already
// in catalog order). A plugin's label is manifest text and is escaped; Ori's
// own labels are constants.
export function workspaceNavigationHTML({
  mode,
  dashboard = false,
  pluginDashboards = [],
  musicHome = false,
  ticketCount = '—',
  ticketDescription = '',
  ticketAlert = false
}) {
  const modes = [
    ['details', musicHome ? 'Dashboard' : 'Overview'],
    ['map', 'Map'],
    ['files', 'Files'],
    ['tickets', 'Tickets'],
    ...(dashboard ? [['dashboard', musicHome ? 'Custom dashboard' : 'Dashboard']] : [])
  ];
  const plugins = (Array.isArray(pluginDashboards) ? pluginDashboards : []).filter(
    entry => entry && typeof entry.mode === 'string' && entry.mode
  );
  return (
    '<nav class="ws-cmd-view-switch" aria-label="Workspace views">' +
    modes
      .map(
        ([key, label]) =>
          `<button type="button" class="ws-cmd-view-btn${mode === key ? ' is-active' : ''}${key === 'tickets' && ticketAlert ? ' is-alert' : ''}" data-cmd-view-mode="${key}" aria-pressed="${mode === key}"${key === 'tickets' && ticketDescription ? ` title="${chromeText(ticketDescription)}"` : ''}>${label}${key === 'tickets' ? ` <span data-cmd-ticket-count>${chromeText(ticketCount)}</span>` : ''}</button>`
      )
      .join('') +
    plugins
      .map(
        entry =>
          `<button type="button" class="ws-cmd-view-btn ws-cmd-view-btn-plugin${mode === entry.mode ? ' is-active' : ''}" data-cmd-view-mode="${chromeText(entry.mode)}" data-cmd-plugin-dashboard aria-pressed="${mode === entry.mode}" title="${chromeText(entry.label)}">${chromeText(entry.label)}</button>`
      )
      .join('') +
    '<span class="ws-cmd-program-destinations" data-cmd-program-destinations></span>' +
    '</nav>'
  );
}

// Transitional access to the real owners. Group 2 consolidates these into the
// persistent Settings host; no configuration is saved by opening this disclosure.
export function workspaceSettingsHTML() {
  return '<button type="button" class="ws-cmd-nav-btn" data-cmd-settings aria-haspopup="dialog">Settings</button>';
}
