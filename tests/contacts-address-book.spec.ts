import { expect, test, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// ./scripts/demo-beeper.sh 18375
// export "$(./scripts/demo-mac-contacts.sh)"
// ORI_DISABLE_NATIVE_SECRET_STORE=1 ORI_VAULT_PASSPHRASE=made-up \
//   ORI_BEEPER_STANDIN_PORT=18375 ./scripts/e2e-fresh.sh tests/contacts-address-book.spec.ts
//
// Beeper and your Mac's Contacts app are both stand-ins. No model is part of it.
// The second test goes on with the HQ of the first.
const port = process.env.ORI_BEEPER_STANDIN_PORT || '';
const program = join(tmpdir(), 'ori-fake-beeper', 'fake-beeper');
const state = join(tmpdir(), 'ori-fake-beeper', `book-${process.pid}.json`);
const contacts = process.env.ORI_MAC_CONTACTS_HELPER || '';
const evidence = 'tasks/evidence-contacts-address-book';
test.skip(
  !port || !existsSync(program) || !existsSync(contacts),
  'requires both stand-ins and a disposable server'
);

test.describe.configure({ mode: 'serial' });

let beeper: ChildProcess | null = null;
test.beforeAll(async () => {
  mkdirSync(evidence, { recursive: true });
  beeper = spawn(program, ['-port', port, '-state', state], { stdio: 'ignore' });
  await expect
    .poll(() =>
      fetch(`http://127.0.0.1:${port}/v1/info`).then(
        r => r.ok,
        () => false
      )
    )
    .toBe(true);
});
test.afterAll(() => {
  beeper?.kill();
});

// The stand-in address book, asked directly.
const macContacts = (...words: string[]) => execFileSync(contacts, words, { encoding: 'utf8' });
const held = () => JSON.parse(macContacts('show'));
const book = () => JSON.stringify(held().book);
const writes = () => (held().writes || []) as string[];

function station(page: Page) {
  const building = page
    .getByRole('region', { name: 'HQ grounds' })
    .locator('[data-cmd-hq-station="contacts"]');
  const panel = page.getByRole('dialog', { name: 'Contacts' });
  const line = panel.locator('[data-contacts-changes]');
  const card = panel.getByRole('region', { name: 'Contact change' });
  const press = (name: string) => panel.getByRole('button', { name, exact: true }).click();
  const refresh = async () => {
    const looked = page.waitForResponse(answer => answer.url().endsWith('/changes/look'));
    await press('Refresh');
    await looked;
  };
  return { building, panel, line, card, press, refresh };
}

test('a number with no contact is added on a press and taken back', async ({ request, page }) => {
  test.setTimeout(180_000);
  page.setDefaultTimeout(10_000);
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  const path = await freshGuidedHQ(request);
  await page.goto(path + '?mode=map');
  await page.getByRole('button', { name: 'Close Quests' }).click();
  await page.getByRole('button', { name: 'Add a station' }).click();
  const catalog = page.getByRole('dialog', { name: 'Add a station' });
  await catalog.getByRole('radio', { name: 'Contacts' }).check();
  await catalog.getByRole('button', { name: 'Build station' }).click();
  const { building, panel, line, card, press, refresh } = station(page);
  await building.click();
  const [approval] = await Promise.all([page.waitForEvent('popup'), press('Connect Beeper')]);
  await approval.getByRole('button', { name: 'Approve' }).click();
  await approval.close();
  await press('Use these');

  // Before macOS was asked. Only the press asks, and it asks once.
  await expect(line).toContainText('Ori can look in your Mac’s Contacts app');
  expect(held().asked || 0).toBe(0);
  await page.screenshot({ path: `${evidence}/01-allow-access.png` });
  const before = book();
  macContacts('set-answer', 'allowed', '1s');
  await press('Allow access');
  await expect(line).toContainText('macOS is asking');
  await page.screenshot({ path: `${evidence}/02-macos-asks.png` });
  await expect(line).toContainText('3 numbers you talk to often have no contact.');
  expect(held().asked).toBe(1);
  await line.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${evidence}/03-three-numbers.png` });

  // Review shows one change; Add and Undo, each once.
  await press('Review');
  const changes = [
    ['Contact change 1 of 3', 'Add Omar Reyes as a new contact?', '+1 555 019 9145', 'Signal'],
    ['Contact change 2 of 3', 'Add a number to Priya Nair?', '+1 555 019 9146', 'iCloud'],
    ['Contact change 3 of 3', 'Add a number to Dana Kim?', '+1 555 019 9142', 'On My Mac']
  ];
  for (const [index, says] of changes.entries()) {
    for (const words of says) await expect(card).toContainText(words);
    if (index < 2) {
      await page.screenshot({ path: `${evidence}/0${4 + index}-change.png` });
      const count = writes().length;
      await card.getByRole('button', { name: 'Add', exact: true }).dblclick();
      await expect(card).toContainText('Added.');
      expect(writes().length).toBe(count + 1);
      expect(book()).not.toBe(before);
      await page.screenshot({ path: `${evidence}/0${4 + index}-change-added.png` });
      await press('Undo');
      await expect(card).toContainText('Taken back.');
      expect(book()).toBe(before);
    }
    await press('Not now');
  }
  await expect(card).toContainText('Nothing to decide on.');
  await page.screenshot({ path: `${evidence}/06-nothing-left.png` });
  await press('← Back to Contacts');
  await expect(line).toHaveCount(0);

  // What was put away stays away.
  await page.reload();
  await building.click();
  await expect(panel.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  await refresh();
  await expect(line).toHaveCount(0);

  // Disconnect forgets Not now; the contacts stay.
  await press('Disconnect');
  const [again] = await Promise.all([page.waitForEvent('popup'), press('Connect Beeper')]);
  await again.getByRole('button', { name: 'Approve' }).click();
  await again.close();
  await press('Use these');
  await expect(line).toContainText('3 numbers');
  expect(book()).toBe(before);

  // Added, then reloaded: the number is there once, and Undo is still there.
  await press('Review');
  await press('Add');
  await expect(card).toContainText('Added.');
  const count = writes().length;
  await page.reload();
  await building.click();
  await expect(line).toContainText('2 numbers');
  expect(writes().length).toBe(count);
  await press('Review');
  await expect(panel.getByRole('region', { name: 'Added by Ori' })).toBeVisible();
  await page.screenshot({ path: `${evidence}/07-added-by-ori.png` });
  await panel.getByRole('button', { name: /^Undo / }).click();
  await expect(panel).toContainText('Omar Reyes: Taken back.');
  await expect(card).not.toContainText('Taken back.'); // the card is about Priya
  expect(book()).toBe(before);

  // Changed by hand between Add and Undo: Ori removes nothing.
  await press('← Back to Contacts');
  await refresh();
  await press('Review');
  await expect(card).toContainText('Omar Reyes');
  await press('Add');
  await expect(card).toContainText('Added.');
  const made = writes().at(-1)?.split(' ').at(-1) || '';
  macContacts('note', made);
  const noted = book();
  await press('Undo');
  await expect(card).toContainText('so it removed nothing');
  await expect(card.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  expect(book()).toBe(noted);
  await page.screenshot({ path: `${evidence}/08-undo-after-a-change.png` });
  // The number added by hand between Review and Add: Ori adds nothing.
  await press('Next change');
  await expect(card).toContainText('Priya Nair');
  macContacts('number', 'card-priya', '(555) 019-9146');
  const byHand = book();
  await press('Add');
  await expect(card).toContainText('Ori added nothing.');
  expect(book()).toBe(byHand);
  await page.screenshot({ path: `${evidence}/09-added-by-hand.png` });
  await press('← Back to Contacts');

  // Ori could not look: one line and no count.
  macContacts('set-fault', 'crash');
  await refresh();
  await expect(line).toContainText('Ori could not look in your Mac’s Contacts app.');
  await page.screenshot({ path: `${evidence}/10-could-not-look.png` });
  macContacts('set-fault', 'none');
  macContacts('set-access', 'denied');
  await press('Try again');
  await expect(line).toContainText('You can allow it in Privacy Settings.');
  await page.screenshot({ path: `${evidence}/11-switched-off.png` });
  await press('Privacy Settings'); // opens nothing on a demo server
  await expect(panel.getByRole('alert')).toHaveCount(0);
});

test('Review on a narrow page, in light and dark', async ({ request, page }) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  const { status } = await (await request.get('/api/personal-hq/status')).json();
  await request.delete('/api/contacts/connection');
  macContacts('set-access', 'allowed');
  await page.goto('/workspaces/' + encodeURIComponent(status.workspace.folder_slug) + '?mode=map');
  await page.getByRole('button', { name: 'Close Quests' }).click();
  const { building, panel, line, card, press } = station(page);
  await building.click();
  const [approval] = await Promise.all([page.waitForEvent('popup'), press('Connect Beeper')]);
  await approval.getByRole('button', { name: 'Approve' }).click();
  await approval.close();
  await press('Use these');
  await expect(line).toContainText(/\d numbers? you talk to often/);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ['dark', 'light']) {
    await page.evaluate(name => {
      for (const attribute of ['data-theme', 'data-bs-theme'])
        document.documentElement.setAttribute(attribute, name);
    }, theme);
    await line.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${evidence}/12-narrow-line-${theme}.png` });
    await press('Review');
    await expect(card).toContainText('Contact change 1 of');
    await page.screenshot({ path: `${evidence}/13-narrow-review-${theme}.png` });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(0);
    await press('← Back to Contacts');
  }
  await expect(panel).not.toContainText('Nobody-May-See');
});
