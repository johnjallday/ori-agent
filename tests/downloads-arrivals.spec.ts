import { test, expect, type Page } from '@playwright/test';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { demoHome, json, requireMailroomDemo } from './helpers/downloads-mailroom';

// Help with finished downloads, on a fresh isolated `wt demo` per test. Files
// settle for a real 30 seconds here, so each test takes a few minutes.
requireMailroomDemo();
test.describe.configure({ retries: 0, timeout: 420000 });

const evidence = 'tasks/evidence-downloads-arrival-help';
const SETTLED = 45000;

async function open(page: Page, url = '/') {
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  await page.goto(url);
}

async function sandbox(page: Page) {
  // A missing control should fail by itself, not use up the whole test.
  page.setDefaultTimeout(30000);
  page.setDefaultNavigationTimeout(90000);
  const home = await demoHome(page);
  const src = join(home, 'Downloads');
  mkdirSync(src, { recursive: true });
  mkdirSync(evidence, { recursive: true });
  const post = async (url: string, data: unknown) => json(await page.request.post(url, { data }));
  const add = (name: string, text = name) => writeFileSync(join(src, name), text, { flag: 'wx' });
  const help = async () => json(await page.request.get('/api/downloads/help'));
  return { home, src, post, add, help };
}

const noticeOf = (page: Page) => page.getByRole('complementary', { name: 'New downloads' });

test('an anchored Downloads raises one notice for the files that finished', async ({ page }) => {
  const { home, src, post, add, help } = await sandbox(page);
  for (const name of ['Old plan.pdf', 'Old photo.png', 'Old notes.txt']) add(name);
  await post('/api/workspaces', { name: 'Downloads desk', blank: true, anchor_path: src });
  await expect.poll(async () => (await help()).mode).toBe('arrival');
  // Nothing about an arrival asks a model or reads, opens or moves a file.
  const asked: string[] = [];
  page.on('request', r => {
    const { pathname } = new URL(r.url());
    // The drawer asks about its own delegated work on every page.
    if (pathname === '/api/chat/delegation') return;
    if (r.method() === 'POST' && /^\/api\/(chat|workspaces\/.+\/directories\/)/.test(pathname))
      asked.push(pathname);
  });
  await open(page, '/agents');
  const notice = noticeOf(page);

  const growing = join(src, 'Growing.zip');
  add('Album.zip.crdownload');
  writeFileSync(growing, 'a');
  const grow = setInterval(() => appendFileSync(growing, 'a'), 2000);
  try {
    add('Northstar-Invoice-1042.pdf');
    add('Session-Notes.txt');
    add('Boarding pass.pdf');
    await page.waitForTimeout(3000);
    mkdirSync(join(home, 'Travel'), { recursive: true });
    renameSync(join(src, 'Boarding pass.pdf'), join(home, 'Travel', 'Boarding pass.pdf'));
    await page.waitForTimeout(15000);
    await expect(notice).toBeHidden();
    await expect(notice).toContainText('2 new downloads', { timeout: SETTLED });
    await page.waitForTimeout(8000);
    await expect(notice).toContainText('2 new downloads');
  } finally {
    clearInterval(grow);
  }
  await page.screenshot({ path: join(evidence, '1-notice-agents-page.png') });

  await test.step('it waits on every page and joins a later file', async () => {
    await page.goto('/?view=map');
    await expect(notice).toContainText('2 new downloads');
    await expect(notice).toContainText('3 new downloads', { timeout: SETTLED });
    await page.screenshot({ path: join(evidence, '1-notice-home.png') });
    renameSync(growing, join(home, 'Travel', 'Growing.zip'));
    await expect(notice).toContainText('2 new downloads', { timeout: 15000 });
  });
  expect(asked).toEqual([]);

  await test.step('it opens the Mailroom, and closing it keeps the notice', async () => {
    await notice.getByRole('button', { name: /2 new downloads/ }).click();
    const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
    await expect(room).toContainText('Northstar-Invoice-1042.pdf');
    await page.screenshot({ path: join(evidence, '1-mailroom.png') });
    await page.keyboard.press('Escape');
    await expect(room).toBeHidden();
    await expect(notice.getByRole('button', { name: /2 new downloads/ })).toBeFocused();
  });

  await test.step('dismissing holds in another tab and after a reload', async () => {
    const other = await page.context().newPage();
    await open(other, '/usage');
    await expect(noticeOf(other)).toContainText('2 new downloads');
    await page.bringToFront();
    await notice.getByRole('button', { name: 'Dismiss download help' }).click();
    await expect(notice).toBeHidden();
    await expect(noticeOf(other)).toBeHidden({ timeout: 15000 });
    await page.reload();
    // Three old files, the two left ones and the partial: nothing was decided.
    await expect(page.locator('.ws-map-tile [data-mailroom]')).toContainText('6 loose files');
    await page.waitForTimeout(6000);
    await expect(notice).toBeHidden();
    await other.close();
  });

  await test.step('a later file gets a notice of its own, by name', async () => {
    add(
      'A very long file name that a bank or an airline likes to give its statement 2026-12-19.pdf'
    );
    await expect(notice).toContainText('statement 2026-12-19.pdf', { timeout: SETTLED });
    await page.screenshot({ path: join(evidence, '1-notice-one-file.png') });
  });

  await test.step('a rename keeps it, and leaving all leaves every file shown', async () => {
    const renamed = 'Statement.pdf';
    renameSync(
      join(
        src,
        'A very long file name that a bank or an airline likes to give its statement 2026-12-19.pdf'
      ),
      join(src, renamed)
    );
    await expect(notice).toContainText(renamed, { timeout: 15000 });
    add('Second.pdf');
    await expect(notice).toContainText('2 new downloads', { timeout: SETTLED });
    await notice.getByRole('button', { name: /2 new downloads/ }).click();
    const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
    await expect(room.locator('.dm-pick')).toHaveCount(2);
    await room.getByRole('button', { name: 'Leave all in Downloads' }).click();
    await expect(room).toBeHidden();
    await expect(notice).toBeHidden();
    expect((await help()).notice).toBeUndefined();
    for (const name of [renamed, 'Second.pdf']) expect(existsSync(join(src, name))).toBe(true);
  });
  expect(asked.filter(url => !url.endsWith('/download-batch'))).toEqual([]);
});

// A 2×2 PNG: an uploaded portrait is an image, whatever it shows.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DwHwyBNAMDAwMDAwAk6QP9Yv3nZQAAAABJRU5ErkJggg==',
  'base64'
);

test('the notice, the desk and the card show the workspace’s own lead', async ({ page }) => {
  const { src, post, add, help } = await sandbox(page);
  const long = 'Bartholomew the remarkably patient keeper of downloads';
  await post('/api/agents', {
    name: 'Avery',
    role: 'orchestrator',
    appearance: { mode: 'character', character: { catalog_id: 'operations-keeper' } }
  });
  await post('/api/agents', { name: long, role: 'orchestrator' });
  await post('/api/agents', { name: 'Casey', role: 'orchestrator' });
  const uploaded = await page.request.post('/api/agents/Casey/appearance/upload', {
    multipart: { image: { name: 'casey.png', mimeType: 'image/png', buffer: PNG } }
  });
  expect(uploaded.ok(), await uploaded.text()).toBe(true);
  const make = async (name: string, lead: string) => {
    const { folder } = await post('/api/workspaces', { name, entry_agent_name: lead });
    const { directory } = await post(`/api/workspaces/${folder.id}/directories`, {
      path: src,
      name: 'Downloads'
    });
    return { id: folder.id, slug: folder.folder_slug, link: directory.id };
  };
  const desk = await make('Post office', 'Avery');
  await make('Second desk', 'Casey'); // linked later: it does not speak
  await expect.poll(async () => (await help()).links?.length, { timeout: 15000 }).toBe(2);
  const swap = async (from: string, to: string) => {
    await post(`/api/workspaces/${desk.id}/agents`, { agent_name: to });
    const gone = await page.request.delete(
      `/api/workspaces/${desk.id}/agents/${encodeURIComponent(from)}`
    );
    expect(gone.ok(), await gone.text()).toBe(true);
  };
  await open(page, `/workspaces/${desk.slug}?mode=map`);
  const notice = noticeOf(page);
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const behind = room.locator('.dm-agent');
  add('Northstar-Invoice-1042.txt', 'Invoice 1042');
  await expect(notice).toContainText('Ori · Avery', { timeout: SETTLED });
  await expect(notice).toHaveCount(1); // for two workspaces
  await expect(notice).toContainText('Help with this file');
  await expect(notice.locator('[data-aa-character="operations-keeper"]')).toBeVisible();
  await page.screenshot({ path: join(evidence, '3-notice-character.png') });

  await notice.getByRole('button', { name: /Help with this file/ }).click();
  await expect(room.getByRole('heading', { name: 'Northstar-Invoice-1042.txt' })).toBeVisible();
  await expect(room.locator('.dm-who')).toHaveText('Avery');
  await expect(behind.locator('[data-aa-character="operations-keeper"]')).toBeVisible();
  await expect(room.locator('.dm-pip')).toHaveCount(0);
  await page.screenshot({ path: join(evidence, '3-card-character.png') });

  await test.step('another lead shows while the room and the notice are open', async () => {
    await swap('Avery', long);
    await expect(room.locator('.dm-who')).toHaveText(long, { timeout: 15000 });
    await expect(behind.locator('.agent-avatar--generated')).toBeVisible();
    await page.screenshot({ path: join(evidence, '3-card-long-name.png') });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(room).toBeHidden();
    await expect(notice).toContainText('Ori · ' + long);
    await page.screenshot({ path: join(evidence, '3-notice-long-name.png') });
    await swap(long, 'Casey');
    await expect(notice).toContainText('Ori · Casey', { timeout: 15000 });
    await expect
      .poll(() =>
        notice
          .locator('img.agent-avatar__img')
          .evaluate((img: HTMLImageElement) => img.naturalWidth)
      )
      .toBeGreaterThan(0);
  });

  await test.step('with nobody leading, the desk is empty and says so', async () => {
    const cleared = await page.request.delete(`/api/workspaces/${desk.id}/roles/manager`);
    expect(cleared.ok(), await cleared.text()).toBe(true);
    await expect(notice).toContainText('Ori · Downloads', { timeout: 15000 });
    await expect(notice).toContainText('File options');
    await notice.getByRole('button', { name: /File options/ }).click();
    await expect(room.locator('.dm-hero')).toHaveClass(/is-unstaffed/);
    await expect(room.locator('.dm-plate')).toHaveText('Inbox');
    await expect(behind).toBeEmpty();
    await page.screenshot({ path: join(evidence, '3-card-nobody.png') });
  });
});

test('a new download can be opened, organized or left, with or without an agent', async ({
  page
}) => {
  const { home, src, post, add, help } = await sandbox(page);
  mkdirSync(join(home, 'Night Drive'), { recursive: true });
  await post('/api/agents', {
    name: 'Avery',
    role: 'orchestrator',
    appearance: { mode: 'character', character: { catalog_id: 'operations-keeper' } }
  });
  const { folder } = await post('/api/workspaces', {
    name: 'Post office',
    entry_agent_name: 'Avery'
  });
  for (const name of ['Downloads', 'Night Drive'])
    await post(`/api/workspaces/${folder.id}/directories`, { path: join(home, name), name });
  await expect.poll(async () => (await help()).mode).toBe('arrival');
  await open(page, `/workspaces/${folder.folder_slug}?mode=map`);
  const notice = noticeOf(page);
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const button = (name: string) => room.getByRole('button', { name, exact: true });
  const heading = (name: string) => room.getByRole('heading', { name, exact: true });
  const shot = (name: string) => page.screenshot({ path: join(evidence, `4-${name}.png`) });
  for (const name of ['Plan.txt', 'Readme.txt', 'Session notes.txt', 'Statement.txt']) add(name);
  writeFileSync(
    join(src, 'Night Drive - Vocals.zip'),
    Buffer.from('504b0506000000000000000000000000000000000000', 'hex')
  );
  await expect(notice).toContainText('5 new downloads', { timeout: SETTLED });

  await test.step('several files are a choice; one is a card', async () => {
    await notice.getByRole('button', { name: /5 new downloads/ }).click();
    await expect(heading('5 new downloads')).toBeVisible();
    await expect(room).toContainText('Choose a file. Avery will ask before reading it.');
    await expect(room.locator('.dm-pick')).toHaveCount(5);
    await shot('choose');
    await room.locator('.dm-pick', { hasText: 'Readme.txt' }).click();
    await expect(heading('Readme.txt')).toBeVisible();
    await expect(room.locator('.dm-preview pre')).toHaveText('Readme.txt');
    await expect(room.getByLabel('What would you like me to do?')).toBeVisible();
    for (const name of ['Draft an email', 'Summarize', 'Organize', 'Create ticket', 'More'])
      await expect(button(name)).toBeVisible();
    await expect(button('Ask agent')).toHaveCount(0);
    await expect(button('Hire an agent')).toHaveCount(0);
    await shot('card-with-agent');
    await button('← New downloads').click();
    await expect(heading('5 new downloads')).toBeVisible();
  });

  await test.step('a file with no preview still moves through its review, and back', async () => {
    await room.locator('.dm-pick', { hasText: 'Vocals.zip' }).click();
    await expect(room.locator('.dm-preview')).toContainText('Preview unavailable');
    await button('Review move to Night Drive').click();
    await expect(room.locator('.dm-path')).toContainText('Night Drive');
    await button('Confirm move').click();
    await expect(room).toContainText('Moved to');
    await button('History').click();
    await button('Undo move').click();
    await expect(heading('Inbox')).toBeVisible();
    await expect(room.locator('.dm-item', { hasText: 'Vocals.zip' })).toBeVisible();
  });

  await test.step('the card says what happened to the file since', async () => {
    const item = (name: string) => room.locator('.dm-item', { hasText: name });
    await room.getByRole('checkbox', { name: 'Select Readme.txt' }).check();
    appendFileSync(join(src, 'Plan.txt'), ' and more');
    await item('Plan.txt').click();
    await expect(room).toContainText('This file changed. This is the current version.');
    await expect(room.locator('.dm-preview pre')).toHaveText('Plan.txt and more');
    await page.keyboard.press('Escape');
    // The same listing keeps the tick for the file that did not change.
    await expect(room.getByRole('checkbox', { name: 'Select Readme.txt' })).toBeChecked();
    renameSync(join(src, 'Session notes.txt'), join(home, 'Session notes.txt'));
    await item('Session notes.txt').click();
    await expect(room).toContainText('is no longer in Downloads');
    await expect(button('Organize')).toHaveCount(0);
    await shot('file-gone');
    await button('Back to inbox').click();
    renameSync(join(src, 'Statement.txt'), join(home, 'Statement.txt'));
    writeFileSync(join(src, 'Statement.txt'), 'another file');
    await item('Statement.txt').click();
    await expect(room).toContainText('Another file took this name. This is the new one.');
    rmSync(join(src, 'Statement.txt'));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(room).toBeHidden();
  });

  await test.step('without an agent the file actions stay, and the hire is set apart', async () => {
    await page.request.delete(`/api/workspaces/${folder.id}/roles/manager`);
    await expect(notice).toContainText('Ori · Downloads', { timeout: 15000 });
    await notice.locator('.dl-notice-open').click();
    await expect(room).toContainText('Choose a file to preview, organize or link to a ticket.');
    await room.locator('.dm-pick', { hasText: 'Plan.txt' }).click();
    await expect(room.locator('.dm-preview pre')).toHaveText('Plan.txt and more');
    await expect(room.getByLabel('What would you like me to do?')).toHaveCount(0);
    await expect(button('Summarize')).toHaveCount(0);
    await expect(room).toContainText('No Downloads agent assigned');
    await shot('card-without-agent');
    await button('More').click();
    await expect(room.getByRole('menuitem', { name: 'Suggest folders' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await button('Organize').click();
    await room.getByLabel('Browse destinations').selectOption({ label: 'Night Drive' });
    await room.getByLabel('Destination for Plan.txt').selectOption({ label: 'Night Drive' });
    await button('Review changes').click();
    await button('Confirm batch').click();
    await expect(room).toContainText('1 moved');
    await button('Undo batch').click();
    await button('Back to inbox').click();
    await expect(room.locator('.dm-item', { hasText: 'Plan.txt' })).toBeVisible();
    await page.keyboard.press('Escape');
  });

  await test.step('a ticket deals with the file and leaves it new in the Inbox', async () => {
    await notice.locator('.dl-notice-open').click();
    await expect(heading('3 new downloads')).toBeVisible();
    await room.locator('.dm-pick', { hasText: 'Readme.txt' }).click();
    await button('Create ticket').click();
    await expect(heading('Review ticket')).toBeVisible();
    await button('Create ticket').click();
    await expect(room).toContainText('Ticket created');
    await expect.poll(async () => (await help()).notice?.count).toBe(2);
    await page.keyboard.press('Escape');
    await expect(room.locator('.dm-item', { hasText: 'Readme.txt' })).toBeVisible();
    await page.keyboard.press('Escape');
  });

  await test.step('hiring returns to the card, starts no look and gives no access', async () => {
    const asked: string[] = [];
    page.on('request', r => {
      if (r.method() !== 'GET') asked.push(`${r.method()} ${r.postData() || ''}`);
    });
    await notice.locator('.dl-notice-open').click();
    await room.locator('.dm-pick', { hasText: 'Plan.txt' }).click();
    await button('Hire an agent').click();
    await expect(heading('Hire a Downloads agent')).toBeVisible();
    await expect(room).toContainText('Hiring gives no permission to read your files');
    await room.getByRole('textbox', { name: /name/i }).fill('Finn');
    await shot('hire');
    await button('Hire Finn').click();
    await expect(heading('Plan.txt')).toBeVisible();
    await expect(room).toContainText('Finn is hired for Downloads.');
    await expect(room.locator('.dm-who')).toHaveText('Finn');
    await expect(button('Summarize')).toBeVisible();
    await expect(button('Hire an agent')).toHaveCount(0);
    await shot('card-after-hire');
    expect(asked.filter(body => /"look"/.test(body))).toEqual([]);
    const { folder_agents: looks } = await json(
      await page.request.get(`/api/personal-assistant/folder-agent/${folder.id}/links`)
    );
    expect(looks).toEqual([]);
  });

  await test.step('a file left from its card stays on disk and out of the notice', async () => {
    await button('Leave in Downloads').click();
    await expect(heading('1 new download')).toBeVisible();
    await expect(room).toContainText('“Plan.txt” stays in Downloads.');
    await expect(room.locator('.dm-pick')).toHaveCount(1);
    await button('Leave in Downloads').click();
    await expect(room).toBeHidden();
    await expect(notice).toBeHidden();
    expect((await help()).notice).toBeUndefined();
    for (const name of ['Plan.txt', 'Night Drive - Vocals.zip'])
      expect(existsSync(join(src, name))).toBe(true);
  });

  await test.step('a read-only Downloads can be read and ticketed, not moved', async () => {
    chmodSync(src, 0o555);
    try {
      await page
        .locator('[data-cmd-hq-station^="folder:"]:visible')
        .filter({ hasText: 'Downloads' })
        .first()
        .click();
      await room.locator('.dm-item', { hasText: 'Plan.txt' }).click();
      await expect(room).toContainText('Read-only. Check folder permissions in Files.');
      await expect(room.locator('.dm-preview pre')).toHaveText('Plan.txt and more');
      await expect(button('Organize')).toHaveCount(0);
      await expect(button('Create ticket')).toBeVisible();
      await shot('read-only');
    } finally {
      chmodSync(src, 0o755);
    }
  });
});

test('a linked Downloads helps by keyboard on any screen, and stops when it is unlinked', async ({
  page
}) => {
  const { src, post, add, help } = await sandbox(page);
  await post('/api/agents', {
    name: 'Avery',
    role: 'orchestrator',
    appearance: { mode: 'character', character: { catalog_id: 'operations-keeper' } }
  });
  const { folder } = await post('/api/workspaces', {
    name: 'Post office',
    entry_agent_name: 'Avery'
  });
  const linked = await post(`/api/workspaces/${folder.id}/directories`, {
    path: src,
    name: 'Downloads'
  });
  await expect.poll(async () => (await help()).mode).toBe('arrival');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, '/agents');
  const notice = noticeOf(page);
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const button = (name: string) => room.getByRole('button', { name, exact: true });
  const long = 'Statement_of_account_for_the_Northstar_shipping_company_December_2026.txt';
  add(long);
  add('Plan.txt');
  await expect(notice).toContainText('2 new downloads', { timeout: SETTLED });

  const focused = (target: ReturnType<typeof button>) =>
    target.evaluate(el => el === document.activeElement);
  const tabTo = async (target: ReturnType<typeof button>) => {
    for (let i = 0; i < 80; i++) {
      if (await focused(target)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error('Tab never reached ' + target);
  };
  // Every size and theme of one screen: nothing is cut off or runs outside.
  const everyScreen = async (name: string, shown: ReturnType<typeof button>) => {
    for (const [size, width, height] of [
      ['wide', 1440, 900],
      ['narrow', 390, 844]
    ] as const)
      for (const theme of ['light', 'dark']) {
        await page.setViewportSize({ width, height });
        await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
        const box = (await shown.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(await shown.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
        await page.screenshot({ path: join(evidence, `5-${name}-${size}-${theme}.png`) });
      }
  };

  await test.step('the notice, the choice and the card are reached by keyboard alone', async () => {
    await everyScreen('notice', notice);
    await tabTo(notice.locator('.dl-notice-open'));
    await page.keyboard.press('Enter');
    await expect(room.getByRole('heading', { name: '2 new downloads' })).toBeFocused();
    await everyScreen('choose', room);
    await tabTo(room.locator('.dm-pick', { hasText: long }));
    await page.keyboard.press('Enter');
    await expect(room.getByRole('heading', { name: long })).toBeFocused();
    await expect(room.locator('.dm-preview pre')).toHaveText(long);
    await everyScreen('card', room);
    // One Escape closes only the menu; the arrow goes to the next file.
    await tabTo(button('More'));
    await page.keyboard.press('Enter');
    await expect(room.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(button('More')).toBeFocused();
    await tabTo(button('Previous'));
    await page.keyboard.press('ArrowLeft');
    await expect(room.getByRole('heading', { name: 'Plan.txt' })).toBeFocused();
    await tabTo(button('Leave in Downloads'));
    await page.keyboard.press('Enter');
    await expect(room.getByRole('heading', { name: '1 new download' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(room).toBeHidden();
    await expect(notice.locator('.dl-notice-open')).toBeFocused();
    await expect(notice).toContainText(long);
  });

  await test.step('with reduced motion nothing in the notice or the room moves', async () => {
    const moving = () =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter(animation => animation.playState === 'running')
            .map(animation => (animation.effect as KeyframeEffect)?.target as Element)
            .filter(el => el?.closest?.('.dl-notice, .dm-room')).length
      );
    expect(await moving()).toBe(0);
    await page.keyboard.press('Enter');
    await expect(room.getByRole('heading', { name: long })).toBeFocused();
    expect(await moving()).toBe(0);
    await page.keyboard.press('Escape');
    await expect(room).toBeHidden();
  });

  await test.step('unlinking ends the help and withdraws the open notice', async () => {
    await expect(notice).toBeVisible();
    const id = linked.id || linked.directory?.id || linked.directory_reference?.id;
    const gone = await page.request.delete(`/api/workspaces/${folder.id}/directories/${id}`);
    expect(gone.ok(), await gone.text()).toBeTruthy();
    await expect(notice).toBeHidden({ timeout: 15000 });
    add('After.txt');
    await page.waitForTimeout(36000);
    await expect(notice).toBeHidden();
    const now = await help();
    expect(now.links || []).toEqual([]);
    expect(now.notice).toBeUndefined();
  });
});

test('a Quick setup Downloads raises nothing until it is asked to, and hires its manager', async ({
  page
}) => {
  const { src, post, add, help } = await sandbox(page);
  add('Plan.txt');
  await freshGuidedHQ(page.request);
  const hq = (await json(await page.request.get('/api/personal-hq/status'))).status.workspace.id;
  // Quick setup answers only Ori's own page.
  const headers = { Origin: new URL(process.env.PLAYWRIGHT_BASE_URL!).origin };
  const quick = async (action: string, fields = {}) =>
    (
      await json(
        await page.request.post('/api/personal-assistant/everyday-folders', {
          headers,
          data: { action, hq, ...fields }
        })
      )
    ).folders.find((row: { key: string }) => row.key === 'downloads');
  const made = await quick('setup', { selected: { downloads: (await quick('review')).review } });
  expect(made.manager || '').toBe('');
  const [linked] = (await help()).links;
  expect(linked).toMatchObject({ workspace_id: made.workspace_id, quick_setup: true });
  // With nobody leading it, that workspace opens on its team setup and Home has
  // no door to its Mailroom. A second workspace linked the same folder.
  const { folder: studio } = await post('/api/workspaces', { name: 'Studio', blank: true });
  await post(`/api/workspaces/${studio.id}/directories`, { path: src, name: 'Downloads' });
  await open(page, `/workspaces/${studio.folder_slug}?mode=map`);
  const notice = noticeOf(page);
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const button = (name: string) => room.getByRole('button', { name, exact: true });

  await test.step('a finished download raises nothing', async () => {
    expect((await help()).mode).toBe('manual');
    add('Unasked.txt');
    await page.waitForTimeout(40000);
    await expect(notice).toBeHidden();
    expect((await help()).notice).toBeUndefined();
  });

  await test.step('once arrivals are chosen, the next file is announced', async () => {
    await page.locator('[data-cmd-hq-station^="folder:"]:visible').first().click();
    await button('When to help').click();
    await expect(room.getByRole('radio', { name: 'Only when I ask' })).toBeChecked();
    await room.getByRole('radio', { name: 'As new files arrive' }).check();
    await button('Save').click();
    await expect(room).toContainText('Saved: As new files arrive.');
    await page.keyboard.press('Escape');
    await expect(room).toBeHidden();
    add('Asked.txt');
    await expect(notice).toContainText('Asked.txt', { timeout: SETTLED });
    // The workspace anchored to the folder speaks, and nobody leads it yet.
    await expect(notice).toContainText('Ori · Downloads');
    await expect(notice).not.toContainText('Unasked');
  });

  const hire = async (name: string, title: string, shot: string) => {
    await notice.locator('.dl-notice-open').click();
    await expect(room.getByRole('heading', { name: 'Asked.txt' })).toBeVisible();
    await expect(room).toContainText('No Downloads agent assigned');
    await button('Hire an agent').click();
    await expect(room.locator('.everyday-role strong')).toHaveText(title);
    await room.getByRole('textbox', { name: /name/i }).fill(name);
    await page.screenshot({ path: join(evidence, `4-${shot}.png`) });
    await button(`Hire ${name}`).click();
    await expect(room).toContainText(`${name} is hired for Downloads.`);
    await expect(room.getByRole('heading', { name: 'Asked.txt' })).toBeVisible();
    await expect(button('Summarize')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(room).toBeHidden();
    await expect(notice).toContainText(name);
    const speaker = (await help()).links.find((row: { anchored?: boolean }) => row.anchored);
    expect(speaker.lead.lead).toBe(name);
    const { folder_agents: looks } = await json(
      await page.request.get(`/api/personal-assistant/folder-agent/${made.workspace_id}/links`)
    );
    expect(looks).toEqual([]);
  };

  await test.step('the hire Quick setup left open is filled from the card', async () => {
    await hire('Juniper', 'Downloads mail clerk', 'hire-quick-setup');
    expect((await quick('review')).manager).toBe('Juniper');
  });

  await test.step('once that manager is gone, the role is hired as the workspace’s own', async () => {
    await page.request.delete(`/api/workspaces/${made.workspace_id}/roles/manager`);
    await expect(notice).toContainText('Ori · Downloads', { timeout: 15000 });
    await hire('Wren', 'Manager', 'hire-after-quick-setup');
  });
});

// Playwright keeps every page focused, so say what a real window would.
async function leaveOri(page: Page) {
  await page.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event('blur'));
  });
}
async function returnToOri(page: Page) {
  await page.evaluate(() => {
    document.hasFocus = () => true;
    window.dispatchEvent(new Event('focus'));
  });
}

test('the person chooses when Ori helps, and nothing is listed behind that', async ({ page }) => {
  const { src, post, add, help } = await sandbox(page);
  add('Old plan.pdf');
  const { folder } = await post('/api/workspaces', {
    name: 'Downloads desk',
    blank: true,
    anchor_path: src
  });
  await expect.poll(async () => (await help()).mode).toBe('arrival');
  const requests: string[] = [];
  page.context().on('request', r => {
    if (/asking-files$|downloads\/help\/return$/.test(r.url()))
      requests.push(r.url().split('/').pop()!);
  });
  const listings = () => requests.filter(name => name === 'asking-files').length;
  await open(page, '/?view=map');
  const notice = noticeOf(page);
  const tile = page.locator(`.ws-map-tile[data-ws-id="${folder.id}"]`);
  const sign = tile.locator('[data-mailroom]');
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const choose = async (mode: string) => {
    if (!(await room.isVisible())) await sign.click();
    await room.getByRole('button', { name: 'When to help' }).click();
    await room.getByRole('radio', { name: mode }).check();
    await room.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(room).toContainText(`Saved: ${mode}.`);
    await page.keyboard.press('Escape');
    await expect(room).toBeHidden();
  };
  await expect(sign).toContainText('1 loose file');

  await test.step('changing the mode withdraws an open notice at once', async () => {
    add('Waiting.pdf');
    await expect(notice).toContainText('Waiting.pdf', { timeout: SETTLED });
    await sign.click();
    await room.getByRole('button', { name: 'When to help' }).click();
    await expect(room.getByRole('radio', { name: 'As new files arrive' })).toBeChecked();
    await page.screenshot({ path: join(evidence, '2-when-to-help.png') });
    await room.getByRole('button', { name: 'Cancel' }).click();
    await expect(room.getByRole('heading', { name: 'Inbox' })).toBeVisible();
    await choose('Only when I ask');
    await expect(notice).toBeHidden();
    await expect(sign).toHaveText('Open to check');
  });

  await test.step('only when I ask lists nothing until Downloads is opened', async () => {
    const before = listings();
    add('Unasked.pdf');
    await page.waitForTimeout(34000);
    await leaveOri(page);
    await page.waitForTimeout(1500);
    await returnToOri(page);
    await page.reload();
    await expect(sign).toHaveText('Open to check');
    await page.waitForTimeout(2000);
    expect(listings()).toBe(before);
    await expect(notice).toBeHidden();
    await page.screenshot({ path: join(evidence, '2-manual-home.png') });
    await page.goto(`/workspaces/${folder.folder_slug}?mode=map`);
    const station = page.locator('[data-cmd-hq-station^="folder:"]:visible').first();
    await expect(station).toContainText('Open to check');
    await page.goto(`/workspaces/${folder.folder_slug}?mode=details`);
    await page.waitForTimeout(2000);
    expect(listings()).toBe(before);
    await page.goto('/?view=map');
    await sign.click();
    await expect(room).toContainText('Unasked.pdf');
    await page.keyboard.press('Escape');
    await expect(sign).toContainText('3 loose files');
    expect(listings()).toBe(before + 1);
  });

  await test.step('when I return to Ori checks once for each return', async () => {
    await choose('When I return to Ori');
    // The person just read this count; nothing has read a newer one.
    await expect(sign).toContainText('3 loose files');
    const other = await page.context().newPage();
    await open(other, '/usage');
    await page.waitForTimeout(3000);
    requests.length = 0;
    add('While away.pdf');
    await page.waitForTimeout(33000);
    await expect(notice).toBeHidden();
    expect(requests).toEqual([]);
    await leaveOri(other);
    await leaveOri(page);
    await page.waitForTimeout(1500);
    await returnToOri(page);
    await returnToOri(other);
    await expect(notice).toContainText('While away.pdf', { timeout: SETTLED });
    expect(requests.filter(name => name === 'return')).toHaveLength(1);
    expect(listings()).toBe(0);
    await page.screenshot({ path: join(evidence, '2-return-notice.png') });
    await other.close();
  });

  await test.step('trashing the workspace takes its notice; restoring starts over', async () => {
    await choose('As new files arrive');
    add('Last.pdf');
    await expect(notice).toContainText('Last.pdf', { timeout: SETTLED });
    const trashed = await page.request.delete(`/api/workspaces/${folder.id}?confirm=true`);
    expect((await json(trashed)).trashed).toBe(true);
    await expect(notice).toBeHidden({ timeout: 15000 });
    expect(await help()).toEqual({ available: false });
    add('While in the Trash.pdf');
    await post(`/api/workspaces/${folder.id}/restore`, {});
    await expect.poll(async () => (await help()).mode, { timeout: 40000 }).toBe('arrival');
    await page.waitForTimeout(34000);
    await expect(notice).toBeHidden();
  });
});
