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
    pluginMoreMenuHTML(plugins, mode) +
    '<span class="ws-cmd-program-destinations" data-cmd-program-destinations></span>' +
    '</nav>'
  );
}

// Plugin tabs that do not fit beside Ori's views move into this menu
// (plugin dashboards PRD 7). It starts hidden: the command view measures the
// row after layout and moves tabs from the end until the rest fit. Ori's own
// views are never in it.
function pluginMoreMenuHTML(plugins, mode) {
  if (!plugins.length) return '';
  const items = plugins
    .map(
      entry =>
        `<button type="button" class="ws-cmd-view-more-item${mode === entry.mode ? ' is-active' : ''}" role="menuitem" data-cmd-plugin-more-item="${chromeText(entry.mode)}"${mode === entry.mode ? ' aria-current="page"' : ''} hidden>${chromeText(entry.label)}</button>`
    )
    .join('');
  return (
    '<span class="ws-cmd-view-more" data-cmd-plugin-more-wrap hidden>' +
    '<button type="button" class="ws-cmd-view-btn ws-cmd-view-more-btn" data-cmd-plugin-more aria-haspopup="menu" aria-expanded="false" aria-controls="wsCmdPluginMoreMenu">More <span aria-hidden="true">▾</span></button>' +
    `<span class="ws-cmd-view-more-menu" id="wsCmdPluginMoreMenu" role="menu" aria-label="More tabs" data-cmd-plugin-more-menu hidden>${items}</span>` +
    '</span>'
  );
}

// Transitional access to the real owners. Group 2 consolidates these into the
// persistent Settings host; no configuration is saved by opening this disclosure.
export function workspaceSettingsHTML() {
  return '<button type="button" class="ws-cmd-nav-btn" data-cmd-settings aria-haspopup="dialog">Settings</button>';
}
