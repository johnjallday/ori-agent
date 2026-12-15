import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';

// Run via e2e-fresh.sh with a split profile and --sandbox-env ORI_LIBRARY_SANDBOX.
// Repeat with the same --sandbox and --env ORI_LIBRARY_RESTART=1 to test restart.
test('the Documents map keeps filenames, reading and follow-ups independent', async ({
  page,
  request,
  baseURL
}) => {
  const path = process.env.ORI_LIBRARY_SANDBOX;
  test.skip(!path || process.env.ORI_DEMO_SPLIT_PROFILE !== '1', 'requires isolated Documents');
  test.setTimeout(90000);
  const base = await realpath(path!);
  expect(dirname(base)).toBe(await realpath(tmpdir()));
  expect(basename(base)).toMatch(/^ori-e2e\.[^/]+$/);
  expect((await readFile(join(base, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    'worktree=' + process.cwd()
  );
  const root = await (await request.get('/api/settings/workspace-root')).json();
  expect(root.default_workspace_root).toBe(join(base, 'home', 'Ori Workspaces'));
  const documents = join(base, 'home', 'Documents');
  const agreement = join(documents, 'Night Drive signed.txt');
  const clause = 'Cancellation requires 72 hours of written notice.';
  const excluded = join(documents, 'Excluded', 'private.txt');
  const restart = process.env.ORI_LIBRARY_RESTART === '1';
  const pdf = process.env.ORI_LIBRARY_PDF_TEST === '1' && !restart;
  const capture = (state: string) =>
    page.screenshot({
      path: `tasks/evidence-enhanced-document-reader/library-${state}.png`,
      animations: 'disabled'
    });
  const post = async (path: string, data: object) => {
    // The local creation receipt requires the same origin as a browser POST.
    const res = await request.post('/api/' + path, {
      data,
      headers: { Origin: new URL(baseURL!).origin }
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res;
  };
  if (!restart) {
    await mkdir(documents, { mode: 0o700 });
    await mkdir(join(documents, 'Excluded'), { mode: 0o700 });
    await writeFile(agreement, clause, { flag: 'wx', mode: 0o600 });
    await writeFile(excluded, 'Hidden cobalt receipt', { flag: 'wx', mode: 0o600 });
    await writeFile(join(documents, 'Invoice.txt'), 'Invoice due 2027-02-14', {
      flag: 'wx',
      mode: 0o600
    });
    await post('onboarding/skip', {});
    await post('settings/workspace-root', { workspace_root: '' });
    const template = { blank: true, guided_purpose: 'documents' };
    const plan = await (
      await post('workspaces/template-agent-plan', { workspace_name: 'Documents', ...template })
    ).json();
    const id = randomUUID();
    const { operation } = await (
      await post('workspaces/create-operations', {
        id,
        request: {
          ...template,
          name: 'Documents',
          anchor_path: documents,
          team_intent: { version: 1, mode: 'staffed', plan_revision: plan.revision },
          role_staffing: [{ role_id: 'manager', mode: 'create', name: plan.entry_agent_name }]
        }
      })
    ).json();
    await post('workspaces/create-operations/' + id + '/confirm', {
      review_digest: operation.review_digest
    });
  }

  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  const actions: string[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/api/file-search/library')) actions.push(r.postDataJSON().action);
  });
  const open = async () => {
    await page.goto('/workspaces/documents?mode=map');
    await expect(page.locator('[data-cmd-library]')).toBeVisible();
    await page.locator('[data-cmd-library]').press('Enter');
    await expect(search).toBeFocused();
  };
  const room = page.getByRole('dialog', { name: 'Documents Library' });
  const search = room.getByRole('searchbox');
  const click = async (name: string) => room.getByRole('button', { name, exact: true }).click();
  const find = async (term: string) => {
    await search.fill(term);
    const response = page.waitForResponse(
      r =>
        r.url().endsWith('/api/file-search/library') &&
        r.request().postDataJSON().action === 'search'
    );
    await search.press('Enter');
    expect((await response).ok()).toBeTruthy();
    await expect(room.getByRole('heading', { name: 'Search results' })).toBeVisible();
    await expect(room.getByRole('status')).not.toHaveText('Working…');
  };
  const onlyNames = async () => {
    await find('written notice');
    await expect(room).toContainText('No matches. Only filenames were searched.');
    await find('Night Drive');
    await expect(room).toContainText('Night Drive signed.txt');
  };
  await open();
  await expect(room).toContainText('Content search is off');
  expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-cmd-library]')).toBeFocused();
  await page.locator('[data-cmd-library]').press('Enter');
  if (!restart) {
    await click('Folder access');
    await click('Review Documents filename access');
    await click('Allow filenames');
    await expect(room).toContainText('Filenames only');
    await expect
      .poll(
        async () =>
          (
            await (
              await request.get('/api/file-search/sources', { headers: { 'X-Ori-Search': '1' } })
            ).json()
          )[0]?.state
      )
      .toBe('ready');
    await onlyNames();
    if (pdf) {
      execFileSync('/usr/bin/swift', ['tests/helpers/reader-fixtures.swift', base]);
      await rename(join(base, 'Voyage.pdf'), join(documents, 'Voyage.pdf'));
      await rename(join(base, 'Scans.pdf'), join(documents, 'Excluded', 'Scans.pdf'));
      await find('파란 우산');
      await expect(room).toContainText('Only filenames were searched.');
    }
    await click('Folder access');
    await room.locator('summary').first().click();
    await room.getByRole('textbox', { name: /Excluded subfolders/ }).fill('Excluded');
    await click('Approve local indexing');
    await expect(room).toContainText(pdf ? '2 of 3 readable' : '2 of 2 readable');
    if (pdf) {
      await room.locator('summary').first().click();
      await expect(room).toContainText('56 pages unprocessed');
      await capture('coverage');
      for (const recheck of [false, true]) {
        if (recheck) {
          await click('Folder access');
          await room.locator('summary').first().click();
          await click('Apply and check again');
          await expect(room).toContainText('2 of 3 readable');
        }
        await find('파란 우산');
        await expect(room.locator('blockquote')).toHaveCount(1);
        await expect(room).toContainText('Page 3 · Passage 3 · OCR · check the scan');
        await expect(room).toContainText('BLUE LANTERN 481');
        await expect(room).not.toContainText('Scans.pdf');
        await capture(recheck ? 'recheck' : 'ocr');
      }
      await find('SILVER COVE');
      await expect(room).toContainText('No matches. Content coverage is incomplete.');
    }
    await find('cobalt');
    await expect(room).toContainText('No matches');
    await find('private.txt');
    await expect(room).toContainText('No matches');
    await find('written notice');
    await expect(room.getByText(clause, { exact: true })).toBeVisible();
    await expect(room).toContainText('Passage 1');
    // Guided Library collections still use indexed document IDs, not report links.
    await room.locator('[data-room=shelves]').click();
    await click('New collection');
    await room.getByLabel('Collection name').fill('Agreements');
    await room.getByLabel(/Night Drive signed/).check();
    await click('Save collection');
    await room.getByText('Agreements', { exact: true }).click();
    await expect(room).toContainText('Night Drive signed.txt');
    await expect(room.getByText('Review First look')).toHaveCount(0);
    await room.screenshot({
      path: 'tasks/evidence-documents-folder-collections/guided-documents.png'
    });
    await room.locator('[data-room=board]').click();
    await click('Review date');
    await expect(room).toContainText('Invoice.txt');
    await expect(room).toContainText('2027-02-14');
    await click('Not now');
    await rename(agreement, join(base, 'original.txt'));
    try {
      await writeFile(agreement, 'A different agreement.', { flag: 'wx', mode: 0o600 });
      await find('written notice');
      await expect(room).toContainText('No matches. Content coverage is incomplete.');
      await expect(room).not.toContainText(clause);
    } finally {
      await rename(join(base, 'original.txt'), agreement);
    }
    await click('Folder access');
    await room.locator('summary').first().click();
    await click('Remove content access');
    await expect(room).toContainText('Filenames only');
    if (pdf) {
      await find('파란 우산');
      await expect(room).toContainText('No matches. Only filenames were searched.');
      await expect(room.locator('blockquote')).toHaveCount(0);
      await capture('revoked');
    }
    await open();
  }
  await onlyNames();
  expect(actions.filter(a => !['state', 'references', 'search', 'board'].includes(a))).toEqual(
    restart ? [] : [...(pdf ? ['index', 'index'] : ['index']), 'shelves', 'collect', 'revoke']
  );
  expect(await readFile(agreement, 'utf8')).toBe(clause);
  expect(await readFile(excluded, 'utf8')).toBe('Hidden cobalt receipt');
});
