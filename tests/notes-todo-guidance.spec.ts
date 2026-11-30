import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// scripts/e2e-fresh.sh --sandbox-env NOTES_TODO_SANDBOX tests/notes-todo-guidance.spec.ts
const sandbox = process.env.NOTES_TODO_SANDBOX;
const evidence = process.env.NOTES_TODO_EVIDENCE;
const brain = '/api/personal-assistant/second-brain';
const receipt = 'Saved to My Notes → Inbox.';
const tip =
  'This is a note. When Ori reviews it, you can choose which items to track as follow-ups.';
const editorHint = 'Add this in your notes editor: - [ ] Call the dentist.';
const items = ['Renew library books', 'Pick up paint samples'];
const markdown = items.map(item => '- [ ] ' + item).join('\n');
test.skip(!sandbox, 'Requires a fresh isolated demo server');
test.describe.configure({ mode: 'serial' });
let hq: string;
let inbox: string;

test.beforeAll(async ({ request, baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('localhost');
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync(process.cwd())}`
  );
  hq = await freshGuidedHQ(request, { includeNotes: true });
  // These journeys begin on the map, after its unrelated first-visit sheet.
  expect(
    (await request.post('/api/personal-hq/first-visit-state', { data: { state: 'done' } })).ok()
  ).toBeTruthy();
  const view = (await (await request.get(`${brain}?view=connection`)).json()).second_brain;
  expect(view.source.origin).toBe('created_by_ori');
  inbox = realpathSync(join(view.source.path, 'Inbox'));
  expect(inbox.startsWith(realpathSync(sandbox!) + '/')).toBe(true);
});

test('both Quick notes save the same two keyboard-added items in one Markdown note', async ({
  page
}) => {
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(hq + '?mode=map');
  await page
    .getByRole('region', { name: 'HQ grounds' })
    .locator('[data-cmd-hq-station="second-brain"]')
    .press('Enter');
  const inventory = page.getByRole('dialog', { name: 'Note inventory' });
  await inventory.getByRole('button', { name: 'Quick note' }).press('Enter');
  const writes: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().includes(brain)) writes.push(new URL(r.url()).pathname);
  });
  for (const source of ['hq', 'my-notes']) {
    if (source === 'my-notes') {
      await inventory.getByRole('link', { name: 'Open My Notes' }).press('Enter');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('#darkModeToggle').click();
      await page.getByRole('button', { name: 'Quick note', exact: true }).press('Enter');
    }
    const dialog = source === 'hq' ? inventory : page.getByRole('dialog', { name: 'Quick note' });
    const field = dialog.getByRole('textbox');
    const add = dialog.getByRole('button', { name: 'Add to-do' });
    const before = new Set(readdirSync(inbox));
    const writeCount = writes.length;
    await expect(field).toHaveAccessibleDescription(
      'Making a list? Add a to-do, or type - [ ] Call the dentist.'
    );
    await expect(field).toBeFocused();
    // Near the limit, don't insert half a marker or truncate someone's draft.
    await field.fill('x'.repeat(3998));
    await expect(add).toBeDisabled();
    await field.fill('');
    for (const [index, item] of items.entries()) {
      // A trailing newline is already a fresh line; don't introduce a blank one.
      if (source === 'my-notes' && index > 0) await field.press('Enter');
      // Even with existing text selected, starting a to-do preserves it.
      await field.press('ControlOrMeta+a');
      await field.press('Tab');
      await expect(add).toBeFocused();
      await page.keyboard.press(index === 0 ? 'Enter' : 'Space');
      await expect(field).toBeFocused();
      await page.keyboard.type(item);
    }
    await expect(field).toHaveValue(markdown);
    expect(writes).toHaveLength(writeCount);
    if (evidence) await page.screenshot({ path: join(evidence, source + '-checklist.png') });
    await dialog.getByRole('button', { name: 'Save to Inbox' }).press('Enter');
    const message = page.getByRole('status').filter({ hasText: receipt });
    await expect(message).toHaveText(source === 'hq' ? `${receipt} ${tip}` : receipt);
    if (evidence) await page.screenshot({ path: join(evidence, source + '-saved.png') });
    expect(writes.slice(writeCount)).toEqual([brain + '/capture']);
    const added = readdirSync(inbox).filter(name => !before.has(name));
    expect(added).toHaveLength(1);
    const note = readFileSync(join(inbox, added[0]), 'utf8');
    expect(note).toContain(`\n---\n${markdown}\n\nCaptured by Ori on `);
  }
});

test('a fresh tab learns from a confirmed typed checklist, not a plain note or a failed save', async ({
  page
}) => {
  await installLocalCdn(page);
  await page.goto('/my-notes');
  const open = page.getByRole('button', { name: 'Quick note', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Quick note' });
  const field = dialog.getByRole('textbox');
  await open.press('Enter');
  await field.fill('A note about the week.');
  await dialog.getByRole('button', { name: 'Save to Inbox' }).press('Enter');
  const message = page.locator('[data-my-notes-notice]');
  await expect(message).toHaveText(receipt);
  await open.press('Enter');
  await field.fill(markdown);
  await page.route(
    `**${brain}/capture`,
    route => route.fulfill({ status: 503, json: { error: 'Please try again.' } }),
    { times: 1 }
  );
  const before = readdirSync(inbox);
  const save = dialog.getByRole('button', { name: 'Save to Inbox' });
  await save.press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText('Please try again.');
  await expect(field).toHaveValue(markdown);
  await expect(page.getByText(tip, { exact: false })).toHaveCount(0);
  expect(readdirSync(inbox)).toEqual(before);
  if (evidence) await page.screenshot({ path: join(evidence, 'my-notes-failed.png') });
  await save.press('Enter');
  await expect(message).toHaveText(`${receipt} ${tip}`);
});

test('a read-only notebook offers the example in both places, never a write action', async ({
  page,
  baseURL
}) => {
  await installLocalCdn(page);
  await page.goto('/my-notes');
  await page.getByRole('button', { name: 'Quick note', exact: true }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Quick note' });
  await expect(dialog.getByRole('button', { name: 'Add to-do' })).toBeVisible();
  execFileSync('./scripts/my-notes-demo-source.sh', [new URL(baseURL!).port, 'external', sandbox!]);
  // The same connection refresh the settings drawer dispatches: an empty
  // writable composer must not survive a switch to an external notebook.
  await page.evaluate(() => document.dispatchEvent(new Event('personal-assistant:second-brain')));
  await expect(dialog).toBeHidden();
  await expect(page.getByText(editorHint, { exact: false })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(hq + '?mode=map');
  await page
    .getByRole('region', { name: 'HQ grounds' })
    .locator('[data-cmd-hq-station="second-brain"]')
    .press('Enter');
  const inventory = page.getByRole('dialog', { name: 'Note inventory' });
  await expect(inventory.getByText(editorHint, { exact: false })).toBeVisible();
  await expect(
    inventory.getByRole('button', { name: /Quick note|Add to-do|Save to Inbox/ })
  ).toHaveCount(0);
  if (evidence) await page.screenshot({ path: join(evidence, 'hq-read-only.png') });
  await inventory.getByRole('link', { name: 'Open My Notes' }).press('Enter');
  await expect(page.getByText(editorHint, { exact: false })).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Quick note|first note|Add to-do|Save to Inbox/ })
  ).toHaveCount(0);
  if (evidence) await page.screenshot({ path: join(evidence, 'my-notes-read-only.png') });
});
