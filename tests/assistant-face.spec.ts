import { expect, test, type Locator, type Page } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

// Whether the hired assistant can think, shown around its face
// (assistant-face.js): the hire form, Home's launcher, the chat's header.
// Every answer is stubbed, so this runs on any demo server and changes nothing:
//
//   ./scripts/e2e-fresh.sh tests/assistant-face.spec.ts

const OPENAI = { name: 'openai', display_name: 'OpenAI', available: true, ready: true };
const OLLAMA_OFF = { name: 'ollama', display_name: 'Ollama', available: true, ready: false };

async function motions(locator: Locator): Promise<{ name: string; time: number; state: string }[]> {
  return locator.evaluate(element =>
    element.getAnimations().map(animation => ({
      name: (animation as CSSAnimation).animationName,
      time: Number(animation.currentTime),
      state: animation.playState
    }))
  );
}

async function openHireForm(
  page: Page,
  options: {
    providers?: unknown[];
    keyAccepted?: boolean;
    defaultModel?: string;
    fail?: boolean;
  } = {}
) {
  const world = { providers: options.providers ?? [] };
  await installLocalCdn(page);
  await skipOnboarding(page);
  await page.route(/\/api\/personal-assistant$/, route =>
    route.fulfill({
      json: {
        personal_assistant: {
          state: 'needs_hire',
          state_version: 1,
          availability: { model: { status: 'not_configured', available: false } }
        }
      }
    })
  );
  await page.route('**/api/providers', route =>
    options.fail
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({ json: { providers: world.providers } })
  );
  await page.route('**/api/settings/system-model', route =>
    route.fulfill({
      json: options.defaultModel
        ? { provider: 'ollama', model: options.defaultModel, configured: true }
        : { provider: '', model: '', configured: false }
    })
  );
  await page.route('**/api/settings/available-models*', route =>
    route.fulfill({
      json: {
        available: true,
        model_options: [
          { id: 'model-a', label: 'Model A', recommended: true },
          { id: 'model-b', label: 'Model B' }
        ]
      }
    })
  );
  await page.route('**/api/api-key', async route => {
    if (!options.keyAccepted)
      return route.fulfill({ status: 400, json: { code: 'key_refused', error: 'refused' } });
    world.providers = [OPENAI];
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/agents');
  await page.locator('#newAgentBtn').click();
  await expect(page.locator('#cr-who')).toBeVisible();
  return page.locator('#cr-who');
}

async function saveKey(page: Page) {
  await page.getByRole('radio', { name: /I have a key/ }).check();
  await page.locator('#cr-model-key-openai').fill('made-up-key');
  await page.locator('#cr-model-save-key').click();
}

test.describe('the face in the hire form', () => {
  test('is asleep with no AI, and a saved key wakes it where it stands', async ({ page }) => {
    const who = await openHireForm(page, { keyAccepted: true });
    await expect(who).toHaveAttribute('data-assistant-face', 'asleep');
    await expect(page.locator('#cr-think')).toContainText('can’t think yet');
    await page.locator('#cr-name').fill('Atlas');
    await page.locator('#cr-appearance-mode-generated').check();
    await expect(who).toHaveAttribute('data-assistant-face', 'asleep');

    await saveKey(page);
    await expect(who).toHaveAttribute('data-assistant-face', 'awake');
    await expect(page.locator('#cr-think')).toHaveText('Atlas will think with Model A.');
    await expect(page.locator('#cr-name')).toHaveValue('Atlas');
    await expect(page.locator('#cr-appearance-mode-generated')).toBeChecked();
    await expect(who.locator('.agent-avatar__initials')).toBeVisible();
  });

  test('stays asleep while a key is checked and refused', async ({ page }) => {
    const who = await openHireForm(page);
    await expect(who).toHaveAttribute('data-assistant-face', 'asleep');
    await who.evaluate(element => {
      new MutationObserver(() => {
        element.dataset.changes = String(Number(element.dataset.changes || 0) + 1);
      }).observe(element, { attributeFilter: ['data-assistant-face'] });
    });
    await saveKey(page);
    await expect(page.locator('#cr-model-key-error')).toBeVisible();
    await expect(who).toHaveAttribute('data-assistant-face', 'asleep');
    expect(await who.getAttribute('data-changes')).toBeNull();
  });

  test('holds still while the name is typed, and a redraw never starts the bob over', async ({
    page
  }) => {
    const who = await openHireForm(page, { providers: [OPENAI] });
    await expect(who).toHaveAttribute('data-assistant-face', 'awake');
    await expect.poll(async () => (await motions(who))[0]?.time ?? 0).toBeGreaterThan(600);

    const name = page.locator('#cr-name');
    await name.focus();
    await name.pressSequentially('abc');
    const typed = (await motions(who))[0];
    expect(typed).toMatchObject({ name: 'assistant-face-bob', state: 'paused' });
    expect(typed.time).toBeGreaterThan(600);
    await expect(name).toBeFocused();
    await expect.poll(async () => (await motions(who))[0].state).toBe('running');
    expect((await motions(who))[0].time).toBeGreaterThanOrEqual(typed.time);

    // Another choice draws the whole editor again, and the picture still follows.
    const before = (await motions(who))[0].time;
    await page.locator('#cr-appearance-mode-generated').check();
    expect((await motions(who))[0].time).toBeGreaterThanOrEqual(before);
    await expect
      .poll(() =>
        who
          .locator('.agent-avatar__initials')
          .evaluate(element => new DOMMatrix(getComputedStyle(element).transform).f)
      )
      .toBeLessThan(-1);
  });

  test('is asleep for a model whose local AI is not running', async ({ page }) => {
    const who = await openHireForm(page, {
      providers: [OPENAI, OLLAMA_OFF],
      defaultModel: 'model-a'
    });
    await expect(page.locator('#cr-think')).toContainText('once Ollama is running');
    await expect(who).toHaveAttribute('data-assistant-face', 'asleep');
  });

  test('shows neither state when the picker could not load', async ({ page }) => {
    const who = await openHireForm(page, { fail: true });
    await expect(page.locator('#cr-think')).toContainText('could not check');
    await expect(who).not.toHaveAttribute('data-assistant-face');
  });

  test('leaves nothing on the ordinary form', async ({ page }) => {
    await openHireForm(page, { providers: [OPENAI] });
    await page.locator('#cr-standard-form').click();
    await expect(page.locator('#cr-who')).toHaveCount(0);
    await expect(page.locator('#createAgentBtn')).toBeVisible();
    await expect(page.locator('#addAgentModal [data-assistant-face]')).toHaveCount(0);
  });

  test('moves nothing under Reduce Motion and still tells the two apart', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const who = await openHireForm(page, { keyAccepted: true });
    await expect(who).toHaveAttribute('data-assistant-face', 'asleep');
    const look = () =>
      who.locator('.appearance-editor__preview-frame').evaluate(element => ({
        ring: getComputedStyle(element).boxShadow,
        words: getComputedStyle(element, '::after').content,
        filter: getComputedStyle(element.querySelector('.agent-avatar')!).filter
      }));
    const asleep = await look();
    expect(asleep.words).toContain('z z');
    expect(await motions(who)).toEqual([]);
    await saveKey(page);
    await expect(who).toHaveAttribute('data-assistant-face', 'awake');
    const awake = await look();
    expect(awake.words).not.toContain('z z');
    expect(awake.ring).not.toBe(asleep.ring);
    expect(awake.filter).toBe('none');
    expect(await motions(who)).toEqual([]);
  });
});
