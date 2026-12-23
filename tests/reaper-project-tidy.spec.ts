import { test, expect } from '@playwright/test';
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const templateID = 'plugin:reaper-plugin:reaper-song';
const tidySurfaceKey = 'plugin:reaper-plugin:reaper-live-control:project-tidy';

// The script starts a disposable Ori and installs both plugins: a Reaper Song
// belongs to a Music Production Base.
test.skip(
  process.env.ORI_MUSIC_REAPER_ACCEPTANCE !== '1',
  'run ./scripts/reaper-demo.sh test --suite tidy --reaper-source DIR --music-source DIR'
);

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

// The report of a pass over every row that skipped the first `renamed` tracks.
function writeReport(
  projectRoot: string,
  proposalID: string,
  createdAt: string,
  renamed: number,
  order: { status: string; reason?: string }
) {
  const tidyRoot = path.join(projectRoot, 'tidy');
  const proposalStatePath = path.join(tidyRoot, `proposal-${proposalID}.state.json`);
  const proposalState = JSON.parse(readFileSync(proposalStatePath, 'utf8'));
  const plan = JSON.parse(readFileSync(path.join(tidyRoot, `plan-${proposalID}.json`), 'utf8'));
  const items = plan.items.map((item: { id: string; verb: string }, index: number) => ({
    id: item.id,
    verb: item.verb,
    ...(index < renamed
      ? { status: 'skipped', reason: 'The track was renamed since the proposal' }
      : { status: 'applied' })
  }));
  const changed = renamed < items.length;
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
  // The group row of its kind takes the track along.
  joins?: boolean;
  // And that is all there is to do on it: it has its color and its name.
  groupOnly?: boolean;
};

// A row for a new group of one kind.
type FixtureGroup = { name: string; kindOrder: number };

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

const groupTracks: FixtureTrack[] = [
  { name: 'Kick', kindOrder: 1, joins: true, reason: 'Drums: the name says "kick".' },
  {
    name: 'Snare',
    kindOrder: 1,
    joins: true,
    groupOnly: true,
    reason: 'Drums: the name says "snare". Joins the new group "Drums" if its row is ticked.'
  },
  { name: 'Guitars', kindOrder: 3, depth: 1, reason: 'Guitars: the name says "guitars".' },
  { name: 'Gtr L', kindOrder: 3, depth: -1, reason: 'Guitars: the name says "gtr".' },
  { name: 'Vox', kindOrder: 5, reason: 'Vocals: the name says "vox".' },
  {
    name: 'Gtr R',
    kindOrder: 3,
    reason:
      'Guitars: the name says "gtr". Left alone: would change the sound. The group "Guitars" has the effect "ReaComp".'
  }
];

function trackGUID(index: number) {
  return `{${String(index + 1).padStart(8, '0')}-0000-4000-8000-000000000000}`;
}

// order holds the current index of the track that belongs at each place while no
// group row is ticked.
function writeProposal(
  projectRoot: string,
  projectEntry: string,
  id: string,
  createdAt: string,
  tracks: FixtureTrack[],
  order: number[],
  groups: FixtureGroup[] = []
) {
  const groupRows = groups.map(group => ({
    item_id: `group-${kinds[group.kindOrder]}`,
    type: 'group',
    label: 'New group',
    name: group.name,
    new_color: kindColors[group.kindOrder],
    kind: kinds[group.kindOrder],
    kind_order: group.kindOrder,
    reason: 'Loose tracks go into a new, empty group.'
  }));
  const rows = tracks.map((track, index) => ({
    ...(track.kindOrder ? { item_id: `track-${index + 1}` } : {}),
    ...(track.kindOrder && !track.groupOnly ? { new_color: kindColors[track.kindOrder] } : {}),
    joins: track.joins,
    group_only: track.groupOnly,
    type: 'track',
    track_guid: trackGUID(index),
    name: track.name,
    new_name: track.newName,
    depth: track.depth,
    kind: kinds[track.kindOrder],
    kind_order: track.kindOrder,
    place: index + 1,
    new_place: order.indexOf(index) + 1,
    reason: track.reason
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
    schema_version: 3,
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
      movable: placed.map(row => row.track_guid),
      groups: []
    },
    items: [
      ...groupRows.map(row => ({
        id: row.item_id,
        verb: 'group_tracks',
        target: {},
        payload: {
          new_name: row.name,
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
    schema_version: 3,
    proposal_id: id,
    created_at: createdAt,
    status: 'open',
    already_tidy: false,
    plan_file: `plan-${id}.json`,
    summary_file: `proposal-${id}.md`,
    unplaced_count: tracks.length - placed.length,
    rows: [...groupRows, ...rows, marker]
  };
  writeProposalFiles(projectRoot, id, plan, record);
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
    summary_file: `proposal-${id}.md`,
    rows: [
      {
        type: 'track',
        track_guid: trackGUID(2),
        name: 'Gtr R',
        kind: 'guitars',
        kind_order: 3,
        place: 3,
        new_place: 3,
        stays: true,
        reason: 'the name says "gtr" The group "Guitars" has the effect "ReaComp".'
      }
    ]
  });
}

function writeProposalFiles(projectRoot: string, id: string, plan: object | null, record: object) {
  const tidyRoot = path.join(projectRoot, 'tidy');
  mkdirSync(tidyRoot, { recursive: true, mode: 0o750 });
  const files: Array<[string, string]> = [
    [`proposal-${id}.md`, '# REAPER tidy-up proposal\n'],
    [`proposal-${id}.state.json`, JSON.stringify(record, null, 2) + '\n']
  ];
  if (plan) files.unshift([`plan-${id}.json`, JSON.stringify(plan, null, 2) + '\n']);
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
      [0, 1, 2, 3, 5, 4],
      [{ name: 'Drums', kindOrder: 1 }]
    );
    await expect(rows).toHaveCount(8, { timeout: 15_000 });
    await expect(rows.first()).toContainText('New group');
    await expect(rows.first()).toContainText('Drums');
    await expect(colors(0)).toHaveCount(1);
    await expect(colors(0)).toHaveCSS('background-color', 'rgb(220, 68, 64)');
    await expect(frame.locator('[data-message]')).toContainText('Groups start unticked');
    await expect(rows.nth(6)).toContainText('Left alone: would change the sound');
    await expect(boxes.first()).not.toBeChecked();
    await expect(boxes.nth(2)).toBeDisabled();
    await expect(frame.locator('[data-count]')).toHaveText('6 of 7 selected');
    await expect(places).toHaveText(['new', '1', '2', '3', '4', '5 → 6', '6 → 5', '']);
    await boxes.first().check();
    await expect(boxes.nth(2)).toBeEnabled();
    await expect(frame.locator('[data-count]')).toHaveText('8 of 8 selected');
    await expect(places).toHaveText([
      'new → 1',
      '1 → 2',
      '2 → 3',
      '3 → 4',
      '4 → 5',
      '5 → 7',
      '6',
      ''
    ]);
    if (evidenceDir) {
      await page.screenshot({ path: path.join(evidenceDir, 'tidy-groups.png'), fullPage: true });
    }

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
    writeReport(projectRoot, 'proposal-002', '2026-08-28T12:03:00Z', 120, { status: 'applied' });
    await expect(frame.locator('[data-report-summary]')).toContainText(
      '183 applied, 120 skipped. Tracks were put in order.',
      { timeout: 10_000 }
    );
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
    writeReport(projectRoot, 'proposal-003', '2026-08-28T12:05:00Z', 6, {
      status: 'skipped',
      reason: 'The track order or a group changed since the proposal'
    });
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
