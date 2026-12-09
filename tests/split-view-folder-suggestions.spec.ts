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
// Fixture and live runs keep their evidence apart: a fixture shot is not
// evidence that a live model ran.
const evidence = join(
  'tasks/evidence-downloads-agent-folder-proposals',
  process.env.ORI_SUGGESTION_FIXTURE_PORT
    ? 'fixture'
    : `live-${process.env.ORI_SUGGESTION_LIVE_PROVIDER || 'claude'}`
);
const fixturePort = Number(process.env.ORI_SUGGESTION_FIXTURE_PORT);
const model = process.env.ORI_SUGGESTION_LIVE_MODEL || (fixturePort ? 'claude-fixture' : '');
const provider = process.env.ORI_SUGGESTION_LIVE_PROVIDER || 'claude';
let fixtureStay = false;
// The fixture lead's one-line reason for each destination it uses.
function reasonsFor(revision: boolean): Record<string, string> {
  if (fixtureStay) return { '': 'None of these names gives a clue.' };
  if (revision)
    return { Invoices: 'Both are Acme invoices.', '': 'No existing folder fits these.' };
  return {
    Invoices: 'Both are Acme invoices.',
    'Kyoto trip': 'Both are for the same Kyoto trip.',
    '': 'scan-008 gives nothing to go on.'
  };
}
const fixture = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  if (!req.url?.startsWith('/v1/messages')) {
    res.writeHead(404).end();
    return;
  }
  const turn = JSON.parse(body);
  const input = JSON.parse(turn.messages[0].content[0].text);
  // A reply revises the draft: the same selection, the current draft and the
  // person's words, and nothing else (no conversation, no other files).
  const revision = 'instruction' in input;
  const keys = revision
    ? ['current_proposal', 'existing_folders', 'files', 'instruction']
    : ['existing_folders', 'files'];
  const valid =
    turn.messages.length === 1 &&
    JSON.stringify(turn.system).includes('name: suggest-folders') &&
    !turn.tools?.length &&
    JSON.stringify(Object.keys(input).sort()) === JSON.stringify(keys) &&
    JSON.stringify(input.files.map(f => f.name).sort()) === JSON.stringify([...selected].sort()) &&
    input.existing_folders.includes('Invoices') &&
    (!revision ||
      (input.instruction === 'Only use existing folders' &&
        selected.every(file => typeof input.current_proposal[file] === 'string')));
  if (!valid) {
    res.writeHead(400).end();
    return;
  }
  const content = Object.fromEntries(
    selected.map((file, i) => [
      file,
      revision
        ? input.current_proposal[file] === 'Invoices'
          ? 'Invoices'
          : ''
        : fixtureStay
          ? ''
          : i < 2
            ? 'Invoices'
            : i < 4
              ? 'Kyoto trip'
              : ''
    ])
  );
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify({
      id: 'fixture',
      type: 'message',
      role: 'assistant',
      model: 'claude-fixture',
      content: [
        { type: 'text', text: JSON.stringify({ choices: content, reasons: reasonsFor(revision) }) }
      ],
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
// The lead's chat drawer: the transcript and the proposal's card in it.
function chat(page: Page) {
  const transcript = page.locator('#homeAssistantConversation');
  return { transcript, card: transcript.locator('[data-folder-proposal-card]') };
}

async function downloads(page: Page, live: boolean | string = false) {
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
    // A string names a provider this profile cannot use for the lead.
    await post('/api/agents', {
      name,
      model: typeof live === 'string' ? 'unusable-model' : model,
      llm_provider: typeof live === 'string' ? live : provider
    });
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

test('a lead with an unusable model keeps the selection for manual filing', async ({ page }) => {
  const { dir, start, panel } = await downloads(page, 'not-a-provider');
  const { card } = chat(page);
  await start.press('Enter');
  await expect(panel.getByRole('heading', { name: 'Choose folders' })).toBeVisible({
    timeout: 20000
  });
  await expect(panel.locator('[data-guide]')).toContainText('Nothing moved.');
  await expect(card).toContainText('No proposal.');
  await expect(card).toContainText('Choose folders in Files');
  await expect(card).not.toContainText('will move');
  await expect(panel.getByRole('button', { name: 'Move 0 files' })).toBeDisabled();
  await card.screenshot({ path: join(evidence, 'unavailable-card.png') });
  expect(readdirSync(dir).sort()).toEqual([...selected, 'Invoices', 'Installer.dmg'].sort());
});

test('one proposal in two views: discussed in chat, applied in Files', async ({ page }) => {
  test.skip(!model, 'requires a configured live or local fixture model');
  test.setTimeout(240000);
  const { dir, start, panel, host } = await downloads(page, true);
  const { transcript, card } = chat(page);
  const untouched = [...selected, 'Invoices', 'Installer.dmg'].sort();
  await start.press('Enter');
  // The click asks once; the card follows the request beside Files.
  await expect(card).toContainText('Requested from Files · 5 files selected');
  await expect(transcript).toContainText(
    'Suggest folders for the 5 files I selected in Downloads.'
  );
  await expect(card).toContainText('Ready to review', { timeout: 70000 });
  await expect(card).toContainText('4 will move · 1 will stay');
  await expect(panel.locator('[data-summary]')).toHaveText('4 will move · 1 will stay');
  await expect(card).toContainText('New folder');
  // The lead says why, in both views and in its message. A live model's
  // words vary; the fixture's are exact.
  if (fixturePort) {
    await expect(card).toContainText('Both are Acme invoices.');
    await expect(panel.locator('.wf-group-reason').first()).toHaveText('Both are Acme invoices.');
    await expect(transcript).toContainText('— Both are Acme invoices.');
  } else {
    await expect(card.locator('.folder-proposal-reason').first()).not.toBeEmpty();
    await expect(panel.locator('.wf-group-reason').first()).not.toBeEmpty();
  }
  await expect(transcript).not.toContainText('Installer');
  await page.screenshot({ path: join(evidence, '01-asked.png') });

  // A reply in chat revises the same proposal; Files shows it too.
  await card.getByRole('textbox').fill('Only use existing folders');
  await card.getByRole('button', { name: 'Send' }).click();
  await expect(card).toContainText('2 will move · 3 will stay', { timeout: 70000 });
  await expect(panel.locator('[data-summary]')).toHaveText('2 will move · 3 will stay');
  await expect(card).not.toContainText('New folder');
  if (fixturePort) await expect(card).toContainText('No existing folder fits these.');
  await expect(transcript).toContainText('Only use existing folders');
  await page.screenshot({ path: join(evidence, '02-revised.png') });

  // An edit in Files updates the card, with no model call.
  await panel.getByRole('button', { name: selected[0], exact: true }).press('Enter');
  await panel
    .getByRole('combobox', { name: `Destination for ${selected[0]}`, exact: true })
    .selectOption({ label: 'Leave in Downloads' });
  await expect(panel.getByRole('button', { name: 'Move 1 file' })).toBeEnabled();
  await expect(card).toContainText('1 will move · 4 will stay');
  expect(readdirSync(dir).sort()).toEqual(untouched);
  expect(readdirSync(join(dir, 'Invoices'))).toEqual([]);
  await page.screenshot({ path: join(evidence, '03-edited.png') });

  // Only Files moves; the chat reports what actually happened.
  await panel.getByRole('button', { name: 'Move 1 file' }).press('Enter');
  await expect(host.locator('.wf-undo-line')).toContainText('Moved 1 item');
  expect(readdirSync(join(dir, 'Invoices'))).toEqual([selected[1]]);
  await expect(card).toContainText('Files moved 1 file · 4 stayed');
  await expect(card).not.toContainText('Review in Files');
  await expect(card.getByRole('textbox')).toHaveCount(0);
  await expect(transcript).toContainText('Files moved 1 file and left 4 files in Downloads');
  await page.screenshot({ path: join(evidence, '04-moved.png') });

  await page.reload();
  await host.getByRole('button', { name: 'Undo', exact: true }).press('Enter');
  await expect(host.locator('.wf-trash-status')).toContainText('Put back 1 item');
  expect(readdirSync(dir).sort()).toEqual(untouched);
  await page.screenshot({ path: join(evidence, '05-undone.png') });
});

test('downloads checked in Split view can ask the lead for folders', async ({ page }) => {
  test.skip(!fixturePort, 'deterministic model fixture');
  const { host, panel } = await downloads(page, true);
  const { card } = chat(page);
  // Move to… opens the manual Split view with the same five files checked.
  await host.locator('[data-move-picked]').press('Enter');
  const left = panel.getByRole('region', { name: 'Left pane' });
  const right = panel.getByRole('region', { name: 'Right pane' });
  await expect(left.getByRole('checkbox', { checked: true })).toHaveCount(5);
  const suggest = left.getByRole('button', { name: 'Suggest folders…' });
  await expect(suggest).toBeVisible();
  await expect(right.getByRole('button', { name: 'Suggest folders…' })).toBeHidden();
  // A folder is not a download to file: the button goes while one is checked.
  await left.getByRole('checkbox', { name: 'Select Invoices', exact: true }).check();
  await expect(suggest).toBeHidden();
  await left.getByRole('checkbox', { name: 'Select Invoices', exact: true }).uncheck();
  await expect(suggest).toBeVisible();
  await suggest.scrollIntoViewIfNeeded();
  await panel.locator('.wf-split-pair').screenshot({ path: join(evidence, 'split-suggest.png') });
  await suggest.press('Enter');
  // The manual view gives way to the proposal for the same five files.
  await expect(panel.getByRole('heading', { name: 'Suggested folders' })).toBeVisible();
  await expect(panel.locator('[data-summary]')).toHaveText('4 will move · 1 will stay');
  await expect(panel.getByRole('button', { name: 'Move 4 files' })).toBeEnabled();
  await expect(card).toContainText('Requested from Files · 5 files selected');
  await expect(card).toContainText('Ready to review');
  await page.screenshot({ path: join(evidence, 'split-suggest-proposal.png') });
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
  // A phone has no room for both views: the chat waits behind "Open in chat"
  // instead of covering Files.
  await expect(panel.getByRole('button', { name: 'Open in chat' })).toBeVisible();
  await expect(chat(page).card).toBeHidden();
  await panel.getByRole('button', { name: 'Move 3 files' }).click({ trial: true });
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
  await page.screenshot({ path: join(evidence, 'applied.png') });
  await page.reload();
  await host.getByRole('button', { name: 'Undo', exact: true }).press('Enter');
  await expect(host.locator('.wf-trash-status')).toContainText('Put back 3 items');
  expect(readdirSync(dir).sort()).toEqual([...selected, 'Invoices', 'Installer.dmg'].sort());
  expect(readdirSync(join(dir, 'Invoices'))).toEqual([]);
  await page.screenshot({ path: join(evidence, 'undone.png') });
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
  await page.screenshot({ path: join(evidence, 'refusals.png') });
});
