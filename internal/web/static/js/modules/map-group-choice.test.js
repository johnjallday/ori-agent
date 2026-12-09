import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PICTURE_TILES,
  defaultPlacement,
  groupedTarget,
  pictureTiles,
  placementChoices,
  placementMode,
  placementPicture,
  placementReason,
  renderPlacementReview
} from './map-group-choice.js';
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
    attrs: {},
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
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

test('grouped by folder starts on the folder’s own group; workspace promotion and other groups stay explicit', () => {
  const [group] = placementChoices(rows, null);
  // Two songs of one folder: the new group named after it is the default.
  assert.equal(groupedTarget(group), option.key);
  assert.deepEqual([...defaultPlacement([group], 'folder')], [['rootA', option.key]]);
  assert.deepEqual([...defaultPlacement([group], 'flat')], [['rootA', 'home']]);
  // A lone song is never offered a new group, so it sits directly in the Base.
  assert.deepEqual(placementChoices([rows[0]], null), []);
  // The group that already exists for a folder is its default, even for one song.
  const existing = { key: 'useA', label: 'Albums', section: 'rootA', match: true };
  const [one] = placementChoices([{ ...rows[0], mapGroups: [existing] }], null);
  assert.equal(groupedTarget(one), 'useA');
  // "Turn workspace into group" and a group that is not the folder's own are
  // never chosen for the person.
  const promote = {
    key: 'promoteA',
    label: 'Albums',
    section: 'rootA',
    match: true,
    promote: true
  };
  const other = { key: 'useB', label: 'Singles', section: 'rootA' };
  const [explicit] = placementChoices(
    rows.map(r => ({ ...r, mapGroups: [promote, other] })),
    null
  );
  assert.equal(groupedTarget(explicit), 'home');
});

test('the two-way switch reads folder, flat or mixed from the choices', () => {
  const groups = [
    ...placementChoices(rows, null),
    ...placementChoices(
      ['three', 'four'].map(id => ({
        id,
        name: id,
        file: id + '.rpp',
        mapGroups: [
          { key: 'createB', label: 'Picker Songs', section: 'rootB', match: true, new: true }
        ]
      })),
      null
    )
  ];
  const choices = defaultPlacement(groups, 'folder');
  assert.equal(placementMode(groups, choices), 'folder');
  choices.set('rootA', 'home');
  assert.equal(placementMode(groups, choices), 'mixed');
  choices.set('rootB', 'home');
  assert.equal(placementMode(groups, choices), 'flat');
});

test('the picture is drawn only from the chosen option of each folder', () => {
  const loose = { id: 'solo', name: 'Solo', file: 'solo.rpp' };
  const take = [...rows, loose];
  const groups = placementChoices(take, null);
  const grouped = placementPicture(take, groups, defaultPlacement(groups, 'folder'), {
    homeName: 'music production'
  });
  assert.deepEqual(
    grouped.districts.map(d => [d.label, d.state, d.songs.map(s => s.id)]),
    [['Albums', 'new', ['one', 'two']]]
  );
  assert.deepEqual(
    grouped.loose.map(s => s.id),
    ['solo']
  );
  assert.equal(
    grouped.line,
    'Albums becomes a group, named after its folder. The other 1 sits directly in music production.'
  );
  assert.match(grouped.spoken, /^music production, Base\. Albums becomes a group/);
  const flat = placementPicture(take, groups, defaultPlacement(groups, 'flat'), {
    homeName: 'music production'
  });
  assert.deepEqual(flat.districts, []);
  assert.equal(flat.line, 'All 3 sit directly in music production.');
  // A choice the server never offered draws nothing (the song stays loose).
  const stray = placementPicture(take, groups, new Map([['rootA', 'not-offered']]));
  assert.deepEqual(stray.districts, []);
});

test('a group too big to draw counts the buildings it leaves out', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}` }));
  const { shown, more } = pictureTiles(many);
  assert.equal(shown.length, PICTURE_TILES);
  assert.equal(more, 30 - PICTURE_TILES);
  assert.deepEqual(pictureTiles(many.slice(0, 3)), { shown: many.slice(0, 3), more: 0 });
});

test('the placement control flips one folder or all of them and never writes', () => {
  const groups = placementChoices(rows, null);
  const choices = defaultPlacement(groups, 'folder');
  let changed = 0;
  const all = node => [node, ...(node.children || []).flatMap(all)];
  const draw = () =>
    all(
      renderPlacementReview(null, el, {
        take: rows,
        groups,
        choices,
        homeName: 'Music Base',
        onChange: () => changed++
      })
    );
  let nodes = draw();
  const flat = nodes.find(n => n.textContent === 'All directly in Music Base');
  assert.ok(flat, 'the two-way switch names the Base');
  flat.events.click();
  assert.equal(choices.get('rootA'), 'home');
  nodes = draw();
  const folder = nodes.find(n => n.tag === 'input' && n.type === 'checkbox');
  assert.equal(folder.checked, false);
  folder.checked = true;
  folder.events.change();
  assert.equal(choices.get('rootA'), option.key);
  assert.equal(changed, 2);
  assert.ok(nodes.some(n => n.tag === 'div' && n.attrs?.role === 'img'));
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
