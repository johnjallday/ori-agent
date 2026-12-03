/*
 * Drives the plugin dashboards acceptance journey
 * (tasks/tasks-plugin-dashboards.md, "Acceptance demo") on a running ISOLATED
 * demo server seeded by scripts/plugin-dashboard-demo-seed.sh, and saves a
 * screenshot per step.
 *
 *   node scripts/demo-plugin-dashboards.mjs <baseUrl> <outDir> <sandbox>
 *
 * Each step prints one JSON line {step, ok, ...facts}. The script exits 1 if
 * any step's check fails. It changes only the disposable sandbox: the update
 * step copies the seeded 0.2.0 manifests over the sandbox copy of the plugin.
 */
import { chromium } from 'playwright';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [baseUrl, outDir, sandbox] = process.argv.slice(2);
if (!baseUrl || !outDir || !sandbox) {
  console.error('usage: node scripts/demo-plugin-dashboards.mjs <baseUrl> <outDir> <sandbox>');
  process.exit(1);
}
mkdirSync(resolve(outDir), { recursive: true });
const shot = (page, name) => page.screenshot({ path: join(resolve(outDir), `${name}.png`) });

let failed = 0;
const report = (step, ok, facts = {}) => {
  if (!ok) failed += 1;
  console.log(JSON.stringify({ step, ok, ...facts }));
};

async function api(path, options = {}) {
  const response = await fetch(baseUrl + path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  return response.json();
}

const workspaces = await api('/api/workspaces');
const rows = [];
JSON.stringify(workspaces, (key, value) => {
  if (value && typeof value === 'object' && value.id && value.folder_slug) rows.push(value);
  return value;
});
const find = name => rows.find(row => row.name === name);
const home = find('Demo Home');
const plain = find('Plain Workspace');
const project = find('First Song');
if (!home || !plain || !project) {
  console.error('seed the server first with scripts/plugin-dashboard-demo-seed.sh');
  process.exit(1);
}
const homeURL = `${baseUrl}/workspaces/${home.folder_slug}`;
const releases = `${homeURL}?mode=${encodeURIComponent('plugin:dashboard-demo')}`;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
// Failed responses, with the ones this journey causes on purpose set apart:
// the refusal of an undeclared data group (403 data_group_not_declared) and
// the plain update a Home-providing plugin is redirected from (409
// home_upgrade_required).
const unexpected = [];
const expected = [];
context.on('page', page =>
  page.on('response', async response => {
    if (response.status() < 400) return;
    const url = new URL(response.url()).pathname;
    let code = '';
    try {
      code = (await response.json())?.code || '';
    } catch (_error) {
      code = '';
    }
    const entry = `${response.status()} ${code} ${url}`.replace(/\s+/g, ' ');
    // The example's sample team asks reqres.in with a key no one has added in
    // this journey, so Ori answers key_missing (Slice C); that is expected too.
    const onPurpose =
      ((code === 'data_group_not_declared' || code === 'key_missing') &&
        url === '/api/workspace-surfaces/operations') ||
      (code === 'home_upgrade_required' && url.endsWith('/update'));
    // Two probes a fresh demo profile always fails, unrelated to dashboards
    // (no assistant hired yet; no calendar connector), as in the Slice B
    // journey.
    const freshProfileProbe =
      response.status() === 409 &&
      ['/api/home-assistant/link-context/availability', '/api/calendar-ops/capabilities'].includes(url);
    (onPurpose || freshProfileProbe ? expected : unexpected).push(entry);
  })
);

async function open(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  // A fresh profile's onboarding card covers the first page; it is not part
  // of this journey.
  const later = page.getByText('Set Up Later', { exact: true });
  if (await later.waitFor({ timeout: 2500 }).then(() => true, () => false)) {
    await later.click();
  }
  await page.waitForTimeout(1200);
}

async function tabs(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('#workspaceCommandView [data-cmd-view-mode]'))
      .filter(node => !node.hidden && node.offsetParent !== null)
      .map(node => ({
        mode: node.getAttribute('data-cmd-view-mode'),
        active: node.getAttribute('aria-pressed') === 'true'
      }))
  );
}

const pluginFrame = page => page.frameLocator('[data-cmd-plugin-dashboard-host] iframe');

async function askForNotes(page) {
  await open(page, releases);
  const frame = pluginFrame(page);
  await frame.locator('[data-try-notes]').click({ timeout: 8000 });
  await page.waitForTimeout(800);
  await frame.locator('[data-notes-result]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  return (await frame.locator('[data-notes-result]').textContent()).trim();
}

const page = await context.newPage();
try {

  // 1. The install prompt lists the full-page tab and its data groups.
  await open(page, `${baseUrl}/plugins`);
  await page.evaluate(() => {
    const section = document.getElementById('pluginInstallSection');
    if (section) section.open = true;
  });
  await page.locator('#pluginSource').fill(join(sandbox, 'plugin-src', 'dashboard-demo'));
  await page.locator('#pluginPreviewBtn').click();
  await page.getByText('Adds a full-page tab: “Releases”').first().waitFor({ timeout: 8000 });
  const prompt = await page.locator('.plugin-trust-report').first().textContent();
  await page.locator('.plugin-trust-report').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, 'acc-01-install-prompt');
  report('install prompt lists the tab and its groups', /Workspace summary/.test(prompt) && /Tickets/.test(prompt) && /Projects/.test(prompt), {
    groups: ['Workspace summary', 'Tickets', 'Projects'].filter(label => prompt.includes(label))
  });
  await page.evaluate(() => window.pluginCancelInstall?.());

  // 2. The Home opens on its usual first view; the plugin tab sits after Ori's
  //    views and the user's Dashboard.
  await open(page, homeURL);
  const order = await tabs(page);
  await shot(page, 'acc-02-home-first-view');
  const modes = order.map(tab => tab.mode);
  report('Home opens on its first view; plugin tab is last', order[0]?.active === true && modes.at(-1) === 'plugin:dashboard-demo' && modes.at(-2) === 'dashboard', { order: modes, active: order.find(tab => tab.active)?.mode });

  // 3. Opening it shows the Home's projects and tickets.
  await page.locator('[data-cmd-view-mode="plugin:dashboard-demo"]').click();
  await pluginFrame(page)
    .getByText('Pick a release date')
    .waitFor({ timeout: 8000 })
    .catch(() => {});
  const frameText = await pluginFrame(page).locator('main').textContent({ timeout: 8000 });
  // Let the view switch finish fading in before the picture.
  await page.waitForTimeout(1200);
  await shot(page, 'acc-03-releases');
  const shown = ['First Song', 'Second Song', 'Mix the first song', 'Pick a release date'].filter(text => frameText.includes(text));
  report('Releases shows the projects and tickets', shown.length === 4, { shown });

  // 4. An undeclared data group is refused with its code and no data.
  await pluginFrame(page).locator('[data-try-notes]').click();
  await page.waitForTimeout(800);
  const refused = (await pluginFrame(page).locator('[data-notes-result]').textContent()).trim();
  await pluginFrame(page).locator('[data-notes-result]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, 'acc-04-undeclared-refused');
  report('undeclared group refused', refused === 'Refused: data_group_not_declared', { result: refused });

  // 5. The user's own Dashboard works beside it.
  await page.locator('[data-cmd-view-mode="dashboard"]').click();
  await page.waitForTimeout(1500);
  const userText = await page.frameLocator('[data-cmd-dashboard-host] iframe').locator('body').textContent({ timeout: 8000 });
  await shot(page, 'acc-05-user-dashboard');
  report('the user dashboard renders', userText.trim().length > 0, { sample: userText.trim().replace(/\s+/g, ' ').slice(0, 80) });

  // 6. The ordinary workspace and a project in the Home have no plugin tab.
  const plainCatalog = await api(`/api/workspaces/${plain.id}/surfaces`);
  const projectCatalog = await api(`/api/workspaces/${project.id}/surfaces`);
  await open(page, `${baseUrl}/workspaces/${project.folder_slug}`);
  const projectTabs = (await tabs(page)).map(tab => tab.mode);
  await shot(page, 'acc-06-project-no-tab');
  await open(page, `${baseUrl}/workspaces/${plain.folder_slug}`);
  await shot(page, 'acc-06-plain-workspace');
  const plainKeys = (plainCatalog.surfaces || []).map(surface => surface.key);
  report('no plugin tab off the Home', !plainKeys.some(key => key.startsWith('plugin:')) && !projectTabs.includes('plugin:dashboard-demo') && !(projectCatalog.surfaces || []).some(s => s.key.startsWith('plugin:')), { plainCatalog: plainKeys, projectTabs });

  // 7. A version that adds a data group asks again; the group is refused
  //    until it is accepted.
  const src = join(sandbox, 'plugin-src');
  copyFileSync(join(src, 'ori-plugin-v0.2.0.json'), join(src, 'dashboard-demo', '.ori-plugin', 'plugin.json'));
  copyFileSync(join(src, 'claude-plugin-v0.2.0.json'), join(src, 'dashboard-demo', '.claude-plugin', 'plugin.json'));
  const before = await askForNotes(page);
  report('new group refused before approval', before === 'Refused: data_group_not_declared', { result: before });
  await open(page, `${baseUrl}/plugins`);
  await page.locator('[data-plugin-action="update"][data-plugin-name="dashboard-demo"]').click();
  await page.getByRole('button', { name: 'Confirm update' }).waitFor({ timeout: 10000 });
  const review = await page.locator('.home-package-upgrade__sections').first().textContent();
  await shot(page, 'acc-07-update-review');
  report('the update review lists the changed tab and all its groups', /Full-page tab/.test(review) && /Notes — note names/.test(review) && /Changes its full-page tab/.test(review), {
    lists: ['Workspace summary', 'Tickets', 'Projects', 'Notes'].filter(label => review.includes(label))
  });
  await page.getByRole('button', { name: 'Confirm update' }).click();
  await page.getByText('is updated to 0.2.0').first().waitFor({ timeout: 30000 });
  await shot(page, 'acc-08-update-done');
  const after = await askForNotes(page);
  await shot(page, 'acc-09-notes-allowed');
  report('new group works once accepted', /^Allowed:/.test(after), { result: after });

  // 8. Disabling the plugin removes the tab and closes the open page at once.
  await open(page, releases);
  const plugins = await context.newPage();
  await open(plugins, `${baseUrl}/plugins`);
  await plugins.locator('[data-plugin-action="toggle"][data-plugin-name="dashboard-demo"]').click();
  await page.waitForTimeout(2500);
  const afterDisable = await page.evaluate(() => ({
    tab: Boolean(document.querySelector('#workspaceCommandView [data-cmd-view-mode="plugin:dashboard-demo"]')),
    frame: Boolean(document.querySelector('[data-cmd-plugin-dashboard-host] iframe'))
  }));
  await shot(page, 'acc-10-disabled');
  report('disable removes the tab and closes the page', !afterDisable.tab && !afterDisable.frame, afterDisable);

  // 9. The user's Dashboard still works with the plugin disabled.
  await page.locator('[data-cmd-view-mode="dashboard"]').click();
  await page.waitForTimeout(1500);
  const stillText = await page.frameLocator('[data-cmd-dashboard-host] iframe').locator('body').textContent({ timeout: 8000 });
  await shot(page, 'acc-11-user-dashboard-after');
  report('the user dashboard still works', stillText.trim().length > 0);

  await plugins.locator('[data-plugin-action="toggle"][data-plugin-name="dashboard-demo"]').click();
  await plugins.waitForTimeout(1000);
} catch (error) {
  // Keep what the page looked like when a step could not continue.
  await shot(page, 'acc-error').catch(() => {});
  report('journey stopped', false, { error: String(error.message || error).split('\n')[0] });
} finally {
  report('no unexpected failed requests', unexpected.length === 0, {
    unexpected: [...new Set(unexpected)].slice(0, 10),
    expected: [...new Set(expected)]
  });
  await browser.close();
}
process.exit(failed ? 1 : 0);
