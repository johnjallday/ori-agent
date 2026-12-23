import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page
} from '@playwright/test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { ensureLeadAgent, LEAD_AGENT } from './helpers/lead-agent';

// A goal run suggests moves inside the workspace's own folder; a person reviews
// one in Files, presses Move once, and Undo returns the files and the ticket.
//
// Run it with ./scripts/e2e-goal-suggestions.sh --ticket-move. That starts an
// isolated server on the fixture model twice over one sandbox: `move` ends with
// the folders moved, and `undo` starts after a real restart. Every folder here is
// made up, and no model is called.
const sandbox = process.env.ORI_GOAL_E2E_SANDBOX || '';
const phase = process.env.ORI_GOAL_PHASE || '';
test.skip(!sandbox || !phase, 'requires scripts/e2e-goal-suggestions.sh --ticket-move');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

const SORT = 'Sort the songs by how far along they are';
const DOOMED = 'Put the loose takes in Old takes';
const OUTSIDE = 'Move the bounces to the desktop';
const songs = Array.from({ length: 41 }, (_, i) =>
  [`Song ${i}`, `Take [${i}] (live)`, `노래 ${i} é`][i % 3].normalize('NFC')
);
const finished = songs.filter((_, i) => i % 2 === 0);
const progress = songs.filter((_, i) => i % 2 === 1);

type Desk = { id: string; slug: string; folder: string };
type Ticket = {
  id: string;
  title: string;
  state: string;
  version: number;
  kind: string;
  display_number: string;
  move?: { moved?: string };
};
const stateFile = join(sandbox || '.', 'ticket-move-state.json');
const desk = (): Desk => JSON.parse(readFileSync(stateFile, 'utf8'));
const shot = (name: string) => join(sandbox, 'shots', name);

async function ok(response: APIResponse) {
  const text = await response.text();
  expect(response.ok(), `${response.url()}: ${text}`).toBeTruthy();
  return text ? JSON.parse(text) : {};
}

async function tickets(request: APIRequestContext) {
  return ok(await request.get(`/api/workspaces/${desk().id}/tickets?archive=all`));
}
async function ticket(request: APIRequestContext, title: string): Promise<Ticket> {
  const found = (await tickets(request)).tickets.find((t: Ticket) => t.title === title);
  expect(found, title).toBeTruthy();
  return found;
}
const names = (...below: string[]) =>
  readdirSync(join(desk().folder, ...below))
    .map(name => name.normalize('NFC'))
    .sort();

const detailOf = (page: Page) => page.locator('#hubTicketDetailBody');
const buttons = (detail: Locator) => detail.locator('.ticket-detail-actions button');
const pane = (page: Page) => page.locator('.workspace-files .wf-preview');

async function openTicket(page: Page, id: string) {
  await page.goto(`/workspaces/${desk().slug}?ticket=${id}`);
  await expect(buttons(detailOf(page)).first()).toBeVisible();
  return detailOf(page);
}

async function shoot(page: Page, name: string, target: Locator) {
  for (const [width, theme] of [
    [1280, 'light'],
    [1280, 'dark'],
    [390, 'light'],
    [390, 'dark']
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(
      value => document.documentElement.setAttribute('data-bs-theme', value),
      theme
    );
    await target.scrollIntoViewIfNeeded();
    expect(
      await target.evaluate(element => element.scrollWidth <= element.clientWidth + 1),
      `${name} ${width} ${theme} overflows`
    ).toBe(true);
    await page.screenshot({ path: shot(`${name}-${width}-${theme}.png`), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

test.beforeEach(async ({ page, request }) => {
  await request.post('/api/onboarding/skip');
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test.describe('move', () => {
  test.skip(phase !== 'move', 'another phase');

  test('a goal run suggests three moves', async ({ request }) => {
    const fixture = { provider: 'ollama', model: 'fixture-model:latest' };
    await ok(await request.post('/api/settings/system-model', { data: fixture }));
    await ensureLeadAgent(request, fixture);
    const folder = join(realpathSync(sandbox), 'invented', 'Made Up Songs');
    for (const name of [...songs, 'Albums', 'Extra', 'Old takes']) {
      mkdirSync(join(folder, name), { recursive: true });
      if (name !== 'Old takes') writeFileSync(join(folder, name, 'take 1.wav'), 'made up');
    }
    const suggestion = (title: string, moves: unknown) => ({
      kind: 'task',
      title,
      why: `Why: ${title}.`,
      evidence: 'The folder list',
      priority: 'high',
      first_step: 'Review the move.',
      move: { moves }
    });
    writeFileSync(
      join(sandbox, 'mission-response.txt'),
      JSON.stringify({
        items: [
          suggestion(SORT, [
            { into: 'Finished', items: finished },
            { into: 'In progress', items: progress }
          ]),
          suggestion(DOOMED, [{ into: 'Albums', items: ['Old takes'] }]),
          suggestion(OUTSIDE, [{ into: '../Desktop', items: ['Extra'] }])
        ]
      })
    );
    const made = await ok(
      await request.post('/api/workspaces', {
        data: { name: 'Move Desk', entry_agent_name: LEAD_AGENT }
      })
    );
    const at = { id: made.folder.id, slug: made.folder.folder_slug, folder };
    writeFileSync(stateFile, JSON.stringify(at));
    const link = await ok(
      await request.post(`/api/workspaces/${at.id}/directories`, {
        data: { name: 'Made Up Songs', path: folder }
      })
    );
    await ok(
      await request.patch(`/api/workspaces/${at.id}`, {
        data: { primary_directory_id: link.directory.id }
      })
    );
    const mission = `/api/workspaces/${at.id}/mission`;
    await ok(await request.put(mission, { data: { mission: 'Tidy my songs' } }));
    await expect
      .poll(
        async () => {
          const state = await ok(await request.get(mission));
          return !state.run_in_flight && state.mission_runs?.length > 0;
        },
        { timeout: 60_000 }
      )
      .toBe(true);
    await ok(
      await request.post(`/api/workspaces/${at.id}/tickets`, {
        data: { title: 'Write the liner notes', state: 'backlog' }
      })
    );
    for (const title of [SORT, DOOMED, OUTSIDE])
      expect(await ticket(request, title)).toMatchObject({ state: 'backlog', kind: 'move' });
    rmdirSync(join(folder, 'Old takes'));
  });

  test('review, Cancel changes nothing, one press moves 41 folders', async ({ page, request }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const before = await ticket(request, SORT);
    const there = names();
    const detail = await openTicket(page, before.id);
    await expect(buttons(detail)).toHaveText(['Review the move in Files', 'Cancel', 'Delete']);
    // This folder is in no backup, so the move is held until the backup check is
    // settled. A person lets it go from the ticket: their word, on the check.
    const check = await ticket(request, 'Check that Made Up Songs has a backup');
    const held = detail.locator('.ticket-detail-hold-note');
    await expect(held).toContainText(`until ${check.display_number} is settled.`);
    await held.getByRole('button', { name: `Open ${check.display_number}` }).click();
    await detail.getByRole('button', { name: 'I back it up myself', exact: true }).click();
    await expect(detail).toContainText('Done. You said you back Made Up Songs up yourself.');
    const waiting = (await tickets(request)).waiting_suggestions;
    await openTicket(page, before.id);
    await expect(held).toHaveCount(0);
    await expect(detail).toContainText('Moves things on disk, in Files, with Undo.');
    await expect(detail).toContainText(`Why: ${SORT}.`);
    await shoot(page, 'ticket', page.locator('#hubTicketDetailBody'));

    await buttons(detail).first().press('Enter');
    const review = pane(page);
    const heading = review.locator('h2');
    await expect(heading).toHaveText('Review this move');
    await expect(review.locator('.wf-kicker')).toHaveText(`From ticket ${before.display_number}`);
    await expect(review.locator('.wf-ticket-move-lines li')).toHaveText([
      '21 folders → Finished (new folder)',
      '20 folders → In progress (new folder)'
    ]);
    await expect(heading).toBeFocused();
    await expect(page.locator('.wf-will-move')).toHaveCount(41);
    await expect(page.locator('.workspace-files')).not.toContainText(sandbox);
    await shoot(page, 'review', review);
    await heading.focus();
    await page.keyboard.press('Tab');
    await expect(review.getByRole('button', { name: 'Move 41 folders' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(review.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(buttons(detail).first()).toBeFocused();
    await expect(buttons(detail).first()).toHaveText('Review the move in Files');
    expect(names()).toEqual(there);
    expect((await ticket(request, SORT)).version).toBe(before.version);

    await buttons(detail).first().click();
    await review.getByRole('button', { name: 'Move 41 folders' }).click();
    await expect(heading).toHaveText('Moved');
    await expect(review).toContainText(
      `Moved 41 items to Finished, In progress. Ticket ${before.display_number} is waiting for you in Review.`
    );
    await expect(page.locator('.wf-undo-line')).toContainText(
      'Moved 41 items to Finished, In progress'
    );
    expect(names('Finished')).toEqual([...finished].sort());
    expect(names('In progress')).toEqual([...progress].sort());
    await expect(page.locator('.wf-will-move')).toHaveCount(0);
    await shoot(page, 'moved', review);
    await review
      .getByRole('button', { name: `Back to ticket ${before.display_number}` })
      .press('Enter');
    await expect(detail).toContainText(
      'Moved. 21 folders to Finished, 20 folders to In progress. Check it in Files, then mark this done.'
    );
    await expect(buttons(detail)).toHaveText(['Mark done', 'Cancel', 'Delete']);
    await shoot(page, 'in-review', page.locator('#hubTicketDetailBody'));
    expect((await tickets(request)).waiting_suggestions).toBe(waiting - 1);
    expect(errors).toEqual([]);
  });

  test('a move that cannot run says why, and no agent starts one', async ({ page, request }) => {
    for (const [title, why] of [
      [DOOMED, '“Old takes” is not there now.'],
      [OUTSIDE, 'outside the work folder']
    ]) {
      const { id } = await ticket(request, title);
      const detail = await openTicket(page, id);
      await expect(buttons(detail)).toHaveText(['Cancel', 'Delete']);
      await expect(detail.locator('.ticket-detail-move-note')).toContainText(why);
      await expect(detail).toContainText(`Why: ${title}.`);
      await shoot(page, `cannot-${title === DOOMED ? 'gone' : 'outside'}`, detail);
      const started = await request.post(`/api/workspaces/${desk().id}/tickets/${id}/start`, {
        data: { assignee: LEAD_AGENT }
      });
      const answer = await started.json();
      expect(started.ok() && answer.start?.started, JSON.stringify(answer)).toBeFalsy();
      expect((await ticket(request, title)).state).toBe('backlog');
    }
    for (const [title, kind] of [
      ['Check that Made Up Songs has a backup', 'No agent runs this. Ori checks it itself.'],
      ['Write the liner notes', 'Changes lists only. Nothing on disk moves.']
    ]) {
      const detail = await openTicket(page, (await ticket(request, title)).id);
      await expect(detail).toContainText(kind);
    }
  });
});

test.describe('undo', () => {
  test.skip(phase !== 'undo', 'another phase');

  test('after a restart Undo returns the folders and the ticket', async ({ page, request }) => {
    const before = await ticket(request, SORT);
    expect(before.state).toBe('review');
    const waiting = (await tickets(request)).waiting_suggestions;
    await page.goto(`/workspaces/${desk().slug}?mode=files`);
    const line = page.locator('.wf-undo-line');
    await expect(line).toContainText('Moved 41 items to Finished, In progress');
    await expect(
      line.getByRole('button', { name: `Back to ticket ${before.display_number}` })
    ).toBeVisible();
    await line.getByRole('button', { name: 'Undo', exact: true }).click();
    const review = pane(page);
    await expect(review.locator('h2')).toHaveText('Put back');
    await expect(review).toContainText(
      `Put back 41 items. Ticket ${before.display_number} is in Backlog.`
    );
    await shoot(page, 'undone', review);
    for (const name of songs) expect(names(), name).toContain(name);
    for (const name of ['Finished', 'In progress'])
      expect(existsSync(join(desk().folder, name))).toBe(false);
    await review.getByRole('button', { name: /Back to ticket/ }).click();
    await expect(buttons(detailOf(page))).toHaveText([
      'Review the move in Files',
      'Cancel',
      'Delete'
    ]);
    expect((await ticket(request, SORT)).state).toBe('backlog');
    expect((await tickets(request)).waiting_suggestions).toBe(waiting + 1);
  });

  test('a move by hand works as before and touches no ticket', async ({ page, request }) => {
    const before = await ticket(request, SORT);
    await page.goto(`/workspaces/${desk().slug}?mode=files`);
    const row = (name: string) =>
      page.locator('.wf-tree [role="treeitem"][draggable="true"]').filter({ hasText: name });
    await expect(row('Extra')).toBeVisible();
    await row('Extra').dragTo(row('Albums'));
    const dialog = page.locator('dialog.wf-move-review');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: /^Move/ }).click();
    const line = page.locator('.wf-undo-line');
    await expect(line).toContainText('to Albums');
    await expect(line.getByRole('button', { name: /Back to ticket/ })).toBeHidden();
    expect(names('Albums')).toContain('Extra');
    await line.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(line).toBeHidden();
    expect(names()).toContain('Extra');
    expect((await ticket(request, SORT)).version).toBe(before.version);
  });
});
