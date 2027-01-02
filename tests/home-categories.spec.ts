import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { installLocalCdn } from './helpers/offline-cdn';

// ORI_DEMO_SPLIT_PROFILE=1 wt demo. The marker and server must both
// identify the same disposable profile before creating any fixtures.
const sandbox = process.env.ORI_CATEGORIES_SANDBOX;
test.skip(!sandbox, 'Requires an isolated split demo profile');
test.describe.configure({ retries: 0, timeout: 50000 });
test('Home Categories uses only the requested folders', async ({ page, request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(root).toMatch(/\/ori-(?:demo|e2e)\.[^/]+$/);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  const paths = [
    'Documents/Tax Returns/receipt.pdf',
    'Documents/Demos/mix.wav',
    'Documents/Releases/list.txt',
    'Desktop/Studio/session.rpp',
    'Desktop/Client/go.mod',
    'Desktop/Unknown/list.txt',
    'Compositions/Track Pack/piano.wav',
    'Tax Archive/Private records/statement.pdf',
    '.ignored/Hidden/traces.txt',
    'Downloads/Private/hidden.mp3'
  ];
  const pa = async () =>
    (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  // Set ORI_CATEGORIES_PHASE=before, restart on this same sandbox, then
  // rerun with ORI_CATEGORIES_PHASE=after to check process persistence.
  const phase = process.env.ORI_CATEGORIES_PHASE;
  if (phase !== 'after') {
    const before = await pa();
    expect(before.state).toBe('needs_hire');
    for (const name of paths) {
      // Validate each existing parent before creating anything beneath it.
      let dir = home;
      for (const part of name.split('/').slice(0, -1)) {
        dir = join(dir, part);
        if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir);
        expect(lstatSync(dir).isDirectory()).toBe(true);
        expect(realpathSync(dir)).toBe(dir);
      }
      writeFileSync(join(home, name), 'unchanged', { flag: 'wx' });
    }
    const post = async (path: string, data: object) => {
      const res = await request.post(path, { data });
      expect(res.ok(), await res.text()).toBeTruthy();
    };
    await post('/api/onboarding/skip', {});
    await post('/api/settings/workspace-root', { workspace_root: '' });
    await post('/api/personal-assistant/hire', {
      request_id: 'category-hire',
      if_version: before.state_version || 0,
      display_name: 'Atlas',
      appearance: { mode: 'character', character: { catalog_id: 'project-coordinator' } },
      focus_areas: ['plan_my_day']
    });
  }
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1366, height: 900 });
  const shot = async (name: string) => {
    if (await panel.isVisible()) {
      const overflow = await panel.evaluate(el =>
        [el, el.querySelector('.pv-body')!].some(n => n.scrollWidth > n.clientWidth + 1)
      );
      expect(overflow, name + ' must fit horizontally').toBe(false);
    }
    await page.screenshot({
      path: join('tasks/evidence-home-categories', name + '.png'),
      animations: 'disabled'
    });
  };
  const panel = page.locator('dialog.home-categories[open]');
  const endpoint = '**/api/personal-assistant/home-categories';
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const location = (name: string) => panel.getByRole('checkbox', { name, exact: true });
  const homePath = panel.locator('.hc-home .hc-full-path');
  const expectDefaults = async () => {
    await expect(homePath).toHaveText(home);
    await expect(homePath).toBeVisible();
    for (const name of [
      'Documents',
      'Desktop',
      'Downloads',
      'Music',
      'Compositions',
      'Tax Archive'
    ])
      await expect(location(name)).toBeChecked();
    await expect(panel).toContainText('6 of 6 selected');
    await expect(panel.locator('.pv-actions .pv-primary')).toHaveText('Scan with Assistant');
    await expect(button('Scan with Assistant')).toBeEnabled();
    await expect(button('Scan locally instead')).toHaveClass(/hc-link/);
    await expect(button('Scan locally instead')).toBeEnabled();
  };
  const scans: string[] = [];
  let listings = 0;
  page.on('request', r => {
    if (r.url().endsWith('/home-categories') && r.postDataJSON().action === 'locations') listings++;
    if (
      /\/(everyday-folders|home-categories)$/.test(r.url()) &&
      ['scan', 'scan-discover'].includes(r.postDataJSON().action)
    )
      scans.push(r.url());
  });
  const workspaceIDs = async () =>
    (await (await request.get('/api/workspaces')).json()).workspaces
      .map((w: { id: string }) => w.id)
      .sort();
  const category = (name: string) =>
    panel.getByRole('combobox', { name: new RegExp('/' + name + '$') });
  const summary = panel.locator('.hc-memory');
  const done = panel.getByRole('button', { name: 'Done', exact: true });
  const map = page.locator('#homeCockpit');
  const unchanged = () => {
    for (const name of paths) expect(readFileSync(join(home, name), 'utf8')).toBe('unchanged');
  };
  const noPrompt = async () => {
    await expect(map).toHaveAttribute('data-view', 'map');
    await expect(
      page.locator('dialog[open], .modal.show, #projectInvitation:not([hidden])')
    ).toHaveCount(0);
  };
  const open = async () => {
    await page.locator('[data-home-categories]').click();
    await expect(panel).toBeVisible();
  };
  if (phase !== 'after') {
    await page.goto('/');
    await page.locator('#cockpitWelcome [data-home-welcome-action="primary"]').click();
    await page.locator('#personalAssistantHQBuild').click();
    await page.locator('[data-private-defer]').click();
    await expect(panel).toBeVisible({ timeout: 15000 });
    const before = await workspaceIDs();
    await expectDefaults();
    expect(listings).toBe(1);
    await shot('01-choose');
    await button('Skip for now').click();
    expect(scans).toEqual([]);
    await noPrompt();
    await expect(page.locator('.destinations [data-categories-toggle]')).toHaveCount(0);
    const opened = await request.post('/api/personal-assistant/home-categories', {
      headers: { Origin: baseURL! },
      data: { hq: (await pa()).hq_workspace_id, action: 'open' }
    });
    expect(await opened.json()).toMatchObject({ revision: '', shared: {} });
    await shot('08-home');
    await page.locator('[data-first-activity]').click();
    await expect(panel).toContainText('First steps · Categories');
    await expect(panel).toContainText('Choose where to look');
    await expectDefaults();
    await expect(page.locator('dialog.first-discovery[open]')).toHaveCount(0);
    expect(scans).toEqual([]);
    await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'dark'));
    await shot('17-first-steps');
    await button('Clear all').click();
    await expect(panel.locator('input:checked')).toHaveCount(0);
    await expect(button('Scan with Assistant')).toBeDisabled();
    await expect(button('Scan locally instead')).toBeDisabled();
    await button('Select all').click();
    await expectDefaults();
    expect(listings).toBe(2);
    await expect(panel.locator('.hc-places input:not(:checked)')).toHaveCount(0);
    await expect(panel).not.toContainText('.ignored');
    await expect(panel).not.toContainText('Track Pack');
    await expect(panel).not.toContainText('Private records');
    await expect(button('Scan locally instead')).toBeEnabled();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(homePath).toBeInViewport();
    for (const action of ['Skip for now', 'Scan with Assistant', 'Scan locally instead'])
      await expect(button(action)).toBeInViewport({ ratio: 1 });
    await shot('31-home-defaults');
    await page.setViewportSize({ width: 1366, height: 900 });
    expect(scans).toEqual([]);
    await button('Skip for now').click();
    await noPrompt();
    await page.goto('/?view=tree');
    await open();
    await expectDefaults();
    for (const name of ['Downloads', 'Music']) await location(name).uncheck();
    await location('Tax Archive').uncheck();
    await button('Refresh Home folders').click();
    await expect(button('Refresh Home folders')).toBeEnabled();
    for (const name of ['Downloads', 'Music', 'Tax Archive'])
      await expect(location(name)).not.toBeChecked();
    await expect(panel.locator('.hc-places input:checked')).toHaveCount(3);
    await shot('19-home-locations');
    await page.setViewportSize({ width: 390, height: 844 });
    await panel.getByLabel('Compositions', { exact: true }).scrollIntoViewIfNeeded();
    await shot('20-home-locations-narrow');
    await page.setViewportSize({ width: 1366, height: 900 });
    // Hold one request to make Stop reachable even with tiny folders.
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route(
      endpoint,
      async route => {
        await held;
        await route.abort().catch(() => {});
      },
      { times: 1 }
    );
    try {
      const pending = page.waitForRequest(endpoint);
      await button('Scan locally instead').click();
      await pending;
      await button('Stop scan').click();
      await expect(panel).toContainText('Scan stopped');
      await expect(homePath).toHaveText(home);
      for (const name of ['Downloads', 'Music', 'Tax Archive'])
        await expect(location(name)).not.toBeChecked();
      await shot('14-stop');
    } finally {
      release();
    }
    await button('Scan locally instead').click();
    for (const name of [
      'Music',
      'Software',
      'Tax',
      'Tax Returns',
      'Releases',
      'Unknown',
      'Demos',
      'Studio'
    ])
      await expect(panel).toContainText(name);
    await expect(panel).not.toContainText('Downloads');
    await expect(category('Track Pack')).toHaveValue('Music');
    await expect(panel).not.toContainText('Tax Archive');
    await expect(panel).not.toContainText('Private records');
    expect(scans).toHaveLength(2);
    expect(scans.every(url => url.endsWith('/home-categories'))).toBe(true);
    await expect(panel).toContainText('Local scan · Assistant not used');
    await shot('02-scan');
    const releases = panel.locator('details.hc-folder').filter({ hasText: 'Releases' });
    await releases.locator('summary').click();
    await expect(releases.locator('.hc-full-path')).toBeVisible();
    await expect(releases.locator('.hc-full-path')).toHaveText(join(home, 'Documents/Releases'));
    await releases.locator('summary').click();
    await category('Releases').selectOption('Music');
    await expect(category('Releases')).toHaveValue('Music');
    await button('Undo').click();
    await expect(category('Releases')).toHaveValue('');
    await button('New category').click();
    await panel.getByLabel('Category name').fill('Concerts');
    await button('Save changes').click();
    await button('Edit Concerts').click();
    await button('Rename Concerts').click();
    await panel.getByLabel('Category name').fill('Stage');
    await button('Save changes').click();
    await button('Edit Stage').click();
    await button('Merge Stage').click();
    await panel.getByLabel('Merge into').selectOption('Music');
    await button('Save changes').click();
    await button('Edit Music').click();
    await button('Split Music').click();
    await panel.getByRole('checkbox', { name: /Studio$/ }).check();
    await panel.getByLabel('Category name').fill('Sessions');
    await shot('03-split');
    await button('Save changes').click();
    await expect(category('Studio')).toHaveValue('Sessions');
    await button('Undo').click();
    await expect(category('Studio')).toHaveValue('Music');
    await category('Releases').selectOption('Music');
    await expect(category('Releases')).toHaveValue('Music');
    await expect(category('Unknown')).toHaveValue('');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'dark'));
    await shot('04-narrow');
    await category('Tax Returns').scrollIntoViewIfNeeded();
    await expect(category('Tax Returns')).toBeInViewport();
    await button('Assistant memory').click();
    await expect(panel.locator('input:checked')).toHaveCount(0);
    const music = panel.getByRole('checkbox', { name: 'Music', exact: true });
    await music.check();
    await panel.getByRole('checkbox', { name: /Releases$/ }).check();
    await expect(panel.locator('.hc-full-path:visible')).toHaveText(
      join(home, 'Documents/Releases')
    );
    await shot('05-memory');
    // Lose the reply after the grant is committed. The cached review still
    // says sharing is off and must never be rendered as a fallback.
    await page.route(
      endpoint,
      async route => {
        const res = await route.fetch();
        expect(res.ok()).toBe(true);
        await route.abort();
      },
      { times: 1 }
    );
    await button('Save sharing').click();
    await expect(panel).toContainText('Showing the latest saved');
    await expect(summary).toContainText('Releases');
    await shot('15-lost-reply');
    await button('Assistant memory').click();
    await expect(panel.locator('input:checked')).toHaveCount(2);
    await button('Save sharing').click();
    await expect(summary).toContainText('Releases');
    await expect(summary).not.toContainText('Studio');
    await expect(summary).not.toContainText('Tax');
    await shot('06-approved');
    await done.click();
    await noPrompt();
    await shot('09-map-narrow');
    unchanged();
    expect(await workspaceIDs()).toEqual(before);
    if (phase === 'before') return;
  }
  await page.goto('/?view=map');
  const before = await workspaceIDs();
  await open();
  await expect(category('Releases')).toHaveValue('Music');
  await expect(category('Track Pack')).toHaveValue('Music');
  await expect(panel).not.toContainText('Tax Archive');
  await expect(category('Unknown')).toHaveValue('');
  await expect(summary).toContainText('Releases');
  await button('Assistant memory').click();
  await expect(panel.locator('input:checked')).toHaveCount(2);
  await shot('10-memory-desktop');
  const preview = async () => {
    const res = await request.get('/api/personal-assistant/knowledge/provider-preview');
    expect(res.ok()).toBe(true);
    return (await res.json()).facts.map((f: { text: string }) => f.text);
  };
  expect(await preview()).toEqual([
    'Folder category: Music',
    'Saved location for Music: ' + join(home, 'Documents/Releases')
  ]);
  await button('Revoke all').click();
  await expect(summary).toContainText('sharing is off');
  await expect(category('Releases')).toHaveValue('Music');
  expect(await preview()).toEqual([]);
  await shot('07-revoked');
  const priorListings = listings;
  await button('Choose locations').click();
  await expect(homePath).toHaveText(home);
  await expect(panel.getByLabel('Compositions', { exact: true })).toBeChecked();
  await expect(location('Tax Archive')).toBeVisible();
  expect(listings).toBe(priorListings + 1);
  for (const name of ['Downloads', 'Music', 'Tax Archive'])
    await expect(location(name)).not.toBeChecked();
  await shot('32-home-reopened');
  await panel.getByLabel('Music', { exact: true }).check();
  // The server already saved this scan when Stop arrives. A fresh read
  // must show the partial result, even though the browser missed the reply.
  let committed!: () => void;
  const saved = new Promise<void>(resolve => {
    committed = resolve;
  });
  let releaseReply!: () => void;
  const holdReply = new Promise<void>(resolve => {
    releaseReply = resolve;
  });
  await page.route(
    endpoint,
    async route => {
      const res = await route.fetch();
      expect(res.ok()).toBe(true);
      committed();
      await holdReply;
      await route.abort().catch(() => {});
    },
    { times: 1 }
  );
  try {
    await button('Scan locally instead').click();
    await saved;
    await button('Stop scan').click();
    await expect(panel).toContainText('Showing the latest results');
    await expect(panel).toContainText('Partial results');
    await expect(button('Undo')).toHaveCount(0);
    await shot('16-late-stop');
  } finally {
    releaseReply();
  }
  await button('Choose locations').click();
  await button('Scan locally instead').click();
  await expect(panel).toContainText('Partial results');
  await expect(panel).toContainText('Couldn’t check the Music folder');
  await expect(category('Releases')).toHaveValue('Music');
  await shot('11-partial');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('12-partial-narrow');
  await done.click();
  await noPrompt();
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.locator('[data-first-activity]').click();
  await expect(summary).toContainText('sharing is off');
  await expect(category('Releases')).toHaveValue('Music');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('18-first-steps-saved');
  await expect(button('Other first steps')).toBeInViewport();
  await expect(done).toBeInViewport();
  await done.click();
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.locator('#cockpitNewWorkspaceBtn').click();
  await expect(page.locator('#nameWorkspaceModal')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#cockpitQuickSetup').click();
  await expect(page.locator('#everydayFolders')).toBeVisible();
  await shot('13-quick-setup');
  unchanged();
  expect(await workspaceIDs()).toEqual(before);

  // Now supply one pre-existing workspace link independently of Categories.
  // Only an exact match to a saved folder should make it into the overview.
  const create = await request.post('/api/workspaces', {
    data: { name: 'Release desk', blank: true }
  });
  expect(create.ok(), await create.text()).toBeTruthy();
  const { folder } = await create.json();
  const attach = await request.post(`/api/workspaces/${folder.id}/directories`, {
    data: { name: 'Releases', path: join(home, 'Documents/Releases') }
  });
  expect(attach.ok(), await attach.text()).toBeTruthy();
  const withDesk = await workspaceIDs();
  const priorScans = scans.length;
  await page.goto('/?view=map');
  const nav = page.locator('nav.destinations');
  const music = nav.locator('[data-category="Music"]');
  const toggle = nav.getByRole('button', { name: 'Categories', exact: true });
  await expect(music).toBeVisible();
  await expect(nav.locator('[data-category="Tax"] small')).toHaveText('0 findings');
  await nav.locator('[data-category-toggle="Tax"]').click();
  await expect(nav.locator('[data-category-folders="Tax"] small')).toHaveText('1');
  await nav.locator('[data-category-toggle="Tax"]').click();
  await toggle.click();
  await expect(music).toBeHidden();
  await toggle.press('Enter');
  await expect(music).toBeVisible();
  await shot('56-sidebar');
  await music.click();
  await expect(panel.getByRole('heading', { name: 'Music', exact: true })).toBeVisible();
  for (const name of ['Studio', 'Demos', 'Releases', 'Track Pack'])
    await expect(category(name)).toHaveValue('Music');
  await expect(category('Tax Returns')).toHaveCount(0);
  await expect(panel.locator('.hc-related a')).toHaveText('Release desk');
  await expect(panel.locator('.hc-invite')).toContainText('Looking for music projects?');
  await expect(button('Explore Music')).toBeVisible();
  await expect(button('First Look')).toHaveCount(0);
  const portrait = panel.locator('.hc-portrait .agent-avatar');
  await expect(portrait).toHaveAttribute('data-aa-character', 'project-coordinator');
  await portrait.locator('img').evaluate(img => (img as HTMLImageElement).decode());
  await expect(portrait).toHaveCSS('width', '48px');
  await shot('57-category-overview');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(portrait).toHaveCSS('width', '40px');
  await shot('61-music-invitation-narrow');
  await page.setViewportSize({ width: 1366, height: 900 });
  await button('Explore Music').click();
  await expect(button('Scan locally')).toBeDisabled();
  await expect(panel.getByLabel('Category to explore')).toHaveValue('Music');
  await button('Back to categories').click();
  await panel.getByRole('link', { name: /Release desk/ }).click();
  await expect(page).toHaveURL(new RegExp('/workspaces/' + folder.folder_slug));
  await expect(music).toBeVisible();
  const deskURL = page.url();
  await nav.getByRole('button', { name: 'New category' }).click();
  await panel.getByLabel('Category name').fill('Live & stage');
  await button('Save changes').click();
  await expect(panel).toContainText('No folders yet');
  await expect(panel.locator('.hc-related a')).toHaveCount(0);
  await button('Edit Live & stage').click();
  await button('Rename Live & stage').click();
  await panel.getByLabel('Category name').fill('Live shows');
  await button('Save changes').click();
  await expect(panel.getByRole('heading', { name: 'Live shows' })).toBeVisible();
  await button('Add folders').click();
  await panel.getByRole('checkbox', { name: /Unknown$/ }).check();
  await button('Add 1 folder').click();
  await expect(category('Unknown')).toHaveValue('Live shows');
  await shot('60-category-added');
  await done.click();
  await nav.locator('[data-category-toggle="Live shows"]').click();
  const connected = nav.locator('[data-category-folders="Live shows"]');
  await expect(connected.locator('small')).toHaveText('1');
  await expect(nav.locator('[data-category="Live shows"] small')).toHaveText('0 findings');
  await connected.click();
  await expect(category('Unknown')).toHaveValue('Live shows');
  await button('Category overview').click();
  await button('All categories').click();
  await button('Undo').click();
  await expect(connected.locator('small')).toHaveText('0');
  await done.click();
  await expect(page).toHaveURL(deskURL);
  await expect(nav.locator('[data-category="Live shows"] small')).toHaveText('0 findings');
  await expect(nav.locator('[data-category="Live & stage"]')).toHaveCount(0);
  await page.reload();
  await nav.locator('[data-category="Live shows"]').click();
  await button('All categories').click();
  await expect(category('Unknown')).toHaveValue('');
  await expect(summary).toContainText('sharing is off');
  await done.click();
  expect(scans).toHaveLength(priorScans);
  expect(await workspaceIDs()).toEqual(withDesk);
  expect(await preview()).toEqual([]);
  unchanged();

  // On an identity change, clear the visible list and any open private overview.
  await music.click();
  await expect(category('Releases')).toHaveValue('Music');
  await page.evaluate(() =>
    document.dispatchEvent(
      new CustomEvent('personal-assistant:status', {
        detail: { personalAssistant: { state: 'paused' } }
      })
    )
  );
  await expect(panel).toHaveCount(0);
  await expect(nav.locator('[data-category]')).toHaveCount(0);
});
