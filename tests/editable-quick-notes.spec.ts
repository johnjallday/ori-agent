import { expect, test, type Page } from '@playwright/test';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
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
    .locator('[data-cmd-hq-station="second-brain"]')
    .press('Enter');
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
