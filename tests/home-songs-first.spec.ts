// A Music Production Home's Files tab lists its songs first (home-songs-first),
// against the staged fixture Home:
//   ./scripts/reaper-demo.sh serve --music-source … --reaper-source … \
//     --install-order music-first --sandbox DIR --port PORT
//   ./scripts/home-songs-fixture.sh http://127.0.0.1:PORT DIR
//   ./scripts/e2e.sh --port PORT --env ORI_HOME_SONGS_SANDBOX=DIR tests/home-songs-first.spec.ts
// It turns the music plugin off and on once and leaves it on.
import { test, expect, type Page } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_HOME_SONGS_SANDBOX;
const evidence = 'tasks/evidence-home-songs-first';
test.skip(!sandbox, 'requires the staged songs-first sandbox');
test.describe.configure({ mode: 'serial' });

type Row = { level: number; label: string; mark: string; text: string; expanded: string | null };

// Each tree row's level, its name, the words beside it and its whole text.
async function rows(page: Page): Promise<Row[]> {
  return page.locator('.wf-tree [role="treeitem"]').evaluateAll(items =>
    items.map(item => {
      const label = [...item.children].find(
        child =>
          child.tagName === 'SPAN' &&
          !child.classList.contains('wf-spacer') &&
          !child.classList.contains('wf-cells')
      );
      return {
        level: Number(item.getAttribute('aria-level')),
        label: label?.textContent?.trim() || '',
        mark: item.querySelector(':scope > small')?.textContent?.trim() || '',
        text: (item as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
        expanded: item.getAttribute('aria-expanded')
      };
    })
  );
}

// The rows directly under the first row named `parent` (after `after`, when
// a name repeats).
function under(all: Row[], parent: string, after = 0): Row[] {
  const start = all.findIndex((row, i) => i >= after && row.label === parent);
  expect(start, `no row ${parent}`).toBeGreaterThanOrEqual(0);
  const level = all[start].level;
  const out: Row[] = [];
  for (const row of all.slice(start + 1)) {
    if (row.level <= level) break;
    if (row.level === level + 1) out.push(row);
  }
  return out;
}

const treeRow = (page: Page, label: string, nth = 0) =>
  page
    .locator('.wf-tree [role="treeitem"]')
    .filter({ has: page.locator(':scope > span', { hasText: new RegExp(`^${label}$`) }) })
    .nth(nth);

async function open(page: Page, label: string, nth = 0) {
  const row = treeRow(page, label, nth);
  if ((await row.getAttribute('aria-expanded')) === 'true') return;
  await row.focus();
  await row.press('ArrowRight');
  await expect(row).toHaveAttribute('aria-expanded', 'true');
}

async function filesOf(page: Page, path: string) {
  await installLocalCdn(page);
  await page.goto(path);
  await expect(page.getByRole('button', { name: 'Files', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page.locator('.wf-tree [role="treeitem"]').first()).toBeVisible();
}

test('the Home lists its songs first, each once, then Other folders and Home files and notes', async ({
  page
}) => {
  await filesOf(page, '/workspaces/music-production-home');
  await expect(treeRow(page, 'Night Drive')).toBeVisible();
  let all = await rows(page);
  expect(all.filter(row => row.level === 2).map(row => row.label)).toEqual([
    'Songs',
    'Other folders',
    'Base files and notes'
  ]);
  for (const old of ['Folders on this Mac', 'Linked folders', 'Stored in Ori'])
    expect(all.some(row => row.label === old)).toBe(false);
  // Last saved, newest first; the two Albums groups name their folder.
  expect(under(all, 'Songs').map(row => `${row.label}${row.mark ? ` (${row.mark})` : ''}`)).toEqual(
    [
      'Singles',
      'Albums (Song Library)',
      'Albums (Second Drive)',
      'Elsewhere (not linked for browsing)',
      'Sketch (not on the map)',
      'Older'
    ]
  );
  const nightDrive = all.find(row => row.label === 'Night Drive')!;
  expect(nightDrive.text).toMatch(/Open in REAPER.*Saved today.*92.*3:19.*14/);
  expect(all.find(row => row.label === 'Loose Idea')!.text).toMatch(
    /not on the map.*Put on the map/
  );
  await page.locator('.workspace-files').screenshot({ path: `${evidence}/spec-top.png` });

  // A song opens to its folder's contents, then its Notes.
  await open(page, 'Night Drive');
  all = await rows(page);
  expect(under(all, 'Night Drive').map(row => row.label)).toEqual([
    'Media',
    'Lyrics.txt',
    'Night Drive.rpp',
    'Notes'
  ]);

  // Other folders: no song's folder; a folder of only songs says so.
  await open(page, 'Other folders');
  await open(page, 'Song Library');
  all = await rows(page);
  const library = all.findIndex(row => row.label === 'Song Library' && row.level === 3);
  expect(under(all, 'Song Library', library).map(row => row.label)).toEqual([
    'Albums',
    'Backups',
    'Singles',
    'Templates'
  ]);
  await open(page, 'Albums', 2);
  await expect(page.locator('.wf-tree')).toContainText('Holds only songs, listed under Songs.');

  // Home files and notes: the Home's own and its members, no song workspace.
  await open(page, 'Base files and notes');
  all = await rows(page);
  expect(under(all, 'Base files and notes').map(row => row.label)).toEqual([
    'Files',
    'Notes',
    'Second Drive',
    'Session notes',
    'Song Library'
  ]);
  for (const song of ['Night Drive', 'Album-1'])
    expect(all.filter(row => row.label === song)).toHaveLength(1);
});

// A9: the headings sort the songs and their groups; songs with no value last.
test('a heading sorts the songs and nothing else', async ({ page }) => {
  await filesOf(page, '/workspaces/music-production-home');
  await expect(treeRow(page, 'Night Drive')).toBeVisible();
  await page
    .getByRole('group', { name: 'Sort the tree' })
    .getByRole('button', { name: /^Tempo/ })
    .click();
  await expect
    .poll(async () => under(await rows(page), 'Songs').map(row => row.label))
    .toEqual(['Elsewhere', 'Albums', 'Albums', 'Older', 'Singles', 'Sketch']);
  expect(under(await rows(page), 'Singles').map(row => row.label)).toEqual([
    'Night Drive',
    'Loose Idea'
  ]);
});

// A10 to A12: a song that is away keeps its numbers, says which, and opens to
// one line; it offers no Set up.
test('songs whose folder is away stay listed and say why', async ({ page }) => {
  await filesOf(page, '/workspaces/music-production-home');
  await expect(treeRow(page, 'Album-3')).toBeVisible();
  const all = await rows(page);
  const album3 = all.find(row => row.label === 'Album-3')!;
  expect(album3.mark).toBe('folder not available');
  expect(album3.text).toMatch(/140/);
  expect(album3.text).not.toMatch(/Set up/);
  await open(page, 'Album-3');
  expect(under(await rows(page), 'Album-3').map(row => row.label)).toEqual([
    'The folder is not available now.'
  ]);
  await open(page, 'Older');
  await expect(treeRow(page, 'Away Song')).toContainText('not connected');
});

// A15 and Files elsewhere: the plugin off gives the two original headings at
// once, on again the three sections; a group without a declared tree (the
// Home's station) keeps today's Files. Ordinary workspaces are
// workspace-files-view.spec.ts's.
test('without a declared tree, Files keeps its original headings', async ({ page, request }) => {
  const toggle = (action: 'disable' | 'enable') =>
    request.post(`/api/plugins/music-project-management/${action}`, {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    });
  await filesOf(page, '/workspaces/music-production-home');
  await expect(treeRow(page, 'Songs')).toBeVisible();
  try {
    expect((await toggle('disable')).ok()).toBe(true);
    await page.goto('/workspaces/music-production-home?mode=files');
    await expect(treeRow(page, 'Folders on this Mac')).toBeVisible();
    await expect(treeRow(page, 'Stored in Ori')).toBeVisible();
    await expect(treeRow(page, 'Songs')).toHaveCount(0);
  } finally {
    expect((await toggle('enable')).ok()).toBe(true);
  }
  await page.reload();
  await expect(treeRow(page, 'Songs')).toBeVisible();
  await filesOf(page, '/workspaces/song-library?mode=files');
  await expect(treeRow(page, 'Folders on this Mac')).toBeVisible();
  await expect(treeRow(page, 'Stored in Ori')).toBeVisible();
  await expect(treeRow(page, 'Songs')).toHaveCount(0);
});
