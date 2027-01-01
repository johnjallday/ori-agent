import { expect, test } from '@playwright/test';
import { once } from 'node:events';
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// Run in a fresh split demo with LM_STUDIO_BASE_URL=http://127.0.0.1:<port>/v1
// on both processes. Only the provider is a stand-in.
const sandbox = process.env.ORI_REFINE_SANDBOX;
test.skip(!sandbox, 'Requires a disposable Categories demo');
test.describe.configure({ retries: 0, timeout: 50000 });
test('Home Categories reviews one approval across batches, then lets the person edit and undo', async ({
  page,
  request,
  baseURL
}) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(root).toMatch(/\/ori-(?:demo|e2e)\.[^/]+$/);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  const url = process.env.LM_STUDIO_BASE_URL!;
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  const folder = join(home, 'Documents');
  if (!lstatSync(folder, { throwIfNoEntry: false })) mkdirSync(folder);
  expect(realpathSync(folder)).toBe(folder);
  const names = ['Albums', 'Releases', 'Masters', 'Live Shows', 'Tour dates', 'Private'];
  for (const name of names) {
    const path = join(folder, name);
    mkdirSync(path);
    writeFileSync(join(path, 'untouched.txt'), 'private file data', { flag: 'wx' });
  }

  const calls: {
    model: string;
    tools?: unknown[];
    messages: { role: string; content: string }[];
  }[] = [];
  let mode = 'suggest';
  let failAt = 0;
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models')
      return res.end(JSON.stringify({ data: [{ id: 'stand-in-one', object: 'model' }] }));
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404);
      res.end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const turn = JSON.parse(body);
    const skill = turn.messages?.[0]?.content?.includes('name: categorize-folders');
    let content = 'OK';
    let finish = 'stop';
    if (skill) {
      calls.push(turn);
      if (mode === 'wait') return;
      const sent = JSON.parse(turn.messages.at(-1).content);
      if (mode === 'limit' && sent.folders.length > 20) finish = 'length';
      const rows = sent.folders.map((name: string, i: number) => ({
        folder: i + 1,
        category: name === 'Masters' ? 'Music' : 'Touring',
        reason:
          name === 'Masters'
            ? 'Masters often go with releases.'
            : 'The name suggests live performances.'
      }));
      content =
        mode === 'invalid' || calls.length === failAt
          ? 'untrusted provider error'
          : JSON.stringify({ suggestions: mode === 'empty' ? [] : rows });
    }
    res.end(
      JSON.stringify({
        model: turn.model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }]
      })
    );
  });
  server.listen(Number(new URL(url).port), '127.0.0.1');
  await once(server, 'listening');
  try {
    await freshGuidedHQ(request);
    const configured = await request.post('/api/settings/system-model', {
      data: { provider: 'lmstudio', model: 'stand-in-one' }
    });
    expect(configured.ok(), await configured.text()).toBeTruthy();
    const workspaces = async () =>
      (await (await request.get('/api/workspaces')).json()).workspaces
        .map((w: { id: string }) => w.id)
        .sort();
    const before = await workspaces();
    await installLocalCdn(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto('/?view=map');
    const panel = page.locator('dialog.home-categories[open]');
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    const check = (name: string) => panel.getByRole('checkbox', { name, exact: true });
    const category = (name: string) =>
      panel.getByRole('combobox', { name: new RegExp('/' + name + '$') });
    const refine = async () => {
      await button('Refine with Assistant').click();
      await expect(button('Allow once')).toBeDisabled();
    };
    const shot = async (name: string) => {
      expect(
        await panel.evaluate(el =>
          [el, el.querySelector('.pv-body')!].some(n => n.scrollWidth > n.clientWidth + 1)
        ),
        name
      ).toBe(false);
      await page.screenshot({
        path: join('tasks/evidence-home-categories', name + '.png'),
        animations: 'disabled'
      });
    };
    await page.locator('[data-home-categories]').click();
    await expect(panel.locator('.hc-home .hc-full-path')).toHaveText(home);
    await expect(panel).toContainText('No other available folders in Home.');
    await expect(check('Documents')).toBeChecked();
    for (const name of ['Desktop', 'Downloads', 'Music']) await check(name).uncheck();
    await expect(button('Scan with Assistant')).toBeEnabled();
    await button('Scan once').click();
    await expect(panel).toContainText('Local scan · Assistant not used');
    await category('Releases').selectOption('Music');
    await expect(category('Releases')).toHaveValue('Music');
    await shot('21-refine-entry');
    await refine();
    await expect(panel).toContainText('stand-in-one (lmstudio)');
    await expect(panel.locator('input:checked')).toHaveCount(0);
    await check('Masters').check();
    await button('Cancel').click();
    expect(calls).toHaveLength(0);
    await refine();
    for (const name of ['Masters', 'Live Shows', 'Tour dates']) await check(name).check();
    await panel.getByLabel('Include category names').check();
    await panel.getByLabel('Include examples').check();
    await shot('22-refine-permission');
    expect(calls).toHaveLength(0);
    await button('Allow once').click();
    await expect(button('Apply selected')).toBeEnabled();
    expect(calls).toHaveLength(1);
    expect(calls[0].model).toBe('stand-in-one');
    expect(calls[0].tools || []).toEqual([]);
    expect(calls[0].messages.map(m => m.role)).toEqual(['system', 'user']);
    const sent = JSON.parse(calls[0].messages[1].content);
    expect(sent).toEqual({
      folders: expect.any(Array),
      categories: ['Music'],
      examples: [{ name: 'Releases', category: 'Music' }]
    });
    expect(sent.folders.sort()).toEqual(['Live Shows', 'Masters', 'Tour dates']);
    const proposed = (name: string) =>
      panel.getByLabel('Suggested category for ' + join(folder, name));
    await expect(proposed('Masters')).toHaveValue('Music');
    await proposed('Live Shows').fill('Not/a/path');
    await expect(button('Apply selected')).toBeDisabled();
    await proposed('Live Shows').fill('Concerts');
    await check(join(folder, 'Tour dates')).uncheck();
    await shot('23-refine-suggestions');
    await page.setViewportSize({ width: 390, height: 844 });
    const masterPath = join(folder, 'Masters');
    const details = panel.getByLabel('Full path for ' + masterPath);
    await expect(panel.getByText(masterPath, { exact: true })).toBeHidden();
    await details.click();
    await expect(panel.getByText(masterPath, { exact: true })).toBeVisible();
    await details.click();
    await shot('24-refine-suggestions-narrow');
    await button('Apply selected').click();
    await expect(category('Masters')).toHaveValue('Music');
    await expect(category('Live Shows')).toHaveValue('Concerts');
    await expect(category('Tour dates')).toHaveValue('');
    await expect(panel).toContainText('Assistant memory sharing is off');
    await refine();
    await expect(panel).toContainText('Live Shows → Concerts');
    await expect(panel.locator('input:checked')).toHaveCount(0);
    await shot('25-refine-examples-narrow');
    await button('Cancel').click();
    await button('Undo').click();
    await expect(category('Masters')).toHaveValue('');
    await expect(category('Live Shows')).toHaveValue('');
    await expect(category('Releases')).toHaveValue('Music');
    await expect(panel).not.toContainText('Concerts');
    await refine();
    await check('Masters').check();
    await button('Allow once').click();
    await button('Discard').click();
    await expect(category('Masters')).toHaveValue('');
    expect(JSON.parse(calls[1].messages[1].content)).toEqual({ folders: ['Masters'] });
    mode = 'empty';
    await refine();
    await check('Tour dates').check();
    await button('Allow once').click();
    await expect(panel).toContainText('No clear matches');
    await shot('26-refine-empty');
    await button('Back to categories').click();
    mode = 'invalid';
    await refine();
    await check('Masters').check();
    await button('Allow once').click();
    await expect(panel).toContainText('The suggestions couldn’t be verified');
    await expect(panel).not.toContainText('untrusted provider error');
    await expect(category('Masters')).toHaveValue('');
    await shot('28-refine-invalid');
    mode = 'wait';
    await refine();
    await check('Live Shows').check();
    await button('Allow once').click();
    await expect.poll(() => calls.length).toBe(5);
    await shot('27-refine-stop');
    await button('Stop').click();
    await expect(category('Live Shows')).toHaveValue('');
    // Exclude generated folders locally and hold back one name by hand.
    await page.setViewportSize({ width: 1366, height: 900 });
    expect(realpathSync(folder)).toBe(folder);
    for (let n = 1; n <= 44; n++) mkdirSync(join(folder, 'Set ' + n));
    for (const name of ['__pycache__', 'node_modules', '__MACOSX']) mkdirSync(join(folder, name));
    let deep = join(folder, 'Set 1');
    for (const part of ['a', 'b', 'c', 'beyond']) {
      deep = join(deep, part);
      mkdirSync(deep);
    }
    writeFileSync(join(folder, '.do-not-send.icloud'), 'placeholder', { flag: 'wx' });
    const scanWithAssistant = async () => {
      await button('Choose locations').click();
      await expect(button('Scan with Assistant')).toBeEnabled();
      await button('Scan with Assistant').click();
      await expect(panel).toContainText('Review names to send');
      await expect(panel).toContainText('48 selected');
      await expect(panel).not.toContainText('__pycache__');
      await expect(panel.getByLabel('Include examples')).not.toBeChecked();
      await expect(panel.getByLabel('Include category names')).not.toBeChecked();
      await check('Private').uncheck();
      await expect(panel).toContainText('47 selected');
      await expect(panel).toContainText('stand-in-one (lmstudio) · 1 request');
      await expect(panel).toContainText('Up to 3 extra requests');
      await expect(button('Allow with retries')).toBeEnabled();
    };
    await scanWithAssistant();
    await shot('38-one-request');
    await panel.locator('.hc-report summary').click();
    await expect(panel).toContainText('Depth limit');
    await expect(panel).toContainText('Cloud-only items');
    await expect(panel).toContainText(deep);
    await expect(panel).not.toContainText('do-not-send');
    await shot('34-scan-details');
    await button('Keep local results').click();
    await expect(category('Masters')).toHaveValue('');
    expect(calls).toHaveLength(5);
    await scanWithAssistant();
    await button('Allow with retries').click();
    await expect.poll(() => calls.length).toBe(6);
    await expect(panel).toContainText('Request 1 of 1');
    await button('Stop').click();
    await expect(panel).toContainText('Assistant stopped');
    mode = 'limit';
    await scanWithAssistant();
    expect(calls).toHaveLength(6);
    await panel.getByLabel('Retry smaller groups').uncheck();
    await button('Allow once').click();
    await expect(panel).toContainText('The request was too long or timed out');
    expect(calls).toHaveLength(7);
    await scanWithAssistant();
    failAt = 10;
    await button('Allow with retries').click();
    await expect(panel).toContainText('20 of 47 names reviewed');
    await expect(panel).toContainText(
      'Request 3 failed. You can still review the 20 earlier suggestions.'
    );
    await expect(panel.locator('.hc-suggestion')).toHaveCount(20);
    expect(calls).toHaveLength(10);
    await shot('39-interrupted-retry');
    await button('Discard').click();
    await expect(category('Masters')).toHaveValue('');
    await scanWithAssistant();
    await button('Allow with retries').click();
    await expect(panel).toContainText('47 folder names in 4 requests including 3 smaller retries');
    const payloads = calls.slice(10).map(call => JSON.parse(call.messages[1].content));
    expect(payloads.map(data => data.folders.length)).toEqual([47, 20, 20, 7]);
    for (const data of payloads) expect(Object.keys(data)).toEqual(['folders']);
    const sentNames = payloads.slice(1).flatMap(data => data.folders);
    expect(sentNames).toEqual(payloads[0].folders);
    expect(new Set(sentNames).size).toBe(47);
    expect(sentNames).not.toContain('__pycache__');
    expect(sentNames).not.toContain('Private');
    expect(sentNames).not.toContain('Releases');
    await expect(panel.locator('.hc-suggestion')).toHaveCount(47);
    await shot('40-smaller-retries');
    await button('Discard').click();
    mode = 'suggest';
    await page.setViewportSize({ width: 390, height: 844 });
    await scanWithAssistant();
    await shot('41-one-request-narrow');
    await button('Allow with retries').click();
    await expect(panel).toContainText('Assistant reviewed 47 folder names in 1 request');
    expect(calls).toHaveLength(15);
    expect(JSON.parse(calls[14].messages[1].content)).toEqual({ folders: sentNames });
    await expect(panel).toContainText('Already grouped · 2');
    await expect(panel).toContainText('Still ungrouped · 1');
    await expect(panel.locator('.hc-suggestion')).toHaveCount(47);
    await shot('42-review-narrow');
    await button('Apply selected').click();
    await expect(category('Masters')).toHaveValue('Music');
    await expect(category('Private')).toHaveValue('');
    await expect(category('Set 44')).toHaveValue('Touring');
    await expect(panel).toContainText('Assistant memory sharing is off');
    await button('Done').click();
    await page.locator('[data-home-categories]').click();
    await expect(panel).toContainText('Last Assistant review · 47 applied');
    await expect(panel).toContainText('Depth limit');
    await button('Undo').click();
    await expect(category('Masters')).toHaveValue('');
    await expect(category('Set 44')).toHaveValue('');
    await expect(category('Releases')).toHaveValue('Music');
    await expect(panel).not.toContainText('47 applied');
    expect(calls).toHaveLength(15);
    await button('Done').click();
    await expect(panel).toHaveCount(0);
    expect(await workspaces()).toEqual(before);
    for (const name of names)
      expect(readFileSync(join(folder, name, 'untouched.txt'), 'utf8')).toBe('private file data');
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
});
