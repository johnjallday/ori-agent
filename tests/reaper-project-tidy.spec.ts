import { test, expect, type Page } from '@playwright/test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const templateID = 'plugin:reaper-plugin:reaper-song';
const tidySurfaceKey = 'plugin:reaper-plugin:reaper-live-control:project-tidy';

// The script starts a disposable Ori and installs both plugins: a Reaper Song
// belongs to a Music Production Base.
test.skip(
  process.env.ORI_MUSIC_REAPER_ACCEPTANCE !== '1',
  'run ./scripts/reaper-demo.sh test --suite tidy --reaper-source DIR --music-source DIR'
);

// The tests share the studio's one file of rules, so they run one after the other.
test.describe.configure({ mode: 'default' });

// What the plugin keeps for the whole studio, in the script's sandbox. A run that
// was cut off can have left it behind.
const pluginState = path.join(
  process.env.ORI_MUSIC_REAPER_SANDBOX || '',
  'plugins/state/reaper-plugin'
);
function removeStudioRules() {
  for (const name of ['tidy-rules.json', 'tidy-project-types.json']) {
    rmSync(path.join(pluginState, name), { force: true });
  }
}
test.beforeEach(() => {
  expect(process.env.ORI_MUSIC_REAPER_SANDBOX, 'run it through reaper-demo.sh').toBeTruthy();
  removeStudioRules();
});

async function createReviewedReaperWorkspace(
  request: import('@playwright/test').APIRequestContext,
  name: string
) {
  const key = `reaper-tidy-${Date.now().toString(36)}`;
  const homeReview = await request.post('/api/workspaces/group-requirement/home/review', {
    data: { template_id: templateID }
  });
  const homeReviewText = await homeReview.text();
  expect(homeReview.ok(), homeReviewText).toBeTruthy();
  const homeReviewed = JSON.parse(homeReviewText).group_requirement_review;
  expect(homeReviewed?.state, homeReviewText).toBe('ready_grouped');
  const homeCommit = await request.post('/api/workspaces/group-requirement/home/commit', {
    data: {
      template_id: templateID,
      group_review_token: homeReviewed.review_token,
      idempotency_key: `${key}-home`
    }
  });
  const homeCommitText = await homeCommit.text();
  expect(homeCommit.ok(), homeCommitText).toBeTruthy();
  expect(JSON.parse(homeCommitText).group_requirement?.state, homeCommitText).toBe('home_ready');

  const data = {
    name,
    description: 'Disposable Project Tidy browser fixture',
    template_id: templateID,
    create_template_agents: true,
    group_composition: 'grouped'
  };
  const review = await request.post('/api/workspaces', {
    data: { ...data, group_requirement_review: true }
  });
  expect(review.ok(), await review.text()).toBeTruthy();
  const reviewed = (await review.json()).group_requirement_review;
  expect(reviewed.state).toBe('ready_grouped');
  const create = await request.post('/api/workspaces', {
    data: {
      ...data,
      group_review_token: reviewed.review_token,
      idempotency_key: key
    }
  });
  expect(create.ok(), await create.text()).toBeTruthy();
  return (await create.json()).folder;
}

const undoSentence =
  'All applied changes are a single undo step in REAPER (one Ctrl+Z reverts everything).';

const renamedTrack = 'The track was renamed since the proposal';

// The report of a pass over every row. skipped holds the applier's reason for
// each row that it left out, by item.
function writeReport(
  projectRoot: string,
  proposalID: string,
  createdAt: string,
  skipped: Record<string, string>,
  order: { status: string; reason?: string }
) {
  const tidyRoot = path.join(projectRoot, 'tidy');
  const proposalStatePath = path.join(tidyRoot, `proposal-${proposalID}.state.json`);
  const proposalState = JSON.parse(readFileSync(proposalStatePath, 'utf8'));
  const plan = JSON.parse(readFileSync(path.join(tidyRoot, `plan-${proposalID}.json`), 'utf8'));
  const items = plan.items.map((item: { id: string; verb: string }) => ({
    id: item.id,
    verb: item.verb,
    ...(skipped[item.id] ? { status: 'skipped', reason: skipped[item.id] } : { status: 'applied' })
  }));
  const changed = items.some((item: { status: string }) => item.status === 'applied');
  proposalState.status = changed ? 'applied' : 'apply_skipped';
  const result = {
    schema_version: 3,
    plan_id: proposalID,
    project_change_count_before: 5,
    project_change_count_after: changed ? 6 : 5,
    order,
    items
  };
  const record = {
    schema_version: 3,
    proposal_id: proposalID,
    created_at: createdAt,
    outcome: changed ? 'partial' : 'fully_skipped',
    result_file: `apply-result-${proposalID}.json`,
    markdown_file: `report-${proposalID}.md`,
    project_change_count_before: result.project_change_count_before,
    project_change_count_after: result.project_change_count_after,
    order,
    items
  };
  writeFileSync(path.join(tidyRoot, record.result_file), JSON.stringify(result, null, 2) + '\n', {
    mode: 0o600
  });
  writeFileSync(
    path.join(tidyRoot, record.markdown_file),
    `# REAPER tidy-up report\n\n${changed ? undoSentence : 'REAPER was not changed, so there is nothing to undo.'}\n`,
    { mode: 0o600 }
  );
  writeFileSync(
    path.join(tidyRoot, `report-${proposalID}.state.json`),
    JSON.stringify(record, null, 2) + '\n',
    { mode: 0o600 }
  );
  // Last, as the plugin does: the panel reads again when this status changes.
  writeFileSync(proposalStatePath, JSON.stringify(proposalState, null, 2) + '\n', { mode: 0o600 });
}

type FixtureTrack = {
  name: string;
  // The place of the track's kind in the standard, from 1; 0 when no word places it.
  kindOrder: number;
  reason: string;
  newName?: string;
  depth?: number;
  color?: { red: number; green: number; blue: number };
  // The group row of its kind takes the track along.
  joins?: boolean;
  // And that is all there is to do on it: it has its color and its name.
  groupOnly?: boolean;
  // It is left out of its kind's group, for the reason given.
  stays?: boolean;
  instrument?: string;
  // What came of a track that the assistant was shown. The kind and the new name of a
  // guess are the assistant's, and the word is the one that a rule would start with.
  assistant?: 'shown' | 'guess' | 'no_kind';
  word?: string;
  // The place that a guess gets when it is ticked, as the plugin works it out.
  tickedPlace?: number;
};

// The group row of one kind: a new group, or the track at an index.
type FixtureGroup = { name: string; kindOrder: number; at?: number };

// The rules in force while the owner has set none and the project has no type. The
// plugin works the ID out from its standard, so it changes when that does.
const standardRules = {
  rules_id: 'f7be63a11191e9b5f6f6803ca362c3cd',
  kind_names: {
    drums: 'Drums',
    bass: 'Bass',
    guitars: 'Guitars',
    keys: 'Keys',
    vocals: 'Vocals'
  }
};

const kinds = ['', 'drums', 'bass', 'guitars', 'keys', 'vocals'];
// The plugin's default color of each kind.
const kindColors = [
  [0, 0, 0],
  [220, 68, 64],
  [230, 145, 56],
  [76, 175, 80],
  [142, 94, 201],
  [55, 126, 230]
].map(([red, green, blue]) => ({ red, green, blue }));

const sampleTracks: FixtureTrack[] = [
  { name: 'Vox 2', kindOrder: 5, reason: 'Vocals: the name says "vox".' },
  {
    name: 'Audio 3',
    kindOrder: 1,
    newName: 'Kick In',
    reason: 'Drums: the audio file "kick_in.wav" says "kick".'
  },
  { name: 'Guitars', kindOrder: 3, depth: 1, reason: 'Guitars: the name says "guitars".' },
  { name: 'Gtr L', kindOrder: 3, depth: -1, reason: 'Guitars: the name says "gtr".' },
  { name: 'Mystery', kindOrder: 0, reason: 'No word places this track, so it is left alone.' },
  { name: 'Bass DI', kindOrder: 2, reason: 'Bass: the name says "bass".' }
];

const leftAlone =
  'Guitars: the name says "gtr". Left alone: would change the sound. The group "Guitars" has the effect "ReaComp".';

const groupTracks: FixtureTrack[] = [
  { name: 'Kick', kindOrder: 1, joins: true, reason: 'Drums: the name says "kick".' },
  {
    name: 'Snare',
    kindOrder: 1,
    color: kindColors[1],
    joins: true,
    groupOnly: true,
    reason: 'Drums: the name says "snare".'
  },
  { name: 'Guitars', kindOrder: 3, depth: 1, reason: 'Guitars: the name says "guitars".' },
  { name: 'Gtr L', kindOrder: 3, depth: -1, reason: 'Guitars: the name says "gtr".' },
  { name: 'Vox', kindOrder: 5, joins: true, reason: 'Vocals: the name says "vox".' },
  {
    name: 'Vocals',
    kindOrder: 5,
    depth: 1,
    color: { red: 90, green: 90, blue: 90 },
    reason: 'Vocals: the name says "vocals".'
  },
  { name: 'Lead Vox', kindOrder: 5, depth: -1, reason: 'Vocals: the name says "vox".' },
  { name: 'Gtr R', kindOrder: 3, stays: true, reason: leftAlone }
];

function trackGUID(index: number) {
  return `{${String(index + 1).padStart(8, '0')}-0000-4000-8000-000000000000}`;
}

// The plugin's words on a group row. It names as many tracks as fit in 1024 bytes.
function groupReason(group: FixtureGroup, names: string[]) {
  let text = `${names.length} loose tracks go into a new, empty group:`;
  if (group.at !== undefined) {
    text =
      names.length === 1 ? '1 track joins this group:' : `${names.length} tracks join this group:`;
  }
  for (const [position, name] of names.entries()) {
    const quoted = ` "${name.length > 60 ? `${name.slice(0, 60)}…` : name}"`;
    if (Buffer.byteLength(text + quoted) > 984) {
      return `${text.replace(/,$/, '')} and ${names.length - position} more.`;
    }
    text += `${quoted},`;
  }
  return text.replace(/,$/, '.');
}

// What the assistant was shown and answered, as the record of a proposal holds it.
function assistantLook(tracks: FixtureTrack[], answered: boolean) {
  const shown = tracks.flatMap((track, index) => {
    if (!track.assistant) return [];
    const guess = track.assistant === 'guess';
    return [
      {
        track_guid: trackGUID(index),
        answer: answered ? track.assistant : undefined,
        kind: guess ? kinds[track.kindOrder] : undefined,
        name: guess ? track.newName : undefined
      }
    ];
  });
  const asked = new Date().toISOString();
  return {
    revision: answered ? 1 : 0,
    fixes: {
      assistant: { asked_at: asked, shown, ...(answered ? { answered, revision: 1 } : {}) }
    }
  };
}

// order holds the current index of the track that belongs at each place while no
// group row is ticked. Schema 2 is what version 0.16.0 wrote, before groups.
function writeProposal(
  projectRoot: string,
  projectEntry: string,
  id: string,
  createdAt: string,
  tracks: FixtureTrack[],
  order: number[],
  groups: FixtureGroup[] = [],
  schemaVersion = 3,
  tracksID?: string,
  answered?: boolean
) {
  const groupRows = groups.map(group => ({
    item_id: `group-${kinds[group.kindOrder]}`,
    type: 'group',
    name: group.name,
    kind: kinds[group.kindOrder],
    kind_order: group.kindOrder,
    ...(group.at === undefined
      ? { label: 'New group', new_color: kindColors[group.kindOrder] }
      : {
          label: 'Group',
          track_guid: trackGUID(group.at),
          color: tracks[group.at].color,
          place: group.at + 1
        }),
    reason: groupReason(
      group,
      tracks
        .filter(track => track.joins && track.kindOrder === group.kindOrder)
        .map(track => track.name)
    )
  }));
  const joinWords = (track: FixtureTrack) => {
    const group = groups.find(candidate => candidate.kindOrder === track.kindOrder);
    if (!track.joins || !group) return '';
    return ` Joins the ${group.at === undefined ? 'new ' : ''}group "${group.name}" if its row is ticked.`;
  };
  const rows = tracks.map((track, index) => ({
    ...(track.kindOrder ? { item_id: `track-${index + 1}` } : {}),
    ...(track.kindOrder && !track.groupOnly ? { new_color: kindColors[track.kindOrder] } : {}),
    color: track.color,
    joins: track.joins,
    group_only: track.groupOnly,
    stays: track.stays,
    assistant: track.assistant,
    rule_word: track.word,
    type: 'track',
    track_guid: trackGUID(index),
    name: track.name,
    new_name: track.newName,
    depth: track.depth,
    kind: kinds[track.kindOrder],
    kind_order: track.kindOrder,
    place: index + 1,
    new_place: track.tickedPlace ?? order.indexOf(index) + 1,
    reason: track.reason + joinWords(track)
  }));
  const marker = {
    item_id: 'rename-marker-4',
    type: 'marker',
    label: 'Marker 4',
    name: 'chorus',
    new_name: 'Chorus',
    reason: 'conventions: Title Case and Space Before Number'
  };
  const placed = rows.filter(row => row.kind_order > 0);
  const plan = {
    schema_version: schemaVersion,
    plan_id: id,
    inspected_project: {
      name: path.basename(projectEntry),
      path: projectEntry,
      project_change_count: 1
    },
    track_order: {
      current: tracks.map((track, index) => ({
        guid: trackGUID(index),
        folder_depth: track.depth ?? 0
      })),
      proposed: order.map(trackGUID),
      movable: placed.filter(row => !row.assistant).map(row => row.track_guid),
      groups: schemaVersion < 3 ? undefined : []
    },
    items: [
      ...groupRows.map(row => ({
        id: row.item_id,
        verb: 'group_tracks',
        target: row.track_guid ? { track_guid: row.track_guid, snapshot_name: row.name } : {},
        payload: {
          new_name: row.track_guid ? undefined : row.name,
          color: row.new_color,
          tracks: placed
            .filter(track => track.joins && track.kind === row.kind)
            .map(track => track.track_guid)
        },
        reason: row.reason
      })),
      ...placed.map(row => ({
        id: row.item_id,
        verb: 'tidy_track',
        target: { track_guid: row.track_guid, snapshot_name: row.name },
        payload: {
          new_name: row.new_name,
          color: row.new_color,
          move: row.joins || row.place !== row.new_place || undefined
        },
        reason: row.reason
      })),
      {
        id: marker.item_id,
        verb: 'rename_marker',
        target: { marker_id: 4, snapshot_name: marker.name },
        payload: { new_name: marker.new_name },
        reason: marker.reason
      }
    ]
  };
  const record = {
    // The record is a version ahead of the plan since the plugin keeps the tracks, and
    // one more since it holds what the assistant was shown.
    schema_version: answered !== undefined ? 5 : tracksID ? 4 : schemaVersion,
    ...(answered === undefined ? {} : assistantLook(tracks, answered)),
    tracks_id: tracksID,
    proposal_id: id,
    created_at: createdAt,
    status: 'open',
    already_tidy: false,
    plan_file: `plan-${id}${answered ? '.r1' : ''}.json`,
    summary_file: `proposal-${id}.md`,
    ...(schemaVersion < 3 ? {} : standardRules),
    unplaced_count: tracks.length - placed.length,
    rows: [...groupRows, ...rows, marker]
  };
  writeProposalFiles(projectRoot, id, plan, record);
}

// Keeps the tracks a written proposal was made from, as a survey does since 0.20.0,
// so that its rows can be changed. The plugin makes every later version itself. It
// returns the ID that the proposal names them by.
function keepTracks(projectRoot: string, projectEntry: string, tracks: FixtureTrack[]) {
  const tidyRoot = path.join(projectRoot, 'tidy');
  const kept = JSON.stringify({
    schema_version: 3,
    project: {
      name: path.basename(projectEntry),
      path: projectEntry,
      save_dirty: false,
      project_change_count: 1,
      master_channels: 2,
      soloed: false
    },
    tracks: tracks.map((track, index) => ({
      guid: trackGUID(index),
      index,
      name: track.name,
      color: track.color ?? null,
      folder_depth: track.depth ?? 0,
      item_count: 0,
      fx_count: 0,
      files: [],
      instrument: track.instrument ?? '',
      channels: 2,
      send_channels: 2,
      solo_defeat: false,
      sound_changes: [],
      effect: ''
    })),
    markers: [
      {
        enumeration_index: 0,
        id: 4,
        is_region: false,
        position_seconds: 10,
        name: 'chorus',
        color: null
      }
    ]
  });
  writeFileSync(path.join(tidyRoot, 'last-tracks.json'), kept, { mode: 0o600 });
  return createHash('sha256').update(kept).digest('hex').slice(0, 32);
}

// The files version 0.15.0 of the plugin left beside a song.
function writeEarlierProposal(
  projectRoot: string,
  projectEntry: string,
  id: string,
  createdAt: string
) {
  const reason = 'conventions: vocals = rgb(55, 126, 230)';
  const plan = {
    schema_version: 1,
    plan_id: id,
    inspected_project: {
      name: path.basename(projectEntry),
      path: projectEntry,
      project_change_count: 1
    },
    items: [
      {
        id: 'color-track-1',
        verb: 'set_track_color',
        target: { track_guid: trackGUID(0) },
        payload: { color: { red: 55, green: 126, blue: 230 } },
        reason
      }
    ]
  };
  const record = {
    schema_version: 1,
    proposal_id: id,
    created_at: createdAt,
    status: 'open',
    already_tidy: false,
    plan_file: `plan-${id}.json`,
    summary_file: `proposal-${id}.md`,
    items: [{ item_id: 'color-track-1', line: 'Track "Vox 2" — no color → blue', reason }]
  };
  writeProposalFiles(projectRoot, id, plan, record);
}

// A survey that found nothing to change, but one track that stays out of a group.
function writeAlreadyTidy(projectRoot: string, id: string, createdAt: string) {
  writeProposalFiles(projectRoot, id, null, {
    schema_version: 3,
    proposal_id: id,
    created_at: createdAt,
    status: 'already_tidy',
    already_tidy: true,
    ...standardRules,
    summary_file: `proposal-${id}.md`,
    rows: [
      {
        type: 'track',
        track_guid: trackGUID(2),
        name: 'Gtr R',
        color: kindColors[3],
        kind: 'guitars',
        kind_order: 3,
        place: 3,
        new_place: 3,
        stays: true,
        reason: leftAlone
      }
    ]
  });
}

function writeProposalFiles(
  projectRoot: string,
  id: string,
  plan: object | null,
  record: { plan_file?: string }
) {
  const tidyRoot = path.join(projectRoot, 'tidy');
  mkdirSync(tidyRoot, { recursive: true, mode: 0o750 });
  const files: Array<[string, string]> = [
    [`proposal-${id}.md`, '# REAPER tidy-up proposal\n'],
    [`proposal-${id}.state.json`, JSON.stringify(record, null, 2) + '\n']
  ];
  if (plan) files.unshift([record.plan_file ?? '', JSON.stringify(plan, null, 2) + '\n']);
  for (const [name, contents] of files) {
    const target = path.join(tidyRoot, name);
    writeFileSync(target, contents, { mode: 0o600 });
    chmodSync(target, 0o600);
  }
}

test('project-entry tidy panel reviews, filters, dismisses, and supersedes fixture proposals', async ({
  page,
  request
}) => {
  test.setTimeout(120_000);
  const workspace = await createReviewedReaperWorkspace(
    request,
    `Tidy Surface ${Date.now().toString(36)}`
  );
  const primary = workspace.directory_references.find(
    (item: { id: string }) => item.id === workspace.shared_data.primary_directory_id
  );
  const projectRoot = primary.path as string;
  const projectEntry = path.join(projectRoot, `${path.basename(projectRoot)}.rpp`);
  const projectMtime = statSync(projectEntry).mtimeMs;
  expect(readFileSync(path.join(projectRoot, 'conventions.md'), 'utf8')).toContain(
    'ori-reaper-tidy-conventions:1'
  );

  writeEarlierProposal(projectRoot, projectEntry, 'proposal-000', '2026-08-28T12:00:00Z');

  expect((await request.post('/api/onboarding/skip')).ok()).toBeTruthy();
  // A new song opens its setup over the page. It is not what this test is about.
  const closeSetup = page.getByRole('button', { name: 'Close setup' });
  await page.addLocatorHandler(closeSetup, () => closeSetup.click());

  try {
    await page.goto(`/workspaces/${encodeURIComponent(workspace.folder_slug)}`);
    const filesTab = page.getByRole('button', { name: 'Files', exact: true });
    await filesTab.click();
    const action = page.locator(`[data-cmd-project-action="${tidySurfaceKey}"]`);
    await expect(action).toBeVisible({ timeout: 20_000 });
    await expect(action).toBeDisabled();
    await expect(page.locator(`[data-cmd-project-setup="${tidySurfaceKey}"]`)).toBeVisible();

    await page.route(/\/api\/workspaces\/[^/]+\/surfaces$/, async route => {
      const response = await route.fetch();
      const payload = await response.json();
      payload.surfaces = payload.surfaces.map((surface: { key: string; status: object }) =>
        surface.key === tidySurfaceKey
          ? {
              ...surface,
              status: {
                state: 'ready',
                value: '1 proposal',
                description: 'A tidy-up proposal is ready to review.'
              }
            }
          : surface
      );
      await route.fulfill({ response, json: payload });
    });
    await page.reload();
    await filesTab.click();
    await expect(page.locator(`[data-cmd-project-action="${tidySurfaceKey}"]`)).toContainText(
      '1 proposal'
    );
    const evidenceDir = process.env.ORI_REAPER_EVIDENCE_DIR;
    if (evidenceDir) {
      mkdirSync(evidenceDir, { recursive: true });
      await page.screenshot({
        path: path.join(evidenceDir, 'group3-02-project-entry-badge.png'),
        fullPage: true
      });
    }

    await page.goto(
      `/workspaces/${encodeURIComponent(workspace.folder_slug)}?surface=${encodeURIComponent(tidySurfaceKey)}`
    );
    await expect(page.locator('.workspace-surface-modal')).toBeVisible({ timeout: 20_000 });
    const frame = page.frameLocator('iframe.workspace-surface-frame');
    await expect(frame.getByRole('heading', { name: 'Project Tidy' })).toBeVisible({
      timeout: 15_000
    });
    await expect(frame.locator('[data-message]')).toContainText('made by an earlier version', {
      timeout: 15_000
    });
    await expect(frame.locator('.proposal-item')).toHaveCount(0);

    // So does the one that 0.16.0 left open, before Tidy knew groups.
    const outdatedRead = page.waitForResponse(
      async response =>
        (response.request().postData() || '').includes('tidy.proposal.read') &&
        (await response.text()).includes('proposal-016')
    );
    writeProposal(
      projectRoot,
      projectEntry,
      'proposal-016',
      '2026-08-28T12:00:30Z',
      sampleTracks,
      [1, 5, 2, 3, 4, 0],
      [],
      2
    );
    expect(await (await outdatedRead).text()).toContain('"outdated"');
    await expect(frame.locator('[data-message]')).toContainText('made by an earlier version');
    await expect(frame.locator('.proposal-item')).toHaveCount(0);

    // One row per track: the group moves as a block, and the track no word
    // places is listed without a checkbox.
    writeProposal(
      projectRoot,
      projectEntry,
      'proposal-001',
      '2026-08-28T12:01:00Z',
      sampleTracks,
      [1, 5, 2, 3, 4, 0]
    );
    const rows = frame.locator('.proposal-item');
    const places = frame.locator('.row-place');
    const apply = frame.getByRole('button', { name: 'Apply selected' });
    await expect(rows).toHaveCount(7, { timeout: 15_000 });
    await expect(places).toHaveText(['1 → 6', '2 → 1', '3', '4', '5', '6 → 2', '']);
    const colors = (row: number) => rows.nth(row).locator('.row-color .swatch');
    await expect(colors(1)).toHaveCount(2);
    await expect(colors(1).first()).toHaveAttribute('aria-label', 'no color');
    await expect(colors(1).last()).toHaveCSS('background-color', 'rgb(220, 68, 64)');
    await expect(colors(5).last()).toHaveCSS('background-color', 'rgb(230, 145, 56)');
    await expect(colors(4)).toHaveCount(1);
    await expect(rows.nth(6)).toContainText('Marker 4');
    await expect(rows.nth(6)).toContainText('→ Chorus');
    await expect(rows.nth(1)).toContainText('Audio 3');
    await expect(rows.nth(1)).toContainText('→ Kick In');
    await expect(rows.nth(1)).toContainText('kick_in.wav');
    await expect(rows.nth(4)).toContainText('left alone');
    await expect(rows.nth(4).locator('input')).toHaveCount(0);
    await expect(apply).toBeEnabled();
    await expect(frame.locator('body')).not.toContainText('track_guid');

    if (evidenceDir) {
      mkdirSync(evidenceDir, { recursive: true });
      await page.screenshot({
        path: path.join(evidenceDir, 'group3-02-project-tidy-panel.png'),
        fullPage: true
      });
    }

    // An unticked row keeps its slot, and the panel's poll, every two seconds,
    // leaves it unticked.
    const boxes = frame.locator('.proposal-item input');
    await boxes.nth(1).uncheck();
    await expect(places).toHaveText(['1 → 6', '2', '3', '4', '5', '6 → 1', '']);
    await page.waitForTimeout(4_500);
    await expect(boxes.nth(1)).not.toBeChecked();
    await expect(frame.locator('[data-count]')).toHaveText('5 of 6 selected');
    for (const box of await boxes.all()) await box.uncheck();
    await expect(apply).toBeDisabled();
    await frame.getByRole('button', { name: 'Dismiss' }).click();
    await expect(frame.locator('[data-outcome]')).toContainText('REAPER was not changed');

    // A group starts unticked. A track that only its group would change waits for
    // it, and one that would change the sound says so.
    writeProposal(
      projectRoot,
      projectEntry,
      'proposal-groups',
      '2026-08-28T12:01:30Z',
      groupTracks,
      [0, 1, 2, 3, 7, 4, 5, 6],
      [
        { name: 'Drums', kindOrder: 1 },
        { name: 'Vocals', kindOrder: 5, at: 5 }
      ]
    );
    // Drums, Vocals, then the tracks: Kick, Snare, Guitars, Gtr L, Vox, Vocals,
    // Lead Vox, Gtr R; then the marker.
    await expect(rows).toHaveCount(11, { timeout: 15_000 });
    await expect(rows.first()).toContainText('New group');
    await expect(rows.first()).toContainText(
      '2 loose tracks go into a new, empty group: "Kick", "Snare".'
    );
    await expect(rows.nth(1)).toContainText('1 track joins this group: "Vox".');
    await expect(rows.nth(1)).not.toContainText('New group');
    await expect(rows.nth(2)).toContainText('Joins the new group "Drums" if its row is ticked.');
    await expect(rows.nth(6)).toContainText('Joins the group "Vocals" if its row is ticked.');
    await expect(rows.nth(9)).toContainText('Left alone: would change the sound');
    await expect(rows.nth(9)).toContainText('has the effect "ReaComp"');
    await expect(colors(0)).toHaveCount(1);
    await expect(colors(0)).toHaveCSS('background-color', 'rgb(220, 68, 64)');
    await expect(colors(1)).toHaveCount(1);
    await expect(colors(1)).toHaveCSS('background-color', 'rgb(90, 90, 90)');
    await expect(colors(3)).toHaveCount(1);
    await expect(colors(3)).toHaveCSS('background-color', 'rgb(220, 68, 64)');
    await expect(frame.locator('[data-message]')).toContainText('Groups start unticked');
    await expect(boxes.first()).not.toBeChecked();
    await expect(boxes.nth(1)).not.toBeChecked();
    await expect(boxes.nth(3)).toBeDisabled();
    await expect(frame.locator('[data-count]')).toHaveText('8 of 10 selected');
    await expect(places).toHaveText([
      'new',
      '6 → 7',
      '1',
      '2',
      '3',
      '4',
      '5 → 6',
      '6 → 7',
      '7 → 8',
      '8 → 5',
      ''
    ]);

    // The new group comes first, and the loose vocal goes in behind the others.
    await boxes.first().check();
    await expect(boxes.nth(3)).toBeEnabled();
    await expect(places).toHaveText([
      ...['new → 1', '6 → 8', '1 → 2', '2 → 3', '3 → 4', '4 → 5'],
      ...['5 → 7', '6 → 8', '7 → 9', '8 → 6', '']
    ]);
    await boxes.nth(1).check();
    await expect(frame.locator('[data-count]')).toHaveText('11 of 11 selected');
    await expect(places).toHaveText([
      ...['new → 1', '6 → 7', '1 → 2', '2 → 3', '3 → 4', '4 → 5'],
      ...['5 → 9', '6 → 7', '7 → 8', '8 → 6', '']
    ]);
    if (evidenceDir) {
      await page.screenshot({ path: path.join(evidenceDir, 'tidy-groups.png'), fullPage: true });
    }

    // One track left is too few for a new group, so none is made.
    await boxes.nth(2).uncheck();
    await expect(places).toHaveText([
      'new',
      '6',
      '1',
      '2',
      '3',
      '4',
      '5 → 8',
      '6',
      '7',
      '8 → 5',
      ''
    ]);

    // The group got an effect after the survey: nothing moves, and it says why.
    const groupChanged = 'A group to make or join changed since the proposal';
    writeReport(
      projectRoot,
      'proposal-groups',
      '2026-08-28T12:01:45Z',
      {
        'group-drums': groupChanged,
        'group-vocals': 'A group that a track would join or leave now changes the sound',
        'track-2': groupChanged
      },
      { status: 'skipped', reason: groupChanged }
    );
    await expect(frame.locator('[data-report-summary]')).toContainText(
      `8 applied, 3 skipped. No track was moved. ${groupChanged}.`,
      { timeout: 10_000 }
    );
    await expect(
      frame.locator('.report-item.is-skipped').filter({ hasText: 'Group Vocals' })
    ).toContainText('now changes the sound');

    // A session of 300 tracks takes more than one message to the panel.
    const longSession = Array.from({ length: 300 }, (_, index) => {
      const vocal = index % 2 === 0;
      return {
        name: `${vocal ? 'Vox' : 'Kick'} ${index + 1} ${'long name '.repeat(8)}`.trim(),
        kindOrder: vocal ? 5 : 1,
        joins: true,
        reason: vocal ? 'Vocals: the name says "vox".' : 'Drums: the name says "kick".'
      };
    });
    const indexes = longSession.map((_, index) => index);
    writeProposal(
      projectRoot,
      projectEntry,
      'proposal-002',
      '2026-08-28T12:02:00Z',
      longSession,
      [...indexes.filter(index => index % 2), ...indexes.filter(index => index % 2 === 0)],
      [
        { name: 'Drums', kindOrder: 1 },
        { name: 'Vocals', kindOrder: 5 }
      ]
    );
    await expect(rows).toHaveCount(303, { timeout: 10_000 });
    await expect(rows.first()).toContainText(/150 loose tracks .* and \d+ more\./);
    await expect(rows.nth(301)).toContainText('Kick 300');
    await expect(places.nth(301)).toHaveText('300 → 150');
    await expect(frame.locator('[data-count]')).toHaveText('301 of 303 selected');
    for (const width of [1280, 420]) {
      await page.setViewportSize({ width, height: 900 });
      await expect
        .poll(() => frame.locator('html').evaluate(root => root.clientWidth <= 420))
        .toBe(width === 420);
      for (const box of ['html', '[data-items]']) {
        expect(
          await frame.locator(box).evaluate(node => node.scrollWidth - node.clientWidth)
        ).toBeLessThanOrEqual(0);
      }
      if (evidenceDir) {
        await page.screenshot({ path: path.join(evidenceDir, `tidy-300-rows-${width}.png`) });
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(apply).toBeEnabled();
    if (evidenceDir) {
      await page.screenshot({
        path: path.join(evidenceDir, 'group3-03-project-tidy-superseded.png'),
        fullPage: true
      });
    }

    // By keyboard alone: tick the first group, leave out the first track, then
    // reach Apply and press it.
    // The panel asks Ori for a ticket with exactly the ticked rows, and Ori
    // refuses it because this sandbox has no REAPER.
    const ticket = page.waitForRequest(
      sent => sent.method() === 'POST' && (sent.postData() || '').includes('create_task')
    );
    await boxes.first().focus();
    await page.keyboard.press('Space');
    await expect(places.first()).toHaveText('new → 1');
    await expect(places.nth(301)).toHaveText('300 → 151');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(boxes.nth(2)).toBeFocused();
    await page.keyboard.press('Space');
    await expect(frame.locator('[data-count]')).toHaveText('301 of 303 selected');
    await boxes.last().focus();
    for (let step = 0; step < 4; step++) {
      await page.keyboard.press('Tab');
      if (await apply.evaluate(node => node === document.activeElement)) break;
    }
    await expect(apply).toBeFocused();
    await page.keyboard.press('Enter');
    expect((await ticket).postDataJSON()).toMatchObject({
      template_id: 'apply',
      variables: { proposal_id: 'proposal-002', selected_rows: '1,4-303', selected_count: 301 }
    });
    await expect(frame.locator('[data-outcome]')).toContainText('Set up the required workspace');

    // A pass that changed something says that one undo takes it back.
    writeReport(
      projectRoot,
      'proposal-002',
      '2026-08-28T12:03:00Z',
      Object.fromEntries(indexes.slice(0, 120).map(index => [`track-${index + 1}`, renamedTrack])),
      { status: 'applied' }
    );
    await expect(frame.locator('[data-report-summary]')).toContainText(
      '183 applied, 120 skipped. Tracks were put in order.',
      { timeout: 10_000 }
    );
    await expect(frame.locator('.report-item.is-skipped').first()).toContainText('Vox 1');
    await expect(frame.locator('.report-item.is-skipped').first()).toContainText('was renamed');
    await expect(frame.locator('.report-more')).toContainText('more not listed');
    await expect(frame.locator('[data-undo-note]')).toBeVisible();
    await expect(frame.locator('[data-undo-note]')).toContainText('one Ctrl+Z');

    writeProposal(
      projectRoot,
      projectEntry,
      'proposal-003',
      '2026-08-28T12:04:00Z',
      sampleTracks,
      [1, 5, 2, 3, 4, 0]
    );
    await expect(rows).toHaveCount(7, { timeout: 10_000 });
    writeReport(
      projectRoot,
      'proposal-003',
      '2026-08-28T12:05:00Z',
      {
        ...Object.fromEntries([1, 2, 3, 4, 6].map(number => [`track-${number}`, renamedTrack])),
        'rename-marker-4': 'snapshot name changed'
      },
      { status: 'skipped', reason: 'The track order or a group changed since the proposal' }
    );
    await expect(frame.getByRole('heading', { name: 'Fresh survey needed' })).toBeVisible({
      timeout: 10_000
    });
    await expect(frame.locator('.report-item.is-skipped')).toHaveCount(6);
    await expect(frame.locator('.report-item.is-skipped').first()).toContainText('Vox 2');
    await expect(frame.locator('[data-report-summary]')).toContainText('No track was moved');
    // Nothing changed, so an undo would take back the person's own last step.
    await expect(frame.locator('[data-undo-note]')).toBeHidden();
    const noteResponse = await request.post(`/api/workspaces/${workspace.id}/notes`, {
      data: {
        name: 'REAPER tidy-up report · proposal-003',
        content: readFileSync(path.join(projectRoot, 'tidy', 'report-proposal-003.md'), 'utf8')
      }
    });
    expect(noteResponse.ok(), await noteResponse.text()).toBeTruthy();
    const notePayload = await noteResponse.json();
    const noteID = notePayload.note?.id || notePayload.id;
    const persistedNote = await request.get(`/api/notes/${noteID}`);
    expect(persistedNote.ok(), await persistedNote.text()).toBeTruthy();
    expect((await persistedNote.json()).content).toContain('nothing to undo');
    if (evidenceDir) {
      await page.screenshot({
        path: path.join(evidenceDir, 'group4-04-project-tidy-report.png'),
        fullPage: true
      });
    }

    writeAlreadyTidy(projectRoot, 'proposal-004', '2026-08-28T12:06:00Z');
    const stays = frame.locator('[data-stay-items] .proposal-item');
    await expect(stays).toHaveCount(1, { timeout: 10_000 });
    await expect(stays).toContainText('Left alone: would change the sound');
    await expect(stays).toContainText('has the effect "ReaComp"');
    await expect(stays.locator('input')).toHaveCount(0);
    await expect(frame.locator('[data-proposal]')).toBeHidden();
    if (evidenceDir) {
      await page.screenshot({
        path: path.join(evidenceDir, 'tidy-already-tidy.png'),
        fullPage: true
      });
    }
    expect(statSync(projectEntry).mtimeMs).toBe(projectMtime);
  } finally {
    await request.delete(`/api/workspaces/${workspace.id}`).catch(() => {});
  }
});

// What the plugin says about these names under its standard rules.
const unplaced = 'No word places this track, so it is left alone.';
const fixTracks: FixtureTrack[] = [
  { name: '808', kindOrder: 0, reason: unplaced },
  { name: 'Synth Bass', kindOrder: 0, reason: unplaced },
  { name: 'Snare Verb', kindOrder: 1, joins: true, reason: 'Drums: the name says "snare".' },
  { name: 'Kick', kindOrder: 1, joins: true, reason: 'Drums: the name says "kick".' },
  { name: 'Audio 3', kindOrder: 0, reason: unplaced }
];

test('a row of the proposal can be changed, and a change saved as a rule', async ({
  page,
  request
}) => {
  test.setTimeout(120_000);
  const rulesFile = path.join(pluginState, 'tidy-rules.json');
  const workspace = await createReviewedReaperWorkspace(
    request,
    `Tidy Changes ${Date.now().toString(36)}`
  );
  const projectRoot = workspace.directory_references.find(
    (item: { id: string }) => item.id === workspace.shared_data.primary_directory_id
  ).path as string;
  const projectEntry = path.join(projectRoot, `${path.basename(projectRoot)}.rpp`);
  const project = readFileSync(projectEntry, 'utf8');
  const write = (id: string, createdAt: string, tracksID?: string) =>
    writeProposal(
      projectRoot,
      projectEntry,
      id,
      createdAt,
      fixTracks,
      [0, 1, 2, 3, 4],
      [{ name: 'Drums', kindOrder: 1 }],
      3,
      tracksID
    );
  write('proposal-before', '2026-12-23T12:00:00Z');
  expect((await request.post('/api/onboarding/skip')).ok()).toBeTruthy();
  const closeSetup = page.getByRole('button', { name: 'Close setup' });
  await page.addLocatorHandler(closeSetup, () => closeSetup.click());
  const evidence = async (name: string) => {
    const dir = process.env.ORI_MUSIC_REAPER_EVIDENCE_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, `${name}.png`) });
  };

  try {
    const surface = `/workspaces/${encodeURIComponent(workspace.folder_slug)}?surface=${encodeURIComponent(tidySurfaceKey)}`;
    await page.goto(surface);
    const frame = page.frameLocator('iframe.workspace-surface-frame');
    const row = (name: string) =>
      frame.locator('.proposal-entry').filter({
        has: page
          .locator('.row-name > span:not(.row-label, .row-new)')
          .getByText(name, { exact: true })
      });
    const change = (name: string) =>
      frame.getByRole('button', { name: `Change ${name}`, exact: true });
    const done = frame.getByRole('button', { name: /^Done with/ });
    const said = frame.locator('.fix-said');
    const places = frame.locator('.row-place');
    const apply = frame.getByRole('button', { name: 'Apply selected' });

    // A proposal from before this version can be ticked, and says what it needs.
    await expect(frame.locator('.proposal-item')).toHaveCount(7, { timeout: 20_000 });
    await expect(frame.locator('[data-message]')).toContainText('run a fresh survey first');
    await expect(frame.getByRole('button', { name: /^Change (808|Kick)/ })).toHaveCount(0);
    await expect(apply).toBeEnabled();

    write('proposal-fix', '2026-12-23T12:01:00Z', keepTracks(projectRoot, projectEntry, fixTracks));
    await expect(change('808')).toBeVisible({ timeout: 10_000 });
    await expect(places).toHaveText(['new', '1', '2', '3', '4', '5', '']);

    // A tick that the person set stays through every change.
    const marker = frame.locator('.proposal-item').last().locator('input');
    await marker.uncheck();

    // No word places the 808. Its kind brings the color and the place.
    await change('808').click();
    const kind = frame.getByRole('combobox', { name: 'Kind of 808' });
    await expect(kind.locator('option:checked')).toHaveText('No kind');
    await kind.focus();
    await kind.selectOption('Bass');
    await expect(said).toHaveText('"808" is Bass.');
    await expect(row('808')).toContainText('You changed its kind.');
    await expect(row('808').locator('.swatch').last()).toHaveCSS(
      'background-color',
      'rgb(230, 145, 56)'
    );
    await expect(places).toHaveText(['new', '1 → 4', '2', '3 → 1', '4 → 3', '5', '']);
    await expect(kind).toBeFocused();
    await expect(marker).not.toBeChecked();

    // The word is there to see and to change, and nothing is saved before the press.
    const word = frame.getByRole('textbox', { name: 'Word that means Bass' });
    const save = frame.getByRole('button', { name: 'Save as a rule' });
    await expect(word).toHaveValue('808');
    expect(existsSync(rulesFile)).toBe(false);
    await word.fill('glide');
    await save.click();
    await expect(said).toContainText('Nothing was saved. With “glide” Tidy would still not put');
    await expect(word).toHaveValue('glide');
    expect(existsSync(rulesFile)).toBe(false);
    // A rules file that cannot be read stays as it is, and so does the change.
    mkdirSync(pluginState, { recursive: true });
    writeFileSync(rulesFile, '{ not rules');
    await save.click();
    await expect(said).toContainText('Nothing was saved: the rules file could not be read');
    await expect(row('808')).toContainText('You changed its kind.');
    expect(readFileSync(rulesFile, 'utf8')).toBe('{ not rules');
    rmSync(rulesFile);
    await word.fill('808');
    await evidence('tidy-fix-kind');
    await word.press('Enter');
    await expect(said).toHaveText('Rule saved: “808” is Bass in every session.');
    await expect(row('808')).not.toContainText('You changed');
    await expect(apply).toBeEnabled();
    await expect(places).toHaveText(['new', '1 → 4', '2', '3 → 1', '4 → 3', '5', '']);
    const savedRule = readFileSync(rulesFile, 'utf8');
    expect(JSON.parse(savedRule)).toMatchObject({
      schema_version: 1,
      kinds: [{ id: 'bass', words_added: ['808'] }]
    });
    await done.click();

    // A color is the whole kind's: both drums and their group row take it.
    const newColor = (name: string) => row(name).locator('.swatch').last();
    const drums = ['Drums', 'Snare Verb', 'Kick'];
    await change('Kick').click();
    await frame.getByRole('button', { name: 'green', exact: true }).click();
    await expect(said).toHaveText('Every row of Drums has the new color.');
    for (const name of drums) {
      await expect(row(name)).toContainText('You changed the color of Drums.');
      await expect(newColor(name)).toHaveCSS('background-color', 'rgb(76, 175, 122)');
    }
    await row('Snare Verb').getByRole('button', { name: 'Put the color back' }).click();
    await expect(said).toHaveText('Drums has the color of your rules again.');
    for (const name of drums) {
      await expect(row(name)).not.toContainText('You changed');
      await expect(newColor(name)).toHaveCSS('background-color', 'rgb(220, 68, 64)');
    }

    // A short word of the buses would lose to "snare", and the panel says which holds.
    await done.click();
    await change('Snare Verb').click();
    await frame.getByRole('combobox', { name: 'Kind of Snare Verb' }).selectOption({
      label: 'Buses and effects'
    });
    await expect(said).toHaveText('"Snare Verb" is Buses and effects.');
    await expect(row('Snare Verb')).toContainText('You changed its kind.');
    // One drum is too few for a new group, so its row is gone.
    await expect(places).toHaveText(['1 → 3', '2', '3 → 4', '4 → 1', '5', '']);
    const busWord = frame.getByRole('textbox', { name: 'Word that means Buses and effects' });
    await expect(busWord).toHaveValue('Snare Verb');
    await busWord.fill('verb');
    await save.click();
    await expect(said).toContainText('“Snare Verb” would.');
    expect(readFileSync(rulesFile, 'utf8')).toBe(savedRule);

    // Its way back, and there again.
    await row('Snare Verb').getByRole('button', { name: 'Put it back' }).click();
    await expect(said).toHaveText('"Snare Verb" is as Tidy proposed it.');
    await expect(row('Snare Verb')).not.toContainText('You changed');
    await expect(places).toHaveText(['new', '1 → 4', '2', '3 → 1', '4 → 3', '5', '']);
    await frame.getByRole('combobox', { name: 'Kind of Snare Verb' }).selectOption({
      label: 'Buses and effects'
    });
    await expect(said).toHaveText('"Snare Verb" is Buses and effects.');
    await expect(row('Snare Verb')).toContainText('You changed its kind.');

    // By keyboard: a new name, then a move. The focus stays where it was.
    await done.focus();
    await page.keyboard.press('Enter');
    await change('Audio 3').focus();
    await page.keyboard.press('Enter');
    const name = frame.getByRole('textbox', { name: 'New name of Audio 3' });
    await expect(name).toHaveValue('Audio 3');
    await name.fill('kick');
    await page.keyboard.press('Enter');
    await expect(said).toContainText('Another track has the name "kick"');
    await expect(name).toHaveValue('kick');
    await name.fill('Room mic');
    await page.keyboard.press('Enter');
    await expect(row('Audio 3')).toContainText('→ Room mic');
    await expect(row('Audio 3')).toContainText('You changed its name.');
    await expect(name).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(change('Audio 3')).toBeFocused();
    await change('Kick').press('Enter');
    await frame.getByRole('button', { name: 'Move Kick down' }).press('Enter');
    await expect(row('Kick')).toContainText('You changed its place.');
    const moved = ['1 → 3', '2 → 1', '3 → 4', '4 → 2', '5', ''];
    await expect(places).toHaveText(moved);
    await expect(frame.getByRole('button', { name: 'Move Kick down' })).toBeFocused();
    await frame.getByRole('button', { name: 'Move Kick up' }).press('Enter');
    await expect(row('Kick')).not.toContainText('You changed');
    // The arrow is off at the top, so its pair has the focus.
    await expect(frame.getByRole('button', { name: 'Move Kick up' })).toBeDisabled();
    await expect(frame.getByRole('button', { name: 'Move Kick down' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(places).toHaveText(moved);
    await expect(said).toHaveText('"Kick" moved down.');

    // A color becomes a rule as well.
    await done.click();
    await change('808').click();
    await frame.getByRole('button', { name: 'pink', exact: true }).click();
    await expect(said).toHaveText('Every row of Bass has the new color.');
    await expect(row('808')).toContainText('You changed the color of Bass.');
    await expect(newColor('808')).toHaveCSS('background-color', 'rgb(229, 107, 176)');

    // It all fits a narrow pop-up.
    await page.setViewportSize({ width: 420, height: 900 });
    await expect
      .poll(() =>
        frame
          .locator('html')
          .evaluate(node => node.clientWidth <= 420 && node.scrollWidth <= node.clientWidth)
      )
      .toBe(true);
    expect(
      await frame.locator('[data-items]').evaluate(node => node.scrollWidth - node.clientWidth)
    ).toBeLessThanOrEqual(0);
    await evidence('tidy-fix-narrow');
    await page.setViewportSize({ width: 1280, height: 900 });
    await save.click();
    await expect(said).toHaveText('Rule saved: Bass has this color in every session.');
    await evidence('tidy-fix-color');
    await expect(marker).not.toBeChecked();

    // The changes are still there when the pop-up opens again.
    await page.goto(surface);
    await expect(row('Snare Verb')).toContainText('You changed its kind.', { timeout: 20_000 });
    await expect(row('Audio 3')).toContainText('→ Room mic');
    await expect(places).toHaveText(moved);

    // Apply names the ticked rows, and the version of the proposal they are from.
    await marker.uncheck();
    const record = JSON.parse(
      readFileSync(path.join(projectRoot, 'tidy/proposal-proposal-fix.state.json'), 'utf8')
    );
    const ticket = page.waitForRequest(
      sent => sent.method() === 'POST' && (sent.postData() || '').includes('create_task')
    );
    await apply.click();
    expect((await ticket).postDataJSON()).toMatchObject({
      template_id: 'apply',
      variables: {
        proposal_id: 'proposal-fix',
        proposal_revision: record.revision,
        selected_rows: '1-4',
        selected_count: 4
      }
    });
    expect(record.revision).toBeGreaterThan(5);

    // The page of rules shows what was saved here as the person's own.
    await frame.getByRole('button', { name: 'Edit rules' }).click();
    await expect(frame.locator('.word.is-yours')).toHaveText(/808/);
    await expect(frame.getByRole('button', { name: /^Color of Bass: pink/ })).toBeVisible();
    await evidence('tidy-fix-rules-page');
    expect(readFileSync(projectEntry, 'utf8')).toBe(project);
  } finally {
    removeStudioRules();
    await request.delete(`/api/workspaces/${workspace.id}`).catch(() => {});
  }
});

// A song that Tidy surveyed: no word places four of its tracks, so the assistant is
// shown them. No model runs here, so its answers are written ones.
const guessed = 'the REAPER Assistant guessed this kind.';
const shownTracks: FixtureTrack[] = [
  { name: 'Vox', kindOrder: 5, reason: 'Vocals: the name says "vox".' },
  { name: 'Kick', kindOrder: 1, reason: 'Drums: the name says "kick".' },
  ...['Audio 14', 'Shaker Loop', 'Pad Wash', 'Idea 3'].map(name => ({
    name,
    kindOrder: 0,
    reason: unplaced,
    instrument: name === 'Audio 14' ? 'VSTi: Serum (Xfer Records)' : '',
    assistant: 'shown' as const
  }))
];
const guessedTracks: FixtureTrack[] = [
  shownTracks[0],
  shownTracks[1],
  {
    ...shownTracks[2],
    kindOrder: 4,
    newName: 'Serum Lead',
    word: 'Serum',
    tickedPlace: 2,
    reason: `Keys: ${guessed}`,
    assistant: 'guess'
  },
  {
    ...shownTracks[3],
    kindOrder: 1,
    word: 'Shaker Loop',
    tickedPlace: 2,
    reason: `Drums: ${guessed}`,
    assistant: 'guess'
  },
  {
    ...shownTracks[4],
    kindOrder: 4,
    word: 'Pad Wash',
    tickedPlace: 2,
    reason: `Keys: ${guessed}`,
    assistant: 'guess'
  },
  { ...shownTracks[5], assistant: 'no_kind' }
];

test('a guess of the assistant is marked, starts unticked, and can become a change or a rule', async ({
  page,
  request
}) => {
  test.setTimeout(120_000);
  const rulesFile = path.join(pluginState, 'tidy-rules.json');
  const workspace = await createReviewedReaperWorkspace(
    request,
    `Tidy Guesses ${Date.now().toString(36)}`
  );
  try {
    const projectRoot = workspace.directory_references.find(
      (item: { id: string }) => item.id === workspace.shared_data.primary_directory_id
    ).path as string;
    const projectEntry = path.join(projectRoot, `${path.basename(projectRoot)}.rpp`);
    const project = readFileSync(projectEntry, 'utf8');
    mkdirSync(path.join(projectRoot, 'tidy'), { recursive: true, mode: 0o750 });
    const tracksID = keepTracks(projectRoot, projectEntry, shownTracks);
    const write = (tracks: FixtureTrack[], answered: boolean) =>
      writeProposal(
        projectRoot,
        projectEntry,
        'proposal-guess',
        '2026-12-23T12:00:00Z',
        tracks,
        [1, 0, 2, 3, 4, 5],
        [],
        3,
        tracksID,
        answered
      );
    write(shownTracks, false);
    expect((await request.post('/api/onboarding/skip')).ok()).toBeTruthy();
    const closeSetup = page.getByRole('button', { name: 'Close setup' });
    await page.addLocatorHandler(closeSetup, () => closeSetup.click());
    const evidence = async (name: string) => {
      const dir = process.env.ORI_MUSIC_REAPER_EVIDENCE_DIR;
      if (!dir) return;
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, `${name}.png`) });
    };

    const surface = `/workspaces/${encodeURIComponent(workspace.folder_slug)}?surface=${encodeURIComponent(tidySurfaceKey)}`;
    await page.goto(surface);
    const frame = page.frameLocator('iframe.workspace-surface-frame');
    const row = (name: string) =>
      frame.locator('.proposal-entry').filter({
        has: page
          .locator('.row-name > span:not(.row-label, .row-new, .row-guess)')
          .getByText(name, { exact: true })
      });
    const tick = (name: string) => row(name).getByRole('checkbox');
    const mark = (name: string) => row(name).getByText("Assistant's guess", { exact: true });
    const note = frame.locator('[data-assistant]');
    const said = frame.locator('.fix-said');
    const places = frame.locator('.row-place');
    const marker = frame.locator('.proposal-item').last().locator('input');
    const count = frame.locator('[data-count]');

    // The proposal is whole before the assistant answers, and says what it was shown.
    await expect(note).toContainText('The REAPER Assistant was shown 4 tracks', {
      timeout: 20_000
    });
    await expect(note).toContainText('Its guesses can still arrive, unticked');
    await expect(frame.getByText("Assistant's guess", { exact: true })).toHaveCount(0);
    await expect(row('Shaker Loop')).toContainText('The REAPER Assistant was shown this track.');
    await expect(row('Kick')).not.toContainText('Assistant');
    await expect(tick('Kick')).toBeChecked();
    await expect(row('Shaker Loop').getByRole('checkbox')).toHaveCount(0);
    await marker.uncheck();

    // The answers arrive while it is open. They start unticked, and the ticks stay.
    write(guessedTracks, true);
    await expect(mark('Shaker Loop')).toBeVisible({ timeout: 10_000 });
    await expect(note).toContainText('It guessed a kind for 3 tracks.');
    await expect(note).toContainText('It could not place 1 track.');
    await expect(count).toHaveText('2 of 6 selected');
    await expect(frame.locator('[data-message]')).toContainText(
      '3 guesses of the REAPER Assistant start unticked'
    );
    for (const name of ['Audio 14', 'Shaker Loop', 'Pad Wash']) {
      await expect(mark(name)).toBeVisible();
      await expect(tick(name)).not.toBeChecked();
      await expect(row(name)).toContainText('unticked, it changes nothing');
    }
    await expect(row('Audio 14')).toContainText('→ Serum Lead');
    await expect(row('Idea 3')).toContainText('was shown this track and could not place it');
    await expect(row('Idea 3').getByRole('checkbox')).toHaveCount(0);
    await expect(tick('Kick')).toBeChecked();
    await expect(marker).not.toBeChecked();
    // Only the tracks of a word change places; the guesses keep theirs.
    const before = ['1 → 2', '2 → 1', '3', '4', '5', '6', ''];
    await expect(places).toHaveText(before);
    await expect(row('Shaker Loop')).toContainText('If you tick it, it goes to place 2.');
    await evidence('tidy-guess-rows');

    // By keyboard: ticked, it goes with the drums, and the tick takes it back.
    await tick('Shaker Loop').focus();
    await page.keyboard.press('Space');
    await expect(tick('Shaker Loop')).toBeChecked();
    await expect(count).toHaveText('3 of 6 selected');
    await expect(places).toHaveText(['1 → 4', '2 → 1', '3', '4 → 2', '5', '6', '']);
    await page.keyboard.press('Space');
    await expect(places).toHaveText(before);

    // Saved as a rule, the word places the track, and it is a guess no longer.
    await row('Pad Wash')
      .getByRole('button', { name: /^Save .*as a rule/ })
      .press('Enter');
    const word = frame.getByRole('textbox', { name: 'Word that means Keys' });
    await expect(word).toBeFocused();
    await expect(word).toHaveValue('Pad Wash');
    expect(existsSync(rulesFile)).toBe(false);
    await word.fill('pad');
    await evidence('tidy-guess-rule');
    await word.press('Enter');
    await expect(said).toHaveText('Rule saved: “pad” is Keys in every session.');
    await expect(mark('Pad Wash')).toHaveCount(0);
    await expect(row('Pad Wash')).toContainText('Keys: the name says "pad".');
    await expect(tick('Pad Wash')).toBeChecked();
    await expect(mark('Shaker Loop')).toBeVisible();
    await expect(tick('Shaker Loop')).not.toBeChecked();
    expect(JSON.parse(readFileSync(rulesFile, 'utf8'))).toMatchObject({
      schema_version: 1,
      kinds: [{ id: 'keys', words_added: ['pad'] }]
    });
    await frame.getByRole('button', { name: /^Done with/ }).click();

    // Another kind is the person's own change, with a way back to the guess.
    await frame.getByRole('button', { name: 'Change Audio 14', exact: true }).click();
    const kind = frame.getByRole('combobox', { name: 'Kind of Audio 14' });
    await expect(kind.locator('option:checked')).toHaveText('Keys');
    await kind.selectOption('Bass');
    await expect(said).toHaveText(
      '"Audio 14" is Bass. The assistant\'s name “Serum Lead” went with its guess.'
    );
    await expect(row('Audio 14')).toContainText('You changed its kind.');
    await expect(mark('Audio 14')).toHaveCount(0);
    await expect(tick('Audio 14')).toBeChecked();
    await row('Audio 14').getByRole('button', { name: 'Put it back' }).click();
    await expect(said).toHaveText('"Audio 14" is as Tidy proposed it.');
    await expect(mark('Audio 14')).toBeVisible();
    await expect(tick('Audio 14')).not.toBeChecked();
    // A name of their own ticks the guess, and putting it back unticks it.
    const typed = frame.getByRole('textbox', { name: 'New name of Audio 14' });
    await typed.fill('Owner Lead');
    await typed.press('Enter');
    await expect(row('Audio 14')).toContainText('→ Owner Lead');
    await expect(mark('Audio 14')).toBeVisible();
    await expect(tick('Audio 14')).toBeChecked();
    await row('Audio 14').getByRole('button', { name: 'Put it back' }).click();
    await expect(tick('Audio 14')).not.toBeChecked();
    await kind.selectOption('Bass');
    await expect(said).toContainText('"Audio 14" is Bass.');
    await expect(row('Audio 14')).toContainText('You changed its kind.');
    await frame.getByRole('button', { name: /^Done with/ }).click();

    // It all fits a narrow pop-up.
    await page.setViewportSize({ width: 420, height: 900 });
    await expect
      .poll(() =>
        frame
          .locator('html')
          .evaluate(node => node.clientWidth <= 420 && node.scrollWidth <= node.clientWidth)
      )
      .toBe(true);
    expect(
      await frame.locator('[data-items]').evaluate(node => node.scrollWidth - node.clientWidth)
    ).toBeLessThanOrEqual(0);
    await row('Shaker Loop').scrollIntoViewIfNeeded();
    await evidence('tidy-guess-narrow');
    await page.setViewportSize({ width: 1280, height: 900 });

    // The guess is still there, unticked, when the pop-up opens again.
    await page.goto(surface);
    await expect(mark('Shaker Loop')).toBeVisible({ timeout: 20_000 });
    await expect(tick('Shaker Loop')).not.toBeChecked();
    await expect(row('Audio 14')).toContainText('You changed its kind.');

    // Apply leaves out the guess that nobody ticked, and takes it along when it is.
    await marker.uncheck();
    const applied = async () => {
      const ticket = page.waitForRequest(
        sent => sent.method() === 'POST' && (sent.postData() || '').includes('create_task')
      );
      await frame.getByRole('button', { name: 'Apply selected' }).click();
      return (await ticket).postDataJSON();
    };
    expect(await applied()).toMatchObject({
      template_id: 'apply',
      variables: { proposal_id: 'proposal-guess', selected_rows: '1-3,5', selected_count: 4 }
    });
    await tick('Shaker Loop').check();
    expect(await applied()).toMatchObject({
      template_id: 'apply',
      variables: { proposal_id: 'proposal-guess', selected_rows: '1-5', selected_count: 5 }
    });

    // Edit rules shows the word as the person's own.
    await frame.getByRole('button', { name: 'Edit rules' }).click();
    await expect(frame.locator('.word.is-yours')).toHaveText(/pad/);
    expect(readFileSync(projectEntry, 'utf8')).toBe(project);
  } finally {
    removeStudioRules();
    await request.delete(`/api/workspaces/${workspace.id}`).catch(() => {});
  }
});

// One file of rules for the studio, edited from two songs. A survey needs REAPER,
// so the proposal here is written.
test('session rules are edited on a page once for every song, by type of project', async ({
  page,
  request
}) => {
  test.setTimeout(120_000);
  const rulesFile = path.join(pluginState, 'tidy-rules.json');
  const run = Date.now().toString(36);
  const mixing = await createReviewedReaperWorkspace(request, `Rules Mix ${run}`);
  const production = await createReviewedReaperWorkspace(request, `Rules Beat ${run}`);
  const rootOf = (workspace: typeof mixing) =>
    workspace.directory_references.find(
      (item: { id: string }) => item.id === workspace.shared_data.primary_directory_id
    ).path as string;
  // The page and the type question leave this file alone. No survey runs here: the
  // plugin's own tests hold that one does too.
  const conventions = path.join(rootOf(mixing), 'conventions.md');
  const customised = `${readFileSync(conventions, 'utf8')}\ndrums = 1, 2, 3\n`;
  writeFileSync(conventions, customised);
  expect((await request.post('/api/onboarding/skip')).ok()).toBeTruthy();

  const open = async (target: Page, workspace: typeof mixing) => {
    const closeSetup = target.getByRole('button', { name: 'Close setup' });
    await target.addLocatorHandler(closeSetup, () => closeSetup.click());
    await target.goto(
      `/workspaces/${encodeURIComponent(workspace.folder_slug)}?surface=${encodeURIComponent(tidySurfaceKey)}`
    );
    const frame = target.frameLocator('iframe.workspace-surface-frame');
    await expect(frame.getByRole('button', { name: 'Edit rules' })).toBeVisible({
      timeout: 20_000
    });
    return frame;
  };
  const evidence = async (target: Page, name: string) => {
    const dir = process.env.ORI_MUSIC_REAPER_EVIDENCE_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    await target.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const other = await page.context().newPage();

  try {
    const frame = await open(page, mixing);
    const bar = frame.locator('[data-rules-bar]');
    const said = frame.locator('[data-rules-said]');
    const notice = frame.locator('[data-rules-notice]');
    const preview = frame.locator('[data-rules-preview]');
    const tab = (name: string) =>
      frame.locator('[data-rules-tabs]').getByRole('button', { name, exact: true });

    // The first survey of a project file asks its type, with nothing chosen.
    const survey = frame.getByRole('button', { name: 'Survey project' });
    const question = frame.locator('[data-type-question]');
    await expect(question).toBeHidden();
    await survey.click();
    await expect(question).toBeVisible();
    await expect(question.locator('[aria-pressed="true"]')).toHaveCount(0);
    await question.getByRole('button', { name: 'Mixing' }).click();
    await expect(frame.locator('[data-outcome]')).toContainText('Set up the required workspace');
    await expect(frame.locator('[data-type-name]')).toHaveText('Mixing');
    // The next survey asks Ori for its ticket straight away.
    const ticket = page.waitForRequest(
      sent => sent.method() === 'POST' && (sent.postData() || '').includes('create_task')
    );
    await survey.click();
    await ticket;
    await expect(question).toBeHidden();

    // The page needs no REAPER and no proposal, and opening it writes nothing.
    await frame.getByRole('button', { name: 'Edit rules' }).click();
    await expect(frame.getByRole('heading', { name: 'Session rules' })).toBeFocused();
    await expect(preview).toContainText('Sample tracks');
    expect(existsSync(rulesFile)).toBe(false);
    await expect(bar).toBeHidden();

    // Four changes: a color, then for Mixing the order, the case and a group.
    await frame.getByRole('button', { name: /^Color of Drums/ }).click();
    await frame.getByRole('button', { name: 'green', exact: true }).click();
    await expect(bar).toContainText('1 change not saved');
    await expect(preview.locator('.swatch').first()).toHaveCSS(
      'background-color',
      'rgb(76, 175, 122)'
    );
    await tab('Mixing').click();
    await frame.getByRole('button', { name: 'Move Vocals up' }).focus();
    for (let step = 0; step < 4; step++) await page.keyboard.press('Enter');
    await expect(frame.locator('.order-name').first()).toHaveText('Vocals');
    // The arrow is off at the top, so its pair has the focus.
    await expect(frame.getByRole('button', { name: 'Move Vocals down' })).toBeFocused();
    await frame.getByRole('radio', { name: /UPPER CASE/ }).check();
    await frame.getByRole('checkbox', { name: 'Group Drums' }).check();
    await expect(frame.getByRole('checkbox', { name: 'Group Reference' })).toHaveCount(0);
    await expect(bar).toContainText('4 changes not saved');
    await expect(preview.locator('li').first()).toContainText(/VOX|VOCAL/);
    await expect(preview).toContainText('new group');
    await evidence(page, 'tidy-rules-unsaved');

    // Leaving asks first.
    const back = frame.getByRole('button', { name: '← Project Tidy' });
    await back.click();
    await expect(bar).toContainText('Leave this page?');
    await frame.getByRole('button', { name: 'Stay' }).click();

    // The other song reads the rules before this save, so its own is refused.
    // It has a proposal, and no type: only the saved color can outdate that.
    const beatRoot = rootOf(production);
    writeProposal(
      beatRoot,
      path.join(beatRoot, `${path.basename(beatRoot)}.rpp`),
      'proposal-rules',
      '2026-08-28T12:00:00Z',
      sampleTracks,
      [1, 5, 2, 3, 4, 0]
    );
    const second = await open(other, production);
    await expect(second.locator('.proposal-item')).toHaveCount(7);
    await second.getByRole('button', { name: 'Edit rules' }).click();
    await second.getByRole('button', { name: /^Color of Bass/ }).click();
    await second.getByRole('button', { name: 'pink', exact: true }).click();
    await frame.getByRole('button', { name: 'Save rules' }).click();
    await expect(said).toContainText('Rules saved');
    const saved = readFileSync(rulesFile, 'utf8');
    expect(JSON.parse(saved)).toMatchObject({
      schema_version: 1,
      kinds: [{ id: 'drums', color: { red: 76, green: 175, blue: 122 } }],
      types: [
        {
          id: 'mixing',
          order: ['vocals', 'drums', 'bass', 'guitars', 'keys', 'bus_fx', 'reference'],
          name_style: 'upper',
          groups_on: ['drums']
        }
      ]
    });
    await second.getByRole('button', { name: 'Save rules' }).click();
    await expect(second.locator('[data-rules-notice]')).toContainText('Nothing was saved');
    expect(readFileSync(rulesFile, 'utf8')).toBe(saved);
    await evidence(other, 'tidy-rules-second-save-refused');
    await second.getByRole('button', { name: 'Reload rules' }).click();
    await expect(second.getByRole('button', { name: /^Color of Drums: green/ })).toBeVisible();
    await second
      .locator('[data-rules-tabs]')
      .getByRole('button', { name: 'Production', exact: true })
      .click();
    await expect(second.getByRole('checkbox', { name: 'Group Drums' })).not.toBeChecked();
    await expect(second.locator('.order-name').first()).toHaveText('Drums');
    await second.getByRole('button', { name: '← Project Tidy' }).click();
    await expect(second.locator('[data-message]')).toContainText('out of date', {
      timeout: 10_000
    });
    await expect(second.locator('.proposal-item')).toHaveCount(0);
    await evidence(other, 'tidy-rules-proposal-out-of-date');

    // A kind needs a name, a word belongs to one kind, and a removal asks.
    await tab('Every session').click();
    const names = frame.getByRole('textbox', { name: 'Name of this kind' });
    const discard = frame.getByRole('button', { name: 'Discard' });
    await names.first().fill('');
    await frame.getByRole('button', { name: 'Save rules' }).click();
    await expect(said).toContainText('A kind has no name');
    await discard.click();
    const word = frame.getByRole('textbox', { name: 'Add a word for Bass' });
    await word.fill('kick');
    await word.press('Enter');
    await expect(said).toContainText('moved from Drums to Bass');
    await discard.click();
    await frame.getByRole('button', { name: 'Remove Keys' }).click();
    await expect(frame.locator('.rules-ask')).toContainText('words go with it');
    await frame.getByRole('button', { name: 'Remove Keys' }).click();
    await expect(names).toHaveCount(6);
    await discard.click();
    await expect(names).toHaveCount(7);

    // Both screens fit a narrow pop-up.
    await back.click();
    const fits = () =>
      expect
        .poll(() =>
          frame
            .locator('html')
            .evaluate(node => node.clientWidth <= 420 && node.scrollWidth <= node.clientWidth)
        )
        .toBe(true);
    await page.setViewportSize({ width: 420, height: 900 });
    await fits();
    await frame.getByRole('button', { name: 'Edit rules' }).click();
    await expect(names.first()).toBeVisible();
    await fits();
    await tab('Mixing').click();
    await fits();
    await evidence(page, 'tidy-rules-narrow');
    await page.setViewportSize({ width: 1280, height: 900 });

    // A file that cannot be read is left as it is, and nothing is saved over it.
    writeFileSync(rulesFile, '{ not rules');
    await back.click();
    await frame.getByRole('button', { name: 'Edit rules' }).click();
    await expect(notice).toContainText('could not be read');
    await tab('Every session').waitFor();
    await expect(tab('Every session')).toBeDisabled();
    expect(readFileSync(rulesFile, 'utf8')).toBe('{ not rules');
    await evidence(page, 'tidy-rules-unreadable');
    writeFileSync(rulesFile, saved);
    await frame.getByRole('button', { name: 'Reload rules' }).click();
    await expect(notice).toBeHidden();
    await expect(tab('Every session')).toBeEnabled();

    expect(readFileSync(conventions, 'utf8')).toBe(customised);
  } finally {
    removeStudioRules();
    await other.close();
    for (const workspace of [mixing, production]) {
      await request.delete(`/api/workspaces/${workspace.id}`).catch(() => {});
    }
  }
});

// The song list of a Base, on its own page, where the owner gives songs their stage.
async function openBaseSongs(page: Page) {
  const { request } = page;
  // The review of a further song names the Base that the others are in.
  const reviewed = await request.post('/api/workspaces/group-requirement/home/review', {
    data: { template_id: templateID }
  });
  const homeID = (await reviewed.json()).group_requirement_review?.home_workspace_id;
  expect(homeID, await reviewed.text()).toBeTruthy();
  const library = `/api/workspaces/${homeID}/assistant-program/library`;
  const summary = await request.get(`${library}/summary`);
  expect(summary.ok(), await summary.text()).toBeTruthy();
  if (!(await summary.json()).initialized) {
    const review = await request.post(`${library}/initialize/review`, { data: {} });
    expect(review.ok(), await review.text()).toBeTruthy();
    const commit = await request.post(`${library}/initialize/commit`, {
      data: {
        review_token: (await review.json()).token,
        idempotency_key: 'tidy-library',
        confirm: true
      }
    });
    expect(commit.ok(), await commit.text()).toBeTruthy();
  }
  const home = await (await request.get(`/api/workspaces/${homeID}`)).text();
  const slug = /"folder_slug":\s*"([^"]+)"/.exec(home)?.[1];
  expect(slug, home).toBeTruthy();
  await page.goto(`/workspaces/${encodeURIComponent(slug!)}?panel=songs`);
  return async (name: string, stage: string) => {
    await page.getByRole('checkbox', { name: `Select ${name}`, exact: true }).check();
    await page.locator('#projectLibraryBulkStage').selectOption({ label: stage });
    await expect(page.locator('#projectLibraryBulkResultText')).toContainText(
      `Set stage to ${stage}`
    );
  };
}

test('the type question suggests a type from the stage that the song has in its Base', async ({
  page,
  request
}) => {
  test.setTimeout(150_000);
  const typesFile = path.join(pluginState, 'tidy-project-types.json');
  const run = Date.now().toString(36);
  const names = { a: `Stage Mix ${run}`, b: `Stage Song ${run}`, c: `Stage Plain ${run}` };
  const a = await createReviewedReaperWorkspace(request, names.a);
  const b = await createReviewedReaperWorkspace(request, names.b);
  const c = await createReviewedReaperWorkspace(request, names.c);
  expect((await request.post('/api/onboarding/skip')).ok()).toBeTruthy();
  const base = await page.context().newPage();
  const evidence = async (name: string) => {
    const dir = process.env.ORI_MUSIC_REAPER_EVIDENCE_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const frame = page.frameLocator('iframe.workspace-surface-frame');
  const survey = frame.getByRole('button', { name: 'Survey project' });
  const question = frame.locator('[data-type-question]');
  const reason = question.locator('[data-type-reason]');
  const chosen = frame.locator('[data-type-name]');
  const types = question.locator('[data-type-choices] button');
  const open = async (song: typeof a) => {
    await page.goto(
      `/workspaces/${encodeURIComponent(song.folder_slug)}?surface=${encodeURIComponent(tidySurfaceKey)}`
    );
    await expect(chosen).toHaveText('not chosen yet', { timeout: 20_000 });
  };
  // What a screen reader gets: the mark in the button's name, and the reason as its
  // description. No type is pressed beforehand.
  const suggests = async (type: string, others: string[], stage: string) => {
    const why = `${type} is suggested because this song's stage in the Base is ${stage}.`;
    await expect(reason).toHaveText(why, { timeout: 15_000 });
    await expect(reason).toBeVisible();
    await expect(
      question.getByRole('button', { name: `${type} Suggested`, exact: true })
    ).toHaveAccessibleDescription(why);
    for (const other of others) {
      await expect(question.getByRole('button', { name: other, exact: true })).toBeVisible();
    }
    await expect(types).toHaveCount(others.length + 1);
    await expect(question.locator('[aria-pressed="true"]')).toHaveCount(0);
  };
  const suggestsNothing = async (all: string[]) => {
    await expect(question).toBeVisible();
    await expect(reason).toBeHidden({ timeout: 15_000 });
    await expect(types).toHaveText(all);
    await expect(question.locator('[aria-describedby]')).toHaveCount(0);
  };

  try {
    for (const target of [page, base]) {
      const closeSetup = target.getByRole('button', { name: 'Close setup' });
      await target.addLocatorHandler(closeSetup, () => closeSetup.click());
    }
    const setStage = await openBaseSongs(base);
    await setStage(names.a, 'Mixing');
    await setStage(names.b, 'Writing');

    // Mixing is suggested, and saying no to the question keeps nothing.
    await open(a);
    await survey.click();
    await suggests('Mixing', ['Production'], 'Mixing');
    await expect(frame.locator('[data-type-title]')).toBeFocused();
    await evidence('tidy-type-suggested');
    await page.setViewportSize({ width: 420, height: 900 });
    await expect
      .poll(() =>
        frame
          .locator('html')
          .evaluate(node => node.clientWidth <= 420 && node.scrollWidth <= node.clientWidth)
      )
      .toBe(true);
    await evidence('tidy-type-suggested-narrow');
    await page.setViewportSize({ width: 1280, height: 900 });
    await question.getByRole('button', { name: 'Not now' }).click();
    await expect(question).toBeHidden();
    await expect(chosen).toHaveText('not chosen yet');
    expect(existsSync(typesFile)).toBe(false);

    // The stage moves in the Base while the question is open. The button that has the
    // focus keeps it.
    await survey.click();
    const production = question.getByRole('button', { name: /^Production/ });
    await production.focus();
    await setStage(names.a, 'Editing');
    await suggests('Production', ['Mixing'], 'Editing');
    await expect(production).toBeFocused();
    await setStage(names.a, 'Mastering');
    await suggests('Mixing', ['Production'], 'Mastering');
    await expect(production).toBeFocused();

    // One press keeps the suggested type, and the survey goes on.
    await page.bringToFront();
    await page.keyboard.press('Tab');
    await expect(question.getByRole('button', { name: /^Mixing/ })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(frame.locator('[data-outcome]')).toContainText('Set up the required workspace');
    await expect(chosen).toHaveText('Mixing');
    const kept = readFileSync(typesFile, 'utf8');
    expect(JSON.parse(kept)).toMatchObject({
      schema_version: 1,
      projects: [{ type_id: 'mixing' }]
    });

    // From here the stage asks, changes and marks nothing.
    await setStage(names.a, 'Writing');
    const ticket = page.waitForRequest(
      sent => sent.method() === 'POST' && (sent.postData() || '').includes('create_task')
    );
    await survey.click();
    await ticket;
    await expect(question).toBeHidden();
    await expect(chosen).toHaveText('Mixing');
    await frame.getByRole('button', { name: 'Change', exact: true }).click();
    await suggestsNothing(['Production', 'Mixing']);
    await expect(question.locator('[aria-pressed="true"]')).toHaveText('Mixing');
    expect(readFileSync(typesFile, 'utf8')).toBe(kept);

    // The press decides, whatever is suggested.
    await open(b);
    await survey.click();
    await suggests('Production', ['Mixing'], 'Writing');
    await question.getByRole('button', { name: 'Mixing', exact: true }).click();
    await expect(chosen).toHaveText('Mixing');

    // With no stage the question is what it was before there were suggestions.
    await open(c);
    await survey.click();
    await suggestsNothing(['Production', 'Mixing']);
    await evidence('tidy-type-no-stage');
    await question.getByRole('button', { name: 'Not now' }).click();

    // The owner's own type with the stage's name comes before the standard one.
    await frame.getByRole('button', { name: 'Edit rules' }).click();
    await frame.getByRole('button', { name: '+ Add a type' }).click();
    await frame.getByRole('textbox', { name: 'Name of this type' }).fill('Mastering');
    await frame.getByRole('button', { name: 'Save rules' }).click();
    await expect(frame.locator('[data-rules-said]')).toContainText('Rules saved');
    await frame.getByRole('button', { name: '← Project Tidy' }).click();
    await setStage(names.c, 'Mastering');
    await survey.click();
    await suggests('Mastering', ['Production', 'Mixing'], 'Mastering');
    await evidence('tidy-type-own-suggested');
    await setStage(names.c, 'Mixing');
    await suggests('Mixing', ['Production', 'Mastering'], 'Mixing');
    await setStage(names.c, 'Unknown');
    await suggestsNothing(['Production', 'Mixing', 'Mastering']);
  } finally {
    removeStudioRules();
    await base.close();
    for (const workspace of [a, b, c]) {
      await request.delete(`/api/workspaces/${workspace.id}`).catch(() => {});
    }
  }
});
