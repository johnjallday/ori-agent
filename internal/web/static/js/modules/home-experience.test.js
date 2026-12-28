import test from 'node:test';
import assert from 'node:assert/strict';
import { deferPlugin, musicPlugin, showPlugin } from './music-plugin-setup.js';
import {
  bindExperience,
  detailsLine,
  experienceHTML,
  heroLines,
  refreshExperience,
  setupIntroElement,
  studioVacancy
} from './home-experience.js';

import { folderLines } from './music-base-overview.js';

const artwork = 'iVBORw0KGgoAAAAB';
test('only a writable Music Base offers folder links and only a fresh tools offer invites a review', () => {
  const c = view();
  const model = c.homeExperience;
  const draw = () => experienceHTML(c, () => '');
  assert.doesNotMatch(draw(), /music-folders/);
  c.groupTemplateStatus.provider = { plugin_id: 'music-project-management' };
  c.groupTemplateStatus.program_id = 'music-producer-assistant';
  model.library.total = 0;
  delete model.details;
  assert.match(draw(), /data-home-press="music-folders">Link folders</);
  assert.match(draw(), /No folders linked yet/);
  model.library.linked_folders = 1;
  assert.match(draw(), /1 folder linked[\s\S]*data-home-press="music-folders">Manage folders</);
  model.library.total = 1;
  c.musicOffer = 'base';
  assert.doesNotMatch(draw(), /Review REAPER plugin/);
  model.music_tools = {
    key: 'ori_reaper',
    quest_id: 'install_ori_reaper',
    format: 'reaper',
    display_name: 'REAPER',
    plugin_name: 'Ori REAPER Plugin'
  };
  assert.match(draw(), /Review REAPER plugin/);
  assert.match(draw(), /optional Ori REAPER Plugin/);
  model.music_tools.display_name = 'Studio <Pro>';
  assert.match(draw(), /Review Studio &lt;Pro&gt; plugin/);
  model.music_tools.display_name = 'REAPER';
  model.setup = 'listing';
  assert.doesNotMatch(draw(), /music-folders|music-add|Review REAPER plugin/);
  model.setup = 'result';
  model.read_only = true;
  assert.doesNotMatch(draw(), /music-folders|music-add|Review REAPER plugin/);
  assert.match(draw(), /Song library/, 'a read-only Base still shows what it holds');
});
test('only completed studios with a current compatible offer see a separate, dismissible plugin introduction', () => {
  const c = view();
  c.groupTemplateStatus.provider = { plugin_id: 'music-project-management' };
  c.groupTemplateStatus.program_id = 'music-producer-assistant';
  const model = c.homeExperience;
  model.library.total = 2;
  delete model.details;
  model.studio_setup = 'start';
  const offer = {
    key: 'ori_reaper',
    quest_id: 'install_ori_reaper',
    format: 'reaper',
    display_name: 'REAPER',
    plugin_name: 'Ori REAPER Plugin'
  };
  model.music_tools = offer;
  c.musicOffer = model.workspace_id;
  const draw = () => experienceHTML(c, () => '');
  for (const state of ['start', 'resume']) {
    model.studio_setup = state;
    assert.doesNotMatch(draw(), /Explore REAPER|Review REAPER/);
  }
  model.studio_setup = 'edit';
  assert.match(draw(), /<\/section>\s*<section class="music-tools music-plugin-card"/);
  assert.match(draw(), /Explore REAPER plugin/);
  for (const patch of [
    { read_only: true },
    { setup: 'listing' },
    { details: { state: 'on' } },
    { library: { total: 0 } },
    { music_tools: { ...offer, format: '' } },
    { music_tools: { ...offer, quest_id: 'install_different' } },
    { music_tools: null }
  ])
    assert.equal(musicPlugin({ ...model, ...patch }), null);
  model.music_tools = {
    ...offer,
    key: 'test_plugin',
    quest_id: 'install_test_plugin',
    display_name: 'Example <Studio>'
  };
  assert.match(draw(), /Explore your Example &lt;Studio&gt; projects/);
  assert.match(draw(), /Explore Example &lt;Studio&gt; plugin/);
  model.music_tools = offer;
  deferPlugin(model);
  assert.equal(showPlugin(model), false);
  assert.equal(musicPlugin(model), offer);
  assert.equal(showPlugin({ ...model, workspace_id: 'other' }), true);
  assert.doesNotMatch(draw(), /Explore REAPER/);
  assert.match(draw(), /music-folders/);
});

test('only a verified vacancy follows the self-guided welcome and keeps its management action', () => {
  const c = view();
  Object.assign(c.groupTemplateStatus, {
    provider: { plugin_id: 'music-project-management' },
    program_id: 'music-producer-assistant',
    team: { state: 'incomplete', required_home_roles: { verification: 'verified' } },
    integration: { state: 'available' }
  });
  c.homeExperience.studio_setup = 'start';
  delete c.homeExperience.lead;
  c.groupTemplateStatusHTML = () => '<button>Hire a manager</button>';
  assert.equal(studioVacancy(c), true);
  assert.match(
    experienceHTML(c, () => ''),
    /Set up my studio[\s\S]+Hire a manager/
  );
  c.groupTemplateStatus.integration.state = 'unavailable';
  assert.equal(studioVacancy(c), false);
  c.groupTemplateStatus.integration.state = 'available';
  c.viewMode = 'map';
  assert.equal(studioVacancy(c), false);
});

test('one Music invitation supports self-guided setup and resumes without displacing recovery or songs', () => {
  const c = view();
  c.groupTemplateStatus.provider = { plugin_id: 'music-project-management' };
  c.groupTemplateStatus.program_id = 'music-producer-assistant';
  const v = c.homeExperience;
  v.studio_setup = 'start';
  v.library = { total: 0 };
  delete v.details;
  const draw = () => experienceHTML(c, () => 'Team');
  assert.match(
    draw(),
    /data-music-overview[\s\S]*No manager required[\s\S]*Set up my studio[\s\S]*Add to Base[\s\S]*Song idea[\s\S]*No folders linked yet/
  );
  assert.doesNotMatch(draw(), /Recently saved|Active drafts|Hire a manager below/);
  v.studio_setup = 'resume';
  assert.match(draw(), /Continue setup/);
  v.library.total = 2;
  v.manual = { choose_active: 'Choose active songs' };
  assert.match(draw(), /Continue setup[\s\S]*home-experience-panel[\s\S]*Choose active songs/);
  v.setup = 'listing';
  assert.doesNotMatch(draw(), /music-setup|music-folders/);
  v.setup = 'result';
  v.studio_setup = 'edit';
  assert.doesNotMatch(draw(), /music-setup/);
  v.read_only = true;
  assert.doesNotMatch(draw(), /music-setup|music-idea/);
});

test('the Music Base keeps songs, folders and workspaces as separate facts', () => {
  const c = view();
  const v = c.homeExperience;
  c.groupTemplateStatus.provider = { plugin_id: 'music-project-management' };
  c.groupTemplateStatus.program_id = 'music-producer-assistant';
  v.words = { noun: 'Song', noun_plural: 'Songs', roster_title: 'Songs' };
  v.library = { total: 48, listed: 36, linked_folders: 4, folders: { unlisted: 1 } };
  const draw = () =>
    experienceHTML(c, () => '', '', '<section>Workspaces<b>&nbsp;</b></section>').replace(
      /\s+/g,
      ' '
    );
  const html = draw();
  assert.match(html, /4 folders linked<\/strong> · 36 songs listed/);
  assert.match(html, /1 folder is not listed yet/);
  assert.match(html, /12 songs in the full list are not in a linked folder/);
  assert.equal(html.match(/All 48 songs/g).length, 1, 'one way to the full list');
  assert.match(html, /Song library[\s\S]*<section>Workspaces/);
  assert.doesNotMatch(html, /Song details are on/);
  v.details_on = true;
  assert.match(draw(), /Song details are on, so listing also reads them/);
  assert.deepEqual(folderLines({ listing: 1, partial: 2, failed: 1, needs_review: 3 }), [
    '1 folder is being listed now',
    '2 folders were only partly listed',
    '1 folder did not finish listing',
    '3 folders need a review'
  ]);
  assert.deepEqual(folderLines(undefined), []);
  // Any other Base keeps its own layout.
  c.groupTemplateStatus.program_id = 'writing';
  assert.doesNotMatch(draw(), /Song library|music-base/);
});

test('New workspace opens the same creator, and only for a current writable Base', async t => {
  for (const readOnly of [false, true]) {
    const c = view();
    const v = c.homeExperience;
    c.groupTemplateStatus.provider = { plugin_id: 'music-project-management' };
    c.groupTemplateStatus.program_id = 'music-producer-assistant';
    c.container = { querySelector: () => null };
    c.render = () => {};
    let opened = null;
    c.openGroupCreator = options => (opened = options);
    const prior = globalThis.fetch;
    t.after(() => (globalThis.fetch = prior));
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ experience: { ...v, read_only: readOnly } })
    });
    let click;
    const summary = {};
    const menu = { open: true, querySelector: () => summary };
    const root = {
      isConnected: true,
      matches: () => true,
      addEventListener: (type, fn) => type === 'click' && (click = fn),
      querySelector: () => null
    };
    bindExperience(c, root);
    const button = {
      dataset: { homePress: 'music-workspace' },
      setAttribute() {},
      removeAttribute() {},
      closest: () => menu
    };
    await click({ target: { closest: () => button } });
    assert.equal(opened?.invoker, readOnly ? undefined : summary);
  }
});

function view() {
  const project = { id: 'chapter-1', name: '<draft>', stage: 'writing' };
  return {
    workspaceId: () => 'base',
    viewMode: 'details',
    groupTemplateStatus: { workspace_id: 'base', kind: 'managed_home', home_experience: true },
    homeExperience: {
      workspace_id: 'base',
      artwork,
      alt: 'Pen & paper',
      overview: {
        panels: ['team', 'projects'],
        team: 'Editors',
        welcome: 'Welcome',
        intro: 'Choose a draft.',
        active: 'Active drafts',
        other: 'Other ideas',
        stages: [{ id: 'writing', label: 'Drafting' }]
      },
      library: {
        active: 1,
        total: 1,
        projects: [project],
        offers: [
          {
            action: 'plan_session',
            evidence: 'recap',
            title: 'Resume?',
            label: 'Plan',
            project,
            session: { recap: 'My <private> note', next_action: 'Revise' }
          },
          {
            action: 'recap',
            evidence: 'open_goal',
            title: 'Where?',
            label: 'Write recap',
            project
          },
          { action: 'review_details', evidence: 'details_available', label: 'Review' }
        ]
      },
      details: { state: 'offer', rows: 1 }
    }
  };
}

test('setup uses literal text and a bounded PNG, never a package URL or markup', () => {
  const doc = {
    createElement: tag => ({
      tag,
      children: [],
      append(...nodes) {
        this.children.push(...nodes);
      }
    })
  };
  const intro = { artwork, alt: 'Paper', title: '<button>Start', benefits: ['A & B'] };
  const [img, body] = setupIntroElement(doc, intro).children;
  assert.equal(img.src, 'data:image/png;base64,' + artwork);
  assert.equal(img.alt, 'Paper');
  assert.equal(body.children[0].textContent, intro.title);
  assert.equal(body.children[2].children[0].textContent, 'A & B');
  for (const src of [
    'https://example.org/',
    'data:image/svg+xml,',
    artwork + '"',
    artwork.repeat(100000)
  ]) {
    assert.equal(setupIntroElement(doc, { ...intro, artwork: src }), null);
  }
  assert.equal(setupIntroElement(doc), null);
});

test('owner view escapes records and follows panel order while keeping workspace controls', () => {
  const c = view();
  const render = () =>
    experienceHTML(c, title => '<h3>' + title + '</h3>', '<aside>Conversations</aside>');
  assert.match(render(), /Editors[\s\S]*Active drafts[\s\S]*Drafting[\s\S]*Conversations/);
  assert.match(render(), /My &lt;private&gt; note/);
  assert.match(render(), /&lt;draft&gt;/);
  assert.match(render(), /Other ideas[\s\S]*Write recap/);
  // Reading details is its own line under the active songs, never a button
  // among the suggestions.
  assert.doesNotMatch(render(), />Review</);
  assert.match(render(), /Active drafts[\s\S]*data-home-press="details">Read project details/);
  assert.doesNotMatch(render(), /<draft>|<private>|<iframe|<script/);
  c.homeExperience.setup = 'listing';
  assert.match(render(), /Continue setup/);
  assert.doesNotMatch(render(), /offer-0|private/);
  c.homeExperience.read_only = true;
  assert.match(render(), /read-only/);
  assert.doesNotMatch(render(), /offer-0|Continue setup/);
  c.groupTemplateStatus.workspace_id = 'different';
  assert.equal(render(), '');
  c.groupTemplateStatus = null;
  assert.equal(render(), '');
});

test('manual choices reuse approved labels, without duplicating the lead', () => {
  const c = view();
  c.homeExperience.manual = { plan_session: 'Plan', choose_active: 'Choose drafts' };
  const panel = experienceHTML(c, () => '');
  assert.equal(panel.match(/>Plan/g).length, 1);
  // With drafts active, choosing them again is "Change", beside the lead and
  // in the package's own label for them.
  assert.match(
    panel,
    /offer-0">Plan[^]*?<\/button><button type="button" data-home-press="offer-\d">Change active drafts/
  );
  assert.doesNotMatch(panel, /Choose drafts/);
  c.homeExperience.read_only = true;
  assert.doesNotMatch(
    experienceHTML(c, () => ''),
    /Change active drafts|Choose drafts/
  );
});

test('before any song is active the hero asks once, with one count and one reading line', () => {
  const c = view();
  const songs = { noun: 'Song', noun_plural: 'Songs', roster_title: 'Songs' };
  Object.assign(c.homeExperience, {
    setup: 'result',
    listed: 8,
    words: songs,
    manual: { choose_active: 'Choose active songs', plan_session: 'Plan' },
    details: { state: 'offer', rows: 7 }
  });
  c.homeExperience.overview.intro = 'Choose which songs to focus on.';
  c.homeExperience.library = {
    active: 0,
    held: 0,
    total: 8,
    projects: [],
    offers: [
      {
        action: 'choose_active',
        evidence: 'no_active',
        title: 'Which songs?',
        label: 'Choose active songs'
      },
      { action: 'review_details', evidence: 'details_available', label: 'Review song details' }
    ]
  };
  const html = experienceHTML(c, () => '');
  assert.match(
    html,
    /<h2>Which songs\?<\/h2><p>I found 8 songs\. Choose which songs to focus on\.<\/p>/
  );
  assert.equal(html.match(/8 songs/g).length, 2, 'the count, and the list link');
  assert.match(
    html,
    /data-home-press="details">Read song details<\/button><span aria-hidden="true">·<\/span><span>Optional tempo and track info/
  );
  assert.match(html, /offer-0">Choose active songs[^]*?data-home-press="list">View all songs/);
  assert.doesNotMatch(html, /listed|Review song details|Change active/);
  c.homeExperience.partial = true;
  assert.match(
    experienceHTML(c, () => ''),
    /I found 8 songs, though some folders weren’t checked\./
  );
  // A paused Base is not a new one.
  c.homeExperience.library.held = 2;
  assert.match(
    experienceHTML(c, () => ''),
    /2 songs are on hold\. Nothing about them was removed\./
  );
  c.homeExperience.library.held = 8;
  assert.match(
    experienceHTML(c, () => ''),
    /Your songs are on hold/
  );
});

test('the reading line follows the reading, in the host’s words', () => {
  const words = { noun: 'Song', noun_plural: 'Songs', roster_title: 'Songs' };
  assert.equal(detailsLine(null, words), null);
  assert.equal(detailsLine({ state: 'offer', rows: 0 }, words), null);
  assert.equal(detailsLine({ state: 'offer', rows: 7 }, words).label, 'Read song details');
  assert.equal(
    detailsLine({ state: 'reading', rows: 7, filler: 'REAPER Assistant' }, words).text,
    'REAPER Assistant is reading details for 7 songs…'
  );
  assert.equal(
    detailsLine({ state: 'reading', rows: 1 }, words).text,
    'Your assistant is reading details for 1 song…'
  );
  const read = detailsLine({ state: 'read', rows: 8, read: 7 }, words);
  assert.deepEqual([read.text, read.press], ['Details read for 7 songs', 'details-status']);
  assert.equal(detailsLine({ state: 'stopped', rows: 7 }, words).press, 'details-status');
  assert.equal(detailsLine({ state: 'unknown' }, words), null);
});

test('hero lines keep a plan’s evidence and say nothing invented for an empty Base', () => {
  const base = { overview: { intro: 'Intro', empty: 'No songs yet.' }, words: null };
  assert.deepEqual(heroLines({ ...base, library: { total: 0 } }, null), ['No songs yet.']);
  const offer = { evidence: 'next_action', project: { name: 'A', next_action: 'Mix' } };
  assert.deepEqual(heroLines({ ...base, library: { total: 3, active: 1 } }, offer), ['A', 'Mix']);
  assert.deepEqual(heroLines({ ...base, setup: 'listing', library: {} }, null), [
    'Continue from the last completed step.'
  ]);
});

test('leaving Overview discards notes and ignores a late response', async t => {
  const c = view();
  const previous = c.homeExperience;
  const request = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ experience: previous })
  }));
  const pending = refreshExperience(c);
  c.viewMode = 'map';
  await refreshExperience(c);
  await pending;
  assert.equal(c.homeExperience, null);
  assert.equal(request.mock.callCount(), 1);
  c.viewMode = 'details';
  c.workspaceId = () => 'different';
  c.groupTemplateStatus.workspace_id = 'different';
  await refreshExperience(c);
  assert.equal(c.homeExperience, null);
});

test('repeated presses open one review, and changed evidence or a disabled provider opens none', async t => {
  const c = view();
  let fresh = structuredClone(c.homeExperience);
  const request = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ experience: fresh })
  }));
  let click;
  const events = [];
  const status = {};
  c.container = { querySelector: () => status };
  c.render = () => {};
  bindExperience(c, {
    matches: () => true,
    isConnected: true,
    ownerDocument: { dispatchEvent: e => events.push(e.detail) },
    addEventListener: (_, fn) => {
      click = fn;
    }
  });
  const button = { dataset: { homePress: 'details' }, setAttribute() {}, removeAttribute() {} };
  const press = () => click({ target: { closest: () => button } });
  await Promise.all([press(), press()]);
  assert.equal(request.mock.callCount(), 1);
  assert.deepEqual(events, [{ workspaceId: 'base', overview: true }]);
  // Answered elsewhere meanwhile: the question is gone, so nothing opens.
  fresh.details = { state: 'reading', rows: 1 };
  await press();
  assert.match(status.textContent, /changed/);
  fresh = null;
  await press();
  assert.equal(c.homeExperience, null);
  assert.equal(events.length, 1);
});

test('partial and disconnected results show only saved facts and no invented manager', () => {
  const c = view();
  Object.assign(c.homeExperience, {
    setup: 'result',
    partial: true,
    listed: 3,
    words: { noun: 'Draft', noun_plural: 'Drafts', roster_title: 'Drafts' }
  });
  c.homeExperience.library.projects[0].availability = 'revoked_source';
  const html = experienceHTML(c, () => '<aside></aside>');
  // The one count belongs to the question before anything is active; with a
  // draft active the hero is the plan's evidence alone.
  assert.doesNotMatch(html, /Partial list|listed/);
  assert.match(html, /Folder unavailable/);
  assert.match(html, /Revise/);
  assert.match(html, /Not on the Map/);
  assert.doesNotMatch(html, /Lead manager|undefined|priority|>0 BPM|View on Map/);
  c.homeExperience.library.projects[0].on_map = true;
  assert.match(
    experienceHTML(c, () => ''),
    /On the Map[\s\S]*data-home-press="map">View on Map/
  );
});

test('recovery uses the native mode switch only while setup is still pending', async t => {
  const c = view();
  c.homeExperience.setup = 'interrupted';
  const moves = [];
  c.setCommandViewMode = mode => moves.push(mode);
  c.render = () => {};
  c.container = { querySelector: () => null };
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ experience: c.homeExperience })
  }));
  let press;
  bindExperience(c, {
    matches: () => true,
    isConnected: true,
    addEventListener: (_, fn) => {
      press = () =>
        fn({
          target: {
            closest: () => ({
              dataset: { homePress: 'continue' },
              setAttribute() {},
              removeAttribute() {}
            })
          }
        });
    }
  });
  await press();
  c.homeExperience.setup = 'result';
  await press();
  assert.deepEqual(moves, ['map']);
});

test('one browser leads the whole listed library until an active song or an open session takes priority', () => {
  const c = view();
  const v = c.homeExperience;
  Object.assign(c.groupTemplateStatus, {
    provider: { plugin_id: 'music-project-management' },
    program_id: 'music-producer-assistant'
  });
  v.words = { noun: 'Song', noun_plural: 'Songs', roster_title: 'Songs' };
  v.manual = { choose_active: 'Choose active songs', plan_session: 'Plan a session' };
  const song = { id: 'a', name: '<song>', folder: 'A & B' };
  const hints = {
    untagged: 7,
    suggested: 2,
    similar: 1,
    pairs: [[song, { id: 'b', name: 'song v2' }]],
    stages: [{ ...song, stage: 'Mixing' }]
  };
  v.library = {
    total: 8,
    listed: 7,
    linked_folders: 2,
    active: 0,
    projects: [],
    highlights: hints
  };
  const html = () => experienceHTML(c, () => '');
  assert.match(
    html(),
    /Your music at a glance[\s\S]*7 songs listed · 2 folders linked[\s\S]*2 songs with suggested tags[\s\S]*Browse songs[\s\S]*Choose active songs/
  );
  assert.match(
    html(),
    /Possible versions \(1 group\)[\s\S]*&lt;song&gt; · A &amp; B[\s\S]*Mixing\?/
  );
  assert.doesNotMatch(html(), /<song>/);
  assert.equal(html().match(/data-home-press="review-tags"/g).length, 1);
  assert.match(html(), /Check for changes/);
  c.musicWatch = { id: 'base' };
  assert.match(html(), /Stop automatic checks/);
  v.library.active = 1;
  assert.doesNotMatch(html(), /Your music at a glance/);
  assert.match(html(), /2 songs with suggested tags/);
  v.library.active = 0;
  v.library.offers = [
    { action: 'recap', evidence: 'open_goal', title: 'Finish your session', label: 'Recap' }
  ];
  assert.match(html(), /Finish your session/);
  assert.doesNotMatch(html(), /Your music at a glance/);
  v.library.offers = [];
  hints.suggested = 0;
  assert.match(html(), /Browse songs/);
  assert.doesNotMatch(html(), /review-tags|Review suggested tags|Add tags/);
  v.read_only = true;
  assert.doesNotMatch(html(), /Add tags|Check for changes|Stop automatic checks|Possible versions/);
});

test('the Music room keeps text controls for replacement art and never takes authority from the image', () => {
  const c = view();
  const v = c.homeExperience;
  v.studio_layout = true;
  const render = () => experienceHTML(c, () => '');
  assert.doesNotMatch(render(), /data-room-control/);
  Object.assign(c.groupTemplateStatus, {
    program_id: 'music-producer-assistant',
    provider: { plugin_id: 'music-project-management' }
  });
  v.lead = { name: 'Mai & Jo' };
  c.agentCharacterHTML = () => '<span>portrait</span>';
  v.library.active = 0;
  const rendered = render();
  assert.match(rendered, /portrait.*Mai &amp; Jo/);
  assert.match(rendered, /No active songs yet/);
  for (const key of ['records', 'record', 'guitar', 'console'])
    assert.ok(rendered.includes('spot-' + key));
  v.studio_layout = false;
  assert.doesNotMatch(render(), /spot-/);
  assert.match(render(), /link-records/);
  v.read_only = true;
  assert.match(render(), /read-only/);
  assert.doesNotMatch(render(), /data-home-press="(music-|offer-|unstar-)/);
  v.setup = 'interrupted';
  assert.doesNotMatch(render(), /data-room-control/);
});

test('immediate Browse songs survives the close redraw for the same Music Base only', async t => {
  const c = view();
  c.groupTemplateStatus.provider = { plugin_id: 'music-project-management' };
  c.groupTemplateStatus.program_id = 'music-producer-assistant';
  c.active = true;
  const fresh = c.homeExperience;
  let click;
  const events = [];
  const root = {
    matches: () => true,
    isConnected: true,
    ownerDocument: { dispatchEvent: e => events.push(e.detail) },
    addEventListener: (k, fn) => {
      if (k === 'click') click = fn;
    }
  };
  t.mock.method(globalThis, 'fetch', async () => {
    root.isConnected = false;
    c.experienceRequest = Symbol();
    return { ok: true, json: async () => ({ experience: fresh }) };
  });
  bindExperience(c, root);
  const press = homePress => {
    root.isConnected = true;
    return click({
      target: {
        closest: () => ({ dataset: { homePress }, setAttribute() {}, removeAttribute() {} })
      }
    });
  };
  await press('list');
  await press('details');
  c.active = false;
  await press('list');
  c.active = true;
  c.viewMode = 'map';
  await press('list');
  assert.deepEqual(events, [{ view: 'all' }]);
});

test('confirmed studio suggests only available actions, respects the library and escapes answers', () => {
  const c = view();
  c.groupTemplateStatus.provider = { plugin_id: 'music-project-management' };
  c.groupTemplateStatus.program_id = 'music-producer-assistant';
  const v = c.homeExperience;
  v.studio_setup = 'edit';
  v.studio_summary = {
    main: 'Logic Pro',
    others: ['Live'],
    templates: 'scratch',
    resources: ['loops'],
    tempo: 99,
    goal: 'Finish <verse>'
  };
  v.library = { total: 0 };
  delete v.details;
  const draw = () => experienceHTML(c, () => 'Team');
  assert.match(draw(), /Logic Pro · Live · Start from scratch · Loops · 99 BPM/);
  assert.match(draw(), /Finish &lt;verse&gt;[\s\S]*Capture a song idea[\s\S]*Edit studio setup/);
  v.library.linked_folders = 1;
  assert.match(draw(), /List songs from your folders/);
  v.library.total = 1;
  v.manual = { choose_active: 'Choose songs', plan_session: 'Make a plan' };
  assert.match(draw(), /Pick a song to work on/);
  v.library.active = 1;
  assert.match(draw(), /Plan your next session/);
  for (const state of [
    { studio_setup: 'resume' },
    { studio_setup: 'edit', read_only: true },
    { read_only: false, setup: 'listing' }
  ]) {
    Object.assign(v, state);
    assert.doesNotMatch(draw(), /studio-saved|Finish &lt;verse&gt;/);
  }
});
