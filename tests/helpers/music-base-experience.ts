import { expect, type Locator, type Page, type APIRequestContext } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { openSongsList, songsTab, songsButton } from './music-home-songs';

const shots = 'tasks/evidence-music-base-experience';
type Journey = {
  page: Page;
  request: APIRequestContext;
  home: { base: string; id: string; route: string };
  card: Locator;
  path: string;
  details: boolean;
};
const button = (el: Locator, name: string) => el.getByRole('button', { name, exact: true });

// Only called by the disposable paired-provider demo after the real report.
export async function exerciseBase({ page, request, home, card, details, path }: Journey) {
  mkdirSync(shots, { recursive: true });
  const shot = async (name: string, target?: Locator) => {
    const options = {
      path: shots + '/' + (details ? 'details-' : 'manual-') + name + '.png',
      animations: 'disabled' as const
    };
    if (target) {
      await target.evaluate(e => e.scrollIntoView({ block: 'center' }));
      await target.screenshot(options);
    } else await page.screenshot({ ...options, fullPage: true });
  };
  const get = async (url: string) => {
    const response = await request.get(url);
    expect(response.ok(), url).toBeTruthy();
    return response.json();
  };
  const program = '/api/workspaces/' + home.id + '/assistant-program';
  const library = program + '/library';
  const projects = async () => get(library + '/projects?page_size=25');
  const panel = page.locator('.ws-cmd-overview.home-experience');
  const review = page.locator('dialog.home-review[open]');
  const invitation = button(card, 'Review setup');
  const posts: string[] = [];
  page.on('request', r => {
    const url = new URL(r.url());
    // Reload restores only the current Base in the workspace shell.
    if (
      url.pathname === '/api/orchestration/workspace/activate' &&
      url.searchParams.get('id') === home.id
    )
      return;
    if (url.pathname === '/api/workspaces/' + home.id + '/lead-conversation/open') return;
    if (r.method() !== 'GET') posts.push(url.pathname);
  });
  await page.setViewportSize({ width: 1440, height: 1200 });
  await expect(invitation).toBeVisible({ timeout: 30000 });
  await expect(card).toContainText('Make this your Music Production Base?');
  await expect(card.locator('.home-experience-intro img')).toHaveJSProperty('naturalWidth', 1100);
  await shot('intro', card);
  const agents = async () =>
    (await get('/api/agents')).agents
      .map((a: { name: string; workspace_id: string; status: string }) => [
        a.name,
        a.workspace_id,
        a.status
      ])
      .sort();
  const previous = await agents();
  await button(card, 'Not now').click();
  expect((await get(program)).is_station).not.toBe(true);
  expect(await agents()).toEqual(previous);
  expect(posts.filter(s => s.endsWith('/confirm'))).toHaveLength(0);
  await button(card, 'Review Base setup').click();
  await invitation.focus();
  await page.keyboard.press('Enter');
  await expect(card.locator('figure[data-place="base"]')).toContainText('Hired with the Base');
  await expect(card).toContainText('Demo Manager');
  await shot('team', card);
  const hire = card.locator('.music-setup-mate__switch');
  if (!details) await hire.uncheck();
  await button(card, 'Review plugins').click();
  await expect(card.locator('[data-step="assistant"]')).toHaveCount(details ? 2 : 0);
  await button(card, 'Back').click();
  await expect(hire).toBeChecked({ checked: details });
  await button(card, 'Review plugins').click();
  await shot('review', card);
  const confirmed = page.waitForResponse(r => r.url().endsWith('/music-home/confirm'));
  await button(card, 'Set up Base').click();
  const response = await confirmed;
  expect(response.ok()).toBe(true);
  const body = response.request().postDataJSON();
  expect(Boolean(body.without_assistant)).toBe(!details);
  const route = home.route + '?mode=details';
  await expect(page).toHaveURL(url => url.pathname + url.search === route, { timeout: 60000 });
  await expect(panel).toBeVisible();
  expect(posts.filter(s => s.endsWith('/music-home/confirm'))).toHaveLength(1);
  const roster = async () => (await get('/api/workspaces/' + home.id + '/roles')).roles;
  const before = await roster();
  const listing = await projects();
  expect(listing.total).toBe(8);
  const replay = await request.post(home.base + '/music-home/confirm', { data: body });
  expect((await replay.json()).route).toBe(route);
  expect(await roster()).toEqual(before);
  expect((await projects()).revision).toEqual(listing.revision);
  const lead = before.roles.find((r: { primary: boolean }) => r.primary);
  expect([lead.state, lead.source, lead.agent?.name]).toEqual([
    'filled',
    'equipped',
    'Demo Manager'
  ]);
  const hired = (await get(library + '/staffing')).sharing;
  expect(Boolean(hired.hired)).toBe(details);
  const roots = await get(library + '/roots');
  expect(roots.roots.map((r: { path: string }) => r.path)).toEqual([path]);
  expect(Boolean(roots.more_sharing?.[0]?.hired)).toBe(details);
  expect(
    JSON.stringify((await get('/api/workspaces/' + home.id)).directory_references ?? [])
  ).not.toContain(path);
  await expect(panel.locator('.home-experience-lead')).toContainText('Demo Manager');
  // One count, in the question (music-base-active-songs).
  await expect(panel).toContainText('I found 8 songs');
  await expect(panel.locator('.home-experience-shared')).toHaveCount(details ? 2 : 0);
  await expect(panel).toContainText('Which songs are you working on?');
  await expect(songsTab(page)).toHaveCount(1);
  await expect(songsButton(page)).toHaveCount(0);
  const theme = async (name: string) =>
    page.evaluate(value => document.documentElement.setAttribute('data-bs-theme', value), name);
  await page.setViewportSize({ width: 1440, height: 950 });
  await theme('dark');
  await shot('overview');
  await page.setViewportSize({ width: 390, height: 844 });
  await theme('light');
  await expect.poll(() => panel.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  await shot('phone');
  await page.setViewportSize({ width: 1440, height: 950 });
  await theme(details ? 'light' : 'dark');
  const other = async () => {
    const summary = panel.locator('.home-experience-actions summary');
    await summary.focus();
    await page.keyboard.press('Enter');
  };
  const start = posts.length;
  const writes = () => posts.slice(start).filter(s => s.startsWith(library));
  // Reading details is the hero's one quiet line, not a suggestion.
  const ask = button(panel, 'Read song details');
  await expect(ask).toBeVisible();
  await ask.click();
  const fill = page.locator('dialog[data-base-fill-screen][open]');
  await expect(fill).toContainText('7 songs');
  await expect(fill).toContainText("1 Logic Pro song can't be read this way.");
  await expect(fill).toContainText('audio is not opened');
  await shot('consent', fill);
  expect(writes()).toEqual([]);
  await expect(fill).toContainText('You can choose active songs while it reads.');
  await button(fill, details ? 'Allow reading' : 'Not now').click();
  await expect(fill).toHaveCount(0);
  if (details) {
    await expect
      .poll(async () => (await get(library + '/summary')).fill?.request?.state, { timeout: 90000 })
      .toBe('completed');
    const result = (await get(library + '/summary')).fill.request.counts;
    console.log('Fill results', result);
    writeFileSync(shots + '/fill-counts.json', JSON.stringify(result, null, 2));
    expect(result).toMatchObject({ filled: 6, unreadable: 1, failed: 0 });
    const all = (await projects()).rows;
    expect(all.find((row: any) => row.name === 'Album-1').facts.tempo_bpm).toBe(115);
    expect(all.find((row: any) => row.name === 'Album-5').facts.tempo_bpm).toBe(130);
    expect(all.filter((row: any) => row.facts)).toHaveLength(6);
    await page.reload();
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Details read for 6 songs');
    await shot('read');
  } else {
    await expect.poll(async () => (await get(library + '/summary')).fill_question).toBeUndefined();
    await expect(ask).toHaveCount(0);
    await other();
    await button(panel, 'Plan a session').click();
    await button(review, 'Album-5').click();
    await button(review, 'Another song').click();
    await button(review, 'Album-1').click();
    await button(review, 'Review plan').click();
    await page.keyboard.press('Escape');
    await expect(review).toHaveCount(0);
    expect(writes()).toEqual([library + '/song-details/offer']);
    // The one picker (music-base-active-songs), active only for this journey:
    // no song gets a workspace.
    await button(panel, 'Choose active songs').click();
    const album = (name: string) => review.locator('.active-song').filter({ hasText: name });
    const more = review.locator('.active-songs-more');
    if (await more.isVisible()) await more.click();
    await album('Album-1').locator('input[data-pick]').check();
    await album('Album-5').locator('input[data-pick]').check();
    await review.locator('label.active-songs-create input').uncheck();
    const edit = album('Album-1');
    await edit.locator('summary').click();
    await edit.getByLabel('Stage').selectOption('recording');
    await edit.getByLabel('Priority').selectOption('5');
    await edit.getByLabel('Next action').fill('Compare takes');
    await button(review, 'Review changes').click();
    await expect(review).toContainText('Next action: Compare takes');
    await expect(review).toContainText('Stage: Recording');
    await expect(review).toContainText('No workspaces will be created or removed.');
    await shot('changes', review);
    expect(writes()).toEqual([library + '/song-details/offer']);
    await button(review, 'Save changes').click();
    await expect(review).toHaveCount(0);
    await expect(panel).toContainText('Saved priority 5');
    await button(panel, 'Plan a session').click();
    await expect(review.getByLabel('Minutes')).toHaveValue('30');
    await review.getByLabel('Session goal').fill('Mark the best takes for verse one');
    await review.getByLabel('Minutes').fill('45');
    await expect(review).toContainText('29 min');
    await review.getByLabel('Minutes').fill('30');
    await button(review, 'Review plan').click();
    await expect(review).toContainText('20 min');
    await shot('plan', review);
    await button(review, 'Save session plan').click();
    await expect(review).toHaveCount(0);
    await button(panel, 'Write recap').click();
    const note = 'Marked the best vocal takes for verse one',
      next = 'Finish the vocal comp';
    await review.getByLabel('Recap', { exact: true }).fill(note);
    await review.getByLabel('Next step').fill(next);
    await expect(review.getByRole('checkbox')).not.toBeChecked();
    await button(review, 'Review recap').click();
    await shot('recap', review);
    await button(review, 'Save recap').click();
    await expect(review).toHaveCount(0);
    await expect(panel).toContainText(note);
    await page.reload();
    await expect(panel).toContainText(note);
    await expect(panel).toContainText(next);
    await expect(panel.locator('.home-experience-hero')).toContainText('Album-1');
    await shot('resume');
    await button(panel, 'Plan a session').click();
    await expect(review.getByLabel('Session goal')).toHaveValue(next);
    await page.keyboard.press('Escape');
    const rows = (await projects()).rows;
    expect(
      rows
        .filter((r: any) => r.status === 'active')
        .map((r: any) => r.name)
        .sort()
    ).toEqual(['Album-1', 'Album-5']);
    expect(rows.find((r: any) => r.name === 'Album-1')).toMatchObject({
      stage: 'recording',
      priority: 5,
      next_action: 'Compare takes'
    });
    expect(rows.some((r: any) => r.facts)).toBe(false);
    // A status-only change is one explicit bulk write; edits are reviewed per
    // song; saving ends the set-up's Map card.
    expect(
      writes().filter(
        s =>
          !/(\/song-details\/offer|\/projects\/fields\/bulk|\/base-setup\/dismiss|\/(fields|goals|recaps)\/(review|commit))$/.test(
            s
          )
      )
    ).toEqual([]);
    expect(writes().filter(s => s.endsWith('/commit'))).toHaveLength(3);
  }
  expect((await get(library + '/projects?connection=connected&page_size=1')).total).toBe(0);
  expect(
    posts
      .slice(start)
      .filter(s => /\/(tickets|handoff|launch|activate|activation|open|open-in-app)(\/|$)/.test(s))
  ).toEqual([]);
  await page.locator('[data-cmd-view-mode="map"]').first().click();
  // The Overview asks; the Map's card, while it stands, only points there.
  const mapCard = page.locator('#musicHomeMapFolder');
  if (await mapCard.isVisible())
    await expect(mapCard).toContainText('Choose the ones you’re working on from Overview.');
  await expect(page.locator('[data-folder-ask]')).toBeHidden();
  await expect(page.locator('body')).not.toContainText('to put on the map');
  await shot('map');
  const dialog = await openSongsList(page);
  await expect(dialog).toBeVisible();
  await shot('songs');
}
