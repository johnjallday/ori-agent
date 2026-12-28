import { expect, test } from '@playwright/test';
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_MEMORY_DEMO;
test.skip(!sandbox, 'Requires a fresh isolated wt demo');
test.describe.configure({ retries: 0, timeout: 100000 });

test('My Memory uses the same approved facts on the bookshelf and Profile', async ({
  page, request, baseURL
}) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = await realpath(sandbox!);
  expect(root).toMatch(/\/ori-demo\.[^/]+$/);
  expect((await readFile(join(root, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    'worktree=' + (await realpath('.'))
  );
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(root);
  page.setDefaultTimeout(10000);
  await installLocalCdn(page);
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  const clipboard = () => page.evaluate(()=> navigator.clipboard.readText());
  const path = await freshGuidedHQ(request);
  expect((await request.post('/api/personal-hq/first-visit-state',{data:{state:'done'}})).ok()).toBeTruthy();
  const capture = (name: string) => page.screenshot({path:'tasks/evidence-my-memory/'+name+'.png',animations:'disabled'});
  const facts = page.locator('#reviewedKnowledgeFacts');
  const memory = page.locator('#personalHQKnowledge');
  const button = (name: string) => page.getByRole('button', {name, exact:true});
  const trip = 'I am going to Lisbon in May.';
  const train = 'I prefer trains to flights.';
  const routine = 'I bake bread on Fridays.';
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(path);
  await page.locator('[data-office-action="memory"]').first().click();
  await capture('bookshelf');
  await page.locator('[data-office-action="my-memory"]').press('Enter');
  await expect(facts).toContainText('No approved facts');
  await capture('empty');
  await memory.locator('summary').click();
  for (const text of [trip,train,'Friday routine']) {
    await page.locator('#personalHQFactText').fill(text);
    await button('Save this fact').click();
    await expect(facts).toContainText(text);
  }
  await capture('saved');
  const flow = page.locator('.memory-flow');
  const act = (name: string) => flow.getByRole('button',{name,exact:true});
  const selectTravel = async () => {
    await expect(flow.getByRole('checkbox')).toHaveCount(3);
    await expect(flow.locator(':checked')).toHaveCount(0);
    await expect(act('Preview text')).toBeDisabled();
    await flow.getByLabel(trip).check();
    await flow.getByLabel(train).check();
  };
  await page.locator('#personalHQKnowledgeStatus button').click();
  await selectTravel();
  await capture('selection');
  const before = await clipboard();
  await act('Preview text').click();
  await expect(flow.locator('pre')).toContainText(train);
  await act('Cancel').click();
  expect(await clipboard()).toBe(before);
  const friday = facts.locator('article').filter({hasText:'Friday routine'});
  await friday.getByText('Edit',{exact:true}).click();
  await friday.locator('textarea').fill(routine);
  await button('Save exact wording').click();
  await expect(facts).toContainText(routine);
  await memory.locator('summary').click();
  await expect(facts.getByText('From you')).toHaveCount(3);
  await capture('shelf-facts');
  await page.keyboard.press('Escape');
  await expect(page.locator('#memoryShelf')).toBeHidden();
  await page.getByRole('link',{name:/Assistant memory in Profile/}).click();
  await expect(facts.locator('article')).toHaveCount(3);
  for (const text of [trip,train,routine]) await expect(facts).toContainText(text);
  await memory.scrollIntoViewIfNeeded();
  await capture('profile');
  await page.locator('#exportMemory').click();
  await selectTravel();
  await act('Preview text').click();
  const expected = '- '+trip+'\n- '+train;
  await expect(flow.locator('pre')).toHaveText(expected);
  await capture('copy-preview');
  await page.evaluate(() => {
    const target = navigator.clipboard;
    const write = target.writeText.bind(target);
    target.writeText = () => {
      target.writeText = write;
      return Promise.reject(new Error('clipboard denied'));
    };
  });
  await act('Copy text').click();
  await expect(act('Retry copy')).toBeVisible();
  expect(await clipboard()).toBe(before);
  await capture('copy-denied');
  await act('Retry copy').click();
  await expect(flow).toContainText('Copied to clipboard');
  expect(await clipboard()).toBe(expected);
  await capture('copied');
  await act('Done').click();
  expect(errors).toEqual([]);
});
