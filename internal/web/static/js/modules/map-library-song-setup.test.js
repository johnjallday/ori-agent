import test from 'node:test';
import assert from 'node:assert/strict';
import {
  currentLibrarySheet,
  openLibrarySheet,
  songToolsPrerequisite
} from './map-library-sheet.js';

const offer = { key: 'ori_reaper', quest_id: 'install_ori_reaper', display_name: 'REAPER' };
const missing = { kind: 'dashboard', state: 'project_provider_unavailable', integration: offer };

test('only a live offer for a blocked song can interrupt the chooser', () => {
  for (const row of [
    { ...missing, integration: null },
    { ...missing, state: 'revoked_source' },
    { ...missing, state: 'connected' },
    { format: 'reaper' }
  ]) {
    assert.equal(songToolsPrerequisite([row], {}), null);
  }
  assert.equal(songToolsPrerequisite([missing], { readOnly: true }), null);
  assert.equal(songToolsPrerequisite([missing], {}, new Set([offer.quest_id])), null);
  assert.deepEqual(songToolsPrerequisite([missing], {}), { offer, canSkip: false });
  assert.deepEqual(songToolsPrerequisite([missing, { kind: 'setup' }], {}), {
    offer,
    canSkip: true
  });
  assert.deepEqual(songToolsPrerequisite([missing], { nextCursor: 'another-page' }), {
    offer,
    canSkip: true
  });
});

function element() {
  return {
    children: [],
    style: {},
    dataset: {},
    classList: { add() {} },
    setAttribute() {},
    events: {},
    addEventListener(type, fn) {
      this.events[type] = fn;
    },
    find(predicate) {
      if (predicate(this)) return this;
      for (const child of this.children) {
        const found = child.find(predicate);
        if (found) return found;
      }
    },
    contains(node) {
      return Boolean(this.find(child => child === node));
    },
    querySelector: () => null,
    focus() {},
    append(...nodes) {
      for (const n of nodes) {
        n.parent = this;
        this.children.push(n);
      }
    },
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    },
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this);
    },
    text() {
      return [this.textContent, ...this.children.map(c => c.text())].join(' ');
    }
  };
}
const turn = () => new Promise(resolve => setImmediate(resolve));

test('first-time sharing is reviewed after picking the file; approval is not placement or a hire', async () => {
  const doc = {
    body: element(),
    createElement: element,
    addEventListener() {},
    removeEventListener() {}
  };
  const digest = 'c'.repeat(64),
    writes = [];
  let sharing = 'none';
  const client = {
    async request(path) {
      if (path === '/staffing')
        return {
          plan: sharing === 'on' ? 'create' : 'none',
          can_review_sharing: sharing === 'none',
          role_label: 'REAPER Assistant',
          sharing: { state: sharing, team_digest: digest }
        };
      if (path === '/projects/song')
        return {
          revision: 2,
          provider_read_only: false,
          row: { id: 'song', name: 'First song', connection: 'catalog_only' }
        };
      if (path === '/projects/song/activation')
        return { state: 'review_available', project_files: ['Mix.rpp'] };
      throw Error(path);
    },
    async post(path, body) {
      writes.push(path);
      if (path === '/sharing') {
        assert.equal(body.team_digest, digest);
        assert.ok(body.enabled && body.first_approval && !body.hire);
        sharing = 'on';
        return { sharing: { state: sharing, team_digest: digest } };
      }
      if (path.endsWith('/activation/review'))
        return { token: 't', project_file: body.project_file };
      if (path.endsWith('/activation/commit')) return { workspace_id: 'ws' };
      if (path.endsWith('/staffing'))
        return { workspace_id: 'ws', staffing: { state: 'added', agent_name: 'REAPER Assistant' } };
      throw Error(path);
    }
  };
  const click = async text => {
    const node = doc.body.find(el => el.textContent === text && el.events.click);
    assert.ok(node, `missing ${text}: ${doc.body.text()}`);
    node.events.click();
    await turn();
  };
  try {
    openLibrarySheet({
      doc,
      client,
      homeID: 'home',
      entryID: 'song',
      songSetup: true,
      placementFirst: true,
      fetchImpl: async () => ({ ok: false })
    });
    await turn();
    await click('Put 1 on the map');
    assert.match(doc.body.text(), /Mix.rpp/);
    await click('Review assistant sharing');
    await click('Not now');
    assert.deepEqual(writes, []);
    await click('Review assistant sharing');
    await click('Allow sharing for this Base');
    assert.deepEqual(writes, ['/sharing']);
    assert.match(doc.body.text(), /First song — Mix.rpp/);
    await click('Put on the map and add the assistant');
    assert.deepEqual(writes, [
      '/sharing',
      '/projects/song/activation/review',
      '/projects/song/activation/commit',
      '/projects/song/staffing'
    ]);
  } finally {
    currentLibrarySheet()?.close();
  }
});

test('existing unstaffed workspaces share one approval and none are assigned by that approval', async () => {
  const doc = {
    body: element(),
    createElement: element,
    addEventListener() {},
    removeEventListener() {}
  };
  const writes = [],
    digest = 'f'.repeat(64);
  let approved = false;
  const client = {
    async request(path) {
      if (path.startsWith('/projects?'))
        return {
          provider_read_only: false,
          rows: ['a', 'b'].map(id => ({ id, name: id, connection: 'connected' }))
        };
      if (path.endsWith('/activation'))
        return { state: 'connected', workspace_id: path.split('/')[2] };
      if (path === '/staffing')
        return {
          plan: approved ? 'create' : 'none',
          role_label: 'Song assistant',
          can_review_sharing: !approved,
          sharing: { state: approved ? 'on' : 'none', team_digest: digest }
        };
      if (path.endsWith('/staffing'))
        return {
          filled: false,
          plan: approved ? 'create' : 'none',
          message: approved ? '' : 'No sharing approval'
        };
      return {};
    },
    async post(path) {
      writes.push(path);
      approved = true;
      return { sharing: { state: 'on', team_digest: digest } };
    }
  };
  try {
    openLibrarySheet({ doc, client, homeID: 'home', songSetup: true, placementFirst: true });
    await turn();
    assert.equal(doc.body.text().split('Review assistant sharing').length - 1, 1);
    doc.body.find(n => n.textContent === 'Review assistant sharing').events.click();
    await doc.body.find(n => n.textContent === 'Allow sharing for this Base').events.click();
    assert.deepEqual(writes, ['/sharing']);
    assert.match(doc.body.text(), /no assistant yet/);
    assert.doesNotMatch(doc.body.text(), /Add the assistant to [1-9]/);
  } finally {
    currentLibrarySheet()?.close();
  }
});

for (const outcome of ['cancel', 'continue', 'skip']) {
  test(`standalone tools step: ${outcome} never places a song or leaves a picker underneath`, async () => {
    const doc = {
      body: element(),
      createElement: element,
      addEventListener() {},
      removeEventListener() {}
    };
    let installed = false,
      finishReview;
    const calls = [];
    const client = {
      request: async path => {
        calls.push(path);
        if (path.startsWith('/projects?'))
          return {
            provider_read_only: false,
            rows: [
              { id: 'one', name: 'Album-1' },
              ...(outcome === 'skip' ? [{ id: 'other', name: 'Other song' }] : [])
            ]
          };
        if (path.endsWith('/activation'))
          return installed || path.includes('/other/')
            ? { state: 'review_available', project_files: ['Song.rpp'] }
            : { state: missing.state, integration_offer: offer };
        return {};
      }
    };
    try {
      openLibrarySheet({
        doc,
        client,
        homeID: 'home',
        homeName: 'Music Base',
        songSetup: true,
        reviewTools(received, opts) {
          assert.deepEqual(received, offer);
          assert.equal(opts.canSkip, outcome === 'skip');
          return new Promise(resolve => {
            finishReview = resolve;
          });
        }
      });
      await turn();
      assert.equal(typeof finishReview, 'function');
      assert.equal(doc.body.children.length, 0, 'no project picker during the install decision');
      assert.ok(!calls.includes('/proposals'));
      installed = outcome === 'continue';
      finishReview(outcome);
      await turn();
      assert.equal(
        calls.filter(p => p === '/projects/one/activation').length,
        outcome === 'cancel' ? 1 : 2
      );
      if (outcome === 'cancel') assert.equal(currentLibrarySheet(), null);
      else {
        assert.match(doc.body.text(), /Select all eligible songs/);
        assert.match(doc.body.text(), /Put 0 on the map/);
        assert.doesNotMatch(doc.body.text(), /Review REAPER tools/);
        if (outcome === 'skip') assert.match(doc.body.text(), /Other song/);
      }
      assert.ok(calls.every(path => !path.includes('/commit') && !path.includes('/scans')));
    } finally {
      currentLibrarySheet()?.close();
    }
  });
}
