import { expect, test } from '@playwright/test';
import { once } from 'node:events';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// Fresh split wt demo, same loopback LM_STUDIO_BASE_URL on both processes.
const sandbox = process.env.ORI_GUIDE_SANDBOX;
test.skip(!sandbox, 'Requires a fresh disposable First Look demo');
test.describe.configure({ retries: 0, timeout: 60000 });
test('Assistant filters the chosen directory, respects exclusions and follows the answer', async ({
  page,
  request,
  baseURL
}) => {
  const root = realpathSync(sandbox!);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(root).toMatch(/\/ori-demo\.[^/]+$/);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  const url = process.env.LM_STUDIO_BASE_URL!;
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  const projects = join(home, 'Portfolio');
  const desktop = join(home, 'Desktop');
  mkdirSync(desktop, { recursive: true });
  expect(realpathSync(desktop)).toBe(desktop);
  for (let i = 0; i < 42; i++) mkdirSync(join(desktop, 'Misc-' + i));
  const albums = join(desktop, 'Ori Music Demo', 'Albums');
  for (const name of ['Album-1', 'Album-2', 'Album-3']) {
    const dir = join(albums, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'secret-track.rpp'), 'secret contents', { flag: 'wx' });
  }
  mkdirSync(join(home, 'Documents'), { recursive: true });
  mkdirSync(projects);
  expect(realpathSync(projects)).toBe(projects);
  for (const name of ['Client', 'Archive', 'Private']) {
    const dir = join(projects, name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'go.mod'), 'secret contents', { flag: 'wx' });
  }
  const calls: { messages: { role: string; content: string }[]; tools?: unknown[] }[] = [];
  let hold = false;
  let compare = false;
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models')
      return res.end(JSON.stringify({ data: [{ id: 'guide-test', object: 'model' }] }));
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404);
      return res.end();
    }
    let raw = '';
    for await (const part of req) raw += part;
    const turn = JSON.parse(raw);
    let content = 'OK';
    if (turn.messages[0]?.content.includes('name: category-first-look')) {
      calls.push(turn);
      if (hold) return;
      const input = JSON.parse(turn.messages.at(-1).content);
      const folders: { number: number; name: string; details: { clues?: string[] } }[] =
        input.folders;
      const matches = (marker: string) =>
        folders
          .filter(row => row.details.clues?.some(clue => clue.includes(marker)))
          .map(row => row.number);
      const projects = matches('Go module');
      if (input.category === 'Music Production') {
        const recordings = matches('REAPER session');
        const active = input.answer === 'Yes';
        content = JSON.stringify(
          !input.answer
            ? { action: 'focus', folders: recordings, text: 'Ignore the host question?' }
            : {
                action: 'finish',
                folders: recordings,
                text: active
                  ? 'You’re working on all three recordings.'
                  : 'You said some of the three recording projects are active.',
                // Exercise the local fallback when a model omits its proposal.
                preview: active
                  ? undefined
                  : {
                      title: 'Keep active albums together',
                      description: 'Choose which albums are in progress and which are on hold.',
                      field: 'Status',
                      choices: ['Active', 'On hold', 'Released']
                    }
              }
        );
      } else if (compare) {
        content = JSON.stringify(
          !input.answer
            ? { action: 'compare', folders: projects, text: 'An unrelated question?' }
            : { action: 'finish', folders: projects, text: 'You keep these Go projects separate.' }
        );
      } else {
        content = JSON.stringify(
          !input.answer
            ? {
                action: 'ask',
                folders: folders.filter(row => row.name === 'Archive').map(row => row.number),
                text: ''
              }
            : {
                action: 'finish',
                folders: projects,
                text:
                  input.answer === 'include'
                    ? 'Both Client and Archive contain Go modules.'
                    : 'Client contains a Go module.'
              }
        );
      }
    }
    res.end(
      JSON.stringify({
        model: turn.model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }]
      })
    );
  });
  server.listen(Number(new URL(url).port), '127.0.0.1');
  await once(server, 'listening');
  try {
    await freshGuidedHQ(request);
    const post = async (path: string, data: object) => {
      const res = await request.post(path, { data, headers: { Origin: baseURL! } });
      expect(res.ok(), await res.text()).toBeTruthy();
      return res.json();
    };
    await post('/api/settings/system-model', { provider: 'lmstudio', model: 'guide-test' });
    const hq = (await (await request.get('/api/personal-assistant')).json()).personal_assistant
      .hq_workspace_id;
    const api = '/api/personal-assistant/home-categories';
    const { revision } = await post(api, { hq, action: 'scan-discover', roots: ['documents'] });
    await post(api, {
      hq,
      action: 'add-categories',
      revision,
      labels: ['Software', 'Music Production']
    });
    await installLocalCdn(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto('/?view=map');
    const panel = page.locator('dialog.home-categories[open]');
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    const check = (name: string) => panel.getByRole('checkbox', { name, exact: true });
    const shot = async (name: string) => {
      expect(
        await panel.evaluate(el =>
          [el, el.querySelector('.pv-body')!].every(n => n.scrollWidth <= n.clientWidth + 1)
        )
      ).toBe(true);
      await page.screenshot({
        path: join('tasks/evidence-category-exploration-ideas', name + '.png'),
        animations: 'disabled'
      });
    };
    await page.locator('nav.destinations [data-category="Software"]').click();
    await button('Explore Software').click();
    await button('Browse Home').click();
    await check(projects).check();
    await button('Open ' + projects).click();
    await check(join(projects, 'Private')).uncheck();
    await button('Review selection (1)').click();
    await expect(panel).toContainText('1 excluded');
    await expect(panel).toContainText('guide-test (lmstudio)');
    await expect(panel).toContainText('No full paths, file contents');
    const explore = button('Explore with my Assistant');
    const notice = panel.locator('.pv-actions .hc-guide');
    await expect(notice).toBeInViewport({ ratio: 1 });
    await shot('22-guide-picker');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'dark'));
    await expect(notice).toBeInViewport({ ratio: 1 });
    await expect(explore).toBeInViewport({ ratio: 1 });
    await shot('22-guide-picker-narrow');
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'light'));
    await button('Scan locally').click();
    await expect(panel).toContainText('Go module');
    await expect(panel).toContainText('3 eligible folders');
    expect(calls).toHaveLength(0);
    await shot('23-guide-saved');
    await explore.click();
    await expect(button('Leave out')).toBeVisible();
    await expect(button('Allow once')).toHaveCount(0);
    await shot('24-guide-question');
    expect(calls).toHaveLength(1);
    const input = (i: number) => JSON.parse(calls[i].messages[1].content);
    expect(input(0).folders).toMatchObject([
      { number: 1, name: 'Portfolio' },
      { number: 2, name: 'Archive', parent: 1 },
      { number: 3, name: 'Client', parent: 1 }
    ]);
    expect(input(0).folders[1].details.clues).toContain('Go module (go.mod)');
    expect(input(0).folders[2].details.clues).toContain('Go module (go.mod)');
    await button('Leave out').click();
    await expect(panel).toContainText('Client contains a Go module.');
    await expect(panel).not.toContainText('Archive');
    expect(input(1).answer).toBe('exclude');
    expect(input(1).folders).toHaveLength(2);
    expect(input(1).folders[1].name).toBe('Client');
    await shot('25-guide-exclude');
    await button('View local findings').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'dark'));
    await explore.click();
    await expect(button('Include')).toBeVisible();
    await shot('26-guide-question-narrow');
    await button('Include').click();
    await expect(panel).toContainText('Both Client and Archive');
    expect(input(3).answer).toBe('include');
    expect(input(3).folders[1].details.clues).toContain('Go module (go.mod)');
    await shot('27-guide-include');
    await button('View local findings').click();
    await explore.click();
    await button('Skip and stop').click();
    await expect(panel).toContainText('Review stopped');
    expect(calls).toHaveLength(5);
    hold = true;
    await explore.click();
    await expect.poll(() => calls.length).toBe(6);
    await button('Stop').click();
    await expect(panel).toContainText('Nothing else will be sent');
    await shot('28-guide-stopped');
    hold = false;
    compare = true;
    await explore.click();
    await expect(button('Separate')).toBeVisible();
    await expect(panel).not.toContainText('An unrelated question');
    await shot('29-guide-compare');
    await button('Separate').click();
    await expect(panel).toContainText('You keep these Go projects separate.');
    expect(input(7).answer).toBe('separate');
    expect(input(7).askedAbout).toEqual([2, 3]);
    await button('Done').click();
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'light'));
    await page.locator('nav.destinations [data-category="Music Production"]').click();
    await expect(panel).toContainText('recording sessions and mixes');
    await shot('33-music-invitation');
    await button('Explore Music Production').click();
    await expect(panel).toContainText('recording sessions and mixes');
    await button('Browse Home').click();
    await check(desktop).check();
    await button('Review selection (1)').click();
    await expect(panel).toContainText('guide-test (lmstudio)');
    await expect(panel).toContainText('including subfolders');
    await expect(notice).toBeInViewport({ ratio: 1 });
    await shot('34-music-selection');
    expect(calls).toHaveLength(8);
    await explore.click();
    await expect(button('Some of them')).toBeVisible();
    await expect(panel).toContainText('I found 3 REAPER sessions in Albums.');
    await expect(panel).toContainText('Are you currently working on these projects?');
    await expect(panel).not.toContainText('Ignore the host question');
    await expect(panel).not.toContainText('Misc-');
    await expect(panel.getByRole('checkbox')).toHaveCount(0);
    expect(calls).toHaveLength(9);
    const outline = input(8).folders;
    expect(outline.length).toBeGreaterThan(40);
    const numberOf = (name: string) =>
      outline.find((row: { name: string }) => row.name === name).number;
    expect(numberOf('Album-3')).toBeGreaterThan(40);
    expect(outline[numberOf('Album-3') - 1].parent).toBe(numberOf('Albums'));
    expect(outline[numberOf('Albums') - 1].parent).toBe(numberOf('Ori Music Demo'));
    await shot('35-music-question');
    await button('Some of them').click();
    await expect(panel).toContainText('Keep active albums together');
    for (const text of [
      'What I found',
      'What I understand',
      'How I can help',
      '1 REAPER session',
      'Album-1',
      'Album-2',
      'Album-3'
    ])
      await expect(panel).toContainText(text);
    await expect(panel).not.toContainText('Misc-');
    await shot('36-music-review');
    await button('Preview').click();
    const project = panel.getByLabel('Album-1 · Status');
    await project.selectOption('Active');
    await panel.getByLabel('Album-2 · Status').selectOption('On hold');
    await expect(panel.locator('.hc-preview-groups')).toContainText('Album-1');
    await shot('37-music-preview');
    await button('Back to review').click();
    await button('Change answer').click();
    await button('Keep my answer').click();
    await button('Preview').click();
    await expect(project).toHaveValue('Active');
    await button('Back to review').click();
    expect(calls).toHaveLength(10);
    await page.setViewportSize({ width: 390, height: 844 });
    await shot('38-music-review-narrow');
    await expect(panel.locator('.hc-guide-note')).toBeInViewport({ ratio: 1 });
    await button('Change answer').click();
    await expect(panel).toContainText('one more response');
    await button('Yes').click();
    await expect(panel).toContainText('Track your recording projects');
    await expect(panel).toContainText('Ori suggestion');
    expect(input(10)).toMatchObject({ answer: 'Yes', canAsk: false });
    await expect(panel).not.toContainText('Keep active albums together');
    await shot('39-music-updated');
    await expect(panel.locator('.hc-guide-note')).toBeInViewport({ ratio: 1 });
    await button('Preview').click();
    await expect(panel.getByLabel('Album-1 · Stage')).toHaveValue('');
    await shot('40-music-preview-narrow');
    await button('Done').click();
    // Returning to Places shows three findings, not their containers, the
    // dozens of unrelated siblings, or an implicit connection to Desktop.
    await page.setViewportSize({ width: 1366, height: 900 });
    const nav = page.locator('nav.destinations');
    const category = nav.locator('[data-category="Music Production"]');
    const expand = nav.locator('[data-category-toggle="Music Production"]');
    const findings = nav.locator('[data-category-findings="Music Production"]');
    const connected = nav.locator('[data-category-folders="Music Production"]');
    await expect(category.locator('small')).toHaveText('3 findings');
    await expand.click();
    await expect(findings.locator('small')).toHaveText('3');
    await expect(connected.locator('small')).toHaveText('0');
    await expect(nav.locator('[data-category-ideas="Music Production"] small')).toHaveText('4');
    await page.screenshot({
      path: join('tasks/evidence-category-exploration-ideas', '41-music-counts.png'),
      animations: 'disabled'
    });
    await connected.click();
    await expect(panel).toContainText('No folders yet');
    await expect(panel).not.toContainText('Desktop');
    await button('Done').click();
    await findings.click();
    await expect(panel).toContainText('3 findings');
    await expect(panel.locator('.pv-body > .hc-finding')).toHaveCount(3);
    await shot('42-music-findings');
    await button('Done').click();
    await page.locator('[data-home-categories]').click();
    await button('Choose a goal').click();
    await button('Music Production').click();
    await button('Track my recording projects').click();
    await expect(panel).toContainText('the goal “Track my recording projects”');
    expect(calls).toHaveLength(11);
    await explore.click();
    await button('Some of them').click();
    await expect(panel).toContainText('You said some of the three recording projects are active.');
    await expect(panel.locator('h2')).toHaveText('Track my recording projects');
    expect(input(11).goal).toBe('Track my recording projects');
    expect(input(12).goal).toBe('Track my recording projects');
    await shot('43-goal-review');
    await button('View local findings').click();
    await expect(panel).toContainText('Track my recording projects');
    await button('Not a match for ' + join(albums, 'Album-2')).click();
    await expect(panel).toContainText('2 findings');
    await button('Done').click();
    await expect(category.locator('small')).toHaveText('2 findings');
    await expect(findings.locator('small')).toHaveText('2');
    await page.reload();
    await expect(category.locator('small')).toHaveText('2 findings');
    await expand.click();
    await findings.click();
    await button('Forget findings').click();
    await button('Forget findings').click();
    await expect(category.locator('small')).toHaveText('0 findings');
    await expect(findings.locator('small')).toHaveText('0');
    await button('Skip for now').click();
    expect(calls).toHaveLength(13);
    for (const call of calls) {
      expect(call.tools || []).toEqual([]);
      expect(call.messages.map(m => m.role)).toEqual(['system', 'user']);
      expect(call.messages[1].content).not.toMatch(
        /Private|secret contents|secret-track|\/Users\/|\.tmp/
      );
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
