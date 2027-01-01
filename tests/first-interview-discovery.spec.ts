import { expect, test, type Page, type Locator } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { baseManagerModels, confirmBaseManagers } from './helpers/base-managers';
import { installLocalCdn } from './helpers/offline-cdn';

// One fresh ORI_DEMO_SPLIT_PROFILE=1 wt demo. Never seed a normal home.
const sandbox = process.env.ORI_FIRST_INTERVIEW_SANDBOX;
const evidence = 'tasks/evidence-base-first-steps/interview';
const endpoint = '**/api/personal-assistant/everyday-folders';
const draftKey = 'ori.personalHQInterview.draft.v1';
const wizard = '#personalHQInterviewWizard';
const button = (root: Locator | Page, name: string) =>
  root.getByRole('button', { name, exact: true });
const step = (page: Page) => page.locator('.first-discovery[open]');
const discover = (page: Page) => step(page).getByRole('button', { name: /^Discover on my/ });
const draft = (page: Page) =>
  page.evaluate(k => JSON.parse(sessionStorage.getItem(k) || 'null'), draftKey);
const screenshot = async (page: Page, name: string) => {
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
};

async function checkAccessibility(page: Page) {
  await page.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/axe-core@4.10.3/axe.min.js' });
  expect(
    await page.evaluate(async () =>
      (
        await (window as any).axe.run('.first-discovery', {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }
        })
      ).violations.map((v: any) => v.id)
    )
  ).toEqual([]);
}

test.skip(!sandbox, 'Requires a fresh disposable split profile');
baseManagerModels();
test.describe.configure({ mode: 'serial', retries: 0, timeout: 60000 });
test.beforeAll(async ({ request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  for (const name of ['Music/take.rpp', 'Documents/Private mixes/demo.rpp', 'Studio/go.mod']) {
    const file = join(home, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'unchanged', { flag: 'wx' });
  }
  await freshGuidedHQ(request);
});

test.beforeEach(async ({ page }) => {
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1366, height: 900 });
  const scans: string[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/everyday-folders') && req.postDataJSON()?.action === 'scan')
      scans.push('scan');
  });
  await page.goto('/?view=map');
  await button(page, 'First steps').click();
  await button(page, 'Other first steps').click();
  await expect(discover(page)).toBeVisible();
  expect(scans).toEqual([]);
});

test('sample selection resumes without typing and folder setup stays optional', async ({
  page
}) => {
  const calls: string[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/everyday-folders')) calls.push(r.postDataJSON().action);
    if (r.url().endsWith('/interview/save')) calls.push('save');
  });
  const panel = step(page);
  await checkAccessibility(page);
  await screenshot(page, '01-welcome');
  await button(panel, 'Choose without scanning').press('Enter');
  await expect(panel.getByRole('checkbox')).toHaveCount(11);
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(panel.getByText('Found on your computer')).toHaveCount(0);
  await button(panel, 'Back').click();
  await button(panel, 'Choose without scanning').press('Enter');
  await button(panel, 'Skip to working style').click();
  await expect(button(panel, 'Save style')).toBeDisabled();
  await expect(panel.getByRole('radio')).toHaveCount(4);
  await expect(panel.locator('textarea')).toHaveCount(0);
  await expect(panel).toContainText('to-do list');
  await panel.getByRole('radio').first().press('Space');
  await page.keyboard.press('ArrowDown');
  await expect(panel).toContainText('Break the work into small steps');
  await screenshot(page, '02-working-style');
  await button(panel, 'Close').click();
  await button(page, 'First steps').click();
  await expect(panel.getByRole('radio').nth(1)).toBeChecked();
  await button(panel, 'Skip for now').click();
  await expect(button(page, 'Start with Atlas')).toBeVisible();
  await expect(page.locator('.pv-choices details button')).toHaveCount(7);
  expect(await draft(page)).toBeNull();
  expect(calls).not.toContain('scan');
  expect(calls).not.toContain('save');
  await button(page, 'Organize my files').click();
  await expect(page.locator('#everydayTitle')).toHaveText('Add everyday folders to your map');
  expect(calls).not.toContain('scan');
  expect(calls).not.toContain('setup');
});

test('stop ignores a late scan and denied or empty scans offer a manual answer', async ({
  page
}) => {
  const panel = step(page);
  let release: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route(endpoint, async route => {
    if (route.request().postDataJSON().action !== 'scan') return route.continue();
    await held;
    await route.fulfill({ json: { scan: { hints: [{ interest: 'audio', evidence: 'Stale' }] } } });
  });
  const started = page.waitForRequest(
    req => req.url().endsWith('/everyday-folders') && req.postDataJSON().action === 'scan'
  );
  await discover(page).click();
  await button(panel, 'Allow one scan').click();
  await started;
  await screenshot(page, '04-scanning');
  await button(panel, 'Stop').click();
  release!();
  await page.unroute(endpoint);
  await expect(discover(page)).toBeVisible();
  await page.route(endpoint, route => route.fulfill({ status: 403 }), { times: 1 });
  await discover(page).click();
  await button(panel, 'Allow one scan').click();
  await expect(panel).toContainText('couldn’t finish');
  await screenshot(page, '05-unavailable');
  await button(panel, 'Back').click();
  await page.route(endpoint, route => route.fulfill({ json: { scan: {} } }), { times: 1 });
  await discover(page).click();
  await button(panel, 'Allow one scan').click();
  await expect(panel).toContainText('didn’t find');
  await screenshot(page, '06-no-results');
  await expect(panel.getByRole('checkbox')).toHaveCount(11);
  expect(await draft(page)).toBeNull();
});

test('a temporarily unavailable folder retains the opt-out and the next scan shows its warning', async ({
  page
}) => {
  const panel = step(page);
  let scans = 0;
  await page.route(endpoint, async route => {
    expect(route.request().postDataJSON().action).toBe('scan');
    scans++;
    const row =
      scans === 2
        ? { problem: 'Unavailable' }
        : { review: 'the-same', note: 'This folder didn’t open in time.' };
    await route.fulfill({ json: { scan: {}, folders: [{ key: 'documents', ...row }] } });
  });
  const documents = panel.getByRole('checkbox', { name: /^Documents/ });
  for (let n = 1; n <= 3; n++) {
    await discover(page).click();
    expect(scans).toBe(n - 1);
    await button(panel, 'Allow one scan').click();
    if (n === 2) await expect(documents).toBeDisabled();
    else {
      await expect(panel).toContainText('didn’t open in time');
      await expect(documents).toBeEnabled();
      if (n === 1) {
        await expect(documents).toBeChecked();
        await documents.uncheck();
      } else await expect(documents).not.toBeChecked();
    }
    await button(panel, 'Back').click();
  }
  expect(scans).toBe(3);
});

test('an interrupted save resumes the ordinary interview without another discovery', async ({
  page
}) => {
  await button(step(page), 'Close').click();
  await page.route('**/api/personal-assistant/knowledge/interview', async route => {
    const response = await route.fetch();
    const current = await response.json();
    await route.fulfill({
      response,
      json: { ...current, status: 'offered', saved_rows: ['priority'] }
    });
  });
  await button(page, 'First steps').click();
  await expect(page.locator('#interview-answer-priority')).toBeVisible();
  await expect(discover(page)).toHaveCount(0);
  await expect(button(page.locator(wizard), 'Skip interview')).toBeHidden();
});

test('multiple activities and custom names can be reviewed without creating or saving', async ({
  page,
  request
}) => {
  const panel = step(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await button(panel, 'Choose without scanning').click();
  await panel.getByRole('checkbox', { name: 'Building software' }).check();
  await panel.getByRole('checkbox', { name: 'Planning travel' }).check();
  for (const text of ['Photography', ' photography ', 'software development']) {
    await button(panel, '+ Add your own').click();
    const field = panel.getByLabel('Another activity');
    await field.fill(text);
    await field.press('Enter');
  }
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(3);
  await screenshot(page, '07-phone-activities');
  await checkAccessibility(page);
  await button(panel, 'Review 3 choices').click();
  await button(panel, 'Leave out Travel').click();
  await expect(button(panel, 'Create 2 Bases')).toBeVisible();
  await screenshot(page, '08-phone-review');
  await button(panel, 'Back').click();
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(2);
  await button(panel, 'Review 2 choices').click();
  await button(panel, 'Continue without creating').click();
  await expect(panel.locator('.first-question')).toContainText('to-do list');
  await panel.getByRole('radio').nth(2).check();
  await button(panel, 'Try another').click();
  await expect(panel.locator('.first-question')).toContainText('running ten minutes late');
  await expect(panel.getByRole('radio').nth(2)).toBeChecked();
  await screenshot(page, '09-phone-replies');
  await checkAccessibility(page);
  await button(panel, 'Skip for now').click();
  const list = (await (await request.get('/api/workspaces')).json()).workspaces;
  expect(
    list.some((ws: any) => ws.shared_data?.interest_base_v1 || ws.name === 'Photography')
  ).toBe(false);
  expect(
    await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('ori.interests.')))
  ).toEqual([]);
});

test('closing a scan cancels it and a cancelled workspace still lets me finish the interview', async ({
  page
}) => {
  const panel = step(page);
  const interrupted = page.waitForEvent(
    'requestfailed',
    req => req.url().endsWith('/everyday-folders') && req.postDataJSON().action === 'scan'
  );
  await page.route(
    endpoint,
    async route => {
      await interrupted;
      await route.abort();
    },
    { times: 1 }
  );
  await discover(page).click();
  await button(panel, 'Allow one scan').click();
  await button(panel, 'Close').click();
  await interrupted;
  await button(page, 'First steps').click();
  await button(page, 'Other first steps').click();
  await discover(page).click();
  await button(panel, 'Allow one scan').click();
  await button(panel, 'Clear all').click({ timeout: 20000 });
  await panel.getByRole('checkbox', { name: /Software Development/ }).check();
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k.startsWith('ori.firstSteps.style.')) throw new Error('Storage blocked');
      write.call(this, k, v);
    };
  });
  await button(panel, 'Review 1 choice').click();
  await button(panel, 'Leave out Software Development').click();
  await button(panel, 'Working style').click();
  await expect(panel.locator('.first-question')).toContainText('to-do list');
  await panel.getByRole('radio').last().check();
  await expect(button(panel, 'Save style')).toBeEnabled();
  await button(panel, 'Skip for now').click();
  await expect(page.locator('.pv-choices')).toBeVisible();
});

test('Music setup rechecks a stale Base review and never falls back to a blank workspace', async ({
  page
}) => {
  const panel = step(page);
  const actions: string[] = [];
  const blanks: string[] = [];
  page.on('request', r => {
    if (r.url().includes('/create-operations')) blanks.push(r.url());
  });
  await page.route('**/api/personal-assistant/music-base', async route => {
    const { action, digest } = route.request().postDataJSON();
    actions.push(action);
    if (action === 'review')
      return route.fulfill({
        json: {
          step: 'ready',
          name: 'Music Production',
          digest: 'a'.repeat(64),
          plugin: { plugin_id: 'music-project-management', ready: true, version: '0.17.0' }
        }
      });
    expect(digest).toBe('a'.repeat(64));
    await route.fulfill({
      status: 409,
      json: { message: 'The Base changed. Check your map and try again.' }
    });
  });
  await button(panel, 'Choose without scanning').click();
  await panel.getByRole('checkbox', { name: 'Making music' }).check();
  await button(panel, 'Review 1 choice').click();
  await expect(panel).toContainText('Already enabled');
  await button(panel, 'Create Base').click();
  await confirmBaseManagers(page, 1);
  await expect(panel).toContainText('The Base changed');
  await button(panel, 'Finish later Music Production').click();
  await button(panel, 'Working style').click();
  await expect(panel.getByRole('radio')).toHaveCount(4);
  expect(actions).toEqual(['review', 'create', 'review']);
  await button(panel, 'Skip for now').click();
  await button(page, 'Resume Music setup').click();
  await expect(button(panel, 'Create Base')).toBeEnabled();
  expect(actions).toEqual(['review', 'create', 'review', 'review']);
  expect(blanks).toEqual([]);
});

test('a partial batch stops at a failed review and preserves verified workspaces', async ({
  page,
  request
}) => {
  const panel = step(page);
  await button(panel, 'Choose without scanning').click();
  for (const name of ['Learning a skill', 'Writing', 'Doing research'])
    await panel.getByRole('checkbox', { name }).check();
  const reviewed: string[] = [];
  await page.route('**/api/workspaces/create-operations', async route => {
    const name = route.request().postDataJSON().request.name;
    reviewed.push(name);
    if (name === 'Writing')
      return route.fulfill({ status: 409, json: { error: 'Review refused' } });
    return route.continue();
  });
  await button(panel, 'Review 3 choices').click();
  await button(panel, 'Create 3 Bases').click();
  await confirmBaseManagers(page, 3);
  await expect(panel).toContainText('Review refused', { timeout: 20000 });
  await expect(panel).toContainText('Failed · Review to retry');
  await expect(panel).toContainText('Pending');
  await expect(panel).toContainText('Saved · Base');
  await expect(button(panel, 'Create 2 Bases')).toBeVisible();
  expect(reviewed).toEqual(['Learning', 'Writing']);
  const list = (await (await request.get('/api/workspaces')).json()).workspaces;
  expect(
    list.filter((ws: any) => ws.shared_data?.interest_base_v1).map((ws: any) => ws.name)
  ).toEqual(['Learning']);
  await screenshot(page, '10-paused');
  await button(panel, 'Skip interview').click();
});

test('a real scan, two managed Bases and only one reviewed style answer', async ({
  page,
  request
}) => {
  const panel = step(page);
  const saves: any[] = [],
    scans: any[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/interview/save')) saves.push(r.postDataJSON());
    if (r.url().endsWith('/everyday-folders')) scans.push(r.postDataJSON());
  });
  await discover(page).click();
  await button(panel, 'Allow one scan').click();
  await expect(panel).toContainText('2 REAPER projects', { timeout: 20000 });
  for (const name of [/Music Production/, /Software Development/, /Documents/])
    await expect(panel.getByRole('checkbox', { name })).toBeChecked();
  await screenshot(page, '11-scan');
  await checkAccessibility(page);
  await button(panel, 'Clear all').click();
  await panel.getByText('More interests').click();
  for (const name of [/Collecting notes/, /Software Development/, /Planning travel/])
    await panel.getByRole('checkbox', { name }).check();
  await screenshot(page, '12-checklist');
  await button(panel, 'Review 3 choices').click();
  await button(panel, 'Leave out Travel').click();
  await screenshot(page, '13-workspaces');
  await button(panel, 'Create 2 Bases').click();
  await confirmBaseManagers(page, 2);
  await expect(panel).toContainText('Your workspaces are ready', { timeout: 20000 });
  await screenshot(page, '14-added');
  await button(panel, 'View map').click();
  await button(page, 'First steps').click();
  await expect(panel).toContainText('Meet your team');
  await button(panel, 'Working style').click();
  await expect(panel.getByRole('radio')).toHaveCount(4);
  expect(scans).toEqual([{ hq: expect.any(String), action: 'scan' }]);
  const list = (await (await request.get('/api/workspaces')).json()).workspaces;
  expect(list.filter((ws: any) => ws.name === 'Travel')).toHaveLength(0);
  for (const name of ['Personal Knowledge', 'Software Development']) {
    const matches = list.filter((ws: any) => ws.name === name && ws.shared_data?.interest_base_v1);
    expect(matches[0]?.shared_data.discovery_interest).toBeUndefined();
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      name,
      agent_count: 1,
      open_task_count: 0,
      kind: 'group'
    });
    expect(matches[0].directory_references.map((ref: any) => ref.path)).toEqual([
      join(sandbox!, 'home/Ori Workspaces', matches[0].folder_slug, 'files')
    ]);
  }
  expect(readFileSync(join(sandbox!, 'home/Music/take.rpp'), 'utf8')).toBe('unchanged');
  expect(await draft(page)).toBeNull();
  await button(panel, 'Back').click();
  await expect(panel).toContainText('Meet your team');
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
  await button(panel, 'Working style').click();
  await expect(panel.locator('.first-question')).toHaveText(
    'My to-do list is too long. Where do I start?'
  );
  await expect(panel).not.toContainText(/priority|person or routine/i);
  await screenshot(page, '15-samples');
  const choice = panel.getByRole('radio', { name: /Walk me through it/ });
  await choice.check();
  await screenshot(page, '16-chosen');
  for (const prompt of ['running ten minutes late', 'losing focus', 'to-do list']) {
    await button(panel, 'Try another').click();
    await expect(panel.locator('.first-question')).toContainText(prompt);
    await expect(panel).not.toContainText(/music|song|REAPER/i);
    await expect(choice).toBeChecked();
    await expect(panel.locator('.first-summary')).toContainText('Break the work into small steps');
  }
  await checkAccessibility(page);
  expect(saves).toEqual([]);
  await page.route(
    '**/api/personal-assistant/knowledge/interview/save',
    route => route.fulfill({ status: 503, json: { error: 'Cannot save yet' } }),
    { times: 1 }
  );
  await button(panel, 'Save style').click();
  await expect(panel).toContainText('Cannot save yet');
  await button(panel, 'Save style').click();
  await expect(page.locator('.pv-choices')).toBeVisible();
  expect(saves).toHaveLength(2);
  expect(saves[0]).toEqual(saves[1]);
  expect(saves[1].rows).toEqual([
    {
      row_id: 'communication',
      category: 'how_you_work',
      destination: 'personal_hq',
      text: 'Break the work into small steps I can follow in order.'
    }
  ]);
  expect(JSON.stringify(saves[1])).not.toMatch(/REAPER|song|travel|music|priority|routine/i);
  await screenshot(page, '17-activities');
});
