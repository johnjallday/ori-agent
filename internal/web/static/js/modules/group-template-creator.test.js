import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const asData = value => JSON.parse(JSON.stringify(value));

function environment({ fetch } = {}) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        value: '',
        hidden: false,
        readOnly: false,
        disabled: false,
        textContent: '',
        attributes: {},
        children: [],
        setAttribute(name, value) {
          this.attributes[name] = value;
        },
        replaceChildren(...children) {
          this.children = children;
        },
        append(...children) {
          this.children.push(...children);
        }
      });
    }
    return elements.get(id);
  };
  const document = {
    getElementById: id => element(id),
    createElement: tag => ({
      tag,
      dataset: {},
      children: [],
      className: '',
      textContent: '',
      classList: { toggle() {} },
      listeners: {},
      addEventListener(name, callback) {
        this.listeners[name] = callback;
      },
      append(...children) {
        this.children.push(...children);
      }
    })
  };
  const stored = new Map();
  const window = {
    location: { href: '' },
    sessionStorage: {
      stored,
      getItem: key => (stored.has(key) ? stored.get(key) : null),
      setItem: (key, value) => stored.set(key, String(value)),
      removeItem: key => stored.delete(key)
    }
  };
  const calls = [];
  const context = {
    window,
    document,
    TextEncoder,
    URL,
    crypto: {
      randomUUID: (() => {
        let n = 0;
        return () => `key-${++n}`;
      })()
    },
    bootstrap: { Modal: { getInstance: () => ({ hide() {} }) } },
    fetch: async (url, options = {}) => {
      calls.push({ url, options: asData(options) });
      return fetch
        ? fetch(url, options, calls.length)
        : { ok: true, status: 200, json: async () => ({}) };
    },
    console
  };
  vm.runInNewContext(
    readFileSync(new URL('./create-workspace-team-draft.js', import.meta.url), 'utf8'),
    context
  );
  const source = readFileSync(new URL('./group-template-creator.js', import.meta.url), 'utf8');
  vm.runInNewContext(source, context, { filename: 'group-template-creator.js' });
  return { api: window.GroupTemplateCreator, element, calls, window };
}

const managed = (overrides = {}) => ({
  id: 'group-template:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  kind: 'managed_home',
  revision: 'r1',
  name: 'Research Program Home',
  proposed_group_name: 'Research Program Home',
  provider: { kind: 'plugin', plugin_id: 'fixture', plugin_version: '1.0.0' },
  home_roles: [
    { role_id: 'coordinator', label: 'Portfolio Coordinator', required: true },
    { role_id: 'curator', label: 'Archive Curator', required: false }
  ],
  project_roles_note: ['Research Lead'],
  availability: { state: 'creatable', actions: ['review_create_group'] },
  home: { state: 'absent' },
  ...overrides
});

function manager(api, mode = 'ordinary') {
  const context = { kind: 'group', mode, generation: 1 };
  const state = api.stateFor(context);
  state.status = 'ready';
  state.items = [
    { id: 'general', kind: 'ordinary_group', name: 'General' },
    managed(),
    managed({
      id: 'group-template:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      name: 'Studio Home',
      availability: { state: 'reusable', actions: ['open_group'] },
      home: { state: 'exists', workspace_id: 'home-1', name: 'My Studio' }
    }),
    managed({
      id: 'group-template:cccccccccccccccccccccccccccccccc',
      name: 'Disabled Home',
      availability: { state: 'unavailable', reason: 'plugin_enable_required' }
    })
  ];
  return {
    workspaceCreatorContext: context,
    importModeEnabled: false,
    wizardStep: 2,
    refreshed: 0,
    refreshWizardChrome() {
      this.refreshed += 1;
    },
    refreshWorkspaceReview() {},
    clearWorkspaceNameError() {},
    resetTemplateAgentReview() {},
    refreshWorkspaceSurfacesAfterOrdinaryGroupCreate: async () => {},
    resetAddWorkspaceModalForm() {},
    showWorkspaceCreateError(message) {
      this.createError = message;
    },
    folders: []
  };
}

test('managed Team exposes recommendation controls after ordinary mode hid batch actions', () => {
  const { api, element } = environment();
  const subject = manager(api);
  api.select(subject, managed().id);
  subject.wizardStep = 3;
  const actions = element('workspaceTeamBatchActions');
  actions.hidden = true;
  api.renderTeam(subject);
  assert.equal(actions.hidden, false);
  assert.equal(actions.children[0].textContent, 'Recommend saved agents');
  assert.equal(actions.children[0].disabled, false);
});

function homeAdviceResponse() {
  return {
    group_template_review: {
      review_token: 'advice-token',
      staffing_advice: {
        version: 2,
        template_id: managed().id,
        template_revision: 'r1',
        state: 'recommended',
        coverage: { complete: true, assignments_complete: false },
        roles: [
          {
            role_id: 'coordinator',
            scope: 'home',
            state: 'recommended',
            choices: [
              {
                handle: 'candidate-a',
                name: 'Aster',
                source: 'root',
                configured: true,
                reasons: [{ kind: 'declared_purpose', value: 'Coordinates music projects.' }],
                source_witness: 'PRIVATE_SOURCE_CANARY',
                capability_witness: 'PRIVATE_CAPABILITY_CANARY'
              }
            ]
          }
        ]
      }
    }
  };
}

// These are presentation/controller fixtures, not evidence of backend ranking.
test('Home advice is explicit, bounded presentation and becomes only an exact reviewed choice', async () => {
  const normal = staffingFetch();
  const env = environment({
    fetch: async (url, options) =>
      JSON.parse(options.body || '{}').recommend_staffing
        ? { ok: true, status: 200, json: async () => homeAdviceResponse() }
        : normal(url, options)
  });
  const creator = staffingCreator(env.api, staffedTemplate(), { chooseRequired: false });
  env.element('folderNameInput').value = 'Lab';
  env.api.seedFills(creator);
  env.api.teamRoster(creator);
  assert.equal(env.calls.length, 0);
  assert.equal(await env.api.recommend(creator), true);
  assert.equal(env.calls.length, 1);
  assert.equal(env.api.staffingPlan(creator).length, 0, 'advice never fills a role');
  assert.doesNotMatch(
    JSON.stringify(creator.workspaceCreatorContext.groupTemplates.advice),
    /PRIVATE_.*CANARY/
  );
  assert.equal(env.api.teamRoster(creator).roles[0].staffing.choices[0].name, 'Aster');
  assert.equal(env.api.useRecommendation(creator, 'coordinator', 'candidate-a'), true);
  assert.equal(env.calls.length, 1, 'selection remains local intent');
  const request = env.api.currentReviewRequest(creator);
  assert.deepEqual(asData(request.role_staffing), [
    { role_id: 'coordinator', mode: 'assign', name: 'Aster', recommendation: 'candidate-a' }
  ]);
  assert.equal(request.staffing_advice_token, 'advice-token');
  await env.api.ensureReview(creator);
  assert.equal(env.api.canSubmit(creator), true);
  assert.deepEqual(JSON.parse(env.calls[1].options.body), asData(request));
  assert.equal(
    env.api.useRecommendation(creator, 'coordinator', 'candidate-a'),
    false,
    'a late click cannot overwrite an explicit fill'
  );
  env.api.setFill(creator, 'coordinator', { mode: 'assign', name: 'Manual choice' });
  assert.equal(env.api.canSubmit(creator), false, 'editing the team invalidates its receipt');
  assert.equal(env.api.currentReviewRequest(creator).staffing_advice_token, undefined);
  assert.equal(
    env.calls.some(call => call.options.method === 'PUT' || call.url.endsWith('/commit')),
    false
  );
});

test('a late Home recommendation never overwrites an edit, clear, name change or creator generation', async () => {
  for (const change of ['edit', 'clear', 'name', 'generation']) {
    let resolve;
    const env = environment({
      fetch: () =>
        new Promise(done => {
          resolve = done;
        })
    });
    const creator = staffingCreator(env.api);
    env.element('folderNameInput').value = 'Lab';
    const pending = env.api.recommend(creator);
    if (change === 'edit')
      env.api.setFill(creator, 'coordinator', { mode: 'assign', name: 'Explicit' });
    if (change === 'clear') env.api.clearFill(creator, 'coordinator');
    if (change === 'name') env.element('folderNameInput').value = 'Changed';
    if (change === 'generation')
      creator.workspaceCreatorContext = manager(env.api).workspaceCreatorContext;
    resolve({ ok: true, status: 200, json: async () => homeAdviceResponse() });
    assert.equal(await pending, false, change);
    assert.equal(creator.workspaceCreatorContext.groupTemplates.advice, null, change);
    assert.equal(env.calls.length, 1);
    if (change === 'edit')
      assert.equal(env.api.stagedFill(creator, 'coordinator').name, 'Explicit');
    if (change === 'clear') assert.equal(env.api.stagedFill(creator, 'coordinator'), null);
  }
});

test('unavailable Home advice leaves manual assignment and creation available without seeding', async () => {
  const env = environment({
    fetch: async () => {
      throw new Error('offline');
    }
  });
  const creator = staffingCreator(env.api, staffedTemplate(), { chooseRequired: false });
  assert.equal(await env.api.recommend(creator), false);
  assert.equal(env.api.roleAdvice(creator, 'coordinator').state, 'unavailable');
  assert.equal(env.api.staffingPlan(creator).length, 0);
  assert.equal(env.api.setFill(creator, 'coordinator', { mode: 'assign', name: 'Manual' }), true);
  assert.equal(env.api.setFill(creator, 'curator', { mode: 'create', name: 'Deliberate' }), true);
});

test('missing or substituted canonical outcomes never authorize a client role write', async () => {
  const env = environment();
  const creator = staffingCreator(env.api);
  const plan = env.api.staffingPlan(creator);
  for (const result of [
    {},
    {
      home_staffing: {
        roles: [{ role_id: 'coordinator', name: 'Another', action: 'create', outcome: 'created' }]
      }
    }
  ]) {
    assert.equal(env.api.reviewedOutcomes(result, plan)[0].ok, false);
  }
  assert.equal(env.calls.length, 0);
});

test('managed role summary discloses packaged skill source and separate enablement', () => {
  const { api } = environment();
  const entry = managed({
    home_roles: [
      {
        role_id: 'coordinator',
        label: 'Portfolio Coordinator',
        required: true,
        skills: ['music-project-management']
      }
    ]
  });
  const summary = asData(api.roleSummary(entry));
  assert.ok(
    summary.some(
      line =>
        line.includes('music-project-management') &&
        line.includes('source Plugin: fixture 1.0.0') &&
        line.includes('enabled on a new agent only')
    )
  );
});

test('review and commit requests carry only the server-accepted selection fields', () => {
  const { api } = environment();
  const entry = managed();
  assert.deepEqual(asData(api.reviewRequest(entry, '  Lab  ')), {
    group_template_id: entry.id,
    revision: 'r1',
    name: 'Lab'
  });
  assert.deepEqual(Object.keys(api.commitRequest(entry, 'Lab', 'token', 'idem')).sort(), [
    'group_review_token',
    'group_template_id',
    'idempotency_key',
    'name',
    'revision'
  ]);
});

test('group names follow the declaration display-name rule', () => {
  const { api } = environment();
  assert.equal(api.nameProblem('Lab Portfolio'), '');
  assert.match(api.nameProblem(' '), /required/);
  assert.match(api.nameProblem('lab/portfolio'), /path/);
  assert.match(api.nameProblem('see https://x'), /protocol/);
  assert.match(api.nameProblem('line\nbreak'), /control/);
  assert.match(api.nameProblem('é'.repeat(61)), /120 bytes/);
});

test('templates are offered only to ordinary Group creators; bulk grouping is General-only', () => {
  const { api } = environment();
  const ordinary = manager(api);
  assert.equal(api.chooserMode(ordinary), 'full');
  assert.equal(api.chooserMode({ ...ordinary, importModeEnabled: true }), 'hidden');
  assert.equal(api.chooserMode(manager(api, 'guided')), 'hidden');
  const guided = manager(api, 'guided');
  guided.workspaceCreatorContext.guided = { groupTemplateId: managed().id };
  assert.equal(api.chooserMode(guided), 'fixed');
  assert.equal(api.managedActive(guided), false, 'guided setup keeps its own review owner');
  assert.equal(api.hasBlueprintStep(ordinary), true);
  const bulk = manager(api, 'selected-members');
  assert.equal(api.chooserMode(bulk), 'general-only');
  assert.equal(api.hasBlueprintStep(bulk), false);
  assert.equal(api.select(bulk, managed().id), false);
  assert.equal(api.managedActive(bulk), false);
  assert.equal(
    api.chooserMode({
      ...ordinary,
      workspaceCreatorContext: { ...ordinary.workspaceCreatorContext, kind: 'workspace' }
    }),
    'hidden'
  );
});

const textOf = node =>
  [node.textContent, ...(node.children || []).map(textOf)].filter(Boolean).join(' | ');
const tagsOf = node => [node.tag, ...(node.children || []).flatMap(tagsOf)].filter(Boolean);

test('guided setup describes its one template read-only with the chooser wording', () => {
  const { api, element } = environment();
  const guided = manager(api, 'guided');
  const context = guided.workspaceCreatorContext;
  context.guided = { groupTemplateId: managed().id, state: { review: null } };

  api.render(guided);
  // Guided setup describes its blueprint on Details; the Blueprint-step chooser
  // stays hidden.
  const container = element('workspaceGroupTemplateFixed');
  const list = element('workspaceGroupTemplateFixedOptions');
  assert.equal(container.hidden, false);
  assert.equal(element('workspaceGroupBlueprintStep').hidden, true);
  assert.equal(api.hasBlueprintStep(guided), false);
  assert.equal(list.children.length, 1);
  assert.equal(tagsOf(list.children[0]).includes('input'), false, 'no selectable control');
  const text = textOf(list.children[0]);
  assert.match(text, /Research Program Home/);
  assert.match(text, /Plugin: fixture 1\.0\.0/);
  assert.match(text, /Creates one group only/);
  assert.match(text, /Set up after: Portfolio Coordinator \(required\)/);
  assert.match(text, /Optional: Archive Curator/);
  assert.match(text, /Stays project-local: Research Lead/);
  assert.equal(api.fixedEntry(guided).id, managed().id);
  assert.equal(
    api.templateMeta(api.fixedEntry(guided)),
    'Template: Research Program Home · Plugin: fixture 1.0.0'
  );

  // After setup reports the group exists, the same card says it is reused.
  context.guided.state.review = { existing: true, input: { name: 'My Lab' } };
  api.render(guided);
  assert.match(textOf(list.children[0]), /Reuses the existing group “My Lab” unchanged/);

  // A source the catalog does not list is not described or guessed.
  context.guided.groupTemplateId = 'group-template:dddddddddddddddddddddddddddddddd';
  api.render(guided);
  assert.equal(list.children.length, 0);
  assert.equal(container.hidden, true);
  assert.equal(api.fixedEntry(guided), null);
  assert.equal(api.rolesCardHTML(guided, null), '');
});

test('role receipts escape source text even without a caller escaper', () => {
  const { api } = environment();
  const html = api.rolesCardHTML(
    {},
    managed({
      home_roles: [{ role_id: 'x', label: '<img src=x onerror="alert(1)">', required: true }],
      project_roles_note: ["Lead's <b>"]
    })
  );
  assert.doesNotMatch(html, /<img|<b>/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /Lead&#39;s &lt;b&gt;/);
});

test('catalog lookups for other surfaces resolve only managed entries by exact ID', async () => {
  const { api } = environment({
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        group_templates: [{ id: 'general', kind: 'ordinary_group', name: 'General' }, managed()]
      })
    })
  });
  assert.equal((await api.catalogEntry(managed().id)).name, 'Research Program Home');
  assert.equal(await api.catalogEntry('general'), null);
  assert.equal(await api.catalogEntry(''), null);
  assert.deepEqual(asData(api.roleSummary(managed())), [
    'Set up after: Portfolio Coordinator (required)',
    'Optional: Archive Curator',
    'Stays project-local: Research Lead'
  ]);
});

test('choosing a blueprint stays on the Blueprint step and renders the step-1 chooser', () => {
  const { api, element } = environment();
  const creator = manager(api);
  creator.wizardStep = 1;
  creator.creatorWizardSteps = () => (api.managedActive(creator) ? [1, 2, 4] : [1, 2, 3, 4]);
  api.render(creator);
  assert.equal(element('workspaceGroupBlueprintStep').hidden, false);
  assert.equal(element('workspaceGroupTemplateChoice').hidden, false);
  assert.equal(element('workspaceGroupTemplateOptions').children.length, 4);
  assert.equal(api.select(creator, managed().id), true);
  assert.equal(creator.wizardStep, 1, 'arrow-key browsing never jumps to Details');

  // A choice made from a step the new blueprint no longer has lands on a valid one.
  creator.wizardStep = 3;
  assert.equal(api.select(creator, 'group-template:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'), true);
  assert.equal(creator.wizardStep, 1);
});

test('selection keeps per-template names, fixes a reused name, and refuses unusable templates', () => {
  const { api, element } = environment();
  const creator = manager(api);
  const input = element('folderNameInput');
  input.value = 'My general group';

  assert.equal(api.select(creator, managed().id), true);
  assert.equal(api.managedActive(creator), true);
  assert.equal(input.value, 'Research Program Home');
  input.value = 'Lab Portfolio';

  assert.equal(api.select(creator, 'group-template:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'), true);
  assert.equal(input.value, 'My Studio');

  assert.equal(api.select(creator, 'general'), true);
  assert.equal(input.value, 'My general group');
  assert.equal(api.managedActive(creator), false);

  assert.equal(api.select(creator, managed().id), true);
  assert.equal(input.value, 'Lab Portfolio');

  assert.equal(api.select(creator, 'group-template:cccccccccccccccccccccccccccccccc'), false);
  assert.equal(api.selectedManaged(creator.workspaceCreatorContext).id, managed().id);
});

test('a stale catalog response cannot overwrite a newer creator generation', async () => {
  let release;
  const { api } = environment({
    fetch: () =>
      new Promise(resolve => {
        release = () =>
          resolve({ ok: true, status: 200, json: async () => ({ group_templates: [managed()] }) });
      })
  });
  const creator = manager(api);
  const older = creator.workspaceCreatorContext;
  older.groupTemplates = undefined;
  const loading = api.load(creator);
  creator.workspaceCreatorContext = { kind: 'group', mode: 'ordinary', generation: 2 };
  release();
  await loading;
  assert.equal(older.groupTemplates.status, 'loading');
  assert.equal(creator.workspaceCreatorContext.groupTemplates, undefined);
});

test('submit is enabled only for a ready review of the current name', async () => {
  const { api, element } = environment({
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        group_template_review: {
          review_token: 'tok',
          reuse: false,
          home_name: 'Lab',
          summary: 'Only this group.'
        }
      })
    })
  });
  const creator = manager(api);
  api.select(creator, managed().id);
  const input = element('folderNameInput');
  input.value = 'Lab';
  assert.equal(api.canSubmit(creator), false);
  await api.ensureReview(creator);
  assert.equal(api.canSubmit(creator), true);
  assert.equal(api.ctaLabel(creator), 'Create group “Lab” only');
  input.value = 'Renamed after review';
  assert.equal(api.canSubmit(creator), false);
});

test('a lost commit response retries the identical confirmed request; a refusal requires a fresh review', async () => {
  let mode = 'review';
  const { api, element, calls } = environment({
    fetch: async (url, options, count) => {
      if (url.endsWith('/review')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            group_template_review: { review_token: `tok-${count}`, reuse: false, home_name: 'Lab' }
          })
        };
      }
      if (mode === 'network') throw new Error('offline');
      if (mode === 'refused') {
        return {
          ok: false,
          status: 409,
          json: async () => ({ group_template: { summary: 'This group template changed.' } })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          group_template: {
            home_workspace_id: 'home-9',
            home_name: 'Lab',
            created_by_this_operation: true
          }
        })
      };
    }
  });
  const creator = manager(api);
  api.select(creator, managed().id);
  element('folderNameInput').value = 'Lab';
  await api.ensureReview(creator);

  mode = 'network';
  assert.equal(await api.submit(creator), false);
  const state = creator.workspaceCreatorContext.groupTemplates;
  assert.equal(state.pending.uncertain, true);
  assert.equal(api.ctaLabel(creator), 'Retry confirmed change');
  assert.equal(
    api.select(creator, 'general'),
    false,
    'a pending confirmed change fixes the selection'
  );

  mode = 'ok';
  assert.equal(await api.submit(creator), true);
  const commits = calls.filter(call => call.url.endsWith('/commit'));
  assert.equal(commits.length, 2);
  assert.equal(commits[0].options.body, commits[1].options.body);
  assert.equal(state.pending, null);

  const refusedCreator = manager(api);
  api.select(refusedCreator, managed().id);
  element('folderNameInput').value = 'Lab';
  mode = 'review';
  await api.ensureReview(refusedCreator);
  mode = 'refused';
  assert.equal(await api.submit(refusedCreator), false);
  const refused = refusedCreator.workspaceCreatorContext.groupTemplates;
  assert.equal(refused.pending, null);
  assert.equal(refused.review.status, 'error');
  assert.match(refused.review.error, /Review it again/);
});

test('launcher adoption runs only for a Home this operation created, never on reuse', async () => {
  let created = true;
  const { api, element } = environment({
    fetch: async url =>
      url.endsWith('/review')
        ? {
            ok: true,
            status: 200,
            json: async () => ({
              group_template_review: { review_token: 'tok', reuse: !created, home_name: 'Lab' }
            })
          }
        : {
            ok: true,
            status: 200,
            json: async () => ({
              group_template: {
                home_workspace_id: 'home-1',
                home_name: 'Lab',
                created_by_this_operation: created
              }
            })
          }
  });
  for (const expectCall of [true, false]) {
    created = expectCall;
    const creator = manager(api);
    const adopted = [];
    creator.workspaceCreatorContext.onCreated = async outcome => adopted.push(outcome.groupId);
    api.select(creator, managed().id);
    element('folderNameInput').value = 'Lab';
    await api.ensureReview(creator);
    assert.equal(await api.submit(creator), true);
    assert.deepEqual(adopted, expectCall ? ['home-1'] : []);
  }
});

// ---- Home role staffing ------------------------------------------------------

const staffedTemplate = (overrides = {}) =>
  managed({
    home_roles: [
      {
        role_id: 'coordinator',
        label: 'Portfolio Coordinator',
        required: true,
        primary: true,
        default_name: 'Portfolio Manager'
      },
      {
        role_id: 'curator',
        label: 'Archive Curator',
        required: false,
        default_name: 'Archive Curator'
      }
    ],
    ...overrides
  });

function staffingCreator(api, entry = staffedTemplate(), { chooseRequired = true } = {}) {
  const creator = manager(api);
  const state = creator.workspaceCreatorContext.groupTemplates;
  state.items = state.items.map(item => (item.id === entry.id ? entry : item));
  if (!state.items.some(item => item.id === entry.id)) state.items.push(entry);
  api.select(creator, entry.id);
  creator.wizardStep = 3;
  // Presentation fixtures deliberately choose creation; the product no longer
  // seeds it from required roles or matching names.
  if (chooseRequired)
    for (const role of entry.home_roles.filter(role => role.required)) {
      api.setFill(creator, role.role_id, { mode: 'create', name: role.default_name || role.label });
    }
  return creator;
}

test('a managed template adds a Team step; every other group creator keeps its own steps', () => {
  const { api } = environment();
  const creator = manager(api);
  assert.equal(api.wizardSteps(creator), null, 'General keeps its Group Manager roster steps');
  api.select(creator, managed().id);
  assert.deepEqual(asData(api.wizardSteps(creator)), [1, 2, 3, 4]);
  api.select(creator, 'group-template:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  assert.deepEqual(asData(api.wizardSteps(creator)), [1, 2, 3, 4], 'reuse stages fills too');

  const guided = manager(api, 'guided');
  guided.workspaceCreatorContext.guided = { groupTemplateId: managed().id };
  assert.equal(api.wizardSteps(guided), null, 'guided setup keeps its own steps');
  assert.equal(api.wizardSteps(manager(api, 'selected-members')), null);
});

test('required and optional Home roles stay undecided until an explicit choice', () => {
  const { api } = environment();
  const creator = staffingCreator(api, staffedTemplate(), { chooseRequired: false });
  assert.equal(api.seedFills(creator), true);
  assert.equal(api.stagedFill(creator, 'coordinator'), null);
  assert.equal(
    api.setFill(creator, 'coordinator', { mode: 'create', name: 'Deliberate manager' }),
    true
  );
  assert.equal(api.stagedFill(creator, 'curator'), null);

  // Seeding happens once: a cleared role stays cleared.
  assert.equal(api.clearFill(creator, 'coordinator'), true);
  assert.equal(api.seedFills(creator), false);
  assert.equal(api.stagedFill(creator, 'coordinator'), null);

  // Choosing another template forgets the plan; coming back stays undecided.
  api.select(creator, 'general');
  api.select(creator, managed().id);
  assert.equal(api.seedFills(creator), true);
  assert.equal(api.stagedFill(creator, 'coordinator'), null);

  // The roster the Team step draws: program Home roles carry no proposal.
  const roster = api.teamRoster(creator);
  assert.equal(roster.filled_count, 0);
  assert.equal(roster.roles[0].state, 'empty');
  assert.equal(roster.roles[0].agent, null);
  assert.equal(roster.roles[1].description, '', 'an empty row says Optional in its own tag');
  assert.equal(
    roster.roles.some(role => 'proposed' in role),
    false
  );
});

test('the review receipt and button name every Home role outcome', () => {
  const { api, element } = environment();
  const creator = staffingCreator(api);
  element('folderNameInput').value = 'Lab';
  api.seedFills(creator);
  const entry = api.selectedManaged(creator.workspaceCreatorContext);

  let html = api.rolesCardHTML(creator, entry);
  assert.match(html, /Portfolio Coordinator · Create “Portfolio Manager”/);
  assert.match(html, /Archive Curator · Not staffed/);
  assert.equal(api.ctaLabel(creator), 'Create group and staff 1 role');

  assert.equal(api.setFill(creator, 'curator', { mode: 'assign', name: 'Librarian' }), true);
  html = api.rolesCardHTML(creator, entry);
  assert.match(html, /Archive Curator · Assign “Librarian”/);
  assert.equal(api.ctaLabel(creator), 'Create group and staff 2 roles');

  api.clearFill(creator, 'coordinator');
  api.clearFill(creator, 'curator');
  assert.match(api.rolesCardHTML(creator, entry), /Portfolio Coordinator · Not staffed/);
  assert.equal(api.ctaLabel(creator), 'Create group “Lab” only');
});

function staffingFetch({ commit = 'ok', roles = {} } = {}) {
  return async (url, options) => {
    const request = JSON.parse(options?.body || '{}');
    if (url.endsWith('/review')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          group_template_review: {
            review_token: 'tok',
            reuse: false,
            home_name: 'Lab',
            role_staffing: request.role_staffing?.map(role =>
              role.mode === 'create'
                ? {
                    ...role,
                    provider: role.provider || 'fixture',
                    model: role.model || 'configured'
                  }
                : role
            )
          }
        })
      };
    }
    if (url.endsWith('/commit')) {
      if (commit === 'network') throw new Error('offline');
      if (commit === 'refused') {
        return { ok: false, status: 409, json: async () => ({ error: 'changed' }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          group_template: {
            home_workspace_id: 'home-9',
            home_name: 'Lab',
            created_by_this_operation: true,
            home_staffing: {
              state: 'staffed',
              roles: (request.role_staffing || []).map(role => {
                const answer = roles[role.role_id];
                const outcome =
                  answer?.status === 409 && /already fills/.test(answer.body?.message || '')
                    ? 'already_present'
                    : answer?.throws || (answer?.status && answer.status >= 400)
                      ? 'not_completed'
                      : role.mode === 'assign'
                        ? 'assigned'
                        : 'created';
                return { role_id: role.role_id, name: role.name, action: role.mode, outcome };
              })
            }
          }
        })
      };
    }
    const roleId = decodeURIComponent(url.split('/').pop());
    const answer = roles[roleId] || { status: 200, body: { roles: { roles: [] } } };
    if (answer.throws) throw new Error(answer.throws);
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => answer.body || {}
    };
  };
}

async function confirmStaffing(
  api,
  element,
  creator,
  folders = [{ id: 'home-9', folder_slug: 'lab' }]
) {
  creator.folders = folders;
  element('folderNameInput').value = 'Lab';
  api.seedFills(creator);
  await api.ensureReview(creator);
  return api.submit(creator);
}

test('a staged reasoning level rides the Create fill; Assign never carries one', async () => {
  const env = environment({ fetch: staffingFetch() });
  const creator = staffingCreator(env.api);
  env.api.setFill(creator, 'coordinator', {
    mode: 'create',
    name: 'Portfolio Manager',
    provider: 'claude_code',
    model: 'opus',
    reasoningEffort: 'max'
  });
  env.api.setFill(creator, 'curator', {
    mode: 'assign',
    name: 'Librarian',
    reasoningEffort: 'high'
  });
  assert.equal(await confirmStaffing(env.api, env.element, creator), true);
  assert.deepEqual(JSON.parse(env.calls[1].options.body).role_staffing, [
    {
      role_id: 'coordinator',
      mode: 'create',
      name: 'Portfolio Manager',
      provider: 'claude_code',
      model: 'opus',
      reasoning_effort: 'max'
    },
    { role_id: 'curator', mode: 'assign', name: 'Librarian' }
  ]);
});

test('a staged face rides the Create fill as a create request sends it; Assign never carries one', async () => {
  const env = environment({ fetch: staffingFetch() });
  const creator = staffingCreator(env.api);
  env.api.setFill(creator, 'coordinator', {
    mode: 'create',
    name: 'Portfolio Manager',
    // The catalog version is server-assigned and an upload cannot be staged,
    // so neither travels; a staged Upload falls back to Generated.
    appearance: {
      mode: 'character',
      generated: { color: '#112233' },
      character: { catalog_id: 'insight-researcher', catalog_version: 2 },
      uploaded: { image: 'face.png' }
    }
  });
  env.api.setFill(creator, 'curator', {
    mode: 'assign',
    name: 'Librarian',
    appearance: { mode: 'character', character: { catalog_id: 'insight-researcher' } }
  });
  // Round-tripped through JSON like the request bodies below: the module runs
  // in its own realm, so a strict deep-equal would fail on prototypes alone.
  assert.deepEqual(
    JSON.parse(JSON.stringify(env.api.stagedFill(creator, 'coordinator'))).appearance,
    {
      mode: 'character',
      generated: { color: '#112233' },
      character: { catalog_id: 'insight-researcher' }
    }
  );
  assert.equal(env.api.stagedFill(creator, 'curator').appearance, undefined);
  assert.equal(
    env.api.teamRoster(creator).roles.find(role => role.role_id === 'coordinator').agent.appearance
      .character.catalog_id,
    'insight-researcher',
    'the staged face shows on the row before anything is created'
  );
  assert.equal(await confirmStaffing(env.api, env.element, creator), true);
  assert.deepEqual(JSON.parse(env.calls[1].options.body).role_staffing[0].appearance, {
    mode: 'character',
    generated: { color: '#112233' },
    character: { catalog_id: 'insight-researcher' }
  });
  assert.equal(JSON.parse(env.calls[1].options.body).role_staffing[1].appearance, undefined);
});

test('exact fills travel through review and commit, never follow-on role PUTs or prompts', async () => {
  const env = environment({ fetch: staffingFetch() });
  const creator = staffingCreator(env.api);
  env.api.setFill(creator, 'curator', { mode: 'assign', name: 'Librarian', model: 'ignored' });
  assert.equal(await confirmStaffing(env.api, env.element, creator), true);

  const order = env.calls.map(call => `${call.options.method || 'GET'} ${call.url}`);
  assert.deepEqual(order, [
    'POST /api/workspaces/group-templates/review',
    'POST /api/workspaces/group-templates/commit'
  ]);
  const commit = JSON.parse(env.calls[1].options.body);
  assert.deepEqual(commit.role_staffing, [
    { role_id: 'coordinator', mode: 'create', name: 'Portfolio Manager' },
    { role_id: 'curator', mode: 'assign', name: 'Librarian' }
  ]);
  assert.deepEqual(commit.role_staffing, JSON.parse(env.calls[0].options.body).role_staffing);
  for (const call of env.calls) {
    assert.doesNotMatch(call.options.body, /system_prompt/);
  }
  assert.equal(env.window.location.href, '/workspaces/lab');
  const landing = JSON.parse(env.window.sessionStorage.getItem('ori:group-template-landing'));
  assert.equal(landing.workspace_id, 'home-9');
  assert.equal(landing.tone, 'success');
  assert.equal(landing.message, 'Lab is ready. Portfolio Coordinator and Archive Curator staffed.');
  assert.equal(landing.role_id, '');
});

test('no role is filled when the commit fails or its response is lost', async () => {
  for (const commit of ['refused', 'network']) {
    const env = environment({ fetch: staffingFetch({ commit }) });
    const creator = staffingCreator(env.api);
    assert.equal(await confirmStaffing(env.api, env.element, creator), false);
    assert.equal(
      env.calls.some(call => call.options.method === 'PUT'),
      false,
      `${commit}: no PUT`
    );
    assert.equal(env.window.location.href, '');
  }
});

test('canonical replay counts as staffed; an incomplete exact choice lands on the group at that role', async () => {
  const retried = environment({
    fetch: staffingFetch({
      roles: {
        coordinator: {
          status: 409,
          body: {
            code: 'CONFLICT',
            message: '"Portfolio Manager" already fills this role. Clear it first.'
          }
        }
      }
    })
  });
  const again = staffingCreator(retried.api);
  assert.equal(await confirmStaffing(retried.api, retried.element, again), true);
  assert.equal(retried.window.location.href, '/workspaces/lab');

  const failing = environment({
    fetch: staffingFetch({
      roles: {
        coordinator: {
          status: 409,
          body: { message: 'That role could not be filled; reload and try again.' }
        }
      }
    })
  });
  const creator = staffingCreator(failing.api);
  failing.api.setFill(creator, 'curator', { mode: 'create', name: 'Archivist' });
  assert.equal(await confirmStaffing(failing.api, failing.element, creator), true);
  assert.equal(
    failing.calls.filter(call => call.options.method === 'PUT').length,
    0,
    'partial canonical outcomes never trigger unreviewed follow-on writes'
  );
  assert.equal(failing.window.location.href, '/workspaces/lab?role=coordinator');
});

const LIBRARY_LANDING = '/workspaces/lab/assistant?folder_offer_id=offer-1#projectLibraryPanel';

test('a launcher can land the created Home elsewhere under /workspaces/, after staffing finishes', async () => {
  const env = environment({ fetch: staffingFetch() });
  const creator = staffingCreator(env.api);
  const order = [];
  creator.workspaceCreatorContext.onCreated = async () => {
    order.push('onCreated');
    return LIBRARY_LANDING;
  };
  assert.equal(await confirmStaffing(env.api, env.element, creator), true);
  assert.equal(env.window.location.href, LIBRARY_LANDING);
  assert.equal(
    env.calls.filter(call => call.options.method === 'PUT').length,
    0,
    'staffing is already part of the exact commit, not a second client executor'
  );
  assert.equal(
    env.window.sessionStorage.getItem('ori:group-template-landing'),
    null,
    'a clean landing elsewhere leaves no stale notice for the group page'
  );
  assert.deepEqual(order, ['onCreated']);
});

test('a launcher landing is ignored when a role failed to staff, so the group page can show it', async () => {
  const env = environment({
    fetch: staffingFetch({
      roles: {
        coordinator: { status: 409, body: { message: 'That role could not be filled.' } }
      }
    })
  });
  const creator = staffingCreator(env.api);
  creator.workspaceCreatorContext.onCreated = async () => LIBRARY_LANDING;
  assert.equal(await confirmStaffing(env.api, env.element, creator), true);
  assert.equal(env.window.location.href, '/workspaces/lab?role=coordinator');
  assert.equal(
    JSON.parse(env.window.sessionStorage.getItem('ori:group-template-landing')).tone,
    'warning'
  );
});

test('a launcher landing outside /workspaces/ on this origin is never followed', async () => {
  for (const hostile of [
    'https://evil.example/workspaces/lab',
    '//evil.example/workspaces/lab',
    '/workspaces/../settings',
    '/workspaces/%2e%2e/settings',
    '/workspaces/%2E%2E/settings',
    '/workspaces\\evil',
    '/workspaces/lab evil',
    'javascript:alert(1)',
    '/settings',
    '/workspaces',
    42,
    { href: LIBRARY_LANDING }
  ]) {
    const env = environment({ fetch: staffingFetch() });
    const creator = staffingCreator(env.api);
    creator.workspaceCreatorContext.onCreated = async () => hostile;
    assert.equal(await confirmStaffing(env.api, env.element, creator), true);
    assert.equal(
      env.window.location.href,
      '/workspaces/lab',
      `${JSON.stringify(hostile)} must fall back to the group page`
    );
  }
});

test('landing words name the staffed, failed, and unstaffed roles', () => {
  const { api } = environment();
  const entry = staffedTemplate();
  const staffing = [
    { roleId: 'coordinator', label: 'Portfolio Coordinator', fill: { mode: 'create', name: 'PM' } }
  ];
  const created = { home_name: 'Lab', created_by_this_operation: true };

  const ready = api.landingNotice(created, entry, staffing, [
    { roleId: 'coordinator', label: 'Portfolio Coordinator', ok: true }
  ]);
  assert.equal(ready.tone, 'success');
  assert.equal(ready.message, 'Lab is ready. Portfolio Coordinator staffed.');
  assert.equal(ready.roleId, '');

  const reused = api.landingNotice({ home_name: 'Lab' }, entry, staffing, [
    { roleId: 'coordinator', label: 'Portfolio Coordinator', ok: true }
  ]);
  assert.equal(reused.message, 'Lab reused. Portfolio Coordinator staffed.');

  const failed = api.landingNotice(created, entry, staffing, [
    { roleId: 'coordinator', label: 'Portfolio Coordinator', ok: false, error: 'Nope.' }
  ]);
  assert.equal(failed.tone, 'warning');
  assert.equal(failed.message, 'Lab is ready. Portfolio Coordinator was not staffed: Nope.');
  assert.equal(failed.roleId, 'coordinator');
  assert.equal(failed.error, 'Nope.');

  const cleared = api.landingNotice(created, entry, [], []);
  assert.equal(cleared.tone, 'success');
  assert.equal(cleared.message, 'Lab is ready. Portfolio Coordinator is not staffed yet.');
  assert.equal(cleared.roleId, 'coordinator');
  assert.equal(api.landingURL('my lab', 'coordinator'), '/workspaces/my%20lab?role=coordinator');
});

test('loading, matching names and unavailable saved rosters never seed assignment or creation', () => {
  const { api } = environment();
  let saved = 'loading';
  const agents = { 'portfolio manager': { name: 'Portfolio Manager', source: 'user' } };
  const creator = staffingCreator(api, staffedTemplate(), { chooseRequired: false });
  creator.groupTemplateSavedAgentsState = () => saved;
  creator.findAttachableSavedAgent = name => agents[String(name).toLowerCase()] || null;

  assert.equal(api.seedFills(creator), false, 'no proposal before saved agents are known');
  assert.equal(api.stagedFill(creator, 'coordinator'), null);
  saved = 'ready';
  assert.equal(api.seedFills(creator), true);
  assert.equal(api.stagedFill(creator, 'coordinator'), null);

  const fresh = staffingCreator(api, staffedTemplate(), { chooseRequired: false });
  fresh.groupTemplateSavedAgentsState = () => 'error';
  fresh.findAttachableSavedAgent = () => null;
  assert.equal(api.seedFills(fresh), true);
  assert.equal(api.stagedFill(fresh, 'coordinator'), null);
});

test('one agent name fills one role; the prompt note names the template source', () => {
  const { api } = environment();
  const creator = staffingCreator(api);
  api.seedFills(creator);
  assert.match(
    api.fillNameProblem(creator, 'curator', 'portfolio manager'),
    /Portfolio Coordinator is already staffed by “Portfolio Manager”/
  );
  assert.equal(
    api.setFill(creator, 'curator', { mode: 'create', name: 'Portfolio Manager' }),
    false
  );
  assert.equal(api.fillNameProblem(creator, 'coordinator', 'Portfolio Manager'), '', 'itself');
  assert.equal(
    api.setFill(creator, 'coordinator', { mode: 'create', name: 'Studio Manager' }),
    true
  );
  assert.equal(api.stagedFill(creator, 'coordinator').name, 'Studio Manager');

  const entry = api.selectedManaged(creator.workspaceCreatorContext);
  assert.equal(
    api.promptNote(entry),
    'Instructions for this role come from Plugin: fixture 1.0.0 and are applied by Ori.'
  );
  assert.equal(
    api.promptNote({ provider: { kind: 'user_template' } }),
    'Instructions for this role come from Your template and are applied by Ori.'
  );
});

test('an empty required role is a Review warning, never a blocker', async () => {
  const { api, element } = environment({ fetch: staffingFetch() });
  const creator = staffingCreator(api);
  element('folderNameInput').value = 'Lab';
  api.seedFills(creator);
  const entry = api.selectedManaged(creator.workspaceCreatorContext);
  assert.doesNotMatch(api.rolesCardHTML(creator, entry), /data-group-template-role-warning/);

  api.clearFill(creator, 'coordinator');
  const html = api.rolesCardHTML(creator, entry);
  assert.match(
    html,
    /This group will have no Portfolio Coordinator until you set one up\./,
    'the required role is named'
  );
  assert.doesNotMatch(html, /no Archive Curator/, 'optional roles never warn');
  await api.ensureReview(creator);
  assert.equal(api.canSubmit(creator), true, 'Create stays enabled');
});

// ---- Reuse: an existing, unstaffed Home ----------------------------------------

const REUSE_ID = 'group-template:dddddddddddddddddddddddddddddddd';

const reusableTemplate = (requiredRoles = {}) =>
  staffedTemplate({
    id: REUSE_ID,
    name: 'Studio Home',
    availability: { state: 'reusable', actions: ['open_group'] },
    home: { state: 'exists', workspace_id: 'home-9', name: 'My Studio' },
    home_roles: [
      {
        role_id: 'coordinator',
        label: 'Portfolio Coordinator',
        required: true,
        primary: true,
        default_name: 'Portfolio Manager'
      },
      { role_id: 'second', label: 'Second Lead', required: true, default_name: 'Second Lead' },
      { role_id: 'curator', label: 'Archive Curator', required: false }
    ],
    required_home_roles: {
      verification: 'verified',
      roles: [
        {
          role_id: 'coordinator',
          label: 'Portfolio Coordinator',
          state: 'filled',
          agent: { name: 'Studio Boss' }
        },
        { role_id: 'second', label: 'Second Lead', state: 'empty' }
      ],
      ...requiredRoles
    }
  });

test('reusing a verified Home staffs only its empty required roles and shows existing holders', () => {
  const { api } = environment();
  const creator = staffingCreator(api, reusableTemplate());
  assert.equal(api.seedFills(creator), true);
  assert.equal(api.stagedFill(creator, 'coordinator'), null, 'a filled role is never staged');
  assert.equal(api.stagedFill(creator, 'second').name, 'Second Lead');
  assert.equal(api.setFill(creator, 'coordinator', { mode: 'create', name: 'X' }), false);
  assert.equal(api.setFill(creator, 'curator', { mode: 'create', name: 'Y' }), false);

  const [coordinator, second, curator] = api.teamRoster(creator).roles;
  assert.equal(coordinator.read_only, true);
  assert.equal(coordinator.read_only_reason, 'Already filled');
  assert.equal(coordinator.state, 'filled');
  assert.equal(coordinator.agent.name, 'Studio Boss');
  assert.equal(coordinator.source, 'group');
  assert.equal(second.read_only, undefined);
  assert.equal(second.agent.name, 'Second Lead');
  assert.equal(curator.read_only, true, 'optional roles are not reported for an existing Home');
});

test('an unverified existing Home is shown read-only and stages nothing', () => {
  const { api } = environment();
  const creator = staffingCreator(
    api,
    reusableTemplate({ verification: 'unavailable', roles: undefined })
  );
  api.seedFills(creator);
  assert.deepEqual(asData(api.staffingPlan(creator)), []);
  const roles = api.teamRoster(creator).roles;
  assert.equal(
    roles.every(role => role.read_only),
    true
  );
  assert.match(roles[0].read_only_reason, /Could not be verified/);
  assert.equal(api.ctaLabel(creator), 'Use existing group “My Studio”');
});

test('reuse receipt and button name exact roles carried by the existing commit', async () => {
  const env = environment({
    fetch: async (url, options, count) => {
      if (url.endsWith('/review')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            group_template_review: { review_token: 'tok', reuse: true, home_name: 'My Studio' }
          })
        };
      }
      if (url.endsWith('/commit')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            group_template: {
              home_workspace_id: 'home-9',
              home_name: 'My Studio',
              created_by_this_operation: false,
              home_staffing: {
                state: 'staffed',
                roles: [
                  { role_id: 'second', name: 'Second Lead', action: 'create', outcome: 'created' }
                ]
              }
            }
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ count }) };
    }
  });
  const creator = staffingCreator(env.api, reusableTemplate());
  env.element('folderNameInput').value = 'My Studio';
  creator.folders = [{ id: 'home-9', folder_slug: 'my-studio' }];
  env.api.seedFills(creator);
  await env.api.ensureReview(creator);
  const entry = env.api.selectedManaged(creator.workspaceCreatorContext);

  const receipt = env.api.renderReceipt(creator);
  assert.match(
    receipt,
    /This existing group will be reused unchanged and Second Lead will be staffed\./
  );
  assert.match(receipt, /Roles are filled one at a time right after the group exists\./);
  const roles = env.api.rolesCardHTML(creator, entry);
  assert.match(roles, /Portfolio Coordinator · Already filled by “Studio Boss”/);
  assert.match(roles, /Second Lead · Create “Second Lead”/);
  assert.match(roles, /Archive Curator · Not staffed here/);
  assert.doesNotMatch(roles, /data-group-template-role-warning/);
  assert.equal(env.api.ctaLabel(creator), 'Use existing group “My Studio” and staff 1 role');

  assert.equal(await env.api.submit(creator), true);
  assert.deepEqual(
    env.calls.map(call => `${call.options.method || 'GET'} ${call.url}`),
    ['POST /api/workspaces/group-templates/review', 'POST /api/workspaces/group-templates/commit']
  );
  assert.deepEqual(JSON.parse(env.calls[0].options.body), {
    group_template_id: REUSE_ID,
    revision: 'r1',
    name: 'My Studio',
    role_staffing: [{ role_id: 'second', mode: 'create', name: 'Second Lead' }]
  });
  assert.equal(env.window.location.href, '/workspaces/my-studio');
  const landing = JSON.parse(env.window.sessionStorage.getItem('ori:group-template-landing'));
  assert.equal(landing.message, 'My Studio reused. Second Lead staffed.');
});

test('shared result seam observes the committed Home without another staffing executor or navigation', async () => {
  const original = staffingFetch();
  const env = environment({
    fetch: async (url, options, count) =>
      url.endsWith('/observe')
        ? {
            ok: true,
            status: 200,
            json: async () => ({
              group_template: {
                state: 'home_ready',
                home_workspace_id: 'home-9',
                layout_subject_new: true
              }
            })
          }
        : original(url, options, count)
  });
  const creator = staffingCreator(env.api);
  creator.folders = [{ id: 'home-9', folder_slug: 'lab' }];
  let resets = 0;
  creator.resetAddWorkspaceModalForm = () => {
    resets++;
  };
  env.element('folderNameInput').value = 'Lab';
  env.api.seedFills(creator);
  await env.api.ensureReview(creator);
  let envelope, completed;
  const ok = await env.api.submit(creator, {
    onAccepted(pending) {
      envelope = asData(pending.request);
      assert.equal(
        env.api.setFill(creator, 'coordinator', { mode: 'create', name: 'Late replacement' }),
        false
      );
    },
    onResult(result) {
      completed = asData(result);
    }
  });
  assert.equal(ok, true);
  assert.deepEqual(
    env.calls.map(call => call.url),
    [
      '/api/workspaces/group-templates/review',
      '/api/workspaces/group-templates/commit',
      '/api/workspaces/group-templates/observe'
    ]
  );
  assert.deepEqual(JSON.parse(env.calls[1].options.body), envelope);
  assert.deepEqual(
    JSON.parse(env.calls[2].options.body),
    envelope,
    'observation binds the same original request'
  );
  assert.equal(completed.result.layout_subject_new, true);
  assert.equal(completed.result.home_workspace_id, 'home-9');
  assert.equal(completed.outcomes[0].ok, true);
  assert.equal(env.window.location.href, '');
  assert.equal(resets, 0);
});

test('shared 409 discards consent only with explicit pre-Claim refusal proof', async () => {
  for (const phase of ['not_accepted', 'outcome_unknown', 'accepted', null]) {
    const original = staffingFetch();
    const env = environment({
      fetch: async (url, options, count) =>
        url.endsWith('/commit')
          ? {
              ok: false,
              status: 409,
              headers: { get: () => phase },
              json: async () => ({ error: 'This review changed.' })
            }
          : original(url, options, count)
    });
    const creator = staffingCreator(env.api);
    env.element('folderNameInput').value = 'Lab';
    env.api.seedFills(creator);
    await env.api.ensureReview(creator);
    let refused = 0;
    assert.equal(
      await env.api.submit(creator, {
        onResult() {},
        onRefused() {
          refused++;
        }
      }),
      false
    );
    assert.equal(refused, phase === 'not_accepted' ? 1 : 0, String(phase));
    assert.equal(
      Boolean(creator.workspaceCreatorContext.groupTemplates.pending),
      phase !== 'not_accepted',
      String(phase)
    );
    assert.equal(
      env.calls.some(call => call.options.method === 'PUT'),
      false
    );
  }
});

test('unproven shared Home response never staffs another resource or navigates', async () => {
  const original = staffingFetch();
  const env = environment({
    fetch: async (url, options, count) =>
      url.endsWith('/observe')
        ? {
            ok: true,
            status: 200,
            json: async () => ({
              group_template: { state: 'home_ready', home_workspace_id: 'unrelated-home' }
            })
          }
        : original(url, options, count)
  });
  const creator = staffingCreator(env.api);
  env.element('folderNameInput').value = 'Lab';
  env.api.seedFills(creator);
  await env.api.ensureReview(creator);
  let completed = false;
  assert.equal(
    await env.api.submit(creator, {
      onResult() {
        completed = true;
      }
    }),
    false
  );
  assert.equal(completed, false);
  assert.equal(
    env.calls.some(call => call.options.method === 'PUT'),
    false
  );
  assert.equal(creator.workspaceCreatorContext.groupTemplates.pending.uncertain, true);
  assert.equal(env.window.location.href, '');
});

test('catalog disappearance or failure retains the selected managed intent and its staged fills, never General', async () => {
  for (const result of ['unavailable', 'missing', 'network']) {
    const env = environment({
      fetch: async () => {
        if (result === 'network') throw new Error('catalog offline');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            group_templates:
              result === 'missing' ? [] : [managed({ availability: { state: 'unavailable' } })]
          })
        };
      }
    });
    const creator = staffingCreator(env.api, managed());
    env.api.setFill(creator, 'coordinator', {
      mode: 'create',
      name: 'Retained Choice',
      provider: 'lmstudio',
      model: 'reviewed-model'
    });
    await env.api.load(creator, { force: true });
    assert.equal(creator.workspaceCreatorContext.groupTemplates.selectedId, managed().id, result);
    assert.equal(env.api.managedActive(creator), true, result);
    assert.equal(env.api.canSubmit(creator), false, result);
    assert.equal(env.api.stagedFill(creator, 'coordinator').name, 'Retained Choice', result);
    assert.equal(
      env.calls.some(call => call.options.method === 'POST' || call.options.method === 'PUT'),
      false,
      result
    );
  }
});

test('an errored same-material review does not retry on redraw; explicit refresh can review it again', async () => {
  let available = false;
  const env = environment({
    fetch: async () => ({
      ok: available,
      status: available ? 200 : 503,
      json: async () =>
        available
          ? { group_template_review: { review_token: 'current-token' } }
          : { error: 'source unavailable' }
    })
  });
  const creator = staffingCreator(env.api);
  env.element('folderNameInput').value = 'Retained Home';
  await env.api.ensureReview(creator);
  for (let n = 0; n < 10; n++) await env.api.ensureReview(creator);
  assert.equal(env.calls.length, 1);
  assert.equal(creator.workspaceCreatorContext.groupTemplates.review.status, 'error');
  available = true;
  creator.workspaceCreatorContext.groupTemplates.review = null; // explicit refresh intention
  await env.api.ensureReview(creator);
  assert.equal(env.calls.length, 2);
  assert.equal(creator.workspaceCreatorContext.groupTemplates.review.status, 'ready');
});

test('shared new-Home review does not staff or adopt a concurrently reused Home under changed terms', async () => {
  const original = staffingFetch();
  const env = environment({
    fetch: async (url, options, count) =>
      url.endsWith('/observe')
        ? {
            ok: true,
            status: 200,
            json: async () => ({
              group_template: {
                state: 'home_ready',
                home_workspace_id: 'home-9',
                layout_subject_new: false
              }
            })
          }
        : original(url, options, count)
  });
  const creator = staffingCreator(env.api);
  env.element('folderNameInput').value = 'Requested New Home';
  env.api.seedFills(creator);
  await env.api.ensureReview(creator);
  let adopted = 0,
    completed;
  creator.workspaceCreatorContext.onCreated = () => {
    adopted++;
  };
  assert.equal(
    await env.api.submit(creator, {
      onResult(result) {
        completed = result;
      }
    }),
    true
  );
  assert.equal(adopted, 0);
  assert.equal(
    env.calls.some(call => call.options.method === 'PUT'),
    false
  );
  assert.equal(completed.result.layout_subject_new, false);
  assert.match(completed.notice.message, /roster and position were left unchanged/);
  assert.equal(env.window.location.href, '');
});

test('a suggested Base is selected from the current catalog without creating or staffing', async () => {
  const template = managed();
  const { api, element } = environment({
    fetch: async () => ({ ok: true, json: async () => ({ group_templates: [template] }) })
  });
  const creator = manager(api);
  const ctx = creator.workspaceCreatorContext;
  creator.wizardStep = 1;
  ctx.initialGroupTemplate = { id: template.id, revision: template.revision };
  ctx.groupTemplates = undefined;
  await api.load(creator);
  assert.equal(api.selectedManaged(ctx)?.id, template.id);
  assert.equal(element('folderNameInput').value, template.proposed_group_name);
  assert.equal(ctx.initialGroupTemplate, null);
  assert.equal(ctx.groupTemplates.review, null);
  assert.deepEqual(asData(ctx.groupTemplates.fills), {});
});

test('a stale suggestion cannot preselect a changed or newly occupied Base', async () => {
  for (const template of [
    managed({ revision: 'changed' }),
    managed({
      home: { state: 'exists', workspace_id: 'other' },
      availability: { state: 'reusable' }
    })
  ]) {
    const { api } = environment({
      fetch: async () => ({ ok: true, json: async () => ({ group_templates: [template] }) })
    });
    const creator = manager(api);
    const ctx = creator.workspaceCreatorContext;
    creator.wizardStep = 1;
    ctx.initialGroupTemplate = { id: template.id, revision: 'r1' };
    ctx.groupTemplates = undefined;
    await api.load(creator);
    assert.equal(api.selectedManaged(ctx), null);
    assert.match(ctx.groupTemplates.error, /Base changed/);
  }
});

test('late catalog loading cannot replace a General draft on Details', async () => {
  const template = managed();
  const { api, element } = environment({
    fetch: async () => ({ ok: true, json: async () => ({ group_templates: [template] }) })
  });
  const creator = manager(api);
  creator.wizardStep = 1;
  const ctx = creator.workspaceCreatorContext;
  ctx.initialGroupTemplate = { id: template.id, revision: 'r1' };
  ctx.groupTemplates = undefined;
  const loading = api.load(creator);
  creator.wizardStep = 2;
  element('folderNameInput').value = 'Studio';
  await loading;
  assert.equal(api.selectedManaged(ctx), null);
  assert.equal(element('folderNameInput').value, 'Studio');
});
