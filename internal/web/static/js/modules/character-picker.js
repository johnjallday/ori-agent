/*
 * Character picker — one reusable chooser over the server-owned catalog.
 *
 * Used by both New Agent and the Inspector's Appearance section, so the two can
 * never drift into different selection rules.
 *
 * A character is one visual source within Appearance and nothing more: this
 * module offers no voice control, shows no tone facts or sample speech, and
 * resolves no behavioral state (PRD FR-19/FR-23).
 *
 * One narrow change to that rule (2026-12-23): the page shows whether the hired
 * assistant can think, with a ring, a dimming and a bob around its face
 * (assistant-face.js). The character still shows no state of its own: a
 * Generated face gets the same look, and no other agent ever does.
 *
 * Two things this module deliberately does not do:
 *
 *   - It never assigns. `open()` resolves with a choice; the caller decides
 *     whether and when to persist it, so opening the picker cannot mutate an
 *     agent and Cancel genuinely cancels (FR-95).
 *   - It never offers Ori. The catalog serves the guide on its own key and the
 *     server rejects the reserved id anyway, but a picker that could display it
 *     would be a UI lying about what is possible (FR-19/FR-71).
 *
 * Search matches only labels the user can actually see, so a hidden field can
 * never explain why something matched (FR-98).
 */
(function () {
  'use strict';

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  var state = {
    open: false,
    els: null,
    characters: [],
    filtered: [],
    selectedId: '',
    lastTrigger: null,
    resolve: null
  };

  /* ---- filtering ------------------------------------------------------------- */

  // Only visible labels: name, family, and purpose. The catalog id and asset
  // paths are not searchable, because a user cannot see why they matched.
  function haystack(ch) {
    return [ch.name, ch.familyLabel, ch.purpose].join(' ').toLowerCase();
  }

  function applyFilter() {
    var q = String((state.els && state.els.search.value) || '')
      .trim()
      .toLowerCase();
    var family = state.family || '';

    state.filtered = state.characters.filter(function (ch) {
      if (family && ch.family !== family) return false;
      if (!q) return true;
      return haystack(ch).indexOf(q) !== -1;
    });
    renderGrid();
  }

  /* ---- recommendation --------------------------------------------------------- */

  // Suggest a character that suits the agent's role and that no other agent is
  // using yet, so a fresh roster spreads out instead of everyone landing on the
  // first card.
  //
  // The rule itself lives in CharacterCatalog.recommend, because the picker is
  // no longer the only surface that needs it: a create form pre-stages the same
  // suggestion, and the roster offers it to agents that have no face yet. One
  // rule in one place is what keeps those three from disagreeing about which
  // character suits whom.
  //
  // This only changes what is offered FIRST. Every character stays selectable
  // for every agent, and a character with no declared roles is never excluded —
  // it just does not get the role bonus (FR-65).
  function recommendedId(taken, list, role) {
    var characters = list || state.characters;
    if (!characters.length) return '';
    var catalog = typeof window !== 'undefined' ? window.CharacterCatalog : null;
    if (!catalog || typeof catalog.recommend !== 'function') return characters[0].id;
    return catalog.recommend(taken, role, characters) || characters[0].id;
  }

  /* ---- rendering --------------------------------------------------------------- */

  function cardHTML(ch, isSelected, isRecommended, isTabStop) {
    var cls = 'char-card' + (isSelected ? ' is-selected' : '');
    return (
      '<button type="button" class="' +
      cls +
      '" role="radio" aria-checked="' +
      (isSelected ? 'true' : 'false') +
      '" tabindex="' +
      (isTabStop ? '0' : '-1') +
      '" data-char-id="' +
      esc(ch.id) +
      '">' +
      '<img class="char-card__art" src="' +
      esc(ch.assets.portrait) +
      '" alt="" width="72" height="72" loading="lazy" decoding="async">' +
      '<span class="char-card__body">' +
      '<span class="char-card__name">' +
      esc(ch.name) +
      '</span>' +
      '<span class="char-card__family">' +
      esc(ch.familyLabel) +
      (isRecommended ? ' · <span class="char-card__rec">Unused</span>' : '') +
      '</span>' +
      '<span class="char-card__purpose">' +
      esc(ch.purpose) +
      '</span>' +
      '</span>' +
      '</button>'
    );
  }

  function renderGrid() {
    var els = state.els;
    if (!els) return;

    if (!state.characters.length) {
      els.grid.innerHTML =
        '<p class="char-picker__empty">The character catalog is unavailable right now. ' +
        'Agents keep their generated identity until it loads.</p>';
      // Nothing to choose, so Choose must not look available.
      els.confirm.disabled = true;
      return;
    }
    if (!state.filtered.length) {
      els.grid.innerHTML = '<p class="char-picker__empty">No character matches that search.</p>';
      // The current selection may be filtered out of view, but it is still the
      // selection, so confirming stays valid.
      renderPreview();
      return;
    }

    var html = '';
    var selectedVisible = state.filtered.some(function (ch) {
      return ch.id === state.selectedId;
    });
    for (var i = 0; i < state.filtered.length; i++) {
      var ch = state.filtered[i];
      html += cardHTML(
        ch,
        ch.id === state.selectedId,
        ch.id === state.recommendedId,
        ch.id === state.selectedId || (!selectedVisible && i === 0)
      );
    }
    els.grid.innerHTML = html;
    renderPreview();
  }

  // The preview is what FR-28 requires before a save: art, silhouette, prop, and
  // idle behaviour. All visual, by design.
  function renderPreview() {
    var els = state.els;
    if (!els) return;
    var ch = byId(state.selectedId);

    if (!ch) {
      els.preview.innerHTML = '<p class="char-preview__empty">Pick a character to preview it.</p>';
      els.confirm.disabled = true;
      return;
    }
    els.confirm.disabled = false;

    els.preview.innerHTML =
      '<img class="char-preview__art" src="' +
      esc(ch.assets.portrait) +
      '" alt="" width="120" height="120" decoding="async">' +
      '<h4 class="char-preview__name">' +
      esc(ch.name) +
      '</h4>' +
      '<p class="char-preview__family">' +
      esc(ch.familyLabel) +
      '</p>' +
      '<dl class="char-preview__facts">' +
      fact('Silhouette', ch.silhouette) +
      fact('Signature prop', ch.prop) +
      fact('Idle', ch.idleBehavior) +
      '</dl>' +
      // Every fact above is visual. There is deliberately no tone line and no
      // sample speech: copy describing how a character talks would keep the
      // false promise alive even with the behavior gone (FR-23).
      //
      // The prop is appearance, not capability. Saying so here stops a user
      // reading "tool belt" as "this agent has tools" (FR-29).
      '<p class="char-preview__note">Appearance only — this does not change how ' +
      'the agent works. Character art and props never change its role, model, ' +
      'tools, or permissions.</p>';
  }

  function fact(label, value) {
    if (!value) return '';
    return '<dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd>';
  }

  function byId(id) {
    for (var i = 0; i < state.characters.length; i++) {
      if (state.characters[i].id === id) return state.characters[i];
    }
    return null;
  }

  /* ---- open / close -------------------------------------------------------------- */

  // The picker creates its own mount point when the page has not provided one.
  //
  // It used to require every host page to remember a `<div id="charPickerHost">`
  // and to load this script itself, which only the Agents roster did. On every
  // other host the button rendered, clicked, and did nothing — a silent no-op,
  // the worst kind of failure. A shared component owns its own mount.
  function ensureHost() {
    var host = document.getElementById('charPickerHost');
    if (host) return host;
    if (!document.body) return null;
    host = document.createElement('div');
    host.id = 'charPickerHost';
    document.body.appendChild(host);
    return host;
  }

  function buildShell() {
    var host = ensureHost();
    if (!host) return null;

    host.innerHTML =
      '<dialog class="char-picker ui-section" id="charPicker" aria-modal="true" ' +
      'aria-labelledby="charPickerTitle">' +
      '<header class="char-picker__head">' +
      '<h3 class="char-picker__title" id="charPickerTitle">Choose a character</h3>' +
      '<button type="button" class="char-picker__close modern-btn modern-btn-quiet modern-btn-icon" id="charPickerClose" ' +
      'aria-label="Close character picker">&times;</button>' +
      '</header>' +
      '<p class="char-picker__lede">Appearance only — this does not change how the ' +
      'agent works. Its name, role, model, tools, and permissions are unchanged.</p>' +
      '<div class="char-picker__controls">' +
      '<label class="visually-hidden" for="charPickerSearch">Search characters</label>' +
      '<input type="search" id="charPickerSearch" class="char-picker__search modern-input" ' +
      'placeholder="Search by name, family, or look…" autocomplete="off">' +
      '<div class="char-picker__families" role="group" aria-label="Filter by family">' +
      '<button type="button" class="char-picker__family ui-filter modern-btn modern-btn-secondary modern-btn-sm is-active" aria-pressed="true" data-family="">All</button>' +
      '<button type="button" class="char-picker__family ui-filter modern-btn modern-btn-secondary modern-btn-sm" aria-pressed="false" data-family="resident">Residents</button>' +
      '<button type="button" class="char-picker__family ui-filter modern-btn modern-btn-secondary modern-btn-sm" aria-pressed="false" data-family="familiar">Familiars</button>' +
      '<button type="button" class="char-picker__family ui-filter modern-btn modern-btn-secondary modern-btn-sm" aria-pressed="false" data-family="construct">Constructs</button>' +
      '</div>' +
      '</div>' +
      '<div class="char-picker__main">' +
      '<div class="char-picker__grid" id="charPickerGrid" role="radiogroup" ' +
      'aria-label="Available characters"></div>' +
      '<aside class="char-preview" id="charPickerPreview" tabindex="0" aria-label="Character preview"></aside>' +
      '</div>' +
      // There is no voice control here, and no replacement for it. A character
      // is a picture; offering a toggle that implied otherwise is the promise
      // this feature removed (FR-19/FR-23).
      '<div class="char-picker__actions">' +
      // Shared primitives load in every host, including nested create dialogs.
      '<button type="button" class="char-picker__btn modern-btn modern-btn-secondary" id="charPickerCancel">Cancel</button>' +
      '<button type="button" class="char-picker__btn modern-btn modern-btn-secondary" id="charPickerSkip">Skip for now</button>' +
      '<button type="button" class="char-picker__btn modern-btn modern-btn-primary" ' +
      'id="charPickerConfirm">Choose character</button>' +
      '</div>' +
      '</dialog>';

    return {
      root: document.getElementById('charPicker'),
      close: document.getElementById('charPickerClose'),
      search: document.getElementById('charPickerSearch'),
      families: host.querySelectorAll('.char-picker__family'),
      grid: document.getElementById('charPickerGrid'),
      preview: document.getElementById('charPickerPreview'),
      cancel: document.getElementById('charPickerCancel'),
      skip: document.getElementById('charPickerSkip'),
      confirm: document.getElementById('charPickerConfirm')
    };
  }

  /**
   * open resolves with the user's decision and nothing else happens on its own.
   *
   *   { action: 'choose', catalogId }
   *   { action: 'skip' }        // explicitly no character
   *   { action: 'cancel' }      // leave whatever was there alone
   */
  function open(options) {
    var opts = options || {};
    if (state.open) return Promise.resolve({ action: 'cancel' });

    var catalog = window.CharacterCatalog;
    state.characters = catalog ? catalog.working() : [];
    state.family = '';
    state.recommendedId = recommendedId(opts.taken, null, opts.role);
    // Pre-select what the agent already has, else the recommendation.
    state.selectedId = opts.selectedId || state.recommendedId;
    state.lastTrigger = opts.trigger || document.activeElement || null;

    var els = buildShell();
    if (!els) return Promise.resolve({ action: 'cancel' });
    state.els = els;
    state.open = true;

    if (opts.showSkip === false) els.skip.hidden = true;

    applyFilter();
    wire();

    // The top layer, not a guessed z-index, owns this nested decision. Native
    // modal inertness also prevents an underlying Bootstrap focus trap from
    // reclaiming focus and keeps the parent form/draft intact.
    els.root.showModal();
    if (els.search && typeof els.search.focus === 'function')
      els.search.focus({ preventScroll: true });

    return new Promise(function (resolve) {
      state.resolve = resolve;
    });
  }

  function finish(result) {
    if (!state.open) return;
    state.open = false;
    if (state.els && state.els.root.open) state.els.root.close();

    var host = document.getElementById('charPickerHost');
    if (host) host.innerHTML = '';

    var trigger = state.lastTrigger;
    state.lastTrigger = null;
    state.els = null;

    var resolve = state.resolve;
    state.resolve = null;

    // Focus returns to whatever opened the picker, so a keyboard user is not
    // dropped at the top of the page (FR-116).
    if (trigger && document.contains(trigger) && typeof trigger.focus === 'function') {
      trigger.focus({ preventScroll: true });
    }
    if (resolve) resolve(result);
  }

  function wire() {
    var els = state.els;

    els.search.addEventListener('input', applyFilter);

    Array.prototype.forEach.call(els.families, function (btn) {
      btn.addEventListener('click', function () {
        state.family = btn.getAttribute('data-family') || '';
        Array.prototype.forEach.call(els.families, function (b) {
          b.classList.toggle('is-active', b === btn);
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        applyFilter();
      });
    });

    els.grid.addEventListener('click', function (event) {
      var card = event.target.closest('[data-char-id]');
      if (!card) return;
      state.selectedId = card.getAttribute('data-char-id');
      renderGrid();
      var selected = els.grid.querySelector('[aria-checked="true"]');
      if (selected) selected.focus({ preventScroll: true });
    });

    els.grid.addEventListener('keydown', function (event) {
      var card = event.target.closest('[data-char-id]');
      if (!card || !state.filtered.length) return;
      var at = state.filtered.findIndex(function (ch) {
        return ch.id === card.getAttribute('data-char-id');
      });
      var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      var next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? state.filtered.length - 1
            : step
              ? (at + step + state.filtered.length) % state.filtered.length
              : -1;
      if (next < 0) return;
      event.preventDefault();
      state.selectedId = state.filtered[next].id;
      renderGrid();
      var selected = els.grid.querySelector('[aria-checked="true"]');
      if (selected) selected.focus({ preventScroll: true });
    });

    els.confirm.addEventListener('click', function () {
      if (!state.selectedId) return;
      // The catalog version is deliberately absent: it is server-assigned from
      // the validated entry, so the picker has nothing to say about it (FR-10).
      finish({ action: 'choose', catalogId: state.selectedId });
    });

    els.skip.addEventListener('click', function () {
      finish({ action: 'skip' });
    });

    els.cancel.addEventListener('click', cancel);
    els.close.addEventListener('click', cancel);
    // Native inertness owns the background; explicit edge wrapping keeps Tab
    // inside this decision instead of transferring it to browser chrome.
    els.root.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        // Preserve the picker's dismissal contract even when a native search
        // field would consume the first Escape only to clear its query.
        event.preventDefault();
        event.stopPropagation();
        cancel();
        return;
      }
      if (event.key !== 'Tab') return;
      var controls = Array.prototype.filter.call(
        els.root.querySelectorAll('button, input, select, textarea, a[href], [tabindex]'),
        function (node) {
          return !node.disabled && node.tabIndex >= 0 && node.getClientRects().length;
        }
      );
      if (!controls.length) return;
      var first = controls[0],
        last = controls[controls.length - 1];
      if (
        event.shiftKey &&
        (document.activeElement === first || document.activeElement === els.root)
      ) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
    els.root.addEventListener('cancel', function (event) {
      event.preventDefault();
      cancel();
    });
    els.root.addEventListener('close', function () {
      if (state.els === els) cancel();
    });
    els.root.addEventListener('click', function (event) {
      if (event.target !== els.root) return;
      var bounds = els.root.getBoundingClientRect();
      if (
        event.clientX < bounds.left ||
        event.clientX > bounds.right ||
        event.clientY < bounds.top ||
        event.clientY > bounds.bottom
      )
        cancel();
    });
  }

  function cancel() {
    finish({ action: 'cancel' });
  }

  var api = {
    open: open,
    isOpen: function () {
      return state.open;
    },
    // Test seams.
    _recommendedId: recommendedId,
    _haystack: haystack,
    _cancel: cancel
  };

  if (typeof window !== 'undefined') {
    window.CharacterPicker = api;
  }
})();
