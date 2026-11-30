import { expect, test } from '@playwright/test';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// scripts/e2e-fresh.sh --sandbox-env NOTES_TODO_SANDBOX tests/notes-todo-guidance.spec.ts
const sandbox = process.env.NOTES_TODO_SANDBOX;
const evidence = process.env.NOTES_TODO_EVIDENCE;
const brain = '/api/personal-assistant/second-brain';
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
  const dismiss = page.getByRole('button', { name: 'Maybe later' });
  if (await dismiss.isVisible()) await dismiss.click();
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
    for (const item of items) {
      // Even with existing text selected, starting a to-do preserves it.
      await field.press('ControlOrMeta+a');
      await field.press('Tab');
      await expect(add).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(field).toBeFocused();
      await page.keyboard.type(item);
    }
    await expect(field).toHaveValue(markdown);
    expect(writes).toHaveLength(writeCount);
    if (evidence) await page.screenshot({ path: join(evidence, source + '-checklist.png') });
    await dialog.getByRole('button', { name: 'Save to Inbox' }).press('Enter');
    await expect(page.getByText('Saved to My Notes → Inbox.', { exact: false })).toBeVisible();
    expect(writes.slice(writeCount)).toEqual([brain + '/capture']);
    const added = readdirSync(inbox).filter(name => !before.has(name));
    expect(added).toHaveLength(1);
    const note = readFileSync(join(inbox, added[0]), 'utf8');
    expect(note).toContain(`\n---\n${markdown}\n\nCaptured by Ori on `);
  }
});
