import { openWorkspaceAction } from './helpers/workspace-action';
import { expect, test, type Page } from '@playwright/test';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { abandonOpenBuild, prepareFolderCreationRuntime } from './helpers/folder-first-runtime';
import { startJanitorBuildModel } from './helpers/janitor-build-model';

// Run with e2e-fresh, split HOME, and the loopback model fixture. No live provider.
const sandbox = process.env.ORI_FOLDER_PLACEMENT_SANDBOX || '';
const evidence = 'tasks/evidence-folder-workspace-placement-and-filing-state';
async function commanderOffer(page: Page, label: string) {
  const bubble = page.locator('.commander-balloon:visible');
  if (!(await bubble.isVisible()))
    await page.locator('.commander-balloon-line:visible').first().click();
  const button = bubble.getByRole('button', { name: label, exact: true });
  await expect(button).toBeVisible();
  return button;
}

test.use({ viewport: { width: 1440, height: 1100 }, reducedMotion: 'reduce' });
test('folder hires place the selected building once, including a layout-only retry', async ({
  page,
  request
}) => {
  test.skip(!sandbox, 'requires the disposable placement demo');
  test.setTimeout(120_000);
  expect(basename(await realpath(sandbox))).toMatch(/^ori-e2e\./);
  expect(await readFile(join(sandbox, '.ori-demo-owner'), 'utf8')).toBe(
    `worktree=${await realpath(process.cwd())}\n`
  );
  expect(process.env.ORI_DEMO_SPLIT_PROFILE).toBe('1');
  const stop = await startJanitorBuildModel({ nonBuildReply: { items: [] } });
  try {
    await installLocalCdn(page);
    await mkdir(evidence, { recursive: true });
    for (const folder of ['Documents', 'Downloads', 'Desktop']) {
      await mkdir(join(sandbox, 'home', folder), { recursive: true });
      await writeFile(join(sandbox, 'home', folder, 'example.txt'), 'Synthetic note');
    }
    await request.post('/api/onboarding/skip');
    await prepareFolderCreationRuntime(request);
    const json = async (url: string) => {
      const response = await request.get(url);
      expect(response.ok(), url).toBe(true);
      return response.json();
    };
    const resources = async () => {
      const workspaces: string[] = (await json('/api/workspaces')).folders
        .map((w: { id: string }) => w.id)
        .sort();
      const agents = (await json('/api/agents')).agents.map((a: { name: string }) => a.name).sort();
      const tickets = (
        await Promise.all(
          workspaces.map(async id =>
            (await json(`/api/orchestration/tasks?workspace_id=${id}`)).tasks.map(
              (t: { id: string }) => t.id
            )
          )
        )
      )
        .flat()
        .sort();
      return { workspaces, agents, tickets };
    };
    const starts: object[] = [];
    const routes: Record<string, string> = {};
    page.on('request', req => {
      if (req.url().endsWith('/folder-agent/start')) starts.push(req.postDataJSON());
    });
    for (const folder of ['Documents', 'Downloads']) {
      await abandonOpenBuild(request);
      await page.goto('/?view=map');
      const vp = page.locator('[data-ws-map-viewport]:visible');
      await expect(vp).toBeVisible();
      await openWorkspaceAction(page, 'Build with assistant');
      await page
        .locator('#workspaceBuildPane')
        .getByRole('button', { name: 'Add folder', exact: true })
        .click();
      await page
        .locator('#workspaceBuildFolderChooser')
        .getByRole('button', { name: folder, exact: true })
        .click();
      const card = page.locator('#workspaceBuildFolderAgent');
      const brief = card.locator('textarea');
      const name = card.getByRole('textbox', { name: 'Name', exact: true });
      const model = card.getByRole('combobox', { name: 'Model' });
      const goal = `Review loose files in ${folder}`;
      await brief.fill(goal);
      await name.fill(`${folder} lead`);
      const selected = await model.inputValue();
      const choose = card.getByRole('button', { name: 'Choose map location' });
      const preview = page.locator('[data-ws-map-placement-preview]');
      const before = starts.length;
      const original = await resources();
      await choose.click();
      await expect(preview).toContainText(folder);
      await vp.focus();
      if (folder === 'Documents') {
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('Escape');
        await expect(choose).toBeFocused();
        await expect(brief).toHaveValue(goal);
        await expect(name).toHaveValue(`${folder} lead`);
        await expect(model).toHaveValue(selected);
        expect(await resources()).toEqual(original);
        await choose.click();
        await page.getByRole('button', { name: 'Back to folder' }).click();
        await expect(choose).toBeFocused();
        await page.screenshot({ path: join(evidence, 'edited-card.png') });
        await choose.click();
        await expect(preview).toBeVisible();
      }
      await vp.scrollIntoViewIfNeeded();
      const tile = vp.locator('.ws-map-tile').first();
      const occupied = await tile.boundingBox();
      expect(occupied).toBeTruthy();
      await page.mouse.click(occupied!.x + occupied!.width / 2, occupied!.y + occupied!.height / 2);
      await expect(preview).toHaveClass(/is-invalid/);
      expect(starts).toHaveLength(before);
      const bounds = (await vp.boundingBox())!;
      let site = { x: 0, y: 0 };
      for (const dx of [0.77, 0.21, 0.58, 0.89]) {
        site = {
          x: Math.round(bounds.x + bounds.width * dx),
          y: Math.round(bounds.y + bounds.height * 0.65)
        };
        await page.mouse.move(site.x, site.y);
        if (!(await preview.getAttribute('class'))?.includes('is-invalid')) break;
      }
      await expect(preview).not.toHaveClass(/is-invalid/);
      if (folder === 'Downloads') {
        await vp.focus();
        await page.keyboard.press('ArrowDown');
        await page.route('**/api/workspace-map/layout', async route => {
          if (route.request().method() !== 'PATCH') return route.continue();
          await page.unroute('**/api/workspace-map/layout');
          await route.fulfill({ status: 503, body: 'layout unavailable' });
        });
      }
      const point = await preview.evaluate(el => ({
        x: parseFloat((el as HTMLElement).style.left),
        y: parseFloat((el as HTMLElement).style.top)
      }));
      await page.screenshot({ path: join(evidence, `${folder}-preview.png`) });
      const started = page.waitForResponse(r => r.url().endsWith('/folder-agent/start'));
      if (folder === 'Downloads') {
        await page.keyboard.press('Enter');
        await page.keyboard.press('Enter');
      } else await page.mouse.dblclick(site.x, site.y);
      const r = await started;
      expect(r.status(), await r.text()).toBe(201);
      const view = (await r.json()).folder_agent;
      routes[folder] = view.route;
      const receipt = page.locator('[data-creation-map-status]');
      await expect(receipt).toContainText(folder);
      if (folder === 'Downloads') {
        await expect(receipt).toContainText('position was not saved');
        await page.screenshot({ path: join(evidence, 'layout-retry.png') });
        await receipt.getByRole('button', { name: 'Retry position' }).click();
      }
      await expect(receipt).toContainText('chosen spot');
      expect(starts).toHaveLength(before + 1);
      const after = await resources();
      expect(after.workspaces.filter(id => !original.workspaces.includes(id))).toEqual([
        view.workspace_id
      ]);
      expect(after.agents.filter((n: string) => !original.agents.includes(n))).toEqual([
        `${folder} lead`
      ]);
      expect(after.tickets.filter((id: string) => !original.tickets.includes(id))).toEqual([
        view.ticket_id
      ]);
      expect(starts.at(-1)).toMatchObject({ brief: goal, hire: { name: `${folder} lead` } });
      expect(
        (await (await request.get('/api/workspace-map/layout')).json()).layout.positions[
          view.workspace_id
        ]
      ).toEqual(point);
      await page.reload();
      await expect(page.locator(`.ws-map-tile[data-ws-id="${view.workspace_id}"]`)).toHaveAttribute(
        'style',
        new RegExp(`left:${point.x}px;top:${point.y}px`)
      );
    }
    const dismissChat = async () => {
      const close = page.getByRole('button', { name: 'Close personal assistant', exact: true });
      if (await close.isVisible()) await close.click();
    };
    const writes: string[] = [];
    page.on('request', req => {
      if (req.method() !== 'GET' && req.url().includes('/file-janitor/'))
        writes.push(new URL(req.url()).pathname);
    });
    // A folder hire has no guided-creation receipt. Read its original report
    // on the map: the interview belongs beside it, not in the overflow queue.
    await page.goto(`${routes.Documents}?mode=map`);
    await dismissChat();
    const balloon = page.locator('.commander-balloon:visible');
    if (!(await balloon.isVisible()))
      await page.locator('.commander-balloon-line:visible').first().click();
    const mapReport = balloon.locator('.folder-agent-card--report');
    if (!(await mapReport.isVisible()))
      await balloon.getByRole('button', { name: /and \d+ more/ }).click();
    await expect(mapReport).toBeVisible();
    const invite = balloon.getByRole('button', { name: 'Tell me how you organize' });
    await expect(invite).toBeVisible();
    await balloon.screenshot({ path: join(evidence, 'existing-documents-interview.png') });
    await invite.click();
    const dialog = page.locator('#workspaceDocumentsLook');
    await expect(dialog.getByRole('textbox')).toBeFocused();
    await dialog.getByRole('textbox').fill('I keep loose notes until I finish them.');
    await dialog.getByRole('button', { name: 'Review wording' }).click();
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toContainText('Saved in workspace Memory');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(invite).toBeHidden();
    await page.goto(`${routes.Documents}?mode=details`);
    await dismissChat();
    await page.locator('[data-cmd-documents-manager]').click();
    await dialog.getByRole('button', { name: 'Tell me how you organize' }).click();
    await expect(dialog).toContainText('I keep loose notes until I finish them.');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    expect(starts).toHaveLength(2);
    await page.getByRole('button', { name: 'Open in chat', exact: true }).click();
    const report = page.locator('.folder-agent-card--report:visible');
    await expect(report.getByRole('button', { name: 'Build a Filing station' })).toBeVisible();
    const findings = await report
      .locator('.folder-agent-card__facts, .folder-agent-card__what')
      .allTextContents();
    expect(findings.length).toBeGreaterThan(0);
    await page.goto(`${routes.Documents}?mode=map`);
    await dismissChat();
    const buildLabel = 'Build a Filing station';
    await (await commanderOffer(page, buildLabel)).click();
    const panel = page.getByRole('dialog', { name: 'Filing', exact: true });
    // Hold the real request at admission to see what the already-open Commander says.
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route('**/file-janitor/prepare-review?station=build', async route => {
      await held;
      await route.continue();
    });
    const prepared = page.waitForResponse(r =>
      new URL(r.url()).pathname.endsWith('/prepare-review')
    );
    await panel.getByRole('button', { name: 'Build the station', exact: true }).click();
    const bubble = page.locator('.commander-balloon:visible');
    try {
      await expect(bubble).toContainText('Building Filing station');
      await expect(bubble.getByRole('button', { name: buildLabel })).toHaveCount(0);
      await page.screenshot({ path: join(evidence, 'building-station.png') });
    } finally {
      release();
    }
    expect((await prepared).ok()).toBeTruthy();
    if (await panel.isVisible())
      await panel
        .getByRole('button', { name: /Back to map|Close Filing/ })
        .first()
        .click();
    const openLabel = 'Open Filing station';
    const open = await commanderOffer(page, openLabel);
    await expect(bubble.getByRole('button', { name: 'Not now', exact: true })).toHaveCount(0);
    await page.screenshot({ path: join(evidence, 'commander-open.png') });
    await open.click();
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Build the station', exact: true })).toHaveCount(
      0
    );
    await page.goto(`${routes.Documents}?mode=details`);
    await dismissChat();
    await page.getByRole('button', { name: 'Open in chat', exact: true }).click();
    await expect(report.getByRole('button', { name: openLabel })).toBeVisible();
    expect(
      await report.locator('.folder-agent-card__facts, .folder-agent-card__what').allTextContents()
    ).toEqual(findings);
    await page.screenshot({ path: join(evidence, 'report-open.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      for (const key of ['data-theme', 'data-bs-theme'])
        document.documentElement.setAttribute(key, 'dark');
    });
    const reportOpen = report.getByRole('button', { name: openLabel });
    await reportOpen.scrollIntoViewIfNeeded();
    await expect(reportOpen).toBeInViewport();
    await page.screenshot({ path: join(evidence, 'report-open-narrow-dark.png') });
    await report.getByRole('button', { name: openLabel }).click();
    await expect(panel).toBeVisible();
    expect(writes.filter(path => /\/(prepare-review|scan|setup|apply)$/.test(path))).toHaveLength(
      1
    );
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.goto(`${routes.Downloads}?mode=map`);
    await dismissChat();
    await expect(page.locator('[data-cmd-documents-manager]')).toHaveCount(0);
    await commanderOffer(page, buildLabel);
    await expect(bubble.getByRole('button', { name: 'Not now', exact: true })).toBeVisible();
    await page.screenshot({ path: join(evidence, 'downloads-eligible.png') });
  } finally {
    await stop();
  }
});
