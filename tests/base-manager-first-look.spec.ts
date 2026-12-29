import { observeLocalManager } from './helpers/base-look-ollama';
import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  readFileSync,
  realpathSync,
  readdirSync,
  renameSync,
  statSync,
  mkdirSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { client, sandboxHome } from './helpers/music-shortlist-base';
import { confirmBaseManagers } from './helpers/base-managers';
import { looksModel } from './helpers/looks-model';

const sandbox = process.env.ORI_LOOK_SANDBOX;
const evidence = 'tasks/evidence-base-manager-first-look';
test.skip(!sandbox, 'Requires a split-profile wt demo and a loopback LM Studio stand-in');
let standIn: Awaited<ReturnType<typeof looksModel>> | undefined;

function snapshot(dir: string) {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .sort()
    .map(name => {
      const path = join(dir, name);
      const stat = statSync(path);
      return {
        name,
        modified: stat.mtimeMs,
        inode: stat.ino,
        contents: stat.isFile() ? readFileSync(path, 'utf8') : null
      };
    });
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
  expect(
    await page
      .locator('dialog[open], dialog[open] > section')
      .evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1))
  ).toBeTruthy();
}

async function openSetup(
  page: Page,
  request: APIRequestContext,
  code = false,
  model = '',
  collection = false
) {
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = await sandboxHome(request, root);
  expect(home).toBe(join(root, 'home'));
  const { post, get } = client(request);
  await post('/api/onboarding/skip', {});
  await post('/api/settings/workspace-root', { workspace_root: join(home, 'Ori Workspaces') });
  await post(
    '/api/settings/system-model',
    model ? { provider: 'ollama', model } : { provider: 'lmstudio', model: 'stand-in-one' }
  );
  await installLocalCdn(page);
  await page.goto('/?view=map');
  await page.getByRole('button', { name: 'Add Base', exact: true }).press('Enter');
  const dialog = page.locator('#addBaseDialog');
  if (code) await dialog.getByRole('button', { name: 'Software Development' }).press('Enter');
  await dialog.getByLabel('Base name').fill('Projects ' + randomUUID().slice(0, 6));
  await dialog.getByLabel('Base name').press('Enter');
  await confirmBaseManagers(page);
  await expect(page.locator('.interest-base .base-offer')).toBeVisible();
  const api = '/api/workspaces/' + (await page.locator('body').getAttribute('data-interest-base'));
  const sheet = page.locator('dialog.base-guide[open]');
  const press = async (name: string | RegExp) =>
    sheet.getByRole('button', { name, exact: true }).press('Enter');
  const dir = join(home, 'Work ' + randomUUID().slice(0, 8));
  mkdirSync(dir);
  const main = collection ? 'Projects' : 'Atlas';
  for (const name of [main, 'Private']) mkdirSync(join(dir, name));
  if (!collection) {
    writeFileSync(
      join(dir, 'Atlas', 'Roadmap.md'),
      'Plan a rehearsal on Tuesday. Confirm speakers.',
      { flag: 'wx' }
    );
    writeFileSync(join(dir, 'Atlas', 'Launch checklist.txt'), 'Unapproved checklist content', {
      flag: 'wx'
    });
  }
  writeFileSync(join(dir, 'Private', 'Secret.txt'), 'Never inspect', { flag: 'wx' });
  await page.locator('[data-guide=open]').press('Enter');
  return { api, dir, sheet, press, get };
}

async function start(
  page: Page,
  request: APIRequestContext,
  code = false,
  model = '',
  collection = false
) {
  const setup = await openSetup(page, request, code, model, collection);
  const { dir, press, sheet } = setup;
  const main = collection ? 'Projects' : 'Atlas';
  if (code) await press('Add other folders, files, links or notes');
  for (const name of [main, 'Private']) {
    await sheet.locator('[data-source=folder]').click();
    const picker = page.locator('dialog.folder-path-dialog');
    await picker.locator('input').fill(join(dir, name));
    await picker.getByText('Use this path').press('Enter');
    await expect(picker).toHaveCount(0);
    await expect(sheet).toContainText('read-only access');
  }
  return setup;
}

test.beforeEach(async ({ baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  standIn = await looksModel(['stand-in-one']);
});

test.afterEach(async () => {
  await standIn?.stop();
  standIn = undefined;
});

function checkedGuidePath(file: string) {
  const root = realpathSync(join(sandbox!, 'home', 'Ori Workspaces'));
  expect(dirname(realpathSync(dirname(file)))).toBe(root);
  expect(basename(file)).toBe('BASE.md');
  return file;
}

test('a copied or edited BASE.md needs approval of that exact version', async ({
  page,
  request
}) => {
  const { api, sheet, press, get, dir } = await openSetup(page, request);
  const before = snapshot(dir);
  await press('Close');
  const state = await get(api + '/base-guide');
  expect(state.guide_file).toBe('new');
  const path = checkedGuidePath(state.guide_path);
  const original =
    '# Base guide · North\n\nA hiking journal.\n\n## Projects\n\n### Atlas\n\nMaps hiking trails.\n\n## Start with Atlas\n\nChoose a trail.\n';
  writeFileSync(path, original, { flag: 'wx' });
  await page.reload();
  const review = page.getByRole('button', { name: 'Review BASE.md', exact: true });
  await expect(review).toBeVisible();
  await expect(page.locator('.base-offer')).not.toContainText('hiking');
  await review.click();
  await expect(sheet).toContainText('Maps hiking trails.');
  await expect(sheet.getByText('Use this guide')).toBeEnabled();
  await shot(page, '11-copied');
  await press('Cancel');
  expect((await get(api + '/base-guide')).project_guide).toBeUndefined();
  await review.click();
  await press('Use this guide');
  await expect(sheet.locator('h2')).toContainText('remembers');
  expect(readFileSync(path, 'utf8')).toBe(original);
  await press('Edit guide');
  await sheet.getByLabel('Overview', { exact: true }).fill('Unsaved local changes.');
  await press('Review changes');
  const edited = original.replace('hiking trails', 'winter trails');
  writeFileSync(path, edited);
  await press('Save to Base');
  await expect(sheet.getByRole('alert')).toContainText('didn’t overwrite');
  await expect(sheet.getByRole('button', { name: 'Save to Base' })).toHaveCount(0);
  expect(readFileSync(path, 'utf8')).toBe(edited);
  expect((await get(api + '/base-guide')).project_guide).toBeUndefined();
  await shot(page, '11-conflict');
  page.once('dialog', d => d.accept());
  await page.setViewportSize({ width: 390, height: 844 });
  await press('Reopen guide');
  await expect(sheet).toContainText('changed outside Ori');
  await expect(sheet).toContainText('Maps winter trails.');
  await shot(page, '11-edited-mobile');
  await press('Use this guide');
  await expect(sheet.locator('h2')).toContainText('remembers');
  expect((await get(api + '/base-guide')).project_guide.projects[0].description).toBe(
    'Maps winter trails.'
  );
  expect(snapshot(dir)).toEqual(before);
});

test('choose materials from setup, skip and return from Overview without inspection', async ({
  page,
  request
}) => {
  const actions: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/base-guide'))
      actions.push(r.postDataJSON().action);
  });
  const { api, sheet, press, get } = await start(page, request);
  expect(actions).toEqual([]);
  await press('Review my Base');
  const privateFolder = sheet.getByRole('checkbox', { name: /Private/ });
  await privateFolder.press('Space');
  await expect(privateFolder).not.toBeChecked();
  await shot(page, '01-selection');
  await press('Skip');
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('[data-guide=groups]')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-guide=look]').press('Enter');
  await expect(privateFolder).toBeChecked();
  await shot(page, '01-return-mobile');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-guide=look]')).toBeFocused();
  expect(actions).toEqual(['look_sources', 'look_sources']);
  expect((await get(api + '/base-guide')).draft).toBeUndefined();
});

test('stop automatic batches, exclude nested folders and refuse stale resume', async ({
  page,
  request
}) => {
  const { dir, press, sheet, api } = await start(page, request, true);
  for (const name of ['Plans', 'Restricted', 'node_modules']) {
    mkdirSync(join(dir, 'Atlas', name));
    writeFileSync(join(dir, 'Atlas', name, name + ' file.txt'), 'Private file contents', {
      flag: 'wx'
    });
  }
  writeFileSync(join(dir, 'Atlas', 'go.mod'), 'module test', { flag: 'wx' });
  await press('Review my Base');
  await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
  await sheet.getByLabel(/Skip inside folders/).fill('Restricted');
  const pause = async () => {
    let release!: () => void;
    const hold = new Promise<void>(resolve => (release = resolve));
    const endpoint = '**' + api + '/base-guide';
    await page.route(endpoint, async route => {
      const data = route.request().postDataJSON();
      if (data?.action === 'look_inspect' && data.look.pages) {
        await hold;
        return route.abort();
      }
      return route.continue();
    });
    await press('Inspect on this device');
    await expect(sheet.getByRole('status')).toContainText('found so far');
    await shot(page, '07-progress');
    await press('Stop');
    release();
    await page.unroute(endpoint);
    await expect(sheet).toContainText('Partial overview');
  };
  await pause();
  await expect(sheet).toContainText('2 skipped');
  await expect(sheet.locator('.look-tree')).toHaveCount(0);
  await shot(page, '02-partial');
  await press('Resume inspection');
  await expect(sheet).toContainText('Inside Atlas');
  await expect(sheet.locator('.look-tree')).toHaveCount(0);
  await sheet.getByText('View inspection details').press('Enter');
  await expect(sheet).toContainText('Plans file.txt');
  await expect(sheet).toContainText('Go module');
  await expect(sheet).not.toContainText(
    /Private|Secret|Restricted|node_modules|rehearsal|file contents\./
  );
  await shot(page, '02-tree');
  await press('Change materials');
  await expect(sheet.getByLabel(/Skip inside folders/)).toHaveValue('Restricted');
  await expect(sheet.getByRole('checkbox', { name: /Private/ })).not.toBeChecked();
  await pause();
  writeFileSync(join(dir, 'Atlas', 'added.txt'), 'Changed', { flag: 'wx' });
  await press('Resume inspection');
  await expect(sheet.getByRole('alert')).toContainText('changed');
  await press('Change materials');
  await press('Inspect on this device');
  await sheet.getByText('View inspection details').press('Enter');
  await expect(sheet).toContainText('added.txt');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
});

test('rebuild a reduced preview, decline, then reject changed evidence', async ({
  page,
  request
}) => {
  const { dir, sheet, press } = await start(page, request);
  const actions: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/base-guide'))
      actions.push(r.postDataJSON().action);
  });
  await press('Review my Base');
  await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
  await press('Inspect on this device');
  await press(/^Ask .+ to summarize$/);
  await expect(sheet).toContainText('stand-in-one');
  await sheet
    .getByRole('button', { name: 'Remove Launch checklist.txt from summary' })
    .press('Enter');
  await expect(sheet).not.toContainText('Launch checklist.txt');
  await expect(sheet.locator('.look-payload pre').first()).toContainText('Roadmap.md');
  await sheet.getByText('Exact request').press('Enter');
  await expect(sheet).not.toContainText('Checking the manager');
  await shot(page, '03-reduced');
  await press('Back to first look');
  await sheet.getByText('View inspection details').press('Enter');
  await expect(sheet).toContainText('Launch checklist.txt');
  await press(/^Ask .+ to summarize$/);
  await expect(sheet.getByRole('button', { name: 'Send and summarize' })).toBeVisible();
  await expect(sheet).not.toContainText('Launch checklist.txt');
  expect(actions).not.toContain('look_suggest');
  writeFileSync(join(dir, 'Atlas', 'Roadmap.md'), 'Replaced');
  await press('Send and summarize');
  await expect(sheet.getByRole('alert')).toContainText('changed');
  await expect(sheet.getByText('Send and summarize')).toHaveCount(0);
  await shot(page, '03-stale');
  await press('Skip');
  await expect(sheet).toHaveCount(0);
});

test('retry preserves removals and exact folder names containing commas', async ({
  page,
  request
}) => {
  const { dir, sheet, press } = await start(page, request);
  const project = join(dir, 'Atlas');
  mkdirSync(join(project, 'Taxes, 2025'));
  writeFileSync(join(project, 'Taxes, 2025', 'Returns.txt'), 'Not included', { flag: 'wx' });
  renameSync(join(dir, 'Private'), join(dir, 'Offline'));
  await press('Review my Base');
  await sheet.getByLabel(/Skip inside folders/).fill('Taxes, 2025\nBackups');
  await press('Inspect on this device');
  await expect(sheet).toContainText('1 skipped · 1 unavailable');
  await sheet.getByText('View inspection details').press('Enter');
  await expect(sheet).toContainText('Roadmap.md');
  await expect(sheet).not.toContainText(/Taxes|Returns/);
  await shot(page, '06-unavailable');
  await press(/^Ask .+ to summarize$/);
  await press('Remove Roadmap.md from summary');
  await expect(sheet.getByRole('button', { name: 'Restore removed items' })).toBeVisible();
  await expect(sheet).not.toContainText('Roadmap.md');
  await press('Back to first look');
  writeFileSync(join(project, 'A.txt'), 'New', { flag: 'wx' });
  await press('Retry');
  await expect(sheet.getByRole('button', { name: 'Continue' })).toHaveCount(0);
  await expect(sheet).toContainText('1 skipped · 1 unavailable');
  await sheet.getByText('View inspection details').press('Enter');
  await expect(sheet).toContainText('A.txt');
  await press(/^Ask .+ to summarize$/);
  const payload = sheet.locator('.look-payload pre').first();
  await expect(payload).toContainText('A.txt');
  await expect(payload).not.toContainText(/Roadmap|Taxes|Returns|Private/);
  await press('Restore removed items');
  await expect(payload).toContainText('Roadmap.md');
  await press('Skip');
  await expect(sheet).toHaveCount(0);
});

test('an unavailable model leaves the local review intact', async ({ page, request }) => {
  const { api, press, sheet } = await start(page, request);
  await page.route('**' + api + '/base-guide', route =>
    route.request().postDataJSON()?.action === 'look_preview'
      ? route.fulfill({
          status: 503,
          json: { error: { message: 'Your manager’s model is unavailable.' } }
        })
      : route.continue()
  );
  await press('Review my Base');
  await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
  await press('Inspect on this device');
  await press(/^Ask .+ to summarize$/);
  await expect(sheet.getByRole('alert')).toContainText('unavailable');
  await expect(sheet.getByText('Send and summarize')).toHaveCount(0);
  await shot(page, '03-offline');
  await press('Back to first look');
  await sheet.getByText('View inspection details').press('Enter');
  await expect(sheet).toContainText('Roadmap.md');
  await press('Done');
  await expect(sheet).toHaveCount(0);
});

test('close during inspection, then finish locally with the model offline', async ({
  page,
  request
}) => {
  const { api, sheet, press, dir, get } = await start(page, request, true);
  const before = snapshot(dir);
  const workspaces = (await get('/api/workspaces')).folders.length;
  await standIn!.stop();
  standIn = undefined;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  const actions: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/base-guide'))
      actions.push(r.postDataJSON().action);
  });
  let release!: () => void;
  const hold = new Promise<void>(resolve => (release = resolve));
  const endpoint = '**' + api + '/base-guide';
  await press('Review my Base');
  await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
  await page.route(
    endpoint,
    async route => {
      await hold;
      await route.abort();
    },
    { times: 1 }
  );
  await press('Inspect on this device');
  await expect(sheet.getByRole('status')).toContainText('Checking names');
  await page.keyboard.press('Escape');
  release();
  await expect(sheet).toHaveCount(0);
  await page.locator('[data-guide=look]').press('Enter');
  await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
  await press('Inspect on this device');
  await sheet.getByText('View inspection details').press('Enter');
  await expect(sheet).toContainText('Roadmap.md');
  await expect(sheet).not.toContainText('Secret');
  await sheet.getByText('View inspection details').press('Enter');
  await shot(page, '06-local-dark');
  await press(/^Ask .+ to summarize$/);
  await press('Back to first look');
  expect(actions).toEqual([
    'look_sources',
    'look_inspect',
    'look_sources',
    'look_inspect',
    'look_preview'
  ]);
  await press(/^Ask .+ to summarize$/);
  const send = sheet.getByRole('button', { name: 'Send and summarize' });
  await expect(send.or(sheet.getByRole('alert'))).toBeVisible();
  if (await send.isVisible()) await press('Send and summarize');
  await expect(sheet.getByRole('alert')).toContainText(/unavailable|No usable reply/);
  await expect(send).toHaveCount(0);
  await shot(page, '06-disconnected');
  await press('Back to first look');
  await sheet.getByText('View inspection details').press('Enter');
  await expect(sheet).toContainText('Roadmap.md');
  await press('Done');
  await expect(sheet).toHaveCount(0);
  expect(actions.filter(action => action === 'look_suggest').length).toBeLessThanOrEqual(1);
  expect(snapshot(dir)).toEqual(before);
  expect((await get('/api/workspaces')).folders).toHaveLength(workspaces);
});

test('live manager receives only reviewed evidence and offers a confirmed next step', async ({
  page,
  request
}) => {
  const model = process.env.ORI_LOOK_OLLAMA;
  test.skip(!model, 'Explicit local Ollama model required');
  test.setTimeout(150000);
  const relay = await observeLocalManager(process.env.OLLAMA_BASE_URL!);
  try {
    const { api, dir, press, sheet, get } = await start(page, request, false, model);
    const before = (await get('/api/workspaces')).folders.length;
    await sheet.locator('[data-source=reference]').press('Enter');
    const form = page.locator('dialog.music-collected[open]');
    await form.getByLabel('Web address').fill('https://example.org/hidden-address');
    await form.getByLabel('Title').fill('Launch references');
    await form.locator('textarea').fill('Private reminder');
    await form.locator('button[type=submit]').click();
    await expect(form).toHaveCount(0);
    await press('Review my Base');
    await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
    mkdirSync(join(dir, 'Atlas', 'Briefs'));
    writeFileSync(join(dir, 'Atlas', 'Briefs', 'Meeting.txt'), 'Unapproved discussion', {
      flag: 'wx'
    });
    const files = snapshot(dir);
    const otherWrites: string[] = [];
    page.on('request', r => {
      const path = new URL(r.url()).pathname;
      if (['GET', 'HEAD', 'OPTIONS'].includes(r.method())) return;
      if (
        (path.startsWith('/api/workspaces') && path !== api + '/base-guide') ||
        path.includes('/index')
      )
        otherWrites.push(path);
    });
    await press('Inspect on this device');
    await sheet.getByText('View inspection details').press('Enter');
    await expect(sheet).toContainText('Meeting.txt');
    await press(/^Ask .+ to summarize$/);
    await expect(sheet).toContainText(model!);
    await sheet.getByRole('button', { name: 'Remove Meeting.txt from summary' }).press('Enter');
    const exact = sheet.locator('.look-payload pre');
    await expect(exact.first()).not.toContainText('Meeting.txt');
    await expect(exact.first()).toContainText('Launch references');
    const [payload, system] = await exact.allTextContents();
    expect(payload).not.toMatch(
      /Private|Meeting|Secret|example|rehearsal|Unapproved|\/|https:|hidden-address/
    );
    expect(payload).toContain('Roadmap.md');
    expect(relay.turns).toHaveLength(0);
    await sheet.getByText('Exact request').press('Enter');
    await shot(page, '04-live-preview');
    await press('Send and summarize');
    await expect(sheet.locator('.look-choice, [role=alert]').first()).toBeVisible({
      timeout: 50000
    });
    expect(relay.turns).toHaveLength(1);
    expect(relay.turns[0].messages.map(({ role, content }) => ({ role, content }))).toEqual([
      { role: 'system', content: system },
      { role: 'user', content: payload }
    ]);
    expect(relay.turns[0].model).toBe(model);
    expect(relay.turns[0].tools ?? []).toEqual([]);
    expect(await sheet.locator('.look-choice').count()).toBeGreaterThanOrEqual(2);
    await shot(page, '04-recommendations');
    const note = sheet.getByRole('button', { name: /Draft a/ }).first();
    await note.press('Enter');
    await expect(form.locator('textarea')).toHaveValue(/Atlas|Launch|Roadmap|Briefs/);
    await shot(page, '04-note-confirm');
    await form.getByText('Cancel').press('Enter');
    await expect(form).toHaveCount(0);
    await expect(note).toBeFocused();
    const reads: number[] = [];
    page.on('request', r => {
      if (r.method() === 'POST' && r.url().endsWith('/base-guide')) {
        const data = r.postDataJSON();
        if (data.action === 'look_read') reads.push(data.look.investigate.document);
      }
    });
    await press('Investigate this question');
    await expect(sheet.getByText('Read Launch checklist.txt locally')).toBeVisible();
    await expect(sheet).not.toContainText('Unapproved checklist content');
    await shot(page, '05-choose');
    await press('Back to suggestions');
    expect(reads).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    await press('Investigate this question');
    await press('Read Roadmap.md locally');
    await expect(sheet.locator('.look-quote')).toContainText('rehearsal on Tuesday');
    expect(reads).toEqual([
      JSON.parse(payload).items.find((item: { title: string }) => item.title === 'Roadmap.md').id
    ]);
    const [approved, instructions] = await sheet.locator('.look-payload pre').allTextContents();
    expect(JSON.parse(approved)).toEqual({
      question: expect.any(String),
      title: 'Roadmap.md',
      excerpt: 'Plan a rehearsal on Tuesday. Confirm speakers.',
      truncated: false
    });
    await shot(page, '05-local-mobile');
    await press('Keep on this device');
    await expect(sheet.getByText('Review excerpt')).toBeVisible();
    expect(relay.turns).toHaveLength(1);
    await press('Review excerpt');
    await expect(sheet.locator('.look-payload pre').first()).toHaveText(approved);
    await press('Share this excerpt');
    await expect(
      sheet
        .locator('h2,[role=alert]')
        .filter({ hasText: /What the excerpt tells us|No answer|changed|unavailable/i })
        .first()
    ).toBeVisible({ timeout: 50000 });
    expect(relay.turns).toHaveLength(2);
    expect(relay.turns[1].messages.map(({ role, content }) => ({ role, content }))).toEqual([
      { role: 'system', content: instructions },
      { role: 'user', content: approved }
    ]);
    expect(relay.turns[1].tools ?? []).toEqual([]);
    expect(relay.turns[1].model).toBe(model);
    await expect(sheet.getByRole('heading')).toHaveText('What the excerpt tells us');
    await expect(sheet).toContainText('From Atlas › Roadmap.md');
    expect(JSON.parse(approved).excerpt).toContain(await sheet.locator('.look-quote').innerText());
    await shot(page, '05-answer');
    expect(reads).toHaveLength(1);
    await press('Back to first look');
    await sheet.getByText('View inspection details').press('Enter');
    await expect(sheet).toContainText('Roadmap.md');
    await press('Done');
    await expect(sheet).toHaveCount(0);
    const room = await get(api + '/assistant-program/collected?room=1');
    expect(room.items).toHaveLength(1);
    expect(room.collection.groups).toBeUndefined();
    expect((await get('/api/workspaces')).folders).toHaveLength(before);
    expect(otherWrites).toEqual([]);
    expect(snapshot(dir)).toEqual(files);
  } finally {
    await relay.stop();
  }
});

test('cancel a note by keyboard and carry only reviewed names into grouping', async ({
  page,
  request
}) => {
  const { api, sheet, press, get } = await start(page, request);
  await sheet.locator('[data-source=idea]').press('Enter');
  const form = page.locator('dialog.music-collected[open]');
  await form.getByLabel('Title').fill('Launch references');
  await form.locator('button[type=submit]').press('Enter');
  await expect(form).toHaveCount(0);
  await page.route('**' + api + '/base-guide', route => {
    const r = route.request();
    if (r.method() === 'POST' && r.postDataJSON().action === 'look_suggest')
      return route.fulfill({
        json: {
          observation: 'Atlas has planning material.',
          question: 'Which project is your priority?',
          choices: [
            { action: 'prioritize', reason: 'Set a focus for Atlas.', evidence: [2] },
            { action: 'group', reason: 'Keep the launch references with Atlas.', evidence: [1, 2] }
          ]
        }
      });
    return route.continue();
  });
  await press('Review my Base');
  await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
  await press('Inspect on this device');
  await press(/^Ask .+ to summarize$/);
  await press('Send and summarize');
  await press('Draft a priority note');
  await form.getByText('Cancel').press('Enter');
  await expect(sheet.getByText('Draft a priority note')).toBeFocused();
  await press('Review names');
  await expect(sheet.getByRole('checkbox')).toHaveCount(2);
  await expect(sheet).not.toContainText('Private');
  await shot(page, '04-group-handoff');
  await press('Skip');
  await expect(sheet).toHaveCount(0);
  const room = await get(api + '/assistant-program/collected?room=1');
  expect(room.items).toHaveLength(1);
  expect(room.collection.groups).toBeUndefined();
});

test('a wide collection keeps examples and can focus beyond the first preview', async ({
  page,
  request
}) => {
  const { dir, sheet, press } = await start(page, request, false, '', true);
  const names = Array.from({ length: 60 }, (_, i) => 'Project ' + String(i).padStart(2, '0'));
  for (const name of names) {
    const folder = join(dir, 'Projects', name);
    mkdirSync(folder);
    for (const file of ['README.md', 'go.mod'])
      writeFileSync(join(folder, file), 'Not shared', { flag: 'wx' });
  }
  await press('Review my Base');
  await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
  await press('Inspect on this device');
  await expect(sheet).toContainText('60 possible projects', { timeout: 20000 });
  await expect(sheet.locator('.guide-intros .guide-intro')).toHaveCount(6);
  await expect(sheet.locator('.init-line')).toContainText('/init Projects');
  await expect(sheet.getByText('More introductions (54)')).toBeVisible();
  await expect(sheet.locator('.look-stats')).toBeHidden();
  await shot(page, '07-wide');
  await sheet.getByText('View inspection details').press('Enter');
  await press(/^Ask .+ to summarize$/);
  const exact = sheet.locator('.look-payload pre').first();
  await expect(exact).toContainText('README.md');
  const payload = await exact.textContent();
  const { items } = JSON.parse(payload!);
  expect(items).toHaveLength(48);
  expect(items.filter((item: { title: string }) => item.title === 'README.md')).toHaveLength(6);
  const hidden = names.find(name => !payload!.includes(name))!;
  await press('Back to first look');
  await sheet.getByText('View inspection details').press('Enter');
  await press('Choose projects');
  const boxes = sheet.getByRole('checkbox');
  await expect(boxes).toHaveCount(60);
  await sheet.getByRole('checkbox', { name: new RegExp(hidden) }).press('Space');
  for (const box of (await boxes.all()).slice(0, 6)) {
    if (!(await box.isChecked()) && (await box.isEnabled())) await box.press('Space');
  }
  await expect(sheet).toContainText('6 of 6 selected');
  await expect(sheet.locator('input:disabled')).toHaveCount(54);
  await press('Review selection');
  await expect(exact).toContainText(hidden);
  const focused = JSON.parse((await exact.textContent())!);
  expect(focused.folders).toHaveLength(6);
  expect(focused.items).toHaveLength(18);
  await expect(exact).not.toContainText(/Projects|Private|Not shared/);
  await press('Back to first look');
  await press('Done');
});

test('live manager summarizes selected projects and only the approved README', async ({
  page,
  request
}) => {
  const model = process.env.ORI_LOOK_OLLAMA;
  test.skip(!model, 'Requires an explicit local model');
  test.setTimeout(150000);
  const relay = await observeLocalManager(process.env.OLLAMA_BASE_URL!);
  try {
    const { dir, sheet, press } = await start(page, request, true, model, true);
    const projects = join(dir, 'Projects');
    const add = (file: string, text: string) =>
      writeFileSync(join(projects, file), text, { flag: 'wx' });
    for (const name of ['Atlas', 'Atlas/src', 'Atlas/tests', 'Beacon', 'Archive', 'Confidential'])
      mkdirSync(join(projects, name));
    for (let i = 1; i <= 90; i++) add('Atlas/record-' + i + '.csv', 'Unapproved records');
    add('Atlas/pyproject.toml', 'private data');
    add('Atlas/README.md', 'Unapproved Atlas description');
    add('Beacon/go.mod', 'private module');
    add('Beacon/README.md', 'Beacon turns short journal entries into a printable travel log.');
    add('Archive/package.json', 'unapproved package');
    add('Confidential/Budget.csv', 'Private figures');
    const before = snapshot(dir);
    const actions: string[] = [];
    page.on('request', r => {
      if (r.method() === 'POST' && r.url().endsWith('/base-guide'))
        actions.push(r.postDataJSON().action);
    });
    await press('Review my Base');
    await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
    await sheet.getByLabel(/Skip inside folders/).fill('Confidential');
    await press('Inspect on this device');
    await expect(sheet.getByRole('heading', { level: 2 })).toHaveText('Getting to know Projects');
    await expect(sheet).toContainText('3 possible projects');
    await expect(sheet.locator('.guide-intros')).toContainText('Beacon');
    await expect(sheet.locator('.look-stats')).toBeHidden();
    await expect(sheet).not.toContainText(/record-1|Budget|Confidential/);
    await expect(sheet.locator('.look-tree')).toHaveCount(0);
    expect(actions.filter(a => a === 'look_inspect').length).toBeGreaterThan(1);
    expect(relay.turns).toHaveLength(0);
    await shot(page, '07-projects');
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, '07-projects-mobile');
    await sheet.getByText('View inspection details').press('Enter');
    await expect(sheet).toContainText('Go module');
    await expect(sheet).toContainText('Python project');
    await press(/^Ask .+ to summarize$/);
    const exact = sheet.locator('.look-payload pre');
    await expect(exact.first()).toContainText('Archive');
    await expect(exact.first()).toContainText('Beacon');
    await expect(exact.first()).toContainText('Atlas');
    await press('Back to first look');
    await sheet.getByText('View inspection details').press('Enter');
    await press('Choose projects');
    for (const project of ['Atlas', 'Beacon'])
      await sheet.getByRole('checkbox', { name: new RegExp(project) }).press('Space');
    await shot(page, '07-focus');
    await press('Review selection');
    await expect(exact.first()).toContainText('Beacon');
    const [payload, instructions] = await exact.allTextContents();
    expect(payload).not.toMatch(
      /Projects|Archive|Budget|Confidential|Private|journal|Unapproved|private module|travel log|\//
    );
    const data = JSON.parse(payload);
    expect(data.folders).toHaveLength(2);
    expect(data.items.filter((row: { title: string }) => row.title === 'README.md')).toHaveLength(
      2
    );
    expect(data.items.length).toBeLessThan(20);
    expect(relay.turns).toHaveLength(0);
    await page.setViewportSize({ width: 1280, height: 880 });
    await shot(page, '07-project-preview');
    await press('Send and summarize');
    await expect(sheet.locator('.look-choice, [role=alert]').first()).toBeVisible({
      timeout: 50000
    });
    expect(relay.turns).toHaveLength(1);
    expect(relay.turns[0].messages.map(m => m.content)).toEqual([instructions, payload]);
    expect(relay.turns[0].tools ?? []).toEqual([]);
    await expect(sheet.locator('.look-highlights')).toContainText('Atlas');
    await expect(sheet.locator('.look-highlights')).toContainText('Beacon');
    await shot(page, '07-project-summary');
    await press('Summarize from a document');
    await expect(sheet).toContainText('Read Projects › Beacon › README.md locally');
    expect(actions).not.toContain('look_read');
    await shot(page, '07-readme-choices');
    await press('Read Projects › Beacon › README.md locally');
    await expect(sheet.locator('.look-quote')).toContainText('travel log');
    expect(actions.filter(a => a === 'look_read')).toHaveLength(1);
    const [approved, followup] = await exact.allTextContents();
    expect(approved).not.toMatch(/Atlas|Archive|private module|go.mod/);
    expect(relay.turns).toHaveLength(1);
    await press('Keep on this device');
    await press('Review excerpt');
    await expect(exact.first()).toHaveText(approved);
    expect(relay.turns).toHaveLength(1);
    await press('Share this excerpt');
    await expect(
      sheet
        .locator('h2, [role=alert]')
        .filter({ hasText: /Project summary|No answer|changed|unavailable/i })
        .first()
    ).toBeVisible({ timeout: 50000 });
    expect(relay.turns).toHaveLength(2);
    expect(relay.turns[1].messages.map(m => m.content)).toEqual([followup, approved]);
    expect(relay.turns[1].tools ?? []).toEqual([]);
    await expect(sheet).toContainText('From Projects › Beacon › README.md');
    expect(JSON.parse(approved).excerpt).toContain(await sheet.locator('.look-quote').innerText());
    await shot(page, '07-project-answer');
    await press('Back to summary');
    await expect(sheet.locator('.look-highlights')).toContainText('Beacon');
    await press('Dismiss');
    expect(snapshot(dir)).toEqual(before);
    expect(actions.filter(a => a === 'look_read')).toHaveLength(1);
    expect(relay.turns).toHaveLength(2);
  } finally {
    await relay.stop();
  }
});

test('live manager reviews independent projects through the projects folder picker', async ({
  page,
  request
}) => {
  const model = process.env.ORI_LOOK_OLLAMA;
  test.skip(!model, 'Requires an explicit local model');
  test.setTimeout(115000);
  const relay = await observeLocalManager(process.env.OLLAMA_BASE_URL!);
  try {
    const { api, dir, sheet, press, get } = await openSetup(page, request, true, model, true);
    const collection = join(dir, 'Projects');
    for (const [name, text] of [
      ['Garden', 'Garden logs the watering of houseplants and sends the records to Sprout.'],
      ['Sprout', 'Sprout charts watering records from Garden.'],
      ['Kitchen', 'Kitchen scales recipe ingredients for a dinner party.'],
      ['Rides', 'Rides records cycling distances.'],
      ['Audio', ''],
      ['Hidden', 'Excluded information']
    ]) {
      mkdirSync(join(collection, name));
      writeFileSync(join(collection, name, 'package.json'), 'Private manifest');
      if (text) writeFileSync(join(collection, name, 'README.md'), text);
    }
    mkdirSync(join(collection, 'Notes'));
    for (let i = 1; i <= 7; i++) {
      const folder = join(collection, 'Studio', 'Module-' + i);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'go.mod'), 'Private module');
      writeFileSync(join(folder, 'README.md'), 'Module-' + i + ' exports a printable photo album.');
    }
    const before = snapshot(dir);
    const choose = async (button: string, path: string) => {
      await sheet.getByRole('button', { name: button }).press('Enter');
      const picker = page.locator('dialog.folder-path-dialog');
      await picker.locator('input').fill(path);
      await picker.getByText('Use this path').press('Enter');
      await expect(picker).toHaveCount(0);
    };
    // Unrelated materials already in the Base must stay unchecked.
    await choose('Pick individual projects', join(dir, 'Private'));
    await press('Link 1 project');
    await expect(sheet).toContainText('1 project linked.');
    const actions: string[] = [];
    page.on('request', r => {
      if (r.method() === 'POST' && r.url().startsWith(new URL(api, page.url()).href + '/')) {
        if (r.url().endsWith('/base-guide')) actions.push(r.postDataJSON().action);
        if (r.url().endsWith('/base-projects')) actions.push('discovery');
        if (r.url().endsWith('/directories')) actions.push('link');
      }
    });
    await choose('Choose a projects folder', collection);
    await expect(sheet).toContainText('Review the whole folder with /init');
    await expect(sheet).toContainText('Existing write access stays in effect.');
    await shot(page, '10-access');
    await press('Back');
    expect(actions).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    await choose('Choose a projects folder', collection);
    await expect(sheet.getByText('Link whole folder')).toBeInViewport();
    await shot(page, '10-access-mobile');
    await press('Link whole folder');
    await expect(sheet.locator('.init-line')).toContainText('/init Projects');
    await expect(sheet).toContainText('read-only access');
    await expect(sheet.getByRole('checkbox', { name: /Private/ })).not.toBeChecked();
    expect(actions).toEqual(['link', 'look_sources']);
    expect(relay.turns).toHaveLength(0);
    await shot(page, '10-ready');
    await sheet.getByLabel(/Skip inside folders/).fill('Hidden');
    await press('Inspect on this device');
    await expect(sheet).toContainText('12 possible projects');
    const checked = sheet.locator('.guide-intro:has(input:checked)');
    await expect(checked).toHaveCount(6);
    for (const name of ['Garden', 'Kitchen', 'Sprout', 'Rides'])
      await expect(checked.filter({ hasText: name })).toHaveCount(1);
    await expect(checked.filter({ hasText: 'Studio' })).toHaveCount(2);
    await expect(sheet).toContainText('11 with readable introductions');
    await shot(page, '10-collection-mobile');
    await page.setViewportSize({ width: 1280, height: 920 });
    await shot(page, '10-collection');
    await sheet.getByText('Folders without a readable introduction (2)').press('Enter');
    await expect(sheet.getByText('Projects › Audio', { exact: true })).toBeVisible();
    await expect(sheet.getByText('Projects › Notes', { exact: true })).toBeInViewport();
    await expect(sheet.getByText('No project marker seen')).toBeInViewport();
    expect(actions).not.toContain('look_guide_read');
    await shot(page, '10-no-intro');
    await press('Read locally');
    await expect(sheet.getByText('Send and review')).toBeEnabled();
    const [payload, system] = await sheet.locator('.look-payload pre').allTextContents();
    expect(payload).not.toMatch(/Private|Studio|Audio|Notes|Hidden|Excluded|\/|proof/);
    const projects = JSON.parse(payload).map((row: { project: string }) => row.project);
    expect(projects).toHaveLength(6);
    expect(relay.turns).toHaveLength(0);
    await press('Send and review');
    const report = sheet.locator('.init-report');
    await expect(sheet.locator('.init-report,[role=alert]').first()).toBeVisible({
      timeout: 50000
    });
    expect(relay.turns).toHaveLength(1);
    expect(relay.turns[0].messages.map(m => m.content)).toEqual([system, payload]);
    expect(relay.turns[0].tools ?? []).toEqual([]);
    for (const name of projects)
      await expect(report.getByText(name, { exact: true }).first()).toBeVisible();
    await expect(report).toContainText('How they connect');
    await expect(report).toContainText(/Garden.+Sprout|Sprout.+Garden/);
    await expect(report).not.toContainText(/the only cross-project/i);
    await expect(report).not.toContainText(/monorepo|primary repository|contributor guidelines/i);
    await expect(sheet).toContainText('Reviewed 6 of 12 projects');
    await shot(page, '10-report');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(sheet.locator('.init-line')).toContainText('Reviewed 6 of 12');
    await expect(sheet.locator('.init-line span')).toBeInViewport({ ratio: 0.98 });
    await shot(page, '10-report-mobile');
    await press('Close');
    expect((await get(api + '/base-guide')).project_guide).toBeUndefined();
    expect(snapshot(dir)).toEqual(before);
  } finally {
    await relay.stop();
  }
});

test('live manager prints an init report and uses the edited guide in later chat', async ({
  page,
  request
}) => {
  const model = process.env.ORI_LOOK_OLLAMA;
  test.skip(!model, 'Requires an explicit local model');
  test.setTimeout(150000);
  const relay = await observeLocalManager(process.env.OLLAMA_BASE_URL!);
  try {
    const { api, dir, sheet, press, get } = await start(page, request, true, model, true);
    const collection = join(dir, 'Projects');
    const projects = join(collection, 'North');
    mkdirSync(projects);
    for (const [name, text] of [
      ['Atlas', 'Atlas is the web interface for browsing the North travel journal.'],
      ['Beacon', 'Beacon turns entries from the North travel journal into printed booklets.'],
      ['Compass', 'Compass exports directions for maps. Omitted example.'],
      ['Hidden', 'Unapproved text.']
    ]) {
      const path = join(projects, name);
      mkdirSync(path);
      writeFileSync(join(path, 'go.mod'), 'Private module content', { flag: 'wx' });
      writeFileSync(join(path, 'README.md'), text, { flag: 'wx' });
    }
    mkdirSync(join(collection, 'Other'));
    writeFileSync(join(collection, 'Other', 'README.md'), 'Unrelated example', { flag: 'wx' });
    writeFileSync(join(collection, 'Other', 'package.json'), '{}', { flag: 'wx' });
    const before = snapshot(dir);
    const actions: string[] = [];
    page.on('request', r => {
      if (r.method() === 'POST' && r.url().endsWith('/base-guide'))
        actions.push(r.postDataJSON().action);
    });
    await press('Review my Base');
    await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
    await sheet.getByLabel(/Skip inside folders/).fill('Hidden');
    await press('Inspect on this device');
    await expect(sheet.locator('h2')).toHaveText('Getting to know Projects');
    await expect(sheet.locator('.init-line')).toContainText('/init Projects');
    await expect(sheet.locator('.guide-intros .guide-intro')).toHaveCount(4);
    await expect(sheet.locator('.look-stats')).toBeHidden();
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    await sheet.getByRole('checkbox', { name: /Other/ }).press('Space');
    await expect(sheet.getByRole('checkbox', { name: /Atlas/ })).toBeChecked();
    await expect(sheet).not.toContainText(/Private module|booklets|Hidden|Unrelated/);
    expect(actions).not.toContain('look_guide_read');
    expect(relay.turns).toHaveLength(0);
    await shot(page, '09-sources');
    await press('Read locally');
    await expect(sheet.getByRole('button', { name: 'Send and review' })).toBeVisible();
    expect(actions.filter(a => a === 'look_guide_read')).toHaveLength(1);
    await sheet.getByRole('checkbox', { name: /Compass/ }).press('Space');
    const exact = sheet.locator('.look-payload pre');
    await expect(exact.first()).not.toContainText('Compass');
    await expect(sheet.getByRole('button', { name: 'Send and review' })).toBeEnabled();
    const [payload, system] = await exact.allTextContents();
    expect(JSON.parse(payload)).toHaveLength(2);
    expect(payload).not.toMatch(
      /Compass|Other|Omitted|Hidden|Unapproved|Private|Unrelated|\/|proof|go.mod/
    );
    expect(payload).toContain('printed booklets');
    expect(relay.turns).toHaveLength(0);
    await expect(sheet.locator('footer .look-safety')).toContainText(model!);
    await expect(sheet.locator('footer .look-safety')).toBeInViewport({ ratio: 0.98 });
    await shot(page, '09-preview');
    await press('Send and review');
    await expect(sheet.locator('.init-progress')).toContainText('Read 3 introductions');
    await expect(sheet.locator('.init-line')).toContainText('Reviewing');
    await shot(page, '09-running');
    await expect(sheet.locator('.init-report,[role=alert]').first()).toBeVisible({
      timeout: 50000
    });
    expect(relay.turns).toHaveLength(1);
    expect(relay.turns[0].messages.map(m => m.content)).toEqual([system, payload]);
    expect(relay.turns[0].tools ?? []).toEqual([]);
    await expect(sheet.locator('.init-line')).toContainText('Reviewed 2 of 4');
    await expect(sheet.locator('h2')).toHaveText('What I found in Projects');
    const report = sheet.locator('.init-report');
    await expect(report).toContainText('Beacon');
    await expect(report).toContainText('Projects in North');
    await expect(report).toContainText('Where I’d start');
    await expect(report).not.toContainText(/Compass|Other|Hidden|Private module content/);
    await expect(sheet.getByText('Reviewed 2 of 4 projects')).toBeVisible();
    expect((await get(api + '/base-guide')).project_guide).toBeUndefined();
    await expect(sheet.getByRole('button', { name: 'Save to Base' })).toBeEnabled();
    await expect(sheet.locator('.guide-scope')).toHaveCount(0);
    await shot(page, '09-report');
    await sheet.locator('.init-sources summary').press('Enter');
    await expect(sheet.locator('.init-sources blockquote')).toHaveCount(2);
    await expect(sheet.locator('.init-sources blockquote').first()).toBeInViewport({ ratio: 0.95 });
    await shot(page, '09-evidence');
    await press('Edit');
    await sheet
      .getByLabel('Overview', { exact: true })
      .fill('A travel journal and a printing companion.');
    await sheet.getByLabel('Why start here').fill('Compare the same journey in two formats.');
    await sheet
      .getByLabel('Connections (optional)')
      .fill('Beacon prints the journal shown by Atlas.');
    await sheet
      .getByLabel('Atlas', { exact: true })
      .fill('Reviewed interface for my violet field journal');
    await press('Review changes');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(sheet.locator('footer .init-note')).toBeInViewport({ ratio: 0.98 });
    const file = checkedGuidePath((await get(api + '/base-guide')).guide_path);
    expect(readdirSync(dirname(file))).not.toContain('BASE.md');
    await expect(sheet.locator('footer .init-note')).toContainText('Create BASE.md');
    await sheet.locator('footer .guide-file-path summary').click();
    await expect(sheet.locator('footer .guide-file-path bdi')).toHaveText(file);
    await shot(page, '11-destination-mobile');
    await sheet.locator('footer .guide-file-path summary').click();
    await expect(sheet.getByRole('button', { name: 'Save to Base' })).toBeInViewport({
      ratio: 0.98
    });
    await shot(page, '09-mobile');
    await press('Save to Base');
    await expect(sheet.locator('h2')).toContainText('remembers');
    await shot(page, '09-saved');
    const contents = readFileSync(file, 'utf8');
    expect(contents).toContain('# Base guide · North');
    expect(contents).toContain('Beacon prints the journal shown by Atlas.');
    expect(contents).toContain('violet field journal');
    expect(contents).not.toMatch(
      /README|omitted|quote|excerpt|proof|browsing|Private|Compass|Hidden/
    );
    const saved = (await get(api + '/base-guide')).project_guide;
    expect(saved.scope).toBe('context');
    expect(saved.overview).toBe('A travel journal and a printing companion.');
    expect(saved.reason).toBe('Compare the same journey in two formats.');
    expect(saved.connections).toBe('Beacon prints the journal shown by Atlas.');
    expect(saved.projects[saved.first - 1]).toBeDefined();
    expect(JSON.stringify(saved)).not.toMatch(/README|omitted|quote|excerpt|proof|browsing/);
    await press('Done');
    await page.reload();
    await page.locator('[data-guide=guide]').click();
    await expect(sheet).toContainText('violet field journal');
    await expect(report).toContainText(saved.overview);
    await expect(report).toContainText(saved.reason);
    await expect(report).toContainText(saved.connections);
    await press('Edit guide');
    await sheet.getByText('How to use this name in chat').press('Enter');
    await sheet.getByText('Just one project').click();
    await sheet.getByLabel('Which project').selectOption({ label: 'Atlas' });
    await press('Review changes');
    await press('Save to Base');
    await expect(sheet.locator('h2')).toContainText('remembers');
    await expect(sheet).toContainText('means just Atlas');
    expect(readFileSync(file, 'utf8')).toContain('Just Atlas.');
    await expect(sheet.locator('.init-report h3').first()).toHaveText('What each project does');
    await page.setViewportSize({ width: 1280, height: 880 });
    await shot(page, '09-updated');
    expect(actions.filter(a => a === 'look_guide_read')).toHaveLength(1);
    expect(snapshot(dir)).toEqual(before);
    expect(relay.turns).toHaveLength(1);
    await press(/^Talk to /);
    await page
      .locator('#personalAssistantInput')
      .fill('What do I mean by North in this Base? Use only my approved guide.');
    await page.locator('#personalAssistantSend').click();
    await expect
      .poll(
        () =>
          relay.turns.some(turn =>
            turn.messages.some(m => m.content?.includes('violet field journal'))
          ),
        { timeout: 20000 }
      )
      .toBe(true);
    const chat = relay.turns.find(turn =>
      turn.messages.some(m => m.content?.includes('violet field journal'))
    )!;
    expect(JSON.stringify(chat.messages)).not.toMatch(
      /browsing the North|Omitted example|Unrelated example|Private module content/
    );
    await expect(page.locator('#homeAssistantConversation')).toContainText('Atlas', {
      timeout: 50000
    });
    await shot(page, '09-chat');
    await page.reload();
    await page.locator('[data-guide=guide]').click();
    await press('Refresh guide');
    await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
    await sheet.getByLabel(/Skip inside folders/).fill('Hidden');
    await press('Inspect on this device');
    await sheet.getByRole('checkbox', { name: /Other/ }).press('Space');
    await sheet.getByRole('checkbox', { name: /Atlas/ }).press('Space');
    await sheet.getByRole('checkbox', { name: /Compass/ }).press('Space');
    await press('Read locally');
    await expect(exact.first()).toContainText('Beacon');
    await expect(exact.first()).not.toContainText(/Atlas|Compass|violet/);
    await press('Send and review');
    await expect(sheet.getByText(/Compare with the saved guide/)).toBeVisible({ timeout: 50000 });
    await sheet.getByText(/Compare with the saved guide/).press('Enter');
    await expect(sheet.locator('footer .init-warning')).toBeInViewport({ ratio: 0.98 });
    await expect(sheet).toContainText('Reviewed 1 of 4 projects');
    await expect(sheet).toContainText('This review covers one selected project introduction.');
    await expect(sheet).not.toContainText(/no other project|folder contains one project/i);
    await expect(sheet).toContainText('Replacing the guide removes Atlas');
    await expect(sheet).toContainText('removes the saved meaning of “North”');
    await expect(sheet).toContainText('violet field journal');
    expect((await get(api + '/base-guide')).project_guide.name).toBe('North');
    await expect(sheet.getByRole('button', { name: 'Replace saved guide' })).toBeEnabled();
    await shot(page, '09-refresh');
    await press('Replace saved guide');
    await expect(sheet.locator('h2')).toContainText('remembers');
    await expect(sheet).not.toContainText('violet field journal');
    const replacement = readFileSync(file, 'utf8');
    expect(replacement).toContain('### Beacon');
    expect(replacement).not.toContain('violet field journal');
    const refreshed = (await get(api + '/base-guide')).project_guide;
    expect(refreshed.scope).toBe('context');
    expect(refreshed.projects).toHaveLength(1);
    expect(refreshed.connections).toBeUndefined();
    expect(refreshed.projects[0].title).toBe('Beacon');
    await press('Forget guide');
    await expect(sheet).toContainText('BASE.md stays');
    await shot(page, '11-forget');
    await press('Cancel');
    await expect(sheet).toContainText('Beacon');
    await press('Forget guide');
    await press('Forget guide');
    await expect(sheet).toContainText('No saved guide');
    await press('Done');
    await expect(page.locator('[data-guide=guide]')).toHaveText('Review BASE.md');
    expect(readFileSync(file, 'utf8')).toBe(replacement);
    expect((await get(api + '/base-guide')).project_guide).toBeUndefined();
    expect(snapshot(dir)).toEqual(before);
  } finally {
    await relay.stop();
  }
});

test('local introductions can be declined and a changed README blocks guide sharing', async ({
  page,
  request
}) => {
  const { dir, api, get, press, sheet } = await start(page, request);
  const readme = join(dir, 'Atlas', 'README.md');
  writeFileSync(readme, 'My local introduction. ' + 'x'.repeat(1800), { flag: 'wx' });
  const actions: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/base-guide'))
      actions.push(r.postDataJSON().action);
  });
  await press('Review my Base');
  await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
  await press('Inspect on this device');
  await expect(sheet.getByText('Getting to know Atlas')).toBeVisible();
  const source = sheet.getByRole('checkbox', { name: /README/ });
  await source.press('Space');
  await expect(sheet.getByRole('button', { name: 'Read locally' })).toBeDisabled();
  expect(actions).not.toContain('look_guide_read');
  await source.press('Space');
  await press('Read locally');
  await expect(sheet).toContainText('Truncated');
  await expect(sheet.locator('.look-quote')).toContainText('My local introduction.');
  await press('Keep on this device');
  expect(actions).not.toContain('look_guide_draft');
  expect((await get(api + '/base-guide')).project_guide).toBeUndefined();
  await press('Read locally');
  await expect(sheet.getByRole('button', { name: 'Send and review' })).toBeVisible();
  writeFileSync(readme, 'New text.');
  await press('Send and review');
  await expect(sheet.getByRole('alert')).toContainText('changed');
  await expect(sheet.getByRole('button', { name: 'Send and review' })).toHaveCount(0);
  await press('Change sources');
  await press('Done');
  expect((await get(api + '/base-guide')).project_guide).toBeUndefined();
});

test('stopping an init review discards pending reads and requires another preview before sending again', async ({
  page,
  request
}) => {
  const { dir, api, sheet, press, get } = await start(page, request);
  writeFileSync(join(dir, 'Atlas', 'README.md'), 'A journal for my travels.', { flag: 'wx' });
  const before = snapshot(dir);
  await press('Review my Base');
  await sheet.getByRole('checkbox', { name: /Private/ }).press('Space');
  await expect(sheet.locator('.init-line')).toContainText('/init Atlas');
  await shot(page, '09-ready');
  await press('Inspect on this device');
  const endpoint = '**' + api + '/base-guide';
  const actions: string[] = [];
  async function interrupt(action: string, label: string) {
    let release!: () => void;
    const wait = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route(endpoint, async route => {
      const body = route.request().postDataJSON();
      actions.push(body.action);
      if (body.action !== action) return route.continue();
      await wait;
      return route.abort();
    });
    try {
      await press(label);
      await expect.poll(() => actions.includes(action)).toBe(true);
      await expect(sheet.locator('.init-progress')).toBeVisible();
      await press('Stop');
    } finally {
      release();
      await page.unroute(endpoint);
    }
  }
  await interrupt('look_guide_read', 'Read locally');
  await expect(sheet.getByRole('button', { name: 'Read locally' })).toBeEnabled();
  expect(actions).toEqual(['look_guide_read']);
  await press('Read locally');
  await expect(sheet.getByRole('button', { name: 'Send and review' })).toBeEnabled();
  await interrupt('look_guide_draft', 'Send and review');
  await expect(sheet.locator('h2')).toHaveText('Review stopped');
  await expect(sheet).toContainText('may already have reached');
  await expect(sheet.getByRole('button', { name: 'Send and review' })).toHaveCount(0);
  await shot(page, '09-stopped');
  const recheck = page.waitForRequest(
    r =>
      r.method() === 'POST' &&
      r.url().endsWith('/base-guide') &&
      r.postDataJSON().action === 'look_guide_preview'
  );
  await press('Back to preview');
  await recheck;
  await expect(sheet.getByRole('button', { name: 'Send and review' })).toBeEnabled();
  await press('Close');
  expect(actions).toEqual(['look_guide_read', 'look_guide_draft']);
  expect((await get(api + '/base-guide')).project_guide).toBeUndefined();
  expect(snapshot(dir)).toEqual(before);
});
