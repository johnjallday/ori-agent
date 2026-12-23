import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page
} from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { ensureLeadAgent, LEAD_AGENT } from './helpers/lead-agent';

// A goal run asks two questions; the person answers them, Ori says the manager can
// plan the next step, and the run they start is given both answers.
//
// Run it with ./scripts/e2e-goal-suggestions.sh --plan-next-run: an isolated server
// on the fixture model. No model is called.
const sandbox = process.env.ORI_GOAL_E2E_SANDBOX || '';
test.skip(
  !sandbox || process.env.ORI_GOAL_PHASE !== 'questions',
  'requires scripts/e2e-goal-suggestions.sh --plan-next-run'
);
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

const ORDER = 'How do you want the songs sorted?';
const LOOSE = 'Where should songs with no year go?';
const LIST = 'List every song and where it is';
const NEXT = 'Write the list of folders to make';
const OWN = 'Ask me about each one';

type Ticket = {
  id: string;
  title: string;
  state: string;
  version: number;
  display_number: string;
  question?: { choices: string[]; answer?: { text: string; own_words?: boolean } };
};
const stateFile = join(sandbox || '.', 'plan-next-run-state.json');
const desk = (): { id: string; slug: string } => JSON.parse(readFileSync(stateFile, 'utf8'));
const api = (path = '') => `/api/workspaces/${desk().id}${path}`;

async function ok(response: APIResponse) {
  const text = await response.text();
  expect(response.ok(), `${response.url()}: ${text}`).toBeTruthy();
  return text ? JSON.parse(text) : {};
}
const tickets = async (request: APIRequestContext) =>
  ok(await request.get(api('/tickets?archive=all')));
async function ticket(request: APIRequestContext, title: string): Promise<Ticket> {
  const found = (await tickets(request)).tickets.find((t: Ticket) => t.title === title);
  expect(found, title).toBeTruthy();
  return found;
}
const mission = async (request: APIRequestContext) => ok(await request.get(api('/mission')));

/** What the fixture model answers the next goal runs with. */
function answerGoalRunsWith(items: unknown) {
  writeFileSync(
    join(sandbox, 'mission-response.txt'),
    typeof items === 'string' ? items : JSON.stringify({ items })
  );
}
const task = (title: string, choices?: string[]) => ({
  kind: 'task',
  title,
  why: `Why: ${title}`,
  evidence: 'The folder list',
  priority: 'high',
  ...(choices ? { choices } : {})
});
const firstAnswer = [
  task(ORDER, ['By year', 'By artist']),
  task(LOOSE, [
    'In a folder called Undated',
    'Next to the newest songs',
    'Leave them where they are for now',
    'With the artist they belong to'
  ]),
  task(LIST)
];

async function waitForRuns(request: APIRequestContext, count: number) {
  await expect
    .poll(
      async () => {
        const state = await mission(request);
        return state.run_in_flight ? -1 : (state.mission_runs || []).length;
      },
      { timeout: 60_000 }
    )
    .toBe(count);
}

const detailOf = (page: Page) => page.locator('#hubTicketDetailBody');
const buttons = (detail: Locator) => detail.locator('.ticket-detail-actions button');
const choices = (detail: Locator) => detail.locator('.ticket-choice');

async function openTicket(page: Page, id: string) {
  await page.goto(`/workspaces/${desk().slug}?ticket=${id}`);
  await expect(buttons(detailOf(page)).first()).toBeVisible();
  return detailOf(page);
}

async function shoot(page: Page, name: string, target: Locator) {
  mkdirSync(join(sandbox, 'shots'), { recursive: true });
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
    // A page still loading may redraw the card under the scroll.
    await expect(() => target.scrollIntoViewIfNeeded({ timeout: 1000 })).toPass();
    expect(
      await target.evaluate(element => element.scrollWidth <= element.clientWidth + 1),
      `${name} ${width} ${theme} overflows`
    ).toBe(true);
    await page.screenshot({
      path: join(sandbox, 'shots', `${name}-${width}-${theme}.png`),
      animations: 'disabled'
    });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

test.beforeEach(async ({ page, request }) => {
  await request.post('/api/onboarding/skip');
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('a goal run asks two questions beside an ordinary suggestion', async ({ request }) => {
  const fixture = { provider: 'ollama', model: 'fixture-model:latest' };
  await ok(await request.post('/api/settings/system-model', { data: fixture }));
  await ensureLeadAgent(request, fixture);
  answerGoalRunsWith(firstAnswer);
  const made = await ok(
    await request.post('/api/workspaces', {
      data: { name: 'Question Desk', entry_agent_name: LEAD_AGENT }
    })
  );
  writeFileSync(stateFile, JSON.stringify({ id: made.folder.id, slug: made.folder.folder_slug }));
  await ok(await request.put(api('/mission'), { data: { mission: 'Tidy my songs' } }));
  await waitForRuns(request, 1);
  const list = await tickets(request);
  expect(list.tickets).toHaveLength(3);
  expect(list.waiting_suggestions).toBe(3);
  expect((await ticket(request, LOOSE)).question?.choices).toHaveLength(4);
  expect((await ticket(request, LIST)).question).toBeUndefined();
});

test('a question shows its answers, and no agent can be started on it', async ({
  page,
  request
}) => {
  const question = await ticket(request, LOOSE);
  const detail = await openTicket(page, question.id);
  await expect(choices(detail)).toHaveText(firstAnswer[1].choices as string[]);
  await expect(detail.getByLabel('Or answer in your own words')).toBeVisible();
  await expect(buttons(detail)).toHaveText(['Cancel', 'Delete']);
  await expect(detail).toContainText('Changes lists only. Nothing on disk moves.');
  await shoot(page, 'question', detail);

  const start = await request.post(api(`/tickets/${question.id}/start`), {
    data: { assignee: LEAD_AGENT }
  });
  expect(start.status()).toBe(400);
  expect(await start.text()).toContain('No agent answers a question');

  // The ordinary suggestion is as it was, and the question's door refuses it.
  const plain = await ticket(request, LIST);
  const refused = await request.post(api(`/tickets/${plain.id}/answer`), { data: { choice: 0 } });
  expect(refused.status()).toBe(409);
  await openTicket(page, plain.id);
  await expect(buttons(detail)).toContainText(['Start this', 'Promote to Ready']);
  await expect(choices(detail)).toHaveCount(0);
});

test('one press answers, and Reopen asks again', async ({ page, request }) => {
  const question = await ticket(request, ORDER);
  const detail = await openTicket(page, question.id);
  await choices(detail).first().focus();
  await page.keyboard.press('Tab');
  await expect(choices(detail).nth(1)).toBeFocused();
  await page.keyboard.press('Tab');
  const line = detail.locator('[data-own-answer]');
  await expect(line).toBeFocused();
  await choices(detail).filter({ hasText: 'By artist' }).click();
  await expect(detail.locator('.ticket-detail-answer')).toHaveText(
    'Done. You answered “By artist”.'
  );
  await expect(choices(detail)).toHaveCount(0);
  await expect(detail.locator('.ticket-detail-history li').last()).toContainText('user · ');
  await expect(detail.locator('.ticket-detail-history')).toContainText('You answered “By artist”.');
  await expect(page.locator('#hubTicketsLiveRegion')).toContainText('You answered “By artist”.');
  await expect(buttons(detail).first()).toBeFocused();
  expect((await tickets(request)).waiting_suggestions).toBe(2);
  await shoot(page, 'answered', detail);

  await detail.getByRole('button', { name: 'Reopen' }).click();
  await expect(choices(detail)).toHaveText(['By year', 'By artist']);
  await expect(detail.locator('.ticket-detail-answer')).toHaveCount(0);
  await detail.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(detail.locator('.ticket-detail-answer')).toHaveText(
    'Cancelled. No answer was given. Reopen it to answer.'
  );
  await detail.getByRole('button', { name: 'Reopen' }).click();
  await expect(choices(detail)).toHaveCount(2);
});

const SAYS = 'The manager can plan the next step.';
const overLine = (page: Page) => page.locator('#hubTicketsPlanNext [data-plan-next-line]');
const overReport = (page: Page) => page.locator('#hubTicketsPlanNext [data-plan-next-report]');
const cardLine = (page: Page) =>
  page.locator('#workspace-command-mission-extras .goal-plan-next:visible');
const openTickets = (page: Page) => page.goto(`/workspaces/${desk().slug}?tickets=backlog`);
async function openOverview(page: Page) {
  await page.goto(`/workspaces/${desk().slug}`);
  await page.locator('[data-cmd-view-mode="details"]').click();
}
const startRun = async (request: APIRequestContext) =>
  ok(await request.post(api('/mission/trigger')));
/** Every goal run's prompt so far, oldest first. */
const prompts = (): string[] =>
  readFileSync(join(sandbox, 'fixture-requests.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
    .filter(entry => entry.kind === 'mission')
    .map(entry => entry.messages.map((m: { content?: string }) => m.content || '').join('\n'));

test('while a question is open no line shows, and asking again adds nothing', async ({
  page,
  request
}) => {
  const order = await ticket(request, ORDER);
  await ok(await request.post(api(`/tickets/${order.id}/answer`), { data: { choice: 0 } }));
  const list = await tickets(request);
  expect(list.answers_to_plan).toBe(0);
  await openTickets(page);
  await expect(page.locator('#hubTicketsList .ticket-card').first()).toBeVisible();
  await expect(overLine(page)).toBeHidden();

  // The answered question reaches this run even with the other one open.
  await startRun(request);
  await waitForRuns(request, 2);
  expect((await tickets(request)).tickets).toHaveLength(3);
  const run = (await mission(request)).mission_runs[0];
  expect(run.answers).toHaveLength(1);
  const prompt = prompts().pop() as string;
  expect(prompt).toContain('Questions still waiting for the user');

  // Asked and answered afresh, so that both answers wait for one run below.
  await ok(
    await request.post(api(`/tickets/${order.id}/transition`), {
      data: { to: 'ready' }
    })
  );
  await ok(await request.post(api(`/tickets/${order.id}/answer`), { data: { choice: 1 } }));
});

test('the last answer brings the line, on the Goal card and above the tickets', async ({
  page,
  request
}) => {
  const loose = await ticket(request, LOOSE);
  const detail = await openTicket(page, loose.id);
  await detail.locator('[data-own-answer]').fill(OWN);
  // Saving an edit redraws the detail, and keeps what was typed.
  await detail.locator('summary', { hasText: /^Edit$/ }).click();
  await detail.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(detail.getByRole('button', { name: 'Save', exact: true })).toBeHidden();
  await expect(detail.locator('[data-own-answer]')).toHaveValue(OWN);
  await detail.locator('[data-own-answer]').focus();
  await page.keyboard.press('Enter');
  await expect(detail.locator('.ticket-detail-answer')).toContainText(OWN);
  await expect(overLine(page)).toContainText(`Both questions are answered. ${SAYS}`);
  await expect(page.locator('#workspaceGoalPlanNextLive')).toContainText(SAYS);
  expect((await tickets(request)).waiting_suggestions).toBe(1);

  await openTickets(page);
  await expect(overLine(page)).toBeVisible();
  await shoot(page, 'line-list', page.locator('#hubTicketsPlanNext'));
  await page.locator('#hubTicketsViewBoard').click();
  await expect(overLine(page)).toBeVisible();
  await shoot(page, 'line-board', page.locator('#hubTicketsPlanNext'));
  await page.locator('#hubTicketsSearch').fill('nothing is called this');
  await expect(page.locator('#hubTicketsBoard .ticket-board-card')).toHaveCount(0);
  await expect(overLine(page)).toBeVisible();

  await openOverview(page);
  await expect(cardLine(page)).toContainText(SAYS);
  await expect(cardLine(page).getByRole('button', { name: 'Run now' })).toBeVisible();
  await shoot(page, 'line-card', cardLine(page));
});

test('a run that fails leaves the answers waiting, and the card says so again', async ({
  page,
  request
}) => {
  answerGoalRunsWith('this is not an answer');
  await openOverview(page);
  await cardLine(page).getByRole('button', { name: 'Run now' }).focus();
  await page.keyboard.press('Enter');
  await expect(cardLine(page)).toHaveCount(0);
  await expect(page.locator('#workspace-command-mission-action-status')).toBeFocused();
  await waitForRuns(request, 3);
  await expect(page.locator('#workspace-command-mission-action-status')).toContainText(
    'Run failed'
  );
  await expect(cardLine(page)).toContainText(SAYS);
});

test('Run now above the tickets gives one run both answers', async ({ page, context, request }) => {
  answerGoalRunsWith([task(NEXT)]);
  const other = await context.newPage();
  await installLocalCdn(other);
  await openTickets(other);
  await expect(overLine(other)).toBeVisible();
  await openTickets(page);
  await overLine(page).getByRole('button', { name: 'Run now' }).click();
  await expect(overLine(page)).toBeHidden({ timeout: 1000 });
  await expect(overReport(page)).toContainText('looking', { ignoreCase: true });
  await expect(overLine(other), 'the other tab hears of the run').toBeHidden({ timeout: 2500 });

  await expect(page.locator('#hubTicketsList .ticket-card').filter({ hasText: NEXT })).toBeVisible({
    timeout: 30_000
  });
  await expect(overReport(page)).toContainText('1 ticket suggested');
  await expect(overLine(page)).toBeHidden();
  await shoot(page, 'run-reported', page.locator('#hubTicketsPlanNext'));
  await other.close();

  const prompt = prompts().pop() as string;
  for (const part of [ORDER, 'By artist', LOOSE, OWN, 'answered in their own words'])
    expect(prompt).toContain(part);
  const given = (await mission(request)).mission_runs[0].answers;
  expect(given.map((a: { answer: string }) => a.answer)).toEqual(['By artist', OWN]);

  await page.reload();
  await expect(page.locator('#hubTicketsList .ticket-card').first()).toBeVisible();
  await expect(overLine(page)).toBeHidden();
  await openOverview(page);
  await page.evaluate(() => (window as any).workspaceMission.cardAction('show-run-history'));
  const history = page.locator('.workspace-mission-run-answers').first();
  await expect(history).toBeVisible();
  await history.locator('summary').click();
  await expect(history).toContainText(OWN);
  await shoot(page, 'run-history', history);
});

test("the Map's goal window and a Base's page show the line and start the run", async ({
  page,
  request
}) => {
  const headers = { 'X-Requested-With': 'XMLHttpRequest' };
  const post = async (url: string, data: object = {}) =>
    ok(await request.post(url, { headers, data }));
  await post('/api/plugins/install', {
    source: resolve('internal/plugin/testdata/writing-base'),
    confirm: true
  });
  await post('/api/plugins/writing-base/enable');
  const templates = '/api/workspaces/group-templates';
  const kind = (await ok(await request.get(templates))).group_templates.find(
    (item: { provider?: { plugin_id: string } }) => item.provider?.plugin_id === 'writing-base'
  );
  const input = {
    group_template_id: kind.id,
    revision: kind.revision,
    name: kind.proposed_group_name
  };
  const { group_template_review: review } = await post(`${templates}/review`, input);
  const { group_template: made } = await post(`${templates}/commit`, {
    ...input,
    group_review_token: review.review_token,
    idempotency_key: 'plan-next-run-base'
  });
  const base = `/api/workspaces/${made.home_workspace_id}`;
  await post(`${base}/agents`, { agent_name: LEAD_AGENT });
  const state = async () => ok(await request.get(`${base}/mission`));
  const settled = (count: number) =>
    expect
      .poll(
        async () => {
          const now = await state();
          return now.run_in_flight ? -1 : now.mission_runs.length;
        },
        { timeout: 60_000 }
      )
      .toBe(count);

  answerGoalRunsWith([task(ORDER, ['By year', 'By artist'])]);
  await ok(await request.put(`${base}/mission`, { data: { mission: 'Tidy my drafts' } }));
  await settled(1);
  answerGoalRunsWith([]);
  const [asked] = (await ok(await request.get(`${base}/tickets`))).tickets;
  await post(`${base}/tickets/${asked.id}/answer`, { choice: 0 });

  const { folders } = await ok(await request.get('/api/workspaces'));
  const { folder_slug: slug } = folders.find(
    (item: { id: string }) => item.id === made.home_workspace_id
  );
  await page.goto(`/workspaces/${slug}?mode=details`);
  const line = page.locator('.ws-cmd-overview.home-experience .goal-plan-next');
  await expect(line).toContainText(`One question is answered. ${SAYS}`);
  await shoot(page, 'line-base', line);

  // No button on the Map opens its goal window today, so it is opened from code.
  await page.locator('[data-cmd-view-mode="map"]').click();
  await page.evaluate(() => {
    const view = (window as any).workspaceCommand;
    view.activeMapWindow = 'objective';
    view.render();
  });
  const windowLine = page.locator('.ws-cmd-map-window .goal-plan-next');
  await expect(windowLine).toContainText(SAYS);
  await shoot(page, 'line-map', windowLine);
  await windowLine.getByRole('button', { name: 'Run now' }).click();
  await expect(windowLine).toHaveCount(0);
  await settled(2);
  expect((await state()).mission_runs[0].answers).toHaveLength(1);
  await expect(windowLine).toHaveCount(0);
});

test('an answer given while a run looks waits for the run after it', async ({ page, request }) => {
  const WHILE = 'Keep the old folders?';
  answerGoalRunsWith([task(WHILE, ['Keep them', 'Bin them'])]);
  await startRun(request);
  await waitForRuns(request, 5);
  answerGoalRunsWith([]);
  const asked = await ticket(request, WHILE);
  await startRun(request);
  await ok(await request.post(api(`/tickets/${asked.id}/answer`), { data: { choice: 0 } }));
  await openTickets(page);
  await expect(overLine(page)).toBeHidden();
  await waitForRuns(request, 6);
  await expect(overLine(page)).toContainText(`One question is answered. ${SAYS}`);
  expect((await mission(request)).mission_runs[0].answers).toBeUndefined();

  await ok(await request.delete(api(`/tickets/${asked.id}`)));
  await expect(overLine(page), 'its question was deleted').toBeHidden();
});
