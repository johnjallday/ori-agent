import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { demoHome, json, requireMailroomDemo } from './helpers/downloads-mailroom';
import { installLocalCdn } from './helpers/offline-cdn';

requireMailroomDemo();
const evidence = 'tasks/evidence-inbox-preview-and-chat';
async function more(page: Page, name: string) {
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  await room.getByRole('button', { name: 'More', exact: true }).click();
  await room.getByRole('menuitem', { name, exact: true }).click();
}
const filenames = [
  'Proposal v1.txt',
  'Proposal v2.txt',
  'IMG_1201.jpg',
  'IMG_1202.jpg',
  'Proof.pdf',
  'Proof (1).pdf',
  'Mix.wav',
  'Mix copy.wav',
  'Invoice.pdf',
  'Setup.dmg',
  'Archive.zip',
  'Readme.md',
  'Ticket.txt',
  'Song.mp3'
];

// Real text-bearing PDFs. Keep the text ASCII so string offsets are byte offsets.
function proofPDF(date: string) {
  return textPDF([`Delivery date: ${date}. Reference: Willow.`]);
}
function textPDF(lines: string[]) {
  let pdf = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f '];
  const kids = lines.map((_, i) => `${4 + 2 * i} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${lines.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  for (const line of lines) {
    const stream = `BT /F 12 Tf 72 720 Td (${line}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
    );
  }
  for (const [i, body] of objects.entries()) {
    offsets.push(`${String(pdf.length).padStart(10, '0')} 00000 n `);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  return `${pdf}xref\n0 ${offsets.length}\n${offsets.join('\n')}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

async function desk(page: Page, model = '', lead = model ? 'Inbox lead' : '') {
  const home = await demoHome(page);
  const src = join(home, 'Downloads');
  const folders = ['Projects', 'Records'];
  for (const name of ['Downloads', ...folders]) mkdirSync(join(home, name), { recursive: true });
  const originals = filenames.map(name => name.replace(' (1)', ''));
  filenames.forEach((name, i) => writeFileSync(join(src, name), originals[i], { flag: 'wx' }));
  const unchanged = () =>
    filenames.forEach((name, i) =>
      expect(readFileSync(join(src, name), 'utf8')).toBe(originals[i])
    );
  const post = async (url: string, data: unknown) => json(await page.request.post(url, { data }));
  if (lead)
    await post('/api/agents', {
      name: lead,
      ...(model
        ? { llm_provider: 'claude', model }
        : {
            role: 'orchestrator',
            appearance: { mode: 'character', character: { catalog_id: 'operations-keeper' } }
          })
    });
  const { folder } = await post('/api/workspaces', {
    name: 'Inbox desk',
    ...(lead ? { entry_agent_name: lead } : { blank: true })
  });
  const base = `/api/workspaces/${folder.id}/directories`;
  const link = async (name: string) =>
    (await post(base, { path: join(home, name), name })).directory;
  const directory = await link('Downloads');
  for (const name of folders) await link(name);
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  await page.goto(`/workspaces/${folder.folder_slug}?mode=map`);
  const station = page.locator(`[data-cmd-hq-station="folder:${directory.id}"]:visible`).first();
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const capture = (name: string) =>
    page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
  const button = (name: string) => room.getByRole('button', { name, exact: true });
  const select = (name: string) =>
    room.getByRole('checkbox', { name: 'Select ' + name, exact: true });
  return { home, src, unchanged, station, room, capture, button, select, folder };
}

test('select, filter and preview a snapshot without sorting on disk', async ({ page }) => {
  const { src, unchanged, station, room, capture, select } = await desk(page);
  const requests: string[] = [];
  page.on('request', r => {
    // What was learned is read with every listing. It sends and sorts nothing.
    if (
      r.method() === 'POST' &&
      /directories\//.test(r.url()) &&
      r.postDataJSON()?.action !== 'learned'
    )
      requests.push(r.url().split('/').pop()!);
  });
  await station.press('Enter');
  await expect(room).toContainText('14 files · 4 groups');
  await capture('desk');
  await room.getByRole('button', { name: /Proposal.txt/ }).click();
  await select('group Proposal.txt').check();
  await select('Proposal v1.txt').uncheck();
  const file = room.getByRole('button', { name: /Proposal v1.txt/ });
  await file.press('Enter');
  await expect(room.locator('.dm-preview pre')).toHaveText('Proposal v1.txt');
  await capture('preview');
  await page.keyboard.press('Escape');
  await expect(file).toBeFocused();
  await room.getByLabel('File type').selectOption('Photos');
  await select('all visible').check();
  await expect(room).toContainText('3 selected · 1 hidden');
  writeFileSync(join(src, 'IMG_1203.jpg'), 'new', { flag: 'wx' });
  await expect(room).toContainText('2 files · 1 group');
  await capture('filtered');
  await room.getByRole('button', { name: 'Refresh' }).click();
  await expect(room).toContainText('15 files');
  await expect(room).toContainText('0 selected');
  await room.getByLabel('Search filenames').fill('Setup');
  await room.getByRole('button', { name: /Setup.dmg/ }).click();
  await expect(room).toContainText('Preview unavailable');
  await capture('unsupported');
  unchanged();
  expect(requests).toEqual(['preview']);
});

test('local PDF previews navigate the filtered list and reject stale files', async ({ page }) => {
  const { src, station, room, capture, select, button } = await desk(page);
  const first = join(src, 'Willow v1.pdf');
  writeFileSync(first, proofPDF('June 3'));
  writeFileSync(join(src, 'Willow v2.pdf'), proofPDF('June 7'));
  writeFileSync(join(src, 'Large.txt'), 'a'.repeat(524289));
  writeFileSync(
    join(src, 'Dot.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64'
    )
  );
  await station.press('Enter');
  const search = room.getByLabel('Search filenames');
  await search.fill('Willow');
  await room.getByLabel('Sort by').selectOption('Name');
  await room.getByRole('button', { name: /Willow.pdf/ }).click();
  await select('Willow v2.pdf').check();
  const file = room.getByRole('button', { name: /Willow v1.pdf/ });
  await file.press('Enter');
  await expect(room.locator('.dm-preview')).toContainText('June 3');
  await expect(button('Previous')).toBeDisabled();
  await capture('pdf');
  await page.keyboard.press('ArrowRight');
  await expect(room.locator('.dm-preview')).toContainText('June 7');
  await expect(button('Next')).toBeDisabled();
  await capture('pdf-next');
  writeFileSync(first, proofPDF('June 9'));
  // A card lists Downloads again as it opens, so it shows the file as it is now.
  await page.keyboard.press('ArrowLeft');
  await expect(room).toContainText('This file changed. This is the current version.');
  await expect(room.locator('.dm-preview')).toContainText('June 9');
  await page.keyboard.press('ArrowRight');
  await expect(room.locator('.dm-preview')).toContainText('June 7');
  // Replaced between that listing and the read, it is refused.
  await page.route(
    '**/preview',
    async route => {
      writeFileSync(first, proofPDF('June 11'));
      await route.continue();
    },
    { times: 1 }
  );
  await page.keyboard.press('ArrowLeft');
  await expect(room.locator('.dm-preview')).toContainText('changed');
  await expect(room.locator('.dm-preview')).not.toContainText('June 11');
  await capture('stale-preview');
  await page.keyboard.press('Escape');
  await expect(file).toBeFocused();
  await expect(search).toHaveValue('Willow');
  await expect(select('Willow v2.pdf')).toBeChecked();
  await search.fill('Large');
  await room.getByRole('button', { name: /Large.txt/ }).click();
  await expect(room.locator('.dm-preview')).toContainText('Too large');
  await capture('oversize');
  await page.keyboard.press('Escape');
  await search.fill('Dot');
  await room.getByRole('button', { name: /Dot.png/ }).click();
  await expect(room.locator('.dm-preview img')).toBeVisible();
  await capture('image');
});

test('similar names offer local comparison without sending or changing selection', async ({
  page
}) => {
  const { src, station, room, capture, select, button } = await desk(page);
  const calls: string[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/download-chat')) calls.push(r.postDataJSON().question || 'review');
    // What was learned is read with every listing. It sends nothing.
    const { action } = r.url().endsWith('/download-batch') ? r.postDataJSON() : { action: '' };
    if (action && action !== 'learned') calls.push(action);
  });
  await station.press('Enter');
  await select('Readme.md').check();
  await room.getByRole('button', { name: /Proposal.txt/ }).click();
  await expect(room).toContainText('Similar names only. No duplicates verified.');
  await button('Compare contents').focus();
  await capture('group-compare');
  await button('Compare contents').press('Enter');
  await expect(room).toContainText('Different contents');
  expect(calls).toEqual(['compare']);
  await button('Explain differences').click();
  // A blank workspace has its own manager, here without a model.
  await expect(room).toContainText('Choose a model to enable Send.');
  await expect(room).not.toContainText('Readme.md');
  expect(calls).toEqual(['compare', 'review']);
  await page.keyboard.press('Escape');
  await expect(select('Readme.md')).toBeChecked();
  writeFileSync(join(src, 'Proposal v1.txt'), 'replacement');
  await button('Compare contents').click();
  await expect(room).toContainText('Inconclusive');
  await capture('inconclusive');
  expect(calls).toEqual(['compare', 'review', 'compare']);
});

test('manual mixed review includes hidden files, cancels, and restores after reload', async ({
  page
}) => {
  const { unchanged, station, room, capture, select, button } = await desk(page);
  await station.press('Enter');
  await select('group Proof.pdf').check();
  await button('More').press('ArrowDown');
  await expect(room.getByRole('menuitem', { name: 'Compare contents' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(room.getByRole('menuitem', { name: 'Move to Trash…' })).toBeFocused();
  await capture('more');
  await page.keyboard.press('Escape');
  await expect(button('More')).toBeFocused();
  await more(page, 'Compare contents');
  await expect(room).toContainText('Identical contents');
  await capture('compare');
  await page.keyboard.press('Escape');
  await button('Clear selection').click();
  await select('group Mix.wav').check();
  await more(page, 'Compare contents');
  await expect(room).toContainText('Different contents');
  await page.keyboard.press('Escape');
  await button('Clear selection').click();
  await select('Setup.dmg').check();
  await select('Readme.md').check();
  await room.getByLabel('Search filenames').fill('Invoice');
  await select('all visible').check();
  await more(page, 'Move to Trash…');
  await expect(room).toContainText('2 hidden by filters');
  await room.getByLabel('Browse destinations').selectOption({ label: 'Projects' });
  await room.getByLabel('Destination for Invoice.pdf').selectOption({ label: 'Projects' });
  await room.getByLabel('Destination for Readme.md').selectOption({ label: 'Keep here' });
  await capture('manual');
  await button('Review changes').click();
  await expect(button('Confirm including Trash')).toBeVisible();
  for (const name of ['Setup.dmg', 'Readme.md', 'Invoice.pdf'])
    await expect(room).toContainText(name);
  await capture('mixed-confirm');
  await button('Cancel').click();
  unchanged();
  await button('Review changes').click();
  await button('Confirm including Trash').click();
  await expect(room).toContainText('1 moved · 1 kept · 1 trashed');
  await expect(room).toContainText('11 remaining');
  await capture('manual-receipt');
  await page.reload();
  await station.press('Enter');
  await button('History').click();
  await button('Undo batch').click();
  await expect(room).toContainText('14 remaining');
  await expect(button('Undo batch')).toHaveCount(0);
  unchanged();
  await capture('manual-undo');
});

test('Inbox model setup distinguishes an inherited default from a saved Codex hire and preserves the question', async ({
  page
}) => {
  const model = process.env.ORI_INBOX_LIVE_MODEL;
  test.skip(!model, 'Needs a registered direct Claude API provider; no question is sent');
  const { station, room, capture, button, select, folder, unchanged } = await desk(
    page,
    '',
    'Finn'
  );
  const setDefault = async (provider: string, model: string) => {
    await json(
      await page.request.post('/api/settings/system-model', { data: { provider, model } })
    );
  };
  await setDefault('', '');
  const agent = `/api/workspaces/${folder.id}/agents/Finn`;
  let sends = 0;
  const saves: string[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/download-chat') && r.postDataJSON().question) sends++;
    if (r.method() === 'PATCH') saves.push(new URL(r.url()).pathname);
  });
  await station.press('Enter');
  await select('Readme.md').check();
  await button('Ask agent').click();
  await expect(room).toContainText('Finn has no model');
  await expect(room.getByRole('heading', { name: 'Ask Finn' })).toBeVisible();
  const portrait = room.locator('.dm-chat-avatar [data-aa-character="operations-keeper"] img');
  await expect
    .poll(() => portrait.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  await expect(button('Send')).toBeDisabled();
  const question = room.getByLabel('Question', { exact: true });
  const consent = room.getByLabel('Allow agent to read these files');
  await question.fill('Keep this question for Finn.');
  await capture('model-not-set');
  // Simulate a registry with no available models. No write or permission is implied.
  await page.route('**/api/providers', r => r.fulfill({ json: { providers: [] } }), { times: 1 });
  await button('Configure Finn').click();
  await expect(room).toContainText('No compatible models');
  await expect(room.getByRole('link', { name: /API Keys/ })).toHaveAttribute(
    'href',
    '/settings#api-keys'
  );
  await expect(button('Send')).toBeDisabled();
  await capture('model-no-provider');
  await setDefault('claude', model!);
  await button('Check again').click();
  await expect(room).toContainText(`${model} · App default`);
  await expect(button('Send')).toBeEnabled();
  await expect(consent).not.toBeChecked();
  await expect(portrait).toBeVisible();
  const edit = button('Edit model');
  await expect(edit).toBeVisible();
  await capture('model-inherited');
  await consent.check();
  await edit.press('Enter');
  const picker = room.getByRole('combobox', { name: 'Model for Finn' });
  await expect(picker.locator('option:checked')).toHaveText(`Anthropic Claude · ${model}`);
  await expect(button('Save model')).toBeDisabled();
  await expect(button('Send')).toBeDisabled();
  await capture('model-edit-default');
  await page.keyboard.press('Escape');
  await expect(edit).toBeFocused();
  await expect(question).toHaveValue('Keep this question for Finn.');
  await expect(consent).toBeChecked();
  await expect(button('Send')).toBeEnabled();
  // An explicit workspace choice wins over the otherwise usable app default.
  await json(
    await page.request.patch(agent, { data: { llm_provider: 'codex', model: 'gpt-5.3-codex' } })
  );
  await button('New conversation').click();
  await expect(room).toContainText('Finn uses Codex CLI (gpt-5.3-codex)');
  await expect(button('Send')).toBeDisabled();
  await expect(consent).toBeDisabled();
  await expect(consent).not.toBeChecked();
  await question.fill('Summarize this file.');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await room.evaluate(el => (el.scrollTop = 0));
  await capture('model-codex');
  await button('Configure Finn').click();
  await expect(picker).toBeVisible({ timeout: 30000 });
  await expect(button('Save model')).toBeDisabled();
  await expect(picker).not.toContainText('Codex (CLI)');
  await button('Cancel').click();
  await expect(question).toHaveValue('Summarize this file.');
  expect(saves).toEqual([]);
  await button('Configure Finn').click();
  await picker.selectOption({ label: `Anthropic Claude · ${model}` });
  expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await capture('model-picker');
  await button('Save model').click();
  await expect(room.locator('.dm-chat-lead')).toContainText('Anthropic (api.anthropic.com)');
  await expect(portrait).toBeVisible();
  await expect(edit).toBeVisible();
  await expect(room).not.toContainText('App default');
  await expect(button('Send')).toBeEnabled();
  await expect(consent).toBeEnabled();
  await expect(consent).not.toBeChecked();
  await expect(question).toHaveValue('Summarize this file.');
  expect(saves).toEqual([agent]);
  const profile = await json(await page.request.get('/api/agents/Finn/detail'));
  expect(profile.model || '').toBe('');
  expect(sends).toBe(0);
  unchanged();
  await capture('model-ready');
});

test('manual fallback preserves selection, handles partial failure and does not widen read-only access', async ({
  page
}) => {
  const { home, src, unchanged, station, room, capture, button, select } = await desk(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await station.press('Enter');
  await select('group Proposal.txt').check();
  expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture('narrow-selection');
  await button('Ask agent').click();
  await expect(room).toContainText('Inbox desk Manager has no model');
  await expect(room.locator('.dm-chat-avatar .agent-avatar')).toBeVisible();
  await expect(button('Configure Inbox desk Manager')).toBeVisible();
  await expect(button('Send')).toBeDisabled();
  await room.getByLabel('Question', { exact: true }).fill('Keep this question');
  await button('Check again').click();
  await expect(room.getByLabel('Question', { exact: true })).toHaveValue('Keep this question');
  await room.evaluate(el => (el.scrollTop = 0));
  await expect(room.getByRole('heading', { name: 'Ask Inbox desk Manager' })).toBeVisible();
  expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await capture('unconfigured-lead');
  await page.keyboard.press('Escape');
  await more(page, 'Suggest folders');
  await room.getByLabel('Where should the lead look?').selectOption({ label: 'Projects' });
  await button('Ask lead').click();
  await expect(room).toContainText('Your selection is safe');
  await capture('manual-fallback');
  await button('Cancel').click();
  await expect(room).toContainText('2 selected');
  await button('Move to…').click();
  await room.getByLabel('Browse destinations').selectOption({ label: 'Projects' });
  await room.getByLabel('Change group Decide later').selectOption({ label: 'Projects' });
  await button('Review changes').click();
  await expect(button('Confirm batch')).toBeVisible();
  unchanged();
  writeFileSync(join(src, filenames[0]), 'replacement');
  await button('Confirm batch').click();
  await expect(room).toContainText('13 remaining');
  await expect(room).toContainText('failed');
  await expect(room).toContainText('1 moved');
  expect(readFileSync(join(src, filenames[0]), 'utf8')).toBe('replacement');
  expect(existsSync(join(home, 'Projects', filenames[0]))).toBe(false);
  await capture('partial-failure');
  await button('Back to inbox').click();
  await expect(room).toContainText('13 new files');
  await page.keyboard.press('Escape');
  await expect(station).toContainText('13 new files');
  await page.route('**/asking-files', async r => {
    const response = await r.fetch();
    await r.fulfill({ response, json: { ...(await response.json()), read_only: true } });
  });
  await station.press('Enter');
  await expect(room).toContainText('Read-only');
  await select('all visible').check();
  await expect(button('More')).toHaveCount(0);
  await expect(button('Move to Trash…')).toHaveCount(0);
  await expect(button('Keep here')).toHaveCount(0);
  await capture('read-only');
});

test('a late suggestion cannot overwrite edits or authorize new folders', async ({ page }) => {
  const { home, station, room, button, capture, select, unchanged } = await desk(page);
  let release: () => void;
  const delay = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/download-batch', async route => {
    const req = route.request().postDataJSON();
    if (req.action !== 'suggest') return route.continue();
    await delay;
    const destination = req.approved[0];
    await route.fulfill({
      json: {
        lead: 'Delayed fixture',
        suggestions: req.items.map(() => ({
          destination,
          new_folder: 'Trip',
          reason: 'Shared project.'
        }))
      }
    });
  });
  await station.press('Enter');
  await select('group Proposal.txt').check();
  await select('Ticket.txt').check();
  await more(page, 'Suggest folders');
  await room.getByLabel('Where should the lead look?').selectOption({ label: 'Projects' });
  await button('Ask lead').click();
  await room.getByLabel('Destination for Ticket.txt').selectOption({ label: 'Keep here' });
  release!();
  await expect(room).toContainText('Delayed fixture · 0 proposed moves · 2 undecided');
  await expect(room.getByLabel('Destination for Ticket.txt').locator('option:checked')).toHaveText(
    'Keep here'
  );
  await room.getByRole('checkbox', { name: /Create Projects/ }).check();
  await expect(room).toContainText('2 proposed moves · 0 undecided');
  await capture('late-answer');
  await button('Review changes').click();
  await expect(room).toContainText('Create and move to Projects / Trip');
  await button('Cancel').click();
  expect(existsSync(join(home, 'Projects', 'Trip'))).toBe(false);
  unchanged();
});

test('approved fixture: nine moves, explicit Trash, four pending, then Undo', async ({ page }) => {
  const port = Number(process.env.ORI_SUGGESTION_FIXTURE_PORT);
  test.skip(!port, 'Needs the local Anthropic fixture endpoint');
  const inputs: any[] = [];
  const server = createServer(async (req, res) => {
    if (!req.url?.startsWith('/v1/messages')) {
      res.writeHead(404).end();
      return;
    }
    let data = '';
    for await (const chunk of req) data += chunk;
    const turn = JSON.parse(data);
    const input = JSON.parse(turn.messages[0].content[0].text);
    inputs.push(input);
    const choices = Object.fromEntries(
      filenames.map((n, i) => [n, i < 6 ? 'Projects' : i < 9 ? 'Records' : ''])
    );
    const reasons = {
      Projects: 'These names fit the project.',
      Records: 'Keep these records together.',
      '': 'No clear match.'
    };
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        id: 'fixture',
        type: 'message',
        role: 'assistant',
        model: 'claude-fixture',
        content: [{ type: 'text', text: JSON.stringify({ choices, reasons }) }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 50 }
      })
    );
  });
  await new Promise<void>((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
  try {
    const { home, src, unchanged, station, room, capture, button, select } = await desk(
      page,
      'claude-fixture'
    );
    await station.press('Enter');
    await room.getByRole('button', { name: /Proposal.txt/ }).click();
    await room.getByRole('button', { name: /Proposal v1.txt/ }).click();
    await expect(room.locator('.dm-preview pre')).toHaveText('Proposal v1.txt');
    await page.keyboard.press('Escape');
    await select('group Proof.pdf').check();
    await more(page, 'Compare contents');
    await expect(room).toContainText('Identical contents');
    await page.keyboard.press('Escape');
    await button('Clear selection').click();
    unchanged();
    await button('Suggest folders for all 14…').click();
    await room.getByLabel('Where should the lead look?').selectOption('*');
    const summary = room.getByText('Approved destinations · 3', { exact: false });
    await expect(summary).toBeVisible();
    const names = room.locator('details li');
    await expect(names.first()).toBeHidden();
    await summary.press('Enter');
    await expect(names.first()).toBeVisible();
    expect((await names.allTextContents()).sort()).toEqual(['Downloads', 'Projects', 'Records']);
    expect(inputs).toHaveLength(0);
    await capture('scope');
    await summary.click();
    await expect(names.first()).toBeHidden();
    await button('Ask lead').click();
    await expect(room).toContainText('9 proposed moves · 5 undecided');
    expect(inputs).toHaveLength(1);
    expect(Object.keys(inputs[0]).sort()).toEqual(['existing_folders', 'files', 'inbox_roots']);
    expect(inputs[0].files.map(f => f.name).sort()).toEqual([...filenames].sort());
    expect(inputs[0].existing_folders.sort()).toEqual(['Projects', 'Records']);
    await capture('proposal');
    await room.getByLabel('Destination for Proposal v1.txt').selectOption({ label: 'Records' });
    await room.getByLabel('Destination for Setup.dmg').selectOption({ label: 'Move to Trash…' });
    await button('Review changes').click();
    await expect(button('Confirm including Trash')).toBeVisible();
    await capture('confirmation');
    await button('Cancel').click();
    unchanged();
    await button('Review changes').click();
    await button('Confirm including Trash').click();
    await expect(room).toContainText('9 moved · 0 kept · 1 trashed');
    await expect(room).toContainText('4 remaining');
    await capture('receipt');
    filenames.forEach((name, i) =>
      expect(
        existsSync(
          join(
            home,
            i === 0
              ? 'Records'
              : i < 6
                ? 'Projects'
                : i < 9
                  ? 'Records'
                  : i === 9
                    ? '.Trash'
                    : 'Downloads',
            name
          )
        )
      ).toBe(true)
    );
    await page.reload();
    await station.press('Enter');
    await expect(room).toContainText('4 new files');
    await button('History').click();
    const undone = page.waitForResponse(
      r => r.url().endsWith('/download-batch') && r.request().postDataJSON()?.action === 'undo'
    );
    await button('Undo batch').click();
    await expect(room).toContainText('14 remaining');
    const response = await undone;
    const again = await page.request.post(response.url(), {
      data: response.request().postDataJSON(),
      headers: { Origin: new URL(response.url()).origin }
    });
    expect(await json(again)).toEqual(await response.json());
    unchanged();
    await capture('undo');
    await button('Back to inbox').click();
    await select('all visible').check();
    await more(page, 'Keep here');
    await room.getByLabel('Browse destinations').selectOption({ label: 'Records' });
    await room.getByLabel('Destination for Invoice.pdf').selectOption({ label: 'Records' });
    await button('Review changes').click();
    await button('Confirm batch').click();
    await expect(room).toContainText('0 remaining');
    await button('Back to inbox').click();
    await expect(room).toContainText('All caught up');
    await capture('caught-up');
    await room.getByRole('button', { name: /All files/ }).click();
    await expect(page.locator('#workspace-files-view')).toContainText('Readme.md');
    await capture('files');
    writeFileSync(join(src, 'New.txt'), 'new', { flag: 'wx' });
    // A download made outside Ori becomes visible on window focus. Changing
    // views alone need not trigger another listing after Files finishes loading.
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.locator('[data-cmd-view-mode="map"]').first().click();
    await expect(station).toContainText('1 new file');
    await station.press('Enter');
    await expect(room).toContainText('New.txt');
    await capture('new-arrival');
  } finally {
    server.close();
  }
});

test('enhanced PDF reader: local OCR, consent, partial reads and changed versions', async ({
  page
}) => {
  const codex = process.env.ORI_READER_CODEX_MODEL;
  const claude = process.env.ORI_READER_CLAUDE_MODEL;
  test.skip(!codex && !claude, 'Requires a fresh Mac demo with one explicitly selected provider');
  expect(Boolean(codex) !== Boolean(claude)).toBe(true);
  test.setTimeout(330000);
  const { src, room, station, select, button, folder } = await desk(page, claude || '', 'Finn');
  if (codex)
    await json(
      await page.request.patch(`/api/workspaces/${folder.id}/agents/Finn`, {
        data: { llm_provider: 'codex', model: codex }
      })
    );
  execFileSync('/usr/bin/swift', ['tests/helpers/reader-fixtures.swift', src]);
  const capture = (name: string) =>
    page.screenshot({
      path: `tasks/evidence-enhanced-document-reader/${codex ? 'codex' : 'claude'}-${name}.png`,
      animations: 'disabled'
    });
  const turns: boolean[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/download-chat') && r.postDataJSON().question)
      turns.push(r.postDataJSON().local_pdf_ocr === true);
  });
  const question = room.getByLabel('Question', { exact: true });
  const consent = room.getByLabel('Allow agent to read these files');
  const replies = room.locator('.dm-reply');
  const choose = async (name: string) => {
    await select(name).check();
    await button('Ask agent').click();
    await expect(room.locator('.dm-chat-lead')).toContainText(codex || claude!);
    await expect(consent).not.toBeChecked();
    await expect(room).toContainText('local Korean and English OCR');
    await expect(button('Send')).toBeEnabled();
  };
  const back = async () => {
    await page.keyboard.press('Escape');
    await button('Clear selection').click();
  };
  const ask = async (text: string) => {
    await question.fill(text);
    await button('Send').click();
  };
  await station.press('Enter');
  await choose('Locked.pdf');
  await consent.check();
  await ask('Summarize this document.');
  await expect(room).toContainText('protected PDF');
  await expect(room).toContainText('Nothing was sent.');
  await expect(consent).toBeChecked();
  await expect(question).toHaveValue('Summarize this document.');
  await expect(replies).toHaveCount(0);
  await capture('protected');
  await back();
  if (claude) {
    await choose('Scans.pdf');
    await consent.check();
    await ask('What did you read? Mention any gaps.');
    await expect(room).toContainText(/Local OCR on page \d+ of 12/);
    await capture('progress');
    // Cold starts may exhaust the file deadline before all eight attempts.
    const receipt = replies.first().locator('.dm-note');
    await expect(receipt).toContainText('unprocessed', { timeout: 65000 });
    const counts = (await receipt.innerText()).match(/(\d+) OCR .* (\d+) unprocessed/);
    expect(Number(counts?.[1])).toBeGreaterThan(0);
    expect(Number(counts?.[1])).toBeLessThanOrEqual(8);
    expect(Number(counts?.[1]) + Number(counts?.[2])).toBe(12);
    await capture('partial');
    await back();
  }
  await choose('Voyage.pdf');
  await capture('review');
  const prompt =
    'Summarize this screenplay in English. Quote the English codes with numbers on page 3 and in the final scene. Where is the key?';
  await ask(prompt);
  await expect(replies.first()).toBeVisible({ timeout: 65000 });
  await expect(replies.first()).not.toContainText(/LANTERN|COVE|umbrella/i);
  await capture('metadata');
  await consent.check();
  await ask(prompt);
  const answer = replies.nth(1);
  await expect(answer).toContainText(/BLUE LANTERN 481/i, { timeout: 65000 });
  await expect(answer).toContainText(/SILVER COVE 936/i);
  await expect(answer).toContainText(/umbrella/i);
  await expect(answer).toContainText('120 PDF pages total · 119 native · 1 OCR (p. 3)');
  await capture('summary');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await ask('In which city do they wait and where does the ferry end up? Answer in English.');
  await expect(replies.nth(2)).toContainText(/Busan/i, { timeout: 65000 });
  await expect(replies.nth(2)).toContainText(/silver cove/i);
  expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture('follow-up');
  await button('New conversation').click();
  await expect(button('Send')).toBeEnabled();
  await expect(consent).not.toBeChecked();
  await expect(replies).toHaveCount(0);
  await capture('reset');
  await consent.check();
  writeFileSync(join(src, 'Voyage.pdf'), proofPDF('Replacement'));
  await ask('Keep my draft');
  await expect(button('Review updated file')).toBeVisible();
  await expect(question).toHaveValue('Keep my draft');
  await expect(consent).not.toBeChecked();
  await expect(button('Send')).toBeDisabled();
  await capture('changed');
  expect(turns).toEqual([true, ...(claude ? [true] : []), false, true, true, true]);
});

function screenplay(src: string) {
  const name = '시나리오.pdf';
  const lines = Array.from(
    { length: 120 },
    (_, i) => `Scene ${i + 1}. The boat returns to the harbor.`
  );
  lines[119] = 'Final scene. A courier leaves a blue envelope bearing the code SPRUCE-84.';
  writeFileSync(join(src, name), textPDF(lines), { flag: 'wx' });
  return name;
}

test('live Codex Inbox chat uses the saved lead model and reads only an approved PDF', async ({
  page
}) => {
  const model = process.env.ORI_INBOX_CODEX_MODEL;
  test.skip(!model, 'Requires a fresh demo with the signed-in Codex CLI');
  test.setTimeout(210000);
  const { src, station, room, button, capture, select, folder, unchanged } = await desk(
    page,
    '',
    'Finn'
  );
  const name = screenplay(src);
  await json(
    await page.request.patch(`/api/workspaces/${folder.id}/agents/Finn`, {
      data: { llm_provider: 'codex', model }
    })
  );
  const turns: boolean[] = [];
  page.on('request', r => {
    if (!r.url().endsWith('/download-chat')) return;
    const data = r.postDataJSON();
    if (data.question && data.codex_cli) turns.push(data.read_documents);
  });
  await station.press('Enter');
  await select(name).check();
  await button('Ask agent').click();
  await expect(room.locator('.dm-chat-lead')).toContainText(`Codex CLI (OpenAI) · ${model}`);
  await expect(room.getByRole('heading', { name: 'Ask Finn' })).toBeVisible();
  await expect(room).toContainText('Codex sign-in');
  await expect(room).toContainText('limit generated tokens');
  const question = room.getByLabel('Question', { exact: true });
  const consent = room.getByLabel('Allow agent to read these files');
  await expect(consent).not.toBeChecked();
  await expect(consent).toBeEnabled();
  const draft = 'What is the code on the envelope in the final scene?';
  await question.fill(draft);
  await expect(button('Send')).toBeEnabled();
  await capture('codex-review');
  expect(turns).toEqual([]);
  const replies = room.locator('.dm-reply');
  const send = async () => {
    const response = page.waitForResponse(r => r.url().endsWith('/download-chat'), {
      timeout: 65000
    });
    await button('Send').click();
    expect((await response).status()).toBe(200);
  };
  await send();
  await expect(replies.first()).toContainText(
    /cannot|can’t|can't|unable|no access|only (?:see|have)|don't have|do not have|allow.*read/i
  );
  await expect(replies.first()).not.toContainText('SPRUCE-84');
  await capture('codex-metadata');
  await consent.check();
  await question.fill(draft);
  await send();
  await expect(replies.nth(1)).toContainText('SPRUCE-84');
  await expect(replies.nth(1)).toContainText('120 PDF pages total');
  await capture('codex-read');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await question.fill('What color was it?');
  await send();
  await expect(replies.nth(2)).toContainText(/blue/i);
  expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture('codex-follow-up');
  await button('New conversation').click();
  await expect(button('Send')).toBeEnabled();
  await expect(consent).not.toBeChecked();
  await expect(replies).toHaveCount(0);
  await capture('codex-reset');
  expect(turns).toEqual([false, true, true]);
  unchanged();
});

test('live long document renews an expired attachment, preserves the draft and reads page 120', async ({
  page
}) => {
  const model = process.env.ORI_INBOX_LIVE_MODEL;
  test.skip(!model, 'Needs direct Claude API');
  const { src, station, room, button, capture, select } = await desk(page, model);
  const name = screenplay(src);
  let stale = true;
  await page.route('**/asking-files', async route => {
    if (!stale) return route.continue();
    const response = await route.fetch();
    const listing = await response.json();
    for (const entry of listing.entries) entry.chat_selection = '1.expired';
    await route.fulfill({ response, json: listing });
  });
  await station.press('Enter');
  await select(name).check();
  stale = false;
  let release: () => void;
  const pause = new Promise<void>(resolve => {
    release = resolve;
  });
  const requests: any[] = [];
  await page.route('**/download-chat', async route => {
    requests.push(route.request().postDataJSON());
    await pause;
    await route.continue();
  });
  await button('Ask agent').click();
  const question = room.getByLabel('Question', { exact: true });
  const consent = room.getByLabel('Allow agent to read these files');
  const draft = 'What is the code on the envelope in the final scene?';
  await question.fill(draft);
  await expect(button('Send')).toBeDisabled();
  await expect(consent).not.toBeChecked();
  await capture('composer-checking');
  release!();
  await expect(button('Send')).toBeEnabled();
  await expect(question).toHaveValue(draft);
  expect(requests).toHaveLength(1);
  expect(requests[0].items[0].selection).not.toBe('1.expired');
  await consent.check();
  await button('Send').click();
  await expect(room.locator('.dm-reply')).toContainText('SPRUCE-84', { timeout: 65000 });
  await expect(room.locator('.dm-reply')).toContainText('120 PDF pages total');
  await capture('long-document');
  // Edit from an active, consented chat. Only a save can discard the old thread.
  await question.fill('Keep this follow-up');
  await button('Edit model').click();
  const picker = room.getByRole('combobox', { name: 'Model for Inbox lead' });
  await expect(picker).toBeVisible();
  await button('Cancel').click();
  await expect(consent).toBeChecked();
  await expect(room.locator('.dm-reply')).toHaveCount(1);
  await button('Edit model').click();
  const other = picker
    .locator('option:not(:checked)')
    .filter({ hasText: 'Anthropic Claude ·' })
    .first();
  const label = await other.innerText();
  await picker.selectOption({ label });
  await button('Save model').click();
  await expect(button('Send')).toBeEnabled();
  await expect(room.locator('.dm-chat-lead')).toContainText(label.split(' · ')[1]);
  await expect(room.locator('.dm-reply')).toHaveCount(0);
  await expect(consent).not.toBeChecked();
  await expect(question).toHaveValue('Keep this follow-up');
  await capture('model-changed');
  await page.keyboard.press('Escape');
  writeFileSync(join(src, name), proofPDF('July 13'));
  await button('Ask agent').click();
  await expect(button('Review updated file')).toBeVisible();
  await expect(button('Send')).toBeDisabled();
  await question.fill('Summarize this new version');
  await capture('review-updated-file');
  await button('Review updated file').click();
  await expect(button('Send')).toBeEnabled();
  await expect(consent).not.toBeChecked();
  await expect(question).toHaveValue('Summarize this new version');
  expect(requests.filter(req => req.question)).toHaveLength(1);
});

test('live Inbox chat reads only approved PDFs, follows up, resets and refuses replacement', async ({
  page
}) => {
  const model = process.env.ORI_INBOX_LIVE_MODEL;
  test.skip(!model, 'Needs direct Claude API and a fresh Mac demo with native readers enabled');
  test.setTimeout(240000);
  const { home, src, station, room, button, capture, select, unchanged } = await desk(page, model);
  const first = 'Willow v1.pdf',
    second = 'Willow v2.pdf';
  const one = proofPDF('June 3'),
    two = proofPDF('June 7');
  writeFileSync(join(src, first), one, { flag: 'wx' });
  writeFileSync(join(src, second), two, { flag: 'wx' });
  let turns = 0;
  page.on('request', r => {
    if (r.url().endsWith('/download-chat') && r.postDataJSON()?.question) turns++;
  });
  await station.press('Enter');
  const search = room.getByLabel('Search filenames');
  await search.fill('Willow');
  await room.getByLabel('Sort by').selectOption('Name');
  await room.getByRole('button', { name: /Willow.pdf/ }).click();
  await room.getByRole('button', { name: /Willow v1.pdf/ }).press('Enter');
  await expect(room.locator('.dm-preview')).toContainText('June 3');
  await button('Open in Preview').click();
  await expect(room).toContainText('Open request accepted.');
  await capture('opened-preview');
  await button('Next').click();
  await expect(room.locator('.dm-preview')).toContainText('June 7');
  await button('Ask agent').click();
  await expect(room).toContainText('1 file · Up to 6');
  await expect(room).not.toContainText(first);
  await button('Summarize').click();
  await expect(room.getByLabel('Question', { exact: true })).toHaveValue(/Summarize/);
  await capture('ask-one');
  await page.keyboard.press('Escape');
  // Preview can update LastUsedDate, invalidating the listed ctime. Explicitly
  // refresh before selecting rather than silently substituting a new version.
  await button('Refresh').click();
  await search.fill('Willow');
  await select('group Willow.pdf').check();
  await more(page, 'Compare contents');
  await expect(room).toContainText('Different contents');
  await capture('different');
  await button('Explain differences').click();
  await expect(room.getByLabel('Question', { exact: true })).toHaveValue(
    'What changed between these files?'
  );
  await expect(room.getByLabel('Allow agent to read these files')).not.toBeChecked();
  await capture('explain-review');
  await page.keyboard.press('Escape');
  await search.fill('v2.pdf');
  await button('Ask agent').press('Enter');
  await expect(room.getByRole('heading', { name: 'Ask Inbox lead' })).toBeVisible();
  await expect(room.locator('.dm-chat-lead')).toContainText('Anthropic (api.anthropic.com)');
  await expect(room).toContainText('1 hidden by filters');
  await expect(room).toContainText(first);
  await expect(room).toContainText(second);
  await expect(button('Open in Preview')).toHaveCount(2);
  const consent = room.getByLabel('Allow agent to read these files');
  const question = room.getByLabel('Question', { exact: true });
  const replies = room.locator('.dm-reply');
  await expect(consent).not.toBeChecked();
  await button('Explain differences').click();
  expect(turns).toBe(0);
  await capture('metadata-review');
  const send = async (status = 200) => {
    const response = page.waitForResponse(r => r.url().endsWith('/download-chat'), {
      timeout: 65000
    });
    await button('Send').click();
    expect((await response).status()).toBe(status);
  };
  await send();
  await expect(replies.first()).toContainText(
    /cannot|can’t|can't|unable|no access|only (?:see|have)|don't have|do not have|allow.*read/i
  );
  await expect(replies.first()).not.toContainText(/June|delivery date/i);
  await capture('metadata-answer');
  await consent.check();
  await button('Explain differences').click();
  await capture('read-consent');
  await send();
  await expect(replies.nth(1)).toContainText(/June 3/);
  await expect(replies.nth(1)).toContainText(/June 7/);
  await expect(room.locator('.dm-chat-files')).toContainText('Read · extracted text');
  await capture('read-answer');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await question.fill('How many days later was that?');
  await send();
  await expect(replies.nth(2)).toContainText(/4 days|four days/i);
  expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture('follow-up-narrow');
  await button('New conversation').click();
  await expect(consent).toBeVisible();
  await expect(consent).not.toBeChecked();
  await expect(replies).toHaveCount(0);
  await capture('new-conversation');
  await page.keyboard.press('Escape');
  await expect(room).toContainText('2 selected');
  await button('Move to…').click();
  await room.getByLabel('Browse destinations').selectOption({ label: 'Projects' });
  await room.getByLabel('Destination for ' + first).selectOption({ label: 'Projects' });
  await room.getByLabel('Destination for ' + second).selectOption({ label: 'Keep here' });
  await button('Review changes').click();
  await expect(button('Confirm batch')).toBeVisible();
  await capture('willow-review');
  await button('Confirm batch').click();
  await expect(room).toContainText('1 moved · 1 kept');
  await expect(room).toContainText('14 remaining');
  expect(readFileSync(join(home, 'Projects', first), 'utf8')).toBe(one);
  await button('Undo batch').click();
  await expect(room).toContainText('16 remaining');
  await capture('willow-undo');
  await button('Back to inbox').click();
  await expect(select('group Willow.pdf')).toBeVisible();
  expect(readFileSync(join(src, first), 'utf8')).toBe(one);
  expect(readFileSync(join(src, second), 'utf8')).toBe(two);
  unchanged();
  await select('group Willow.pdf').check();
  await button('Ask agent').click();
  await consent.check();
  await question.fill('What changed?');
  writeFileSync(join(src, first), proofPDF('June 9'));
  await send(409);
  await expect(button('Review updated files')).toBeVisible();
  await expect(room).toContainText('Nothing was sent');
  await expect(question).toHaveValue('What changed?');
  await expect(consent).not.toBeChecked();
  await expect(button('Send')).toBeDisabled();
  await capture('replacement-refused');
  await button('Review updated files').click();
  await expect(button('Send')).toBeEnabled();
  await expect(consent).not.toBeChecked();
  await expect(question).toHaveValue('What changed?');
  expect(turns).toBe(4);
});

test('live Claude suggestion is distinct from the fixture and changes nothing', async ({
  page
}) => {
  const model = process.env.ORI_SUGGESTION_LIVE_MODEL;
  test.skip(!model, 'Needs the live Claude API demo');
  const { station, room, button, unchanged, capture, select } = await desk(page, model);
  await station.press('Enter');
  await select('group Proposal.txt').check();
  await more(page, 'Suggest folders');
  await room.getByLabel('Where should the lead look?').selectOption({ label: 'Projects' });
  await expect(room).toContainText('Approved destinations · 1');
  await button('Ask lead').click();
  await expect(room).toContainText('Inbox lead ·', { timeout: 65000 });
  unchanged();
  await capture('live-claude');
});
