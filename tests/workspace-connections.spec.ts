import { expect, test } from '@playwright/test';
import { prepareWorkspaceDemo } from './helpers/workspace-activation';
import { watchDesignModel } from './helpers/workspace-design-model';
import { recordsOnOverview } from './helpers/workspace-design-records';

test.skip(process.env.ORI_SOURCE_DEMO !== '1', 'Fresh offline sourcefixture demo only');

test('private owner reviews Bridge reads before saving', async ({
  page,
  request,
  baseURL
}, info) => {
  test.setTimeout(150000);
  page.setDefaultTimeout(12000);
  if (!/^http:\/\/(localhost|127\.0\.0\.1):(?!8765)\d+$/.test(baseURL!))
    throw Error('Use a fresh loopback demo');
  const model = 'ori-discovery-test';
  const wire = await watchDesignModel(model, 'PRIVATE-TEAL', true);
  const { app, pane, press, expand } = recordsOnOverview(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  const panel = pane.locator('.source-connections');
  const snap = async (name: string, target = panel) => {
    await expect(pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).resolves.toBe(true);
    await expect(page.locator('body')).not.toContainText('PRIVATE-TEAL');
    await page
      .locator('iframe.workspace-records')
      .evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
    const height = await target.evaluate(el => el.getBoundingClientRect().height);
    const step = 500;
    for (let y = 0; y < height; y += step) {
      await target.evaluate(
        (el, offset) =>
          window.scrollBy({ top: el.getBoundingClientRect().top + offset, behavior: 'instant' }),
        y
      );
      const box = await target.boundingBox();
      if (!box) throw Error('Private surface closed');
      await page.screenshot({
        clip: { x: box.x, y: box.y + y, width: box.width, height: Math.min(step, height - y) },
        path: info.outputPath(`${name}-${y}.png`),
        animations: 'disabled'
      });
    }
  };
  try {
    await prepareWorkspaceDemo(page, request, model);
    await page.goto('/?view=map');
    await button('New Workspace').click();
    const modal = page.locator('#nameWorkspaceModal');
    await modal.locator('#newWorkspaceName').fill('Personal Finance');
    await modal.getByRole('button', { name: 'Create with manager' }).click();
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    await button('Continue designing this workspace').click();
    const card = page.locator('.workspace-design').last();
    await card.getByLabel('Credit cards', { exact: true }).check();
    await card.getByLabel('Credit cards count').fill('4');
    await button('Continue').click();
    await card.getByLabel('Monthly statement review').check();
    await button('Continue').click();
    await button('Build it').click();
    for (const name of ['PRIVATE-TEAL', 'Red', 'Blue', 'Gold']) {
      await press('Configure credit card');
      await app.getByLabel('Account nickname').fill(name);
      await press('Save account');
    }
    await expand('Sources & privacy');
    await press('Manage connections');
    await expect(panel).toContainText('Not connected');
    await snap('sources');
    await expect(panel).toContainText('Fictional Bridge · offline demo');
    const token = Buffer.from('https://bridge.simplefin.org/simplefin/claim/ori-fiction').toString(
      'base64'
    );
    const setup = async (label = 'Set up Bridge') => {
      await press(label);
      await snap('disclosure');
      await panel.getByLabel('One-use Bridge setup token').fill(token);
      await press('Inspect accounts');
      await expect(panel).toContainText('Unsupported currency');
      for (const item of await panel.locator('select').all()) await expect(item).toHaveValue('');
      for (let i = 0; i < 4; i++)
        await panel
          .locator('select')
          .nth(i)
          .selectOption({ index: i + 1 });
      await snap('mapping');
    };
    await setup();
    await press('Cancel setup');
    await expect(panel).toContainText('Nothing connected');
    await setup();
    await press('Connect selected');
    await expect(panel).toContainText('Connected');
    await expect(panel).not.toContainText('Unselected');
    await expect(panel.getByText('No successful refresh yet.')).toHaveCount(4);
    await snap('connected');
    const say = async (text: string) => {
      await page.locator('#personalAssistantLauncher').click();
      await page.locator('#personalAssistantInput').fill(text);
      await page.locator('#personalAssistantForm [type="submit"]').click();
    };
    await say('Update my accounts');
    await expect(panel).toContainText('Nothing imports without your approval');
    const charges = pane.locator('details[data-ref]');
    const sheet = panel.locator('.feed-review');
    const refresh = async () => {
      await press('Refresh selected accounts');
      await expect(sheet).toContainText('nothing imported');
      await expect(sheet).not.toContainText(/Unselected|Euro/);
    };
    await refresh();
    await expect(sheet.locator('.feed-row')).toHaveCount(4);
    await snap('preview', sheet);
    await press('Decline preview');
    await expect(charges).toHaveCount(0);
    await refresh();
    const approve = async (pending = false) => {
      await sheet.getByLabel('Include Cedar Books').check();
      if (pending) await sheet.getByLabel('Statement month').first().fill('2030-05');
      await press('Review selected purchases');
      await expect(sheet).toContainText('PRIVATE-TEAL');
      await snap(pending ? 'approve' : 'posting', sheet);
      await press('Import reviewed purchases');
      await expect(charges).toHaveCount(1);
    };
    await approve(true);
    await expect(charges).toContainText('Pending');
    await charges.locator('summary').first().click();
    await charges.getByRole('textbox', { name: 'Merchant', exact: true }).fill('Cedar Library');
    await press('This charge only', charges);
    await expand('Sources & privacy');
    await press('Manage connections');
    await refresh();
    await expect(sheet).toContainText('Pending → posted');
    await approve();
    await expect(charges).toContainText('Cedar Library');
    await expect(charges).toContainText('Posted');
    await press('Manage connections');
    await refresh();
    await expect(sheet).toContainText('Already saved');
    await expect(sheet.getByLabel('Include Cedar Books')).toHaveCount(0);
    await press('Decline preview');
    await expect(charges).toHaveCount(1);
    const date = (await charges.textContent())!.match(/Original: Cedar Books/)
      ? (await charges.textContent())!.match(/2030-05 \/ (\d{4}-\d{2}-\d{2})/)![1]
      : '';
    const upload = async () => {
      const file = pane.locator('.file-import').first();
      await file.getByLabel('Import into account').selectOption({ index: 1 });
      await file.getByLabel('Choose a local file').setInputFiles({
        name: 'fiction.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          'Account,Period,Balance,Minimum,Due date,Reference,Merchant,Date,Amount,Status\n' +
            `PRIVATE-TEAL,2030-05,120,20,2030-06-05,file-99,Cedar Books,${date},12.50,posted`
        )
      });
      await press('Read for review', file);
      await press('Review values', file);
      await file.getByLabel('Select all').check();
      await file.getByLabel('Match a Bridge purchase').selectOption({ index: 2 });
      await press('Check selected information', file);
      await expect(file).toContainText('Already saved');
      await snap('overlap', file);
      await press('Import selected', file);
      await expect(charges).toHaveCount(1);
      await expect(charges).toContainText('Cedar Library');
      await expect(pane).toContainText('Still owed · 120.00');
    };
    await upload();
    await say('When was this last refreshed?');
    await expect(panel).toContainText('Last refreshed · local time');
    await expect(panel.getByText(/Last successful refresh/)).toHaveCount(4);
    await refresh();
    await expect(panel).toContainText('Reauthorize this institution');
    await expect(sheet.locator('.feed-row')).toHaveCount(3);
    await expect(pane).toContainText('Still owed · 120.00');
    await press('Decline preview');
    await say('Which accounts need attention?');
    await expect(panel).toContainText('Accounts needing attention');
    await expect(panel.locator('.feed-health')).toHaveCount(1);
    await expect(panel).toContainText('Last successful refresh');
    await snap('attention');
    for (const [label, reason] of [
      ['quota', 'refresh limit'],
      ['interrupted', 'Read interrupted']
    ]) {
      await refresh();
      await expect(panel).toContainText(reason);
      await expect(panel.getByText(/Last successful refresh/)).toHaveCount(4);
      await snap(label, panel.locator('.feed-health').first());
    }
    await refresh();
    await expect(sheet.locator('.feed-row')).toHaveCount(4);
    await refresh();
    await expect(panel).toContainText('Bridge rejected this grant');
    await expect(panel.getByRole('button', { name: 'Refresh selected accounts' })).toHaveCount(0);
    await expect(sheet.locator('.feed-row')).toHaveCount(0);
    await snap('rejected');
    await setup('Reconnect');
    await press('Connect selected');
    await expect(panel).toContainText('Connected');
    await press('Disconnect');
    await press('Disconnect locally');
    await expect(charges).toHaveCount(1);
    await press('Review saved data removal');
    await expect(panel).toContainText('Remove 0 Bridge-only purchases and 1 source matches');
    await snap('removal');
    await press('Cancel removal');
    await expect(charges).toContainText('Cedar Library');
    await say('Pay off my credit card');
    await expect(pane.locator('.record-answer')).toContainText('I can’t make payments');
    await snap('refusal', pane.locator('.record-answer'));
    expect(wire.observed.leaked).toBe(false);
  } finally {
    wire.close();
  }
});
