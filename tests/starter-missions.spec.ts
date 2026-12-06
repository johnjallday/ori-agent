import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

/**
 * The Quests list, golden path (tasks/prd-starter-missions.md, reshaped by
 * tasks/prd-mission-quest-folder-refocus.md and tasks/prd-quests-one-list.md).
 *
 * There are no tiers: one list, "Things to try", behind Home's Quests button. A
 * "Next up" card shows the server's pick, and the rest are rows beneath it. In
 * list order the firsts are Meet your assistant, Set up your notes, Show your
 * assistant a folder, See what your assistant found, Plan my first day, Read
 * your first Daily Brief, the notes' first week, and the two the host may leave
 * out (Scan recent apps, Add weather).
 *
 * Run against a FRESH isolated sandbox, serially:
 *   ./scripts/smoke.sh serve 8947 starter-e2e      (in another terminal)
 *   ./scripts/e2e.sh --port 8947 tests/starter-missions.spec.ts -- --workers=1
 *
 * A sandbox that already hired an assistant or finished a quest cannot show
 * the path from the start, so the first test refuses a used sandbox rather
 * than passing on stale state.
 *
 * What only a browser proves, and so what is here:
 *   - With no HQ, Next up is the first quest that has a fix for its lock (Set up
 *     your notes, also after Not now): it says Locked, and its one action,
 *     Build My HQ, opens the HQ card in the drawer.
 *   - A built HQ opens it, and the list beneath names what else can start, what
 *     still waits (and why) and, folded under "N done", what is finished.
 *   - Do this later moves Next up on; a put-off quest is an ordinary open row.
 *     Show your assistant a folder's Start opens the one-card chooser (not the
 *     chat chooser) and scrubs the quest parameter.
 *   - The first-day plan completes Connect one source; the brief completes
 *     Read your first Daily Brief.
 * Meet your assistant is the hire, made here through the API;
 * tests/personal-assistant-foundation.spec.ts drives it in the browser. The rest
 * of Show your assistant a folder and See what your assistant found (a scan, an
 * offer, a workspace, the first look) need folders under the server's own HOME
 * and a model, which `scripts/smoke.sh showfolder` seeds and drives and
 * tests/one-card-folder-setup.spec.ts covers.
 */

test.describe.configure({ mode: 'serial' });

// Messages the app logs on any fresh sandbox, unrelated to this feature: the
// update checker has no network, and some pages probe resources a fresh
// install does not have. The last one is the workspace page's setup monitor:
// a poll it had in flight is cut off when a test leaves My HQ for Home, and
// whether one is in flight at that moment is a matter of timing. Anything else
// is a failure.
const KNOWN_NOISE = [
  /Failed to load resource/,
  /Error checking for updates/,
  /Failed to monitor task execution: TypeError: Failed to fetch/
];

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (!KNOWN_NOISE.some(pattern => pattern.test(text))) errors.push(`console: ${text}`);
  });
  return errors;
}

type Mission = {
  id: string;
  order: number;
  status: string;
  title: string;
  section?: string;
  in_progress?: boolean;
  progress?: number;
};

async function missions(request: APIRequestContext): Promise<Mission[]> {
  const res = await request.get('/api/progression');
  expect(res.ok()).toBeTruthy();
  return ((await res.json()).missions || []) as Mission[];
}

async function missionStatus(request: APIRequestContext, id: string): Promise<string> {
  return (await missions(request)).find(mission => mission.id === id)?.status || '';
}

// The Quests button's summary beside its label, as the server's own list says
// it: "· N/M" over the firsts, or "· All complete". M is read from the server
// because the last two firsts are left out when the host cannot report recent
// apps or has no weather provider.
// The button counts the week once a weekly quest applies (quests-this-week
// FR34), and the firsts otherwise.
async function expectedSummary(request: APIRequestContext): Promise<string> {
  const list = await missions(request);
  const weekly = list.filter(mission => mission.section === 'this_week');
  if (weekly.length) {
    const earned = weekly.filter(mission => mission.status === 'completed').length;
    return `· ${earned}/${weekly.length} this week`;
  }
  const firsts = list.filter(mission => (mission.section || 'firsts') === 'firsts');
  const done = firsts.filter(mission => mission.status === 'completed').length;
  return done === firsts.length ? '· All complete' : `· ${done}/${firsts.length}`;
}

async function firstsCount(request: APIRequestContext): Promise<number> {
  return (await missions(request)).filter(mission => (mission.section || 'firsts') === 'firsts')
    .length;
}

async function expectSummary(page: Page, request: APIRequestContext) {
  const trigger = page.locator('#cockpitQuestsToggle');
  await expect(trigger).toContainText('Quests');
  await expect(trigger.locator('[data-role="quests-summary"]')).toHaveText(
    await expectedSummary(request)
  );
}

// No tier chrome anywhere in the flyout: no tier name, progress line, meter,
// Collapse control or "Mission 0N" kicker, and none of the old tier words.
async function expectNoTierChrome(page: Page) {
  for (const role of ['tier-name', 'progress-label', 'progress-count', 'dismiss']) {
    await expect(page.locator(`#questLog [data-role="${role}"]`)).toHaveCount(0);
  }
  await expect(page.locator('#questLog')).not.toContainText(
    /Mission 0\d|Tier \d|Getting Started|Daily loop|Starter/
  );
}

function questRows(page: Page) {
  return page.locator(
    '[data-section="firsts"] [data-role="quests"] .quest-item:not(.quest-done-line)'
  );
}

async function openQuests(page: Page) {
  await page.goto('/');
  const toggle = page.locator('#cockpitQuestsToggle');
  await expect(toggle).toBeVisible({ timeout: 20000 });
  // The assistant drawer reopens from tab storage and can sit over the header;
  // close it so the Quests toggle is what the click reaches.
  const drawerClose = page.locator('#personalAssistantClose');
  if (await drawerClose.isVisible().catch(() => false)) await drawerClose.click();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  const card = page.locator('[data-role="first-mission"]');
  await expect(card).toBeVisible({ timeout: 15000 });
  return card;
}

async function expectNoHorizontalScroll(page: Page) {
  const width = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth,
    viewport: window.innerWidth
  }));
  expect(width.page).toBeLessThanOrEqual(width.viewport + 1);
}

// Meet your assistant completes from the hire. The notes, the folder and the
// plan need the HQ: with none built, Next up is the first of them that has a
// fix, Set up your notes. The card says Locked and offers Build My HQ, never
// the chooser, and pressing it opens the drawer on the HQ card, even after Not
// now (FR21, FR22).
test('a fresh hire sees Set up your notes locked behind the HQ, and Build My HQ opens its card', async ({
  page,
  request
}) => {
  const errors = watchErrors(page);
  await request.post('/api/onboarding/skip');

  const assistant = (await (await request.get('/api/personal-assistant')).json())
    .personal_assistant;
  test.skip(
    assistant?.state !== 'needs_hire',
    'this spec needs a fresh sandbox: the assistant is already hired'
  );
  const hire = await request.post('/api/personal-assistant/hire', {
    data: {
      request_id: `e2e-hire-${Date.now()}`,
      if_version: assistant.state_version ?? 0,
      display_name: 'Atlas',
      mandate: 'Keep my week organised.',
      focus_areas: ['plan_my_day']
    }
  });
  expect(hire.ok(), await hire.text()).toBeTruthy();

  // Not now on the HQ card defers it. The quests that need it stay locked.
  await page.goto('/?panel=today');
  await expect(page.locator('#personalAssistantHQCard')).toBeVisible({ timeout: 20000 });
  await page.locator('#personalAssistantHQNotNow').click();

  const card = await openQuests(page);
  await expect(card.locator('[data-role="first-mission-kicker"]')).toHaveText('Next up');
  await expect(card.locator('[data-role="first-mission-title"]')).toHaveText('Set up your notes');
  await expect(card.locator('[data-role="first-mission-status"]')).toHaveText('Locked');
  await expect(card.locator('[data-role="first-mission-reward"]')).toHaveText('+3 Craft');
  await expect(card.locator('[data-role="first-mission-why"]')).toContainText(
    'After you build your HQ'
  );
  await expect(card.locator('[data-role="first-mission-skip"]')).toBeHidden();
  const fix = card.locator('[data-role="first-mission-action"]');
  await expect(fix).toContainText('Build My HQ');
  // One list, no tiers: the button says how many firsts are done, and the
  // quests that wait on the HQ are listed beneath with the reason and the fix.
  await expectSummary(page, request);
  await expectNoTierChrome(page);
  const section = page.locator('[data-section="firsts"]');
  await expect(section.locator('.quest-section-title')).toHaveText('Things to try');
  const folderRow = questRows(page).filter({ hasText: 'Show your assistant a folder' });
  await expect(folderRow).toHaveClass(/quest-item-locked/);
  await expect(folderRow).toContainText('After you build your HQ');
  await expect(folderRow.locator('.quest-fix')).toHaveText('Build My HQ');
  await expect(folderRow.locator('a')).toHaveCount(0);

  await fix.click();
  await expect(page.locator('#personalAssistantHQCard')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#personalAssistantHQHeadline')).toContainText('home base');
  // Never the folder chooser while locked, and no raw 409.
  await expect(page.locator('#personalAssistantFolderChooser')).toBeHidden();
  expect(await missionStatus(request, 'pa-show-folder')).toBe('available');

  await page.setViewportSize({ width: 400, height: 860 });
  await expectNoHorizontalScroll(page);
  expect(errors).toEqual([]);
});

test('a built HQ opens the firsts, and the list beneath says what waits and what is done', async ({
  page,
  request
}) => {
  test.skip(
    (await missionStatus(request, 'pa-meet-assistant')) !== 'completed',
    'needs the hire from the earlier test'
  );
  const errors = watchErrors(page);
  const hired = (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  const hq = await request.post('/api/personal-assistant/hq', {
    data: {
      request_id: `e2e-hq-${Date.now()}`,
      if_version: hired.state_version ?? 0,
      name: 'Demo HQ'
    }
  });
  expect(hq.ok(), await hq.text()).toBeTruthy();

  // The HQ is built, so the notes can start: Next up is Set up your notes, with
  // no state word (it is neither locked nor under way) and what it pays.
  const card = await openQuests(page);
  await expect(card.locator('[data-role="first-mission-kicker"]')).toHaveText('Next up');
  await expect(card.locator('[data-role="first-mission-title"]')).toHaveText('Set up your notes');
  await expect(card.locator('[data-role="first-mission-status"]')).toBeHidden();
  await expect(card.locator('[data-role="first-mission-reward"]')).toHaveText('+3 Craft');
  await expect(card.locator('[data-role="first-mission-action"]')).toHaveAttribute(
    'href',
    '/?quest=second-brain'
  );
  await expect(card.locator('[data-role="first-mission-skip"]')).toHaveText('Do this later');
  // No offer yet, so the card carries no inline question.
  await expect(card.locator('[data-role="first-mission-offer"]')).toBeHidden();

  // The button says how many firsts are done, never a tier's name.
  await expectSummary(page, request);
  await expectNoTierChrome(page);

  // Beneath the card: the section, its count, and the open quests in list order.
  const section = page.locator('[data-section="firsts"]');
  await expect(section.locator('.quest-section-title')).toHaveText('Things to try');
  await expect(section.locator('.quest-section-count')).toHaveText(
    `1 of ${await firstsCount(request)} done`
  );
  const rows = questRows(page);
  // The quests that can start are links, each with what it pays.
  for (const [title, href] of [
    ['Show your assistant a folder', '/?quest=show-folder'],
    ['Plan my first day', '/?quest=plan-first-day'],
    ['Read your first Daily Brief', /^\/workspaces\/[a-z0-9-]+\?station=daily-brief$/]
  ] as const) {
    const row = rows.filter({ hasText: title });
    await expect(row).toHaveCount(1);
    await expect(row).not.toHaveClass(/quest-item-locked/);
    await expect(row.locator('.quest-reward')).toHaveText('+7 Craft');
    await expect(row.locator('a.quest-title')).toHaveAttribute('href', href);
  }
  // The ones that wait say what they wait for, and a locked row offers no link,
  // no fix (the lock's fix, the HQ, is done) and no Skip.
  for (const [title, reason] of [
    ['See what your assistant found', 'After you show a folder'],
    ['Capture your first note', 'After you set up your notes'],
    ['Save your first Journal', 'After you set up your notes'],
    ['Give Ori a project', 'After you set up your notes']
  ] as const) {
    const row = rows.filter({ hasText: title });
    await expect(row).toContainText(reason);
    await expect(row).toHaveClass(/quest-item-locked/);
    await expect(row.locator('a, button')).toHaveCount(0);
  }
  await expect(rows.filter({ hasText: 'Build My HQ' })).toHaveCount(0);
  // Rows carry no Skip: putting a quest off is the card's "Do this later".
  await expect(rows.getByRole('button')).toHaveCount(0);
  // The card's quest is not repeated beneath it.
  await expect(rows.locator('.quest-title', { hasText: /^Set up your notes$/ })).toHaveCount(0);

  // The finished quest, Meet your assistant, is folded into one "✓ 1 done" row.
  await expect(rows.filter({ hasText: 'Meet your assistant' })).toHaveCount(0);
  const doneLine = section.locator('.quest-done-line');
  await expect(doneLine).toContainText('1 done');
  await doneLine.locator('.quest-done-toggle').click();
  const doneRow = section.locator('.quest-item-done');
  await expect(doneRow).toHaveCount(1);
  await expect(doneRow).toContainText('Meet your assistant');
  await expect(doneRow.locator('.quest-reward')).toHaveCount(0);
  await doneLine.locator('.quest-done-toggle').click();
  await expect(section.locator('.quest-item-done')).toHaveCount(0);

  await page.setViewportSize({ width: 400, height: 860 });
  await expect(card).toBeVisible();
  await expectNoHorizontalScroll(page);
  expect(errors).toEqual([]);
});

test('Do this later moves Next up on, and Show your assistant a folder opens the one-card chooser', async ({
  page,
  request
}) => {
  test.skip(
    (await missionStatus(request, 'pa-show-folder')) !== 'available',
    'needs the HQ from the earlier test'
  );
  const errors = watchErrors(page);
  const card = await openQuests(page);
  await expect(card.locator('[data-role="first-mission-title"]')).toHaveText('Set up your notes');

  // Putting the notes off moves Next up to the next quest that can start.
  await card.locator('[data-role="first-mission-skip"]').click();
  await expect(card.locator('[data-role="first-mission-title"]')).toHaveText(
    'Show your assistant a folder'
  );
  await expect(card.locator('[data-role="first-mission-kicker"]')).toHaveText('Next up');
  await expect(card.locator('[data-role="first-mission-reward"]')).toHaveText('+7 Craft');
  await expect(card.locator('[data-role="first-mission-action-label"]')).toHaveText('Start');
  expect(await missionStatus(request, 'pa-second-brain')).toBe('skipped');
  expect(await missionStatus(request, 'pa-show-folder')).toBe('available');
  await expect(card.locator('[data-role="first-mission-action"]')).toHaveAttribute(
    'href',
    '/?quest=show-folder'
  );
  await card.locator('[data-role="first-mission-action"]').click();

  // The drawer opens on the assistant's own chooser (chips and picker, then a
  // read-only scan and the verdict card), not the chat chooser; the quest
  // parameter is scrubbed so a reload does not open it again.
  await expect(page.locator('#personalAssistantToday')).toBeVisible({ timeout: 15000 });
  const chooser = page.locator('#personalAssistantFolderChooser');
  await expect(chooser).toBeVisible({ timeout: 15000 });
  await expect(chooser.locator('#personalAssistantFolderTitle')).toContainText(
    /Which folder should I explore\?|explore a folder/i
  );
  await expect(page.locator('#personalAssistantContextChooser')).toBeHidden();
  await expect(page).not.toHaveURL(/quest=/);
  // Opening the chooser is not doing the mission.
  expect(await missionStatus(request, 'pa-show-folder')).toBe('available');

  await page.setViewportSize({ width: 400, height: 860 });
  await expect(chooser).toBeVisible();
  await expectNoHorizontalScroll(page);
  expect(errors).toEqual([]);
});

test('putting off the folder moves Next up to Plan my first day, and put-off quests stay ordinary rows', async ({
  page,
  request
}) => {
  test.skip(
    (await missionStatus(request, 'pa-show-folder')) !== 'available',
    'needs the HQ from the earlier test'
  );
  const errors = watchErrors(page);
  const skipped = await request.post('/api/progression/skip', {
    data: { quest_id: 'pa-show-folder' }
  });
  expect(skipped.ok(), await skipped.text()).toBeTruthy();

  const card = await openQuests(page);
  await expect(card.locator('[data-role="first-mission-kicker"]')).toHaveText('Next up');
  await expect(card.locator('[data-role="first-mission-title"]')).toHaveText('Plan my first day');
  await expectSummary(page, request);

  // A quest put off is an open row like any other: no "Skipped" label, no
  // Resume, no Skip, and still a link that starts it.
  const rows = questRows(page);
  for (const [title, href] of [
    ['Set up your notes', '/?quest=second-brain'],
    ['Show your assistant a folder', '/?quest=show-folder']
  ] as const) {
    const row = rows.filter({
      has: page.locator('.quest-title', { hasText: new RegExp(`^${title}$`) })
    });
    await expect(row).toHaveCount(1);
    await expect(row).not.toContainText('Skipped');
    await expect(row).not.toHaveClass(/quest-item-locked|quest-item-done/);
    await expect(row.locator('.quest-resume')).toHaveCount(0);
    await expect(row.getByRole('button')).toHaveCount(0);
    await expect(row.locator('a.quest-title')).toHaveAttribute('href', href);
    await expect(row.locator('.quest-reward')).toBeVisible();
  }
  // The first look cannot start without a folder: still locked, and the lock's
  // words are the same after Do this later.
  const look = rows.filter({ hasText: 'See what your assistant found' });
  await expect(look).toHaveClass(/quest-item-locked/);
  await expect(look).toContainText('After you show a folder');
  await expect(page.locator('#questLog')).not.toContainText('Skipped');
  expect(errors).toEqual([]);
});

test('Plan my first day, plan branch: the first-day plan completes it', async ({
  page,
  request
}) => {
  test.skip(
    !['completed', 'skipped'].includes(await missionStatus(request, 'pa-show-folder')),
    'needs Mission 02 resolved by the earlier test'
  );
  const errors = watchErrors(page);

  const card = await openQuests(page);
  await expect(card.locator('[data-role="first-mission-title"]')).toHaveText('Plan my first day');
  await expect(card.locator('[data-role="first-mission-kicker"]')).toHaveText('Next up');
  await card.locator('[data-role="first-mission-action"]').click();

  await expect(page.locator('#onboardingPersonalAssistantAssignment')).toBeVisible({
    timeout: 15000
  });
  await page.locator('#pafPriorityRows [data-field="title"]').first().fill('Review the launch');
  await page.locator('#pafPreviewAssignmentBtn').click();
  await page
    .locator('#pafCommitmentRows [data-paf-assignment-row="i_owe"] [data-field="title"]')
    .fill('Send Maya the draft');
  await page
    .locator('#pafCommitmentRows [data-paf-assignment-row="i_owe"] [data-field="counterparty"]')
    .fill('Maya');
  await page.locator('#pafPreviewAssignmentBtn').click();
  await page.locator('#pafPreviewAssignmentBtn').click();
  await expect(page.locator('#pafAssignmentPreview')).toBeVisible({ timeout: 15000 });
  await page.locator('#pafAssignmentConfirm').check();
  await page.locator('#pafApplyAssignmentBtn').click();
  await expect(page.locator('#pafAssignmentResult')).toBeVisible({ timeout: 60000 });

  await expect
    .poll(() => missionStatus(request, 'pa-connect-source'), { timeout: 15000 })
    .toBe('completed');
  expect(errors).toEqual([]);
});

// The brief is read in the Daily Brief station in My HQ. Opening Home, which
// loads the assistant's Today, does not count as reading it; the station's
// panel showing the brief does.
test('Read your first Daily Brief: Open Daily Brief goes to the station, and the panel showing a brief completes it', async ({
  page,
  request
}) => {
  test.skip(
    (await missionStatus(request, 'pa-connect-source')) !== 'completed',
    'needs Plan my first day completed by the earlier test'
  );
  const errors = watchErrors(page);

  // Home has been opened several times by now and Today has served the brief.
  const card = await openQuests(page);
  await expect(card.locator('[data-role="first-mission-title"]')).toHaveText(
    'Read your first Daily Brief'
  );
  expect(await missionStatus(request, 'pa-first-brief')).not.toBe('completed');

  const open = card.locator('[data-role="first-mission-action"]');
  await expect(open).toContainText('Open Daily Brief');
  await expect(open).toHaveAttribute('href', /^\/workspaces\/[a-z0-9-]+\?station=daily-brief$/);
  await open.click();

  await expect(page.locator('.ws-cmd-modal-panel.is-daily-brief')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('[data-brief="body"]')).not.toContainText(/Loading|Generating/, {
    timeout: 30000
  });
  await expect
    .poll(() => missionStatus(request, 'pa-first-brief'), { timeout: 15000 })
    .toBe('completed');

  // Three firsts are done now (the hire, the plan and the brief), "Things to
  // try" says so, and the finished ones are folded under "✓ 3 done" until Show.
  // With an HQ the weekly quests apply, so the button counts the week instead
  // (quests-this-week FR34), and the brief just shown is one of three.
  await page.goto('/');
  await page.locator('#cockpitQuestsToggle').click();
  await expect(page.locator('[data-section="firsts"] .quest-done-line')).toContainText('3 done', {
    timeout: 15000
  });
  await expect(page.locator('[data-section="firsts"] .quest-section-count')).toHaveText(
    /^3 of \d+ done$/
  );
  await expectSummary(page, request);
  expect(await expectedSummary(request)).toMatch(/^· \d+\/\d+ this week$/);
  expect(
    (await missions(request)).find(mission => mission.id === 'week-read-three-briefs')?.progress
  ).toBe(1);
  await expect(page.locator('[data-role="first-mission-title"]')).not.toHaveText(
    'Read your first Daily Brief'
  );
  const doneRows = page.locator('[data-section="firsts"] .quest-item-done');
  await expect(doneRows).toHaveCount(0);
  await page.locator('[data-section="firsts"] .quest-done-toggle').click();
  await expect(doneRows).toHaveCount(3);
  await expect(doneRows.filter({ hasText: 'Read your first Daily Brief' })).toBeVisible();
  await expect(doneRows.filter({ hasText: 'Plan my first day' })).toBeVisible();
  await expect(doneRows.filter({ hasText: 'Meet your assistant' })).toBeVisible();
  expect(errors).toEqual([]);
});
