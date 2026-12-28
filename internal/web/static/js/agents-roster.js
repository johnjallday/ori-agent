/*
 * Agents roster + stage controller (game-inspired Agents page, G2–G4).
 *
 * Browse the roster, select an agent, and inspect/edit it on the stage across
 * three tabs (Overview / Prompt / Workspaces). Selection persists across
 * reloads (URL ?agent= + localStorage). The system prompt is loaded lazily —
 * fetched/built only the first time the Prompt tab is opened for an agent.
 *
 * G3 adds editing to Overview and Prompt: version-checked saves against
 * PATCH /api/agents/{name} (expected_version), inline validation, a stale-edit
 * conflict banner with reload, shared-definition confirmation, and an
 * unsaved-changes guard on tab/card switches. CLI/built-in agents (no version
 * token) stay read-only.
 *
 * G4 adds the Workspaces tab editor (reconcile membership via
 * PUT /api/agents/{name}/workspaces) plus create-agent and delete-agent
 * lifecycle from the roster/stage.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'ori.roster.selectedAgent';
  var TAB_ORDER = ['overview', 'prompt', 'workspaces', 'toolbox'];
  // Below this width the Inspector stops being a column beside the collection
  // and becomes a modal sheet over it. Kept in sync with the same breakpoint in
  // agents-roster.css.
  var INSPECTOR_SHEET_MAX_WIDTH = 1100;

  var state = {
    agents: [],
    filtered: [],
    byName: {},
    // Derived presentation projection of `agents`, keyed by agent name. Not a
    // second roster store: it holds no facts of its own, is rebuilt from
    // `agents` on every list load and after any record patch, and is the only
    // thing Gallery cards, List rows, and the Inspector hero read (PRD FR2).
    viewByName: {},
    selected: null,
    detailCache: {},
    query: '',
    sort: 'name-asc',
    // Presentation mode for the one collection. Gallery is the default whenever
    // no valid preference is present (PRD FR11).
    view: 'gallery',
    // Sectioning of the same filtered, sorted result. 'none' renders the flat
    // grid the page has always rendered (PRD FR-22).
    group: 'none',
    // Section keys the viewer has collapsed, persisted per viewer.
    collapsed: new Set(),
    // The cards actually in the DOM, in DOM order. Distinct from `filtered`
    // because grouping by workspace draws a multi-workspace agent once per
    // section, so render order and render LENGTH both diverge from the filtered
    // list. Every index-based interaction — arrow keys, shift-range, Select
    // visible — walks this, not `filtered`, or it would address the wrong card
    // (PRD FR-30/FR-31).
    rendered: [],
    focusIndex: -1,
    providers: null,
    providerLimits: [],
    limitsWarningLogged: false,
    limitsPending: false,
    // Whether the Inspector is showing. Closing it is a presentation change:
    // the focused agent, its history, and the checked set all survive
    // (PRD FR49/FR51).
    inspectorOpen: false,
    // The card control that last opened the Inspector, so a mobile close can
    // hand focus back to it when it still exists (PRD FR53).
    inspectorOpener: null,
    // Metadata-driven filters. Categories combine with AND; `health` is a
    // multi-value set combining with OR (PRD FR73). None are ever persisted to
    // the checked set — only to the URL (PRD FR77/FR80).
    filters: {
      health: new Set(),
      role: '',
      source: '',
      assignment: '',
      tag: '',
      workspace: '',
      favorite: false
    },
    // Checked agents: the session-only bulk-selection set, kept entirely separate
    // from `selected` (the focused agent driving the stage). Never persisted to
    // URL or localStorage; a reload starts empty (PRD FR1/FR12/FR13).
    checked: new Set(),
    // Anchor index (into the current sorted+filtered roster) for Shift-click and
    // Shift+Space contiguous range selection (PRD FR10).
    rangeAnchor: -1
  };

  var els = {};
  var inspectorInertRoots = [];
  var collectionDialogOpeners = new WeakMap();
  var inspectorViewportFrame = null;

  // The personal-assistant relationship, read once on load (Mission 01, PRD
  // FR19) and again after a hire or repair attempt. `state` stays null until
  // the read answers, and when it cannot be read; either way New Agent opens
  // the ordinary form.
  var assistant = { state: null, known: false, pending: null };

  document.addEventListener('DOMContentLoaded', init);

  function init() {
    els = {
      list: document.getElementById('rosterList'),
      count: document.getElementById('rosterCount'),
      stats: document.getElementById('rosterStats'),
      providerLimits: document.getElementById('providerLimits'),
      search: document.getElementById('rosterSearch'),
      sort: document.getElementById('rosterSort'),
      group: document.getElementById('rosterGroup'),
      empty: document.getElementById('rosterEmpty'),
      inspector: document.getElementById('inspector'),
      inspectorScroll: document.getElementById('inspectorScroll'),
      inspectorClose: document.getElementById('inspectorClose'),
      inspectorBackdrop: document.getElementById('inspectorBackdrop'),
      shell: document.getElementById('collectionShell'),
      toolboxBody: document.getElementById('toolboxBody'),
      loading: document.getElementById('rosterLoading'),
      error: document.getElementById('rosterError'),
      retry: document.getElementById('rosterRetry'),
      clearSearch: document.getElementById('rosterClearSearch'),
      placeholder: document.getElementById('stagePlaceholder'),
      stage: document.getElementById('stage'),
      avatar: document.getElementById('stageAvatar'),
      name: document.getElementById('stageName'),
      klass: document.getElementById('stageClass'),
      character: document.getElementById('stageCharacter'),
      favorite: document.getElementById('stageFavorite'),
      purpose: document.getElementById('stagePurpose'),
      vitals: document.getElementById('stageVitals'),
      progression: document.getElementById('stageProgression'),
      overviewFacts: document.getElementById('overviewFacts'),
      overviewDesc: document.getElementById('overviewDesc'),
      promptBody: document.getElementById('promptBody'),
      workspacesBody: document.getElementById('workspacesBody'),
      stageDelete: document.getElementById('stageDelete'),
      stageFullPage: document.getElementById('stageFullPage'),
      stageFavoriteToggle: document.getElementById('stageFavoriteToggle'),
      newAgentBtn: document.getElementById('newAgentBtn'),
      selectAll: document.getElementById('rosterSelectAll'),
      clearSelection: document.getElementById('rosterClearSelection'),
      bulkBar: document.getElementById('bulkBar'),
      bulkCount: document.getElementById('bulkCount'),
      bulkLive: document.getElementById('bulkLive'),
      bulkAddTags: document.getElementById('bulkAddTags'),
      bulkRemoveTags: document.getElementById('bulkRemoveTags'),
      bulkSetRole: document.getElementById('bulkSetRole'),
      bulkFavorite: document.getElementById('bulkFavorite'),
      bulkUnfavorite: document.getElementById('bulkUnfavorite'),
      bulkDelete: document.getElementById('bulkDelete'),
      bulkResult: document.getElementById('bulkResult'),
      bulkResultSummary: document.getElementById('bulkResultSummary'),
      bulkResultList: document.getElementById('bulkResultList'),
      bulkResultDismiss: document.getElementById('bulkResultDismiss'),
      bulkDeleteDialog: document.getElementById('bulkDeleteDialog'),
      bulkDeleteBody: document.getElementById('bulkDeleteBody'),
      bulkDeleteCancel: document.getElementById('bulkDeleteCancel'),
      bulkDeleteConfirm: document.getElementById('bulkDeleteConfirm'),
      bulkTagsDialog: document.getElementById('bulkTagsDialog'),
      bulkTagsTitle: document.getElementById('bulkTagsTitle'),
      bulkTagsBody: document.getElementById('bulkTagsBody'),
      bulkTagsCancel: document.getElementById('bulkTagsCancel'),
      bulkTagsConfirm: document.getElementById('bulkTagsConfirm'),
      filterRole: document.getElementById('filterRole'),
      filterSource: document.getElementById('filterSource'),
      filterAssignment: document.getElementById('filterAssignment'),
      filterTag: document.getElementById('filterTag'),
      filterWorkspace: document.getElementById('filterWorkspace'),
      quickFilters: document.querySelector('.quick-filters'),
      viewToggle: document.querySelector('.view-toggle'),
      clearFilters: document.getElementById('clearFilters'),
      filtersButton: document.getElementById('filtersButton'),
      filtersPanel: document.getElementById('filtersPanel'),
      filtersBadge: document.getElementById('filtersBadge'),
      filtersClose: document.getElementById('filtersClose'),
      filtersDone: document.getElementById('filtersDone'),
      map: document.getElementById('rosterMap'),
      menuHost: document.getElementById('rosterMenuHost'),
      coachmark: document.getElementById('rosterCoachmark'),
      coachmarkCopy: document.getElementById('rosterCoachmarkCopy'),
      coachmarkNext: document.getElementById('rosterCoachmarkNext'),
      coachmarkDismiss: document.getElementById('rosterCoachmarkDismiss'),
      faces: document.getElementById('rosterFaces'),
      facesCopy: document.getElementById('rosterFacesCopy'),
      facesGive: document.getElementById('rosterFacesGive'),
      facesDismiss: document.getElementById('rosterFacesDismiss'),
      facesDialog: document.getElementById('facesDialog'),
      facesBody: document.getElementById('facesBody'),
      facesCancel: document.getElementById('facesCancel'),
      facesConfirm: document.getElementById('facesConfirm'),
      nextStep: document.getElementById('stageNextStep'),
      emptyMsg: document.getElementById('rosterEmptyMsg'),
      emptyClearFilters: document.getElementById('rosterEmptyClearFilters'),
      emptyCreate: document.getElementById('rosterEmptyCreate')
    };

    // Restore search/sort/filters/tab from the URL synchronously, before any
    // fetch fires. Doing this later (e.g. inside loadAgents()'s success
    // handler) raced a fresh keystroke/programmatic fill against this
    // function's direct `els.search.value =` write: on a reload, the URL
    // still carries the previous ?q=, and if that write lands mid-keystroke
    // it can corrupt what the user just typed instead of merely being a
    // harmless no-op. state.query/filters/pendingUrlTab set here are read
    // later by populateFilterOptions()/applyFilterSort()/restoreTabFromUrl()
    // once the roster actually loads, so running early doesn't skip anything
    // — it just stops re-running on every subsequent loadAgents() (e.g. the
    // Retry button), which was clobbering in-progress edits on each retry.
    applyUrlToState();

    // Mission 01's links (Home's card and repair banners, Ori's hand-off) land
    // here with ?quest=meet-assistant. Read now: the roster's own URL sync
    // rewrites the query once the collection loads, and drops it.
    var arrival = new URLSearchParams(window.location.search);
    var arrivedForMission = arrival.get('quest') === 'meet-assistant';
    // The assistant's "Hire an agent for this" chip (a reply on a model that
    // cannot propose a hire itself) lands here with ?hire=1&brief=…: the Hire
    // card opens with that brief and no role chosen. Nothing is hired by the
    // arrival; the card's Hire and start is.
    var arrivedToHire = arrival.get('hire') === '1';
    var arrivalBrief = String(arrival.get('brief') || '').trim();
    loadAssistantState().then(function () {
      // Meeting the assistant is direct (assistant-hq-onboarding group 2): the
      // mission's arrival opens the personal-assistant configuration itself —
      // the hire preset, or a repair's one-button view — with no New Agent or
      // Hire to find first. Opening it creates nothing; the form's Hire does.
      var mode = assistantPresetView().mode;
      if (
        arrivedForMission &&
        (mode === 'form' || mode === 'reconnect' || mode === 'blocked' || mode === 'resume')
      ) {
        renderCreate('assistant');
        return;
      }
      if (arrivedToHire) {
        openCreateModal({
          prefill: {
            brief: arrivalBrief,
            requireRole: true,
            note: arrivalBrief
              ? 'From your request to your assistant. Choose a role for it.'
              : 'Choose a role and say what the agent should do.'
          }
        });
      }
    });

    // Character art is an enhancement layered onto an already-rendered
    // collection, never a precondition for it: the fetch is fired without being
    // awaited, and portraits swap in when it lands. A catalog that fails or
    // never arrives simply leaves every agent on its deterministic identity
    // (FR-14/FR-101/FR-124).
    // The cached view models hold only the catalog *id*, and avatarInput()
    // looks the entry up fresh, so repainting needs no cache invalidation.
    if (window.CharacterCatalog) {
      window.CharacterCatalog.onChange(function () {
        if (state.agents.length) renderRoster();
        if (state.selected) renderStage(state.selected);
      });
      window.CharacterCatalog.load();
    }

    // Read before the first render so a section the viewer collapsed last visit
    // is already collapsed on the first paint rather than flashing open.
    loadCollapsed();

    els.search.addEventListener('input', onSearch);
    els.sort.addEventListener('change', onSort);
    els.group.addEventListener('change', onGroupChange);
    els.clearSearch.addEventListener('click', function () {
      els.search.value = '';
      onSearch();
      els.search.focus();
    });
    els.retry.addEventListener('click', function () {
      setCollectionState('loading');
      loadAgents();
    });
    els.list.addEventListener('click', onListClick);
    els.list.addEventListener('keydown', onListKeydown);
    els.list.addEventListener('change', onListChange);
    // One delegated listener per gesture, on the collection rather than per
    // card: cards are rebuilt on every render, so per-card binding would be
    // lost on the next group-by or collapse.
    els.list.addEventListener('contextmenu', onCardContextMenu);
    els.list.addEventListener('keydown', onCardMenuKey);
    els.list.addEventListener('touchstart', onCardTouchStart, { passive: true });
    els.list.addEventListener('touchmove', onCardTouchMove, { passive: true });
    els.list.addEventListener('touchend', cancelLongPress);
    els.list.addEventListener('touchcancel', cancelLongPress);
    els.newAgentBtn.addEventListener('click', openCreate);
    var createModal = createModalElement();
    if (createModal) {
      createModal.addEventListener('hidden.bs.modal', function () {
        leaveHireMode();
        // A hidden modal may retain activeElement until the next layout. That
        // is not an intentional focus move; restore its actual outside invoker.
        var active = document.activeElement;
        if (!active || active === document.body || createModal.contains(active)) {
          restoreCollectionDialog(createModal, els.newAgentBtn);
        } else collectionDialogOpeners.delete(createModal);
      });
    }
    els.stageDelete.addEventListener('click', onDeleteClick);
    els.stageFavoriteToggle.addEventListener('click', onStageFavoriteClick);

    els.selectAll.addEventListener('click', selectAllVisible);
    els.clearSelection.addEventListener('click', function () {
      clearSelection(true);
    });

    els.filterRole.addEventListener('change', function () {
      state.filters.role = els.filterRole.value;
      onFilterChange();
    });
    els.filterSource.addEventListener('change', function () {
      state.filters.source = els.filterSource.value;
      onFilterChange();
    });
    els.filterAssignment.addEventListener('change', function () {
      state.filters.assignment = els.filterAssignment.value;
      onFilterChange();
    });
    els.filterTag.addEventListener('change', function () {
      state.filters.tag = els.filterTag.value;
      onFilterChange();
    });
    els.filterWorkspace.addEventListener('change', function () {
      state.filters.workspace = els.filterWorkspace.value;
      onFilterChange();
    });
    els.quickFilters.addEventListener('click', onQuickFilterClick);
    els.viewToggle.addEventListener('click', onViewToggleClick);

    els.coachmarkNext.addEventListener('click', function () {
      showCoachmarkStep(coachmarkStep + 1);
    });
    els.coachmarkDismiss.addEventListener('click', dismissCoachmark);
    // Opening a card is the lesson: once someone has done it, the hint has
    // nothing left to teach and stays gone.
    els.list.addEventListener('click', function (e) {
      if (coachmarkStep >= 0 && e.target.closest('.roster-card__open')) dismissCoachmark();
    });

    els.filtersButton.addEventListener('click', openFilters);
    els.filtersClose.addEventListener('click', closeFilters);
    els.filtersDone.addEventListener('click', closeFilters);
    // Native <dialog> fires 'cancel' on Escape. Preventing the default and
    // routing through closeFilters() keeps the aria-expanded flag and the focus
    // return on one path, whichever way the panel was dismissed (FR-15).
    els.filtersPanel.addEventListener('cancel', function (e) {
      e.preventDefault();
      closeFilters();
    });
    // Clicking the backdrop of a modal dialog targets the dialog element itself,
    // never its contents, which is what tells a backdrop click from a click on
    // any control inside the panel.
    els.filtersPanel.addEventListener('click', function (e) {
      if (e.target === els.filtersPanel) closeFilters();
    });

    els.inspectorClose.addEventListener('click', function () {
      closeInspector({ restoreFocus: true });
    });
    els.inspectorBackdrop.addEventListener('click', function () {
      closeInspector({ restoreFocus: true });
    });
    // Escape closes the modal sheet before anything else can act on it, but
    // only while the sheet is actually presented, so it never steals Escape
    // from a dialog or from the desktop layout (PRD FR87).
    document.addEventListener('keydown', onInspectorKeydown);
    document.addEventListener('focusin', onInspectorFocus);
    // Crossing the breakpoint changes which presentation is correct; the open
    // agent and every other piece of state stay exactly as they were.
    window.addEventListener('resize', reflectInspectorPresentation);
    window.addEventListener('scroll', scheduleInspectorViewport, { passive: true });
    if (typeof ResizeObserver === 'function') {
      var inspectorLayoutObserver = new ResizeObserver(scheduleInspectorViewport);
      inspectorLayoutObserver.observe(els.shell.parentElement);
      var navbar = document.querySelector('.ori-navbar');
      if (navbar) inspectorLayoutObserver.observe(navbar);
      var launcher = document.getElementById('personalAssistantLauncher');
      if (launcher) inspectorLayoutObserver.observe(launcher);
    }
    if (document.fonts) document.fonts.ready.then(scheduleInspectorViewport);
    // The Filters panel is anchored to a button whose position moves with the
    // toolbar, so an open panel has to be re-pinned on resize — including the
    // crossing between popover and bottom sheet.
    window.addEventListener('resize', function () {
      if (els.filtersPanel && els.filtersPanel.open) positionFilters();
    });
    els.clearFilters.addEventListener('click', clearFilters);
    els.emptyClearFilters.addEventListener('click', clearFilters);
    els.emptyCreate.addEventListener('click', openCreate);
    // Status summary tiles double as health filter buttons (PRD FR72).
    els.stats.addEventListener('click', onStatTileClick);

    els.bulkDelete.addEventListener('click', openBulkDelete);
    els.bulkDeleteCancel.addEventListener('click', function () {
      closeBulkDelete();
    });
    els.bulkDeleteConfirm.addEventListener('click', runBulkDelete);
    els.bulkResultDismiss.addEventListener('click', dismissBulkResult);
    // Native <dialog> fires 'cancel' on Escape; keep our teardown consistent.
    els.bulkDeleteDialog.addEventListener('cancel', function (e) {
      e.preventDefault();
      closeBulkDelete();
    });

    els.bulkAddTags.addEventListener('click', function (event) {
      openBulkTags('add', event.currentTarget);
    });
    els.bulkRemoveTags.addEventListener('click', function (event) {
      openBulkTags('remove', event.currentTarget);
    });
    els.bulkSetRole.addEventListener('click', function (event) {
      openBulkTags('role', event.currentTarget);
    });
    els.bulkTagsCancel.addEventListener('click', closeBulkTags);
    els.bulkTagsConfirm.addEventListener('click', runBulkTags);
    els.bulkTagsDialog.addEventListener('cancel', function (e) {
      e.preventDefault();
      closeBulkTags();
    });
    els.facesGive.addEventListener('click', openFaces);
    els.facesDismiss.addEventListener('click', dismissFacesPrompt);
    els.facesCancel.addEventListener('click', closeFaces);
    els.facesConfirm.addEventListener('click', runFaces);
    els.facesBody.addEventListener('change', reflectFacesConfirm);
    els.facesDialog.addEventListener('cancel', function (e) {
      e.preventDefault();
      closeFaces();
    });

    els.bulkFavorite.addEventListener('click', function () {
      runBulkFavorite(true);
    });
    els.bulkUnfavorite.addEventListener('click', function () {
      runBulkFavorite(false);
    });

    var tabs = document.querySelectorAll('.stage__tab');
    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        requestTab(tab.dataset.tab, true);
      });
      tab.addEventListener('keydown', onTabKeydown);
    });

    // A Back/Forward-cache restore must not keep membership from before the
    // full-page editor. Reuse the collection load, never poll per agent.
    window.addEventListener('pageshow', function (event) {
      if (event.persisted) {
        state.detailCache = {};
        loadAgents();
      }
    });
    window.addEventListener('popstate', function () {
      // Restore search/sort/filters/tab and the focused agent from the URL, but
      // never the (session-only) checked set (PRD FR14/FR80).
      applyUrlToState();
      populateFilterOptions();
      applyFilterSort();
      var name = new URLSearchParams(window.location.search).get('agent');
      // A history entry naming an agent was created by an explicit open (see
      // selectAgent's push default), so restoring it reopens the Inspector to
      // match what was actually on screen at that point (PRD FR34/FR52).
      if (name && state.byName[name]) selectAgent(name, { push: false, openInspector: true });
      restoreTabFromUrl();
    });

    // On a wide screen the Inspector starts open on its placeholder, so the
    // relationship between collection and detail is visible before anything is
    // focused. In sheet mode it stays closed until a card is opened, because a
    // modal sheet over an untouched collection would be in the way.
    state.inspectorOpen = !isSheetMode();
    reflectInspectorPresentation();

    if (els.progression)
      els.progression.addEventListener('click', function (event) {
        if (event.target.closest('[data-limits-refresh]')) loadProviderLimits(true);
      });
    loadProviders();
    if (window.ProviderLimitsUI) {
      window.ProviderLimitsUI.startRefreshCadence(loadProviderLimits);
    } else {
      loadProviderLimits(true);
    }
    // Wait for the role catalog (emblem/accent-color lookup) so the first
    // paint of roster cards renders correct role chips instead of a
    // flash-of-Unspecialized while the catalog fetch is still in flight.
    if (window.RoleCatalog) {
      window.RoleCatalog.ready().then(loadAgents);
    } else {
      loadAgents();
    }
  }

  /* ---- data ---------------------------------------------------------------- */

  // Subscription readings are independent of the provider/model catalog.
  function loadProviderLimits(refresh) {
    if (state.limitsPending) return Promise.resolve();
    var selected = state.selected;
    var refocus = document.activeElement && document.activeElement.matches('[data-limits-refresh]');
    state.limitsPending = true;
    renderSelectedLimits();
    return fetch('/api/usage/limits' + (refresh ? '?refresh=1' : ''))
      .then(function (response) {
        if (!response.ok) throw new Error('usage limits ' + response.status);
        return response.json();
      })
      .then(function (snapshot) {
        if (!snapshot || !Array.isArray(snapshot.providers))
          throw new Error('Invalid limits snapshot');
        state.providerLimits = snapshot.providers;
        state.limitsWarningLogged = false;
        renderProviderPills();
        renderSelectedLimits();
      })
      .catch(function () {
        // Keep the last reading on transient failures, without console noise on
        // every retry or leaking the provider's response into diagnostics.
        if (!state.limitsWarningLogged) console.warn('[roster] usage limits unavailable');
        state.limitsWarningLogged = true;
      })
      .finally(function () {
        state.limitsPending = false;
        renderSelectedLimits();
        if (refocus && selected === state.selected && document.activeElement === document.body) {
          var button = els.progression.querySelector('[data-limits-refresh]');
          if (button) button.focus();
        }
      });
  }

  function renderSelectedLimits() {
    if (state.selected && isPermanent(state.byName[state.selected])) {
      renderProgression(state.selected, state.byName[state.selected]);
    }
  }

  function renderProviderPills() {
    var host = els.providerLimits;
    var ui = window.ProviderLimitsUI;
    if (!host || !ui) return;
    var previous = new Map();
    Array.from(host.children).forEach(function (pill) {
      previous.set(pill.dataset.provider, pill);
    });
    var index = 0;
    state.providerLimits.forEach(function (provider) {
      if (provider.state !== 'ok') return;
      var pill = previous.get(provider.provider);
      if (!pill) {
        pill = document.createElement('button');
        pill.type = 'button';
        pill.dataset.provider = provider.provider;
        pill.addEventListener('click', function () {
          selectAgent(pill.dataset.displayName, { openInspector: true, opener: pill });
        });
      }
      previous.delete(provider.provider);
      pill.dataset.displayName = provider.display_name;
      pill.className =
        'modern-btn modern-btn-secondary roster-limit roster-limit--' + ui.level(provider.level);
      pill.innerHTML = ui.pillLabel(provider);
      pill.title = ui.pillDescription(provider);
      pill.setAttribute('aria-label', pill.title);
      if (host.children[index] !== pill) host.insertBefore(pill, host.children[index] || null);
      index++;
    });
    previous.forEach(function (pill) {
      pill.remove();
    });
    host.hidden = !host.childElementCount;
  }

  // Load the available LLM providers and model metadata independently.
  function loadProviders() {
    fetch('/api/providers')
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (data) {
        state.providers = data && Array.isArray(data.providers) ? data.providers : [];
        // If an agent was already selected and its stage rendered before the
        // model catalog arrived, refresh the catalog-dependent surface: the
        // vitals' legacy-model badge. This used to be guarded against
        // clobbering unsaved edits; with nothing editable here, a repaint is
        // always safe.
        if (state.selected && state.detailCache[state.selected]) {
          renderVitals(state.byName[state.selected], state.detailCache[state.selected]);
          renderOverview(state.selected, state.detailCache[state.selected]);
        }
      })
      .catch(function () {
        state.providers = [];
      });
  }

  function loadAgents() {
    var generation = (state.listGeneration || 0) + 1;
    state.listGeneration = generation;
    if (els.nextStep && !els.nextStep.hidden) {
      els.nextStep.innerHTML =
        '<h3 id="stageNextStepTitle">Workspace work</h3><p class="stage__nextstep-copy">Refreshing membership…</p>';
    }
    fetch('/api/agents/dashboard/list?sort_by=name&order=asc')
      .then(function (r) {
        if (!r.ok) throw new Error('list ' + r.status);
        return r.json();
      })
      .then(function (data) {
        if (state.listGeneration !== generation) return;
        state.detailCache = {};
        var agents = Array.isArray(data) ? data : (data && data.agents) || [];
        // One global constant off the list response, so every card's progress
        // ring is drawn without a request per agent (FR-75). Absent means no
        // ring, which is the same outcome as an agent with no progression.
        state.xpPerLevel = Number((data && data.xp_per_level) || 0);
        renderAgentRootBanner(data && data.agent_root);
        state.agents = agents;
        state.byName = {};
        agents.forEach(function (a) {
          state.byName[a.name] = a;
          // Compare-on-refresh stage-up detection (PRD FR19): no-ops on first
          // sight of an agent, fires a toast on genuine forward progress.
          if (window.StageUpToast && a.evolution && a.evolution.stage) {
            window.StageUpToast.check(a.name, a.evolution.stage);
          }
        });
        rebuildViewModels();
        setCollectionState('ready');
        pruneChecked();
        // applyUrlToState() already ran synchronously at boot (see init()) —
        // re-running it here on every load (including a Retry-button reload)
        // would stomp on search/filter edits made while this fetch was in
        // flight.
        populateFilterOptions();
        applyFilterSort();
        restoreSelection();
        restoreTabFromUrl();
      })
      .catch(function (err) {
        if (state.listGeneration !== generation) return;
        if (els.nextStep && !els.nextStep.hidden) {
          els.nextStep.innerHTML =
            '<h3 id="stageNextStepTitle">Workspace work</h3><p class="stage__nextstep-copy">Membership could not be refreshed. Retry loading agents before opening workspace work.</p>';
        }
        setCollectionState('error');
        console.error('[roster] load failed', err);
      });
  }

  // The user's agents live in the Workspace Directory's Agents folder. When
  // Ori cannot use it, say so above the collection: the list then holds only
  // the built-in assistant (and any agents still in the old location).
  function agentRootMessage(root) {
    if (!root) return '';
    if (!root.available && root.reason === 'missing') {
      return 'Your Workspace Directory was not found, so your agents are unavailable.';
    }
    var migration = root.migration && root.migration.status;
    if (root.reason === 'occupied_by_workspace' || migration === 'blocked_by_workspace') {
      return (
        'A workspace named "Agents" is using the folder where your agents belong, ' +
        'so they stay in their old location for now. Rename that workspace, then restart Ori.'
      );
    }
    return '';
  }

  function renderAgentRootBanner(root) {
    var banner = document.getElementById('rosterRootBanner');
    var msg = document.getElementById('rosterRootBannerMsg');
    if (!banner || !msg) return;
    var text = agentRootMessage(root);
    msg.textContent = text;
    banner.hidden = !text;
  }

  // Loading / load-error / ready are distinct real states (PRD FR8). `error`
  // keeps a retry action and leaves the rest of the page usable (PRD FR100).
  function setCollectionState(phase) {
    if (els.loading) els.loading.hidden = phase !== 'loading';
    if (els.error) els.error.hidden = phase !== 'error';
    if (els.list) els.list.hidden = phase !== 'ready';
    if (phase !== 'ready' && els.empty) els.empty.hidden = true;
    if (phase === 'loading') els.count.textContent = 'Loading agents…';
    if (phase === 'error') els.count.textContent = 'Agents could not be loaded.';
  }

  /* ---- collection view model ----------------------------------------------- */

  function rebuildViewModels() {
    state.viewByName = {};
    state.agents.forEach(function (a) {
      state.viewByName[a.name] = buildViewModel(a);
    });
  }

  // viewFor returns the normalized projection for a raw list record, building it
  // on demand so callers holding a record from before a refresh still resolve.
  function viewFor(agent) {
    if (!agent || !agent.name) return buildViewModel(agent || {});
    var vm = state.viewByName[agent.name];
    if (!vm) {
      vm = buildViewModel(agent);
      state.viewByName[agent.name] = vm;
    }
    return vm;
  }

  // buildViewModel turns ONE dashboard list record into everything the collection
  // renders. Every field below is derived from real list data; where a value is
  // absent the model carries an explicit "missing" label and a boolean saying so,
  // so no renderer can silently substitute a favorable default (PRD FR19/FR20).
  // The model an agent runs on, as the page names it: its own, or Ori's
  // default for one hired without a model. The server sets default_model only
  // then, and only while Ori has a default; model stays the agent's own.
  function runningModelLabel(a) {
    var fallback = String((a && a.default_model) || '').trim();
    if (fallback) return fallback + ' (Ori’s default)';
    return String((a && a.model) || '').trim();
  }

  function runningProviderLabel(a) {
    var own = String((a && a.provider) || '').trim();
    if (own && !(a && a.default_model)) return titleCase(own);
    var fallback = String((a && a.default_provider) || '').trim();
    return fallback ? titleCase(fallback) : '';
  }

  function buildViewModel(a) {
    var md = (a && a.metadata) || {};
    var evo = (a && a.evolution) || {};
    var builtIn = isPermanent(a);
    var model = runningModelLabel(a);
    var activity = lastActiveLabel(a);
    var workspaces = normalizeWorkspaceRefs(a);
    var caps = Array.isArray(a && a.capabilities) ? a.capabilities.slice() : [];
    var tags = Array.isArray(md.tags) ? md.tags.slice() : [];
    var description = String(md.description || '').trim();
    var role = (a && a.role) || '';
    var presentationRole = String((a && a.presentation_role) || '').trim();
    var level = evo.level || 0;
    var stage = evo.stage || 'spark';

    var workspaceOwned = isWorkspaceOwned(a);
    var unreadable = isUnreadable(a);
    var vm = {
      name: (a && a.name) || '',
      source: agentSourceKind(a),
      builtIn: builtIn,
      // An agent only a workspace holds is that workspace's own copy: it is
      // edited there, so here it is read-only and cannot be selected.
      workspaceOwned: workspaceOwned,
      // An agent whose definition file is not valid JSON. Ori never touches
      // that file; the card names it so the user can fix it.
      unreadable: unreadable,
      originMarker: unreadable
        ? 'Could not be read: ' + ((a && a.file) || 'its definition file')
        : window.AgentOrigin
          ? window.AgentOrigin.workspaceMarker(a)
          : '',
      // Built-in CLI definitions and the system assistant have no editable
      // definition here; the server rejects mutation and deletion alike.
      editable: !builtIn && !workspaceOwned && !unreadable,
      // The own manager of a workspace that can no longer come back, which
      // nothing else uses: labelled, with Remove (the server decides).
      deletedWorkspaceManager:
        !builtIn && !workspaceOwned && !unreadable && !!(a && a.deleted_workspace_manager),
      health: agentHealth(a),
      // healthText is what the card's status chip prints, so the chip, the
      // summary tiles, and the quick filters all state the same three buckets.
      // statusKind/statusText stay the RAW status ('active'/'idle'/'error'),
      // which the Inspector's vitals still report — the card no longer does.
      healthText: healthText(agentHealth(a)),
      statusKind: healthKind(a),
      statusText: titleCase(String((a && a.status) || 'idle')),
      role: role,
      roleLabel: presentationRole || roleLabel(role),
      roleEntry: window.RoleCatalog ? window.RoleCatalog.entry(role) : null,
      level: level,
      stage: stage,
      // The card shows the level alone; the stage word is carried by the
      // portrait ring's stage treatment, and by progressLabel everywhere else.
      levelLabel: 'Lv ' + level,
      progressLabel: 'Lv ' + level + ' · ' + titleCase(stage),
      // Progress toward the NEXT level, as a percentage, for the portrait ring
      // (FR-75). Built-ins have no evolution record, so they get no ring rather
      // than an empty one — and neither does anyone if the threshold is
      // unavailable, because a ring drawn against an unknown denominator would
      // be a number the UI invented.
      hasProgress: !builtIn && !!(a && a.evolution) && xpPerLevel() > 0,
      progressPct: levelProgressPct(evo),
      description: description,
      hasDescription: description !== '',
      workspaces: workspaces,
      workspaceAction: workspaceActionView(a),
      workspaceCount: (a && a.workspace_count) || 0,
      capabilities: caps,
      model: model,
      hasModel: model !== '',
      // A blank model is exactly what agentHealth() counts as "needs attention",
      // so name it rather than leaving the slot empty.
      modelLabel: model || 'Model needed',
      hasActivity: activity !== '',
      activityLabel: activity || 'No recent activity',
      tags: tags,
      favorite: !!md.favorite,
      // The canonical appearance object travels whole, exactly as the API
      // returned it, and is handed to the shared renderer unmodified. Nothing
      // here re-derives an active source from which field happens to be
      // populated (FR-80/FR-82).
      appearance: normalizeAppearance(a && a.appearance),
      // Read regardless of the active source, so the Inspector can show what
      // switching back would restore (FR-11).
      characterId: String(
        (a && a.appearance && a.appearance.character && a.appearance.character.catalog_id) || ''
      ).trim()
    };

    vm.workspaceLabel = workspaceSummaryLabel(vm.workspaceCount);
    vm.capabilityLabel = capabilitySummaryLabel(caps);
    // Case-insensitive search corpus over name, purpose, role, model, tags, and
    // workspace names (PRD FR25) — precomputed so filtering never re-derives it.
    vm.haystack = [
      vm.name,
      description,
      vm.roleLabel,
      role,
      model,
      tags.join(' '),
      workspaces
        .map(function (w) {
          return w.name;
        })
        .join(' ')
    ]
      .join(' ')
      .toLowerCase();
    return vm;
  }

  // The list response carries workspaces[] as {id,name,entry_point} refs, so the
  // Gallery gets membership names and links without one request per card.
  function normalizeWorkspaceRefs(a) {
    var refs = a && Array.isArray(a.workspaces) ? a.workspaces : [];
    return refs
      .map(function (w) {
        return {
          id: String((w && w.id) || ''),
          name: String((w && w.name) || '').trim(),
          slug: String((w && w.folder_slug) || '').trim(),
          entryPoint: !!(w && w.entry_point)
        };
      })
      .filter(function (w) {
        return w.name !== '';
      });
  }

  function workspaceSummaryLabel(count) {
    if (!count) return 'Library only';
    return count + ' workspace' + (count === 1 ? '' : 's');
  }

  // Concise capability summary for a card (PRD FR23); the complete list belongs
  // to the Inspector's Toolbox tab. An empty set is stated as empty rather than
  // as "unavailable" — the list endpoint always computes this field, so nothing
  // is unknown here (PRD FR20).
  function capabilitySummaryLabel(caps) {
    if (!caps || caps.length === 0) return 'No capabilities listed';
    var shown = caps.slice(0, 2).map(function (c) {
      return titleCase(String(c));
    });
    if (caps.length > 2) shown.push('+' + (caps.length - 2));
    return shown.join(' · ');
  }

  // Drop checked names that no longer exist in the roster (e.g. after a reload or
  // a bulk delete) so counts and the action bar never reference missing agents.
  function pruneChecked() {
    if (state.checked.size === 0) return;
    var stale = [];
    state.checked.forEach(function (name) {
      if (!state.byName[name]) stale.push(name);
    });
    stale.forEach(function (name) {
      state.checked.delete(name);
    });
  }

  function fetchDetail(name, force) {
    if (!force && state.detailCache[name]) return Promise.resolve(state.detailCache[name]);
    return fetch('/api/agents/' + encodeURIComponent(name) + '/detail')
      .then(function (r) {
        if (!r.ok) throw new Error('detail ' + r.status);
        return r.json();
      })
      .then(function (detail) {
        state.detailCache[name] = detail;
        return detail;
      });
  }

  /* ---- roster -------------------------------------------------------------- */

  function applyFilterSort() {
    var q = state.query.trim().toLowerCase();
    var list = state.agents.filter(function (a) {
      return matchesSearch(a, q) && matchesFilters(a);
    });

    list.sort(function (a, b) {
      switch (state.sort) {
        case 'name-desc':
          return b.name.localeCompare(a.name);
        case 'level-desc':
          return (
            ((b.evolution && b.evolution.level) || 0) - ((a.evolution && a.evolution.level) || 0) ||
            a.name.localeCompare(b.name)
          );
        case 'workspaces-desc':
          return (
            (b.workspace_count || 0) - (a.workspace_count || 0) || a.name.localeCompare(b.name)
          );
        case 'active-desc':
          return lastActive(b) - lastActive(a) || a.name.localeCompare(b.name);
        default:
          return a.name.localeCompare(b.name);
      }
    });

    state.filtered = list;
    renderRoster();
  }

  // Search matches name, purpose/description, role, model, tags, and workspace
  // names (PRD FR25) against the corpus the view model precomputed, so filtering
  // never re-derives strings and never needs a detail fetch (PRD FR95/FR99).
  function matchesSearch(a, q) {
    if (!q) return true;
    return viewFor(a).haystack.indexOf(q) !== -1;
  }

  // Filter categories combine with AND; multiple health values combine with OR
  // (PRD FR73).
  function matchesFilters(a) {
    var f = state.filters;
    if (f.health.size > 0 && !f.health.has(agentHealth(a))) return false;
    if (f.role === UNSPECIALIZED_FILTER_VALUE) {
      var isUnspec = window.RoleCatalog ? window.RoleCatalog.isUnspecialized(a.role) : !a.role;
      if (!isUnspec) return false;
    } else if (f.role && String(a.role || '').toLowerCase() !== f.role.toLowerCase()) {
      return false;
    }
    if (f.source && agentSourceKind(a) !== f.source) return false;
    if (f.assignment === 'library' && (a.workspace_count || 0) > 0) return false;
    if (f.assignment === 'assigned' && (a.workspace_count || 0) === 0) return false;
    if (f.favorite && !(a.metadata && a.metadata.favorite)) return false;
    // Workspace membership comes from the list response's own refs, so this
    // filter needs no extra request and can only offer real workspaces.
    if (f.workspace) {
      var inWorkspace = viewFor(a).workspaces.some(function (w) {
        return w.id === f.workspace;
      });
      if (!inWorkspace) return false;
    }
    if (f.tag) {
      var tags = a.metadata && Array.isArray(a.metadata.tags) ? a.metadata.tags : [];
      var has = tags.some(function (t) {
        return String(t).toLowerCase() === f.tag.toLowerCase();
      });
      if (!has) return false;
    }
    return true;
  }

  // Health bucket mirroring the status-summary tiles.
  function agentHealth(a) {
    var status = String((a && a.status) || 'idle').toLowerCase();
    if (status === 'disabled') return 'disabled';
    // No model of its own is fine while it runs on Ori's default.
    if (status === 'error' || !runningModelLabel(a)) return 'needs';
    return 'ready';
  }

  // The flat XP-per-level threshold, as reported by the list response.
  function xpPerLevel() {
    return Number(state.xpPerLevel || 0);
  }

  // How far into the current level an agent is, 0–100.
  //
  // The same flat-threshold arithmetic the Inspector's XP bar uses, so the ring
  // and the bar can never disagree about the same agent.
  function levelProgressPct(evo) {
    var per = xpPerLevel();
    if (!per) return 0;
    var xp = Number((evo && evo.experience) || 0);
    if (!isFinite(xp) || xp < 0) return 0;
    var intoLevel = xp % per;
    return Math.max(0, Math.min(100, Math.round((intoLevel / per) * 100)));
  }

  // The three words the card's status chip is allowed to say, keyed by the same
  // health bucket the summary tiles count (PRD FR-1).
  function healthText(health) {
    if (health === 'needs') return 'Needs attention';
    if (health === 'disabled') return 'Disabled';
    return 'Ready';
  }

  function agentSourceKind(a) {
    return String((a && a.source) || 'user').toLowerCase() === 'cli' ? 'cli' : 'user';
  }

  function isWorkspaceOwned(a) {
    return !!(window.AgentOrigin && window.AgentOrigin.isWorkspaceOwned(a));
  }

  function isUnreadable(a) {
    return String((a && a.state) || '') === 'unreadable';
  }

  // Selection drives bulk edits, so only agents editable here can be selected.
  function isSelectable(a) {
    return !isWorkspaceOwned(a) && !isUnreadable(a);
  }

  function filtersActive() {
    var f = state.filters;
    return (
      f.health.size > 0 ||
      !!f.role ||
      !!f.source ||
      !!f.assignment ||
      !!f.tag ||
      !!f.workspace ||
      f.favorite
    );
  }

  // The Filters button's badge counts only the filters that live inside the
  // panel. Health and Favorite are deliberately excluded: they show their own
  // pressed state on the summary tiles and the quick chips, so counting them
  // here would report a hidden filter that is in fact plainly visible. Sort is
  // excluded because it is a view preference, not a filter (FR-13/FR-17).
  function panelFilterCount() {
    var f = state.filters;
    return [f.role, f.source, f.assignment, f.tag, f.workspace].filter(function (v) {
      return !!v;
    }).length;
  }

  function reflectFilterBadge() {
    if (!els.filtersBadge) return;
    var n = panelFilterCount();
    // Absent at zero, not a zero (FR-13).
    els.filtersBadge.hidden = n === 0;
    els.filtersBadge.textContent = n === 0 ? '' : String(n);
    if (els.filtersButton) {
      els.filtersButton.classList.toggle('is-active', n > 0);
      els.filtersButton.setAttribute(
        'aria-label',
        n === 0 ? 'Filters' : 'Filters, ' + n + ' active'
      );
    }
  }

  function onFilterChange() {
    els.clearFilters.hidden = !filtersActive();
    // Quick-chip pressed state is derived, so it has to be recomputed on every
    // filter change however it was made — including from the selects (FR26).
    reflectQuickFilters();
    reflectFilterBadge();
    applyFilterSort();
    syncUrl(state.selected, false);
  }

  /* ---- filters panel ------------------------------------------------------- */

  // showModal() gives the focus trap and Escape handling for free — the same
  // primitive, and therefore the same behaviour, as this page's bulk dialogs
  // (FR-15). Everything below is only the part the platform does not do:
  // the truthful aria-expanded flag and returning focus to the invoking button.
  // Below this width the panel is a bottom sheet and takes its geometry entirely
  // from CSS. Kept in sync with the 640px breakpoint in agents-roster.css.
  var FILTERS_SHEET_MAX_WIDTH = 640;

  function openFilters() {
    if (!els.filtersPanel || els.filtersPanel.open) return;
    els.filtersPanel.showModal();
    els.filtersButton.setAttribute('aria-expanded', 'true');
    positionFilters();
  }

  // A modal <dialog> lives in the top layer, so it is positioned against the
  // viewport and cannot be anchored to the button by CSS alone. Measure the
  // button and pin the panel just under it, clamped so it can never hang off
  // either edge. At phone width the inline values are removed so the CSS bottom
  // sheet takes over untouched (FR-16).
  function positionFilters() {
    var panel = els.filtersPanel;
    if (!panel) return;
    if (window.innerWidth <= FILTERS_SHEET_MAX_WIDTH) {
      panel.style.top = '';
      panel.style.left = '';
      panel.style.right = '';
      return;
    }
    var anchor = els.filtersButton.getBoundingClientRect();
    var margin = 12;
    var width = panel.offsetWidth;
    // Right-aligned to the button, then clamped to the viewport.
    var left = Math.min(
      Math.max(margin, anchor.right - width),
      Math.max(margin, window.innerWidth - width - margin)
    );
    panel.style.left = Math.round(left) + 'px';
    panel.style.right = 'auto';
    var top = Math.min(
      anchor.bottom + 8,
      Math.max(margin, window.innerHeight - panel.offsetHeight - margin)
    );
    panel.style.top = Math.round(Math.max(margin, top)) + 'px';
  }

  function closeFilters() {
    if (!els.filtersPanel || !els.filtersPanel.open) return;
    els.filtersPanel.close();
    els.filtersButton.setAttribute('aria-expanded', 'false');
    // Explicit rather than relying on the dialog's own focus restoration, which
    // is not consistent across engines.
    els.filtersButton.focus();
  }

  function clearFilters() {
    state.filters = {
      health: new Set(),
      role: '',
      source: '',
      assignment: '',
      tag: '',
      workspace: '',
      favorite: false
    };
    reflectFiltersInControls();
    onFilterChange();
  }

  /* ---- quick collections --------------------------------------------------- */

  // The four quick collections are shortcuts over the canonical filter model,
  // never a parallel one (PRD FR26). "All" clears the filters they can set;
  // each other chip toggles exactly the filter it stands for, so setting the
  // same thing through a select lights the matching chip.
  function onQuickFilterClick(e) {
    var btn = e.target.closest('[data-quick]');
    if (!btn) return;
    var f = state.filters;
    switch (btn.dataset.quick) {
      case 'favorite':
        f.favorite = !f.favorite;
        break;
      // There is deliberately no 'attention' case: that chip was removed as a
      // duplicate of the Needs attention health tile, which owns the same
      // filter (FR-19). reflectQuickFilters still reads health, so setting it
      // from the tile correctly un-presses "All".
      case 'builtin':
        f.source = f.source === 'cli' ? '' : 'cli';
        break;
      default:
        // All: reset only what the quick chips express, leaving role, tag,
        // workspace, and assignment choices the user made deliberately.
        f.favorite = false;
        f.health.clear();
        f.source = '';
    }
    reflectFiltersInControls();
    onFilterChange();
  }

  // Pressed state is derived from the filter model rather than stored, so the
  // chips cannot disagree with the selects (PRD FR7/FR26).
  function reflectQuickFilters() {
    if (!els.quickFilters) return;
    var f = state.filters;
    var active = {
      favorite: f.favorite,
      attention: f.health.has('needs'),
      builtin: f.source === 'cli'
    };
    active.all = !active.favorite && !active.attention && !active.builtin;
    els.quickFilters.querySelectorAll('[data-quick]').forEach(function (btn) {
      var on = !!active[btn.dataset.quick];
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.classList.toggle('is-active', on);
    });
  }

  /* ---- view mode ----------------------------------------------------------- */

  var VIEWS = { gallery: 1, list: 1, map: 1 };

  function onViewToggleClick(e) {
    var btn = e.target.closest('[data-view]');
    if (!btn) return;
    setView(btn.dataset.view, true);
  }

  // Switching view re-renders the same filtered collection into the same host;
  // focused agent, checked set, tab, search, filters, and sort are untouched
  // because none of them live in the view (PRD FR12/FR14/FR15).
  function setView(view, sync) {
    var next = VIEWS[view] ? view : 'gallery';
    if (state.view === next && sync) return;
    state.view = next;
    reflectViewToggle();
    renderRoster();
    if (sync) syncUrl(state.selected, false);
  }

  function reflectViewToggle() {
    var isMap = state.view === 'map';
    if (els.list) {
      els.list.classList.toggle('is-list', state.view === 'list');
      // The Map is a sibling host rather than a third presentation of the card
      // grid: tiles are positioned in world space, which a grid cannot express.
      els.list.hidden = isMap;
    }
    if (els.map) els.map.hidden = !isMap;
    // Grouping is a Gallery/List concern. On the Map the user's own arrangement
    // IS the grouping, and a control that rearranged tiles would fight the
    // positions they saved (PRD 9.3).
    var groupHost = els.group && els.group.closest('.view-group');
    if (groupHost) groupHost.hidden = isMap;
    // Bulk selection has no expression on the canvas — a tile is a place, not a
    // row — so the count line's actions are hidden there too.
    if (els.selectAll) els.selectAll.hidden = isMap;

    if (!els.viewToggle) return;
    els.viewToggle.querySelectorAll('[data-view]').forEach(function (btn) {
      var on = btn.dataset.view === state.view;
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.classList.toggle('is-active', on);
    });
  }

  /* ---- map view ------------------------------------------------------------ */

  // The Map is mounted lazily and only once: it loads a layout of its own, and
  // remounting on every render would refetch it and throw the camera away.
  var mapMounted = false;

  function renderMap() {
    if (!els.map || !window.OriAgentMap) return;
    var tiles = state.filtered.map(mapTileModel);
    if (!mapMounted) {
      mapMounted = true;
      window.OriAgentMap.mount(els.map, tiles, {
        selected: state.selected,
        // One selection model, three views: a tile drives the same Inspector a
        // card does (FR-73).
        onSelect: function (name) {
          selectAgent(name, { openInspector: true });
        }
      });
      return;
    }
    window.OriAgentMap.update(tiles, state.selected);
  }

  // The Map draws from the same view model the cards do, so the two surfaces
  // cannot disagree about what an agent is.
  function mapTileModel(agent) {
    var vm = viewFor(agent);
    return {
      name: vm.name,
      roleLabel: vm.roleLabel,
      level: vm.builtIn ? null : vm.level,
      builtIn: vm.builtIn,
      favorite: vm.favorite,
      statusKind: vm.statusKind,
      healthText: vm.healthText,
      accent: roleAccent(vm),
      workspaces: vm.workspaces.map(function (w) {
        return { name: w.name, entry_point: w.entryPoint };
      }),
      spokenLabel: cardSpokenLabel(vm)
    };
  }

  function onStatTileClick(e) {
    var tile = e.target.closest('.roster-stat');
    if (!tile) return;
    var health = tile.dataset.health;
    if (!health || health === 'total') {
      state.filters.health.clear();
    } else if (state.filters.health.has(health)) {
      state.filters.health.delete(health);
    } else {
      state.filters.health.add(health);
    }
    onFilterChange();
  }

  // Role filter sentinel for "no role / general" (PRD FR20: "6 roles +
  // Unspecialized"). Distinct from "" (which means "All roles").
  var UNSPECIALIZED_FILTER_VALUE = 'unspecialized';

  // Populate the Role and Tag filter dropdowns. Role is a fixed list — the 6
  // catalog roles (in catalog order) plus Unspecialized — regardless of which
  // roles are actually present in the current roster, so the option never
  // shifts under the user (PRD FR20). Tags stay dynamically derived.
  function populateFilterOptions() {
    var tags = {};
    state.agents.forEach(function (a) {
      var t = a.metadata && Array.isArray(a.metadata.tags) ? a.metadata.tags : [];
      t.forEach(function (tag) {
        var k = String(tag).toLowerCase();
        if (k) tags[k] = tag;
      });
    });

    if (els.filterRole) {
      var roleOrder = (window.RoleCatalog && window.RoleCatalog.orderedRoles) || [];
      var html = '<option value="">All roles</option>';
      roleOrder.forEach(function (slug) {
        html += '<option value="' + esc(slug) + '">' + esc(roleLabel(slug)) + '</option>';
      });
      html +=
        '<option value="' +
        UNSPECIALIZED_FILTER_VALUE +
        '">' +
        esc(roleLabel('general')) +
        '</option>';
      els.filterRole.innerHTML = html;
      if (state.filters.role) els.filterRole.value = state.filters.role;
    }

    fillSelect(els.filterTag, 'All tags', tags, state.filters.tag, null);
    if (state.filters.tag && !tags[state.filters.tag.toLowerCase()]) {
      state.filters.tag = '';
      els.filterTag.value = '';
    }

    populateWorkspaceFilter();
  }

  // The workspace picker offers exactly the workspaces the roster actually
  // references. When no agent is attached to anything there is nothing honest
  // to offer, so the control is hidden rather than shown empty (PRD FR27).
  function populateWorkspaceFilter() {
    if (!els.filterWorkspace) return;
    var byId = {};
    state.agents.forEach(function (a) {
      viewFor(a).workspaces.forEach(function (w) {
        if (w.id) byId[w.id] = w.name;
      });
    });
    var ids = Object.keys(byId).sort(function (a, b) {
      return byId[a].localeCompare(byId[b]);
    });

    var html = '<option value="">All workspaces</option>';
    ids.forEach(function (id) {
      html += '<option value="' + esc(id) + '">' + esc(byId[id]) + '</option>';
    });
    els.filterWorkspace.innerHTML = html;

    // A stale workspace from a URL or an earlier load is dropped on its own,
    // without disturbing the rest of the filter state (PRD FR33).
    if (state.filters.workspace && !byId[state.filters.workspace]) state.filters.workspace = '';
    els.filterWorkspace.value = state.filters.workspace;

    var host = els.filterWorkspace.closest('.collection-select');
    if (host) host.hidden = ids.length === 0;
  }

  // #rosterCount is the collection's live region. Writing it only when the text
  // actually changes keeps re-renders from re-announcing the same count, which
  // is the difference between "specific" and "chatty" (PRD FR30/FR89).
  function setResultCount(text) {
    if (!els.count || els.count.textContent === text) return;
    els.count.textContent = text;
  }

  function fillSelect(sel, allLabel, valueMap, current, labeler) {
    if (!sel) return;
    var keys = Object.keys(valueMap).sort(function (a, b) {
      return valueMap[a].localeCompare(valueMap[b]);
    });
    var html = '<option value="">' + esc(allLabel) + '</option>';
    keys.forEach(function (k) {
      var v = valueMap[k];
      var label = labeler ? labeler(v) : v;
      html += '<option value="' + esc(v) + '">' + esc(label) + '</option>';
    });
    sel.innerHTML = html;
    if (current) sel.value = current;
  }

  function renderRoster() {
    els.list.innerHTML = '';
    state.rendered = [];
    var total = state.agents.length;
    var shown = state.filtered.length;

    renderStatusTiles();
    renderFacesPrompt();
    reflectViewToggle();
    reflectGroupControl();

    if (shown === 0) {
      renderEmptyState(total);
      els.list.hidden = true;
      setResultCount(total === 0 ? 'No agents yet.' : '0 of ' + total + ' agents');
      updateBulkBar();
      return;
    }
    els.empty.hidden = true;
    // Not an unconditional `false`: on the Map the card grid stays hidden, and
    // reflectViewToggle above has already decided which host is showing.
    els.list.hidden = state.view === 'map';
    setResultCount(
      shown === total
        ? total + ' agent' + (total === 1 ? '' : 's')
        : shown + ' of ' + total + ' agents'
    );

    if (state.view === 'map') {
      // The Map positions tiles in world space, so it renders itself rather
      // than filling the card grid. `rendered` stays empty: there are no cards
      // to arrow through or shift-select on the canvas.
      renderMap();
      updateBulkBar();
      return;
    }

    var frag = document.createDocumentFragment();
    if (state.group === 'none') {
      frag.appendChild(buildGrid(state.filtered, 'Agents'));
    } else {
      groupSections().forEach(function (section) {
        frag.appendChild(buildSection(section));
      });
    }
    els.list.appendChild(frag);
    highlightSelected();
    updateBulkBar();
    maybeShowCoachmark();
  }

  /* ---- grouping ------------------------------------------------------------ */

  var GROUPS = { none: 1, workspace: 1, role: 1, status: 1 };

  // Partition the already-filtered, already-sorted list into sections. Grouping
  // is presentation over the existing pipeline, never a second filter: every
  // agent the filters kept appears in exactly one section, except under
  // Workspace where it appears in one per membership (PRD FR-27/FR-29).
  //
  // Section order follows the group, not the agents: alphabetical by label, with
  // the catch-all last so "Library" and "No role" read as the remainder rather
  // than as just another group.
  function groupSections() {
    var byKey = Object.create(null);
    var order = [];

    function bucket(key, label, accent, trailing) {
      if (!byKey[key]) {
        byKey[key] = {
          key: key,
          label: label,
          accent: accent || '',
          trailing: !!trailing,
          agents: []
        };
        order.push(byKey[key]);
      }
      return byKey[key];
    }

    state.filtered.forEach(function (agent) {
      var vm = viewFor(agent);
      if (state.group === 'workspace') {
        if (vm.workspaces.length === 0) {
          // An agent in no workspace is not missing data — it is in the
          // library. It gets a real, trailing section rather than being
          // dropped (PRD FR-28).
          bucket('ws:', 'Library', '', true).agents.push(agent);
          return;
        }
        // One entry per membership. This is the deliberate difference from the
        // Map, which draws every agent exactly once: duplication is right for a
        // list and wrong for a canvas.
        vm.workspaces.forEach(function (w) {
          bucket('ws:' + w.id, w.name, workspaceAccent(w.id)).agents.push(agent);
        });
        return;
      }
      if (state.group === 'role') {
        var hasRole = !!vm.roleEntry;
        bucket(
          'role:' + (vm.role || ''),
          vm.roleLabel,
          hasRole ? roleAccent(vm) : '',
          !hasRole
        ).agents.push(agent);
        return;
      }
      // status
      bucket('health:' + vm.health, vm.healthText, healthAccent(vm.health)).agents.push(agent);
    });

    order.sort(function (a, b) {
      if (a.trailing !== b.trailing) return a.trailing ? 1 : -1;
      return a.label.localeCompare(b.label);
    });
    return order;
  }

  function workspaceAccent(id) {
    return window.WorkspacePalette ? window.WorkspacePalette.keyFor(id) : '';
  }

  // The health colours the status chip and the summary tiles already use, so a
  // Status section is the same colour as the chips inside it.
  function healthAccent(health) {
    if (health === 'needs') return '#b45309';
    if (health === 'disabled') return '#6b7280';
    return '#15803d';
  }

  function buildGrid(agents, label) {
    var ul = document.createElement('ul');
    ul.className = 'agent-grid';
    ul.setAttribute('role', 'list');
    ul.setAttribute('aria-label', label);
    agents.forEach(function (agent) {
      // The index is assigned here, in DOM order, so it addresses this card and
      // no other even when the same agent is drawn in several sections.
      var idx = state.rendered.length;
      state.rendered.push(agent);
      ul.appendChild(buildCard(agent, idx));
    });
    return ul;
  }

  function buildSection(section) {
    var collapsed = state.collapsed.has(section.key);
    var el = document.createElement('section');
    el.className = 'roster-section' + (collapsed ? ' is-collapsed' : '');
    el.dataset.section = section.key;
    if (section.accent) el.style.setProperty('--section-accent', section.accent);

    var bodyId = 'roster-section-' + sectionDomId(section.key);
    var head = document.createElement('h3');
    head.className = 'roster-section__heading';
    head.innerHTML =
      '<button type="button" class="roster-section__head" aria-expanded="' +
      (collapsed ? 'false' : 'true') +
      '" aria-controls="' +
      bodyId +
      '" data-section-toggle="' +
      esc(section.key) +
      '">' +
      '<span class="roster-section__chevron" aria-hidden="true"></span>' +
      '<span class="roster-section__name">' +
      esc(section.label) +
      '</span>' +
      '<span class="roster-section__count">' +
      section.agents.length +
      '</span>' +
      '</button>';
    el.appendChild(head);

    // A collapsed section renders its header and nothing else. Hiding the cards
    // instead would leave them in `rendered`, and then Select visible and
    // shift-range would silently reach agents nobody can see.
    var body = collapsed ? document.createElement('ul') : buildGrid(section.agents, section.label);
    body.id = bodyId;
    if (collapsed) {
      body.className = 'agent-grid';
      body.hidden = true;
      body.setAttribute('role', 'list');
      body.setAttribute('aria-label', section.label);
    }
    el.appendChild(body);
    return el;
  }

  // Section keys carry workspace ids and role slugs, so they are reduced to
  // something safe for an id attribute rather than interpolated raw.
  function sectionDomId(key) {
    return String(key).replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  function onGroupChange() {
    var next = GROUPS[els.group.value] ? els.group.value : 'none';
    if (next === state.group) return;
    state.group = next;
    renderRoster();
    syncUrl(state.selected, false);
  }

  function reflectGroupControl() {
    if (els.group && els.group.value !== state.group) els.group.value = state.group;
    if (els.list) els.list.classList.toggle('is-grouped', state.group !== 'none');
  }

  function onSectionToggle(e) {
    var btn = e.target.closest('[data-section-toggle]');
    if (!btn) return;
    var key = btn.dataset.sectionToggle;
    if (state.collapsed.has(key)) state.collapsed.delete(key);
    else state.collapsed.add(key);
    saveCollapsed();
    renderRoster();
    // The section list is rebuilt, so focus has to be put back on the button
    // that now stands where the pressed one was.
    var again = els.list.querySelector('[data-section-toggle="' + cssEscape(key) + '"]');
    if (again) again.focus();
  }

  /* ---- first-visit coachmark ----------------------------------------------- */

  var COACHMARK_KEY = 'ori.roster.selectionCoachmarkSeen';

  // Two steps, each pointing at a real control through the shared registry.
  // Together they say what the removed header sentence said — open a card to
  // inspect it; check a card to manage several at once — except that the words
  // arrive beside the thing they describe, once (FR-78).
  var COACHMARK_STEPS = [
    { key: 'select_agent', copy: 'Open a card to inspect the agent here.' },
    { key: 'select_agent_check', copy: 'Check a card to manage several agents at once.' }
  ];

  var coachmarkStep = -1;

  function coachmarkSeen() {
    try {
      return window.localStorage.getItem(COACHMARK_KEY) === '1';
    } catch (err) {
      // A browser blocking site data cannot remember the hint. Treating that as
      // "already seen" is the kinder failure: a hint that returns on every load
      // is worse than one that never appears.
      return true;
    }
  }

  function markCoachmarkSeen() {
    try {
      window.localStorage.setItem(COACHMARK_KEY, '1');
    } catch (err) {
      /* nothing to remember it with; the hint is dismissed for this visit */
    }
  }

  // Shown only once the roster has actually rendered cards: there is nothing to
  // point at on an empty collection, and a hint about selecting agents is noise
  // for someone who has none.
  function maybeShowCoachmark() {
    if (!els.coachmark || coachmarkSeen()) return;
    if (state.view === 'map') return;
    if (!state.filtered.length) return;
    if (coachmarkStep >= 0) return;
    // The page has one pointer, and Mission 01's walkthrough owns it until the
    // assistant is hired: a hint about selecting agents would pull it off the
    // New Agent panel mid-hire. The hint is not marked seen, so it waits for a
    // later visit.
    if (!assistant.known && assistant.pending) {
      assistant.pending.then(maybeShowCoachmark);
      return;
    }
    if (assistantCreateMode() === 'assistant') return;
    showCoachmarkStep(0);
  }

  function showCoachmarkStep(index) {
    var step = COACHMARK_STEPS[index];
    if (!step) {
      dismissCoachmark();
      return;
    }
    coachmarkStep = index;
    els.coachmarkCopy.textContent = step.copy;
    els.coachmark.hidden = false;
    // The second step points at a checkbox, and checkboxes are otherwise hidden
    // until a card is hovered. A hint cannot point at something invisible.
    if (els.list)
      els.list.classList.toggle('is-teaching-select', step.key === 'select_agent_check');
    els.coachmarkNext.hidden = index >= COACHMARK_STEPS.length - 1;
    // awaitTarget, because cards mount after the list request settles and this
    // can run in the same tick as the render. The guide's own machinery handles
    // the bounded wait and re-anchors the mark when the roster re-renders
    // beneath it — which grouping, collapsing and a view switch all do
    // (FR-79).
    if (window.OriGuide && typeof window.OriGuide.markControl === 'function') {
      window.OriGuide.markControl(step.key, { awaitTarget: true });
    }
  }

  function dismissCoachmark() {
    coachmarkStep = COACHMARK_STEPS.length;
    if (els.coachmark) els.coachmark.hidden = true;
    if (els.list) els.list.classList.remove('is-teaching-select');
    if (window.OriGuide && typeof window.OriGuide.clearControlMark === 'function') {
      window.OriGuide.clearControlMark();
    }
    markCoachmarkSeen();
  }

  var COLLAPSED_KEY = 'ori.roster.collapsedSections';

  // Per viewer, and never load-bearing: a browser blocking site data renders
  // every section expanded rather than failing to render (PRD FR-26).
  function loadCollapsed() {
    try {
      var raw = window.localStorage.getItem(COLLAPSED_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) state.collapsed = new Set(parsed);
    } catch (err) {
      state.collapsed = new Set();
    }
  }

  function saveCollapsed() {
    try {
      window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...state.collapsed]));
    } catch (err) {
      /* a viewer blocking site data simply does not get the memory */
    }
  }

  // At-a-glance status summary over ALL agents (not the filtered view). Mirrors
  // the health model the retired classic dashboard used: an agent needs attention
  // when it errored or has no model; disabled is counted on its own; everything
  // else is ready.
  function renderStatusTiles() {
    if (!els.stats) return;
    var focused = document.activeElement;
    var focusedHealth =
      els.stats.contains(focused) && focused.dataset ? focused.dataset.health : null;
    var total = state.agents.length;
    if (total === 0) {
      if (focusedHealth) els.search.focus({ preventScroll: true });
      els.stats.hidden = true;
      els.stats.innerHTML = '';
      return;
    }
    var needs = 0,
      disabled = 0;
    state.agents.forEach(function (a) {
      var status = String((a && a.status) || 'idle').toLowerCase();
      if (status === 'disabled') {
        disabled++;
        return;
      }
      if (status === 'error' || !runningModelLabel(a)) {
        needs++;
      }
    });
    var ready = total - needs - disabled;
    // Only what needs the reader is stated. "13 agents, 13 ready, 0, 0" was four
    // tiles of nothing to act on, and the count already sits above the cards. A
    // bucket earns a pill when it holds a problem, or when it is the active
    // filter — a filter restored from the URL has to stay visible so it can be
    // switched off from where it was switched on.
    var pills = '';
    if (needs > 0 || state.filters.health.has('needs')) {
      pills += statTile('needs', needs === 1 ? 'needs attention' : 'need attention', needs);
    }
    if (disabled > 0 || state.filters.health.has('disabled')) {
      pills += statTile('disabled', 'disabled', disabled);
    }
    if (state.filters.health.has('ready')) pills += statTile('ready', 'ready', ready);
    els.stats.hidden = pills === '';
    els.stats.innerHTML = pills;
    if (focusedHealth) {
      var restored = els.stats.querySelector('[data-health="' + focusedHealth + '"]');
      (restored || els.search).focus({ preventScroll: true });
    }
  }

  // Each pill is a toggle filter button (PRD FR72) over its health bucket.
  // Selection is reflected with aria-pressed + an is-selected class (not color
  // alone).
  function statTile(kind, label, value) {
    var zero = value === 0 ? ' roster-stat--zero' : '';
    var health = kind === 'total' ? 'total' : kind;
    var selected = kind !== 'total' && state.filters.health.has(kind);
    var sel = selected ? ' is-selected' : '';
    return (
      '<button type="button" class="modern-btn modern-btn-secondary ui-filter roster-stat roster-stat--' +
      kind +
      zero +
      sel +
      '"' +
      ' data-health="' +
      health +
      '" aria-pressed="' +
      (selected ? 'true' : 'false') +
      '">' +
      '<span class="roster-stat__value">' +
      value +
      '</span>' +
      '<span class="roster-stat__label">' +
      esc(label) +
      '</span>' +
      '</button>'
    );
  }

  // One card renderer for both views. Everything it prints comes from the
  // normalized view model, so a Gallery card and a List row state exactly the
  // same facts about the same agent (PRD FR14/FR16/FR17).
  function buildCard(agent, idx) {
    var vm = viewFor(agent);
    var isChecked = state.checked.has(vm.name);

    var li = document.createElement('li');
    li.className =
      'roster-card' +
      (vm.builtIn ? ' is-permanent' : '') +
      (vm.workspaceOwned ? ' is-workspace-owned' : '') +
      (vm.unreadable ? ' is-unreadable' : '') +
      (vm.health === 'needs' ? ' is-attention' : '') +
      (vm.health === 'disabled' ? ' is-disabled' : '');
    li.dataset.name = vm.name;
    li.dataset.index = idx;
    // Scope the role accent to the whole card so the top rule, hover border,
    // focused ring, workspace pips, and capability strip all read as one role
    // without any of them becoming the card's dominant colour (PRD FR71).
    // Agents with no catalog role keep the neutral default rather than
    // borrowing another role's colour.
    var accent = roleAccent(vm);
    if (accent) li.style.setProperty('--role-accent', accent);

    // A labeled checkbox and a separate open/focus button are siblings — never
    // nested — so the checkbox is not a child of an interactive element and the
    // two actions stay independent (PRD FR38/FR39/FR40).
    // Four slots, in reading order: who, role, where, ready?. The flag cluster
    // is absolutely positioned inside the button so it overlays the top-right
    // corner without adding a row to a ~120px card; the button's aria-label
    // already states everything it shows, so it announces nothing twice.
    li.innerHTML =
      '<label class="roster-card__checkwrap"' +
      (vm.editable || vm.builtIn ? '' : ' hidden') +
      '>' +
      '<span class="visually-hidden">Select ' +
      esc(vm.name) +
      '</span>' +
      '<input type="checkbox" class="roster-card__check" data-check="' +
      esc(vm.name) +
      '"' +
      (isChecked ? ' checked' : '') +
      '>' +
      '</label>' +
      '<button type="button" class="roster-card__open" data-open="' +
      esc(vm.name) +
      '" aria-label="' +
      esc(cardSpokenLabel(vm)) +
      '">' +
      cardFlagsHTML(vm) +
      cardVisualHTML(vm) +
      cardWorkspacesHTML(vm) +
      '</button>' +
      deletedWorkspaceManagerHTML(vm);

    if (vm.deletedWorkspaceManager) li.classList.add('has-orphan-line');
    if (isChecked) li.classList.add('is-checked');
    return li;
  }

  // A manager whose workspace can no longer come back stays in Your Agents
  // until the owner removes it. A quiet line on its own card, beside the open
  // control rather than inside it, so Remove is its own button.
  function deletedWorkspaceManagerHTML(vm) {
    if (!vm.deletedWorkspaceManager) return '';
    return (
      '<p class="roster-card__orphan">' +
      '<span class="roster-card__orphan-text">Manager of a deleted workspace</span>' +
      '<button type="button" class="roster-card__remove" data-remove-agent="' +
      esc(vm.name) +
      '" aria-label="Remove ' +
      esc(vm.name) +
      '">Remove</button>' +
      '</p>'
    );
  }

  // Concise spoken summary for the open control (PRD FR84). The card's own text
  // carries the same facts visually; this keeps them in one short sentence
  // instead of making a screen reader walk every decorative span.
  // The card shows four facts; this sentence carries those four plus the ones
  // the card stopped showing — purpose is the Inspector's, but model and last
  // activity were card facts until this epic and must not silently vanish for a
  // screen-reader user (PRD FR-10).
  //
  // The status word here is the health chip's word, not the raw status, so what
  // is heard is what is displayed.
  function cardSpokenLabel(vm) {
    var parts = [vm.name];
    if (vm.builtIn) parts.push('built-in');
    if (vm.originMarker) parts.push(vm.originMarker);
    if (vm.favorite) parts.push('favorite');
    parts.push(vm.roleLabel);
    if (!vm.builtIn) parts.push(vm.progressLabel);
    parts.push(vm.healthText);
    parts.push(vm.hasModel ? vm.model : 'model needed');
    parts.push(vm.hasActivity ? vm.activityLabel : 'no recent activity');
    parts.push(vm.workspaceCount === 0 ? 'library only' : vm.workspaceLabel);
    return parts.join(', ');
  }

  // Ready? — the status chip and the favorite star, as one corner cluster in the
  // card's top right, where a map tile flies its status flag (PRD FR-3/FR-7).
  //
  // Absolutely positioned rather than laid out in the grid: on a ~120px card a
  // fourth row for a chip is the difference between meeting the height target
  // and missing it.
  function cardFlagsHTML(vm) {
    var star = vm.favorite
      ? '<span class="agent-card__fav" title="Favorite" aria-hidden="true">★</span>'
      : '';
    return (
      '<span class="agent-card__flags">' +
      star +
      '<span class="agent-card__status is-' +
      vm.statusKind +
      '">' +
      '<span class="agent-card__dot" aria-hidden="true"></span>' +
      esc(vm.healthText) +
      '</span>' +
      '</span>'
    );
  }

  // Who + Role. The portrait and the name identify the agent; the line under it
  // states the role and the level.
  //
  // The role also gets a second, hidden home (.agent-card__rolecell) so List
  // view can lift it into a column of its own without a second renderer. Only
  // one of the two is ever displayed — see the List rules in agents-roster.css.
  function cardVisualHTML(vm) {
    var badge = vm.builtIn
      ? '<span class="agent-card__badge" title="Built-in agent — always available and cannot be edited or deleted">Built-in</span>'
      : '';
    // Progression is a user-agent concept; built-ins have no evolution record to
    // report, so the slot is omitted rather than filled with a zero (PRD FR20).
    var classBits = [esc(vm.roleLabel)];
    if (!vm.builtIn) classBits.push(esc(vm.levelLabel));
    var roleLine = '<span class="agent-card__class">' + classBits.join(' · ') + badge + '</span>';
    var originLine = vm.originMarker
      ? '<span class="agent-card__origin">' + esc(vm.originMarker) + '</span>'
      : '';

    return (
      portraitHTML(vm) +
      '<span class="agent-card__ident">' +
      '<span class="agent-card__name" title="' +
      esc(vm.name) +
      '">' +
      esc(vm.name) +
      '</span>' +
      roleLine +
      originLine +
      '</span>' +
      '<span class="agent-card__rolecell">' +
      roleLine +
      '</span>'
    );
  }

  // The portrait, with a progress ring around it when there is progress to
  // show (FR-74/FR-75).
  //
  // The role EMBLEM is already drawn inside the portrait by the shared avatar
  // renderer, from the catalog's reviewed emblem and accent — so this adds only
  // the ring, and the two halves of FR-74 stay in one place each.
  //
  // Where there is no progression record — every built-in — the wrapper is
  // omitted entirely rather than rendered at 0%: an empty ring looks like a
  // real measurement of nothing, which is exactly the kind of invented fact
  // Group 1 removed from this card.
  function portraitHTML(vm) {
    var avatar = avatarMarkup(vm, 'agent-card__portrait', '', AVATAR_SIZE.card);
    if (!vm.hasProgress) return avatar;
    // The stage rides on the wrapper so the five stages can be told apart by
    // the ring's treatment, not by colour alone (FR-77/FR-88); the textual
    // "Lv N" beside it stays the exact value (FR-76).
    return (
      '<span class="agent-card__ring" data-stage="' +
      esc(vm.stage) +
      '" style="--ring-pct:' +
      vm.progressPct +
      '" role="img" aria-label="' +
      esc(vm.progressPct + '% toward the next level, stage ' + titleCase(vm.stage)) +
      '">' +
      avatar +
      '</span>'
    );
  }

  // The catalog's reviewed accent colour for this agent's role, validated as a
  // hex literal before it can reach CSS. An agent with no catalog role gets no
  // accent rather than an invented one (PRD FR71, PRD 7.2).
  function roleAccent(vm) {
    var entry = vm.roleEntry;
    if (!entry || !entry.accent_color) return '';
    return window.AgentAvatar.normalizeHex(entry.accent_color);
  }

  // Where are they used? At most two workspace labels plus a +N overflow; the
  // complete membership list belongs to the Workspaces tab (PRD FR22).
  //
  // The "Workspace orbit" section label is gone: bare pills already read as
  // places, and a 9px all-caps label above two pills was a third of the slot's
  // height spent saying what the pills say (PRD FR-4).
  function cardWorkspacesHTML(vm) {
    var pills;
    if (vm.workspaceCount === 0) {
      // A muted, dashed pill — not a sentence, and never italic. "Library only"
      // is a real state, not a missing value (PRD FR-6).
      pills =
        '<span class="agent-card__pill is-empty">' +
        '<span class="agent-card__pill-label">Library only</span></span>';
    } else if (vm.workspaces.length === 0) {
      // The count is real but the reference list was not included; say the count
      // rather than implying we know which workspaces they are.
      pills =
        '<span class="agent-card__pill is-empty"><span class="agent-card__pill-label">' +
        esc(vm.workspaceLabel) +
        '</span></span>';
    } else {
      pills = vm.workspaces
        .slice(0, 2)
        .map(function (w) {
          // The truncated label is a nested span, not text directly inside the
          // flex pill: text-overflow:ellipsis does not reliably apply to a
          // flex container's own anonymous text content, only to a normal
          // inline/block box, so the label needs its own overflow context
          // (PRD FR21 — clamped, not silently cut off with no indicator).
          return (
            '<span class="agent-card__pill" title="' +
            esc(w.name) +
            '"><span class="agent-card__pill-label">' +
            esc(w.name) +
            '</span></span>'
          );
        })
        .join('');
      if (vm.workspaces.length > 2) {
        // The overflow names what it hides (up to ten), so an agent shared by
        // many songs can be read off its card; the Workspaces tab lists them all.
        var hidden = vm.workspaces.slice(2);
        var named = hidden
          .slice(0, 10)
          .map(function (w) {
            return w.name;
          })
          .join(', ');
        var rest = hidden.length > 10 ? ' and ' + (hidden.length - 10) + ' more' : '';
        pills +=
          '<span class="agent-card__pill is-more" title="Also in ' +
          esc(named + rest) +
          '">+' +
          hidden.length +
          '</span>';
      }
    }
    return '<span class="agent-card__pills">' + pills + '</span>';
  }

  // Distinct empty states (PRD FR81): no agents at all vs. an active
  // search/filter that hid everything.
  function renderEmptyState(total) {
    els.empty.hidden = false;
    var hasSearch = state.query.trim() !== '';
    var hasFilters = filtersActive();
    els.emptyClearFilters.hidden = !hasFilters;
    els.clearSearch.hidden = !hasSearch;
    els.emptyCreate.hidden = total !== 0;
    if (total === 0) {
      els.emptyMsg.textContent = 'No agents yet. Create your first agent to get started.';
    } else if (hasSearch || hasFilters) {
      els.emptyMsg.textContent = 'No agents match the current search and filters.';
    } else {
      els.emptyMsg.textContent = 'No agents to show.';
    }
  }

  function highlightSelected() {
    var cards = els.list.querySelectorAll('.roster-card');
    cards.forEach(function (card) {
      var open = card.querySelector('.roster-card__open');
      var isSel = card.dataset.name === state.selected;
      card.classList.toggle('is-focused', isSel);
      if (open) open.setAttribute('aria-current', isSel ? 'true' : 'false');
    });
    // One selection model across three views: selecting from anywhere — a card,
    // a tile, a URL, the context menu — marks the same agent on the Map too.
    if (mapMounted && window.OriAgentMap) window.OriAgentMap.select(state.selected);
  }

  /* ---- selection ----------------------------------------------------------- */

  function restoreSelection() {
    var fromUrl = new URLSearchParams(window.location.search).get('agent');
    var explicit = !!(fromUrl && state.byName[fromUrl]);
    var fromStore = safeStorageGet();
    var pick =
      (explicit && fromUrl) ||
      (fromStore && state.byName[fromStore] && fromStore) ||
      (state.filtered[0] && state.filtered[0].name) ||
      null;
    if (!pick) return;
    // A shareable `?agent=` link is a deliberate request to view that agent, so
    // it opens the (mobile) sheet. The localStorage fallback and "just pick the
    // first agent" default are this page's own bookkeeping, not a click anyone
    // made, so on a narrow screen they must NOT force the sheet over a
    // collection nobody asked to leave (PRD FR52).
    selectAgent(pick, { push: false, openInspector: explicit && pick === fromUrl });
  }

  function selectAgent(name, opts) {
    opts = opts || {};
    if (!state.byName[name]) return;
    // Switching cards used to be gated by an unsaved-changes confirm. With the
    // Inspector reading rather than editing there is nothing to lose, so the
    // switch is unconditional — and the guard's early return goes with it, or
    // this function would stop selecting anything.
    state.selected = name;
    state.focusIndex = state.filtered.findIndex(function (a) {
      return a.name === name;
    });
    safeStorageSet(name);
    syncUrl(name, opts.push !== false);
    highlightSelected();
    renderStage(name);
    // Opening the Inspector is a deliberate step, not a side effect of every
    // reason the collection might reselect an agent — a background reselect
    // after a bulk mutation must not yank a closed mobile sheet open. Callers
    // opt in explicitly; when the Inspector was already open, rendering the
    // new agent into it above is already enough (PRD FR49/FR52).
    if (opts.openInspector) openInspector(opts.opener || null);
  }

  /* ---- inspector shell ----------------------------------------------------- */

  // Sheet mode is a property of the viewport, not of state: the same open
  // Inspector is a side column when there is room for one and a modal sheet
  // when there is not (PRD FR50/FR52).
  function isSheetMode() {
    return window.innerWidth <= INSPECTOR_SHEET_MAX_WIDTH;
  }

  function openInspector(opener) {
    state.inspectorOpen = true;
    if (opener) state.inspectorOpener = opener;
    reflectInspectorPresentation();
    if (isSheetMode() && els.inspectorClose) els.inspectorClose.focus();
  }

  // Closing hands the reclaimed width back to the collection. It deliberately
  // does not clear the focused agent, its history entry, or the checked set —
  // reopening restores the same context (PRD FR51).
  function closeInspector(opts) {
    opts = opts || {};
    state.inspectorOpen = false;
    reflectInspectorPresentation();
    if (opts.restoreFocus) {
      // Prefer the control that opened it; fall back to the focused agent's
      // card, then to the collection itself, so focus is never lost to <body>.
      var target =
        (state.inspectorOpener && document.contains(state.inspectorOpener)
          ? state.inspectorOpener
          : null) ||
        els.list.querySelector('.roster-card.is-focused .roster-card__open') ||
        els.list.querySelector('.roster-card__open') ||
        els.search;
      if (target) target.focus();
    }
    state.inspectorOpener = null;
    return true;
  }

  function inspectorHasTopDialog() {
    return !!document.querySelector('dialog[open], .modal.show');
  }

  function onInspectorKeydown(e) {
    if (!isSheetMode() || !state.inspectorOpen || inspectorHasTopDialog()) return;
    if (e.key === 'Tab') {
      var controls = inspectorControls();
      var first = controls[0];
      var last = controls[controls.length - 1];
      var outside = !els.inspector.contains(document.activeElement);
      if (
        controls.length &&
        (outside ||
          (e.shiftKey ? document.activeElement === first : document.activeElement === last))
      ) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    } else if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      closeInspector({ restoreFocus: true });
    }
  }

  function onInspectorFocus(e) {
    if (!isSheetMode() || !state.inspectorOpen || inspectorHasTopDialog()) return;
    if (!els.inspector.contains(e.target)) {
      var first = inspectorControls()[0];
      if (first) first.focus();
    }
  }

  function inspectorControls() {
    if (!els.inspector) return [];
    return Array.from(
      els.inspector.querySelectorAll(
        'a[href], button, input, select, textarea, summary, [tabindex]'
      )
    ).filter(function (node) {
      return !node.disabled && node.tabIndex >= 0 && node.getClientRects().length > 0;
    });
  }

  // Keep the desktop aside, but make its modal-sheet contract real on phones:
  // inert only siblings outside its ancestor path, and restore prior state.
  function syncInspectorInert(active) {
    if (!active) {
      inspectorInertRoots.forEach(function (record) {
        record.node.inert = record.previous;
      });
      inspectorInertRoots = [];
      return;
    }
    if (inspectorInertRoots.length || !els.inspector) return;
    var branch = els.inspector;
    while (branch && branch !== document.body) {
      var parent = branch.parentElement;
      if (!parent) break;
      Array.from(parent.children).forEach(function (node) {
        if (node === branch || node === els.inspectorBackdrop) return;
        inspectorInertRoots.push({ node: node, previous: node.inert });
        node.inert = true;
      });
      branch = parent;
    }
  }

  function scheduleInspectorViewport() {
    if (inspectorViewportFrame !== null) return;
    inspectorViewportFrame = window.requestAnimationFrame(function () {
      inspectorViewportFrame = null;
      updateInspectorViewport();
    });
  }

  function updateInspectorViewport() {
    if (!els.shell || !els.inspector) return;
    var tokens = getComputedStyle(document.documentElement);
    var gap = parseFloat(tokens.getPropertyValue('--space-4')) || 16;
    var nav = parseFloat(tokens.getPropertyValue('--navbar-offset')) || 76;
    var clearance = parseFloat(tokens.getPropertyValue('--ori-launcher-clearance-y')) || 88;
    var launcher = document.getElementById('personalAssistantLauncher');
    if (launcher && launcher.getClientRects().length) {
      clearance = Math.max(
        clearance,
        Math.ceil(window.innerHeight - launcher.getBoundingClientRect().top)
      );
    }
    var layout = els.shell.parentElement;
    if (layout.style.getPropertyValue('--collection-launcher-clearance') !== clearance + 'px') {
      layout.style.setProperty('--collection-launcher-clearance', clearance + 'px');
    }
    if (isSheetMode() || !state.inspectorOpen) return;
    var top = Math.max(els.inspector.getBoundingClientRect().top, nav + gap);
    var available = Math.max(0, Math.floor(window.innerHeight - top - clearance - gap - 2));
    var value = available + 'px';
    if (els.inspector.style.getPropertyValue('--inspector-available-height') !== value) {
      els.inspector.style.setProperty('--inspector-available-height', value);
    }
  }

  function reflectInspectorPresentation() {
    var sheet = isSheetMode();
    var open = state.inspectorOpen;
    if (els.shell) {
      els.shell.classList.toggle('is-inspector-closed', !open);
      els.shell.classList.toggle('is-inspector-sheet', sheet);
    }
    if (els.inspector) {
      els.inspector.classList.toggle('is-open', open);
      // As a modal sheet the Inspector owns the screen and the collection
      // behind it must not be reachable; as a column it is just another region.
      if (sheet && open) {
        els.inspector.setAttribute('role', 'dialog');
        els.inspector.setAttribute('aria-modal', 'true');
      } else {
        els.inspector.removeAttribute('role');
        els.inspector.removeAttribute('aria-modal');
      }
      els.inspector.hidden = !open;
    }
    if (els.inspectorBackdrop) els.inspectorBackdrop.hidden = !(sheet && open);
    document.body.classList.toggle('inspector-sheet-open', sheet && open);
    syncInspectorInert(sheet && open);
    // Resizing an open desktop aside into a modal must also move focus inside.
    if (sheet && open) onInspectorFocus({ target: document.activeElement });
    scheduleInspectorViewport();
  }

  /* ---- stage --------------------------------------------------------------- */

  function renderStage(name) {
    var listItem = state.byName[name];
    els.placeholder.hidden = true;
    els.stage.hidden = false;

    setActiveTab('overview');
    els.promptBody.dataset.loadedFor = '';
    els.promptBody.innerHTML = '<p class="stage-hint">Loading system prompt…</p>';
    els.stageDelete.hidden = true;

    els.avatar.outerHTML = avatarMarkup(listItem, 'stage__avatar', 'stageAvatar', AVATAR_SIZE.hero);
    els.avatar = document.getElementById('stageAvatar');
    els.name.textContent = listItem.name;
    els.klass.textContent = listItem.presentation_role
      ? listItem.presentation_role
      : listItem.role
        ? roleLabel(listItem.role)
        : titleCase(listItem.type || 'agent');
    // Purpose and favorite repeat here so they stay visible on every tab, not
    // only while Overview happens to be open (PRD FR54). Sourced from the same
    // view model the card already renders, so the two can never disagree.
    renderCharacterLabel(listItem);
    var heroVm = viewFor(listItem);
    els.favorite.hidden = !heroVm.favorite;
    renderHeroPurpose(heroVm);
    renderNextStep(name, listItem);
    reflectFavoriteAction(heroVm);
    // Deep-link to the full agent detail page (/agents/{name}). The server routes
    // this to the rich editor for catalog agents and to the dedicated read-only
    // pages for the built-in Claude Code / Codex CLI agents.
    //
    // The open tab travels with it, so a reader who decides to edit lands where
    // they were reading rather than at the top of the page (FR-47).
    els.stageFullPage.href = detailHref(name, currentTab());

    renderProgression(name, listItem);

    els.workspacesBody.innerHTML = '<p class="stage-hint">Loading…</p>';
    els.overviewFacts.innerHTML = '<p class="stage-hint">Loading…</p>';
    els.overviewDesc.textContent = '';
    fetchDetail(name)
      .then(function (detail) {
        if (state.selected !== name || state.byName[name] !== listItem) return;
        renderVitals(listItem, detail);
        renderOverview(name, detail);
        renderWorkspaces(name, listItem, detail);
        // Deletable only for editable (non-CLI) agents; the server still guards
        // system-assistant and workspace-attached deletes.
        els.stageDelete.hidden = !isEditable(detail);
      })
      .catch(function (err) {
        if (state.selected !== name || state.byName[name] !== listItem) return;
        renderVitals(listItem, null);
        els.overviewFacts.innerHTML = '<p class="stage-hint">Could not load agent details.</p>';
        renderWorkspaces(name, listItem, null);
        console.error('[roster] detail failed', err);
      });
  }

  // The hero's purpose line. An agent's own description when it has one;
  // otherwise what its ROLE does, from the role catalog, which says more about a
  // Commander than "No description yet." ever did. The two are kept apart — a
  // different style, and "Role:" for a screen reader — so a catalog sentence is
  // never mistaken for something the user wrote about this agent.
  function renderHeroPurpose(vm) {
    var tagline = String((vm.roleEntry && vm.roleEntry.tagline) || '').trim();
    els.purpose.classList.toggle('is-missing', !vm.hasDescription && !tagline);
    els.purpose.classList.toggle('is-role', !vm.hasDescription && !!tagline);
    if (vm.hasDescription) {
      els.purpose.textContent = vm.description;
      els.purpose.removeAttribute('title');
      return;
    }
    if (!tagline) {
      els.purpose.textContent = 'No description yet.';
      els.purpose.removeAttribute('title');
      return;
    }
    els.purpose.innerHTML = '<span class="visually-hidden">Role: </span>' + esc(tagline);
    els.purpose.title = 'What this role does. A description of your own replaces it.';
  }

  // Membership is a list-response fact, not inferred from usage, XP, status,
  // or a per-card request. Missing references are not an unassigned agent.
  // No agent is singled out by its name: one a person called "Ask Ori" is an
  // ordinary agent like any other.
  function workspaceActionView(agent) {
    if (isPermanent(agent)) return { kind: 'hidden' };
    if (isUnreadable(agent))
      return {
        kind: 'unavailable',
        copy: 'This agent definition could not be read. Workspace actions are unavailable.'
      };
    var refs = Array.isArray(agent && agent.workspaces) ? agent.workspaces : null;
    var count = agent && agent.workspace_count;
    var countKnown = Number.isInteger(count) && count >= 0;
    if ((!refs && !countKnown) || (count != null && !countKnown))
      return {
        kind: 'unavailable',
        copy: 'Workspace membership is unavailable. Open the full page to inspect this agent.'
      };
    var seen = new Set();
    var members = (refs || []).filter(function (ws) {
      if (!ws || typeof ws !== 'object') return false;
      var key = String(ws.id || ws.folder_slug || '').trim();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    var total = countKnown ? count : members.length;
    if (total === 0 && members.length === 0 && (!refs || refs.length === 0)) {
      return isWorkspaceOwned(agent)
        ? {
            kind: 'unavailable',
            copy: 'This workspace-owned agent cannot be assigned from the roster. Its owning workspace is unavailable here.'
          }
        : {
            kind: 'assign',
            copy: 'This agent is not in a workspace yet. Add it through the full-page assignment editor.'
          };
    }
    var linkable = members.filter(function (ws) {
      return String(ws.folder_slug || '').trim() !== '';
    });
    var partial = total !== members.length || linkable.length !== members.length;
    if (!linkable.length)
      return {
        kind: 'unavailable',
        copy: 'Workspace destinations are unavailable. Open the full page to inspect membership; this does not mean the agent is unassigned.'
      };
    return {
      kind: linkable.length === 1 && !partial ? 'one' : 'choose',
      members: linkable,
      copy: partial
        ? 'Some workspace destinations are unavailable. Choose a known workspace to inspect its tickets.'
        : 'Open a workspace to see this agent’s current tickets and runs, or give it work.'
    };
  }

  function renderNextStep(name, listItem) {
    if (!els.nextStep) return;
    var view = viewFor(listItem).workspaceAction;
    var previousChoice = els.nextStep.querySelector('details');
    var keepOpen = els.nextStep.dataset.agent === name && previousChoice && previousChoice.open;
    els.nextStep.dataset.agent = name;
    els.nextStep.hidden = view.kind === 'hidden';
    if (view.kind === 'hidden') {
      els.nextStep.innerHTML = '';
      return;
    }
    var action = '';
    if (view.kind === 'assign') {
      action =
        '<a class="stage__nextstep-link" href="' +
        esc(detailHref(name, 'workspaces')) +
        '">Add to a workspace ↗</a>';
    } else if (view.members) {
      var links = view.members.map(function (ws) {
        // Existing workspace selection contract; UUIDs never stand in for slugs.
        var href =
          '/workspaces/' +
          encodeURIComponent(String(ws.folder_slug).trim()) +
          '?agent=' +
          encodeURIComponent(String(name).trim().toLowerCase());
        return (
          '<a class="stage__nextstep-link" href="' +
          esc(href) +
          '">Open ' +
          esc(ws.name || 'workspace') +
          ' ↗</a>'
        );
      });
      action =
        view.kind === 'one'
          ? links[0]
          : '<details class="stage__workspace-choice"' +
            (keepOpen ? ' open' : '') +
            '><summary>Choose a workspace</summary><ul>' +
            links
              .map(function (link) {
                return '<li>' + link + '</li>';
              })
              .join('') +
            '</ul></details>';
    }
    els.nextStep.innerHTML =
      '<h3 id="stageNextStepTitle">Workspace work</h3><p class="stage__nextstep-copy">' +
      esc(view.copy) +
      '</p>' +
      action;
  }

  // Stage-panel progression block (PRD FR18): role emblem + name, level,
  // stage, an XP bar toward the next level, and slot usage. Built-in/CLI
  // agents don't have a catalog role or evolution, so the block is hidden
  // for them. Renders synchronously from the already-loaded list item, then
  // fills in the XP bar and slot usage once their (fast, independent)
  // fetches resolve.
  function renderProgression(name, listItem) {
    if (!els.progression) return;
    if (isPermanent(listItem)) {
      var limits = state.providerLimits.find(function (provider) {
        return provider.display_name === name;
      });
      els.progression.innerHTML = window.ProviderLimitsUI
        ? window.ProviderLimitsUI.renderSection(limits, {
            refresh: true,
            pending: state.limitsPending
          })
        : '';
      return;
    }

    var role = listItem.role || '';
    var entry = window.RoleCatalog ? window.RoleCatalog.entry(role) : null;
    var lbl = roleLabel(role);
    var evo = listItem.evolution || {};
    var stage = evo.stage || 'spark';
    var level = evo.level || 0;

    var emblemHtml = entry
      ? '<span class="stage__progression-emblem" style="--role-accent: ' +
        esc(entry.accent_color) +
        ';"><i class="bi bi-' +
        esc(entry.emblem) +
        '"></i></span>'
      : '';
    var roleStyle = entry ? ' style="--role-accent: ' + esc(entry.accent_color) + ';"' : '';

    els.progression.innerHTML =
      '<span class="stage__progression-role"' +
      roleStyle +
      '>' +
      emblemHtml +
      esc(lbl) +
      '</span>' +
      '<span class="stage__progression-level">Lv ' +
      level +
      ' · ' +
      esc(titleCase(stage)) +
      '</span>' +
      '<span class="stage__progression-xp" id="stageProgressionXp"></span>' +
      '<span class="modern-badge stage__progression-slots" id="stageProgressionSlots">…</span>';

    fetch('/api/agents/' + encodeURIComponent(name) + '/evolution')
      .then(function (r) {
        if (!r.ok) throw new Error('evolution ' + r.status);
        return r.json();
      })
      .then(function (data) {
        if (state.selected !== name) return;
        var e = (data && data.evolution) || {};
        var xpPerLevel = data && data.xp_per_level;
        if (e.stage) window.StageUpToast && window.StageUpToast.check(name, e.stage);
        var xpHost = document.getElementById('stageProgressionXp');
        if (!xpHost || !xpPerLevel) return;
        var xp = Number(e.experience || 0);
        var intoLevel = xp % xpPerLevel;
        var pct = Math.max(0, Math.min(100, Math.round((intoLevel / xpPerLevel) * 100)));
        xpHost.innerHTML =
          '<span class="stage__progression-xpbar"><span class="stage__progression-xpfill" style="width: ' +
          pct +
          '%;"></span></span>' +
          '<span class="stage__progression-xplabel">' +
          intoLevel +
          ' / ' +
          xpPerLevel +
          ' XP</span>';
      })
      .catch(function (err) {
        console.error('[roster] evolution fetch failed', err);
      });

    fetch('/api/skills?agent=' + encodeURIComponent(name))
      .then(function (r) {
        if (!r.ok) throw new Error('skills ' + r.status);
        return r.json();
      })
      .then(function (data) {
        if (state.selected !== name) return;
        var slotsHost = document.getElementById('stageProgressionSlots');
        if (!slotsHost) return;
        var loadout = data && data.loadout;
        if (!loadout) {
          slotsHost.textContent = '';
          return;
        }
        slotsHost.textContent = loadout.expert_mode
          ? loadout.slots_used + ' active · expert'
          : loadout.slots_used + '/' + loadout.slot_cap + ' slots';
      })
      .catch(function (err) {
        console.error('[roster] loadout fetch failed', err);
      });
  }

  function renderVitals(listItem, detail) {
    var vitals = [];
    var health = viewFor(listItem).health;
    vitals.push(
      vital('Configuration', health === 'ready' ? 'Model configured' : healthText(health))
    );
    // AgentStatusActive means operational, not executing. No current-task
    // snapshot is supplied here; message totals and XP cannot fill that gap.
    vitals.push(vital('Current activity', 'Not reported here'));
    if (runningModelLabel(detail)) vitals.push(vital('Model', runningModelLabel(detail)));
    if (runningProviderLabel(detail)) vitals.push(vital('Provider', runningProviderLabel(detail)));
    var msgs = listItem.statistics && listItem.statistics.message_count;
    if (msgs) vitals.push(vital('Messages', String(msgs)));
    var cost = listItem.statistics && listItem.statistics.total_cost;
    if (cost) vitals.push(vital('Cost', '$' + Number(cost).toFixed(2)));
    // The model it runs on: Ori's default for an agent with none of its own.
    var runsOn = detail ? String(detail.default_model || detail.model || '').trim() : '';
    var meta = runsOn ? modelMeta(runsOn) : null;
    if (meta && meta.is_legacy) {
      vitals.push(
        '<span class="vital vital--warn" title="This model is past its deprecation date"><span>Model</span><b>⚠ Legacy</b></span>'
      );
    }
    els.vitals.innerHTML = vitals.join('');
  }

  // Look up a model in the loaded provider catalog; returns its ProviderModel-ish
  // entry (pricing, is_legacy, etc.) or null when the catalog isn't loaded / the
  // model isn't listed.
  function modelMeta(model) {
    var providers = state.providers || [];
    for (var i = 0; i < providers.length; i++) {
      var models = providers[i] && providers[i].models;
      if (!Array.isArray(models)) continue;
      for (var j = 0; j < models.length; j++) {
        if (models[j] && models[j].value === model) return models[j];
      }
    }
    return null;
  }

  /* ---- overview (read-only) ------------------------------------------------ */
  //
  // The Inspector reads; the standalone detail page at /agents/<name> writes.
  // Before this epic both surfaces saved the same fields, each with its own
  // dirty tracking, save bar, stale-write handling and tag editor — 935 lines of
  // detail page duplicated inside a side panel, and no way for a user to know
  // which one held the truth (FR-44).
  //
  // What the panel gained by giving up editing is room: the purpose, model,
  // capabilities and last activity that Group 1 took off the card all land here,
  // where there is space to state them plainly.

  function isEditable(detail) {
    // CLI / built-in agents come back without a version token and reject PATCH.
    // Kept because it still decides what the DETAIL PAGE can offer and whether
    // a delete action is shown, not what this panel renders. An agent only a
    // workspace holds is edited in that workspace, so it is not editable here.
    return !!(detail && detail.version) && !isWorkspaceOwned(detail);
  }

  function renderOverview(name, detail) {
    els.overviewDesc.textContent = '';

    els.overviewFacts.innerHTML =
      purposeHTML(detail) +
      '<dl class="stage-facts">' +
      readonlyFacts(detail) +
      '</dl>' +
      capabilitiesHTML(detail) +
      tagsHTML(detail) +
      readonlyMetaHTML(detail);

    els.overviewDesc.innerHTML = isEditable(detail)
      ? '<p class="stage-hint">Editing happens on the full page. ' +
        '<a class="stage-hint__link" href="' +
        esc(detailHref(name, currentTab())) +
        '">Open ' +
        esc(name) +
        ' ↗</a></p>'
      : '<p class="stage-hint">This is a built-in agent and has no editable definition.</p>';
  }

  // The purpose the card stopped showing (FR-2). Stated in full here rather than
  // clamped, because the panel has room the card did not — and omitted entirely
  // when absent, so the Inspector never prints the italic placeholder this epic
  // removed from the card.
  function purposeHTML(detail) {
    var md = (detail && detail.metadata) || {};
    var description = String(md.description || '').trim();
    if (!description) return '';
    return '<p class="stage-readonly-purpose">' + esc(description) + '</p>';
  }

  // Capabilities in full. The card carried a two-item summary; the complete list
  // has always belonged here, and now the summary does too (FR-42).
  function capabilitiesHTML(detail) {
    var caps = Array.isArray(detail && detail.capabilities) ? detail.capabilities : [];
    if (caps.length === 0) return '';
    return chipBlock(
      'Capabilities',
      caps.map(function (c) {
        return titleCase(String(c));
      })
    );
  }

  function tagsHTML(detail) {
    var md = (detail && detail.metadata) || {};
    var tags = Array.isArray(md.tags) ? md.tags.filter(Boolean) : [];
    if (tags.length === 0) return '';
    return chipBlock('Tags', tags.map(String));
  }

  function chipBlock(label, values) {
    return (
      '<div class="stage-readonly-block">' +
      '<h3 class="stage-readonly-label">' +
      esc(label) +
      '</h3>' +
      '<ul class="stage-chips">' +
      values
        .map(function (v) {
          return '<li class="stage-chip">' + esc(v) + '</li>';
        })
        .join('') +
      '</ul></div>'
    );
  }

  // Favorite is the one agent field the Inspector still writes, and it is not a
  // field editor: it is the same one-click roster action the card's star and the
  // context menu offer, through the same endpoint (FR-43).
  function reflectFavoriteAction(vm) {
    var btn = els.stageFavoriteToggle;
    if (!btn) return;
    btn.textContent = vm.favorite ? '★ Unfavorite' : '☆ Favorite';
    btn.setAttribute('aria-pressed', vm.favorite ? 'true' : 'false');
    btn.title = vm.favorite ? 'Remove from favorites' : 'Add to favorites';
  }

  function onStageFavoriteClick() {
    var name = state.selected;
    if (!name || !state.byName[name]) return;
    var vm = viewFor(state.byName[name]);
    announce(vm.favorite ? 'Unfavoriting…' : 'Favoriting…');
    submitBulkMetadata(
      { operation: 'set_favorite', agent_names: [name], favorite: !vm.favorite },
      null,
      null
    );
  }

  // The detail page is the editor of record, and the Inspector tab the reader
  // was on travels with them so someone reading the prompt who decides to edit
  // lands on the prompt rather than the top of the page (FR-47).
  function detailHref(name, tab) {
    var href = '/agents/' + encodeURIComponent(name);
    if (tab && tab !== 'overview') href += '?tab=' + encodeURIComponent(tab);
    return href;
  }

  // The full page's read-only "Where settings come from", optionally for one
  // workspace. The Inspector itself never loads that view's data.
  function ownershipHref(name, workspaceId) {
    var params = new URLSearchParams();
    if (workspaceId) {
      params.set('ctx', 'workspace');
      params.set('studio_id', workspaceId);
    }
    params.set('tab', 'ownership');
    return '/agents/' + encodeURIComponent(name) + '?' + params.toString();
  }

  // Every configured fact, for every agent — the same list a built-in used to
  // get, now that no agent gets a form here. Model in particular is a card fact
  // that moved to this panel (FR-2/FR-42).
  //
  // A row whose value is absent is omitted rather than printed as an em dash:
  // "Reasoning effort: —" states nothing that "no reasoning effort row" does not.
  function readonlyFacts(detail) {
    var d = detail || {};
    var facts = [
      ['Role', d.role ? roleLabel(d.role) : ''],
      ['Model', runningModelLabel(d)],
      ['Provider', runningProviderLabel(d)],
      ['Temperature', d.temperature != null ? String(d.temperature) : ''],
      ['Reasoning effort', d.reasoning_effort ? titleCase(d.reasoning_effort) : ''],
      ['Max output tokens', d.max_output_tokens ? String(d.max_output_tokens) : ''],
      ['Web search', d.allow_web_search == null ? '' : d.allow_web_search ? 'Allowed' : 'Off']
    ];
    return facts
      .filter(function (f) {
        return f[1] !== '';
      })
      .map(function (f) {
        return '<dt>' + esc(f[0]) + '</dt><dd>' + esc(f[1]) + '</dd>';
      })
      .join('');
  }

  // Created / updated / last-active timestamps. "Last active" is one of the two
  // facts Group 1 took off the card, and this is where it lands (FR-2/FR-42).
  function readonlyMetaHTML(detail) {
    var s = detail.statistics || {};
    var rows = [
      ['Created', fmtDate(s.created_at)],
      ['Updated', fmtDate(s.updated_at)],
      ['Last active', fmtDate(s.last_active)]
    ].filter(function (r) {
      return r[1];
    });
    if (rows.length === 0) return '';
    return (
      '<dl class="stage-meta">' +
      rows
        .map(function (r) {
          return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>';
        })
        .join('') +
      '</dl>'
    );
  }

  var dateFmt =
    typeof Intl !== 'undefined' && Intl.DateTimeFormat
      ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
      : null;
  function fmtDate(v) {
    if (!v) return '';
    var t = Date.parse(v);
    if (isNaN(t) || t <= 0) return '';
    return dateFmt ? dateFmt.format(new Date(t)) : new Date(t).toLocaleString();
  }

  /* ---- prompt (lazy, read-only) -------------------------------------------- */

  // One rendering for every agent now: the prompt as text. The editable path
  // that used to sit beside this — a textarea, its own dirty flag and its own
  // save bar — was the second of the two editors this epic collapses (FR-44).
  function renderPrompt(name) {
    if (els.promptBody.dataset.loadedFor === name) return;
    els.promptBody.dataset.loadedFor = name;
    els.promptBody.innerHTML = '<p class="stage-hint">Loading system prompt…</p>';
    fetchDetail(name)
      .then(function (detail) {
        if (state.selected !== name) return;
        var prompt = String((detail && detail.system_prompt) || '');
        if (!prompt.trim()) {
          els.promptBody.innerHTML =
            '<p class="stage-hint">This agent has no custom system prompt.</p>';
          return;
        }
        // textContent, not innerHTML: a system prompt is arbitrary user text and
        // must never be parsed as markup on its way to the screen.
        els.promptBody.innerHTML = '<pre class="stage-prompt__text"></pre>';
        els.promptBody.querySelector('pre').textContent = prompt;
      })
      .catch(function () {
        els.promptBody.innerHTML = '<p class="stage-hint">Could not load the system prompt.</p>';
      });
  }

  /* ---- workspaces (read-only) ---------------------------------------------- */

  // Membership, read-only, with each workspace linked to its own surface
  // (FR-40). The assignment editor that used to load the full workspace list
  // and reconcile it on save now lives only on the detail page.
  function renderWorkspaces(name, listItem, detail) {
    var members = Array.isArray(listItem.workspaces) ? listItem.workspaces : [];
    var action = viewFor(listItem).workspaceAction;
    var rows =
      members.length === 0
        ? '<p class="stage-hint">' +
          esc(
            action.kind === 'unavailable'
              ? action.copy
              : listItem.workspace_count === 0
                ? 'Not attached to any workspace.'
                : 'Workspace membership is unavailable here.'
          ) +
          '</p>'
        : members
            .map(function (ws) {
              return readonlyWsRow(ws, listItem.role, isCLIAgent(listItem) ? '' : name);
            })
            .join('');

    var footer = isEditable(detail)
      ? '<p class="stage-hint"><a class="stage-hint__link" href="' +
        esc(detailHref(name, 'workspaces')) +
        '">Change which workspaces ' +
        esc(name) +
        ' belongs to ↗</a></p>'
      : '<p class="stage-hint">' +
        (isWorkspaceOwned(listItem)
          ? 'Manage this workspace-owned agent in its workspace.'
          : isPermanent(listItem)
            ? 'Built-in agents cannot be attached to a workspace.'
            : detail
              ? 'This definition cannot be edited here.'
              : 'Editing eligibility is unavailable until agent details load.') +
        '</p>';

    els.workspacesBody.innerHTML = rows + footer;
  }

  function readonlyWsRow(ws, role, agentName) {
    var nm = esc(ws.name || 'Workspace');
    var settings =
      agentName && ws.id
        ? ' <a class="ws-settings-link" href="' +
          esc(ownershipHref(agentName, ws.id)) +
          '" aria-label="Settings ' +
          esc(agentName) +
          ' uses in ' +
          nm +
          '">Settings here</a>'
        : '';
    // folder_slug is what the workspace's own page is addressed by; without one
    // there is nothing honest to link to, so the name stays plain text rather
    // than becoming a link that 404s.
    var link = ws.folder_slug
      ? '<a href="/workspaces/' + encodeURIComponent(ws.folder_slug) + '">' + nm + '</a>'
      : nm;
    var pill = ws.entry_point
      ? '<span class="ws-entry-pill">' + esc(commanderSlotLabel(role)) + '</span>'
      : '';
    return '<div class="ws-row"><span>' + link + '</span>' + pill + settings + '</div>';
  }

  /* ---- create agent -------------------------------------------------------- */

  // New Agent opens the shared Create Agent modal (modals.tmpl, driven by
  // modules/agents.js) — the same one Home and the workspace pages open. While
  // there is no assistant to keep (Mission 01) it opens in the personal-
  // assistant preset. A press that lands before the one relationship read
  // answers waits for it briefly, so it still opens the right form; a read that
  // fails or never answers opens the ordinary one.
  function rememberCreateInvoker(opener) {
    var modal = createModalElement();
    if (!modal || modal.classList.contains('show') || collectionDialogOpeners.has(modal)) return;
    rememberCollectionDialog(modal, opener);
  }

  function openCreate(event) {
    rememberCreateInvoker(event && event.currentTarget);
    if (assistant.known || !assistant.pending) {
      renderCreate(assistantCreateMode());
      return;
    }
    var opened = false;
    var open = function () {
      if (opened) return;
      opened = true;
      renderCreate(assistantCreateMode());
    };
    assistant.pending.then(open);
    setTimeout(open, 1500);
  }

  // renderCreate opens the form a create mode calls for. 'assistant' is Mission
  // 01's preset (or its reconnect / resume / blocked view). Anything else is the
  // ordinary form — including an 'assistant' request the relationship no longer
  // has a preset for.
  function renderCreate(mode) {
    var view = assistantPresetView();
    if (mode !== 'assistant' || !hireApi() || view.mode === 'standard') {
      openCreateModal();
      return;
    }
    openHireModal(view);
  }

  // The ordinary create form. The Inspector keeps whatever it was showing, and
  // the created agent is focused in the collection once the modal closes
  // (FR65). Coming from the preset ("Create a different kind of agent
  // instead"), the open modal swaps its content in place.
  // options.prefill, when given, seeds the Hire card (a brief from the
  // assistant's chip, say); the ordinary form ignores it.
  function openCreateModal(options) {
    options = options || {};
    rememberCreateInvoker();
    leaveHireMode();
    // As a sheet the Inspector covers the whole page, above the modal's layer.
    if (isSheetMode() && state.inspectorOpen) closeInspector();
    // Announced as a standard create so Ori's walkthrough stops pointing at a
    // preset that is no longer on screen.
    window.dispatchEvent(
      new CustomEvent('ori:agent-create-opened', { detail: { mode: 'standard' } })
    );
    if (typeof window.showAddAgentModal !== 'function') {
      console.error('[roster] the Create Agent modal is not available on this page');
      return;
    }
    window.showAddAgentModal({
      onCreated: function (created) {
        reloadThenSelect(created && created.name);
      },
      // Hire (agents-hire-with-a-brief) leads once an assistant is hired; the
      // relationship read above decides, so the tab is up before the modal.
      hire: {
        assistant: assistant.known ? assistant.state : undefined,
        prefill: options.prefill || undefined,
        takenNames: function () {
          return state.agents.map(function (a) {
            return a.name;
          });
        }
      }
    });
  }

  // A hire from the Hire card lands in the collection like a create: the
  // roster reloads with the hired agent selected, and says what happens next.
  window.addEventListener('ori:agent-hired', function (event) {
    var detail = (event && event.detail) || {};
    reloadThenSelect(detail.agent_name);
    if (detail.message) announce(detail.message);
  });

  // The staged appearance for the hire preset. Nothing is persisted before the
  // hire succeeds.
  var createAppearanceEditor = null;

  // The hire preset's model block (default-model-picker.js). Nothing is saved
  // until the hire request carries its selection.
  var assistantModelPicker = null;

  // options.role fixes the role (the preset has no Role select; its assistant
  // is always an orchestrator), and options.allowedModes narrows the sources
  // offered.
  function mountCreateAppearanceEditor(options) {
    var opts = options || {};
    var host = document.getElementById('cr-appearance-host');
    if (!host || !window.AgentAppearanceEditor) return;
    if (createAppearanceEditor && createAppearanceEditor.destroy) createAppearanceEditor.destroy();
    var config = {
      host: host,
      idPrefix: 'cr-appearance',
      mode: 'create',
      agent: { name: val('cr-name'), source: 'user', role: opts.role || '' },
      takenCharacterIds: takenCharacterIds,
      // A new agent starts with a face suited to its role instead of a
      // monogram. It is a suggestion in the form, shown and changeable before
      // anything is created — not a change to what the API does by default.
      suggestCharacter: true
    };
    if (opts.allowedModes) config.allowedModes = opts.allowedModes;
    createAppearanceEditor = window.AgentAppearanceEditor.create(config);

    // The generated portrait is seeded from the agent's name, so the preview
    // has to follow the name field. Only the preview is re-rendered, never the
    // whole editor: rebuilding it on each keystroke would take focus out of the
    // field the user is typing in.
    var nameInput = document.getElementById('cr-name');
    if (nameInput) {
      nameInput.addEventListener('input', function () {
        if (createAppearanceEditor) createAppearanceEditor.setAgentName(nameInput.value);
      });
    }
  }

  // Characters already in use, so the picker can offer an unused one first.
  // Reuse stays allowed; this only changes what is recommended, and this
  // project does not change that policy (FR-48).
  function takenCharacterIds() {
    return state.agents
      .map(function (a) {
        var character = a && a.appearance && a.appearance.character;
        return (character && character.catalog_id) || '';
      })
      .filter(Boolean);
  }

  /* ---- personal assistant preset (Mission 01) ------------------------------ */

  // The preset is a mode of the shared Create Agent modal, as a workspace
  // role's Create is (workspace-command.js): the ordinary form's sections step
  // aside (agents-roster.css), the modal's body holds the hire's fields, and
  // its footer holds Hire in place of Create Agent. Leaving the mode hands the
  // modal back exactly as it was.
  var HIRE_MODE = 'assistant-hire';
  // The modal's own title, put back when the mode ends.
  var createModalTitle = '';

  function createModalElement() {
    return document.getElementById('addAgentModal');
  }

  function inHireMode() {
    var modal = createModalElement();
    return !!modal && modal.dataset.agentCreateMode === HIRE_MODE;
  }

  // openHireModal shows a preset view in the modal: opening it, or re-rendering
  // it in place when it is already up (a failed attempt that found a repair to
  // offer). The preset is announced once it is on screen, so Ori's walkthrough
  // anchors on controls that are really there.
  function openHireModal(view) {
    rememberCreateInvoker();
    var modal = createModalElement();
    var host = document.getElementById('agentCreateFormHost');
    if (!modal || !host || typeof bootstrap === 'undefined') {
      console.error('[roster] the Create Agent modal is not available on this page');
      return;
    }
    // As a sheet the Inspector covers the whole page, above the modal's layer.
    if (isSheetMode() && state.inspectorOpen) closeInspector();
    enterHireMode(modal, view);
    if (view.mode === 'form') renderAssistantCreate(view, host);
    else renderAssistantRepair(view, host);

    var announce = function () {
      // A show that never finished leaves this waiting for the next one, which
      // may be the ordinary form.
      if (!inHireMode()) return;
      var first = document.getElementById('cr-name') || document.getElementById('createSubmit');
      if (first) first.focus();
      window.dispatchEvent(
        new CustomEvent('ori:agent-create-opened', {
          detail: { mode: view.mode === 'form' ? 'assistant' : view.mode }
        })
      );
    };
    if (modal.classList.contains('show')) {
      announce();
      return;
    }
    // Bootstrap focuses the dialog itself once it has shown, so the first
    // control is focused after that, not before.
    modal.addEventListener('shown.bs.modal', announce, { once: true });
    bootstrap.Modal.getOrCreateInstance(modal).show();
  }

  function enterHireMode(modal, view) {
    var title = document.getElementById('addAgentModalTitleText');
    if (!inHireMode()) {
      modal.dataset.agentCreateMode = HIRE_MODE;
      modal.classList.add('is-assistant-hire');
      if (title) createModalTitle = title.textContent;
    }
    if (title) title.textContent = view.title;
  }

  // leaveHireMode puts the ordinary form back in the modal's body and Create
  // Agent back in its footer. It runs when the modal closes, and when the preset
  // gives way to the ordinary form in place.
  function leaveHireMode() {
    var modal = createModalElement();
    if (!modal || !inHireMode()) return;
    if (createAppearanceEditor && createAppearanceEditor.destroy) createAppearanceEditor.destroy();
    createAppearanceEditor = null;
    assistantModelPicker = null;
    delete modal.dataset.agentCreateMode;
    modal.classList.remove('is-assistant-hire');
    var title = document.getElementById('addAgentModalTitleText');
    if (title && createModalTitle) title.textContent = createModalTitle;
    setHireButton('', null);
    if (typeof window.resetStandaloneAgentCreateForm === 'function') {
      window.resetStandaloneAgentCreateForm();
    } else {
      var host = document.getElementById('agentCreateFormHost');
      if (host) host.replaceChildren();
    }
  }

  // The footer's Hire button, beside the modal's Create Agent button, which
  // stays hidden while the preset is up and is never re-wired: its handler in
  // modules/agents.js creates an ordinary agent. No label, no button (the
  // blocked view has nothing to press).
  function setHireButton(label, onClick) {
    var previous = document.getElementById('createSubmit');
    if (previous) previous.remove();
    var line = document.getElementById('cr-think');
    if (line) line.remove();
    var create = document.getElementById('createAgentBtn');
    if (!label || !create || !create.parentNode) return null;
    var button = document.createElement('button');
    button.type = 'button';
    button.id = 'createSubmit';
    button.className = 'modern-btn modern-btn-primary';
    // In a span, so a long name is cut short inside the button instead of
    // pushing the button out of the footer. The whole label stays its
    // accessible name.
    var text = document.createElement('span');
    text.className = 'create-preset__hire-label';
    text.textContent = label;
    button.appendChild(text);
    if (onClick) button.addEventListener('click', onClick);
    create.parentNode.insertBefore(button, create.nextSibling);
    return button;
  }

  // setHireButtonLabel changes what the button says without rebuilding it. While
  // a request is running the button says so, and a new label waits for the end.
  function setHireButtonLabel(label) {
    var button = document.getElementById('createSubmit');
    if (!button) return;
    if (button.getAttribute('aria-busy') === 'true') {
      button.dataset.label = label;
      return;
    }
    var text = button.querySelector('.create-preset__hire-label');
    if (text) text.textContent = label;
  }

  // The shared hire module (personal-assistant-hire.js) publishes this seam. It
  // is read at use time, never at load, so script order cannot leave it unset.
  function hireApi() {
    return window.OriAssistantHire || null;
  }

  function loadAssistantState() {
    assistant.pending = fetch('/api/personal-assistant', {
      headers: { Accept: 'application/json' }
    })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (data) {
        assistant.state = (data && data.personal_assistant) || null;
      })
      .catch(function () {
        assistant.state = null;
      })
      .then(function () {
        assistant.known = true;
        return assistant.state;
      });
    return assistant.pending;
  }

  function assistantPresetView() {
    var api = hireApi();
    if (!api || !assistant.state) return { mode: 'standard' };
    return api.presetView(assistant.state);
  }

  function assistantCreateMode() {
    return assistantPresetView().mode === 'standard' ? 'standard' : 'assistant';
  }

  function browserStorage(kind) {
    try {
      return window[kind] || null;
    } catch (_) {
      return null;
    }
  }

  // renderAssistantCreate fills the modal with Mission 01's hire preset: the
  // ordinary form's Appearance and Name, the model, and the assistant's focus
  // in place of a role and profile. (A relationship that already has an assistant
  // to keep gets the one-button reconnect / resume view, or the blocked status
  // with no button, from renderAssistantRepair instead.)
  function renderAssistantCreate(view, host) {
    var api = hireApi();
    var current = assistant.state || {};
    var chosen = Array.isArray(current.focus_areas) && current.focus_areas.length;
    var selected = new Set(chosen ? current.focus_areas : []);
    var focusBoxes = api.FOCUS_AREAS.map(function (option) {
      var on = chosen ? selected.has(option.value) : option.selected;
      var id = 'cr-focus-' + esc(option.value);
      return (
        '<div class="form-check"><input class="form-check-input" type="checkbox" name="cr-focus" id="' +
        id +
        '" value="' +
        esc(option.value) +
        '"' +
        (on ? ' checked' : '') +
        '><label class="form-check-label" for="' +
        id +
        '">' +
        esc(option.label) +
        '</label></div>'
      );
    }).join('');
    var name = String(current.display_name || '').trim() || api.DEFAULT_ASSISTANT_NAME;

    host.innerHTML =
      '<div class="create-preset" id="cr-hire">' +
      '<p class="form-helper create-preset__lead">' +
      esc(view.message) +
      '</p>' +
      // Who they are comes first: the face, the name beside it, and under the
      // name the same Appearance editor as the ordinary form, with a face
      // already suggested for an orchestrator. No upload: the hire takes one
      // request. The name is first in the source, so it is first by keyboard;
      // agents-roster.css stands the editor's preview beside it.
      '<div class="create-preset__who" id="cr-who">' +
      '<div class="create-preset__name">' +
      '<label class="form-label" for="cr-name">Name</label>' +
      '<input id="cr-name" class="modern-input w-100" type="text" value="' +
      esc(name) +
      '" maxlength="' +
      api.ASSISTANT_NAME_MAX_LENGTH +
      '" required autocomplete="off" spellcheck="false">' +
      '</div>' +
      '<div id="cr-appearance-host"></div>' +
      '</div>' +
      // The model the assistant thinks with, which the hire saves as Ori's
      // Default model. The question stays on the first screen, and the line
      // beside the Hire button answers it.
      '<fieldset class="mb-3 create-preset__model" id="cr-model-group">' +
      '<legend class="form-label" id="cr-model-heading">' +
      esc(assistantModelHeading(name)) +
      '</legend>' +
      '<div id="cr-model-host"></div>' +
      '<p class="form-helper create-preset__model-scope" id="cr-model-scope">' +
      esc(assistantModelScope(name)) +
      '</p>' +
      '<p class="form-helper" id="cr-model-memory" role="status" hidden></p>' +
      '</fieldset>' +
      // The rest already has a usable default — three focus areas ticked — so
      // it waits behind one disclosure.
      '<details class="mb-3 create-preset__more" id="cr-more">' +
      '<summary class="create-preset__more-summary">Focus and this week (optional)</summary>' +
      '<div class="create-preset__more-body">' +
      '<fieldset class="mb-3 create-preset__focus" id="cr-focus-group">' +
      '<legend class="form-label">What should they help with?</legend>' +
      '<div class="create-preset__focus-grid">' +
      focusBoxes +
      '</div></fieldset>' +
      '<div class="mb-3">' +
      '<label class="form-label" for="cr-mandate">What would make them useful this week? (optional)</label>' +
      '<textarea id="cr-mandate" class="modern-input w-100" rows="2" maxlength="' +
      api.ASSISTANT_MANDATE_MAX_LENGTH +
      '" placeholder="' +
      esc(api.MANDATE_PLACEHOLDER) +
      '">' +
      esc(current.mandate || '') +
      '</textarea>' +
      '</div>' +
      '</div></details>' +
      '<p class="form-helper create-preset__boundary" id="cr-boundary">' +
      esc(api.HIRE_BOUNDARY_COPY) +
      '</p>' +
      '<div class="create-preset__error" id="createError" role="alert" tabindex="-1" hidden></div>' +
      '<p class="create-preset__switch"><button type="button" class="modern-btn modern-btn-quiet roster-linkbtn" id="cr-standard-form">' +
      'Create a different kind of agent instead</button></p>' +
      '</div>';

    mountCreateAppearanceEditor({ role: 'orchestrator', allowedModes: ['generated', 'character'] });

    var nameInput = document.getElementById('cr-name');
    var submit = setHireButton(view.buttonLabel, submitAssistantHire);
    var think = addHireThinkLine(submit);
    var memory = document.getElementById('cr-model-memory');
    // Hire is on once there is a name and the picker knows whether there is a
    // model to think with; no model is an answer too. Pressing it is the one
    // confirmation the hire needs, so the line beside it and the promise above
    // it say what this press does.
    var syncSubmit = function () {
      if (submit.getAttribute('aria-busy') !== 'true') submit.disabled = !assistantHireReady();
      var model = assistantModelView();
      think.textContent = model.line;
      showAssistantFace(model);
      document.getElementById('cr-boundary').textContent = model.boundary;
      // What the model is for is said once there is one.
      var selected = assistantModelSelection();
      document.getElementById('cr-model-scope').hidden = !selected;
      submit.setAttribute(
        'aria-describedby',
        selected ? think.id + ' cr-model-scope cr-model-memory' : think.id
      );
      // A name or reasoning edit must not announce the same choice again.
      if (memory.textContent !== (model.memory || '')) {
        memory.hidden = !model.memory;
        memory.textContent = model.memory || '';
      }
    };
    var syncName = function () {
      var typed = nameInput.value.trim() || api.DEFAULT_ASSISTANT_NAME;
      document.getElementById('cr-model-heading').textContent = assistantModelHeading(typed);
      document.getElementById('cr-model-scope').textContent = assistantModelScope(typed);
      if (assistantModelPicker) assistantModelPicker.setName(nameInput.value);
      setHireButtonLabel(api.hireButtonLabel(nameInput.value));
      syncSubmit();
    };
    nameInput.addEventListener('input', syncName);
    // A moving face must not pull the eye from the field.
    nameInput.addEventListener('input', function () {
      if (window.OriAssistantFace)
        window.OriAssistantFace.holdFace(document.getElementById('cr-who'));
    });
    mountAssistantModelPicker(syncSubmit);
    syncSubmit();
    document.getElementById('cr-standard-form').addEventListener('click', openCreateModal);
  }

  function assistantModelHeading(name) {
    return 'Which AI should ' + name + ' think with?';
  }

  function assistantModelScope(name) {
    return (
      name +
      ' will use this model for replies. It also becomes Ori’s default for new agents and AI features.'
    );
  }

  // The shared picker module (default-model-picker.js) is a module script, read
  // at use time like the hire seam. Without it the block says so and Hire stays
  // disabled: nobody can tell whether there is a model, so a press would hire
  // without one by accident.
  function mountAssistantModelPicker(onChange) {
    var host = document.getElementById('cr-model-host');
    var pickerApi = window.OriDefaultModelPicker;
    assistantModelPicker = null;
    if (!host) return;
    if (!pickerApi) {
      host.innerHTML =
        '<p class="form-helper">The model picker did not load. Reload the page to choose a model.</p>';
      return;
    }
    assistantModelPicker = pickerApi.createDefaultModelPicker({
      host: host,
      idPrefix: 'cr-model',
      assistantName: val('cr-name'),
      onChange: function () {
        onChange();
        // The walkthrough's Model step says whether an AI is connected.
        if (assistantModelView().settled)
          document.dispatchEvent(new CustomEvent('ori:assistant-model-settled'));
      }
    });
  }

  function assistantModelSelection() {
    return assistantModelPicker ? assistantModelPicker.selection() : null;
  }

  // What a press of Hire does about a model (hireModelView): settled is false
  // while the picker loads or when it could not.
  function assistantModelView() {
    return hireApi().hireModelView(
      val('cr-name'),
      assistantModelPicker ? assistantModelPicker.status() : null
    );
  }

  // The face says what the line beside the button says. The state goes on the
  // box around the editor, not on the picture: the editor draws the picture
  // again on every key and every choice. The box leaves with this form, so the
  // ordinary form in the same modal keeps nothing of it.
  function showAssistantFace(model) {
    var face = window.OriAssistantFace;
    var who = document.getElementById('cr-who');
    if (face && who) face.setFace(who, face.hireFormFace(model, face.currentFace(who)));
  }

  function assistantHireReady() {
    var nameInput = document.getElementById('cr-name');
    return !!nameInput && !!nameInput.value.trim() && assistantModelView().settled;
  }

  // The line beside the Hire button. The button is described by it, so it is
  // read out with the button and not on every keystroke.
  function addHireThinkLine(submit) {
    var line = document.createElement('p');
    line.id = 'cr-think';
    line.className = 'create-preset__think';
    submit.parentNode.insertBefore(line, submit.parentNode.firstChild);
    return line;
  }

  // The view's title is the modal's (enterHireMode); the body says why.
  function renderAssistantRepair(view, host) {
    if (createAppearanceEditor && createAppearanceEditor.destroy) createAppearanceEditor.destroy();
    createAppearanceEditor = null;
    if (view.mode === 'blocked') {
      renderAssistantResolver(host);
      return;
    }
    host.innerHTML =
      '<div class="create-preset create-preset--repair" id="cr-repair">' +
      '<p class="create-preset__message">' +
      esc(view.message) +
      '</p>' +
      (view.detail
        ? '<p class="form-helper create-preset__boundary">' + esc(view.detail) + '</p>'
        : '') +
      '<div class="create-preset__error" id="createError" role="alert" tabindex="-1" hidden></div>' +
      '</div>';
    setHireButton(
      view.buttonLabel,
      view.mode === 'reconnect' ? submitAssistantRepair : submitAssistantResume
    );
  }

  // The fix view for records that do not agree. The server says what differs
  // and which fixes are safe; this only shows that and sends back the one fix
  // chosen, with the digest of the records it was chosen from.
  var resolverDigest = '';

  function resolverShell(message) {
    return (
      '<div class="create-preset create-preset--repair" id="cr-repair">' +
      '<p class="create-preset__message">' +
      esc(message) +
      '</p>' +
      '<div class="create-preset__error" id="createError" role="alert" tabindex="-1" hidden></div>' +
      '</div>'
    );
  }

  // notice: a status line above the diagnosis (after a fix that left another
  // step); error: a failure to keep on screen once the diagnosis is reloaded.
  function renderAssistantResolver(host, notice, error) {
    var api = hireApi();
    if (!api) return;
    host.innerHTML = resolverShell('Checking your assistant records…');
    setHireButton('', null);
    api.fetchRecoveryDiagnosis().then(function (result) {
      if (!inHireMode() || !document.getElementById('cr-repair')) return;
      if (!result.ok) {
        // The relationship exists again (another tab fixed it), or there is
        // nothing left to recover: the view the new state calls for takes over.
        if (result.status === 409) {
          loadAssistantState().then(function () {
            var view = assistantPresetView();
            if (view.mode === 'standard') {
              host.innerHTML = resolverShell(
                'Your assistant is connected. Close this window to continue.'
              );
              return;
            }
            if (view.mode !== 'blocked') openHireModal(view);
            else showCreateError(result.error);
          });
          return;
        }
        showCreateError(result.error);
        return;
      }
      if (!result.diagnosis || !result.diagnosis.issue) {
        // The records agree now: the ordinary one-button reconnect applies.
        loadAssistantState().then(function () {
          var view = assistantPresetView();
          if (view.mode !== 'blocked' && view.mode !== 'standard') openHireModal(view);
        });
        return;
      }
      showResolverDiagnosis(host, result.diagnosis, notice);
      if (error) showCreateError(error);
    });
  }

  function showResolverDiagnosis(host, diagnosis, notice) {
    var api = hireApi();
    var copy = api.describeRecoveryDiagnosis(diagnosis);
    resolverDigest = String(diagnosis.digest || '');
    var fixes = copy.fixes;
    var checked = fixes.filter(function (fix) {
      return fix.recommended;
    })[0];
    var checkedId = (checked || fixes[0] || {}).id;
    var li = function (text) {
      return '<li>' + esc(text) + '</li>';
    };
    var fixItems = fixes
      .map(function (fix, index) {
        var id = 'cr-fix-' + index;
        return (
          '<div class="create-preset__fix">' +
          '<input class="form-check-input" type="radio" name="cr-fix" id="' +
          id +
          '" value="' +
          esc(fix.id) +
          '"' +
          (fix.id === checkedId ? ' checked' : '') +
          '>' +
          '<label class="create-preset__fix-label" for="' +
          id +
          '"><span class="create-preset__fix-title">' +
          esc(fix.label) +
          '</span>' +
          (fix.recommended ? '<span class="create-preset__fix-badge">Recommended</span>' : '') +
          '<ul class="create-preset__fix-changes">' +
          fix.changes.map(li).join('') +
          '</ul></label></div>'
        );
      })
      .join('');
    host.innerHTML =
      '<div class="create-preset create-preset--repair create-preset--resolver" id="cr-repair">' +
      (notice ? '<p class="create-preset__notice" role="status">' + esc(notice) + '</p>' : '') +
      '<p class="create-preset__message">' +
      esc(copy.problem) +
      '</p>' +
      '<h3 class="create-preset__heading">What Ori found</h3>' +
      '<ul class="create-preset__found">' +
      copy.found.map(li).join('') +
      '</ul>' +
      (fixes.length
        ? '<fieldset class="create-preset__fixes"><legend class="create-preset__heading">Choose a fix</legend>' +
          fixItems +
          '</fieldset>' +
          '<p class="form-helper create-preset__boundary">' +
          esc(api.RECOVERY_BOUNDARY_COPY) +
          '</p>'
        : '<p class="form-helper create-preset__boundary">' + esc(copy.guidance) + '</p>') +
      '<div class="create-preset__error" id="createError" role="alert" tabindex="-1" hidden></div>' +
      '<p class="create-preset__switch"><button type="button" class="modern-btn modern-btn-quiet roster-linkbtn" id="cr-resolver-recheck">' +
      'Check again</button></p>' +
      '</div>';
    document.getElementById('cr-resolver-recheck').addEventListener('click', function () {
      renderAssistantResolver(host);
    });
    setHireButton(fixes.length ? 'Apply fix' : '', submitAssistantFix);
  }

  function submitAssistantFix() {
    var api = hireApi();
    var host = document.getElementById('agentCreateFormHost');
    if (!api || !host) return;
    var chosen = document.querySelector('#cr-repair input[name="cr-fix"]:checked');
    if (!chosen) {
      showCreateError('Choose a fix first.');
      return;
    }
    showCreateError('');
    setAssistantBusy(true, 'Applying fix…');
    api.submitRecoveryFix({ fixId: chosen.value, digest: resolverDigest }).then(function (result) {
      if (result.ok && result.reconnected) {
        landAfterAssistantSetup();
        return;
      }
      setAssistantBusy(false);
      if (result.ok && result.diagnosis) {
        showResolverDiagnosis(
          host,
          result.diagnosis,
          'That fix was applied. One more thing needs attention before your assistant can be reconnected.'
        );
        return;
      }
      if (result.ok || result.status === 409) {
        // Applied with no next step to show, or the records changed under the
        // review: look again rather than apply anything more.
        renderAssistantResolver(host, '', result.error);
        return;
      }
      showCreateError(result.error);
    });
  }

  function showCreateError(message) {
    var alert = document.getElementById('createError');
    if (!alert) return;
    alert.textContent = message || '';
    alert.hidden = !message;
    if (message) alert.focus();
  }

  function setAssistantBusy(busy, busyLabel) {
    var submit = document.getElementById('createSubmit');
    if (!submit) return;
    if (busy) {
      submit.dataset.label = submit.textContent;
      setHireButtonLabel(busyLabel);
      submit.disabled = true;
      submit.setAttribute('aria-busy', 'true');
      return;
    }
    submit.removeAttribute('aria-busy');
    setHireButtonLabel(submit.dataset.label || submit.textContent);
    // The hire form needs a name and a settled picker; the one-button repair
    // views have neither and stay pressable.
    submit.disabled = !!document.getElementById('cr-name') && !assistantHireReady();
  }

  // Home's Map is the landing surface. The HQ card and Map walkthrough are
  // both explicit next steps; neither is requested by this navigation.
  function landAfterAssistantSetup() {
    window.PersonalAssistantPanel?.close({ restoreFocus: false });
    window.location.href = '/';
  }

  function finishAssistantHire(needsHQ) {
    var api = hireApi();
    api.clearHireRequestId(browserStorage('localStorage'));
    var session = browserStorage('sessionStorage');
    try {
      if (needsHQ) session?.setItem(api.JUST_HIRED_FLAG, '1');
      else session?.removeItem(api.JUST_HIRED_FLAG);
    } catch (_) {
      // The walkthrough simply opens without the hand-over line.
    }
    // The launcher's face hops once on the Home this lands on, if it is awake.
    if (window.OriAssistantFace) window.OriAssistantFace.markHop(session);
    landAfterAssistantSetup();
  }

  // A failed attempt re-reads the relationship: another tab, or the attempt
  // itself, may have hired the assistant after all, and then there is nothing
  // left to do here but continue. Otherwise the view the new state calls for is
  // rendered, keeping the message on screen.
  function recoverAfterFailedAttempt(message, submit) {
    var api = hireApi();
    loadAssistantState().then(function (current) {
      if (submit !== document.getElementById('createSubmit')) return;
      if (current && api.personalAssistantNeedsHQ(current)) {
        landAfterAssistantSetup();
        return;
      }
      var mode = assistantPresetView().mode;
      if (mode !== 'form' && mode !== 'standard') renderCreate('assistant');
      else setAssistantBusy(false);
      showCreateError(message);
    });
  }

  function submitAssistantHire() {
    var api = hireApi();
    if (!api) return;
    var name = val('cr-name').trim();
    if (!name) {
      showCreateError('Give your assistant a name.');
      return;
    }
    var focusAreas = Array.prototype.map.call(
      document.querySelectorAll('#cr-focus-group input[type="checkbox"]:checked'),
      function (input) {
        return input.value;
      }
    );
    var mandate = val('cr-mandate').trim();
    if (!focusAreas.length && !mandate) {
      // The fields are behind the optional disclosure; open it so the message
      // points at something the user can see.
      var more = document.getElementById('cr-more');
      if (more) more.open = true;
      showCreateError('Tick at least one thing they should help with, or describe it below.');
      return;
    }
    // No model is a hire of its own; a picker that has not answered is not.
    if (!assistantModelView().settled) return;
    var model = assistantModelSelection();
    var current = assistant.state || {};
    var payload = api.buildPersonalAssistantHirePayload({
      requestId: api.getOrCreateHireRequestId(
        browserStorage('localStorage'),
        current.hire_request_id
      ),
      ifVersion: current.state_version || 0,
      displayName: name,
      appearance: createAppearanceEditor ? createAppearanceEditor.createRequest() : null,
      mandate: mandate,
      focusAreas: focusAreas,
      model: model
    });
    showCreateError('');
    var submit = document.getElementById('createSubmit');
    setAssistantBusy(true, 'Hiring your assistant…');
    api.submitHire({ payload: payload }).then(function (result) {
      if (result.ok) {
        // The hire saved the Default model; every open surface that shows it
        // hears so, exactly as after a Settings save.
        if (result.defaultModel && window.EventBus && typeof window.EventBus.emit === 'function') {
          window.EventBus.emit('systemModel:changed', result.defaultModel);
        }
        finishAssistantHire(result.needsHQ);
        return;
      }
      // Keep Hire disabled until we know whether the saved request must resume.
      recoverAfterFailedAttempt(result.error, submit);
    });
  }

  // A partial hire replays the same request. The server finishes it from what
  // it stored, so nothing here can change what was hired. The body still has
  // to pass validation first, and a repair projection hides the working
  // agreement, so the default focus stands in for it.
  function submitAssistantResume() {
    var api = hireApi();
    if (!api) return;
    var current = assistant.state || {};
    var focusAreas =
      Array.isArray(current.focus_areas) && current.focus_areas.length
        ? current.focus_areas
        : api.FOCUS_AREAS.filter(function (option) {
            return option.selected;
          }).map(function (option) {
            return option.value;
          });
    var payload = api.buildPersonalAssistantHirePayload({
      requestId: api.getOrCreateHireRequestId(
        browserStorage('localStorage'),
        current.hire_request_id
      ),
      ifVersion: current.state_version || 0,
      displayName: current.display_name || api.DEFAULT_ASSISTANT_NAME,
      appearance: current.appearance || null,
      mandate: current.mandate || '',
      focusAreas: focusAreas
    });
    showCreateError('');
    setAssistantBusy(true, 'Finishing setup…');
    api.submitHire({ payload: payload }).then(function (result) {
      if (result.ok) {
        finishAssistantHire(result.needsHQ);
        return;
      }
      setAssistantBusy(false);
      showCreateError(result.error);
    });
  }

  function submitAssistantRepair() {
    var api = hireApi();
    if (!api) return;
    showCreateError('');
    setAssistantBusy(true, 'Reconnecting…');
    api
      .submitRepair({ stateVersion: (assistant.state && assistant.state.state_version) || 0 })
      .then(function (result) {
        if (result.ok) {
          landAfterAssistantSetup();
          return;
        }
        setAssistantBusy(false);
        showCreateError(result.error);
        loadAssistantState();
      });
  }

  // Reload the roster from the server, then select the named agent if present.
  // Where the Create Agent modal lands after a create.
  function reloadThenSelect(name) {
    fetch('/api/agents/dashboard/list?sort_by=name&order=asc')
      .then(function (r) {
        return r.json();
      })
      .then(function (data) {
        var agents = Array.isArray(data) ? data : (data && data.agents) || [];
        // One global constant off the list response, so every card's progress
        // ring is drawn without a request per agent (FR-75). Absent means no
        // ring, which is the same outcome as an agent with no progression.
        state.xpPerLevel = Number((data && data.xp_per_level) || 0);
        renderAgentRootBanner(data && data.agent_root);
        state.agents = agents;
        state.byName = {};
        agents.forEach(function (a) {
          state.byName[a.name] = a;
        });
        rebuildViewModels();
        setCollectionState('ready');
        state.detailCache = {};
        pruneChecked();
        populateFilterOptions();
        applyFilterSort();
        if (name && state.byName[name]) selectAgent(name, { push: true });
        else if (state.filtered[0]) selectAgent(state.filtered[0].name, { push: false });
        else {
          els.stage.hidden = true;
          els.placeholder.hidden = false;
          state.selected = null;
        }
      });
  }

  /* ---- delete agent -------------------------------------------------------- */

  function onDeleteClick() {
    confirmDeleteAgent(state.selected);
  }

  function confirmDeleteAgent(name) {
    if (!name) return;
    // The server refuses to delete an agent that works in workspaces; say so,
    // with the count, instead of confirming a delete that cannot happen.
    var attached = window.AgentOrigin
      ? window.AgentOrigin.attachedDeleteMessage(state.byName[name])
      : '';
    if (attached) {
      window.alert(attached);
      return;
    }
    if (
      !window.confirm(
        'Delete “' + name + '”? This permanently removes the agent and cannot be undone.'
      )
    )
      return;
    deleteAgent(name);
  }

  function deleteAgent(name) {
    fetch('/api/agents?name=' + encodeURIComponent(name), { method: 'DELETE' })
      .then(function (r) {
        return r
          .json()
          .catch(function () {
            return {};
          })
          .then(function (d) {
            return { status: r.status, data: d };
          });
      })
      .then(function (res) {
        if (res.status >= 200 && res.status < 300) {
          safeStorageSet('');
          reloadThenSelect(null);
        } else {
          // Attached-to-workspace (409) or built-in (400): surface on the stage.
          window.alert((res.data && res.data.message) || 'Delete failed (' + res.status + ').');
        }
      })
      .catch(function () {
        window.alert('Network error — agent not deleted.');
      });
  }

  // NOTE: applyDetailToCollection lived here — the single place a fresh detail
  // response was folded back into the collection after an in-panel save. Every
  // caller it had was an Inspector editing path (metadata save, appearance
  // change, workspace assignment), and all of them are gone. The mutations this
  // page still performs — favorite, the bulk operations, delete, create — each
  // end in reloadThenSelect(), which re-fetches the roster wholesale, so there
  // is no longer a partial-update path for it to serve.

  /* ---- tabs ---------------------------------------------------------------- */

  function requestTab(tabName, focus) {
    // A tab switch used to be able to bounce off a dirty tab. Nothing here can
    // be dirty now, so the switch always happens — and the whole `current`
    // lookup goes with the guard rather than being left computed and unused.
    setActiveTab(tabName);
    if (tabName === 'prompt' && state.selected) renderPrompt(state.selected);
    if (tabName === 'toolbox' && state.selected) renderToolbox(state.selected);
    if (focus) document.getElementById('tab-' + tabName).focus();
    // "Open full page" carries whichever tab is now open, so the deep link
    // follows the reader rather than freezing at the tab they arrived on.
    if (state.selected && els.stageFullPage) {
      els.stageFullPage.href = detailHref(state.selected, tabName);
    }
    syncUrl(state.selected, false);
  }

  /* ---- toolbox tab --------------------------------------------------------- */

  // The Toolbox tab reports the capabilities the current agent detail contract
  // actually exposes, and nothing else.
  //
  // Named Default Toolboxes, Focus assessment, readiness, versions, and
  // connection state belong to prd-agent-toolboxes-focus-memory.md, which had
  // not merged into dev when this shipped (checked at implementation time), so
  // none of those claims appear here. When that read model lands, this is the
  // one function that has to consume it — the tab, its URL state, and its
  // placement are already in place (PRD FR60–FR63).
  function renderToolbox(name) {
    var host = els.toolboxBody;
    if (!host) return;
    var listItem = state.byName[name];
    var vm = listItem ? viewFor(listItem) : null;
    host.innerHTML = '<p class="stage-hint">Loading capabilities…</p>';

    fetchDetail(name)
      .then(function (detail) {
        if (state.selected !== name) return;
        host.innerHTML = toolboxHTML(
          vm,
          detail,
          isCLIAgent(listItem) || isCLIAgent(detail) ? '' : name
        );
      })
      .catch(function () {
        if (state.selected !== name) return;
        // A failed detail request genuinely means we do not know, which is a
        // different statement from "this agent has none" (PRD FR20/FR100).
        host.innerHTML =
          '<p class="stage-hint">Capabilities unavailable — the agent detail could not be loaded.</p>' +
          '<button type="button" class="modern-btn modern-btn-secondary roster-linkbtn" id="toolboxRetry">Try again</button>';
        var retry = document.getElementById('toolboxRetry');
        if (retry)
          retry.addEventListener('click', function () {
            renderToolbox(name);
          });
      });
  }

  function toolboxHTML(vm, detail, name) {
    var caps = Array.isArray(detail && detail.capabilities) ? detail.capabilities : [];
    // Declared capabilities describe the agent; they are not a Toolbox
    // selection, which the full page shows per context.
    var html = '<h3 class="stage-subhead">Declared capabilities</h3>';

    if (caps.length === 0) {
      html +=
        '<p class="stage-hint">' +
        (vm && vm.builtIn
          ? 'This built-in agent declares no additional capabilities.'
          : 'No capabilities are declared for this agent.') +
        '</p>';
    } else {
      html +=
        '<ul class="toolbox-list">' +
        caps
          .map(function (c) {
            return '<li class="toolbox-item">' + esc(titleCase(String(c))) + '</li>';
          })
          .join('') +
        '</ul>';
    }

    // Web search is a real per-agent switch on the detail contract, so it can
    // be stated plainly.
    html +=
      '<h3 class="stage-subhead">Configuration</h3>' +
      '<dl class="stage-meta">' +
      '<dt>Web search</dt><dd>' +
      (detail && detail.allow_web_search ? 'Allowed' : 'Not allowed') +
      '</dd>' +
      '<dt>Provider</dt><dd>' +
      esc(runningProviderLabel(detail) || 'Not set') +
      '</dd>' +
      '<dt>Model</dt><dd>' +
      esc(runningModelLabel(detail) || 'Model needed') +
      '</dd>' +
      '</dl>' +
      '<p class="stage-hint stage-hint--aside">Declared capabilities are not a Toolbox. ' +
      'Workspace-specific tool permissions are managed on each workspace, not here.' +
      (name
        ? ' <a class="stage-hint__link" href="' +
          esc(ownershipHref(name)) +
          '">See its Default Toolbox and each workspace’s pinned Toolbox ↗</a>'
        : '') +
      '</p>';
    return html;
  }

  function setActiveTab(tabName) {
    TAB_ORDER.forEach(function (t) {
      var tab = document.getElementById('tab-' + t);
      var panel = document.getElementById('panel-' + t);
      var active = t === tabName;
      tab.classList.toggle('is-active', active);
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      tab.tabIndex = active ? 0 : -1;
      panel.hidden = !active;
      panel.classList.toggle('is-active', active);
    });
  }

  function currentTab() {
    var active = document.querySelector('.stage__tab.is-active');
    return active ? active.dataset.tab : 'overview';
  }

  function onTabKeydown(e) {
    var current = e.currentTarget.dataset.tab;
    var idx = TAB_ORDER.indexOf(current);
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      var next =
        e.key === 'ArrowRight'
          ? (idx + 1) % TAB_ORDER.length
          : (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
      requestTab(TAB_ORDER[next], true);
    } else if (e.key === 'Home') {
      e.preventDefault();
      requestTab(TAB_ORDER[0], true);
    } else if (e.key === 'End') {
      e.preventDefault();
      requestTab(TAB_ORDER[TAB_ORDER.length - 1], true);
    }
  }

  /* ---- roster interaction -------------------------------------------------- */

  // Clicking a card's open button focuses that agent (drives the stage) without
  // touching its checkbox. The checkbox is handled by onListChange so a plain
  // click there only changes bulk-selection state (PRD FR3/FR4).
  function onListClick(e) {
    // Section headers live inside the same delegation root as the cards, and
    // are checked first because a header is never inside a card.
    if (e.target.closest('[data-section-toggle]')) {
      onSectionToggle(e);
      return;
    }

    // Remove on a "Manager of a deleted workspace" card is the page's ordinary
    // delete, with its ordinary confirmation.
    var remove = e.target.closest('[data-remove-agent]');
    if (remove && remove.dataset.removeAgent) {
      confirmDeleteAgent(remove.dataset.removeAgent);
      return;
    }

    var open = e.target.closest('.roster-card__open');
    if (open && open.dataset.open) {
      // Remember which control opened it so a mobile close can return focus
      // there rather than dropping it on the document (PRD FR53).
      selectAgent(open.dataset.open, { opener: open, openInspector: true });
      return;
    }

    // Shift-click on (or near) a checkbox extends a contiguous range from the
    // anchor. The native toggle still fires via onListChange; here we only widen
    // the range when Shift is held.
    var check = e.target.closest('.roster-card__check');
    if (check && e.shiftKey) {
      e.preventDefault();
      var card = check.closest('.roster-card');
      var idx = card ? Number(card.dataset.index) : -1;
      if (idx >= 0) {
        rangeSelectTo(idx);
      }
    }
  }

  function onListChange(e) {
    var check = e.target.closest('.roster-card__check');
    if (!check) return;
    var name = check.dataset.check;
    var card = check.closest('.roster-card');
    var idx = card ? Number(card.dataset.index) : -1;
    setChecked(name, check.checked);
    state.rangeAnchor = idx;
    if (card) card.classList.toggle('is-checked', check.checked);
    updateBulkBar();
  }

  function onListKeydown(e) {
    // Roving focus over the open buttons; Space toggles the row's checkbox
    // without moving focus (PRD FR83). Shift+Space extends a range from the
    // anchor — the documented keyboard equivalent of Shift-click (PRD FR10).
    var open = e.target.closest('.roster-card__open');
    // Bounded by what is drawn, not by what survived the filters: grouping can
    // draw more cards than there are filtered agents, and a collapsed section
    // draws fewer.
    var n = state.rendered.length;
    if (n === 0) return;

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      if (!open) return;
      e.preventDefault();
      var card = open.closest('.roster-card');
      var idx = card ? Number(card.dataset.index) : 0;
      var next = idx;
      if (e.key === 'ArrowDown') next = Math.min(idx + 1, n - 1);
      else if (e.key === 'ArrowUp') next = Math.max(idx - 1, 0);
      else if (e.key === 'Home') next = 0;
      else next = n - 1;
      focusRow(next);
      return;
    }

    if (e.key === ' ' || e.key === 'Spacebar') {
      if (!open) return;
      e.preventDefault();
      var c = open.closest('.roster-card');
      var i = c ? Number(c.dataset.index) : -1;
      if (i < 0) return;
      if (e.shiftKey) {
        rangeSelectTo(i);
      } else {
        var name = c.dataset.name;
        var nowChecked = !state.checked.has(name);
        setChecked(name, nowChecked);
        state.rangeAnchor = i;
        var box = c.querySelector('.roster-card__check');
        if (box) box.checked = nowChecked;
        c.classList.toggle('is-checked', nowChecked);
        updateBulkBar();
      }
    }
  }

  /* ---- card context menu --------------------------------------------------- */
  //
  // A port of the Workspace Map's menu contract (#317): the same item-builder
  // shape, the same roving-tabindex arrow navigation that skips disabled items,
  // the same viewport clamping, and the same rule that every dismissal route
  // lands on one close function so focus returns exactly once.
  //
  // Three things carried over deliberately:
  //
  //   1. The menu mounts in a host OUTSIDE the collection, so a roster
  //      re-render — which grouping and collapsing both trigger — cannot tear
  //      the menu down while someone is arrowing through it.
  //   2. One delegated `contextmenu` listener resolves its card with closest().
  //      Cards are rebuilt on every render, so per-card binding would be lost
  //      or doubled.
  //   3. Every item routes to an action that already exists. The menu adds no
  //      capability the page did not already have; it removes the walk to the
  //      bulk bar for a single agent.

  var MENU_EDGE_PAD = 8;
  // Used only when the menu cannot be measured (before layout, or in a stub
  // DOM). Flipping on an estimate beats not flipping at all.
  var MENU_FALLBACK_SIZE = { width: 220, height: 250 };
  // Press-and-hold that counts as a long press at touch widths (FR-37).
  var LONG_PRESS_MS = 500;
  // Movement above this cancels it, so a scroll is never read as a long press.
  var LONG_PRESS_SLOP = 10;

  var menuState = null;
  var longPress = null;

  function menuDivider() {
    return { divider: true };
  }

  // The items for one agent. Delete is present but disabled for a built-in,
  // rather than absent: the action's existence stays discoverable while the
  // reason it cannot run is visible (FR-35).
  function cardMenuItems(vm) {
    return [
      { label: 'Open', action: 'open' },
      { label: 'Open full page', action: 'open-full' },
      menuDivider(),
      // The page's one verb about work: a task for this agent, where it works.
      {
        label: 'Give work…',
        action: 'give-task',
        disabled: vm.builtIn || vm.workspaceOwned || vm.unreadable
      },
      {
        label: vm.favorite ? 'Unfavorite' : 'Favorite',
        action: 'favorite',
        disabled: vm.workspaceOwned || vm.unreadable
      },
      { label: 'Set role…', action: 'set-role', disabled: !vm.editable },
      {
        label: 'Assign to workspace…',
        action: 'assign',
        disabled: vm.workspaceOwned || vm.unreadable
      },
      menuDivider(),
      {
        label: 'Delete',
        action: 'delete',
        variant: 'danger',
        disabled: !vm.editable
      }
    ];
  }

  function menuHTML(items, label) {
    var body = items
      .map(function (item) {
        if (!item) return '';
        if (item.divider) return '<div class="ori-context-divider" role="separator"></div>';
        return (
          '<button type="button" class="ori-context-item roster-menu-item' +
          (item.variant === 'danger' ? ' ori-context-danger' : '') +
          '" role="menuitem" tabindex="-1" data-menu-action="' +
          esc(item.action) +
          '"' +
          (item.disabled ? ' aria-disabled="true"' : '') +
          '>' +
          esc(item.label) +
          '</button>'
        );
      })
      .join('');
    return (
      '<div class="ori-context-menu roster-menu" data-roster-menu role="menu" aria-label="' +
      esc(label) +
      '">' +
      body +
      '</div>'
    );
  }

  function menuItemElements(menu) {
    return Array.prototype.slice.call(menu.querySelectorAll('[data-menu-action]'));
  }

  function isMenuItemDisabled(el) {
    return !!(el && el.getAttribute && el.getAttribute('aria-disabled') === 'true');
  }

  // Roving tabindex: exactly one item is tabbable, and it is the focused one.
  function focusMenuItem(index) {
    if (!menuState || !menuState.items.length) return;
    var next = Math.max(0, Math.min(index, menuState.items.length - 1));
    menuState.index = next;
    menuState.items.forEach(function (el, i) {
      el.setAttribute('tabindex', i === next ? '0' : '-1');
    });
    menuState.items[next].focus();
  }

  // Wraps at both ends and steps over disabled items, which stay visible and
  // announced (FR-34).
  function nextEnabledIndex(from, step) {
    if (!menuState || !menuState.items.length) return -1;
    var count = menuState.items.length;
    for (var i = 1; i <= count; i++) {
      var candidate = (((from + step * i) % count) + count) % count;
      if (!isMenuItemDisabled(menuState.items[candidate])) return candidate;
    }
    return -1;
  }

  function firstEnabledIndex(step) {
    return nextEnabledIndex(step > 0 ? -1 : 0, step);
  }

  function listenWhileMenuOpen(target, type, handler, capture) {
    target.addEventListener(type, handler, capture);
    if (menuState) {
      menuState.teardown.push(function () {
        target.removeEventListener(type, handler, capture);
      });
    }
  }

  function menuViewport() {
    return {
      width: window.innerWidth || 1024,
      height: window.innerHeight || 768
    };
  }

  function measureMenu(menu) {
    var rect = menu.getBoundingClientRect();
    var width = rect.width || menu.offsetWidth || 0;
    var height = rect.height || menu.offsetHeight || 0;
    return {
      width: width > 0 ? width : MENU_FALLBACK_SIZE.width,
      height: height > 0 ? height : MENU_FALLBACK_SIZE.height
    };
  }

  // Flip past the anchor when the menu would overrun an edge, then clamp, so it
  // can never be opened partly off screen.
  function menuPosition(point, size, viewport) {
    var left = point.x + size.width > viewport.width ? point.x - size.width : point.x;
    var top = point.y + size.height > viewport.height ? point.y - size.height : point.y;
    return {
      left: clampToRange(left, MENU_EDGE_PAD, viewport.width - size.width - MENU_EDGE_PAD),
      top: clampToRange(top, MENU_EDGE_PAD, viewport.height - size.height - MENU_EDGE_PAD)
    };
  }

  function clampToRange(value, lo, hi) {
    if (hi < lo) return lo;
    return Math.max(lo, Math.min(hi, value));
  }

  function insideOpenMenu(node) {
    return !!(node && node.closest && node.closest('[data-roster-menu]'));
  }

  // Every dismissal route lands here — Escape, a click or right-click outside,
  // choosing an item, a resize — so focus returns to the card exactly once
  // however the menu was closed.
  function closeCardMenu(opts) {
    var st = menuState;
    if (!st) return;
    menuState = null;
    st.teardown.forEach(function (off) {
      off();
    });
    st.host.innerHTML = '';
    var restore = !(opts && opts.restoreFocus === false);
    if (restore && st.origin && document.contains(st.origin)) st.origin.focus();
  }

  function activateMenuItem(el) {
    if (!menuState || !el || isMenuItemDisabled(el)) return;
    var action = el.getAttribute('data-menu-action');
    var name = menuState.name;
    // Close first, so focus is back on the card before a dialog or a navigation
    // starts from it.
    closeCardMenu();
    runCardMenuAction(action, name);
  }

  function runCardMenuAction(action, name) {
    var agent = state.byName[name];
    if (!agent) return;
    var vm = viewFor(agent);
    switch (action) {
      case 'open':
        selectAgent(name, { openInspector: true });
        return;
      case 'open-full':
        window.location.href = '/agents/' + encodeURIComponent(name);
        return;
      case 'favorite':
        // One agent through the same endpoint the bulk bar uses, as a
        // one-element batch. Two clicks to favorite from the roster instead of
        // check-walk-confirm.
        announce(vm.favorite ? 'Unfavoriting…' : 'Favoriting…');
        submitBulkMetadata(
          { operation: 'set_favorite', agent_names: [name], favorite: !vm.favorite },
          null,
          null
        );
        return;
      case 'set-role':
        // The bulk role dialog, scoped to this one agent. Reusing it keeps one
        // role picker on the page rather than a second that can drift.
        state.checked.clear();
        state.checked.add(name);
        reflectCheckedInDom();
        updateBulkBar();
        openBulkTags('role');
        return;
      case 'assign':
        // Workspace membership is edited on the detail page, which is the
        // editor of record. The tab travels in the URL so the user lands on
        // the membership editor rather than the top of the page.
        window.location.href = '/agents/' + encodeURIComponent(name) + '?tab=workspaces';
        return;
      case 'give-task':
        giveTask(name, vm);
        return;
      case 'delete':
        // The existing confirmation flow, scoped to this agent, so a
        // context-menu delete is exactly as guarded as a bulk delete.
        state.checked.clear();
        state.checked.add(name);
        reflectCheckedInDom();
        updateBulkBar();
        openBulkDelete();
        return;
      default:
        // A workspace picked in Give work…'s chooser.
        if (action.indexOf(GIVE_TASK_IN) === 0) {
          var api = window.OriAgentGiveTask;
          var href = api ? api.newTaskHref(action.slice(GIVE_TASK_IN.length), name) : '';
          if (href) window.location.href = href;
        }
    }
  }

  var GIVE_TASK_IN = 'give-task-in:';

  // giveTask is Give work… (agents-hire-with-a-brief FR18): the agent's one
  // workspace opens with its task form and this agent chosen; with several,
  // the workspaces are offered in the card's own menu first; with none, the
  // Hire card opens for this agent's role, since work happens in a workspace.
  function giveTask(name, vm) {
    var api = window.OriAgentGiveTask;
    if (!api) return;
    var target = api.giveTaskTarget(name, vm.workspaces);
    if (target.kind === 'workspace') {
      window.location.href = target.href;
      return;
    }
    if (target.kind === 'choose') {
      var card =
        els.list && els.list.querySelector('.roster-card[data-name="' + CSS.escape(name) + '"]');
      if (!card) return;
      var rect = card.getBoundingClientRect();
      openCardMenu(card, { x: rect.left + 12, y: rect.top + rect.height - 8 }, null, {
        label: 'Give ' + name + ' a ticket in',
        items: target.workspaces.map(function (ws) {
          return { label: ws.name, action: GIVE_TASK_IN + ws.slug };
        })
      });
      return;
    }
    if (typeof window.showAddAgentModal !== 'function') return;
    window.showAddAgentModal({
      onCreated: function (created) {
        reloadThenSelect(created && created.name);
      },
      hire: {
        assistant: assistant.known ? assistant.state : undefined,
        prefill: { role: vm.role, note: target.note },
        takenNames: function () {
          return state.agents.map(function (a) {
            return a.name;
          });
        }
      }
    });
  }

  function handleMenuKey(e) {
    if (!menuState) return;
    var handled = true;
    switch (e.key) {
      case 'ArrowDown':
        focusMenuItem(nextEnabledIndex(menuState.index, 1));
        break;
      case 'ArrowUp':
        focusMenuItem(nextEnabledIndex(menuState.index, -1));
        break;
      case 'Home':
        focusMenuItem(firstEnabledIndex(1));
        break;
      case 'End':
        focusMenuItem(firstEnabledIndex(-1));
        break;
      case 'Enter':
      case ' ':
      case 'Spacebar':
        activateMenuItem(menuState.items[menuState.index]);
        break;
      case 'Escape':
      case 'Tab':
        closeCardMenu();
        break;
      default:
        handled = false;
    }
    // Enter and Space are prevented too: a <button> would otherwise synthesize
    // a click and run the action a second time.
    if (handled) e.preventDefault();
  }

  function bindMenuInteractions() {
    var st = menuState;
    st.items.forEach(function (el) {
      el.addEventListener('click', function (event) {
        event.preventDefault();
        activateMenuItem(el);
      });
    });
    listenWhileMenuOpen(st.menu, 'keydown', handleMenuKey);

    // The gesture that opened this menu is STILL PROPAGATING while these
    // listeners are added. A listener attached to a node the event has not
    // reached yet is called for that same event, so without the identity guard
    // the menu would dismiss itself on the way up to the document — opening and
    // closing in one gesture. This is the failure the map hit first; it is
    // guarded the same way here rather than by a setTimeout, which would leave
    // a window in which an outside click does nothing.
    var openEvent = st.openEvent;
    listenWhileMenuOpen(document, 'mousedown', function (event) {
      if (event === openEvent) return;
      if (insideOpenMenu(event.target)) return;
      closeCardMenu();
    });
    listenWhileMenuOpen(document, 'contextmenu', function (event) {
      if (event === openEvent) return;
      if (insideOpenMenu(event.target)) return;
      closeCardMenu();
    });
    listenWhileMenuOpen(document, 'keydown', function (event) {
      if (event === openEvent) return;
      if (event.key !== 'Escape') return;
      closeCardMenu();
    });
    listenWhileMenuOpen(window, 'resize', function () {
      closeCardMenu();
    });
    // Scrolling would strand the menu away from the card it belongs to.
    listenWhileMenuOpen(window, 'scroll', function () {
      closeCardMenu();
    });
  }

  // custom, when set ({items, label}), replaces the card's own items: Give a
  // task…'s workspace chooser opens in the same place with the same keys.
  function openCardMenu(card, at, event, custom) {
    closeCardMenu({ restoreFocus: false });
    if (!els.menuHost || !card) return false;
    var name = card.dataset.name;
    var agent = state.byName[name];
    if (!agent) return false;
    var vm = viewFor(agent);

    els.menuHost.innerHTML = custom
      ? menuHTML(custom.items, custom.label)
      : menuHTML(cardMenuItems(vm), 'Actions for ' + vm.name);
    var menu = els.menuHost.querySelector('[data-roster-menu]');
    if (!menu) {
      els.menuHost.innerHTML = '';
      return false;
    }
    menuState = {
      host: els.menuHost,
      menu: menu,
      items: menuItemElements(menu),
      index: 0,
      name: name,
      origin: card.querySelector('.roster-card__open'),
      openEvent: event || null,
      teardown: []
    };
    var placed = menuPosition(at, measureMenu(menu), menuViewport());
    menu.style.left = placed.left + 'px';
    menu.style.top = placed.top + 'px';
    bindMenuInteractions();
    focusMenuItem(firstEnabledIndex(1));
    return true;
  }

  function onCardContextMenu(e) {
    var card = e.target.closest('.roster-card');
    if (!card) return;
    e.preventDefault();
    openCardMenu(card, { x: e.clientX, y: e.clientY }, e);
  }

  // Keyboard users get the same menu from the same place: the ContextMenu key,
  // or Shift+F10, anchored to the card rather than to a cursor that does not
  // exist (FR-34/FR-87).
  function onCardMenuKey(e) {
    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
    var card = e.target.closest('.roster-card');
    if (!card) return;
    e.preventDefault();
    var rect = card.getBoundingClientRect();
    openCardMenu(card, { x: rect.left + 12, y: rect.top + rect.height - 8 }, e);
  }

  // Long press opens the same menu where there is no right-click (FR-37).
  // Cancelled by movement, so a scroll started on a card is still a scroll.
  function onCardTouchStart(e) {
    var card = e.target.closest('.roster-card');
    if (!card || !e.touches || e.touches.length !== 1) return;
    var touch = e.touches[0];
    cancelLongPress();
    longPress = {
      card: card,
      x: touch.clientX,
      y: touch.clientY,
      timer: window.setTimeout(function () {
        longPress = null;
        openCardMenu(card, { x: touch.clientX, y: touch.clientY }, null);
      }, LONG_PRESS_MS)
    };
  }

  function onCardTouchMove(e) {
    if (!longPress || !e.touches || !e.touches.length) return;
    var t = e.touches[0];
    if (
      Math.abs(t.clientX - longPress.x) > LONG_PRESS_SLOP ||
      Math.abs(t.clientY - longPress.y) > LONG_PRESS_SLOP
    ) {
      cancelLongPress();
    }
  }

  function cancelLongPress() {
    if (!longPress) return;
    window.clearTimeout(longPress.timer);
    longPress = null;
  }

  // Move keyboard focus to the open button of the card at RENDER index i.
  //
  // Addressed by index rather than by name: under Workspace grouping the same
  // agent can be on screen several times, and looking the card up by name would
  // always return the first one, so arrow-key navigation would stick at the
  // first section instead of walking through them.
  function focusRow(i) {
    var card = els.list.querySelector('.roster-card[data-index="' + i + '"]');
    if (!card) return;
    var open = card.querySelector('.roster-card__open');
    if (open) open.focus();
    if (card.scrollIntoView) card.scrollIntoView({ block: 'nearest' });
  }

  /* ---- bulk selection ------------------------------------------------------ */

  function setChecked(name, on) {
    if (!name) return;
    if (on) state.checked.add(name);
    else state.checked.delete(name);
  }

  // Check every agent actually on screen — and only those, never agents hidden
  // by the active filters (PRD FR7) or sitting inside a collapsed section
  // (PRD FR-30).
  //
  // `rendered` rather than `filtered` is what makes the collapsed case right:
  // a collapsed section contributes no cards, so its agents are not selected by
  // a control labelled "Select visible".
  function selectAllVisible() {
    state.rendered.forEach(function (a) {
      // A workspace's own agent has no checkbox, so it is never selected.
      if (isSelectable(a)) state.checked.add(a.name);
    });
    reflectCheckedInDom();
    updateBulkBar();
    announce(state.checked.size + ' agent' + (state.checked.size === 1 ? '' : 's') + ' selected.');
  }

  function clearSelection(focusControl) {
    state.checked.clear();
    state.rangeAnchor = -1;
    reflectCheckedInDom();
    updateBulkBar();
    announce('Selection cleared.');
    if (focusControl && els.selectAll) els.selectAll.focus();
  }

  // Select the contiguous range between the anchor and index i in RENDER order,
  // adding every card in between to the checked set.
  //
  // Render order, so a range drawn across a section boundary selects what the
  // user actually dragged over rather than a different run of the flat filtered
  // list (PRD FR-30). Selection is keyed by name, so a multi-workspace agent
  // caught once is checked in every section it appears in (PRD FR-31).
  function rangeSelectTo(i) {
    var anchor = state.rangeAnchor;
    if (anchor < 0 || anchor >= state.rendered.length) anchor = i;
    var lo = Math.min(anchor, i);
    var hi = Math.max(anchor, i);
    for (var k = lo; k <= hi; k++) {
      var a = state.rendered[k];
      if (a && isSelectable(a)) state.checked.add(a.name);
    }
    state.rangeAnchor = i;
    reflectCheckedInDom();
    updateBulkBar();
  }

  // Sync checkbox + card classes to the checked set without a full re-render.
  function reflectCheckedInDom() {
    els.list.querySelectorAll('.roster-card').forEach(function (card) {
      var on = state.checked.has(card.dataset.name);
      var box = card.querySelector('.roster-card__check');
      if (box) box.checked = on;
      card.classList.toggle('is-checked', on);
    });
  }

  // Count checked agents that are not in the current filtered result set, so the
  // action bar can disclose "N selected · M hidden by filters" (PRD FR9).
  function hiddenCheckedCount() {
    if (state.checked.size === 0) return 0;
    var visible = {};
    state.filtered.forEach(function (a) {
      visible[a.name] = true;
    });
    var hidden = 0;
    state.checked.forEach(function (name) {
      if (!visible[name]) hidden++;
    });
    return hidden;
  }

  function updateBulkBar() {
    var total = state.checked.size;
    if (els.clearSelection) els.clearSelection.hidden = total === 0;
    // Once anything is checked the page is in selection mode, and every card
    // shows its checkbox again rather than only the one under the pointer.
    if (els.list) els.list.classList.toggle('is-selecting', total > 0);
    if (!els.bulkBar) return;
    if (total === 0) {
      els.bulkBar.hidden = true;
      els.bulkCount.textContent = '';
      return;
    }
    els.bulkBar.hidden = false;
    var hidden = hiddenCheckedCount();
    var label = total + ' selected';
    if (hidden > 0) label += ' · ' + hidden + ' hidden by filters';
    els.bulkCount.textContent = label;
  }

  function announce(msg) {
    if (els.bulkLive) els.bulkLive.textContent = msg;
  }

  /* ---- bulk delete --------------------------------------------------------- */

  // Advisory client-side eligibility. The server re-checks and is authoritative
  // (PRD FR40); this only drives the preview grouping and the eligible count.
  function deleteEligibility(agent) {
    if (!agent) return { eligible: false, reason: 'Agent not found.' };
    if (isUnreadable(agent)) {
      return { eligible: false, reason: 'Its file could not be read; fix it outside Ori.' };
    }
    if (isWorkspaceOwned(agent)) {
      return {
        eligible: false,
        reason: 'Belongs to ' + (window.AgentOrigin.workspaceName(agent) || 'a workspace') + '.'
      };
    }
    if (isPermanent(agent)) {
      var role = String(agent.role || '').toLowerCase();
      var source = String(agent.source || '').toLowerCase();
      if (source === 'cli' || role === 'cli_agent')
        return { eligible: false, reason: 'Built-in CLI agent.' };
      return { eligible: false, reason: 'System assistant.' };
    }
    if ((agent.workspace_count || 0) > 0) {
      return {
        eligible: false,
        reason:
          'Attached to ' +
          agent.workspace_count +
          ' workspace' +
          (agent.workspace_count === 1 ? '' : 's') +
          '.'
      };
    }
    return { eligible: true, reason: '' };
  }

  function rememberCollectionDialog(dialog, opener) {
    collectionDialogOpeners.set(dialog, opener || document.activeElement);
  }

  function restoreCollectionDialog(dialog, fallback, preferStable) {
    var opener = collectionDialogOpeners.get(dialog);
    collectionDialogOpeners.delete(dialog);
    var target =
      !preferStable &&
      opener &&
      opener !== document.body &&
      document.contains(opener) &&
      !opener.disabled &&
      opener.getClientRects().length
        ? opener
        : fallback;
    if (target) target.focus({ preventScroll: true });
  }

  function openBulkDelete(event) {
    if (state.checked.size === 0) return;
    rememberCollectionDialog(els.bulkDeleteDialog, event && event.currentTarget);
    // Deleting the focused agent will replace the stage; guard unsaved edits
    // before we commit to the flow (PRD FR15).
    var names = Array.from(state.checked);
    var eligible = [];
    var skipped = [];
    names.forEach(function (name) {
      var agent = state.byName[name];
      var e = deleteEligibility(agent);
      (e.eligible ? eligible : skipped).push({ name: name, reason: e.reason });
    });

    var body = '';
    body += deleteGroupHTML('To delete', eligible, true);
    if (skipped.length) body += deleteGroupHTML('Will be skipped', skipped, false);
    if (eligible.length === 0) {
      body += '<p class="bulk-dialog__none">None of the selected agents can be deleted.</p>';
    }
    els.bulkDeleteBody.innerHTML = body;

    els.bulkDeleteConfirm.disabled = eligible.length === 0;
    els.bulkDeleteConfirm.textContent = eligible.length
      ? 'Delete ' + eligible.length + ' agent' + (eligible.length === 1 ? '' : 's')
      : 'Delete';
    // Stash the authoritative-request payload: send ALL checked names so the
    // server returns a result per agent and eligibility changes are caught.
    els.bulkDeleteConfirm.dataset.names = JSON.stringify(names);
    els.bulkDeleteConfirm.dataset.eligible = String(eligible.length);

    if (typeof els.bulkDeleteDialog.showModal === 'function') els.bulkDeleteDialog.showModal();
    else els.bulkDeleteDialog.setAttribute('open', '');
  }

  function deleteGroupHTML(title, rows, danger) {
    if (!rows.length) return '';
    var items = rows
      .map(function (r) {
        var agent = state.byName[r.name];
        var reason = r.reason
          ? '<span class="bulk-dialog__reason">' + esc(r.reason) + '</span>'
          : '';
        var wsLink = '';
        if (agent && Array.isArray(agent.workspaces) && agent.workspaces.length) {
          var ws = agent.workspaces[0];
          if (ws && ws.folder_slug)
            wsLink =
              ' <a class="bulk-dialog__wslink" href="/workspaces/' +
              encodeURIComponent(ws.folder_slug) +
              '">' +
              esc(ws.name || 'workspace') +
              '</a>';
        }
        return (
          '<li><span class="bulk-dialog__agent">' +
          esc(r.name) +
          '</span>' +
          reason +
          wsLink +
          '</li>'
        );
      })
      .join('');
    return (
      '<div class="bulk-dialog__group' +
      (danger ? ' is-danger' : '') +
      '">' +
      '<h3 class="bulk-dialog__grouptitle">' +
      esc(title) +
      ' (' +
      rows.length +
      ')</h3>' +
      '<ul class="bulk-dialog__grouplist">' +
      items +
      '</ul></div>'
    );
  }

  function closeBulkDelete(preferStable) {
    if (els.bulkDeleteDialog.open && typeof els.bulkDeleteDialog.close === 'function')
      els.bulkDeleteDialog.close();
    else els.bulkDeleteDialog.removeAttribute('open');
    // Cancellation returns to the invoker; successful deletion may remove it.
    restoreCollectionDialog(els.bulkDeleteDialog, els.selectAll, preferStable);
  }

  function runBulkDelete() {
    var btn = els.bulkDeleteConfirm;
    if (btn.disabled || btn.dataset.busy === '1') return; // prevent double submit
    var names;
    try {
      names = JSON.parse(btn.dataset.names || '[]');
    } catch (e) {
      names = [];
    }
    if (!names.length) {
      closeBulkDelete();
      return;
    }

    btn.dataset.busy = '1';
    btn.disabled = true;
    var restoreLabel = btn.textContent;
    btn.textContent = 'Deleting…';
    announce('Deleting agents…');

    fetch('/api/agents/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'delete', agent_names: names })
    })
      .then(function (r) {
        return r
          .json()
          .catch(function () {
            return null;
          })
          .then(function (d) {
            return { status: r.status, data: d };
          });
      })
      .then(function (res) {
        btn.dataset.busy = '';
        btn.textContent = restoreLabel;
        if (
          res.status < 200 ||
          res.status >= 300 ||
          !res.data ||
          !Array.isArray(res.data.results)
        ) {
          // Do NOT claim any deletion happened on a malformed/error response.
          announce('Bulk delete failed.');
          els.bulkDeleteBody.insertAdjacentHTML(
            'afterbegin',
            '<p class="bulk-dialog__error" role="alert">Delete failed (' +
              res.status +
              '). No agents were changed.</p>'
          );
          btn.disabled = false;
          return;
        }
        applyBulkDeleteResults(res.data);
      })
      .catch(function (err) {
        btn.dataset.busy = '';
        btn.disabled = false;
        btn.textContent = restoreLabel;
        announce('Network error — no agents deleted.');
        els.bulkDeleteBody.insertAdjacentHTML(
          'afterbegin',
          '<p class="bulk-dialog__error" role="alert">Network error — no agents were deleted.</p>'
        );
        console.error('[roster] bulk delete failed', err);
      });
  }

  function applyBulkDeleteResults(payload) {
    var results = payload.results || [];
    var summary = payload.summary || {};

    // Drop successfully deleted agents from the checked set; skipped/failed stay
    // checked and inspectable (PRD FR44).
    var focusedDeleted = false;
    results.forEach(function (r) {
      if (r.status === 'succeeded') {
        state.checked.delete(r.name);
        if (r.name === state.selected) focusedDeleted = true;
      }
    });

    closeBulkDelete(true);
    renderBulkResult(summary, results);

    // Reload from the server (authoritative): deleted agents vanish, skipped
    // survive and remain checked via pruneChecked. Keep the focused agent when
    // it survived; otherwise fall back predictably.
    reloadThenSelect(focusedDeleted ? null : state.selected);

    var msg = (summary.succeeded || 0) + ' deleted';
    if (summary.skipped) msg += ', ' + summary.skipped + ' skipped';
    if (summary.failed) msg += ', ' + summary.failed + ' failed';
    announce(msg + '.');
  }

  function renderBulkResult(summary, results) {
    if (!els.bulkResult) return;
    var parts = [];
    parts.push((summary.requested || results.length) + ' requested');
    parts.push((summary.succeeded || 0) + ' deleted');
    if (summary.skipped) parts.push(summary.skipped + ' skipped');
    if (summary.failed) parts.push(summary.failed + ' failed');
    els.bulkResultSummary.textContent = parts.join(' · ');

    // List only non-success results — those are the ones worth inspecting.
    var rows = results
      .filter(function (r) {
        return r.status !== 'succeeded';
      })
      .map(function (r) {
        var reason = r.message ? esc(r.message) : esc(r.reason_code || r.status);
        return (
          '<li class="bulk-result__item is-' +
          esc(r.status) +
          '">' +
          '<span class="bulk-result__name">' +
          esc(r.name) +
          '</span>' +
          '<span class="bulk-result__reason">' +
          reason +
          '</span></li>'
        );
      })
      .join('');
    els.bulkResultList.innerHTML = rows;
    els.bulkResult.hidden = false;
  }

  function dismissBulkResult() {
    if (!els.bulkResult) return;
    els.bulkResult.hidden = true;
    els.bulkResultList.innerHTML = '';
    els.bulkResultSummary.textContent = '';
    if (els.selectAll) els.selectAll.focus();
  }

  /* ---- bulk tags + favorite ------------------------------------------------ */

  var bulkTagsInput = null; // active OriTagInput instance for the add flow

  // Reused for tags AND bulk role assignment (PRD FR9, Group 5.4): the dialog
  // is a generic "bulk edit" shell keyed by dlg.dataset.mode.
  function openBulkTags(mode, opener) {
    if (state.checked.size === 0) return;
    var dlg = els.bulkTagsDialog;
    rememberCollectionDialog(dlg, opener);
    dlg.dataset.mode = mode;
    var titles = { add: 'Add tags', remove: 'Remove tags', role: 'Set role' };
    els.bulkTagsTitle.textContent = titles[mode] || '';
    els.bulkTagsConfirm.disabled = false;
    els.bulkTagsConfirm.textContent = mode === 'role' ? 'Set role' : titles[mode];
    bulkTagsInput = null;

    if (mode === 'role') {
      var roleOrder = (window.RoleCatalog && window.RoleCatalog.orderedRoles) || [];
      var options = roleOrder
        .map(function (slug) {
          return '<option value="' + esc(slug) + '">' + esc(roleLabel(slug)) + '</option>';
        })
        .join('');
      options += '<option value="general">' + esc(roleLabel('general')) + '</option>';
      els.bulkTagsBody.innerHTML =
        '<p class="bulk-dialog__lead">Assign one role to every selected agent. Metadata only — model, prompt, and skills are unchanged.</p>' +
        '<label class="bulk-dialog__field"><span class="visually-hidden">Role</span>' +
        '<select id="bulkRoleSelect" class="form-select bulk-dialog__text">' +
        options +
        '</select></label>';
      if (typeof dlg.showModal === 'function') dlg.showModal();
      else dlg.setAttribute('open', '');
      return;
    }

    if (mode === 'add') {
      els.bulkTagsBody.innerHTML =
        '<p class="bulk-dialog__lead">Tags are added to every eligible selected agent; existing tags are kept.</p>' +
        '<div id="bulkTagsInputHost"></div>';
      var host = document.getElementById('bulkTagsInputHost');
      if (window.OriTagInput && host) {
        bulkTagsInput = window.OriTagInput.createTagInput({
          container: host,
          placeholder: 'Add tag…'
        });
      } else if (host) {
        host.innerHTML =
          '<input id="bulkTagsText" type="text" class="form-control bulk-dialog__text" placeholder="tag1, tag2">';
      }
    } else {
      // Remove: offer the union of tags across the checked set as a checklist so
      // the user picks from values that actually exist (PRD FR27).
      var union = tagsUnion(Array.from(state.checked));
      if (union.length === 0) {
        els.bulkTagsBody.innerHTML =
          '<p class="bulk-dialog__none">The selected agents have no tags to remove.</p>';
        els.bulkTagsConfirm.disabled = true;
      } else {
        els.bulkTagsBody.innerHTML =
          '<p class="bulk-dialog__lead">Remove these tags from every selected agent that has them.</p>' +
          '<div class="bulk-tags-checklist">' +
          union
            .map(function (t) {
              return (
                '<label class="bulk-tags-checklist__item"><input type="checkbox" value="' +
                esc(t) +
                '"> ' +
                esc(t) +
                '</label>'
              );
            })
            .join('') +
          '</div>';
      }
    }
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  }

  function closeBulkTags() {
    var dlg = els.bulkTagsDialog;
    if (dlg.open && typeof dlg.close === 'function') dlg.close();
    else dlg.removeAttribute('open');
    bulkTagsInput = null;
    restoreCollectionDialog(dlg, els.selectAll);
  }

  // Union of tags across the given agents (case-insensitive, original casing).
  function tagsUnion(names) {
    var seen = {};
    var out = [];
    names.forEach(function (name) {
      var a = state.byName[name];
      var tags = (a && a.metadata && a.metadata.tags) || [];
      tags.forEach(function (t) {
        var key = String(t).toLowerCase();
        if (!seen[key]) {
          seen[key] = true;
          out.push(t);
        }
      });
    });
    out.sort(function (a, b) {
      return String(a).localeCompare(String(b));
    });
    return out;
  }

  function runBulkTags() {
    var btn = els.bulkTagsConfirm;
    if (btn.disabled || btn.dataset.busy === '1') return;
    var mode = els.bulkTagsDialog.dataset.mode;

    if (mode === 'role') {
      var roleSel = document.getElementById('bulkRoleSelect');
      var role = roleSel ? roleSel.value : '';
      if (!role) return;
      btn.dataset.busy = '1';
      btn.disabled = true;
      var restoreRole = btn.textContent;
      btn.textContent = 'Working…';
      submitBulkMetadata(
        { operation: 'set_role', agent_names: Array.from(state.checked), role: role },
        function () {
          btn.dataset.busy = '';
          btn.disabled = false;
          btn.textContent = restoreRole;
        },
        closeBulkTags
      );
      return;
    }

    var tags = [];
    if (mode === 'add') {
      if (bulkTagsInput) tags = bulkTagsInput.getTags();
      else {
        var txt = document.getElementById('bulkTagsText');
        tags = txt ? txt.value.split(',') : [];
      }
    } else {
      els.bulkTagsBody.querySelectorAll('input[type="checkbox"]:checked').forEach(function (c) {
        tags.push(c.value);
      });
    }
    tags = tags
      .map(function (t) {
        return String(t).trim();
      })
      .filter(Boolean);
    if (tags.length === 0) {
      els.bulkTagsBody.insertAdjacentHTML(
        'afterbegin',
        '<p class="bulk-dialog__error" role="alert">Enter at least one tag.</p>'
      );
      return;
    }
    var op = mode === 'add' ? 'add_tags' : 'remove_tags';
    btn.dataset.busy = '1';
    btn.disabled = true;
    var restore = btn.textContent;
    btn.textContent = 'Working…';
    submitBulkMetadata(
      { operation: op, agent_names: Array.from(state.checked), tags: tags },
      function () {
        btn.dataset.busy = '';
        btn.disabled = false;
        btn.textContent = restore;
      },
      closeBulkTags
    );
  }

  function runBulkFavorite(favorite) {
    if (state.checked.size === 0) return;
    var btns = [els.bulkFavorite, els.bulkUnfavorite];
    btns.forEach(function (b) {
      b.disabled = true;
    });
    announce(favorite ? 'Favoriting…' : 'Unfavoriting…');
    submitBulkMetadata(
      { operation: 'set_favorite', agent_names: Array.from(state.checked), favorite: favorite },
      function () {
        btns.forEach(function (b) {
          b.disabled = false;
        });
      },
      null
    );
  }

  // Shared bulk-metadata POST with shared-definition confirmation retry. `always`
  // runs on completion; `onDone` (optional) runs only on a successful response
  // (e.g. to close a dialog).
  function submitBulkMetadata(payload, always, onDone) {
    fetch('/api/agents/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(function (r) {
        return r
          .json()
          .catch(function () {
            return null;
          })
          .then(function (d) {
            return { status: r.status, data: d };
          });
      })
      .then(function (res) {
        if (always) always();
        if (
          res.status < 200 ||
          res.status >= 300 ||
          !res.data ||
          !Array.isArray(res.data.results)
        ) {
          announce('Bulk update failed.');
          return;
        }
        var results = res.data.results;
        // Any agent needing shared-definition confirmation → ask once, resend
        // with confirm_shared_edit for the whole batch (PRD FR31).
        var needsConfirm = results.some(function (r) {
          return r.reason_code === 'shared_edit_requires_confirmation';
        });
        if (needsConfirm && !payload.confirm_shared_edit) {
          var n = results.filter(function (r) {
            return r.reason_code === 'shared_edit_requires_confirmation';
          }).length;
          if (
            window.confirm(
              n +
                ' selected agent(s) are attached to multiple workspaces. This change affects all of them. Apply it?'
            )
          ) {
            submitBulkMetadata(
              Object.assign({}, payload, { confirm_shared_edit: true }),
              always,
              onDone
            );
            return;
          }
        }
        if (onDone) onDone();
        renderBulkMetadataResult(res.data);
        // Refresh roster data so cards/overview/filters reflect the change,
        // keeping the focused agent and (via pruneChecked) the checked set.
        reloadThenSelect(state.selected);
      })
      .catch(function (err) {
        if (always) always();
        announce('Network error — no changes applied.');
        console.error('[roster] bulk metadata failed', err);
      });
  }

  function renderBulkMetadataResult(payload) {
    var summary = payload.summary || {};
    var results = payload.results || [];
    if (!els.bulkResult) return;
    var parts = [];
    parts.push((summary.requested || results.length) + ' requested');
    parts.push((summary.succeeded || 0) + ' updated');
    if (summary.skipped) parts.push(summary.skipped + ' skipped');
    if (summary.failed) parts.push(summary.failed + ' failed');
    els.bulkResultSummary.textContent = parts.join(' · ');
    var rows = results
      .filter(function (r) {
        return r.status !== 'succeeded';
      })
      .map(function (r) {
        var reason = r.message ? esc(r.message) : esc(r.reason_code || r.status);
        return (
          '<li class="bulk-result__item is-' +
          esc(r.status) +
          '">' +
          '<span class="bulk-result__name">' +
          esc(r.name) +
          '</span>' +
          '<span class="bulk-result__reason">' +
          reason +
          '</span></li>'
        );
      })
      .join('');
    els.bulkResultList.innerHTML = rows;
    els.bulkResult.hidden = false;
    var msg = (summary.succeeded || 0) + ' updated';
    if (summary.skipped) msg += ', ' + summary.skipped + ' skipped';
    announce(msg + '.');
  }

  /* ---- give faces ------------------------------------------------------------ */

  // Agents created by a template, a setup journey, or the API arrive without an
  // appearance choice and wear the generated monogram. This offers them the same
  // role-matched character a create form now suggests — as an offer. Appearance
  // stays the user's: nothing is written until the dialog is confirmed, every
  // row can be unchecked, and "Not now" is remembered.

  var FACES_DISMISSED_KEY = 'ori.roster.facesDismissed';

  // "No face yet" means the default monogram with no sign it was chosen. A
  // saved colour, character, or upload says the user has been to the editor and
  // decided — and Generated is a real choice (FR-5), so those are left alone
  // even though they render a monogram too. Built-ins have no editable
  // definition, so they are never offered one.
  function isFaceless(agent) {
    if (!agent || isPermanent(agent)) return false;
    // A workspace's own agent is edited in that workspace, not from here.
    if (isWorkspaceOwned(agent)) return false;
    var appearance = normalizeAppearance(agent.appearance);
    if (appearance.mode !== window.AgentAvatar.MODES.GENERATED) return false;
    return !appearance.generated.color && !appearance.character && !appearance.uploaded;
  }

  function facelessAgents() {
    return state.agents.filter(isFaceless).sort(function (a, b) {
      return String(a.name).localeCompare(String(b.name));
    });
  }

  function loadFacesDismissed() {
    try {
      var parsed = JSON.parse(window.localStorage.getItem(FACES_DISMISSED_KEY) || '[]');
      return new Set(Array.isArray(parsed) ? parsed : []);
    } catch (err) {
      return new Set();
    }
  }

  // The offer returns only for agents it has not been declined for, so adding a
  // workspace from a blueprint next week brings it back for those new agents
  // without re-asking about the ones already answered.
  function renderFacesPrompt() {
    if (!els.faces) return;
    var catalog = window.CharacterCatalog;
    var ready =
      !!catalog && typeof catalog.recommend === 'function' && catalog.working().length > 0;
    var faceless = ready ? facelessAgents() : [];
    var dismissed = loadFacesDismissed();
    var unanswered = faceless.filter(function (agent) {
      return !dismissed.has(agent.name);
    });
    if (unanswered.length === 0) {
      els.faces.hidden = true;
      return;
    }
    var one = faceless.length === 1;
    els.facesCopy.textContent = one
      ? '1 agent has no face yet.'
      : faceless.length + ' agents have no face yet.';
    els.facesGive.textContent = one ? 'Give it a face' : 'Give them faces';
    els.faces.hidden = false;
  }

  function dismissFacesPrompt() {
    var dismissed = loadFacesDismissed();
    facelessAgents().forEach(function (agent) {
      dismissed.add(agent.name);
    });
    try {
      window.localStorage.setItem(FACES_DISMISSED_KEY, JSON.stringify([...dismissed]));
    } catch (err) {
      /* nothing to remember it with; it is dismissed for this visit */
    }
    els.faces.hidden = true;
    if (els.selectAll) els.selectAll.focus();
  }

  // Who would get which character. Each proposal is added to the "taken" list
  // before the next is made, which is what spreads a roster across the catalog
  // instead of handing every Commander the same face.
  function facePlan() {
    var catalog = window.CharacterCatalog;
    var taken = takenCharacterIds();
    var plan = [];
    facelessAgents().forEach(function (agent) {
      var id = catalog.recommend(taken, agent.role || '');
      var character = id ? catalog.get(id) : null;
      if (!character) return;
      taken.push(id);
      plan.push({ agent: agent, character: character });
    });
    return plan;
  }

  function faceRowHTML(entry) {
    var agent = entry.agent;
    var character = entry.character;
    var input = avatarInput(agent);
    var before = window.AgentAvatar.markup(input, { className: 'faces-row__portrait', size: 40 });
    var proposed = Object.assign({}, input, {
      appearance: {
        mode: window.AgentAvatar.MODES.CHARACTER,
        generated: {},
        character: { catalog_id: character.id, catalog_version: 0 }
      },
      character: character
    });
    var after = window.AgentAvatar.markup(proposed, { className: 'faces-row__portrait', size: 40 });
    return (
      '<li class="faces-row"><label class="faces-row__label">' +
      '<input type="checkbox" class="faces-row__check" checked data-face-name="' +
      esc(agent.name) +
      '" data-face-character="' +
      esc(character.id) +
      '">' +
      '<span class="faces-row__swap" aria-hidden="true">' +
      before +
      '<span class="faces-row__arrow">→</span>' +
      after +
      '</span>' +
      '<span class="faces-row__copy"><strong>' +
      esc(agent.name) +
      '</strong><span>' +
      esc(viewFor(agent).roleLabel) +
      ' · ' +
      esc(character.name) +
      '</span></span>' +
      '</label></li>'
    );
  }

  function openFaces() {
    var plan = facePlan();
    if (plan.length === 0) return;
    els.facesBody.innerHTML = '<ul class="faces-list">' + plan.map(faceRowHTML).join('') + '</ul>';
    reflectFacesConfirm();
    if (typeof els.facesDialog.showModal === 'function') els.facesDialog.showModal();
    else els.facesDialog.setAttribute('open', '');
  }

  function checkedFaceRows() {
    return Array.prototype.slice.call(els.facesBody.querySelectorAll('.faces-row__check:checked'));
  }

  function reflectFacesConfirm() {
    var n = checkedFaceRows().length;
    els.facesConfirm.disabled = n === 0;
    els.facesConfirm.textContent =
      n === 0 ? 'Give faces' : n === 1 ? 'Give 1 agent a face' : 'Give ' + n + ' agents a face';
  }

  function closeFaces() {
    if (els.facesDialog.open && typeof els.facesDialog.close === 'function')
      els.facesDialog.close();
    else els.facesDialog.removeAttribute('open');
    var back = els.faces && !els.faces.hidden ? els.facesGive : els.selectAll;
    if (back) back.focus();
  }

  // One PATCH per agent, in sequence. The count is small, the appearance
  // endpoint is per-agent, and running them one at a time means a failure names
  // exactly which agent it was rather than sinking the batch.
  //
  // confirm_shared_edit is sent because an appearance change applies wherever
  // the agent appears, and the server asks for that to be acknowledged; the
  // dialog's lead paragraph is where the user was told.
  function runFaces() {
    var btn = els.facesConfirm;
    if (btn.disabled || btn.dataset.busy === '1') return;
    var jobs = checkedFaceRows().map(function (input) {
      return { name: input.dataset.faceName, characterId: input.dataset.faceCharacter };
    });
    if (jobs.length === 0) return;
    btn.dataset.busy = '1';
    btn.disabled = true;
    btn.textContent = 'Giving faces…';

    var results = [];
    var chain = Promise.resolve();
    jobs.forEach(function (job) {
      chain = chain.then(function () {
        return fetch('/api/agents/' + encodeURIComponent(job.name), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            appearance: { mode: 'character', character: { catalog_id: job.characterId } },
            confirm_shared_edit: true
          })
        })
          .then(function (r) {
            if (r.ok) return { name: job.name, status: 'succeeded' };
            return r
              .json()
              .catch(function () {
                return {};
              })
              .then(function (d) {
                return {
                  name: job.name,
                  status: 'failed',
                  message: (d && d.message) || 'Could not be changed (' + r.status + ').'
                };
              });
          })
          .catch(function () {
            return { name: job.name, status: 'failed', message: 'Network error.' };
          })
          .then(function (result) {
            results.push(result);
          });
      });
    });

    chain.then(function () {
      btn.dataset.busy = '';
      closeFaces();
      var succeeded = results.filter(function (r) {
        return r.status === 'succeeded';
      }).length;
      // The persistent result surface only when something went wrong; a clean
      // run is visible on every card and needs only the spoken confirmation.
      if (succeeded < results.length) {
        renderBulkMetadataResult({
          summary: {
            requested: results.length,
            succeeded: succeeded,
            failed: results.length - succeeded
          },
          results: results
        });
      } else {
        announce(
          succeeded === 1 ? '1 agent has a face now.' : succeeded + ' agents have faces now.'
        );
      }
      loadAgents();
    });
  }

  function onSearch() {
    state.query = els.search.value || '';
    applyFilterSort();
    syncUrl(state.selected, false);
  }
  function onSort() {
    state.sort = els.sort.value || 'name-asc';
    applyFilterSort();
    if (state.selected) highlightSelected();
    syncUrl(state.selected, false);
  }

  /* ---- misc helpers -------------------------------------------------------- */

  function val(id) {
    var el = document.getElementById(id);
    return el ? el.value : '';
  }

  function vital(label, value) {
    return '<span class="vital"><span>' + esc(label) + '</span><b>' + esc(value) + '</b></span>';
  }

  // Avatar sizes, in CSS pixels, for the three surfaces that render an identity.
  var AVATAR_SIZE = { card: 72, row: 54, hero: 88 };

  // Every avatar on this page goes through the shared Avatar Identity v1
  // renderer, so one input record always yields one identity treatment across
  // Gallery cards, List rows, and the Inspector hero (PRD FR66/FR69).
  function avatarMarkup(agent, className, id, size) {
    return window.AgentAvatar.markup(avatarInput(agent), {
      className: className,
      id: id,
      size: size || AVATAR_SIZE.card
    });
  }

  // avatarInput is the one place an agent becomes renderer input, so the card,
  // the row, and the Inspector hero cannot drift apart (FR-86).
  //
  // The catalog lookup is synchronous and returns null until the catalog
  // arrives, which the resolver treats as a missing character and falls back —
  // that is what keeps names and status rendering immediately rather than
  // waiting on portrait data (FR-103).
  function avatarInput(agent) {
    var vm = viewFor(agent);
    var entry = vm.roleEntry;
    return {
      name: vm.name,
      source: vm.source,
      role: vm.role,
      builtIn: vm.builtIn,
      roleAccent: entry ? entry.accent_color : '',
      roleEmblem: entry ? entry.emblem : '',
      appearance: vm.appearance,
      character:
        vm.characterId && window.CharacterCatalog
          ? window.CharacterCatalog.get(vm.characterId)
          : null
    };
  }

  // appearanceFor reports what an agent actually renders and why, so the
  // Inspector can describe the current source honestly and offer a re-selection
  // when a chosen character has gone missing (FR-84).
  function appearanceFor(agent) {
    return window.AgentAvatar.resolve(avatarInput(agent));
  }

  /* ---- Inspector Appearance section ------------------------------------------ */

  // normalizeAppearance turns whatever the API returned into the canonical
  // object the shared renderer expects, with an explicit Generated default.
  //
  // Defaulting to Generated rather than inferring from a populated field is the
  // whole point: it is the source that can always render, and inference is what
  // made switching feel destructive in the old model (FR-5/FR-13).
  function normalizeAppearance(raw) {
    var appearance = raw || {};
    var mode = String(appearance.mode || '').trim();
    var modes = window.AgentAvatar.MODES;
    if (mode !== modes.CHARACTER && mode !== modes.UPLOADED) mode = modes.GENERATED;
    var out = { mode: mode, generated: {} };
    var color = window.AgentAvatar.normalizeHex(
      (appearance.generated && appearance.generated.color) || ''
    );
    if (color) out.generated.color = color;
    var image = String((appearance.uploaded && appearance.uploaded.image) || '').trim();
    if (image) out.uploaded = { image: image };
    var catalogId = String((appearance.character && appearance.character.catalog_id) || '').trim();
    if (catalogId) {
      out.character = {
        catalog_id: catalogId,
        catalog_version: (appearance.character && appearance.character.catalog_version) || 0
      };
    }
    return out;
  }

  // The hero's character line. The agent's own name stays primary above it;
  // this is secondary descriptive copy, never the identity itself (FR-93).
  //
  // A chosen-but-unavailable character says so rather than going quiet, so a
  // withdrawn entry reads as a recoverable state instead of the agent having
  // silently lost its appearance (FR-84).
  function renderCharacterLabel(listItem) {
    var host = els.character;
    if (!host) return;

    var res = appearanceFor(listItem);
    var text = '';

    if (res.mode === window.AgentAvatar.MODES.CHARACTER && res.character) {
      text = 'Character art: ' + res.character.name;
      if (res.character.familyLabel) text += ' · ' + res.character.familyLabel;
    } else if (res.reason === window.AgentAvatar.REASONS.CHARACTER_MISSING) {
      text = 'Character art unavailable — showing the generated appearance';
    }

    host.textContent = text;
    host.hidden = text === '';
  }

  // Seed the colour control with the colour the agent already shows, so opening
  // the field does not silently propose a different one (FR-31).
  // "Permanent residency" agents: the built-in CLI agents (Claude Code, Codex,
  // Gemini CLI) and the Workspace Manager system assistant. They're always
  // available and the server won't delete them.
  //
  // The legacy names are still matched so an install that has not yet run the
  // startup rename migration still marks the agent as permanent rather than
  // offering a delete the server will refuse.
  // CLI agents have no saved definition, so the full page shows no settings
  // ownership view for them and nothing links to it.
  function isCLIAgent(agent) {
    var source = String((agent && agent.source) || '').toLowerCase();
    var role = String((agent && agent.role) || '').toLowerCase();
    return source === 'cli' || role === 'cli_agent';
  }

  // Built-in CLI agents are permanent. Nothing is permanent because of its
  // name: Ori's retired assistant is not listed at all, and an agent a person
  // named after it is theirs to edit or delete.
  function isPermanent(agent) {
    if (!agent) return false;
    var source = String(agent.source || '').toLowerCase();
    var role = String(agent.role || '').toLowerCase();
    return source === 'cli' || role === 'cli_agent';
  }

  function healthKind(agent) {
    var s = String((agent && agent.status) || 'idle').toLowerCase();
    if (s === 'active') return 'active';
    if (s === 'error') return 'error';
    if (s === 'disabled') return 'disabled';
    return 'idle';
  }

  function lastActive(agent) {
    var v = agent && agent.statistics && agent.statistics.last_active;
    var t = v ? Date.parse(v) : 0;
    return isNaN(t) ? 0 : t;
  }

  // Locale-aware relative "last active" so the Recently Active sort is legible
  // (PRD FR60). Returns '' when there's no usable timestamp. A zero/epoch value
  // (never active) is treated as missing rather than "55 years ago".
  var relTimeFmt =
    typeof Intl !== 'undefined' && Intl.RelativeTimeFormat
      ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
      : null;
  function lastActiveLabel(agent) {
    var t = lastActive(agent);
    if (!t) return '';
    var diffMs = t - Date.now();
    var absMin = Math.abs(diffMs) / 60000;
    if (absMin < 1) return 'Active now';
    if (!relTimeFmt) return '';
    var units = [
      ['year', 525600],
      ['month', 43200],
      ['week', 10080],
      ['day', 1440],
      ['hour', 60],
      ['minute', 1]
    ];
    for (var i = 0; i < units.length; i++) {
      var perUnit = units[i][1];
      if (absMin >= perUnit || units[i][0] === 'minute') {
        var value = Math.round(diffMs / 60000 / perUnit);
        return relTimeFmt.format(value, units[i][0]);
      }
    }
    return '';
  }

  // roleLabel wraps RoleCatalog.label with a fallback for the (brief) window
  // before role-catalog.js's fetch resolves, or if it failed to load.
  function roleLabel(role) {
    return window.RoleCatalog ? window.RoleCatalog.label(role) : titleCase(role || 'Unspecialized');
  }

  // Commander-slot label (PRD FR21/FR22): "Commander" when the entry-slot
  // holder's role is orchestrator, "Acting Commander" otherwise (e.g. a solo
  // Specialist holding the slot). Distinct from roleLabel, which names the
  // agent's own role rather than its Commander-slot status.
  function commanderSlotLabel(role) {
    return String(role || '')
      .trim()
      .toLowerCase() === 'orchestrator'
      ? 'Commander'
      : 'Acting Commander';
  }

  function titleCase(s) {
    s = String(s || '')
      .replace(/[_-]+/g, ' ')
      .trim();
    if (!s) return '';
    return s.replace(/\w\S*/g, function (w) {
      return w.charAt(0).toUpperCase() + w.slice(1);
    });
  }

  // Serialize search, sort, filters, focused agent, and active tab to the URL.
  // Checked-agent state is intentionally excluded (PRD FR77/FR80). `push` adds a
  // history entry (agent focus changes); everything else replaces in place.
  function syncUrl(name, push) {
    var params = new URLSearchParams();
    if (name) params.set('agent', name);
    if (state.query.trim()) params.set('q', state.query.trim());
    if (state.sort && state.sort !== 'name-asc') params.set('sort', state.sort);
    var tab = currentTab();
    if (tab && tab !== 'overview') params.set('tab', tab);
    var f = state.filters;
    // Gallery is the default, so only List is worth carrying in the URL.
    if (state.view && state.view !== 'gallery') params.set('view', state.view);
    // Likewise for grouping: 'none' is the default and stays out of the URL
    // (PRD FR-32).
    if (state.group && state.group !== 'none') params.set('group', state.group);
    if (f.role) params.set('role', f.role);
    if (f.source) params.set('source', f.source);
    if (f.assignment) params.set('assign', f.assignment);
    if (f.favorite) params.set('fav', '1');
    if (f.tag) params.append('tag', f.tag);
    if (f.workspace) params.set('ws', f.workspace);
    f.health.forEach(function (h) {
      params.append('health', h);
    });

    var qs = params.toString();
    var url = window.location.pathname + (qs ? '?' + qs : '');
    var stateObj = { agent: name };
    if (push) window.history.pushState(stateObj, '', url);
    else window.history.replaceState(stateObj, '', url);
  }

  // Read filter/search/sort/tab state from the URL into state (not the focused
  // agent — that is resolved separately against the loaded roster). Invalid or
  // unknown values are discarded safely (PRD FR79).
  function applyUrlToState() {
    var p = new URLSearchParams(window.location.search);
    state.query = p.get('q') || '';
    if (els.search) els.search.value = state.query;
    var sort = p.get('sort') || 'name-asc';
    var validSorts = {
      'name-asc': 1,
      'name-desc': 1,
      'level-desc': 1,
      'workspaces-desc': 1,
      'active-desc': 1
    };
    state.sort = validSorts[sort] ? sort : 'name-asc';
    if (els.sort) els.sort.value = state.sort;

    // An unknown view falls back to Gallery without disturbing anything else
    // (PRD FR11/FR33).
    state.view = VIEWS[p.get('view')] ? p.get('view') : 'gallery';
    reflectViewToggle();

    // Same rule for grouping: an unknown value is discarded rather than
    // rendering an empty roster.
    state.group = GROUPS[p.get('group')] ? p.get('group') : 'none';
    reflectGroupControl();

    var f = {
      health: new Set(),
      role: '',
      source: '',
      assignment: '',
      tag: '',
      workspace: '',
      favorite: false
    };
    var role = p.get('role');
    if (role) f.role = role;
    var source = p.get('source');
    if (source === 'user' || source === 'cli') f.source = source;
    var assign = p.get('assign');
    if (assign === 'library' || assign === 'assigned') f.assignment = assign;
    if (p.get('fav') === '1') f.favorite = true;
    var tag = p.get('tag');
    if (tag) f.tag = tag;
    // Validated against real membership in populateWorkspaceFilter(), which
    // runs after the roster loads.
    var ws = p.get('ws');
    if (ws) f.workspace = ws;
    p.getAll('health').forEach(function (h) {
      if (h === 'needs' || h === 'ready' || h === 'disabled') f.health.add(h);
    });
    state.filters = f;
    reflectFiltersInControls();

    // Captured now, not re-read later: the selectAgent() call that follows
    // (restoreSelection() or a popstate handler) runs syncUrl() before
    // renderStage() has reset the active tab, so it can replaceState() a URL
    // with the tab param already stripped. restoreTabFromUrl() must work from
    // this snapshot instead of window.location.search (FR32/FR34/FR56).
    state.pendingUrlTab = p.get('tab');
  }

  // Push current filter state onto the controls (after a URL restore / popstate).
  function reflectFiltersInControls() {
    var f = state.filters;
    if (els.filterRole) els.filterRole.value = f.role;
    if (els.filterSource) els.filterSource.value = f.source;
    if (els.filterAssignment) els.filterAssignment.value = f.assignment;
    if (els.filterTag) els.filterTag.value = f.tag;
    if (els.filterWorkspace) els.filterWorkspace.value = f.workspace;
    reflectQuickFilters();
    reflectFilterBadge();
    if (els.clearFilters) els.clearFilters.hidden = !filtersActive();
  }

  function restoreTabFromUrl() {
    var tab = state.pendingUrlTab;
    if (tab && TAB_ORDER.indexOf(tab) !== -1 && tab !== 'overview') requestTab(tab, false);
  }

  function safeStorageGet() {
    try {
      return window.localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      return null;
    }
  }
  function safeStorageSet(v) {
    try {
      window.localStorage.setItem(STORAGE_KEY, v);
    } catch (e) {
      /* ignore */
    }
  }

  function cssEscape(s) {
    if (window.CSS && window.CSS.escape) return window.CSS.escape(s);
    return String(s).replace(/"/g, '\\"');
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
})();
