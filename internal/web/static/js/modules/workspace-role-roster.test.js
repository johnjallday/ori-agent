// Tests for workspace-role-roster.js — the shared roster component.
//
// The component is a classic deferred script, so it is evaluated in a node:vm
// sandbox with a minimal window, mirroring agent-avatar.test.js. These tests
// cover the pure projection → rows mapping: both empty states, the display
// order, and the copy the two surfaces share.
//   node --test internal/web/static/js/modules/workspace-role-roster.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('./workspace-role-roster.js', import.meta.url), 'utf8');

function load(document) {
  const sandbox = { window: {}, document, Object, Array, String, Number, Boolean, JSON };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return sandbox.window.WorkspaceRoleRoster;
}

const Roster = load();

function role(overrides = {}) {
  return {
    role_id: 'mix-engineer',
    label: 'Mix Engineer',
    description: 'You balance the mix.',
    scope: 'project',
    required: true,
    primary: false,
    state: 'empty',
    ...overrides
  };
}

function filled(overrides = {}) {
  return role({
    state: 'filled',
    source: 'created',
    agent: { name: 'Mix Engineer', role: 'specialist' },
    ...overrides
  });
}

class AdviceNode {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.listeners = {};
    this.attributes = {};
    this.classList = { add() {} };
  }
  set textContent(value) {
    this.text = String(value);
  }
  get textContent() {
    return (this.text || '') + this.children.map(child => child.textContent).join(' ');
  }
  set innerHTML(_value) {
    throw new Error('advice must never use HTML insertion');
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  setAttribute(key, value) {
    this.attributes[key] = value;
  }
  addEventListener(type, handler) {
    this.listeners[type] = handler;
  }
  click() {
    this.listeners.click?.({ target: this });
  }
}

function adviceDOM(state = 'recommended', configured = true, compact = false, scope = 'workspace') {
  const document = {
    createElement: tag => new AdviceNode(tag),
    createTextNode: text => {
      const node = new AdviceNode('text');
      node.textContent = text;
      return node;
    }
  };
  const api = load(document);
  const container = new AdviceNode('section');
  const calls = [];
  const candidate = {
    handle: 'c_scout',
    name: '<img src=x onerror=evil>',
    source: 'root',
    configured,
    reasons: [{ kind: 'declared_purpose', value: '<script>not executable</script>' }],
    assignments: [
      { kind: 'current_assignment', value: 'home-lead — <script>Reviewed collection</script>' }
    ],
    gaps: []
  };
  api.render(
    container,
    {
      roles: [
        role({
          staffing: {
            state,
            scope,
            complete: true,
            assignmentsComplete: false,
            choices: [candidate, { ...candidate, handle: 'c_other', name: 'Other' }]
          }
        })
      ]
    },
    {
      compact,
      onRecommend: (id, handle) => calls.push(['recommend', id, handle]),
      onAssign: id => calls.push(['assign', id]),
      onRequestCreate: id => calls.push(['create', id])
    }
  );
  const all = node => [node, ...node.children.flatMap(all)];
  const nodes = all(container);
  return { container, calls, nodes, buttons: nodes.filter(node => node.tag === 'button') };
}

test('saved advice uses text-only reasons and reports explicit recommended and alternative choices', () => {
  const { container, calls, nodes, buttons } = adviceDOM();
  assert.equal(calls.length, 0, 'render must not select or assign');
  assert.ok(container.textContent.includes('<script>not executable</script>'));
  assert.ok(container.textContent.includes('Current assignments could not be fully verified'));
  assert.ok(
    container.textContent.includes(
      'Verified current role: home-lead — <script>Reviewed collection</script>'
    )
  );
  assert.equal(
    nodes.some(node => node.tag === 'script' || node.tag === 'img'),
    false
  );
  buttons.find(button => button.textContent === 'Use recommended').click();
  buttons.find(button => button.textContent === 'Use this agent').click();
  assert.deepEqual(calls, [
    ['recommend', 'mix-engineer', 'c_scout'],
    ['recommend', 'mix-engineer', 'c_other']
  ]);
  assert.ok(buttons[0].attributes['aria-label'].includes('Mix Engineer'));
});

test('compact ordinary advice keeps evidence and limitations while Team and scoped roles retain target details', () => {
  const compact = adviceDOM('recommended', true, true);
  for (const copy of [
    'Current assignments could not be fully verified',
    'Model configured; not live-tested.',
    'Its settings stay as they are.'
  ]) {
    assert.ok(compact.container.textContent.includes(copy));
  }
  assert.equal(compact.container.textContent.includes('You balance the mix.'), false);
  assert.ok(adviceDOM().container.textContent.includes('You balance the mix.'));
  assert.ok(
    adviceDOM('recommended', true, true, 'project').container.textContent.includes(
      'You balance the mix.'
    )
  );
  assert.equal(compact.calls.length, 0);
});

test('unavailable, no-fit and stale advice keep manual Assign/Create actions', () => {
  for (const state of ['unavailable', 'no_suitable_match', 'stale']) {
    const { buttons, calls } = adviceDOM(state);
    assert.equal(
      buttons.some(button => button.textContent === 'Use recommended'),
      false
    );
    buttons.find(button => button.textContent === 'Choose another').click();
    buttons.find(button => button.textContent === 'Create new').click();
    assert.deepEqual(calls, [
      ['assign', 'mix-engineer'],
      ['create', 'mix-engineer']
    ]);
  }
});

// workspace-first-run-polish 1.0: the host's own hire button already offers
// one role's Create, so that row keeps only the quieter reuse; every other
// open row keeps both of its actions.
test('a role the host offers beside the roster keeps only "Use an agent you have…"', () => {
  const document = { createElement: tag => new AdviceNode(tag) };
  const api = load(document);
  const all = node => [node, ...node.children.flatMap(all)];
  const draw = offeredRoleId => {
    const container = new AdviceNode('section');
    const calls = [];
    api.render(
      container,
      {
        roles: [
          role({ role_id: 'manager', label: 'Manager', primary: true }),
          role({ role_id: 'mixer', label: 'Mixer', required: false })
        ]
      },
      {
        offeredRoleId,
        onAssign: id => calls.push(['assign', id]),
        onRequestCreate: id => calls.push(['create', id])
      }
    );
    const rows = all(container).filter(node => node.tag === 'li');
    const buttons = row =>
      all(row)
        .filter(node => node.tag === 'button')
        .map(button => [button.textContent, button.attributes['aria-label']]);
    return { rows, buttons, calls };
  };

  const offered = draw('manager');
  assert.deepEqual(offered.buttons(offered.rows[0]), [
    ['Use an agent you have…', 'Use an agent you have for Manager']
  ]);
  assert.deepEqual(offered.buttons(offered.rows[1]), [
    ['Create', 'Create an agent for Mixer'],
    ['Use an agent you have…', 'Use an agent you have for Mixer']
  ]);
  all(offered.rows[0])
    .find(node => node.tag === 'button')
    .click();
  assert.deepEqual(offered.calls, [['assign', 'manager']]);

  // Without an offer beside it (the Create Workspace Team step, a team with
  // agents) every open row keeps both actions, worded the same.
  const plain = draw('');
  assert.deepEqual(plain.buttons(plain.rows[0]), [
    ['Create', 'Create an agent for Manager'],
    ['Use an agent you have…', 'Use an agent you have for Manager']
  ]);
});

test('unconfigured choices are disabled without claiming the role is filled', () => {
  const { buttons, calls, container } = adviceDOM('recommended', false);
  const button = buttons.find(item => item.textContent === 'Use recommended');
  assert.equal(button.disabled, true);
  button.click();
  assert.equal(calls.length, 0);
  assert.ok(container.textContent.includes('0 of 1 role filled'));
  assert.ok(container.textContent.includes('Configure this saved agent before reuse.'));
});

test('an empty required role reads Missing, and an empty optional role reads Optional', () => {
  const rows = Roster.rowsFrom({
    roles: [role(), role({ role_id: 'songwriter', label: 'Songwriter', required: false })]
  });
  assert.equal(rows[0].tag.label, 'Missing');
  assert.equal(rows[0].tag.key, 'missing');
  assert.equal(rows[1].tag.label, 'Optional');
  assert.equal(rows[1].tag.key, 'optional');
});

// FR6: Missing is an invitation, not an error. Nothing in the row model may
// classify it as one, or the styling and the announcement follow.
test('neither empty state is modelled as an error', () => {
  const rows = Roster.rowsFrom({ roles: [role(), role({ role_id: 'x', required: false })] });
  for (const row of rows) {
    assert.equal(row.tag.key === 'danger' || row.tag.key === 'error', false);
    assert.equal('alert' in row, false);
  }
  assert.equal(Roster.COPY.missing, 'Missing');
  assert.equal(Roster.COPY.optional, 'Optional');
});

test('a filled role names its agent and how it was filled', () => {
  const rows = Roster.rowsFrom({
    roles: [
      filled(),
      filled({
        role_id: 'producer',
        label: 'Producer',
        source: 'assigned',
        agent: { name: 'My Producer' }
      })
    ]
  });
  assert.equal(rows[0].state, 'filled');
  assert.equal(rows[0].tag.label, 'Mix Engineer');
  assert.equal(rows[0].sourceLabel, 'New agent');
  assert.equal(rows[1].sourceLabel, 'Your saved agent');
  const groupHolder = Roster.rowsFrom({
    roles: [filled({ scope: 'home', source: 'group', agent: { name: 'Shared Coordinator' } })]
  })[0];
  assert.equal(groupHolder.sourceLabel, 'Existing group holder');
});

// base-lead-is-your-manager: the Base's own manager holds its lead on top of
// its own instructions. The row names it as the manager, never a new agent,
// and still offers Clear (which keeps it on the team).
test('a lead the workspace’s manager took reads as your manager', () => {
  const rows = Roster.rowsFrom({
    roles: [
      filled({
        role_id: 'portfolio_manager',
        label: 'Music Portfolio Manager',
        primary: true,
        scope: 'home',
        source: 'equipped',
        agent: { name: 'Music Production Manager' }
      })
    ]
  });
  assert.equal(rows[0].state, 'filled');
  assert.equal(rows[0].tag.label, 'Music Production Manager');
  assert.equal(rows[0].sourceLabel, 'Your manager');
  assert.equal(rows[0].label, 'Music Portfolio Manager');
});

test('a role Ori fills on create says so in the user’s words and stays theirs to change', () => {
  const rows = Roster.rowsFrom({
    roles: [
      filled({ source: 'auto', auto: true, agent: { name: 'Song Assistant' } }),
      filled({
        role_id: 'producer',
        label: 'Producer',
        source: 'shared',
        auto: true,
        agent: { name: 'Base Producer' }
      }),
      // An auto mark without an agent is an empty role, not a promise.
      role({ role_id: 'nobody', auto: true })
    ]
  });
  assert.deepEqual(
    rows.map(row => [row.roleId, row.state, row.auto, row.sourceLabel]),
    [
      ['nobody', 'empty', false, ''],
      ['mix-engineer', 'filled', true, 'Created for you'],
      ['producer', 'filled', true, 'Already on this Base']
    ]
  );
  assert.equal(rows[1].tag.label, 'Song Assistant');
  assert.equal(Roster.COPY.chooseOther, 'Choose a different agent');
  // Counted as filled everywhere a count is shown.
  assert.equal(Roster.requiredProgress(rows), '2 of 3 required roles filled');
});

// A projection claiming "filled" with nobody in it would draw a row with an
// action set the user cannot act on. Treat it as empty instead.
test('a filled role with no agent falls back to empty', () => {
  const rows = Roster.rowsFrom({ roles: [role({ state: 'filled' })] });
  assert.equal(rows[0].state, 'empty');
  assert.equal(rows[0].tag.label, 'Missing');
});

test('rows carry designation and scope in words', () => {
  const rows = Roster.rowsFrom({
    roles: [
      role({ role_id: 'lead', primary: true }),
      role({ role_id: 'coordinator', scope: 'home', primary: false })
    ]
  });
  assert.equal(rows[0].designation, 'PROJECT LEAD');
  assert.equal(rows[0].scopeLine, 'this workspace only');
  assert.equal(rows[1].designation, 'SPECIALIST');
  assert.equal(rows[1].scopeLine, 'group scope only');

  const coordinator = Roster.rowsFrom({
    roles: [role({ role_id: 'home-lead', scope: 'home', primary: true })]
  })[0];
  assert.equal(coordinator.designation, 'GROUP COORDINATOR');
});

test('mixed scopes become separately named sections with required-only progress', () => {
  const rows = Roster.rowsFrom({
    roles: [
      filled({ role_id: 'home-lead', scope: 'home', primary: true }),
      role({ role_id: 'home-extra', scope: 'home', required: false }),
      role({ role_id: 'project-lead', primary: true }),
      role({ role_id: 'project-extra', required: false })
    ]
  });
  const sections = Roster.sectionsFrom(rows, {
    groupTitle: 'Group coordination — Research Home',
    projectTitle: 'Team for Field Notes'
  });
  assert.equal(sections.length, 2);
  assert.equal(sections[0].title, 'Group coordination — Research Home');
  assert.equal(sections[1].title, 'Team for Field Notes');
  assert.equal(Roster.requiredProgress(sections[0].rows), '1 of 1 required role filled');
  assert.equal(Roster.requiredProgress(sections[1].rows), '0 of 1 required role filled');
});

test('a project-only roster keeps one unlabelled section', () => {
  const rows = Roster.rowsFrom({ roles: [role({ primary: true }), role()] });
  const sections = Roster.sectionsFrom(rows, {});
  assert.equal(sections.length, 1);
  assert.equal(sections[0].scope, 'project');
  assert.equal(sections[0].title, '');
});

// FR40: primary first, then the required roles still waiting, then the settled
// ones, and last the optional roles nobody has to fill.
test('rows sort primary, then required-empty, then filled, then optional-empty', () => {
  const rows = Roster.rowsFrom({
    roles: [
      role({ role_id: 'optional-empty', required: false }),
      filled({ role_id: 'filled-required' }),
      role({ role_id: 'required-empty' }),
      role({ role_id: 'primary-empty', primary: true }),
      filled({ role_id: 'filled-optional', required: false })
    ]
  });
  assert.deepEqual(
    rows.map(row => row.roleId),
    ['primary-empty', 'required-empty', 'filled-required', 'filled-optional', 'optional-empty']
  );
});

test('declaration order breaks ties inside a bucket', () => {
  const rows = Roster.rowsFrom({
    roles: [
      role({ role_id: 'second' }),
      role({ role_id: 'third' }),
      role({ role_id: 'first', primary: true })
    ]
  });
  assert.deepEqual(
    rows.map(row => row.roleId),
    ['first', 'second', 'third']
  );
});

test('an empty optional role is marked quiet and a Missing one is not', () => {
  const rows = Roster.rowsFrom({
    roles: [
      role(),
      role({ role_id: 'songwriter', required: false }),
      filled({ role_id: 'p', required: false })
    ]
  });
  assert.equal(rows[0].quiet, false);
  assert.equal(rows[2].quiet, true, 'an empty optional role is quiet');
  assert.equal(rows[1].quiet, false, 'a filled optional role is not quiet');
});

test('a stale holder is explicit and must be cleared before another fill', () => {
  const row = Roster.rowsFrom({ roles: [role({ needs_clear: true })] })[0];
  assert.equal(row.state, 'empty');
  assert.equal(row.needsClear, true);
  assert.equal(row.tag.key, 'stale');
  assert.equal(row.tag.label, 'Needs clear');
});

test('an out-of-scope role is projected read-only with its reason', () => {
  const rows = Roster.rowsFrom({
    roles: [
      role({
        role_id: 'coordinator',
        scope: 'home',
        read_only: true,
        read_only_reason: 'Belongs to the group.'
      })
    ]
  });
  assert.equal(rows[0].readOnly, true);
  assert.equal(rows[0].readOnlyReason, 'Belongs to the group.');
});

test('the header count reports the projection, pluralized', () => {
  assert.equal(
    Roster.headerCount({
      roles: [filled(), role(), role({ role_id: 'a' }), role({ role_id: 'b' })]
    }),
    '1 of 4 roles filled'
  );
  assert.equal(Roster.headerCount({ roles: [role()] }), '0 of 1 role filled');
  assert.equal(Roster.headerCount({ roles: [] }), '0 of 0 roles filled');
});

// FR63: an agent in the workspace holding no declared role is listed, not
// dropped. A workspace created before this feature has all of its agents here.
test('the copy for unbound agents is shared, not invented per surface', () => {
  assert.equal(Roster.COPY.alsoHere, 'Also in this workspace');
  assert.equal(Roster.COPY.giveRole, 'Give a role…');
});

test('a missing or malformed projection renders no rows rather than throwing', () => {
  // Arrays built inside the vm sandbox belong to another realm, so length is
  // the assertion here rather than deep equality against a host [].
  assert.equal(Roster.rowsFrom(null).length, 0);
  assert.equal(Roster.rowsFrom({}).length, 0);
  assert.equal(Roster.rowsFrom({ roles: 'nope' }).length, 0);
});
