import { expect, type Page } from '@playwright/test';

// file-scanner.spec verifies the isolated demo owner and HOME first. Opening
// Scan files from a search or a workspace fills in the form and nothing else.
export async function scanEntries(
  page: Page,
  options: () => Promise<{ folders: { key: string; slug: string }[] }>,
  hq: string
) {
  const scan = page.getByRole('dialog', { name: 'Scan files' });
  const ask = scan.getByLabel(/What should Ori find/);
  const folder = (name: string) => scan.getByRole('checkbox', { name: new RegExp(`^${name} ·`) });
  const read = (name: string) => scan.getByLabel(`Read contents locally for ${name}`);
  const inside = page.getByRole('button', { name: 'Search inside files for “2025 invoices”' });
  const click = (name: string) => scan.getByRole('button', { name, exact: true }).click();
  const actions: string[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/api/heading-out/review')) actions.push(req.postDataJSON().action);
  });
  const shot = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true
    );
    await page.screenshot({ path: `tasks/evidence-find-scan-files/${name}.png` });
  };
  const prefilled = async () => {
    await expect(ask).toHaveValue('2025 invoices');
    await expect(scan.getByLabel('Document types')).toHaveValue('invoice');
    await expect(scan.getByLabel(/^Dates ·/)).toHaveValue('2025');
  };
  const slug = (await options()).folders.find(f => f.key === 'documents')!.slug;

  // Home: the words carry over, and no folder is chosen.
  await page.goto('/?view=tree');
  await page.getByLabel('Search by name').fill('2025 invoices');
  await expect(inside).toBeVisible();
  await shot('home-results');
  await inside.press('Enter');
  await prefilled();
  await expect(folder('Documents')).not.toBeChecked();
  await expect(scan.getByRole('button', { name: 'Review scan' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(scan).toHaveCount(0);
  await expect(inside).toBeFocused();

  // The folders on this Mac answer later and redraw the results, both under a
  // focused button and behind the open window. Focus still comes back to it.
  let release = () => {};
  let held = new Promise<void>(resolve => (release = resolve));
  await page.route('**/api/file-search/query', async route => {
    await held;
    await route.continue();
  });
  const waiting = page.getByText('Searching your folders…');
  for (const opened of [false, true]) {
    await page.getByLabel('Search by name').fill('');
    await page.getByLabel('Search by name').fill('2025 invoices');
    await expect(waiting).toBeVisible();
    await inside.focus();
    if (opened) {
      await inside.press('Enter');
      await prefilled();
    }
    release();
    await expect(waiting).toHaveCount(0);
    if (opened) await page.keyboard.press('Escape');
    await expect(inside).toBeFocused();
    held = new Promise<void>(resolve => (release = resolve));
  }
  release();
  await page.unroute('**/api/file-search/query');

  // The Documents workspace: its own folder is ticked, reading is not.
  const files = `/workspaces/${encodeURIComponent(slug)}?mode=files`;
  await page.goto(files);
  const open = page.locator('.wf-search-tools').getByRole('button', { name: 'Scan files' });
  await expect(open).toBeVisible();
  await shot('workspace-files');
  await open.press('Enter');
  await expect(ask).toHaveValue('');
  await expect(folder('Documents')).toBeChecked();
  await expect(read('Documents')).toBeEnabled();
  await expect(read('Documents')).not.toBeChecked();
  await expect(folder('Downloads')).not.toBeChecked();
  await shot('workspace-scan');
  await click('Cancel');
  await expect(open).toBeFocused();

  // Its search, narrow and dark. Start from there to follow the form through.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await page.getByLabel('Search this workspace').fill('2025 invoices');
  await expect(inside).toBeVisible();
  await inside.scrollIntoViewIfNeeded();
  await shot('workspace-results-phone-dark');
  // Another tab changed the searchable folders: this search is asked again.
  await inside.focus();
  const again = page.waitForResponse('**/api/file-search/query');
  await page.evaluate(() => new BroadcastChannel('ori-file-search-v1').postMessage('changed'));
  await again;
  await expect(inside).toBeFocused();
  await inside.click();
  await prefilled();
  await expect(folder('Documents')).toBeChecked();
  await shot('workspace-scan-phone-dark');
  await click('Review scan');
  await expect(scan).toContainText('Metadata only');
  // Home also polls Away's status. Nothing else is asked before Start scan.
  expect(actions.filter(a => a !== 'scan-options' && a !== 'summary')).toEqual([]);
  await click('Start scan');
  await expect(scan).toContainText('Discovery Report', { timeout: 30000 });

  // "Scan again" is a new question, not a replay of the search.
  await click('Scan again');
  await expect(ask).toHaveValue('');
  await expect(folder('Documents')).not.toBeChecked();
  await click('Cancel');

  // A workspace with no scannable folder still has the button.
  await page.goto(`${hq}?mode=files`);
  await open.click();
  await expect(folder('Documents')).not.toBeChecked();
  await expect(scan.getByRole('button', { name: 'Choose a folder…' })).toBeEnabled();
}
