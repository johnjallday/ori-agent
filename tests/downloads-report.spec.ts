import { test, expect } from '@playwright/test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_SANDBOX;
const model = process.env.ORI_REPORT_MODEL;
const evidence = 'tasks/evidence-downloads-asks-where';
test.skip(
  !sandbox || process.platform !== 'darwin' || !model,
  'requires a disposable split-profile Mac server and a Claude API lead'
);

test('the Downloads report opens Files on the current review', async ({ page }) => {
  test.setTimeout(180000);
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const post = async (url: string, data: unknown) => {
    const r = await page.request.post(url, { data });
    expect(r.ok(), `${url}: ${r.status()}`).toBe(true);
    return r.json();
  };
  const src = join(sandbox!, 'home/Downloads');
  const docs = join(sandbox!, 'home/Documents');
  const names = [
    'Acme contract.pdf',
    'Receipt 1.pdf',
    'Receipt 2.pdf',
    'Receipt 3.pdf',
    'Demos notes.txt',
    'demo.wav',
    'Notes.md',
    'scan.png',
    'photo.jpg',
    'itinerary.txt',
    'Tickets.csv'
  ];
  for (const sub of ['Archive', 'Photos', 'Project'])
    mkdirSync(join(src, sub), { recursive: true });
  writeFileSync(join(src, 'Project/go.mod'), 'module acme');
  for (const sub of ['Contracts', 'Receipts', 'Music/Demos'])
    mkdirSync(join(docs, sub), { recursive: true });
  for (const name of names) writeFileSync(join(src, name), name);
  await post('/api/workspaces', { name: 'Test library', blank: true });
  await post('/api/agents', { name: 'Downloads Manager', llm_provider: 'claude', model });
  const { folder } = await post('/api/workspaces', {
    name: 'Downloads desk',
    entry_agent_name: 'Downloads Manager'
  });
  const base = `/api/workspaces/${folder.id}/directories`;
  const { directory } = await post(base, { name: 'Downloads', path: src });
  await post(base, { name: 'Documents', path: docs });
  const links = `/api/personal-assistant/folder-agent/${folder.id}/links`;
  await post(`${links}/${directory.id}/look`, {});
  await expect
    .poll(async () => (await (await page.request.get(links)).json()).folder_agents?.[0]?.state, {
      timeout: 90000
    })
    .toBe('reported');
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', route =>
    route.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  await page.setViewportSize({ width: 820, height: 850 });
  await page.goto(`/workspaces/${folder.folder_slug}?mode=map`);
  const files = page.locator('#workspace-files-view');
  const openReport = async () => {
    await files
      .getByRole('treeitem', { name: /^Downloads Linked folder/ })
      .first()
      .click();
    await files.getByRole('button', { name: 'View report' }).press('Enter');
  };
  let suggestions = 0;
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/suggest-folders')) suggestions++;
  });
  const building = page.locator(`[data-cmd-hq-station="folder:${directory.id}"]`).first();
  await building.click();
  const report = page.locator('dialog.linked-look-report');
  await expect(report).toContainText('11 loose files');
  await expect(report).toContainText('and 5 more');
  const moveQuestion = report.getByText('Where would you like to move these files?', {
    exact: true
  });
  await expect(moveQuestion).toBeVisible();
  await expect(report.getByText('Keep the folder as it is')).toHaveCount(0);
  await expect(report.getByText(/Organize loose files/)).toHaveCount(0);
  await expect(report.locator('details').filter({ hasText: 'Also inside:' })).not.toHaveAttribute(
    'open',
    ''
  );
  await report.screenshot({ path: join(evidence, 'report.png') });
  await page.keyboard.press('Escape');
  await expect
    .poll(async () => (await (await page.request.get(links)).json()).folder_agents[0].state)
    .toBe('kept');
  await page.locator('[data-cmd-view-mode="files"]').first().click();
  await openReport();
  await report.getByRole('button', { name: 'Choose a folder…' }).press('Enter');
  await page
    .getByRole('dialog', { name: 'Choose a folder', exact: true })
    .getByRole('button', { name: 'Cancel' })
    .press('Enter');
  await expect(report).toBeVisible();
  expect(suggestions).toBe(0);
  await report.getByRole('button', { name: 'Save to Memory' }).press('Enter');
  await expect(report).toContainText('Saved what Downloads is in Memory', { timeout: 15000 });
  await report.screenshot({ path: join(evidence, 'remembered.png') });
  await report.getByRole('button', { name: 'Documents', exact: true }).press('Enter');
  const panel = files.getByRole('region', { name: 'Split view', exact: true });
  await expect(panel).toContainText('11 selected');
  await expect(panel).toContainText('Suggested folders in Documents', { timeout: 70000 });
  await expect(panel.locator('[data-guide]')).toContainText('suggested these folders', {
    timeout: 70000
  });
  expect(suggestions).toBe(1);
  await panel.screenshot({ path: join(evidence, 'review.png') });
  const move = panel.locator('[data-apply]');
  await expect(move).toBeEnabled();
  const moved = Number((await move.innerText()).match(/\d+/)?.[0]);
  await move.press('Enter');
  await expect(files.locator('.wf-undo-line')).toContainText(`Moved ${moved} item`);
  await openReport();
  const result = `${moved} file${moved === 1 ? '' : 's'} moved to Documents`;
  await expect(report).toContainText(result);
  await expect(moveQuestion).toHaveCount(0);
  await report.screenshot({ path: join(evidence, 'after-move.png') });
  await report.getByRole('button', { name: 'Close', exact: true }).press('Enter');
  writeFileSync(join(src, 'Arrival.txt'), 'a new download');
  await openReport();
  await expect(report).toContainText('1 new file');
  await expect(report).toContainText(result);
  await report.screenshot({ path: join(evidence, 'new-arrival.png') });
  await report.getByRole('button', { name: 'Undo in Files' }).press('Enter');
  expect(names.filter(n => !existsSync(join(src, n))).length).toBe(moved);
  await files.getByRole('button', { name: 'Undo', exact: true }).press('Enter');
  await expect(files.locator('.wf-trash-status')).toContainText(`Put back ${moved} item`);
  expect(names.every(n => existsSync(join(src, n)))).toBe(true);
  await openReport();
  await expect(report).toContainText('12 loose files');
  await expect(report.getByRole('button', { name: 'Undo in Files' })).toHaveCount(0);
  await report.screenshot({ path: join(evidence, 'undone.png') });
  // The report is not authority to submit its old names. Use the same typed
  // dialog as Files (no native desktop side effects in the sandbox).
  await report.getByRole('button', { name: 'Choose a folder…' }).press('Enter');
  const picker = page.getByRole('dialog', { name: 'Choose a folder', exact: true });
  for (const name of [...names, 'Arrival.txt'])
    renameSync(join(src, name), join(src, 'Archive', name));
  await picker.getByLabel('or paste a folder path').fill(docs);
  await picker.getByRole('button', { name: 'Use this path' }).press('Enter');
  await expect(report).toBeHidden();
  await expect(files.locator('.wf-trash-status')).toHaveText('No loose files in Downloads now.');
  expect(suggestions).toBe(1);
});
