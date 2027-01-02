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
test('Home Categories discovers editable labels first and matches folders only on a second approval', async ({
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
    const discover = turn.messages?.[0]?.content?.includes('name: categorize-folders');
    const matching = turn.messages?.[0]?.content?.includes('name: match-folders');
    let content = 'OK';
    let finish = 'stop';
    if (discover || matching) {
      calls.push(turn);
      if (mode === 'wait') return;
      const sent = JSON.parse(turn.messages.at(-1).content);
      if (mode === 'limit' && sent.folders.length > 20) finish = 'length';
      const rows = sent.folders.map((name: string, i: number) => ({
        folder: i + 1,
        category:
          name === 'Masters'
            ? (sent.categories?.[0] ?? 'Music')
            : (sent.categories?.at(-1) ?? 'Touring'),
        reason:
          name === 'Masters'
            ? 'Masters often go with releases.'
            : 'The name suggests live performances.'
      }));
      content =
        mode === 'invalid' || calls.length === failAt
          ? 'untrusted provider error'
          : discover
            ? JSON.stringify({
                categories:
                  mode === 'empty'
                    ? []
                    : [
                        { category: 'Touring', reason: 'Several names suggest live performances.' },
                        {
                          category: 'Live shows',
                          reason: 'Concerts and performance dates appear together.'
                        },
                        { category: 'Recording', reason: 'Some names point to studio work.' },
                        { category: 'Archives', reason: 'Some labels suggest stored collections.' }
                      ]
              })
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
      await button('Suggest categories').click();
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
    await button('Scan locally instead').click();
    await expect(panel).toContainText('Local scan · Assistant not used');
    await category('Releases').selectOption('Music');
    await expect(category('Releases')).toHaveValue('Music');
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
    await shot('43-discovery-consent');
    expect(calls).toHaveLength(0);
    await button('Allow once').click();
    await expect(button('Save categories')).toBeEnabled();
    expect(calls).toHaveLength(1);
    expect(calls[0].model).toBe('stand-in-one');
    expect(calls[0].tools || []).toEqual([]);
    expect(calls[0].messages.map(m => m.role)).toEqual(['system', 'user']);
    expect(calls[0].messages[0].content).toContain('name: categorize-folders');
    const sent = JSON.parse(calls[0].messages[1].content);
    expect(sent).toEqual({
      folders: expect.any(Array),
      categories: ['Music'],
      examples: [{ name: 'Releases', category: 'Music' }]
    });
    expect(sent.folders.sort()).toEqual(['Live Shows', 'Masters', 'Tour dates']);
    await expect(panel.locator('.hc-idea')).toHaveCount(4);
    await expect(panel.locator('.hc-suggestion')).toHaveCount(0);
    await expect(button('Apply selected')).toHaveCount(0);
    await shot('44-category-ideas');
    await button('Edit suggestion Touring').click();
    await panel.getByLabel('Category name', { exact: true }).fill('Music');
    await expect(button('Save categories')).toBeDisabled();
    await panel.getByLabel('Category name', { exact: true }).fill('Concerts');
    await button('Done editing').click();
    await button('Edit suggestion Live shows').click();
    await panel.getByLabel('Merge into').selectOption('Concerts');
    await expect(panel.locator('.hc-idea')).toHaveCount(3);
    const ideas = panel.locator('.hc-idea');
    const beforeRemoval = await ideas.allTextContents();
    await button('Edit suggestion Archives').click();
    await button('Remove').click();
    await expect(panel.locator('.hc-idea-undo')).toContainText('Removed Archives.');
    await expect(button('Undo')).toBeFocused();
    await shot('62-undo-suggestion');
    await button('Undo').press('Enter');
    await expect(ideas).toHaveText(beforeRemoval);
    await expect(button('Edit suggestion Archives')).toBeFocused();
    await expect(panel.locator('.hc-idea-undo')).toContainText(
      'Combined Live shows with Concerts.'
    );
    await button('Undo').click();
    await expect(ideas).toHaveCount(4);
    await expect(button('Edit suggestion Concerts')).toBeVisible();
    await expect(button('Undo')).toHaveCount(0);
    await button('Edit suggestion Live shows').click();
    await panel.getByLabel('Merge into').selectOption('Concerts');
    await button('Edit suggestion Archives').click();
    await button('Remove').click();
    await button('Add category').click();
    await panel.getByLabel('Category name', { exact: true }).fill('Design');
    await button('Done editing').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await button('Edit suggestion Recording').click();
    await shot('45-edit-ideas-narrow');
    await button('Done editing').click();
    await button('Save categories').click();
    await expect(panel).toContainText('What would you like help with first?');
    await expect(panel).toContainText('Design');
    await expect(panel).toContainText('Concerts');
    await expect(button('Explore a category')).toHaveCount(0);
    await expect(button('Plan for Away Mode')).toHaveCount(0);
    await expect(panel.locator('h2')).toBeFocused();
    await expect(panel.locator('.hc-portrait .agent-avatar')).toHaveCSS('width', '40px');
    await shot('46-saved-narrow');
    await page.keyboard.press('Tab');
    await expect(button('Concerts')).toBeFocused();
    await expect(button('Design')).toBeVisible();
    await expect(button('Music')).toHaveCount(0);
    expect(calls).toHaveLength(1);
    await button('Skip for now').click();
    const places = page.locator('button.destination-menu');
    const drawer = page.locator('#destinationDrawer');
    await places.click();
    const design = drawer.locator('[data-category="Design"]');
    await expect(design).toBeInViewport();
    await expect(design.locator('small')).toHaveText('0 findings');
    await expect(drawer.locator('[data-category="Archives"]')).toHaveCount(0);
    await page.screenshot({
      path: join('tasks/evidence-home-categories', '58-places-narrow.png'),
      animations: 'disabled'
    });
    await design.click();
    await expect(drawer).toBeHidden();
    await expect(panel.getByRole('heading', { name: 'Design', exact: true })).toBeVisible();
    await expect(panel).toContainText('No folders yet');
    await shot('59-empty-category-narrow');
    // Empty categories offer a local path. Leaving it must not trigger a
    // model request or alter the separate matching and grouping choices.
    await button('Explore Design').click();
    await expect(panel.getByLabel('Category to explore')).toHaveValue('Design');
    await expect(button('Scan locally')).toBeDisabled();
    await shot('65-first-look-narrow');
    await button('Back to categories').click();
    await expect(panel.getByRole('heading', { name: 'Design', exact: true })).toBeVisible();
    expect(calls).toHaveLength(1);
    await button('Suggest folder groups').click();
    await expect(check('Design')).toBeChecked();
    await expect(check('Music')).not.toBeChecked();
    await expect(check('Masters')).not.toBeChecked();
    await expect(button('Allow once')).toBeDisabled();
    await button('Cancel').click();
    await button('Add folders').click();
    for (const name of ['Masters', 'Live Shows']) await check(join(folder, name)).check();
    await shot('61-category-pick-narrow');
    await button('Add 2 folders').click();
    await expect(category('Masters')).toHaveValue('Design');
    await expect(category('Live Shows')).toHaveValue('Design');
    await button('Undo').click();
    await expect(panel).toContainText('No folders yet');
    await button('Done').click();
    expect(calls).toHaveLength(1);
    await page.locator('[data-home-categories]').click();
    await expect(category('Masters')).toHaveValue('');
    await expect(category('Live Shows')).toHaveValue('');
    await expect(category('Releases')).toHaveValue('Music');
    await expect(panel).toContainText('Assistant memory sharing is off');
    await expect(button('Edit Design')).toBeVisible();
    await expect(button('Edit Live shows')).toHaveCount(0);
    await expect(button('Edit Archives')).toHaveCount(0);
    expect(calls).toHaveLength(1);
    await button('Suggest folder groups').click();
    await expect(button('Allow once')).toBeDisabled();
    await check('Masters').check();
    await expect(button('Allow once')).toBeDisabled();
    await check('Music').check();
    await button('Allow once').click();
    await expect(button('Apply selected')).toBeEnabled();
    expect(JSON.parse(calls[1].messages[1].content)).toEqual({
      folders: ['Masters'],
      categories: ['Music']
    });
    await button('Discard').click();
    await expect(category('Masters')).toHaveValue('');
    await button('Undo').click();
    await expect(button('Edit Design')).toHaveCount(0);
    await expect(button('Edit Concerts')).toHaveCount(0);
    await expect(category('Releases')).toHaveValue('Music');
    mode = 'empty';
    await refine();
    await check('Tour dates').check();
    await button('Allow once').click();
    await expect(panel).toContainText('No new categories to save');
    await expect(button('Save categories')).toBeDisabled();
    await button('Discard').click();
    mode = 'invalid';
    await refine();
    await check('Masters').check();
    await button('Allow once').click();
    await expect(panel).toContainText('The suggestions couldn’t be verified');
    await expect(panel).not.toContainText('untrusted provider error');
    await expect(category('Masters')).toHaveValue('');
    mode = 'wait';
    await refine();
    await check('Live Shows').check();
    await button('Allow once').click();
    await expect.poll(() => calls.length).toBe(5);
    await button('Stop').click();
    await expect(category('Live Shows')).toHaveValue('');
    // Exclude generated folders locally and hold back one name by hand.
    await page.setViewportSize({ width: 1366, height: 900 });
    expect(realpathSync(folder)).toBe(folder);
    for (let n = 1; n <= 43; n++) mkdirSync(join(folder, 'Set ' + n));
    for (const name of ['__pycache__', 'node_modules', '__MACOSX']) mkdirSync(join(folder, name));
    let deep = join(folder, 'Set 1');
    for (const part of ['a', 'b', 'c', 'beyond']) {
      deep = join(deep, part);
      mkdirSync(deep);
    }
    // Local sampling can reach its normal depth boundary. All details
    // remain available without blocking category suggestions.
    for (let n = 2; n <= 101; n++) mkdirSync(join(folder, 'Set 1', 'a', 'b', 'c', 'Preset ' + n));
    await button('Choose locations').click();
    await button('Scan locally instead').click();
    await expect(panel).toContainText('Local scan limits · No retry needed');
    await expect(panel).not.toContainText('Partial results');
    await panel.getByText('Local scan limits · No retry needed').click();
    await expect(panel).toContainText('Depth limit');
    await expect(panel.getByText('Show first 100 affected folders')).toBeVisible();
    await expect(panel.locator('.hc-report .hc-full-path').first()).toBeHidden();
    await shot('54-scan-coverage');
    await panel.getByText('Show first 100 affected folders').click();
    await expect(panel.locator('.hc-report .hc-full-path').first()).toBeVisible();
    writeFileSync(join(folder, '.do-not-send.icloud'), 'placeholder', { flag: 'wx' });
    const scanWithAssistant = async () => {
      const requests = calls.length;
      await button('Choose locations').click();
      await expect(panel.locator('.pv-actions .pv-primary')).toHaveText('Scan with Assistant');
      await expect(button('Scan locally instead')).toBeEnabled();
      await expect(button('Scan with Assistant')).toBeEnabled();
      await button('Scan with Assistant').click();
      await expect(panel).toContainText('Discover categories');
      await expect(panel).toContainText('48 selected');
      await expect(check('Albums')).toBeChecked();
      await expect(panel).not.toContainText('__pycache__');
      await expect(panel.getByLabel('Include examples')).not.toBeChecked();
      await expect(panel.getByLabel('Include category names')).not.toBeChecked();
      await check('Private').uncheck();
      await expect(panel).toContainText('47 selected');
      await expect(panel).toContainText('stand-in-one (lmstudio) · 1 request');
      await expect(panel).toContainText('Up to 3 extra requests');
      await expect(button('Allow discovery')).toBeEnabled();
      expect(calls).toHaveLength(requests);
    };
    await scanWithAssistant();
    await expect(panel.locator('.hc-report')).toHaveCount(0);
    await expect(panel).not.toContainText('Partial results');
    await expect(panel).not.toContainText('Depth limit');
    await expect(panel).not.toContainText('do-not-send');
    await expect(panel).not.toContainText('Preset 2');
    await expect(check('Set 1')).toBeChecked();
    await shot('55-shallow-discovery');
    await button('Keep local scan').click();
    await expect(category('Masters')).toHaveValue('');
    expect(calls).toHaveLength(5);
    await scanWithAssistant();
    await button('Allow discovery').click();
    await expect.poll(() => calls.length).toBe(6);
    await expect(panel).toContainText('Request 1 of 1');
    await button('Stop').click();
    await expect(panel).toContainText('Assistant stopped');
    mode = 'limit';
    await scanWithAssistant();
    expect(calls).toHaveLength(6);
    await panel.getByLabel('Automatically split large requests').uncheck();
    await button('Allow once').click();
    await expect(panel).toContainText('The request was too long or timed out');
    expect(calls).toHaveLength(7);
    await scanWithAssistant();
    failAt = 10;
    await button('Allow discovery').click();
    await expect(panel).toContainText('20 of 47 names reviewed');
    await expect(panel).toContainText(
      'Request 3 failed. You can still review the 4 earlier suggestions.'
    );
    await expect(panel.locator('.hc-idea')).toHaveCount(4);
    expect(calls).toHaveLength(10);
    await shot('49-interrupted-ideas');
    await button('Discard').click();
    await expect(category('Masters')).toHaveValue('');
    await scanWithAssistant();
    await button('Allow discovery').click();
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
    // Repeated category names from all three retries collapse into four ideas.
    await expect(panel.locator('.hc-idea')).toHaveCount(4);
    await button('Discard').click();
    mode = 'suggest';
    await page.setViewportSize({ width: 390, height: 844 });
    await scanWithAssistant();
    await button('Allow discovery').click();
    await expect(panel).toContainText('Assistant reviewed 47 folder names in 1 request');
    expect(calls).toHaveLength(15);
    expect(JSON.parse(calls[14].messages[1].content)).toEqual({ folders: sentNames });
    await shot('50-ideas-narrow');
    // Draft undo stays in this review, including when the final idea is removed.
    const originalIdeas = await ideas.allTextContents();
    for (const name of ['Recording', 'Touring', 'Archives', 'Live shows']) {
      await button('Edit suggestion ' + name).click();
      await button('Remove').click();
      await expect(button('Undo')).toBeInViewport();
    }
    await expect(ideas).toHaveCount(0);
    await expect(button('Save categories')).toBeDisabled();
    await shot('63-undo-last-suggestion-narrow');
    for (let i = 0; i < originalIdeas.length; i++) await button('Undo').click();
    await expect(ideas).toHaveText(originalIdeas);
    await expect(button('Undo')).toHaveCount(0);
    await button('Edit suggestion Recording').click();
    await panel.getByLabel('Category name', { exact: true }).clear();
    await button('Done editing').click();
    await expect(panel.locator('.hc-idea-undo')).toContainText('Removed Recording.');
    await button('Undo').click();
    await expect(ideas).toHaveText(originalIdeas);
    await expect(button('Save categories')).toBeEnabled();
    await expect(page.locator('nav.destinations [data-category="Recording"]')).toHaveCount(0);
    expect(calls).toHaveLength(15);
    await shot('64-restored-suggestions-narrow');
    await button('Save categories').click();
    await expect(panel).toContainText('What would you like help with first?');
    expect(calls).toHaveLength(15);
    await page.setViewportSize({ width: 1366, height: 900 });
    await button('Manage categories').click();
    await button('Suggest folder groups').click();
    await expect(check('Music')).not.toBeChecked();
    await expect(check('Private')).not.toBeChecked();
    await expect(check('Touring')).toBeChecked();
    await expect(panel).toContainText('47 selected');
    await check('Archives').uncheck();
    await check('Live shows').uncheck();
    await shot('51-match-consent');
    expect(calls).toHaveLength(15);
    await button('Allow matching').click();
    await expect(panel).toContainText('Review matches');
    expect(calls).toHaveLength(16);
    expect(calls[15].messages[0].content).toContain('name: match-folders');
    expect(JSON.parse(calls[15].messages[1].content)).toEqual({
      folders: sentNames,
      categories: ['Recording', 'Touring']
    });
    await expect(panel).toContainText('Already grouped · 1');
    await expect(panel).toContainText('Still ungrouped · 1');
    await expect(panel.locator('.hc-suggestion')).toHaveCount(47);
    const proposed = (name: string) =>
      panel.getByLabel('Suggested category for ' + join(folder, name));
    await expect(proposed('Masters')).toHaveValue('Recording');
    await proposed('Live Shows').selectOption('Recording');
    await check(join(folder, 'Tour dates')).uncheck();
    await shot('52-optional-matches');
    await page.setViewportSize({ width: 390, height: 844 });
    const masterPath = join(folder, 'Masters');
    const details = panel.getByLabel('Full path for ' + masterPath);
    await expect(panel.getByText(masterPath, { exact: true })).toBeHidden();
    await details.click();
    await expect(panel.getByText(masterPath, { exact: true })).toBeVisible();
    await details.click();
    await shot('53-matches-narrow');
    await button('Apply selected').click();
    await expect(category('Masters')).toHaveValue('Recording');
    await expect(category('Live Shows')).toHaveValue('Recording');
    await expect(category('Tour dates')).toHaveValue('');
    await expect(category('Private')).toHaveValue('');
    await expect(category('Set 43')).toHaveValue('Touring');
    await expect(panel).toContainText('Assistant memory sharing is off');
    await button('Done').click();
    await places.click();
    await drawer.locator('[data-category="Touring"]').click();
    await expect(category('Set 43')).toHaveValue('Touring');
    await expect(category('Masters')).toHaveCount(0);
    await button('Done').click();
    await page.locator('[data-home-categories]').click();
    await expect(panel).toContainText('Last Assistant review · 46 applied');
    await expect(panel.locator('.hc-report')).toHaveCount(0);
    await button('Undo').click();
    await expect(category('Masters')).toHaveValue('');
    await expect(category('Set 43')).toHaveValue('');
    await expect(category('Releases')).toHaveValue('Music');
    await expect(button('Edit Touring')).toBeVisible();
    await button('Undo').click();
    await expect(button('Edit Touring')).toHaveCount(0);
    expect(calls).toHaveLength(16);
    await button('Done').click();
    await expect(panel).toHaveCount(0);
    await places.click();
    await expect(drawer.locator('[data-category="Touring"]')).toHaveCount(0);
    await expect(drawer.locator('[data-category="Music"]')).toBeVisible();
    await drawer.getByRole('button', { name: 'Close' }).click();
    expect(await workspaces()).toEqual(before);
    for (const name of names)
      expect(readFileSync(join(folder, name, 'untouched.txt'), 'utf8')).toBe('private file data');
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, 'close');
  }
});
