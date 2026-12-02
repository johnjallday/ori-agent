/*
 * Drives the plugin dashboards Slice C acceptance journey (API keys and the
 * request record, tasks/tasks-plugin-dashboards-keys.md "Acceptance demo") on
 * a running ISOLATED demo server seeded by scripts/plugin-dashboard-demo-seed.sh,
 * and saves a screenshot per step.
 *
 *   node scripts/demo-plugin-dashboards-keys.mjs <baseUrl> <outDir> <sandbox> [serverLog]
 *
 * Each step prints one JSON line {step, ok, ...facts}; the script exits 1 if
 * any check fails. The Releases page asks Ori to fetch from reqres.in with the
 * key reqres.in publishes for trying it out (reqres-free-v1), so the server
 * needs network access. When serverLog is given, the run also checks that no
 * log line carries the key. Nothing outside the sandbox is changed; the last
 * step uninstalls the example plugin from the sandbox.
 */
import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [baseUrl, outDir, sandbox, serverLog] = process.argv.slice(2);
if (!baseUrl || !outDir || !sandbox) {
  console.error(
    'usage: node scripts/demo-plugin-dashboards-keys.mjs <baseUrl> <outDir> <sandbox> [serverLog]'
  );
  process.exit(1);
}
const KEY = 'reqres-free-v1';
const VAULT_PASSWORD = 'demo-vault-password';
mkdirSync(resolve(outDir), { recursive: true });
const shot = (page, name) => page.screenshot({ path: join(resolve(outDir), `${name}.png`) });

let failed = 0;
const report = (step, ok, facts = {}) => {
  if (!ok) failed += 1;
  console.log(JSON.stringify({ step, ok, ...facts }));
};

async function api(method, path, body) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return response.json().catch(() => ({}));
}

const rows = [];
JSON.stringify(await api('GET', '/api/workspaces'), (key, value) => {
  if (value && typeof value === 'object' && value.id && value.folder_slug) rows.push(value);
  return value;
});
const home = rows.find(row => row.name === 'Demo Home');
if (!home) {
  console.error('seed the server first with scripts/plugin-dashboard-demo-seed.sh');
  process.exit(1);
}
const releases = `${baseUrl}/workspaces/${home.folder_slug}?mode=${encodeURIComponent('plugin:dashboard-demo')}`;

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
// Every message any frame receives, so the run can show none carries the key.
await context.addInitScript(() => {
  window.__oriFrameMessages = [];
  window.addEventListener(
    'message',
    event => {
      try {
        window.__oriFrameMessages.push(JSON.stringify(event.data));
      } catch (_error) {
        window.__oriFrameMessages.push(String(event.data));
      }
    },
    true
  );
});
const unexpected = [];
const expected = [];
const freshProfileProbes = [
  '/api/home-assistant/link-context/availability',
  '/api/calendar-ops/capabilities'
];
const onPurposeCodes = new Set(['key_missing', 'vault_locked', 'host_not_declared']);
context.on('page', page => {
  page.on('dialog', dialog => dialog.accept());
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
    if (onPurposeCodes.has(code) && url === '/api/workspace-surfaces/operations')
      expected.push(entry);
    else if (freshProfileProbes.includes(url) && response.status() === 409) expected.push(entry);
    else unexpected.push(entry);
  });
});

async function open(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const later = page.getByText('Set Up Later', { exact: true });
  if (
    await later.waitFor({ timeout: 2500 }).then(
      () => true,
      () => false
    )
  ) {
    await later.click();
  }
  await page.waitForTimeout(1200);
}

const pluginFrame = page => page.frameLocator('[data-cmd-plugin-dashboard-host] iframe');
const banner = page => page.locator('[data-cmd-plugin-dashboard-host] [data-plugin-key-banner]');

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
      return { ok: true, status: response.status, reused: response.reused };
    } catch (error) {
      return { ok: false, code: error.code };
    }
  }, input);
}

async function frameMessages(page) {
  const frame = await releasesFrame(page);
  return frame ? frame.evaluate(() => (window.__oriFrameMessages || []).join('\n')) : '';
}

const teamItems = page => pluginFrame(page).locator('[data-team] li');

const page = await context.newPage();
let vaultId = '';
try {
  // 1. The install prompt lists the key and the host it is sent to.
  await open(page, `${baseUrl}/plugins`);
  await page.evaluate(() => {
    const section = document.getElementById('pluginInstallSection');
    if (section) section.open = true;
  });
  await page.locator('#pluginSource').fill(join(sandbox, 'plugin-src', 'dashboard-demo'));
  await page.locator('#pluginPreviewBtn').click();
  await page.getByText('Asks for these keys').first().waitFor({ timeout: 8000 });
  const prompt = await page.locator('.plugin-trust-report').first().textContent();
  await page.locator('[data-plugin-trust-keys]').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, 'keys-01-install-prompt');
  report(
    'install prompt lists the key and its host',
    /ReqRes API key — sent to reqres\.in/.test(prompt) && /page never sees it/.test(prompt),
    { keys: (prompt.match(/[^.]*— sent to [a-z.]+/g) || []).map(text => text.trim()) }
  );
  await page.evaluate(() => window.pluginCancelInstall?.());

  // 2. The Plugins page lists the key as not added, with Ori's Add key.
  await open(page, `${baseUrl}/plugins`);
  const keyRow = page.locator('[data-plugin-key-row="reqres"]').first();
  await keyRow.waitFor({ timeout: 8000 });
  await keyRow.scrollIntoViewIfNeeded();
  await shot(page, 'keys-02-plugins-row-missing');
  report(
    'the Plugins page lists the key, its host and that it is not added',
    (await keyRow.getAttribute('data-plugin-key-state')) === 'missing' &&
      /ReqRes API key — sent to reqres\.in/.test(await keyRow.textContent()),
    { row: (await keyRow.textContent()).replace(/\s+/g, ' ').trim() }
  );

  // 3. Releases: Ori's own Add key banner above the page, outside its frame.
  await open(page, releases);
  await banner(page).waitFor({ timeout: 15000 });
  await pluginFrame(page).locator('[data-team-empty]').waitFor({ timeout: 8000 });
  const bannerCode = await banner(page).getAttribute('data-plugin-key-banner');
  const bannerText = (await banner(page).textContent()).replace(/\s+/g, ' ').trim();
  const pageSays = (await pluginFrame(page).locator('[data-team-empty]').textContent()).trim();
  await shot(page, 'keys-03-add-key-banner');
  await pluginFrame(page).locator('[data-team-empty]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, 'keys-03b-page-says-key-needed');
  report(
    'a missing key shows Ori’s Add key banner above the page',
    bannerCode === 'key_missing' && /Add key/.test(bannerText),
    {
      banner: bannerText,
      page: pageSays
    }
  );

  // 4. Add key: no vault yet, so Ori's dialog creates one and keeps the key.
  await page.evaluate(() => {
    window.__oriNotReloaded = true;
  });
  await banner(page).locator('[data-plugin-key-banner-action]').click();
  const dialog = page.locator('dialog[data-plugin-key-dialog]');
  await dialog.waitFor({ timeout: 8000 });
  const dialogText = (await dialog.textContent()).replace(/\s+/g, ' ');
  await shot(page, 'keys-04-dialog-create-vault');
  report(
    'the dialog is Ori’s, says where the key goes, and offers to create a vault',
    /sends it only to reqres\.in, in the x-api-key header/.test(dialogText) &&
      /no vault yet/.test(dialogText),
    {
      dialog: dialogText.slice(0, 200)
    }
  );
  await dialog.locator('[data-plugin-key-value]').fill(KEY);
  const passwords = dialog.locator('input[type="password"]');
  await passwords.nth(1).fill(VAULT_PASSWORD);
  await dialog.locator('[data-plugin-key-save]').click();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  await teamItems(page).first().waitFor({ timeout: 20000 });
  const team = await teamItems(page).allTextContents();
  const stillSamePage = await page.evaluate(() => window.__oriNotReloaded === true);
  await pluginFrame(page)
    .locator('[data-team]')
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await page.waitForTimeout(800);
  await shot(page, 'keys-05-team-with-key');
  report(
    'after the key is added the page shows the data without Ori reloading',
    team.length > 0 && stillSamePage && (await banner(page).count()) === 0,
    {
      team: team.slice(0, 3).map(text => text.replace(/\s+/g, ' ').trim()),
      oriPageReloaded: !stillSamePage
    }
  );
  const vaults = await api('GET', '/api/vault/vaults');
  vaultId = (vaults.vaults || vaults.data?.vaults || [])[0]?.id || '';

  // 5. The key is in no frame message and nowhere in Ori's page.
  const messages = await frameMessages(page);
  const parentHTML = await page.content();
  report(
    'no frame message and no part of Ori’s page carries the key',
    messages.length > 0 && !messages.includes(KEY) && !parentHTML.includes(KEY),
    {
      framesMessages: messages.split('\n').length
    }
  );

  // 6. Locked vault: the request answers vault_locked and Ori shows Unlock.
  await api('POST', '/api/vault/lock?vault_id=' + encodeURIComponent(vaultId));
  const frame = await releasesFrame(page);
  const locked = frame
    ? await fetchFromPage(frame, {
        url: 'https://reqres.in/api/users?page=1',
        key: 'reqres',
        reuse_seconds: 3600
      })
    : null;
  await banner(page).waitFor({ timeout: 8000 });
  await page.waitForTimeout(500);
  const lockedBanner = await banner(page).getAttribute('data-plugin-key-banner');
  await shot(page, 'keys-06-unlock-banner');
  report(
    'a locked vault answers vault_locked, even with a reusable answer, and Ori shows Unlock',
    locked?.code === 'vault_locked' && lockedBanner === 'vault_locked',
    {
      answer: locked,
      banner: (await banner(page).textContent()).replace(/\s+/g, ' ').trim()
    }
  );

  // 7. Unlock on Ori's screen; the page loads its data again.
  await banner(page).locator('[data-plugin-key-banner-action]').click();
  await dialog.waitFor({ timeout: 8000 });
  await shot(page, 'keys-07-dialog-unlock');
  await dialog.locator('input[type="password"]').first().fill(VAULT_PASSWORD);
  await dialog.locator('[data-plugin-key-save]').click();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  await teamItems(page).first().waitFor({ timeout: 20000 });
  await pluginFrame(page)
    .locator('[data-team]')
    .scrollIntoViewIfNeeded()
    .catch(() => {});
  await page.waitForTimeout(500);
  await shot(page, 'keys-08-unlocked');
  report(
    'after unlocking, the page shows the data again',
    (await teamItems(page).count()) > 0 && (await banner(page).count()) === 0
  );

  // 8. Narrow layout of the banner and the dialog.
  await api('POST', '/api/vault/lock?vault_id=' + encodeURIComponent(vaultId));
  await page.setViewportSize({ width: 390, height: 844 });
  const narrowFrame = await releasesFrame(page);
  if (narrowFrame)
    await fetchFromPage(narrowFrame, { url: 'https://reqres.in/api/users?page=1', key: 'reqres' });
  await banner(page).waitFor({ timeout: 8000 });
  await banner(page).scrollIntoViewIfNeeded();
  await shot(page, 'keys-09-narrow-banner');
  await banner(page).locator('[data-plugin-key-banner-action]').click();
  await dialog.waitFor({ timeout: 8000 });
  await shot(page, 'keys-10-narrow-dialog');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1
  );
  await dialog.locator('input[type="password"]').first().fill(VAULT_PASSWORD);
  await dialog.locator('[data-plugin-key-save]').click();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  report('the banner and the dialog fit a narrow screen', !overflow);
  await page.setViewportSize({ width: 1440, height: 900 });

  // 9. The Plugins page shows the key as saved; Remove takes it away and the
  //    page is back to key_missing.
  await open(page, `${baseUrl}/plugins`);
  await keyRow.waitFor({ timeout: 8000 });
  await keyRow.scrollIntoViewIfNeeded();
  await shot(page, 'keys-11-plugins-row-set');
  const setState = await keyRow.getAttribute('data-plugin-key-state');
  await keyRow.locator('[data-plugin-action="key-remove"]').click();
  await page.waitForTimeout(1200);
  const afterRemove = await page
    .locator('[data-plugin-key-row="reqres"]')
    .first()
    .getAttribute('data-plugin-key-state');
  await shot(page, 'keys-12-plugins-row-removed');
  await open(page, releases);
  await banner(page).waitFor({ timeout: 15000 });
  const removedCode = await banner(page).getAttribute('data-plugin-key-banner');
  report(
    'the key can be removed on the Plugins page; the page is back to key_missing',
    setState === 'set' && afterRemove === 'missing' && removedCode === 'key_missing',
    {
      before: setState,
      after: afterRemove
    }
  );

  // 10. A refused request (an undeclared host) for the request record.
  await pluginFrame(page).locator('[data-try-undeclared]').click();
  await page.waitForTimeout(800);

  // 10b. The details page lists the requests, refused ones included, with no
  //      query string, no key and no body.
  await open(page, `${baseUrl}/plugins`);
  const recordToggle = page.locator(
    '[data-plugin-requests][data-plugin-name="dashboard-demo"] > summary'
  );
  await recordToggle.scrollIntoViewIfNeeded();
  await recordToggle.click();
  const recordRows = page.locator(
    '[data-plugin-requests][data-plugin-name="dashboard-demo"] [data-plugin-request]'
  );
  await recordRows.first().waitFor({ timeout: 8000 });
  await page.waitForTimeout(300);
  await shot(page, 'keys-14-request-record');
  const rowsText = (await recordRows.allTextContents()).map(text =>
    text.replace(/\s+/g, ' ').trim()
  );
  const recordAnswer = await api('GET', '/api/plugins/dashboard-demo/requests');
  const recordJSON = JSON.stringify(recordAnswer);
  const entries = recordAnswer.requests || [];
  report(
    'the details page lists the requests, refused ones included, without a query, key or body',
    entries.some(
      entry =>
        entry.host === 'reqres.in' &&
        entry.path === '/api/users' &&
        entry.key_attached &&
        entry.status === 200
    ) &&
      entries.some(entry => entry.code === 'host_not_declared' && entry.host === 'example.org') &&
      entries.some(entry => entry.code === 'key_missing') &&
      entries.some(entry => entry.code === 'vault_locked') &&
      !recordJSON.includes('?') &&
      !recordJSON.includes('page=1') &&
      !recordJSON.includes(KEY) &&
      !recordJSON.includes('george.bluth') &&
      rowsText.some(text => /Refused: host_not_declared/.test(text)),
    { entries: entries.length, sample: rowsText.slice(0, 4) }
  );

  // 11. Uninstalling with the vault locked deletes the key and says so.
  await api('PUT', '/api/plugins/dashboard-demo/keys/reqres', { value: KEY });
  await api('POST', '/api/vault/lock?vault_id=' + encodeURIComponent(vaultId));
  await open(page, `${baseUrl}/plugins`);
  await page.locator('[data-plugin-action="uninstall"][data-plugin-name="dashboard-demo"]').click();
  const toast = page.getByText(/Uninstalled dashboard-demo\./).first();
  await toast.waitFor({ timeout: 10000 });
  // The toast slides in from the right edge and leaves after 5 seconds:
  // capture it once it has arrived.
  await page.waitForTimeout(800);
  await shot(page, 'keys-13-uninstalled');
  const toastText = (await toast.textContent()).replace(/\s+/g, ' ').trim();
  await api('POST', '/api/vault/unlock', { vault_id: vaultId, vault_password: VAULT_PASSWORD });
  const records = await api(
    'GET',
    `/api/vault/records?vault_id=${encodeURIComponent(vaultId)}&type=plugin_key`
  );
  const left = (records.records || records.data?.records || records.items || []).length;
  report(
    'uninstalling with the vault locked deleted the key and said so',
    /Its key was deleted from your vault\./.test(toastText) && left === 0,
    {
      toast: toastText,
      pluginKeysLeft: left
    }
  );
} catch (error) {
  await shot(page, 'keys-error').catch(() => {});
  report('journey stopped', false, { error: String(error.message || error).split('\n')[0] });
} finally {
  if (serverLog) {
    const log = readFileSync(serverLog, 'utf8');
    report('no server log line carries the key', !log.includes(KEY), { bytes: log.length });
  }
  report('no unexpected failed requests', unexpected.length === 0, {
    unexpected: [...new Set(unexpected)].slice(0, 10),
    expected: [...new Set(expected)]
  });
  await browser.close();
}
process.exit(failed ? 1 : 0);
