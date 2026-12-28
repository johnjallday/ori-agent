/*
 * workspace-map.js — Workspace Map view ("tactical command-center")
 *
 * Primary browse/open view on the /workspaces hub, beside the Tree management
 * view. Loaded as a
 * plain deferred script (not an ES module); exposes itself on
 * window.OriWorkspaceMap, which workspace-hub.js calls when the "map" view is
 * active.
 *
 * Phase 3 = selecting a tile populates the Overview panel (entry agent, roster,
 * tasks, tools, skills) and Open Workspace navigates to the detail page.
 */
(function () {
  'use strict';

  // ---------- world coordinates ----------
  //
  // Everything the map draws is anchored in WORLD space: viewport-independent
  // logical units, not CSS pixels, not percentages of the current container, and
  // not grid column numbers (#292 FR-2). One world unit happens to equal one CSS
  // pixel at 100% zoom, which is what keeps the art, the spacing, and the
  // background grid identical to the pre-coordinate map — but nothing here reads
  // the container's width, so a resize can never move a building (FR-13).
  var CELL_W = 176;
  // Keep the saved layout's cell pitch. The tile's status, art, captions and
  // updates must fit this footprint, even when two saved anchors abut.
  var CELL_H = 170;
  var PAD = 26;
  // FALLBACK_COLS replaces the old responsive `maxCols`. Automatic placement now
  // uses one fixed world-space rule so the same unplaced workspaces land on the
  // same logical coordinates on Home and on /workspaces, at any window size
  // (FR-19, FR-21).
  var FALLBACK_COLS = 5;
  // A building's visible footprint inside its cell. The cell pitch above leaves
  // a gutter; this is the part a district frame has to enclose.
  var MEMBER_W = CELL_W - 8;
  var MEMBER_H = CELL_H - 10;
  // The district frame is drawn around its members with this much slack on every
  // side, and a group's own anchor sits at the frame's corner rather than on a
  // member's cell — otherwise an empty group and its first member would want the
  // same point (FR-82, FR-84).
  //
  // The padding is deliberately *half the cell gutter* (#346). An automatic
  // frame around one grid-aligned member is then exactly one cell — so it
  // reaches the neighbouring cell's edge and stops. Edges that touch without
  // sharing area are allowed (FR-80), which means the default arrangement
  // produces no false-containment conflicts at all, while any larger padding
  // would make every district overlap its neighbour the moment it was drawn.
  var DISTRICT_PAD_X = (CELL_W - MEMBER_W) / 2;
  var DISTRICT_PAD_Y = (CELL_H - MEMBER_H) / 2;
  // The documented minimum district (FR-43): one cell, which is the size an
  // empty group renders at and the floor a manual resize clamps to. Mirrored by
  // MinFrameWidth/MinFrameHeight in internal/workspacemap/presentation.go.
  var DISTRICT_MIN_W = CELL_W;
  var DISTRICT_MIN_H = CELL_H;
  // A district drawn inside another carries its header INSIDE its own frame,
  // in a band above its first row: a header above the frame (as a top-level
  // district draws it) would land on its parent's header or on the building
  // above it. A district at least NESTED_WIDE_W wide fits name, count,
  // Commander and the three 44px controls on one row; a narrower one puts the
  // controls on a second row.
  var NESTED_WIDE_W = CELL_W * 3;
  var NESTED_BAND_WIDE = 56;
  var NESTED_BAND_NARROW = 100;
  function nestedHeaderBand(width) {
    return width >= NESTED_WIDE_W ? NESTED_BAND_WIDE : NESTED_BAND_NARROW;
  }
  // Safe world bounds, mirroring internal/workspacemap/model.go. A coordinate
  // outside them is treated as unreadable and the record falls back to
  // automatic placement rather than being drawn somewhere impossible (FR-12).
  var MIN_COORD = -1000000;
  var MAX_COORD = 1000000;
  // Fallback margin used when the real viewport size is not known yet, so world
  // sizing stays deterministic in tests and during the first paint (FR-11).
  var DEFAULT_VIEWPORT = { width: 1100, height: 620 };
  var HQ_SITE_ID = '__personal_hq_site__';

  // ---------- camera ----------
  //
  // The camera is world-space: a point to look at plus a zoom level (FR-43).
  // Storing a scroll offset instead would tie the saved view to the container
  // it was saved from, so the same layout would open somewhere else on a
  // different window size or on the other Map surface.
  //
  // Zoom bottoms out at 10% (#307). The old 50% floor was set for legibility —
  // below it a building is a smudge — but it made Fit All a liar on any map
  // spread wider than two viewports, and it left the camera somewhere the user
  // could not zoom back out of by hand. One floor, applied to framing and to
  // gestures alike, keeps "show me everything" honest and keeps every view the
  // map can reach a view the user can also get to. 10% is low enough for a very
  // wide arrangement and still stops one stray coordinate from rendering the
  // whole map as a dot.
  var MIN_ZOOM = 0.1;
  var MAX_ZOOM = 2;
  var DEFAULT_ZOOM = 1;
  // One press of Zoom In/Out. Small enough to feel like a step, large enough
  // that crossing the range does not take a dozen presses.
  var ZOOM_STEP = 1.25;
  // Wheel-zoom sensitivity, applied per normalized wheel notch.
  var WHEEL_ZOOM_RATE = 0.0022;
  // A press must travel this far before it becomes a pan rather than a click
  // (FR-33).
  var PAN_THRESHOLD = 4;
  // Comfortable breathing room around the content that Fit All frames (FR-40).
  var FIT_PADDING = 48;
  // Height of the floating control strip along the bottom of the map. Framing
  // actions keep content clear of it so a fitted building is always clickable.
  var CONTROL_STRIP_HEIGHT = 76;
  // The background grid's spacing at 100% zoom, shared with the CSS grid so a
  // snapped anchor always lands on a line the user can see (FR-58).
  var SNAP_STEP = 38;
  // Camera saves are debounced: a pan is hundreds of events and one intent
  // (FR-44).
  var CAMERA_SAVE_DELAY = 600;

  // The banner's voice: a move reports where the thing being moved would land.
  var MOVE_INSTRUCTION = 'Moving — release to drop, or press Escape to put it back.';
  var KEYBOARD_MOVE_INSTRUCTION =
    'Moving — arrow keys to position, Enter to save, Escape to put it back.';
  // Shown in place of the instruction above while the current candidate
  // overlaps another building — the red outline carries the same meaning for
  // sighted users, but state must never be colour alone (FR-120).
  var MOVE_BLOCKED_INSTRUCTION = 'Occupied — this would land on top of another building.';

  // ---------- current user's coordinate layout ----------
  //
  // One layout, shared by the Map on Home and the Map on /workspaces (FR-4).
  // It lives at module scope rather than per-mount because both surfaces load
  // the same script and must not each hold their own idea of where a building
  // is. The server record is authoritative: localStorage caches nothing
  // canonical here (FR-103).
  var LAYOUT_ENDPOINT = '/api/workspace-map/layout';
  var LAYOUT_LOAD_TIMEOUT_MS = 2500;

  var layoutState = {
    // idle → loading → ready | unavailable. "unavailable" is the honest
    // read-only state: deterministic fallback placement is still drawn and
    // still navigable, but nothing can be saved (FR-105).
    status: 'idle',
    positions: Object.create(null),
    // Per-group district presentation, keyed by immutable group id: the
    // rectangle the user sized by hand, whether the district is collapsed, and
    // which curated accent and theme it wears (#346 FR-173). A group absent from
    // here renders with DEFAULT_PRESENTATION, so an older layout that has no
    // district records at all reads as compact automatic districts.
    groups: Object.create(null),
    viewport: null,
    snapToGrid: true,
    revision: 0,
    schemaVersion: 1
  };
  // Bumped for every layout request. A response whose sequence no longer
  // matches is a stale answer to a question nobody is asking any more, and is
  // dropped rather than painted over the current world.
  var layoutRequestSeq = 0;

  // Moving records is an explicit, page-local mode (#374). It is off for every
  // new page session and intentionally does not belong to layout, settings, or
  // local storage. Keeping it at module scope lets ordinary Map redraws and
  // Home's Map/Tree hide/show cycle preserve the user's choice. Pointer drags
  // and keyboard arrows share this one visible mode instead of competing
  // controls; the lower-level drag state keeps its established name.
  var moveModeEnabled = false;
  // Move edits the full world. Its temporary fit and folds are not Home's.
  var previewCamera = null;
  var moveUnfold = new Set();

  function isSafeCoordinate(value) {
    return typeof value === 'number' && isFinite(value) && value >= MIN_COORD && value <= MAX_COORD;
  }

  function safePoint(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var x = Number(raw.x);
    var y = Number(raw.y);
    if (!isSafeCoordinate(x) || !isSafeCoordinate(y)) return null;
    return { x: x, y: y };
  }

  // A stored camera is usable or it is not. Zoom outside the range the map can
  // actually restore is treated as unreadable rather than clamped into range,
  // so an unusable saved view opens on a fitted one instead of on an arbitrary
  // rescue of it (FR-45).
  function safeViewport(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var center = safePoint({ x: raw.center_x, y: raw.center_y });
    var zoom = Number(raw.zoom);
    if (!center || !isFinite(zoom)) return null;
    if (zoom < MIN_ZOOM || zoom > MAX_ZOOM) return null;
    return { centerX: center.x, centerY: center.y, zoom: zoom };
  }

  // ---------- district presentation (#346) ----------
  //
  // Accent and theme are curated, app-defined identifiers, never CSS. The
  // catalogs below are the only values that ever reach a class name, so a
  // record written by a newer build — or a hostile one — falls back to the
  // default instead of being interpolated into a stylesheet (FR-125, FR-194).
  // They mirror accentCatalog/themeCatalog in
  // internal/workspacemap/presentation.go, which validates every write.
  // Named, not unlabelled colour dots: a district is identified by its name and
  // its shape as well as its colour, and a screen reader has to be able to say
  // which one is chosen (FR-130, design §"Accent choices should be named").
  var DISTRICT_ACCENT_CATALOG = [
    { id: 'default', label: 'Ori green' },
    { id: 'beacon', label: 'Beacon blue' },
    { id: 'moss', label: 'Moss green' },
    { id: 'orchid', label: 'Orchid violet' },
    { id: 'slate', label: 'Slate grey' },
    { id: 'tide', label: 'Tide teal' }
  ];
  var DISTRICT_THEME_CATALOG = [
    { id: 'default', label: 'Standard district', hint: 'Dashed outline, faint fill' },
    { id: 'blueprint', label: 'Blueprint', hint: 'Solid rule with a grid hatch' },
    { id: 'terrace', label: 'Terrace', hint: 'Rounded surface with a header band' }
  ];
  var DISTRICT_ACCENTS = DISTRICT_ACCENT_CATALOG.map(function (entry) {
    return entry.id;
  });
  var DISTRICT_THEMES = DISTRICT_THEME_CATALOG.map(function (entry) {
    return entry.id;
  });
  var DEFAULT_ACCENT = 'default';
  var DEFAULT_THEME = 'default';

  function safeAccent(value) {
    return DISTRICT_ACCENTS.indexOf(value) === -1 ? DEFAULT_ACCENT : value;
  }
  function safeTheme(value) {
    return DISTRICT_THEMES.indexOf(value) === -1 ? DEFAULT_THEME : value;
  }

  // safeFrame is the read-side rectangle guard. A frame is usable whole or not
  // at all: half a rectangle is not a frame, so anything missing, non-finite,
  // non-positive, below the documented minimum, or reaching outside the safe
  // world drops the custom frame entirely and that district falls back to
  // automatic sizing, which is always drawable (FR-44, FR-45, FR-192).
  function safeFrame(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var x = Number(raw.x);
    var y = Number(raw.y);
    var width = Number(raw.width);
    var height = Number(raw.height);
    if (!isSafeCoordinate(x) || !isSafeCoordinate(y)) return null;
    if (!isFinite(width) || !isFinite(height)) return null;
    if (width < DISTRICT_MIN_W || height < DISTRICT_MIN_H) return null;
    if (!isSafeCoordinate(x + width) || !isSafeCoordinate(y + height)) return null;
    return { x: x, y: y, width: width, height: height };
  }

  // The presentation a district with no saved record renders as: automatic
  // sizing, expanded, default appearance (FR-18 – FR-20, FR-31, FR-101).
  function defaultPresentation() {
    return {
      sizingMode: 'auto',
      frame: null,
      collapsed: false,
      accent: DEFAULT_ACCENT,
      theme: DEFAULT_THEME
    };
  }

  // safePresentation normalizes one stored district record. Every facet degrades
  // on its own, so an unknown accent costs that district its colour and nothing
  // else, and one corrupt record never disturbs a sibling (FR-192).
  function safePresentation(raw) {
    var record = defaultPresentation();
    if (!raw || typeof raw !== 'object') return record;
    record.collapsed = raw.collapsed === true;
    record.accent = safeAccent(raw.accent);
    record.theme = safeTheme(raw.theme);
    if (raw.sizing_mode === 'custom' || raw.sizingMode === 'custom') {
      var frame = safeFrame(raw.frame);
      if (frame) {
        record.sizingMode = 'custom';
        record.frame = frame;
      }
    }
    return record;
  }

  // Read one district's presentation out of the shared layout state.
  function presentationFor(groupId) {
    return (groupId && layoutState.groups[groupId]) || defaultPresentation();
  }

  // A district that carries nothing but defaults is indistinguishable from one
  // with no record at all, and is stored as neither.
  function isDefaultPresentation(record) {
    return (
      !!record &&
      record.sizingMode === 'auto' &&
      !record.frame &&
      !record.collapsed &&
      record.accent === DEFAULT_ACCENT &&
      record.theme === DEFAULT_THEME
    );
  }

  // applyLayoutPayload degrades per field, never wholesale: one unreadable
  // anchor costs that building its saved spot and nothing else, and an
  // unreadable camera opens on the default view without hiding valid buildings
  // (FR-22, FR-45).
  function applyLayoutPayload(payload) {
    var positions = Object.create(null);
    var raw = (payload && payload.positions) || {};
    Object.keys(raw).forEach(function (id) {
      if (!id || id === HQ_SITE_ID) return;
      var point = safePoint(raw[id]);
      if (point) positions[id] = point;
    });
    layoutState.positions = positions;

    var groups = Object.create(null);
    var rawGroups = (payload && payload.groups) || {};
    Object.keys(rawGroups).forEach(function (id) {
      if (!id || id === HQ_SITE_ID) return;
      groups[id] = safePresentation(rawGroups[id]);
    });
    layoutState.groups = groups;

    layoutState.viewport = safeViewport(payload && payload.viewport);
    layoutState.snapToGrid =
      payload && typeof payload.snap_to_grid === 'boolean' ? payload.snap_to_grid : true;
    layoutState.revision = Number((payload && payload.revision) || 0) || 0;
    layoutState.schemaVersion = Number((payload && payload.schema_version) || 1) || 1;
  }

  // ensureLayoutLoaded fetches the layout once per page. Both Map surfaces call
  // it, and whichever mounts first pays for it; the second reuses the result,
  // which is what makes the two surfaces agree by construction rather than by
  // coincidence (FR-4, FR-16).
  function ensureLayoutLoaded() {
    if (layoutState.status !== 'idle') return;
    if (typeof fetch !== 'function') {
      layoutState.status = 'unavailable';
      return;
    }
    layoutState.status = 'loading';
    var seq = ++layoutRequestSeq;
    // A request that never answers must not leave the world hidden forever.
    // After the deadline the map settles into its honest read-only state:
    // deterministic placement, navigable, nothing saveable (FR-105).
    if (typeof setTimeout === 'function') {
      var deadline = setTimeout(function () {
        if (seq !== layoutRequestSeq || layoutState.status !== 'loading') return;
        layoutState.status = 'unavailable';
        settleLayout();
      }, LAYOUT_LOAD_TIMEOUT_MS);
      if (deadline && typeof deadline.unref === 'function') deadline.unref();
    }
    fetch(LAYOUT_ENDPOINT, { headers: { Accept: 'application/json' } })
      .then(function (response) {
        if (!response || !response.ok) throw new Error('layout unavailable');
        return response.json();
      })
      .then(function (data) {
        if (seq !== layoutRequestSeq) return;
        applyLayoutPayload(data && data.layout);
        layoutState.status = 'ready';
        settleLayout();
      })
      .catch(function () {
        if (seq !== layoutRequestSeq) return;
        layoutState.status = 'unavailable';
        settleLayout();
      });
  }

  // A position-only repair reads the current shared layout before checking
  // occupancy. Never let an old owner or an older read repaint a newer editor.
  async function refreshLayout(options) {
    var current = options && options.current;
    var seq = ++layoutRequestSeq;
    try {
      var response = await fetch(LAYOUT_ENDPOINT, {
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      });
      if (!response || !response.ok) return false;
      var data = await response.json();
      if (!data || !data.layout || seq !== layoutRequestSeq || (current && !current()))
        return false;
      if (Number(data.layout.revision || 0) < layoutState.revision) return false;
      applyLayoutPayload(data.layout);
      layoutState.status = 'ready';
      settleLayout();
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Send one partial update and reconcile against what the server committed.
   *
   * The body carries operations, never a whole-layout snapshot, so a tab that
   * has been open for a while can save the one thing the user just did without
   * proposing values for anything else (FR-96, FR-101). The response — not the
   * request — is what updates local state, so the revision and coordinates the
   * client believes are always the ones actually stored (FR-102).
   */
  function patchLayout(operations, ifRevision) {
    if (typeof fetch !== 'function') {
      return Promise.reject(new Error('workspace map layout is unavailable'));
    }
    if (layoutState.status !== 'ready') {
      return Promise.reject(new Error('workspace map layout is read-only'));
    }
    return fetch(LAYOUT_ENDPOINT, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ operations: operations, if_revision: ifRevision })
    })
      .then(function (response) {
        if (!response || !response.ok) throw new Error('workspace map layout save failed');
        return response.json();
      })
      .then(function (data) {
        var result = (data && data.result) || null;
        if (!result) throw new Error('workspace map layout save returned nothing');

        // Revisions are server-issued and monotonic, so a response that carries
        // an older one is the answer to a question a newer write has already
        // superseded. Applying it would roll local state backwards — the
        // classic out-of-order-response bug — so it is accepted as a completed
        // request and dropped as a source of truth (#346 FR-189).
        var revision = typeof result.revision === 'number' ? result.revision : null;
        if (revision !== null && revision < layoutState.revision) return result;
        if (revision !== null) layoutState.revision = revision;

        if (typeof result.snap_to_grid === 'boolean') layoutState.snapToGrid = result.snap_to_grid;
        var viewport = safeViewport(result.viewport);
        if (viewport) layoutState.viewport = viewport;
        Object.keys(result.positions || {}).forEach(function (id) {
          var point = safePoint(result.positions[id]);
          if (point) layoutState.positions[id] = point;
        });
        // Districts reconcile from the canonical record the server returned —
        // including the facets this request did not mention — so the client
        // never merges a fragment into state it may already have wrong (#346
        // FR-190). A record that came back at every default is dropped rather
        // than stored, matching how the server stops storing it.
        Object.keys(result.groups || {}).forEach(function (id) {
          if (!id || id === HQ_SITE_ID) return;
          var record = safePresentation(result.groups[id]);
          if (isDefaultPresentation(record)) delete layoutState.groups[id];
          else layoutState.groups[id] = record;
        });
        return result;
      });
  }

  // settleLayout repaints the surface that is still mounted once the layout
  // resolves. It is the only place a load result reaches the DOM, so a response
  // arriving after the user switched to Tree, navigated away, or remounted is
  // simply dropped.
  function settleLayout() {
    if (!lastMount || !lastMount.container) return;
    if (lastMount.container.isConnected === false) return;
    mount(lastMount.container, lastMount.state);
  }

  // Currently-selected workspace id, remembered across re-mounts (data refreshes).
  var selectedId = '';
  // The layout save finishes before the workspace collection refresh that can
  // render its new tile. Keep this real id until that refresh arrives, rather
  // than selecting a fake preview or losing selection on the interim redraw.
  var pendingPlacementSelectionId = '';

  // Cockpit mode flags, set from the mount options on every mount() so the
  // exported HTML builders (which keep their existing signatures for tests)
  // can describe the semantics that are actually bound.
  //
  // selectOnlyMode  — PRD FR35/FR36: a pointer click selects and never opens,
  //                   and there is no double-click opening rule. Home sets it;
  //                   the legacy /workspaces launcher does not.
  // hideChromeMode  — Home's on-demand context modal owns the overview and the
  //                   workspace-area header owns the title,
  //                   stats, and New Workspace action, so the map must not
  //                   render a second copy of either.
  var selectOnlyMode = false;
  var hideChromeMode = false;

  // Scoped mode (group page Detachment map). Set from the mount's
  // `scopeGroupId` and cleared on unmount; empty means the unscoped Home map.
  // scopeNested marks a group nested inside another group: Home draws no
  // district for it, so its frame here is automatic and has no layout record.
  var scopeGroupId = '';
  // Session presentation only, owned by this renderer. An interior view switch
  // may release listeners without forgetting the same group's camera/selection.
  var scopedPresentation = null;
  var scopeNested = false;
  // Screen space a host's own overlays cover along the top and left edges of
  // the canvas. Framing (open, Fit, Reset view) centres content in what is
  // left. Home passes none, so its framing is exactly the unset case.
  var frameInsets = { top: 0, left: 0, right: 0 };
  // The group's own agents, drawn on the ground beside its members (PRD §10).
  // Only a scoped mount carries any; Home draws none.
  var scopeUnits = [];

  // Home's control dock (home-workspace-map-ui-refresh). Home is the unscoped
  // chrome-less mount; its personal assistant owns the bottom-right corner, so
  // every map control docks bottom-left: zoom, a visible Fit all, Arrange
  // (which discloses the placement actions), and help. The group page and the
  // legacy launcher keep their own presentations.
  function homeDockMode() {
    return hideChromeMode && !scopeGroupId;
  }

  // Which Home dock disclosure is open: '' | 'arrange' | 'help'. Module state,
  // not DOM state, because Home re-mounts the map on nearly every refresh and a
  // disclosure the user opened must not snap shut underneath them.
  var dockPanel = '';

  function normalizeFrameInsets(raw) {
    var read = function (value) {
      var n = Number(value);
      return isFinite(n) && n > 0 ? n : 0;
    };
    return {
      top: read(raw && raw.top),
      left: read(raw && raw.left),
      right: read(raw && raw.right)
    };
  }

  // An agent anchor is "agent:<workspace id>:<agent key>" — the server
  // authorizes it through the workspace (internal/workspacemap, AgentNodeID).
  var AGENT_NODE_PREFIX = 'agent:';
  var MAX_NODE_ID_LENGTH = 256;

  function isAgentNodeId(id) {
    return typeof id === 'string' && id.indexOf(AGENT_NODE_PREFIX) === 0;
  }

  /**
   * The host's agent list, reduced to what a unit draws.
   *
   * `portraitHTML` is markup the host rendered and escaped itself (the same
   * portrait its own roster draws); every other field is plain text escaped
   * here. Units without a valid anchor id are dropped, and the first of a
   * duplicated id wins, so one agent can never be drawn twice.
   */
  function normalizeScopeUnits(raw) {
    var seen = Object.create(null);
    return (Array.isArray(raw) ? raw : []).reduce(function (units, unit) {
      var id = unit && typeof unit.id === 'string' ? unit.id : '';
      if (!isAgentNodeId(id) || id.length > MAX_NODE_ID_LENGTH || seen[id]) return units;
      seen[id] = true;
      units.push({
        id: id,
        selectKey: String(unit.selectKey || ''),
        name: String(unit.name || 'Agent'),
        role: String(unit.role || ''),
        status: String(unit.status || 'Idle'),
        tone: String(unit.tone || 'idle'),
        working: !!unit.working,
        commander: !!unit.commander,
        selected: !!unit.selected,
        portraitHTML: typeof unit.portraitHTML === 'string' ? unit.portraitHTML : ''
      });
      return units;
    }, []);
  }

  /**
   * Where each agent stands on a group's own map.
   *
   * A saved anchor wins unless a building now stands on it — buildings are the
   * group's structure, so a unit gives way rather than hiding one. Everything
   * else stands in a column one cell and a step to the left of the members,
   * Commander first, specialists beneath it and wrapping further left, so the
   * command post reads as the head of the formation. Pure: nothing here is
   * saved, and the same inputs always stand the units in the same places.
   *
   * @param {Array} units normalized units
   * @param {{nodes: Array, hiddenNodes: Array, frame: object, positions: object}} input
   */
  function placeScopedUnits(units, input) {
    var list = Array.isArray(units) ? units : [];
    if (!list.length) return [];
    var opts = input || {};
    var occupied = (opts.nodes || []).concat(opts.hiddenNodes || []).map(function (node) {
      return { x: node.x, y: node.y };
    });
    var positions = opts.positions || {};
    var frame = opts.frame || { x: 0, y: 0, width: CELL_W, height: CELL_H };
    function free(point) {
      return !occupied.some(function (other) {
        return footprintsOverlap(point, other);
      });
    }

    var placed = Object.create(null);
    list.forEach(function (unit) {
      var point = safePoint(positions[unit.id]);
      if (!point || !free(point)) return;
      placed[unit.id] = { x: point.x, y: point.y, saved: true };
      occupied.push(point);
    });

    var ordered = list.filter(function (unit) {
      return unit.commander;
    });
    ordered = ordered.concat(
      list.filter(function (unit) {
        return !unit.commander;
      })
    );
    var rows = Math.max(2, Math.round(frame.height / CELL_H));
    var originX = frame.x + DISTRICT_PAD_X - CELL_W - SNAP_STEP;
    var originY = frame.y + DISTRICT_PAD_Y;
    var slot = 0;
    ordered.forEach(function (unit) {
      if (placed[unit.id]) return;
      // Bounded: each unit can be passed over at most once per other anchor.
      for (var guard = 0; guard < occupied.length + list.length + 1; guard++, slot++) {
        var point = {
          x: originX - Math.floor(slot / rows) * CELL_W,
          y: originY + (slot % rows) * CELL_H
        };
        if (!free(point)) continue;
        placed[unit.id] = { x: point.x, y: point.y, saved: false };
        occupied.push(point);
        slot++;
        return;
      }
    });

    return list
      .filter(function (unit) {
        return !!placed[unit.id];
      })
      .map(function (unit) {
        var spot = placed[unit.id];
        return { id: unit.id, kind: 'unit', unit: unit, x: spot.x, y: spot.y, saved: spot.saved };
      });
  }
  /**
   * The group plus every workspace beneath it, at any depth.
   *
   * Breadth-first with a visited set, the same rule the server uses to decide
   * which anchors move with a district (internal/workspacemap/descendants.go),
   * so the scoped map draws exactly what a district move would carry. An
   * unknown group yields an empty list rather than the whole world.
   */
  function scopeWorkspacesToGroup(rows, groupId) {
    var list = Array.isArray(rows) ? rows : [];
    var id = String(groupId || '').trim();
    if (!id) return list.slice();
    var byId = Object.create(null);
    var childrenByParent = Object.create(null);
    list.forEach(function (row) {
      if (!row || !row.id) return;
      byId[row.id] = row;
      if (row.parent_id) {
        (childrenByParent[row.parent_id] = childrenByParent[row.parent_id] || []).push(row);
      }
    });
    if (!byId[id]) return [];
    var scoped = [byId[id]];
    var visited = Object.create(null);
    visited[id] = true;
    for (var cursor = 0; cursor < scoped.length; cursor++) {
      (childrenByParent[scoped[cursor].id] || []).forEach(function (child) {
        if (visited[child.id]) return;
        visited[child.id] = true;
        scoped.push(child);
      });
    }
    return scoped;
  }

  // A group whose parent is itself a group is nested: Home renders its members
  // inside the top-level district, so no district record exists for it.
  function isNestedGroup(rows, groupId) {
    var group = findWs(rows, groupId);
    if (!group || !group.parent_id) return false;
    var parent = findWs(rows, group.parent_id);
    return !!parent && isGroup(parent);
  }

  // The district presentation the scoped map draws. Collapse is a Home-only
  // state (the whole zone would otherwise vanish), and a nested group has no
  // record of its own, so it always draws the automatic default.
  function scopedGroupPresentation(record, nested) {
    if (nested) return defaultPresentation();
    return Object.assign({}, record || defaultPresentation(), { collapsed: false });
  }

  // Personal HQ status is owned by personal-hq-onboarding.js so the status,
  // setup actions, and existing modals all share one source of truth. The map
  // renders either the real HQ badge or a reserved site that explains what is
  // missing without counting it as a workspace.
  var hqStatus = null;
  var hqWorkspaceId = null;
  var hqFocusConsumed = false;

  // City Economy snapshot, handed in by the host on every mount (city-economy
  // FR35). The Map owns none of this: it neither fetches it nor writes it, it
  // only draws the Farm badge and the harvest pile from it.
  //
  // An empty snapshot is the normal state whenever the economy is switched off
  // or has not loaded yet, and it draws nothing at all — never a "0 Farms"
  // badge, which would be noise on every tile in the city.
  var economyFarms = [];
  var economyPendingByWorkspace = Object.create(null);

  function setEconomySnapshot(snapshot) {
    var farms = snapshot && snapshot.farms;
    economyFarms = Array.isArray(farms) ? farms : [];
    var pending = snapshot && snapshot.pendingByWorkspace;
    economyPendingByWorkspace =
      pending && typeof pending === 'object' ? pending : Object.create(null);
  }

  // Project-library badges, keyed by Home id, handed in by the Home host on
  // mount (library-manager-notifications FR 11). The Map never fetches them
  // and the badge only navigates: the host owns the click. Anything that is
  // not a same-origin suggestions-shelf route is dropped here.
  var libraryBadges = Object.create(null);
  // A linked song's facts ("6 tracks · 92 BPM · 2:12"), keyed by workspace id
  // and worded by the host with the shelf's songFactsLabel (song-card PRD
  // FR10). Appended to that tile's meta line; every other tile is unchanged.
  var songFacts = Object.create(null);
  var sourceFolders = null; // Group-scoped display snapshot; never part of layout.
  var SONG_FACTS_MAX = 40;
  // A folder agent's live line ("Looking around · 240 entries · 3 folders
  // left"), keyed by workspace id and worded by the server. It takes the
  // tile's status slot while the look or a setup runs; no new map element.
  var folderAgentLines = Object.create(null);
  // The lines of agents that have not begun ({line, waiting: true} in the
  // host's snapshot): the words show, and nothing about the tile lights up.
  var folderAgentQueued = Object.create(null);
  function folderAgentWorks(id) {
    return !!folderAgentLines[id] && !folderAgentQueued[id];
  }
  var FOLDER_AGENT_LINE_MAX = 60;
  // The face of the agent working on a tile, keyed by workspace id: markup the
  // host rendered and escaped itself with the shared avatar renderer (the same
  // trust as a unit's portraitHTML). It is drawn only while the tile's line is
  // set, so it goes with the look (visual-hire FR17).
  var folderAgentFaces = Object.create(null);
  var FOLDER_AGENT_FACE_MAX = 4000;
  // A folder agent that waits on the owner, keyed by workspace id and worded by
  // the host from the Commander's own words (commanderOneLine): the status
  // words ("Has a question for you"), the line's text, its button's label, the
  // phase and the agent's name. The map rolls each wait up to the one place it
  // draws for it (rollUpFolderAgentWaits) and shows a quiet mark there; the
  // host owns what activating the mark does.
  var folderAgentWaits = Object.create(null);
  var FOLDER_WAIT_MAX = { status: 40, text: 120, action: 16, agent: 60 };
  var FOLDER_WAIT_PHASE = /^[a-z]{1,16}$/;
  // What the last draw made of those waits: the place index (what the map
  // draws, from the layout) and each place's roll-up. canvasHTML sets both on
  // every draw and an in-place update recomputes the roll-up from the same
  // index, because an update never changes the layout.
  var waitIndex = null;
  var waitPlaces = Object.create(null);
  var workspaceUpdateBadges = Object.create(null);

  function setWorkspaceUpdateBadges(snapshot) {
    workspaceUpdateBadges = Object.create(null);
    Object.keys(snapshot || {}).forEach(function (id) {
      var view = snapshot[id];
      if (view && view.workspaceId === id && Array.isArray(view.signals))
        workspaceUpdateBadges[id] = view;
    });
  }

  function workspaceUpdateLabel(id) {
    var view = workspaceUpdateBadges[id];
    var ideas = window.OriAssistantIdeas?.home(id);
    if (!view && !ideas) return '';
    var labels = (view?.signals || []).map(function (signal) {
      return signal.text;
    });
    if (!labels.length && view?.state === 'unavailable') labels.push('Updates unavailable');
    if (ideas) labels.push('Ideas for you');
    var hint =
      ideas || Object.keys(workspaceUpdateRoutes(id)).length
        ? '. Use Shift+F10 for update actions'
        : '. Refresh Updates to confirm';
    return labels.length ? '. Workspace updates: ' + labels.join('; ') + hint : '';
  }

  function workspaceUpdateMarkers(id) {
    var presenter = window.OriWorkspaceUpdateSignals;
    return presenter && presenter.renderMap
      ? presenter.renderMap(workspaceUpdateBadges[id], {
          ideas: window.OriAssistantIdeas?.home(id)
        })
      : '';
  }

  function workspaceUpdateRoutes(id) {
    var view = workspaceUpdateBadges[id];
    var routes = Object.create(null);
    var presenter = window.OriWorkspaceUpdateSignals;
    if (view && presenter && presenter.safeRoute)
      (view.signals || []).forEach(function (signal) {
        var route = presenter.safeRoute(view, signal);
        if (route) routes[signal.kind] = route;
      });
    return routes;
  }

  // The assistant's own message is in the drawer of this page; a lead's is on
  // its workspace's.
  function openUpdateRoute(route, trigger) {
    var panel = window.PersonalAssistantPanel;
    if (route === '/?panel=team-report' && panel && panel.openTeamReport)
      void panel.openTeamReport(trigger);
    else window.location.assign(route);
  }

  // Patch labels only: a source refresh must not remount the world, lose a
  // selection/menu, move the camera or interrupt a drag. Menu routes are frozen
  // when opened; the destination revalidates that exact navigation intent.
  function updateWorkspaceBadges(container, snapshot) {
    setWorkspaceUpdateBadges(snapshot);
    if (lastMount && lastMount.container === container)
      lastMount.state = Object.assign({}, lastMount.state, { workspaceUpdateBadges: snapshot });
    if (!container || !container.querySelectorAll) return;
    Array.prototype.forEach.call(
      container.querySelectorAll('.ws-map-tile[data-ws-id]'),
      function (tile) {
        var id = tile.getAttribute('data-ws-id');
        var host = tile.querySelector('[data-workspace-update-markers]');
        var html = workspaceUpdateMarkers(id);
        if (host && host.innerHTML !== html) host.innerHTML = html;
        var before = tile.getAttribute('data-update-accessible-suffix') || '';
        var label = tile.getAttribute('aria-label') || '';
        if (before && label.slice(-before.length) === before)
          label = label.slice(0, -before.length);
        var after = workspaceUpdateLabel(id);
        tile.setAttribute('data-update-accessible-suffix', after);
        if (tile.getAttribute('aria-label') !== label + after)
          tile.setAttribute('aria-label', label + after);
      }
    );
  }
  var LIBRARY_SHELF_ROUTE = /^\/workspaces\/[^/?#\s]+\/assistant#projectLibraryProposals$/;

  function setLibraryBadges(snapshot) {
    libraryBadges = Object.create(null);
    if (!snapshot || typeof snapshot !== 'object') return;
    Object.keys(snapshot).forEach(function (id) {
      var badge = snapshot[id];
      if (
        !id ||
        !badge ||
        typeof badge.text !== 'string' ||
        !badge.text ||
        typeof badge.label !== 'string' ||
        typeof badge.route !== 'string' ||
        !LIBRARY_SHELF_ROUTE.test(badge.route)
      )
        return;
      libraryBadges[id] = {
        text: badge.text,
        label: badge.label,
        route: badge.route,
        // Projects the setup sheet could set up; the district menu says so.
        count: Number.isInteger(badge.count) && badge.count > 0 ? badge.count : 0
      };
    });
  }

  function setFolderAgentLines(snapshot) {
    folderAgentLines = Object.create(null);
    folderAgentQueued = Object.create(null);
    if (!snapshot || typeof snapshot !== 'object') return;
    Object.keys(snapshot).forEach(function (id) {
      var queued = snapshot[id]?.waiting === true;
      var line = queued ? snapshot[id].line : snapshot[id];
      var text = typeof line === 'string' ? line.replace(/\s+/g, ' ').trim() : '';
      if (!id || !text) return;
      if (queued) folderAgentQueued[id] = true;
      folderAgentLines[id] =
        text.length > FOLDER_AGENT_LINE_MAX
          ? text.slice(0, FOLDER_AGENT_LINE_MAX - 1).trim() + '…'
          : text;
    });
  }

  function setFolderAgentFaces(snapshot) {
    folderAgentFaces = Object.create(null);
    if (!snapshot || typeof snapshot !== 'object') return;
    Object.keys(snapshot).forEach(function (id) {
      var markup = typeof snapshot[id] === 'string' ? snapshot[id].trim() : '';
      if (!id || !markup || markup.length > FOLDER_AGENT_FACE_MAX) return;
      folderAgentFaces[id] = markup;
    });
  }

  var chatWork = Object.create(null);
  function updateChatWork(snapshot) {
    var before = chatWork;
    chatWork = snapshot;
    var container = activityContainer();
    if (!container) return;
    new Set(Object.keys(before).concat(Object.keys(snapshot))).forEach(function (id) {
      if (!isSafeSelectorValue(id)) return;
      var tile = activityElement(container, { kind: 'tile', id: id });
      if (tile)
        patchTileStatus(
          tile,
          id,
          aggregateActivity({ key: 'ws:' + id, kind: 'tile', id: id }),
          true
        );
    });
  }

  function tileStatusText(ws) {
    var line = ws && ws.id ? folderAgentLines[ws.id] : '';
    if (line) return line;
    return ws && ws.active ? 'Working' : chatWork[ws?.id] || 'Idle';
  }

  function cleanWaitField(value, max) {
    var text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text.length > max ? text.slice(0, max - 1).trim() + '…' : text;
  }

  // sanitizeFolderAgentWaits is the one gate for a host's snapshot: every
  // string is collapsed, trimmed and capped (the map escapes it again when it
  // draws), an entry with no status words or a phase that is not a plain
  // lowercase word is dropped, and anything that is not an object is ignored.
  function sanitizeFolderAgentWaits(snapshot) {
    var clean = Object.create(null);
    if (!snapshot || typeof snapshot !== 'object') return clean;
    Object.keys(snapshot).forEach(function (id) {
      var wait = snapshot[id];
      if (!id || !wait || typeof wait !== 'object') return;
      var status = cleanWaitField(wait.status, FOLDER_WAIT_MAX.status);
      var phase = typeof wait.phase === 'string' ? wait.phase : '';
      if (!status || !FOLDER_WAIT_PHASE.test(phase)) return;
      clean[id] = {
        status: status,
        text: cleanWaitField(wait.text, FOLDER_WAIT_MAX.text),
        action: cleanWaitField(wait.action, FOLDER_WAIT_MAX.action),
        phase: phase,
        agent: cleanWaitField(wait.agent, FOLDER_WAIT_MAX.agent)
      };
    });
    return clean;
  }

  function setFolderAgentWaits(snapshot) {
    folderAgentWaits = sanitizeFolderAgentWaits(snapshot);
  }

  // waitPlaceIndex reads what the map draws, from the layout it just computed:
  // every tile and every district header that is on the canvas (a collapsed
  // group's hidden members and sub-districts were already dropped from the
  // layout, and the page's own group draws no header), plus each workspace's
  // parent from the rows it was given. The page's own group is remembered so
  // a wait never climbs past it.
  function waitPlaceIndex(layout, rows, scopeId) {
    var scope = String(scopeId || '').trim();
    var drawn = Object.create(null);
    var parentOf = Object.create(null);
    (Array.isArray(rows) ? rows : []).forEach(function (row) {
      if (row && row.id && row.parent_id) parentOf[String(row.id)] = String(row.parent_id);
    });
    if (layout) {
      (layout.districts || []).forEach(function (district) {
        if (!district || !district.id || district.id === scope) return;
        drawn[district.id] = { kind: 'district', collapsed: !!district.collapsed };
      });
      (layout.nodes || []).forEach(function (node) {
        if (!node || !node.id || node.id === scope) return;
        drawn[node.id] = { kind: 'tile', collapsed: false };
      });
    }
    return { drawn: drawn, parentOf: parentOf, scopeId: scope };
  }

  // rollUpFolderAgentWaits assigns each wait to exactly one place (rule 1): its
  // own when the map draws it, else its nearest drawn ancestor (a collapsed
  // group, or a level the map does not draw). A wait that reaches nothing drawn
  // (the page's own group, an unknown or trashed workspace) is dropped. Pure.
  // `own` is true only when the place holds just its own wait (rule 2).
  function rollUpFolderAgentWaits(waits, index) {
    var places = Object.create(null);
    if (!waits || typeof waits !== 'object' || !index || !index.drawn) return places;
    var parentOf = index.parentOf || Object.create(null);
    Object.keys(waits).forEach(function (id) {
      var visited = Object.create(null);
      var cursor = id;
      var placeId = '';
      while (cursor && !visited[cursor]) {
        visited[cursor] = true;
        if (index.scopeId && cursor === index.scopeId) break;
        if (index.drawn[cursor]) {
          placeId = cursor;
          break;
        }
        cursor = parentOf[cursor] || '';
      }
      if (!placeId) return;
      if (!places[placeId]) {
        places[placeId] = {
          kind: index.drawn[placeId].kind,
          collapsed: !!index.drawn[placeId].collapsed,
          ids: [],
          own: false
        };
      }
      places[placeId].ids.push(id);
    });
    Object.keys(places).forEach(function (placeId) {
      var place = places[placeId];
      place.ids.sort();
      place.own = place.ids.length === 1 && place.ids[0] === placeId;
    });
    return places;
  }

  // waitMarkText is the words a place's mark shows (rule 2): the status words
  // when the place holds exactly its own wait, "N waiting" in every other case
  // (one hidden wait is "1 waiting"). Empty when the place has no mark.
  function waitMarkText(placeId) {
    var place = placeId ? waitPlaces[placeId] : null;
    if (!place || !place.ids.length) return '';
    var own = place.own ? folderAgentWaits[placeId] : null;
    return own ? own.status : place.ids.length + ' waiting';
  }

  // waitMarkName is the mark's accessible name (rule 5). One wait, however far
  // away it stands, ends "Show"; several end with what the click will do.
  function waitMarkName(placeId, placeName) {
    var place = placeId ? waitPlaces[placeId] : null;
    if (!place || !place.ids.length) return '';
    var where = String(placeName || '').trim() || 'this place';
    if (place.ids.length === 1) {
      var wait = folderAgentWaits[place.ids[0]];
      if (!wait) return place.ids.length + ' waiting in ' + where + '. Show';
      if (place.own) return (wait.agent || where) + ': ' + wait.status + '. Show';
      return (
        '1 waiting in ' + where + ': ' + (wait.agent || 'an agent') + ', ' + wait.status + '. Show'
      );
    }
    var verb =
      place.kind === 'district'
        ? place.collapsed && !isMapReadOnly()
          ? 'Expand group'
          : 'Open group'
        : 'Open';
    return place.ids.length + ' waiting in ' + where + '. ' + verb;
  }

  // waitMarkHTML is the mark: a SIBLING button, never inside the tile's own
  // button (a control inside a control is invalid, and the controls a tile
  // already holds are not tab stops). On a tile it carries the tile's own
  // world coordinates and CSS lays it over the tile's flag; in a district
  // header (no `placed`) it is one more item of the header's row. It has no
  // data-ws-id, so nothing that looks for tiles can find it.
  function waitMarkHTML(placeId, placeName, placed) {
    var text = waitMarkText(placeId);
    if (!text) return '';
    return (
      '<button type="button" class="ws-map-wait-mark' +
      (placed ? ' is-on-tile' : ' is-in-header') +
      '" data-wait-mark="' +
      escapeHtml(placeId) +
      '" data-wait-count="' +
      waitPlaces[placeId].ids.length +
      '" aria-label="' +
      escapeHtml(waitMarkName(placeId, placeName)) +
      '"' +
      (placed
        ? ' style="left:' +
          (Number(placed.left) || 0) +
          'px;top:' +
          (Number(placed.top) || 0) +
          'px"'
        : '') +
      '><span class="ws-map-wait-dot" aria-hidden="true"></span>' +
      '<span class="ws-map-wait-words">' +
      escapeHtml(text) +
      '</span></button>'
    );
  }

  // announceWaitShow raises the cancelable event a host answers (it opens the
  // agent's line at the place and calls preventDefault). It returns true when
  // nothing took it (no host handler, or no CustomEvent in a test sandbox), and
  // the map then opens the workspace's own page, where the full card is.
  function announceWaitShow(node, detail) {
    if (!node || typeof node.dispatchEvent !== 'function') return true;
    if (typeof CustomEvent !== 'function') return true;
    return node.dispatchEvent(
      new CustomEvent('ori:map-wait-show', { bubbles: true, cancelable: true, detail: detail })
    );
  }

  function focusDistrictTag(container, groupId) {
    if (!container || typeof container.querySelector !== 'function') return;
    if (!isSafeSelectorValue(groupId)) return;
    var tag = container.querySelector('.ws-map-district-tag[data-ws-id="' + groupId + '"]');
    if (tag && typeof tag.focus === 'function') tag.focus();
  }

  // activateWaitMark is the mark's click, from a pointer, Enter or Space (rule
  // 3). One wait asks the host to open that agent's line, else opens the
  // workspace's page. Several expand the group when it is collapsed on this map
  // and the layout can be saved, else open the place's page as its Open
  // control does. Nothing here runs unless a person activated the mark.
  function activateWaitMark(container, mark) {
    var placeId = mark.getAttribute('data-wait-mark');
    var place = placeId ? waitPlaces[placeId] : null;
    if (!place || !place.ids.length) return;
    var state = lastMount && lastMount.container === container ? lastMount.state : null;
    if (place.ids.length === 1) {
      var id = place.ids[0];
      var wait = folderAgentWaits[id] || {};
      var open = announceWaitShow(mark, {
        workspaceId: id,
        placeId: placeId,
        placeKind: place.kind,
        ids: [id],
        count: 1,
        own: place.own,
        phase: wait.phase || '',
        agent: wait.agent || ''
      });
      if (open) openThroughHost(id, state);
      return;
    }
    if (place.kind === 'district' && place.collapsed && !isMapReadOnly()) {
      void setGroupCollapsed(container, placeId, false).then(function () {
        focusDistrictTag(container, placeId);
      });
      return;
    }
    openThroughHost(placeId, state);
  }

  function bindWaitMark(container, mark) {
    if (!mark || typeof mark.addEventListener !== 'function') return;
    mark.addEventListener('click', function (event) {
      if (event && event.preventDefault) event.preventDefault();
      if (event && event.stopPropagation) event.stopPropagation();
      activateWaitMark(container, mark);
    });
  }

  function bindWaitMarks(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return;
    Array.prototype.forEach.call(container.querySelectorAll('[data-wait-mark]'), function (mark) {
      bindWaitMark(container, mark);
    });
  }

  function elementHasFocus(el) {
    return !!el && typeof document !== 'undefined' && !!document && document.activeElement === el;
  }

  function elementPoint(el) {
    var style = (el && el.style) || {};
    return { left: parseFloat(style.left) || 0, top: parseFloat(style.top) || 0 };
  }

  // syncWaitMark makes one place's mark match the current waits, in place. A
  // mark that is still needed has only its words, name and count rewritten
  // where they differ: the element is never replaced or moved, so a mark that
  // has the keyboard keeps it. A new mark is inserted right after its place
  // without taking focus. A mark that goes hands focus to its place first.
  function syncWaitMark(container, placeEl, placeId, placeName, placed) {
    var text = waitMarkText(placeId);
    var mark = isSafeSelectorValue(placeId)
      ? container.querySelector('[data-wait-mark="' + placeId + '"]')
      : null;
    if (!text) {
      if (!mark) return;
      if (elementHasFocus(mark) && placeEl && typeof placeEl.focus === 'function') {
        placeEl.focus({ preventScroll: true });
      }
      if (mark.parentNode) mark.parentNode.removeChild(mark);
      return;
    }
    if (mark) {
      var words = mark.querySelector('.ws-map-wait-words');
      if (words && words.textContent !== text) words.textContent = text;
      var name = waitMarkName(placeId, placeName);
      if (mark.getAttribute('aria-label') !== name) mark.setAttribute('aria-label', name);
      var count = String(waitPlaces[placeId].ids.length);
      if (mark.getAttribute('data-wait-count') !== count)
        mark.setAttribute('data-wait-count', count);
      return;
    }
    if (!canBuildElements() || !placeEl || !placeEl.parentNode) return;
    var holder = document.createElement('div');
    holder.innerHTML = waitMarkHTML(placeId, placeName, placed);
    var fresh = holder.firstElementChild || holder.firstChild;
    if (!fresh) return;
    placeEl.parentNode.insertBefore(fresh, placeEl.nextSibling);
    bindWaitMark(container, fresh);
  }

  // syncWaitPlace brings one place (a tile or a district header) in step with
  // the current roll-up: its mark, its has-wait-mark class, and its accessible
  // name, which carries the same words.
  function syncWaitPlace(container, placeId) {
    var drawn = waitIndex && waitIndex.drawn ? waitIndex.drawn[placeId] : null;
    if (!drawn || !isSafeSelectorValue(placeId)) return;
    if (drawn.kind === 'tile') {
      var tile = activityElement(container, { kind: 'tile', id: placeId });
      if (!tile) return;
      var ws = findWs(activityWorkspaces(), placeId);
      if (tile.classList) tile.classList.toggle('has-wait-mark', !!waitMarkText(placeId));
      syncWaitMark(container, tile, placeId, ws && ws.name, elementPoint(tile));
      // The tile's name carries the words too; patchTileStatus rewrites it
      // (and the status line) the way an activity change does.
      patchTileStatus(
        tile,
        placeId,
        aggregateActivity({ key: 'ws:' + placeId, kind: 'tile', id: placeId }),
        true
      );
      return;
    }
    var districtEl = activityElement(container, { kind: 'district', id: placeId });
    var record = ((visibleLayout && visibleLayout.districts) || []).filter(function (item) {
      return item.id === placeId;
    })[0];
    var tag = districtEl && districtEl.querySelector('.ws-map-district-tag');
    if (!tag || !record) return;
    // The header wraps only while it holds a mark.
    if (tag.parentNode && tag.parentNode.classList) {
      tag.parentNode.classList.toggle('has-wait-mark', !!waitMarkText(placeId));
    }
    syncWaitMark(container, tag, placeId, record.ws && record.ws.name, null);
    var label = districtTagLabel({
      ws: record.ws,
      memberCount: record.memberCount,
      nested: !!record.parentId
    });
    if (tag.getAttribute('aria-label') !== label) tag.setAttribute('aria-label', label);
  }

  // updateFolderAgentWaits is the host's in-place entry point (rule 6): it takes
  // a fresh waits snapshot, keeps it in the mount state so a later re-mount
  // (the layout settling, the HQ status) draws the same marks, and patches only
  // the places whose mark changed. A wait that appears or clears never
  // re-mounts the map, so the camera and the selection are untouched. It
  // returns false when this container is not the mounted map.
  function updateFolderAgentWaits(container, snapshot) {
    if (!container || !lastMount || lastMount.container !== container) return false;
    var before = waitPlaces;
    setFolderAgentWaits(snapshot);
    lastMount.state = Object.assign({}, lastMount.state, { folderAgentWaits: folderAgentWaits });
    waitPlaces = rollUpFolderAgentWaits(folderAgentWaits, waitIndex);
    var seen = Object.create(null);
    Object.keys(before)
      .concat(Object.keys(waitPlaces))
      .forEach(function (placeId) {
        if (seen[placeId]) return;
        seen[placeId] = true;
        syncWaitPlace(container, placeId);
      });
    return true;
  }

  // updateFolderAgentLines is the same for a tile's live status line (rule 7):
  // a member that is looking, setting up or learning shows it without the map
  // being redrawn.
  function updateFolderAgentLines(container, snapshot) {
    if (!container || !lastMount || lastMount.container !== container) return false;
    var before = folderAgentLines;
    setFolderAgentLines(snapshot);
    lastMount.state = Object.assign({}, lastMount.state, { folderAgentLines: snapshot });
    var seen = Object.create(null);
    Object.keys(before)
      .concat(Object.keys(folderAgentLines))
      .forEach(function (id) {
        if (seen[id] || !isSafeSelectorValue(id)) return;
        seen[id] = true;
        var tile = activityElement(container, { kind: 'tile', id: id });
        if (!tile) return;
        patchTileStatus(
          tile,
          id,
          aggregateActivity({ key: 'ws:' + id, kind: 'tile', id: id }),
          true
        );
      });
    return true;
  }

  function setSongFacts(snapshot) {
    songFacts = Object.create(null);
    if (!snapshot || typeof snapshot !== 'object') return;
    Object.keys(snapshot).forEach(function (id) {
      var text = typeof snapshot[id] === 'string' ? snapshot[id].replace(/\s+/g, ' ').trim() : '';
      if (!id || !text) return;
      songFacts[id] =
        text.length > SONG_FACTS_MAX ? text.slice(0, SONG_FACTS_MAX - 1).trim() + '…' : text;
    });
  }

  // What a scoped (group page) map says on its empty lot when the group is a
  // Home whose library has projects to set up (folder-to-map-handoff FR-6):
  // { shelf, toSetUp }. The host reads the library summary; the map only
  // draws it, and the button hands the group back to the host.
  var libraryEmptyState = null;

  function setLibraryEmptyState(state) {
    libraryEmptyState = null;
    if (!state || typeof state !== 'object') return;
    // A Base whose Overview asks which songs the owner works on: no shelf
    // count, a quiet lot with Add song (music-base-active-songs).
    if (state.quiet === true) {
      var active = Array.isArray(state.active) ? state.active.length : 0;
      libraryEmptyState = {
        quiet: true,
        toSetUp:
          typeof state.toSetUp === 'number' && isFinite(state.toSetUp) && state.toSetUp > 0
            ? Math.floor(state.toSetUp)
            : 0,
        active: active,
        noun: String(state.noun || 'song'),
        nouns: String(state.nouns || 'songs')
      };
      return;
    }
    var shelf = state.shelf;
    var toSetUp = state.toSetUp;
    if (
      typeof toSetUp !== 'number' ||
      !isFinite(toSetUp) ||
      toSetUp < 1 ||
      Math.floor(toSetUp) !== toSetUp
    )
      return;
    libraryEmptyState = {
      shelf: typeof shelf === 'number' && isFinite(shelf) && shelf >= toSetUp ? shelf : toSetUp,
      toSetUp: toSetUp
    };
  }

  // The empty-lot copy: the library count and a Set up button when the Home
  // has projects waiting, else the build copy. Exported for tests.
  function scopedEmptyHTML(groupId, extraClass, styleAttr) {
    var open =
      '<p class="ws-map-scoped-empty' +
      (extraClass || '') +
      '" role="status"' +
      (styleAttr || '') +
      '>';
    if (!libraryEmptyState) {
      return open + 'No members yet. Build a workspace here or add an existing one.</p>';
    }
    if (libraryEmptyState.quiet) {
      var quiet = libraryEmptyState;
      return (
        open +
        '<span class="ws-map-scoped-empty-count">No ' +
        escapeHtml(quiet.noun) +
        ' workspaces yet.</span>' +
        (quiet.active
          ? '<button type="button" class="ws-map-scoped-setup" data-setup-active="' +
            escapeHtml(groupId) +
            '">Add ' +
            quiet.active +
            ' active ' +
            escapeHtml(quiet.active === 1 ? quiet.noun : quiet.nouns) +
            '</button>'
          : '') +
        (quiet.toSetUp
          ? '<button type="button" class="ws-map-scoped-setup is-secondary" data-setup-projects="' +
            escapeHtml(groupId) +
            '">Add ' +
            escapeHtml(quiet.noun) +
            '</button>'
          : '') +
        '</p>'
      );
    }
    var shelf = libraryEmptyState.shelf;
    var count = libraryEmptyState.toSetUp;
    return (
      open +
      '<span class="ws-map-scoped-empty-count">' +
      shelf +
      (shelf === 1 ? ' project' : ' projects') +
      ' on the shelf · <b>' +
      count +
      '</b> to put on the map</span>' +
      '<button type="button" class="ws-map-scoped-setup" data-setup-projects="' +
      escapeHtml(groupId) +
      '">Put on the map…</button></p>'
    );
  }

  // A sibling of the district tag, never nested in it: a control inside a
  // control is invalid, and selecting a group is a different intention. It
  // gets its own line above the header row (see .ws-map-district-notice), so
  // a one-cell Home keeps its name and its three controls exactly as before.
  function libraryBadgeHTML(groupId) {
    var badge = groupId ? libraryBadges[groupId] : null;
    if (!badge) return '';
    return (
      '<span class="ws-map-district-notice">' +
      '<button type="button" class="ws-map-district-library-badge" data-library-badge="' +
      escapeHtml(groupId) +
      '" data-library-route="' +
      escapeHtml(badge.route) +
      '" aria-label="' +
      escapeHtml(badge.label) +
      '" title="' +
      escapeHtml(badge.label) +
      '">' +
      escapeHtml(badge.text) +
      '</button></span>'
    );
  }

  /**
   * What the economy says about one workspace's tile.
   *
   * Pure, and exported for tests: the Farms belonging to this workspace (each
   * with its cadence tier name), and how many finished runs are waiting to be
   * collected there.
   */
  function economyTileView(workspaceId) {
    var id = String(workspaceId || '');
    var farms = [];
    if (id) {
      for (var i = 0; i < economyFarms.length; i++) {
        var farm = economyFarms[i];
        if (farm && String(farm.workspace_id || '') === id) farms.push(farm);
      }
    }
    var pending = Number(id ? economyPendingByWorkspace[id] : 0);
    if (!isFinite(pending) || pending < 0) pending = 0;
    return { farms: farms, pending: Math.floor(pending) };
  }

  /**
   * The Farm badge and the harvest pile, for the tile's badge slot (FR36, FR38).
   *
   * The badge reads "Farm" for one and "Farm xN" for more, and its title lists
   * each Farm's name and cadence — so a user can see how often a workspace's
   * routines run without opening a single task (FR38). The pile reads "+N" and
   * carries a spoken label, because "+3" alone tells a screen reader nothing.
   */
  function economyBadgesHTML(workspaceId) {
    var view = economyTileView(workspaceId);
    var html = '';
    if (view.farms.length) {
      var titleLines = view.farms.map(function (farm) {
        var name = String((farm && farm.name) || 'Farm');
        var tier = String((farm && farm.tier_name) || '').trim();
        return tier ? name + ' — ' + tier : name;
      });
      html +=
        '<span class="ws-map-tile-farm-badge" title="' +
        escapeHtml(titleLines.join('\n')) +
        '">' +
        (view.farms.length === 1 ? 'Farm' : 'Farm ×' + view.farms.length) +
        '</span>';
    }
    if (view.pending > 0) {
      // role="button" with tabindex="-1" rather than a real <button>: this lives
      // inside the tile's own <button>, and a focusable control nested in a
      // control is invalid. The tile's H key is the keyboard route (see
      // bindTiles), the same shape the bulk-select corner box already uses.
      html +=
        '<span class="ws-map-tile-harvest" data-harvest-pile role="button" tabindex="-1" ' +
        'aria-label="' +
        view.pending +
        (view.pending === 1 ? ' run to harvest' : ' runs to harvest') +
        '" title="Ready to harvest — click to see which Farms">+' +
        view.pending +
        '</span>';
    }
    return html;
  }

  function hqSiteView(status) {
    // The reserved site is a Home landmark; a group's own map never draws it.
    if (scopeGroupId) return { show: false };
    if (!status || status.valid) return { show: false };
    var repair = !!status.workspace_id;
    var resumable = !!(personalAssistant && personalAssistant.state === 'provisioning_hq');
    var onboardingState = String(status.hq_onboarding_state || 'unseen');
    var view = {
      show: true,
      repair: repair,
      resumable: resumable,
      onboardingState: onboardingState,
      statusLabel: resumable ? 'Setup paused' : repair ? 'Needs repair' : 'Not created',
      title: resumable
        ? 'Personal HQ setup is paused'
        : repair
          ? 'Personal HQ needs repair'
          : 'Personal HQ has not been created',
      detail: resumable
        ? 'Resume to continue the Personal HQ setup with the settings you already confirmed.'
        : repair
          ? 'The workspace previously designated as your Personal HQ is no longer available. Build a replacement or choose another workspace.'
          : 'Create a home base for your daily brief, follow-ups, and a clear place to resume work.',
      showSkip: !resumable && !repair && onboardingState !== 'skipped',
      // Import remains available in every ordinary state. It is withdrawn only
      // during the guided stage below, where importing a workspace would
      // silently rebind an existing one as the hired assistant's HQ.
      showImport: !resumable,
      assistantName: '',
      // The accessible status; the visible flag stays short.
      statusText: resumable ? 'Setup paused' : repair ? 'Needs repair' : 'Not created'
    };

    // A new user has nothing to have "not created" yet. Before the HQ exists
    // and while the assistant is still being met or has just been hired, the
    // site says where the HQ begins instead of naming an absence
    // (assistant-hq-onboarding 1.3). Repair, paused setup, an unknown
    // relationship and every later state keep their existing label.
    if (!resumable && !repair && personalAssistantIsNew()) {
      view.statusLabel = 'Starts here';
      view.statusText = 'Your Personal HQ starts here';
    }

    // Before an assistant is hired there is no HQ to build here: the HQ is the
    // assistant's home base, so the site offers only meeting the assistant.
    // Build, Import and Not now return once the assistant is hired.
    if (!resumable && !repair && personalAssistantHiring()) {
      view.hireFirst = true;
      view.title = 'Your Personal HQ starts here';
      view.detail =
        'Meet your assistant first. Your HQ is their home base, and you build it together next.';
      view.showImport = false;
      view.showSkip = false;
    }

    // A hired assistant with no home base yet. The site names its subject and
    // offers only the safe build path. Every other state — repair, import,
    // legacy, skipped outside this stage — keeps its existing copy exactly.
    if (!resumable && !repair && personalAssistantNeedsHQ()) {
      var who = String((personalAssistant && personalAssistant.displayName) || '').trim();
      view.guided = true;
      view.assistantName = who;
      view.title = who ? 'Build ' + who + '’s Personal HQ' : 'Build your assistant’s Personal HQ';
      view.detail = who
        ? who +
          ' is hired and has no home base yet. This becomes ' +
          who +
          '’s Personal HQ: where your daily brief is prepared, follow-ups are tracked, and you resume work.'
        : 'Your assistant is hired and has no home base yet. This becomes its Personal HQ: where your daily brief is prepared, follow-ups are tracked, and you resume work.';
      view.showImport = false;
      // showSkip is unchanged from the generic case: an already-deferred quest
      // has nothing left to defer, and Home carries the Resume mission.
    }
    return view;
  }

  // Bounded relationship facts the site needs to name its subject. Set by
  // personal-hq-onboarding.js, which already owns the HQ status handoff. The map
  // never fetches this itself and never holds anything beyond these two fields.
  var personalAssistant = null;

  function personalAssistantNeedsHQ() {
    if (!personalAssistant) return false;
    return personalAssistant.state === 'needs_hq' || personalAssistant.state === 'provisioning_hq';
  }

  function personalAssistantHiring() {
    if (!personalAssistant) return false;
    return personalAssistant.state === 'needs_hire' || personalAssistant.state === 'hiring';
  }

  function personalAssistantIsNew() {
    if (!personalAssistant) return false;
    var s = personalAssistant.state;
    return s === 'needs_hire' || s === 'hiring' || s === 'needs_hq';
  }

  function setPersonalAssistant(relationship) {
    var next = relationship
      ? {
          state: String(relationship.state || '').trim(),
          displayName: String(relationship.display_name || relationship.displayName || '').trim()
        }
      : null;
    var changed =
      (!personalAssistant && next) ||
      (personalAssistant && !next) ||
      (personalAssistant &&
        next &&
        (personalAssistant.state !== next.state ||
          personalAssistant.displayName !== next.displayName));
    personalAssistant = next;
    // The site's copy and actions depend on this, so a change must re-render.
    if (changed && lastMount) setHQStatus(hqStatus);
  }

  function hasHQFocusIntent() {
    if (!window.location || !window.location.search) return false;
    var params = new URLSearchParams(window.location.search);
    return params.get('focus') === 'personal-hq' || params.get('hq_onboarding') === '1';
  }

  function setHQStatus(status) {
    hqStatus = status || null;
    hqWorkspaceId = hqStatus && hqStatus.valid ? hqStatus.workspace_id : null;
    // mount() announces a focus-intent selection itself, exactly once. Remember
    // whether this call is the one that consumed it, so the refresh below does
    // not announce the same selection a second time.
    var focusPending = !hqFocusConsumed;
    if (lastMount) mount(lastMount.container, lastMount.state);
    var announcedByMount = focusPending && hqFocusConsumed && selectedId === HQ_SITE_ID;

    // The host renders the site's own choices — cockpit mode has no map-owned
    // overview panel — from a view it was handed once. A status change rewrites
    // that view, so without this the rail keeps offering stale actions: "Not
    // now" survives being clicked, and a repaired HQ still reads as broken.
    var opts = lastMount && lastMount.state;
    if (
      !announcedByMount &&
      selectedId === HQ_SITE_ID &&
      opts &&
      typeof opts.onSelectHQSite === 'function'
    ) {
      opts.onSelectHQSite(hqSiteView(hqStatus), { passive: true });
    }
  }

  // Ids checked for a bulk operation (multi-select), remembered across re-mounts.
  // Distinct from selectedId: selectedId drives the Overview preview, while this
  // set drives the multi-select action bar. Only plain workspace tiles (not
  // group districts) can be multi-selected.
  var multiSelected = Object.create(null);

  function multiIds() {
    return Object.keys(multiSelected);
  }
  function multiCount() {
    return multiIds().length;
  }

  // Curated cottage palettes, picked by stable id hash so a workspace keeps its
  // colour across refresh, add, and remove.
  //
  // Warm and earthy — plaster walls under a tiled roof — to match the cozy
  // visual language (PRD FR-3). Colour is decoration only: it is derived from
  // the workspace id and says nothing about status, which is carried by the
  // text flag and LED beside the tile (FR-6/FR-7).
  //
  // `wall`/`wallShade` are the two lit sides, `roof`/`roofShade` the two roof
  // planes, `trim` the door and window frame, `plot` the ground the cottage
  // sits on.
  var PALETTE = [
    // slate blue
    {
      key: '#6f96b8',
      plot: '#3a4a52',
      wall: '#cfd8de',
      wallShade: '#a8b6bf',
      roof: '#4d6f88',
      roofShade: '#3a566b',
      trim: '#2f4657'
    },
    // gold
    {
      key: '#d3a44a',
      plot: '#4d4126',
      wall: '#ecdfc2',
      wallShade: '#c8b795',
      roof: '#a8762c',
      roofShade: '#835b20',
      trim: '#5b3f16'
    },
    // clay
    {
      key: '#c0714c',
      plot: '#4c3428',
      wall: '#eddbcd',
      wallShade: '#c9b0a0',
      roof: '#a2543a',
      roofShade: '#7d3f2b',
      trim: '#57291c'
    },
    // plum
    {
      key: '#8f78ad',
      plot: '#3f3550',
      wall: '#ded6e6',
      wallShade: '#b8adc4',
      roof: '#6b568a',
      roofShade: '#52416b',
      trim: '#3a2d4d'
    },
    // moss
    {
      key: '#6a9a5f',
      plot: '#33452f',
      wall: '#dde6d3',
      wallShade: '#b5c2aa',
      roof: '#4c7444',
      roofShade: '#3a5a34',
      trim: '#2a4125'
    },
    // teal
    {
      key: '#5c9aa3',
      plot: '#2f474a',
      wall: '#d5e4e4',
      wallShade: '#adc2c3',
      roof: '#417078',
      roofShade: '#32565c',
      trim: '#24403f'
    }
  ];

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // FNV-1a — stable hash so a workspace keeps its spot across refresh/add/remove.
  function hashKey(id) {
    var h = 2166136261;
    var s = String(id || '');
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function isGroup(ws) {
    return (
      String((ws && ws.kind) || '')
        .trim()
        .toLowerCase() === 'group'
    );
  }

  function paletteFor(id) {
    return PALETTE[hashKey(id) % PALETTE.length];
  }

  function opsModeLabel(mode) {
    switch (
      String(mode || '')
        .trim()
        .toLowerCase()
    ) {
      case 'guided':
        return 'Guided';
      case 'direct':
        return 'Direct';
      case 'plan_then_execute':
        return 'Autonomous';
      case '':
        return '';
      default:
        return String(mode).charAt(0).toUpperCase() + String(mode).slice(1);
    }
  }

  function findWs(workspaces, id) {
    if (!id || !Array.isArray(workspaces)) return null;
    for (var i = 0; i < workspaces.length; i++) {
      if (workspaces[i] && workspaces[i].id === id) return workspaces[i];
    }
    return null;
  }

  function initials(name) {
    var parts = String(name || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  // Default selection = most recently updated workspace (fallback: first present).
  function pickDefaultSelection(workspaces) {
    var list = (Array.isArray(workspaces) ? workspaces : []).filter(function (w) {
      return w && w.id;
    });
    if (!list.length) return '';
    var best = list[0];
    list.forEach(function (w) {
      if (String(w.updated_at || '') > String(best.updated_at || '')) best = w;
    });
    return best.id;
  }

  /**
   * Pure, stable, no-overlap arrangement in grid cells.
   *
   * This is no longer the map's layout — it is the *seed* for automatic
   * placement (FR-21). It decides the order and relative arrangement of records
   * that have never been placed by hand; computeWorldLayout turns those cells
   * into world coordinates and lets any saved anchor override them. The cell
   * ordering is keyed by a hash of each immutable ID, so it does not depend on
   * the order the API returned records in (FR-19).
   *
   * @returns {{tiles: Array, districts: Array, cols: number, rows: number}}
   */
  function computeMapLayout(workspaces, options) {
    var opts = options || {};
    var maxCols = Math.max(1, opts.maxCols || FALLBACK_COLS);
    var list = (Array.isArray(workspaces) ? workspaces : []).filter(function (w) {
      return w && w.id;
    });

    var byId = {};
    list.forEach(function (w) {
      byId[w.id] = w;
    });

    function parentGroupId(w) {
      var pid = (w && w.parent_id) || '';
      return pid && byId[pid] && isGroup(byId[pid]) ? pid : '';
    }
    function isTopGroup(w) {
      return isGroup(w) && parentGroupId(w) === '';
    }
    // A group directly inside a top-level group (a folder workspace inside its
    // Home) is drawn as a district within its parent's district, with its own
    // members inside it. One level only: a group inside a sub-district stays a
    // building, and its members stay loose, as every nested group did before.
    function isSubGroup(w) {
      var pid = parentGroupId(w);
      return isGroup(w) && pid !== '' && isTopGroup(byId[pid]);
    }

    var membersByGroup = {};
    var roots = [];
    list.forEach(function (w) {
      var pid = parentGroupId(w);
      if (pid && (isTopGroup(byId[pid]) || isSubGroup(byId[pid]))) {
        (membersByGroup[pid] = membersByGroup[pid] || []).push(w);
      } else {
        roots.push(w);
      }
    });

    function byHash(a, b) {
      var ha = hashKey(a.id),
        hb = hashKey(b.id);
      if (ha !== hb) return ha - hb;
      return a.id < b.id ? -1 : 1;
    }
    roots.sort(byHash);
    // On Home, keep multi-cell previews together. Fill smaller gaps with
    // ordinary buildings instead of forcing every wide Base onto a new row.
    if (opts.plots) {
      const rank = row => opts.plots.get(row.id)?.priority || 0;
      roots.sort((a, b) => rank(b) - rank(a));
    }
    Object.keys(membersByGroup).forEach(function (g) {
      membersByGroup[g].sort(byHash);
    });

    // A block of n member cells, as square as the column limit allows.
    function memberBlock(n) {
      var cells = Math.max(n, 1);
      var w = Math.min(maxCols, Math.ceil(Math.sqrt(cells)));
      return { w: w, h: Math.ceil(cells / w) };
    }

    // each root becomes an "island" with a cell footprint
    var islands = roots.map(function (w) {
      if (isGroup(w)) {
        var members = membersByGroup[w.id] || [];
        var subs = members.filter(isSubGroup);
        if (!subs.length) {
          var block = opts.plots?.get(w.id) || memberBlock(members.length);
          return { kind: 'group', ws: w, members: members, subs: [], w: block.w, h: block.h };
        }
        // Sub-districts first, each a block of its own members, then the
        // parent's own buildings one cell each, shelf-packed inside the island.
        var leaves = members.filter(function (m) {
          return !isSubGroup(m);
        });
        var parts = subs
          .map(function (sub) {
            var own = membersByGroup[sub.id] || [];
            var size = opts.plots?.get(sub.id) || memberBlock(own.length);
            return { sub: sub, members: own, w: size.w, h: size.h };
          })
          .concat(
            leaves.map(function (leaf) {
              return { leaf: leaf, w: 1, h: 1 };
            })
          );
        var cellCount = parts.reduce(function (sum, part) {
          return sum + part.w * part.h;
        }, 0);
        var width = Math.min(
          maxCols,
          Math.max(
            Math.ceil(Math.sqrt(cellCount)),
            parts.reduce(function (widest, part) {
              return Math.max(widest, part.w);
            }, 1)
          )
        );
        var c = 0,
          r = 0,
          shelf = 0;
        parts.forEach(function (part) {
          if (c + part.w > width) {
            r += shelf;
            c = 0;
            shelf = 0;
          }
          part.col = c;
          part.row = r;
          c += part.w;
          shelf = Math.max(shelf, part.h);
        });
        return {
          kind: 'group',
          ws: w,
          parts: parts,
          members: [],
          subs: subs,
          w: width,
          h: Math.max(1, r + shelf)
        };
      }
      return { kind: 'ws', ws: w, members: [], w: 1, h: 1 };
    });

    // shelf-pack islands into a maxCols-wide grid (no overlap, clean rows)
    var tiles = [];
    var districts = [];
    var col = 0,
      shelfRow = 0,
      shelfHeight = 0,
      usedCols = 0,
      totalRows = 0;

    islands.forEach(function (isl) {
      var w = Math.min(isl.w, maxCols);
      if (col + w > maxCols) {
        shelfRow += shelfHeight;
        col = 0;
        shelfHeight = 0;
      }
      // On later shelves leave a lot for the group's sign, instead of drawing
      // its controls across the preceding row. Saved anchors still win.
      var signRows = isl.kind === 'group' && !opts.plots?.has(isl.ws.id) && shelfRow > 0 ? 1 : 0;
      var baseCol = col,
        baseRow = shelfRow + signRows;
      if (isl.kind === 'group' && isl.parts) {
        districts.push({ id: isl.ws.id, ws: isl.ws, col: baseCol, row: baseRow, w: w, h: isl.h });
        isl.parts.forEach(function (part) {
          var partCol = baseCol + part.col;
          var partRow = baseRow + part.row;
          if (part.leaf) {
            tiles.push({
              id: part.leaf.id,
              ws: part.leaf,
              groupId: isl.ws.id,
              col: partCol,
              row: partRow
            });
            return;
          }
          districts.push({
            id: part.sub.id,
            ws: part.sub,
            parentId: isl.ws.id,
            col: partCol,
            row: partRow,
            w: part.w,
            h: part.h
          });
          part.members.forEach(function (m, i) {
            tiles.push({
              id: m.id,
              ws: m,
              groupId: part.sub.id,
              col: partCol + (i % part.w),
              row: partRow + Math.floor(i / part.w)
            });
          });
        });
      } else if (isl.kind === 'group') {
        districts.push({ id: isl.ws.id, ws: isl.ws, col: baseCol, row: baseRow, w: w, h: isl.h });
        isl.members.forEach(function (m, i) {
          tiles.push({
            id: m.id,
            ws: m,
            groupId: isl.ws.id,
            col: baseCol + (i % w),
            row: baseRow + Math.floor(i / w)
          });
        });
      } else {
        tiles.push({ id: isl.ws.id, ws: isl.ws, groupId: '', col: baseCol, row: baseRow });
      }
      col += w;
      shelfHeight = Math.max(shelfHeight, signRows + isl.h);
      usedCols = Math.max(usedCols, col);
      totalRows = Math.max(totalRows, baseRow + isl.h);
    });

    return {
      tiles: tiles,
      districts: districts,
      cols: Math.max(1, Math.min(maxCols, usedCols)),
      rows: Math.max(1, totalRows)
    };
  }

  // ---------- world placement ----------

  // Anchors are compared on a rounded key so "the same point" means the same
  // thing to the uniqueness check as it does to the eye. Exact float equality
  // would let two buildings sit a millionth of a unit apart and both claim to be
  // unique (FR-20).
  function anchorKey(point) {
    return Math.round(point.x * 2) / 2 + ',' + Math.round(point.y * 2) / 2;
  }

  /**
   * FallbackGrid hands out automatic anchors.
   *
   * It walks a fixed-width grid of world cells in a deterministic order and
   * skips any cell already claimed, so two records can never be handed the same
   * anchor and no building is ever placed under another one's hit target
   * (FR-20). The grid can be based anywhere: placing new records relative to the
   * content that already exists is what keeps an externally created workspace
   * visible instead of stranding it at a distant origin the user panned away
   * from years ago (FR-24).
   */
  function createFallbackGrid(origin, columns = FALLBACK_COLS) {
    var claimed = Object.create(null);
    var cursor = 0;
    function claim(point) {
      claimed[anchorKey(point)] = true;
      return point;
    }
    return {
      claim: claim,
      // cell translates a seed cell from computeMapLayout into world space. The
      // whole seeded arrangement moves with the origin, so its relative shape —
      // which records sit beside which — is preserved wherever it is based.
      cell: function (col, row, base) {
        var from = base || origin;
        return { x: from.x + col * CELL_W, y: from.y + row * CELL_H };
      },
      // next returns the next unclaimed cell, scanning row by row from the
      // grid's base. The cursor only moves forward, so assigning N records
      // costs one pass rather than N scans.
      next: function () {
        for (;;) {
          var col = cursor % columns;
          var row = Math.floor(cursor / columns);
          cursor += 1;
          var point = { x: origin.x + col * CELL_W, y: origin.y + row * CELL_H };
          if (!claimed[anchorKey(point)]) return claim(point);
        }
      },
      // place takes the record's preferred point, or the next free cell when
      // something already occupies it.
      place: function (point) {
        return claimed[anchorKey(point)] ? this.next() : claim(point);
      }
    };
  }

  // fallbackOrigin decides where automatic placement starts.
  //
  // With no saved anchors at all — a legacy map opened for the first time — it
  // is the classic (PAD, PAD) corner, so nothing appears to have moved (FR-18).
  // Once the user has placed anything, new records appear one row below their
  // arranged content instead of back at an origin they may have panned far away
  // from (FR-24).
  function fallbackOrigin(savedAnchors) {
    var ids = Object.keys(savedAnchors);
    if (!ids.length) return { x: PAD, y: PAD };
    var minX = Infinity;
    var maxY = -Infinity;
    ids.forEach(function (id) {
      var point = savedAnchors[id];
      if (point.x < minX) minX = point.x;
      if (point.y > maxY) maxY = point.y;
    });
    return { x: minX, y: maxY + CELL_H };
  }

  // groupAffinityOrigin places an unplaced member beneath the cluster its group
  // already occupies, so a workspace created into a moved district joins that
  // district rather than appearing across the world from it (FR-24).
  function groupAffinityOrigin(groupId, placedByGroup) {
    var cluster = placedByGroup[groupId];
    if (!cluster) return null;
    return { x: cluster.minX, y: cluster.maxY + CELL_H };
  }

  /**
   * Resolve every record's world anchor: saved coordinates win, everything else
   * gets a deterministic automatic one (FR-17, FR-18).
   *
   * Pure and viewport-independent by construction — nothing in here reads a
   * container size, a breakpoint, or the order the API happened to return
   * records in, which is what lets a resize, a filter, a Map/Tree switch, or a
   * data refresh leave every coordinate exactly where it was (FR-13, FR-19).
   *
   * @param {Array} workspaces enriched workspace summaries
   * @param {object} [options] { positions, viewport, hqSite }
   */
  function computeWorldLayout(workspaces, options) {
    var opts = options || {};
    var savedInput = opts.positions || {};
    var viewport = opts.viewport || DEFAULT_VIEWPORT;
    // Fit three wide previews side by side. This projection never supplies
    // coordinates for Move, placement, grouping or the saved layout.
    const columns = opts.plots?.size > 1 ? 9 : FALLBACK_COLS;
    var grid = computeMapLayout(workspaces, { maxCols: columns, plots: opts.plots });

    // 1. Keep only saved anchors that are safe numbers AND belong to a record
    //    this map is actually drawing. A coordinate for a trashed or deleted
    //    workspace stays in the layout record for restore, but it must not
    //    influence anything drawn now (FR-26).
    var present = Object.create(null);
    grid.tiles.forEach(function (tile) {
      present[tile.id] = true;
    });
    grid.districts.forEach(function (district) {
      present[district.id] = true;
    });
    // A populated district's frame comes from its members, so its own stored
    // anchor is not part of the layout any more (#346 FR-16, FR-25). Dropping it
    // here rather than only at draw time is what keeps a stale anchor out of
    // fallbackOrigin and out of the cell scan too — otherwise a group anchor
    // left far below the arranged content would still push new records and the
    // Personal HQ site down there, and Fit all would still zoom out to reach
    // them.
    // A sub-district (a group drawn inside its parent's district) names its
    // parent here. Its members also belong to the parent's cluster and frame.
    var districtParent = Object.create(null);
    grid.districts.forEach(function (district) {
      if (district.parentId) districtParent[district.id] = district.parentId;
    });
    var populatedGroups = Object.create(null);
    grid.tiles.forEach(function (tile) {
      if (!tile.groupId) return;
      populatedGroups[tile.groupId] = true;
      if (districtParent[tile.groupId]) populatedGroups[districtParent[tile.groupId]] = true;
    });
    // A district holding a sub-district takes its frame from that district,
    // even when neither holds a building yet.
    Object.keys(districtParent).forEach(function (id) {
      populatedGroups[districtParent[id]] = true;
    });

    var saved = Object.create(null);
    Object.keys(savedInput).forEach(function (id) {
      if (!present[id] || populatedGroups[id]) return;
      var point = safePoint(savedInput[id]);
      if (point) saved[id] = point;
    });

    var placer = createFallbackGrid(fallbackOrigin(saved), columns);
    // Saved anchors are claimed before any automatic one is handed out, so
    // automatic placement can never land on top of a building the user placed.
    Object.keys(saved).forEach(function (id) {
      placer.claim(saved[id]);
    });

    // 2. Group anchors first: a member's automatic placement may want to sit
    //    near its district, which needs the district's anchor to exist.
    //
    //    Only an EMPTY district needs one. A populated district resolves its
    //    frame from its members, so handing it a fallback cell would claim
    //    space nothing draws in and shift every automatic placement after it.
    var districtAnchors = Object.create(null);
    var deferredSubDistricts = [];
    grid.districts.forEach(function (district) {
      if (populatedGroups[district.id]) return;
      var anchor = saved[district.id];
      if (!anchor && district.parentId) {
        // An empty sub-district sits beside its parent's buildings, which are
        // placed below; it takes its anchor once they have one.
        deferredSubDistricts.push(district);
        return;
      }
      if (anchor) {
        // A saved district still occupies a cell, so claim the one it covers.
        // Otherwise the automatic scan would hand that cell to a building and
        // park it inside the outline (FR-20).
        placer.claim({ x: anchor.x + DISTRICT_PAD_X, y: anchor.y + DISTRICT_PAD_Y });
      } else {
        // The group's own anchor is the outline's corner, offset from the cell
        // it occupies — otherwise an empty group and its first member would
        // compete for the same point (FR-82). The cell is what gets claimed,
        // because that is the space the district actually covers.
        var cell = placer.place(placer.cell(district.col, district.row));
        anchor = { x: cell.x - DISTRICT_PAD_X, y: cell.y - DISTRICT_PAD_Y };
      }
      // The HQ scan must not take a cell reserved for an automatic preview.
      if (opts.plots?.has(district.id)) {
        for (let r = 0; r < district.h; r++)
          for (let c = 0; c < district.w; c++)
            placer.claim(placer.cell(district.col + c, district.row + r));
      }
      districtAnchors[district.id] = anchor;
    });

    // 3. Buildings. Saved wins; otherwise the seeded cell if it is free, else
    //    the next free cell in the deterministic scan.
    var placedByGroup = Object.create(null);
    function recordCluster(groupId, anchor) {
      if (!groupId) return;
      // A sub-district's building is also part of its parent's cluster, so the
      // parent's next building goes beneath it rather than inside its frame.
      if (districtParent[groupId]) recordCluster(districtParent[groupId], anchor);
      var cluster = placedByGroup[groupId];
      if (!cluster) {
        placedByGroup[groupId] = { minX: anchor.x, maxY: anchor.y };
        return;
      }
      if (anchor.x < cluster.minX) cluster.minX = anchor.x;
      if (anchor.y > cluster.maxY) cluster.maxY = anchor.y;
    }
    grid.tiles.forEach(function (tile) {
      if (saved[tile.id]) recordCluster(tile.groupId, saved[tile.id]);
    });

    // A Home can be deliberately positioned while its library has no opened
    // projects. Until a member has its own saved anchor, that Home anchor is
    // the automatic cluster's origin, not a stale populated-group coordinate.
    // Resolve its unsited members oldest-first so opening another song cannot
    // reorder previous automatic anchors. Saved members always retain the
    // existing member-owned geometry rule; no persisted geometry is migrated.
    var homeMembers = Object.create(null);
    grid.districts.forEach(function (district) {
      var template = district.ws && district.ws.group_template;
      var homeAnchor = safePoint(savedInput[district.id]);
      if (!template || template.kind !== 'managed_home' || !homeAnchor) return;
      var members = grid.tiles.filter(function (tile) {
        return tile.groupId === district.id;
      });
      if (!members.length) return;
      members.sort(function (a, b) {
        var first = Date.parse(a.ws.created_at || '') || 0;
        var second = Date.parse(b.ws.created_at || '') || 0;
        return first - second || String(a.id).localeCompare(String(b.id));
      });
      homeMembers[district.id] = members;
      if (!placedByGroup[district.id]) {
        placedByGroup[district.id] = {
          minX: homeAnchor.x + DISTRICT_PAD_X,
          maxY: homeAnchor.y + DISTRICT_PAD_Y - CELL_H
        };
      }
    });
    var orderedTiles = grid.tiles.map(function (tile) {
      var members = homeMembers[tile.groupId];
      return members && members.length ? members.shift() : tile;
    });
    // Fill unplaced Base projects in the same rows as a sub-district.
    // Use the same rule on Home and on the Base map. A deliberately sited
    // Home retains its oldest-first placement above.
    const baseBlocks = new Set();
    const savedPoints = Object.values(saved);
    var districtCols = Object.create(null);
    grid.districts.forEach(function (district) {
      districtCols[district.id] = district.w;
      if (['base', 'music'].includes(district.ws?.navigation_kind) && !homeMembers[district.id])
        baseBlocks.add(district.id);
    });
    var subBlocks = Object.create(null);
    function placeInBlock(tile) {
      var block = subBlocks[tile.groupId];
      if (!block) {
        var cols = Math.max(1, districtCols[tile.groupId] || 1);
        // Beneath its own saved buildings when it has some; otherwise below its
        // parent's cluster (or at its seeded cell), lowered by its header band
        // so the frame starts where the building above it ends.
        var own = groupAffinityOrigin(tile.groupId, placedByGroup);
        var parent = own ? null : groupAffinityOrigin(districtParent[tile.groupId], placedByGroup);
        var base = own || parent || placer.cell(tile.col, tile.row);
        var band = own || !districtParent[tile.groupId] ? 0 : nestedHeaderBand(cols * CELL_W);
        block = subBlocks[tile.groupId] = {
          origin: { x: base.x, y: base.y + band },
          cols: cols,
          next: 0
        };
      }
      // A hand-placed building may be off-grid by just a few pixels. Check
      // its entire footprint before claiming a cell in the new Base block.
      const compact = baseBlocks.has(tile.groupId);
      for (;;) {
        const index = block.next++;
        const candidate = placer.cell(
          index % block.cols,
          Math.floor(index / block.cols),
          block.origin
        );
        if (compact && savedPoints.some(point => footprintsOverlap(point, candidate))) continue;
        return placer.place(candidate);
      }
    }
    var nodes = orderedTiles.map(function (tile) {
      var anchor = saved[tile.id];
      var isSaved = !!anchor;
      if (
        !anchor &&
        tile.groupId &&
        (districtParent[tile.groupId] || baseBlocks.has(tile.groupId))
      ) {
        anchor = placeInBlock(tile);
        recordCluster(tile.groupId, anchor);
      } else if (!anchor) {
        // A member of a group whose cluster already sits somewhere joins that
        // cluster; everything else takes its seeded cell in the fallback grid.
        var affinity = tile.groupId ? groupAffinityOrigin(tile.groupId, placedByGroup) : null;
        anchor = placer.place(
          affinity ? placer.cell(0, 0, affinity) : placer.cell(tile.col, tile.row)
        );
        recordCluster(tile.groupId, anchor);
      }
      return {
        id: tile.id,
        kind: 'workspace',
        ws: tile.ws,
        groupId: tile.groupId,
        x: anchor.x,
        y: anchor.y,
        saved: isSaved
      };
    });

    // An empty sub-district is still a place (FR15): it takes the cell beneath
    // its parent's cluster, or its seeded cell when the parent has none yet.
    deferredSubDistricts.forEach(function (district) {
      var affinity = groupAffinityOrigin(district.parentId, placedByGroup);
      var cell = placer.place(
        affinity ? placer.cell(0, 0, affinity) : placer.cell(district.col, district.row)
      );
      const plot = opts.plots?.get(district.id);
      if (plot) {
        for (let r = 0; r < plot.h; r++)
          for (let c = 0; c < plot.w; c++)
            recordCluster(district.parentId, placer.claim(placer.cell(c, r, cell)));
      } else recordCluster(district.parentId, cell);
      districtAnchors[district.id] = { x: cell.x - DISTRICT_PAD_X, y: cell.y - DISTRICT_PAD_Y };
    });

    // 4. District frames. Each district resolves ONE effective frame, and its
    //    top-left corner is both the visible outline and the logical anchor —
    //    there is no second hidden anchor that can enlarge what is drawn (#346
    //    FR-29, FR-46). A populated automatic district follows only its members,
    //    so a stale or fallback group anchor sitting far from them can no longer
    //    stretch the outline across empty world and drag Fit all out with it
    //    (FR-16, FR-25).
    var membersByGroup = Object.create(null);
    nodes.forEach(function (node) {
      if (!node.groupId) return;
      (membersByGroup[node.groupId] = membersByGroup[node.groupId] || []).push(node);
    });
    var presentations = opts.groupPresentations || null;
    var scope = opts.scope || null;
    // Sub-districts resolve first: a parent's frame has to contain them.
    var subFrames = Object.create(null);
    var resolveOrder = grid.districts
      .filter(function (district) {
        return !!district.parentId;
      })
      .concat(
        grid.districts.filter(function (district) {
          return !district.parentId;
        })
      );
    var resolved = Object.create(null);
    resolveOrder.forEach(function (district) {
      var record = presentations
        ? safePresentation(presentations[district.id])
        : presentationFor(district.id);
      if (scope && scope.groupId === district.id) {
        record = scopedGroupPresentation(record, scope.nested);
      }
      // A group's own page draws its sub-districts without a collapse control,
      // so they are always drawn expanded there.
      if (scope && district.parentId === scope.groupId && record.collapsed) {
        record = Object.assign({}, record, { collapsed: false });
      }
      var members = membersByGroup[district.id] || [];
      var children = grid.districts.filter(function (candidate) {
        return candidate.parentId === district.id;
      });
      // A collapsed district resolves its expanded frame anyway: its corner is
      // where the summary sits, and expanding has to restore exactly the
      // rectangle that was there before (#346 FR-114, FR-116).
      var frame = effectiveDistrictFrame({
        anchor: districtAnchors[district.id],
        members: members,
        presentation: record,
        headerBand: !!district.parentId,
        nested: children.map(function (child) {
          return subFrames[child.id];
        })
      });
      // Include the entire preview in an ordinary parent's outline.
      const plot = opts.plots?.get(district.id);
      if (plot && district.parentId) {
        frame.width = plot.w * CELL_W;
        frame.height = plot.h * CELL_H;
      }
      if (district.parentId) subFrames[district.id] = frame;
      resolved[district.id] = { record: record, members: members, frame: frame };
    });
    var districts = grid.districts.map(function (district) {
      var record = resolved[district.id].record;
      var members = resolved[district.id].members;
      var frame = resolved[district.id].frame;
      var box = record.collapsed
        ? { x: frame.x, y: frame.y, width: DISTRICT_MIN_W, height: DISTRICT_MIN_H }
        : frame;
      return {
        id: district.id,
        ws: district.ws,
        parentId: district.parentId || '',
        // The frame's corner IS the anchor (FR-17, FR-46).
        anchorX: box.x,
        anchorY: box.y,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        // The frame the district returns to when it is expanded again.
        expandedFrame: frame,
        sizingMode: record.sizingMode,
        customFrame: record.frame,
        collapsed: record.collapsed,
        accent: record.accent,
        theme: record.theme,
        // A sub-district is one of its parent's workspaces, as its building was.
        memberCount:
          members.length +
          grid.districts.filter(function (candidate) {
            return candidate.parentId === district.id;
          }).length,
        saved: !!savedInput[district.id]
      };
    });

    // 5. Hidden descendants. A collapsed district's members keep their
    //    coordinates and their membership — they simply stop being drawn
    //    (#346 FR-104). Dropping them from `nodes` here is what makes them
    //    unfocusable, un-clickable, un-right-clickable, and absent from Fit
    //    all's bounds all at once, rather than each of those being a separate
    //    rule that could be forgotten (FR-105, FR-112).
    var collapsedGroups = Object.create(null);
    districts.forEach(function (district) {
      if (district.collapsed) collapsedGroups[district.id] = true;
    });
    // A collapsed parent hides its sub-districts, and with them their
    // buildings, exactly as it hides its own.
    var hiddenDistricts = districts.filter(function (district) {
      return district.parentId && collapsedGroups[district.parentId];
    });
    hiddenDistricts.forEach(function (district) {
      collapsedGroups[district.id] = true;
    });
    if (hiddenDistricts.length) {
      districts = districts.filter(function (district) {
        return !(district.parentId && collapsedGroups[district.parentId]);
      });
    }
    var hiddenNodes = nodes.filter(function (node) {
      return node.groupId && collapsedGroups[node.groupId];
    });
    if (hiddenNodes.length) {
      nodes = nodes.filter(function (node) {
        return !(node.groupId && collapsedGroups[node.groupId]);
      });
    }

    // 6. The reserved Personal HQ site gets a stable automatic anchor from the
    //    same scan, but it is never persisted: it is not a workspace, so it may
    //    not occupy a workspace ID in the saved layout (FR-30).
    //
    //    The ordinary New Workspace pad used to take an anchor here too. It was
    //    removed with #367: creating a workspace is offered by the map topbar
    //    and by Home's workspace-area header, so the pad was a third copy that
    //    also had to be placed, drawn, and — worst of all — included in the
    //    world bounds, pushing Fit all out toward a site nothing is drawn in.
    var hqSite = opts.hqSite ? placer.next() : null;

    // 7. A group's own map stands its agents beside the members. They take no
    //    cell from the fallback scan: Home never draws them, so they must not
    //    change where anything Home draws is placed.
    var units = [];
    if (scope && opts.units && opts.units.length) {
      var scopedDistrict = null;
      districts.forEach(function (district) {
        if (district.id === scope.groupId) scopedDistrict = district;
      });
      units = placeScopedUnits(opts.units, {
        nodes: nodes,
        hiddenNodes: hiddenNodes,
        frame: scopedDistrict ? scopedDistrict.expandedFrame || scopedDistrict : null,
        positions: savedInput
      });
    }

    if (opts.plots) placeBasePreviews(opts.plots, nodes, districts, hiddenNodes, hqSite);

    // A hierarchy change made in Tree or another tab is authoritative: a
    // workspace reparented into this group can land its frame across an
    // unrelated building, and the Map's job then is to show what is actually
    // true and say the layout needs attention — not to quietly move something
    // to make the picture tidy (#346 FR-87 – FR-89). Marking it is a read-only
    // observation; nothing here writes. It runs against the VISIBLE nodes: a
    // building hidden inside a collapsed district is not something a frame can
    // be seen to enclose (FR-78).
    districts.forEach(function (district) {
      var conflict = frameConflict(district, district.id, { nodes: nodes, districts: districts });
      district.conflict = conflict.blocked ? conflict : null;
    });

    if (!scope) placeGroupSigns(nodes, districts, hqSite);
    // This is scenery with a control, not a workspace ID. Place it last, after
    // saved positions, collapsed districts and signs have claimed their space.
    var privateSite =
      !scope && opts.privateHQ ? vaultBesideHQ(nodes, districts, opts.privateHQ) : null;
    // Base landmarks take no address in the layout. They yield to every
    // workspace, district and agent, including ones the owner moves later.
    var landmarks = [];
    if (scope && opts.landmarks?.length) {
      const frame = districts.find(d => d.id === scope.groupId);
      if (frame) {
        const width = opts.landmarks.length * CELL_W;
        const x = frame.x + (frame.width - width) / 2;
        let y = frame.y + (frame.height - CELL_H) / 2;
        const others = districts.filter(d => d !== frame);
        for (const place of nodes.concat(units, others)) {
          if (place.x < x + width && place.x + (place.width || CELL_W) > x)
            y = Math.min(y, place.y - CELL_H);
        }
        landmarks = opts.landmarks.map((site, i) => ({ ...site, x: x + i * CELL_W, y }));
      }
    }
    var bounds = worldBounds(nodes.concat(units, landmarks), districts, hqSite || privateSite);
    return {
      nodes: nodes,
      units: units,
      landmarks: landmarks,
      // Kept for the movement path, which has to translate hidden descendants
      // atomically with the collapsed district they belong to (FR-113).
      hiddenNodes: hiddenNodes,
      // Sub-districts a collapsed parent is hiding, kept so their buildings
      // still move and pile with the parent.
      hiddenDistricts: hiddenDistricts,
      districts: districts,
      hqSite: hqSite,
      privateSite: privateSite,
      bounds: bounds,
      world: expandWorld(bounds, viewport)
    };
  }

  // Home previews have no addresses. Remove the descendants *before* the
  // fallback grid claims saved cells, so even a thousand distant projects
  // cannot move the other buildings, the HQ site or Fit all.
  function homeLayout(rows, options, full) {
    const plots = new Map();
    const hidden = new Set();
    const groups = { ...(options.groupPresentations || layoutState.groups) };
    const positions = { ...options.positions };
    for (const base of rows) {
      if (!baseDistrict(base)) continue;
      const children = scopeWorkspacesToGroup(rows, base.id).slice(1);
      for (const child of children) hidden.add(child.id);
      const members = children.filter(row => !isGroup(row)).sort(oldestFirst);
      const record = safePresentation(groups[base.id]);
      const count = members.length;
      plots.set(base.id, {
        members,
        children,
        record,
        priority: record.frame || positions[base.id] ? 3 : count ? 2 : 1,
        w: Math.max(1, Math.min(3, count)),
        h: count ? 2 : 1
      });
      if (record.frame) positions[base.id] = { x: record.frame.x, y: record.frame.y };
      groups[base.id] = { ...record, sizingMode: 'auto', frame: null };
    }
    if (!plots.size) return full;
    return computeWorldLayout(
      rows.filter(row => !hidden.has(row.id)),
      {
        ...options,
        positions,
        groupPresentations: groups,
        plots
      }
    );
  }

  function previewMembers(base, members) {
    if (members.length <= 3) return members;
    const ids = base.home_pins?.ids;
    if (Array.isArray(ids) && ids.length === 2 && ids[0] !== ids[1]) {
      const saved = ids.map(id => members.find(row => row.id === id));
      if (saved.every(Boolean)) return saved;
    }
    return members.slice(0, 2);
  }

  function oldestFirst(a, b) {
    const created = row => Date.parse(row.created_at) || 0;
    return created(a) - created(b) || (a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
  }

  // Reserve the whole preview rectangle, including the dotted paths and
  // overflow button. Saved neighbours always win. Try nearby ground first,
  // then jump past the blocking rectangles instead of scanning empty space.
  function placeBasePreviews(plots, nodes, districts, hiddenNodes, hqSite) {
    const occupied = (hqSite ? nodes.concat(hqSite) : nodes)
      .map(n => ({
        x: n.x - DISTRICT_PAD_X,
        y: n.y - DISTRICT_PAD_Y,
        width: CELL_W,
        height: CELL_H
      }))
      .concat(districts.filter(d => !plots.has(d.id)));
    const bases = districts
      .filter(d => plots.has(d.id))
      .sort((a, b) => Number(b.saved) - Number(a.saved));
    for (const district of bases) {
      const { members, children, record, w, h } = plots.get(district.id);
      const width = w * CELL_W;
      const height = h * CELL_H;
      const box = { x: district.x, y: district.y, width, height };
      const blocked = point =>
        occupied.some(other => other.id !== district.parentId && rectsOverlap(point, other));
      if (blocked(box)) {
        const candidates = [
          { ...box, x: box.x + width },
          { ...box, x: box.x - width + CELL_W },
          { ...box, y: box.y - height },
          { ...box, x: box.x + CELL_W }
        ];
        const free = candidates.find(candidate => !blocked(candidate));
        if (free) Object.assign(box, free);
        else {
          for (const other of occupied.slice().sort((a, b) => a.y - b.y))
            if (rectsOverlap(box, other)) box.y = other.y + other.height;
        }
      }
      if (district.parentId) {
        const parent = districts.find(d => d.id === district.parentId);
        if (parent) Object.assign(parent, unionFrames(parent, box));
      }
      occupied.push({ ...box });
      // A fold must not move the button out from under the pointer. Lay out
      // the same island first, then keep only its centred building in bounds.
      if (district.collapsed) {
        box.x += (width - CELL_W) / 2;
        box.width = CELL_W;
        box.height = CELL_H;
      }
      const shown = district.collapsed ? [] : previewMembers(district.ws, members);
      Object.assign(district, box, {
        memberCount: members.length,
        preview: true,
        conflict: null,
        sizingMode: record.sizingMode,
        customFrame: record.frame
      });
      for (const ws of children) {
        const index = shown.indexOf(ws);
        if (index < 0) {
          hiddenNodes.push({ id: ws.id, ws, groupId: district.id });
          continue;
        }
        const col = members.length > 3 ? index * 2 : index;
        nodes.push({
          id: ws.id,
          ws,
          groupId: district.id,
          preview: true,
          pinned: members.length > 3 && !district.ws.home_pins_unavailable,
          x: box.x + col * CELL_W + 8,
          y: box.y + CELL_H
        });
      }
    }
  }

  // ---------- district effective frames (#346 FR-29 – FR-51) ----------

  /**
   * memberBounds is the padded rectangle a district's current members require.
   *
   * This is the floor for every frame: no district may be smaller than this, or
   * it would be visibly clipping a workspace it claims to contain (FR-76).
   * Returns null for an empty group, which has no contents to follow.
   */
  function memberBounds(members) {
    if (!members || !members.length) return null;
    var minX = Infinity;
    var minY = Infinity;
    var maxX = -Infinity;
    var maxY = -Infinity;
    members.forEach(function (member) {
      if (member.x < minX) minX = member.x;
      if (member.y < minY) minY = member.y;
      if (member.x + MEMBER_W > maxX) maxX = member.x + MEMBER_W;
      if (member.y + MEMBER_H > maxY) maxY = member.y + MEMBER_H;
    });
    return {
      x: minX - DISTRICT_PAD_X,
      y: minY - DISTRICT_PAD_Y,
      width: maxX - minX + DISTRICT_PAD_X * 2,
      height: maxY - minY + DISTRICT_PAD_Y * 2
    };
  }

  // unionFrames returns the smallest rectangle containing both.
  function unionFrames(a, b) {
    if (!a) return b;
    if (!b) return a;
    var minX = Math.min(a.x, b.x);
    var minY = Math.min(a.y, b.y);
    var maxX = Math.max(a.x + a.width, b.x + b.width);
    var maxY = Math.max(a.y + a.height, b.y + b.height);
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  // clampFrameToWorld keeps a resolved frame finite and inside the documented
  // safe world (FR-44). It is a last guard, not a sizing rule: every input it
  // sees has already been validated, so in practice it only fires for a member
  // parked at the very edge of the world.
  function clampFrameToWorld(frame) {
    var width = Math.max(DISTRICT_MIN_W, Math.min(frame.width, MAX_COORD - MIN_COORD));
    var height = Math.max(DISTRICT_MIN_H, Math.min(frame.height, MAX_COORD - MIN_COORD));
    var x = Math.min(Math.max(frame.x, MIN_COORD), MAX_COORD - width);
    var y = Math.min(Math.max(frame.y, MIN_COORD), MAX_COORD - height);
    return { x: x, y: y, width: width, height: height };
  }

  /**
   * The one effective-frame rule, pure and viewport-independent (FR-51).
   *
   *   populated + auto   → the tight padded box around the rendered members.
   *                        Nothing else contributes, so an unrelated group
   *                        anchor cannot enlarge it (FR-32, FR-25).
   *   empty + auto       → a minimum-size district at the group's own valid
   *                        saved or deterministic fallback anchor (FR-24).
   *   custom             → the union of the user's saved minimum rectangle and
   *                        whatever its members currently require, so it expands
   *                        for an outward member (FR-36) but never shrinks on
   *                        its own when one moves back in (FR-37).
   *
   * @param {{anchor: {x:number,y:number}, members: Array, presentation: object}} input
   */
  function effectiveDistrictFrame(input) {
    var members = memberBounds(input.members);
    // A nested district's header band is part of what its contents require,
    // added before any custom frame is unioned so a saved frame never grows by
    // a band on each save.
    if (input.headerBand && members) {
      var band = nestedHeaderBand(members.width);
      members = {
        x: members.x,
        y: members.y - band,
        width: members.width,
        height: members.height + band
      };
    }
    // Sub-districts count as contents: the parent's frame wraps each one with
    // the same padding it gives a building.
    (input.nested || []).forEach(function (child) {
      if (!child) return;
      members = unionFrames(members, {
        x: child.x - DISTRICT_PAD_X,
        y: child.y - DISTRICT_PAD_Y,
        width: child.width + DISTRICT_PAD_X * 2,
        height: child.height + DISTRICT_PAD_Y * 2
      });
    });
    var record = input.presentation || defaultPresentation();
    var frame;
    if (record.sizingMode === 'custom' && record.frame) {
      frame = unionFrames(record.frame, members);
    } else if (members) {
      frame = members;
    } else {
      var anchor = input.anchor || { x: 0, y: 0 };
      frame = { x: anchor.x, y: anchor.y, width: DISTRICT_MIN_W, height: DISTRICT_MIN_H };
    }
    // Never below the documented minimum, whatever the contents (FR-43).
    frame = {
      x: frame.x,
      y: frame.y,
      width: Math.max(DISTRICT_MIN_W, frame.width),
      height: Math.max(DISTRICT_MIN_H, frame.height)
    };
    return clampFrameToWorld(frame);
  }

  // ---------- district resizing, pure (#346 FR-52 – FR-82) ----------
  //
  // All eight handles, the member minimum, the documented minimum, the safe
  // world, snapping, and the collision rule are decided here and nowhere else.
  // Pointer, keyboard, context-menu, and rail paths all call these, which is
  // what stops four surfaces from developing four different answers (FR-156).

  // The eight resize handles, in a stable order: four corners and four edges.
  var RESIZE_HANDLES = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];

  // Human names, used for accessible labels and blocked-state copy (FR-69).
  var RESIZE_HANDLE_LABELS = {
    n: 'top edge',
    s: 'bottom edge',
    e: 'right edge',
    w: 'left edge',
    ne: 'top-right corner',
    nw: 'top-left corner',
    se: 'bottom-right corner',
    sw: 'bottom-left corner'
  };

  /**
   * Do two rectangles share area?
   *
   * Strictly: rectangles that merely touch are NOT overlapping (FR-80). That is
   * what makes the default arrangement conflict-free — an automatic frame around
   * a grid-aligned member is exactly one cell, so it reaches its neighbour's
   * edge and stops.
   */
  function rectsOverlap(a, b) {
    return (
      a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
    );
  }

  /**
   * Would this frame claim something that is not in the group?
   *
   * A district frame is a membership boundary, so a rectangle drawn around an
   * unrelated workspace — or across another district — is the Map telling a lie
   * about the hierarchy. Both are refused (FR-78, FR-79); the group's own
   * members never conflict with their own frame.
   *
   * @returns {{blocked: boolean, reason: string, name: string}}
   */
  function frameConflict(frame, groupId, layout) {
    var world = layout || lastWorldLayout;
    if (!world || !frame) return { blocked: false, reason: '', name: '' };

    var hit = null;
    // A sub-district and its buildings are the parent's contents, and the
    // parent's frame is where a sub-district belongs: neither is a conflict.
    var parentOf = Object.create(null);
    (world.districts || []).forEach(function (district) {
      if (district.parentId) parentOf[district.id] = district.parentId;
    });
    world.nodes.forEach(function (node) {
      if (hit || node.groupId === groupId || (node.groupId && parentOf[node.groupId] === groupId))
        return;
      var footprint = { x: node.x, y: node.y, width: MEMBER_W, height: MEMBER_H };
      if (rectsOverlap(frame, footprint)) {
        hit = {
          blocked: true,
          reason: 'workspace',
          name: (node.ws && node.ws.name) || 'a workspace'
        };
      }
    });
    if (hit) return hit;

    world.districts.forEach(function (district) {
      if (
        hit ||
        district.id === groupId ||
        parentOf[district.id] === groupId ||
        parentOf[groupId] === district.id
      ) {
        return;
      }
      if (rectsOverlap(frame, district)) {
        hit = {
          blocked: true,
          reason: 'district',
          name: (district.ws && district.ws.name) || 'another group'
        };
      }
    });
    return hit || { blocked: false, reason: '', name: '' };
  }

  /**
   * Apply a resize gesture to a frame.
   *
   * Only the dragged edges move; the opposite edge or corner is pinned
   * (FR-58, FR-59). The result is clamped rather than refused: a resize pushed
   * past its members stops *at* them, so the gesture stays continuous and no
   * member is ever hidden or clipped (FR-77).
   *
   * @param {{x:number,y:number,width:number,height:number}} frame committed frame
   * @param {string} handle one of RESIZE_HANDLES
   * @param {{x:number,y:number}} delta world-space pointer delta
   * @param {{snap?: boolean, contentBounds?: object}} [options]
   * @returns {{frame: object, clamped: boolean, changed: boolean}}
   */
  function resizeFrame(frame, handle, delta, options) {
    var opts = options || {};
    var snap = !!opts.snap;
    var content = opts.contentBounds || null;
    var h = String(handle || '');
    var move = delta || { x: 0, y: 0 };

    // A gesture that has not moved is not a resize. Without this, snapping
    // would pull an already-off-grid edge onto the grid on pointer-DOWN, so a
    // click that never dragged would resize the district (FR-64).
    if (!move.x && !move.y) {
      return {
        frame: { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
        clamped: false,
        changed: false
      };
    }

    var left = frame.x;
    var top = frame.y;
    var right = frame.x + frame.width;
    var bottom = frame.y + frame.height;
    var clamped = false;

    function place(value) {
      return snap ? snapValue(value) : value;
    }
    function clampTo(value, limit, towardMax) {
      var limited = towardMax ? Math.max(value, limit) : Math.min(value, limit);
      if (limited !== value) clamped = true;
      return limited;
    }

    if (h.indexOf('w') !== -1) {
      // The west edge may not pass the leftmost member, may not squeeze the
      // frame below its minimum, and may not leave the safe world.
      var westLimit = right - DISTRICT_MIN_W;
      if (content) westLimit = Math.min(westLimit, content.x);
      left = clampTo(place(left + move.x), westLimit, false);
      left = clampTo(left, MIN_COORD, true);
    }
    if (h.indexOf('e') !== -1) {
      var eastLimit = left + DISTRICT_MIN_W;
      if (content) eastLimit = Math.max(eastLimit, content.x + content.width);
      right = clampTo(place(right + move.x), eastLimit, true);
      right = clampTo(right, MAX_COORD, false);
    }
    if (h.indexOf('n') !== -1) {
      var northLimit = bottom - DISTRICT_MIN_H;
      if (content) northLimit = Math.min(northLimit, content.y);
      top = clampTo(place(top + move.y), northLimit, false);
      top = clampTo(top, MIN_COORD, true);
    }
    if (h.indexOf('s') !== -1) {
      var southLimit = top + DISTRICT_MIN_H;
      if (content) southLimit = Math.max(southLimit, content.y + content.height);
      bottom = clampTo(place(bottom + move.y), southLimit, true);
      bottom = clampTo(bottom, MAX_COORD, false);
    }

    var next = { x: left, y: top, width: right - left, height: bottom - top };
    return {
      frame: next,
      clamped: clamped,
      changed:
        next.x !== frame.x ||
        next.y !== frame.y ||
        next.width !== frame.width ||
        next.height !== frame.height
    };
  }

  /**
   * What a custom district's stored minimum has to become for a member move
   * (#346 FR-35, FR-36, FR-38, FR-39).
   *
   * Only `custom` districts have a stored minimum to reconcile. An automatic one
   * follows its members on every render, so a move needs no frame write at all —
   * which is what keeps the ordinary case a single-operation patch.
   *
   * The result is the union of the stored minimum and what the members need
   * *after* the move. It never shrinks: a member pulled inward, removed,
   * trashed, or reparented away leaves the reserved room exactly as the user
   * chose it (FR-37).
   *
   * @param {object} district a rendered district
   * @param {Array} members the district's rendered member nodes
   * @param {string} memberId the member being moved
   * @param {{x:number,y:number}} point where it is going
   * @returns {{frame: object, changed: boolean}|null} null when there is nothing to reconcile
   */
  function reconcileCustomFrame(district, members, memberId, point) {
    if (!district || district.sizingMode !== 'custom' || !district.customFrame) return null;
    var moved = (members || []).map(function (member) {
      return member.id === memberId ? { x: point.x, y: point.y } : { x: member.x, y: member.y };
    });
    var required = memberBounds(moved);
    var next = unionFrames(district.customFrame, required);
    var stored = district.customFrame;
    return {
      frame: next,
      changed:
        next.x !== stored.x ||
        next.y !== stored.y ||
        next.width !== stored.width ||
        next.height !== stored.height
    };
  }

  /**
   * Which district would a dropped workspace land inside? (#346 FR-6a)
   *
   * Evaluated against the frames as they stand BEFORE the drop, which is what
   * makes the question well-posed: a member dragged past its own group's edge
   * is outside that frame at the moment of release, even though the frame would
   * grow to follow it afterwards.
   *
   * A collapsed district is not a drop target. Its members are not on screen, so
   * "inside it" is not something a user can see or aim at — dropping onto a
   * compact summary would be a guess, not a gesture.
   *
   * Smallest match wins. Districts do not nest visually in V1, but a stale
   * hierarchy refresh can leave two frames overlapping, and the tighter one is
   * the one the pointer is most plausibly aiming at.
   *
   * @returns {object|null} the district, or null when the point is on open ground
   */
  /** The middle of a workspace whose stored top-left anchor is `point`. */
  function memberCenter(point) {
    if (!point) return null;
    return { x: point.x + MEMBER_W / 2, y: point.y + MEMBER_H / 2 };
  }

  function districtAtPoint(point, layout) {
    var world = layout || lastWorldLayout;
    if (!world || !point) return null;
    var best = null;
    world.districts.forEach(function (district) {
      if (district.collapsed) return;
      var inside =
        point.x >= district.x &&
        point.x <= district.x + district.width &&
        point.y >= district.y &&
        point.y <= district.y + district.height;
      if (!inside) return;
      var area = district.width * district.height;
      if (!best || area < best.area) best = { district: district, area: area };
    });
    return best ? best.district : null;
  }

  function scopedGroupName() {
    var workspaces = (lastMount && lastMount.state && lastMount.state.workspaces) || [];
    var group = findWs(workspaces, scopeGroupId);
    return (group && group.name) || 'this group';
  }

  /**
   * What a drop at `point` means for the dragged workspace's membership.
   *
   * An eligible expanded district means `join`, unless it is already the
   * record's current group. Genuinely open ground means `leave` only when the
   * moving record has a valid group parent. Top-level records stay top-level.
   * Every name remains raw data here and is escaped at its rendering boundary.
   *
   * @returns {{kind: 'none'|'join'|'leave', groupId?: string, name?: string, movingName?: string, reason?: string}}
   */
  function dropMembershipIntent(id, point, workspaces, layout) {
    var world = layout || lastWorldLayout;
    var node = null;
    (world.nodes || []).forEach(function (candidate) {
      if (candidate.id === id) node = candidate;
    });
    var moving = findWs(workspaces, id);
    var source = moving && moving.parent_id ? findWs(workspaces, moving.parent_id) : null;
    if (!source || !isGroup(source)) source = null;

    // Aim from the middle of the workspace, not from its top-left anchor. The
    // anchor is where the tile is *stored*; its centre is where it *looks like
    // it is*. Testing the anchor makes the gesture lopsided — a tile covering a
    // frame's top-left corner would not join, while one hanging off the
    // bottom-right by all but a pixel would.
    var target = districtAtPoint(memberCenter(point), world);
    if (!target) {
      if (!source) return { kind: 'none' };
      return {
        kind: 'leave',
        groupId: source.id,
        name: source.name || 'its current group',
        movingName: (moving && moving.name) || 'this workspace'
      };
    }
    if (target.id === id) return { kind: 'none' };
    // A dragged group carries its sub-districts, so landing over one of them
    // is a reposition inside its own frame, not a move into a descendant.
    if (target.parentId && target.parentId === id) return { kind: 'none' };

    // Already in it: this is a reposition, not a join. Membership comes from
    // the hierarchy record, not visual containment, so nested records work even
    // when only top-level districts are drawn.
    if ((source && source.id === target.id) || (node && node.groupId === target.id)) {
      return { kind: 'none' };
    }

    // A group may not be dropped into itself or into its own descendant. Tree
    // owns that rule; the Map asks Tree's own validator rather than inventing a
    // second one that could disagree with it.
    var rejection = dropRejectionReason(workspaces, id, target.id);
    if (rejection) return { kind: 'none', reason: rejection };

    return {
      kind: 'join',
      groupId: target.id,
      name: (target.ws && target.ws.name) || 'that group',
      // Carried on the intent rather than looked up later: this is resolved
      // while the drag's own workspace list is still in hand, and the
      // confirmation needs to name both sides of the move.
      movingName: (moving && moving.name) || 'this workspace'
    };
  }

  /**
   * Why this reparent is not allowed, or '' when it is.
   *
   * Mirrors home-workspace-tree.js's moveRejectionReason. It is duplicated
   * rather than imported because workspace-map.js is a plain deferred script,
   * not a module — the two are kept in step by
   * `map and tree refuse the same reparents` in workspace-map.test.js.
   */
  function dropRejectionReason(workspaces, movingId, targetParentId) {
    var rows = Array.isArray(workspaces) ? workspaces : [];
    var byId = Object.create(null);
    rows.forEach(function (row) {
      if (row && row.id) byId[row.id] = row;
    });
    if (targetParentId === movingId) return 'A group cannot be moved into itself.';
    // Walk up from the target: if the moving item is an ancestor, this would
    // make a cycle. `seen` guards malformed data rather than trusting it.
    var seen = Object.create(null);
    var cursor = byId[targetParentId];
    while (cursor && cursor.parent_id && !seen[cursor.parent_id]) {
      if (cursor.parent_id === movingId) {
        return 'A group cannot be moved into something inside it.';
      }
      seen[cursor.parent_id] = true;
      cursor = byId[cursor.parent_id];
    }
    return '';
  }

  // A sign is chrome, not territory. In particular, resolving it must never
  // move a saved anchor or affect membership, resizing or drop validation.
  function placeGroupSigns(nodes, districts, hqSite) {
    var occupied = (hqSite ? nodes.concat(hqSite) : nodes)
      .map(function (n) {
        return { x: n.x, y: n.y, width: CELL_W, height: CELL_H };
      })
      .concat(districts);
    var gap = 6;
    districts.forEach(function (d) {
      if (d.parentId || basePlot(d)) return; // Nested controls already have an interior band.
      var width = Math.max(232, Math.min(360, d.width - 2 * gap));
      // Name, notice lane and 44px actions. A wait can arrive in place; next
      // to a library badge its words have less width and can wrap again.
      var height = libraryBadges[d.id] ? 148 : 128;
      if (d.ws?.navigation_kind === 'music') height += 24;
      function box(x, y, above) {
        return { x: x, y: y, width: width, height: height, above: !!above };
      }
      function blocked(b) {
        return occupied.some(function (other) {
          return other !== d && rectsOverlap(b, other);
        });
      }
      var x = d.x + gap;
      var top = d.y + gap;
      var above = box(x, d.y - height - gap, true);
      var candidates = [above];
      if (d.width >= width + 2 * gap && d.height >= height + 2 * gap) {
        candidates.push(box(x, top)); // Empty space in a custom frame.
      }
      candidates.push(
        box(d.x + d.width + gap, top),
        box(d.x - width - gap, top),
        box(x, d.y + d.height + gap)
      );
      var sign = candidates.find(function (b) {
        return !blocked(b);
      });
      if (!sign) {
        // Boxed in on every edge: step up past blockers, nearest first. Each
        // step clears at least one whole obstacle, even on a hand-packed map.
        sign = above;
        occupied
          .filter(function (b) {
            return b !== d && b.x < x + width && b.x + b.width > x;
          })
          .sort(function (a, b) {
            return b.y + b.height - (a.y + a.height);
          })
          .forEach(function (b) {
            if (rectsOverlap(sign, b)) sign.y = b.y - height - gap;
          });
      }
      d.sign = sign;
      occupied.push(sign);
    });
  }

  // worldBounds is the tight box around everything currently drawn. It grows
  // automatically as content is placed further out, and it never adjusts a
  // coordinate to fit (FR-10).
  function worldBounds(nodes, districts, hqSite) {
    var minX = Infinity;
    var minY = Infinity;
    var maxX = -Infinity;
    var maxY = -Infinity;
    function include(x, y, w, h) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x + w > maxX) maxX = x + w;
      if (y + h > maxY) maxY = y + h;
    }
    nodes.forEach(function (node) {
      include(node.x, node.y, CELL_W, CELL_H);
    });
    districts.forEach(function (district) {
      include(district.x, district.y, district.width, district.height);
      var sign = district.sign;
      if (sign) include(sign.x, sign.y, sign.width, sign.height);
    });
    if (hqSite) include(hqSite.x, hqSite.y, CELL_W, CELL_H);
    if (minX === Infinity) {
      return { minX: 0, minY: 0, maxX: CELL_W, maxY: CELL_H };
    }
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }

  // expandWorld adds at least one viewport of navigable margin around the
  // outermost content, so there is always somewhere to pan to and somewhere to
  // build near an edge (FR-11).
  function expandWorld(bounds, viewport) {
    var marginX = Math.max(CELL_W, (viewport && viewport.width) || DEFAULT_VIEWPORT.width);
    var marginY = Math.max(CELL_H, (viewport && viewport.height) || DEFAULT_VIEWPORT.height);
    return {
      minX: bounds.minX - marginX,
      minY: bounds.minY - marginY,
      maxX: bounds.maxX + marginX,
      maxY: bounds.maxY + marginY,
      width: bounds.maxX - bounds.minX + marginX * 2,
      height: bounds.maxY - bounds.minY + marginY * 2
    };
  }

  // ---------- camera transforms ----------
  //
  // Every one of these is pure: camera in, camera out, no DOM. That is what
  // lets pointer-centred zoom, Fit All, and clamping be asserted exactly rather
  // than eyeballed in a browser (FR-123).

  /**
   * The one zoom clamp: framing, gestures, the opening view, a restored saved
   * camera, and every non-zoom action that carries a zoom along all land here
   * (FR-38). Sharing it is the point — a camera Fit All can reach is one a
   * gesture can leave, and one the server will store.
   */
  function clampZoom(zoom) {
    if (typeof zoom !== 'number' || !isFinite(zoom)) return DEFAULT_ZOOM;
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
  }

  /** Convert a point in viewport CSS pixels into world units. */
  function screenToWorld(point, cam, viewport) {
    return {
      x: (point.x - viewport.width / 2) / cam.zoom + cam.centerX,
      y: (point.y - viewport.height / 2) / cam.zoom + cam.centerY
    };
  }

  /** Convert a world point into viewport CSS pixels. */
  function worldToScreen(point, cam, viewport) {
    return {
      x: (point.x - cam.centerX) * cam.zoom + viewport.width / 2,
      y: (point.y - cam.centerY) * cam.zoom + viewport.height / 2
    };
  }

  /**
   * Zoom about a screen point, keeping the world point under it visually still
   * (FR-39). This is what makes wheel and pinch zoom feel like the map is being
   * pulled toward the cursor rather than sliding out from under it.
   */
  function zoomAroundPoint(cam, viewport, screenPoint, factor) {
    var zoom = clampZoom(cam.zoom * factor);
    var world = screenToWorld(screenPoint, cam, viewport);
    return {
      centerX: world.x - (screenPoint.x - viewport.width / 2) / zoom,
      centerY: world.y - (screenPoint.y - viewport.height / 2) / zoom,
      zoom: zoom
    };
  }

  /**
   * Zoom about the viewport centre (FR-39). Buttons and keyboard use this: with
   * no pointer there is no "point under the cursor" to preserve, and moving the
   * centre would make the map drift every time someone pressed Zoom In.
   */
  function zoomAroundCenter(cam, factor) {
    return {
      centerX: cam.centerX,
      centerY: cam.centerY,
      zoom: clampZoom(cam.zoom * factor)
    };
  }

  /**
   * The camera that frames everything in `bounds` with padding (FR-40).
   *
   * `fitsEverything` reports whether the framing floor was room enough. It is
   * decided here, where the zoom the content actually needs is known, because
   * the resulting camera cannot answer it: a fit that lands exactly on the
   * floor and a fit that was cut off by it look identical afterwards, and Fit
   * All's announcement is the difference between "showing every workspace" and
   * telling someone to go looking (#307).
   */
  function fitBounds(bounds, viewport, padding) {
    var pad = typeof padding === 'number' ? padding : FIT_PADDING;
    var width = Math.max(1, bounds.maxX - bounds.minX);
    var height = Math.max(1, bounds.maxY - bounds.minY);
    var usableWidth = Math.max(1, (viewport.width || DEFAULT_VIEWPORT.width) - pad * 2);
    var usableHeight = Math.max(1, (viewport.height || DEFAULT_VIEWPORT.height) - pad * 2);
    var required = Math.min(usableWidth / width, usableHeight / height);
    return {
      centerX: (bounds.minX + bounds.maxX) / 2,
      centerY: (bounds.minY + bounds.maxY) / 2,
      zoom: clampZoom(required),
      fitsEverything: isFinite(required) && required >= MIN_ZOOM
    };
  }

  // The bounds a scoped map opens framed on: its district's effective frame,
  // or everything drawn when the district is somehow absent.
  function scopedFrameBounds(layout, groupId) {
    var found = null;
    ((layout && layout.districts) || []).forEach(function (district) {
      if (district.id === groupId) found = district;
    });
    if (!found)
      return (layout && layout.bounds) || { minX: 0, minY: 0, maxX: CELL_W, maxY: CELL_H };
    var bounds = {
      minX: found.x,
      minY: found.y,
      maxX: found.x + found.width,
      maxY: found.y + found.height
    };
    // The agents stand on the same ground, so the opening view includes them.
    (layout.units || []).concat(layout.landmarks || []).forEach(function (unit) {
      bounds.minX = Math.min(bounds.minX, unit.x);
      bounds.minY = Math.min(bounds.minY, unit.y);
      bounds.maxX = Math.max(bounds.maxX, unit.x + CELL_W);
      bounds.maxY = Math.max(bounds.maxY, unit.y + CELL_H);
    });
    return bounds;
  }

  /**
   * Look at one node without moving it (FR-41).
   *
   * `point` may carry its own width/height. A district is centred by its
   * effective frame rather than by a building-sized box at its corner, so
   * Center selected on a large district looks at the district rather than at
   * its top-left tile (#346 FR-47).
   */
  function centerOn(cam, point) {
    var width = typeof point.width === 'number' && isFinite(point.width) ? point.width : CELL_W;
    var height = typeof point.height === 'number' && isFinite(point.height) ? point.height : CELL_H;
    return { centerX: point.x + width / 2, centerY: point.y + height / 2, zoom: cam.zoom };
  }

  /**
   * Keep the camera inside the navigable world.
   *
   * Panning may roam a viewport past the outermost building — that margin is
   * what makes it possible to build near an edge (FR-11) — but not further, so
   * it is never possible to end up in empty space with no content in any
   * direction and no idea which way to go back.
   *
   * The zoom it carries is only sanity-checked, never adjusted: a pan is not a
   * zoom, and a camera Fit All framed at 26% must still be at 26% after one
   * (#307).
   */
  function clampCamera(cam, world) {
    return {
      centerX: Math.min(Math.max(cam.centerX, world.minX), world.maxX),
      centerY: Math.min(Math.max(cam.centerY, world.minY), world.maxY),
      zoom: clampZoom(cam.zoom)
    };
  }

  // ---------- camera state ----------

  var camera = { centerX: 0, centerY: 0, zoom: DEFAULT_ZOOM };
  // Until the layout has settled and the container has a real size, there is
  // nothing meaningful to frame; the first honest measurement initializes the
  // camera once and every later mount reuses it (FR-106).
  var cameraReady = false;
  // The layout fetch can outlive several mounts for the same group.
  var pendingBaseCamera = null;
  // The most recent computed world, held so the camera controls can fit, clamp,
  // and centre without recomputing placement.
  // Only the complete world supplies coordinates to writes, including
  // automatic pins, grouping and placement. The camera and activity follow
  // the drawing, which may have a much smaller footprint on Home.
  var lastWorldLayout = null;
  var visibleLayout = null;
  // A grouped create briefly emphasizes the exact destination boundary. This
  // is deliberately transient presentation state: it carries no membership or
  // authorization meaning and is never persisted with the layout.
  var placementHighlightGroupId = '';
  var placementHighlightTimer = null;
  var cameraSaveTimer = null;
  // Reviewed placement exists only while this Map page is open. It is not a
  // layout record and has no fake workspace id; persistence starts only after
  // sessions.js creates the real workspace.
  var placementSession = null;
  // Retain only the last editor's return/focus owner after its save finishes.
  // Starting a newer placement or explicit move invalidates an older return.
  var placementReturnOwner = '';

  // measured:false marks the DEFAULT_VIEWPORT fallback. Panning and drawing are
  // happy with a placeholder size, but framing is not: a fit computed against
  // the fallback is latched by ensureCamera and never recomputed, so it has to
  // be able to tell a real measurement from a stand-in.
  function viewportSize(canvas) {
    var width = (canvas && canvas.clientWidth) || 0;
    var height = (canvas && canvas.clientHeight) || 0;
    if (width <= 0 || height <= 0) {
      return { width: DEFAULT_VIEWPORT.width, height: DEFAULT_VIEWPORT.height, measured: false };
    }
    return { width: width, height: height, measured: true };
  }

  function setCamera(next, container, options) {
    // Every pan, zoom, fit, centre and reset lands here, which makes it the one
    // place that can honestly say "the camera moved". An open context menu is
    // anchored to a screen point, so it stops meaning anything the moment the
    // world slides underneath it (FR-18).
    closeContextMenu({ restoreFocus: false });
    var world = visibleLayout ? visibleLayout.world : null;
    camera = world
      ? clampCamera(next, world)
      : { centerX: next.centerX, centerY: next.centerY, zoom: clampZoom(next.zoom) };
    applyCamera(container);
    if (!options || options.persist !== false) scheduleCameraSave();
  }

  /**
   * Push the camera into the DOM.
   *
   * One transform on the world layer moves every building at once, so panning
   * and zooming never re-render the map or touch a node's coordinates
   * (FR-31, FR-122). The background grid is offset and scaled by the same
   * camera so it stays welded to world space instead of sliding under it.
   */
  function applyCamera(container) {
    if (!container || typeof container.querySelector !== 'function') return;
    var canvas = container.querySelector('.ws-map-canvas');
    if (!canvas) return;
    var world = canvas.querySelector('.ws-map-world');
    var viewport = viewportSize(canvas);
    var translateX = viewport.width / 2 - camera.centerX * camera.zoom;
    var translateY = viewport.height / 2 - camera.centerY * camera.zoom;
    if (world && world.style) {
      world.style.transform =
        'translate(' + translateX + 'px, ' + translateY + 'px) scale(' + camera.zoom + ')';
    }
    if (canvas.style && typeof canvas.style.setProperty === 'function') {
      var grid = SNAP_STEP * camera.zoom;
      canvas.style.setProperty('--ws-map-grid', grid + 'px');
      canvas.style.setProperty('--atlas-ground-x', translateX + 'px');
      canvas.style.setProperty('--atlas-ground-y', translateY + 'px');
      canvas.style.setProperty('--ws-map-grid-x', (translateX % grid) + 'px');
      canvas.style.setProperty('--ws-map-grid-y', (translateY % grid) + 'px');
    }
    applyActivityZoom(canvas);
    updateCameraControls(container);
    // The resize overlay is screen-space, so the camera moving under it is
    // exactly when it has to be re-placed (#346 FR-55).
    positionResizeOverlay(container);
    // Screen-space overlays drawn by others (the Commander's balloon) follow
    // the camera from this event on the viewport.
    announceMapEvent(canvas, 'ori:map-camera');
  }

  // announceMapEvent dispatches a bubbling map event on node, where the page
  // has CustomEvent (never in the test sandboxes that lack it).
  function announceMapEvent(node, type) {
    if (!node || typeof node.dispatchEvent !== 'function') return;
    if (typeof CustomEvent !== 'function') return;
    node.dispatchEvent(new CustomEvent(type, { bubbles: true }));
  }

  // scheduleCameraSave persists the settled camera, debounced. A pan is
  // hundreds of events and one intention (FR-44), and a camera that fails to
  // save is a lost view — never a lost building (FR-108).
  function scheduleCameraSave() {
    // The shared layout's camera is Home's. A group page pans and zooms for
    // this session only.
    if (scopeGroupId || previewCamera) return;
    if (layoutState.status !== 'ready') return;
    if (typeof setTimeout !== 'function') return;
    const view = camera;
    if (cameraSaveTimer) clearTimeout(cameraSaveTimer);
    cameraSaveTimer = setTimeout(function () {
      cameraSaveTimer = null;
      patchLayout([
        {
          op: 'set_viewport',
          viewport: { center_x: view.centerX, center_y: view.centerY, zoom: view.zoom }
        }
      ]).catch(function () {
        // Best-effort by design: committed positions are untouched either way.
      });
    }, CAMERA_SAVE_DELAY);
    if (cameraSaveTimer && typeof cameraSaveTimer.unref === 'function') cameraSaveTimer.unref();
  }

  // ensureCamera initializes the view exactly once: from the user's saved
  // camera when there is a usable one, and otherwise from Fit All, so a missing
  // or unreadable viewport opens on something sensible rather than leaving
  // valid buildings off-screen (FR-45).
  function ensureCamera(container) {
    if (cameraReady || !visibleLayout) return;
    if (layoutState.status === 'loading') return;
    // A Base return belongs only to this scoped mount. Never seed Home's
    // saved camera with it, or read Home's position into a district.
    var returning = scopeGroupId && pendingBaseCamera?.camera;
    pendingBaseCamera = null;
    if (
      returning &&
      [returning.centerX, returning.centerY, returning.zoom].every(Number.isFinite) &&
      returning.zoom > 0
    ) {
      camera = clampCamera(returning, visibleLayout.world);
      cameraReady = true;
      return;
    }
    var stored = scopeGroupId ? null : layoutState.viewport;
    if (stored) {
      camera = {
        centerX: stored.centerX,
        centerY: stored.centerY,
        // A saved camera is very often a saved Fit All, so reopening a wide map
        // must restore the fitted zoom rather than clamp it away (#307).
        zoom: clampZoom(stored.zoom)
      };
      cameraReady = true;
      return;
    }
    // Wait for something worth framing. The first mount can happen before the
    // workspace list arrives, and framing an empty world would lock the camera
    // onto a corner nothing is drawn in, which every later refresh inherits.
    //
    // The reserved Personal HQ site counts. It is the whole map on a profile
    // that has no workspaces yet, and leaving the camera at its hard-coded
    // default there put the landmark low and right of centre with its caption
    // behind the control strip — a first impression of the product with the
    // one thing on screen half-hidden (#329). The create pad used to be the
    // other thing that explicitly did not count here; since #367 it is not
    // drawn at all, so only real content and the HQ site can reach this test.
    if (!visibleLayout.nodes.length && !visibleLayout.districts.length && !visibleLayout.hqSite) {
      return;
    }
    var canvas = container && container.querySelector && container.querySelector('.ws-map-canvas');
    var viewport = framedViewport(canvas);
    // Wait for a real measurement. Mounting can run before the canvas has been
    // laid out, and framing against the placeholder size latches a zoom that no
    // later resize recomputes — the map then simply opens at the wrong scale,
    // differently depending on how the frames fell. watchResize re-enters here
    // when the canvas acquires its size, so the framing is deferred, not lost.
    if (!viewport.measured) return;
    var fitted = fitBounds(
      scopeGroupId ? scopedFrameBounds(visibleLayout, scopeGroupId) : visibleLayout.bounds,
      viewport,
      visibleLayout.landmarks.length ? 12 : FIT_PADDING
    );
    // Fit All zooms in when there is little content; the opening view does not.
    // Landing at 200% on a two-workspace map is disorienting, and the button is
    // right there for anyone who wants it.
    camera = liftAboveControls(
      {
        centerX: fitted.centerX,
        centerY: fitted.centerY,
        zoom: Math.min(DEFAULT_ZOOM, fitted.zoom)
      },
      viewport.strip
    );
    cameraReady = true;
  }

  // ---------- rendering ----------

  function computeStats(workspaces) {
    var list = Array.isArray(workspaces) ? workspaces : [];
    var agents = 0,
      groups = 0;
    list.forEach(function (ws) {
      agents += Number((ws && ws.agent_count) || 0);
      if (isGroup(ws)) groups += 1;
    });
    // The work count is the server's, summed (PRD 760 FR-10); null when no
    // workspace reported one, so the stat shows a dash rather than a zero.
    var api = window.OriTicketCounts;
    var work = api
      ? api.sum(
          list.map(function (ws) {
            return ws && ws.ticket_counts;
          })
        ).counts
      : null;
    return { workspaces: list.length, agents: agents, work: work, groups: groups };
  }

  // The one count line ("1 in review · 2 in progress · 3 ready"), or '' when
  // the counts are missing. ticket-count-line.js loads before this script.
  function workCountLine(counts) {
    var api = window.OriTicketCounts;
    return api ? api.format(counts) : '';
  }

  function statBox(value, label) {
    return (
      '<div class="ws-map-stat"><div class="ws-v">' +
      escapeHtml(value) +
      '</div><div class="ws-l">' +
      escapeHtml(label) +
      '</div></div>'
    );
  }

  // One workspace, drawn as a cottage on its own plot.
  //
  // Isometric, viewed corner-on: two plaster walls below, a hip roof above
  // meeting at a front ridge, with a door and a shuttered window. The footprint
  // and viewBox are unchanged from the block it replaces, so tile geometry,
  // spacing, and the selection ellipse all still line up (PRD FR-3/FR-9).
  //
  // Nothing here encodes state. The building never changes with activity,
  // attention, or setup — those are carried by the text flag and LED beside the
  // tile, so a lit window can never imply an agent is working (FR-6/FR-7).
  function structSVG(pal) {
    return (
      '<svg class="ws-map-struct" width="112" height="92" viewBox="0 0 118 96" aria-hidden="true">' +
      // plot
      '<g data-build-part="foundation"><polygon points="59,86 110,60 59,34 8,60" fill="' +
      pal.plot +
      '" stroke="' +
      pal.key +
      '" stroke-opacity=".45"/></g>' +
      // left wall (shaded) and right wall (lit)
      '<g data-build-part="walls"><polygon points="34,40 34,54 59,68 59,54" fill="' +
      pal.wallShade +
      '"/>' +
      '<polygon points="84,40 84,54 59,68 59,54" fill="' +
      pal.wall +
      '"/></g>' +
      // hip roof: two visible planes meeting at the front ridge
      '<g data-build-part="roof"><polygon points="34,40 59,54 59,16" fill="' +
      pal.roofShade +
      '"/>' +
      '<polygon points="84,40 59,54 59,16" fill="' +
      pal.roof +
      '"/>' +
      // roof eaves, a thin lip that reads as overhang at small sizes
      '<polyline points="34,40 59,54 84,40" fill="none" stroke="' +
      pal.trim +
      '" stroke-opacity=".55" stroke-width="1.5"/></g>' +
      // door on the shaded wall
      '<g data-build-part="finish"><polygon points="42,48 50,52 50,63 42,59" fill="' +
      pal.trim +
      '"/>' +
      // shuttered window on the lit wall
      '<polygon points="66,52 74,48 74,56 66,60" fill="' +
      pal.trim +
      '" fill-opacity=".85"/>' +
      // chimney
      '<polygon points="70,25 76,28 76,36 70,33" fill="' +
      pal.roofShade +
      '"/>' +
      '<polygon points="70,25 76,28 79,26 73,23" fill="' +
      pal.trim +
      '"/></g>' +
      '</svg>'
    );
  }

  // Personal HQ landmark: a grander gold citadel — a wide base block topped by a
  // central tower, beacon spire, and pennant — so the designated HQ reads as a
  // capital building on the map, not just another tile. Fixed gold palette
  // (independent of the per-workspace hash) so it's instantly recognizable.
  function structSVGHQ() {
    return (
      '<svg class="ws-map-struct is-hq-struct" width="118" height="104" viewBox="0 0 118 110" aria-hidden="true">' +
      // ground pad
      '<g data-build-part="foundation"><polygon points="59,64 109,86 59,108 9,86" fill="#2a2109" stroke="#e8b54b" stroke-opacity=".55"/>' +
      // base block
      '<polygon points="19,72 19,88 59,108 59,92" fill="#4c3c17"/>' +
      '<polygon points="99,72 99,88 59,108 59,92" fill="#372c11"/>' +
      '<polygon points="59,52 99,72 59,92 19,72" fill="#7a5f22" stroke="#e8b54b" stroke-opacity=".35"/></g>' +
      // tower walls
      '<g data-build-part="walls"><polygon points="37,40 37,68 59,79 59,51" fill="#9c7a2c"/>' +
      '<polygon points="81,40 81,68 59,79 59,51" fill="#785e22"/></g>' +
      // tower windows (lit)
      '<g data-build-part="finish"><circle cx="46" cy="53" r="1.5" fill="#ffe08a"/>' +
      '<circle cx="46" cy="62" r="1.5" fill="#ffe08a"/>' +
      '<circle cx="72" cy="53" r="1.5" fill="#ffe08a"/>' +
      '<circle cx="72" cy="62" r="1.5" fill="#ffe08a"/></g>' +
      // gold roof
      '<g data-build-part="roof"><polygon points="59,29 81,40 59,51 37,40" fill="#f2c85c" stroke="#ffe08a" stroke-opacity=".5"/>' +
      // spire + pennant + beacon
      '<line x1="59" y1="29" x2="59" y2="10" stroke="#ffd469" stroke-width="2.4" stroke-linecap="round"/>' +
      '<polygon points="59,12 74,17 59,22" fill="#ffd469"/>' +
      '<circle cx="59" cy="9" r="3.4" fill="#ffe08a" stroke="#ffd469"/></g>' +
      '</svg>'
    );
  }

  function structSVGHQSite() {
    return (
      '<svg class="ws-map-struct is-hq-site-struct" viewBox="0 0 120 78" aria-hidden="true">' +
      '<polygon class="ws-map-hq-site-pad" points="60,8 111,34 60,60 9,34"/>' +
      '<path class="ws-map-hq-site-outline" d="M36 38V26l24-12 24 12v12M43 42h34M48 50h24"/>' +
      '<path class="ws-map-hq-site-survey" d="M18 31h12M90 31h12M60 57v12"/>' +
      '<circle class="ws-map-hq-site-beacon" cx="60" cy="14" r="3"/>' +
      '</svg>'
    );
  }

  var mailroomTiles;
  function bindMailrooms(container, workspaces) {
    mailroomTiles?.abort();
    var anchors = workspaces.filter(ws => ws.shape === 'anchored' && ws.downloads_directory_id);
    if (!anchors.length) return;
    mailroomTiles = new AbortController();
    var signal = mailroomTiles.signal;
    import('./downloads-mailroom.js').then(function ({ bindMailroomTile }) {
      if (signal.aborted) return;
      anchors.forEach(function (ws) {
        var tile = container.querySelector('.ws-map-tile[data-ws-id="' + CSS.escape(ws.id) + '"]');
        if (tile) bindMailroomTile(tile, ws, signal);
      });
    });
  }

  var WORK_FOLDER_LABEL = 'Uses an existing work folder';

  function usesExistingWorkFolder(ws) {
    return !!(
      ws &&
      ws.id &&
      (!ws.kind || ws.kind === 'workspace') &&
      (ws.shape === 'anchored' || ws.shape === 'imported')
    );
  }

  function tileNameHTML(ws) {
    return (
      (usesExistingWorkFolder(ws)
        ? '<svg class="ws-map-work-folder" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 7V5h6l3 3h9v12H3Z" stroke-linejoin="round"/></svg>'
        : '') +
      '<span class="ws-map-tile-name-text">' +
      escapeHtml(ws.name || 'Workspace') +
      '</span>'
    );
  }

  // Folder-only changes are presentation: keep the tile, its listeners, focus,
  // coordinates and camera. Update the rows used by subsequent activity labels too.
  function updateFolderShapes(container, rows) {
    if (!container || !lastMount || lastMount.container !== container) return false;
    var byId = Object.create(null);
    (rows || []).forEach(function (row) {
      byId[row.id] = row;
    });
    var previous = lastMount.state.workspaces || [];
    previous.forEach(function (row) {
      if (byId[row.id]) row.shape = byId[row.id].shape;
    });
    if (lastWorldLayout)
      (lastWorldLayout.tiles || []).forEach(function (tile) {
        if (tile.ws && byId[tile.ws.id]) tile.ws.shape = byId[tile.ws.id].shape;
      });
    container.querySelectorAll('.ws-map-tile[data-ws-id]').forEach(function (tile) {
      var row = byId[tile.getAttribute('data-ws-id')];
      if (!row) return;
      var marked = usesExistingWorkFolder(row);
      var name = tile.querySelector('.ws-map-tile-name');
      if (name && !!name.querySelector('.ws-map-work-folder') !== marked)
        name.innerHTML = tileNameHTML(row);
      var hint = tile.querySelector('.ws-map-work-folder-hint');
      if (hint) hint.hidden = !marked;
      patchTileStatus(
        tile,
        row.id,
        aggregateActivity({ key: 'ws:' + row.id, kind: 'tile', id: row.id }),
        true
      );
    });
    return true;
  }

  function sourceFolderLabel(ws) {
    return ws && ws.kind !== 'group' && sourceFolders ? sourceFolders.get(ws.id)?.label || '' : '';
  }

  // Change text on existing buttons. Don't call mount, recalculate placement,
  // replace the focused node or touch the layout writer.
  function updateSourceFolders(container, groupId, labels) {
    if (!lastMount || lastMount.container !== container || !groupId || groupId !== scopeGroupId)
      return;
    if (sourceFolders === labels) return;
    sourceFolders = labels;
    lastMount.state = Object.assign({}, lastMount.state, { sourceFolders: labels });
    container.querySelectorAll('.ws-map-tile[data-ws-id]').forEach(function (tile) {
      var line = tile.querySelector('[data-source-folder]');
      if (!line) return;
      var id = tile.getAttribute('data-ws-id');
      var section = labels?.get(id);
      var label = section?.label || '';
      if (Number.isInteger(section?.hue)) line.style.setProperty('--folder-hue', section.hue);
      else line.style.removeProperty('--folder-hue');
      line.textContent = label;
      line.hidden = !label;
      patchTileStatus(tile, id, aggregateActivity({ key: 'ws:' + id, kind: 'tile', id: id }), true);
    });
  }

  function tileMeta(ws, compact) {
    var agents = Number(ws.agent_count || 0);
    var agentsText = agents + (agents === 1 ? ' agent' : ' agents');
    // Counts the server did not send leave the line at the agents alone: a dash
    // in a tile's name would be read out as nothing at all.
    var work = workCountLine(ws.ticket_counts);
    // A song on hold says so first (the host words it "On hold · …";
    // music-base-active-songs); its facts otherwise close the line.
    var facts = songFacts[ws.id] || '';
    var held = facts.indexOf('On hold') === 0;
    return [
      held ? facts : '',
      compact && agents === 1 ? '' : agentsText,
      compact && work === window.OriTicketCounts?.NO_OPEN_WORK ? '' : work,
      held ? '' : facts
    ]
      .filter(Boolean)
      .join(' · ');
  }

  /**
   * A tile's accessible name.
   *
   * `activity` is the live feed's view of the tile, or null when the feed is
   * not connected. With no feed the status comes from the listing's `active`
   * flag exactly as it always has; with one, it follows the feed and names who
   * is working, so what a screen reader hears always matches the glow and the
   * text flag (task-run-show FR16, FR58).
   */
  function tileAccessibleName(ws, isSel, activity, pinned) {
    var working = activity ? !!activity.working : !!ws.active;
    // A tile with a wait mark says the mark's words (rule 5): the status the
    // owner is asked about replaces "Idle", the same words the mark shows.
    var statusText =
      waitMarkText(ws.id) ||
      folderAgentLines[ws.id] ||
      (working ? 'Working' : chatWork[ws.id] || 'Idle');
    if (chatWork[ws.id]) statusText += ', press B for work from chat';
    var agentsWorking = activity && activity.working && activity.agents ? activity.agents : [];
    if (agentsWorking.length) {
      statusText +=
        ', ' +
        agentsWorking[0] +
        (agentsWorking.length > 1 ? ' and ' + (agentsWorking.length - 1) + ' more' : '');
    }
    var hasKeeper = String(ws.entry_agent_name || '').trim() !== '';
    var isHQ = !!hqWorkspaceId && ws.id === hqWorkspaceId;
    // The action hint must describe the semantics actually bound (see
    // bindTiles). In select-only mode (the Home cockpit, PRD FR35/FR36/FR125)
    // a pointer click and Space never open — only Enter or the rail's explicit
    // Open Workspace action do. The legacy launcher keeps its select-then-open
    // behavior until /workspaces redirects to Home.
    var actionHint = selectOnlyMode
      ? isSel
        ? '. Selected — press Enter to open'
        : '. Activate to select, Enter to open'
      : isSel
        ? '. Selected — activate to open'
        : '. Activate to select, double-click to open';
    // The economy's pile, spoken. The pile is not focusable on its own (see
    // economyBadgesHTML), so the tile's label is the only place a keyboard user
    // learns it is there and how to open it.
    var economyView = economyTileView(ws.id);
    // Results waiting in the same pile (task-run-show FR43, FR58).
    var results = activity && activity.parcels ? activity.parcels : 0;
    var pileParts = [];
    if (economyView.pending > 0) {
      pileParts.push(
        economyView.pending + (economyView.pending === 1 ? ' run to harvest' : ' runs to harvest')
      );
    }
    if (results > 0) {
      pileParts.push(results + (results === 1 ? ' result waiting' : ' results waiting'));
    }
    var economyLabel = pileParts.length
      ? ', ' + pileParts.join(', ') + ', press H to see them'
      : '';
    return (
      (ws.name || 'Workspace') +
      ', ' +
      tileMeta(ws) +
      (ws.downloads_directory_id ? ', press M for the Downloads mailroom' : '') +
      ', ' +
      statusText +
      (ws.ops_mode ? ', ' + opsModeLabel(ws.ops_mode) : '') +
      (hasKeeper ? ', entry agent ' + ws.entry_agent_name : '') +
      (isHQ ? ', Personal HQ' : '') +
      (usesExistingWorkFolder(ws) ? ', ' + WORK_FOLDER_LABEL : '') +
      (sourceFolderLabel(ws) ? ', Source folder: ' + sourceFolderLabel(ws) : '') +
      economyLabel +
      (pinned ? ', pinned to Home' : '') +
      actionHint +
      workspaceUpdateLabel(ws.id)
    );
  }

  // Only a host option can supply trusted, already-escaped face markup. Never
  // read this seam from a workspace payload (including its agents array).
  function hostAgentPortraitHTML(name, isCommander, options, href) {
    if (options && typeof options.agentPortraitHTML === 'function') {
      var html = options.agentPortraitHTML(name, isCommander, { href: href || '' });
      if (typeof html === 'string') return html;
    }
    return avatarHTML(name, isCommander ? 'is-keeper' : '', href);
  }

  function tileTeamHTML(ws, options) {
    if (!options || typeof options.agentPortraitHTML !== 'function') return '';
    var lead = String(ws.entry_agent_name || '').trim();
    var seen = Object.create(null);
    var names = (lead ? [lead] : [])
      .concat(
        (Array.isArray(ws.agents) ? ws.agents : []).map(function (agent) {
          return typeof agent === 'string' ? agent : agent && (agent.name || agent.agent_name);
        })
      )
      .map(function (name) {
        return String(name || '').trim();
      })
      .filter(function (name) {
        var key = name.toLowerCase();
        if (!key || seen[key]) return false;
        seen[key] = true;
        return true;
      });
    if (!names.length) return '';
    // Two slots beside the art. For a larger roster, keep its first portrait
    // (the Commander if assigned) and use the second slot for the rest count.
    return (
      '<span class="ws-map-tile-team" aria-hidden="true">' +
      names
        .slice(0, names.length > 2 ? 1 : 2)
        .map(function (name) {
          return hostAgentPortraitHTML(name, name === lead, options);
        })
        .join('') +
      (names.length > 2
        ? '<span class="ws-map-tile-team-more">+' + (names.length - 1) + '</span>'
        : '') +
      '</span>'
    );
  }

  function tileHTML(tile, selectedId, index, options) {
    var ws = tile.ws || {};
    var pal = paletteFor(ws.id);
    var active = !!ws.active || folderAgentWorks(ws.id);
    var statusText = tileStatusText(ws);
    var mode = opsModeLabel(ws.ops_mode);
    var hasKeeper = String(ws.entry_agent_name || '').trim() !== '';
    var isHQ = !!hqWorkspaceId && ws.id === hqWorkspaceId;
    var buildingArt = window.OriWorkspaceBuildingArt;
    var buildingVariant = isHQ
      ? 'hq'
      : buildingArt && typeof buildingArt.variantForWorkspace === 'function'
        ? buildingArt.variantForWorkspace(ws)
        : '';
    var blueprintStructure =
      buildingVariant && buildingArt && typeof buildingArt.svgForVariant === 'function'
        ? buildingArt.svgForVariant(buildingVariant, { context: 'map' })
        : '';
    var structure = blueprintStructure || (isHQ ? structSVGHQ() : structSVG(pal));
    var isSel = selectedId && ws.id === selectedId;
    var selected = isSel ? ' is-selected' : '';
    var isMulti = !!multiSelected[ws.id];
    var multiCls = isMulti ? ' is-multi' : '';
    // Layer coordinates: the node's world anchor with the world layer's origin
    // already subtracted by canvasHTML. The building itself knows only where it
    // sits in the world; nothing here reads the container (FR-2).
    var left = Number(tile.left) || 0;
    var top = Number(tile.top) || 0;
    var meta = tileMeta(ws);
    var compactMeta = tileMeta(ws, true);
    var folder = scopeGroupId && ws.kind !== 'group' ? sourceFolders?.get(ws.id) : null;

    return (
      '<button type="button" class="ws-map-tile' +
      selected +
      multiCls +
      (tile.preview ? ' ws-map-preview' : '') +
      (isHQ ? ' is-hq' : '') +
      queuedClasses(ws.id) +
      // A folder agent is working on this tile: the same line that lights its
      // LED also marks the tile, so the mark ends when the look ends, fails or
      // reports (visual-hire FR18).
      (folderAgentWorks(ws.id) ? ' is-agent-working' : '') +
      // A wait stands on this tile: its mark (a sibling button, see
      // waitMarkHTML) lies over the status flag, which is then not drawn twice.
      (waitMarkText(ws.id) ? ' has-wait-mark' : '') +
      '" ' +
      'data-ws-id="' +
      escapeHtml(ws.id) +
      '" ' +
      'aria-pressed="' +
      (isSel ? 'true' : 'false') +
      '" ' +
      'style="left:' +
      left +
      'px;top:' +
      top +
      'px;--i:' +
      (index || 0) +
      '" ' +
      'data-update-accessible-suffix="' +
      escapeHtml(workspaceUpdateLabel(ws.id)) +
      '" ' +
      'aria-label="' +
      escapeHtml(tileAccessibleName(ws, isSel, null, tile.pinned)) +
      '">' +
      '<span class="ws-map-tile-check" data-ws-check role="checkbox" tabindex="-1" ' +
      'aria-checked="' +
      (isMulti ? 'true' : 'false') +
      '" ' +
      'aria-label="Select for bulk action" ' +
      'title="Select for bulk action (or Shift/Cmd + Enter on the tile)"' +
      // Drawn on Home and on a group page alike: a group's host passes the same
      // bulk callbacks Home does, so its members check the same way.
      '></span>' +
      '<span class="ws-map-tile-flag' +
      (chatWork[ws.id] ? ' has-chat-work' : '') +
      '" title="' +
      escapeHtml(statusTitle(ws.id, statusText)) +
      '"><span class="ws-map-led' +
      (active ? ' is-working' : '') +
      '"></span><span class="ws-map-tile-status">' +
      escapeHtml(statusText) +
      '</span></span>' +
      // The agent at work wears its face on the tile's corner while its line is
      // set; decorative, the status line says the same in words (FR17).
      (tileTeamHTML(ws, options) ||
        (folderAgentWorks(ws.id) && folderAgentFaces[ws.id]
          ? '<span class="ws-map-tile-face" aria-hidden="true">' +
            folderAgentFaces[ws.id] +
            '</span>'
          : '')) +
      (hasKeeper ? '<span class="ws-map-tile-crest" title="Commander (locked)">★</span>' : '') +
      (isHQ ? '<span class="ws-map-tile-hq-badge" title="Personal HQ">HQ</span>' : '') +
      // Same badge slot as HQ, so the economy's badges inherit the tile's own
      // custom properties and render correctly in both themes (FR36).
      economyBadgesHTML(ws.id) +
      (tile.pinned ? homePinHTML() : '') +
      structure +
      '<span class="ws-map-tile-name">' +
      tileNameHTML(ws) +
      '</span>' +
      (ws.shape === 'anchored' && ws.downloads_directory_id
        ? '<span data-mailroom>Checking…</span>'
        : '') +
      (scopeGroupId && ws.kind !== 'group'
        ? '<span class="ws-map-source-folder music-source-tag" data-source-folder' +
          (Number.isInteger(folder?.hue) ? ' style="--folder-hue:' + folder.hue + '"' : '') +
          (folder?.label ? '' : ' hidden') +
          '>' +
          escapeHtml(folder?.label || '') +
          '</span>'
        : '') +
      '<span class="ws-map-work-folder-hint" aria-hidden="true"' +
      (usesExistingWorkFolder(ws) ? '' : ' hidden') +
      '>' +
      WORK_FOLDER_LABEL +
      '</span>' +
      (mode
        ? '<span class="ws-map-tile-type"' +
          (mode === 'Guided' ? ' data-routine' : '') +
          '>' +
          escapeHtml(mode) +
          '</span>'
        : '') +
      // Keep the full caption in the tooltip and accessible name when space
      // is needed for the update strip.
      '<span class="ws-map-tile-meta' +
      (songFacts[ws.id] ? ' has-song-facts' : '') +
      '" title="' +
      escapeHtml(meta) +
      '"' +
      (compactMeta ? '' : ' data-routine') +
      '>' +
      escapeHtml(compactMeta || meta) +
      '</span>' +
      '<span data-workspace-update-markers>' +
      workspaceUpdateMarkers(ws.id) +
      '</span>' +
      '</button>'
    );
  }

  /**
   * One agent standing on a group's own map.
   *
   * A button, so it is focusable and activates like a building; the host
   * decides what activating it means (its Unit Sheet). The Commander is the
   * command post — a building-sized plate — and specialists are smaller units.
   * State is carried by text as well as colour: the role and status are
   * spelled out, and the Commander has its crest (FR-120).
   */
  function unitHTML(record, index) {
    var unit = record.unit;
    var tone = String(unit.tone || 'idle')
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '');
    var portrait =
      unit.portraitHTML || avatarHTML(unit.name, unit.commander ? 'is-keeper' : 'ws-map-unit-face');
    return (
      '<button type="button" class="ws-map-unit' +
      (unit.commander ? ' is-commander' : '') +
      (unit.selected ? ' is-selected' : '') +
      ' tone-' +
      tone +
      '" data-unit-id="' +
      escapeHtml(unit.id) +
      '" aria-pressed="' +
      (unit.selected ? 'true' : 'false') +
      '" style="left:' +
      (Number(record.x) || 0) +
      'px;top:' +
      (Number(record.y) || 0) +
      'px;--i:' +
      (index || 0) +
      '" aria-label="' +
      escapeHtml(
        unit.name +
          ', ' +
          (unit.role ? unit.role + ', ' : '') +
          unit.status +
          '. Activate to open the Unit Sheet'
      ) +
      '">' +
      '<span class="ws-map-unit-plate" aria-hidden="true">' +
      (unit.commander ? '<span class="ws-map-unit-crest">★</span>' : '') +
      '<span class="ws-map-unit-portrait">' +
      portrait +
      '</span>' +
      '</span>' +
      // One caption card, so the text reads on any floor in either theme.
      '<span class="ws-map-unit-caption" aria-hidden="true">' +
      '<span class="ws-map-unit-name">' +
      escapeHtml(unit.name) +
      '</span>' +
      (unit.role ? '<span class="ws-map-unit-role">' + escapeHtml(unit.role) + '</span>' : '') +
      '<span class="ws-map-unit-status"><span class="ws-map-led' +
      (unit.working ? ' is-working' : '') +
      '"></span>' +
      escapeHtml(unit.status) +
      '</span>' +
      '</span>' +
      '</button>'
    );
  }

  function hqSiteHTML(cell, selectedId, index, view) {
    var isSelected = selectedId === HQ_SITE_ID;
    var left = Number(cell && cell.left) || 0;
    var top = Number(cell && cell.top) || 0;
    var status = view.statusLabel || 'Not created';
    var spoken = view.statusText || status;
    return (
      '<button type="button" class="ws-map-tile ws-map-hq-site' +
      (isSelected ? ' is-selected' : '') +
      (view.repair ? ' is-repair' : '') +
      // A new user's site already says "Starts here" in its caption and name;
      // the short corner flag would only collide with the pin and badge.
      (view.statusText === 'Your Personal HQ starts here' ? ' is-new' : '') +
      '" ' +
      'data-hq-site aria-pressed="' +
      (isSelected ? 'true' : 'false') +
      '" ' +
      'style="left:' +
      left +
      'px;top:' +
      top +
      'px;--i:' +
      (index || 0) +
      '" ' +
      'aria-label="Personal HQ site, ' +
      escapeHtml(spoken) +
      (view.hireFirst ? '. Opens assistant setup">' : '. Activate to view setup options">') +
      '<span class="ws-map-tile-flag"><span class="ws-map-led"></span>' +
      escapeHtml(status) +
      '</span>' +
      '<span class="ws-map-tile-hq-badge" title="Personal HQ site">HQ site</span>' +
      structSVGHQSite() +
      '<span class="ws-map-tile-name">Personal HQ</span>' +
      '<span class="ws-map-tile-type">Personal</span>' +
      '<span class="ws-map-tile-meta">' +
      escapeHtml(status) +
      '</span>' +
      '</button>'
    );
  }

  // How a district states its size in words. "Unavailable" is deliberately
  // distinct from a truthful zero: a group that has not reported its contents
  // must not claim to be empty (#346 FR-107).
  function districtCountLabel(count) {
    if (typeof count !== 'number' || !isFinite(count) || count < 0) return 'Count unavailable';
    if (count === 0) return 'No workspaces';
    return count === 1 ? '1 workspace' : count + ' workspaces';
  }

  /**
   * An expanded district and its header (#346 FR-139 – FR-145).
   *
   * The header replaces the detached `▢ Name · Group` tag and the `⤧` glyph that
   * preceded it. Both were unlabelled in every sense that mattered: the tag
   * claimed a click would "Open" the group when on Home a click only selects it,
   * and the glyph gave a screen reader a symbol with no name and a sighted user
   * no idea it was a drag handle.
   *
   * The three header controls stay separate on purpose. Selecting a group,
   * moving everything inside it, and reaching its actions are three different
   * intentions, so the label remains a button rather than becoming a drag
   * target. With Drag enabled, the district's otherwise-empty surface is also
   * a direct-manipulation target; the named Move control remains the clear,
   * touch-sized and keyboard-focusable affordance (FR-144, design §6).
   */
  // The tag's accessible name. Home selects on click and opens on Enter, so the
  // control cannot promise "Open" as its only meaning. It names the group and
  // its state instead, and aria-pressed carries the selection (FR-141, FR-143).
  // A wait under this header adds the mark's words (rule 5). Shared by the draw
  // and the in-place update so the two can never disagree.
  function districtTagLabel(d) {
    var ws = (d && d.ws) || {};
    var name = ws.name || 'Group';
    var templateType =
      ws.group_template && ws.group_template.kind === 'managed_home'
        ? String(ws.group_template.name || '').trim()
        : '';
    var commander = d && d.nested ? String(ws.entry_agent_name || '').trim() : '';
    var label =
      name +
      (baseDistrict(ws) ? ' Base, ' : ' group, ') +
      (templateType ? templateType + ' template, ' : '') +
      districtCountLabel(d && d.memberCount);
    if (commander) label += ', commander ' + commander;
    var mark = waitMarkText(ws.id);
    return mark ? label + ', ' + mark : label;
  }

  // The tree classifies the destination. The studio variant below is artwork only.
  function baseDistrict(ws) {
    return ws?.kind === 'group' && ['base', 'music', 'provider'].includes(ws.navigation_kind);
  }

  function basePlot(d) {
    return (
      baseDistrict(d.ws) &&
      (d.preview || (!d.parentId && !d.nested)) &&
      !d.bare &&
      !d.conflict &&
      !moveModeEnabled &&
      !placementSession &&
      (d.preview || d.collapsed || d.memberCount === 0)
    );
  }

  function homePinHTML() {
    return '<span class="ws-map-home-pin" title="Pinned to Home"><svg aria-hidden="true" width="20" height="20" viewBox="-10 -10 20 20"><path d="M-5-7H5V-4H4L3 0L6 2V3H1L0 9L-1 3H-6V2L-3 0L-4-4H-5Z" fill="#ffda86" stroke="#44331b" stroke-width="2" stroke-linejoin="round" paint-order="stroke"/></svg><span class="visually-hidden">Pinned to Home</span></span>';
  }

  function previewLinksHTML(d) {
    if (!d.preview || d.collapsed || !d.memberCount) return '';
    const count = d.memberCount;
    const paths =
      count === 1 ? [0] : count === 2 ? [-88, 88] : count === 3 ? [-176, 0, 176] : [-176, 176];
    const lines = paths.map(x => `<path d="M${x * 0.4} 1 L${x} 38"/>`).join('');
    const more =
      count > 3
        ? `<button type="button" class="ws-map-preview-more" data-base-more="${escapeHtml(d.ws.id)}" aria-label="+${count - 2} more · View all ${count} workspaces in ${escapeHtml(d.ws.name)}">+${count - 2} more <span aria-hidden="true">›</span></button>`
        : '';
    return `<svg class="ws-map-preview-lines" aria-hidden="true" viewBox="-264 0 528 40">${lines}</svg>${more}`;
  }

  function districtHTML(d, selectedId, options) {
    var ws = d.ws || {};
    // A selected GROUP must keep its highlight across a re-mount, not only
    // until the next applySelection call (PRD FR58).
    var isSel = !!selectedId && ws.id === selectedId;
    // The effective frame resolved by computeWorldLayout. It is presentation
    // only — it grows around a member that moved and never claims that geometry
    // changed membership (#346 FR-29, FR-8).
    var left = Number(d.left) || 0;
    var top = Number(d.top) || 0;
    var width = Number(d.width) || CELL_W;
    var height = Number(d.height) || CELL_H;
    var name = ws.name || 'Group';
    const base = baseDistrict(ws);
    const music = base && ws.navigation_kind === 'music';
    const songCount = music && metadataValue(options, 'songCounts', ws.id);
    var label = name + (base ? ' Base' : ' group');
    var countLabel =
      base && d.memberCount === 0 ? '0 workspaces' : districtCountLabel(d.memberCount);
    if (d.preview && ws.home_pins_unavailable) countLabel += ' · Pins unavailable';
    // A program Home names its template type separately from its editable name.
    // The server derives it from the Home's program state, never from the name.
    var templateType =
      ws.group_template && ws.group_template.kind === 'managed_home'
        ? String(ws.group_template.name || '').trim()
        : '';
    // A district whose frame has ended up around something that is not in it —
    // always because the hierarchy changed underneath it, never because of
    // anything the user did on the Map (#346 FR-88).
    var conflict = d.conflict || null;
    // A collapsed district is the same group in a compact state, not a new kind
    // of thing: the same header, the same three controls, the same identity —
    // just without its buildings drawn (#346 FR-106, FR-117).
    var collapsed = !!d.collapsed;
    // Preset CLASSES, never inline style. The identifier is validated against
    // the catalog first, so an unknown or hostile one becomes the default and
    // can never be interpolated into a rule (#346 FR-125, FR-194).
    var accent = safeAccent(d.accent);
    var theme = safeTheme(d.theme);
    // A district inside another (a folder workspace inside its Home) names its
    // Commander, its own entry agent, so it reads as a place with someone in
    // charge rather than as one more building (FR13, FR15).
    var nested = !!d.nested && !d.preview;
    var commander = nested ? String(ws.entry_agent_name || '').trim() : '';
    const art = window.OriWorkspaceBuildingArt;
    const building = basePlot(d) && art?.svgForVariant(art.variantForBase(ws), { context: 'map' });
    return (
      '<div class="ws-map-district ws-map-accent-' +
      accent +
      ' ws-map-theme-' +
      theme +
      (nested ? ' is-nested' : '') +
      (d.sign ? ' has-group-sign' : '') +
      (building ? ' ws-map-base-plot' : '') +
      (nested && width < NESTED_WIDE_W ? ' is-narrow' : '') +
      (collapsed ? ' is-collapsed' : '') +
      (templateType && width < 320 ? ' is-compact' : '') +
      (conflict ? ' is-conflicted' : '') +
      (ws.id === placementHighlightGroupId ? ' is-placement-highlighted' : '') +
      '" role="group" aria-label="' +
      escapeHtml(conflict ? label + ', needs layout attention' : label) +
      '" ' +
      'data-group-id="' +
      escapeHtml(ws.id) +
      '" ' +
      'style="' +
      (d.sign
        ? '--sign-left:' +
          (d.sign.x - left) +
          'px;--sign-top:' +
          (d.sign.y - top + (d.sign.above ? d.sign.height : 0)) +
          'px;--sign-shift:' +
          (d.sign.above ? '-100%' : '0') +
          ';--sign-width:' +
          d.sign.width +
          'px;'
        : '') +
      'left:' +
      left +
      'px;top:' +
      top +
      'px;width:' +
      width +
      'px;height:' +
      height +
      'px">' +
      '<div class="ws-map-district-header' +
      (libraryBadges[ws.id] ? ' has-library-badge' : '') +
      // A header that holds a wait mark may wrap onto a second row (the mark
      // never shrinks to fit a narrow one).
      (waitMarkText(ws.id) ? ' has-wait-mark' : '') +
      '">' +
      '<button type="button" class="ws-map-district-tag' +
      (isSel ? ' is-selected' : '') +
      '" data-ws-id="' +
      escapeHtml(ws.id) +
      '" ' +
      'aria-pressed="' +
      (isSel ? 'true' : 'false') +
      '" ' +
      // The full name stays available to assistive technology even when the
      // visible label truncates (FR-135).
      'title="' +
      escapeHtml(templateType ? name + ' — ' + templateType + ' template' : name) +
      '" ' +
      'aria-label="' +
      escapeHtml(districtTagLabel(d)) +
      '">' +
      '<span class="ws-map-district-name">' +
      escapeHtml(name) +
      '</span>' +
      (!base && templateType && templateType !== name
        ? '<span class="ws-map-district-type">' + escapeHtml(templateType) + '</span>'
        : '') +
      '<span class="ws-map-district-count">' +
      escapeHtml(countLabel) +
      '</span>' +
      (commander
        ? '<span class="ws-map-district-commander" title="' +
          escapeHtml('Commander: ' + commander) +
          '"><span aria-hidden="true">★ </span>' +
          escapeHtml(commander) +
          '</span>'
        : '') +
      '</button>' +
      // A wait under this header stands here, beside the Commander's name: a
      // sibling of the tag, as the library badge is (see waitMarkHTML).
      (music && (d.sign || building)
        ? '<span class="ws-map-song-count">' +
          escapeHtml(
            songCount ||
              (options?.metadata?.songCounts === null ? 'Loading songs…' : 'Song count unavailable')
          ) +
          '</span>'
        : '') +
      waitMarkHTML(ws.id, name) +
      libraryBadgeHTML(ws.id) +
      (!building && (d.bare || d.sign)
        ? districtOpenHTML(ws.id, name, base ? 'Open Base' : d.sign ? 'Open group' : 'Open')
        : '') +
      (d.bare || (building && !d.memberCount)
        ? ''
        : districtLayoutControlsHTML(ws.id, name, collapsed)) +
      districtMenuButtonHTML(ws.id, name) +
      '</div>' +
      (building
        ? districtOpenHTML(ws.id, name, 'Open Base', building + tileTeamHTML(ws, options))
        : '') +
      previewLinksHTML(d) +
      districtConflictHTML(conflict) +
      '</div>'
    );
  }

  // Layout controls belong to Home; both maps offer the actions menu.
  function districtLayoutControlsHTML(id, name, collapsed) {
    return (
      // Collapse is its own control with its own accurate label, distinct from
      // selecting, opening, moving, and deleting the group (#346 FR-109,
      // FR-145). aria-expanded lives here rather than on the outline because
      // this is the control that changes it (FR-110).
      '<button type="button" class="ws-map-district-collapse" data-group-collapse="' +
      escapeHtml(id) +
      '" aria-expanded="' +
      (collapsed ? 'false' : 'true') +
      '" aria-label="' +
      escapeHtml((collapsed ? 'Expand group: ' : 'Collapse group: ') + name) +
      '" title="' +
      escapeHtml(collapsed ? 'Expand group' : 'Collapse group') +
      '"><span aria-hidden="true">' +
      (collapsed ? '▸' : '▾') +
      '</span></button>' +
      // A separate, touch-sized handle for cluster movement. The empty district
      // surface can also be dragged while Drag is on, but the label remains
      // selection-only and every existing group action — select, overview,
      // open, delete, Tree management — stays reachable (FR-85, FR-94).
      //
      // The ⤧ glyph is the map's established symbol for this and stays. What
      // made it cryptic was never the symbol — it was that the control had no
      // name at all, so a screen reader read a bare character and a hover said
      // nothing about what would move. The name is what FR-140 asked for, and
      // the name is what changed.
      '<button type="button" class="ws-map-district-handle" data-group-drag="' +
      escapeHtml(id) +
      '" aria-label="' +
      escapeHtml('Move group: ' + name) +
      '" title="' +
      escapeHtml('Move group: ' + name) +
      '"><span class="ws-map-district-grip" aria-hidden="true">⤧</span></button>'
    );
  }

  function districtMenuButtonHTML(id, name) {
    return (
      // The overflow control opens the same menu right-click does, so a pointer
      // user who never right-clicks and a keyboard user both reach the group's
      // actions (FR-139, FR-149).
      '<button type="button" class="ws-map-district-more" data-group-menu="' +
      escapeHtml(id) +
      '" aria-haspopup="menu" aria-expanded="false" aria-label="' +
      escapeHtml('Actions for ' + name + ' group') +
      '" title="' +
      escapeHtml('Actions for ' + name) +
      '"><span aria-hidden="true">⋯</span></button>'
    );
  }

  // Both the top-level sign and the bare header on a group page have a
  // visible way in, distinct from selecting the name or opening the menu.
  function districtOpenHTML(id, name, text, building) {
    return (
      '<button type="button" class="ws-map-district-open' +
      (building ? ' ws-map-base-building' + queuedClasses(id) : '') +
      '" data-group-open="' +
      escapeHtml(id) +
      '" aria-label="' +
      escapeHtml('Open ' + (text === 'Open Base' ? 'Base · ' + name : name + ' group')) +
      '" title="' +
      escapeHtml('Open ' + name) +
      '">' +
      (building || text + '<span aria-hidden="true"> ›</span>') +
      '</button>'
    );
  }

  // Explanatory text, not a colour: it names what the frame has ended up
  // around and what the user can do about it (FR-88, FR-163).
  function districtConflictHTML(conflict) {
    return conflict
      ? '<p class="ws-map-district-conflict" role="status">' +
          escapeHtml(
            'This group’s outline now reaches ' +
              conflict.name +
              ', which is not in it. Move or resize the group, or move its workspaces.'
          ) +
          '</p>'
      : '';
  }

  /**
   * Draw the world.
   *
   * The canvas is the viewport; the layer inside it holds every building at its
   * world anchor with the layer's origin subtracted. Keeping that one
   * subtraction in a single place is what lets the same anchors be rendered by
   * a scrolled layer today and by a panned/zoomed camera later without touching
   * a single node coordinate.
   */
  function vaultBesideHQ(nodes, districts, id) {
    var hq = nodes.find(n => n.id === id);
    if (!hq) return null;
    var occupied = nodes.map(n => ({ x: n.x, y: n.y, width: CELL_W, height: CELL_H }));
    districts.forEach(d => {
      occupied.push(d);
      if (d.sign) occupied.push(d.sign);
    });
    for (var ring = 1; ring <= 12; ring++) {
      for (var row = 0; row <= ring; row++) {
        for (var side of [1, -1]) {
          for (var vertical of [1, -1]) {
            let candidate = {
              x: hq.x + side * (ring - row) * CELL_W,
              y: hq.y + vertical * row * CELL_H,
              width: CELL_W,
              height: CELL_H
            };
            if (!occupied.some(rect => rectsOverlap(rect, candidate))) return candidate;
          }
        }
      }
    }
    return { x: Math.max(...occupied.map(r => r.x + r.width)), y: hq.y };
  }

  function canvasHTML(workspaces, selectedId, options) {
    var opts = options || {};
    var site = hqSiteView(hqStatus);
    const geometry = {
      positions: layoutState.positions,
      viewport: opts.viewport,
      hqSite: site.show,
      privateHQ: hqWorkspaceId,
      scope: scopeGroupId ? { groupId: scopeGroupId, nested: scopeNested } : null,
      units: scopeGroupId ? scopeUnits : null,
      landmarks: opts.landmarks
    };
    if (homeDockMode() && moveModeEnabled && moveUnfold.size) {
      geometry.groupPresentations = { ...layoutState.groups };
      for (const id of moveUnfold)
        geometry.groupPresentations[id] = { ...presentationFor(id), collapsed: false };
    }
    lastWorldLayout = computeWorldLayout(workspaces, geometry);
    const layout =
      homeDockMode() && !moveModeEnabled && !placementSession
        ? homeLayout(workspaces, geometry, lastWorldLayout)
        : lastWorldLayout;
    // Nodes carry their raw world coordinates into the DOM; the world layer's
    // camera transform is the only thing standing between world space and the
    // screen (FR-31). Nothing here subtracts an origin, so panning and zooming
    // move one element rather than rewriting every position.
    visibleLayout = layout;
    for (const node of layout.hiddenNodes) delete multiSelected[node.id];
    // Each wait is assigned to the one place this layout draws for it, before
    // any place is drawn: a tile, a header and a name all read the result.
    waitIndex = waitPlaceIndex(layout, workspaces, scopeGroupId);
    waitPlaces = rollUpFolderAgentWaits(folderAgentWaits, waitIndex);
    function toLayer(point) {
      return { left: point.x, top: point.y };
    }

    var parts = [];
    layout.districts.forEach(function (district) {
      // On the group's own page everything drawn is in the group, so its frame
      // would enclose the whole map and say nothing (group-map-build PRD §10).
      // The district is still resolved — members keep Home's exact automatic
      // placement — it is just not drawn.
      if (scopeGroupId && district.id === scopeGroupId) return;
      var placed = toLayer(district);
      parts.push(
        districtHTML(
          {
            ws: district.ws,
            left: placed.left,
            top: placed.top,
            width: district.width,
            height: district.height,
            memberCount: district.memberCount,
            preview: district.preview,
            sign: district.sign,
            collapsed: district.collapsed,
            conflict: district.conflict,
            accent: district.accent,
            theme: district.theme,
            nested: !!district.parentId,
            // A group's own page draws no district chrome (group-map-build PRD
            // §10): a sub-district there shows who and what it holds, its
            // members open from their buildings, and it opens from its own
            // Open button.
            bare: !!scopeGroupId
          },
          selectedId,
          options
        )
      );
    });
    const scope = scopeGroupId && findWs(workspaces, scopeGroupId);
    const pins = baseDistrict(scope) && scope.home_pins?.ids;
    layout.nodes.forEach(function (node, index) {
      var placed = toLayer(node);
      parts.push(
        tileHTML(
          {
            ws: node.ws,
            left: placed.left,
            top: placed.top,
            preview: node.preview,
            pinned: node.pinned || (Array.isArray(pins) && pins.includes(node.id))
          },
          selectedId,
          index,
          options
        )
      );
      // The wait mark is the tile's next sibling in the world layer, at the
      // tile's own coordinates, so it pans, zooms and tabs with its tile.
      parts.push(waitMarkHTML(node.id, node.ws && node.ws.name, placed));
    });
    if (layout.hqSite) {
      parts.push(hqSiteHTML(toLayer(layout.hqSite), selectedId, layout.nodes.length, site));
    }
    if (layout.privateSite) {
      var spot = layout.privateSite;
      // Only bridge the adjacent lots; never draw through a district or another tile.
      var home = layout.nodes.find(node => node.id === hqWorkspaceId);
      var route =
        home && home.y === spot.y && Math.abs(home.x - spot.x) === CELL_W
          ? home.x < spot.x
            ? 'west'
            : 'east'
          : '';
      parts.push(`<button type="button" data-private-site="${escapeHtml(hqWorkspaceId)}" data-state="proposed" data-route="${route}" class="pv-site" aria-haspopup="dialog" style="left:${spot.x}px;top:${spot.y}px">
        <span class="pv-site-art" aria-hidden="true"></span>
        <span class="pv-placard"><strong>Personal Vault</strong><small>Set up my Vault</small></span></button>`);
      if (typeof document !== 'undefined' && typeof window.requestAnimationFrame === 'function')
        window.requestAnimationFrame(() => window.OriPrivateHome?.refreshBuilding());
    }
    layout.landmarks.forEach(site => {
      parts.push(`<button type="button" class="ws-map-landmark" data-base-landmark="${escapeHtml(site.key)}"
        style="left:${site.x}px;top:${site.y}px"><span>${escapeHtml(site.label)}</span></button>`);
    });
    var vacantLot = null;
    var emptyGroup = scopeGroupId && !layout.nodes.length && !layout.landmarks.length;
    if (emptyGroup && layout.units.length) {
      layout.districts.forEach(function (district) {
        if (district.id === scopeGroupId) vacantLot = district.expandedFrame || district;
      });
    }
    if (vacantLot) {
      // With agents standing on the ground, a screen-centred note would sit on
      // top of them. The note marks the group's empty lot instead, beside its
      // Commander, where the first building will go.
      parts.push(
        scopedEmptyHTML(
          scopeGroupId,
          ' is-lot',
          ' style="left:' +
            vacantLot.x +
            'px;top:' +
            vacantLot.y +
            'px;width:' +
            vacantLot.width +
            'px;height:' +
            vacantLot.height +
            'px"'
        )
      );
    }
    layout.units.forEach(function (record, index) {
      parts.push(unitHTML(record, layout.nodes.length + index));
    });
    // No ordinary create pad is drawn among the sites (#367). Creating a
    // workspace belongs to the chrome around the map — the topbar's ⊕ New
    // Workspace, and Home's workspace-area header — not to a building-shaped
    // tile competing with real workspaces for a spot in the world. The
    // zero-workspace presentations keep their own create actions: the legacy
    // hero in emptyCanvasHTML, and the cockpit's create/import overlay.
    //
    // No candidate marker either: build is not a mode any more, so there is no
    // in-between state to preview. Right-click is the coordinate.

    var settling = layoutState.status === 'loading' ? ' is-settling' : '';
    var readOnly = layoutState.status === 'unavailable' ? ' is-readonly' : '';
    return {
      html:
        '<div class="ws-map-canvas' +
        settling +
        readOnly +
        (layout.nodes.length === 1 ? ' has-one-site' : '') +
        (placementSession ? ' is-placement-active' : '') +
        '" role="group" aria-label="Workspaces map" tabindex="0"' +
        (settling ? ' aria-busy="true"' : '') +
        ' data-ws-map-viewport>' +
        '<div class="ws-map-world">' +
        parts.join('') +
        placementPreviewHTML() +
        '</div>' +
        // A group with no members yet says so in screen space, where the copy
        // stays readable at any zoom; the host's toolbar carries Build and Add
        // existing (group-map-build FR-27).
        (emptyGroup && !vacantLot ? scopedEmptyHTML(scopeGroupId, '', '') : '') +
        placementControlsHTML() +
        // The resize overlay lives OUTSIDE the world layer on purpose. Inside
        // it, the camera transform would scale the handles with the map, so at
        // 10% zoom a 44px target would be 4px of screen (#346 FR-55, FR-56).
        // Here it is screen-space, and worldToScreen re-places it on every
        // render, camera change, and viewport resize.
        resizeOverlayHTML() +
        '</div>' +
        cameraControlsHTML(),
      empty: layout.nodes.length === 0,
      layout: layout
    };
  }

  /**
   * The selected district's resize overlay (#346 FR-52 – FR-57).
   *
   * Rendered empty and hidden; positionResizeOverlay fills it in when an
   * expanded district is selected and the layout is writable. An unselected
   * district shows no handles and no permanent toolbar (FR-53).
   *
   * Only the handles themselves take pointer input — the box between them is
   * inert, so panning, selecting, and right-clicking the map underneath a
   * selected district all still work (FR-157).
   */
  function resizeOverlayHTML() {
    var handles = RESIZE_HANDLES.map(function (handle) {
      return (
        '<button type="button" class="ws-map-resize-handle ws-map-resize-' +
        handle +
        '" data-resize-handle="' +
        handle +
        '" tabindex="-1" aria-label=""><span class="ws-map-resize-dot" aria-hidden="true"></span>' +
        '</button>'
      );
    }).join('');
    return (
      '<div class="ws-map-resize-overlay" data-ws-map-resize hidden>' +
      '<div class="ws-map-resize-box" data-ws-map-resize-box>' +
      handles +
      '</div>' +
      '<div class="ws-map-resize-readout" data-ws-map-resize-readout hidden></div>' +
      '</div>'
    );
  }

  /**
   * Visible camera controls.
   *
   * Every navigation gesture the map supports by pointer also has a button
   * here, so a wheel, a trackpad, and a steady hand are conveniences rather
   * than requirements (FR-37, FR-115). The three framing actions are separate
   * and named for what they do: Fit All changes the zoom to show everything,
   * Center Selected moves the view to one record, Reset View returns to the
   * default view. None of them moves a building — that distinction is what
   * keeps Reset View from being mistaken for Reset Layout (FR-42, FR-109).
   */
  function cameraControlsHTML() {
    var snapOn = layoutState.snapToGrid;
    var readOnly = layoutState.status !== 'ready';
    // Two clusters, because they are two different jobs. Navigation moves the
    // camera and can never change the map; the placement actions change where
    // things are. Keeping them apart also keeps either group from growing into
    // a bar that covers the buildings it is meant to help with.
    var placementActions =
      '<div class="ws-map-actions" role="group" aria-label="Map placement actions">' +
      // Build is not a button any more (#317). It was a mode — press Build, then
      // click a spot — and the context menu already knows the spot: right-click
      // where you want the workspace and choose Build. One gesture instead of
      // three, and no mode to be stuck in.
      '<button type="button" class="ws-map-ctl ws-map-ctl--wide" data-map-drag aria-pressed="' +
      (moveModeEnabled ? 'true' : 'false') +
      '"' +
      (readOnly ? ' disabled' : '') +
      '>Move: ' +
      (moveModeEnabled ? 'on' : 'off') +
      '</button>' +
      '<button type="button" class="ws-map-ctl ws-map-ctl--wide" data-map-snap aria-pressed="' +
      (snapOn ? 'true' : 'false') +
      '"' +
      (readOnly ? ' disabled' : '') +
      '>Snap: ' +
      (snapOn ? 'on' : 'off') +
      '</button>' +
      // Reset Layout is deliberately worded and placed apart from Reset View:
      // one changes where the camera is, the other changes where every building
      // is (FR-109).
      '<button type="button" class="ws-map-ctl ws-map-ctl--wide" data-map-reset-layout' +
      (readOnly ? ' disabled' : '') +
      '>Reset layout…</button>' +
      '<button type="button" class="ws-map-ctl ws-map-ctl--wide" data-map-undo-reset hidden>Undo reset</button>' +
      '<button type="button" class="ws-map-ctl" data-map-help aria-expanded="false" aria-label="How the map works">?</button>' +
      '</div>';
    if (homeDockMode()) return homeDockHTML(readOnly, snapOn);
    // Zoom only. Fit all, Center selected and Reset view moved into the
    // canvas context menu (#317): they are framing choices you make about a
    // spot on the map, so they belong under the cursor rather than in a
    // permanent strip across the bottom of it. Keyboard users reach them by
    // Shift+F10 on the focused canvas, which opens that same menu; 0 still
    // resets the view directly. (Home's dock brings Fit all back as a button;
    // see homeDockHTML.)
    var viewControls = zoomControlsHTML('');
    // A group page sits under page-wide floating widgets (Ori Help, the
    // assistant) that own the viewport's bottom-right corner, so there both
    // clusters dock together at the bottom-left instead of one sitting under
    // them (group-map-build PRD §10).
    var controls = scopeGroupId
      ? '<div class="ws-map-control-dock">' + viewControls + placementActions + '</div>'
      : placementActions;
    return (
      buildBannerHTML() +
      controls +
      helpHTML() +
      (readOnly ? layoutNoticeHTML() : '') +
      (scopeGroupId ? '' : viewControls) +
      '<p class="ws-map-live" data-map-live role="status" aria-live="polite"></p>'
    );
  }

  // The scoped map shares its canvas with the roster and stations. Keep the
  // warning inside the same unobstructed rectangle used to frame buildings.
  function layoutNoticeHTML() {
    var inset = scopeGroupId
      ? ' style="top:' +
        Math.max(12, frameInsets.top) +
        'px;left:' +
        Math.max(16, frameInsets.left) +
        'px;right:' +
        Math.max(16, frameInsets.right) +
        'px"'
      : '';
    return (
      '<p class="ws-map-notice" role="status"' +
      inset +
      '>Positions cannot be saved right now. You can still look around. Moving buildings is unavailable until the map layout loads.</p>'
    );
  }

  function zoomControlsHTML(extra) {
    return (
      '<div class="ws-map-controls" role="group" aria-label="Map view controls">' +
      '<button type="button" class="ws-map-ctl" data-map-zoom-out aria-label="Zoom out">−</button>' +
      '<span class="ws-map-zoom" data-map-zoom-readout aria-hidden="true">100%</span>' +
      '<button type="button" class="ws-map-ctl" data-map-zoom-in aria-label="Zoom in">+</button>' +
      extra +
      '</div>'
    );
  }

  /**
   * Home's bottom-left dock.
   *
   * Two clusters in one row — the camera (zoom, readout, Fit all) and the
   * tools (Arrange, help) — so the bottom-right corner stays the personal
   * assistant's. Camera buttons never move a building. Arrange only DISCLOSES
   * Move, Snap, and Reset layout: opening it changes nothing, and the Move
   * state stays on the Arrange button itself so it is visible even while the
   * disclosure is closed.
   *
   * Each disclosure follows its trigger in the markup, so Tab goes from
   * Arrange straight into Move and Snap. Both open above the dock, and
   * syncDockMetrics hands CSS the theatre's size so they scroll inside
   * themselves rather than running off the top of a short map.
   */
  function homeDockHTML(readOnly, snapOn) {
    var disabled = readOnly ? ' disabled' : '';
    var arrangeOpen = dockPanel === 'arrange';
    var helpOpen = dockPanel === 'help';
    return (
      buildBannerHTML() +
      '<div class="ws-map-control-dock is-home" data-map-dock>' +
      zoomControlsHTML(
        '<button type="button" class="ws-map-ctl ws-map-ctl--wide" data-map-fit>Fit all</button>'
      ) +
      '<div class="ws-map-dock-tools" role="group" aria-label="Map tools">' +
      '<button type="button" class="ws-map-ctl ws-map-ctl--wide ws-map-arrange" data-map-arrange aria-controls="wsMapArrangePanel" aria-expanded="' +
      (arrangeOpen ? 'true' : 'false') +
      '" data-move="' +
      (moveModeEnabled ? 'on' : 'off') +
      '">Arrange<span class="ws-map-arrange-state" data-map-arrange-state' +
      (moveModeEnabled ? '' : ' hidden') +
      '> · Move on</span></button>' +
      '<div class="ws-map-dock-panel ws-map-arrange-panel" id="wsMapArrangePanel" data-map-arrange-panel role="group" aria-label="Arrange buildings"' +
      (arrangeOpen ? '' : ' hidden') +
      '>' +
      '<button type="button" class="ws-map-ctl ws-map-ctl--wide" data-map-drag aria-pressed="' +
      (moveModeEnabled ? 'true' : 'false') +
      '"' +
      disabled +
      '>Move: ' +
      (moveModeEnabled ? 'on' : 'off') +
      '</button>' +
      '<button type="button" class="ws-map-ctl ws-map-ctl--wide" data-map-snap aria-pressed="' +
      (snapOn ? 'true' : 'false') +
      '"' +
      disabled +
      '>Snap to grid: ' +
      (snapOn ? 'on' : 'off') +
      '</button>' +
      // Reset layout moves every building; Reset view (the canvas menu, or 0)
      // only moves the camera. Different words, different places (FR-109).
      '<button type="button" class="ws-map-ctl ws-map-ctl--wide" data-map-reset-layout' +
      disabled +
      '>Reset layout…</button>' +
      '<button type="button" class="ws-map-ctl ws-map-ctl--wide" data-map-undo-reset hidden>Undo reset</button>' +
      '</div>' +
      '<button type="button" class="ws-map-ctl" data-map-help aria-controls="wsMapHelpPanel" aria-expanded="' +
      (helpOpen ? 'true' : 'false') +
      '" aria-label="How the map works">?</button>' +
      helpHTML(helpOpen) +
      '</div>' +
      '</div>' +
      (readOnly ? layoutNoticeHTML() : '') +
      '<p class="ws-map-live" data-map-live role="status" aria-live="polite"></p>'
    );
  }

  /**
   * The placement-mode banner.
   *
   * Build mode has to be unmistakable — it changes what the next click on empty
   * space means, and a mode the user cannot see is a mode they will trigger by
   * accident (FR-48, FR-49). The banner names the mode, shows the candidate
   * coordinate and whether snapping is applied (FR-50), and carries its own
   * cancel action so leaving does not depend on knowing about Escape.
   *
   * It is rendered on every mount and hidden, so entering the mode is a class
   * change rather than a re-render that would disturb the map underneath.
   */
  /**
   * Concise, discoverable help (FR-121).
   *
   * Every gesture the map supports is worth exactly one line. A user who never
   * opens this should still be able to work the map from the buttons; this is
   * for the ones that have no button — drag to pan, pinch to zoom, Alt to
   * bypass snapping.
   */
  function helpHTML(open) {
    var home = homeDockMode();
    return (
      '<div class="ws-map-help' +
      (home ? ' ws-map-dock-panel' : '') +
      '"' +
      (home ? ' id="wsMapHelpPanel"' : '') +
      ' data-map-help-panel' +
      (open ? '' : ' hidden') +
      ' role="region" aria-label="How the map works">' +
      '<h4>How the map works</h4>' +
      '<ul>' +
      '<li><b>Pan</b> — drag empty space, or scroll/swipe.</li>' +
      '<li><b>Zoom</b> — pinch, ' +
      (isApplePlatform() ? '⌘' : 'Ctrl') +
      '+scroll, the + / − buttons, or the + / − keys.</li>' +
      (home
        ? '<li><b>Fit all</b> — the Fit all button frames every building. It moves the camera only.</li>'
        : '') +
      '<li><b>Move</b> — ' +
      (home ? 'open Arrange and ' : '') +
      'turn Move on, then drag a building or district. Buildings can reposition, join another expanded district, or leave their group on open ground; membership changes ask for confirmation. A district moves with all its workspaces and never changes membership.</li>' +
      '<li><b>Keyboard move</b> — with Move on, select a building or district and use an arrow key to begin; press Enter to save or Escape to cancel.</li>' +
      (scopeGroupId
        ? "<li><b>Agents</b> — the group's Commander and specialists stand on the ground with its workspaces. Select one to open its Unit Sheet; with Move on, drag it like a building.</li>"
        : '') +
      '<li><b>Build</b> — right-click empty ground where it should go and choose Build.</li>' +
      '<li><b>Snap</b> — on by default. Hold ' +
      (isApplePlatform() ? 'Option' : 'Alt') +
      ' to place freely for one move.</li>' +
      '<li><b>Escape</b> — cancels whatever is in progress without saving.</li>' +
      '<li><b>Right-click</b> — anything on the map has a menu: a building, a district, the HQ site, or empty ground. Shift+F10 does the same from the keyboard.</li>' +
      '</ul>' +
      (home
        ? '<p class="ws-map-help-note">Fit all, Center and Reset view move the camera: Fit all is a button here, and all three are on the empty-ground menu (0 resets the view directly). Reset layout, under Arrange, moves the buildings — and can be undone.</p>'
        : '<p class="ws-map-help-note">Fit all, Center and Reset view live on the empty-ground menu (0 resets the view directly) and move the camera. Reset layout moves the buildings — and can be undone.</p>') +
      '</div>'
    );
  }

  function isApplePlatform() {
    if (typeof navigator === 'undefined') return true;
    return /Mac|iPhone|iPad/i.test(String(navigator.platform || navigator.userAgent || ''));
  }

  // The move banner. It kept the `build` names from when placement was a mode
  // and this told you to pick a spot; today it belongs entirely to moving, and
  // renaming the hooks would churn CSS and tests for no user-visible gain.
  function buildBannerHTML() {
    return (
      '<div class="ws-map-build" data-map-build-banner hidden>' +
      '<span class="ws-map-build-dot" aria-hidden="true">◎</span>' +
      '<span class="ws-map-build-text" data-map-build-text>' +
      MOVE_INSTRUCTION +
      '</span>' +
      '<span class="ws-map-build-coords" data-map-build-coords></span>' +
      '</div>'
    );
  }

  function emptyCanvasHTML() {
    return (
      '<div class="ws-map-canvas ws-map-canvas--empty">' +
      '<div class="ws-map-empty-cluster">' +
      '<button type="button" class="ws-map-pad ws-map-pad--hero" data-ws-map-create aria-label="Create a new workspace">' +
      '<span class="ws-map-pad-plate">＋</span><span class="ws-map-pad-label">New workspace</span></button>' +
      '<div class="ws-map-empty-note">No workspaces yet — <a href="/?panel=today&amp;folder=explore" data-ws-map-folder>let your assistant explore a folder</a>.</div>' +
      '</div></div>'
    );
  }

  // Readout for the multi-select set. Shown only while at least one tile is
  // checked, and refreshed in place by updateSelBar so toggling selection never
  // re-mounts the map. Group and Delete deliberately reuse the same host-owned
  // actions exposed by the checked tile's context menu.
  function selBarHTML() {
    var n = multiCount();
    var mutationsDisabled = isMapReadOnly() ? ' disabled' : '';
    return (
      '<div class="ws-map-selbar" data-ws-selbar' +
      (n ? '' : ' hidden') +
      '>' +
      '<span class="ws-map-selbar-count" data-ws-selbar-count>' +
      n +
      ' selected</span>' +
      '<div class="ws-map-selbar-actions">' +
      '<button type="button" class="ws-map-selbar-group" data-ws-selbar-group aria-haspopup="dialog" aria-controls="selectedGroupDialog"' +
      mutationsDisabled +
      '>Group selected</button>' +
      '<button type="button" class="ws-map-selbar-delete" data-ws-selbar-delete' +
      mutationsDisabled +
      '>Delete</button>' +
      '<button type="button" class="ws-map-selbar-clear" data-ws-selbar-clear>Clear</button>' +
      '</div>' +
      '</div>'
    );
  }

  // Where an agent's own record lives. The Agents page reads ?agent= on load and
  // opens that agent, so this is a URL a user could also have reached by hand
  // (agents-page-ux FR-38/FR-41).
  function agentRecordHref(name) {
    var trimmed = String(name == null ? '' : name).trim();
    if (!trimmed) return '';
    return '/agents?agent=' + encodeURIComponent(trimmed);
  }

  // `href` is opt-in: only the Overview panel's roster and Commander link, so
  // portraits drawn elsewhere on the map gain no tab stop. The shared-renderer
  // path and the local fallback below must agree, or the link would appear on
  // production pages and vanish on the ones still using the fallback.
  function avatarHTML(name, extraClass, href) {
    // Production pages load the small shared renderer before this Map script so
    // Workspace Details can use the exact same portrait without loading the
    // whole map implementation. Keep the local fallback for isolated consumers
    // and older cached templates during a rolling update.
    var shared = window.OriWorkspaceAgentPortrait;
    if (shared && typeof shared.markup === 'function') {
      return shared.markup(name, {
        isKeeper: extraClass === 'is-keeper',
        className: extraClass === 'is-keeper' ? '' : extraClass,
        href: href || ''
      });
    }

    var pal = paletteFor(name);
    var safeName = escapeHtml(name);
    var linked = /^\/[^/\\]/.test(String(href || ''));
    var tag = linked ? 'a' : 'span';
    return (
      '<' +
      tag +
      ' class="ws-map-av' +
      (extraClass ? ' ' + extraClass : '') +
      (linked ? ' is-link' : '') +
      '"' +
      (linked ? ' href="' + escapeHtml(href) + '"' : '') +
      ' style="--av:' +
      pal.key +
      '" title="' +
      safeName +
      '">' +
      '<svg class="ws-map-av-figure" viewBox="0 0 48 56" aria-hidden="true" focusable="false">' +
      '<circle class="ws-map-av-head" cx="24" cy="13" r="8"></circle>' +
      '<line class="ws-map-av-body" x1="24" y1="21" x2="24" y2="39"></line>' +
      '<line class="ws-map-av-arms" x1="11" y1="28" x2="37" y2="28"></line>' +
      '<path class="ws-map-av-legs" d="M24 39 L13 52 M24 39 L35 52"></path>' +
      '</svg>' +
      '<span class="ws-map-av-label" title="' +
      safeName +
      '">' +
      safeName +
      '</span>' +
      '</' +
      tag +
      '>'
    );
  }

  function mapMetadata(options) {
    return options && options.metadata && typeof options.metadata === 'object'
      ? options.metadata
      : {};
  }

  function metadataValue(options, key, id) {
    var metadata = mapMetadata(options);
    var table = metadata && metadata[key];
    return table && id ? table[id] : null;
  }

  function normalizeTags(tags) {
    return (Array.isArray(tags) ? tags : [])
      .map(function (tag) {
        return String(tag || '').trim();
      })
      .filter(Boolean);
  }

  function folderDisplayFor(ws, options) {
    if (!ws || !ws.id) return null;
    return (
      metadataValue(options, 'folderDisplayById', ws.id) ||
      ws.map_folder_display ||
      ws.folder_display ||
      null
    );
  }

  function tagsFor(ws, options) {
    if (!ws || !ws.id) return [];
    return normalizeTags(metadataValue(options, 'tagsById', ws.id) || ws.tags);
  }

  function groupPreviewFor(ws, options) {
    if (!ws || !ws.id || !isGroup(ws)) return null;
    var fromMetadata = metadataValue(options, 'groupPreviewById', ws.id);
    if (fromMetadata) return fromMetadata;

    var children = Array.isArray(ws.children) ? ws.children : [];
    var names = children
      .slice(0, 3)
      .map(function (child) {
        return String((child && (child.name || child.id)) || 'Untitled Workspace').trim();
      })
      .filter(Boolean);
    return {
      childCount: children.length,
      previewNames: names,
      overflowCount: Math.max(0, children.length - names.length)
    };
  }

  function folderOverviewHTML(ws, options) {
    var folder = folderDisplayFor(ws, options);
    if (!folder) return '';
    var badgeClass = folder.badgeClass || (folder.linked ? 'is-linked' : 'is-unlinked');
    var badge = folder.badgeLabel || (folder.linked ? 'Linked folder' : 'No folder linked');
    var detail = folder.detail || (folder.linked ? 'Linked folder' : 'No local folder attached.');
    var title = folder.detailTitle || detail;
    return (
      '<div class="ws-map-ov-label">Folder</div>' +
      '<div class="ws-map-folder ' +
      escapeHtml(badgeClass) +
      '">' +
      '<span class="ws-map-folder-badge">' +
      escapeHtml(badge) +
      '</span>' +
      '<span class="ws-map-folder-path" title="' +
      escapeHtml(title) +
      '">' +
      escapeHtml(detail) +
      '</span>' +
      '</div>'
    );
  }

  function tagsOverviewHTML(ws, options) {
    var tags = tagsFor(ws, options);
    var workspaceId = ws && ws.id ? String(ws.id) : '';
    var limit = 4;
    var visible = tags.slice(0, limit);
    var overflow = Math.max(0, tags.length - visible.length);
    var body = '';

    if (!tags.length) {
      body = '<span class="ws-map-ov-none">No tags yet</span>';
    } else {
      body =
        '<div class="ws-map-tags">' +
        visible
          .map(function (tag) {
            var safeTag = escapeHtml(tag);
            return (
              '<span class="ws-map-tag" title="' +
              safeTag +
              '">' +
              '<button type="button" class="ws-map-tag-label" data-ws-tag-filter="' +
              safeTag +
              '" title="Filter by ' +
              safeTag +
              '">' +
              safeTag +
              '</button>' +
              '<button type="button" class="ws-map-tag-remove" data-ws-tag-remove="' +
              escapeHtml(workspaceId) +
              '" data-ws-tag="' +
              safeTag +
              '" aria-label="Remove tag ' +
              safeTag +
              '" title="Remove tag">&times;</button>' +
              '</span>'
            );
          })
          .join('') +
        (overflow > 0
          ? '<span class="ws-map-tag ws-map-tag-more" title="' +
            escapeHtml(tags.slice(limit).join(', ')) +
            '">+' +
            overflow +
            ' more</span>'
          : '') +
        '</div>';
    }

    return '<div class="ws-map-ov-label">Tags</div>' + body;
  }

  function groupPreviewHTML(ws, options) {
    var preview = groupPreviewFor(ws, options);
    if (!preview) return '';
    var count = Number(preview.childCount || 0);
    var names = normalizeTags(preview.previewNames);
    var overflow = Number(preview.overflowCount || 0);
    var summary = count + ' workspace' + (count === 1 ? '' : 's');
    var body = names.length
      ? names.join(' · ') + (overflow > 0 ? ' +' + overflow + ' more' : '')
      : 'Drop workspaces here to organize related work.';
    return (
      '<div class="ws-map-ov-label">Group Preview</div>' +
      '<div class="ws-map-group-preview">' +
      '<span class="ws-map-group-count">' +
      escapeHtml(summary) +
      '</span>' +
      '<span class="ws-map-group-names" title="' +
      escapeHtml(body) +
      '">' +
      escapeHtml(body) +
      '</span>' +
      '</div>'
    );
  }

  function overviewBodyHTML(ws, options) {
    if (!ws) {
      return (
        '<div class="ws-map-overview-empty"><span class="ws-big">◈</span>' +
        'Select a workspace to see its agents, tickets, tools, and skills.</div>'
      );
    }
    var pal = paletteFor(ws.id);
    var mode = opsModeLabel(ws.ops_mode);
    var entry = String(ws.entry_agent_name || '').trim();
    var agents = (Array.isArray(ws.agents) ? ws.agents : []).filter(Boolean);
    var workLine = workCountLine(ws.ticket_counts) || '—';
    var backlogCount = Number(ws.backlog_count || 0);
    var mcp = Number(ws.mcp_count || 0);
    var skills = Number(ws.skill_count || 0);
    var description = String(ws.description || '').trim();
    var delLabel = isGroup(ws) ? 'Delete group' : 'Delete workspace';

    // The Overview panel's Commander and roster are the two places a portrait
    // stands for an agent you might want to go and look at, so these — and only
    // these — link to that agent's record (FR-38/FR-39).
    var keeper = entry
      ? '<div class="ws-map-ov-keeper">' +
        hostAgentPortraitHTML(entry, true, options, agentRecordHref(entry)) +
        '<div class="ws-map-ov-keeper-meta">' +
        '<div class="ws-map-ov-keeper-badge">★ Locked · can&#39;t remove</div></div></div>'
      : '<span class="ws-map-ov-none">No Commander</span>';

    var roster = agents.length
      ? agents
          .map(function (a) {
            var name = typeof a === 'string' ? a : String(a.name || a.agent_name || '');
            return hostAgentPortraitHTML(name, false, options, agentRecordHref(name));
          })
          .join('')
      : '<span class="ws-map-ov-none">No agents yet</span>';

    return (
      '<div class="ws-map-ov-hero">' +
      '<span class="ws-map-ov-ic" style="--av:' +
      pal.key +
      '">' +
      escapeHtml(initials(ws.name)) +
      '</span>' +
      '<div class="ws-map-ov-herometa"><div class="ws-map-ov-name">' +
      escapeHtml(ws.name || 'Workspace') +
      '</div>' +
      (mode ? '<div class="ws-map-ov-tag">' + escapeHtml(mode) + '</div>' : '') +
      '</div>' +
      '<button type="button" class="ws-map-ov-open" data-ws-open="' +
      escapeHtml(ws.id) +
      '" aria-label="Open ' +
      escapeHtml(ws.name || 'workspace') +
      '">Open ▸</button>' +
      '</div>' +
      (description
        ? '<p class="ws-map-ov-desc" title="' +
          escapeHtml(description) +
          '">' +
          escapeHtml(description) +
          '</p>'
        : '<p class="ws-map-ov-desc is-empty">No description yet.</p>') +
      folderOverviewHTML(ws, options) +
      tagsOverviewHTML(ws, options) +
      groupPreviewHTML(ws, options) +
      '<div class="ws-map-ov-label">Commander</div>' +
      '<div class="ws-map-ov-keeperwrap">' +
      keeper +
      '</div>' +
      '<div class="ws-map-ov-label">Agents · ' +
      agents.length +
      '</div>' +
      '<div class="ws-map-ov-roster">' +
      roster +
      '</div>' +
      '<div class="ws-map-ov-row"><span class="ws-map-ov-k">Tickets</span>' +
      '<span class="ws-map-ov-v">' +
      escapeHtml(workLine) +
      '</span></div>' +
      // Local count + open action only (FR58-59): no individual items render on
      // the global canvas and no global aggregate/edit surface exists here.
      '<div class="ws-map-ov-row"><span class="ws-map-ov-k">Backlog</span>' +
      '<button type="button" class="ws-map-ov-backlog-open" data-ws-open-backlog="' +
      escapeHtml(ws.id) +
      '" aria-label="Open Backlog for ' +
      escapeHtml(ws.name || 'workspace') +
      '"><span class="ws-map-ov-v">' +
      backlogCount +
      '</span> Open Backlog ▸</button></div>' +
      '<div class="ws-map-ov-row"><span class="ws-map-ov-k">Tools · MCP</span>' +
      '<span class="ws-map-ov-v">' +
      mcp +
      '</span></div>' +
      '<div class="ws-map-ov-row"><span class="ws-map-ov-k">Skills</span>' +
      '<span class="ws-map-ov-v">' +
      skills +
      '</span></div>' +
      setupOverviewHTML(ws) +
      '<div class="ws-map-ov-actions">' +
      '<button type="button" class="ws-map-ov-delete" data-ws-delete="' +
      escapeHtml(ws.id) +
      '" aria-label="' +
      escapeHtml(delLabel + ' ' + (ws.name || '')) +
      '">✕ ' +
      escapeHtml(delLabel) +
      '</button>' +
      '</div>'
    );
  }

  function hqOverviewHTML(view) {
    if (view.hireFirst) {
      // No assistant yet: the one way forward is meeting them.
      return (
        '<div class="ws-map-ov-hero ws-map-hq-site-hero">' +
        '<span class="ws-map-ov-ic ws-map-hq-site-icon">HQ</span>' +
        '<div class="ws-map-ov-herometa"><div class="ws-map-ov-name">Personal HQ</div>' +
        '<div class="ws-map-ov-tag">' +
        escapeHtml(view.statusLabel) +
        '</div></div>' +
        '</div>' +
        '<h4 class="ws-map-hq-site-title">' +
        escapeHtml(view.title) +
        '</h4>' +
        '<p class="ws-map-ov-desc ws-map-hq-site-desc">' +
        escapeHtml(view.detail) +
        '</p>' +
        '<div class="ws-map-hq-actions">' +
        '<button type="button" class="ws-map-hq-action ws-map-hq-action-primary" data-hq-action="meet">Meet your assistant ▸</button>' +
        '</div>'
      );
    }
    var primaryLabel = view.resumable
      ? 'Resume setup'
      : view.repair
        ? 'Build replacement HQ'
        : 'Build My HQ';
    return (
      '<div class="ws-map-ov-hero ws-map-hq-site-hero">' +
      '<span class="ws-map-ov-ic ws-map-hq-site-icon">HQ</span>' +
      '<div class="ws-map-ov-herometa"><div class="ws-map-ov-name">Personal HQ</div>' +
      '<div class="ws-map-ov-tag">' +
      escapeHtml(view.statusLabel) +
      '</div></div>' +
      '</div>' +
      '<h4 class="ws-map-hq-site-title">' +
      escapeHtml(view.title) +
      '</h4>' +
      '<p class="ws-map-ov-desc ws-map-hq-site-desc">' +
      escapeHtml(view.detail) +
      '</p>' +
      '<div class="ws-map-hq-benefits" aria-label="Personal HQ benefits">' +
      '<div class="ws-map-hq-benefit"><span>01</span><div><b>Daily orientation</b><small>Start with a focused brief.</small></div></div>' +
      '<div class="ws-map-hq-benefit"><span>02</span><div><b>Follow-through</b><small>Keep decisions and next steps together.</small></div></div>' +
      '<div class="ws-map-hq-benefit"><span>03</span><div><b>Clear routing</b><small>Give Ori a dependable home base.</small></div></div>' +
      '</div>' +
      '<div class="ws-map-hq-actions">' +
      '<button type="button" class="ws-map-hq-action ws-map-hq-action-primary" data-hq-action="build">' +
      escapeHtml(primaryLabel) +
      ' ▸</button>' +
      (view.showImport === false
        ? ''
        : '<button type="button" class="ws-map-hq-action ws-map-hq-action-secondary" data-hq-action="import">Import HQ</button>') +
      (view.resumable
        ? ''
        : view.repair
          ? '<button type="button" class="ws-map-hq-action ws-map-hq-action-quiet" data-hq-action="clear">Clear broken HQ link</button>'
          : view.showSkip
            ? '<button type="button" class="ws-map-hq-action ws-map-hq-action-quiet" data-hq-action="skip">' +
              (view.guided ? 'Do this later' : 'Not now') +
              '</button>'
            : '') +
      '</div>'
    );
  }

  function shellHTML(stats, workspaces, selectedId, viewport, options) {
    var site = hqSiteView(hqStatus);
    var authoritativeEmpty =
      options &&
      options.emptyPresentation === 'canvas' &&
      Array.isArray(workspaces) &&
      workspaces.length === 0;
    var canvas =
      (Array.isArray(workspaces) && workspaces.length > 0) || site.show || authoritativeEmpty
        ? canvasHTML(workspaces, selectedId, Object.assign({}, options, { viewport: viewport }))
            .html
        : emptyCanvasHTML();
    // Cockpit mode: the workspace-area header and on-demand context modal
    // already own the title, the stat readout, New Workspace, and the selected
    // workspace's overview (PRD FR15, FR17, FR29, FR62-FR69). Rendering the
    // map's own topbar/overview here would duplicate all four.
    if (hideChromeMode) {
      return (
        '<div class="ws-map-layout is-cockpit">' +
        '<section class="ws-map-theatre">' +
        '<div class="ws-map-compass">N<b>▲</b></div>' +
        canvas +
        '</section>' +
        '</div>' +
        selBarHTML() +
        menuHostHTML() +
        confirmHostHTML() +
        harvestHostHTML()
      );
    }
    return (
      '<header class="ws-map-topbar">' +
      '<div class="ws-map-crest">' +
      '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3">' +
      '<path d="M2 20h20"/><path d="M5 20V9l5-3 5 3v11"/><path d="M15 20v-7l4-2 0 9"/><path d="M8 12h2M8 15h2"/></svg>' +
      '</div>' +
      '<div class="ws-map-title">' +
      '<div class="ws-kicker"><span class="ws-dot"></span><span class="ws-tick">Workspace Map</span></div>' +
      '<h2>Workspaces</h2>' +
      '<div class="ws-sub">Select a workspace to preview it, then open</div>' +
      '</div>' +
      '<div class="ws-map-readout">' +
      statBox(stats.workspaces, 'Workspaces') +
      statBox(stats.agents, 'Agents') +
      statBox(workCountLine(stats.work) || '—', 'Tickets') +
      statBox(stats.groups, 'Groups') +
      '</div>' +
      '<button type="button" class="ws-map-create" data-ws-map-create>⊕ New Workspace</button>' +
      '</header>' +
      '<div class="ws-map-layout">' +
      '<section class="ws-map-theatre">' +
      '<div class="ws-map-theatre-tag"><span class="ws-map-ix">MAP</span><h3>All Workspaces</h3></div>' +
      '<div class="ws-map-compass">N<b>▲</b></div>' +
      canvas +
      '</section>' +
      '<aside class="ws-map-overview" role="region" aria-label="Workspace overview">' +
      '<div class="ws-map-overview-head"><div><span class="ws-map-ix">WS</span> <h3>Overview</h3></div></div>' +
      '<div class="ws-map-overview-body">' +
      (selectedId === HQ_SITE_ID
        ? hqOverviewHTML(site)
        : overviewBodyHTML(findWs(workspaces, selectedId), options)) +
      '</div>' +
      '</aside>' +
      '</div>' +
      // The selbar is position:fixed, so it must live OUTSIDE .ws-map-theatre —
      // that panel's clip-path + overflow:hidden would otherwise clip the bar
      // (fixed descendants are still clipped by an ancestor's clip-path), making
      // it invisible at the viewport bottom. Kept inside the container so
      // bindSelBar/updateSelBar still resolve it.
      selBarHTML() +
      // The context menu's host, for the same reason: the menu is positioned in
      // viewport coordinates, so it must sit outside both the theatre's
      // clip-path and the world layer's pan/zoom transform.
      menuHostHTML() +
      confirmHostHTML() +
      harvestHostHTML()
    );
  }

  // Below this width the layout stacks: theatre full-width, overview in flow
  // beneath it (no overview column beside the map).
  function isNarrowViewport() {
    return (
      typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 900px)').matches
    );
  }

  // ---------- viewport measurement ----------
  //
  // The container's size is used for exactly one thing: how much navigable
  // margin to leave around the content (FR-11). It never decides where a
  // building goes, which is why a resize cannot move one (FR-13). The old
  // responsive column count that used to reflow the whole map on every
  // breakpoint is gone.
  function measureViewport(container) {
    var width = (container && container.clientWidth) || 0;
    var height = (container && container.clientHeight) || 0;
    if (width <= 0 || height <= 0) return DEFAULT_VIEWPORT;
    // Beside the theatre sits the 338px overview column + 18px grid gap, except
    // in the stacked narrow layout and in cockpit mode, where the theatre spans
    // the full width.
    var theatre = hideChromeMode || isNarrowViewport() ? width : width - 338 - 18;
    return { width: Math.max(CELL_W, theatre), height: Math.max(CELL_H, height) };
  }

  var lastMount = null; // { container, state }
  // Entrance intent is page-local, never saved with a workspace or camera.
  var arrivingBuilds = new Map();
  var activeBuilds = new Map();
  var queuedBuildings = new Set();
  var queuedManagers = new Set();
  var settledBuilds = new Set();

  // Keeping the view centred when the container resizes.
  //
  // World coordinates really are viewport-independent — a resize never moves a
  // building (FR-13, FR-46). The *transform* is not: applyCamera anchors
  // camera.centerX at the canvas's live horizontal centre, so a canvas that
  // changes size without a re-mount keeps the translate it was given at its old
  // width. The content stays pinned to where the old centre was and the space
  // just gained sits empty beside it.
  //
  // Re-applying the camera fixes that framing while preserving the user's pan
  // and zoom. Deliberately NOT fitAll: refitting on every resize would discard
  // the view the user chose, and the camera is supposed to survive (FR-106).
  var resizeObserver = null;

  function stopResizeWatch() {
    if (resizeObserver && typeof resizeObserver.disconnect === 'function') {
      resizeObserver.disconnect();
    }
    resizeObserver = null;
  }

  function watchResize(container) {
    stopResizeWatch();
    if (typeof ResizeObserver !== 'function' || !container) return;
    // ResizeObserver already coalesces to one callback per animation frame, so
    // an animating rail costs one applyCamera per painted frame — a single
    // style write, no re-render.
    resizeObserver = new ResizeObserver(function () {
      if (!lastMount || lastMount.container !== container) return;
      // A resize is also how the canvas first acquires a real size. ensureCamera
      // defers its one framing until it can measure honestly, so this is the
      // callback that lets it happen; it is a no-op once the camera is set, and
      // deliberately never refits a camera the user has since moved (FR-106).
      ensureCamera(container);
      applyCamera(container);
      // The dock may have wrapped onto another row; its disclosures re-size.
      syncDockMetrics(container);
    });
    resizeObserver.observe(container);
  }

  // Reuse the page's existing create flow for every create affordance, rather
  // than opening a second Create Workspace path (PRD FR105). The cockpit's
  // button is checked first because the launcher's is absent on Home.
  function triggerCreateWorkspace() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    var create =
      document.getElementById('cockpitNewWorkspaceBtn') ||
      document.getElementById('launcherCreateWorkspaceBtn');
    if (create && typeof create.click === 'function') create.click();
  }

  function bindCreate(container) {
    var folderLinks = container.querySelectorAll('[data-ws-map-folder]');
    Array.prototype.forEach.call(folderLinks, function (link) {
      link.addEventListener('click', function (event) {
        // When Home's controller is ready, open it in place. Otherwise let
        // the same deep link load and wait for the relationship/controller;
        // a transient initialization race is not a reason to send a hire to
        // the Agents page.
        if (window.OriHomeFolder?.open()) event.preventDefault();
      });
    });
    var els = container.querySelectorAll('[data-ws-map-create]');
    Array.prototype.forEach.call(els, function (el) {
      el.addEventListener('click', function () {
        triggerCreateWorkspace();
      });
    });
  }

  // ---- blueprint setup status -------------------------------------------
  //
  // The Map shows a workspace's setup state so an unfinished blueprint is
  // visible from the base map, not only from inside the workspace. It is read
  // lazily for the *selected* workspace only: evaluating every workspace's
  // adapters on every list would make opening the Map cost one domain check per
  // tile. Every entry point here navigates into the workspace's own dialog, so
  // there is exactly one persisted setup state and one place it is changed.
  var setupStatusCache = {};

  function setupPresentation(status) {
    if (!status || !status.applicable) return null;
    if (status.state === 'ready') {
      return { state: 'Ready', tone: 'ready', action: 'View setup' };
    }
    if (status.state === 'needs_attention') {
      return { state: 'Needs attention', tone: 'attention', action: 'Repair setup' };
    }
    return { state: 'Setup required', tone: 'required', action: 'Continue setup' };
  }

  function setupOverviewHTML(ws) {
    var view = setupPresentation(ws && setupStatusCache[ws.id]);
    if (!view) return '';
    return (
      '<div class="ws-map-ov-row ws-map-ov-setup">' +
      '<span class="ws-map-ov-k">Setup</span>' +
      '<button type="button" class="ws-map-ov-setup-open is-' +
      escapeHtml(view.tone) +
      '" data-ws-open-setup="' +
      escapeHtml(ws.id) +
      '" aria-label="' +
      escapeHtml(view.state + ' \u2014 ' + view.action + ' for ' + (ws.name || 'workspace')) +
      '"><span class="ws-map-ov-v">' +
      escapeHtml(view.state) +
      '</span><span class="ws-map-ov-setup-action">' +
      escapeHtml(view.action) +
      ' \u25b8</span></button></div>'
    );
  }

  // ensureSetupStatus fetches once per workspace and patches the row in when the
  // answer arrives, so a workspace without a wizard never renders a placeholder
  // that then disappears.
  function ensureSetupStatus(container, ws) {
    if (!ws || !ws.id || Object.prototype.hasOwnProperty.call(setupStatusCache, ws.id)) return;
    setupStatusCache[ws.id] = null;
    var id = ws.id;
    fetch('/api/workspaces/' + encodeURIComponent(id) + '/setup-wizard')
      .then(function (response) {
        return response.ok ? response.json() : null;
      })
      .then(function (payload) {
        var status = payload && payload.setup;
        setupStatusCache[id] = status || null;
        if (!status || !status.applicable || selectedId !== id) return;
        var actions = container.querySelector('.ws-map-ov-actions');
        var body = container.querySelector('.ws-map-overview-body');
        if (!actions || !body || body.querySelector('[data-ws-open-setup]')) return;
        var holder = document.createElement('div');
        holder.innerHTML = setupOverviewHTML(ws);
        var row = holder.firstChild;
        if (!row) return;
        actions.parentNode.insertBefore(row, actions);
        bindOverviewActions(container, {});
      })
      .catch(function () {
        /* A status that cannot be read leaves the Map as it was: the workspace
           page is still the authoritative place to see and fix setup. */
      });
  }

  function openWorkspace(id, opts) {
    if (!id) return;
    var workspaces = (lastMount && lastMount.state && lastMount.state.workspaces) || [];
    var workspace = findWs(workspaces, id);
    var slug = workspace && String(workspace.folder_slug || '').trim();
    if (!slug) {
      console.error('workspace-map: cannot open workspace without folder_slug', id);
      return;
    }
    // Owning-workspace deep link (FR59): ?panel=backlog opens straight into
    // the Details Backlog drawer. The global Map never mutates/promotes/
    // deletes backlog items itself — it only ever navigates there.
    var panel = opts && opts.panel;
    var query = panel ? '?panel=' + encodeURIComponent(panel) : '';
    if (opts?.overview) query = '?mode=details';
    if (opts?.baseMap) query = '?mode=map';
    // ?setup=1 opens the workspace's own Setup Wizard on arrival — the same
    // persisted state its banner and dialog show, never a second copy.
    if (opts && opts.setup) query = '?setup=1';
    // ?task=<id>&result=1 opens that task's result modal on arrival, which is
    // what banks its pending Harvest (city-economy FR11, FR37). The Map never
    // banks anything itself — collecting is a consequence of reading the result,
    // so the Map only ever navigates to where the result is read.
    if (opts && opts.taskResultId) {
      query = '?task=' + encodeURIComponent(opts.taskResultId) + '&result=1';
    }
    // ?task=<id>&schedule=1 opens that task's editor scrolled to its schedule
    // section — the upgrade entry point for this slice (FR42). There is no
    // second editor: a cadence is priced and changed in exactly one place.
    if (opts && opts.taskScheduleId) {
      query = '?task=' + encodeURIComponent(opts.taskScheduleId) + '&schedule=1';
    }
    // ?blocked_task=<id> opens the page where a task that is waiting on the
    // user asks its question (task-run-show FR27).
    if (opts && opts.blockedTaskId) {
      query = '?blocked_task=' + encodeURIComponent(opts.blockedTaskId);
    }
    // ?panel=tasks&task=<id> opens the task drawer on that task — where a task
    // created from the map but not yet started can be looked at (FR52).
    if (opts && opts.taskId) {
      query = '?panel=tasks&task=' + encodeURIComponent(opts.taskId);
    }
    // ?station=<key> opens the page with that station's panel already open
    // (the Daily Brief station in My HQ). The address is the one
    // daily-brief-station.js builds for every other surface.
    if (opts && opts.station) {
      query = '?station=' + encodeURIComponent(opts.station);
    }
    window.location.href = '/workspaces/' + encodeURIComponent(slug) + query;
  }

  // Delete and group are owned by the host, not the map: the cockpit passes them
  // in as options wired to workspace-bulk-actions.js, which Tree also uses.
  //
  // These used to call `window.WorkspaceHub` directly. That global ships only
  // with the retired `/workspaces` launcher, which redirects to Home, so it was
  // never defined where the map actually renders and every click was a silent
  // no-op. `requireAction` keeps the fallback for the legacy page but refuses to
  // fail quietly again: an unwired action is a wiring bug and says so.
  var LEGACY_HUB_ACTIONS = {
    onDeleteWorkspace: 'deleteWorkspace',
    onDeleteWorkspaces: 'deleteWorkspaces',
    onGroupWorkspaces: 'groupWorkspaces'
  };

  function requireAction(options, name) {
    if (options && typeof options[name] === 'function') return options[name];
    var hub = window.WorkspaceHub;
    var legacy = LEGACY_HUB_ACTIONS[name];
    if (hub && legacy && typeof hub[legacy] === 'function') return hub[legacy].bind(hub);
    console.error('workspace-map: no handler for ' + name + '. The host must pass it to mount().');
    return null;
  }

  function deleteWorkspace(id, options) {
    if (!id) return;
    var action = requireAction(options, 'onDeleteWorkspace');
    if (action) action(id);
  }

  function bindOverviewActions(container, options) {
    var hqActions = container.querySelectorAll('[data-hq-action]');
    Array.prototype.forEach.call(hqActions, function (el) {
      el.addEventListener('click', function () {
        window.dispatchEvent(
          new CustomEvent('ori:personal-hq-action', {
            detail: { action: el.getAttribute('data-hq-action') }
          })
        );
      });
    });
    var opens = container.querySelectorAll('[data-ws-open]');
    Array.prototype.forEach.call(opens, function (el) {
      el.addEventListener('click', function () {
        openWorkspace(el.getAttribute('data-ws-open'));
      });
    });
    var openBacklogs = container.querySelectorAll('[data-ws-open-backlog]');
    Array.prototype.forEach.call(openBacklogs, function (el) {
      el.addEventListener('click', function () {
        openWorkspace(el.getAttribute('data-ws-open-backlog'), { panel: 'backlog' });
      });
    });
    var openSetups = container.querySelectorAll('[data-ws-open-setup]');
    Array.prototype.forEach.call(openSetups, function (el) {
      if (el.dataset && el.dataset.wsSetupBound === '1') return;
      if (el.dataset) el.dataset.wsSetupBound = '1';
      el.addEventListener('click', function () {
        openWorkspace(el.getAttribute('data-ws-open-setup'), { setup: true });
      });
    });
    var deletes = container.querySelectorAll('[data-ws-delete]');
    Array.prototype.forEach.call(deletes, function (el) {
      el.addEventListener('click', function () {
        deleteWorkspace(el.getAttribute('data-ws-delete'), options);
      });
    });
    var tagFilters = container.querySelectorAll('[data-ws-tag-filter]');
    Array.prototype.forEach.call(tagFilters, function (el) {
      el.addEventListener('click', function (event) {
        event.preventDefault();
        var callback = options && options.onTagFilter;
        if (typeof callback === 'function') {
          callback(el.getAttribute('data-ws-tag-filter'));
        }
      });
    });
    var tagRemoves = container.querySelectorAll('[data-ws-tag-remove]');
    Array.prototype.forEach.call(tagRemoves, function (el) {
      el.addEventListener('click', function (event) {
        event.preventDefault();
        var callback = options && options.onTagRemove;
        if (typeof callback === 'function') {
          callback(el.getAttribute('data-ws-tag-remove'), el.getAttribute('data-ws-tag'));
        }
      });
    });
  }

  // Update selection in place (no full re-mount) to avoid flicker.
  function applySelection(container, workspaces, id, options) {
    selectedId = id;
    var tiles = container.querySelectorAll('.ws-map-tile');
    Array.prototype.forEach.call(tiles, function (el) {
      var sel = el.getAttribute('data-ws-id') === id;
      el.classList.toggle('is-selected', sel);
      el.setAttribute('aria-pressed', sel ? 'true' : 'false');
    });
    var districts = container.querySelectorAll('.ws-map-district-tag[data-ws-id]');
    Array.prototype.forEach.call(districts, function (el) {
      var sel = el.getAttribute('data-ws-id') === id;
      el.classList.toggle('is-selected', sel);
      // The selected state has to update in place, not only on the next full
      // render: a screen reader reading the control it just activated must hear
      // the new state, and the class alone is invisible to it (#346 FR-143).
      el.setAttribute('aria-pressed', sel ? 'true' : 'false');
    });
    var selected = findWs(workspaces, id);
    // The map's own overview panel is absent in cockpit mode — Home renders
    // selection through its stable context modal, via onSelect.
    var body = container.querySelector('.ws-map-overview-body');
    if (body) {
      body.innerHTML = overviewBodyHTML(selected, options);
      bindOverviewActions(container, options);
      ensureSetupStatus(container, selected);
    }
    // Center Selected is only meaningful once something is selected, so the
    // control's enabled state has to follow the selection rather than waiting
    // for the next camera change (FR-41).
    updateCameraControls(container);
    // Resize handles appear only on the selected expanded district, so a
    // selection change is what shows or hides them (#346 FR-52, FR-53).
    if (resizeState && resizeState.groupId !== id) cancelResize();
    positionResizeOverlay(container);
    if (options && typeof options.onSelect === 'function') {
      options.onSelect(id, selected || null);
    }
  }

  function applyHQSelection(container, view, options) {
    selectedId = HQ_SITE_ID;
    var tiles = container.querySelectorAll('.ws-map-tile');
    Array.prototype.forEach.call(tiles, function (el) {
      var selected = el.hasAttribute('data-hq-site');
      el.classList.toggle('is-selected', selected);
      el.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
    var body = container.querySelector('.ws-map-overview-body');
    if (body) {
      body.innerHTML = hqOverviewHTML(view);
      bindOverviewActions(container, options);
    }
    if (options && typeof options.onSelectHQSite === 'function') {
      options.onSelectHQSite(view);
    }
  }

  // Refresh the multi-select action bar and per-tile checked state in place
  // (no re-mount) to keep toggling flicker-free.
  function updateSelBar(container) {
    var n = multiCount();
    var bar = container.querySelector('[data-ws-selbar]');
    if (bar) {
      bar.hidden = n === 0;
      var count = bar.querySelector('[data-ws-selbar-count]');
      if (count) count.textContent = n + ' selected';
    }
    var tiles = container.querySelectorAll('.ws-map-tile[data-ws-id]');
    Array.prototype.forEach.call(tiles, function (el) {
      var on = !!multiSelected[el.getAttribute('data-ws-id')];
      el.classList.toggle('is-multi', on);
      var check = el.querySelector('[data-ws-check]');
      if (check) check.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  function toggleMulti(container, id) {
    if (!id) return;
    if (multiSelected[id]) delete multiSelected[id];
    else multiSelected[id] = true;
    updateSelBar(container);
  }

  function clearMulti(container) {
    multiSelected = Object.create(null);
    updateSelBar(container);
  }

  // Batch delete + group. On success the host reloads and re-mounts the map,
  // where mount() prunes ids that no longer exist.
  function deleteMulti(options) {
    var ids = multiIds();
    if (!ids.length) return;
    var action = requireAction(options, 'onDeleteWorkspaces');
    if (action) action(ids);
  }

  function groupMulti(options) {
    var ids = multiIds();
    if (!ids.length) return;
    var action = requireAction(options, 'onGroupWorkspaces');
    if (action) action(ids);
  }

  function bindSelBar(container, options) {
    var group = container.querySelector('[data-ws-selbar-group]');
    if (group)
      group.addEventListener('click', function () {
        groupMulti(options);
      });
    var del = container.querySelector('[data-ws-selbar-delete]');
    if (del)
      del.addEventListener('click', function () {
        deleteMulti(options);
      });
    var clr = container.querySelector('[data-ws-selbar-clear]');
    if (clr)
      clr.addEventListener('click', function () {
        clearMulti(container);
      });
  }

  // ---------- context menu ----------
  //
  // Right-click puts a target's own actions under the cursor (#317). Three
  // rules shape everything below:
  //
  //   1. The menu is mounted in a host that lives OUTSIDE the transformed world
  //      layer — and outside the theatre's clip-path, like the selection bar —
  //      so it is positioned in viewport coordinates. A menu inside the world
  //      would scale with the zoom level and slide away during a pan.
  //   2. One delegated `contextmenu` listener on the canvas resolves its target
  //      with closest(). Tiles are re-rendered on every data refresh, so
  //      per-tile binding would be lost or doubled across re-mounts.
  //   3. Every item routes to an action that already exists — the rail's
  //      handlers, the bulk callbacks the host passes in, or the camera
  //      controls. The menu adds no capability of its own.

  var MENU_EDGE_PAD = 8;
  // Used only when the environment cannot measure the menu (before layout, or
  // in a stub DOM). Flipping on an estimate beats not flipping at all.
  var MENU_FALLBACK_SIZE = { width: 232, height: 260 };

  // The one open menu: its host, the element focus returns to, the action
  // context, and the listeners that close it.
  var menuState = null;

  function menuDivider() {
    return { divider: true };
  }

  // The same read-only condition the placement controls already use: a layout
  // that cannot be loaded cannot be saved, so anything that mutates workspaces
  // or layout is offered but disabled (FR-15, mirroring "Reset layout…").
  function isMapReadOnly() {
    return layoutState.status !== 'ready';
  }

  function contextMenuHTML(items, options) {
    var opts = options || {};
    var body = (Array.isArray(items) ? items : [])
      .map(function (item) {
        if (!item) return '';
        if (item.divider) return '<div class="ori-context-divider" role="separator"></div>';
        return (
          '<button type="button" class="ori-context-item ws-map-menu-item' +
          (item.variant === 'danger' ? ' ori-context-danger' : '') +
          '" role="menuitem" tabindex="-1" data-menu-action="' +
          escapeHtml(item.action) +
          '"' +
          // Disabled items keep their place and their announcement; only the
          // activation and the arrow stop are withheld (FR-21).
          (item.disabled ? ' aria-disabled="true"' : '') +
          (item.title ? ' title="' + escapeHtml(item.title) + '"' : '') +
          '>' +
          escapeHtml(item.label) +
          (item.hint ? '<span class="ws-map-menu-hint">' + escapeHtml(item.hint) + '</span>' : '') +
          '</button>'
        );
      })
      .join('');
    return (
      '<div class="ori-context-menu ws-map-menu" data-ws-map-menu role="menu" aria-label="' +
      escapeHtml(opts.label || 'Map actions') +
      '">' +
      body +
      '</div>'
    );
  }

  function menuHostHTML() {
    return '<div class="ws-map-menu-host" data-ws-map-menu-host></div>';
  }

  // The drop confirmation's host. Separate from the menu's because the two can
  // never be open at once but do not share a lifetime: closing the menu must
  // not take a pending confirmation with it.
  function confirmHostHTML() {
    return '<div class="ws-map-menu-host" data-ws-map-confirm-host></div>';
  }

  // The harvest popover's host. Its own, for the same reason the confirmation
  // has one: it is anchored to a different thing and closes on its own schedule.
  function harvestHostHTML() {
    return '<div class="ws-map-menu-host" data-ws-map-harvest-host></div>';
  }

  /**
   * One Farm's row in the harvest popover (city-economy FR37).
   *
   * The last run's summary is what makes the pile triageable: it is the
   * difference between "three things ran" and "three things ran and here is what
   * they found". A Farm that has never produced a summary says so plainly rather
   * than rendering an empty line.
   */
  function harvestRowHTML(farm) {
    var taskID = String((farm && farm.task_id) || '');
    var name = String((farm && farm.name) || 'Farm');
    var pending = Number((farm && farm.pending_harvest) || 0);
    var summary = String((farm && farm.last_summary) || '').trim();
    var tier = String((farm && farm.tier_name) || '').trim();
    return (
      '<li class="ws-map-harvest__row">' +
      '<div class="ws-map-harvest__head">' +
      '<span class="ws-map-harvest__name">' +
      escapeHtml(name) +
      '</span>' +
      '<span class="ws-map-harvest__count" aria-label="' +
      pending +
      (pending === 1 ? ' run waiting' : ' runs waiting') +
      '">+' +
      pending +
      '</span>' +
      '</div>' +
      (tier ? '<p class="ws-map-harvest__tier">' + escapeHtml(tier) + '</p>' : '') +
      '<p class="ws-map-harvest__summary">' +
      escapeHtml(summary || 'No summary from the last run.') +
      '</p>' +
      '<div class="ws-map-harvest__actions">' +
      '<button type="button" class="ws-map-harvest__btn" data-harvest-open data-task-id="' +
      escapeHtml(taskID) +
      '">Open result</button>' +
      // The upgrade entry point for this slice (FR42). There is no second
      // editor: this opens the task's own schedule section, which is where a
      // cadence is priced and changed everywhere else too.
      '<button type="button" class="ws-map-harvest__btn" data-harvest-upgrade data-task-id="' +
      escapeHtml(taskID) +
      '">Upgrade</button>' +
      '</div>' +
      '</li>'
    );
  }

  function relativeTimeLabel(value) {
    var formatter = window.RelativeTime;
    if (formatter && typeof formatter.formatRelativeTime === 'function') {
      return formatter.formatRelativeTime(value);
    }
    return '';
  }

  /**
   * One finished run waiting in the pile (task-run-show FR43). A run that did not
   * work out says "Needs a look" in words, not only in clay (FR60).
   */
  function parcelRowHTML(parcel) {
    var failed = parcel.outcome === 'failed' || parcel.outcome === 'timeout';
    var when = relativeTimeLabel(parcel.produced_at);
    var agent = String(parcel.agent_name || '').trim();
    var details = [];
    if (agent) details.push(agent);
    if (failed) details.push('Needs a look');
    return (
      '<li class="ws-map-harvest__row ws-map-parcel' +
      (failed ? ' is-attention' : '') +
      '">' +
      '<div class="ws-map-harvest__head">' +
      '<span class="ws-map-harvest__name">' +
      escapeHtml(parcel.title || 'Result') +
      '</span>' +
      (when ? '<span class="ws-map-parcel__when">' + escapeHtml(when) + '</span>' : '') +
      '</div>' +
      (details.length
        ? '<p class="ws-map-harvest__tier ws-map-parcel__details">' +
          escapeHtml(details.join(' · ')) +
          '</p>'
        : '') +
      '<div class="ws-map-harvest__actions">' +
      '<button type="button" class="ws-map-harvest__btn" data-parcel-open data-parcel-id="' +
      escapeHtml(parcel.id) +
      '">Open</button>' +
      '</div>' +
      '</li>'
    );
  }

  // One popover for the one pile. It keeps its old title while only Farm runs
  // are waiting, and becomes Deliveries once a finished run is too (FR43).
  function harvestPopoverHTML(workspaceName, farms, parcels) {
    var deliveries = parcels && parcels.length > 0;
    var title = deliveries ? 'Deliveries' : 'Ready to harvest';
    return (
      '<div class="ori-context-menu ws-map-harvest" data-ws-map-harvest role="dialog" ' +
      'aria-label="' +
      title +
      ' in ' +
      escapeHtml(workspaceName || 'this workspace') +
      '">' +
      '<p class="ws-map-harvest__title">' +
      title +
      '</p>' +
      '<ul class="ws-map-harvest__list">' +
      farms.map(harvestRowHTML).join('') +
      (deliveries ? parcels.map(parcelRowHTML).join('') : '') +
      '</ul>' +
      (farms.length
        ? '<p class="ws-map-harvest__hint">Opening a result banks that Farm’s runs.</p>'
        : '') +
      '</div>'
    );
  }

  // The open popover, or null. Mirrors menuState deliberately: one open at a
  // time, one teardown list, and one place every dismissal route lands.
  var harvestState = null;

  function closeHarvestPopover(options) {
    var state = harvestState;
    if (!state) return;
    harvestState = null;
    state.teardown.forEach(function (off) {
      off();
    });
    if (state.host) state.host.innerHTML = '';
    var restore = !(options && options.restoreFocus === false);
    if (restore && state.origin && typeof state.origin.focus === 'function') state.origin.focus();
  }

  function listenWhileHarvestOpen(target, type, handler, capture) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler, capture);
    if (harvestState) {
      harvestState.teardown.push(function () {
        if (typeof target.removeEventListener === 'function') {
          target.removeEventListener(type, handler, capture);
        }
      });
    }
  }

  /**
   * Open the harvest popover for one workspace (FR37).
   *
   * Returns false when there is nothing to show, so the caller can leave the
   * gesture alone rather than flashing an empty panel.
   */
  function openHarvestPopover(container, workspaceId, spec) {
    closeHarvestPopover({ restoreFocus: false });
    if (!container || typeof container.querySelector !== 'function') return false;
    var host = container.querySelector('[data-ws-map-harvest-host]');
    if (!host) return false;
    // A collapsed district's pile holds everything its hidden buildings are
    // waiting on (task-run-show FR20), so its popover lists all of it.
    var farms = [];
    pileMembers(workspaceId).forEach(function (memberId) {
      economyTileView(memberId).farms.forEach(function (farm) {
        if (Number((farm && farm.pending_harvest) || 0) > 0) farms.push(farm);
      });
    });
    var parcels = pileParcels(workspaceId);
    if (!farms.length && !parcels.length) return false;

    var workspaces = (lastMount && lastMount.state && lastMount.state.workspaces) || [];
    var ws = findWs(workspaces, workspaceId);
    host.innerHTML = harvestPopoverHTML((ws && ws.name) || '', farms, parcels);
    var popover = host.querySelector('[data-ws-map-harvest]');
    if (!popover) {
      host.innerHTML = '';
      return false;
    }

    harvestState = {
      container: container,
      host: host,
      popover: popover,
      workspaceId: workspaceId,
      origin: (spec && spec.origin) || null,
      // The gesture that opened this is still propagating while the dismissal
      // listeners below are attached, and a listener added to a node the event
      // has not reached yet still fires for it. Without this the popover would
      // open and dismiss itself in one click — the same trap the context menu
      // documents.
      openEvent: (spec && spec.event) || null,
      teardown: []
    };
    placeMenu(popover, (spec && spec.at) || { x: 0, y: 0 });

    Array.prototype.slice
      .call(popover.querySelectorAll('[data-harvest-open]'))
      .forEach(function (btn) {
        btn.addEventListener('click', function (event) {
          if (event && event.preventDefault) event.preventDefault();
          var taskID = btn.getAttribute('data-task-id') || '';
          closeHarvestPopover({ restoreFocus: false });
          if (!taskID) return;
          announce(container, 'Opening the result so it can be harvested');
          openWorkspace(farmWorkspace(farms, taskID, workspaceId), { taskResultId: taskID });
        });
      });

    Array.prototype.slice
      .call(popover.querySelectorAll('[data-harvest-upgrade]'))
      .forEach(function (btn) {
        btn.addEventListener('click', function (event) {
          if (event && event.preventDefault) event.preventDefault();
          var taskID = btn.getAttribute('data-task-id') || '';
          closeHarvestPopover({ restoreFocus: false });
          if (!taskID) return;
          announce(container, 'Opening the schedule so its cadence can be changed');
          openWorkspace(farmWorkspace(farms, taskID, workspaceId), { taskScheduleId: taskID });
        });
      });

    Array.prototype.slice
      .call(popover.querySelectorAll('[data-parcel-open]'))
      .forEach(function (btn) {
        btn.addEventListener('click', function (event) {
          if (event && event.preventDefault) event.preventDefault();
          var parcelId = btn.getAttribute('data-parcel-id') || '';
          var origin = harvestState ? harvestState.origin : null;
          closeHarvestPopover({ restoreFocus: false });
          var parcel = null;
          parcels.forEach(function (candidate) {
            if (candidate.id === parcelId) parcel = candidate;
          });
          if (parcel) openParcelCard(container, parcel, origin);
        });
      });

    listenWhileHarvestOpen(popover, 'keydown', function (event) {
      if (!event || event.key !== 'Escape') return;
      if (event.preventDefault) event.preventDefault();
      closeHarvestPopover();
    });
    if (typeof document !== 'undefined') {
      listenWhileHarvestOpen(document, 'mousedown', function (event) {
        if (event === harvestState.openEvent) return;
        if (
          event &&
          event.target &&
          event.target.closest &&
          event.target.closest('[data-ws-map-harvest]')
        ) {
          return;
        }
        closeHarvestPopover();
      });
      listenWhileHarvestOpen(document, 'keydown', function (event) {
        if (event === harvestState.openEvent) return;
        if (!event || event.key !== 'Escape') return;
        closeHarvestPopover();
      });
    }
    if (typeof window !== 'undefined') {
      listenWhileHarvestOpen(window, 'resize', function () {
        closeHarvestPopover();
      });
    }

    var first = popover.querySelector('[data-harvest-open], [data-parcel-open]');
    if (first && typeof first.focus === 'function') first.focus();
    return true;
  }

  // Single workspace tile. Every entry mirrors a control the Overview rail
  // already renders, including the rail's own "Delete group" wording for a
  // group and its condition for the Setup entry point.
  function tileMenuItems(ws, scoped) {
    var id = (ws && ws.id) || '';
    var items = [
      { label: 'Open workspace', action: 'open' },
      { label: 'Open → Backlog', action: 'open-backlog' }
    ];
    if (!scoped && window.OriAssistantIdeas?.home(id))
      items.push({ label: 'Ideas for you', action: 'assistant-ideas' });
    var updateView = workspaceUpdateBadges[id];
    var updateRoutes = workspaceUpdateRoutes(id);
    if (updateView)
      (updateView.signals || []).forEach(function (signal) {
        if (updateRoutes[signal.kind])
          items.push({ label: signal.text, action: 'workspace-update-' + signal.kind });
      });
    // Giving a task is a Home map action (FR48); a group page already has its
    // own Give work button one click away.
    if (!scoped) items.push(giveTaskMenuItem(ws));
    if (setupPresentation(setupStatusCache[id])) {
      items.push({ label: 'Open → Setup', action: 'open-setup' });
    }
    // Selection and deletion run the host's bulk callbacks, which a group page
    // passes exactly as Home does, so a member's menu carries them too.
    items.push(menuDivider());
    items.push({
      label: multiSelected[id] ? 'Remove from selection' : 'Add to selection',
      action: 'toggle-selection'
    });
    items.push(menuDivider());
    items.push(deleteMenuItem(ws));
    return items;
  }

  function deleteMenuItem(ws) {
    return {
      label: isGroup(ws) ? 'Delete group' : 'Delete workspace',
      action: 'delete',
      variant: 'danger',
      disabled: isMapReadOnly()
    };
  }

  function workspaceCountLabel(verb, count) {
    return verb + ' ' + count + (count === 1 ? ' workspace' : ' workspaces');
  }

  // The checked set, when the right-click landed inside it. The count is in
  // every label rather than only in the confirm dialog, so the blast radius is
  // visible before the click (FR-7, FR-11).
  function multiMenuItems() {
    var count = multiCount();
    var readOnly = isMapReadOnly();
    return [
      { label: workspaceCountLabel('Group', count), action: 'group-multi', disabled: readOnly },
      { label: 'Clear selection', action: 'clear-selection' },
      menuDivider(),
      {
        label: workspaceCountLabel('Delete', count),
        action: 'delete-multi',
        variant: 'danger',
        disabled: readOnly
      }
    ];
  }

  // A group district. Districts cannot be multi-selected, so this menu is
  // always single-target, and its delete runs the same host callback (and the
  // same group_only confirm) the rail's Delete group runs.
  //
  // The layout actions sit between Open and Delete, so the destructive item
  // stays visually separated from the non-destructive ones (#346 FR-147), and
  // each carries a truthful disabled state rather than being hidden — a missing
  // item tells the user nothing about why (FR-148).
  function districtMenuItems(ws, scoped) {
    var groupId = (ws && ws.id) || '';
    var district = renderedDistrict(groupId);
    var readOnly = isMapReadOnly();
    var collapsed = !!(district && district.collapsed);
    var open = { label: 'Open group', action: 'open' };
    // A group page can manage a group inside it, not the page itself. District
    // layout controls still belong to Home.
    if (scoped) {
      return groupId && groupId !== scopeGroupId ? [open, menuDivider(), deleteMenuItem(ws)] : [];
    }
    var items = [
      open,
      giveTaskMenuItem(ws),
      { label: 'Build', action: 'build', disabled: readOnly }
    ];
    // A Home whose library has projects to set up offers the setup sheet here
    // as well as on its badge (map-library-setup FR-2). Hidden at zero so the
    // menu never carries a dead entry; disabled on a read-only map (FR-5).
    var badge = libraryBadges[groupId];
    if (badge && badge.count > 0) {
      items.push({
        label: 'Put ' + badge.count + ' on the map…',
        action: 'setup-projects',
        disabled: readOnly
      });
    }
    items.push(menuDivider());
    items.push({
      label: collapsed ? 'Expand group' : 'Collapse group',
      action: collapsed ? 'expand-group' : 'collapse-group',
      disabled: readOnly || !district
    });
    // Resize and Fit are meaningless on a collapsed district: there is no frame
    // on screen to size (FR-115).
    items.push({
      label: 'Resize group',
      action: 'resize-group',
      disabled: readOnly || collapsed || !district
    });
    items.push({
      label: 'Fit to contents',
      action: 'fit-group',
      // Fitting an already-automatic district would consume a revision to
      // change nothing.
      disabled: readOnly || collapsed || !district || district.sizingMode !== 'custom'
    });
    // Offered only when there is a customization to undo, so the menu does not
    // carry a permanently dead entry (FR-137, FR-146).
    if (district && (district.accent !== DEFAULT_ACCENT || district.theme !== DEFAULT_THEME)) {
      items.push({
        label: 'Use default appearance',
        action: 'reset-appearance',
        disabled: readOnly
      });
    }
    items.push(menuDivider());
    items.push(deleteMenuItem(ws));
    return items;
  }

  // The reserved Personal HQ site. The conditions mirror hqOverviewHTML exactly:
  // build and import always; clear only while repairing a broken link; skip only
  // when not repairing and the offer has not been dismissed. Clear and skip are
  // mutually exclusive.
  function hqMenuItems(view) {
    var site = view || {};
    // No assistant yet: meeting them is the only HQ step there is.
    if (site.hireFirst) return [{ label: 'Meet your assistant', action: 'hq-meet' }];
    var items = [
      {
        label: site.resumable
          ? 'Resume setup'
          : site.repair
            ? 'Build replacement HQ'
            : 'Build My HQ',
        action: 'hq-build'
      }
    ];
    if (!site.resumable) items.push({ label: 'Import HQ', action: 'hq-import' });
    if (site.repair && !site.resumable)
      items.push({ label: 'Clear broken HQ link', action: 'hq-clear' });
    else if (site.showSkip && !site.resumable) items.push({ label: 'Not now', action: 'hq-skip' });
    return items;
  }

  // Empty ground. Build plus the three framing actions, which is what the
  // control cluster used to offer — just under the cursor, and Build now knows
  // *where*: the workspace is created at the point that was right-clicked.
  // Centre is disabled with nothing selected, the same rule the control applied.
  function canvasMenuItems(scoped) {
    // On a group page empty ground is the group's ground. Build and Add
    // existing never touch the layout until the workspace exists, so they stay
    // enabled while the layout is read-only.
    if (scoped) {
      return [
        { label: 'Build', action: 'build' },
        { label: 'Add existing workspace…', action: 'add-existing' },
        menuDivider(),
        { label: 'Fit', action: 'fit' },
        { label: 'Reset view', action: 'reset-view' }
      ];
    }
    var items = [
      { label: 'Build', action: 'build', disabled: isMapReadOnly() },
      menuDivider(),
      { label: 'Fit all', action: 'fit' },
      { label: 'Center selected', action: 'center', disabled: !selectedNodeAnchor() },
      { label: 'Reset view', action: 'reset-view' }
    ];
    // Offered only when there is something to clear, so the menu does not carry
    // a permanently dead entry.
    if (multiCount() > 0) {
      items.push(menuDivider());
      items.push({ label: 'Clear selection', action: 'clear-selection' });
    }
    return items;
  }

  // The item set for a resolved target. Pure apart from the module state the
  // rail reads too (multi-select set, setup cache, layout status), so a menu can
  // be asserted without a DOM.
  function contextMenuItemsFor(target) {
    var spec = target || {};
    // Explicit flags let a menu be asserted without mounting; a live menu reads
    // the mount's scope.
    var scoped = typeof spec.scoped === 'boolean' ? spec.scoped : !!scopeGroupId;
    if (spec.type === 'tile') {
      // A tile inside the checked set acts on the whole set; a tile outside it
      // acts on itself. Which menu you get is therefore a statement about what
      // is already selected, not a mode.
      if (spec.id && multiSelected[spec.id]) return multiMenuItems();
      return tileMenuItems(spec.ws || { id: spec.id }, scoped);
    }
    if (spec.type === 'district') {
      return districtMenuItems(spec.ws || { id: spec.id }, scoped);
    }
    if (spec.type === 'hq') return scoped ? [] : hqMenuItems(spec.view || hqSiteView(hqStatus));
    if (spec.type === 'canvas') return canvasMenuItems(scoped);
    if (spec.type === 'unit') return [{ label: 'Open Unit Sheet', action: 'open-unit' }];
    return [];
  }

  function menuLabelFor(target) {
    var spec = target || {};
    if (spec.type === 'tile') {
      if (spec.id && multiSelected[spec.id]) {
        return 'Actions for ' + multiCount() + ' selected';
      }
      return 'Actions for ' + ((spec.ws && spec.ws.name) || 'workspace');
    }
    if (spec.type === 'district') {
      return 'Actions for ' + ((spec.ws && spec.ws.name) || 'group') + ' group';
    }
    if (spec.type === 'hq') return 'Personal HQ actions';
    if (spec.type === 'unit') return 'Actions for ' + ((spec.unit && spec.unit.name) || 'agent');
    return 'Map actions';
  }

  function clampToRange(value, min, max) {
    if (max < min) return min;
    return Math.max(min, Math.min(value, max));
  }

  /**
   * Where the menu opens.
   *
   * The menu flips back across the anchor point when it would otherwise run
   * past a viewport edge, and is then clamped inside the viewport, so it can
   * never render off-screen or push the page into a scroll (FR-17). Pure, so
   * the edge cases are assertable without a browser.
   */
  function menuPosition(point, size, viewport) {
    var left = point.x + size.width > viewport.width ? point.x - size.width : point.x;
    var top = point.y + size.height > viewport.height ? point.y - size.height : point.y;
    return {
      left: clampToRange(left, MENU_EDGE_PAD, viewport.width - size.width - MENU_EDGE_PAD),
      top: clampToRange(top, MENU_EDGE_PAD, viewport.height - size.height - MENU_EDGE_PAD)
    };
  }

  function menuViewport() {
    var width = (typeof window !== 'undefined' && window.innerWidth) || 0;
    var height = (typeof window !== 'undefined' && window.innerHeight) || 0;
    return {
      width: width > 0 ? width : DEFAULT_VIEWPORT.width,
      height: height > 0 ? height : DEFAULT_VIEWPORT.height
    };
  }

  function measureMenu(menu) {
    var rect =
      menu && typeof menu.getBoundingClientRect === 'function'
        ? menu.getBoundingClientRect()
        : null;
    var width = (rect && rect.width) || (menu && menu.offsetWidth) || 0;
    var height = (rect && rect.height) || (menu && menu.offsetHeight) || 0;
    return {
      width: width > 0 ? width : MENU_FALLBACK_SIZE.width,
      height: height > 0 ? height : MENU_FALLBACK_SIZE.height
    };
  }

  function placeMenu(menu, point) {
    if (!menu || !menu.style) return;
    var placed = menuPosition(point, measureMenu(menu), menuViewport());
    menu.style.left = placed.left + 'px';
    menu.style.top = placed.top + 'px';
  }

  // A right-click anchors at the cursor; the keyboard open path anchors at the
  // focused element instead, so the menu appears where the user's attention
  // already is (FR-3).
  function anchorForElement(el) {
    if (el && typeof el.getBoundingClientRect === 'function') {
      var rect = el.getBoundingClientRect();
      if (rect) return { x: rect.left || 0, y: (rect.top || 0) + (rect.height || 0) };
    }
    return { x: 0, y: 0 };
  }

  function menuItemElements(menu) {
    if (!menu || typeof menu.querySelectorAll !== 'function') return [];
    return Array.prototype.slice.call(menu.querySelectorAll('[data-menu-action]'));
  }

  function isMenuItemDisabled(el) {
    return !!(el && el.getAttribute && el.getAttribute('aria-disabled') === 'true');
  }

  // Roving tabindex: exactly one item is tabbable at a time, and it is the one
  // that has focus (FR-21, FR-22).
  function focusMenuItem(index) {
    var state = menuState;
    if (!state) return;
    var items = state.items;
    if (!items.length) return;
    var next = clampToRange(index, 0, items.length - 1);
    state.index = next;
    items.forEach(function (el, i) {
      if (el && el.setAttribute) el.setAttribute('tabindex', i === next ? '0' : '-1');
    });
    var target = items[next];
    if (target && typeof target.focus === 'function') target.focus();
  }

  // Arrow navigation wraps at both ends and steps over disabled items, which
  // stay visible and announced (FR-21).
  function nextEnabledIndex(from, step) {
    var state = menuState;
    if (!state || !state.items.length) return -1;
    var count = state.items.length;
    for (var i = 1; i <= count; i++) {
      var candidate = (((from + step * i) % count) + count) % count;
      if (!isMenuItemDisabled(state.items[candidate])) return candidate;
    }
    return -1;
  }

  function firstEnabledIndex(step) {
    var state = menuState;
    if (!state || !state.items.length) return -1;
    var start = step > 0 ? -1 : 0;
    return nextEnabledIndex(start, step);
  }

  function listenWhileOpen(target, type, handler, capture) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler, capture);
    if (menuState) {
      menuState.teardown.push(function () {
        if (typeof target.removeEventListener === 'function') {
          target.removeEventListener(type, handler, capture);
        }
      });
    }
  }

  function insideOpenMenu(node) {
    if (!node || typeof node.closest !== 'function') return false;
    return !!node.closest('[data-ws-map-menu]');
  }

  /**
   * Close the open menu.
   *
   * Every dismissal route lands here — Escape, a click or right-click outside,
   * choosing an item, a resize, a camera change, and a re-mount — so focus
   * returns to the element the menu was opened from exactly once, no matter how
   * it was closed (FR-19).
   */
  function closeContextMenu(options) {
    var state = menuState;
    if (!state) return;
    menuState = null;
    if (state.origin?.hasAttribute?.('data-group-menu')) {
      state.origin.setAttribute('aria-expanded', 'false');
    }
    state.teardown.forEach(function (off) {
      off();
    });
    if (state.host) state.host.innerHTML = '';
    var restore = !(options && options.restoreFocus === false);
    if (restore && state.origin && typeof state.origin.focus === 'function') state.origin.focus();
  }

  function activateMenuItem(el) {
    var state = menuState;
    if (!state || !el || isMenuItemDisabled(el)) return;
    var action = el.getAttribute ? el.getAttribute('data-menu-action') : '';
    var container = state.container;
    // The chosen item's own wording travels with the action, so an announcement
    // can say what the user actually picked.
    var context = Object.assign({}, state.context, {
      label: String(el.textContent || el.label || '').trim()
    });
    var options = state.options;
    // Close first: focus goes back to the target before the action runs, so a
    // confirm dialog or a navigation starts from a sane place.
    closeContextMenu();
    runMenuAction(container, action, context, options);
  }

  function bindMenuInteractions() {
    var state = menuState;
    if (!state) return;
    state.items.forEach(function (el) {
      if (!el || typeof el.addEventListener !== 'function') return;
      el.addEventListener('click', function (event) {
        if (event && event.preventDefault) event.preventDefault();
        activateMenuItem(el);
      });
    });
    listenWhileOpen(state.menu, 'keydown', function (event) {
      handleMenuKey(event);
    });
    // Dismissal that cannot be seen from inside the menu: a pointer or a key
    // elsewhere on the page, and a resize that would strand the menu away from
    // what it was anchored to (FR-18).
    //
    // `openEvent` is the right-click (or key press) that opened this menu, and
    // it is still propagating while these listeners are being added. A listener
    // attached to a node the event has not reached yet is still called for that
    // event, so without this guard the menu would close itself on the way up to
    // the document — opening and dismissing in one gesture.
    var openEvent = state.openEvent;
    if (typeof document !== 'undefined') {
      listenWhileOpen(document, 'mousedown', function (event) {
        if (event === openEvent) return;
        if (insideOpenMenu(event && event.target)) return;
        closeContextMenu();
      });
      listenWhileOpen(document, 'contextmenu', function (event) {
        if (event === openEvent) return;
        if (insideOpenMenu(event && event.target)) return;
        closeContextMenu();
      });
      listenWhileOpen(document, 'keydown', function (event) {
        if (event === openEvent) return;
        if (!event || event.key !== 'Escape') return;
        closeContextMenu();
      });
    }
    if (typeof window !== 'undefined') {
      listenWhileOpen(window, 'resize', function () {
        closeContextMenu();
      });
    }
  }

  function handleMenuKey(event) {
    var state = menuState;
    if (!state || !event) return;
    var key = event.key;
    var handled = true;
    switch (key) {
      case 'ArrowDown':
        focusMenuItem(nextEnabledIndex(state.index, 1));
        break;
      case 'ArrowUp':
        focusMenuItem(nextEnabledIndex(state.index, -1));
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
        activateMenuItem(state.items[state.index]);
        break;
      case 'Escape':
      case 'Tab':
        closeContextMenu();
        break;
      default:
        handled = false;
    }
    // The menu owns these keys. Its host lives inside the camera: allowing an
    // arrow to bubble would also pan (or move a selected building) and dismiss
    // the very menu the user is navigating. Enter/Space must not synthesize a
    // second click either.
    if (handled && event.preventDefault) event.preventDefault();
    if (handled && event.stopPropagation) event.stopPropagation();
  }

  function openContextMenu(container, spec) {
    closeContextMenu({ restoreFocus: false });
    if (!container || typeof container.querySelector !== 'function') return false;
    var host = container.querySelector('[data-ws-map-menu-host]');
    if (!host) return false;
    var items = (spec.items || []).filter(Boolean);
    if (!items.length) return false;
    host.innerHTML = contextMenuHTML(items, { label: spec.label });
    var menu =
      typeof host.querySelector === 'function' ? host.querySelector('[data-ws-map-menu]') : null;
    if (!menu) {
      host.innerHTML = '';
      return false;
    }
    menuState = {
      container: container,
      host: host,
      menu: menu,
      items: menuItemElements(menu),
      index: 0,
      origin: spec.origin || null,
      context: spec.context || {},
      options: spec.options || {},
      // The gesture that opened this menu, so the dismissal listeners can
      // ignore it while it is still propagating (see bindMenuInteractions).
      openEvent: spec.event || null,
      teardown: []
    };
    if (spec.origin?.hasAttribute?.('data-group-menu')) {
      spec.origin.setAttribute('aria-expanded', 'true');
    }
    placeMenu(menu, spec.at || { x: 0, y: 0 });
    bindMenuInteractions();
    focusMenuItem(firstEnabledIndex(1));
    return true;
  }

  /**
   * Run a chosen item.
   *
   * Every result is spoken through the map's existing live region rather than a
   * second one of the menu's own (FR-23), and announce() never moves focus
   * (FR-24). Where the action is the host's — delete, group — the map says what
   * it asked for, not what happened: the confirmation and the outcome belong to
   * workspace-bulk-actions, and claiming a result here would sometimes be a lie.
   */
  function runMenuAction(container, action, context, options) {
    var id = context.id || '';
    var name = context.name || 'workspace';
    var count = multiCount();
    switch (action) {
      case 'open':
        // The map's explicit open: the host's onOpen when it has one (the
        // cockpit records the first action there), else plain navigation, which
        // is what the context modal's Open button does.
        announce(container, 'Opening ' + name);
        if (options && typeof options.onOpen === 'function') options.onOpen(id);
        else openWorkspace(id);
        break;
      case 'assistant-ideas':
        window.OriAssistantIdeas?.open(id, context.element);
        break;
      case 'workspace-update-welcome':
        var updateRoute = context.updateRoutes && context.updateRoutes.welcome;
        if (updateRoute) window.location.assign(updateRoute);
        break;
      case 'workspace-update-team_report':
        var reportRoute = context.updateRoutes && context.updateRoutes.team_report;
        if (reportRoute) openUpdateRoute(reportRoute, null);
        break;
      case 'open-unit':
        if (context.unit) openUnit(container, context.unit, options);
        break;
      case 'open-backlog':
        announce(container, 'Opening the Backlog for ' + name);
        openWorkspace(id, { panel: 'backlog' });
        break;
      case 'give-task':
        openGiveWorkFromMap(context);
        break;
      // The Home's library setup sheet is the host's (map-library-setup FR-2):
      // the map hands over the group and the menu's own anchor element.
      case 'setup-projects':
        announce(container, 'Setting up projects for ' + name);
        if (options && typeof options.onSetupProjects === 'function')
          options.onSetupProjects(id, { element: context.element || null });
        break;
      // District layout actions (#346 FR-146). They run the same controller the
      // direct handles and the Home rail run, so all three surfaces validate,
      // persist, announce, and fail identically (FR-156).
      case 'resize-group':
        startGroupResize(container, id);
        break;
      case 'fit-group':
        void fitGroupToContents(container, id);
        break;
      case 'collapse-group':
        void setGroupCollapsed(container, id, true);
        break;
      case 'expand-group':
        void setGroupCollapsed(container, id, false);
        break;
      case 'reset-appearance':
        void resetGroupAppearance(container, id);
        break;
      case 'open-setup':
        announce(container, 'Opening Setup for ' + name);
        openWorkspace(id, { setup: true });
        break;
      case 'toggle-selection':
        var wasSelected = !!multiSelected[id];
        toggleMulti(container, id);
        announce(
          container,
          (wasSelected ? 'Removed ' + name + ' from the selection. ' : 'Added ' + name + '. ') +
            multiCount() +
            ' selected'
        );
        break;
      case 'delete':
        announce(container, 'Delete ' + name + ' — confirm to continue');
        deleteWorkspace(id, options);
        break;
      // The bulk actions the selection bar used to carry. They run the host's
      // own callbacks, so the existing confirm paths in workspace-bulk-actions
      // are the only confirmation — the menu adds no second one.
      case 'group-multi':
        announce(container, workspaceCountLabel('Grouping', count));
        groupMulti(options);
        break;
      case 'delete-multi':
        announce(container, workspaceCountLabel('Delete', count) + ' — confirm to continue');
        deleteMulti(options);
        break;
      case 'clear-selection':
        clearMulti(container);
        announce(container, 'Selection cleared');
        break;
      // The HQ site's four choices reach the host exactly as the rail's buttons
      // do — one custom event, one action name.
      case 'hq-build':
      case 'hq-import':
      case 'hq-clear':
      case 'hq-skip':
      case 'hq-meet':
        announce(container, 'Personal HQ: ' + (context.label || action.slice(3)));
        dispatchHQAction(action.slice(3));
        break;
      // Build creates the workspace where the menu was opened. The coordinate is
      // held as pending rather than saved — nothing is written for a workspace
      // that does not exist yet — and the existing create modal takes it from
      // there, exactly as the retired build mode did.
      case 'build':
        if (context.world) {
          chooseBuildSite(
            container,
            context.world,
            context.type === 'district'
              ? { id: context.id, name: context.name }
              : // On a group page every patch of ground belongs to the group,
                // so canvas Build builds into it exactly as district Build does.
                scopeGroupId
                ? { id: scopeGroupId, name: scopedGroupName() }
                : null,
            options
          );
          break;
        }
        // No usable coordinate (a map with no canvas to measure): fall back to
        // the plain create flow rather than silently doing nothing.
        cancelBuild();
        announce(container, 'Opening the new workspace flow');
        triggerCreateWorkspace();
        break;
      // Framing actions. Same calls and same announcements as the control
      // cluster, so the two cannot drift apart.
      case 'fit':
        announce(container, fitAllAnnouncement(fitAll(container)));
        break;
      case 'center':
        var anchor = selectedNodeAnchor();
        if (!anchor) {
          announce(container, 'Select a workspace first');
          break;
        }
        setCamera(centerOn(camera, anchor), container);
        announce(container, 'Centered the selected workspace');
        break;
      case 'reset-view':
        resetView(container);
        announce(container, 'View reset. Workspace positions are unchanged');
        break;
      // Membership is the host's to change: it owns the eligible-target rule
      // and the one PATCH behind both entry points (FR-24).
      case 'add-existing':
        if (options && typeof options.onAddExisting === 'function') {
          announce(container, 'Choose a workspace to add to this group');
          options.onAddExisting();
        }
        break;
      default:
        break;
    }
  }

  function dispatchHQAction(name) {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    window.dispatchEvent(new CustomEvent('ori:personal-hq-action', { detail: { action: name } }));
  }

  // resolveMenuTarget turns whatever was right-clicked into one of the map's
  // four targets. Order matters: the HQ site is also a `.ws-map-tile`, and a
  // district's label sits inside the district outline.
  function resolveMenuTarget(node, workspaces) {
    if (!node || typeof node.closest !== 'function') return null;
    if (node.closest('[data-base-landmark]')) return null;
    var hq = node.closest('[data-hq-site]');
    if (hq) return { type: 'hq', view: hqSiteView(hqStatus), element: hq };
    var unitEl = node.closest('.ws-map-unit[data-unit-id]');
    if (unitEl) {
      var unit = renderedUnit(unitEl.getAttribute('data-unit-id'));
      return unit ? { type: 'unit', id: unit.id, unit: unit.unit, element: unitEl } : null;
    }
    var tile = node.closest('.ws-map-tile[data-ws-id]');
    if (tile) {
      var tileId = tile.getAttribute('data-ws-id');
      return { type: 'tile', id: tileId, ws: findWs(workspaces, tileId), element: tile };
    }
    var district = node.closest('.ws-map-district');
    // A group page draws no district of its own. The ones it draws are the
    // groups inside it, and only a header names one of those: the ground inside
    // its frame is still ground being built on.
    if (
      district &&
      scopeGroupId &&
      (!node.closest('.ws-map-district-header') ||
        district.getAttribute('data-group-id') === scopeGroupId)
    ) {
      district = null;
    }
    if (district) {
      var groupId = district.getAttribute('data-group-id');
      // Focus goes back to the district's label button, not to the outline: the
      // outline is a plain div and cannot hold focus (FR-19).
      var tag =
        typeof district.querySelector === 'function'
          ? district.querySelector('.ws-map-district-tag')
          : null;
      return {
        type: 'district',
        id: groupId,
        ws: findWs(workspaces, groupId),
        element: tag || district
      };
    }
    var canvas = node.closest('.ws-map-canvas');
    if (canvas) return { type: 'canvas', element: canvas };
    return null;
  }

  /**
   * The world coordinate the menu was opened over.
   *
   * Build creates a workspace *there*, so the screen point has to be converted
   * back through the camera the moment the menu opens — after a pan or a zoom
   * the same screen point means somewhere else entirely. Snapped by the user's
   * own preference, exactly as a drag-drop is.
   *
   * A menu opened from the keyboard has no cursor, so it builds at the middle of
   * what the user is looking at — the same choice the old build mode made for
   * its keyboard start point.
   */
  function menuWorldPoint(container, at, viaKeyboard) {
    var canvas = container && container.querySelector && container.querySelector('.ws-map-canvas');
    if (!canvas) return null;
    var viewport = viewportSize(canvas);
    var local = viaKeyboard
      ? { x: viewport.width / 2, y: viewport.height / 2 }
      : localPoint(canvas, at);
    return snapPoint(screenToWorld(local, camera, viewport));
  }

  function localPoint(canvas, at) {
    var point = at || { x: 0, y: 0 };
    if (typeof canvas.getBoundingClientRect === 'function') {
      var rect = canvas.getBoundingClientRect();
      if (rect) return { x: point.x - (rect.left || 0), y: point.y - (rect.top || 0) };
    }
    return { x: point.x, y: point.y };
  }

  function openMenuForTarget(container, workspaces, options, target, at, event, viaKeyboard) {
    // Right-clicking a site that is not in the multi-select set selects it
    // first, so the menu always acts on something the user can see is chosen
    // (FR-6). It never opens the workspace and never touches the checkbox.
    // Empty canvas is the exception: it has nothing of its own to select, and
    // clearing the selection to open a menu would destroy what the menu's own
    // Center and Clear items act on (FR-8).
    if (target.type === 'tile' && target.id && !multiSelected[target.id]) {
      applySelection(container, workspaces, target.id, options);
    }
    if (target.type === 'district' && target.id) {
      applySelection(container, workspaces, target.id, options);
    }
    if (target.type === 'hq') {
      applyHQSelection(container, target.view || hqSiteView(hqStatus), options);
    }
    var items = contextMenuItemsFor(target);
    if (!items.length) return false;
    return openContextMenu(container, {
      items: items,
      label: menuLabelFor(target),
      at: at,
      origin: target.element,
      context: {
        id: target.id || '',
        type: target.type,
        element: target.element || null,
        ws: target.ws || null,
        name:
          (target.ws && target.ws.name) ||
          (target.unit && target.unit.name) ||
          (target.type === 'hq' ? 'Personal HQ' : 'workspace'),
        unit: target.unit || null,
        updateRoutes: workspaceUpdateRoutes(target.id),
        // Canvas and district Build share the same camera/snap placement rule.
        world:
          target.type === 'canvas' || target.type === 'district'
            ? menuWorldPoint(container, at, viaKeyboard)
            : null
      },
      options: options,
      event: event
    });
  }

  function bindContextMenu(container, workspaces, options) {
    var canvas =
      container.querySelector('[data-ws-map-viewport]') ||
      container.querySelector('.ws-map-canvas');
    if (!canvas || typeof canvas.addEventListener !== 'function') return;
    // One delegated listener, because tiles are replaced on every refresh.
    canvas.addEventListener('contextmenu', function (event) {
      if (placementSession && placementSession.container === container) {
        if (event.preventDefault) event.preventDefault();
        return;
      }
      // A menu opened mid-gesture would act on a target that is still moving.
      if (dragState || clusterDrag) return;
      var target = resolveMenuTarget(event && event.target, workspaces);
      if (!target) return;
      var items = contextMenuItemsFor(target);
      // No item set for this target yet: leave the browser's own menu alone
      // rather than suppressing it and offering nothing in its place.
      if (!items.length) return;
      if (event.preventDefault) event.preventDefault();
      openMenuForTarget(
        container,
        workspaces,
        options,
        target,
        { x: (event && event.clientX) || 0, y: (event && event.clientY) || 0 },
        event
      );
    });

    // The keyboard equivalent (FR-3). Both platform gestures work — the Context
    // Menu key and Shift+F10 — and the menu opens at the focused element,
    // because there is no cursor to anchor to. The canvas counts as a target
    // here: it is focusable, and since the framing buttons were retired the
    // menu is the only way to reach Center Selected without a mouse.
    canvas.addEventListener('keydown', function (event) {
      if (!event) return;
      if (placementSession && placementSession.container === container) return;
      var wanted = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
      if (!wanted) return;
      if (dragState || clusterDrag) return;
      var target = resolveMenuTarget(event.target, workspaces);
      if (!target) return;
      if (!contextMenuItemsFor(target).length) return;
      if (event.preventDefault) event.preventDefault();
      openMenuForTarget(
        container,
        workspaces,
        options,
        target,
        anchorForElement(target.element),
        event,
        true
      );
    });

    // The district header's collapse control (#346 FR-102).
    var collapsers = container.querySelectorAll('[data-group-collapse]');
    Array.prototype.forEach.call(collapsers, function (button) {
      if (!button || typeof button.addEventListener !== 'function') return;
      button.addEventListener('click', function (event) {
        if (event.preventDefault) event.preventDefault();
        if (event.stopPropagation) event.stopPropagation();
        var groupId = button.getAttribute('data-group-collapse');
        if (isMapReadOnly()) {
          announce(container, 'The map layout cannot be saved right now.');
          return;
        }
        void setGroupCollapsed(container, groupId, button.getAttribute('aria-expanded') === 'true');
      });
    });

    // The district header's overflow control. It opens the very same menu the
    // right-click and Shift+F10 paths open, so the three routes cannot offer
    // different actions or different validation (#346 FR-156).
    var overflows = container.querySelectorAll('[data-group-menu]');
    Array.prototype.forEach.call(overflows, function (button) {
      if (!button || typeof button.addEventListener !== 'function') return;
      button.addEventListener('click', function (event) {
        if (dragState || clusterDrag) return;
        var groupId = button.getAttribute('data-group-menu');
        var target = {
          type: 'district',
          id: groupId,
          ws: findWs(workspaces, groupId),
          element: button
        };
        if (!contextMenuItemsFor(target).length) return;
        if (event.preventDefault) event.preventDefault();
        if (event.stopPropagation) event.stopPropagation();
        openMenuForTarget(
          container,
          workspaces,
          options,
          target,
          anchorForElement(button),
          event,
          true
        );
      });
    });
  }

  // The map's explicit open: the host's onOpen when it has one, else plain
  // navigation to the workspace's page.
  function openThroughHost(id, options, destination) {
    if (!id) return;
    if (options && typeof options.onOpen === 'function') options.onOpen(id, destination);
    else openWorkspace(id, destination);
  }

  function bindTiles(container, workspaces, options) {
    Array.prototype.forEach.call(container.querySelectorAll('[data-base-more]'), button => {
      button.addEventListener('click', event => {
        event.stopPropagation();
        if (!placementSession && !moveState)
          openThroughHost(button.getAttribute('data-base-more'), options, { baseMap: true });
      });
    });
    Array.prototype.forEach.call(container.querySelectorAll('[data-base-landmark]'), button => {
      button.addEventListener('click', event => {
        event.stopPropagation();
        if (!placementSession && !moveState)
          options?.onLandmark?.(button.getAttribute('data-base-landmark'));
      });
    });
    // Open is distinct from selecting the group name or changing its layout.
    Array.prototype.forEach.call(
      container.querySelectorAll('[data-group-open]'),
      function (button) {
        if (!button || typeof button.addEventListener !== 'function') return;
        button.addEventListener('click', function (e) {
          if (e && e.preventDefault) e.preventDefault();
          if (e && e.stopPropagation) e.stopPropagation();
          // Match First steps' Open Base action. The default group page
          // can open Files, which has a different folder linking flow.
          const destination = baseDistrict(
            findWs(workspaces, button.getAttribute('data-group-open')) || {}
          )
            ? { overview: true }
            : undefined;
          openThroughHost(button.getAttribute('data-group-open'), options, destination);
        });
      }
    );
    // The empty lot's Set up button hands the group back to the host, which
    // owns the library setup sheet (folder-to-map-handoff FR-6).
    Array.prototype.forEach.call(
      container.querySelectorAll('[data-setup-projects]'),
      function (button) {
        button.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          if (options && typeof options.onSetupProjects === 'function')
            options.onSetupProjects(button.getAttribute('data-setup-projects') || '', {
              element: button
            });
        });
      }
    );
    // A quiet Base's "Add N active songs": the host takes exactly those songs
    // (music-base-active-songs).
    Array.prototype.forEach.call(
      container.querySelectorAll('[data-setup-active]'),
      function (button) {
        button.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          if (options && typeof options.onSetupActive === 'function')
            options.onSetupActive(button.getAttribute('data-setup-active') || '', {
              element: button
            });
        });
      }
    );
    var selectables = container.querySelectorAll(
      '.ws-map-tile[data-ws-id], .ws-map-district-tag[data-ws-id]'
    );
    var selectOnly = !!(options && options.selectOnly);
    Array.prototype.forEach.call(selectables, function (el) {
      var isTile = el.classList.contains('ws-map-tile');
      // The corner checkbox — or a Cmd/Ctrl/Shift-click anywhere on a tile —
      // toggles the tile into the multi-select set (group districts can't be
      // multi-selected). That is true in both modes, and on a group page.
      //
      // Otherwise:
      //   select-only (cockpit): a click ALWAYS selects and never opens, no
      //     matter how many times it is repeated, and there is no dblclick
      //     rule (PRD FR35/FR36). Opening is Enter or the rail's explicit
      //     Open Workspace action only.
      //   legacy launcher: a click on an already-selected tile opens it, and
      //     double-click always opens.
      el.addEventListener('click', function (e) {
        var id = el.getAttribute('data-ws-id');
        if (isTile && chatWork[id] && e.target?.closest?.('.ws-map-tile-flag')) {
          e.stopPropagation();
          window.OriChatDelegation?.openWork(id, el);
          return;
        }
        if (isTile && e.target?.closest?.('[data-map-ideas]')) {
          e.stopPropagation();
          window.OriAssistantIdeas?.open(id, el);
          return;
        }
        var onUpdate = e.target && e.target.closest && e.target.closest('[data-map-update-route]');
        if (isTile && onUpdate) {
          e.preventDefault();
          e.stopPropagation();
          var updateRoute = onUpdate.getAttribute('data-map-update-route');
          var allowedRoutes = workspaceUpdateRoutes(id);
          if (
            Object.keys(allowedRoutes).some(function (kind) {
              return allowedRoutes[kind] === updateRoute;
            })
          )
            openUpdateRoute(updateRoute, el);
          return;
        }
        var onCheck = e.target && e.target.closest && e.target.closest('[data-ws-check]');
        // The harvest pile is a control inside the tile, so it claims the click
        // outright: clicking it must open the pile, never select the workspace
        // underneath it (city-economy FR37).
        var onPile = e.target && e.target.closest && e.target.closest('[data-harvest-pile]');
        // A blocked agent's bubble is the other control a tile can carry: it
        // opens the task that is waiting on the user (task-run-show FR27).
        var onBlocked =
          e.target && e.target.closest && e.target.closest('[data-activity-open-task]');
        if (isTile && onBlocked) {
          e.preventDefault();
          e.stopPropagation();
          openActivityTask(onBlocked);
          return;
        }
        if (isTile && onPile) {
          e.preventDefault();
          e.stopPropagation();
          openHarvestPopover(container, id, { origin: el, event: e, at: anchorForElement(onPile) });
          return;
        }
        if (isTile && (onCheck || e.metaKey || e.ctrlKey || e.shiftKey)) {
          e.preventDefault();
          toggleMulti(container, id);
          return;
        }
        if (!selectOnly && id && id === selectedId) {
          openWorkspace(id);
          return;
        }
        applySelection(container, workspaces, id, options);
      });
      // Keyboard equivalent of the modifier-click and the corner checkbox. The
      // checkbox itself stays tabindex="-1" — it lives inside the tile <button>,
      // and a focusable control nested in a control is invalid — so without this
      // handler the whole bulk bar was reachable by mouse only.
      if (isTile) {
        el.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
          if (!(e.metaKey || e.ctrlKey || e.shiftKey)) return;
          // Suppress the synthesized click so the tile does not also select.
          e.preventDefault();
          toggleMulti(container, el.getAttribute('data-ws-id'));
        });
        el.addEventListener('keydown', function (e) {
          var id = el.getAttribute('data-ws-id');
          if (!chatWork[id] || !['b', 'B'].includes(e.key) || e.ctrlKey || e.altKey || e.metaKey)
            return;
          e.preventDefault();
          window.OriChatDelegation?.openWork(id, el);
        });
        // Keyboard route to the harvest pile. The pile itself cannot be
        // focusable — it lives inside this <button> — so without a key of its
        // own the popover would be reachable by mouse only. H is announced in
        // the tile's own label whenever there is anything to harvest.
        el.addEventListener('keydown', function (e) {
          if (!e || (e.key !== 'h' && e.key !== 'H')) return;
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          var id = el.getAttribute('data-ws-id');
          if (
            !openHarvestPopover(container, id, { origin: el, event: e, at: anchorForElement(el) })
          ) {
            return;
          }
          e.preventDefault();
        });
      }
      if (!isTile) {
        // A collapsed district's pile holds its hidden buildings' results, and
        // H reaches it from the district's own control (task-run-show FR59).
        el.addEventListener('keydown', function (e) {
          if (!e || (e.key !== 'h' && e.key !== 'H')) return;
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          var groupId = el.getAttribute('data-ws-id');
          if (
            !openHarvestPopover(container, groupId, {
              origin: el,
              event: e,
              at: anchorForElement(el)
            })
          ) {
            return;
          }
          e.preventDefault();
        });
      }
      if (selectOnly) {
        // A <button> fires click on BOTH Enter (keydown) and Space (keyup), so
        // the click handler above already gives Space its select-only meaning.
        // Enter is intercepted here and turned into the explicit open, with the
        // default suppressed so it does not also fire a selecting click.
        el.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter') return;
          // A modified Enter is a multi-select toggle, handled above.
          if (e.metaKey || e.ctrlKey || e.shiftKey) return;
          e.preventDefault();
          var id = el.getAttribute('data-ws-id');
          if (!id) return;
          if (options && typeof options.onOpen === 'function') {
            options.onOpen(id);
            return;
          }
          openWorkspace(id);
        });
        // A group page has no rail to preview a selection in, so a member is
        // also opened the direct way: double-clicking its building. A group
        // inside the page's group opens the same way from its name.
        if (scopeGroupId) {
          el.addEventListener('dblclick', function () {
            openThroughHost(el.getAttribute('data-ws-id'), options);
          });
        }
        return;
      }
      el.addEventListener('dblclick', function () {
        openWorkspace(el.getAttribute('data-ws-id'));
      });
    });
  }

  // ---------- viewport navigation ----------

  // announce speaks through the map's shared live region. It never moves focus:
  // a user in the middle of a gesture must not be yanked somewhere else to be
  // told what just happened (FR-116).
  function announce(container, message) {
    if (!container || typeof container.querySelector !== 'function') return;
    var region = container.querySelector('[data-map-live]');
    if (region) region.textContent = message;
  }

  // ---------- live activity: the task-run show (tasks/prd-task-run-show.md §4.3) ----------
  //
  // This replaces the old rule written above structSVG, that a building never
  // changes with activity. The honesty that rule protected is kept a different
  // way: a building is lit ONLY while the shared activity feed — a live stream
  // of real server events — says something is running in it (FR15). With no
  // feed nothing is lit and the text flag falls back to the listing (FR16).
  //
  // Everything here patches the affected tile in place, the way
  // ensureSetupStatus patches one overview row in, and never re-renders the map:
  // a re-render would drop hover, drag, and an open menu (FR21). Nothing here
  // moves the camera (FR22). The markup it adds is removed again when the
  // building goes quiet, so an idle map is exactly the map it was before.

  // A bubble line stays at least this long; lines that arrive meanwhile are not
  // queued — only the latest one is shown next (FR18).
  var ACTIVITY_DWELL_MS = 2500;
  // How long "Done." or "This one didn't work out." stays before the bubble
  // leaves (FR28).
  var ACTIVITY_FINISH_MS = 2000;
  // Below this zoom only the lamp shows; the bubble would be unreadable (FR19).
  var ACTIVITY_BUBBLE_MIN_ZOOM = 0.6;
  // At most one announcement per workspace in this window (FR57).
  var ACTIVITY_ANNOUNCE_GAP_MS = 10000;

  var activityRelease = null;
  var activityConnected = false;
  // The feed's latest view of each workspace that has something running.
  var activityViews = Object.create(null);
  // Per drawn target (a tile, a collapsed district, or a group map's unit): the
  // line its bubble is showing and the dwell bookkeeping behind it.
  var activityBubbles = Object.create(null);
  var activityAnnouncedAt = Object.create(null);
  var activityClock = function () {
    return Date.now();
  };

  function activityFeed() {
    var feed = window.OriMapActivityFeed;
    return feed && typeof feed.subscribe === 'function' ? feed : null;
  }

  function activityLineFor(event) {
    var lines = window.OriActivityBubbleLines;
    return lines && typeof lines.lineFor === 'function' ? lines.lineFor(event) : '';
  }

  function activityContainer() {
    return (lastMount && lastMount.container) || null;
  }

  function activityWorkspaces() {
    var all = (lastMount && lastMount.state && lastMount.state.workspaces) || [];
    return scopeGroupId ? scopeWorkspacesToGroup(all, scopeGroupId) : all;
  }

  function activityTime(value) {
    var at = Date.parse(String(value || ''));
    return isFinite(at) ? at : 0;
  }

  function isSafeSelectorValue(value) {
    return typeof value === 'string' && value !== '' && !/["\\\n]/.test(value);
  }

  function connectActivityFeed() {
    if (activityRelease) return;
    var feed = activityFeed();
    if (!feed) return;
    activityRelease = feed.subscribe({
      onChange: handleActivityChange,
      onConnection: handleActivityConnection
    });
  }

  function clearActivityBubble(key) {
    var state = activityBubbles[key];
    if (!state) return;
    if (state.dwellTimer) clearTimeout(state.dwellTimer);
    if (state.leaveTimer) clearTimeout(state.leaveTimer);
    delete activityBubbles[key];
  }

  function disconnectActivityFeed() {
    var release = activityRelease;
    activityRelease = null;
    Object.keys(activityBubbles).forEach(clearActivityBubble);
    activityViews = Object.create(null);
    activityAnnouncedAt = Object.create(null);
    activityConnected = false;
    if (release) release();
  }

  /**
   * Which drawn thing shows a workspace's activity: its own tile; or, when it
   * sits inside a collapsed district, that district (FR20); or, for a group,
   * its district. Null when nothing on this map stands for it.
   */
  function activityTargetFor(workspaceId) {
    if (!visibleLayout) return null;
    var id = String(workspaceId || '');
    var i;
    var nodes = visibleLayout.nodes || [];
    for (i = 0; i < nodes.length; i++) {
      if (nodes[i].id === id) return { key: 'ws:' + id, kind: 'tile', id: id };
    }
    var hidden = visibleLayout.hiddenNodes || [];
    for (i = 0; i < hidden.length; i++) {
      if (hidden[i].id === id) {
        return hidden[i].groupId
          ? { key: 'group:' + hidden[i].groupId, kind: 'district', id: hidden[i].groupId }
          : null;
      }
    }
    var workspaces = activityWorkspaces();
    var cursor = findWs(workspaces, id);
    for (var guard = 0; cursor && guard < 64; guard++) {
      if (scopeGroupId && cursor.id === scopeGroupId) return null;
      if (renderedDistrict(cursor.id)) {
        return { key: 'group:' + cursor.id, kind: 'district', id: cursor.id };
      }
      cursor = cursor.parent_id ? findWs(workspaces, cursor.parent_id) : null;
    }
    return null;
  }

  // On a group's own map its agents stand on the ground, so an activity also
  // lights the unit whose agent is doing the work (FR23).
  function activityUnitTargetsFor(agentName) {
    if (!scopeGroupId || !visibleLayout || !agentName) return [];
    return (visibleLayout.units || [])
      .filter(function (record) {
        return record.unit && record.unit.name === agentName;
      })
      .map(function (record) {
        return { key: 'unit:' + record.id, kind: 'unit', id: record.id, agent: agentName };
      });
  }

  function activityInScope(workspaceId) {
    return !!findWs(activityWorkspaces(), workspaceId);
  }

  /** Everything the feed says is running under one target, newest first. */
  function aggregateActivity(target) {
    var agg = { count: 0, latest: null, blocked: false, agents: [] };
    if (!activityConnected || !target) return agg;
    Object.keys(activityViews).forEach(function (workspaceId) {
      var view = activityViews[workspaceId];
      if (!view || !view.running || !view.running.length) return;
      var running = view.running;
      if (target.kind === 'unit') {
        if (!activityInScope(workspaceId)) return;
        running = running.filter(function (activity) {
          return activity.agent_name === target.agent;
        });
      } else {
        var own = activityTargetFor(workspaceId);
        if (!own || own.key !== target.key) return;
      }
      running.forEach(function (activity) {
        agg.count += 1;
        if (!agg.latest || activityTime(activity.at) > activityTime(agg.latest.at)) {
          agg.latest = activity;
        }
        if (activity.blocked) agg.blocked = true;
        if (activity.agent_name && agg.agents.indexOf(activity.agent_name) === -1) {
          agg.agents.push(activity.agent_name);
        }
      });
    });
    return agg;
  }

  function bubbleStateFor(key) {
    if (!activityBubbles[key]) {
      activityBubbles[key] = {
        line: '',
        agent: '',
        blocked: false,
        finishing: false,
        taskId: '',
        workspaceId: '',
        shownAt: 0,
        pending: null,
        dwellTimer: null,
        leaveTimer: null
      };
    }
    return activityBubbles[key];
  }

  function showBubbleLine(target, next) {
    var state = bubbleStateFor(target.key);
    if (state.leaveTimer) {
      clearTimeout(state.leaveTimer);
      state.leaveTimer = null;
    }
    state.line = next.line;
    state.agent = next.agent || '';
    state.blocked = !!next.blocked;
    state.finishing = !!next.finishing;
    state.taskId = next.taskId || '';
    state.workspaceId = next.workspaceId || '';
    state.shownAt = activityClock();
    if (!state.finishing) return;
    state.leaveTimer = setTimeout(function () {
      state.leaveTimer = null;
      if (activityBubbles[target.key] !== state || state.pending) return;
      if (aggregateActivity(target).count > 0) {
        state.finishing = false;
        state.line = '';
        syncBubbleToActivity(target);
      } else {
        clearActivityBubble(target.key);
      }
      paintActivityTarget(activityContainer(), target);
    }, ACTIVITY_FINISH_MS);
  }

  // Latest wins: a line offered during another line's dwell replaces whatever
  // was waiting, and shows when the dwell ends (FR18).
  function offerBubbleLine(target, next) {
    var state = bubbleStateFor(target.key);
    var wait = state.line ? state.shownAt + ACTIVITY_DWELL_MS - activityClock() : 0;
    if (wait <= 0) {
      state.pending = null;
      showBubbleLine(target, next);
      return;
    }
    state.pending = next;
    if (state.dwellTimer) return;
    state.dwellTimer = setTimeout(function () {
      state.dwellTimer = null;
      var pending = state.pending;
      state.pending = null;
      if (!pending || activityBubbles[target.key] !== state) return;
      showBubbleLine(target, pending);
      paintActivityTarget(activityContainer(), target);
    }, wait);
  }

  function lineForRunning(activity) {
    if (!activity) return '';
    if (activity.blocked) return activityLineFor({ kind: activity.kind, phase: 'blocked' });
    var stepLine = activity.step
      ? activityLineFor({ kind: activity.kind, phase: 'step', step: activity.step })
      : '';
    return stepLine || activityLineFor({ kind: activity.kind, phase: 'started' });
  }

  // A view that came from a snapshot or a reconnect says how things ARE, not
  // what just happened: the bubble shows the newest running step straight away,
  // or leaves when nothing runs here any more.
  function syncBubbleToActivity(target) {
    var agg = aggregateActivity(target);
    var state = activityBubbles[target.key];
    if (!agg.count) {
      if (state && state.finishing && activityConnected) return;
      clearActivityBubble(target.key);
      return;
    }
    if (state && state.line && !state.finishing) return;
    var line = lineForRunning(agg.latest);
    if (!line) return;
    showBubbleLine(target, {
      line: line,
      agent: agg.latest.agent_name,
      blocked: agg.latest.blocked,
      taskId: agg.latest.task_id,
      workspaceId: agg.latest.workspace_id
    });
  }

  function offerActivityEvent(target, event) {
    var line = activityLineFor(event);
    var next = {
      line: line,
      agent: event.agent_name || '',
      blocked: event.phase === 'blocked',
      taskId: event.task_id || '',
      workspaceId: event.workspace_id || '',
      finishing: false
    };
    if (event.phase === 'finished' && !aggregateActivity(target).count) {
      if (!line) {
        // A run that went silent, was cancelled, or was deleted: the building
        // goes dark without claiming any result (FR6).
        clearActivityBubble(target.key);
        return;
      }
      next.finishing = true;
      offerBubbleLine(target, next);
      return;
    }
    if (!line) {
      // Nothing new to say (a tool call that worked); keep the current line,
      // or pick one up if this target had none yet.
      var state = activityBubbles[target.key];
      if (!state || !state.line || state.finishing) syncBubbleToActivity(target);
      return;
    }
    offerBubbleLine(target, next);
  }

  function activityWorkspaceName(workspaceId) {
    var ws = findWs(activityWorkspaces(), workspaceId);
    return ws ? String(ws.name || 'Workspace') : '';
  }

  // Polite and sparse: starts, needs-input, and runs that did not finish, at
  // most once per workspace per ten seconds. Steps are never announced (FR57).
  function announceActivity(container, workspaceId, event) {
    var name = activityWorkspaceName(workspaceId);
    if (!name || !event) return;
    var message = '';
    if (event.phase === 'started') message = name + ' started working';
    else if (event.phase === 'parcel') message = 'Result ready in ' + name;
    else if (event.phase === 'blocked') message = name + ' needs your input';
    else if (
      event.phase === 'finished' &&
      (event.outcome === 'failed' || event.outcome === 'timeout')
    ) {
      message = 'A run in ' + name + ' did not finish';
    }
    if (!message) return;
    var now = activityClock();
    var last = activityAnnouncedAt[workspaceId];
    if (typeof last === 'number' && now - last < ACTIVITY_ANNOUNCE_GAP_MS) return;
    activityAnnouncedAt[workspaceId] = now;
    announce(container, message);
  }

  function handleActivityConnection(connected) {
    activityConnected = !!connected;
    if (!activityConnected) {
      // A dropped feed lights nothing (FR15, FR65).
      Object.keys(activityBubbles).forEach(clearActivityBubble);
    }
    paintAllActivity(activityContainer(), true);
  }

  function handleActivityChange(workspaceId, view) {
    var id = String(workspaceId || '');
    if (!id) return;
    var hasRunning = !!(view && view.running && view.running.length);
    var hasParcels = !!(view && view.parcels && view.parcels.length);
    if (hasRunning || hasParcels) activityViews[id] = view;
    else delete activityViews[id];
    var event = (view && view.lastEvent) || null;
    // Any sign of life from a task given on the map ends its start watch, even
    // when the map itself is not on screen to show it.
    if (event && event.task_id) clearTaskStartWatch(event.task_id);
    if (hasRunning) {
      view.running.forEach(function (run) {
        if (run && run.task_id) clearTaskStartWatch(run.task_id);
      });
    }
    var container = activityContainer();
    if (!container || !visibleLayout) return;
    if (event && (event.phase === 'parcel' || event.phase === 'parcel_opened')) {
      handleParcelEvent(container, id, event);
      return;
    }
    var targets = [];
    var own = activityTargetFor(id);
    if (own) targets.push(own);
    if (activityInScope(id)) {
      var agent = event ? event.agent_name : '';
      if (event) {
        targets = targets.concat(activityUnitTargetsFor(agent));
      } else {
        (visibleLayout.units || []).forEach(function (record) {
          if (scopeGroupId && record.unit) {
            targets.push({
              key: 'unit:' + record.id,
              kind: 'unit',
              id: record.id,
              agent: record.unit.name
            });
          }
        });
      }
    }
    if (event && activityInScope(id)) announceActivity(container, id, event);
    targets.forEach(function (target) {
      if (event) offerActivityEvent(target, event);
      else syncBubbleToActivity(target);
      paintActivityTarget(container, target);
    });
  }

  // ---------- parcels: the pile, landing, and the result card (task-run-show §4.7) ----------

  // Parcels that arrived while their building was still saying "Done." They
  // land when the bubble leaves, so the order on screen is the run finishing,
  // then its result arriving (FR28, FR46).
  var parcelsLanding = Object.create(null);
  var cardHost = null;
  var PARCEL_LANDING_MS = 1200;

  // Which drawn pile a workspace's parcels belong to, by the same rule the
  // lamp uses: its own tile, or the collapsed district hiding it (FR20).
  function pileTargetFor(targetId) {
    var id = String(targetId || '');
    if (!visibleLayout || !id) return null;
    var visible = (visibleLayout.nodes || []).some(function (node) {
      return node.id === id;
    });
    if (visible) return { key: 'ws:' + id, kind: 'tile', id: id };
    if (renderedDistrict(id)) return { key: 'group:' + id, kind: 'district', id: id };
    return null;
  }

  // The workspaces whose Farm runs share a pile: the tile's own, or every
  // building a collapsed district is hiding.
  function pileMembers(targetId) {
    var id = String(targetId || '');
    var members = [id];
    if (visibleLayout && renderedDistrict(id)) {
      (visibleLayout.hiddenNodes || []).forEach(function (node) {
        if (nodeInDistrict(node, id, visibleLayout)) members.push(node.id);
      });
    }
    return members;
  }

  /**
   * Is this building inside the district, directly or inside one of its
   * sub-districts? Membership stays the hierarchy's; this only answers what
   * a district's frame, collapse and movement carry with them.
   */
  function nodeInDistrict(node, groupId, layout) {
    if (!node || !groupId || !node.groupId) return false;
    if (node.groupId === groupId) return true;
    var world = layout || visibleLayout;
    var parent = '';
    ((world && world.districts) || []).forEach(function (district) {
      if (district.id === node.groupId) parent = district.parentId || '';
    });
    if (!parent && world && world.hiddenDistricts) {
      world.hiddenDistricts.forEach(function (district) {
        if (district.id === node.groupId) parent = district.parentId || '';
      });
    }
    return parent === groupId;
  }

  function pileParcels(targetId) {
    var pile = pileTargetFor(targetId);
    if (!pile) return [];
    var parcels = [];
    Object.keys(activityViews).forEach(function (workspaceId) {
      var view = activityViews[workspaceId];
      if (!view || !view.parcels || !view.parcels.length) return;
      var target = activityTargetFor(workspaceId);
      if (!target || target.key !== pile.key) return;
      view.parcels.forEach(function (parcel) {
        if (!parcelsLanding[parcel.id]) parcels.push(parcel);
      });
    });
    parcels.sort(function (a, b) {
      return activityTime(b.produced_at) - activityTime(a.produced_at);
    });
    return parcels;
  }

  function farmWorkspace(farms, taskId, fallback) {
    for (var i = 0; i < farms.length; i++) {
      if (farms[i] && farms[i].task_id === taskId && farms[i].workspace_id) {
        return farms[i].workspace_id;
      }
    }
    return fallback;
  }

  function pileText(count) {
    return count > 9 ? '9+' : '+' + count;
  }

  /**
   * One pile per building: pending Farm runs plus unopened parcels (FR43). The
   * pile economyBadgesHTML drew is reused and only rewritten while parcels are
   * in it, so a building with no parcels keeps exactly the pile it had.
   */
  function paintParcelPile(container, target, options) {
    if (!target || target.kind === 'unit') return;
    var el = activityElement(container, target);
    if (!el || typeof el.querySelector !== 'function') return;
    var parcels = pileParcels(target.id);
    var pending = 0;
    pileMembers(target.id).forEach(function (memberId) {
      pending += economyTileView(memberId).pending;
    });
    var pile = el.querySelector('[data-harvest-pile]');
    var patched = !!(pile && pile.hasAttribute && pile.hasAttribute('data-pile-parcels'));

    if (!parcels.length) {
      if (!patched) return;
      if (target.kind === 'tile' && pending > 0) {
        pile.removeAttribute('data-pile-parcels');
        pile.textContent = '+' + pending;
        pile.setAttribute(
          'aria-label',
          pending + (pending === 1 ? ' run to harvest' : ' runs to harvest')
        );
        pile.setAttribute('title', 'Ready to harvest — click to see which Farms');
      } else if (pile.parentNode) {
        pile.parentNode.removeChild(pile);
      }
      return;
    }

    if (!pile) {
      if (!canBuildElements()) return;
      pile = activitySpan(
        'ws-map-tile-harvest' + (target.kind === 'district' ? ' ws-map-district-pile' : '')
      );
      pile.setAttribute('data-harvest-pile', '');
      pile.setAttribute('role', 'button');
      pile.setAttribute('tabindex', '-1');
      if (target.kind === 'district') {
        // A district is not a button, so its pile claims its own click.
        pile.addEventListener('click', function (event) {
          if (event && event.preventDefault) event.preventDefault();
          if (event && event.stopPropagation) event.stopPropagation();
          var tag = el.querySelector('.ws-map-district-tag');
          openHarvestPopover(container, target.id, {
            origin: tag || null,
            event: event,
            at: anchorForElement(pile)
          });
        });
      }
      el.appendChild(pile);
    }
    var parts = [];
    if (pending > 0) parts.push(pending + (pending === 1 ? ' run to harvest' : ' runs to harvest'));
    parts.push(parcels.length + (parcels.length === 1 ? ' result waiting' : ' results waiting'));
    pile.setAttribute('data-pile-parcels', String(parcels.length));
    pile.textContent = pileText(pending + parcels.length);
    pile.setAttribute('aria-label', parts.join(', '));
    pile.setAttribute('title', 'Deliveries — click to see them');
    if (options && options.landing && pile.classList) {
      pile.classList.remove('is-landing');
      pile.classList.add('is-landing');
      setTimeout(function () {
        if (pile.classList) pile.classList.remove('is-landing');
      }, PARCEL_LANDING_MS);
    }
  }

  function landParcel(container, workspaceId, target, parcel) {
    delete parcelsLanding[parcel.id];
    paintParcelPile(container, target, { landing: true });
    if (target.kind === 'tile') {
      paintActivityTarget(container, target);
    }
    announceActivity(container, workspaceId, { phase: 'parcel' });
  }

  function handleParcelEvent(container, workspaceId, event) {
    var target = activityTargetFor(workspaceId);
    var parcel = event.parcel || {};
    if (!target) return;
    if (event.phase === 'parcel_opened') {
      delete parcelsLanding[parcel.id];
      paintParcelPile(container, target);
      if (target.kind === 'tile') paintActivityTarget(container, target);
      return;
    }
    var bubble = activityBubbles[target.key];
    var finishingShown = !!(bubble && bubble.finishing && bubble.line);
    var finishingQueued = !!(bubble && bubble.pending && bubble.pending.finishing);
    if (finishingShown || finishingQueued) {
      // "Done." is on screen or still waiting out the previous line's dwell.
      // Either way the parcel lands when that bubble leaves, and at the latest
      // once both waits have passed.
      parcelsLanding[parcel.id] = true;
      var remainingDwell = finishingQueued
        ? Math.max(0, bubble.shownAt + ACTIVITY_DWELL_MS - activityClock())
        : 0;
      var remainingFinish = finishingShown
        ? Math.max(0, bubble.shownAt + ACTIVITY_FINISH_MS - activityClock())
        : ACTIVITY_FINISH_MS;
      setTimeout(function () {
        if (!parcelsLanding[parcel.id]) return;
        var liveContainer = activityContainer();
        if (!liveContainer) {
          delete parcelsLanding[parcel.id];
          return;
        }
        landParcel(liveContainer, workspaceId, activityTargetFor(workspaceId) || target, parcel);
      }, remainingDwell + remainingFinish);
      return;
    }
    landParcel(container, workspaceId, target, parcel);
  }

  // The card lives outside the map's markup, placed over the map viewport, so a
  // re-mount of the map (a workspace refresh) never closes it under the user.
  function ensureCardHost(container) {
    if (!canBuildElements() || !document.body) return null;
    if (!cardHost || cardHost.isConnected === false) {
      cardHost = document.createElement('div');
      cardHost.className = 'ws-map-card-host';
      cardHost.setAttribute('data-ws-map-card-host', '');
      document.body.appendChild(cardHost);
    }
    var canvas = container.querySelector('.ws-map-canvas');
    var rect =
      canvas && typeof canvas.getBoundingClientRect === 'function'
        ? canvas.getBoundingClientRect()
        : null;
    if (rect && cardHost.style) {
      cardHost.style.left = rect.left + 'px';
      cardHost.style.top = rect.top + 'px';
      cardHost.style.width = rect.width + 'px';
      cardHost.style.height = rect.height + 'px';
    }
    return cardHost;
  }

  function closeParcelCard() {
    var cards = window.OriResultCard;
    if (cards && typeof cards.close === 'function') cards.close({ restoreFocus: false });
  }

  // ---------- give a task from the map (task-run-show §4.8) ----------

  // A building with no Commander can still take work: nobody chosen means the
  // Backlog (PRD 760 FR-13).
  function giveTaskMenuItem() {
    var item = { label: 'Give work…', action: 'give-task' };
    if (isMapReadOnly()) {
      item.disabled = true;
      item.hint = 'The map is read-only right now';
    }
    return item;
  }

  // If a started task has not said so within this long, the user is told it
  // was created but has not started — never shown a building that is not lit
  // (FR52).
  var TASK_START_GRACE_MS = 5000;
  var taskStartWatches = Object.create(null);

  // Give work from a building: the Commander is preselected, because that is who
  // the door implies (PRD 760 FR-15). A started ticket is watched so the user is
  // told if the building never lights (FR52).
  function openGiveWorkFromMap(context) {
    var ws = context.ws || findWs(activityWorkspaces(), context.id);
    var giveWork = window.OriGiveWork;
    if (!ws || !giveWork || typeof giveWork.open !== 'function') return false;
    var name = ws.name || 'this workspace';
    giveWork.open({
      workspaceId: ws.id,
      workspaceName: name,
      agents: ws.agents,
      assignee: String(ws.entry_agent_name || '').trim(),
      trigger: context.element || null,
      onSaved: function (ticket) {
        if (ticket && ticket.start && ticket.start.started) watchTaskStart(ws.id, name, ticket);
      }
    });
    return true;
  }

  function taskToast(kind, message, options) {
    var toast = window.Toast;
    if (toast && typeof toast[kind] === 'function') toast[kind](message, options || {});
  }

  function watchTaskStart(workspaceId, name, task) {
    var taskId = String((task && task.id) || '');
    if (!taskId) return;
    if (taskStartWatches[taskId]) clearTimeout(taskStartWatches[taskId]);
    taskStartWatches[taskId] = setTimeout(function () {
      delete taskStartWatches[taskId];
      taskToast('info', 'Ticket created. It has not started yet.', {
        title: name,
        // Long enough to reach the link; the default is gone in five seconds.
        duration: 10000,
        action: {
          label: 'Open ticket',
          onClick: function () {
            openWorkspace(workspaceId, { taskId: taskId });
          }
        }
      });
    }, TASK_START_GRACE_MS);
  }

  function clearTaskStartWatch(taskId) {
    var id = String(taskId || '');
    if (!id || !taskStartWatches[id]) return;
    clearTimeout(taskStartWatches[id]);
    delete taskStartWatches[id];
  }

  function clearAllTaskStartWatches() {
    Object.keys(taskStartWatches).forEach(clearTaskStartWatch);
  }

  /** Open one parcel into the result card (FR44, FR47). */
  // Where a card's primary action goes (FR44): a task's result, the Daily Brief
  // station in My HQ (where a brief is read).
  function followParcel(parcel) {
    if (!parcel || !parcel.workspace_id) return;
    if (parcel.kind === 'task' && parcel.ref_id) {
      openWorkspace(parcel.workspace_id, { taskResultId: parcel.ref_id });
    } else if (parcel.kind === 'daily_brief') {
      openWorkspace(parcel.workspace_id, { station: 'daily-brief' });
    }
  }

  function openParcelCard(container, parcel, origin) {
    var cards = window.OriResultCard;
    if (!cards || typeof cards.open !== 'function' || !parcel || !parcel.id) return false;
    var host = ensureCardHost(container);
    if (!host) return false;
    var workspaces = (lastMount && lastMount.state && lastMount.state.workspaces) || [];
    var ws = findWs(workspaces, parcel.workspace_id);
    cards.open({
      host: host,
      parcelId: parcel.id,
      origin: origin,
      workspaceName: ws ? ws.name : '',
      avatarHTML: activityAvatarHTML,
      onPrimary: function (payload) {
        followParcel(payload && payload.parcel);
      },
      onError: function () {
        announce(container, 'That result could not be opened. It is still in its workspace.');
      }
    });
    return true;
  }

  function activityElement(container, target) {
    if (!container || typeof container.querySelector !== 'function') return null;
    if (!isSafeSelectorValue(target.id)) return null;
    if (target.kind === 'tile') {
      return container.querySelector('.ws-map-tile[data-ws-id="' + target.id + '"]');
    }
    if (target.kind === 'district') {
      return container.querySelector('.ws-map-district[data-group-id="' + target.id + '"]');
    }
    return container.querySelector('.ws-map-unit[data-unit-id="' + target.id + '"]');
  }

  function activityAvatarHTML(name) {
    var avatars = window.AgentAvatar;
    if (avatars && typeof avatars.markup === 'function') {
      return avatars.markup({ name: name }, { size: 'sm', className: 'ws-map-activity-avatar' });
    }
    return avatarHTML(name, 'ws-map-activity-avatar');
  }

  function canBuildElements() {
    return (
      typeof document !== 'undefined' && document && typeof document.createElement === 'function'
    );
  }

  function activitySpan(className) {
    var span = document.createElement('span');
    span.className = className;
    return span;
  }

  function patchActivityBubble(overlay, state, agg) {
    var bubble = overlay.querySelector('[data-activity-bubble]');
    if (!state || !state.line) {
      if (bubble && bubble.parentNode) bubble.parentNode.removeChild(bubble);
      return;
    }
    var signature = [
      state.line,
      state.agent,
      state.blocked ? 'blocked' : '',
      state.finishing ? 'finishing' : '',
      agg.count,
      state.taskId
    ].join('|');
    if (bubble && bubble.getAttribute('data-activity-bubble') === signature) return;
    // A map refresh rebuilt the overlay around a line the user is already
    // reading; it comes back still rather than popping in again.
    var settled = !bubble && state.paintedSignature === signature;
    state.paintedSignature = signature;
    var fresh = activitySpan(
      'ws-map-activity-bubble cozy-frame' +
        (state.blocked ? ' is-blocked' : '') +
        (state.finishing ? ' is-finishing' : '') +
        (settled ? ' is-settled' : '')
    );
    fresh.setAttribute('data-activity-bubble', signature);
    if (state.blocked && state.taskId && state.workspaceId) {
      // The one bubble that is also a way in: it opens the task that is waiting
      // on the user (FR27). The tile's click handler routes it.
      fresh.setAttribute('data-activity-open-task', state.taskId);
      fresh.setAttribute('data-activity-workspace', state.workspaceId);
      fresh.setAttribute('title', 'Open this ticket');
    }
    if (state.agent) {
      var face = activitySpan('ws-map-activity-face');
      face.innerHTML = activityAvatarHTML(state.agent);
      fresh.appendChild(face);
    }
    var line = activitySpan('ws-map-activity-line');
    line.textContent = state.line;
    fresh.appendChild(line);
    if (agg.count > 1) {
      var more = activitySpan('ws-map-activity-more');
      more.textContent = '+' + (agg.count - 1);
      fresh.appendChild(more);
    }
    if (bubble && bubble.parentNode) bubble.parentNode.replaceChild(fresh, bubble);
    else overlay.appendChild(fresh);
  }

  function statusTitle(id, text) {
    return chatWork[id] ? text + ' · Open work from chat (B)' : text;
  }

  function patchTileStatus(el, workspaceId, agg, force) {
    if (!activityConnected && !force) return;
    var ws = findWs(activityWorkspaces(), workspaceId);
    if (!ws || typeof el.querySelector !== 'function') return;
    var activity = activityConnected
      ? { working: agg.count > 0, agents: agg.agents, parcels: pileParcels(workspaceId).length }
      : null;
    var working = activity ? activity.working : !!ws.active;
    var flag = el.querySelector('.ws-map-tile-flag');
    var led =
      flag && typeof flag.querySelector === 'function' ? flag.querySelector('.ws-map-led') : null;
    var agentLine = ws && ws.id ? folderAgentLines[ws.id] : '';
    var agentWorks = Boolean(ws && ws.id && folderAgentWorks(ws.id));
    if (agentWorks) working = true;
    if (el.classList) el.classList.toggle('is-agent-working', agentWorks);
    var statusText = agentLine || (working ? 'Working' : chatWork[workspaceId] || 'Idle');
    flag?.classList?.toggle('has-chat-work', Boolean(chatWork[workspaceId]));
    if (flag && led && led.classList && flag.lastChild) {
      led.classList.toggle('is-working', working);
      if (flag.lastChild !== led && flag.lastChild.textContent !== statusText) {
        flag.lastChild.textContent = statusText;
      }
      if (flag.getAttribute?.('title') !== statusTitle(workspaceId, statusText))
        flag.setAttribute('title', statusTitle(workspaceId, statusText));
    }
    var label = tileAccessibleName(
      ws,
      !!selectedId && ws.id === selectedId,
      activity,
      el.querySelector('.ws-map-home-pin')
    );
    if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label);
  }

  function paintActivityTarget(container, target, force) {
    if (!container || !target) return;
    var el = activityElement(container, target);
    if (!el || typeof el.querySelector !== 'function') return;
    var agg = aggregateActivity(target);
    var state = activityBubbles[target.key] || null;
    var lit = agg.count > 0;
    var overlay = el.querySelector('[data-map-activity]');
    if (!lit && !(state && state.line)) {
      if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (overlay && el.classList) el.classList.remove('has-activity');
    } else if (canBuildElements()) {
      if (!overlay) {
        overlay = activitySpan('ws-map-activity');
        overlay.setAttribute('data-map-activity', '');
        // Decorative for assistive technology: the tile's own accessible name
        // carries the same facts (FR58).
        overlay.setAttribute('aria-hidden', 'true');
        overlay.appendChild(activitySpan('ws-map-activity-glow'));
        overlay.appendChild(activitySpan('ws-map-activity-lamp'));
        if (target.kind === 'district') {
          // A collapsed district has no text flag of its own, and the glow must
          // never be the only signal (FR16, FR60).
          var flag = activitySpan('ws-map-activity-flag');
          flag.textContent = 'Working';
          overlay.appendChild(flag);
        }
        el.appendChild(overlay);
      }
      if (el.classList) el.classList.add('has-activity');
      if (overlay.classList) overlay.classList.toggle('is-lit', lit);
      patchActivityBubble(overlay, state, agg);
    }
    if (target.kind === 'tile') patchTileStatus(el, target.id, agg, force);
    paintParcelPile(container, target);
  }

  /**
   * Repaint every drawn target from the feed's current state. Runs after each
   * mount (which rebuilt the tiles from the listing) and on every connection
   * change. `force` restores the listing's text flags after a disconnect.
   */
  function paintAllActivity(container, force) {
    if (!container || typeof container.querySelectorAll !== 'function' || !visibleLayout) return;
    if (!activityConnected && !force) return;
    var painted = Object.create(null);
    function paint(target) {
      if (!target || painted[target.key]) return;
      painted[target.key] = true;
      syncBubbleToActivity(target);
      paintActivityTarget(container, target, force);
    }
    (visibleLayout.nodes || []).forEach(function (node) {
      paint({ key: 'ws:' + node.id, kind: 'tile', id: node.id });
    });
    (visibleLayout.districts || []).forEach(function (district) {
      if (scopeGroupId && district.id === scopeGroupId) return;
      paint({ key: 'group:' + district.id, kind: 'district', id: district.id });
    });
    if (scopeGroupId) {
      (visibleLayout.units || []).forEach(function (record) {
        if (!record.unit) return;
        paint({ key: 'unit:' + record.id, kind: 'unit', id: record.id, agent: record.unit.name });
      });
    }
  }

  // The canvas tells CSS the zoom, so the bubble can keep a readable size and
  // hide below the threshold without the map re-rendering (FR19).
  function applyActivityZoom(canvas) {
    if (!canvas) return;
    if (canvas.classList && typeof canvas.classList.toggle === 'function') {
      canvas.classList.toggle('is-activity-far', camera.zoom < ACTIVITY_BUBBLE_MIN_ZOOM);
    }
    if (canvas.style && typeof canvas.style.setProperty === 'function') {
      canvas.style.setProperty('--ws-map-zoom', String(camera.zoom));
    }
  }

  // A blocked bubble opens the task that is waiting on the user (FR27).
  function openActivityTask(bubble) {
    var taskId = bubble.getAttribute('data-activity-open-task') || '';
    var workspaceId = bubble.getAttribute('data-activity-workspace') || '';
    if (!taskId || !workspaceId) return false;
    openWorkspace(workspaceId, { blockedTaskId: taskId });
    return true;
  }

  function updateMoveControl(container) {
    if (!container || typeof container.querySelector !== 'function') return;
    var toggle = container.querySelector('[data-map-drag]');
    var writable = layoutState.status === 'ready';
    if (toggle) {
      toggle.disabled = !writable;
      if (toggle.setAttribute) {
        toggle.setAttribute('aria-pressed', moveModeEnabled ? 'true' : 'false');
      }
      toggle.textContent = 'Move: ' + (moveModeEnabled ? 'on' : 'off');
    }
    // Home's Arrange trigger carries the Move state too, so turning Move on and
    // closing Arrange never leaves an invisible mode behind (text, not colour).
    if (homeDockMode()) {
      var arrange = container.querySelector('[data-map-arrange]');
      if (arrange && arrange.setAttribute) {
        arrange.setAttribute('data-move', moveModeEnabled ? 'on' : 'off');
      }
      var arrangeState = container.querySelector('[data-map-arrange-state]');
      if (arrangeState) arrangeState.hidden = !moveModeEnabled;
    }
    var available = writable && moveModeEnabled;
    var canvas = container.querySelector('[data-ws-map-viewport]');
    if (canvas && canvas.classList) {
      canvas.classList.toggle('is-drag-enabled', available);
    }
    if (typeof container.querySelectorAll === 'function') {
      var handles = container.querySelectorAll('[data-group-drag]');
      Array.prototype.forEach.call(handles, function (handle) {
        handle.disabled = !available;
        if (handle.setAttribute) handle.setAttribute('aria-disabled', available ? 'false' : 'true');
      });
    }
  }

  /**
   * Cancel pointer-only translations without saving.
   *
   * A mode switch or redraw can destroy the elements that own pointer capture.
   * Restore previews and release capture first, so no stale drag object can
   * write through a later event from detached DOM (#374 AR5).
   */
  function cancelPointerTranslations(container) {
    var tileState = dragState;
    dragState = null;
    if (tileState) {
      var tile = tileState.el;
      if (
        tile &&
        tile.releasePointerCapture &&
        tile.hasPointerCapture &&
        tile.hasPointerCapture(tileState.pointerId)
      ) {
        tile.releasePointerCapture(tileState.pointerId);
      }
      if (tile && tile.classList) {
        tile.classList.remove('is-dragging');
        tile.classList.remove('is-blocked');
        tile.classList.remove('is-leaving');
      }
      if (tileState.moved && tile) placeElement(tile, tileState.origin);
    }

    var districtState = clusterDrag;
    clusterDrag = null;
    if (districtState) {
      var handle = districtState.handle;
      if (
        handle &&
        handle.releasePointerCapture &&
        handle.hasPointerCapture &&
        handle.hasPointerCapture(districtState.pointerId)
      ) {
        handle.releasePointerCapture(districtState.pointerId);
      }
      if (districtState.districtEl && districtState.districtEl.classList) {
        districtState.districtEl.classList.remove('is-dragging');
      }
      setClusterBlocked(districtState, false);
      if (districtState.moved) restoreCluster(districtState);
    }

    suppressClickFor = null;
    markDropTarget(container, '');
    markLeaveSource(container, '');
    setDragReadout(container, null);
  }

  function setMoveMode(container, enabled) {
    var next = !!enabled;
    if (next === moveModeEnabled) {
      updateMoveControl(container);
      return;
    }
    moveModeEnabled = next;
    if (!next) {
      cancelPointerTranslations(container);
      endKeyboardMove(container, false);
    }
    // Moving uses real addresses and all the buildings, including unpinned
    // members. Return to the projection immediately when editing ends.
    if (homeDockMode() && (previewCamera || lastMount?.state.workspaces?.some(baseDistrict))) {
      if (next) previewCamera = { ...camera };
      else moveUnfold.clear();
      settleLayout();
      if (next) fitAll(container);
      else if (previewCamera) {
        setCamera(previewCamera, container, { persist: false });
        previewCamera = null;
      }
    }
    updateMoveControl(container);
    announce(
      container,
      next
        ? 'Move mode enabled. Drag a workspace or district, or use arrow keys with a selection.'
        : 'Move mode disabled. Workspace and district positions are locked.'
    );
  }

  function bindMoveControl(container) {
    var toggle = container.querySelector('[data-map-drag]');
    if (toggle && typeof toggle.addEventListener === 'function') {
      toggle.addEventListener('click', function () {
        if (layoutState.status !== 'ready') return;
        var next = !moveModeEnabled;
        setMoveMode(container, next);
        // The former keyboard-only Move action focused the canvas. Preserve
        // that direct path when the unified mode is enabled: the first arrow
        // begins moving the current selection instead of panning the camera.
        if (next) {
          var canvas = container.querySelector('[data-ws-map-viewport]');
          if (canvas && canvas.focus) canvas.focus();
        }
      });
    }
    updateMoveControl(container);
  }

  // isInteractiveTarget guards empty-space panning. A gesture that starts on a
  // building, a group label, a checkbox, a control, or a link belongs to that
  // element, not to the camera (FR-34).
  function isInteractiveTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return !!target.closest(
      '.ws-map-tile, .ws-map-district-tag, .ws-map-district-handle, .ws-map-pad, .ws-map-controls, .ws-map-actions, .ws-map-control-dock, .ws-map-dock-panel, .ws-map-build, button, a, input, select, textarea, [data-ws-check], [role="checkbox"], [data-harvest-pile]'
    );
  }

  function pointerPosition(canvas, event) {
    if (canvas && typeof canvas.getBoundingClientRect === 'function') {
      var rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }
    return { x: event.clientX || 0, y: event.clientY || 0 };
  }

  /**
   * Empty-space panning.
   *
   * A press only becomes a pan once it has travelled past a small threshold, so
   * an ordinary click on the background still reads as a click (FR-33). Pointer
   * capture keeps the gesture alive when the pointer outruns the canvas, and
   * every exit — up, cancel, blur, unmount — releases it, so the map can never
   * be left stuck in a drag the user already finished (FR-35).
   */
  function bindViewportPan(container) {
    var canvas = container.querySelector('[data-ws-map-viewport]');
    if (!canvas || typeof canvas.addEventListener !== 'function') return;

    var pan = null;

    function stop() {
      if (!pan) return;
      if (
        canvas.releasePointerCapture &&
        canvas.hasPointerCapture &&
        canvas.hasPointerCapture(pan.pointerId)
      ) {
        canvas.releasePointerCapture(pan.pointerId);
      }
      if (canvas.classList) canvas.classList.remove('is-panning');
      pan = null;
    }

    canvas.addEventListener('pointerdown', function (event) {
      if (placementSession && placementSession.container === container) return;
      if (event.button != null && event.button !== 0) return;
      if (isInteractiveTarget(event.target)) return;
      var start = pointerPosition(canvas, event);
      pan = {
        pointerId: event.pointerId,
        startX: start.x,
        startY: start.y,
        centerX: camera.centerX,
        centerY: camera.centerY,
        moved: false
      };
      if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    });

    canvas.addEventListener('pointermove', function (event) {
      if (!pan || event.pointerId !== pan.pointerId) return;
      var point = pointerPosition(canvas, event);
      var dx = point.x - pan.startX;
      var dy = point.y - pan.startY;
      if (!pan.moved) {
        if (Math.abs(dx) < PAN_THRESHOLD && Math.abs(dy) < PAN_THRESHOLD) return;
        pan.moved = true;
        if (canvas.classList) canvas.classList.add('is-panning');
      }
      if (event.preventDefault) event.preventDefault();
      setCamera(
        {
          centerX: pan.centerX - dx / camera.zoom,
          centerY: pan.centerY - dy / camera.zoom,
          zoom: camera.zoom
        },
        container
      );
    });

    canvas.addEventListener('pointerup', function (event) {
      if (pan && event.pointerId !== pan.pointerId) return;
      stop();
    });

    ['pointercancel', 'pointerleave'].forEach(function (type) {
      canvas.addEventListener(type, function (event) {
        if (pan && event.pointerId !== pan.pointerId) return;
        stop();
      });
    });
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('blur', stop);
    }
  }

  /**
   * Wheel and trackpad navigation.
   *
   * An ordinary wheel or two-finger swipe pans, which is what those gestures do
   * everywhere else; a pinch (which browsers report as a ctrl-wheel) or the
   * platform's zoom modifier zooms about the pointer (FR-36, FR-39). The page's
   * own scrolling is only suppressed for gestures the map actually consumes.
   */
  function bindViewportWheel(container) {
    var canvas = container.querySelector('[data-ws-map-viewport]');
    if (!canvas || typeof canvas.addEventListener !== 'function') return;
    canvas.addEventListener(
      'wheel',
      function (event) {
        if (isInteractiveTarget(event.target)) return;
        if (event.preventDefault) event.preventDefault();
        var viewport = viewportSize(canvas);
        if (event.ctrlKey || event.metaKey) {
          var factor = Math.exp(-(event.deltaY || 0) * WHEEL_ZOOM_RATE);
          setCamera(
            zoomAroundPoint(camera, viewport, pointerPosition(canvas, event), factor),
            container
          );
          return;
        }
        setCamera(
          {
            centerX: camera.centerX + (event.deltaX || 0) / camera.zoom,
            centerY: camera.centerY + (event.deltaY || 0) / camera.zoom,
            zoom: camera.zoom
          },
          container
        );
      },
      { passive: false }
    );
  }

  // updateCameraControls keeps the readout truthful and disables a zoom button
  // that can no longer do anything, so the clamp is visible rather than a
  // button that silently stops responding (FR-38).
  function updateCameraControls(container) {
    if (!container || typeof container.querySelector !== 'function') return;
    var readout = container.querySelector('[data-map-zoom-readout]');
    if (readout) readout.textContent = Math.round(camera.zoom * 100) + '%';
    var zoomIn = container.querySelector('[data-map-zoom-in]');
    var zoomOut = container.querySelector('[data-map-zoom-out]');
    if (zoomIn) zoomIn.disabled = camera.zoom >= MAX_ZOOM - 0.0001;
    if (zoomOut) zoomOut.disabled = camera.zoom <= MIN_ZOOM + 0.0001;
    // Center Selected has no button to keep in step any more; the canvas menu
    // computes its own disabled state from selectedNodeAnchor() each time it
    // opens, which cannot go stale.
  }

  // selectedNodeAnchor finds the world box of whatever is selected, whether that
  // is a building or a group district. A district reports its whole effective
  // frame so Center selected frames the district, not a tile-sized patch of its
  // corner (#346 FR-47).
  function selectedNodeAnchor() {
    if (!selectedId || !visibleLayout) return null;
    var node = null;
    visibleLayout.nodes.forEach(function (candidate) {
      if (candidate.id === selectedId) node = { x: candidate.x, y: candidate.y };
    });
    if (node) return node;
    var district = renderedDistrict(selectedId);
    if (district) {
      return { x: district.x, y: district.y, width: district.width, height: district.height };
    }
    return null;
  }

  // renderedDistrict returns the district record currently drawn for a group id,
  // which is where its effective frame lives.
  function renderedDistrict(id) {
    if (!id || !visibleLayout) return null;
    var found = null;
    visibleLayout.districts.forEach(function (district) {
      if (district.id === id) found = district;
    });
    return found;
  }

  function bindCameraControls(container) {
    var canvas = container.querySelector('[data-ws-map-viewport]');

    function on(selector, handler) {
      var el = container.querySelector(selector);
      if (el && typeof el.addEventListener === 'function') el.addEventListener('click', handler);
    }

    on('[data-map-zoom-in]', function () {
      setCamera(zoomAroundCenter(camera, ZOOM_STEP), container);
      announce(container, 'Zoomed to ' + Math.round(camera.zoom * 100) + ' percent');
    });
    on('[data-map-zoom-out]', function () {
      setCamera(zoomAroundCenter(camera, 1 / ZOOM_STEP), container);
      announce(container, 'Zoomed to ' + Math.round(camera.zoom * 100) + ' percent');
    });
    // Fit all, Center selected and Reset view have no buttons any more: they are
    // items on the canvas context menu (see runMenuAction), plus the f / 0 keys
    // below. Nothing about what they do changed.

    if (!canvas || typeof canvas.addEventListener !== 'function') return;
    // Keyboard equivalents for every camera gesture, so navigating the map
    // never requires a pointer (FR-115).
    canvas.addEventListener('keydown', function (event) {
      // Reviewed placement owns all Map keyboard input until it is confirmed or
      // returned to the wizard; camera and move shortcuts must not leak through.
      if (placementSession && placementSession.container === container) {
        if (handlePlacementKey(container, event) && event.preventDefault) event.preventDefault();
        return;
      }
      // An active resize owns Escape before anything else does (#346 FR-165).
      // Bound here as well as on the handle because a POINTER resize does not
      // require the handle to still hold focus, and "Escape cancels what I am
      // doing" must not depend on where focus happens to be.
      if (event.key === 'Escape' && resizeState) {
        if (event.preventDefault) event.preventDefault();
        if (event.stopPropagation) event.stopPropagation();
        cancelResize('Resize cancelled. The group is back at its saved size.');
        return;
      }
      if (event.target?.closest?.('[data-base-landmark]') && !moveState) return;
      // Move mode merges pointer and keyboard placement behind one safe-default
      // control. The first arrow lazily starts a keyboard transaction for the
      // current selection; without Move mode, arrows keep panning the camera.
      var arrowMove =
        !moveState && moveModeEnabled && /^Arrow(?:Left|Right|Up|Down)$/.test(event.key);
      // An agent is never the map's selection, so the unit that has focus is
      // the one an arrow moves.
      var focusedUnit =
        arrowMove && event.target && typeof event.target.closest === 'function'
          ? event.target.closest('.ws-map-unit[data-unit-id]')
          : null;
      if (focusedUnit) {
        startUnitKeyboardMove(container, focusedUnit);
      } else if (arrowMove && selectedNodeAnchor()) {
        startKeyboardMove(container);
      }
      if (handleMoveKey(container, event)) {
        if (event.preventDefault) event.preventDefault();
        return;
      }
      var step = (event.shiftKey ? 4 : 1) * (SNAP_STEP * 2);
      var handled = true;
      switch (event.key) {
        case '+':
        case '=':
          setCamera(zoomAroundCenter(camera, ZOOM_STEP), container);
          break;
        case '-':
        case '_':
          setCamera(zoomAroundCenter(camera, 1 / ZOOM_STEP), container);
          break;
        // With the framing buttons gone, this key is a direct route to what the
        // canvas menu offers, so it announces its result the way the menu item
        // does.
        case '0':
          resetView(container);
          announce(container, 'View reset. Workspace positions are unchanged');
          break;
        // `f` never reaches this handler in the app: keyboard-navigation.js
        // claims it globally as the link-hint activation key and stops the event
        // in the capture phase. It is kept because the behaviour is correct on
        // its own terms — a page without that module still gets Fit All — but
        // nothing may advertise it. The reachable routes are the canvas context
        // menu (right-click, or Shift+F10 on the focused canvas) and the buttons
        // that action never lost.
        case 'f':
        case 'F':
          announce(container, fitAllAnnouncement(fitAll(container)));
          break;
        case 'ArrowLeft':
          setCamera(
            { centerX: camera.centerX - step, centerY: camera.centerY, zoom: camera.zoom },
            container
          );
          break;
        case 'ArrowRight':
          setCamera(
            { centerX: camera.centerX + step, centerY: camera.centerY, zoom: camera.zoom },
            container
          );
          break;
        case 'ArrowUp':
          setCamera(
            { centerX: camera.centerX, centerY: camera.centerY - step, zoom: camera.zoom },
            container
          );
          break;
        case 'ArrowDown':
          setCamera(
            { centerX: camera.centerX, centerY: camera.centerY + step, zoom: camera.zoom },
            container
          );
          break;
        default:
          handled = false;
      }
      if (handled && event.preventDefault) event.preventDefault();
    });
  }

  // framedViewport is the part of the canvas that is actually clear. The camera
  // controls float over the bottom of the map, so framing content into the full
  // height would park buildings underneath them — visible, but not clickable,
  // which is exactly what FR-73 forbids.
  function framedViewport(canvas) {
    var viewport = viewportSize(canvas);
    var strip = controlStripHeight(canvas);
    return {
      width: Math.max(CELL_W, viewport.width - frameInsets.left - frameInsets.right),
      height: Math.max(CELL_H, viewport.height - strip - frameInsets.top),
      measured: viewport.measured,
      strip: strip,
      full: viewport
    };
  }

  // The height the bottom controls take. Normally the fixed one-row strip; a
  // docked control row (the group page's, and Home's) wraps onto more rows on
  // a narrow screen, so there the real dock is measured and the taller of the
  // two is reserved. Only the dock row counts: Home's Arrange and help
  // disclosures are transient overlays above it, not part of the strip, so
  // opening one never changes what Fit all frames.
  function controlStripHeight(canvas) {
    if ((!scopeGroupId && !homeDockMode()) || !canvas || typeof canvas.closest !== 'function') {
      return CONTROL_STRIP_HEIGHT;
    }
    var theatre = canvas.closest('.ws-map-theatre');
    var dock = theatre && theatre.querySelector('.ws-map-control-dock');
    var height = dock ? Number(dock.offsetHeight) || 0 : 0;
    // Reserve its real bottom clearance too (the scoped phone dock clears the
    // global assistant). Fall back for an unmeasured/hidden first paint.
    var canvasRect = canvas.getBoundingClientRect && canvas.getBoundingClientRect();
    var dockRect = dock && dock.getBoundingClientRect && dock.getBoundingClientRect();
    if (
      height > 0 &&
      canvasRect &&
      dockRect &&
      dockRect.height > 0 &&
      canvasRect.bottom > dockRect.top
    ) {
      return Math.max(CONTROL_STRIP_HEIGHT, canvasRect.bottom - dockRect.top + 8);
    }
    return height > 0 ? Math.max(CONTROL_STRIP_HEIGHT, height + 14 + 8) : CONTROL_STRIP_HEIGHT;
  }

  // liftAboveControls shifts a framing camera so the content it framed is
  // centred in the clear area — above the bottom control strip, and clear of
  // any top band or left column the host reserved — rather than in the whole
  // canvas.
  function liftAboveControls(cam, strip) {
    var bottom = typeof strip === 'number' ? strip : CONTROL_STRIP_HEIGHT;
    return {
      centerX: cam.centerX - (frameInsets.left - frameInsets.right) / 2 / cam.zoom,
      centerY: cam.centerY + (bottom - frameInsets.top) / 2 / cam.zoom,
      zoom: cam.zoom
    };
  }

  // fitAll returns what it managed to do, so the two routes that offer it —
  // the canvas menu and the keyboard — can announce the same thing without
  // each re-deriving it from the resulting camera and drifting apart.
  function fitAll(container) {
    if (!visibleLayout) return null;
    var canvas = container.querySelector('[data-ws-map-viewport]');
    var framed = framedViewport(canvas);
    var fitted = fitBounds(visibleLayout.bounds, framed);
    setCamera(liftAboveControls(fitted, framed.strip), container);
    return fitted;
  }

  // What Fit All says afterwards. Framing far enough out to show everything is
  // the ordinary case now (#307); the limitation message is reserved for the
  // layout so wide that even the framing floor could not contain it, where
  // claiming success would send someone looking for a workspace that is not on
  // screen.
  function fitAllAnnouncement(result) {
    if (result && result.fitsEverything === false) {
      return 'Zoomed out as far as the map goes. Some workspaces are still off-screen — pan to reach them.';
    }
    return scopeGroupId ? 'Showing the whole group' : 'Showing every workspace';
  }

  // Reset View restores the default framing — the content, centred, at 100%.
  // It deliberately changes nothing else: no building moves, and the snap
  // preference is untouched (FR-42).
  function resetView(container) {
    if (!visibleLayout) return;
    var canvas = container.querySelector('[data-ws-map-viewport]');
    setCamera(
      liftAboveControls(
        {
          centerX: (visibleLayout.bounds.minX + visibleLayout.bounds.maxX) / 2,
          centerY: (visibleLayout.bounds.minY + visibleLayout.bounds.maxY) / 2,
          zoom: DEFAULT_ZOOM
        },
        controlStripHeight(canvas)
      ),
      container
    );
  }

  // ---------- district resizing, wired (#346 FR-52 – FR-75) ----------
  //
  // One state machine serves the pointer and the keyboard. Both produce a
  // preview, both validate through the same collision evaluator, and both
  // commit through the same single PATCH — so "resize by dragging" and "resize
  // by arrow keys" cannot end up meaning different things.

  var resizeState = null;

  /** Is a district resizable right now? (FR-52, FR-115, FR-148) */
  function canResizeDistrict(groupId) {
    if (isMapReadOnly()) return false;
    var district = renderedDistrict(groupId);
    return !!district && !district.collapsed;
  }

  /** The padded rectangle a district's current members require (FR-76). */
  function districtContentBounds(groupId) {
    if (!lastWorldLayout) return null;
    var members = lastWorldLayout.nodes.filter(function (node) {
      return node.groupId === groupId;
    });
    var bounds = memberBounds(members);
    // A nested district's own header band is contents as well.
    var self = null;
    lastWorldLayout.districts.forEach(function (district) {
      if (district.id === groupId) self = district;
    });
    if (bounds && self && self.parentId) {
      var band = nestedHeaderBand(bounds.width);
      bounds = {
        x: bounds.x,
        y: bounds.y - band,
        width: bounds.width,
        height: bounds.height + band
      };
    }
    // A sub-district is contents too: a resize may not clip it.
    lastWorldLayout.districts.forEach(function (district) {
      if (district.parentId !== groupId) return;
      bounds = unionFrames(bounds, {
        x: district.x - DISTRICT_PAD_X,
        y: district.y - DISTRICT_PAD_Y,
        width: district.width + DISTRICT_PAD_X * 2,
        height: district.height + DISTRICT_PAD_Y * 2
      });
    });
    return bounds;
  }

  function resizeOverlayEls(container) {
    if (!container || typeof container.querySelector !== 'function') return null;
    var overlay = container.querySelector('[data-ws-map-resize]');
    if (!overlay) return null;
    return {
      overlay: overlay,
      box: container.querySelector('[data-ws-map-resize-box]'),
      readout: container.querySelector('[data-ws-map-resize-readout]')
    };
  }

  /**
   * Put the overlay over the selected district, in screen space.
   *
   * Called on render, on every camera change, and on viewport resize. When
   * nothing resizable is selected the overlay is hidden outright rather than
   * left as an invisible rectangle over the map (FR-53, FR-157).
   */
  function positionResizeOverlay(container) {
    var els = resizeOverlayEls(container);
    if (!els) return;
    var groupId = selectedId;
    var district =
      visibleLayout === lastWorldLayout && canResizeDistrict(groupId)
        ? renderedDistrict(groupId)
        : null;
    if (!district) {
      els.overlay.hidden = true;
      return;
    }
    var frame = resizeState && resizeState.groupId === groupId ? resizeState.preview : district;
    var canvas = container.querySelector('[data-ws-map-viewport]');
    var viewport = framedViewport(canvas).full;
    var topLeft = worldToScreen({ x: frame.x, y: frame.y }, camera, viewport);
    var size = { width: frame.width * camera.zoom, height: frame.height * camera.zoom };

    els.overlay.hidden = false;
    // The overlay belongs to one district, so it wears that district's accent
    // rather than a fixed colour — a violet group with an amber selection
    // rectangle reads as two different things (#346 FR-129). Blocked and error
    // states still override it, because those must never be theme-coloured
    // (FR-86).
    if (els.overlay.classList) {
      DISTRICT_ACCENTS.forEach(function (id) {
        els.overlay.classList.toggle('ws-map-accent-' + id, id === safeAccent(district.accent));
      });
    }
    if (els.box && els.box.style) {
      els.box.style.left = topLeft.x + 'px';
      els.box.style.top = topLeft.y + 'px';
      els.box.style.width = size.width + 'px';
      els.box.style.height = size.height + 'px';
    }
    var name = (district.ws && district.ws.name) || 'group';
    var handles = container.querySelectorAll('[data-resize-handle]');
    Array.prototype.forEach.call(handles, function (handle) {
      var edge = handle.getAttribute('data-resize-handle');
      // An accurate name for each handle: which group, and which edge or corner
      // it changes (FR-69).
      handle.setAttribute(
        'aria-label',
        'Resize ' + name + ' group: ' + (RESIZE_HANDLE_LABELS[edge] || edge)
      );
      handle.setAttribute('tabindex', '0');
    });
  }

  /** The concise width×height and snap-state readout (FR-67, FR-68). */
  function resizeReadout(state) {
    var frame = state.preview;
    var size = Math.round(frame.width) + ' × ' + Math.round(frame.height);
    var snapping = state.snapBypassed || !layoutState.snapToGrid ? 'free' : 'snapped';
    if (state.conflict && state.conflict.blocked) {
      return size + ' · blocked by ' + state.conflict.name;
    }
    if (state.clamped) return size + ' · smallest that fits its workspaces';
    return size + ' · ' + snapping;
  }

  function paintResize(container, state) {
    var els = resizeOverlayEls(container);
    if (!els) return;
    positionResizeOverlay(container);
    var blocked = !!(state.conflict && state.conflict.blocked);
    if (els.box && els.box.classList) {
      els.box.classList.toggle('is-resizing', true);
      // Blocked and clamped are different states and read differently: blocked
      // is refused, clamped is the honest floor. Neither relies on colour —
      // the border style changes and the readout says which (FR-81, FR-163).
      els.box.classList.toggle('is-blocked', blocked);
      els.box.classList.toggle('is-clamped', !blocked && !!state.clamped);
    }
    if (els.readout) {
      els.readout.hidden = false;
      els.readout.textContent = resizeReadout(state);
    }
  }

  function clearResizePaint(container) {
    var els = resizeOverlayEls(container);
    if (!els) return;
    if (els.box && els.box.classList) {
      els.box.classList.remove('is-resizing');
      els.box.classList.remove('is-blocked');
      els.box.classList.remove('is-clamped');
    }
    if (els.readout) {
      els.readout.hidden = true;
      els.readout.textContent = '';
    }
  }

  /**
   * Begin a resize gesture.
   *
   * `mode` is 'pointer' or 'keyboard'; the geometry is identical either way, and
   * only how the delta arrives differs (FR-70).
   */
  function beginResize(container, groupId, handle, mode) {
    if (!canResizeDistrict(groupId)) return null;
    var district = renderedDistrict(groupId);
    if (!district) return null;
    resizeState = {
      container: container,
      groupId: groupId,
      handle: handle,
      mode: mode,
      // The frame the gesture started from, and the one Escape restores (FR-65).
      origin: { x: district.x, y: district.y, width: district.width, height: district.height },
      preview: { x: district.x, y: district.y, width: district.width, height: district.height },
      contentBounds: districtContentBounds(groupId),
      snapBypassed: false,
      clamped: false,
      changed: false,
      conflict: { blocked: false, reason: '', name: '' },
      // Announcements are bounded: start, blocked-state changes, commit,
      // cancel, and failure — never one per pointer move (FR-162).
      announcedBlocked: false,
      initiator: null
    };
    announce(
      container,
      'Resizing ' +
        ((district.ws && district.ws.name) || 'group') +
        ' — ' +
        (mode === 'keyboard'
          ? 'arrow keys to size, Enter to save, Escape to put it back.'
          : 'release to save, or press Escape to put it back.')
    );
    return resizeState;
  }

  /** Apply a delta to the active gesture and repaint its preview. */
  function updateResize(delta, options) {
    if (!resizeState) return;
    var opts = options || {};
    if (typeof opts.snapBypassed === 'boolean') resizeState.snapBypassed = opts.snapBypassed;
    var result = resizeFrame(resizeState.origin, resizeState.handle, delta, {
      snap: layoutState.snapToGrid && !resizeState.snapBypassed,
      contentBounds: resizeState.contentBounds
    });
    resizeState.preview = result.frame;
    resizeState.clamped = result.clamped;
    resizeState.changed = result.changed;
    resizeState.conflict = frameConflict(result.frame, resizeState.groupId, lastWorldLayout);
    paintResize(resizeState.container, resizeState);

    // Only a *change* in blocked state is announced, not every move (FR-162).
    if (resizeState.conflict.blocked !== resizeState.announcedBlocked) {
      resizeState.announcedBlocked = resizeState.conflict.blocked;
      if (resizeState.conflict.blocked) {
        announce(
          resizeState.container,
          'Blocked — this would draw the group around ' + resizeState.conflict.name + '.'
        );
      }
    }
  }

  /** End a gesture without saving, restoring the committed frame (FR-65). */
  function cancelResize(message) {
    if (!resizeState) return;
    var state = resizeState;
    resizeState = null;
    clearResizePaint(state.container);
    positionResizeOverlay(state.container);
    restoreResizeFocus(state);
    if (message) announce(state.container, message);
  }

  function restoreResizeFocus(state) {
    // Focus goes back to whatever started the gesture, unless it is gone
    // (FR-75).
    var target = state.initiator;
    if (target && typeof target.focus === 'function') {
      target.focus();
      return;
    }
    var handle = resizeHandleEl(state.container, state.handle);
    if (handle && typeof handle.focus === 'function') handle.focus();
  }

  /** One overlay per container, so the handle lookup is unambiguous. */
  function resizeHandleEl(container, edge) {
    if (!container || typeof container.querySelector !== 'function') return null;
    return container.querySelector('[data-resize-handle="' + edge + '"]');
  }

  /**
   * Commit a resize.
   *
   * Exactly one bounded PATCH for a changed, valid release (FR-63); nothing at
   * all for an unchanged one (FR-64) or a blocked one (FR-82). A failure puts
   * the committed frame back, keeps the selection, and offers a real retry
   * (FR-66).
   */
  function commitResize() {
    if (!resizeState) return Promise.resolve(false);
    var state = resizeState;
    resizeState = null;
    var container = state.container;
    clearResizePaint(container);

    if (state.conflict && state.conflict.blocked) {
      positionResizeOverlay(container);
      restoreResizeFocus(state);
      announce(
        container,
        'Resize refused — it would have drawn the group around ' + state.conflict.name + '.'
      );
      return Promise.resolve(false);
    }
    if (!state.changed) {
      positionResizeOverlay(container);
      restoreResizeFocus(state);
      return Promise.resolve(false);
    }
    return applyGroupFrame(container, state.groupId, state.preview).then(function (ok) {
      restoreResizeFocus(state);
      return ok;
    });
  }

  // ---------- the one district action surface (#346 FR-156) ----------
  //
  // Direct handles, the group context menu, and the Home Map-layout rail all
  // call these. One implementation means one validation rule, one persistence
  // path, one announcement, and one failure behaviour, whichever surface the
  // user reached for.

  /** Store a user-chosen minimum rectangle (FR-42). */
  function applyGroupFrame(container, groupId, frame) {
    return patchLayout([
      {
        op: 'set_group_frame',
        group_id: groupId,
        frame: { x: frame.x, y: frame.y, width: frame.width, height: frame.height }
      }
    ])
      .then(function () {
        settleLayout();
        notifyDistrictChanged(groupId);
        announce(container, 'Group size saved.');
        return true;
      })
      .catch(function () {
        // The canonical committed frame is whatever the server still holds, so
        // simply repainting from unchanged local state restores it.
        settleLayout();
        announceRetryableFailure(
          container,
          'That group size could not be saved. The group is back at its last saved size.',
          function () {
            return applyGroupFrame(container, groupId, frame);
          }
        );
        return false;
      });
  }

  /**
   * Enter keyboard resize mode without requiring focus on a small edge target
   * (FR-74).
   *
   * This is the route the context menu and the Home rail use. It selects the
   * district first — a resize with nothing selected has no overlay to drive —
   * then focuses the bottom-right handle, which is the one a user reaching for
   * "make this bigger" expects.
   */
  function startGroupResize(container, groupId) {
    if (!canResizeDistrict(groupId)) {
      announce(container, 'That group cannot be resized right now.');
      return false;
    }
    if (visibleLayout !== lastWorldLayout) setMoveMode(container, true);
    if (selectedId !== groupId && lastMount) {
      applySelection(container, lastMount.state.workspaces || [], groupId, lastMount.state);
    }
    positionResizeOverlay(container);
    // The bottom-right corner: the one a user reaching for "make this bigger"
    // expects, and the one that grows without moving the district's anchor.
    var handle = resizeHandleEl(container, 'se');
    var state = beginResize(container, groupId, 'se', 'keyboard');
    if (!state) return false;
    state.initiator = handle;
    state.step = { x: 0, y: 0 };
    if (handle && typeof handle.focus === 'function') handle.focus();
    return true;
  }

  /**
   * Collapse or expand a district (#346 FR-102, FR-103).
   *
   * Collapsing prunes any of the group's members from the visible multi-select
   * set first: a checked building that is about to stop being drawn would leave
   * the action bar claiming a selection the user can no longer see or clear
   * (FR-105). The group's own selection is deliberately kept.
   */
  function setGroupCollapsed(container, groupId, collapsed) {
    if (collapsed && visibleLayout) {
      visibleLayout.nodes.forEach(function (node) {
        if (nodeInDistrict(node, groupId, visibleLayout)) delete multiSelected[node.id];
      });
      // The action bar has to stop claiming those workspaces immediately, not
      // after the round-trip: they are about to disappear from the map, and a
      // count the user cannot reconcile with what they can see is worse than a
      // slightly early one.
      if (container) updateSelBar(container);
    }
    // A collapsed district has no frame on screen to size, so any resize in
    // flight ends rather than being left pointing at something invisible.
    if (collapsed && resizeState && resizeState.groupId === groupId) cancelResize();

    return patchLayout([{ op: 'set_group_collapsed', group_id: groupId, collapsed: !!collapsed }])
      .then(function () {
        settleLayout();
        notifyDistrictChanged(groupId);
        announce(
          container,
          collapsed
            ? 'Group collapsed. Its workspaces are hidden on the map, not removed.'
            : 'Group expanded.'
        );
        return true;
      })
      .catch(function () {
        settleLayout();
        announceRetryableFailure(
          container,
          collapsed
            ? 'That group could not be collapsed. It is still open.'
            : 'That group could not be expanded. It is still collapsed.',
          function () {
            return setGroupCollapsed(container, groupId, collapsed);
          }
        );
        return false;
      });
  }

  /**
   * Choose a curated accent and/or district theme (#346 FR-121, FR-126).
   *
   * Only identifiers travel — never a colour, never a rule, never a URL. The
   * server validates them against the same catalog, and an unknown one is
   * refused rather than stored, so nothing a client can invent ever reaches a
   * stylesheet (FR-125, FR-194).
   */
  function setGroupAppearance(container, groupId, choice) {
    var operation = { op: 'set_group_appearance', group_id: groupId };
    if (choice && choice.accent) operation.accent = choice.accent;
    if (choice && choice.theme) operation.theme = choice.theme;
    if (!operation.accent && !operation.theme) return Promise.resolve(false);

    return patchLayout([operation])
      .then(function () {
        settleLayout();
        notifyDistrictChanged(groupId);
        announce(container, 'Group appearance updated.');
        return true;
      })
      .catch(function () {
        settleLayout();
        announceRetryableFailure(
          container,
          'That appearance could not be saved. The group looks the way it did.',
          function () {
            return setGroupAppearance(container, groupId, choice);
          }
        );
        return false;
      });
  }

  /**
   * Restore the default accent and theme (#346 FR-137).
   *
   * Appearance only: geometry, sizing mode, collapse state, members, and
   * coordinates are all left exactly as they are.
   */
  function resetGroupAppearance(container, groupId) {
    return patchLayout([{ op: 'reset_group_appearance', group_id: groupId }])
      .then(function () {
        settleLayout();
        notifyDistrictChanged(groupId);
        announce(container, 'Group appearance reset to the default.');
        return true;
      })
      .catch(function () {
        settleLayout();
        announceRetryableFailure(
          container,
          'That appearance could not be reset. The group looks the way it did.',
          function () {
            return resetGroupAppearance(container, groupId);
          }
        );
        return false;
      });
  }

  /** Return a district to automatic sizing (FR-40, FR-41). */
  function fitGroupToContents(container, groupId) {
    return patchLayout([{ op: 'fit_group_to_contents', group_id: groupId }])
      .then(function () {
        settleLayout();
        notifyDistrictChanged(groupId);
        announce(container, 'Group fitted to its workspaces.');
        return true;
      })
      .catch(function () {
        settleLayout();
        announceRetryableFailure(
          container,
          'Fit to contents could not be saved. Nothing changed.',
          function () {
            return fitGroupToContents(container, groupId);
          }
        );
        return false;
      });
  }

  /**
   * Tell the host a district's presentation changed (#346 FR-152).
   *
   * The Home rail states the sizing mode in words, and a rail that still reads
   * "Automatic size" after a committed resize is simply wrong. The rail owns its
   * own rendering, so the Map reports the change rather than reaching into it.
   */
  function notifyDistrictChanged(groupId) {
    var state = lastMount && lastMount.state;
    if (state && typeof state.onDistrictChanged === 'function') {
      state.onDistrictChanged(groupId);
    }
  }

  // The last failed district action, so a surface can offer a real retry rather
  // than a button that reruns a guess (FR-66).
  var lastDistrictFailure = null;

  function announceRetryableFailure(container, message, retry) {
    lastDistrictFailure = { message: message, retry: retry };
    announce(container, message + ' Choose Retry to try again.');
  }

  function retryLastDistrictAction() {
    var failure = lastDistrictFailure;
    if (!failure) return Promise.resolve(false);
    lastDistrictFailure = null;
    return failure.retry();
  }

  // ---------- grouping handoff (#346 FR-13 – FR-22, FR-27, FR-28) ----------
  //
  // Grouping is a HIERARCHY mutation, owned by workspace-bulk-actions.js and
  // shared with Tree. The Map adds two things around it and nothing else: it
  // pins the coordinates of the workspaces about to be grouped, and afterwards
  // it selects and frames the district the hierarchy actually produced. No part
  // of this sends a parent or an order index through the layout API — it has no
  // field for either (FR-98).

  /**
   * The drawn anchors of records that are about to be grouped but have never
   * been placed by hand.
   *
   * Grouping does not move anything, but it does change what *automatic*
   * placement would produce: a workspace that was its own island becomes a
   * member of a group island, so its seeded cell changes and an unplaced
   * building would appear to jump on the next render. Pinning its current
   * coordinate first is what makes "grouping preserves every selected
   * workspace's exact world coordinate" true for unplaced records too (FR-13).
   *
   * Records the user has already placed are skipped: their saved anchor already
   * says where they are, and rewriting it would be a pointless write.
   */
  function captureGroupingAnchors(ids) {
    var wanted = Object.create(null);
    (Array.isArray(ids) ? ids : []).forEach(function (id) {
      if (id) wanted[id] = true;
    });
    var anchors = Object.create(null);
    if (!lastWorldLayout) return anchors;
    lastWorldLayout.nodes.forEach(function (node) {
      if (!wanted[node.id] || node.saved) return;
      anchors[node.id] = { x: node.x, y: node.y };
    });
    return anchors;
  }

  /**
   * Is the whole district already on screen? Used to keep the camera still
   * unless it actually has to move (FR-22).
   */
  function districtFullyVisible(district, container) {
    var canvas = container && container.querySelector('[data-ws-map-viewport]');
    var viewport = framedViewport(canvas).full;
    if (!viewport.width || !viewport.height) return false;
    var topLeft = worldToScreen({ x: district.x, y: district.y }, camera, viewport);
    var bottomRight = worldToScreen(
      { x: district.x + district.width, y: district.y + district.height },
      camera,
      viewport
    );
    return (
      topLeft.x >= 0 &&
      topLeft.y >= 0 &&
      bottomRight.x <= viewport.width &&
      bottomRight.y <= viewport.height - CONTROL_STRIP_HEIGHT
    );
  }

  /**
   * Frame a district without changing the zoom the user chose (FR-22).
   * Returns whether the camera actually moved.
   */
  function focusGroupDistrict(groupId, container) {
    var district = renderedDistrict(groupId);
    if (!district || !container) return false;
    if (districtFullyVisible(district, container)) return false;
    setCamera(centerOn(camera, district), container);
    return true;
  }

  /**
   * Adopt a group the hierarchy just created.
   *
   * `placed` is the authoritative member list — the workspaces the workspace
   * store actually reparented, not the ones the click asked for — so a run where
   * only some reparents succeeded frames only what really moved (FR-28).
   *
   * Nothing about the district's *presentation* is written here. A new group is
   * expanded, automatically sized, and default-looking (FR-18 – FR-20), which is
   * exactly the record the layout deliberately does not store, and its frame is
   * derived from its members on every render. So the compact district is a
   * property of the model rather than of a write that could fail. The one write
   * this makes is the coordinate pin above, and its failure is survivable: the
   * group and its membership are already committed, the district still renders
   * tight and automatic, and the caller is told plainly (FR-27).
   */
  function adoptNewGroup(groupId, anchors, options) {
    var opts = options || {};
    var container = (lastMount && lastMount.container) || opts.container || null;
    // The grouped workspaces still exist, so mount()'s prune-on-refresh cannot
    // drop them from the checked set — clear it explicitly (FR-21).
    multiSelected = Object.create(null);

    var pinned = Object.keys(anchors || {});
    var write =
      pinned.length && layoutState.status === 'ready'
        ? patchLayout([{ op: 'set_positions', positions: anchors }])
        : Promise.resolve(null);

    return write.then(
      function () {
        settleLayout();
        if (container) focusGroupDistrict(groupId, container);
        return { groupId: groupId, pinned: pinned, saved: true };
      },
      function () {
        // Membership stands; only the coordinate pin failed. Say so, and hand
        // back a retry that reuses the exact anchors we meant to save.
        settleLayout();
        if (container) {
          focusGroupDistrict(groupId, container);
          announce(
            container,
            'The group was created, but the positions of its workspaces could not be saved. They may move to automatic placement.'
          );
        }
        return {
          groupId: groupId,
          pinned: pinned,
          saved: false,
          retry: function () {
            return adoptNewGroup(groupId, anchors, options);
          }
        };
      }
    );
  }

  // ---------- moving buildings ----------
  //
  // A drag is a state machine, not a click handler. It only becomes a drag once
  // the pointer has travelled past a threshold, so every existing meaning of a
  // press — select, open, check for a bulk action — survives untouched
  // (FR-63, FR-64).

  var dragState = null;
  // Set for one click after a drag so the click the browser synthesises on
  // pointerup cannot re-select or open the workspace that was just dropped
  // (FR-66).
  var suppressClickFor = null;
  // The record to put focus back on after the re-render that follows a
  // committed move (FR-117).
  var pendingFocusId = '';

  /** The anchor a node is currently committed to, saved or automatic. */
  function committedAnchor(id) {
    // A district is anchored by the corner of its effective frame, which is
    // checked first because a populated automatic district's stored point means
    // nothing any more — it is not what was drawn (#346 FR-17, FR-46).
    var district = lastWorldLayout?.districts.find(d => d.id === id);
    if (district) return { x: district.x, y: district.y };
    // A unit is where it is drawn: a saved anchor a building has since taken
    // is not where the unit stands.
    var unit = renderedUnit(id);
    if (unit) return { x: unit.x, y: unit.y };
    var saved = layoutState.positions[id];
    if (saved) return { x: saved.x, y: saved.y };
    if (!lastWorldLayout) return null;
    var found = null;
    lastWorldLayout.nodes.forEach(function (node) {
      if (node.id === id) found = { x: node.x, y: node.y };
    });
    return found;
  }

  /**
   * Would a box of CELL_W x CELL_H anchored at `a` overlap the same box
   * anchored at `b`? Anchors are top-left corners (see placeElement), so this
   * is a same-size axis-aligned rectangle intersection test. Touching edges
   * (the boxes exactly abut) is not an overlap — only shared area is.
   */
  function footprintsOverlap(a, b) {
    return Math.abs(a.x - b.x) < CELL_W && Math.abs(a.y - b.y) < CELL_H;
  }

  /**
   * Snapshot every currently rendered automatic workspace/district anchor.
   *
   * Deterministic fallback placement is stable only while the set of saved
   * anchors is stable. Saving one formerly automatic workspace changes that
   * seed and can make every remaining automatic workspace reflow after redraw
   * — which looks like an unrelated workspace followed the one being moved.
   * Any explicit move therefore materializes the untouched automatic anchors
   * in the same atomic request. The reserved HQ site is deliberately absent
   * from nodes/districts and is never persisted.
   */
  function automaticLayoutPins(world = lastWorldLayout, saved = layoutState.positions) {
    var positions = {};
    var pin = function (record) {
      if (!record || !record.id || saved[record.id]) return;
      positions[record.id] = { x: record.x, y: record.y };
    };
    if (!world) return positions;
    (world.nodes || []).forEach(pin);
    (world.hiddenNodes || []).forEach(pin);
    (world.districts || []).forEach(pin);
    (world.hiddenDistricts || []).forEach(pin);
    // A unit's automatic spot follows the members, so it is pinned for the
    // same reason: moving one building must not walk the agents.
    (world.units || []).forEach(pin);
    return positions;
  }

  // Reconstruct the world BEFORE the new buildings entered the fallback
  // grid, even when a realtime refresh already drew them. Keep its automatic
  // anchors and reserve one free row beyond the full (even folded) districts.
  function additionPins(workspaces, ids, saved) {
    const pending = new Set(ids.filter(id => !saved[id]));
    if (!pending.size) return {};
    for (const id of pending) {
      const ws = workspaces.find(row => row.id === id);
      if (!ws || ws.parent_id) return null;
      if (
        ws.kind === 'group' &&
        (!baseDistrict(ws) || workspaces.some(row => row.parent_id === id))
      )
        return null;
    }
    const before = workspaces.filter(ws => !pending.has(ws.id));
    const world = computeWorldLayout(before, { positions: saved });
    const pins = automaticLayoutPins(world, saved);
    const home = homeLayout(before, { positions: saved }, world);
    const frames = world.districts.map(d => d.expandedFrame || d);
    const nodes = world.nodes.concat(world.hiddenNodes);
    const bounds = home === world ? worldBounds(nodes, frames) : home.bounds;
    const width = pending.size * CELL_W;
    const x = Math.round((bounds.minX + bounds.maxX - width) / 2);
    let y = Math.ceil(Math.max(bounds.maxY, home.bounds.maxY) + SNAP_STEP);
    if (home !== world) {
      // Start near Home, but never place a new building on a real project
      // or in a hidden district. Distant hidden members cannot pull it away.
      const occupied = frames.concat(
        nodes.map(node => ({ ...node, width: CELL_W, height: CELL_H }))
      );
      for (const rect of occupied.sort((a, b) => a.y - b.y)) {
        if (rectsOverlap({ x, y, width, height: CELL_H }, rect))
          y = Math.ceil(rect.y + rect.height + SNAP_STEP);
      }
      // A populated Base has no canonical automatic anchor of its own.
      // Storing the full frame corner here would import hidden coordinates.
      for (const district of home.districts)
        if (district.preview && district.memberCount) delete pins[district.id];
    }
    if (
      !isSafeCoordinate(x) ||
      !isSafeCoordinate(x + pending.size * CELL_W) ||
      !isSafeCoordinate(y + CELL_H)
    )
      return null;
    Array.from(pending).forEach((id, index) => {
      pins[id] = { x: x + index * CELL_W, y };
    });
    return pins;
  }

  async function placeAdditions(ids, current) {
    const ready = () => current() && lastMount && !scopeGroupId && !placementSession && !moveState;
    if (!ready() || !(await refreshLayout({ current: ready })) || !ready()) return false;
    const pins = additionPins(lastMount.state.workspaces, ids, layoutState.positions);
    if (!pins) return false;
    if (Object.keys(pins).length) {
      await patchLayout([{ op: 'set_positions', positions: pins }], layoutState.revision);
      if (!ready()) return false;
      settleLayout();
    }
    return ids.every(id => layoutState.positions[id]);
  }

  // renderedUnit returns the agent unit currently drawn for an anchor id.
  function renderedUnit(id) {
    if (!isAgentNodeId(id) || !lastWorldLayout) return null;
    var found = null;
    (lastWorldLayout.units || []).forEach(function (unit) {
      if (unit.id === id) found = unit;
    });
    return found;
  }

  function withAutomaticLayoutPins(overrides) {
    var positions = automaticLayoutPins();
    Object.keys(overrides || {}).forEach(function (id) {
      var point = safePoint(overrides[id]);
      if (id && point) positions[id] = point;
    });
    return positions;
  }

  /**
   * Every committed anchor other than `excludeId`'s own. `newSubject` also
   * claims the unbuilt HQ site for a new placement; moving an existing
   * building ignores it, because that unsaved site simply re-flows.
   */
  function occupiedAnchors(excludeId, newSubject) {
    var occupied = [];
    function claim(nodeId, anchor) {
      if (!anchor || nodeId === excludeId) return;
      occupied.push(anchor);
    }
    // An expanded district is ground a workspace can be dropped onto, not a
    // building. Its saved anchor is the frame's corner (every explicit move
    // pins one), and an empty group's frame is a single cell, so claiming that
    // corner would read "Occupied" over the whole frame and veto the join.
    // Whether a drop into it is allowed is dropMembershipIntent's question.
    // A collapsed district is drawn as a compact box, so it still occupies.
    var openGround = Object.create(null);
    if (lastWorldLayout) {
      (lastWorldLayout.districts || []).forEach(function (district) {
        if (!district.collapsed) openGround[district.id] = true;
      });
    }
    Object.keys(layoutState.positions).forEach(function (nodeId) {
      // Agent anchors belong to one group's own map. Home never draws them, so
      // they occupy nothing there; on the group map the drawn units below
      // claim where the agents actually stand.
      if (isAgentNodeId(nodeId) || openGround[nodeId]) return;
      claim(nodeId, layoutState.positions[nodeId]);
    });
    if (lastWorldLayout) {
      lastWorldLayout.nodes.forEach(function (node) {
        claim(node.id, node);
      });
      (lastWorldLayout.units || []).forEach(function (unit) {
        claim(unit.id, unit);
      });
      // Collapsing a district hides its member tiles, not their real map
      // footprints. A reviewed candidate must not be allowed to occupy a
      // building merely because its group is currently compact.
      (lastWorldLayout.hiddenNodes || []).forEach(function (node) {
        claim(node.id, node);
      });
      // A visible unbuilt HQ site is not a workspace or membership grant, but
      // its drawn footprint must not be mistaken for empty placement ground.
      if (newSubject && lastWorldLayout.hqSite) claim(HQ_SITE_ID, lastWorldLayout.hqSite);
    }
    return occupied;
  }

  /**
   * Would `excludeId`'s box land on another building if dropped at `point`?
   * Cheap enough to call on every pointermove/keystroke for live feedback —
   * same recompute-per-move cost the readout coordinate already pays.
   */
  function wouldOverlapOccupied(point, excludeId, newSubject) {
    return occupiedAnchors(excludeId, newSubject).some(function (anchor) {
      return footprintsOverlap(point, anchor);
    });
  }

  /**
   * Choose a safe Map anchor for a newly created, unsited group member.
   *
   * An empty group already occupies a meaningful place on the Map. Its first
   * workspace inherits that interior cell instead of making the district jump
   * somewhere else. A populated/custom district is scanned for an unused
   * interior cell first; only then do we try adjacent cells that let the
   * effective boundary expand truthfully. Existing buildings never move, and a
   * candidate is refused when the resulting frame would claim an unrelated
   * workspace or district.
   *
   * This is presentation-only and generic to every group. Membership has
   * already been committed by the workspace owner through parent_id; the Map
   * merely gives a new record with no user-selected site a legible location.
   */
  // Project only the already reviewed parent's frame. This is geometry, never
  // a destination picker or membership write; both automatic and reviewed
  // child positioning use the same existing district-frame policy.
  function groupCandidateConflict(groupId, workspaceId, point, world) {
    var layout = world || lastWorldLayout;
    if (!layout) return { blocked: true, reason: 'unavailable', name: 'the selected Group' };
    var district = (layout.districts || []).find(function (row) {
      return row.id === groupId;
    });
    if (!district)
      return { blocked: true, reason: 'unavailable', name: 'the selected Group frame' };
    var members = (layout.nodes || [])
      .concat(layout.hiddenNodes || [])
      .filter(function (node) {
        return node.groupId === groupId && node.id !== workspaceId;
      })
      .map(function (node) {
        return { x: node.x, y: node.y };
      });
    members.push(point);
    var frame = district.expandedFrame || district;
    var presentation =
      district.sizingMode === 'custom' && district.customFrame
        ? { sizingMode: 'custom', frame: district.customFrame }
        : { sizingMode: 'auto', frame: null };
    var projected = effectiveDistrictFrame({
      anchor: frame,
      members: members,
      presentation: presentation,
      headerBand: !!district.parentId
    });
    return frameConflict(projected, groupId, layout);
  }

  function groupMemberPlacement(groupId, workspaceId, world) {
    var layout = world || lastWorldLayout;
    if (!groupId || !workspaceId || !layout) return null;
    var district = null;
    (layout.districts || []).forEach(function (candidate) {
      if (candidate.id === groupId) district = candidate;
    });
    if (!district) return null;

    var members = [];
    (layout.nodes || []).concat(layout.hiddenNodes || []).forEach(function (node) {
      if (node.groupId === groupId) members.push(node);
    });
    var occupied = (layout.nodes || []).concat(layout.hiddenNodes || []).filter(function (node) {
      return node.id !== workspaceId;
    });
    if (layout.hqSite) occupied.push(layout.hqSite);

    var frame = district.expandedFrame || district;
    var presentation =
      district.sizingMode === 'custom' && district.customFrame
        ? { sizingMode: 'custom', frame: district.customFrame }
        : { sizingMode: 'auto', frame: null };
    var seen = Object.create(null);

    function available(point) {
      var key = anchorKey(point);
      if (seen[key]) return false;
      seen[key] = true;
      if (
        !isSafeCoordinate(point.x) ||
        !isSafeCoordinate(point.y) ||
        !isSafeCoordinate(point.x + MEMBER_W) ||
        !isSafeCoordinate(point.y + MEMBER_H)
      ) {
        return false;
      }
      if (
        occupied.some(function (node) {
          return footprintsOverlap(point, node);
        })
      ) {
        return false;
      }
      return !groupCandidateConflict(groupId, workspaceId, point, layout).blocked;
    }

    function scanInterior(origin) {
      var maxX = frame.x + frame.width - DISTRICT_PAD_X - MEMBER_W;
      var maxY = frame.y + frame.height - DISTRICT_PAD_Y - MEMBER_H;
      for (var y = origin.y; y <= maxY + 0.001; y += CELL_H) {
        for (var x = origin.x; x <= maxX + 0.001; x += CELL_W) {
          var point = { x: x, y: y };
          if (available(point)) return point;
        }
      }
      return null;
    }

    var interiorOrigin = {
      x: frame.x + DISTRICT_PAD_X,
      y: frame.y + DISTRICT_PAD_Y
    };
    var memberOrigin = null;
    if (members.length) {
      memberOrigin = members.reduce(
        function (origin, node) {
          return { x: Math.min(origin.x, node.x), y: Math.min(origin.y, node.y) };
        },
        { x: Infinity, y: Infinity }
      );
    }
    // A custom frame may contain intentionally reserved empty room, so scan it
    // from its own corner. Automatic groups stay aligned to their member grid.
    var first =
      presentation.sizingMode === 'custom' ? interiorOrigin : memberOrigin || interiorOrigin;
    var candidate = scanInterior(first);
    if (!candidate && memberOrigin && first !== memberOrigin)
      candidate = scanInterior(memberOrigin);
    if (candidate) return candidate;

    // No room remains inside the current frame. Grow from its lower or right
    // edge in deterministic cell steps, preferring the familiar next row.
    var base = memberOrigin || interiorOrigin;
    var cols = Math.max(1, Math.ceil(frame.width / CELL_W));
    var rows = Math.max(1, Math.ceil(frame.height / CELL_H));
    for (var ring = 1; ring <= 12; ring++) {
      var bottomY = base.y + (rows + ring - 1) * CELL_H;
      for (var col = 0; col < cols + ring; col++) {
        candidate = { x: base.x + col * CELL_W, y: bottomY };
        if (available(candidate)) return candidate;
      }
      var rightX = base.x + (cols + ring - 1) * CELL_W;
      for (var row = 0; row < rows + ring - 1; row++) {
        candidate = { x: rightX, y: base.y + row * CELL_H };
        if (available(candidate)) return candidate;
      }
    }
    return null;
  }

  /**
   * Persist the group-aware default above after a workspace is created without
   * an explicit Map Build site. A failed layout write never rolls back the real
   * workspace or its membership; automatic layout still draws a truthful frame.
   */
  function highlightGroupBoundary(groupId) {
    placementHighlightGroupId = groupId;
    if (placementHighlightTimer && typeof window.clearTimeout === 'function') {
      window.clearTimeout(placementHighlightTimer);
    }
    settleLayout();
    if (typeof window.setTimeout !== 'function') return;
    placementHighlightTimer = window.setTimeout(function () {
      placementHighlightTimer = null;
      placementHighlightGroupId = '';
      var container = lastMount && lastMount.container;
      if (!container || typeof container.querySelectorAll !== 'function') return;
      var districts = container.querySelectorAll('.ws-map-district[data-group-id]');
      Array.prototype.forEach.call(districts, function (district) {
        district.classList.remove('is-placement-highlighted');
      });
    }, 1600);
  }

  function placeCreatedGroupMember(workspaceId, groupId) {
    if (!workspaceId || !groupId || layoutState.positions[workspaceId]) {
      return Promise.resolve({ placed: false, reason: 'not_applicable' });
    }
    var point = groupMemberPlacement(groupId, workspaceId, lastWorldLayout);
    if (!point) return Promise.resolve({ placed: false, reason: 'no_safe_site' });
    var placed = {};
    placed[workspaceId] = point;
    return patchLayout([{ op: 'set_positions', positions: withAutomaticLayoutPins(placed) }]).then(
      function () {
        highlightGroupBoundary(groupId);
        var container = lastMount && lastMount.container;
        if (container) announce(container, 'New workspace placed inside its group on the Map.');
        return { placed: true, point: point, groupId: groupId };
      }
    );
  }

  /**
   * Resolve where a drop may actually land.
   *
   * A building's on-screen box is CELL_W x CELL_H, so "occupied" means "any
   * part of this box already belongs to another building" — not just "the
   * exact same point" (FR-72, FR-73: two buildings may not be committed to
   * the same anchor, and every building's hit target must stay reachable).
   * When the requested point would overlap, the nearest free anchor is chosen
   * by walking a deterministic ring of snap-step offsets — nearest first, and
   * in a fixed order at equal distance, so the same drop always resolves the
   * same way. No other building is moved to make room (FR-74).
   */
  function resolveDropAnchor(id, point, accept, newSubject) {
    var occupied = occupiedAnchors(id, newSubject);
    // accept, when given, refuses a free anchor for a reason of the caller's
    // own (a placed member's district may not cover a neighbour).
    function overlapsOccupied(candidate) {
      return (
        occupied.some(function (anchor) {
          return footprintsOverlap(candidate, anchor);
        }) ||
        (typeof accept === 'function' && !accept(candidate))
      );
    }
    if (!overlapsOccupied(point)) return { x: point.x, y: point.y, resolved: false };

    var step = layoutState.snapToGrid ? SNAP_STEP : Math.round(CELL_W / 4);
    for (var ring = 1; ring <= 12; ring++) {
      for (var dy = -ring; dy <= ring; dy++) {
        for (var dx = -ring; dx <= ring; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
          var candidate = { x: point.x + dx * step, y: point.y + dy * step };
          if (
            !overlapsOccupied(candidate) &&
            isSafeCoordinate(candidate.x) &&
            isSafeCoordinate(candidate.y)
          ) {
            return { x: candidate.x, y: candidate.y, resolved: true };
          }
        }
      }
    }
    return { x: point.x, y: point.y, resolved: false };
  }

  function placeElement(el, point) {
    if (!el || !el.style) return;
    el.style.left = point.x + 'px';
    el.style.top = point.y + 'px';
    // A tile's wait mark is its next sibling at the same coordinates; every
    // drag, keyboard move and district move comes through here, so the mark
    // follows without being rebuilt. A district's mark lives in its header and
    // moves with the district.
    var mark = el.nextElementSibling;
    if (
      mark &&
      mark.style &&
      typeof mark.getAttribute === 'function' &&
      typeof el.getAttribute === 'function' &&
      mark.getAttribute('data-wait-mark') &&
      mark.getAttribute('data-wait-mark') === el.getAttribute('data-ws-id')
    ) {
      mark.style.left = point.x + 'px';
      mark.style.top = point.y + 'px';
    }
  }

  /**
   * Commit a moved node.
   *
   * One drop is at most one request (FR-69), sent only after the gesture ends.
   * The server's answer — not the browser's optimism — becomes the committed
   * position (FR-70); if it refuses or never arrives, the building goes back
   * where it was, keeps focus and selection, and says so with a retry
   * (FR-71).
   */
  /**
   * The operations one member move has to commit.
   *
   * Usually just the anchor. When the member belongs to a custom-sized district
   * and the move pushes past one of its edges, the reconciled minimum rectangle
   * rides along in the SAME patch, so the coordinate and the frame that has to
   * contain it are one accepted layout change rather than two that can half-fail
   * (#346 FR-38).
   *
   * Returns null when the move is refused: expanding the frame across a
   * workspace outside the group, or across another district, would make the Map
   * claim a membership that does not exist, and that is blocked before save
   * rather than saved and explained afterwards (FR-83).
   */
  function memberMoveOperations(id, point, intent) {
    var moved = {};
    moved[id] = point;
    var positions = withAutomaticLayoutPins(moved);
    var operations = [{ op: 'set_positions', positions: positions }];

    // A pending membership change is evaluated against the hierarchy it intends
    // to create. Do not expand or collision-check the source's custom minimum
    // solely to contain a member that will leave it after confirmation. If the
    // user declines or the hierarchy write fails, the unchanged saved minimum
    // plus the retained member make effectiveDistrictFrame render truthful
    // expanded containment without persisting a temporary expansion (#374).
    if (intent && (intent.kind === 'leave' || intent.kind === 'join')) {
      return { operations: operations, conflict: null };
    }

    var node = null;
    if (lastWorldLayout) {
      lastWorldLayout.nodes.forEach(function (candidate) {
        if (candidate.id === id) node = candidate;
      });
    }
    if (!node || !node.groupId) return { operations: operations, conflict: null };

    var district = renderedDistrict(node.groupId);
    var members = lastWorldLayout.nodes.filter(function (candidate) {
      return candidate.groupId === node.groupId;
    });
    var reconciled = reconcileCustomFrame(district, members, id, point);
    if (!reconciled || !reconciled.changed) return { operations: operations, conflict: null };

    var conflict = frameConflict(reconciled.frame, node.groupId, lastWorldLayout);
    if (conflict.blocked) return { operations: null, conflict: conflict };

    operations.push({
      op: 'set_group_frame',
      group_id: node.groupId,
      frame: {
        x: reconciled.frame.x,
        y: reconciled.frame.y,
        width: reconciled.frame.width,
        height: reconciled.frame.height
      }
    });
    return { operations: operations, conflict: null };
  }

  // What a move announcement calls the thing that moved.
  function movedNoun(id) {
    return isAgentNodeId(id) ? 'agent' : 'workspace';
  }

  function commitMove(container, id, el, point, previous, intent) {
    var plan = memberMoveOperations(id, point, intent);
    if (!plan.operations) {
      // Blocked before save: nothing moved, nothing was asked of the server.
      placeElement(el, previous);
      if (el && el.focus) el.focus();
      announce(
        container,
        'That move is blocked — its group would have to grow around ' +
          plan.conflict.name +
          ', which is not in it.'
      );
      return Promise.resolve(false);
    }
    return patchLayout(plan.operations)
      .then(function (result) {
        var committed = (result && result.positions && result.positions[id]) || point;
        placeElement(el, committed);
        pendingFocusId = id;
        // The coordinate is saved first and the membership second, because they
        // are two different APIs and cannot share a transaction. This order is
        // the survivable one: a failed reparent leaves a workspace that moved
        // but did not change groups, which is a state the user can see and
        // repeat. The reverse would leave it in a new group at its old spot.
        // Every hierarchy-changing drop asks before the second write.
        if (intent && (intent.kind === 'join' || intent.kind === 'leave')) {
          return confirmMembershipOnDrop(container, id, el, intent, committed);
        }
        announce(container, 'Moved to ' + formatCoordinate(committed));
        settleLayout();
        return true;
      })
      .catch(function () {
        placeElement(el, previous);
        if (el && el.classList) el.classList.add('is-unsaved');
        rememberFailedPlacement(id, point);
        if (el && el.focus) el.focus();
        announce(
          container,
          'That move could not be saved. The ' +
            movedNoun(id) +
            ' is back at ' +
            formatCoordinate(previous) +
            '. Use Retry position to try again.'
        );
        return false;
      });
  }

  // ---------------------------------------------------------------------------
  // Drop confirmation (#346 FR-6g, #374)
  //
  // Every drop that changes group membership asks first. Join and leave share
  // one panel controller so focus, dismissal, escaping, and one-answer ownership
  // cannot drift between visually symmetric gestures.
  //
  // The panel is the map's own, not window.confirm, for the same reason the
  // context menu is: a native modal seizing focus the instant the mouse comes up
  // reads as an error, and it cannot show which district it is talking about.
  // ---------------------------------------------------------------------------

  // The one open confirmation. Never more than one: it is opened by a pointer
  // release, and a release cannot overlap another.
  var dropConfirmState = null;

  function dropConfirmHTML(spec) {
    var leave = spec.kind === 'leave';
    return (
      '<div class="ws-map-drop-confirm' +
      (leave ? ' is-leave' : '') +
      '" data-ws-map-drop-confirm role="dialog" ' +
      'aria-labelledby="wsMapDropConfirmTitle" aria-describedby="wsMapDropConfirmBody">' +
      '<p class="ws-map-drop-confirm-title" id="wsMapDropConfirmTitle">' +
      (leave ? 'Remove ' : 'Move ') +
      escapeHtml(spec.wsName) +
      (leave ? ' from ' : ' into ') +
      escapeHtml(spec.groupName) +
      '?</p>' +
      '<p class="ws-map-drop-confirm-body" id="wsMapDropConfirmBody">' +
      'Its position stays where you dropped it.</p>' +
      '<div class="ws-map-drop-confirm-actions">' +
      '<button type="button" class="ws-map-drop-confirm-go" data-drop-confirm="' +
      (leave ? 'leave' : 'join') +
      '">' +
      (leave ? 'Remove from group' : 'Move into group') +
      '</button>' +
      '<button type="button" class="ws-map-drop-confirm-no" data-drop-confirm="decline">' +
      (leave ? 'Keep in group' : 'Keep it out') +
      '</button>' +
      '</div>' +
      '</div>'
    );
  }

  /**
   * Ask before the reparent, and answer nothing until the user does.
   *
   * @returns {boolean} false when there is nowhere to render it, which the
   * caller must treat as "do not change membership" rather than as consent.
   */
  function openDropConfirm(container, spec) {
    closeDropConfirm({ restoreFocus: false });
    if (!container || typeof container.querySelector !== 'function') return false;
    var host = container.querySelector('[data-ws-map-confirm-host]');
    if (!host) return false;
    host.innerHTML = dropConfirmHTML(spec);
    var panel =
      typeof host.querySelector === 'function'
        ? host.querySelector('[data-ws-map-drop-confirm]')
        : null;
    if (!panel) {
      host.innerHTML = '';
      return false;
    }

    dropConfirmState = {
      container: container,
      host: host,
      panel: panel,
      groupId: spec.groupId,
      confirmAnswer: spec.kind === 'leave' ? 'leave' : 'join',
      onConfirm: spec.onConfirm,
      onDecline: spec.onDecline,
      // Focus goes back to the workspace that was dropped, so a keyboard user
      // is returned to the thing they were moving rather than to the page top.
      restoreFocusTo: spec.el || null,
      settled: false,
      teardown: []
    };

    // The involved district stays visually identified while the question is on
    // screen. Join marks a destination; leave uses a distinct source state so
    // the Map never implies the workspace is about to join its current group.
    if (spec.kind === 'leave') markLeaveSource(container, spec.groupId);
    else markDropTarget(container, spec.groupId);
    // ...and the panel wears that district's colour, so a violet group is never
    // asked about in the default green (the same fix the resize overlay needed).
    wearDistrictAccent(container, panel, spec.groupId);
    placeMenu(panel, anchorForElement(spec.el));
    bindDropConfirmInteractions();
    focusDropConfirmButton(0);
    return true;
  }

  /**
   * Give `el` the accent of the district it is about (#346 FR-129).
   *
   * Same reasoning as the resize overlay: a panel that talks about a violet
   * group while wearing the default green reads as being about something else.
   */
  function wearDistrictAccent(container, el, groupId) {
    if (!el || !el.classList) return;
    var accent = safeAccent(presentationFor(groupId).accent);
    DISTRICT_ACCENTS.forEach(function (id) {
      el.classList.toggle('ws-map-accent-' + id, id === accent);
    });
  }

  function dropConfirmButtons() {
    var state = dropConfirmState;
    if (!state || typeof state.panel.querySelectorAll !== 'function') return [];
    return Array.prototype.slice.call(state.panel.querySelectorAll('[data-drop-confirm]'));
  }

  function focusDropConfirmButton(index) {
    var buttons = dropConfirmButtons();
    var el = buttons[index];
    if (el && typeof el.focus === 'function') el.focus();
  }

  /**
   * Answer the question exactly once.
   *
   * Every dismissal route lands here, and everything that is not the panel's
   * explicit affirmative answer is a decline — an unanswered question must
   * never be read as a yes.
   */
  function settleDropConfirm(answer, options) {
    var state = dropConfirmState;
    if (!state || state.settled) return;
    state.settled = true;
    var confirmed = answer === state.confirmAnswer;
    var onConfirm = state.onConfirm;
    var onDecline = state.onDecline;
    closeDropConfirm({ restoreFocus: !options || options.restoreFocus !== false });
    if (confirmed) {
      if (typeof onConfirm === 'function') onConfirm();
    } else if (typeof onDecline === 'function') {
      onDecline(options);
    }
  }

  function closeDropConfirm(options) {
    var state = dropConfirmState;
    if (!state) return;
    dropConfirmState = null;
    state.teardown.forEach(function (undo) {
      if (typeof undo === 'function') undo();
    });
    if (state.host) state.host.innerHTML = '';
    markDropTarget(state.container, '');
    markLeaveSource(state.container, '');
    var restore = options && options.restoreFocus;
    if (restore && state.restoreFocusTo && typeof state.restoreFocusTo.focus === 'function') {
      state.restoreFocusTo.focus();
    }
  }

  /**
   * Keyboard and pointer routes out of the panel.
   *
   * Escape and a click on the map behind it both decline, because the safe
   * reading of "went away without choosing" is that no group changed. Tab wraps
   * between the two buttons so focus cannot wander onto the map underneath
   * while a question is still open.
   */
  function bindDropConfirmInteractions() {
    var state = dropConfirmState;
    if (!state) return;

    var onKeyDown = function (event) {
      if (!dropConfirmState) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        settleDropConfirm('decline');
        return;
      }
      if (event.key !== 'Tab') return;
      var buttons = dropConfirmButtons();
      if (buttons.length < 2) return;
      var at = buttons.indexOf(event.target);
      // Only the ends need handling; the middle is the browser's own business.
      if (event.shiftKey && at === 0) {
        event.preventDefault();
        focusDropConfirmButton(buttons.length - 1);
      } else if (!event.shiftKey && at === buttons.length - 1) {
        event.preventDefault();
        focusDropConfirmButton(0);
      }
    };

    var onClick = function (event) {
      if (!dropConfirmState) return;
      var target = event.target;
      var button =
        target && typeof target.closest === 'function'
          ? target.closest('[data-drop-confirm]')
          : null;
      if (button) {
        event.preventDefault();
        settleDropConfirm(button.getAttribute('data-drop-confirm'));
        return;
      }
      // A click anywhere else dismisses it, which is a decline.
      if (
        target &&
        typeof target.closest === 'function' &&
        target.closest('[data-ws-map-drop-confirm]')
      ) {
        return;
      }
      settleDropConfirm('decline');
    };

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('keydown', onKeyDown, true);
      document.addEventListener('pointerdown', onClick, true);
      // Native buttons activated with Enter/Space emit click without a pointer.
      // Share the same settle-once handler so keyboard and pointer answers have
      // identical confirmation semantics.
      document.addEventListener('click', onClick, true);
      state.teardown.push(function () {
        document.removeEventListener('keydown', onKeyDown, true);
        document.removeEventListener('pointerdown', onClick, true);
        document.removeEventListener('click', onClick, true);
      });
    }
  }

  /**
   * Put the question on screen and resolve with what the user chose.
   *
   * The coordinate is already saved by the time this runs, so declining is not
   * a failure: the dropped position stands and the prior membership remains.
   */
  function confirmMembershipOnDrop(container, id, el, intent, committed) {
    var leaving = intent.kind === 'leave';
    return new Promise(function (resolve) {
      var opened = openDropConfirm(container, {
        kind: intent.kind,
        el: el,
        groupId: intent.groupId,
        groupName: intent.name,
        wsName: intent.movingName || 'this workspace',
        onConfirm: function () {
          resolve(changeMembershipOnDrop(container, id, intent, committed));
        },
        onDecline: function (options) {
          announce(
            container,
            'Moved to ' +
              formatCoordinate(committed) +
              (leaving ? '. It stays in ' : '. It stays out of ') +
              intent.name +
              '.'
          );
          if (!options || !options.skipRedraw) settleLayout();
          resolve(false);
        }
      });
      if (opened) {
        announce(
          container,
          'Moved to ' +
            formatCoordinate(committed) +
            '. Confirm whether to ' +
            (leaving ? 'remove it from ' : 'move it into ') +
            intent.name +
            '.'
        );
        return;
      }
      // Nothing to render into. The coordinate stands; the membership question
      // goes unasked, and an unasked question is never a yes.
      announce(
        container,
        'Moved to ' +
          formatCoordinate(committed) +
          (leaving ? '. It stays in ' + intent.name + '.' : '')
      );
      settleLayout();
      resolve(false);
    });
  }

  /**
   * Apply the one confirmed hierarchy change produced by a Map drop.
   *
   * Like district Build, this uses the workspace endpoint, never the layout
   * API — that API has no vocabulary for a parent and keeps none. A join sends
   * a target id; moving to top level sends the same empty parent Tree uses.
   *
   * The coordinate is already saved, so failure here is partial rather than
   * total: the workspace stays where it was dropped and retains its old group.
   */
  function changeMembershipOnDrop(container, id, intent, committed) {
    if (typeof fetch !== 'function') return Promise.resolve(false);
    var leaving = intent.kind === 'leave';
    return patchWorkspaceMembership(id, leaving ? '' : intent.groupId)
      .then(function () {
        announce(
          container,
          'Moved to ' +
            formatCoordinate(committed) +
            (leaving ? ' and removed from ' : ' and added to ') +
            intent.name +
            '.'
        );
        // Membership is the host's data, not the Map's: it reloads the tree and
        // re-mounts, which is what redraws district membership and counts.
        notifyHierarchyChanged();
        return true;
      })
      .catch(function () {
        announce(
          container,
          'Moved to ' +
            formatCoordinate(committed) +
            (leaving ? ', but it could not be removed from ' : ', but it could not be added to ') +
            intent.name +
            '. It is still in ' +
            (leaving ? intent.name : 'its previous group') +
            '.'
        );
        settleLayout();
        return false;
      });
  }

  /**
   * Highlight the district a release would drop into (#346 FR-6a).
   *
   * Exactly one at a time, and cleared when the answer is "no group" — a
   * highlight left behind after the pointer moves out would promise a
   * membership change that is no longer going to happen.
   */
  function markDropTarget(container, groupId) {
    if (!container || typeof container.querySelectorAll !== 'function') return;
    var districts = container.querySelectorAll('.ws-map-district[data-group-id]');
    Array.prototype.forEach.call(districts, function (el) {
      if (!el.classList) return;
      el.classList.toggle(
        'is-drop-target',
        !!groupId && el.getAttribute('data-group-id') === groupId
      );
    });
  }

  function markLeaveSource(container, groupId) {
    if (!container || typeof container.querySelectorAll !== 'function') return;
    var districts = container.querySelectorAll('.ws-map-district[data-group-id]');
    Array.prototype.forEach.call(districts, function (el) {
      if (!el.classList) return;
      el.classList.toggle(
        'is-leave-source',
        !!groupId && el.getAttribute('data-group-id') === groupId
      );
    });
  }

  // Hierarchy belongs to workspaces, not layout. Drop and grouped Build share
  // only the request contract; each owns its own partial-success feedback.
  function patchWorkspaceMembership(id, parentId) {
    if (typeof fetch !== 'function') return Promise.reject(new Error('membership unavailable'));
    return fetch('/api/workspaces/' + encodeURIComponent(id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parent_id: parentId })
    }).then(function (response) {
      if (!response || !response.ok) throw new Error('reparent failed');
    });
  }

  /** Tell the host that workspace hierarchy changed underneath it. */
  function notifyHierarchyChanged() {
    var state = lastMount && lastMount.state;
    if (state && typeof state.onHierarchyChanged === 'function') {
      state.onHierarchyChanged();
      return;
    }
    // Every surface already listens for this; it is how Tree's own mutations
    // reach the rest of the page.
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event('ori:workspaces-changed'));
    }
  }

  function bindTileDrag(container, workspaces) {
    // A group's agents move by exactly the building rules: same threshold,
    // snapping, overlap refusal, nearest-free resolution, and one request.
    var tiles = container.querySelectorAll('.ws-map-tile[data-ws-id], .ws-map-unit[data-unit-id]');
    Array.prototype.forEach.call(tiles, function (el) {
      if (!el || typeof el.addEventListener !== 'function') return;
      var nodeIdOf = function () {
        return el.getAttribute('data-ws-id') || el.getAttribute('data-unit-id') || '';
      };

      el.addEventListener('pointerdown', function (event) {
        if (layoutState.status !== 'ready' || !moveModeEnabled) return;
        if (event.button != null && event.button !== 0) return;
        // The checkbox and modifier-clicks belong to bulk selection, and must
        // never start a spatial move (FR-76).
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        if (event.target && event.target.closest && event.target.closest('[data-ws-check]')) return;
        if (event.target?.closest?.('[data-map-ideas]')) return;
        if (event.target && event.target.closest && event.target.closest('[data-map-update-route]'))
          return;
        // Same for the harvest pile: pressing it opens the popover, and a press
        // that also began dragging the building would make the popover appear
        // somewhere the tile no longer is (city-economy FR37).
        if (event.target && event.target.closest && event.target.closest('[data-harvest-pile]')) {
          return;
        }
        var id = nodeIdOf();
        var origin = committedAnchor(id);
        if (!id || !origin) return;
        dragState = {
          id: id,
          el: el,
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          origin: origin,
          candidate: origin,
          moved: false
        };
        if (el.setPointerCapture) el.setPointerCapture(event.pointerId);
      });

      el.addEventListener('pointermove', function (event) {
        if (!dragState || dragState.el !== el || event.pointerId !== dragState.pointerId) return;
        var dx = event.clientX - dragState.startX;
        var dy = event.clientY - dragState.startY;
        if (!dragState.moved) {
          if (Math.abs(dx) < PAN_THRESHOLD && Math.abs(dy) < PAN_THRESHOLD) return;
          dragState.moved = true;
          if (el.classList) el.classList.add('is-dragging');
          announce(container, 'Moving. Release to drop, or press Escape to cancel.');
        }
        if (event.preventDefault) event.preventDefault();
        // Screen movement becomes world movement through the current camera, so
        // a drag tracks the pointer at any zoom (FR-67).
        var moved = {
          x: dragState.origin.x + dx / camera.zoom,
          y: dragState.origin.y + dy / camera.zoom
        };
        dragState.candidate = snapPoint(moved, !!event.altKey);
        // Only the dragged element is touched: no re-render, no request
        // (FR-65, FR-69, FR-122).
        placeElement(el, dragState.candidate);
        var blocked = wouldOverlapOccupied(dragState.candidate, dragState.id);
        if (el.classList) el.classList.toggle('is-blocked', blocked);
        // On a group page a drag only ever repositions: there is no other
        // district to join and leaving is a Home, Tree, or Details-panel action
        // (group-map-build FR-12), so no membership intent is shown or resolved.
        if (scopeGroupId) {
          dragState.intent = { kind: 'none' };
          setDragReadout(
            container,
            dragState.candidate,
            blocked ? MOVE_BLOCKED_INSTRUCTION : undefined,
            'none'
          );
          return;
        }
        // Show what releasing here would MEAN, not just where it would land. A
        // drop that changes which group a workspace belongs to must never be a
        // surprise discovered afterwards (#346 FR-6a).
        var intent = blocked
          ? { kind: 'none' }
          : dropMembershipIntent(dragState.id, dragState.candidate, workspaces, lastWorldLayout);
        markDropTarget(container, intent.kind === 'join' ? intent.groupId : '');
        if (el.classList) el.classList.toggle('is-leaving', intent.kind === 'leave');
        dragState.intent = intent;
        setDragReadout(
          container,
          dragState.candidate,
          blocked
            ? MOVE_BLOCKED_INSTRUCTION
            : intent.kind === 'join'
              ? 'Release to move this workspace into ' + intent.name + '.'
              : intent.kind === 'leave'
                ? 'Release to remove this workspace from ' + intent.name + '.'
                : undefined,
          intent.kind
        );
      });

      function finish(event, cancelled) {
        if (!dragState || dragState.el !== el) return;
        if (event && event.pointerId != null && event.pointerId !== dragState.pointerId) return;
        var state = dragState;
        dragState = null;
        if (
          el.releasePointerCapture &&
          el.hasPointerCapture &&
          el.hasPointerCapture(state.pointerId)
        ) {
          el.releasePointerCapture(state.pointerId);
        }
        if (el.classList) {
          el.classList.remove('is-dragging');
          el.classList.remove('is-blocked');
          el.classList.remove('is-leaving');
        }
        // Every exit path clears it — up, cancel, Escape — so a district can
        // never be left advertising a drop that already happened or was
        // abandoned.
        markDropTarget(container, '');
        setDragReadout(container, null);
        if (!state.moved) return;
        // A gesture that became a drag must not also read as a click (FR-66).
        suppressClickFor = state.id;
        if (cancelled) {
          placeElement(el, state.origin);
          announce(
            container,
            'Move cancelled. The ' + movedNoun(state.id) + ' is back where it was.'
          );
          return;
        }
        var target = resolveDropAnchor(state.id, state.candidate);
        if (target.resolved) {
          placeElement(el, target);
          announce(container, 'That spot was taken; moved to the nearest free one.');
        }
        if (scopeGroupId) {
          commitMove(container, state.id, el, target, state.origin, { kind: 'none' });
          return;
        }
        // Resolve membership against the frames as they stand NOW, before the
        // move is committed and they follow the workspace (#346 FR-6a).
        var intent = dropMembershipIntent(state.id, target, workspaces, lastWorldLayout);
        commitMove(container, state.id, el, target, state.origin, intent);
      }

      el.addEventListener('pointerup', function (event) {
        finish(event, false);
      });
      el.addEventListener('pointercancel', function (event) {
        finish(event, true);
      });
      el.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && dragState && dragState.el === el) finish(null, true);
      });
      // Runs before the selection handler bound in bindTiles, so a drop is
      // swallowed rather than re-selecting or opening the workspace.
      el.addEventListener(
        'click',
        function (event) {
          if (!suppressClickFor || suppressClickFor !== nodeIdOf()) return;
          suppressClickFor = null;
          if (event.preventDefault) event.preventDefault();
          if (event.stopPropagation) event.stopPropagation();
          if (event.stopImmediatePropagation) event.stopImmediatePropagation();
        },
        true
      );
    });
  }

  // setDragReadout shows the live candidate coordinate during a move. It shares
  // the banner with Build mode but never its words: a user dragging a building
  // must not be told to "choose where to build" (FR-68).
  function setDragReadout(container, point, instruction, membershipKind) {
    var readout = container.querySelector('[data-map-build-coords]');
    var banner = container.querySelector('[data-map-build-banner]');
    if (!readout || !banner) return;
    if (!point) {
      banner.hidden = true;
      if (banner.classList) {
        banner.classList.remove('is-blocked');
        banner.classList.remove('is-leaving');
      }
      return;
    }
    banner.hidden = false;
    // The banner itself carries the same red signal as the tile/district
    // outline — driven by which instruction it's showing, so every call site
    // that already passes MOVE_BLOCKED_INSTRUCTION gets this for free.
    if (banner.classList) {
      banner.classList.toggle('is-blocked', instruction === MOVE_BLOCKED_INSTRUCTION);
      banner.classList.toggle('is-leaving', membershipKind === 'leave');
    }
    setBannerMode(container, instruction || MOVE_INSTRUCTION, false);
    readout.textContent = candidateLabel(point);
  }

  // setBannerMode swaps the banner's instruction. The banner belongs to moving
  // now that build is not a mode: a move is cancelled with Escape or by
  // dropping, so it offers no button of its own.
  function setBannerMode(container, instruction) {
    var text = container.querySelector('[data-map-build-text]');
    if (text) text.textContent = instruction;
  }

  // ---------- moving districts ----------
  //
  // A cluster move is one world-space delta applied to the group and every
  // visible descendant, preserving all relative spacing (FR-86). It is a
  // presentation move: `parent_id` is never in the payload, so no arrangement
  // of buildings can change who belongs to what (FR-8).

  var clusterDrag = null;

  /**
   * The group's members, with their live anchors.
   *
   * Hidden descendants of a collapsed district are included (with no element to
   * preview). They still have to travel with the district and still have to be
   * checked for where they land, even though nothing is drawn for them —
   * otherwise collapsing a group would be a way to move buildings onto other
   * buildings without the Map noticing (#346 FR-113, and task 5.7's
   * "hidden descendant footprints").
   */
  function clusterMembers(container, groupId) {
    if (!lastWorldLayout) return [];
    var members = [];
    var visit = function (node, hidden) {
      // Moving a district moves its sub-districts' buildings with it.
      if (!nodeInDistrict(node, groupId, lastWorldLayout)) return;
      members.push({
        id: node.id,
        hidden: hidden,
        el: hidden ? null : container.querySelector('.ws-map-tile[data-ws-id="' + node.id + '"]'),
        origin: committedAnchor(node.id) || { x: node.x, y: node.y }
      });
    };
    lastWorldLayout.nodes.forEach(function (node) {
      visit(node, false);
    });
    (lastWorldLayout.hiddenNodes || []).forEach(function (node) {
      visit(node, true);
    });
    return members;
  }

  /**
   * The point a district drag snaps against.
   *
   * Not the frame corner. A district's corner is its top-left member inset by
   * the district padding (#346), so it sits half a gutter off the grid by
   * construction — snapping *it* to the grid would push every member off the
   * grid instead of onto it. The promise "with snapping on, a dragged district
   * lands on the grid" is really about its buildings, so the top-left member
   * anchor is what gets snapped and the frame follows by the same delta. An
   * empty district has no members to speak for it and snaps by its own corner.
   */
  function clusterSnapOrigin(members, frameCorner) {
    if (!members || !members.length) return frameCorner;
    var x = Infinity;
    var y = Infinity;
    members.forEach(function (member) {
      if (member.origin.x < x) x = member.origin.x;
      if (member.origin.y < y) y = member.origin.y;
    });
    return { x: x, y: y };
  }

  /**
   * Would this delta drop a cluster member on top of a building outside it?
   *
   * Overlap, not just exact-anchor equality, counts as a collision here too
   * (same footprint rule as resolveDropAnchor) — otherwise a group drag could
   * still bury an outside building under a member's box. A cluster collision
   * is refused rather than resolved: nudging one member would shear the
   * district, and moving the resident building would move something the user
   * never touched (FR-88).
   */
  function clusterCollides(groupId, members, delta) {
    var inCluster = Object.create(null);
    inCluster[groupId] = true;
    members.forEach(function (member) {
      inCluster[member.id] = true;
    });
    var occupied = [];
    if (lastWorldLayout) {
      lastWorldLayout.nodes.forEach(function (node) {
        if (inCluster[node.id]) return;
        occupied.push(committedAnchor(node.id) || { x: node.x, y: node.y });
      });
    }
    var buriesBuilding = members.some(function (member) {
      var candidate = { x: member.origin.x + delta.x, y: member.origin.y + delta.y };
      return occupied.some(function (anchor) {
        return footprintsOverlap(candidate, anchor);
      });
    });
    if (buriesBuilding) return true;

    // The frame travels with the cluster, so it has to be checked where it is
    // going too (#346 FR-84). A district whose buildings all land in clear space
    // can still arrive with its outline drawn around someone else's workspace,
    // and that outline is a claim about membership.
    var district = renderedDistrict(groupId);
    if (!district) return false;
    var translated = {
      x: district.x + delta.x,
      y: district.y + delta.y,
      width: district.width,
      height: district.height
    };
    return frameConflict(translated, groupId, lastWorldLayout).blocked;
  }

  function previewCluster(state, delta) {
    placeElement(state.districtEl, {
      x: state.districtOrigin.x + delta.x,
      y: state.districtOrigin.y + delta.y
    });
    state.members.forEach(function (member) {
      placeElement(member.el, { x: member.origin.x + delta.x, y: member.origin.y + delta.y });
    });
  }

  function restoreCluster(state) {
    previewCluster(state, { x: 0, y: 0 });
  }

  /**
   * Mirror .is-blocked onto the district AND every member tile, not just the
   * district's own border — the member tiles are the opaque things actually
   * covering whatever they'd land on, so they're what needs to go
   * translucent for that building to show through (see .ws-map-tile.is-
   * blocked's opacity in workspace-map.css).
   */
  function setClusterBlocked(state, blocked) {
    if (state.districtEl && state.districtEl.classList) {
      state.districtEl.classList.toggle('is-blocked', blocked);
    }
    (state.members || []).forEach(function (member) {
      if (member.el && member.el.classList) {
        member.el.classList.toggle('is-blocked', blocked);
      }
    });
  }

  /**
   * Materialize automatic anchors before translating one cluster.
   *
   * The moving group and members have to be pinned because the server
   * deliberately skips unsaved anchors during translate_group. Unrelated
   * automatic records have to be pinned too: introducing saved cluster anchors
   * changes the deterministic fallback seed, so leaving outsiders automatic
   * would make them reflow after redraw even though the gesture never touched
   * them. One snapshot and one transaction therefore preserve every current
   * world anchor while the following operation moves only this cluster.
   *
   * Anchors this layout snapshot already knows as saved are omitted, avoiding
   * redundant coordinate rewrites before the server applies the shared delta.
   */
  function clusterMovePins(state) {
    var positions = automaticLayoutPins();
    var pin = function (id, point) {
      if (!id || !point || layoutState.positions[id]) return;
      positions[id] = { x: point.x, y: point.y };
    };

    // automaticLayoutPins normally contains the whole cluster. Keep the drag
    // snapshot as a fallback for a partial test/DOM snapshot, and to document
    // that translate_group requires each unsaved member to exist server-side.
    pin(state.groupId, state.districtOrigin);
    (state.members || []).forEach(function (member) {
      pin(member.id, member.origin);
    });
    return positions;
  }

  /**
   * Commit a cluster move.
   *
   * The client sends one atomic patch. Any automatic fallback anchors are
   * materialized first; then the server resolves the district's current
   * members and translates their latest saved anchors inside the same
   * transaction, so the whole cluster lands or none of it does (FR-87).
   */
  function commitClusterMove(container, state, delta) {
    var operations = [];
    var pins = clusterMovePins(state);
    if (Object.keys(pins).length) {
      operations.push({ op: 'set_positions', positions: pins });
    }
    operations.push({
      op: 'translate_group',
      group_id: state.groupId,
      delta: { x: delta.x, y: delta.y }
    });
    return patchLayout(operations)
      .then(function () {
        announce(container, 'District moved. Every workspace kept its place inside it.');
        pendingFocusId = '';
        settleLayout();
        return true;
      })
      .catch(function () {
        // Every prior anchor comes back together — a district cannot be left
        // half-moved (FR-87).
        restoreCluster(state);
        announce(
          container,
          'That district move could not be saved. Everything is back where it was.'
        );
        return false;
      });
  }

  /**
   * Pointer and keyboard resizing, bound to the screen-space handles.
   *
   * Pointer capture keeps the gesture alive when the pointer outruns the handle,
   * and every exit — up, cancel, Escape — releases it, so the map can never be
   * left stuck mid-resize (FR-65). Nothing persists on pointer-move: the whole
   * gesture is one preview and one PATCH (FR-60, FR-63).
   */
  function bindResizeHandles(container) {
    var handles = container.querySelectorAll('[data-resize-handle]');
    Array.prototype.forEach.call(handles, function (handle) {
      if (!handle || typeof handle.addEventListener !== 'function') return;
      var edge = handle.getAttribute('data-resize-handle');

      handle.addEventListener('pointerdown', function (event) {
        if (event.button != null && event.button !== 0) return;
        var state = beginResize(container, selectedId, edge, 'pointer');
        if (!state) return;
        state.pointerId = event.pointerId;
        state.startX = event.clientX;
        state.startY = event.clientY;
        state.initiator = handle;
        if (handle.setPointerCapture) handle.setPointerCapture(event.pointerId);
        if (event.stopPropagation) event.stopPropagation();
        // Suppress text selection and page scrolling for this gesture only
        // (FR-166).
        if (event.preventDefault) event.preventDefault();
      });

      handle.addEventListener('pointermove', function (event) {
        if (!resizeState || resizeState.mode !== 'pointer') return;
        if (resizeState.initiator !== handle) return;
        if (event.pointerId !== resizeState.pointerId) return;
        if (event.preventDefault) event.preventDefault();
        updateResize(
          {
            x: (event.clientX - resizeState.startX) / camera.zoom,
            y: (event.clientY - resizeState.startY) / camera.zoom
          },
          // Option on Apple platforms, Alt elsewhere — one gesture, and the
          // saved snap preference is untouched (FR-62).
          { snapBypassed: !!event.altKey }
        );
      });

      function releasePointer() {
        if (
          handle.releasePointerCapture &&
          handle.hasPointerCapture &&
          resizeState &&
          handle.hasPointerCapture(resizeState.pointerId)
        ) {
          handle.releasePointerCapture(resizeState.pointerId);
        }
      }

      handle.addEventListener('pointerup', function (event) {
        if (!resizeState || resizeState.mode !== 'pointer') return;
        if (resizeState.initiator !== handle) return;
        if (event && event.pointerId != null && event.pointerId !== resizeState.pointerId) return;
        releasePointer();
        void commitResize();
      });

      handle.addEventListener('pointercancel', function () {
        if (!resizeState || resizeState.initiator !== handle) return;
        releasePointer();
        cancelResize('Resize cancelled.');
      });

      // Keyboard resizing from a focused handle (FR-70 – FR-73).
      handle.addEventListener('keydown', function (event) {
        if (!event) return;
        var key = event.key;
        if (!resizeState || resizeState.initiator !== handle) {
          if (key !== 'Enter' && key !== ' ' && key !== 'Spacebar') return;
          var started = beginResize(container, selectedId, edge, 'keyboard');
          if (!started) return;
          started.initiator = handle;
          started.step = { x: 0, y: 0 };
          if (event.preventDefault) event.preventDefault();
          return;
        }
        if (key === 'Escape') {
          if (event.preventDefault) event.preventDefault();
          if (event.stopPropagation) event.stopPropagation();
          cancelResize('Resize cancelled. The group is back at its saved size.');
          return;
        }
        if (key === 'Enter') {
          if (event.preventDefault) event.preventDefault();
          void commitResize();
          return;
        }
        var direction = ARROW_DIRECTIONS[key];
        if (!direction) return;
        if (event.preventDefault) event.preventDefault();
        // One snap step, or one world unit when snapping is bypassed; Shift
        // moves four normal steps (FR-71, FR-72).
        var bypass = !!event.altKey;
        var unit = layoutState.snapToGrid && !bypass ? SNAP_STEP : 1;
        var magnitude = unit * (event.shiftKey ? 4 : 1);
        resizeState.step = {
          x: resizeState.step.x + direction.x * magnitude,
          y: resizeState.step.y + direction.y * magnitude
        };
        updateResize(resizeState.step, { snapBypassed: bypass });
      });
    });
  }

  var ARROW_DIRECTIONS = {
    ArrowLeft: { x: -1, y: 0 },
    ArrowRight: { x: 1, y: 0 },
    ArrowUp: { x: 0, y: -1 },
    ArrowDown: { x: 0, y: 1 }
  };

  function bindDistrictDrag(container) {
    var districts = container.querySelectorAll('.ws-map-district[data-group-id]');
    Array.prototype.forEach.call(districts, function (district) {
      if (!district || typeof district.addEventListener !== 'function') return;
      var groupId = district.getAttribute('data-group-id');
      var handle = district.querySelector('[data-group-drag]');
      // The visible Move button remains the explicit, focusable affordance. The
      // district itself is a second pointer target so dragging its border or
      // empty fill moves the group instead of panning the entire map. Child
      // tiles and header controls remain independent because a surface gesture
      // starts only when the district itself is the event target.
      var initiators = handle ? [handle, district] : [district];

      initiators.forEach(function (initiator) {
        var isSurface = initiator === district;

        initiator.addEventListener('pointerdown', function (event) {
          if (layoutState.status !== 'ready' || !moveModeEnabled) return;
          if (event.button != null && event.button !== 0) return;
          if (isSurface && event.target !== district) return;
          var origin = committedAnchor(groupId);
          if (!groupId || !origin) return;
          var members = clusterMembers(container, groupId);
          clusterDrag = {
            groupId: groupId,
            handle: initiator,
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            districtEl: district,
            districtOrigin: origin,
            snapOrigin: clusterSnapOrigin(members, origin),
            members: members,
            delta: { x: 0, y: 0 },
            moved: false
          };
          if (initiator.setPointerCapture) initiator.setPointerCapture(event.pointerId);
          if (event.stopPropagation) event.stopPropagation();
          // Suppress the browser's own drag/selection behaviour so the gesture
          // moves the district instead of highlighting nearby text.
          if (event.preventDefault) event.preventDefault();
        });

        initiator.addEventListener('pointermove', function (event) {
          if (!clusterDrag || clusterDrag.handle !== initiator) return;
          if (event.pointerId !== clusterDrag.pointerId) return;
          var dx = event.clientX - clusterDrag.startX;
          var dy = event.clientY - clusterDrag.startY;
          if (!clusterDrag.moved) {
            if (Math.abs(dx) < PAN_THRESHOLD && Math.abs(dy) < PAN_THRESHOLD) return;
            clusterDrag.moved = true;
            if (clusterDrag.districtEl && clusterDrag.districtEl.classList) {
              clusterDrag.districtEl.classList.add('is-dragging');
            }
          }
          if (event.preventDefault) event.preventDefault();
          var raw = { x: dx / camera.zoom, y: dy / camera.zoom };
          var snapOrigin = clusterDrag.snapOrigin;
          var snappedTarget = snapPoint(
            { x: snapOrigin.x + raw.x, y: snapOrigin.y + raw.y },
            !!event.altKey
          );
          clusterDrag.delta = {
            x: snappedTarget.x - snapOrigin.x,
            y: snappedTarget.y - snapOrigin.y
          };
          previewCluster(clusterDrag, clusterDrag.delta);
          var blocked = clusterCollides(
            clusterDrag.groupId,
            clusterDrag.members,
            clusterDrag.delta
          );
          setClusterBlocked(clusterDrag, blocked);
          // The readout describes where the district itself lands, which is the
          // thing being dragged, even though the grid snap was taken from its
          // top-left member.
          setDragReadout(
            container,
            {
              x: clusterDrag.districtOrigin.x + clusterDrag.delta.x,
              y: clusterDrag.districtOrigin.y + clusterDrag.delta.y
            },
            blocked ? MOVE_BLOCKED_INSTRUCTION : undefined
          );
        });

        function finish(event, cancelled) {
          if (!clusterDrag || clusterDrag.handle !== initiator) return;
          if (event && event.pointerId != null && event.pointerId !== clusterDrag.pointerId) return;
          var state = clusterDrag;
          clusterDrag = null;
          if (
            initiator.releasePointerCapture &&
            initiator.hasPointerCapture &&
            initiator.hasPointerCapture(state.pointerId)
          ) {
            initiator.releasePointerCapture(state.pointerId);
          }
          if (state.districtEl && state.districtEl.classList) {
            state.districtEl.classList.remove('is-dragging');
          }
          setClusterBlocked(state, false);
          setDragReadout(container, null);
          if (!state.moved) return;
          if (cancelled) {
            restoreCluster(state);
            announce(container, 'District move cancelled.');
            return;
          }
          if (clusterCollides(state.groupId, state.members, state.delta)) {
            restoreCluster(state);
            announce(
              container,
              'That would land a workspace on top of one outside this district. The district is back where it was.'
            );
            return;
          }
          commitClusterMove(container, state, state.delta);
        }

        initiator.addEventListener('pointerup', function (event) {
          finish(event, false);
        });
        initiator.addEventListener('pointercancel', function (event) {
          finish(event, true);
        });
        initiator.addEventListener('keydown', function (event) {
          if (event.key === 'Escape' && clusterDrag && clusterDrag.handle === initiator) {
            finish(null, true);
          }
        });
      });
    });
  }

  // ---------- keyboard move ----------
  //
  // The same commit contract as a drag, reachable without a pointer (FR-77).

  var moveState = null;

  // isDistrictId reports whether the selection is a group district rather than a
  // building, which decides whether a keyboard move carries one anchor or a
  // whole cluster (FR-93).
  function isDistrictId(id) {
    if (!lastWorldLayout) return false;
    return lastWorldLayout.districts.some(function (district) {
      return district.id === id;
    });
  }

  function startKeyboardMove(container) {
    if (layoutState.status !== 'ready') {
      announce(container, 'Positions cannot be saved right now, so moving is unavailable');
      return;
    }
    var anchor = selectedNodeAnchor();
    if (!selectedId || !anchor) {
      announce(container, 'Select a workspace or group first');
      return;
    }
    if (isDistrictId(selectedId)) {
      // A selected group moves as the same cluster the drag handle moves, with
      // the same commit-or-cancel contract (FR-93).
      moveState = {
        cluster: {
          groupId: selectedId,
          districtEl: container.querySelector(
            '.ws-map-district[data-group-id="' + selectedId + '"]'
          ),
          districtOrigin: anchor,
          members: clusterMembers(container, selectedId)
        },
        origin: anchor,
        candidate: anchor
      };
    } else {
      moveState = {
        id: selectedId,
        el: container.querySelector('.ws-map-tile[data-ws-id="' + selectedId + '"]'),
        origin: anchor,
        candidate: anchor
      };
    }
    var banner = container.querySelector('[data-map-build-banner]');
    if (banner) banner.hidden = false;
    setDragReadout(container, anchor, KEYBOARD_MOVE_INSTRUCTION);
    announce(
      container,
      (moveState.cluster ? 'Moving this district from ' : 'Moving from ') +
        formatCoordinate(anchor) +
        '. Arrow keys move, Enter saves, Escape cancels.'
    );
  }

  function startUnitKeyboardMove(container, el) {
    if (layoutState.status !== 'ready') {
      announce(container, 'Positions cannot be saved right now, so moving is unavailable');
      return;
    }
    var id = el.getAttribute('data-unit-id');
    var anchor = committedAnchor(id);
    if (!id || !anchor) return;
    moveState = { id: id, el: el, origin: anchor, candidate: anchor };
    var banner = container.querySelector('[data-map-build-banner]');
    if (banner) banner.hidden = false;
    setDragReadout(container, anchor, KEYBOARD_MOVE_INSTRUCTION);
    announce(
      container,
      'Moving this agent from ' +
        formatCoordinate(anchor) +
        '. Arrow keys move, Enter saves, Escape cancels.'
    );
  }

  function endKeyboardMove(container, commit) {
    if (!moveState) return;
    var state = moveState;
    moveState = null;
    setDragReadout(container, null);
    var banner = container.querySelector('[data-map-build-banner]');
    if (banner) banner.hidden = true;
    if (state.cluster) {
      setClusterBlocked(state.cluster, false);
    } else if (state.el && state.el.classList) {
      state.el.classList.remove('is-blocked');
    }

    if (state.cluster) {
      var delta = {
        x: state.candidate.x - state.origin.x,
        y: state.candidate.y - state.origin.y
      };
      if (!commit) {
        restoreCluster(state.cluster);
        announce(container, 'Move cancelled. The district is back where it was.');
        return;
      }
      if (clusterCollides(state.cluster.groupId, state.cluster.members, delta)) {
        restoreCluster(state.cluster);
        announce(
          container,
          'That would land a workspace on top of one outside this district. The district is back where it was.'
        );
        return;
      }
      commitClusterMove(container, state.cluster, delta);
      return;
    }

    if (!commit) {
      placeElement(state.el, state.origin);
      announce(container, 'Move cancelled. The ' + movedNoun(state.id) + ' is back where it was.');
      return;
    }
    var target = resolveDropAnchor(state.id, state.candidate);
    // A group page never changes membership (FR-12); Home resolves intent.
    commitMove(
      container,
      state.id,
      state.el,
      target,
      state.origin,
      scopeGroupId ? { kind: 'none' } : undefined
    );
  }

  function handleMoveKey(container, event) {
    if (!moveState) return false;
    var step = layoutState.snapToGrid ? SNAP_STEP : 1;
    if (event.shiftKey) step *= 10;
    var candidate = moveState.candidate;
    var next = null;
    switch (event.key) {
      case 'ArrowLeft':
        next = { x: candidate.x - step, y: candidate.y };
        break;
      case 'ArrowRight':
        next = { x: candidate.x + step, y: candidate.y };
        break;
      case 'ArrowUp':
        next = { x: candidate.x, y: candidate.y - step };
        break;
      case 'ArrowDown':
        next = { x: candidate.x, y: candidate.y + step };
        break;
      case 'Enter':
        endKeyboardMove(container, true);
        return true;
      case 'Escape':
        endKeyboardMove(container, false);
        return true;
      default:
        return false;
    }
    moveState.candidate = next;
    var blocked;
    if (moveState.cluster) {
      var delta = { x: next.x - moveState.origin.x, y: next.y - moveState.origin.y };
      previewCluster(moveState.cluster, delta);
      blocked = clusterCollides(moveState.cluster.groupId, moveState.cluster.members, delta);
      setClusterBlocked(moveState.cluster, blocked);
    } else {
      placeElement(moveState.el, next);
      blocked = wouldOverlapOccupied(next, moveState.id);
      if (moveState.el && moveState.el.classList) {
        moveState.el.classList.toggle('is-blocked', blocked);
      }
    }
    setDragReadout(container, next, blocked ? MOVE_BLOCKED_INSTRUCTION : KEYBOARD_MOVE_INSTRUCTION);
    announce(container, 'Candidate ' + candidateLabel(next));
    return true;
  }

  // ---------- reset and undo ----------
  //
  // Reset Layout clears the user's arrangement, not their workspaces. It is
  // separate from Reset View in name, in placement, and in what it touches
  // (FR-109, FR-111).

  // The exact position set as it stood before the last reset, held in memory
  // for the session. A permanent history table would be a lot of machinery for
  // one undo of one action (FR-112).
  var undoSnapshot = null;

  function resetLayout(container) {
    if (layoutState.status !== 'ready') {
      announce(container, 'Positions cannot be saved right now, so Reset layout is unavailable');
      return;
    }
    var count = Object.keys(layoutState.positions).length;
    // The copy has to name everything this clears, now that it clears more than
    // anchors — and everything it does not, so nobody avoids Reset layout for
    // fear of losing the colours they picked (#346 FR-186).
    var districts = Object.keys(layoutState.groups).filter(function (id) {
      var record = layoutState.groups[id];
      return record.sizingMode === 'custom' || record.collapsed;
    }).length;
    var message =
      'Reset the map layout?\n\n' +
      'Every workspace and district goes back to an automatic position and size, and any ' +
      'collapsed group is reopened. ' +
      'Nothing is deleted, renamed, regrouped or reordered — only where things sit on your map changes. ' +
      'Your group colours and themes, and your Snap to Grid setting, are kept, and you can undo ' +
      'this during this session.' +
      (count
        ? '\n\n' + count + ' saved position' + (count === 1 ? '' : 's') + ' will be cleared.'
        : '') +
      (districts
        ? (count ? ' ' : '\n\n') +
          districts +
          ' district' +
          (districts === 1 ? '' : 's') +
          ' will return to automatic sizing.'
        : '');
    if (
      typeof window !== 'undefined' &&
      typeof window.confirm === 'function' &&
      !window.confirm(message)
    ) {
      return;
    }

    // Snapshot before asking the server, so Undo restores exactly what was
    // there rather than whatever survived the reset. Since #346 a layout is
    // more than anchors: the districts' custom rectangles, sizing modes, and
    // collapsed states are cleared too, so they have to be remembered too or
    // Undo would return the buildings and leave every district automatic and
    // open (FR-187).
    var snapshot = captureGeometrySnapshot();

    deleteLayout()
      .then(function () {
        undoSnapshot = snapshot;
        layoutState.positions = Object.create(null);
        // Appearance is deliberately untouched by a reset, so only the geometry
        // half of each stored record is cleared locally (FR-186).
        Object.keys(layoutState.groups).forEach(function (id) {
          var record = layoutState.groups[id];
          record.sizingMode = 'auto';
          record.frame = null;
          record.collapsed = false;
          if (isDefaultPresentation(record)) delete layoutState.groups[id];
        });
        announce(
          container,
          'Layout reset. Every workspace and district is back to an automatic position and size; ' +
            'your colours, themes, and Snap to Grid setting are unchanged. Undo reset is available.'
        );
        settleLayout();
        fitAll(lastMount ? lastMount.container : container);
      })
      .catch(function () {
        // A failed reset changes nothing, and says so (FR-112, FR-188).
        announce(container, 'The layout could not be reset. Everything is still where it was.');
      });
  }

  /** The exact geometry a reset is about to clear (#346 FR-187). */
  function captureGeometrySnapshot() {
    var positions = {};
    Object.keys(layoutState.positions).forEach(function (id) {
      positions[id] = { x: layoutState.positions[id].x, y: layoutState.positions[id].y };
    });
    var groups = {};
    Object.keys(layoutState.groups).forEach(function (id) {
      var record = layoutState.groups[id];
      // Appearance is not captured: a reset never takes it away, so an Undo has
      // nothing to put back — and carrying it would let an Undo silently revert
      // a colour chosen after the reset.
      var geometry = { sizing_mode: record.sizingMode, collapsed: record.collapsed };
      if (record.sizingMode === 'custom' && record.frame) {
        geometry.frame = {
          x: record.frame.x,
          y: record.frame.y,
          width: record.frame.width,
          height: record.frame.height
        };
      }
      groups[id] = geometry;
    });
    return { positions: positions, groups: groups };
  }

  function undoReset(container) {
    if (!undoSnapshot) return;
    var snapshot = undoSnapshot;
    patchLayout([
      { op: 'restore_geometry', positions: snapshot.positions, groups: snapshot.groups }
    ])
      .then(function () {
        undoSnapshot = null;
        Object.keys(snapshot.positions).forEach(function (id) {
          layoutState.positions[id] = snapshot.positions[id];
        });
        announce(container, 'Reset undone. Every workspace and district is back the way it was.');
        settleLayout();
        // Reset framed the automatic layout on its way out, so without this the
        // restored arrangement lands wherever that camera is still looking —
        // usually at empty world. An Undo that appears to have done nothing is
        // indistinguishable from one that failed.
        fitAll(lastMount ? lastMount.container : container);
      })
      .catch(function () {
        // The post-reset state is still valid and still saved; only the undo
        // failed, so the offer stays (FR-112, FR-188).
        announce(
          container,
          'That could not be undone. The reset layout is unchanged — try Undo reset again.'
        );
      });
  }

  function deleteLayout() {
    if (typeof fetch !== 'function') return Promise.reject(new Error('unavailable'));
    return fetch(LAYOUT_ENDPOINT, {
      method: 'DELETE',
      headers: { Accept: 'application/json' }
    }).then(function (response) {
      if (!response || !response.ok) throw new Error('workspace map layout reset failed');
      return response.json();
    });
  }

  function bindResetLayout(container) {
    var reset = container.querySelector('[data-map-reset-layout]');
    if (reset && reset.addEventListener) {
      reset.addEventListener('click', function () {
        resetLayout(container);
      });
    }
    var undo = container.querySelector('[data-map-undo-reset]');
    if (undo) {
      undo.hidden = !undoSnapshot;
      if (undo.addEventListener) {
        undo.addEventListener('click', function () {
          undoReset(container);
        });
      }
    }
    var help = container.querySelector('[data-map-help]');
    var panel = container.querySelector('[data-map-help-panel]');
    if (help && panel && help.addEventListener) {
      help.addEventListener('click', function () {
        // Home's help is one of the dock's two disclosures, so it goes through
        // the one open/closed authority that keeps it and Arrange exclusive.
        if (homeDockMode()) {
          setDockPanel(container, dockPanel === 'help' ? '' : 'help');
          return;
        }
        panel.hidden = !panel.hidden;
        if (help.setAttribute) help.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
      });
    }
  }

  // ---------- Home's control dock ----------

  /**
   * Open one Home dock disclosure, or none ('').
   *
   * Only one is ever open, so help and Arrange never stack. When the panel
   * holding focus closes, focus moves to that panel's trigger first — a hidden
   * control must never keep focus — and `focusTrigger` does the same for an
   * explicit dismissal such as Escape.
   */
  function setDockPanel(container, next, options) {
    if (!container || typeof container.querySelector !== 'function') return;
    var opts = options || {};
    var closing = dockPanel;
    dockPanel = next === 'arrange' || next === 'help' ? next : '';
    var panels = {
      arrange: container.querySelector('[data-map-arrange-panel]'),
      help: container.querySelector('[data-map-help-panel]')
    };
    var triggers = {
      arrange: container.querySelector('[data-map-arrange]'),
      help: container.querySelector('[data-map-help]')
    };
    var focusBack = null;
    if (closing && closing !== dockPanel) {
      var closingPanel = panels[closing];
      var active = typeof document !== 'undefined' ? document.activeElement : null;
      var heldFocus =
        !!active &&
        !!closingPanel &&
        typeof closingPanel.contains === 'function' &&
        closingPanel.contains(active);
      if (opts.focusTrigger || heldFocus) focusBack = triggers[closing];
    }
    ['arrange', 'help'].forEach(function (name) {
      if (panels[name]) panels[name].hidden = dockPanel !== name;
      if (triggers[name] && triggers[name].setAttribute) {
        triggers[name].setAttribute('aria-expanded', dockPanel === name ? 'true' : 'false');
      }
    });
    if (focusBack && typeof focusBack.focus === 'function') focusBack.focus();
  }

  // Escape inside the dock or an open disclosure closes that disclosure and
  // returns focus to its trigger. An active gesture keeps its priority: while
  // a move, drag, resize, or reviewed placement is in progress, Escape is left
  // to cancel that rather than silently closing a panel instead.
  function handleDockKey(container, event) {
    if (!event || event.key !== 'Escape' || !dockPanel) return;
    if (
      dragState ||
      clusterDrag ||
      resizeState ||
      moveState ||
      (placementSession && placementSession.container === container)
    ) {
      return;
    }
    if (event.preventDefault) event.preventDefault();
    // One Escape closes one thing: Home's own Escape handling (header flyouts)
    // must not also run for this press.
    if (event.stopPropagation) event.stopPropagation();
    setDockPanel(container, '', { focusTrigger: true });
  }

  function bindHomeDock(container) {
    if (!homeDockMode()) return;
    var arrange = container.querySelector('[data-map-arrange]');
    if (arrange && arrange.addEventListener) {
      arrange.addEventListener('click', function () {
        setDockPanel(container, dockPanel === 'arrange' ? '' : 'arrange');
      });
    }
    // The visible Fit all is the SAME action as the canvas menu's: the same
    // framing, the same limits, the same announcement — and, like every camera
    // action, it saves only the camera, never a building position.
    var fit = container.querySelector('[data-map-fit]');
    if (fit && fit.addEventListener) {
      fit.addEventListener('click', function () {
        announce(container, fitAllAnnouncement(fitAll(container)));
      });
    }
    ['[data-map-dock]', '[data-map-arrange-panel]', '[data-map-help-panel]'].forEach(
      function (selector) {
        var el = container.querySelector(selector);
        if (el && typeof el.addEventListener === 'function') {
          el.addEventListener('keydown', function (event) {
            handleDockKey(container, event);
          });
        }
      }
    );
    syncDockMetrics(container);
  }

  /**
   * Tell CSS how big the theatre and the dock are, so the disclosures above
   * the dock can size themselves against what is actually left of the map
   * (--ws-map-theatre-w/-h, --ws-map-dock-h). The dock wraps onto more rows on
   * a narrow screen, and a disclosure positioned against the dock cannot see
   * the theatre's size any other way.
   */
  function syncDockMetrics(container) {
    if (!homeDockMode() || !container || typeof container.querySelector !== 'function') return;
    var dock = container.querySelector('.ws-map-control-dock');
    var theatre =
      dock && typeof dock.closest === 'function' ? dock.closest('.ws-map-theatre') : null;
    if (!theatre || !theatre.style || typeof theatre.style.setProperty !== 'function') return;
    var metrics = {
      '--ws-map-dock-h': Number(dock.offsetHeight) || 0,
      '--ws-map-theatre-w': Number(theatre.clientWidth) || 0,
      '--ws-map-theatre-h': Number(theatre.clientHeight) || 0
    };
    Object.keys(metrics).forEach(function (name) {
      if (metrics[name] > 0) theatre.style.setProperty(name, metrics[name] + 'px');
    });
  }

  // Home re-mounts the map on nearly every refresh, which replaces the dock's
  // buttons. Remember which one had focus so a keyboard user is not dropped
  // onto <body> by a background task event.
  var DOCK_FOCUS_KEYS = [
    'data-map-zoom-out',
    'data-map-zoom-in',
    'data-map-fit',
    'data-map-arrange',
    'data-map-help',
    'data-map-drag',
    'data-map-snap',
    'data-map-reset-layout',
    'data-map-undo-reset'
  ];

  function dockFocusKey(container) {
    if (!homeDockMode() || typeof document === 'undefined') return '';
    var active = document.activeElement;
    if (
      !active ||
      typeof active.hasAttribute !== 'function' ||
      typeof container.contains !== 'function' ||
      !container.contains(active)
    ) {
      return '';
    }
    for (var i = 0; i < DOCK_FOCUS_KEYS.length; i += 1) {
      if (active.hasAttribute(DOCK_FOCUS_KEYS[i])) return DOCK_FOCUS_KEYS[i];
    }
    return '';
  }

  function restoreDockFocus(container, key) {
    if (!key) return;
    var target = container.querySelector('[' + key + ']');
    // A control that came back hidden or disabled cannot hold focus; Arrange
    // is the stable fallback because it always exists and owns its panel.
    if (!target || target.hidden || target.disabled) {
      target = container.querySelector('[data-map-arrange]');
    }
    // A background re-render must not scroll the page back to the dock.
    if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
  }

  // ---------- build mode ----------
  //
  // Placement is no longer a mode. It used to be one — press Build, watch a
  // banner, click a spot — because a button has no way of knowing where you
  // want the building. The context menu does: it opens at a point, so Build
  // takes that point and goes straight to the create modal (#317).
  //
  // What survives is the part that was never about the mode: a *pending*
  // coordinate, held rather than saved, because nothing may be written for a
  // workspace that does not exist yet (FR-54). sessions.js consumes it through
  // completeBuild/cancelBuild when its modal closes.

  var buildState = { pending: null, container: null, group: null };

  function snapValue(value) {
    return Math.round(value / SNAP_STEP) * SNAP_STEP;
  }

  // snapPoint applies the one shared grid constant, aligned with the visible
  // background grid at 100% zoom (FR-58). `bypass` is the Option/Alt override:
  // it changes this one placement and never the persisted preference (FR-59).
  function snapPoint(point, bypass) {
    if (!layoutState.snapToGrid || bypass) return { x: point.x, y: point.y };
    return { x: snapValue(point.x), y: snapValue(point.y) };
  }

  function formatCoordinate(point) {
    return Math.round(point.x) + ', ' + Math.round(point.y);
  }

  function candidateLabel(point) {
    return formatCoordinate(point) + (layoutState.snapToGrid ? ' · snapped' : ' · free');
  }

  // ---------- reviewed workspace placement ----------
  //
  // The wizard owns the draft and the real workspace mutation. The Map owns
  // only this short-lived, exact coordinate selection. Keeping that boundary
  // explicit prevents a preview from being mistaken for a persisted building.

  function placementPreviewHTML() {
    var state = placementSession;
    if (!state || !state.candidate) return '';
    var name = String((state.payload && state.payload.name) || 'New workspace').trim();
    if (state.payload && state.payload.kind === 'group') {
      return (
        '<div class="ws-map-placement-preview ws-map-placement-preview--group' +
        (placementProblem(state.candidate) ? ' is-invalid' : '') +
        '" data-ws-map-placement-preview aria-hidden="true" style="left:' +
        state.candidate.x +
        'px;top:' +
        state.candidate.y +
        'px;width:' +
        DISTRICT_MIN_W +
        'px;height:' +
        DISTRICT_MIN_H +
        'px">' +
        '<span class="ws-map-placement-preview-name">New Group · ' +
        escapeHtml(name) +
        '</span></div>'
      );
    }
    var art = window.OriWorkspaceBuildingArt;
    var variant =
      art && typeof art.variantForBlueprint === 'function'
        ? art.variantForBlueprint(
            state.payload && state.payload.blueprint_id,
            state.payload && state.payload.blueprint_builtin === true
          )
        : '';
    // A draft has no designation. Personal Ops may use the curated catalog
    // art, but only a persisted personal_hq workspace may render the reserved
    // HQ landmark treatment (tileHTML enforces the same provenance rule).
    if (variant === 'hq') variant = '';
    var structure =
      variant && art && typeof art.svgForVariant === 'function'
        ? art.svgForVariant(variant, { context: 'map' })
        : structSVG(paletteFor(name));
    var problem = placementProblem(state.candidate);
    return (
      '<div class="ws-map-placement-preview' +
      (problem ? ' is-invalid' : '') +
      '" data-ws-map-placement-preview aria-hidden="true" style="left:' +
      state.candidate.x +
      'px;top:' +
      state.candidate.y +
      'px">' +
      structure +
      '<span class="ws-map-placement-preview-name">' +
      (state.mode !== 'create' ? 'Draft · ' : '') +
      escapeHtml(name) +
      '</span></div>'
    );
  }

  function placementActionCopy(value) {
    var input = value || {};
    var defaults = {
      confirmLabel: 'Create workspace here',
      pendingLabel: 'Creating workspace…',
      instruction:
        'Click open ground or press Enter to create this reviewed workspace. Drag to pan; Escape returns to review. Position does not change membership.',
      pendingInstruction: 'Creating the reviewed workspace. This position is locked.',
      announcement:
        'Setup reviewed. Click open ground or press Enter to create the workspace. Escape returns to editing.',
      backLabel: 'Back to review',
      // A host's own way out of the click (e.g. "Use automatic placement");
      // shown only with spec.onSecondary.
      secondaryLabel: ''
    };
    var copy = {};
    Object.keys(defaults).forEach(function (key) {
      copy[key] =
        typeof input[key] === 'string' && input[key].trim()
          ? input[key].trim().slice(0, 600)
          : defaults[key];
    });
    return copy;
  }

  function placementConfirmLabel(state) {
    if (state.mode === 'reviewed-setup' && !state.saving)
      return state.submitting ? state.actionCopy.pendingLabel : state.actionCopy.confirmLabel;
    if (state.mode === 'draft' && !state.saving)
      return state.submitting ? 'Position locked' : 'Use this position';
    if (state.saving) return 'Saving position…';
    return state.submitting ? 'Creating workspace…' : 'Create workspace here';
  }

  function placementInstructionText(state, problem) {
    if (problem) return problem;
    if (state.mode === 'reviewed-setup')
      return state.submitting ? state.actionCopy.pendingInstruction : state.actionCopy.instruction;
    if (state.mode === 'draft' && state.submitting)
      return 'The requested position is locked. Check setup status in the review; moving the pointer cannot change this confirmation.';
    if (state.mode === 'draft')
      return 'Draft only. Click open ground or use Arrow keys to choose a position. Setup is confirmed separately; this does not join a district.';
    var groupName = String((state.payload && state.payload.group_name) || '').trim();
    return groupName
      ? 'Reviewed district: ' + groupName + '. Move to preview, click open ground to create.'
      : 'Move to preview, click open ground to create. Drag navigates; Arrow keys nudge.';
  }

  function placementControlsHTML() {
    var state = placementSession;
    if (!state || !state.candidate) return '';
    var problem = placementProblem(state.candidate);
    var title = String((state.payload && state.payload.name) || 'new workspace');
    return (
      '<div class="ws-map-placement-controls" data-ws-map-placement-controls role="group" aria-label="Place new workspace">' +
      '<div class="ws-map-placement-copy"><strong>Place ' +
      escapeHtml(title) +
      '</strong><span data-ws-map-placement-coordinate>' +
      escapeHtml(candidateLabel(state.candidate)) +
      '</span><small data-ws-map-placement-instruction role="status" aria-live="polite">' +
      escapeHtml(placementInstructionText(state, problem)) +
      '</small></div>' +
      '<div class="ws-map-placement-buttons">' +
      '<button type="button" class="ws-map-placement-back" data-ws-map-placement-back>' +
      escapeHtml(state.actionCopy.backLabel) +
      '</button>' +
      (typeof state.onSecondary === 'function' && state.actionCopy.secondaryLabel
        ? '<button type="button" class="ws-map-placement-back" data-ws-map-placement-secondary' +
          (state.submitting ? ' disabled' : '') +
          '>' +
          escapeHtml(state.actionCopy.secondaryLabel) +
          '</button>'
        : '') +
      '<button type="button" class="ws-map-placement-confirm" data-ws-map-placement-confirm' +
      (problem || state.submitting ? ' disabled' : '') +
      '>' +
      escapeHtml(placementConfirmLabel(state)) +
      '</button></div></div>'
    );
  }

  function placementProblem(point, excludeId, kind, parentID) {
    if (
      !point ||
      !isSafeCoordinate(point.x) ||
      !isSafeCoordinate(point.y) ||
      !isSafeCoordinate(point.x + CELL_W) ||
      !isSafeCoordinate(point.y + CELL_H)
    ) {
      return 'Choose a position inside the map.';
    }
    var group =
      kind === 'group' ||
      (!kind && placementSession && placementSession.payload.kind === 'group') ||
      (excludeId &&
        lastWorldLayout &&
        (lastWorldLayout.districts || []).some(function (district) {
          return district.id === excludeId;
        }));
    if (group) {
      var conflict = frameConflict(
        {
          x: point.x,
          y: point.y,
          width: DISTRICT_MIN_W,
          height: DISTRICT_MIN_H
        },
        excludeId || '',
        lastWorldLayout
      );
      if (conflict.blocked)
        return (
          'That Group frame overlaps ' +
          conflict.name +
          '. Choose open ground; membership is unchanged.'
        );
    }
    var reviewedParent = parentID || (placementSession && placementSession.payload.parent_id);
    // A child reviewed on its parent's own map stands inside the parent's
    // drawn frame; a point outside it is not a candidate (geometry only).
    if (!group && reviewedParent && placementSession && placementSession.payload.within_parent) {
      var outside = outsideParentFrame(reviewedParent, point, lastWorldLayout);
      if (outside) return outside;
    }
    if (!group && reviewedParent) {
      var destination = groupCandidateConflict(
        reviewedParent,
        excludeId || '',
        point,
        lastWorldLayout
      );
      if (destination.blocked)
        return destination.reason === 'unavailable'
          ? 'The reviewed Group frame is unavailable. Back to review and use automatic placement; no destination has changed.'
          : 'That position would expand the reviewed Group across ' +
              destination.name +
              '. Choose another point; membership is unchanged.';
    }
    return wouldOverlapOccupied(point, excludeId || '', true)
      ? 'That position overlaps an existing workspace. Choose open ground.'
      : '';
  }

  // '' when a child's tile anchored at `point` starts inside its parent's drawn
  // frame or within one tile past its right or bottom edge (where an auto-sized
  // frame grows to hold a new member; an empty Home is a single tile), else why
  // it is not a candidate. groupCandidateConflict still refuses growth across a
  // neighbour.
  function outsideParentFrame(parentID, point, world) {
    var district = ((world && world.districts) || []).find(function (row) {
      return row.id === parentID;
    });
    var name = String((district && district.ws && district.ws.name) || 'the Base').trim();
    if (!district) return 'The ' + name + ' frame is not drawn yet. Use automatic placement.';
    var frame = district.collapsed ? district : district.expandedFrame || district;
    var inside =
      point.x >= frame.x &&
      point.y >= frame.y &&
      point.x < frame.x + frame.width + CELL_W &&
      point.y < frame.y + frame.height + CELL_H;
    return inside ? '' : 'That point is outside ' + name + '. Choose open ground inside it.';
  }

  function placementOptions(options, secondary) {
    if (typeof options === 'string') {
      var legacy = secondary && typeof secondary === 'object' ? secondary : {};
      return Object.assign({}, legacy, { token: options });
    }
    return options || {};
  }

  function placementMatches(state, options, secondary) {
    var opts = placementOptions(options, secondary);
    return (
      !!state &&
      String(opts.token || '') === String(state.token || '') &&
      // Sessions owns revisions, while Map-only callers may omit one.
      (opts.revision == null || Number(opts.revision) === Number(state.revision))
    );
  }

  function placementPayload(spec) {
    var options = spec || {};
    if (options.payload && typeof options.payload === 'object') return options.payload;
    var preview = options.preview && typeof options.preview === 'object' ? options.preview : {};
    return {
      name: preview.name,
      kind: preview.kind === 'group' ? 'group' : 'workspace',
      parent_id: preview.parentID || '',
      within_parent: preview.withinParent === true && !!preview.parentID,
      blueprint_id: preview.blueprintID,
      blueprint_builtin: preview.blueprintBuiltin === true,
      group_name: preview.groupName
    };
  }

  function suggestedPlacementPoint(spec) {
    var payload = placementPayload(spec);
    var point = safePoint(spec && (spec.candidate || spec.initialCandidate));
    if (!point && payload.parent_id)
      point = groupMemberPlacement(
        payload.parent_id,
        'reviewed-draft:' + String(spec.token || ''),
        lastWorldLayout
      );
    if (!point) {
      point = {
        x: camera.centerX - CELL_W / 2,
        y: camera.centerY - CELL_H / 2
      };
    }
    point = snapPoint(point);
    // A suggestion may move to the nearest open anchor. Once the user chooses
    // a point, confirmation validates that exact geometry and never resolves it
    // behind their back.
    if (placementProblem(point, '', payload.kind, payload.parent_id)) {
      var safe = resolveDropAnchor(
        '',
        point,
        function (candidate) {
          return !placementProblem(candidate, '', payload.kind, payload.parent_id);
        },
        true
      );
      point = { x: safe.x, y: safe.y };
    }
    return point;
  }

  function updatePlacementPresentation(container) {
    var state = placementSession;
    if (!container || !state || state.container !== container) return;
    var preview = container.querySelector('[data-ws-map-placement-preview]');
    var controls = container.querySelector('[data-ws-map-placement-controls]');
    var problem = placementProblem(state.candidate);
    if (preview && preview.style) {
      preview.style.left = state.candidate.x + 'px';
      preview.style.top = state.candidate.y + 'px';
      if (preview.classList) preview.classList.toggle('is-invalid', !!problem);
    }
    if (!controls) return;
    var coordinate = controls.querySelector('[data-ws-map-placement-coordinate]');
    var instruction = controls.querySelector('[data-ws-map-placement-instruction]');
    var confirm = controls.querySelector('[data-ws-map-placement-confirm]');
    if (coordinate) coordinate.textContent = candidateLabel(state.candidate);
    if (instruction) instruction.textContent = placementInstructionText(state, problem);
    if (confirm) {
      confirm.disabled = !!problem || !!state.submitting;
      confirm.textContent = placementConfirmLabel(state);
    }
  }

  function setPlacementCandidate(container, point, bypassSnap, announceCandidate) {
    var state = placementSession;
    if (!state || state.container !== container || state.submitting) return;
    var candidate = safePoint(point);
    if (!candidate) return;
    state.candidate = snapPoint(candidate, bypassSnap);
    var problem = placementProblem(state.candidate);
    var status = problem ? 'blocked' : 'available';
    updatePlacementPresentation(container);
    if (state.mode !== 'create' && typeof state.onCandidate === 'function') {
      state.onCandidate(state.token, { x: state.candidate.x, y: state.candidate.y }, problem);
    }
    // Pointer hover can emit dozens of events per second. Announce only a
    // validity transition there; Arrow keys are intentional discrete moves and
    // receive the exact coordinate so keyboard placement remains observable.
    if (announceCandidate || state.announcedStatus !== status) {
      announce(
        container,
        problem ||
          (announceCandidate
            ? 'Placement candidate ' + candidateLabel(state.candidate)
            : 'Placement position is available.')
      );
      state.announcedStatus = status;
    }
  }

  function restorePlacementMoveMode(state) {
    if (
      !state ||
      !state.previousMoveMode ||
      !lastMount ||
      lastMount.container !== state.container ||
      layoutState.status !== 'ready'
    ) {
      return;
    }
    setMoveMode(state.container, true);
  }

  function finishPlacement(container, notifyCancel) {
    var state = placementSession;
    if (!state || state.container !== container) return;
    placementSession = null;
    settleLayout();
    restorePlacementMoveMode(state);
    if (notifyCancel) {
      var back = typeof state.onBack === 'function' ? state.onBack : state.onCancel;
      if (typeof back === 'function') back(state.token, 'back');
    }
  }

  function confirmPlacement(container) {
    var state = placementSession;
    if (!state || state.container !== container || state.submitting) return;
    var problem = placementProblem(state.candidate);
    if (problem) {
      announce(container, problem);
      updatePlacementPresentation(container);
      return;
    }
    if (state.mode === 'draft') {
      state.selected = true;
      if (typeof state.onSelect === 'function') {
        state.onSelect(state.token, { x: state.candidate.x, y: state.candidate.y });
      }
      announce(container, 'Draft position selected. Review the setup before creating anything.');
      return;
    }
    if (typeof state.onConfirm !== 'function') return;
    state.submitting = true;
    updatePlacementPresentation(container);
    Promise.resolve(
      state.onConfirm(
        state.token,
        { x: state.candidate.x, y: state.candidate.y },
        layoutState.revision
      )
    ).then(
      function (accepted) {
        // A stale draft can refuse the confirmation. Put the Map back into a
        // truthful selectable state rather than leaving a disabled primary CTA.
        if (accepted === false && placementSession === state) {
          state.submitting = false;
          updatePlacementPresentation(container);
        }
      },
      function () {
        if (placementSession === state) {
          state.submitting = false;
          updatePlacementPresentation(container);
          announce(
            container,
            'Workspace creation did not start. Review the details and try again.'
          );
        }
      }
    );
  }

  function handlePlacementKey(container, event) {
    var state = placementSession;
    if (!state || state.container !== container) return false;
    if (event.target?.closest?.('button, a, input, select, textarea, [contenteditable="true"]'))
      return false;
    if (
      event.key === 'Enter' &&
      event.target &&
      event.target.closest &&
      event.target.closest('button, a, input, select, textarea, [contenteditable="true"]')
    ) {
      // Let the focused control own Enter. In particular, a focused Back button
      // must not also submit placement through the canvas key handler.
      return false;
    }
    if (event.key === 'Escape') {
      // Once the final gesture ran there is nothing to go back to; the owner
      // reports the outcome and leaving must not read as cancelling it.
      if (!state.submitting) finishPlacement(container, true);
      return true;
    }
    if (event.key === 'Enter') {
      // Holding the Enter that activated Place on map repeats onto this canvas.
      // Only a fresh press is the final reviewed gesture.
      if (!event.repeat) confirmPlacement(container);
      return true;
    }
    var step = layoutState.snapToGrid
      ? SNAP_STEP * (event.shiftKey ? 5 : 1)
      : event.shiftKey
        ? 10
        : 1;
    var point = state.candidate;
    var next = null;
    switch (event.key) {
      case 'ArrowLeft':
        next = { x: point.x - step, y: point.y };
        break;
      case 'ArrowRight':
        next = { x: point.x + step, y: point.y };
        break;
      case 'ArrowUp':
        next = { x: point.x, y: point.y - step };
        break;
      case 'ArrowDown':
        next = { x: point.x, y: point.y + step };
        break;
      default:
        return false;
    }
    setPlacementCandidate(container, next, !layoutState.snapToGrid, true);
    return true;
  }

  function bindPlacementControls(container) {
    var state = placementSession;
    if (!state || state.container !== container) return;
    var canvas = container.querySelector('[data-ws-map-viewport]');
    var back = container.querySelector('[data-ws-map-placement-back]');
    var confirm = container.querySelector('[data-ws-map-placement-confirm]');
    if (back && back.addEventListener) {
      back.addEventListener('click', function () {
        if (placementSession && placementSession.submitting) return;
        finishPlacement(container, true);
      });
    }
    if (confirm && confirm.addEventListener) {
      confirm.addEventListener('click', function () {
        confirmPlacement(container);
      });
    }
    var secondaryButton = container.querySelector('[data-ws-map-placement-secondary]');
    if (secondaryButton && secondaryButton.addEventListener) {
      secondaryButton.addEventListener('click', function () {
        var current = placementSession;
        if (!current || current.container !== container || current.submitting) return;
        // The session ends first; the host then runs its own path.
        finishPlacement(container, false);
        current.onSecondary(current.token);
      });
    }
    if (!canvas || !canvas.addEventListener) return;
    var press = null;

    function releasePress() {
      if (!press) return;
      if (
        canvas.releasePointerCapture &&
        canvas.hasPointerCapture &&
        canvas.hasPointerCapture(press.pointerId)
      ) {
        canvas.releasePointerCapture(press.pointerId);
      }
      if (canvas.classList) canvas.classList.remove('is-panning');
      press = null;
    }

    function updateFromPointer(event, announceCandidate) {
      var viewport = viewportSize(canvas);
      setPlacementCandidate(
        container,
        screenToWorld(pointerPosition(canvas, event), camera, viewport),
        !!event.altKey,
        announceCandidate
      );
    }

    canvas.addEventListener('pointerdown', function (event) {
      if (placementSession !== state || state.submitting) return;
      // Secondary and middle buttons retain their ordinary Map behavior and
      // cannot accidentally create a workspace.
      if (event.button != null && event.button !== 0) return;
      if (isInteractiveTarget(event.target)) return;
      var start = pointerPosition(canvas, event);
      press = {
        pointerId: event.pointerId,
        startX: start.x,
        startY: start.y,
        centerX: camera.centerX,
        centerY: camera.centerY,
        moved: false
      };
      if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    });

    canvas.addEventListener('pointermove', function (event) {
      if (placementSession !== state || state.submitting) return;
      // The toolbar confirms the existing candidate. Moving onto its controls
      // must not reinterpret their screen position as new map geometry.
      if (!press && event.target?.closest?.('[data-ws-map-placement-controls]')) return;
      // Hover previews the candidate without treating it as a drag or flooding
      // the live region with every pixel crossed.
      if (!press || event.pointerId !== press.pointerId) {
        if (state.mode !== 'draft' || !state.selected) updateFromPointer(event, false);
        return;
      }
      var point = pointerPosition(canvas, event);
      var dx = point.x - press.startX;
      var dy = point.y - press.startY;
      if (!press.moved) {
        if (Math.abs(dx) < PAN_THRESHOLD && Math.abs(dy) < PAN_THRESHOLD) return;
        press.moved = true;
        if (canvas.classList) canvas.classList.add('is-panning');
      }
      if (event.preventDefault) event.preventDefault();
      // A drag is navigation, never confirmation. Keep the candidate in world
      // coordinates while the camera moves beneath it.
      setCamera(
        {
          centerX: press.centerX - dx / camera.zoom,
          centerY: press.centerY - dy / camera.zoom,
          zoom: camera.zoom
        },
        container
      );
    });

    canvas.addEventListener('pointerup', function (event) {
      if (!press || event.pointerId !== press.pointerId) return;
      var wasPan = press.moved;
      releasePress();
      if (wasPan || placementSession !== state || state.submitting) return;
      updateFromPointer(event, true);
      // A primary background click is the one-step pointer confirmation. An
      // invalid point stays visibly blocked for a corrected click or keyboard
      // nudge; it never submits a draft.
      if (!placementProblem(state.candidate)) confirmPlacement(container);
    });

    ['pointercancel', 'pointerleave'].forEach(function (type) {
      canvas.addEventListener(type, function (event) {
        if (press && event.pointerId === press.pointerId) releasePress();
      });
    });
    // The wizard just yielded focus while its modal closed. Put it on the
    // canvas so Arrow/Enter/Escape are immediately reachable without a mouse.
    if (canvas.focus) canvas.focus();
  }

  function panBy(dx, dy) {
    var container = lastMount && lastMount.container;
    var x = Number(dx) || 0;
    var y = Number(dy) || 0;
    if (!container || !cameraReady || (!x && !y)) return false;
    setCamera(
      {
        centerX: camera.centerX + x / camera.zoom,
        centerY: camera.centerY + y / camera.zoom,
        zoom: camera.zoom
      },
      container,
      { persist: false }
    );
    return true;
  }

  // An empty Base uses its Open button as the building. The district tag
  // still owns selection and must not count as a second animation endpoint.
  const buildings = container =>
    Array.from(
      container.querySelectorAll('.ws-map-tile[data-ws-id], .ws-map-base-building[data-group-open]')
    );
  const buildingId = el => el.dataset.wsId || el.dataset.groupOpen;

  function queuedClasses(id) {
    return (
      (queuedBuildings.has(id) ? ' is-awaiting-build' : '') +
      (queuedManagers.has(id) ? ' is-awaiting-manager' : '')
    );
  }

  // Apply the same queue immediately and after a map or portrait remount.
  function queueTiles(ids, className) {
    const queued = new Set(ids);
    const container = lastMount && lastMount.container;
    if (container)
      buildings(container).forEach(tile => {
        tile.classList.toggle(className, queued.has(buildingId(tile)));
      });
    return queued;
  }

  // Post-success flourish only. Remounted tiles inherit elapsed time, never a
  // second entrance. The coordinator owns eligibility, never the SVG.
  function playHQAssembly(workspaceId) {
    if (workspaceId !== hqWorkspaceId) return null;
    return playAssembly(workspaceId);
  }

  function playAssembly(workspaceId) {
    if (activeBuilds.has(workspaceId)) return activeBuilds.get(workspaceId).controller;
    var container = lastMount && lastMount.container;
    if (!container) return null;
    function findTile() {
      return buildings(container).find(function (el) {
        return (
          buildingId(el) === workspaceId && el.querySelector('.ws-map-struct [data-build-part]')
        );
      });
    }
    var tile = findTile();
    if (!tile) return null;
    var art = tile.querySelector('.ws-map-struct');
    var reduced =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var complete;
    var done = new Promise(function (resolve) {
      complete = resolve;
    });
    var timer = null;
    var observer = null;
    var settled = false;
    var started = Date.now();
    var elapsed = 0;
    var controller = { skip: skip, done: done, pause: pause, paused: false };
    function progress() {
      return elapsed + (controller.paused ? 0 : Date.now() - started);
    }
    function pause(value) {
      if (settled || controller.paused === value) return;
      elapsed = progress();
      started = Date.now();
      controller.paused = value;
      clearTimeout(timer);
      art.classList.toggle('is-paused', value);
      if (!value) timer = setTimeout(skip, 1600 - elapsed);
    }
    activeBuilds.set(workspaceId, { controller: controller, bind: rebindArt });
    function rebindArt() {
      var replacement = findTile();
      if (!replacement || progress() >= 1600) {
        skip();
        return;
      }
      tile = replacement;
      art = tile.querySelector('.ws-map-struct');
      bindArt();
    }
    function bindArt() {
      tile.classList.remove('is-growing-in');
      tile.dataset.buildReveal = 'playing';
      art.style.setProperty('--build-assembly-offset', '-' + progress() + 'ms');
      art.classList.toggle('is-paused', controller.paused);
      art.classList.add('is-assembling');
    }
    function skip() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (observer) observer.disconnect();
      art.classList.remove('is-assembling', 'is-paused');
      art.style.removeProperty('--build-assembly-offset');
      tile.dataset.buildReveal = 'settled';
      tile.classList.add('is-settled');
      activeBuilds.delete(workspaceId);
      settledBuilds.add(workspaceId);
      complete();
      announceMapEvent(container, 'ori:map-build-changed');
    }
    tile.classList.remove('is-growing-in');
    tile.dataset.buildReveal = reduced ? 'settled' : 'playing';
    if (reduced) skip();
    else {
      bindArt();
      timer = setTimeout(skip, 1600);
      if (typeof MutationObserver === 'function') {
        observer = new MutationObserver(function () {
          if (!tile.isConnected) rebindArt();
        });
        observer.observe(container, { childList: true, subtree: true });
      }
    }
    announceMapEvent(container, 'ori:map-build-changed');
    return controller;
  }

  // Register before the refresh that first draws this workspace. An existing
  // tile, a repeated event or an offscreen hire is never another entrance.
  function buildOnArrival(workspaceId) {
    var id = String(workspaceId || '').trim();
    var container = lastMount && lastMount.container;
    if (
      !id ||
      !container ||
      document.visibilityState === 'hidden' ||
      arrivingBuilds.has(id) ||
      activeBuilds.has(id) ||
      settledBuilds.has(id) ||
      Array.from(container.querySelectorAll('[data-ws-id]')).some(function (tile) {
        return tile.getAttribute('data-ws-id') === id;
      })
    )
      return false;
    arrivingBuilds.set(
      id,
      setTimeout(function () {
        arrivingBuilds.delete(id);
      }, 5000)
    );
    return true;
  }

  // Synchronous after HTML replacement: no finished-house flash and no replay
  // when polling, badge responses or placement motion replace the tile.
  function bindBuilds(container) {
    if (settledBuilds.size)
      buildings(container).forEach(function (tile) {
        if (settledBuilds.has(buildingId(tile))) {
          tile.dataset.buildReveal = 'settled';
          tile.classList.add('is-settled');
        }
      });
    activeBuilds.forEach(function (build) {
      build.bind();
    });
    arrivingBuilds.forEach(function (timer, id) {
      var present = Array.from(container.querySelectorAll('[data-ws-id]')).some(function (tile) {
        return tile.getAttribute('data-ws-id') === id;
      });
      if (!present) return;
      clearTimeout(timer);
      arrivingBuilds.delete(id);
      playAssembly(id);
    });
  }

  function finishBuilds() {
    arrivingBuilds.forEach(function (timer) {
      clearTimeout(timer);
    });
    arrivingBuilds.clear();
    activeBuilds.forEach(function (build) {
      build.controller.skip();
    });
  }

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') finishBuilds();
    });
  }

  // HQ presentation frames the reserved site or verified canonical tile, never
  // selecting it, persisting a camera, or joining a layout transaction.
  function frameHQCreation(workspaceId) {
    var container = lastMount && lastMount.container;
    if (
      !container ||
      scopeGroupId ||
      placementSession ||
      moveState ||
      layoutState.status !== 'ready'
    )
      return false;
    var node = workspaceId
      ? ((visibleLayout && visibleLayout.nodes) || []).find(function (item) {
          return item.id === workspaceId;
        })
      : visibleLayout && visibleLayout.hqSite;
    if (!node) return false;
    var framed = centerOn(camera, node);
    setCamera(framed, container, { persist: false });
    var canvas = container.querySelector('[data-ws-map-viewport]');
    var result = document.getElementById('personalHQResultHost');
    if (canvas && result && !result.hidden) {
      if (window.innerWidth <= 640 || (window.innerWidth <= 900 && window.innerHeight < 600)) {
        // Canonical refresh can add header readouts after the pending stage.
        // Finish the same foreground framing after that real layout exists.
        var navbar = document.querySelector('.navbar');
        var navHeight = navbar ? navbar.getBoundingClientRect().height : 0;
        window.scrollBy({
          top: canvas.getBoundingClientRect().top - navHeight - 12,
          behavior: 'instant'
        });
      }
      var bounds = canvas.getBoundingClientRect();
      var overlay = result.getBoundingClientRect();
      var middleX = bounds.left + bounds.width / 2;
      // The desktop card sits beside the HQ. A phone's bottom surface spans
      // the canvas, so frame in the visible space above it, never behind it.
      if (overlay.left < middleX && overlay.right > middleX) {
        var top = Math.max(0, bounds.top);
        var bottom = Math.min(bounds.bottom, overlay.top, window.innerHeight);
        var targetX = null;
        var tile =
          workspaceId &&
          Array.from(container.querySelectorAll('.ws-map-tile[data-ws-id]')).find(
            function (element) {
              return element.getAttribute('data-ws-id') === workspaceId;
            }
          );
        if (tile) {
          var tileBounds = tile.getBoundingClientRect();
          // Narrow desktops / browser zoom can fit HQ beside the surface even
          // when there is too little vertical room above it.
          if (overlay.left - bounds.left >= tileBounds.width + 24) {
            targetX = (bounds.left + overlay.left) / 2;
            bottom = Math.min(bounds.bottom, window.innerHeight - 80);
          }
          if (bottom - top < 100) return true;
          if (targetX !== null)
            framed.centerX += (tileBounds.left + tileBounds.width / 2 - targetX) / framed.zoom;
          framed.centerY +=
            (tileBounds.top + tileBounds.height / 2 - (top + bottom) / 2) / framed.zoom;
          setCamera(framed, container, { persist: false });
        }
      }
    }
    return true;
  }

  // Reveal a real building or district (including an empty/collapsed Home).
  // Navigation is not a layout write, nor consent to complete a move.
  // Team lookup is deliberately scoped to this mounted map, not a layout
  // position saved for a now-hidden member. No Move, placement or unit sheet.
  function teamTarget(host, place) {
    if (
      !host ||
      lastMount?.container !== host ||
      !scopeGroupId ||
      host.inert ||
      moveModeEnabled ||
      moveState ||
      placementSession ||
      layoutState.status !== 'ready'
    )
      return null;
    if (place.unitName)
      return visibleLayout?.units?.find(record => record.unit.name === place.unitName);
    return renderedDistrict(place.id) || visibleLayout?.nodes?.find(node => node.id === place.id);
  }

  function frameReadable(container, target) {
    var box = placedBounds([target], [target.id]);
    var viewport = viewportSize(container.querySelector('[data-ws-map-viewport]'));
    var framed = fitBounds(box, viewport, 40);
    // Lead with a large district's label rather than distant, tiny tiles.
    if (framed.zoom < 0.65) {
      framed.zoom = 0.65;
      framed.centerY = box.minY + viewport.height / (2 * framed.zoom) - 20;
    }
    framed.zoom = Math.min(1, framed.zoom);
    setCamera(framed, container, { persist: false });
  }

  function reveal(workspaceId, options) {
    var container = lastMount && lastMount.container;
    var id = String(workspaceId || '').trim();
    if (!container || !id || placementSession || moveState || layoutState.status !== 'ready')
      return false;
    var district = renderedDistrict(id);
    var drawn =
      district ||
      ((visibleLayout && visibleLayout.nodes) || []).some(function (node) {
        return node.id === id;
      });
    if (!drawn) return false;
    applySelection(container, (lastMount.state && lastMount.state.workspaces) || [], id, options);
    var anchor = selectedNodeAnchor();
    var template = district && district.ws && district.ws.group_template;
    if (options?.frameFolder) {
      // Navigation only. A nested folder may be drawn as a tile rather than
      // a district. Don't enter placement mode or pulse a newly built tile.
      frameReadable(container, district || visibleLayout.nodes.find(node => node.id === id));
    } else if (district && district.width < 320 && template && template.kind === 'managed_home') {
      // Show the empty Home, not a tiny district left at Fit-all's zoom. Its
      // identity/actions must remain reachable on narrow screens, including
      // when the group's sign docked beside (not above) the saved frame.
      var bounds = placedBounds([district], [id]);
      var framed = fitBounds(
        bounds,
        viewportSize(container.querySelector('[data-ws-map-viewport]')),
        16
      );
      framed.zoom = Math.min(1, framed.zoom);
      setCamera(framed, container, { persist: false });
    } else if (anchor) setCamera(centerOn(camera, anchor), container, { persist: false });
    return true;
  }

  // placedBounds is the world box around the drawn nodes with these ids, or
  // null when none of them is drawn. Pure, and exported for tests
  // (map-library-setup FR-17).
  function placedBounds(nodes, ids) {
    var wanted = {};
    (Array.isArray(ids) ? ids : []).forEach(function (id) {
      if (id) wanted[String(id)] = true;
    });
    var bounds = null;
    (Array.isArray(nodes) ? nodes : []).forEach(function (node) {
      if (!node || !wanted[node.id]) return;
      var frame = unionFrames(node.sign, {
        x: node.x,
        y: node.y,
        width: typeof node.width === 'number' ? node.width : CELL_W,
        height: typeof node.height === 'number' ? node.height : CELL_H
      });
      var box = {
        minX: frame.x,
        minY: frame.y,
        maxX: frame.x + frame.width,
        maxY: frame.y + frame.height
      };
      bounds = bounds
        ? {
            minX: Math.min(bounds.minX, box.minX),
            minY: Math.min(bounds.minY, box.minY),
            maxX: Math.max(bounds.maxX, box.maxX),
            maxY: Math.max(bounds.maxY, box.maxY)
          }
        : box;
    });
    return bounds;
  }

  var PLACED_HIGHLIGHT_MS = 2600;

  /**
   * Look at workspaces that were just put on the map (map-library-setup
   * FR-17): frame all of them without zooming in past 1:1, and mark their tiles
   * `is-just-placed` for a moment so they can be found. Nothing is selected
   * and nothing is saved. Returns how many of the ids were drawn.
   */
  function framePlaced(workspaceIds, groupId) {
    var container = lastMount && lastMount.container;
    if (!container || !visibleLayout || placementSession || moveState) return 0;
    const drawn = new Map(buildings(container).map(el => [buildingId(el), el]));
    const places = visibleLayout.nodes.concat(visibleLayout.districts.filter(d => drawn.has(d.id)));
    const hidden = visibleLayout.hiddenNodes.filter(
      node => workspaceIds.includes(node.id) && renderedDistrict(node.groupId)?.preview
    );
    // A fourth or later project may have no tile. Frame and pulse its
    // building, which owns the route to every project in that Base.
    const targets = Array.from(new Set(workspaceIds.concat(hidden.map(node => node.groupId))));
    var bounds = placedBounds(places, targets);
    if (!bounds) return 0;
    // Keep the district's name, badge and controls in the frame too: the new
    // tiles sit inside it, and cropping its header leaves no way to tell which
    // Home they joined (FR-17).
    var district = groupId ? renderedDistrict(groupId) : null;
    if (district) {
      bounds = placedBounds(places.concat(district), targets.concat(groupId));
    }
    // The Home dock wraps on phones. Fit inside the unobscured canvas just
    // like Fit all, so even a tall stack of new tiles stays reachable.
    var viewport = framedViewport(container.querySelector('[data-ws-map-viewport]'));
    var framed = fitBounds(bounds, viewport, 32);
    framed.zoom = Math.min(1, framed.zoom);
    setCamera(liftAboveControls(framed, viewport.strip), container, { persist: false });
    var count = 0;
    if (hidden.length)
      announce(container, 'New workspaces are on the Base map. Open the Base to see them all.');
    targets.forEach(function (id) {
      var tile = drawn.get(id);
      if (!tile) return;
      count++;
      tile.classList.add('is-just-placed');
      setTimeout(function () {
        tile.classList.remove('is-just-placed');
      }, PLACED_HIGHLIGHT_MS);
    });
    return count;
  }

  // beginMove reuses the same building/district keyboard transaction as the
  // map's own controls. Entry/cancel never save a point or change membership.
  function beginMove(workspaceId, options) {
    var container = lastMount && lastMount.container;
    var id = String(workspaceId || '').trim();
    if (!container || !id || layoutState.status !== 'ready' || placementSession) return false;
    const projected = visibleLayout !== lastWorldLayout;
    if (projected) {
      const rows = lastMount.state.workspaces;
      let parent = findWs(rows, id)?.parent_id;
      while (parent && !moveUnfold.has(parent)) {
        moveUnfold.add(parent);
        parent = findWs(rows, parent)?.parent_id;
      }
      setMoveMode(container, true);
    }
    if (!reveal(id, options)) {
      if (projected) setMoveMode(container, false);
      return false;
    }
    placementReturnOwner = '';
    var workspaces = (lastMount.state && lastMount.state.workspaces) || [];
    setMoveMode(container, true);
    var canvas = container.querySelector('[data-ws-map-viewport]');
    if (canvas && canvas.focus) canvas.focus();
    var selected = findWs(workspaces, id);
    announce(
      container,
      'Move is on for ' +
        ((selected && selected.name) || 'the workspace') +
        '. Press an arrow key to move it, Enter to save, Escape to leave it where it is.'
    );
    return true;
  }

  function beginPlacement(spec) {
    var options = spec || {};
    var container = lastMount && lastMount.container;
    var token = String(options.token || '').trim();
    if (!container || !token || layoutState.status !== 'ready') return false;
    if (placementSession && !placementMatches(placementSession, options)) return false;
    var previousMoveMode = moveModeEnabled;
    placementReturnOwner = token;
    closeContextMenu({ restoreFocus: false });
    closeHarvestPopover({ restoreFocus: false });
    settleDropConfirm('decline', { restoreFocus: false, skipRedraw: true });
    cancelPointerTranslations(container);
    endKeyboardMove(container, false);
    if (resizeState) cancelResize('Placement started. Group resize cancelled.');
    if (moveModeEnabled) setMoveMode(container, false);
    // A pre-review legacy Build coordinate must not leak into this reviewed
    // submission. The reviewed candidate below is the only site that can save.
    cancelBuild();
    placementSession = {
      token: token,
      revision: Number(options.revision) || 1,
      payload: placementPayload(options),
      candidate: suggestedPlacementPoint(options),
      // Opt-in only: ordinary wizard callers retain creation-on-click/Enter.
      mode: ['draft', 'reviewed-setup'].includes(options.mode) ? options.mode : 'create',
      actionCopy: placementActionCopy(options.actionCopy),
      onCandidate: options.onCandidate,
      onSelect: options.onSelect,
      onConfirm: options.onConfirm,
      onBack: options.onBack,
      onCancel: options.onCancel,
      onSecondary: options.onSecondary,
      container: container,
      previousMoveMode: previousMoveMode,
      submitting: false
    };
    settleLayout();
    announce(
      container,
      placementSession.mode === 'reviewed-setup'
        ? placementSession.actionCopy.announcement
        : placementSession.mode === 'draft'
          ? 'Draft workspace. Choose a position; nothing is created until you confirm setup separately.'
          : 'Choose an exact position for the new workspace. Move to preview, click open ground to create; drag navigates.'
    );
    return true;
  }

  // Update presentation without restarting placement, moving the candidate or
  // unfreezing a selected point. The current draft owner supplies plain text.
  function updateDraftPlacementName(token, name) {
    var state = placementSession;
    if (!placementMatches(state, token) || state.mode === 'create' || state.submitting)
      return false;
    state.payload.name = String(name || '');
    var preview = state.container.querySelector('.ws-map-placement-preview-name');
    var heading = state.container.querySelector('.ws-map-placement-copy strong');
    if (preview) preview.textContent = 'Draft · ' + state.payload.name;
    if (heading) heading.textContent = 'Place ' + state.payload.name;
    return true;
  }

  // Only the opted-in draft owner can lock geometry while its independent
  // setup confirmation is pending. This never confirms or writes anything.
  function setDraftPlacementPending(token, pending) {
    var state = placementSession;
    if (!placementMatches(state, token) || state.mode === 'create' || state.saving) return false;
    state.submitting = !!pending;
    updatePlacementPresentation(state.container);
    return true;
  }

  // A host may retain the mounted Map while showing another view. Return only
  // an opted-in draft editor; ordinary creation keeps its existing lifecycle.
  function suspendDraftPlacement() {
    var state = placementSession;
    if (!state || state.mode === 'create') return false;
    finishPlacement(state.container, true);
    return true;
  }

  function endPlacement(options, secondary) {
    if (!placementMatches(placementSession, options, secondary)) return false;
    var state = placementSession;
    placementSession = null;
    settleLayout();
    restorePlacementMoveMode(state);
    return true;
  }

  function cancelPlacement(options, secondary) {
    return endPlacement(options, secondary);
  }

  /**
   * Persist the reviewed candidate for the real workspace id returned by the
   * wizard. This path deliberately does not call resolveDropAnchor(): a point
   * that became occupied after confirmation is an honest partial success, not
   * permission to silently move the newly created workspace elsewhere.
   */
  function commitPlacement(workspaceId, options) {
    var id = String(workspaceId || '').trim();
    var state = placementSession;
    var opts = placementOptions(options);
    if (!id || !placementMatches(state, opts)) {
      return Promise.resolve({ saved: false, reason: 'stale_placement' });
    }
    var point = safePoint(opts.candidate || state.candidate);
    var problem = placementProblem(point, id);
    if (problem) {
      rememberFailedPlacement(id, point || state.candidate);
      placementSession = null;
      announce(
        state.container,
        'Workspace was created, but its reviewed position is no longer available. Choose a new position for this workspace.'
      );
      settleLayout();
      restorePlacementMoveMode(state);
      return Promise.resolve({ saved: false, reason: 'blocked', point: point || null });
    }

    state.saving = true;
    state.submitting = true;
    updatePlacementPresentation(state.container);
    var positions = withAutomaticLayoutPins({});
    positions[id] = { x: point.x, y: point.y };
    return patchLayout([{ op: 'set_positions', positions: positions }]).then(
      function () {
        var current = placementSession === state;
        if (current) {
          if (opts.select !== false) {
            selectedId = id;
            pendingPlacementSelectionId = id;
          }
          placementSession = null;
          announce(state.container, 'Workspace placed at ' + formatCoordinate(point));
        }
        // The committed geometry remains real after navigation, but the old
        // callback does not own a replacement draft, its focus or Move mode.
        settleLayout();
        if (current && !placementSession) restorePlacementMoveMode(state);
        return { saved: true, point: point };
      },
      function () {
        rememberFailedPlacement(id, point);
        var current = placementSession === state;
        if (current) {
          placementSession = null;
          announce(
            state.container,
            'Workspace was created, but its position could not be saved. It remains available at a default spot; retry position to try again.'
          );
        }
        settleLayout();
        if (current && !placementSession) restorePlacementMoveMode(state);
        return { saved: false, reason: 'layout_save_failed', point: point };
      }
    );
  }

  // cancelBuild is the abandonment path: forget the site, so nothing is left
  // pointing at a workspace that will never exist (FR-54). sessions.js calls it
  // when the create modal closes without creating anything.
  function cancelBuild() {
    buildState.pending = null;
    buildState.container = null;
    buildState.group = null;
  }

  /**
   * Commit to a site and hand off to the existing Create Workspace flow.
   *
   * The coordinate is held as `pending` rather than saved: nothing is written
   * for a workspace that does not exist yet, so cancelling the modal leaves no
   * stray position behind (FR-54). The modal itself is Ori's existing one —
   * there is deliberately no second creation form (FR-51).
   */
  function chooseBuildSite(container, point, group, options) {
    cancelBuild();
    if (!point) return;
    buildState.pending = { x: point.x, y: point.y };
    buildState.container = container;
    buildState.group = group && group.id ? { id: group.id, name: group.name } : null;
    announce(
      container,
      'Building at ' + formatCoordinate(point) + '. Complete the workspace details.'
    );
    // A scoped host opens the creator itself, because only it knows to lock the
    // parent to this group (group-map-build FR-13, FR-14). The coordinate is
    // already pending, so the existing completeBuild path still saves it.
    if (options && typeof options.onBuild === 'function') {
      options.onBuild({ point: { x: point.x, y: point.y }, group: buildState.group });
      return;
    }
    var manager = typeof window !== 'undefined' ? window.sessionManager : null;
    if (manager && typeof manager.showAddWorkspaceModal === 'function') {
      manager.showAddWorkspaceModal({
        mapOrigin: true,
        entryPoint: 'workspace_map_build',
        // Choosing Build in this district is an explicit destination intent,
        // not membership inferred from the eventual placement coordinate.
        ...(buildState.group
          ? {
              parentId: buildState.group.id,
              parentName: buildState.group.name,
              parentLocked: true
            }
          : {})
      });
      return;
    }
    // No modal available (an older page): keep the map usable rather than
    // stranding the user in a mode with nowhere to go.
    cancelBuild();
  }

  /**
   * Save the coordinate the user chose for the workspace they just created.
   *
   * Creation and placement are separate failure domains on purpose (FR-56). By
   * the time this runs the workspace exists; if its coordinate cannot be saved,
   * the workspace stays, appears at its deterministic fallback, and the user is
   * told plainly and offered a retry — the client never deletes a real
   * workspace to tidy up a layout failure. District Build adds membership only
   * after placement succeeds. A failed join preserves both the workspace and
   * its saved position; Retry position remains position-only.
   */
  function completeBuild(workspaceId) {
    var point = buildState.pending;
    var container = buildState.container;
    var group = buildState.group;
    // Consume all intent before the first async write. A later Build cannot
    // change this completion's target, nor can duplicate completion reuse it.
    cancelBuild();
    if (!workspaceId) return Promise.resolve(false);
    if (!point) return Promise.resolve(false);
    // Two buildings may not be committed to the same anchor, and a snapped
    // build click lands on the grid exactly like a snapped drop does — so
    // placement resolves collisions through the same rule (FR-72).
    var target = resolveDropAnchor(workspaceId, point, undefined, true);
    point = { x: target.x, y: target.y };
    var built = {};
    built[workspaceId] = point;
    var positions = withAutomaticLayoutPins(built);
    return patchLayout([{ op: 'set_positions', positions: positions }]).then(
      function () {
        settleLayout();
        selectedId = workspaceId;
        if (!group) {
          announce(container, 'Workspace built at ' + formatCoordinate(point));
          return true;
        }
        return patchWorkspaceMembership(workspaceId, group.id).then(
          function () {
            announce(
              container,
              'Workspace built at ' + formatCoordinate(point) + ' and added to ' + group.name + '.'
            );
            notifyHierarchyChanged();
            return true;
          },
          function () {
            announce(
              container,
              'The workspace was created at ' +
                formatCoordinate(point) +
                ', but it could not be added to ' +
                group.name +
                '. Its position is saved; group membership is unchanged.'
            );
            return false;
          }
        );
      },
      function () {
        rememberFailedPlacement(workspaceId, point);
        settleLayout();
        announce(
          container,
          'The workspace was created, but its position could not be saved. It is shown at a default spot; use Retry position to try again.'
        );
        return false;
      }
    );
  }

  // Failed initial placements are remembered so the honest retry offered to the
  // user saves the coordinate they actually chose, not a new guess (FR-56).
  var failedPlacements = Object.create(null);

  function rememberFailedPlacement(workspaceId, point) {
    failedPlacements[workspaceId] = { x: point.x, y: point.y };
  }

  function retryFailedPlacement(workspaceId, reviewedPoint, options) {
    // Assisted recovery may know the requested point even when the successful
    // setup reply was lost before commitPlacement ran. This explicit retry is
    // geometry only, with current collision/readiness checks, never a new site.
    var explicit = reviewedPoint !== undefined;
    var point = explicit ? safePoint(reviewedPoint) : failedPlacements[workspaceId];
    var viewport = lastMount && lastMount.container.querySelector('[data-ws-map-viewport]');
    if (
      !point ||
      (explicit &&
        (!lastMount ||
          lastMount.container.isConnected === false ||
          (viewport && viewport.getClientRects && !viewport.getClientRects().length) ||
          placementSession ||
          moveState ||
          dragState ||
          clusterDrag ||
          resizeState ||
          isMapReadOnly() ||
          placementProblem(
            point,
            workspaceId,
            options && options.kind,
            options && options.parentID
          )))
    )
      return Promise.resolve(false);
    var retry = {};
    retry[workspaceId] = point;
    var positions = withAutomaticLayoutPins(retry);
    return patchLayout([{ op: 'set_positions', positions: positions }])
      .then(function () {
        delete failedPlacements[workspaceId];
        settleLayout();
        return true;
      })
      .catch(function () {
        return false;
      });
  }

  function toggleSnap(container) {
    var next = !layoutState.snapToGrid;
    layoutState.snapToGrid = next;
    updateSnapControl(container);
    announce(container, next ? 'Snap to grid on' : 'Snap to grid off');
    // The preference is the user's, so it persists (FR-57). A failed save
    // leaves the toggle where they put it for this session rather than
    // silently flipping back under them.
    patchLayout([{ op: 'set_preferences', snap_to_grid: next }]).catch(function () {
      announce(container, 'Snap preference could not be saved for next time');
    });
  }

  function updateSnapControl(container) {
    var toggle = container.querySelector('[data-map-snap]');
    if (!toggle) return;
    if (toggle.setAttribute)
      toggle.setAttribute('aria-pressed', layoutState.snapToGrid ? 'true' : 'false');
    toggle.textContent = 'Snap to grid: ' + (layoutState.snapToGrid ? 'on' : 'off');
  }

  // Snap is still a control of its own: it is a persisted preference that
  // affects every placement — a drop, a keyboard move, and the coordinate the
  // context menu's Build hands to the create flow.
  function bindSnapControl(container) {
    var snap = container.querySelector('[data-map-snap]');
    if (snap && snap.addEventListener) {
      snap.addEventListener('click', function () {
        toggleSnap(container);
      });
    }
  }

  // Activating a unit belongs to the host: it knows the agent and owns the
  // sheet that shows it. The map only reports which one.
  function openUnit(container, unit, options) {
    if (!unit || !options || typeof options.onSelectUnit !== 'function') return;
    announce(container, 'Opening the Unit Sheet for ' + unit.name);
    options.onSelectUnit({
      id: unit.id,
      selectKey: unit.selectKey,
      name: unit.name
    });
  }

  function bindUnits(container, options) {
    var els = container.querySelectorAll('.ws-map-unit[data-unit-id]');
    Array.prototype.forEach.call(els, function (el) {
      if (!el || typeof el.addEventListener !== 'function') return;
      // Bound after bindTileDrag, whose capture-phase listener swallows the
      // click a finished drag synthesizes.
      el.addEventListener('click', function (event) {
        var target = event && event.target;
        var onBlocked = target && target.closest && target.closest('[data-activity-open-task]');
        if (onBlocked && openActivityTask(onBlocked)) return;
        var record = renderedUnit(el.getAttribute('data-unit-id'));
        if (record) openUnit(container, record.unit, options);
      });
    });
  }

  function bindHQSite(container, options) {
    var site = container.querySelector('[data-hq-site]');
    if (!site) return;
    site.addEventListener('click', function () {
      applyHQSelection(container, hqSiteView(hqStatus), options);
    });
  }

  /**
   * Mount/refresh the map view. Idempotent — safe to call on every re-render.
   * @param {HTMLElement} container - the #launcherMap element.
   * @param {object} [state] - { workspaces: [...enriched summaries], selectedId }.
   */
  // Home rebuilds the map on every task event of the selected workspace, which
  // during a run is every few seconds. A building that was already on screen
  // must not rise in again each time — only one that just appeared does.
  function buildingKey(el) {
    if (!el || typeof el.getAttribute !== 'function') return '';
    if (el.hasAttribute && el.hasAttribute('data-hq-site')) return 'hq';
    var unit = el.getAttribute('data-unit-id');
    if (unit) return 'unit:' + unit;
    var ws = el.getAttribute('data-ws-id');
    return ws ? 'ws:' + ws : '';
  }

  var BUILDING_SELECTOR = '.ws-map-tile, .ws-map-unit';

  function renderedBuildingKeys(container) {
    var keys = Object.create(null);
    if (!container || typeof container.querySelectorAll !== 'function') return keys;
    Array.prototype.forEach.call(container.querySelectorAll(BUILDING_SELECTOR), function (el) {
      var key = buildingKey(el);
      if (key) keys[key] = true;
    });
    return keys;
  }

  function settleRenderedBuildings(container, onScreen) {
    if (!container || typeof container.querySelectorAll !== 'function') return;
    Array.prototype.forEach.call(container.querySelectorAll(BUILDING_SELECTOR), function (el) {
      if (onScreen[buildingKey(el)] && el.classList) el.classList.add('is-settled');
    });
  }

  // Placement motion (visible-folder-setup FR15–FR18). A host that re-mounts
  // with `animate: true` (Home, while a folder setup it follows places a
  // workspace) sees each tile or district that moved slide from where it was
  // to where it is now, and each one that is new grow in. The camera,
  // selection, placement preview and scoped views are untouched: only the
  // rebuilt elements move, and only for a moment. Reduced motion, or a DOM
  // without layout (tests), draws the final state at once.
  var MOTION_SLIDE_MS = 450;
  var MOTION_GROW_MS = 350;
  var MOTION_SELECTOR = '.ws-map-tile[data-ws-id], .ws-map-district[data-group-id]';
  var motionEndsAt = 0;
  // The motion now playing: where everything was, when it began, how long.
  var activeMotion = null;

  function motionKey(el) {
    if (!el || typeof el.getAttribute !== 'function' || !el.classList) return '';
    if (el.classList.contains('ws-map-district')) {
      var group = el.getAttribute('data-group-id');
      return group ? 'district:' + group : '';
    }
    var ws = el.getAttribute('data-ws-id');
    return ws && el.classList.contains('ws-map-tile') ? 'ws:' + ws : '';
  }

  // snapshotPlaces is where each tile and district sits in the world, from
  // layout (offsets ignore the camera's transform), with a district's count.
  function snapshotPlaces(container) {
    var places = Object.create(null);
    if (!container || typeof container.querySelectorAll !== 'function') return places;
    Array.prototype.forEach.call(container.querySelectorAll(MOTION_SELECTOR), function (el) {
      var key = motionKey(el);
      if (!key || typeof el.offsetLeft !== 'number') return;
      var count = el.querySelector ? el.querySelector('.ws-map-district-count') : null;
      // The layout's own numbers are the inline style; offsets are the
      // fallback (they count borders in the size).
      var inline = function (prop, fallback) {
        var value = parseFloat(el.style && el.style[prop]);
        return isFinite(value) ? value : fallback;
      };
      places[key] = {
        left: inline('left', el.offsetLeft),
        top: inline('top', el.offsetTop),
        width: inline('width', el.offsetWidth),
        height: inline('height', el.offsetHeight),
        count: count ? count.textContent : ''
      };
    });
    return places;
  }

  // planMapMotion compares two snapshots: what moved or changed size (with
  // the offset back to where it was), and what is new.
  function planMapMotion(before, after) {
    var moved = [];
    var added = [];
    Object.keys(after || {}).forEach(function (key) {
      var was = before && before[key];
      var now = after[key];
      if (!was) {
        added.push(key);
        return;
      }
      var dx = was.left - now.left;
      var dy = was.top - now.top;
      if (dx || dy || was.width !== now.width || was.height !== now.height) {
        moved.push({ key: key, dx: dx, dy: dy, from: was, to: now });
      }
    });
    return { moved: moved, added: added };
  }

  function prefersReducedMotion() {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  function placeStyle(el, place) {
    el.style.left = place.left + 'px';
    el.style.top = place.top + 'px';
    el.style.width = place.width + 'px';
    el.style.height = place.height + 'px';
  }

  // playMapMotion runs the slide and grow-in after a re-mount. A district
  // keeps its old count until the slide into it ends (FR17).
  //
  // Other refreshes land while it plays (the cockpit re-mounts for the next
  // poll, a filter, a badge), and each one rebuilds the DOM the motion runs
  // on. A mount inside the carry window therefore replays the same motion,
  // from the same "before", on what it rebuilt, for what is left of it.
  function playMapMotion(container, before, carried) {
    if (!before || prefersReducedMotion() || typeof requestAnimationFrame !== 'function') return;
    // A first draw (nothing was on screen) never animates every building in.
    if (!Object.keys(before).length) return;
    var after = snapshotPlaces(container);
    var plan = planMapMotion(before, after);
    if (!plan.moved.length && !plan.added.length) {
      if (!carried) {
        activeMotion = null;
        motionEndsAt = 0;
      }
      return;
    }
    var fullDuration = Math.max(
      plan.moved.length ? MOTION_SLIDE_MS : 0,
      plan.added.length ? MOTION_GROW_MS : 0
    );
    if (!carried) activeMotion = { before: before, startedAt: Date.now(), duration: fullDuration };
    // What is left of the motion: all of it for a new one.
    var duration = carried
      ? Math.max(120, activeMotion.startedAt + activeMotion.duration - Date.now())
      : fullDuration;
    var byKey = Object.create(null);
    Array.prototype.forEach.call(container.querySelectorAll(MOTION_SELECTOR), function (el) {
      byKey[motionKey(el)] = el;
    });
    var restore = [];
    plan.moved.forEach(function (move) {
      var el = byKey[move.key];
      if (!el || !el.style) return;
      el.style.transition = 'none';
      if (move.key.indexOf('district:') === 0) {
        placeStyle(el, move.from);
        var count = el.querySelector('.ws-map-district-count');
        if (count && move.from.count && move.from.count !== move.to.count) {
          count.textContent = move.from.count;
          restore.push(function () {
            count.textContent = move.to.count;
          });
        }
      } else {
        el.style.transform = 'translate(' + move.dx + 'px, ' + move.dy + 'px)';
      }
    });
    plan.added.forEach(function (key) {
      var el = byKey[key];
      if (el && el.classList && !el.dataset?.buildReveal) el.classList.add('is-growing-in');
    });
    // Commit the starting positions before the transition begins.
    void container.offsetWidth;
    requestAnimationFrame(function () {
      plan.moved.forEach(function (move) {
        var el = byKey[move.key];
        if (!el || !el.style) return;
        if (move.key.indexOf('district:') === 0) {
          el.style.transition = ['left', 'top', 'width', 'height']
            .map(function (prop) {
              return prop + ' ' + Math.min(duration, MOTION_SLIDE_MS) + 'ms ease';
            })
            .join(', ');
          placeStyle(el, move.to);
        } else {
          el.style.transition = 'transform ' + Math.min(duration, MOTION_SLIDE_MS) + 'ms ease';
          el.style.transform = '';
        }
      });
    });
    motionEndsAt = Date.now() + duration + 40;
    setTimeout(function () {
      plan.moved.forEach(function (move) {
        var el = byKey[move.key];
        if (el && el.style) el.style.transition = '';
      });
      plan.added.forEach(function (key) {
        var el = byKey[key];
        if (el && el.classList) el.classList.remove('is-growing-in');
      });
      restore.forEach(function (fn) {
        fn();
      });
    }, duration + 40);
  }

  // startMapMotion is read before a mount rebuilds the DOM. An animated mount
  // snapshots where everything is now; a mount that lands while that motion
  // plays carries it on from the same "before"; any other mount has none.
  function startMapMotion(container, animate) {
    if (animate) return { before: snapshotPlaces(container), carried: false };
    if (activeMotion && Date.now() - activeMotion.startedAt < activeMotion.duration + 40) {
      return { before: activeMotion.before, carried: true };
    }
    return { before: null, carried: false };
  }

  // expectMotion reserves the next ms as "moving": a host that knows a
  // placement just happened calls it before the refresh that draws the
  // placement has landed, so whenMotionSettled already waits. The motion
  // itself replaces the reservation with its real end; one that never comes
  // lapses on its own.
  function expectMotion(ms) {
    motionEndsAt = Math.max(motionEndsAt, Date.now() + Math.max(0, Number(ms) || 0));
  }

  // whenMotionSettled resolves once the running placement motion ends, or
  // after maxMs, whichever is first; at once when nothing moves.
  // It re-reads the motion's end as it waits: a reservation made before the
  // placement was drawn gives way to the real, usually earlier, end.
  function whenMotionSettled(maxMs) {
    var deadline = Date.now() + (maxMs === undefined ? Infinity : maxMs);
    return new Promise(function (resolve) {
      (function check() {
        var now = Date.now();
        if (motionEndsAt <= now || deadline <= now) {
          resolve();
          return;
        }
        setTimeout(check, Math.min(50, motionEndsAt - now, deadline - now));
      })();
    });
  }

  function mount(container, state) {
    if (!container) return;
    var motion = startMapMotion(container, !!(state && state.animate));
    var placesBefore = motion.before;
    var carriedMotion = motion.carried;
    // Start the layout load before anything is drawn so the first settled paint
    // shows saved coordinates rather than fallback placement that then jumps
    // (FR-16). Whichever surface mounts first pays for the request; the other
    // reuses the same module-level result (FR-4).
    ensureLayoutLoaded();
    // Read the cockpit mode flags before any HTML is built — the exported
    // builders below consult them.
    selectOnlyMode = !!(state && state.selectOnly);
    hideChromeMode = !!(state && state.hideChrome);
    // The economy snapshot is read before any HTML is built, because tileHTML
    // draws the Farm badge and the harvest pile straight out of it. A host that
    // passes none — every surface other than Home — leaves it empty, and the
    // tiles render exactly as they did before the feature (city-economy FR35).
    setEconomySnapshot(state && state.economy);
    // Read before districtHTML runs, like the economy. A host that passes
    // none draws no library badge.
    setLibraryBadges(state && state.libraryBadges);
    // A host that passes none (every surface but Home) draws plain meta lines.
    setSongFacts(state && state.songFacts);
    sourceFolders = state?.scopeGroupId ? state.sourceFolders || null : null;
    setFolderAgentLines(state && state.folderAgentLines);
    setFolderAgentFaces(state && state.folderAgentFaces);
    // A host that passes none (a plain workspace page) draws no wait mark.
    setFolderAgentWaits(state && state.folderAgentWaits);
    // canvasHTML rolls the waits up against the layout it draws; until it runs
    // (and when it never does, as on an empty map) no place holds a wait.
    waitIndex = null;
    waitPlaces = Object.create(null);
    setWorkspaceUpdateBadges(state && state.workspaceUpdateBadges);
    setLibraryEmptyState(state && state.libraryEmptyState);
    var allWorkspaces = (state && state.workspaces) || [];
    // Scoped mode is decided before anything reads the workspace list, so
    // stats, layout, bindings, and selection all see only the group.
    scopeGroupId = String((state && state.scopeGroupId) || '').trim();
    var restoreScoped =
      !cameraReady && scopedPresentation && scopedPresentation.groupId === scopeGroupId;
    if (restoreScoped) {
      camera = scopedPresentation.camera;
      multiSelected = scopedPresentation.multiSelected;
      cameraReady = true;
      scopedPresentation = null;
    }
    scopeNested = !!scopeGroupId && isNestedGroup(allWorkspaces, scopeGroupId);
    frameInsets = normalizeFrameInsets(state && state.frameInsets);
    scopeUnits = scopeGroupId ? normalizeScopeUnits(state && state.units) : [];
    var workspaces = scopeGroupId
      ? scopeWorkspacesToGroup(allWorkspaces, scopeGroupId)
      : allWorkspaces;
    var incoming = (state && state.selectedId) || '';
    if (state?.baseCamera && scopeGroupId && !cameraReady) {
      pendingBaseCamera = {
        scope: scopeGroupId,
        child: state.baseChild,
        selected: incoming,
        camera: state.baseCamera
      };
    }
    if (
      pendingBaseCamera &&
      (cameraReady ||
        pendingBaseCamera.scope !== scopeGroupId ||
        (pendingBaseCamera.child && !findWs(workspaces, pendingBaseCamera.child)) ||
        (pendingBaseCamera.selected && !findWs(workspaces, pendingBaseCamera.selected)) ||
        (incoming && incoming !== pendingBaseCamera.selected))
    )
      pendingBaseCamera = null;
    var site = hqSiteView(hqStatus);
    // A URL focus intent is addressed to Home's map, never a group's.
    var focusHQ = !scopeGroupId && !hqFocusConsumed && hasHQFocusIntent();
    // A focus intent selects on the host's behalf, so the host has to be told.
    // Every other selection reaches it through a click handler; this one has no
    // click, and the host cannot poll for it either — HQ status arrives async
    // and re-mounts us from setHQStatus, long after the host's own mount call
    // returned. Left unannounced, the map shows a selected HQ landmark while
    // the cockpit rail still sits on Today with no Build affordance anywhere on
    // screen (#322). Recorded here, dispatched once the DOM below exists.
    var focusNotify = '';
    if (findWs(workspaces, pendingPlacementSelectionId)) {
      selectedId = pendingPlacementSelectionId;
      pendingPlacementSelectionId = '';
    } else if (focusHQ && site.show) {
      selectedId = HQ_SITE_ID;
      hqFocusConsumed = true;
      focusNotify = 'hq-site';
    } else if (focusHQ && findWs(workspaces, hqWorkspaceId)) {
      selectedId = hqWorkspaceId;
      hqFocusConsumed = true;
      focusNotify = 'hq-workspace';
    } else if (selectedId === HQ_SITE_ID && site.show) {
      selectedId = HQ_SITE_ID;
    } else if (selectedId === HQ_SITE_ID && findWs(workspaces, hqWorkspaceId)) {
      selectedId = hqWorkspaceId;
    } else if (state && state.noAutoSelect) {
      // Cockpit mode: a bare Home load must open on the Today rail with nothing
      // selected (PRD FR74), so the map never invents a selection. It still
      // honors a selection that already exists or was passed in.
      selectedId = findWs(workspaces, selectedId)
        ? selectedId
        : findWs(workspaces, incoming)
          ? incoming
          : '';
    } else {
      // Keep the current selection if it still exists, else honor an incoming
      // selection, else fall back to a sensible default.
      selectedId = findWs(workspaces, selectedId)
        ? selectedId
        : findWs(workspaces, incoming)
          ? incoming
          : pickDefaultSelection(workspaces);
    }

    // Drop any multi-selected ids that no longer exist (e.g. after a delete
    // reload) so the action bar count stays truthful.
    multiIds().forEach(function (id) {
      if (!findWs(workspaces, id)) delete multiSelected[id];
    });

    var viewport = measureViewport(container);
    // A hierarchy/data refresh rebuilds the live region too. Preserve its last
    // truthful outcome so a required partial-failure or membership message does
    // not disappear in the same tick that redraws retained membership.
    var liveBeforeRemount = container.querySelector('[data-map-live]');
    var preservedAnnouncement = liveBeforeRemount ? liveBeforeRemount.textContent : '';
    // The re-render below destroys interaction hosts and pointer owners. Close
    // or cancel them first so listeners, capture, and previews cannot outlive
    // the DOM they referred to.
    closeContextMenu({ restoreFocus: false });
    closeHarvestPopover({ restoreFocus: false });
    settleDropConfirm('decline', { restoreFocus: false, skipRedraw: true });
    cancelPointerTranslations(container);
    var onScreen = renderedBuildingKeys(container);
    var dockFocus = dockFocusKey(container);
    // A canvas that has the keyboard keeps it: a refresh landing while the
    // user moves a building with the arrow keys (a Move link, beginMove) must
    // not drop their keys on the page.
    var canvasBefore = container.querySelector('[data-ws-map-viewport]');
    var canvasHadFocus =
      !!canvasBefore && typeof document !== 'undefined' && document.activeElement === canvasBefore;
    // A wait mark that has the keyboard keeps it across the redraw: the id of
    // its place is remembered, and focus returns to that mark afterwards (or to
    // the place itself when the mark is gone).
    const focusedSite = canvasBefore
      ?.querySelector?.('[data-base-landmark]:focus')
      ?.getAttribute('data-base-landmark');
    var focusedMark =
      typeof document !== 'undefined' &&
      document &&
      document.activeElement &&
      typeof document.activeElement.getAttribute === 'function'
        ? document.activeElement.getAttribute('data-wait-mark') || ''
        : '';
    lastMount = { container: container, state: state };

    container.innerHTML = shellHTML(
      computeStats(workspaces),
      workspaces,
      selectedId,
      viewport,
      state
    );
    bindBuilds(container);
    settleRenderedBuildings(container, onScreen);
    bindCreate(container);
    bindTiles(container, workspaces, state);
    bindMailrooms(container, workspaces);
    bindWaitMarks(container);
    bindContextMenu(container, workspaces, state);
    bindHQSite(container, state);
    bindOverviewActions(container, state);
    // The camera survives every re-mount: a workspace refresh, a filter, or a
    // Map/Tree switch reconciles into the world the user is already looking at
    // rather than snapping them back to a default view (FR-106).
    ensureCamera(container);
    state?.onMapReady?.();
    if (restoreScoped) setCamera(camera, container, { persist: false });
    applyCamera(container);
    bindViewportPan(container);
    bindViewportWheel(container);
    bindCameraControls(container);
    bindMoveControl(container);
    bindSnapControl(container);
    bindTileDrag(container, workspaces);
    bindUnits(container, state);
    bindDistrictDrag(container);
    bindResizeHandles(container);
    bindResetLayout(container);
    bindPlacementControls(container);
    bindHomeDock(container);
    restoreDockFocus(container, dockFocus);
    if (placesBefore) playMapMotion(container, placesBefore, carriedMotion);
    if (canvasHadFocus) {
      var canvasAfter = container.querySelector('[data-ws-map-viewport]');
      if (canvasAfter && canvasAfter.focus) canvasAfter.focus();
    }
    if (focusedSite && isSafeSelectorValue(focusedSite))
      container
        .querySelector('[data-base-landmark="' + focusedSite + '"]')
        ?.focus({ preventScroll: true });
    if (focusedMark && isSafeSelectorValue(focusedMark)) {
      var markAfter =
        container.querySelector('[data-wait-mark="' + focusedMark + '"]') ||
        container.querySelector('.ws-map-tile[data-ws-id="' + focusedMark + '"]') ||
        container.querySelector('.ws-map-district-tag[data-ws-id="' + focusedMark + '"]');
      if (markAfter && markAfter.focus) markAfter.focus({ preventScroll: true });
    }
    if (preservedAnnouncement) {
      var liveAfterRemount = container.querySelector('[data-map-live]');
      if (liveAfterRemount) liveAfterRemount.textContent = preservedAnnouncement;
    }
    // Focus returns to the record it was on before a committed move or a
    // refresh re-rendered the map (FR-117).
    if (pendingFocusId) {
      var refocus = container.querySelector(
        (isAgentNodeId(pendingFocusId)
          ? '.ws-map-unit[data-unit-id="'
          : '.ws-map-tile[data-ws-id="') +
          pendingFocusId +
          '"]'
      );
      pendingFocusId = '';
      if (refocus && refocus.focus) refocus.focus();
    }
    // The first paint has a selection too, so its setup state is read here as
    // well as on every later selection change.
    ensureSetupStatus(container, findWs(workspaces, selectedId));
    bindSelBar(container, state);
    // Announce the focus-intent selection recorded above, now that the tiles it
    // refers to actually exist. `hqFocusConsumed` makes this fire at most once
    // per page load, so later re-mounts (filters, refreshes, Map/Tree switches)
    // stay silent instead of re-announcing to screen readers. The host's own
    // post-mount reconciliation then no-ops, because its selection already
    // matches what it was just told.
    if (focusNotify === 'hq-site') {
      if (state && typeof state.onSelectHQSite === 'function')
        state.onSelectHQSite(site, { passive: true });
    } else if (focusNotify === 'hq-workspace') {
      if (state && typeof state.onSelect === 'function') {
        state.onSelect(selectedId, findWs(workspaces, selectedId) || null);
      }
    }
    // A resize changes only how much of the world is visible — never where a
    // building is (FR-13, FR-46). It does still change where the world layer
    // has to be translated to keep the camera centred, which is all
    // watchResize re-applies.
    watchResize(container);
    // The live activity feed: one shared connection for the page, opened on
    // the first mount (task-run-show FR13). The tiles were just rebuilt from the
    // listing, so whatever is running is painted back onto them in place.
    connectActivityFeed();
    paintAllActivity(container);
    // The rebuilt viewport is new DOM: overlays drawn by others (the
    // Commander's balloon) attach to it again from this event.
    announceMapEvent(container, 'ori:map-mounted');
  }

  /** Tear down the map view (called when switching away). */
  function unmount(container, options) {
    mailroomTiles?.abort();
    if (!container) return;
    finishBuilds();
    if (
      options &&
      options.preservePresentation &&
      cameraReady &&
      scopeGroupId &&
      lastMount &&
      lastMount.container === container
    ) {
      scopedPresentation = {
        groupId: scopeGroupId,
        camera: { centerX: camera.centerX, centerY: camera.centerY, zoom: camera.zoom },
        multiSelected: Object.assign(Object.create(null), multiSelected)
      };
    }
    // Leaving the Map cannot strand the wizard in a page-local placement
    // state. Clear it before DOM teardown, then let the draft resume review.
    var abandonedPlacement =
      placementSession && placementSession.container === container ? placementSession : null;
    if (abandonedPlacement) placementSession = null;
    stopResizeWatch();
    closeContextMenu({ restoreFocus: false });
    settleDropConfirm('decline', { restoreFocus: false, skipRedraw: true });
    cancelPointerTranslations(container);
    endKeyboardMove(container, false);
    // Releasing the last subscriber closes the page's activity stream.
    disconnectActivityFeed();
    closeParcelCard();
    // Without the stream the map can no longer see a task start, so a watch
    // left running would warn about tasks that are in fact working.
    clearAllTaskStartWatches();
    container.innerHTML = '';
    // Clearing lastMount is what makes a layout response still in flight a
    // no-op when it lands: settleLayout has nothing to repaint.
    lastMount = null;
    if (previewCamera) {
      camera = previewCamera;
      previewCamera = null;
      moveModeEnabled = false;
      moveUnfold.clear();
    }
    pendingBaseCamera = null;
    multiSelected = Object.create(null);
    if (scopeGroupId) {
      // The next scoped mount frames its district afresh; a session-only
      // camera has nothing worth carrying into it.
      cameraReady = false;
      scopeGroupId = '';
      scopeNested = false;
      scopeUnits = [];
    }
    if (abandonedPlacement) {
      var back =
        typeof abandonedPlacement.onBack === 'function'
          ? abandonedPlacement.onBack
          : abandonedPlacement.onCancel;
      if (typeof back === 'function') back(abandonedPlacement.token, 'map-unmount');
    }
  }

  window.OriWorkspaceMap = {
    mount: mount,
    unmount: unmount,
    updateChatWork: updateChatWork,
    // Placement motion: the before/after bookkeeping (for tests) and the
    // moment the running motion ends (Home waits on it before it opens the
    // place a folder setup built).
    planMapMotion: planMapMotion,
    // The motion's steps, for tests: what a mount reads before it rebuilds,
    // and what it plays after.
    placementMotion: { start: startMapMotion, play: playMapMotion, snapshot: snapshotPlaces },
    expectMotion: expectMotion,
    whenMotionSettled: whenMotionSettled,
    // The map resolves the effective selection during mount (an item may have
    // been deleted since the caller's snapshot). The cockpit reads it back so
    // its shared selection state and context modal cannot drift (FR57, FR73).
    getSelectedId: function () {
      return selectedId;
    },
    // The reserved-HQ-site view derived from the current Personal HQ status.
    // The cockpit needs it to render the site's build/repair/skip choices in
    // the context modal, since cockpit mode has no map-owned overview panel.
    getHQSiteView: function () {
      return hqSiteView(hqStatus);
    },
    vaultBesideHQ: vaultBesideHQ,
    isHQSiteId: function (id) {
      return id === HQ_SITE_ID;
    },
    // Clear the multi-select set once the host finishes a bulk action. Delete
    // needs no call — mount() already prunes ids that stopped existing — but a
    // grouped workspace still exists, so without this its tile would come back
    // still checked and the action bar would still claim a live selection.
    clearMultiSelection: function () {
      multiSelected = Object.create(null);
      if (lastMount && lastMount.container) updateSelBar(lastMount.container);
    },
    // The Map's half of the grouping flow (#346). The host still runs the one
    // shared hierarchy mutation; these only pin coordinates beforehand and
    // select/frame the resulting district afterwards.
    captureGroupingAnchors: captureGroupingAnchors,
    adoptNewGroup: adoptNewGroup,
    /**
     * A read-only snapshot of one district as currently drawn (#346 FR-151).
     *
     * The Home rail renders Map-layout controls from this rather than keeping
     * its own copy of district state, so the rail and the district can never
     * disagree about whether a group is custom-sized or collapsed.
     */
    getDistrictView: function (groupId) {
      var district = renderedDistrict(groupId);
      if (!district) return null;
      return {
        id: district.id,
        sizingMode: district.sizingMode,
        collapsed: district.collapsed,
        accent: district.accent,
        theme: district.theme,
        memberCount: district.memberCount,
        readOnly: isMapReadOnly(),
        // The catalogs travel with the snapshot so the rail renders named
        // choices without keeping its own copy of the identifiers (#346 FR-125).
        accents: DISTRICT_ACCENT_CATALOG.map(function (entry) {
          return { id: entry.id, label: entry.label };
        }),
        themes: DISTRICT_THEME_CATALOG.map(function (entry) {
          return { id: entry.id, label: entry.label, hint: entry.hint };
        })
      };
    },
    // The district action controller. The context menu and the Home rail call
    // exactly these, which is what keeps every surface on one validation,
    // persistence, announcement, and failure path (#346 FR-156).
    districtActions: {
      resize: function (groupId) {
        return startGroupResize((lastMount && lastMount.container) || null, groupId);
      },
      fitToContents: function (groupId) {
        return fitGroupToContents((lastMount && lastMount.container) || null, groupId);
      },
      setCollapsed: function (groupId, collapsed) {
        return setGroupCollapsed((lastMount && lastMount.container) || null, groupId, collapsed);
      },
      setAppearance: function (groupId, choice) {
        return setGroupAppearance((lastMount && lastMount.container) || null, groupId, choice);
      },
      resetAppearance: function (groupId) {
        return resetGroupAppearance((lastMount && lastMount.container) || null, groupId);
      },
      retryLastFailure: retryLastDistrictAction,
      hasRetry: function () {
        return !!lastDistrictFailure;
      }
    },
    setSelectedId: function (container, workspaces, id, options) {
      if (!container) {
        selectedId = id || '';
        return;
      }
      applySelection(container, workspaces || [], id || '', options);
    },
    // beginMove is a folder setup's Move link: the automatic layout already
    // placed the building, so this selects it, centres it and turns Move on.
    // Arrow keys move it and Enter saves; Escape or leaving writes nothing.
    beginMove: beginMove,
    reveal: reveal,
    canRevealTeamPlace: (host, place) => Boolean(teamTarget(host, place)),
    revealTeamPlace: function (host, place) {
      var target = teamTarget(host, place);
      if (!target) return false;
      if (!place.unitName)
        return reveal(target.id, { frameFolder: true, onSelect: lastMount.state.onSelect });
      applySelection(host, lastMount.state.workspaces, '', { onSelect: lastMount.state.onSelect });
      frameReadable(host, target);
      this.updateUnits(
        host,
        scopeUnits.map(unit => ({ ...unit, selected: unit.id === target.id }))
      );
      return true;
    },
    frameHQCreation: frameHQCreation,
    playHQAssembly: playHQAssembly,
    playAssembly: playAssembly,
    hasBuilding: id =>
      !!lastMount && buildings(lastMount.container).some(el => buildingId(el) === id),
    // Hide only the artwork while confirmed additions wait their turn. The
    // tile and its keyboard targets remain available across map refreshes.
    queueBuildings: function (ids) {
      queuedBuildings = queueTiles(ids, 'is-awaiting-build');
    },
    queueManagers: function (ids) {
      queuedManagers = queueTiles(ids, 'is-awaiting-manager');
    },
    needsPlacement: id => layoutState.status === 'ready' && !layoutState.positions[id],
    buildOnArrival: buildOnArrival,
    finishAssemblies: finishBuilds,
    isAssembling: function (id) {
      return activeBuilds.has(id);
    },
    canPresentHQCreation: function () {
      return !scopeGroupId && !placementSession && !moveState;
    },
    // panBy moves the camera by screen pixels, for an overlay that must bring
    // a building into the part of the map it can see (the Commander's Show).
    // Navigation only: nothing is selected and the camera is not saved.
    panBy: panBy,
    // Frame workspaces that were just put on the map and mark their tiles for
    // a moment (map-library-setup FR-17). placedBounds is its pure half.
    framePlaced: framePlaced,
    additionPins: additionPins,
    placeAdditions: placeAdditions,
    placedBounds: placedBounds,
    districtMenuItems: districtMenuItems,
    scopedEmptyHTML: scopedEmptyHTML,
    setLibraryEmptyState: setLibraryEmptyState,
    // The City Economy's read-only view of a tile. The Map never fetches or
    // writes any of this: the host hands it a snapshot on mount and these draw
    // from it (city-economy FR35, FR36). Exported so the badge and pile can be
    // asserted without a browser.
    economy: {
      setSnapshot: setEconomySnapshot,
      tileView: economyTileView,
      badgesHTML: economyBadgesHTML
    },
    // Project-library badges (library-manager-notifications FR 11), exported
    // so the validation and markup can be asserted without a browser.
    libraryBadges: {
      setSnapshot: setLibraryBadges,
      badgeHTML: libraryBadgeHTML
    },
    // A linked song's facts on its tile's meta line (song-card PRD FR10).
    songFacts: {
      setSnapshot: setSongFacts
    },
    // A folder agent's live line in its tile's status slot.
    folderAgentLines: {
      setSnapshot: setFolderAgentLines,
      statusText: tileStatusText,
      // In place, with no re-mount: a member's live line on its tile (rule 7).
      update: updateFolderAgentLines
    },
    // The face of the agent working on a tile, shown with its line.
    folderAgentFaces: {
      setSnapshot: setFolderAgentFaces
    },
    // A folder agent that waits on the owner: the snapshot gate and the pure
    // roll-up that puts each wait at the one place the map draws for it.
    folderAgentWaits: {
      setSnapshot: setFolderAgentWaits,
      sanitize: sanitizeFolderAgentWaits,
      placeIndex: waitPlaceIndex,
      rollUp: rollUpFolderAgentWaits,
      // In place, with no re-mount (rule 6): marks appear, change and clear
      // without costing the camera or the selection.
      update: updateFolderAgentWaits,
      markHTML: waitMarkHTML
    },
    workspaceUpdates: {
      setSnapshot: setWorkspaceUpdateBadges,
      update: updateWorkspaceBadges,
      markerHTML: workspaceUpdateMarkers,
      routes: workspaceUpdateRoutes
    },
    computeLayout: computeMapLayout,
    // The task-run show's live activity layer. The map subscribes to
    // window.OriMapActivityFeed itself on mount; these are the pieces tests and
    // hosts can read without a browser.
    activity: {
      tileAccessibleName: tileAccessibleName,
      targetFor: activityTargetFor,
      isConnected: function () {
        return activityConnected;
      },
      timings: {
        dwellMs: ACTIVITY_DWELL_MS,
        finishMs: ACTIVITY_FINISH_MS,
        bubbleMinZoom: ACTIVITY_BUBBLE_MIN_ZOOM,
        announceGapMs: ACTIVITY_ANNOUNCE_GAP_MS,
        taskStartGraceMs: TASK_START_GRACE_MS
      }
    },
    // Test-only seam: the activity layer's clock, so dwell and the
    // announcement throttle can be driven without waiting.
    _setActivityClockForTest: function (clock) {
      activityClock =
        typeof clock === 'function'
          ? clock
          : function () {
              return Date.now();
            };
    },
    // Scoped mode's pure halves (group page Detachment map): which records a
    // group's map draws, whether a group is nested, how its district presents,
    // what the opening camera frames, and which drops it keeps.
    getScopeGroupId: function () {
      return scopeGroupId;
    },
    scopeWorkspacesToGroup: scopeWorkspacesToGroup,
    isNestedGroup: isNestedGroup,
    scopedGroupPresentation: scopedGroupPresentation,
    scopedFrameBounds: scopedFrameBounds,
    normalizeFrameInsets: normalizeFrameInsets,
    normalizeScopeUnits: normalizeScopeUnits,
    placeScopedUnits: placeScopedUnits,
    /**
     * Refresh what the group's agents show — status, tone, selection, portrait —
     * without a re-mount, which would rebuild the ground under a user mid-look.
     * Returns false when the set of agents itself changed; the host re-mounts
     * then, because a new agent needs a place to stand.
     */
    updateFolderShapes: updateFolderShapes,
    updateSourceFolders: updateSourceFolders,
    usesExistingWorkFolder: usesExistingWorkFolder,
    updateUnits: function (container, units) {
      if (!container || !scopeGroupId || !lastMount || lastMount.container !== container) {
        return false;
      }
      var next = normalizeScopeUnits(units);
      var sameSet =
        next.length === scopeUnits.length &&
        next.every(function (unit, index) {
          return unit.id === scopeUnits[index].id && unit.commander === scopeUnits[index].commander;
        });
      if (!sameSet) return false;
      scopeUnits = next;
      if (lastMount.state) lastMount.state = Object.assign({}, lastMount.state, { units: units });
      var byId = Object.create(null);
      next.forEach(function (unit) {
        byId[unit.id] = unit;
      });
      if (!lastWorldLayout) return true;
      (lastWorldLayout.units || []).forEach(function (record) {
        if (byId[record.id]) record.unit = byId[record.id];
        if (
          typeof document === 'undefined' ||
          typeof document.createElement !== 'function' ||
          typeof container.querySelector !== 'function'
        ) {
          return;
        }
        var el = container.querySelector('.ws-map-unit[data-unit-id="' + record.id + '"]');
        if (!el) return;
        var holder = document.createElement('div');
        holder.innerHTML = unitHTML(record, 0);
        var fresh = holder.firstChild;
        if (!fresh) return;
        // Keep the element — its listeners, focus, pointer capture, and any move
        // preview — and take the fresh one's content and state.
        var transient = ['is-dragging', 'is-blocked', 'is-unsaved', 'is-settled'].filter(
          function (name) {
            return el.classList.contains(name);
          }
        );
        el.className = fresh.className;
        transient.forEach(function (name) {
          el.classList.add(name);
        });
        el.setAttribute('aria-pressed', fresh.getAttribute('aria-pressed'));
        el.setAttribute('aria-label', fresh.getAttribute('aria-label'));
        el.innerHTML = fresh.innerHTML;
        // The fresh content has no activity overlay; put a working agent's
        // lamp and bubble back (task-run-show FR23).
        if (record.unit) {
          paintActivityTarget(container, {
            key: 'unit:' + record.id,
            kind: 'unit',
            id: record.id,
            agent: record.unit.name
          });
        }
      });
      return true;
    },
    // The coordinate engine: saved anchors, deterministic fallback placement,
    // district effective frames, content bounds, and world sizing, all pure so
    // they can be asserted without a browser (FR-123).
    computeWorldLayout: computeWorldLayout,
    homeLayout: homeLayout,
    // The one district geometry, exported so frame assertions are written
    // against the implementation's padding rather than against copied numbers
    // that silently drift from it (#346 FR-43).
    districtGeometry: {
      padX: DISTRICT_PAD_X,
      padY: DISTRICT_PAD_Y,
      memberWidth: MEMBER_W,
      memberHeight: MEMBER_H,
      minWidth: DISTRICT_MIN_W,
      minHeight: DISTRICT_MIN_H
    },
    // The curated, app-defined preset catalogs. They are identifiers with human
    // names, never CSS (FR-125), and the server validates writes against the
    // same lists.
    districtAccents: DISTRICT_ACCENT_CATALOG.map(function (entry) {
      return { id: entry.id, label: entry.label };
    }),
    districtThemes: DISTRICT_THEME_CATALOG.map(function (entry) {
      return { id: entry.id, label: entry.label, hint: entry.hint };
    }),
    // Pure district frame math (FR-123).
    effectiveDistrictFrame: effectiveDistrictFrame,
    reconcileCustomFrame: reconcileCustomFrame,
    // Drop-to-group resolution (#346 FR-6a): which district a release lands in,
    // and what that means for membership.
    districtAtPoint: districtAtPoint,
    dropMembershipIntent: dropMembershipIntent,
    // Exposed only so the cycle rule can be checked against Tree's own, which
    // this module cannot import (it is a plain deferred script, not a module).
    _dropRejectionReasonForTest: dropRejectionReason,
    // The one resize geometry and the one collision rule, shared by the pointer,
    // keyboard, context-menu, and rail paths (#346 FR-156).
    districtResize: {
      handles: RESIZE_HANDLES.slice(),
      handleLabels: Object.assign({}, RESIZE_HANDLE_LABELS),
      resizeFrame: resizeFrame,
      rectsOverlap: rectsOverlap,
      frameConflict: frameConflict
    },
    // Pure camera math (FR-123). Exported so pointer-centred zoom, framing, and
    // clamping can be asserted exactly rather than eyeballed.
    camera: {
      clampZoom: clampZoom,
      screenToWorld: screenToWorld,
      worldToScreen: worldToScreen,
      zoomAroundPoint: zoomAroundPoint,
      zoomAroundCenter: zoomAroundCenter,
      fitBounds: fitBounds,
      centerOn: centerOn,
      clampCamera: clampCamera,
      limits: { min: MIN_ZOOM, max: MAX_ZOOM, step: ZOOM_STEP }
    },
    // Returning to this tab's Map changes only the viewport, never layout.
    restoreCamera: function (container, saved) {
      if (
        !lastMount ||
        lastMount.container !== container ||
        !Number.isFinite(saved.centerX) ||
        !Number.isFinite(saved.centerY) ||
        !Number.isFinite(saved.zoom)
      )
        return;
      cameraReady = true;
      setCamera(saved, container, { persist: false });
    },
    getCamera: function () {
      return { centerX: camera.centerX, centerY: camera.centerY, zoom: camera.zoom };
    },
    // Reviewed placement API. sessions.js owns the draft token/revision and the
    // real workspace POST; the Map only returns an exact candidate or a Back
    // request and never writes a placeholder layout record.
    beginPlacement: beginPlacement,
    updateDraftPlacementName: updateDraftPlacementName,
    suspendDraftPlacement: suspendDraftPlacement,
    setDraftPlacementPending: setDraftPlacementPending,
    endPlacement: endPlacement,
    canReturnFromPlacement: function (token) {
      return (
        placementReturnOwner === token &&
        (!placementSession || placementMatches(placementSession, token)) &&
        !moveState &&
        !dragState &&
        !clusterDrag &&
        !resizeState
      );
    },
    cancelPlacement: cancelPlacement,
    commitPlacement: commitPlacement,
    // Legacy Build seam retained for older callers while the shared wizard now
    // uses the reviewed placement API above.
    completeBuild: completeBuild,
    // A normal create has no chosen Map point. Give a newly grouped workspace a
    // safe interior/adjacent site while leaving explicit Build coordinates and
    // every existing building untouched.
    placeCreatedGroupMember: placeCreatedGroupMember,
    groupMemberPlacement: groupMemberPlacement,
    cancelBuild: function () {
      cancelBuild();
    },
    hasPendingBuild: function () {
      return !!buildState.pending;
    },
    // Compatibility bridge while old context-menu Build callers enter the
    // reviewed wizard. It exposes only a suggested coordinate/group label;
    // beginPlacement consumes it and clears the legacy state before any create.
    getPendingBuild: function () {
      if (!buildState.pending) return null;
      return {
        point: { x: buildState.pending.x, y: buildState.pending.y },
        group: buildState.group ? { id: buildState.group.id, name: buildState.group.name } : null
      };
    },
    retryPlacement: retryFailedPlacement,
    snapPoint: snapPoint,
    snapStep: SNAP_STEP,
    hasUndoableReset: function () {
      return !!undoSnapshot;
    },
    computeStats: computeStats,
    // The context menu's pure halves: the item set a target offers, the markup
    // that renders it, and the edge-flipping placement math (FR-17, FR-123).
    contextMenuItemsFor: contextMenuItemsFor,
    contextMenuHTML: contextMenuHTML,
    contextMenuPosition: menuPosition,
    closeContextMenu: function () {
      closeContextMenu({ restoreFocus: false });
    },
    tileHTML: tileHTML,
    districtHTML: districtHTML,
    overviewBodyHTML: overviewBodyHTML,
    // Home's current Map context modal reuses this exact inline portrait rather
    // than maintaining a second generated appearance for the same name. It does
    // not pass an href, so that portrait stays a span.
    agentPortraitHTML: function (name, isKeeper) {
      return avatarHTML(name, isKeeper ? 'is-keeper' : '');
    },
    // Test-only seam for the portrait's link behaviour (agents-page-ux FR-38).
    avatarHTML: avatarHTML,
    selBarHTML: selBarHTML,
    hqSiteView: hqSiteView,
    hqSiteHTML: hqSiteHTML,
    hqMenuItems: hqMenuItems,
    hqOverviewHTML: hqOverviewHTML,
    setHQStatus: setHQStatus,
    // Bounded relationship facts so the reserved site can name the hired
    // assistant it belongs to. Presentation only.
    setPersonalAssistant: setPersonalAssistant,
    // The one reconciled layout state both surfaces read. Exposed so Home and
    // the /workspaces launcher can reflect "positions cannot be saved right
    // now" without each keeping its own copy (FR-4, FR-105).
    refreshLayout: refreshLayout,
    getLayoutState: function () {
      var groups = Object.create(null);
      Object.keys(layoutState.groups).forEach(function (id) {
        groups[id] = Object.assign({}, layoutState.groups[id]);
      });
      return {
        status: layoutState.status,
        revision: layoutState.revision,
        snapToGrid: layoutState.snapToGrid,
        readOnly: layoutState.status !== 'ready',
        positions: Object.assign(Object.create(null), layoutState.positions),
        groups: groups,
        viewport: layoutState.viewport ? Object.assign({}, layoutState.viewport) : null
      };
    },
    // Test-only seams for the reset/undo lifecycle, so the geometry snapshot
    // and the local clear can be asserted without driving window.confirm.
    _captureGeometrySnapshotForTest: captureGeometrySnapshot,
    _resetLayoutForTest: function () {
      Object.keys(layoutState.groups).forEach(function (id) {
        var record = layoutState.groups[id];
        record.sizingMode = 'auto';
        record.frame = null;
        record.collapsed = false;
        if (isDefaultPresentation(record)) delete layoutState.groups[id];
      });
      layoutState.positions = Object.create(null);
    },
    // Test-only seam for the persisted layout, so coordinate behavior can be
    // asserted without a network round-trip.
    _setLayoutForTest: function (payload, status) {
      applyLayoutPayload(payload || {});
      layoutState.status = status || 'ready';
    },
    // Test-only seam for the lazily-read setup status, so the overview's setup
    // row can be asserted without a network round-trip.
    _setSetupStatusForTest: function (workspaceId, status) {
      setupStatusCache[workspaceId] = status;
    },
    // Test-only seam for the real designated-HQ tile badge.
    _setHQWorkspaceIdForTest: function (id) {
      hqWorkspaceId = id;
      hqStatus = id ? { valid: true, workspace_id: id } : null;
    }
  };
})();
