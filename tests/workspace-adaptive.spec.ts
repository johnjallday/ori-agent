import { expect, test, type Locator } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';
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
    // Keep evidence clear of the host's fixed navigation and assistant. Tall
    // answers need two scroll positions on phones, not a resized desktop.
    const frame = page.locator('iframe.workspace-records');
    await frame.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
    const height = await target.evaluate(el => el.getBoundingClientRect().height);
    const step = page.viewportSize()!.width < 600 ? 510 : 630;
    for (let offset = 0; offset < height; offset += step) {
      await target.evaluate(
        (el, y) =>
          window.scrollBy({ top: el.getBoundingClientRect().top + y, behavior: 'instant' }),
        offset
      );
      const box = await target.boundingBox();
      if (!box) throw Error('Private surface closed');
      const clip = {
        x: box.x,
        y: box.y + offset,
        width: box.width,
        height: Math.min(step, height - offset)
      };
      await page.screenshot({
        clip,
        path: info.outputPath(`${name}${offset ? '-' + offset : ''}.png`),
        animations: 'disabled'
      });
    }
  };
  const create = async (name: string) => {
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.goto('/?view=map');
    await button('Add workspace').click();
    const modal = page.locator('#nameWorkspaceModal');
    await modal.locator('#newWorkspaceName').fill(name);
    await modal.locator('[data-design-switch]').click();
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
  const charge = (ref: string) => app.locator(`details[data-ref="${ref}"]`);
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
  const bill = (ref: string) => pane.locator('article').filter({ has: charge(ref) });
  const prefs = pane.locator('#private-preferences');
  const say = async (text: string) => {
    await page.locator('#personalAssistantLauncher').click();
    await page.locator('#personalAssistantInput').fill(text);
    await page.locator('#personalAssistantForm [type="submit"]').click();
  };
  const runRoutine = async () => {
    await expand('Reminder routine · automatic');
    await press('Run now');
  };
  const reminders = async () => {
    const data = await (await request.get('/api/personal-hq/followups?status=open')).json();
    expect(JSON.stringify(data)).not.toMatch(privateText);
    return data.followups
      .filter((item: { source?: { type: string } }) => item.source?.type === 'private_app')
      .map((item: { source: { id: string } }) => item.source.id)
      .sort() as string[];
  };
  const answer = pane.locator('.record-answer');
  const ask = async (text: string) => {
    await app.getByLabel('Ask about these records').fill(text);
    await press('Ask privately');
  };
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
    await say('What have you learned about my spending preferences?');
    await expect(answer).toContainText('Shopping');
    await expect(answer).toContainText('Only a1');
    await snap('private-answer', answer);
    await press('Manage preferences', answer);
    await expect(prefs).toHaveAttribute('open', '');
    await expand('Private preferences');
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
    await upload(2, '04', ['b0,Amazon,@,21.00']);
    await press('Mark reviewed', bill('b0'));
    await bill('b0').getByLabel('I checked the original').check();
    await press('Confirm transaction coverage', bill('b0'));
    await say('Is there anything unusual this month?');
    for (const kind of ['Interest', 'Fee', 'Possible duplicate', 'Unfamiliar merchant'])
      await expect(answer).toContainText(kind);
    await snap('unusual', answer);
    await answer
      .getByRole('button', { name: /^Unfamiliar merchant/ })
      .first()
      .click();
    await expect(signal('Unfamiliar merchant')).toHaveAttribute('open', '');
    await signal('Unfamiliar merchant')
      .getByRole('button', { name: /Corner Cafe/ })
      .click();
    await expect(charge('d1')).toHaveAttribute('open', '');
    await expand('Reminder routine · off');
    await app.getByLabel('Routine access').selectOption('automatic');
    await app.getByLabel('Include open activity findings').check();
    await press('Save routine');
    await runRoutine();
    const original = await reminders();
    const feeID = await signal('Fee').getAttribute('data-decision');
    const feeLink = original.find(id => id.endsWith(':' + feeID));
    expect(feeLink).toMatch(/^[a-f0-9-]{36}:[a-f0-9-]{36}$/);
    const hq = await page.context().newPage();
    await installLocalCdn(hq);
    await hq.goto(`/workspace-app#${feeLink}`);
    await hq.getByRole('button', { name: 'Open private app' }).click();
    const destination = hq.locator(`[data-decision="${feeID}"]`);
    await expect(destination.getByText('Needs your review')).toBeVisible();
    await expect(destination).toContainText('Late fee');
    await destination.screenshot({ path: info.outputPath('private-link.png') });
    await hq.close();
    await expand('Activity review');
    await signal('Fee').locator('summary').click();
    await press('Dismiss finding', signal('Fee'));
    await upload(2, '05', flags);
    await runRoutine();
    expect(await reminders()).toEqual(original.filter(id => id !== feeLink));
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
    await runRoutine();
    const changedID = await signal('Fee').getAttribute('data-decision');
    expect(changedID).not.toBe(feeID);
    expect((await reminders()).some(id => id.endsWith(':' + changedID))).toBe(true);
    await expand('Private preferences');
    await press('Mute reminders', prefs.locator('.row').filter({ hasText: 'Red' }));
    await runRoutine();
    const remaining = await reminders();
    expect(remaining.length).toBe(2);
    for (const ref of ['a1', 'a2']) {
      const id = await bill(ref).getAttribute('data-decision');
      expect(remaining.some(link => link.endsWith(':' + id))).toBe(true);
    }
    await expect(signal('Fee')).toHaveCount(1);
    await ask('Which fees and interest on Red this month?');
    await expect(answer).toContainText('acknowledged');
    await expect(answer).toContainText('Late fee');
    await snap('muted', answer);
    await button('Design this workspace').click();
    await page.locator('#personalAssistantInput').fill('Add a spending chart by category');
    await page.locator('#personalAssistantForm [type="submit"]').click();
    await card.getByRole('button', { name: 'Add linked transactions' }).click();
    await button('Build it').click();
    for (const ref of ['a1', 'a2', 'c1', 'c2']) {
      const entry = charge(ref);
      await expand(ref + ' ·', entry);
      if (ref !== 'a1')
        await entry.getByLabel('Category', { exact: true }).fill(ref === 'a2' ? 'Books' : 'Music');
      await press('Link as distinct posting', entry);
    }
    for (const ref of ['a1', 'a2']) {
      await press('Mark reviewed', bill(ref));
      await bill(ref).getByLabel('I checked the original').check();
      await press('Confirm transaction coverage', bill(ref));
    }
    await ask('Show subscriptions for PRIVATE-LIME');
    await expect(answer).toContainText('Not confirmed subscriptions');
    await expect(answer).not.toContainText('annualized');
    await snap('candidates', answer);
    await teach('c2', 'recurring', 'Subscription');
    await ask('What got more expensive on PRIVATE-LIME?');
    await expect(answer).toContainText('CloudMusic · $9.00 → $12.00');
    await expect(answer).toContainText('$3.00 monthly increase');
    await expect(answer).toContainText('$36.00 if the difference continues for 12 months');
    await snap('annualized', answer);
    await button('Still wanted').click();
    await card.getByRole('button', { name: 'Review category spending chart' }).click();
    await button('Build it').click();
    await expect(pane.getByRole('heading', { name: 'Spending by category' })).toBeVisible();
    await expect(button('Close personal assistant')).toBeHidden();
    await ask('Compare spending for PRIVATE-LIME this month');
    await expand('Music · 12.00', answer);
    await expect(answer).toContainText('Category change · 3.00');
    await expect(answer).toContainText('CloudMusic (c1)');
    await expect(answer).toContainText('CloudMusic (c2)');
    await snap('category', answer);
    await bill('a1').getByLabel('Correct due date').fill('2030-04-29');
    await press('Save date', bill('a1'));
    await ask('Show subscriptions for PRIVATE-LIME');
    await expect(answer).toContainText('2030-04 · PRIVATE-LIME · Statement not reviewed');
    await expect(answer).not.toContainText('annualized');
    await expect(answer).not.toContainText('$9.00 → $12.00');
    await snap('gap', answer);
    await ask('Cancel my CloudMusic subscription');
    await expect(answer).toContainText('Nothing changed');
    await snap('refusal', answer);
    await teach('a2', 'merchant', 'Marketplace', 'workspace');
    await expect(charge('a3')).toContainText('Marketplace');
    await expect(charge('a1')).toContainText('Gifts');
    const finance = page.url();
    await page.clock.setFixedTime(new Date());
    for (const library of [true, false]) {
      const name = library ? 'Library loans' : 'Music projects';
      const classification = library ? 'Interlibrary' : 'Rehearsal';
      await create(name);
      if (library) await button('I only borrow').click();
      else {
        await card.getByLabel('Status', { exact: true }).check();
        await button('Continue').click();
      }
      await button('Build it').click();
      if (!library) {
        await press('Add music production project');
        await app.getByLabel('Name *', { exact: true }).fill('Echo');
        await press('Save record');
        await button('Design this workspace').click();
        await button('Add linked sessions').click();
        await button('Build it').click();
      }
      const add = async (date: string) => {
        await press(library ? 'Add library loan' : 'Add to Sessions');
        if (!library) await app.getByLabel('Link to').selectOption({ index: 1 });
        await app.getByLabel('Name *', { exact: true }).fill('Amazon');
        await app.getByLabel(library ? 'Due date' : 'Date', { exact: true }).fill(date);
        await press('Save record');
      };
      await add('2020-01-01');
      await expect(prefs).toContainText('Private preferences · 0');
      await expect(pane).not.toContainText(/Interlibrary|Marketplace|CloudMusic|Late fee/);
      const first = pane.locator('article').filter({ hasText: 'Amazon' }).first();
      await expand('Classify similar entries', first);
      await first.getByLabel('Match scope').selectOption('workspace');
      await first.getByLabel('Behavior').selectOption('apply');
      await first.getByLabel('Preferred value').fill(classification);
      await press('Save preference', first);
      await add('2020-01-05');
      await expect(pane.locator('article').filter({ hasText: classification })).toHaveCount(2);
      await ask('What have you learned about my preferences?');
      await expect(answer).toContainText(classification);
      await snap(name + ' preference', answer);
      await ask('Anything unusual?');
      const kind = library ? 'Long overdue loan' : 'Inactive project';
      await expect(answer).toContainText(kind);
      await answer
        .getByRole('button', { name: new RegExp(kind) })
        .first()
        .click();
      await snap(name + ' finding', signal(kind));
      await press('Acknowledge', signal(kind));
      await page.reload();
      await expect(prefs).toContainText(classification);
      await expect(activity).toContainText('acknowledged');
    }
    await page.goto(finance);
    await expect(prefs).toContainText('Marketplace');
    await expect(pane).not.toContainText(/Interlibrary|Rehearsal/);
    const { vaults } = await (await request.get('/api/vault/vaults')).json();
    expect((await request.post(`/api/vault/lock?vault_id=${vaults[0].id}`)).ok()).toBeTruthy();
    await expect(page.locator('iframe.workspace-records')).toHaveCount(0, { timeout: 10000 });
    await say('Is there anything unusual this month?');
    await expect(page.locator('#personalAssistantPanelStatus')).toContainText('Nothing sent');
    await page.screenshot({ path: info.outputPath('locked.png') });
    expect(leaks).toEqual([]);
    expect(wire.observed).toMatchObject({ leaked: false, unexpected: false, calls: 0 });
  } finally {
    wire.close();
  }
});
