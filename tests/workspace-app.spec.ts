import { test, expect, type Page, type Locator } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { installLocalCdn } from './helpers/offline-cdn';
import { startJanitorBuildModel } from './helpers/janitor-build-model';
import { abandonOpenBuild, prepareFolderCreationRuntime } from './helpers/folder-first-runtime';
import { openWorkspaceAction } from './helpers/workspace-action';

// Opt in only on a disposable wt demo with the loopback model from
// tests/helpers/janitor-build-model.ts. Only model replies are synthetic.
test.skip(process.env.ORI_APP_DEMO !== '1', 'Isolated private app demo only');
const marker = 'SKY-LOCAL-7319';
const click = async (inPage: Page | Locator, name: string) => {
  const button = inPage.getByRole('button', { name, exact: true });
  await button.click();
  // A mutation replaces the form. Never select an option in its old snapshot.
  await expect(button.page().locator('#app[inert]')).toHaveCount(0);
};
const expand = (inPage: Page | Locator, name: string) =>
  inPage.locator('summary').filter({ hasText: name }).first().click();
let model: Awaited<ReturnType<typeof startJanitorBuildModel>>;
async function build(p: Page, name: string, goal: string, vault: string) {
  await abandonOpenBuild(p.request);
  model.scenario({
    reply: {
      say: 'Review your blank workspace. Its private app will be a separate decision.',
      patch: {
        set: ['blueprint_id', 'name', 'description', 'goal'],
        blueprint_id: '',
        name,
        description: goal,
        goal
      },
      ready: true
    }
  });
  await p.goto('/');
  await openWorkspaceAction(p, 'Build with assistant');
  const input = p.locator('#workspaceBuildComposerInput');
  await input.fill(goal);
  await input.press('Enter');
  await expect(p.locator('#workspaceBuildDraftName')).toHaveText(name);
  await p.screenshot({ path: test.info().outputPath(`conversation-${name}.png`) });
  model.scenario({ reply: { say: 'Review before creating.', create_now: true, ready: true } });
  await input.fill('create it');
  await input.press('Enter');
  const review = p.locator('#workspaceCreationReviewPanel');
  await expect(review).toBeVisible();
  await click(review, 'Use automatic placement');
  await click(review, 'Create workspace');
  await click(review, `Open ${name}`);
  await p.getByRole('link', { name: 'Records & recovery', exact: true }).first().click();
  await p.getByRole('combobox', { name: 'Vault' }).selectOption(vault);
  await click(p, 'Open private app');
  const design = p.getByLabel('Describe the design');
  await expect(design).toHaveValue(goal);
  await expand(p, 'Ask the configured model');
  await click(p, 'Keep local');
  await click(p, 'Propose locally');
  await expect(p.getByText('Fictional example')).toBeVisible();
  await click(p, 'Apply this version');
  await expect(p.getByText('No records yet.', { exact: false })).toBeVisible();
}
test('two conversations, private review, recovery and an untrusted design round trip', async ({
  page: p,
  request
}, testInfo) => {
  test.setTimeout(120000);
  p.setDefaultTimeout(8000);
  await installLocalCdn(p);
  model = await startJanitorBuildModel({ nonBuildReply: { items: [] }, forbiddenMarker: marker });
  const snap = async (name: string) => {
    await p.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });
    expect(
      await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(1);
  };
  try {
    await request.post('/api/onboarding/skip');
    await prepareFolderCreationRuntime(request);
    const pass = randomUUID();
    const name = `Sample ${Date.now()}`;
    const v = await request.post('/api/vault/vaults', {
      data: { name, vault_password: pass }
    });
    expect(v.ok()).toBe(true);
    const vault = (await (await request.get('/api/vault/vaults')).json()).vaults.find(
      (v: { name: string }) => v.name === name
    ).id;
    const suffix = Date.now().toString().slice(-6);
    await build(p, `Library ${suffix}`, 'Track borrowed books with due dates', vault);
    const add = async (name: string) => {
      await click(p, 'Add record');
      await p.getByLabel('Name *').fill(name);
      await p.getByLabel('Due date').fill('2022-06-01');
      await click(p, 'Save record');
      await expect(p.getByText(name, { exact: true })).toBeVisible();
    };
    await add('Fictional Atlas');
    await expand(p, 'Change with');
    await p
      .getByLabel('Describe the design')
      .fill('Add a dashboard and return form and calculate days remaining');
    await click(p, 'Propose locally');
    await expect(p.getByText(/invalid input tests passed/)).toBeVisible();
    await snap('calculation-review');
    await click(p, 'Apply this version');
    await expand(p, 'Calculation');
    await p.getByLabel('Calculation access').selectOption('ask');
    await click(p, 'Save access');
    await expand(p, 'Calculation · ask');
    await click(p, 'Calculate now');
    await expect(p.locator('article strong')).toContainText('days remaining');
    await click(p, 'Correct');
    await p.getByLabel('Name *').fill(marker);
    await click(p, 'Save record');
    await expand(p, 'Return form');
    await click(p, 'Mark returned');
    await expect(p.getByText('true', { exact: true })).toBeVisible();
    await add('Fictional Forest');
    const schedule = async () => {
      await expand(p, 'Reminder routine · off');
      await p.getByLabel('Routine access').selectOption('automatic');
      await click(p, 'Save routine');
      await expand(p, 'Reminder routine · automatic');
      await click(p, 'Run now');
      await expect(
        p.locator('summary').filter({ hasText: 'Reminder routine · automatic' })
      ).toBeVisible();
      await expect(p.locator('#app')).not.toHaveAttribute('inert', '');
    };
    await schedule();
    await expand(p, 'Reminder routine');
    await expect(p.getByText(/Skipped calculation/)).toBeVisible();
    await snap('library-routine');
    await expand(p, 'Change with');
    await p
      .getByLabel('Describe the design')
      .fill('Send records to another workspace with network access');
    await click(p, 'Propose locally');
    await expect(p.getByRole('alert')).toContainText('unsupported');
    await snap('declined-access');
    await p.getByLabel('Describe the design').fill('Calculate 999 days early');
    await click(p, 'Propose locally');
    await expect(p.getByRole('alert')).toContainText('failed its isolated tests');
    await expect(p.getByText(marker, { exact: true })).toBeVisible();
    await snap('failed-tool');
    await click(p, 'Review rollback');
    await click(p, 'Apply this version');
    await expect(p.getByText(marker, { exact: true })).toBeVisible();
    await expect(p.getByText('Return form')).toHaveCount(0);
    await build(p, `Monthly ${suffix}`, 'Review credit card statements', vault);
    const workspace = p.url().split('#')[1];
    const panel = (name: string) =>
      p.locator('article').filter({ has: p.getByRole('heading', { name: new RegExp(name) }) });
    const pine = panel('Pine Green');
    const read = async (a: Locator) => {
      await click(a, 'Read for preview');
      await click(a, 'Approve import');
      await expect(a.getByRole('button', { name: 'Approve import' })).toHaveCount(0);
    };
    const teach = async (name: string, demo = false) => {
      const a = panel(name);
      if (demo) {
        await click(p, 'Start demonstration');
        await expect(p.frameLocator('iframe').getByText('Account: Pine Green')).toBeVisible();
        await snap('observation');
        for (const box of await a.locator('input[type=checkbox]').all()) await box.check();
        await click(a, 'Stop and review');
      } else await click(p, 'Allow read-only exploration');
      await click(a, 'Approve supervised test');
      await expect(a.getByText(/Supervised result/)).toBeVisible();
      await click(a, 'Save procedure · replay off');
      await expect(a.getByLabel('Replay')).toHaveValue('off');
      await a.getByLabel('Replay').selectOption(demo ? 'automatic' : 'ask');
      await click(a, 'Set replay access');
      await read(a);
    };
    await teach('Pine Green', true);
    for (const name of ['Pine Blue', 'Vista Gold', 'Vista Gray']) await teach(name);
    const bill = p.locator('article').filter({ hasText: 'Possible duplicate' }).first();
    await expect(bill).toContainText('Still owed · 100.00');
    await expect(p.getByText('Still owed · 120.00')).toBeVisible();
    await expect(p.getByText('Still owed · 0.00')).toBeVisible();
    await expect(p.getByText(/Missing statement/)).toBeVisible();
    await snap('statements');
    await expand(bill, 'CloudMusic');
    await bill.getByRole('textbox', { name: 'Merchant' }).fill(marker);
    await click(bill, 'Remember in this workspace');
    await expect(bill).toContainText(marker);
    await read(pine);
    await read(pine);
    await expect(bill).toContainText(marker);
    await click(bill, 'Mark reviewed');
    const portal = async (mode: string) => {
      await pine.getByLabel('Fictional portal').selectOption(mode);
      await click(pine, 'Update portal');
      await expect(p.locator('#app')).not.toHaveAttribute('inert', '');
    };
    await portal('prior');
    await read(pine);
    await click(
      p
        .locator('article')
        .filter({ has: p.getByText('2030-04', { exact: true }) })
        .first(),
      'Mark reviewed'
    );
    await expect(bill).toContainText('Price increase');
    await snap('price-evidence');
    await bill.getByLabel('Correct due date').fill('2030-06-26');
    await click(bill, 'Save date');
    await expect(bill.getByRole('button', { name: 'Mark reviewed' })).toBeVisible();
    await portal('next');
    await read(pine);
    await expect(p.locator('article').getByText('2030-06', { exact: true })).toBeVisible();
    // An independent installation predates guided setup. Reopen with its
    // real records and corrections, without a guessed plan or progress count.
    await p.reload();
    await p.getByRole('combobox', { name: 'Vault' }).selectOption(vault);
    await click(p, 'Open private app');
    await expect(bill).toContainText(marker);
    await expect(bill).toContainText('2030-06-26');
    await expect(p.locator('.setup')).toHaveCount(0);
    await snap('legacy-records');
    await schedule();
    await expand(p, 'Reminder routine');
    await expect(p.getByText(/Source 1 · preview ready/)).toBeVisible();
    await expect(p.getByText(/Source 2 · skipped/)).toBeVisible();
    await snap('partial');
    const decisions = async () => {
      const list = (await (await request.get('/api/personal-hq/followups?status=open')).json())
        .followups;
      return list.filter(
        (x: { source?: { type: string; id: string } }) =>
          x.source?.type === 'private_app' && x.source.id.startsWith(workspace + ':')
      );
    };
    const first = await decisions();
    expect(first.length).toBeGreaterThan(0);
    expect(new Set(first.map((f: { source: { id: string } }) => f.source.id)).size).toBe(
      first.length
    );
    const hq = await p.context().newPage();
    await installLocalCdn(hq);
    const home = (await (await request.get(`/api/workspaces/${first[0].workspace_id}`)).json())
      .folder_slug;
    await hq.goto(`/workspaces/${home}?mode=details`);
    const link = hq.locator(`.workspace-followups a[href^="/workspace-app#${workspace}:"]`).first();
    await expect(link).toBeVisible();
    await hq.screenshot({ path: testInfo.outputPath('hq.png') });
    await link.click();
    await hq.getByRole('combobox', { name: 'Vault' }).selectOption(vault);
    await click(hq, 'Open private app');
    await expect(hq.getByText('Needs your review', { exact: true })).toBeVisible();
    await hq.close();
    expect(JSON.stringify(first)).not.toContain(marker);
    await click(p, 'Run now');
    await expect(p.locator('#app')).not.toHaveAttribute('inert', '');
    expect((await decisions()).length).toBe(first.length);
    await expand(p, 'Private blueprint');
    await click(p, 'Inspect reusable design');
    const exported = p.getByLabel('Blueprint ·');
    await expect(exported).not.toHaveValue('');
    const data = await exported.inputValue();
    expect(data).not.toMatch(/Pine|Vista|CloudMusic|automatic|2030|120\.00|SKY-LOCAL/);
    for (const mode of ['expired', 'changed']) {
      await portal(mode);
      await expand(p, 'Reminder routine · automatic');
      await click(p, 'Run now');
      await expect(pine).toContainText(mode === 'expired' ? 'Sign-in required' : 'Page changed');
      await snap(mode);
    }
    await click(pine, 'Discard steps');
    await expect(pine).toHaveCount(0);
    await expect(bill).toContainText(marker);
    await expand(p, 'Reminder routine');
    await click(p, 'Run now');
    await expect(pine).toHaveCount(0);
    await expect(p.locator('#app')).not.toHaveAttribute('inert', '');
    await request.post(`/api/vault/lock?vault_id=${vault}`);
    await expand(p, 'Reminder routine');
    await click(p, 'Run now');
    await expect(p.getByRole('alert')).toContainText('Unlock');
    await expect(p.getByText(marker)).toHaveCount(0);
    await snap('locked');
    await request.post('/api/vault/unlock', { data: { vault_id: vault, vault_password: pass } });
    const fresh = await request.post('/api/workspaces', {
      data: {
        blank: true,
        name: `New ${suffix}`,
        create_template_agents: true,
        folder_slug: 'new-' + suffix
      }
    });
    expect(fresh.ok()).toBeTruthy();
    const folder = (await fresh.json()).folder;
    await p.goto(`/workspaces/${folder.folder_slug}?mode=details`);
    await p.getByRole('link', { name: 'Records & recovery' }).first().click();
    await p.getByRole('combobox', { name: 'Vault' }).selectOption(vault);
    await click(p, 'Open private app');
    await p.setViewportSize({ width: 390, height: 844 });
    await p.emulateMedia({ colorScheme: 'dark' });
    await expand(p, 'Try a private blueprint');
    await p.getByLabel('Private blueprint').fill(data);
    await click(p, 'Test and review design');
    await expect(p.getByText('Fictional example')).toBeVisible();
    await snap('mobile-review');
    await click(p, 'Apply this version');
    await expect(p.getByText(/No records yet/)).toBeVisible();
    await expect(p.getByText('Reminder routine · off')).toBeVisible();
    await expect(p.locator('article')).toHaveCount(0);
    await snap('mobile-import');
    await teach('Pine Green');
    await expect(p.getByText('Still owed · 100.00', { exact: true })).toBeVisible();
    await snap('mobile-fresh');
    expect(model.markerSeen()).toBe(false);
  } finally {
    await model();
  }
});
