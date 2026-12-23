import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page
} from '@playwright/test';
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { ensureLeadAgent, LEAD_AGENT } from './helpers/lead-agent';

// A ticket's move is held until the backup check is settled: Move from a ticket
// is off, with the reason and a way to the check, until Ori sees a fresh backup,
// you say you back the folder up yourself, or you go on without one.
//
// Run it with ./scripts/e2e-goal-suggestions.sh --move-hold. That starts an
// isolated server on the fixture model three times over one sandbox, and writes
// invented backup evidence between the phases while the server is stopped:
//
//   before   no evidence at all
//   covered  a fresh backup of the "Backed" folder
//   overdue  the same backup, long past
//
// Every folder here is made up. No model and no backup provider is called.
const sandbox = process.env.ORI_GOAL_E2E_SANDBOX || '';
const phase = process.env.ORI_GOAL_PHASE || '';
test.skip(!sandbox || !phase, 'requires scripts/e2e-goal-suggestions.sh --move-hold');
test.describe.configure({ mode: 'serial' });
test.setTimeout(150_000);

const SORT = 'Put the finished songs together';
const SONGS = ['Song A', 'Song B'];
const NOT_COVERED = 'Not in any backup Ori observes.';
const FULL_NOTE =
  'This comes first. Until it is settled, Ori holds every ticket that moves things on disk. Tickets that only change lists go ahead. Cancel means: go on without a backup.';
const SHORT_NOTE = 'This comes first. Cancel means: go on without a backup.';
const OPEN_CHECK = ['Check protection', 'I back it up myself', 'Cancel', 'Delete'];
const MOVE_TICKET = ['Review the move in Files', 'Cancel', 'Delete'];
const ANSWER = JSON.stringify({
  items: [
    {
      kind: 'task',
      title: SORT,
      why: 'Finished songs are mixed in with the rest.',
      evidence: 'The folder list',
      priority: 'high',
      first_step: 'Review the move.',
      move: { moves: [{ into: 'Finished', items: SONGS }] }
    }
  ]
});

type Desk = { id: string; slug: string; folder: string };
type Hold = { held: boolean; sentence: string; check?: { id: string; number: string } };
type Ticket = {
  id: string;
  title: string;
  state: string;
  version: number;
  kind: string;
  display_number: string;
  backup_check?: boolean;
  holds_moves?: boolean;
  hold?: Hold;
};
const stateFile = join(sandbox || '.', 'move-hold-state.json');
const saved = (): Record<string, Desk> => JSON.parse(readFileSync(stateFile, 'utf8'));
const shot = (name: string) => join(sandbox, 'shots', name);

async function ok(response: APIResponse) {
  const text = await response.text();
  expect(response.ok(), `${response.url()}: ${text}`).toBeTruthy();
  return text ? JSON.parse(text) : {};
}

async function tickets(request: APIRequestContext, desk: Desk): Promise<Ticket[]> {
  return (await ok(await request.get(`/api/workspaces/${desk.id}/tickets?archive=all`))).tickets;
}
const moveTicket = async (request: APIRequestContext, desk: Desk) =>
  (await tickets(request, desk)).find(ticket => ticket.title === SORT)!;
const checks = async (request: APIRequestContext, desk: Desk) =>
  (await tickets(request, desk)).filter(ticket => ticket.backup_check);
const openCheck = async (request: APIRequestContext, desk: Desk) =>
  (await checks(request, desk)).find(ticket => ticket.state === 'backlog')!;
const names = (desk: Desk, ...below: string[]) => readdirSync(join(desk.folder, ...below)).sort();
const TOP = ['Albums', 'Extra', ...SONGS];

async function makeDesk(
  request: APIRequestContext,
  name: string,
  folder: string,
  extra = {}
): Promise<Desk> {
  const body = await ok(
    await request.post('/api/workspaces', {
      data: { name, entry_agent_name: LEAD_AGENT, ...extra }
    })
  );
  const desk = { id: body.folder.id, slug: body.folder.folder_slug, folder };
  if (!folder) return desk;
  for (const item of TOP) {
    mkdirSync(join(folder, item), { recursive: true });
    writeFileSync(join(folder, item, 'take 1.wav'), 'made up');
  }
  const directory = await ok(
    await request.post(`/api/workspaces/${desk.id}/directories`, {
      data: { name: folder.split('/').pop(), path: folder }
    })
  );
  await ok(
    await request.patch(`/api/workspaces/${desk.id}`, {
      data: { primary_directory_id: directory.directory.id }
    })
  );
  return desk;
}

// goalRun writes the goal, whose first run suggests the one move.
async function goalRun(request: APIRequestContext, desk: Desk) {
  const mission = `/api/workspaces/${desk.id}/mission`;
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
  expect(await moveTicket(request, desk)).toMatchObject({ state: 'backlog', kind: 'move' });
}

const detailOf = (page: Page) => page.locator('#hubTicketDetailBody');
const buttons = (detail: Locator) => detail.locator('.ticket-detail-actions button');
const holdNote = (page: Page) => detailOf(page).locator('.ticket-detail-hold-note');
const pane = (page: Page) => page.locator('.workspace-files .wf-preview');
const card = (page: Page, id: string) => page.locator(`#hubTicketsList [data-ticket-id="${id}"]`);
const tag = (page: Page, id: string) => card(page, id).locator('.ticket-card-held');
const inDetail = (page: Page) =>
  detailOf(page).evaluate(element => element.contains(document.activeElement));

async function openList(page: Page, desk: Desk) {
  await page.goto(`/workspaces/${desk.slug}`);
  await page.locator('[data-cmd-view-mode="tickets"]').click();
  await expect(page.locator('#hubTicketsList .ticket-card').first()).toBeVisible();
}

async function openTicket(page: Page, desk: Desk, id: string) {
  await page.goto(`/workspaces/${desk.slug}?ticket=${id}`);
  await expect(buttons(detailOf(page)).first()).toBeVisible();
  return detailOf(page);
}

// openReview opens the ticket's review in Files and returns the name the server
// gave it, which is what a press on Move sends.
async function openReview(page: Page, desk: Desk, id: string) {
  const detail = await openTicket(page, desk, id);
  await expect(buttons(detail).first()).toHaveText('Review the move in Files');
  const read = page.waitForResponse(
    response => response.url().includes(`/tickets/${id}/move?review=1`) && response.ok()
  );
  await buttons(detail).first().click();
  const view = await (await read).json();
  await expect(pane(page).locator('h2')).toHaveText('Review this move');
  await expect(pane(page).locator('.wf-ticket-move-lines li')).toHaveText([
    '2 folders → Finished (new folder)'
  ]);
  return view.review as string;
}

// press sends what a press on Move sends, from the page itself.
async function press(page: Page, desk: Desk, id: string, review: string) {
  return page.evaluate(
    async ([url, name]) => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ review: name })
      });
      return { status: response.status, body: await response.json() };
    },
    [`/api/workspaces/${desk.id}/tickets/${id}/move`, review]
  );
}

// byHand moves a folder by hand in Files and takes it back: it works whatever
// the hold says, and it changes no ticket.
async function byHand(page: Page, request: APIRequestContext, desk: Desk) {
  const before = await tickets(request, desk);
  await page.goto(`/workspaces/${desk.slug}?mode=files`);
  const row = (name: string) =>
    page.locator('.wf-tree [role="treeitem"][draggable="true"]').filter({ hasText: name });
  await expect(row('Extra')).toBeVisible();
  await row('Extra').dragTo(row('Albums'));
  const dialog = page.locator('dialog.wf-move-review');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /^Move/ }).click();
  const line = page.locator('.wf-undo-line');
  await expect(line).toContainText('to Albums');
  expect(names(desk, 'Albums')).toContain('Extra');
  await line.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(line).toBeHidden();
  expect(names(desk)).toContain('Extra');
  const after = await tickets(request, desk);
  expect(after.map(t => [t.id, t.version, t.state])).toEqual(
    before.map(t => [t.id, t.version, t.state])
  );
}

// shoot takes the four pictures of one state. Each control in reach must take a
// press at every width: nothing that floats over the page may keep it covered.
async function shoot(page: Page, name: string, target: Locator, reach: Locator[] = []) {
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
    for (const control of reach) await control.click({ trial: true, timeout: 5000 });
    await reach.at(-1)?.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: shot(`${name}-${width}-${theme}.png`), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

test.beforeEach(async ({ page, request }) => {
  await request.post('/api/onboarding/skip');
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test.describe('before: Ori sees no backup', () => {
  test.skip(phase !== 'before', 'another phase');

  test('a goal run in each folder suggests one move, and each is held', async ({ request }) => {
    writeFileSync(join(sandbox, 'mission-response.txt'), ANSWER);
    const fixture = { provider: 'ollama', model: 'fixture-model:latest' };
    await ok(await request.post('/api/settings/system-model', { data: fixture }));
    await ensureLeadAgent(request, fixture);

    const root = join(realpathSync(sandbox), 'invented');
    // The last three sit in one backed-up folder, so one invented backup turns
    // fresh and then overdue for all of them.
    const desks: Record<string, Desk> = {
      none: await makeDesk(request, 'No Backup Desk', join(root, 'Loose Songs')),
      word: await makeDesk(request, 'Own Word Desk', join(root, 'Word Songs')),
      seen: await makeDesk(request, 'Seen Desk', join(root, 'Backed', 'Seen Songs')),
      late: await makeDesk(request, 'Late Desk', join(root, 'Backed', 'Late Songs')),
      skip: await makeDesk(request, 'Skip Desk', join(root, 'Backed', 'Skip Songs'))
    };
    const plan = await ok(
      await request.post('/api/workspaces/template-agent-plan', {
        data: { template_id: 'backup-and-recovery' }
      })
    );
    const backup = await ok(
      await request.post('/api/workspaces', {
        data: {
          name: 'Backups',
          template_id: 'backup-and-recovery',
          team_intent: { version: 1, mode: 'staffed', plan_revision: plan.revision },
          role_staffing: [{ role_id: 'backup-advisor', mode: 'create', name: 'Backup Reader' }]
        }
      })
    );
    for (const [name, hours] of [
      ['fresh', 1],
      ['overdue', 1000]
    ] as const)
      writeFileSync(
        join(sandbox, `seed-${name}.json`),
        JSON.stringify({
          kind: 'invented stored metadata only',
          data_dir: sandbox,
          backup_workspace_id: backup.folder.id,
          folder: join(root, 'Backed'),
          completed_hours_ago: hours,
          observed_hours_ago: 0
        })
      );
    writeFileSync(stateFile, JSON.stringify(desks));

    for (const desk of Object.values(desks)) {
      await goalRun(request, desk);
      const check = await openCheck(request, desk);
      expect(check.holds_moves).toBe(true);
      expect((await moveTicket(request, desk)).hold).toMatchObject({
        held: true,
        sentence: NOT_COVERED,
        check: { id: check.id, number: check.display_number }
      });
    }
  });

  test('1. no backup: the ticket is held, says why, and leads to the check', async ({
    page,
    request
  }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const desk = saved().none;
    const ticket = await moveTicket(request, desk);
    const check = await openCheck(request, desk);
    const number = check.display_number;

    await openList(page, desk);
    await expect(tag(page, ticket.id)).toHaveText(`Held until ${number} is settled`);
    await expect(tag(page, check.id)).toHaveCount(0);
    await expect(card(page, ticket.id).locator('.ticket-card-open')).toHaveAttribute(
      'aria-label',
      new RegExp(`\\(Backlog, Held until ${number} is settled\\)$`)
    );
    await shoot(page, 'list-held', page.locator('#hubTicketsList'));
    await page.locator('#hubTicketsViewBoard').click();
    await expect(
      page.locator(`#hubTicketsBoard [data-ticket-id="${ticket.id}"] .ticket-card-held`)
    ).toHaveText(`Held until ${number} is settled`);
    await page.screenshot({ path: shot('board-held.png'), fullPage: true });

    const detail = await openTicket(page, desk, ticket.id);
    await expect(buttons(detail)).toHaveText(MOVE_TICKET);
    await expect(holdNote(page)).toHaveText(
      `Held. ${NOT_COVERED} Ori will not move anything until ${number} is settled. Open ${number}`
    );
    await expect(detail).not.toContainText(sandbox);
    await shoot(page, 'ticket-held', detail, [
      holdNote(page).getByRole('button', { name: `Open ${number}` })
    ]);

    // By keyboard: Open #N is the next stop after the ticket's own buttons, and
    // the check opens with focus in its detail.
    await detail.getByRole('button', { name: 'Delete', exact: true }).focus();
    await page.keyboard.press('Tab');
    const open = holdNote(page).getByRole('button', { name: `Open ${number}` });
    await expect(open).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(buttons(detail)).toHaveText(OPEN_CHECK);
    await expect(detail.locator('.ticket-detail-backup-note')).toHaveText(FULL_NOTE);
    expect(await inDetail(page)).toBe(true);
    await shoot(page, 'check-holds', detail, [
      detail.getByRole('button', { name: 'I back it up myself', exact: true })
    ]);

    // The review still opens and shows what would go where. Move is off, and the
    // note that says why comes before it.
    const review = await openReview(page, desk, ticket.id);
    const files = pane(page);
    const note = files.locator('.wf-ticket-held');
    await expect(note).toHaveText(
      `Held. ${NOT_COVERED} Settle ticket ${number} first. Open ${number}`
    );
    const move = files.getByRole('button', { name: 'Move 2 folders' });
    await expect(move).toBeDisabled();
    await expect(move).toHaveAttribute('aria-describedby', 'wf-ticket-held');
    expect(
      await note.evaluate(
        (element, button) =>
          !!(element.compareDocumentPosition(button!) & Node.DOCUMENT_POSITION_FOLLOWING),
        await move.elementHandle()
      )
    ).toBe(true);
    await expect(page.locator('.wf-will-move')).toHaveCount(2);
    await expect(page.locator('.workspace-files')).not.toContainText(sandbox);
    await shoot(page, 'review-held', files, [
      note.getByRole('button', { name: `Open ${number}` }),
      files.getByRole('button', { name: 'Cancel' })
    ]);
    await files.locator('h2').focus();
    await page.keyboard.press('Tab');
    await expect(note.getByRole('button', { name: `Open ${number}` })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(files.getByRole('button', { name: 'Cancel' })).toBeFocused();

    // A direct request that names that review is refused, and nothing changed.
    const refused = await press(page, desk, ticket.id, review);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('move_held');
    expect(refused.body.message).toContain(`Settle ticket ${number} first. Nothing was moved.`);
    expect(names(desk)).toEqual(TOP);
    expect(await moveTicket(request, desk)).toMatchObject({
      state: 'backlog',
      version: ticket.version
    });

    await note.getByRole('button', { name: `Open ${number}` }).press('Enter');
    await expect(buttons(detail)).toHaveText(OPEN_CHECK);
    expect(await inDetail(page)).toBe(true);

    await byHand(page, request, desk);
    expect(errors).toEqual([]);
  });

  test('a held ticket is cancelled like any other', async ({ page, request }) => {
    const desk = saved().none;
    const ticket = await moveTicket(request, desk);
    const detail = await openTicket(page, desk, ticket.id);
    await detail.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(buttons(detail)).toHaveText(['Reopen', 'Delete']);
    await expect(holdNote(page)).toHaveCount(0);
    const after = await moveTicket(request, desk);
    expect(after.state).toBe('cancelled');
    expect(after.hold).toBeUndefined();
    // With no move left to hold, the open check holds nothing.
    expect((await openCheck(request, desk)).holds_moves).toBeFalsy();
    await openTicket(page, desk, (await openCheck(request, desk)).id);
    await expect(detail.locator('.ticket-detail-backup-note')).toHaveText(SHORT_NOTE);
    expect(names(desk)).toEqual(TOP);
  });

  test('2. your word: the tag goes without a reload, and one press moves', async ({
    page,
    request
  }) => {
    const desk = saved().word;
    await byHand(page, request, desk);
    const ticket = await moveTicket(request, desk);
    const check = await openCheck(request, desk);
    await openList(page, desk);
    await expect(tag(page, ticket.id)).toHaveText(`Held until ${check.display_number} is settled`);
    await card(page, ticket.id).locator('.ticket-card-open').click();
    const detail = detailOf(page);
    await holdNote(page)
      .getByRole('button', { name: `Open ${check.display_number}` })
      .click();
    await detail.getByRole('button', { name: 'I back it up myself', exact: true }).click();
    await expect(detail).toContainText('Done. You said you back Word Songs up yourself.');
    await expect(page.locator('#hubTicketsList .ticket-card-held')).toHaveCount(0);
    await expect(card(page, ticket.id)).toBeVisible();

    await openReview(page, desk, ticket.id);
    const files = pane(page);
    await expect(files.locator('.wf-ticket-held')).toHaveCount(0);
    await files.getByRole('button', { name: 'Move 2 folders' }).click();
    await expect(files.locator('h2')).toHaveText('Moved');
    expect(names(desk, 'Finished')).toEqual(SONGS);
    expect((await moveTicket(request, desk)).state).toBe('review');
  });

  test('5. going on without one: Cancel on the check lets the move go', async ({
    page,
    request
  }) => {
    const desk = saved().skip;
    await byHand(page, request, desk);
    const ticket = await moveTicket(request, desk);
    const check = await openCheck(request, desk);
    const detail = await openTicket(page, desk, check.id);
    await detail.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(detail).toContainText('Cancelled. You chose to go on without a backup.');
    expect((await moveTicket(request, desk)).hold).toBeUndefined();
    await openReview(page, desk, ticket.id);
    await expect(pane(page).locator('.wf-ticket-held')).toHaveCount(0);
    await expect(pane(page).getByRole('button', { name: 'Move 2 folders' })).toBeEnabled();
    // Pressed once the evidence is overdue, in the last phase.
  });

  test('a move by hand works in the folders still held', async ({ page, request }) => {
    for (const key of ['seen', 'late']) await byHand(page, request, saved()[key]);
  });

  test('the page holds nothing by itself; coming back reads the hold again', async ({
    page,
    request
  }) => {
    const desk = saved().seen;
    const ticket = await moveTicket(request, desk);
    const check = await openCheck(request, desk);
    const come = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const listRoute = (url: URL) => url.pathname === `/api/workspaces/${desk.id}/tickets`;
    const moveRoute = (url: URL) =>
      url.pathname === `/api/workspaces/${desk.id}/tickets/${ticket.id}/move`;
    const without = async (response: APIResponse) => {
      const body = await response.json();
      for (const row of body.tickets || []) {
        delete row.hold;
        delete row.holds_moves;
      }
      delete body.hold;
      return body;
    };

    // Told the folder is free, the list drops the tag at the next look.
    await openList(page, desk);
    await expect(tag(page, ticket.id)).toBeVisible();
    await page.route(listRoute, async route =>
      route.fulfill({ json: await without(await route.fetch()) })
    );
    await come();
    await expect(tag(page, ticket.id)).toHaveCount(0);
    await page.unroute(listRoute);
    await come();
    await expect(tag(page, ticket.id)).toHaveText(`Held until ${check.display_number} is settled`);

    // The note on the open ticket follows, with no reopening: gone when the
    // server says the folder is free, back when it says held.
    const oneRoute = (url: URL) =>
      url.pathname === `/api/workspaces/${desk.id}/tickets/${ticket.id}`;
    await card(page, ticket.id).locator('.ticket-card-open').click();
    await expect(holdNote(page)).toBeVisible();
    for (const matcher of [listRoute, oneRoute])
      await page.route(matcher, async route =>
        route.fulfill({ json: await without(await route.fetch()) })
      );
    await come();
    await expect(holdNote(page)).toHaveCount(0);
    await expect(buttons(detailOf(page)).first()).toHaveText('Review the move in Files');
    await page.unroute(listRoute);
    await page.unroute(oneRoute);
    await come();
    await expect(holdNote(page)).toContainText(`until ${check.display_number} is settled.`);

    // A review read as free: Move is on, the server refuses the press, and the
    // review is drawn again as held with nothing moved.
    await page.route(moveRoute, async route =>
      route.fulfill({ json: await without(await route.fetch()) })
    );
    await openReview(page, desk, ticket.id);
    const files = pane(page);
    await expect(files.locator('.wf-ticket-held')).toHaveCount(0);
    await page.unroute(moveRoute);
    await files.getByRole('button', { name: 'Move 2 folders' }).click();
    await expect(files.locator('.wf-ticket-held')).toContainText(
      `Settle ticket ${check.display_number} first.`
    );
    await expect(files.getByRole('button', { name: 'Move 2 folders' })).toBeDisabled();
    await expect(files.locator('h2')).toHaveText('Review this move');
    await expect(files.locator('[data-ticket-status]')).toHaveText('Nothing was moved.');
    expect(names(desk)).toEqual(TOP);
    expect((await moveTicket(request, desk)).version).toBe(ticket.version);

    // A held review asks again when the person comes back to the page. It asks
    // only whether the move is held: no new review is named for each return.
    await page.route(moveRoute, async route =>
      route.fulfill({ json: await without(await route.fetch()) })
    );
    const asked = page.waitForRequest(sent => moveRoute(new URL(sent.url())));
    await come();
    expect(new URL((await asked).url()).search).toBe('');
    await expect(files.locator('.wf-ticket-held')).toHaveCount(0);
    await expect(files.getByRole('button', { name: 'Move 2 folders' })).toBeEnabled();
    await page.unroute(moveRoute);
  });

  test("in a roll-up a held ticket leads to its own workspace's check", async ({
    page,
    request
  }) => {
    const plan = await ok(
      await request.post('/api/workspaces/template-agent-plan', {
        data: { group_roster: true, group_name: 'Song Group' }
      })
    );
    const [manager] = plan.agents;
    const parent = await makeDesk(request, 'Song Group', '', {
      kind: 'group',
      entry_agent_name: undefined,
      group_roster: true,
      create_template_agents: true,
      template_agent_review: {
        version: 1,
        plan_revision: plan.revision,
        expectations: [{ index: 0, name: manager.name, action: manager.action }]
      }
    });
    const folder = join(realpathSync(sandbox), 'invented', 'Child Songs');
    const child = await makeDesk(request, 'Child Desk', folder, { parent_id: parent.id });
    await goalRun(request, child);
    const ticket = await moveTicket(request, child);
    const check = await openCheck(request, child);

    await page.goto(`/workspaces/${parent.slug}`);
    await page.locator('[data-cmd-view-mode="tickets"]').click();
    await page.locator('#hubTicketsRollUp').check();
    await expect(tag(page, ticket.id)).toHaveText(`Held until ${check.display_number} is settled`);
    await shoot(page, 'roll-up-held', page.locator('#hubTicketsList'));
    await card(page, ticket.id).locator('.ticket-card-open').click();
    await holdNote(page)
      .getByRole('button', { name: `Open ${check.display_number}` })
      .click();
    const detail = detailOf(page);
    await expect(buttons(detail)).toHaveText(OPEN_CHECK);
    await detail.getByRole('button', { name: 'I back it up myself', exact: true }).click();
    await expect(detail).toContainText('Done. You said you back Child Songs up yourself.');
    await expect(page.locator('#hubTicketsList .ticket-card-held')).toHaveCount(0);
    expect((await checks(request, child))[0].state).toBe('done');
  });
});

test.describe('covered: Ori sees a fresh backup', () => {
  test.skip(phase !== 'covered', 'another phase');

  test('3. a fresh backup Ori saw: no tag before the check is marked, and Move works', async ({
    page,
    request
  }) => {
    const desk = saved().seen;
    const fact = (await ok(await request.get(`/api/workspaces/${desk.id}/protection`))).protection;
    expect(fact, JSON.stringify(fact)).toMatchObject({ state: 'covered', fresh: true });
    const ticket = await moveTicket(request, desk);
    const check = await openCheck(request, desk);
    expect(check.state).toBe('backlog');
    expect(ticket.hold).toBeUndefined();

    await openList(page, desk);
    await expect(card(page, ticket.id)).toBeVisible();
    await expect(page.locator('#hubTicketsList .ticket-card-held')).toHaveCount(0);
    await shoot(page, 'list-fresh', page.locator('#hubTicketsList'));
    // The open check reads Covered and holds nothing.
    const detail = await openTicket(page, desk, check.id);
    await expect(detail.locator('.ticket-detail-covered')).toContainText('Covered');
    await expect(detail.locator('.ticket-detail-backup-note')).toHaveText(SHORT_NOTE);

    const review = await openReview(page, desk, ticket.id);
    const files = pane(page);
    await expect(files.locator('.wf-ticket-held')).toHaveCount(0);
    await files.getByRole('button', { name: 'Move 2 folders' }).click();
    await expect(files.locator('h2')).toHaveText('Moved');
    expect(names(desk, 'Finished')).toEqual(SONGS);
    expect((await moveTicket(request, desk)).state).toBe('review');
    expect((await openCheck(request, desk)).state).toBe('backlog');

    // A second press after the move ran gets the first answer.
    const again = await press(page, desk, ticket.id, review);
    expect(again.status).toBe(200);
    expect(again.body.moved).toBe(2);
    expect(names(desk, 'Finished')).toEqual(SONGS);
  });

  test('4a. the check is marked done on that backup, and its ticket is not moved', async ({
    page,
    request
  }) => {
    const desk = saved().late;
    const check = await openCheck(request, desk);
    expect((await moveTicket(request, desk)).hold).toBeUndefined();
    const detail = await openTicket(page, desk, check.id);
    await detail.getByRole('button', { name: 'Mark done', exact: true }).click();
    await expect(detail).toContainText(
      /Done\. Ori saw a \S+ backup that finished on \w+ \d+, \d+\./
    );
    expect(await openCheck(request, desk)).toBeUndefined();
    expect(names(desk)).toEqual(TOP);
  });
});

test.describe('overdue: that backup is long past', () => {
  test.skip(phase !== 'overdue', 'another phase');

  test('4. overdue with no check open: held again, and the way on is Check protection', async ({
    page,
    request
  }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const desk = saved().late;
    // No goal run in between: the check is Done, and none is open.
    expect(await openCheck(request, desk)).toBeUndefined();
    const ticket = await moveTicket(request, desk);
    expect(ticket.hold?.held).toBe(true);
    expect(ticket.hold?.check).toBeUndefined();
    expect(ticket.hold?.sentence).toMatch(/^The restic backup in Backups is overdue, .*\.$/);

    await openList(page, desk);
    await expect(tag(page, ticket.id)).toHaveText('Held until Ori sees a fresh backup');
    await shoot(page, 'list-held-no-check', page.locator('#hubTicketsList'));

    const detail = await openTicket(page, desk, ticket.id);
    await expect(holdNote(page)).toContainText('Held. The restic backup in Backups is overdue');
    await expect(holdNote(page)).toContainText(
      'Ori will not move anything until it sees a fresh backup. The next goal run offers the backup check again. Check protection'
    );
    await shoot(page, 'ticket-held-no-check', detail, [
      holdNote(page).getByRole('button', { name: 'Check protection' })
    ]);

    const review = await openReview(page, desk, ticket.id);
    const files = pane(page);
    const note = files.locator('.wf-ticket-held');
    await expect(note).toContainText('is overdue');
    await expect(note).toContainText('Ori will not move anything until it sees a fresh backup.');
    await expect(files.getByRole('button', { name: 'Move 2 folders' })).toBeDisabled();
    await shoot(page, 'review-held-no-check', files, [
      note.getByRole('button', { name: 'Check protection' }),
      files.getByRole('button', { name: 'Cancel' })
    ]);
    const refused = await press(page, desk, ticket.id, review);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('move_held');
    expect(names(desk)).toEqual(TOP);
    expect((await moveTicket(request, desk)).version).toBe(ticket.version);

    // By keyboard, Check protection is the first stop, and opens Backup & Recovery:
    // the place the folder's own Protection fact names, in the Backups workspace.
    const fact = (await ok(await request.get(`/api/workspaces/${desk.id}/protection`))).protection;
    const door = new URL(fact.route, 'http://localhost').pathname;
    expect(door).toMatch(/^\/workspaces\//);
    expect(door).not.toContain(desk.slug);
    const atDoor = (url: URL) => url.pathname === door;
    await files.locator('h2').focus();
    await page.keyboard.press('Tab');
    await expect(note.getByRole('button', { name: 'Check protection' })).toBeFocused();
    await page.keyboard.press('Enter');
    await page.waitForURL(atDoor);
    await page.waitForLoadState();
    await expect(page.getByText('Backup & Recovery').first()).toBeVisible();
    await page.screenshot({ path: shot('check-protection.png') });

    // The same door from the ticket.
    await openTicket(page, desk, ticket.id);
    await holdNote(page).getByRole('button', { name: 'Check protection' }).click();
    await page.waitForURL(atDoor);
    await page.waitForLoadState();

    // With nowhere to open, both say why.
    const protection = `**/api/workspaces/${desk.id}/protection`;
    await page.route(protection, handler =>
      handler.fulfill({ status: 500, json: { error: 'down' } })
    );
    await openTicket(page, desk, ticket.id);
    await holdNote(page).getByRole('button', { name: 'Check protection' }).click();
    await expect(detail.locator('.ticket-detail-outcome')).toContainText('could not read');
    await openReview(page, desk, ticket.id);
    await note.getByRole('button', { name: 'Check protection' }).click();
    await expect(files.locator('[data-ticket-status]')).toContainText('could not read');
    await page.unroute(protection);

    await byHand(page, request, desk);
    expect((await moveTicket(request, desk)).version).toBe(ticket.version);
    expect(errors).toEqual([]);
  });

  test('the Undo of a move that ran works while its folder is held again', async ({
    page,
    request
  }) => {
    const desk = saved().seen;
    const before = await moveTicket(request, desk);
    expect(before.state).toBe('review');
    expect(before.hold).toBeUndefined();
    await page.goto(`/workspaces/${desk.slug}?mode=files`);
    const line = page.locator('.wf-undo-line');
    await expect(line).toContainText('Moved 2 items to Finished');
    await line.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(pane(page).locator('h2')).toHaveText('Put back');
    await expect(pane(page)).toContainText(
      `Put back 2 items. Ticket ${before.display_number} is in Backlog.`
    );
    expect(names(desk)).toEqual(TOP);
    // Back in Backlog and not moved: held, by the check that was never settled.
    const check = await openCheck(request, desk);
    const after = await moveTicket(request, desk);
    expect(after.state).toBe('backlog');
    expect(after.hold?.check?.id).toBe(check.id);
    await openList(page, desk);
    await expect(tag(page, after.id)).toHaveText(`Held until ${check.display_number} is settled`);
  });

  test('5. going on without one still stands once the evidence is overdue', async ({
    page,
    request
  }) => {
    const desk = saved().skip;
    const ticket = await moveTicket(request, desk);
    expect(ticket.hold).toBeUndefined();
    await openReview(page, desk, ticket.id);
    const files = pane(page);
    await expect(files.locator('.wf-ticket-held')).toHaveCount(0);
    await files.getByRole('button', { name: 'Move 2 folders' }).click();
    await expect(files.locator('h2')).toHaveText('Moved');
    expect(names(desk, 'Finished')).toEqual(SONGS);
    expect((await moveTicket(request, desk)).state).toBe('review');
  });
});
