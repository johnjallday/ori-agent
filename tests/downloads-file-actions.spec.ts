import { test, expect, type Page } from '@playwright/test';
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  demoHome,
  json,
  localModel,
  requireMailroomDemo,
  textPDF
} from './helpers/downloads-mailroom';
import { installLocalCdn } from './helpers/offline-cdn';

// What a person asks of one download, on a fresh isolated `wt demo` per test
// with a model server this test answers for:
//   LM_STUDIO_BASE_URL=http://127.0.0.1:19851/v1 wt demo 8931
//   ORI_FILE_ACTIONS_MODEL_PORT=19851 … playwright test tests/downloads-file-actions.spec.ts
requireMailroomDemo();
test.describe.configure({ retries: 0, timeout: 180000 });

const modelPort = Number(process.env.ORI_FILE_ACTIONS_MODEL_PORT);
const evidence = 'tasks/evidence-downloads-file-actions';
const invoice = 'Northstar-Invoice-1042.pdf';
const invoiceText =
  'Northstar Studio. Invoice 1042. Three days of studio rental. Total due: $1,260. Due December 31, 2026.';
const asking = 'Read this invoice and email Sarah for payment approval.';

let model: Awaited<ReturnType<typeof localModel>>;
test.beforeEach(async () => {
  test.skip(!modelPort, 'Needs a demo that uses the local model of this test');
  model = await localModel(modelPort);
});
test.afterEach(() => model?.close());

async function card(page: Page, files: Record<string, string | Buffer>) {
  page.setDefaultTimeout(20000);
  const home = await demoHome(page);
  const src = join(home, 'Downloads');
  for (const name of [src, join(home, 'Finance')]) mkdirSync(name, { recursive: true });
  mkdirSync(evidence, { recursive: true });
  for (const [name, body] of Object.entries(files))
    writeFileSync(join(src, name), body, { flag: 'wx' });
  const post = async (url: string, data: unknown) => json(await page.request.post(url, { data }));
  const face = { mode: 'character', character: { catalog_id: 'operations-keeper' } };
  for (const name of ['Avery', 'Casey'])
    await post('/api/agents', {
      name,
      role: 'orchestrator',
      llm_provider: 'lmstudio',
      model: 'fixture-small',
      appearance: face
    });
  const { folder } = await post('/api/workspaces', {
    name: 'Post office',
    entry_agent_name: 'Avery'
  });
  const links: Record<string, string> = {};
  for (const name of ['Downloads', 'Finance'])
    links[name] = (
      await post(`/api/workspaces/${folder.id}/directories`, { path: join(home, name), name })
    ).directory.id;
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  await page.goto(`/workspaces/${folder.folder_slug}?mode=map`);
  const station = page.locator(`[data-cmd-hq-station="folder:${links.Downloads}"]:visible`).first();
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const button = (name: string | RegExp) => room.getByRole('button', { name, exact: true });
  const heading = (name: string) => room.getByRole('heading', { name, exact: true });
  const box = room.getByLabel('What would you like me to do?');
  const open = async (name: string) => {
    if (!(await room.isVisible())) await station.press('Enter');
    await room.locator('.dm-item', { hasText: name }).first().click();
    await expect(heading(name)).toBeVisible();
    await expect(box).toBeVisible();
  };
  const type = async (text: string) => {
    await box.fill(text);
    await box.press('Enter');
  };
  const shot = (name: string) =>
    page.screenshot({ path: join(evidence, `${name}.png`), animations: 'disabled' });
  return { home, src, folder, links, room, button, heading, box, open, type, shot, post, station };
}

// Nothing runs outside its screen, in any size or theme.
async function everyScreen(page: Page, name: string) {
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  for (const [size, width, height] of [
    ['narrow', 390, 844],
    ['wide', 1280, 860]
  ] as const)
    for (const theme of ['dark', 'light']) {
      await page.setViewportSize({ width, height });
      await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
      expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({
        path: join(evidence, `${name}-${size}-${theme}.png`),
        animations: 'disabled'
      });
    }
}

const question = 'What is the total, and when is it due?';

test('a question asks first, is allowed once and says what was read', async ({ page }) => {
  const { src, room, button, heading, box, open, type, shot } = await card(page, {
    [invoice]: textPDF([invoiceText]),
    'Long report.md': 'A line of the long report.\n'.repeat(20000),
    'Setup.zip': 'archive',
    'Broken.txt': '\x00not text',
    'Notes.txt': 'Meet Harbor Audio on Monday.'
  });
  const allow = button('Allow once');

  await test.step('the card has a box and the buttons, and nothing has been sent', async () => {
    await open(invoice);
    await expect(button('Ask agent')).toHaveCount(0);
    for (const name of ['Summarize', 'Organize', 'Create ticket', 'More'])
      await expect(button(name)).toBeVisible();
    await expect(button('Continue with request')).toBeDisabled();
    await expect(box).toHaveAttribute('placeholder', /Ask Avery/);
    await box.fill('Two lines');
    await box.press('Shift+Enter');
    await expect(box).toHaveValue('Two lines\n');
    await everyScreen(page, '1-card');
  });

  await test.step('the step names the file, the agent and the model, and quotes the request', async () => {
    await type(question);
    await expect(heading('Ask about this file')).toBeVisible();
    await expect(heading('Let Avery read this file?')).toBeVisible();
    for (const said of [
      invoice,
      `“${question}”`,
      'fixture-small',
      'Only this file',
      'local Korean'
    ])
      await expect(room).toContainText(said);
    await button('Preview').click();
    await expect(room.locator('.dm-preview')).toContainText('Northstar Studio');
    await button('Preview').click();
    await everyScreen(page, '1-step');
    expect(model.turns).toHaveLength(0);
    await button('Cancel').click();
    await expect(heading(invoice)).toBeVisible();
    await expect(box).toHaveValue(question);
    await box.press('Enter');
    await expect(allow).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(box).toHaveValue(question);
    expect(model.turns).toHaveLength(0);
  });

  await test.step('allowed once, it reads that file and shows what was read', async () => {
    model.reply = async () => 'The total is $1,260, due December 31, 2026.';
    await box.press('Enter');
    await allow.dblclick();
    await expect(heading('Answer')).toBeVisible();
    await expect(room.locator('.dm-answer')).toHaveText(
      'The total is $1,260, due December 31, 2026.'
    );
    await expect(room).toContainText('Read · extracted text · 1 PDF pages total');
    expect(model.turns).toHaveLength(1);
    const [{ input, raw }] = model.turns;
    expect(input.question).toBe(question);
    expect(input.files[0].excerpt).toContain('Three days of studio rental');
    for (const other of ['Notes.txt', 'Harbor Audio', src]) expect(raw).not.toContain(other);
    await everyScreen(page, '1-answer');
    await button('Other actions').click();
    await expect(box).toHaveValue(question);
  });

  await test.step('the next request asks again', async () => {
    await box.fill('');
    await button('Summarize').click();
    await expect(heading('Summarize')).toBeVisible();
    await expect(room).toContainText('“Summarize this file.”');
    await expect(allow).toBeVisible();
    expect(model.turns).toHaveLength(1);
    await allow.click();
    await expect(heading('Summary')).toBeVisible();
    expect(model.turns).toHaveLength(2);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  });

  await test.step('a long file is said to be read in part', async () => {
    await open('Long report.md');
    await button('Summarize').click();
    await allow.click();
    await expect(heading('Summary')).toBeVisible();
    await expect(room).toContainText('Avery could read only part of this file.');
    await expect(room.locator('.dm-partial')).toContainText('Read · truncated');
    await shot('1-partial');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  });

  await test.step('what cannot be read is said before asking, or after, and is not sent', async () => {
    const before = model.turns.length;
    await open('Setup.zip');
    await type('What is in this?');
    await expect(heading('Avery can’t read this file')).toBeVisible();
    await expect(room).toContainText('Ori can’t read ZIP files.');
    await expect(allow).toHaveCount(0);
    await shot('1-unreadable-type');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await open('Broken.txt');
    await button('Summarize').click();
    await allow.click();
    await expect(heading('Avery couldn’t read this file')).toBeVisible();
    await expect(room).toContainText('no readable text, so nothing was sent');
    await expect(button('Ask again')).toHaveCount(0);
    await shot('1-unreadable-text');
    await button('Back to file').click();
    await page.keyboard.press('Escape');
    expect(model.turns).toHaveLength(before);
  });
});

test('a change, a failure or a Cancel sends nothing twice and keeps the request', async ({
  page
}) => {
  const { home, src, folder, room, button, heading, box, open, type, shot, post } = await card(
    page,
    { [invoice]: textPDF([invoiceText]) }
  );
  const allow = button('Allow once');
  const progress = room.locator('.dm-progress');

  await test.step('a replaced file or another agent is looked at again before anything is sent', async () => {
    const before = model.turns.length;
    await open(invoice);
    await type(question);
    await expect(allow).toBeVisible();
    renameSync(join(src, invoice), join(home, 'old.pdf'));
    writeFileSync(join(src, invoice), textPDF(['Another invoice.']));
    await allow.click();
    await expect(room).toContainText('Nothing was sent. Another file took this name.');
    await expect(room).toContainText(`“${question}”`);
    await shot('1-replaced');
    await post(`/api/workspaces/${folder.id}/agents`, { agent_name: 'Casey' });
    const gone = await page.request.delete(`/api/workspaces/${folder.id}/agents/Avery`);
    expect(gone.ok(), await gone.text()).toBe(true);
    // The page may hear of it by itself. Pressing the old step must not matter.
    await allow.click({ timeout: 3000 }).catch(() => {});
    await expect(heading('Let Casey read this file?')).toBeVisible();
    await expect(room).toContainText('Casey now helps with Downloads.');
    expect(model.turns).toHaveLength(before);
    await shot('1-another-agent');
    await button('Cancel').click();
    await expect(box).toHaveValue(question);
  });

  await test.step('a failure and a Cancel midway are never sent again by themselves', async () => {
    const before = model.turns.length;
    model.reply = async () => 500;
    await box.press('Enter');
    await allow.click();
    await expect(heading('No answer')).toBeVisible();
    await expect(room).toContainText('It may have received this request');
    expect(model.turns).toHaveLength(before + 1);
    await shot('1-failed');
    let release = () => {};
    model.reply = () => new Promise(done => (release = () => done('Too late.')));
    await button('Ask again').click();
    await expect(allow).toBeVisible();
    expect(model.turns).toHaveLength(before + 1);
    await allow.click();
    await expect(progress).toContainText('Waiting for Casey');
    await shot('1-waiting');
    await button('Cancel').click();
    await expect(heading(invoice)).toBeVisible();
    await expect(room).toContainText('Cancelled. Casey may already have received this request.');
    await expect(box).toHaveValue(question);
    release();
    await page.waitForTimeout(1500);
    await expect(heading(invoice)).toBeVisible();
    expect(model.turns).toHaveLength(before + 2);
  });
});

test('without a model the request waits for one, and without an agent the file actions stay', async ({
  page
}) => {
  const { src, folder, room, button, heading, box, open, type, shot } = await card(page, {
    [invoice]: textPDF([invoiceText])
  });
  const allow = button('Allow once');

  await test.step('with no model the setup is right there and the request waits', async () => {
    await json(
      await page.request.patch(`/api/workspaces/${folder.id}/agents/Avery`, {
        data: { llm_provider: 'codex', model: 'gpt-5.3-codex' }
      })
    );
    await open(invoice);
    await type(question);
    await expect(heading('Avery needs a model first')).toBeVisible();
    await expect(room).toContainText(`“${question}”`);
    await expect(allow).toHaveCount(0);
    await shot('1-no-model');
    await button('Configure Avery').click();
    const picker = room.getByRole('combobox', { name: 'Model for Avery' });
    await picker.selectOption({ label: 'LM Studio (Local) · fixture-large' });
    await shot('1-choose-model');
    await button('Save model').click();
    await expect(heading('Let Avery read this file?')).toBeVisible();
    await expect(room).toContainText('Model saved. Nothing was sent.');
    await expect(room).toContainText('fixture-large');
    await expect(room).toContainText(`“${question}”`);
    expect(model.turns).toHaveLength(0);
    // Escape first cancels the choice of a model, then the step.
    await button('Edit model').click();
    await expect(allow).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(allow).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(box).toHaveValue(question);
  });

  await test.step('a read-only Downloads has no box and nothing to ask', async () => {
    chmodSync(src, 0o555);
    try {
      await page.keyboard.press('Escape');
      await room.locator('.dm-item', { hasText: invoice }).click();
      await expect(room).toContainText('Read-only. Check folder permissions in Files.');
      await expect(button('Create ticket')).toBeVisible();
      await expect(box).toHaveCount(0);
      await expect(button('Summarize')).toHaveCount(0);
      await shot('1-read-only');
    } finally {
      chmodSync(src, 0o755);
    }
    await page.keyboard.press('Escape');
    await open(invoice);
    await expect(box).toHaveValue(question);
  });

  await test.step('with nobody to ask, the file’s own actions stay', async () => {
    const cleared = await page.request.delete(`/api/workspaces/${folder.id}/roles/manager`);
    expect(cleared.ok(), await cleared.text()).toBe(true);
    await expect(heading('What would you like to do?')).toBeVisible({ timeout: 20000 });
    await expect(box).toHaveCount(0);
    await expect(button('Summarize')).toHaveCount(0);
    for (const name of ['Organize', 'Create ticket', 'More'])
      await expect(button(name)).toBeVisible();
    await shot('1-no-agent');
  });
});
