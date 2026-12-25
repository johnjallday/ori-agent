import { findMyProjects } from './helpers/project-discovery';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { json } from './helpers/downloads-mailroom';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { namesModel } from './helpers/names-model';
import { installLocalCdn } from './helpers/offline-cdn';

// Hiring for the places Quick setup added, and each manager's first look, with
// a stand-in for the model. 'acceptance' and 'recovery' each need their own
// fresh isolated demo, with the home apart from Ori's data:
//   LM_STUDIO_BASE_URL=http://127.0.0.1:8942/v1 ORI_DEMO_SPLIT_PROFILE=1 \
//     ./scripts/e2e-fresh.sh --sandbox-env ORI_QUICK_SCAN_SANDBOX \
//     tests/quick-setup-hires.spec.ts -- -g 'acceptance'
// 'restart' runs in the sandbox 'acceptance' left behind: --sandbox <its path>.
const sandbox = process.env.ORI_QUICK_SCAN_SANDBOX;
test.skip(!sandbox, 'Needs a fresh isolated demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 180000 });

const evidence = 'tasks/evidence-mac-look-hires';
const MODEL = 'stand-in-one';
const URL_PATH = '/api/personal-assistant/everyday-folders';

function owned() {
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  return join(root, 'home');
}

function seed(home: string, ...paths: string[]) {
  for (const path of paths) {
    const full = join(home, path);
    mkdirSync(path.endsWith('/') ? full : dirname(full), { recursive: true });
    if (!path.endsWith('/')) writeFileSync(full, 'unchanged', { flag: 'wx' });
  }
}

const post = (page: Page, url: string, data: object) =>
  page.request.post(url, { data, headers: { Origin: new URL(page.url()).origin } });

async function hired(page: Page, home: string) {
  const settings = await json(await page.request.get('/api/settings/workspace-root'));
  expect(settings.default_workspace_root).toBe(join(home, 'Ori Workspaces'));
  await freshGuidedHQ(page.request);
  const model = await page.request.post('/api/settings/system-model', {
    data: { provider: 'lmstudio', model: MODEL }
  });
  expect(model.ok()).toBeTruthy();
  const penny = await page.request.post('/api/agents', {
    data: { name: 'Penny', model: MODEL, llm_provider: 'lmstudio', system_prompt: 'Mine.' }
  });
  expect(penny.ok(), await penny.text()).toBeTruthy();
}

async function arrive(page: Page) {
  mkdirSync(evidence, { recursive: true });
  page.setDefaultTimeout(10000);
  await installLocalCdn(page);
  await page.goto('/');
}

async function open(page: Page, discover = false) {
  if (discover) await findMyProjects(page);
  else await page.getByRole('button', { name: 'Quick setup', exact: true }).press('Enter');
  const card = page.locator('#everydayFolders');
  if (!discover) await expect(card.locator('h3')).toHaveText('All three workspaces are ready');
  const button = (name: string) => card.getByRole('button', { name, exact: true });
  const tick = (name: string) =>
    card
      .locator('.everyday-folder', { has: page.locator('strong', { hasText: name }) })
      .locator('input');
  const role = (title: string) =>
    card.locator('.everyday-role', { has: page.getByText(`${title} manager`, { exact: true }) });
  return { card, button, tick, role };
}

const listed = (card: Locator) =>
  expect(card.locator('h3')).toHaveText('Add folders to your map', { timeout: 30000 });

async function shots(page: Page, name: string) {
  const card = page.locator('#everydayFolders');
  const before = page.viewportSize()!;
  for (const [size, width] of [
    ['wide', 1440],
    ['narrow', 320]
  ] as const)
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: 2800 });
      await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
      expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await card.screenshot({ path: join(evidence, `${name}-${size}-${theme}.png`) });
    }
  await page.setViewportSize(before);
}

async function accessible(page: Page) {
  await page.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/axe-core@4.10.3/axe.min.js' });
  expect(
    await page.evaluate(async () =>
      (
        await (window as any).axe.run('#everydayFolders', {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }
        })
      ).violations.map((v: any) => [v.id, v.nodes.map((n: any) => n.html + n.failureSummary)])
    )
  ).toEqual([]);
}

const saved = (home: string, slug: string) =>
  JSON.parse(readFileSync(join(home, 'Ori Workspaces', slug, 'workspace.json'), 'utf8'));
const staff = (home: string, slug: string) =>
  (saved(home, slug).agent_instances || []).map((agent: any) => agent.name);
const looks = (home: string, ...slugs: string[]) =>
  slugs.flatMap(slug =>
    (saved(home, slug).tasks || []).map((t: any) => `${slug}: ${t.description}`)
  );
const definition = (home: string, name: string) =>
  readFileSync(join(home, 'Ori Workspaces', 'Agents', name, 'agent_settings.json'), 'utf8');

function actions(page: Page) {
  const sent: any[] = [];
  page.on('request', r => {
    if (r.url().endsWith(URL_PATH)) sent.push(r.postDataJSON());
  });
  return sent;
}

test('acceptance: hire for the places added, then one manager’s first look', async ({ page }) => {
  const home = owned();
  seed(
    home,
    'Documents/letter.txt',
    'Downloads/file.txt',
    'Desktop/shot.png',
    ...[1, 2, 3, 4, 5].map(n => `Beats/Song ${n}/song.rpp`),
    'Code/api/go.mod',
    'Taxes 2025/return.pdf',
    'Junk/old.bin'
  );
  const model = await namesModel([MODEL]);
  model.suggest(['Taxes 2025', 'Tax return', 'The name says tax year 2025.']);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await hired(page, home);
    await arrive(page);
    const sent = actions(page);
    const { card, button, tick, role } = await open(page, true);
    await button('Allow').click();
    await listed(card);
    await tick('Taxes 2025').check();
    await button('Add 6 workspaces').click();
    await expect(card.locator('h3')).toHaveText('Meet your team', { timeout: 60000 });
    await expect(card.locator('.everyday-role')).toHaveCount(6);
    const penny = definition(home, 'Penny');

    // The three as they were: no brief and no chooser.
    await expect(card.locator('.everyday-role:not(.everyday-place)')).toHaveCount(3);
    await expect(card.locator('.everyday-role:not(.everyday-place) textarea')).toHaveCount(0);
    await expect(card.locator('.everyday-role:not(.everyday-place) .everyday-who')).toHaveCount(0);
    const name = (title: string) => role(title).locator('input[type="text"]');
    await expect(name('Beats')).toHaveValue('Beats Manager');
    await expect(role('Beats')).toContainText('Brief: Find out what');
    await expect(role('Beats')).toContainText(join(home, 'Beats'));
    await expect(card).not.toContainText('Tax return');
    const faces = await card
      .locator('.everyday-face img')
      .evaluateAll(all => all.map(i => (i as any).src));
    expect(new Set(faces).size).toBe(faces.length);
    await accessible(page);

    // Change one, choose one's own agent for another, and leave one open.
    await name('Beats').fill('Maestro');
    await role('Beats').locator('summary').click();
    await role('Beats').locator('textarea').fill('Keep my songs in order.');
    await expect(role('Beats')).toContainText('Brief: Keep my songs in order.');
    await role('Taxes 2025').getByRole('combobox', { name: /who$/ }).selectOption('Penny');
    await expect(name('Taxes 2025')).toBeHidden();
    await expect(role('Taxes 2025')).toContainText('Keeps their own name, model and brief.');
    await role('Code').locator('input[type="checkbox"]').uncheck();
    await shots(page, '1-team');
    await button('Hire 5 managers').click();
    await expect(card.locator('h3')).toHaveText('Your team', { timeout: 60000 });
    await expect(card).toContainText('Beats · Maestro');
    await expect(card).toContainText('Taxes 2025 · Penny');
    await expect(card).toContainText('Code · Open role');
    await accessible(page);
    await shots(page, '2-hired');

    const hire = sent.find(s => s.action === 'hire');
    expect(JSON.stringify(hire)).not.toContain(home);
    expect(JSON.stringify(hire)).not.toMatch(/look|Tax return/);
    const taxes = Object.values<any>(hire.hires).find(h => h.existing);
    expect(Object.keys(taxes).sort()).toEqual(['existing', 'review', 'workspace_id']);
    expect(staff(home, 'beats')).toEqual(['Maestro']);
    expect(staff(home, 'taxes-2025')).toEqual(['Penny']);
    expect(staff(home, 'code')).toEqual([]);
    for (const slug of ['documents', 'downloads', 'desktop'])
      expect(staff(home, slug)).toHaveLength(1);
    expect(definition(home, 'Penny')).toBe(penny);
    const everywhere = ['beats', 'taxes-2025', 'code', 'documents', 'downloads', 'desktop'];
    expect(looks(home, ...everywhere)).toEqual([]);

    // The map shows the manager under the building.
    await button('Explore my map').click();
    const tile = page.locator(`.ws-map-tile[data-ws-id="${saved(home, 'beats').id}"]`);
    await expect(tile.locator('.ws-map-tile-team')).toBeVisible();
    await page.screenshot({ path: join(evidence, '3-map.png') });
    // The three are staffed and one place's role is open: the way in stays.
    await page.reload();
    await expect(page.getByRole('button', { name: 'Quick setup', exact: true })).toBeVisible();

    // Resume the saved workspaces without asking for a search.
    const again = await open(page);
    await expect(card.locator('.everyday-folder')).toHaveCount(3);
    await again.button('Review first looks').click();
    await again.button('Review Taxes 2025 first look').click();
    await expect(card.locator('h3')).toHaveText('Let your manager look around Taxes 2025?');
    await expect(card).toContainText(
      `Penny will get listing tools for ${join(home, 'Taxes 2025')}.`
    );
    await again.button('Not now').click();
    await again.button('Review Beats first look').click();
    await expect(card).toContainText('No file contents, indexing, monitoring or changes.');
    await accessible(page);
    await shots(page, '4-consent');
    expect(looks(home, ...everywhere)).toEqual([]);

    // Allow, with its answer lost after the server saved the ticket.
    const pressed: any[] = [];
    await page.route(
      '**/folder-manager-look',
      async route => {
        pressed.push(route.request().postDataJSON());
        expect((await route.fetch()).ok()).toBe(true);
        await route.abort();
      },
      { times: 1 }
    );
    await again.button('Allow and start first look').click();
    await expect(card.locator('h3')).toHaveText('First look started');
    expect(Object.keys(pressed[0]).sort()).toEqual(['agent', 'link']);
    const beats = saved(home, 'beats').id;
    const twice = await post(page, `/api/workspaces/${beats}/folder-manager-look`, pressed[0]);
    expect(twice.status()).toBe(409);
    await expect
      .poll(() => looks(home, 'beats'), { timeout: 20000 })
      .toEqual(['beats: Look around Beats']);
    await again.button('Back to setup').click();
    await expect(again.button('Review Beats first look')).toHaveCount(0);
    await expect(again.button('Review Taxes 2025 first look')).toBeVisible();
    await shots(page, '5-after-allow');

    // Its report recommends the Base; the other place's page offers its look.
    const report = async () =>
      (await json(await page.request.get(`/api/personal-assistant/folder-agent/${beats}`)))
        .folder_agent;
    await expect.poll(async () => (await report()).state, { timeout: 30000 }).toBe('reported');
    expect(JSON.stringify((await report()).plan)).toContain('Music Production Base');
    await page.goto('/workspaces/beats');
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(evidence, '6-report.png') });
    await page.goto('/workspaces/taxes-2025');
    const offer = await json(
      await page.request.get(`/api/workspaces/${saved(home, 'taxes-2025').id}/folder-manager-draft`)
    );
    expect(offer).toMatchObject({ name: 'Penny' });
    expect(offer.look_link).toMatch(/^everyday:/);
    await page.goto('/workspaces/taxes-2025?mode=details');
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(evidence, '7-page-offer.png') });
    expect(looks(home, 'taxes-2025', 'code')).toEqual([]);
    for (const place of ['Beats', 'Code', 'Taxes 2025'])
      expect(existsSync(join(home, place, 'workspace.json'))).toBe(false);
  } finally {
    await model.stop();
  }
});

test('restart: the open role comes back with no scan and no model', async ({ page }) => {
  const home = owned();
  const model = await namesModel([MODEL]);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await arrive(page);
    const sent = actions(page);
    const { card, button, role } = await open(page);
    await expect(card.locator('.everyday-folder')).toHaveCount(3);
    await expect(card).toContainText('All three workspaces are ready');
    await button('Meet your team').click();
    await expect(card.locator('.everyday-role')).toHaveCount(1);
    await shots(page, '8-restart');
    await button('Hire 1 manager').click();
    await expect(card).toContainText('Code · Code Manager', { timeout: 30000 });
    expect(staff(home, 'code')).toEqual(['Code Manager']);
    // Beside them the card only asks which managers can still look around.
    expect(sent.map(s => s.action).filter(a => a !== 'looks')).toEqual(['review', 'hire']);
    expect(model.requests).toHaveLength(0);
    await expect(role('Code')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('#homeCockpit')).toHaveAttribute('data-state', 'ready');
    await expect(page.getByRole('button', { name: 'Quick setup', exact: true })).toBeHidden();

    // To the Trash: the agent the person already had stays theirs, and the
    // workspace's own manager goes with it.
    const agents = async () =>
      (await json(await page.request.get('/api/agents'))).agents.map((a: any) => a.name);
    expect(await agents()).toEqual(expect.arrayContaining(['Penny', 'Code Manager']));
    for (const slug of ['taxes-2025', 'code']) {
      const gone = await page.request.delete(
        `/api/workspaces/${saved(home, slug).id}?confirm=true`,
        {
          headers: { Origin: new URL(page.url()).origin }
        }
      );
      expect(await json(gone)).toMatchObject({ trashed: true });
    }
    expect(await agents()).toContain('Penny');
    expect(await agents()).not.toContain('Code Manager');
  } finally {
    await model.stop();
  }
});

test('recovery: shared and long names, a replaced folder, and refused requests, by keyboard', async ({
  page
}) => {
  const home = owned();
  const long = `A ${'very long folder name that goes on '.repeat(6)}end`;
  seed(
    home,
    'Documents/Songs/b.rpp',
    'Downloads/',
    'Desktop/',
    'Songs/a.rpp',
    `${long}/go.mod`,
    'P1/go.mod',
    'P2/go.mod',
    'P3/go.mod',
    'P4/go.mod',
    'Moved/go.mod'
  );
  const model = await namesModel([MODEL]);
  try {
    await hired(page, home);
    const added = await page.request.post('/api/agents', {
      data: { name: 'Quill', model: MODEL, llm_provider: 'lmstudio' }
    });
    expect(added.ok(), await added.text()).toBeTruthy();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 360, height: 780 });
    await arrive(page);
    const sent = actions(page);
    const { card, button, role } = await open(page, true);
    await button('Allow').press('Enter');
    await listed(card);
    const more = card.locator('details.everyday-more');
    if (await more.count()) await more.evaluate(el => ((el as HTMLDetailsElement).open = true));
    for (const box of await card.locator('.everyday-folder input:enabled').all()) await box.check();
    await card.getByRole('button', { name: /^Add \d+ workspaces$/ }).press('Enter');
    await expect(card.locator('h3')).toHaveText('Meet your team', { timeout: 60000 });
    await expect(card.locator('.everyday-role')).toHaveCount(11);
    const names = await card
      .locator('.everyday-place input[type="text"]')
      .evaluateAll(all => all.map(el => (el as HTMLInputElement).value));
    expect(names).toEqual(expect.arrayContaining(['Songs Manager', 'Songs Manager 2']));
    expect(names.every(name => [...name].length <= 60)).toBe(true);
    await expect(button('Hire 11 managers')).toBeEnabled();
    await accessible(page);
    await shots(page, '9-many');

    // By keyboard: the tick, the chooser, the name, Customize and the brief.
    const p1 = role('P1');
    await p1.locator('input[type="checkbox"]').focus();
    await page.keyboard.press('Tab');
    await expect(p1.getByRole('combobox', { name: 'P1 manager who' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(p1.locator('input[type="text"]')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(p1.locator('summary')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(p1.locator('textarea')).toBeVisible();
    await p1.locator('textarea').fill(' ');
    await expect(p1).toContainText('Write a brief of up to 300 characters.');
    await expect(card.getByRole('button', { name: /^Hire \d+/ })).toBeDisabled();
    await p1.locator('textarea').fill('Look after P1.');
    // One agent for two places.
    for (const title of ['P2', 'P3'])
      await role(title).getByRole('combobox', { name: /who$/ }).selectOption('Penny');

    // A folder replaced after the list, and a chosen agent deleted meanwhile.
    await p1.getByRole('combobox', { name: /who$/ }).selectOption('Quill');
    const quill = await page.request.delete('/api/agents?name=Quill', {
      headers: { Origin: new URL(page.url()).origin }
    });
    expect(quill.ok(), await quill.text()).toBeTruthy();
    renameSync(join(home, 'Moved'), join(home, 'Moved-old'));
    mkdirSync(join(home, 'Moved'));
    await button('Hire 11 managers').press('Enter');
    await expect(card.locator('h3')).toHaveText('Check your team', { timeout: 60000 });
    await expect(card).toContainText('Moved: This folder moved or changed.');
    await expect(card.locator('.everyday-role')).toHaveCount(1);
    await expect(p1).toContainText('That agent changed or can’t be chosen any more.');
    await shots(page, '10-replaced');
    // What was typed before choosing that agent is still there.
    await expect(p1).toContainText('Brief: Look after P1.');
    await button('Hire 1 manager').press('Enter');
    await expect(card.locator('h3')).toHaveText('Your team', { timeout: 60000 });
    expect(staff(home, 'p1')).toEqual(['P1 Manager']);
    expect(staff(home, 'moved')).toEqual([]);
    expect(staff(home, 'p2')).toEqual(['Penny']);
    expect(staff(home, 'p3')).toEqual(['Penny']);
    expect(staff(home, 'songs').concat(staff(home, 'songs-2')).sort()).toEqual([
      'Songs Manager',
      'Songs Manager 2'
    ]);
    expect(staff(home, 'documents')).toEqual(['Arthur']);

    // The same press again hires nobody twice; a path or another field is refused.
    const agents = async () => (await json(await page.request.get('/api/agents'))).agents.length;
    const count = await agents();
    const hire = sent.find(s => s.action === 'hire');
    expect((await post(page, URL_PATH, hire)).ok()).toBe(true);
    const [key, choice] = Object.entries<any>(hire.hires).find(([, h]) => h.name === 'P4 Manager')!;
    for (const bad of [
      { [join(home, 'P4')]: choice },
      { [key]: { ...choice, path: join(home, 'P4') } },
      { [key]: { ...choice, look: true } }
    ])
      expect((await post(page, URL_PATH, { ...hire, hires: bad })).status()).toBe(400);
    const invented = await json(
      await post(page, URL_PATH, { ...hire, hires: { [`found-${'0'.repeat(24)}`]: choice } })
    );
    expect(invented.folders.filter((row: any) => row.hired)).toEqual([]);
    expect(await agents()).toBe(count);

    // A look whose folder was replaced after the offer lists nothing.
    await button('Review P4 first look').press('Enter');
    renameSync(join(home, 'P4'), join(home, 'P4-old'));
    mkdirSync(join(home, 'P4'));
    await button('Allow and start first look').press('Enter');
    await expect(card.locator('h3')).toHaveText('The first look didn’t start');
    await expect(card).toContainText('Nothing was listed.');
    await shots(page, '11-look-refused');
    await button('Back to setup').press('Enter');
    await expect(button('Review P4 first look')).toHaveCount(0);
    await expect(button('Review P1 first look')).toBeVisible();
    // The Downloads first look keeps its own button and words.
    await button('Review Downloads first look').press('Enter');
    await expect(card.locator('h3')).toHaveText('Let your manager look around Downloads?');
    expect(looks(home, 'p1', 'p2', 'p3', 'p4', 'songs', 'downloads')).toEqual([]);
    await button('Not now').press('Enter');

    // The person's own agent looks around one of its two places: listing is
    // switched on there alone, and the agent stays as it was.
    const penny = definition(home, 'Penny');
    await button('Review P2 first look').press('Enter');
    await button('Allow and start first look').press('Enter');
    await expect(card.locator('h3')).toHaveText('First look started');
    expect(looks(home, 'p2', 'p3')).toEqual(['p2: Look around P2']);
    const access = (slug: string) =>
      saved(home, slug).mcp_bindings.map((b: any) => [b.alias, b.enabled]);
    expect(access('p2')).toEqual([['anchor-folder', true]]);
    expect(access('p3')).toEqual([['anchor-folder', false]]);
    expect(definition(home, 'Penny')).toBe(penny);
  } finally {
    await model.stop();
  }
});
