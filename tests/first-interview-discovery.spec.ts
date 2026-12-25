import { expect, test, type Page, type Locator } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// One fresh ORI_DEMO_SPLIT_PROFILE=1 wt demo. Never seed a normal home.
const sandbox = process.env.ORI_FIRST_INTERVIEW_SANDBOX;
const evidence = 'tasks/evidence-first-interview-discovery';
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
  await expect(discover(page)).toBeVisible();
  expect(scans).toEqual([]);
});

test('manual answers resume, skip clears the draft and folder setup stays optional', async ({
  page
}) => {
  const calls: string[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/everyday-folders')) calls.push(r.postDataJSON().action);
    if (r.url().endsWith('/interview/save')) calls.push('save');
  });
  const form = page.locator(wizard);
  await checkAccessibility(page);
  await screenshot(page, '01-welcome');
  await button(step(page), 'I’ll tell you').press('Enter');
  await button(form, 'Back').click();
  await discover(page).waitFor();
  await button(step(page), 'I’ll tell you').press('Enter');
  await form.locator('textarea').fill('Write a field guide');
  await button(form, 'Next').click();
  await expect(form.locator('#interview-answer-communication')).toBeVisible();
  await screenshot(page, '02-working-style');
  await form.getByRole('button', { name: 'Close', exact: true }).click();
  await button(page, 'First steps').click();
  await button(form, 'Back').click();
  await expect(form.locator('textarea')).toHaveValue('Write a field guide');
  await screenshot(page, '03-manual');
  await button(form, 'Skip interview').click();
  await expect(page.locator('.pv-choices button')).toHaveCount(7);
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
  await started;
  await screenshot(page, '04-scanning');
  await button(panel, 'Stop').click();
  release!();
  await page.unroute(endpoint);
  await expect(discover(page)).toBeVisible();
  await page.route(endpoint, route => route.fulfill({ status: 403 }), { times: 1 });
  await discover(page).click();
  await expect(panel).toContainText('couldn’t finish');
  await screenshot(page, '05-unavailable');
  await button(panel, 'Back').click();
  await page.route(endpoint, route => route.fulfill({ json: { scan: {} } }), { times: 1 });
  await discover(page).click();
  await expect(panel).toContainText('didn’t find');
  await screenshot(page, '06-no-results');
  await button(panel, 'I’ll tell you').click();
  await expect(page.locator('#interview-answer-priority')).toHaveValue('');
  expect(await draft(page)).toBeNull();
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

test('old projects lead to another question, with no creation or saved interest', async ({
  page,
  request
}) => {
  const panel = step(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await screenshot(page, '07-mobile-welcome');
  await discover(page).click();
  await expect(panel).toContainText('Are you making music', { timeout: 20000 });
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await checkAccessibility(page);
  await screenshot(page, '08-mobile-music');
  await button(panel, 'Not right now').click();
  await expect(panel).toContainText('working on software');
  await screenshot(page, '09-next-question');
  await button(panel, 'Yes, I am').click();
  await expect(button(panel, 'Review workspace')).toBeEnabled();
  await screenshot(page, '10-mobile-preview');
  await button(panel, 'Back').click();
  expect(await draft(page)).toBeNull();
  await button(panel, 'Yes, I am').click();
  await button(panel, 'Continue interview').click();
  const form = page.locator(wizard);
  await button(form, 'Skip').click();
  await button(form, 'Skip').click();
  await expect(form).toContainText('I’m working on software.');
  await screenshot(page, '11-mobile-review');
  await button(form, 'Finish without saving').click();
  await expect(page.locator('.pv-choices')).toBeVisible();
  expect(await draft(page)).toBeNull();
  const list = (await (await request.get('/api/workspaces')).json()).workspaces;
  expect(list.some((ws: any) => ws.shared_data?.discovery_interest)).toBe(false);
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
  await button(panel, 'Close').click();
  await interrupted;
  await button(page, 'First steps').click();
  await discover(page).click();
  await button(panel, 'Yes, I am').click({ timeout: 20000 });
  // A blocked session write must not restart discovery after cancellation.
  await page.evaluate(key => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, value) {
      if (k === key) throw new Error('Storage blocked');
      original.call(this, k, value);
    };
  }, draftKey);
  await button(panel, 'Review workspace').click();
  await button(page.locator('#nameWorkspaceModal'), 'Cancel').click();
  await expect(page.locator('#interview-answer-communication')).toBeVisible();
  await button(page.locator(wizard), 'Skip interview').click();
  await expect(page.locator('.pv-choices button')).toHaveCount(7);
  expect(await draft(page)).toBeNull();
});

test('a real scan, empty Music Production workspace and separately reviewed answer', async ({
  page,
  request
}) => {
  const panel = step(page);
  const form = page.locator(wizard);
  const requests: any[] = [],
    saves: any[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/everyday-folders') && req.method() === 'POST')
      requests.push(req.postDataJSON());
    if (req.url().endsWith('/interview/save')) saves.push(req.postDataJSON());
  });
  await discover(page).press('Enter');
  await expect(panel).toContainText('I found 2 REAPER projects.', { timeout: 20000 });
  await expect(panel).not.toContainText('Private mixes');
  await screenshot(page, '12-music');
  expect(await draft(page)).toBeNull();
  await button(panel, 'Yes, I am').press('Enter');
  await expect(button(panel, 'Review workspace')).toBeEnabled();
  await expect(panel).toContainText('Set up Music Production?');
  await expect(panel.locator('input')).toHaveCount(0);
  await screenshot(page, '13-preview');
  await button(panel, 'Review workspace').click();
  const creator = page.locator('#nameWorkspaceModal');
  await expect(creator.locator('#newWorkspaceName')).toHaveValue('Music Production');
  await expect(creator.locator('[data-creation-material]')).toBeHidden();
  await expect(creator.locator('#newWorkspaceMission')).toBeHidden();
  await expect(button(creator, 'Meet a manager')).toBeVisible();
  await screenshot(page, '14-creator');
  await button(creator, 'Create solo').click();
  const ready = page.locator('.journey-sheet');
  await expect(ready).toContainText('Music Production is ready', { timeout: 20000 });
  await screenshot(page, '15-ready');
  await button(ready, 'Continue interview').click();
  await expect(form.locator('#interview-answer-communication')).toBeVisible();
  const savedDraft = await draft(page);
  expect(savedDraft.answers[0].text).toBe('I’m making music.');
  expect(JSON.stringify(savedDraft)).not.toMatch(/Private mixes|REAPER|\.rpp|token|folder/i);
  expect(requests.filter(r => r.action === 'scan')).toEqual([
    { hq: savedDraft.hq, action: 'scan' }
  ]);
  expect(requests.some(r => r.action === 'setup')).toBe(false);
  const list = (await (await request.get('/api/workspaces')).json()).workspaces;
  const music = list.filter((ws: any) => ws.shared_data?.discovery_interest === 'audio');
  expect(music).toHaveLength(1);
  expect(music[0]).toMatchObject({
    name: 'Music Production',
    agent_count: 0,
    open_task_count: 0,
    shape: 'managed'
  });
  expect(music[0].directory_references.map((ref: any) => ref.path)).toEqual([
    join(sandbox!, 'home/Ori Workspaces', music[0].folder_slug)
  ]);
  expect(readFileSync(join(sandbox!, 'home/Music/take.rpp'), 'utf8')).toBe('unchanged');
  await button(form, 'Skip').click();
  await button(form, 'Skip').click();
  await expect(form).toContainText('I’m making music.');
  await button(form, 'Edit Priority').click();
  await form.locator('textarea').fill('I produce music on weekends.');
  await button(form, 'Next').click();
  await button(form, 'Next').click();
  await button(form, 'Next').click();
  await expect(form).toContainText('I produce music on weekends.');
  await screenshot(page, '16-review');
  expect(saves).toEqual([]);
  await button(form, 'Save 1 fact').click();
  await expect(form).toContainText('Saved 1 fact.');
  expect(saves).toHaveLength(1);
  expect(saves[0].rows).toEqual([
    {
      row_id: 'priority',
      destination: 'personal_hq',
      category: 'projects',
      text: 'I produce music on weekends.'
    }
  ]);
  await button(form, 'Done').click();
  await expect(page.locator('.pv-choices')).toBeVisible();
  await screenshot(page, '17-activities');
});
