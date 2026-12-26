import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('./workspace-building-art.js', import.meta.url), 'utf8');

function loadBuildingArt() {
  const window = {};
  vm.runInNewContext(source, { window }, { filename: 'workspace-building-art.js' });
  return window.OriWorkspaceBuildingArt;
}

test('a live preview uses local art without inferring a blueprint or HQ', () => {
  const art = loadBuildingArt();
  assert.equal(art.journeyVariant('Album Release'), 'recording');
  const recording = { name: 'Album Release', shared_data: { manual_agentless_workspace: true } };
  assert.equal(art.variantForWorkspace(recording), 'recording');
  for (const part of ['foundation', 'walls', 'roof', 'finish'])
    assert.ok(art.svgForVariant('recording').includes(`data-build-part="${part}"`));
  assert.equal(art.journeyVariant('Personal HQ'), 'neutral');
  assert.equal(art.journeyVariant(''), 'neutral');
  assert.equal(art.variantForWorkspace({ name: 'Album Release' }), '');
});

test('each reviewed First steps activity keeps its building through all four stages', () => {
  const art = loadBuildingArt();
  for (const id of [
    'audio',
    'code',
    'notes',
    'manuscript',
    'corpus',
    'finance',
    'learning',
    'travel'
  ]) {
    const variant = art.variantForInterest(id);
    const shared_data = { manual_agentless_workspace: true, discovery_interest: id };
    assert.equal(art.variantForWorkspace({ shared_data, name: 'Renamed' }), variant);
    const svg = art.svgForVariant(variant);
    assert.deepEqual(
      [...svg.matchAll(/data-build-part="(\w+)"/g)].map(m => m[1]),
      ['foundation', 'walls', 'roof', 'finish'],
      id
    );
  }
  assert.equal(art.variantForInterest('constructor'), '');
  assert.equal(art.variantForWorkspace({ shared_data: { discovery_interest: 'code' } }), '');
});

test('maps each curated built-in blueprint to its stable building variant', () => {
  const art = loadBuildingArt();
  const expected = {
    'personal-ops': 'hq',
    'email-ops': 'mail',
    'calendar-ops': 'calendar',
    'research-project': 'research',
    'content-production': 'studio',
    'writing-project': 'studio',
    'daily-briefings': 'briefing',
    'github-ops': 'github',
    travels: 'travel'
  };

  for (const [blueprintID, variant] of Object.entries(expected)) {
    assert.equal(art.variantForBlueprint(blueprintID, true), variant);
    const svg = art.svgForVariant(variant, { context: 'map' });
    assert.match(svg, new RegExp(`data-building-variant="${variant}"`));
    assert.match(svg, /data-building-emblem=/);
  }
});

test('does not infer a curated silhouette for custom, unknown, or name-only workspaces', () => {
  const art = loadBuildingArt();

  assert.equal(art.variantForBlueprint('email-ops', false), '');
  assert.equal(art.variantForBlueprint('future-blueprint', true), '');
  for (const blueprint_id of ['file-janitor', 'downloads-janitor']) {
    assert.equal(art.variantForWorkspace({ blueprint_id, blueprint_builtin: true }), '');
  }
  assert.equal(art.variantForBlueprint('constructor', true), '');
  assert.equal(art.svgForVariant('__proto__', { context: 'map' }), '');
  assert.equal(art.variantForWorkspace({ name: 'Email Ops' }), '');
  assert.equal(
    art.variantForWorkspace({ blueprint_id: 'email-ops', blueprint_builtin: false }),
    ''
  );
  assert.equal(
    art.variantForWorkspace({ blueprint_id: 'personal-ops', blueprint_builtin: true }),
    '',
    'provenance alone cannot designate Personal HQ'
  );
  assert.equal(
    art.variantForWorkspace({
      blueprint_id: 'personal-ops',
      blueprint_builtin: true,
      designation: 'personal_hq'
    }),
    'hq'
  );
});

test('only a verified folder hint selects staged everyday buildings, including after rename', () => {
  const art = loadBuildingArt();
  for (const key of ['documents', 'downloads', 'desktop']) {
    assert.equal(art.variantForWorkspace({ name: key }), '');
    assert.equal(art.variantForWorkspace({ name: 'New', everyday_folder: key }), key);
    assert.equal(art.svgForVariant(key).match(/data-build-part=/g).length, 4);
    assert.equal(art.variantForBlueprint(key, true), '');
  }
  assert.equal(art.variantForWorkspace({ everyday_folder: 'hq' }), '');
});

test('HQ finishes with the clock and flag after the gold roof', () => {
  const svg = loadBuildingArt().svgForVariant('hq');
  assert.deepEqual(
    [...svg.matchAll(/data-build-part="(\w+)"/g)].map(m => m[1]),
    ['foundation', 'walls', 'roof', 'finish']
  );
  assert.match(
    svg.split('data-build-part="finish"')[1],
    /data-building-emblem="hq"[\s\S]*<circle[\s\S]*M60 16V2/
  );
});

test('GitHub Ops and Travels use distinct repository and flight emblems', () => {
  const art = loadBuildingArt();
  const githubSVG = art.svgForVariant('github', { context: 'map' });
  const travelSVG = art.svgForVariant('travel', { context: 'map' });

  assert.match(githubSVG, /data-building-emblem="github"/);
  assert.doesNotMatch(githubSVG, /data-building-emblem="issue"/);
  assert.match(travelSVG, /data-building-emblem="flight"/);
  assert.doesNotMatch(travelSVG, /data-building-emblem="travel"/);
});

test('chat cues are curated, decorative and independent of counts or blueprint inference', () => {
  const art = loadBuildingArt();
  for (const variant of ['neutral', 'district', 'support']) {
    const svg = art.svgForVariant(variant, { context: 'chat' });
    assert.match(svg, /class="personal-assistant-proposal__art-svg"/);
    assert.match(svg, /aria-hidden="true" focusable="false"/);
    assert.match(svg, /viewBox="0 0 120 88"/);
    assert.doesNotMatch(
      svg,
      /<script|on\w+=|href=|<animate|data-building-emblem|data-child-workspace/
    );
  }
  assert.equal(art.variantForBlueprint('district', true), '');
  assert.equal(art.variantForBlueprint('neutral', true), '');
  assert.equal(art.svgForVariant('<svg onload=confirm()>', { context: 'chat' }), '');
});

test('renders catalog, map, and station contexts from the same inert artwork', () => {
  const art = loadBuildingArt();
  const mapSVG = art.svgForVariant('research', { context: 'map' });
  const catalogSVG = art.svgForVariant('research', { context: 'catalog' });
  const stationSVG = art.svgForVariant('depot', { context: 'station' });

  assert.match(mapSVG, /class="ws-map-struct ws-map-struct--blueprint"/);
  assert.match(catalogSVG, /class="workspace-template-building-art"/);
  assert.match(stationSVG, /class="ws-cmd-map-station-art"/);
  assert.match(stationSVG, /style="color:var\(--ws-keeper\)"/);
  assert.match(stationSVG, /data-building-emblem="folder"/);
  assert.match(stationSVG, /data-depot-conveyor="sorting-line"/);
  assert.match(mapSVG, /data-building-emblem="research"/);
  assert.match(catalogSVG, /data-building-emblem="research"/);
  assert.equal(art.svgForVariant('unknown', { context: 'map' }), '');
});

test('the Memory station archive renders in station context and is never a blueprint variant', () => {
  const art = loadBuildingArt();
  const stationSVG = art.svgForVariant('archive', { context: 'station' });

  assert.match(stationSVG, /class="ws-cmd-map-station-art"/);
  assert.match(stationSVG, /data-building-variant="archive"/);
  assert.match(stationSVG, /style="color:var\(--ws-keeper\)"/);
  assert.match(stationSVG, /viewBox="0 0 120 88"/);
  assert.match(stationSVG, /data-building-emblem="archive"/);
  assert.match(stationSVG, /data-archive-shelves="stacks"/);
  assert.match(stationSVG, /data-archive-lantern="door"/);
  assert.doesNotMatch(stationSVG, /<script|on\w+=|href=/);

  for (const blueprintID of [
    'archive',
    'memory',
    'personal-ops',
    'email-ops',
    'calendar-ops',
    'research-project',
    'content-production',
    'writing-project',
    'daily-briefings',
    'downloads-janitor',
    'file-janitor',
    'github-ops',
    'travels'
  ]) {
    assert.notEqual(art.variantForBlueprint(blueprintID, true), 'archive');
  }
  assert.equal(art.variantForWorkspace({ blueprint_id: 'archive', blueprint_builtin: true }), '');
});

// A linked folder's building differs from the Memory archive in outline, not
// only in colour, and no workspace ever takes it.
test('the linked-folder station has its own outline and is never a blueprint variant', () => {
  const art = loadBuildingArt();
  const folder = art.svgForVariant('folder', { context: 'station' });
  const archive = art.svgForVariant('archive', { context: 'station' });
  assert.match(folder, /data-building-variant="folder"/);
  assert.match(folder, /data-building-emblem="folder"/);
  assert.doesNotMatch(folder, /<script|on\w+=|href=/);
  const shapes = svg => [...svg.matchAll(/(?:points|d)="([^"]+)"/g)].map(match => match[1]);
  const shared = shapes(folder).filter(shape => shapes(archive).includes(shape));
  // At most the ground shadow may coincide.
  assert.ok(shared.length <= 1, `shared outlines: ${shared}`);
  assert.equal(art.variantForBlueprint('folder', true), '');
  assert.equal(art.variantForWorkspace({ blueprint_id: 'folder', blueprint_builtin: true }), '');
});
