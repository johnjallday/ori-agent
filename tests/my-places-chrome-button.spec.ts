import { test, expect, chromium, type CDPSession, type Page } from '@playwright/test';
import { readFileSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

// Requires a recent Chrome for Testing with Extensions.triggerAction.
// Point ORI_PLACES_CHROME at that executable and ORI_UI_SANDBOX and
// PLAYWRIGHT_BASE_URL at a fresh wt demo. Only disposable profiles are used.
const executablePath = process.env.ORI_PLACES_CHROME;
const sandbox = process.env.ORI_UI_SANDBOX;
const evidence = 'tasks/evidence-my-places-chrome-button';
test.skip(!sandbox || !executablePath, 'Use the supervised Chrome demo only.');

type Tab = { url: string; targetId: string; embedderData?: { tabActive: boolean } };

// Chromium exposes toolbar popups as separate DevTools targets outside
// Playwright's page list. Exercise the actual popup without granting any
// site permissions in the test or replacing extension APIs with mocks.
async function toolbar(cdp: CDPSession, id: string, page: Page) {
  await page.bringToFront();
  const destination = page.url();
  const tabs = (await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] }))
    .targetInfos as Tab[];
  const active = tabs.find(t => t.url === destination && t.embedderData?.tabActive);
  expect(active).toBeTruthy();
  await (cdp as any).send('Extensions.triggerAction', { id, targetId: active!.targetId });
  const popup = async () =>
    (await cdp.send('Target.getTargets')).targetInfos.find(
      t => t.url === `chrome-extension://${id}/popup.html`
    );
  await expect.poll(popup).toBeTruthy();
  const { sessionId } = await cdp.send('Target.attachToTarget', {
    targetId: (await popup())!.targetId,
    flatten: false
  });
  let next = 0;
  async function command(method: string, params: Record<string, unknown>) {
    const message = { id: ++next, method, params };
    return new Promise<any>((accept, reject) => {
      function done(event: { sessionId: string; message: string }) {
        if (event.sessionId !== sessionId) return;
        const reply = JSON.parse(event.message);
        if (reply.id !== message.id) return;
        cleanup();
        if (reply.error) reject(new Error(reply.error.message));
        else accept(reply.result);
      }
      const cleanup = () => {
        clearTimeout(timer);
        cdp.off('Target.receivedMessageFromTarget', done);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(method + ' timed out'));
      }, 3000);
      cdp.on('Target.receivedMessageFromTarget', done);
      cdp
        .send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify(message) })
        .catch(error => {
          cleanup();
          reject(error);
        });
    });
  }
  const evaluate = async (expression: string) => {
    const reply = await command('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description);
    return reply.result.value;
  };
  return {
    text: () => evaluate('document.body?.innerText || ""'),
    click: async (selector: string) => {
      const el = `document.querySelector(${JSON.stringify(selector)})`;
      await expect
        .poll(() => evaluate(`Boolean(${el}?.offsetWidth && !${el}.disabled)`))
        .toBe(true);
      await evaluate(`setTimeout(()=>${el}.click(),0);true`);
    },
    close: async () => {
      await evaluate('setTimeout(()=>window.close(),0);true');
      await expect.poll(popup).toBeFalsy();
    },
    shot: async (name: string) => {
      const { data } = await command('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(evidence, name + '.png'), Buffer.from(data, 'base64'));
    }
  };
}

test('a chosen Home receives only the requested import or sanitized place draft', async ({
  baseURL,
  request
}) => {
  test.setTimeout(60000);
  expect(process.env.PLAYWRIGHT_BASE_URL).toBe(baseURL);
  expect(new URL(baseURL!).hostname).toBe('localhost');
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const settings = await (await request.get('/api/settings/workspace-root')).json();
  expect(settings.default_workspace_root).toBe(join(realpathSync(sandbox!), 'Ori Workspaces'));
  const snapshot = async () => (await (await request.get('/api/saved-links')).json()).places ?? [];
  expect(await snapshot()).toHaveLength(0);
  mkdirSync(evidence, { recursive: true });
  const folder = resolve('extensions/places/chrome');
  const context = await chromium.launchPersistentContext('', {
    executablePath,
    headless: true,
    baseURL,
    viewport: { width: 1320, height: 840 },
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--enable-unsafe-extension-debugging',
      '--disable-extensions-except=' + folder,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'
    ]
  });
  try {
    const home = await context.newPage();
    const cdp = await context.browser()!.newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: folder });
    await installLocalCdn(home);
    await skipOnboarding(home);
    const requests: string[] = [];
    home.on('request', req => requests.push(req.url(), req.postData() || ''));
    await home.goto('/');
    await expect(home.locator('[data-saved-links="library"]')).toBeVisible();
    const setup = await toolbar(cdp, id, home);
    await expect.poll(setup.text).toContain('Use this Ori tab');
    await setup.shot('connect');
    await setup.click('#connect');
    await expect.poll(setup.text).toContain('Connected.');
    await setup.close();
    const maps = await context.newPage();
    await maps.route('https://www.google.com/**', route =>
      route.fulfill({ body: 'No account or map data here.' })
    );
    await maps.goto('https://www.google.com/maps/@41,-72,10z?authuser=TEST_SECRET');
    const lists = await toolbar(cdp, id, maps);
    await expect.poll(lists.text).toContain('Bring over my lists');
    expect(await lists.text()).not.toContain('Save this place');
    await lists.shot('lists');
    await lists.click('#lists');
    const dialog = home.locator('#savedLinksModal');
    await expect(dialog.locator('[data-import] input[type=file]')).toBeVisible();
    await home.screenshot({ path: join(evidence, 'picker.png') });
    await home.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(await snapshot()).toHaveLength(0);
    expect(requests.join(' ')).not.toContain('TEST_SECRET');
    await maps.goto(
      'https://www.google.com/maps/u/3/place/June+Caf%C3%A9/@40.102,38.15,16z/data=!4m2!1s0x4a:0xbc?authuser=TEST_SECRET#PRIVATE'
    );
    // Stop the popup while the target tab is waiting. After the live
    // server responds the abandoned press must not populate a draft.
    const probe = '**/api/saved-links/connection';
    const interrupted = await toolbar(cdp, id, maps);
    const pending = home.waitForRequest(probe);
    let resume!: () => void;
    const wait = new Promise<void>(resolve => {
      resume = resolve;
    });
    await home.route(
      probe,
      async route => {
        await wait;
        await route.continue();
      },
      { times: 1 }
    );
    await interrupted.click('#place');
    await pending;
    await interrupted.close();
    const probeDone = home.waitForResponse(probe);
    resume();
    expect((await probeDone).status()).toBe(204);
    const single = async () => {
      const place = await toolbar(cdp, id, maps);
      await expect.poll(place.text).toContain('June Café');
      await place.shot('place');
      await place.click('#place');
      await expect(dialog.locator('#savedLinksPlace')).toBeChecked();
      await expect(dialog.locator('#savedLinksUrl')).toHaveValue(
        'https://www.google.com/maps?cid=188'
      );
      await expect(dialog.locator('#savedLinksName')).toHaveValue('June Café');
    };
    await home.emulateMedia({ colorScheme: 'dark' });
    await home.setViewportSize({ width: 390, height: 844 });
    await single();
    await expect(dialog.locator('#savedLinksName')).toBeFocused();
    await home.screenshot({ path: join(evidence, 'draft-narrow-dark.png') });
    await home.emulateMedia({ colorScheme: 'light' });
    await home.setViewportSize({ width: 1320, height: 840 });
    await home.screenshot({ path: join(evidence, 'draft.png') });
    await dialog.locator('[data-cancel]').click();
    await expect(dialog).toBeHidden();
    expect(await snapshot()).toHaveLength(0);
    await single();
    await dialog.locator('#savedLinksNote').fill('Keep my note');
    await home.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    const blocked = await toolbar(cdp, id, maps);
    await blocked.click('#place');
    await expect.poll(blocked.text).toContain('have a draft');
    await blocked.close();
    await home.bringToFront();
    await home.locator('[data-saved-links="save"]').click();
    await expect(dialog.locator('#savedLinksNote')).toHaveValue('Keep my note');
    const confirmed = home.waitForRequest(
      r => r.method() === 'POST' && r.url() === baseURL + '/api/saved-places'
    );
    await dialog.locator('[data-save]').click();
    expect((await confirmed).headers()['x-ori-saved-session']).toMatch(/^[a-f0-9]{64}$/);
    await expect(dialog.locator('.my-places-item')).toHaveCount(1);
    await home.screenshot({ path: join(evidence, 'saved.png') });
    await home.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await single();
    await dialog.locator('[data-save]').click();
    await expect(dialog.locator('[data-existing-show]')).toBeVisible();
    const kept = await snapshot();
    expect(kept).toHaveLength(1);
    expect(kept[0].note).toBe('Keep my note');
    expect(requests.join(' ')).not.toMatch(/TEST_SECRET|PRIVATE|40\.102|authuser/);
    const forget = await toolbar(cdp, id, maps);
    await forget.click('#forget');
    await expect.poll(forget.text).toContain('Disconnected.');
    expect(await forget.text()).not.toContain('Save this place');
    await forget.close();
    await home.bringToFront();
    await home.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    const again = await toolbar(cdp, id, home);
    await again.click('#connect');
    await expect.poll(again.text).toContain('Connected.');
    await again.close();
    await home.route(
      probe,
      route => route.fulfill({ status: 204, headers: { 'X-Ori-Saved-Session': 'a'.repeat(64) } }),
      { times: 1 }
    );
    const replaced = await toolbar(cdp, id, maps);
    await replaced.click('#place');
    await expect.poll(replaced.text).toContain('no longer available');
    await expect(dialog).toBeHidden();
    await replaced.close();
    const reset = await toolbar(cdp, id, home);
    await reset.click('#connect');
    await expect.poll(reset.text).toContain('Connected.');
    await reset.close();
    await home.reload();
    const stale = await toolbar(cdp, id, maps);
    await stale.click('#lists');
    await expect.poll(stale.text).toContain('no longer available');
    await expect(dialog).toBeHidden();
  } finally {
    await context.close();
  }
});
