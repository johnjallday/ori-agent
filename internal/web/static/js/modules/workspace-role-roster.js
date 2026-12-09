/*
 * Workspace role roster — the one component that draws a blueprint's roles.
 *
 * A role is a slot, not an agent. It is empty until someone fills it, by
 * creating a new agent for it or by assigning one they already have. An empty
 * role is an invitation, not a failure: "Missing" never uses the danger palette
 * and never sets role="alert" (FR6).
 *
 * Both surfaces render from here — the Create Workspace Team step, where
 * nothing is persisted yet, and the workspace's own roster, where every action
 * persists immediately. They pass the same projection shape and differ only in
 * their callbacks, so the two can never describe different teams (FR20/FR33).
 *
 * This module does no fetching and no persistence. It maps a roster projection
 * to rows, draws them, and calls back. The host owns "which roles are filled" —
 * adding a second copy of that here is exactly the bug the draft module exists
 * to prevent.
 *
 * Loaded as a classic deferred script so it is installed before the wizard and
 * workspace controllers run; `window.WorkspaceRoleRoster` is also the surface
 * the unit tests evaluate in a node:vm sandbox.
 */
(function () {
  'use strict';

  var STATE_EMPTY = 'empty';
  var STATE_FILLED = 'filled';

  var SOURCE_CREATED = 'created';
  var SOURCE_ASSIGNED = 'assigned';
  var SOURCE_AUTO = 'auto';
  var SOURCE_SHARED = 'shared';
  var SOURCE_EQUIPPED = 'equipped';

  var SCOPE_HOME = 'home';
  var SCOPE_PROJECT = 'project';

  // Written once, shared between surfaces. A tag that reads differently in the
  // wizard and on the workspace is the same defect as a count that disagrees.
  var COPY = {
    missing: 'Missing',
    optional: 'Optional',
    primary: 'PRIMARY',
    specialist: 'SPECIALIST',
    create: 'Create',
    // Assigning reuses an agent the person already has: said in their words,
    // and quieter than a new hire.
    assign: 'Use an agent you have…',
    edit: 'Edit',
    clear: 'Clear',
    needsClear: 'Needs clear',
    scopeProject: 'this workspace only',
    scopeHome: 'group scope only',
    sourceCreated: 'New agent',
    sourceAssigned: 'Your saved agent',
    sourceGroup: 'Existing group holder',
    // A required role nobody was chosen for: Ori fills it when the workspace
    // is created, with a new agent or with the one the Home already has.
    sourceAuto: 'Created for you',
    sourceShared: 'Already on this Base',
    // The workspace's own manager took this role on top of its own
    // instructions when the workspace became a Base.
    sourceEquipped: 'Your manager',
    chooseOther: 'Choose a different agent',
    openEditor: 'Open in Agents',
    emptyRoster: 'This blueprint declares no roles.',
    alsoHere: 'Also in this workspace',
    giveRole: 'Give a role…',
    useRecommended: 'Use recommended',
    chooseAnother: 'Choose another',
    createNew: 'Create new',
    staffingRecommended: 'A fit from your saved agents',
    staffingChoice: 'Choose a saved agent — the evidence is not decisive.',
    staffingNoMatch:
      'No suitable saved match was found. You can choose manually or create a new agent.',
    staffingUnavailable: 'Recommendations are unavailable. Choose manually or create a new agent.',
    staffingStale: 'This advice has changed. Ask your assistant to refresh it, or choose manually.',
    staffingPartial: 'Only part of the roster could be assessed.',
    staffingAssignmentsUnknown: 'Current assignments could not be fully verified.',
    staffingPreserved: 'Reuses the saved profile. Its settings stay as they are.'
  };

  // Display order (FR40). The primary slot leads whatever its state, because it
  // is the one that decides whether the workspace can do anything at all. Then
  // the roles still waiting on a required decision, then the settled ones, and
  // last the optional roles nobody has to fill — quieter, and below Missing.
  var BUCKET_PRIMARY = 0;
  var BUCKET_REQUIRED_EMPTY = 1;
  var BUCKET_FILLED = 2;
  var BUCKET_OPTIONAL_EMPTY = 3;

  function text(value) {
    return String(value == null ? '' : value).trim();
  }

  function sortBucket(role) {
    if (role.primary) return BUCKET_PRIMARY;
    if (role.state === STATE_FILLED) return BUCKET_FILLED;
    return role.required ? BUCKET_REQUIRED_EMPTY : BUCKET_OPTIONAL_EMPTY;
  }

  function scopeLine(scope) {
    return scope === SCOPE_HOME ? COPY.scopeHome : COPY.scopeProject;
  }

  function sourceLabel(source) {
    if (source === 'group') return COPY.sourceGroup;
    if (source === SOURCE_AUTO) return COPY.sourceAuto;
    if (source === SOURCE_SHARED) return COPY.sourceShared;
    if (source === SOURCE_EQUIPPED) return COPY.sourceEquipped;
    return source === SOURCE_ASSIGNED ? COPY.sourceAssigned : COPY.sourceCreated;
  }

  // The state tag carries the state in WORDS (FR67). Colour is decoration on
  // top of it, never the only signal.
  function stateTag(role) {
    if (role.state === STATE_FILLED) {
      return { key: 'filled', label: text(role.agent && role.agent.name) };
    }
    return role.required
      ? { key: 'missing', label: COPY.missing }
      : { key: 'optional', label: COPY.optional };
  }

  // rowsFrom is the whole projection→view mapping, kept pure so the tests can
  // assert the states and the order without a DOM.
  function rowsFrom(roster) {
    var roles = (roster && Array.isArray(roster.roles) ? roster.roles : []).map(
      function (role, index) {
        var normalized = {
          roleId: text(role && role.role_id),
          label: text(role && role.label),
          description: text(role && role.description),
          scope: text(role && role.scope) === SCOPE_HOME ? SCOPE_HOME : SCOPE_PROJECT,
          required: Boolean(role && role.required),
          primary: Boolean(role && role.primary),
          state: text(role && role.state) === STATE_FILLED ? STATE_FILLED : STATE_EMPTY,
          agent: (role && role.agent) || null,
          source: text(role && role.source),
          readOnly: Boolean(role && role.read_only),
          readOnlyReason: text(role && role.read_only_reason),
          needsClear: Boolean(role && role.needs_clear),
          // Filled by the create itself rather than by a choice of the user's:
          // the row offers the choice instead of Edit and Clear.
          auto: Boolean(role && role.auto),
          // What the blueprint proposes for this role, so the Create form can
          // show the instructions the agent would actually get rather than an
          // empty box that hides them.
          proposed: (role && role.proposed) || null,
          recommended: Boolean(role && role.recommended),
          staffing: (role && role.staffing) || null,
          declarationIndex: index
        };
        // A role can only be filled by an agent; a projection claiming otherwise
        // is treated as empty rather than drawn as a row with no one in it.
        if (normalized.state === STATE_FILLED && !normalized.agent) {
          normalized.state = STATE_EMPTY;
        }
        if (normalized.state !== STATE_FILLED) normalized.auto = false;
        normalized.designation = normalized.primary
          ? normalized.scope === SCOPE_HOME
            ? 'GROUP COORDINATOR'
            : 'PROJECT LEAD'
          : COPY.specialist;
        normalized.scopeLine = scopeLine(normalized.scope);
        normalized.tag = normalized.needsClear
          ? {
              key: 'stale',
              label: [text(normalized.agent && normalized.agent.name), COPY.needsClear]
                .filter(Boolean)
                .join(' · ')
            }
          : stateTag(normalized);
        normalized.sourceLabel =
          normalized.state === STATE_FILLED
            ? normalized.needsClear
              ? 'Review this choice'
              : normalized.recommended
                ? 'Recommended · saved agent'
                : sourceLabel(normalized.source)
            : '';
        normalized.quiet = normalized.state === STATE_EMPTY && !normalized.required;
        normalized.bucket = sortBucket(normalized);
        return normalized;
      }
    );

    roles.sort(function (left, right) {
      if (left.bucket !== right.bucket) return left.bucket - right.bucket;
      return left.declarationIndex - right.declarationIndex;
    });
    return roles;
  }

  // headerCount is the roster's one-line answer to "how staffed is this?"
  // (FR37). It counts what the projection says, never a separate tally.
  function headerCount(roster) {
    var roles = roster && Array.isArray(roster.roles) ? roster.roles : [];
    var filled = roles.filter(function (role) {
      return text(role && role.state) === STATE_FILLED;
    }).length;
    return filled + ' of ' + roles.length + ' role' + (roles.length === 1 ? '' : 's') + ' filled';
  }

  function element(tag, className, textContent) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (textContent != null) node.textContent = textContent;
    return node;
  }

  function avatarMarkup(agent) {
    if (!agent) return '';
    if (typeof window === 'undefined' || !window.AgentAvatar || !window.AgentAvatar.markup)
      return '';
    var appearance = agent.appearance || null;
    var characterId = String(
      (appearance && appearance.character && appearance.character.catalog_id) || ''
    ).trim();
    return window.AgentAvatar.markup(
      {
        name: agent.name,
        role: agent.role,
        appearance: appearance,
        // Character portraits require their catalog asset as well as the saved
        // appearance choice. Keep this synchronous, like the other workspace
        // roster: an unloaded or withdrawn entry truthfully falls back.
        character:
          characterId && window.CharacterCatalog ? window.CharacterCatalog.get(characterId) : null
      },
      { size: 32, className: 'ws-role-row__avatar' }
    );
  }

  // Every action names the role it acts on, so a screen reader hears "Assign an
  // agent to Mix Engineer" rather than the fourth "Assign" on the page (FR70).
  function actionButton(label, accessibleName, className) {
    var button = element('button', className, label);
    button.type = 'button';
    button.setAttribute('aria-label', accessibleName);
    return button;
  }

  // NOTE: this component deliberately owns no form. Create hands the role back
  // to its host, which opens the app's canonical Create Agent modal prefilled
  // for that role. Two reasons: the app already has ONE agent-creation form
  // (agent-create-form.js, mounted into #addAgentModal), and a second, poorer
  // one here would be exactly the "never add a second creation form" problem —
  // this roster's three fields could not offer type, system prompt,
  // temperature, or web tools.
  //
  // The Create Workspace wizard reaches that modal without nesting: it
  // SUSPENDS itself, shows the agent modal, and restores on close. That swap is
  // the established pattern in this step, which is why "never open a dialog"
  // does not apply — nothing is ever stacked on the full-screen surface.
  function renderStaffingAdvice(row, options) {
    var advice = row.staffing;
    var panel = element('div', 'ws-role-advice');
    panel.setAttribute('aria-label', 'Saved-agent advice for ' + row.label);
    var states = {
      recommended: COPY.staffingRecommended,
      needs_choice: COPY.staffingChoice,
      no_suitable_match: COPY.staffingNoMatch,
      unavailable: COPY.staffingUnavailable,
      stale: COPY.staffingStale
    };
    var status = element(
      'p',
      'ws-role-advice__status',
      (states[advice.state] || COPY.staffingUnavailable) +
        (options.compact && !advice.assignmentsComplete
          ? ' ' + COPY.staffingAssignmentsUnknown
          : '')
    );
    status.setAttribute('role', 'status');
    panel.append(status);
    if (!advice.complete) panel.append(element('p', 'ws-role-advice__note', COPY.staffingPartial));
    if (!options.compact && !advice.assignmentsComplete)
      panel.append(element('p', 'ws-role-advice__note', COPY.staffingAssignmentsUnknown));
    if (!['recommended', 'needs_choice'].includes(advice.state)) return panel;
    var choices = Array.isArray(advice.choices) ? advice.choices.slice(0, 4) : [];
    function choiceCard(choice, index) {
      var card = element('div', 'ws-role-advice__choice');
      card.append(element('strong', 'ws-role-advice__name', text(choice.name)));
      var readiness = choice.configured
        ? 'Model configured; not live-tested.'
        : 'Configure this saved agent before reuse.';
      card.append(
        element(
          'p',
          'ws-role-advice__note',
          COPY.staffingPreserved + (options.compact ? ' ' + readiness : '')
        )
      );
      if (!options.compact) card.append(element('p', 'ws-role-advice__note', readiness));
      var reasons = element('ul', 'ws-role-advice__reasons');
      var labels = {
        declared_purpose: 'Declared purpose',
        declared_role: 'Declared role',
        declared_capability: 'Declared capability',
        enabled_skill: 'Enabled skill (collection membership)',
        current_assignment: 'Current assignment'
      };
      (choice.reasons || []).slice(0, 3).forEach(function (reason) {
        if (labels[reason.kind])
          reasons.append(element('li', '', labels[reason.kind] + ': ' + text(reason.value)));
      });
      card.append(reasons);
      var assignments = element('ul', 'ws-role-advice__assignments');
      (Array.isArray(choice.assignments) ? choice.assignments : [])
        .slice(0, 8)
        .forEach(function (fact) {
          if (fact && fact.kind === 'current_assignment')
            assignments.append(element('li', '', 'Verified current role: ' + text(fact.value)));
        });
      if (assignments.children.length) card.append(assignments);
      var gaps = {
        configuration_unavailable: 'This saved agent needs configuration before reuse.',
        purpose_unknown: 'No declared purpose is available.',
        capability_metadata_partial: 'Capability details are incomplete.',
        skill_metadata_unknown: 'Required skill membership could not be fully verified.',
        assignment_metadata_partial: 'Only some assignments are shown.'
      };
      (choice.gaps || []).forEach(function (gap) {
        if (gaps[gap]) card.append(element('p', 'ws-role-advice__note', gaps[gap]));
      });
      var button = actionButton(
        index === 0 && advice.state === 'recommended' ? COPY.useRecommended : 'Use this agent',
        'Use ' + text(choice.name) + ' for ' + row.label,
        'btn btn-sm btn-primary'
      );
      button.disabled =
        !choice.configured ||
        !text(choice.handle) ||
        !['root', 'legacy'].includes(choice.source) ||
        typeof options.onRecommend !== 'function';
      button.addEventListener('click', function () {
        if (!button.disabled) options.onRecommend(row.roleId, choice.handle, row);
      });
      card.append(button);
      return card;
    }
    if (choices.length) panel.append(choiceCard(choices[0], 0));
    if (choices.length > 1) {
      var alternatives = element('details', 'ws-role-advice__alternatives');
      alternatives.append(
        element('summary', '', 'Other suggested agents (' + (choices.length - 1) + ')')
      );
      choices.slice(1).forEach(function (choice, index) {
        alternatives.append(choiceCard(choice, index + 1));
      });
      panel.append(alternatives);
    }
    return panel;
  }

  function renderRow(row, options) {
    var item = element('li', 'ws-role-row');
    item.dataset.roleId = row.roleId;
    item.dataset.state = row.state;
    if (row.quiet) item.classList.add('is-quiet');
    if (row.readOnly) item.classList.add('is-read-only');
    // Focus returns here after an action resolves (FR24/FR69), so the row has
    // to be able to take focus without becoming a tab stop of its own.
    item.tabIndex = -1;

    var head = element('div', 'ws-role-row__head');
    var identity = element('div', 'ws-role-row__identity');
    identity.append(element('span', 'ws-role-row__label', row.label));
    identity.append(element('span', 'ws-role-row__designation', row.designation));
    head.append(identity);

    var tag = element('span', 'ws-role-tag ws-role-tag--' + row.tag.key);
    if (row.state === STATE_FILLED) {
      var markup = avatarMarkup(row.agent);
      if (markup) {
        var avatar = element('span', 'ws-role-tag__avatar');
        avatar.innerHTML = markup;
        tag.append(avatar);
      }
      tag.append(element('span', 'ws-role-tag__name', row.tag.label));
      tag.append(element('span', 'ws-role-tag__source', row.sourceLabel));
      // A long name is cut with an ellipsis in the tag; the whole text stays
      // readable on hover.
      tag.title = [row.tag.label, row.sourceLabel].filter(Boolean).join(' · ');
    } else {
      tag.textContent = row.tag.label;
    }
    head.append(tag);
    item.append(head);

    // The ordinary assistant pane already names the workspace/blueprint and
    // needs room for the choice itself. Keep full target context in Team and
    // for Home/project-scoped roles, where it distinguishes the binding owner.
    if (!(options.compact && row.staffing?.scope === 'workspace')) {
      item.append(element('p', 'ws-role-row__meta', row.scopeLine));
      if (row.description) item.append(element('p', 'ws-role-row__description', row.description));
    }

    if (row.readOnly) {
      var readOnly = element('p', 'ws-role-row__read-only', row.readOnlyReason);
      if (options.groupWorkspaceHref) {
        var link = element('a', 'ws-role-row__link', 'Open the group workspace');
        link.href = options.groupWorkspaceHref;
        readOnly.append(document.createTextNode(' '), link);
      }
      item.append(readOnly);
      if (
        row.scope === SCOPE_HOME &&
        row.required &&
        row.state !== STATE_FILLED &&
        typeof options.onManageGroupRole === 'function'
      ) {
        var groupActions = element('div', 'ws-role-row__actions');
        var setupGroupRole = actionButton(
          'Set up ' + row.label,
          'Set up ' + row.label + ' in the group workspace',
          'btn btn-sm btn-primary'
        );
        setupGroupRole.addEventListener('click', function () {
          options.onManageGroupRole(row.roleId, row, setupGroupRole);
        });
        groupActions.append(setupGroupRole);
        item.append(groupActions);
      } else if (
        row.auto &&
        row.scope === SCOPE_HOME &&
        typeof options.onManageGroupRole === 'function'
      ) {
        // Ori fills this role by itself, so choosing someone else is an
        // option here, never a step the workspace waits on.
        var otherActions = element('div', 'ws-role-row__actions');
        var chooseOther = actionButton(
          COPY.chooseOther,
          COPY.chooseOther + ' for ' + row.label,
          'btn btn-sm btn-outline-secondary'
        );
        chooseOther.addEventListener('click', function () {
          options.onManageGroupRole(row.roleId, row, chooseOther);
        });
        otherActions.append(chooseOther);
        item.append(otherActions);
      }
      return item;
    }

    if (row.staffing && (row.state !== STATE_FILLED || row.auto)) {
      item.append(renderStaffingAdvice(row, options));
    }
    var actions = element('div', 'ws-role-row__actions');
    if (row.state === STATE_FILLED && !row.auto) {
      if (typeof options.agentHref === 'function') {
        var editor = element('a', 'ws-role-row__link btn btn-sm btn-link', COPY.openEditor);
        editor.href = options.agentHref(row.agent.name);
        // /agents is the editor of record; the roster links to it rather than
        // growing a second place to edit an agent (FR35).
        editor.setAttribute('aria-label', 'Open ' + row.agent.name + ' in Agents');
        actions.append(editor);
      }
      // A host that stages fills (nothing exists yet) can reopen a new agent's
      // Create form with the staged values. An assigned agent keeps its own
      // definition, so it has nothing here to edit.
      if (typeof options.onEdit === 'function' && row.source !== SOURCE_ASSIGNED) {
        var edit = actionButton(
          COPY.edit,
          'Edit ' + row.agent.name + ' for ' + row.label,
          'btn btn-sm btn-outline-secondary'
        );
        edit.addEventListener('click', function () {
          options.onEdit(row.roleId, row, edit);
        });
        actions.append(edit);
      }
      var clear = actionButton(
        COPY.clear,
        'Clear ' + row.label,
        'btn btn-sm btn-outline-secondary'
      );
      clear.addEventListener('click', function () {
        options.onClear(row.roleId, row);
      });
      actions.append(clear);
    } else if (row.needsClear) {
      var clearStale = actionButton(
        COPY.clear,
        'Clear stale assignment from ' + row.label,
        'btn btn-sm btn-outline-secondary'
      );
      clearStale.addEventListener('click', function () {
        options.onClear(row.roleId, row);
      });
      actions.append(clearStale);
    } else {
      // On a role Ori fills by itself these are a way to choose someone else,
      // so neither is the row's primary action.
      var assign = actionButton(
        row.staffing ? COPY.chooseAnother : COPY.assign,
        (row.staffing ? 'Assign an agent to ' : 'Use an agent you have for ') + row.label,
        'btn btn-sm btn-outline-secondary'
      );
      assign.addEventListener('click', function () {
        options.onAssign(row.roleId, row);
      });
      // The host already offers this role's hire beside the roster (the
      // empty team's one button), so the row does not offer it a second time.
      if (options.offeredRoleId && options.offeredRoleId === row.roleId) {
        actions.append(assign);
      } else {
        var create = actionButton(
          row.staffing ? COPY.createNew : COPY.create,
          'Create an agent for ' + row.label,
          row.auto || row.staffing ? 'btn btn-sm btn-outline-secondary' : 'btn btn-sm btn-primary'
        );
        create.addEventListener('click', function () {
          options.onRequestCreate(row.roleId, row);
        });
        actions.append(create, assign);
      }
    }
    item.append(actions);
    return item;
  }

  function requiredProgress(rows) {
    var required = (Array.isArray(rows) ? rows : []).filter(function (row) {
      return row.required;
    });
    var filled = required.filter(function (row) {
      return row.state === STATE_FILLED;
    }).length;
    if (!required.length) return 'Optional roles · none required';
    return (
      filled +
      ' of ' +
      required.length +
      ' required role' +
      (required.length === 1 ? '' : 's') +
      ' filled'
    );
  }

  function sectionsFrom(rows, options) {
    var list = Array.isArray(rows) ? rows : [];
    var home = list.filter(function (row) {
      return row.scope === SCOPE_HOME;
    });
    var project = list.filter(function (row) {
      return row.scope === SCOPE_PROJECT;
    });
    if (!home.length || !project.length) {
      return [{ scope: home.length ? SCOPE_HOME : SCOPE_PROJECT, title: '', rows: list }];
    }
    return [
      {
        scope: SCOPE_HOME,
        title: text(options && options.groupTitle) || 'Group coordination',
        rows: home
      },
      {
        scope: SCOPE_PROJECT,
        title: text(options && options.projectTitle) || 'Project team',
        rows: project
      }
    ];
  }

  function noop() {}

  function withDefaults(options) {
    var given = options || {};
    return {
      title: text(given.title) || 'Roles',
      groupTitle: text(given.groupTitle),
      projectTitle: text(given.projectTitle),
      groupWorkspaceHref: given.groupWorkspaceHref,
      agentHref: typeof given.agentHref === 'function' ? given.agentHref : null,
      // Create hands the role back; the host opens the canonical Create Agent
      // modal for it. This component never collects the values itself.
      onRequestCreate: given.onRequestCreate || noop,
      onAssign: given.onAssign || noop,
      // A role whose hire the host offers beside the roster: its row keeps
      // only "Use an agent you have…".
      offeredRoleId: text(given.offeredRoleId),
      onRecommend: typeof given.onRecommend === 'function' ? given.onRecommend : null,
      onClear: given.onClear || noop,
      // Optional: only a host that stages fills offers Edit on a filled row.
      onEdit: typeof given.onEdit === 'function' ? given.onEdit : null,
      // A project host may offer a separately confirmed Home-owned subflow for
      // a missing required group role. The role stays read-only to the project;
      // this callback changes authority and target before any mutation.
      onManageGroupRole:
        typeof given.onManageGroupRole === 'function' ? given.onManageGroupRole : null,
      // Optional: when absent, unbound agents are listed without an action,
      // which is the right answer for the wizard where none exist yet.
      onAssignExisting: given.onAssignExisting,
      showHeader: given.showHeader !== false,
      compact: given.compact === true
    };
  }

  // Agents attached to the workspace that hold no declared role. A workspace
  // created before this feature has all of its agents here, and so does one
  // where somebody was added outside the roster — listing them is what keeps
  // the roster an honest picture of who is in the workspace (FR63, FR38).
  //
  // Each can be given a role in place, so the answer to "why is this agent
  // here?" comes with the way to resolve it.
  function renderUnassigned(container, roster, options) {
    var agents = roster && Array.isArray(roster.unassigned) ? roster.unassigned : [];
    if (!agents.length) return;

    var section = element('section', 'ws-role-roster__also');
    section.append(element('h4', 'ws-role-roster__also-title', COPY.alsoHere));

    var list = element('ul', 'ws-role-roster__also-list');
    list.setAttribute('aria-label', COPY.alsoHere);
    agents.forEach(function (agent) {
      var item = element('li', 'ws-role-roster__also-row');
      var markup = avatarMarkup(agent);
      if (markup) {
        var avatar = element('span', 'ws-role-tag__avatar');
        avatar.innerHTML = markup;
        item.append(avatar);
      }
      item.append(element('span', 'ws-role-roster__also-name', agent.name));
      if (typeof options.onAssignExisting === 'function') {
        var assign = actionButton(
          COPY.giveRole,
          'Give ' + agent.name + ' a role',
          'btn btn-sm btn-outline-secondary'
        );
        assign.addEventListener('click', function () {
          options.onAssignExisting(agent);
        });
        item.append(assign);
      }
      list.append(item);
    });
    section.append(list);
    container.append(section);
  }

  // render replaces the container's contents with the roster. It returns the
  // rows it drew so a caller can move focus to one, which is how focus lands
  // back on the acted-on role after a fill or clear.
  function render(container, roster, options) {
    if (!container) return [];
    var opts = withDefaults(options);
    var rows = rowsFrom(roster);
    container.replaceChildren();

    var sections = sectionsFrom(rows, opts);
    if (opts.showHeader && sections.length === 1) {
      var header = element('p', 'ws-role-roster__count', headerCount(roster));
      container.append(header);
    }
    if (!rows.length) {
      container.append(element('p', 'ws-role-roster__empty', COPY.emptyRoster));
      return [];
    }
    sections.forEach(function (scopeSection) {
      var list = element('ul', 'ws-role-roster__list');
      list.setAttribute('aria-label', scopeSection.title || opts.title);
      scopeSection.rows.forEach(function (row) {
        list.append(renderRow(row, opts));
      });
      if (sections.length === 1) {
        container.append(list);
        return;
      }
      var section = element('section', 'ws-role-roster__scope');
      section.dataset.scope = scopeSection.scope;
      section.append(element('h4', 'ws-role-roster__scope-title', scopeSection.title));
      section.append(
        element('p', 'ws-role-roster__scope-progress', requiredProgress(scopeSection.rows))
      );
      section.append(list);
      container.append(section);
    });
    renderUnassigned(container, roster, opts);
    return rows;
  }

  // focusRole puts focus back on one role's row. Callers use it after an action
  // resolves so the user is returned to where they were working (FR24).
  function focusRole(container, roleId) {
    if (!container || !roleId) return false;
    var row = container.querySelector('[data-role-id="' + CSS.escape(String(roleId)) + '"]');
    if (!row) return false;
    row.focus();
    return true;
  }

  var api = {
    COPY: COPY,
    STATE_EMPTY: STATE_EMPTY,
    STATE_FILLED: STATE_FILLED,
    SOURCE_CREATED: SOURCE_CREATED,
    SOURCE_ASSIGNED: SOURCE_ASSIGNED,
    SCOPE_HOME: SCOPE_HOME,
    SCOPE_PROJECT: SCOPE_PROJECT,
    BUCKETS: {
      PRIMARY: BUCKET_PRIMARY,
      REQUIRED_EMPTY: BUCKET_REQUIRED_EMPTY,
      FILLED: BUCKET_FILLED,
      OPTIONAL_EMPTY: BUCKET_OPTIONAL_EMPTY
    },
    avatarMarkup: avatarMarkup,
    rowsFrom: rowsFrom,
    headerCount: headerCount,
    requiredProgress: requiredProgress,
    sectionsFrom: sectionsFrom,
    render: render,
    focusRole: focusRole
  };

  if (typeof window !== 'undefined') {
    window.WorkspaceRoleRoster = api;
  }
})();
