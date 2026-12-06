import assert from 'node:assert/strict';
import test from 'node:test';
import { placementChoices, placementReason, renderMapPlacement } from './map-group-choice.js';
import { existingGroupMoves, renderMoveReview } from './map-move-review.js';
import { runSetup } from './library-setup.js';

const option = { key: 'createA', label: 'Albums', section: 'rootA', match: true, new: true };
const rows = ['one', 'two'].map(id => ({
  id,
  name: id,
  file: id + '.rpp',
  section: { id: 'rootA' },
  mapGroups: [option]
}));
const proposal = {
  kind: 'project_review',
  agent_name: 'Portfolio Manager',
  entry_id: 'one',
  group_advice: { section: 'rootA', reason: 'These songs share a folder.' }
};
function el(_doc, tag, _className, textContent) {
  return {
    tag,
    textContent,
    children: [],
    dataset: {},
    events: {},
    setAttribute() {},
    addEventListener(t, fn) {
      this.events[t] = fn;
    },
    append(...children) {
      this.children.push(...children);
    }
  };
}

test('only a ready grouping recommendation is attributed; equal labels do not join roots', () => {
  const page = status => ({ rows: [{ status, proposal }] });
  for (const p of [
    null,
    page('expired'),
    { rows: [{ status: 'ready', proposal: { ...proposal, group_advice: null } }] }
  ]) {
    const [g] = placementChoices(rows, p);
    assert.ok(!g.advice);
    assert.match(placementReason(g.match, g.advice), /^Group by folder/);
  }
  const [g] = placementChoices(rows, page('ready'));
  assert.equal(g.advice, proposal);
  assert.match(
    placementReason(g.match, g.advice),
    /Portfolio Manager suggests Albums: These songs share a folder/
  );
  assert.deepEqual(
    placementChoices(
      [
        rows[0],
        {
          ...rows[1],
          section: { id: 'another-root' },
          mapGroups: [{ ...option, key: 'createB', section: 'another-root' }]
        }
      ],
      page('ready')
    ),
    []
  );
  assert.deepEqual(placementChoices([rows[0]], page('ready')), []);
});

test('the new group is not preselected; the draft survives staffing review and can be declined', () => {
  const choices = new Map(),
    groups = placementChoices(rows, null);
  const render = () =>
    renderMapPlacement(null, el, groups, choices, 'Music Home')
      .children.find(n => n.tag === 'label')
      .children.find(n => n.tag === 'select');
  let select = render();
  assert.equal(select.value, 'home');
  select.value = option.key;
  select.events.change();
  select = render();
  assert.equal(select.value, option.key);
  select.value = 'home';
  select.events.change();
  assert.equal(choices.get('rootA'), 'home');
});

test('confirmation passes the exact group key through activation and refuses a changed review', async () => {
  const calls = [];
  let echo = false;
  const client = {
    async request(path) {
      return path.endsWith('/activation')
        ? { state: 'review_available', project_files: ['one.rpp'] }
        : { revision: 2, row: { name: 'One' } };
    },
    async post(path, body) {
      calls.push(path);
      if (path.endsWith('/review')) {
        assert.equal(body.map_choice, option.key);
        return {
          token: 'review',
          project_file: 'one.rpp',
          map_choice: echo ? option.key : 'wrong'
        };
      }
      return { workspace_id: 'song' };
    }
  };
  const args = {
    client,
    items: [{ ...rows[0], mapChoice: option.key }],
    operationKey: () => 'key'
  };
  const failed = await runSetup(args);
  assert.match(failed.failed.message, /Map group differs/);
  assert.equal(calls.length, 1);
  echo = true;
  assert.equal((await runSetup(args)).done[0].workspaceId, 'song');
  assert.equal(calls.length, 3);
});

test('existing workspaces have a separate cancellable move with exactly the checked rows', async () => {
  const existing = rows.map(r => ({
    ...r,
    kind: 'connected',
    workspaceId: r.id,
    mapMove: { workspace_id: r.id, review: 'r-' + r.id, group: option }
  }));
  const [offer] = existingGroupMoves([...existing, { ...existing[1], kind: 'setup' }]);
  assert.deepEqual(offer.rows, existing);
  assert.deepEqual(existingGroupMoves([existing[1]]), []);
  let moved = [],
    back = false;
  const view = renderMoveReview(null, el, offer, {
    back: () => {
      back = true;
    },
    apply: r => {
      moved = r;
    }
  });
  view.children.at(-1).events.click();
  assert.ok(back);
  assert.deepEqual(moved, []);
  const input = view.children.find(n => n.tag === 'label').children[0];
  input.checked = false;
  input.events.change();
  view.children.at(-2).events.click();
  assert.deepEqual(moved, [existing[1]]);
});
