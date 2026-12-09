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

// The values show where they showed before: a selected song's detail pane.
async function seeAFilledSong(page: Page, request: APIRequestContext, home: string, shot: string) {
  const { rows } = await json(request, libraryURL(home, '/projects?page_size=25&sort=name'));
  const filled = rows.find((r: { facts?: { tempo_bpm?: number } }) => r.facts?.tempo_bpm);
  expect(filled, 'a song with values').toBeTruthy();
  await page.locator(`[data-library-entry="${filled.id}"]`).first().click();
  const details = page.locator('#projectLibraryPanel .project-library-overview-facts').first();
  await expect(details).toContainText(`${filled.facts.tempo_bpm} BPM`);
  await details.screenshot({ path: join(evidence, shot) });
}

async function openHome(page: Page, request: APIRequestContext, home: string) {
  const { route } = await json(request, libraryURL(home, '/summary'));
  await page.goto(String(route).split('#')[0]);
  await expect(page.locator('#projectLibraryPanel')).toBeVisible();
  await expect(page.locator('#projectLibraryContent')).toBeVisible();
}

// One listed folder is scanned again, as "Review smaller folder" does it.
async function rescan(request: APIRequestContext, home: string, folder: string) {
  const view = await json(request, libraryURL(home, '/readings'));
  const root = view.folders[0].root_id;
  const post = async (path: string, data: object) => {
    const response = await request.post(libraryURL(home, `/roots/${root}/scans/${path}`), { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const revision = async () => (await json(request, libraryURL(home, '/summary'))).revision;
  const listed = await revision();
  let offset = 0;
  let scope = '';
  for (let page = 0; page < 20 && !scope; page++) {
    const scopes = await json(
      request,
      libraryURL(home, `/roots/${root}/scopes?if_revision=${listed}&offset=${offset}`)
    );
    scope =
      scopes.rows.find((r: { relative_folder: string }) => r.relative_folder === folder)?.id || '';
    if (scopes.next_offset == null) break;
    offset = scopes.next_offset;
  }
  expect(scope).not.toBe('');
  const review = await post('review', { if_revision: await revision(), scope_id: scope });
  await post('commit', {
    review_token: review.token,
    idempotency_key: `home-sheet-rescan-${Date.now()}`,
    confirm: true,
    scope_id: scope
  });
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
  // Ori's own plan chooses the Home; an agent's plan that chose the group
  // leaves it as the other shape above the plan.
  else await card.locator('[data-alt-step="music-production-home"]').click();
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

test('Learn them starts one fill, and the shelf, the card and the brief follow it', async ({
  page,
  request
}) => {
  test.skip(!['all', 'fill'].includes(stage));
  test.setTimeout(300000);
  const { home, folderAgent } = readState();
  const agent = async () =>
    (await json(request, `/api/personal-assistant/folder-agent/${folderAgent}`)).folder_agent;
  const summary = async () => json(request, libraryURL(home, '/summary'));
  const scanBefore = (await summary()).digest.scan_id;
  await installLocalCdn(page);
  await page.goto((await agent()).route);
  const close = page.getByRole('button', { name: 'Close personal assistant', exact: true });
  if (await close.isVisible()) await close.click();
  await page.getByRole('button', { name: 'Open in chat', exact: true }).click();
  const learn = page.locator('[data-folder-agent-action="learn_songs"]:visible').last();
  await learn.click();
  await expect
    .poll(async () => (await summary()).fill?.request?.state, {
      timeout: 200000,
      intervals: [500]
    })
    .toBe('completed');
  const done = await summary();
  writeFileSync(join(evidence, 'fill-receipt.json'), JSON.stringify(done.fill, null, 2));
  const { counts, rows, started_by, failed_rows } = done.fill.request;
  expect(started_by).toBe('owner');
  expect(counts.filled + counts.unreadable).toBe(rows);
  expect(counts.unreadable).toBe(1); // the one damaged project
  expect(failed_rows).toHaveLength(1);
  expect(done.digest.scan_id, 'nothing was scanned').toBe(scanBefore);
  const receipt = JSON.stringify(done.fill);
  for (const leak of ['Orchard', 'Broken', '.rpp', 'Verse', realpathSync(sandbox!)])
    expect(receipt).not.toContain(leak);

  await expect.poll(async () => (await agent()).learning?.status, { timeout: 120000 }).toBe('done');
  const card = page.locator('.folder-agent-card__learning:visible').last();
  await expect(card).toContainText('Learned');
  await card.screenshot({ path: join(evidence, '05-folder-card.png') });
  writeFileSync(
    join(evidence, 'fill-learning.json'),
    JSON.stringify((await agent()).learning, null, 2)
  );

  await openHome(page, request, home);
  const status = page.locator('#projectLibraryFactsRead');
  await expect(status).toBeVisible();
  await expect(status).toContainText(`${counts.filled} of ${rows} songs filled in`);
  await status.screenshot({ path: join(evidence, '06-fill-status.png') });
  const shelf = (await json(request, libraryURL(home, '/projects?page_size=50'))).rows;
  expect(
    shelf.filter((r: { facts?: { tempo_bpm?: number } }) => r.facts?.tempo_bpm).length
  ).toBeGreaterThan(0);
  await page.locator('#projectLibraryPanel').screenshot({ path: join(evidence, '07-filled.png') });
  await seeAFilledSong(page, request, home, '07-filled-song.png');

  // The Manager's brief is a turn of its own when the fill has ended.
  await expect
    .poll(async () => (await summary()).proposal_run?.after_fill?.status, { timeout: 120000 })
    .toBe('finished');
  const proposals = await json(request, libraryURL(home, '/proposals'));
  writeFileSync(join(evidence, 'fill-brief.json'), JSON.stringify(proposals.brief, null, 2));
  expect(proposals.brief?.text).toBeTruthy();
  // The shelf's own link opens the disclosure the brief is in.
  await page.goto('/');
  await page.goto(String((await summary()).route));
  const briefSection = page.locator('#projectLibraryProposals');
  await expect(briefSection).toBeVisible();
  await expect(briefSection).toContainText(proposals.brief.text.slice(0, 40));
  await briefSection.screenshot({ path: join(evidence, '08-brief.png') });
});

// Run with ORI_HOME_SHEET_STAGE=offer after setup, suggest and review, in place of
// fill: the Home's own page asks, and two songs have nothing in them.
test('a Home that was never asked is asked on its shelf, and empty songs are not called filled', async ({
  page,
  request
}) => {
  test.skip(stage !== 'offer');
  test.setTimeout(420000);
  const { home, library, folderAgent } = readState();
  expect(library.startsWith(realpathSync(sandbox!))).toBeTruthy();
  const summary = async () => json(request, libraryURL(home, '/summary'));
  const details = async () => (await json(request, libraryURL(home, '/roots'))).song_details;
  const agent = async () =>
    (await json(request, `/api/personal-assistant/folder-agent/${folderAgent}`)).folder_agent;
  for (const name of ['Blank 1', 'Blank 2']) {
    const dir = join(library, 'Albums', 'Red Line', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'Song.rpp'),
      `<REAPER_PROJECT 0.1 "7.0" 1727000001\n  DEMO placeholder for manual testing: ${name}\n>\n`
    );
  }
  await rescan(request, home, 'Albums/Red Line');
  expect((await details()).state).toBe('none');
  const before = await summary();
  const rows = before.fill_offer.rows;
  expect(before.fill).toBeUndefined();
  expect((await agent()).songs_offer?.ask, "the folder's agent asks too").toBeTruthy();
  // One question per Base (lead-asks-to-learn): the fed folder's own offer is it,
  // so the Base's lead does not ask as well.
  expect(before.fill_question, 'the Base does not ask a second time').toBeUndefined();

  await installLocalCdn(page);
  const line = page.locator('#projectLibraryFactsRead');
  const button = line.locator('#projectLibraryFactsReadRetry');
  const ask = line.locator('#projectLibraryLearnAsk');
  for (const theme of ['light', 'dark'] as const)
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await openHome(page, request, home);
      await expect(line).toContainText(`${rows} songs are not filled in yet.`);
      await expect(line.locator('a:visible, button:visible')).toHaveText(['Learn them']);
      await expect(page.locator('.project-library-fact')).toHaveCount(0);
      await line.screenshot({ path: join(evidence, `14-offer-${theme}-${width}.png`) });
      await button.click();
      await expect(ask).toContainText(
        'REAPER reads tempo, length, track count, track names, markers and regions from each project file'
      );
      await expect(line.locator('a:visible, button:visible')).toHaveText(['Allow', 'Not now']);
      await expect(ask.locator('#projectLibraryLearnAllow')).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width
      );
      await line.screenshot({ path: join(evidence, `14-asked-${theme}-${width}.png`) });
      await ask.getByRole('button', { name: 'Not now' }).click();
      await expect(ask).toBeHidden();
      await expect(button).toBeFocused();
    }
  expect((await details()).state, 'asking and Not now record nothing').toBe('none');

  await page.setViewportSize({ width: 1280, height: 900 });
  await openHome(page, request, home);
  await button.click();
  await ask.getByRole('button', { name: 'Allow' }).click();
  await expect
    .poll(async () => (await summary()).fill?.request?.state, { timeout: 200000, intervals: [500] })
    .toBe('completed');
  const { request: done } = (await summary()).fill;
  writeFileSync(join(evidence, 'offer-receipt.json'), JSON.stringify(done, null, 2));
  expect(done.started_by).toBe('owner');
  expect(done.rows).toBe(rows);
  expect(done.counts.empty).toBe(2);
  expect(done.counts.filled + done.counts.unreadable).toBe(rows);
  expect(await details()).toMatchObject({ state: 'on', names: true });
  expect((await summary()).fill_offer).toBeUndefined();
  expect((await agent()).songs_offer, 'it is not asked twice').toBeUndefined();
  // The page followed it without a reload.
  const said = `${done.counts.filled - 2} of ${rows} songs filled in · 2 had nothing to fill in`;
  await expect(line).toContainText(said, { timeout: 30000 });
  await expect(page.locator('#projectLibraryBrowser')).toHaveClass(/has-facts/);
  await line.screenshot({ path: join(evidence, '14-filled.png') });
  for (const name of ['Blank 1', 'Blank 2']) {
    await page.locator('#projectLibrarySearch').fill(name);
    await page.locator('#projectLibrarySearchForm').getByRole('button', { name: 'Find' }).click();
    const shown = page.locator('#projectLibraryRows tr');
    await expect(shown).toHaveCount(1);
    await expect(shown.locator('.project-library-fact')).toHaveText(['—', '—', '—']);
  }
});

// Run with ORI_HOME_SHEET_STAGE=blank after setup on a fed folder whose every song is
// a placeholder: learning them from the folder's chat claims nothing, in either place.
test('a folder of songs with nothing in them is not called learned or filled in', async ({
  page,
  request
}) => {
  test.skip(stage !== 'blank');
  test.setTimeout(240000);
  const { home, folderAgent } = readState();
  const agent = async () =>
    (await json(request, `/api/personal-assistant/folder-agent/${folderAgent}`)).folder_agent;
  const { songs_offer: offer, route } = await agent();
  await installLocalCdn(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(route);
  const close = page.getByRole('button', { name: 'Close personal assistant', exact: true });
  if (await close.isVisible()) await close.click();
  await page.getByRole('button', { name: 'Open in chat', exact: true }).click();
  await page.locator('[data-folder-agent-action="learn_songs"]:visible').last().click();
  await expect.poll(async () => (await agent()).learning?.status, { timeout: 120000 }).toBe('done');
  const said = `Read ${offer.count} ${offer.noun} and found nothing in them to learn`;
  const { learning } = await agent();
  expect(learning).toMatchObject({ line: said, done: offer.count, total: offer.count });
  expect(learning.summary, 'there is nothing to summarise').toBeUndefined();
  const card = page.locator('.folder-agent-card__learning:visible').last();
  await expect(card).toContainText(said);
  await expect(card).not.toContainText('Learned');
  await card.screenshot({ path: join(evidence, '15-blank-card.png') });

  const { fill } = await json(request, libraryURL(home, '/summary'));
  expect(fill.request.counts).toMatchObject({ filled: offer.count, empty: offer.count });
  await openHome(page, request, home);
  const line = page.locator('#projectLibraryFactsRead');
  await expect(line).toContainText(
    `Nothing to fill in was found in ${offer.count} ${offer.noun} · read by REAPER Assistant.`
  );
  await expect(line).not.toContainText('filled in');
  await line.screenshot({ path: join(evidence, '15-blank-shelf.png') });
});

test('the list shows what was read from each song in its own columns', async ({
  page,
  request
}) => {
  test.skip(!['all', 'columns'].includes(stage));
  test.setTimeout(120000);
  const { home } = readState();
  await installLocalCdn(page);
  const list = page.locator('#projectLibraryBrowser');
  const headings = ['Tempo', 'Length', 'Tracks'];
  type Row = {
    name: string;
    facts?: { tempo_bpm?: number; length_seconds?: number; track_count?: number };
  };
  const { rows } = (await json(
    request,
    libraryURL(home, '/projects?page_size=25&sort=name&direction=asc')
  )) as { rows: Row[] };
  expect(rows.filter(row => row.facts?.tempo_bpm).length).toBeGreaterThan(1);
  expect(
    rows.filter(row => !row.facts?.tempo_bpm).length,
    'the damaged project has no values'
  ).toBeGreaterThan(0);
  for (const theme of ['light', 'dark'] as const)
    for (const width of [1440, 1280, 1024, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await openHome(page, request, home);
      const shown = page.locator('#projectLibraryRows tr');
      await expect(shown).toHaveCount(rows.length);
      for (const [index, name] of headings.entries())
        await expect(list.locator('thead th').nth(4 + index)).toHaveText(name);
      const cells = await shown.evaluateAll(trs =>
        trs.map(tr => [...tr.querySelectorAll('.project-library-fact')].map(td => td.textContent))
      );
      for (const [index, row] of rows.entries()) {
        const [tempo, length, tracks] = cells[index];
        const bpm = row.facts?.tempo_bpm;
        const count = row.facts?.track_count;
        if (bpm) expect(tempo, row.name).toContain(String(Math.round(bpm * 10) / 10));
        else expect(tempo, row.name).toBe('—');
        if (row.facts?.length_seconds) expect(length, row.name).toMatch(/^\d+:\d\d/);
        else expect(length, row.name).toBe('—');
        expect(tracks, row.name).toBe(count ? String(count) : '—');
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width
      );
      // A name stays readable, and no cell is wider than its column.
      const name = await shown.first().locator('.project-library-name').boundingBox();
      expect(name!.width, `${width}`).toBeGreaterThan(90);
      expect(
        await shown
          .locator('.project-library-fact')
          .evaluateAll(tds => tds.filter(td => td.scrollWidth > td.clientWidth + 1).length)
      ).toBe(0);
      // On a phone the three share one line under the rest of the row.
      const tops = await shown
        .first()
        .locator('.project-library-fact')
        .evaluateAll(tds => tds.map(td => Math.round(td.getBoundingClientRect().top)));
      expect(new Set(tops).size, `${width}`).toBe(1);
      await list.screenshot({ path: join(evidence, `13-columns-${theme}-${width}.png`) });
    }

  // Beside an open song the detail pane still has room for its facts.
  await page.setViewportSize({ width: 1024, height: 900 });
  await openHome(page, request, home);
  await page.locator('#projectLibraryRows .project-library-name').nth(1).click();
  const facts = list.locator('.project-library-overview-facts').first();
  await expect(facts).toBeVisible();
  expect(await facts.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await list.screenshot({ path: join(evidence, '13-columns-open-song-1024.png') });

  // The longest values: only the response is changed, for this page alone.
  await page.route('**/assistant-program/library/projects?*', async route => {
    const response = await route.fetch();
    const body = await response.json();
    for (const row of body.rows || [])
      row.facts = {
        tempo_bpm: 128.5,
        tempo_varies: true,
        length_seconds: 36125,
        track_count: 1234
      };
    await route.fulfill({ response, json: body });
  });
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await openHome(page, request, home);
    const cells = page.locator('#projectLibraryRows tr').first().locator('.project-library-fact');
    await expect(cells).toHaveText(['128.5, varies', '10:02:05', '1234']);
    const lines = await cells.evaluateAll(tds =>
      tds.map(td => {
        const range = document.createRange();
        range.selectNodeContents(td);
        return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
      })
    );
    if (width > 600) expect(lines.slice(1), `${width}`).toEqual([1, 1]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    await list.screenshot({ path: join(evidence, `13-columns-longest-${width}.png`) });
  }
});

test('with the details off the list is the one a Home without them has', async ({
  page,
  request
}) => {
  test.skip(stage !== 'columns-off');
  const { home } = readState();
  await installLocalCdn(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openHome(page, request, home);
  const list = page.locator('#projectLibraryBrowser');
  await expect(list).toHaveClass(/has-facts/);
  const details = async (enabled: boolean) => {
    const switched = await request.post(libraryURL(home, '/song-details'), {
      data: { request_id: crypto.randomUUID(), enabled, names: enabled }
    });
    expect(switched.ok(), await switched.text()).toBeTruthy();
    await openHome(page, request, home);
    await expect(page.locator('#projectLibraryRows tr').first()).toBeVisible();
  };
  await details(false);
  await expect(list).not.toHaveClass(/has-facts/);
  await expect(list.locator('thead th:visible')).toHaveCount(4);
  await expect(page.locator('.project-library-fact')).toHaveCount(0);
  await list.screenshot({ path: join(evidence, '13-columns-off.png') });
  await details(true);
  await expect(list.locator('thead th:visible')).toHaveCount(7);
  await expect(page.locator('.project-library-fact').first()).toHaveText('—');
  await list.screenshot({ path: join(evidence, '13-columns-waiting.png') });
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
  const summary = async () => json(request, libraryURL(home, '/summary'));
  await rescan(request, home, 'Albums/Red Line');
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

test('each fill state shows one sentence and at most one action, in both themes and narrow', async ({
  page,
  request
}) => {
  test.skip(!['all', 'states'].includes(stage));
  test.setTimeout(180000);
  const { home } = readState();
  const real = await json(request, libraryURL(home, '/summary'));
  const base = { ...real.fill.request, state: 'stopped', filler_name: 'REAPER Assistant' };
  const states: Record<string, [object, string, string]> = {
    waiting: [{ unfilled: 12 }, '12 songs are not filled in yet.', 'Learn them'],
    running: [
      { unfilled: 200, request: { ...base, state: 'working', rows: 200, reason: undefined } },
      'is filling in 200 songs…',
      ''
    ],
    'no-model': [{ unfilled: 3, reason: 'no_model' }, 'has no model', 'Choose a model'],
    'package-update': [
      { unfilled: 0, reason: 'package_update', update: 'Music Project Management' },
      'This Base needs its Music Project Management update to keep reading songs.',
      'Review the update'
    ],
    'plugin-update': [
      { unfilled: 0, reason: 'plugin_update', update: 'Ori REAPER Plugin' },
      'Update Ori REAPER Plugin to read songs.',
      'Update'
    ],
    stopped: [
      {
        unfilled: 136,
        request: { ...base, reason: 'time_limit', rows: 200, counts: { filled: 64, left: 136 } }
      },
      'Filling in stopped after 64 of 200 songs.',
      'Try again'
    ]
  };
  await installLocalCdn(page);
  for (const [name, [fill, text, label]] of Object.entries(states)) {
    await page.unroute('**/library/summary');
    await page.route('**/library/summary', route =>
      route.fulfill({ json: { ...real, fill, proposal_run: null } })
    );
    for (const theme of ['light', 'dark'])
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.addInitScript(t => localStorage.setItem('ori-agent-theme', t), theme);
        await openHome(page, request, home);
        await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
        const status = page.locator('#projectLibraryFactsRead');
        await expect(status).toContainText(text);
        const actions = status.locator('a:visible, button:visible');
        await expect(actions).toHaveCount(label ? 1 : 0);
        if (label) await expect(actions).toHaveText(label);
        const box = await status.boundingBox();
        expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
        const chat = page.getByRole('button', { name: /^Close/ }).first();
        if (await chat.isVisible()) await chat.click();
        await status.scrollIntoViewIfNeeded();
        await status.screenshot({
          path: join(evidence, `10-${name}-${theme}-${width}.png`)
        });
      }
  }
});

test('after that rescan the Manager asks for the fill, and its brief follows the fill', async ({
  page,
  request
}) => {
  test.skip(!['all', 'manager'].includes(stage));
  test.setTimeout(240000);
  const { home } = readState();
  const summary = async () => json(request, libraryURL(home, '/summary'));
  await expect
    .poll(async () => (await summary()).proposal_run?.after_fill?.status, { timeout: 200000 })
    .toBe('finished');
  const now = await summary();
  writeFileSync(
    join(evidence, 'manager-fill.json'),
    JSON.stringify({ fill: now.fill, proposal_run: now.proposal_run }, null, 2)
  );
  const { request: filled } = now.fill;
  expect([filled.started_by, filled.state, filled.rows, filled.counts.filled]).toEqual([
    'manager',
    'completed',
    1,
    1
  ]);
  expect(now.fill.unfilled).toBe(0);
  expect([now.proposal_run.reason, now.proposal_run.after_fill.fill_id]).toEqual([
    'filling',
    filled.id
  ]);
  const { brief } = await json(request, libraryURL(home, '/proposals'));
  expect(brief.scan_id).toBe(now.digest.scan_id);
  await installLocalCdn(page);
  await openHome(page, request, home);
  const status = page.locator('#projectLibraryFactsRead');
  await expect(status).toContainText(
    `1 song filled in · Asked by ${filled.starter_name} · filled in by ${filled.filler_name}.`
  );
  await status.screenshot({ path: join(evidence, '09-manager-asked.png') });
});

// Run only with ORI_HOME_SHEET_STAGE=existing: what a Home set up by an earlier Ori
// shows at one point of its plugins' updates. ORI_HOME_SHEET_NAME names the point and
// ORI_HOME_SHEET_EXPECT is the sentence it must show.
test('a Home from before the sheet says what it needs at each point of its update', async ({
  page,
  request
}) => {
  test.skip(stage !== 'existing');
  test.setTimeout(120000);
  const { home } = readState();
  const point = process.env.ORI_HOME_SHEET_NAME || 'existing';
  const expected = process.env.ORI_HOME_SHEET_EXPECT || '';
  expect(expected).not.toBe('');
  await installLocalCdn(page);
  for (const theme of ['light', 'dark'] as const)
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await openHome(page, request, home);
      const panel = page.locator('#projectLibraryPanel');
      await expect(panel).toContainText(expected);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width
      );
      await panel.screenshot({ path: join(evidence, `12-${point}-${theme}-${width}.png`) });
    }
  await page.setViewportSize({ width: 1280, height: 900 });
  await openHome(page, request, home);
  await seeAFilledSong(page, request, home, `12-${point}-song.png`);
});

test("the owner asks the Manager in the Home's chat, and it starts one fill with no scan", async ({
  page,
  request
}) => {
  test.skip(!['all', 'chat'].includes(stage));
  test.setTimeout(240000);
  const { home } = readState();
  const summary = async () => json(request, libraryURL(home, '/summary'));
  const before = await summary();
  // Details off and on again leaves songs to fill in and starts nothing.
  for (const enabled of [false, true]) {
    const switched = await request.post(libraryURL(home, '/song-details'), {
      data: { request_id: crypto.randomUUID(), enabled, names: enabled }
    });
    expect(switched.ok(), await switched.text()).toBeTruthy();
  }
  const waiting = await summary();
  expect(waiting.fill.unfilled).toBeGreaterThan(1);
  expect(waiting.fill.request.id).toBe(before.fill.request.id);

  const workspace = await json(request, `/api/workspaces/${home}`);
  const manager = (workspace.workspace || workspace).agents[0];
  const ask = async (question: string) => {
    const created = await request.post('/api/sessions', {
      data: { title: 'Song details', agent_name: manager, folder_id: home }
    });
    expect(created.status(), await created.text()).toBe(201);
    const { session } = await created.json();
    const answer = await request.post('/api/chat', {
      headers: { 'X-Session-ID': session.id },
      data: {
        agent_name: manager,
        question,
        route_context: { surface: 'workspace_detail', workspace_id: home }
      },
      timeout: 120000
    });
    expect(answer.ok(), await answer.text()).toBeTruthy();
    return answer.json();
  };
  // A question about the songs starts no fill.
  const told = await ask('In one sentence, what is a song in this library?');
  expect((await summary()).fill.request.id).toBe(before.fill.request.id);

  const reply = await ask('Please have the song details filled in for my songs.');
  writeFileSync(join(evidence, 'manager-chat.json'), JSON.stringify({ told, reply }, null, 2));
  await expect
    .poll(async () => (await summary()).fill.request.state, { timeout: 120000 })
    .toBe('completed');
  const { fill, digest } = await summary();
  expect(fill.request.id).not.toBe(before.fill.request.id);
  expect([fill.request.started_by, fill.request.starter_name]).toEqual(['manager', manager]);
  expect(fill.unfilled).toBe(0);
  expect(digest.scan_id).toBe(before.digest.scan_id);
  // Neither answer carries a path or a name the manager was not given.
  expect(JSON.stringify(reply)).not.toContain(realpathSync(sandbox!));
  await installLocalCdn(page);
  await openHome(page, request, home);
  const status = page.locator('#projectLibraryFactsRead');
  await expect(status).toContainText(`Asked by ${manager}`);
  await status.screenshot({ path: join(evidence, '11-manager-chat.png') });
});
