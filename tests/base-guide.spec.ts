import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { client, sandboxHome } from './helpers/music-shortlist-base';

// Run only against a disposable wt demo with LM_STUDIO_BASE_URL pointing to
// an unused loopback port. The stand-in records the actual provider request.
const sandbox = process.env.ORI_BASE_GUIDE_SANDBOX;
test.skip(!sandbox, 'Requires an isolated Base setup demo');

test('a custom Base summarizes materials and shares only the names kept at review', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(100000);
  page.setDefaultTimeout(10000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = await sandboxHome(request, root);
  expect([root, join(root, 'home')]).toContain(home);
  const serverURL = new URL(process.env.LM_STUDIO_BASE_URL!);
  expect(serverURL.hostname).toBe('127.0.0.1');
  const calls: string[] = [];
  const chats: string[] = [];
  const model = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models')
      return res.end(JSON.stringify({ data: [{ id: 'local-guide', object: 'model' }] }));
    let raw = '';
    for await (const piece of req) raw += piece;
    const query = JSON.parse(raw);
    const guide = raw.includes('distinct subject headings');
    if (guide) calls.push(raw);
    if (raw.includes('Which room should we talk about first?')) chats.push(raw);
    const content = guide
      ? JSON.stringify({ areas: ['Kitchen design', 'Bathroom finishes', 'Contractors'] })
      : 'Ready.';
    res.end(
      JSON.stringify({
        model: query.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }]
      })
    );
  });
  model.listen(Number(serverURL.port), '127.0.0.1');
  await once(model, 'listening');
  try {
    const { post, get } = client(request);
    const token = randomUUID().slice(0, 5);
    const folder = join(home, 'Quotes ' + token);
    mkdirSync(folder);
    writeFileSync(join(folder, 'private-estimate.txt'), 'No automatic reads.', { flag: 'wx' });
    const paths = await get('/api/settings/workspace-root');
    expect(paths.default_workspace_root).toBe(join(home, 'Ori Workspaces'));
    await post('/api/onboarding/skip', {});
    await post('/api/settings/workspace-root', { workspace_root: paths.default_workspace_root });
    await post('/api/settings/system-model', { provider: 'lmstudio', model: 'local-guide' });
    await installLocalCdn(page);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    const visits: string[] = [];
    page.on('request', r => {
      if (r.url().includes('example.com/tiles')) visits.push(r.url());
    });
    const shots = process.env.ORI_GUIDE_SHOTS || 'tasks/evidence-guided-interest-bases';
    const shot = async (name: string) => {
      await page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' });
      expect(
        await page
          .locator('dialog.base-guide[open]')
          .evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1))
      ).toBeTruthy();
    };
    const name = 'Home renovation ' + token;
    const project = 'Kitchen ' + token;
    await post('/api/workspaces', {
      name: project,
      kind: 'workspace',
      blank: true,
      create_template_agents: false
    });
    await page.goto('/?view=map');
    const button = (label: string) => page.getByRole('button', { name: label, exact: true });
    await button('Add Base').click();
    await page.getByLabel('Base name').fill(name);
    await button('Create Base').click();
    const room = page.locator('.interest-base');
    await room.getByRole('button', { name: 'Hire a manager' }).click();
    const hiring = page.getByRole('dialog', { name: 'Hire a manager' });
    await hiring.locator('[data-agent-create-field="name"]').fill('Alex ' + token);
    const hire = hiring.getByRole('button', { name: 'Hire manager', exact: true });
    if (await hire.isDisabled())
      await hiring.locator('[data-agent-create-field="model"]').selectOption({ index: 1 });
    await hire.click();
    await expect(hiring).toBeHidden();
    const id = await page.locator('body').getAttribute('data-interest-base');
    const api = '/api/workspaces/' + id;
    const offer = room.locator('.base-offer');
    await expect(offer).toContainText('Let’s set up');
    await expect(offer.getByRole('button', { name: 'Let’s set up' })).toBeInViewport();
    await shot('01-offer');
    await button('Let’s set up').click();
    const sheet = page.locator('dialog.base-guide[open]');
    const use = (label: string) => sheet.getByRole('button', { name: label, exact: true });
    const purpose = 'Renovate the kitchen and collect ideas for the bathroom.';
    await sheet.getByLabel('Your purpose').fill(purpose);
    await shot('02-purpose');
    await use('Continue').click();
    await expect(sheet).toContainText('What do you already have?');
    await expect(sheet).not.toContainText('BACKLOG.md');
    const icons = sheet.locator('[data-source] strong svg[aria-hidden="true"][focusable="false"]');
    await expect(icons).toHaveCount(5);
    const iconPaths = await icons
      .locator('path')
      .evaluateAll(nodes => nodes.map(n => n.getAttribute('d')));
    expect(new Set(iconPaths).size).toBe(5);
    const suggest = use('Suggest organization');
    const send = use('Send and suggest');
    const skip = use('Skip for now');
    const counts = sheet.locator('.guide-counts');
    const shared = sheet.locator('.guide-sharing > .guide-name');
    const remove = (name: string) => use('Remove ' + name + ' from suggestions');
    const include = (name: string) => use('Include ' + name + ' in suggestions');
    await expect(sheet.getByRole('checkbox')).toHaveCount(0);
    await expect(sheet).not.toContainText('Enter my own areas');
    await shot('03-materials');
    await suggest.click();
    await expect(sheet).toContainText('only your goal');
    await expect(shared).toHaveCount(0);
    await skip.click();
    await expect(sheet).toContainText('How can I help going forward?');
    await use('Back').click();
    await expect(suggest).toBeVisible();
    expect(calls).toHaveLength(0);
    await sheet.locator('[data-source=reference]').click();
    const form = page.locator('dialog.music-collected[open]');
    await form.getByLabel('Web address').fill('https://example.com/tiles');
    await form.getByLabel('Title').fill('Blue tile');
    await form.getByLabel('What to remember').fill('Private description');
    await form.getByRole('button', { name: 'Save reference' }).click();
    await expect(counts).toHaveText('You’ve added 1 web link.');
    await suggest.click();
    await remove('Blue tile').click();
    await expect(sheet).toContainText('only your goal');
    await use('Back').click();
    const collection = '**/assistant-program/collected?room=1';
    await page.route(collection, route => route.fulfill({ status: 503, json: {} }));
    await sheet.locator('[data-source=idea]').click();
    await form.getByLabel('Title').fill('Private idea');
    await form.getByRole('button', { name: 'Save idea' }).click();
    await expect(sheet).toContainText('Couldn’t refresh notes and links.');
    await expect(counts).toHaveCount(0);
    await expect(use('Refresh notes and links')).toBeInViewport({ ratio: 1 });
    await expect(suggest).toHaveAccessibleDescription(/review .* before sharing/);
    await expect(sheet.locator('.guide-disclosure')).toBeInViewport({ ratio: 1 });
    await shot('03a-refresh');
    await page.unroute(collection);
    await use('Refresh notes and links').click();
    await expect(counts).toHaveText('You’ve added 1 web link and 1 note.');
    await suggest.click();
    await expect(shared).toHaveCount(1);
    await expect(remove('Private idea')).toBeVisible();
    await sheet.locator('.guide-sharing summary').click();
    await include('Blue tile').click();
    await expect(shared).toHaveCount(2);
    await use('Back').click();
    await sheet.locator('[data-source=folder]').click();
    const picker = page.locator('dialog.folder-path-dialog');
    await picker.locator('input').fill(folder);
    await shot('04-folder');
    await picker.getByRole('button', { name: 'Use this path' }).click();
    await expect(picker).toBeHidden();
    await expect(counts).toHaveText('You’ve added 1 folder, 1 web link and 1 note.');
    await expect(sheet).toContainText('Agents have read-only access.');
    await sheet.locator('[data-source=folder]').click();
    await picker.locator('input').fill(folder);
    await picker.getByRole('button', { name: 'Use this path' }).click();
    await expect(picker).toBeHidden();
    await expect(sheet).toContainText('Folder already linked.');
    const directories = (await get(api + '/directories')).directories;
    expect(directories.filter((item: any) => item.name === 'Quotes ' + token)).toHaveLength(1);
    await sheet.locator('[data-source=file]').click();
    await sheet.locator('input[type=file]').setInputFiles({
      name: 'brief.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Private file text')
    });
    await use('Upload copies').click();
    await expect(counts).toHaveText('You’ve added 1 folder, 1 file, 1 web link and 1 note.');
    await sheet.locator('[data-source=workspace]').click();
    await expect(sheet).toContainText('can move its folder');
    await sheet.getByLabel('Workspace to add').selectOption({ label: project });
    await shot('05-workspace');
    const workspaceId = await sheet.getByLabel('Workspace to add').inputValue();
    const refusal = 'Stop the running ticket before grouping this workspace.';
    await page.route(
      '**/api/workspaces/' + workspaceId,
      route => route.fulfill({ status: 409, json: { error: { message: refusal } } }),
      { times: 1 }
    );
    await use('Add').click();
    await expect(sheet.getByRole('alert')).toHaveText(refusal);
    await shot('05a-refusal');
    await use('Add').click();
    await expect(sheet).toContainText('Workspace added to Projects.');
    const summary = 'You’ve added 1 folder, 1 file, 1 web link, 1 note and 1 workspace.';
    await expect(counts).toHaveText(summary);
    await use('Pause').click();
    await expect(offer).toContainText('Continue setup');
    await page.reload();
    await button('Continue setup').click();
    await expect(counts).toHaveText(summary);
    await expect(sheet.getByRole('checkbox')).toHaveCount(0);
    await expect(sheet).not.toContainText('Enter my own areas');
    await expect(suggest).toHaveAccessibleDescription('You’ll review the names before sharing.');
    await shot('06-summary');
    await suggest.click();
    await expect(sheet).toContainText('Review before sharing');
    await expect(sheet).not.toContainText('Enter my own areas');
    await expect(sheet).toContainText('local-guide');
    await expect(shared).toHaveCount(5);
    await shot('07-review');

    // A failed local preview must leave no way to send the old list.
    await page.route(
      '**' + api + '/base-guide',
      route => route.fulfill({ status: 503, json: { message: 'Could not refresh the review.' } }),
      { times: 1 }
    );
    await remove('Private idea').click();
    await expect(sheet.getByRole('alert')).toContainText('Could not refresh the review.');
    await expect(send).toHaveCount(0);
    await expect(skip).toBeFocused();
    await suggest.click();
    await expect(shared).toHaveCount(4);
    await expect(remove('Private idea')).toHaveCount(0);
    await remove('brief.txt').click();
    await expect(shared).toHaveCount(3);
    await remove(project).click();
    await expect(shared).toHaveCount(2);
    await use('Back').click();
    await expect(counts).toHaveText(summary);
    await suggest.click();
    await expect(shared).toHaveCount(2);
    await use('Remove all').click();
    await expect(sheet).toContainText('only your goal');
    await expect(shared).toHaveCount(0);
    await shot('07a-goal-only');
    for (const title of ['Blue tile', 'Quotes ' + token]) {
      await sheet.locator('.guide-sharing summary').click();
      await include(title).click();
      await expect(remove(title)).toBeFocused();
    }
    await expect(shared).toHaveCount(2);
    await shot('07b-send');
    expect(calls).toHaveLength(0);
    await send.click();
    await expect(sheet.getByLabel('Area 1', { exact: true })).toHaveValue('Kitchen design');
    expect(calls).toHaveLength(1);
    expect(JSON.parse(JSON.parse(calls[0]).messages.at(-1).content)).toEqual({
      purpose,
      titles: ['Blue tile', 'Quotes ' + token]
    });
    expect(calls[0]).not.toMatch(/private|brief.txt|example.com|private-estimate/i);
    await shot('08-suggestions');
    await use('Remove area 3').click();
    await sheet.getByLabel('Area 2', { exact: true }).fill('Bathroom inspiration');
    await page.route(
      '**' + api + '/base-guide',
      route => route.fulfill({ status: 503, json: { message: 'Could not save.' } }),
      { times: 1 }
    );
    await use('Skip areas').click();
    await expect(sheet.getByRole('alert')).toHaveText('Could not save.');
    await expect(sheet.getByLabel('Area 2', { exact: true })).toHaveValue('Bathroom inspiration');
    await use('Continue').click();
    await expect(sheet).toContainText('Bathroom inspiration');
    await sheet.getByLabel('Organize resources').check();
    await sheet.getByLabel('Track decisions and progress').check();
    await shot('09-review');
    await use('Save setup').click();
    await expect(offer).toContainText('Bathroom inspiration');
    await page.reload();
    await expect(offer).toContainText('Kitchen design');
    await expect(offer).not.toContainText('Contractors');
    await expect(page.locator('.ws-cmd-topbar')).toHaveCSS('opacity', '1');
    await expect(page.locator('.ws-cmd-title h2')).toHaveText(name);
    await shot('10-saved');
    const result = await get(api + '/base-guide');
    expect(result.confirmed).toEqual({
      purpose,
      areas: ['Kitchen design', 'Bathroom inspiration'],
      help: ['Organize resources', 'Track decisions and progress']
    });
    expect(result.draft).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('Blue tile');
    expect(visits).toEqual([]);
    expect(readFileSync(join(folder, 'private-estimate.txt'), 'utf8')).toBe('No automatic reads.');
    // Another tab saved a draft while this one was editing.
    await button('Edit setup').click();
    await use('Continue').click();
    await expect(sheet).toContainText('What do you already have?');
    await skip.click();
    await expect(sheet).toContainText('Bathroom inspiration');
    await use('Edit focus areas').click();
    await expect(sheet.getByLabel('Area 2', { exact: true })).toHaveValue('Bathroom inspiration');
    await use('Back').click();
    await expect(suggest).toBeVisible();
    const edit = await get(api + '/base-guide');
    await post(api + '/base-guide', {
      action: 'pause',
      step: 1,
      revision: edit.revision,
      preferences: { purpose: 'Private newer draft' }
    });
    await use('Pause').click();
    await expect(sheet.getByRole('alert')).toContainText('Reopen setup');
    await expect(use('Close')).toBeInViewport();
    await shot('10a-conflict');
    page.once('dialog', d => d.dismiss());
    await use('Close').click();
    await expect(sheet).toBeVisible();
    page.once('dialog', d => d.accept());
    await use('Close').click();
    await button('Continue setup').click();
    await expect(sheet.getByLabel('Your purpose')).toHaveValue('Private newer draft');
    await use('Cancel').click();
    page.once('dialog', d => d.accept());
    await button('Discard draft').click();
    await expect(offer).toContainText('Bathroom inspiration');
    await room.locator('.music-add > summary').click();
    await room.getByRole('button', { name: 'Folders, files & workspaces' }).click();
    for (const name of ['Blue tile', 'Private idea', 'Quotes ' + token, 'brief.txt', project])
      await expect(sheet.locator('.guide-titles')).toContainText(name);
    await expect(icons).toHaveCount(5);
    await use('Done').click();
    await offer.getByRole('button', { name: 'Talk to Alex ' + token }).click();
    await expect(page.locator('#personalAssistantPanelName')).toContainText('Alex ' + token);
    await expect(page.locator('#personalAssistantInput')).toHaveValue('');
    await expect(page.locator('#personalAssistantPanel')).toBeVisible();
    await expect(page.locator('#personalAssistantInput')).toBeInViewport({ ratio: 0.95 });
    await shot('11-chat');
    await page.locator('#personalAssistantInput').fill('Which room should we talk about first?');
    await page.locator('#personalAssistantSend').click();
    await expect.poll(() => chats.length, { timeout: 15000 }).toBeGreaterThan(0);
    expect(
      chats.some(
        raw => raw.includes('Bathroom inspiration') && raw.includes('Track decisions and progress')
      )
    ).toBeTruthy();
    expect(chats.join(' ')).not.toContain('Private description');
    expect(errors).toEqual([]);
  } finally {
    model.closeAllConnections();
    model.close();
    await once(model, 'close');
  }
});
