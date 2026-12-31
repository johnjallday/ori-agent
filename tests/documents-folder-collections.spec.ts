import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rmdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { observeLocalManager } from './helpers/base-look-ollama';
import { startWorkspaceBuildModel } from './helpers/workspace-build-model';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_COLLECTION_DEMO;
const phase = process.env.ORI_COLLECTION_PHASE;
const evidence =
  process.env.ORI_COLLECTION_EVIDENCE || 'tasks/evidence-progressive-collection-discovery';
const music = ['FabFilter', 'Native Instruments', 'Pro Tools', 'Universal Audio'];
const all = [
  ...music,
  'Invoices',
  'Photos',
  'Travel',
  'House',
  'Recipes',
  'Drafts',
  'Drawings'
].sort();
let stopLocal: (() => Promise<void>) | undefined;
let stop: Awaited<ReturnType<typeof startWorkspaceBuildModel>> | undefined;
test.afterEach(async () => {
  await stop?.();
  await stopLocal?.();
});
test.skip(!sandbox, 'requires the isolated folder collection demo');
test('First look and Library share folder decisions without a filename grant', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(10000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const base = await realpath(sandbox!);
  expect(base).toMatch(/\/ori-demo\.[^/]+$/);
  expect((await readFile(join(base, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(base, 'home');
  expect(await realpath(home)).toBe(home);
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  await installLocalCdn(page);
  const root = join(home, 'Documents');
  const headers = { Origin: baseURL! };
  const card = page.locator('#workspaceDocumentsLook');
  const manager = page.locator('[data-cmd-documents-manager]:visible').first();
  const button = (name: string) => card.getByRole('button', { name, exact: true });
  const library = page.getByRole('dialog', { name: 'Documents Library' });
  const lib = (name: string) => library.getByRole('button', { name, exact: true });
  const shot = (name: string) => page.screenshot({ path: `${evidence}/${name}.png` });
  const large = phase === 'large' || phase === 'continue';
  const subjects = [...music, 'Flights', 'Hotels', 'Tax Returns', 'W2', 'Spare'];
  const live = phase === 'live';
  const overviewDemo = live || phase === 'overview';
  const names = overviewDemo
    ? [
        'REAPER Media',
        'Audio presets',
        'FabFilter',
        'Plugin manuals',
        'Mixing tutorials',
        'Ori Agent',
        'Plugin SDK',
        'Code samples',
        'Receipts',
        'Tax returns',
        'Insurance',
        'Session notes'
      ].sort()
    : large
      ? Array.from(
          { length: 1200 },
          (_, i) => `${String(i).padStart(4, '0')} ${subjects[i % subjects.length]}`
        )
      : phase === 'discovery'
        ? [...music, 'Flights', 'Hotels', 'W2', 'Tax Returns', 'Other'].sort()
        : phase === 'conversion' || phase === 'unavailable'
          ? ['UAD A', 'UAD B', 'UAD C', 'Spare']
          : all;
  const musicFixture = phase === 'music' || phase === 'skip';
  const metadata = async () =>
    Promise.all(
      (overviewDemo
        ? [...names, 'Studio setup.md', 'Release checklist.txt', 'Loose.txt']
        : large
          ? names
          : [...names, 'Loose.txt']
      ).map(async name => {
        const path = join(root, name);
        const info = await stat(path);
        return {
          name,
          ino: info.ino,
          mode: info.mode,
          modified: info.mtimeMs,
          attributes: large
            ? ''
            : execFileSync('/usr/bin/xattr', ['-lx', path], { encoding: 'utf8' })
        };
      })
    );
  const layout = async (dialog: typeof card, width: number, theme: string, state: string) => {
    await page.setViewportSize({ width, height: width < 600 ? 844 : 970 });
    await page.evaluate(
      value => document.documentElement.setAttribute('data-bs-theme', value),
      theme
    );
    await expect(dialog).toBeVisible();
    expect(
      await dialog.evaluate(
        el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth
      )
    ).toBeTruthy();
    await dialog.screenshot({
      path: `${evidence}/${state}-${width}-${theme}.png`,
      animations: 'disabled'
    });
  };
  async function grants(path: string) {
    const response = await request.get(path);
    expect(response.ok()).toBeTruthy();
    const ws = await response.json();
    expect(ws.mcp_bindings?.length).toBeGreaterThan(0);
    return createHash('sha256')
      .update(JSON.stringify([ws.mcp_bindings, ws.toolboxes, ws.toolbox_assignments]))
      .digest('hex');
  }
  const calls: string[][] = [];
  const contexts: unknown[] = [];
  const excerpts: { name: string; text: string }[][] = [];
  const quote =
    'After a take, save the audio in REAPER Media. I keep take numbers and mix settings for each song in Session notes.';
  if (overviewDemo && !live) {
    expect(process.env.LM_STUDIO_BASE_URL).toBe('http://127.0.0.1:8940/v1');
    stop = await startWorkspaceBuildModel({
      forbiddenMarker: 'never-share-this-excerpt',
      guideMarker: 'Check the signed version.',
      documentsReply: (folders, inside, guide) => {
        if (guide)
          return {
            overview: 'These names suggest audio projects and personal records.',
            sections: [
              {
                title: 'Studio software',
                names: ['REAPER Media', 'Audio presets'],
                observation: 'Synths is inside Audio presets.',
                guidance: 'Look in Audio presets first for synth sounds.'
              },
              {
                title: 'Records',
                names: ['Receipts', 'Tax returns'],
                observation: 'Both names suggest financial records.',
                guidance: 'Look in Tax returns first for tax papers.'
              }
            ],
            questions: []
          };
        calls.push(folders);
        contexts.push(inside);
        const group = (name: string, members: string[], reason: string) => ({
          name,
          folders: members.map(f => folders.indexOf(f) + 1),
          reason
        });
        return {
          observation: 'Session notes could be about recording or meetings, so I left it out.',
          question: 'Do you keep recording notes with your audio?',
          next: [1],
          groups: [
            group(
              'Music production',
              ['REAPER Media', 'Audio presets', 'FabFilter', 'Plugin manuals', 'Mixing tutorials'],
              'REAPER Media and Audio presets look like working folders. FabFilter, Plugin manuals and Mixing tutorials could be useful references during the same mix.'
            ),
            group(
              'Software projects',
              ['Ori Agent', 'Plugin SDK', 'Code samples'],
              'Ori Agent may use tools from Plugin SDK and Code samples.'
            ),
            group(
              'Personal records',
              ['Tax returns', 'Insurance', 'Receipts'],
              'Receipts might be useful for insurance claims or tax returns.'
            )
          ]
        };
      },
      excerptsReply: rows => {
        excerpts.push(rows);
        return {
          connections: [{ document: 1, folders: ['REAPER Media', 'Session notes'], quote }]
        };
      }
    });
  }
  if (large) {
    expect(process.env.LM_STUDIO_BASE_URL).toBe('http://127.0.0.1:8940/v1');
    stop = await startWorkspaceBuildModel({
      documentsReply: folders => {
        calls.push(folders);
        if (folders.length === 2)
          return {
            observation: `${folders[0]} and ${folders[1]} look related.`,
            question: 'Do you search by subject?',
            next: [1],
            groups: [
              {
                name: 'Selected pair',
                folders: [1, 2],
                reason: `${folders[0]} has the same subject as ${folders[1]}.`
              }
            ]
          };
        const group = (name: string, labels: string[], why: string) => {
          const ids = labels.map(label => folders.findIndex(f => f.endsWith(label)) + 1);
          return { name, folders: ids, reason: `${folders[ids[0] - 1]} ${why}` };
        };
        const later = folders.findIndex((f, i) => i >= 8 && f.slice(5) === folders[0].slice(5));
        return {
          observation: `${folders[0]} is a recurring name.`,
          question: 'Do you search by year?',
          next: [1],
          groups:
            phase === 'large'
              ? [
                  group(
                    'Music Production',
                    music,
                    'and the other tools are used for music production.'
                  ),
                  group('Travel', ['Flights', 'Hotels'], 'and accommodation are travel bookings.'),
                  group('Tax Records', ['Tax Returns', 'W2'], 'and wage forms are tax records.')
                ]
              : [
                  {
                    name: 'Across batches',
                    folders: [1, later + 1],
                    reason: `${folders[0]} and ${folders[later]} have the same subject.`
                  }
                ]
        };
      }
    });
  }
  if (phase === 'discovery') {
    const group = (name: string, members: string[], reason: string) => ({
      name,
      folders: members.map(f => names.indexOf(f) + 1),
      reason
    });
    stop = await startWorkspaceBuildModel({
      nonBuildReply: {
        observation: 'FabFilter and Pro Tools are music tools.',
        question: 'Do you look for instruments together?',
        next: [1],
        groups: [
          group('Music Production', music, 'FabFilter and Pro Tools are music tools.'),
          group('Travel', ['Flights', 'Hotels'], 'Flights and Hotels are bookings.'),
          group('Tax Records', ['Tax Returns', 'W2'], 'Tax Returns and W2 refer to tax forms.')
        ]
      }
    });
  }
  if (musicFixture) {
    expect(process.env.LM_STUDIO_BASE_URL).toBe('http://127.0.0.1:8940/v1');
    const ids = music.map(name => names.indexOf(name) + 1);
    stop = await startWorkspaceBuildModel({
      nonBuildReply: {
        observation: 'FabFilter and Pro Tools are both names associated with making music.',
        question: 'Do you usually look for these tools together?',
        next: ids.slice(0, 2),
        group: { name: 'Music Production', folders: ids }
      }
    });
  }
  if (phase === 'continue') {
    const overview = page.locator('[data-interior="documents"]');
    const requests: string[] = [];
    page.on('request', r => {
      if (r.url().endsWith('/documents-first-look')) requests.push(r.postDataJSON().action);
    });
    const before = JSON.parse(await readFile(join(base, 'synthetic-state.json'), 'utf8'));
    await page.goto('/workspaces/documents?mode=details');
    await overview.getByRole('button', { name: /Resume discovery/ }).press('Enter');
    await expect(library.getByLabel('Collection name')).toHaveValue('Tax Records');
    await expect(library.locator('.collection-queue')).toContainText('TravelSkipped');
    expect(calls).toHaveLength(0);
    expect(requests).toEqual(['collection']);
    await layout(library, 390, 'dark', 'large-resume');
    await layout(library, 390, 'light', 'large-resume');
    await layout(library, 1280, 'light', 'large-resume');
    await layout(library, 1280, 'dark', 'large-resume');
    const shelves = library.locator('[data-room="shelves"]');
    const status = library.getByLabel('Folder status');
    const search = library.getByLabel('Search ungrouped folders');
    const boxes = library.locator('.ungrouped-list input');
    await shelves.click();
    await lib('Ungrouped · 497').press('Enter');
    await expect(search).toBeFocused();
    await expect(status).toContainText('Pending review · 2');
    await expect(status).toContainText('Not yet checked · 404');
    await expect(status).toContainText('Left separate · 3');
    await expect(status).toContainText('No match found · 88');
    await status.selectOption('unchecked');
    await expect(boxes).toHaveCount(50);
    await boxes.first().press('Space');
    await lib('Next').press('Enter');
    await expect(library).toContainText('51–100 of 404');
    await boxes.first().check();
    await status.selectOption('separate');
    await search.fill('PRO TOOLS');
    await expect(boxes).toHaveCount(1);
    await expect(library).toContainText('2 selected · 2 not shown');
    await layout(library, 390, 'dark', 'ungrouped');
    await layout(library, 390, 'light', 'ungrouped');
    await layout(library, 1280, 'dark', 'ungrouped');
    await layout(library, 1280, 'light', 'ungrouped');
    await lib('Ask manager').click();
    await expect(library.locator('.ungrouped-list li')).toHaveCount(2);
    await lib('Cancel').press('Enter');
    await expect(lib('Ask manager')).toBeFocused();
    await lib('Create collection').click();
    await library.getByLabel('Collection name').fill('My selection');
    await lib('Save collection').press('Enter');
    await expect(library.getByRole('heading', { name: 'My selection' })).toBeVisible();
    await expect(library.locator('article')).toHaveCount(2);
    await shelves.click();
    await lib('Ungrouped · 495').click();
    await status.selectOption('separate');
    await search.fill('Pro Tools');
    await boxes.check();
    await lib('Add to existing collection').click();
    await library.getByLabel('Existing folder collection').selectOption({ label: 'My selection' });
    await lib('Add folders').press('Enter');
    await expect(library.locator('article')).toHaveCount(3);
    await expect(library).toContainText('Ungrouped · 494');
    await shot('ungrouped-add');
    await lib('Undo').click();
    await expect(library.locator('article')).toHaveCount(2);
    await lib('Undo').click();
    await expect(library).toContainText('Collection creation undone.');
    await expect(status).toContainText('All statuses · 497');
    await shelves.click();
    await library.getByRole('button', { name: /Resume discovery/ }).click();
    await expect(library.getByLabel('Collection name')).toHaveValue('Tax Records');
    expect(calls).toHaveLength(0);
    await lib('Save collection').click();
    await expect(library).toContainText('8 of 500 folders reviewed by you');
    for (const title of ['Studio tools', 'Tax Records']) {
      await library.getByRole('searchbox').fill(title);
      await library.getByRole('searchbox').press('Enter');
      await lib(title).click();
      await expect(library.getByRole('heading', { name: title })).toBeVisible();
    }
    await lib('Edit collection').click();
    await library.getByLabel('Collection name').fill('Tax files');
    await lib('Save changes').click();
    await expect(library.getByRole('heading', { name: 'Tax files' })).toBeVisible();
    await lib('Undo').click();
    await expect(library.getByRole('heading', { name: 'Tax Records' })).toBeVisible();
    await expect(library.locator('.collection-queue')).toContainText('Studio toolsSaved');
    await lib('List next page').click();
    await expect(library).toContainText('1000 names listed · 96 checked by manager');
    const review = library.getByText('Review saved names with the manager’s model');
    await review.click();
    await expect(library).toContainText('Includes 8 earlier names');
    await shot('batch-consent');
    await lib('Not now').click();
    expect(calls).toHaveLength(0);
    expect(requests).not.toContain('review_names');
    await review.click();
    await lib('Review saved names').press('Enter');
    await expect(library.locator('.doc-model')).toContainText('ori-synthetic-model');
    await expect(library.getByRole('checkbox', { checked: true })).toHaveCount(96);
    await expect(library.getByRole('heading', { name: 'Your request to Arthur' })).toBeFocused();
    await expect(library.getByRole('checkbox').first()).toBeInViewport();
    expect(calls).toHaveLength(0);
    await lib('Ask Arthur').click();
    await expect(library.getByLabel('Collection name')).toHaveValue('Across batches');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(96);
    expect(calls[0].slice(0, 8)).toEqual(before.reused);
    await expect(library).toContainText('1000 names listed · 184 checked by manager');
    const later = calls[0].find((f, i) => i >= 8 && f.slice(5) === calls[0][0].slice(5))!;
    expect(before.listed).not.toContain(later);
    await lib('Save collection').click();
    await expect(lib(`Show ${later} in Files`)).toBeVisible();
    await lib('List next page').click();
    await expect(library).toContainText('1200 names listed · 184 checked by manager');
    await expect(lib('List next page')).toHaveCount(0);
    await library
      .locator('.collection-queue')
      .getByRole('button', { name: /Across batches/ })
      .click();
    await lib(`Show ${later} in Files`).click();
    const original = page.getByRole('treeitem', { name: later, exact: true });
    await expect(original).toHaveAttribute('aria-selected', 'true');
    await expect(original).toHaveAttribute('aria-expanded', 'false');
    await shot('later-page-files');
    await page.getByRole('button', { name: 'Overview', exact: true }).first().click();
    const link = overview.getByRole('button', { name: /Folder collection.*Across batches/ });
    await link.click();
    await expect(lib(`Show ${later} in Files`)).toBeVisible();
    await shelves.click();
    await library.getByRole('button', { name: /^Ungrouped ·/ }).click();
    await status.selectOption('unchecked');
    await search.fill('Spare');
    const pair = await library.locator('.ungrouped-list label span').allTextContents();
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await lib('Ask manager').click();
    await shot('ungrouped-consent');
    expect(calls).toHaveLength(1);
    await lib('Review selected names').press('Enter');
    await expect(library.getByLabel('Collection name')).toHaveValue('Selected pair');
    await expect(library).toContainText('1200 names listed · 186 checked by manager');
    expect(calls[1]).toEqual(pair.slice(0, 2));
    await lib('Skip').click();
    await expect(library.locator('.collection-queue')).toContainText('Selected pairSkipped');
    await expect(library.locator('.collection-queue')).toContainText('TravelSkipped');
    await shelves.click();
    await lib('Across batches').click();
    await expect(lib(`Show ${later} in Files`)).toBeVisible();
    expect(await metadata()).toEqual(before.metadata);
    expect(await grants(before.workspace)).toEqual(before.grants);
    expect(await (await request.get(`${before.workspace}/memory`)).text()).toEqual(before.memory);
    expect(
      await (
        await request.get('/api/file-search/sources', { headers: { 'X-Ori-Search': '1' } })
      ).json()
    ).toEqual([]);
    const path = join(root, later);
    await rename(path, path + '-old');
    await mkdir(path);
    try {
      await lib(`Show ${later} in Files`).click();
      await expect(library).toContainText('unavailable');
      await lib('Close').click();
      await link.click();
      await expect(library).toContainText(`${later} · unavailable`);
      await expect(lib(`Show ${later} in Files`)).toHaveCount(0);
      await shot('later-page-replaced');
    } finally {
      await rmdir(path);
      await rename(path + '-old', path);
    }
    expect(calls).toHaveLength(2);
    return;
  }
  if (phase === 'resume') {
    await page.goto('/workspaces/documents?mode=details');
    await page
      .getByRole('button', { name: /Resume discovery/ })
      .first()
      .press('Enter');
    await expect(library.getByLabel('Collection name')).toHaveValue('Tax Records');
    await expect(library.locator('.collection-queue')).toContainText('TravelSkipped');
    await expect(library).toContainText('6 of 9 folders reviewed by you');
    await library.getByText('Ungrouped · 6').click();
    for (const name of ['Pro Tools', 'Flights', 'Hotels', 'W2', 'Tax Returns', 'Other'])
      await expect(library.locator('.discovery-progress li', { hasText: name })).toHaveCount(1);
    await shot('resume');
    await lib('Finish later').click();
    await page
      .locator('[data-interior="documents"]')
      .getByRole('button', { name: /Folder collection.*Studio/ })
      .click();
    await library.locator('[data-room="shelves"]').click();
    await library.getByRole('button', { name: /Resume discovery/ }).press('Enter');
    await expect(library.getByLabel('Collection name')).toHaveValue('Tax Records');
    await lib('Save collection').click();
    await expect(library).toContainText('8 of 9 folders reviewed by you');
    await shot('resume-saved');
    return;
  }
  if (phase === 'restart') {
    await page.goto('/workspaces/documents?mode=details');
    const overview = page.locator('[data-interior="documents"]');
    const shortcut = overview.locator('[data-interior-action="collection"]');
    await expect(shortcut).toContainText('Music Production');
    // Hydration can replace the entire room between resolving the locator
    // and capturing it. Retry the read-only capture, never the action.
    await expect(async () => {
      await expect(shortcut).toBeVisible();
      await overview.screenshot({ path: `${evidence}/overview.png` });
    }).toPass({ timeout: 10000 });
    const opened = page.waitForResponse(
      r =>
        r.url().endsWith('/documents-first-look') &&
        r.request().postDataJSON().action === 'collection'
    );
    await shortcut.press('Enter');
    const response = await opened;
    const endpoint = response.url();
    const memory = async () => {
      const r = await request.get(endpoint.replace(/documents-first-look$/, 'memory'));
      expect(r.ok()).toBeTruthy();
      return r.text();
    };
    const rows = library.locator('article');
    await expect(rows).toHaveCount(4);
    for (const name of music) await expect(library).toContainText(name);
    await lib('Close').click();
    await overview.getByRole('searchbox').fill('music production');
    await overview.getByRole('searchbox').press('Enter');
    await expect(lib('Music Production')).toBeVisible();
    await shot('search');
    await lib('Music Production').click();
    await expect(rows).toHaveCount(4);
    await lib('Show FabFilter in Files').click();
    const original = page.getByRole('treeitem', { name: 'FabFilter', exact: true });
    await expect(original).toHaveAttribute('aria-selected', 'true');
    await expect(original).toHaveAttribute('aria-expanded', 'false');
    await shot('files');
    await page.getByRole('button', { name: 'Overview', exact: true }).first().click();
    await shortcut.click();
    await expect(rows).toHaveCount(4);
    const originals = await metadata();
    const before = await memory();
    const correct = async () => {
      await lib('Edit collection').click();
      await library.getByLabel('Pro Tools').uncheck();
      await lib('Save changes').click();
      await expect(rows).toHaveCount(3);
    };
    await correct();
    await lib('Just this collection').click();
    await expect(library).toContainText('Memory is unchanged');
    await shot('just-this');
    await lib('Undo').click();
    await expect(rows).toHaveCount(4);
    expect(await memory()).toEqual(before);
    expect(await metadata()).toEqual(originals);
    await library.getByText('Collection history', { exact: true }).click();
    const history = library.locator('.collection-history');
    await expect(history).toContainText('Left separate: Pro Tools');
    await expect(history).toContainText('Undone');
    await history.scrollIntoViewIfNeeded();
    await shot('history');
    await correct();
    await lib('Remember preference').click();
    const wording = library.getByLabel('Preference wording');
    await expect(wording).toHaveValue(/Pro Tools/);
    expect(await memory()).toEqual(before);
    const rule = 'Keep Pro Tools separate from Music Production.';
    await wording.fill(rule);
    await shot('wording');
    await lib('Save preference').click();
    await expect(library).toContainText('Saved in workspace Memory');
    expect(await memory()).toContain(rule);
    await lib('Undo').click();
    await expect(rows).toHaveCount(4);
    await lib('Undo').click();
    await expect(library.getByLabel('Collection name')).toHaveValue('Music Production');
    await expect(library).toContainText(`Your organizing preference: ${rule}`);
    await expect(library).toContainText('Also in this suggestion: Pro Tools');
    await lib('Correct preference').scrollIntoViewIfNeeded();
    await shot('later-suggestion');
    await lib('Correct preference').click();
    await wording.fill('Keep Pro Tools separate until the mix is final.');
    await lib('Save preference').click();
    await expect(library).toContainText('until the mix is final');
    page.once('dialog', d => d.accept());
    await lib('Forget preference').click();
    await expect(library).toContainText('Preference forgotten');
    expect(await memory()).not.toContain('documents-organizing-');
    await shot('forgotten');
    await lib('Save collection').click();
    await expect(rows).toHaveCount(4);
    await lib('Close').click();
    await shortcut.click();
    await expect(rows).toHaveCount(4);
    expect(
      await (
        await request.get('/api/file-search/sources', { headers: { 'X-Ori-Search': '1' } })
      ).json()
    ).toEqual([]);
    const old = join(root, 'FabFilter');
    await rename(old, old + '-old');
    await mkdir(old);
    try {
      await lib('Show FabFilter in Files').click();
      await expect(library).toContainText('unavailable');
      await lib('Close').click();
      await shortcut.click();
      await expect(library).toContainText('FabFilter · unavailable');
      await expect(lib('Show FabFilter in Files')).toHaveCount(0);
      await shot('replaced');
    } finally {
      await rmdir(old);
      await rename(old + '-old', old);
    }
    return;
  }
  const local = live ? await observeLocalManager(process.env.OLLAMA_BASE_URL!) : null;
  if (local) {
    test.setTimeout(150000);
    page.setDefaultTimeout(50000);
    stopLocal = local.stop;
  }
  await freshGuidedHQ(request);
  if (overviewDemo || musicFixture || phase === 'discovery' || large) {
    const model = await request.post('/api/settings/system-model', {
      data: live
        ? { provider: 'ollama', model: process.env.ORI_DOCUMENTS_OLLAMA }
        : { provider: 'lmstudio', model: 'ori-synthetic-model' }
    });
    expect(model.ok(), await model.text()).toBeTruthy();
  }
  await mkdir(root);
  for (const name of names) await mkdir(join(root, name));
  if (!large) await writeFile(join(root, 'Loose.txt'), 'Synthetic document', { flag: 'wx' });
  if (overviewDemo) {
    const notes = join(root, 'Session notes');
    await mkdir(join(notes, 'Studio takes'));
    await writeFile(join(notes, 'Studio takes', 'Deeper.txt'), 'never-share-this-excerpt', {
      flag: 'wx'
    });
    for (const filename of ['Mix.md', 'Withheld.md'])
      await writeFile(join(notes, filename), 'never-share-this-excerpt', { flag: 'wx' });
    await mkdir(join(root, 'Audio presets', 'Synths'));
    await writeFile(join(root, 'Studio setup.md'), quote, { flag: 'wx' });
    await writeFile(join(root, 'Release checklist.txt'), 'never-share-this-excerpt', {
      flag: 'wx'
    });
  }
  const originals = await metadata();
  const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
  async function quick(action: string, fields = {}) {
    const r = await request.post('/api/personal-assistant/everyday-folders', {
      headers,
      data: { hq, action, ...fields }
    });
    expect(r.status(), await r.text()).toBe(200);
    return (await r.json()).folders.find((f: { key: string }) => f.key === 'documents');
  }
  const review = await quick('review');
  const setup = await quick('setup', { selected: { documents: review.review } });
  const row = await quick('hire', {
    hires: {
      documents: {
        name: 'Arthur',
        character: setup.character,
        workspace_id: setup.workspace_id,
        review: setup.hire_review
      }
    }
  });
  expect(row.manager).toBe('Arthur');
  const workspace = `/api/workspaces/${row.workspace_id}`;
  const viaOverview = phase === 'overview' || phase === 'unavailable';
  const firstLook = page.locator('[data-documents-first-look]');
  const starts: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().endsWith('/folder-manager-look'))
      starts.push(req.postDataJSON().agent);
  });
  await page.goto(
    viaOverview ? '/workspaces/documents?mode=details' : '/workspaces/documents?mode=map'
  );
  if (viaOverview) {
    await expect(firstLook).toHaveAccessibleName('First look');
    if (phase === 'overview') {
      const room = page.locator('[data-interior="documents"]');
      await expect(room.getByRole('button', { name: 'First look' })).toBeVisible();
      await layout(room, 390, 'light', 'overview');
      // The fixed manager launcher must not cover either action on phones.
      for (const control of [firstLook, room.locator('[data-interior-action="open"]')]) {
        await expect(control).toBeEnabled();
        await control.click({ trial: true });
      }
      await layout(room, 1280, 'dark', 'overview');
    }
    await firstLook.press('Enter');
    await expect(button('Start first look')).toBeVisible();
    await expect(card).toContainText('no names sent to a model');
    await button('Not now').click();
    await expect(firstLook).toBeFocused();
    await firstLook.click();
    expect(starts).toEqual([]);
    expect(calls).toHaveLength(0);
  } else {
    await manager.click();
    await button('Documents first look…').click();
  }
  await Promise.all([page.waitForEvent('load'), button('Start first look').click()]);
  await (viaOverview ? firstLook : manager).click();
  await expect(card.locator('[data-screen=report]')).toBeVisible();
  await expect(button('Setup options')).not.toBeVisible();
  await expect(card.locator('.discovery-progress')).toHaveCount(0);
  expect(starts).toEqual(['Arthur']);
  const tagNames = async () => {
    await button('More options').click();
    await button('Suggest tags').click();
  };
  const options = async () => {
    await button('More options').click();
    await expect(card.locator('[data-screen=options]')).toBeVisible();
    await expect(card).toContainText(
      overviewDemo ? 'folders without saved listings' : 'folders not listed inside'
    );
  };
  if (overviewDemo) {
    const grantsBefore = await grants(workspace);
    const send = button('Ask Arthur');
    const check = (name: string) => card.getByRole('checkbox', { name, exact: true });
    const snapshot = async (scene: string) => {
      await card.evaluate(el => (el.scrollTop = 0));
      await layout(card, 390, 'light', scene);
      await layout(card, 1280, 'dark', scene);
    };
    if (local) {
      const confirm = async () => {
        await expect(send).toBeEnabled();
        await expect(card).toContainText(process.env.ORI_DOCUMENTS_OLLAMA!);
        const [system, payload] = (await card.locator('.doc-payload').count())
          ? await card.locator('.doc-payload pre').allTextContents()
          : (await card.locator('.doc-exact pre').allTextContents()).reverse();
        const prior = local.turns.length;
        await send.click();
        await expect(card.locator('[data-screen=report]').or(button('Check again'))).toBeVisible({
          timeout: 50000
        });
        expect(local.turns).toHaveLength(prior + 1);
        const turn = local.turns.at(-1)!;
        expect(turn.model).toBe(process.env.ORI_DOCUMENTS_OLLAMA);
        expect(turn.tools || []).toEqual([]);
        expect(turn.messages.map(({ role, content }) => ({ role, content }))).toEqual([
          { role: 'system', content: system },
          { role: 'user', content: payload }
        ]);
        await expect(card.locator('[data-screen=report]')).toBeVisible();
        return payload;
      };
      await tagNames();
      await check('Loose.txt').uncheck();
      await expect(button('Look inside Audio presets')).toHaveAttribute('data-count', '+1');
      await button('Look inside Audio presets').click();
      await button('Clear names inside Audio presets').click();
      await button('Look inside Session notes').click();
      await check('Withheld.md').uncheck();
      await button('Done').click();
      expect(local.turns).toHaveLength(0);
      const listed = await confirm();
      expect(listed).not.toMatch(
        /Loose\.txt|never-share-this-excerpt|After a take|Withheld|Deeper/
      );
      expect(JSON.parse(listed).context_by_folder).toEqual([
        {
          folder: 'Session notes',
          subfolders: ['Studio takes'],
          filenames: ['Mix.md'],
          partial: true
        }
      ]);
      await expect(card).toContainText('14 of 15 top-level names reviewed');
      await snapshot('live-report');
      await button('Explore further').click();
      await check('Studio setup.md').check();
      await button('Read locally').click();
      await expect(card.locator('blockquote')).toContainText(quote);
      expect(local.turns).toHaveLength(1);
      expect(JSON.parse(await confirm())).toEqual([{ name: 'Studio setup.md', text: quote }]);
      await snapshot('live-updated');
      await expect(card.locator('.doc-brief blockquote')).toContainText(quote);
      await expect(card).toContainText('1 excerpt shared');
      expect(await grants(workspace)).toBe(grantsBefore);
      expect(await metadata()).toEqual(originals);
      return;
    }
    await expect(card.getByRole('heading', { name: 'Inside Documents' })).toBeVisible();
    await expect(card.locator('.doc-location-child')).toContainText('Loose.txt');
    await expect(card.locator('.doc-location-child small')).toHaveText('Loose file');
    await expect(
      card.getByRole('heading', { name: 'Help me get to know your folders' })
    ).toBeVisible();
    await expect(card.locator('.doc-intro')).toContainText('a few questions in our chat');
    await expect(card.locator('.doc-names-privacy')).toContainText('Only the names you approve');
    await layout(card, 320, 'dark', 'local');
    await expect(card.locator('.doc-names-privacy')).toBeInViewport({ ratio: 1 });
    await snapshot('local');
    // Clear evidence asks nothing. What the manager guesses waits unchecked.
    const drawer = page.locator('#personalAssistantPanel');
    const chat = (name: string | RegExp) =>
      drawer.getByRole('button', { name, exact: typeof name === 'string' });
    const rule = (name: string) => drawer.getByRole('checkbox', { name, exact: true });
    const guideFolder = join(home, 'Ori Workspaces', 'documents');
    const guidePath = join(guideFolder, 'BASE.md');
    const guideButton = page.locator('[data-documents-guide]');
    await button('Talk it through with Arthur').click();
    await expect(chat(/^Ask me about these \d+ names$/)).toBeEnabled();
    await chat('Choose names').click();
    await chat('View exact prompt').click();
    await expect(drawer.locator('.doc-exact pre').last()).toContainText('Return only JSON');
    await expect(drawer.locator('.doc-exact pre').first()).toContainText('Synths');
    await chat(/^Ask me about these \d+ names$/).click();
    await expect(drawer).toContainText('I don’t have any questions.');
    await expect(rule('Studio software')).not.toBeChecked();
    await expect(rule('Records')).not.toBeChecked();
    await expect(chat('Check what’s right to save it')).toBeDisabled();
    await rule('Records').check();
    await chat('Edit Records').click();
    const words = drawer.getByLabel('What to remember about Records');
    await words.fill('Ask about the #1 copy.');
    await words.press('Escape');
    await layout(drawer, 390, 'light', 'guide-review');
    await layout(drawer, 1280, 'dark', 'guide-review');
    await expect(stat(guidePath)).rejects.toMatchObject({ code: 'ENOENT' });
    await chat('Save 1 to my guide').click();
    // The wording is the owner’s now, so it is checked for private records.
    await chat('Not private, save it').click();
    await expect(drawer).toContainText('Saved. I’ll use it in every chat here');
    expect(await readFile(guidePath, 'utf8')).toContain('Ask about the \\#1 copy.');
    expect(await readFile(guidePath, 'utf8')).not.toContain('Studio software');
    await expect(stat(join(root, 'BASE.md'))).rejects.toMatchObject({ code: 'ENOENT' });
    await chat('See my guide').click();
    const location = card.locator('.doc-guide-location');
    const folderLabel =
      process.platform === 'darwin'
        ? 'Open in Finder'
        : process.platform === 'win32'
          ? 'Open in Explorer'
          : 'Open folder';
    await expect(location.locator('bdi')).toHaveText(guideFolder);
    const saveGuide = button('Save BASE.md');
    const field = card.getByLabel('Guidance for Records');
    await expect(card).toContainText('Ask about the #1 copy.');
    await expect(check('Studio software')).toHaveCount(0);
    await card.getByText('View BASE.md', { exact: true }).click();
    const preview = await card.locator('details pre').textContent();
    expect(await readFile(guidePath, 'utf8')).toEqual(preview);
    await check('Records').uncheck();
    await expect(saveGuide).toBeDisabled();
    await check('Records').check();
    await expect(button(folderLabel)).toBeEnabled();
    await layout(card, 320, 'light', 'workspace-path');
    await layout(card, 1280, 'dark', 'workspace-path');
    await button('Edit Records').click();
    await field.fill('Check the signed version.');
    await button(folderLabel).click();
    await expect(location).toContainText('Opening folders is disabled');
    await expect(field).toHaveValue('Check the signed version.');
    expect(await readFile(guidePath, 'utf8')).toEqual(preview);
    await saveGuide.click();
    await button('Not private, save it').click();
    await expect(card).toBeHidden();
    const askGuide = async () => {
      const created = await request.post('/api/sessions', {
        headers,
        data: { title: 'Guide check', agent_name: 'Arthur', folder_id: row.workspace_id }
      });
      expect(created.status()).toBe(201);
      const { session } = await created.json();
      const chat = await request.post('/api/chat', {
        headers: { ...headers, 'X-Session-ID': session.id },
        data: {
          agent_name: 'Arthur',
          question: 'Which guidance should I follow for my records?',
          route_context: {
            surface: 'workspace_detail',
            workspace_id: row.workspace_id,
            page_path: '/workspaces/documents'
          }
        }
      });
      expect(chat.ok(), await chat.text()).toBeTruthy();
    };
    await askGuide();
    expect(stop?.guideTurns()).toBe(1);
    const edited = await readFile(guidePath, 'utf8');
    expect(edited).toContain('Check the signed version.');
    await chat('See my guide').click();
    await expect(saveGuide).toBeEnabled();
    const external = edited.replace('Check the signed version.', 'Keep the original.');
    await writeFile(guidePath, external);
    await askGuide();
    expect(stop?.guideTurns()).toBe(1);
    await saveGuide.click();
    await expect(card).toContainText('workspace changed');
    expect(await readFile(guidePath, 'utf8')).toEqual(external);
    await page.keyboard.press('Escape');
    await expect(card).toBeHidden();
    // The chat refuses a changed file too, until the owner approves it.
    await page.locator('#personalAssistantClose').click();
    await guideButton.click();
    await expect(drawer).toContainText('BASE.md changed outside Ori');
    await chat('Check BASE.md').click();
    await expect(card).not.toContainText('Keep the original.');
    await expect(location.locator('bdi')).toHaveText(guideFolder);
    await button('View current file').click();
    await expect(card).toContainText('Keep the original.');
    await button('Approve BASE.md').click();
    await expect(card).toBeHidden();
    await expect(page.locator('#personalAssistantInput')).toBeFocused();
    await page.locator('#personalAssistantClose').click();
    await firstLook.click();
    expect(await grants(workspace)).toBe(grantsBefore);
    expect(await metadata()).toEqual(originals);
    await button('View all 15 items').press('Enter');
    await expect(card.locator('.doc-evidence li')).toHaveCount(15);
    await expect(card.locator('.doc-evidence')).not.toContainText('Flights');
    await expect(card.locator('.doc-evidence')).not.toContainText(quote);
    await button('Back to report').click();
    // One local batch runs before preview. A failed listing cannot authorize a send.
    await page.route(
      '**/documents-first-look',
      async route => {
        const lookup = route.request().postDataJSON();
        expect(lookup.action).toBe('list_inside');
        expect(lookup.folders).toEqual(names);
        await route.fulfill({ status: 409, body: '{}' });
      },
      { times: 1 }
    );
    await tagNames();
    await expect(button('Try again')).toBeVisible();
    await expect(send).toBeDisabled();
    await expect(button('View exact prompt')).toBeDisabled();
    await button('Try again').click();
    await expect(send).toBeEnabled();
    const exact = button('View exact prompt');
    const edit = button('Edit selection');
    const exactBody = card.locator('.doc-exact pre').first();
    const included = card.locator('.doc-inside input:checked');
    await expect(send).toHaveAccessibleDescription(/19 names.*which folders/);
    await expect(button('Look inside Audio presets')).toHaveAttribute('data-count', '+1');
    await expect(button('Look inside Session notes')).toHaveAttribute('data-count', '+3');
    await expect(card.locator('.doc-inside')).toHaveCount(0);
    await expect(exactBody).toContainText('Synths');
    await expect(exactBody).toContainText('Withheld.md');
    await expect(exactBody).not.toContainText('Deeper.txt');
    await button('Top level only').click();
    await expect(send).toBeEnabled();
    await expect(send).toHaveAccessibleDescription(/Only 15 names.*File contents and full paths/);
    await expect(card.getByRole('heading', { name: 'Your request to Arthur' })).toBeVisible();
    await expect(card.locator('.doc-model')).toContainText('ori-synthetic-model');
    await expect(card.locator('.doc-request-question')).toHaveText(
      'Arthur, help me organize these 12 folders.'
    );
    await expect(card.locator('.doc-request-instructions')).toContainText(
      'suggest a few meaningful tags'
    );
    await expect(card.locator('.doc-exact pre').last()).toContainText('one group per tag');
    await expect(exactBody).not.toContainText('context_by_folder');
    await expect(card.locator('.doc-inside')).toHaveCount(0);
    await button('Clear all').click();
    await expect(send).toBeDisabled();
    await expect(exact).toBeDisabled();
    await check('Studio setup.md').check();
    await expect(send).toBeDisabled();
    await expect(card).toContainText('Choose at least two folders');
    await expect(card.locator('.doc-disclosure')).toContainText('Only 1 name');
    await check('REAPER Media').check();
    await expect(send).toBeDisabled();
    await expect(card).toContainText('Choose one more folder');
    await check('Session notes').check();
    await expect(send).toBeEnabled();
    await expect(card.locator('.doc-disclosure')).toContainText('Only 3 names');
    await check('Studio setup.md').uncheck();
    await expect(send).toBeEnabled();
    await expect(exactBody).not.toContainText('Studio setup.md');
    await layout(card, 320, 'dark', 'selected-names');
    await exact.focus();
    await expect(exact).toBeInViewport({ ratio: 1 });
    await exact.press('Enter');
    await expect(edit).toBeFocused();
    expect(JSON.parse(await exactBody.innerText()).folder_names).toEqual([
      'REAPER Media',
      'Session notes'
    ]);
    await page.keyboard.press('Tab');
    await expect(button('Copy prompt')).toBeFocused();
    await edit.press('Enter');
    await expect(exact).toBeFocused();
    await button('Include all inside').click();
    await button('Look inside REAPER Media').click();
    await expect(card.locator('.doc-inside')).toContainText('No eligible names');
    await button('Done').click();
    await button('Look inside Session notes').press('Enter');
    await expect(included).toHaveCount(3);
    await expect(check('Studio takes')).toBeChecked();
    await expect(card).not.toContainText('Deeper.txt');
    await expect(send).toHaveAccessibleDescription(/5 names.*which folder/);
    await check('Withheld.md').uncheck();
    await button('Done').click();
    const notesToggle = button('Look inside Session notes');
    await expect(notesToggle).toBeFocused();
    await expect(notesToggle).toHaveAttribute('data-count', '+2');
    await expect(notesToggle).toHaveAccessibleDescription('2 names selected inside.');
    await expect(card.locator('.doc-request')).not.toContainText('Mix.md');
    await notesToggle.press('Enter');
    await expect(included).toHaveCount(2);
    await check('Mix.md').uncheck();
    await expect(included).toHaveCount(1);
    await expect(check('Withheld.md')).not.toBeChecked();
    await button('Clear names inside Session notes').click();
    await expect(included).toHaveCount(0);
    await expect(check('Session notes')).toBeChecked();
    await button('Select all names inside Session notes').click();
    await expect(included).toHaveCount(3);
    await check('Session notes').uncheck();
    await expect(card.locator('.doc-inside')).toHaveCount(0);
    await expect(send).toBeDisabled();
    await check('Session notes').check();
    await expect(send).toBeEnabled();
    await expect(exactBody).toContainText('context_by_folder');
    await snapshot('selected-names');
    await button('Keep it local').click();
    expect(calls).toHaveLength(0);
    await tagNames();
    await expect(check('Studio setup.md')).not.toBeChecked();
    await button('Clear all').click();
    await button('Select all').click();
    await check('Loose.txt').uncheck();
    await button('Look inside Session notes').click();
    await expect(included).toHaveCount(3);
    await snapshot('inside');
    await check('Withheld.md').uncheck();
    await button('Look inside Audio presets').click();
    await expect(included).toHaveCount(1);
    await expect(notesToggle).toHaveAttribute('data-count', '+2');
    await expect(card.locator('.doc-request')).not.toContainText('Mix.md');
    await button('Done').click();
    await expect(button('Look inside Audio presets')).toHaveAttribute('data-count', '+1');
    await expect(button('Look inside Audio presets')).toHaveAccessibleDescription(
      '1 name selected inside.'
    );
    await expect(card.locator('.doc-request')).not.toContainText('Synths');
    await button('Look inside Audio presets').click();
    await button('Clear names inside Audio presets').click();
    await button('Done').click();
    await expect(button('Look inside Audio presets')).toHaveAttribute('data-count', '');
    await expect(button('Look inside Audio presets')).not.toHaveAttribute('aria-description');
    await expect(send).toBeEnabled();
    await expect(exactBody).not.toContainText('Loose.txt');
    await exact.click();
    const payload = JSON.parse(await exactBody.innerText());
    expect(payload.folder_names).toEqual(names);
    expect(payload.loose_files).toEqual(['Release checklist.txt', 'Studio setup.md']);
    expect(payload.context_by_folder).toEqual([
      {
        folder: 'Session notes',
        subfolders: ['Studio takes'],
        filenames: ['Mix.md'],
        partial: true
      }
    ]);
    expect(JSON.stringify(payload)).not.toMatch(
      /Withheld|Deeper|Synths|snapshot|never-share-this-excerpt/
    );
    await snapshot('exact');
    await edit.click();
    await snapshot('names');
    // A rejected model reply must keep every opt-out and require a fresh
    // preview, without losing the draft or retrying automatically.
    await page.route(
      '**/documents-first-look',
      route => route.fulfill({ status: 422, body: '{}' }),
      { times: 1 }
    );
    await send.click();
    await expect(card).toContainText('I couldn’t match my suggestions');
    await expect(send).toBeDisabled();
    await expect(notesToggle).toHaveAttribute('data-count', '+2');
    await button('Check again').click();
    await expect(send).toBeEnabled();
    expect(JSON.parse(await exactBody.innerText())).toEqual(payload);
    expect(calls).toHaveLength(0);
    // Hold the reply long enough to inspect progress without a timer.
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    // Lose the reply after commit. The browser must recover the saved report
    // without spending another request or reusing the previous revision.
    await page.route(
      '**/documents-first-look',
      async route => {
        expect(route.request().postDataJSON().action).toBe('send_review');
        const response = await route.fetch();
        expect(response.ok()).toBeTruthy();
        await pending;
        await route.abort('failed');
      },
      { times: 1 }
    );
    const working = card.getByRole('button', { name: /^Working\s*…$/ });
    const dots = working.locator('.doc-working span');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 320, height: 844 });
    await send.scrollIntoViewIfNeeded();
    const readyBox = await send.boundingBox();
    try {
      await send.click();
      await expect(working).toBeDisabled();
      await expect(working).toHaveAttribute('aria-busy', 'true');
      await expect(working).toHaveCSS('opacity', '1');
      // Centering the dialog can round a line height by a fraction of a pixel.
      expect(await working.boundingBox()).toEqual({
        ...readyBox,
        y: expect.closeTo(readyBox!.y, 1)
      });
      await expect(button('Stop review')).toBeEnabled();
      await expect(dots).toHaveCSS('animation-name', 'documents-working-dots');
      await snapshot('working');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect(dots).toHaveCSS('animation-name', 'none');
      await expect(working).toBeVisible();
    } finally {
      release();
      await page.emulateMedia({ reducedMotion: null });
    }
    await expect(card).toContainText('Restored the latest saved report.');
    await expect(working).toHaveCount(0);
    await expect(card).toContainText('14 of 15 top-level names reviewed');
    expect(calls).toEqual([names]);
    expect(contexts).toEqual([payload.context_by_folder]);
    await expect(card.getByLabel('Collection name')).toHaveCount(0);
    await expect(card.locator('.doc-shelf button')).toHaveCount(3);
    await expect(card.locator('.doc-lead')).toContainText(
      'I’d suggest 3 tags for 11 of 12 folders.'
    );
    await expect(card.locator('.doc-brief .doc-members')).toContainText('REAPER Media');
    await expect(card.locator('.doc-brief p')).toHaveCount(1);
    await expect(
      card.locator('.documents-question, .doc-tags-intro, .discovery-progress')
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(firstLook).toBeFocused();
    await firstLook.click();
    await expect(card).toContainText('14 of 15 top-level names reviewed');
    expect(starts).toEqual(['Arthur']);
    await snapshot('report');
    // The chat looks for more questions, and keeps what was withheld here.
    await button('Talk it through with Arthur').click();
    await chat('Look for new questions').click();
    await expect(chat(/^Ask me about these \d+ names$/)).toBeEnabled();
    await chat('Choose names').click();
    await expect(rule('Loose.txt')).not.toBeChecked();
    await page.locator('#personalAssistantClose').click();
    await firstLook.click();
    await expect(card.locator('.doc-shelf button')).toHaveCount(3);
    await options();
    await expect(button('Setup options')).toBeVisible();
    await expect(card.locator('.doc-shelf')).toHaveCount(0);
    await snapshot('options');
    await button('Back to report').click();
    expect(calls).toHaveLength(1);
    await button('View evidence').click();
    await expect(card).toContainText('The review also used names you selected inside folders.');
    await expect(card).toContainText('Listed locally without a model review · 1');
    await snapshot('evidence');
    await button('Back to report').click();
    await button('Explore further').press('Enter');
    await expect(button('Read locally')).toBeDisabled();
    await expect(check('Loose.txt')).toHaveCount(0);
    await check('Studio setup.md').check();
    await snapshot('choose');
    await button('Read locally').click();
    await expect(card.locator('blockquote')).toContainText(quote);
    await page.keyboard.press('Escape');
    await expect(card).not.toBeVisible();
    await manager.click();
    await expect(card).not.toContainText(quote);
    await button('Explore further').click();
    await check('Studio setup.md').check();
    await check('Release checklist.txt').check();
    await button('Read locally').click();
    await expect(card.locator('blockquote')).toHaveCount(2);
    await check('Release checklist.txt').uncheck();
    await button('Change files').click();
    await button('Read locally').click();
    await expect(button('Change files')).toBeVisible();
    await expect(check('Release checklist.txt')).not.toBeChecked();
    await expect(card).not.toContainText('never-share-this-excerpt');
    await expect(send).toBeEnabled();
    await expect(send).toHaveAccessibleDescription(/selected excerpts and their filenames/);
    await expect(card.locator('.doc-lead')).toContainText('selected excerpts and their filenames');
    await expect(card).toContainText('ori-synthetic-model');
    await snapshot('preview');
    // A failed excerpt request leaves the chooser open. Clear the busy
    // state, but require a fresh preview before the next send.
    await page.route('**/documents-first-look', route => route.abort('failed'), { times: 1 });
    await send.click();
    await expect(button('Check again')).toBeVisible();
    await expect(working).toHaveCount(0);
    await expect(send).toBeDisabled();
    await button('Check again').click();
    await expect(send).toBeEnabled();
    expect(excerpts).toHaveLength(0);
    await send.click();
    await expect(card).toContainText('1 excerpt shared');
    expect(excerpts).toEqual([[{ name: 'Studio setup.md', text: quote }]]);
    await expect(card.locator('.doc-brief blockquote')).toContainText(quote);
    await expect(card.locator('.doc-topic').first()).toContainText('6 folders');
    await snapshot('updated');
    await button('Review collections').press('Enter');
    await expect(check('Session notes')).toBeChecked();
    await expect(card.locator('.folder-collection-editor')).toContainText(
      'It won’t move or tag any files or folders.'
    );
    await snapshot('editor');
    await card.getByLabel('Collection name').fill('Studio');
    await check('Plugin manuals').uncheck();
    await card.getByText('Add folder', { exact: true }).click();
    await check('Code samples').check();
    const topic = (name: string) => card.locator('.doc-shelf').getByRole('button', { name });
    await topic('Personal records').click();
    await card.getByLabel('Collection name').fill('Home records');
    await button('Skip this suggestion').click();
    await expect(topic('Personal records')).toContainText('Skipped');
    await button('Undo decision').click();
    await expect(topic('Personal records')).toContainText('3 folders');
    await expect(card.getByLabel('Collection name')).toHaveValue('Home records');
    await topic('Music production').click();
    await expect(card.getByLabel('Collection name')).toHaveValue('Studio');
    await expect(check('Plugin manuals')).not.toBeChecked();
    await expect(check('Code samples')).toBeChecked();
    await snapshot('edited');
    await button('Save collection').press('Enter');
    await expect(card).toContainText('Studio · 6 folders');
    await expect(card).not.toContainText('Your excerpt also mentions');
    await snapshot('saved');
    await topic('Software projects').click();
    await card.getByLabel('Collection name').fill('Studio');
    await expect(button('Save collection')).toBeDisabled();
    await expect(card).toContainText('already on another shelf');
    await topic('Studio').click();
    await button('Undo decision').click();
    await expect(card.getByLabel('Collection name')).toHaveValue('Studio');
    await expect(check('Code samples')).toBeChecked();
    await expect(check('Plugin manuals')).not.toBeChecked();
    await expect(button('Save collection')).toBeVisible();
    await button('Save collection').click();
    await button('Open collection').click();
    await expect(library.locator('article')).toHaveCount(6);
    await expect(library.getByRole('heading', { name: 'Studio', exact: true })).toBeVisible();
    await expect(lib('Show Session notes in Files')).toBeVisible();
    await expect(lib('Show Code samples in Files')).toBeVisible();
    await expect(lib('Show Plugin manuals in Files')).toHaveCount(0);
    await layout(library, 1280, 'light', 'library');
    await library.getByText('Review saved names with the manager’s model').click();
    await lib('Review saved names').click();
    const loose = library.getByRole('checkbox', { name: 'Loose.txt', exact: true });
    await expect(loose).toBeVisible();
    await expect(loose).not.toBeChecked();
    await expect(library.locator('.doc-model')).toContainText('ori-synthetic-model');
    await expect(library.locator('.doc-exact')).not.toContainText('Loose.txt');
    await expect(library.locator('.doc-exact')).toContainText('context_by_folder');
    await expect(library.locator('.doc-request-question')).toContainText(
      'Arthur, help me organize'
    );
    await expect(lib('Ask Arthur')).toBeEnabled();
    await expect(lib('Ask Arthur')).toHaveAccessibleDescription(/File contents and full paths/);
    await lib('Look inside Audio presets').click();
    await expect(library.getByRole('checkbox', { name: 'Synths' })).toBeChecked();
    await expect(library.locator('.doc-exact')).toContainText('Synths');
    await layout(library, 390, 'light', 'library-preview');
    await layout(library, 1280, 'dark', 'library-preview');
    await lib('Keep it local').click();
    await expect(lib('Show Code samples in Files')).toBeVisible();
    const draft = await (await request.get(`${workspace}/folder-manager-draft`)).text();
    expect(draft).not.toContain(quote);
    expect(await grants(workspace)).toBe(grantsBefore);
    expect(await metadata()).toEqual(originals);
    expect(await (await request.get(`${workspace}/memory`)).text()).not.toContain(
      'documents-organizing-'
    );
    expect(calls).toHaveLength(1);
    expect(excerpts).toHaveLength(1);
    expect(stop?.markerSeen()).toBe(false);
    return;
  }
  if (musicFixture || phase === 'discovery' || large) {
    expect(calls).toHaveLength(0);
    await tagNames();
    await button('Ask Arthur').click();
    await expect(card).toContainText('names reviewed');
    await options();
    await expect(card).toContainText('Model review');
    if (large) await expect(card).toContainText('500 names listed · 96 checked by manager');
    if (phase === 'music') await expect(card).toContainText('11 folders · 1 loose file');
    await button('Back to report').click();
  }
  if (phase !== 'unrelated' && phase !== 'conversion') await button('Review collections').click();
  if (large) {
    await expect(card.locator('.discovery-progress')).toHaveCount(0);
    await expect(card.getByLabel('Collection name')).toHaveValue('Music Production');
    const data = (await (await request.get(`${workspace}/folder-manager-draft`)).json()).first_look;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(96);
    const memory = await request.get(`${workspace}/memory`);
    expect(memory.ok()).toBeTruthy();
    await writeFile(
      join(base, 'synthetic-state.json'),
      JSON.stringify({
        workspace,
        metadata: originals,
        grants: await grants(workspace),
        memory: await memory.text(),
        listed: data.folders,
        reused: calls[0].slice(0, 8)
      }),
      { flag: 'wx', mode: 0o600 }
    );
    await layout(card, 390, 'light', 'large-first');
    await layout(card, 390, 'dark', 'large-first');
    await layout(card, 1280, 'dark', 'large-first');
    await layout(card, 1280, 'light', 'large-first');
    await card.getByLabel('Collection name').fill('Studio tools');
    await card
      .locator('fieldset')
      .getByLabel(/Pro Tools/)
      .filter({ visible: true })
      .uncheck();
    await button('Save collection').press('Enter');
    await button('Back to report').click();
    await options();
    await expect(card).toContainText('4 of 500 folders reviewed by you');
    await button('Back to report').click();
    await button('Review collections').click();
    await card
      .locator('.collection-queue')
      .getByRole('button', { name: /Travel/ })
      .press('Enter');
    await button('Skip this suggestion').click();
    await button('Back to report').click();
    await options();
    await expect(card).toContainText('6 of 500 folders reviewed by you');
    await card.getByText('Ungrouped · 497').click();
    const excluded = calls[0].find(f => f.endsWith('Pro Tools'))!;
    for (const name of [excluded, ...data.suggestions[1].folders])
      await expect(card.locator('.discovery-progress li', { hasText: name })).toHaveCount(1);
    await shot('large-skipped');
    await button('Finish later').press('Enter');
    await expect(card).not.toBeVisible();
    expect(calls).toHaveLength(1);
    return;
  }
  if (phase === 'discovery') {
    for (const title of ['Music Production', 'Travel', 'Tax Records'])
      await expect(card).toContainText(title);
    const select = (name: string) =>
      card.locator('.collection-queue').getByRole('button', { name });
    await select('Travel').press('Enter');
    await expect(card).toContainText('Flights and Hotels are bookings.');
    await expect(card.getByLabel('Collection name')).toHaveCount(1);
    await shot('discovery');
    await button('Skip this suggestion').click();
    await expect(select('Travel')).toContainText('Skipped');
    await select('Tax Records').click();
    await button('Save collection').click();
    await expect(select('Tax Records')).toContainText('Saved');
    await select('Music Production').click();
    await card.getByLabel('Collection name').fill('Studio');
    await card.locator('fieldset').getByLabel('Pro Tools').uncheck();
    await button('Save collection').press('Enter');
    await expect(select('Studio')).toContainText('Saved');
    await shot('independent');
    await button('Open collection').click();
    await expect(library.locator('article')).toHaveCount(3);
    await library.locator('[data-room="shelves"]').click();
    await lib('Tax Records').click();
    await expect(library.locator('article')).toHaveCount(2);
    await lib('Edit collection').click();
    await library.getByLabel('Collection name').fill('Taxes');
    await lib('Save changes').click();
    await expect(library.getByRole('heading', { name: 'Taxes' })).toBeVisible();
    await lib('Undo').click();
    await expect(library.getByRole('heading', { name: 'Tax Records' })).toBeVisible();
    await expect(library.locator('.collection-queue')).toContainText('Studio');
    await shot('independent-undo');
    await lib('Undo').click();
    await expect(library.getByLabel('Collection name')).toHaveValue('Tax Records');
    await lib('Finish later').press('Enter');
    await expect(library).not.toBeVisible();
  } else if (phase === 'unrelated') {
    await expect(button('Talk it through with Arthur')).toBeVisible();
    await expect(button('Save collection')).toHaveCount(0);
    await shot('no-suggestion');
    await options();
    await card.getByText(`Ungrouped · ${names.length}`).click();
    await expect(card.locator('.discovery-progress li')).toHaveCount(6);
    await button('Browse Ungrouped').press('Enter');
    await expect(library.getByLabel('Folder status')).toContainText(
      `Not yet checked · ${names.length}`
    );
    await library.getByRole('checkbox', { name: /Photos/ }).check();
    await library.getByRole('checkbox', { name: /Drawings/ }).check();
    await lib('Ask manager').click();
    await lib('Review selected names').click();
    await expect(library).toContainText(/No model (is|was) configured/);
    await expect(library.getByRole('checkbox', { checked: true })).toHaveCount(2);
    await lib('Create collection').click();
    await library.getByLabel('Collection name').fill('Illustrations');
    await lib('Save collection').click();
    await expect(library.getByRole('heading', { name: 'Illustrations' })).toBeVisible();
    await expect(library.locator('article')).toHaveCount(2);
    await lib('Undo').click();
    await expect(library.getByLabel('Folder status')).toContainText(
      `Not yet checked · ${names.length}`
    );
  } else if (phase === 'unavailable') {
    await expect(card).toContainText('Library unavailable');
    await expect(button('Save collection')).toHaveCount(0);
    await expect(button('Open collection')).toHaveCount(0);
    await shot('unavailable');
    await button('Skip this suggestion').click();
    await expect(button('Finish')).toBeVisible();
  } else if (phase === 'skip') {
    await expect(card.getByLabel('Collection name')).toHaveValue('Music Production');
    await button('Skip this suggestion').press('Enter');
    await expect(button('Finish')).toBeVisible();
    await expect(button('Done')).toHaveCount(0);
    await button('Finish').click();
    await page.reload();
    await manager.click();
    await expect(card.getByText(/left these folders separate/)).toHaveCount(1);
    await expect(card.locator('.doc-shelf')).toContainText('Skipped');
    await expect(button('Open collection')).toHaveCount(0);
    await shot('skip');
    expect(await (await request.get(`${workspace}/memory`)).text()).not.toContain(
      'documents-organizing-'
    );
    await options();
    await card.getByText('Library, weekly review and access').click();
    await button('Documents Library').click();
    await library.locator('[data-room="shelves"]').click();
    await expect(lib(`Ungrouped · ${names.length}`)).toBeVisible();
    await expect(lib('New collection')).toHaveCount(0);
    await expect(lib('Music Production')).toHaveCount(0);
    await expect(lib('Review First look')).toHaveCount(0);
    await lib(`Ungrouped · ${names.length}`).click();
    await library.getByLabel('Folder status').selectOption('separate');
    await expect(library.getByRole('checkbox')).toHaveCount(4);
  } else if (phase === 'conversion') {
    const draft = await (await request.get(`${workspace}/folder-manager-draft`)).json();
    const kept = await request.post(`${workspace}/documents-first-look`, {
      headers,
      data: {
        revision: draft.first_look.revision,
        action: 'keep',
        name: 'Studio tools',
        folders: names.slice(0, 2)
      }
    });
    expect(kept.status()).toBe(200);
    await page.reload();
    await manager.click();
    await options();
    await card.getByText('Library, weekly review and access').click();
    await button('Documents Library').click();
    await library.locator('[data-room="shelves"]').click();
    await lib('Review First look').click();
    await expect(library).toContainText('Studio tools');
    await expect(library.locator('article')).toHaveCount(2);
    await shot('legacy');
    await lib('Save collection').click();
    await lib('Edit collection').click();
    await library.getByLabel('Collection name').fill('Studio');
    await expect(library.getByLabel('UAD C')).not.toBeChecked();
    await library.getByText('Add folder', { exact: true }).click();
    await library.getByLabel('Spare').check();
    await lib('Save changes').click();
    await expect(library.locator('article')).toHaveCount(3);
    await shot('edited');
    await lib('Remove collection').click();
    await expect(library).toContainText('Collection removed');
    await shot('removed');
    await lib('Undo').click();
    await expect(library.locator('article')).toHaveCount(3);
    await library.locator('[data-room="shelves"]').click();
    await lib('Studio').click();
    await expect(library.locator('article')).toHaveCount(3);
    await shot('shelf-return');
  } else if (phase === 'music') {
    await expect(card.getByLabel('Collection name')).toHaveValue('Music Production');
    await expect(card.locator('fieldset input:checked')).toHaveCount(4);
    await expect(button('Open collection')).toHaveCount(0);
    await layout(card, 390, 'dark', 'review');
    await layout(card, 1280, 'light', 'review');
    await shot('music-review');
    const save = page.waitForRequest(
      r =>
        r.url().endsWith('/documents-first-look') && r.postDataJSON().action === 'save_collection'
    );
    await button('Save collection').press('Enter');
    const replay = (await save).postDataJSON();
    await expect(button('Done')).toBeVisible();
    await shot('music-saved');
    await button('Open collection').press('Enter');
    await expect(library.locator('article')).toHaveCount(4);
    for (const name of music) await expect(library).toContainText(name);
    await layout(library, 390, 'light', 'open');
    await layout(library, 1280, 'dark', 'open');
    await shot('music-open');
    expect(
      (await request.post(`${workspace}/documents-first-look`, { headers, data: replay })).status()
    ).toBe(409);
    await lib('Edit collection').click();
    await library.getByLabel('Collection name').fill('Stale rename');
    const draft = await (await request.get(`${workspace}/folder-manager-draft`)).json();
    const changed = await request.post(`${workspace}/documents-first-look`, {
      headers,
      data: { revision: draft.first_look.revision, action: 'favorite', name: 'Loose.txt' }
    });
    expect(changed.status()).toBe(200);
    await lib('Save changes').click();
    await expect(library).toContainText('Could not verify');
    await shot('stale');
  }
  expect(await metadata()).toEqual(originals);
  expect(
    await (
      await request.get('/api/file-search/sources', { headers: { 'X-Ori-Search': '1' } })
    ).json()
  ).toEqual([]);
});
