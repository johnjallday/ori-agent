import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { client, sandboxHome } from './helpers/music-shortlist-base';
import { baseManagerModels, confirmBaseManagers } from './helpers/base-managers';

const sandbox = process.env.ORI_COLLECTION_SANDBOX;
const evidence = 'tasks/evidence-base-collection-setup';
// Run the full spec against an empty split profile, then stop the demo.
// Reopen that same sandbox and set ORI_COLLECTION_RESTART=1 with -g 'restart recovery'.
test.skip(!sandbox, 'Requires an isolated split-profile wt demo');
baseManagerModels();

async function shot(page: Page, name: string) {
  await page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
  expect(
    await page
      .locator('dialog[open]')
      .evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1))
  ).toBeTruthy();
}

test.beforeEach(async ({ page, request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = await sandboxHome(request, root);
  expect(home).toBe(join(root, 'home'));
  if (process.env.ORI_COLLECTION_RESTART) {
    await installLocalCdn(page);
    return;
  }
  const { post } = client(request);
  await post('/api/onboarding/skip', {});
  await post('/api/settings/workspace-root', { workspace_root: join(home, 'Ori Workspaces') });
  await post('/api/settings/system-model', { provider: 'lmstudio', model: 'stand-in-one' });
  await installLocalCdn(page);
  page.setDefaultTimeout(10000);
});

async function addBase(page: Page, code = false) {
  await page.goto('/?view=map');
  await page.getByRole('button', { name: 'Add Base', exact: true }).press('Enter');
  const dialog = page.locator('#addBaseDialog');
  const name = (code ? 'Workshop ' : 'Home Projects ') + randomUUID().slice(0, 5);
  if (code) {
    const preset = dialog.getByRole('button', { name: 'Software Development' });
    await preset.press('Enter');
    await expect(preset).toHaveAttribute('aria-pressed', 'true');
  }
  await dialog.getByLabel('Base name').fill(name);
  if (code) await shot(page, '01-interest');
  await dialog.getByLabel('Base name').press('Enter');
  await confirmBaseManagers(page);
  await expect(page.locator('.interest-base .base-offer')).toBeVisible();
  return '/api/workspaces/' + (await page.locator('body').getAttribute('data-interest-base'));
}

test('a selected interest follows the Base independently of name and appearance', async ({
  page
}) => {
  await addBase(page, true);
  const pick = page.locator('[data-room-control=interest]');
  await expect(pick).toHaveValue('code');
  await shot(page, '01-saved');
  for (const choice of ['', 'code']) {
    const saved = page.waitForResponse(r => r.url().endsWith('/collected/room') && r.ok());
    await pick.selectOption(choice);
    await saved;
    await page.reload();
    await expect(pick).toHaveValue(choice);
    await expect(page.locator('[data-room-control=appearance]')).toHaveValue('study');
  }
});

test('setup starts with materials and a goal needs a separate note confirmation', async ({
  page,
  request
}) => {
  const api = await addBase(page);
  const sheet = page.locator('dialog.base-guide[open]');
  const { get } = client(request);
  const saved = async () => (await get(api + '/assistant-program/collected?room=1')).items;
  await page.locator('[data-guide=open]').press('Enter');
  for (const title of ['Link folders', 'Add files', 'Save a link', 'Write a note'])
    await expect(sheet.getByText(title, { exact: true })).toBeVisible();
  await expect(sheet.getByLabel('Your goal')).toHaveCount(0);
  await shot(page, '02-materials');
  await sheet.getByRole('button', { name: 'Maybe later' }).press('Enter');
  await page.reload();
  await page.locator('[data-guide=open]').press('Enter');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, '02-mobile');
  await sheet.getByText('I’m starting from scratch').press('Enter');
  await sheet.getByLabel('Your goal').fill('Restore the garden');
  await shot(page, '02-goal');
  await sheet.getByRole('button', { name: 'Save goal' }).press('Enter');
  const form = page.locator('dialog.music-collected[open]');
  await expect(form.locator('textarea')).toHaveValue(/Restore the garden/);
  await expect(form.locator('textarea')).toHaveJSProperty('rows', 9);
  await shot(page, '02-first-note');
  expect(await saved()).toHaveLength(0);
  await form.getByText('Cancel').press('Enter');
  await page.reload();
  await expect(page.locator('.base-offer')).toContainText('Restore the garden');
  await page.getByText('Draft a note', { exact: true }).press('Enter');
  await form.getByLabel('Title').fill('Seeds');
  await form.locator('textarea').fill('Try marigolds');
  await form.getByText('Save note', { exact: true }).click();
  await expect(form).toHaveCount(0);
  expect((await saved()).map((x: any) => x.title)).toEqual(['Seeds']);
});

test('live local suggestion groups only reviewed materials, without a goal', async ({
  page,
  request
}) => {
  test.skip(!process.env.ORI_COLLECTION_OLLAMA, 'Explicit local model required');
  test.setTimeout(100000);
  const { get, post } = client(request);
  const home = await sandboxHome(request, sandbox!);
  const model = process.env.ORI_COLLECTION_OLLAMA!;
  await post('/api/settings/system-model', { provider: 'ollama', model });
  const api = await addBase(page);
  const room = async () => get(api + '/assistant-program/collected?room=1');
  const sheet = page.locator('dialog.base-guide[open]');
  const visits: string[] = [];
  page.on('request', r => {
    if (r.url().includes('example.com/tiles')) visits.push(r.url());
  });
  await page.locator('[data-guide=open]').click();
  const root = join(home, 'Test ' + randomUUID().slice(0, 5));
  mkdirSync(root);
  for (const name of ['Kitchen plans', 'Bathroom estimates']) {
    const path = join(root, name);
    mkdirSync(path);
    writeFileSync(join(path, 'private.txt'), 'Unopened');
    await sheet.locator('[data-source=folder]').click();
    const picker = page.locator('dialog.folder-path-dialog');
    await picker.locator('input').fill(path);
    await picker.getByText('Use this path').click();
    await expect(picker).toBeHidden();
    await expect(sheet).toContainText('read-only access');
  }
  await sheet.locator('[data-source=file]').click();
  await sheet.locator('input[type=file]').setInputFiles({
    name: 'Kitchen budget.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Private file')
  });
  await sheet.getByText('Upload copies').click();
  await expect(sheet.locator('.guide-counts')).toContainText('1 file');
  for (const kind of ['reference', 'idea']) {
    await sheet.locator('[data-source=' + kind + ']').click();
    const form = page.locator('dialog.music-collected[open]');
    if (kind === 'reference')
      await form.getByLabel('Web address').fill('https://example.com/tiles');
    await form.getByLabel('Title').fill(kind === 'reference' ? 'Tile designs' : 'Excluded note');
    await form.locator('textarea').fill('Private reminder');
    await form.locator('button[type=submit]').click();
    await expect(form).toHaveCount(0);
  }
  await expect(sheet.locator('.guide-counts')).toContainText('1 note');
  await shot(page, '03-added');
  await sheet.getByText('Done', { exact: true }).click();
  await page.reload();
  await page.locator('[data-guide=groups]').click();
  await expect(sheet).toContainText(model);
  await expect(sheet.getByRole('checkbox')).toHaveCount(5);
  await sheet.getByRole('checkbox', { name: /Excluded note/ }).uncheck();
  await expect(sheet).toContainText('Send and suggest (4)');
  await shot(page, '03-names');
  expect((await room()).collection.groups).toBeUndefined();
  await sheet.getByText('Send and suggest (4)').click();
  await expect(sheet.locator('input[aria-label="Name of group 1"], [role=alert]')).toBeVisible({
    timeout: 50000
  });
  await expect(sheet.getByLabel('Name of group 1')).toBeVisible();
  await sheet.getByLabel('Name of group 1').fill('Renovation');
  await expect(sheet).not.toContainText('Excluded note');
  await shot(page, '03-suggestion');
  expect((await room()).collection.groups).toBeUndefined();
  await sheet.getByText('Use groups').click();
  await expect(sheet).toHaveCount(0);
  const saved = await room();
  expect(Object.values(saved.collection.groups)).toContain('Renovation');
  expect(Object.keys(saved.collection.groups)).toHaveLength(4);
  expect(
    saved.collection.groups['note:' + saved.items.find((x: any) => x.title === 'Excluded note').id]
  ).toBeUndefined();
  await page.reload();
  const overview = page.getByRole('region', { name: 'Base collection' });
  await expect(overview.getByRole('heading', { name: 'Renovation', exact: true })).toBeVisible();
  await expect(
    overview.locator('.collection-group').filter({ hasText: 'Other items' })
  ).toContainText('Excluded note');
  await expect(overview.locator('.base-entry')).toHaveCount(5);
  await page.setViewportSize({ width: 1440, height: 1050 });
  await overview.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await overview
    .locator('.collection-group')
    .filter({ hasText: 'Other items' })
    .scrollIntoViewIfNeeded();
  await shot(page, '05-groups');
  await overview.getByRole('button', { name: /^Tile designs/ }).press('Enter');
  const detail = page.locator('dialog.music-collected[open]');
  await expect(detail.getByRole('link', { name: 'https://example.com/tiles' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(overview.getByRole('button', { name: /^Tile designs/ })).toBeFocused();
  expect(visits).toEqual([]);
  expect((await get(api + '/base-guide')).confirmed).toBeUndefined();
});

test('declining access and an unavailable model leave manual collection and removal usable', async ({
  page,
  request
}) => {
  const home = await sandboxHome(request, sandbox!);
  const api = await addBase(page);
  const { get } = client(request);
  const links = async () =>
    (await get(api + '/directories')).directories.filter((d: any) => !d.internal);
  const room = async () => get(api + '/assistant-program/collected?room=1');
  const sheet = page.locator('dialog.base-guide[open]');
  const picker = page.locator('dialog.folder-path-dialog');
  const overview = page.getByRole('region', { name: 'Base collection' });
  const root = join(home, 'Samples ' + randomUUID().slice(0, 5));
  mkdirSync(root);
  const original = join(root, 'Copy.txt');
  writeFileSync(original, 'Keep me', { flag: 'wx' });
  const actions: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/base-guide'))
      actions.push(r.postDataJSON().action);
  });
  await page.locator('[data-guide=open]').click();
  await sheet.locator('[data-source=folder]').click();
  await picker.getByText('Cancel').press('Enter');
  await sheet.locator('[data-source=folder]').click();
  await picker.locator('input').fill(home);
  const refused = page.waitForResponse(r => r.url().endsWith('/folder-picker/select-path'));
  await picker.getByText('Use this path').press('Enter');
  expect((await refused).ok()).toBe(false);
  await expect(picker.getByRole('status')).not.toBeEmpty();
  expect(await links()).toEqual([]);
  await shot(page, '06-refusal');
  await picker.locator('input').fill(root);
  await picker.getByText('Use this path').click();
  await expect(sheet).toContainText('read-only access');
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(overview.locator('.base-entry')).toHaveCount(1);
  await page.route('**' + api + '/base-guide', route => {
    if (
      route.request().method() === 'POST' &&
      route.request().postDataJSON().action === 'group_preview'
    )
      return route.fulfill({
        status: 503,
        json: { error: { message: 'Manager model unavailable.' } }
      });
    return route.continue();
  });
  await page.locator('[data-guide=groups]').click();
  await expect(sheet.getByRole('alert')).toContainText('Manager model unavailable');
  await shot(page, '06-no-model');
  await sheet.getByText('Skip').press('Enter');
  expect((await room()).collection.groups).toBeUndefined();
  await overview.getByText('Add materials').click();
  await sheet.locator('[data-source=file]').click();
  await sheet.locator('input[type=file]').setInputFiles(original);
  await sheet.getByText('Upload copies').click();
  await expect(sheet).toContainText('1 file copied');
  await sheet.locator('[data-source=idea]').click();
  const note = page.locator('dialog.music-collected[open]');
  await note.getByLabel('Title').fill('To revisit');
  await note.locator('button[type=submit]').click();
  await expect(note).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(overview.locator('.base-entry')).toHaveCount(3);
  await page.reload();
  await expect(overview.locator('.base-entry')).toHaveCount(3);
  await page.setViewportSize({ width: 1440, height: 960 });
  await overview.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await shot(page, '06-manual');
  for (const [index, action] of [
    'Unlink Samples',
    'Delete To revisit',
    'Trash Copy.txt'
  ].entries()) {
    page.once('dialog', dialog => dialog.accept());
    await overview.getByRole('button', { name: new RegExp('^' + action) }).press('Enter');
    await expect(overview.locator('.base-entry')).toHaveCount(2 - index);
  }
  await page.reload();
  await expect(page.locator('[data-room-control=interest]')).toBeVisible();
  await expect(overview.locator('.base-entry')).toHaveCount(0);
  expect(await links()).toEqual([]);
  expect((await room()).items).toEqual([]);
  expect(readFileSync(original, 'utf8')).toBe('Keep me');
  expect(actions).toEqual(['group_preview']);
});

test('discover six projects, exclude one and link only five directories', async ({
  page,
  request
}) => {
  test.setTimeout(70000);
  const api = await addBase(page, true);
  const { get } = client(request);
  const before = (await get('/api/workspaces')).folders.length;
  const home = await sandboxHome(request, sandbox!);
  const root = join(home, 'Development ' + randomUUID().slice(0, 5));
  mkdirSync(root);
  const names = ['Atlas', 'Beacon', 'Compass', 'Drift', 'Elm', 'Field'];
  const markers = [
    'go.mod',
    'package.json',
    'pyproject.toml',
    'requirements.txt',
    'Cargo.toml',
    '.git'
  ];
  for (const [i, name] of names.entries()) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, markers[i]), 'Unchanged', { flag: 'wx' });
  }
  const empty = join(root, 'Notes');
  mkdirSync(empty);
  const sheet = page.locator('dialog.base-guide[open]');
  const picker = page.locator('dialog.folder-path-dialog');
  const choose = async (path: string) => {
    await picker.locator('input').fill(path);
    await picker.getByText('Use this path').press('Enter');
    await expect(picker).toHaveCount(0);
  };
  const links = async () =>
    (await get(api + '/directories')).directories.filter((d: any) => !d.internal);
  await page.locator('[data-guide=open]').press('Enter');
  await shot(page, '04-software');
  await sheet.getByText('Choose a projects folder').click();
  await choose(empty);
  await sheet.getByText('Find projects inside').press('Enter');
  await expect(sheet).toContainText('No projects found');
  await shot(page, '04-empty');
  await sheet.getByText('Pick individual projects').click();
  await choose(join(root, 'Atlas'));
  await expect(sheet).toContainText('Review 1 project');
  await sheet.getByText('Pick another project').click();
  await choose(join(root, 'Atlas'));
  await expect(sheet).toContainText('already in this review');
  await shot(page, '04-duplicate');
  const second = join(empty, 'Atlas');
  mkdirSync(second);
  writeFileSync(join(second, 'go.mod'), 'Another', { flag: 'wx' });
  await sheet.getByText('Pick another project').click();
  await choose(second);
  await expect(sheet.getByRole('checkbox', { name: /Atlas/ })).toHaveCount(2);
  await expect(sheet.getByText(join(root, 'Atlas'), { exact: true })).toBeVisible();
  await expect(sheet.getByText(second, { exact: true })).toBeVisible();
  await sheet.getByText('Back', { exact: true }).press('Enter');
  await sheet.getByText('Choose a projects folder').click();
  await choose(root);
  await sheet.getByText('Find projects inside').press('Enter');
  await expect(sheet.getByRole('checkbox')).toHaveCount(6);
  await sheet.getByText('Clear all').click();
  await expect(sheet.getByText('Link 0 projects')).toBeDisabled();
  await sheet.getByText('Select all').press('Enter');
  await sheet.getByRole('checkbox', { name: /Field/ }).press('Space');
  expect(await links()).toHaveLength(0);
  await shot(page, '04-projects');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, '04-projects-mobile');
  await sheet.getByText('Link 5 projects').press('Enter');
  await expect(sheet).toContainText('5 projects linked.');
  await expect(sheet.getByText('I’m starting from scratch')).toHaveCount(0);
  await sheet.getByText('Done', { exact: true }).press('Enter');
  await page.reload();
  const overview = page.getByRole('region', { name: 'Base collection' });
  const press = (name: string) =>
    overview.getByRole('button', { name, exact: true }).press('Enter');
  await expect(overview.locator('.base-entry')).toHaveCount(5);
  await press('Star Atlas');
  await expect(overview.getByRole('button', { name: 'Unstar Atlas' })).toBeFocused();
  await press('Star Elm');
  await expect(overview.getByRole('button', { name: 'Unstar Elm' })).toBeFocused();
  await overview.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await shot(page, '05-mobile');
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByRole('button', { name: 'Show active projects', exact: true }).press('Enter');
  await expect(overview.getByRole('button', { name: 'Active projects 2' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(overview.locator('.collection-open').first()).toBeInViewport();
  await expect(page.locator('.ws-cmd-linked-workspaces')).toContainText('Project workspaces (0)');
  await expect(page.locator('.ws-cmd-linked-workspaces')).toContainText(
    'No project workspaces yet'
  );
  await overview.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect(overview.locator('.collection-open strong')).toHaveText(['Atlas', 'Elm']);
  await shot(page, '05-active');
  await press('Unstar Elm');
  await expect(overview.locator('.collection-open strong')).toHaveText(['Atlas']);
  await press('Ideas & references 0');
  await expect(overview.locator('.base-entry')).toHaveCount(0);
  await press('All projects 5');
  await press('Star Elm');
  await expect(overview.getByRole('button', { name: 'Unstar Elm' })).toBeFocused();
  await page.reload();
  await expect(overview.locator('.collection-star[aria-pressed=true]')).toHaveCount(2);
  await overview.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await shot(page, '05-all');
  const refs = await links();
  expect(refs.map((d: any) => d.path).sort()).toEqual(names.slice(0, -1).map(n => join(root, n)));
  expect(refs.every((d: any) => d.access === 'read' && d.base_project_marker)).toBe(true);
  expect((await get('/api/workspaces')).folders).toHaveLength(before);
  for (const [i, name] of names.entries())
    expect(readFileSync(join(root, name, markers[i]), 'utf8')).toBe('Unchanged');
});

if (process.env.ORI_COLLECTION_RESTART) {
  test('restart recovery keeps five links, two stars and the approved groups without project workspaces', async ({
    page,
    request
  }) => {
    const { get } = client(request);
    const bases = (await get('/api/workspaces')).folders;
    expect(bases.length).toBeGreaterThanOrEqual(2);
    const seen = new Set<string>();
    const overview = page.getByRole('region', { name: 'Base collection' });
    for (const base of bases) {
      expect(base.kind).toBe('group');
      const api = '/api/workspaces/' + base.id;
      const room = await get(api + '/assistant-program/collected?room=1');
      const { groups, stars } = room.collection;
      if (!groups && !stars) continue;
      await page.goto('/workspaces/' + base.folder_slug + '?mode=details');
      await expect(overview.locator('.base-entry')).toHaveCount(5);
      if (stars) {
        expect(room.collection.interest).toBe('code');
        const links = (await get(api + '/directories')).directories.filter((d: any) => !d.internal);
        expect(links).toHaveLength(5);
        expect(links.map((d: any) => d.name).sort()).toEqual([
          'Atlas',
          'Beacon',
          'Compass',
          'Drift',
          'Elm'
        ]);
        const home = await sandboxHome(request, sandbox!);
        for (const row of links) {
          expect(row.access).toBe('read');
          expect(row.path.startsWith(home + '/Development ')).toBeTruthy();
          expect(row.path.slice(home.length).split('/')).toEqual([
            '',
            expect.stringMatching(/^Development \w+$/),
            row.name
          ]);
        }
        expect(Object.keys(stars).sort()).toEqual(
          links
            .filter((d: any) => ['Atlas', 'Elm'].includes(d.name))
            .map((d: any) => d.id)
            .sort()
        );
        await overview.getByRole('button', { name: 'Active projects 2' }).press('Enter');
        await expect(overview.locator('.collection-open strong')).toHaveText(['Atlas', 'Elm']);
        seen.add('projects');
      }
      if (groups) {
        expect(Object.keys(groups)).toHaveLength(4);
        await expect(
          overview.getByRole('heading', { name: 'Renovation', exact: true })
        ).toBeVisible();
        await expect(
          overview.locator('.collection-group').filter({ hasText: 'Other items' })
        ).toContainText('Excluded note');
        seen.add('groups');
      }
      await overview.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await shot(page, stars ? '06-restart-projects' : '06-restart-groups');
    }
    expect(seen).toEqual(new Set(['projects', 'groups']));
  });
}
