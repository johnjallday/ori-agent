import { looksModel } from './helpers/looks-model';
import { expect, test } from '@playwright/test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  readdirSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// One fresh ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_NO_CODEX=1 wt demo per run.
// Pass the printed root as ORI_IDEAS_SANDBOX. For the Documents collection
// journey also set LM_STUDIO_BASE_URL to a free loopback port on the server
// and pass the same port as ORI_IDEAS_MODEL_PORT to the test.
const sandbox = process.env.ORI_IDEAS_SANDBOX;
const evidence = 'tasks/evidence-assistant-ideas';
test.skip(!sandbox, 'Needs a fresh split-profile wt demo');
test('Ideas after hiring are editable and never perform work on selection', async ({
  page,
  request
}) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(12000);
  const root = realpathSync(sandbox!);
  const home = join(root, 'home');
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  await installLocalCdn(page);
  const standIn = process.env.ORI_IDEAS_MODEL_PORT
    ? await looksModel(['ideas-one'], Number(process.env.ORI_IDEAS_MODEL_PORT))
    : null;
  try {
    await freshGuidedHQ(request);
    if (standIn) {
      standIn.talk();
      expect(
        (
          await request.post('/api/settings/system-model', {
            data: { provider: 'lmstudio', model: 'ideas-one' }
          })
        ).ok()
      ).toBeTruthy();
    }
    for (const folder of ['Desktop', 'Downloads', 'Documents']) mkdirSync(join(home, folder));
    for (const name of ['Studio Audio', 'Studio Keys', 'Studio Mixes'])
      mkdirSync(join(home, 'Documents', name));
    writeFileSync(join(home, 'Downloads', 'brief.pdf'), 'example', { flag: 'wx' });
    mkdirSync(evidence, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // HQ can generate a Daily Brief independently when the system model is set.
    const noIdeasCalls = () => {
      if (!standIn) return;
      expect(
        standIn.other.filter(
          s => !s.startsWith('You write a concise daily brief for a user from grounded facts')
        )
      ).toEqual([]);
      expect(standIn.looks).toEqual([]);
      expect(standIn.team).toEqual([]);
    };
    const actions: string[] = [];
    const reads: string[] = [];
    const handoffs: {
      url: string;
      data: { hq: string; name: string; instance: string; idea: string };
    }[] = [];
    const followups: string[] = [];
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (path.endsWith('/manager-review'))
        handoffs.push({ url: req.url(), data: req.postDataJSON() });
      if (
        req.method() === 'POST' &&
        /\/(download-batch|download-request|desktop|documents-first-look)$/.test(path)
      ) {
        const data = req.postDataJSON();
        if (data.manager) followups.push(data.manager.name + ' ' + (data.action || data.task));
      }
      if (
        /\/(manager-review|asking-files|entries|folder-manager-look|scan|monitor|index)$/.test(
          path
        ) ||
        /\/directories\/[^/]+\/(desktop|preview|files)$/.test(path)
      )
        reads.push(path);
      if (req.url().endsWith('/api/personal-assistant/everyday-folders'))
        actions.push(req.postDataJSON().action);
    });
    const shot = (name: string) => page.screenshot({ path: join(evidence, name + '.png') });
    await page.goto('/?view=map');
    await page.locator('#cockpitQuickSetup').click();
    const setup = page.locator('#everydayFolders');
    const press = (name: string) => setup.getByRole('button', { name, exact: true }).click();
    const ideas = page.locator('#assistantIdeas');
    const draft = page.locator('#personalAssistantInput');
    const send = () => page.locator('#personalAssistantSend').click();
    const cta = (name: string) =>
      page.locator('.pa-idea-review').getByRole('button', { name, exact: true }).last();
    const newConversation = async () => {
      await page.locator('#personalAssistantConversationMenu').click();
      await page.locator('#personalAssistantConversationNew').click();
    };
    if (!standIn) {
      await setup.locator('input[value=downloads]').uncheck();
      await setup.locator('input[value=desktop]').uncheck();
      await press('Set up 1 workspace');
    } else await press('Set up 3 workspaces');
    await setup.locator('.everyday-role input[type=text]').first().fill('Mabel');
    await press(standIn ? 'Hire 3 managers' : 'Hire 1 manager');
    if (!standIn) {
      await expect(setup.locator('h3')).toHaveText('Your team');
      await expect(ideas).toBeHidden();
      await page.locator('#assistantIdeasButton').click();
      await expect(ideas.locator('[data-idea]')).toHaveCount(1);
      await expect(ideas).toContainText('Find related folders in Documents');
      await shot('partial');
      await ideas.getByText('Try something new').click();
      await ideas.getByText('Find ideas across my folders').click();
      await send();
      await cta('Choose folders').click();
      await expect(setup).toContainText('Choose a model for Mabel');
      await press('Back to chat');
      await page.locator('#personalAssistantClose').click();
      await page.locator('#cockpitQuickSetup').click();
      await press('Set up 2 workspaces');
      await press('Hire 2 managers');
    }
    await expect(ideas.locator('h3')).toHaveText('Your team is ready!', { timeout: 15000 });
    await expect(ideas).toContainText('Mabel');
    await expect(ideas.locator('.pa-ideas-list button')).toHaveCount(4);
    await expect(setup.getByText('Explore my map')).toBeVisible();
    await shot('welcome');
    await page.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/axe-core@4.10.3/axe.min.js' });
    const checkPicker = async () => {
      expect(await ideas.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      const failures = await page.evaluate(async () =>
        (
          await (window as any).axe.run(
            { include: [['#assistantIdeas'], ['#assistantIdeasButton']] },
            {
              runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }
            }
          )
        ).violations.map((v: any) => [v.id, v.nodes.map((n: any) => n.failureSummary)])
      );
      expect(failures).toEqual([]);
    };
    await checkPicker();
    await ideas.getByText('Maybe later').click();
    await expect(ideas).toBeHidden();
    const marker = page.locator('.ws-map-tile.is-hq [data-map-ideas]');
    await expect(marker).toBeVisible();
    await shot('hq');
    await marker.click();
    await ideas.getByText('Help me clean up Downloads').click();
    await expect(draft).toHaveValue(/might be duplicates/);
    await draft.fill('Only look at PDFs');
    await ideas.getByText('What was I working on?').click();
    await expect(draft).toHaveValue('Only look at PDFs');
    await shot('draft');
    await draft.fill('Newer draft');
    await ideas.getByText('Replace draft').click();
    await expect(draft).toHaveValue('Newer draft');
    await draft.fill('Only look at PDFs');
    await ideas.getByText('What was I working on?').click();
    await ideas.getByText('Keep mine').click();
    await expect(ideas.getByText('Choose a goal for this visit')).toBeVisible();
    await expect(draft).toHaveValue('Only look at PDFs');
    await ideas.getByText('What was I working on?').click();
    await ideas.getByText('Replace draft').click();
    await expect(draft).toHaveValue(/recently changed files/);
    // Leave the row so its hover highlight doesn't mask draft selection.
    await page.mouse.move(1, 1);
    await expect(page.locator('.ws-map-tile.is-idea-target')).toHaveCount(1);
    await draft.fill('');
    await expect(page.locator('.ws-map-tile.is-idea-target')).toHaveCount(0);
    await ideas.getByText('Try something new').click();
    await expect(ideas.getByText('Summarize a PDF for me')).toBeVisible();
    await shot('more');
    await ideas.getByText('Recent', { exact: true }).click();
    if (standIn) await expect(ideas).toContainText('Ideas you send');
    else await expect(ideas).toContainText('Find ideas across my folders');
    await ideas.getByText('For you', { exact: true }).click();
    await ideas.getByText('Back to chat', { exact: false }).click();
    const trigger = page.locator('#assistantIdeasButton');
    await trigger.click();
    await expect(ideas.getByText('For you', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(ideas).toBeHidden();
    await trigger.click();
    await page.setViewportSize({ width: 320, height: 760 });
    await checkPicker();
    await shot('narrow-light');
    await page.setViewportSize({ width: 390, height: 800 });
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    await ideas.getByText('Try something new').click();
    await page.waitForTimeout(500);
    await shot('mobile');
    await checkPicker();
    expect(
      actions.filter(action => ['look', 'scan', 'report_seen', 'report_press'].includes(action))
    ).toEqual([]);
    expect(readdirSync(join(home, 'Downloads'))).toEqual(['brief.pdf']);
    await page.setViewportSize({ width: 1440, height: 900 });
    await ideas.getByText('For you', { exact: true }).click();
    await checkPicker();
    await ideas.getByText('Help me clean up Downloads').click();
    expect(reads).toEqual([]);
    // A saved draft can survive a change in access. Simulate a tree refresh
    // without modifying the actual workspace.
    const tree = '**/api/workspaces?tree=true';
    await page.route(tree, async route => {
      const response = await route.fetch();
      const json = JSON.parse(await response.text(), (key, value) =>
        key === 'quick_setup_ready_folder' && value === 'downloads' ? '' : value
      );
      await route.fulfill({ response, json });
    });
    const refresh = () => page.evaluate(() => (window as any).OriHomeCockpit.refreshQuietly());
    await refresh();
    await expect(ideas).toBeHidden();
    await send();
    await expect(page.locator('#personalAssistantPanelStatus')).toContainText(
      'no longer available'
    );
    await expect(draft).toHaveValue(/might be duplicates/);
    await page.unroute(tree);
    await refresh();
    await send();
    await expect(cta('Open Downloads mailroom')).toBeVisible();
    await expect(cta('Find duplicates')).toBeVisible();
    await expect(page.getByText(/I’ll ask Finn to compare/).last()).toBeVisible();
    expect(handoffs).toEqual([]);
    await shot('review-downloads');
    await draft.fill('/find confidential.pdf');
    await cta('Find duplicates').click();
    await expect(page.locator('.pa-idea-review').last()).toContainText('Finish your draft');
    await expect(draft).toHaveValue('/find confidential.pdf');
    await draft.fill('');
    // Stand in only for the OS chooser, with a pick still awaiting consent.
    const pick = '**/folder-context/attachment';
    await page.route(pick, route => route.fulfill({ json: { id: 'awaiting', label: 'Projects' } }));
    await page.evaluate(() => (window as any).PersonalAssistantFolderContext.pick('folder'));
    await page.unroute(pick);
    const picked = page.locator('#personalAssistantPickedFolder');
    await expect(picked).toContainText('Look at names and counts');
    await draft.fill('Find ideas across my folders');
    await send();
    await expect(draft).toHaveValue('Find ideas across my folders');
    await expect(page.locator('#personalAssistantPanelStatus')).toContainText(
      'remove the attachment'
    );
    await draft.fill('');
    await cta('Open Downloads mailroom').click();
    await expect(picked).toBeVisible();
    await expect(page.locator('dialog.dm-room')).toHaveCount(0);
    await page.locator('#personalAssistantActiveFolder button').click();
    noIdeasCalls();
    await cta('Open Downloads mailroom').click();
    const inbox = page.locator('dialog.dm-room');
    await expect(inbox).toContainText('brief.pdf');
    await shot('mailroom');
    await page.keyboard.press('Escape');
    await expect(inbox).toHaveCount(0);
    const downloads = join(home, 'Downloads');
    const file = (name: string) => join(downloads, name);
    const result = page.locator('.pa-idea-result:visible').last();
    const author = result.locator('.pa-idea-manager');
    const scan = () => cta('Find duplicates').click();
    const cleanupCalls: string[] = [];
    page.on('request', r => {
      if (r.url().endsWith('/download-batch')) cleanupCalls.push(r.postDataJSON().action);
    });
    await scan();
    await expect(result).toContainText('No exact copies');
    await expect(author).toContainText('Finn');
    await expect(author).toContainText('Downloads Manager');
    await expect(author.locator('.everyday-face')).toBeVisible();
    const first = handoffs[0];
    expect(first.data).toMatchObject({ name: 'Finn', idea: 'tidy' });
    expect(first.data.instance).toBeTruthy();
    for (const change of [{ instance: 'replacement' }, { idea: 'pin' }, { hq: 'another' }]) {
      const wrong = await page.request.post(first.url, {
        headers: { Origin: new URL(first.url).origin },
        data: { ...first.data, ...change }
      });
      expect(wrong.status()).toBe(409);
    }
    await expect(page.locator('#personalAssistantPanelStatus')).not.toContainText(
      'remove the attachment'
    );
    await expect(page.locator('#personalAssistantContextStatus')).not.toContainText(
      'Folder removed'
    );
    await cta('Close review').click();
    for (const name of ['brief (1).pdf', 'renamed.pdf'])
      writeFileSync(file(name), 'example', { flag: 'wx' });
    writeFileSync(file('brief (2).pdf'), 'changed', { flag: 'wx' });
    await page.setViewportSize({ width: 390, height: 844 });
    await scan();
    await expect(result).toContainText('2 exact copies');
    await expect(result.getByLabel('Move to Trash · brief (1).pdf')).toBeChecked();
    await expect(result.getByLabel('Move to Trash · renamed.pdf')).not.toBeChecked();
    await expect(result).toContainText('Similar names left alone');
    await expect(result.locator('select')).toHaveValue('0');
    await expect
      .poll(() => result.evaluate(el => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await expect(result.locator('h4')).toBeFocused();
    await expect(result.getByLabel('Move to Trash · brief (1).pdf')).toBeInViewport();
    await expect(author).toBeInViewport({ ratio: 1 });
    await expect(cta('Review cleanup')).toBeInViewport({ ratio: 1 });
    await shot('duplicate-suggestions');
    // A different hire with the same name cannot act on an open review.
    await page.route(tree, async route => {
      const response = await route.fetch();
      const json = JSON.parse(await response.text(), (key, value) =>
        key === 'quick_setup_manager_id' && value === first.data.instance ? 'replacement' : value
      );
      await route.fulfill({ response, json });
    });
    await cta('Review cleanup').click();
    await expect(page.locator('.pa-idea-review').last()).toContainText('verify the same folder');
    expect(cleanupCalls).toEqual([]);
    await page.unroute(tree);
    await refresh();
    await cta('Review cleanup').click();
    await expect(result).toContainText('Keep · brief.pdf');
    await cta('Edit selection').click();
    await cta('Keep everything').click();
    await expect(result).toContainText('Everything stayed');
    expect(cleanupCalls).toEqual(['preview']);
    await cta('Close review').click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await scan();
    await expect(result.getByLabel('Move to Trash · brief (1).pdf')).toBeChecked();
    await shot('duplicate-review');
    await cta('Review cleanup').click();
    await expect(result).toContainText('Keep · brief.pdf');
    expect(existsSync(file('brief (1).pdf'))).toBe(true);
    await shot('duplicate-confirm');
    writeFileSync(file('brief.pdf'), 'edited original');
    await cta('Move 1 copy to Trash').click();
    await expect(result).toContainText('Check Downloads again');
    expect(existsSync(file('brief (1).pdf'))).toBe(true);
    writeFileSync(file('brief.pdf'), 'example');
    await cta('Close review').click();
    await scan();
    await cta('Review cleanup').click();
    await expect(cta('Move 1 copy to Trash')).toBeVisible();
    // The existing file in Trash is unrelated. Test collision-safe naming.
    const trash = join(home, '.Trash');
    mkdirSync(trash, { recursive: true });
    writeFileSync(join(trash, 'brief (1).pdf'), 'unrelated', { flag: 'wx' });
    // Hold the real receipt until the user starts typing or closes the drawer.
    await page.route(
      '**/download-batch',
      async route => {
        expect(route.request().postDataJSON().action).toBe('confirm');
        const response = await route.fetch();
        if (standIn) await draft.fill('My next question');
        else await page.locator('#personalAssistantClose').click();
        await route.fulfill({ response });
      },
      { times: 1 }
    );
    await cta('Move 1 copy to Trash').click();
    await expect(page.locator('.pa-idea-result').last()).toContainText('1 copy moved to Trash');
    if (standIn) {
      await expect(draft).toBeFocused();
      await expect(draft).toHaveValue('My next question');
      await draft.fill('');
    } else {
      await expect(draft).toBeHidden();
      await marker.click();
      if (await ideas.isVisible()) await ideas.getByText('Back to chat').click();
    }
    await expect(result).toContainText('Trash / brief (1) (1).pdf');
    expect(readFileSync(join(trash, 'brief (1).pdf'), 'utf8')).toBe('unrelated');
    expect(readFileSync(join(trash, 'brief (1) (1).pdf'), 'utf8')).toBe('example');
    expect(readFileSync(file('brief.pdf'), 'utf8')).toBe('example');
    expect(readFileSync(file('brief (2).pdf'), 'utf8')).toBe('changed');
    expect(existsSync(file('renamed.pdf'))).toBe(true);
    await expect(author).toContainText('Finn');
    await shot('copies-receipt');
    await cta('Undo').click();
    await expect(result).toContainText('1 copy restored');
    expect(readFileSync(file('brief (1).pdf'), 'utf8')).toBe('example');
    await expect(author).toContainText('Finn');
    expect(followups).toEqual(
      expect.arrayContaining(['Finn preview', 'Finn confirm', 'Finn undo'])
    );
    await shot('copies-restored');
    await draft.fill('Summarize a PDF for me');
    await cta('Done').click();
    await expect(result).toHaveCount(0);
    await expect(draft).toHaveValue('Summarize a PDF for me');
    await send();
    const previews = reads.filter(path => path.endsWith('/preview')).length;
    const permissions: { id?: string; read?: boolean }[] = [];
    page.on('request', req => {
      if (req.url().endsWith('/download-request')) permissions.push(req.postDataJSON());
    });
    await cta('Find PDFs').click();
    await expect(result).toContainText('Which PDF');
    await expect(page.locator('.pa-idea-review')).not.toContainText(['verify the same folder']);
    await expect(author).toContainText('Finn');
    await shot('pdf-choices');
    await result.getByRole('button', { name: /^brief[.]pdf/ }).click();
    await expect(inbox).toContainText('brief.pdf');
    await expect(inbox).toContainText(standIn ? 'Allow once' : 'needs a model');
    await shot('pdf-permission');
    await inbox.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(inbox).toHaveCount(0);
    expect(reads.filter(path => path.endsWith('/preview'))).toHaveLength(previews);
    expect(followups).toContain('Finn answer');
    expect(permissions.length).toBeGreaterThan(0);
    expect(permissions.every(req => !req.read && !req.id)).toBe(true);
    // Do not silently switch versions when the chosen path is replaced.
    writeFileSync(file('renamed.pdf'), 'another version');
    await result.getByRole('button', { name: /^renamed[.]pdf/ }).click();
    await expect(inbox).toContainText('That PDF changed');
    await expect(inbox.getByText('Allow once')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(inbox).toHaveCount(0);
    expect(reads.filter(path => path.endsWith('/preview'))).toHaveLength(previews);
    noIdeasCalls();
    const desktop = join(home, 'Desktop');
    for (const name of [
      'Poster draft.txt',
      'Poster final.txt',
      'Notes.txt',
      'Screenshot 2026-01-01 at 12.00.00.png',
      'Screenshot 2024-01-01 at 12.00.00.png'
    ]) {
      writeFileSync(join(desktop, name), 'any', { flag: 'wx' });
    }
    const oldChange = new Date(Date.now() - 40 * 86400000);
    utimesSync(join(desktop, 'Screenshot 2026-01-01 at 12.00.00.png'), oldChange, oldChange);
    const bench = page.locator('dialog.desktop-bench');
    const fromDesk = async (title: string, action: string) => {
      await draft.fill(title);
      await send();
      await cta(action).click();
    };
    await fromDesk('What was I working on?', 'Find recent work');
    await expect(result).toContainText('Poster draft.txt');
    await expect(result).toContainText('Poster final.txt');
    await expect(author).toContainText('Luna');
    await shot('recent-work');
    await cta('Review group').click();
    await expect(bench.getByRole('heading', { name: 'Review group' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(bench).toHaveCount(0);
    await fromDesk('Help me sort my screenshots', 'Group screenshots');
    await expect(result).toContainText('Screenshot 2026-01-01');
    await expect(result).not.toContainText('Screenshot 2024-01-01');
    await result.locator('summary').first().click();
    await expect(author).toContainText('Luna');
    await shot('older-screenshots');
    await cta('Review captures').click();
    await expect(bench).toContainText('Older screenshots · by last change');
    await expect(bench).not.toContainText('Screenshot 2024-01-01');
    await bench.getByRole('button', { name: 'Select all' }).click();
    await expect(bench).toContainText('1 selected');
    await page.keyboard.press('Escape');
    await expect(bench).toHaveCount(0);
    await fromDesk('Keep a file in sight', 'Find files to pin');
    await result.getByRole('button', { name: /Notes.txt/ }).click();
    await cta('Keep visible').click();
    await expect(result).toContainText('Kept visible');
    await expect(author).toContainText('Luna');
    expect(followups).toContain('Luna keep');
    await shot('pinned');
    await cta('Review pin').click();
    await bench.getByRole('button', { name: 'Stop keeping' }).click();
    await bench.getByRole('button', { name: 'Confirm: Stop keeping' }).click();
    await expect(bench).toContainText('Choice saved');
    await page.keyboard.press('Escape');
    await expect(bench).toHaveCount(0);
    expect(readFileSync(join(desktop, 'Notes.txt'), 'utf8')).toBe('any');
    noIdeasCalls();
    await newConversation();
    await expect(cta('Open Downloads mailroom')).toHaveCount(0);
    await draft.fill('Find ideas across my folders');
    await send();
    await cta('Choose folders').click();
    await expect(setup.locator('h3')).toHaveText('Let your team look around?');
    await newConversation();
    await expect(setup).toBeHidden();
    await expect(cta('Choose folders')).toHaveCount(0);
    await draft.fill('Find ideas across my folders');
    await send();
    await cta('Choose folders').click();
    await expect(setup.locator('h3')).toHaveText('Let your team look around?');
    await shot(standIn ? 'permission' : 'no-model');
    await press('Not now');
    expect(actions).not.toContain('look');
    noIdeasCalls();
    await ideas.getByText('Recent', { exact: true }).click();
    await expect(ideas.locator('.pa-ideas-list [data-idea]')).toHaveCount(5);
    expect(
      await ideas
        .locator('.pa-ideas-list [data-idea]')
        .evaluateAll(rows => rows.map(row => row.getAttribute('data-idea')))
    ).toEqual(['together', 'pin', 'shots', 'resume', 'summarize']);
    await expect(ideas).not.toContainText('Only look at PDFs');
    await ideas.getByText('Find ideas across my folders').click();
    await send();
    if (standIn) {
      // A real chat turn gives the local conversation its first saved ID.
      await draft.fill('Say hello in one sentence.');
      await send();
      await expect
        .poll(() => page.evaluate(() => (window as any).PersonalAssistantConversation.currentId()))
        .toBeTruthy();
      await expect
        .poll(() => page.evaluate(() => (window as any).OriAskRouting.getState().busy))
        .toBeFalsy();
    }
    await cta('Choose folders').click();
    if (!standIn) {
      await expect(setup.locator('.everyday-look', { hasText: 'Documents' })).toContainText(
        'no model'
      );
      await expect(setup.locator('.everyday-look', { hasText: 'Desktop' })).toContainText(
        'uses no AI'
      );
      await press('Not now');
      await ideas.getByText('Help me sort my screenshots').click();
      await send();
      await cta('Open Desktop workbench').click();
      const bench = page.locator('dialog.desktop-bench');
      await expect(bench).toBeVisible();
      await expect(bench.getByText('Browse locally')).toBeVisible();
      await shot('desktop-consent');
      await bench.getByText('Not now').click();
      await page.goto('/?view=map');
      await expect(marker).toBeVisible();
      if (await trigger.isVisible()) await trigger.click();
      else await marker.click();
      await ideas.getByText('Find related folders in Documents').click();
      await send();
      await cta('Suggest a collection').click();
      await expect(result).toContainText('Review Documents first');
      await expect(author).toContainText('Mabel');
      await cta('Review Documents').click();
      await expect(
        page.locator('#workspaceDocumentsLook').getByText('Start first look')
      ).toBeVisible();
      await shot('documents-consent');
      expect(actions).not.toContain('look');
      return;
    }
    const choices = setup.locator('.everyday-look input[type=checkbox]');
    await expect(choices.first()).toBeVisible();
    for (const box of await choices.all()) await box.uncheck();
    await setup.locator('.everyday-look', { hasText: 'Documents' }).locator('input').check();
    await press('Allow and start');
    await expect(setup.getByText('See what they found')).toBeVisible({ timeout: 45000 });
    expect(standIn.looks.map(look => look.kind)).toEqual(['documents']);
    await page.keyboard.press('Escape');
    await expect(
      page.locator('.ws-map-tile.is-hq [data-map-update-route="/?panel=team-report"]')
    ).toBeVisible({ timeout: 10000 });
    await marker.click();
    const library = ideas.locator('[data-idea="library"]');
    await expect(library).toHaveClass(/has-finding/);
    await shot('personalized');
    expect(actions).not.toContain('report_seen');
    await library.click();
    await send();
    await cta('Suggest a collection').click();
    await expect(result.getByLabel('Collection name')).toBeVisible();
    await result.getByLabel('Collection name').fill('Studio sessions');
    await expect(author).toContainText('Mabel');
    await shot('collection-in-chat');
    await cta('Save collection').click();
    await expect(result).toContainText('Studio sessions saved');
    await cta('Undo').click();
    await expect(result).toContainText('Collection undone');
    await expect(author).toContainText('Mabel');
    expect(followups).toEqual(
      expect.arrayContaining(['Mabel save_collection', 'Mabel undo_collection'])
    );
    await cta('Review Documents').click();
    await expect(page).toHaveURL(/#documents-first-look$/);
    const report = page.locator('#workspaceDocumentsLook');
    await expect(report).toBeVisible();
    await report.getByRole('button', { name: 'Review collections', exact: true }).click();
    await expect(report.getByLabel('Collection name')).toBeVisible();
    await report.getByLabel('Collection name').fill('Studio work');
    await shot('collection-review');
    await report.getByRole('button', { name: 'Save collection', exact: true }).click();
    await expect(
      report.getByRole('button', { name: 'Open collection', exact: true })
    ).toBeVisible();
    await shot('collection-saved');
    expect(readdirSync(join(home, 'Documents')).sort()).toEqual([
      'Studio Audio',
      'Studio Keys',
      'Studio Mixes'
    ]);
    await page.goto('/?view=map');
    await expect(marker).toBeVisible();
    const loaded = page.waitForResponse(
      r =>
        r.url().endsWith('/api/personal-assistant/everyday-folders') &&
        r.request().postDataJSON().action === 'report'
    );
    await marker.click();
    await (await loaded).finished();
    await expect(library).toBeVisible();
    await expect(library).not.toHaveClass(/has-finding/);
    await expect(library).toContainText('Save a collection without moving files.');
    await ideas.getByText('Recent', { exact: true }).click();
    await expect(ideas.locator('.pa-ideas-list button').first()).toContainText(
      'Find related folders in Documents'
    );
    await page.reload();
    await expect(page.locator('#homeCockpit')).toHaveAttribute('data-state', 'ready');
    await expect(ideas).toBeHidden();
  } finally {
    await standIn?.stop();
  }
});
