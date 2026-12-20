// Plugins page: install (by source or from a marketplace), list, enable/disable,
// and uninstall Claude Code- and Codex-compatible plugins via /api/plugins.
(function () {
  'use strict';

  const byId = id => document.getElementById(id);

  const updateNotifications = window.PluginUpdateNotifications;

  function esc(s) {
    return updateNotifications.escapeHTML(s);
  }

  // api keeps this page's throwing call style, but the request, the response
  // parsing, and the error wording come from the shared lifecycle module so
  // the Plugins page and the Create Workspace wizard cannot drift apart on
  // what a failure means.
  async function api(method, url, body) {
    const result = await window.PluginLifecycle.request(method, url, body);
    if (!result.ok) throw new Error(result.error);
    return result.data;
  }

  // The plugin-dashboard helpers of the shared lifecycle module. A page (or a
  // test) holding an older module still works without them: no fingerprint
  // is echoed, no change is announced, no dashboard row is drawn.
  function reviewedFingerprint(previewData) {
    const read = window.PluginLifecycle && window.PluginLifecycle.reviewedFingerprint;
    return typeof read === 'function' ? read(previewData) : '';
  }

  function announcePluginsChanged(name) {
    const announce = window.PluginLifecycle && window.PluginLifecycle.announceChanged;
    if (typeof announce === 'function') announce(name);
  }

  function pluginDashboardModel(raw) {
    const model = window.PluginLifecycle && window.PluginLifecycle.dashboardModel;
    return typeof model === 'function' ? model(raw) : null;
  }

  // notify surfaces feedback via the shared Toast module when present, falling
  // back to alert() for errors so failures are never swallowed. Success/info
  // messages stay silent if Toast is unavailable (no nagging alerts).
  function notify(message, type, options) {
    type = type || 'info';
    if (window.Toast && typeof window.Toast[type] === 'function') {
      window.Toast[type](message, options || {});
    } else if (window.Toast && typeof window.Toast.show === 'function') {
      window.Toast.show(message, type, options || {});
    } else if (type === 'error' || type === 'warning') {
      alert(message);
    }
  }

  // Last-loaded installed plugins, kept so actions can read prior state (e.g.
  // the version before an update) without an extra round-trip.
  let installedCache = [];
  let installedLoaded = false;
  let installedLoadError = '';
  let questCache = [];
  let pluginLoadGeneration = 0;
  let updateIndex = new Map();
  // The Home upgrade status of each installed plugin Homes use, by name.
  let homeUpgradeIndex = new Map();
  let lastNoticeSignature = '';

  function renderUpdateNotice(model) {
    if (!model || model.signature === lastNoticeSignature) return;
    lastNoticeSignature = model.signature;
    const notice = byId('pluginUpdateNotice');
    const marker = byId('pluginUpdateNoticeMarker');
    const title = byId('pluginUpdateNoticeTitle');
    const detail = byId('pluginUpdateNoticeDetail');
    if (!notice || !marker || !title || !detail) return;

    notice.dataset.state = model.state;
    title.textContent = model.title;
    detail.textContent = model.detail;
    marker.className = 'badge mt-1';
    if (model.state === 'available') {
      marker.classList.add('bg-warning', 'text-dark');
      marker.textContent = model.count === 1 ? '1 update' : model.count + ' updates';
    } else if (model.state === 'empty') {
      marker.classList.add('badge-success');
      marker.textContent = 'Up to date';
    } else {
      marker.classList.add('bg-secondary');
      marker.textContent = 'Checking';
    }
  }

  // Mount DOM nodes after the string rows so images keep their error handlers.
  // Catalog-only rows deliberately get no record: never resolve a source here.
  function mountPluginIcons(list, records = []) {
    list.querySelectorAll('.plugin-identity').forEach((heading, index) => {
      heading.prepend(window.PluginLifecycle.icon(records[index]));
    });
  }

  function renderInstalledPlugins() {
    const list = byId('pluginList');
    if (!list) return;
    if (installedLoadError) {
      list.innerHTML =
        '<p class="ui-status-danger mb-0">Failed to load plugins: ' +
        esc(installedLoadError) +
        '</p>';
      return;
    }
    if (!installedLoaded) return;
    // Redrawing replaces every row; keyboard focus stays on the same control.
    const active = document.activeElement;
    const focused =
      active && list.contains(active) && active.getAttribute
        ? {
            action: active.getAttribute('data-plugin-action'),
            name: active.getAttribute('data-plugin-name')
          }
        : null;
    list.innerHTML = installedCache.length
      ? installedCache.map(renderPlugin).join('')
      : '<p class="text-muted mb-0">No plugins installed yet.</p>';
    mountPluginIcons(list, installedCache);
    // A request record that was open stays open, with current entries.
    list.querySelectorAll('[data-plugin-requests][open]').forEach(details => {
      void loadRequestRecord(details);
    });
    if (focused && focused.action) {
      const again = Array.from(list.querySelectorAll('[data-plugin-action]')).find(
        button =>
          button.getAttribute('data-plugin-action') === focused.action &&
          button.getAttribute('data-plugin-name') === focused.name
      );
      if (again) again.focus();
    }
    renderAvailableIntegrations();
  }

  // ---- Home upgrade status ----

  function backsHomes(p) {
    const homes = p && p.workspace_surfaces && p.workspace_surfaces.assistant_program_homes;
    return Array.isArray(homes) && homes.length > 0;
  }

  // homeUpgradeStatus reads one plugin's Home upgrade status. A plugin none
  // of this owner's Homes use has none (404); any other failure is shown as
  // unavailable rather than as "nothing running".
  async function homeUpgradeStatus(name) {
    const upgrade = window.HomePackageUpgrade;
    if (!upgrade) return null;
    try {
      return await upgrade.pluginUpgradeTransport(name).status();
    } catch (e) {
      return e && e.status === 404 ? null : { status_unavailable: true };
    }
  }

  async function loadHomeUpgradeStatus(generation) {
    const names = installedCache.filter(backsHomes).map(p => String(p.name));
    const next = new Map();
    await Promise.all(
      names.map(async name => {
        const view = await homeUpgradeStatus(name);
        if (view) next.set(name, view);
      })
    );
    if (generation !== pluginLoadGeneration) return;
    homeUpgradeIndex = next;
    renderInstalledPlugins();
  }

  async function refreshHomeUpgradeStatus(name) {
    const generation = pluginLoadGeneration;
    const view = await homeUpgradeStatus(name);
    if (generation !== pluginLoadGeneration) return;
    if (view) homeUpgradeIndex.set(name, view);
    else homeUpgradeIndex.delete(name);
    renderInstalledPlugins();
  }

  function homeUpgradeRow(rawName) {
    const upgrade = window.HomePackageUpgrade;
    if (!upgrade || typeof upgrade.homeUpgradeRowNotice !== 'function') return '';
    const notice = upgrade.homeUpgradeRowNotice(homeUpgradeIndex.get(rawName));
    if (!notice) return '';
    const tone =
      notice.state === 'attention'
        ? 'text-danger'
        : notice.state === 'homes'
          ? 'text-muted'
          : 'text-warning';
    return (
      '<div class="small mt-1 plugin-home-upgrade ' +
      tone +
      '" data-plugin-home-upgrade="' +
      esc(notice.state) +
      '">' +
      esc(notice.text) +
      '</div>'
    );
  }

  // Host-generated install quests carry an integration key. The catalog lists
  // one only while its plugin is not installed, so no client filter is needed.
  function availableIntegrations(quests) {
    return (quests || []).filter(
      quest => quest && quest.source === 'host' && String(quest.integration_key || '') !== ''
    );
  }

  function renderAvailableIntegrations() {
    const card = byId('availableIntegrationsCard');
    const list = byId('availableIntegrationsList');
    if (!card || !list) return;
    const items = availableIntegrations(questCache);
    card.hidden = items.length === 0;
    list.innerHTML = items
      .map(
        quest =>
          '<div class="d-flex flex-wrap align-items-start justify-content-between gap-2 border-bottom py-3" data-integration-key="' +
          esc(quest.integration_key) +
          '">' +
          '<div style="min-width: 0; flex: 1 1 240px;">' +
          '<div class="fw-semibold plugin-identity">' +
          esc(quest.display_name || quest.title) +
          '</div>' +
          (quest.publisher_label
            ? '<div class="small text-muted">Reviewed by ' + esc(quest.publisher_label) + '</div>'
            : '') +
          '</div>' +
          '<div class="d-flex flex-wrap gap-2">' +
          '<a class="modern-btn modern-btn-primary" href="' +
          esc(quest.launch_url) +
          '" title="' +
          esc(quest.title) +
          '">Guided Setup</a>' +
          '</div>' +
          '</div>'
      )
      .join('');
    mountPluginIcons(list);
  }

  const updateController = updateNotifications.createController({
    load: async () => api('GET', '/api/plugins/updates'),
    // Re-read the installed records on the existing poll as well. Another
    // tab may have changed a snapshot without changing its version.
    setIntervalFn: (poll, delay) =>
      window.setInterval(() => {
        poll();
        void window.loadPlugins();
      }, delay),
    onSnapshot: (snapshot, model) => {
      updateIndex = updateNotifications.indexUpdates(snapshot);
      renderUpdateNotice(model);
      renderInstalledPlugins();
    }
  });

  window.loadPluginUpdateStatus = function () {
    return updateController.refresh();
  };

  // ---- the Workspace Directory's plugin list (Plugins.json) ----

  const workspaceList = window.PluginWorkspaceList;
  let workspaceListState = { pending: [], readError: '' };

  function renderWorkspaceListBanner() {
    const banner = byId('pluginWorkspaceListBanner');
    if (!banner || !workspaceList) return;
    const html = workspaceList.renderBanner(workspaceListState);
    banner.innerHTML = html;
    banner.hidden = html === '';
    workspaceList.applyBadge(workspaceList.visibleChanges(workspaceListState).length);
  }

  async function skipListedChange(change) {
    try {
      await api('POST', '/api/plugins/workspace-list/skip', { name: change.name });
      await window.loadWorkspaceList();
      notify(change.name + ' is skipped on this Mac until the plugin list changes it.', 'info');
    } catch (e) {
      notify('Skip failed: ' + e.message, 'error');
    }
  }

  window.loadWorkspaceList = async function () {
    if (!workspaceList) return;
    try {
      workspaceListState = workspaceList.normalize(await api('GET', '/api/plugins/workspace-list'));
    } catch (e) {
      workspaceListState = { pending: [], readError: '' };
    }
    renderWorkspaceListBanner();
  };

  function workspaceListChange(name) {
    return workspaceListState.pending.find(change => change.name === name) || null;
  }

  // reviewListedInstall runs the ordinary install review with the recorded
  // source, so a listed plugin goes through exactly the same disclosure and
  // confirmation as one typed in by hand.
  function reviewListedInstall(change) {
    const sourceInput = byId('pluginSource');
    const formatInput = byId('pluginFormat');
    if (!sourceInput) return;
    sourceInput.value = change.source;
    if (formatInput && change.format) formatInput.value = change.format;
    window.pluginPreview();
  }

  function wireWorkspaceListBanner() {
    const banner = byId('pluginWorkspaceListBanner');
    if (!banner) return;
    banner.addEventListener('click', event => {
      const button = event.target.closest('[data-list-action]');
      if (!button) return;
      const change = workspaceListChange(button.getAttribute('data-list-name') || '');
      if (!change) return;
      switch (button.getAttribute('data-list-action')) {
        case 'install':
          reviewListedInstall(change);
          break;
        case 'switch':
          window.pluginUpdate(change.name, { fromList: true, trigger: button });
          break;
        case 'uninstall':
          window.pluginUninstall(change.name);
          break;
        case 'skip':
          skipListedChange(change);
          break;
      }
    });
  }

  // The list and cached status are intentionally independent: one failed
  // endpoint never prevents the other surface from refreshing.
  window.refreshPluginsPage = async function () {
    return Promise.allSettled([
      window.loadPlugins(),
      window.loadPluginUpdateStatus(),
      window.loadWorkspaceList()
    ]);
  };

  // ---- trust disclosures ----

  let pendingConfirm = null;
  let installReturnFocus = null;
  let pendingUpdateConfirm = null;
  let pendingUpdateName = '';
  let updateReturnFocus = null;

  const DEFAULT_TRUST_TITLE = 'This plugin will register:';
  const DEFAULT_TRUST_CONFIRM = 'Confirm install';

  // Source and marketplace installs stay inline with the form that started
  // them. Update disclosures use the dedicated modal below because their
  // trigger lives in the installed-plugins list, far from the install card.
  function showTrust(report, onConfirm, opts) {
    opts = opts || {};
    const titleEl = byId('pluginTrustTitle');
    const confirmEl = byId('pluginTrustConfirm');
    if (titleEl) titleEl.textContent = opts.title || DEFAULT_TRUST_TITLE;
    if (confirmEl) confirmEl.textContent = opts.confirmLabel || DEFAULT_TRUST_CONFIRM;
    renderTrustBody(report || {});
    pendingConfirm = onConfirm;
    installReturnFocus = opts.trigger || document.activeElement;
    const installSection = byId('pluginInstallSection');
    if (installSection) installSection.open = true;
    const panel = byId('pluginTrust');
    panel.style.display = 'block';
    if (typeof panel.scrollIntoView === 'function') {
      panel.scrollIntoView({ behavior: 'auto', block: 'nearest' });
    }
    if (titleEl) titleEl.focus();
  }

  window.pluginConfirmInstall = async function () {
    if (!pendingConfirm) return;
    const fn = pendingConfirm;
    pendingConfirm = null;
    try {
      await fn();
    } catch (e) {
      notify('Action failed: ' + e.message, 'error');
    }
  };

  window.pluginCancelInstall = function () {
    pendingConfirm = null;
    byId('pluginTrust').style.display = 'none';
    byId('pluginTrustBody').innerHTML = '';
    const titleEl = byId('pluginTrustTitle');
    const confirmEl = byId('pluginTrustConfirm');
    if (titleEl) titleEl.textContent = DEFAULT_TRUST_TITLE;
    if (confirmEl) confirmEl.textContent = DEFAULT_TRUST_CONFIRM;
    const target = installReturnFocus?.isConnected ? installReturnFocus : byId('pluginPreviewBtn');
    installReturnFocus = null;
    if (target) target.focus();
  };

  // The disclosure itself is built by the shared lifecycle module: it is the
  // last thing a user reads before a plugin can run commands on their machine,
  // so there is exactly one implementation of it, and both surfaces show the
  // same thing.
  function renderTrustInto(host, report) {
    if (!host) return;
    host.innerHTML = '';
    host.appendChild(window.PluginLifecycle.renderTrustReport(report));
  }

  function renderTrustBody(t) {
    renderTrustInto(byId('pluginTrustBody'), t);
  }

  function updateModalInstance() {
    const modalEl = byId('pluginUpdateModal');
    if (!modalEl || !window.bootstrap || !window.bootstrap.Modal) {
      throw new Error('The update confirmation dialog is unavailable.');
    }
    return window.bootstrap.Modal.getOrCreateInstance(modalEl);
  }

  function setUpdateApplying(applying) {
    const modalEl = byId('pluginUpdateModal');
    const confirmEl = byId('pluginUpdateConfirm');
    if (!modalEl || !confirmEl) return;
    modalEl.dataset.applying = applying ? 'true' : 'false';
    confirmEl.disabled = applying;
    confirmEl.textContent = applying ? 'Updating\u2026' : 'Confirm update';
    modalEl.querySelectorAll('[data-bs-dismiss="modal"]').forEach(button => {
      button.disabled = applying;
    });
  }

  function resetUpdateTrustModal() {
    const returnFocus = updateReturnFocus;
    const updatedName = pendingUpdateName;
    pendingUpdateConfirm = null;
    pendingUpdateName = '';
    updateReturnFocus = null;
    const bodyEl = byId('pluginUpdateTrustBody');
    if (bodyEl) bodyEl.innerHTML = '';
    const titleEl = byId('pluginUpdateModalLabel');
    if (titleEl) titleEl.textContent = 'Review plugin update';
    setUpdateApplying(false);
    document.body.classList.remove('plugin-update-modal-open');

    if (returnFocus && returnFocus.isConnected && typeof returnFocus.focus === 'function') {
      returnFocus.focus();
      return;
    }
    const replacement = Array.from(document.querySelectorAll('[data-plugin-action="update"]')).find(
      button => button.getAttribute('data-plugin-name') === updatedName
    );
    if (replacement) replacement.focus();
  }

  // showUpdateTrust opens the update review. source, when given (a switch to
  // the plugin list's version), is shown first with its pinned commit.
  function showUpdateTrust(name, report, onConfirm, source, trigger) {
    const titleEl = byId('pluginUpdateModalLabel');
    const bodyEl = byId('pluginUpdateTrustBody');
    if (!titleEl || !bodyEl) throw new Error('The update confirmation dialog is unavailable.');

    titleEl.textContent = 'Update ' + name;
    renderTrustInto(bodyEl, report || {});
    if (source) {
      const commit = (String(source).match(/[#&]sha=([0-9a-fA-F]+)/) || [])[1] || '';
      const origin = document.createElement('div');
      origin.className = 'small mb-2';
      origin.setAttribute('data-update-source', '');
      origin.innerHTML =
        '<div><strong>Source:</strong> <span class="text-break">' +
        esc(source) +
        '</span></div>' +
        (commit ? '<div><strong>Commit:</strong> <code>' + esc(commit) + '</code></div>' : '');
      bodyEl.prepend(origin);
    }
    pendingUpdateConfirm = onConfirm;
    pendingUpdateName = name;
    updateReturnFocus = trigger || document.activeElement;
    setUpdateApplying(false);
    updateModalInstance().show(updateReturnFocus);
  }

  async function confirmPluginUpdate() {
    if (!pendingUpdateConfirm) return;
    const confirmAction = pendingUpdateConfirm;
    let succeeded = false;
    setUpdateApplying(true);
    try {
      await confirmAction();
      pendingUpdateConfirm = null;
      succeeded = true;
    } catch (e) {
      notify('Update failed: ' + e.message, 'error');
    } finally {
      setUpdateApplying(false);
    }
    if (succeeded) updateModalInstance().hide();
  }

  function wirePluginUpdateModal() {
    const modalEl = byId('pluginUpdateModal');
    const confirmEl = byId('pluginUpdateConfirm');
    if (!modalEl || !confirmEl || modalEl.dataset.wired) return;
    modalEl.dataset.wired = '1';
    confirmEl.addEventListener('click', confirmPluginUpdate);
    modalEl.addEventListener('show.bs.modal', () => {
      document.body.classList.add('plugin-update-modal-open');
    });
    modalEl.addEventListener('hide.bs.modal', event => {
      if (modalEl.dataset.applying === 'true') event.preventDefault();
    });
    modalEl.addEventListener('hidden.bs.modal', resetUpdateTrustModal);
  }

  // ---- installed plugins ----

  window.loadPlugins = async function () {
    const generation = ++pluginLoadGeneration;
    try {
      const data = await api('GET', '/api/plugins');
      if (generation !== pluginLoadGeneration) return;
      installedCache = (data && data.plugins) || [];
      installedLoadError = '';
      installedLoaded = true;
      questCache = [];
      renderInstalledPlugins();
      void loadHomeUpgradeStatus(generation);
      try {
        const { loadSetupQuests } = await import('/js/modules/setup-quest-links.js');
        const quests = await loadSetupQuests();
        if (generation !== pluginLoadGeneration) return;
        questCache = quests;
        renderInstalledPlugins();
      } catch {
        // Catalog discovery must not hide installed plugins or prevent their
        // normal lifecycle controls from working. Never invent a quest URL.
      }
    } catch (e) {
      if (generation !== pluginLoadGeneration) return;
      installedLoadError = e.message || 'The list is unavailable.';
      // Cached update/upgrade callbacks may redraw the list later. They must
      // not turn a failed refresh back into a misleading empty/success state.
      renderInstalledPlugins();
    }
  };

  // The screens of Ori's own the page may ask Ori to show, in Ori's words, and
  // that the page changes nothing through them.
  function screensRows(dashboard) {
    const screens = Array.isArray(dashboard.screens) ? dashboard.screens : [];
    if (!screens.length) return '';
    return (
      '<div class="text-muted">' +
      esc(window.PluginLifecycle.SCREENS_HEADING) +
      '</div>' +
      '<ul class="plugin-dashboard-reads mb-0" data-plugin-dashboard-screens>' +
      screens
        .map(
          screen =>
            '<li><span class="fw-semibold">' +
            esc(screen.label) +
            '</span>' +
            (screen.detail ? ' — ' + esc(screen.detail) : '') +
            '</li>'
        )
        .join('') +
      '</ul>' +
      '<div class="plugin-trust-dashboard-notice">' +
      esc(window.PluginLifecycle.SCREENS_NOTICE) +
      '</div>'
    );
  }

  // The outside services the page may ask Ori to fetch from, with the
  // author's reasons, and the plain warning when it also reads workspace data.
  function hostsRows(dashboard) {
    const hosts = Array.isArray(dashboard.hosts) ? dashboard.hosts : [];
    if (!hosts.length) return '';
    return (
      '<div class="text-muted">Contacts these outside services</div>' +
      '<ul class="plugin-dashboard-reads mb-0" data-plugin-dashboard-hosts>' +
      hosts
        .map(
          entry =>
            '<li><span class="fw-semibold">' +
            esc(entry.host) +
            '</span>' +
            (entry.reason ? ' — ' + esc(entry.reason) : '') +
            '</li>'
        )
        .join('') +
      '</ul>' +
      (dashboard.sendsReads
        ? '<div class="plugin-trust-dashboard-notice" data-plugin-dashboard-sends-reads>' +
          'This plugin can send what it reads to these services.</div>'
        : '')
    );
  }

  // The keys the page's outside requests use: each with the host it is sent
  // to, whether the user has given it, and Ori's own buttons to add, replace
  // or remove it. A key is entered only in Ori's dialog, never in the page.
  const KEY_STATE_WORDS = {
    set: 'Saved in your vault',
    missing: 'Not added yet',
    locked: 'Its vault is locked'
  };

  function keysRows(p, dashboard) {
    const keys = Array.isArray(dashboard.keys) ? dashboard.keys : [];
    if (!keys.length) return '';
    const states = new Map(
      (Array.isArray(p.key_states) ? p.key_states : []).map(state => [state.id, state])
    );
    const name = esc(p.name);
    return (
      '<div class="text-muted">Asks for these keys</div>' +
      '<ul class="plugin-dashboard-reads plugin-key-list mb-0" data-plugin-dashboard-keys>' +
      keys
        .map(entry => {
          const state = states.get(entry.id) || null;
          const kind = state ? state.state : '';
          const where =
            kind === 'set' && state.vault_name
              ? 'Saved in your vault “' + esc(state.vault_name) + '”'
              : KEY_STATE_WORDS[kind] || '';
          const id = esc(entry.id);
          const button = (action, label, style) =>
            '<button type="button" class="modern-btn ' +
            style +
            ' modern-btn-sm" data-plugin-action="' +
            action +
            '" data-plugin-name="' +
            name +
            '" data-plugin-key="' +
            id +
            '">' +
            label +
            '</button>';
          const actions =
            kind === 'locked'
              ? button('key-unlock', 'Unlock', 'modern-btn-primary') +
                button('key-remove', 'Remove', 'modern-btn-secondary')
              : kind === 'set'
                ? button('key-add', 'Replace', 'modern-btn-secondary') +
                  button('key-remove', 'Remove', 'modern-btn-secondary')
                : button('key-add', 'Add key', 'modern-btn-primary');
          return (
            '<li data-plugin-key-row="' +
            id +
            '" data-plugin-key-state="' +
            esc(kind) +
            '"><span class="fw-semibold">' +
            esc(entry.label) +
            '</span> — sent to ' +
            esc(entry.host) +
            (where ? ' <span class="plugin-key-state">· ' + where + '</span>' : '') +
            '<span class="plugin-key-actions">' +
            actions +
            '</span></li>'
          );
        })
        .join('') +
      '</ul>'
    );
  }

  // The request record (PRD 37, 38): what the plugin's page asked Ori to
  // fetch, newest first. It is read when opened, and stays open across the
  // list's redraws.
  const openRequestRecords = new Set();
  let workspaceNamesPromise = null;

  function requestsRow(p, dashboard) {
    if (!Array.isArray(dashboard.hosts) || !dashboard.hosts.length) return '';
    const name = esc(p.name);
    const open = openRequestRecords.has(p.name);
    return (
      '<details class="plugin-requests mt-1" data-plugin-requests data-plugin-name="' +
      name +
      '"' +
      (open ? ' open' : '') +
      '><summary>Outside requests</summary>' +
      '<div class="plugin-requests-body" data-plugin-requests-body>' +
      '<p class="text-muted mb-0">Loading…</p></div></details>'
    );
  }

  // Workspace names by id, read once per page from the workspace list.
  function workspaceNames() {
    if (!workspaceNamesPromise) {
      workspaceNamesPromise = api('GET', '/api/workspaces')
        .then(data => {
          const names = new Map();
          JSON.stringify(data, (key, value) => {
            if (value && typeof value === 'object' && value.id && value.name)
              names.set(String(value.id), String(value.name));
            return value;
          });
          return names;
        })
        .catch(() => new Map());
    }
    return workspaceNamesPromise;
  }

  function formatSize(bytes) {
    const size = Number(bytes) || 0;
    if (size < 1024) return size + ' B';
    if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
    return (size / 1024 / 1024).toFixed(1) + ' MB';
  }

  async function loadRequestRecord(details) {
    const name = details.getAttribute('data-plugin-name') || '';
    const body = details.querySelector('[data-plugin-requests-body]');
    if (!body) return;
    try {
      const [record, names] = await Promise.all([
        api('GET', '/api/plugins/' + encodeURIComponent(name) + '/requests'),
        workspaceNames()
      ]);
      const entries = (record && record.requests) || [];
      const intro =
        '<p class="small text-muted mb-1">The newest ' +
        esc(String((record && record.limit) || 200)) +
        ' requests this plugin’s page asked Ori to make, sent or refused. Ori never records a key, a query string or what came back.</p>';
      if (!entries.length) {
        body.innerHTML =
          intro +
          '<p class="text-muted mb-0" data-plugin-requests-empty>No outside requests yet.</p>';
        return;
      }
      body.innerHTML =
        intro +
        '<div class="table-responsive"><table class="table table-sm plugin-requests-table mb-0">' +
        '<thead><tr><th scope="col">When</th><th scope="col">Workspace</th><th scope="col">Address</th>' +
        '<th scope="col">Result</th><th scope="col">Size</th><th scope="col">Key</th></tr></thead><tbody>' +
        entries
          .map(entry => {
            const when = new Date(entry.at);
            const refused = Boolean(entry.code);
            return (
              '<tr data-plugin-request' +
              (refused ? ' data-plugin-request-refused' : '') +
              '><td>' +
              esc(isNaN(when.getTime()) ? '' : when.toLocaleString()) +
              '</td><td>' +
              esc(names.get(String(entry.workspace_id)) || entry.workspace_id || '') +
              '</td><td class="plugin-requests-address">' +
              esc((entry.host || '') + (entry.path || '')) +
              '</td><td>' +
              (refused
                ? '<span class="ui-status-warning">Refused: ' + esc(entry.code) + '</span>'
                : esc(String(entry.status))) +
              '</td><td>' +
              esc(refused ? '—' : formatSize(entry.size)) +
              '</td><td>' +
              (entry.key_attached ? 'Sent' : '—') +
              '</td></tr>'
            );
          })
          .join('') +
        '</tbody></table></div>';
    } catch (e) {
      body.innerHTML =
        '<p class="ui-status-danger mb-0">Could not read the outside requests: ' +
        esc(e.message) +
        '</p>';
    }
  }

  async function keyDialogModule() {
    return import('/js/modules/plugin-key-dialog.js');
  }

  async function pluginKeyAction(action, name, keyId, trigger) {
    try {
      const keys = await keyDialogModule();
      if (action === 'key-remove') {
        const plugin = installedCache.find(entry => entry.name === name) || {};
        const label =
          ((plugin.dashboard && pluginDashboardModel(plugin.dashboard)?.keys) || []).find(
            entry => entry.id === keyId
          )?.label || keyId;
        if (!confirm('Remove your ' + label + ' from Ori? The plugin’s page can no longer use it.'))
          return;
        const removed = await keys.removeKey(fetch.bind(window), name, keyId);
        if (!removed.ok) throw new Error(removed.message);
        await window.loadPlugins();
        notify('Removed your ' + label + '.', 'success');
        return;
      }
      const saved = await keys.openPluginKeyDialog({
        pluginId: name,
        keyId,
        trigger,
        mode: action === 'key-unlock' ? 'unlock' : ''
      });
      if (!saved) return;
      // Open workspace pages reload this plugin's page so it can use the key.
      announcePluginsChanged(name);
      await window.loadPlugins();
      notify(action === 'key-unlock' ? 'Vault unlocked.' : 'Key saved in your vault.', 'success');
    } catch (e) {
      notify('Failed: ' + e.message, 'error');
    }
  }

  // The plugin's full-page tab and what it reads, in the words the install
  // prompt used. The server builds both from the same declaration the broker
  // enforces, so this list is what the page can actually read.
  function dashboardRow(p) {
    const dashboard = pluginDashboardModel(p.dashboard);
    if (!dashboard) return '';
    // A declared file tree: columns on the Files tab of the plugin's Home,
    // drawn by Ori. It reads, fetches and runs nothing of its own. A plugin
    // that also declares a page gets the page's own row after it.
    const tree = dashboard.fileTree
      ? '<div class="small mt-2 plugin-dashboard-disclosure" data-plugin-dashboard data-plugin-file-tree>' +
        '<div class="fw-semibold">Adds columns to the Files tab on its Base: ' +
        esc(dashboard.fileTree.columns.join(', ')) +
        '</div>' +
        '<div class="text-muted">' +
        esc(window.PluginLifecycle.FILE_TREE_SUMMARY) +
        '</div>' +
        '</div>'
      : '';
    if (!dashboard.label) return tree;
    const reads = dashboard.reads.length
      ? '<ul class="plugin-dashboard-reads mb-0">' +
        dashboard.reads
          .map(
            group =>
              '<li><span class="fw-semibold">' +
              esc(group.label) +
              '</span>' +
              (group.detail ? ' — ' + esc(group.detail) : '') +
              '</li>'
          )
          .join('') +
        '</ul>'
      : '';
    return (
      tree +
      '<div class="small mt-2 plugin-dashboard-disclosure" data-plugin-dashboard data-plugin-page>' +
      '<div class="fw-semibold">Adds a full-page tab: “' +
      esc(dashboard.label) +
      '”</div>' +
      '<div class="text-muted">' +
      (dashboard.reads.length
        ? 'Reads from the workspace it is opened in'
        : 'Reads nothing from the workspace it is opened in') +
      '</div>' +
      reads +
      screensRows(dashboard) +
      hostsRows(dashboard) +
      keysRows(p, dashboard) +
      requestsRow(p, dashboard) +
      (dashboard.operations.length
        ? '<div>Runs its own operations from the page: ' +
          esc(dashboard.operations.join(', ')) +
          '</div>'
        : '') +
      '</div>'
    );
  }

  function renderPlugin(p) {
    const servers = (p.mcp_servers || []).map(esc).join(', ') || '&mdash;';
    const skills = (p.skills || []).map(esc).join(', ') || '&mdash;';
    const formatBadge = '<span class="badge bg-secondary">' + esc(p.format) + '</span>';
    const rawName = String(p.name == null ? '' : p.name);
    const name = esc(rawName);
    const installDirectory = String(p.install_dir == null ? '' : p.install_dir).trim();
    const questLinks = questCache
      .filter(quest => quest.plugin_id === rawName)
      .map(
        quest =>
          '<a class="modern-btn modern-btn-secondary" href="' +
          esc(quest.launch_url) +
          '" title="' +
          esc(quest.title) +
          '">Guided Setup</a>'
      )
      .join('');
    const update = updateIndex.get(rawName);
    const updateNotice = updateNotifications.pluginNotice(update);
    const updateBadge = updateNotice
      ? '<span class="badge bg-warning text-dark ms-2" title="' +
        esc(updateNotice.detail) +
        '">' +
        esc(updateNotice.label) +
        '</span>'
      : '';
    return (
      // flex-wrap so the action buttons drop below the plugin's details at a
      // narrow width instead of running off the edge of the screen — a
      // pre-existing gap this feature's own narrow-width demo caught.
      '<div class="d-flex flex-wrap align-items-start justify-content-between gap-2 border-bottom py-3">' +
      '<div class="text-break" style="min-width: 0; flex: 1 1 240px;">' +
      '<div class="fw-semibold plugin-identity">' +
      name +
      ' <span class="text-muted small">' +
      esc(p.version || '') +
      '</span> ' +
      formatBadge +
      updateBadge +
      '</div>' +
      (p.description ? '<div class="small text-muted">' + esc(p.description) + '</div>' : '') +
      (installDirectory
        ? '<div class="small mt-1"><span class="fw-semibold">Installed files:</span> <code class="plugin-install-directory text-break">' +
          esc(installDirectory) +
          '</code></div>'
        : '') +
      '<div class="small mt-1">MCP: ' +
      servers +
      ' &middot; Skills: ' +
      skills +
      '</div>' +
      dashboardRow(p) +
      homeUpgradeRow(rawName) +
      // Lifecycle state in the same words the creation wizard uses, so a user
      // moving between the two surfaces is never told two different things
      // about one plugin.
      '<div class="small mt-1 ' +
      (p.enabled ? 'ui-status-success' : 'ui-status-warning') +
      '">' +
      esc(
        window.PluginLifecycle.capitalize(
          p.enabled
            ? window.PluginLifecycle.LIFECYCLE_LABELS.ENABLED
            : window.PluginLifecycle.LIFECYCLE_LABELS.DISABLED
        )
      ) +
      '</div>' +
      '</div>' +
      '<div class="d-flex flex-wrap gap-2">' +
      questLinks +
      // Enable is the call to action while a plugin is disabled: it is the one
      // thing standing between an installed plugin and a usable one.
      '<button class="modern-btn ' +
      (p.enabled ? 'modern-btn-secondary' : 'modern-btn-primary') +
      '" data-plugin-action="toggle" data-plugin-name="' +
      name +
      '" data-plugin-enable="' +
      (p.enabled ? 'false' : 'true') +
      '">' +
      (p.enabled ? 'Disable' : 'Enable') +
      '</button>' +
      '<button class="modern-btn ' +
      (updateNotice ? 'modern-btn-primary' : 'modern-btn-secondary') +
      '" data-plugin-action="update" data-plugin-name="' +
      name +
      '">Update</button>' +
      '<button class="modern-btn modern-btn-danger" data-plugin-action="uninstall" data-plugin-name="' +
      name +
      '">Uninstall</button>' +
      '</div>' +
      '</div>'
    );
  }

  function wireInstalledActions() {
    const list = byId('pluginList');
    if (!list || list.dataset.actionsWired) return;
    list.dataset.actionsWired = '1';
    // A request record is read when opened. toggle does not bubble, so it is
    // caught on its way down.
    list.addEventListener(
      'toggle',
      event => {
        const details = event.target;
        if (!details || !details.matches || !details.matches('[data-plugin-requests]')) return;
        const name = details.getAttribute('data-plugin-name') || '';
        if (details.open) {
          openRequestRecords.add(name);
          void loadRequestRecord(details);
        } else {
          openRequestRecords.delete(name);
        }
      },
      true
    );
    list.addEventListener('click', event => {
      const button = event.target.closest('[data-plugin-action]');
      if (!button || !list.contains(button)) return;
      const name = button.getAttribute('data-plugin-name') || '';
      switch (button.getAttribute('data-plugin-action')) {
        case 'toggle':
          window.pluginToggle(name, button.getAttribute('data-plugin-enable') === 'true');
          break;
        case 'update':
          window.pluginUpdate(name, { trigger: button });
          break;
        case 'uninstall':
          window.pluginUninstall(name);
          break;
        case 'key-add':
        case 'key-unlock':
        case 'key-remove':
          void pluginKeyAction(
            button.getAttribute('data-plugin-action'),
            name,
            button.getAttribute('data-plugin-key') || '',
            button
          );
          break;
      }
    });
  }

  // ---- install by source ----

  window.pluginPreview = async function () {
    const installSection = byId('pluginInstallSection');
    if (installSection) installSection.open = true;
    const source = byId('pluginSource').value.trim();
    const format = byId('pluginFormat').value;
    if (!source) {
      notify('Enter a plugin source.', 'warning');
      return;
    }
    try {
      const data = await api('POST', '/api/plugins/install', { source, format, confirm: false });
      showTrust(
        data.trust,
        async () => {
          // Echo the reviewed candidate: a source that changed since this
          // review is refused rather than installed unseen.
          const res = await api('POST', '/api/plugins/install', {
            source,
            format,
            confirm: true,
            fingerprint: reviewedFingerprint(data)
          });
          announcePluginsChanged(res && res.plugin && res.plugin.name);
          window.pluginCancelInstall();
          byId('pluginSource').value = '';
          await window.refreshPluginsPage();
          // Installing does not switch a plugin on, and a bare "Installed" reads
          // as if it did. Say which of the two states the plugin is actually in,
          // in the same words the creation wizard uses.
          const installed = (res && res.plugin) || {};
          const name = installed.name || source;
          const labels = window.PluginLifecycle.LIFECYCLE_LABELS;
          if (installed.enabled) {
            notify(name + ' is ' + labels.ENABLED + '.', 'success');
          } else {
            notify(name + ' is ' + labels.DISABLED + ' — enable it to use it.', 'warning');
          }
        },
        { trigger: byId('pluginPreviewBtn') }
      );
    } catch (e) {
      notify('Preview failed: ' + e.message, 'error');
    }
  };

  window.pluginToggle = async function (name, enable) {
    try {
      await api(
        'POST',
        '/api/plugins/' + encodeURIComponent(name) + (enable ? '/enable' : '/disable')
      );
      // Open workspace pages drop a disabled plugin's tab and page at once.
      announcePluginsChanged(name);
      await window.loadPlugins();
      notify(name + (enable ? ' enabled' : ' disabled'), 'success');
    } catch (e) {
      notify('Failed: ' + e.message, 'error');
    }
  };

  window.pluginUninstall = async function (name) {
    const plugin = installedCache.find(entry => entry.name === name) || {};
    const hasKeys = (Array.isArray(plugin.key_states) ? plugin.key_states : []).some(
      state => state.state !== 'missing'
    );
    const removes = hasKeys
      ? 'its MCP servers, skills and the keys you gave it'
      : 'its MCP servers and skills';
    if (!confirm('Uninstall ' + name + '? This removes ' + removes + '.')) return;
    try {
      const result = await api('DELETE', '/api/plugins/' + encodeURIComponent(name));
      announcePluginsChanged(name);
      await window.refreshPluginsPage();
      const keys = uninstalledKeysMessage(result);
      notify('Uninstalled ' + name + '.' + (keys.text ? ' ' + keys.text : ''), keys.type);
    } catch (e) {
      notify('Uninstall failed: ' + e.message, 'error');
    }
  };

  // What uninstalling did with the plugin's keys (PRD 35). A vault Ori could
  // not open, or a failed delete, is said plainly, never left silent.
  function uninstalledKeysMessage(result) {
    const deleted = Number(result && result.keys_deleted) || 0;
    const unreachable = Number(result && result.keys_unreachable_vaults) || 0;
    if (result && result.keys_cleanup_failed) {
      return {
        type: 'warning',
        text: 'Ori could not delete all of its keys. Remove any that are left on the Vault page.'
      };
    }
    const parts = [];
    if (deleted === 1) parts.push('Its key was deleted from your vault.');
    else if (deleted > 1) parts.push('Its ' + deleted + ' keys were deleted from your vault.');
    if (unreachable > 0) {
      parts.push(
        'Ori could not open ' +
          (unreachable === 1 ? 'one vault' : unreachable + ' vaults') +
          ', which may still hold a key for it.'
      );
    }
    return { type: unreachable > 0 ? 'warning' : 'success', text: parts.join(' ') };
  }

  // ---- the reviewed Home package upgrade ----

  // A plugin a Home uses is not replaced on its own: its Homes, their linked
  // projects and staffed agents move with it. Update reviews and applies that
  // upgrade here, in the dialog the Home page uses, without leaving the page.
  function liveUpdateButton(name) {
    return (
      Array.from(document.querySelectorAll('[data-plugin-action="update"]')).find(
        button => button.getAttribute('data-plugin-name') === name
      ) || null
    );
  }

  function openHomeUpgradeReview(name, trigger) {
    const upgrade = window.HomePackageUpgrade;
    if (!upgrade) {
      notify('The update review could not be opened. Reload the page and try again.', 'error');
      return null;
    }
    return upgrade.openHomePackageUpgrade({
      transport: upgrade.pluginUpgradeTransport(name),
      trigger,
      // Refreshing the list replaces the row, so focus returns to the same
      // plugin's Update button as it is now, or to the list's heading when
      // the row is gone.
      returnFocus: () => liveUpdateButton(name) || byId('pluginInstalledHeading'),
      documentRef: document,
      label: 'Review plugin update',
      homeLinks: true,
      // The installed version, its update badge and the notice count read
      // again; the reader stays where they were on the page.
      onSucceeded: async () => {
        const scroll = typeof window.scrollY === 'number' ? window.scrollY : null;
        await window.refreshPluginsPage();
        if (scroll !== null && typeof window.scrollTo === 'function') window.scrollTo(0, scroll);
      },
      // Whatever the dialog last showed (a hold, an unknown outcome), the row
      // reads the plugin's status again; closing stopped nothing on the server.
      onClosed: dialog => {
        if (!dialog.operation || dialog.operation.status !== 'succeeded') {
          void refreshHomeUpgradeStatus(name);
        }
      }
    });
  }

  let updateAttempt = 0;

  // pluginUpdate updates from the plugin's recorded source, or, with
  // options.fromList, switches it to the version the Workspace Directory's
  // plugin list names. A switch always shows the review first: the list is
  // untrusted, so its source and commit are disclosed before anything runs.
  // options.trigger is the control that asked, for focus on return.
  window.pluginUpdate = async function (name, options) {
    const fromList = Boolean(options && options.fromList);
    const trigger = (options && options.trigger) || document.activeElement || null;
    const attempt = ++updateAttempt;
    const url = '/api/plugins/' + encodeURIComponent(name) + '/update';
    const prev = installedCache.find(p => p.name === name);
    const oldVersion = (prev && prev.version) || '';
    // A reviewed install already on its latest release is refused with a coded
    // 409. That is information, not a failure, so it is matched on the code and
    // never on the message text. Every other failure still throws.
    let reviewed = '';
    const update = async confirm => {
      const body = fromList ? { confirm, from_list: true } : { confirm };
      // The confirm names the candidate the review showed; one whose access
      // changed since is refused (plugin_changed_since_review).
      if (confirm && reviewed) body.fingerprint = reviewed;
      const result = await window.PluginLifecycle.request('POST', url, body);
      if (result.ok) return result.data;
      if (result.status === 409 && result.data && result.data.code === 'reviewed_release_current') {
        notify(result.error, 'info');
        return null;
      }
      // A Home uses this plugin, so its update is the reviewed Home upgrade.
      // That upgrade reviews the plugin's own newer release, never the plugin
      // list's source, so a switch to the list's version stays refused rather
      // than quietly becoming an update from a different source.
      if (result.status === 409 && result.data && result.data.code === 'home_upgrade_required') {
        if (fromList) {
          notify(
            name +
              " cannot switch to the plugin list's version while a Base uses it. Nothing was changed.",
            'warning'
          );
        } else if (attempt === updateAttempt) {
          // Only the newest Update click opens a review.
          openHomeUpgradeReview(name, trigger);
        }
        return null;
      }
      throw new Error(result.error);
    };
    try {
      const data = await update(false);
      if (!data) return;
      reviewed = reviewedFingerprint(data);
      const doUpdate = async () => {
        const res = await update(true);
        if (!res) return;
        announcePluginsChanged(name);
        await window.refreshPluginsPage();
        const newVersion = (res && res.plugin && res.plugin.version) || '';
        if (newVersion && oldVersion && newVersion !== oldVersion) {
          notify('Updated ' + name + ' to ' + newVersion, 'success');
        } else if (data.changed) {
          notify('Updated ' + name, 'success');
        } else {
          notify(name + ' is already up to date', 'info');
        }
      };
      if (data.changed || fromList) {
        // The component set changed (or the source comes from the plugin
        // list), so disclose and confirm in context without moving the user
        // to the unrelated install form.
        showUpdateTrust(name, data.trust, doUpdate, fromList ? data.source : '', trigger);
      } else {
        await doUpdate();
      }
    } catch (e) {
      notify('Update failed: ' + e.message, 'error');
    }
  };

  // ---- marketplaces (official browse + user-added) ----

  const officialState = {
    name: '',
    source: '',
    added: false,
    loaded: false,
    entries: [],
    installed: new Set()
  };

  async function getInstalledNames() {
    try {
      const data = await api('GET', '/api/plugins');
      return new Set(((data && data.plugins) || []).map(p => p.name));
    } catch (_) {
      return new Set();
    }
  }

  // loadMarketplaces drives the user-added list and records the official
  // marketplace's identity (name/source/added) for the browse modal. The
  // official catalog itself is loaded lazily when the modal opens, and is never
  // duplicated in the user-added list.
  window.loadMarketplaces = async function () {
    const el = byId('marketplaceList');
    let data;
    try {
      data = await api('GET', '/api/plugins/marketplaces');
    } catch (e) {
      if (el)
        el.innerHTML =
          '<p class="text-danger mb-0">Failed to load marketplaces: ' + esc(e.message) + '</p>';
      return;
    }
    const official = (data && data.official) || {};
    officialState.name = official.name || '';
    officialState.source = official.source || '';
    officialState.added = !!official.added;

    if (el) {
      const others = ((data && data.marketplaces) || []).filter(m => m.name !== officialState.name);
      el.innerHTML = others.length
        ? others.map(renderMarketplace).join('')
        : '<p class="text-muted mb-0">No marketplaces added.</p>';
      mountPluginIcons(el);
    }
  };

  // ---- official browse (modal) ----

  function officialGridMessage(html) {
    const empty = byId('officialEmpty');
    const grid = byId('officialGrid');
    if (empty) empty.innerHTML = '';
    if (grid) grid.innerHTML = html;
  }

  // ensureOfficialLoaded makes the official catalog browsable on demand: it adds
  // the official marketplace if it isn't already (a one-time clone), then loads
  // and renders its entries. Called when the modal opens, so the user never has
  // to "add" anything — they just browse. Pass force=true to re-read (e.g. after
  // an install or via Refresh).
  async function ensureOfficialLoaded(force) {
    if (officialState.loaded && !force) {
      await refreshOfficialInstalled();
      return;
    }
    officialGridMessage('<p class="text-muted mb-0">Loading official plugins&hellip;</p>');
    try {
      if (!officialState.added) {
        await api('POST', '/api/plugins/marketplaces', { source: officialState.source });
        officialState.added = true;
      }
      const data = await api('GET', '/api/plugins/marketplaces');
      const off = ((data && data.marketplaces) || []).find(m => m.name === officialState.name);
      officialState.entries = (off && off.plugins) || [];
      officialState.installed = await getInstalledNames();
      officialState.loaded = true;

      if (!officialState.entries.length) {
        officialGridMessage(
          '<p class="text-muted mb-0">The official catalog is empty or could not be read.</p>'
        );
        return;
      }
      populateOfficialFilters();
      wireOfficialGrid();
      renderOfficialGrid();
    } catch (e) {
      officialGridMessage(
        '<p class="text-danger mb-0">Failed to load the official catalog: ' +
          esc(e.message) +
          '</p>'
      );
    }
  }

  async function refreshOfficialInstalled() {
    if (!officialState.loaded) return;
    officialState.installed = await getInstalledNames();
    renderOfficialGrid();
  }

  function fillSelect(sel, allLabel, values) {
    if (!sel) return;
    const current = sel.value;
    sel.innerHTML =
      '<option value="">' +
      esc(allLabel) +
      '</option>' +
      values.map(v => '<option value="' + esc(v) + '">' + esc(v) + '</option>').join('');
    if (values.indexOf(current) !== -1) sel.value = current;
  }

  function populateOfficialFilters() {
    const cats = new Set();
    const tags = new Set();
    officialState.entries.forEach(e => {
      if (e.category) cats.add(e.category);
      (e.tags || []).forEach(t => tags.add(t));
    });
    fillSelect(byId('officialCategory'), 'All categories', [...cats].sort());
    fillSelect(byId('officialTag'), 'All tags', [...tags].sort());
  }

  function filteredEntries() {
    const q = ((byId('officialSearch') && byId('officialSearch').value) || '').trim().toLowerCase();
    const cat = (byId('officialCategory') && byId('officialCategory').value) || '';
    const tag = (byId('officialTag') && byId('officialTag').value) || '';
    return officialState.entries.filter(e => {
      if (cat && e.category !== cat) return false;
      if (tag && (e.tags || []).indexOf(tag) === -1) return false;
      if (q) {
        const hay = [e.name, e.description, (e.tags || []).join(' '), (e.keywords || []).join(' ')]
          .join(' ')
          .toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
  }

  window.officialFilter = function () {
    renderOfficialGrid();
  };

  function renderOfficialGrid() {
    const grid = byId('officialGrid');
    if (!grid) return;
    const items = filteredEntries();
    grid.innerHTML = items.length
      ? items.map(renderOfficialCard).join('')
      : '<p class="text-muted mb-0">No plugins match your filters.</p>';
    mountPluginIcons(grid);
  }

  function renderOfficialCard(e) {
    const installed = officialState.installed.has(e.name);
    const cat = e.category ? '<span class="badge bg-secondary">' + esc(e.category) + '</span>' : '';
    const author =
      e.author && e.author.name
        ? '<div class="small text-muted">by ' + esc(e.author.name) + '</div>'
        : '';
    const tags = (e.tags || [])
      .map(t => '<span class="badge bg-light text-dark border me-1">' + esc(t) + '</span>')
      .join('');
    const installBtn = installed
      ? '<button class="modern-btn modern-btn-secondary" disabled>Installed</button>'
      : '<button class="modern-btn modern-btn-primary" data-official-install="' +
        esc(e.name) +
        '">Install</button>';
    return (
      '<div class="col-md-6 col-lg-4">' +
      '<div class="modern-card h-100 p-3">' +
      '<div class="d-flex justify-content-between align-items-start gap-2">' +
      '<div class="fw-semibold plugin-identity">' +
      esc(e.name) +
      '</div>' +
      cat +
      '</div>' +
      author +
      (e.description ? '<div class="small text-muted mt-1">' + esc(e.description) + '</div>' : '') +
      (tags ? '<div class="mt-2">' + tags + '</div>' : '') +
      '<div class="d-flex gap-2 mt-3">' +
      installBtn +
      '<button class="modern-btn modern-btn-secondary" data-official-details="' +
      esc(e.name) +
      '">Details</button>' +
      '</div>' +
      '<div class="official-detail small mt-2" data-detail="' +
      esc(e.name) +
      '" style="display:none;"></div>' +
      '</div></div>'
    );
  }

  // Delegated click handling survives grid re-renders (the grid element persists;
  // only its innerHTML changes), so it is wired once.
  function wireOfficialGrid() {
    const grid = byId('officialGrid');
    if (!grid || grid.dataset.wired) return;
    grid.dataset.wired = '1';
    grid.addEventListener('click', function (ev) {
      const inst = ev.target.closest('[data-official-install]');
      if (inst) {
        officialInstall(inst.getAttribute('data-official-install'));
        return;
      }
      const conf = ev.target.closest('[data-official-confirm]');
      if (conf) {
        officialConfirmInstall(conf.getAttribute('data-official-confirm'));
        return;
      }
      const can = ev.target.closest('[data-official-cancel]');
      if (can) {
        const b = detailBox(can.getAttribute('data-official-cancel'));
        if (b) {
          b.style.display = 'none';
          b.dataset.loaded = '';
        }
        return;
      }
      const det = ev.target.closest('[data-official-details]');
      if (det) {
        toggleOfficialDetails(det.getAttribute('data-official-details'));
      }
    });
  }

  function detailBox(name) {
    const sel = window.CSS && CSS.escape ? CSS.escape(name) : name;
    return document.querySelector('.official-detail[data-detail="' + sel + '"]');
  }

  async function toggleOfficialDetails(name) {
    const box = detailBox(name);
    if (!box) return;
    if (box.style.display !== 'none') {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    if (box.dataset.loaded) return;

    const e = officialState.entries.find(x => x.name === name) || {};
    let meta = '';
    if (e.author && (e.author.name || e.author.email)) {
      meta +=
        '<div>Author: ' +
        esc(e.author.name || '') +
        (e.author.email ? ' &lt;' + esc(e.author.email) + '&gt;' : '') +
        '</div>';
    }
    if (e.homepage)
      meta +=
        '<div>Homepage: <a href="' +
        esc(e.homepage) +
        '" target="_blank" rel="noopener">' +
        esc(e.homepage) +
        '</a></div>';
    if (e.category) meta += '<div>Category: ' + esc(e.category) + '</div>';
    box.innerHTML = meta + '<div class="text-muted mt-2">Loading what it will register…</div>';

    try {
      const data = await api('POST', '/api/plugins/marketplaces/install', {
        marketplace: officialState.name,
        plugin: name,
        confirm: false
      });
      box.innerHTML = meta + '<div class="fw-semibold mt-2">This plugin will register:</div>';
      box.appendChild(window.PluginLifecycle.renderTrustReport(data.trust));
      box.dataset.loaded = '1';
    } catch (err) {
      box.innerHTML =
        meta +
        '<div class="text-danger mt-2">Could not load details: ' +
        esc(err.message) +
        '</div>';
    }
  }

  // Install is confirmed inline inside the card, not via the page-level trust
  // panel — that panel renders behind the open modal and would be unclickable.
  async function officialInstall(name) {
    const box = detailBox(name);
    if (!box) return;
    box.dataset.loaded = '';
    box.style.display = 'block';
    box.innerHTML = '<div class="text-muted">Preparing install&hellip;</div>';
    try {
      const data = await api('POST', '/api/plugins/marketplaces/install', {
        marketplace: officialState.name,
        plugin: name,
        confirm: false
      });
      box.innerHTML = '<div class="fw-semibold">This plugin will register:</div>';
      box.appendChild(window.PluginLifecycle.renderTrustReport(data.trust));
      box.dataset.fingerprint = reviewedFingerprint(data);
      box.insertAdjacentHTML(
        'beforeend',
        '<div class="d-flex gap-2 mt-2">' +
          '<button class="modern-btn modern-btn-primary" data-official-confirm="' +
          esc(name) +
          '">Confirm install</button>' +
          '<button class="modern-btn modern-btn-secondary" data-official-cancel="' +
          esc(name) +
          '">Cancel</button>' +
          '</div>'
      );
    } catch (e) {
      box.innerHTML = '<div class="text-danger">Preview failed: ' + esc(e.message) + '</div>';
    }
  }

  async function officialConfirmInstall(name) {
    const box = detailBox(name);
    const fingerprint = (box && box.dataset.fingerprint) || '';
    if (box) box.innerHTML = '<div class="text-muted">Installing&hellip;</div>';
    try {
      await api('POST', '/api/plugins/marketplaces/install', {
        marketplace: officialState.name,
        plugin: name,
        confirm: true,
        fingerprint
      });
      announcePluginsChanged(name);
      await window.refreshPluginsPage();
      window.loadMarketplaces();
      officialState.installed = await getInstalledNames();
      renderOfficialGrid(); // card rebuilds showing "Installed"
    } catch (e) {
      if (box)
        box.innerHTML = '<div class="text-danger">Install failed: ' + esc(e.message) + '</div>';
    }
  }

  // ---- user-added marketplaces ----

  function renderMarketplace(mp) {
    const name = esc(mp.name);
    const entries = (mp.plugins || [])
      .map(
        e =>
          '<li class="d-flex justify-content-between align-items-center py-1">' +
          '<span class="plugin-identity">' +
          esc(e.name) +
          (e.description
            ? ' <span class="text-muted small">' + esc(e.description) + '</span>'
            : '') +
          '</span>' +
          '<button class="modern-btn modern-btn-secondary" onclick="marketplaceInstall(\'' +
          name +
          "', '" +
          esc(e.name) +
          '\')">Install</button>' +
          '</li>'
      )
      .join('');
    return (
      '<div class="border-bottom py-2">' +
      '<div class="fw-semibold">' +
      name +
      ' <span class="text-muted small">' +
      esc(mp.source || '') +
      '</span></div>' +
      '<ul class="list-unstyled mb-0">' +
      (entries || '<li class="text-muted small">No plugins listed.</li>') +
      '</ul>' +
      '</div>'
    );
  }

  window.addMarketplace = async function () {
    const source = byId('marketplaceSource').value.trim();
    if (!source) {
      notify('Enter a marketplace source.', 'warning');
      return;
    }
    try {
      await api('POST', '/api/plugins/marketplaces', { source });
      byId('marketplaceSource').value = '';
      window.loadMarketplaces();
      notify('Marketplace added', 'success');
    } catch (e) {
      notify('Add marketplace failed: ' + e.message, 'error');
    }
  };

  window.marketplaceInstall = async function (marketplace, pluginName) {
    try {
      const data = await api('POST', '/api/plugins/marketplaces/install', {
        marketplace,
        plugin: pluginName,
        confirm: false
      });
      showTrust(data.trust, async () => {
        await api('POST', '/api/plugins/marketplaces/install', {
          marketplace,
          plugin: pluginName,
          confirm: true,
          fingerprint: reviewedFingerprint(data)
        });
        announcePluginsChanged(pluginName);
        window.pluginCancelInstall();
        await window.refreshPluginsPage();
        window.loadMarketplaces();
        refreshOfficialInstalled(); // reflect new install in the official modal grid
        notify('Installed ' + pluginName, 'success');
      });
    } catch (e) {
      notify('Preview failed: ' + e.message, 'error');
    }
  };

  document.addEventListener('DOMContentLoaded', function () {
    wireInstalledActions();
    wirePluginUpdateModal();
    wireWorkspaceListBanner();
    window.loadPlugins();
    window.loadWorkspaceList();
    updateController.start();
    window.loadMarketplaces();
    // Load the official catalog lazily when its modal opens (auto-adds on first
    // open so the user just browses); the Refresh button re-reads it.
    const modalEl = byId('officialModal');
    if (modalEl)
      modalEl.addEventListener('shown.bs.modal', function () {
        ensureOfficialLoaded(false);
      });
    const refreshBtn = byId('officialRefreshBtn');
    if (refreshBtn)
      refreshBtn.onclick = function () {
        ensureOfficialLoaded(true);
      };
    window.addEventListener('beforeunload', () => updateController.stop(), { once: true });
  });
})();
