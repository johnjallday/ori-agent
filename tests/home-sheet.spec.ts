// The Home sheet acceptance journey, against a staged sandbox:
//   scripts/reaper-demo.sh serve … --sandbox DIR   (with a model)
//   scripts/home-sheet-fixtures.sh DIR/fixture
//   scripts/folder-agent-demo-setup.sh URL --provider … --model …
//   scripts/e2e.sh --port PORT --env ORI_HOME_SHEET_SANDBOX=DIR tests/home-sheet.spec.ts
// It feeds the fixture library, sets it up, and reviews the Manager's suggested
// reading. ORI_HOME_SHEET_STAGE picks one step of a journey already set up.
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_HOME_SHEET_SANDBOX;
const evidence = 'tasks/evidence-home-sheet';
const stage = process.env.ORI_HOME_SHEET_STAGE || 'all';
test.skip(!sandbox, 'requires a staged Home sheet sandbox');
test.describe.configure({ mode: 'serial' });

const stateFile = () => join(realpathSync(sandbox!), 'home-sheet-state.json');
const saveState = (state: Record<string, string>) =>
  writeFileSync(stateFile(), JSON.stringify(state));
const readState = () => JSON.parse(readFileSync(stateFile(), 'utf8')) as Record<string, string>;
const libraryURL = (home: string, path: string) =>
  `/api/workspaces/${home}/assistant-program/library${path}`;

async function json(request: APIRequestContext, url: string) {
  const response = await request.get(url);
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

async function openHome(page: Page, request: APIRequestContext, home: string) {
  const { route } = await json(request, libraryURL(home, '/summary'));
  await page.goto(String(route).split('#')[0]);
  await expect(page.locator('#projectLibraryPanel')).toBeVisible();
  await expect(page.locator('#projectLibraryContent')).toBeVisible();
}

test('feed the fixture library and set it up', async ({ page, request }) => {
  test.skip(!['all', 'setup'].includes(stage));
  test.setTimeout(300000);
  mkdirSync(evidence, { recursive: true });
  await installLocalCdn(page);
  const folder = join(realpathSync(sandbox!), 'fixture', 'Song Library');
  await page.goto('/?panel=today&folder=show');
  await page.locator('.folder-path-entry__input:visible').first().fill(folder);
  await page.getByRole('button', { name: 'Use this path', exact: true }).first().click();
  const started = page.waitForResponse(r => r.url().endsWith('/folder-agent/start'));
  await page
    .locator('[data-folder-agent-card="choose"]:visible')
    .getByRole('button', { name: 'Hire & build', exact: true })
    .click();
  const start = await started;
  expect(start.ok(), await start.text()).toBeTruthy();
  const id = (await start.json()).folder_agent.workspace_id;
  const base = `/api/personal-assistant/folder-agent/${id}`;
  const read = async () => (await json(request, base)).folder_agent;
  await expect.poll(async () => (await read()).state, { timeout: 200000 }).toBe('reported');
  if ((await read()).premise?.state === 'asked')
    expect(
      (await request.post(`${base}/premise`, { data: { answer: 'confirmed' } })).ok()
    ).toBeTruthy();
  await page.goto((await read()).route);
  const close = page.getByRole('button', { name: 'Close personal assistant', exact: true });
  if (await close.isVisible()) await close.click();
  await page.getByRole('button', { name: 'Open in chat', exact: true }).click();
  const card = page.locator('.folder-agent-card--report:visible').last();
  const home = card.locator('input[data-step-handle="music-production-home"]');
  if (await home.count()) await home.check();
  else {
    await card.locator('.folder-agent-card__alternatives-toggle').click();
    await card.locator('[data-alt-step="music-production-home"]').click();
  }
  await card.screenshot({ path: join(evidence, '01-set-up-card.png') });
  await card.locator('[data-folder-agent-action="set_up"]').click();
  await expect
    .poll(
      async () => {
        const r = await read();
        return r.setup?.stop_reason || r.setup?.status;
      },
      { timeout: 200000 }
    )
    .toBe('done');
  const receipt = (await read()).setup.receipt;
  saveState({ home: receipt.home.id, folderAgent: id, library: folder });
});

test('the Manager suggests a reading after the scan', async ({ request }) => {
  test.skip(!['all', 'suggest'].includes(stage));
  test.setTimeout(240000);
  const { home } = readState();
  await expect
    .poll(async () => (await json(request, libraryURL(home, '/summary'))).reading?.waiting ?? 0, {
      timeout: 200000,
      intervals: [2000]
    })
    .toBe(1);
  const view = await json(request, libraryURL(home, '/readings'));
  writeFileSync(join(evidence, 'suggested-reading.json'), JSON.stringify(view, null, 2));
  expect(existsSync(join(evidence, 'suggested-reading.json'))).toBeTruthy();
});

test('the owner reviews one list, confirms, and puts a folder back', async ({ page, request }) => {
  test.skip(!['all', 'review'].includes(stage));
  test.setTimeout(120000);
  const { home } = readState();
  await installLocalCdn(page);
  await openHome(page, request, home);
  const section = page.locator('#projectLibraryReading');
  await expect(section).toBeVisible();
  await expect(section).toContainText('Suggested by');
  await section.screenshot({ path: join(evidence, '02-review.png') });
  const before = await json(request, libraryURL(home, '/projects?page_size=50'));
  const ticks = section.locator('input[type=checkbox]');
  const count = await ticks.count();
  expect(count).toBeGreaterThan(0);
  // Untick one that leaves something out, if there is more than one to confirm.
  if (count > 1) {
    const row = section
      .locator('.project-library-reading-item')
      .filter({ hasText: 'left out' })
      .first();
    const unticked = await row.locator('strong').textContent();
    await row.locator('input').uncheck();
    await expect(section.locator('.modern-btn-primary')).toHaveText(
      `Confirm ${count - 1} of ${count}`
    );
    saveState({ ...readState(), unticked: unticked || '' });
  }
  await section.locator('.modern-btn-primary').click();
  await expect(page.locator('#projectLibraryStatus')).toContainText('confirmed');
  await expect(section.locator('input[type=checkbox]')).toHaveCount(0);
  const after = await json(request, libraryURL(home, '/projects?page_size=50'));
  expect(after.total).toBeLessThan(before.total);
  const view = await json(request, libraryURL(home, '/readings'));
  expect(view.left_out_total).toBe(before.total - after.total);
  await section.locator('summary').click();
  await section.screenshot({ path: join(evidence, '03-left-out.png') });
  await section.locator('button', { hasText: 'Put back' }).first().click();
  await expect(page.locator('#projectLibraryStatus')).toContainText('Put back');
  const put = await json(request, libraryURL(home, '/projects?page_size=50'));
  expect(put.total).toBeGreaterThan(after.total);
  await page.locator('#projectLibraryPanel').screenshot({ path: join(evidence, '04-shelf.png') });
});

test('a song added to an album later joins it on a rescan, with no model for the reading', async ({
  request
}) => {
  test.skip(!['all', 'rescan'].includes(stage));
  test.setTimeout(120000);
  const { home, library } = readState();
  const sandboxRoot = realpathSync(sandbox!);
  expect(library.startsWith(sandboxRoot)).toBeTruthy();
  const album = join(library, 'Albums', 'Red Line');
  const added = join(album, 'New Song');
  if (!existsSync(added)) {
    cpSync(join(album, 'Orchard 18'), added, { recursive: true });
    renameSync(join(added, 'Orchard 18.rpp'), join(added, 'New Song.rpp'));
  }
  const view = await json(request, libraryURL(home, '/readings'));
  const root = view.folders[0].root_id;
  const post = async (path: string, data: object) => {
    const response = await request.post(libraryURL(home, `/roots/${root}/scans/${path}`), { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const summary = async () => json(request, libraryURL(home, '/summary'));
  let revision = (await summary()).revision;
  let offset = 0;
  let scope = '';
  for (let page = 0; page < 20 && !scope; page++) {
    const scopes = await json(
      request,
      libraryURL(home, `/roots/${root}/scopes?if_revision=${revision}&offset=${offset}`)
    );
    scope =
      scopes.rows.find((r: { relative_folder: string }) => r.relative_folder === 'Albums/Red Line')
        ?.id || '';
    if (scopes.next_offset == null) break;
    offset = scopes.next_offset;
  }
  expect(scope).not.toBe('');
  revision = (await summary()).revision;
  const review = await post('review', { if_revision: revision, scope_id: scope });
  await post('commit', {
    review_token: review.token,
    idempotency_key: `home-sheet-rescan-${Date.now()}`,
    confirm: true,
    scope_id: scope
  });
  const rows = (await json(request, libraryURL(home, '/projects?page_size=50'))).rows;
  expect(rows.find((r: { name: string }) => r.name === 'New Song')?.group).toBe('Red Line');
  // The turn after this scan is not offered a reading: nothing is unruled.
  await expect
    .poll(async () => (await summary()).proposal_run?.status, { timeout: 60000 })
    .toBe('finished');
  const log = readFileSync(join(sandboxRoot, 'ori.log'), 'utf8');
  const scan = (await summary()).digest.scan_id;
  expect(log).not.toMatch(new RegExp(`offered a reading.*${scan}`));
});
