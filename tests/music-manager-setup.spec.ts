import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { freshMusicDemo } from './helpers/music-demo';
import { installLocalCdn } from './helpers/offline-cdn';

// This journey consumes its own fresh HQ and model stand-in. Keep its
// opt-in separate from the First steps Music folder test.
const sandbox = process.env.ORI_MUSIC_MANAGER_SANDBOX;
test.skip(!sandbox, 'Requires an isolated split-profile Music demo');
test.describe.configure({ retries: 0, timeout: 180000 });

test('Add Base reviews Music and opens only the verified Base', async ({
  request,
  page,
  baseURL
}) => {
  const { model } = await freshMusicDemo(request, baseURL, sandbox!);
  try {
    await installLocalCdn(page);
    const shots = process.env.ORI_MUSIC_LINKS_SHOTS || 'tasks/evidence-manager-guided-base-setup';
    const shot = (name: string) =>
      page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' });
    const button = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: typeof name === 'string' });
    const plans: string[] = [];
    page.on('request', r => {
      if (r.url().endsWith('/personal-assistant/music-base')) plans.push(r.postDataJSON().action);
    });
    await page.goto('/?view=map');
    await expect(button('First steps')).toBeVisible();
    await button('Add Base').click();
    await button('Writing').click();
    await expect(page.locator('#addBaseDialog input')).toHaveValue('Writing');
    await shot('add-base');
    expect(plans).toEqual([]);
    await page.locator('#addBaseDialog [data-music-base]').focus();
    await page.keyboard.press('Enter');
    const wizard = page.locator('dialog.first-discovery[open]');
    await expect(wizard).toContainText('0 linked folders', { timeout: 35000 });
    await shot('plugin-review');
    expect(plans).toEqual(['review']);
    const options = '**/api/workspace-team-options';
    await page.route(options, async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), models: [] } });
    });
    await button(/^(Download & set up|Create) Base$/).click();
    const review = page.getByRole('dialog', { name: 'Meet your Base manager' });
    await expect(review).toContainText('connect a model', { ignoreCase: true });
    await expect(review.locator('button[type="submit"]')).toBeDisabled();
    expect(plans).toEqual(['review']);
    await shot('missing-model');
    await review.getByRole('button', { name: 'Back' }).click();
    await page.unroute(options);
    await button(/^(Download & set up|Create) Base$/).click();
    await expect(review).toContainText('Music Portfolio Manager');
    await expect(review.getByLabel('Name', { exact: true })).toHaveValue('Lyra');
    await shot('hire');
    await review.locator('button[type="submit"]').click();
    await expect(button('Set up my studio')).toBeVisible({ timeout: 85000 });
    await shot('welcome');
    await button('Set up my studio').click();
    await page.getByText('Why this step?', { exact: true }).click();
    const links = page.locator('dialog.music-links[open]');
    await expect(links).toContainText('Listing songs is optional');
    await expect(button('Ask Lyra')).toBeVisible();
    await shot('explain-folders');
    await button('Ask Lyra').click();
    await expect(page.locator('#personalAssistantPanel')).toBeVisible();
    await expect(page.locator('#personalAssistantPanelName')).toContainText('Lyra');
    await expect(page.locator('#personalAssistantInput')).toHaveValue('');
    await page.locator('#personalAssistantClose').click();
    await expect(button('Continue setup')).toBeVisible();
    expect(plans.at(-1)).toBe('create');
    await page.goto('/?view=map');
    await expect(button('First steps')).toBeVisible();
    await button('Add Base').click();
    await page.locator('#addBaseDialog [data-music-base]').click();
    await expect(button('Open Music Base')).toBeVisible();
    expect(plans.filter(action => action === 'create')).toHaveLength(1);
    await button('Open Music Base').click();
    await expect(button('Continue setup')).toBeVisible();
    const libraryPosts: unknown[] = [];
    page.on('request', r => {
      if (r.method() === 'POST' && r.url().includes('/assistant-program/library/'))
        libraryPosts.push({ action: r.url().split('/library/')[1], data: r.postDataJSON() });
    });
    const studio = page.locator('dialog.studio-preferences[open]');
    const heading = studio.locator('h2');
    const places = async () => (await (await request.get('/api/workspaces')).json()).workspaces;
    const base = (await places()).find((ws: { name: string }) => ws.name === 'Music Production');
    const profile = async () =>
      (await request.get('/api/workspaces/' + base.id + '/assistant-program/profile')).json();
    await page.setViewportSize({ width: 390, height: 844 });
    await button('Continue setup').click();
    await button('Skip folders').click();
    await expect(heading).toHaveText('What’s your main DAW for making music?');
    await expect(heading).toBeFocused();
    await expect(studio.getByLabel(/templates/)).toHaveCount(0);
    await studio.getByLabel(/main DAW/).selectOption('logic-pro');
    await shot('logic-main');
    await button('Continue').click();
    await expect(heading).toContainText('other DAWs');
    await expect(studio.getByRole('checkbox', { name: 'Logic Pro' })).toHaveCount(0);
    await button('Finish later').click();
    expect((await profile()).profile.studio_draft.daws).toMatchObject({
      primary: 'logic-pro',
      pending_others: true
    });
    await page.reload();
    await button('Continue setup').click();
    await expect(heading).toContainText('other DAWs');
    await button('Skip').click();
    await expect(heading).toContainText('project templates');
    await expect(studio).toContainText('Logic Pro');
    await expect(studio).not.toContainText('REAPER');
    await studio.getByLabel(/start songs from project templates/).selectOption('scratch');
    await button('Continue').click();
    await expect(heading).toContainText('reach for');
    await studio.getByRole('checkbox', { name: 'Loops' }).check();
    await button('Continue').click();
    await expect(heading).toContainText('usually start a song');
    await shot('workflow');
    await button('Skip').click();
    await button('Build a loop into a verse').click();
    await button('Review setup').click();
    await expect(heading).toContainText('Does this match');
    await expect(studio).toContainText('Logic Pro');
    await expect(studio).toContainText('Build a loop into a verse');
    await button('Edit Templates').click();
    await expect(heading).toContainText('project templates');
    await studio
      .getByLabel(/start songs from project templates/)
      .selectOption('wants_to_try_templates');
    await button('Continue').click();
    await expect(heading).toContainText('Does this match');
    await expect(studio).toContainText('I’d like to try them');
    await shot('logic-review');
    expect(await studio.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    // Removing the lead while the owner reviews must not turn a guided
    // confirmation into a solo save. The private draft survives the refusal.
    await page.route(
      '**/assistant-program/experience',
      async route => {
        const response = await route.fetch();
        const json = await response.json();
        delete json.experience.lead;
        await route.fulfill({ response, json });
      },
      { times: 1 }
    );
    await button('Confirm studio').click();
    await expect(studio.getByRole('alert')).toContainText('manager changed');
    expect((await profile()).studio_answers).toBeUndefined();
    await expect(studio.getByRole('alert')).toBeFocused();
    await expect(studio.getByRole('alert')).toBeInViewport({ ratio: 1 });
    expect(
      await studio.evaluate(
        dialog =>
          dialog.querySelector('[role="alert"]')!.getBoundingClientRect().bottom <=
          dialog.querySelector('footer')!.getBoundingClientRect().top
      )
    ).toBe(true);
    await shot('changed-manager');
    await button('Finish later').click();
    await expect(page.locator('.studio-welcome')).toContainText('You can continue setup anytime');
    await button('Continue setup').click();
    await expect(heading).toContainText('Does this match');
    await button('Confirm studio').click();
    await expect(studio).toBeHidden();
    await expect(button('Continue setup')).toHaveCount(0);
    expect((await profile()).studio_answers).toMatchObject({
      daws: { primary: 'logic-pro', apps: ['logic-pro'] },
      templates: { mode: 'wants_to_try_templates' },
      resources: { items: ['loops'] },
      goal: { text: 'Build a loop into a verse' }
    });
    // POST also serves the read-only list of workspace candidates.
    expect(libraryPosts).toEqual([{ action: 'roots/music', data: { source: 'workspaces' } }]);
    const roots = await request.get(
      '/api/workspaces/' + base.id + '/assistant-program/library/roots'
    );
    expect((await roots.json()).total_roots).toBe(0);
    expect(await places()).toHaveLength(2);
    const summary = page.locator('.studio-saved');
    await expect(summary).toContainText('Logic Pro · Interested in templates · Loops');
    await expect(summary).toContainText('Build a loop into a verse');
    await expect(button('Explore REAPER plugin')).toHaveCount(0);
    await summary.scrollIntoViewIfNeeded();
    await shot('logic-ready');
    await page.reload();
    await button('Edit studio setup').click();
    const editor = page.locator('dialog.studio-interview[open]');
    await editor.getByRole('button', { name: 'Edit Goal' }).click();
    await editor.getByLabel('My goal').fill('Arrange the second verse');
    await editor.getByRole('button', { name: 'Review', exact: true }).click();
    await editor.getByRole('button', { name: 'Confirm studio' }).click();
    await expect(summary).toContainText('Arrange the second verse');
    await button('Capture a song idea').click();
    await expect(page.getByLabel('Working title')).toBeVisible();
    await page.keyboard.press('Escape');
    expect(await places()).toHaveLength(2);
  } finally {
    await model.stop();
  }
});
