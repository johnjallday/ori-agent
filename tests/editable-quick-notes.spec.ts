import { expect, test, type Page } from '@playwright/test';
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.EDIT_NOTES_SANDBOX;
const evidence = process.env.EDIT_NOTES_EVIDENCE;
const brain = '/api/personal-assistant/second-brain';
test.skip(!sandbox, 'Use scripts/e2e-fresh.sh --sandbox-env EDIT_NOTES_SANDBOX');
test.describe.configure({ mode: 'serial' });
let hq: string, inbox: string, name: string, footer: string, originalNames: string[];
const file = () => readFileSync(join(inbox, name), 'utf8');
async function shot(page: Page, state: string) {
  if (evidence) await page.screenshot({ path: join(evidence, state + '.png') });
}
async function inventory(page: Page) {
  await page.goto(hq + '?mode=map');
  await page
    .getByRole('region', { name: 'HQ grounds' })
    .locator('[data-cmd-hq-station="second-brain"]:not(.is-loading)')
    .click();
  return page.getByRole('dialog', { name: 'Note inventory' });
}
async function openHQ(page: Page) {
  const panel = await inventory(page);
  await panel.locator(`[data-note-inventory-value="inbox:${name}"]`).press('Enter');
  return panel;
}

test.beforeAll(async ({ request, baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe('localhost');
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync(process.cwd())}`
  );
  hq = await freshGuidedHQ(request, { includeNotes: true });
  expect(
    (await request.post('/api/personal-hq/first-visit-state', { data: { state: 'done' } })).ok()
  ).toBeTruthy();
  const view = (await (await request.get(`${brain}?view=connection`)).json()).second_brain;
  expect(view.source.origin).toBe('created_by_ori');
  inbox = realpathSync(join(view.source.path, 'Inbox'));
  expect(inbox.startsWith(realpathSync(sandbox!) + '/')).toBe(true);
  const res = await request.post(brain + '/capture', {
    data: { text: 'Buy mac mini', source_ref: view.browse_ref, request_id: 'edit-demo' }
  });
  expect(res.ok()).toBeTruthy();
  name = basename((await res.json()).capture.note);
  originalNames = readdirSync(inbox);
  footer = file().match(/\n\nCaptured by Ori on \d{4}-\d{2}-\d{2}\.\n$/)![0];
});
test.beforeEach(async ({ page }) => {
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('edit from HQ, then open the same file and cancel a draft in My Notes', async ({ page }) => {
  const panel = await openHQ(page);
  await panel.getByRole('button', { name: 'Edit', exact: true }).press('Enter');
  const field = panel.getByRole('textbox', { name: 'Quick note text' });
  await expect(field).toBeFocused();
  await panel.getByRole('button', { name: 'Turn line into to-do' }).press('Space');
  await panel.getByRole('button', { name: 'Add to-do' }).press('Enter');
  await page.keyboard.type('Compare memory options');
  const text = '- [ ] Buy mac mini\n- [ ] Compare memory options';
  await expect(field).toHaveValue(text);
  await shot(page, 'hq-edit');
  await panel.getByRole('button', { name: 'Save', exact: true }).press('Enter');
  await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  expect(file()).toContain(text + footer);
  expect(readdirSync(inbox)).toEqual(originalNames);
  await panel.getByRole('link', { name: 'Read full note' }).press('Enter');
  await page.getByRole('button', { name: 'Edit', exact: true }).press('Enter');
  const draft = page.getByRole('textbox', { name: 'Quick note text' });
  await expect(draft).toHaveValue(text);
  const before = file();
  await draft.fill('unsaved');
  await page.getByRole('button', { name: 'Cancel', exact: true }).press('Enter');
  await expect(draft).toHaveCount(0);
  expect(file()).toBe(before);
  await shot(page, 'my-notes-cancel');
});

test('toggle just one item across readers and reopen it with Space', async ({ page }) => {
  await page.goto('/my-notes');
  await page.getByRole('button', { name, exact: true }).press('Enter');
  const first = page.getByRole('checkbox', { name: 'Buy mac mini', exact: true });
  const second = page.getByRole('checkbox', { name: 'Compare memory options' });
  await first.click();
  await expect(first).toBeChecked();
  await expect(second).not.toBeChecked();
  await shot(page, 'my-notes-checked');
  expect(file()).toContain('- [x] Buy mac mini\n- [ ] Compare memory options' + footer);
  const panel = await openHQ(page);
  await expect(first).toBeChecked();
  await expect(second).not.toBeChecked();
  await shot(page, 'hq-checked');
  await first.press('Space');
  await expect(first).not.toBeChecked();
  await expect(first).toBeFocused();
  await panel.getByRole('link', { name: 'Read full note' }).press('Enter');
  await expect(first).not.toBeChecked();
  await expect(second).not.toBeChecked();
  expect(file()).toContain('- [ ] Buy mac mini\n- [ ] Compare memory options' + footer);
  expect(readdirSync(inbox)).toEqual(originalNames);
});

test('an external change wins over both a pending draft and a checkbox toggle', async ({
  page,
  context
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/my-notes');
  await page.locator('#darkModeToggle').click();
  await page.getByRole('button', { name, exact: true }).press('Enter');
  const edit = page.getByRole('button', { name: 'Edit', exact: true });
  await edit.press('Enter');
  const field = page.getByRole('textbox', { name: 'Quick note text' });
  const edited = 'Compare configurations:\n' + (await field.inputValue());
  await field.fill(edited);
  await page.getByRole('button', { name: 'Save', exact: true }).press('Enter');
  await expect(edit).toBeVisible();
  expect(file()).toContain(edited + footer);
  await edit.press('Enter');
  await field.fill('Draft to keep');
  const map = await context.newPage();
  await installLocalCdn(map);
  const panel = await openHQ(map);
  const box = panel.getByRole('checkbox', { name: 'Buy mac mini' });
  await expect(box).not.toBeChecked();
  // This deliberately uses only this test's verified disposable Inbox.
  const external = file().replace('Compare configurations:', 'Changed in my editor:');
  writeFileSync(join(inbox, name), external);
  await box.press('Space');
  await expect(panel.getByRole('alert')).toContainText('This note changed');
  await expect(box).not.toBeChecked();
  await shot(map, 'hq-toggle-refused');
  await page.getByRole('button', { name: 'Save', exact: true }).press('Enter');
  await expect(page.getByRole('alert')).toContainText('Your draft is here to copy');
  await expect(field).toHaveValue('Draft to keep');
  await expect(field).toBeEditable();
  expect(file()).toBe(external);
  await shot(page, 'my-notes-conflict-mobile');
  await map.close();
});

test('neither reader offers write controls on a selected connected note', async ({
  page,
  baseURL
}) => {
  execFileSync('./scripts/my-notes-demo-source.sh', [new URL(baseURL!).port, 'external', sandbox!]);
  await page.goto('/my-notes');
  await page.getByRole('button', { name: 'Welcome.md', exact: true }).press('Enter');
  const reader = page.locator('.my-notes-reader');
  await expect(reader).toContainText('connected folder');
  const writeButtons = /^(Edit|Save|Add to-do|Turn line into to-do|Quick note)$/;
  await expect(reader.getByRole('button', { name: writeButtons })).toHaveCount(0);
  await expect(reader.getByRole('checkbox')).toHaveCount(0);
  const panel = await inventory(page);
  await panel.locator('[data-note-inventory-value="file:Welcome.md"]').press('Enter');
  await expect(panel.locator('.hq-note-inventory__inspector')).toContainText('connected folder');
  await expect(panel.getByRole('button', { name: writeButtons })).toHaveCount(0);
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
  await shot(page, 'hq-read-only');
});
