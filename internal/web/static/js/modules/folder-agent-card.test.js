import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { baseReviewTitle, renderBaseSetupPlan, renderHomeChoice } from './music-home-review.js';
import { documentsOrganizationOffer } from './documents-organization.js';

import {
  chooseFolder,
  folderAgentActionPath,
  folderAgentCardView,
  folderAgentHireChoice,
  folderAgentHireReady,
  folderAgentLineTime,
  folderAgentNeedsView,
  folderAgentPremiseNamesLine,
  folderAgentReceiptRows,
  followFolderAgent,
  notifyPlacement,
  placementLinesDone,
  formatFolderAgentClock,
  formatFolderAgentDuration,
  tickFolderAgentClocks,
  folderAgentReportView,
  ensureRoleCatalog,
  folderAgentSetUpLabel,
  folderAgentLookedLine,
  folderAgentTileFaces,
  folderAgentTileLine,
  mountWorkspaceFolderAgent,
  mountFolderAgentChoice,
  mountFolderAgentReports,
  openFolderAgentPlace,
  folderAgentDestination,
  postFolderAgentAction,
  readFolderAgents,
  renderFolderAgentCard,
  renderFolderAgentReport,
  setupFinished,
  startFolderAgent
} from './folder-agent-card.js';

// A stub DOM just big enough for the renderers.
function stubDocument() {
  const make = tag => {
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      textContent: '',
      children: [],
      parentElement: null,
      dataset: {},
      attributes: {},
      listeners: {},
      hidden: false,
      disabled: false,
      value: '',
      focus() {},
      setAttribute(name, value) {
        node.attributes[name] = value;
      },
      addEventListener(type, fn) {
        node.listeners[type] = fn;
      },
      removeEventListener(type, fn) {
        if (node.listeners[type] === fn) delete node.listeners[type];
      },
      append(...kids) {
        kids.forEach(kid => {
          kid.parentElement = node;
          node.children.push(kid);
        });
      },
      replaceChildren(...kids) {
        node.children = [];
        node.append(...kids);
      },
      replaceWith(other) {
        const siblings = node.parentElement?.children;
        if (!siblings) return;
        other.parentElement = node.parentElement;
        siblings.splice(siblings.indexOf(node), 1, other);
      },
      all() {
        return node.children.flatMap(child => [child, ...child.all()]);
      },
      querySelectorAll(selector) {
        return node.all().filter(child => matches(child, selector));
      },
      querySelector(selector) {
        return node.querySelectorAll(selector)[0] || null;
      },
      closest(selector) {
        for (let at = node; at; at = at.parentElement) if (matches(at, selector)) return at;
        return null;
      }
    };
    return node;
  };
  const matches = (node, selector) =>
    selector.startsWith('.')
      ? node.className.split(' ').includes(selector.slice(1))
      : node.tagName === selector.toUpperCase();
  return { createElement: make };
}

const text = (node, selector) => node.querySelector(selector)?.textContent ?? null;
const plain = value => JSON.parse(JSON.stringify(value));

test('earlier Documents reviews remain readable without offering retired Undo', async () => {
  const record = {
    id: 'old',
    created: '2026-01-01',
    processor: {},
    status: 'reviewed',
    files: [{ source: { ref: 'ref', path: 'letter.txt' }, status: 'read' }]
  };
  const calls = [];
  const section = documentsOrganizationOffer(
    stubDocument(),
    '/workspace',
    async (path, options) => {
      calls.push([path, options.method || 'GET']);
      return { ok: true, json: async () => ({ reviews: [record] }) };
    },
    'Earlier Documents reviews',
    true
  );
  await section
    .all()
    .find(x => x.textContent === 'Earlier Documents reviews')
    .listeners.click();
  assert.deepEqual(calls, [['/workspace/organization-reviews', 'GET']]);
  const copy = section
    .all()
    .map(node => node.textContent)
    .join(' ');
  assert.match(copy, /letter\.txt/);
  assert.doesNotMatch(copy, /put previously moved files back|undo|preview another batch/i);
});

test('moving between saved Documents views uses both revisions and still opens the original review source', async () => {
  const group = title => ({ id: title, title, kept: true, members: [], reasons: {} });
  const review = (id, title) => ({
    id,
    revision: 2,
    created: '2026-01-01',
    files: [],
    groups: [group(title)],
    processor: {},
    status: 'reviewed'
  });
  const a = review('first', 'Bids'),
    b = review('later', 'Contracts');
  const file = { source: { ref: 'ref', path: 'quote.txt' }, status: 'read' };
  a.files.push(file);
  a.groups[0].members.push('ref');
  const calls = [];
  const fetch = async (path, opts) => {
    if (opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (body.action === 'move_member') {
        a.groups[0].members = [];
        b.groups[0].members = ['ref'];
        b.groups[0].reasons.ref = 'Included by you.';
      }
    }
    return { ok: true, json: async () => ({ reviews: [a, b] }) };
  };
  const section = documentsOrganizationOffer(stubDocument(), '/workspace', fetch);
  const click = label =>
    section
      .all()
      .find(x => x.textContent === label)
      .listeners.click();
  await click('Read documents and suggest groups');
  assert.ok(!section.all().some(node => node.textContent === 'Check selected files'));
  await click('Move to view: Contracts');
  await click('Open original');
  assert.deepEqual(calls, [
    {
      review: 'first',
      revision: 2,
      group: 'Bids',
      action: 'move_member',
      source: 'ref',
      to: 'Contracts',
      to_review: 'later',
      to_revision: 2
    },
    { review: 'first', source: 'ref' }
  ]);
});

test('a recognized existing Home offers folder review, not workspace conversion', () => {
  const view = folderAgentReportView(
    reported({
      home_first: true,
      candidates: [
        { id: 'home:music_project_management', action: 'already_here', home: { home_exists: true } }
      ]
    })
  );
  const card = renderFolderAgentReport(view, stubDocument());
  assert.match(text(card, 'h3'), /Add this folder/);
  assert.ok(card.querySelectorAll('button').some(b => b.textContent === 'Review adding folder'));
});

// base-setup-one-press: the server's plan, as the card receives it.
const basePlan = (overrides = {}) => ({
  title: 'Turn this workspace into your Music Production Base?',
  lines: [],
  action: 'Set up Base',
  digest: 'a'.repeat(64),
  version: '0.16.0',
  next: 'Your music files are not moved or changed.',
  plan: {
    workspace: 'Ori Music Demo',
    folder: 'Ori Music Demo',
    steps: [
      { kind: 'base', title: 'Make this workspace the Base', detail: 'Same address.' },
      {
        kind: 'lead',
        title: 'Your manager leads the Base',
        detail:
          'Demo Manager keeps its name, face, model and conversations, and takes on the Music Portfolio Manager role’s instructions and skill in this Base.',
        chip: 'claude-haiku-5-5'
      },
      {
        kind: 'songs',
        title: 'List the songs in Ori Music Demo',
        detail: 'No song workspaces are made.'
      }
    ],
    kept: ['Address', 'Notes', 'Tickets', 'History'],
    access: 'After set-up none of them can.'
  },
  ...overrides
});
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const buttonsOf = card => card.querySelectorAll('button').map(b => b.textContent);
const buttonOf = (card, label) =>
  card.querySelectorAll('button').find(b => b.textContent === label);

test('the report card is the review: it draws the plan by itself and Not now changes nothing', async () => {
  const doc = stubDocument();
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push([url.split('/').pop(), JSON.parse(options.body)]);
    return { ok: true, json: async () => basePlan() };
  };
  const view = folderAgentReportView(reported({ home_first: true }));
  const card = renderFolderAgentReport(view, doc, { fetchImpl });
  // No "Start setup" first: the card asks for the plan as it is drawn.
  assert.equal(buttonOf(card, 'Start setup'), undefined);
  assert.equal(card.dataset.baseSetup, 'reading');
  await flush();
  assert.deepEqual(calls, [['draw', {}]]);
  assert.equal(card.dataset.baseSetup, 'plan');
  assert.equal(text(card, 'h3'), 'Turn this workspace into your Music Production Base?');
  const steps = card.querySelector('ol');
  assert.deepEqual(
    steps.children.map(step => step.dataset.step),
    ['base', 'lead', 'songs']
  );
  // base-lead-is-your-manager: the card draws the server's lead row as sent.
  assert.ok(card.all().some(n => n.textContent.startsWith('Your manager leads the Base')));
  assert.ok(card.all().some(n => /^Demo Manager keeps its name, face, model/.test(n.textContent)));
  assert.ok(!card.all().some(n => /^Hire /.test(n.textContent)));
  assert.deepEqual(buttonsOf(card).slice(0, 2), ['Set up Base', 'Not now']);
  await buttonOf(card, 'Not now').listeners.click();
  assert.deepEqual(calls, [['draw', {}]], 'Not now sends nothing');
  assert.equal(text(card, 'p'), 'No changes made. You can review Base setup later.');
  // Drawn again by its host, the declined card stays declined.
  const again = renderFolderAgentReport(view, doc, { fetchImpl });
  await flush();
  assert.equal(calls.length, 1);
  assert.ok(buttonOf(again, 'Review Base setup'));
});

test('one press confirms the drawn plan by its digest and opens the Base', async () => {
  const doc = stubDocument();
  const assigned = [];
  doc.defaultView = { location: { assign: route => assigned.push(route) } };
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push([url.split('/').pop(), body]);
    const payload = /\/(review|draw)$/.test(url)
      ? basePlan()
      : { title: '', lines: [], route: '/workspaces/ori-music-demo?mode=map' };
    return { ok: true, json: async () => payload };
  };
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl
  });
  await flush();
  await buttonOf(card, 'Set up Base').listeners.click();
  assert.deepEqual(calls, [
    ['draw', {}],
    ['confirm', { plan_digest: 'a'.repeat(64) }]
  ]);
  assert.deepEqual(assigned, ['/workspaces/ori-music-demo?mode=map']);
});

test('a press that stopped after the conversion says where, and opens the Base on request', async () => {
  const doc = stubDocument();
  const fetchImpl = async url => ({
    ok: true,
    json: async () =>
      /\/(review|draw)$/.test(url)
        ? basePlan()
        : {
            title: '',
            lines: [],
            route: '/workspaces/ori-music-demo?mode=map',
            notice:
              'Your workspace is now a Base. Ori Music Demo was not connected: it moved or changed since the review. Choose it again from the Map.'
          }
  });
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl
  });
  await flush();
  await buttonOf(card, 'Set up Base').listeners.click();
  assert.equal(card.dataset.baseSetup, 'done');
  assert.match(text(card, '.folder-agent-card__note'), /was not connected/);
  assert.equal(
    card.querySelectorAll('a').find(a => a.textContent === 'Open Base').href,
    '/workspaces/ori-music-demo?mode=map'
  );
  assert.equal(buttonOf(card, 'Set up Base'), undefined);
});

test('the plugin step shows its permissions before the press; a failed press retries from a fresh review', async () => {
  const doc = stubDocument();
  const report = { Name: 'music-project-management', Version: '0.16.0' };
  doc.defaultView = {
    PluginLifecycle: {
      icon(value) {
        assert.deepEqual(value, report);
        return doc.createElement('svg');
      },
      renderTrustReport(value) {
        assert.deepEqual(value, report);
        return doc.createElement('aside');
      }
    }
  };
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push([url.split('/').pop(), JSON.parse(options.body)]);
    const ok = /\/(review|draw)$/.test(url);
    return {
      ok,
      json: async () =>
        ok
          ? basePlan({
              plugin_disclosure: report,
              source: 'https://github.com/johnjallday/music#sha=reviewed',
              plan: {
                ...basePlan().plan,
                plugin: { name: 'Music Project Management', step: 'install', version: '0.16.0' },
                steps: [
                  { kind: 'plugin', title: 'Install Music Project Management', chip: '0.16.0' },
                  ...basePlan().plan.steps
                ]
              }
            })
          : {
              error:
                'Music Project Management could not be installed, so nothing was set up. Your workspace has not changed. Review Base setup again to retry.'
            }
    };
  };
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl
  });
  await flush();
  // The trust report is in view (not folded behind About this plugin).
  assert.ok(card.querySelector('aside'));
  const heading = card.querySelector('.music-setup-tools__title');
  assert.ok(heading.querySelector('svg'));
  assert.equal(text(heading, 'span'), 'Music Project Management');
  // The plugin's facts are chips, with one About this plugin section.
  const facts = card.all().find(n => n.dataset?.pluginFacts === 'true');
  assert.deepEqual(
    facts.children.map(chip => chip.textContent),
    ['Version 0.16.0', 'by johnjallday on GitHub', 'Reviewed release']
  );
  assert.equal(
    card.querySelectorAll('summary').filter(s => s.textContent === 'About this plugin').length,
    1
  );
  assert.equal(card.querySelector('ol').children[0].dataset.step, 'plugin');
  await buttonOf(card, 'Set up Base').listeners.click();
  assert.equal(card.dataset.baseSetup, 'stopped');
  assert.match(text(card, '.folder-agent-card__error'), /could not be installed/);
  assert.equal(buttonOf(card, 'Set up Base'), undefined, 'a press is never resent');
  await buttonOf(card, 'Review again').listeners.click();
  assert.deepEqual(calls, [
    ['draw', {}],
    ['confirm', { plan_digest: 'a'.repeat(64) }],
    ['review', {}]
  ]);
});

// base-hires-assistant: the songs' tools as the press installs them, with what
// their own install review shows, all in view before the press.
const toolsDisclosure = {
  name: 'Ori REAPER Plugin',
  app: 'REAPER',
  step: 'install',
  version: '0.14.2',
  minimum_version: '0.14.0',
  plugin_id: 'reaper-plugin',
  publisher: 'Ori',
  source: 'johnjallday/reaper-plugin',
  source_url: 'https://github.com/johnjallday/reaper-plugin',
  platforms: ['darwin/arm64'],
  host_features: ['home_sheet_v1'],
  about: 'Ori’s REAPER integration is a local integration for Ori, not an audio plug-in.',
  scope: 'These tools are for Ori. They do not install or open the desktop REAPER app.',
  trust: {
    Name: 'reaper-plugin',
    Version: '0.14.2',
    Fingerprint: 'a'.repeat(64),
    MCPCommands: ['reaper → bin/reaper-mcp']
  }
};
const toolsStep = {
  kind: 'tools',
  title: 'Install Ori REAPER Plugin',
  detail: 'Lets Ori open the 7 REAPER songs here.',
  chip: '0.14.2'
};

test('the tools step shows what its own install review shows, in view before the press', async () => {
  const doc = stubDocument();
  const shown = [];
  doc.defaultView = {
    PluginLifecycle: {
      reviewedFingerprint: value => value.trust.Fingerprint,
      icon(value) {
        assert.deepEqual(value, toolsDisclosure.trust);
        return doc.createElement('img');
      },
      renderTrustReport(value, options) {
        shown.push([value, options]);
        return doc.createElement('aside');
      }
    }
  };
  const steps = basePlan().plan.steps;
  const fetchImpl = async () => ({
    ok: true,
    json: async () =>
      basePlan({
        plan: {
          ...basePlan().plan,
          steps: [...steps.slice(0, 2), toolsStep, steps[2]],
          tools: toolsDisclosure
        }
      })
  });
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl
  });
  await flush();
  assert.deepEqual(
    card.querySelector('ol').children.map(step => step.dataset.step),
    ['base', 'lead', 'tools', 'songs']
  );
  const section = card.all().find(n => n.dataset?.baseSetupTools === 'install');
  assert.ok(section, 'the tools section is drawn');
  assert.ok(section.querySelector('.music-setup-tools__title').querySelector('img'));
  // The full trust report, in view: it runs on this computer. (The card may
  // draw the plan again once faces load; each drawing shows the same report.)
  assert.ok(shown.length >= 1);
  for (const call of shown)
    assert.deepEqual(call, [toolsDisclosure.trust, { summary: false, groupAdditions: true }]);
  assert.equal(
    section.querySelector('aside').parentElement,
    section,
    'the trust report stays visible'
  );
  const words = section.all().map(n => n.textContent);
  assert.ok(!words.includes('home_sheet_v1'));
  assert.ok(!words.includes('0.14.0'), 'the minimum plugin version is not an app requirement');
  assert.ok(words.includes(toolsDisclosure.about), 'it says it is not an audio plug-in');
  assert.ok(words.includes(toolsDisclosure.scope));
  for (const [label, value] of [
    ['Runs on', 'Mac with Apple silicon'],
    ['Publisher', 'Ori'],
    ['Source', 'https://github.com/johnjallday/reaper-plugin']
  ]) {
    const at = words.indexOf(label);
    assert.ok(at >= 0 && words[at + 1] === value, `${label} is ${value}`);
  }
  assert.deepEqual(
    section
      .all()
      .find(n => n.dataset?.toolsFacts === 'true')
      .children.map(c => c.textContent),
    ['Version 0.14.2', 'by johnjallday on GitHub', 'Reviewed release']
  );
});

// base-hires-assistant: the Base's assistant beside the lead, its hire after
// the tools, and the switch that leaves out exactly those.
const assistantPlan = () => {
  const steps = basePlan().plan.steps;
  return basePlan({
    plan: {
      ...basePlan().plan,
      steps: [
        ...steps.slice(0, 2),
        toolsStep,
        {
          kind: 'assistant',
          title: 'Hire REAPER Assistant',
          chip: 'claude-sonnet-5-5',
          optional: true
        },
        steps[2]
      ],
      now: {
        label: 'workspace',
        agents: [{ name: 'Demo Manager', role: 'Manager', lead: true }],
        folder: { name: 'Ori Music Demo', detail: 'Linked.', count: 8, noun: 'songs' }
      },
      after: {
        label: 'Base',
        agents: [
          { name: 'Demo Manager', role: 'Leads the Base', lead: true },
          {
            name: 'REAPER Assistant',
            role: 'Hired with the Base',
            new: true,
            agent_role: 'specialist',
            optional: true
          }
        ],
        folder: {
          name: 'Ori Music Demo',
          detail: 'Listed by name.',
          songs: true,
          count: 8,
          noun: 'songs'
        }
      },
      tools: toolsDisclosure,
      assistant: {
        name: 'REAPER Assistant',
        label: 'REAPER Assistant',
        agent_role: 'specialist',
        title: 'Hire REAPER Assistant with the Base',
        detail:
          'One REAPER Assistant for the Base. It joins the songs you put on the map from this Base, now and later. Turn that off any time in Team and settings.',
        off_title: 'No REAPER Assistant',
        off_detail: 'Nothing is approved and nobody is hired. The Base offers to add it later.'
      }
    }
  });
};

test('the assistant stands beside the lead with a switch; off leaves out only its hire and face', async () => {
  const doc = stubDocument();
  doc.defaultView = {
    PluginLifecycle: { renderTrustReport: () => doc.createElement('aside') },
    location: { assign() {} }
  };
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push([url.split('/').pop(), JSON.parse(options.body)]);
    return {
      ok: true,
      json: async () =>
        /\/(review|draw)$/.test(url)
          ? assistantPlan()
          : { title: '', lines: [], route: '/workspaces/ori-music-demo?mode=map' }
    };
  };
  const view = folderAgentReportView(reported({ home_first: true }));
  const card = renderFolderAgentReport(view, doc, { fetchImpl });
  await flush();
  const kinds = () => card.querySelector('ol').children.map(step => step.dataset.step);
  const afterNames = () =>
    card
      .all()
      .filter(n => n.className === 'folder-agent-card__place-tile is-to')
      .flatMap(tile =>
        tile
          .all()
          .filter(n => n.tagName === 'B')
          .map(n => n.textContent)
      );
  const row = () => card.all().find(n => n.dataset?.baseSetupAssistant);
  assert.deepEqual(kinds(), ['base', 'lead', 'tools', 'assistant', 'songs']);
  assert.deepEqual(afterNames(), ['Demo Manager', 'REAPER Assistant']);
  assert.equal(row().dataset.baseSetupAssistant, 'on');
  assert.equal(text(row(), 'b'), 'Hire REAPER Assistant with the Base');
  assert.match(text(row(), 'small'), /Turn that off any time in Team and settings/);

  // Off: the hire and the face leave the plan; the row says what that means.
  const toggle = card.querySelector('.music-setup-mate__switch');
  assert.equal(toggle.checked, true);
  toggle.checked = false;
  toggle.listeners.change();
  assert.deepEqual(kinds(), ['base', 'lead', 'tools', 'songs']);
  assert.deepEqual(afterNames(), ['Demo Manager']);
  assert.equal(row().dataset.baseSetupAssistant, 'off');
  assert.equal(text(row(), 'b'), 'No REAPER Assistant');
  assert.match(text(row(), 'small'), /Nothing is approved and nobody is hired/);
  await buttonOf(card, 'Set up Base').listeners.click();
  assert.deepEqual(calls.at(-1), [
    'confirm',
    { plan_digest: 'a'.repeat(64), without_assistant: true }
  ]);
});

test('the assistant row draws its face at the picture’s size, uncropped', () => {
  const css = readFileSync(new URL('../../css/home-command.css', import.meta.url), 'utf8');
  // The avatar sets its own size; the row's box alone would crop it.
  const rule = css.match(/\.music-setup-mate__face > \.agent-avatar \{([^}]*)\}/);
  assert.ok(rule, 'the row sizes the avatar itself');
  assert.match(rule[1], /--aa-size:\s*32px/);
});

test('with the switch on the press confirms only the digest', async () => {
  const doc = stubDocument();
  doc.defaultView = {
    PluginLifecycle: { renderTrustReport: () => doc.createElement('aside') },
    location: { assign() {} }
  };
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push([url.split('/').pop(), JSON.parse(options.body)]);
    return {
      ok: true,
      json: async () =>
        /\/(review|draw)$/.test(url)
          ? assistantPlan()
          : { title: '', lines: [], route: '/workspaces/ori-music-demo?mode=map' }
    };
  };
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl
  });
  await flush();
  await buttonOf(card, 'Set up Base').listeners.click();
  assert.deepEqual(calls.at(-1), ['confirm', { plan_digest: 'a'.repeat(64) }]);
});

test('tools the press cannot install are no step, and the card says why', async () => {
  const doc = stubDocument();
  doc.defaultView = {
    PluginLifecycle: {
      renderTrustReport() {
        throw new Error('nothing is disclosed for a step that does not run');
      }
    }
  };
  const why =
    'Ori REAPER Plugin runs only on Macs with Apple silicon, so set-up does not install it and REAPER Assistant is not hired.';
  const fetchImpl = async () => ({
    ok: true,
    json: async () =>
      basePlan({
        plan: { ...basePlan().plan, tools: { name: 'Ori REAPER Plugin', app: 'REAPER', why } }
      })
  });
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl
  });
  await flush();
  assert.deepEqual(
    card.querySelector('ol').children.map(step => step.dataset.step),
    ['base', 'lead', 'songs']
  );
  const section = card.all().find(n => n.dataset?.baseSetupTools === 'none');
  assert.equal(text(section, 'p'), why);
  assert.ok(buttonOf(card, 'Set up Base'));
});

test('the plan draws the change as the place picture: faces now and after, the folder as a song list', async () => {
  const doc = stubDocument();
  // The shared renderer, with catalogs loaded: a face says which source it drew.
  doc.defaultView = {
    AgentAvatar: {
      markup: input =>
        `face:${input.name}:${input.appearance?.mode || 'none'}:${input.appearance?.character?.catalog_id || ''}:${input.role || ''}`
    },
    RoleCatalog: { isLoaded: () => true, entry: () => null },
    CharacterCatalog: { get: id => ({ id }) }
  };
  const plan = basePlan({
    plan: {
      ...basePlan().plan,
      now: {
        label: 'workspace',
        agents: [
          {
            name: 'Demo Manager',
            role: 'Manager',
            lead: true,
            agent_role: 'orchestrator',
            appearance: { mode: 'character', character: { catalog_id: 'project-coordinator' } }
          }
        ],
        folder: {
          name: 'Ori Music Demo',
          detail: 'Linked. Agents here can open its files.',
          count: 8,
          noun: 'songs'
        }
      },
      after: {
        label: 'Base',
        // The same manager, now the lead, and a second required role still
        // hired (drawn new, with the generated face it is saved with).
        agents: [
          {
            name: 'Demo Manager',
            role: 'Leads the Base',
            lead: true,
            agent_role: 'orchestrator',
            appearance: { mode: 'character', character: { catalog_id: 'project-coordinator' } }
          },
          {
            name: 'Mix Engineer',
            role: 'New',
            new: true,
            agent_role: 'specialist'
          }
        ],
        folder: {
          name: 'Ori Music Demo',
          detail: 'Listed by name. Files are not opened.',
          songs: true,
          count: 8,
          noun: 'songs'
        }
      }
    }
  });
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl: async () => ({ ok: true, json: async () => plan })
  });
  await flush();
  const figure = card.querySelector('figure');
  assert.equal(figure.dataset.place, 'base');
  const tiles = card.querySelectorAll('.folder-agent-card__place-tile');
  assert.equal(tiles.length, 2);
  const people = tile =>
    tile
      .querySelectorAll('.folder-agent-card__place-person')
      .map(row => [row.children[0].innerHTML, row.className.includes('is-lead')]);
  // The saved manager wears its character on both sides and the lead mark
  // after; a new hire is drawn with the generated face it is saved with.
  assert.deepEqual(people(tiles[0]), [
    ['face:Demo Manager:character:project-coordinator:orchestrator', true]
  ]);
  assert.deepEqual(people(tiles[1]), [
    ['face:Demo Manager:character:project-coordinator:orchestrator', true],
    ['face:Mix Engineer:generated::specialist', false]
  ]);
  assert.equal(
    tiles[0].all().filter(n => n.className === 'folder-agent-card__place-dot').length,
    8
  );
  assert.equal(
    tiles[1].all().filter(n => n.className === 'folder-agent-card__place-dot is-lit').length,
    8
  );
  assert.ok(tiles[1].all().some(n => n.textContent === 'Listed by name. Files are not opened.'));
  assert.ok(tiles[1].all().some(n => n.textContent === 'After · Base'));
  assert.match(text(card, 'figcaption'), /led by Demo Manager/);
  // The picture sits above the steps the press runs.
  assert.ok(card.all().indexOf(figure) < card.all().indexOf(card.querySelector('ol')));
});

test('a folder whose Base exists: the drawn card only invites the review, which runs on the press', async () => {
  const doc = stubDocument();
  const calls = [];
  const fetchImpl = async (url, options) => {
    const decision = url.split('/').pop();
    calls.push([decision, JSON.parse(options.body)]);
    const payload =
      decision === 'draw'
        ? {
            title: 'Add this folder to your Music Production Base?',
            lines: ['Review adding Ori Music Demo to your existing Base.'],
            action: 'Review adding folder',
            existing: true
          }
        : {
            title: 'Add folder to existing Base',
            lines: ['/music/Ori Music Demo'],
            action: 'Add folder to existing Base',
            token: '0f2e4c1a-9b8d-4e7f-a6c5-1d2e3f4a5b6c'
          };
    return { ok: true, json: async () => payload };
  };
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl
  });
  await flush();
  assert.deepEqual(calls, [['draw', {}]], 'drawing the card asks for nothing that writes');
  assert.equal(text(card, 'h3'), 'Add this folder to your Music Production Base?');
  assert.equal(card.querySelector('figure'), null);
  await buttonOf(card, 'Review adding folder').listeners.click();
  assert.deepEqual(calls.at(-1), ['review', {}]);
  assert.equal(text(card, 'h3'), 'Add folder to existing Base');
  assert.ok(buttonOf(card, 'Add folder to existing Base'));
});

test('a refusal (a running ticket) stands in place of the button', async () => {
  const doc = stubDocument();
  const fetchImpl = async () => ({
    ok: false,
    json: async () => ({
      error: 'Finish or stop the running or waiting ticket before converting this workspace.'
    })
  });
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl
  });
  await flush();
  assert.match(text(card, '.folder-agent-card__error'), /running or waiting ticket/);
  assert.equal(buttonOf(card, 'Set up Base'), undefined);
  assert.deepEqual(buttonsOf(card).slice(0, 2), ['Review again', 'Not now']);
});

test('with no default model the card asks for one first, then shows the plan', async () => {
  const doc = stubDocument();
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push([url.split('/').pop(), body]);
    const payload = /\/(review|draw)$/.test(url)
      ? {
          title: 'Choose a model for your Base',
          lines: ["The Base's new manager runs on Ori's default model, and Ori has none yet."],
          models: [
            { provider: 'claude', model: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5 (claude)' },
            { provider: 'openai', model: 'gpt-x', label: 'gpt-x (openai)' }
          ],
          next: 'Nothing is installed and your workspace does not change in this step.',
          action: 'Use this model',
          digest: 'b'.repeat(64)
        }
      : basePlan({ notice: 'Default model saved: claude-sonnet-5-5 (claude).' });
    return { ok: true, json: async () => payload };
  };
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl,
    reviewModel: async model => {
      assert.equal(model.provider, 'claude');
      return true;
    }
  });
  await flush();
  assert.equal(text(card, 'h3'), 'Choose a model for your Base');
  const list = card.querySelector('select');
  assert.equal(list.dataset.homeChoiceModel, 'true');
  // Nothing can be confirmed until a model is picked.
  const use = buttonOf(card, 'Use this model');
  assert.equal(use.disabled, true);
  list.value = '0';
  list.listeners.change();
  assert.equal(use.disabled, false);
  await use.listeners.click();
  assert.deepEqual(calls, [
    ['draw', {}],
    ['confirm', { plan_digest: 'b'.repeat(64), provider: 'claude', model: 'claude-sonnet-5-5' }]
  ]);
  // The next review is the plan, with what the model step did said.
  assert.equal(text(card, 'h3'), 'Turn this workspace into your Music Production Base?');
  assert.equal(
    text(card, 'small.music-choice-ready') ?? text(card, '.music-choice-ready'),
    'Default model saved: claude-sonnet-5-5 (claude).'
  );
  assert.ok(buttonOf(card, 'Set up Base'));
});

test('with nothing set-up may choose it links to Settings and offers no confirmation', async () => {
  const doc = stubDocument();
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      title: 'Add a model first',
      lines: [
        "The Base's new manager needs a model, and none is set up.",
        'Your workspace has not changed.'
      ],
      settings: '/settings#system-model'
    })
  });
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl
  });
  await flush();
  const link = card.querySelectorAll('a').find(a => a.textContent === 'Open Settings');
  assert.equal(link.href, '/settings#system-model');
  assert.deepEqual(buttonsOf(card), ['Not now']);
});

test('Files shows the declared columns and warnings stay outside plugin details', () => {
  const doc = stubDocument();
  const plain = {
    dashboard: { fileTree: { columns: ['Tempo', 'Tracks'] } },
    mcpCommands: [],
    services: [],
    artifacts: [],
    scopes: [],
    unsupported: [],
    warnings: [],
    surfaces: [],
    capabilities: []
  };
  for (const warning of [false, true]) {
    const copy = doc.createElement('div');
    const report = doc.createElement('aside');
    const choice = {
      plugin_disclosure: {},
      source: 'https://github.com/example/music#sha=reviewed',
      version: '1.2.3'
    };
    renderHomeChoice(doc, copy, choice, {
      trustModel: () => ({ ...plain, warnings: warning ? ['Review access'] : [] }),
      renderTrustReport: (_, options) => {
        if (options.dashboardPreview) report.append(options.dashboardPreview);
        return report;
      }
    });
    assert.ok(copy.querySelector('table'));
    assert.ok(copy.all().some(n => n.textContent === 'Example song'));
    assert.deepEqual(
      copy.querySelectorAll('th').map(node => node.textContent),
      ['Name', 'Tempo', 'Tracks']
    );
    assert.deepEqual(
      copy.querySelectorAll('td').map(node => node.textContent),
      ['Example song', '92 BPM', '14']
    );
    assert.equal(text(copy, 'b'), 'Files');
    assert.equal(copy.querySelector('.music-preview-song'), null);
    assert.ok(
      copy
        .querySelector('details')
        .all()
        .some(n => n.textContent.includes(choice.source))
    );
    assert.equal(report.parentElement, warning ? copy : copy.querySelector('details'));
  }
  // A page that only reads projects does not get an example of sheet data.
  const copy = doc.createElement('div');
  const report = doc.createElement('aside');
  renderHomeChoice(
    doc,
    copy,
    { plugin_disclosure: {}, source: 'https://github.com/example/music', version: '1.3.0' },
    {
      trustModel: () => ({
        ...plain,
        dashboard: { ...plain.dashboard, label: 'Songs', reads: [{ id: 'home.projects' }] }
      }),
      renderTrustReport: (_, options) => {
        report.append(options.dashboardPreview);
        return report;
      }
    }
  );
  assert.ok(copy.querySelector('table'));
  assert.equal(text(copy, 'dt'), 'Projects');
  assert.equal(copy.querySelector('.music-preview-song'), null);
  assert.equal(report.parentElement, copy);
});

test('Songs shows its own read scope and Ori screens, or defers to the full report for new access', () => {
  const doc = stubDocument();
  const dashboard = {
    label: 'Songs',
    fileTree: { columns: ['Last saved', '<img>'] },
    reads: ['home.projects', 'home.sheet', 'home.labels', 'home.fill'].map(id => ({ id })),
    screens: ['home.project', 'home.project_list', 'home.fill'].map(id => ({ id }))
  };
  const draw = changes => {
    let preview;
    renderHomeChoice(
      doc,
      doc.createElement('div'),
      { plugin_disclosure: {} },
      {
        trustModel: () => ({ dashboard: { ...dashboard, ...changes } }),
        renderTrustReport: (_, options) => {
          preview = options.dashboardPreview;
          return doc.createElement('aside');
        }
      }
    );
    return preview;
  };
  const preview = draw({});
  assert.deepEqual(
    preview.querySelectorAll('.music-preview-heading').map(head => text(head, 'b')),
    ['Files', 'Songs']
  );
  assert.deepEqual(
    preview.querySelectorAll('th').map(node => node.textContent),
    ['Name', 'Last saved', '<img>']
  );
  assert.equal(preview.querySelector('img'), null);
  assert.match(text(preview.querySelector('.music-preview-song'), 'small'), /92 BPM/);
  const words = preview
    .all()
    .map(node => node.textContent)
    .join(' ');
  for (const term of [
    'priority',
    'connection status',
    'last saved time',
    'New columns',
    'tempo and track count',
    'folder name',
    'needs your help',
    'project you pick',
    'project list button',
    'prompt',
    'can’t make changes'
  ])
    assert.ok(words.includes(term), term);
  assert.equal(draw({ reads: [{ id: 'workspace.notes' }] }), null);
  assert.equal(draw({ screens: [{ id: 'home.future' }] }), null);
  const pageOnly = draw({ fileTree: null, screens: [], reads: [] });
  assert.equal(pageOnly.querySelector('table'), null);
  assert.equal(text(pageOnly, 'p'), 'Songs reads no workspace data.');
});

const reported = (overrides = {}) => ({
  workspace_id: 'ws-1',
  workspace_name: 'Ori Music Demo',
  route: '/workspaces/ori-music-demo',
  folder_name: 'Ori Music Demo',
  agent_name: 'Ori Music Demo Manager',
  state: 'reported',
  facts_line: '7 REAPER songs · 1 Logic Pro song · 2 folders with songs · 1 empty folder',
  stage_line: 'Set it up: creates your Music Production Home, installs REAPER tools',
  stage: 'home',
  candidates: [
    {
      id: 'search:x',
      name: 'Mix helper',
      source: 'search',
      marketplace: 'Skills',
      action: 'add',
      why: 'Ranked.'
    },
    {
      id: 'home:music_project_management',
      name: 'Music Production Home',
      required: true,
      action: 'install',
      detail: 'creates your Music Production Home'
    },
    {
      id: 'integration:ori_reaper',
      name: 'REAPER tools',
      required: true,
      action: 'already_here',
      detail: 'already here'
    }
  ],
  model_sentence:
    'No model is set up, so Ori Music Demo Manager could not look itself. This is what Ori found.',
  tools_sentence: 'Search for more tools needs a model',
  actions: ['set_up', 'keep', 'look_further'],
  // The lead could not look itself: the server names the look for that job.
  look_offer: {
    case: 'ask_lead',
    label: 'Ask Ori Music Demo Manager to look',
    line: 'Ori Music Demo Manager has not looked at this folder itself yet.'
  },
  plan: {
    digest: 'd1',
    runnable: false,
    unavailable: 'Joining a Home from a folder is not available yet.',
    lines: []
  },
  ...overrides
});

test('project holders open only a saved index, and Cancel restores focus without a hire', async () => {
  const doc = stubDocument();
  const calls = [];
  const view = folderAgentReportView(
    reported({
      project_holders: {
        report_key: 'saved-walk',
        rows: [{ index: 4, name: 'Projects', count: 7, kinds: '7 songs' }],
        more: 2
      }
    })
  );
  const card = renderFolderAgentReport(view, doc, {
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return {
        ok: true,
        json: async () => ({
          card: { choice_token: 'child', folder_name: 'Projects', brief: 'Explore' }
        })
      };
    }
  });
  const holders = card.querySelector('.folder-agent-card__project-holders');
  const open = holders.querySelector('button');
  await open.listeners.click();
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/project-holder$/);
  assert.deepEqual(calls[0].body, { report_key: 'saved-walk', folder_index: 4 });
  assert.equal(
    holders.querySelector('.folder-agent-card__title').textContent,
    'Hire an agent for Projects'
  );
  const cancel = holders.querySelectorAll('button').find(node => node.textContent === 'Cancel');
  let focused = false;
  open.focus = () => {
    focused = true;
  };
  cancel.listeners.click();
  assert.equal(focused, true);
  assert.equal(holders.querySelector('.folder-agent-card__title'), null);
  assert.equal(calls.length, 1);
});

test('workspace project-holder entry announces a build only after an accepted hire', async () => {
  for (const accepted of [false, true]) {
    const doc = stubDocument();
    const events = [];
    doc.defaultView = {
      CustomEvent: class {
        constructor(type, init) {
          this.type = type;
          this.detail = init.detail;
        }
      },
      dispatchEvent: event => events.push(event)
    };
    const view = folderAgentReportView(
      reported({
        project_holders: {
          report_key: 'walk',
          rows: [{ index: 0, name: 'Projects', count: 1, kinds: '1 song' }]
        }
      })
    );
    const card = renderFolderAgentReport(view, doc, {
      fetchImpl: async url => ({
        ok: !url.endsWith('/start') || accepted,
        status: accepted ? 201 : 400,
        json: async () =>
          url.endsWith('/project-holder')
            ? { card: { choice_token: 'child', folder_name: 'Projects', brief: 'Explore' } }
            : url.endsWith('/start') && !accepted
              ? { error: 'Not hired' }
              : { folder_agent: reported({ workspace_id: 'child' }) }
      })
    });
    const holders = card.querySelector('.folder-agent-card__project-holders');
    await holders.querySelector('button').listeners.click();
    assert.equal(events.length, 0, 'choice/review is not acceptance');
    await holders.querySelector('.folder-agent-card__start').listeners.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(events.length, accepted ? 1 : 0);
    if (accepted) assert.deepEqual(events[0].detail, { workspaceID: 'child', built: true });
  }
});

test('Documents offers an unticked optional step and reuses stored protection without a scan', async () => {
  const doc = stubDocument();
  const calls = [];
  const view = folderAgentReportView(
    reported({
      root_policy: 'documents_inbox',
      policy_note: 'Documents stays a folder with its agent.',
      plan: {
        digest: 'documents',
        runnable: false,
        selected: [],
        steps: [
          {
            handle: 'file-curator',
            name: 'Filing',
            title: 'Organize loose files in Documents (you approve every move)',
            kind: 'file_curator',
            chosen: false
          }
        ],
        lines: [],
        unavailable: 'Nothing is selected to set up.'
      }
    })
  );
  const card = renderFolderAgentReport(view, doc, {
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return {
        ok: true,
        json: async () => ({
          protection: {
            state: 'not_covered',
            sentence: 'Not in any backup Ori observes',
            route: '/?backup=show',
            route_label: 'Check protection'
          }
        })
      };
    }
  });
  await new Promise(resolve => setImmediate(resolve));
  const box = card.querySelector('input');
  assert.ok(box, 'optional step remains selectable even when no step runs by default');
  assert.equal(Boolean(box.checked), false);
  // The stub selector only supports classes/tags; inspect the action list.
  const start = card
    .querySelectorAll('button')
    .find(node => node.dataset.folderAgentAction === 'set_up');
  assert.ok(start);
  assert.equal(start.disabled, true);
  assert.equal(
    card.querySelector('.folder-agent-card__protection').children[0].textContent,
    'Not in any backup Ori observes'
  );
  assert.equal(card.querySelector('.folder-agent-card__protection-link').href, '/?backup=show');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/protection$/);
  assert.equal(calls[0].options?.method, undefined);
});

test('known-folder purpose and brief are text, editable, and separate from the hire note', () => {
  const doc = stubDocument();
  const view = folderAgentCardView({
    choice_token: 'known',
    folder_name: 'Desktop',
    purpose: 'Desktop is a workbench. You approve every move.',
    brief: 'Keep the Desktop clear',
    note: 'Nothing is built until you hire.',
    hire: { agent_name: 'Desktop Manager', mandate: 'Keep the Desktop clear' }
  });
  let started;
  const card = renderFolderAgentCard(view, doc, {
    onStart: brief => {
      started = brief;
    }
  });
  assert.equal(text(card, '.folder-agent-card__purpose'), view.purpose);
  assert.equal(text(card, '.folder-agent-card__note'), view.note);
  const input = card.querySelector('.folder-agent-card__brief');
  assert.equal(input.value, 'Keep the Desktop clear');
  input.value = 'My edited purpose';
  const button = card.querySelector('.folder-agent-card__start');
  assert.equal(button.type, 'button');
  button.listeners.click();
  assert.equal(started, 'My edited purpose');
});

test('the card before Start reads the server card and refuses one without a token', () => {
  assert.equal(folderAgentCardView({ folder_name: 'x' }), null);
  const view = folderAgentCardView({
    choice_token: 'fa-1',
    folder_name: 'Ori Music Demo',
    title: 'Hire an agent for Ori Music Demo',
    field: 'What should it do?',
    brief: "Find out what's here and set it up",
    brief_max: 300,
    action: 'Hire & build',
    note: 'Nothing is built until you hire.',
    hire: {
      agent_name: 'Ori Music Demo Manager',
      mandate: '',
      provider: 'claude',
      model: 'claude-sonnet-5-5',
      models: [
        { provider: 'claude', model: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5 (claude)' },
        { provider: 'openai', model: 'gpt-x', label: 'gpt-x (openai)' }
      ],
      agents: [{ name: 'Atlas', model: 'claude-sonnet-5-5' }],
      name_max: 60
    }
  });
  assert.deepEqual(plain(view), {
    token: 'fa-1',
    folder: 'Ori Music Demo',
    title: 'Hire an agent for Ori Music Demo',
    purpose: '',
    field: 'What should it do?',
    brief: "Find out what's here and set it up",
    max: 300,
    action: 'Hire & build',
    actionExisting: 'Assign & build',
    note: 'Nothing is built until you hire.',
    hire: {
      name: 'Ori Music Demo Manager',
      nameMax: 60,
      character: '',
      mandate: '',
      provider: 'claude',
      model: 'claude-sonnet-5-5',
      models: [
        { provider: 'claude', model: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5 (claude)' },
        { provider: 'openai', model: 'gpt-x', label: 'gpt-x (openai)' }
      ],
      // A default model is set: nothing is asked.
      askModel: false,
      agents: [{ name: 'Atlas', model: 'claude-sonnet-5-5', runs: '' }],
      existing: '',
      mode: 'new'
    },
    // No hand-off write line on a card that is not a hand-off.
    write: null
  });
  const doc = stubDocument();
  let started = null;
  const card = renderFolderAgentCard(view, doc, {
    onStart: (brief, _button, hire) => (started = { brief, hire })
  });
  assert.equal(text(card, '.folder-agent-card__title'), 'Hire an agent for Ori Music Demo');
  assert.equal(text(card, '.folder-agent-card__start'), 'Hire & build');
  assert.equal(text(card, '.folder-agent-card__who-title'), 'Hire');
  const input = card.querySelector('.folder-agent-card__brief');
  assert.equal(input.maxLength, 300);
  input.value = 'Mix this song';
  // A new agent by default: rename it, pick another model, give it a role.
  const name = card.querySelector('.folder-agent-card__who-name');
  assert.equal(name.value, 'Ori Music Demo Manager');
  const atlas = card
    .querySelectorAll('.folder-agent-card__who-agent-radio')
    .find(radio => radio.value === 'Atlas');
  assert.equal(atlas.checked, false);
  name.value = 'Song Keeper';
  name.listeners.input();
  const model = card.querySelector('.folder-agent-card__who-model');
  model.value = 'openai\u0000gpt-x';
  model.listeners.change();
  const role = card.querySelector('.folder-agent-card__who-role');
  role.value = 'Keep my songs moving';
  role.listeners.input();
  card.querySelector('.folder-agent-card__start').listeners.click();
  assert.deepEqual(plain(started), {
    brief: 'Mix this song',
    hire: {
      name: 'Song Keeper',
      mandate: 'Keep my songs moving',
      character: '',
      provider: 'openai',
      model: 'gpt-x'
    }
  });
  // One of your agents instead: only its name is sent.
  atlas.checked = true;
  atlas.listeners.change();
  // The new agent's row is dimmed, not disabled, so typing in it chooses it again.
  assert.equal(card.querySelector('.folder-agent-card__who-new').dataset.selected, 'false');
  assert.equal(name.disabled, false);
  assert.equal(atlas.checked, true);
  card.querySelector('.folder-agent-card__start').listeners.click();
  assert.deepEqual(plain(started.hire), { existing: 'Atlas' });
  assert.equal(text(card, '.folder-agent-card__start'), 'Assign & build');
  name.listeners.input();
  assert.equal(text(card, '.folder-agent-card__start'), 'Hire & build');
});

test('a saved manager is preselected, and no model still lets the agent be hired', () => {
  const view = folderAgentCardView({
    choice_token: 'fa-2',
    folder_name: 'Songs',
    hire: {
      agent_name: 'Songs Manager',
      models: [],
      agents: [{ name: 'Songs Manager' }],
      existing: 'Songs Manager'
    }
  });
  assert.equal(view.hire.mode, 'existing');
  assert.deepEqual(plain(folderAgentHireChoice(view.hire)), { existing: 'Songs Manager' });
  const card = renderFolderAgentCard(view, stubDocument(), {});
  assert.equal(card.querySelector('.folder-agent-card__who-model'), null);
  assert.match(text(card, '.folder-agent-card__who-note'), /No model is set up yet/);
  view.hire.mode = 'new';
  assert.deepEqual(plain(folderAgentHireChoice(view.hire)), {
    name: 'Songs Manager',
    mandate: '',
    character: ''
  });

  // Models but no system model: "No model yet" is preselected.
  const unset = folderAgentCardView({
    choice_token: 'fa-3',
    folder_name: 'Songs',
    hire: { models: [{ provider: 'claude_code', model: 'sonnet', label: 'sonnet (claude_code)' }] }
  });
  const picker = renderFolderAgentCard(unset, stubDocument(), {}).querySelector(
    '.folder-agent-card__who-model'
  );
  assert.equal(picker.children[0].textContent, 'No model yet');
  assert.equal(unset.hire.model, '');
  assert.equal(folderAgentHireChoice(unset.hire).model, undefined);
});

test('with no default model the hire asks for one and Hire & build waits for it', async () => {
  const view = folderAgentCardView({
    choice_token: 'fa-ask',
    folder_name: 'Ori Music Demo',
    hire: {
      agent_name: 'Ori Music Demo Manager',
      ask_model: true,
      models: [
        { provider: 'claude', model: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5 (claude)' },
        { provider: 'openai', model: 'gpt-x', label: 'gpt-x (openai)' }
      ],
      agents: [{ name: 'Atlas', model: 'claude-sonnet-5-5' }]
    }
  });
  assert.equal(view.hire.askModel, true);
  assert.equal(folderAgentHireReady(view.hire), false);
  const started = [];
  let accepted = false;
  const card = renderFolderAgentCard(view, stubDocument(), {
    reviewModel: async choice => {
      assert.equal(choice.provider, 'claude');
      return accepted;
    },
    onStart: (brief, button, hire) => started.push(plain(hire))
  });
  const start = card.querySelector('.folder-agent-card__start');
  const list = card.querySelector('.folder-agent-card__who-model');
  const chip = list.parentElement;
  const chipText = () => card.querySelector('.folder-agent-card__who-chip-text').textContent;
  // The chip asks, its first entry cannot be sent, and the note says the
  // choice becomes Ori's default.
  assert.equal(chipText(), 'Choose a model');
  assert.equal(chip.dataset.modelState, 'ask');
  assert.equal(list.children[0].textContent, 'Choose a model');
  assert.equal(list.children[0].disabled, true);
  assert.match(
    text(card, '.folder-agent-card__who-note'),
    /^Ori has no default model yet\. The one you choose here becomes Ori's default too\./
  );
  assert.equal(start.disabled, true);
  start.listeners.click();
  assert.deepEqual(started, []);

  // Chosen: the chip shows it and the hire goes through with it.
  list.value = ['claude', 'claude-sonnet-5-5'].join(String.fromCharCode(0));
  list.listeners.change();
  assert.equal(chipText(), 'claude-sonnet-5-5 (claude)');
  assert.equal(chip.dataset.modelState, 'chosen');
  assert.equal(start.disabled, false);
  await start.listeners.click();
  assert.deepEqual(started, []);
  accepted = true;
  await start.listeners.click();
  assert.deepEqual(started.at(-1), {
    name: 'Ori Music Demo Manager',
    mandate: '',
    character: '',
    provider: 'claude',
    model: 'claude-sonnet-5-5'
  });

  // One of your own agents keeps its model: nothing is asked.
  const fresh = folderAgentCardView({
    choice_token: 'fa-ask-2',
    folder_name: 'Ori Music Demo',
    hire: {
      ask_model: true,
      models: [{ provider: 'claude', model: 'claude-sonnet-5-5', label: 'sonnet' }],
      agents: [{ name: 'Atlas' }]
    }
  });
  const second = renderFolderAgentCard(fresh, stubDocument(), {});
  assert.equal(second.querySelector('.folder-agent-card__start').disabled, true);
  const atlas = second
    .querySelectorAll('.folder-agent-card__who-agent-radio')
    .find(radio => radio.value === 'Atlas');
  atlas.checked = true;
  atlas.listeners.change();
  assert.equal(second.querySelector('.folder-agent-card__start').disabled, false);
  assert.deepEqual(plain(folderAgentHireChoice(fresh.hire)), { existing: 'Atlas' });
});

test('with nothing to choose the hire goes ahead and says where a model is added', () => {
  const view = folderAgentCardView({
    choice_token: 'fa-none',
    folder_name: 'Songs',
    hire: { agent_name: 'Songs Manager', ask_model: true, models: [], agents: [] }
  });
  // No models: nothing is asked, whatever the server said.
  assert.equal(view.hire.askModel, false);
  const card = renderFolderAgentCard(view, stubDocument(), {});
  assert.equal(card.querySelector('.folder-agent-card__start').disabled, false);
  const note = card.querySelector('.folder-agent-card__who-note');
  assert.equal(note.dataset.folderAgentHireModelNote, 'none');
  assert.equal(
    note.textContent,
    'No model is set up yet. Ori still lists the folder, but the agent cannot look at it itself until it has one. '
  );
  const settings = card.querySelector('.folder-agent-card__who-settings');
  assert.equal(settings.textContent, 'Add one in Settings');
  assert.equal(settings.href, '/settings#system-model');
});

// A window with just what the hire section reads to draw a face: the shared
// renderer (recording what it is asked to draw), the role catalog that shapes
// the ring and emblem, and the character catalog.
function faceWindow({ rolesLoaded = true } = {}) {
  const roles = { loaded: rolesLoaded, resolve: null };
  const ready = new Promise(resolve => {
    roles.resolve = resolve;
  });
  const characters = { listeners: [], loads: 0, stopped: 0, byId: {} };
  const win = {
    drawn: [],
    roles,
    characters,
    AgentAvatar: {
      markup(input, options) {
        win.drawn.push({ input: plain(input), options: plain(options) });
        return `<span data-face="${input.name}"></span>`;
      }
    },
    RoleCatalog: {
      isLoaded: () => roles.loaded,
      entry: slug =>
        slug === 'orchestrator' ? { accent_color: '#2c7a4b', emblem: 'compass' } : null,
      ready: () => ready
    },
    CharacterCatalog: {
      get: id => characters.byId[id] || null,
      load: () => (characters.loads += 1),
      onChange(fn) {
        characters.listeners.push(fn);
        return () => (characters.stopped += 1);
      }
    }
  };
  return win;
}
const lastFace = win => win.drawn.at(-1);
const faceOf = card => card.querySelector('.folder-agent-card__who-face');
const hireCardView = (hire = {}) =>
  folderAgentCardView({
    choice_token: 'fa-9',
    folder_name: 'Downloads',
    hire: { agent_name: 'Downloads Manager', models: [], agents: [], ...hire }
  });
const hireCard = (win, hire) => renderFolderAgentCard(hireCardView(hire), stubDocument(), { win });

test('the hire card leads with the face the Agents page will draw for the agent it creates', () => {
  const win = faceWindow();
  const card = hireCard(win, {
    models: [
      { provider: 'claude', model: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5 (claude)' }
    ],
    provider: 'claude',
    model: 'claude-sonnet-5-5'
  });
  const row = card.querySelector('.folder-agent-card__who-new');
  assert.equal(row.children[0].className, 'folder-agent-card__who-face');
  assert.equal(row.children[1].className, 'folder-agent-card__who-main');
  // The name, then the model as a chip under it.
  const [name, chip] = row.children[1].children;
  assert.equal(name.value, 'Downloads Manager');
  // Its text is the model picked; the native list sits over it.
  assert.equal(chip.className, 'folder-agent-card__who-chip');
  const [chipText, list] = chip.children;
  assert.equal(chipText.textContent, 'claude-sonnet-5-5 (claude)');
  assert.equal(chipText.attributes['aria-hidden'], 'true');
  assert.equal(list.className, 'folder-agent-card__who-model');
  assert.equal(list.attributes['aria-label'], 'Model');
  assert.equal(faceOf(card).innerHTML, '<span data-face="Downloads Manager"></span>');
  // Name, source, role and the role's ring and emblem: what agents-roster.js
  // passes for an agent hired as an orchestrator. A name alone draws another face.
  assert.deepEqual(lastFace(win), {
    input: {
      name: 'Downloads Manager',
      source: 'user',
      role: 'orchestrator',
      roleAccent: '#2c7a4b',
      roleEmblem: 'compass',
      appearance: { mode: 'generated', generated: {} }
    },
    options: { size: 48, className: 'folder-agent-card__who-avatar' }
  });
  assert.equal(win.characters.loads, 1);
});

test('the face follows the name as it is typed, and is neutral without one', () => {
  const win = faceWindow();
  const card = hireCard(win);
  const name = card.querySelector('.folder-agent-card__who-name');
  const typed = value => {
    name.value = value;
    name.listeners.input();
    return lastFace(win).input;
  };
  // The server saves a run of spaces as one, so the face is drawn from that.
  assert.equal(typed('Song   Keeper').name, 'Song Keeper');
  assert.deepEqual(typed(''), { name: '' });
  assert.deepEqual(typed('   '), { name: '' });
  assert.equal(typed('Atlas').name, 'Atlas');
  assert.equal(faceOf(card).innerHTML, '<span data-face="Atlas"></span>');
});

test('the face is neutral until the role catalog arrives, never a wrong one', async () => {
  const win = faceWindow({ rolesLoaded: false });
  const card = hireCard(win);
  assert.deepEqual(lastFace(win).input, { name: '' });
  win.roles.loaded = true;
  win.roles.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(lastFace(win).input.name, 'Downloads Manager');
  assert.equal(lastFace(win).input.roleEmblem, 'compass');
  assert.equal(faceOf(card).innerHTML, '<span data-face="Downloads Manager"></span>');
  // A page with no role catalog at all draws the neutral face too.
  const bare = faceWindow();
  delete bare.RoleCatalog;
  hireCard(bare);
  assert.deepEqual(lastFace(bare).input, { name: '' });
});

test('a character catalog change redraws the face, and a card that left the page stops listening', () => {
  const win = faceWindow();
  const card = hireCard(win);
  const drawn = win.drawn.length;
  win.characters.listeners[0]();
  assert.equal(win.drawn.length, drawn + 1);
  card.querySelector('.folder-agent-card__who').isConnected = false;
  win.characters.listeners[0]();
  assert.equal(win.drawn.length, drawn + 1);
  assert.equal(win.characters.stopped, 1);
});

test('without the shared renderer the face is the first letter of the name', () => {
  const card = hireCard(null);
  assert.equal(faceOf(card).textContent, 'D');
  const name = card.querySelector('.folder-agent-card__who-name');
  name.value = '';
  name.listeners.input();
  assert.equal(faceOf(card).textContent, '?');
});

test('a suggested character arrives late, follows the name, and can fall back to generated', () => {
  const win = faceWindow();
  const card = hireCard(win, { character: 'operations-keeper' });
  assert.equal(lastFace(win).input.appearance.mode, 'generated');
  win.characters.byId['operations-keeper'] = { id: 'operations-keeper' };
  win.characters.listeners[0]();
  assert.equal(lastFace(win).input.appearance.mode, 'character');
  assert.equal(lastFace(win).input.character.id, 'operations-keeper');
  const name = card.querySelector('.folder-agent-card__who-name');
  name.value = 'My Keeper';
  name.listeners.input();
  assert.equal(lastFace(win).input.name, 'My Keeper');
  assert.equal(lastFace(win).input.roleEmblem, 'compass');
  name.value = '';
  name.listeners.input();
  assert.deepEqual(lastFace(win).input, { name: '' });
  const generated = faceWindow();
  generated.characters.byId['operations-keeper'] = { id: 'operations-keeper' };
  hireCard(generated, { character: '' });
  assert.equal(lastFace(generated).input.appearance.mode, 'generated');
});

for (const answer of [
  { action: 'choose', catalogId: 'research-archivist' },
  { action: 'skip' },
  { action: 'cancel' }
]) {
  test(`the face picker ${answer.action} keeps the one-request hire choice`, async () => {
    const win = faceWindow();
    const doc = stubDocument();
    const added = [],
      removed = [];
    doc.addEventListener = (...args) => added.push(args);
    doc.removeEventListener = (...args) => removed.push(args);
    let opened;
    win.CharacterPicker = {
      open: async options => {
        opened = options;
        return answer;
      }
    };
    const view = hireCardView({
      character: 'operations-keeper',
      agents: [{ name: 'Saved' }],
      existing: 'Saved'
    });
    const card = renderFolderAgentCard(view, doc, {
      win,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          agents: [
            {
              name: 'Worn',
              appearance: { mode: 'character', character: { catalog_id: 'operations-keeper' } }
            },
            {
              name: 'Inactive',
              appearance: { mode: 'generated', character: { catalog_id: 'research-archivist' } }
            }
          ]
        })
      })
    });
    const button = faceOf(card);
    assert.equal(button.tagName, 'BUTTON');
    assert.equal(button.attributes['aria-label'], 'Change face');
    let stopped = false;
    button.listeners.click({
      stopPropagation: () => {
        stopped = true;
      }
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(stopped, true);
    assert.equal(opened.selectedId, 'operations-keeper');
    assert.deepEqual(plain(opened.taken), ['operations-keeper']);
    assert.equal(opened.role, 'orchestrator');
    assert.equal(opened.trigger, button);
    assert.equal(opened.showSkip, true);
    assert.equal(added[0][0], 'focusin');
    assert.equal(added[0][2], true);
    assert.deepEqual(removed, added);
    let intercepted = false;
    added[0][1]({
      target: { closest: () => true },
      stopImmediatePropagation: () => {
        intercepted = true;
      }
    });
    assert.equal(intercepted, true);
    if (answer.action === 'cancel') {
      assert.equal(view.hire.mode, 'existing');
      assert.equal(view.hire.character, 'operations-keeper');
      assert.deepEqual(plain(folderAgentHireChoice(view.hire)), { existing: 'Saved' });
    } else {
      assert.equal(view.hire.mode, 'new');
      assert.equal(folderAgentHireChoice(view.hire).character, answer.catalogId || '');
      assert.equal(text(card, '.folder-agent-card__start'), 'Hire & build');
    }
  });
}

test('the picker fetches taken faces even with no reusable agents; missing picker is not a button', async () => {
  const win = faceWindow();
  let calls = 0;
  let opened;
  win.CharacterPicker = {
    open: async options => {
      opened = options;
      return { action: 'cancel' };
    }
  };
  const card = renderFolderAgentCard(hireCardView(), stubDocument(), {
    win,
    fetchImpl: async () => {
      calls++;
      return { ok: true, json: async () => [] };
    }
  });
  faceOf(card).listeners.click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(calls, 1);
  assert.deepEqual(plain(opened.taken), []);
  assert.equal(faceOf(hireCard(null)).tagName, 'SPAN');
});

test('a refused character redraws the typed hire and the server message', () => {
  const view = hireCardView({
    character: 'unavailable',
    agent_name: 'My typed name',
    mandate: 'My typed role'
  });
  const card = renderFolderAgentCard(view, stubDocument(), {
    error: 'That face is not available here. Choose another.'
  });
  assert.equal(card.querySelector('.folder-agent-card__who-name').value, 'My typed name');
  assert.equal(card.querySelector('.folder-agent-card__who-role').value, 'My typed role');
  assert.equal(folderAgentHireChoice(view.hire).character, 'unavailable');
  assert.equal(
    text(card, '.folder-agent-card__error'),
    'That face is not available here. Choose another.'
  );
});

test('Role waits behind Customize, closed unless it already holds text', () => {
  const closed = hireCard(null);
  const details = closed.querySelector('.folder-agent-card__who-customize');
  assert.equal(details.open, false);
  assert.equal(text(closed, '.folder-agent-card__who-customize-toggle'), 'Customize');
  const role = details.querySelector('.folder-agent-card__who-role');
  assert.equal(role.placeholder, 'Same as what it should do');
  assert.equal(role.maxLength, 300);
  const filled = hireCard(null, { mandate: 'Keep my downloads tidy' });
  assert.equal(filled.querySelector('.folder-agent-card__who-customize').open, true);
  assert.equal(
    filled.querySelector('.folder-agent-card__who-role').value,
    'Keep my downloads tidy'
  );
});

test('Customize stays closed for a role identical to the brief and offers the same face chooser', async () => {
  const view = hireCardView({ mandate: 'Keep this tidy' });
  view.brief = 'Keep this tidy';
  const win = faceWindow();
  let options;
  win.CharacterPicker = {
    open: async value => {
      options = value;
      return { action: 'skip' };
    }
  };
  const card = renderFolderAgentCard(view, stubDocument(), { win });
  const details = card.querySelector('.folder-agent-card__who-customize');
  assert.equal(details.open, false);
  const button = details.querySelector('.folder-agent-card__who-change-face');
  assert.equal(button.textContent, 'Change face');
  button.listeners.click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(options.trigger, button);
  assert.equal(view.hire.character, '');
});

test('an existing manager opens reuse and includes its runs in visible and accessible copy', () => {
  const name = 'Albums Manager with a long name';
  const view = hireCardView({
    agents: [{ name, model: 'claude-sonnet-5-5', runs: 'Albums and 2 more' }],
    existing: name
  });
  const card = renderFolderAgentCard(view, stubDocument());
  assert.equal(card.querySelector('.folder-agent-card__who-reuse').open, true);
  assert.equal(text(card, '.folder-agent-card__who-heading'), `Using ${name}`);
  const radio = card.querySelector('.folder-agent-card__who-agent-radio');
  assert.equal(
    radio.attributes['aria-label'],
    `${name}, claude-sonnet-5-5, runs Albums and 2 more`
  );
  assert.equal(text(card, '.folder-agent-card__who-agent-runs'), 'runs Albums and 2 more');
  assert.equal(card.querySelector('.folder-agent-card__who-agent').attributes.title, name);
});

test('the hire card clamps agent names to two lines and separates keyboard focus from selection', () => {
  const css = readFileSync(new URL('../../css/home-command.css', import.meta.url), 'utf8');
  assert.match(css, /\.folder-agent-card__who-agent-name\s*\{[^}]*-webkit-line-clamp: 2;/);
  assert.match(
    css,
    /\.folder-agent-card__who-chip:has\(:focus-visible\):not\(\[data-pointer-focus="true"\]\)\s*\{[^}]*outline: 2px solid var\(--hc-ink/
  );
  assert.doesNotMatch(css, /\.folder-agent-card__who-chip:focus-within/);
});

test('the model chip lists the same models, and what it picks is what Start sends', () => {
  const view = hireCardView({
    models: [
      { provider: 'claude', model: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5 (claude)' },
      { provider: 'openai', model: 'gpt-x', label: 'gpt-x (openai)' }
    ]
  });
  const card = renderFolderAgentCard(view, stubDocument(), {});
  const chip = card.querySelector('.folder-agent-card__who-model');
  // No system model: "No model yet" leads, so a hire without one stays possible.
  assert.deepEqual(
    chip.children.map(option => option.textContent),
    ['No model yet', 'claude-sonnet-5-5 (claude)', 'gpt-x (openai)']
  );
  assert.equal(folderAgentHireChoice(view.hire).model, undefined);
  const chipText = () => card.querySelector('.folder-agent-card__who-chip-text').textContent;
  assert.equal(chipText(), 'No model yet');
  const container = chip.parentElement;
  chip.listeners.pointerdown();
  assert.equal(container.dataset.pointerFocus, 'true');
  chip.listeners.keydown();
  assert.equal(container.dataset.pointerFocus, undefined);
  chip.listeners.pointerdown();
  chip.listeners.blur();
  assert.equal(container.dataset.pointerFocus, undefined);
  chip.value = ['openai', 'gpt-x'].join(String.fromCharCode(0));
  chip.listeners.change();
  assert.equal(chipText(), 'gpt-x (openai)');
  assert.deepEqual(plain(folderAgentHireChoice(view.hire)), {
    name: 'Downloads Manager',
    mandate: '',
    character: '',
    provider: 'openai',
    model: 'gpt-x'
  });
});

// The owner's own agents, as the hire payload names them (name and model only).
const SAVED = [{ name: 'Atlas', model: 'claude-sonnet-5-5' }, { name: 'Beta' }, { name: 'Cato' }];
const agentItems = card => card.querySelectorAll('.folder-agent-card__who-agent');
const agentRadio = (card, name) =>
  card.querySelectorAll('.folder-agent-card__who-agent-radio').find(radio => radio.value === name);
const agentItem = (card, name) =>
  agentItems(card).find(item => text(item, '.folder-agent-card__who-agent-name') === name);
const pick = (card, name) => {
  const radio = agentRadio(card, name);
  radio.checked = true;
  radio.listeners.change();
};
// What the card marks as chosen: the new agent's row or one agent's face.
const chosen = card =>
  [...card.querySelectorAll('.folder-agent-card__who-new'), ...agentItems(card)].filter(
    node => node.dataset.selected === 'true'
  );
const listOf = agents => async () => ({ ok: true, json: async () => ({ agents }) });
// settle lets an answer land and its redraw run, and lets "nothing happened" be
// asserted. It was 25 ms and failed twice on a saturated machine (the whole suite
// runs in parallel), so it leaves a wider margin; a wait for something that must
// happen uses untilTrue, defined further down.
const settle = () => new Promise(resolve => setTimeout(resolve, 100));
const agentDraws = win => win.drawn.filter(draw => draw.options.size === 40);

test('your agents are folded under a counted summary, with the same radio group', () => {
  const win = faceWindow();
  const card = renderFolderAgentCard(hireCardView({ agents: SAVED }), stubDocument(), {
    win,
    fetchImpl: listOf([])
  });
  const heading = card.querySelector('.folder-agent-card__who-heading');
  assert.equal(heading.textContent, 'Use one of your agents (3)');
  const reuse = card.querySelector('.folder-agent-card__who-reuse');
  assert.equal(reuse.tagName, 'DETAILS');
  assert.equal(reuse.open, false);
  assert.equal(heading.tagName, 'SUMMARY');
  pick(card, 'Beta');
  assert.equal(heading.textContent, 'Using Beta');
  assert.equal(reuse.open, false, 'a folded summary still names the choice');
  card.querySelector('.folder-agent-card__who-name').listeners.input();
  assert.equal(heading.textContent, 'Use one of your agents (3)');
  const row = card.querySelector('.folder-agent-card__who-agents');
  assert.equal(row.attributes.role, 'radiogroup');
  assert.equal(row.attributes['aria-labelledby'], heading.id);
  assert.deepEqual(
    agentItems(card).map(item => text(item, '.folder-agent-card__who-agent-name')),
    ['Atlas', 'Beta', 'Cato']
  );
  // The name is under the face; the title carries it when the name is cut short.
  assert.equal(agentItem(card, 'Atlas').attributes.title, 'Atlas');
  // Each choice is announced with the agent's name and model.
  assert.equal(agentRadio(card, 'Atlas').attributes['aria-label'], 'Atlas, claude-sonnet-5-5');
  assert.equal(agentRadio(card, 'Beta').attributes['aria-label'], 'Beta');
  const radios = card.querySelectorAll('.folder-agent-card__who-agent-radio');
  assert.equal(new Set(radios.map(radio => radio.name)).size, 1);
  assert.ok(radios.every(radio => radio.type === 'radio'));
  assert.equal(card.querySelectorAll('select').length, 0);
  // About 40px, through the shared renderer, in the agent-sized class.
  assert.equal(agentDraws(win).length, 3);
  assert.equal(
    agentDraws(win)[0].options.className,
    'folder-agent-card__who-avatar folder-agent-card__who-avatar--agent'
  );
});

test('with no agents of your own there is no row, but faces are fetched for the picker', async () => {
  let asked = 0;
  const card = renderFolderAgentCard(hireCardView(), stubDocument(), {
    win: faceWindow(),
    fetchImpl: async () => {
      asked += 1;
      return { ok: true, json: async () => ({ agents: [] }) };
    }
  });
  assert.equal(card.querySelector('.folder-agent-card__who-reuse'), null);
  assert.equal(card.querySelector('.folder-agent-card__who-heading'), null);
  assert.equal(card.querySelector('.folder-agent-card__who-agents'), null);
  await settle();
  assert.equal(asked, 1);
});

test('each agent shows its real face once the list answers, and a fallback face until then', async () => {
  const win = faceWindow();
  win.characters.byId.fox = { id: 'fox', assets: { portrait: '/characters/fox.png' } };
  const records = [
    {
      name: 'Atlas',
      source: 'user',
      role: 'orchestrator',
      appearance: { mode: 'character', character: { catalog_id: 'fox' } }
    },
    {
      name: 'Beta',
      source: 'user',
      role: '',
      appearance: { mode: 'uploaded', uploaded: { image: 'beta.png' } }
    },
    {
      name: 'Cato',
      source: 'cli',
      role: 'cli_agent',
      appearance: { mode: 'generated', generated: { color: '#112233' } }
    }
  ];
  const asked = [];
  renderFolderAgentCard(hireCardView({ agents: SAVED }), stubDocument(), {
    win,
    fetchImpl: async url => {
      asked.push(url);
      return { ok: true, json: async () => ({ agents: records }) };
    }
  });
  // Until the list answers: the name's generated face.
  const fallback = name => ({ name, source: 'user', appearance: {} });
  assert.deepEqual(
    agentDraws(win).map(draw => draw.input),
    [fallback('Atlas'), fallback('Beta'), fallback('Cato')]
  );
  await settle();
  // Then each agent as the Agents page draws it: the appearance exactly as
  // returned, the source and role, the role's ring, and the character.
  assert.deepEqual(asked, ['/api/agents/dashboard/list']);
  const [atlas, beta, cato] = agentDraws(win)
    .slice(-3)
    .map(draw => draw.input);
  assert.deepEqual(atlas, {
    name: 'Atlas',
    source: 'user',
    role: 'orchestrator',
    roleAccent: '#2c7a4b',
    roleEmblem: 'compass',
    appearance: records[0].appearance,
    character: { id: 'fox', assets: { portrait: '/characters/fox.png' } }
  });
  assert.deepEqual(beta, {
    name: 'Beta',
    source: 'user',
    role: '',
    roleAccent: '',
    roleEmblem: '',
    appearance: records[1].appearance,
    character: null
  });
  assert.equal(cato.source, 'cli');
  assert.equal(cato.role, 'cli_agent');
  assert.deepEqual(cato.appearance, records[2].appearance);
});

test('a list that cannot be read leaves the fallback faces and the choice still works', async () => {
  const unreadable = [
    async () => {
      throw new Error('offline');
    },
    async () => ({ ok: false }),
    async () => ({
      ok: true,
      json: async () => {
        throw new Error('not json');
      }
    })
  ];
  for (const fetchImpl of unreadable) {
    const win = faceWindow();
    const view = hireCardView({ agents: SAVED });
    const card = renderFolderAgentCard(view, stubDocument(), { win, fetchImpl });
    const drawn = win.drawn.length;
    await settle();
    assert.equal(win.drawn.length, drawn);
    pick(card, 'Beta');
    assert.deepEqual(plain(folderAgentHireChoice(view.hire)), { existing: 'Beta' });
  }
});

test('the list is asked for once per card, and an answer after the card left is ignored', async () => {
  const records = SAVED.map(agent => ({ name: agent.name, role: '', appearance: {} }));
  const win = faceWindow();
  let asked = 0;
  renderFolderAgentCard(hireCardView({ agents: SAVED }), stubDocument(), {
    win,
    fetchImpl: async () => {
      asked += 1;
      return { ok: true, json: async () => ({ agents: records }) };
    }
  });
  await settle();
  // A character catalog change redraws the faces; it does not ask again.
  win.characters.listeners[0]();
  await settle();
  assert.equal(asked, 1);

  const late = faceWindow();
  let release = null;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const card = renderFolderAgentCard(hireCardView({ agents: SAVED }), stubDocument(), {
    win: late,
    fetchImpl: async () => {
      await gate;
      return { ok: true, json: async () => ({ agents: records }) };
    }
  });
  card.querySelector('.folder-agent-card__who').isConnected = false;
  const drawn = late.drawn.length;
  release();
  await settle();
  assert.equal(late.drawn.length, drawn);
});

test('exactly one of the new agent and your agents is chosen; typing in the new one chooses it again', () => {
  const view = hireCardView({ agents: SAVED });
  const card = renderFolderAgentCard(view, stubDocument(), { win: faceWindow() });
  const fresh = card.querySelector('.folder-agent-card__who-new');
  const name = card.querySelector('.folder-agent-card__who-name');
  const only = (node, mode) => {
    assert.deepEqual(chosen(card), [node]);
    assert.equal(view.hire.mode, mode);
    // Role belongs to the new agent: it is dimmed whenever the new agent is not chosen.
    assert.equal(
      card.querySelector('.folder-agent-card__who-customize').dataset.selected,
      String(mode === 'new')
    );
    // The radios agree with the marks: one checked at most, and it is the chosen one.
    const checked = card
      .querySelectorAll('.folder-agent-card__who-agent-radio')
      .filter(radio => radio.checked)
      .map(radio => radio.value);
    assert.deepEqual(checked, mode === 'existing' ? [node.querySelector('input').value] : []);
  };
  only(fresh, 'new');

  pick(card, 'Beta');
  only(agentItem(card, 'Beta'), 'existing');
  // The request for a reused agent is what it was: only its name.
  assert.deepEqual(plain(folderAgentHireChoice(view.hire)), { existing: 'Beta' });

  pick(card, 'Cato');
  only(agentItem(card, 'Cato'), 'existing');
  assert.deepEqual(plain(folderAgentHireChoice(view.hire)), { existing: 'Cato' });

  name.value = 'Mine';
  name.listeners.input();
  only(fresh, 'new');
  assert.deepEqual(plain(folderAgentHireChoice(view.hire)), {
    name: 'Mine',
    mandate: '',
    character: ''
  });

  pick(card, 'Atlas');
  fresh.listeners.click();
  only(fresh, 'new');

  pick(card, 'Atlas');
  fresh.listeners.focusin();
  only(fresh, 'new');
});

test('a working agent wears its face on its tile only while the tile has a line (visual-hire FR17)', () => {
  const win = faceWindow();
  const albums = {
    name: 'Albums Manager',
    source: 'user',
    role: 'orchestrator',
    appearance: { mode: 'generated', generated: {} }
  };
  const records = new Map([[albums.name, albums]]);
  const views = [
    { workspace_id: 'ws-1', agent_name: 'Albums Manager', state: 'looking', progress_line: 'x' },
    { workspace_id: 'ws-2', agent_name: 'Beta Manager', state: 'setting_up' },
    { workspace_id: 'ws-3', agent_name: 'Gamma Manager', state: 'reported' },
    { workspace_id: 'ws-4', agent_name: 'Delta Manager', state: 'failed' },
    { workspace_id: 'ws-5', state: 'looking' }
  ];
  const faces = folderAgentTileFaces(views, records, win);
  // Only the tiles that show a line, and only for an agent that has a name.
  assert.deepEqual(Object.keys(faces), ['ws-1', 'ws-2']);
  assert.equal(faces['ws-1'], '<span data-face="Albums Manager"></span>');
  // At the tile's size through the shared renderer. An agent the list has is drawn
  // as the hire card and the Agents page draw it; one it has not yet is drawn as
  // its name's own face, and the tile redraws when the list answers.
  assert.equal(win.drawn[0].options.size, 32);
  assert.deepEqual(win.drawn[0].input, {
    name: 'Albums Manager',
    source: 'user',
    role: 'orchestrator',
    roleAccent: '#2c7a4b',
    roleEmblem: 'compass',
    appearance: albums.appearance,
    character: null
  });
  assert.deepEqual(win.drawn[1].input, { name: 'Beta Manager', source: 'user', appearance: {} });
  // Nothing to draw with, or nothing to draw: no faces.
  assert.deepEqual(folderAgentTileFaces(views, records, null), {});
  assert.deepEqual(folderAgentTileFaces(null, records, win), {});

  // An agent whose record is still being asked for wears no face rather than its
  // name's own, which is not its real one and would flash first. The agents that
  // are not pending are unaffected; once the lookup ends it is drawn.
  const waiting = folderAgentTileFaces(views, records, win, new Set(['Albums Manager']));
  assert.deepEqual(Object.keys(waiting), ['ws-2']);
  assert.deepEqual(Object.keys(folderAgentTileFaces(views, records, win, new Set())), [
    'ws-1',
    'ws-2'
  ]);
});

// A page double that records the scripts added to its head.
function headDocument({ head = true } = {}) {
  const added = [];
  return {
    added,
    createElement: tag => ({ tag, src: '', async: false, onload: null, onerror: null }),
    head: head ? { appendChild: node => added.push(node) } : undefined
  };
}

test('the role catalog is fetched only when a face needs it, once per window, and never blocks a face (visual-hire FR4)', async () => {
  // Already on the page (the Agents page loads it): nothing is added.
  const have = faceWindow();
  have.roles.resolve();
  const owned = headDocument();
  assert.equal(await ensureRoleCatalog(owned, have), have.RoleCatalog);
  assert.deepEqual(owned.added, []);

  // Not on the page: one script is added however many faces ask, and the answer
  // is the catalog the script installed.
  const bare = {};
  const page = headDocument();
  const first = ensureRoleCatalog(page, bare);
  const second = ensureRoleCatalog(page, bare);
  assert.equal(first, second);
  assert.equal(page.added.length, 1);
  assert.equal(page.added[0].src, '/js/modules/role-catalog.js');
  const catalog = { ready: () => Promise.resolve() };
  bare.RoleCatalog = catalog;
  page.added[0].onload();
  assert.equal(await first, catalog);
  // Once it is there, later asks use it and add nothing.
  assert.equal(await ensureRoleCatalog(page, bare), catalog);
  assert.equal(page.added.length, 1);

  // A script that fails, a page with no head, and no window all answer null.
  const broken = headDocument();
  const failing = ensureRoleCatalog(broken, {});
  broken.added[0].onerror();
  assert.equal(await failing, null);
  assert.equal(await ensureRoleCatalog(headDocument({ head: false }), {}), null);
  assert.equal(await ensureRoleCatalog(headDocument(), null), null);
});

test('a page without the role catalog loads it when the card is drawn, and the real face replaces the neutral one (visual-hire FR4)', async () => {
  const win = faceWindow();
  const roles = win.RoleCatalog;
  delete win.RoleCatalog;
  const doc = stubDocument();
  const added = [];
  doc.head = { appendChild: node => added.push(node) };
  const card = renderFolderAgentCard(hireCardView(), doc, { win });
  // The neutral face while it loads, and the page was asked for the script once.
  assert.deepEqual(lastFace(win).input, { name: '' });
  assert.equal(added.length, 1);
  assert.equal(added[0].src, '/js/modules/role-catalog.js');
  // The script arrives and installs the catalog: the face is redrawn as the Agents page draws it.
  win.RoleCatalog = roles;
  win.roles.resolve();
  added[0].onload();
  await settle();
  assert.equal(lastFace(win).input.roleEmblem, 'compass');
  assert.equal(faceOf(card).innerHTML, '<span data-face="Downloads Manager"></span>');
});

test('no face is drawn on a tile until the role catalog is here, and no page pays for it unless it draws one (visual-hire FR4)', () => {
  const views = [{ workspace_id: 'ws-1', agent_name: 'Albums Manager', state: 'looking' }];
  const records = new Map();
  assert.deepEqual(Object.keys(folderAgentTileFaces(views, records, faceWindow())), ['ws-1']);
  assert.deepEqual(folderAgentTileFaces(views, records, faceWindow({ rolesLoaded: false })), {});
  const bare = faceWindow();
  delete bare.RoleCatalog;
  assert.deepEqual(folderAgentTileFaces(views, records, bare), {});

  // The shared head must not load it (the README capture fails any page that makes a
  // request it does not expect); the Agents page, which draws from it, does.
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.doesNotMatch(read('../../../templates/layout/head.tmpl'), /role-catalog\.js/);
  assert.match(read('../../../templates/pages/agents-roster.tmpl'), /role-catalog\.js/);
});

test('a saved manager of the same name is chosen when the card opens, and the chosen face is scrolled into view', () => {
  const win = faceWindow();
  const queued = [];
  win.requestAnimationFrame = run => queued.push(run);
  const view = hireCardView({
    agent_name: 'Songs Manager',
    agents: [{ name: 'Atlas' }, { name: 'Songs Manager' }],
    existing: 'Songs Manager'
  });
  const card = renderFolderAgentCard(view, stubDocument(), { win });
  assert.equal(view.hire.mode, 'existing');
  assert.deepEqual(chosen(card), [agentItem(card, 'Songs Manager')]);
  assert.equal(card.querySelector('.folder-agent-card__who-new').dataset.selected, 'false');

  const scrolled = [];
  agentItems(card).forEach(item => {
    item.scrollIntoView = options =>
      scrolled.push([text(item, '.folder-agent-card__who-agent-name'), plain(options)]);
  });
  const near = { block: 'nearest', inline: 'nearest' };
  queued.forEach(run => run());
  assert.deepEqual(scrolled, [['Songs Manager', near]]);

  // Choosing another face brings that one into view too.
  pick(card, 'Atlas');
  assert.deepEqual(scrolled.at(-1), ['Atlas', near]);
});

test('the receipt shows the progress line while the agent looks', () => {
  const view = folderAgentReportView({
    workspace_id: 'ws-1',
    workspace_name: 'Ori Music Demo',
    folder_name: 'Ori Music Demo',
    agent_name: 'Ori Music Demo Manager',
    state: 'looking',
    receipt: 'Looking around…',
    progress_line: 'Looking around · 240 entries · 3 folders left'
  });
  assert.equal(view.title, 'Ori Music Demo Manager is looking around Ori Music Demo');
  const card = renderFolderAgentReport(view, stubDocument());
  assert.equal(
    text(card, '.folder-agent-card__receipt'),
    'Looking around · 240 entries · 3 folders left'
  );
  assert.equal(card.querySelector('button'), null);
  assert.equal(
    folderAgentTileLine({ state: 'looking', progress_line: 'Looking around · 2 entries' }),
    'Looking around · 2 entries'
  );
  assert.equal(folderAgentTileLine({ state: 'setting_up' }), 'Setting up…');
  assert.equal(folderAgentTileLine({ state: 'reported' }), '');
});

test('the listing says whether the team is looking around, and a lost answer says no', async () => {
  const answer = body => async () => ({
    ok: true,
    json: async () => body,
    text: async () => JSON.stringify(body)
  });
  const views = [{ workspace_id: 'a' }];
  assert.deepEqual(
    await readFolderAgents(
      answer({ folder_agents: views, team_looking: true, team_report_hq: 'hq' })
    ),
    { views, teamLooking: true, teamReportHQ: 'hq' }
  );
  assert.equal((await readFolderAgents(answer({ folder_agents: views }))).teamLooking, false);
  const lost = async () => {
    throw new Error('offline');
  };
  assert.deepEqual(await readFolderAgents(lost), {
    views: [],
    teamLooking: false,
    teamReportHQ: ''
  });
});

test('without the plan that follows it, becoming the work folder is one picture: the workspace now and after, with the rename tick under it', () => {
  const becomeReport = (become, extra = {}) =>
    folderAgentReportView({
      workspace_id: 'ws',
      link: 'albums',
      workspace_name: 'test',
      folder_name: 'Ori Music Demo',
      agent_name: 'test Manager',
      state: 'reported',
      actions: ['set_up', 'keep', 'look_further'],
      plan: {
        handoff: 'become',
        runnable: true,
        selected: ['become'],
        become,
        place_reason:
          'As a linked folder, its 4 songs get no workspaces of their own. As this workspace’s work folder, they can.',
        steps: [
          {
            handle: 'become',
            kind: 'become',
            title: 'Make Ori Music Demo this workspace’s work folder',
            chosen: true,
            excludes: 'place'
          },
          { handle: 'place', kind: 'place', title: 'Give Ori Music Demo a workspace of its own' }
        ],
        lines: [
          {
            kind: 'become_place',
            step: 'become',
            name: 'test Manager stays in charge. Nothing in Ori Music Demo is moved, copied or read. Agents can still change files in it.',
            outcome:
              'test Manager stays in charge. Nothing in Ori Music Demo is moved, copied or read. Agents can still change files in it.'
          }
        ],
        installs: [],
        hires: [],
        ...extra
      }
    });
  const view = becomeReport({
    workspace: 'test',
    rename_to: 'Ori Music Demo',
    manager_from: 'test Manager',
    manager_to: 'Ori Music Demo Manager'
  });
  const card = renderFolderAgentReport(view, stubDocument(), { onAction: () => {} });
  const tick = card.querySelector('.folder-agent-card__become-rename');
  assert.ok(tick, 'the rename tick is drawn under the picture');
  const box = tick.children[0];
  assert.equal(box.checked, true);
  assert.equal(box.dataset.becomeRename, 'true');
  assert.equal(
    box.attributes['aria-label'],
    'Rename it Ori Music Demo, and test Manager to Ori Music Demo Manager'
  );
  // The tick says the name once; the picture shows what it changes.
  assert.deepEqual(
    tick.children[1].children.map(part => part.textContent),
    ['Rename it ', 'Ori Music Demo']
  );
  assert.equal(card.querySelector('.folder-agent-card__rename-pill'), null);
  // The step's title is said once, as the panel's heading: no "Steps", no
  // "Plan · 1 step", no one-row list and no box to untick the only step.
  assert.equal(
    text(card, '.folder-agent-card__place-title'),
    'Make Ori Music Demo this workspace’s work folder'
  );
  assert.equal(card.querySelector('.folder-agent-card__plan'), null);
  assert.equal(card.querySelector('.folder-agent-card__run-head'), null);
  assert.equal(card.querySelector('.folder-agent-card__tool-pick'), null);
  assert.equal(card.querySelector('.folder-agent-card__run').dataset.place, 'become');
  // Without the host's picture the reason stays a line of words.
  assert.equal(
    text(card, '.folder-agent-card__degraded'),
    'As a linked folder, its 4 songs get no workspaces of their own. As this workspace’s work folder, they can.'
  );
  // With it, the card draws what happens to the workspace: as it is now,
  // holding the folder as a link with its songs hollow, and after, under the
  // name the tick gives it, with the same lead and the folder its own, the
  // songs filled; the sentence is the figure's hidden caption. The step reads
  // as three marks, and the note that repeats "nothing is moved" is not drawn.
  const drawn = becomeReport(
    {
      workspace: 'test',
      rename_to: 'Ori Music Demo',
      manager_from: 'test Manager',
      manager_to: 'Ori Music Demo Manager',
      lead: 'test Manager',
      writable: true
    },
    {
      picture: {
        folder: 'Ori Music Demo',
        count: 4,
        noun: 'songs',
        workspace: 'test',
        becomes: true,
        new_name: 'Ori Music Demo'
      },
      lines: [
        {
          kind: 'become_place',
          step: 'become',
          name: 'test Manager stays in charge. Nothing in Ori Music Demo is moved, copied or read. Agents can still change files in it.',
          outcome:
            'test Manager stays in charge. Nothing in Ori Music Demo is moved, copied or read. Agents can still change files in it.'
        },
        { kind: 'folder', name: 'Nothing in Ori Music Demo is moved, copied or read.' }
      ]
    }
  );
  const pictured = renderFolderAgentReport(drawn, stubDocument(), { onAction: () => {} });
  const figure = pictured.querySelector('.folder-agent-card__place');
  assert.ok(figure, 'the place is drawn');
  assert.equal(figure.dataset.place, 'become');
  const tileWords = () =>
    figure.querySelectorAll('.folder-agent-card__place-tile').map(tile => ({
      when: text(tile, '.folder-agent-card__place-when'),
      // Each name sits after its icon.
      name: tile.querySelector('.folder-agent-card__place-name').children[1].textContent,
      lead: tile.querySelector('.folder-agent-card__place-lead').children[1].textContent,
      folder: tile.querySelector('.folder-agent-card__place-folder-name').children[1].textContent,
      label: text(tile, '.folder-agent-card__place-label'),
      to: tile.className.includes('is-to')
    }));
  // Both tiles are the workspace: the one the person made, then what it is
  // after the press. The folder is inside each, never a tile of its own.
  assert.deepEqual(tileWords(), [
    {
      when: 'Now',
      name: 'test',
      lead: 'test Manager',
      folder: 'Ori Music Demo',
      label: 'Linked folder',
      to: false
    },
    {
      when: 'After',
      name: 'Ori Music Demo',
      lead: 'Ori Music Demo Manager',
      folder: 'Ori Music Demo',
      label: 'Its own folder',
      to: true
    }
  ]);
  assert.equal(figure.dataset.renamed, 'true');
  // Unticking the rename keeps the workspace's and its lead's names in the
  // after tile, without a redraw; ticking it brings the new names back.
  const renameBox = pictured.querySelector('.folder-agent-card__become-rename').children[0];
  renameBox.checked = false;
  renameBox.listeners.change();
  assert.equal(drawn.becomeRename, false);
  assert.deepEqual(
    tileWords().map(tile => [tile.name, tile.lead]),
    [
      ['test', 'test Manager'],
      ['test', 'test Manager']
    ]
  );
  assert.equal(figure.dataset.renamed, 'false');
  renameBox.checked = true;
  renameBox.listeners.change();
  assert.deepEqual(
    tileWords().map(tile => tile.name),
    ['test', 'Ori Music Demo']
  );
  assert.equal(figure.querySelectorAll('.folder-agent-card__place-dot').length, 8);
  assert.equal(
    figure
      .querySelectorAll('.folder-agent-card__place-dot')
      .filter(d => d.className.includes('is-lit')).length,
    4
  );
  assert.equal(
    text(figure, '.folder-agent-card__place-caption'),
    'As a linked folder, its 4 songs get no workspaces of their own. As this workspace’s work folder, they can.'
  );
  assert.deepEqual(
    pictured
      .querySelectorAll('.folder-agent-card__place-chip')
      .map(chip => chip.children[1].textContent),
    [
      'test Manager stays in charge',
      'Nothing moved, copied or read',
      'Agents can still change files'
    ]
  );
  assert.equal(pictured.querySelector('.folder-agent-card__outcomes'), null);
  assert.equal(pictured.querySelector('.folder-agent-card__line--note'), null);
  // Without a new name (the names are already equal) there is no tick.
  const same = renderFolderAgentReport(
    becomeReport({ workspace: 'Ori Music Demo' }),
    stubDocument(),
    {
      onAction: () => {}
    }
  );
  assert.equal(same.querySelector('.folder-agent-card__become-rename'), null);
});

test('a workspace of its own draws this workspace now and the new one; another way keeps the reason as words', () => {
  const reason =
    'As a linked folder, its 4 songs get no workspaces of their own. In a workspace of its own, they can.';
  const linkedReport = plan =>
    folderAgentReportView({
      workspace_id: 'ws',
      link: 'albums',
      workspace_name: 'Studio',
      folder_name: 'Ori Music Demo',
      agent_name: 'Studio Manager',
      state: 'reported',
      actions: ['set_up', 'keep', 'look_further'],
      plan: {
        runnable: true,
        place_reason: reason,
        picture: {
          folder: 'Ori Music Demo',
          count: 4,
          noun: 'songs',
          workspace: 'Studio',
          new_name: 'Ori Music Demo'
        },
        installs: [],
        hires: [],
        ...plan
      }
    });
  const place = {
    handle: 'place',
    kind: 'place',
    title: 'Give Ori Music Demo a workspace of its own',
    excludes: 'reaper-tools'
  };
  const tools = {
    handle: 'reaper-tools',
    kind: 'integration',
    title: 'Connect REAPER tools to Studio',
    excludes: 'place'
  };
  const handOff = renderFolderAgentReport(
    linkedReport({
      handoff: 'place',
      selected: ['place'],
      steps: [{ ...place, chosen: true }, tools],
      alternatives: [{ step: 'reaper-tools', title: tools.title, tradeoff: 'Stays a link.' }],
      lines: [
        {
          kind: 'own_place',
          step: 'place',
          name: 'Creates a workspace named Ori Music Demo. You choose its manager next.'
        }
      ]
    }),
    stubDocument(),
    { onAction: () => {} }
  );
  const figure = handOff.querySelector('.folder-agent-card__place');
  assert.equal(figure.dataset.place, 'handoff');
  assert.deepEqual(
    figure
      .querySelectorAll('.folder-agent-card__place-tile')
      .map(tile => [
        text(tile, '.folder-agent-card__place-when'),
        tile.querySelector('.folder-agent-card__place-name').children[1].textContent,
        text(tile, '.folder-agent-card__place-label')
      ]),
    [
      ['Now', 'Studio', 'Linked folder'],
      ['New workspace', 'Ori Music Demo', 'Its own folder']
    ]
  );
  // The new workspace's manager is not chosen yet, so neither tile names one.
  assert.equal(figure.querySelector('.folder-agent-card__place-lead'), null);
  assert.deepEqual(
    handOff
      .querySelectorAll('.folder-agent-card__place-chip')
      .map(chip => chip.children[1].textContent),
    ['You choose its manager next', 'Studio keeps a read-only link']
  );
  assert.equal(handOff.querySelector('.folder-agent-card__become-rename'), null);
  assert.equal(handOff.querySelector('.folder-agent-card__plan'), null);
  // The other way still waits under the collapsed control.
  assert.equal(
    text(handOff, '.folder-agent-card__alternatives-toggle'),
    'Other ways to set this up'
  );

  // The tools chosen instead: the folder stays a link, so no picture of a
  // place is drawn over that plan. The host's reason stays, as words, and the
  // plan is the ordinary list.
  const stays = renderFolderAgentReport(
    linkedReport({
      handoff: '',
      selected: ['reaper-tools'],
      steps: [place, { ...tools, chosen: true }],
      alternatives: [{ step: 'place', title: place.title, tradeoff: 'Gets its own workspace.' }],
      lines: [
        {
          kind: 'workspace',
          step: 'reaper-tools',
          name: 'Connects REAPER tools to Studio',
          outcome: 'Connects REAPER tools to Studio'
        }
      ]
    }),
    stubDocument(),
    { onAction: () => {} }
  );
  assert.equal(stays.querySelector('.folder-agent-card__place'), null);
  assert.equal(stays.querySelector('.folder-agent-card__place-panel'), null);
  assert.equal(text(stays, '.folder-agent-card__degraded'), reason);
  assert.ok(stays.querySelector('.folder-agent-card__plan'));
  // The step's one action says its title over again, so the row says it once.
  assert.equal(stays.querySelector('.folder-agent-card__outcomes'), null);
  assert.equal(stays.querySelector('.folder-agent-card__action'), null);
  // With a detail, the line under the title is the detail.
  const detailed = renderFolderAgentReport(
    linkedReport({
      handoff: '',
      selected: ['reaper-tools'],
      steps: [place, { ...tools, chosen: true }],
      alternatives: [],
      lines: [
        {
          kind: 'workspace',
          step: 'reaper-tools',
          name: 'Connects REAPER tools to Studio',
          outcome: 'Connects REAPER tools to Studio',
          detail: 'Studio Manager can use them in this workspace.'
        }
      ]
    }),
    stubDocument(),
    { onAction: () => {} }
  );
  assert.equal(
    text(detailed, '.folder-agent-card__outcomes'),
    'Studio Manager can use them in this workspace.'
  );
  // A line that says more than the title stays.
  const says = renderFolderAgentReport(
    linkedReport({
      handoff: '',
      selected: ['reaper-tools'],
      steps: [place, { ...tools, chosen: true }],
      alternatives: [],
      lines: [
        {
          kind: 'workspace',
          step: 'reaper-tools',
          name: 'Connects REAPER tools to Studio',
          outcome: 'Connects the REAPER tools you already have'
        }
      ]
    }),
    stubDocument(),
    { onAction: () => {} }
  );
  assert.equal(
    text(says, '.folder-agent-card__outcomes'),
    'Connects the REAPER tools you already have'
  );
});

test('a report carried over from another workspace’s look says whose look it was, in the card and the balloon', () => {
  const view = folderAgentReportView({
    workspace_id: 'ws-2',
    workspace_name: 'Second Library',
    folder_name: 'Second Library',
    agent_name: 'Second Library Manager',
    state: 'reported',
    looked_in: 'This is what Ori found when studio Manager looked in studio.',
    actions: ['set_up', 'keep', 'look_further'],
    plan: { runnable: true, steps: [], lines: [], installs: [], hires: [] }
  });
  assert.equal(view.title, 'This is what Ori found when studio Manager looked in studio.');
  const full = renderFolderAgentReport(view, stubDocument(), { onAction: () => {} });
  assert.equal(text(full, '.folder-agent-card__title'), view.title);
  const balloon = renderFolderAgentReport(view, stubDocument(), {
    onAction: () => {},
    compact: true
  });
  assert.equal(balloon.querySelector('.folder-agent-card__title'), null);
  assert.ok(
    balloon
      .querySelectorAll('.folder-agent-card__degraded')
      .some(node => node.textContent === view.lookedIn)
  );
  assert.ok(!JSON.stringify(view).includes('Second Library Manager looked'));
});

test('the report lists required tools first, labels search hits and greys what is already here', () => {
  const view = folderAgentReportView(reported());
  assert.deepEqual(
    view.tools.map(tool => [tool.name, tool.required, tool.greyed, tool.label]),
    [
      ['Music Production Home', true, false, ''],
      ['REAPER tools', true, true, ''],
      ['Mix helper', false, false, 'Found by search · Skills']
    ]
  );
  // A plan that cannot run yet drops Set it up and says why.
  assert.deepEqual(
    view.actions.map(a => a.id),
    ['keep', 'look_further']
  );
  const card = renderFolderAgentReport(view, stubDocument());
  assert.equal(text(card, '.folder-agent-card__facts'), reported().facts_line);
  assert.equal(text(card, '.folder-agent-card__stage'), reported().stage_line);
  assert.equal(text(card, '.folder-agent-card__degraded'), reported().model_sentence);
  assert.equal(
    card
      .querySelectorAll('.folder-agent-card__note')
      .map(n => n.textContent)
      .at(-1),
    'Joining a Home from a folder is not available yet.'
  );
  assert.deepEqual(
    card.querySelectorAll('button').map(b => b.textContent),
    ['Keep the folder as it is', 'Ask Ori Music Demo Manager to look']
  );
});

test('a runnable plan shows its lines and Set it up first', () => {
  const view = folderAgentReportView(
    reported({
      stage: 'tools',
      plan: {
        digest: 'd2',
        runnable: true,
        lines: [
          {
            kind: 'integration',
            name: 'Installs REAPER tools',
            detail: 'REAPER is installed on this Mac.'
          },
          { kind: 'folder', name: 'Nothing is moved, copied or read' }
        ]
      }
    })
  );
  assert.deepEqual(
    view.actions.map(a => a.label),
    ['Set it up', 'Keep the folder as it is', 'Ask Ori Music Demo Manager to look']
  );
  const card = renderFolderAgentReport(view, stubDocument());
  assert.deepEqual(
    card.querySelectorAll('.folder-agent-card__line-name').map(n => n.textContent),
    ['Installs REAPER tools', 'Nothing is moved, copied or read']
  );
});

test('a setup run shows its line states and a stop says Set it up carries on', () => {
  const view = folderAgentReportView(
    reported({
      state: 'set_up',
      actions: ['set_up', 'look_further'],
      plan: { digest: 'd2', runnable: true, lines: [] },
      setup: {
        status: 'stopped',
        lines: [
          { name: 'Installs REAPER tools', state: 'done' },
          { name: 'Connects REAPER tools to Song', state: 'failed' }
        ]
      }
    })
  );
  const card = renderFolderAgentReport(view, stubDocument());
  assert.deepEqual(
    card.querySelectorAll('.folder-agent-card__line-state').map(n => n.textContent),
    ['Done', 'Did not finish']
  );
  assert.equal(
    text(card, '.folder-agent-card__failure'),
    'A step did not finish. Set it up again carries on from there.'
  );
});

test('actions post to the workspace path and Set it up carries the digest it showed', async () => {
  assert.equal(
    folderAgentActionPath('ws 1', 'look_further'),
    '/api/personal-assistant/folder-agent/ws%201/look-further'
  );
  assert.equal(folderAgentActionPath('ws-1', 'delete'), '');
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return {
      ok: true,
      status: 200,
      json: async () => ({ folder_agent: { workspace_id: 'ws-1', state: 'setting_up' } })
    };
  };
  const view = folderAgentReportView(
    reported({ plan: { digest: 'abc', runnable: true, lines: [] } })
  );
  const result = await postFolderAgentAction(view, 'set_up', fetchImpl);
  assert.deepEqual(calls[0], [
    '/api/personal-assistant/folder-agent/ws-1/setup',
    { plan_digest: 'abc', hire_faces: {} }
  ]);
  assert.equal(result.view.state, 'setting_up');
});

test('choose and start send tokens, never paths, and surface refusals', async () => {
  const calls = [];
  const respond = payload => async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return { ok: !payload.error, status: payload.error ? 409 : 200, json: async () => payload };
  };
  assert.deepEqual(await chooseFolder({ picker: true }, respond({ cancelled: true })), {
    cancelled: true
  });
  assert.deepEqual(calls[0], ['/api/personal-assistant/folder-agent/choose', { picker: true }]);
  const refused = await startFolderAgent(
    'fa-1',
    'brief',
    respond({
      error: 'This folder already belongs to the workspace "Songs".',
      duplicate: { name: 'Songs' }
    })
  );
  assert.equal(refused.duplicate.name, 'Songs');
  assert.deepEqual(calls[1], [
    '/api/personal-assistant/folder-agent/start',
    { choice_token: 'fa-1', brief: 'brief' }
  ]);
});

test('Needs you mounts only folder agent reports and redraws an error in place', async () => {
  assert.equal(folderAgentNeedsView({ kind: 'folder_first_look' }), null);
  const doc = stubDocument();
  const host = doc.createElement('div');
  let done = 0;
  const items = [
    { kind: 'folder_agent_look', folder_agent: reported({ state: 'looking' }) },
    { kind: 'folder_agent_report', folder_agent: reported() }
  ];
  const fetchImpl = async () => ({
    ok: false,
    status: 409,
    json: async () => ({ error: 'The report has moved on.' })
  });
  assert.equal(mountFolderAgentReports(host, items, { doc, fetchImpl, onDone: () => done++ }), 1);
  const keep = host.querySelectorAll('button').find(b => b.dataset.folderAgentAction === 'keep');
  await keep.listeners.click();
  assert.equal(text(host, '.folder-agent-card__error'), 'The report has moved on.');
  assert.equal(done, 0);
});

// The report card is the steps and the actions: no "After setup", no goal
// input, no first-ticket preview, and Set it up sends only the steps
// (folder-setup-ends-in-home FR14).
test('the report card shows what it is, the steps and its actions; Set it up sends only the steps', () => {
  const view = folderAgentReportView(
    reported({
      what_it_is: 'Seven songs and a sketch across two album folders.',
      suggested_goal: 'Keep these songs moving toward release.',
      first_ticket: 'List the five songs saved most recently.',
      first_ticket_why: 'Seeing what moved last shows where to start.',
      left_out: { suggested_goal: 'left out', suggested_first_ticket: 'left out' },
      model_sentence: '',
      tools_sentence: '',
      plan: {
        digest: 'd9',
        runnable: true,
        lines: [{ kind: 'folder', name: 'Nothing is moved, copied or read' }]
      }
    })
  );
  assert.equal(view.goalOffer, null, 'no goal offer on the report card');
  const calls = [];
  const card = renderFolderAgentReport(view, stubDocument(), {
    onAction: (action, _button, extra) => calls.push([action, extra])
  });
  assert.equal(text(card, '.folder-agent-card__what'), view.whatItIs);
  for (const gone of [
    '.folder-agent-card__after',
    '.folder-agent-card__goal-input',
    '.folder-agent-card__goal-offer',
    '.folder-agent-card__ticket-title',
    '.folder-agent-card__degraded'
  ]) {
    assert.equal(card.querySelector(gone), null, gone);
  }
  assert.equal(card.querySelectorAll('input').filter(i => i.type === 'text').length, 0);
  card
    .querySelectorAll('button')
    .find(b => b.dataset.folderAgentAction === 'set_up')
    .listeners.click();
  assert.deepEqual(plain(calls[0]), ['set_up', { selected: [], hire_faces: {} }]);
});

// After the run, the receipt keeps "First ticket" and Start this (FR20), and
// the Commander offers the goal: Use this goal, Edit (Save, Cancel), Not now
// (FR17, FR18).
test('a done run offers the goal: use it, edit and save it, or not now', async () => {
  const view = folderAgentReportView(
    setUp({
      goal_offer: { goal: 'Keep these songs moving toward release.', max_runes: 300 },
      next_ticket: { id: 't1', title: 'List the five songs saved most recently.', started: false },
      actions: ['start_next', 'look_further']
    })
  );
  assert.deepEqual(view.goalOffer, {
    goal: 'Keep these songs moving toward release.',
    maxRunes: 300,
    // The first look's goal: no basis is named.
    basis: ''
  });
  const calls = [];
  const card = renderFolderAgentReport(view, stubDocument(), {
    onAction: (action, _button, extra) => calls.push([action, extra])
  });
  assert.equal(
    text(card, '.folder-agent-card__next-ticket'),
    'First ticket: List the five songs saved most recently.'
  );
  assert.ok(
    card.querySelectorAll('button').find(b => b.dataset.folderAgentAction === 'start_next')
  );
  const offer = card.querySelector('.folder-agent-card__goal-offer');
  assert.equal(
    text(offer, '.folder-agent-card__goal-text'),
    'Keep these songs moving toward release.'
  );
  const pick = id => offer.querySelectorAll('button').find(b => b.dataset.folderAgentAction === id);
  assert.deepEqual(
    offer.querySelectorAll('button').map(b => b.textContent),
    ['Use this goal', 'Edit', 'Not now']
  );
  pick('use_goal').listeners.click();
  pick('dismiss_goal').listeners.click();
  assert.deepEqual(plain(calls), [
    ['use_goal', {}],
    ['dismiss_goal', {}]
  ]);
  // Edit: a one-line input with the sentence, Save and Cancel.
  pick('edit_goal').listeners.click();
  const input = offer.querySelector('.folder-agent-card__goal-input');
  assert.equal(input.value, 'Keep these songs moving toward release.');
  assert.equal(input.maxLength, 300);
  assert.deepEqual(
    offer.querySelectorAll('button').map(b => b.textContent),
    ['Save', 'Cancel']
  );
  input.value = '  Finish two songs this month ';
  pick('use_goal').listeners.click();
  assert.deepEqual(plain(calls[2]), ['use_goal', { goal: 'Finish two songs this month' }]);
  pick('cancel_goal').listeners.click();
  assert.equal(offer.querySelector('.folder-agent-card__goal-input'), null);
  assert.ok(pick('edit_goal'), 'Cancel brings the offer back');

  // The answers post to the goal endpoint.
  const posts = [];
  const fetchImpl = async (url, init) => {
    posts.push([url, JSON.parse(init.body)]);
    return okJSON({ folder_agent: null });
  };
  await postFolderAgentAction(view, 'use_goal', fetchImpl, { goal: 'Finish it' });
  await postFolderAgentAction(view, 'use_goal', fetchImpl, {});
  await postFolderAgentAction(view, 'dismiss_goal', fetchImpl, {});
  assert.deepEqual(posts, [
    ['/api/personal-assistant/folder-agent/ws-1/goal', { answer: 'use', goal: 'Finish it' }],
    ['/api/personal-assistant/folder-agent/ws-1/goal', { answer: 'use' }],
    ['/api/personal-assistant/folder-agent/ws-1/goal', { answer: 'dismiss' }]
  ]);
});

test('every offered step has a box; unticking one refreshes the plan and Set it up carries the handles', async () => {
  const view = folderAgentReportView(
    reported({
      model_sentence: '',
      tools_sentence: '',
      candidates: [
        { id: 'integration:x', name: 'X tools', required: true, action: 'install' },
        {
          id: 'skill:a@b',
          name: 'mix-notes',
          source: 'search',
          marketplace: 'skills.sh',
          ranked: true,
          action: 'add'
        }
      ],
      plan: {
        digest: 'with-skill',
        runnable: true,
        source: 'default',
        selected: ['mix-notes', 'x-tools'],
        steps: [
          {
            handle: 'x-tools',
            kind: 'integration',
            title: 'Install X tools and connect them to Ori Music Demo',
            why: 'Lets the agent work with the songs here.',
            chosen: true
          },
          {
            handle: 'mix-notes',
            kind: 'add_on',
            title: 'Add the skill mix-notes',
            label: 'Found by search · skills.sh',
            chosen: true
          }
        ],
        lines: [
          { kind: 'integration', name: 'Installs X tools', step: 'x-tools' },
          { kind: 'workspace', name: 'Connects X tools to Ori Music Demo', step: 'x-tools' },
          { kind: 'add_on', name: 'Adds skill mix-notes · found by search', step: 'mix-notes' },
          { kind: 'folder', name: 'Nothing is moved, copied or read' }
        ]
      }
    })
  );
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push([url, JSON.parse(init.body)]);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        plan: {
          digest: 'without',
          runnable: true,
          source: 'default',
          selected: ['x-tools'],
          steps: [
            {
              handle: 'x-tools',
              title: 'Install X tools and connect them to Ori Music Demo',
              chosen: true
            },
            { handle: 'mix-notes', title: 'Add the skill mix-notes', chosen: false }
          ],
          lines: [
            { kind: 'integration', name: 'Installs X tools', step: 'x-tools' },
            { kind: 'workspace', name: 'Connects X tools to Ori Music Demo', step: 'x-tools' },
            { kind: 'folder', name: 'Nothing is moved, copied or read' }
          ]
        }
      })
    };
  };
  const calls = [];
  const card = renderFolderAgentReport(view, stubDocument(), {
    fetchImpl,
    onAction: (action, _button, extra) => calls.push([action, extra])
  });
  assert.equal(text(card, '.folder-agent-card__heading'), 'Steps');
  const boxes = card.querySelectorAll('input').filter(box => box.dataset.stepHandle);
  assert.deepEqual(
    boxes.map(b => [b.dataset.stepHandle, b.checked, b.disabled]),
    [
      ['x-tools', true, false],
      ['mix-notes', true, false]
    ]
  );
  assert.equal(text(card, '.folder-agent-card__tool-label'), 'Found by search · skills.sh');
  boxes[1].checked = false;
  await boxes[1].listeners.change();
  assert.deepEqual(requests[0], [
    '/api/personal-assistant/folder-agent/ws-1/plan',
    { selected: ['x-tools'] }
  ]);
  // One list: the chosen step with its actions under it, the unticked step
  // after it, the assurance as a note.
  assert.deepEqual(
    card.querySelectorAll('.folder-agent-card__line-name').map(n => n.textContent),
    [
      'Install X tools and connect them to Ori Music Demo',
      'Add the skill mix-notes',
      'Nothing is moved, copied or read'
    ]
  );
  assert.deepEqual(
    card.querySelectorAll('.folder-agent-card__action-name').map(n => n.textContent),
    ['Installs X tools', 'Connects X tools to Ori Music Demo']
  );
  // The redrawn list follows the server's answer.
  const redrawn = card.querySelectorAll('input').filter(box => box.dataset.stepHandle);
  assert.deepEqual(
    redrawn.map(b => [b.dataset.stepHandle, b.checked]),
    [
      ['x-tools', true],
      ['mix-notes', false]
    ]
  );
  card
    .querySelectorAll('button')
    .find(b => b.dataset.folderAgentAction === 'set_up')
    .listeners.click();
  assert.deepEqual(plain(calls[0]), ['set_up', { selected: ['x-tools'], hire_faces: {} }]);
  assert.equal(view.plan.digest, 'without');
});

test('the plan reads as numbered steps, the run says where it stands, the assurance is a note', () => {
  const planned = folderAgentReportView(
    reported({
      plan: {
        digest: 'p',
        runnable: true,
        lines: [
          { kind: 'library', name: 'Adds Albums to your Music Production Home' },
          {
            kind: 'songs',
            name: 'Lists 6 songs on its shelf',
            detail: '6 songs listed on the shelf'
          },
          { kind: 'folder', name: 'Nothing is moved, copied or read' }
        ]
      }
    })
  );
  const run = renderFolderAgentReport(planned, stubDocument(), {}).querySelector(
    '.folder-agent-card__run'
  );
  assert.equal(run.dataset.phase, 'plan');
  assert.equal(text(run, '.folder-agent-card__run-head'), 'Plan · 2 steps');
  assert.deepEqual(
    run.querySelectorAll('.folder-agent-card__line-mark').map(m => m.textContent),
    ['1', '2']
  );
  assert.equal(run.querySelectorAll('li').length, 2);
  assert.equal(text(run, '.folder-agent-card__line-detail'), '6 songs listed on the shelf');
  assert.equal(
    text(run.querySelector('.folder-agent-card__line--note'), '.folder-agent-card__line-name'),
    'Nothing is moved, copied or read'
  );

  const running = folderAgentReportView(
    reported({
      state: 'setting_up',
      actions: [],
      setup: {
        status: 'running',
        lines: [
          { kind: 'library', name: 'A', state: 'done' },
          { kind: 'songs', name: 'B', state: 'working' },
          { kind: 'place', name: 'C', state: 'waiting' },
          { kind: 'folder', name: 'Nothing is moved, copied or read', state: 'waiting' }
        ]
      }
    })
  );
  const live = renderFolderAgentReport(running, stubDocument(), {}).querySelector(
    '.folder-agent-card__run'
  );
  assert.equal(live.dataset.phase, 'running');
  assert.equal(text(live, '.folder-agent-card__run-head-text'), 'Setting up · step 2 of 3 · B');
  assert.equal(live.querySelector('.folder-agent-card__run-head').attributes.role, 'status');
  assert.deepEqual(
    live.querySelectorAll('li').map(li => [li.dataset.state, li.attributes.style]),
    [
      ['done', '--step:0'],
      ['working', '--step:1'],
      ['waiting', '--step:2']
    ]
  );
  // The words stay for the ear: Done beside the check, Working beside the pulse.
  assert.deepEqual(
    live.querySelectorAll('.folder-agent-card__line-state').map(n => n.textContent),
    ['Done', 'Working']
  );

  const stopped = folderAgentReportView(
    reported({
      state: 'set_up',
      actions: ['set_up', 'look_further'],
      setup: {
        status: 'stopped',
        lines: [
          { name: 'A', state: 'done' },
          { name: 'B', state: 'failed' },
          { name: 'C', state: 'waiting' }
        ]
      }
    })
  );
  const halted = renderFolderAgentReport(stopped, stubDocument(), {}).querySelector(
    '.folder-agent-card__run'
  );
  assert.equal(halted.dataset.phase, 'stopped');
  assert.equal(text(halted, '.folder-agent-card__run-head'), 'Stopped at step 2 of 3');

  const finished = folderAgentReportView(
    reported({
      state: 'set_up',
      actions: ['look_further'],
      setup: {
        status: 'done',
        lines: [
          { name: 'A', state: 'done' },
          { kind: 'folder', name: 'Nothing is moved, copied or read', state: 'done' }
        ]
      }
    })
  );
  const doneRun = renderFolderAgentReport(finished, stubDocument(), {}).querySelector(
    '.folder-agent-card__run'
  );
  assert.equal(doneRun.dataset.phase, 'done');
  assert.equal(text(doneRun, '.folder-agent-card__run-head'), 'All done · 1 step');
});

test('durations read <1 s, seconds, then m:ss; a line times itself from the server', () => {
  assert.equal(formatFolderAgentDuration(0), '<1 s');
  assert.equal(formatFolderAgentDuration(999), '<1 s');
  assert.equal(formatFolderAgentDuration(6400), '6 s');
  assert.equal(formatFolderAgentDuration(65000), '1:05');
  assert.equal(formatFolderAgentDuration(-50), '<1 s');
  assert.equal(formatFolderAgentClock(14000), '0:14');
  assert.equal(formatFolderAgentClock(125000), '2:05');
  const t0 = Date.parse('2026-11-09T10:00:00Z');
  assert.equal(folderAgentLineTime({ state: 'waiting' }, t0), null);
  assert.equal(folderAgentLineTime({ state: 'working', startedAt: t0 }, t0 + 4200), 4200);
  // A client clock behind the server never shows a negative time.
  assert.equal(folderAgentLineTime({ state: 'working', startedAt: t0 }, t0 - 900), 0);
  assert.equal(
    folderAgentLineTime({ state: 'done', startedAt: t0, finishedAt: t0 + 6000 }, t0 + 99999),
    6000
  );
});

test('a running setup shows the working action with its words and time, and a done one with its receipt', () => {
  const t0 = Date.parse('2026-11-09T10:00:00Z');
  const iso = ms => new Date(ms).toISOString();
  const running = folderAgentReportView(
    reported({
      state: 'setting_up',
      actions: [],
      setup: {
        status: 'running',
        started_at: iso(t0),
        lines: [
          {
            kind: 'integration',
            step: 'tools',
            name: 'Installs REAPER tools',
            state: 'done',
            progress: 'Installed Ori REAPER Plugin 0.9.0',
            started_at: iso(t0),
            finished_at: iso(t0 + 6000)
          },
          {
            kind: 'workspace',
            step: 'tools',
            name: 'Connects REAPER tools to One Song',
            state: 'working',
            progress: 'Enabling it in One Song',
            started_at: iso(t0 + 6000)
          },
          { kind: 'capability', step: 'curator', name: 'Adds filing', state: 'waiting' },
          { kind: 'folder', name: 'Nothing in One Song is moved, copied or read', state: 'waiting' }
        ]
      }
    })
  );
  const card = renderFolderAgentReport(running, stubDocument(), { now: t0 + 9400 });
  const run = card.querySelector('.folder-agent-card__run');
  assert.equal(
    text(run, '.folder-agent-card__run-head-text'),
    'Setting up · step 1 of 2 · Enabling it in One Song'
  );
  const clock = run.querySelector('.folder-agent-card__run-clock');
  assert.equal(clock.textContent, '0:09');
  assert.equal(clock.attributes['aria-hidden'], 'true');
  assert.equal(clock.dataset.startedAt, String(t0));

  const [installed, connecting, queued] = run.querySelectorAll('.folder-agent-card__action');
  assert.equal(installed.dataset.state, 'done');
  assert.equal(
    text(installed, '.folder-agent-card__action-name'),
    'Installed Ori REAPER Plugin 0.9.0'
  );
  assert.equal(text(installed, '.folder-agent-card__action-time'), '6 s');
  assert.equal(installed.querySelector('.folder-agent-card__spinner'), null);
  assert.equal(connecting.dataset.state, 'working');
  assert.ok(connecting.querySelector('.folder-agent-card__spinner'));
  assert.equal(
    text(connecting, '.folder-agent-card__action-name'),
    'Connects REAPER tools to One Song'
  );
  assert.equal(text(connecting, '.folder-agent-card__action-progress'), 'Enabling it in One Song');
  const ticking = connecting.querySelector('.folder-agent-card__action-time');
  assert.equal(ticking.textContent, '3 s');
  assert.equal(ticking.dataset.startedAt, String(t0 + 6000));
  assert.equal(queued.dataset.state, 'waiting');
  assert.equal(queued.querySelector('.folder-agent-card__action-time'), null);
  assert.equal(queued.querySelector('.folder-agent-card__action-progress'), null);

  // One of three actions done.
  const bar = run.querySelector('.folder-agent-card__progress');
  assert.equal(bar.attributes.role, 'progressbar');
  assert.deepEqual([bar.attributes['aria-valuenow'], bar.attributes['aria-valuemax']], ['1', '3']);
  assert.equal(
    run.querySelector('.folder-agent-card__progress-fill').attributes.style,
    'width:33%'
  );

  // The clock moves between polls.
  tickFolderAgentClocks(run, t0 + 12100);
  assert.equal(ticking.textContent, '6 s');
  assert.equal(clock.textContent, '0:12');
  assert.equal(text(installed, '.folder-agent-card__action-time'), '6 s');

  // State words stay for screen readers.
  assert.deepEqual(
    run.querySelectorAll('.folder-agent-card__line-state').map(n => n.textContent),
    ['Working']
  );
});

test('a finished run shows its receipt with links, leaves out empty rows and collapses its steps', () => {
  const t0 = Date.parse('2026-11-09T10:00:00Z');
  const iso = ms => new Date(ms).toISOString();
  const view = folderAgentReportView(
    reported({
      workspace_name: 'Albums',
      route: '/workspaces/albums',
      state: 'set_up',
      actions: [],
      setup: {
        status: 'done',
        started_at: iso(t0),
        finished_at: iso(t0 + 41000),
        receipt: {
          installed: ['Music Project Management 0.5.0', 'Ori REAPER Plugin 0.9.0'],
          home: { name: 'Music Production Home', route: '/workspaces/music-production-home' },
          home_created: true,
          hired: ['Portfolio Manager', 'Library Manager'],
          listed: 6,
          listed_noun: 'songs'
        },
        lines: [
          {
            kind: 'provider',
            step: 'home',
            name: 'Installs Music Project Management',
            state: 'done',
            progress: 'Installed Music Project Management 0.5.0',
            started_at: iso(t0),
            finished_at: iso(t0 + 6000)
          },
          {
            kind: 'place',
            step: 'home',
            name: 'Places Albums inside your Music Production Home',
            state: 'done',
            started_at: iso(t0 + 6000),
            finished_at: iso(t0 + 9000)
          },
          { kind: 'folder', name: 'Nothing in Albums is moved, copied or read', state: 'done' }
        ]
      }
    })
  );
  const card = renderFolderAgentReport(view, stubDocument(), {});
  const run = card.querySelector('.folder-agent-card__run');
  assert.equal(text(run, '.folder-agent-card__run-head'), 'All done · 1 step · 41 s');
  const rows = run.querySelectorAll('.folder-agent-card__receipt-row').map(row => [
    row.dataset.kind,
    row
      .querySelectorAll('.folder-agent-card__receipt-agent-name')
      .map(node => node.textContent)
      .join(' · ') || text(row, '.folder-agent-card__receipt-text'),
    row.querySelector('.folder-agent-card__receipt-link')?.textContent || '',
    row.querySelector('.folder-agent-card__receipt-link')?.href || ''
  ]);
  assert.deepEqual(rows, [
    [
      'installed',
      'Music Project Management 0.5.0 · Ori REAPER Plugin 0.9.0',
      'Plugins',
      '/plugins'
    ],
    ['created', 'Music Production Home', 'Open', '/workspaces/music-production-home'],
    ['hired', 'Portfolio Manager · Library Manager', 'Agents', '/agents'],
    ['listed', '6 songs on the shelf', '', ''],
    ['placed', 'Albums inside your Music Production Home', 'Open Albums', '/workspaces/albums']
  ]);
  // The Placed row opens the place; no second link at the bottom.
  assert.equal(card.querySelector('.folder-agent-card__open'), null);

  // The step collapses to its title and time; a click shows its actions.
  const step = run.querySelector('li');
  const toggle = step.querySelector('.folder-agent-card__line-toggle');
  assert.equal(step.dataset.collapsed, 'true');
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  assert.equal(text(step, '.folder-agent-card__step-time'), '9 s');
  toggle.listeners.click();
  assert.equal(step.dataset.collapsed, 'false');
  assert.equal(toggle.attributes['aria-expanded'], 'true');
});

test('a Group run receipt counts its members; a stopped run shows only what finished', () => {
  const group = folderAgentReportView(
    reported({
      workspace_name: 'Three Drafts',
      route: '/workspaces/three-drafts',
      state: 'set_up',
      actions: [],
      setup: {
        status: 'done',
        receipt: {
          group: true,
          members: [
            { name: 'Draft A', route: '/workspaces/draft-a' },
            { name: 'Draft B', route: '/workspaces/draft-b' },
            { name: 'Draft C', route: 'https://elsewhere.example/x' }
          ]
        },
        lines: [
          { kind: 'promote', step: 'group', name: 'Turns Three Drafts into a group', state: 'done' }
        ]
      }
    })
  );
  const rows = folderAgentReceiptRows(group).map(row => [row.label, row.words]);
  assert.deepEqual(rows, [
    ['Created', '3 workspaces in Three Drafts'],
    ['Placed', 'Three Drafts is now a group with 3 workspaces']
  ]);
  // A route that is not one of the app's workspace pages is never linked.
  assert.deepEqual(
    group.setup.receipt.members.map(m => m.route),
    ['/workspaces/draft-a', '/workspaces/draft-b', '']
  );

  const stopped = folderAgentReportView(
    reported({
      workspace_name: 'Albums',
      route: '/workspaces/albums',
      state: 'set_up',
      actions: ['set_up'],
      setup: {
        status: 'stopped',
        receipt: { installed: ['Music Project Management 0.5.0'] },
        lines: [
          {
            kind: 'provider',
            step: 'home',
            name: 'Installs Music Project Management',
            state: 'done'
          },
          {
            kind: 'home',
            step: 'home',
            name: 'Creates your Music Production Home',
            state: 'failed'
          }
        ]
      }
    })
  );
  const run = renderFolderAgentReport(stopped, stubDocument(), {}).querySelector(
    '.folder-agent-card__run'
  );
  assert.equal(text(run, '.folder-agent-card__run-head'), 'Stopped at step 1 of 1');
  assert.deepEqual(
    run.querySelectorAll('.folder-agent-card__receipt-row').map(row => row.dataset.kind),
    ['installed']
  );
  // A stopped run's steps stay open to show which action failed.
  assert.equal(run.querySelector('li').dataset.collapsed, undefined);
});

test('a run counts only the steps it runs, not a step the plan still marks chosen', () => {
  // The agent recommended the group; the owner ticked the Home instead. The
  // view's plan still marks the group chosen, but the run carries no lines for it.
  const view = folderAgentReportView(
    reported({
      state: 'set_up',
      actions: [],
      plan: {
        digest: 'p',
        runnable: true,
        lines: [],
        steps: [
          { handle: 'group', title: 'Turn Albums into a group', chosen: true },
          { handle: 'home', title: 'Create your Music Production Home', chosen: false }
        ]
      },
      setup: {
        status: 'done',
        lines: [
          { kind: 'home', step: 'home', name: 'Creates your Music Production Home', state: 'done' },
          { kind: 'folder', name: 'Nothing in Albums is moved, copied or read', state: 'done' }
        ]
      }
    })
  );
  const run = renderFolderAgentReport(view, stubDocument(), {}).querySelector(
    '.folder-agent-card__run'
  );
  assert.equal(text(run, '.folder-agent-card__run-head'), 'All done · 1 step');
  assert.deepEqual(
    run.querySelectorAll('li').map(li => li.dataset.step),
    ['home']
  );
});

test('a done action shows its duration; one under a second reads <1 s; no bar once the run ends', () => {
  const t0 = Date.parse('2026-11-09T10:00:00Z');
  const iso = ms => new Date(ms).toISOString();
  const finished = folderAgentReportView(
    reported({
      state: 'set_up',
      actions: [],
      setup: {
        status: 'done',
        started_at: iso(t0),
        lines: [
          {
            kind: 'workspace',
            step: 'tools',
            name: 'Connects REAPER tools to One Song',
            state: 'done',
            progress: 'Connected REAPER tools to One Song',
            started_at: iso(t0),
            finished_at: iso(t0 + 300)
          }
        ]
      }
    })
  );
  const run = renderFolderAgentReport(finished, stubDocument(), {}).querySelector(
    '.folder-agent-card__run'
  );
  assert.equal(text(run, '.folder-agent-card__action-time'), '<1 s');
  assert.equal(run.querySelector('.folder-agent-card__progress'), null);
  assert.equal(run.querySelector('.folder-agent-card__run-clock'), null);
});

test('ticking a step that cannot run with a chosen one unticks the other before asking', async () => {
  const steps = chosen => [
    {
      handle: 'music-production-home',
      title: 'Add Ori Music Demo to your Music Production Home and list its 8 songs',
      chosen: chosen === 'home',
      excludes: 'group'
    },
    {
      handle: 'group',
      title: 'Turn Ori Music Demo into a group with one workspace per project (8)',
      chosen: chosen === 'group',
      excludes: 'music-production-home'
    }
  ];
  const view = folderAgentReportView(
    reported({
      model_sentence: '',
      tools_sentence: '',
      plan: {
        digest: 'p',
        runnable: true,
        source: 'agent',
        words: 'Shelve the songs.',
        selected: ['music-production-home'],
        steps: steps('home'),
        lines: [{ kind: 'library', name: 'Adds Ori Music Demo to your Music Production Home' }]
      }
    })
  );
  const requests = [];
  const fetchImpl = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return {
      ok: true,
      status: 200,
      json: async () => ({
        plan: {
          digest: 'g',
          runnable: true,
          source: 'agent',
          words: 'Shelve the songs.',
          selected: ['group'],
          steps: steps('group'),
          lines: [{ kind: 'promote', name: 'Turns Ori Music Demo into a group' }]
        }
      })
    };
  };
  const card = renderFolderAgentReport(view, stubDocument(), { fetchImpl });
  const group = card.querySelectorAll('input').find(b => b.dataset.stepHandle === 'group');
  group.checked = true;
  await group.listeners.change();
  assert.deepEqual(requests, [{ selected: ['group'] }]);
  assert.deepEqual(
    card
      .querySelectorAll('input')
      .filter(b => b.dataset.stepHandle)
      .map(b => [b.dataset.stepHandle, b.checked]),
    [
      ['group', true],
      ['music-production-home', false]
    ]
  );
  assert.equal(text(card, '.folder-agent-card__line-name'), 'Turns Ori Music Demo into a group');
});

test("the agent's plan shows in its words; Ori's default says why", () => {
  const steps = [
    {
      handle: 'reaper-tools',
      name: 'REAPER tools',
      title: 'Connect REAPER tools to Ori Music Demo',
      chosen: true
    },
    {
      handle: 'group',
      name: 'a group',
      title: 'Turn Ori Music Demo into a group with one workspace per project (8)',
      chosen: false
    }
  ];
  const agent = folderAgentReportView(
    reported({
      model_sentence: '',
      tools_sentence: '',
      plan: {
        digest: 'p',
        runnable: true,
        source: 'agent',
        selected: ['reaper-tools'],
        words: 'Connect REAPER tools first. Leave the Logic sketch alone.',
        words_raw: 'Connect [reaper-tools] first [later]. Leave the Logic sketch alone.',
        steps,
        lines: [
          {
            kind: 'workspace',
            name: 'Connects REAPER tools to Ori Music Demo',
            step: 'reaper-tools'
          }
        ]
      }
    })
  );
  const card = renderFolderAgentReport(agent, stubDocument(), {});
  assert.equal(text(card, '.folder-agent-card__heading'), 'Ori Music Demo Manager recommends');
  // The step the agent named reads as its name, as a chip; an unknown token
  // is left out.
  const words = card.querySelector('.folder-agent-card__words');
  assert.deepEqual(
    words.children.map(node => [node.className, node.textContent, node.dataset.step]),
    [
      ['folder-agent-card__words-text', 'Connect ', undefined],
      ['folder-agent-card__step-chip', 'REAPER tools', 'reaper-tools'],
      ['folder-agent-card__words-text', ' first ', undefined],
      ['folder-agent-card__words-text', '. Leave the Logic sketch alone.', undefined]
    ]
  );
  assert.equal(card.querySelector('.folder-agent-card__stage'), null);
  assert.deepEqual(
    card.querySelectorAll('.folder-agent-card__line').map(n => n.dataset.chosen),
    ['true', 'false']
  );
  assert.equal(text(card, '.folder-agent-card__run-head'), 'Plan · 1 step');
  // No reorder: no note under the words.
  assert.equal(card.querySelector('.folder-agent-card__degraded'), null);

  // Ori ran the tools ahead of the agent's order: one muted line under its words.
  const reordered = folderAgentReportView(
    reported({
      model_sentence: '',
      tools_sentence: '',
      plan: {
        digest: 'r',
        runnable: true,
        source: 'agent',
        selected: ['reaper-tools'],
        words: 'Connect REAPER tools first.',
        reorder_note: 'Ori runs the tools first, so the Home can list what they can open.',
        steps,
        lines: []
      }
    })
  );
  const reorderedRun = renderFolderAgentReport(reordered, stubDocument(), {}).querySelector(
    '.folder-agent-card__run'
  );
  assert.deepEqual(
    reorderedRun.children.slice(0, 3).map(node => node.className),
    ['folder-agent-card__heading', 'folder-agent-card__words', 'folder-agent-card__degraded']
  );
  assert.equal(
    text(reorderedRun, '.folder-agent-card__degraded'),
    'Ori runs the tools first, so the Home can list what they can open.'
  );

  const fallback = folderAgentReportView(
    reported({
      model_sentence: '',
      tools_sentence: '',
      plan: {
        digest: 'd',
        runnable: true,
        source: 'default',
        default_reason: "The agent named no step Ori can run, so this is Ori's default plan.",
        words: 'Nothing needed.',
        selected: ['reaper-tools'],
        steps: steps.slice(0, 1),
        lines: []
      }
    })
  );
  const plainCard = renderFolderAgentReport(fallback, stubDocument(), {});
  const section = plainCard.querySelector('.folder-agent-card__run');
  assert.equal(text(section, '.folder-agent-card__heading'), 'Steps');
  assert.equal(
    text(section, '.folder-agent-card__degraded'),
    "The agent named no step Ori can run, so this is Ori's default plan."
  );
  // The step list replaces Ori's one-line summary.
  assert.equal(plainCard.querySelector('.folder-agent-card__stage'), null);

  // Once set up, the agent's words stay as the why; the boxes are gone.
  const done = folderAgentReportView(
    reported({
      state: 'set_up',
      actions: ['look_further'],
      setup: {
        status: 'done',
        lines: [{ name: 'Connects REAPER tools to Ori Music Demo', state: 'done' }]
      },
      plan: {
        digest: 'p',
        runnable: true,
        source: 'agent',
        words: 'Connect REAPER first.',
        steps,
        lines: []
      }
    })
  );
  const after = renderFolderAgentReport(done, stubDocument(), {});
  assert.equal(text(after, '.folder-agent-card__heading'), 'Ori Music Demo Manager recommended');
  assert.deepEqual(
    after.querySelector('.folder-agent-card__words').children.map(node => node.textContent),
    ['Connect REAPER first.']
  );
  assert.equal(after.querySelector('.folder-agent-card__tool-pick'), null);
});

test('a left-out part shows one muted sentence in its place', () => {
  const view = folderAgentReportView(
    reported({
      left_out: {
        what_it_is: 'Demo Manager left this part out.',
        suggested_goal: 'Demo Manager left this part out.'
      }
    })
  );
  const card = renderFolderAgentReport(view, stubDocument());
  const muted = card
    .querySelectorAll('.folder-agent-card__degraded')
    .map(n => n.textContent)
    .filter(t => t === 'Demo Manager left this part out.');
  // Only "what it is" is on the report card now; the goal is offered later.
  assert.equal(muted.length, 1);
  assert.equal(card.querySelector('.folder-agent-card__what'), null);
});

test('the one question offers folder chips and a one-line answer, both looking further', () => {
  const view = folderAgentReportView(
    reported({
      question: 'Which box should I open first?',
      ask_folders: [
        { name: 'Clients', ref: 'Boxes/Clients' },
        { name: 'Archive', ref: 'Boxes/Archive' }
      ],
      // The lead asked: its folders and answer line send; no look button.
      look_offer: { case: 'question' }
    })
  );
  const calls = [];
  const card = renderFolderAgentReport(view, stubDocument(), {
    onAction: (action, _button, extra) => calls.push([action, extra])
  });
  assert.equal(text(card, '.folder-agent-card__question-text'), 'Which box should I open first?');
  assert.equal(
    card.querySelectorAll('button').filter(b => b.dataset.folderAgentAction === 'look_further')
      .length,
    0
  );
  const chips = card.querySelectorAll('button').filter(b => b.dataset.folderAgentChip);
  assert.deepEqual(
    chips.map(c => c.textContent),
    ['Clients', 'Archive']
  );
  chips[0].listeners.click();
  const answer = card.querySelector('.folder-agent-card__answer').children[0];
  answer.value = 'Start with the clients';
  card
    .querySelectorAll('button')
    .find(b => b.dataset.folderAgentAction === 'answer')
    .listeners.click();
  assert.deepEqual(plain(calls), [
    ['look_further', { folders: ['Boxes/Clients'] }],
    ['look_further', { hint: 'Start with the clients' }]
  ]);
  // Only names are ever shown, never the map's paths.
  assert.ok(!JSON.stringify(card.all().map(n => n.textContent)).includes('Boxes/'));
});

// look-further-with-a-job: the look's button is the server's, named for its
// job, and a report with no job for a look draws none.
test('a report offers a look only where it has a job, under the server’s name for it', () => {
  const buttons = card =>
    card
      .querySelectorAll('button')
      .filter(b => b.dataset.folderAgentAction === 'look_further')
      .map(b => [b.textContent, b.className.includes('btn-primary')]);
  // Folders left unopened: the report names them, the button counts them, and
  // a large folder (never opened) is named apart.
  const folders = folderAgentReportView(
    reported({
      model_sentence: '',
      next_folders: ['ori-rc', 'Filed', 'Klim'],
      large_folders: ['Stems'],
      look_offer: {
        case: 'folders',
        label: 'Look in these 3 folders',
        line: 'Not opened yet: ori-rc, Filed, Klim.',
        folders: 3
      }
    })
  );
  const foldersCard = renderFolderAgentReport(folders, stubDocument());
  assert.deepEqual(
    foldersCard.querySelectorAll('.folder-agent-card__next').map(n => n.textContent),
    ['Not opened yet: ori-rc, Filed, Klim', 'Too large to open: Stems']
  );
  assert.deepEqual(buttons(foldersCard), [['Look in these 3 folders', false]]);
  // A look that failed: Try again, the card's one primary button.
  const failed = folderAgentReportView({
    workspace_id: 'ws-1',
    folder_name: 'Downloads',
    agent_name: 'Downloads Manager',
    state: 'failed',
    failure: 'Ori could not list this folder.',
    actions: ['look_further'],
    look_offer: { case: 'retry', label: 'Try again' }
  });
  const failedCard = renderFolderAgentReport(failed, stubDocument());
  assert.deepEqual(buttons(failedCard), [['Try again', true]]);
  assert.equal(failedCard.querySelectorAll('.btn-primary').length, 1);
  // Nothing left to look at: no look button, not even a nameless one.
  const done = folderAgentReportView(
    reported({ model_sentence: '', actions: ['set_up', 'keep'], look_offer: null })
  );
  const doneCard = renderFolderAgentReport(done, stubDocument());
  assert.deepEqual(buttons(doneCard), []);
  assert.ok(!doneCard.all().some(node => /Look further/.test(node.textContent || '')));
});

// look-further-with-a-job: every finished report says when its look was, in
// the reader's own time, and never guesses.
test('the report says when the look was: today at a time, or on a date', () => {
  const now = new Date(2026, 11, 10, 18, 30).getTime();
  assert.equal(
    folderAgentLookedLine(new Date(2026, 11, 10, 14, 5).getTime(), now),
    'Looked today at 14:05'
  );
  assert.equal(
    folderAgentLookedLine(new Date(2026, 11, 10, 9, 7).getTime(), now),
    'Looked today at 09:07'
  );
  assert.equal(
    folderAgentLookedLine(new Date(2026, 11, 6, 23, 59).getTime(), now),
    'Looked on 6 December'
  );
  assert.equal(
    folderAgentLookedLine(new Date(2025, 11, 31, 12, 0).getTime(), now),
    'Looked on 31 December 2025'
  );
  assert.equal(folderAgentLookedLine(0, now), '');
  assert.equal(folderAgentLookedLine(undefined, now), '');

  const lookedAt = new Date(2026, 11, 10, 14, 5);
  const looked = card => text(card, '.folder-agent-card__looked');
  // Beside the lead's words: right after its sentence.
  const view = folderAgentReportView(
    reported({ what_it_is: 'Five albums of songs.', looked_at: lookedAt.toISOString() })
  );
  const card = renderFolderAgentReport(view, stubDocument(), { now });
  assert.equal(looked(card), 'Looked today at 14:05');
  const order = card.children.map(node => node.className);
  assert.equal(
    order.indexOf('folder-agent-card__looked'),
    order.indexOf('folder-agent-card__what') + 1
  );
  // The balloon on the Map carries it too.
  const balloon = renderFolderAgentReport(view, stubDocument(), { now, compact: true });
  assert.equal(looked(balloon), 'Looked today at 14:05');
  // A time the server does not know, a look in progress and a failed look show
  // none (the server sends no time for them).
  for (const raw of [
    reported({ what_it_is: 'Five albums of songs.' }),
    reported({ state: 'looking', looked_at: undefined }),
    { workspace_id: 'ws-1', state: 'failed', failure: 'Ori could not list this folder.' }
  ]) {
    const quiet = renderFolderAgentReport(folderAgentReportView(raw), stubDocument(), { now });
    assert.equal(quiet.querySelector('.folder-agent-card__looked'), null);
  }
});

test('a stale Documents look promises no look that would not refresh it', () => {
  const view = folderAgentReportView(
    reported({
      model_sentence: '',
      root_policy: 'documents_inbox',
      filing_review_hint: 'stale',
      actions: ['set_up'],
      look_offer: null
    })
  );
  const card = renderFolderAgentReport(view, stubDocument());
  const notes = card.querySelectorAll('.folder-agent-card__note').map(n => n.textContent);
  assert.doesNotMatch(notes.join(' '), /filing/i);
  assert.ok(!notes.some(note => /Look again/.test(note)));
});

test('after Set it up the receipt offers Start this for the first ticket', () => {
  const view = folderAgentReportView(
    reported({
      state: 'set_up',
      actions: ['start_next', 'look_further'],
      next_ticket: { id: 't1', title: 'List the five songs saved most recently.', started: false },
      setup: { status: 'done', lines: [{ name: 'Installs tools', state: 'done' }] }
    })
  );
  assert.deepEqual(
    view.actions.map(a => a.label),
    ['Start this', 'Ask Ori Music Demo Manager to look']
  );
  const card = renderFolderAgentReport(view, stubDocument());
  assert.equal(
    text(card, '.folder-agent-card__next-ticket'),
    'First ticket: List the five songs saved most recently.'
  );
  assert.equal(
    folderAgentActionPath('ws-1', 'start_next'),
    '/api/personal-assistant/folder-agent/ws-1/start-next'
  );
});

test('Create Workspace mounts the same card, and Start swaps in the receipt', async () => {
  const doc = stubDocument();
  const host = doc.createElement('section');
  host.hidden = true;
  const sent = [];
  const fetchImpl = async (url, init = {}) => {
    sent.push([url, init.body ? JSON.parse(init.body) : null]);
    const json = url.endsWith('/choose')
      ? {
          card: {
            choice_token: 'tok',
            folder_name: 'Songs',
            title: 'Hire an agent for Songs',
            brief: "Find out what's here and set it up"
          }
        }
      : url.endsWith('/start')
        ? { folder_agent: reported({ workspace_id: 'ws-9', state: 'looking' }) }
        : { folder_agent: reported({ workspace_id: 'ws-9' }) };
    return { ok: true, status: url.endsWith('/start') ? 201 : 200, json: async () => json };
  };
  const started = [];
  const result = await mountFolderAgentChoice(
    host,
    { chip: 'downloads' },
    { doc, fetchImpl, onStarted: view => started.push(view.workspace_id) }
  );
  assert.equal(result.card.title, 'Hire an agent for Songs');
  assert.equal(host.hidden, false);
  assert.equal(text(host, '.folder-agent-card__title'), 'Hire an agent for Songs');
  assert.equal(host.querySelector('textarea').value, "Find out what's here and set it up");
  await host.querySelector('.folder-agent-card__start').listeners.click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(started, ['ws-9']);
  assert.deepEqual(plain(sent.slice(0, 2)), [
    ['/api/personal-assistant/folder-agent/choose', { chip: 'downloads' }],
    [
      '/api/personal-assistant/folder-agent/start',
      {
        choice_token: 'tok',
        brief: "Find out what's here and set it up",
        hire: { name: 'Songs Manager', mandate: '', character: '' }
      }
    ]
  ]);
  assert.equal(sent[2][0], '/api/personal-assistant/folder-agent/ws-9');
  assert.equal(text(host, '.folder-agent-card__facts'), reported().facts_line);

  const refused = doc.createElement('section');
  refused.hidden = true;
  const answer = await mountFolderAgentChoice(
    refused,
    { chip: 'desktop' },
    {
      doc,
      fetchImpl: async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: 'That folder is not on this computer' })
      })
    }
  );
  assert.deepEqual(answer, { error: 'That folder is not on this computer' });
  assert.equal(refused.hidden, true);
});

test('the workspace page mount follows a look until the report arrives', async () => {
  const doc = stubDocument();
  const host = doc.createElement('section');
  host.hidden = true;
  const states = [
    reported({ state: 'looking', progress_line: 'Looking around · 3 entries' }),
    reported()
  ];
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ folder_agent: states.shift() || reported() })
  });
  await mountWorkspaceFolderAgent(host, 'ws-1', { doc, fetchImpl, pollMs: 1 });
  assert.equal(host.hidden, false);
  assert.equal(text(host, '.folder-agent-card__receipt'), 'Looking around · 3 entries');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(text(host, '.folder-agent-card__facts'), reported().facts_line);
  const none = doc.createElement('section');
  await mountWorkspaceFolderAgent(none, 'ws-2', {
    doc,
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) })
  });
  assert.equal(none.hidden, true);
});

test('the compact card drops its title and keeps the plan and actions with their handlers', () => {
  const view = folderAgentReportView(
    reported({
      suggested_goal: 'Finish one song a week',
      plan: { digest: 'd1', runnable: true, selected: [], lines: [], steps: [] }
    })
  );
  const actions = [];
  const card = renderFolderAgentReport(view, stubDocument(), {
    compact: true,
    onAction: id => actions.push(id)
  });
  assert.ok(card.className.includes('folder-agent-card--compact'));
  assert.equal(card.querySelector('.folder-agent-card__title'), null);
  assert.equal(card.querySelector('.folder-agent-card__goal-input'), null);
  const buttons = card.querySelectorAll('button').filter(b => b.dataset.folderAgentAction);
  assert.deepEqual(
    buttons.map(b => b.dataset.folderAgentAction),
    ['set_up', 'keep', 'look_further'].filter(id => view.actions.some(a => a.id === id))
  );
  buttons[buttons.length - 1].listeners.click();
  assert.equal(actions.length, 1);
  const full = renderFolderAgentReport(view, stubDocument());
  assert.ok(full.querySelector('.folder-agent-card__title'));
  // While it looks, the balloon's header carries the line: no receipt.
  const looking = renderFolderAgentReport(
    folderAgentReportView(
      reported({ state: 'looking', progress_line: 'Looking around · 3 entries' })
    ),
    stubDocument(),
    { compact: true }
  );
  assert.equal(looking.querySelector('.folder-agent-card__receipt'), null);
  assert.equal(text(looking, '.folder-agent-card__workspace'), 'Workspace Ori Music Demo');
});

test('the workspace page mount hands each view to a presenter that may draw the host', async () => {
  const doc = stubDocument();
  const host = doc.createElement('section');
  const seen = [];
  const presenter = {
    present(args) {
      seen.push(args && { state: args.view.state, previous: args.previous?.state || '' });
      if (!args) return false;
      args.host.replaceChildren(args.card(true));
      return true;
    }
  };
  const states = [reported({ state: 'looking' }), reported()];
  const fetchImpl = async () => okJSONBody({ folder_agent: states.shift() || reported() });
  await mountWorkspaceFolderAgent(host, 'ws-1', { doc, fetchImpl, pollMs: 1, presenter });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(seen.slice(0, 2), [
    { state: 'looking', previous: '' },
    { state: 'reported', previous: 'looking' }
  ]);
  assert.ok(host.children[0].className.includes('folder-agent-card--compact'));
});

const okJSONBody = body => ({ ok: true, status: 200, json: async () => body });

// A Set it up run in progress, and the same run finished.
const settingUp = (overrides = {}) =>
  reported({
    state: 'setting_up',
    actions: [],
    plan: { digest: 'd1', runnable: true, selected: ['reaper-tools'], lines: [], steps: [] },
    setup: {
      status: 'running',
      lines: [{ kind: 'integration', step: 'reaper-tools', name: 'REAPER tools', state: 'working' }]
    },
    ...overrides
  });
const setUp = (overrides = {}) =>
  settingUp({
    state: 'set_up',
    setup: {
      status: 'done',
      finished_at: '2026-11-08T12:00:00Z',
      lines: [{ kind: 'integration', step: 'reaper-tools', name: 'REAPER tools', state: 'done' }]
    },
    ...overrides
  });
const okJSON = body => ({ ok: true, status: 200, json: async () => body });

// untilTrue waits, up to five seconds, for a condition a background poll makes
// true, and fails loudly instead of hanging when it never does.
async function untilTrue(condition) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail('timed out waiting for the poll');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test('a placement line newly done tells Home to build the place; other polls do not', async () => {
  const lines = (...states) =>
    [
      { kind: 'provider', name: 'Installs Music Project Management' },
      { kind: 'home', name: 'Creates your Music Production Home' },
      { kind: 'place', name: 'Places Albums inside your Music Production Home' }
    ].map((line, i) => ({ ...line, state: states[i] || 'waiting' }));
  const view = (...states) => ({ setup: { lines: lines(...states) } });
  assert.equal(
    placementLinesDone(view('working'), view('done')),
    false,
    'an install is no placement'
  );
  assert.equal(placementLinesDone(view('done', 'working'), view('done', 'done')), true);
  assert.equal(placementLinesDone(view('done', 'done'), view('done', 'done', 'working')), false);
  assert.equal(
    placementLinesDone(view('done', 'done', 'working'), view('done', 'done', 'done')),
    true
  );
  assert.equal(placementLinesDone(null, view('done', 'done')), true);

  // Followed through polls: one event per placement, carrying the flag.
  const events = [];
  const previousWindow = globalThis.window;
  const previousEvent = globalThis.CustomEvent;
  globalThis.CustomEvent = class {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  globalThis.window = { dispatchEvent: event => events.push(event) };
  try {
    const polls = [
      { ...settingUp(), ...view('done', 'working') },
      { ...settingUp(), ...view('done', 'done', 'working') },
      { ...settingUp(), ...view('done', 'done', 'working') },
      { ...setUp(), ...view('done', 'done', 'done') }
    ];
    const stop = followFolderAgent(
      { ...settingUp(), ...view('working') },
      { fetchImpl: async () => okJSON({ folder_agent: polls.shift() || null }), pollMs: 1 }
    );
    // Wait for the follower to have taken all four polls, not for a guessed
    // 25 ms (a saturated machine is slower than that), then let the last one land.
    await untilTrue(() => polls.length === 0);
    await settle();
    stop();
  } finally {
    globalThis.window = previousWindow;
    globalThis.CustomEvent = previousEvent;
  }
  assert.deepEqual(
    events.map(event => [event.type, event.detail.placement]),
    [
      ['ori:folder-agent-changed', true],
      ['ori:folder-agent-changed', true]
    ]
  );
});

test('a refused status poll replaces the running clock and cannot replay setup', async () => {
  const chat = { session_id: 'thread', message_id: 'report' };
  let requests = 0;
  const views = [];
  const stop = followFolderAgent(
    { ...settingUp(), chat },
    {
      fetchImpl: async (_path, options) => {
        assert.equal(options.method || 'GET', 'GET');
        requests++;
        return { ok: false, status: 409, json: async () => ({}) };
      },
      pollMs: 1,
      onView: (next, finished) => {
        assert.equal(finished, false);
        views.push(next);
      }
    }
  );
  await untilTrue(() => views.length === 1);
  await settle();
  stop();
  assert.equal(requests, 1);
  assert.deepEqual(views[0], {
    workspace_id: settingUp().workspace_id,
    state: 'status_unavailable',
    chat
  });
  const card = renderFolderAgentReport(folderAgentReportView(views[0]), stubDocument());
  assert.match(card.children[0].textContent, /could not be verified/);
  assert.equal(card.querySelectorAll('button').length, 0);
});

test('every follower of a run announces a placement through one helper, before it opens the place', async () => {
  const events = [];
  const previousWindow = globalThis.window;
  const previousEvent = globalThis.CustomEvent;
  globalThis.CustomEvent = class {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  globalThis.window = { dispatchEvent: event => events.push(event) };
  try {
    const was = {
      workspace_id: 'ws-1',
      setup: { lines: [{ kind: 'place', name: 'P', state: 'working' }] }
    };
    const now = {
      workspace_id: 'ws-1',
      setup: { lines: [{ kind: 'place', name: 'P', state: 'done' }] }
    };
    assert.equal(notifyPlacement(was, was), false);
    assert.equal(notifyPlacement(was, now), true);
  } finally {
    globalThis.window = previousWindow;
    globalThis.CustomEvent = previousEvent;
  }
  assert.deepEqual(
    events.map(event => [event.type, event.detail]),
    [['ori:folder-agent-changed', { workspaceID: 'ws-1', placement: true }]]
  );

  // The Home drawer follows its own poll; it must announce the same way, and
  // before its run's end opens the place, so the open waits for the motion.
  const drawer = readFileSync(new URL('./personal-assistant-folder.js', import.meta.url), 'utf8');
  const poll = drawer.slice(drawer.indexOf('function scheduleAgentPoll()'));
  assert.match(poll, /notifyPlacement\(view, next\);/);
  assert.ok(
    poll.indexOf('notifyPlacement(view, next)') < poll.indexOf('openFolderAgentPlace(next)'),
    'the map is told before the place is opened'
  );
});

test('opening the place waits for Home to finish building it, or one second', async () => {
  const went = [];
  let release;
  const motion = {
    whenMotionSettled: maxMs => {
      assert.equal(maxMs, 1000);
      return new Promise(resolve => (release = resolve));
    }
  };
  assert.equal(
    openFolderAgentPlace(
      { route: '/workspaces/albums' },
      { navigate: route => went.push(route), delayMs: 0, motion }
    ),
    true
  );
  await settle();
  assert.deepEqual(went, [], 'it does not leave while the map still moves');
  release();
  await settle();
  assert.deepEqual(went, ['/workspaces/albums']);

  // Without a map (the workspace page), it goes on its own beat.
  const direct = [];
  openFolderAgentPlace(
    { route: '/workspaces/albums' },
    { navigate: r => direct.push(r), delayMs: 0, motion: null }
  );
  assert.deepEqual(direct, ['/workspaces/albums']);
});

test('a run watched to its end says it is opening the place and goes there; a stopped one stays', async () => {
  assert.equal(setupFinished(settingUp(), setUp()), true);
  assert.equal(
    setupFinished(settingUp(), setUp({ setup: { status: 'stopped', lines: [] } })),
    false
  );
  assert.equal(setupFinished(reported(), setUp()), false);
  assert.equal(
    openFolderAgentPlace({ route: '' }, { navigate: () => assert.fail('no route') }),
    false
  );

  const doc = stubDocument();
  const host = doc.createElement('section');
  const states = [settingUp(), setUp()];
  const went = [];
  await mountWorkspaceFolderAgent(host, 'ws-1', {
    doc,
    fetchImpl: async () => okJSON({ folder_agent: states.shift() || null }),
    pollMs: 1,
    openDelayMs: 0,
    navigate: route => went.push(route)
  });
  assert.equal(text(host, '.folder-agent-card__title'), 'Setting up Ori Music Demo');
  assert.equal(text(host, '.folder-agent-card__open'), 'Open Ori Music Demo');
  await settle();
  assert.equal(text(host, '.folder-agent-card__title'), 'Ori Music Demo is set up');
  assert.equal(text(host, '.folder-agent-card__opening'), 'Opening Ori Music Demo…');
  assert.equal(host.querySelector('.folder-agent-card__opening').attributes.role, 'status');
  assert.equal(host.querySelector('.folder-agent-card__open'), null);
  assert.deepEqual(went, ['/workspaces/ori-music-demo']);

  // A run that stopped keeps the card and its link; nothing opens.
  const stopped = doc.createElement('section');
  const halts = [settingUp(), setUp({ setup: { status: 'stopped', lines: [] } })];
  const stayed = [];
  await mountWorkspaceFolderAgent(stopped, 'ws-1', {
    doc,
    fetchImpl: async () => okJSON({ folder_agent: halts.shift() || null }),
    pollMs: 1,
    openDelayMs: 0,
    navigate: route => stayed.push(route)
  });
  await settle();
  assert.equal(text(stopped, '.folder-agent-card__open'), 'Open Ori Music Demo');
  assert.equal(stopped.querySelector('.folder-agent-card__opening'), null);
  assert.deepEqual(stayed, []);

  // A page that wants to stay (openPlace: false) is left where it is.
  const staying = doc.createElement('section');
  const runs = [settingUp(), setUp()];
  await mountWorkspaceFolderAgent(staying, 'ws-1', {
    doc,
    fetchImpl: async () => okJSON({ folder_agent: runs.shift() || null }),
    pollMs: 1,
    openPlace: false,
    openDelayMs: 0,
    navigate: () => assert.fail('the page asked to stay')
  });
  await settle();
  assert.equal(text(staying, '.folder-agent-card__open'), 'Open Ori Music Demo');
});

test('a run that ran the Home step lands in the Home, named on the line; others keep the folder', async () => {
  const HOME_ROUTE =
    '/workspaces/music-production-home?mode=map&setup_beside=ws-1&setup_projects=1';
  const landing = { route: HOME_ROUTE, name: 'Music Production Home' };
  // Raw views (the drawer's poll) and report views (the card) alike.
  assert.deepEqual(
    folderAgentDestination({ route: '/workspaces/albums', workspace_name: 'Albums', landing }),
    { route: HOME_ROUTE, name: 'Music Production Home', landing: true }
  );
  assert.deepEqual(folderAgentDestination(folderAgentReportView(setUp({ landing }))), {
    route: HOME_ROUTE,
    name: 'Music Production Home',
    landing: true
  });
  assert.deepEqual(
    folderAgentDestination({ route: '/workspaces/albums', workspace_name: 'Albums' }),
    {
      route: '/workspaces/albums',
      name: 'Albums',
      landing: false
    }
  );
  // A landing off the app's own pages is never followed.
  assert.equal(
    folderAgentDestination({
      route: '/workspaces/albums',
      landing: { route: 'https://x.example/' }
    }).route,
    '/workspaces/albums'
  );
  const raw = [];
  openFolderAgentPlace(
    { route: '/workspaces/albums', landing },
    { navigate: r => raw.push(r), delayMs: 0, motion: null }
  );
  assert.deepEqual(raw, [HOME_ROUTE]);

  const doc = stubDocument();
  const host = doc.createElement('section');
  const states = [settingUp(), setUp({ landing })];
  const went = [];
  await mountWorkspaceFolderAgent(host, 'ws-1', {
    doc,
    fetchImpl: async () => okJSON({ folder_agent: states.shift() || null }),
    pollMs: 1,
    openDelayMs: 0,
    navigate: route => went.push(route)
  });
  await settle();
  assert.equal(text(host, '.folder-agent-card__opening'), 'Opening Music Production Home…');
  assert.deepEqual(went, [HOME_ROUTE]);
});

test('Needs you follows a Set it up in place until it ends, then opens the place', async () => {
  const doc = stubDocument();
  const host = doc.createElement('div');
  const polls = [setUp()];
  const posts = [];
  let done = 0;
  const went = [];
  const fetchImpl = async (url, init) => {
    if (init?.method === 'POST') {
      posts.push(url);
      return okJSON({ folder_agent: settingUp() });
    }
    return okJSON({ folder_agent: polls.shift() || null });
  };
  const items = [
    {
      kind: 'folder_agent_report',
      folder_agent: reported({
        plan: { digest: 'd1', runnable: true, selected: [], lines: [], steps: [] }
      })
    }
  ];
  mountFolderAgentReports(host, items, {
    doc,
    fetchImpl,
    pollMs: 1,
    openDelayMs: 0,
    navigate: route => went.push(route),
    onDone: () => done++
  });
  const setUpButton = host
    .querySelectorAll('button')
    .find(button => button.dataset.folderAgentAction === 'set_up');
  await setUpButton.listeners.click();
  assert.deepEqual(posts, ['/api/personal-assistant/folder-agent/ws-1/setup']);
  assert.equal(done, 1);
  // The run replaced the report in place, and the card follows it.
  assert.equal(host.children.length, 1);
  assert.equal(text(host, '.folder-agent-card__title'), 'Setting up Ori Music Demo');
  // Today's reload lists the run among the working, not the reports: the
  // card leaves the list, the run is still watched, and the place opens.
  assert.equal(
    mountFolderAgentReports(host, [], {
      doc,
      fetchImpl,
      pollMs: 1,
      openDelayMs: 0,
      navigate: route => went.push(route),
      onDone: () => done++
    }),
    0
  );
  assert.equal(host.children.length, 0);
  await settle();
  assert.deepEqual(went, ['/workspaces/ori-music-demo']);
  // Leaving the page, the list is not reloaded under the user.
  assert.equal(done, 1);

  // A report that stays listed is redrawn in place as its run ends.
  const kept = doc.createElement('div');
  const laterPolls = [settingUp(), setUp()];
  const stayed = [];
  mountFolderAgentReports(kept, [{ kind: 'folder_agent_report', folder_agent: settingUp() }], {
    doc,
    fetchImpl: async () => okJSON({ folder_agent: laterPolls.shift() || null }),
    pollMs: 1,
    openDelayMs: 0,
    navigate: route => stayed.push(route),
    onDone: () => done++
  });
  // The poll ends the run in the background: wait for the end, not for a fixed
  // moment (a saturated machine took longer than a short sleep).
  await untilTrue(
    () =>
      stayed.length > 0 && text(kept, '.folder-agent-card__title') === 'Ori Music Demo is set up'
  );
  assert.equal(kept.children.length, 1);
  assert.equal(text(kept, '.folder-agent-card__title'), 'Ori Music Demo is set up');
  assert.equal(text(kept, '.folder-agent-card__opening'), 'Opening Ori Music Demo…');
  assert.deepEqual(stayed, ['/workspaces/ori-music-demo']);
});

test('Downloads keeps factual counts and saved project holders but not project setup', () => {
  for (const project_holders of [
    undefined,
    { report_key: 'old-key', rows: [{ index: 2, name: 'ori-rc', count: 2, kinds: '2 songs' }] }
  ]) {
    const view = folderAgentReportView(
      JSON.parse(
        JSON.stringify(
          reported({
            root_policy: 'downloads_inbox',
            folder_name: 'Inbox alias',
            explore_folder: true, // An older report can still carry the old flag.
            policy_note: 'Downloads stays an inbox.',
            what_it_is: 'Set up the project folders.',
            project_holders
          })
        )
      )
    );
    const card = renderFolderAgentReport(view, stubDocument());
    assert.equal(text(card, '.folder-agent-card__facts'), view.facts);
    assert.equal(
      card.querySelectorAll('a').some(node => node.textContent === 'Explore a project folder…'),
      false
    );
    assert.equal(
      card.querySelectorAll('button').some(node => node.textContent === 'Set up ori-rc'),
      false
    );
    assert.equal(
      card.querySelectorAll('.folder-agent-card__holder-row').length,
      project_holders ? 1 : 0
    );
    if (project_holders) {
      const row = card.querySelector('.folder-agent-card__holder-row');
      assert.equal(text(row, 'strong'), 'ori-rc');
      assert.equal(text(row, 'p'), '2 songs');
    }
  }
});

test('Desktop and Documents keep their chooser even with Downloads as a display name', () => {
  for (const root_policy of ['desktop_inbox', 'documents_inbox']) {
    const view = folderAgentReportView(
      reported({
        root_policy,
        folder_name: 'Downloads',
        policy_note: 'Confirm folder access separately.',
        explore_folder: true,
        project_holders: {
          report_key: 'key',
          rows: [{ index: 2, name: 'ori-rc', kinds: '2 songs' }]
        },
        what_it_is: 'The agent found projects here.',
        plan: { digest: 'fresh', runnable: true, selected: ['file-curator'], steps: [], lines: [] }
      })
    );
    const card = renderFolderAgentReport(view, stubDocument());
    assert.equal(text(card, '.folder-agent-card__facts'), view.facts);
    assert.equal(text(card, '.folder-agent-card__note'), view.policyNote);
    const link = card
      .querySelectorAll('a')
      .find(node => node.textContent === 'Explore a project folder…');
    assert.equal(link.href, '/?panel=today&folder=show');
    assert.equal(link.attributes.tabindex, undefined);
    assert.deepEqual(link.listeners, {}); // Navigation only: no mutation or automatic selection.
    assert.ok(card.querySelectorAll('button').some(node => node.textContent === 'Set up ori-rc'));
  }
});

test('ordinary reports do not acquire an inbox policy or project-folder action', () => {
  const view = folderAgentReportView(reported());
  assert.equal(view.policyNote, '');
  assert.equal(view.exploreFolder, false);
  const card = renderFolderAgentReport(view, stubDocument());
  assert.equal(
    card.querySelectorAll('a').some(node => node.textContent === 'Explore a project folder…'),
    false
  );
});

// The install block (confirm-and-visible-installs FR13–FR22): the plugins the
// ticked steps install, a marker beside each step that installs, and a
// button that says how many it installs.
const installSteps = chosen => [
  {
    handle: 'reaper-tools',
    kind: 'integration',
    name: 'REAPER tools',
    title: 'Install REAPER tools and connect them to Ori Music Demo',
    chosen: chosen.includes('reaper-tools')
  },
  {
    handle: 'music-production-home',
    kind: 'home',
    name: 'Music Production Home',
    title: 'Create your Music Production Home and put Ori Music Demo on its shelf (8 songs)',
    chosen: chosen.includes('music-production-home')
  }
];
const reaperInstall = {
  step: 'reaper-tools',
  line: 'integration',
  name: 'REAPER tools',
  version: '0.9.1',
  publisher: 'Ori',
  source_label: 'johnjallday/reaper-plugin',
  source_url: 'https://github.com/johnjallday/reaper-plugin',
  why: 'Lets the agent work with the REAPER songs here.',
  app_sentence: 'REAPER is on this Mac; its Ori tools are not yet.'
};
const providerInstall = {
  step: 'music-production-home',
  line: 'provider',
  name: 'Music Project Management',
  publisher: 'Ori',
  source_label: 'johnjallday/music-project-management',
  source_url: 'https://github.com/johnjallday/music-project-management',
  why: 'Provides your Music Production Home.'
};
const installPlan = chosen => ({
  digest: chosen.join('+'),
  runnable: chosen.length > 0,
  source: 'default',
  selected: chosen,
  steps: installSteps(chosen),
  installs: [
    chosen.includes('reaper-tools') ? reaperInstall : null,
    chosen.includes('music-production-home') ? providerInstall : null
  ].filter(Boolean),
  lines: [
    chosen.includes('reaper-tools')
      ? { kind: 'integration', name: 'Installs REAPER tools', step: 'reaper-tools' }
      : null,
    chosen.includes('reaper-tools')
      ? { kind: 'workspace', name: 'Connects REAPER tools to Ori Music Demo', step: 'reaper-tools' }
      : null,
    chosen.includes('music-production-home')
      ? {
          kind: 'provider',
          name: 'Installs Music Project Management',
          step: 'music-production-home'
        }
      : null,
    chosen.includes('music-production-home')
      ? { kind: 'home', name: 'Creates your Music Production Home', step: 'music-production-home' }
      : null,
    { kind: 'folder', name: 'Nothing in Ori Music Demo is moved, copied or read.' }
  ].filter(Boolean)
});
const installCard = (chosen, options = {}) =>
  renderFolderAgentReport(
    folderAgentReportView(
      reported({ model_sentence: '', tools_sentence: '', plan: installPlan(chosen) })
    ),
    stubDocument(),
    options
  );

test('the button names plugin installation once, without recounting: Set it up at none', () => {
  assert.equal(folderAgentSetUpLabel({ installs: [] }), 'Set it up');
  assert.equal(folderAgentSetUpLabel(null), 'Set it up');
  assert.equal(folderAgentSetUpLabel({ installs: [{}] }), 'Install plugins & set up');
  assert.equal(folderAgentSetUpLabel({ installs: [{}, {}] }), 'Install plugins & set up');
  // The lead looked and opened everything: the report offers no look.
  const view = folderAgentReportView(
    reported({
      model_sentence: '',
      tools_sentence: '',
      actions: ['set_up', 'keep'],
      look_offer: null,
      plan: installPlan(['reaper-tools'])
    })
  );
  assert.deepEqual(
    view.actions.map(a => a.label),
    ['Install plugins & set up', 'Keep the folder as it is']
  );
  const nothingToInstall = folderAgentReportView(
    reported({
      model_sentence: '',
      tools_sentence: '',
      plan: { ...installPlan(['reaper-tools']), installs: [] }
    })
  );
  assert.equal(nothingToInstall.actions[0].label, 'Set it up');
});

test('the install block lists each plugin with its release, source and why; no block at none', () => {
  const doc = stubDocument();
  doc.defaultView = { PluginLifecycle: { icon: () => doc.createElement('svg') } };
  const card = renderFolderAgentReport(
    folderAgentReportView(
      reported({
        model_sentence: '',
        tools_sentence: '',
        plan: installPlan(['reaper-tools', 'music-production-home'])
      })
    ),
    doc
  );
  const block = card.querySelector('.folder-agent-card__installs');
  assert.equal(block.querySelectorAll('svg').length, 2);
  assert.equal(text(block, '.folder-agent-card__heading'), 'Downloads and installs 2 plugins');
  const rows = block.querySelectorAll('.folder-agent-card__install');
  assert.deepEqual(
    rows.map(row => [row.dataset.step, text(row, '.folder-agent-card__line-name')]),
    [
      ['reaper-tools', 'REAPER tools'],
      ['music-production-home', 'Music Project Management']
    ]
  );
  // Name and version; a version the host does not know yet says so.
  assert.equal(text(rows[0], '.folder-agent-card__install-version'), '0.9.1');
  assert.equal(text(rows[1], '.folder-agent-card__install-version'), 'latest reviewed release');
  // Reviewed release, the publisher, the source in a new tab, and Plugins.
  const links = rows[0].querySelectorAll('a');
  assert.deepEqual(
    links.map(a => [a.textContent, a.href, a.target || '']),
    [
      ['johnjallday/reaper-plugin', 'https://github.com/johnjallday/reaper-plugin', '_blank'],
      ['Plugins', '/plugins', '']
    ]
  );
  assert.equal(links[0].rel, 'noopener noreferrer');
  assert.equal(text(rows[0], '.folder-agent-card__install-review'), 'Reviewed release');
  assert.equal(text(rows[0], '.folder-agent-card__install-publisher'), 'Ori');
  assert.deepEqual(
    rows[0].querySelectorAll('.folder-agent-card__line-detail').map(n => n.textContent),
    [
      'Lets the agent work with the REAPER songs here.',
      'REAPER is on this Mac; its Ori tools are not yet.'
    ]
  );
  // Value leads attribution: name/version, why, application, muted source.
  assert.equal(rows[0].children.at(-1).className, 'folder-agent-card__install-source');
  assert.equal(rows[0].children[1].textContent, 'Lets the agent work with the REAPER songs here.');
  // No state before a run.
  assert.equal(rows[0].dataset.state, undefined);
  assert.equal(rows[0].querySelector('.folder-agent-card__line-state'), null);
  // The install lines are not repeated among the steps' actions; each step
  // that installs carries a marker beside its title.
  assert.deepEqual(
    card.querySelectorAll('.folder-agent-card__action-name').map(n => n.textContent),
    ['Connects REAPER tools to Ori Music Demo', 'Creates your Music Production Home']
  );
  assert.deepEqual(
    card.querySelectorAll('.folder-agent-card__install-marker').map(n => n.textContent),
    ['Installs 1 plugin', 'Installs 1 plugin']
  );
  // The block sits between the steps and the assurance note, above the buttons.
  const run = card.querySelector('.folder-agent-card__run');
  const kinds = run.children.map(n => n.className.split(' ')[0]);
  assert.ok(
    kinds.indexOf('folder-agent-card__plan') < kinds.indexOf('folder-agent-card__installs')
  );
  assert.ok(
    kinds.indexOf('folder-agent-card__installs') < kinds.indexOf('folder-agent-card__line')
  );

  assert.equal(installCard([]).querySelector('.folder-agent-card__installs'), null);
});

test('a search add-on reads Found by search with its marketplace in place of the review', () => {
  const plan = {
    ...installPlan([]),
    runnable: true,
    selected: ['mix-kit'],
    steps: [
      { handle: 'mix-kit', kind: 'add_on', name: 'Mix Kit', title: 'Install Mix Kit', chosen: true }
    ],
    installs: [
      {
        step: 'mix-kit',
        line: 'add_on',
        name: 'Mix Kit',
        search: true,
        marketplace: 'Community',
        why: 'Mixes.'
      }
    ],
    lines: [{ kind: 'add_on', name: 'Installs Mix Kit · found by search', step: 'mix-kit' }]
  };
  const card = renderFolderAgentReport(
    folderAgentReportView(reported({ model_sentence: '', tools_sentence: '', plan })),
    stubDocument(),
    {}
  );
  const row = card.querySelector('.folder-agent-card__install');
  assert.equal(text(row, '.folder-agent-card__tool-label'), 'Found by search · Community');
  assert.equal(row.querySelector('.folder-agent-card__install-review'), null);
  assert.deepEqual(
    row.querySelectorAll('a').map(a => a.textContent),
    ['Plugins']
  );
});

test('unticking a step updates the block, the markers and the button from the same re-plan', async () => {
  const requests = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    return { ok: true, status: 200, json: async () => ({ plan: installPlan(body.selected) }) };
  };
  const card = installCard(['reaper-tools', 'music-production-home'], { fetchImpl });
  const setUp = card.querySelectorAll('button').find(b => b.dataset.folderAgentAction === 'set_up');
  assert.equal(setUp.textContent, 'Install plugins & set up');
  const home = card
    .querySelectorAll('input')
    .find(b => b.dataset.stepHandle === 'music-production-home');
  home.checked = false;
  await home.listeners.change();
  assert.deepEqual(requests, [{ selected: ['reaper-tools'] }]);
  assert.equal(
    text(card.querySelector('.folder-agent-card__installs'), '.folder-agent-card__heading'),
    'Downloads and installs 1 plugin'
  );
  assert.equal(card.querySelectorAll('.folder-agent-card__install').length, 1);
  assert.equal(card.querySelectorAll('.folder-agent-card__install-marker').length, 1);
  assert.equal(setUp.textContent, 'Install plugins & set up');
  home.checked = true;
  await home.listeners.change();
  assert.equal(setUp.textContent, 'Install plugins & set up');
  assert.equal(card.querySelectorAll('.folder-agent-card__install').length, 2);
});

test('during and after a run each install row shows its state from the run line', () => {
  const plan = installPlan(['reaper-tools', 'music-production-home']);
  const runCard = (state, status, lines) =>
    renderFolderAgentReport(
      folderAgentReportView(
        reported({
          state,
          actions: [],
          model_sentence: '',
          tools_sentence: '',
          plan,
          setup: { status, started_at: '2026-11-11T10:00:00Z', lines }
        })
      ),
      stubDocument(),
      {}
    );
  const states = card =>
    card
      .querySelectorAll('.folder-agent-card__install')
      .map(row => [row.dataset.state, text(row, '.folder-agent-card__line-state')]);
  const running = runCard('setting_up', 'running', [
    {
      kind: 'integration',
      name: 'Installs REAPER tools',
      step: 'reaper-tools',
      state: 'working',
      progress: 'Downloading REAPER 0.9.1'
    },
    { kind: 'workspace', name: 'Connects REAPER tools', step: 'reaper-tools', state: 'waiting' },
    {
      kind: 'provider',
      name: 'Installs Music Project Management',
      step: 'music-production-home',
      state: 'waiting'
    }
  ]);
  assert.deepEqual(states(running), [
    ['working', 'Downloading REAPER 0.9.1'],
    ['waiting', 'Waiting']
  ]);
  const ended = runCard('set_up', 'stopped', [
    {
      kind: 'integration',
      name: 'Installs REAPER tools',
      step: 'reaper-tools',
      state: 'done',
      progress: 'Installed REAPER 0.9.1'
    },
    {
      kind: 'provider',
      name: 'Installs Music Project Management',
      step: 'music-production-home',
      state: 'failed',
      progress: 'The download did not verify'
    }
  ]);
  assert.deepEqual(states(ended), [
    ['done', 'Installed 0.9.1'],
    ['failed', 'Failed: The download did not verify']
  ]);
});

// The premise (confirm-and-visible-installs FR1–FR6, FR12).
const askedPremise = {
  state: 'asked',
  sentence: 'This looks like a music production folder: 7 REAPER songs and 1 Logic Pro song.',
  confirm: 'Yes, show me the plan',
  other: "It's something else"
};

// What the host sends with the question since folder-question-said-once: a few
// of the owner's song names, the sentence the plan after the answer backs, and
// that nothing happens yet.
const askedPremiseWithOutcome = {
  ...askedPremise,
  names: ['Album-1', 'Album-2', 'Album-3'],
  names_more: 5,
  outcome: "I'll plan turning Albums into a group: a workspace for each song.",
  nothing_yet: 'Nothing is installed or created until you approve the plan.'
};

test('while the premise is asked the card shows only it, with two real buttons in order', async () => {
  const view = folderAgentReportView(
    reported({
      what_it_is: 'A music demo folder.',
      premise: askedPremise,
      plan: installPlan(['reaper-tools', 'music-production-home'])
    })
  );
  const actions = [];
  const card = renderFolderAgentReport(view, stubDocument(), {
    onAction: (id, button) => actions.push([id, button.textContent])
  });
  const premise = card.querySelector('.folder-agent-card__premise');
  assert.deepEqual(
    premise.children.map(node => node.className),
    ['folder-agent-card__premise-text', 'folder-agent-card__actions']
  );
  assert.equal(text(premise, '.folder-agent-card__premise-text'), askedPremise.sentence);
  const buttons = card.querySelectorAll('button');
  assert.deepEqual(
    buttons.map(b => [b.textContent, b.type, b.className.includes('btn-primary')]),
    [
      ['Yes, show me the plan', 'button', true],
      ["It's something else", 'button', false]
    ]
  );
  // No recommendation, plan, install block, report buttons or agent words.
  for (const hidden of [
    '.folder-agent-card__run',
    '.folder-agent-card__installs',
    '.folder-agent-card__what',
    '.folder-agent-card__degraded',
    '.folder-agent-card__facts'
  ])
    assert.equal(card.querySelector(hidden), null, hidden);
  assert.equal(
    card.querySelectorAll('a').some(a => a.textContent === 'Open Ori Music Demo'),
    true
  );
  await buttons[0].listeners.click();
  await buttons[1].listeners.click();
  assert.deepEqual(actions, [
    ['premise_confirm', 'Yes, show me the plan'],
    ['premise_other', "It's something else"]
  ]);
});

const PREMISE_ORDER = [
  'folder-agent-card__premise-text',
  'folder-agent-card__premise-names',
  'folder-agent-card__premise-rule',
  'folder-agent-card__premise-label',
  'folder-agent-card__premise-outcome',
  'folder-agent-card__premise-nothing',
  'folder-agent-card__actions'
];

function askedCard(premise, options = {}) {
  return renderFolderAgentReport(
    folderAgentReportView(reported({ what_it_is: 'A music demo folder.', premise })),
    stubDocument(),
    options
  );
}

test('the question says what you get: sentence, names, divider, label, outcome, nothing yet, buttons', async () => {
  for (const options of [{}, { compact: true }]) {
    const actions = [];
    const card = askedCard(askedPremiseWithOutcome, {
      ...options,
      onAction: id => actions.push(id)
    });
    const premise = card.querySelector('.folder-agent-card__premise');
    assert.deepEqual(
      premise.children.map(node => node.className),
      PREMISE_ORDER,
      JSON.stringify(options)
    );
    assert.equal(text(premise, '.folder-agent-card__premise-text'), askedPremise.sentence);
    assert.equal(
      text(premise, '.folder-agent-card__premise-names'),
      'Album-1 · Album-2 · Album-3 · and 5 more'
    );
    assert.equal(text(premise, '.folder-agent-card__premise-label'), "If that's right");
    assert.equal(
      text(premise, '.folder-agent-card__premise-outcome'),
      askedPremiseWithOutcome.outcome
    );
    assert.equal(
      text(premise, '.folder-agent-card__premise-nothing'),
      askedPremiseWithOutcome.nothing_yet
    );
    // The divider is decoration, not content.
    assert.equal(
      premise.querySelector('.folder-agent-card__premise-rule').attributes['aria-hidden'],
      'true'
    );
    // The counts are said once, in the sentence.
    assert.equal(/\d+ REAPER/.test(text(premise, '.folder-agent-card__premise-names')), false);
    // Both answers keep their actions, confirm first.
    const buttons = card.querySelectorAll('button');
    assert.deepEqual(
      buttons.map(b => [b.textContent, b.dataset.folderAgentAction]),
      [
        ['Yes, show me the plan', 'premise_confirm'],
        ["It's something else", 'premise_other']
      ]
    );
    await buttons[0].listeners.click();
    await buttons[1].listeners.click();
    assert.deepEqual(actions, ['premise_confirm', 'premise_other']);
  }
});

test('what the host did not send draws nothing: no label without its sentence, no empty lines', () => {
  const nothingYetOnly = askedCard({
    ...askedPremise,
    nothing_yet: askedPremiseWithOutcome.nothing_yet
  }).querySelector('.folder-agent-card__premise');
  assert.deepEqual(
    nothingYetOnly.children.map(node => node.className),
    [
      'folder-agent-card__premise-text',
      'folder-agent-card__premise-rule',
      'folder-agent-card__premise-nothing',
      'folder-agent-card__actions'
    ]
  );
  const namesOnly = askedCard({ ...askedPremise, names: ['Album-1'], names_more: 0 }).querySelector(
    '.folder-agent-card__premise'
  );
  assert.deepEqual(
    namesOnly.children.map(node => node.className),
    [
      'folder-agent-card__premise-text',
      'folder-agent-card__premise-names',
      'folder-agent-card__actions'
    ]
  );
  assert.equal(text(namesOnly, '.folder-agent-card__premise-names'), 'Album-1');
  const bare = askedCard({
    ...askedPremise,
    names: [],
    names_more: 0,
    outcome: '  ',
    nothing_yet: ''
  });
  assert.deepEqual(
    bare.querySelector('.folder-agent-card__premise').children.map(node => node.className),
    ['folder-agent-card__premise-text', 'folder-agent-card__actions']
  );
  // Junk in the optional fields never reaches the page.
  const junk = askedCard({
    ...askedPremise,
    names: [null, '', 7, '  '],
    names_more: 'x'
  }).querySelector('.folder-agent-card__premise');
  assert.equal(text(junk, '.folder-agent-card__premise-names'), '7');
});

test('song names are drawn as text, never as markup', () => {
  const hostile = ['<img src=x onerror=alert(1)>', '<b>Bold</b> & "quotes"', 'a‮b'];
  const card = askedCard({ ...askedPremiseWithOutcome, names: hostile, names_more: 0 });
  const line = card.querySelector('.folder-agent-card__premise-names');
  assert.equal(line.textContent, hostile.join(' · '));
  assert.equal(line.children.length, 0);
  assert.equal(card.querySelector('img'), null);
  assert.equal(card.querySelector('b'), null);
});

test('the names line counts what it leaves out', () => {
  assert.equal(folderAgentPremiseNamesLine({ names: [], namesMore: 3 }), '');
  assert.equal(folderAgentPremiseNamesLine({ names: ['A', 'B'], namesMore: 0 }), 'A · B');
  assert.equal(
    folderAgentPremiseNamesLine({ names: ['A', 'B', 'C'], namesMore: 3 }),
    'A · B · C · and 3 more'
  );
  assert.equal(folderAgentPremiseNamesLine(null), '');
});

test('the question reads in the card colours with real touch targets', () => {
  const css = readFileSync(new URL('../../css/home-command.css', import.meta.url), 'utf8');
  // The label is the small upper-case mono label in the amber accent text token,
  // which is at least 4.5:1 on the card paper in light and dark (a text token, not
  // the filled-button token, which is too dark on the dark card).
  const label = css.match(/\.folder-agent-card__premise-label\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(label, /color: var\(--hc-amber, var\(--cozy-amber-strong\)\)/);
  assert.match(label, /font-family: var\(--font-mono/);
  assert.match(label, /text-transform: uppercase/);
  // The names and the "nothing yet" line are the card's muted ink.
  const muted =
    css.match(
      /\.folder-agent-card__premise-names,\s*\.folder-agent-card__premise-nothing\s*\{([^}]*)\}/
    )?.[1] || '';
  assert.match(muted, /color: var\(--hc-ink-dim, var\(--cozy-ink-dim\)\)/);
  // Long words wrap rather than cut, and both answers are at least 44px tall
  // where a finger presses.
  assert.match(css, /\.folder-agent-card__premise-outcome,[^{]*\{[^}]*overflow-wrap: anywhere/);
  assert.match(
    css,
    /@media \(pointer: coarse\), \(max-width: 720px\)\s*\{\s*\.folder-agent-card__premise \.folder-agent-card__actions \.btn\s*\{[^}]*min-height: 44px/
  );
  assert.doesNotMatch(label, /#[0-9a-f]{3,8}\b|rgb\(/i);
});

test('the premise answers post to the premise route with the answer', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    return { ok: true, status: 200, json: async () => ({ folder_agent: null }) };
  };
  const view = { workspaceID: 'ws-1' };
  await postFolderAgentAction(view, 'premise_confirm', fetchImpl);
  await postFolderAgentAction(view, 'premise_other', fetchImpl);
  assert.deepEqual(calls, [
    ['/api/personal-assistant/folder-agent/ws-1/premise', { answer: 'confirmed' }],
    ['/api/personal-assistant/folder-agent/ws-1/premise', { answer: 'something_else' }]
  ]);
});

test('confirmed, the premise is one plain line in place of the agent sentence and the plan shows', () => {
  const view = folderAgentReportView(
    reported({
      what_it_is: 'A music demo folder.',
      model_sentence: '',
      tools_sentence: '',
      premise: {
        state: 'confirmed',
        sentence: 'A music production folder: 7 REAPER songs and 1 Logic Pro song.'
      },
      plan: installPlan(['reaper-tools'])
    })
  );
  const card = renderFolderAgentReport(view, stubDocument(), {});
  assert.equal(
    text(card, '.folder-agent-card__premise-text'),
    'A music production folder: 7 REAPER songs and 1 Logic Pro song.'
  );
  assert.equal(card.querySelector('.folder-agent-card__premise'), null);
  assert.equal(card.querySelector('.folder-agent-card__what'), null);
  assert.equal(card.querySelector('.folder-agent-card__facts'), null);
  assert.ok(card.querySelector('.folder-agent-card__installs'));
  assert.equal(
    card.querySelectorAll('button').find(b => b.dataset.folderAgentAction === 'set_up').textContent,
    'Install plugins & set up'
  );
});

test("after It's something else the card offers a plain workspace or the owner's words", async () => {
  const view = folderAgentReportView(
    reported({
      actions: ['keep', 'look_further'],
      plan: null,
      premise: {
        state: 'something_else',
        sentence: 'Nothing is installed or created.',
        withdrawn: true
      }
    })
  );
  const actions = [];
  const card = renderFolderAgentReport(view, stubDocument(), {
    onAction: (id, _button, extra) => actions.push([id, extra])
  });
  assert.equal(text(card, '.folder-agent-card__premise-text'), 'Nothing is installed or created.');
  assert.equal(card.querySelector('.folder-agent-card__run'), null);
  const field = card.querySelector('input');
  assert.equal(field.attributes['aria-label'], 'Tell Ori Music Demo Manager what it is');
  const buttons = card.querySelectorAll('button');
  assert.deepEqual(
    buttons.map(b => b.textContent),
    ['Look again', 'Keep it as a plain workspace']
  );
  // An empty field asks nothing; a typed one looks again with it as the hint.
  await buttons[0].listeners.click();
  field.value = 'Lecture recordings';
  await buttons[0].listeners.click();
  await buttons[1].listeners.click();
  assert.deepEqual(actions, [
    ['look_further', { hint: 'Lecture recordings' }],
    ['keep', undefined]
  ]);
  // Kept: only the field remains.
  const kept = renderFolderAgentReport(
    folderAgentReportView(
      reported({
        state: 'kept',
        actions: ['look_further'],
        plan: null,
        premise: {
          state: 'something_else',
          sentence: 'Nothing is installed or created.',
          withdrawn: true
        }
      })
    ),
    stubDocument(),
    {}
  );
  assert.deepEqual(
    kept.querySelectorAll('button').map(b => b.textContent),
    ['Look again']
  );
});

// Outcomes instead of actions (setup-card-clarity FR1–FR4): a chosen step reads
// as the host's outcome items before Set it up; its every action is one
// button away; from the run on, every action shows with its live state.
const HOME = 'music-production-home';
// The run's words for an action, and the shorter outcome item the host gives it.
const creates = 'Creates your Music Production Home';
const createsItem = 'Creates Music Production Home';
const listsSongs = 'Lists 8 songs on its shelf';
const listsItem = 'Lists 8 songs';
const hiresAgents = "Hires the Home's agents";
const homeLine = (kind, name, outcome = '') => ({
  kind,
  name,
  step: HOME,
  ...(outcome ? { outcome } : {})
});
const assurance = {
  kind: 'folder',
  name: 'Nothing in Ori Music Demo is moved, copied or read.'
};
// What the server sends for a new Home with its plugin not yet installed.
const newHomeLines = [
  homeLine('provider', 'Installs Music Project Management'),
  homeLine('home', creates, createsItem),
  homeLine('hire', "Fills the Home's roles", hiresAgents),
  homeLine('library', 'Adds Ori Music Demo to your Music Production Home'),
  homeLine('songs', listsSongs, listsItem),
  homeLine('scopes', 'Looks into 2 folders for songs'),
  homeLine('place', 'Places Ori Music Demo inside your Music Production Home'),
  assurance
];
const homePlanOf = (lines, installs = [providerInstall]) => ({
  digest: 'home',
  runnable: true,
  source: 'default',
  selected: [HOME],
  steps: [
    {
      handle: HOME,
      kind: 'home',
      name: 'Music Production Home',
      title: 'Create your Music Production Home and put Ori Music Demo on its shelf (8 songs)',
      chosen: true
    }
  ],
  installs,
  lines
});
const homeCard = (lines, installs, overrides = {}) =>
  renderFolderAgentReport(
    folderAgentReportView(
      reported({
        model_sentence: '',
        tools_sentence: '',
        plan: homePlanOf(lines, installs),
        ...overrides
      })
    ),
    stubDocument(),
    {}
  );
const outcomeText = card => text(card, '.folder-agent-card__outcomes');
const detailsToggle = card => card.querySelector('.folder-agent-card__details-toggle');
const actionNames = node =>
  node.querySelectorAll('.folder-agent-card__action-name').map(n => n.textContent);

test('a chosen step reads as three outcomes, with its other actions behind a closed button', () => {
  const card = homeCard(newHomeLines);
  assert.equal(outcomeText(card), `${createsItem} · ${hiresAgents} · ${listsItem}`);
  // The line and its button share one row.
  const row = card.querySelector('.folder-agent-card__outcome-row');
  assert.ok(row.querySelector('.folder-agent-card__outcomes'));
  assert.ok(row.querySelector('.folder-agent-card__details-toggle'));
  // The install is the block's; the other six lines are the step's actions.
  const toggle = detailsToggle(card);
  assert.equal(toggle.tagName, 'BUTTON');
  assert.equal(toggle.type, 'button');
  assert.equal(toggle.textContent, 'Show all 6 actions');
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  const all = card.querySelector('.folder-agent-card__actions-line');
  assert.equal(toggle.attributes['aria-controls'], all.id);
  assert.equal(all.hidden, true);
  assert.equal(card.querySelector('.folder-agent-card__outcomes').hidden, false);
  // The install is listed once, in the block.
  assert.equal(card.querySelectorAll('.folder-agent-card__install').length, 1);
  assert.ok(!actionNames(card).includes('Installs Music Project Management'));
});

test('opening the button shows every action in run order, and a redraw keeps it open', () => {
  const view = reported({
    model_sentence: '',
    tools_sentence: '',
    plan: homePlanOf(newHomeLines)
  });
  const draw = () => renderFolderAgentReport(folderAgentReportView(view), stubDocument(), {});
  const card = draw();
  const toggle = detailsToggle(card);
  toggle.listeners.click();
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  assert.equal(toggle.textContent, 'Show less');
  assert.equal(card.querySelector('.folder-agent-card__outcomes').hidden, true);
  const all = card.querySelector('.folder-agent-card__actions-line');
  assert.equal(all.hidden, false);
  assert.deepEqual(actionNames(all), [
    creates,
    "Fills the Home's roles",
    'Adds Ori Music Demo to your Music Production Home',
    listsSongs,
    'Looks into 2 folders for songs',
    'Places Ori Music Demo inside your Music Production Home'
  ]);
  // A redraw (a tick box, a swap) keeps what the owner opened.
  const again = draw();
  assert.equal(detailsToggle(again).attributes['aria-expanded'], 'true');
  assert.equal(again.querySelector('.folder-agent-card__actions-line').hidden, false);
  // Closing it again restores the outcome line.
  detailsToggle(again).listeners.click();
  assert.equal(detailsToggle(again).attributes['aria-expanded'], 'false');
  assert.equal(detailsToggle(again).textContent, 'Show all 6 actions');
  assert.equal(again.querySelector('.folder-agent-card__outcomes').hidden, false);
  assert.equal(detailsToggle(draw()).attributes['aria-expanded'], 'false');
});

test('a Home that exists says nothing of creating it; hires appear only when there are some', () => {
  // The Home is there and every role is filled: one item, nothing created.
  const joined = homeCard(
    [
      homeLine('library', 'Adds Ori Music Demo to your Music Production Home'),
      homeLine('songs', listsSongs, listsItem),
      homeLine('place', 'Places Ori Music Demo inside your Music Production Home'),
      assurance
    ],
    []
  );
  assert.equal(outcomeText(joined), listsItem);
  assert.ok(!outcomeText(joined).includes('Creates'));
  assert.ok(!outcomeText(joined).includes('Hires'));
  assert.equal(detailsToggle(joined).textContent, 'Show all 3 actions');
  // Two roles missing: two hire lines read as one item.
  const hiring = homeCard(
    [
      homeLine('hire', 'Hires Portfolio Manager', 'Hires 2 agents'),
      homeLine('hire', 'Hires Library Manager', 'Hires 2 agents'),
      homeLine('library', 'Adds Ori Music Demo to your Music Production Home'),
      homeLine('songs', listsSongs, listsItem),
      homeLine('place', 'Places Ori Music Demo inside your Music Production Home'),
      assurance
    ],
    []
  );
  assert.equal(outcomeText(hiring), `Hires 2 agents · ${listsItem}`);
  assert.equal(detailsToggle(hiring).textContent, 'Show all 5 actions');
});

test('a step whose every action is an outcome has no button; a step with no marks shows its actions as before', () => {
  const tools = renderFolderAgentReport(
    folderAgentReportView(
      reported({ model_sentence: '', tools_sentence: '', plan: installPlan(['reaper-tools']) })
    ),
    stubDocument(),
    {}
  );
  // No marks: the actions stay on their muted line, nothing is hidden.
  assert.equal(tools.querySelector('.folder-agent-card__outcomes'), null);
  assert.equal(detailsToggle(tools), null);
  assert.deepEqual(actionNames(tools.querySelector('.folder-agent-card__actions-line')), [
    'Connects REAPER tools to Ori Music Demo'
  ]);
  // Marked: the connection is the one outcome and it is all there is to open.
  const connects = 'Connects REAPER tools to Ori Music Demo';
  const marked = installPlan(['reaper-tools']);
  marked.lines = marked.lines.map(line =>
    line.kind === 'workspace' ? { ...line, outcome: connects } : line
  );
  const card = renderFolderAgentReport(
    folderAgentReportView(reported({ model_sentence: '', tools_sentence: '', plan: marked })),
    stubDocument(),
    {}
  );
  assert.equal(outcomeText(card), connects);
  assert.equal(detailsToggle(card), null);
  assert.equal(card.querySelector('.folder-agent-card__actions-line'), null);
});

test('from the moment the run starts every action shows with its live state and no button', () => {
  const lines = newHomeLines.slice(0, -1).map((line, i) => ({
    ...line,
    state: i < 2 ? 'done' : i === 2 ? 'working' : 'waiting',
    progress: i === 2 ? 'Hiring the Portfolio Manager' : ''
  }));
  const run = (state, status) =>
    renderFolderAgentReport(
      folderAgentReportView(
        reported({
          state,
          actions: [],
          model_sentence: '',
          tools_sentence: '',
          plan: homePlanOf(newHomeLines),
          setup: { status, started_at: '2026-11-11T10:00:00Z', lines }
        })
      ),
      stubDocument(),
      {}
    );
  for (const card of [run('setting_up', 'running'), run('set_up', 'stopped')]) {
    assert.equal(card.querySelector('.folder-agent-card__outcomes'), null);
    assert.equal(detailsToggle(card), null);
    // The install row is the block's; every other action is listed, in order.
    assert.deepEqual(actionNames(card.querySelector('.folder-agent-card__actions-line')), [
      creates,
      "Fills the Home's roles",
      'Adds Ori Music Demo to your Music Production Home',
      listsSongs,
      'Looks into 2 folders for songs',
      'Places Ori Music Demo inside your Music Production Home'
    ]);
  }
  // Each action keeps the state the run gave its line.
  assert.deepEqual(
    run('setting_up', 'running')
      .querySelectorAll('.folder-agent-card__action')
      .map(a => a.dataset.state),
    ['done', 'working', 'waiting', 'waiting', 'waiting', 'waiting']
  );
});

// Named hires (setup-card-clarity FR6, FR7, FR9, FR10, FR14): the agents a Home
// step will hire, read-only, directly under the install block.
const MODEL = 'claude-sonnet-5-5 (claude)';
const hire = (name, extra = {}) => ({ step: HOME, name, model: MODEL, ...extra });
const hiresCard = (hires, hiresNote = '', options = {}) =>
  renderFolderAgentReport(
    folderAgentReportView(
      reported({
        model_sentence: '',
        tools_sentence: '',
        plan: {
          ...homePlanOf(options.lines || newHomeLines, options.installs),
          hires,
          hires_note: hiresNote
        },
        ...(options.report || {})
      })
    ),
    options.doc || stubDocument(),
    options.render || {}
  );
const hiresBlock = card => card.querySelector('.folder-agent-card__hires');
const classesOf = node => node.className.split(' ');

for (const action of ['choose', 'skip', 'cancel']) {
  test(`setup face picker ${action} uses taken faces and restores the same button's focus`, async () => {
    const win = faceWindow();
    win.characters.byId = { analyst: { id: 'analyst' }, builder: { id: 'builder' } };
    const doc = stubDocument();
    doc.defaultView = win;
    const opened = [];
    win.CharacterPicker = {
      open: async options => {
        opened.push(options);
        return { action, catalogId: 'builder' };
      }
    };
    let lists = 0;
    const card = hiresCard(
      [hire('Manager', { character: 'analyst' }), hire('Assistant', { character: 'builder' })],
      '',
      {
        doc,
        render: {
          fetchImpl: async () => {
            lists++;
            return {
              ok: true,
              json: async () => [
                {
                  name: 'Owned',
                  appearance: { mode: 'character', character: { catalog_id: 'owned' } }
                },
                {
                  name: 'Inactive',
                  appearance: { mode: 'generated', character: { catalog_id: 'inactive' } }
                }
              ]
            };
          }
        }
      }
    );
    const button = card.querySelector('.folder-agent-card__hire-face');
    let focused = false;
    button.focus = () => {
      focused = true;
    };
    assert.equal(button.tagName, 'BUTTON');
    assert.equal(button.attributes['aria-label'], 'Change face for Manager');
    await button.listeners.click();
    assert.equal(focused, true);
    assert.deepEqual(opened[0].taken.sort(), ['builder', 'owned']);
    assert.equal(opened[0].selectedId, 'analyst');
    assert.equal(opened[0].showSkip, true);
    assert.equal(opened[0].trigger, button);
    const drawn = win.drawn.filter(item => item.input.name === 'Manager').at(-1).input;
    assert.equal(drawn.appearance.mode, action === 'skip' ? 'generated' : 'character');
    if (action !== 'skip')
      assert.equal(
        drawn.appearance.character.catalog_id,
        action === 'choose' ? 'builder' : 'analyst'
      );
    await button.listeners.click();
    assert.equal(lists, 1);
  });
}

test('picked setup faces survive unticking, re-ticking and a card refresh, but not a renamed hire', async () => {
  const doc = stubDocument();
  const win = faceWindow();
  doc.defaultView = win;
  win.CharacterPicker = { open: async () => ({ action: 'choose', catalogId: 'builder' }) };
  let renamed = false;
  const raw = chosen => ({
    ...homePlanOf(chosen ? newHomeLines : [], []),
    selected: chosen ? [HOME] : [],
    steps: [{ ...homePlanOf([]).steps[0], chosen }],
    hires: chosen ? [hire(renamed ? 'New Manager' : 'Manager', { character: 'analyst' })] : []
  });
  const view = folderAgentReportView(reported({ plan: raw(true) }));
  const options = {
    fetchImpl: async (url, request) => ({
      ok: true,
      json: async () =>
        url.includes('/plan') ? { plan: raw(JSON.parse(request.body).selected.length > 0) } : []
    })
  };
  const card = renderFolderAgentReport(view, doc, options);
  await card.querySelector('.folder-agent-card__hire-face').listeners.click();
  const tick = async checked => {
    const box = card.querySelector('.folder-agent-card__tool-pick');
    box.checked = checked;
    await box.listeners.change();
  };
  await tick(false);
  assert.equal(card.querySelector('.folder-agent-card__hire'), null);
  await tick(true);
  assert.equal(view.plan.hires[0].character, 'builder');
  const refreshed = renderFolderAgentReport(view, doc, options);
  assert.equal(refreshed.querySelector('.folder-agent-card__hire-face').tagName, 'BUTTON');
  assert.equal(view.plan.hires[0].character, 'builder');
  renamed = true;
  await tick(true);
  assert.equal(view.plan.hires[0].name, 'New Manager');
  assert.equal(view.plan.hires[0].character, 'analyst');
  assert.equal(view.hireFaces.has('Manager'), false);
});

test('planned hires draw suggested or generated faces, redraw with the catalog, and post every shown face', async () => {
  const doc = stubDocument();
  const inputs = [];
  let redraw;
  let ready = false;
  doc.defaultView = {
    RoleCatalog: { isLoaded: () => true, entry: () => ({}) },
    CharacterCatalog: {
      load() {},
      get: id => (ready ? { id } : null),
      onChange(fn) {
        redraw = fn;
        return () => {};
      }
    },
    AgentAvatar: {
      markup(input) {
        inputs.push(input);
        return '<face>';
      }
    }
  };
  const calls = [];
  const card = hiresCard([hire('Manager'), hire('Assistant', { character: 'analyst' })], '', {
    doc,
    render: { onAction: (id, button, extra) => calls.push([id, extra]) }
  });
  assert.equal(card.querySelectorAll('.folder-agent-card__hire-face').length, 2);
  assert.equal(inputs[0].appearance.mode, 'generated');
  assert.equal(inputs[1].appearance.mode, 'generated');
  ready = true;
  redraw();
  assert.equal(inputs.at(-1).appearance.character.catalog_id, 'analyst');
  await card
    .querySelectorAll('button')
    .find(button => button.dataset.folderAgentAction === 'set_up')
    .listeners.click();
  assert.deepEqual(calls[0][1].hire_faces, { Manager: '', Assistant: 'analyst' });
  const requests = [];
  await postFolderAgentAction(
    {
      workspaceID: 'ws-1',
      plan: { digest: 'd', hires: [{ name: 'Assistant', character: 'analyst' }] }
    },
    'set_up',
    async (url, options) => {
      requests.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({}) };
    }
  );
  assert.deepEqual(requests[0].hire_faces, { Assistant: 'analyst' });
});

test('the hires block is absent when nobody is hired', () => {
  assert.equal(hiresBlock(hiresCard([])), null);
  // A plan from before the host named hires has none either.
  const old = renderFolderAgentReport(
    folderAgentReportView(
      reported({ model_sentence: '', tools_sentence: '', plan: homePlanOf(newHomeLines) })
    ),
    stubDocument(),
    {}
  );
  assert.equal(hiresBlock(old), null);
});

test('one hire: its name, what it does and its model, one link to Agents, nothing to change', () => {
  const card = hiresCard([
    hire('Portfolio Manager', { job: 'Coordinates status and priorities.' })
  ]);
  const block = hiresBlock(card);
  assert.equal(text(block, '.folder-agent-card__heading'), 'Hires 1 agent');
  const rows = block.querySelectorAll('.folder-agent-card__hire');
  assert.equal(rows.length, 1);
  assert.equal(text(rows[0], '.folder-agent-card__hire-name'), 'Portfolio Manager');
  assert.equal(text(rows[0], '.folder-agent-card__hire-job'), 'Coordinates status and priorities.');
  assert.equal(text(block, '.folder-agent-card__hire-model'), MODEL);
  assert.equal(rows[0].querySelector('.folder-agent-card__hire-model'), null);
  assert.equal(rows[0].dataset.step, HOME);
  // The reading order, which a narrow card wraps in: name, job, model.
  assert.deepEqual(
    rows[0].children.map(child =>
      classesOf(child).find(name => name.startsWith('folder-agent-card__hire-'))
    ),
    ['folder-agent-card__hire-face', 'folder-agent-card__hire-name', 'folder-agent-card__hire-job']
  );
  // One link, to Agents; no rename, no model picker, no opt-out (decision 2A).
  const links = block.querySelectorAll('a');
  assert.deepEqual(
    links.map(link => [link.textContent, link.href]),
    [['Agents', '/agents']]
  );
  for (const tag of ['input', 'select', 'button', 'textarea'])
    assert.equal(block.querySelectorAll(tag).length, 0, `a ${tag} in the hires block`);
  assert.equal(block.querySelectorAll('.folder-agent-card__tool-pick').length, 0);
});

test('several hires keep their order; a missing job, model or note leaves its part out or says so', () => {
  const card = hiresCard([
    hire('Portfolio Manager', { job: 'Plans the work.' }),
    hire('Library Manager 2', { note: 'Your existing Library Manager stays as it is.' }),
    hire('Third', { model: '' })
  ]);
  const block = hiresBlock(card);
  assert.equal(text(block, '.folder-agent-card__heading'), 'Hires 3 agents');
  const rows = block.querySelectorAll('.folder-agent-card__hire');
  assert.deepEqual(
    rows.map(row => text(row, '.folder-agent-card__hire-name')),
    ['Portfolio Manager', 'Library Manager 2', 'Third']
  );
  // No job from the provider: no empty job line.
  assert.equal(rows[1].querySelector('.folder-agent-card__hire-job'), null);
  // A taken name is hired beside the owner's own agent, and the row says so.
  assert.equal(
    text(rows[1], '.folder-agent-card__hire-note'),
    'Your existing Library Manager stays as it is.'
  );
  assert.equal(rows[0].querySelector('.folder-agent-card__hire-note'), null);
  // Different effective models (including unset) must not be called shared.
  assert.equal(block.querySelectorAll('.folder-agent-card__hire-model').length, 1);
  assert.equal(text(block, '.folder-agent-card__hire-model'), 'Models chosen per agent');
  assert.deepEqual(
    rows.map(row => text(row, '.folder-agent-card__hire-row-model')),
    [MODEL, MODEL, 'No model yet']
  );
  const unset = hiresBlock(
    hiresCard([hire('Manager', { model: '' }), hire('Assistant', { model: '' })])
  );
  assert.equal(text(unset, '.folder-agent-card__hire-model'), 'No model yet');
  assert.equal(unset.querySelectorAll('.folder-agent-card__hire-model').length, 1);
});

// assistant-reads-projects FR1, FR2, FR6: the Home's shared assistant is one
// more row of the same list, in the same layout, with its note; the count
// includes it and no second block appears.
test("the Home's shared assistant is one more row of the same list", () => {
  const card = hiresCard([
    hire('Portfolio Manager', { job: 'Plans the work.' }),
    hire('REAPER Assistant', {
      job: 'Handles everything REAPER-related for this project.',
      note: 'Joins each song you open.'
    })
  ]);
  assert.equal(card.querySelectorAll('.folder-agent-card__hires').length, 1);
  const block = hiresBlock(card);
  assert.equal(text(block, '.folder-agent-card__heading'), 'Hires 2 agents');
  const rows = block.querySelectorAll('.folder-agent-card__hire');
  assert.equal(rows.length, 2);
  const assistant = rows[1];
  assert.equal(text(assistant, '.folder-agent-card__hire-name'), 'REAPER Assistant');
  assert.equal(
    text(assistant, '.folder-agent-card__hire-job'),
    'Handles everything REAPER-related for this project.'
  );
  assert.equal(text(block, '.folder-agent-card__hire-model'), MODEL);
  assert.equal(assistant.querySelector('.folder-agent-card__hire-model'), null);
  assert.equal(text(assistant, '.folder-agent-card__hire-note'), 'Joins each song you open.');
  assert.equal(assistant.dataset.step, HOME);
  // The same row layout as the Home's own roles: name, job, model, note.
  assert.deepEqual(
    assistant.children.map(child =>
      classesOf(child).find(name => name.startsWith('folder-agent-card__hire-'))
    ),
    [
      'folder-agent-card__hire-face',
      'folder-agent-card__hire-name',
      'folder-agent-card__hire-job',
      'folder-agent-card__hire-note'
    ]
  );
  for (const tag of ['input', 'select', 'button', 'textarea'])
    assert.equal(block.querySelectorAll(tag).length, 0, `a ${tag} in the hires block`);
});

test('when the host cannot name the hires it says so in one sentence, with no rows and no link', () => {
  const sentence = "Hires the Home's agents; each is named as it is hired";
  const block = hiresBlock(hiresCard([], sentence));
  assert.equal(text(block, '.folder-agent-card__hires-note'), sentence);
  assert.equal(block.querySelectorAll('.folder-agent-card__hire').length, 0);
  assert.equal(block.querySelector('.folder-agent-card__heading'), null);
  assert.equal(block.querySelectorAll('a').length, 0);
});

test('hire lines show confirmed faces while working, then the actual agent face; missing choices are generated', async () => {
  for (const state of ['working', 'done']) {
    const win = faceWindow();
    win.characters.byId = { analyst: { id: 'analyst' }, builder: { id: 'builder' } };
    const doc = stubDocument();
    doc.defaultView = win;
    let answer;
    const response = new Promise(resolve => {
      answer = resolve;
    });
    const line = {
      step: HOME,
      kind: 'hire',
      name: 'Hires Manager',
      agent_name: 'Manager',
      state,
      progress: `${state === 'done' ? 'Hired' : 'Hiring'} Manager`
    };
    const view = folderAgentReportView(
      reported({
        state: 'setting_up',
        plan: { ...homePlanOf([line], []), hires: [hire('Manager', { character: 'analyst' })] },
        setup: { status: 'running', lines: [line] }
      })
    );
    const card = renderFolderAgentReport(view, doc, { fetchImpl: () => response });
    const face = card.querySelector('.folder-agent-card__hired-face');
    assert.equal(face.dataset.agentName, 'Manager');
    if (state === 'working')
      assert.equal(lastFace(win).input.appearance.character.catalog_id, 'analyst');
    else
      assert.equal(
        win.drawn.length,
        0,
        'do not flash a suggested face for a finished/existing agent'
      );
    answer({
      ok: true,
      json: async () => [
        {
          name: 'Manager',
          role: 'orchestrator',
          appearance: { mode: 'character', character: { catalog_id: 'builder' } }
        }
      ]
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(lastFace(win).input.appearance.character.catalog_id, 'builder');
  }
  const win = faceWindow();
  const doc = stubDocument();
  doc.defaultView = win;
  const line = { step: HOME, kind: 'hire', name: 'Hires Legacy Manager', state: 'working' };
  renderFolderAgentReport(
    folderAgentReportView(
      reported({
        state: 'setting_up',
        plan: homePlanOf([line], []),
        setup: { status: 'running', lines: [line] }
      })
    ),
    doc,
    { fetchImpl: async () => ({ ok: false }) }
  );
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(lastFace(win).input.name, 'Legacy Manager');
  assert.equal(lastFace(win).input.appearance.mode, 'generated');
});

test('Already in your Home and receipt rows use current canonical profiles, with one lookup per card', async () => {
  const win = faceWindow();
  const doc = stubDocument();
  doc.defaultView = win;
  const appearance = {
    mode: 'uploaded',
    uploaded: { image: '/api/agents/Existing/avatar' },
    generated: { color: '#123456' }
  };
  let requests = 0;
  const line = {
    step: HOME,
    kind: 'assistant',
    name: 'Hires Suggested',
    agent_name: 'Existing',
    state: 'done',
    progress: 'Already in your Home'
  };
  const raw = reported({
    state: 'set_up',
    plan: { ...homePlanOf([line], []), hires: [] },
    setup: { status: 'done', lines: [line], receipt: { hired: ['Existing'] } }
  });
  const render = () =>
    renderFolderAgentReport(folderAgentReportView(raw), doc, {
      fetchImpl: async () => {
        requests++;
        return {
          ok: true,
          json: async () => [{ name: 'Existing', role: 'orchestrator', appearance }]
        };
      }
    });
  const card = render();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(requests, 1);
  assert.equal(card.querySelectorAll('.folder-agent-card__receipt-agent').length, 1);
  assert.equal(card.querySelectorAll('.folder-agent-card__hired-face').length, 2);
  assert.deepEqual(lastFace(win).input.appearance, appearance);
  // Reopening a receipt reads the face as edited on Agents, not a saved choice.
  appearance.mode = 'generated';
  render();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(lastFace(win).input.appearance.mode, 'generated');
  assert.equal(requests, 2);
});

test('a plan-changed redraw keeps pending picks through subsequent untick and retick', async () => {
  const rawPlan = chosen => ({
    ...homePlanOf(chosen ? newHomeLines : [], []),
    selected: chosen ? [HOME] : [],
    steps: [{ ...homePlanOf([]).steps[0], chosen }],
    hires: chosen ? [hire('Manager', { character: 'analyst' })] : []
  });
  const view = folderAgentReportView(reported({ plan: rawPlan(true) }));
  view.hireFaces = new Map([['Manager', { character: 'builder', step: HOME }]]);
  const refused = await postFolderAgentAction(
    view,
    'set_up',
    async url => ({
      ok: !url.endsWith('/setup'),
      json: async () =>
        url.endsWith('/setup')
          ? {
              error: 'Review the current plan.',
              plan_changed: true,
              folder_agent: reported({ plan: rawPlan(true) })
            }
          : { plan: rawPlan(true) }
    }),
    { selected: [HOME], hire_faces: { Manager: 'builder' } }
  );
  const next = folderAgentReportView(refused.view);
  assert.equal(next.hireFaces, view.hireFaces);
  const card = renderFolderAgentReport(next, stubDocument(), {
    fetchImpl: async (_url, options) => ({
      ok: true,
      json: async () => ({ plan: rawPlan(JSON.parse(options.body).selected.length > 0) })
    })
  });
  for (const checked of [false, true]) {
    const box = card.querySelector('.folder-agent-card__tool-pick');
    box.checked = checked;
    await box.listeners.change();
  }
  assert.equal(next.plan.hires[0].character, 'builder');
});

test('the card promise does not recount visible blocks; the run retains its historical note', () => {
  const raw = reported({
    plan: {
      ...homePlanOf(newHomeLines),
      assurance: 'Nothing in Ori Music Demo is moved, copied or read.',
      hires: [hire('Manager')]
    }
  });
  const choosing = renderFolderAgentReport(folderAgentReportView(raw), stubDocument());
  const note = choosing
    .querySelectorAll('.folder-agent-card__line')
    .find(line => line.dataset.kind === 'folder');
  assert.equal(text(note, '.folder-agent-card__line-name'), raw.plan.assurance);
  const running = renderFolderAgentReport(
    folderAgentReportView({
      ...raw,
      state: 'setting_up',
      setup: { status: 'running', lines: newHomeLines }
    }),
    stubDocument()
  );
  const historical = running
    .querySelectorAll('.folder-agent-card__line')
    .find(line => line.dataset.kind === 'folder');
  assert.equal(text(historical, '.folder-agent-card__line-name'), newHomeLines.at(-1).name);
});

test('the team leads the plugins, then the assurance; no team when nobody is hired', () => {
  const order = card =>
    card
      .querySelector('.folder-agent-card__run')
      .children.map(child =>
        classesOf(child).find(name => /__(plan|installs|hires|line)$/.test(name))
      )
      .filter(Boolean);
  const withInstall = hiresCard([hire('Portfolio Manager')]);
  const kinds = order(withInstall);
  assert.deepEqual(kinds.slice(-4), [
    'folder-agent-card__plan',
    'folder-agent-card__hires',
    'folder-agent-card__installs',
    'folder-agent-card__line'
  ]);
  // The assurance note follows the block.
  const run = withInstall.querySelector('.folder-agent-card__run');
  const last = run.children[run.children.length - 1];
  assert.equal(last.dataset.kind, 'folder');
  // Nothing installs: the hires block follows the steps directly.
  const noInstalls = order(hiresCard([hire('Portfolio Manager')], '', { installs: [] }));
  assert.deepEqual(noInstalls.slice(-3), [
    'folder-agent-card__plan',
    'folder-agent-card__hires',
    'folder-agent-card__line'
  ]);
  assert.equal(
    hiresCard([hire('Portfolio Manager')], '', { installs: [] }).querySelector(
      '.folder-agent-card__installs'
    ),
    null
  );
});

test('the hires block is drawn before Set it up only: the run and its receipt list what happened', () => {
  const lines = newHomeLines.slice(0, -1).map(line => ({ ...line, state: 'done' }));
  for (const [state, status] of [
    ['setting_up', 'running'],
    ['set_up', 'done'],
    ['set_up', 'stopped']
  ]) {
    const card = hiresCard([hire('Portfolio Manager')], '', {
      report: {
        state,
        actions: [],
        setup: { status, started_at: '2026-11-11T10:00:00Z', lines }
      }
    });
    assert.equal(hiresBlock(card), null, `a hires block in the ${status} card`);
  }
});

// One main path (setup-card-clarity FR15-FR20): a step that cannot run with a
// chosen one is not in the main list. Two shapes for one folder (a group, or a
// Home's shelf) are drawn as a choice above the plan, both in sight; any other
// way waits under "Other ways to set this up", collapsed, with what taking it
// gives up and "Use this instead".
const GROUP = 'group';
const HOME_TITLE =
  'Create your Music Production Home and put Ori Music Demo on its shelf (8 songs)';
const GROUP_TITLE = 'Turn Ori Music Demo into a group with one workspace per song (8)';
const homeTradeoff =
  'One shelf for every song across your folders; songs get workspaces when you open them.';
const groupTradeoff =
  'One workspace per song inside Ori Music Demo, and no Music Production Home: nothing lists songs across your other folders.';
const swapPlan = chosen => ({
  digest: `swap-${chosen}`,
  runnable: true,
  source: 'default',
  selected: [chosen],
  steps: [
    {
      handle: HOME,
      kind: 'home',
      name: 'Music Production Home',
      title: HOME_TITLE,
      excludes: GROUP,
      gist: 'One shelf for every song',
      tradeoff: homeTradeoff,
      chosen: chosen === HOME
    },
    {
      handle: GROUP,
      kind: 'group',
      name: 'a group',
      title: GROUP_TITLE,
      excludes: HOME,
      gist: 'One workspace per song',
      tradeoff: groupTradeoff,
      chosen: chosen === GROUP
    }
  ],
  installs: chosen === HOME ? [providerInstall] : [],
  hires: chosen === HOME ? [hire('Portfolio Manager')] : [],
  alternatives:
    chosen === HOME
      ? [{ step: GROUP, title: GROUP_TITLE, tradeoff: groupTradeoff }]
      : [{ step: HOME, title: HOME_TITLE, tradeoff: homeTradeoff }],
  lines:
    chosen === HOME
      ? newHomeLines
      : [
          {
            kind: 'promote',
            step: GROUP,
            name: 'Turns Ori Music Demo into a group',
            outcome: 'Turns Ori Music Demo into a group'
          },
          {
            kind: 'member',
            step: GROUP,
            name: 'Creates Album-1, linked to its own folder',
            member: 'Album-1',
            outcome: 'Creates 8 workspaces'
          },
          assurance
        ]
});
// A way that is not a shape: a linked folder whose tools are chosen, with a
// place of its own offered instead.
const PLACE_TITLE = 'Give Ori Music Demo a workspace of its own';
const placeTradeoff = 'Ori Music Demo gets its own workspace and lead.';
const otherWayPlan = () => ({
  digest: 'other-way',
  runnable: true,
  source: 'default',
  selected: ['reaper-tools'],
  steps: [
    {
      handle: 'reaper-tools',
      kind: 'integration',
      name: 'REAPER tools',
      title: 'Connect REAPER tools to Ori Music Demo',
      excludes: 'place',
      chosen: true
    },
    { handle: 'place', kind: 'place', title: PLACE_TITLE, excludes: 'reaper-tools' }
  ],
  installs: [],
  hires: [],
  alternatives: [{ step: 'place', title: PLACE_TITLE, tradeoff: placeTradeoff }],
  lines: [
    {
      kind: 'workspace',
      step: 'reaper-tools',
      name: 'Connects REAPER tools to Ori Music Demo',
      outcome: 'Connects REAPER tools to Ori Music Demo'
    },
    assurance
  ]
});
const otherWayCard = (options = {}, report = {}) =>
  renderFolderAgentReport(
    folderAgentReportView(
      reported({ model_sentence: '', tools_sentence: '', plan: otherWayPlan(), ...report })
    ),
    stubDocument(),
    options
  );
const shapesOf = card =>
  card.querySelectorAll('.folder-agent-card__shape').map(option => ({
    step: option.dataset.shapeStep,
    checked: option.attributes['aria-checked'],
    // The mark, the icon, then the name.
    name: option.querySelector('.folder-agent-card__shape-name').children[2].textContent,
    gist: text(option, '.folder-agent-card__shape-gist')
  }));
const swapCard = (chosen, options = {}, report = {}) =>
  renderFolderAgentReport(
    folderAgentReportView(
      reported({ model_sentence: '', tools_sentence: '', plan: swapPlan(chosen), ...report })
    ),
    stubDocument(),
    options
  );
const alternativesBlock = card => card.querySelector('.folder-agent-card__alternatives');
const stepRows = card =>
  card
    .querySelectorAll('.folder-agent-card__line')
    .filter(row => row.dataset.step)
    .map(row => [row.dataset.step, row.dataset.chosen]);

test('two shapes for one folder are a choice above the plan, the other one in sight', () => {
  const card = swapCard(HOME);
  const choice = card.querySelector('.folder-agent-card__shapes');
  assert.equal(choice.attributes.role, 'radiogroup');
  // Each shape keeps its seat whichever is chosen: the group, then the Home.
  assert.deepEqual(shapesOf(card), [
    { step: GROUP, checked: 'false', name: 'A group', gist: 'One workspace per song' },
    {
      step: HOME,
      checked: 'true',
      name: 'Music Production Home',
      gist: 'One shelf for every song'
    }
  ]);
  const [other, chosen] = choice.querySelectorAll('.folder-agent-card__shape');
  assert.equal(chosen.tagName, 'BUTTON');
  assert.equal(chosen.attributes.role, 'radio');
  assert.ok(chosen.className.includes('is-chosen'));
  // What taking each gives up stays its description.
  assert.equal(chosen.attributes.title, homeTradeoff);
  assert.equal(other.attributes.title, groupTradeoff);
  // The other shape carries the hook "Use this instead" does; the chosen one
  // has nothing to press.
  assert.equal(other.dataset.altStep, GROUP);
  assert.equal(chosen.dataset.altStep, undefined);
  assert.equal(chosen.listeners.click, undefined);
  // Nothing is left for the collapsed control, so it is not drawn.
  assert.equal(alternativesBlock(card), null);
  // The main list holds only the chosen step: no unticked group row, no box.
  assert.deepEqual(stepRows(card), [[HOME, 'true']]);
  assert.ok(!card.querySelectorAll('input').some(box => box.dataset.stepHandle === GROUP));
  // The choice leads the plan; the team and the install block follow it.
  const kinds = card
    .querySelector('.folder-agent-card__run')
    .children.map(child =>
      classesOf(child).find(name => /__(shapes|plan|alternatives|installs|hires)$/.test(name))
    )
    .filter(Boolean);
  assert.deepEqual(kinds, [
    'folder-agent-card__shapes',
    'folder-agent-card__plan',
    'folder-agent-card__hires',
    'folder-agent-card__installs'
  ]);
  // A plan from before the host said each shape in a few words shows what
  // taking it gives up instead.
  const old = swapPlan(HOME);
  old.steps.forEach(step => delete step.gist);
  const before = renderFolderAgentReport(
    folderAgentReportView(reported({ model_sentence: '', tools_sentence: '', plan: old })),
    stubDocument(),
    {}
  );
  assert.deepEqual(
    shapesOf(before).map(shape => shape.gist),
    [groupTradeoff, homeTradeoff]
  );
});

test('a way that is not a shape is collapsed under "Other ways to set this up", not in the main list', () => {
  const card = otherWayCard();
  assert.equal(card.querySelector('.folder-agent-card__shapes'), null);
  const block = alternativesBlock(card);
  const toggle = block.querySelector('.folder-agent-card__alternatives-toggle');
  assert.equal(toggle.tagName, 'BUTTON');
  assert.equal(toggle.type, 'button');
  assert.equal(toggle.textContent, 'Other ways to set this up');
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  const list = block.querySelector('.folder-agent-card__alternative-list');
  assert.equal(toggle.attributes['aria-controls'], list.id);
  assert.equal(list.hidden, true);
  // The main list holds only the chosen step: no unticked place row, no box.
  assert.deepEqual(stepRows(card), [['reaper-tools', 'true']]);
  assert.ok(!card.querySelectorAll('input').some(box => box.dataset.stepHandle === 'place'));
  // After the plan.
  const kinds = card
    .querySelector('.folder-agent-card__run')
    .children.map(child => classesOf(child).find(name => /__(plan|alternatives)$/.test(name)))
    .filter(Boolean);
  assert.deepEqual(kinds, ['folder-agent-card__plan', 'folder-agent-card__alternatives']);
});

test('opening it shows the way, what it gives up and a button to take it instead', () => {
  const card = otherWayCard();
  const toggle = alternativesBlock(card).querySelector('.folder-agent-card__alternatives-toggle');
  toggle.listeners.click();
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  const rows = alternativesBlock(card).querySelectorAll('.folder-agent-card__alternative');
  assert.equal(rows.length, 1);
  assert.equal(text(rows[0], '.folder-agent-card__line-name'), PLACE_TITLE);
  assert.equal(text(rows[0], '.folder-agent-card__line-detail'), placeTradeoff);
  const use = rows[0].querySelectorAll('button');
  assert.deepEqual(
    use.map(b => b.textContent),
    ['Use this instead']
  );
  assert.equal(use[0].type, 'button');
  assert.equal(
    alternativesBlock(card).querySelector('.folder-agent-card__alternative-list').hidden,
    false
  );
  toggle.listeners.click();
  assert.equal(toggle.attributes['aria-expanded'], 'false');
});

test('no other way, no control', () => {
  // The install-block fixtures hold no alternatives.
  assert.equal(alternativesBlock(installCard(['reaper-tools', HOME])), null);
  const none = swapPlan(HOME);
  none.alternatives = [];
  const card = renderFolderAgentReport(
    folderAgentReportView(reported({ model_sentence: '', tools_sentence: '', plan: none })),
    stubDocument(),
    {}
  );
  assert.equal(alternativesBlock(card), null);
  // A plan from before the host listed alternatives has none either.
  delete none.alternatives;
  const old = renderFolderAgentReport(
    folderAgentReportView(reported({ model_sentence: '', tools_sentence: '', plan: none })),
    stubDocument(),
    {}
  );
  assert.equal(alternativesBlock(old), null);
});

test('pressing the other shape swaps the plan in place and pressing back restores the first one', async () => {
  const requests = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    const chosen = body.selected.includes(GROUP) ? GROUP : HOME;
    return { ok: true, status: 200, json: async () => ({ plan: swapPlan(chosen) }) };
  };
  const card = swapCard(HOME, { fetchImpl });
  const setUp = card.querySelectorAll('button').find(b => b.dataset.folderAgentAction === 'set_up');
  assert.equal(setUp.textContent, 'Install plugins & set up');
  assert.ok(hiresBlock(card));

  // Take the group instead: the re-plan carries the group in place of the Home.
  const otherShape = () =>
    card
      .querySelectorAll('.folder-agent-card__shape')
      .find(option => option.attributes['aria-checked'] === 'false');
  await otherShape().listeners.click();
  assert.deepEqual(requests, [{ selected: [GROUP] }]);
  assert.deepEqual(stepRows(card), [[GROUP, 'true']]);
  // The group step is drawn: the group, and a tile for the workspace it makes.
  const picture = card.querySelector('.folder-agent-card__group');
  assert.deepEqual(
    picture
      .querySelectorAll('.folder-agent-card__group-member')
      .map(tile => [tile.children[1].textContent, tile.dataset.state]),
    [['Album-1', 'planned']]
  );
  assert.equal(outcomeText(card), null);
  // The plan no longer installs or hires anything: those blocks and the count on
  // the button follow it without a reload.
  assert.equal(card.querySelector('.folder-agent-card__installs'), null);
  assert.equal(hiresBlock(card), null);
  assert.equal(setUp.textContent, 'Set it up');
  assert.equal(setUp.disabled, false);
  // The Home is now the other shape, still in sight in the same seat, with its
  // own trade-off: the mark moved, the boxes did not.
  assert.deepEqual(
    shapesOf(card).map(shape => [shape.step, shape.checked]),
    [
      [GROUP, 'true'],
      [HOME, 'false']
    ]
  );
  assert.equal(otherShape().attributes.title, homeTradeoff);
  assert.equal(alternativesBlock(card), null);

  // And back: the first plan returns, installs and hires with it.
  await otherShape().listeners.click();
  assert.deepEqual(requests, [{ selected: [GROUP] }, { selected: [HOME] }]);
  assert.deepEqual(stepRows(card), [[HOME, 'true']]);
  assert.equal(setUp.textContent, 'Install plugins & set up');
  assert.equal(card.querySelectorAll('.folder-agent-card__install').length, 1);
  assert.equal(hiresBlock(card).querySelectorAll('.folder-agent-card__hire').length, 1);
  assert.equal(otherShape().dataset.shapeStep, GROUP);
  assert.equal(card.querySelector('.folder-agent-card__group'), null);
});

test('"Use this instead" takes a way that is not a shape through the same re-plan', async () => {
  const requests = [];
  const fetchImpl = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ plan: otherWayPlan() }) };
  };
  const card = otherWayCard({ fetchImpl });
  await alternativesBlock(card)
    .querySelector('.folder-agent-card__alternative-use')
    .listeners.click();
  // The way taken is ticked and the step it excludes is dropped.
  assert.deepEqual(requests, [{ selected: ['place'] }]);
});

// One card, one press: a linked folder whose report carries, beside the become
// step, the plan Set it up runs once the folder is the work folder.
const BECOME_TITLE = 'Make Ori Music Demo this workspace’s work folder';
const linkedToolsTitle = 'Connect REAPER tools to Ori Music Demo';
const combinedReason =
  'As a linked folder, its 8 songs get no workspaces of their own. As this workspace’s work folder, they can.';
const afterPlan = (chosen, tag = '') => {
  const plan = swapPlan(chosen);
  plan.digest = `after-${chosen}${tag}`;
  // The Home is Ori's own plan for a folder of songs, whichever is chosen.
  plan.steps.find(step => step.handle === HOME).default = true;
  plan.default_reason = 'This is Ori’s default plan. Look further asks test Manager for its own.';
  if (chosen === HOME)
    plan.shelf = {
      home: 'Music Production Home',
      folder: 'Ori Music Demo',
      count: 8,
      noun: 'songs',
      new: true
    };
  return plan;
};
const combinedPlan = (chosen = HOME, extra = {}) => ({
  handoff: 'become',
  digest: 'linked',
  runnable: true,
  source: 'default',
  selected: ['become'],
  place_reason: combinedReason,
  become: {
    workspace: 'test',
    rename_to: 'Ori Music Demo',
    manager_from: 'test Manager',
    manager_to: 'Ori Music Demo Manager',
    lead: 'test Manager'
  },
  picture: {
    folder: 'Ori Music Demo',
    count: 8,
    noun: 'songs',
    workspace: 'test',
    becomes: true,
    new_name: 'Ori Music Demo'
  },
  steps: [
    {
      handle: 'become',
      kind: 'become',
      title: BECOME_TITLE,
      chosen: true,
      default: true,
      excludes: 'place',
      excludes_also: ['reaper-tools']
    },
    {
      handle: 'place',
      kind: 'place',
      title: PLACE_TITLE,
      excludes: 'become',
      excludes_also: ['reaper-tools']
    },
    {
      handle: 'reaper-tools',
      kind: 'integration',
      name: 'REAPER tools',
      title: linkedToolsTitle,
      excludes: 'become',
      excludes_also: ['place']
    }
  ],
  alternatives: [
    { step: 'place', title: PLACE_TITLE, tradeoff: placeTradeoff },
    { step: 'reaper-tools', title: linkedToolsTitle, tradeoff: 'Its songs get no workspace.' }
  ],
  lines: [
    {
      kind: 'become_place',
      step: 'become',
      name: 'test Manager stays in charge. Nothing in Ori Music Demo is moved, copied or read. Agents can still only read it.',
      outcome:
        'test Manager stays in charge. Nothing in Ori Music Demo is moved, copied or read. Agents can still only read it.'
    }
  ],
  installs: [],
  hires: [],
  after: afterPlan(chosen),
  ...extra
});
const combinedReport = (plan = combinedPlan(), report = {}) =>
  folderAgentReportView(
    reported({
      workspace_id: 'ws',
      link: 'albums',
      workspace_name: 'test',
      agent_name: 'test Manager',
      model_sentence: '',
      tools_sentence: '',
      actions: ['set_up', 'keep', 'look_further'],
      plan,
      ...report
    })
  );
const setUpButtonOf = card =>
  card.querySelectorAll('button').find(b => b.dataset.folderAgentAction === 'set_up');
const renameBoxOf = card =>
  card.querySelectorAll('input').find(box => box.dataset.becomeRename === 'true');

test('a linked folder that becomes the work folder and is set up is one plan under one button', () => {
  const view = combinedReport();
  const card = renderFolderAgentReport(view, stubDocument(), { onAction: () => {} });
  const run = card.querySelector('.folder-agent-card__run');
  assert.equal(run.dataset.place, 'become');
  assert.equal(run.dataset.combined, 'true');
  // What is being set up, and why the folder becomes the work folder first, in
  // sight; the now-and-after picture, which shows two tiles alike once the
  // names match, is not drawn.
  assert.equal(
    text(card, '.folder-agent-card__place-title'),
    'Set up the 8 songs in Ori Music Demo'
  );
  assert.equal(text(card, '.folder-agent-card__place-why'), combinedReason);
  assert.equal(card.querySelector('.folder-agent-card__place'), null);
  assert.equal(card.querySelector('.folder-agent-card__place-panel'), null);
  // The two shapes are a choice, the one in Ori's own plan marked.
  assert.deepEqual(
    shapesOf(card).map(shape => [shape.step, shape.checked]),
    [
      [GROUP, 'false'],
      [HOME, 'true']
    ]
  );
  assert.deepEqual(
    card
      .querySelectorAll('.folder-agent-card__shape')
      .map(option => [option.dataset.shapeStep, text(option, '.folder-agent-card__shape-badge')]),
    [
      [GROUP, null],
      [HOME, 'Recommended']
    ]
  );
  // One list, in the order one press runs it: the folder becomes the work
  // folder, then the plan that follows, numbered on from it.
  assert.deepEqual(stepRows(card), [
    ['become', 'true'],
    [HOME, 'true']
  ]);
  assert.deepEqual(
    card
      .querySelectorAll('.folder-agent-card__line')
      .filter(row => row.dataset.step)
      .map(row => text(row, '.folder-agent-card__line-mark')),
    ['1', '2']
  );
  assert.equal(text(card, '.folder-agent-card__run-head'), 'Plan · 2 steps');
  const [first] = card.querySelectorAll('.folder-agent-card__line');
  assert.equal(text(first, '.folder-agent-card__line-name'), BECOME_TITLE);
  // The first step is always in: its box is ticked and locked.
  const lock = first.querySelector('input');
  assert.equal(lock.checked, true);
  assert.equal(lock.disabled, true);
  assert.equal(lock.dataset.stepHandle, undefined);
  // Its rename tick names the workspace and its manager, and its marks name
  // the lead as the tick leaves it.
  const tick = first.querySelector('.folder-agent-card__become-rename');
  assert.deepEqual(
    tick.children[1].children.map(part => part.textContent),
    ['Rename this workspace ', 'Ori Music Demo', ' and its manager ', 'Ori Music Demo Manager']
  );
  assert.deepEqual(
    first
      .querySelectorAll('.folder-agent-card__place-chip')
      .map(chip => chip.children[1].textContent),
    ['Ori Music Demo Manager stays in charge', 'Agents can still only read it']
  );
  // That nothing in the folder is touched is said once, by the note the plan
  // ends on, not by a mark on its first step as well.
  assert.deepEqual(
    card
      .querySelectorAll('.folder-agent-card__line--note')
      .map(note => text(note, '.folder-agent-card__line-name')),
    ['Nothing in Ori Music Demo is moved, copied or read.']
  );
  const unnoted = combinedPlan();
  unnoted.after.lines = unnoted.after.lines.filter(line => line.kind !== 'folder');
  assert.deepEqual(
    renderFolderAgentReport(combinedReport(unnoted), stubDocument(), { onAction: () => {} })
      .querySelectorAll('.folder-agent-card__place-chip')
      .map(chip => chip.children[1].textContent),
    [
      'Ori Music Demo Manager stays in charge',
      'Nothing moved, copied or read',
      'Agents can still only read it'
    ]
  );
  // The Home step is drawn as the group step is: the Home, and the folder on
  // its shelf with a mark per song. The picture is its outcome, so the line
  // that would say it again is not drawn; the way to every action stays.
  assert.equal(outcomeText(card), null);
  assert.equal(detailsToggle(card).textContent, 'Show all 6 actions');
  // The badge sits under the shape's words, never beside its name.
  const recommended = card
    .querySelectorAll('.folder-agent-card__shape')
    .find(option => option.dataset.recommended === 'true');
  assert.deepEqual(
    recommended.children.map(child => child.className),
    [
      'folder-agent-card__shape-name',
      'folder-agent-card__shape-gist',
      'folder-agent-card__shape-badge'
    ]
  );
  const shelf = card.querySelector('.folder-agent-card__shelf');
  assert.equal(
    shelf.querySelector('.folder-agent-card__group-name').children[1].textContent,
    'Music Production Home'
  );
  assert.equal(text(shelf, '.folder-agent-card__group-label'), 'New Base');
  assert.equal(
    shelf.querySelector('.folder-agent-card__shelf-folder').children[1].textContent,
    'Ori Music Demo'
  );
  assert.equal(shelf.querySelectorAll('.folder-agent-card__place-dot').length, 8);
  assert.equal(text(shelf, '.folder-agent-card__place-count'), '8 songs on its shelf');
  // The plan that follows brings its team and its installs, and the button
  // says what that plan's own button would.
  assert.equal(hiresBlock(card).querySelectorAll('.folder-agent-card__hire').length, 1);
  assert.equal(card.querySelectorAll('.folder-agent-card__install').length, 1);
  const setUp = setUpButtonOf(card);
  assert.equal(setUp.textContent, 'Install plugins & set up');
  assert.equal(setUp.disabled, false);
  // The linked folder's other ways wait under the plan, once.
  const ways = card.querySelectorAll('.folder-agent-card__alternative');
  assert.deepEqual(
    ways.map(way => way.dataset.step),
    ['place', 'reaper-tools']
  );
  assert.equal(card.querySelectorAll('.folder-agent-card__alternatives').length, 1);
  // No heading "Steps" over a plan the title already heads.
  assert.ok(!card.querySelectorAll('h4').some(heading => heading.textContent === 'Steps'));
  // A ticket that keeps the group or Home step from starting is said above the
  // button, before the press.
  const held = renderFolderAgentReport(
    combinedReport(combinedPlan(), { ticket_open: '“Mix” is still running in this workspace.' }),
    stubDocument(),
    { onAction: () => {} }
  );
  assert.ok(
    held
      .querySelectorAll('.folder-agent-card__degraded')
      .some(line => line.textContent === '“Mix” is still running in this workspace.')
  );
});

test('the one press carries the plan that follows: its digest, the steps left ticked and the faces', async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push([url, body]);
    const chosen = body.selected.includes(GROUP) ? GROUP : HOME;
    return {
      ok: true,
      status: 200,
      json: async () => ({ plan: afterPlan(chosen, body.rename ? '' : '-unrenamed') })
    };
  };
  const presses = [];
  const view = combinedReport();
  const card = renderFolderAgentReport(view, stubDocument(), {
    fetchImpl,
    onAction: (action, _button, extra) => presses.push([action, extra])
  });
  setUpButtonOf(card).listeners.click();
  assert.deepEqual(presses, [
    [
      'set_up',
      {
        then: {
          plan_digest: `after-${HOME}`,
          selected: [HOME],
          hire_faces: { 'Portfolio Manager': '' }
        }
      }
    ]
  ]);

  // The other shape: the plan after becoming is asked for it, never the linked
  // report's own plan, and the become step stays first.
  const otherShape = () =>
    card
      .querySelectorAll('.folder-agent-card__shape')
      .find(option => option.attributes['aria-checked'] === 'false');
  await otherShape().listeners.click();
  assert.deepEqual(requests, [
    [
      '/api/personal-assistant/folder-agent/ws/links/albums/plan',
      { selected: [GROUP], after: true, rename: true }
    ]
  ]);
  assert.deepEqual(stepRows(card), [
    ['become', 'true'],
    [GROUP, 'true']
  ]);
  assert.equal(view.plan.handoff, 'become');
  assert.equal(view.plan.after.digest, `after-${GROUP}`);
  // The group is drawn under the workspace's name as the rename tick leaves it,
  // and the Home, still Ori's own plan, keeps its mark as the other shape.
  assert.equal(
    card.querySelector('.folder-agent-card__group-name').children[1].textContent,
    'Ori Music Demo'
  );
  assert.equal(card.querySelector('.folder-agent-card__shelf'), null);
  assert.equal(text(otherShape(), '.folder-agent-card__shape-badge'), 'Recommended');
  assert.equal(setUpButtonOf(card).textContent, 'Set it up');

  // The rename tick changes the names the plan is written with, so the plan
  // is asked for again and the press confirms that one.
  const box = renameBoxOf(card);
  box.checked = false;
  await box.listeners.change();
  assert.deepEqual(requests[1], [
    '/api/personal-assistant/folder-agent/ws/links/albums/plan',
    { selected: [GROUP], after: true, rename: false }
  ]);
  assert.equal(view.becomeRename, false);
  assert.equal(renameBoxOf(card).checked, false);
  assert.equal(
    card.querySelector('.folder-agent-card__group-name').children[1].textContent,
    'test'
  );
  assert.equal(
    card.querySelectorAll('.folder-agent-card__place-chip')[0].children[1].textContent,
    'test Manager stays in charge'
  );
  presses.length = 0;
  setUpButtonOf(card).listeners.click();
  assert.deepEqual(presses[0][1], {
    then: { plan_digest: `after-${GROUP}-unrenamed`, selected: [GROUP], hire_faces: {} }
  });
});

test('another way for the linked folder leaves the one plan, and coming back brings it again', async () => {
  const requests = [];
  const handOff = () => {
    const plan = combinedPlan();
    delete plan.after;
    plan.handoff = 'place';
    plan.selected = ['place'];
    plan.steps.forEach(step => {
      step.chosen = step.handle === 'place';
    });
    plan.alternatives = [
      {
        step: 'become',
        title: BECOME_TITLE,
        tradeoff: 'Ori Music Demo becomes test’s work folder.'
      }
    ];
    plan.lines = [];
    return plan;
  };
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    const plan = body.selected.includes('become') ? combinedPlan() : handOff();
    return { ok: true, status: 200, json: async () => ({ plan }) };
  };
  const presses = [];
  const view = combinedReport();
  view.becomeRename = false;
  const card = renderFolderAgentReport(view, stubDocument(), {
    fetchImpl,
    onAction: (action, _button, extra) => presses.push([action, extra])
  });
  // "Use this instead" on the hand-off asks the linked report's own plan for
  // that way alone: not the plan after becoming, and not its ticked steps.
  const use = step =>
    card
      .querySelectorAll('.folder-agent-card__alternative-use')
      .find(button => button.dataset.altStep === step);
  await use('place').listeners.click();
  assert.deepEqual(requests, [{ selected: ['place'] }]);
  assert.equal(view.plan.handoff, 'place');
  assert.equal(card.querySelector('.folder-agent-card__run').dataset.combined, undefined);
  assert.ok(
    card.querySelector('.folder-agent-card__place-panel'),
    'the hand-off is its own picture'
  );
  assert.equal(setUpButtonOf(card).textContent, 'Create its own workspace…');
  setUpButtonOf(card).listeners.click();
  assert.deepEqual(presses[0], ['set_up', { selected: ['place'], hire_faces: {} }]);

  // Back on becoming: the plan that follows comes with it, its rename tick
  // ticked again, as the host wrote that plan.
  await use('become').listeners.click();
  assert.deepEqual(requests[1], { selected: ['become'] });
  assert.equal(card.querySelector('.folder-agent-card__run').dataset.combined, 'true');
  assert.equal(view.becomeRename, undefined);
  assert.equal(renameBoxOf(card).checked, true);
  assert.deepEqual(stepRows(card), [
    ['become', 'true'],
    [HOME, 'true']
  ]);
  presses.length = 0;
  setUpButtonOf(card).listeners.click();
  assert.equal(presses[0][1].then.plan_digest, `after-${HOME}`);

  // The linked folder's tools share a handle with a step of the plan that
  // follows; taken as another way they are the linked report's, alone.
  await use('reaper-tools').listeners.click();
  assert.deepEqual(requests[2], { selected: ['reaper-tools'] });
});

test('"Recommended" marks the shape in Ori’s own plan, and never over an agent’s plan', () => {
  const own = swapPlan(GROUP);
  own.steps.find(step => step.handle === HOME).default = true;
  const badges = plan =>
    renderFolderAgentReport(
      folderAgentReportView(reported({ model_sentence: '', tools_sentence: '', plan })),
      stubDocument(),
      {}
    )
      .querySelectorAll('.folder-agent-card__shape')
      .map(option => [option.dataset.shapeStep, option.dataset.recommended || '']);
  // The owner took the group; the Home is still marked as the one Ori would.
  assert.deepEqual(badges(own), [
    [GROUP, ''],
    [HOME, 'true']
  ]);
  // The agent says what it recommends in its own words.
  assert.deepEqual(badges({ ...own, source: 'agent', words: 'Start with [group].' }), [
    [GROUP, ''],
    [HOME, '']
  ]);
  // A plan from before the host marked its defaults has no mark.
  assert.deepEqual(badges(swapPlan(HOME)), [
    [GROUP, ''],
    [HOME, '']
  ]);
});

// The group step is drawn, before the run and during it: the workspace as a
// group with its lead, and one tile per member under the name the host gave
// its line.
const buildLines = (states = []) =>
  [
    {
      kind: 'promote',
      step: GROUP,
      name: 'Turns Ori Music Demo into a group',
      outcome: 'Turns Ori Music Demo into a group'
    },
    {
      kind: 'member',
      step: GROUP,
      name: 'Creates Album-1, linked to its own folder',
      member: 'Album-1',
      outcome: 'Creates 2 workspaces'
    },
    {
      kind: 'member',
      step: GROUP,
      name: 'Creates Album-2, linked to its own folder',
      member: 'Album-2',
      outcome: 'Creates 2 workspaces'
    },
    {
      kind: 'existing_member',
      step: GROUP,
      name: 'Old Songs',
      member: 'Old Songs',
      detail: 'already a workspace · included as a member'
    },
    { kind: 'more_members', step: GROUP, name: '3 more, add them later' }
  ].map((line, i) => (states[i] ? { ...line, state: states[i] } : line));
const buildSteps = [{ handle: GROUP, kind: 'group', title: GROUP_TITLE, chosen: true }];
const tilesOf = card =>
  card
    .querySelectorAll('.folder-agent-card__group-member')
    .map(tile => [tile.children[1].textContent, tile.dataset.state]);

test('a group step draws its group and a tile per member, arriving once', () => {
  const draw = now =>
    renderFolderAgentReport(
      folderAgentReportView(
        reported({
          workspace_id: 'ws-build-plan',
          model_sentence: '',
          tools_sentence: '',
          plan: {
            digest: 'build',
            runnable: true,
            source: 'default',
            selected: [GROUP],
            steps: buildSteps,
            installs: [],
            hires: [],
            lines: [...buildLines(), assurance]
          }
        })
      ),
      stubDocument(),
      { now }
    );
  const card = draw(1_000_000);
  const picture = card.querySelector('.folder-agent-card__group');
  assert.equal(picture.dataset.phase, 'plan');
  assert.equal(
    picture.querySelector('.folder-agent-card__group-name').children[1].textContent,
    'Ori Music Demo'
  );
  assert.equal(text(picture, '.folder-agent-card__group-label'), 'Group');
  assert.equal(
    picture.querySelector('.folder-agent-card__group-lead').children[1].textContent,
    'Ori Music Demo Manager'
  );
  assert.deepEqual(tilesOf(card), [
    ['Album-1', 'planned'],
    ['Album-2', 'planned'],
    ['Old Songs', 'planned']
  ]);
  const tiles = picture.querySelectorAll('.folder-agent-card__group-member');
  // Each tile knows its place in the row, for the order it arrives in.
  assert.deepEqual(
    tiles.map(tile => tile.attributes.style),
    ['--i:0', '--i:1', '--i:2']
  );
  // A workspace that already exists is marked, and read as one.
  assert.equal(tiles[2].dataset.existing, 'true');
  assert.equal(tiles[0].dataset.existing, undefined);
  assert.equal(text(tiles[2], '.visually-hidden'), ', already a workspace');
  // The tiles are a list of names, not hidden decoration.
  assert.equal(picture.attributes['aria-hidden'], undefined);
  assert.equal(picture.querySelector('.folder-agent-card__group-members').attributes.role, 'list');
  assert.equal(tiles[0].attributes.role, 'listitem');
  // What the picture leaves out stays in the host's words.
  assert.equal(text(picture, '.folder-agent-card__group-note'), '3 more, add them later');
  // The picture stands in for the outcome line and its "Show all" button.
  assert.equal(card.querySelector('.folder-agent-card__outcomes'), null);
  assert.equal(card.querySelector('.folder-agent-card__details-toggle'), null);
  // It plays the first time the plan is shown, and for a moment after; a
  // redraw later (a tick, a swap back) finds it already built.
  assert.equal(picture.dataset.build, 'true');
  assert.equal(draw(1_000_900).querySelector('.folder-agent-card__group').dataset.build, 'true');
  assert.equal(draw(1_005_000).querySelector('.folder-agent-card__group').dataset.build, undefined);
});

// buildRun draws one look at a group run: the lines' states, the run's status,
// the moment of the look, and what the host's receipt names once it is over.
const buildRun = (workspaceID, states, status, now, receipt) =>
  renderFolderAgentReport(
    folderAgentReportView(
      reported({
        workspace_id: workspaceID,
        state: status === 'running' ? 'setting_up' : 'set_up',
        actions: [],
        plan: {
          digest: 'build',
          runnable: true,
          selected: [GROUP],
          lines: [],
          steps: buildSteps
        },
        setup: {
          status,
          started_at: '2026-11-11T10:00:00Z',
          ...(status === 'running' ? {} : { finished_at: '2026-11-11T10:00:09Z' }),
          lines: buildLines(states),
          ...(receipt ? { receipt } : {})
        }
      })
    ),
    stubDocument(),
    { now }
  );
const freshTiles = card =>
  card
    .querySelectorAll('.folder-agent-card__group-member')
    .map(tile => tile.dataset.fresh === 'true');

test('during the run each tile follows its own line, and lights up once when its workspace is made', () => {
  const T = 2_000_000;
  const run = (states, status = 'running', now = T) =>
    buildRun('ws-build-run', states, status, now);
  const first = run(['done', 'working']);
  const picture = first.querySelector('.folder-agent-card__group');
  assert.equal(picture.dataset.phase, 'running');
  assert.equal(picture.dataset.build, undefined);
  assert.equal(picture.querySelector('.folder-agent-card__group-head').dataset.state, 'done');
  assert.deepEqual(tilesOf(first), [
    ['Album-1', 'working'],
    ['Album-2', 'waiting'],
    ['Old Songs', 'waiting']
  ]);
  assert.deepEqual(freshTiles(first), [false, false, false]);
  // The picture is the step's progress: its lines are not listed under it.
  assert.equal(first.querySelector('.folder-agent-card__actions-line'), null);
  // The next look finds Album-1 made: its tile lights up.
  const second = run(['done', 'done', 'working'], 'running', T + 1000);
  assert.deepEqual(tilesOf(second), [
    ['Album-1', 'done'],
    ['Album-2', 'working'],
    ['Old Songs', 'waiting']
  ]);
  assert.deepEqual(freshTiles(second), [true, false, false]);
  assert.equal(
    text(second.querySelectorAll('.folder-agent-card__group-member')[0], '.visually-hidden'),
    ', Done'
  );
  // Another drawing of the same report in the same moment (the page behind a
  // dialog) lights it too; a look after that finds it already made.
  assert.deepEqual(freshTiles(run(['done', 'done', 'working'], 'running', T + 1100)), [
    true,
    false,
    false
  ]);
  assert.deepEqual(freshTiles(run(['done', 'done', 'working'], 'running', T + 4000)), [
    false,
    false,
    false
  ]);
  // A run that stopped keeps its lines under the picture, with what failed.
  const stopped = run(['done', 'done', 'failed', 'waiting'], 'stopped', T + 5000);
  assert.deepEqual(tilesOf(stopped), [
    ['Album-1', 'done'],
    ['Album-2', 'failed'],
    ['Old Songs', 'waiting']
  ]);
  assert.ok(stopped.querySelector('.folder-agent-card__actions-line'));
  // A run saved before the host named each line's workspace keeps its lines.
  const old = renderFolderAgentReport(
    folderAgentReportView(
      reported({
        workspace_id: 'ws-build-old',
        state: 'setting_up',
        actions: [],
        plan: { digest: 'build', runnable: true, selected: [GROUP], lines: [], steps: buildSteps },
        setup: {
          status: 'running',
          started_at: '2026-11-11T10:00:00Z',
          lines: buildLines(['done', 'working']).map(line => ({ ...line, member: '' }))
        }
      })
    ),
    stubDocument(),
    {}
  );
  assert.equal(old.querySelector('.folder-agent-card__group'), null);
  assert.ok(old.querySelector('.folder-agent-card__actions-line'));
});

test('a finished run keeps the group as what was built: its tiles light up in turn and open their workspaces', () => {
  const T = 3_000_000;
  // The host's receipt names the group's members as they were made: Album-2
  // was taken, so its workspace is "Album-2 2"; one member has no page to open.
  const receipt = {
    group: true,
    members: [
      { name: 'Album-1', route: '/workspaces/album-1' },
      { name: 'Album-2 2', route: '/workspaces/album-2-2' },
      { name: 'Old Songs' }
    ]
  };
  const allDone = ['done', 'done', 'done', 'done'];
  // A run quicker than the eye: one look finds nothing made, the next finds
  // the run over.
  const waiting = buildRun('ws-build-done', ['working'], 'running', T);
  assert.deepEqual(freshTiles(waiting), [false, false, false]);
  const done = buildRun('ws-build-done', allDone, 'done', T + 800, receipt);
  const picture = done.querySelector('.folder-agent-card__group');
  assert.equal(picture.dataset.phase, 'done');
  // The tiles are the receipt's members, under the names they were made with.
  assert.deepEqual(tilesOf(done), [
    ['Album-1', 'done'],
    ['Album-2 2', 'done'],
    ['Old Songs', 'done']
  ]);
  const tiles = picture.querySelectorAll('.folder-agent-card__group-member');
  // Every tile made since the last look lights up, one after another.
  assert.deepEqual(freshTiles(done), [true, true, true]);
  assert.deepEqual(
    tiles.map(tile => tile.attributes.style),
    ['--i:0;--made:0', '--i:1;--made:1', '--i:2;--made:2']
  );
  // The row lights within the beat the finished card is held before the place
  // opens: three tiles keep the full step, many share the span.
  assert.equal(picture.attributes.style, '--made-step:110ms');
  // A tile is the way into its workspace, by the route the receipt gives it;
  // one with no page stays words.
  assert.deepEqual(
    tiles.map(tile => [tile.tagName, tile.href]),
    [
      ['A', '/workspaces/album-1'],
      ['A', '/workspaces/album-2-2'],
      ['SPAN', undefined]
    ]
  );
  // The list still holds one item per tile.
  const seats = picture.querySelector('.folder-agent-card__group-members').children;
  assert.deepEqual(
    seats.map(seat => seat.attributes.role),
    ['listitem', 'listitem', 'listitem']
  );
  assert.equal(tiles[0].attributes.role, undefined);
  // What each step did stays under its title, closed, as before.
  const step = done
    .querySelectorAll('.folder-agent-card__line')
    .find(row => row.dataset.step === GROUP);
  assert.equal(step.dataset.collapsed, 'true');
  assert.ok(step.querySelector('.folder-agent-card__actions-line'));
  // A later look, and a page opened after the run, show it built and still.
  const later = buildRun('ws-build-done', allDone, 'done', T + 9000, receipt);
  assert.deepEqual(freshTiles(later), [false, false, false]);
  assert.deepEqual(
    later.querySelectorAll('.folder-agent-card__group-member').map(tile => tile.attributes.style),
    ['--i:0', '--i:1', '--i:2']
  );
  const reopened = buildRun('ws-build-reopened', allDone, 'done', T, receipt);
  assert.deepEqual(freshTiles(reopened), [false, false, false]);
  assert.equal(reopened.querySelectorAll('.folder-agent-card__group-member')[0].tagName, 'A');
  // A run saved before the receipt named its members keeps its lines' names,
  // as words.
  const unnamed = buildRun('ws-build-unnamed', allDone, 'done', T, { group: true });
  assert.deepEqual(
    unnamed
      .querySelectorAll('.folder-agent-card__group-member')
      .map(tile => [tile.tagName, tile.children[1].textContent]),
    [
      ['SPAN', 'Album-1'],
      ['SPAN', 'Album-2'],
      ['SPAN', 'Old Songs']
    ]
  );
});

test('old setup no longer solicits a grant', () => {
  const raw = reported({ state: 'set_up', filing_permission_required: true });
  assert.equal(folderAgentReportView(raw).title, 'Ori Music Demo is set up');
  assert.equal(
    folderAgentReportView({ ...raw, filing_permission_required: false }).title,
    'Ori Music Demo is set up'
  );
});

test('manager reports no longer subscribe to old grant transitions', async () => {
  const doc = stubDocument();
  const listeners = new Map();
  doc.addEventListener = (type, handler) => listeners.set(type, handler);
  doc.removeEventListener = type => listeners.delete(type);
  const host = doc.createElement('div');
  let raw = reported({
    state: 'set_up',
    filing_permission_required: true,
    setup: { status: 'done', lines: [] },
    plan: { steps: [{ kind: 'file_curator', chosen: true }], lines: [] }
  });
  let reads = 0;
  await mountWorkspaceFolderAgent(host, 'ws-1', {
    doc,
    fetchImpl: async () => {
      reads++;
      return { ok: true, json: async () => ({ folder_agent: raw }) };
    }
  });
  assert.equal(listeners.has('ori:file-janitor-changed'), false);
  assert.equal(reads, 1);
  assert.equal(text(host, '.folder-agent-card__title'), 'Ori Music Demo is set up');
});

test('a plan that changed after it was shown is redrawn on the owner’s own choice, not Ori’s default', async () => {
  const calls = [];
  const raw = reported({ model_sentence: '', tools_sentence: '', plan: swapPlan(GROUP) });
  const owners = swapPlan(HOME);
  const respond = replan => async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    if (url.endsWith('/setup'))
      return {
        ok: false,
        status: 409,
        json: async () => ({
          error: 'The plan changed since it was shown. Review it again.',
          plan_changed: true,
          folder_agent: raw
        })
      };
    return replan();
  };
  const view = folderAgentReportView(reported({ plan: swapPlan(HOME) }));

  // The server refused, so the card gets its view back, with the plan for the
  // steps the owner had ticked: the Home they chose, the hires they were shown.
  let result = await postFolderAgentAction(
    view,
    'set_up',
    respond(async () => ({ ok: true, status: 200, json: async () => ({ plan: owners }) })),
    { selected: [HOME] }
  );
  assert.deepEqual(
    calls.map(([url, body]) => [url.replace(/^.*folder-agent\/ws-1/, ''), body]),
    [
      [
        '/setup',
        { plan_digest: `swap-${HOME}`, hire_faces: { 'Portfolio Manager': '' }, selected: [HOME] }
      ],
      ['/plan', { selected: [HOME] }]
    ]
  );
  assert.match(result.error, /plan changed/);
  const redrawn = folderAgentReportView(result.view);
  assert.deepEqual(redrawn.plan.selected, [HOME]);
  assert.equal(redrawn.plan.hires.length, 1);
  assert.equal(redrawn.plan.digest, `swap-${HOME}`);

  // If that re-plan cannot be had, the server's own view stands.
  calls.length = 0;
  result = await postFolderAgentAction(
    view,
    'set_up',
    respond(async () => ({ ok: false, status: 500, json: async () => ({}) })),
    { selected: [HOME] }
  );
  assert.equal(folderAgentReportView(result.view).plan.digest, `swap-${GROUP}`);
  result = await postFolderAgentAction(
    view,
    'set_up',
    respond(async () => {
      throw new Error('offline');
    }),
    { selected: [HOME] }
  );
  assert.equal(folderAgentReportView(result.view).plan.digest, `swap-${GROUP}`);

  // Any other refusal is shown as before: no second request.
  calls.length = 0;
  result = await postFolderAgentAction(
    view,
    'set_up',
    async (url, init) => {
      calls.push([url, JSON.parse(init.body)]);
      return {
        ok: false,
        status: 409,
        json: async () => ({ error: 'Answer the question first.', folder_agent: raw })
      };
    },
    { selected: [HOME] }
  );
  assert.equal(calls.length, 1);
  assert.equal(result.error, 'Answer the question first.');
  assert.equal(folderAgentReportView(result.view).plan.digest, `swap-${GROUP}`);
});

test('a changed-plan redraw reviews the same material draft and stable-key face', async () => {
  const key = `${HOME}/home/manager`;
  const raw = reported({
    plan: {
      ...homePlanOf(newHomeLines),
      hires: [
        hire('Aster', {
          key,
          role_id: 'manager',
          character: 'builder',
          provider: 'claude',
          model_id: 'alternate'
        })
      ]
    }
  });
  const view = folderAgentReportView(raw);
  const choice = { name: 'Aster', provider: 'claude', model: 'alternate', step: HOME };
  view.hireDrafts = new Map([[key, choice]]);
  view.hireFaces = new Map([[key, { character: 'builder', step: HOME }]]);
  const requests = [];
  const result = await postFolderAgentAction(
    view,
    'set_up',
    async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return requests.length === 1
        ? {
            ok: false,
            json: async () => ({
              error: 'Review the current plan.',
              plan_changed: true,
              folder_agent: raw
            })
          }
        : {
            ok: true,
            json: async () => ({ plan: { ...raw.plan, digest: 'fresh-material-consent' } })
          };
    },
    { selected: [HOME] }
  );
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].hire_edits, requests[0].hire_edits);
  assert.deepEqual(requests[1].hire_edits[key], {
    name: 'Aster',
    provider: 'claude',
    model: 'alternate'
  });
  const next = folderAgentReportView(result.view);
  assert.equal(next.hireDrafts, view.hireDrafts);
  assert.equal(next.hireFaces, view.hireFaces);
  assert.equal(next.plan.hires[0].key, key);
  assert.equal(next.plan.hires[0].name, 'Aster');
  assert.equal(next.plan.hires[0].character, 'builder');
});

function editableHireCard({ reject = false } = {}) {
  const doc = stubDocument();
  const win = faceWindow();
  doc.defaultView = win;
  const requests = [];
  const mounts = [];
  const appearances = [];
  let input;
  win.AgentCreateForm = {
    mount(host, options) {
      mounts.push(options);
      input = doc.createElement('input');
      input.value = options.values.name;
      host.append(input);
      return {
        get: field => (field === 'name' ? input : null),
        focus: () => {
          doc.activeElement = input;
        },
        extract: () => ({
          valid: true,
          values: {
            name: input.value,
            provider: 'claude',
            model: 'alternate',
            role: 'forged',
            systemPrompt: 'must not send',
            reasoningEffort: 'max'
          }
        })
      };
    }
  };
  win.AgentAppearanceEditor = {
    create(options) {
      appearances.push(options);
      return {
        setAgentName() {},
        destroy() {},
        appearance: () => ({ mode: 'character', character: { catalog_id: 'builder' } })
      };
    }
  };
  const key = `${HOME}/home/manager`;
  const rawPlan = {
    ...homePlanOf(newHomeLines),
    hires: [
      hire('Manager', {
        key,
        role_id: 'manager',
        provider: 'claude',
        model_id: 'original',
        character: 'analyst',
        job: 'Plans the work.'
      })
    ],
    hire_models: [{ provider: 'claude', model: 'alternate', label: 'Alternate' }]
  };
  const view = folderAgentReportView(
    reported({ plan: rawPlan, model_sentence: '', tools_sentence: '' })
  );
  const actions = [];
  const fetchImpl = async (url, init) => {
    if (!init) return { ok: true, json: async () => [] };
    requests.push([url, JSON.parse(init.body)]);
    if (reject) return { ok: false, json: async () => ({ error: 'That name is taken.' }) };
    const edit = JSON.parse(init.body).hire_edits[key];
    return {
      ok: true,
      json: async () => ({
        plan: {
          ...rawPlan,
          digest: 'reviewed-edit',
          hires: [
            {
              ...rawPlan.hires[0],
              name: edit.name,
              model: 'alternate (claude)',
              model_id: edit.model,
              provider: edit.provider
            }
          ]
        }
      })
    };
  };
  const card = renderFolderAgentReport(view, doc, {
    fetchImpl,
    onAction: (...args) => actions.push(args)
  });
  const trigger = card.querySelector('.folder-agent-card__hire-edit');
  trigger.focus = () => {
    doc.activeElement = trigger;
  };
  return {
    doc,
    card,
    view,
    key,
    trigger,
    requests,
    mounts,
    appearances,
    actions,
    name: () => input,
    setUpButton: () =>
      card.querySelectorAll('button').find(button => button.dataset.folderAgentAction === 'set_up')
  };
}

for (const action of ['cancel', 'escape']) {
  test(`planned-agent ${action} discards the shared form without a profile or plan write`, async () => {
    const f = editableHireCard();
    await f.trigger.listeners.click();
    assert.equal(f.mounts[0].profile, 'template');
    assert.deepEqual(f.mounts[0].omitFields, ['systemPrompt', 'reasoningEffort']);
    assert.equal(f.appearances[0].mode, 'create');
    assert.equal(f.appearances[0].allowGeneratedColor, false);
    assert.deepEqual(f.appearances[0].allowedModes, ['generated', 'character']);
    f.name().value = 'Discard me';
    const editor = f.card.querySelector('.folder-agent-card__hire-editor');
    assert.equal(f.setUpButton().disabled, true);
    if (action === 'escape')
      editor.listeners.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    else
      editor
        .querySelectorAll('button')
        .find(button => button.textContent === 'Cancel')
        .listeners.click();
    assert.equal(f.requests.length, 0);
    assert.equal(f.view.hireDrafts.size, 0);
    assert.equal(f.view.plan.hires[0].name, 'Manager');
    assert.equal(f.doc.activeElement, f.trigger);
  });
}

test('saving a planned agent reviews material fields only and retains its stable face identity', async () => {
  const f = editableHireCard();
  await f.trigger.listeners.click();
  f.name().value = 'Aster';
  const editor = f.card.querySelector('.folder-agent-card__hire-editor');
  await editor.listeners.submit({ preventDefault() {} });
  assert.equal(f.requests.length, 1);
  assert.ok(f.requests[0][0].endsWith('/plan'));
  assert.deepEqual(f.requests[0][1].hire_edits, {
    [f.key]: { name: 'Aster', provider: 'claude', model: 'alternate' }
  });
  assert.equal(f.view.plan.digest, 'reviewed-edit');
  assert.equal(f.view.plan.hires[0].name, 'Aster');
  assert.equal(f.view.plan.hires[0].character, 'builder');
  assert.equal(f.view.hireFaces.get(f.key).character, 'builder');
  const button = f.setUpButton();
  assert.equal(button.disabled, false);
  button.listeners.click();
  assert.deepEqual(f.actions[0][2].hire_edits, f.requests[0][1].hire_edits);
  assert.deepEqual(f.actions[0][2].hire_faces, { [f.key]: 'builder' });
});

test('a refused draft save keeps editing and does not change the reviewed team or face', async () => {
  const f = editableHireCard({ reject: true });
  await f.trigger.listeners.click();
  f.name().value = 'Taken';
  const editor = f.card.querySelector('.folder-agent-card__hire-editor');
  await editor.listeners.submit({ preventDefault() {} });
  assert.equal(f.view.hireDrafts.size, 0);
  assert.equal(f.view.hireFaces.size, 0);
  assert.equal(f.view.plan.hires[0].name, 'Manager');
  assert.equal(text(editor, '.folder-agent-card__error'), 'That name is taken.');
  assert.equal(f.setUpButton().disabled, true);
});

test('a card that cannot act lists the other way without a button to take it', () => {
  // No Set it up on this card (for example the owner has not answered the
  // premise): the plan reads, nothing on it can be changed.
  const card = otherWayCard({}, { actions: ['keep', 'look_further'] });
  const block = alternativesBlock(card);
  assert.ok(block);
  assert.equal(block.querySelectorAll('.folder-agent-card__alternative-use').length, 0);
  assert.equal(block.querySelectorAll('.folder-agent-card__alternative').length, 1);
  // The same for two shapes: both are shown, the other cannot be pressed.
  const shapes = swapCard(HOME, {}, { actions: ['keep', 'look_further'] });
  const other = shapes
    .querySelectorAll('.folder-agent-card__shape')
    .find(option => option.attributes['aria-checked'] === 'false');
  assert.equal(other.disabled, true);
  assert.equal(other.listeners.click, undefined);
});

// hire-starts-look PRD 32: a linked folder's Remember step shows the entry it
// would save on the line under it, ticked or not.
test('the Remember step shows the sentence it would save, ticked or not', () => {
  const entry = 'What Stems is: The Stems folder holds one subfolder, Kick.';
  const remember = chosen => ({
    handle: 'remember-folder',
    kind: 'remember-folder',
    title: 'Remember what Stems is',
    why: entry,
    chosen
  });
  const card = chosen =>
    renderFolderAgentReport(
      folderAgentReportView(
        reported({
          link: 'l1',
          candidates: [],
          plan: {
            digest: 'd',
            runnable: true,
            source: 'default',
            selected: chosen ? ['remember-folder'] : [],
            steps: [remember(chosen)],
            lines: chosen
              ? [
                  {
                    kind: 'remember-folder',
                    name: 'Save what Stems is in Memory',
                    outcome: 'Save what Stems is in Memory',
                    detail: entry,
                    step: 'remember-folder'
                  }
                ]
              : []
          }
        })
      ),
      stubDocument()
    );
  for (const ticked of [true, false]) {
    const row = card(ticked)
      .querySelectorAll('.folder-agent-card__line')
      .find(node => node.dataset.step === 'remember-folder');
    assert.ok(row, `row drawn (ticked ${ticked})`);
    assert.equal(row.dataset.chosen, ticked ? 'true' : 'false');
    assert.deepEqual(
      row.querySelectorAll('.folder-agent-card__line-detail').map(node => node.textContent),
      [entry]
    );
    assert.equal(text(row, '.folder-agent-card__line-name'), 'Remember what Stems is');
  }
});

test('the pictures stand still for reduced motion, stack on a phone and keep their accent words readable', () => {
  const css = readFileSync(new URL('../../css/home-command.css', import.meta.url), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    ''
  );
  // The part of a picture a selector ends on: its last place-* or group-* class.
  const part = selector =>
    [...selector.matchAll(/\.(folder-agent-card__(?:place|group)-[a-z-]+)/g)].pop()?.[1];
  const partsOf = (rules, wanted) => {
    const found = new Set();
    for (const [, selectors, body] of rules.matchAll(/([^{}@]+)\{([^{}]*)\}/g))
      if (wanted.test(body))
        selectors
          .split(',')
          .map(part)
          .filter(Boolean)
          .forEach(name => found.add(name));
    return found;
  };
  // Every part of the two pictures that moves is named by the rule that turns
  // the movement off, so a new animation cannot be added without it.
  const moving = partsOf(css, /\banimation:\s*folder-agent-/);
  assert.deepEqual([...moving].sort(), [
    'folder-agent-card__group-member',
    'folder-agent-card__place-dot',
    'folder-agent-card__place-tile'
  ]);
  const reduced = [
    ...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)
  ]
    .map(match => match[1])
    .join('\n');
  const still = partsOf(reduced, /animation:\s*none\s*!important/);
  for (const name of moving) assert.ok(still.has(name), `${name} stands still for reduced motion`);
  assert.doesNotMatch(
    css.match(/\.folder-agent-card__(?:place|group|shape)[^{]*\{[^}]*\}/g).join('\n'),
    /\btransition:/
  );

  // On a phone the two sides stack and the arrow points down; the tiles and the
  // shapes are grids that drop to fewer columns, and a long name is cut.
  const narrow =
    css.match(/@media \(max-width: 520px\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/)?.[1] || '';
  assert.match(narrow, /\.folder-agent-card__place-tiles\s*\{[^}]*flex-direction: column/);
  assert.match(narrow, /\.folder-agent-card__place-arrow\s*\{[^}]*transform: rotate\(90deg\)/);
  assert.match(css, /\.folder-agent-card__place-tile\s*\{[^}]*min-width: 0/);
  assert.match(
    css,
    /\.folder-agent-card__group-members\s*\{[^}]*grid-template-columns: repeat\(auto-fill, minmax\(/
  );
  assert.match(
    css,
    /\.folder-agent-card__shapes\s*\{[^}]*grid-template-columns: repeat\(auto-fit, minmax\(/
  );
  assert.match(
    css,
    /\.folder-agent-card__group-member > span:nth-child\(2\)\s*\{[^}]*text-overflow: ellipsis/
  );

  // Accent words use the token that follows the theme where Home's is not set:
  // the primary green alone is too dark to read on a dark card.
  for (const selector of [
    'place-tile\\.is-to \\.folder-agent-card__place-when',
    'place-arrow',
    'group-label'
  ]) {
    const rule =
      css.match(new RegExp(`\\.folder-agent-card__${selector}\\s*\\{([^}]*)\\}`))?.[1] || '';
    assert.match(
      rule,
      /color: var\(--hc-amber, var\(--cozy-moss, var\(--primary-color\)\)\)/,
      selector
    );
  }
});

function guidedPlan() {
  const payload = assistantPlan();
  payload.plan.intro = {
    artwork: 'iVBORw0KGgoAAAAB',
    alt: 'Studio',
    title: 'Set up your studio?',
    intro: 'Resume here.',
    benefits: ['Track your projects', 'Plan time']
  };
  payload.plan.plugin = { name: 'Project Base', step: 'none', version: '1.0.0' };
  return payload;
}

function pluginReview({
  music = '0.15.0',
  musicStep = 'install',
  tools = '0.14.1',
  change = {},
  trust = {},
  dashboard = {}
} = {}) {
  const doc = stubDocument();
  const choice = guidedPlan();
  choice.version = music;
  choice.plan.plugin = { name: 'Music Project Management', step: musicStep, version: music };
  choice.plugin_disclosure = {
    Name: 'music-project-management',
    Version: music,
    Fingerprint: 'music'
  };
  choice.plan.tools = {
    ...toolsDisclosure,
    version: tools,
    first_ori: '0.0.138',
    purpose: 'REAPER project access and live control',
    ...change,
    trust: { Name: 'reaper-plugin', Version: tools, Fingerprint: 'tools', ...trust }
  };
  const lifecycle = {
    icon: report => {
      const slot = doc.createElement('span');
      slot.className = 'plugin-identity-icon';
      slot.dataset.report = report?.Fingerprint || 'fallback';
      return slot;
    },
    reviewedFingerprint: ({ trust }) => trust.Fingerprint,
    trustModel: report => ({
      name: report.Name,
      scopes: report.SymbolicScopes || [],
      warnings: report.Warnings || [],
      mcpCommands: report.MCPCommands || [],
      unsupported: [],
      services: report === choice.plugin_disclosure ? [] : [{}],
      artifacts: report === choice.plugin_disclosure ? [] : [{}],
      surfaces: report.Surfaces || [],
      capabilities: report.SurfaceCapabilities || [],
      dashboard:
        report === choice.plugin_disclosure
          ? {
              label: 'Songs',
              fileTree: { columns: ['Last saved'] },
              reads: ['home.projects', 'home.sheet', 'home.labels', 'home.fill'].map(id => ({
                id
              })),
              screens: [],
              hosts: [],
              keys: [],
              operations: [],
              ...dashboard
            }
          : null
    }),
    renderTrustReport: () => doc.createElement('aside')
  };
  const copy = doc.createElement('div');
  renderBaseSetupPlan(doc, copy, choice, lifecycle, { phase: 'review' });
  return { plan: choice.plan, copy, rows: copy.querySelectorAll('.music-plugin-row') };
}

test('the last step counts new installs and shows the one Ori requirement for both releases', () => {
  const { plan, copy, rows } = pluginReview();
  assert.equal(baseReviewTitle(plan), 'Ori will install 2 plugins');
  assert.equal(text(copy, '.base-guide-note'), 'REAPER Assistant will join your team.');
  assert.deepEqual(
    rows.map(row => text(row, 'b')),
    ['Music Project Management', 'Ori REAPER Plugin']
  );
  assert.deepEqual(
    rows.map(row => row.open),
    [false, false]
  );
  assert.match(text(rows[0], 'small'), /Songs tab/);
  assert.match(text(rows[1], 'small'), /Downloads and runs a local service/);
  assert.equal(copy.querySelectorAll('aside').length, 2);
  assert.equal(copy.querySelectorAll('.music-setup-compatible').length, 1);
  assert.equal(text(copy, '.music-setup-compatible'), 'Requires Ori Agent 0.0.144 or later');
  assert.ok(!copy.all().some(n => n.textContent.includes('home_sheet_v1')));
  const mixed = pluginReview({ music: '0.16.0', change: { step: 'enable' } });
  assert.equal(text(mixed.copy, '.music-setup-compatible'), 'Requires Ori Agent 0.0.145 or later');
  assert.equal(baseReviewTitle(mixed.plan), 'Ori will install 1 plugin');
  assert.equal(text(mixed.rows[1], 'b'), 'Turn on Ori REAPER Plugin');
  assert.doesNotMatch(text(mixed.rows[1], 'small'), /Downloads/);
  const ready = { step: 'none' };
  assert.equal(
    baseReviewTitle({ plugin: ready, tools: { step: 'update' } }),
    'Review plugin changes'
  );
  assert.equal(
    baseReviewTitle({ plugin: ready, tools: { why: 'Unavailable' } }),
    'Review Base setup'
  );
});

test('the compact rows use each reviewed package for its own icon, independent of access warnings', () => {
  const releases = { music: '0.17.0', tools: '0.14.2' };
  const { copy, rows } = pluginReview(releases);
  const artwork = row => row.querySelector('summary').querySelector('.plugin-identity-icon');
  assert.deepEqual(
    rows.map(row => artwork(row).dataset.report),
    ['music', 'tools']
  );
  assert.deepEqual(
    rows.map(row => row.open),
    [false, false]
  );
  assert.equal(text(copy, '.music-setup-compatible'), 'Requires Ori Agent 0.0.145 or later');
  const warned = pluginReview({ ...releases, trust: { Warnings: ['Review access'] } });
  assert.equal(warned.rows[1].open, true);
  assert.equal(artwork(warned.rows[1]).dataset.report, 'tools');
});

test('a tools-only retry still accounts for the enabled Music release', () => {
  const { copy, rows } = pluginReview({ music: '0.16.0', musicStep: 'none' });
  assert.equal(rows.length, 1);
  assert.match(text(copy, '.base-guide-plugin'), /0\.16\.0 · Already enabled/);
  assert.equal(text(copy, '.music-setup-compatible'), 'Requires Ori Agent 0.0.145 or later');
  const unknown = pluginReview({ music: '0.18.0', musicStep: 'none' });
  assert.equal(unknown.copy.querySelector('.music-setup-compatible'), null);
});

test('a partial or mismatched review never guesses an Ori version', () => {
  for (const input of [
    { tools: '0.14.2', change: { first_ori: undefined, purpose: undefined } },
    { trust: { Fingerprint: '' } },
    { trust: { Version: '0.14.0' } },
    { trust: { Name: 'other' } }
  ]) {
    const { copy, rows } = pluginReview(input);
    assert.equal(copy.querySelector('.music-setup-compatible'), null);
    assert.equal(rows[1].open, true);
    if (input.trust) {
      assert.equal(rows[1].querySelector('.plugin-identity-icon').dataset.report, 'fallback');
    }
  }
});

test('the compact review opens unexpected access, warnings and release notes before approval', () => {
  for (const trust of [
    { MCPCommands: ['run'] },
    { SymbolicScopes: ['files.read'] },
    { SurfaceCapabilities: ['new-capability'], Warnings: ['New capability'] },
    { Warnings: ['Review access'] }
  ]) {
    assert.equal(pluginReview({ trust }).rows[1].open, true);
  }
  assert.equal(pluginReview({ change: { purpose: undefined } }).rows[1].open, true);
  const { rows } = pluginReview({ change: { release_note: 'Check this release.' } });
  assert.equal(rows[1].open, true);
  assert.equal(text(rows[1], '.plugin-trust-warning'), 'Check this release.');
  for (const dashboard of [
    { reads: [{ id: 'future' }] },
    { screens: [{ id: 'future' }] },
    { hosts: [{}] },
    { keys: [{}] },
    { operations: ['write'] },
    { sendsReads: true }
  ]) {
    assert.equal(pluginReview({ dashboard }).rows[0].open, true);
  }
});

test('guided setup keeps the full comparison, opt-out and trust before one digest-bound approval', async () => {
  const doc = stubDocument();
  const calls = [];
  doc.defaultView = {
    PluginLifecycle: { renderTrustReport: () => doc.createElement('aside') },
    location: { assign() {} }
  };
  const fetchImpl = async (url, options) => {
    calls.push([url.split('/').pop(), JSON.parse(options.body)]);
    return {
      ok: true,
      json: async () => (url.endsWith('confirm') ? { route: '/workspaces/base' } : guidedPlan())
    };
  };
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl
  });
  const click = label => buttonOf(card, label).listeners.click();
  await flush();
  assert.equal(card.dataset.setupPhase, 'intro');
  assert.equal(text(card, 'li'), 'Track your projects');
  assert.ok(!buttonOf(card, 'Set up Base'));
  await click('Not now');
  assert.equal(calls.length, 1);
  await click('Review Base setup');
  await click('Review setup');
  assert.equal(card.dataset.setupPhase, 'team');
  assert.match(text(card, 'figcaption'), /Demo Manager.*REAPER Assistant/);
  assert.ok(!buttonOf(card, 'Set up Base'));
  const toggle = card.querySelector('.music-setup-mate__switch');
  toggle.checked = false;
  toggle.listeners.change();
  assert.doesNotMatch(text(card, 'figcaption'), /REAPER Assistant/);
  await click('Review plugins');
  assert.equal(card.dataset.setupPhase, 'review');
  assert.ok(card.querySelector('aside'));
  assert.equal(
    card.all().some(n => n.dataset?.step === 'assistant'),
    false
  );
  await click('Back');
  assert.equal(card.querySelector('.music-setup-mate__switch').checked, false);
  await click('Back');
  assert.equal(card.dataset.setupPhase, 'intro');
  assert.deepEqual(calls, [
    ['draw', {}],
    ['review', {}]
  ]);
  await click('Review setup');
  await click('Review plugins');
  const press = buttonOf(card, 'Set up Base').listeners.click;
  await Promise.all([press(), press()]);
  assert.deepEqual(calls.slice(2), [
    ['confirm', { plan_digest: 'a'.repeat(64), without_assistant: true }]
  ]);
});

test('guided setup refuses approval if a required trust report is missing', async () => {
  const doc = stubDocument();
  const payload = guidedPlan();
  payload.plan.plugin.step = 'install';
  const card = renderFolderAgentReport(folderAgentReportView(reported({ home_first: true })), doc, {
    fetchImpl: async () => ({ ok: true, json: async () => payload })
  });
  await flush();
  await buttonOf(card, 'Review setup').listeners.click();
  await buttonOf(card, 'Review plugins').listeners.click();
  assert.equal(card.dataset.baseSetup, 'stopped');
  assert.ok(!buttonOf(card, 'Set up Base'));
  assert.ok(buttonOf(card, 'Review again'));
});
