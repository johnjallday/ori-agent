import { findMyProjects } from './helpers/project-discovery';
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { json } from './helpers/downloads-mailroom';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { looksModel } from './helpers/looks-model';
import { installLocalCdn } from './helpers/offline-cdn';

// Have everyone look around: one question, then the managers' first looks one
// after another, with a stand-in for their models. 'line' and 'trouble' each
// need their own fresh isolated demo, with the home apart from Ori's data:
//   LM_STUDIO_BASE_URL=http://127.0.0.1:8942/v1 ORI_DEMO_SPLIT_PROFILE=1 \
//     ./scripts/e2e-fresh.sh --sandbox-env ORI_QUICK_SCAN_SANDBOX \
//     tests/quick-setup-looks.spec.ts -- -g 'line:'
// 'cut' stops its own server mid-look, and 'restart' runs in the sandbox it
// left behind: --sandbox <its path>. 'real' asks a real model.
const sandbox = process.env.ORI_QUICK_SCAN_SANDBOX;
test.skip(!sandbox, 'Needs a fresh isolated demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 180000 });

const evidence = 'tasks/evidence-team-looks-line';
const [ONE, TWO] = ['stand-in-one', 'stand-in-two'];
const URL_PATH = '/api/personal-assistant/everyday-folders';
const AGENTS = '/api/personal-assistant/folder-agent';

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

const saved = (home: string, slug: string) =>
  JSON.parse(readFileSync(join(home, 'Ori Workspaces', slug, 'workspace.json'), 'utf8'));
const tickets = (home: string, ...slugs: string[]) =>
  slugs.flatMap(slug =>
    (saved(home, slug).tasks || [])
      .filter((t: any) => /Look around|look/i.test(t.description))
      .map(() => slug)
  );
const log = () => readFileSync(join(realpathSync(sandbox!), 'server.log'), 'utf8');
const agents = async (page: Page) =>
  Object.fromEntries(
    (await json(await page.request.get(AGENTS))).folder_agents.map((v: any) => [v.workspace_id, v])
  );

// The looks the server's log says were under way at once, and what it told of
// each: ids and models, never a folder.
function overlaps() {
  let open = 0;
  let most = 0;
  let started = 0;
  for (const line of log().split('\n')) {
    if (line.includes('Folder look started')) {
      started++;
      most = Math.max(most, ++open);
    } else if (line.includes('Folder look ended')) open--;
  }
  return { most, started, open };
}

async function team(
  page: Page,
  home: string,
  own: Record<string, string> = {},
  model = { provider: 'lmstudio', model: ONE }
) {
  await freshGuidedHQ(page.request);
  const chosen = await page.request.post('/api/settings/system-model', { data: model });
  expect(chosen.ok(), await chosen.text()).toBeTruthy();
  const penny = await page.request.post('/api/agents', {
    data: { name: 'Penny', model: TWO, llm_provider: 'lmstudio', system_prompt: 'Mine.' }
  });
  expect(penny.ok(), await penny.text()).toBeTruthy();
  await arrive(page);
  const at = await open(page, /^Let Ori look at your/, true);
  await at.button('Allow').click();
  await expect(at.title).toHaveText('Add folders to your map', { timeout: 120000 });
  const more = at.card.locator('details.everyday-more');
  if (await more.count()) await more.evaluate(el => ((el as HTMLDetailsElement).open = true));
  for (const box of await at.card.locator('.everyday-folder input:enabled').all())
    await box.check();
  await at.card.getByRole('button', { name: /^Add \d+ workspaces$/ }).click();
  await expect(at.title).toHaveText('Meet your team', { timeout: 60000 });
  for (const [place, agent] of Object.entries(own))
    await at.card.getByRole('combobox', { name: `${place} manager who` }).selectOption(agent);
  await at.card.getByRole('button', { name: /^Hire \d+ managers$/ }).click();
  await expect(at.title).toHaveText('Your team', { timeout: 90000 });
  expect(JSON.stringify(await agents(page))).toBe('{}');
  return { ...at, home };
}

async function arrive(page: Page) {
  mkdirSync(evidence, { recursive: true });
  page.setDefaultTimeout(10000);
  await installLocalCdn(page);
  await page.goto('/');
}

async function open(page: Page, title = /^(All three workspaces are ready|Add everyday folders)/, discover = false) {
  if (discover) await findMyProjects(page);
  else await page.getByRole('button', { name: 'Quick setup', exact: true }).press('Enter');
  const card = page.locator('#everydayFolders');
  const at = {
    card,
    title: card.locator('h3'),
    button: (name: string) => card.getByRole('button', { name, exact: true }),
    row: (name: string) =>
      card.locator('.everyday-look', {
        has: page.locator('strong', { hasText: new RegExp(`^${name} · `) })
      })
  };
  await expect(at.title).toHaveText(title);
  return at;
}

async function shots(page: Page, name: string) {
  const card = page.locator('#everydayFolders');
  const before = page.viewportSize()!;
  for (const [size, width] of [
    ['wide', 1440],
    ['narrow', 320]
  ] as const)
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: 2400 });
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

test('line: one question, then one look at a time, and every other look waits', async ({
  page
}) => {
  const home = owned();
  seed(
    home,
    'Documents/letter.txt',
    'Downloads/file.txt',
    'Desktop/shot.png',
    ...[1, 2, 3, 4, 5].map(n => `Beats/Song ${n}/song.rpp`),
    'Code/api/go.mod',
    'Vault/.obsidian/app.json',
    'Vault/Idea.md',
    'Elsewhere/One/notes.md'
  );
  const model = await looksModel([ONE, TWO]);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { card, title, button, row } = await team(page, home, { Vault: 'Penny' });
    const places = ['documents', 'downloads', 'desktop', 'beats', 'code', 'vault'];
    const look = button('Have everyone look around');
    await expect(look).toBeVisible();
    await expect(card).toContainText('Nobody has looked inside a folder yet.');
    await accessible(page);
    await shots(page, '1-team');

    // Not now: nothing was created and no model was asked.
    await look.click();
    await expect(title).toHaveText('Let your team look around?');
    await expect(card.locator('.everyday-look')).toHaveCount(6);
    await expect(row('Desktop')).toContainText('uses no AI');
    await expect(row('Vault')).toContainText(TWO);
    await expect(row('Beats')).toContainText(ONE);
    await expect(card).toContainText(new RegExp(`Sends those details to .*${TWO}.* for Vault`));
    await expect(card).toContainText(`their reports, and nothing else, to ${ONE} (LM Studio)`);
    await accessible(page);
    await shots(page, '2-question');
    await button('Not now').click();
    await expect(title).toHaveText('Your team');
    expect(tickets(home, ...places)).toEqual([]);
    expect(await agents(page)).toEqual({});
    expect(model.looks).toEqual([]);

    // No tick, no start.
    await look.click();
    await expect(title).toHaveText('Let your team look around?');
    for (const box of await card.locator('.everyday-look input').all()) await box.uncheck();
    await expect(button('Allow and start')).toBeDisabled();
    for (const box of await card.locator('.everyday-look input').all()) await box.check();
    await row('Code').locator('input').uncheck();
    const order = await card
      .locator('.everyday-look strong')
      .evaluateAll(all => all.map(el => el.textContent!.split(' · ')[0]));

    // Allow pressed twice, with the first answer lost: one line.
    model.hold();
    const sent: any[] = [];
    await page.route(`**${URL_PATH}`, async route => {
      const body = route.request().postDataJSON();
      if (body.action !== 'look') return route.fallback();
      sent.push(body);
      await route.fetch();
      await route.abort();
    });
    await button('Allow and start').click();
    await expect(title).toHaveText('Your team is looking around');
    await page.unroute(`**${URL_PATH}`);
    expect(JSON.stringify(sent[0])).not.toContain(home);
    expect((await json(await post(page, URL_PATH, sent[0]))).line.running).toBe(true);

    // One at a time, in the order the question had, and the map lights that one.
    await expect.poll(() => model.open(), { timeout: 20000 }).toBe(1);
    const id = Object.fromEntries(places.map(slug => [slug, saved(home, slug).id]));
    await expect(row('Code')).toContainText('Left out');
    await expect(page.locator('.ws-map-tile.is-agent-working')).toHaveCount(1);
    await accessible(page);
    await shots(page, '3-looking');
    await page.screenshot({ path: join(evidence, '4-map-looking.png') });

    // A seventh workspace, fed its folder another way, waits and is not lit.
    const picked = await json(
      await post(page, '/api/folder-picker/select-path', { path: join(home, 'Elsewhere') })
    );
    const chosen = await json(
      await post(page, `${AGENTS}/choose`, { selection_token: picked.selection_token })
    );
    const started = await post(page, `${AGENTS}/start`, {
      choice_token: chosen.card.choice_token,
      brief: ''
    });
    expect(started.ok(), await started.text()).toBeTruthy();
    const seventh = (await json(started)).folder_agent.workspace_id;
    expect((await agents(page))[seventh]).toMatchObject({ state: 'looking', waiting: true });
    // Its own page says so.
    const other = await page.context().newPage();
    await installLocalCdn(other);
    await other.goto(
      `/workspaces/${(await json(await other.request.get(`/api/workspaces/${seventh}`))).folder_slug || 'elsewhere'}`
    );
    await expect(other.getByText(/Waiting to look/).first()).toBeVisible({ timeout: 20000 });
    await other.screenshot({ path: join(evidence, '5-seventh-waits.png') });
    await other.close();

    // The card is closed: the line goes on, and Quick setup opens on it.
    await page.reload();
    const again = await open(page, /^Your team is looking around$/);
    const waits = page.locator(`.ws-map-tile[data-ws-id="${seventh}"]`);
    await expect(waits).toContainText('Waiting to look');
    await expect(waits).not.toHaveClass(/is-agent-working/);
    await expect(waits.locator('.ws-map-led.is-working')).toHaveCount(0);
    await expect(page.locator('.ws-map-tile.is-agent-working')).toHaveCount(1);

    // Stop during the second look that asks a model: it finishes, the rest wait
    // for a press, and the seventh runs then.
    model.step();
    await expect.poll(() => model.looks.length, { timeout: 20000 }).toBe(2);
    await again.button('Stop after this one').press('Enter');
    await expect(again.button('Stopping after this one…')).toHaveAttribute('aria-disabled', 'true');
    await again.button('Stopping after this one…').press('Enter');
    await shots(page, '6-stopping');
    expect(model.open()).toBe(1);
    expect(model.most()).toBe(1);
    model.step();
    await expect(again.title).toHaveText(/ of 5 looked$/);
    await expect(again.card).toContainText('Not looked at');
    await expect(again.button('Look at the rest')).toBeVisible();
    expect(model.team).toEqual([]); // stopped, so the assistant is not asked
    await expect.poll(async () => (await agents(page))[seventh].waiting ?? false).toBe(false);
    await expect.poll(() => model.looks.at(-1)!.agent, { timeout: 20000 }).toContain('Elsewhere');
    await accessible(page);
    await shots(page, '7-stopped');
    model.step();
    await expect.poll(async () => (await agents(page))[seventh].state).toBe('reported');

    // The rest, in order, and never the place that was left out. No look sets
    // off a model request of another kind when it ends. There is one offer of each
    // kind, so the assistant has nothing to choose and is not asked.
    const others = model.other.length;
    await again.button('Look at the rest').press('Enter');
    await expect.poll(() => model.open(), { timeout: 20000 }).toBe(1);
    model.release();
    await expect(again.title).toHaveText('Everyone you chose has looked', { timeout: 60000 });
    await expect(again.row('Code')).toContainText('Left out');
    await accessible(page);
    await shots(page, '8-done');
    await page.waitForTimeout(3000);
    expect(model.other.slice(others)).toEqual([]);
    expect(model.team).toEqual([]);
    expect(tickets(home, 'code')).toEqual([]);
    expect((await agents(page))[id.code]).toBeUndefined();
    expect(new Set(tickets(home, ...places)).size).toBe(5);
    expect(model.most()).toBe(1);
    expect(overlaps()).toEqual({ most: 1, started: 6, open: 0 });
    for (const name of ['letter.txt', 'Beats', 'Song 1', 'Vault', home])
      for (const line of log()
        .split('\n')
        .filter(l => l.includes('Folder look')))
        expect(line).not.toContain(name);
    // The models named, each for its own places, in the question's order.
    expect(model.looks.find(l => l.agent === 'Penny')!.model).toBe(TWO);
    expect(model.looks.filter(l => l.agent !== 'Penny').every(l => l.model === ONE)).toBe(true);
    const asked = order.filter(name => !['Desktop', 'Code'].includes(name));
    const answered = model.looks
      .filter(l => !l.agent.includes('Elsewhere'))
      .map(l => (l.agent === 'Penny' ? 'Vault' : l.agent));
    expect(answered[asked.indexOf('Vault')]).toBe('Vault');
    expect(answered[asked.indexOf('Documents')]).toBe('Documents');

    // The left-out place keeps its own offer, and one place can still be asked.
    await again.button('Back to setup').press('Enter');
    await expect(again.title).toHaveText(/^(All three workspaces are ready|Add everyday folders)/);
    await expect(again.button('Have everyone look around')).toBeVisible();
    await again.button('Review first looks').click();
    await expect(again.button('Review Code first look')).toBeVisible();
    await again.button('Have everyone look around').click();
    await expect(again.row('Code').locator('input')).not.toBeChecked();
    await expect(again.card.locator('.everyday-look input')).toHaveCount(1);
    await expect(again.row('Beats')).toContainText('Open Beats');
    await shots(page, '9-one-left');
  } finally {
    await model.stop();
  }
});

test('cut: Ori stops while the first look of a line runs', async ({ page }) => {
  const home = owned();
  seed(
    home,
    'Documents/',
    'Downloads/file.txt',
    'Desktop/shot.png',
    'P1/go.mod',
    'P2/go.mod',
    'P3/go.mod'
  );
  const model = await looksModel([ONE, TWO]);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { title, button, row } = await team(page, home);
  await button('Have everyone look around').click();
  await expect(title).toHaveText('Let your team look around?');
  for (const place of ['Documents', 'P2']) await row(place).locator('input').uncheck();
  model.hold();
  await button('Allow and start').click();
  await expect.poll(() => model.open(), { timeout: 20000 }).toBe(1);
  // Stop this sandbox's own server while its model still has the request.
  const port = new URL(page.url()).port;
  const pid = Number(execFileSync('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN']));
  const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  expect(command.trim()).toBe(realpathSync('bin/ori-agent'));
  process.kill(pid, 'SIGTERM');
  await expect.poll(() => log().includes('Server stopped'), { timeout: 30000 }).toBe(true);
  await model.stop();
});

test('restart: nothing starts by itself, and the rest is one press', async ({ page }) => {
  const home = owned();
  const model = await looksModel([ONE, TWO]);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await arrive(page);
    const at = await open(page, /^\d of 4 looked$/);
    await page.waitForTimeout(3000);
    expect(model.looks).toEqual([]);
    const views = await agents(page);
    expect(Object.values<any>(views).map(v => v.state)).toEqual(['failed']);
    await expect(at.row('Downloads')).toContainText('stopped before it finished looking');
    await expect(at.row('Desktop')).toContainText('Not looked at');
    await expect(at.row('P2')).toContainText('Left out');
    await accessible(page);
    await shots(page, '13-after-restart');

    // One of the places that is left goes to the Trash before the press.
    const gone = await page.request.delete(`/api/workspaces/${saved(home, 'p3').id}?confirm=true`, {
      headers: { Origin: new URL(page.url()).origin }
    });
    expect(await json(gone)).toMatchObject({ trashed: true });
    await at.button('Look at the rest').click();
    // The cut look has its record, so it is not looked at twice.
    await expect(at.title).toHaveText('2 of 3 looked', { timeout: 60000 });
    await expect(at.row('P1')).toContainText('Open P1');
    await expect(at.row('P2')).toContainText('Left out');
    await expect(at.row('P3')).toHaveCount(0);
    expect(tickets(home, 'documents', 'p2')).toEqual([]);
    expect(model.looks.map(l => l.agent)).toEqual(['P1 Manager']);
    await shots(page, '14-rest-after-restart');

    // Every role is filled and no place is left, so Home's way in goes.
    await page.reload();
    await expect(page.locator('#homeCockpit')).toHaveAttribute('data-state', 'ready');
    await expect(page.getByRole('button', { name: 'Quick setup', exact: true })).toBeHidden();
  } finally {
    await model.stop();
  }
});

test('trouble: places passed over or failed never stop the line, by keyboard', async ({ page }) => {
  const home = owned();
  const long = `A ${'very long folder name that goes on '.repeat(6)}end`;
  seed(
    home,
    'Documents/letter.txt',
    'Downloads/',
    'Desktop/shot.png',
    `${long}/go.mod`,
    'P1/go.mod',
    'P2/go.mod',
    'P3/go.mod',
    'P4/go.mod'
  );
  const model = await looksModel([ONE, TWO]);
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 360, height: 780 });
    const { card, title, button, row } = await team(page, home, { P1: 'Penny', P4: 'Penny' });
    const look = button('Have everyone look around');
    await look.press('Enter');
    await expect(title).toHaveText('Let your team look around?');
    await expect(title).toBeFocused();
    await accessible(page);
    await shots(page, '10-many');
    // By keyboard: every tick, then Allow and Not now.
    await page.keyboard.press('Tab');
    const first = card.locator('.everyday-look input').first();
    await expect(first).toBeFocused();
    await page.keyboard.press('Space');
    await expect(first).not.toBeChecked();
    await page.keyboard.press('Space');

    // A model changed between the question and the press asks once more.
    await managerModel(page, saved(home, 'p3').id, 'P3 Manager', TWO);
    await button('Allow and start').press('Enter');
    await expect(card).toContainText('nobody started');
    await expect(row('P3')).toContainText(TWO);
    await expect(title).toHaveText('Let your team look around?');
    expect(model.looks).toEqual([]);
    expect(await agents(page)).toEqual({});
    await shots(page, '11-asked-again');
    await managerModel(page, saved(home, 'p3').id, 'P3 Manager', ONE);
    await button('Not now').press('Enter');
    await look.press('Enter');

    // Requests the question did not make start nothing.
    const asked = await json(
      await post(page, URL_PATH, { hq: await agentsHQ(page), action: 'looks' })
    );
    const ready = asked.offer.filter((r: any) => r.state === 'ready');
    const [a, b] = ready;
    const hq = await agentsHQ(page);
    for (const looks of [
      { [join(home, 'P1')]: { review: a.review, model: a.model_review, allow: true } },
      { [a.workspace_id]: { review: a.review, path: join(home, 'P1'), allow: true } },
      { [a.workspace_id]: { review: b.review, model: b.model_review, allow: true } },
      { invented: { review: a.review, model: a.model_review, allow: true } }
    ]) {
      const answer = await post(page, URL_PATH, { hq, action: 'look', looks });
      if (answer.ok()) expect((await json(answer)).line.running ?? false).toBe(false);
    }
    expect(await agents(page)).toEqual({});
    expect(model.looks).toEqual([]);

    // The first look is held; meanwhile P2's folder is replaced and P3's
    // manager moves to another model.
    model.fail(l => l.agent === 'Penny');
    model.hold();
    await button('Allow and start').press('Enter');
    await expect(title).toHaveText('Your team is looking around');
    await expect.poll(() => model.open(), { timeout: 20000 }).toBe(1);
    renameSync(join(home, 'P2'), join(home, 'P2-old'));
    mkdirSync(join(home, 'P2'));
    await managerModel(page, saved(home, 'p3').id, 'P3 Manager', TWO);
    model.release();
    await expect(button('Back to setup')).toBeVisible();
    await expect(title).toHaveText(/ of \d+ looked$/, { timeout: 60000 });
    await shots(page, '12-passed-over');
    await expect(row('P2')).toContainText('Skipped. Its folder or manager changed');
    await expect(row('P3')).toContainText('model is not the one you allowed');
    // Penny's model refuses both of its looks. Each says so and the next begins.
    for (const place of ['P1', 'P4']) {
      await expect(row(place)).toHaveAttribute('data-state', 'failed');
      await expect(row(place)).toContainText(`Open ${place}`);
    }
    expect(model.looks.filter(l => l.agent === 'Penny').every(l => l.model === TWO)).toBe(true);
    expect(model.looks.some(l => l.agent === 'P3 Manager')).toBe(false);
    await expect(card.locator('[data-state="done"]')).toHaveCount(4);
    expect(tickets(home, 'p2', 'p3')).toEqual([]);
    expect(model.most()).toBe(1);
    await expect(button('Look at the rest')).toBeHidden();
    await expect(button('Choose again')).toBeVisible();
    await accessible(page);

    // Closed and opened again, Your team still leads to what was passed over.
    await page.reload();
    const again = await open(page);
    await again.button('See who has looked').press('Enter');
    await expect(again.row('P2')).toContainText('Skipped. Its folder or manager changed');
    await expect(again.row('P3')).toContainText('model is not the one you allowed');

    // Rows the server says share a name show their folders, in full.
    const where = join(home, long, 'Work', 'Same');
    await page.route(`**${URL_PATH}`, async route => {
      const response = await route.fetch();
      const body = await response.json();
      for (const r of [...(body.line?.places || []), ...(body.offer || [])]) r.folder = where;
      await route.fulfill({ response, json: body });
    });
    await again.button('Back to setup').press('Enter');
    await again.button('See who has looked').press('Enter');
    await expect(again.row('P3')).toContainText(where);
    await again.button('Choose again').press('Enter');
    await expect(again.title).toHaveText('Let your team look around?');
    await expect(again.row('P3')).toContainText(where);
    await accessible(page);
    await shots(page, '15-same-name');
    await page.unroute(`**${URL_PATH}`);
  } finally {
    await model.stop();
  }
});

// One line on a real model, named as <provider>/<model>. It costs that model
// about five looks, so it runs only when asked for.
test('real: the acceptance places on a real model', async ({ page }) => {
  const [provider, model] = (process.env.ORI_TEAM_LOOKS_REAL || '/').split('/');
  test.skip(!model, 'Needs ORI_TEAM_LOOKS_REAL=<provider>/<model>');
  test.setTimeout(900000);
  const home = owned();
  seed(
    home,
    'Documents/Taxes 2025/return.pdf',
    'Documents/Lease/lease.pdf',
    'Downloads/installer.dmg',
    'Downloads/invoice.pdf',
    'Desktop/shot.png',
    ...[1, 2, 3, 4, 5].map(n => `Beats/Song ${n}/song.rpp`),
    'Code/api/go.mod',
    'Vault/.obsidian/app.json',
    'Vault/Recipes/Bread.md'
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  const { title, button, row } = await team(page, home, {}, { provider, model });
  await button('Have everyone look around').click();
  await expect(title).toHaveText('Let your team look around?');
  await row('Code').locator('input').uncheck();
  const chosen = await page.locator('.everyday-look input:checked').count();
  await shots(page, `real-${provider}-question`);
  await button('Allow and start').click();
  // More than one tile lit at any reading is two looks shown at once.
  const lit = page.locator('.ws-map-tile.is-agent-working');
  while (!/looked$/.test((await title.textContent()) || '')) {
    expect(await lit.count()).toBeLessThanOrEqual(1);
    await page.waitForTimeout(500);
  }
  await shots(page, `real-${provider}-done`);
  // Long enough for anything a finished look might have set off.
  await page.waitForTimeout(15000);
  expect(overlaps()).toEqual({ most: 1, started: chosen, open: 0 });
  expect(tickets(home, 'code')).toEqual([]);
  await page.reload();
  await page.waitForTimeout(4000);
  await page.screenshot({ path: join(evidence, `real-${provider}-home.png`) });
  await page.getByText('Show', { exact: true }).first().click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(evidence, `real-${provider}-needs-you.png`) });
  const usage = await json(await page.request.get('/api/usage/stats/today'));
  console.log('usage', JSON.stringify(usage));
});

// A manager's own model in its workspace, which is the one its look uses.
async function managerModel(page: Page, workspace: string, name: string, model: string) {
  const answer = await page.request.patch(
    `/api/workspaces/${workspace}/agents/${encodeURIComponent(name)}`,
    {
      data: { model, llm_provider: 'lmstudio' },
      headers: { Origin: new URL(page.url()).origin }
    }
  );
  expect(answer.ok(), await answer.text()).toBeTruthy();
}

async function agentsHQ(page: Page) {
  return (await json(await page.request.get('/api/personal-assistant'))).personal_assistant
    .hq_workspace_id;
}
