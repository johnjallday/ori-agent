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
    addEventListener() {},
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
        homeName: 'Music Home',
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
