// Tests for meet-assistant-quest.js — Ori's deterministic Mission 01 walkthrough.
//   node --test internal/web/static/js/modules/meet-assistant-quest.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const questSrc = readFileSync(new URL('./meet-assistant-quest.js', import.meta.url), 'utf8');

function load({
  search = '',
  relationship = 'needs_hire',
  presetOpen = false,
  guideOpen = false,
  // Ori's blocking layer (ori-spotlight.js), and whether it finds and fits
  // what it is asked to show.
  layer = false,
  layerFits = true,
  // sessionStorage, for the flag the Home step leaves.
  session = {}
} = {}) {
  const calls = {
    fetches: [],
    presented: [],
    cleared: 0,
    opened: 0,
    replaced: [],
    layer: [],
    layerClosed: 0
  };
  const store = { ...session };
  const listeners = { window: {}, document: {} };

  const guide = {
    open: (trigger, options) => {
      calls.opened += 1;
      calls.openOptions = options;
    },
    isOpen: () => guideOpen,
    presentQuestStep: step => {
      calls.presented.push(step);
      return { rendered: true, coachmarkResolved: true };
    },
    clearQuestStep: () => {
      calls.cleared += 1;
    }
  };

  // Just enough of the preset for presetOpen() and the form's change events:
  // the Create Agent modal, in the roster's personal-assistant mode or not.
  const page = {
    hireMode: presetOpen,
    presetMounted: presetOpen
  };
  const more = { open: false };
  // The form's connection panel: shown only while no AI is connected.
  const connect = { hidden: true };
  const elements = {
    'cr-model-connect': () => connect,
    'cr-more': () => (page.presetMounted ? more : null),
    addAgentModal: () => ({ dataset: { agentCreateMode: page.hireMode ? 'assistant-hire' : '' } }),
    'cr-focus-group': () => (page.presetMounted ? {} : null)
  };

  const sandbox = {
    console: { warn() {}, error() {}, debug() {} },
    URL,
    URLSearchParams,
    Promise,
    Error,
    Object,
    String,
    Number,
    Array,
    JSON,
    CustomEvent: function CustomEvent(type, init) {
      this.type = type;
      this.detail = (init && init.detail) || {};
    },
    fetch: url => {
      calls.fetches.push(String(url));
      if (String(url) === '/api/personal-assistant') {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ personal_assistant: { state: relationship } })
        });
      }
      return Promise.resolve({ ok: false, status: 500 });
    }
  };
  sandbox.window = {
    location: { href: 'http://localhost/agents' + search, search, pathname: '/agents' },
    history: {
      state: { agent: null },
      replaceState: (stateObj, _title, url) => calls.replaced.push({ stateObj, url }),
      pushState: () => {
        throw new Error('the walkthrough must never add a history entry');
      }
    },
    OriGuide: guide,
    sessionStorage: {
      getItem: key => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null),
      removeItem: key => {
        delete store[key];
      }
    },
    addEventListener: (type, fn) => {
      listeners.window[type] = listeners.window[type] || [];
      listeners.window[type].push(fn);
    }
  };
  if (layer) {
    const show = kind => opts => {
      calls.layer.push({ kind, ...opts });
      return Promise.resolve(layerFits);
    };
    sandbox.window.OriSpotlight = {
      showSpotlight: show('spotlight'),
      showCallout: show('callout'),
      close: () => {
        calls.layerClosed += 1;
      }
    };
  }
  sandbox.document = {
    readyState: 'complete',
    getElementById: id => (elements[id] ? elements[id]() : null),
    addEventListener: (type, fn) => {
      listeners.document[type] = listeners.document[type] || [];
      listeners.document[type].push(fn);
    }
  };
  sandbox.globalThis = sandbox;
  sandbox.fetch = sandbox.fetch.bind(sandbox);
  vm.createContext(sandbox);
  vm.runInContext(questSrc, sandbox);

  const fire = (target, type, detail) =>
    (listeners[target][type] || []).forEach(fn => fn({ type, detail: detail || {} }));

  return {
    quest: sandbox.window.OriMeetAssistantQuest,
    calls,
    page,
    more,
    connect,
    modelSettled() {
      fire('document', 'ori:assistant-model-settled');
    },
    store,
    // The roster announces every opening of the Create Agent modal, and every
    // re-render of the preset in it.
    openCreate(mode = 'assistant') {
      page.hireMode = mode === 'assistant';
      page.presetMounted = mode === 'assistant';
      fire('window', 'ori:agent-create-opened', { mode });
    },
    // A change event from a control inside the modal's form.
    change(control, value = 'x') {
      const inFocus = control === 'focus';
      const inModel = control === 'model';
      const target = {
        id: inFocus || inModel ? '' : control,
        value,
        closest: selector => {
          if (selector === '#addAgentForm') return {};
          if (selector === '#cr-focus-group') return inFocus ? {} : null;
          if (selector === '#cr-model-group') return inModel ? {} : null;
          return null;
        }
      };
      (listeners.document.change || []).forEach(fn => fn({ type: 'change', target }));
    },
    choose(choice, quest = 'meet-assistant') {
      fire('document', 'ori-guide:quest-choice', { quest, choice });
    },
    closeGuide() {
      fire('document', 'ori-guide:dismiss');
    },
    openGuide() {
      fire('document', 'ori-guide:open');
    }
  };
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const steps = calls => calls.presented.map(step => step.index);

/* ---- activation ---------------------------------------------------------- */

test('the walkthrough starts on the Agents page while the assistant is unhired', async () => {
  for (const relationship of ['needs_hire', 'hiring']) {
    const { quest, calls } = load({ relationship });
    await settle();
    assert.equal(quest.isActive(), true, relationship);
    // Step 1 is on Home; this page starts at Step 2 of 7.
    assert.deepEqual(steps(calls), [2]);
    const first = calls.presented[0];
    assert.equal(first.quest, 'meet-assistant');
    assert.equal(first.total, 7);
    assert.equal(first.coachmark, 'new_agent');
    assert.match(first.answer, /^Press Hire\./);
    // skipGreeting: the guide's own greeting would land after and replace the step.
    assert.equal(calls.opened, 1);
    assert.equal(calls.openOptions.skipGreeting, true);
  }
});

test('a hired or repair-needed relationship has no walkthrough, even when asked for', async () => {
  for (const relationship of ['needs_hq', 'provisioning_hq', 'active', 'paused', 'repair_needed']) {
    const { quest, calls } = load({ search: '?quest=meet-assistant', relationship });
    await settle();
    assert.equal(quest.isActive(), false, relationship);
    assert.deepEqual(calls.presented, []);
    assert.equal(calls.opened, 0);
  }
});

test('the quest param is read at load and left for the roster to consume', async () => {
  // The roster opens the configuration from ?quest= on DOMContentLoaded; a
  // walkthrough that stripped it first would leave the user on a bare page.
  const { quest, calls } = load({ search: '?quest=meet-assistant&view=list' });
  assert.equal(quest.requestedAtLoad(), true);
  await settle();
  assert.deepEqual(calls.replaced, []);
});

test('the walkthrough never asks /api/ori-guide or any model', async () => {
  const loaded = load();
  await settle();
  loaded.openCreate();
  loaded.change('cr-name', 'Atlas');
  loaded.change('focus');
  loaded.change('cr-mandate', 'Keep it light.');
  assert.deepEqual(loaded.calls.fetches, ['/api/personal-assistant']);
});

test('a New Agent press that beat the start begins at the name step', async () => {
  const { calls } = load({ presetOpen: true });
  await settle();
  assert.deepEqual(steps(calls), [3]);
  // It is not a user action on the guide, so focus stays where the roster put it.
  assert.equal(calls.presented[0].focus, false);
});

/* ---- advancement --------------------------------------------------------- */

test('each form signal advances exactly one step, in order, to Hire', async () => {
  const loaded = load();
  await settle();
  loaded.openCreate();
  assert.deepEqual(steps(loaded.calls), [2, 3]);
  assert.equal(loaded.calls.presented.at(-1).coachmark, 'assistant_name');

  loaded.change('cr-name', 'Atlas');
  assert.deepEqual(steps(loaded.calls), [2, 3, 4]);
  assert.equal(loaded.calls.presented.at(-1).coachmark, 'assistant_face');

  loaded.change('focus');
  assert.deepEqual(steps(loaded.calls), [2, 3, 4, 5]);
  assert.equal(loaded.calls.presented.at(-1).coachmark, 'assistant_focus');

  loaded.change('cr-mandate', 'Keep it light.');
  assert.deepEqual(steps(loaded.calls), [2, 3, 4, 5, 6]);
  const model = loaded.calls.presented.at(-1);
  assert.equal(model.coachmark, 'assistant_model');
  assert.match(model.answer, /AI they think with/);

  // Choosing a model is the answer to the Model step.
  loaded.change('model');
  assert.deepEqual(steps(loaded.calls), [2, 3, 4, 5, 6, 7]);
  const hire = loaded.calls.presented.at(-1);
  assert.equal(hire.coachmark, 'assistant_hire');
  assert.match(hire.answer, /no workspace, no permissions, no accounts/);

  // Nothing moves past Hire.
  loaded.change('focus');
  loaded.change('model');
  assert.deepEqual(steps(loaded.calls), [2, 3, 4, 5, 6, 7]);
});

test('the Model step names the AI and offers Keep this model', async () => {
  const loaded = load();
  await settle();
  loaded.openCreate();
  loaded.change('cr-name', 'Atlas');
  loaded.change('focus');
  loaded.change('cr-mandate', 'Keep it light.');
  const model = loaded.calls.presented.at(-1);
  assert.equal(model.index, 6);
  assert.equal(model.total, 7);
  assert.equal(model.coachmark, 'assistant_model');
  assert.deepEqual([...model.choices.map(choice => choice.id)], ['keep-model']);
  assert.deepEqual([...model.choices.map(choice => choice.label)], ['Keep this model']);
});

test('a step the form advanced to never takes focus out of the form', async () => {
  const loaded = load();
  await settle();
  loaded.openCreate();
  loaded.change('cr-name', 'Atlas');
  loaded.change('focus');
  loaded.change('focus');
  // Steps 3, 4 and 5 came from the form: a Space meant for a checkbox must
  // never land on a focused Hire button.
  for (const step of loaded.calls.presented.slice(2)) {
    assert.equal(step.focus, false, `step ${step.index} moved focus`);
  }
});

test('the choices advance one step each and focus the control they name', async () => {
  const loaded = load();
  await settle();
  loaded.openCreate();
  // Spread: the step objects come from the vm realm, so their arrays are not
  // this realm's Array.
  assert.deepEqual(
    [...loaded.calls.presented.at(-1).choices.map(choice => choice.id)],
    ['keep-name']
  );
  loaded.choose('keep-name');
  loaded.choose('keep-face');
  loaded.choose('done-choosing');
  assert.deepEqual(steps(loaded.calls), [2, 3, 4, 5, 6]);
  assert.equal(loaded.calls.presented.at(-1).coachmark, 'assistant_model');
  loaded.choose('keep-model');
  assert.deepEqual(steps(loaded.calls), [2, 3, 4, 5, 6, 7]);
  assert.equal(loaded.calls.presented.at(-1).focus, true, 'Keep this model hands focus to Hire');
  assert.equal(loaded.calls.presented.at(-1).choices.length, 0);
});

test('a stale signal never moves the walkthrough backwards or sideways', async () => {
  const loaded = load();
  await settle();
  loaded.openCreate();
  loaded.change('focus');
  loaded.change('focus');
  loaded.change('focus');
  assert.equal(loaded.quest._state.step, 6);

  const before = loaded.calls.presented.length;
  loaded.change('cr-name', 'Renamed');
  loaded.choose('keep-name');
  loaded.choose('keep-face');
  loaded.choose('done-choosing');
  loaded.choose('keep-name', 'build-hq');
  assert.equal(loaded.calls.presented.length, before);
  assert.equal(loaded.quest._state.step, 6);
});

test('an empty name or mandate is not progress', async () => {
  const loaded = load();
  await settle();
  loaded.openCreate();
  loaded.change('cr-name', '   ');
  loaded.change('cr-mandate', '  ');
  assert.equal(loaded.quest._state.step, 3);
});

test('a re-render re-anchors the current step instead of restarting it', async () => {
  const loaded = load();
  await settle();
  loaded.openCreate();
  loaded.change('cr-name', 'Atlas');
  loaded.openCreate();
  assert.deepEqual(steps(loaded.calls), [2, 3, 4, 4]);
  assert.equal(loaded.calls.presented.at(-1).focus, false);
});

/* ---- detours and pauses -------------------------------------------------- */

test('choosing the ordinary form stops pointing without skipping, and coming back resumes', async () => {
  const loaded = load();
  await settle();
  loaded.openCreate();
  loaded.change('cr-name', 'Atlas');

  loaded.openCreate('standard');
  assert.equal(loaded.calls.cleared, 1, 'the mark stays on a form that is gone');
  assert.equal(loaded.quest.isActive(), true, 'the mission was abandoned');
  // The ordinary form has a name field too; editing it is not Mission 01 progress.
  loaded.change('cr-name', 'Scout');
  loaded.change('focus');
  assert.equal(loaded.quest._state.step, 4);

  const before = loaded.calls.presented.length;
  loaded.openCreate('assistant');
  assert.equal(loaded.calls.presented.length, before + 1);
  assert.equal(loaded.calls.presented.at(-1).index, 4);
});

test('with Ori’s panel closed the form alone still advances, and reopening resumes there', async () => {
  const loaded = load();
  await settle();
  loaded.openCreate();
  loaded.closeGuide();

  const before = loaded.calls.presented.length;
  loaded.change('cr-name', 'Atlas');
  loaded.change('focus');
  assert.equal(loaded.calls.presented.length, before, 'a closed panel was presented to');
  assert.equal(loaded.quest._state.step, 5);

  loaded.openGuide();
  assert.equal(loaded.calls.presented.at(-1).index, 5);
  assert.equal(loaded.calls.presented.at(-1).focus, false);
});

test('stop ends the presentation and reports nothing to the server', async () => {
  const loaded = load();
  await settle();
  loaded.quest.stop();
  assert.equal(loaded.quest.isActive(), false);
  assert.equal(loaded.calls.cleared, 1);
  assert.deepEqual(loaded.calls.fetches, ['/api/personal-assistant']);
});

test('the walkthrough is inert when the guide is not on the page', async () => {
  const loaded = load();
  loaded.quest.stop();
  await settle();
  const bare = load();
  bare.calls.presented.length = 0;
  // A page without the guide: nothing may throw.
  assert.doesNotThrow(() => bare.openCreate());
});

/* ---- Ori's layer, for a user who arrived through the mission --------------- */

const GUIDED = { 'ori:meet-assistant-guided': '1' };
const layerSteps = calls => calls.layer.map(entry => `${entry.kind}:${entry.index}`);

// The mission's own link now opens the configuration directly (agents-roster.js),
// so the walkthrough stands down rather than drawing callouts over that form.
test('the direct mission arrival presents nothing over the opened configuration', async () => {
  const loaded = load({ layer: true, search: '?quest=meet-assistant' });
  await settle();
  assert.equal(loaded.quest.isActive(), false);
  assert.deepEqual(loaded.calls.layer, []);
  assert.deepEqual(loaded.calls.presented, []);
  assert.equal(loaded.calls.opened, 0, 'Ori’s panel was opened');
  loaded.openCreate();
  assert.deepEqual(loaded.calls.layer, [], 'a callout competed with the configuration');
});

test('a legacy guided arrival still lights New Agent, with Ori’s panel left closed', async () => {
  for (const arrival of [{ session: GUIDED }]) {
    const loaded = load({ layer: true, ...arrival });
    await settle();
    assert.deepEqual(layerSteps(loaded.calls), ['spotlight:2']);
    const lit = loaded.calls.layer[0];
    assert.equal(lit.coachmark, 'new_agent');
    assert.equal(lit.total, 7);
    assert.equal(lit.title, 'Press Hire');
    assert.equal(lit.body, 'Your assistant starts as an agent like any other.');
    assert.equal(lit.note, 'Nothing is created until you press Hire and their name in the form.');
    assert.equal(loaded.calls.opened, 0, 'Ori’s panel was opened');
    assert.deepEqual(loaded.calls.presented, []);
  }
});

// The face stands at the top of the form; only the focus areas are folded.
test('the face step leaves the fold closed, and the focus step opens it', async () => {
  const loaded = load({ layer: true });
  await settle();
  loaded.openCreate();
  loaded.change('cr-name', 'Atlas');
  assert.equal(layerSteps(loaded.calls).at(-1), 'callout:4');
  assert.equal(loaded.more.open, false);
  assert.match(loaded.calls.layer.at(-1).body, /Change character under the name/);
  loaded.choose('keep-face');
  assert.equal(layerSteps(loaded.calls).at(-1), 'callout:5');
  assert.equal(loaded.more.open, true);
  assert.match(loaded.calls.layer.at(-1).body, /under Focus and this week/);
});

test('the Home step’s flag is for one arrival only', async () => {
  const loaded = load({ layer: true, session: GUIDED });
  await settle();
  assert.equal(loaded.store['ori:meet-assistant-guided'], undefined);
});

test('a plain visit to the Agents page starts in Ori’s panel', async () => {
  const loaded = load({ layer: true });
  await settle();
  assert.deepEqual(loaded.calls.layer, []);
  assert.equal(loaded.calls.opened, 1);
  assert.deepEqual(steps(loaded.calls), [2]);
});

// Ori's panel sits under every modal's backdrop, so once the preset is up the
// callout carries the walkthrough, however the user arrived.
test('on a plain visit too, the modal’s steps are Ori’s callout beside the dialog', async () => {
  const loaded = load({ layer: true });
  await settle();
  loaded.openCreate();
  assert.deepEqual(layerSteps(loaded.calls), ['callout:3']);
  assert.equal(loaded.calls.layer[0].anchor, '#addAgentModal .modal-dialog');
  loaded.change('cr-name', 'Atlas');
  assert.deepEqual(layerSteps(loaded.calls), ['callout:3', 'callout:4']);
  assert.deepEqual(steps(loaded.calls), [2], 'a step went to the panel under the modal');
});

test('a New Agent press that beat the start begins beside the dialog', async () => {
  const loaded = load({ layer: true, presetOpen: true });
  await settle();
  assert.deepEqual(layerSteps(loaded.calls), ['callout:3']);
  assert.equal(loaded.calls.layer[0].focus, false);
  assert.equal(loaded.calls.opened, 0, 'Ori’s panel was opened under the modal');
});

test('the form’s steps are Ori’s callout beside the dialog, never the panel', async () => {
  const loaded = load({ layer: true, session: GUIDED });
  await settle();
  loaded.openCreate();
  // New Agent's dimmed page goes first: left up, it would lie over the modal.
  assert.equal(loaded.calls.layerClosed, 1);
  let step = loaded.calls.layer.at(-1);
  assert.equal(step.kind, 'callout');
  assert.equal(step.index, 3);
  assert.equal(step.anchor, '#addAgentModal .modal-dialog');
  assert.equal(step.title, 'Give them a name');
  // Spread: the arrays come from the vm's realm.
  assert.deepEqual([...step.choices.map(choice => choice.id)], ['keep-name']);

  // A choice made in the callout moves on, and focuses the control it names.
  step.onChoice('keep-name');
  step = loaded.calls.layer.at(-1);
  assert.equal(step.index, 4);
  assert.equal(step.title, 'Pick a face');
  assert.equal(step.focus, true);

  // The form's own signal moves on too, without taking focus out of the form.
  loaded.change('focus');
  step = loaded.calls.layer.at(-1);
  assert.equal(step.index, 5);
  assert.equal(step.focus, false);
  loaded.choose('done-choosing');
  step = loaded.calls.layer.at(-1);
  assert.equal(step.index, 6);
  assert.equal(step.coachmark, 'assistant_model');
  assert.equal(step.title, 'Pick the AI they think with');
  assert.equal(
    step.body,
    'A recommended model is already selected. Change it if you prefer another.'
  );
  assert.deepEqual([...step.choices.map(choice => choice.label)], ['Keep this model']);

  loaded.choose('keep-model');
  step = loaded.calls.layer.at(-1);
  assert.equal(step.index, 7);
  assert.equal(step.title, 'Hire them');
  assert.equal(step.choices.length, 0);

  assert.deepEqual(layerSteps(loaded.calls), [
    'spotlight:2',
    'callout:3',
    'callout:4',
    'callout:5',
    'callout:6',
    'callout:7'
  ]);
  assert.equal(loaded.calls.opened, 0);
  assert.deepEqual(loaded.calls.presented, []);
});

test('the Model step follows an AI being connected in the form, and leaves the focus there', async () => {
  const loaded = load({ layer: true, session: GUIDED });
  await settle();
  loaded.connect.hidden = false;
  loaded.openCreate();
  loaded.choose('keep-name');
  loaded.choose('keep-face');
  loaded.modelSettled();
  assert.equal(loaded.calls.layer.at(-1).index, 5, 'another step is left alone');
  loaded.choose('done-choosing');
  let step = loaded.calls.layer.at(-1);
  assert.equal(step.title, 'An AI to think with');
  assert.deepEqual([...step.choices.map(choice => choice.label)], ['Connect later']);
  const shown = loaded.calls.layer.length;
  loaded.modelSettled();
  assert.equal(loaded.calls.layer.length, shown, 'nothing changed, nothing shown again');

  loaded.connect.hidden = true;
  loaded.modelSettled();
  step = loaded.calls.layer.at(-1);
  assert.equal(step.index, 6);
  assert.equal(step.title, 'Pick the AI they think with');
  assert.equal(step.focus, false);
  assert.deepEqual([...step.choices.map(choice => choice.label)], ['Keep this model']);

  // The same panel, opened beside an AI that is set up, is not "no AI".
  const settled = loaded.calls.layer.length;
  loaded.connect.dataset = { beside: 'true' };
  loaded.connect.hidden = false;
  loaded.modelSettled();
  assert.equal(loaded.calls.layer.length, settled, 'the step has nothing new to say');
});

test('a re-render of the form does not show the same callout again', async () => {
  const loaded = load({ layer: true, session: GUIDED });
  await settle();
  loaded.openCreate();
  loaded.openCreate();
  assert.deepEqual(layerSteps(loaded.calls), ['spotlight:2', 'callout:3']);
});

test('Not now pauses Ori; the form keeps count, and opening Ori resumes in the panel', async () => {
  const loaded = load({ layer: true, session: GUIDED });
  await settle();
  loaded.openCreate();
  loaded.calls.layer.at(-1).onLater();
  loaded.change('cr-name', 'Atlas');
  assert.deepEqual(layerSteps(loaded.calls), ['spotlight:2', 'callout:3']);
  assert.equal(loaded.quest._state.step, 4);

  loaded.openGuide();
  assert.equal(loaded.calls.presented.at(-1).index, 4);
  assert.equal(loaded.calls.layer.length, 2, 'the layer came back after Not now');
});

test('no room beside the dialog: the steps move to Ori’s panel for the rest of the mission', async () => {
  const loaded = load({ layer: true, layerFits: false, session: GUIDED });
  await settle();
  await settle();
  // Nothing to light either: New Agent went to the panel.
  assert.deepEqual(steps(loaded.calls), [2]);
  assert.equal(loaded.calls.opened, 1);
  // The modal asks the layer once more, and there is no room beside it.
  loaded.openCreate();
  await settle();
  assert.deepEqual(steps(loaded.calls), [2, 3]);
  loaded.change('cr-name', 'Atlas');
  loaded.openCreate();
  assert.deepEqual(steps(loaded.calls), [2, 3, 4, 4]);
  assert.deepEqual(
    layerSteps(loaded.calls),
    ['spotlight:2', 'callout:3'],
    'the layer was asked again'
  );
});

test('the ordinary form closes Ori’s layer, and coming back brings the callout back', async () => {
  const loaded = load({ layer: true, session: GUIDED });
  await settle();
  loaded.openCreate();
  const before = loaded.calls.layerClosed;
  loaded.openCreate('standard');
  assert.equal(loaded.calls.layerClosed, before + 1);
  loaded.openCreate();
  assert.deepEqual(layerSteps(loaded.calls), ['spotlight:2', 'callout:3', 'callout:3']);
});

test('stop closes Ori’s layer', async () => {
  const loaded = load({ layer: true, session: GUIDED });
  await settle();
  loaded.quest.stop();
  assert.equal(loaded.calls.layerClosed, 1);
});
