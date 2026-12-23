/*
 * Coachmark registry — the browser's allowlist of controls Ori may point at.
 *
 * The server sends a typed key such as "new_agent". This file is the only place
 * a key becomes an element, and it does so through selectors written here, by
 * hand, in advance. No selector ever arrives over the wire, so neither the
 * server nor a model can aim the guide at arbitrary page structure
 * (PRD FR-41).
 *
 * A coachmark marks and focuses. It never clicks, never submits, and never
 * changes a value — pointing at the New Agent button must not create an agent
 * (FR-42).
 *
 * Loaded as a classic deferred script; `window.OriGuideCoachmarks` is the seam
 * the controller and unit tests use.
 */
(function () {
  'use strict';

  // key -> { routes, selector, label, local, group }
  //
  // `group: true` marks a key whose selector names a group of controls (a
  // fieldset, an editor) rather than one control. The mark goes on the group;
  // focus goes to the control inside it that Tab would reach (focusTarget).
  //
  // `routes` records which pages own the control. A key is only honoured on its
  // own route, so a stale key from a previous page cannot mark a same-named
  // element somewhere else.
  //
  // `local: true` marks a key no server topic can ask for — one a page uses to
  // point at its own UI. Every other key mirrors registeredCoachmarkKeys in
  // internal/agenthttp/ori_guide_topics.go and is checked against it from both
  // sides, so a server-addressable key added to one side and not the other
  // fails a test rather than silently producing a coachmark that never
  // appears. A local key is deliberately absent from that list: adding it
  // would tell the server about a control no topic will ever name.
  var REGISTRY = {
    workspace_manager: {
      routes: ['/'],
      selector: '#personalAssistantLauncher',
      label: 'Open your Personal Assistant'
    },
    quick_capture: {
      routes: ['/'],
      selector: '#cockpitCaptureBtn',
      label: 'Quick note'
    },
    new_workspace: {
      routes: ['/', '/workspaces'],
      selector: '#cockpitNewWorkspaceBtn',
      label: 'New Workspace'
    },
    // The key keeps its name: the server allowlist knows it. What it points at
    // is the Desk rail's Files item, or the narrow screen's Destination picker
    // when the rail is not drawn. `firstVisible` makes resolve() take whichever
    // of the two is on screen rather than the first in the page.
    view_toggle: {
      routes: ['/'],
      selector: '.desk-rail [data-desk-destination="tree"], [data-map-picker]',
      firstVisible: true,
      label: 'Files in the Desk rail'
    },
    new_agent: {
      routes: ['/agents'],
      selector: '#newAgentBtn',
      label: 'Hire'
    },
    // The roster's first card. Used by the first-visit hint that replaced the
    // header's instructional sentence: the page no longer explains card
    // selection in prose to every visitor forever, it points at a card once
    // (agents-page-ux FR-20/FR-78).
    //
    // Cards mount after the roster's list request settles, so the caller asks
    // for the bounded wait rather than resolving into an empty grid.
    select_agent: {
      routes: ['/agents'],
      selector: '.roster-card__open',
      label: 'an agent card',
      local: true
    },
    // The checkbox that starts a multi-agent selection — the second half of
    // what the removed sentence taught.
    select_agent_check: {
      routes: ['/agents'],
      selector: '.roster-card__check',
      label: "an agent card's checkbox",
      local: true
    },
    agent_toolbox: {
      routes: ['/agents'],
      // The Inspector's Toolbox tab. Present only once an agent is open, which
      // resolve() handles: an absent target degrades to the destination rather
      // than marking nothing.
      selector: '#tab-toolbox',
      label: "an agent's Toolbox tab"
    },
    action_center_review: {
      routes: ['/action-center'],
      selector: '#action-center-list',
      label: 'the Action Center review list'
    },
    add_mcp_server: {
      routes: ['/mcp'],
      selector: '#addServerBtn',
      label: 'Add MCP Server'
    },
    // The guided Personal HQ walkthrough. Both selectors are hand-written
    // attributes on Home's own markup; the walkthrough sends only these keys.
    personal_hq_site: {
      routes: ['/'],
      selector: '[data-hq-site]',
      label: 'the reserved Personal HQ site'
    },
    personal_hq_build: {
      routes: ['/'],
      // The Build action inside the HQ site's context dialog. Present only once
      // the user has selected the site, which resolve() handles: an absent
      // target yields no mark rather than a mark on something else.
      selector: '[data-hq-action="build"]',
      label: 'Build My HQ'
    },
    // The unified workspace creator's Create button, for the Tidy your
    // Downloads walkthrough (starter missions Mission 02). Local: no server
    // topic names it. The button is hidden until the creator's last step, so the
    // walkthrough re-presents on each creator step until it resolves.
    create_workspace_submit: {
      routes: ['/'],
      selector: '#createFolderBtn',
      label: 'Create Workspace',
      local: true
    },
    // Mission 01, "Meet your assistant" (meet-assistant-quest.js). All local:
    // no server topic names them. Home's prompt points at the Agents nav entry;
    // on the Agents page the walkthrough marks each control of the Create Agent
    // modal's assistant preset in turn. The preset's controls exist only while
    // it is open, which resolve() handles: an absent target yields no mark.
    nav_agents: {
      routes: ['/'],
      selector: '#navAgentsLink',
      label: 'Agents',
      local: true
    },
    assistant_name: {
      routes: ['/agents'],
      selector: '#cr-name',
      label: "your assistant's name",
      local: true
    },
    assistant_face: {
      routes: ['/agents'],
      selector: '#cr-appearance-host',
      label: "your assistant's face",
      local: true,
      group: true
    },
    assistant_focus: {
      routes: ['/agents'],
      selector: '#cr-focus-group',
      label: 'what your assistant helps with',
      local: true,
      group: true
    },
    assistant_model: {
      routes: ['/agents'],
      selector: '#cr-model-group',
      label: 'the AI your assistant thinks with',
      local: true,
      group: true
    },
    assistant_hire: {
      routes: ['/agents'],
      selector: '#createSubmit',
      // The button carries the assistant's name, so the key names its job.
      label: 'the Hire button',
      local: true
    }
    // Deliberately absent:
    //
    // /vaults — its controls are rendered by page script with no stable ids, so
    // any selector here would be a guess that breaks silently.
    //
    // account connection — the connect control lives on /settings, but the
    // Connection topic's canonical destination is /vaults, and the server only
    // offers a coachmark on a topic's own route. An entry here would never fire.
    //
    // Both fall back to the canonical destination, which is the documented
    // behaviour rather than a missing feature (PRD FR-43).
  };

  function normalizeRoute(route) {
    var r = String(route || '/').trim();
    if (!r.startsWith('/')) return '/';
    if (r.length > 1 && r.endsWith('/')) r = r.slice(0, -1);
    return r === '' ? '/' : r;
  }

  function entryFor(key) {
    if (!key || typeof key !== 'string') return null;
    return Object.prototype.hasOwnProperty.call(REGISTRY, key) ? REGISTRY[key] : null;
  }

  // supports reports whether a key is registered for a route at all — separate
  // from whether its element currently exists, because those are different
  // failures and the guide explains them differently (FR-43).
  function supports(key, route) {
    var entry = entryFor(key);
    if (!entry) return false;
    var r = normalizeRoute(route);
    return entry.routes.some(function (allowed) {
      return normalizeRoute(allowed) === r;
    });
  }

  // resolve returns the live element for a key, or null when the key is
  // unknown, wrong for this route, or its target is absent or hidden. A hidden
  // target counts as absent: marking something the user cannot see would be a
  // promise the page does not keep.
  function resolve(key, route, doc) {
    var d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d || !supports(key, route)) return null;

    function visible(node) {
      if (!node) return false;
      if (node.hidden || node.getAttribute('aria-hidden') === 'true') return false;
      return typeof node.getClientRects !== 'function' || node.getClientRects().length > 0;
    }

    try {
      if (REGISTRY[key].firstVisible) {
        // A key with two homes (a wide and a narrow control) is on screen in
        // only one of them; the first match in the page may be the hidden one.
        return (
          Array.prototype.find.call(d.querySelectorAll(REGISTRY[key].selector), visible) || null
        );
      }
      var el = d.querySelector(REGISTRY[key].selector);
      return visible(el) ? el : null;
    } catch (err) {
      return null;
    }
  }

  var CONTROL_SELECTOR = [
    'input:not([type="hidden"]):not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'button:not([disabled])',
    'a[href]',
    '[tabindex]:not([tabindex="-1"])'
  ].join(', ');

  // focusTarget returns what a coachmark focuses for the element resolve()
  // found: the element itself, or for a group, the control inside it that Tab
  // would reach — the checked radio of a radio group, otherwise the first
  // visible control. A group with no control inside yields the group itself,
  // whose focus() is then a harmless no-op.
  function focusTarget(key, el) {
    var entry = entryFor(key);
    if (!el || !entry || !entry.group || typeof el.querySelectorAll !== 'function') return el;
    var controls = Array.prototype.filter.call(el.querySelectorAll(CONTROL_SELECTOR), function (c) {
      return typeof c.getClientRects !== 'function' || c.getClientRects().length > 0;
    });
    var first = controls[0];
    if (!first) return el;
    if (first.type === 'radio') {
      var checked = controls.filter(function (c) {
        return c.type === 'radio' && c.name === first.name && c.checked;
      })[0];
      if (checked) return checked;
    }
    return first;
  }

  function labelFor(key) {
    var entry = entryFor(key);
    return entry ? entry.label : '';
  }

  function keys() {
    return Object.keys(REGISTRY);
  }

  // The keys a server topic may name. Excludes local ones, which only a page
  // can trigger, so the browser/server key check compares like with like.
  function serverKeys() {
    return Object.keys(REGISTRY).filter(function (key) {
      return !REGISTRY[key].local;
    });
  }

  var api = {
    supports: supports,
    resolve: resolve,
    focusTarget: focusTarget,
    labelFor: labelFor,
    keys: keys,
    serverKeys: serverKeys,
    normalizeRoute: normalizeRoute,
    // Exposed so tests assert against the real table rather than a copy that
    // could drift from it.
    REGISTRY: REGISTRY
  };

  if (typeof window !== 'undefined') {
    window.OriGuideCoachmarks = api;
  }
})();
