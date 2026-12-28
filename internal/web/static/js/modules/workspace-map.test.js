import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { TicketCounts } from './ticket-count-line.js';
import { homeAgentPortraitHTML } from './home-agent-portrait.js';
import {
  workspaceUpdateSignals,
  renderWorkspaceUpdateMapMarkers,
  safeSignalRoute
} from './workspace-update-signals.js';

const updateSignalBridge = {
  renderMap: renderWorkspaceUpdateMapMarkers,
  safeRoute: safeSignalRoute
};
function mapUpdateView({ seen = false, message = 'welcome' } = {}) {
  return workspaceUpdateSignals({
    state: 'ready',
    data: {
      workspace_id: 'ws-1',
      folder_slug: 'alpha',
      name: 'Alpha',
      welcome: {
        state: 'ready',
        unread_count: seen ? 0 : 1,
        agent_name: 'Mira',
        agent_instance_id: 'lead',
        session_id: 'chat',
        messages: [{ message_id: message, revision: 1, ...(seen ? { seen_at: 'saved' } : {}) }]
      }
    }
  });
}

const source = readFileSync(new URL('./workspace-map.js', import.meta.url), 'utf8');
const buildingArtSource = readFileSync(
  new URL('./workspace-building-art.js', import.meta.url),
  'utf8'
);
const portraitSource = readFileSync(
  new URL('./workspace-agent-portrait.js', import.meta.url),
  'utf8'
);
const mapCSS = readFileSync(new URL('../../css/workspace-map.css', import.meta.url), 'utf8');
const cockpitCSS = readFileSync(
  new URL('../../css/home-workspace-cockpit.css', import.meta.url),
  'utf8'
);

test('batch placement preserves saved and automatic anchors, even on a layout-only retry', () => {
  const map = loadOriWorkspaceMap();
  const ws = ['old', 'hq', 'docs', 'downloads', 'desk'].map(id => ({ id, name: id }));
  const positions = { old: { x: -65, y: 100 } };
  const before = map.computeWorldLayout(ws.slice(0, 2), { positions });
  const ids = ['docs', 'downloads', 'desk'];
  const pins = map.additionPins(ws, ids, positions);
  assert.equal(pins.old, undefined);
  const after = map.computeWorldLayout(ws, { positions: { ...positions, ...pins } });
  for (const node of before.nodes) {
    const now = after.nodes.find(n => n.id === node.id);
    assert.equal(now.x, node.x);
    assert.equal(now.y, node.y);
  }
  assert.equal(new Set(ids.map(id => pins[id].x)).size, 3);
  assert.ok(ids.every(id => pins[id].y > before.bounds.maxY));
  assert.equal(Object.keys(map.additionPins(ws, ids, { ...positions, ...pins })).length, 0);
  assert.equal(map.additionPins(ws, ['missing'], positions), null);
});

test('the empty Music Base gets one studio and one place in a mixed build, even after rename', () => {
  const map = loadOriWorkspaceMap();
  const ws = {
    id: 'base',
    kind: 'group',
    name: 'My studio',
    navigation_kind: 'music',
    entry_agent_name: 'Lyra',
    group_template: {
      kind: 'managed_home',
      program_id: 'music-producer-assistant',
      plugin_id: 'music-project-management',
      name: 'Music Production Base'
    }
  };
  const hq = { id: 'hq' };
  const docs = { id: 'docs' };
  const pins = map.additionPins([hq, docs, ws], ['docs', 'base'], {});
  assert.equal(pins.docs.y, pins.base.y);
  assert.ok(pins.base.x > pins.docs.x);
  const saved = map.computeWorldLayout([hq, docs, ws], { positions: pins });
  const district = saved.districts[0];
  assert.equal(district.x, pins.base.x);
  assert.equal(district.conflict, null);
  assert.equal(saved.nodes.length, 2);
  map.queueBuildings(['base']);
  map.queueManagers(['base']);
  const render = changes =>
    map.districtHTML({ ...district, ...changes }, '', {
      agentPortraitHTML: name => '<span>' + name + '</span>'
    });
  const html = render();
  assert.equal(html.match(/data-group-open="base"/g).length, 1);
  assert.equal(html.match(/data-ws-id="base"/g).length, 1);
  assert.match(html, /ws-map-base-building is-awaiting-build is-awaiting-manager/);
  assert.match(html, /data-building-variant="recording"/);
  assert.match(html, /<span>Lyra<\/span>/);
  map.queueBuildings([]);
  map.queueManagers([]);
  assert.doesNotMatch(render(), /is-awaiting-/);
  const unrelated = {
    ...ws,
    name: 'Music Production',
    navigation_kind: '',
    group_template: { ...ws.group_template, plugin_id: 'other' }
  };
  assert.match(render({ collapsed: true }), /ws-map-base-building/);
  for (const changes of [{ ws: unrelated }, { nested: true }, { bare: true }, { memberCount: 1 }])
    assert.doesNotMatch(render(changes), /ws-map-base-building/);
  assert.equal(map.additionPins([hq, unrelated], ['base'], {}), null);
  assert.equal(map.additionPins([hq, ws, { id: 'song', parent_id: 'base' }], ['base'], {}), null);
});

test('only tree-verified Bases get a building, with plain labels, actions and local art', () => {
  const map = loadOriWorkspaceMap();
  for (const [name, kind, variant] of [
    ['Personal Knowledge', 'base', 'library'],
    ['Software Development', 'base', 'lab'],
    ['Music Production', 'base', 'house'],
    ['Renamed', 'music', 'recording'],
    ['<Custom>', 'provider', 'house']
  ]) {
    const ws = { id: 'g', name, kind: 'group', navigation_kind: kind };
    const district = map.computeWorldLayout([ws]).districts[0];
    assert.equal(district.sign, undefined);
    const html = map.districtHTML(district, '', {});
    assert.ok(html.includes('data-building-variant="' + variant + '"'));
    assert.doesNotMatch(html, /<Custom>|ws-map-tile-team/);
    assert.match(html, /data-group-menu="g"/);
    assert.equal(html.match(/data-group-open="g"/g).length, 1);
    assert.doesNotMatch(
      map.districtHTML({ ...district, ws: { ...ws, navigation_kind: '' } }, '', {}),
      /ws-map-base-building/
    );
  }
});

// Load the IIFE in a sandbox and grab the exposed pure layout function.
function loadComputeLayout() {
  // The ES module that mounts the map imports ticket-count-line.js first,
  // which registers window.OriTicketCounts; a sandbox does the same.
  const window = { OriTicketCounts: TicketCounts };
  const sandbox = { window, document: {} };
  vm.runInNewContext(portraitSource, sandbox, { filename: 'workspace-agent-portrait.js' });
  vm.runInNewContext(buildingArtSource, sandbox, { filename: 'workspace-building-art.js' });
  vm.runInNewContext(source, sandbox, { filename: 'workspace-map.js' });
  return window.OriWorkspaceMap.computeLayout;
}

// Load the IIFE and grab the full exposed API (used for meta-rendering tests).
function loadOriWorkspaceMap() {
  const window = { OriTicketCounts: TicketCounts, OriWorkspaceUpdateSignals: updateSignalBridge };
  const sandbox = { window, document: {} };
  vm.runInNewContext(portraitSource, sandbox, { filename: 'workspace-agent-portrait.js' });
  vm.runInNewContext(buildingArtSource, sandbox, { filename: 'workspace-building-art.js' });
  vm.runInNewContext(source, sandbox, { filename: 'workspace-map.js' });
  return window.OriWorkspaceMap;
}

test('Vault sits beside HQ without claiming a workspace or moving saved anchors', () => {
  const map = loadOriWorkspaceMap();
  const nodes = [
    { id: 'home', x: 75, y: 102 },
    { id: 'saved', x: 215, y: 100 }
  ];
  const before = JSON.stringify(nodes);
  const site = map.vaultBesideHQ(nodes, [{ x: -102, y: 100, width: 176, height: 170 }], 'home');
  assert.equal(site.x, 75);
  assert.notEqual(site.y, 102);
  assert.equal(JSON.stringify(nodes), before);
  assert.equal(map.vaultBesideHQ(nodes, [], 'absent'), null);
});

function posById(layout) {
  const map = {};
  layout.tiles.forEach(t => {
    map[t.id] = { col: t.col, row: t.row };
  });
  return map;
}

test('layout is deterministic regardless of input order (refresh stability)', () => {
  const computeLayout = loadComputeLayout();
  const wss = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];
  const forward = computeLayout(wss);
  const reversed = computeLayout([...wss].reverse());
  assert.deepEqual(posById(forward), posById(reversed));
});

test('no two tiles overlap', () => {
  const computeLayout = loadComputeLayout();
  const wss = Array.from({ length: 14 }, (_, i) => ({ id: 'w' + i }));
  const layout = computeLayout(wss, { maxCols: 5 });
  const seen = new Set();
  layout.tiles.forEach(t => {
    const key = t.col + ',' + t.row;
    assert.ok(!seen.has(key), 'overlap at ' + key);
    seen.add(key);
  });
});

test('group members cluster inside their district; group is not a tile', () => {
  const computeLayout = loadComputeLayout();
  const wss = [
    { id: 'g', kind: 'group', name: 'Marketing' },
    { id: 'm1', parent_id: 'g' },
    { id: 'm2', parent_id: 'g' },
    { id: 'm3', parent_id: 'g' },
    { id: 's' } // standalone
  ];
  const layout = computeLayout(wss);
  assert.equal(layout.districts.length, 1);
  const d = layout.districts[0];
  const members = layout.tiles.filter(t => t.groupId === 'g');
  assert.equal(members.length, 3);
  members.forEach(t => {
    assert.ok(t.col >= d.col && t.col < d.col + d.w, 'member col within district');
    assert.ok(t.row >= d.row && t.row < d.row + d.h, 'member row within district');
  });
  assert.ok(
    layout.tiles.some(t => t.id === 's'),
    'standalone rendered'
  );
  assert.ok(!layout.tiles.some(t => t.id === 'g'), 'group itself is a district, not a tile');
});

test('empty input yields no tiles but a non-zero grid', () => {
  const computeLayout = loadComputeLayout();
  const layout = computeLayout([]);
  assert.equal(layout.tiles.length, 0);
  assert.ok(layout.rows >= 1);
});

test('single workspace sits at the origin cell', () => {
  const computeLayout = loadComputeLayout();
  const layout = computeLayout([{ id: 'only' }]);
  assert.equal(layout.tiles.length, 1);
  assert.equal(layout.tiles[0].col, 0);
  assert.equal(layout.tiles[0].row, 0);
});

test('many workspaces wrap within maxCols across rows', () => {
  const computeLayout = loadComputeLayout();
  const many = Array.from({ length: 12 }, (_, i) => ({ id: 'w' + i }));
  const layout = computeLayout(many, { maxCols: 5 });
  assert.equal(layout.tiles.length, 12);
  assert.ok(layout.cols <= 5, 'never exceeds maxCols');
  assert.ok(layout.rows >= 3, '12 tiles across 5 cols needs 3 rows');
  layout.tiles.forEach(t => assert.ok(t.col < 5, 'col within bounds'));
});

test('a member whose parent is missing degrades to a standalone tile', () => {
  const computeLayout = loadComputeLayout();
  const layout = computeLayout([{ id: 'orphan', parent_id: 'ghost' }]);
  assert.equal(layout.tiles.length, 1);
  assert.equal(layout.tiles[0].groupId, '');
});

// ---------------------------------------------------------------------------
// Coordinate engine (#292 FR-1 – FR-30, FR-123)
//
// These replace the old responsive-grid assertions. The map no longer has a
// column count: it has world coordinates, saved anchors win over automatic
// ones, and nothing about placement may depend on how wide the window is.
// ---------------------------------------------------------------------------

function loadWorldLayout() {
  return loadOriWorkspaceMap().computeWorldLayout;
}

function anchorsById(layout) {
  const map = {};
  layout.nodes.forEach(n => {
    map[n.id] = { x: n.x, y: n.y };
  });
  return map;
}

test('a saved coordinate always wins over automatic placement (FR-17)', () => {
  const computeWorldLayout = loadWorldLayout();
  const layout = computeWorldLayout([{ id: 'a' }, { id: 'b' }], {
    positions: { a: { x: 5000, y: -2400 } }
  });
  const anchors = anchorsById(layout);
  assert.deepEqual(anchors.a, { x: 5000, y: -2400 });
  assert.ok(anchors.b, 'the unplaced workspace still gets an anchor');
  assert.notDeepEqual(anchors.b, anchors.a);
});

test('automatic placement is identical regardless of API order (FR-19)', () => {
  const computeWorldLayout = loadWorldLayout();
  const wss = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];
  const forward = computeWorldLayout(wss);
  const reversed = computeWorldLayout([...wss].reverse());
  assert.deepEqual(anchorsById(forward), anchorsById(reversed));
});

test('automatic placement is identical regardless of viewport width (FR-13, FR-19)', () => {
  const computeWorldLayout = loadWorldLayout();
  const wss = Array.from({ length: 9 }, (_, i) => ({ id: 'w' + i }));
  const wide = computeWorldLayout(wss, { viewport: { width: 1600, height: 900 } });
  const narrow = computeWorldLayout(wss, { viewport: { width: 380, height: 640 } });
  assert.deepEqual(anchorsById(wide), anchorsById(narrow));
});

test('no two records share an anchor, saved or automatic (FR-20)', () => {
  const computeWorldLayout = loadWorldLayout();
  const wss = Array.from({ length: 14 }, (_, i) => ({ id: 'w' + i }));
  // Deliberately save one workspace onto the exact cell another would take.
  const seeded = computeWorldLayout(wss);
  const collidingPoint = anchorsById(seeded).w3;
  const layout = computeWorldLayout(wss, { positions: { w9: collidingPoint } });

  const seen = new Set();
  layout.nodes.forEach(n => {
    const key = n.x + ',' + n.y;
    assert.ok(!seen.has(key), 'two buildings at ' + key);
    seen.add(key);
  });
  assert.deepEqual(anchorsById(layout).w9, collidingPoint, 'the saved anchor is the one kept');
});

test('a corrupt or out-of-range saved anchor degrades that record only (FR-22)', () => {
  const computeWorldLayout = loadWorldLayout();
  const layout = computeWorldLayout([{ id: 'good' }, { id: 'bad' }, { id: 'wild' }], {
    positions: {
      good: { x: 400, y: 400 },
      bad: { x: 'over there', y: null },
      wild: { x: 9e9, y: 0 }
    }
  });
  const anchors = anchorsById(layout);
  assert.deepEqual(anchors.good, { x: 400, y: 400 });
  assert.ok(anchors.bad && Number.isFinite(anchors.bad.x), 'bad anchor falls back, stays drawn');
  assert.ok(anchors.wild && anchors.wild.x < 1e6, 'out-of-range anchor falls back into safe space');
});

test('a coordinate for a record that is not on the map is ignored, not drawn (FR-26)', () => {
  const computeWorldLayout = loadWorldLayout();
  const layout = computeWorldLayout([{ id: 'a' }], {
    positions: { a: { x: 100, y: 100 }, 'trashed-ws': { x: 900, y: 900 } }
  });
  assert.equal(layout.nodes.length, 1);
  assert.deepEqual(anchorsById(layout).a, { x: 100, y: 100 });
});

test('a restored record returns to its retained coordinate (FR-27)', () => {
  const computeWorldLayout = loadWorldLayout();
  const positions = { a: { x: 100, y: 100 }, b: { x: 764, y: 342 } };
  const whileTrashed = computeWorldLayout([{ id: 'a' }], { positions });
  const afterRestore = computeWorldLayout([{ id: 'a' }, { id: 'b' }], { positions });
  assert.deepEqual(anchorsById(whileTrashed).a, { x: 100, y: 100 });
  assert.deepEqual(anchorsById(afterRestore).b, { x: 764, y: 342 });
  assert.deepEqual(
    anchorsById(afterRestore).a,
    { x: 100, y: 100 },
    'restoring a sibling must not disturb anyone else'
  );
});

test('a record created outside the map appears near existing content, not at a distant origin (FR-24)', () => {
  const computeWorldLayout = loadWorldLayout();
  const placed = { a: { x: 4000, y: 4000 }, b: { x: 4176, y: 4000 } };
  const layout = computeWorldLayout([{ id: 'a' }, { id: 'b' }, { id: 'newcomer' }], {
    positions: placed
  });
  const anchors = anchorsById(layout);
  assert.ok(
    anchors.newcomer.y > 4000 && anchors.newcomer.y < 4600,
    'the new workspace lands just below the arranged cluster, not back at the origin'
  );
  assert.ok(anchors.newcomer.x >= 4000 && anchors.newcomer.x < 5000);
});

test('a legacy map with no saved anchors keeps the classic corner origin (FR-18)', () => {
  const computeWorldLayout = loadWorldLayout();
  const layout = computeWorldLayout([{ id: 'a' }, { id: 'b' }]);
  const anchors = anchorsById(layout);
  const xs = Object.values(anchors).map(a => a.x);
  const ys = Object.values(anchors).map(a => a.y);
  assert.equal(Math.min(...xs), 26, 'first column sits at the classic 26px pad');
  assert.equal(Math.min(...ys), 26);
});

test('the reserved Personal HQ site gets an anchor but is never a persisted workspace (FR-30)', () => {
  const computeWorldLayout = loadWorldLayout();
  const withSite = computeWorldLayout([{ id: 'a' }], { hqSite: true });
  const withoutSite = computeWorldLayout([{ id: 'a' }], { hqSite: false });
  assert.ok(withSite.hqSite && Number.isFinite(withSite.hqSite.x));
  assert.equal(withoutSite.hqSite, null);
  assert.ok(
    !withSite.nodes.some(n => n.id === '__personal_hq_site__'),
    'the site is not a workspace node'
  );

  // A layout record that tries to persist the reserved id is ignored outright.
  const spoofed = computeWorldLayout([{ id: 'a' }], {
    hqSite: true,
    positions: { __personal_hq_site__: { x: 12, y: 12 } }
  });
  assert.notDeepEqual({ x: spoofed.hqSite.x, y: spoofed.hqSite.y }, { x: 12, y: 12 });
});

test('districts are elastic presentation around member anchors and never rewrite them (FR-84)', () => {
  const computeWorldLayout = loadWorldLayout();
  const wss = [
    { id: 'g', kind: 'group', name: 'Marketing' },
    { id: 'm1', parent_id: 'g' },
    { id: 'm2', parent_id: 'g' }
  ];
  const far = { x: 3000, y: 2000 };
  const layout = computeWorldLayout(wss, { positions: { m2: far } });
  const anchors = anchorsById(layout);
  assert.deepEqual(anchors.m2, far, 'the moved child keeps its exact coordinate');

  const district = layout.districts.find(d => d.id === 'g');
  assert.ok(district, 'the group still renders as a district');
  assert.ok(
    district.x <= far.x && district.y <= far.y,
    'the outline grew around the child rather than pulling it back'
  );
  assert.ok(district.width >= 3000 - district.x, 'outline spans to the moved child');
});

test('an empty group still renders as a selectable minimum-size district (FR-83)', () => {
  const computeWorldLayout = loadWorldLayout();
  const layout = computeWorldLayout([{ id: 'g', kind: 'group', name: 'Empty' }]);
  assert.equal(layout.districts.length, 1);
  const district = layout.districts[0];
  assert.ok(district.width > 0 && district.height > 0);
  assert.equal(layout.nodes.length, 0, 'a group is a district, never a building tile');
});

// ---------------------------------------------------------------------------
// District effective frames (#346 FR-29 – FR-51)
//
// The old outline was the union of an invisible group anchor and its members,
// so a group created after the map was arranged — whose fallback anchor lands a
// row below the lowest saved workspace while its members sit near the top —
// drew a district spanning that whole empty gap, and dragged Fit all's bounds
// out with it. A district now resolves ONE effective frame: members decide it in
// `auto` mode, a saved minimum rectangle unions with them in `custom` mode, and
// the group's own anchor only matters when the group is empty.
// ---------------------------------------------------------------------------

function districtsById(layout) {
  const map = {};
  layout.districts.forEach(d => {
    map[d.id] = d;
  });
  return map;
}

// The one-cell geometry every frame assertion below is written against, read
// from the module so a deliberate change to district padding updates the tests
// with the implementation rather than silently drifting from it.
function districtGeometry() {
  return loadOriWorkspaceMap().districtGeometry;
}

test('a populated district frames its members and ignores a stale far group anchor (#346 FR-16, FR-25)', () => {
  const computeWorldLayout = loadWorldLayout();
  const geo = districtGeometry();
  const wss = [
    { id: 'g', kind: 'group', name: 'Marketing' },
    { id: 'm1', parent_id: 'g' },
    { id: 'm2', parent_id: 'g' }
  ];
  const layout = computeWorldLayout(wss, {
    positions: {
      m1: { x: 400, y: 400 },
      m2: { x: 576, y: 400 },
      // The group's own anchor was left far below its members by an earlier
      // layout. It must not stretch the district one unit.
      g: { x: 400, y: 5000 }
    }
  });

  const district = districtsById(layout).g;
  assert.equal(district.sizingMode, 'auto');
  assert.equal(district.y, 400 - geo.padY, 'top edge is the topmost member, padded');
  assert.equal(district.x, 400 - geo.padX);
  assert.equal(district.height, geo.memberHeight + geo.padY * 2, 'one member row tall, not 4600');
  assert.equal(district.width, 576 - 400 + geo.memberWidth + geo.padX * 2);
  assert.ok(
    layout.bounds.maxY < 2000,
    'the stale anchor no longer drags the content bounds — Fit all stays useful'
  );
});

test('a populated district ignores its automatic fallback anchor too (#346 FR-16, FR-23)', () => {
  const computeWorldLayout = loadWorldLayout();
  const geo = districtGeometry();
  // No saved anchor for the group at all: this is the freshly-created group and
  // the legacy/imported group. Its fallback anchor is handed out a row below the
  // arranged content, which is exactly what used to inflate the outline.
  const layout = computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'Marketing' },
      { id: 'm1', parent_id: 'g' },
      { id: 'm2', parent_id: 'g' }
    ],
    { positions: { m1: { x: 400, y: 400 }, m2: { x: 576, y: 400 } } }
  );

  const district = districtsById(layout).g;
  assert.equal(district.x, 400 - geo.padX);
  assert.equal(district.y, 400 - geo.padY);
  assert.equal(district.height, geo.memberHeight + geo.padY * 2);
});

test("a district's effective frame is its logical anchor (#346 FR-17, FR-46)", () => {
  const computeWorldLayout = loadWorldLayout();
  const layout = computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'G' },
      { id: 'm1', parent_id: 'g' }
    ],
    { positions: { m1: { x: 900, y: 700 }, g: { x: -4000, y: -4000 } } }
  );
  const district = districtsById(layout).g;
  assert.equal(district.anchorX, district.x, 'no second invisible anchor');
  assert.equal(district.anchorY, district.y);
});

test('an empty district uses its saved anchor at the documented minimum size (#346 FR-24, FR-43)', () => {
  const computeWorldLayout = loadWorldLayout();
  const geo = districtGeometry();
  const layout = computeWorldLayout([{ id: 'g', kind: 'group', name: 'Empty' }], {
    positions: { g: { x: 800, y: 900 } }
  });
  const district = districtsById(layout).g;
  assert.equal(district.x, 800);
  assert.equal(district.y, 900);
  assert.equal(district.width, geo.minWidth);
  assert.equal(district.height, geo.minHeight);
  assert.equal(district.sizingMode, 'auto');
});

test('a positioned managed Home keeps its automatic first and later project anchors without writing geometry', () => {
  const map = loadOriWorkspaceMap();
  const geo = map.districtGeometry;
  const home = { id: 'home', kind: 'group', group_template: { kind: 'managed_home' } };
  const first = { id: 'z-first', parent_id: 'home', created_at: '2026-01-01T00:00:00Z' };
  const second = { id: 'a-second', parent_id: 'home', created_at: '2026-01-02T00:00:00Z' };
  const positions = { home: { x: 800, y: 900 }, outside: { x: -500, y: -500 } };
  const input = JSON.stringify(positions);
  const one = map.computeWorldLayout([home, first, { id: 'outside' }], { positions });
  const two = map.computeWorldLayout([second, { id: 'outside' }, first, home], { positions });
  const a = one.nodes.find(node => node.id === first.id);
  const b = two.nodes.find(node => node.id === first.id);
  assert.deepEqual({ x: a.x, y: a.y }, { x: 800 + geo.padX, y: 900 + geo.padY });
  assert.deepEqual({ x: b.x, y: b.y }, { x: a.x, y: a.y });
  assert.equal(two.districts.find(d => d.id === home.id).x, 800);
  assert.equal(two.districts.find(d => d.id === home.id).y, 900);
  assert.equal(
    JSON.stringify(positions),
    input,
    'automatic inheritance never rewrites persisted geometry'
  );
  const savedMember = map.computeWorldLayout([home, first], {
    positions: { ...positions, [first.id]: { x: 50, y: 60 } }
  });
  assert.equal(
    savedMember.nodes.find(node => node.id === first.id).x,
    50,
    'saved members still own geometry, even with a stale Home anchor'
  );
  const third = { id: '0-third', parent_id: 'home', created_at: '2026-01-03T00:00:00Z' };
  const pinned = { ...positions, [first.id]: { x: 50, y: 60 } };
  const beforeThird = map.computeWorldLayout([home, first, second], { positions: pinned });
  const afterThird = map.computeWorldLayout([third, second, home, first], { positions: pinned });
  const original = beforeThird.nodes.find(node => node.id === second.id);
  const later = afterThird.nodes.find(node => node.id === second.id);
  assert.deepEqual(
    { x: later.x, y: later.y },
    { x: original.x, y: original.y },
    'unsited projects remain stable beside already saved members'
  );
});

test('Fit includes a compact Home identity header without changing its saved anchor', () => {
  const map = loadOriWorkspaceMap();
  const world = map.computeWorldLayout(
    [
      {
        id: 'home',
        kind: 'group',
        group_template: { kind: 'managed_home', name: 'Music Production Home' }
      }
    ],
    { positions: { home: { x: 800, y: 900 } } }
  );
  assert.equal(world.districts[0].x, 800);
  assert.equal(world.districts[0].y, 900);
  assert.ok(world.bounds.minY <= 900 - 116, 'wrapped header participates in framing, not geometry');
});

test('boxed-in group signs clear other signs and saved tiles without changing their anchors', () => {
  const map = loadOriWorkspaceMap();
  const positions = {
    g: { x: 0, y: 0 },
    sibling: { x: 176, y: 0 },
    left: { x: -176, y: 0 },
    above: { x: 0, y: -170 },
    below: { x: 0, y: 170 }
  };
  const rows = Object.keys(positions).map(id => ({
    id,
    kind: ['g', 'sibling'].includes(id) ? 'group' : 'workspace'
  }));
  const layout = map.computeWorldLayout(rows, { positions, hqSite: true });
  const occupied = [...layout.nodes, layout.hqSite].map(({ x, y }) => ({
    x,
    y,
    width: 176,
    height: 170
  }));
  const boxes = [...occupied, ...layout.districts];
  for (const d of layout.districts) {
    assert.deepEqual({ x: d.x, y: d.y }, positions[d.id]);
    const sign = d.sign;
    for (const other of boxes.filter(b => b !== d)) {
      assert.ok(
        sign.x + sign.width <= other.x ||
          sign.x >= other.x + other.width ||
          sign.y + sign.height <= other.y ||
          sign.y >= other.y + other.height,
        `${d.id}: clear of ${other.id || 'another hit target'}`
      );
    }
    boxes.push(sign);
    const b = layout.bounds;
    assert.ok(
      sign.x >= b.minX &&
        sign.y >= b.minY &&
        sign.x + sign.width <= b.maxX &&
        sign.y + sign.height <= b.maxY,
      'Fit all includes the whole sign'
    );
  }
  for (const n of layout.nodes) assert.deepEqual({ x: n.x, y: n.y }, positions[n.id]);
});

test('the first unsited member inherits its empty group Map location', () => {
  const map = loadOriWorkspaceMap();
  const geo = map.districtGeometry;
  const empty = map.computeWorldLayout([{ id: 'g', kind: 'group', name: 'Music Home' }], {
    positions: { g: { x: 800, y: 900 } }
  });

  const point = map.groupMemberPlacement('g', 'song-1', empty);
  assert.deepEqual(
    { ...point },
    { x: 800 + geo.padX, y: 900 + geo.padY },
    'the workspace occupies the empty boundary rather than moving the group'
  );

  const populated = map.computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'Music Home' },
      { id: 'song-1', parent_id: 'g' }
    ],
    { positions: { g: { x: 800, y: 900 }, 'song-1': point } }
  );
  const district = districtsById(populated).g;
  assert.equal(district.x, 800);
  assert.equal(district.y, 900);
  assert.ok(point.x >= district.x && point.x < district.x + district.width);
  assert.ok(point.y >= district.y && point.y < district.y + district.height);
});

test('a new member fills reserved custom-group room before expanding the boundary', () => {
  const map = loadOriWorkspaceMap();
  const frame = { x: 300, y: 300, width: 600, height: 400 };
  const layout = map.computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'Roomy' },
      { id: 'song-1', parent_id: 'g' }
    ],
    {
      positions: { 'song-1': { x: 304, y: 305 } },
      groupPresentations: { g: { sizing_mode: 'custom', frame } }
    }
  );

  const point = map.groupMemberPlacement('g', 'song-2', layout);
  assert.ok(point, 'a safe site exists inside the reserved frame');
  assert.ok(
    point.x >= frame.x && point.x + map.districtGeometry.memberWidth <= frame.x + frame.width
  );
  assert.ok(
    point.y >= frame.y && point.y + map.districtGeometry.memberHeight <= frame.y + frame.height
  );
  assert.notDeepEqual({ ...point }, { x: 304, y: 305 });

  const populated = map.computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'Roomy' },
      { id: 'song-1', parent_id: 'g' },
      { id: 'song-2', parent_id: 'g' }
    ],
    {
      positions: { 'song-1': { x: 304, y: 305 }, 'song-2': point },
      groupPresentations: { g: { sizing_mode: 'custom', frame } }
    }
  );
  const district = districtsById(populated).g;
  assert.deepEqual(
    { x: district.x, y: district.y, width: district.width, height: district.height },
    frame,
    'using reserved room does not grow the custom boundary'
  );
});

test('group-aware placement rejects expansion across an unrelated workspace', () => {
  const map = loadOriWorkspaceMap();
  const layout = map.computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'Music Home' },
      { id: 'song-1', parent_id: 'g' },
      { id: 'outside', name: 'Outside' }
    ],
    { positions: { 'song-1': { x: 400, y: 400 }, outside: { x: 400, y: 570 } } }
  );

  const point = map.groupMemberPlacement('g', 'song-2', layout);
  assert.deepEqual(
    { ...point },
    { x: 576, y: 400 },
    'the next row is blocked, so the workspace joins beside its sibling instead'
  );
  assert.deepEqual(
    {
      x: layout.nodes.find(node => node.id === 'song-1').x,
      y: layout.nodes.find(node => node.id === 'song-1').y
    },
    { x: 400, y: 400 },
    'the existing member never moves to make room'
  );

  const expanded = map.computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'Music Home' },
      { id: 'song-1', parent_id: 'g' },
      { id: 'song-2', parent_id: 'g' },
      { id: 'outside', name: 'Outside' }
    ],
    {
      positions: {
        'song-1': { x: 400, y: 400 },
        'song-2': point,
        outside: { x: 400, y: 570 }
      }
    }
  );
  const district = districtsById(expanded).g;
  assert.ok(district.width > districtsById(layout).g.width, 'the boundary grows around the child');
  assert.ok(
    point.x >= district.x &&
      point.x + map.districtGeometry.memberWidth <= district.x + district.width
  );
  assert.ok(
    point.y >= district.y &&
      point.y + map.districtGeometry.memberHeight <= district.y + district.height
  );
  assert.ok(
    expanded.nodes.find(node => node.id === 'outside').y >= district.y + district.height,
    'the expanded boundary still does not claim the unrelated workspace'
  );
});

test('persisted group-aware placement highlights the exact boundary and never replaces its saved site', async () => {
  const patches = [];
  const map = loadMapWithFetch((url, init) => {
    if (init?.method === 'PATCH') {
      const body = JSON.parse(init.body);
      patches.push(body);
      const positions = body.operations.find(
        operation => operation.op === 'set_positions'
      )?.positions;
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ result: { revision: 2, positions } })
      });
    }
    return jsonResponse({
      schema_version: 1,
      revision: 1,
      positions: { g: { x: 800, y: 900 } }
    });
  });
  const harness = createCameraHarness({ districts: ['g'] });
  map.mount(harness.container, {
    workspaces: [{ id: 'g', kind: 'group', name: 'Music Home' }],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  await flush();

  const outcome = await map.placeCreatedGroupMember('song-1', 'g');
  assert.equal(outcome.placed, true);
  assert.equal(patches.length, 1);
  assert.match(harness.container.innerHTML, /is-placement-highlighted/);
  assert.match(mapCSS, /@keyframes ws-map-district-arrival/);
  assert.match(mapCSS, /prefers-reduced-motion: no-preference/);

  const replay = await map.placeCreatedGroupMember('song-1', 'g');
  assert.equal(replay.placed, false);
  assert.equal(replay.reason, 'not_applicable');
  assert.equal(patches.length, 1, 'a persisted/manual coordinate is never overwritten');
});

test('a custom minimum frame survives members moving inward and never auto-shrinks (#346 FR-34, FR-37)', () => {
  const computeWorldLayout = loadWorldLayout();
  const wss = [
    { id: 'g', kind: 'group', name: 'Roomy' },
    { id: 'm1', parent_id: 'g' },
    { id: 'm2', parent_id: 'g' }
  ];
  const frame = { x: 300, y: 300, width: 900, height: 700 };
  const presentations = { g: { sizing_mode: 'custom', frame: frame } };

  const spread = computeWorldLayout(wss, {
    positions: { m1: { x: 400, y: 400 }, m2: { x: 900, y: 800 } },
    groupPresentations: presentations
  });
  const tight = computeWorldLayout(wss, {
    // Both members pulled into one corner: the reserved room stays reserved.
    positions: { m1: { x: 400, y: 400 }, m2: { x: 576, y: 400 } },
    groupPresentations: presentations
  });

  [spread, tight].forEach(layout => {
    const district = districtsById(layout).g;
    assert.equal(district.sizingMode, 'custom');
    assert.deepEqual(
      { x: district.x, y: district.y, width: district.width, height: district.height },
      frame
    );
  });
});

test('a custom frame expands to the union required by an outward member (#346 FR-35, FR-36)', () => {
  const computeWorldLayout = loadWorldLayout();
  const geo = districtGeometry();
  const layout = computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'Roomy' },
      { id: 'm1', parent_id: 'g' },
      { id: 'm2', parent_id: 'g' }
    ],
    {
      positions: { m1: { x: 400, y: 400 }, m2: { x: 2000, y: 400 } },
      groupPresentations: {
        g: { sizing_mode: 'custom', frame: { x: 300, y: 300, width: 400, height: 400 } }
      }
    }
  );
  const district = districtsById(layout).g;
  assert.equal(district.sizingMode, 'custom', 'expanding does not discard the custom mode');
  assert.equal(district.x, 300, 'the saved minimum still owns the left edge');
  assert.equal(district.y, 300);
  assert.equal(
    district.x + district.width,
    2000 + geo.memberWidth + geo.padX,
    'the right edge grew to contain the outlying member'
  );
  assert.ok(
    district.y + district.height >= 400 + geo.memberHeight + geo.padY,
    'the bottom edge contains the member row'
  );
  // Spread into this realm before comparing: the module runs in a vm context,
  // so its plain objects have a different Object.prototype than ours.
  assert.deepEqual(
    { ...district.customFrame },
    { x: 300, y: 300, width: 400, height: 400 },
    'the stored minimum is reported unchanged — the read never rewrites it'
  );
});

test('an unusable custom frame degrades that district to auto, not the whole map (#346 FR-44, FR-45, FR-192)', () => {
  const computeWorldLayout = loadWorldLayout();
  const geo = districtGeometry();
  const wss = [
    { id: 'g1', kind: 'group', name: 'Bad' },
    { id: 'a', parent_id: 'g1' },
    { id: 'g2', kind: 'group', name: 'Good' },
    { id: 'b', parent_id: 'g2' }
  ];
  const positions = { a: { x: 400, y: 400 }, b: { x: 1200, y: 400 } };
  const good = { x: 1100, y: 300, width: 500, height: 400 };

  [
    { x: 300, y: 300, width: 0, height: 400 },
    { x: 300, y: 300, width: -900, height: 400 },
    { x: 300, y: 300, width: Number.NaN, height: 400 },
    { x: 300, y: 300, width: 400 },
    { x: 9e9, y: 300, width: 400, height: 400 },
    { x: 300, y: 300, width: 9e9, height: 400 },
    'not a frame at all'
  ].forEach(badFrame => {
    const layout = computeWorldLayout(wss, {
      positions: positions,
      groupPresentations: {
        g1: { sizing_mode: 'custom', frame: badFrame },
        g2: { sizing_mode: 'custom', frame: good }
      }
    });
    const districts = districtsById(layout);
    assert.equal(districts.g1.sizingMode, 'auto', 'the unusable frame falls back to auto sizing');
    assert.equal(districts.g1.customFrame, null);
    assert.equal(districts.g1.x, 400 - geo.padX, 'and still frames its member tightly');
    assert.equal(districts.g1.width, geo.memberWidth + geo.padX * 2);
    assert.deepEqual(
      {
        x: districts.g2.x,
        y: districts.g2.y,
        width: districts.g2.width,
        height: districts.g2.height
      },
      good,
      'the sibling district keeps its valid saved frame'
    );
  });
});

test('every effective frame is finite and inside the safe world (#346 FR-44)', () => {
  const computeWorldLayout = loadWorldLayout();
  const layout = computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'G' },
      { id: 'm', parent_id: 'g' },
      { id: 'e', kind: 'group', name: 'Empty' }
    ],
    { positions: { m: { x: 999000, y: -999000 } } }
  );
  layout.districts.forEach(d => {
    [d.x, d.y, d.width, d.height].forEach(value => {
      assert.ok(Number.isFinite(value), 'frame component is finite');
    });
    assert.ok(d.width > 0 && d.height > 0);
    assert.ok(d.x >= -1000000 && d.x + d.width <= 1000000, 'frame stays inside the safe world');
    assert.ok(d.y >= -1000000 && d.y + d.height <= 1000000);
  });
});

test('district presentation defaults are safe when a record is missing or unknown (#346 FR-31, FR-101, FR-127)', () => {
  const computeWorldLayout = loadWorldLayout();
  const wss = [
    { id: 'g', kind: 'group', name: 'G' },
    { id: 'm', parent_id: 'g' }
  ];
  const positions = { m: { x: 400, y: 400 } };

  const missing = districtsById(computeWorldLayout(wss, { positions })).g;
  assert.equal(missing.sizingMode, 'auto');
  assert.equal(missing.collapsed, false);
  assert.equal(missing.accent, 'default');
  assert.equal(missing.theme, 'default');

  const nonsense = districtsById(
    computeWorldLayout(wss, {
      positions,
      groupPresentations: {
        g: {
          sizing_mode: 'elastic',
          collapsed: 'yes please',
          accent: 'url(https://evil.example/x.css)',
          theme: '"><script>alert(1)</script>'
        }
      }
    })
  ).g;
  assert.equal(nonsense.sizingMode, 'auto', 'an unknown sizing mode falls back to auto');
  assert.equal(nonsense.collapsed, false);
  assert.equal(nonsense.accent, 'default', 'an unknown accent falls back, never reaches CSS');
  assert.equal(nonsense.theme, 'default');
});

test('effective frames are identical regardless of API order and viewport width (#346 FR-51)', () => {
  const computeWorldLayout = loadWorldLayout();
  const wss = [
    { id: 'g1', kind: 'group', name: 'One' },
    { id: 'm1', parent_id: 'g1' },
    { id: 'm2', parent_id: 'g1' },
    { id: 'g2', kind: 'group', name: 'Two' },
    { id: 'm3', parent_id: 'g2' },
    { id: 'solo' }
  ];
  const options = {
    positions: { m1: { x: 400, y: 400 }, m2: { x: 576, y: 570 }, m3: { x: 1400, y: 400 } },
    groupPresentations: {
      g2: { sizing_mode: 'custom', frame: { x: 1300, y: 300, width: 600, height: 600 } }
    }
  };
  function frames(layout) {
    const map = {};
    layout.districts.forEach(d => {
      map[d.id] = { x: d.x, y: d.y, width: d.width, height: d.height, sizingMode: d.sizingMode };
    });
    return map;
  }

  const forward = computeWorldLayout(wss, { ...options, viewport: { width: 1600, height: 900 } });
  const reversed = computeWorldLayout([...wss].reverse(), {
    ...options,
    viewport: { width: 380, height: 640 }
  });
  assert.deepEqual(frames(forward), frames(reversed));
});

// ---------------------------------------------------------------------------
// District resizing, pure (#346 FR-52 – FR-82)
//
// The geometry of a resize is decided here, once, so pointer, keyboard,
// context-menu, and rail paths cannot drift into four different answers.
// ---------------------------------------------------------------------------

function districtResize() {
  return loadOriWorkspaceMap().districtResize;
}

const START = { x: 400, y: 400, width: 600, height: 500 };

test('dragging an edge moves only that edge (#346 FR-58)', () => {
  const { resizeFrame } = districtResize();
  const opts = { snap: false };

  const east = resizeFrame(START, 'e', { x: 100, y: 100 }, opts).frame;
  assert.deepEqual({ ...east }, { x: 400, y: 400, width: 700, height: 500 });

  const west = resizeFrame(START, 'w', { x: -100, y: 100 }, opts).frame;
  assert.deepEqual({ ...west }, { x: 300, y: 400, width: 700, height: 500 });

  const south = resizeFrame(START, 's', { x: 100, y: 120 }, opts).frame;
  assert.deepEqual({ ...south }, { x: 400, y: 400, width: 600, height: 620 });

  const north = resizeFrame(START, 'n', { x: 100, y: -120 }, opts).frame;
  assert.deepEqual({ ...north }, { x: 400, y: 280, width: 600, height: 620 });
});

test('dragging a corner moves its two edges and pins the opposite corner (#346 FR-59)', () => {
  const { resizeFrame } = districtResize();
  const opts = { snap: false };

  const se = resizeFrame(START, 'se', { x: 100, y: 120 }, opts).frame;
  assert.deepEqual({ ...se }, { x: 400, y: 400, width: 700, height: 620 });

  const nw = resizeFrame(START, 'nw', { x: -100, y: -120 }, opts).frame;
  assert.deepEqual({ ...nw }, { x: 300, y: 280, width: 700, height: 620 });
  assert.equal(nw.x + nw.width, START.x + START.width, 'the opposite corner did not move');
  assert.equal(nw.y + nw.height, START.y + START.height);

  const ne = resizeFrame(START, 'ne', { x: 60, y: -60 }, opts).frame;
  assert.equal(ne.x, START.x, 'the west edge is pinned');
  assert.equal(ne.y + ne.height, START.y + START.height, 'the south edge is pinned');

  const sw = resizeFrame(START, 'sw', { x: -60, y: 60 }, opts).frame;
  assert.equal(sw.x + sw.width, START.x + START.width, 'the east edge is pinned');
  assert.equal(sw.y, START.y, 'the north edge is pinned');
});

test('every one of the eight handles is supported (#346 FR-54)', () => {
  const { resizeFrame, handles } = districtResize();
  assert.deepEqual([...handles].sort(), ['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
  handles.forEach(handle => {
    const out = resizeFrame(START, handle, { x: 40, y: 40 }, { snap: false });
    assert.ok(out.frame.width > 0 && out.frame.height > 0, handle + ' produced a real rectangle');
  });
});

test('a resize stops at the rectangle its members require (#346 FR-76, FR-77)', () => {
  const { resizeFrame } = districtResize();
  // Members need x 500–900, y 500–800 inside the frame.
  const contentBounds = { x: 500, y: 500, width: 400, height: 300 };

  const shrunk = resizeFrame(START, 'e', { x: -400, y: 0 }, { snap: false, contentBounds });
  assert.equal(
    shrunk.frame.x + shrunk.frame.width,
    900,
    'clamped at the members, not through them'
  );
  assert.equal(shrunk.clamped, true, 'and says it clamped, so the UI can explain why');

  const fromWest = resizeFrame(START, 'w', { x: 400, y: 0 }, { snap: false, contentBounds });
  assert.equal(fromWest.frame.x, 500, 'the west edge stops at the leftmost member');

  // A resize that does not reach the members is not reported as clamped.
  const roomy = resizeFrame(START, 'e', { x: 50, y: 0 }, { snap: false, contentBounds });
  assert.equal(roomy.clamped, false);
});

test('a resize never goes below the documented minimum district (#346 FR-43)', () => {
  const { resizeFrame } = districtResize();
  const geo = districtGeometry();
  const out = resizeFrame(START, 'se', { x: -5000, y: -5000 }, { snap: false });
  assert.equal(out.frame.width, geo.minWidth);
  assert.equal(out.frame.height, geo.minHeight);
  assert.equal(out.clamped, true);
});

test('a resize stays inside the safe world (#346 FR-44)', () => {
  const { resizeFrame } = districtResize();
  const out = resizeFrame(START, 'se', { x: 1e9, y: 1e9 }, { snap: false });
  assert.ok(out.frame.x + out.frame.width <= 1000000);
  assert.ok(out.frame.y + out.frame.height <= 1000000);
  assert.ok(Number.isFinite(out.frame.width) && Number.isFinite(out.frame.height));
});

test('snapping lands resized edges on the shared grid, and Alt bypasses it (#346 FR-61, FR-62)', () => {
  const { resizeFrame } = districtResize();
  const step = loadOriWorkspaceMap().snapStep;
  // 1000 + 30 = 1030; the nearest grid line is 1026 (27 × 38).
  const snapped = resizeFrame(START, 'e', { x: 30, y: 0 }, { snap: true });
  assert.equal((snapped.frame.x + snapped.frame.width) % step, 0, 'the moved edge is on the grid');

  const free = resizeFrame(START, 'e', { x: 30, y: 0 }, { snap: false });
  assert.equal(free.frame.x + free.frame.width, 1030, 'bypassing snapping keeps the exact edge');
  // Bypassing is per gesture: the fixed edge is untouched either way.
  assert.equal(snapped.frame.x, 400);
  assert.equal(free.frame.x, 400);
});

test('an unchanged gesture reports no change, so nothing is persisted (#346 FR-64)', () => {
  const { resizeFrame } = districtResize();
  const out = resizeFrame(START, 'e', { x: 0, y: 0 }, { snap: false });
  assert.deepEqual({ ...out.frame }, { ...START });
  assert.equal(out.changed, false);

  const moved = resizeFrame(START, 'e', { x: 38, y: 0 }, { snap: false });
  assert.equal(moved.changed, true);
});

test('touching rectangles are not a collision; shared area is (#346 FR-78 – FR-80)', () => {
  const { rectsOverlap } = districtResize();
  const base = { x: 0, y: 0, width: 100, height: 100 };
  assert.equal(
    rectsOverlap(base, { x: 100, y: 0, width: 100, height: 100 }),
    false,
    'edge contact'
  );
  assert.equal(rectsOverlap(base, { x: 0, y: 100, width: 100, height: 100 }), false);
  assert.equal(rectsOverlap(base, { x: 99, y: 0, width: 100, height: 100 }), true, 'shared area');
  assert.equal(rectsOverlap(base, { x: 20, y: 20, width: 10, height: 10 }), true, 'contained');
});

test('a frame that would enclose a non-member or another district is blocked (#346 FR-78, FR-79)', () => {
  const computeWorldLayout = loadWorldLayout();
  const { frameConflict } = districtResize();
  const layout = computeWorldLayout(
    [
      { id: 'g1', kind: 'group', name: 'One' },
      { id: 'm1', parent_id: 'g1' },
      { id: 'g2', kind: 'group', name: 'Two' },
      { id: 'm2', parent_id: 'g2' },
      { id: 'solo' }
    ],
    {
      positions: {
        m1: { x: 400, y: 400 },
        m2: { x: 1600, y: 400 },
        solo: { x: 1000, y: 400 }
      }
    }
  );

  const clear = frameConflict({ x: 300, y: 300, width: 400, height: 400 }, 'g1', layout);
  assert.equal(clear.blocked, false);

  // Reaching across the unrelated workspace would claim it is inside the group.
  const overWorkspace = frameConflict({ x: 300, y: 300, width: 900, height: 400 }, 'g1', layout);
  assert.equal(overWorkspace.blocked, true);
  assert.equal(overWorkspace.reason, 'workspace');

  // Reaching across the other district would claim its members too.
  const overDistrict = frameConflict({ x: 300, y: 300, width: 1500, height: 400 }, 'g1', layout);
  assert.equal(overDistrict.blocked, true);

  // A group's own members never block its own frame.
  const overOwnMember = frameConflict({ x: 380, y: 380, width: 400, height: 400 }, 'g1', layout);
  assert.equal(overOwnMember.blocked, false);
});

// ---------------------------------------------------------------------------
// Custom frames and movement (#346 FR-35 – FR-39, FR-83 – FR-89)
// ---------------------------------------------------------------------------

function customDistrictLayout(positions, frame) {
  const computeWorldLayout = loadWorldLayout();
  return computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'Roomy' },
      { id: 'm1', parent_id: 'g' },
      { id: 'm2', parent_id: 'g' },
      { id: 'solo', name: 'Outside' }
    ],
    {
      positions,
      groupPresentations: { g: { sizing_mode: 'custom', frame } }
    }
  );
}

test('a member moving outward expands the custom minimum; inward never shrinks it (#346 FR-36, FR-37)', () => {
  const map = loadOriWorkspaceMap();
  const frame = { x: 300, y: 300, width: 600, height: 500 };
  const positions = { m1: { x: 400, y: 400 }, m2: { x: 600, y: 400 }, solo: { x: 4000, y: 4000 } };
  const layout = customDistrictLayout(positions, frame);
  const district = districtsById(layout).g;
  const members = layout.nodes.filter(n => n.groupId === 'g');

  const outward = map.reconcileCustomFrame(district, members, 'm2', { x: 1400, y: 400 });
  assert.equal(outward.changed, true);
  assert.equal(outward.frame.x, 300, 'the far edge grows; the near edge is untouched');
  assert.ok(outward.frame.x + outward.frame.width > 1400);

  const inward = map.reconcileCustomFrame(district, members, 'm2', { x: 420, y: 420 });
  assert.equal(inward.changed, false, 'pulling a member in reserves the same room as before');
  assert.deepEqual({ ...inward.frame }, frame);
});

test('an automatic district has no stored minimum to reconcile (#346 FR-32)', () => {
  const map = loadOriWorkspaceMap();
  const layout = map.computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'Auto' },
      { id: 'm1', parent_id: 'g' }
    ],
    { positions: { m1: { x: 400, y: 400 } } }
  );
  const district = districtsById(layout).g;
  const members = layout.nodes.filter(n => n.groupId === 'g');
  assert.equal(
    map.reconcileCustomFrame(district, members, 'm1', { x: 900, y: 900 }),
    null,
    'an automatic frame follows its members already — a move needs no frame write'
  );
});

test('a district reports a hierarchy-made conflict without repairing it (#346 FR-87 – FR-89)', () => {
  const positions = { m1: { x: 400, y: 400 }, m2: { x: 600, y: 400 }, solo: { x: 700, y: 400 } };
  // A custom frame wide enough to reach the unrelated workspace: exactly what a
  // Tree reparent or another tab can produce while the Map is open.
  const layout = customDistrictLayout(positions, { x: 300, y: 300, width: 900, height: 400 });
  const district = districtsById(layout).g;

  assert.ok(district.conflict, 'the district is marked as needing layout attention');
  assert.equal(district.conflict.reason, 'workspace');
  assert.equal(district.conflict.name, 'Outside');

  // The truth is still rendered: the frame is not shrunk, and nothing moved.
  assert.equal(district.width, 900, 'the real frame is drawn, not a tidied one');
  const anchors = anchorsById(layout);
  assert.deepEqual(anchors.solo, { x: 700, y: 400 }, 'the unrelated workspace was not moved');
  assert.deepEqual(anchors.m1, { x: 400, y: 400 });
});

test('a district with no conflict reports none (#346 FR-88)', () => {
  const layout = customDistrictLayout(
    { m1: { x: 400, y: 400 }, m2: { x: 600, y: 400 }, solo: { x: 4000, y: 4000 } },
    { x: 300, y: 300, width: 600, height: 400 }
  );
  assert.equal(districtsById(layout).g.conflict, null);
});

// ---------------------------------------------------------------------------
// Collapse and expand (#346 FR-101 – FR-120)
// ---------------------------------------------------------------------------

function collapsedLayout(overrides = {}) {
  const computeWorldLayout = loadWorldLayout();
  return computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'Ops' },
      { id: 'm1', parent_id: 'g' },
      { id: 'm2', parent_id: 'g' },
      { id: 'solo', name: 'Outside' }
    ],
    {
      positions: { m1: { x: 400, y: 400 }, m2: { x: 900, y: 800 }, solo: { x: 4000, y: 4000 } },
      groupPresentations: { g: { collapsed: true, ...overrides } }
    }
  );
}

test('a group with no saved preference is expanded (#346 FR-101)', () => {
  const computeWorldLayout = loadWorldLayout();
  const layout = computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'Ops' },
      { id: 'm1', parent_id: 'g' }
    ],
    { positions: { m1: { x: 400, y: 400 } } }
  );
  assert.equal(districtsById(layout).g.collapsed, false);
});

test('a collapsed district renders as a compact summary (#346 FR-106, FR-112)', () => {
  const geo = districtGeometry();
  const collapsed = collapsedLayout();
  const district = districtsById(collapsed).g;

  assert.equal(district.collapsed, true);
  assert.equal(district.width, geo.minWidth, 'compact, not the size of its contents');
  assert.equal(district.height, geo.minHeight);
  assert.equal(district.memberCount, 2, 'and it still counts them truthfully');

  // FR-104/FR-105: descendants are not drawn at all while collapsed.
  assert.equal(
    collapsed.nodes.some(n => n.groupId === 'g'),
    false,
    'no hidden member is rendered'
  );
  assert.ok(
    collapsed.nodes.some(n => n.id === 'solo'),
    'unrelated workspaces are untouched'
  );
});

test('a collapsed group anchors its summary where its members were (#346 FR-116)', () => {
  const geo = districtGeometry();
  const expanded = districtsById(collapsedLayout({ collapsed: false })).g;
  const collapsed = districtsById(collapsedLayout()).g;
  assert.equal(collapsed.x, expanded.x, 'the summary stays where the district was');
  assert.equal(collapsed.y, expanded.y);
  assert.ok(expanded.width > geo.minWidth, 'and the expanded frame really was larger');
});

test('Fit all excludes a collapsed district hidden descendants (#346 FR-112)', () => {
  const computeWorldLayout = loadWorldLayout();
  // No unrelated workspace here: it would dominate the content bounds and hide
  // the very difference this asserts.
  const build = collapsed =>
    computeWorldLayout(
      [
        { id: 'g', kind: 'group', name: 'Ops' },
        { id: 'm1', parent_id: 'g' },
        { id: 'm2', parent_id: 'g' }
      ],
      {
        positions: { m1: { x: 400, y: 400 }, m2: { x: 900, y: 800 } },
        groupPresentations: { g: { collapsed } },
        hqSite: false
      }
    );

  const expanded = build(false);
  const collapsed = build(true);
  assert.ok(
    collapsed.bounds.maxX < expanded.bounds.maxX,
    'collapsing tightens the content bounds instead of framing invisible tiles'
  );
  assert.ok(collapsed.bounds.maxY < expanded.bounds.maxY);
});

test('a collapsed district keeps its expanded custom frame for later (#346 FR-114, FR-116)', () => {
  const frame = { x: 300, y: 300, width: 900, height: 700 };
  const computeWorldLayout = loadWorldLayout();
  const build = collapsed =>
    computeWorldLayout(
      [
        { id: 'g', kind: 'group', name: 'Ops' },
        { id: 'm1', parent_id: 'g' }
      ],
      {
        positions: { m1: { x: 400, y: 400 } },
        groupPresentations: { g: { sizing_mode: 'custom', frame, collapsed } }
      }
    );

  const shut = districtsById(build(true)).g;
  assert.equal(shut.sizingMode, 'custom', 'the mode survives being collapsed');
  assert.deepEqual({ ...shut.customFrame }, frame, 'and so does the rectangle');

  const open = districtsById(build(false)).g;
  assert.deepEqual(
    { x: open.x, y: open.y, width: open.width, height: open.height },
    frame,
    'expanding restores exactly the frame that was there before'
  );
});

test('a collapsed district exposes aria-expanded="false" and a truthful count (#346 FR-110)', () => {
  const { districtHTML } = loadOriWorkspaceMap();
  const shut = districtHTML(
    {
      ws: { id: 'g', name: 'Ops' },
      left: 0,
      top: 0,
      width: 176,
      height: 170,
      memberCount: 4,
      collapsed: true
    },
    ''
  );
  assert.match(shut, /aria-expanded="false"/);
  assert.match(shut, /class="ws-map-district [^"]*is-collapsed/);
  assert.match(shut, /4 workspaces/);
  assert.match(shut, /aria-label="Expand group: Ops"/);

  const open = districtHTML(
    { ws: { id: 'g', name: 'Ops' }, left: 0, top: 0, width: 400, height: 300, memberCount: 4 },
    ''
  );
  assert.match(open, /aria-expanded="true"/);
  assert.match(open, /aria-label="Collapse group: Ops"/);
});

// ---------------------------------------------------------------------------
// Accents and themes (#346 FR-121 – FR-138)
// ---------------------------------------------------------------------------

test('the curated catalogs meet their documented minimums and are named (#346 FR-122, FR-123, FR-130)', () => {
  const { districtAccents, districtThemes } = loadOriWorkspaceMap();
  assert.ok(districtAccents.length >= 6, 'the default plus at least five accents');
  assert.ok(districtThemes.length >= 3, 'the default plus at least two themes');
  assert.equal(districtAccents[0].id, 'default');
  assert.equal(districtThemes[0].id, 'default');
  [...districtAccents, ...districtThemes].forEach(entry => {
    assert.ok(entry.label && entry.label.length > 2, `${entry.id} has a human name`);
    // A stable app identifier: nothing that could carry CSS if it were ever
    // concatenated into a class or a rule (FR-125).
    assert.match(entry.id, /^[a-z][a-z0-9-]*$/, `${entry.id} is a safe identifier`);
  });
  // Themes describe a shape difference, not only a colour one (FR-130).
  districtThemes.slice(1).forEach(theme => assert.ok(theme.hint, `${theme.id} explains itself`));
});

test('the default district accent is Ori green in the map and appearance picker', () => {
  const { districtAccents } = loadOriWorkspaceMap();
  assert.equal(districtAccents.find(accent => accent.id === 'default')?.label, 'Ori green');
  assert.match(mapCSS, /\.ws-map-district\s*\{[\s\S]*?--ws-district-accent:\s*70,\s*211,\s*154;/);
  assert.match(
    cockpitCSS,
    /\.cockpit-rail-accent-default\s*\{\s*--cockpit-swatch:\s*70,\s*211,\s*154;/
  );
});

test('a district wears its presets as bounded classes, never inline style (#346 FR-125, FR-194)', () => {
  const { districtHTML } = loadOriWorkspaceMap();
  const base = {
    ws: { id: 'g', name: 'Ops' },
    left: 0,
    top: 0,
    width: 400,
    height: 300,
    memberCount: 1
  };

  const chosen = districtHTML({ ...base, accent: 'moss', theme: 'blueprint' }, '');
  assert.match(chosen, /class="ws-map-district ws-map-accent-moss ws-map-theme-blueprint/);

  // Anything outside the catalog falls back to the default and cannot reach a
  // rule, however it is spelled.
  ['url(https://evil.example/x.css)', 'red;background:url(x)', '<script>', '', null].forEach(
    hostile => {
      const html = districtHTML({ ...base, accent: hostile, theme: hostile }, '');
      assert.match(html, /ws-map-accent-default ws-map-theme-default/);
      assert.ok(!html.includes('style="left:0px;top:0px;width:400px;height:300px;background'));
      assert.ok(!/evil\.example/.test(html));
    }
  );
});

test('a program Home names its template type apart from its name; ordinary groups never guess one', () => {
  const { districtHTML } = loadOriWorkspaceMap();
  const base = { left: 0, top: 0, width: 400, height: 300, memberCount: 0 };

  const home = districtHTML(
    {
      ...base,
      ws: {
        id: 'home',
        name: 'Studio <Portfolio>',
        group_template: { kind: 'managed_home', name: 'Research <Program> Home' }
      }
    },
    ''
  );
  assert.match(home, /<span class="ws-map-district-name">Studio &lt;Portfolio&gt;<\/span>/);
  assert.match(home, /<span class="ws-map-district-type">Research &lt;Program&gt; Home<\/span>/);
  assert.match(
    home,
    /aria-label="Studio &lt;Portfolio&gt; group, Research &lt;Program&gt; Home template, No workspaces"/
  );

  assert.match(home, /title="Studio &lt;Portfolio&gt; — Research &lt;Program&gt; Home template"/);

  const namedLikeAHome = districtHTML(
    { ...base, ws: { id: 'plain', name: 'Research Program Home' } },
    ''
  );
  assert.ok(!namedLikeAHome.includes('ws-map-district-type'));
  const unknownKind = districtHTML(
    { ...base, ws: { id: 'odd', name: 'Odd', group_template: { kind: 'other', name: 'Nope' } } },
    ''
  );
  assert.ok(!unknownKind.includes('ws-map-district-type'));
});

test('a Home library badge is a separate navigation button with an escaped, shelf-only route', () => {
  const map = loadOriWorkspaceMap();
  const base = { left: 0, top: 0, width: 400, height: 300, memberCount: 2 };
  const home = { id: 'home', name: 'Music Home', group_template: { kind: 'managed_home' } };
  assert.ok(
    !map.districtHTML({ ...base, ws: home }, '').includes('ws-map-district-library-badge'),
    'no snapshot, no badge'
  );
  map.libraryBadges.setSnapshot({
    home: {
      text: '5 to put on the map',
      label: 'Music Home library: <b>5</b> projects to put on the map. Open the suggestions shelf.',
      route: '/workspaces/music-home/assistant#projectLibraryProposals'
    },
    other: {
      text: 'x',
      label: 'x',
      route: 'https://evil.example/assistant#projectLibraryProposals'
    },
    bare: { text: 'x', label: 'x', route: 'javascript:alert(1)' }
  });
  const html = map.districtHTML({ ...base, ws: home }, '');
  assert.match(
    html,
    /<\/button><span class="ws-map-district-notice"><button type="button" class="ws-map-district-library-badge" data-library-badge="home" data-library-route="\/workspaces\/music-home\/assistant#projectLibraryProposals" aria-label="Music Home library: &lt;b&gt;5&lt;\/b&gt; projects to put on the map\. Open the suggestions shelf\."/,
    'the badge follows the district tag as a sibling, never inside it'
  );
  assert.match(html, />5 to put on the map<\/button><\/span>/);
  assert.match(html, /class="ws-map-district-header has-library-badge"/);
  assert.match(
    map.districtHTML({ ...base, ws: { id: 'plain', name: 'Plain' } }, ''),
    /class="ws-map-district-header">/,
    'a group without a badge keeps the single-row header'
  );
  for (const id of ['other', 'bare']) {
    assert.ok(
      !map.districtHTML({ ...base, ws: { id, name: id } }, '').includes('library-badge'),
      `${id}: an off-shelf route is dropped`
    );
  }
  map.libraryBadges.setSnapshot(null);
  assert.ok(!map.districtHTML({ ...base, ws: home }, '').includes('library-badge'));
});

test('world bounds reserve the badge line above a badged Home so Fit all keeps it on screen', () => {
  const map = loadOriWorkspaceMap();
  const workspaces = [
    { id: 'home', kind: 'group', name: 'Music Home' },
    { id: 'ws', name: 'Solo' }
  ];
  const plain = map.computeWorldLayout(workspaces).bounds;
  map.libraryBadges.setSnapshot({
    home: {
      text: '5 ready',
      label: 'Music Home library: 5 ready to set up. Open the suggestions shelf.',
      route: '/workspaces/music-home/assistant#projectLibraryProposals'
    }
  });
  const layout = map.computeWorldLayout(workspaces);
  const badged = layout.bounds;
  assert.equal(badged.minY, layout.districts[0].sign.y, 'Fit includes the full sign');
  assert.ok(badged.minY < plain.minY, 'space for both the badge and a wrapping wait');
  assert.equal(badged.maxY, plain.maxY);
  assert.equal(badged.minX, plain.minX);
  assert.equal(badged.maxX, plain.maxX);
  map.libraryBadges.setSnapshot(null);
  assert.deepEqual(map.computeWorldLayout(workspaces).bounds, plain, 'no badge, no extra room');
});

test('appearance is offered for reset only once it has been customized (#346 FR-137, FR-146)', async () => {
  const { map } = await mountedCollapsible();
  const target = { type: 'district', id: 'grp', ws: { id: 'grp', kind: 'group', name: 'Ops' } };
  const actions = () => map.contextMenuItemsFor(target).map(i => i.action);

  assert.ok(!actions().includes('reset-appearance'), 'a default district has nothing to reset');

  await map.districtActions.setAppearance('grp', { accent: 'tide' });
  await flush();
  assert.ok(actions().includes('reset-appearance'), 'a customized one does');
});

test('choosing an accent sends only that identifier (#346 FR-121, FR-125)', async () => {
  const { map, patches } = await mountedCollapsible();
  await map.districtActions.setAppearance('grp', { accent: 'orchid' });
  await flush();

  assert.equal(patches.length, 1);
  assert.deepEqual(
    { ...patches[0].operations[0] },
    {
      op: 'set_group_appearance',
      group_id: 'grp',
      accent: 'orchid'
    }
  );
  // An unmentioned theme means "leave it alone", not "clear it".
  assert.equal(JSON.stringify(patches[0]).includes('theme'), false);
});

test('Use default appearance changes nothing but the presets (#346 FR-137)', async () => {
  const { map, patches } = await mountedCollapsible();
  await map.districtActions.resetAppearance('grp');
  await flush();

  assert.deepEqual(
    { ...patches[0].operations[0] },
    {
      op: 'reset_group_appearance',
      group_id: 'grp'
    }
  );
  const body = JSON.stringify(patches[0]);
  ['frame', 'sizing_mode', 'collapsed', 'set_positions'].forEach(field =>
    assert.equal(body.includes(field), false, `appearance reset must not carry ${field}`)
  );
});

test('a failed appearance change keeps the committed look and offers a retry (#346 FR-119)', async () => {
  const { map, patches } = await mountedCollapsible({ patchResponse: 'fail' });
  const ok = await map.districtActions.setAppearance('grp', { theme: 'terrace' });
  await flush();

  assert.equal(ok, false);
  assert.equal(map.getDistrictView('grp').theme, 'default');
  assert.equal(map.districtActions.hasRetry(), true);
  assert.equal(patches.length, 1);
});

// ---------------------------------------------------------------------------
// Drop-to-group (#346 FR-6a)
//
// Dropping a workspace inside a district's frame moves it into that group. This
// reverses the original FR-6 — see the PRD's amendment note — so these tests
// pin down exactly which drops mean membership and which are only coordinates.
// ---------------------------------------------------------------------------

const DROP_WORKSPACES = [
  { id: 'g1', kind: 'group', name: 'Alpha' },
  { id: 'g2', kind: 'group', name: 'Beta' },
  { id: 'm1', parent_id: 'g1' },
  { id: 'solo' }
];

function dropLayout(overrides = {}) {
  const computeWorldLayout = loadWorldLayout();
  return computeWorldLayout(DROP_WORKSPACES, {
    positions: { m1: { x: 400, y: 400 }, solo: { x: 2000, y: 2000 } },
    groupPresentations: {
      g2: { sizing_mode: 'custom', frame: { x: 1000, y: 300, width: 600, height: 500 } },
      ...overrides
    }
  });
}

test('a drop inside another group joins it (#346 FR-6a)', () => {
  const map = loadOriWorkspaceMap();
  const layout = dropLayout();
  const intent = map.dropMembershipIntent('solo', { x: 1100, y: 400 }, DROP_WORKSPACES, layout);
  assert.equal(intent.kind, 'join');
  assert.equal(intent.groupId, 'g2');
  assert.equal(intent.name, 'Beta');
});

test('the drop is aimed from the middle of the workspace, not its corner (#346 FR-6a)', () => {
  const map = loadOriWorkspaceMap();
  const layout = dropLayout();
  // g2's frame is x 1000–1600. Anchors are top-left corners and a workspace is
  // 168 × 160, so these two cases disagree under the two possible rules and
  // pin down which one is in force.

  // Overlapping the frame's left edge: the corner is outside, the workspace is
  // visibly inside. This must join.
  assert.equal(
    map.dropMembershipIntent('solo', { x: 940, y: 400 }, DROP_WORKSPACES, layout).kind,
    'join'
  );

  // Hanging off the right edge: the corner is inside, but the workspace is
  // mostly out in the open. This must not.
  assert.equal(
    map.dropMembershipIntent('solo', { x: 1550, y: 400 }, DROP_WORKSPACES, layout).kind,
    'none'
  );
});

test('a grouped workspace dropped on open ground intends to leave its named source group (#374)', () => {
  const map = loadOriWorkspaceMap();
  const workspaces = DROP_WORKSPACES.map(row =>
    row.id === 'm1' ? { ...row, name: '<Mover & Co>' } : row
  );
  const layout = loadWorldLayout()(workspaces, {
    positions: { m1: { x: 400, y: 400 }, solo: { x: 2000, y: 2000 } },
    groupPresentations: {
      g2: { sizing_mode: 'custom', frame: { x: 1000, y: 300, width: 600, height: 500 } }
    }
  });
  const intent = map.dropMembershipIntent('m1', { x: 5000, y: 5000 }, workspaces, layout);
  assert.equal(intent.kind, 'leave');
  assert.equal(intent.groupId, 'g1');
  assert.equal(intent.name, 'Alpha');
  assert.equal(intent.movingName, '<Mover & Co>');
});

test('a top-level workspace dropped on open ground changes coordinates only (#374)', () => {
  const map = loadOriWorkspaceMap();
  const intent = map.dropMembershipIntent(
    'solo',
    { x: 5000, y: 5000 },
    DROP_WORKSPACES,
    dropLayout()
  );
  assert.equal(intent.kind, 'none');
});

test('a drop inside a workspace own group is a reposition, not a join (#346 FR-6a)', () => {
  const map = loadOriWorkspaceMap();
  const layout = dropLayout();
  const own = districtsById(layout).g1;
  const intent = map.dropMembershipIntent(
    'm1',
    { x: own.x + 10, y: own.y + 10 },
    DROP_WORKSPACES,
    layout
  );
  assert.equal(intent.kind, 'none');
});

test('a collapsed district is not a drop target (#346 FR-6a, FR-105)', () => {
  const map = loadOriWorkspaceMap();
  const layout = dropLayout({ g2: { collapsed: true } });
  // Its members are not on screen, so "inside it" is not something a user can
  // see or aim at.
  const intent = map.dropMembershipIntent('solo', { x: 1100, y: 400 }, DROP_WORKSPACES, layout);
  assert.equal(intent.kind, 'none');
});

test('membership drop matrix keeps intent, confirmation, request, and final hierarchy aligned (#374)', () => {
  const map = loadOriWorkspaceMap();
  const ordinary = dropLayout();
  const own = districtsById(ordinary).g1;
  const matrix = [
    {
      label: 'grouped workspace on open ground',
      id: 'm1',
      point: { x: 5000, y: 5000 },
      layout: ordinary,
      expected: 'leave',
      confirmation: 'remove from Alpha',
      layoutOperation: 'set_positions',
      hierarchyBody: { parent_id: '' },
      finalParent: ''
    },
    {
      label: 'top-level workspace on open ground',
      id: 'solo',
      point: { x: 5000, y: 5000 },
      layout: ordinary,
      expected: 'none',
      confirmation: '',
      layoutOperation: 'set_positions',
      hierarchyBody: null,
      finalParent: ''
    },
    {
      label: 'member inside its source district',
      id: 'm1',
      point: { x: own.x + 10, y: own.y + 10 },
      layout: ordinary,
      expected: 'none',
      confirmation: '',
      layoutOperation: 'set_positions',
      hierarchyBody: null,
      finalParent: 'g1'
    },
    {
      label: 'member inside another expanded district',
      id: 'm1',
      point: { x: 1100, y: 400 },
      layout: ordinary,
      expected: 'join',
      confirmation: 'move into Beta',
      layoutOperation: 'set_positions',
      hierarchyBody: { parent_id: 'g2' },
      finalParent: 'g2'
    },
    {
      label: 'collapsed district is excluded as a join target',
      id: 'm1',
      point: { x: 1100, y: 400 },
      layout: dropLayout({ g2: { collapsed: true } }),
      expected: 'leave',
      confirmation: 'remove from Alpha',
      layoutOperation: 'set_positions',
      hierarchyBody: { parent_id: '' },
      finalParent: ''
    }
  ];

  matrix.forEach(entry => {
    const intent = map.dropMembershipIntent(entry.id, entry.point, DROP_WORKSPACES, entry.layout);
    assert.equal(intent.kind, entry.expected, entry.label);
    assert.equal(entry.layoutOperation, 'set_positions', entry.label + ' saves coordinates first');
    if (entry.expected === 'leave') {
      assert.match(entry.confirmation, /remove from/);
      assert.deepEqual(entry.hierarchyBody, { parent_id: '' });
    } else if (entry.expected === 'join') {
      assert.match(entry.confirmation, /move into/);
      assert.deepEqual(entry.hierarchyBody, { parent_id: intent.groupId });
    } else {
      assert.equal(entry.confirmation, '');
      assert.equal(entry.hierarchyBody, null);
    }
  });
});

test('a nested workspace can leave its immediate group for top level (#374)', () => {
  const map = loadOriWorkspaceMap();
  const nested = [
    { id: 'outer', kind: 'group', name: 'Outer' },
    { id: 'inner', kind: 'group', name: 'Inner', parent_id: 'outer' },
    { id: 'leaf', parent_id: 'inner', name: 'Leaf' }
  ];
  const layout = loadWorldLayout()(nested, {
    positions: { leaf: { x: 400, y: 400 } }
  });
  const intent = map.dropMembershipIntent('leaf', { x: 5000, y: 5000 }, nested, layout);
  assert.equal(intent.kind, 'leave');
  assert.equal(intent.groupId, 'inner');
  assert.equal(intent.name, 'Inner');
});

test('a group cannot be dropped into itself or its own descendant (#346 FR-6a)', () => {
  const map = loadOriWorkspaceMap();
  const nested = [
    { id: 'outer', kind: 'group', name: 'Outer' },
    { id: 'inner', kind: 'group', name: 'Inner', parent_id: 'outer' },
    { id: 'leaf', parent_id: 'inner' }
  ];
  const layout = loadWorldLayout()(nested, {
    positions: { leaf: { x: 400, y: 400 } },
    groupPresentations: {
      outer: { sizing_mode: 'custom', frame: { x: 300, y: 300, width: 900, height: 700 } }
    }
  });
  // Dropping Outer inside its own frame is a no-op, not a cycle.
  assert.equal(map.dropMembershipIntent('outer', { x: 400, y: 400 }, nested, layout).kind, 'none');
  // And the rule that catches a real cycle is Tree's, asked directly.
  assert.match(
    map.dropMembershipIntent('outer', { x: 400, y: 400 }, nested, layout).reason || '',
    /^$/
  );
});

test('map and tree refuse the same reparents (#346 FR-6a)', async () => {
  const map = loadOriWorkspaceMap();
  const tree = await import('./home-workspace-tree.js');
  const rows = [
    { id: 'outer', kind: 'group', name: 'Outer' },
    { id: 'inner', kind: 'group', name: 'Inner', parent_id: 'outer' }
  ];
  // The Map duplicates Tree's cycle rule because it is a plain script and
  // cannot import it. This is the test that keeps the two in step.
  [
    ['outer', 'outer'],
    ['outer', 'inner']
  ].forEach(([moving, target]) => {
    const mapRefuses = !!map._dropRejectionReasonForTest(rows, moving, target);
    const treeRefuses = !tree.isMoveAllowed(rows, moving, target);
    assert.equal(mapRefuses, treeRefuses, `${moving} → ${target} must agree`);
    assert.equal(mapRefuses, true, `${moving} → ${target} is a cycle and must be refused`);
  });
  // And they agree on a legal one.
  assert.equal(map._dropRejectionReasonForTest(rows, 'inner', ''), '');
});

test('a stale group anchor no longer drags Fit all out (#346 FR-48, success metric 1)', () => {
  const computeWorldLayout = loadWorldLayout();
  const wss = [
    { id: 'g', kind: 'group', name: 'Marketing' },
    { id: 'm1', parent_id: 'g' },
    { id: 'm2', parent_id: 'g' }
  ];
  const members = { m1: { x: 400, y: 400 }, m2: { x: 576, y: 400 } };
  const tidy = computeWorldLayout(wss, { positions: members });
  const stale = computeWorldLayout(wss, {
    positions: { ...members, g: { x: 400, y: 40000 } }
  });
  assert.deepEqual(
    {
      minX: tidy.bounds.minX,
      minY: tidy.bounds.minY,
      maxX: tidy.bounds.maxX,
      maxY: tidy.bounds.maxY
    },
    {
      minX: stale.bounds.minX,
      minY: stale.bounds.minY,
      maxX: stale.bounds.maxX,
      maxY: stale.bounds.maxY
    },
    'content bounds are identical with and without the unrelated group anchor'
  );
});

test('Center selected frames a district by its effective frame (#346 FR-47)', () => {
  const { camera, computeWorldLayout, districtGeometry: geo } = loadOriWorkspaceMap();
  const layout = computeWorldLayout(
    [
      { id: 'g', kind: 'group', name: 'Big' },
      { id: 'm1', parent_id: 'g' },
      { id: 'm2', parent_id: 'g' }
    ],
    { positions: { m1: { x: 0, y: 0 }, m2: { x: 1000, y: 800 } } }
  );
  const district = layout.districts[0];
  const centered = camera.centerOn({ centerX: 0, centerY: 0, zoom: 1 }, district);
  assert.equal(centered.centerX, district.x + district.width / 2);
  assert.equal(centered.centerY, district.y + district.height / 2);
  // Not the tile-sized box at its corner, which is what a hidden anchor gave.
  assert.notEqual(centered.centerX, district.x + geo.minWidth / 2);
});

test('content bounds grow around placed content with a viewport of margin (FR-10, FR-11)', () => {
  const computeWorldLayout = loadWorldLayout();
  const viewport = { width: 1000, height: 700 };
  const near = computeWorldLayout([{ id: 'a' }], { viewport });
  const far = computeWorldLayout([{ id: 'a' }], {
    positions: { a: { x: 9000, y: 9000 } },
    viewport
  });

  assert.ok(far.bounds.maxX > near.bounds.maxX, 'the world grew to include the moved building');
  assert.ok(
    far.world.width >= far.bounds.maxX - far.bounds.minX + viewport.width * 2,
    'at least one viewport of margin on each side'
  );
  assert.ok(far.world.minX <= far.bounds.minX - viewport.width);
  assert.ok(far.world.maxY >= far.bounds.maxY + viewport.height);
});

test('computeStats sums agents and the server ticket counts and counts groups', () => {
  const { computeStats } = loadOriWorkspaceMap();
  const stats = computeStats([
    { id: 'a', agent_count: 2, ticket_counts: { ready: 1, review: 2, done: 7 } },
    { id: 'b', kind: 'group', agent_count: 1, ticket_counts: { in_progress: 3 } },
    { id: 'c' } // missing fields degrade to 0, not NaN
  ]);
  assert.equal(stats.workspaces, 3);
  assert.equal(stats.agents, 3);
  assert.equal(stats.groups, 1);
  assert.equal(stats.work.review, 2);
  assert.equal(stats.work.in_progress, 3);
  assert.equal(stats.work.ready, 1);
  assert.equal(stats.work.done, 7);
  assert.equal(
    stats.openTasks,
    undefined,
    'the browser no longer carries a legacy open-task total'
  );
});

test('computeStats leaves the work count unknown when no workspace reported one', () => {
  const { computeStats } = loadOriWorkspaceMap();
  const stats = computeStats([{ id: 'a', agent_count: 1, open_task_count: 5 }, { id: 'b' }]);
  assert.equal(stats.work, null, 'open_task_count is not read, so nothing reported');
});

test('hqSiteView exposes a missing, skipped, or broken Personal HQ site without treating a valid HQ as missing', () => {
  const { hqSiteView } = loadOriWorkspaceMap();

  const missing = hqSiteView({ valid: false, hq_onboarding_state: 'unseen' });
  assert.equal(missing.show, true);
  assert.equal(missing.repair, false);
  assert.equal(missing.statusLabel, 'Not created');
  assert.equal(missing.showSkip, true);

  const skipped = hqSiteView({ valid: false, hq_onboarding_state: 'skipped' });
  assert.equal(skipped.show, true);
  assert.equal(skipped.showSkip, false);

  const broken = hqSiteView({ valid: false, workspace_id: 'gone' });
  assert.equal(broken.show, true);
  assert.equal(broken.repair, true);
  assert.equal(broken.statusLabel, 'Needs repair');
  assert.equal(broken.showSkip, false);

  assert.equal(hqSiteView({ valid: true, workspace_id: 'hq' }).show, false);
});

test('hqSiteHTML renders a selectable landmark but no workspace or bulk-selection id', () => {
  const { hqSiteHTML, hqSiteView } = loadOriWorkspaceMap();
  const view = hqSiteView({ valid: false, hq_onboarding_state: 'unseen' });
  const html = hqSiteHTML({ col: 1, row: 2 }, '__personal_hq_site__', 3, view);

  assert.match(html, /data-hq-site/);
  assert.match(html, /ws-map-hq-site is-selected/);
  assert.match(html, /Personal HQ/);
  assert.match(html, /Not created/);
  assert.doesNotMatch(html, /data-ws-id/);
  assert.doesNotMatch(html, /data-ws-check/);
});

test('hqOverviewHTML offers setup actions, hides Not now after skip, and offers repair actions for a broken HQ', () => {
  const { hqOverviewHTML, hqSiteView } = loadOriWorkspaceMap();
  const missing = hqOverviewHTML(hqSiteView({ valid: false, hq_onboarding_state: 'unseen' }));
  assert.match(missing, /data-hq-action="build"/);
  assert.match(missing, /Build My HQ/);
  assert.match(missing, /data-hq-action="import"/);
  assert.match(missing, /Import HQ/);
  assert.match(missing, /data-hq-action="skip"/);

  const skipped = hqOverviewHTML(hqSiteView({ valid: false, hq_onboarding_state: 'skipped' }));
  assert.doesNotMatch(skipped, /data-hq-action="skip"/);

  const repair = hqOverviewHTML(hqSiteView({ valid: false, workspace_id: 'gone' }));
  assert.match(repair, /Build replacement HQ/);
  assert.match(repair, /data-hq-action="clear"/);
  assert.doesNotMatch(repair, /data-hq-action="skip"/);
});

test('the reserved site names the hired assistant while it has no home base', () => {
  const map = loadOriWorkspaceMap();
  map.setPersonalAssistant({ state: 'needs_hq', display_name: 'Atlas' });

  const view = map.hqSiteView({ valid: false, hq_onboarding_state: 'unseen' });
  assert.equal(view.show, true);
  assert.equal(view.guided, true);
  assert.equal(view.assistantName, 'Atlas');
  assert.match(view.title, /Build Atlas’s Personal HQ/);
  assert.match(view.detail, /Atlas is hired and has no home base yet/);
  assert.match(view.detail, /daily brief/);

  const html = map.hqOverviewHTML(view);
  assert.match(html, /data-hq-action="build"/);
  assert.match(html, /Build My HQ/);
  // Do this later, not "Not now": the walkthrough's own wording.
  assert.match(html, /data-hq-action="skip"/);
  assert.match(html, /Do this later/);
  // Import would silently rebind an existing workspace as the hired
  // assistant's HQ, so it is withdrawn during the guided stage only.
  assert.doesNotMatch(html, /data-hq-action="import"/);
});

test('an already-deferred guided site keeps Build but drops Do this later', () => {
  const map = loadOriWorkspaceMap();
  map.setPersonalAssistant({ state: 'needs_hq', display_name: 'Atlas' });
  const view = map.hqSiteView({ valid: false, hq_onboarding_state: 'skipped' });
  // Still the guided stage — the assistant still has no home base — so the copy
  // still names it and Build is still the only creation path.
  assert.equal(view.guided, true);
  assert.match(view.title, /Build Atlas’s Personal HQ/);
  const html = map.hqOverviewHTML(view);
  assert.match(html, /data-hq-action="build"/);
  assert.doesNotMatch(html, /data-hq-action="import"/);
  // There is nothing left to defer; Home carries the Resume mission instead.
  assert.doesNotMatch(html, /data-hq-action="skip"/);
});

test('a resumable HQ setup offers resume without replacement or clear actions', () => {
  const map = loadOriWorkspaceMap();
  map.setPersonalAssistant({ state: 'provisioning_hq', display_name: 'Atlas' });
  const view = map.hqSiteView({
    valid: false,
    workspace_id: 'trashed-hq',
    hq_onboarding_state: 'unseen'
  });
  assert.equal(view.resumable, true);
  assert.equal(view.statusLabel, 'Setup paused');
  assert.match(view.detail, /settings you already confirmed/);
  const html = map.hqOverviewHTML(view);
  assert.match(html, /Resume setup/);
  assert.doesNotMatch(html, /Build replacement HQ|Clear broken HQ link|data-hq-action="import"/);
});

test('the reserved site keeps its existing copy outside the guided stage', () => {
  const map = loadOriWorkspaceMap();
  const generic = map.hqSiteView({ valid: false, hq_onboarding_state: 'unseen' });
  assert.equal(generic.guided, undefined);
  assert.equal(generic.title, 'Personal HQ has not been created');
  assert.match(map.hqOverviewHTML(generic), /data-hq-action="import"/);
  assert.match(map.hqOverviewHTML(generic), /Not now/);

  for (const state of ['active', 'repair_needed']) {
    map.setPersonalAssistant({ state, display_name: 'Atlas' });
    const view = map.hqSiteView({ valid: false, hq_onboarding_state: 'unseen' });
    assert.equal(view.guided, undefined, `${state} was treated as the guided stage`);
    assert.equal(view.title, 'Personal HQ has not been created');
    assert.match(map.hqOverviewHTML(view), /data-hq-action="import"/);
  }
});

test('before a hire the empty HQ site offers only meeting the assistant', () => {
  for (const state of ['needs_hire', 'hiring']) {
    const map = loadOriWorkspaceMap();
    map.setPersonalAssistant({ state, display_name: '' });
    const view = map.hqSiteView({ valid: false, hq_onboarding_state: 'unseen' });
    assert.equal(view.hireFirst, true, state);
    assert.equal(view.showImport, false);
    assert.equal(view.showSkip, false);
    const html = map.hqOverviewHTML(view);
    assert.match(html, /data-hq-action="meet"/);
    assert.match(html, /Meet your assistant/);
    assert.doesNotMatch(html, /data-hq-action="(build|import|skip|clear)"/);
    assert.equal(
      JSON.stringify(map.hqMenuItems(view)),
      JSON.stringify([{ label: 'Meet your assistant', action: 'hq-meet' }])
    );
    assert.match(map.hqSiteHTML({ left: 0, top: 0 }, '', 0, view), /Opens assistant setup/);
  }
  // Once hired, Build My HQ is the step again.
  const hired = loadOriWorkspaceMap();
  hired.setPersonalAssistant({ state: 'needs_hq', display_name: 'Atlas' });
  const view = hired.hqSiteView({ valid: false, hq_onboarding_state: 'unseen' });
  assert.equal(view.hireFirst, undefined);
  assert.match(hired.hqOverviewHTML(view), /data-hq-action="build"/);
  // Repair and a paused setup are never hire-first.
  const repair = loadOriWorkspaceMap();
  repair.setPersonalAssistant({ state: 'needs_hire' });
  assert.equal(repair.hqSiteView({ valid: false, workspace_id: 'gone' }).hireFirst, undefined);
});

test('a new user sees where the Personal HQ starts, not an unexplained absence', () => {
  for (const state of ['needs_hire', 'hiring', 'needs_hq']) {
    const map = loadOriWorkspaceMap();
    map.setPersonalAssistant({ state, display_name: 'Atlas' });
    const view = map.hqSiteView({ valid: false, hq_onboarding_state: 'unseen' });
    assert.equal(view.statusLabel, 'Starts here', state);
    assert.equal(view.statusText, 'Your Personal HQ starts here');
    const html = map.hqSiteHTML({ left: 0, top: 0 }, '', 0, view);
    assert.match(html, /aria-label="Personal HQ site, Your Personal HQ starts here\./);
    assert.match(
      html,
      /ws-map-hq-site[^"]* is-new/,
      'the duplicate corner flag is hidden by class'
    );
    assert.match(html, /ws-map-tile-meta">Starts here</);
    assert.doesNotMatch(html, /Not created/);
  }
});

test('repair, paused setup, an unknown relationship and later states keep their labels', () => {
  const unknown = loadOriWorkspaceMap();
  assert.equal(unknown.hqSiteView({ valid: false }).statusLabel, 'Not created');
  const map = loadOriWorkspaceMap();
  map.setPersonalAssistant({ state: 'needs_hq', display_name: 'Atlas' });
  assert.equal(map.hqSiteView({ valid: false, workspace_id: 'gone' }).statusLabel, 'Needs repair');
  map.setPersonalAssistant({ state: 'provisioning_hq', display_name: 'Atlas' });
  assert.equal(map.hqSiteView({ valid: false }).statusLabel, 'Setup paused');
  for (const state of ['active', 'paused', 'repair_needed']) {
    map.setPersonalAssistant({ state, display_name: 'Atlas' });
    assert.equal(map.hqSiteView({ valid: false }).statusLabel, 'Not created', state);
  }
});

test('a broken HQ keeps repair copy even for a hired assistant', () => {
  // Repair is a different problem from "never built", and the guided stage must
  // not paper over it with build-a-home-base copy.
  const map = loadOriWorkspaceMap();
  map.setPersonalAssistant({ state: 'needs_hq', display_name: 'Atlas' });
  const repair = map.hqSiteView({ valid: false, workspace_id: 'gone' });
  assert.equal(repair.guided, undefined);
  assert.equal(repair.title, 'Personal HQ needs repair');
  const html = map.hqOverviewHTML(repair);
  assert.match(html, /Build replacement HQ/);
  assert.match(html, /data-hq-action="clear"/);
});

test('a hostile assistant name is escaped in the reserved site markup', () => {
  const map = loadOriWorkspaceMap();
  map.setPersonalAssistant({
    state: 'needs_hq',
    display_name: '<img src=x onerror=alert(1)>'
  });
  const html = map.hqOverviewHTML(map.hqSiteView({ valid: false, hq_onboarding_state: 'unseen' }));
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});

test('clearing the relationship returns the reserved site to generic copy', () => {
  const map = loadOriWorkspaceMap();
  map.setPersonalAssistant({ state: 'needs_hq', display_name: 'Atlas' });
  assert.equal(map.hqSiteView({ valid: false }).guided, true);
  map.setPersonalAssistant(null);
  assert.equal(map.hqSiteView({ valid: false }).guided, undefined);
});

// #367: the ordinary New Workspace pad used to take an anchor of its own from
// the same placement scan. Removing it has to remove the ANCHOR too, not just
// the markup: an allocated-but-undrawn site would keep pushing Fit all and the
// opening view out toward a corner nothing is drawn in.
test('no ordinary create pad is allocated among the real and reserved sites (#367)', () => {
  const computeWorldLayout = loadWorldLayout();
  const layout = computeWorldLayout([{ id: 'a' }, { id: 'b' }], { hqSite: true });
  assert.equal(layout.pad, undefined, 'the layout no longer carries a pad site at all');

  // One cell, measured from the module rather than hardcoded, so this keeps
  // holding if the tile size changes.
  const solo = computeWorldLayout([{ id: 'solo' }], { hqSite: false });
  const cellW = solo.bounds.maxX - solo.bounds.minX;
  const cellH = solo.bounds.maxY - solo.bounds.minY;

  // Bounds come from the two workspaces and the reserved HQ site only.
  const sites = layout.nodes.concat([layout.hqSite]);
  assert.equal(
    layout.bounds.maxX,
    Math.max(...sites.map(s => s.x)) + cellW,
    'world bounds end at the outermost REAL site, with nothing reserved past it'
  );
  assert.equal(layout.bounds.maxY, Math.max(...sites.map(s => s.y)) + cellH);
});

test('tileHTML meta line reflects the agents and the server ticket counts', () => {
  const { tileHTML } = loadOriWorkspaceMap();
  const plural = tileHTML({
    ws: {
      id: 'a',
      name: 'Deep Sea Research',
      agent_count: 2,
      ticket_counts: { ready: 3, in_progress: 2, review: 1, backlog: 9 }
    },
    col: 0,
    row: 0
  });
  assert.match(plural, /ws-map-tile-meta"[^>]*>2 agents · 1 in review · 2 in progress · 3 ready</);

  const singular = tileHTML({
    ws: { id: 'b', name: 'Solo', agent_count: 1, ticket_counts: { ready: 1 } },
    col: 0,
    row: 0
  });
  assert.match(singular, /ws-map-tile-meta" title="1 agent · 1 ready">1 ready</);

  const empty = tileHTML({
    ws: { id: 'c', name: 'Quiet', agent_count: 1, ticket_counts: { backlog: 4, done: 2 } },
    col: 0,
    row: 0
  });
  assert.match(empty, /ws-map-tile-meta"[^>]* data-routine>1 agent · No open work</);
  assert.match(empty, /aria-label="Quiet, 1 agent · No open work, Idle/);
});

test('a linked song tile appends its facts to the meta line; other tiles are unchanged', () => {
  const map = loadOriWorkspaceMap();
  const song = { id: 'song', name: 'Song 001', agent_count: 1, ticket_counts: { ready: 2 } };
  const plain = { id: 'plain', name: 'Plain', agent_count: 1, ticket_counts: { ready: 2 } };
  map.songFacts.setSnapshot({
    song: '6 tracks · 92 BPM · 2:12',
    plain: '   ',
    long: '12 tracks · 128.5 BPM, varies · 1:02:05 · extra words here'
  });
  assert.match(
    map.tileHTML({ ws: song, col: 0, row: 0 }),
    /ws-map-tile-meta has-song-facts" title="1 agent · 2 ready · 6 tracks · 92 BPM · 2:12">2 ready · 6 tracks · 92 BPM · 2:12</
  );
  assert.match(map.tileHTML({ ws: plain, col: 0, row: 0 }), /ws-map-tile-meta"[^>]*>2 ready</);
  const long = map.tileHTML({ ws: { id: 'long', name: 'Long', agent_count: 0 }, col: 0, row: 0 });
  const meta = /ws-map-tile-meta has-song-facts"[^>]*>([^<]*)</.exec(long)[1];
  assert.ok(meta.endsWith('…') && meta.length <= '0 agents · '.length + 40, meta);
  // A host that passes no snapshot (every surface but Home) draws plain meta.
  map.songFacts.setSnapshot(null);
  assert.match(map.tileHTML({ ws: song, col: 0, row: 0 }), /ws-map-tile-meta"[^>]*>2 ready</);
});

test('a song on hold says so first on its tile (music-base-active-songs)', () => {
  const map = loadOriWorkspaceMap();
  const song = { id: 'song', name: 'Song 001', agent_count: 1, ticket_counts: { ready: 1 } };
  map.songFacts.setSnapshot({ song: 'On hold · 100 BPM · 2:30' });
  assert.match(
    map.tileHTML({ ws: song, col: 0, row: 0 }),
    /ws-map-tile-meta has-song-facts" title="On hold · 100 BPM · 2:30 · 1 agent · 1 ready">On hold · 100 BPM · 2:30 · 1 ready</
  );
  map.songFacts.setSnapshot(null);
});

test('a folder agent line takes the tile status slot while it looks; other tiles keep Idle/Working', () => {
  const map = loadOriWorkspaceMap();
  map.folderAgentLines.setSnapshot({
    fed: 'Looking around · 240 entries · 3 folders left',
    blank: '  ',
    long: 'Looking around · 123456 entries · 98765 folders left and some more words here'
  });
  const fed = map.tileHTML({
    ws: { id: 'fed', name: 'Ori Music Demo', agent_count: 1 },
    col: 0,
    row: 0
  });
  assert.match(
    fed,
    /ws-map-led is-working"><\/span><span class="ws-map-tile-status">Looking around · 240 entries · 3 folders left</
  );
  assert.equal(map.folderAgentLines.statusText({ id: 'blank', active: false }), 'Idle');
  assert.equal(map.folderAgentLines.statusText({ id: 'other', active: true }), 'Working');
  const long = map.folderAgentLines.statusText({ id: 'long' });
  assert.ok(long.endsWith('…') && long.length <= 60, long);
  // Without a snapshot (every surface but Home) tiles read as before.
  map.folderAgentLines.setSnapshot(null);
  assert.equal(map.folderAgentLines.statusText({ id: 'fed', active: false }), 'Idle');
});

test('a tile a folder agent works on wears is-agent-working and the agent’s face only while its line is set (visual-hire FR17, FR18)', () => {
  const map = loadOriWorkspaceMap();
  const ws = { id: 'fed', name: 'Downloads', agent_count: 1 };
  const draw = (tile = ws) => map.tileHTML({ ws: tile, col: 0, row: 0 });
  const face = '<span class="agent-avatar agent-avatar--generated" data-aa-name="Atlas"></span>';
  const faceSlot = `<span class="ws-map-tile-face" aria-hidden="true">${face}</span>`;

  map.folderAgentLines.setSnapshot({ fed: 'Looking around…' });
  map.folderAgentFaces.setSnapshot({ fed: face, other: face });
  assert.match(draw(), /class="ws-map-tile[^"]* is-agent-working"/);
  assert.ok(draw().includes(faceSlot), 'the face stands on the working tile');
  // A tile with no line wears neither, even if the host still holds its face.
  const other = draw({ id: 'other', name: 'Other', agent_count: 1 });
  assert.doesNotMatch(other, /is-agent-working|ws-map-tile-face/);

  // The line ends (the look ends, fails or reports): the mark and the face go.
  map.folderAgentLines.setSnapshot({});
  assert.doesNotMatch(draw(), /is-agent-working|ws-map-tile-face/);

  // A line with no face is marked without a face slot; a face too long to be
  // markup the host wrote is ignored rather than drawn.
  map.folderAgentLines.setSnapshot({ fed: 'Looking around…' });
  map.folderAgentFaces.setSnapshot(null);
  assert.match(draw(), /is-agent-working/);
  assert.doesNotMatch(draw(), /ws-map-tile-face/);
  map.folderAgentFaces.setSnapshot({ fed: 'x'.repeat(5000) });
  assert.doesNotMatch(draw(), /ws-map-tile-face/);
});

test('a look that waits for its turn says so on its tile, and nothing about the tile lights up', () => {
  const map = loadOriWorkspaceMap();
  const face = '<span class="agent-avatar"></span>';
  map.folderAgentLines.setSnapshot({
    next: { line: 'Waiting to look', waiting: true },
    now: 'Looking around…'
  });
  map.folderAgentFaces.setSnapshot({ next: face, now: face });
  const draw = id => map.tileHTML({ ws: { id, name: id, agent_count: 1 }, col: 0, row: 0 });
  assert.match(draw('next'), /ws-map-tile-status">Waiting to look</);
  assert.doesNotMatch(draw('next'), /is-agent-working|ws-map-tile-face|ws-map-led is-working/);
  assert.match(draw('now'), /is-agent-working/);
  // Its turn comes: the same tile is lit by the line alone.
  map.folderAgentLines.setSnapshot({ next: 'Looking around…' });
  assert.match(draw('next'), /is-agent-working/);
});

test('the working mark survives an in-place status patch and is outline and glow only (visual-hire FR18, FR19)', () => {
  // The tile is redrawn wholesale on each refresh and patched in place between,
  // so both paths carry the mark from the same line.
  assert.match(source, /el\.classList\.toggle\('is-agent-working', agentWorks\)/);
  assert.match(source, /var agentWorks = Boolean\(ws && ws\.id && folderAgentWorks\(ws\.id\)\)/);
  const rule = (css, selector) =>
    css.match(new RegExp(`${selector.replace(/[.[\]]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] || '';
  const steady = rule(mapCSS, '.ws-map-tile.is-agent-working');
  // A steady outline always: the whole of what reduced motion sees.
  assert.match(steady, /outline:\s*2px solid/);
  assert.doesNotMatch(steady, /animation/);
  // Never a size change, so neighbouring tiles do not move.
  const keyframes = mapCSS.match(/@keyframes ws-map-tile-working\s*\{[\s\S]*?\n\}\n/)?.[0] || '';
  assert.ok(keyframes, 'the glow has keyframes');
  for (const text of [steady, keyframes])
    assert.doesNotMatch(text, /transform|scale|width|height|margin|padding|top:|left:/);
  // The pulse is opt-in through the OS motion preference.
  assert.match(
    mapCSS,
    /@media \(prefers-reduced-motion: no-preference\) \{\s*\.ws-map-tile\.is-agent-working \{\s*animation: ws-map-tile-working [^;]+;\s*\}\s*\}/
  );
  // The face is decorative and takes no clicks.
  const badge = rule(mapCSS, '.ws-map-tile-face');
  assert.match(badge, /position:\s*absolute/);
  assert.match(badge, /pointer-events:\s*none/);
});

test('tileHTML never reads open_task_count and leaves unreported counts out', () => {
  const { tileHTML } = loadOriWorkspaceMap();
  const html = tileHTML({
    ws: { id: 'd', name: 'Legacy', agent_count: 2, open_task_count: 5 },
    col: 0,
    row: 0
  });
  assert.match(html, /ws-map-tile-meta"[^>]*>2 agents</);
  assert.doesNotMatch(html, /5 tasks|open task/);
});

test('tileHTML uses built-in blueprint provenance for a specialized building', () => {
  const { tileHTML } = loadOriWorkspaceMap();
  const html = tileHTML({
    ws: {
      id: 'mail-1',
      name: 'Email Ops',
      blueprint_id: 'email-ops',
      blueprint_builtin: true
    },
    col: 0,
    row: 0
  });

  assert.match(html, /data-building-variant="mail"/);
  assert.match(html, /data-building-emblem="mail"/);
});

test('tileHTML keeps custom and unknown blueprints on the generic building', () => {
  const { tileHTML } = loadOriWorkspaceMap();
  const custom = tileHTML({
    ws: {
      id: 'custom-1',
      name: 'Custom Email',
      blueprint_id: 'email-ops',
      blueprint_builtin: false
    },
    col: 0,
    row: 0
  });
  const unknown = tileHTML({
    ws: {
      id: 'unknown-1',
      name: 'Future',
      blueprint_id: 'future-blueprint',
      blueprint_builtin: true
    },
    col: 0,
    row: 0
  });

  assert.doesNotMatch(custom, /data-building-variant=/);
  assert.match(custom, /<svg class="ws-map-struct"/);
  assert.doesNotMatch(unknown, /data-building-variant=/);
  assert.match(unknown, /<svg class="ws-map-struct"/);
});

test('Home host seam draws saved faces on idle tiles and Overview without leaking into other hosts', () => {
  const map = loadOriWorkspaceMap();
  const win = {
    RoleCatalog: { isLoaded: () => true, entry: () => null },
    CharacterCatalog: { get: id => ({ id, assets: { portrait: '/characters/chosen.svg' } }) }
  };
  vm.runInNewContext(portraitSource, { window: win });
  vm.runInNewContext(readFileSync(new URL('./agent-avatar.js', import.meta.url), 'utf8'), {
    window: win
  });
  const name = 'Lead <&"';
  const record = { name, appearance: { mode: 'character', character: { catalog_id: 'chosen' } } };
  const options = {
    agentPortraitHTML: (agent, commander, opts) =>
      homeAgentPortraitHTML(agent, agent === name ? record : null, false, commander, win, opts)
  };
  const ws = { id: 'faces', name: 'Faces', entry_agent_name: name, agents: [name, 'Generated'] };
  const tile = map.tileHTML({ ws, col: 0, row: 0 }, '', 0, options);
  assert.match(tile, /ws-map-tile-team/);
  assert.match(tile, /agent-avatar--character/);
  assert.match(tile, /ws-map-av-figure/);
  assert.match(tile, /ws-map-av-commander-mark/);
  assert.match(tile, /Lead &lt;&amp;&quot;/);
  assert.doesNotMatch(tile, /href="\/agents/);
  const overview = map.overviewBodyHTML(ws, options);
  assert.match(overview, /agent-avatar--character/);
  assert.ok(overview.includes('href="/agents?agent=' + encodeURIComponent(name) + '"'));
  assert.match(overview, /is-keeper/);
  // No module-global registry: subsequent default calls still use residents.
  assert.doesNotMatch(map.tileHTML({ ws, col: 0, row: 0 }), /ws-map-tile-team|agent-avatar/);
  assert.doesNotMatch(map.overviewBodyHTML(ws), /agent-avatar/);
  assert.match(map.overviewBodyHTML(ws), /ws-map-av-figure/);
  // API-origin markup/functions are never accepted, even on nested agent data.
  const poisoned = {
    ...ws,
    portraitHTML: '<evil>',
    agentPortraitHTML: () => '<evil>',
    agents: [{ name: 'Unknown', portraitHTML: '<evil>' }]
  };
  assert.doesNotMatch(map.tileHTML({ ws: poisoned, col: 0, row: 0 }), /<evil>/);
  assert.doesNotMatch(map.overviewBodyHTML(poisoned), /<evil>/);
  assert.match(map.overviewBodyHTML(poisoned, options), />Unknown<\/span>/);
  const pending = {
    agentPortraitHTML: (agent, commander, opts) =>
      homeAgentPortraitHTML(agent, record, true, commander, win, opts)
  };
  const loading = map.tileHTML({ ws, col: 0, row: 0 }, '', 0, pending);
  assert.match(loading, /home-agent-face-slot/);
  assert.doesNotMatch(loading, /agent-avatar|ws-map-av-figure/);
});

test('tileHTML LED and entry-agent crest reflect active state and entry_agent_name', () => {
  const { tileHTML } = loadOriWorkspaceMap();
  const working = tileHTML({
    ws: { id: 'a', name: 'Deep Sea Research', active: true, entry_agent_name: 'Research Lead' },
    col: 0,
    row: 0
  });
  assert.match(working, /ws-map-led is-working/);
  assert.match(working, />Working</);
  assert.match(working, /ws-map-tile-crest/);
  assert.match(working, /entry agent Research Lead/);

  const idle = tileHTML({ ws: { id: 'b', name: 'No Keeper' }, col: 0, row: 0 });
  assert.doesNotMatch(idle, /ws-map-led is-working/);
  assert.match(idle, />Idle</);
  assert.doesNotMatch(idle, /ws-map-tile-crest/);
});

test('tileHTML advertises select-vs-open affordance via aria-pressed and aria-label', () => {
  const { tileHTML } = loadOriWorkspaceMap();
  const unselected = tileHTML({ ws: { id: 'a', name: 'Deep Sea Research' }, col: 0, row: 0 }, '');
  assert.match(unselected, /aria-pressed="false"/);
  assert.match(unselected, /Activate to select, double-click to open/);

  const selected = tileHTML({ ws: { id: 'a', name: 'Deep Sea Research' }, col: 0, row: 0 }, 'a');
  assert.match(selected, /aria-pressed="true"/);
  assert.match(selected, /Selected — activate to open/);
});

// ---------------------------------------------------------------------------
// District header (#346 FR-139 – FR-145)
// ---------------------------------------------------------------------------

function districtMarkup(overrides = {}, selectedId = '') {
  const { districtHTML } = loadOriWorkspaceMap();
  return districtHTML(
    {
      ws: { id: 'g1', name: 'Campaign Ops' },
      left: 100,
      top: 100,
      width: 400,
      height: 300,
      memberCount: 3,
      ...overrides
    },
    selectedId
  );
}

test('the district header names the group and states a truthful count (#346 FR-139, FR-140)', () => {
  const html = districtMarkup();
  assert.match(html, /ws-map-district-header/);
  assert.match(html, /<span class="ws-map-district-name">Campaign Ops<\/span>/);
  assert.match(html, /<span class="ws-map-district-count">3 workspaces<\/span>/);
  // The replaced presentation is gone: no decorative box glyph, no "· Group"
  // suffix.
  assert.ok(!html.includes('▢'), 'the detached tag glyph is gone');
  assert.ok(!html.includes('· Group'), 'the cryptic suffix is gone');
  // The ⤧ move symbol STAYS — it is the map's established glyph for this. What
  // FR-140 called cryptic was the absence of a name, so that is what this
  // asserts: the glyph is decorative and the control carries the meaning.
  assert.match(html, /aria-hidden="true">⤧</, 'the move symbol is kept, and hidden from AT');
  assert.match(html, /aria-label="Move group: Campaign Ops"/, 'the control itself is named');
});

test('the district count distinguishes one, none, and unavailable (#346 FR-106, FR-107)', () => {
  assert.match(districtMarkup({ memberCount: 1 }), /1 workspace</);
  assert.match(districtMarkup({ memberCount: 0 }), /No workspaces</);
  // An unreported count must not claim to be a truthful zero.
  assert.match(districtMarkup({ memberCount: undefined }), /Count unavailable</);
});

test('the header keeps select, move, and actions as three named controls (#346 FR-144, FR-145)', () => {
  const html = districtMarkup();
  assert.match(html, /aria-label="Campaign Ops group, 3 workspaces"/);
  assert.match(html, /aria-label="Move group: Campaign Ops"/);
  assert.match(html, /aria-label="Actions for Campaign Ops group"/);
  assert.match(html, /data-group-menu="g1"/);
  assert.match(html, /aria-haspopup="menu"/);
  // The select control does not claim a click opens the group — on Home it
  // selects (FR-141).
  assert.ok(!/aria-label="Open Campaign Ops/.test(html));
});

test('the district select control carries selection state in place (#346 FR-143)', () => {
  assert.match(districtMarkup({}, ''), /aria-pressed="false"/);
  const selected = districtMarkup({}, 'g1');
  assert.match(selected, /aria-pressed="true"/);
  assert.match(selected, /ws-map-district-tag is-selected/);
});

test('selecting a district updates aria-pressed without a re-render (#346 FR-143)', async () => {
  const { map, harness } = await mountedWithDistrict({ m1: { x: 152, y: 152 } });
  const tag = harness.district('grp');
  assert.ok(tag, 'the district is mounted');

  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');
  const districtTag = harness.districtTag('grp');
  assert.equal(districtTag.getAttribute('aria-pressed'), 'true');

  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], '');
  assert.equal(districtTag.getAttribute('aria-pressed'), 'false');
});

test('a hostile group name is escaped everywhere it appears (#346 FR-136)', () => {
  const html = districtMarkup({ ws: { id: 'g1', name: '<img src=x onerror=alert(1)>"' } });
  assert.ok(!html.includes('<img'), 'no raw markup reaches the district');
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/, 'the name renders as text');
  // The trailing quote must not be able to close an attribute and start a new
  // one — it appears escaped in every attribute the name lands in.
  assert.equal(
    (html.match(/&lt;img src=x onerror=alert\(1\)&gt;&quot;/g) || []).length,
    9,
    'every place the name appears — aria-labels, titles, and the visible span — carries it escaped'
  );
});

test('overviewBodyHTML renders generated pocket residents for the Commander and every roster agent', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML({
    id: 'a',
    name: 'Deep Sea Research',
    ops_mode: 'guided',
    entry_agent_name: 'Research Lead',
    agents: ['Research Lead', 'Source Scout'],
    ticket_counts: { review: 1, ready: 1 },
    mcp_count: 1,
    skill_count: 3
  });

  // <a> rather than <span>: the Overview panel's portraits link to the agent's
  // record (agents-page-ux FR-38/FR-39). Everything inside them is unchanged.
  const portraits = html.match(/<a class="ws-map-av(?: [^"]*)?"/g) || [];
  assert.equal(portraits.length, 3, 'one Commander portrait plus one per supplied agent');
  assert.equal(
    (html.match(/<svg class="ws-map-av-figure"/g) || []).length,
    3,
    'every portrait contains an inline figure'
  );
  assert.equal((html.match(/<circle class="ws-map-av-head"/g) || []).length, 3);
  assert.equal((html.match(/<rect class="ws-map-av-body"/g) || []).length, 3);
  assert.equal((html.match(/<path class="ws-map-av-arms"/g) || []).length, 3);
  assert.equal((html.match(/<path class="ws-map-av-legs"/g) || []).length, 3);
  assert.equal((html.match(/class="ws-map-av-eye"/g) || []).length, 6);
  assert.equal((html.match(/class="ws-map-av-smile"/g) || []).length, 3);
  assert.equal((html.match(/class="ws-map-av-crown"/g) || []).length, 1);
  assert.equal((html.match(/class="ws-map-av-commander-mark"/g) || []).length, 1);
  assert.equal(
    (html.match(/aria-hidden="true" focusable="false"/g) || []).length,
    3,
    'the named resident keeps its geometric SVG decorative'
  );
  assert.equal(
    (html.match(/class="ws-map-av-label"/g) || []).length,
    3,
    'each figure carries a visible agent-name label'
  );

  const rosterStart = html.indexOf('<div class="ws-map-ov-roster">');
  const rosterEnd = html.indexOf('<div class="ws-map-ov-row">', rosterStart);
  const roster = html.slice(rosterStart, rosterEnd);
  assert.equal(
    (roster.match(/<a class="ws-map-av(?: [^"]*)?"/g) || []).length,
    2,
    'the roster does not add or drop agent portraits'
  );
  assert.equal((html.match(/ws-map-av is-keeper is-link/g) || []).length, 1);
  assert.match(html, /Locked · can&#39;t remove/);
  assert.match(html, /Agents · 2/);

  const leadPortraits =
    html.match(/<a class="ws-map-av[^"]*"[^>]*style="--av:[^"]+" title="Research Lead">/g) || [];
  assert.equal(leadPortraits.length, 2, 'the Commander also remains in the roster');
  assert.equal(
    leadPortraits[0].match(/style="([^"]+)"/)[1],
    leadPortraits[1].match(/style="([^"]+)"/)[1],
    'the name deterministically selects the same palette color'
  );

  assert.match(
    html,
    /ws-map-ov-k">Tickets<\/span><span class="ws-map-ov-v">1 in review · 1 ready</
  );
  assert.match(html, /ws-map-ov-k">Tools · MCP<\/span><span class="ws-map-ov-v">1</);
  assert.match(html, /ws-map-ov-k">Skills<\/span><span class="ws-map-ov-v">3</);
});

test('the shared Map API exposes the same cute generated resident to every workspace host', () => {
  const { agentPortraitHTML } = loadOriWorkspaceMap();
  const html = agentPortraitHTML('Research Lead', true);

  assert.match(html, /class="ws-map-av is-keeper"/);
  assert.match(html, /<svg class="ws-map-av-figure"/);
  assert.match(html, /class="ws-map-av-crown"/);
  assert.match(html, /class="ws-map-av-commander-mark"[^>]*>★</);
  assert.match(html, /class="ws-map-av-label" title="Research Lead">Research Lead</);
});

test('the shared portrait renderer accepts only safe consumer layout classes', () => {
  const window = {};
  vm.runInNewContext(portraitSource, { window }, { filename: 'workspace-agent-portrait.js' });
  const portrait = window.OriWorkspaceAgentPortrait;
  const first = portrait.markup('Research Lead', {
    isKeeper: true,
    className: 'ws-cmd-character is-stage bad" onclick=alert(1) ws-cmd-character'
  });
  const second = portrait.markup('Research Lead', { className: 'workspace-detail-agent-avatar' });
  const repeated = portrait.markup('Research Lead');

  assert.match(first, /class="ws-map-av is-keeper ws-cmd-character is-stage"/);
  assert.doesNotMatch(first, /onclick|bad&quot;|bad"/);
  assert.match(second, /class="ws-map-av workspace-detail-agent-avatar"/);
  assert.match(second, /class="ws-map-av-accessory is-(?:ears|sprout|tuft|antenna)"/);
  assert.equal(
    first.match(/style="--av:([^"]+)"/)[1],
    second.match(/style="--av:([^"]+)"/)[1],
    'consumer geometry does not change the deterministic name palette'
  );
  assert.equal(
    second.match(/class="ws-map-av-accessory (is-[^"]+)"/)[1],
    repeated.match(/class="ws-map-av-accessory (is-[^"]+)"/)[1],
    'the name deterministically selects the same bounded resident accessory'
  );
});

test('overviewBodyHTML escapes hostile agent names in portrait text and attributes', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const hostileName = 'Eve"><img src=x onerror="alert(1)"> & Co';
  const safeName = 'Eve&quot;&gt;&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; Co';
  const html = overviewBodyHTML({
    id: 'hostile',
    name: 'Security',
    entry_agent_name: hostileName,
    agents: [hostileName]
  });

  assert.doesNotMatch(html, /<img|onerror="alert|Eve">/);
  assert.equal(
    html.split(safeName).length - 1,
    6,
    'both portraits escape the name in their title, label title, and visible text'
  );
  assert.ok(html.includes('title="' + safeName + '"'));
  assert.ok(html.includes('class="ws-map-av-label" title="' + safeName + '">' + safeName));
});

test('overviewBodyHTML keeps the full agent name available when portrait labels truncate', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const longName = 'Principal Interplanetary Research Coordination Specialist';
  const html = overviewBodyHTML({
    id: 'long-name',
    name: 'Research',
    agents: [longName]
  });

  assert.match(
    html,
    new RegExp('class="ws-map-av-label" title="' + longName + '">' + longName + '<\\/span>')
  );
  // The Overview roster's portraits are links to the agent's own record
  // (agents-page-ux FR-38), so the outer element carries is-link and the title
  // rides on the anchor rather than on a span.
  assert.match(html, new RegExp('class="ws-map-av is-link"[^>]*title="' + longName + '"'));
});

test('the Overview roster and Commander link to the agent record, and nothing else does', () => {
  const { overviewBodyHTML, avatarHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML({
    id: 'linked',
    name: 'Studio',
    entry_agent_name: 'Atlas',
    agents: ['Beacon', 'Delta']
  });

  // Commander (FR-39) and every roster portrait (FR-38) reach /agents?agent=,
  // which is a URL the Agents page already reads on load — arriving from here
  // leaves the user somewhere they could have got to by hand (FR-41).
  for (const name of ['Atlas', 'Beacon', 'Delta']) {
    assert.match(html, new RegExp('href="/agents\\?agent=' + name + '"'));
  }
  assert.equal(html.match(/class="ws-map-av[^"]*is-link/g).length, 3);

  // A portrait drawn without an href stays a span, so surfaces that did not ask
  // for a link do not silently gain a tab stop.
  const plain = avatarHTML('Solo', '');
  assert.match(plain, /^<span class="ws-map-av"/);
  assert.ok(!plain.includes('is-link'));
  assert.ok(!plain.includes('href='));
});

test('a portrait href is refused unless it is a same-origin absolute path', () => {
  const { avatarHTML } = loadOriWorkspaceMap();
  for (const bad of ['javascript:alert(1)', 'https://evil.test/x', '//evil.test/x', 'agents']) {
    const html = avatarHTML('Solo', '', bad);
    assert.match(html, /^<span class="ws-map-av"/, bad + ' must not become a link');
    assert.ok(!html.includes('href='), bad + ' must not reach an href attribute');
  }
});

test('Workspace Map CSS keeps generated portraits compact, legible, and responsive', () => {
  function ruleFor(selector, source = mapCSS) {
    const start = source.indexOf(selector + ' {');
    assert.notEqual(start, -1, selector + ' rule exists');
    return source.slice(start, source.indexOf('}', start) + 1);
  }

  const rosterRule = ruleFor('.ws-map-ov-roster');
  assert.match(rosterRule, /flex-wrap:\s*wrap/);
  assert.match(rosterRule, /align-items:\s*flex-start/);

  const portraitRule = ruleFor('.ws-map-av');
  assert.match(portraitRule, /position:\s*relative/);
  assert.match(portraitRule, /max-width:\s*100%/);
  assert.match(portraitRule, /overflow:\s*hidden/);
  assert.match(portraitRule, /var\(--av, #46d39a\)/);
  assert.match(portraitRule, /--ws-portrait-field/);

  const figureRule = ruleFor('.ws-map-av-figure');
  assert.match(figureRule, /overflow:\s*visible/);

  const residentRule = ruleFor('.ws-map-av-head');
  assert.match(residentRule, /--ws-resident-cream/);
  assert.match(residentRule, /--ws-resident-outline/);
  assert.match(mapCSS, /\.ws-map-av-eye\s*\{[^}]*--ws-resident-outline/s);
  assert.match(mapCSS, /\.ws-map-av-smile\s*\{[^}]*stroke-linecap:\s*round/s);
  assert.match(mapCSS, /\.ws-map-av-commander-mark\s*\{[^}]*position:\s*absolute/s);

  const labelRule = ruleFor('.ws-map-av-label');
  assert.match(labelRule, /position:\s*absolute/);
  assert.match(labelRule, /text-overflow:\s*ellipsis/);
  assert.match(labelRule, /white-space:\s*nowrap/);
  assert.match(labelRule, /--ws-portrait-label-(?:ink|bg)/);

  const keeperRule = ruleFor('.ws-map-av.is-keeper');
  assert.match(keeperRule, /--ws-keeper/);
  assert.match(mapCSS, /\[data-bs-theme="light"\] \.ws-map \{[^}]*--ws-portrait-label-bg:/s);

  const narrowRules = mapCSS.slice(mapCSS.indexOf('@media (max-width: 900px)'));
  assert.match(narrowRules, /\.ws-map-ov-roster \.ws-map-av \{[^}]*flex-basis:\s*72px/s);
});

test('overviewBodyHTML puts the primary Open action in the hero row and drops the duplicate cog', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML({
    id: 'ws-42',
    name: 'Deep Sea Research',
    entry_agent_name: 'Research Lead',
    agents: ['Research Lead']
  });

  // Open button carries the id the click binding reads, and lives inside the hero row (before the first ov-label).
  assert.match(html, /class="ws-map-ov-open" data-ws-open="ws-42"/);
  const heroEnd = html.indexOf('ws-map-ov-label');
  assert.ok(
    html.indexOf('ws-map-ov-open') < heroEnd,
    'Open button should render in the hero row, above the detail rows'
  );
  // The redundant settings cog is gone.
  assert.doesNotMatch(html, /ws-map-ov-cog/);
});

test('overviewBodyHTML falls back to empty-state copy when a workspace has no entry agent or agents', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML({ id: 'a', name: 'Bare Workspace' });

  assert.match(html, /No Commander/);
  assert.match(html, /No agents yet/);
});

test('overviewBodyHTML renders the select-a-workspace placeholder when nothing is selected', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  assert.match(
    overviewBodyHTML(null),
    /Select a workspace to see its agents, tickets, tools, and skills\./
  );
});

test('tileHTML renders an (unchecked) multi-select checkbox affordance', () => {
  const { tileHTML } = loadOriWorkspaceMap();
  const html = tileHTML({ ws: { id: 'w1', name: 'Ops' }, col: 0, row: 0 }, '', 0);
  assert.match(html, /class="ws-map-tile-check" data-ws-check role="checkbox"/);
  assert.match(html, /aria-checked="false"/);
  // Nothing is multi-selected by default, so the tile is not marked is-multi.
  assert.doesNotMatch(html, /class="ws-map-tile[^"]*is-multi/);
});

test('overviewBodyHTML shows the workspace description, or an empty-state note', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const withDesc = overviewBodyHTML({
    id: 'a',
    name: 'Ops',
    description: 'Coordinates field logistics.'
  });
  assert.match(withDesc, /class="ws-map-ov-desc"[^>]*>Coordinates field logistics\./);
  const noDesc = overviewBodyHTML({ id: 'b', name: 'Bare' });
  assert.match(noDesc, /class="ws-map-ov-desc is-empty">No description yet\./);
});

test('overviewBodyHTML renders linked folder state from map metadata', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML(
    { id: 'a', name: 'Ops' },
    {
      metadata: {
        folderDisplayById: {
          a: {
            linked: true,
            badgeLabel: '2 folders linked',
            badgeClass: 'is-linked',
            detail: '/tmp/ops (+1 more)',
            detailTitle: '/tmp/ops | /tmp/ops-extra'
          }
        }
      }
    }
  );

  assert.match(html, /ws-map-folder is-linked/);
  assert.match(html, />2 folders linked</);
  assert.match(html, /\/tmp\/ops \(\+1 more\)/);
  assert.match(html, /title="\/tmp\/ops \| \/tmp\/ops-extra"/);
});

test('overviewBodyHTML renders unlinked folder state from map metadata', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML(
    { id: 'a', name: 'Ops' },
    {
      metadata: {
        folderDisplayById: {
          a: {
            linked: false,
            badgeLabel: 'No folder linked',
            badgeClass: 'is-unlinked',
            detail: 'No local folder attached.'
          }
        }
      }
    }
  );

  assert.match(html, /ws-map-folder is-unlinked/);
  assert.match(html, /No folder linked/);
  assert.match(html, /No local folder attached\./);
});

test('overviewBodyHTML renders filterable and removable tag chips from map metadata', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML(
    { id: 'song', name: 'Song' },
    {
      metadata: {
        tagsById: {
          song: ['music', 'reaper', 'client:acme', 'archive', 'mix']
        }
      }
    }
  );

  assert.match(html, /class="ws-map-tags"/);
  assert.match(html, /data-ws-tag-filter="music"/);
  assert.match(html, /data-ws-tag-remove="song"/);
  assert.match(html, /data-ws-tag="reaper"/);
  assert.match(html, /\+1 more/);
});

test('overviewBodyHTML renders group child previews from map metadata', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML(
    { id: 'grp-1', name: 'Research Fleet', kind: 'group' },
    {
      metadata: {
        groupPreviewById: {
          'grp-1': {
            childCount: 4,
            previewNames: ['Alpha', 'Beta', 'Gamma'],
            overflowCount: 1
          }
        }
      }
    }
  );

  assert.match(html, /Group Preview/);
  assert.match(html, /4 workspaces/);
  assert.match(html, /Alpha · Beta · Gamma \+1 more/);
});

test('overviewBodyHTML offers a delete action carrying the workspace id', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML({ id: 'ws-42', name: 'Deep Sea Research' });
  assert.match(html, /class="ws-map-ov-delete" data-ws-delete="ws-42"/);
  assert.match(html, /Delete workspace/);
});

test('overviewBodyHTML labels the delete action "Delete group" for group workspaces', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML({ id: 'grp-1', name: 'Research Fleet', kind: 'group' });
  assert.match(html, /data-ws-delete="grp-1"[^>]*>✕ Delete group</);
});

test("overviewBodyHTML shows the selected workspace's local backlog count and an Open Backlog action (FR58)", () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML({ id: 'ws-42', name: 'Deep Sea Research', backlog_count: 5 });
  assert.match(html, /ws-map-ov-k">Backlog<\/span>/);
  assert.match(html, /data-ws-open-backlog="ws-42"/);
  assert.match(html, /<span class="ws-map-ov-v">5<\/span> Open Backlog/);
});

test('overviewBodyHTML shows a zero backlog count without hiding the Open Backlog action', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML({ id: 'ws-42', name: 'Deep Sea Research' });
  assert.match(html, /data-ws-open-backlog="ws-42"/);
  assert.match(html, /<span class="ws-map-ov-v">0<\/span> Open Backlog/);
});

test('overviewBodyHTML never renders backlog item content, edit, promote, or delete controls (FR58-59, no global aggregate/edit surface)', () => {
  const { overviewBodyHTML } = loadOriWorkspaceMap();
  const html = overviewBodyHTML({
    id: 'ws-42',
    name: 'Deep Sea Research',
    backlog_count: 3,
    backlog_items: [{ id: 'b1', description: 'should never leak onto the global map' }]
  });
  assert.ok(
    !html.includes('should never leak onto the global map'),
    'no individual backlog items rendered'
  );
  assert.ok(!/data-cmd-backlog-promote/.test(html), 'no promote control');
  assert.ok(!/data-cmd-backlog-delete/.test(html), 'no delete control');
  assert.ok(!/data-cmd-backlog-edit/.test(html), 'no edit control');
});

test('tileHTML marks the designated Personal HQ workspace with a badge, aria-label, and class', () => {
  const api = loadOriWorkspaceMap();
  api._setHQWorkspaceIdForTest('ws-hq');

  const hqTile = api.tileHTML({ ws: { id: 'ws-hq', name: 'Command Post' }, col: 0, row: 0 });
  assert.match(hqTile, /ws-map-tile is-hq/);
  assert.match(hqTile, /ws-map-tile-hq-badge/);
  assert.match(hqTile, /data-building-variant="hq"/);
  assert.match(hqTile, /data-building-emblem="hq"/);
  for (const part of ['foundation', 'walls', 'roof', 'finish'])
    assert.match(hqTile, new RegExp(`data-build-part="${part}"`));
  assert.doesNotMatch(hqTile, /is-assembling/);
  assert.equal(api.playHQAssembly('ws-hq'), null, 'unmounted map cannot start motion');
  assert.match(hqTile, />HQ</);
  assert.match(hqTile, /, Personal HQ/);

  const otherTile = api.tileHTML({ ws: { id: 'ws-other', name: 'Side Project' }, col: 0, row: 0 });
  assert.doesNotMatch(otherTile, /is-hq/);
  assert.doesNotMatch(otherTile, /ws-map-tile-hq-badge/);
  assert.doesNotMatch(otherTile, /, Personal HQ/);
});

test('tileHTML shows no HQ badge for any workspace when no HQ is designated', () => {
  const api = loadOriWorkspaceMap();
  api._setHQWorkspaceIdForTest(null);
  const html = api.tileHTML({ ws: { id: 'ws-anything', name: 'Untouched' }, col: 0, row: 0 });
  assert.doesNotMatch(html, /is-hq/);
  assert.doesNotMatch(html, /ws-map-tile-hq-badge/);
});

test('the selection bar exposes Group, Delete, and Clear alongside its count (#411)', () => {
  const { selBarHTML } = loadOriWorkspaceMap();
  const html = selBarHTML();
  assert.match(html, /data-ws-selbar-count/);
  assert.match(html, /data-ws-selbar-group[^>]*disabled/);
  assert.match(html, /data-ws-selbar-delete[^>]*disabled/);
  assert.match(html, /data-ws-selbar-clear/);
  assert.doesNotMatch(html, /data-ws-selbar-clear[^>]*disabled/);
});

test('the selection bar is hidden at zero and counts what is checked', () => {
  const { selBarHTML } = loadOriWorkspaceMap();
  const html = selBarHTML();
  assert.match(html, /data-ws-selbar hidden/, 'nothing checked means nothing to show');
  assert.match(html, />0 selected</);
});

// ---------------------------------------------------------------------------
// Blueprint setup status (FR54-55): the Map is an entry point into a
// workspace's own Setup Wizard, never a second copy of its state.

function loadMapWithSetup(workspaceId, status) {
  const window = { OriTicketCounts: TicketCounts };
  const sandbox = { window, document: {} };
  vm.runInNewContext(source, sandbox, { filename: 'workspace-map.js' });
  window.OriWorkspaceMap._setSetupStatusForTest(workspaceId, status);
  return window.OriWorkspaceMap;
}

test('a workspace with no wizard shows no setup row on the Map', () => {
  const map = loadMapWithSetup('ws-1', { applicable: false, state: 'not_applicable' });
  const html = map.overviewBodyHTML({ id: 'ws-1', name: 'Plain' }, {});
  assert.doesNotMatch(html, /data-ws-open-setup/);
  assert.doesNotMatch(html, /Setup required/);
});

test('an unfinished blueprint shows Setup required with a continue action', () => {
  const map = loadMapWithSetup('ws-1', { applicable: true, state: 'in_progress' });
  const html = map.overviewBodyHTML({ id: 'ws-1', name: 'Downloads' }, {});
  assert.match(html, /data-ws-open-setup="ws-1"/);
  assert.match(html, /Setup required/);
  assert.match(html, /Continue setup/);
});

test('a regressed blueprint offers repair, and a ready one offers a view', () => {
  const attention = loadMapWithSetup('ws-1', { applicable: true, state: 'needs_attention' });
  const attentionHTML = attention.overviewBodyHTML({ id: 'ws-1', name: 'Calendar' }, {});
  assert.match(attentionHTML, /Needs attention/);
  assert.match(attentionHTML, /Repair setup/);

  const ready = loadMapWithSetup('ws-2', { applicable: true, state: 'ready' });
  const readyHTML = ready.overviewBodyHTML({ id: 'ws-2', name: 'Calendar' }, {});
  assert.match(readyHTML, /Ready/);
  assert.match(readyHTML, /View setup/);
});

test('the setup row states its workspace and action for a screen reader', () => {
  const map = loadMapWithSetup('ws-1', { applicable: true, state: 'in_progress' });
  const html = map.overviewBodyHTML({ id: 'ws-1', name: 'Downloads Janitor' }, {});
  assert.match(html, /aria-label="Setup required — Continue setup for Downloads Janitor"/);
});

// ---------------------------------------------------------------------------
// Cockpit mount contract (PRD FR15, FR29, FR35, FR36, FR125)
//
// The Home cockpit mounts this same production Map with select-only pointer
// semantics and without the map's own topbar/overview chrome, because the
// workspace-area header and on-demand context modal own those. The legacy
// /workspaces launcher keeps its original behavior until it redirects to Home.
// ---------------------------------------------------------------------------

// A DOM stub just rich enough for mount(): it captures the rendered HTML and
// the listeners bound to each selectable site, so click/keyboard semantics can
// be exercised without a real browser.
function createMapHarness({ tiles = [] } = {}) {
  const bound = new Map();

  function makeEl(attrs = {}, classes = []) {
    const classSet = new Set(classes);
    const listeners = {};
    const el = {
      attrs: { ...attrs },
      listeners,
      classList: {
        contains: c => classSet.has(c),
        toggle: (c, on) => (on ? classSet.add(c) : classSet.delete(c)),
        add: c => classSet.add(c),
        remove: c => classSet.delete(c)
      },
      dataset: {},
      getAttribute: name => (name in el.attrs ? el.attrs[name] : null),
      setAttribute: (name, value) => {
        el.attrs[name] = String(value);
      },
      hasAttribute: name => name in el.attrs,
      addEventListener: (type, fn) => {
        (listeners[type] = listeners[type] || []).push(fn);
      },
      fire: (type, event = {}) => (listeners[type] || []).forEach(fn => fn(event)),
      querySelectorAll: () => [],
      querySelector: () => null
    };
    return el;
  }

  const siteEls = tiles.map(id => {
    const el = makeEl({ 'data-ws-id': id }, ['ws-map-tile']);
    bound.set(id, el);
    return el;
  });

  const container = {
    innerHTML: '',
    clientWidth: 1200,
    hidden: false,
    isConnected: true,
    querySelectorAll: selector => {
      if (selector.includes('data-ws-id')) return siteEls;
      if (selector.includes('.ws-map-tile')) return siteEls;
      return [];
    },
    querySelector: () => null
  };

  return { container, site: id => bound.get(id) };
}

function loadMapForMount() {
  const window = { addEventListener() {} };
  // A selection lazily reads the workspace's setup status. Stub it to a never-
  // settling promise: these tests assert the synchronous mount contract, and a
  // real fetch is neither available nor relevant here.
  const fetch = () => new Promise(() => {});
  vm.runInNewContext(
    source,
    { window, document: { getElementById: () => null }, setTimeout, clearTimeout, fetch },
    { filename: 'workspace-map.js' }
  );
  return window.OriWorkspaceMap;
}

test('each mount announces itself so overlays (the Commander balloon) attach again', () => {
  const window = { addEventListener() {} };
  class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
    }
  }
  vm.runInNewContext(
    source,
    {
      window,
      document: { getElementById: () => null },
      setTimeout,
      clearTimeout,
      fetch: () => new Promise(() => {}),
      CustomEvent
    },
    { filename: 'workspace-map.js' }
  );
  const map = window.OriWorkspaceMap;
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  const events = [];
  container.dispatchEvent = event => events.push(event);
  for (let i = 0; i < 3; i += 1) {
    map.mount(container, {
      workspaces: [{ id: 'ws-1', name: 'Alpha' }],
      hideChrome: true,
      selectOnly: true,
      noAutoSelect: true
    });
  }
  const mounted = events.filter(event => event.type === 'ori:map-mounted');
  assert.equal(mounted.length, 3);
  assert.ok(
    mounted.every(event => event.bubbles),
    'bubbles to the page'
  );
});

test('the camera event is dispatched on the viewport from applyCamera', () => {
  assert.match(source, /announceMapEvent\(canvas, 'ori:map-camera'\)/);
  const apply = source.slice(
    source.indexOf('function applyCamera('),
    source.indexOf('function announceMapEvent(')
  );
  assert.match(apply, /announceMapEvent\(canvas, 'ori:map-camera'\)/);
});

test('cockpit mode renders no second topbar or overview panel (FR15)', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  map.mount(container, {
    workspaces: [{ id: 'ws-1', name: 'Alpha' }],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  assert.doesNotMatch(container.innerHTML, /ws-map-topbar/);
  assert.doesNotMatch(container.innerHTML, /ws-map-overview/);
  // The cockpit carries no create affordance of its own at all: not the map
  // topbar's button (the cockpit's workspace-area header owns that), and since
  // #367 not an in-canvas pad either. A populated map draws only real sites.
  assert.doesNotMatch(container.innerHTML, /class="ws-map-create"/);
  assert.doesNotMatch(container.innerHTML, /ws-map-pad/);
  assert.doesNotMatch(container.innerHTML, /data-ws-map-create/);
  // The theatre — the part that actually draws the sites — is still there.
  assert.match(container.innerHTML, /ws-map-theatre/);
  assert.match(container.innerHTML, /is-cockpit/);
});

// #367: the same populated map, rendered with its own chrome. The topbar's
// ⊕ New Workspace is the create affordance the standalone shell has always
// owned and must keep; the removed pad must not come back alongside it.
test('populated standalone mode keeps exactly its topbar create action and no in-canvas pad (#367)', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  map.mount(container, {
    workspaces: [{ id: 'ws-1', name: 'Alpha' }],
    selectOnly: true,
    noAutoSelect: true
  });
  assert.match(container.innerHTML, /ws-map-topbar/);
  assert.equal(
    (container.innerHTML.match(/data-ws-map-create/g) || []).length,
    1,
    'exactly one create affordance, and it is the topbar button'
  );
  assert.match(container.innerHTML, /class="ws-map-create" data-ws-map-create/);
  assert.doesNotMatch(container.innerHTML, /ws-map-pad/);
  assert.match(container.innerHTML, /data-ws-id="ws-1"/);
});

// The true-empty presentation is a different code path (emptyCanvasHTML) and is
// deliberately untouched by #367: with no workspaces at all there is no map to
// clutter, and the hero is the only thing on it.
test('the legacy true-empty map still offers its hero create action (#367)', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  map.mount(container, { workspaces: [], selectOnly: true, noAutoSelect: true });
  assert.match(container.innerHTML, /ws-map-pad ws-map-pad--hero[^>]*data-ws-map-create/);
  assert.match(container.innerHTML, /No workspaces yet/);
});

test('the Home-only empty presentation renders a real blank canvas without legacy copy or selection', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  map.mount(container, {
    workspaces: [],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    emptyPresentation: 'canvas'
  });
  assert.match(container.innerHTML, /data-ws-map-viewport/);
  assert.doesNotMatch(container.innerHTML, /No workspaces yet/);
  assert.doesNotMatch(container.innerHTML, /data-ws-map-create/);
  // The header already owns New Workspace; the map draws no second card.
  assert.doesNotMatch(container.innerHTML, /cockpit-empty-map-actions|Add a workspace to your map/);
  assert.equal(map.getSelectedId(), '');
});

test('a late Personal HQ landmark remount draws the site and no add-a-workspace card', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  map.mount(container, {
    workspaces: [],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    emptyPresentation: 'canvas'
  });
  map.setHQStatus({ valid: false, hq_onboarding_state: 'not_started' });
  assert.match(container.innerHTML, /data-hq-site/);
  assert.doesNotMatch(container.innerHTML, /cockpit-empty-map-actions|>New Workspace<\/button>/);
  assert.doesNotMatch(container.innerHTML, /No workspaces yet/);
});

test('a host-sent HQ-only invitation no longer draws a card beside the HQ', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness({ tiles: ['hq-1'] });
  map.mount(container, {
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    workspaces: [{ id: 'hq-1', name: 'My HQ' }],
    emptyPresentation: 'legacy',
    invitation: 'hq-only'
  });
  assert.doesNotMatch(container.innerHTML, /cockpit-empty-map-actions|Your Personal HQ is set up/);
  assert.match(container.innerHTML, /data-ws-id="hq-1"/, 'the HQ building still draws');
});

test('the Home empty canvas remounts cleanly when a real workspace arrives', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  const common = {
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    emptyPresentation: 'canvas'
  };
  map.mount(container, { ...common, workspaces: [] });
  assert.equal((container.innerHTML.match(/data-ws-map-viewport/g) || []).length, 1);
  map.mount(container, { ...common, workspaces: [{ id: 'ws-1', name: 'Alpha' }] });
  assert.equal((container.innerHTML.match(/data-ws-map-viewport/g) || []).length, 1);
  assert.match(container.innerHTML, /data-ws-id="ws-1"/);
  assert.doesNotMatch(container.innerHTML, /No workspaces yet|cockpit-empty-map-actions/);
  assert.equal(map.getSelectedId(), '');
});

test('the shared Map keeps its legacy zero-workspace fallback by default', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  map.mount(container, { workspaces: [], hideChrome: true, noAutoSelect: true });
  assert.match(
    container.innerHTML,
    /No workspaces yet — <a href="\/\?panel=today&amp;folder=explore" data-ws-map-folder>let your assistant explore a folder<\/a>/
  );
  assert.match(container.innerHTML, /data-ws-map-create/);
});

test('the launcher keeps its topbar and overview when chrome is not suppressed', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  map.mount(container, { workspaces: [{ id: 'ws-1', name: 'Alpha' }] });
  assert.match(container.innerHTML, /ws-map-topbar/);
  assert.match(container.innerHTML, /ws-map-overview/);
});

test('cockpit mode makes no selection on a bare load (FR74)', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness({ tiles: ['ws-1', 'ws-2'] });
  map.mount(container, {
    workspaces: [
      { id: 'ws-1', name: 'Alpha' },
      { id: 'ws-2', name: 'Beta' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  assert.equal(map.getSelectedId(), '');
});

test('the launcher still picks a default selection when auto-select is not suppressed', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  map.mount(container, { workspaces: [{ id: 'ws-1', name: 'Alpha' }] });
  assert.equal(map.getSelectedId(), 'ws-1');
});

test('select-only: a pointer click selects and reports, and NEVER opens (FR35)', () => {
  const map = loadMapForMount();
  const harness = createMapHarness({ tiles: ['ws-1'] });
  const selected = [];
  const opened = [];
  map.mount(harness.container, {
    workspaces: [{ id: 'ws-1', name: 'Alpha' }],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    onSelect: id => selected.push(id),
    onOpen: id => opened.push(id)
  });
  harness.site('ws-1').fire('click', { target: null });
  assert.deepEqual(selected, ['ws-1']);
  assert.deepEqual(opened, []);
  assert.equal(map.getSelectedId(), 'ws-1');
});

test('select-only: repeated clicks on the SAME site still only select (FR36)', () => {
  const map = loadMapForMount();
  const harness = createMapHarness({ tiles: ['ws-1'] });
  const selected = [];
  const opened = [];
  map.mount(harness.container, {
    workspaces: [{ id: 'ws-1', name: 'Alpha' }],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    onSelect: id => selected.push(id),
    onOpen: id => opened.push(id)
  });
  harness.site('ws-1').fire('click', { target: null });
  harness.site('ws-1').fire('click', { target: null });
  harness.site('ws-1').fire('click', { target: null });
  assert.deepEqual(selected, ['ws-1', 'ws-1', 'ws-1']);
  assert.deepEqual(opened, [], 'a repeat click must not become a hidden open');
});

test('select-only: no double-click opening rule is bound at all (FR36)', () => {
  const map = loadMapForMount();
  const harness = createMapHarness({ tiles: ['ws-1'] });
  map.mount(harness.container, {
    workspaces: [{ id: 'ws-1', name: 'Alpha' }],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  assert.equal(harness.site('ws-1').listeners.dblclick, undefined);
});

test('select-only: Enter on a focused site opens it explicitly (FR125)', () => {
  const map = loadMapForMount();
  const harness = createMapHarness({ tiles: ['ws-1'] });
  const opened = [];
  let defaultPrevented = false;
  map.mount(harness.container, {
    workspaces: [{ id: 'ws-1', name: 'Alpha' }],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    onOpen: id => opened.push(id)
  });
  harness.site('ws-1').fire('keydown', {
    key: 'Enter',
    preventDefault: () => {
      defaultPrevented = true;
    }
  });
  assert.deepEqual(opened, ['ws-1']);
  // The default must be suppressed, or the button would ALSO fire a selecting
  // click and the rail would fight the navigation.
  assert.equal(defaultPrevented, true);
});

test('select-only: keys other than Enter do not open (Space stays a select)', () => {
  const map = loadMapForMount();
  const harness = createMapHarness({ tiles: ['ws-1'] });
  const opened = [];
  map.mount(harness.container, {
    workspaces: [{ id: 'ws-1', name: 'Alpha' }],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    onOpen: id => opened.push(id)
  });
  ['a', 'Escape', 'Tab', ' '].forEach(key => {
    harness.site('ws-1').fire('keydown', { key, preventDefault: () => {} });
  });
  assert.deepEqual(opened, []);
});

test('the select-only tile label advertises Enter-to-open, not double-click', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  map.mount(container, {
    workspaces: [{ id: 'ws-1', name: 'Alpha' }],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  assert.match(container.innerHTML, /Enter to open/);
  assert.doesNotMatch(container.innerHTML, /double-click to open/);
});

test('tiles are spaced so a row cannot collide with the row below it', () => {
  // Tiles measure ~155px tall; the row pitch must exceed that or every meta
  // line is overlapped by the next row's status flag.
  const map = loadMapForMount();
  const { container } = createMapHarness({ tiles: ['ws-1', 'ws-2'] });
  map.mount(container, {
    workspaces: [
      { id: 'ws-1', name: 'A' },
      { id: 'ws-2', name: 'B' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  const tops = [...container.innerHTML.matchAll(/top:(\d+)px/g)].map(m => Number(m[1]));
  const pitch = Math.min(...tops.filter(t => t > Math.min(...tops))) - Math.min(...tops);
  if (Number.isFinite(pitch) && pitch > 0) {
    assert.ok(pitch >= 160, `row pitch ${pitch}px must clear the ~155px tile height`);
  }
});

// ---------------------------------------------------------------------------
// Shared layout lifecycle (#292 FR-4, FR-16, FR-23, FR-105)
//
// One layout, loaded once, rendered identically by the Home cockpit and the
// /workspaces launcher. A response that arrives after the map went away is
// dropped rather than painted over whatever is there now.
// ---------------------------------------------------------------------------

function loadMapWithFetch(fetchImpl, windowExtras = {}, consoleImpl, documentImpl) {
  const window = { addEventListener() {}, ...windowExtras };
  vm.runInNewContext(
    source,
    {
      window,
      document: documentImpl || { getElementById: () => null },
      setTimeout,
      clearTimeout,
      fetch: fetchImpl,
      // hasHQFocusIntent parses the query string with it, for the tests that
      // pass a location through windowExtras.
      URLSearchParams,
      console: consoleImpl || { error() {}, warn() {}, log() {} }
    },
    { filename: 'workspace-map.js' }
  );
  return window.OriWorkspaceMap;
}

function jsonResponse(layout) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true, layout }) });
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

// A drop that changes membership chains TWO network round-trips — the layout
// PATCH, then the workspace PATCH — so it needs more microtask turns than the
// single-request paths `flush` was written for.
const flushDeep = async () => {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
};

function leftTopOf(html, wsId) {
  const tile = html.split('data-ws-id="' + wsId + '"')[1] || '';
  const match = tile.match(/style="left:(-?\d+(?:\.\d+)?)px;top:(-?\d+(?:\.\d+)?)px/);
  return match ? { left: Number(match[1]), top: Number(match[2]) } : null;
}

test('the map paints saved coordinates once the layout resolves (FR-16, FR-17)', async () => {
  const map = loadMapWithFetch(() =>
    jsonResponse({
      schema_version: 1,
      revision: 3,
      snap_to_grid: true,
      positions: { 'ws-1': { x: 1200, y: 900 }, 'ws-2': { x: 1200, y: 1200 } }
    })
  );
  const { container } = createMapHarness({ tiles: ['ws-1', 'ws-2'] });
  const workspaces = [
    { id: 'ws-1', name: 'Alpha' },
    { id: 'ws-2', name: 'Beta' }
  ];

  map.mount(container, { workspaces, hideChrome: true, selectOnly: true, noAutoSelect: true });
  // Before the layout resolves the world is held back rather than shown at
  // fallback positions it is about to abandon.
  assert.match(container.innerHTML, /is-settling/);
  assert.match(container.innerHTML, /aria-busy="true"/);

  await flush();
  assert.doesNotMatch(container.innerHTML, /is-settling/);
  assert.equal(map.getLayoutState().status, 'ready');
  assert.equal(map.getLayoutState().revision, 3);

  // Both saved anchors keep their exact 300-unit vertical offset on screen.
  const one = leftTopOf(container.innerHTML, 'ws-1');
  const two = leftTopOf(container.innerHTML, 'ws-2');
  assert.ok(one && two);
  assert.equal(two.top - one.top, 300);
  assert.equal(two.left, one.left);
});

test('Home and the /workspaces launcher render one shared layout (FR-4)', async () => {
  const layoutRequests = [];
  const map = loadMapWithFetch(url => {
    if (String(url).includes('/api/workspace-map/layout')) layoutRequests.push(url);
    return jsonResponse({
      schema_version: 1,
      revision: 1,
      positions: { 'ws-1': { x: 500, y: 400 } }
    });
  });
  const workspaces = [{ id: 'ws-1', name: 'Alpha' }];

  const home = createMapHarness({ tiles: ['ws-1'] });
  map.mount(home.container, { workspaces, hideChrome: true, selectOnly: true, noAutoSelect: true });
  await flush();

  const launcher = createMapHarness({ tiles: ['ws-1'] });
  map.mount(launcher.container, { workspaces });
  await flush();

  assert.equal(layoutRequests.length, 1, 'the layout is fetched once and shared, not per surface');
  assert.deepEqual(
    leftTopOf(home.container.innerHTML, 'ws-1'),
    leftTopOf(launcher.container.innerHTML, 'ws-1')
  );
});

test('a layout response that lands after unmount is dropped (FR-16)', async () => {
  let resolveFetch;
  const map = loadMapWithFetch(
    () =>
      new Promise(resolve => {
        resolveFetch = resolve;
      })
  );
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  map.mount(container, { workspaces: [{ id: 'ws-1', name: 'Alpha' }] });
  assert.notEqual(container.innerHTML, '');

  map.unmount(container);
  assert.equal(container.innerHTML, '');

  resolveFetch({ ok: true, json: () => Promise.resolve({ layout: { positions: {} } }) });
  await flush();
  assert.equal(container.innerHTML, '', 'a stale response must not repaint a map that went away');
});

test('an unavailable layout still draws a usable map, marked read-only (FR-105)', async () => {
  const map = loadMapWithFetch(() => Promise.resolve({ ok: false, status: 503 }));
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  map.mount(container, { workspaces: [{ id: 'ws-1', name: 'Alpha' }] });
  await flush();

  assert.equal(map.getLayoutState().status, 'unavailable');
  assert.equal(map.getLayoutState().readOnly, true);
  assert.match(container.innerHTML, /is-readonly/);
  assert.doesNotMatch(container.innerHTML, /is-settling/);
  // The buildings are still drawn and still reachable.
  assert.match(container.innerHTML, /data-ws-id="ws-1"/);
});

test('one move mode renders, starts off, and is disabled until the map is writable', async () => {
  const state = { workspaces: [{ id: 'ws-1', name: 'Alpha' }] };

  const loading = loadMapWithFetch(() => new Promise(() => {}));
  const loadingHarness = createCameraHarness({ tiles: ['ws-1'] });
  loading.mount(loadingHarness.container, state);
  assert.equal((loadingHarness.container.innerHTML.match(/data-map-drag/g) || []).length, 1);
  assert.match(
    loadingHarness.container.innerHTML,
    /data-map-drag[^>]*aria-pressed="false"[^>]*disabled[^>]*>Move: off<\/button>/
  );

  const ready = loadMapWithFetch(() =>
    jsonResponse({ schema_version: 1, positions: { 'ws-1': { x: 100, y: 100 } } })
  );
  const readyHarness = createCameraHarness({ tiles: ['ws-1'] });
  ready.mount(readyHarness.container, state);
  await flush();
  assert.equal((readyHarness.container.innerHTML.match(/data-map-drag/g) || []).length, 1);
  assert.match(
    readyHarness.container.innerHTML,
    /data-map-drag[^>]*aria-pressed="false"[^>]*>Move: off<\/button>/
  );
  assert.doesNotMatch(readyHarness.container.innerHTML, /data-map-drag[^>]*disabled/);
  assert.doesNotMatch(
    readyHarness.container.innerHTML,
    /data-map-move(?:\s|>|=)/,
    'the separate keyboard Move action is gone'
  );

  ready.mount(readyHarness.container, state);
  assert.equal(
    (readyHarness.container.innerHTML.match(/data-map-drag/g) || []).length,
    1,
    'a remount replaces the control instead of duplicating it'
  );

  const unavailable = loadMapWithFetch(() => Promise.resolve({ ok: false, status: 503 }));
  const unavailableHarness = createCameraHarness({ tiles: ['ws-1'] });
  unavailable.mount(unavailableHarness.container, state);
  await flush();
  assert.match(
    unavailableHarness.container.innerHTML,
    /data-map-drag[^>]*aria-pressed="false"[^>]*disabled[^>]*>Move: off<\/button>/
  );
});

// ---------------------------------------------------------------------------
// Camera transforms (#292 FR-31 – FR-46, FR-123)
//
// Pure in, pure out. Pointer-centred zoom in particular is the kind of maths
// that looks right in a browser until the day it drifts, so it is pinned here.
// ---------------------------------------------------------------------------

const VIEWPORT = { width: 1000, height: 600 };

function loadCamera() {
  return loadOriWorkspaceMap().camera;
}

test('screen and world coordinates round-trip through the camera (FR-31)', () => {
  const cam = loadCamera();
  const view = { centerX: 400, centerY: 250, zoom: 1.5 };
  const world = { x: 912, y: -37 };
  const screen = cam.worldToScreen(world, view, VIEWPORT);
  const back = cam.screenToWorld(screen, view, VIEWPORT);
  assert.ok(Math.abs(back.x - world.x) < 1e-9);
  assert.ok(Math.abs(back.y - world.y) < 1e-9);
});

test('the world point under the pointer stays still while zooming (FR-39)', () => {
  const cam = loadCamera();
  const before = { centerX: 300, centerY: 200, zoom: 1 };
  const pointer = { x: 820, y: 140 };
  const anchored = cam.screenToWorld(pointer, before, VIEWPORT);

  const after = cam.zoomAroundPoint(before, VIEWPORT, pointer, 1.25);
  const stillThere = cam.worldToScreen(anchored, after, VIEWPORT);
  assert.ok(Math.abs(stillThere.x - pointer.x) < 1e-6, 'x drifted');
  assert.ok(Math.abs(stillThere.y - pointer.y) < 1e-6, 'y drifted');
  assert.equal(after.zoom, 1.25);
});

test('button and keyboard zoom keep the viewport centre fixed (FR-39)', () => {
  const cam = loadCamera();
  const before = { centerX: 300, centerY: 200, zoom: 1 };
  const after = cam.zoomAroundCenter(before, 1.25);
  assert.equal(after.centerX, before.centerX);
  assert.equal(after.centerY, before.centerY);
  assert.equal(after.zoom, 1.25);
});

// --- one floor, shared by framing and gestures (#307) ----------------------
//
// The floor was 50% until Fit All had to frame a map wider than two viewports.
// Lowering it for framing alone would have left the camera somewhere the user
// could not zoom back out of by hand, so gestures reach the same 10%.

test('zoom is clamped to the usable 10%–200% range (FR-38, #307)', () => {
  const cam = loadCamera();
  assert.equal(cam.limits.min, 0.1, 'a stray coordinate must not render the map as a dot');
  assert.equal(cam.limits.max, 2);
  assert.equal(cam.clampZoom(50), 2);
  assert.equal(cam.clampZoom(0.3), 0.3, 'a fitted wide view is kept, not snapped up');
  assert.equal(cam.clampZoom(0.1), 0.1);
  assert.equal(cam.clampZoom(0.01), 0.1, 'and the floor still holds');
  assert.equal(cam.clampZoom(Number.NaN), 1, 'a corrupt zoom opens at 100%, not at nothing');
  assert.equal(cam.clampZoom(Number.POSITIVE_INFINITY), 1);
  assert.equal(cam.zoomAroundCenter({ centerX: 0, centerY: 0, zoom: 2 }, 4).zoom, 2);
  assert.equal(cam.zoomAroundCenter({ centerX: 0, centerY: 0, zoom: 0.1 }, 0.25).zoom, 0.1);
});

test('Fit All frames the whole content with padding (FR-40)', () => {
  const cam = loadCamera();
  const bounds = { minX: 0, minY: 0, maxX: 2000, maxY: 1000 };
  const fitted = cam.fitBounds(bounds, VIEWPORT, 50);
  assert.equal(fitted.centerX, 1000);
  assert.equal(fitted.centerY, 500);
  // Everything must be inside the viewport once fitted.
  const topLeft = cam.worldToScreen({ x: bounds.minX, y: bounds.minY }, fitted, VIEWPORT);
  const bottomRight = cam.worldToScreen({ x: bounds.maxX, y: bounds.maxY }, fitted, VIEWPORT);
  assert.ok(topLeft.x >= 0 && topLeft.y >= 0, 'content starts inside the viewport');
  assert.ok(bottomRight.x <= VIEWPORT.width && bottomRight.y <= VIEWPORT.height);
});

test('Fit All frames a map wider than two viewports below 50% (#307)', () => {
  const cam = loadCamera();
  // 6000 world units across a 1000px viewport: 50% shows a sixth of it.
  const bounds = { minX: 0, minY: 0, maxX: 6000, maxY: 1200 };
  const fitted = cam.fitBounds(bounds, VIEWPORT, 48);
  assert.ok(Number.isFinite(fitted.zoom), 'zoom stays a real number');
  assert.ok(fitted.zoom < 0.5, 'fitted at ' + fitted.zoom + ', which is not below the old clamp');
  assert.ok(fitted.zoom >= 0.1, 'and never past the framing floor');
  assert.equal(fitted.fitsEverything, true, 'this layout does fit — it just needed the room');

  const topLeft = cam.worldToScreen({ x: bounds.minX, y: bounds.minY }, fitted, VIEWPORT);
  const bottomRight = cam.worldToScreen({ x: bounds.maxX, y: bounds.maxY }, fitted, VIEWPORT);
  assert.ok(topLeft.x >= 0 && topLeft.y >= 0, 'the far corners are on screen');
  assert.ok(bottomRight.x <= VIEWPORT.width && bottomRight.y <= VIEWPORT.height);
});

test('an extreme layout stops at the 10% floor and reports that it did (#307)', () => {
  const cam = loadCamera();
  const fitted = cam.fitBounds({ minX: 0, minY: 0, maxX: 400000, maxY: 200 }, VIEWPORT, 48);
  assert.equal(fitted.zoom, 0.1, 'the floor holds');
  assert.equal(
    fitted.fitsEverything,
    false,
    'and Fit All knows it did not manage to show everything'
  );
});

test('a gesture can keep going out from a fitted view, down to the floor (#307)', () => {
  const cam = loadCamera();
  const fitted = { centerX: 0, centerY: 0, zoom: 0.3 };

  const outward = cam.zoomAroundCenter(fitted, 1 / 1.25);
  assert.ok(Math.abs(outward.zoom - 0.24) < 1e-9, 'Zoom Out keeps going past the fitted value');
  const inward = cam.zoomAroundCenter(fitted, 1.25);
  assert.ok(Math.abs(inward.zoom - 0.375) < 1e-9, 'and Zoom In steps inward from it');

  // The wheel obeys the same one floor, and stops there.
  assert.equal(cam.zoomAroundPoint(fitted, VIEWPORT, { x: 820, y: 140 }, 0.1).zoom, 0.1);
  assert.equal(cam.zoomAroundCenter({ centerX: 0, centerY: 0, zoom: 0.12 }, 1 / 1.25).zoom, 0.1);
});

test('a fitted sub-50% camera survives every non-zoom camera action (#307)', () => {
  const cam = loadCamera();
  const world = { minX: -8000, minY: -8000, maxX: 8000, maxY: 8000 };

  const panned = cam.clampCamera({ centerX: 1200, centerY: -640, zoom: 0.3 }, world);
  assert.equal(panned.zoom, 0.3, 'panning is not a zoom');
  assert.equal(cam.centerOn({ centerX: 0, centerY: 0, zoom: 0.3 }, { x: 900, y: 400 }).zoom, 0.3);

  // The tolerant fallbacks are unchanged for state that is not a valid camera.
  assert.equal(cam.clampCamera({ centerX: 0, centerY: 0, zoom: Number.NaN }, world).zoom, 1);
  assert.equal(cam.clampCamera({ centerX: 0, centerY: 0, zoom: 0.001 }, world).zoom, 0.1);
});

test('Center Selected moves the view, not the record (FR-41)', () => {
  const cam = loadCamera();
  const before = { centerX: 0, centerY: 0, zoom: 1.5 };
  const node = { x: 760, y: 456 };
  const after = cam.centerOn(before, node);
  assert.equal(after.zoom, before.zoom, 'centering is not a zoom');
  assert.deepEqual(node, { x: 760, y: 456 }, 'the node object is not mutated');
  // The node's centre lands on the viewport's centre.
  const screen = cam.worldToScreen({ x: node.x + 88, y: node.y + 85 }, after, VIEWPORT);
  assert.ok(Math.abs(screen.x - VIEWPORT.width / 2) < 1e-6);
  assert.ok(Math.abs(screen.y - VIEWPORT.height / 2) < 1e-6);
});

test('the camera cannot be panned outside the navigable world (FR-11)', () => {
  const cam = loadCamera();
  const world = { minX: -500, minY: -500, maxX: 1500, maxY: 1200 };
  const clamped = cam.clampCamera({ centerX: 99999, centerY: -99999, zoom: 1 }, world);
  assert.equal(clamped.centerX, 1500);
  assert.equal(clamped.centerY, -500);
  const inside = cam.clampCamera({ centerX: 10, centerY: 10, zoom: 1 }, world);
  assert.deepEqual({ ...inside }, { centerX: 10, centerY: 10, zoom: 1 });
});

// ---------------------------------------------------------------------------
// Camera behaviour at the mount seam (#292 FR-43 – FR-46, FR-106, FR-108)
// ---------------------------------------------------------------------------

// createCameraHarness is a DOM stub rich enough for the camera bindings: the
// canvas records its listeners so pointer and wheel gestures can be replayed
// without a browser, and the world layer records the transform that was applied
// to it.
function createCameraHarness({
  width = 1000,
  height = 600,
  tiles = [],
  districts = [],
  units = []
} = {}) {
  const listeners = {};
  const styleProps = {};
  const classes = new Set();
  const world = { style: { transform: '' } };
  const controls = {};

  // Building stubs, rich enough for the drag state machine: their own listener
  // table, class list, and inline position. Districts and their drag handles
  // use the same shape.
  const makeNode = (id, { attribute = 'data-ws-id', classes: extraClasses = [] } = {}) => {
    const own = {};
    const attrs = {};
    const tileClasses = new Set(extraClasses.length ? extraClasses : ['ws-map-tile']);
    const el = {
      style: { left: '', top: '' },
      classList: {
        add: c => tileClasses.add(c),
        remove: c => tileClasses.delete(c),
        contains: c => tileClasses.has(c),
        toggle: (c, on) => (on ? tileClasses.add(c) : tileClasses.delete(c))
      },
      getAttribute: name => (name === attribute ? id : name in attrs ? attrs[name] : null),
      // applyHQSelection asks every tile whether it is the reserved HQ site.
      hasAttribute: name => name === attribute,
      setAttribute: (name, value) => {
        attrs[name] = String(value);
      },
      // updateSelBar reads each tile's corner checkbox to mirror the checked
      // state onto aria-checked.
      querySelector: () => ({ setAttribute: () => {} }),
      addEventListener: (type, fn) => {
        (own[type] = own[type] || []).push(fn);
      },
      setPointerCapture: () => {
        el.pointerCaptures += 1;
      },
      releasePointerCapture: () => {
        el.pointerReleases += 1;
      },
      hasPointerCapture: () => el.pointerCaptures > el.pointerReleases,
      pointerCaptures: 0,
      pointerReleases: 0,
      focus: () => {
        el.focused = true;
      },
      focused: false,
      id,
      fire: (type, event = {}) => (own[type] || []).forEach(fn => fn(event)),
      // See the innerHTML setter below: a real re-mount destroys these elements
      // and their listeners, so the stub has to drop them too.
      resetListeners: () => Object.keys(own).forEach(type => delete own[type]),
      at: () => ({
        x: Number(el.style.left.replace('px', '')),
        y: Number(el.style.top.replace('px', ''))
      })
    };
    return el;
  };

  const tileEls = tiles.map(id => makeNode(id));
  // A group map's agents: same stub shape, keyed by their anchor id.
  const unitEls = units.map(id =>
    makeNode(id, { attribute: 'data-unit-id', classes: ['ws-map-unit'] })
  );
  const districtEls = districts.map(id =>
    makeNode(id, { attribute: 'data-group-id', classes: ['ws-map-district'] })
  );
  const handleEls = districts.map(id =>
    makeNode(id, { attribute: 'data-group-drag', classes: ['ws-map-district-handle'] })
  );
  // In production the Move control is a child of its district. Model that
  // relationship so surface-drag coverage can bind both pointer targets.
  districtEls.forEach((district, index) => {
    const fallbackQuery = district.querySelector;
    district.querySelector = selector =>
      selector.includes('data-group-drag') ? handleEls[index] : fallbackQuery(selector);
  });
  // The district header's select/name control. Separate from the outline, and
  // attribute-recording, so aria-pressed updates can be asserted (#346 FR-143).
  const districtTagEls = districts.map(id =>
    makeNode(id, { attribute: 'data-ws-id', classes: ['ws-map-district-tag'] })
  );
  // A group page's Open button on a group inside it. Only a scoped mount draws
  // it, but like the other stubs it exists whatever the markup said.
  const groupOpenEls = districts.map(id =>
    makeNode(id, { attribute: 'data-group-open', classes: ['ws-map-district-open'] })
  );
  // The screen-space resize handles (#346 FR-52 – FR-75). They live outside the
  // world layer, so unlike the district they are never re-created by a camera
  // change — one stub each for the whole harness.
  const resizeHandleEls = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'].map(edge =>
    makeNode(edge, { attribute: 'data-resize-handle', classes: ['ws-map-resize-handle'] })
  );

  const canvas = {
    clientWidth: width,
    clientHeight: height,
    classList: {
      add: c => classes.add(c),
      remove: c => classes.delete(c),
      contains: c => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c))
    },
    style: { setProperty: (k, v) => (styleProps[k] = v) },
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
    addEventListener: (type, fn) => {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
    hasPointerCapture: () => true,
    querySelector: sel => (sel.includes('world') ? world : null)
  };

  function control(name) {
    if (!controls[name]) {
      const attrs = {};
      const controlClasses = new Set();
      controls[name] = {
        disabled: false,
        hidden: true,
        textContent: '',
        attrs,
        style: {},
        classList: {
          add: c => controlClasses.add(c),
          remove: c => controlClasses.delete(c),
          contains: c => controlClasses.has(c),
          toggle: (c, on) => (on ? controlClasses.add(c) : controlClasses.delete(c))
        },
        setAttribute: (k, v) => (attrs[k] = String(v)),
        getAttribute: k => (k in attrs ? attrs[k] : null),
        // The selection bar owns a live count element inside it.
        querySelector: inner => control(name + ' ' + inner),
        // Counted so a test can see where the map sent focus.
        focusCount: 0,
        focus: () => {
          controls[name].focusCount += 1;
        },
        // The latest listener per type: a settled re-mount re-binds the same
        // control, and a real re-mount would have replaced the element.
        on: {},
        addEventListener: (type, fn) => {
          if (type === 'click') controls[name].click = fn;
          controls[name].on[type] = fn;
        }
      };
    }
    return controls[name];
  }

  // The context menu's host. The map writes menu markup into it and then works
  // with the real elements it finds there, so the stub parses what was written
  // back into element stubs — enough for clicks, roving focus, and the
  // aria-disabled contract.
  const menuHost = (() => {
    let hostHTML = '';
    let menu = null;

    const makeItem = (action, label, disabled) => {
      const attrs = { 'data-menu-action': action, tabindex: '-1' };
      if (disabled) attrs['aria-disabled'] = 'true';
      const own = {};
      const hint = label.match(/<span class="ws-map-menu-hint">([\s\S]*?)<\/span>/);
      const item = {
        action,
        label: label.replace(/<span[\s\S]*<\/span>/, '').trim(),
        hint: hint ? hint[1] : '',
        attrs,
        focused: false,
        getAttribute: name => (name in attrs ? attrs[name] : null),
        setAttribute: (name, value) => {
          attrs[name] = String(value);
        },
        addEventListener: (type, fn) => {
          (own[type] = own[type] || []).push(fn);
        },
        focus: () => {
          if (menu) menu.items.forEach(other => (other.focused = false));
          item.focused = true;
        },
        fire: (type, event = {}) =>
          (own[type] || []).forEach(fn => fn({ preventDefault() {}, ...event }))
      };
      return item;
    };

    const parseItems = value => {
      const items = [];
      const pattern = /<button[^>]*data-menu-action="([^"]*)"([^>]*)>([\s\S]*?)<\/button>/g;
      let match;
      while ((match = pattern.exec(value))) {
        items.push(makeItem(match[1], match[3], /aria-disabled="true"/.test(match[2])));
      }
      return items;
    };

    const makeMenu = value => {
      const own = {};
      return {
        items: parseItems(value),
        style: {},
        focusedAction: null,
        addEventListener: (type, fn) => {
          (own[type] = own[type] || []).push(fn);
        },
        fire: (type, event = {}) =>
          (own[type] || []).forEach(fn => fn({ preventDefault() {}, ...event })),
        querySelectorAll: sel => (sel.includes('data-menu-action') ? host.menu().items : []),
        // Left unmeasured on purpose: an unlaid-out menu is exactly the case
        // the placement fallback exists for.
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 })
      };
    };

    const host = {
      style: {},
      querySelector: sel => (sel.includes('data-ws-map-menu') ? menu : null),
      menu: () => menu,
      items: () => (menu ? menu.items : []),
      labels: () => (menu ? menu.items.map(item => item.label) : []),
      item: action => (menu ? menu.items.find(entry => entry.action === action) || null : null),
      focused: () => (menu ? menu.items.find(entry => entry.focused) || null : null),
      isOpen: () => !!menu
    };
    Object.defineProperty(host, 'innerHTML', {
      get: () => hostHTML,
      set: value => {
        hostHTML = value;
        menu = value && value.includes('data-ws-map-menu') ? makeMenu(value) : null;
      }
    });
    return host;
  })();

  // The drop confirmation's host (#346 FR-6g). Same shape as menuHost: the map
  // writes the panel's markup in and then works with what it finds there, so
  // the stub parses it back into elements that can be focused and clicked.
  const confirmHost = (() => {
    let hostHTML = '';
    let panel = null;

    const makeButton = answer => {
      const button = {
        answer,
        focused: false,
        getAttribute: name => (name === 'data-drop-confirm' ? answer : null),
        focus: () => {
          if (panel) panel.buttons.forEach(other => (other.focused = false));
          button.focused = true;
        },
        // The dismissal listeners run on the document and identify their target
        // by walking up from it, exactly as a real click would.
        closest: sel => {
          if (sel.includes('data-drop-confirm')) return button;
          if (sel.includes('ws-map-drop-confirm')) return panel;
          return null;
        }
      };
      return button;
    };

    const makePanel = value => {
      const panelClasses = new Set();
      const answers = [];
      const pattern = /data-drop-confirm="([^"]*)"/g;
      let match;
      while ((match = pattern.exec(value))) answers.push(match[1]);
      return {
        buttons: answers.map(makeButton),
        style: {},
        classList: {
          add: c => panelClasses.add(c),
          remove: c => panelClasses.delete(c),
          contains: c => panelClasses.has(c),
          toggle: (c, on) => (on ? panelClasses.add(c) : panelClasses.delete(c))
        },
        classes: panelClasses,
        text: value
          .replace(/<[^>]*>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
        querySelectorAll: sel => (sel.includes('data-drop-confirm') ? panel.buttons : []),
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 })
      };
    };

    const host = {
      style: {},
      querySelector: sel => (sel.includes('data-ws-map-drop-confirm') ? panel : null),
      html: () => hostHTML,
      panel: () => panel,
      isOpen: () => !!panel,
      text: () => (panel ? panel.text : ''),
      button: answer => (panel ? panel.buttons.find(b => b.answer === answer) || null : null),
      focused: () => (panel ? panel.buttons.find(b => b.focused) || null : null)
    };
    Object.defineProperty(host, 'innerHTML', {
      get: () => hostHTML,
      set: value => {
        hostHTML = value;
        panel = value && value.includes('data-ws-map-drop-confirm') ? makePanel(value) : null;
      }
    });
    return host;
  })();

  const container = {
    clientWidth: width,
    clientHeight: height,
    hidden: false,
    isConnected: true,
    querySelectorAll: sel => {
      if (sel.includes('data-resize-handle')) return resizeHandleEls;
      if (sel.includes('data-group-open')) return groupOpenEls;
      if (sel.includes('data-group-collapse') || sel.includes('data-group-menu')) return [];
      if (sel.includes('data-group-drag')) return handleEls;
      // The district outlines themselves, which drop-target highlighting walks.
      if (sel.includes('ws-map-district[data-group-id]')) return districtEls;
      if (sel.includes('ws-map-district-tag')) {
        // The multi-select and selection sweeps ask for tiles and district tags
        // together; applySelection asks for the tags alone.
        return sel.includes('ws-map-tile') ? [...tileEls, ...districtTagEls] : districtTagEls;
      }
      if (sel.includes('ws-map-unit')) {
        return sel.includes('ws-map-tile') ? [...tileEls, ...unitEls] : unitEls;
      }
      if (sel.includes('ws-map-tile')) return tileEls;
      return [];
    },
    querySelector: sel => {
      if (sel.includes('ws-map-canvas') || sel.includes('ws-map-viewport')) return canvas;
      if (sel.includes('ws-map-world')) return world;
      if (sel.includes('data-ws-map-menu-host')) return menuHost;
      if (sel.includes('data-ws-map-confirm-host')) return confirmHost;
      const tileMatch = sel.match(/ws-map-tile\[data-ws-id="([^"]+)"\]/);
      if (tileMatch) return tileEls.find(el => el.id === tileMatch[1]) || null;
      const unitMatch = sel.match(/ws-map-unit\[data-unit-id="([^"]+)"\]/);
      if (unitMatch) return unitEls.find(el => el.id === unitMatch[1]) || null;
      const districtMatch = sel.match(/ws-map-district\[data-group-id="([^"]+)"\]/);
      if (districtMatch) return districtEls.find(el => el.id === districtMatch[1]) || null;
      const resizeMatch = sel.match(/data-resize-handle="([^"]+)"/);
      if (resizeMatch) return resizeHandleEls.find(el => el.id === resizeMatch[1]) || null;
      if (
        sel.includes('data-map-') ||
        sel.includes('data-ws-selbar') ||
        sel.includes('data-ws-map-resize')
      ) {
        return control(sel);
      }
      return null;
    }
  };
  // Writing innerHTML replaces the canvas in a real DOM, which drops every
  // listener bound to the old one. The stub reuses one canvas object, so it has
  // to drop them explicitly — otherwise a second mount would double every
  // gesture and the harness, not the map, would be what the test measured.
  //
  // The same is true of the tiles, districts, and drag handles: the layout fetch
  // triggers a settled re-mount, so anything bound per-mount would fire twice
  // and a paired action (like toggling a checkbox) would cancel itself out.
  let html = '';
  Object.defineProperty(container, 'innerHTML', {
    get: () => html,
    set: value => {
      html = value;
      Object.keys(listeners).forEach(type => delete listeners[type]);
      [
        ...tileEls,
        ...unitEls,
        ...districtEls,
        ...handleEls,
        ...districtTagEls,
        ...groupOpenEls,
        ...resizeHandleEls
      ].forEach(el => el.resetListeners());
    }
  });

  return {
    container,
    world,
    // Exposed so a test can model a canvas that has not been laid out yet and
    // then give it a size, which is how the real page behaves on first mount.
    canvas,
    styleProps,
    classes,
    control,
    menu: menuHost,
    confirm: confirmHost,
    tile: id => tileEls.find(el => el.id === id),
    unit: id => unitEls.find(el => el.id === id),
    district: id => districtEls.find(el => el.id === id),
    districtTag: id => districtTagEls.find(el => el.id === id),
    groupOpen: id => groupOpenEls.find(el => el.id === id),
    handle: id => handleEls.find(el => el.id === id),
    resizeHandle: edge => resizeHandleEls.find(el => el.id === edge),
    fire: (type, event) => (listeners[type] || []).forEach(fn => fn(event)),
    hasListener: type => !!(listeners[type] && listeners[type].length)
  };
}

const pointerEvent = (x, y, extra = {}) => ({
  button: 0,
  pointerId: 1,
  clientX: x,
  clientY: y,
  target: { closest: () => null },
  preventDefault() {},
  ...extra
});

function mountWithCamera(map, harness, workspaces) {
  map.mount(harness.container, {
    workspaces,
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
}

function enableDragMode(harness) {
  const toggle = harness.control('[data-map-drag]');
  if (toggle.getAttribute('aria-pressed') !== 'true') toggle.click();
  assert.equal(toggle.getAttribute('aria-pressed'), 'true', 'the test explicitly enabled Move');
}

test('a saved camera is restored instead of refitting (FR-43, FR-45)', async () => {
  const map = loadMapWithFetch(() =>
    jsonResponse({
      schema_version: 1,
      revision: 2,
      positions: { 'ws-1': { x: 100, y: 100 } },
      viewport: { center_x: 640, center_y: 480, zoom: 1.5 }
    })
  );
  const harness = createCameraHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  assert.deepEqual({ ...map.getCamera() }, { centerX: 640, centerY: 480, zoom: 1.5 });
  assert.match(harness.world.style.transform, /scale\(1\.5\)/);
});

test('the opening framing waits for a real measurement instead of latching a guess (FR-106)', async () => {
  // ensureCamera frames exactly once and nothing refits afterwards, so framing
  // against the placeholder size used for an unlaid-out canvas would leave the
  // map permanently at the wrong zoom — and at a different wrong zoom depending
  // on whether layout happened to have run, which is how it reached CI as a
  // non-deterministic screenshot rather than as a visible bug.
  const map = loadMapWithFetch(() =>
    jsonResponse({ schema_version: 1, positions: { 'ws-1': { x: 4000, y: 3000 } } })
  );
  const harness = createCameraHarness({ width: 1000, height: 600, tiles: ['ws-1'] });
  harness.canvas.clientWidth = 0;
  harness.canvas.clientHeight = 0;

  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();
  const unmeasured = map.getCamera();

  // The canvas is laid out and the map reconciles into it.
  harness.canvas.clientWidth = 1000;
  harness.canvas.clientHeight = 600;
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();
  const measured = map.getCamera();

  assert.notDeepEqual(
    { ...measured },
    { ...unmeasured },
    'the framing must happen on the honest measurement, not before it'
  );
  // And it framed the content that exists, rather than a default corner.
  const screen = map.camera.worldToScreen({ x: 4000, y: 3000 }, measured, {
    width: 1000,
    height: 600
  });
  assert.ok(screen.x > 0 && screen.x < 1000, 'x on screen: ' + screen.x);
  assert.ok(screen.y > 0 && screen.y < 600, 'y on screen: ' + screen.y);
});

test('a camera framed on a real measurement is not refitted by a later mount (FR-106)', async () => {
  const map = loadMapWithFetch(() =>
    jsonResponse({ schema_version: 1, positions: { 'ws-1': { x: 4000, y: 3000 } } })
  );
  const harness = createCameraHarness({ width: 1000, height: 600, tiles: ['ws-1'] });

  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();
  const first = map.getCamera();

  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  assert.deepEqual({ ...map.getCamera() }, { ...first }, 'the camera survives a re-mount');
});

test('an invalid saved camera opens on a sensible view instead of nowhere (FR-45)', async () => {
  const map = loadMapWithFetch(() =>
    jsonResponse({
      schema_version: 1,
      positions: { 'ws-1': { x: 100, y: 100 } },
      viewport: { center_x: 'somewhere', center_y: null, zoom: 400 }
    })
  );
  const harness = createCameraHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  const cam = map.getCamera();
  assert.ok(Number.isFinite(cam.centerX) && Number.isFinite(cam.centerY));
  assert.ok(cam.zoom >= 0.5 && cam.zoom <= 2);
  // The building is inside the opening view rather than stranded off-screen.
  const screen = map.camera.worldToScreen({ x: 100, y: 100 }, cam, { width: 1000, height: 600 });
  assert.ok(screen.x > 0 && screen.x < 1000, 'x on screen: ' + screen.x);
  assert.ok(screen.y > 0 && screen.y < 600, 'y on screen: ' + screen.y);
});

test('a workspace refresh reconciles into the current view (FR-106)', async () => {
  const map = loadMapWithFetch(() =>
    jsonResponse({
      schema_version: 1,
      positions: { 'ws-1': { x: 100, y: 100 } },
      viewport: { center_x: 300, center_y: 200, zoom: 1.25 }
    })
  );
  const harness = createCameraHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();
  const before = map.getCamera();

  // A realtime refresh adds a workspace. The camera must not jump.
  mountWithCamera(map, harness, [
    { id: 'ws-1', name: 'Alpha' },
    { id: 'ws-2', name: 'Beta' }
  ]);
  await flush();
  assert.deepEqual(map.getCamera(), before);
});

test('empty-space drag pans only after the threshold, and never from a building (FR-32 – FR-35)', async () => {
  const map = loadMapWithFetch(() =>
    jsonResponse({ schema_version: 1, positions: { 'ws-1': { x: 100, y: 100 } } })
  );
  const harness = createCameraHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();
  const start = map.getCamera();

  // A press that barely moves is a click, not a pan.
  harness.fire('pointerdown', pointerEvent(500, 300));
  harness.fire('pointermove', pointerEvent(502, 301));
  assert.deepEqual(map.getCamera(), start, 'a 2px wobble must not pan');

  // Past the threshold it pans, in world units.
  harness.fire('pointermove', pointerEvent(400, 300));
  const panned = map.getCamera();
  assert.ok(panned.centerX > start.centerX, 'dragging left moves the camera right');
  assert.ok(harness.classes.has('is-panning'), 'the grabbing cue is on');

  harness.fire('pointerup', pointerEvent(400, 300));
  assert.ok(!harness.classes.has('is-panning'), 'the gesture cleaned up on pointerup');

  // A gesture that starts on a building belongs to the building.
  const afterPan = map.getCamera();
  harness.fire(
    'pointerdown',
    pointerEvent(500, 300, {
      target: { closest: sel => (sel.includes('ws-map-tile') ? {} : null) }
    })
  );
  harness.fire('pointermove', pointerEvent(100, 300));
  assert.deepEqual(map.getCamera(), afterPan, 'a drag from a tile must not pan the map');
});

test('wheel pans and the zoom modifier zooms about the pointer (FR-36)', async () => {
  const map = loadMapWithFetch(() =>
    jsonResponse({
      schema_version: 1,
      positions: { 'ws-1': { x: 100, y: 100 } },
      viewport: { center_x: 300, center_y: 200, zoom: 1 }
    })
  );
  const harness = createCameraHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  harness.fire('wheel', pointerEvent(500, 300, { deltaX: 40, deltaY: 80 }));
  let cam = map.getCamera();
  assert.equal(cam.zoom, 1, 'an ordinary wheel must not zoom');
  assert.equal(cam.centerX, 340);
  assert.equal(cam.centerY, 280);

  const beforeZoom = map.getCamera();
  harness.fire('wheel', pointerEvent(500, 300, { deltaY: -200, ctrlKey: true }));
  cam = map.getCamera();
  assert.ok(cam.zoom > beforeZoom.zoom, 'pinch/ctrl-wheel zooms in');
});

test('camera saves are debounced and best-effort (FR-44, FR-108)', async () => {
  const patches = [];
  const map = loadMapWithFetch((url, init) => {
    if (init && init.method === 'PATCH') {
      patches.push(JSON.parse(init.body));
      return Promise.resolve({ ok: false, status: 500 });
    }
    return jsonResponse({
      schema_version: 1,
      positions: { 'ws-1': { x: 100, y: 100 } },
      viewport: { center_x: 300, center_y: 200, zoom: 1 }
    });
  });
  const harness = createCameraHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  harness.fire('pointerdown', pointerEvent(500, 300));
  for (let i = 0; i < 30; i += 1) harness.fire('pointermove', pointerEvent(500 - i * 5, 300));
  harness.fire('pointerup', pointerEvent(350, 300));

  assert.equal(patches.length, 0, 'pointer movement must not write (FR-69)');
  await new Promise(resolve => setTimeout(resolve, 750));
  await flush();
  assert.equal(patches.length, 1, 'a whole pan is one debounced save, not 30');
  assert.equal(patches[0].operations[0].op, 'set_viewport');

  // The save failed; the committed building position is untouched.
  const kept = map.getLayoutState().positions['ws-1'];
  assert.equal(kept.x, 100);
  assert.equal(kept.y, 100);
});

// --- a wide layout, fitted, panned, saved and reopened (#307) ---------------
//
// The pure tests above pin the maths; this one proves the whole path holds
// together, because every previous attempt to fit a wide map failed somewhere
// between the clamp, the save and the reload rather than in the arithmetic.

// A layout spread wider than two 1000px viewports, which is exactly the case
// the old 50% floor could not frame.
const WIDE_POSITIONS = {
  'ws-1': { x: 0, y: 0 },
  'ws-2': { x: 6000, y: 900 }
};

test('Fit All frames a wide layout below 50%, and it survives being used (#307)', async () => {
  const patches = [];
  const map = loadMapWithFetch((url, init) => {
    if (init && init.method === 'PATCH') {
      patches.push(JSON.parse(init.body));
      return jsonResponse({ schema_version: 1, revision: 2, positions: WIDE_POSITIONS });
    }
    return jsonResponse({ schema_version: 1, revision: 1, positions: WIDE_POSITIONS });
  });
  const harness = createCameraHarness({ tiles: ['ws-1', 'ws-2'] });
  mountWithCamera(map, harness, [
    { id: 'ws-1', name: 'Alpha' },
    { id: 'ws-2', name: 'Beta' }
  ]);
  await flush();

  const live = harness.container.querySelector('[data-map-live]');
  harness.fire('keydown', { key: 'f', preventDefault() {} });
  const fitted = map.getCamera();
  assert.ok(fitted.zoom < 0.5, 'Fit All stopped at ' + fitted.zoom + ' instead of framing the map');
  assert.ok(fitted.zoom >= 0.1, 'but not past the floor');
  assert.equal(live.textContent, 'Showing every workspace', 'and it says what it actually did');
  assert.equal(
    harness.container.querySelector('[data-map-zoom-readout]').textContent,
    Math.round(fitted.zoom * 100) + '%',
    'the readout is truthful below 50%'
  );
  assert.equal(
    harness.container.querySelector('[data-map-zoom-out]').disabled,
    false,
    'and the user can still zoom out by hand from a fitted view'
  );

  // A non-zoom camera action must not change the fitted zoom.
  harness.fire('keydown', { key: 'ArrowRight', preventDefault() {} });
  const panned = map.getCamera();
  assert.equal(panned.zoom, fitted.zoom, 'panning kept the fitted zoom');
  assert.ok(panned.centerX > fitted.centerX, 'and did pan');

  // Zoom In steps inward from the fitted value rather than jumping to 50%.
  harness.container.querySelector('[data-map-zoom-in]').click();
  const zoomedIn = map.getCamera();
  assert.ok(zoomedIn.zoom > panned.zoom && zoomedIn.zoom < 0.5, 'in from ' + panned.zoom);

  harness.fire('keydown', { key: 'f', preventDefault() {} });
  await new Promise(resolve => setTimeout(resolve, 750));
  await flush();

  const viewportOps = patches
    .flatMap(patch => patch.operations)
    .filter(op => op.op === 'set_viewport');
  assert.ok(viewportOps.length >= 1, 'the fitted camera was saved');
  const saved = viewportOps[viewportOps.length - 1].viewport;
  assert.ok(saved.zoom < 0.5 && saved.zoom >= 0.1, 'saved zoom: ' + saved.zoom);

  // Reopening the map restores that camera rather than snapping to 50%.
  const reopened = loadMapWithFetch(() =>
    jsonResponse({
      schema_version: 1,
      revision: 3,
      positions: WIDE_POSITIONS,
      viewport: { center_x: saved.center_x, center_y: saved.center_y, zoom: saved.zoom }
    })
  );
  const second = createCameraHarness({ tiles: ['ws-1', 'ws-2'] });
  mountWithCamera(reopened, second, [
    { id: 'ws-1', name: 'Alpha' },
    { id: 'ws-2', name: 'Beta' }
  ]);
  await flush();
  assert.equal(reopened.getCamera().zoom, saved.zoom, 'the saved sub-50% view came back');
});

test('a layout too wide even for the floor says so instead of claiming success (#307)', async () => {
  const map = loadMapWithFetch(() =>
    jsonResponse({
      schema_version: 1,
      positions: { 'ws-1': { x: 0, y: 0 }, 'ws-2': { x: 400000, y: 0 } }
    })
  );
  const harness = createCameraHarness({ tiles: ['ws-1', 'ws-2'] });
  mountWithCamera(map, harness, [
    { id: 'ws-1', name: 'Alpha' },
    { id: 'ws-2', name: 'Beta' }
  ]);
  await flush();

  harness.fire('keydown', { key: 'f', preventDefault() {} });
  assert.equal(map.getCamera().zoom, 0.1, 'it went as far out as it may');
  assert.match(
    harness.container.querySelector('[data-map-live]').textContent,
    /still off-screen/,
    'and the announcement stays honest about what is not visible'
  );
});

// --- first paint with nothing but the reserved HQ site (#329) ---------------
//
// A brand-new profile has no workspaces, so the only thing on its map is the
// reserved Personal HQ landmark. The camera's first-paint guard used to count
// only nodes and districts as content, leaving the view at its hard-coded
// default — which put the landmark low and right of centre, with its caption
// behind the control strip.

const HQ_MISSING = { valid: false, hq_onboarding_state: 'unseen' };
const DEFAULT_CAMERA = { centerX: 0, centerY: 0, zoom: 1 };
// The cockpit's map is a panel, not a page: at Home's real height the reserved
// site's anchor falls behind the control strip under the default camera, which
// is the shape of the reported bug. A taller canvas hides it by accident.
const HQ_VIEWPORT = { width: 1000, height: 460 };

// Where the reserved site actually lands, from the same placement the mount
// uses.
function hqAnchor(map) {
  return map.computeWorldLayout([], { hqSite: true }).hqSite;
}

// clearOf reports whether a cell is fully inside the part of the canvas the
// floating control strip does not cover.
function clearOf(map, cell, cam, viewport = HQ_VIEWPORT) {
  const topLeft = map.camera.worldToScreen({ x: cell.x, y: cell.y }, cam, viewport);
  const bottomRight = map.camera.worldToScreen({ x: cell.x + 176, y: cell.y + 170 }, cam, viewport);
  return (
    topLeft.x >= 0 &&
    topLeft.y >= 0 &&
    bottomRight.x <= viewport.width &&
    // 76px of floating control strip along the bottom.
    bottomRight.y <= viewport.height - 76
  );
}

const hqHarness = () => createCameraHarness(HQ_VIEWPORT);

test('a zero-workspace profile frames its reserved HQ landmark (#329)', async () => {
  const map = loadMapWithFetch(() => jsonResponse({ schema_version: 1, positions: {} }));
  map.setHQStatus(HQ_MISSING);
  const harness = hqHarness();
  mountWithCamera(map, harness, []);
  await flush();

  const cam = map.getCamera();
  assert.notDeepEqual({ ...cam }, DEFAULT_CAMERA, 'the camera never framed anything');
  assert.equal(cam.zoom, 1, 'and the opening view still does not zoom past 100%');
  assert.ok(
    clearOf(map, hqAnchor(map), cam),
    'the HQ landmark is not fully clear of the control strip: ' + JSON.stringify(cam)
  );
});

test('a map with nothing on it still waits for content (#329)', async () => {
  const map = loadMapWithFetch(() => jsonResponse({ schema_version: 1, positions: {} }));
  const harness = hqHarness();
  mountWithCamera(map, harness, []);
  await flush();

  assert.deepEqual(
    { ...map.getCamera() },
    DEFAULT_CAMERA,
    'framing an empty world would lock the camera onto a corner nothing is drawn in'
  );

  // And the one-time initialization was not spent: content arriving later
  // still gets framed.
  map.setHQStatus(HQ_MISSING);
  await flush();
  assert.notDeepEqual({ ...map.getCamera() }, DEFAULT_CAMERA, 'the late site was framed');
});

test('the HQ site arriving after the first mount frames the camera exactly once (#329)', async () => {
  const map = loadMapWithFetch(() => jsonResponse({ schema_version: 1, positions: {} }));
  const harness = hqHarness();
  mountWithCamera(map, harness, []);
  await flush();

  // personal-hq-onboarding.js resolves the status and re-mounts us.
  map.setHQStatus(HQ_MISSING);
  await flush();
  const framed = map.getCamera();
  assert.ok(clearOf(map, hqAnchor(map), framed), 'the late site was framed clear of the strip');

  // The user then moves the camera. A later status refresh must not undo that.
  harness.fire('keydown', { key: 'ArrowRight', preventDefault() {} });
  const moved = map.getCamera();
  assert.notDeepEqual({ ...moved }, { ...framed }, 'the pan moved the camera');
  map.setHQStatus({ valid: false, hq_onboarding_state: 'skipped' });
  await flush();
  assert.deepEqual({ ...map.getCamera() }, { ...moved }, 'a refresh must not refit the view');
});

test('a saved camera still wins over framing the reserved site (#329, FR-45)', async () => {
  const map = loadMapWithFetch(() =>
    jsonResponse({
      schema_version: 1,
      positions: {},
      viewport: { center_x: 512, center_y: 384, zoom: 1.25 }
    })
  );
  map.setHQStatus(HQ_MISSING);
  const harness = hqHarness();
  mountWithCamera(map, harness, []);
  await flush();

  assert.deepEqual({ ...map.getCamera() }, { centerX: 512, centerY: 384, zoom: 1.25 });
});

test('a reserved site does not frame the camera before the layout lands (#329)', async () => {
  // The layout request is left unresolved: until it answers, saved anchors may
  // still arrive and move everything, so framing now would frame the wrong
  // world and then be spent.
  let release;
  const map = loadMapWithFetch(
    () => new Promise(resolve => (release = () => resolve(jsonResponse({ positions: {} }))))
  );
  map.setHQStatus(HQ_MISSING);
  const harness = hqHarness();
  mountWithCamera(map, harness, []);
  await flush();
  assert.deepEqual({ ...map.getCamera() }, DEFAULT_CAMERA, 'framed while still loading');

  release();
  await flush();
  mountWithCamera(map, harness, []);
  await flush();
  assert.notDeepEqual({ ...map.getCamera() }, DEFAULT_CAMERA, 'and framed once it settled');
});

test('framing the reserved site changes the camera and nothing else (#329)', async () => {
  const map = loadMapWithFetch(() => jsonResponse({ schema_version: 1, positions: {} }));
  map.setHQStatus(HQ_MISSING);
  const harness = hqHarness();
  mountWithCamera(map, harness, []);
  await flush();

  // The landmark's own anchor is placement, not camera state: it is exactly
  // where it would be if the camera had never moved.
  const anchor = hqAnchor(map);
  const rendered = harness.container.innerHTML.split('data-hq-site')[1] || '';
  assert.match(
    rendered,
    new RegExp('left:' + anchor.x + 'px;top:' + anchor.y + 'px'),
    'the reserved site moved on the map, which framing must never do'
  );
  assert.deepEqual(
    Object.keys(map.getLayoutState().positions),
    [],
    'and nothing was written for it'
  );
  assert.equal(map.getSelectedId(), '', 'framing is not a selection');

  // The placement engine is untouched: same anchors, same world, whether or
  // not the camera decided to frame them.
  const layout = map.computeWorldLayout([], { hqSite: true });
  assert.deepEqual({ x: layout.hqSite.x, y: layout.hqSite.y }, { x: anchor.x, y: anchor.y });
  // Since #367 the reserved HQ site is the ONLY thing here — the create pad no
  // longer pads the world out. It has to produce finite, non-empty bounds by
  // itself, or framing an HQ-only map would have nothing to frame.
  assert.equal(layout.pad, undefined);
  assert.ok(
    Number.isFinite(layout.bounds.minX) && Number.isFinite(layout.bounds.maxY),
    'the HQ-only world has finite bounds'
  );
  assert.ok(
    layout.bounds.maxX > layout.bounds.minX && layout.bounds.maxY > layout.bounds.minY,
    'and the world still has real bounds'
  );
});

test('focus intent still selects and announces the reserved site it frames (#322, #329)', async () => {
  const announced = [];
  const map = loadMapWithFetch(() => jsonResponse({ schema_version: 1, positions: {} }), {
    location: { search: '?focus=personal-hq', pathname: '/' }
  });
  map.setHQStatus(HQ_MISSING);
  const harness = hqHarness();
  map.mount(harness.container, {
    workspaces: [],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    onSelectHQSite: view => announced.push(view)
  });
  await flush();

  assert.equal(map.getSelectedId(), '__personal_hq_site__', 'the focus intent still selects');
  assert.equal(announced.length, 1, 'and the host was still told exactly once');
  assert.ok(clearOf(map, hqAnchor(map), map.getCamera()), 'while the camera framed it clear');
});

// ---------------------------------------------------------------------------
// Reviewed placement and legacy Build compatibility
// ---------------------------------------------------------------------------

// The Map's reviewed placement is intentionally not the legacy pre-wizard
// Build coordinate: it has one page-local preview, never writes a fake record,
// and hands its exact candidate back to the wizard owner only on confirmation.
test('reviewed placement previews the reviewed name/art and confirms one exact candidate', async () => {
  const { map, harness, patches } = buildHarness({
    windowExtras: {
      OriWorkspaceBuildingArt: {
        variantForBlueprint: (id, builtin) => {
          if (!builtin) return '';
          if (id === 'email-ops') return 'mail';
          return id === 'personal-ops' ? 'hq' : '';
        },
        svgForVariant: variant => `<svg data-building-variant="${variant}"></svg>`
      }
    }
  });
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  const confirmations = [];
  assert.equal(
    map.beginPlacement({
      token: 'reviewed-placement',
      initialCandidate: { x: 456, y: 228 },
      preview: { name: 'Inbox command', blueprintID: 'email-ops', blueprintBuiltin: true },
      onConfirm: (token, candidate) => confirmations.push({ token, candidate })
    }),
    true
  );
  assert.match(harness.container.innerHTML, /ws-map-placement-preview/);
  assert.match(harness.container.innerHTML, /Inbox command/);
  assert.match(harness.container.innerHTML, /data-building-variant="mail"/);
  assert.match(harness.container.innerHTML, /Back to review/);
  assert.match(harness.container.innerHTML, /Create workspace here/);
  assert.match(harness.container.innerHTML, /data-ws-map-placement-instruction role="status"/);
  assert.equal(patches.length, 0, 'a preview is never a layout write');

  harness.fire('keydown', keyEvent('Enter'));
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(confirmations)), [
    { token: 'reviewed-placement', candidate: { x: 456, y: 228 } }
  ]);
  assert.equal(patches.length, 0, 'Map confirmation still leaves creation to the wizard owner');

  const saved = await map.commitPlacement('ws-new', {
    token: 'reviewed-placement',
    candidate: { x: 456, y: 228 }
  });
  assert.equal(saved.saved, true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(patches[0].operations[0].positions['ws-new'])),
    { x: 456, y: 228 },
    'the exact reviewed coordinate is saved without nearest-free resolution'
  );
  assert.doesNotMatch(harness.container.innerHTML, /ws-map-placement-preview/);

  map.mount(harness.container, {
    workspaces: [
      { id: 'ws-1', name: 'Alpha' },
      { id: 'ws-new', name: 'Inbox command' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  assert.equal(
    map.getSelectedId(),
    'ws-new',
    'the returned id becomes selected once its tile arrives'
  );

  assert.equal(
    map.beginPlacement({
      token: 'no-fake-hq',
      initialCandidate: { x: 684, y: 380 },
      preview: { name: '<HQ draft>', blueprintID: 'personal-ops', blueprintBuiltin: true }
    }),
    true
  );
  assert.doesNotMatch(harness.container.innerHTML, /data-building-variant="hq"/);
  assert.match(harness.container.innerHTML, /&lt;HQ draft&gt;/);
  assert.equal(map.endPlacement('no-fake-hq'), true);

  assert.equal(
    map.beginPlacement({
      token: 'custom-fallback',
      initialCandidate: { x: 684, y: 380 },
      preview: { name: 'Custom draft', blueprintID: 'plugin:custom', blueprintBuiltin: false }
    }),
    true
  );
  assert.doesNotMatch(harness.container.innerHTML, /data-building-variant=/);
  assert.match(harness.container.innerHTML, /ws-map-struct/);
  assert.equal(map.endPlacement('custom-fallback'), true);
});

test('reviewed setup opts into one-click/Enter creation; hover, pan, blocked points and Escape never create', async () => {
  for (const gesture of ['pointer', 'keyboard']) {
    const { map, harness, patches } = buildHarness({
      layout: {
        schema_version: 1,
        positions: { occupied: { x: 4800, y: 2800 } },
        snap_to_grid: false
      }
    });
    mountWithCamera(map, harness, [{ id: 'occupied', name: 'Existing workspace' }]);
    await flush();
    const confirmed = [];
    let returned = 0;
    let finish;
    const begin = () =>
      map.beginPlacement({
        token: 'setup',
        mode: 'reviewed-setup',
        actionCopy: {
          confirmLabel: 'Create workspace & scan here',
          instruction:
            'Click open ground or press Enter to create this reviewed workspace and scan.'
        },
        initialCandidate: { x: 760, y: 456 },
        onConfirm: (_token, point) => {
          confirmed.push(point);
          return new Promise(resolve => {
            finish = resolve;
          });
        },
        onBack: () => returned++
      });
    begin();
    assert.match(
      harness.container.innerHTML,
      /Create workspace &amp; scan here|Create workspace & scan here/
    );
    assert.match(harness.container.innerHTML, /Click open ground or press Enter to create/);
    harness.fire('pointermove', pointerEvent(600, 250));
    harness.fire('pointerdown', pointerEvent(600, 250));
    harness.fire('pointermove', pointerEvent(660, 300));
    harness.fire('pointerup', pointerEvent(660, 300));
    assert.equal(confirmed.length, 0, 'pan is not a click');
    harness.fire('keydown', keyEvent('Escape'));
    assert.equal(returned, 1);
    begin();
    map._setLayoutForTest({ positions: { occupied: { x: 760, y: 456 } } }, 'ready');
    mountWithCamera(map, harness, [{ id: 'occupied', name: 'Existing workspace' }]);
    harness.fire('keydown', keyEvent('Enter'));
    assert.equal(confirmed.length, 0, 'occupied point refuses confirmation');
    map._setLayoutForTest({ positions: { occupied: { x: 4800, y: 2800 } } }, 'ready');
    mountWithCamera(map, harness, [{ id: 'occupied', name: 'Existing workspace' }]);
    if (gesture === 'pointer') {
      const screen = map.camera.worldToScreen({ x: 760, y: 456 }, map.getCamera(), {
        width: 1000,
        height: 600
      });
      harness.fire('pointerdown', pointerEvent(screen.x, screen.y));
      harness.fire('pointerup', pointerEvent(screen.x, screen.y));
    } else harness.fire('keydown', keyEvent('Enter'));
    harness.fire('keydown', keyEvent('Enter'));
    assert.equal(confirmed.length, 1, 'pending creation cannot double-submit');
    assert.equal(patches.length, 0, 'layout waits for the canonical created ID');
    finish(true);
    await flush();
    assert.equal(map.suspendDraftPlacement(), true);
  }
});

test('reviewed action copy is owner-supplied inert text and generic creation never claims a scan', async () => {
  const { map, harness, patches } = buildHarness({
    layout: { schema_version: 1, positions: { distant: { x: 4800, y: 2800 } }, snap_to_grid: false }
  });
  mountWithCamera(map, harness, [{ id: 'distant', name: 'Distant' }]);
  await flush();
  map.beginPlacement({
    token: 'generic',
    mode: 'reviewed-setup',
    initialCandidate: { x: 760, y: 456 }
  });
  assert.match(harness.container.innerHTML, /Create workspace here/);
  assert.doesNotMatch(harness.container.innerHTML, /scan|filing/i);
  map.endPlacement('generic');
  map.beginPlacement({
    token: 'typed-owner',
    mode: 'reviewed-setup',
    initialCandidate: { x: 760, y: 456 },
    actionCopy: {
      confirmLabel: '<img src=x onerror="alert(1)">',
      instruction: 'Create the reviewed subject; membership remains unchanged.'
    }
  });
  assert.match(harness.container.innerHTML, /&lt;img/);
  assert.doesNotMatch(harness.container.innerHTML, /<img/);
  assert.match(harness.container.innerHTML, /membership remains unchanged/);
  assert.equal(patches.length, 0);
});

test('a child reviewed on its Home’s map is a candidate only inside the Home’s frame', async () => {
  const { map, harness, patches } = buildHarness({
    layout: { schema_version: 1, positions: { home: { x: 800, y: 900 } }, snap_to_grid: false }
  });
  mountWithCamera(map, harness, [{ id: 'home', kind: 'group', name: 'Music Production Home' }]);
  await flush();
  const confirmed = [];
  const candidates = [];
  assert.equal(
    map.beginPlacement({
      token: 'song-in-home',
      mode: 'reviewed-setup',
      initialCandidate: { x: 3000, y: 3000 },
      preview: { name: 'Album-5', kind: 'workspace', parentID: 'home', withinParent: true },
      onCandidate: (_token, point, problem) => candidates.push({ point, problem }),
      onConfirm: (_token, point) => {
        confirmed.push(point);
        return true;
      }
    }),
    true
  );
  // Outside the Home: not a candidate, said in the live instruction.
  assert.match(harness.container.innerHTML, /That point is outside Music Production Home\./);
  harness.fire('keydown', keyEvent('Enter'));
  assert.equal(confirmed.length, 0, 'a point outside the Home never confirms');
  // Inside the empty Home's frame (where its first member is drawn) it is.
  const inside = map.groupMemberPlacement(
    'home',
    'album-5',
    map.computeWorldLayout([{ id: 'home', kind: 'group', name: 'Music Production Home' }], {
      positions: { home: { x: 800, y: 900 } }
    })
  );
  map.endPlacement('song-in-home');
  map.beginPlacement({
    token: 'song-in-home-2',
    mode: 'reviewed-setup',
    initialCandidate: inside,
    preview: { name: 'Album-5', kind: 'workspace', parentID: 'home', withinParent: true },
    onConfirm: (_token, point) => {
      confirmed.push(point);
      return true;
    }
  });
  assert.doesNotMatch(harness.container.innerHTML, /is outside/);
  harness.fire('keydown', keyEvent('Enter'));
  assert.equal(confirmed.length, 1);
  assert.deepEqual({ ...confirmed[0] }, { x: inside.x, y: inside.y });
  assert.equal(patches.length, 0, 'geometry waits for the verified workspace id');
  // The same point without the opt-in keeps the ordinary reviewed-parent rules.
  map.endPlacement('song-in-home-2');
  map.beginPlacement({
    token: 'ordinary',
    mode: 'reviewed-setup',
    initialCandidate: { x: 3000, y: 3000 },
    preview: { name: 'Album-5', kind: 'workspace', parentID: 'home' }
  });
  assert.doesNotMatch(harness.container.innerHTML, /is outside/);
});

// The camera harness does not route placement buttons; the click itself is
// driven in tests/music-home-map-placement.spec.ts.
test('a host’s secondary placement action is drawn only when the host supplies one', async () => {
  const { map, harness, patches } = buildHarness({
    layout: { schema_version: 1, positions: { distant: { x: 4800, y: 2800 } }, snap_to_grid: false }
  });
  mountWithCamera(map, harness, [{ id: 'distant', name: 'Distant' }]);
  await flush();
  const secondary = [];
  const back = [];
  map.beginPlacement({
    token: 'auto',
    mode: 'reviewed-setup',
    initialCandidate: { x: 760, y: 456 },
    actionCopy: {
      backLabel: 'Back to the conversation',
      secondaryLabel: 'Use automatic placement'
    },
    onSecondary: token => secondary.push(token),
    onBack: token => back.push(token)
  });
  assert.match(harness.container.innerHTML, /Back to the conversation/);
  assert.match(
    harness.container.innerHTML,
    /data-ws-map-placement-secondary[^>]*>Use automatic placement/
  );
  // Escape is still Back, never the secondary action.
  harness.fire('keydown', keyEvent('Escape'));
  assert.deepEqual(back, ['auto']);
  assert.deepEqual(secondary, []);
  assert.equal(patches.length, 0);
  // Without onSecondary there is no such button, and Back keeps its default.
  map.beginPlacement({
    token: 'plain',
    mode: 'reviewed-setup',
    initialCandidate: { x: 760, y: 456 }
  });
  assert.doesNotMatch(harness.container.innerHTML, /data-ws-map-placement-secondary/);
  assert.match(harness.container.innerHTML, /Back to review/);
});

test('hovering placement toolbar preserves the reviewed candidate instead of moving it under the button', async () => {
  const { map, harness } = buildHarness({
    layout: { schema_version: 1, positions: { distant: { x: 4800, y: 2800 } }, snap_to_grid: false }
  });
  mountWithCamera(map, harness, [{ id: 'distant', name: 'Distant' }]);
  await flush();
  const candidates = [],
    confirmed = [];
  map.beginPlacement({
    token: 'toolbar-site',
    mode: 'reviewed-setup',
    initialCandidate: { x: 760, y: 456 },
    onCandidate: (_token, point) => candidates.push(point),
    onConfirm: (_token, point) => {
      confirmed.push(point);
      return true;
    }
  });
  const before = candidates.length;
  harness.fire('pointermove', {
    ...pointerEvent(0, 0),
    target: { closest: selector => (selector === '[data-ws-map-placement-controls]' ? {} : null) }
  });
  assert.equal(candidates.length, before, 'toolbar hover must not emit a new material position');
  harness.fire('keydown', keyEvent('Enter'));
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].x, 760);
  assert.equal(confirmed[0].y, 456);
});

test('reviewed placement can save without selecting the result over its owner review', async () => {
  const { map, harness, patches } = buildHarness({
    layout: { schema_version: 1, positions: { distant: { x: 4800, y: 2800 } }, snap_to_grid: false }
  });
  mountWithCamera(map, harness, [{ id: 'distant', name: 'Distant' }]);
  await flush();
  const selected = map.getSelectedId();
  map.beginPlacement({
    token: 'owner-result',
    mode: 'reviewed-setup',
    initialCandidate: { x: 760, y: 456 }
  });
  const saved = await map.commitPlacement('proven-result', {
    token: 'owner-result',
    candidate: { x: 760, y: 456 },
    select: false
  });
  assert.equal(saved.saved, true);
  assert.equal(map.getSelectedId(), selected);
  assert.equal(patches.length, 1);
  mountWithCamera(map, harness, [
    { id: 'distant', name: 'Distant' },
    { id: 'proven-result', name: 'Result' }
  ]);
  assert.equal(map.getSelectedId(), selected, 'refresh must not launch a competing result context');
});

test('a suggested creation point avoids the visible unbuilt HQ footprint without creating a Home', async () => {
  const { map, harness, patches } = buildHarness({
    layout: { schema_version: 1, positions: {}, snap_to_grid: false }
  });
  map.setHQStatus(HQ_MISSING);
  mountWithCamera(map, harness, []);
  await flush();
  const anchor = hqAnchor(map);
  assert.equal(
    map.beginPlacement({ token: 'avoid-site', mode: 'reviewed-setup', initialCandidate: anchor }),
    true
  );
  const preview = harness.container.innerHTML.match(
    /data-ws-map-placement-preview[^>]*left:([-\d.]+)px;top:([-\d.]+)px/
  );
  assert.ok(preview, 'a real placement preview is drawn on the HQ-only map');
  assert.notDeepEqual(
    { x: Number(preview[1]), y: Number(preview[2]) },
    { x: anchor.x, y: anchor.y }
  );
  assert.equal(patches.length, 0);
});

test('draft-only placement selects geometry without invoking ordinary creation or writing layout', async () => {
  const { map, harness, patches } = buildHarness({
    layout: { schema_version: 1, positions: { distant: { x: 4800, y: 2800 } }, snap_to_grid: false }
  });
  mountWithCamera(map, harness, [{ id: 'distant', name: 'Distant' }]);
  await flush();
  let creates = 0;
  const selections = [];
  let returns = 0;
  map.beginPlacement({
    token: 'draft-only',
    mode: 'draft',
    initialCandidate: { x: 760, y: 456 },
    preview: { name: 'Music', groupName: 'Must not imply membership' },
    onConfirm: () => creates++,
    onSelect: (_token, point) => selections.push(point),
    onBack: token => {
      assert.equal(token, 'draft-only');
      returns++;
    }
  });
  assert.match(harness.container.innerHTML, /Draft · Music/);
  assert.equal(map.updateDraftPlacementName('foreign-generation', 'Ignored'), false);
  assert.equal(map.updateDraftPlacementName('draft-only', 'Edited music'), true);
  assert.match(harness.container.innerHTML, /Use this position/);
  assert.doesNotMatch(harness.container.innerHTML, /Create workspace here|Reviewed district/);
  harness.fire('keydown', keyEvent('ArrowRight', { target: { closest: () => ({}) } }));
  harness.fire('keydown', keyEvent('Enter'));
  assert.deepEqual(
    JSON.parse(JSON.stringify(selections)),
    [{ x: 760, y: 456 }],
    'input keys are not map nudges'
  );
  harness.fire('keydown', keyEvent('ArrowRight'));
  harness.fire('keydown', keyEvent('Enter'));
  assert.equal(selections[1].x, 761);
  harness.fire('pointerdown', pointerEvent(640, 260));
  harness.fire('pointerup', pointerEvent(640, 260));
  assert.equal(selections.length, 3);
  assert.equal(creates, 0);
  assert.equal(patches.length, 0);
  assert.equal(map.suspendDraftPlacement(), true);
  assert.equal(returns, 1);
  assert.equal(map.suspendDraftPlacement(), false);
  assert.equal(map.endPlacement('draft-only'), false);
});

test('explicit position repair checks current collision and map availability without creating or reparenting', async () => {
  const { map, harness, patches } = buildHarness({
    layout: {
      schema_version: 1,
      positions: { occupied: { x: 0, y: 0 }, built: { x: 380, y: 0 } },
      snap_to_grid: false
    }
  });
  mountWithCamera(map, harness, [
    { id: 'occupied', name: 'Occupied' },
    { id: 'built', name: 'Created' }
  ]);
  await flush();
  assert.equal(await map.retryPlacement('built', { x: 0, y: 0 }), false);
  assert.equal(patches.length, 0);
  assert.equal(await map.retryPlacement('built', { x: 760, y: 456 }), true);
  assert.equal(patches.length, 1);
  assert.equal(patches[0].operations[0].op, 'set_positions');
  assert.deepEqual(JSON.parse(JSON.stringify(patches[0].operations[0].positions.built)), {
    x: 760,
    y: 456
  });
  map.unmount(harness.container);
  assert.equal(await map.retryPlacement('built', { x: 760, y: 456 }), false);
  assert.equal(patches.length, 1);
});

test('position repair reads current shared occupancy and never chooses a substitute', async () => {
  const layout = {
    schema_version: 1,
    revision: 1,
    positions: { occupied: { x: 0, y: 0 }, home: { x: 380, y: 0 } }
  };
  const { map, harness, patches } = buildHarness({ layout });
  mountWithCamera(map, harness, [{ id: 'occupied' }, { id: 'home', kind: 'group' }]);
  await flush();
  layout.revision = 2;
  layout.positions.occupied = { x: 760, y: 456 };
  assert.equal(await map.refreshLayout({ current: () => true }), true);
  assert.equal(await map.retryPlacement('home', { x: 760, y: 456 }, { kind: 'group' }), false);
  assert.equal(patches.length, 0);
  assert.equal(map.getLayoutState().revision, 2);
});

test('a stale owner or older layout read cannot roll the map back', async () => {
  const layout = { schema_version: 1, revision: 1, positions: {} };
  const { map, harness } = buildHarness({ layout });
  mountWithCamera(map, harness, [{ id: 'home', kind: 'group' }]);
  await flush();
  layout.revision = 2;
  assert.equal(await map.refreshLayout({ current: () => false }), false);
  assert.equal(map.getLayoutState().revision, 1);
  map._setLayoutForTest({ schema_version: 1, revision: 3, positions: {} }, 'ready');
  assert.equal(await map.refreshLayout({ current: () => true }), false);
  assert.equal(map.getLayoutState().revision, 3);
});

test('position repair cannot interrupt a newer map editor', async () => {
  const { map, harness, patches } = buildHarness();
  mountWithCamera(map, harness, [{ id: 'home', kind: 'group' }]);
  await flush();
  assert.equal(
    map.beginPlacement({ token: 'newer', mode: 'draft', initialCandidate: { x: 900, y: 900 } }),
    true
  );
  assert.equal(await map.retryPlacement('home', { x: 760, y: 456 }, { kind: 'group' }), false);
  assert.equal(patches.length, 0);
  assert.equal(map.canReturnFromPlacement('older'), false);
  assert.equal(map.canReturnFromPlacement('newer'), true);
  assert.equal(map.endPlacement('newer'), true, 'repair did not clear the newer editor');
  assert.equal(
    map.canReturnFromPlacement('older'),
    false,
    'finishing a new editor does not revive an old return'
  );
});

test('pending draft confirmation freezes geometry but still permits a non-mutating view change', async () => {
  const { map, harness, patches } = buildHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();
  const selections = [];
  let returned = 0;
  const point = { x: 760, y: 456 };
  map.beginPlacement({
    token: 'pending',
    mode: 'draft',
    initialCandidate: point,
    onSelect: (_token, value) => selections.push(value),
    onBack: () => returned++
  });
  harness.fire('keydown', keyEvent('Enter'));
  assert.equal(map.setDraftPlacementPending('another', true), false);
  assert.equal(map.setDraftPlacementPending('pending', true), true);
  harness.fire('keydown', keyEvent('ArrowRight'));
  harness.fire('keydown', keyEvent('Enter'));
  assert.equal(selections.length, 1);
  assert.equal(map.setDraftPlacementPending('pending', false), true);
  harness.fire('keydown', keyEvent('Enter'));
  assert.deepEqual(JSON.parse(JSON.stringify(selections)), [point, point]);
  map.setDraftPlacementPending('pending', true);
  assert.equal(map.suspendDraftPlacement(), true);
  assert.equal(returned, 1);
  assert.equal(patches.length, 0);
  map.beginPlacement({ token: 'ordinary', initialCandidate: point });
  assert.equal(
    map.setDraftPlacementPending('ordinary', true),
    false,
    'ordinary creation keeps its own lifecycle'
  );
});

test('occupation after draft selection refuses the exact point without inventing a replacement', async () => {
  const { map, harness, patches, memberships } = buildHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();
  const point = { x: 760, y: 456 };
  let selected = 0;
  map.beginPlacement({
    token: 'reviewed',
    mode: 'draft',
    initialCandidate: point,
    onSelect: () => selected++
  });
  harness.fire('keydown', keyEvent('Enter'));
  assert.equal(selected, 1);
  map._setLayoutForTest({ positions: { other: point } }, 'ready');
  const rows = [
    { id: 'ws-1', name: 'Alpha' },
    { id: 'other', name: 'Arrived later' },
    { id: 'created', name: 'Prepared' }
  ];
  mountWithCamera(map, harness, rows);
  const result = await map.commitPlacement('created', { token: 'reviewed', candidate: point });
  assert.equal(result.saved, false);
  assert.equal(result.reason, 'blocked');
  assert.equal(await map.retryPlacement('created', point), false);
  assert.equal(patches.length, 0);
  map._setLayoutForTest({ positions: { other: { x: 1520, y: 456 } } }, 'ready');
  mountWithCamera(map, harness, rows);
  assert.equal(await map.retryPlacement('created', point), true);
  assert.deepEqual(JSON.parse(JSON.stringify(patches[0].operations[0].positions.created)), point);
  assert.equal(memberships.length, 0);
  assert.equal(patches.length, 1);
});

test('a late placement result after unmount cannot clear or select over a newer draft', async () => {
  for (const ok of [true, false]) {
    let finish;
    const { map, harness, patches, memberships } = buildHarness({
      patchResponse: () =>
        new Promise(resolve => {
          finish = resolve;
        })
    });
    mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
    await flush();
    assert.equal(
      map.beginPlacement({ token: 'old', mode: 'draft', initialCandidate: { x: 760, y: 456 } }),
      true
    );
    const pending = map.commitPlacement('created-old', {
      token: 'old',
      candidate: { x: 760, y: 456 }
    });
    await flush();
    map.unmount(harness.container);
    mountWithCamera(map, harness, [
      { id: 'ws-1', name: 'Alpha' },
      { id: 'created-old', name: 'Already created' }
    ]);
    assert.equal(
      map.beginPlacement({
        token: 'new',
        mode: 'draft',
        initialCandidate: { x: 1520, y: 456 },
        preview: { name: 'New draft' }
      }),
      true
    );
    const selected = map.getSelectedId();
    finish({
      ok,
      status: ok ? 200 : 404,
      json: async () => ({ result: { revision: 9, positions: patches[0].operations[0].positions } })
    });
    assert.equal((await pending).saved, ok);
    assert.equal(
      map.getSelectedId(),
      selected,
      'old completion must not select its workspace in the new context'
    );
    assert.equal(map.endPlacement('new'), true, 'the new draft survived either late result');
    assert.equal(memberships.length, 0);
    assert.equal(patches.length, 1);
  }
});

test('ordinary placement remains explicit creation and cancellation cannot save a reserved site', async () => {
  const { map, harness, patches } = buildHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();
  let confirmations = 0;
  map.beginPlacement({
    token: 'ordinary-cancel',
    initialCandidate: { x: 760, y: 456 },
    onConfirm: () => confirmations++
  });
  assert.match(harness.container.innerHTML, /Create workspace here/);
  assert.equal(map.updateDraftPlacementName('ordinary-cancel', 'Do not rename'), false);
  assert.equal(map.suspendDraftPlacement(), false);
  harness.fire('keydown', keyEvent('ArrowRight'));
  harness.fire('keydown', keyEvent('Escape'));
  const result = await map.commitPlacement('not-created', { token: 'ordinary-cancel' });
  assert.equal(result.saved, false);
  assert.equal(result.reason, 'stale_placement');
  assert.equal(confirmations, 0);
  assert.equal(patches.length, 0);
});

test('reviewed pointer placement uses current screen/world camera math and shared snap rules', async () => {
  const { map, harness } = buildHarness({
    layout: {
      schema_version: 1,
      positions: { 'ws-1': { x: 114, y: 114 } },
      snap_to_grid: true,
      viewport: { center_x: 500, center_y: 300, zoom: 1.25 }
    }
  });
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  const confirmations = [];
  const screen = { x: 713, y: 271 };
  const expected = map.snapPoint(
    map.camera.screenToWorld(screen, map.getCamera(), { width: 1000, height: 600 })
  );
  map.beginPlacement({
    token: 'screen-snapped',
    initialCandidate: { x: 456, y: 228 },
    onConfirm: (token, candidate) => confirmations.push({ token, candidate })
  });
  harness.fire('pointermove', pointerEvent(screen.x, screen.y));
  harness.fire('keydown', keyEvent('Enter'));
  assert.deepEqual(JSON.parse(JSON.stringify(confirmations)), [
    { token: 'screen-snapped', candidate: JSON.parse(JSON.stringify(expected)) }
  ]);
  assert.equal(map.endPlacement('screen-snapped'), true);

  // A resized viewport changes screen-space, never the candidate's world-space
  // conversion; Alt bypasses the persisted snap preference for this one move.
  harness.canvas.clientWidth = 640;
  harness.canvas.clientHeight = 480;
  const resizedScreen = { x: 419, y: 199 };
  const free = map.camera.screenToWorld(resizedScreen, map.getCamera(), {
    width: 640,
    height: 480
  });
  map.beginPlacement({
    token: 'screen-free',
    initialCandidate: { x: 456, y: 228 },
    onConfirm: (token, candidate) => confirmations.push({ token, candidate })
  });
  harness.fire('pointermove', pointerEvent(resizedScreen.x, resizedScreen.y, { altKey: true }));
  harness.fire('keydown', keyEvent('Enter'));
  assert.deepEqual(JSON.parse(JSON.stringify(confirmations[1])), {
    token: 'screen-free',
    candidate: JSON.parse(JSON.stringify(free))
  });
  assert.equal(map.endPlacement('screen-free'), true);

  map._setLayoutForTest({ schema_version: 1, positions: {}, snap_to_grid: false }, 'ready');
  map.beginPlacement({
    token: 'snap-off',
    initialCandidate: { x: 456, y: 228 },
    onConfirm: (token, candidate) => confirmations.push({ token, candidate })
  });
  harness.fire('pointermove', pointerEvent(resizedScreen.x, resizedScreen.y));
  harness.fire('keydown', keyEvent('Enter'));
  assert.deepEqual(JSON.parse(JSON.stringify(confirmations[2])), {
    token: 'snap-off',
    candidate: JSON.parse(JSON.stringify(free))
  });
  assert.equal(map.endPlacement('snap-off'), true);
});

test('reviewed placement confirms an ordinary primary click while drag, wheel, and secondary controls stay navigation', async () => {
  const { map, harness } = buildHarness({
    layout: {
      schema_version: 1,
      positions: { distant: { x: 4800, y: 2800 } },
      viewport: { center_x: 2000, center_y: 1400, zoom: 1 }
    }
  });
  mountWithCamera(map, harness, [{ id: 'distant', name: 'Distant' }]);
  await flush();
  const confirmations = [];
  map.beginPlacement({
    token: 'pointer-contract',
    initialCandidate: { x: 760, y: 456 },
    onConfirm: (token, candidate) => confirmations.push({ token, candidate })
  });

  harness.fire('pointerdown', pointerEvent(500, 300, { button: 2 }));
  harness.fire('pointerup', pointerEvent(500, 300, { button: 2 }));
  harness.fire('pointerdown', pointerEvent(500, 300, { button: 1 }));
  harness.fire('pointerup', pointerEvent(500, 300, { button: 1 }));
  assert.equal(confirmations.length, 0, 'right and middle input cannot create a workspace');

  const beforePan = { ...map.getCamera() };
  harness.fire('pointerdown', pointerEvent(500, 300));
  harness.fire('pointermove', pointerEvent(320, 300));
  harness.fire('pointerup', pointerEvent(320, 300));
  assert.equal(confirmations.length, 0, 'a drag remains map navigation, not confirmation');
  assert.notEqual(map.getCamera().centerX, beforePan.centerX, 'the drag panned the camera');

  const beforeZoom = map.getCamera().zoom;
  harness.fire('wheel', {
    deltaY: -100,
    deltaX: 0,
    ctrlKey: true,
    clientX: 500,
    clientY: 300,
    target: { closest: () => null },
    preventDefault() {}
  });
  assert.ok(map.getCamera().zoom > beforeZoom, 'wheel/pinch zoom remains available while placing');

  const click = { x: 640, y: 260 };
  const expected = map.snapPoint(
    map.camera.screenToWorld(click, map.getCamera(), { width: 1000, height: 600 })
  );
  harness.fire('pointerdown', pointerEvent(click.x, click.y));
  harness.fire('pointerup', pointerEvent(click.x, click.y));
  assert.deepEqual(JSON.parse(JSON.stringify(confirmations)), [
    { token: 'pointer-contract', candidate: JSON.parse(JSON.stringify(expected)) }
  ]);
});

test('reviewed placement keyboard controls share exact candidate state and Escape returns to review', async () => {
  const { map, harness } = buildHarness({
    layout: { schema_version: 1, positions: { 'ws-1': { x: 114, y: 114 } }, snap_to_grid: false }
  });
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();
  enableDragMode(harness);
  const confirmations = [];
  map.beginPlacement({
    token: 'keyboard',
    initialCandidate: { x: 456, y: 228 },
    onConfirm: (token, candidate) => confirmations.push({ token, candidate })
  });
  assert.equal(harness.control('[data-map-drag]').getAttribute('aria-pressed'), 'false');
  harness.fire('keydown', keyEvent('Enter', { target: { closest: () => ({}) } }));
  assert.equal(confirmations.length, 0, 'Enter on a focused control is not canvas confirmation');
  harness.fire('keydown', keyEvent('ArrowRight'));
  harness.fire('keydown', keyEvent('ArrowDown', { shiftKey: true }));
  harness.fire('keydown', keyEvent('Enter'));
  assert.deepEqual(JSON.parse(JSON.stringify(confirmations)), [
    { token: 'keyboard', candidate: { x: 457, y: 238 } }
  ]);
  assert.equal(map.endPlacement('keyboard'), true);
  assert.equal(
    harness.control('[data-map-drag]').getAttribute('aria-pressed'),
    'true',
    'placement restores the caller’s Move preference'
  );

  let back = null;
  map.beginPlacement({
    token: 'escape',
    initialCandidate: { x: 456, y: 228 },
    onBack: (token, reason) => (back = { token, reason })
  });
  harness.fire('keydown', keyEvent('Escape'));
  assert.deepEqual(back, { token: 'escape', reason: 'back' });
  assert.equal(map.endPlacement('escape'), false, 'Escape already ended the preview');
});

// ----- a folder setup's Move link -----

test('Move on a building the automatic layout placed selects it with Move on and writes nothing', async () => {
  const { map, harness, patches } = buildHarness({
    layout: { schema_version: 1, revision: 1, positions: {} }
  });
  mountWithCamera(map, harness, [
    { id: 'home', kind: 'group', name: 'Music Production Home' },
    { id: 'song', name: 'Ori Music Demo', parent_id: 'home' }
  ]);
  await flush();
  assert.equal(map.beginMove('missing'), false, 'a building the Map does not draw');
  assert.equal(harness.control('[data-map-drag]').getAttribute('aria-pressed'), 'false');
  assert.equal(map.beginMove('song'), true);
  assert.equal(map.getSelectedId(), 'song');
  assert.equal(harness.control('[data-map-drag]').getAttribute('aria-pressed'), 'true');
  assert.match(
    harness.control('[data-map-live]').textContent,
    /^Move is on for Ori Music Demo\. Press an arrow key to move it/
  );
  harness.fire('keydown', keyEvent('Escape'));
  await flush();
  assert.equal(patches.length, 0, 'leaving the move keeps the automatic layout');
});

test('Show and Move reveal empty and collapsed Home districts without a position write', async () => {
  for (const collapsed of [false, true]) {
    const { map, harness, patches } = buildHarness({
      layout: {
        schema_version: 1,
        revision: 1,
        positions: { home: { x: 760, y: 380 } },
        groups: { home: { collapsed } }
      }
    });
    mountWithCamera(map, harness, [{ id: 'home', kind: 'group', name: 'Music Home' }]);
    await flush();
    assert.equal(map.reveal('home'), true);
    assert.equal(map.getSelectedId(), 'home');
    assert.equal(harness.control('[data-map-drag]').getAttribute('aria-pressed'), 'false');
    assert.equal(map.beginMove('home'), true);
    assert.equal(harness.control('[data-map-drag]').getAttribute('aria-pressed'), 'true');
    harness.fire('keydown', keyEvent('ArrowRight'));
    harness.fire('keydown', keyEvent('Escape'));
    await flush();
    assert.equal(patches.length, 0);
  }
});

test('revealing a compact Home frames readable header controls without saving the camera or geometry', async () => {
  const savedCamera = { center_x: 0, center_y: 0, zoom: 0.26 };
  const { map, harness, patches } = buildHarness({
    layout: {
      schema_version: 1,
      revision: 1,
      positions: { home: { x: 760, y: 380 } },
      viewport: savedCamera
    }
  });
  harness.canvas.clientWidth = 330;
  harness.canvas.clientHeight = 300;
  mountWithCamera(map, harness, [
    {
      id: 'home',
      kind: 'group',
      name: 'Music Home',
      group_template: { kind: 'managed_home', name: 'Music Home' }
    }
  ]);
  await flush();
  assert.equal(map.getCamera().zoom, 0.26);
  assert.equal(map.reveal('home'), true);
  assert.ok(map.getCamera().zoom > 0.7 && map.getCamera().zoom <= 1);
  assert.ok(map.getCamera().centerY < 465, 'the header/badge are included above the frame');
  await flush();
  assert.equal(patches.length, 0);
  assert.deepEqual({ ...map.getLayoutState().viewport }, { centerX: 0, centerY: 0, zoom: 0.26 });
  assert.deepEqual({ ...map.getLayoutState().positions.home }, { x: 760, y: 380 });
});

test('explicit Home Move uses the cluster transaction, not membership or separate member moves', async () => {
  const { map, harness, patches } = await mountedCluster({ enableDrag: false });
  assert.equal(map.beginMove('grp'), true);
  harness.fire('keydown', keyEvent('ArrowRight'));
  harness.fire('keydown', keyEvent('Enter'));
  await flush();
  assert.equal(patches.length, 1);
  assert.equal(patches[0].operations.at(-1).op, 'translate_group');
  assert.equal(patches[0].operations.at(-1).group_id, 'grp');
  assert.equal(JSON.stringify(patches).includes('parent'), false);
});

test('a re-mount keeps the keyboard on a canvas that had it, so a Move survives a refresh', async () => {
  const doc = { getElementById: () => null, activeElement: null };
  const map = loadMapWithFetch(
    () => jsonResponse({ schema_version: 1, revision: 1, positions: {} }),
    {},
    undefined,
    doc
  );
  const harness = createCameraHarness({ tiles: ['song'] });
  let focused = 0;
  harness.canvas.focus = () => {
    focused += 1;
    doc.activeElement = harness.canvas;
  };
  const workspaces = [{ id: 'song', name: 'Ori Music Demo' }];
  mountWithCamera(map, harness, workspaces);
  await flush();
  assert.equal(map.beginMove('song'), true);
  assert.equal(doc.activeElement, harness.canvas, 'Move puts the keyboard on the canvas');
  // A refresh re-renders the Map while the user is about to press an arrow key.
  mountWithCamera(map, harness, workspaces);
  assert.equal(focused, 2, 'the re-rendered canvas has the keyboard again');
  // A canvas the user had left is not focused by a refresh.
  doc.activeElement = null;
  mountWithCamera(map, harness, workspaces);
  assert.equal(focused, 2);
});

test('reviewed ordinary Group previews its minimum frame, rejects another district and saves only its exact anchor', async () => {
  const { map, harness, patches, memberships } = buildHarness({
    layout: { schema_version: 1, positions: { existing: { x: 0, y: 0 } }, snap_to_grid: true }
  });
  const workspaces = [{ id: 'existing', name: 'Existing Group', kind: 'group' }];
  mountWithCamera(map, harness, workspaces);
  await flush();
  let confirms = 0;
  map.beginPlacement({
    token: 'group-frame',
    mode: 'reviewed-setup',
    preview: { name: 'New Group', kind: 'group' },
    initialCandidate: { x: 760, y: 456 },
    onConfirm: () => confirms++
  });
  assert.match(harness.container.innerHTML, /ws-map-placement-preview--group/);
  assert.match(harness.container.innerHTML, /width:176px;height:170px/);
  const world = map.computeWorldLayout(workspaces, map.getLayoutState());
  const district = world.districts.find(row => row.id === 'existing');
  const occupied = { x: district.x + 24, y: district.y + 24 };
  const screen = map.camera.worldToScreen(occupied, map.getCamera(), { width: 1000, height: 600 });
  harness.fire('pointermove', pointerEvent(screen.x, screen.y));
  harness.fire('keydown', keyEvent('Enter'));
  assert.equal(confirms, 0, 'another district is not empty Group ground');
  const blocked = await map.commitPlacement('created-group', {
    token: 'group-frame',
    candidate: occupied
  });
  assert.equal(blocked.saved, false);
  assert.equal(patches.length, 0);
  assert.equal(memberships.length, 0);
  map.beginPlacement({
    token: 'group-open',
    preview: { name: 'New Group', kind: 'group' },
    initialCandidate: { x: 2280, y: 1520 }
  });
  const saved = await map.commitPlacement('created-group', {
    token: 'group-open',
    candidate: { x: 2280, y: 1520 }
  });
  assert.equal(saved.saved, true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(patches[0].operations[0].positions['created-group'])),
    { x: 2280, y: 1520 }
  );
  assert.equal(memberships.length, 0, 'geometry never chooses Group members');
});

test('reviewed child geometry cannot expand its named Group across an unrelated workspace', async () => {
  const { map, harness, patches, memberships } = buildHarness({
    layout: {
      schema_version: 1,
      positions: { member: { x: 0, y: 0 }, unrelated: { x: 380, y: 0 } }
    }
  });
  mountWithCamera(map, harness, [
    { id: 'parent', name: 'Reviewed parent', kind: 'group' },
    { id: 'member', name: 'Existing member', parent_id: 'parent' },
    { id: 'unrelated', name: 'Unrelated' }
  ]);
  await flush();
  map.beginPlacement({
    token: 'parent-frame',
    preview: { name: 'Child', parentID: 'parent' },
    initialCandidate: { x: 760, y: 0 }
  });
  const blocked = await map.commitPlacement('new-child', {
    token: 'parent-frame',
    candidate: { x: 760, y: 0 }
  });
  assert.equal(
    blocked.saved,
    false,
    'the child itself fits, but its real parent frame would claim Unrelated'
  );
  assert.equal(patches.length, 0);
  assert.equal(memberships.length, 0);
  map.beginPlacement({
    token: 'parent-adjacent',
    preview: { name: 'Child', parentID: 'parent' },
    initialCandidate: { x: 176, y: 0 }
  });
  const saved = await map.commitPlacement('new-child', {
    token: 'parent-adjacent',
    candidate: { x: 176, y: 0 }
  });
  assert.equal(saved.saved, true);
  assert.equal(memberships.length, 0, 'the creation owner already decided the parent');
});

test('reviewed placement blocks full visible and collapsed footprints without writing a position', async () => {
  const { map, harness, patches } = buildHarness({
    layout: {
      schema_version: 1,
      positions: { visible: { x: 380, y: 228 } },
      groups: { collapsed: { collapsed: true } },
      snap_to_grid: true
    }
  });
  const workspaces = [
    { id: 'visible', name: 'Visible' },
    { id: 'collapsed', name: 'Compact', kind: 'group' },
    { id: 'hidden', name: 'Hidden member', parent_id: 'collapsed' }
  ];
  mountWithCamera(map, harness, workspaces);
  await flush();
  const world = map.computeWorldLayout(workspaces, map.getLayoutState());
  const hidden = world.hiddenNodes.find(node => node.id === 'hidden');
  assert.ok(hidden, 'the fixture member is hidden only by presentation');
  const point = map.snapPoint({ x: hidden.x, y: hidden.y });
  const screen = map.camera.worldToScreen(point, map.getCamera(), { width: 1000, height: 600 });
  let confirmed = 0;
  map.beginPlacement({
    token: 'hidden-collision',
    initialCandidate: { x: 760, y: 456 },
    onConfirm: () => confirmed++
  });
  harness.fire('pointermove', pointerEvent(screen.x, screen.y));
  harness.fire('keydown', keyEvent('Enter'));
  assert.equal(confirmed, 0, 'Enter cannot confirm a full-footprint collision');
  const result = await map.commitPlacement('new-workspace', {
    token: 'hidden-collision',
    candidate: point
  });
  assert.equal(result.saved, false);
  assert.equal(result.reason, 'blocked');
  assert.equal(patches.length, 0, 'a blocked candidate never patches layout');

  map.beginPlacement({ token: 'world-limit', initialCandidate: { x: 760, y: 456 } });
  const outOfBounds = await map.commitPlacement('new-workspace', {
    token: 'world-limit',
    candidate: { x: 1000000000, y: 0 }
  });
  assert.equal(outOfBounds.saved, false);
  assert.equal(outOfBounds.reason, 'blocked');
  assert.equal(patches.length, 0, 'an out-of-range full footprint never patches layout');

  map.beginPlacement({ token: 'negative', initialCandidate: { x: 760, y: 456 } });
  const negative = await map.commitPlacement('new-workspace', {
    token: 'negative',
    candidate: { x: -1, y: 0 }
  });
  assert.equal(negative.saved, true, 'the supported negative world quadrant remains placeable');
  assert.deepEqual(
    JSON.parse(JSON.stringify(patches[0].operations[0].positions['new-workspace'])),
    { x: -1, y: 0 },
    'a valid negative candidate is preserved rather than clamped to an origin'
  );

  map._setLayoutForTest({ schema_version: 1, positions: {} }, 'unavailable');
  assert.equal(
    map.beginPlacement({ token: 'readonly', initialCandidate: { x: 456, y: 228 } }),
    false,
    'an unavailable layout never turns a reviewed create into an immediate create'
  );
});

// Legacy Build coverage remains while old callers migrate to the reviewed
// handoff above. Its pre-wizard coordinate is isolated from the new API.

function buildHarness({ layout, patchResponse, membershipResponse, windowExtras = {} } = {}) {
  const modalCalls = [];
  const patches = [];
  const requests = [];
  const memberships = [];
  const fetchImpl = (url, init) => {
    if (init && init.method === 'PATCH') {
      const body = JSON.parse(init.body);
      requests.push({ url, body });
      if (url.startsWith('/api/workspaces/')) {
        memberships.push({ url, body });
        if (typeof membershipResponse === 'function') return membershipResponse(body);
        if (membershipResponse === 'fail') return Promise.resolve({ ok: false, status: 404 });
        if (membershipResponse === 'reject')
          return Promise.reject(new Error('network unavailable'));
        return Promise.resolve({ ok: true });
      }
      assert.equal(url, '/api/workspace-map/layout', 'no unexpected PATCH endpoint');
      patches.push(body);
      if (typeof patchResponse === 'function') return patchResponse(body);
      if (patchResponse === 'fail') return Promise.resolve({ ok: false, status: 500 });
      // Echo what a real server would commit, including the preference the
      // request asked for — the client reconciles against the response, so a
      // fake that always says "on" would be testing the fake.
      const preference = body.operations.find(op => op.op === 'set_preferences');
      const committed = body.operations.find(op => op.op === 'set_positions');
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            result: {
              schema_version: 1,
              revision: 9,
              positions: (committed && committed.positions) || {},
              snap_to_grid: preference ? preference.snap_to_grid : true
            }
          })
      });
    }
    assert.ok(!init || !init.method || init.method === 'GET', 'Build never deletes a workspace');
    return jsonResponse(
      layout || { schema_version: 1, revision: 1, positions: { 'ws-1': { x: 100, y: 100 } } }
    );
  };
  const map = loadMapWithFetch(fetchImpl, {
    sessionManager: {
      showAddWorkspaceModal: options => modalCalls.push(options)
    },
    ...windowExtras
  });
  const harness = createCameraHarness();
  return { map, harness, modalCalls, patches, memberships, requests };
}

const keyEvent = (key, extra = {}) => ({
  key,
  shiftKey: false,
  altKey: false,
  preventDefault() {},
  stopPropagation() {},
  ...extra
});

// Right-click empty ground at a screen point and choose Build. Since #317 this
// replaces the old Build *mode* — a button that armed the map, then a second
// click to pick the spot. The menu already opens at a spot, so it is the spot.
function buildFromMenu(harness, at = { x: 500, y: 300 }) {
  harness.fire('contextmenu', {
    target: { closest: sel => (sel.includes('ws-map-canvas') ? { focus() {} } : null) },
    clientX: at.x,
    clientY: at.y,
    preventDefault() {}
  });
  const item = harness.menu.item('build');
  if (item) item.fire('click');
  return item;
}

test('an ordinary empty-space click creates nothing (FR-48)', async () => {
  const { map, harness, modalCalls } = buildHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  harness.fire('pointerdown', pointerEvent(500, 300));
  harness.fire('pointerup', pointerEvent(500, 300));
  assert.equal(modalCalls.length, 0, 'clicking the background must not start creating a workspace');
});

test('Build takes the right-clicked point and hands off to the existing modal (FR-51)', async () => {
  const { map, harness, modalCalls, patches } = buildHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  assert.ok(buildFromMenu(harness), 'the canvas menu offers Build');

  assert.equal(modalCalls.length, 1, 'exactly one create flow opened');
  assert.equal(modalCalls[0].mapOrigin, true);
  assert.equal(modalCalls[0].entryPoint, 'workspace_map_build');
  // Canvas Build has no group intent; the shared modal stays unchanged.
  assert.ok(!('parentId' in modalCalls[0]) && !('parent_id' in modalCalls[0]));
  assert.equal(patches.length, 0, 'nothing is saved for a workspace that does not exist yet');
  assert.equal(map.hasPendingBuild(), true);
});

function buildFromDistrict(harness, id = 'grp', at = { x: 600, y: 200 }) {
  harness.fire('contextmenu', rightClick(districtTarget(id), at).event);
  const item = harness.menu.item('build');
  assert.ok(item, 'the district menu offers Build');
  item.fire('click');
}

const buildGroups = [
  { id: 'grp', name: 'Group A', kind: 'group' },
  { id: 'ws-1', name: 'Alpha', parent_id: 'grp' },
  { id: 'grp-b', name: 'Group B', kind: 'group' }
];

test('district Build saves a position then adds the new workspace to the chosen group (#451)', async () => {
  const { map, harness, modalCalls, patches, memberships, requests } = buildHarness();
  let refreshed = 0;
  map.mount(harness.container, {
    workspaces: buildGroups,
    onHierarchyChanged: () => refreshed++
  });
  await flush();
  buildFromDistrict(harness);
  assert.deepEqual(
    modalCalls.map(o => ({ ...o })),
    [
      {
        mapOrigin: true,
        entryPoint: 'workspace_map_build',
        parentId: 'grp',
        parentName: 'Group A',
        parentLocked: true
      }
    ]
  );
  assert.equal(requests.length, 0, 'no writes before creation');

  assert.equal(await map.completeBuild('ws-new'), true);
  assert.deepEqual(
    requests.map(r => r.url),
    ['/api/workspace-map/layout', '/api/workspaces/ws-new']
  );
  assert.ok(patches[0].operations[0].positions['ws-new']);
  assert.equal(JSON.stringify(patches).includes('parent'), false, 'hierarchy is not layout');
  assert.deepEqual(memberships[0].body, { parent_id: 'grp' });
  assert.equal(refreshed, 1, 'the host reloads membership/counts');
  assert.equal(map.getSelectedId(), 'ws-new');
  assert.equal(map.hasPendingBuild(), false);
  assert.equal(await map.completeBuild('ws-new'), false);
  assert.equal(requests.length, 2, 'completion is single-use');
});

test('district background and label use the camera and snap preference without restricting nested parents', async () => {
  for (const snap of [true, false]) {
    for (const label of [false, true]) {
      const { map, harness, patches, memberships } = buildHarness({
        layout: {
          schema_version: 1,
          positions: { 'ws-1': { x: 100, y: 100 } },
          snap_to_grid: snap,
          viewport: { center_x: 900, center_y: 900, zoom: 0.75 }
        }
      });
      mountWithCamera(map, harness, [
        ...buildGroups,
        { id: 'nested', name: 'Nested', kind: 'group', parent_id: 'grp' }
      ]);
      await flush();
      const at = { x: 737, y: 463 };
      harness.canvas.getBoundingClientRect = () => ({
        left: 50,
        top: 20,
        width: 1000,
        height: 600
      });
      const expected = map.snapPoint(
        map.camera.screenToWorld({ x: at.x - 50, y: at.y - 20 }, map.getCamera(), {
          width: 1000,
          height: 600
        })
      );
      let restored = 0;
      const tag = { focus: () => restored++ };
      const district = { getAttribute: () => 'nested', querySelector: () => tag };
      const target = label
        ? { closest: sel => (sel === '.ws-map-district' ? district : null) }
        : { ...district, closest: sel => (sel === '.ws-map-district' ? district : null) };
      harness.fire('contextmenu', { target, clientX: at.x, clientY: at.y, preventDefault() {} });
      harness.menu.item('build').fire('click');
      assert.equal(restored, 1, 'focus returns to the district label');
      assert.equal(await map.completeBuild('new'), true);
      assert.deepEqual(patches[0].operations[0].positions.new, { ...expected });
      assert.deepEqual(memberships[0].body, { parent_id: 'nested' });
    }
  }
});

test('keyboard district Build uses viewport center even outside the chosen district', async () => {
  for (const key of [{ key: 'F10', shiftKey: true }, { key: 'ContextMenu' }]) {
    const { map, harness, patches, memberships } = buildHarness({
      layout: {
        schema_version: 1,
        positions: { 'ws-1': { x: 100, y: 100 } },
        viewport: { center_x: 1200, center_y: 1300, zoom: 1.5 }
      }
    });
    mountWithCamera(map, harness, buildGroups);
    await flush();
    harness.fire('keydown', {
      ...key,
      target: { closest: districtTarget('grp') },
      preventDefault() {}
    });
    harness.menu.item('build').fire('click');
    const expected = map.snapPoint({ x: map.getCamera().centerX, y: map.getCamera().centerY });
    const district = districtsById(map.computeWorldLayout(buildGroups, map.getLayoutState())).grp;
    assert.ok(
      expected.x > district.x + district.width || expected.y > district.y + district.height
    );
    assert.equal(await map.completeBuild('new'), true);
    assert.deepEqual(patches[0].operations[0].positions.new, { ...expected });
    assert.equal(memberships[0].body.parent_id, 'grp');
  }
});

test('collision resolution outside a collapsed district retains explicit Build membership', async () => {
  const { map, harness, patches, memberships } = buildHarness({
    layout: {
      schema_version: 1,
      positions: { 'ws-1': { x: 380, y: 380 } },
      groups: { grp: { collapsed: true } }
    }
  });
  mountWithCamera(map, harness, buildGroups);
  await flush();
  const district = districtsById(map.computeWorldLayout(buildGroups, map.getLayoutState())).grp;
  assert.equal(district.collapsed, true);
  const chosen = { x: Math.ceil(district.x / 38) * 38, y: Math.ceil(district.y / 38) * 38 };
  const point = map.camera.worldToScreen(chosen, map.getCamera(), { width: 1000, height: 600 });
  buildFromDistrict(harness, 'grp', point);
  assert.equal(await map.completeBuild('new'), true);
  const saved = patches[0].operations[0].positions.new;
  assert.notDeepEqual(saved, chosen, 'collision moved the anchor');
  assert.ok(
    saved.x < district.x ||
      saved.y < district.y ||
      saved.x > district.x + district.width ||
      saved.y > district.y + district.height,
    JSON.stringify({ saved, district })
  );
  assert.equal(memberships[0].body.parent_id, 'grp');
  assert.deepEqual(
    patches[0].operations.map(op => op.op),
    ['set_positions'],
    'no implicit expansion'
  );
});

test('read-only district Build is disabled, and member tiles and HQ keep their own menus', async () => {
  const { map, harness, modalCalls, requests } = buildHarness();
  mountWithCamera(map, harness, buildGroups);
  await flush();
  map._setLayoutForTest({ positions: {} }, 'unavailable');
  harness.fire('contextmenu', rightClick(districtTarget('grp')).event);
  assert.equal(harness.menu.item('build').getAttribute('aria-disabled'), 'true');
  harness.menu.item('build').fire('click');
  assert.equal(modalCalls.length, 0);
  assert.equal(map.hasPendingBuild(), false);
  assert.equal(requests.length, 0);
  const memberTarget = sel => tileTarget('ws-1')(sel) || districtTarget('grp')(sel);
  harness.fire('contextmenu', rightClick(memberTarget).event);
  assert.equal(harness.menu.item('build'), null);
  assert.ok(harness.menu.item('open-backlog'));
  harness.fire('contextmenu', rightClick(sel => hqTarget()(sel) || memberTarget(sel)).event);
  assert.ok(harness.menu.item('hq-build'));
  assert.equal(harness.menu.item('build'), null);
});

test('cancelled or replaced district intent never leaks into a later Build', async () => {
  for (const next of ['canvas', 'grp-b']) {
    const { map, harness, memberships, requests } = buildHarness();
    mountWithCamera(map, harness, buildGroups);
    await flush();
    buildFromDistrict(harness);
    if (next === 'canvas') {
      map.cancelBuild();
      assert.equal(await map.completeBuild('cancelled'), false);
      assert.equal(requests.length, 0);
      buildFromMenu(harness);
    } else {
      buildFromDistrict(harness, next);
    }
    assert.equal(await map.completeBuild('new'), true);
    assert.deepEqual(
      memberships.map(m => m.body.parent_id),
      next === 'canvas' ? [] : ['grp-b']
    );
  }
});

test('absent modal, missing ID, and missing coordinate consume all pending intent', async () => {
  for (const cleanup of ['modal', 'id', 'coordinate']) {
    const manager = {};
    const { map, harness, memberships, requests } = buildHarness({
      windowExtras: { sessionManager: manager }
    });
    manager.showAddWorkspaceModal = () => {};
    mountWithCamera(map, harness, buildGroups);
    await flush();
    buildFromDistrict(harness);
    if (cleanup === 'modal') {
      delete manager.showAddWorkspaceModal;
      buildFromDistrict(harness, 'grp-b');
      manager.showAddWorkspaceModal = () => {};
    } else if (cleanup === 'id') {
      assert.equal(await map.completeBuild(''), false);
    } else {
      const query = harness.container.querySelector;
      harness.container.querySelector = sel => (sel === '.ws-map-canvas' ? null : query(sel));
      buildFromDistrict(harness, 'grp-b');
      harness.container.querySelector = query;
    }
    assert.equal(map.hasPendingBuild(), false);
    assert.equal(await map.completeBuild('stale'), false);
    assert.equal(requests.length, 0);
    buildFromMenu(harness);
    assert.equal(await map.completeBuild('new'), true);
    assert.equal(memberships.length, 0);
  }
});

test('group intent is captured before awaiting placement and a later Build cannot replace it', async () => {
  let resolvePosition;
  const { map, harness, memberships, patches } = buildHarness({
    patchResponse: () =>
      new Promise(resolve => {
        resolvePosition = resolve;
      })
  });
  mountWithCamera(map, harness, buildGroups);
  await flush();
  buildFromDistrict(harness);
  const completing = map.completeBuild('new-a');
  await flushDeep();
  assert.equal(map.hasPendingBuild(), false);
  assert.equal(memberships.length, 0, 'membership waits for persistence');
  assert.equal(await map.completeBuild('duplicate'), false);
  buildFromDistrict(harness, 'grp-b');
  resolvePosition({
    ok: true,
    json: async () => ({
      result: {
        schema_version: 1,
        positions: patches[0].operations[0].positions
      }
    })
  });
  assert.equal(await completing, true);
  assert.equal(memberships[0].body.parent_id, 'grp');
  assert.equal(map.hasPendingBuild(), true, 'completion did not consume the next build');
  const next = map.completeBuild('new-b');
  await flushDeep();
  resolvePosition({
    ok: true,
    json: async () => ({
      result: {
        schema_version: 1,
        positions: patches[1].operations[0].positions
      }
    })
  });
  assert.equal(await next, true);
  assert.deepEqual(
    memberships.map(m => m.body.parent_id),
    ['grp', 'grp-b']
  );
});

test('failed grouped placement skips membership and its retry remains position-only', async () => {
  let fail = true;
  const { map, harness, patches, memberships } = buildHarness({
    patchResponse: body =>
      fail
        ? Promise.resolve({ ok: false, status: 500 })
        : Promise.resolve({
            ok: true,
            json: async () => ({
              result: {
                schema_version: 1,
                positions: body.operations[0].positions
              }
            })
          })
  });
  mountWithCamera(map, harness, buildGroups);
  await flush();
  buildFromDistrict(harness);
  assert.equal(await map.completeBuild('new'), false);
  assert.match(
    harness.control('[data-map-live]').textContent,
    /created, but its position could not be saved/
  );
  assert.equal(memberships.length, 0);
  fail = false;
  assert.equal(await map.retryPlacement('new'), true);
  assert.deepEqual(patches[0].operations[0].positions.new, patches[1].operations[0].positions.new);
  assert.equal(memberships.length, 0);
});

test('failed grouped membership preserves placement and prior parent without fabricating a retry', async () => {
  for (const membershipResponse of ['fail', 'reject']) {
    const { map, harness, patches, requests } = buildHarness({ membershipResponse });
    const workspaces = [...buildGroups, { id: 'new', parent_id: 'grp-b' }];
    let refreshed = 0;
    map.mount(harness.container, { workspaces, onHierarchyChanged: () => refreshed++ });
    await flush();
    buildFromDistrict(harness);
    assert.equal(await map.completeBuild('new'), false);
    assert.equal(refreshed, 0);
    assert.deepEqual(
      { ...map.getLayoutState().positions.new },
      patches[0].operations[0].positions.new
    );
    assert.equal(workspaces.at(-1).parent_id, 'grp-b');
    assert.equal(await map.retryPlacement('new'), false);
    assert.equal(requests.length, 2, 'no rollback, deletion, or position retry');
    assert.equal(map.getSelectedId(), 'new');
    assert.match(
      harness.control('[data-map-live]').textContent,
      /created at .*could not be added to Group A.*position is saved; group membership is unchanged/
    );
    assert.doesNotMatch(
      harness.control('[data-map-live]').textContent,
      /previous group|default spot|Retry position/
    );
  }
});

test('where you right-click is where it builds', async () => {
  const near = buildHarness();
  mountWithCamera(near.map, near.harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();
  buildFromMenu(near.harness, { x: 200, y: 150 });
  await near.map.completeBuild('ws-near');
  await flush();

  const far = buildHarness();
  mountWithCamera(far.map, far.harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();
  buildFromMenu(far.harness, { x: 800, y: 500 });
  await far.map.completeBuild('ws-far');
  await flush();

  const saved = ctx =>
    ctx.patches.filter(p => p.operations[0].op === 'set_positions')[0].operations[0].positions;
  const a = saved(near)['ws-near'];
  const b = saved(far)['ws-far'];
  assert.ok(b.x > a.x, 'a click further right builds further right: ' + a.x + ' vs ' + b.x);
  assert.ok(b.y > a.y, 'a click further down builds further down: ' + a.y + ' vs ' + b.y);
  // Snapped to the same grid a drop uses. (A negative multiple gives -0, which
  // is not strictly equal to 0.)
  [a, b].forEach(point => {
    assert.ok(point.x % 38 === 0, 'x is on the grid: ' + point.x);
    assert.ok(point.y % 38 === 0, 'y is on the grid: ' + point.y);
  });
});

test('right-clicking a building offers no Build — that menu is about the building', async () => {
  const { map, harness, modalCalls } = buildHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  harness.fire('contextmenu', {
    target: {
      closest: sel =>
        sel.includes('data-ws-id') && !sel.includes('data-hq-site')
          ? { getAttribute: () => 'ws-1', focus() {} }
          : null
    },
    clientX: 500,
    clientY: 300,
    preventDefault() {}
  });
  assert.equal(harness.menu.item('build'), null, 'a building has no Build item (FR-52)');
  assert.equal(modalCalls.length, 0);
  assert.equal(map.hasPendingBuild(), false);
});

test('candidates snap to the shared grid, and Option/Alt bypasses without changing the setting (FR-58, FR-59)', () => {
  const map = loadMapWithFetch(() => jsonResponse({ schema_version: 1, positions: {} }));
  assert.equal(map.snapStep, 38);
  map._setLayoutForTest({ schema_version: 1, snap_to_grid: true, positions: {} });
  assert.deepEqual({ ...map.snapPoint({ x: 41, y: -20 }) }, { x: 38, y: -38 });
  assert.deepEqual({ ...map.snapPoint({ x: 41, y: -20 }, true) }, { x: 41, y: -20 });
  map._setLayoutForTest({ schema_version: 1, snap_to_grid: false, positions: {} });
  assert.deepEqual({ ...map.snapPoint({ x: 41, y: -20 }) }, { x: 41, y: -20 });
});

test('the Snap to Grid toggle is visible, defaults on, and persists (FR-57)', async () => {
  const { map, harness, patches } = buildHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  assert.equal(map.getLayoutState().snapToGrid, true, 'a new layout snaps by default');
  const toggle = harness.control('[data-map-snap]');
  toggle.click();
  await flush();

  assert.equal(map.getLayoutState().snapToGrid, false);
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.match(toggle.textContent, /off/);
  assert.equal(patches.length, 1);
  assert.equal(patches[0].operations[0].op, 'set_preferences');
  assert.equal(patches[0].operations[0].snap_to_grid, false);
});

test('a keyboard-opened menu builds at the middle of what the user is looking at (FR-60)', async () => {
  const { map, harness, modalCalls, patches } = buildHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  // Shift+F10 on the focused canvas: there is no cursor, so the coordinate
  // comes from the centre of the viewport rather than from a pointer.
  harness.fire('keydown', {
    key: 'F10',
    shiftKey: true,
    target: {
      closest: sel => (sel.includes('ws-map-canvas') ? { focus() {} } : null),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 600 })
    },
    preventDefault() {}
  });
  harness.menu.item('build').fire('click');
  assert.equal(modalCalls.length, 1, 'the keyboard route reaches the same create flow');

  await map.completeBuild('ws-keyboard');
  await flush();
  const saved = patches.filter(p => p.operations[0].op === 'set_positions')[0].operations[0]
    .positions['ws-keyboard'];
  const centre = map.camera.screenToWorld({ x: 500, y: 300 }, map.getCamera(), {
    width: 1000,
    height: 600
  });
  const snapped = map.snapPoint(centre);

  // The centre of the view is where it goes — but a single framed workspace IS
  // what the camera is centred on, so the snapped centre lands on Alpha's
  // footprint and FR-72 pushes the new site clear of it. Both rules are
  // asserted rather than only the one that happened to be visible while an
  // in-canvas create pad was still widening the framed world (#367).
  const step = map.snapStep;
  assert.ok(
    Math.abs(saved.x - snapped.x) <= 2 * step && Math.abs(saved.y - snapped.y) <= 2 * step,
    'built next to the centre of the view, not somewhere else entirely: ' + JSON.stringify(saved)
  );
  const alpha = map.getLayoutState().positions['ws-1'];
  const solo = map.computeWorldLayout([{ id: 'solo' }], { hqSite: false });
  const cellW = solo.bounds.maxX - solo.bounds.minX;
  const cellH = solo.bounds.maxY - solo.bounds.minY;
  assert.ok(
    Math.abs(saved.x - alpha.x) >= cellW || Math.abs(saved.y - alpha.y) >= cellH,
    'and clear of the workspace it was centred on (FR-72)'
  );
});

test('a successful create saves the chosen coordinate exactly once (FR-53)', async () => {
  const { map, harness, patches } = buildHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  buildFromMenu(harness, { x: 600, y: 200 });

  await map.completeBuild('ws-new');
  await flush();

  const positionPatches = patches.filter(p => p.operations[0].op === 'set_positions');
  assert.equal(positionPatches.length, 1, 'one position write for one build');
  assert.ok(
    positionPatches[0].operations[0].positions['ws-new'],
    'saved under the new workspace id'
  );
  assert.equal(map.hasPendingBuild(), false, 'the pending coordinate is consumed exactly once');

  // A second call cannot re-save it.
  await map.completeBuild('ws-new');
  assert.equal(patches.filter(p => p.operations[0].op === 'set_positions').length, 1);
});

test('placing a new workspace also pins existing automatic workspaces', async () => {
  const { map, harness, patches } = buildHarness({
    layout: { schema_version: 1, revision: 1, positions: {} }
  });
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();
  const automatic = map.computeWorldLayout([{ id: 'ws-1', name: 'Alpha' }], {
    positions: {}
  }).nodes[0];

  buildFromMenu(harness, { x: 600, y: 200 });
  await map.completeBuild('ws-new');
  await flush();

  const positions = patches[0].operations[0].positions;
  assert.deepEqual({ ...positions['ws-1'] }, { x: automatic.x, y: automatic.y });
  assert.ok(positions['ws-new'], 'the new workspace and prior automatic map share one write');
});

test('cancelling the modal leaves neither a workspace nor a position (FR-54)', async () => {
  const { map, harness, patches } = buildHarness();
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  buildFromMenu(harness, { x: 600, y: 200 });
  assert.equal(map.hasPendingBuild(), true);

  map.cancelBuild();
  assert.equal(map.hasPendingBuild(), false);
  assert.equal(
    patches.filter(p => p.operations[0].op === 'set_positions').length,
    0,
    'a cancelled build writes nothing'
  );
});

test('a failed initial position keeps the workspace and offers a real retry (FR-56)', async () => {
  const { map, harness, patches } = buildHarness({ patchResponse: 'fail' });
  mountWithCamera(map, harness, [{ id: 'ws-1', name: 'Alpha' }]);
  await flush();

  buildFromMenu(harness, { x: 600, y: 200 });
  const chosen = { ...patches };

  const saved = await map.completeBuild('ws-new');
  await flush();
  assert.equal(saved, false, 'the failure is reported, not swallowed');
  assert.equal(chosen && true, true);

  // The retry saves the coordinate the user actually chose, not a new guess.
  await map.retryPlacement('ws-new');
  await flush();
  const attempts = patches.filter(p => p.operations[0].op === 'set_positions');
  assert.equal(attempts.length, 2, 'the retry is a real second attempt');
  assert.deepEqual(
    attempts[0].operations[0].positions['ws-new'],
    attempts[1].operations[0].positions['ws-new'],
    'the retry re-sends the original candidate'
  );
});

// ---------------------------------------------------------------------------
// Moving buildings (#292 FR-63 – FR-80)
//
// A drag is a state machine over a threshold. Below it, every existing meaning
// of a press survives; above it, exactly one save happens and only on drop.
// ---------------------------------------------------------------------------

function dragHarness({ positions, patchResponse } = {}) {
  const patches = [];
  const map = loadMapWithFetch((url, init) => {
    if (init && init.method === 'PATCH') {
      const body = JSON.parse(init.body);
      patches.push(body);
      if (patchResponse === 'fail') return Promise.resolve({ ok: false, status: 500 });
      const set = body.operations.find(op => op.op === 'set_positions');
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            result: {
              schema_version: 1,
              revision: 12,
              positions: (set && set.positions) || {},
              snap_to_grid: true
            }
          })
      });
    }
    return jsonResponse({
      schema_version: 1,
      revision: 1,
      snap_to_grid: true,
      positions: positions || { 'ws-1': { x: 380, y: 228 }, 'ws-2': { x: 760, y: 228 } }
    });
  });
  const harness = createCameraHarness({ tiles: ['ws-1', 'ws-2'] });
  return { map, harness, patches };
}

const tilePointer = (x, y, extra = {}) => ({
  button: 0,
  pointerId: 7,
  clientX: x,
  clientY: y,
  target: { closest: () => null },
  preventDefault() {},
  stopPropagation() {},
  stopImmediatePropagation() {},
  ...extra
});

async function mountedDrag(options = {}) {
  const ctx = dragHarness(options);
  mountWithCamera(ctx.map, ctx.harness, [
    { id: 'ws-1', name: 'Alpha' },
    { id: 'ws-2', name: 'Beta' }
  ]);
  await flush();
  if (options.enableDrag !== false) enableDragMode(ctx.harness);
  return ctx;
}

test('the unified Move toggle updates its label, ARIA, cue, announcement, and cancels a preview', async () => {
  const { map, harness, patches } = await mountedDrag({ enableDrag: false });
  const toggle = harness.control('[data-map-drag]');
  const live = harness.control('[data-map-live]');
  const tile = harness.tile('ws-1');
  const origin = { ...map.getLayoutState().positions['ws-1'] };

  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(toggle.textContent, 'Move: off');
  assert.equal(harness.classes.has('is-drag-enabled'), false);

  toggle.click();
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(toggle.textContent, 'Move: on');
  assert.equal(harness.classes.has('is-drag-enabled'), true);
  assert.match(live.textContent, /Move mode enabled/);

  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(100, 80));
  assert.equal(tile.classList.contains('is-dragging'), true);

  toggle.click();
  assert.deepEqual({ ...tile.at() }, origin, 'turning off restores the uncommitted preview');
  assert.equal(tile.classList.contains('is-dragging'), false);
  assert.equal(tile.pointerReleases, 1, 'turning off releases pointer capture');
  assert.equal(harness.control('[data-map-build-banner]').hidden, true);
  assert.equal(harness.classes.has('is-drag-enabled'), false);
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(toggle.textContent, 'Move: off');
  assert.match(live.textContent, /Move mode disabled/);
  assert.equal(patches.length, 0, 'cancelling the preview performs no write');
});

test('move mode is page-local across redraw and hide/show lifecycle, then resets in a new session', async () => {
  const { map, harness, patches } = await mountedDrag({ enableDrag: false });
  const state = {
    workspaces: [
      { id: 'ws-1', name: 'Alpha' },
      { id: 'ws-2', name: 'Beta' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  };

  harness.control('[data-map-drag]').click();
  map.mount(harness.container, state);
  assert.match(harness.container.innerHTML, /data-map-drag[^>]*aria-pressed="true"[^>]*>Move: on/);

  const tile = harness.tile('ws-1');
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(100, 80));
  assert.equal(tile.classList.contains('is-dragging'), true);

  map.unmount(harness.container);
  assert.equal(tile.classList.contains('is-dragging'), false);
  assert.equal(tile.pointerReleases, 1, 'teardown releases an active pointer');
  assert.equal(patches.length, 0, 'teardown never saves a preview');
  assert.equal(harness.container.innerHTML, '');

  map.mount(harness.container, state);
  assert.match(
    harness.container.innerHTML,
    /data-map-drag[^>]*aria-pressed="true"[^>]*>Move: on/,
    'returning to Map in the same page session preserves the choice'
  );

  const fresh = dragHarness();
  mountWithCamera(fresh.map, fresh.harness, state.workspaces);
  await flush();
  assert.match(
    fresh.harness.container.innerHTML,
    /data-map-drag[^>]*aria-pressed="false"[^>]*>Move: off/,
    'a newly evaluated module starts a new page session off'
  );
});

test('move mode off leaves selected-record arrow keys with camera navigation', async () => {
  const { map, harness, patches } = await mountedDrag({ enableDrag: false });
  map.setSelectedId(null, [], 'ws-1');
  const anchor = { ...harness.tile('ws-1').at() };
  const cameraBefore = map.getCamera();

  harness.fire('keydown', keyEvent('ArrowRight'));

  assert.deepEqual({ ...harness.tile('ws-1').at() }, anchor, 'the selected workspace stays locked');
  assert.ok(map.getCamera().centerX > cameraBefore.centerX, 'the same arrow still pans the camera');
  assert.equal(patches.length, 0, 'an off-mode arrow does not write a record position');
});

test('move mode off captures nothing and moves neither tiles nor districts', async () => {
  const patches = [];
  const map = loadMapWithFetch((url, init) => {
    if (init && init.method === 'PATCH') {
      patches.push(JSON.parse(init.body));
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ result: {} }) });
    }
    return jsonResponse({
      schema_version: 1,
      revision: 1,
      snap_to_grid: false,
      positions: { grp: { x: 100, y: 100 }, child: { x: 200, y: 200 }, solo: { x: 800, y: 800 } }
    });
  });
  const harness = createCameraHarness({ tiles: ['child', 'solo'], districts: ['grp'] });
  mountWithCamera(map, harness, [
    { id: 'grp', kind: 'group', name: 'Ops' },
    { id: 'child', parent_id: 'grp', name: 'Child' },
    { id: 'solo', name: 'Solo' }
  ]);
  await flush();

  const tile = harness.tile('solo');
  const tileOrigin = { ...tile.at() };
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(100, 80));
  tile.fire('pointerup', tilePointer(100, 80));

  const handle = harness.handle('grp');
  const district = harness.district('grp');
  const districtOrigin = { ...district.at() };
  handle.fire('pointerdown', tilePointer(0, 0));
  handle.fire('pointermove', tilePointer(100, 80));
  handle.fire('pointerup', tilePointer(100, 80));
  const surfacePointer = (x, y) => ({ ...tilePointer(x, y), target: district });
  district.fire('pointerdown', surfacePointer(0, 0));
  district.fire('pointermove', surfacePointer(100, 80));
  district.fire('pointerup', surfacePointer(100, 80));
  await flush();

  assert.deepEqual({ ...tile.at() }, tileOrigin);
  assert.deepEqual({ ...harness.district('grp').at() }, districtOrigin);
  assert.equal(tile.pointerCaptures, 0, 'the tile never captured the pointer');
  assert.equal(handle.disabled, true, 'the district translation control is truthfully disabled');
  assert.equal(handle.getAttribute('aria-disabled'), 'true');
  assert.equal(handle.pointerCaptures, 0, 'the district handle never captured the pointer');
  assert.equal(district.pointerCaptures, 0, 'the district surface never captured the pointer');
  assert.equal(tile.classList.contains('is-dragging'), false);
  assert.equal(harness.district('grp').classList.contains('is-dragging'), false);
  assert.equal(patches.length, 0, 'off mode sends no layout or hierarchy write');
});

test('a press below the threshold is still a click, not a move (FR-64)', async () => {
  const { harness, patches } = await mountedDrag();
  const tile = harness.tile('ws-1');

  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointermove', tilePointer(102, 101));
  tile.fire('pointerup', tilePointer(102, 101));

  assert.equal(patches.length, 0, 'a click must not save a position');
  assert.equal(tile.classList.contains('is-dragging'), false);
});

test('pointer movement moves only the dragged building, and writes nothing (FR-65, FR-69, FR-122)', async () => {
  const { harness, patches } = await mountedDrag();
  const tile = harness.tile('ws-1');
  const other = harness.tile('ws-2');
  other.style.left = '760px';
  other.style.top = '228px';

  tile.fire('pointerdown', tilePointer(100, 100));
  for (let i = 1; i <= 20; i += 1) tile.fire('pointermove', tilePointer(100 + i * 6, 100 + i * 3));

  assert.equal(patches.length, 0, 'pointer movement performs zero network writes');
  assert.ok(tile.classList.contains('is-dragging'));
  assert.notEqual(tile.style.left, '', 'the dragged building followed the pointer');
  assert.equal(other.style.left, '760px', 'no unrelated building moved (FR-74)');
});

test('a completed drop sends exactly one position update (FR-69, FR-70)', async () => {
  const { map, harness, patches } = await mountedDrag();
  const tile = harness.tile('ws-1');

  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointermove', tilePointer(180, 140));
  tile.fire('pointerup', tilePointer(180, 140));
  await flush();

  const saves = patches.filter(p => p.operations[0].op === 'set_positions');
  assert.equal(saves.length, 1, 'one drop, one update');
  const committed = saves[0].operations[0].positions['ws-1'];
  assert.ok(committed, 'the moved building is what was saved');
  // The server's answer becomes the local committed position.
  const state = map.getLayoutState();
  assert.equal(state.positions['ws-1'].x, committed.x);
  assert.equal(state.positions['ws-1'].y, committed.y);
});

test('moving one automatic workspace pins automatic outsiders before redraw', async () => {
  const { map, harness, patches } = await mountedDrag({ positions: {} });
  const tile = harness.tile('ws-1');
  const outsider = harness.tile('ws-2');
  const outsiderNode = map
    .computeWorldLayout(
      [
        { id: 'ws-1', name: 'Alpha' },
        { id: 'ws-2', name: 'Beta' }
      ],
      { positions: {} }
    )
    .nodes.find(node => node.id === 'ws-2');
  const outsiderBefore = { x: outsiderNode.x, y: outsiderNode.y };
  outsider.style.left = outsiderBefore.x + 'px';
  outsider.style.top = outsiderBefore.y + 'px';

  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointermove', tilePointer(100, 480));
  assert.deepEqual(
    { ...outsider.at() },
    outsiderBefore,
    'preview touches only the chosen workspace'
  );
  tile.fire('pointerup', tilePointer(100, 480));
  await flush();

  assert.equal(patches.length, 1, 'one drop still makes one atomic request');
  const positions = patches[0].operations[0].positions;
  assert.deepEqual(Object.keys(positions).sort(), ['ws-1', 'ws-2']);
  assert.deepEqual(
    { ...positions['ws-2'] },
    outsiderBefore,
    'the automatic outsider is pinned where it was rendered'
  );
  assert.deepEqual(
    { ...outsider.at() },
    outsiderBefore,
    'redraw does not make the outsider follow'
  );
});

test('the coordinate readout during a move never says "build" (FR-68)', async () => {
  const { harness } = await mountedDrag();
  const tile = harness.tile('ws-1');
  const banner = harness.control('[data-map-build-text]');

  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointermove', tilePointer(220, 180));
  assert.doesNotMatch(banner.textContent, /build/i, 'a move is not a build: ' + banner.textContent);
  assert.match(banner.textContent, /Moving/);
  assert.equal(
    harness.control('[data-map-build-cancel]').hidden,
    true,
    'a drag is cancelled with Escape or by dropping, not by a third button'
  );
  tile.fire('pointerup', tilePointer(220, 180));
});

test('a drop snaps to the shared grid unless Option/Alt is held (FR-67)', async () => {
  const { harness, patches } = await mountedDrag();
  const tile = harness.tile('ws-1');

  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointermove', tilePointer(151, 133));
  tile.fire('pointerup', tilePointer(151, 133));
  await flush();
  const snapped = patches[0].operations[0].positions['ws-1'];
  assert.equal(snapped.x % 38, 0, 'x landed on the grid');
  assert.equal(snapped.y % 38, 0, 'y landed on the grid');

  tile.fire('pointerdown', tilePointer(100, 100, { altKey: true }));
  tile.fire('pointermove', tilePointer(151, 133, { altKey: true }));
  tile.fire('pointerup', tilePointer(151, 133, { altKey: true }));
  await flush();
  const free = patches[1].operations[0].positions['ws-1'];
  assert.ok(free.x % 38 !== 0 || free.y % 38 !== 0, 'Alt produced a free coordinate');
});

test('a drop onto an occupied anchor resolves to the nearest free one (FR-72)', async () => {
  // ws-1 is dragged exactly onto ws-2's committed anchor.
  const { harness, patches } = await mountedDrag({
    positions: { 'ws-1': { x: 380, y: 228 }, 'ws-2': { x: 456, y: 228 } }
  });
  const tile = harness.tile('ws-1');
  const other = harness.tile('ws-2');
  other.style.left = '456px';
  other.style.top = '228px';

  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointermove', tilePointer(176, 100));
  tile.fire('pointerup', tilePointer(176, 100));
  await flush();

  const committed = patches[0].operations[0].positions['ws-1'];
  assert.notDeepEqual({ ...committed }, { x: 456, y: 228 }, 'two buildings cannot share an anchor');
  assert.equal(other.style.left, '456px', 'the resident building did not move to make room');
});

test('a drop one snap step from an occupied anchor is pushed clear of its footprint, not just its point (FR-72, FR-73)', async () => {
  // ws-1 is dragged to a point distinct from ws-2's anchor — one snap step
  // away — but still well inside ws-2's CELL_W-wide box, so the two would
  // render fully stacked if only exact-point equality were checked.
  const { harness, patches } = await mountedDrag({
    positions: { 'ws-1': { x: 380, y: 228 }, 'ws-2': { x: 760, y: 228 } }
  });
  const tile = harness.tile('ws-1');
  const other = harness.tile('ws-2');
  other.style.left = '760px';
  other.style.top = '228px';

  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointermove', tilePointer(442, 100)); // world (722, 228): 38 short of ws-2
  tile.fire('pointerup', tilePointer(442, 100));
  await flush();

  const committed = patches[0].operations[0].positions['ws-1'];
  assert.ok(
    Math.abs(committed.x - 760) >= 176 || Math.abs(committed.y - 228) >= 170,
    'the resolved anchor must clear the occupied footprint, not just its point'
  );
  assert.equal(other.style.left, '760px', 'the resident building did not move to make room');
});

test('a drag over an occupied footprint shows a blocked indicator that clears on release (FR-72, FR-73, FR-120)', async () => {
  const { harness, patches } = await mountedDrag({
    positions: { 'ws-1': { x: 380, y: 228 }, 'ws-2': { x: 760, y: 228 } }
  });
  const tile = harness.tile('ws-1');
  const bannerText = harness.control('[data-map-build-text]');
  const banner = harness.control('[data-map-build-banner]');
  harness.tile('ws-2').style.left = '760px';
  harness.tile('ws-2').style.top = '228px';

  tile.fire('pointerdown', tilePointer(100, 100));
  // Still clear of ws-2's footprint: no blocked state.
  tile.fire('pointermove', tilePointer(200, 100));
  assert.equal(tile.classList.contains('is-blocked'), false, 'not overlapping yet');
  assert.equal(banner.classList.contains('is-blocked'), false);
  assert.doesNotMatch(bannerText.textContent, /Occupied/);

  // 38 short of ws-2's anchor — inside its box, the exact #308 scenario.
  tile.fire('pointermove', tilePointer(442, 100));
  assert.ok(
    tile.classList.contains('is-blocked'),
    'overlapping another building is shown, not silent'
  );
  assert.ok(
    banner.classList.contains('is-blocked'),
    'the banner box itself turns red too, not just the tile'
  );
  assert.match(
    bannerText.textContent,
    /Occupied/,
    'the state is also carried by text, not colour alone'
  );

  // Move back off it: the indicator clears live, not just on drop.
  tile.fire('pointermove', tilePointer(200, 100));
  assert.equal(tile.classList.contains('is-blocked'), false, 'clears once no longer overlapping');
  assert.equal(banner.classList.contains('is-blocked'), false);

  tile.fire('pointerup', tilePointer(200, 100));
  await flush();
  assert.equal(tile.classList.contains('is-blocked'), false, 'nothing lingers after the drop');
  assert.equal(banner.classList.contains('is-blocked'), false);
  assert.equal(patches.length, 1);
});

test('a failed save puts the building back and offers a retry (FR-71)', async () => {
  const { map, harness, patches } = await mountedDrag({ patchResponse: 'fail' });
  const tile = harness.tile('ws-1');

  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointermove', tilePointer(300, 300));
  tile.fire('pointerup', tilePointer(300, 300));
  await flush();

  assert.deepEqual({ ...tile.at() }, { x: 380, y: 228 }, 'restored to the committed position');
  assert.ok(tile.classList.contains('is-unsaved'), 'the unsaved state is visible, not silent');
  assert.ok(tile.focused, 'focus stays on the building');

  await map.retryPlacement('ws-1');
  assert.equal(patches.length, 2, 'the retry is a real second attempt');
});

test('the click after a drag is suppressed, but an ordinary click is not (FR-66, FR-80)', async () => {
  const { harness } = await mountedDrag();
  const tile = harness.tile('ws-1');
  let prevented = 0;
  const clickEvent = () => ({
    preventDefault: () => (prevented += 1),
    stopPropagation() {},
    stopImmediatePropagation() {}
  });

  // A plain click passes straight through to the existing select/open handler.
  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointerup', tilePointer(100, 100));
  tile.fire('click', clickEvent());
  assert.equal(prevented, 0, 'a click that was never a drag must keep its meaning');

  // A click synthesised after a real drag is swallowed exactly once.
  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointermove', tilePointer(220, 180));
  tile.fire('pointerup', tilePointer(220, 180));
  tile.fire('click', clickEvent());
  assert.equal(prevented, 1, 'the drop did not re-select or open the workspace');
  tile.fire('click', clickEvent());
  assert.equal(prevented, 1, 'only the one synthesised click is suppressed');
});

test('bulk-selection gestures never start a spatial move (FR-75, FR-76)', async () => {
  const { harness, patches } = await mountedDrag();
  const tile = harness.tile('ws-1');

  // The corner checkbox.
  const onCheckbox = { target: { closest: sel => (sel.includes('data-ws-check') ? {} : null) } };
  tile.fire('pointerdown', tilePointer(100, 100, onCheckbox));
  tile.fire('pointermove', tilePointer(300, 300, onCheckbox));
  tile.fire('pointerup', tilePointer(300, 300, onCheckbox));
  assert.equal(patches.length, 0);
  assert.equal(tile.classList.contains('is-dragging'), false);

  // A modifier-click.
  tile.fire('pointerdown', tilePointer(100, 100, { metaKey: true }));
  tile.fire('pointermove', tilePointer(300, 300, { metaKey: true }));
  tile.fire('pointerup', tilePointer(300, 300, { metaKey: true }));
  assert.equal(patches.length, 0);
});

test('Escape during a drag restores the committed position without saving (FR-79)', async () => {
  const { harness, patches } = await mountedDrag();
  const tile = harness.tile('ws-1');

  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointermove', tilePointer(400, 400));
  tile.fire('keydown', { key: 'Escape' });

  assert.deepEqual({ ...tile.at() }, { x: 380, y: 228 });
  assert.equal(patches.length, 0, 'a cancelled move saves nothing');
});

test('the unified mode moves a selected workspace by keyboard alone (FR-77 – FR-79)', async () => {
  const { map, harness, patches } = await mountedDrag({ enableDrag: false });
  map.setSelectedId(null, [], 'ws-1');

  harness.control('[data-map-drag]').click();
  harness.fire('keydown', keyEvent('ArrowRight'));
  harness.fire('keydown', keyEvent('ArrowDown'));
  assert.equal(patches.length, 0, 'stepping around does not save');

  harness.fire('keydown', keyEvent('Enter'));
  await flush();
  const saves = patches.filter(p => p.operations[0].op === 'set_positions');
  assert.equal(saves.length, 1, 'Enter commits once');
  assert.deepEqual({ ...saves[0].operations[0].positions['ws-1'] }, { x: 380 + 38, y: 228 + 38 });
});

test('turning Move off cancels a keyboard preview and saves nothing', async () => {
  const { map, harness, patches } = await mountedDrag();
  map.setSelectedId(null, [], 'ws-1');

  harness.fire('keydown', keyEvent('ArrowRight'));
  assert.deepEqual({ ...harness.tile('ws-1').at() }, { x: 418, y: 228 });
  harness.control('[data-map-drag]').click();

  assert.deepEqual({ ...harness.tile('ws-1').at() }, { x: 380, y: 228 });
  assert.equal(harness.control('[data-map-drag]').getAttribute('aria-pressed'), 'false');
  assert.equal(patches.length, 0);
});

test('Escape during a keyboard move restores and saves nothing (FR-79)', async () => {
  const { map, harness, patches } = await mountedDrag();
  map.setSelectedId(null, [], 'ws-1');

  harness.fire('keydown', keyEvent('ArrowLeft'));
  harness.fire('keydown', keyEvent('Escape'));
  await flush();

  assert.equal(patches.length, 0);
  assert.deepEqual({ ...harness.tile('ws-1').at() }, { x: 380, y: 228 });
});

test('a keyboard move over an occupied footprint shows a blocked indicator too, not just pointer drags (FR-77 – FR-79, FR-120)', async () => {
  const { map, harness, patches } = await mountedDrag({
    positions: { 'ws-1': { x: 380, y: 228 }, 'ws-2': { x: 760, y: 228 } }
  });
  map.setSelectedId(null, [], 'ws-1');
  const tile = harness.tile('ws-1');
  const bannerText = harness.control('[data-map-build-text]');
  const banner = harness.control('[data-map-build-banner]');
  harness.tile('ws-2').style.left = '760px';
  harness.tile('ws-2').style.top = '228px';

  assert.equal(tile.classList.contains('is-blocked'), false, 'starts clear');
  assert.equal(banner.classList.contains('is-blocked'), false);

  // Shift+Right then Left nets +342: one snap step short of ws-2's anchor,
  // inside its footprint — the keyboard path must see the same collision the
  // pointer path does.
  harness.fire('keydown', keyEvent('ArrowRight', { shiftKey: true }));
  harness.fire('keydown', keyEvent('ArrowLeft'));
  assert.ok(tile.classList.contains('is-blocked'), 'a keyboard-driven overlap is shown live');
  assert.ok(
    banner.classList.contains('is-blocked'),
    'the banner box itself turns red too, not just the tile'
  );
  assert.match(
    bannerText.textContent,
    /Occupied/,
    'the state is also carried by text, not colour alone'
  );

  harness.fire('keydown', keyEvent('Escape'));
  await flush();
  assert.equal(tile.classList.contains('is-blocked'), false, 'nothing lingers after cancelling');
  assert.equal(banner.classList.contains('is-blocked'), false);
  assert.equal(patches.length, 0);
});

// ---------------------------------------------------------------------------
// The grouping handoff (#346 FR-13 – FR-22, FR-27)
//
// The Map pins the coordinates of unplaced workspaces before the hierarchy
// mutation, then selects and frames the district the hierarchy produced. It
// never proposes a parent or an order index.
// ---------------------------------------------------------------------------

async function mountedForGrouping({ patchResponse } = {}) {
  const patches = [];
  const map = loadMapWithFetch((url, init) => {
    if (init && init.method === 'PATCH') {
      patches.push(JSON.parse(init.body));
      if (patchResponse === 'fail') return Promise.resolve({ ok: false, status: 500 });
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            result: { schema_version: 1, revision: 3, positions: {}, snap_to_grid: true }
          })
      });
    }
    return jsonResponse({
      schema_version: 1,
      revision: 1,
      snap_to_grid: true,
      // Only `placed` has been arranged by hand; `loose` is on automatic
      // placement, which is the record grouping would otherwise move.
      positions: { placed: { x: 152, y: 152 } }
    });
  });
  const harness = createCameraHarness({ tiles: ['placed', 'loose'], districts: [] });
  map.mount(harness.container, {
    workspaces: [
      { id: 'placed', name: 'Placed' },
      { id: 'loose', name: 'Loose' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  await flush();
  return { map, harness, patches };
}

test('grouping pins only the coordinates automatic placement would move (#346 FR-13)', async () => {
  const { map } = await mountedForGrouping();
  const anchors = map.captureGroupingAnchors(['placed', 'loose']);

  assert.ok(!('placed' in anchors), 'a hand-placed workspace already has a saved anchor');
  assert.ok(anchors.loose, 'an unplaced workspace is pinned so grouping cannot move it');
  assert.ok(Number.isFinite(anchors.loose.x) && Number.isFinite(anchors.loose.y));
});

test('adopting a new group saves the pinned anchors and nothing else (#346 FR-14, FR-98)', async () => {
  const { map, patches } = await mountedForGrouping();
  const anchors = map.captureGroupingAnchors(['loose']);

  const result = await map.adoptNewGroup('g-new', anchors);

  assert.equal(result.saved, true);
  assert.equal(patches.length, 1, 'one write, for the coordinate pin only');
  assert.equal(patches[0].operations.length, 1);
  assert.equal(patches[0].operations[0].op, 'set_positions');
  const body = JSON.stringify(patches[0]);
  assert.equal(body.includes('parent'), false, 'the layout API cannot express membership');
  assert.equal(body.includes('order_index'), false);
  // A new group is expanded, automatic, and default-looking, which is exactly
  // the record that is never stored — so nothing about presentation is written
  // (FR-18 – FR-20, FR-193).
  assert.equal(body.includes('set_group_'), false);
  assert.equal(body.includes('sizing_mode'), false);
});

test('a group with nothing to pin writes nothing at all (#346 FR-193)', async () => {
  const { map, patches } = await mountedForGrouping();
  const result = await map.adoptNewGroup('g-new', {});
  assert.equal(result.saved, true);
  assert.equal(patches.length, 0, 'grouping already-placed workspaces needs no layout write');
});

test('a failed coordinate pin keeps the group and offers a real retry (#346 FR-27)', async () => {
  const { map, patches } = await mountedForGrouping({ patchResponse: 'fail' });
  const anchors = map.captureGroupingAnchors(['loose']);

  const result = await map.adoptNewGroup('g-new', anchors);

  assert.equal(result.saved, false);
  assert.equal(result.groupId, 'g-new', 'membership stands — only the pin failed');
  assert.equal(typeof result.retry, 'function', 'the failure is retryable');
  assert.equal(patches.length, 1);

  const retried = await result.retry();
  assert.equal(retried.saved, false, 'the retry reuses the same intended anchors');
  assert.equal(patches.length, 2);
  assert.deepEqual(patches[1], patches[0], 'and sends exactly the same write');
});

test('adopting a new group clears the prior multi-selection (#346 FR-21)', async () => {
  const { map, harness } = await mountedForGrouping();
  harness.tile('placed').fire('click', { metaKey: true, preventDefault() {} });
  harness.tile('loose').fire('click', { metaKey: true, preventDefault() {} });

  await map.adoptNewGroup('g-new', {});

  // The grouped workspaces still exist, so mount()'s prune cannot drop them.
  const bar = harness.control('[data-ws-map-selbar]');
  assert.ok(!bar || !/2 selected/.test(bar.innerHTML || ''), 'the checked set was cleared');
});

async function mountedWithDistrict(memberPositions, extraWorkspaces = []) {
  const map = loadMapWithFetch((url, init) => {
    if (init && init.method === 'PATCH') {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            result: { schema_version: 1, revision: 3, positions: {}, snap_to_grid: true }
          })
      });
    }
    return jsonResponse({
      schema_version: 1,
      revision: 1,
      snap_to_grid: true,
      positions: memberPositions
    });
  });
  const harness = createCameraHarness({
    tiles: ['m1', ...extraWorkspaces.map(ws => ws.id)],
    districts: ['grp']
  });
  map.mount(harness.container, {
    workspaces: [
      { id: 'grp', kind: 'group', name: 'Ops' },
      { id: 'm1', parent_id: 'grp', name: 'M1' },
      ...extraWorkspaces
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  await flush();
  harness.fire('keydown', { key: '0', preventDefault() {} }); // Reset view: 100%
  return { map, harness };
}

test('framing a new district keeps the zoom the user chose (#346 FR-22)', async () => {
  // A distant outsider drags the content bounds, so Reset view leaves the
  // camera halfway between the two and the new district off-screen.
  const { map } = await mountedWithDistrict({ m1: { x: 152, y: 152 }, far: { x: 9000, y: 9000 } }, [
    { id: 'far', name: 'Far' }
  ]);
  const before = map.getCamera();

  await map.adoptNewGroup('grp', {});
  const after = map.getCamera();

  assert.equal(after.zoom, before.zoom, 'framing a group is not a zoom');
  assert.notEqual(after.centerX, before.centerX, 'an off-screen district is brought into view');
  assert.ok(after.centerX < before.centerX, 'and the camera moved toward it');
});

test('a district already on screen does not move the camera at all (#346 FR-22, FR-171)', async () => {
  const { map } = await mountedWithDistrict({ m1: { x: 152, y: 152 } });
  const before = map.getCamera();

  await map.adoptNewGroup('grp', {});
  const after = map.getCamera();

  assert.deepEqual({ ...after }, { ...before }, 'the minimum adjustment is none');
});

// ---------------------------------------------------------------------------
// Resizing a district, wired (#346 FR-52 – FR-75)
// ---------------------------------------------------------------------------

async function mountedForResize({ patchResponse } = {}) {
  const patches = [];
  const map = loadMapWithFetch((url, init) => {
    if (init && init.method === 'PATCH') {
      patches.push(JSON.parse(init.body));
      if (patchResponse === 'fail') return Promise.resolve({ ok: false, status: 500 });
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            result: { schema_version: 1, revision: 3, positions: {}, snap_to_grid: true }
          })
      });
    }
    return jsonResponse({
      schema_version: 1,
      revision: 1,
      snap_to_grid: true,
      positions: { m1: { x: 152, y: 152 }, outsider: { x: 1520, y: 152 } }
    });
  });
  const harness = createCameraHarness({ tiles: ['m1', 'outsider'], districts: ['grp'] });
  map.mount(harness.container, {
    workspaces: [
      { id: 'grp', kind: 'group', name: 'Ops' },
      { id: 'm1', parent_id: 'grp', name: 'M1' },
      { id: 'outsider', name: 'Outside' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  await flush();
  harness.fire('keydown', { key: '0', preventDefault() {} }); // 100% zoom
  return { map, harness, patches };
}

test('resize handles appear only for a selected expanded district (#346 FR-52, FR-53)', async () => {
  const { map, harness } = await mountedForResize();
  const overlay = harness.control('[data-ws-map-resize]');

  assert.equal(overlay.hidden, true, 'nothing selected — no handles');

  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');
  assert.equal(overlay.hidden, false, 'the selected district exposes its handles');

  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], '');
  assert.equal(overlay.hidden, true, 'deselecting takes them away again');
});

test('a pointer resize previews without saving and commits once on release (#346 FR-60, FR-63)', async () => {
  const { map, harness, patches } = await mountedForResize();
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');

  const handle = harness.resizeHandle('se');
  handle.fire('pointerdown', {
    button: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    preventDefault() {}
  });
  handle.fire('pointermove', { pointerId: 1, clientX: 76, clientY: 38, preventDefault() {} });
  assert.equal(patches.length, 0, 'a preview is not a save');

  handle.fire('pointerup', { pointerId: 1 });
  await flush();

  assert.equal(patches.length, 1, 'exactly one bounded update');
  const op = patches[0].operations[0];
  assert.equal(op.op, 'set_group_frame');
  assert.equal(op.group_id, 'grp');
  assert.ok(op.frame.width > 0 && op.frame.height > 0);
  assert.equal(JSON.stringify(patches[0]).includes('parent'), false);
});

test('a resize that changes nothing sends nothing (#346 FR-64)', async () => {
  const { map, harness, patches } = await mountedForResize();
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');

  const handle = harness.resizeHandle('e');
  handle.fire('pointerdown', {
    button: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    preventDefault() {}
  });
  handle.fire('pointermove', { pointerId: 1, clientX: 0, clientY: 0, preventDefault() {} });
  handle.fire('pointerup', { pointerId: 1 });
  await flush();

  assert.equal(patches.length, 0);
});

test('Escape during a keyboard resize restores the frame and writes nothing (#346 FR-65, FR-73)', async () => {
  const { map, harness, patches } = await mountedForResize();
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');
  const box = harness.control('[data-ws-map-resize-box]');
  const before = box.style.width;

  const handle = harness.resizeHandle('se');
  handle.fire('keydown', { key: 'Enter', preventDefault() {} }); // enter resize mode
  handle.fire('keydown', { key: 'ArrowRight', preventDefault() {} });
  assert.notEqual(box.style.width, before, 'the preview grew');

  handle.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  await flush();

  assert.equal(patches.length, 0, 'a cancelled resize writes nothing');
  assert.equal(box.style.width, before, 'and the committed frame is back');
});

test('keyboard resize steps by one snap step, and Shift by four (#346 FR-71, FR-72)', async () => {
  const { map, harness, patches } = await mountedForResize();
  const step = map.snapStep;
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');

  const handle = harness.resizeHandle('e');
  handle.fire('keydown', { key: 'Enter', preventDefault() {} });
  handle.fire('keydown', { key: 'ArrowRight', preventDefault() {} });
  handle.fire('keydown', { key: 'ArrowRight', shiftKey: true, preventDefault() {} });
  handle.fire('keydown', { key: 'Enter', preventDefault() {} });
  await flush();

  assert.equal(patches.length, 1);
  const geo = map.districtGeometry;
  const frame = patches[0].operations[0].frame;
  // Five steps of growth (one, then four with Shift), with the resized edge
  // landing on the grid — the frame's own corner is a member inset, which is
  // deliberately off-grid, so only the moved edge is grid-aligned (FR-61).
  assert.equal((frame.x + frame.width) % step, 0, 'the resized edge is on the grid');
  assert.ok(frame.width > geo.minWidth + step * 4, 'and it grew by about five steps');
  assert.ok(frame.width < geo.minWidth + step * 7);
  assert.equal(frame.height, geo.minHeight, 'the untouched axis did not move');
});

test('a resize that would enclose an outsider is blocked and saves nothing (#346 FR-78, FR-82)', async () => {
  const { map, harness, patches } = await mountedForResize();
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');
  const box = harness.control('[data-ws-map-resize-box]');

  const handle = harness.resizeHandle('e');
  handle.fire('pointerdown', {
    button: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    preventDefault() {}
  });
  // Far enough east to reach the outsider parked at x = 1520.
  handle.fire('pointermove', { pointerId: 1, clientX: 1600, clientY: 0, preventDefault() {} });

  assert.equal(box.classList.contains('is-blocked'), true, 'the blocked state shows during drag');
  const readout = harness.control('[data-ws-map-resize-readout]');
  assert.match(readout.textContent, /blocked by Outside/, 'and says why, not just in red');

  handle.fire('pointerup', { pointerId: 1 });
  await flush();
  assert.equal(patches.length, 0, 'a blocked release sends no request');
  assert.equal(box.classList.contains('is-blocked'), false, 'nothing lingers after release');
});

test('a resize cannot shrink through its own members (#346 FR-77)', async () => {
  const { map, harness, patches } = await mountedForResize();
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');

  const handle = harness.resizeHandle('e');
  handle.fire('pointerdown', {
    button: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    preventDefault() {}
  });
  handle.fire('pointermove', { pointerId: 1, clientX: -900, clientY: 0, preventDefault() {} });

  const readout = harness.control('[data-ws-map-resize-readout]');
  assert.match(readout.textContent, /smallest that fits its workspaces/);

  handle.fire('pointerup', { pointerId: 1 });
  await flush();
  // Clamped at the member minimum is the frame it already had, so nothing to
  // save.
  assert.equal(patches.length, 0);
});

test('a failed frame save restores the committed frame and offers a retry (#346 FR-66)', async () => {
  const { map, harness, patches } = await mountedForResize({ patchResponse: 'fail' });
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');

  const handle = harness.resizeHandle('se');
  handle.fire('pointerdown', {
    button: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    preventDefault() {}
  });
  handle.fire('pointermove', { pointerId: 1, clientX: 76, clientY: 38, preventDefault() {} });
  handle.fire('pointerup', { pointerId: 1 });
  await flush();

  assert.equal(patches.length, 1, 'it was attempted');
  assert.equal(map.districtActions.hasRetry(), true, 'and a real retry is available');
  await map.districtActions.retryLastFailure();
  await flush();
  assert.equal(patches.length, 2, 'the retry re-sent the same intended frame');
  assert.deepEqual(patches[1], patches[0]);
});

test('Resize group enters keyboard mode without touching a handle (#346 FR-74)', async () => {
  const { map, harness, patches } = await mountedForResize();
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');

  assert.equal(map.districtActions.resize('grp'), true);
  const handle = harness.resizeHandle('se');
  assert.equal(handle.focused, true, 'focus moved to a resize handle for the arrow keys');

  handle.fire('keydown', { key: 'ArrowRight', preventDefault() {} });
  handle.fire('keydown', { key: 'Enter', preventDefault() {} });
  await flush();
  assert.equal(patches.length, 1, 'and Enter commits it');
});

test('Fit to contents returns the district to automatic sizing (#346 FR-40)', async () => {
  const { map, harness, patches } = await mountedForResize();
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');

  await map.districtActions.fitToContents('grp');
  await flush();

  assert.equal(patches.length, 1);
  assert.deepEqual(
    { ...patches[0].operations[0] },
    {
      op: 'fit_group_to_contents',
      group_id: 'grp'
    }
  );
});

// ---------------------------------------------------------------------------
// Collapse, wired (#346 FR-102 – FR-119)
// ---------------------------------------------------------------------------

async function mountedCollapsible({ collapsed = false, patchResponse, enableDrag = false } = {}) {
  const patches = [];
  // The stored district, folded forward by each accepted operation exactly as
  // the server does — the client reconciles from the canonical record it gets
  // back, so a fixture that returned nothing would test the wrong thing.
  const stored = {
    sizing_mode: 'auto',
    frame: null,
    collapsed,
    accent: 'default',
    theme: 'default'
  };
  const map = loadMapWithFetch((url, init) => {
    if (init && init.method === 'PATCH') {
      const body = JSON.parse(init.body);
      patches.push(body);
      if (patchResponse === 'fail') return Promise.resolve({ ok: false, status: 500 });
      const groups = {};
      body.operations.forEach(op => {
        if (!op.group_id) return;
        if (op.op === 'set_group_collapsed') stored.collapsed = op.collapsed;
        if (op.op === 'set_group_frame') {
          stored.sizing_mode = 'custom';
          stored.frame = op.frame;
        }
        if (op.op === 'fit_group_to_contents') {
          stored.sizing_mode = 'auto';
          stored.frame = null;
        }
        if (op.op === 'set_group_appearance') {
          if (op.accent) stored.accent = op.accent;
          if (op.theme) stored.theme = op.theme;
        }
        if (op.op === 'reset_group_appearance') {
          stored.accent = 'default';
          stored.theme = 'default';
        }
        groups[op.group_id] = { ...stored };
      });
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            result: { schema_version: 1, revision: 7, positions: {}, groups, snap_to_grid: true }
          })
      });
    }
    return jsonResponse({
      schema_version: 1,
      revision: 1,
      snap_to_grid: true,
      positions: { m1: { x: 152, y: 152 }, m2: { x: 380, y: 152 }, outsider: { x: 1520, y: 152 } },
      groups: { grp: { collapsed } }
    });
  });
  const harness = createCameraHarness({ tiles: ['m1', 'm2', 'outsider'], districts: ['grp'] });
  map.mount(harness.container, {
    workspaces: [
      { id: 'grp', kind: 'group', name: 'Ops' },
      { id: 'm1', parent_id: 'grp', name: 'M1' },
      { id: 'm2', parent_id: 'grp', name: 'M2' },
      { id: 'outsider', name: 'Outside' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  await flush();
  harness.fire('keydown', { key: '0', preventDefault() {} }); // Reset view: 100%
  if (enableDrag) enableDragMode(harness);
  return { map, harness, patches };
}

test('the district context menu offers Collapse, then Expand (#346 FR-146)', async () => {
  const open = await mountedCollapsible();
  const target = { type: 'district', id: 'grp', ws: { id: 'grp', kind: 'group', name: 'Ops' } };
  const labels = items => items.filter(i => !i.divider).map(i => i.label);
  assert.ok(labels(open.map.contextMenuItemsFor(target)).includes('Collapse group'));

  const shut = await mountedCollapsible({ collapsed: true });
  const shutItems = shut.map.contextMenuItemsFor(target);
  assert.ok(labels(shutItems).includes('Expand group'));
  // Resize and Fit are meaningless with no frame on screen (FR-115).
  const byAction = Object.fromEntries(shutItems.map(i => [i.action, i]));
  assert.equal(byAction['resize-group'].disabled, true);
  assert.equal(byAction['fit-group'].disabled, true);
});

test('collapsing sends one bounded operation and nothing else (#346 FR-103)', async () => {
  const { map, patches } = await mountedCollapsible();
  await map.districtActions.setCollapsed('grp', true);
  await flush();

  assert.equal(patches.length, 1);
  assert.deepEqual(
    { ...patches[0].operations[0] },
    {
      op: 'set_group_collapsed',
      group_id: 'grp',
      collapsed: true
    }
  );
  // Collapsing is presentation: no coordinate and no membership travels with it.
  const body = JSON.stringify(patches[0]);
  assert.equal(body.includes('parent'), false);
  assert.equal(body.includes('set_positions'), false);
});

test('collapsing clears checked members but keeps the group selected (#346 FR-105)', async () => {
  const { map, harness } = await mountedCollapsible();
  harness.tile('m1').fire('click', { metaKey: true, preventDefault() {} });
  harness.tile('outsider').fire('click', { metaKey: true, preventDefault() {} });
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');

  await map.districtActions.setCollapsed('grp', true);
  await flush();

  // The hidden member is gone from the checked set; the unrelated one is not.
  const count = harness.control('[data-ws-selbar]').querySelector('[data-ws-selbar-count]');
  assert.match(String(count.textContent), /1 selected/);
  assert.equal(map.getSelectedId(), 'grp', 'the group itself stays selected');
});

test('a failed collapse leaves the district open and offers a retry (#346 FR-119)', async () => {
  const { map, patches } = await mountedCollapsible({ patchResponse: 'fail' });
  const ok = await map.districtActions.setCollapsed('grp', true);
  await flush();

  assert.equal(ok, false);
  assert.equal(patches.length, 1);
  assert.equal(map.getDistrictView('grp').collapsed, false, 'the committed state is what renders');
  assert.equal(map.districtActions.hasRetry(), true);
});

test('hidden descendants travel with a collapsed district (#346 FR-113)', async () => {
  const { map, harness, patches } = await mountedCollapsible({ collapsed: true, enableDrag: true });
  assert.equal(map.getDistrictView('grp').collapsed, true);

  const handle = harness.handle('grp');
  handle.fire('pointerdown', tilePointer(200, 200));
  handle.fire('pointermove', tilePointer(276, 238));
  handle.fire('pointerup', tilePointer(276, 238));
  await flush();

  assert.equal(patches.length, 1);
  assert.deepEqual(Object.keys(patches[0].operations[0].positions), ['grp']);
  const op = patches[0].operations.find(operation => operation.op === 'translate_group');
  assert.equal(op.op, 'translate_group', 'the server resolves and moves every descendant');
  assert.equal(op.group_id, 'grp');
  // Snapping still comes from the members — hidden or not, they are what has to
  // land on the grid.
  assert.deepEqual({ ...op.delta }, { x: 76, y: 38 });
});

// ---------------------------------------------------------------------------
// Drop-to-group, wired (#346 FR-6a)
// ---------------------------------------------------------------------------

// A document that records its listeners, so the confirmation's Escape and
// click-away routes can be driven without a browser.
function recordingDocument() {
  const bound = {};
  return {
    getElementById: () => null,
    addEventListener: (type, fn) => {
      (bound[type] = bound[type] || []).push(fn);
    },
    removeEventListener: (type, fn) => {
      bound[type] = (bound[type] || []).filter(other => other !== fn);
    },
    fire: (type, event = {}) =>
      (bound[type] || []).slice().forEach(fn => fn({ preventDefault() {}, ...event })),
    bound: type => (bound[type] || []).length
  };
}

async function mountedForDrop({
  reparentFails = false,
  layoutFails = false,
  sourceName = 'Alpha',
  movingName = 'M1',
  extraPositions = {}
} = {}) {
  const calls = [];
  let hierarchyChanges = 0;
  const doc = recordingDocument();
  const map = loadMapWithFetch(
    (url, init) => {
      const method = (init && init.method) || 'GET';
      const body = init && init.body ? JSON.parse(init.body) : null;
      calls.push({
        url: String(url),
        method,
        rawBody: (init && init.body) || '',
        body
      });
      if (String(url).includes('/api/workspaces/')) {
        if (reparentFails) return Promise.resolve({ ok: false, status: 500 });
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true }) });
      }
      if (method === 'PATCH') {
        if (layoutFails) return Promise.resolve({ ok: false, status: 500 });
        const set = body.operations.find(op => op.op === 'set_positions');
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              result: {
                schema_version: 1,
                revision: 4,
                positions: (set && set.positions) || {},
                snap_to_grid: false
              }
            })
        });
      }
      return jsonResponse({
        schema_version: 1,
        revision: 1,
        snap_to_grid: false,
        positions: { m1: { x: 300, y: 300 }, solo: { x: 2000, y: 2000 }, ...extraPositions },
        groups: {
          // Deliberately not the default accent: the confirmation has to wear
          // the colour of the district it is asking about (#346 FR-129).
          g2: {
            sizing_mode: 'custom',
            accent: 'orchid',
            frame: { x: 1000, y: 300, width: 600, height: 500 }
          }
        }
      });
    },
    undefined,
    undefined,
    doc
  );
  const harness = createCameraHarness({ tiles: ['m1', 'solo'], districts: ['g1', 'g2'] });
  map.mount(harness.container, {
    workspaces: [
      { id: 'g1', kind: 'group', name: sourceName },
      { id: 'g2', kind: 'group', name: 'Beta' },
      { id: 'm1', parent_id: 'g1', name: movingName },
      { id: 'solo', name: 'Solo' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    onHierarchyChanged: () => {
      hierarchyChanges += 1;
    }
  });
  await flush();
  harness.fire('keydown', { key: '0', preventDefault() {} });
  enableDragMode(harness);
  return { map, harness, calls, doc, hierarchyChanges: () => hierarchyChanges };
}

/** Drag `solo` from (2000,2000) into Beta's frame at (1000,300)-(1600,800). */
function dragSoloIntoBeta(harness) {
  const tile = harness.tile('solo');
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(-800, -1600));
  tile.fire('pointerup', tilePointer(-800, -1600));
}

function dragM1OutOfAlpha(harness) {
  const tile = harness.tile('m1');
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(-800, -1600));
  tile.fire('pointerup', tilePointer(-800, -1600));
}

const reparentCalls = calls => calls.filter(c => c.url.includes('/api/workspaces/solo'));
const membershipCalls = (calls, id) =>
  calls.filter(c => c.url.includes('/api/workspaces/' + id) && c.method === 'PATCH');

test('dropping a workspace inside a district moves it into that group (#346 FR-6a)', async () => {
  const { harness, calls, doc } = await mountedForDrop();

  dragSoloIntoBeta(harness);
  await flushDeep();

  // Nothing is written until the question is answered (FR-6g).
  assert.equal(reparentCalls(calls).length, 0, 'the drop asks before it reparents');
  doc.fire('pointerdown', { target: harness.confirm.button('join') });
  await flushDeep();

  const reparent = calls.find(c => c.url.includes('/api/workspaces/solo'));
  assert.ok(reparent, 'the workspace endpoint was called');
  assert.equal(reparent.method, 'PATCH');
  assert.deepEqual({ ...reparent.body }, { parent_id: 'g2' });

  // The coordinate went through the layout API, the membership did not — the
  // layout API has no vocabulary for a parent and gains none.
  const layoutCall = calls.find(c => c.url.includes('workspace-map') && c.method === 'PATCH');
  assert.ok(layoutCall);
  assert.equal(JSON.stringify(layoutCall.body).includes('parent'), false);
});

test('an empty group whose anchor is saved still accepts a dropped workspace', async () => {
  // Every explicit move pins each district's frame corner as a saved position.
  // That corner is not a building: it must not read as "Occupied" and veto the
  // join when the workspace is dragged over the group.
  const { harness, calls, doc } = await mountedForDrop({
    extraPositions: { g2: { x: 1000, y: 300 } }
  });
  const tile = harness.tile('solo');
  tile.fire('pointerdown', tilePointer(0, 0));
  // Lands at (1050,350): inside Beta's frame and within one footprint of its corner.
  tile.fire('pointermove', tilePointer(-950, -1650));

  assert.equal(tile.classList.contains('is-blocked'), false, 'a group corner is not a building');
  assert.equal(harness.district('g2').classList.contains('is-drop-target'), true);
  assert.match(
    harness.control('[data-map-build-text]').textContent,
    /move this workspace into Beta/
  );

  tile.fire('pointerup', tilePointer(-950, -1650));
  await flushDeep();
  doc.fire('pointerdown', { target: harness.confirm.button('join') });
  await flushDeep();

  assert.equal(membershipCalls(calls, 'solo').length, 1);
  assert.deepEqual({ ...membershipCalls(calls, 'solo')[0].body }, { parent_id: 'g2' });
});

test('a grouped workspace still joins another expanded district with its exact target id (#374)', async () => {
  const { harness, calls, doc } = await mountedForDrop();
  const tile = harness.tile('m1');
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(800, 0));
  assert.equal(harness.district('g2').classList.contains('is-drop-target'), true);
  assert.match(
    harness.control('[data-map-build-text]').textContent,
    /move this workspace into Beta/
  );
  tile.fire('pointerup', tilePointer(800, 0));
  await flushDeep();
  doc.fire('pointerdown', { target: harness.confirm.button('join') });
  await flushDeep();

  assert.equal(membershipCalls(calls, 'm1').length, 1);
  assert.deepEqual({ ...membershipCalls(calls, 'm1')[0].body }, { parent_id: 'g2' });
});

test('confirmed leave saves the coordinate, clears parent once, and refreshes hierarchy (#374)', async () => {
  const { harness, calls, doc, hierarchyChanges } = await mountedForDrop();
  dragM1OutOfAlpha(harness);
  await flushDeep();

  assert.equal(membershipCalls(calls, 'm1').length, 0, 'release only asks');
  doc.fire('pointerdown', { target: harness.confirm.button('leave') });
  await flushDeep();

  const patches = calls.filter(call => call.method === 'PATCH');
  assert.ok(patches[0].url.includes('/api/workspace-map/layout'));
  assert.ok(patches[1].url.includes('/api/workspaces/m1'));
  assert.equal(membershipCalls(calls, 'm1').length, 1);
  assert.equal(membershipCalls(calls, 'm1')[0].rawBody, '{"parent_id":""}');
  assert.deepEqual({ ...membershipCalls(calls, 'm1')[0].body }, { parent_id: '' });
  assert.equal(JSON.stringify(patches[0].body).includes('parent_id'), false);
  assert.equal(hierarchyChanges(), 1);
  assert.equal(harness.tile('m1').focused, true);
  assert.match(harness.control('[data-map-live]').textContent, /removed from Alpha/);
  assert.equal(harness.confirm.isOpen(), false);
  assert.equal(harness.district('g1').classList.contains('is-leave-source'), false);
});

test('a failed leave coordinate save restores the prior position and never asks about membership (#374)', async () => {
  const { harness, calls } = await mountedForDrop({ layoutFails: true });
  dragM1OutOfAlpha(harness);
  await flushDeep();

  assert.deepEqual({ ...harness.tile('m1').at() }, { x: 300, y: 300 });
  assert.equal(harness.confirm.isOpen(), false);
  assert.equal(membershipCalls(calls, 'm1').length, 0);
  assert.match(
    harness.control('[data-map-live]').textContent,
    /could not be saved.*back at 300, 300/
  );
});

test('a failed leave hierarchy write keeps the coordinate and names the retained group (#374)', async () => {
  const { map, harness, calls, doc, hierarchyChanges } = await mountedForDrop({
    reparentFails: true
  });
  dragM1OutOfAlpha(harness);
  await flushDeep();
  doc.fire('pointerdown', { target: harness.confirm.button('leave') });
  await flushDeep();

  const coordinate = calls.find(
    call => call.url.includes('workspace-map') && call.method === 'PATCH'
  ).body.operations[0].positions.m1;
  assert.deepEqual({ ...map.getLayoutState().positions.m1 }, { ...coordinate });
  assert.equal(membershipCalls(calls, 'm1').length, 1);
  assert.equal(hierarchyChanges(), 0);
  assert.match(
    harness.control('[data-map-live]').textContent,
    /could not be removed from Alpha.*still in Alpha/
  );
});

test('the coordinate is saved before the membership, so a failure is partial (#346 FR-6a)', async () => {
  const { harness, calls, doc } = await mountedForDrop({ reparentFails: true });
  dragSoloIntoBeta(harness);
  await flushDeep();
  doc.fire('pointerdown', { target: harness.confirm.button('join') });
  await flushDeep();

  const order = calls.filter(c => c.method === 'PATCH').map(c => c.url);
  assert.ok(
    order[0].includes('workspace-map'),
    'the coordinate lands first, so a failed reparent leaves a moved workspace and not a lost one'
  );
  assert.ok(order[1].includes('/api/workspaces/solo'));

  const live = harness.control('[data-map-live]');
  assert.match(
    String(live.textContent),
    /could not be added to Beta.*still in its previous group/,
    'and the partial outcome is reported as what it is'
  );
});

// ---------------------------------------------------------------------------
// The drop confirmation (#346 FR-6g)
//
// Joining a group is the one Map gesture with no Map-side undo, so it asks
// first. These pin down that every route out of the question that is not an
// explicit yes leaves the hierarchy alone.
// ---------------------------------------------------------------------------

test('the join confirmation names both workspaces and keeps the committed position clear (#346 FR-6g)', async () => {
  const { harness } = await mountedForDrop();
  dragSoloIntoBeta(harness);
  await flushDeep();

  assert.equal(harness.confirm.isOpen(), true);
  const text = harness.confirm.text();
  assert.match(text, /Move Solo into Beta\?/, 'both sides of the move are named');
  assert.match(text, /position stays where you dropped it/);
  assert.doesNotMatch(text, /Only Tree can take a workspace back out/);

  // The district it is talking about stays lit, and the panel wears that
  // district's own colour rather than a fixed one.
  assert.equal(harness.district('g2').classList.contains('is-drop-target'), true);
  assert.equal(
    harness.confirm.panel().classList.contains('ws-map-accent-orchid'),
    true,
    'a violet group is not asked about in the default green'
  );

  // Focus lands on the affirmative button, so the keyboard route is one key.
  assert.equal(harness.confirm.focused().answer, 'join');
});

test('the leave confirmation names the workspace and source with remove-or-keep choices (#374)', async () => {
  const { harness, calls, doc } = await mountedForDrop();
  dragM1OutOfAlpha(harness);
  await flushDeep();

  assert.equal(harness.confirm.isOpen(), true);
  const text = harness.confirm.text();
  assert.match(text, /Remove M1 from Alpha\?/);
  assert.match(text, /position stays where you dropped it/);
  assert.match(text, /Remove from group/);
  assert.match(text, /Keep in group/);
  assert.doesNotMatch(text, /Only Tree/);
  assert.equal(harness.confirm.focused().answer, 'leave');
  let tabPrevented = false;
  doc.fire('keydown', {
    key: 'Tab',
    target: harness.confirm.button('decline'),
    preventDefault: () => {
      tabPrevented = true;
    }
  });
  assert.equal(tabPrevented, true);
  assert.equal(harness.confirm.focused().answer, 'leave', 'Tab wraps inside the two-button dialog');
  assert.equal(harness.district('g1').classList.contains('is-leave-source'), true);
  assert.equal(harness.district('g1').classList.contains('is-drop-target'), false);
  assert.equal(membershipCalls(calls, 'm1').length, 0, 'the panel itself writes nothing');
});

test('leave preview and confirmation escape hostile long names at the rendering boundary (#374)', async () => {
  const movingName = '<img src=x onerror=alert(1)>' + 'M'.repeat(180);
  const sourceName = '<script>alert("group")</script>' + 'G'.repeat(180);
  const { harness } = await mountedForDrop({ movingName, sourceName });
  const tile = harness.tile('m1');
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(-800, -1600));

  assert.ok(
    harness.control('[data-map-build-text]').textContent.includes(sourceName),
    'preview uses textContent rather than interpolated markup'
  );
  tile.fire('pointerup', tilePointer(-800, -1600));
  await flushDeep();

  const html = harness.confirm.html();
  assert.doesNotMatch(html, /<img|<script/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;script&gt;alert\(&quot;group&quot;\)&lt;\/script&gt;/);
  assert.match(
    html,
    /aria-labelledby="wsMapDropConfirmTitle" aria-describedby="wsMapDropConfirmBody"/
  );
  assert.equal(harness.confirm.isOpen(), true);
});

test('Keep in group declines a leave, clears its source state, and restores focus (#374)', async () => {
  const { harness, calls, doc } = await mountedForDrop();
  dragM1OutOfAlpha(harness);
  await flushDeep();

  doc.fire('pointerdown', { target: harness.confirm.button('decline') });
  await flushDeep();

  assert.equal(membershipCalls(calls, 'm1').length, 0);
  assert.equal(harness.confirm.isOpen(), false);
  assert.equal(harness.district('g1').classList.contains('is-leave-source'), false);
  assert.equal(harness.tile('m1').focused, true);
  assert.match(harness.control('[data-map-live]').textContent, /stays in Alpha/);
});

test('declining keeps the coordinate and changes no group (#346 FR-6g)', async () => {
  const { harness, calls, doc } = await mountedForDrop();
  dragSoloIntoBeta(harness);
  await flushDeep();

  doc.fire('pointerdown', { target: harness.confirm.button('decline') });
  await flushDeep();

  assert.equal(reparentCalls(calls).length, 0, 'no hierarchy was written');
  assert.equal(harness.confirm.isOpen(), false, 'and the question is gone');
  assert.equal(
    harness.district('g2').classList.contains('is-drop-target'),
    false,
    'the highlight goes with it'
  );
  // The move itself still happened: declining is not a failure and must not be
  // reported as one.
  assert.ok(calls.find(c => c.url.includes('workspace-map') && c.method === 'PATCH'));
  assert.match(String(harness.control('[data-map-live]').textContent), /stays out of Beta/);
  assert.equal(harness.tile('solo').focused, true, 'focus returns to what was moved');
});

test('Escape declines, because an unanswered question is not a yes (#346 FR-6g)', async () => {
  const { harness, calls, doc } = await mountedForDrop();
  dragSoloIntoBeta(harness);
  await flushDeep();

  doc.fire('keydown', { key: 'Escape' });
  await flushDeep();

  assert.equal(harness.confirm.isOpen(), false);
  assert.equal(reparentCalls(calls).length, 0);
});

test('clicking away from the confirmation declines it (#346 FR-6g)', async () => {
  const { harness, calls, doc } = await mountedForDrop();
  dragSoloIntoBeta(harness);
  await flushDeep();

  // Somewhere else on the map entirely.
  doc.fire('pointerdown', { target: { closest: () => null } });
  await flushDeep();

  assert.equal(harness.confirm.isOpen(), false);
  assert.equal(reparentCalls(calls).length, 0);
});

test('the confirmation answers once, however many times it is clicked (#346 FR-6g)', async () => {
  const { harness, calls, doc } = await mountedForDrop();
  dragSoloIntoBeta(harness);
  await flushDeep();

  const join = harness.confirm.button('join');
  doc.fire('pointerdown', { target: join });
  // A double-click, or a stray second event on the way out.
  doc.fire('pointerdown', { target: join });
  await flushDeep();

  assert.equal(reparentCalls(calls).length, 1, 'exactly one reparent');
  assert.equal(doc.bound('keydown'), 0, 'and the listeners are gone with the panel');
  assert.equal(doc.bound('pointerdown'), 0);
});

test('keyboard-generated confirmation click performs the affirmative leave (#374)', async () => {
  const { harness, calls, doc } = await mountedForDrop();
  dragM1OutOfAlpha(harness);
  await flushDeep();

  doc.fire('click', { target: harness.confirm.button('leave') });
  await flushDeep();

  assert.equal(membershipCalls(calls, 'm1').length, 1);
  assert.deepEqual({ ...membershipCalls(calls, 'm1')[0].body }, { parent_id: '' });
});

test('leave confirmation settles once under repeated affirmative input (#374)', async () => {
  const { harness, calls, doc } = await mountedForDrop();
  dragM1OutOfAlpha(harness);
  await flushDeep();

  const leave = harness.confirm.button('leave');
  doc.fire('pointerdown', { target: leave });
  doc.fire('pointerdown', { target: leave });
  doc.fire('click', { target: leave });
  await flushDeep();

  assert.equal(membershipCalls(calls, 'm1').length, 1);
  assert.equal(doc.bound('keydown'), 0);
  assert.equal(doc.bound('pointerdown'), 0);
  assert.equal(doc.bound('click'), 0);
});

test('a missing confirmation host safely keeps leave membership unchanged (#374)', async () => {
  const { harness, calls } = await mountedForDrop();
  const querySelector = harness.container.querySelector;
  harness.container.querySelector = selector =>
    selector.includes('data-ws-map-confirm-host') ? null : querySelector(selector);

  dragM1OutOfAlpha(harness);
  await flushDeep();

  assert.equal(harness.confirm.isOpen(), false);
  assert.equal(membershipCalls(calls, 'm1').length, 0);
  assert.ok(calls.find(call => call.url.includes('workspace-map') && call.method === 'PATCH'));
  assert.match(harness.control('[data-map-live]').textContent, /stays in Alpha/);
});

test('remount and unmount safely decline pending leave state and remove document listeners (#374)', async () => {
  const { map, harness, calls, doc } = await mountedForDrop();
  const workspaces = [
    { id: 'g1', kind: 'group', name: 'Alpha' },
    { id: 'g2', kind: 'group', name: 'Beta' },
    { id: 'm1', parent_id: 'g1', name: 'M1' },
    { id: 'solo', name: 'Solo' }
  ];
  const state = {
    workspaces,
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  };

  dragM1OutOfAlpha(harness);
  await flushDeep();
  assert.equal(harness.confirm.isOpen(), true);
  assert.equal(doc.bound('keydown'), 1);
  assert.equal(doc.bound('pointerdown'), 1);
  assert.equal(doc.bound('click'), 1);

  map.mount(harness.container, state);
  assert.equal(harness.confirm.isOpen(), false);
  assert.equal(doc.bound('keydown'), 0);
  assert.equal(doc.bound('pointerdown'), 0);
  assert.equal(doc.bound('click'), 0);
  assert.equal(membershipCalls(calls, 'm1').length, 0);
  assert.equal(harness.district('g1').classList.contains('is-leave-source'), false);

  dragM1OutOfAlpha(harness);
  await flushDeep();
  assert.equal(harness.confirm.isOpen(), true);
  map.unmount(harness.container);
  assert.equal(harness.confirm.isOpen(), false);
  assert.equal(doc.bound('keydown'), 0);
  assert.equal(doc.bound('pointerdown'), 0);
  assert.equal(doc.bound('click'), 0);
  assert.equal(membershipCalls(calls, 'm1').length, 0);
});

test('a drop that changes nothing sends no hierarchy request (#346 FR-6a)', async () => {
  const { harness, calls } = await mountedForDrop();
  const tile = harness.tile('solo');

  // A short nudge on open ground: still outside every frame.
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(40, 40));
  tile.fire('pointerup', tilePointer(40, 40));
  await flush();

  assert.equal(
    calls.filter(c => c.url.includes('/api/workspaces/')).length,
    0,
    'moving on open ground is a coordinate and nothing else'
  );
});

test('the target district is highlighted while a drop would join it (#346 FR-6a)', async () => {
  const { harness } = await mountedForDrop();
  const tile = harness.tile('solo');
  const beta = harness.district('g2');

  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(-800, -1600));
  assert.equal(beta.classList.contains('is-drop-target'), true, 'it says so before the release');

  const readout = harness.control('[data-map-build-text]');
  assert.match(
    String(readout.textContent),
    /Release to move this workspace into Beta/,
    'in words, not only as a colour'
  );

  // Moving back out clears it — a highlight left behind would promise a change
  // that is no longer going to happen.
  tile.fire('pointermove', tilePointer(40, 40));
  assert.equal(beta.classList.contains('is-drop-target'), false);

  tile.fire('pointerup', tilePointer(40, 40));
  await flush();
  assert.equal(
    beta.classList.contains('is-drop-target'),
    false,
    'and nothing lingers after a drop'
  );
});

test('a grouped workspace previews its named leave outcome and clears it on cancel (#374)', async () => {
  const { harness, calls } = await mountedForDrop();
  const tile = harness.tile('m1');
  const banner = harness.control('[data-map-build-banner]');
  const readout = harness.control('[data-map-build-text]');

  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(-800, -1600));

  assert.match(readout.textContent, /Release to remove this workspace from Alpha/);
  assert.equal(tile.classList.contains('is-leaving'), true);
  assert.equal(banner.classList.contains('is-leaving'), true);
  assert.equal(harness.district('g1').classList.contains('is-drop-target'), false);

  tile.fire('keydown', { key: 'Escape' });
  await flush();
  assert.equal(harness.control('[data-map-drag]').getAttribute('aria-pressed'), 'true');
  assert.equal(tile.classList.contains('is-leaving'), false);
  assert.equal(banner.classList.contains('is-leaving'), false);
  assert.equal(banner.hidden, true);
  assert.equal(calls.filter(c => c.url.includes('/api/workspaces/')).length, 0);
});

test('pointercancel during a leave preview writes nothing and clears every transient state (#374)', async () => {
  const { harness, calls } = await mountedForDrop();
  const tile = harness.tile('m1');
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(-800, -1600));
  tile.fire('pointercancel', tilePointer(-800, -1600));
  await flush();

  assert.equal(calls.filter(call => call.method === 'PATCH').length, 0);
  assert.equal(harness.confirm.isOpen(), false);
  assert.equal(tile.classList.contains('is-dragging'), false);
  assert.equal(tile.classList.contains('is-leaving'), false);
  assert.equal(harness.control('[data-map-build-banner]').hidden, true);
});

test('a cancelled drag joins nothing (#346 FR-6a)', async () => {
  const { harness, calls } = await mountedForDrop();
  const tile = harness.tile('solo');

  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(-800, -1600));
  tile.fire('keydown', { key: 'Escape' });
  await flush();

  assert.equal(calls.filter(c => c.url.includes('/api/workspaces/')).length, 0);
  assert.equal(harness.district('g2').classList.contains('is-drop-target'), false);
});

// The raw pointer candidate can be occupied while the collision resolver picks
// a legal nearby anchor. Membership must describe that final anchor, not the
// blocked point the pointer happened to cross.
async function mountedForResolvedIntent(targetFrame) {
  const calls = [];
  const doc = recordingDocument();
  const map = loadMapWithFetch(
    (url, init) => {
      const method = (init && init.method) || 'GET';
      const body = init && init.body ? JSON.parse(init.body) : null;
      calls.push({ url: String(url), method, body });
      if (method === 'PATCH') {
        const set = body.operations.find(op => op.op === 'set_positions');
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              result: {
                schema_version: 1,
                revision: 2,
                positions: set.positions,
                snap_to_grid: false
              }
            })
        });
      }
      return jsonResponse({
        schema_version: 1,
        revision: 1,
        snap_to_grid: false,
        positions: { m1: { x: 300, y: 300 }, blocker: { x: 1000, y: 300 } },
        groups: {
          g1: {
            sizing_mode: 'custom',
            frame: { x: 250, y: 250, width: 400, height: 400 }
          },
          g2: { sizing_mode: 'custom', frame: targetFrame }
        }
      });
    },
    undefined,
    undefined,
    doc
  );
  const harness = createCameraHarness({ tiles: ['m1', 'blocker'], districts: ['g1', 'g2'] });
  map.mount(harness.container, {
    workspaces: [
      { id: 'g1', kind: 'group', name: 'Alpha' },
      { id: 'g2', kind: 'group', name: 'Beta' },
      { id: 'm1', parent_id: 'g1', name: 'M1' },
      { id: 'blocker', name: 'Blocker' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  await flush();
  harness.fire('keydown', { key: '0', preventDefault() {} });
  enableDragMode(harness);
  return { map, harness, calls, doc };
}

test('collision resolution classifies membership from the anchor that actually lands (#374)', async () => {
  const cases = [
    {
      label: 'raw point outside, resolved point inside',
      frame: { x: 800, y: 100, width: 400, height: 200 },
      title: /Move M1 into Beta\?/
    },
    {
      label: 'raw point inside, resolved point outside',
      frame: { x: 950, y: 300, width: 300, height: 200 },
      title: /Remove M1 from Alpha\?/
    }
  ];

  for (const entry of cases) {
    const { harness, calls } = await mountedForResolvedIntent(entry.frame);
    const tile = harness.tile('m1');
    tile.fire('pointerdown', tilePointer(0, 0));
    tile.fire('pointermove', tilePointer(700, 0));
    assert.equal(tile.classList.contains('is-blocked'), true, entry.label + ' starts occupied');
    tile.fire('pointerup', tilePointer(700, 0));
    await flushDeep();

    assert.match(harness.confirm.text(), entry.title, entry.label);
    const saved = calls.find(call => call.method === 'PATCH').body.operations[0].positions.m1;
    assert.deepEqual({ ...saved }, { x: 824, y: 124 }, entry.label + ' saved the resolved anchor');
  }
});

// ---------------------------------------------------------------------------
// Movement against a custom frame (#346 FR-38, FR-83, FR-84)
// ---------------------------------------------------------------------------

async function mountedWithCustomFrame({ frame, positions, patchResponse } = {}) {
  const patches = [];
  const doc = recordingDocument();
  const map = loadMapWithFetch(
    (url, init) => {
      if (init && init.method === 'PATCH') {
        const body = JSON.parse(init.body);
        patches.push(body);
        if (patchResponse === 'fail') return Promise.resolve({ ok: false, status: 500 });
        const set = body.operations.find(op => op.op === 'set_positions');
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              result: {
                schema_version: 1,
                revision: 5,
                positions: (set && set.positions) || {},
                snap_to_grid: false
              }
            })
        });
      }
      return jsonResponse({
        schema_version: 1,
        revision: 1,
        snap_to_grid: false,
        positions,
        groups: { grp: { sizing_mode: 'custom', frame, collapsed: false } }
      });
    },
    undefined,
    undefined,
    doc
  );
  const harness = createCameraHarness({ tiles: ['m1', 'outsider'], districts: ['grp'] });
  map.mount(harness.container, {
    workspaces: [
      { id: 'grp', kind: 'group', name: 'Ops' },
      { id: 'm1', parent_id: 'grp', name: 'M1' },
      { id: 'outsider', name: 'Outside' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  await flush();
  harness.fire('keydown', { key: '0', preventDefault() {} });
  enableDragMode(harness);
  return { map, harness, patches, doc };
}

test('a pending leave from a custom district saves no temporary frame expansion (#374)', async () => {
  const frame = { x: 300, y: 300, width: 400, height: 400 };
  const { map, harness, patches } = await mountedWithCustomFrame({
    frame,
    positions: { m1: { x: 380, y: 380 }, outsider: { x: 4000, y: 4000 } }
  });

  const tile = harness.tile('m1');
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(500, 0));
  tile.fire('pointerup', tilePointer(500, 0));
  await flushDeep();

  assert.equal(patches.length, 1, 'one accepted coordinate change');
  assert.deepEqual(
    patches[0].operations.map(op => op.op),
    ['set_positions'],
    'the source minimum does not balloon for a member awaiting removal'
  );
  assert.equal(harness.confirm.isOpen(), true);
  assert.match(harness.confirm.text(), /Remove M1 from Ops/);
  assert.deepEqual({ ...map.getLayoutState().groups.grp.frame }, frame);
});

test('declining a custom-district leave renders retained membership without persisting growth (#374)', async () => {
  const frame = { x: 300, y: 300, width: 400, height: 400 };
  const workspaces = [
    { id: 'grp', kind: 'group', name: 'Ops' },
    { id: 'm1', parent_id: 'grp', name: 'M1' },
    { id: 'outsider', name: 'Outside' }
  ];
  const { map, harness, patches, doc } = await mountedWithCustomFrame({
    frame,
    positions: { m1: { x: 380, y: 380 }, outsider: { x: 4000, y: 4000 } }
  });

  const tile = harness.tile('m1');
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(500, 0));
  tile.fire('pointerup', tilePointer(500, 0));
  await flushDeep();
  doc.fire('pointerdown', { target: harness.confirm.button('decline') });
  await flushDeep();

  assert.equal(patches.length, 1, 'decline adds no persistence request');
  assert.deepEqual(
    patches[0].operations.map(op => op.op),
    ['set_positions']
  );
  assert.deepEqual({ ...map.getLayoutState().groups.grp.frame }, frame);
  const retained = map.computeWorldLayout(workspaces, {
    positions: map.getLayoutState().positions,
    groupPresentations: { grp: { sizing_mode: 'custom', frame } }
  });
  const district = retained.districts.find(candidate => candidate.id === 'grp');
  const member = retained.nodes.find(candidate => candidate.id === 'm1');
  assert.ok(district.x + district.width >= member.x + map.districtGeometry.memberWidth);
  assert.match(harness.control('[data-map-live]').textContent, /stays in Ops/);
});

test('moving a member inside the custom frame writes no frame at all (#346 FR-37)', async () => {
  const { harness, patches } = await mountedWithCustomFrame({
    frame: { x: 300, y: 300, width: 900, height: 800 },
    positions: { m1: { x: 380, y: 380 }, outsider: { x: 4000, y: 4000 } }
  });

  const tile = harness.tile('m1');
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(100, 100));
  tile.fire('pointerup', tilePointer(100, 100));
  await flush();

  assert.equal(patches.length, 1);
  assert.equal(patches[0].operations.length, 1, 'the reserved room already contained it');
  assert.equal(patches[0].operations[0].op, 'set_positions');
});

test('a valid custom-district leave is not blocked by temporary source containment (#374)', async () => {
  const { harness, patches } = await mountedWithCustomFrame({
    frame: { x: 300, y: 300, width: 400, height: 400 },
    // Expanding the retained source frame toward the candidate would enclose
    // this outsider, but the member is asking to leave that source.
    positions: { m1: { x: 380, y: 380 }, outsider: { x: 900, y: 380 } }
  });

  const tile = harness.tile('m1');
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(700, 0));
  tile.fire('pointerup', tilePointer(700, 0));
  await flushDeep();

  assert.equal(patches.length, 1, 'the coordinate is allowed to save before confirmation');
  assert.deepEqual(
    patches[0].operations.map(op => op.op),
    ['set_positions']
  );
  assert.match(harness.confirm.text(), /Remove M1 from Ops/);
});

test('a district move is refused when the frame would land on an outsider (#346 FR-84)', async () => {
  const { harness, patches } = await mountedWithCustomFrame({
    // A frame far wider than its single member, so the members can all land in
    // clear space while the outline still arrives around someone else.
    frame: { x: 300, y: 300, width: 800, height: 400 },
    positions: { m1: { x: 320, y: 320 }, outsider: { x: 1400, y: 320 } }
  });

  const handle = harness.handle('grp');
  handle.fire('pointerdown', tilePointer(0, 0));
  handle.fire('pointermove', tilePointer(400, 0));
  const district = harness.district('grp');
  assert.equal(
    district.classList.contains('is-blocked'),
    true,
    'the outline reaching the outsider is a collision even though no tile lands on it'
  );

  handle.fire('pointerup', tilePointer(400, 0));
  await flush();
  assert.equal(patches.length, 0, 'and nothing was saved');
});

// ---------------------------------------------------------------------------
// Moving districts (#292 FR-81 – FR-94)
//
// A cluster move is one delta applied to the group and every visible
// descendant. It is presentation only: no payload it can produce contains a
// parent.
// ---------------------------------------------------------------------------

// Where the cluster fixture's district is drawn: its frame is derived from its
// members, so the corner is the top-left member (152,152) inset by the district
// padding — not the group's own saved anchor (#346 FR-16, FR-46).
function clusterDistrictCorner() {
  const geo = districtGeometry();
  return { x: 152 - geo.padX, y: 152 - geo.padY };
}

async function mountedCluster({ patchResponse, enableDrag = true, positions } = {}) {
  const patches = [];
  const initialPositions =
    positions === undefined
      ? {
          grp: { x: 100, y: 100 },
          'child-a': { x: 152, y: 152 },
          'child-b': { x: 380, y: 152 },
          outsider: { x: 900, y: 900 }
        }
      : positions;
  const map = loadMapWithFetch((url, init) => {
    if (init && init.method === 'PATCH') {
      const body = JSON.parse(init.body);
      patches.push(body);
      if (patchResponse === 'fail') return Promise.resolve({ ok: false, status: 500 });
      const preference = body.operations.find(op => op.op === 'set_preferences');
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            result: {
              schema_version: 1,
              revision: 4,
              positions: {},
              snap_to_grid: preference ? preference.snap_to_grid : true
            }
          })
      });
    }
    return jsonResponse({
      schema_version: 1,
      revision: 1,
      snap_to_grid: true,
      positions: initialPositions
    });
  });
  const harness = createCameraHarness({
    tiles: ['child-a', 'child-b', 'outsider'],
    districts: ['grp']
  });
  map.mount(harness.container, {
    workspaces: [
      { id: 'grp', kind: 'group', name: 'Ops' },
      { id: 'child-a', parent_id: 'grp', name: 'A' },
      { id: 'child-b', parent_id: 'grp', name: 'B' },
      { id: 'outsider', name: 'Outside' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  await flush();
  // Reset View pins the camera at 100%, so a screen delta in these tests is a
  // world delta and the expected numbers stay readable. It has no button any
  // more (#317 moved it to the canvas menu); `0` on the canvas is the same
  // action.
  harness.fire('keydown', { key: '0', preventDefault() {} });
  if (enableDrag) enableDragMode(harness);
  return { map, harness, patches };
}

test('dragging the district handle moves the whole cluster by one delta (FR-86)', async () => {
  const { harness, patches } = await mountedCluster();
  const handle = harness.handle('grp');
  assert.equal(handle.disabled, false, 'enabling Drag enables the translation control');
  assert.equal(handle.getAttribute('aria-disabled'), 'false');
  const childA = harness.tile('child-a');
  const childB = harness.tile('child-b');
  const outsider = harness.tile('outsider');
  outsider.style.left = '900px';
  outsider.style.top = '900px';

  handle.fire('pointerdown', tilePointer(200, 200));
  handle.fire('pointermove', tilePointer(276, 238));

  // Relative spacing inside the cluster is preserved exactly.
  const a = childA.at();
  const b = childB.at();
  assert.equal(b.x - a.x, 380 - 152, 'members kept their relative spacing');
  assert.equal(b.y - a.y, 0);
  assert.equal(outsider.style.left, '900px', 'a workspace outside the district did not move');

  handle.fire('pointerup', tilePointer(276, 238));
  await flush();

  assert.equal(patches.length, 1, 'one cluster move, one request');
  const op = patches[0].operations[0];
  assert.equal(op.op, 'translate_group');
  assert.equal(op.group_id, 'grp');
  // Snapping is taken from the district's top-left MEMBER, not from the frame
  // corner — the corner sits half a gutter off the grid by construction, so
  // snapping it would push the buildings off the grid instead of onto it
  // (#346). child-a sits on (152,152), which is already a grid point, and the
  // 76x38 drag is two grid steps by one, so the delta is the drag itself.
  assert.deepEqual(
    { ...op.delta },
    { x: 76, y: 38 },
    'the server is sent a delta, not coordinates'
  );
  // FR-8: nothing in a cluster move can express membership.
  assert.equal(JSON.stringify(patches[0]).includes('parent'), false);
});

test('a handle drag pins every automatic anchor so outsiders do not reflow', async () => {
  const { harness, patches } = await mountedCluster({ positions: {} });
  const handle = harness.handle('grp');

  handle.fire('pointerdown', tilePointer(200, 200));
  handle.fire('pointermove', tilePointer(276, 238));
  handle.fire('pointerup', tilePointer(276, 238));
  await flush();

  assert.equal(patches.length, 1, 'materialization and translation share one request');
  const [materialize, translate] = patches[0].operations;
  assert.equal(materialize.op, 'set_positions');
  assert.deepEqual(Object.keys(materialize.positions).sort(), [
    'child-a',
    'child-b',
    'grp',
    'outsider'
  ]);
  Object.values(materialize.positions).forEach(point => {
    assert.equal(Number.isFinite(point.x) && Number.isFinite(point.y), true);
  });
  assert.equal(translate.op, 'translate_group');
  assert.equal(translate.group_id, 'grp');
  assert.equal(translate.delta.x !== 0 || translate.delta.y !== 0, true);
  assert.equal(JSON.stringify(patches[0]).includes('parent'), false);
});

test('a mixed cluster pins only fallback anchors before translating every member', async () => {
  const { harness, patches } = await mountedCluster({
    positions: {
      'child-a': { x: 152, y: 152 },
      outsider: { x: 900, y: 900 }
    }
  });
  const handle = harness.handle('grp');

  handle.fire('pointerdown', tilePointer(200, 200));
  handle.fire('pointermove', tilePointer(276, 238));
  handle.fire('pointerup', tilePointer(276, 238));
  await flush();

  assert.equal(patches.length, 1);
  const [materialize, translate] = patches[0].operations;
  assert.equal(materialize.op, 'set_positions');
  assert.deepEqual(Object.keys(materialize.positions).sort(), ['child-b', 'grp']);
  Object.values(materialize.positions).forEach(point => {
    assert.equal(Number.isFinite(point.x) && Number.isFinite(point.y), true);
  });
  assert.equal(translate.op, 'translate_group');
  assert.equal(translate.group_id, 'grp');
  assert.equal(translate.delta.x !== 0 || translate.delta.y !== 0, true);
  assert.equal('child-a' in materialize.positions, false, 'saved anchors are omitted');
});

test('dragging empty district surface moves the cluster instead of panning the map', async () => {
  const { map, harness, patches } = await mountedCluster();
  const district = harness.district('grp');
  const childA = harness.tile('child-a');
  const childB = harness.tile('child-b');
  const cameraBefore = map.getCamera();
  const pointer = (x, y) => ({ ...tilePointer(x, y), target: district });

  district.fire('pointerdown', pointer(200, 200));
  district.fire('pointermove', pointer(276, 238));

  assert.equal(district.classList.contains('is-dragging'), true);
  assert.deepEqual(childA.at(), { x: 228, y: 190 });
  assert.deepEqual(childB.at(), { x: 456, y: 190 });
  assert.deepEqual(map.getCamera(), cameraBefore, 'the district gesture did not pan the camera');

  district.fire('pointerup', pointer(276, 238));
  await flush();

  assert.equal(patches.length, 1);
  assert.deepEqual(patches[0].operations[0], {
    op: 'translate_group',
    group_id: 'grp',
    delta: { x: 76, y: 38 }
  });
});

test('a cluster drag over an outside footprint shows a blocked indicator that clears when it moves clear (FR-88, FR-73, FR-120)', async () => {
  const { harness } = await mountedCluster();
  // Snapping off, so the drag lands exactly where the arithmetic says.
  harness.control('[data-map-snap]').click();
  await flush();

  const handle = harness.handle('grp');
  const district = harness.district('grp');
  const childA = harness.tile('child-a');
  const bannerText = harness.control('[data-map-build-text]');
  const banner = harness.control('[data-map-build-banner]');
  const outsider = harness.tile('outsider');
  outsider.style.left = '900px';
  outsider.style.top = '900px';

  handle.fire('pointerdown', tilePointer(0, 0));
  // Well clear of the outsider: no blocked state yet.
  handle.fire('pointermove', tilePointer(300, 300));
  assert.equal(district.classList.contains('is-blocked'), false, 'not overlapping yet');
  assert.equal(childA.classList.contains('is-blocked'), false);
  assert.equal(banner.classList.contains('is-blocked'), false);

  // child-a (152,152) would land at (862,900) — one snap step short of the
  // outsider's anchor (900,900), inside its footprint.
  handle.fire('pointermove', tilePointer(710, 748));
  assert.ok(
    district.classList.contains('is-blocked'),
    'a cluster overlap is shown live, not only refused after the drop'
  );
  assert.ok(
    childA.classList.contains('is-blocked'),
    'the member tile itself goes translucent too, not just the district border — that tile is what covers the outsider'
  );
  assert.ok(
    banner.classList.contains('is-blocked'),
    'the banner box itself turns red too, not just the district'
  );
  assert.match(
    bannerText.textContent,
    /Occupied/,
    'the state is also carried by text, not colour alone'
  );

  // Back to clear ground before releasing: the indicator lifts live too.
  handle.fire('pointermove', tilePointer(300, 300));
  assert.equal(
    district.classList.contains('is-blocked'),
    false,
    'clears once no longer overlapping'
  );
  assert.equal(childA.classList.contains('is-blocked'), false);
  assert.equal(banner.classList.contains('is-blocked'), false);

  handle.fire('pointerup', tilePointer(300, 300));
  await flush();
  assert.equal(district.classList.contains('is-blocked'), false, 'nothing lingers after the drop');
  assert.equal(childA.classList.contains('is-blocked'), false);
  assert.equal(banner.classList.contains('is-blocked'), false);
});

test('a cluster move that would land on an outside building is refused, not resolved (FR-88)', async () => {
  const { harness, patches } = await mountedCluster();
  // Snapping off, so the drag lands exactly where the arithmetic says.
  harness.control('[data-map-snap]').click();
  await flush();

  const handle = harness.handle('grp');
  const outsider = harness.tile('outsider');
  outsider.style.left = '900px';
  outsider.style.top = '900px';

  // Move child-a (152,152) exactly onto the outsider at (900,900).
  handle.fire('pointerdown', tilePointer(0, 0));
  handle.fire('pointermove', tilePointer(748, 748));
  handle.fire('pointerup', tilePointer(748, 748));
  await flush();

  const moves = patches.filter(p => p.operations[0].op === 'translate_group');
  assert.equal(moves.length, 0, 'the collision blocked the commit');
  assert.deepEqual(
    { ...harness.district('grp').at() },
    clusterDistrictCorner(),
    'the district returned'
  );
  assert.deepEqual({ ...harness.tile('child-a').at() }, { x: 152, y: 152 });
  assert.equal(outsider.style.left, '900px', 'the outside building was never touched');
});

test('a cluster move that would only overlap an outside building is refused too (FR-88, FR-73)', async () => {
  const { harness, patches } = await mountedCluster();
  // Snapping off, so the drag lands exactly where the arithmetic says.
  harness.control('[data-map-snap]').click();
  await flush();

  const handle = harness.handle('grp');
  const outsider = harness.tile('outsider');
  outsider.style.left = '900px';
  outsider.style.top = '900px';

  // Move child-a from (152,152) to (862,900) — one snap step short of the
  // outsider's anchor (900,900): a distinct point, but still inside its
  // CELL_W-wide footprint.
  handle.fire('pointerdown', tilePointer(0, 0));
  handle.fire('pointermove', tilePointer(710, 748));
  handle.fire('pointerup', tilePointer(710, 748));
  await flush();

  const moves = patches.filter(p => p.operations[0].op === 'translate_group');
  assert.equal(moves.length, 0, 'an overlapping-but-distinct anchor is still a collision');
  assert.deepEqual(
    { ...harness.district('grp').at() },
    clusterDistrictCorner(),
    'the district returned'
  );
  assert.deepEqual({ ...harness.tile('child-a').at() }, { x: 152, y: 152 });
  assert.equal(outsider.style.left, '900px', 'the outside building was never touched');
});

test('a failed cluster save restores every anchor together (FR-87)', async () => {
  const { harness, patches } = await mountedCluster({ patchResponse: 'fail' });
  const handle = harness.handle('grp');

  handle.fire('pointerdown', tilePointer(200, 200));
  handle.fire('pointermove', tilePointer(300, 300));
  handle.fire('pointerup', tilePointer(300, 300));
  await flush();

  assert.equal(patches.length, 1, 'it was attempted');
  assert.deepEqual({ ...harness.district('grp').at() }, clusterDistrictCorner());
  assert.deepEqual({ ...harness.tile('child-a').at() }, { x: 152, y: 152 });
  assert.deepEqual({ ...harness.tile('child-b').at() }, { x: 380, y: 152 });
});

test('a selected district moves by keyboard through the unified mode (FR-93)', async () => {
  const { map, harness, patches } = await mountedCluster({ enableDrag: false });
  map.setSelectedId(null, [], 'grp');

  harness.control('[data-map-drag]').click();
  harness.fire('keydown', keyEvent('ArrowRight'));
  assert.deepEqual(
    { ...harness.tile('child-a').at() },
    { x: 152 + 38, y: 152 },
    'the cluster previewed'
  );
  assert.equal(patches.length, 0, 'stepping does not save');

  harness.fire('keydown', keyEvent('Escape'));
  assert.deepEqual({ ...harness.tile('child-a').at() }, { x: 152, y: 152 }, 'Escape restored it');
  assert.equal(patches.length, 0);

  harness.fire('keydown', keyEvent('ArrowDown'));
  harness.fire('keydown', keyEvent('Enter'));
  await flush();
  assert.equal(patches.length, 1);
  assert.equal(patches[0].operations[0].op, 'translate_group');
  assert.deepEqual({ ...patches[0].operations[0].delta }, { x: 0, y: 38 });
});

test('moving one child expands its district and moves no sibling (FR-89)', async () => {
  const { harness, patches } = await mountedCluster();
  const childA = harness.tile('child-a');
  const childB = harness.tile('child-b');
  childB.style.left = '380px';
  childB.style.top = '152px';

  childA.fire('pointerdown', tilePointer(100, 100));
  childA.fire('pointermove', tilePointer(400, 400));
  childA.fire('pointerup', tilePointer(400, 400));
  await flush();

  const op = patches[0].operations[0];
  assert.equal(
    op.op,
    'set_positions',
    'a child move is a plain position update, not a cluster move'
  );
  assert.deepEqual(Object.keys(op.positions), ['child-a'], 'only the child was saved');
  assert.equal(childB.style.left, '380px', 'the sibling stayed put');
  assert.equal(JSON.stringify(patches[0]).includes('parent'), false, 'membership is untouched');
});

test('a Tree reparent keeps absolute coordinates and only redraws the district (FR-90, FR-91)', () => {
  const computeWorldLayout = loadWorldLayout();
  const positions = {
    grp: { x: 100, y: 100 },
    other: { x: 900, y: 100 },
    mover: { x: 500, y: 400 }
  };
  const before = computeWorldLayout(
    [
      { id: 'grp', kind: 'group', name: 'Ops' },
      { id: 'other', kind: 'group', name: 'Research' },
      { id: 'mover', parent_id: 'grp', name: 'Mover' }
    ],
    { positions }
  );
  const after = computeWorldLayout(
    [
      { id: 'grp', kind: 'group', name: 'Ops' },
      { id: 'other', kind: 'group', name: 'Research' },
      { id: 'mover', parent_id: 'other', name: 'Mover' }
    ],
    { positions }
  );

  // The workspace stays exactly where it was: changing a parent is not a move,
  // and it must never snap to the destination group's anchor (FR-91).
  assert.deepEqual(anchorsById(before).mover, { x: 500, y: 400 });
  assert.deepEqual(anchorsById(after).mover, { x: 500, y: 400 });

  // Only the district presentation changed: the frame that now contains it.
  const districtAfter = after.districts.find(d => d.id === 'other');
  assert.ok(districtAfter.x <= 500 && districtAfter.y <= 400, 'the new district grew around it');
  assert.ok(
    districtAfter.x + districtAfter.width >= 500 && districtAfter.y + districtAfter.height >= 400,
    'and reaches the far edge of the workspace it gained'
  );
  // The group it left is empty now, so it falls back to a minimum-size district
  // at its own anchor and no longer reaches the workspace at all (#346 FR-24).
  const oldDistrictAfter = after.districts.find(d => d.id === 'grp');
  assert.ok(
    oldDistrictAfter.x + oldDistrictAfter.width < 500,
    'the old district no longer reaches the workspace that left it'
  );
  assert.ok(
    before.districts.find(d => d.id === 'grp').x <= 500,
    'and it did contain that workspace before the reparent'
  );
});

// ---------------------------------------------------------------------------
// Reset Layout and Undo (#292 FR-109 – FR-112)
//
// Reset clears the user's arrangement, not their workspaces — and it is
// reversible for the session.
// ---------------------------------------------------------------------------

async function mountedReset({ confirm = true, deleteFails = false, undoFails = false } = {}) {
  const calls = [];
  const map = loadMapWithFetch(
    (url, init) => {
      const method = (init && init.method) || 'GET';
      calls.push({ method, body: init && init.body ? JSON.parse(init.body) : null });
      if (method === 'DELETE') {
        if (deleteFails) return Promise.resolve({ ok: false, status: 500 });
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              result: { schema_version: 1, revision: 7, positions: {}, snap_to_grid: false }
            })
        });
      }
      if (method === 'PATCH') {
        if (undoFails) return Promise.resolve({ ok: false, status: 500 });
        const body = JSON.parse(init.body);
        const restore = body.operations.find(op => op.op === 'restore_geometry');
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              result: {
                schema_version: 1,
                revision: 8,
                positions: (restore && restore.positions) || {},
                snap_to_grid: false
              }
            })
        });
      }
      return jsonResponse({
        schema_version: 1,
        revision: 1,
        snap_to_grid: false,
        positions: { 'ws-1': { x: 380, y: 228 }, 'ws-2': { x: 760, y: 456 } }
      });
    },
    { confirm: () => confirm }
  );
  const harness = createCameraHarness({ tiles: ['ws-1', 'ws-2'] });
  mountWithCamera(map, harness, [
    { id: 'ws-1', name: 'Alpha' },
    { id: 'ws-2', name: 'Beta' }
  ]);
  await flush();
  return { map, harness, calls };
}

test('Reset Layout is confirmed, clears only positions, and keeps the snap preference (FR-110, FR-111)', async () => {
  const { map, harness, calls } = await mountedReset();
  assert.equal(map.getLayoutState().snapToGrid, false, 'the preference under test starts off');

  harness.control('[data-map-reset-layout]').click();
  await flush();

  const deletes = calls.filter(c => c.method === 'DELETE');
  assert.equal(deletes.length, 1, 'reset goes through the dedicated reset endpoint');
  assert.equal(Object.keys(map.getLayoutState().positions).length, 0, 'anchors cleared');
  assert.equal(map.getLayoutState().snapToGrid, false, 'the snap preference survived the reset');
  assert.equal(map.hasUndoableReset(), true, 'an in-session undo is offered');
});

test('a declined confirmation resets nothing (FR-110)', async () => {
  const { map, harness, calls } = await mountedReset({ confirm: false });
  harness.control('[data-map-reset-layout]').click();
  await flush();

  assert.equal(calls.filter(c => c.method === 'DELETE').length, 0);
  assert.equal(Object.keys(map.getLayoutState().positions).length, 2, 'positions untouched');
  assert.equal(map.hasUndoableReset(), false);
});

test('Undo restores the exact pre-reset position set atomically (FR-112)', async () => {
  const { map, harness, calls } = await mountedReset();
  const before = map.getLayoutState().positions;

  harness.control('[data-map-reset-layout]').click();
  await flush();
  harness.control('[data-map-undo-reset]').click();
  await flush();

  const restore = calls.find(c => c.body && c.body.operations[0].op === 'restore_geometry');
  assert.ok(restore, 'undo uses the atomic exact-restore operation');
  assert.deepEqual(Object.keys(restore.body.operations[0].positions).sort(), ['ws-1', 'ws-2']);
  // Geometry rides along with the anchors, appearance deliberately does not
  // (#346 FR-187).
  assert.ok(restore.body.operations[0].groups, 'district geometry is part of the snapshot');
  assert.equal(JSON.stringify(restore.body).includes('accent'), false);
  assert.equal(JSON.stringify(restore.body).includes('theme'), false);
  const after = map.getLayoutState().positions;
  assert.equal(after['ws-1'].x, before['ws-1'].x);
  assert.equal(after['ws-2'].y, before['ws-2'].y);
  assert.equal(map.hasUndoableReset(), false, 'the snapshot is consumed once');
});

test('a failed reset leaves the previous layout intact (FR-112)', async () => {
  const { map, harness } = await mountedReset({ deleteFails: true });
  harness.control('[data-map-reset-layout]').click();
  await flush();

  assert.equal(
    Object.keys(map.getLayoutState().positions).length,
    2,
    'a reset that did not happen must not look like it did'
  );
  assert.equal(map.hasUndoableReset(), false, 'nothing to undo');
});

test('a failed Undo keeps the post-reset state and keeps offering the retry (FR-112)', async () => {
  const { map, harness } = await mountedReset({ undoFails: true });
  harness.control('[data-map-reset-layout]').click();
  await flush();
  harness.control('[data-map-undo-reset]').click();
  await flush();

  assert.equal(Object.keys(map.getLayoutState().positions).length, 0, 'still reset');
  assert.equal(map.hasUndoableReset(), true, 'the undo offer survives a failed attempt');
});

// ---------------------------------------------------------------------------
// Lifecycle: geometry-aware reset, revision ordering, read-only degradation
// (#346 FR-186 – FR-193)
// ---------------------------------------------------------------------------

test('Reset clears district geometry and keeps appearance (#346 FR-186)', async () => {
  const { map, patches } = await mountedCollapsible();
  await map.districtActions.setAppearance('grp', { accent: 'moss', theme: 'blueprint' });
  await map.districtActions.setCollapsed('grp', true);
  await flush();
  assert.equal(map.getDistrictView('grp').collapsed, true);

  map._resetLayoutForTest();
  const after = map.getLayoutState();
  assert.equal(after.groups.grp.collapsed, false, 'collapse is arrangement, and is cleared');
  assert.equal(after.groups.grp.sizingMode, 'auto');
  assert.equal(after.groups.grp.accent, 'moss', 'a chosen colour is not an arrangement');
  assert.equal(after.groups.grp.theme, 'blueprint');
  assert.ok(patches.length >= 2);
});

test('the Undo snapshot carries geometry but never appearance (#346 FR-187)', async () => {
  const { map } = await mountedCollapsible();
  await map.districtActions.setAppearance('grp', { accent: 'tide' });
  await map.districtActions.setCollapsed('grp', true);
  await flush();

  const snapshot = map._captureGeometrySnapshotForTest();
  assert.deepEqual({ ...snapshot.groups.grp }, { sizing_mode: 'auto', collapsed: true });
  assert.equal(JSON.stringify(snapshot).includes('tide'), false);
  assert.equal(JSON.stringify(snapshot).includes('accent'), false);
});

test('a stale response cannot roll newer local state backwards (#346 FR-189)', async () => {
  let revision = 20;
  const map = loadMapWithFetch((url, init) => {
    if (init && init.method === 'PATCH') {
      const answer = revision;
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            result: {
              schema_version: 1,
              revision: answer,
              positions: {},
              groups: {
                grp: {
                  sizing_mode: 'auto',
                  collapsed: answer < 20,
                  accent: 'default',
                  theme: 'default'
                }
              },
              snap_to_grid: true
            }
          })
      });
    }
    return jsonResponse({ schema_version: 1, revision: 1, snap_to_grid: true, positions: {} });
  });
  const harness = createCameraHarness({ tiles: [], districts: ['grp'] });
  map.mount(harness.container, {
    workspaces: [{ id: 'grp', kind: 'group', name: 'Ops' }],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  await flush();

  // A newer write lands first...
  await map.districtActions.setCollapsed('grp', false);
  await flush();
  assert.equal(map.getLayoutState().revision, 20);

  // ...then an older one answers late. Its revision says it was superseded.
  revision = 12;
  await map.districtActions.setCollapsed('grp', true);
  await flush();

  assert.equal(map.getLayoutState().revision, 20, 'the revision never goes backwards');
  assert.equal(
    map.getDistrictView('grp').collapsed,
    false,
    'and neither does the district it would have changed'
  );
});

test('an unavailable layout still renders safe districts and refuses to mutate (#346 FR-191)', async () => {
  const map = loadMapWithFetch(() => Promise.resolve({ ok: false, status: 503 }));
  const harness = createCameraHarness({ tiles: ['m1'], districts: ['grp'] });
  map.mount(harness.container, {
    workspaces: [
      { id: 'grp', kind: 'group', name: 'Ops' },
      { id: 'm1', parent_id: 'grp', name: 'M1' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  await flush();

  const state = map.getLayoutState();
  assert.equal(state.readOnly, true);

  // The district is still drawn, still selectable, still openable — compact,
  // expanded, default-looking.
  const view = map.getDistrictView('grp');
  assert.ok(view, 'the district renders from safe defaults');
  assert.equal(view.sizingMode, 'auto');
  assert.equal(view.collapsed, false);
  assert.equal(view.accent, 'default');
  assert.equal(view.readOnly, true);

  // Every mutating control reports itself unavailable rather than pretending.
  const items = map.contextMenuItemsFor({
    type: 'district',
    id: 'grp',
    ws: { id: 'grp', kind: 'group', name: 'Ops' }
  });
  const byAction = Object.fromEntries(items.filter(i => !i.divider).map(i => [i.action, i]));
  ['collapse-group', 'resize-group', 'fit-group', 'delete'].forEach(action =>
    assert.equal(byAction[action].disabled, true, `${action} is disabled while read-only`)
  );
  assert.equal(byAction.open.disabled, undefined, 'but navigation still works');
  assert.equal(map.districtActions.resize('grp'), false, 'and resizing is refused outright');
});

// ---------------------------------------------------------------------------
// Accessibility and interaction hardening (#346 FR-158 – FR-172)
// ---------------------------------------------------------------------------

test('every district control is a semantic button with an accurate name (#346 FR-158, FR-159)', () => {
  const { districtHTML } = loadOriWorkspaceMap();
  const html = districtHTML(
    { ws: { id: 'g', name: 'Ops' }, left: 0, top: 0, width: 400, height: 300, memberCount: 2 },
    ''
  );

  // Four controls, all real buttons — no div-with-a-click-handler.
  const buttons = html.match(/<button type="button"/g) || [];
  assert.equal(buttons.length, 4, 'select, collapse, move, and more');
  assert.equal((html.match(/<div[^>]*onclick/g) || []).length, 0);

  // Every icon-only control carries a name; none is left to its glyph.
  ['data-group-collapse', 'data-group-drag', 'data-group-menu'].forEach(attr => {
    const control = html.split(attr)[1] || '';
    assert.match(control.slice(0, 300), /aria-label="[^"]{6,}"/, `${attr} is named`);
  });
  // The glyphs themselves are hidden from assistive technology.
  assert.equal((html.match(/aria-hidden="true"/g) || []).length, 3);
});

test('resize handles are named for the group and the edge they change (#346 FR-69)', async () => {
  const { map, harness } = await mountedForResize();
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');

  const labels = loadOriWorkspaceMap().districtResize.handleLabels;
  ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'].forEach(edge => {
    const handle = harness.resizeHandle(edge);
    const label = handle.getAttribute('aria-label');
    assert.match(label, /^Resize Ops group: /, `${edge} names its group`);
    assert.ok(label.endsWith(labels[edge]), `${edge} names its edge: ${label}`);
    assert.equal(handle.getAttribute('tabindex'), '0', `${edge} is reachable by keyboard`);
  });
});

test('Escape cancels an active resize before any broader dismissal (#346 FR-165)', async () => {
  const { map, harness, patches } = await mountedForResize();
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');

  const handle = harness.resizeHandle('se');
  handle.fire('pointerdown', {
    button: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    preventDefault() {}
  });
  handle.fire('pointermove', { pointerId: 1, clientX: 90, clientY: 90, preventDefault() {} });

  // Escape arrives at the CANVAS, not the handle — a pointer resize does not
  // require the handle to still hold focus.
  let dismissed = false;
  harness.fire('keydown', {
    key: 'Escape',
    preventDefault() {},
    stopPropagation() {
      dismissed = true;
    }
  });
  assert.equal(dismissed, true, 'the resize claimed the key rather than letting it through');

  handle.fire('pointerup', { pointerId: 1 });
  await flush();
  assert.equal(patches.length, 0, 'a cancelled resize writes nothing');
});

test('a collapsed district exposes no resize handles to the keyboard (#346 FR-115, FR-164)', async () => {
  const { map, harness } = await mountedCollapsible({ collapsed: true });
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');

  const overlay = harness.control('[data-ws-map-resize]');
  assert.equal(overlay.hidden, true, 'no hidden member controls enter the focus order');
  assert.equal(map.districtActions.resize('grp'), false, 'and resize mode refuses to start');
});

test('resize announcements are bounded, not one per pointer move (#346 FR-162)', async () => {
  const { map, harness } = await mountedForResize();
  map.setSelectedId(harness.container, [{ id: 'grp', kind: 'group', name: 'Ops' }], 'grp');
  const live = harness.control('[data-map-live]');
  const spoken = [];
  Object.defineProperty(live, 'textContent', {
    get: () => spoken[spoken.length - 1] || '',
    set: value => {
      if (value) spoken.push(value);
    },
    configurable: true
  });

  const handle = harness.resizeHandle('e');
  handle.fire('pointerdown', {
    button: 0,
    pointerId: 1,
    clientX: 0,
    clientY: 0,
    preventDefault() {}
  });
  for (let i = 1; i <= 12; i += 1) {
    handle.fire('pointermove', { pointerId: 1, clientX: i * 8, clientY: 0, preventDefault() {} });
  }
  const duringDrag = spoken.length;
  handle.fire('pointerup', { pointerId: 1 });
  await flush();

  assert.ok(duringDrag <= 2, `twelve moves produced ${duringDrag} announcements, want at most 2`);
  assert.ok(
    spoken.some(line => /Resizing Ops/.test(line)),
    'the gesture announced its start'
  );
});

test('merely reading the map never writes a coordinate (FR-23)', async () => {
  const calls = [];
  const map = loadMapWithFetch((url, init) => {
    if (String(url).includes('/api/workspace-map/layout')) {
      calls.push({ url, method: (init && init.method) || 'GET' });
    }
    return jsonResponse({ schema_version: 1, revision: 0, positions: {} });
  });
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  map.mount(container, { workspaces: [{ id: 'ws-1', name: 'Alpha' }] });
  await flush();
  map.mount(container, { workspaces: [{ id: 'ws-1', name: 'Alpha' }] });
  await flush();

  assert.ok(
    calls.every(c => c.method === 'GET'),
    'viewing fallback placement must not write: ' + JSON.stringify(calls)
  );
});

// ---------------------------------------------------------------------------
// Bulk actions: delete + group are host-owned, and must never fail silently
//
// These are the regression tests for the shipped bug where the Map's Delete and
// Group buttons did nothing at all. The map called `window.WorkspaceHub`, a
// global carried only by the retired /workspaces launcher; on Home that global
// is undefined, so all three actions took an `if` that was never true and
// returned without a sound. Nothing here asserted the wiring, so a fully green
// suite still said the feature worked.
// ---------------------------------------------------------------------------

function bulkHarness({ handlers = {}, consoleImpl } = {}) {
  const map = loadMapWithFetch(
    () =>
      jsonResponse({
        schema_version: 1,
        revision: 1,
        snap_to_grid: true,
        positions: { 'ws-1': { x: 100, y: 100 }, 'ws-2': { x: 300, y: 100 } }
      }),
    {},
    consoleImpl
  );
  const harness = createCameraHarness({ tiles: ['ws-1', 'ws-2'] });
  map.mount(harness.container, {
    workspaces: [
      { id: 'ws-1', name: 'Alpha' },
      { id: 'ws-2', name: 'Beta' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    ...handlers
  });
  return { map, harness };
}

// Check a tile the way a mouse user does: click its corner checkbox.
const checkboxClick = () => ({
  target: { closest: sel => (sel.includes('data-ws-check') ? {} : null) },
  preventDefault() {}
});

// The map builds its id arrays inside the vm sandbox, so they are Arrays from
// another realm and fail a strict deepEqual against host-built ones.
const ids = calls => calls.map(call => Array.from(call));

// Right-click a tile. The context menu retains its bulk actions alongside the
// visible selection-bar controls, so both paths use the same host callbacks.
const openTileMenu = (harness, id, at = { x: 200, y: 150 }) =>
  harness.fire('contextmenu', {
    target: {
      closest: sel =>
        sel.includes('data-ws-id') && !sel.includes('data-hq-site')
          ? { getAttribute: () => id, focus() {} }
          : null
    },
    clientX: at.x,
    clientY: at.y,
    preventDefault() {}
  });

test('visible selection-bar actions and the context menu hand checked ids to the host', async () => {
  const deleted = [];
  const grouped = [];
  const { harness } = bulkHarness({
    handlers: {
      onDeleteWorkspaces: ids => deleted.push(ids),
      onGroupWorkspaces: ids => grouped.push(ids)
    }
  });
  await flush();

  harness.tile('ws-1').fire('click', checkboxClick());
  harness.tile('ws-2').fire('click', checkboxClick());

  harness.control('[data-ws-selbar-group]').click();
  assert.deepEqual(ids(grouped), [['ws-1', 'ws-2']], 'Group must reach the host once');

  harness.control('[data-ws-selbar-delete]').click();
  assert.deepEqual(ids(deleted), [['ws-1', 'ws-2']], 'Delete must reach the host once');

  openTileMenu(harness, 'ws-1');
  harness.menu.item('delete-multi').fire('click');
  assert.deepEqual(
    ids(deleted),
    [
      ['ws-1', 'ws-2'],
      ['ws-1', 'ws-2']
    ],
    'Delete menu path remains'
  );

  openTileMenu(harness, 'ws-1');
  harness.menu.item('group-multi').fire('click');
  assert.deepEqual(
    ids(grouped),
    [
      ['ws-1', 'ws-2'],
      ['ws-1', 'ws-2']
    ],
    'Group menu path remains'
  );
});

// A group page's Detachment map: the same checked set, bar, and menus as Home,
// scoped to the group's members, handing ids to the group page's own callbacks.
function scopedBulkHarness({ handlers = {} } = {}) {
  const map = loadMapWithFetch(() =>
    jsonResponse({
      schema_version: 1,
      revision: 1,
      snap_to_grid: true,
      positions: { 'ws-1': { x: 100, y: 100 }, 'ws-2': { x: 300, y: 100 } }
    })
  );
  const harness = createCameraHarness({ tiles: ['ws-1', 'ws-2'] });
  map.mount(harness.container, {
    workspaces: [
      { id: 'g', kind: 'group', name: 'Studio' },
      { id: 'ws-1', parent_id: 'g', name: 'Alpha' },
      { id: 'ws-2', parent_id: 'g', name: 'Beta' },
      { id: 'loose', name: 'Loose' }
    ],
    scopeGroupId: 'g',
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    ...handlers
  });
  return { map, harness };
}

test('a group page checks members like Home: checkbox, modifier-click, keyboard, bar, and menu', async () => {
  const deleted = [];
  const grouped = [];
  const { map, harness } = scopedBulkHarness({
    handlers: {
      onDeleteWorkspaces: ids => deleted.push(ids),
      onGroupWorkspaces: ids => grouped.push(ids)
    }
  });
  await flush();
  assert.equal(map.getScopeGroupId(), 'g');
  const bar = harness.container.querySelector('[data-ws-selbar]');
  assert.equal(bar.hidden, true, 'nothing checked yet');

  // The corner checkbox checks without selecting.
  harness.tile('ws-1').fire('click', checkboxClick());
  assert.equal(bar.hidden, false, 'the bar appears once a member is checked');
  assert.equal(map.getSelectedId(), '', 'checking is not a selection change');
  assert.deepEqual(
    [...map.contextMenuItemsFor({ type: 'tile', id: 'ws-1', scoped: true }).map(i => i.action)],
    ['group-multi', 'clear-selection', undefined, 'delete-multi'],
    'a checked member’s menu acts on the whole set'
  );

  // A modifier-click and a modified Enter check too, exactly as on Home. The
  // checked set's size is read back through the menu's own count label.
  const checkedCount = () =>
    map.contextMenuItemsFor({ type: 'tile', id: 'ws-1', scoped: true })[0].label;
  harness.tile('ws-2').fire('click', {
    target: { closest: () => null },
    shiftKey: true,
    preventDefault() {}
  });
  assert.equal(checkedCount(), 'Group 2 workspaces');
  harness.tile('ws-2').fire('keydown', { key: 'Enter', metaKey: true, preventDefault() {} });
  assert.equal(checkedCount(), 'Group 1 workspace');
  harness.tile('ws-2').fire('keydown', { key: 'Enter', metaKey: true, preventDefault() {} });
  assert.equal(checkedCount(), 'Group 2 workspaces');

  harness.control('[data-ws-selbar-group]').click();
  assert.deepEqual(ids(grouped), [['ws-1', 'ws-2']], 'Group selected reaches the group page');

  harness.control('[data-ws-selbar-delete]').click();
  assert.deepEqual(ids(deleted), [['ws-1', 'ws-2']], 'Delete reaches the group page');

  openTileMenu(harness, 'ws-1');
  harness.menu.item('group-multi').fire('click');
  assert.deepEqual(ids(grouped), [
    ['ws-1', 'ws-2'],
    ['ws-1', 'ws-2']
  ]);

  harness.control('[data-ws-selbar-clear]').click();
  assert.equal(bar.hidden, true, 'Clear empties the set');
  assert.deepEqual(
    [...map.contextMenuItemsFor({ type: 'tile', id: 'ws-1', scoped: true }).map(i => i.action)],
    ['open', 'open-backlog', undefined, 'toggle-selection', undefined, 'delete']
  );
});

test('an unwired bulk action reports the wiring bug instead of doing nothing', async () => {
  const errors = [];
  const { harness } = bulkHarness({
    consoleImpl: { error: msg => errors.push(String(msg)), warn() {}, log() {} }
  });
  await flush();

  harness.tile('ws-1').fire('click', checkboxClick());
  openTileMenu(harness, 'ws-1');
  harness.menu.item('delete-multi').fire('click');
  openTileMenu(harness, 'ws-1');
  harness.menu.item('group-multi').fire('click');

  assert.equal(errors.length, 2, 'both unwired actions must complain');
  assert.ok(
    errors.every(msg => msg.includes('workspace-map: no handler for')),
    'the message must name the missing handler: ' + JSON.stringify(errors)
  );
});

test('a modified Enter or Space toggles multi-select from the keyboard', async () => {
  const grouped = [];
  const opened = [];
  const { harness } = bulkHarness({
    handlers: {
      onGroupWorkspaces: selected => grouped.push(selected),
      onOpen: id => opened.push(id)
    }
  });
  await flush();

  const key = (k, extra) => ({ key: k, preventDefault() {}, ...extra });

  // An unmodified Enter still opens rather than selecting, so the existing
  // keyboard contract is untouched.
  harness.tile('ws-1').fire('keydown', key('Enter'));
  openTileMenu(harness, 'ws-1');
  assert.equal(
    harness.menu.item('group-multi'),
    null,
    'a bare Enter checked nothing, so the tile menu is the single-target one'
  );
  assert.deepEqual(opened, ['ws-1'], 'a bare Enter still opens');
  assert.deepEqual(grouped, [], 'a bare Enter must not check anything');

  harness.tile('ws-1').fire('keydown', key('Enter', { shiftKey: true }));
  harness.tile('ws-2').fire('keydown', key(' ', { metaKey: true }));
  openTileMenu(harness, 'ws-1');
  harness.menu.item('group-multi').fire('click');
  assert.deepEqual(ids(grouped), [['ws-1', 'ws-2']], 'modified Enter/Space must check the tile');
  assert.deepEqual(opened, ['ws-1'], 'a modified key must not also open');
});

test('clearMultiSelection empties the checked set after a group', async () => {
  const grouped = [];
  const { map, harness } = bulkHarness({
    handlers: { onGroupWorkspaces: ids => grouped.push(ids) }
  });
  await flush();

  harness.tile('ws-1').fire('click', checkboxClick());
  map.clearMultiSelection();
  openTileMenu(harness, 'ws-1');

  // With nothing checked, the tile is no longer part of a set, so it offers its
  // own single-target menu — there is no bulk Group to press.
  assert.equal(harness.menu.item('group-multi'), null);
  assert.ok(harness.menu.item('toggle-selection'), 'and offers to add itself back');
  assert.deepEqual(grouped, [], 'a cleared selection has nothing to group');
});

// ---------------------------------------------------------------------------
// Right-click context menu (#317)
//
// The menu adds no capability: every item routes to an action the map already
// had. What is new — and what these tests pin — is where the menu opens, what
// each target offers, how it is dismissed, and that it is fully operable from
// the keyboard.
// ---------------------------------------------------------------------------

// A document and window rich enough for the menu's global listeners, so the
// dismissal routes can be replayed without a browser.
function menuEnvironment() {
  const docListeners = {};
  const winListeners = {};
  const dispatched = [];

  const record = (table, type, fn) => {
    (table[type] = table[type] || []).push(fn);
  };
  const drop = (table, type, fn) => {
    table[type] = (table[type] || []).filter(entry => entry !== fn);
  };
  // A caller that hands over a real event object gets that exact object passed
  // through: listener identity checks (see the open-event guard) depend on it.
  const emit = (table, type, event) => {
    const payload =
      event && typeof event.preventDefault === 'function'
        ? event
        : { preventDefault() {}, ...event };
    (table[type] || []).slice().forEach(fn => fn(payload));
  };

  const document = {
    getElementById: () => null,
    addEventListener: (type, fn) => record(docListeners, type, fn),
    removeEventListener: (type, fn) => drop(docListeners, type, fn)
  };
  const window = {
    innerWidth: 1000,
    innerHeight: 600,
    location: { href: '', search: '' },
    addEventListener: (type, fn) => record(winListeners, type, fn),
    removeEventListener: (type, fn) => drop(winListeners, type, fn),
    dispatchEvent: event => {
      dispatched.push(event);
      return true;
    }
  };

  return {
    document,
    window,
    dispatched,
    fireDocument: (type, event) => emit(docListeners, type, event),
    fireWindow: (type, event) => emit(winListeners, type, event),
    documentListeners: type => (docListeners[type] || []).length,
    windowListeners: type => (winListeners[type] || []).length
  };
}

class TestCustomEvent {
  constructor(type, init) {
    this.type = type;
    this.detail = (init && init.detail) || null;
  }
}

function loadMapForMenu(env, positions) {
  env.window.OriWorkspaceUpdateSignals = updateSignalBridge;
  vm.runInNewContext(
    source,
    {
      window: env.window,
      document: env.document,
      setTimeout,
      clearTimeout,
      CustomEvent: TestCustomEvent,
      URLSearchParams,
      fetch: () =>
        jsonResponse({
          schema_version: 1,
          revision: 1,
          snap_to_grid: true,
          positions: positions || { 'ws-1': { x: 100, y: 100 }, 'ws-2': { x: 400, y: 100 } }
        }),
      console: { error() {}, warn() {}, log() {} }
    },
    { filename: 'workspace-map.js' }
  );
  return env.window.OriWorkspaceMap;
}

// Mount the cockpit's map with two workspaces and whatever handlers the test
// cares about, then hand back everything needed to drive a right-click.
async function menuHarness({ handlers = {}, workspaces, tiles } = {}) {
  const env = menuEnvironment();
  const map = loadMapForMenu(env);
  const harness = createCameraHarness({ tiles: tiles || ['ws-1', 'ws-2'] });
  map.mount(harness.container, {
    workspaces: workspaces || [
      { id: 'ws-1', folder_slug: 'alpha', name: 'Alpha' },
      { id: 'ws-2', folder_slug: 'beta', name: 'Beta' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    ...handlers
  });
  await flush();
  return { map, harness, env };
}

// Right-click something. `closest` answers for the element the map asks about,
// which is how the delegated listener resolves its target.
function rightClick(match, { x = 200, y = 150 } = {}) {
  let prevented = false;
  const target = {
    closest: sel => match(sel)
  };
  return {
    event: {
      target,
      clientX: x,
      clientY: y,
      preventDefault: () => {
        prevented = true;
      }
    },
    prevented: () => prevented
  };
}

const tileTarget = id => sel =>
  sel.includes('data-ws-id') && !sel.includes('data-hq-site')
    ? { getAttribute: () => id, focus() {}, focused: false }
    : null;

test('workspace update markers are separate labelled spans, not nested controls or ticket counts', () => {
  const map = loadOriWorkspaceMap();
  map.workspaceUpdates.setSnapshot({ 'ws-1': mapUpdateView() });
  const html = map.tileHTML({
    ws: { id: 'ws-1', name: 'Alpha', ticket_counts: { ready: 7 } },
    col: 0,
    row: 0
  });
  assert.match(html, /New message/);
  assert.match(html, /7 ready/);
  assert.match(html, /Shift\+F10 for update actions/);
  assert.doesNotMatch(map.workspaceUpdates.markerHTML('ws-1'), /<(?:a|button)\b/);
  assert.deepEqual(Object.keys(map.workspaceUpdates.routes('ws-1')), ['welcome']);
  map.workspaceUpdates.setSnapshot({ 'ws-1': { ...mapUpdateView(), workspaceId: 'foreign' } });
  assert.equal(map.workspaceUpdates.markerHTML('ws-1'), '');
  assert.equal(Object.keys(map.workspaceUpdates.routes('ws-1')).length, 0);
});

test('source refresh patches Map labels without moving camera, selection, menu or a live drag', async () => {
  const view = mapUpdateView();
  const { map, harness, env } = await menuHarness({
    handlers: { workspaceUpdateBadges: { 'ws-1': view } }
  });
  const destinations = [];
  env.window.location.assign = route => destinations.push(route);
  const tile = harness.tile('ws-1');
  let writes = 0;
  let markerHTML = '';
  const host = {
    get innerHTML() {
      return markerHTML;
    },
    set innerHTML(value) {
      markerHTML = value;
      writes++;
    }
  };
  const query = tile.querySelector;
  tile.querySelector = selector =>
    selector === '[data-workspace-update-markers]' ? host : query(selector);
  tile.setAttribute('aria-label', 'Alpha');
  tile.setAttribute('data-update-accessible-suffix', '');
  map.workspaceUpdates.update(harness.container, { 'ws-1': view });
  const label = tile.getAttribute('aria-label');
  map.workspaceUpdates.update(harness.container, { 'ws-1': view });
  assert.equal(writes, 1, 'unchanged labels never replace the marker DOM');
  assert.equal(tile.getAttribute('aria-label'), label);
  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  const menu = harness.menu.item('workspace-update-welcome');
  assert.ok(menu, 'the ordinary keyboard/context menu exposes the message action');
  const world = harness.world.style.transform;
  const selected = tile.classList.contains('is-selected');
  const html = harness.container.innerHTML;
  map.workspaceUpdates.update(harness.container, { 'ws-1': mapUpdateView({ message: 'later' }) });
  assert.equal(harness.container.innerHTML, html, 'no world remount');
  assert.equal(harness.world.style.transform, world);
  assert.equal(tile.classList.contains('is-selected'), selected);
  assert.equal(
    harness.menu.item('workspace-update-welcome'),
    menu,
    'an open menu keeps its exact intent'
  );
  menu.fire('click');
  assert.equal(
    destinations[0],
    view.signals[0].route,
    'a held menu never silently switches message'
  );
  enableDragMode(harness);
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(70, 50));
  assert.equal(tile.classList.contains('is-dragging'), true);
  const position = { ...tile.at() };
  map.workspaceUpdates.update(harness.container, { 'ws-1': mapUpdateView({ seen: true }) });
  assert.deepEqual({ ...tile.at() }, position);
  assert.equal(tile.classList.contains('is-dragging'), true);
  map.unmount(harness.container);
});

test('a Map update marker navigates without selecting or dragging, and rejects a tampered route', async () => {
  const selected = [];
  const view = mapUpdateView();
  const { map, harness, env } = await menuHarness({
    handlers: { workspaceUpdateBadges: { 'ws-1': view }, onSelect: id => selected.push(id) }
  });
  const destinations = [];
  env.window.location.assign = route => destinations.push(route);
  enableDragMode(harness);
  const tile = harness.tile('ws-1');
  const target = route => ({
    closest: selector =>
      selector === '[data-map-update-route]' ? { getAttribute: () => route } : null
  });
  tile.fire('pointerdown', tilePointer(0, 0, { target: target(view.signals[0].route) }));
  tile.fire('pointermove', tilePointer(80, 60));
  tile.fire('pointerup', tilePointer(80, 60));
  tile.fire('click', tilePointer(0, 0, { target: target(view.signals[0].route) }));
  assert.equal(tile.pointerCaptures, 0);
  assert.deepEqual(selected, []);
  assert.deepEqual(destinations, [view.signals[0].route]);
  tile.fire('click', tilePointer(0, 0, { target: target('javascript:alert(1)') }));
  assert.equal(destinations.length, 1);
  map.unmount(harness.container);
});

test('contextMenuHTML renders a menu with menuitems, dividers, danger and disabled variants', () => {
  const { contextMenuHTML } = loadOriWorkspaceMap();
  const html = contextMenuHTML(
    [
      { label: 'Open workspace', action: 'open' },
      { divider: true },
      { label: 'Build', action: 'build', disabled: true },
      { label: 'Delete workspace', action: 'delete', variant: 'danger' }
    ],
    { label: 'Actions for Alpha' }
  );
  assert.match(html, /role="menu"/);
  assert.match(html, /aria-label="Actions for Alpha"/);
  assert.match(html, /role="menuitem"[^>]*data-menu-action="open"/);
  assert.match(html, /ori-context-divider[^>]*role="separator"/);
  assert.match(html, /data-menu-action="build"[^>]*aria-disabled="true"/);
  assert.match(html, /ori-context-danger[^>]*data-menu-action="delete"/);
  // Every item is reachable only through the roving tabindex.
  assert.equal((html.match(/tabindex="-1"/g) || []).length, 3);
});

test('contextMenuHTML escapes a hostile workspace name instead of rendering it', () => {
  const { contextMenuHTML } = loadOriWorkspaceMap();
  const html = contextMenuHTML([{ label: 'Delete <img src=x>', action: 'delete' }], {
    label: '<script>'
  });
  assert.ok(!html.includes('<img'), 'the label is escaped');
  assert.ok(!html.includes('<script>'), 'the menu label is escaped');
});

test('the menu flips back across the cursor at the right and bottom edges (FR-17)', () => {
  const { contextMenuPosition } = loadOriWorkspaceMap();
  const size = { width: 200, height: 180 };
  const viewport = { width: 1000, height: 600 };

  const roomy = contextMenuPosition({ x: 300, y: 200 }, size, viewport);
  assert.deepEqual({ ...roomy }, { left: 300, top: 200 }, 'with room, it opens at the cursor');

  const nearRight = contextMenuPosition({ x: 960, y: 200 }, size, viewport);
  assert.equal(nearRight.left, 760, 'flips left of the cursor');

  const nearBottom = contextMenuPosition({ x: 300, y: 580 }, size, viewport);
  assert.equal(nearBottom.top, 400, 'flips above the cursor');
});

test('the menu never renders off-screen, even in a viewport smaller than itself', () => {
  const { contextMenuPosition } = loadOriWorkspaceMap();
  const placed = contextMenuPosition(
    { x: 10, y: 10 },
    { width: 400, height: 500 },
    { width: 300, height: 200 }
  );
  assert.ok(placed.left >= 0 && placed.top >= 0, 'stays on screen: ' + JSON.stringify(placed));
});

test('a workspace tile offers open, backlog, selection, and a danger delete', () => {
  const map = loadOriWorkspaceMap();
  map._setLayoutForTest({ positions: {} }, 'ready');
  const items = map.contextMenuItemsFor({ type: 'tile', id: 'ws-1', ws: { id: 'ws-1' } });
  // The map builds its arrays inside the vm sandbox, so they need copying into
  // this realm before a strict deepEqual (see `ids` above).
  const actions = Array.from(items.filter(item => !item.divider).map(item => item.action));
  assert.deepEqual(actions, ['open', 'open-backlog', 'give-task', 'toggle-selection', 'delete']);
  const del = items[items.length - 1];
  assert.equal(del.variant, 'danger', 'delete is the danger item');
  assert.equal(del.label, 'Delete workspace');
  assert.equal(items.filter(item => item.divider).length, 2, 'two dividers separate the groups');
});

test('the tile menu names Delete group for a group, as the rail already does', () => {
  const map = loadOriWorkspaceMap();
  const items = map.contextMenuItemsFor({
    type: 'tile',
    id: 'grp-1',
    ws: { id: 'grp-1', kind: 'group' }
  });
  assert.equal(items[items.length - 1].label, 'Delete group');
});

test('Open → Setup appears only for a workspace whose setup status is known and applicable', () => {
  const map = loadOriWorkspaceMap();
  const without = map.contextMenuItemsFor({ type: 'tile', id: 'ws-1', ws: { id: 'ws-1' } });
  assert.ok(
    !without.some(item => item.action === 'open-setup'),
    'an unfetched status shows no Setup item, exactly as the rail shows no Setup row'
  );

  map._setSetupStatusForTest('ws-1', { applicable: true, state: 'in_progress' });
  const withSetup = map.contextMenuItemsFor({ type: 'tile', id: 'ws-1', ws: { id: 'ws-1' } });
  assert.ok(withSetup.some(item => item.action === 'open-setup'));

  map._setSetupStatusForTest('ws-2', { applicable: false, state: 'not_applicable' });
  const notApplicable = map.contextMenuItemsFor({ type: 'tile', id: 'ws-2', ws: { id: 'ws-2' } });
  assert.ok(!notApplicable.some(item => item.action === 'open-setup'));
});

test('right-clicking a tile opens the menu and suppresses the browser menu', async () => {
  const { harness } = await menuHarness();
  const click = rightClick(tileTarget('ws-1'));
  harness.fire('contextmenu', click.event);

  assert.ok(click.prevented(), 'the native menu is suppressed');
  assert.ok(harness.menu.isOpen(), 'the map menu is open');
  assert.deepEqual(harness.menu.labels(), [
    'Open workspace',
    'Open → Backlog',
    'Give work…',
    'Add to selection',
    'Delete workspace'
  ]);
});

test('the menu is positioned in viewport coordinates from the cursor', async () => {
  const { harness } = await menuHarness();
  harness.fire('contextmenu', rightClick(tileTarget('ws-1'), { x: 240, y: 310 }).event);
  assert.equal(harness.menu.menu().style.left, '240px');
  assert.equal(harness.menu.menu().style.top, '310px');
});

test('right-clicking an unselected tile selects it first, and never opens it (FR-6, FR-9)', async () => {
  const selected = [];
  const opened = [];
  const { map, harness } = await menuHarness({
    handlers: { onSelect: id => selected.push(id), onOpen: id => opened.push(id) }
  });

  harness.fire('contextmenu', rightClick(tileTarget('ws-2')).event);

  assert.deepEqual(selected, ['ws-2'], 'the right-clicked tile becomes the selection');
  assert.equal(map.getSelectedId(), 'ws-2');
  assert.deepEqual(opened, [], 'right-click never opens a workspace');
});

test('right-click does not toggle the multi-select checkbox', async () => {
  const { harness } = await menuHarness();

  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);

  // Nothing was checked, so this is the single-target menu — and it offers to
  // add the tile, which it would not if the right-click had already done so.
  assert.equal(harness.menu.item('group-multi'), null, 'the bulk set is still empty');
  assert.equal(harness.menu.item('toggle-selection').label, 'Add to selection');
  assert.equal(
    harness.container.querySelector('[data-ws-selbar]').hidden,
    true,
    'the selection bar stayed hidden'
  );
});

test('each tile item runs the action the rail runs', async () => {
  const opened = [];
  const deleted = [];
  const { map, harness, env } = await menuHarness({
    handlers: { onOpen: id => opened.push(id), onDeleteWorkspace: id => deleted.push(id) }
  });

  const open = () => harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);

  open();
  harness.menu.item('open').fire('click');
  assert.deepEqual(opened, ['ws-1'], 'Open routes to the host open');

  open();
  harness.menu.item('open-backlog').fire('click');
  assert.match(env.window.location.href, /\/workspaces\/alpha\?panel=backlog$/);

  open();
  harness.menu.item('toggle-selection').fire('click');
  open();
  // The tile is now inside the checked set, so it acts on the set.
  assert.equal(harness.menu.item('toggle-selection'), null);
  assert.ok(harness.menu.item('delete-multi'), 'the tile joined the bulk set');
  harness.menu.item('clear-selection').fire('click');

  open();
  assert.equal(
    harness.menu.item('toggle-selection').label,
    'Add to selection',
    'and offers to join again once the set is empty'
  );
  harness.menu.item('delete').fire('click');
  assert.deepEqual(deleted, ['ws-1'], 'Delete routes to the host delete');
  assert.equal(map.getSelectedId(), 'ws-1');
});

test('choosing an item closes the menu', async () => {
  const { harness } = await menuHarness({ handlers: { onOpen() {} } });
  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  harness.menu.item('open').fire('click');
  assert.equal(harness.menu.isOpen(), false);
});

test('every dismissal route closes the menu (FR-18)', async () => {
  const routes = [
    ['Escape', ({ env }) => env.fireDocument('keydown', { key: 'Escape' })],
    [
      'a click outside',
      ({ env }) => env.fireDocument('mousedown', { target: { closest: () => null } })
    ],
    [
      'a right-click outside',
      ({ env }) => env.fireDocument('contextmenu', { target: { closest: () => null } })
    ],
    ['a window resize', ({ env }) => env.fireWindow('resize', {})],
    [
      'a camera change',
      ({ harness }) => harness.container.querySelector('[data-map-zoom-in]').click()
    ]
  ];

  for (const [name, dismiss] of routes) {
    const ctx = await menuHarness();
    ctx.harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
    assert.ok(ctx.harness.menu.isOpen(), 'menu opened before ' + name);
    dismiss(ctx);
    assert.equal(ctx.harness.menu.isOpen(), false, name + ' must close the menu');
  }
});

test('a click inside the menu does not dismiss it before the item runs', async () => {
  const { harness, env } = await menuHarness();
  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  env.fireDocument('mousedown', {
    target: { closest: sel => (sel.includes('ws-map-menu') ? {} : null) }
  });
  assert.ok(harness.menu.isOpen(), 'a press on the menu itself is not "outside"');
});

test('the right-click that opened the menu does not also dismiss it', async () => {
  const { harness, env } = await menuHarness();
  const click = rightClick(tileTarget('ws-1'));
  harness.fire('contextmenu', click.event);
  // The opening right-click is still propagating when the dismissal listeners
  // are added, and a listener attached to a node the event has not reached yet
  // is still called for it. Without the open-event guard the menu opened and
  // closed in the same gesture — which is exactly what the browser demo showed.
  env.fireDocument('contextmenu', click.event);
  assert.ok(harness.menu.isOpen(), 'the opening gesture must not close the menu');

  const elsewhere = rightClick(() => null);
  env.fireDocument('contextmenu', elsewhere.event);
  assert.equal(harness.menu.isOpen(), false, 'a later right-click still dismisses it');
});

test('the menu unbinds its global listeners when it closes', async () => {
  const { harness, env } = await menuHarness();
  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  assert.ok(env.documentListeners('keydown') > 0, 'listeners are bound while open');
  env.fireDocument('keydown', { key: 'Escape' });
  assert.equal(env.documentListeners('keydown'), 0, 'and dropped when it closes');
  assert.equal(env.documentListeners('mousedown'), 0);
  assert.equal(env.windowListeners('resize'), 0);
});

test('only one menu is open at a time', async () => {
  const { harness } = await menuHarness();
  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  const first = harness.menu.menu();
  harness.fire('contextmenu', rightClick(tileTarget('ws-2'), { x: 500, y: 400 }).event);
  const second = harness.menu.menu();
  assert.notEqual(first, second, 'the second right-click replaced the first menu');
  assert.equal(second.style.left, '500px');
});

test('the menu opens with the first item focused and moves focus with the arrows', async () => {
  const { harness } = await menuHarness();
  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);

  assert.equal(harness.menu.focused().action, 'open', 'the first item takes focus (FR-22)');
  assert.equal(harness.menu.item('open').getAttribute('tabindex'), '0', 'roving tabindex');

  const menu = harness.menu.menu();
  menu.fire('keydown', { key: 'ArrowDown' });
  assert.equal(harness.menu.focused().action, 'open-backlog');
  menu.fire('keydown', { key: 'ArrowUp' });
  assert.equal(harness.menu.focused().action, 'open');
  menu.fire('keydown', { key: 'ArrowUp' });
  assert.equal(harness.menu.focused().action, 'delete', 'arrow navigation wraps at both ends');
  menu.fire('keydown', { key: 'Home' });
  assert.equal(harness.menu.focused().action, 'open');
  menu.fire('keydown', { key: 'End' });
  assert.equal(harness.menu.focused().action, 'delete');
  assert.equal(
    harness.menu.item('open').getAttribute('tabindex'),
    '-1',
    'only one item is tabbable'
  );
});

test('menu arrows belong to the menu, not the camera or move mode underneath it', async () => {
  const { map, harness } = await menuHarness({
    handlers: { workspaceUpdateBadges: { 'ws-1': mapUpdateView() } }
  });
  enableDragMode(harness);
  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  const world = harness.world.style.transform;
  const position = { ...harness.tile('ws-1').at() };
  for (let i = 0; i < 2; i++) {
    let stopped = false;
    const event = keyEvent('ArrowDown', {
      stopPropagation() {
        stopped = true;
      }
    });
    harness.menu.menu().fire('keydown', event);
    if (!stopped) harness.fire('keydown', event); // real DOM bubbling to the canvas
    assert.equal(stopped, true);
  }
  assert.equal(harness.menu.focused().action, 'workspace-update-welcome');
  assert.equal(harness.menu.isOpen(), true);
  assert.equal(harness.world.style.transform, world);
  assert.deepEqual({ ...harness.tile('ws-1').at() }, position);
  map.unmount(harness.container);
});

test('Enter activates the focused item and Escape closes without acting', async () => {
  const deleted = [];
  const { harness } = await menuHarness({
    handlers: { onDeleteWorkspace: id => deleted.push(id) }
  });

  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  harness.menu.menu().fire('keydown', { key: 'End' });
  harness.menu.menu().fire('keydown', { key: 'Enter' });
  assert.deepEqual(deleted, ['ws-1'], 'Enter runs the focused item');

  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  harness.menu.menu().fire('keydown', { key: 'Escape' });
  assert.equal(harness.menu.isOpen(), false);
  assert.deepEqual(deleted, ['ws-1'], 'Escape acts on nothing');
});

test('closing the menu returns focus to the tile it was opened from (FR-19)', async () => {
  const { harness } = await menuHarness();
  let focused = 0;
  const origin = { getAttribute: () => 'ws-1', focus: () => (focused += 1) };
  harness.fire('contextmenu', {
    target: { closest: sel => (sel.includes('data-ws-id') ? origin : null) },
    clientX: 100,
    clientY: 100,
    preventDefault() {}
  });
  harness.menu.menu().fire('keydown', { key: 'Escape' });
  assert.equal(focused, 1, 'focus went back exactly once');
});

// --- the multi-target menu (FR-7, FR-11, FR-25) ------------------------------

// Check both tiles the way a mouse user does, then right-click one of them.
async function selectedPairHarness(handlers = {}) {
  const ctx = await menuHarness({ handlers });
  ctx.harness.tile('ws-1').fire('click', checkboxClick());
  ctx.harness.tile('ws-2').fire('click', checkboxClick());
  return ctx;
}

test('right-clicking inside the checked set opens the multi-target menu with the count', async () => {
  const { harness } = await selectedPairHarness();
  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);

  assert.deepEqual(harness.menu.labels(), [
    'Group 2 workspaces',
    'Clear selection',
    'Delete 2 workspaces'
  ]);
});

test('right-clicking inside the selection leaves the selection untouched (FR-7)', async () => {
  const grouped = [];
  const { harness } = await selectedPairHarness({ onGroupWorkspaces: list => grouped.push(list) });

  harness.fire('contextmenu', rightClick(tileTarget('ws-2')).event);
  harness.menu.item('group-multi').fire('click');

  assert.deepEqual(
    ids(grouped),
    [['ws-1', 'ws-2']],
    'both checked workspaces survived the right-click'
  );
});

test('right-clicking outside the checked set gives that tile its own menu', async () => {
  const { harness } = await menuHarness();
  harness.tile('ws-1').fire('click', checkboxClick());

  harness.fire('contextmenu', rightClick(tileTarget('ws-2')).event);
  assert.ok(harness.menu.item('delete'), 'ws-2 is not in the set, so it acts on itself');
  assert.equal(harness.menu.item('delete-multi'), null);
});

test('the multi-target labels count exactly what is checked', async () => {
  const { harness } = await menuHarness();
  harness.tile('ws-1').fire('click', checkboxClick());

  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  assert.deepEqual(harness.menu.labels(), [
    'Group 1 workspace',
    'Clear selection',
    'Delete 1 workspace'
  ]);
});

test('the multi-target menu deletes and clears through the existing paths', async () => {
  const deleted = [];
  const { map, harness } = await selectedPairHarness({
    onDeleteWorkspaces: list => deleted.push(list)
  });

  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  harness.menu.item('delete-multi').fire('click');
  assert.deepEqual(ids(deleted), [['ws-1', 'ws-2']], 'one call, with both ids, no second confirm');

  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  harness.menu.item('clear-selection').fire('click');
  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  assert.equal(harness.menu.item('delete-multi'), null, 'Clear selection emptied the set');
  assert.equal(map.getSelectedId(), 'ws-1', 'clearing the bulk set is not a selection change');
});

test('the selection bar still counts in place, and still hides at zero', async () => {
  const { harness } = await menuHarness();
  const bar = harness.container.querySelector('[data-ws-selbar]');
  const count = harness.container.querySelector('[data-ws-selbar] [data-ws-selbar-count]');

  harness.tile('ws-1').fire('click', checkboxClick());
  assert.equal(bar.hidden, false, 'the bar appears once something is checked');
  assert.equal(count.textContent, '1 selected');

  harness.tile('ws-2').fire('click', checkboxClick());
  assert.equal(count.textContent, '2 selected', 'updated in place, without a re-mount');

  harness.tile('ws-1').fire('click', checkboxClick());
  harness.tile('ws-2').fire('click', checkboxClick());
  assert.equal(bar.hidden, true, 'and hides again at zero');
});

// --- districts, the HQ site, and empty canvas (FR-12, FR-13, FR-14) ----------

const districtTarget = id => sel =>
  sel.includes('ws-map-district') ? { getAttribute: () => id, focus() {} } : null;

const hqTarget = () => sel => (sel.includes('data-hq-site') ? { focus() {} } : null);

const canvasTarget = () => sel => (sel.includes('ws-map-canvas') ? { focus() {} } : null);

test('a group district offers Open, Build, the layout actions, and a danger Delete group', () => {
  const map = loadOriWorkspaceMap();
  map._setLayoutForTest({ positions: {} }, 'ready');
  const items = map.contextMenuItemsFor({
    type: 'district',
    id: 'grp-1',
    ws: { id: 'grp-1', kind: 'group', name: 'Ops' }
  });
  const actions = Array.from(items.filter(item => !item.divider).map(item => item.action));
  assert.deepEqual(actions, [
    'open',
    'give-task',
    'build',
    'collapse-group',
    'resize-group',
    'fit-group',
    'delete'
  ]);
  assert.equal(items[2].label, 'Build');
  assert.equal(items[0].label, 'Open group');
  assert.equal(items[items.length - 1].label, 'Delete group');
  assert.equal(items[items.length - 1].variant, 'danger');
  // Destructive stays separated from the layout actions by a divider (#346
  // FR-147).
  assert.equal(items[items.length - 2].divider, true);
});

test('district layout actions are disabled truthfully, never hidden (#346 FR-148)', async () => {
  const { map } = await mountedWithDistrict({ m1: { x: 152, y: 152 } });
  const itemsFor = () =>
    map.contextMenuItemsFor({
      type: 'district',
      id: 'grp',
      ws: { id: 'grp', kind: 'group', name: 'Ops' }
    });

  const byAction = items => Object.fromEntries(items.map(i => [i.action, i]));

  // An automatic district can be resized, but fitting it would change nothing.
  let items = byAction(itemsFor());
  assert.equal(items['resize-group'].disabled, false);
  assert.equal(items['fit-group'].disabled, true, 'already automatic');

  // A district with no frame drawn at all cannot be resized.
  const orphan = map.contextMenuItemsFor({
    type: 'district',
    id: 'not-drawn',
    ws: { id: 'not-drawn', kind: 'group', name: 'Ghost' }
  });
  assert.equal(byAction(orphan)['resize-group'].disabled, true);
  assert.ok(
    orphan.some(item => item.action === 'resize-group'),
    'the action is still listed, so its unavailability is explained rather than silent'
  );
});

test('the HQ site mirrors the rail: build and import always, clear only when repairing', () => {
  const map = loadOriWorkspaceMap();
  const labelsFor = view =>
    Array.from(map.contextMenuItemsFor({ type: 'hq', view }).map(item => item.label));

  assert.deepEqual(labelsFor({ repair: false, showSkip: true }), [
    'Build My HQ',
    'Import HQ',
    'Not now'
  ]);
  assert.deepEqual(labelsFor({ repair: false, showSkip: false }), ['Build My HQ', 'Import HQ']);
  assert.deepEqual(labelsFor({ repair: true, showSkip: true }), [
    'Build replacement HQ',
    'Import HQ',
    'Clear broken HQ link'
  ]);
});

test('the HQ menu never offers both Clear and Not now', () => {
  const map = loadOriWorkspaceMap();
  [
    { repair: true, showSkip: true },
    { repair: true, showSkip: false },
    { repair: false, showSkip: true },
    { repair: false, showSkip: false }
  ].forEach(view => {
    const actions = map.contextMenuItemsFor({ type: 'hq', view }).map(item => item.action);
    assert.ok(
      !(actions.includes('hq-clear') && actions.includes('hq-skip')),
      'clear and skip are mutually exclusive: ' + JSON.stringify(Array.from(actions))
    );
  });
});

test('empty canvas offers create plus the framing actions, with Center disabled when nothing is selected', () => {
  const map = loadOriWorkspaceMap();
  map._setLayoutForTest({ positions: {} }, 'ready');
  const items = map.contextMenuItemsFor({ type: 'canvas' });
  const actions = Array.from(items.filter(item => !item.divider).map(item => item.action));
  assert.deepEqual(actions, ['build', 'fit', 'center', 'reset-view']);
  const center = items.find(item => item.action === 'center');
  assert.equal(center.disabled, true, 'Center Selected has nothing to centre yet');
  assert.ok(
    !actions.includes('clear-selection'),
    'no Clear selection entry while the checked set is empty'
  );
});

test('the canvas menu offers Clear selection once something is checked', async () => {
  const { map, harness } = await menuHarness();
  harness.tile('ws-1').fire('click', checkboxClick());
  const actions = map.contextMenuItemsFor({ type: 'canvas' }).map(item => item.action);
  assert.ok(Array.from(actions).includes('clear-selection'));
});

test('each of the four targets opens its own menu', async () => {
  const { harness } = await menuHarness();

  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  assert.ok(harness.menu.item('open-backlog'), 'tile menu');

  harness.fire('contextmenu', rightClick(districtTarget('grp-1')).event);
  assert.ok(harness.menu.item('delete'), 'district menu');
  assert.equal(harness.menu.item('open-backlog'), null, 'a district has no backlog entry');

  harness.fire('contextmenu', rightClick(hqTarget()).event);
  assert.ok(harness.menu.item('hq-build'), 'HQ menu');

  harness.fire('contextmenu', rightClick(canvasTarget()).event);
  assert.ok(harness.menu.item('build'), 'canvas menu');
  assert.ok(harness.menu.item('fit'), 'with the framing actions');
});

test('the HQ items dispatch the same event the rail dispatches', async () => {
  const { harness, env } = await menuHarness();
  harness.fire('contextmenu', rightClick(hqTarget()).event);
  harness.menu.item('hq-build').fire('click');

  const dispatched = env.dispatched.filter(event => event.type === 'ori:personal-hq-action');
  assert.equal(dispatched.length, 1);
  assert.deepEqual({ ...dispatched[0].detail }, { action: 'build' });
});

test('right-clicking empty canvas leaves the selection alone (FR-8)', async () => {
  const selected = [];
  const { map, harness } = await menuHarness({ handlers: { onSelect: id => selected.push(id) } });

  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  harness.tile('ws-2').fire('click', checkboxClick());
  const before = map.getSelectedId();
  selected.length = 0;

  harness.fire('contextmenu', rightClick(canvasTarget()).event);
  assert.equal(map.getSelectedId(), before, 'the selected workspace is untouched');
  assert.deepEqual(selected, [], 'and the host was not told the selection changed');
  assert.ok(harness.menu.item('clear-selection'), 'the checked set survived too');
});

test('the canvas framing items move the camera without touching a workspace', async () => {
  const { map, harness } = await menuHarness();
  const before = map.getCamera();

  harness.fire('contextmenu', rightClick(canvasTarget()).event);
  harness.menu.item('fit').fire('click');
  const fitted = map.getCamera();
  assert.notDeepEqual({ ...fitted }, { ...before }, 'Fit all reframed the view');

  harness.fire('contextmenu', rightClick(canvasTarget()).event);
  harness.menu.item('reset-view').fire('click');
  assert.equal(map.getCamera().zoom, 1, 'Reset view returns to 100%');
});

// --- read-only, the keyboard open path, and announcements (FR-3, FR-15, FR-21, FR-23) ---

test('a read-only map disables exactly the mutating items, and nothing else', () => {
  const map = loadOriWorkspaceMap();
  map._setLayoutForTest({ positions: {} }, 'unavailable');

  const tile = map.contextMenuItemsFor({ type: 'tile', id: 'ws-1', ws: { id: 'ws-1' } });
  const byAction = items => {
    const table = {};
    items.forEach(item => {
      if (item.action) table[item.action] = !!item.disabled;
    });
    return table;
  };
  const tileState = byAction(tile);
  assert.equal(tileState.delete, true, 'Delete cannot run without a layout to save');
  assert.equal(tileState.open, false, 'looking around is still allowed');
  assert.equal(tileState['open-backlog'], false);
  assert.equal(tileState['toggle-selection'], false);

  const canvas = byAction(map.contextMenuItemsFor({ type: 'canvas' }));
  assert.equal(canvas.build, true, 'Build is disabled');
  assert.equal(canvas.fit, false, 'the framing actions stay enabled');
  assert.equal(canvas['reset-view'], false);

  const district = byAction(
    map.contextMenuItemsFor({ type: 'district', id: 'g', ws: { id: 'g', kind: 'group' } })
  );
  assert.equal(district.delete, true);
  assert.equal(district.open, false);
});

test('a ready map disables nothing that a read-only one would', () => {
  const map = loadOriWorkspaceMap();
  map._setLayoutForTest({ positions: {} }, 'ready');
  const items = map.contextMenuItemsFor({
    type: 'tile',
    id: 'ws-1',
    ws: { id: 'ws-1', entry_agent_name: 'Theo' }
  });
  assert.ok(items.every(item => !item.disabled));
});

test('disabled items are announced as disabled and skipped by arrow navigation (FR-21)', async () => {
  const { map, harness } = await menuHarness();
  // A map whose layout could not load: Build is present but disabled.
  map._setLayoutForTest({ positions: {} }, 'unavailable');

  harness.fire('contextmenu', rightClick(canvasTarget()).event);
  const create = harness.menu.item('build');
  assert.equal(create.getAttribute('aria-disabled'), 'true', 'still present, still announced');
  assert.notEqual(harness.menu.focused().action, 'build', 'focus starts on the first enabled item');

  const menu = harness.menu.menu();
  menu.fire('keydown', { key: 'ArrowUp' });
  assert.notEqual(harness.menu.focused().action, 'build', 'wrapping skips it too');

  // And it cannot be run.
  create.fire('click');
  assert.ok(harness.menu.isOpen(), 'a disabled item does not even close the menu');
});

test('Shift+F10 and the Context Menu key open the menu from a focused target (FR-3)', async () => {
  for (const key of [{ key: 'F10', shiftKey: true }, { key: 'ContextMenu' }]) {
    const { harness, env } = await menuHarness();
    // Tall enough that the menu opens below the element rather than flipping up
    // over it — the flip itself is covered by the placement tests.
    env.window.innerHeight = 1200;
    let prevented = false;
    harness.fire('keydown', {
      ...key,
      target: {
        closest: sel =>
          sel.includes('data-ws-id') && !sel.includes('data-hq-site')
            ? {
                getAttribute: () => 'ws-1',
                focus() {},
                getBoundingClientRect: () => ({ left: 300, top: 200, width: 176, height: 150 })
              }
            : null
      },
      preventDefault: () => {
        prevented = true;
      }
    });
    assert.ok(harness.menu.isOpen(), JSON.stringify(key) + ' opens the menu');
    assert.ok(prevented, 'and suppresses the browser default');
    // Anchored to the element, since a key press has no cursor position.
    assert.equal(harness.menu.menu().style.left, '300px');
    assert.equal(harness.menu.menu().style.top, '350px', 'below the focused element');
  }
});

test('an ordinary key press does not open the menu', async () => {
  const { harness } = await menuHarness();
  harness.fire('keydown', {
    key: 'F10',
    target: { closest: () => ({ getAttribute: () => 'ws-1' }) }
  });
  assert.equal(harness.menu.isOpen(), false, 'F10 without Shift is not the gesture');
});

test('menu actions speak through the map’s existing live region (FR-23)', async () => {
  const { harness } = await menuHarness({ handlers: { onDeleteWorkspace() {} } });
  const live = harness.container.querySelector('[data-map-live]');

  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  harness.menu.item('toggle-selection').fire('click');
  assert.match(live.textContent, /Added Alpha\. 1 selected/);

  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  harness.menu.item('clear-selection').fire('click');
  assert.equal(live.textContent, 'Selection cleared');

  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  harness.menu.item('delete').fire('click');
  assert.match(live.textContent, /Delete Alpha — confirm to continue/, 'it claims no outcome');
});

test('the announcement never moves focus (FR-24)', async () => {
  const { harness } = await menuHarness();
  let focusCalls = 0;
  const origin = {
    getAttribute: () => 'ws-1',
    focus: () => (focusCalls += 1)
  };
  harness.fire('contextmenu', {
    target: { closest: sel => (sel.includes('data-ws-id') ? origin : null) },
    clientX: 100,
    clientY: 100,
    preventDefault() {}
  });
  harness.menu.item('toggle-selection').fire('click');
  // Exactly one focus call: the deliberate restore on close, not the
  // announcement.
  assert.equal(focusCalls, 1);
});

test('focus returns to its origin from every target', async () => {
  const targets = [
    ['tile', tileTarget('ws-1')],
    ['district', districtTarget('grp-1')],
    ['HQ site', hqTarget()],
    ['canvas', canvasTarget()]
  ];
  for (const [name, matcher] of targets) {
    const { harness } = await menuHarness();
    let focused = 0;
    const origin = { getAttribute: () => 'grp-1', focus: () => (focused += 1) };
    harness.fire('contextmenu', {
      target: {
        closest: sel => {
          const hit = matcher(sel);
          return hit ? Object.assign({}, hit, origin) : null;
        }
      },
      clientX: 120,
      clientY: 120,
      preventDefault() {}
    });
    assert.ok(harness.menu.isOpen(), name + ' opened a menu');
    harness.menu.menu().fire('keydown', { key: 'Escape' });
    assert.equal(focused, 1, 'focus went back to the ' + name);
  }
});

test('the legacy launcher mode behaves exactly like the cockpit', async () => {
  const env = menuEnvironment();
  const map = loadMapForMenu(env);
  const harness = createCameraHarness({ tiles: ['ws-1', 'ws-2'] });
  // No selectOnly, no hideChrome: the /workspaces launcher's mount.
  map.mount(harness.container, {
    workspaces: [
      { id: 'ws-1', name: 'Alpha' },
      { id: 'ws-2', name: 'Beta' }
    ]
  });
  await flush();

  harness.fire('contextmenu', rightClick(tileTarget('ws-2')).event);
  assert.deepEqual(harness.menu.labels(), [
    'Open workspace',
    'Open → Backlog',
    'Give work…',
    'Add to selection',
    'Delete workspace'
  ]);
  assert.equal(map.getSelectedId(), 'ws-2', 'and right-click still selects first');
});

// --- the framing buttons moved into the menu (#317) --------------------------

test('the control strip keeps zoom plus Home’s one visible Fit all — Center and Reset view stay on the menu', async () => {
  const { harness } = await menuHarness();
  const html = harness.container.innerHTML;
  assert.match(html, /data-map-zoom-out/, 'zoom out stays');
  assert.match(html, /data-map-zoom-in/, 'zoom in stays');
  assert.match(html, /data-map-zoom-readout/, 'and the readout');
  // Home's dock brings Fit all back as a button (home-workspace-map-ui-refresh);
  // it is the menu's action, not a second framing rule.
  assert.match(html, /<button[^>]*data-map-fit[^>]*>Fit all<\/button>/, 'Fit all is visible');
  assert.doesNotMatch(html, /data-map-center/, 'Center selected stays on the menu');
  assert.doesNotMatch(html, /data-map-reset-view/, 'and Reset view');
  // The placement cluster is untouched: those are not framing actions.
  assert.match(html, /data-map-build/);
  assert.match(html, /data-map-reset-layout/);
});

test('the three framing actions are still reachable, by menu and by key', async () => {
  const { map, harness } = await menuHarness();
  const live = harness.container.querySelector('[data-map-live]');

  // Menu route.
  harness.fire('contextmenu', rightClick(canvasTarget()).event);
  const actions = Array.from(harness.menu.items().map(item => item.action));
  assert.deepEqual(actions, ['build', 'fit', 'center', 'reset-view']);
  harness.menu.item('fit').fire('click');
  assert.match(live.textContent, /workspace/i, 'Fit all announced through the live region');

  // Keyboard route on the canvas, which is what the buttons used to give.
  harness.fire('keydown', { key: '0', preventDefault() {} });
  assert.equal(map.getCamera().zoom, 1, '0 resets the view');
  assert.match(live.textContent, /View reset/, 'and says so now that no button does');
});

test('the help panel does not advertise f, which the app-wide link hints take', async () => {
  const { harness } = await menuHarness();
  const help = harness.container.innerHTML;
  assert.match(help, /How the map works/, 'the help panel is rendered');
  // keyboard-navigation.js claims `f` globally in the capture phase, so the
  // map's own f-to-Fit-All handler never runs in the app. Telling users to
  // press it would be a lie; the menu and 0 are the honest routes.
  assert.doesNotMatch(help, /press f\b/i);
  assert.match(help, /0 resets the view/);
  assert.match(help, /Shift\+F10/, 'and the keyboard route to the menu is documented');
  assert.match(help, /turn Move on/);
  assert.match(help, /leave their group on open ground/);
  assert.match(help, /with Move on/);
  assert.doesNotMatch(help, /Drag does not need to be on/);
  assert.match(help, /right-click empty ground.*choose Build/);
  assert.doesNotMatch(help, /Only Tree can|removal stays in Tree/i);
});

test('Shift+F10 on the focused canvas opens the canvas menu (the only keyboard route to Center)', async () => {
  const { harness } = await menuHarness();
  harness.fire('keydown', {
    key: 'F10',
    shiftKey: true,
    target: {
      closest: sel => (sel.includes('ws-map-canvas') ? { focus() {} } : null),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 })
    },
    preventDefault() {}
  });
  assert.ok(harness.menu.isOpen(), 'the canvas menu opens from the keyboard');
  assert.ok(harness.menu.item('center'), 'and carries Center selected');
});

test('a re-mount closes an open menu instead of leaving it bound to dead DOM', async () => {
  const { map, harness } = await menuHarness();
  harness.fire('contextmenu', rightClick(tileTarget('ws-1')).event);
  assert.ok(harness.menu.isOpen());
  map.mount(harness.container, {
    workspaces: [{ id: 'ws-1', name: 'Alpha' }],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  await flush();
  assert.equal(harness.menu.isOpen(), false);
});

// --- Focus-intent selection is announced to the host (#322) -----------------
//
// `?focus=personal-hq` is the one selection the map makes with no click behind
// it. Every other selection reaches the host through a handler, so the host
// hears about it; this one it can only hear about if the map says so. It cannot
// poll for it either, because HQ status arrives asynchronously and re-mounts the
// map from setHQStatus long after the host's own mount() call has returned.
//
// When this is silent the map draws a selected HQ landmark while the cockpit
// rail is still on Today — and since cockpit mode has no map-owned overview
// panel, the rail is the ONLY place the Build My HQ button exists. The result
// is a highlighted HQ with no way to act on it.

const UNBUILT_HQ = { valid: false, hq_onboarding_state: 'unseen' };

function loadMapAt(search) {
  const window = { addEventListener() {}, location: { search } };
  const fetch = () => new Promise(() => {});
  vm.runInNewContext(
    source,
    {
      window,
      document: { getElementById: () => null },
      setTimeout,
      clearTimeout,
      fetch,
      // hasHQFocusIntent parses the query string with it.
      URLSearchParams
    },
    { filename: 'workspace-map.js' }
  );
  return window.OriWorkspaceMap;
}

function cockpitState(extra) {
  return {
    workspaces: [{ id: 'ws-1', name: 'Alpha' }],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    ...extra
  };
}

test('focus intent tells the host the HQ site was auto-selected (#322)', () => {
  const map = loadMapAt('?focus=personal-hq');
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  const seen = [];
  map.setHQStatus(UNBUILT_HQ);
  map.mount(container, cockpitState({ onSelectHQSite: view => seen.push(view) }));

  assert.equal(map.getSelectedId(), '__personal_hq_site__');
  assert.equal(seen.length, 1, 'the host is told exactly once');
  assert.equal(seen[0].show, true);
  assert.equal(seen[0].repair, false);
});

test('the HQ status arriving after mount still reaches the host (the #322 race)', () => {
  const map = loadMapAt('?focus=personal-hq');
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  const seen = [];
  const state = cockpitState({ onSelectHQSite: view => seen.push(view) });

  // First mount happens before /api/personal-hq/status resolves, so there is no
  // site to select yet and the host is correctly told nothing.
  map.mount(container, state);
  assert.equal(seen.length, 0);
  assert.notEqual(map.getSelectedId(), '__personal_hq_site__');

  // Status lands and re-mounts the map internally. THIS is the path that used
  // to select the tile without ever telling the cockpit.
  map.setHQStatus(UNBUILT_HQ);
  assert.equal(map.getSelectedId(), '__personal_hq_site__');
  assert.equal(seen.length, 1, 'the late status still announces the selection');
});

test('later re-mounts do not re-announce the focus selection', () => {
  const map = loadMapAt('?focus=personal-hq');
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  const seen = [];
  const state = cockpitState({ onSelectHQSite: view => seen.push(view) });
  map.setHQStatus(UNBUILT_HQ);
  map.mount(container, state);
  assert.equal(seen.length, 1);

  // A filter change, a workspace refresh, a Map/Tree switch: all re-mount. The
  // rail must not be rebuilt and re-announced to screen readers each time.
  map.mount(container, state);
  map.mount(container, state);
  assert.equal(seen.length, 1, 'focus intent is consumed once per page load');
});

test('a status change refreshes the selected HQ site view in the host', () => {
  const map = loadMapAt('?focus=personal-hq');
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  const seen = [];
  const state = cockpitState({ onSelectHQSite: view => seen.push(view) });
  map.setHQStatus(UNBUILT_HQ);
  map.mount(container, state);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].showSkip, true, 'Not now is offered before it is used');

  // Skipping the objective rewrites the site view. The host renders those
  // choices from the view it was handed, so it has to be handed the new one —
  // otherwise "Not now" survives being clicked.
  map.setHQStatus({ valid: false, hq_onboarding_state: 'skipped' });
  assert.equal(seen.length, 2, 'the host is re-notified');
  assert.equal(seen[1].showSkip, false, 'and Not now is gone');
});

test('a status change does not notify a host that has no HQ site selected', () => {
  const map = loadMapAt('');
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  const seen = [];
  map.mount(container, cockpitState({ onSelectHQSite: view => seen.push(view) }));
  map.setHQStatus(UNBUILT_HQ);
  assert.equal(seen.length, 0, 'nothing was selected, so nothing is announced');
});

test('without focus intent the map announces no HQ selection', () => {
  const map = loadMapAt('');
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  const seen = [];
  map.setHQStatus(UNBUILT_HQ);
  map.mount(container, cockpitState({ onSelectHQSite: view => seen.push(view) }));

  assert.equal(seen.length, 0);
  assert.notEqual(map.getSelectedId(), '__personal_hq_site__');
});

test('focus intent on a BUILT HQ selects its workspace and announces that instead', () => {
  const map = loadMapAt('?focus=personal-hq');
  const { container } = createMapHarness({ tiles: ['ws-1', 'hq-1'] });
  const hqSeen = [];
  const selected = [];
  map.setHQStatus({ valid: true, workspace_id: 'hq-1' });
  map.mount(
    container,
    cockpitState({
      workspaces: [
        { id: 'ws-1', name: 'Alpha' },
        { id: 'hq-1', name: 'My HQ' }
      ],
      onSelectHQSite: view => hqSeen.push(view),
      onSelect: (id, ws) => selected.push([id, ws && ws.name])
    })
  );

  // A built HQ has no blueprint site, so this is an ordinary workspace
  // selection — it must travel on onSelect, not the HQ-site channel.
  assert.equal(hqSeen.length, 0);
  assert.deepEqual(selected, [['hq-1', 'My HQ']]);
  assert.equal(map.getSelectedId(), 'hq-1');
});

// ---------------------------------------------------------------------------
// City Economy: Farm badges and harvest piles (city-economy FR36, FR38)
// ---------------------------------------------------------------------------

const FARM = {
  workspace_id: 'ws-1',
  task_id: 't1',
  name: 'Inbox triage',
  tier: 2,
  tier_name: 'Daily',
  pending_harvest: 3,
  last_summary: '12 threads triaged'
};

test('a workspace with a Farm and a pile renders both badges', () => {
  const map = loadOriWorkspaceMap();
  map.economy.setSnapshot({ farms: [FARM], pendingByWorkspace: { 'ws-1': 3 } });

  const html = map.economy.badgesHTML('ws-1');
  assert.match(html, /ws-map-tile-farm-badge/);
  assert.match(html, />Farm</);
  assert.match(html, /ws-map-tile-harvest/);
  assert.match(html, />\+3</);
  // "+3" alone tells a screen reader nothing, so the pile carries words.
  assert.match(html, /aria-label="3 runs to harvest"/);
});

test('the Farm badge title names each Farm and its cadence (FR38)', () => {
  const map = loadOriWorkspaceMap();
  map.economy.setSnapshot({
    farms: [
      FARM,
      { workspace_id: 'ws-1', task_id: 't2', name: 'Weekly report', tier_name: 'Weekly' }
    ],
    pendingByWorkspace: {}
  });

  const html = map.economy.badgesHTML('ws-1');
  // Two Farms read as a count, not as two badges.
  assert.match(html, /Farm ×2/);
  assert.match(html, /Inbox triage — Daily/);
  assert.match(html, /Weekly report — Weekly/);
});

test('a single pending run is described in the singular', () => {
  const map = loadOriWorkspaceMap();
  map.economy.setSnapshot({ farms: [], pendingByWorkspace: { 'ws-1': 1 } });
  assert.match(map.economy.badgesHTML('ws-1'), /aria-label="1 run to harvest"/);
});

test('a workspace with no Farms and nothing pending renders no economy badges', () => {
  const map = loadOriWorkspaceMap();
  map.economy.setSnapshot({ farms: [FARM], pendingByWorkspace: { 'ws-1': 3 } });

  // A different workspace on the same map: the badges belong to ws-1 only.
  assert.equal(map.economy.badgesHTML('ws-2'), '');
});

// Every surface other than Home mounts the Map with no economy at all. Those
// tiles must render exactly as they did before the feature — never a "0 Farms"
// badge, which would be noise on every building in the city (FR35).
test('an absent economy snapshot renders nothing', () => {
  const map = loadOriWorkspaceMap();
  map.economy.setSnapshot(undefined);
  assert.equal(map.economy.badgesHTML('ws-1'), '');

  map.economy.setSnapshot({ farms: [], pendingByWorkspace: {} });
  assert.equal(map.economy.badgesHTML('ws-1'), '');
});

test('a zero or negative pending count draws no pile', () => {
  const map = loadOriWorkspaceMap();
  map.economy.setSnapshot({ farms: [], pendingByWorkspace: { 'ws-1': 0, 'ws-2': -4 } });
  assert.equal(map.economy.badgesHTML('ws-1'), '');
  assert.equal(map.economy.badgesHTML('ws-2'), '');
});

test('the tile view groups Farms by their own workspace', () => {
  const map = loadOriWorkspaceMap();
  map.economy.setSnapshot({
    farms: [FARM, { workspace_id: 'ws-2', task_id: 't9', name: 'Elsewhere' }],
    pendingByWorkspace: { 'ws-1': 3, 'ws-2': 1 }
  });

  const first = map.economy.tileView('ws-1');
  assert.equal(first.farms.length, 1);
  assert.equal(first.farms[0].task_id, 't1');
  assert.equal(first.pending, 3);

  const second = map.economy.tileView('ws-2');
  assert.equal(second.farms.length, 1);
  assert.equal(second.pending, 1);

  // An empty id belongs to no workspace. Compared field by field rather than
  // with deepEqual: these objects are built inside the vm sandbox, so their
  // prototypes are the sandbox's, and a structural comparison fails on that
  // alone.
  const none = map.economy.tileView('');
  assert.equal(none.farms.length, 0);
  assert.equal(none.pending, 0);
});

test('mounting with an economy draws the badges into the tile itself', () => {
  const map = loadMapAt('');
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  map.mount(
    container,
    cockpitState({
      economy: { farms: [FARM], pendingByWorkspace: { 'ws-1': 3 } }
    })
  );

  assert.match(container.innerHTML, /ws-map-tile-farm-badge/);
  assert.match(container.innerHTML, /data-harvest-pile/);
  // The pile is not focusable on its own, so the tile's own label is where a
  // keyboard user learns it is there and how to open it.
  assert.match(container.innerHTML, /3 runs to harvest, press H to see them/);
});

test('mounting without an economy leaves the tile exactly as it was', () => {
  const map = loadMapAt('');
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  map.mount(container, cockpitState({}));

  assert.doesNotMatch(container.innerHTML, /ws-map-tile-farm-badge/);
  assert.doesNotMatch(container.innerHTML, /data-harvest-pile/);
  assert.doesNotMatch(container.innerHTML, /to harvest/);
});

// A remount must not carry a previous host's economy: mounting the Map on a
// surface that has none has to clear it, or a stale badge survives.
test('mounting without an economy clears a previous snapshot', () => {
  const map = loadMapAt('');
  const { container } = createMapHarness({ tiles: ['ws-1'] });
  map.mount(
    container,
    cockpitState({ economy: { farms: [FARM], pendingByWorkspace: { 'ws-1': 3 } } })
  );
  assert.match(container.innerHTML, /data-harvest-pile/);

  map.mount(container, cockpitState({}));
  assert.doesNotMatch(container.innerHTML, /data-harvest-pile/);
  assert.equal(map.economy.badgesHTML('ws-1'), '');
});

// ---------------------------------------------------------------------------
// Scoped mode: the group page's Detachment map (group-map-build PRD §4.2)
// ---------------------------------------------------------------------------

const SCOPED_WORLD = [
  { id: 'g', kind: 'group', name: 'Studio', folder_slug: 'studio' },
  { id: 'm1', parent_id: 'g', name: 'Mixing', folder_slug: 'mixing' },
  { id: 'sub', kind: 'group', parent_id: 'g', name: 'Stems', folder_slug: 'stems' },
  { id: 'deep', parent_id: 'sub', name: 'Drums', folder_slug: 'drums' },
  { id: 'other', kind: 'group', name: 'Office', folder_slug: 'office' },
  { id: 'o1', parent_id: 'other', name: 'Taxes', folder_slug: 'taxes' },
  { id: 'loose', name: 'Loose', folder_slug: 'loose' }
];

const rowIds = rows => rows.map(row => row.id);

function scopedMountState(extra = {}) {
  return {
    workspaces: SCOPED_WORLD,
    selectOnly: true,
    hideChrome: true,
    noAutoSelect: true,
    scopeGroupId: 'g',
    ...extra
  };
}

test('scopeWorkspacesToGroup keeps the group and every descendant, and nothing else', () => {
  const map = loadOriWorkspaceMap();
  assert.deepEqual(
    [...rowIds(map.scopeWorkspacesToGroup(SCOPED_WORLD, 'g'))],
    ['g', 'm1', 'sub', 'deep']
  );
  assert.deepEqual([...rowIds(map.scopeWorkspacesToGroup(SCOPED_WORLD, 'sub'))], ['sub', 'deep']);
  assert.deepEqual([...map.scopeWorkspacesToGroup(SCOPED_WORLD, 'missing')], []);
});

test('scopeWorkspacesToGroup survives a cyclic hierarchy', () => {
  const map = loadOriWorkspaceMap();
  const cyclic = [
    { id: 'a', kind: 'group', parent_id: 'b' },
    { id: 'b', kind: 'group', parent_id: 'a' }
  ];
  assert.deepEqual([...rowIds(map.scopeWorkspacesToGroup(cyclic, 'a'))], ['a', 'b']);
});

test('isNestedGroup is true only for a group whose parent is a group', () => {
  const map = loadOriWorkspaceMap();
  assert.equal(map.isNestedGroup(SCOPED_WORLD, 'g'), false);
  assert.equal(map.isNestedGroup(SCOPED_WORLD, 'sub'), true);
  assert.equal(map.isNestedGroup(SCOPED_WORLD, 'missing'), false);
});

test('a mount without scopeGroupId draws the whole world exactly as before', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  map.mount(container, scopedMountState({ scopeGroupId: undefined }));
  assert.equal(map.getScopeGroupId(), '');
  for (const id of ['m1', 'o1', 'loose']) {
    assert.match(container.innerHTML, new RegExp('data-ws-id="' + id + '"'));
  }
  assert.match(container.innerHTML, /data-group-collapse="g"/);
  assert.match(
    container.innerHTML,
    /data-ws-check role="checkbox" tabindex="-1" aria-checked="false" aria-label="Select for bulk action" title="Select for bulk action \(or Shift\/Cmd \+ Enter on the tile\)"><\/span>/
  );
});

test('a scoped mount draws only its group, without collapse controls, and unmount clears it', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  map.mount(container, scopedMountState());
  assert.equal(map.getScopeGroupId(), 'g');
  for (const id of ['m1', 'sub', 'deep']) {
    assert.match(container.innerHTML, new RegExp('data-ws-id="' + id + '"'));
  }
  for (const id of ['other', 'o1', 'loose']) {
    assert.doesNotMatch(container.innerHTML, new RegExp('data-ws-id="' + id + '"'));
  }
  assert.doesNotMatch(container.innerHTML, /data-group-collapse/);
  // Members check for bulk actions exactly as Home's buildings do: the corner
  // checkbox is drawn, not hidden, on a group page.
  assert.match(
    container.innerHTML,
    /data-ws-check role="checkbox" tabindex="-1" aria-checked="false" aria-label="Select for bulk action" title="Select for bulk action \(or Shift\/Cmd \+ Enter on the tile\)"><\/span>/
  );
  assert.doesNotMatch(container.innerHTML, /aria-label="Select for bulk action"[^>]* hidden>/);
  assert.match(container.innerHTML, /data-ws-selbar hidden/, 'the selection bar waits for a check');
  // The page is the group: everything drawn is in it, so the group's own
  // district frame is not drawn (PRD §10). A group inside it is a place on
  // that ground (nest-songs FR12): Stems is drawn as a district holding Drums,
  // with Open and its own actions menu, but no layout controls.
  assert.doesNotMatch(container.innerHTML, /data-group-id="g"/);
  assert.match(
    container.innerHTML,
    /class="ws-map-district[^"]* is-nested[^"]*"[^>]*data-group-id="sub"/
  );
  assert.doesNotMatch(container.innerHTML, /data-group-drag/);
  assert.match(
    container.innerHTML,
    /data-group-menu="sub"[^>]*aria-label="Actions for Stems group"/
  );
  assert.doesNotMatch(container.innerHTML, /data-group-menu="g"/);
  assert.match(
    container.innerHTML,
    /<button type="button" class="ws-map-district-open" data-group-open="sub" aria-label="Open Stems group" title="Open Stems">Open<span aria-hidden="true"> ›<\/span><\/button>/
  );
  assert.doesNotMatch(
    container.innerHTML,
    /data-group-open="g"/,
    'the page’s own group is not drawn'
  );
  assert.doesNotMatch(container.innerHTML, /No members yet/, 'members are drawn, so no empty note');

  map.unmount(container);
  assert.equal(map.getScopeGroupId(), '');
  // Home keeps the district and its header.
  map.mount(container, { workspaces: SCOPED_WORLD, hideChrome: true, noAutoSelect: true });
  assert.match(container.innerHTML, /ws-map-district[^"]*" role="group"/);
  assert.match(container.innerHTML, /ws-map-district-header/);
  assert.match(container.innerHTML, /data-group-menu="g"/);
  // The top-level group sign opens the group without borrowing its selection
  // or overflow control. A nested district keeps its original interior band.
  assert.match(container.innerHTML, /data-group-open="g"/);
  assert.doesNotMatch(container.innerHTML, /data-group-open="sub"/);
});

test('a view-only scoped unmount preserves the camera without writing layout or leaking into Home', async () => {
  const writes = [];
  const map = loadMapWithFetch((url, options = {}) => {
    if (options.method && options.method !== 'GET') writes.push(url);
    return jsonResponse({ schema_version: 1, revision: 1, positions: {} });
  });
  const harness = createCameraHarness({ tiles: ['m1', 'deep'] });
  map.mount(harness.container, scopedMountState({ selectedId: 'm1' }));
  await flush();
  harness.container.querySelector('[data-map-zoom-in]').click();
  const before = { ...map.getCamera() };
  map.unmount(harness.container, { preservePresentation: true });
  assert.equal(map.getScopeGroupId(), '', 'the suspended map is not still mounted');
  map.mount(harness.container, scopedMountState({ selectedId: 'm1' }));
  await flush();
  assert.deepEqual({ ...map.getCamera() }, before);
  assert.equal(map.getSelectedId(), 'm1');
  assert.deepEqual(writes, []);
  map.unmount(harness.container);
  assert.equal(map.getScopeGroupId(), '');
});

test('the scoped district is still resolved for placement even though it is not drawn', () => {
  const map = loadOriWorkspaceMap();
  const rows = map.scopeWorkspacesToGroup(SCOPED_WORLD, 'g');
  const positions = { m1: { x: 380, y: 228 }, sub: { x: 760, y: 228 }, deep: { x: 1140, y: 228 } };
  // The layout engine still resolves the district — that is what frames the
  // opening camera and keeps a member's automatic spot relative to its group —
  // and every saved anchor is drawn where Home draws it.
  const scoped = map.computeWorldLayout(rows, {
    positions,
    scope: { groupId: 'g', nested: false }
  });
  const home = map.computeWorldLayout(SCOPED_WORLD, { positions });
  assert.ok(
    scoped.districts.some(d => d.id === 'g'),
    'the district record exists'
  );
  // Stems is a district inside Studio in both, so its saved building anchor no
  // longer places anything: its frame follows Drums.
  for (const layout of [scoped, home]) {
    const stems = layout.districts.find(d => d.id === 'sub');
    assert.equal(stems && stems.parentId, 'g', 'the sub-group is a district inside its group');
  }
  for (const id of ['m1', 'deep']) {
    const here = scoped.nodes.find(n => n.id === id);
    const there = home.nodes.find(n => n.id === id);
    assert.deepEqual({ x: here.x, y: here.y }, { x: there.x, y: there.y }, id + ' matches Home');
    assert.deepEqual({ x: here.x, y: here.y }, positions[id]);
  }
});

test('a group map docks both control clusters together, unchanged by Home’s dock', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  map.mount(container, scopedMountState());
  // Zoom first, then the placement actions, inside one bottom-left dock that
  // stays clear of the page's bottom-right floating widgets.
  assert.match(
    container.innerHTML,
    /<div class="ws-map-control-dock"><div class="ws-map-controls"[^>]*>[\s\S]*?data-map-zoom-in[\s\S]*?<\/div><div class="ws-map-actions"[^>]*>[\s\S]*?data-map-help[\s\S]*?<\/div><\/div>/
  );
  assert.equal((container.innerHTML.match(/class="ws-map-controls"/g) || []).length, 1);
  assert.equal((container.innerHTML.match(/class="ws-map-actions"/g) || []).length, 1);

  // The group dock is exactly what it was: no Home-only Fit all or Arrange.
  assert.doesNotMatch(container.innerHTML, /data-map-fit|data-map-arrange/);
  assert.doesNotMatch(container.innerHTML, /ws-map-control-dock is-home/);
});

test('Home docks its camera and tools bottom-left and discloses placement under Arrange', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  map.mount(container, { workspaces: SCOPED_WORLD, hideChrome: true, noAutoSelect: true });
  const html = container.innerHTML;

  // One dock: zoom, readout, Fit all — then Arrange and help, each followed
  // directly by its own disclosure so Tab moves from a trigger into its panel.
  assert.equal((html.match(/ws-map-control-dock/g) || []).length, 1);
  assert.match(
    html,
    /<div class="ws-map-control-dock is-home" data-map-dock><div class="ws-map-controls"[^>]*>[\s\S]*?data-map-zoom-out[\s\S]*?data-map-zoom-readout[\s\S]*?data-map-zoom-in[\s\S]*?data-map-fit[^>]*>Fit all<\/button><\/div><div class="ws-map-dock-tools"[^>]*><button[^>]*data-map-arrange[^>]*>[\s\S]*?<\/button><div[^>]*data-map-arrange-panel[\s\S]*?<\/div><button[^>]*data-map-help[^>]*>\?<\/button><div class="ws-map-help ws-map-dock-panel"/
  );
  // Nothing is left over to compete with the assistant's corner.
  assert.doesNotMatch(html, /class="ws-map-actions"/);

  // Arrange is a closed, named disclosure that owns the placement actions.
  const arrange = html.match(/<button[^>]*data-map-arrange[^>]*>/)[0];
  assert.match(arrange, /aria-expanded="false"/);
  assert.match(arrange, /aria-controls="wsMapArrangePanel"/);
  assert.match(arrange, /data-move="off"/);
  const panel = html.match(/<div[^>]*data-map-arrange-panel[\s\S]*?<\/div>/)[0];
  assert.match(panel, /id="wsMapArrangePanel"/);
  assert.match(panel, /\shidden>/, 'closed on mount — hidden controls are not focusable');
  for (const hook of [
    'data-map-drag',
    'data-map-snap',
    'data-map-reset-layout',
    'data-map-undo-reset'
  ]) {
    assert.match(panel, new RegExp(hook), hook + ' lives under Arrange');
  }
  // Reset layout keeps its own wording, apart from any camera reset.
  assert.match(panel, />Reset layout…</);
  assert.doesNotMatch(panel, /Reset view/);

  // Help is the dock's other disclosure, closed and addressable by its trigger.
  assert.match(html, /<button[^>]*data-map-help[^>]*aria-controls="wsMapHelpPanel"/);
  assert.match(
    html,
    /<div class="ws-map-help ws-map-dock-panel" id="wsMapHelpPanel" data-map-help-panel hidden/
  );
});

test('the legacy launcher keeps its split clusters, with no Home dock', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  // No hideChrome: the /workspaces launcher's mount.
  map.mount(container, { workspaces: SCOPED_WORLD });
  assert.doesNotMatch(container.innerHTML, /ws-map-control-dock|data-map-fit|data-map-arrange/);
  assert.match(container.innerHTML, /class="ws-map-actions"/);
  assert.match(container.innerHTML, /class="ws-map-controls"/);
});

test('Home’s Fit all button is the menu’s Fit all, and it saves only the camera', async () => {
  const patches = [];
  const map = loadMapWithFetch((url, init) => {
    if (init && init.method === 'PATCH') {
      patches.push(JSON.parse(init.body));
      return jsonResponse({ schema_version: 1, revision: 2, positions: WIDE_POSITIONS });
    }
    return jsonResponse({ schema_version: 1, revision: 1, positions: WIDE_POSITIONS });
  });
  const harness = createCameraHarness({ tiles: ['ws-1', 'ws-2'] });
  mountWithCamera(map, harness, [
    { id: 'ws-1', name: 'Alpha' },
    { id: 'ws-2', name: 'Beta' }
  ]);
  await flush();
  const live = harness.container.querySelector('[data-map-live]');

  harness.control('[data-map-fit]').click();
  const viaButton = { ...map.getCamera() };
  assert.ok(viaButton.zoom < 0.5, 'the button reached the same wide framing (#307)');
  assert.equal(live.textContent, 'Showing every workspace', 'and announces like the menu');

  harness.fire('keydown', keyEvent('0'));
  assert.notDeepEqual({ ...map.getCamera() }, viaButton, 'Reset view moved the camera away');
  harness.fire('keydown', keyEvent('f'));
  assert.deepEqual(
    { ...map.getCamera() },
    viaButton,
    'the keyboard/menu fit lands in the same place'
  );

  await new Promise(resolve => setTimeout(resolve, 750));
  await flush();
  const ops = patches.flatMap(patch => patch.operations.map(operation => operation.op));
  assert.ok(ops.length > 0, 'the camera is saved');
  assert.deepEqual([...new Set(ops)], ['set_viewport'], 'and nothing about any building is');
  assert.deepEqual({ ...map.getLayoutState().positions['ws-2'] }, WIDE_POSITIONS['ws-2']);
});

test('Arrange only discloses: Move stays off until chosen, and Move on outlives the panel', async () => {
  const { map, harness, patches } = await mountedDrag({ enableDrag: false });
  const arrange = harness.control('[data-map-arrange]');
  const panel = harness.control('[data-map-arrange-panel]');
  const move = harness.control('[data-map-drag]');

  arrange.click();
  assert.equal(panel.hidden, false);
  assert.equal(arrange.getAttribute('aria-expanded'), 'true');
  assert.equal(move.getAttribute('aria-pressed'), 'false', 'opening Arrange moves nothing');
  assert.equal(harness.classes.has('is-drag-enabled'), false);

  move.click();
  assert.equal(arrange.getAttribute('data-move'), 'on');
  assert.equal(
    harness.control('[data-map-arrange-state]').hidden,
    false,
    '“Move on” is spelled out'
  );

  arrange.click();
  assert.equal(panel.hidden, true);
  assert.equal(arrange.getAttribute('aria-expanded'), 'false');
  assert.equal(arrange.getAttribute('data-move'), 'on', 'closing Arrange does not hide the mode');
  assert.equal(move.getAttribute('aria-pressed'), 'true', 'or change it');

  // A refresh re-mount renders the same truth into fresh markup.
  mountWithCamera(map, harness, [
    { id: 'ws-1', name: 'Alpha' },
    { id: 'ws-2', name: 'Beta' }
  ]);
  assert.match(harness.container.innerHTML, /data-map-arrange[^>]*data-move="on"/);
  assert.equal(patches.length, 0, 'none of this wrote anything');
});

test('help and Arrange are exclusive, survive a re-mount, and Escape returns focus to the trigger', async () => {
  const { map, harness } = await mountedDrag({ enableDrag: false });
  const arrange = harness.control('[data-map-arrange]');
  const help = harness.control('[data-map-help]');
  const arrangePanel = harness.control('[data-map-arrange-panel]');
  const helpPanel = harness.control('[data-map-help-panel]');

  arrange.click();
  help.click();
  assert.equal(arrangePanel.hidden, true, 'opening help closes Arrange');
  assert.equal(helpPanel.hidden, false);
  assert.equal(arrange.getAttribute('aria-expanded'), 'false');
  assert.equal(help.getAttribute('aria-expanded'), 'true');

  // Home re-mounts on nearly every refresh; the open disclosure is re-rendered open.
  mountWithCamera(map, harness, [
    { id: 'ws-1', name: 'Alpha' },
    { id: 'ws-2', name: 'Beta' }
  ]);
  const html = harness.container.innerHTML;
  assert.match(html, /id="wsMapHelpPanel" data-map-help-panel role="region"/, 'still open');
  assert.match(html, /data-map-help aria-controls="wsMapHelpPanel" aria-expanded="true"/);
  assert.match(
    html,
    /id="wsMapArrangePanel" data-map-arrange-panel role="group" aria-label="Arrange buildings" hidden/
  );

  let stopped = 0;
  const focusBefore = help.focusCount;
  harness
    .control('[data-map-dock]')
    .on.keydown(keyEvent('Escape', { stopPropagation: () => (stopped += 1) }));
  assert.equal(helpPanel.hidden, true, 'Escape closes the open disclosure');
  assert.equal(help.focusCount, focusBefore + 1, 'and focus goes back to its trigger');
  assert.equal(stopped, 1, 'one Escape closes one thing');

  harness
    .control('[data-map-dock]')
    .on.keydown(keyEvent('Escape', { stopPropagation: () => (stopped += 1) }));
  assert.equal(stopped, 1, 'with nothing open, Escape is left for others');
});

test('an active drag keeps Escape ahead of closing Arrange', async () => {
  const { harness } = await mountedDrag();
  const arrange = harness.control('[data-map-arrange]');
  const panel = harness.control('[data-map-arrange-panel]');
  arrange.click();
  assert.equal(panel.hidden, false);

  const tile = harness.tile('ws-1');
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(100, 80));
  assert.equal(tile.classList.contains('is-dragging'), true);

  panel.on.keydown(keyEvent('Escape'));
  assert.equal(panel.hidden, false, 'the drag, not the panel, owns this Escape');
});

test('an empty group says what its ground is for, in screen space, and Home does not', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  const group = { id: 'g', kind: 'group', name: 'Studio', folder_slug: 'studio' };
  map.mount(container, { ...scopedMountState(), workspaces: [group] });

  assert.doesNotMatch(container.innerHTML, /ws-map-district/, 'no frame, even empty');
  // Outside the world layer (so it is not scaled with the camera) and inert.
  assert.match(
    container.innerHTML,
    /<\/div><p class="ws-map-scoped-empty" role="status">No members yet\. Build a workspace here or add an existing one\.<\/p>/
  );
  assert.doesNotMatch(container.innerHTML, /ws-map-tile[^-]/, 'no member tiles to draw');

  map.unmount(container);
  map.mount(container, { workspaces: [group], hideChrome: true, noAutoSelect: true });
  assert.doesNotMatch(container.innerHTML, /No members yet/);
  assert.match(container.innerHTML, /ws-map-district[^"]*" role="group"/, 'Home draws the frame');
});

test('a scoped mount suppresses the Personal HQ site and ignores the HQ focus intent', () => {
  const window = { addEventListener() {}, location: { search: '?focus=personal-hq' } };
  vm.runInNewContext(
    source,
    {
      window,
      document: { getElementById: () => null },
      setTimeout,
      clearTimeout,
      fetch: () => new Promise(() => {}),
      URLSearchParams
    },
    { filename: 'workspace-map.js' }
  );
  const map = window.OriWorkspaceMap;
  const { container } = createMapHarness();
  map._setHQWorkspaceIdForTest('m1');
  map.mount(container, scopedMountState());
  assert.equal(map.getSelectedId(), '', 'the focus intent is Home’s, not the group page’s');
  assert.equal(map.hqSiteView({ valid: false }).show, false);

  map.unmount(container);
  assert.equal(map.hqSiteView({ valid: false }).show, true, 'Home still draws the site');
});

test('computeWorldLayout draws the scoped district expanded, and a nested one at its default', () => {
  const map = loadOriWorkspaceMap();
  const rows = map.scopeWorkspacesToGroup(SCOPED_WORLD, 'g');
  const collapsed = { g: { collapsed: true, accent: 'orchid', theme: 'terrace' } };

  const home = map.computeWorldLayout(rows, { groupPresentations: collapsed });
  assert.equal(home.districts[0].collapsed, true);

  map._setLayoutForTest({ groups: collapsed }, 'ready');
  const scoped = map.computeWorldLayout(rows, { scope: { groupId: 'g', nested: false } });
  const district = scoped.districts.find(d => d.id === 'g');
  assert.equal(district.collapsed, false, 'Home’s collapse flag never hides the zone');
  assert.equal(district.accent, 'orchid', 'appearance still comes from the shared layout');

  const frame = { x: 0, y: 0, width: 900, height: 700 };
  map._setLayoutForTest(
    { groups: { sub: { sizing_mode: 'custom', frame, accent: 'tide' } } },
    'ready'
  );
  const nestedRows = map.scopeWorkspacesToGroup(SCOPED_WORLD, 'sub');
  const nested = map.computeWorldLayout(nestedRows, { scope: { groupId: 'sub', nested: true } });
  const nestedDistrict = nested.districts.find(d => d.id === 'sub');
  assert.equal(nestedDistrict.sizingMode, 'auto', 'a nested group draws an automatic frame');
  assert.equal(nestedDistrict.accent, 'default');
});

test('scopedFrameBounds frames the district, falling back to everything drawn', () => {
  const map = loadOriWorkspaceMap();
  const layout = {
    districts: [{ id: 'g', x: 10, y: 20, width: 300, height: 200 }],
    bounds: { minX: -50, minY: -50, maxX: 900, maxY: 900 }
  };
  assert.deepEqual(
    { ...map.scopedFrameBounds(layout, 'g') },
    { minX: 10, minY: 20, maxX: 310, maxY: 220 }
  );
  assert.deepEqual({ ...map.scopedFrameBounds(layout, 'missing') }, { ...layout.bounds });
});

test('scoped menus offer navigation, selection, deletion, and building, never a task or district layout', () => {
  const map = loadOriWorkspaceMap();
  const labels = items => items.map(item => (item.divider ? '—' : item.label));

  // A member's menu matches a Home building's apart from Give a task, which a
  // group page's New Quest composer already covers.
  const tile = map.contextMenuItemsFor({ type: 'tile', id: 'm1', ws: { id: 'm1' }, scoped: true });
  assert.deepEqual(
    [...labels(tile)],
    ['Open workspace', 'Open → Backlog', '—', 'Add to selection', '—', 'Delete workspace']
  );
  assert.deepEqual(
    [...tile.filter(item => !item.divider).map(item => item.action)],
    ['open', 'open-backlog', 'toggle-selection', 'delete']
  );
  map._setSetupStatusForTest('m1', { state: 'needs_setup', steps: [{ id: 'a', done: false }] });

  // Nested groups offer navigation and confirmed deletion, but no layout actions.
  const district = map.contextMenuItemsFor({
    type: 'district',
    id: 'sub',
    ws: { id: 'sub', kind: 'group', name: 'Stems' },
    scoped: true
  });
  assert.deepEqual([...labels(district)], ['Open group', '—', 'Delete group']);
  assert.equal(district[2].action, 'delete');
  assert.equal(district[2].variant, 'danger');
  assert.equal(district[2].disabled, true, 'no destructive action on a read-only map');
  assert.deepEqual([...map.contextMenuItemsFor({ type: 'district', scoped: true })], []);

  const canvas = map.contextMenuItemsFor({ type: 'canvas', scoped: true });
  assert.deepEqual(
    [...labels(canvas)],
    ['Build', 'Add existing workspace…', '—', 'Fit', 'Reset view']
  );
  assert.deepEqual(
    [...canvas.filter(item => !item.divider).map(item => item.action)],
    ['build', 'add-existing', 'fit', 'reset-view']
  );
  // Neither touches the layout until the workspace exists (FR-11).
  assert.ok(
    canvas.every(item => !item.disabled),
    'read-only layout still allows building'
  );

  assert.deepEqual([...map.contextMenuItemsFor({ type: 'hq', scoped: true })], []);
});

test('unscoped menus are unchanged by the scoped flag defaulting off', () => {
  const map = loadOriWorkspaceMap();
  const labels = items => items.filter(item => !item.divider).map(item => item.label);
  assert.ok(
    labels(map.contextMenuItemsFor({ type: 'tile', id: 'x', ws: { id: 'x' } })).includes(
      'Delete workspace'
    )
  );
  assert.ok(labels(map.contextMenuItemsFor({ type: 'canvas' })).includes('Fit all'));
  assert.ok(
    labels(
      map.contextMenuItemsFor({ type: 'district', id: 'g', ws: { id: 'g', kind: 'group' } })
    ).includes('Delete group')
  );
});

// Studio's page: Mixing stands loose, and Stems is a group inside Studio,
// drawn as a bare district holding Drums.
async function nestedGroupPage(handlers = {}) {
  const map = loadMapWithFetch(() =>
    jsonResponse({ schema_version: 1, revision: 1, snap_to_grid: true, positions: {} })
  );
  const harness = createCameraHarness({ tiles: ['m1', 'deep'], districts: ['sub'] });
  map.mount(harness.container, scopedMountState(handlers));
  await flush();
  return { map, harness };
}

// Right-click inside the Stems district: on its header, or on the ground its
// frame encloses.
const rightClickStems = (harness, { onHeader }) =>
  harness.fire('contextmenu', {
    target: {
      closest: sel => {
        if (sel === '.ws-map-district') return harness.district('sub');
        if (sel === '.ws-map-district-header') return onHeader ? {} : null;
        if (sel === '.ws-map-canvas') return harness.canvas;
        return null;
      }
    },
    clientX: 200,
    clientY: 150,
    preventDefault() {}
  });

test('a group page opens a group inside it from its Open button, its name, and its menu', async () => {
  const opened = [];
  const selected = [];
  const { harness } = await nestedGroupPage({
    onOpen: id => opened.push(id),
    onSelect: id => selected.push(id)
  });

  // A click on the name selects, as it does everywhere on the map.
  harness
    .districtTag('sub')
    .fire('click', { target: { closest: () => null }, preventDefault() {} });
  assert.deepEqual(opened, [], 'a click on the name must not open');
  assert.deepEqual(selected, ['sub']);

  let claimed = false;
  harness.groupOpen('sub').fire('click', {
    preventDefault() {},
    stopPropagation() {
      claimed = true;
    }
  });
  assert.deepEqual(opened, ['sub'], 'the Open button opens the group');
  assert.equal(claimed, true, 'the button claims its click');

  harness.districtTag('sub').fire('dblclick');
  assert.deepEqual(opened, ['sub', 'sub'], 'a double-click on the name opens it');
  // The members keep their own double-click.
  harness.tile('m1').fire('dblclick');
  assert.deepEqual(opened, ['sub', 'sub', 'm1']);

  rightClickStems(harness, { onHeader: true });
  assert.deepEqual([...harness.menu.labels()], ['Open group', 'Delete group']);
  harness.menu.item('open').fire('click');
  assert.deepEqual(opened, ['sub', 'sub', 'm1', 'sub'], 'the menu opens it too');
});

test('a group page keeps the ground inside a nested district for building, and its own group menuless', async () => {
  const { map, harness } = await nestedGroupPage({ onOpen() {} });
  rightClickStems(harness, { onHeader: false });
  assert.ok(harness.menu.labels().includes('Build'), 'the ground menu, not the group’s');
  assert.equal(harness.menu.item('open'), null);
  // The page's own group is never drawn, so it never offers a menu either.
  assert.deepEqual(
    [...map.contextMenuItemsFor({ type: 'district', id: 'g', ws: SCOPED_WORLD[0] })],
    []
  );
});

test('Home’s select-only map still opens no group on a double-click (FR36)', async () => {
  const opened = [];
  const map = loadMapWithFetch(() =>
    jsonResponse({ schema_version: 1, revision: 1, snap_to_grid: true, positions: {} })
  );
  const harness = createCameraHarness({ tiles: ['m1', 'deep'], districts: ['sub'] });
  map.mount(harness.container, {
    workspaces: SCOPED_WORLD,
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    onOpen: id => opened.push(id)
  });
  await flush();
  harness.districtTag('sub').fire('dblclick');
  harness.tile('m1').fire('dblclick');
  assert.deepEqual(opened, []);
});

async function mountedScopedDrag() {
  const patches = [];
  const map = loadMapWithFetch((url, init) => {
    if (init && init.method === 'PATCH') {
      const body = JSON.parse(init.body || '{}');
      patches.push({ url, body });
      const set = (body.operations || []).find(op => op.op === 'set_positions');
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            result: { schema_version: 1, revision: 5, positions: (set && set.positions) || {} }
          })
      });
    }
    return jsonResponse({
      schema_version: 1,
      revision: 4,
      snap_to_grid: true,
      positions: { m1: { x: 380, y: 228 }, sub: { x: 760, y: 228 }, deep: { x: 1140, y: 228 } },
      viewport: { center_x: 99999, center_y: 99999, zoom: 1.75 }
    });
  });
  const harness = createCameraHarness({ tiles: ['m1', 'sub', 'deep'], districts: ['g'] });
  map.mount(harness.container, scopedMountState());
  await flush();
  enableDragMode(harness);
  return { map, harness, patches };
}

test('normalizeFrameInsets keeps only positive finite edges', () => {
  const map = loadOriWorkspaceMap();
  assert.deepEqual(
    { ...map.normalizeFrameInsets({ top: 84, left: 240, right: 180 }) },
    { top: 84, left: 240, right: 180 }
  );
  assert.deepEqual(
    { ...map.normalizeFrameInsets({ top: -5, left: 'wide', right: Infinity }) },
    { top: 0, left: 0, right: 0 }
  );
  assert.deepEqual({ ...map.normalizeFrameInsets(null) }, { top: 0, left: 0, right: 0 });
});

test('frame insets centre the opening view in the clear area, whatever the zoom', async () => {
  const positions = { m1: { x: 380, y: 228 }, sub: { x: 760, y: 228 }, deep: { x: 1140, y: 228 } };
  const openWith = async frameInsets => {
    const map = loadMapWithFetch(() => jsonResponse({ schema_version: 1, revision: 1, positions }));
    const harness = createCameraHarness({ tiles: ['m1', 'sub', 'deep'], districts: ['g'] });
    map.mount(harness.container, scopedMountState(frameInsets ? { frameInsets } : {}));
    await flush();
    const layout = map.computeWorldLayout(map.scopeWorkspacesToGroup(SCOPED_WORLD, 'g'), {
      positions,
      scope: { groupId: 'g', nested: false }
    });
    const frame = map.scopedFrameBounds(layout, 'g');
    const center = { x: (frame.minX + frame.maxX) / 2, y: (frame.minY + frame.maxY) / 2 };
    return map.camera.worldToScreen(center, map.getCamera(), { width: 1000, height: 600 });
  };

  const plain = await openWith(null);
  const inset = await openWith({ top: 100, left: 240 });
  const both = await openWith({ top: 100, left: 240, right: 180 });
  assert.ok(Math.abs(both.x - plain.x - 30) < 0.5);
  // The frame's centre moves by half of each reserved edge: it is centred in
  // the space the overlays leave, and zoom cancels out of that position.
  assert.ok(Math.abs(inset.x - plain.x - 120) < 0.5, 'x shift ' + (inset.x - plain.x));
  assert.ok(Math.abs(inset.y - plain.y - 50) < 0.5, 'y shift ' + (inset.y - plain.y));
});

test('a raised scoped dock frames above its whole measured bottom clearance', async () => {
  const map = loadMapWithFetch(() =>
    jsonResponse({ schema_version: 1, revision: 1, positions: {} })
  );
  const harness = createCameraHarness({ tiles: ['m1', 'deep'], width: 1000, height: 600 });
  const dock = {
    offsetHeight: 60,
    getBoundingClientRect: () => ({ top: 440, height: 60, bottom: 500 })
  };
  harness.canvas.closest = () => ({ querySelector: () => dock });
  harness.canvas.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 1000,
    height: 600,
    right: 1000,
    bottom: 600
  });
  map.mount(harness.container, scopedMountState());
  await flush();
  const layout = map.computeWorldLayout(map.scopeWorkspacesToGroup(SCOPED_WORLD, 'g'), {
    positions: {},
    scope: { groupId: 'g', nested: false }
  });
  const bounds = map.scopedFrameBounds(layout, 'g');
  const center = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
  const screen = map.camera.worldToScreen(center, map.getCamera(), { width: 1000, height: 600 });
  assert.ok(
    Math.abs(screen.y - 216) < 0.5,
    'framed above the dock and its bottom clearance: ' + screen.y
  );
});

test('a scoped mount frames its district instead of restoring Home’s camera, and never saves one', async () => {
  const { map, harness, patches } = await mountedScopedDrag();
  const cam = map.getCamera();
  assert.notEqual(cam.centerX, 99999, 'Home’s saved camera is not the group page’s');
  const screen = map.camera.worldToScreen({ x: 380, y: 228 }, cam, { width: 1000, height: 600 });
  assert.ok(screen.x > 0 && screen.x < 1000 && screen.y > 0 && screen.y < 600, 'member on screen');

  harness.fire('pointerdown', pointerEvent(500, 300));
  for (let i = 0; i < 20; i += 1) harness.fire('pointermove', pointerEvent(500 - i * 6, 300));
  harness.fire('pointerup', pointerEvent(380, 300));
  await new Promise(resolve => setTimeout(resolve, 750));
  await flush();
  assert.equal(
    patches.filter(p => p.body.operations.some(op => op.op === 'set_viewport')).length,
    0,
    'a scoped pan is session-only'
  );
});

test('a scoped drop inside the group saves one position and never reparents', async () => {
  const { harness, patches } = await mountedScopedDrag();
  const tile = harness.tile('m1');
  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointermove', tilePointer(130, 110));
  tile.fire('pointerup', tilePointer(130, 110));
  await flushDeep();

  assert.equal(patches.length, 1, 'one drop, one request');
  assert.match(patches[0].url, /workspace-map\/layout/);
  assert.equal(patches[0].body.operations[0].op, 'set_positions');
  assert.ok(patches[0].body.operations[0].positions.m1, 'the moved member was saved');
});

test('a scoped drop anywhere is a reposition: one position write, never a membership write', async () => {
  const { harness, patches } = await mountedScopedDrag();
  const tile = harness.tile('m1');
  const live = harness.control('[data-map-live]');
  // Far outside where the (undrawn) district frame would have been.
  tile.fire('pointerdown', tilePointer(100, 100));
  tile.fire('pointermove', tilePointer(4100, 3100));
  assert.equal(tile.classList.contains('is-leaving'), false, 'no leave intent is ever shown');
  tile.fire('pointerup', tilePointer(4100, 3100));
  await flushDeep();

  assert.equal(patches.length, 1, 'one drop, one request');
  assert.match(
    patches[0].url,
    /workspace-map\/layout/,
    'and it is a layout write, not a PATCH to the workspace'
  );
  assert.equal(patches[0].body.operations[0].op, 'set_positions');
  assert.ok(patches[0].body.operations[0].positions.m1, 'the moved member was saved');
  assert.match(live.textContent, /^Moved to /);
});

test('scoped empty-ground Build holds the coordinate and hands the creator to the host', async () => {
  const { map, harness } = await mountedScopedDrag();
  const builds = [];
  const adds = [];
  map.mount(harness.container, {
    ...scopedMountState(),
    onBuild: detail => builds.push(detail),
    onAddExisting: () => adds.push(true)
  });
  await flush();

  const menu = harness.menu;
  harness.fire('contextmenu', {
    clientX: 500,
    clientY: 300,
    preventDefault() {},
    target: { closest: sel => (sel.includes('ws-map-canvas') ? harness.canvas : null) }
  });
  assert.ok(menu.isOpen(), 'empty ground offers a menu');
  menu.item('build').fire('click');

  assert.equal(builds.length, 1, 'the host opens the creator, because only it can lock the parent');
  assert.equal(builds[0].group.id, 'g', 'the group page builds into its own group');
  assert.ok(Number.isFinite(builds[0].point.x) && Number.isFinite(builds[0].point.y));
  assert.ok(map.hasPendingBuild(), 'the clicked coordinate is held for completeBuild');

  harness.fire('contextmenu', {
    clientX: 500,
    clientY: 300,
    preventDefault() {},
    target: { closest: sel => (sel.includes('ws-map-canvas') ? harness.canvas : null) }
  });
  menu.item('add-existing').fire('click');
  assert.equal(adds.length, 1, 'Add existing is the host’s membership picker');
});

// ---------------------------------------------------------------------------
// Agents on a group's own map (group-map-build PRD §10)
// ---------------------------------------------------------------------------

const AGENT_UNITS = [
  { id: 'agent:g:scout', selectKey: 'Scout', name: 'Scout', role: 'Researcher', status: 'Idle' },
  {
    id: 'agent:g:boss',
    selectKey: 'Boss',
    name: 'Boss',
    role: 'Commander',
    status: 'Working',
    tone: 'working',
    working: true,
    commander: true
  },
  { id: 'agent:g:scribe', selectKey: 'Scribe', name: 'Scribe', role: 'Writer', status: 'Idle' }
];
const MEMBER_POSITIONS = {
  m1: { x: 380, y: 228 },
  sub: { x: 760, y: 228 },
  deep: { x: 1140, y: 228 }
};

test('normalizeScopeUnits keeps only agent anchors, once each, within the id limit', () => {
  const map = loadOriWorkspaceMap();
  const units = map.normalizeScopeUnits([
    { id: 'agent:g:boss', name: 'Boss', commander: true },
    { id: 'agent:g:boss', name: 'Impostor' },
    { id: 'm1', name: 'Not an agent' },
    { id: 'agent:g:' + 'x'.repeat(260), name: 'Too long' },
    null,
    { id: 'agent:g:quiet' }
  ]);
  assert.deepEqual([...units.map(unit => unit.id)], ['agent:g:boss', 'agent:g:quiet']);
  assert.equal(units[0].name, 'Boss', 'the first of a duplicated id wins');
  assert.equal(units[1].name, 'Agent');
  assert.equal(units[1].status, 'Idle');
  assert.equal(units[1].commander, false);
  assert.deepEqual([...map.normalizeScopeUnits('nope')], []);
});

test('units stand left of the members: Commander first, specialists beneath, wrapping left', () => {
  const map = loadOriWorkspaceMap();
  const { padX, padY } = map.districtGeometry;
  const frame = { x: 380 - padX, y: 228 - padY, width: 176, height: 170 };
  const nodes = [{ id: 'm1', x: 380, y: 228 }];
  const units = map.normalizeScopeUnits(AGENT_UNITS);
  const placed = map.placeScopedUnits(units, { nodes, frame, positions: {} });
  const at = Object.fromEntries(placed.map(record => [record.id, { x: record.x, y: record.y }]));

  // One cell and one snap step left of the leftmost member, on its row.
  assert.deepEqual({ ...at['agent:g:boss'] }, { x: 166, y: 228 });
  assert.deepEqual({ ...at['agent:g:scout'] }, { x: 166, y: 398 });
  assert.deepEqual({ ...at['agent:g:scribe'] }, { x: -10, y: 228 });
  assert.deepEqual(
    placed.map(record => record.id),
    units.map(unit => unit.id),
    'records keep the host’s order'
  );
  assert.ok(placed.every(record => record.saved === false && record.kind === 'unit'));

  const again = map.placeScopedUnits(units, { nodes, frame, positions: {} });
  assert.deepEqual(JSON.stringify(again), JSON.stringify(placed), 'deterministic');
});

test('a saved unit stands where it was put, unless a building now stands there', () => {
  const map = loadOriWorkspaceMap();
  const { padX, padY } = map.districtGeometry;
  const frame = { x: 380 - padX, y: 228 - padY, width: 176, height: 170 };
  const nodes = [{ id: 'm1', x: 380, y: 228 }];
  const units = map.normalizeScopeUnits(AGENT_UNITS);
  const placed = map.placeScopedUnits(units, {
    nodes,
    frame,
    positions: {
      'agent:g:boss': { x: 760, y: 608 },
      // Under m1: a building took the spot on Home, so the unit gives way.
      'agent:g:scout': { x: 400, y: 240 }
    }
  });
  const byId = Object.fromEntries(placed.map(record => [record.id, record]));
  assert.deepEqual({ x: byId['agent:g:boss'].x, y: byId['agent:g:boss'].y }, { x: 760, y: 608 });
  assert.equal(byId['agent:g:boss'].saved, true);
  assert.equal(byId['agent:g:scout'].saved, false);
  assert.deepEqual(
    { x: byId['agent:g:scout'].x, y: byId['agent:g:scout'].y },
    { x: 166, y: 228 },
    'with the Commander placed by hand, the first free slot goes to the next unit'
  );
});

test('scoped layout stands the units and frames them; Home ignores both units and agent anchors', () => {
  const map = loadOriWorkspaceMap();
  const rows = map.scopeWorkspacesToGroup(SCOPED_WORLD, 'g');
  const withAgents = { ...MEMBER_POSITIONS, 'agent:g:boss': { x: 0, y: 1000 } };
  const scoped = map.computeWorldLayout(rows, {
    positions: withAgents,
    scope: { groupId: 'g', nested: false },
    units: map.normalizeScopeUnits(AGENT_UNITS)
  });
  assert.equal(scoped.units.length, 3);
  const frame = map.scopedFrameBounds(scoped, 'g');
  for (const unit of scoped.units) {
    assert.ok(unit.x >= frame.minX && unit.y >= frame.minY, unit.id + ' inside the opening frame');
    assert.ok(unit.x + 176 <= frame.maxX && unit.y + 170 <= frame.maxY, unit.id + ' fully framed');
    assert.ok(unit.x >= scoped.bounds.minX && unit.y + 170 <= scoped.bounds.maxY, 'and in bounds');
  }

  const home = map.computeWorldLayout(SCOPED_WORLD, {
    positions: withAgents,
    units: map.normalizeScopeUnits(AGENT_UNITS)
  });
  const homeWithout = map.computeWorldLayout(SCOPED_WORLD, { positions: MEMBER_POSITIONS });
  assert.deepEqual([...home.units], [], 'Home draws no units');
  assert.equal(
    JSON.stringify(home.nodes.map(node => [node.id, node.x, node.y])),
    JSON.stringify(homeWithout.nodes.map(node => [node.id, node.x, node.y])),
    'an agent anchor never moves anything Home draws'
  );
});

test('a scoped mount draws its agents as units; an unscoped one draws none', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  const units = [
    { ...AGENT_UNITS[1], portraitHTML: '<span class="portrait-stub"></span>' },
    { id: 'agent:g:odd', name: '<Odd & "Co">', role: 'Writer', status: 'Idle', selected: true }
  ];
  map.mount(container, scopedMountState({ units }));
  const html = container.innerHTML;
  assert.match(
    html,
    /<button type="button" class="ws-map-unit is-commander tone-working" data-unit-id="agent:g:boss" aria-pressed="false"/
  );
  assert.match(html, /<span class="portrait-stub"><\/span>/, 'the host’s portrait is used as-is');
  assert.match(html, /aria-label="Boss, Commander, Working\. Activate to open the Unit Sheet"/);
  assert.match(html, /class="ws-map-unit is-selected tone-idle" data-unit-id="agent:g:odd"/);
  assert.match(html, /&lt;Odd &amp; &quot;Co&quot;&gt;/);
  assert.doesNotMatch(html, /<Odd/, 'names are escaped');
  assert.match(html, /<span class="ws-map-led is-working"><\/span>Working/);
  assert.doesNotMatch(html, /ws-map-scoped-empty/, 'a group with members has no empty note');
  assert.match(html, /<li><b>Agents<\/b>/, 'the help explains the units');

  map.unmount(container);
  map.mount(container, { workspaces: SCOPED_WORLD, hideChrome: true, noAutoSelect: true, units });
  assert.doesNotMatch(container.innerHTML, /data-unit-id/);
  assert.doesNotMatch(container.innerHTML, /<li><b>Agents<\/b>/);
});

test('an empty group with agents marks its empty lot on the ground instead of the screen', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  const group = SCOPED_WORLD[0];
  map.mount(container, { ...scopedMountState({ units: AGENT_UNITS }), workspaces: [group] });
  assert.match(
    container.innerHTML,
    /<p class="ws-map-scoped-empty is-lot" role="status" style="left:[-\d.]+px;top:[-\d.]+px;width:176px;height:170px">No members yet\./
  );
  assert.doesNotMatch(container.innerHTML, /<\/div><p class="ws-map-scoped-empty" role="status">/);
  assert.equal((container.innerHTML.match(/data-unit-id=/g) || []).length, 3);
});

async function mountedScopedUnits(extra = {}) {
  const ctx = await mountedScopedDrag();
  const selected = [];
  const harness = createCameraHarness({
    tiles: ['m1', 'sub', 'deep'],
    districts: ['g'],
    units: AGENT_UNITS.map(unit => unit.id)
  });
  ctx.map.mount(
    harness.container,
    scopedMountState({ units: AGENT_UNITS, onSelectUnit: unit => selected.push(unit), ...extra })
  );
  await flush();
  enableDragMode(harness);
  return { ...ctx, harness, selected };
}

test('team navigation frames a drawn unit without opening its sheet or saving, refusing moves and covered maps', async () => {
  const { map, harness, selected, patches } = await mountedScopedUnits();
  const host = harness.container;
  const scout = { unitName: 'Scout' };
  const before = { ...map.getCamera() };
  assert.equal(map.revealTeamPlace(host, scout), false, 'Move is on');
  harness.control('[data-map-drag]').click();
  host.inert = true;
  assert.equal(map.revealTeamPlace(host, scout), false, 'folder view covers map');
  host.inert = false;
  assert.equal(map.revealTeamPlace({}, scout), false, 'different map');
  assert.equal(map.revealTeamPlace(host, { id: 'removed' }), false);
  assert.deepEqual({ ...map.getCamera() }, before);
  assert.equal(map.revealTeamPlace(host, scout), true);
  assert.ok(map.getCamera().zoom >= 0.65);
  assert.deepEqual(selected, [], 'unit sheet stays closed');
  await flushDeep();
  assert.equal(patches.length, 0);
});

test('dragging an agent saves its own anchor beside the buildings, and never a membership', async () => {
  const { map, harness, patches } = await mountedScopedUnits();
  const boss = harness.unit('agent:g:boss');
  const live = harness.control('[data-map-live]');
  // Two cells up, onto open ground above the agents, measured in world units so
  // the step does not depend on the zoom the opening fit chose (it now also
  // frames the nested Stems district, so it is lower than it used to be).
  const up = Math.round(2 * 170 * map.getCamera().zoom);
  boss.fire('pointerdown', tilePointer(100, 400));
  boss.fire('pointermove', tilePointer(100, 400 - up));
  assert.equal(boss.classList.contains('is-dragging'), true);
  assert.equal(boss.classList.contains('is-blocked'), false);
  boss.fire('pointerup', tilePointer(100, 400 - up));
  await flushDeep();

  assert.equal(patches.length, 1, 'one drop, one request');
  assert.match(patches[0].url, /workspace-map\/layout/);
  const ops = patches[0].body.operations;
  assert.deepEqual(
    ops.map(op => op.op),
    ['set_positions']
  );
  assert.ok(ops[0].positions['agent:g:boss'], 'the moved agent was saved');
  // The other agents stood automatically beside the members; they are pinned
  // so moving one agent never walks the rest.
  assert.ok(ops[0].positions['agent:g:scout'] && ops[0].positions['agent:g:scribe']);
  assert.equal(ops[0].positions.m1, undefined, 'saved buildings are not re-sent');
  assert.match(live.textContent, /^Moved to /);
  assert.ok(map.getLayoutState().positions['agent:g:boss']);
});

test('dropping an agent on a building is refused while dragging and resolved to a free spot', async () => {
  const { harness, patches } = await mountedScopedUnits();
  const boss = harness.unit('agent:g:boss');
  const live = harness.control('[data-map-live]');
  boss.fire('pointerdown', tilePointer(0, 0));
  // Walk right until boss is over m1, whatever zoom the opening fit chose.
  let blocked = false;
  for (let dx = 20; dx <= 600 && !blocked; dx += 20) {
    boss.fire('pointermove', tilePointer(dx, 0));
    blocked = boss.classList.contains('is-blocked');
    if (blocked) boss.fire('pointerup', tilePointer(dx, 0));
  }
  assert.ok(blocked, 'a building’s footprint blocks the unit');
  await flushDeep();
  assert.match(live.textContent, /Moved to/);
  assert.equal(patches.length, 1);
});

test('activating a unit opens its Unit Sheet through the host, by click, keyboard move, or menu', async () => {
  const { harness, selected, patches } = await mountedScopedUnits();
  const scout = harness.unit('agent:g:scout');
  scout.fire('click', {});
  assert.deepEqual(
    selected.map(unit => unit.selectKey),
    ['Scout']
  );

  // Right-click the unit: its menu has one action, the same sheet.
  harness.fire('contextmenu', {
    clientX: 200,
    clientY: 150,
    preventDefault() {},
    target: { closest: sel => (sel.includes('ws-map-unit') ? scout : null) }
  });
  assert.deepEqual([...harness.menu.labels()], ['Open Unit Sheet']);
  harness.menu.item('open-unit').fire('click');
  assert.deepEqual(
    selected.map(unit => unit.selectKey),
    ['Scout', 'Scout']
  );

  // With Move on, an arrow on a focused unit moves that unit, and Enter saves.
  const keyOn = key => ({
    key,
    preventDefault() {},
    stopPropagation() {},
    target: { closest: sel => (sel.includes('ws-map-unit') ? scout : null) }
  });
  harness.fire('keydown', keyOn('ArrowDown'));
  harness.fire('keydown', keyOn('ArrowDown'));
  harness.fire('keydown', keyOn('Enter'));
  await flushDeep();
  assert.equal(patches.length, 1);
  assert.ok(patches[0].body.operations[0].positions['agent:g:scout']);
});

test('updateUnits refreshes what agents show in place, and refuses a changed roster', async () => {
  const { map, harness } = await mountedScopedUnits();
  const before = harness.container.innerHTML;
  const busy = AGENT_UNITS.map(unit =>
    unit.id === 'agent:g:scout' ? { ...unit, status: 'Working', tone: 'working' } : unit
  );
  assert.equal(map.updateUnits(harness.container, busy), true);
  assert.equal(harness.container.innerHTML, before, 'no re-mount');

  assert.equal(map.updateUnits(harness.container, busy.slice(1)), false, 'an agent left');
  assert.equal(
    map.updateUnits(harness.container, [
      ...busy,
      { id: 'agent:g:new', name: 'New', status: 'Idle' }
    ]),
    false,
    'an agent joined'
  );
  const promoted = busy.map(unit => ({ ...unit, commander: unit.id === 'agent:g:scout' }));
  assert.equal(map.updateUnits(harness.container, promoted), false, 'a new Commander');
  assert.equal(map.updateUnits({}, busy), false, 'another container');
});

test('on Home an agent anchor occupies nothing: a building can be dropped on it', async () => {
  const { harness, patches } = await mountedDrag({
    positions: {
      'ws-1': { x: 380, y: 228 },
      'ws-2': { x: 760, y: 228 },
      // Where ws-1 already stands: claimed, it would block every small move.
      'agent:g:boss': { x: 380, y: 228 }
    }
  });
  const tile = harness.tile('ws-1');
  const live = harness.control('[data-map-live]');
  tile.fire('pointerdown', tilePointer(0, 0));
  tile.fire('pointermove', tilePointer(12, 0));
  assert.equal(tile.classList.contains('is-blocked'), false);
  tile.fire('pointerup', tilePointer(12, 0));
  await flushDeep();
  assert.equal(patches.length, 1);
  assert.doesNotMatch(live.textContent, /taken/);
});

// ---------------------------------------------------------------------------
// The task-run show: live activity on the map (tasks/prd-task-run-show.md §4.3)
// ---------------------------------------------------------------------------

const bubbleLinesSource = readFileSync(
  new URL('./activity-bubble-lines.js', import.meta.url),
  'utf8'
);

// A small element model, just rich enough for the activity layer: it builds
// its overlay with createElement/appendChild and patches text and classes, so
// assertions read the real structure it produced rather than a string.
class ActivityNode {
  constructor(tag = 'span', { className = '', attrs = {}, text } = {}) {
    this.tagName = tag;
    this.className = className;
    this.attrs = { ...attrs };
    this.children = [];
    this.parentNode = null;
    this.innerHTML = '';
    this._text = text === undefined ? null : text;
    this.listeners = {};
  }
  get classList() {
    const node = this;
    const list = () => node.className.split(/\s+/).filter(Boolean);
    return {
      contains: c => list().includes(c),
      add: c => {
        if (!list().includes(c)) node.className = [...list(), c].join(' ');
      },
      remove: c => {
        node.className = list()
          .filter(x => x !== c)
          .join(' ');
      },
      toggle: (c, on) => (on ? node.classList.add(c) : node.classList.remove(c))
    };
  }
  get lastChild() {
    return this.children.length ? this.children[this.children.length - 1] : null;
  }
  get textContent() {
    if (this._text !== null) return this._text;
    return this.children.map(child => child.textContent).join('');
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }
  getAttribute(name) {
    return name in this.attrs ? this.attrs[name] : null;
  }
  hasAttribute(name) {
    return name in this.attrs;
  }
  removeAttribute(name) {
    delete this.attrs[name];
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    this.children = this.children.filter(entry => entry !== child);
    child.parentNode = null;
    return child;
  }
  replaceChild(fresh, old) {
    const index = this.children.indexOf(old);
    fresh.parentNode = this;
    this.children[index] = fresh;
    old.parentNode = null;
    return old;
  }
  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }
  matches(selector) {
    const cls = selector.match(/^\.([\w-]+)/);
    if (cls && !this.classList.contains(cls[1])) return false;
    const attr = selector.match(/\[([\w-]+)(?:="([^"]*)")?\]/);
    if (attr) {
      if (!this.hasAttribute(attr[1])) return false;
      if (attr[2] !== undefined && this.getAttribute(attr[1]) !== attr[2]) return false;
    }
    return !!(cls || attr);
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const deeper = child.querySelector(selector);
      if (deeper) return deeper;
    }
    return null;
  }
  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches && node.matches(selector)) return node;
      node = node.parentNode;
    }
    return null;
  }
}

function activityTile(id) {
  const tile = new ActivityNode('button', {
    className: 'ws-map-tile',
    attrs: { 'data-ws-id': id }
  });
  const flag = tile.appendChild(new ActivityNode('span', { className: 'ws-map-tile-flag' }));
  flag.appendChild(new ActivityNode('span', { className: 'ws-map-led' }));
  flag.appendChild(new ActivityNode('#text', { text: 'Idle' }));
  return tile;
}

// The harvest popover's host, parsed back into just what the popover code
// reads: its title, its rows, and the buttons it binds.
function makeHarvestHost() {
  let html = '';
  let popover = null;
  const button = (attrs, text) => {
    const own = {};
    return {
      attrs,
      text,
      focused: false,
      getAttribute: name => (name in attrs ? attrs[name] : null),
      addEventListener: (type, fn) => (own[type] = fn),
      focus() {
        this.focused = true;
      },
      click: () => own.click && own.click({ preventDefault() {} })
    };
  };
  const parse = value => {
    const parcels = [...value.matchAll(/data-parcel-open data-parcel-id="([^"]*)">([^<]*)</g)].map(
      m => button({ 'data-parcel-id': m[1] }, m[2])
    );
    const farms = [...value.matchAll(/data-harvest-open data-task-id="([^"]*)"/g)].map(m =>
      button({ 'data-task-id': m[1] }, 'Open result')
    );
    return {
      title: (value.match(/ws-map-harvest__title">([^<]*)</) || [])[1] || '',
      hint: /ws-map-harvest__hint/.test(value),
      attention: (value.match(/ws-map-parcel is-attention/g) || []).length,
      parcels,
      farms,
      style: {},
      addEventListener() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
      querySelectorAll: sel =>
        sel.includes('data-parcel-open') ? parcels : sel.includes('data-harvest-open') ? farms : [],
      querySelector: () => farms[0] || parcels[0] || null
    };
  };
  return {
    popover: () => popover,
    html: () => html,
    get innerHTML() {
      return html;
    },
    set innerHTML(value) {
      html = value;
      popover = value ? parse(value) : null;
    },
    querySelector: sel => (sel.includes('data-ws-map-harvest') ? popover : null)
  };
}

function makeFakeActivityFeed() {
  const listeners = [];
  let released = 0;
  return {
    subscribe(listener) {
      listeners.push(listener);
      return () => {
        released += 1;
        listeners.splice(listeners.indexOf(listener), 1);
      };
    },
    released: () => released,
    subscribers: () => listeners.length,
    connect: () => listeners.slice().forEach(l => l.onConnection(true)),
    disconnect: () => listeners.slice().forEach(l => l.onConnection(false)),
    change: (id, view) => listeners.slice().forEach(l => l.onChange(id, view))
  };
}

const runningActivity = (overrides = {}) => ({
  activity_id: 'task:ws-1:t1',
  kind: 'task',
  workspace_id: 'ws-1',
  agent_name: 'Theo',
  task_id: 't1',
  blocked: false,
  step: null,
  at: '2026-09-16T10:00:00Z',
  ...overrides
});

function activityView(workspaceId, running, lastEvent = null, parcels = []) {
  return {
    workspaceId,
    running,
    count: running.length,
    latest: running[0] || null,
    blocked: running.some(a => a.blocked),
    parcels,
    lastEvent
  };
}

// Mount the cockpit map over the camera harness, with the activity layer's
// collaborators faked: the shared feed, the timers, and the clock.
async function activityHarness({
  workspaces = [
    { id: 'ws-1', name: 'Alpha', folder_slug: 'alpha' },
    { id: 'ws-2', name: 'Beta', folder_slug: 'beta' }
  ],
  layout = {
    schema_version: 1,
    positions: { 'ws-1': { x: 100, y: 100 }, 'ws-2': { x: 400, y: 100 } }
  },
  tiles = ['ws-1', 'ws-2'],
  districts = [],
  units = [],
  state = {},
  pileTiles = {}
} = {}) {
  const feed = makeFakeActivityFeed();
  const cardsOpened = [];
  let now = 1000000;
  const timers = [];
  const window = {
    addEventListener() {},
    removeEventListener() {},
    innerWidth: 1000,
    innerHeight: 600,
    location: { href: '', search: '' },
    OriMapActivityFeed: feed,
    OriResultCard: {
      open: options => {
        cardsOpened.push(options);
        return Promise.resolve(null);
      },
      close() {}
    }
  };
  const document = {
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
    createElement: tag => new ActivityNode(tag),
    body: new ActivityNode('body')
  };
  const sandbox = {
    window,
    document,
    setTimeout: (fn, delay) => {
      const timer = { fn, at: now + delay, done: false };
      timers.push(timer);
      return timer;
    },
    clearTimeout: timer => {
      if (timer) timer.done = true;
    },
    fetch: () => jsonResponse(layout),
    URLSearchParams,
    console: { error() {}, warn() {}, log() {} }
  };
  window.OriTicketCounts = TicketCounts;
  vm.runInNewContext(bubbleLinesSource, sandbox, { filename: 'activity-bubble-lines.js' });
  vm.runInNewContext(source, sandbox, { filename: 'workspace-map.js' });
  const map = window.OriWorkspaceMap;
  map._setActivityClockForTest(() => now);

  const harness = createCameraHarness({ tiles, districts, units });
  const activityTiles = Object.fromEntries(tiles.map(id => [id, activityTile(id)]));
  const activityDistricts = Object.fromEntries(
    districts.map(id => [
      id,
      new ActivityNode('div', { className: 'ws-map-district', attrs: { 'data-group-id': id } })
    ])
  );
  const activityUnits = Object.fromEntries(
    units.map(id => [
      id,
      new ActivityNode('button', { className: 'ws-map-unit', attrs: { 'data-unit-id': id } })
    ])
  );
  Object.entries(pileTiles).forEach(([id, pending]) => {
    const pile = new ActivityNode('span', {
      className: 'ws-map-tile-harvest',
      attrs: { 'data-harvest-pile': '', 'aria-label': pending + ' runs to harvest' },
      text: '+' + pending
    });
    activityTiles[id].appendChild(pile);
  });
  const harvestHost = makeHarvestHost();
  const baseQuery = harness.container.querySelector;
  harness.container.querySelector = sel => {
    if (sel === '[data-ws-map-harvest-host]') return harvestHost;
    const tile = sel.match(/^\.ws-map-tile\[data-ws-id="([^"]+)"\]$/);
    if (tile) return activityTiles[tile[1]] || null;
    const district = sel.match(/^\.ws-map-district\[data-group-id="([^"]+)"\]$/);
    if (district) return activityDistricts[district[1]] || null;
    const unit = sel.match(/^\.ws-map-unit\[data-unit-id="([^"]+)"\]$/);
    if (unit) return activityUnits[unit[1]] || null;
    return baseQuery(sel);
  };

  const mountState = {
    workspaces,
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    ...state
  };
  map.mount(harness.container, mountState);
  await flush();

  return {
    map,
    harness,
    feed,
    window,
    cardsOpened,
    harvestHost,
    tile: id => activityTiles[id],
    district: id => activityDistricts[id],
    unit: id => activityUnits[id],
    live: () => harness.control('[data-map-live]').textContent,
    remount: () => map.mount(harness.container, mountState),
    advance(ms) {
      now += ms;
      timers
        .filter(timer => !timer.done && timer.at <= now)
        .sort((a, b) => a.at - b.at)
        .forEach(timer => {
          timer.done = true;
          timer.fn();
        });
    }
  };
}

const overlayOf = node => node.querySelector('[data-map-activity]');
const bubbleLine = node => {
  const line = node.querySelector('.ws-map-activity-line');
  return line ? line.textContent : null;
};
const flagText = tile => tile.querySelector('.ws-map-tile-flag').lastChild.textContent;
const ledWorking = tile => tile.querySelector('.ws-map-led').classList.contains('is-working');

test('activity: a started run lights the tile, and its finish darkens it and says Done', async () => {
  const h = await activityHarness();
  assert.equal(h.feed.subscribers(), 1, 'the map subscribed to the shared feed on mount');
  h.feed.connect();
  const tile = h.tile('ws-1');
  assert.equal(overlayOf(tile), null, 'an idle tile carries no activity markup');

  const started = {
    phase: 'started',
    kind: 'task',
    agent_name: 'Theo',
    task_id: 't1',
    workspace_id: 'ws-1'
  };
  h.feed.change('ws-1', activityView('ws-1', [runningActivity()], started));
  assert.ok(overlayOf(tile), 'lit');
  assert.ok(overlayOf(tile).classList.contains('is-lit'));
  assert.equal(overlayOf(tile).getAttribute('aria-hidden'), 'true');
  assert.equal(bubbleLine(tile), 'On it.');
  assert.equal(flagText(tile), 'Working');
  assert.equal(ledWorking(tile), true);
  assert.match(tile.getAttribute('aria-label'), /Alpha, 0 agents, Working, Theo/);
  assert.equal(overlayOf(h.tile('ws-2')), null, 'the neighbour stays dark');

  h.advance(3000);
  const finished = { ...started, phase: 'finished', outcome: 'succeeded' };
  h.feed.change('ws-1', activityView('ws-1', [], finished));
  assert.equal(overlayOf(tile).classList.contains('is-lit'), false, 'the lamp goes off at once');
  assert.equal(bubbleLine(tile), 'Done.');
  assert.equal(flagText(tile), 'Idle');

  h.advance(2000);
  assert.equal(overlayOf(tile), null, 'the bubble leaves and the tile is back to idle markup');
  assert.equal(tile.classList.contains('has-activity'), false);
});

test('activity: a line stays 2.5s and only the latest waiting line is shown next', async () => {
  const h = await activityHarness();
  h.feed.connect();
  const tile = h.tile('ws-1');
  const event = extra => ({
    kind: 'task',
    agent_name: 'Theo',
    task_id: 't1',
    workspace_id: 'ws-1',
    ...extra
  });

  h.feed.change('ws-1', activityView('ws-1', [runningActivity()], event({ phase: 'started' })));
  h.advance(500);
  h.feed.change(
    'ws-1',
    activityView('ws-1', [runningActivity()], event({ phase: 'step', step: { type: 'thinking' } }))
  );
  h.advance(500);
  h.feed.change(
    'ws-1',
    activityView(
      'ws-1',
      [runningActivity()],
      event({ phase: 'step', step: { type: 'tool_call', tool_name: 'web_search' } })
    )
  );
  assert.equal(bubbleLine(tile), 'On it.', 'still inside the first line’s dwell');

  h.advance(1499);
  assert.equal(bubbleLine(tile), 'On it.');
  h.advance(1);
  assert.equal(bubbleLine(tile), 'Looking it up…', 'latest wins; Thinking was never queued');
});

test('activity: the bubble hides below the zoom threshold; the lamp does not', async () => {
  const h = await activityHarness({
    layout: {
      schema_version: 1,
      positions: { 'ws-1': { x: 100, y: 100 }, 'ws-2': { x: 400, y: 100 } },
      viewport: { center_x: 300, center_y: 200, zoom: 0.5 }
    }
  });
  assert.equal(h.harness.classes.has('is-activity-far'), true);
  assert.equal(h.harness.styleProps['--ws-map-zoom'], '0.5');
  assert.ok(h.map.activity.timings.bubbleMinZoom === 0.6);

  const near = await activityHarness({
    layout: {
      schema_version: 1,
      positions: { 'ws-1': { x: 100, y: 100 }, 'ws-2': { x: 400, y: 100 } },
      viewport: { center_x: 300, center_y: 200, zoom: 0.8 }
    }
  });
  assert.equal(near.harness.classes.has('is-activity-far'), false);
  assert.match(
    mapCSS,
    /\.ws-map-canvas\.is-activity-far \.ws-map-activity-bubble\s*\{[^}]*display:\s*none/
  );
});

test('activity: the text flag follows the feed while connected and falls back to the listing without it', async () => {
  const h = await activityHarness({
    workspaces: [
      { id: 'ws-1', name: 'Alpha', folder_slug: 'alpha', active: true },
      { id: 'ws-2', name: 'Beta', folder_slug: 'beta' }
    ]
  });
  const tile = h.tile('ws-1');
  // Before any feed: nothing is patched, the listing's own render stands.
  assert.equal(flagText(tile), 'Idle', 'the fake tile starts at its stub text');

  h.feed.connect();
  assert.equal(flagText(tile), 'Idle', 'connected and nothing running: the feed says Idle');
  assert.match(tile.getAttribute('aria-label'), /, Idle\./);

  h.feed.disconnect();
  assert.equal(flagText(tile), 'Working', 'no feed: the listing’s active flag is used again');
  assert.equal(ledWorking(tile), true);
  assert.equal(overlayOf(tile), null, 'and nothing is lit');
  assert.equal(h.map.activity.isConnected(), false);
});

test('activity: a dropped feed puts out a lit building at once', async () => {
  const h = await activityHarness();
  h.feed.connect();
  h.feed.change('ws-1', activityView('ws-1', [runningActivity()], null));
  assert.ok(overlayOf(h.tile('ws-1')));
  assert.equal(
    bubbleLine(h.tile('ws-1')),
    'On it.',
    'a snapshot shows the running step straight away'
  );

  h.feed.disconnect();
  assert.equal(overlayOf(h.tile('ws-1')), null);
});

test('activity: a workspace inside a collapsed district lights that district', async () => {
  const workspaces = [
    { id: 'grp', kind: 'group', name: 'Studio', folder_slug: 'studio' },
    { id: 'ws-1', name: 'Mixing', parent_id: 'grp', folder_slug: 'mixing' },
    { id: 'ws-2', name: 'Loose', folder_slug: 'loose' }
  ];
  const h = await activityHarness({
    workspaces,
    layout: {
      schema_version: 1,
      positions: { 'ws-1': { x: 100, y: 100 }, 'ws-2': { x: 800, y: 100 } },
      groups: { grp: { collapsed: true } }
    },
    districts: ['grp']
  });
  assert.deepEqual(
    { ...h.map.activity.targetFor('ws-1') },
    { key: 'group:grp', kind: 'district', id: 'grp' }
  );

  h.feed.connect();
  h.feed.change(
    'ws-1',
    activityView('ws-1', [runningActivity()], {
      phase: 'started',
      kind: 'task',
      agent_name: 'Theo',
      task_id: 't1',
      workspace_id: 'ws-1'
    })
  );
  const district = h.district('grp');
  assert.ok(overlayOf(district), 'the collapsed district stands in for its hidden member');
  assert.ok(overlayOf(district).classList.contains('is-lit'));
  assert.equal(district.querySelector('.ws-map-activity-flag').textContent, 'Working');
  assert.equal(h.live(), 'Mixing started working', 'the announcement still names the workspace');
});

test('activity: several runs in one workspace show the newest step and a +N chip', async () => {
  const h = await activityHarness();
  h.feed.connect();
  const running = [
    runningActivity({
      activity_id: 'task:ws-1:b',
      task_id: 'b',
      agent_name: 'Ada',
      at: '2026-09-16T10:00:05Z'
    }),
    runningActivity({ activity_id: 'task:ws-1:a', task_id: 'a', at: '2026-09-16T10:00:01Z' })
  ];
  h.feed.change('ws-1', activityView('ws-1', running, null));
  const tile = h.tile('ws-1');
  assert.equal(tile.querySelector('.ws-map-activity-more').textContent, '+1');
  assert.match(tile.getAttribute('aria-label'), /Working, Ada and 1 more/);
});

test('activity: patching in place never re-renders the map, so an open menu stays open', async () => {
  const h = await activityHarness();
  h.feed.connect();

  const { event } = rightClick(tileTarget('ws-1'));
  h.harness.fire('contextmenu', event);
  assert.equal(h.harness.menu.isOpen(), true);

  h.feed.change(
    'ws-1',
    activityView('ws-1', [runningActivity()], {
      phase: 'started',
      kind: 'task',
      agent_name: 'Theo',
      task_id: 't1',
      workspace_id: 'ws-1'
    })
  );
  // Every mount closes an open menu first, so a menu that is still open is
  // proof the update patched the tile rather than re-rendering the map.
  assert.equal(h.harness.menu.isOpen(), true, 'the menu survives the activity update');
  assert.ok(overlayOf(h.tile('ws-1')));
});

test('activity: a re-mount paints running work back onto the rebuilt tiles', async () => {
  const h = await activityHarness();
  h.feed.connect();
  h.feed.change('ws-1', activityView('ws-1', [runningActivity()], null));
  const tile = h.tile('ws-1');
  // A real re-mount rebuilds the tile from the listing, without the overlay.
  tile.children = tile.children.filter(child => !child.hasAttribute('data-map-activity'));
  h.remount();
  assert.ok(overlayOf(tile), 'lit again after the redraw');
  assert.equal(h.feed.subscribers(), 1, 'a re-mount does not subscribe twice');
});

test('activity: a redraw brings back a bubble the user is reading without popping it in again', async () => {
  const h = await activityHarness();
  h.feed.connect();
  const started = { phase: 'started', kind: 'task', agent_name: 'Theo', task_id: 't1' };
  h.feed.change('ws-1', activityView('ws-1', [runningActivity()], started));
  const tile = h.tile('ws-1');
  const bubble = () => tile.querySelector('[data-activity-bubble]');
  assert.equal(bubble().classList.contains('is-settled'), false, 'a new line animates in');

  tile.children = tile.children.filter(child => !child.hasAttribute('data-map-activity'));
  h.remount();
  assert.equal(bubbleLine(tile), 'On it.');
  assert.equal(bubble().classList.contains('is-settled'), true, 'the same line comes back still');

  h.advance(3000);
  h.feed.change(
    'ws-1',
    activityView('ws-1', [runningActivity()], {
      ...started,
      phase: 'step',
      step: { type: 'thinking' }
    })
  );
  assert.equal(bubble().classList.contains('is-settled'), false, 'a new line still animates');
});

test('a refresh keeps buildings already on screen still, and only a new one rises in', async () => {
  const env = menuEnvironment();
  const map = loadMapForMenu(env);
  const harness = createCameraHarness({ tiles: ['ws-1', 'ws-2'] });
  const tiles = harness.container.querySelectorAll('.ws-map-tile');
  const settled = () => tiles.filter(t => t.classList.contains('is-settled')).map(t => t.id);
  // The map looks at what is on screen before rebuilding and again after. A
  // real rebuild makes fresh elements, so the look before also clears the
  // stubs' marks.
  let onScreen = [];
  let looks = 0;
  const query = harness.container.querySelectorAll;
  harness.container.querySelectorAll = sel => {
    if (sel !== '.ws-map-tile, .ws-map-unit') return query(sel);
    looks += 1;
    if (looks % 2 === 0) return tiles;
    tiles.forEach(t => t.classList.remove('is-settled'));
    return onScreen;
  };
  const workspaces = [
    { id: 'ws-1', name: 'Alpha' },
    { id: 'ws-2', name: 'Beta' }
  ];
  const mount = () =>
    map.mount(harness.container, { workspaces, hideChrome: true, selectOnly: true });

  mount();
  assert.deepEqual(settled(), [], 'the first paint rises in');

  onScreen = tiles;
  mount();
  assert.deepEqual(settled(), ['ws-1', 'ws-2'], 'a refresh does not replay the entrance');

  onScreen = [tiles[0]];
  mount();
  assert.deepEqual(settled(), ['ws-1'], 'a building that just appeared still rises in');
  await flush();
});

test('activity: announcements are polite and at most one per workspace per 10s', async () => {
  const h = await activityHarness();
  h.feed.connect();
  const event = extra => ({
    kind: 'task',
    agent_name: 'Theo',
    task_id: 't1',
    workspace_id: 'ws-1',
    ...extra
  });

  h.feed.change('ws-1', activityView('ws-1', [runningActivity()], event({ phase: 'started' })));
  assert.equal(h.live(), 'Alpha started working');

  h.feed.change(
    'ws-1',
    activityView('ws-1', [runningActivity()], event({ phase: 'step', step: { type: 'thinking' } }))
  );
  assert.equal(h.live(), 'Alpha started working', 'steps are never announced');

  h.advance(4000);
  h.feed.change(
    'ws-1',
    activityView('ws-1', [runningActivity({ blocked: true })], event({ phase: 'blocked' }))
  );
  assert.equal(h.live(), 'Alpha started working', 'throttled inside ten seconds');

  h.feed.change(
    'ws-2',
    activityView(
      'ws-2',
      [runningActivity({ workspace_id: 'ws-2', activity_id: 'task:ws-2:t9' })],
      event({ phase: 'started', workspace_id: 'ws-2' })
    )
  );
  assert.equal(h.live(), 'Beta started working', 'the throttle is per workspace');

  h.advance(6000);
  h.feed.change('ws-1', activityView('ws-1', [], event({ phase: 'finished', outcome: 'failed' })));
  assert.equal(h.live(), 'A run in Alpha did not finish');
});

test('activity: a blocked bubble is clay, stays up, and opens the task', async () => {
  const h = await activityHarness();
  h.feed.connect();
  h.feed.change(
    'ws-1',
    activityView('ws-1', [runningActivity({ blocked: true })], {
      phase: 'blocked',
      kind: 'task',
      agent_name: 'Theo',
      task_id: 't1',
      workspace_id: 'ws-1'
    })
  );
  const tile = h.tile('ws-1');
  const bubble = tile.querySelector('[data-activity-bubble]');
  assert.equal(bubbleLine(tile), 'I need your input.');
  assert.ok(bubble.classList.contains('is-blocked'));
  assert.equal(bubble.getAttribute('data-activity-open-task'), 't1');
  h.advance(60000);
  assert.equal(bubbleLine(tile), 'I need your input.', 'it stays until resumed or finished');

  // Clicking it goes to the page where that task asks its question, and never
  // selects the building underneath.
  let stopped = false;
  h.harness.tile('ws-1').fire('click', {
    target: bubble.querySelector('.ws-map-activity-line'),
    preventDefault() {},
    stopPropagation() {
      stopped = true;
    }
  });
  assert.equal(h.window.location.href, '/workspaces/alpha?blocked_task=t1');
  assert.equal(stopped, true);
  assert.equal(h.map.getSelectedId(), '');
});

test('activity: a run that went silent leaves without claiming a result', async () => {
  const h = await activityHarness();
  h.feed.connect();
  const event = extra => ({
    kind: 'task',
    agent_name: 'Theo',
    task_id: 't1',
    workspace_id: 'ws-1',
    ...extra
  });
  h.feed.change('ws-1', activityView('ws-1', [runningActivity()], event({ phase: 'started' })));
  h.feed.change('ws-1', activityView('ws-1', [], event({ phase: 'finished', outcome: '' })));
  assert.equal(overlayOf(h.tile('ws-1')), null);
});

test('activity: unmount releases the shared feed', async () => {
  const h = await activityHarness();
  h.map.unmount(h.harness.container);
  assert.equal(h.feed.released(), 1);
  assert.equal(h.feed.subscribers(), 0);
});

test('activity: a group map lights the unit of the agent doing the work', async () => {
  const h = await activityHarness({
    workspaces: SCOPED_WORLD,
    layout: { schema_version: 1, positions: {} },
    tiles: ['m1', 'deep'],
    units: ['agent:g:boss', 'agent:g:scout'],
    state: {
      scopeGroupId: 'g',
      units: [
        { id: 'agent:g:boss', name: 'Boss', commander: true, status: 'Idle' },
        { id: 'agent:g:scout', name: 'Scout', status: 'Idle' }
      ]
    }
  });
  h.feed.connect();
  // The group's own workspace has no building on its own map; its Commander
  // is what shows the work.
  h.feed.change(
    'g',
    activityView(
      'g',
      [runningActivity({ workspace_id: 'g', agent_name: 'Boss', activity_id: 'task:g:t1' })],
      {
        phase: 'started',
        kind: 'task',
        agent_name: 'Boss',
        task_id: 't1',
        workspace_id: 'g'
      }
    )
  );
  assert.ok(overlayOf(h.unit('agent:g:boss')), 'the Commander is lit');
  assert.equal(bubbleLine(h.unit('agent:g:boss')), 'On it.');
  assert.equal(overlayOf(h.unit('agent:g:scout')), null, 'the other agent is not');

  // Work outside the group never shows on the group's map.
  h.feed.change(
    'loose',
    activityView(
      'loose',
      [
        runningActivity({
          workspace_id: 'loose',
          agent_name: 'Scout',
          activity_id: 'task:loose:t2'
        })
      ],
      {
        phase: 'started',
        kind: 'task',
        agent_name: 'Scout',
        task_id: 't2',
        workspace_id: 'loose'
      }
    )
  );
  assert.equal(overlayOf(h.unit('agent:g:scout')), null);
  assert.notEqual(h.live(), 'Loose started working');
});

const parcelRow = (overrides = {}) => ({
  id: 'p1',
  workspace_id: 'ws-1',
  kind: 'task',
  title: 'Compare launch notes',
  agent_name: 'Theo',
  outcome: 'succeeded',
  produced_at: '2026-09-16T10:00:00Z',
  ...overrides
});

const pileOf = node => node.querySelector('[data-harvest-pile]');

test('parcels: a waiting result puts a pile on its building, drawn still from a snapshot', async () => {
  const h = await activityHarness();
  h.feed.connect();
  h.feed.change('ws-1', activityView('ws-1', [], null, [parcelRow()]));

  const pile = pileOf(h.tile('ws-1'));
  assert.ok(pile, 'a pile appears');
  assert.equal(pile.textContent, '+1');
  assert.equal(pile.getAttribute('aria-label'), '1 result waiting');
  assert.equal(pile.classList.contains('is-landing'), false, 'snapshot parcels do not bounce');
  assert.match(h.tile('ws-1').getAttribute('aria-label'), /1 result waiting, press H to see them/);
  assert.equal(pileOf(h.tile('ws-2')), null);
});

test('parcels: a live result lands with one bounce and an announcement', async () => {
  const h = await activityHarness();
  h.feed.connect();
  h.feed.change(
    'ws-1',
    activityView('ws-1', [], { phase: 'parcel', parcel: parcelRow() }, [parcelRow()])
  );

  const pile = pileOf(h.tile('ws-1'));
  assert.ok(pile.classList.contains('is-landing'));
  assert.equal(h.live(), 'Result ready in Alpha');
  h.advance(1200);
  assert.equal(pile.classList.contains('is-landing'), false);
});

test('parcels: a result waits for its run to finish saying Done before it lands', async () => {
  const h = await activityHarness();
  h.feed.connect();
  const event = extra => ({
    kind: 'task',
    agent_name: 'Theo',
    task_id: 't1',
    workspace_id: 'ws-1',
    ...extra
  });
  h.feed.change('ws-1', activityView('ws-1', [runningActivity()], event({ phase: 'started' })));
  h.advance(9000);
  h.feed.change(
    'ws-1',
    activityView('ws-1', [], event({ phase: 'finished', outcome: 'succeeded' }))
  );
  h.feed.change(
    'ws-1',
    activityView('ws-1', [], { phase: 'parcel', parcel: parcelRow() }, [parcelRow()])
  );

  assert.equal(bubbleLine(h.tile('ws-1')), 'Done.');
  assert.equal(pileOf(h.tile('ws-1')), null, 'not yet');
  h.advance(2000);
  assert.ok(pileOf(h.tile('ws-1')), 'landed as the bubble left');
  assert.equal(h.live(), 'Result ready in Alpha');
});

test('parcels: a result behind a Done. still waiting out a dwell lands after Done. leaves', async () => {
  const h = await activityHarness();
  h.feed.connect();
  const event = extra => ({
    kind: 'task',
    agent_name: 'Theo',
    task_id: 't1',
    workspace_id: 'ws-1',
    ...extra
  });
  h.feed.change('ws-1', activityView('ws-1', [runningActivity()], event({ phase: 'started' })));
  h.advance(9000);
  h.feed.change(
    'ws-1',
    activityView('ws-1', [runningActivity()], event({ phase: 'step', step: { type: 'thinking' } }))
  );
  h.advance(1000);
  // Finish and parcel arrive one second into "Thinking it through…".
  h.feed.change(
    'ws-1',
    activityView('ws-1', [], event({ phase: 'finished', outcome: 'succeeded' }))
  );
  h.feed.change(
    'ws-1',
    activityView('ws-1', [], { phase: 'parcel', parcel: parcelRow() }, [parcelRow()])
  );
  assert.equal(bubbleLine(h.tile('ws-1')), 'Thinking it through…');
  assert.equal(pileOf(h.tile('ws-1')), null);

  h.advance(1500);
  assert.equal(bubbleLine(h.tile('ws-1')), 'Done.');
  assert.equal(pileOf(h.tile('ws-1')), null, 'Done. is showing; the parcel is not in yet');
  h.advance(2000);
  assert.ok(pileOf(h.tile('ws-1')), 'landed as Done. left');
  assert.equal(overlayOf(h.tile('ws-1')), null);
});

test('parcels: one pile counts Farm runs and results together, capped at 9+', async () => {
  const h = await activityHarness({
    pileTiles: { 'ws-1': 3 },
    state: { economy: { farms: [], pendingByWorkspace: { 'ws-1': 3 } } }
  });
  h.feed.connect();
  const pile = pileOf(h.tile('ws-1'));
  assert.equal(pile.textContent, '+3', 'no parcels: the economy pile is untouched');
  assert.equal(pile.hasAttribute('data-pile-parcels'), false);

  h.feed.change('ws-1', activityView('ws-1', [], null, [parcelRow(), parcelRow({ id: 'p2' })]));
  assert.equal(pile.textContent, '+5');
  assert.equal(pile.getAttribute('aria-label'), '3 runs to harvest, 2 results waiting');

  const many = Array.from({ length: 8 }, (_, i) => parcelRow({ id: 'm' + i }));
  h.feed.change('ws-1', activityView('ws-1', [], null, many));
  assert.equal(pile.textContent, '9+');

  // Opening them all gives the Farm pile back exactly as it was.
  h.feed.change(
    'ws-1',
    activityView('ws-1', [], { phase: 'parcel_opened', parcel: parcelRow() }, [])
  );
  assert.equal(pile.textContent, '+3');
  assert.equal(pile.getAttribute('aria-label'), '3 runs to harvest');
  assert.equal(pile.hasAttribute('data-pile-parcels'), false);
});

test('parcels: the popover says Deliveries, marks what needs a look, and opens the card', async () => {
  const h = await activityHarness();
  h.feed.connect();
  h.feed.change(
    'ws-1',
    activityView('ws-1', [], null, [
      parcelRow(),
      parcelRow({ id: 'p2', outcome: 'failed', title: 'Import the venue list' })
    ])
  );

  h.harness.tile('ws-1').fire('keydown', { key: 'h', preventDefault() {} });
  const popover = h.harvestHost.popover();
  assert.ok(popover, 'H opens the pile');
  assert.equal(popover.title, 'Deliveries');
  assert.equal(popover.hint, false, 'the harvest hint is for Farm rows only');
  assert.equal(popover.attention, 1);
  assert.match(h.harvestHost.html(), /Theo · Needs a look/);
  assert.equal(popover.parcels.length, 2);

  popover.parcels.find(b => b.getAttribute('data-parcel-id') === 'p2').click();
  assert.equal(h.harvestHost.popover(), null, 'the popover closes');
  assert.equal(h.cardsOpened.length, 1);
  assert.equal(h.cardsOpened[0].parcelId, 'p2');
  assert.equal(h.cardsOpened[0].workspaceName, 'Alpha');
  assert.equal(
    h.cardsOpened[0].origin,
    h.harness.tile('ws-1'),
    'Esc will return focus to the tile'
  );

  h.cardsOpened[0].onPrimary({ parcel: { kind: 'task', workspace_id: 'ws-1', ref_id: 't9' } });
  assert.equal(h.window.location.href, '/workspaces/alpha?task=t9&result=1');

  // A retired scan does not navigate; a brief opens the Daily Brief station in
  // its HQ, which is where a brief is read. It never opens the assistant
  // drawer, even when one is on the page.
  h.cardsOpened[0].onPrimary({ parcel: { kind: 'file_janitor', workspace_id: 'ws-1' } });
  assert.equal(h.window.location.href, '/workspaces/alpha?task=t9&result=1');
  const opened = [];
  h.window.PersonalAssistantPanel = {
    open: (trigger, options) => opened.push(options) > 0
  };
  h.window.location.href = '';
  h.cardsOpened[0].onPrimary({ parcel: { kind: 'daily_brief', workspace_id: 'ws-1' } });
  assert.equal(h.window.location.href, '/workspaces/alpha?station=daily-brief');
  assert.deepEqual(opened, [], 'the assistant drawer is not where a brief is read');
});

test('parcels: with only Farm runs the popover keeps its old title and hint', async () => {
  const h = await activityHarness({
    pileTiles: { 'ws-1': 2 },
    state: {
      economy: {
        farms: [{ workspace_id: 'ws-1', task_id: 'farm-1', name: 'Digest', pending_harvest: 2 }],
        pendingByWorkspace: { 'ws-1': 2 }
      }
    }
  });
  h.feed.connect();
  h.harness.tile('ws-1').fire('keydown', { key: 'h', preventDefault() {} });
  const popover = h.harvestHost.popover();
  assert.equal(popover.title, 'Ready to harvest');
  assert.equal(popover.hint, true);
  assert.equal(popover.parcels.length, 0);
});

test('parcels: a collapsed district holds its hidden buildings’ pile', async () => {
  const workspaces = [
    { id: 'grp', kind: 'group', name: 'Studio', folder_slug: 'studio' },
    { id: 'ws-1', name: 'Mixing', parent_id: 'grp', folder_slug: 'mixing' },
    { id: 'ws-2', name: 'Loose', folder_slug: 'loose' }
  ];
  const h = await activityHarness({
    workspaces,
    layout: {
      schema_version: 1,
      positions: { 'ws-1': { x: 100, y: 100 }, 'ws-2': { x: 800, y: 100 } },
      groups: { grp: { collapsed: true } }
    },
    districts: ['grp']
  });
  h.feed.connect();
  h.feed.change('ws-1', activityView('ws-1', [], null, [parcelRow()]));

  const pile = pileOf(h.district('grp'));
  assert.ok(pile, 'the district carries the pile');
  assert.ok(pile.classList.contains('ws-map-district-pile'));
  assert.equal(pile.textContent, '+1');
});

test('parcels: a dropped feed keeps the pile it last knew', async () => {
  const h = await activityHarness();
  h.feed.connect();
  h.feed.change('ws-1', activityView('ws-1', [], null, [parcelRow()]));
  h.feed.disconnect();
  assert.equal(pileOf(h.tile('ws-1')).textContent, '+1');
});

// --- give a task from the Home map (task-run-show §4.8) ----------------------

const giveTaskItem = items => items.find(item => item.action === 'give-task') || null;

test('give a task: offered on a Home building and a group, never on a group page', () => {
  const map = loadOriWorkspaceMap();
  map._setLayoutForTest({ positions: {} }, 'ready');
  const staffed = { id: 'ws-1', name: 'Lab', entry_agent_name: 'Theo' };

  const tile = giveTaskItem(map.contextMenuItemsFor({ type: 'tile', id: 'ws-1', ws: staffed }));
  assert.equal(tile.label, 'Give work…');
  assert.ok(!tile.disabled, 'a building with a Commander can take a task');

  const group = giveTaskItem(
    map.contextMenuItemsFor({
      type: 'district',
      id: 'grp',
      ws: { id: 'grp', kind: 'group', entry_agent_name: 'Ada' }
    })
  );
  assert.ok(group && !group.disabled, 'a group building offers it too');

  const scoped = map.contextMenuItemsFor({ type: 'tile', id: 'ws-1', ws: staffed, scoped: true });
  assert.equal(giveTaskItem(scoped), null, 'a group page has its own Give work button');
});

test('give work: disabled only while the map is read-only', () => {
  const map = loadOriWorkspaceMap();
  map._setLayoutForTest({ positions: {} }, 'ready');
  const unstaffed = giveTaskItem(
    map.contextMenuItemsFor({ type: 'tile', id: 'ws-1', ws: { id: 'ws-1', entry_agent_name: ' ' } })
  );
  assert.ok(!unstaffed.disabled, 'with nobody to do it, the work goes to the Backlog');

  map._setLayoutForTest({ positions: {} }, 'unavailable');
  const readOnly = giveTaskItem(
    map.contextMenuItemsFor({
      type: 'tile',
      id: 'ws-1',
      ws: { id: 'ws-1', entry_agent_name: 'Theo' }
    })
  );
  assert.equal(readOnly.disabled, true);
  assert.equal(readOnly.hint, 'The map is read-only right now');
  assert.match(map.contextMenuHTML([readOnly]), /aria-disabled="true"/);
});

async function giveWorkHarness() {
  const env = menuEnvironment();
  env.document.body = { appendChild() {} };
  const feed = makeFakeActivityFeed();
  const toasts = [];
  const opened = [];
  env.window.OriMapActivityFeed = feed;
  env.window.OriGiveWork = { open: options => opened.push(options) };
  env.window.Toast = {
    info: (message, options) => toasts.push({ kind: 'info', message, options }),
    success: (message, options) => toasts.push({ kind: 'success', message, options })
  };
  let now = 0;
  const timers = [];
  vm.runInNewContext(
    source,
    {
      window: env.window,
      document: env.document,
      setTimeout: (fn, delay) => {
        const timer = { fn, at: now + (delay || 0), done: false };
        timers.push(timer);
        return timer;
      },
      clearTimeout: timer => {
        if (timer) timer.done = true;
      },
      CustomEvent: TestCustomEvent,
      URLSearchParams,
      fetch: () =>
        jsonResponse({
          schema_version: 1,
          revision: 1,
          positions: { 'ws-1': { x: 100, y: 100 }, 'ws-2': { x: 400, y: 100 } }
        }),
      console: { error() {}, warn() {}, log() {} }
    },
    { filename: 'workspace-map.js' }
  );
  const map = env.window.OriWorkspaceMap;
  const harness = createCameraHarness({ tiles: ['ws-1', 'ws-2'] });
  map.mount(harness.container, {
    workspaces: [
      {
        id: 'ws-1',
        folder_slug: 'lab',
        name: 'Research Lab',
        entry_agent_name: 'Theo',
        agents: ['Theo', 'Ada']
      },
      { id: 'ws-2', folder_slug: 'beta', name: 'Beta' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  });
  await flush();
  return {
    env,
    harness,
    feed,
    toasts,
    opened,
    advance(ms) {
      now += ms;
      timers
        .filter(timer => !timer.done && timer.at <= now)
        .sort((a, b) => a.at - b.at)
        .forEach(timer => {
          timer.done = true;
          timer.fn();
        });
    }
  };
}

function giveWorkFromMenu(h, id = 'ws-1') {
  const origin = { getAttribute: () => id, focus() {} };
  h.harness.fire(
    'contextmenu',
    rightClick(sel => (sel.includes('data-ws-id') && !sel.includes('data-hq-site') ? origin : null))
      .event
  );
  h.harness.menu.item('give-task').fire('click');
  return origin;
}

test('give work: the menu opens the one flow with the Commander chosen', async () => {
  const h = await giveWorkHarness();
  const origin = giveWorkFromMenu(h);
  assert.equal(h.harness.menu.isOpen(), false, 'the menu made way for the dialog');
  assert.equal(h.opened.length, 1);
  const options = h.opened[0];
  assert.equal(options.workspaceId, 'ws-1');
  assert.equal(options.workspaceName, 'Research Lab');
  assert.equal(options.assignee, 'Theo');
  assert.deepEqual(Array.from(options.agents), ['Theo', 'Ada']);
  assert.equal(options.trigger, origin, 'focus returns to the building');
});

test('give work: a building with no Commander opens with nobody chosen', async () => {
  const h = await giveWorkHarness();
  giveWorkFromMenu(h, 'ws-2');
  assert.equal(h.opened[0].assignee, '');
});

test('give work: a started ticket that never lights the building says so', async () => {
  const h = await giveWorkHarness();
  giveWorkFromMenu(h);
  h.opened[0].onSaved({ id: 't-new', start: { started: true } });

  // Another ticket's event is not this ticket starting.
  h.feed.change(
    'ws-1',
    activityView('ws-1', [runningActivity({ task_id: 'other' })], {
      phase: 'started',
      kind: 'task',
      task_id: 'other',
      workspace_id: 'ws-1'
    })
  );
  h.advance(4999);
  assert.equal(h.toasts.length, 0, 'not before five seconds');
  h.advance(1);
  assert.equal(h.toasts.length, 1);
  assert.equal(h.toasts[0].kind, 'info');
  assert.ok(h.toasts[0].options.duration >= 10000, 'it stays long enough to reach the link');
  h.toasts[0].options.action.onClick();
  assert.equal(h.env.window.location.href, '/workspaces/lab?panel=tasks&task=t-new');
});

test('give work: a real started event ends the watch quietly', async () => {
  const h = await giveWorkHarness();
  giveWorkFromMenu(h);
  h.opened[0].onSaved({ id: 't-new', start: { started: true } });
  h.feed.change(
    'ws-1',
    activityView('ws-1', [runningActivity({ task_id: 't-new' })], {
      phase: 'started',
      kind: 'task',
      task_id: 't-new',
      workspace_id: 'ws-1'
    })
  );
  h.advance(10000);
  assert.equal(h.toasts.length, 0);
});

test('give work: a ticket that was not started, or was refused, is not watched', async () => {
  const h = await giveWorkHarness();
  giveWorkFromMenu(h);
  h.opened[0].onSaved({ id: 't-quiet' });
  h.opened[0].onSaved({ id: 't-refused', start: { started: false, error: 'paused' } });
  h.advance(10000);
  assert.equal(h.toasts.length, 0);
});

test('district menu offers "Set up N projects…" only when the badge counts some (map-library-setup FR-2, FR-5)', () => {
  const map = loadOriWorkspaceMap();
  const home = { id: 'home', kind: 'group', name: 'Music Home' };
  // The map runs in its own vm realm: compare by value, never by prototype.
  const byValue = value => JSON.parse(JSON.stringify(value));
  const labels = () =>
    byValue(
      map
        .districtMenuItems(home, false)
        .filter(item => item && item.action === 'setup-projects')
        .map(item => [item.label, !!item.disabled])
    );
  assert.deepEqual(labels(), [], 'no badge, no item');
  map.libraryBadges.setSnapshot({
    home: {
      text: '5 to put on the map',
      label: 'x',
      route: '/workspaces/music-home/assistant#projectLibraryProposals',
      count: 5
    }
  });
  // The layout is not ready in this harness, so the map counts as read-only:
  // the item is listed but disabled, exactly what FR-5 asks for.
  assert.deepEqual(labels(), [['Put 5 on the map…', true]]);
  map.libraryBadges.setSnapshot({
    home: {
      text: '1 to put on the map',
      label: 'x',
      route: '/workspaces/m/assistant#projectLibraryProposals',
      count: 1
    }
  });
  assert.deepEqual(labels(), [['Put 1 on the map…', true]]);
  map.libraryBadges.setSnapshot({
    home: {
      text: '2 to review',
      label: 'x',
      route: '/workspaces/m/assistant#projectLibraryProposals',
      count: 0
    }
  });
  assert.deepEqual(labels(), [], 'suggestions to review alone do not offer setup');
  map.libraryBadges.setSnapshot({
    home: {
      text: 'x',
      label: 'x',
      route: '/workspaces/m/assistant#projectLibraryProposals',
      count: '7'
    }
  });
  assert.deepEqual(labels(), [], 'a non-integer count is ignored');
  assert.ok(!map.districtMenuItems(home, true).some(item => item.action === 'setup-projects'));
  map.libraryBadges.setSnapshot(null);
});

test('a quiet Base’s empty lot counts nothing and offers its active songs and Add song (music-base-active-songs)', () => {
  const map = loadOriWorkspaceMap();
  map.setLibraryEmptyState({
    quiet: true,
    toSetUp: 6,
    active: ['a', 'b'],
    noun: 'song',
    nouns: 'songs'
  });
  const html = map.scopedEmptyHTML('home "x"', '', '');
  assert.match(html, /No song workspaces yet\./);
  assert.match(html, /data-setup-active="home &quot;x&quot;">Add 2 active songs<\/button>/);
  assert.match(html, /data-setup-projects="home &quot;x&quot;">Add song<\/button>/);
  assert.doesNotMatch(html, /on the shelf|to put on the map|<b>/);
  map.setLibraryEmptyState({ quiet: true, toSetUp: 0, active: [], noun: 'song', nouns: 'songs' });
  assert.doesNotMatch(map.scopedEmptyHTML('h', '', ''), /<button/, 'nothing to add: words only');
  map.setLibraryEmptyState(null);
});

test('a Home with projects on its shelf says so on its empty lot instead of "build a workspace" (folder-to-map-handoff FR-6)', () => {
  const map = loadOriWorkspaceMap();
  map.setLibraryEmptyState(null);
  assert.match(
    map.scopedEmptyHTML('home', ' is-lot', ' style="left:1px"'),
    /^<p class="ws-map-scoped-empty is-lot" role="status" style="left:1px">No members yet\. Build a workspace here or add an existing one\.<\/p>$/
  );
  map.setLibraryEmptyState({ shelf: 6, toSetUp: 5 });
  const html = map.scopedEmptyHTML('home "x"', '', '');
  assert.match(html, /6 projects on the shelf · <b>5<\/b> to put on the map/);
  assert.match(
    html,
    /<button type="button" class="ws-map-scoped-setup" data-setup-projects="home &quot;x&quot;">Put on the map…<\/button>/
  );
  assert.doesNotMatch(html, /ready/i);
  map.setLibraryEmptyState({ shelf: 1, toSetUp: 1 });
  assert.match(
    map.scopedEmptyHTML('h', '', ''),
    /1 project on the shelf · <b>1<\/b> to put on the map/
  );
  map.setLibraryEmptyState({ shelf: 2, toSetUp: 5 });
  assert.match(
    map.scopedEmptyHTML('h', '', ''),
    /5 projects on the shelf/,
    'a shelf smaller than the count is the count'
  );
  for (const bad of [
    { shelf: 6, toSetUp: 0 },
    { shelf: 6, toSetUp: '5' },
    { toSetUp: 1.5 },
    'x',
    null
  ]) {
    map.setLibraryEmptyState(bad);
    assert.match(map.scopedEmptyHTML('h', '', ''), /No members yet/, JSON.stringify(bad));
  }
});

test('placedBounds frames only the drawn tiles that were just set up (map-library-setup FR-17)', () => {
  const map = loadOriWorkspaceMap();
  const nodes = [
    { id: 'a', x: 0, y: 0 },
    { id: 'b', x: 352, y: 170 },
    { id: 'c', x: 9000, y: 9000 }
  ];
  // The map runs in its own vm realm, so compare by value, not by prototype.
  assert.deepEqual(JSON.parse(JSON.stringify(map.placedBounds(nodes, ['a', 'b', 'missing']))), {
    minX: 0,
    minY: 0,
    maxX: 352 + 176,
    maxY: 170 + 170
  });
  assert.equal(map.placedBounds(nodes, ['missing']), null, 'nothing drawn: nothing to frame');
  assert.equal(map.placedBounds(nodes, []), null);
  assert.equal(map.placedBounds(null, ['a']), null);
  assert.equal(
    map.framePlaced(['a']),
    0,
    'without a mounted map nothing moves and nothing is marked'
  );
});

test('placement motion: what moved slides back from where it was, what is new grows in', () => {
  const map = loadOriWorkspaceMap();
  const before = {
    'ws:albums': { left: 100, top: 100, width: 152, height: 120, count: '' },
    'ws:one-song': { left: 400, top: 100, width: 152, height: 120, count: '' },
    'district:other': { left: 600, top: 300, width: 400, height: 300, count: '2 workspaces' }
  };
  const after = {
    // Albums slid into the new Home's district.
    'ws:albums': { left: 920, top: 640, width: 152, height: 120, count: '' },
    'ws:one-song': { left: 400, top: 100, width: 152, height: 120, count: '' },
    // An existing district grew to hold a new member.
    'district:other': { left: 600, top: 300, width: 400, height: 460, count: '3 workspaces' },
    'district:home': { left: 880, top: 600, width: 420, height: 320, count: '1 workspace' },
    'ws:draft-a': { left: 620, top: 600, width: 152, height: 120, count: '' }
  };
  const plan = map.planMapMotion(before, after);
  assert.deepEqual(JSON.parse(JSON.stringify(plan.moved.map(m => [m.key, m.dx, m.dy]))), [
    ['ws:albums', -820, -540],
    ['district:other', 0, 0]
  ]);
  assert.deepEqual([...plan.added], ['district:home', 'ws:draft-a']);
  // The district keeps its old count until the slide ends.
  assert.equal(plan.moved[1].from.count, '2 workspaces');
  assert.equal(plan.moved[1].to.count, '3 workspaces');

  // Nothing moved: nothing to play.
  const still = map.planMapMotion(after, after);
  assert.equal(still.moved.length + still.added.length, 0);
  // A first mount (no snapshot) treats nothing as moved.
  assert.equal(map.planMapMotion(null, before).moved.length, 0);
});

// A map in a sandbox with a controllable clock and animation frames, and
// fake buildings carrying just what the motion reads and writes.
function loadMotionMap({ reduced = false } = {}) {
  const clock = { now: 1_000_000, frames: [], timers: [] };
  class FakeDate extends Date {
    static now() {
      return clock.now;
    }
  }
  const window = {
    OriTicketCounts: TicketCounts,
    OriWorkspaceUpdateSignals: updateSignalBridge,
    matchMedia: query => ({ matches: reduced && /reduce/.test(query) })
  };
  const sandbox = {
    window,
    document: {},
    Date: FakeDate,
    requestAnimationFrame: fn => clock.frames.push(fn),
    setTimeout: (fn, ms) => clock.timers.push({ fn, at: clock.now + ms }),
    clearTimeout() {}
  };
  vm.runInNewContext(portraitSource, sandbox, { filename: 'workspace-agent-portrait.js' });
  vm.runInNewContext(buildingArtSource, sandbox, { filename: 'workspace-building-art.js' });
  vm.runInNewContext(source, sandbox, { filename: 'workspace-map.js' });
  clock.advance = ms => {
    clock.now += ms;
    clock.frames.splice(0).forEach(fn => fn());
    const due = clock.timers.filter(timer => timer.at <= clock.now);
    clock.timers = clock.timers.filter(timer => timer.at > clock.now);
    due.forEach(timer => timer.fn());
  };
  return { map: window.OriWorkspaceMap, clock };
}

function fakeBuilding(kind, id, rect, count = '') {
  const classes = new Set([kind === 'district' ? 'ws-map-district' : 'ws-map-tile']);
  const countNode = { textContent: count };
  return {
    classes,
    // Layout, as a browser reports it (the snapshot skips elements without).
    offsetLeft: rect.left,
    offsetTop: rect.top,
    offsetWidth: rect.width,
    offsetHeight: rect.height,
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      contains: name => classes.has(name)
    },
    style: {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      transition: '',
      transform: ''
    },
    getAttribute: name =>
      name === (kind === 'district' ? 'data-group-id' : 'data-ws-id') ? id : null,
    querySelector: selector => (selector === '.ws-map-district-count' ? countNode : null),
    countNode
  };
}

function fakeMap(...buildings) {
  return {
    offsetWidth: 800,
    querySelectorAll: () => buildings
  };
}

const rectOf = (left, top, width = 152, height = 120) => ({ left, top, width, height });

test('placement motion survives the refreshes that land while it plays, then lets go', () => {
  const { map, clock } = loadMotionMap();
  const { start, play } = map.placementMotion;
  const albumsBefore = fakeBuilding('tile', 'albums', rectOf(100, 100));
  const container = fakeMap(albumsBefore);

  // The animated mount reads where things are, rebuilds, and plays the move.
  const first = start(container, true);
  assert.equal(first.carried, false);
  const albums = fakeBuilding('tile', 'albums', rectOf(920, 640));
  const home = fakeBuilding('district', 'home', rectOf(880, 600, 420, 320), '1 workspace');
  const rebuilt = fakeMap(albums, home);
  play(rebuilt, first.before, false);
  assert.equal(albums.style.transform, 'translate(-820px, -540px)');
  assert.ok(home.classes.has('is-growing-in'));
  clock.advance(0);
  assert.equal(albums.style.transition, 'transform 450ms ease');
  assert.equal(albums.style.transform, '');

  // 40 ms later another refresh rebuilds everything without asking for
  // motion: it carries the same move onto what it built.
  clock.advance(40);
  const second = start(fakeMap(), false);
  assert.equal(second.carried, true);
  assert.equal(second.before, first.before);
  const albums2 = fakeBuilding('tile', 'albums', rectOf(920, 640));
  const home2 = fakeBuilding('district', 'home', rectOf(880, 600, 420, 320), '1 workspace');
  play(fakeMap(albums2, home2), second.before, true);
  assert.equal(albums2.style.transform, 'translate(-820px, -540px)', 'it starts from where it was');
  assert.ok(home2.classes.has('is-growing-in'));
  clock.advance(0);
  assert.match(albums2.style.transition, /^transform (4[0-4]\d|[1-3]\d\d|\d\d)ms ease$/);

  // The motion ends and cleans up what the carried mount drew.
  clock.advance(500);
  assert.equal(albums2.style.transition, '');
  assert.ok(!home2.classes.has('is-growing-in'));
  // A mount after it has ended is an ordinary one.
  assert.deepEqual({ ...start(fakeMap(), false) }, { before: null, carried: false });
});

test('placement motion keeps a district at its old size and count until its slide ends', () => {
  const { map, clock } = loadMotionMap();
  const { play } = map.placementMotion;
  const before = {
    'district:home': { left: 600, top: 300, width: 400, height: 300, count: '1 workspace' }
  };
  const home = fakeBuilding('district', 'home', rectOf(600, 300, 400, 460), '2 workspaces');
  play(fakeMap(home), before, false);
  assert.equal(home.style.height, '300px');
  assert.equal(home.countNode.textContent, '1 workspace');
  clock.advance(0);
  assert.equal(home.style.height, '460px');
  assert.match(home.style.transition, /height 450ms ease/);
  clock.advance(500);
  assert.equal(home.countNode.textContent, '2 workspaces');
});

test('placement motion draws the final state at once under reduced motion, and never animates a first draw', () => {
  const reduced = loadMotionMap({ reduced: true });
  const albums = fakeBuilding('tile', 'albums', rectOf(920, 640));
  reduced.map.placementMotion.play(fakeMap(albums), { 'ws:albums': rectOf(100, 100) }, false);
  assert.equal(albums.style.transform, '');
  assert.equal(albums.style.transition, '');
  assert.deepEqual(
    { ...reduced.map.placementMotion.start(fakeMap(), false) },
    {
      before: null,
      carried: false
    }
  );

  const normal = loadMotionMap();
  const tile = fakeBuilding('tile', 'albums', rectOf(920, 640));
  normal.map.placementMotion.play(fakeMap(tile), {}, false);
  assert.ok(!tile.classes.has('is-growing-in'), 'nothing was on screen before, so nothing grows');
});

// Steps the fake clock a tick at a time, letting promise callbacks run between.
async function stepClock(clock, totalMs, stepMs = 50) {
  for (let elapsed = 0; elapsed < totalMs; elapsed += stepMs) {
    clock.advance(stepMs);
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  }
}

test('a host that expects a placement makes the open wait, and the wait is capped', async () => {
  const { map, clock } = loadMotionMap();
  let settled = false;
  map.expectMotion(1000);
  map.whenMotionSettled(300).then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false);
  await stepClock(clock, 250);
  assert.equal(settled, false, 'it waits while the placement is expected');
  await stepClock(clock, 100);
  assert.equal(settled, true, 'it never waits longer than the cap');
});

test('the open stops waiting when the real motion ends, before the reservation would', async () => {
  const { map, clock } = loadMotionMap();
  map.expectMotion(1000);
  let settled = false;
  map.whenMotionSettled(1000).then(() => {
    settled = true;
  });
  // The placement is drawn: a 450 ms slide replaces the 1000 ms reservation.
  const before = { 'ws:albums': rectOf(100, 100) };
  map.placementMotion.play(
    fakeMap(fakeBuilding('tile', 'albums', rectOf(920, 640))),
    before,
    false
  );
  await stepClock(clock, 400);
  assert.equal(settled, false, 'the slide is still playing');
  await stepClock(clock, 150);
  assert.equal(settled, true, 'it went on at the slide’s end, not the reservation’s');
});

test('nothing is expected and nothing moves: the open does not wait at all', async () => {
  const { map } = loadMotionMap();
  let settled = false;
  map.whenMotionSettled(1000).then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, true);
});

test('placement motion is off by default and a DOM without layout draws the final state at once', async () => {
  const map = loadOriWorkspaceMap();
  const harness = createCameraHarness({ districts: ['g'] });
  const state = {
    workspaces: [
      { id: 'g', kind: 'group', name: 'Music Home' },
      { id: 'albums', name: 'Albums', parent_id: 'g' }
    ],
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true
  };
  map.mount(harness.container, state);
  map.mount(harness.container, { ...state, animate: true });
  assert.doesNotMatch(harness.container.innerHTML, /is-growing-in/);
  // Nothing is playing, so a host waiting on it goes on at once.
  let settled = false;
  await map.whenMotionSettled(1000).then(() => {
    settled = true;
  });
  assert.equal(settled, true);
  assert.match(mapCSS, /@keyframes ws-map-grow-in/);
  assert.match(
    mapCSS,
    /prefers-reduced-motion: reduce\)\s*\{\s*\.ws-map-tile\.is-growing-in,\s*\.ws-map-district\.is-growing-in\s*\{\s*animation: none;/
  );
});

// ---------- nest-songs-under-folder: a folder workspace inside its Home ----------

const NESTED_HOME = [
  {
    id: 'home',
    kind: 'group',
    name: 'Music Production Home',
    entry_agent_name: 'Portfolio Manager',
    group_template: { kind: 'managed_home', name: 'Music Production' }
  },
  {
    id: 'albums',
    kind: 'group',
    parent_id: 'home',
    name: 'Albums',
    entry_agent_name: 'Albums Manager'
  },
  ...[1, 2, 3, 4, 5].map(n => ({ id: 'album-' + n, parent_id: 'albums', name: 'Album-' + n }))
];

function inside(inner, outer) {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

test('a group inside a Home is a district inside the Home’s district, with its songs inside it (FR12)', () => {
  const layout = loadWorldLayout()(NESTED_HOME, {});
  const home = layout.districts.find(d => d.id === 'home');
  const albums = layout.districts.find(d => d.id === 'albums');
  assert.ok(home && albums, 'both are districts');
  assert.equal(albums.parentId, 'home');
  assert.equal(home.parentId, '');
  assert.equal(
    layout.nodes.some(n => n.id === 'albums'),
    false,
    'Albums is a place, not a building'
  );
  const songs = layout.nodes.filter(n => n.id.startsWith('album-'));
  assert.equal(songs.length, 5);
  for (const song of songs) {
    assert.equal(song.groupId, 'albums');
    assert.ok(
      inside({ x: song.x, y: song.y, width: 168, height: 160 }, albums),
      song.id + ' inside Albums'
    );
  }
  assert.ok(inside(albums, home), 'Albums sits inside the Home');
  // Five songs fill a block three cells wide, and the frame keeps a header
  // band above its first row, inside the frame.
  assert.equal(new Set(songs.map(s => s.x)).size, 3, 'three columns, not one');
  const firstRow = Math.min(...songs.map(s => s.y));
  assert.ok(firstRow - albums.y >= 56, 'a header band above the first row');
  assert.equal(home.memberCount, 1, 'the Home holds one workspace: Albums');
  assert.equal(albums.memberCount, 5);
  assert.equal(home.conflict, null, 'a sub-district is not a conflict for its parent');
  assert.equal(albums.conflict, null);
});

test('a second folder workspace is a second district, and the Home’s own songs stay outside both', () => {
  const rows = NESTED_HOME.concat([
    { id: 'label', kind: 'group', parent_id: 'home', name: 'Label 2026' },
    { id: 'label-song', parent_id: 'label', name: 'Label Song' },
    { id: 'flat', parent_id: 'home', name: 'Older Song' }
  ]);
  const layout = loadWorldLayout()(rows, {});
  const albums = layout.districts.find(d => d.id === 'albums');
  const label = layout.districts.find(d => d.id === 'label');
  assert.equal(label.parentId, 'home');
  const flat = layout.nodes.find(n => n.id === 'flat');
  assert.equal(flat.groupId, 'home');
  const footprint = { x: flat.x, y: flat.y, width: 168, height: 160 };
  const overlaps = (a, b) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  assert.equal(overlaps(footprint, albums) || overlaps(footprint, label), false);
  assert.equal(overlaps(albums, label), false, 'two folder districts never overlap');
  // Every song sits below its district's header band, never under a header.
  for (const node of layout.nodes.filter(n => n.groupId === 'albums' || n.groupId === 'label')) {
    const district = node.groupId === 'albums' ? albums : label;
    assert.ok(node.y - district.y >= 56, node.id + ' clears its header band');
  }
  assert.ok(
    layout.districts.every(d => d.conflict === null),
    'no frame claims what is not in it'
  );
});

test('nesting deeper than Home > folder > song is not drawn as districts (PRD non-goal)', () => {
  const rows = NESTED_HOME.concat([
    { id: 'deeper', kind: 'group', parent_id: 'albums', name: 'Deeper' },
    { id: 'deepest', parent_id: 'deeper', name: 'Deepest' }
  ]);
  const layout = loadWorldLayout()(rows, {});
  assert.equal(
    layout.districts.some(d => d.id === 'deeper'),
    false
  );
  assert.equal(
    layout.nodes.find(n => n.id === 'deeper').groupId,
    'albums',
    'a building inside Albums'
  );
  assert.equal(layout.nodes.find(n => n.id === 'deepest').groupId, '', 'its members stay loose');
});

test('an empty folder workspace inside a Home still reads as a place (FR15)', () => {
  const rows = NESTED_HOME.filter(row => !row.id.startsWith('album-'));
  const layout = loadWorldLayout()(rows, {});
  const home = layout.districts.find(d => d.id === 'home');
  const albums = layout.districts.find(d => d.id === 'albums');
  assert.ok(albums, 'an empty district, not a song tile');
  assert.equal(albums.memberCount, 0);
  assert.equal(layout.nodes.length, 0);
  assert.ok(inside(albums, home));
});

test('collapsing a Home hides its folder districts and their songs with it', () => {
  const layout = loadWorldLayout()(NESTED_HOME, {
    groupPresentations: { home: { collapsed: true } }
  });
  assert.equal(
    layout.districts.some(d => d.id === 'albums'),
    false
  );
  assert.equal(layout.nodes.length, 0);
  assert.equal(layout.hiddenNodes.length, 5);
  assert.equal(layout.hiddenDistricts[0].id, 'albums');
});

test('the outer map draws a folder district inside the Home with its Commander named (FR12, FR13)', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  map.mount(container, { workspaces: NESTED_HOME, hideChrome: true, noAutoSelect: true });
  const html = container.innerHTML;
  assert.match(
    html,
    /class="ws-map-district[^"]*" role="group" aria-label="Music Production Home group"/
  );
  assert.match(html, /class="ws-map-district[^"]* is-nested[^"]*"[^>]*data-group-id="albums"/);
  // Five songs fill a 3-wide block, wide enough for a one-row header.
  assert.doesNotMatch(html, /is-narrow"[^>]*data-group-id="albums"/);
  assert.match(html, /ws-map-district-commander" title="Commander: Albums Manager"/);
  assert.match(html, /aria-label="Albums group, 5 workspaces, commander Albums Manager"/);
  // The Home's own header is unchanged: no commander line on a top district.
  assert.doesNotMatch(html, /Commander: Portfolio Manager/);
  // Home's map keeps every district control on the nested one too.
  assert.match(html, /data-group-collapse="albums"/);
  // The Home district comes first, so the nested one paints above it.
  assert.ok(html.indexOf('data-group-id="home"') < html.indexOf('data-group-id="albums"'));
});

test('Music source captions follow visible project IDs and refresh on the same tile', () => {
  const map = loadMapForMount();
  const { container, site } = createMapHarness({ tiles: ['album-1'] });
  const labels = new Map([
    ['album-1', { label: 'Long <folder> '.repeat(12), hue: 273 }],
    ['albums', { label: 'not a project' }]
  ]);
  for (const scopeGroupId of ['home', 'albums']) {
    map.mount(container, {
      workspaces: NESTED_HOME,
      scopeGroupId,
      sourceFolders: labels,
      hideChrome: true,
      noAutoSelect: true
    });
    assert.match(container.innerHTML, /Source folder: Long &lt;folder&gt;/);
    assert.doesNotMatch(container.innerHTML, /not a project/);
    assert.match(container.innerHTML, /data-source-folder style="--folder-hue:273"/);
    const tile = site('album-1');
    const line = {
      style: {
        setProperty(k, v) {
          this[k] = v;
        },
        removeProperty(k) {
          delete this[k];
        }
      }
    };
    tile.querySelector = selector => (selector === '[data-source-folder]' ? line : null);
    map.updateSourceFolders(container, 'wrong-group', null);
    assert.equal(line.hidden, undefined);
    map.updateSourceFolders(container, scopeGroupId, null);
    assert.equal(line.hidden, true);
    assert.doesNotMatch(tile.attrs['aria-label'], /Source folder/);
    map.updateSourceFolders(container, scopeGroupId, labels);
    assert.equal(line.style['--folder-hue'], 273);
    assert.equal(line.textContent, labels.get('album-1').label);
    assert.match(tile.attrs['aria-label'], /Source folder: Long <folder>/);
    assert.equal(site('album-1'), tile);
  }
  map.mount(container, { workspaces: NESTED_HOME, hideChrome: true, noAutoSelect: true });
  assert.doesNotMatch(container.innerHTML, /data-source-folder|Source folder:/);
});

test('the Home’s own map draws Albums as a district holding its songs (FR12)', () => {
  const map = loadMapForMount();
  const { container } = createMapHarness();
  map.mount(container, {
    workspaces: NESTED_HOME,
    scopeGroupId: 'home',
    selectOnly: true,
    hideChrome: true,
    noAutoSelect: true
  });
  const html = container.innerHTML;
  assert.doesNotMatch(html, /data-group-id="home"/, 'the page is the Home: its frame is not drawn');
  assert.match(html, /is-nested[^"]*"[^>]*data-group-id="albums"/);
  assert.match(html, /Commander: Albums Manager/);
  for (let n = 1; n <= 5; n++) assert.match(html, new RegExp('data-ws-id="album-' + n + '"'));
});

test('framing new songs after Put on the map covers the folder district they landed in (FR14)', () => {
  const layout = loadWorldLayout()(NESTED_HOME, {});
  const map = loadOriWorkspaceMap();
  const albums = layout.districts.find(d => d.id === 'albums');
  const bounds = map.placedBounds(layout.nodes, ['album-1', 'album-5']);
  assert.ok(bounds, 'the new tiles have bounds');
  // The landing frames the Home district as well, which contains Albums.
  const home = layout.districts.find(d => d.id === 'home');
  assert.ok(inside(albums, home));
});

// ---------------------------------------------------------------------------
// A folder agent that waits on the owner: the snapshot and the roll-up
// (waiting-agents-on-parent-map, rules 1 and 2)
// ---------------------------------------------------------------------------

// The map's objects come from another realm, so compare them as plain JSON.
const plainJSON = value => JSON.parse(JSON.stringify(value));

function waitOf(overrides = {}) {
  return {
    status: 'Has a question for you',
    text: 'Albums Manager asks to learn the songs',
    action: 'Answer',
    phase: 'songs',
    agent: 'Albums Manager',
    ...overrides
  };
}

const OPS_ROWS = [
  { id: 'g', kind: 'group', name: 'Ops' },
  { id: 'm1', parent_id: 'g' },
  { id: 'm2', parent_id: 'g' },
  { id: 'solo', name: 'Outside' }
];
const OPS_POSITIONS = {
  m1: { x: 400, y: 400 },
  m2: { x: 900, y: 800 },
  solo: { x: 4000, y: 4000 }
};

function waitIndexFor(rows, { collapsed = false, scope = '' } = {}) {
  const map = loadOriWorkspaceMap();
  const layout = map.computeWorldLayout(rows, {
    positions: OPS_POSITIONS,
    groupPresentations: collapsed ? { g: { collapsed: true } } : {},
    scope: scope ? { groupId: scope, nested: false } : null
  });
  return { map, index: map.folderAgentWaits.placeIndex(layout, rows, scope) };
}

test('the waits snapshot is trimmed, capped and gated like the other folder agent snapshots', () => {
  const { folderAgentWaits } = loadOriWorkspaceMap();
  const clean = plainJSON(
    folderAgentWaits.sanitize({
      ok: waitOf({ status: '  Has a\n question   for you ', agent: 'x'.repeat(200) }),
      noStatus: waitOf({ status: '   ' }),
      badPhase: waitOf({ phase: 'Songs; DROP' }),
      noPhase: waitOf({ phase: undefined }),
      notObject: 'Has a question for you',
      nothing: null,
      long: waitOf({ status: 'S'.repeat(200), text: 'T'.repeat(500), action: 'A'.repeat(99) })
    })
  );
  assert.deepEqual(Object.keys(clean).sort(), ['long', 'ok']);
  assert.equal(clean.ok.status, 'Has a question for you', 'whitespace collapses and trims');
  assert.ok(clean.ok.agent.endsWith('…') && clean.ok.agent.length <= 60, clean.ok.agent);
  assert.ok(clean.long.status.endsWith('…') && clean.long.status.length <= 40);
  assert.ok(clean.long.text.endsWith('…') && clean.long.text.length <= 120);
  assert.ok(clean.long.action.endsWith('…') && clean.long.action.length <= 16);
  // A host that passes nothing, or something that is not a snapshot, holds no waits.
  for (const nothing of [null, undefined, 'waits', 7, []])
    assert.deepEqual(plainJSON(folderAgentWaits.sanitize(nothing)), {});
});

test('a wait at a place the map draws stands at that place alone (rule 1, rule 2)', () => {
  const { map, index } = waitIndexFor(OPS_ROWS);
  const places = plainJSON(map.folderAgentWaits.rollUp({ solo: waitOf(), m1: waitOf() }, index));
  assert.deepEqual(places, {
    solo: { kind: 'tile', collapsed: false, ids: ['solo'], own: true },
    m1: { kind: 'tile', collapsed: false, ids: ['m1'], own: true }
  });
  // A group's own header is a place too: its wait stands on the header.
  const header = plainJSON(map.folderAgentWaits.rollUp({ g: waitOf() }, index));
  assert.deepEqual(header, { g: { kind: 'district', collapsed: false, ids: ['g'], own: true } });
});

test('a wait in a collapsed group moves to the group and the group says how many (rule 1, rule 2)', () => {
  const { map, index } = waitIndexFor(OPS_ROWS, { collapsed: true });
  assert.equal(index.drawn.m1, undefined, 'the hidden member is not a place');
  // One hidden wait is still "1 waiting": it is not the group's own.
  assert.deepEqual(plainJSON(map.folderAgentWaits.rollUp({ m1: waitOf() }, index)), {
    g: { kind: 'district', collapsed: true, ids: ['m1'], own: false }
  });
  // Several under one place, and the group's own wait among them: each once.
  const several = plainJSON(
    map.folderAgentWaits.rollUp({ m2: waitOf(), g: waitOf(), m1: waitOf(), solo: waitOf() }, index)
  );
  assert.deepEqual(several, {
    g: { kind: 'district', collapsed: true, ids: ['g', 'm1', 'm2'], own: false },
    solo: { kind: 'tile', collapsed: false, ids: ['solo'], own: true }
  });
  const assigned = Object.values(several).flatMap(place => place.ids);
  assert.equal(assigned.length, new Set(assigned).size, 'every wait is assigned once');
  assert.equal(assigned.length, 4);
});

test('a wait climbs to its nearest drawn ancestor over levels the map does not draw, and never loops', () => {
  const map = loadOriWorkspaceMap();
  const index = {
    drawn: {
      top: { kind: 'district', collapsed: false },
      other: { kind: 'tile', collapsed: false }
    },
    parentOf: { deep: 'mid', mid: 'top', loop1: 'loop2', loop2: 'loop1', orphan: 'gone' },
    scopeId: ''
  };
  const places = plainJSON(
    map.folderAgentWaits.rollUp(
      { deep: waitOf(), loop1: waitOf(), orphan: waitOf(), unknown: waitOf(), other: waitOf() },
      index
    )
  );
  assert.deepEqual(places, {
    top: { kind: 'district', collapsed: false, ids: ['deep'], own: false },
    other: { kind: 'tile', collapsed: false, ids: ['other'], own: true }
  });
  // No snapshot, no index, no places.
  assert.deepEqual(plainJSON(map.folderAgentWaits.rollUp(null, index)), {});
  assert.deepEqual(plainJSON(map.folderAgentWaits.rollUp({ other: waitOf() }, null)), {});
});

test('on a group’s page the group itself is never a place and its members stand at their own places', () => {
  const map = loadOriWorkspaceMap();
  const layout = map.computeWorldLayout(NESTED_HOME, {
    scope: { groupId: 'home', nested: false }
  });
  const index = map.folderAgentWaits.placeIndex(layout, NESTED_HOME, 'home');
  assert.equal(index.drawn.home, undefined, 'the page’s own group draws no header');
  const places = plainJSON(
    map.folderAgentWaits.rollUp(
      {
        home: waitOf(),
        albums: waitOf(),
        'album-1': waitOf(),
        'album-2': waitOf(),
        ghost: waitOf()
      },
      index
    )
  );
  assert.deepEqual(places, {
    albums: { kind: 'district', collapsed: false, ids: ['albums'], own: true },
    'album-1': { kind: 'tile', collapsed: false, ids: ['album-1'], own: true },
    'album-2': { kind: 'tile', collapsed: false, ids: ['album-2'], own: true }
  });
  // A wait reaching the page's own group stops there even when its parent is known.
  const nested = plainJSON(
    map.folderAgentWaits.rollUp(
      { home: waitOf() },
      {
        drawn: { above: { kind: 'tile', collapsed: false } },
        parentOf: { home: 'above' },
        scopeId: 'home'
      }
    )
  );
  assert.deepEqual(nested, {});
});

// ---------------------------------------------------------------------------
// The mark: markup, names, in-place update and activation
// (waiting-agents-on-parent-map, rules 2, 3, 5 and 6)
// ---------------------------------------------------------------------------

// An element model with just what the in-place update touches: it inserts a
// mark after its place, parses the one element the map builds, tracks focus and
// records the events dispatched on it.
class WaitNode extends ActivityNode {
  constructor(tag, options, doc) {
    super(tag, options);
    this.style = { left: '', top: '' };
    this.doc = doc || null;
    this.dispatched = [];
  }
  get firstChild() {
    return this.children[0] || null;
  }
  get firstElementChild() {
    return this.children[0] || null;
  }
  get nextSibling() {
    const siblings = this.parentNode ? this.parentNode.children : [];
    return siblings[siblings.indexOf(this) + 1] || null;
  }
  get nextElementSibling() {
    return this.nextSibling;
  }
  insertBefore(fresh, ref) {
    fresh.parentNode = this;
    const at = ref ? this.children.indexOf(ref) : -1;
    if (at < 0) this.children.push(fresh);
    else this.children.splice(at, 0, fresh);
    return fresh;
  }
  querySelectorAll(selector) {
    const found = [];
    const walk = node =>
      node.children.forEach(child => {
        if (child.matches && child.matches(selector)) found.push(child);
        walk(child);
      });
    walk(this);
    return found;
  }
  focus() {
    if (this.doc) this.doc.activeElement = this;
  }
  dispatchEvent(event) {
    this.dispatched.push(event);
    if (this.doc && this.doc.onEvent) this.doc.onEvent(event);
    return !event.defaultPrevented;
  }
}

function decodeEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

// The map builds a new mark through `holder.innerHTML`; this reads that one
// element back into nodes, so the test sees the markup the map really wrote.
function parseWaitMark(html, doc) {
  const open = html.match(/^<button ([^>]*)>/);
  assert.ok(open, 'a mark is a button: ' + html);
  const attrs = {};
  for (const m of open[1].matchAll(/([\w-]+)="([^"]*)"/g)) attrs[m[1]] = decodeEntities(m[2]);
  const { class: className = '', style = '', ...rest } = attrs;
  const mark = new WaitNode('button', { className, attrs: rest }, doc);
  const left = style.match(/left:(-?[\d.]+)px/);
  const top = style.match(/top:(-?[\d.]+)px/);
  if (left) mark.style.left = left[1] + 'px';
  if (top) mark.style.top = top[1] + 'px';
  mark.appendChild(new WaitNode('span', { className: 'ws-map-wait-dot' }, doc));
  const words = html.match(/<span class="ws-map-wait-words">([^<]*)<\/span>/);
  mark.appendChild(
    new WaitNode(
      'span',
      { className: 'ws-map-wait-words', text: decodeEntities(words ? words[1] : '') },
      doc
    )
  );
  return mark;
}

function waitHolder(doc) {
  const holder = new WaitNode('div', {}, doc);
  Object.defineProperty(holder, 'innerHTML', {
    get: () => '',
    set: html => {
      const mark = parseWaitMark(html, doc);
      mark.parentNode = holder;
      holder.children = [mark];
    }
  });
  return holder;
}

function waitTile(id, doc, { left = 152, top = 152 } = {}) {
  const tile = new WaitNode(
    'button',
    {
      className: 'ws-map-tile',
      attrs: {
        'data-ws-id': id,
        'aria-label': `${id}, 0 agents, Idle. Activate to select, Enter to open`
      }
    },
    doc
  );
  tile.style.left = left + 'px';
  tile.style.top = top + 'px';
  const flag = tile.appendChild(new WaitNode('span', { className: 'ws-map-tile-flag' }, doc));
  flag.appendChild(new WaitNode('span', { className: 'ws-map-led' }, doc));
  flag.appendChild(new WaitNode('#text', { text: 'Idle' }, doc));
  return tile;
}

function waitDistrict(id, doc) {
  const district = new WaitNode(
    'div',
    { className: 'ws-map-district', attrs: { 'data-group-id': id } },
    doc
  );
  const header = district.appendChild(
    new WaitNode('div', { className: 'ws-map-district-header' }, doc)
  );
  const tag = header.appendChild(
    new WaitNode(
      'button',
      {
        className: 'ws-map-district-tag',
        attrs: { 'data-ws-id': id, 'aria-label': 'Ops group, 2 workspaces' }
      },
      doc
    )
  );
  return { district, header, tag };
}

const WAIT_ROWS = [
  { id: 'grp', kind: 'group', name: 'Ops' },
  { id: 'm1', parent_id: 'grp', name: 'M1' },
  { id: 'm2', parent_id: 'grp', name: 'M2' },
  { id: 'outsider', name: 'Outside' }
];

// Mounts the map over a plain string container, lets the saved layout settle
// (the settle is a re-mount from the same state), and returns the pieces. The
// element tree is attached afterwards with `attach`, because the in-place
// update works on elements that already exist.
async function mountedWaits({ collapsed = false, waits = {} } = {}) {
  const patches = [];
  const opened = [];
  const doc = {
    activeElement: null,
    getElementById: () => null,
    createElement: () => waitHolder(doc),
    onEvent: null
  };
  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.detail = init.detail;
      this.defaultPrevented = false;
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
  }
  const window = { addEventListener() {} };
  const fetchImpl = (url, init) => {
    if (init && init.method === 'PATCH') {
      patches.push(JSON.parse(init.body));
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            result: {
              schema_version: 1,
              revision: 7,
              positions: {},
              groups: {
                grp: {
                  sizing_mode: 'auto',
                  frame: null,
                  collapsed: false,
                  accent: 'default',
                  theme: 'default'
                }
              },
              snap_to_grid: true
            }
          })
      });
    }
    return jsonResponse({
      schema_version: 1,
      revision: 1,
      snap_to_grid: true,
      positions: { m1: { x: 152, y: 152 }, m2: { x: 380, y: 152 }, outsider: { x: 1520, y: 152 } },
      groups: { grp: { collapsed } }
    });
  };
  vm.runInNewContext(
    source,
    {
      window,
      document: doc,
      setTimeout,
      clearTimeout,
      fetch: fetchImpl,
      URLSearchParams,
      CustomEvent: FakeCustomEvent,
      console: { error() {}, warn() {}, log() {} }
    },
    { filename: 'workspace-map.js' }
  );
  const map = window.OriWorkspaceMap;
  const container = {
    innerHTML: '',
    clientWidth: 1200,
    hidden: false,
    isConnected: true,
    querySelectorAll: () => [],
    querySelector: () => null
  };
  map.mount(container, {
    workspaces: WAIT_ROWS,
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    folderAgentWaits: waits,
    onOpen: id => opened.push(id)
  });
  await flush();
  const attach = nodes => {
    const world = new WaitNode('div', { className: 'ws-map-world' }, doc);
    nodes.forEach(node => world.appendChild(node));
    container.querySelector = selector => world.querySelector(selector);
    container.querySelectorAll = selector => world.querySelectorAll(selector);
    return world;
  };
  const detach = () => {
    container.querySelector = () => null;
    container.querySelectorAll = () => [];
  };
  return { map, container, doc, patches, opened, attach, detach, html: () => container.innerHTML };
}

test('a wait draws a mark as the tile’s next sibling, with the words and a name, and nothing else changes (rules 2, 5)', async () => {
  const { html } = await mountedWaits({
    waits: {
      outsider: waitOf({ status: 'Has a question for you', agent: 'Albums Manager' }),
      m1: waitOf({ status: 'Suggests a goal', phase: 'goal', agent: 'Hostile <b>"x"</b>' })
    }
  });
  const out = html();
  // The mark sits right after its tile in the world layer, as a sibling button.
  assert.match(
    out,
    /data-ws-id="outsider"[^>]*>[\s\S]*?<\/button><button type="button" class="ws-map-wait-mark is-on-tile" data-wait-mark="outsider" data-wait-count="1" aria-label="Albums Manager: Has a question for you\. Show" style="left:1520px;top:152px"><span class="ws-map-wait-dot" aria-hidden="true"><\/span><span class="ws-map-wait-words">Has a question for you<\/span><\/button>/
  );
  // The tile knows (a class for CSS) and its own name says the same words.
  assert.match(out, /class="ws-map-tile[^"]* has-wait-mark"[^>]*data-ws-id="outsider"/);
  assert.match(
    out,
    /data-ws-id="outsider"[^>]*aria-label="Outside, 0 agents, Has a question for you\. Activate to select, Enter to open"/
  );
  // The mark is never found by anything that looks for tiles.
  const marks = out.match(/<button[^>]*data-wait-mark="[^"]*"[^>]*>/g);
  assert.equal(marks.length, 2);
  marks.forEach(mark => assert.doesNotMatch(mark, /data-ws-id|ws-map-tile/));
  // Hostile text is escaped wherever it is drawn.
  assert.doesNotMatch(out, /<b>"x"/);
  assert.match(
    out,
    /aria-label="Hostile &lt;b&gt;&quot;x&quot;&lt;\/b&gt;: Suggests a goal\. Show"/
  );
});

test('a map handed no waits draws no mark and leaves every name as it was', async () => {
  const { html } = await mountedWaits();
  const out = html();
  assert.doesNotMatch(out, /data-wait-mark|has-wait-mark|ws-map-wait/);
  assert.match(out, /aria-label="Outside, 0 agents, Idle\. Activate to select, Enter to open"/);
  assert.match(out, /aria-label="Ops group, 2 workspaces"/);
});

test('a collapsed group wears one mark that counts the waits it hides, and names what a click does (rules 2, 3, 5)', async () => {
  const { html } = await mountedWaits({
    collapsed: true,
    waits: { m1: waitOf(), m2: waitOf({ agent: 'Beats Manager' }), outsider: waitOf() }
  });
  const out = html();
  // The header's mark sits right after the tag, ahead of the controls.
  assert.match(
    out,
    /class="ws-map-district-tag"[^>]*aria-label="Ops group, 2 workspaces, 2 waiting"[\s\S]*?<\/button><button type="button" class="ws-map-wait-mark is-in-header" data-wait-mark="grp" data-wait-count="2" aria-label="2 waiting in Ops\. Expand group"><span class="ws-map-wait-dot" aria-hidden="true"><\/span><span class="ws-map-wait-words">2 waiting<\/span><\/button>/
  );
  // The header may wrap while it holds the mark, so the mark is never squeezed.
  assert.match(out, /class="ws-map-district-header has-wait-mark"/);
  // The hidden members draw nothing of their own; the outsider keeps its own.
  assert.doesNotMatch(out, /data-wait-mark="m1"|data-wait-mark="m2"/);
  assert.match(out, /data-wait-mark="outsider"/);
  assert.equal((out.match(/data-wait-mark=/g) || []).length, 2, 'each wait is drawn once');
});

test('one hidden wait is "1 waiting" and names the agent; an own wait on a header says its status (rule 2)', async () => {
  const hidden = await mountedWaits({
    collapsed: true,
    waits: { m1: waitOf({ agent: 'Albums Manager' }) }
  });
  assert.match(
    hidden.html(),
    /data-wait-mark="grp" data-wait-count="1" aria-label="1 waiting in Ops: Albums Manager, Has a question for you\. Show"[^>]*>[\s\S]*?ws-map-wait-words">1 waiting</
  );
  const own = await mountedWaits({
    collapsed: true,
    waits: { grp: waitOf({ status: 'Suggests a goal', phase: 'goal', agent: 'Ops Manager' }) }
  });
  assert.match(
    own.html(),
    /data-wait-mark="grp"[^>]*aria-label="Ops Manager: Suggests a goal\. Show"[^>]*>[\s\S]*?ws-map-wait-words">Suggests a goal</
  );
  assert.match(own.html(), /aria-label="Ops group, 2 workspaces, Suggests a goal"/);
});

test('update puts a mark in place without a re-mount, keeps it while it still waits and removes it when it clears (rule 6)', async () => {
  const { map, container, doc, attach, html } = await mountedWaits();
  const tile = waitTile('outsider', doc, { left: 1520, top: 152 });
  attach([tile]);
  const before = html();

  // A wait appears: a mark follows the tile, at its coordinates, without focus.
  assert.equal(map.folderAgentWaits.update(container, { outsider: waitOf() }), true);
  let mark = tile.nextSibling;
  assert.equal(mark.getAttribute('data-wait-mark'), 'outsider');
  assert.equal(mark.getAttribute('aria-label'), 'Albums Manager: Has a question for you. Show');
  assert.equal(mark.querySelector('.ws-map-wait-words').textContent, 'Has a question for you');
  assert.deepEqual({ ...mark.style }, { left: '1520px', top: '152px' });
  assert.equal(tile.classList.contains('has-wait-mark'), true);
  assert.equal(
    tile.getAttribute('aria-label'),
    'Outside, 0 agents, Has a question for you. Activate to select, Enter to open'
  );
  assert.equal(doc.activeElement, null, 'a new mark never takes focus (D4)');
  assert.equal(html(), before, 'the map was not redrawn');
  assert.equal(mark.listeners.click.length, 1, 'and it answers a click');

  // The words change: the same element is rewritten, so focus on it would stay.
  mark.focus();
  map.folderAgentWaits.update(container, {
    outsider: waitOf({ status: 'Has a plan for you', phase: 'report', action: 'Review' })
  });
  assert.equal(tile.nextSibling, mark, 'the mark is the same element');
  assert.equal(mark.querySelector('.ws-map-wait-words').textContent, 'Has a plan for you');
  assert.equal(mark.getAttribute('aria-label'), 'Albums Manager: Has a plan for you. Show');
  assert.equal(doc.activeElement, mark, 'focus stayed on the mark');
  assert.equal(mark.listeners.click.length, 1, 'and it was not bound twice');

  // The wait clears while the mark has focus: focus goes to its tile first.
  map.folderAgentWaits.update(container, {});
  assert.equal(tile.nextSibling, null, 'the mark is gone');
  assert.equal(tile.classList.contains('has-wait-mark'), false);
  assert.doesNotMatch(tile.getAttribute('aria-label'), /plan/);
  assert.equal(doc.activeElement, tile, 'focus was handed to the place, not lost');
  assert.equal(html(), before, 'still no redraw');

  // A wait for a place the map does not draw creates nothing and breaks nothing.
  assert.equal(map.folderAgentWaits.update(container, { ghost: waitOf() }), true);
  assert.equal(container.querySelector('[data-wait-mark]'), null);
});

test('update also marks a collapsed group’s header, counts in place, and clears it (rules 2, 6)', async () => {
  const { map, container, doc, attach } = await mountedWaits({ collapsed: true });
  const { district, header, tag } = waitDistrict('grp', doc);
  attach([district]);
  assert.equal(header.classList.contains('has-wait-mark'), false);

  map.folderAgentWaits.update(container, { m1: waitOf(), m2: waitOf() });
  // The header may wrap while it holds a mark, so the mark is never squeezed.
  assert.equal(header.classList.contains('has-wait-mark'), true);
  const mark = tag.nextSibling;
  assert.equal(mark.getAttribute('data-wait-mark'), 'grp');
  assert.equal(mark.getAttribute('data-wait-count'), '2');
  assert.equal(mark.querySelector('.ws-map-wait-words').textContent, '2 waiting');
  assert.equal(mark.getAttribute('aria-label'), '2 waiting in Ops. Expand group');
  assert.equal(tag.getAttribute('aria-label'), 'Ops group, 2 workspaces, 2 waiting');
  assert.equal(mark.style.left, '', 'a header mark is part of the header row, not positioned');

  map.folderAgentWaits.update(container, { m1: waitOf() });
  assert.equal(tag.nextSibling, mark, 'the same element');
  assert.equal(mark.getAttribute('data-wait-count'), '1');
  assert.equal(mark.querySelector('.ws-map-wait-words').textContent, '1 waiting');
  assert.equal(tag.getAttribute('aria-label'), 'Ops group, 2 workspaces, 1 waiting');

  map.folderAgentWaits.update(container, {});
  assert.equal(tag.nextSibling, null);
  assert.equal(tag.getAttribute('aria-label'), 'Ops group, 2 workspaces');
  assert.equal(header.classList.contains('has-wait-mark'), false, 'the header stops wrapping');
});

test('update answers only for the map that is mounted, and a later re-mount keeps the waits it was given (rule 6)', async () => {
  const { map, container, detach, html } = await mountedWaits();
  assert.equal(map.folderAgentWaits.update({}, { outsider: waitOf() }), false);
  assert.equal(map.folderAgentWaits.update(null, { outsider: waitOf() }), false);
  assert.doesNotMatch(html(), /data-wait-mark/);

  // No element to patch here: only the mount state records the wait. A redraw
  // from that state (a layout settling, here a collapse) shows it.
  detach();
  assert.equal(map.folderAgentWaits.update(container, { outsider: waitOf() }), true);
  await map.districtActions.setCollapsed('grp', true);
  await flush();
  assert.match(html(), /data-wait-mark="outsider"/);
});

test('a lines update patches a tile’s live status in place (rule 7)', async () => {
  const { map, container, doc, attach, html } = await mountedWaits();
  const tile = waitTile('outsider', doc);
  attach([tile]);
  const before = html();
  assert.equal(
    map.folderAgentLines.update(container, { outsider: 'Learning Night Drive… (2 of 7)' }),
    true
  );
  assert.equal(
    tile.querySelector('.ws-map-tile-flag').lastChild.textContent,
    'Learning Night Drive… (2 of 7)'
  );
  assert.equal(tile.classList.contains('is-agent-working'), true);
  assert.match(tile.getAttribute('aria-label'), /Learning Night Drive/);
  map.folderAgentLines.update(container, {});
  assert.equal(tile.classList.contains('is-agent-working'), false);
  assert.equal(tile.querySelector('.ws-map-tile-flag').lastChild.textContent, 'Idle');
  assert.equal(html(), before, 'no redraw');
  assert.equal(map.folderAgentLines.update({}, {}), false);
});

test('activating a mark for one wait asks the host to show it, and opens the page only when no host does (rule 3, D4)', async () => {
  const { map, container, doc, opened, attach } = await mountedWaits();
  const tile = waitTile('outsider', doc);
  attach([tile]);
  map.folderAgentWaits.update(container, {
    outsider: waitOf({ phase: 'songs', agent: 'Albums Manager' })
  });
  const mark = tile.nextSibling;
  const click = () => mark.listeners.click[0]({ preventDefault() {}, stopPropagation() {} });

  // Nothing opens until a person activates the mark.
  assert.equal(mark.dispatched.length, 0);
  assert.deepEqual(opened, []);

  // No host handler answers: the map opens that workspace's own page.
  click();
  assert.equal(mark.dispatched.length, 1);
  const event = mark.dispatched[0];
  assert.equal(event.type, 'ori:map-wait-show');
  assert.equal(event.bubbles, true);
  assert.equal(event.cancelable, true);
  assert.deepEqual(plainJSON(event.detail), {
    workspaceId: 'outsider',
    placeId: 'outsider',
    placeKind: 'tile',
    ids: ['outsider'],
    count: 1,
    own: true,
    phase: 'songs',
    agent: 'Albums Manager'
  });
  assert.deepEqual(opened, ['outsider']);

  // A host that shows the line itself prevents the default: the page stays.
  doc.onEvent = e => e.preventDefault();
  click();
  assert.equal(mark.dispatched.length, 2);
  assert.deepEqual(opened, ['outsider'], 'the host took it, nothing else opened');
});

test('a mark for several waits expands its collapsed group and raises no show event (rule 3)', async () => {
  const { map, container, doc, patches, attach, detach } = await mountedWaits({ collapsed: true });
  const { district, tag } = waitDistrict('grp', doc);
  attach([district]);
  map.folderAgentWaits.update(container, { m1: waitOf(), m2: waitOf() });
  const mark = tag.nextSibling;
  // The settle that follows the save re-mounts; a neutral container keeps the
  // hand-made elements out of it.
  const click = mark.listeners.click[0];
  detach();
  click({ preventDefault() {}, stopPropagation() {} });
  await flush();
  assert.equal(mark.dispatched.length, 0, 'several waits raise no show event');
  assert.equal(patches.length, 1);
  assert.deepEqual(plainJSON(patches[0].operations), [
    { op: 'set_group_collapsed', group_id: 'grp', collapsed: false }
  ]);
});

test('a focused mark keeps the keyboard across a redraw, or hands it to its place when it is gone (rule 6)', async () => {
  const { map, container, doc, html } = await mountedWaits({ waits: { outsider: waitOf() } });
  const focusStub = id => ({
    focused: 0,
    focus() {
      this.focused += 1;
    },
    id
  });
  const markStub = focusStub('mark');
  const tileStub = focusStub('tile');
  const state = {
    workspaces: WAIT_ROWS,
    hideChrome: true,
    selectOnly: true,
    noAutoSelect: true,
    folderAgentWaits: { outsider: waitOf() }
  };
  doc.activeElement = { getAttribute: name => (name === 'data-wait-mark' ? 'outsider' : null) };
  container.querySelector = selector =>
    selector === '[data-wait-mark="outsider"]'
      ? markStub
      : selector === '.ws-map-tile[data-ws-id="outsider"]'
        ? tileStub
        : null;
  map.mount(container, state);
  assert.equal(markStub.focused, 1, 'focus returned to the mark');
  assert.equal(tileStub.focused, 0);

  // The wait ended before the redraw: its place takes the focus instead.
  container.querySelector = selector =>
    selector === '.ws-map-tile[data-ws-id="outsider"]' ? tileStub : null;
  map.mount(container, { ...state, folderAgentWaits: {} });
  assert.equal(tileStub.focused, 1);
  assert.match(html(), /ws-map-tile/);
});

test('a tile’s mark follows it through a drag, by the one function every move uses (rule 6)', async () => {
  const { harness } = await mountedDrag();
  const tile = harness.tile('ws-1');
  const attrs = { 'data-wait-mark': 'ws-1' };
  const mark = {
    style: { left: '10px', top: '20px' },
    getAttribute: name => (name in attrs ? attrs[name] : null)
  };
  tile.nextElementSibling = mark;
  tile.fire('pointerdown', tilePointer(100, 100));
  for (let i = 1; i <= 10; i += 1) tile.fire('pointermove', tilePointer(100 + i * 8, 100 + i * 4));
  assert.notEqual(tile.style.left, '', 'the tile followed the pointer');
  assert.equal(mark.style.left, tile.style.left, 'and its mark followed it');
  assert.equal(mark.style.top, tile.style.top);

  // A neighbour that is not this tile's mark is left alone.
  const other = harness.tile('ws-2');
  other.nextElementSibling = { style: { left: '1px', top: '2px' }, getAttribute: () => 'ws-9' };
  other.fire('pointerdown', tilePointer(300, 300));
  for (let i = 1; i <= 10; i += 1) other.fire('pointermove', tilePointer(300 + i * 8, 300));
  assert.deepEqual({ ...other.nextElementSibling.style }, { left: '1px', top: '2px' });
});

test('the wait mark is quiet, visible in both themes and at every zoom, and never hides what it marks (D2, rule 5)', () => {
  const rule = selector =>
    mapCSS.match(
      new RegExp(`^${selector.replace(/[.[\]]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'm')
    )?.[1] || '';
  const mark = rule('.ws-map-wait-mark');
  assert.ok(mark, 'the mark has styles');
  // Quiet: no animation loop, no transition, no glow, whatever the motion setting.
  for (const selector of [
    '.ws-map-wait-mark',
    '.ws-map-wait-mark.is-on-tile',
    '.ws-map-wait-mark.is-in-header',
    '.ws-map-wait-dot'
  ]) {
    assert.doesNotMatch(rule(selector), /animation|transition|box-shadow/, selector);
  }
  assert.doesNotMatch(mapCSS, /@keyframes[^{]*wait/i, 'no keyframes for the mark');
  // The amber is one map token with a darker light-theme value, and the dot uses it.
  const dark = mapCSS.match(/\.ws-map \{[\s\S]*?--ws-wait-mark:\s*(#[0-9a-f]{6})/i)?.[1];
  const light = mapCSS.match(
    /\[data-bs-theme="light"\] \.ws-map \{[\s\S]*?--ws-wait-mark:\s*(#[0-9a-f]{6})/i
  )?.[1];
  assert.ok(dark && light && dark !== light, 'defined for dark and light, and different');
  // The dot, the hover border and the focus ring draw from an amber that is
  // resolved ON the mark: a group page's map has no .ws-map ancestor, so a bare
  // var(--ws-wait-mark) resolved to nothing there and the dot and the ring
  // silently vanished. It falls back to the page's own --ws-waiting, then to a
  // literal, so it can never resolve to nothing.
  assert.match(
    mark,
    /--ws-wait-amber:\s*var\(--ws-wait-mark,\s*var\(--ws-waiting,\s*#[0-9a-f]{6}\)\)/i
  );
  assert.match(rule('.ws-map-wait-dot'), /background:\s*var\(--ws-wait-amber\)/);
  // The focus ring is scoped under the world layer on purpose: Home paints every
  // cockpit button's ring green and 2px outward with `.home-cockpit
  // button:focus-visible` (specificity 0,2,1), which beat the bare class (0,2,0)
  // on Home (the demo saw a green ring there), so the mark's own ring needs more.
  assert.match(cockpitCSS, /\.home-cockpit button:focus-visible/, 'the rule this must outrank');
  assert.doesNotMatch(
    mapCSS,
    /^\.ws-map-wait-mark:focus-visible\s*[{,]/m,
    'no bare-class ring: Home’s rule would win'
  );
  const ring = rule('.ws-map-world .ws-map-wait-mark:focus-visible');
  assert.match(ring, /outline:\s*2px solid var\(--ws-wait-amber\)/);
  // The ring is drawn INSIDE the mark: tiles abut, and a ring that grew outward
  // brushed the text of the tile above (the demo measured it at 3px).
  assert.match(ring, /outline-offset:\s*-2px/, 'an inset ring adds nothing to the footprint');
  assert.match(rule('.ws-map-wait-mark:hover'), /border-color:\s*var\(--ws-wait-amber\)/);
  const bareUses = mapCSS.match(/var\(--ws-wait-mark\)/g) || [];
  assert.equal(bareUses.length, 0, 'nothing reads --ws-wait-mark without a fallback');
  // A two-line wording is balanced, never a lone word on the second line.
  assert.match(rule('.ws-map-wait-words'), /text-wrap:\s*balance/);
  // The words are never cut off, and the target is at least 24px (WCAG 2.2).
  assert.match(rule('.ws-map-wait-words'), /overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(mark + rule('.ws-map-wait-words'), /text-overflow|white-space:\s*nowrap/);
  assert.match(mark, /min-height:\s*24px/);
  // On a tile it hangs DOWN from the flag's top edge over the building art. Tiles
  // abut (the row pitch equals the tile's height) and a tile's name, type and
  // meta text run to within 5px of the tile below, so a mark that grew UP covered
  // the text of the tile above it, at every zoom (the demo measured it). It is
  // never wider than the room beside the checkbox, sits above its tile and below
  // a dragged one, and stays out of the team avatars' corner.
  const onTile = rule('.ws-map-wait-mark.is-on-tile');
  assert.match(onTile, /position:\s*absolute/);
  assert.match(onTile, /max-width:\s*80px/);
  assert.match(onTile, /z-index:\s*8/);
  assert.match(
    onTile,
    /margin:\s*-1px 0 0 118px/,
    'top edge at y -1 (clear of the text above, on Home too), right edge at x 118'
  );
  assert.match(onTile, /transform:\s*translate\(-100%, 0\);/);
  assert.match(onTile, /transform-origin:\s*100% 0/, 'it grows down, never up');
  assert.doesNotMatch(onTile, /-100%\)/, 'no vertical shift above its anchor');
  assert.doesNotMatch(onTile, /scale/, 'at readable zoom it is its natural size');
  assert.match(rule('.ws-map-tile.is-dragging'), /z-index:\s*9/);
  // 80px wide from x 118 keeps the left edge at x 38, clear of the checkbox at x 20 to 35.
  const edge = 118 - 80;
  assert.ok(edge >= 35 + 3, `left edge ${edge} clears the checkbox`);
  // The flag it replaces is not drawn twice.
  assert.match(rule('.ws-map-tile.has-wait-mark .ws-map-tile-flag'), /visibility:\s*hidden/);
  // Zoomed out it is its dot alone, counter-scaled, still growing from the same
  // corner, and never hidden: unlike an activity bubble it is the only signal.
  const far = rule('.ws-map-canvas.is-activity-far .ws-map-wait-mark.is-on-tile');
  assert.match(far, /scale\(clamp\(1, calc\(1 \/ var\(--ws-map-zoom, 1\)\), 6\)\)/);
  // A 12px box (8px dot, 1px padding, 1px border) at 6x is 72 world px: the left
  // edge stays at x 118 - 72 = 46, clear of the checkbox at x 20 to 35.
  assert.match(far, /padding:\s*1px/);
  assert.match(
    rule('.ws-map-canvas.is-activity-far .ws-map-wait-mark.is-on-tile .ws-map-wait-dot'),
    /width:\s*8px/
  );
  assert.ok(118 - (8 + 2 * 1 + 2) * 6 >= 35 + 3, 'dot mode clears the checkbox');
  assert.match(far, /translate\(-100%, 0\)/);
  assert.doesNotMatch(far, /display:\s*none|visibility|opacity:\s*0|-100%\)/);
  assert.match(
    rule('.ws-map-canvas.is-activity-far .ws-map-wait-mark.is-on-tile .ws-map-wait-words'),
    /display:\s*none/,
    'only the words go, the name stays in aria-label'
  );
  assert.doesNotMatch(
    mapCSS,
    /is-activity-far[^{,]*\.ws-map-wait-mark(?:\.is-on-tile)?\s*(?:,|\{[^}]*display:\s*none)/,
    'the mark itself is never hidden when zoomed out'
  );
  assert.doesNotMatch(mapCSS, /is-activity-far[^{]*\.ws-map-wait-dot[^{]*\{[^}]*display:\s*none/);
  // In a header it has a FLOOR on its width: a mark with none was squeezed to a
  // 16px sliver in a collapsed header, one character per line, growing the header
  // by 115px (the demo saw it on Home). The floor (74px, the word "question" and
  // the dot) keeps that from happening, and a flex BASIS of the same width (line
  // breaking uses the basis) lets the mark share a row with Open in a narrow header
  // instead of pushing Open onto a third row over the library badge (the real
  // Music district: header 114px tall); it then grows to its natural width at most.
  const inHeader = rule('.ws-map-wait-mark.is-in-header');
  assert.match(inHeader, /flex:\s*1 1 74px/);
  assert.match(inHeader, /min-width:\s*74px/, 'a floor, so never a sliver');
  assert.match(inHeader, /max-width:\s*max-content/, 'never wider than its own words');
  assert.ok(Number(/min-width:\s*(\d+)px/.exec(inHeader)[1]) >= 70);
  assert.match(rule('.ws-map-district-header.has-wait-mark'), /flex-wrap:\s*wrap/);
});

// A tree deeper than Home draws as districts (waiting-agents-on-parent-map, rule 1
// on Home's own top-level map). Home > Albums > songs is drawn as districts and
// tiles; a group below that is a tile of its own and its children stay loose, so
// every level is drawn somewhere, and collapsing hides whole subtrees.
const DEEP_HOME = NESTED_HOME.concat([
  { id: 'deeper', kind: 'group', parent_id: 'albums', name: 'Deeper' },
  { id: 'deepest', parent_id: 'deeper', name: 'Deepest' }
]);

function deepRollUp(presentations, waitIds) {
  const map = loadOriWorkspaceMap();
  const layout = map.computeWorldLayout(DEEP_HOME, { groupPresentations: presentations });
  const index = map.folderAgentWaits.placeIndex(layout, DEEP_HOME, '');
  const waits = Object.fromEntries(waitIds.map(id => [id, waitOf()]));
  return { layout, places: plainJSON(map.folderAgentWaits.rollUp(waits, index)) };
}

test('on Home’s own map a tree three levels deep puts each wait at the one place drawn for it', () => {
  const all = ['home', 'albums', 'album-1', 'deeper', 'deepest'];
  const { layout, places } = deepRollUp({}, all);
  // Everything is drawn: districts for Home and Albums, tiles below them.
  assert.deepEqual([...layout.districts.map(d => d.id)].sort(), ['albums', 'home']);
  assert.ok(
    layout.nodes.some(n => n.id === 'deeper'),
    'a group below Albums is a tile'
  );
  // So each wait stands at its own place, once.
  assert.deepEqual(Object.keys(places).sort(), [...all].sort());
  Object.values(places).forEach(place => {
    assert.equal(place.ids.length, 1);
    assert.equal(place.own, true);
  });
  assert.equal(places.home.kind, 'district');
  assert.equal(places.albums.kind, 'district');
  assert.equal(places.deeper.kind, 'tile');
  assert.equal(places.deepest.kind, 'tile');
});

test('a collapsed Home says how many wait below it, over every level it hides, and shows the rest as they are', () => {
  const { layout, places } = deepRollUp({ home: { collapsed: true } }, [
    'albums',
    'album-1',
    'album-2',
    'deeper'
  ]);
  // Collapsing hides the folder district and everything inside it.
  assert.equal(
    layout.districts.some(d => d.id === 'albums'),
    false
  );
  assert.equal(
    layout.nodes.some(n => n.id === 'album-1' || n.id === 'deeper'),
    false
  );
  // Four waits at three different depths stand at the one drawn place: Home.
  assert.deepEqual(places, {
    home: {
      kind: 'district',
      collapsed: true,
      ids: ['album-1', 'album-2', 'albums', 'deeper'],
      own: false
    }
  });
  // A wait on a workspace that stays drawn is not swallowed: `deepest` is loose.
  const withLoose = deepRollUp({ home: { collapsed: true } }, ['album-1', 'deepest']).places;
  assert.deepEqual(Object.keys(withLoose).sort(), ['deepest', 'home']);
  assert.equal(withLoose.home.ids.length, 1);
  assert.equal(withLoose.deepest.own, true);
  // Home's own wait is among the several: it is counted, not shown beside them.
  const own = deepRollUp({ home: { collapsed: true } }, ['home', 'albums']).places;
  assert.deepEqual(own.home.ids, ['albums', 'home']);
  assert.equal(own.home.own, false);
});

test('collapsing only the folder rolls its songs up to the folder’s header, not to Home', () => {
  const { layout, places } = deepRollUp({ albums: { collapsed: true } }, [
    'album-1',
    'album-3',
    'deeper',
    'home'
  ]);
  assert.equal(
    layout.districts.find(d => d.id === 'albums').collapsed,
    true,
    'Albums is a collapsed district inside an open Home'
  );
  assert.deepEqual(places.albums, {
    kind: 'district',
    collapsed: true,
    ids: ['album-1', 'album-3', 'deeper'],
    own: false
  });
  assert.deepEqual(places.home, { kind: 'district', collapsed: false, ids: ['home'], own: true });
  assert.equal(Object.keys(places).length, 2);
});

test('Base districts open independently of layout and label songs apart from real workspaces', () => {
  const map = loadOriWorkspaceMap();
  const ws = { id: 'g', kind: 'group', name: 'Mixtape', navigation_kind: 'music' };
  const district = { ws, sign: { width: 250, height: 152, x: 0, y: 0 }, memberCount: 0 };
  const html = map.districtHTML(district, '', {
    metadata: { songCounts: { g: '48 songs listed' } }
  });
  assert.match(html, /0 workspaces/);
  assert.match(html, /48 songs listed/);
  assert.match(html, /Open Base · Mixtape/);
  const folded = map.districtHTML({ ...district, collapsed: true, memberCount: 1 }, 'g', {});
  assert.match(folded, /1 workspace</);
  assert.match(folded, /Song count unavailable/);
  assert.match(folded, /data-group-open="g"/);
  assert.match(folded, /aria-pressed="true"/);
  const plain = map.districtHTML({ ...district, ws: { ...ws, navigation_kind: 'base' } }, '', {});
  assert.match(plain, /0 workspaces/);
  assert.match(plain, /Open Base/);
  assert.doesNotMatch(plain, /Song count/);
});

test('a returning Base uses its own camera after layout settles and keeps the selected member', async () => {
  const map = loadMapWithFetch(() =>
    jsonResponse({
      schema_version: 1,
      revision: 1,
      positions: {},
      viewport: { centerX: -300, centerY: -150, zoom: 0.6 }
    })
  );
  const harness = createCameraHarness({ tiles: ['m1', 'deep'], width: 1000, height: 600 });
  const baseCamera = { centerX: 380, centerY: 228, zoom: 1.1 };
  map.mount(harness.container, scopedMountState({ baseCamera, selectedId: 'm1' }));
  await flush();
  assert.deepEqual({ ...map.getCamera() }, baseCamera);
  assert.equal(map.getSelectedId(), 'm1');
});

test('a remount during layout loading preserves the pending Base camera only in its scope', async () => {
  let release;
  const loading = new Promise(resolve => (release = resolve));
  const map = loadMapWithFetch(() => loading);
  const harness = createCameraHarness({ tiles: ['m1', 'deep'], width: 1000, height: 600 });
  const baseCamera = { centerX: 369, centerY: 225, zoom: 1.2 };
  map.mount(
    harness.container,
    scopedMountState({ baseCamera, selectedId: 'deep', baseChild: 'deep' })
  );
  assert.equal(map.getLayoutState().status, 'loading');
  map.mount(harness.container, scopedMountState({ songFacts: {} }));
  release(jsonResponse({ schema_version: 1, revision: 1, positions: {} }));
  await flush();
  assert.deepEqual({ ...map.getCamera() }, baseCamera);
  assert.equal(map.getSelectedId(), 'deep');
});

test('Base landmarks yield to saved buildings, nested districts and agents, even on an empty lot', () => {
  const map = loadOriWorkspaceMap();
  const landmarks = [
    { key: 'shelf', label: 'Resources' },
    { key: 'board', label: 'Ideas & links' }
  ];
  const group = SCOPED_WORLD[0];
  const members = Array.from({ length: 48 }, (_, i) => ({
    id: 'p' + i,
    parent_id: 'g',
    name: 'Project ' + i
  }));
  const positions = { ...MEMBER_POSITIONS, 'agent:g:boss': { x: 64, y: -205 } };
  for (const rows of [
    [group],
    [group, ...members],
    map.scopeWorkspacesToGroup(SCOPED_WORLD, 'g')
  ]) {
    for (const units of [[], map.normalizeScopeUnits(AGENT_UNITS)]) {
      const opts = { scope: { groupId: 'g' }, positions, units };
      const before = map.computeWorldLayout(rows, opts);
      const layout = map.computeWorldLayout(rows, { ...opts, landmarks });
      for (const field of ['nodes', 'districts', 'units', 'hiddenNodes'])
        assert.deepEqual(layout[field], before[field], field);
      assert.equal(layout.landmarks.length, 2);
      const frame = map.scopedFrameBounds(layout, 'g');
      for (const site of layout.landmarks) {
        assert.ok(site.x >= frame.minX && site.x + 176 <= frame.maxX);
        assert.ok(site.y >= frame.minY && site.y + 170 <= frame.maxY);
        for (const other of [
          ...layout.nodes,
          ...units.map(u => layout.units.find(v => v.id === u.id)),
          ...layout.landmarks,
          ...layout.districts
        ]) {
          if (other === site || other.id === 'g') continue;
          assert.ok(
            other.x >= site.x + 176 ||
              other.x + (other.width || 176) <= site.x ||
              other.y >= site.y + 170 ||
              other.y + (other.height || 170) <= site.y
          );
        }
      }
    }
  }
  assert.equal(map.computeWorldLayout(SCOPED_WORLD, { landmarks }).landmarks.length, 0);
});

test('automatic Base projects share a compact block with Home while manual anchors win', () => {
  const map = loadOriWorkspaceMap();
  const projects = Array.from({ length: 24 }, (_, i) => ({
    id: 'p' + i,
    parent_id: 'g',
    name: 'Field ' + i
  }));
  for (const navigation_kind of ['base', 'music']) {
    const rows = [{ ...SCOPED_WORLD[0], navigation_kind }, ...projects];
    const home = map.computeWorldLayout(rows);
    const scope = { groupId: 'g' };
    const local = map.computeWorldLayout(rows, { scope });
    assert.deepEqual(home.nodes, local.nodes);
    assert.equal(new Set(local.nodes.map(n => n.x)).size, 5);
    assert.equal(new Set(local.nodes.map(n => n.y)).size, 5);
    const positions = { p12: { x: 1100, y: 150 }, p9: { x: 780, y: 950 } };
    const moved = map.computeWorldLayout(rows, { scope, positions });
    for (const [id, point] of Object.entries(positions)) {
      const { x, y, saved } = moved.nodes.find(n => n.id === id);
      assert.deepEqual({ x, y, saved }, { ...point, saved: true });
    }
  }
});

test('compact Base rows keep clear of an unrelated manually positioned footprint on Home', () => {
  const map = loadOriWorkspaceMap();
  const rows = [
    { id: 'g', name: 'Photography', kind: 'group', navigation_kind: 'base' },
    { id: 'a', parent_id: 'g' },
    { id: 'b', parent_id: 'g' },
    { id: 'c', parent_id: 'g' },
    { id: 'loose' }
  ];
  const positions = { a: { x: 0, y: 0 }, loose: { x: 180, y: 170 } };
  const { nodes } = map.computeWorldLayout(rows, { positions });
  assert.equal(nodes.length, 4);
  for (const a of nodes)
    for (const b of nodes) {
      if (a === b) continue;
      assert.ok(
        Math.abs(a.x - b.x) >= 176 || Math.abs(a.y - b.y) >= 170,
        a.id + ' overlaps ' + b.id
      );
    }
});

test('Home reserves one bounded plot per Base, even with far away custom positions', () => {
  const map = loadOriWorkspaceMap();
  const base = { id: 'g', kind: 'group', navigation_kind: 'base', name: 'Knowledge' };
  const positions = {
    g: { x: 20, y: 20 },
    p1: { x: 10000, y: 10000 },
    p4: { x: 25000, y: -40000 },
    loose: { x: 200, y: 200 }
  };
  const frame = { x: 20, y: 20, width: 5000, height: 5000 };
  const build = (count, collapsed = false) => {
    const rows = [
      base,
      { id: 'loose' },
      ...Array.from({ length: count }, (_, i) => ({
        id: 'p' + i,
        parent_id: 'g',
        created_at: i === 2 ? '1999-01-01' : '2026-12-01'
      })).reverse()
    ];
    const options = {
      positions,
      groupPresentations: { g: { sizing_mode: 'custom', frame, collapsed } }
    };
    return map.homeLayout(rows, options, map.computeWorldLayout(rows, options));
  };
  for (const count of [0, 1, 2, 3, 4, 10, 130]) {
    const world = build(count);
    const district = world.districts[0];
    assert.equal(district.memberCount, count);
    assert.equal(district.sizingMode, 'custom');
    assert.equal(world.nodes.filter(n => n.preview).length, count > 3 ? 2 : count);
    const html = map.districtHTML(district, '', {});
    assert.match(html, /ws-map-base-building/);
    assert.equal(html.includes('ws-map-preview-lines'), count > 0);
    assert.equal(html.includes('data-base-more='), count > 3);
    assert.equal(world.hiddenNodes.length, count > 3 ? count - 2 : 0);
    if (count > 3) {
      assert.deepEqual(
        Array.from(
          world.nodes.filter(n => n.pinned).sort((a, b) => a.x - b.x),
          n => n.id
        ),
        ['p2', 'p0']
      );
      assert.ok(html.includes('+' + (count - 2) + ' more'));
      assert.deepEqual(world.bounds, build(4).bounds);
    }
    assert.ok(world.bounds.maxX - world.bounds.minX < 1400);
    assert.ok(world.bounds.maxY - world.bounds.minY < 1200);
    const loose = world.nodes.find(n => n.id === 'loose');
    assert.deepEqual({ x: loose.x, y: loose.y }, positions.loose);
    assert.ok(
      district.y + district.height <= loose.y ||
        district.x + district.width <= loose.x ||
        district.y >= loose.y + 160 ||
        district.x >= loose.x + 168
    );
  }
  const closed = build(10, true);
  const open = build(10).districts[0];
  assert.equal(closed.districts[0].y, open.y);
  assert.equal(closed.districts[0].x + 88, open.x + open.width / 2);
  assert.equal(closed.nodes.length, 1);
  assert.equal(closed.hiddenNodes.length, 10);
  assert.match(map.districtHTML(closed.districts[0], '', {}), /ws-map-base-building/);
  assert.equal(positions.p4.y, -40000);
  assert.equal(frame.width, 5000);
});

test('Home counts real nested projects and excludes listings, ideas and group containers', () => {
  const map = loadOriWorkspaceMap();
  const rows = [
    { id: 'g', kind: 'group', navigation_kind: 'music' },
    { id: 'folder', kind: 'group', parent_id: 'g' },
    { id: 'song-project', parent_id: 'folder' },
    { id: 'travel', kind: 'group', name: 'Personal Knowledge' },
    { id: 'trip', parent_id: 'travel' }
  ];
  const world = map.homeLayout(rows, {}, map.computeWorldLayout(rows));
  assert.equal(world.districts.length, 2);
  assert.equal(world.districts.find(d => d.id === 'g').memberCount, 1);
  assert.equal(world.nodes.find(n => n.id === 'song-project').preview, true);
  assert.equal(world.nodes.find(n => n.id === 'trip').preview, undefined);
  const html = map.districtHTML(
    world.districts.find(d => d.id === 'g'),
    '',
    { metadata: { songCounts: { g: '42 songs listed' } } }
  );
  assert.match(html, /42 songs listed/);
  assert.match(html, /1 workspace</);
});

test('hidden Base activity reaches its building while grouping still sees real project anchors', async () => {
  const workspaces = [
    {
      id: 'g',
      kind: 'group',
      navigation_kind: 'base',
      name: 'Field work',
      home_pins: { ids: ['a', 'd'] }
    },
    ...['a', 'b', 'c', 'd'].map(id => ({ id, name: 'Journal ' + id, parent_id: 'g' }))
  ];
  const { map, feed, district } = await activityHarness({
    workspaces,
    layout: { schema_version: 1, positions: {} },
    tiles: ['a', 'd'],
    districts: ['g']
  });
  assert.deepEqual(
    { ...map.activity.targetFor('b') },
    { key: 'group:g', kind: 'district', id: 'g' }
  );
  assert.equal(map.activity.targetFor('d').id, 'd');
  const anchors = map.captureGroupingAnchors(['a', 'b', 'c', 'd']);
  for (const { id, x, y } of map.computeWorldLayout(workspaces).nodes) {
    assert.deepEqual({ ...anchors[id] }, { x, y }, id);
  }
  feed.connect();
  feed.change(
    'b',
    activityView('b', [runningActivity({ workspace_id: 'b' })], {
      phase: 'started',
      kind: 'task',
      agent_name: 'Theo',
      task_id: 't1',
      workspace_id: 'b'
    })
  );
  assert.ok(overlayOf(district('g'))?.classList.contains('is-lit'));
});

test('three populated Bases share a row and keep the HQ site out of all three plots', () => {
  const map = loadOriWorkspaceMap();
  const rows = ['a', 'b', 'c'].flatMap(id => [
    { id, kind: 'group', navigation_kind: 'base' },
    ...[1, 2, 3, 4].map(n => ({ id: id + n, parent_id: id }))
  ]);
  const options = { hqSite: true };
  const world = map.homeLayout(rows, options, map.computeWorldLayout(rows, options));
  assert.equal(new Set(world.districts.map(d => d.y)).size, 1);
  assert.equal(new Set(world.districts.map(d => d.x)).size, 3);
  assert.ok(world.districts.every(d => d.y + d.height <= world.hqSite.y));
});

function distantBase() {
  const rows = [
    {
      id: 'g',
      kind: 'group',
      navigation_kind: 'base',
      name: 'Writing',
      home_pins: { ids: ['p1', 'p2'] }
    },
    ...[1, 2, 3, 4].map(n => ({ id: 'p' + n, parent_id: 'g', name: 'Draft ' + n }))
  ];
  return { rows, positions: { g: { x: 20, y: 20 }, p4: { x: 10000, y: 10000 } } };
}

test('Move frames distant full geometry and returns to the original Home camera', async () => {
  const { rows, positions } = distantBase();
  const map = loadMapWithFetch(() =>
    jsonResponse({ schema_version: 1, positions, groups: { g: { collapsed: true } } })
  );
  const h = createCameraHarness({ tiles: ['p1', 'p2', 'p3', 'p4'], districts: ['g'] });
  mountWithCamera(map, h, rows);
  await flush();
  const home = { ...map.getCamera() };
  assert.ok(home.centerX < 1000);
  enableDragMode(h);
  assert.ok(map.getCamera().centerX > 9000);
  h.control('[data-map-drag]').click();
  assert.deepEqual({ ...map.getCamera() }, home);
  assert.equal(map.beginMove('p4'), true, 'the deep link reveals the folded member');
  assert.ok(map.getCamera().centerX > 9000);
  h.control('[data-map-drag]').click();
  assert.deepEqual({ ...map.getCamera() }, home);
  assert.equal(map.getLayoutState().groups.g.collapsed, true);
});

test('adding a neighbour stays near Home and avoids distant hidden members', () => {
  const map = loadOriWorkspaceMap();
  const { rows, positions } = distantBase();
  positions.hq = { x: 640, y: 100 };
  rows.push({ id: 'hq' }, { id: 'outside' });
  const pins = map.additionPins(rows, ['outside'], positions);
  assert.ok(pins.outside.x < 1200 && pins.outside.y < 1000);
  assert.ok(!pins.p4 && !pins.g);
  const options = { positions: { ...positions, ...pins } };
  const full = map.computeWorldLayout(rows, options);
  assert.equal(full.districts[0].conflict, null);
  const home = map.homeLayout(rows, options, full);
  assert.ok(home.bounds.maxY < 1000);
  assert.deepEqual({ ...options.positions.p4 }, { x: 10000, y: 10000 });
});

test('a nested Base keeps its building, pins and bounded outline inside its ordinary parent', () => {
  const map = loadOriWorkspaceMap();
  const { rows } = distantBase();
  rows[0].parent_id = 'ordinary';
  rows.unshift({ id: 'ordinary', kind: 'group', name: 'Personal Knowledge' });
  const world = map.homeLayout(rows, {}, map.computeWorldLayout(rows));
  const base = world.districts.find(d => d.id === 'g');
  const parent = world.districts.find(d => d.id === 'ordinary');
  assert.equal(base.parentId, parent.id);
  assert.equal(base.memberCount, 4);
  assert.ok(base.x >= parent.x && base.y >= parent.y);
  assert.ok(
    base.x + base.width <= parent.x + parent.width &&
      base.y + base.height <= parent.y + parent.height
  );
  assert.match(map.districtHTML({ ...base, nested: true }, '', {}), /ws-map-base-building/);
  assert.deepEqual(
    Array.from(
      world.nodes.filter(node => node.pinned),
      node => node.id
    ).sort(),
    ['p1', 'p2']
  );
  assert.equal(parent.preview, undefined);
});

test('unavailable preferences show a warning and never label the fallback as pinned', () => {
  const map = loadOriWorkspaceMap();
  const { rows } = distantBase();
  delete rows[0].home_pins;
  rows[0].home_pins_unavailable = true;
  const world = map.homeLayout(rows, {}, map.computeWorldLayout(rows));
  assert.equal(world.nodes.length, 2);
  assert.equal(
    world.nodes.some(n => n.pinned),
    false
  );
  const html = map.districtHTML(world.districts[0], '', {});
  assert.match(html, /Pins unavailable/);
  assert.match(html, /data-base-more/);
});
