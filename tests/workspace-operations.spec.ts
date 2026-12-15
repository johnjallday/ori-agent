import { expect, test } from '@playwright/test';
import { prepareWorkspaceDemo } from './helpers/workspace-activation';
import { watchDesignModel } from './helpers/workspace-design-model';
import { recordsOnOverview } from './helpers/workspace-design-records';

test.skip(process.env.ORI_DESIGN_DEMO !== '1', 'Requires a fresh isolated demo');
test.use({ hasTouch: true });

test('ask privately on Overview without submitting a chat turn', async ({
  page,
  request,
  baseURL
}, info) => {
  test.setTimeout(240000);
  page.setDefaultTimeout(12000);
  if (!/^http:\/\/(localhost|127\.0\.0\.1):(?!8765)\d+$/.test(baseURL!))
    throw Error('Use a fresh loopback demo');
  const marker = 'PRIVATE-HEATHER';
  const model = 'ori-discovery-test';
  const wire = await watchDesignModel(model, marker, true);
  const mobile = process.env.ORI_CAPABILITIES_MOBILE === '1';
  const { app, pane } = recordsOnOverview(page);
  const answer = pane.locator('.record-answer');
  const card = page.locator('.workspace-design').last();
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  const leaks: string[] = [];
  page.on('request', r => {
    if (!r.url().endsWith('/api/workspace-surface') && (r.url() + r.postData()).includes(marker))
      leaks.push(r.method());
  });
  const snap = async (name: string) => {
    await expect(page.locator('body')).not.toContainText(marker);
    if (await pane.count())
      expect(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1), name).toBe(true);
    await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
  };
  const create = async (name: string) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?view=map');
    await button('New Workspace').click();
    const modal = page.locator('#nameWorkspaceModal');
    await modal.locator('#newWorkspaceName').fill(name);
    await modal.getByRole('button', { name: 'Create with manager' }).click();
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: mobile ? 'dark' : 'light' });
    await page.evaluate(
      mode => document.documentElement.setAttribute('data-bs-theme', mode),
      mobile ? 'dark' : 'light'
    );
    await button('Continue designing this workspace').click();
  };
  const apply = async () => {
    await button('Build it').click();
    await expect(app.getByLabel('Ask about these records')).toBeVisible();
    await expect(button('Close personal assistant')).toBeHidden();
  };
  const say = async (text: string) => {
    const input = page.locator('#personalAssistantInput');
    if (!(await input.isVisible())) await page.locator('#personalAssistantLauncher').click();
    await input.fill(marker);
    expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(marker);
    await input.fill(text);
    await page.locator('#personalAssistantForm [type="submit"]').click();
    await expect(input).toHaveValue('');
  };
  try {
    await prepareWorkspaceDemo(page, request, model);
    await create('Personal Finance');
    await card.getByLabel('Credit cards', { exact: true }).check();
    await card.getByLabel('Credit cards count').fill('4');
    await button('Continue').click();
    await card.getByLabel('Monthly statement review').check();
    await button('Continue').click();
    await apply();
    await say(`Pay off my credit card ${marker}`);
    await expect(answer).toContainText('Nothing changed');
    await snap('refusal');
    await say(`The blue one ${marker}`);
    await button('Ask privately').click();
    await expect(answer).toContainText('Which records');
    await snap('clarify');
    const { vaults } = await (await request.get('/api/vault/vaults')).json();
    expect((await request.post(`/api/vault/lock?vault_id=${vaults[0].id}`)).ok()).toBeTruthy();
    await expect(page.locator('iframe.workspace-records')).toHaveCount(0, { timeout: 9000 });
    await say(`Show my spending chart ${marker}`);
    await expect(page.locator('#personalAssistantPanelStatus')).toContainText('Nothing sent');
    await snap('locked');
    expect(leaks).toEqual([]);
    expect(wire.observed).toMatchObject({ unexpected: false, leaked: false, calls: 0 });
  } finally {
    wire.close();
  }
});
