import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page
} from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { ensureLeadAgent, LEAD_AGENT } from './helpers/lead-agent';

// Ori's backup check: the ticket a goal run puts first while Ori sees no fresh
// backup of a workspace's own folder, and the ways a person settles it.
//
// Run it with ./scripts/e2e-goal-suggestions.sh --backup-check. That starts an
// isolated server on the fixture model three times over one sandbox, and writes
// invented backup evidence between the phases while the server is stopped:
//
//   before   no evidence at all
//   covered  a fresh backup of the "Seen" folder
//   overdue  the same backup, long past
//
// Every folder here is made up. No model and no backup provider is called.
const sandbox = process.env.ORI_GOAL_E2E_SANDBOX || '';
const phase = process.env.ORI_GOAL_PHASE || '';
test.skip(!sandbox || !phase, 'requires scripts/e2e-goal-suggestions.sh --backup-check');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

const OWN_WORD = 'You said you back Own Word Songs up yourself. Ori has not seen that backup.';
const WITHOUT = 'You chose to go on without a backup.';
// The manager's answer names no backup.
const ANSWER = JSON.stringify({
  items: ['Name the untitled takes', 'List every song in one place'].map(title => ({
    kind: 'task',
    title,
    why: 'Takes are hard to tell apart.',
    evidence: 'Lantern/take 1.wav',
    priority: 'critical',
    first_step: 'List what is there.'
  }))
});

type Desk = { id: string; slug: string; folder: string };
type Ticket = {
  id: string;
  title: string;
  state: string;
  version: number;
  backup_check?: boolean;
  backup_check_settled?: { sentence: string };
};
const stateFile = join(sandbox || '.', 'backup-check-state.json');
const saved = (): Record<string, Desk> => JSON.parse(readFileSync(stateFile, 'utf8'));

async function ok(response: APIResponse) {
  const text = await response.text();
  expect(response.ok(), `${response.url()}: ${text}`).toBeTruthy();
  return text ? JSON.parse(text) : {};
}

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
  if (folder) {
    mkdirSync(join(folder, 'Lantern'), { recursive: true });
    writeFileSync(join(folder, 'Lantern', 'take 1.wav'), 'made up');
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
  }
  return desk;
}

async function tickets(request: APIRequestContext, desk: Desk): Promise<Ticket[]> {
  const query = 'archive=all&state=backlog&state=ready&state=done&state=cancelled';
  return (await ok(await request.get(`/api/workspaces/${desk.id}/tickets?${query}`))).tickets;
}
const checks = async (request: APIRequestContext, desk: Desk) =>
  (await tickets(request, desk)).filter(ticket => ticket.backup_check);

// goalRun runs the goal once and returns the open Backlog, in its own order.
async function goalRun(request: APIRequestContext, desk: Desk): Promise<string[]> {
  const mission = `/api/workspaces/${desk.id}/mission`;
  const state = await ok(await request.get(mission));
  const before = state.mission_runs?.length || 0;
  // Writing the goal starts its first run; later ones are Run now.
  const started = state.mission
    ? await request.post(`${mission}/trigger`)
    : await request.put(mission, { data: { mission: 'Tidy my songs' } });
  expect(started.ok(), await started.text()).toBe(true);
  await expect
    .poll(
      async () => {
        const state = await ok(await request.get(mission));
        return !state.run_in_flight && state.mission_runs.length > before;
      },
      { timeout: 60_000 }
    )
    .toBe(true);
  const backlog = await ok(await request.get(`/api/orchestration/backlog?workspace_id=${desk.id}`));
  return backlog.items.map((item: { task: { description: string } }) => item.task.description);
}

async function openTicket(page: Page, desk: Desk, id: string) {
  await page.goto(`/workspaces/${desk.slug}?ticket=${id}`);
  const detail = page.locator('#hubTicketDetailBody');
  await expect(detail.locator('.ticket-detail-actions')).toBeVisible();
  return detail;
}

const buttons = (detail: Locator) => detail.locator('.ticket-detail-actions button');
const OPEN = ['Check protection', 'I back it up myself', 'Cancel', 'Delete'];

// Kept in the sandbox: every phase is a Playwright run, which empties its own
// results folder first.
const shot = (name: string) => join(sandbox, 'shots', name);

async function shoot(page: Page, name: string) {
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
    const detail = page.locator('#hubTicketDetail');
    await detail.scrollIntoViewIfNeeded();
    // Nothing the check adds may push the detail sideways.
    expect(
      await page
        .locator('#hubTicketDetailBody')
        .evaluate(element => element.scrollWidth <= element.clientWidth + 1),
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

test.describe('before: Ori sees no backup', () => {
  test.skip(phase !== 'before', 'another phase');

  test('goal runs put the check first, and only where there is a folder', async ({ request }) => {
    writeFileSync(join(sandbox, 'mission-response.txt'), ANSWER);
    const fixture = { provider: 'ollama', model: 'fixture-model:latest' };
    await ok(await request.post('/api/settings/system-model', { data: fixture }));
    await ensureLeadAgent(request, fixture);

    const root = join(realpathSync(sandbox), 'invented');
    const desks: Record<string, Desk> = {
      word: await makeDesk(request, 'Own Word Desk', join(root, 'Own Word Songs')),
      cancel: await makeDesk(request, 'Cancel Desk', join(root, 'Cancel Songs')),
      seen: await makeDesk(request, 'Seen Desk', join(root, 'Seen Songs')),
      fresh: await makeDesk(request, 'Fresh Desk', join(root, 'Seen Songs', 'Lantern')),
      none: await makeDesk(request, 'No Folder Desk', '')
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
          folder: desks.seen.folder,
          completed_hours_ago: hours,
          observed_hours_ago: 0
        })
      );
    writeFileSync(stateFile, JSON.stringify(desks));

    for (const [key, folder] of [
      ['word', 'Own Word Songs'],
      ['cancel', 'Cancel Songs'],
      ['seen', 'Seen Songs']
    ]) {
      const backlog = await goalRun(request, desks[key]);
      expect(backlog[0]).toBe(`Check that ${folder} has a backup`);
      expect(backlog).toHaveLength(3);
    }
    expect(await goalRun(request, desks.none)).toHaveLength(2);
    expect(await checks(request, desks.none)).toHaveLength(0);
    // Its first run comes once its folder has a backup.
    expect(await checks(request, desks.fresh)).toHaveLength(0);
  });

  test('Check protection changes nothing; your word closes it for good', async ({
    page,
    request
  }) => {
    const desk = saved().word;
    const [check] = await checks(request, desk);
    const detail = await openTicket(page, desk, check.id);
    await expect(buttons(detail)).toHaveText(OPEN);
    await expect(detail).toContainText('This comes first. Cancel means: go on without a backup.');
    await expect(detail).toContainText('Own Word Songs has no backup Ori can see.');
    await expect(detail).not.toContainText(sandbox);
    await shoot(page, 'open');

    await buttons(detail).nth(0).click();
    await expect(page).not.toHaveURL(new RegExp(`/workspaces/${desk.slug}`));
    await page.waitForLoadState();
    await page.screenshot({ path: shot('check-protection.png') });
    expect((await checks(request, desk))[0]).toMatchObject({
      state: 'backlog',
      version: check.version
    });
    await page.goBack();
    await expect(buttons(detail)).toHaveText(OPEN);
    expect((await goalRun(request, desk))[0]).toBe(check.title);
    expect(await checks(request, desk)).toHaveLength(1);

    // By keyboard: every button is a Tab away, and focus stays in the detail.
    await openTicket(page, desk, check.id);
    await buttons(detail).nth(0).focus();
    for (const name of OPEN.slice(1)) {
      await page.keyboard.press('Tab');
      await expect(detail.getByRole('button', { name, exact: true })).toBeFocused();
    }
    await buttons(detail).nth(1).press('Enter');
    await expect(detail).toContainText(`Done. ${OWN_WORD}`);
    await expect(buttons(detail)).toHaveText(['Reopen', 'Delete']);
    expect(await detail.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await shoot(page, 'own-word');
    await page.reload();
    await expect(detail).toContainText(OWN_WORD);

    expect(await goalRun(request, desk)).toHaveLength(2);
    expect(await checks(request, desk)).toHaveLength(1);
  });

  test('Cancel goes on without a backup; reopening asks again', async ({ page, request }) => {
    const desk = saved().cancel;
    const [check] = await checks(request, desk);
    const detail = await openTicket(page, desk, check.id);
    const cancel = detail.getByRole('button', { name: 'Cancel', exact: true });
    await cancel.press('Enter');
    await expect(detail).toContainText(`Cancelled. ${WITHOUT}`);
    expect(await detail.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await detail.getByRole('button', { name: 'Reopen', exact: true }).click();
    await expect(buttons(detail)).toHaveText(OPEN);
    await expect(detail.locator('.ticket-detail-backup-note')).not.toContainText(WITHOUT);
    await cancel.click();
    await expect(detail).toContainText(`Cancelled. ${WITHOUT}`);
    await shoot(page, 'cancelled');

    expect(await goalRun(request, desk)).toHaveLength(2);
    expect(await checks(request, desk)).toHaveLength(1);
  });

  test("a sub-workspace's check is settled there; the board's Done settles nothing", async ({
    page,
    request
  }) => {
    const plan = await ok(
      await request.post('/api/workspaces/template-agent-plan', {
        data: { group_roster: true, group_name: 'Parent Group' }
      })
    );
    const [manager] = plan.agents;
    const parent = await makeDesk(request, 'Parent Group', '', {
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
    const [check] = await checks(request, child);

    // The steps the board offers, one after another, up to Done.
    for (const to of ['ready', 'in_progress', 'review', 'done'])
      await ok(
        await request.post(`/api/workspaces/${child.id}/tickets/${check.id}/transition`, {
          data: { to }
        })
      );
    const detail = await openTicket(page, child, check.id);
    await expect(detail.locator('.ticket-detail-backup-note')).toHaveText(
      'Done. Nobody said here whether this folder has a backup. Reopen it to settle that.'
    );
    await shoot(page, 'moved-to-done');
    await detail.getByRole('button', { name: 'Reopen', exact: true }).click();
    await expect(buttons(detail)).toHaveText(OPEN);

    await page.goto(`/workspaces/${parent.slug}`);
    await page.locator('[data-cmd-view-mode="tickets"]').click();
    await page.locator('#hubTicketsRollUp').check();
    await page.locator(`[data-ticket-id="${check.id}"] .ticket-card-open`).first().click();
    await expect(buttons(detail)).toHaveText(OPEN);
    await detail.getByRole('button', { name: 'I back it up myself', exact: true }).click();
    await expect(detail).toContainText('Done. You said you back Child Songs up yourself.');
    expect((await checks(request, child))[0].state).toBe('done');
    expect(await checks(request, parent)).toHaveLength(0);
  });

  test('the page claims only what the server reads, and the server decides', async ({
    page,
    request
  }) => {
    const desk = saved().seen;
    const [check] = await checks(request, desk);
    const route = `**/api/workspaces/${desk.id}/protection`;
    const come = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const detail = await openTicket(page, desk, check.id);

    // Coming back to the page asks again, without a reload.
    await page.route(route, handler =>
      handler.fulfill({
        json: {
          protection: {
            state: 'covered',
            fresh: true,
            observed_at: '2026-12-21T12:00:00Z',
            sentence: 'Invented: covered.'
          }
        }
      })
    );
    await come();
    await expect(detail.locator('.ticket-detail-covered')).toContainText('Covered · evidence');
    await expect(detail).toContainText('Invented: covered.');
    await expect(buttons(detail)).toHaveText(['Mark done', 'Cancel', 'Delete']);
    // Only the page was told so. The server sees no backup and keeps it open.
    await page.unroute(route);
    await buttons(detail).nth(0).click();
    await expect(detail.locator('.ticket-detail-outcome')).toContainText('no fresh backup');
    await expect(buttons(detail)).toHaveText(OPEN);
    expect((await checks(request, desk))[0].state).toBe('backlog');

    // A read that fails claims nothing, and Check protection says why it cannot open.
    await page.route(route, handler => handler.fulfill({ status: 500, json: { error: 'down' } }));
    await openTicket(page, desk, check.id);
    await expect(buttons(detail)).toHaveText(OPEN);
    await buttons(detail).nth(0).click();
    await expect(detail.locator('.ticket-detail-outcome')).toContainText('could not read');
    await page.unroute(route);

    // The action is for this ticket only, and a deleted check comes back.
    const other = (await tickets(request, desk)).find(ticket => !ticket.backup_check)!;
    const refused = await request.post(
      `/api/workspaces/${desk.id}/tickets/${other.id}/backup-check`,
      { data: { how: 'own_word' } }
    );
    expect(refused.status()).toBe(409);
    expect((await refused.json()).code).toBe('not_backup_check');
    await request.delete(`/api/workspaces/${desk.id}/tickets/${check.id}`);
    expect(await checks(request, desk)).toHaveLength(0);
    expect((await goalRun(request, desk))[0]).toBe('Check that Seen Songs has a backup');
  });
});

test.describe('covered: Ori sees a fresh backup', () => {
  test.skip(phase !== 'covered', 'another phase');

  test('the open check says Covered with its date, and Mark done records it', async ({
    page,
    request
  }) => {
    const { seen, fresh } = saved();
    const [check] = await checks(request, seen);
    const fact = (await ok(await request.get(`/api/workspaces/${seen.id}/protection`))).protection;
    expect(fact, JSON.stringify(fact)).toMatchObject({ state: 'covered', fresh: true });
    const day = new Date(fact.observed_at).toLocaleDateString('en-US', { dateStyle: 'medium' });

    const detail = await openTicket(page, seen, check.id);
    await expect(detail.locator('.ticket-detail-covered')).toHaveText(
      `Covered · evidence observed ${day}`
    );
    await expect(buttons(detail)).toHaveText(['Mark done', 'Cancel', 'Delete']);
    await expect(detail).toContainText(fact.sentence);
    await shoot(page, 'covered');
    // Ori never closes it by itself, not even in a run.
    expect(await goalRun(request, seen)).toContain(check.title);

    await openTicket(page, seen, check.id);
    await buttons(detail).nth(0).press('Enter');
    await expect(detail).toContainText(
      /Done\. Ori saw a \S+ backup that finished on \w+ \d+, \d+\./
    );
    expect(await detail.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await shoot(page, 'observed');
    expect(await goalRun(request, seen)).toHaveLength(2);

    // Fresh from the start: no check at all.
    expect(await goalRun(request, fresh)).toHaveLength(2);
    expect(await checks(request, fresh)).toHaveLength(0);

    // Files still opens, with the same Protection line as before.
    await page.goto(`/workspaces/${seen.slug}`);
    await page.locator('[data-cmd-view-mode="files"]').click();
    await expect(page.locator('.ws-cmd-protection-fact').first()).toContainText(
      'Protected by restic in Backups, last completed backup'
    );
    await expect(page.locator('.ws-cmd-protection-link').first()).toBeVisible();
    await page.screenshot({ path: shot('files.png'), fullPage: true });
  });
});

test.describe('overdue: that backup is long past', () => {
  test.skip(phase !== 'overdue', 'another phase');

  test('a backup Ori once saw is asked about again; a settled word is not', async ({
    page,
    request
  }) => {
    const { seen, fresh, word, cancel } = saved();
    expect((await goalRun(request, seen))[0]).toBe('Check that Seen Songs still has a backup');
    const all = await checks(request, seen);
    expect(all.map(ticket => ticket.state).sort()).toEqual(['backlog', 'done']);
    const detail = await openTicket(page, seen, all.find(t => t.state === 'backlog')!.id);
    await expect(buttons(detail)).toHaveText(OPEN);
    await expect(detail).toContainText('overdue');
    await shoot(page, 'still');

    // Never settled here, so the plain title.
    expect((await goalRun(request, fresh))[0]).toBe('Check that Lantern has a backup');
    for (const desk of [word, cancel]) {
      expect(await goalRun(request, desk)).toHaveLength(2);
      expect(await checks(request, desk)).toHaveLength(1);
    }

    // The board and the list show it as Ori's, like any other card.
    await page.goto(`/workspaces/${seen.slug}`);
    await page.locator('[data-cmd-view-mode="tickets"]').click();
    await page.screenshot({ path: shot('list.png'), fullPage: true });
    await page.locator('#hubTicketsViewBoard').click();
    await expect(page.locator('#hubTicketsBoard')).toContainText('still has a backup');
    await page.screenshot({ path: shot('board.png'), fullPage: true });
  });
});
