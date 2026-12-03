/*
 * Drives the plugin dashboards Slice B acceptance journey (outside services,
 * tasks/tasks-plugin-dashboards-outside.md "Acceptance demo") on a running
 * ISOLATED demo server seeded by scripts/plugin-dashboard-demo-seed.sh, and
 * saves a screenshot per step.
 *
 *   node scripts/demo-plugin-dashboards-outside.mjs <baseUrl> <outDir> <sandbox>
 *
 * Each step prints one JSON line {step, ok, ...facts}; the script exits 1 if
 * any check fails. The Releases page asks Ori to fetch from date.nager.at, so
 * the server needs network access for step 3. Nothing outside the sandbox is
 * changed.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [baseUrl, outDir, sandbox] = process.argv.slice(2);
if (!baseUrl || !outDir || !sandbox) {
  console.error('usage: node scripts/demo-plugin-dashboards-outside.mjs <baseUrl> <outDir> <sandbox>');
  process.exit(1);
}
mkdirSync(resolve(outDir), { recursive: true });
const shot = (page, name) => page.screenshot({ path: join(resolve(outDir), `${name}.png`) });

let failed = 0;
const report = (step, ok, facts = {}) => {
  if (!ok) failed += 1;
  console.log(JSON.stringify({ step, ok, ...facts }));
};

async function api(path) {
  const response = await fetch(baseUrl + path, { headers: { 'Content-Type': 'application/json' } });
  return response.json();
}

const rows = [];
JSON.stringify(await api('/api/workspaces'), (key, value) => {
  if (value && typeof value === 'object' && value.id && value.folder_slug) rows.push(value);
  return value;
});
const home = rows.find(row => row.name === 'Demo Home');
const plain = rows.find(row => row.name === 'Plain Workspace');
if (!home || !plain) {
  console.error('seed the server first with scripts/plugin-dashboard-demo-seed.sh');
  process.exit(1);
}
const homeURL = `${baseUrl}/workspaces/${home.folder_slug}`;
const releases = `${homeURL}?mode=${encodeURIComponent('plugin:dashboard-demo')}`;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
// Failed responses, with the refusal this journey causes on purpose set apart,
// and two probes a fresh demo profile always fails that have nothing to do
// with dashboards (no assistant hired yet; no calendar connector).
const unexpected = [];
const expected = [];
const unrelated = [];
const freshProfileProbes = ['/api/home-assistant/link-context/availability', '/api/calendar-ops/capabilities'];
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
      (code === 'host_not_declared' || code === 'key_missing') &&
      url === '/api/workspace-surfaces/operations';
    if (onPurpose) expected.push(entry);
    else if (freshProfileProbes.includes(url) && response.status() === 409) unrelated.push(entry);
    else unexpected.push(entry);
  })
);

async function open(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const later = page.getByText('Set Up Later', { exact: true });
  if (await later.waitFor({ timeout: 2500 }).then(() => true, () => false)) {
    await later.click();
  }
  await page.waitForTimeout(1200);
}

const pluginFrame = page => page.frameLocator('[data-cmd-plugin-dashboard-host] iframe');

// The Releases page's own frame, to call its bridge the way its script does.
async function releasesFrame(page) {
  for (const frame of page.frames()) {
    const title = await frame.title().catch(() => '');
    if (title === 'Releases' && frame !== page.mainFrame()) return frame;
  }
  return null;
}

async function fetchFromPage(frame, input) {
  return frame.evaluate(async payload => {
    try {
      const response = await window.Ori.invoke('outside.fetch', payload);
      return { ok: true, status: response.status, reused: response.reused, type: response.content_type };
    } catch (error) {
      return { ok: false, code: error.code };
    }
  }, input);
}

const page = await context.newPage();
try {
  // 1. The install prompt lists the outside host with its reason, and says
  //    plainly that the plugin can send what it reads there.
  await open(page, `${baseUrl}/plugins`);
  await page.evaluate(() => {
    const section = document.getElementById('pluginInstallSection');
    if (section) section.open = true;
  });
  await page.locator('#pluginSource').fill(join(sandbox, 'plugin-src', 'dashboard-demo'));
  await page.locator('#pluginPreviewBtn').click();
  await page.getByText('Contacts these outside services').first().waitFor({ timeout: 8000 });
  const report1 = page.locator('.plugin-trust-report').first();
  const prompt = await report1.textContent();
  await page.locator('[data-plugin-trust-hosts]').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, 'out-01-install-prompt');
  report(
    'install prompt lists the host, its reason and the warning',
    /date\.nager\.at — upcoming public holidays, to plan release dates around/.test(prompt) &&
      /This plugin can send what it reads to these services\./.test(prompt) &&
      /Projects/.test(prompt),
    { host: prompt.includes('date.nager.at'), warning: prompt.includes('can send what it reads') }
  );
  await page.evaluate(() => window.pluginCancelInstall?.());

  // 2. The plugin's row on the Plugins page keeps the same list.
  await open(page, `${baseUrl}/plugins`);
  const row = page.locator('[data-plugin-dashboard]').first();
  await row.waitFor({ timeout: 8000 });
  await row.scrollIntoViewIfNeeded();
  const rowText = await row.textContent();
  await shot(page, 'out-02-plugins-row');
  report(
    'the Plugins page lists the host and the warning',
    /date\.nager\.at — upcoming public holidays/.test(rowText) && /can send what it reads/.test(rowText),
    { sample: rowText.replace(/\s+/g, ' ').slice(0, 160) }
  );

  // 3. The Releases tab shows the Home's projects beside the outside data.
  await open(page, releases);
  const frame = pluginFrame(page);
  await frame.locator('[data-holidays] li').first().waitFor({ timeout: 15000 }).catch(() => {});
  const holidays = await frame.locator('[data-holidays] li').allTextContents();
  const projects = await frame.locator('[data-projects] li').allTextContents();
  await frame.locator('[data-holidays]').scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(1200);
  await shot(page, 'out-03-releases-with-holidays');
  report('Releases shows projects and holidays from date.nager.at', holidays.length > 0 && projects.length === 2, {
    projects: projects.map(text => text.trim()),
    holidays: holidays.slice(0, 3).map(text => text.trim())
  });

  // 4. An undeclared host is refused with its code; nothing is contacted.
  await frame.locator('[data-try-undeclared]').click();
  await page.waitForTimeout(800);
  const refused = (await frame.locator('[data-undeclared-result]').textContent()).trim();
  await frame.locator('[data-undeclared-result]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, 'out-04-undeclared-host-refused');
  report('undeclared host refused', refused === 'Refused: host_not_declared', { result: refused });

  // 5. Reuse: asking again within the window is answered without a request.
  const bridge = await releasesFrame(page);
  const reused = bridge
    ? await fetchFromPage(bridge, { url: 'https://date.nager.at/api/v3/NextPublicHolidays/US', reuse_seconds: 3600 })
    : { ok: false, code: 'no frame' };
  report('a reuse request is answered from the earlier response', reused.ok && reused.reused === true, { answer: reused });

  // 6. A hidden tab cannot fetch: switch to the Home's first view, keeping the
  //    Releases frame alive, and ask from it.
  await page.locator('#workspaceCommandView [data-cmd-view-mode]').first().click();
  await page.waitForTimeout(800);
  const hidden = bridge ? await fetchFromPage(bridge, { url: 'https://date.nager.at/api/v3/NextPublicHolidays/US' }) : null;
  await shot(page, 'out-05-hidden-tab');
  report('a hidden tab is refused with tab_not_open', hidden?.ok === false && hidden?.code === 'tab_not_open', { answer: hidden });

  await page.locator('[data-cmd-view-mode="plugin:dashboard-demo"]').click();
  await page.waitForTimeout(800);
  const shownAgain = bridge
    ? await fetchFromPage(bridge, { url: 'https://date.nager.at/api/v3/NextPublicHolidays/US', reuse_seconds: 3600 })
    : null;
  report('the tab on screen may fetch again', shownAgain?.ok === true, { answer: shownAgain });

  // 7. The user Dashboard and a plain workspace are unchanged.
  await page.locator('[data-cmd-view-mode="dashboard"]').click();
  await page.waitForTimeout(1500);
  const userText = await page.frameLocator('[data-cmd-dashboard-host] iframe').locator('body').textContent({ timeout: 8000 });
  await shot(page, 'out-06-user-dashboard');
  const plainKeys = ((await api(`/api/workspaces/${plain.id}/surfaces`)).surfaces || []).map(surface => surface.key);
  report('user dashboard renders; plain workspace has no plugin tab', userText.trim().length > 0 && !plainKeys.some(key => key.startsWith('plugin:')), {
    plainCatalog: plainKeys
  });
} catch (error) {
  await shot(page, 'out-error').catch(() => {});
  report('journey stopped', false, { error: String(error.message || error).split('\n')[0] });
} finally {
  report('no unexpected failed requests', unexpected.length === 0, {
    unexpected: [...new Set(unexpected)].slice(0, 10),
    expected: [...new Set(expected)],
    unrelated: [...new Set(unrelated)]
  });
  await browser.close();
}
process.exit(failed ? 1 : 0);
