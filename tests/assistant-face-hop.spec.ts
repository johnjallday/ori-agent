import { expect, test, type Page } from '@playwright/test';
import { confirmDefaultModelPreview } from './helpers/default-model-preview';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

// The hired assistant's face hops once on the Home a hire lands on
// (assistant-face.js, playHop in personal-assistant-panel.js). Every answer is
// stubbed:
//
//   ./scripts/e2e-fresh.sh tests/assistant-face-hop.spec.ts

const HOP_FLAG = 'ori:assistant-face-hop';

type World = { model: boolean; hired: boolean; fails: boolean; repair: string };

// A page of this origin that runs none of Ori's scripts, so a signal left in
// the tab can be read before Home takes it.
const ELSEWHERE = '/css/agent-avatar.css';

async function stub(page: Page, options: Partial<World> = {}): Promise<World> {
  const world: World = { model: true, hired: true, fails: false, repair: '', ...options };
  const model = () => ({
    status: world.model ? 'available' : 'not_configured',
    available: world.model
  });
  const relationship = () => ({
    state: world.repair ? 'repair_needed' : world.hired ? 'needs_hq' : 'needs_hire',
    repair_step: world.repair,
    hire_request_id: world.repair ? 'hire-hop' : '',
    state_version: 1,
    assistant_id: world.hired ? 'assistant-hop' : '',
    display_name: world.hired ? 'Atlas' : '',
    availability: { model: model() }
  });
  await installLocalCdn(page);
  await skipOnboarding(page);
  await page.route(/\/api\/personal-assistant$/, route =>
    world.fails
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({ json: { personal_assistant: relationship() } })
  );
  await page.route('**/api/personal-assistant/today', route =>
    route.fulfill({
      json: { today: { state: 'needs_hq', relationship_state: 'needs_hq', model: model() } }
    })
  );
  await page.route('**/api/providers', route =>
    route.fulfill({
      json: {
        providers: world.model
          ? [{ name: 'openai', display_name: 'OpenAI', available: true, ready: true }]
          : []
      }
    })
  );
  await page.route('**/api/settings/system-model', route =>
    route.fulfill({ json: { provider: '', model: '', configured: false } })
  );
  await page.route('**/api/settings/available-models*', route =>
    route.fulfill({
      json: { available: true, model_options: [{ id: 'm', label: 'Model A', recommended: true }] }
    })
  );
  await page.route('**/api/personal-assistant/hire', route => {
    world.hired = true;
    world.repair = '';
    return route.fulfill({ status: 201, json: { personal_assistant: relationship() } });
  });
  await page.route('**/api/personal-assistant/repair', route => {
    world.repair = '';
    return route.fulfill({ json: { personal_assistant: relationship() } });
  });
  await page.addInitScript(() => {
    (window as any).hops = 0;
    document.addEventListener('animationstart', event => {
      if (event.animationName === 'assistant-face-hop') (window as any).hops += 1;
    });
  });
  return world;
}

const face = (page: Page) => page.locator('#personalAssistantLauncherAvatar');
const hops = (page: Page) => page.evaluate(() => (window as any).hops as number);
const waiting = (page: Page) => page.evaluate(key => sessionStorage.getItem(key), HOP_FLAG);

// The hire's signal is set, and Home is not loaded yet.
async function hiredElsewhere(page: Page) {
  await page.goto(ELSEWHERE);
  await page.evaluate(key => sessionStorage.setItem(key, '1'), HOP_FLAG);
}

test('a hire with an AI hops once on Home, settles into the bob, and not on a reload', async ({
  page
}) => {
  await stub(page, { hired: false });
  await page.goto('/agents');
  await page.locator('#newAgentBtn').click();
  await page.locator('#createSubmit').click();
  await confirmDefaultModelPreview(page);
  await page.waitForURL(url => url.pathname === '/');
  await expect.poll(() => hops(page)).toBe(1);
  await expect(face(page)).not.toHaveClass(/assistant-face-hop/);
  expect(
    await face(page).evaluate(element =>
      element.getAnimations().map(animation => (animation as CSSAnimation).animationName)
    )
  ).toEqual(['assistant-face-bob']);
  expect(await waiting(page)).toBeNull();

  await page.reload();
  await expect(face(page)).toHaveAttribute('data-assistant-face', 'awake');
  await page.waitForTimeout(1200);
  expect(await hops(page)).toBe(0);
});

test('a hire with no AI lands still, and waking later has no hop', async ({ page }) => {
  const world = await stub(page, { hired: false, model: false });
  await page.goto('/agents');
  await page.locator('#newAgentBtn').click();
  await page.locator('#createSubmit').click();
  await page.waitForURL(url => url.pathname === '/');
  await expect(face(page)).toHaveAttribute('data-assistant-face', 'asleep');
  expect(await waiting(page)).toBeNull();
  world.model = true;
  await page.evaluate(() => (window as any).PersonalAssistantPanel.refresh().then(() => undefined));
  await expect(face(page)).toHaveAttribute('data-assistant-face', 'awake');
  await page.waitForTimeout(1200);
  expect(await hops(page)).toBe(0);
});

test('the hop waits while something covers the launcher', async ({ page }) => {
  await stub(page);
  await hiredElsewhere(page);
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const cover = document.createElement('div');
      cover.id = 'cover';
      cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0008';
      document.body.append(cover);
    });
  });
  await page.goto('/');
  await expect(face(page)).toHaveAttribute('data-assistant-face', 'awake');
  await page.waitForTimeout(1200);
  expect(await hops(page)).toBe(0);
  await page.evaluate(() => document.getElementById('cover')!.remove());
  await expect.poll(() => hops(page)).toBe(1);
});

test('a hop still waiting is not played after a reload', async ({ page }) => {
  await stub(page);
  await hiredElsewhere(page);
  await page.addInitScript(() => {
    // The first look at Home is from a background tab; the reload is not.
    const first = !sessionStorage.getItem('seen-home') && location.pathname === '/';
    if (location.pathname === '/') sessionStorage.setItem('seen-home', '1');
    Object.defineProperty(document, 'hidden', { get: () => first });
  });
  await page.goto('/');
  await expect(face(page)).toHaveAttribute('data-assistant-face', 'awake');
  expect(await hops(page)).toBe(0);
  await page.reload();
  await expect(face(page)).toHaveAttribute('data-assistant-face', 'awake');
  await page.waitForTimeout(1200);
  expect(await hops(page)).toBe(0);
});

for (const [name, repair, button, expected] of [
  ['the resume of a partial hire hops', 'profile', 'Finish setup', 1],
  ['a reconnect is not a hire, and does not hop', 'relationship_recovery', 'Reconnect assistant', 0]
] as const) {
  test(name, async ({ page }) => {
    await stub(page, { repair });
    await page.goto('/agents');
    await page.locator('#newAgentBtn').click();
    await page.getByRole('button', { name: button }).click();
    await page.waitForURL(url => url.pathname === '/');
    await expect(face(page)).toHaveAttribute('data-assistant-face', 'awake');
    if (expected) await expect.poll(() => hops(page)).toBe(expected);
    await page.waitForTimeout(1200);
    expect(await hops(page)).toBe(expected);
  });
}

test('the hop waits for a background tab to be looked at', async ({ page }) => {
  await stub(page);
  await hiredElsewhere(page);
  await page.addInitScript(() => {
    (window as any).away = true;
    Object.defineProperty(document, 'hidden', { get: () => (window as any).away });
  });
  await page.goto('/');
  await expect(face(page)).toHaveAttribute('data-assistant-face', 'awake');
  await page.waitForTimeout(1200);
  expect(await hops(page)).toBe(0);
  await page.evaluate(() => {
    (window as any).away = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => hops(page)).toBe(1);
});

test('the hop is dropped, not saved up, when it cannot be right', async ({ page }) => {
  const world = await stub(page);
  // Reduce Motion.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await hiredElsewhere(page);
  await page.goto('/');
  await expect.poll(() => waiting(page)).toBeNull();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForTimeout(800);
  expect(await hops(page)).toBe(0);
  // A status that could not be read.
  world.fails = true;
  await hiredElsewhere(page);
  await page.goto('/');
  await expect.poll(() => waiting(page)).toBeNull();
  world.fails = false;
  // Another page first: Home is a later visit by then.
  await hiredElsewhere(page);
  await page.goto('/agents');
  await expect.poll(() => waiting(page)).toBeNull();
});
