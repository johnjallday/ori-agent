import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshMusicDemo } from './helpers/music-demo';
import { confirmBaseManagers } from './helpers/base-managers';
import { installLocalCdn } from './helpers/offline-cdn';

// One fresh split-profile wt demo per mode. Only the reviewed Ori installer
// may install Music, and only into the disposable profile verified by the helper.
const sandbox = process.env.ORI_BASE_MIXED_SANDBOX;
const manual = process.env.ORI_BASE_MANUAL === '1';
test.skip(!sandbox, 'Requires an isolated Music setup demo');
test.describe.configure({ retries: 0, timeout: 190000 });
let model: Awaited<ReturnType<typeof freshMusicDemo>>['model'];
test.afterAll(async () => {
  await model?.stop();
});

test('recover two Bases and one Desktop link, then visit Studio and return from Desktop', async ({
  page,
  request,
  baseURL
}) => {
  const demo = await freshMusicDemo(request, baseURL, sandbox!);
  model = demo.model;
  const { home } = demo;
  const desktop = join(home, 'Desktop');
  const music = ['Music/Night', 'Studio/Dawn'].map(folder => {
    mkdirSync(join(home, folder));
    const path = join(home, folder, 'mix.rpp');
    writeFileSync(path, 'unchanged', { flag: 'wx' });
    return path;
  });
  const old = new Date(Date.now() - 17 * 86400000);
  for (let n = 0; n < 10; n++) {
    const path = join(desktop, 'Screenshot 2026-01-07 at 10.12.0' + n + '.png');
    writeFileSync(
      path,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64'
      ),
      { flag: 'wx' }
    );
    utimesSync(path, old, old);
  }
  const files = () =>
    readdirSync(desktop)
      .filter(name => name.endsWith('.png'))
      .sort()
      .map(name => [name, readFileSync(join(desktop, name), 'base64')]);
  const originals = files();
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  if (manual) await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  await page.setViewportSize(manual ? { width: 390, height: 844 } : { width: 1440, height: 1000 });
  page.setDefaultTimeout(15000);
  const shot = async (name: string) => {
    const dialog = page.locator('dialog[open]').last();
    if (await dialog.isVisible())
      expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: join('tasks/evidence-base-first-steps', manual ? 'manual' : 'scan', name + '.png'),
      animations: 'disabled'
    });
  };
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' });
  const panel = page.locator('dialog.first-discovery[open]');
  const plans: string[] = [],
    folders: string[] = [],
    operations: any[] = [],
    hires: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => {
    if (r.method() === 'PUT' && r.url().includes('/roles/')) hires.push(r.url());
    if (r.method() !== 'POST') return;
    if (r.url().endsWith('/music-base')) plans.push(r.postDataJSON().action);
    if (r.url().endsWith('/everyday-folders')) folders.push(r.postDataJSON().action);
    if (r.url().endsWith('/create-operations')) operations.push(r.postDataJSON().request);
    if (r.url().endsWith('/welcome/manager') || r.url().endsWith('/folder-manager-look'))
      hires.push(r.url());
  });
  const list = async () => (await (await request.get('/api/workspaces')).json()).workspaces;
  await page.goto('/?view=map');
  await button('First steps').click();
  await button('Other first steps').click();
  if (manual) await button('Choose without scanning').click();
  else {
    await button(/^Discover on my/).click();
    await button('Allow one scan').click();
    await expect(panel).toContainText('REAPER', { timeout: 25000 });
    await button('Clear all').click();
    const more = panel.getByText('More interests');
    if (await more.isVisible()) await more.click();
  }
  for (const name of [/^Desktop/, manual ? /^Making music/ : /^Music Production/, /^Writing/])
    await panel.getByRole('checkbox', { name }).check();
  await shot('01-selection');
  await button('Review 3 choices').click();
  await expect(panel).toContainText(/Required plugin|Couldn’t verify|Needs review/, {
    timeout: 60000
  });
  await shot('02-review');
  await expect(panel).toContainText('2 new Bases · 1 folder link');
  await expect(panel).toContainText(desktop);
  const submit = button(
    /^(Download & set up|Update & set up|Enable & set up|Set up|Create) (my map|Base|2 Bases)$/
  );
  if (!manual) {
    // Acknowledge neither the link nor the next Base. Only the GET for the
    // original operation should resolve the second interruption.
    await page.route(
      '**/api/personal-assistant/everyday-folders',
      async route => {
        expect(route.request().postDataJSON().action).toBe('setup');
        expect((await route.fetch()).ok()).toBeTruthy();
        await route.abort();
      },
      { times: 1 }
    );
    await submit.click();
    await confirmBaseManagers(page, 2);
    await expect(panel).toContainText('Saved · Linked in place', { timeout: 60000 });
    await expect(panel).toContainText('Pending');
    await shot('03-link-saved');
    expect(operations).toHaveLength(0);
    await page.reload();
    await button('First steps').click();
    await expect(panel).toContainText('2 new Bases', { timeout: 60000 });
    expect(
      await page.evaluate(() =>
        JSON.stringify(
          Object.entries(sessionStorage).filter(([k]) => k.startsWith('ori.firstSteps.setup.'))
        )
      )
    ).not.toMatch(/REAPER|mix.rpp|\/Desktop|review|evidence/);
    let saved!: () => void;
    const committed = new Promise<void>(resolve => (saved = resolve));
    let release!: () => void;
    const hold = new Promise<void>(resolve => (release = resolve));
    await page.route(
      '**/create-operations/*/confirm',
      async route => {
        expect((await route.fetch()).ok()).toBeTruthy();
        saved();
        await hold;
        await route.abort().catch(() => {});
      },
      { times: 1 }
    );
    await submit.click();
    await confirmBaseManagers(page, 2);
    await committed;
    const partial = await list();
    expect(partial).toHaveLength(3);
    const writingID = partial.find((ws: any) => ws.name === 'Writing').id;
    const rename = async (name: string) => {
      const response = await request.put('/api/workspaces/' + writingID, { data: { name } });
      expect(response.ok(), await response.text()).toBeTruthy();
    };
    await rename('Essays');
    try {
      await page.reload();
    } finally {
      release();
    }
    await button('First steps').click();
    await expect(panel).toContainText('Saved · Base', { timeout: 60000 });
    await expect(panel).toContainText('Essays');
    await expect(panel).toContainText('1 new Base');
    await shot('04-recovered');
    expect(
      await page.evaluate(() => localStorage.getItem('ori.workspaceCreationOperation.v1'))
    ).toBeNull();
    await rename('Writing');
    await page.reload();
    await button('First steps').click();
    await expect(panel).toContainText('Saved · Base', { timeout: 60000 });
  } else {
    await page.route('**/api/personal-assistant/music-base', async route => {
      if (route.request().postDataJSON().action !== 'create') return route.continue();
      const response = await route.fetch();
      expect(response.ok(), await response.text()).toBeTruthy();
      await route.abort();
    });
  }
  await submit.click();
  await confirmBaseManagers(page, manual ? 2 : 1);
  if (manual) {
    await expect(panel).toContainText('Saved · Music Base', { timeout: 90000 });
    await page.reload();
    await button('First steps').click();
    await expect(panel).toContainText('Saved · Music Base');
    await shot('04-recovered');
    await button('Meet your team').click();
  }
  await expect(panel).toContainText('Meet your team', { timeout: 90000 });
  await expect(button('Hire Luna')).toBeVisible();
  await expect(panel.getByText('Hired', { exact: true })).toHaveCount(2);
  await shot('05-managers');
  await button('I’ll decide later').click();
  await expect(button('Review screenshots on Desktop')).toBeVisible();
  await shot('06-activity');
  const workspaces = await list();
  expect(workspaces).toHaveLength(4);
  const ws = (name: string) => workspaces.find((row: any) => row.name === name);
  const writing = ws('Writing'),
    base = ws('Music Production'),
    desk = ws('Desktop');
  for (const row of [writing, base, desk]) {
    expect(row.agent_count).toBe(row === desk ? 0 : 1);
    expect(row.open_task_count).toBe(0);
    expect(row.parent_id).toBeFalsy();
    expect(row.shared_data?.discovery_interest).toBeUndefined();
  }
  expect(writing.kind).toBe('group');
  expect(writing.shared_data.interest_base_v1).toBe(writing.id + ':' + writing.owner_user_id);
  expect(base.kind).toBe('group');
  expect(desk.shape).toBe('anchored');
  expect(desk.directory_references.some((r: any) => r.path === desktop)).toBeTruthy();
  const roots = async () =>
    (await request.get('/api/workspaces/' + base.id + '/assistant-program/library/roots')).json();
  expect(await roots()).toMatchObject({ initialized: true, total_roots: 0 });
  await page.locator('.first-start').filter({ hasText: 'Music Production' }).click();
  await button('Set up my studio').click();
  const studio = page.locator('dialog.music-links[open]');
  await expect(studio).toContainText('Workspaces');
  await shot('07-studio');
  await page.keyboard.press('Escape');
  await button('Continue setup').click();
  await expect(studio).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await roots()).toMatchObject({ total_roots: 0 });
  await page.goto('/?view=map');
  await button('First steps').click();
  await button('Review screenshots on Desktop').click();
  const bench = page.locator('dialog.desktop-guided[open]');
  await expect(bench).toContainText('Older · 10');
  await expect(bench.locator('input:checked')).toHaveCount(0);
  await shot('08-desktop');
  await button('Back to Atlas').click();
  await expect(page.locator('dialog[open]')).toContainText('Welcome back.');
  await shot('09-return');
  expect(files()).toEqual(originals);
  for (const path of music) expect(readFileSync(path, 'utf8')).toBe('unchanged');
  expect(hires).toEqual([]);
  expect(folders.filter(s => s !== 'review')).toEqual(manual ? ['setup'] : ['scan', 'setup']);
  expect(plans.filter(s => s === 'install').length).toBeLessThanOrEqual(1);
  expect(plans.filter(s => s === 'create')).toHaveLength(1);
  expect(operations).toEqual([
    {
      kind: 'group',
      name: 'Writing',
      interest_base: true,
      base_manager: expect.objectContaining({ name: 'Piper', mode: 'create' })
    }
  ]);
  expect((await list()).map((w: any) => w.id).sort()).toEqual(
    workspaces.map((w: any) => w.id).sort()
  );
  expect(errors).toEqual([]);
});
