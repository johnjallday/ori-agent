import { test, expect, type Locator, type Page } from '@playwright/test';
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
  'tasks/evidence-suggest-folders-chosen-folder',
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
  // person's words, and nothing else (no conversation, no other files). A
  // chosen folder adds its name, and its folders replace Downloads' own.
  const revision = 'instruction' in input;
  const chosen = 'chosen_folder' in input;
  const keys = [
    ...(chosen ? ['chosen_folder'] : []),
    ...(revision ? ['current_proposal'] : []),
    'existing_folders',
    'files',
    ...(revision ? ['instruction'] : [])
  ];
  const folders = chosen
    ? input.chosen_folder === 'Documents' &&
      JSON.stringify(input.existing_folders) ===
        JSON.stringify(['Contracts', 'Music', 'Receipts', 'Music/Demos'])
    : input.existing_folders.includes('Invoices');
  const valid =
    turn.messages.length === 1 &&
    JSON.stringify(turn.system).includes('name: suggest-folders') &&
    !turn.tools?.length &&
    JSON.stringify(Object.keys(input).sort()) === JSON.stringify(keys) &&
    JSON.stringify(input.files.map(f => f.name).sort()) === JSON.stringify([...selected].sort()) &&
    folders &&
    (!revision ||
      (input.instruction === 'Only use existing folders' &&
        selected.every(file => typeof input.current_proposal[file] === 'string')));
  if (!valid) {
    res.writeHead(400).end();
    return;
  }
  const existing = chosen ? 'Receipts' : 'Invoices';
  const content = Object.fromEntries(
    selected.map((file, i) => [
      file,
      revision
        ? input.current_proposal[file] === existing
          ? existing
          : ''
        : fixtureStay
          ? ''
          : i < 2
            ? existing
            : i < 4
              ? 'Kyoto trip'
              : ''
    ])
  );
  const reasons = reasonsFor(revision);
  if (chosen && reasons.Invoices) {
    reasons.Receipts = reasons.Invoices;
    delete reasons.Invoices;
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify({
      id: 'fixture',
      type: 'message',
      role: 'assistant',
      model: 'claude-fixture',
      content: [{ type: 'text', text: JSON.stringify({ choices: content, reasons }) }],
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

// ask presses Suggest folders… and picks where to file the files from its
// list: beside them in Downloads unless another entry is named.
async function ask(page: Page, start: Locator, place = 'Downloads') {
  await start.press('Enter');
  const list = page.getByRole('menu', { name: 'Suggest folders in' });
  await list.getByRole('menuitem', { name: new RegExp(`^${place}`) }).press('Enter');
  await expect(list).toBeHidden();
}

async function downloads(
  page: Page,
  live: boolean | string = false,
  documents: boolean | 'unlinked' = false
) {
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
  // Beside it, on the same disk, a Documents folder linked as Files → Link a
  // folder links one: read only.
  const docs = join(dirname(dir), 'Documents');
  if (documents) {
    for (const sub of ['Contracts', 'Receipts', 'Music/Demos', 'Music/Demos/Old takes'])
      mkdirSync(join(docs, sub), { recursive: true });
    if (documents !== 'unlinked')
      await post(`/api/workspaces/${folder.id}/directories`, { name: 'Documents', path: docs });
  }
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
  return { dir, docs, host, start, panel, workspace: folder.id as string };
}

test('unavailable suggestion preserves the selected downloads for manual Move to', async ({
  page
}) => {
  const { dir, host, start, panel } = await downloads(page);
  await ask(page, start);
  await expect(panel.getByRole('heading', { name: 'Choose folders' })).toBeVisible();
  await expect(panel.locator('[data-guide]')).toContainText(
    'Nothing moved. Choose destinations here'
  );
  await expect(panel.getByRole('button', { name: 'Move 0 files' })).toBeDisabled();
  await panel.getByRole('button', { name: selected[0], exact: true }).press('Enter');
  await panel
    .getByRole('combobox', { name: `Destination for ${selected[0]}`, exact: true })
    .selectOption({ label: 'Downloads › Invoices' });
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
  await ask(page, start);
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
  await ask(page, start);
  // The click asks once; the card follows the request beside Files.
  await expect(card).toContainText('Requested from Files · 5 files selected');
  await expect(transcript).toContainText(
    'Suggest folders for the 5 files I selected in Downloads.'
  );
  await expect(card).toContainText('Ready to review', { timeout: 70000 });
  // A suggested new folder waits for its tick in Files: its files stay.
  const proposed = '2 will move · 3 will stay · 1 new folder is not ticked';
  await expect(card).toContainText(proposed);
  await expect(panel.locator('[data-summary]')).toHaveText(proposed);
  await expect(card).toContainText('New folder. Not ticked in Files yet.');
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
  // Exactly: before the revision the counts already begin this way.
  await expect(card.locator('.folder-proposal-counts')).toHaveText('2 will move · 3 will stay', {
    timeout: 70000
  });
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
  // The same list as in Contents opens under the pane's button.
  await ask(page, suggest);
  // The manual view gives way to the proposal for the same five files.
  await expect(
    panel.getByRole('heading', { name: 'Suggested folders in Downloads' })
  ).toBeVisible();
  await expect(panel.locator('[data-summary]')).toHaveText(
    '2 will move · 3 will stay · 1 new folder is not ticked'
  );
  await expect(panel.getByRole('button', { name: 'Move 2 files' })).toBeEnabled();
  await expect(card).toContainText('Requested from Files · 5 files selected');
  await expect(card).toContainText('Ready to review');
  await page.screenshot({ path: join(evidence, 'split-suggest-proposal.png') });
});

test('the lead can recommend leaving every file in place', async ({ page }) => {
  test.skip(!fixturePort, 'deterministic model fixture');
  const { start, panel } = await downloads(page, true);
  fixtureStay = true;
  try {
    await ask(page, start);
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

test('a new folder is made only with its tick, under a name Files accepts', async ({ page }) => {
  test.skip(!fixturePort, 'deterministic model fixture');
  // Tall enough for the whole new-folder group in the evidence shots.
  await page.setViewportSize({ width: 1280, height: 1200 });
  const { dir, start, panel, host } = await downloads(page, true);
  await ask(page, start);
  const trip = panel.locator('.wf-proposed-group').filter({ hasText: selected[2] });
  const name = trip.getByRole('textbox', { name: 'Folder name' });
  const box = trip.getByRole('checkbox', {
    name: 'Create this folder in Downloads when I move these files'
  });
  await expect(name).toHaveValue('Kyoto trip');
  await expect(trip.locator('.wf-folder-tag')).toHaveText('New folder');
  await expect(trip.locator('.wf-folder-tag')).toHaveClass(/is-owed/);
  await expect(box).not.toBeChecked();
  await expect(trip).toContainText('Not ticked: these 2 files stay in Downloads.');
  await expect(panel.locator('[data-summary]')).toHaveText(
    '2 will move · 3 will stay · 1 new folder is not ticked'
  );
  await trip.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await trip.screenshot({ path: join(evidence, 'new-folder-unticked.png') });
  await panel
    .locator('.wf-split-result')
    .screenshot({ path: join(evidence, 'new-folder-unticked-summary.png') });

  // A name already taken is refused when Move is pressed straight from the
  // field: the press takes the name first, and nothing moves.
  await name.fill('invoices');
  await panel.getByRole('button', { name: 'Move 2 files' }).click();
  await expect(trip.getByRole('alert')).toHaveText(
    'Downloads already has a folder called “Invoices”. Pick it with Change folder….'
  );
  await expect(name).toHaveValue('Kyoto trip');
  await expect(panel).toBeVisible();
  expect(readdirSync(dir).sort()).toEqual([...selected, 'Invoices', 'Installer.dmg'].sort());
  await trip.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await trip.screenshot({ path: join(evidence, 'new-folder-name-refused.png') });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await trip.screenshot({ path: join(evidence, 'new-folder-name-refused-dark.png') });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'light'));
  // Escape puts the previous name back without closing the review.
  await name.fill('Something else');
  await name.press('Escape');
  await expect(name).toHaveValue('Kyoto trip');
  await expect(panel).toBeVisible();

  // Left unticked, Move leaves its files and makes no folder.
  await panel.getByRole('button', { name: 'Move 2 files' }).click();
  await expect(host.locator('.wf-undo-line')).toContainText('Moved 2 items');
  await expect(host.locator('.wf-trash-status')).toContainText('was not ticked');
  expect(existsSync(join(dir, 'Kyoto trip'))).toBe(false);
  expect(readdirSync(dir).sort()).toEqual(
    ['Invoices', ...selected.slice(2), 'Installer.dmg'].sort()
  );
});

test('a renamed, ticked new folder is made at Move and named in the result', async ({ page }) => {
  test.skip(!fixturePort, 'deterministic model fixture');
  const { dir, start, panel, host } = await downloads(page, true);
  const { card } = chat(page);
  const created = page.waitForResponse(
    r => r.url().endsWith('/suggest-folders') && r.request().method() === 'POST'
  );
  await ask(page, start);
  const proposal = await (await created).json();
  const trip = panel.locator('.wf-proposed-group').filter({ hasText: selected[2] });
  await trip.getByRole('textbox', { name: 'Folder name' }).fill('Japan 2026');
  await trip.getByRole('textbox', { name: 'Folder name' }).press('Enter');
  await expect(panel.getByRole('combobox')).toHaveCount(0);
  await trip.getByRole('checkbox').check();
  await expect(trip.locator('.wf-folder-tag')).not.toHaveClass(/is-owed/);
  await expect(trip).not.toContainText('Not ticked');
  await expect(panel.locator('[data-summary]')).toHaveText('4 will move · 1 will stay');
  await expect(card).toContainText('Downloads › Japan 2026');
  await expect(card).toContainText('New folder. Ticked in Files.');
  // Reloading keeps the tick and the name: they are the server's draft. The
  // drawer reopens the proposal's conversation, whose card reads it again.
  await page.reload();
  await page.waitForFunction(() => !!(window as any).PersonalAssistantPanel?.openFolderProposal);
  await page.evaluate(
    p => (window as any).PersonalAssistantPanel.openFolderProposal(p.workspace_id, p, null, {}),
    proposal
  );
  await expect(card).toContainText('New folder. Ticked in Files.');
  await card.getByRole('button', { name: 'Review in Files' }).click();
  const again = panel.locator('.wf-proposed-group').filter({ hasText: selected[2] });
  await expect(again.getByRole('textbox', { name: 'Folder name' })).toHaveValue('Japan 2026');
  await expect(again.getByRole('checkbox')).toBeChecked();
  await again.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await panel
    .locator('[data-groups]')
    .screenshot({ path: join(evidence, 'new-folder-ticked.png') });
  expect(existsSync(join(dir, 'Japan 2026'))).toBe(false);
  await panel.getByRole('button', { name: 'Move 4 files' }).click();
  await expect(host.locator('.wf-trash-status')).toContainText(
    'Made the folder Downloads › Japan 2026.'
  );
  await expect(card).toContainText('Made the folder Downloads › Japan 2026.');
  expect(readdirSync(join(dir, 'Japan 2026')).sort()).toEqual(selected.slice(2, 4));
});

test('files go into a linked folder chosen from the list', async ({ page }) => {
  test.skip(!fixturePort, 'deterministic model fixture');
  await page.setViewportSize({ width: 1280, height: 1600 });
  const { dir, docs, host, start, panel } = await downloads(page, true, true);
  const { card, transcript } = chat(page);
  // The list asks nothing: it says where, and Escape gives the button back.
  await start.press('Enter');
  const list = page.getByRole('menu', { name: 'Suggest folders in' });
  const entries = list.getByRole('menuitem');
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(0)).toContainText('DownloadsBeside these files, as today');
  await expect(entries.nth(1)).toContainText('DocumentsLinked folder · read only');
  await expect(entries.nth(0)).toBeFocused();
  await host.locator('.wf-index').screenshot({ path: join(evidence, 'chosen-list.png') });
  await page.keyboard.press('ArrowDown');
  await expect(entries.nth(1)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(start).toBeFocused();
  await expect(panel).toBeHidden();
  await expect(card).toHaveCount(0);

  // One press on Documents asks about Documents' own folders.
  await start.press('Enter');
  await expect(entries).toHaveCount(3);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(list).toBeHidden();
  await expect(
    panel.getByRole('heading', { name: 'Suggested folders in Documents' })
  ).toBeVisible();
  await expect(panel.locator('[data-guide]')).toContainText(
    /Sorter .* suggested these folders in Documents\. You can change each choice/
  );
  await expect(panel.locator('.wf-place').first()).toContainText('In Documents');
  await expect(panel.locator('.wf-place').first()).toContainText('linked folder · read only');
  await expect(panel.locator('[data-summary]')).toHaveText(
    '2 will move · 3 will stay · 1 new folder is not ticked'
  );
  await expect(transcript).toContainText(
    'Suggest folders in Documents for the 5 files I selected in Downloads.'
  );
  await expect(card).toContainText('Documents › Receipts · 2 files');
  await expect(card).toContainText('Documents › Kyoto trip · 2 files');
  // Pickers offer only Documents' folders, by their full names.
  await panel.getByRole('button', { name: selected[1], exact: true }).press('Enter');
  const picker = panel.getByRole('combobox', { name: `Destination for ${selected[1]}` });
  await expect(picker.locator('option')).toHaveText([
    'Leave in Downloads',
    'Documents › Contracts',
    'Documents › Music',
    'Documents › Receipts',
    'Documents › Music › Demos',
    'Documents › Kyoto trip (new folder)'
  ]);
  await picker.selectOption({ label: 'Documents › Music › Demos' });
  const trip = panel.locator('.wf-proposed-group').filter({ hasText: selected[2] });
  await trip
    .getByRole('checkbox', { name: 'Create this folder in Documents when I move these files' })
    .check();
  await expect(panel.locator('[data-summary]')).toHaveText('4 will move · 1 will stay');
  await panel.locator('[data-groups]').evaluate(el => el.scrollTo(0, 0));
  await panel.screenshot({ path: join(evidence, 'chosen-review.png') });
  await panel.locator('[data-groups]').evaluate(el => el.scrollTo(0, el.scrollHeight));
  await panel.screenshot({ path: join(evidence, 'chosen-review-end.png') });
  expect(readdirSync(docs).sort()).toEqual(['Contracts', 'Music', 'Receipts']);

  await panel.getByRole('button', { name: 'Move 4 files' }).click();
  await expect(host.locator('.wf-undo-line')).toContainText('Moved 4 items to Documents');
  await expect(host.locator('.wf-trash-status')).toContainText(
    'Made the folder Documents › Kyoto trip.'
  );
  await expect(card).toContainText('Files moved 4 files · 1 stayed');
  await expect(card).toContainText('Moved to “Documents › Music › Demos”.');
  expect(readdirSync(join(docs, 'Receipts'))).toEqual([selected[0]]);
  expect(readdirSync(join(docs, 'Music', 'Demos')).sort()).toEqual(
    ['Old takes', selected[1]].sort()
  );
  expect(readdirSync(join(docs, 'Kyoto trip')).sort()).toEqual(selected.slice(2, 4));
  expect(readdirSync(dir).sort()).toEqual(['Installer.dmg', 'Invoices', selected[4]].sort());
  await page.screenshot({ path: join(evidence, 'chosen-moved.png') });

  // One Undo, after a reload, puts every file back across both folders and
  // removes the folder the move made.
  await page.reload();
  await host.getByRole('button', { name: 'Undo', exact: true }).press('Enter');
  await expect(host.locator('.wf-trash-status')).toContainText('Put back 4 items');
  expect(readdirSync(dir).sort()).toEqual([...selected, 'Installer.dmg', 'Invoices'].sort());
  expect(readdirSync(docs).sort()).toEqual(['Contracts', 'Music', 'Receipts']);
  expect(readdirSync(join(docs, 'Music', 'Demos'))).toEqual(['Old takes']);
  await page.screenshot({ path: join(evidence, 'chosen-undone.png') });
});

test('a move into a folder unlinked since cannot be undone here', async ({ page }) => {
  test.skip(!fixturePort, 'deterministic model fixture');
  const { docs, host, start, panel, workspace } = await downloads(page, true, true);
  await ask(page, start, 'Documents');
  await expect(panel.getByRole('button', { name: 'Move 2 files' })).toBeEnabled();
  await panel.getByRole('button', { name: 'Move 2 files' }).click();
  await expect(host.locator('.wf-undo-line')).toContainText('Moved 2 items to Documents');
  // Unlink Documents the way Files does, then come back.
  const { directories } = await (
    await page.request.get(`/api/workspaces/${workspace}/directories`)
  ).json();
  const linked = directories.find((d: { name: string }) => d.name === 'Documents');
  expect(
    (await page.request.delete(`/api/workspaces/${workspace}/directories/${linked.id}`)).ok()
  ).toBe(true);
  await page.reload();
  const line = host.locator('.wf-undo-line');
  await expect(line).toContainText(
    'Moved 2 items to Documents. Documents is no longer linked, so this move can’t be undone here.'
  );
  await expect(line.getByRole('button', { name: 'Undo' })).toBeHidden();
  await line.screenshot({ path: join(evidence, 'chosen-unlinked-undo.png') });
  // Unlinking changed nothing in the folder.
  expect(readdirSync(join(docs, 'Receipts')).sort()).toEqual(selected.slice(0, 2));
});

test('Choose a folder… links the folder read only and asks about it', async ({ page }) => {
  test.skip(!fixturePort, 'deterministic model fixture');
  await page.setViewportSize({ width: 1280, height: 1100 });
  const { dir, docs, host, start, panel, workspace } = await downloads(page, true, 'unlinked');
  const links = async () =>
    (await (await page.request.get(`/api/workspaces/${workspace}/directories`)).json()).directories
      .map((d: { name: string }) => d.name)
      .filter((name: string) => ['Documents', 'Downloads'].includes(name))
      .sort();
  await start.press('Enter');
  const list = page.getByRole('menu', { name: 'Suggest folders in' });
  await expect(list.getByRole('menuitem')).toHaveCount(2);
  await expect(list.getByRole('menuitem').nth(1)).toContainText(
    'Choose a folder…Opens the system folder dialog. The folder is linked read-only.'
  );
  await expect(list).toContainText('A folder you choose is linked, so it stays in this list.');
  await host.locator('.wf-index').screenshot({ path: join(evidence, 'choose-list.png') });
  await list.getByRole('menuitem', { name: /^Choose a folder…/ }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Choose a folder' });
  await expect(dialog).toContainText(
    'The folder is linked read-only. Agents in this workspace can read it, not change it. Files moves only the files you approve.'
  );
  const path = dialog.getByLabel('or paste a folder path');
  const use = dialog.getByRole('button', { name: 'Use this path' });
  // Each refusal links nothing and says why, in the dialog.
  await path.fill(join(realpathSync(process.env.ORI_SANDBOX!), 'home'));
  await use.click();
  await expect(dialog.locator('.folder-path-entry .is-error')).not.toBeEmpty();
  await dialog.screenshot({ path: join(evidence, 'choose-refused-home.png') });
  await path.fill(join(dir, 'Invoices'));
  await use.click();
  await expect(dialog).toContainText(
    'That folder overlaps Downloads. To file inside Downloads, choose it in the list.'
  );
  await dialog.screenshot({ path: join(evidence, 'choose-refused-overlap.png') });
  expect(await links()).toEqual(['Downloads']);
  await expect(panel).toBeHidden();

  // The folder: linked read only, and the request goes at once.
  await path.fill(docs);
  await use.click();
  await expect(dialog).toBeHidden();
  await expect(
    panel.getByRole('heading', { name: 'Suggested folders in Documents' })
  ).toBeVisible();
  await expect(panel.locator('.wf-place').first()).toContainText('linked folder · read only');
  await expect(panel.locator('[data-summary]')).toHaveText(
    '2 will move · 3 will stay · 1 new folder is not ticked'
  );
  expect(await links()).toEqual(['Documents', 'Downloads']);
  await page.screenshot({ path: join(evidence, 'choose-linked-review.png') });

  // It shows in Contents with its sign, and next time it is in the list.
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(
    host.getByRole('treeitem', { name: /^Documents/ }).locator('.wf-source-label')
  ).toHaveText('Linked folder · read only');
  // A new link lists Files again, which clears the selection: pick again.
  for (const file of selected)
    await host
      .getByRole('treeitem', { name: file, exact: true })
      .click({ modifiers: ['ControlOrMeta'] });
  await start.press('Enter');
  await expect(list.getByRole('menuitem')).toHaveCount(3);
  await expect(list.getByRole('menuitem').nth(1)).toContainText(
    'DocumentsLinked folder · read only'
  );
  await page.keyboard.press('Escape');
});

test('editing a proposal on a phone changes only the preview', async ({ page }) => {
  test.skip(!fixturePort, 'deterministic model fixture');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  const { dir, start, panel, host } = await downloads(page, true, true);
  // The list fits a phone and works by keyboard alone.
  await start.focus();
  await page.keyboard.press('Enter');
  const list = page.getByRole('menu', { name: 'Suggest folders in' });
  const entries = list.getByRole('menuitem');
  await expect(entries).toHaveCount(3);
  const box = await list.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.keyboard.press('End');
  await expect(entries.nth(2)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(entries.nth(0)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(entries.nth(2)).toBeFocused();
  await list.screenshot({ path: join(evidence, 'list-phone.png') });
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(start).toBeFocused();
  await ask(page, start);
  const file = panel.getByRole('button', { name: selected[3], exact: true });
  await expect(panel.locator('[data-summary]')).toHaveText(
    '2 will move · 3 will stay · 1 new folder is not ticked'
  );
  await file.press('Enter');
  await expect(panel.locator('[data-highlight] [data-name]')).toHaveValue('Kyoto trip');
  await panel
    .getByRole('combobox', { name: `Destination for ${selected[3]}`, exact: true })
    .selectOption({ label: 'Leave in Downloads' });
  await panel.getByRole('checkbox', { name: /Create this folder in Downloads/ }).check();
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
    await panel
      .getByRole('button', { name: `Change folder for Downloads › ${folder}` })
      .press('Enter');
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
  await ask(page, start);
  await expect(panel.getByRole('status')).not.toContainText('Asking', { timeout: 70000 });
  await expect(panel.getByRole('status')).toHaveText(
    '2 will move · 3 will stay · 1 new folder is not ticked'
  );
  await expect(panel.locator('[data-guide]')).toContainText(
    /Sorter .* suggested these folders in Downloads/
  );
  await expect(panel).toContainText('Invoices');
  await expect(panel).toContainText('New folder');
  await expect(panel).not.toContainText('Installer');
  await panel.screenshot({ path: join(evidence, 'agent-preview.png') });
  // Leave one trip file, then retype the new folder's name and tick it: the
  // press on the tick takes the typed name too.
  const leaveOne = async () => {
    await panel.getByRole('button', { name: selected[3], exact: true }).press('Enter');
    await panel
      .getByRole('combobox', { name: `Destination for ${selected[3]}`, exact: true })
      .selectOption({ label: 'Leave in Downloads' });
    await expect(panel.getByRole('button', { name: 'Move 2 files' })).toBeEnabled();
  };
  await leaveOne();
  await panel.getByRole('button', { name: 'Cancel' }).press('Enter');
  expect(readdirSync(dir).sort()).toEqual([...selected, 'Invoices', 'Installer.dmg'].sort());
  await expect(host.getByRole('treeitem', { selected: true })).toHaveCount(5);
  await ask(page, start);
  await expect(panel.locator('[data-summary]')).not.toContainText('Asking', { timeout: 70000 });
  await leaveOne();
  const trip = 'Trip to Kyoto';
  const tripGroup = panel.locator('.wf-proposed-group').filter({ hasText: selected[2] });
  await tripGroup.getByRole('textbox', { name: 'Folder name' }).fill(trip);
  await tripGroup.getByRole('checkbox', { name: /Create this folder in Downloads/ }).click();
  await expect(tripGroup.getByRole('checkbox')).toBeChecked();
  await expect(tripGroup.getByRole('textbox', { name: 'Folder name' })).toHaveValue(trip);
  await expect(panel.locator('[data-summary]')).toHaveText('3 will move · 2 will stay');
  expect(existsSync(join(dir, trip))).toBe(false);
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

// The review as drawn: each destination with its files, and whether a new
// folder is ticked. "Leave in Downloads" is staying.
async function reviewed(panel: Locator) {
  return panel.locator('.wf-proposed-group').evaluateAll(groups =>
    groups.map(g => ({
      name:
        (g.querySelector('[data-name]') as HTMLInputElement | null)?.value ||
        g.querySelector('.wf-group-heading strong')?.textContent ||
        '',
      fresh: !!g.querySelector('[data-name]'),
      ticked: (g.querySelector('[data-tick]') as HTMLInputElement | null)?.checked ?? true,
      files: [...g.querySelectorAll('.wf-split-branch li')].map(li => li.textContent || '')
    }))
  );
}

test('acceptance: choose a folder, review, tick, move and undo', async ({ page }) => {
  test.skip(!model, 'requires a configured live or local fixture model');
  test.setTimeout(240000);
  await page.setViewportSize({ width: 1280, height: 1100 });
  const { dir, docs, host, start, panel, workspace } = await downloads(page, true, 'unlinked');
  // A live lead is sent about 200 folder names: one bounded call still fits.
  if (!fixturePort)
    for (let i = 0; i < 196; i++)
      mkdirSync(join(docs, `Archive ${String(i).padStart(3, '0')}`), { recursive: true });
  const before = readdirSync(docs).sort();
  await start.press('Enter');
  const list = page.getByRole('menu', { name: 'Suggest folders in' });
  await list.getByRole('menuitem', { name: /^Choose a folder…/ }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Choose a folder' });
  await dialog.getByLabel('or paste a folder path').fill(docs);
  await dialog.getByRole('button', { name: 'Use this path' }).click();
  await expect(dialog).toBeHidden();
  await expect(
    panel.getByRole('heading', { name: 'Suggested folders in Documents' })
  ).toBeVisible();
  await expect(panel.locator('[data-summary]')).not.toContainText('Asking', { timeout: 90000 });
  await expect(panel.getByRole('heading', { name: 'Choose folders' })).toHaveCount(0);
  await expect(panel.locator('.wf-place').first()).toContainText('linked folder · read only');
  const { directories } = await (
    await page.request.get(`/api/workspaces/${workspace}/directories`)
  ).json();
  expect(
    directories.find((d: { name: string }) => d.name === 'Documents')?.access,
    'Choose a folder… links read only: agents can read it, not change it'
  ).toBe('read');
  await page.screenshot({ path: join(evidence, 'acceptance-asked.png') });

  // A new folder the lead suggests waits for its tick; retype it and tick it.
  const fresh = panel.locator('.wf-proposed-group').filter({ has: page.locator('[data-name]') });
  if (await fresh.count()) {
    const first = fresh.first();
    await expect(first.locator('[data-tick]')).not.toBeChecked();
    await expect(panel.locator('[data-summary]')).toContainText('not ticked');
    await first.getByRole('textbox', { name: 'Folder name' }).fill('Filed by the acceptance run');
    await first.locator('[data-tick]').check();
    await expect(first.getByRole('textbox', { name: 'Folder name' })).toHaveValue(
      'Filed by the acceptance run'
    );
  }
  // Send one file to another folder by its picker.
  await panel.getByRole('button', { name: selected[4], exact: true }).press('Enter');
  await panel
    .getByRole('combobox', { name: `Destination for ${selected[4]}` })
    .selectOption({ label: 'Documents › Contracts' });
  await expect(
    panel.locator('.wf-proposed-group').filter({ hasText: selected[4] }).locator('strong')
  ).toHaveText('Contracts');
  const plan = await reviewed(panel);
  if (await fresh.count())
    await fresh.first().evaluate(el => el.scrollIntoView({ block: 'start' }));
  await panel.screenshot({ path: join(evidence, 'acceptance-review.png') });
  const moving = plan.filter(g => g.name !== 'Leave in Downloads' && g.ticked);
  const count = moving.reduce((n, g) => n + g.files.length, 0);
  await panel
    .getByRole('button', { name: `Move ${count} ${count === 1 ? 'file' : 'files'}` })
    .click();
  await expect(host.locator('.wf-undo-line')).toContainText(`Moved ${count} item`);
  // Every file is where the review said.
  for (const group of plan)
    for (const file of group.files) {
      const goes = group.name !== 'Leave in Downloads' && group.ticked;
      const at = goes ? join(docs, ...group.name.split(' › '), file) : join(dir, file);
      expect(existsSync(at), `${file} in ${goes ? group.name : 'Downloads'}`).toBe(true);
    }
  await page.screenshot({ path: join(evidence, 'acceptance-moved.png') });

  // Reload, Undo: every file back in Downloads, no folder left behind.
  await page.reload();
  await host.getByRole('button', { name: 'Undo', exact: true }).press('Enter');
  await expect(host.locator('.wf-trash-status')).toContainText(`Put back ${count} item`);
  expect(readdirSync(dir).sort()).toEqual([...selected, 'Installer.dmg', 'Invoices'].sort());
  expect(readdirSync(docs).sort()).toEqual(before);
  await page.screenshot({ path: join(evidence, 'acceptance-undone.png') });
});

test('a collision and a replaced original stay behind', async ({ page }) => {
  test.skip(!model, 'requires a configured live or local fixture model');
  test.setTimeout(90000);
  const { dir, start, panel, host } = await downloads(page, true);
  await ask(page, start);
  await expect(panel.getByRole('button', { name: 'Move 2 files' })).toBeEnabled({
    timeout: 70000
  });
  const tripGroup = panel.locator('.wf-proposed-group').filter({ hasText: selected[2] });
  const trip = await tripGroup.getByRole('textbox', { name: 'Folder name' }).inputValue();
  await tripGroup.getByRole('checkbox', { name: /Create this folder in Downloads/ }).check();
  const apply = panel.getByRole('button', { name: 'Move 4 files' });
  await expect(apply).toBeEnabled();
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
