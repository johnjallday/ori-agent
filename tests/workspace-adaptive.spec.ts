import { expect, test, type Locator } from '@playwright/test';
import { prepareWorkspaceDemo } from './helpers/workspace-activation';
import { watchDesignModel } from './helpers/workspace-design-model';
import { recordsOnOverview } from './helpers/workspace-design-records';

test.skip(process.env.ORI_ADAPTIVE_DEMO !== '1', 'Fresh disposable demo only');

test('private preferences follow the evidence, not the workspace name', async ({
  page,
  request,
  baseURL
}, info) => {
  test.setTimeout(240000);
  page.setDefaultTimeout(12000);
  if (!/^http:\/\/(localhost|127\.0\.0\.1):(?!8765)\d+$/.test(baseURL!))
    throw Error('Use a fresh loopback demo');
  const model = 'ori-discovery-test';
  const wire = await watchDesignModel(model, 'PRIVATE-LIME', true);
  const { app, pane, press, expand } = recordsOnOverview(page);
  const button = (name: string) => page.getByRole('button', { name, exact: true }).last();
  const card = page.locator('.workspace-design').last();
  const privateText = /PRIVATE-LIME|Shopping|CloudMusic|unusual this month|spending preferences/i;
  const leaks: string[] = [];
  page.on('request', r => {
    if (!r.url().endsWith('/api/workspace-surface') && privateText.test(r.url() + r.postData()))
      leaks.push(r.method());
  });
  const snap = async (name: string, target: Locator) => {
    await expect(page.locator('body')).not.toContainText(privateText);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
      privateText
    );
    expect(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await target.screenshot({ path: info.outputPath(`${name}.png`), animations: 'disabled' });
  };
  const create = async (name: string) => {
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto('/?view=map');
    await button('New Workspace').click();
    const modal = page.locator('#nameWorkspaceModal');
    await modal.locator('#newWorkspaceName').fill(name);
    await modal.getByRole('button', { name: 'Create with manager' }).click();
    await expect(page).toHaveURL(/\/workspaces\//, { timeout: 18000 });
    if (process.env.ORI_CAPABILITIES_MOBILE === '1') {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: 'dark' });
    }
    await button('Continue designing this workspace').click();
  };
  const file = pane.locator('.file-import').first();
  const upload = async (index: number, month: string, charges: string[]) => {
    const name = index === 1 ? 'PRIVATE-LIME' : 'Red';
    await expand('Sources & privacy');
    await file.getByLabel('Import into account').selectOption({ index });
    const csv = [
      'Account,Period,Balance,Minimum,Due date,Reference,Merchant,Date,Amount,Status',
      ...charges.map(
        line =>
          `${name},2030-${month},120,20,2030-${month}-28,${line.replace('@', `2030-${month}-12`)},posted`
      )
    ].join('\n');
    await file
      .getByLabel('Choose a local file')
      .setInputFiles({ name: 'fiction.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    for (const label of ['Read for review', 'Review values']) await press(label, file);
    await file.getByLabel('Select all').check();
    await press('Check selected information', file);
    await press('Import selected', file);
    await expect(app.locator('#notice')).toHaveText('');
  };
  const charge = (ref: string) => pane.locator(`details[data-ref="${ref}"]`);
  const teach = async (ref: string, field: string, value: string, scope = 'account') => {
    const entry = charge(ref);
    await expand(ref + ' ·', entry);
    await expand('Teach a preference', entry);
    await entry.getByLabel('Preference type').selectOption(field);
    await expect(entry.getByLabel('Match scope')).toHaveValue('account');
    await entry.getByLabel('Match scope').selectOption(scope);
    if (scope !== 'once') await entry.getByLabel('Behavior').selectOption('apply');
    if (field === 'recurring') await entry.getByLabel('Preferred value').selectOption(value);
    else await entry.getByLabel('Preferred value').fill(value);
    await snap('teach-' + ref, entry);
    await press('Save preference', entry);
    await expect(app.locator('#notice')).toHaveText('');
  };
  const prefs = pane.locator('#private-preferences');
  try {
    await prepareWorkspaceDemo(page, request, model);
    await page.clock.setFixedTime(new Date(2030, 4, 16, 12));
    await create('Personal Finance');
    await card.getByLabel('Credit cards', { exact: true }).check();
    await card.getByLabel('Credit cards count').fill('2');
    await button('Continue').click();
    await card.getByLabel('Monthly statement review').check();
    await button('Continue').click();
    await button('Build it').click();
    for (const name of ['PRIVATE-LIME', 'Red']) {
      await press('Configure credit card');
      await app.getByLabel('Account nickname').fill(name);
      await press('Save account');
    }
    await upload(1, '04', ['a1,Amazon,@,20.00', 'c1,CloudMusic,@,9.00']);
    await teach('a1', 'category', 'Shopping');
    await upload(1, '05', ['a2,Amazon,@,22.00', 'c2,CloudMusic,@,12.00']);
    const flags = [
      'a3,Amazon,@,22.00',
      'f1,Late fee,@,4.00',
      'i1,Interest charge,@,1.00',
      'd1,Corner Cafe,@,6.00',
      'd2,Corner Cafe,@,6.00'
    ];
    await upload(2, '05', flags);
    await expect(charge('a2')).toContainText('Shopping');
    await expect(charge('a3')).not.toContainText('Shopping');
    await teach('a1', 'category', 'Gifts', 'once');
    await expect(charge('a1')).toContainText('Gifts');
    await expect(charge('a2')).toContainText('Shopping');
    const rule = prefs.locator('details').filter({ hasText: 'PRIVATE-LIME' }).first();
    const edit = async (label: string, value = '') => {
      await expand('Private preferences');
      await rule.locator('summary').click();
      if (value) await rule.getByLabel('Preferred value').fill(value);
      await snap(label, prefs);
      await press(label, rule);
    };
    await edit('Update preference', 'Household');
    await expect(charge('a2')).toContainText('Household');
    await edit('Pause preference');
    await expect(charge('a2')).not.toContainText('Household');
    await edit('Resume preference');
    await edit('Forget preference');
    await expect(charge('a1')).toContainText('Gifts');
    await expect(charge('a2')).toContainText('Original: Amazon');
    await expect(charge('a2')).not.toContainText('Household');
    const activity = pane.locator('#activity-review');
    const signal = (kind: string) =>
      activity.locator(':scope > details[data-finding]').filter({ hasText: kind }).first();
    await expand('Activity review');
    for (const kind of ['Interest', 'Fee', 'Possible duplicate'])
      await signal(kind).locator('summary').click();
    await expect(activity).toContainText('Insufficient history');
    await snap('fee', signal('Fee'));
    await snap('interest', signal('Interest'));
    await snap('duplicate', signal('Possible duplicate'));
    await press('Dismiss finding', signal('Fee'));
    await upload(2, '05', flags);
    await expand('Activity review');
    await expect(signal('Fee')).toHaveCount(0);
    await expand('Previous decisions', activity);
    await expect(activity).toContainText('dismissed');
    await snap('replay', activity);
    await signal('Interest').locator('summary').click();
    await press('Acknowledge', signal('Interest'));
    await upload(2, '05', ['f1,Late fee,@,7.00']);
    await expand('Activity review');
    await expect(signal('Interest')).toHaveCount(0);
    await signal('Fee').locator('summary').click();
    await expect(signal('Fee')).toContainText('conflicting alternatives: 1');
    await snap('changed', signal('Fee'));
    expect(leaks).toEqual([]);
    expect(wire.observed.leaked).toBe(false);
  } finally {
    wire.close();
  }
});
