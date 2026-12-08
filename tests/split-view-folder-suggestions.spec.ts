import { test, expect, type Page } from '@playwright/test';
import {
  existsSync,
  renameSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync
} from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, sep } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';

test.skip(
  process.platform !== 'darwin' || !process.env.ORI_SANDBOX,
  'requires a disposable local Mac Files server'
);

const selected = [
  'Acme invoice 101.pdf',
  'Acme invoice 102.pdf',
  'Kyoto trip itinerary.pdf',
  'Kyoto trip tickets.pdf',
  'scan-008.pdf'
];
const evidence = 'tasks/evidence-split-view-folder-suggestions';
const fixturePort = Number(process.env.ORI_SUGGESTION_FIXTURE_PORT);
const model = process.env.ORI_SUGGESTION_LIVE_MODEL || (fixturePort ? 'claude-fixture' : '');
const provider = process.env.ORI_SUGGESTION_LIVE_PROVIDER || 'claude';
let fixtureStay = false;
const fixture = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  if (!req.url?.startsWith('/v1/messages')) {
    res.writeHead(404).end();
    return;
  }
  const turn = JSON.parse(body);
  const input = JSON.parse(turn.messages[0].content[0].text);
  const valid =
    JSON.stringify(turn.system).includes('name: suggest-folders') &&
    !turn.tools?.length &&
    JSON.stringify(input.files.map(f => f.name).sort()) === JSON.stringify([...selected].sort()) &&
    input.existing_folders.includes('Invoices');
  if (!valid) {
    res.writeHead(400).end();
    return;
  }
  const content = Object.fromEntries(
    selected.map((file, i) => [
      file,
      fixtureStay ? '' : i < 2 ? 'Invoices' : i < 4 ? 'Kyoto trip' : ''
    ])
  );
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify({
      id: 'fixture',
      type: 'message',
      role: 'assistant',
      model: 'claude-fixture',
      content: [{ type: 'text', text: JSON.stringify(content) }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 100, output_tokens: 50 }
    })
  );
});
test.beforeAll(async () => {
  if (fixturePort) {
    expect(process.env.ANTHROPIC_BASE_URL).toBe(`http://127.0.0.1:${fixturePort}`);
    await new Promise<void>((ok, fail) =>
      fixture.once('error', fail).listen(fixturePort, '127.0.0.1', ok)
    );
  }
});
test.afterAll(async () => {
  if (fixture.listening) await new Promise<void>(ok => fixture.close(() => ok()));
});
async function downloads(page: Page, live = false) {
  const post = async (url: string, data: unknown) => {
    const res = await page.request.post(url, { data });
    expect(res.ok(), `${url}: ${res.status()}`).toBe(true);
    return res.json();
  };
  const sandbox = realpathSync(process.env.ORI_SANDBOX!);
  expect(readFileSync(join(sandbox, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const name = `Sorter ${Date.now()}`;
  if (live) {
    // Establish the disposable workspace library before creating its first shared agent.
    await post('/api/workspaces', { name: `Fixture library ${Date.now()}`, blank: true });
    await post('/api/agents', { name, model, llm_provider: provider });
  }
  const { folder } = await post('/api/workspaces', {
    name: `Downloads desk ${Date.now()}`,
    ...(live ? { entry_agent_name: name } : { blank: true })
  });
  const { output_dir } = await (
    await page.request.get(`/api/workspaces/${folder.id}/output-dir`)
  ).json();
  expect(realpathSync(dirname(output_dir)).startsWith(sandbox + sep)).toBe(true);
  const dir = join(mkdtempSync(join(sandbox, 'desk-')), 'Downloads');
  mkdirSync(join(dir, 'Invoices'), { recursive: true });
  for (const file of [...selected, 'Installer.dmg']) writeFileSync(join(dir, file), file);
  await post(`/api/workspaces/${folder.id}/directories`, { name: 'Downloads', path: dir });
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', route =>
    route.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  await page.goto(`/workspaces/${folder.folder_slug}?mode=files`);
  await page.waitForFunction(() => !!(window as any).workspaceDetail?.commanderPresenter);
  const host = page.locator('#workspace-files-view');
  for (const file of selected)
    await host
      .getByRole('treeitem', { name: file, exact: true })
      .click({ modifiers: ['ControlOrMeta'] });
  const start = host.locator('[data-suggest-picked]');
  const panel = host.getByRole('region', { name: 'Split view', exact: true });
  return { dir, host, start, panel };
}

test('unavailable suggestion preserves the selected downloads for manual Move to', async ({
  page
}) => {
  const { dir, host, start, panel } = await downloads(page);
  await start.press('Enter');
  await expect(panel.getByRole('heading', { name: 'Choose folders' })).toBeVisible();
  await expect(panel.locator('[data-guide]')).toContainText(
    'Nothing moved. Choose destinations here'
  );
  await expect(panel.getByRole('button', { name: 'Move 0 files' })).toBeDisabled();
  await panel.getByRole('button', { name: selected[0], exact: true }).press('Enter');
  await panel
    .getByRole('combobox', { name: `Destination for ${selected[0]}`, exact: true })
    .selectOption({ label: 'Invoices' });
  await expect(panel.getByRole('button', { name: 'Move 1 file' })).toBeEnabled();
  expect(readdirSync(join(dir, 'Invoices'))).toEqual([]);
  await panel.screenshot({ path: join(evidence, 'unavailable.png') });
  await panel.getByRole('button', { name: 'Move to…' }).press('Enter');
  await expect(
    panel.getByRole('region', { name: 'Left pane' }).getByRole('checkbox', { checked: true })
  ).toHaveCount(5);
  await panel.getByRole('button', { name: 'Done' }).click();
  await expect(host.getByRole('heading', { name: '5 selected' })).toBeVisible();
  expect(readdirSync(join(dir, 'Invoices'))).toEqual([]);
});

test('the lead can recommend leaving every file in place', async ({ page }) => {
  test.skip(!fixturePort, 'deterministic model fixture');
  const { start, panel } = await downloads(page, true);
  fixtureStay = true;
  try {
    await start.press('Enter');
    await expect(panel.locator('[data-guide]')).toContainText(
      /Sorter .* suggested leaving these files in place/
    );
    await expect(panel.getByRole('button', { name: 'Move 0 files' })).toBeDisabled();
    await expect(
      panel.getByRole('button', { name: 'Change folder for Leave in Downloads' })
    ).toBeEnabled();
  } finally {
    fixtureStay = false;
  }
});

test('editing a proposal on a phone changes only the preview', async ({ page }) => {
  test.skip(!fixturePort, 'deterministic model fixture');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  const { dir, start, panel, host } = await downloads(page, true);
  await start.press('Enter');
  const file = panel.getByRole('button', { name: selected[3], exact: true });
  await expect(panel.locator('[data-summary]')).toHaveText('4 will move · 1 will stay');
  await file.press('Enter');
  await expect(panel.locator('[data-highlight]')).toContainText('Kyoto trip');
  await panel
    .getByRole('combobox', { name: `Destination for ${selected[3]}`, exact: true })
    .selectOption({ label: 'Leave in Downloads' });
  await expect(panel.getByRole('button', { name: 'Move 3 files' })).toBeVisible();
  const panes = panel.locator('.wf-split-pane');
  const [left, right] = await panes.evaluateAll(nodes =>
    nodes.map(n => n.getBoundingClientRect().toJSON())
  );
  expect(right.top).toBeGreaterThanOrEqual(left.bottom - 1);
  await panel.screenshot({ path: join(evidence, 'adjusted-phone.png') });
  await panel.locator('[data-groups]').dispatchEvent('drop');
  for (const folder of ['Invoices', 'Kyoto trip']) {
    await panel.getByRole('button', { name: `Change folder for ${folder}` }).press('Enter');
    await panel
      .getByRole('combobox', { name: 'Destination for group', exact: true })
      .selectOption({ label: 'Leave in Downloads' });
  }
  await expect(panel.getByRole('button', { name: 'Move 0 files' })).toBeDisabled();
  await expect(panel.locator('[data-summary]')).toHaveText('0 will move · 5 will stay');
  await page.keyboard.press('Escape');
  await expect(host.getByRole('treeitem', { selected: true })).toHaveCount(5);
  await expect(start).toBeFocused();
  expect(readdirSync(dir).sort()).toEqual([...selected, 'Invoices', 'Installer.dmg'].sort());
});

test('one reviewed move and reload Undo cover both destinations', async ({ page }) => {
  test.skip(!model, 'requires a configured live or local fixture model');
  test.setTimeout(120000);
  const { dir, start, panel, host } = await downloads(page, true);
  await start.press('Enter');
  await expect(panel.getByRole('status')).not.toContainText('Asking', { timeout: 70000 });
  await expect(panel.getByRole('status')).toHaveText('4 will move · 1 will stay');
  await expect(panel.locator('[data-guide]')).toContainText(
    /Sorter .* suggested these destinations/
  );
  await expect(panel).toContainText('Invoices');
  await expect(panel).toContainText('New folder');
  await expect(panel).not.toContainText('Installer');
  await panel.screenshot({ path: join(evidence, 'agent-preview.png') });
  const leaveOne = async () => {
    await panel.getByRole('button', { name: selected[3], exact: true }).press('Enter');
    await panel
      .getByRole('combobox', { name: `Destination for ${selected[3]}`, exact: true })
      .selectOption({ label: 'Leave in Downloads' });
    await expect(panel.getByRole('button', { name: 'Move 3 files' })).toBeEnabled();
  };
  await leaveOne();
  await panel.getByRole('button', { name: 'Cancel' }).press('Enter');
  expect(readdirSync(dir).sort()).toEqual([...selected, 'Invoices', 'Installer.dmg'].sort());
  await expect(host.getByRole('treeitem', { selected: true })).toHaveCount(5);
  await start.press('Enter');
  await expect(panel.locator('[data-summary]')).not.toContainText('Asking', { timeout: 70000 });
  await leaveOne();
  const trip = await panel
    .locator('.wf-proposed-group')
    .filter({ hasText: selected[2] })
    .locator('strong')
    .innerText();
  await panel.getByRole('button', { name: 'Move 3 files' }).press('Enter');
  await expect(host.locator('.wf-undo-line')).toContainText('Moved 3 items');
  expect(readdirSync(join(dir, 'Invoices')).sort()).toEqual(selected.slice(0, 2));
  expect(readdirSync(join(dir, trip))).toEqual([selected[2]]);
  expect(readdirSync(dir).sort()).toEqual(
    ['Invoices', trip, ...selected.slice(3), 'Installer.dmg'].sort()
  );
  await host.screenshot({ path: join(evidence, 'applied.png') });
  await page.reload();
  await host.getByRole('button', { name: 'Undo', exact: true }).press('Enter');
  await expect(host.locator('.wf-trash-status')).toContainText('Put back 3 items');
  expect(readdirSync(dir).sort()).toEqual([...selected, 'Invoices', 'Installer.dmg'].sort());
  expect(readdirSync(join(dir, 'Invoices'))).toEqual([]);
  await host.screenshot({ path: join(evidence, 'undone.png') });
});

test('a collision and a replaced original stay behind', async ({ page }) => {
  test.skip(!model, 'requires a configured live or local fixture model');
  test.setTimeout(90000);
  const { dir, start, panel, host } = await downloads(page, true);
  await start.press('Enter');
  const apply = panel.getByRole('button', { name: 'Move 4 files' });
  await expect(apply).toBeEnabled({ timeout: 70000 });
  const trip = await panel
    .locator('.wf-proposed-group')
    .filter({ hasText: selected[2] })
    .locator('strong')
    .innerText();
  const original = join(dir, selected[2]);
  renameSync(original, original + '.old');
  writeFileSync(original, 'replacement');
  writeFileSync(join(dir, 'Invoices', selected[0]), 'prior invoice');
  await apply.click();
  const status = host.locator('.wf-trash-status');
  await expect(status).toContainText('Moved 2 of 5');
  await expect(status).toContainText('Nothing was replaced');
  await expect(status).toContainText('original changed');
  expect(readFileSync(original, 'utf8')).toEqual('replacement');
  expect(existsSync(join(dir, trip, selected[2]))).toBe(false);
  expect(readFileSync(join(dir, 'Invoices', selected[0]), 'utf8')).toEqual('prior invoice');
  await host.screenshot({ path: join(evidence, 'refusals.png') });
});
