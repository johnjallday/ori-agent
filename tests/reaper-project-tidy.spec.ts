import { test, expect } from '@playwright/test';
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const pluginPath = process.env.ORI_REAPER_PLUGIN_PATH;
// A Reaper Song belongs to a Music Production Base, which this plugin provides.
const musicPath = process.env.ORI_MUSIC_PLUGIN_PATH;
const pluginName = 'reaper-plugin';
const musicName = 'music-project-management';
const templateID = 'plugin:reaper-plugin:reaper-song';
const tidySurfaceKey = 'plugin:reaper-plugin:reaper-live-control:project-tidy';

test.skip(
  !pluginPath || !musicPath,
  'set ORI_REAPER_PLUGIN_PATH and ORI_MUSIC_PLUGIN_PATH to the coordinated plugin sources'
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

function writeReport(projectRoot: string, proposalID: string, itemID: string) {
  const tidyRoot = path.join(projectRoot, 'tidy');
  const proposalStatePath = path.join(tidyRoot, `proposal-${proposalID}.state.json`);
  const proposalState = JSON.parse(readFileSync(proposalStatePath, 'utf8'));
  proposalState.status = 'apply_skipped';
  writeFileSync(proposalStatePath, JSON.stringify(proposalState, null, 2) + '\n', { mode: 0o600 });
  const result = {
    schema_version: 2,
    plan_id: proposalID,
    project_change_count_before: 5,
    project_change_count_after: 5,
    order: {
      status: 'skipped',
      reason: 'The track order or a group changed since the proposal'
    },
    items: [
      {
        id: itemID,
        verb: 'tidy_track',
        status: 'skipped',
        reason: 'The track was renamed since the proposal'
      }
    ]
  };
  const record = {
    schema_version: 2,
    proposal_id: proposalID,
    created_at: '2026-08-28T12:04:00Z',
    outcome: 'fully_skipped',
    result_file: `apply-result-${proposalID}.json`,
    markdown_file: `report-${proposalID}.md`,
    project_change_count_before: 5,
    project_change_count_after: 5,
    order: result.order,
    items: result.items
  };
  writeFileSync(path.join(tidyRoot, record.result_file), JSON.stringify(result, null, 2) + '\n', {
    mode: 0o600
  });
  writeFileSync(
    path.join(tidyRoot, record.markdown_file),
    '# REAPER tidy-up report\n\nRun a fresh survey.\n\nREAPER was not changed, so there is nothing to undo.\n',
    { mode: 0o600 }
  );
  writeFileSync(
    path.join(tidyRoot, `report-${proposalID}.state.json`),
    JSON.stringify(record, null, 2) + '\n',
    { mode: 0o600 }
  );
}

type FixtureTrack = {
  name: string;
  // The place of the track's kind in the standard, from 1; 0 when no word places it.
  kindOrder: number;
  reason: string;
  newName?: string;
  depth?: number;
};

const kinds = ['', 'drums', 'bass', 'guitars', 'keys', 'vocals'];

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

function trackGUID(index: number) {
  return `{${String(index + 1).padStart(8, '0')}-0000-4000-8000-000000000000}`;
}

// order holds the current index of the track that belongs at each place.
function writeProposal(
  projectRoot: string,
  projectEntry: string,
  id: string,
  createdAt: string,
  tracks: FixtureTrack[],
  order: number[]
) {
  const color = { red: 55, green: 126, blue: 230 };
  const rows = tracks.map((track, index) => ({
    ...(track.kindOrder ? { item_id: `track-${index + 1}`, new_color: color } : {}),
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
  const placed = rows.filter(row => row.kind_order > 0);
  const plan = {
    schema_version: 2,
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
      movable: placed.map(row => row.track_guid)
    },
    items: placed.map(row => ({
      id: row.item_id,
      verb: 'tidy_track',
      target: { track_guid: row.track_guid, snapshot_name: row.name },
      payload: {
        new_name: row.new_name,
        color,
        move: row.place !== row.new_place || undefined
      },
      reason: row.reason
    }))
  };
  const record = {
    schema_version: 2,
    proposal_id: id,
    created_at: createdAt,
    status: 'open',
    already_tidy: false,
    plan_file: `plan-${id}.json`,
    summary_file: `proposal-${id}.md`,
    unplaced_count: tracks.length - placed.length,
    rows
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

function writeProposalFiles(projectRoot: string, id: string, plan: object, record: object) {
  const tidyRoot = path.join(projectRoot, 'tidy');
  mkdirSync(tidyRoot, { recursive: true, mode: 0o750 });
  const files: Array<[string, string]> = [
    [`plan-${id}.json`, JSON.stringify(plan, null, 2) + '\n'],
    [`proposal-${id}.md`, '# REAPER tidy-up proposal\n'],
    [`proposal-${id}.state.json`, JSON.stringify(record, null, 2) + '\n']
  ];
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
  await request.delete(`/api/plugins/${pluginName}`).catch(() => {});
  await request.delete(`/api/plugins/${musicName}`).catch(() => {});
  const musicInstall = await request.post('/api/plugins/install', {
    data: { source: musicPath, format: 'claude', confirm: true }
  });
  expect(musicInstall.ok(), await musicInstall.text()).toBeTruthy();
  expect((await request.post(`/api/plugins/${musicName}/enable`)).ok()).toBeTruthy();
  const install = await request.post('/api/plugins/install', {
    data: { source: pluginPath, confirm: true }
  });
  expect(install.ok(), await install.text()).toBeTruthy();
  expect((await request.post(`/api/plugins/${pluginName}/enable`)).ok()).toBeTruthy();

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
    await expect(rows).toHaveCount(6, { timeout: 15_000 });
    await expect(places).toHaveText(['1 → 6', '2 → 1', '3', '4', '5', '6 → 2']);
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

    // By keyboard. An unticked row keeps its slot, and the panel's poll, every
    // two seconds, leaves it unticked.
    const boxes = frame.locator('.proposal-item input');
    await boxes.nth(1).focus();
    await page.keyboard.press('Space');
    await expect(places).toHaveText(['1 → 6', '2', '3', '4', '5', '6 → 1']);
    await page.waitForTimeout(4_500);
    await expect(boxes.nth(1)).not.toBeChecked();
    await expect(frame.locator('[data-count]')).toHaveText('4 of 5 selected');
    for (const box of await boxes.all()) await box.uncheck();
    await expect(apply).toBeDisabled();
    await frame.getByRole('button', { name: 'Dismiss' }).click();
    await expect(frame.locator('[data-outcome]')).toContainText('REAPER was not changed');

    // A session of 300 tracks takes more than one message to the panel.
    const longSession = Array.from({ length: 300 }, (_, index) => {
      const vocal = index % 2 === 0;
      return {
        name: `${vocal ? 'Vox' : 'Kick'} ${index + 1} ${'long name '.repeat(8)}`.trim(),
        kindOrder: vocal ? 5 : 1,
        reason: vocal ? 'Vocals: the name says "vox".' : 'Drums: the name says "kick".'
      };
    });
    const indexes = longSession.map((_, index) => index);
    writeProposal(projectRoot, projectEntry, 'proposal-002', '2026-08-28T12:03:00Z', longSession, [
      ...indexes.filter(index => index % 2),
      ...indexes.filter(index => index % 2 === 0)
    ]);
    await expect(rows).toHaveCount(300, { timeout: 10_000 });
    await expect(rows.last()).toContainText('Kick 300');
    await expect(places.last()).toHaveText('300 → 150');
    await expect(frame.locator('[data-count]')).toHaveText('300 of 300 selected');
    for (const width of [1280, 420]) {
      await page.setViewportSize({ width, height: 900 });
      expect(
        await frame.locator('html').evaluate(root => root.scrollWidth - root.clientWidth)
      ).toBeLessThanOrEqual(0);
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

    writeReport(projectRoot, 'proposal-002', 'track-1');
    await expect(frame.getByRole('heading', { name: 'Fresh survey needed' })).toBeVisible({
      timeout: 10_000
    });
    await expect(frame.locator('.report-item.is-skipped')).toContainText('Vox 1');
    await expect(frame.locator('.report-item.is-skipped')).toContainText('was renamed');
    await expect(frame.locator('[data-report-summary]')).toContainText('No track was moved');
    // Nothing changed, so an undo would take back the person's own last step.
    await expect(frame.locator('[data-undo-note]')).toBeHidden();
    const noteResponse = await request.post(`/api/workspaces/${workspace.id}/notes`, {
      data: {
        name: 'REAPER tidy-up report · proposal-002',
        content: readFileSync(path.join(projectRoot, 'tidy', 'report-proposal-002.md'), 'utf8')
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
    expect(statSync(projectEntry).mtimeMs).toBe(projectMtime);
  } finally {
    await request.delete(`/api/plugins/${pluginName}`).catch(() => {});
    await request.delete(`/api/plugins/${musicName}`).catch(() => {});
    await request.delete(`/api/workspaces/${workspace.id}`).catch(() => {});
  }
});
