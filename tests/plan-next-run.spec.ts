import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page
} from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
    await target.scrollIntoViewIfNeeded();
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
