import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bindExperience,
  experienceHTML,
  refreshExperience,
  setupIntroElement
} from './home-experience.js';

const artwork = 'iVBORw0KGgoAAAAB';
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
          { action: 'review_details', evidence: 'details_available', label: 'Review' }
        ]
      }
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
  assert.match(render(), /Other ideas/);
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
  assert.match(panel, /Choose drafts/);
  c.homeExperience.read_only = true;
  assert.doesNotMatch(
    experienceHTML(c, () => ''),
    /Choose drafts/
  );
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
  const button = { dataset: { homePress: 'offer-1' }, setAttribute() {}, removeAttribute() {} };
  const press = () => click({ target: { closest: () => button } });
  await Promise.all([press(), press()]);
  assert.equal(request.mock.callCount(), 1);
  assert.deepEqual(events, [{ workspaceId: 'base', overview: true }]);
  fresh.library.offers[1].action = 'arbitrary';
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
  assert.match(html, /Partial list · 3 drafts listed/);
  assert.match(html, /Folder unavailable/);
  assert.match(html, /Revise/);
  assert.doesNotMatch(html, /Lead manager|undefined|priority|>0 BPM/);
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
