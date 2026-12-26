import { expect, test } from '@playwright/test';
import { mkdir, readFile, readdir, realpath, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_WORKBENCH_SANDBOX;
test.skip(
  !sandbox || process.platform !== 'darwin',
  'requires a fresh split-profile macOS wt demo'
);
test('Desktop manager: a first look, a corrected group and reversible move', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(9000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const base = await realpath(sandbox!);
  expect(base).toMatch(/\/ori-demo\.[^/]+$/);
  expect((await readFile(join(base, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(base, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(await realpath(home)).toBe(home);
  await freshGuidedHQ(request);
  const desk = join(home, 'Desktop');
  const docs = join(home, 'Documents');
  await mkdir(desk);
  await mkdir(docs);
  const versions = ['Studio Recording v1.wav', 'Studio Recording v2.wav'];
  const notes = 'Studio Recording Notes.txt';
  const schedule = 'Rehearsal Schedule.pdf';
  for (const name of [...versions, notes, schedule])
    await writeFile(join(desk, name), name, { flag: 'wx' });
  const captures = [
    'Screenshot 2025-01-01 at 12.10.10.png',
    'Screenshot 2025-01-01 at 12.10.11.png'
  ];
  for (const [index, name] of captures.entries()) {
    const png = await page.evaluate(i => {
      const canvas = document.createElement('canvas');
      canvas.width = 480;
      canvas.height = 320;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#263934';
      ctx.fillRect(0, 0, 480, 320);
      ctx.fillStyle = '#fff9de';
      ctx.font = 'bold 22px sans-serif';
      ctx.fillText(`Rehearsal · mix ${i + 1}`, 24, 44);
      for (let x = 26; x < 455; x += 6) {
        const h = 10 + Math.abs(Math.sin(x / 80 + i) * Math.cos(x * 33)) * 98;
        ctx.fillStyle = i ? '#78d9be' : '#ffc26e';
        ctx.fillRect(x, 175 - h, 4, h * 2);
      }
      return canvas.toDataURL().split(',')[1];
    }, index);
    await writeFile(join(desk, name), Buffer.from(png, 'base64'), { flag: 'wx' });
  }
  const old = new Date(Date.now() - 14 * 86400000);
  await utimes(join(desk, captures[0]), old, old);
  const original = (await readdir(desk)).sort();
  const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
  async function post(path: string, data: object) {
    const response = await request.post('/api/' + path, { headers: { Origin: baseURL! }, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  }
  async function quick(action: string, fields = {}) {
    const data = await post('personal-assistant/everyday-folders', { hq, action, ...fields });
    return data.folders.find((row: any) => row.key === 'desktop');
  }
  const review = await quick('review');
  const setup = await quick('setup', { selected: { desktop: review.review } });
  const row = await quick('hire', {
    hires: {
      desktop: {
        name: 'Luna',
        character: setup.character,
        workspace_id: setup.workspace_id,
        review: setup.hire_review
      }
    }
  });
  expect(row.manager, JSON.stringify(row)).toBe('Luna');
  await installLocalCdn(page);
  const calls: string[] = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (path.startsWith('/api/') && /\/(folder-manager-look|desktop|preview|entries)$/.test(path))
      calls.push(path.split('/').pop()!);
  });
  const room = page.locator('[data-interior="desktop"]');
  const open = () => room.getByRole('button', { name: 'Open workbench' }).click();
  const bench = page.locator('dialog.desktop-bench');
  const button = (name: string) => bench.getByRole('button', { name, exact: true });
  const shot = (name: string) =>
    page.screenshot({
      path: `tasks/evidence-desktop-intelligent-workbench/${name}.png`,
      animations: 'disabled'
    });
  async function layout(width: number, theme: 'light' | 'dark', state: string) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
    await expect(page.locator('html')).toHaveAttribute('data-bs-theme', theme);
    await expect(bench).toBeVisible();
    expect(
      await bench.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return (
          rect.left >= 0 &&
          rect.top >= 0 &&
          rect.right <= innerWidth + 1 &&
          rect.bottom <= innerHeight + 1 &&
          [el, ...el.querySelectorAll('section,footer,.desktop-actions')].every(
            n => n.scrollWidth <= n.clientWidth + 1
          )
        );
      })
    ).toBeTruthy();
    await shot(state);
  }
  await page.goto('/workspaces/desktop?mode=details');
  await open();
  await expect(bench).toContainText('A configured model may receive names');
  await shot('consent');
  await button('Not now').click();
  await expect(bench).toHaveCount(0);
  await open();
  expect(calls).toEqual([]);
  await Promise.all([page.waitForEvent('load'), button('Allow and start first look').click()]);
  await expect(room).toContainText('3 files share');
  expect(calls).toEqual(['folder-manager-look']);
  await room.evaluate(el => el.scrollIntoView({ behavior: 'instant', block: 'center' }));
  await shot('first-look');
  await page.reload();
  await expect(room).toContainText('3 files share');
  expect(calls).toEqual(['folder-manager-look']);
  await open();
  await button('Review group').click();
  await expect(bench.locator('input:checked')).toHaveCount(3);
  await bench.getByLabel(notes).uncheck();
  await bench.getByLabel('Group name').fill('Recording session');
  await shot('review');
  await button('Save group').click();
  await expect(button('Recording session')).toBeVisible();
  await button('Back to Overview').click();
  await page.reload();
  await expect(room).toContainText('Pick up “Recording session”');
  await open();
  await expect(bench).toContainText('Last visit');
  await button('Recording session').click();
  await expect(bench).toContainText(versions[0]);
  await expect(bench).not.toContainText(notes);
  await button('Back').click();
  await button('Ungrouped files (4)').click();
  await expect(bench.getByLabel(notes)).not.toBeChecked();
  await bench.getByLabel(schedule).check();
  await button('Keep visible').click();
  await button('Confirm: Keep on Desktop').click();
  await expect(button(schedule)).toBeVisible();
  await layout(390, 'dark', 'returning-narrow-dark');
  await layout(1440, 'light', 'returning');
  await button('Review cleanup').click();
  await expect(bench).not.toContainText(schedule);
  await expect(bench).not.toContainText(versions[0]);
  await button('Back').click();
  await button(schedule).click();
  await button('Add reminder…').click();
  await button('Create reminder ticket').click();
  await expect(bench).toContainText('Reminder saved in Tickets');
  await button('Screenshots (2)').click();
  await expect(bench).toContainText('Recent');
  await expect(bench).toContainText('Older');
  expect(calls).not.toContain('preview');
  await expect(button('Clear selection')).toBeDisabled();
  await button('Select all').click();
  await expect(bench.locator('input:checked')).toHaveCount(2);
  await expect(button('Select all')).toBeDisabled();
  await expect(button('Compare two')).toBeEnabled();
  await button('Clear selection').click();
  await expect(bench.locator('input:checked')).toHaveCount(0);
  const captureRows = bench.locator('.desk-captures .desktop-row');
  async function point(index: number) {
    const box = (await captureRows.nth(index).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }
  async function dragTo(index: number) {
    const { x, y } = await point(index);
    await page.mouse.move(x, y);
  }
  await dragTo(0);
  await page.mouse.down();
  await dragTo(1);
  await page.mouse.up();
  await expect(bench.locator('input:checked')).toHaveCount(2);
  expect(calls).not.toContain('preview');
  await button('Compare two').click();
  await expect(bench.locator('figure img')).toHaveCount(2);
  await expect(bench.locator('figure p')).toHaveCount(0);
  await layout(390, 'light', 'compare-narrow');
  await layout(1440, 'dark', 'compare');
  await button('Keep both').click();
  await expect(bench.locator('input:checked')).toHaveCount(0);
  expect(calls.filter(c => c === 'preview')).toHaveLength(2);
  await bench.getByLabel(captures[1]).check();
  await button('Link to…').click();
  await bench.getByRole('button', { name: /Revisit Desktop/ }).click();
  await expect(bench.locator('li')).toHaveText([captures[1]]);
  await shot('link-review');
  await button('Confirm link').click();
  await button('Shortcuts (1)').click();
  await expect(bench).not.toContainText(captures[0]);
  await expect(bench).toContainText(captures[1]);
  await expect(bench.getByRole('link')).toHaveAttribute('href', /desktop\?ticket=/);
  await shot('linked');
  await button('Back').click();
  const line = bench.locator('.desktop-style');
  const change = button('Change how I keep my Desktop');
  const wait = (name: string) => bench.getByRole('radio', { name, exact: true });
  await expect(line).toContainText('screenshot after 30 minutes');
  await change.click();
  await expect(wait('30 minutes')).toBeChecked();
  await wait('30 days').check();
  await layout(390, 'dark', 'preference-narrow-dark');
  await layout(1440, 'light', 'preference');
  await button('Save in Memory').click();
  await expect(bench).toContainText('Saved in Memory');
  await expect(line).toContainText('screenshot after 30 days');
  await expect(bench).not.toContainText('Screenshots older than');
  // By keyboard: the arrow keys move the choice, Cancel returns to Change.
  await change.press('Enter');
  await expect(wait('30 days')).toBeChecked();
  await expect(button('Save in Memory')).toBeDisabled();
  await wait('30 days').press('ArrowUp');
  await expect(wait('7 days')).toBeChecked();
  await button('Cancel').press('Enter');
  await expect(change).toBeFocused();
  await expect(line).toContainText('screenshot after 30 days');
  await change.press('Enter');
  await wait('30 days').press('ArrowUp');
  await button('Save in Memory').press('Enter');
  await expect(line).toContainText('screenshot after 7 days');
  await expect(bench).toContainText('Screenshots older than 7 days');
  // The two choices are saved apart: changing the style leaves the wait alone.
  await expect(line).toContainText('Keeping only what you’re on now');
  await change.click();
  await bench.getByRole('radio', { name: 'It’s my pile' }).check();
  await button('Save in Memory').click();
  await expect(line).toContainText('Keeping your pile · done with a screenshot after 7 days');
  await button('Recording session').click();
  await button('Mark finished').click();
  await expect(bench.locator('.desk-lanes > div').last()).toContainText('Recording session');
  await shot('finished');
  expect((await readdir(desk)).sort()).toEqual(original);
  // Existing Files setup, independent of Workbench. Do not change Luna’s listing pin.
  const workspace = `workspaces/${row.workspace_id}`;
  const preview = await (await request.get(`/api/${workspace}/directories`)).json();
  if (preview.link_access.access !== 'write') {
    await post('agents', {
      name: 'Move fixture',
      provider: 'claude',
      model: 'claude-sonnet-4-6'
    });
    await post(`${workspace}/agents`, { agent_name: 'Move fixture' });
  }
  const { selection_token } = await post('folder-picker/select-path', {
    workspace_id: row.workspace_id,
    path: docs
  });
  const linked = await post(`${workspace}/directories`, {
    name: 'Documents',
    selection_token,
    access: 'write'
  });
  expect(linked.directory.access, linked.note).toBe('write');
  await button('Back to Overview').click();
  await open();
  await button('Recording session').click();
  async function move() {
    await button('Move to…').click();
    await button('Documents').click();
    await expect(bench.locator('li')).toHaveCount(2);
    await expect(bench).not.toContainText(notes);
    await expect(button('Confirm: Move to Documents')).toBeVisible();
  }
  await move();
  await layout(390, 'dark', 'move-narrow');
  await layout(1440, 'light', 'move');
  await button('Cancel').click();
  expect((await readdir(desk)).sort()).toEqual(original);
  expect(await readdir(docs)).toEqual([]);
  await move();
  await button('Confirm: Move to Documents').click();
  await button('Undo').waitFor();
  expect((await readdir(docs)).sort()).toEqual(versions);
  await bench.getByText('Receipt · 2 items').click();
  await expect(bench.locator('details')).toContainText(versions[0]);
  await shot('receipt');
  await button('Undo').click();
  await expect(bench).toContainText('Put back 2 items');
  await shot('undo');
  expect((await readdir(desk)).sort()).toEqual(original);
  expect(await readdir(docs)).toEqual([]);
  for (const name of [...versions, notes, schedule])
    expect(await readFile(join(desk, name), 'utf8')).toBe(name);
  await button('Decision history').click();
  await expect(bench).toContainText('Put back 2 items');
  await shot('history');
  await button('Back').click();
  await button('Recording session').click();
  await button('Resume work').click();
  await expect(bench.locator('.desk-lanes > div').first()).toContainText('Recording session');
  await button('Recording session').click();
  await button('Dissolve group').click();
  await expect(bench).toContainText('Choice saved');
  await expect(button('Review group')).toHaveCount(0);
  await button('Back to Overview').click();
  // Filename fallback and the original project setup path from Map.
  const unsupported = 'Screenshot 2025-04-03 at 11.23.45.heic';
  await writeFile(join(desk, unsupported), 'invalid', { flag: 'wx' });
  await mkdir(join(desk, 'Rehearsal'));
  await writeFile(join(desk, 'Rehearsal', 'Session.rpp'), 'project', { flag: 'wx' });
  await page.goto('/workspaces/desktop?mode=map');
  const station = page
    .locator('[data-cmd-hq-station^="folder:"]:visible')
    .filter({ hasText: 'Desktop' })
    .first();
  await station.press('Enter');
  await button('Screenshots (3)').click();
  await captureRows.first().click();
  await captureRows.last().click({ modifiers: ['Shift'] });
  await expect(bench.locator('input:checked')).toHaveCount(3);
  await expect(button('Preview locally')).toBeDisabled();
  await dragTo(2);
  await page.mouse.down();
  await dragTo(0);
  await expect(bench.locator('input:checked')).toHaveCount(0);
  await dragTo(1);
  await page.mouse.up();
  await expect(bench.locator('input:checked')).toHaveCount(1);
  await expect(captureRows.first().locator('input')).toBeChecked();
  await button('Clear selection').click();
  await bench.getByLabel(unsupported).check();
  await button('Preview locally').click();
  await expect(bench).toContainText('Preview unavailable');
  await shot('filename-only');
  await button('Back').click();
  await button('Back').click();
  await button('Review folders (1)').click();
  await button('Review Rehearsal').click();
  await button('Create workspace').click();
  await expect(button('Confirm: Create workspace')).toBeVisible();
  await shot('project');
  await button('Cancel').click();
  expect(await readFile(join(desk, 'Rehearsal', 'Session.rpp'), 'utf8')).toBe('project');
  await button('Back to map').click();
  await expect(station).toBeFocused();
  // Dragging past the bottom scrolls through a long list without reading images.
  for (let i = 0; i < 12; ++i) {
    const name = `Screenshot 2025-04-04 at 11.24.${String(i).padStart(2, '0')}.png`;
    await writeFile(join(desk, name), 'metadata only', { flag: 'wx' });
  }
  await station.press('Enter');
  await button('Screenshots (15)').click();
  const beforeDrag = [...calls];
  const start = await point(0);
  const list = (await bench.locator('section').boundingBox())!;
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x, list.y + list.height - 8);
  await expect(bench.locator('input:checked')).toHaveCount(15);
  await page.mouse.up();
  await expect(button('Select all')).toBeDisabled();
  await expect(button('Clear selection')).toBeInViewport();
  const toolbar = await bench.locator('.desk-capture-tools').boundingBox();
  expect(Math.abs(toolbar!.y - list.y)).toBeLessThan(2);
  await shot('screenshot-selection-scrolled');
  await button('Clear selection').click();
  await bench.locator('section').evaluate(el => (el.scrollTop = 0));
  const box = (await captureRows.nth(1).locator('input').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await dragTo(5);
  await page.mouse.up();
  await expect(bench.locator('input:checked')).toHaveCount(5);
  await expect(bench).toContainText('5 selected');
  await layout(1440, 'dark', 'screenshot-selection');
  await layout(390, 'light', 'screenshot-selection-narrow');
  await expect(button('Back')).toBeInViewport();
  await button('Clear selection').click();
  const firstCheck = captureRows.first().locator('input');
  await firstCheck.press('Space');
  await expect(firstCheck).toBeChecked();
  await expect(button('Preview locally')).toBeEnabled();
  expect(calls).toEqual(beforeDrag);
  await button('Keep on Desktop').click();
  await button('Confirm: Keep on Desktop').click();
  await button('Screenshots (15)').click();
  await button('Select all').click();
  await expect(button('Send to Trash')).toBeDisabled();
  await expect(button('Move to…')).toBeDisabled();
  await button('Back to map').click();
  for (let i = 0; i < 186; ++i) {
    const stamp = `11.${String(Math.floor(i / 60)).padStart(2, '0')}.${String(i % 60).padStart(2, '0')}`;
    await writeFile(join(desk, `Screenshot 2025-04-05 at ${stamp}.png`), '', { flag: 'wx' });
  }
  await station.press('Enter');
  await button('Screenshots (201)').click();
  await button('Select all').click();
  await expect(bench).toContainText('201 selected · Select up to 200 at a time');
  await expect(button('Link to…')).toBeDisabled();
  await bench.locator('.desk-captures .desktop-row').filter({ hasText: 'Kept' }).click();
  await expect(button('Link to…')).toBeEnabled();
  await expect(button('Move to…')).toBeEnabled();
  expect(calls.filter(c => c === 'folder-manager-look')).toHaveLength(1);
});
