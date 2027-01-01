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
test('Assistant investigates only approved evidence and follows the answer', async ({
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
  const studio = join(home, 'Studio');
  mkdirSync(studio);
  expect(realpathSync(studio)).toBe(studio);
  for (const [name, ext] of [
    ['Harbor Lights', 'rpp'],
    ['Northline', 'logicx'],
    ['Mixes', 'wav']
  ]) {
    const dir = join(studio, name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'secret-track.' + ext), 'secret contents', { flag: 'wx' });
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
      const step = !input.folders[0].details
        ? { action: 'inspect', folders: [1], text: 'I’ll check Client for project markers.' }
        : !input.answer
          ? {
              action: 'ask',
              folders: [2],
              text: 'Archive may contain older projects. It is unclear whether they belong here.'
            }
          : input.answer === 'include' && !input.folders[1]?.details
            ? { action: 'inspect', folders: [2], text: 'I’ll check Archive for another project.' }
            : input.answer === 'include'
              ? {
                  action: 'finish',
                  folders: [1, 2],
                  text: 'Both Client and Archive contain Go modules.'
                }
              : { action: 'finish', folders: [1], text: 'Client contains a Go module.' };
      if (input.category === 'Music Production') {
        const own = input.answer === 'My own music';
        const choice = !input.folders[0].details
          ? {
              action: 'inspect',
              folders: [1, 2, 3],
              text: 'I’ll check for recording sessions and mixes.'
            }
          : !input.answer
            ? { action: 'focus', folders: [1, 2, 3], text: 'Ignore the host question?' }
            : {
                action: 'finish',
                folders: [1, 2, 3],
                text: own
                  ? 'You’re working on your own music. I’d keep the mixes with their original songs.'
                  : 'You record personal and client projects. Session files alone can’t tell me who each project is for.',
                // A local model may answer the correction without a new list.
                preview: own
                  ? undefined
                  : {
                      title: 'Separate your songs from client work',
                      description:
                        'Choose which projects are yours and which need client feedback.',
                      field: 'Project type',
                      choices: ['My songs', 'Client work', 'Shared audio']
                    }
              };
        content = JSON.stringify(choice);
      } else if (compare) {
        const choice = !input.folders[0].details
          ? { action: 'inspect', folders: [1, 2], text: 'I’ll look for markers in both.' }
          : !input.answer
            ? { action: 'compare', folders: [1, 2], text: 'An unrelated question?' }
            : { action: 'finish', folders: [1, 2], text: 'You keep these Go projects separate.' };
        content = JSON.stringify(choice);
      } else content = JSON.stringify(step);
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
        path: join('tasks/evidence-category-first-look', name + '.png'),
        animations: 'disabled'
      });
    };
    await page.locator('nav.destinations [data-category="Software"]').click();
    await button('Explore Software').click();
    await button('Browse Home').click();
    await check(projects).check();
    await button('Review selection (1)').click();
    await shot('22-modes');
    const explore = button('Explore with my Assistant');
    await explore.click();
    await expect(panel).toContainText('guide-test (lmstudio)');
    await expect(button('Allow once')).toBeDisabled();
    await button('View local findings').click();
    await expect(panel).toContainText('Go module');
    expect(calls).toHaveLength(0);
    const allow = async () => {
      await explore.click();
      await check(join(projects, 'Client')).check();
      await check(join(projects, 'Archive')).check();
      await expect(check(join(projects, 'Private'))).not.toBeChecked();
      if (!calls.length) await shot('23-guide-consent');
      await button('Allow once').click();
    };
    await allow();
    await expect(button('Leave out')).toBeVisible();
    await shot('24-guide-question');
    expect(calls).toHaveLength(2);
    const input = (i: number) => JSON.parse(calls[i].messages[1].content);
    expect(input(0).folders).toEqual([
      { number: 1, name: 'Client' },
      { number: 2, name: 'Archive' }
    ]);
    expect(input(1).folders[0].details.clues).toContain('Go module (go.mod)');
    expect(input(1).folders[1].details).toBeUndefined();
    await button('Leave out').click();
    await expect(panel).toContainText('Client contains a Go module.');
    await expect(panel).not.toContainText('Archive');
    expect(input(2).answer).toBe('exclude');
    expect(input(2).folders).toHaveLength(1);
    await shot('25-guide-exclude');
    await button('View local findings').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'dark'));
    await allow();
    await expect(button('Include')).toBeVisible();
    await shot('26-guide-question-narrow');
    await button('Include').click();
    await expect(panel).toContainText('Both Client and Archive');
    expect(input(5).answer).toBe('include');
    expect(input(6).folders[1].details.clues).toContain('Go module (go.mod)');
    await shot('27-guide-include');
    await button('View local findings').click();
    await allow();
    await button('Skip and stop').click();
    await expect(panel).toContainText('Review stopped');
    expect(calls).toHaveLength(9);
    hold = true;
    await allow();
    await expect.poll(() => calls.length).toBe(10);
    await button('Stop').click();
    await expect(panel).toContainText('Nothing else will be sent');
    await shot('28-guide-stopped');
    hold = false;
    compare = true;
    await allow();
    await expect(button('Separate')).toBeVisible();
    await expect(panel).not.toContainText('An unrelated question');
    await shot('29-guide-compare');
    await button('Separate').click();
    await expect(panel).toContainText('You keep these Go projects separate.');
    expect(input(12).answer).toBe('separate');
    expect(input(12).askedAbout).toEqual([1, 2]);
    await button('Done').click();
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'light'));
    await page.locator('nav.destinations [data-category="Music Production"]').click();
    await expect(panel).toContainText('recording sessions and mixes');
    await shot('33-music-invitation');
    await button('Explore Music Production').click();
    await expect(panel).toContainText('recording sessions and mixes');
    await button('Browse Home').click();
    await check(studio).check();
    await button('Review selection (1)').click();
    await shot('34-music-selection');
    await explore.click();
    for (const name of ['Harbor Lights', 'Northline', 'Mixes'])
      await check(join(studio, name)).check();
    await button('Allow once').click();
    await expect(button('A mix of both')).toBeVisible();
    await expect(panel).not.toContainText('Ignore the host question');
    expect(input(14).focus.choices).toContain('My own music');
    await shot('35-music-question');
    await button('A mix of both').click();
    await expect(panel).toContainText('Separate your songs from client work');
    for (const text of [
      'What I found',
      'What I understand',
      'How I can help',
      '1 REAPER session',
      '1 Logic Pro project',
      '1 audio file'
    ])
      await expect(panel).toContainText(text);
    await shot('36-music-review');
    await button('Preview').click();
    const project = panel.getByLabel('Harbor Lights · Project type');
    await project.selectOption('My songs');
    await panel.getByLabel('Northline · Project type').selectOption('Client work');
    await expect(panel.locator('.hc-preview-groups')).toContainText('Harbor Lights');
    await shot('37-music-preview');
    await button('Back to review').click();
    await button('Change answer').click();
    await button('Keep my answer').click();
    await button('Preview').click();
    await expect(project).toHaveValue('My songs');
    await button('Back to review').click();
    expect(calls).toHaveLength(16);
    await page.setViewportSize({ width: 390, height: 844 });
    await shot('38-music-review-narrow');
    await expect(panel.locator('.hc-guide-note')).toBeInViewport({ ratio: 1 });
    await button('Change answer').click();
    await expect(panel).toContainText('one more response');
    await button('My own music').click();
    await expect(panel).toContainText('Track your songs');
    await expect(panel).toContainText('Ori suggestion');
    expect(input(16)).toMatchObject({ answer: 'My own music', canInspect: false, canAsk: false });
    await expect(panel).not.toContainText('Separate your songs');
    await shot('39-music-updated');
    await expect(panel.locator('.hc-guide-note')).toBeInViewport({ ratio: 1 });
    await button('Preview').click();
    await expect(panel.getByLabel('Harbor Lights · Song stage')).toHaveValue('');
    await shot('40-music-preview-narrow');
    await button('Done').click();
    expect(calls).toHaveLength(17);
    for (const call of calls) {
      expect(call.tools || []).toEqual([]);
      expect(call.messages.map(m => m.role)).toEqual(['system', 'user']);
      expect(call.messages[1].content).not.toMatch(
        /Private|Portfolio|secret contents|secret-track|\/Users\/|\.tmp/
      );
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
