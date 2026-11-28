import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { abandonOpenBuild, prepareFolderCreationRuntime } from './helpers/folder-first-runtime';
import { startJanitorBuildModel } from './helpers/janitor-build-model';

// Run with e2e-fresh, split HOME, and the loopback model fixture. No live provider.
const sandbox = process.env.ORI_FOLDER_PLACEMENT_SANDBOX || '';
const evidence = 'tasks/evidence-folder-workspace-placement-and-filing-state';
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
    const starts: any[] = [];
    page.on('request', req => {
      if (req.url().endsWith('/folder-agent/start')) starts.push(req.postDataJSON());
    });
    for (const folder of ['Documents', 'Downloads']) {
      await abandonOpenBuild(request);
      await page.goto('/?view=map');
      const vp = page.locator('[data-ws-map-viewport]:visible');
      await expect(vp).toBeVisible();
      await page.locator('#cockpitCreateWorkspaceBtn').click();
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
      const receipt = page.locator('[data-creation-map-status]');
      await expect(receipt).toContainText(folder);
      if (folder === 'Downloads') {
        await expect(receipt).toContainText('position was not saved');
        await page.screenshot({ path: join(evidence, 'layout-retry.png') });
        await receipt.getByRole('button', { name: 'Retry position' }).click();
      }
      await expect(receipt).toContainText('chosen spot');
      expect(starts).toHaveLength(before + 1);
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
  } finally {
    await stop();
  }
});
