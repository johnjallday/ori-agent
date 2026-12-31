import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshMusicDemo } from './helpers/music-demo';
import { confirmBaseManagers } from './helpers/base-managers';
import { installLocalCdn } from './helpers/offline-cdn';

// Run only on a fresh split-profile demo with LM_STUDIO_BASE_URL pointing
// to the local stand-in. Reviewed mode installs only in that disposable demo.
const sandbox = process.env.ORI_MUSIC_LINKS_SANDBOX;
test.skip(!sandbox, 'Requires an isolated Music setup demo');
test.describe.configure({ retries: 0, timeout: 180000 });
let model: Awaited<ReturnType<typeof freshMusicDemo>>['model'];
test.afterAll(async () => {
  await model?.stop();
});
test('First steps creates one empty Music Base, then the owner links selected folders', async ({
  request,
  page,
  baseURL
}) => {
  const demo = await freshMusicDemo(request, baseURL, sandbox!);
  model = demo.model;
  const { home } = demo;
  const files = ['Music/Night', 'Studio/Dawn'];
  for (const song of files) {
    mkdirSync(join(home, song));
    writeFileSync(join(home, song, 'mix.rpp'), 'unchanged', { flag: 'wx' });
  }
  await installLocalCdn(page);
  const manual = process.env.ORI_MUSIC_LINKS_MANUAL === '1';
  const dark = process.env.ORI_MUSIC_LINKS_DARK === '1';
  if (dark) await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  page.setDefaultTimeout(12000);
  const scans: string[] = [];
  const plans: string[] = [];
  const changes: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => {
    if (
      r.url().endsWith('/personal-assistant/everyday-folders') &&
      r.postDataJSON().action === 'scan'
    )
      scans.push('scan');
    if (r.url().endsWith('/personal-assistant/music-base')) plans.push(r.postDataJSON().action);
    if (r.method() === 'POST' && r.url().includes('/library/'))
      changes.push(new URL(r.url()).pathname.split('/library/')[1]);
  });
  const shot = async (name: string) => {
    const dialog = page.locator('dialog.home-review[open]');
    if (await dialog.isVisible())
      expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    return page.screenshot({
      path: join(
        process.env.ORI_MUSIC_LINKS_SHOTS || 'tasks/evidence-music-studio-onboarding',
        (dark ? 'dark-' : '') + (manual ? 'manual-' : '') + name + '.png'
      ),
      animations: 'disabled'
    });
  };
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' });
  await page.goto('/?view=map');
  await button('First steps').click();
  await button('Other first steps').click();
  const wizard = page.locator('dialog.first-discovery[open]');
  if (manual) {
    await button('Choose without scanning').click();
    await wizard.getByRole('checkbox', { name: 'Making music' }).check();
    await wizard.getByRole('checkbox', { name: 'Building software' }).check();
    await button('Review 2 choices').click();
  } else {
    await wizard.getByRole('button', { name: /^Discover on my/ }).click();
    await button('Allow one scan').click();
    await expect(wizard).toContainText('REAPER', { timeout: 20000 });
    await button('Clear all').click();
    await wizard.getByRole('checkbox', { name: /^Music Production/ }).check();
    await button('Review 1 choice').click();
  }
  await expect(wizard).toContainText('0 linked folders', { timeout: 60000 });
  await shot('01-setup');
  expect(plans).toEqual(['review']);
  const proceed = button(/^(Download & set up (Base|my map)|Create (Base|2 Bases))$/);
  const downloading = (await proceed.textContent())?.includes('Download');
  if (downloading) {
    // A network failure cannot silently fall back to an ordinary workspace.
    await page.route(
      '**/api/personal-assistant/music-base',
      async route => {
        expect(route.request().postDataJSON().action).toBe('install');
        await route.fulfill({ status: 502, json: { message: 'Interrupted download' } });
      },
      { times: 1 }
    );
    await proceed.click();
    await confirmBaseManagers(page, manual ? 2 : 1);
    await expect(wizard).toContainText('Interrupted download', { timeout: 60000 });
    expect(plans).toEqual(['review', 'install', 'review']);
    const saved = (await (await request.get('/api/workspaces')).json()).workspaces;
    expect(saved).toHaveLength(manual ? 2 : 1);
    if (manual) expect(saved.some((ws: any) => ws.name === 'Software Development')).toBe(true);
  }
  await proceed.click();
  await confirmBaseManagers(page, manual && !downloading ? 2 : 1);
  await expect(wizard).toContainText(manual ? 'Meet your team' : 'Meet your manager', {
    timeout: 85000
  });
  await expect(wizard).toContainText('Joined Music Production');
  await shot('02-manager');
  expect(plans.at(-1)).toBe('create');
  const workspaces = (await (await request.get('/api/workspaces')).json()).workspaces;
  const base = workspaces.find((w: any) => w.name === 'Music Production');
  expect(base.kind).toBe('group');
  const studio = page.locator('dialog.studio-preferences[open]');
  const profile = async () =>
    (await request.get('/api/workspaces/' + base.id + '/assistant-program/profile')).json();
  const roots = async () =>
    await (
      await request.get('/api/workspaces/' + base.id + '/assistant-program/library/roots')
    ).json();
  expect(await roots()).toMatchObject({ initialized: true, total_roots: 0 });
  expect(changes).toEqual([]);
  await button('Working style').click();
  await expect(wizard).toContainText('Which reply', { timeout: 25000 });
  await button('Skip for now').click();
  await page.locator('.first-start').filter({ hasText: 'Music Production' }).click();
  await page.waitForURL('**/workspaces/' + encodeURIComponent(base.folder_slug) + '?mode=details');
  await expect(button('Set up my studio')).toBeVisible();
  await expect(page.locator('.music-add > summary')).toBeVisible();
  await expect(button('Link folders')).toBeVisible();
  await expect(page.locator('[data-studio-overview]')).not.toBeVisible();
  await expect(page.locator('.home-experience')).not.toContainText('Recently saved');
  await expect(page.locator('html')).toHaveAttribute('data-bs-theme', dark ? 'dark' : 'light');
  await shot('03-empty');
  if (dark) {
    await page.setViewportSize({ width: 390, height: 844 });
    await button('Set up my studio').scrollIntoViewIfNeeded();
    await shot('03-mobile');
  }
  if (manual) {
    expect(workspaces).toHaveLength(3);
    await expect(page.locator('.home-experience-lead')).toContainText('Lyra');
    await expect(page.locator('.home-experience [data-cmd-group-template-setup]')).toBeHidden();
    await button('Set up my studio').focus();
    await page.keyboard.press('Enter');
    const dialog = page.locator('dialog.music-links[open]');
    await expect(dialog).toContainText('Workspaces');
    await expect(dialog.getByRole('button', { name: 'Suggested' })).toHaveCount(0);
    await dialog.getByRole('button', { name: /^This (Mac|computer)/ }).click();
    await shot('04-picker');
    await page.keyboard.press('Escape');
    await expect(button('Continue setup')).toBeVisible();

    // An older Base may already have projects, with no initialized list.
    // Refusing initialization must still leave the profile usable.
    await button('Files').click();
    await button('Overview').click();
    const api = '**/assistant-program/';
    await page.route(
      api + 'library/roots',
      route =>
        route.fulfill({ json: { provider_read_only: false, initialized: false, roots: [] } }),
      { times: 1 }
    );
    await page.route(
      api + 'library/initialize/review',
      route => route.fulfill({ json: { home_id: base.id, token: 'preview', linked_count: 1 } }),
      { times: 1 }
    );
    await button('Continue setup').click();
    await expect(dialog).toContainText('Review the existing projects');
    await shot('04a-existing');
    await button('Skip folders').click();
    await expect(studio).toBeVisible();
    await page.goBack();
    await expect(studio).toBeHidden();
    await expect(button('Files')).toHaveAttribute('aria-pressed', 'true');
    expect(changes).not.toContain('initialize/commit');
    await button('Overview').click();

    // Exercise withdrawn template picks and an explicit no-preference draft
    // over older song defaults without saving fixture data to the demo.
    const before = await profile();
    const overlay = {
      defaults: { tempo_bpm: 100 },
      studio_draft: {
        daws: { apps: ['reaper'], primary: 'reaper' },
        resources: { no_preference: true },
        templates: { mode: 'preferred', picks: [{ key: 'gone', use: 'Vocal' }] },
        workflow: { no_preference: true }
      }
    };
    await page.route(
      api + 'profile',
      route => route.fulfill({ json: { ...before, profile: overlay } }),
      { times: 1 }
    );
    await button('Continue setup').click();
    await expect(studio).toContainText('A saved template is unavailable');
    await button('Skip').click();
    await expect(studio.getByRole('alert')).toContainText('Choose another template answer');
    await button('Continue').click();
    await expect(studio.getByRole('alert')).toContainText('Choose another template answer');
    await expect(studio.getByRole('heading')).toContainText('project templates');
    await expect(studio.getByLabel('Tempo (BPM)')).toHaveCount(0);
    await button('Finish later').click();
    await expect(studio).toBeHidden();
    await expect(page.locator('.studio-welcome')).toContainText('You can continue setup anytime');
    expect((await profile()).revision).toBe(before.revision);
    await button('Continue setup').click();
    await expect(studio).toBeVisible();
    await shot('04a-skip-studio');
    // A managed studio asks each question separately.
    for (let i = 0; i < 5; i++) {
      const title = await studio.getByRole('heading').innerText();
      await button('Skip').click();
      await expect(studio.getByRole('heading')).not.toHaveText(title);
      await expect(studio).toBeVisible();
      if (await button('Skip goal').isVisible()) break;
    }
    await expect(button('Skip goal')).toBeVisible();
    await shot('04b-skip-goal');
    await button('Skip goal').click();
    await expect(studio).toContainText('No preference');
    await button('Confirm studio').click();
    await expect(button('Link folders')).toBeVisible();
    await expect(button('Explore REAPER plugin')).toHaveCount(0);
    await expect
      .poll(async () => (await profile()).studio_answers?.daws?.no_preference, { timeout: 15000 })
      .toBe(true);
    expect(scans).toEqual([]);
    expect((await roots()).total_roots).toBe(0);
    expect(errors).toEqual([]);
    return;
  }
  await expect(page.locator('.home-experience-lead')).toContainText('Lyra');
  expect(scans).toEqual(['scan']);
  await page.locator('.music-add > summary').click();
  await button(/^Song idea/).click();
  await page.getByLabel('Working title').fill('Blue hour');
  await page.getByLabel('First idea (optional)').fill('Record a scratch vocal');
  await shot('03a-idea');
  await button('Save idea').click();
  const idea = page.getByRole('button', { name: /^Blue hour/ });
  await expect(idea).toBeFocused({ timeout: 15000 });
  const noteID = (await idea.getAttribute('data-home-press'))!.replace('collected-', '');
  const note = await (await request.get('/api/notes/' + noteID)).json();
  expect(note.note || note).toMatchObject({
    workspace_id: base.id,
    name: 'Blue hour',
    content: 'Record a scratch vocal'
  });
  expect((await roots()).total_roots).toBe(0);
  await button('Set up my studio').click();
  const links = page.locator('dialog.music-links[open]');
  await expect(links).toContainText('Studio');
  // A folder-backed workspace is still its own workspace after a link.
  const hq = workspaces.find((w: any) => w.id !== base.id).id;
  const everyday = async (action: string, selected?: Record<string, string>) => {
    return page.evaluate(
      async data => {
        const res = await fetch('/api/personal-assistant/everyday-folders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });
        if (!res.ok) throw Error(await res.text());
        return (await res.json()).folders.find((f: any) => f.key === 'downloads');
      },
      { hq, action, selected }
    );
  };
  const downloads = await everyday('review');
  const anchored = await everyday('setup', { downloads: downloads.review });
  expect(anchored.added).toBe(true);
  await links.getByRole('button', { name: 'Workspaces' }).click();
  await links.getByRole('checkbox', { name: /Downloads/ }).check();
  await button('Review 1 folder').click();
  await links.getByRole('checkbox', { name: /List songs now/ }).uncheck();
  await button('Link 1 folder').click();
  await expect(studio).toBeVisible();
  await expect(studio).toContainText('List songs later');
  await page.keyboard.press('Escape');
  await expect(button('Manage folders')).toBeVisible();
  expect((await roots()).total_roots).toBe(1);
  expect(changes.some(p => p.includes('scans/'))).toBe(false);
  await button('Manage folders').click();
  await expect(links).toContainText('Not listed yet');
  await links.getByRole('button', { name: 'List songs' }).click();
  await links.getByRole('button', { name: 'List songs' }).click();
  await expect(links).toBeHidden();
  await button('Manage folders').click();
  await expect(links).toContainText('Songs listed');
  await button('Unlink').click();
  await expect(links).toContainText('No files or workspaces will be deleted');
  await button('Unlink folder').click();
  await expect(button('Manage folders')).toHaveCount(0);
  await expect(button('Continue setup')).toBeVisible();
  expect((await everyday('review')).workspace_id).toBe(anchored.workspace_id);
  await button('Continue setup').click();
  await expect(studio).toBeVisible();
  await button('Back').click();
  await expect(links).toContainText('Studio');
  await links.getByRole('checkbox', { name: /Music/ }).check();
  await links.getByRole('checkbox', { name: /Studio/ }).check();
  await links.getByRole('button', { name: 'Workspaces' }).click();
  await links.getByRole('button', { name: 'Suggested' }).click();
  await expect(links.getByRole('checkbox', { name: /Studio/ })).toBeChecked();
  await shot('04-choose');
  await button('Review 2 folders').click();
  await shot('05-review');
  await page.setViewportSize({ width: 390, height: 800 });
  await shot('05a-mobile');
  expect(await links.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (!dark) await page.setViewportSize({ width: 1280, height: 720 });
  expect((await roots()).roots.filter((r: any) => !r.revoked_at)).toHaveLength(0);
  await button('Link & list songs').click();
  await expect(links).toBeHidden({ timeout: 30000 });
  const active = page.locator('dialog.home-active-songs[open]');
  const selected = active
    .locator('[data-song]')
    .filter({ hasText: 'Dawn' })
    .locator('input[data-pick]');
  await expect(studio).toBeVisible();
  await expect(active).toHaveCount(0);
  await button('Finish later').click();
  await expect(page.locator('.home-experience')).toContainText('2 songs');
  await expect(button('Review REAPER plugin')).toHaveCount(0);
  await page.reload();
  // Exercise real cursors with the two files, interrupting the first attempt.
  const pages = '**/assistant-program/library/projects?*';
  let interrupted = false;
  await page.route(pages, async route => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has('folder_sections') || url.searchParams.has('status'))
      return route.continue();
    if (!interrupted && url.searchParams.has('cursor')) {
      interrupted = true;
      return route.fulfill({ status: 503, json: { message: 'Interrupted listing' } });
    }
    url.searchParams.set('page_size', '1');
    return route.continue({ url: url.href });
  });
  const writesBeforePicking = changes.length;
  await button(/^Choose active songs/).click();
  const all = active.getByRole('checkbox', { name: 'Select all', exact: true });
  const picks = active.locator('input[data-pick]');
  await expect(picks).toHaveCount(1);
  await all.click();
  await expect(active.locator('.active-songs-count [role="alert"]')).not.toBeEmpty();
  await expect(picks).not.toBeChecked();
  await expect(button('Review changes')).toBeDisabled();
  await all.click();
  await expect(active.locator('input[data-pick]:checked')).toHaveCount(2);
  await page.unroute(pages);
  await expect(all).toBeChecked();
  for (const song of files)
    await expect(active.getByText(join(home, song, 'mix.rpp'), { exact: true })).toBeVisible();
  await shot('06-all');
  await all.uncheck();
  await expect(button('Review changes')).toBeDisabled();
  await selected.check();
  await expect(all).toHaveJSProperty('indeterminate', true);
  const filter = active.getByLabel('Filter loaded songs');
  await filter.fill('no such path');
  const matches = active.getByRole('checkbox', { name: /^Select matches/ });
  await expect(matches).toBeDisabled();
  await filter.fill('music/night/');
  await expect(active.locator('[data-song]:visible')).toHaveCount(1);
  await matches.check();
  await expect(active).toContainText('2 of 2 selected');
  await matches.uncheck();
  await filter.clear();
  await expect(selected).toBeChecked();
  await expect(active).toContainText('1 of 2 selected');
  await shot('06-songs');
  await button('Review changes').click();
  await expect(active.locator('.active-songs-review')).toContainText(
    join(home, 'Studio/Dawn/mix.rpp')
  );
  await expect(active.locator('.active-songs-review')).not.toContainText('Night');
  await expect(active.locator('.active-songs-review')).not.toContainText('Create workspace');
  await expect(active.locator('.active-songs-create input')).not.toBeChecked();
  await shot('06-song-review');
  expect(changes).toHaveLength(writesBeforePicking);
  await button('Save changes').click();
  await expect(button(/^Change active songs/)).toBeVisible();
  await button('Continue setup').click();
  await expect(studio).toBeVisible();
  await expect(studio.getByLabel(/main DAW/)).toHaveValue('');
  await shot('06a-studio');
  await button('Use REAPER').click();
  await button('Continue').click();
  await studio.getByRole('checkbox', { name: 'No other DAWs' }).check();
  await button('Continue').click();
  await studio.getByLabel(/start songs from project templates/).selectOption('uses_templates');
  await button('Continue').click();
  await expect(studio.locator('h2')).toContainText('reach for');
  await button('Skip').click();
  await studio.getByLabel('Tempo (BPM)').fill('96');
  await button('Continue').click();
  await button('Prepare a rough mix').click();
  const goal = studio.getByLabel('Session goal');
  await expect(goal).toHaveValue('Prepare a rough mix');
  await goal.fill('Prepare the Dawn mix');
  await shot('06b-goal');
  await button('Finish later').click();
  await expect(studio).toBeHidden();
  const draft = await profile();
  expect(draft.studio_answers).toBeUndefined();
  expect(draft.profile.studio_draft.goal.text).toBe('Prepare the Dawn mix');
  await page.reload();
  await button('Continue setup').click();
  await expect(goal).toHaveValue('Prepare the Dawn mix');
  await button('Review setup').click();
  await expect(studio).toContainText('Already saved');
  await expect(studio).toContainText('2 songs listed');
  await expect(studio).not.toContainText('Active songs');
  await expect(studio).toContainText('Studio draft');
  await button('Edit Goal').click();
  const finalGoal = 'Balance the Dawn vocals';
  await goal.fill(finalGoal);
  await button('Review setup').click();
  await expect(studio).toContainText(finalGoal);
  await studio.getByText(finalGoal, { exact: true }).scrollIntoViewIfNeeded();
  await shot('06c-review');
  await button('Confirm studio').click();
  await expect(studio).toBeHidden();
  await expect(button('Continue setup')).toHaveCount(0);
  const confirmed = await profile();
  expect(confirmed.studio_answers).toMatchObject({
    daws: { primary: 'reaper' },
    templates: { mode: 'uses_templates' },
    goal: { text: finalGoal }
  });
  expect(confirmed.profile.templates).toBeUndefined();
  expect(confirmed.profile.studio_draft).toBeUndefined();
  await expect(page.locator('.studio-saved')).toContainText(finalGoal);
  await expect(page.locator('.studio-saved')).toContainText('96 BPM');
  await expect(button('Plan your next session')).toBeVisible();
  await page.locator('.studio-saved').evaluate(el => el.scrollIntoView({ block: 'center' }));
  await shot('06c-saved');
  const offer = button('Explore REAPER plugin');
  await expect(offer).toBeVisible();
  await offer.scrollIntoViewIfNeeded();
  await shot('06e-ready');
  await offer.click();
  const introduction = page.locator('dialog.music-plugin[open]');
  await expect(introduction).toContainText('grants neither permission');
  await shot('06f-plugin');
  await introduction.getByRole('button', { name: 'Maybe later' }).click();
  await expect(offer).toHaveCount(0);
  await page.reload();
  await expect(button(/^Plan a session/)).toBeVisible();
  await expect(offer).toHaveCount(0);
  if (dark) await page.setViewportSize({ width: 1280, height: 800 });
  await button(/^Plan a session/).click();
  const plan = page.locator('dialog.home-review[open]');
  if (await plan.getByRole('button', { name: 'Dawn' }).isVisible())
    await plan.getByRole('button', { name: 'Dawn' }).click();
  await expect(plan.getByLabel('Session goal')).toHaveValue(finalGoal);
  await shot('06d-session');
  await button('Review plan').click();
  await button('Save session plan').click();
  await expect(plan).toBeHidden();
  expect((await (await request.get('/api/workspaces')).json()).workspaces).toHaveLength(3);
  for (const song of files)
    expect(readFileSync(join(home, song, 'mix.rpp'), 'utf8')).toBe('unchanged');
  expect(errors).toEqual([]);
  const modal = page.locator('#specialistSetupJourneyModal');
  // Overview reads itself again after the plan; a press before that is dropped.
  await expect(button(/^Write recap/)).toBeVisible();
  await button(/^Change active songs/).click();
  const night = active
    .locator('[data-song]')
    .filter({ hasText: 'Night' })
    .locator('input[data-pick]');
  await expect(all).toHaveJSProperty('indeterminate', true);
  await all.check();
  await expect(night).toBeChecked();
  await active.locator('.active-songs-create input').check();
  await button('Review changes').click();
  await active.getByRole('button', { name: 'Review REAPER plugin' }).click({ timeout: 10000 });
  await expect(modal.getByRole('button', { name: 'Install', exact: true })).toBeVisible({
    timeout: 60000
  });
  await modal.locator('#specialistSetupJourneyClose').click();
  await expect(selected).toBeChecked();
  await expect(night).toBeChecked();
  await active.locator('button.btn-close').click();
  await expect(active).toBeHidden();
  expect((await (await request.get('/api/workspaces')).json()).workspaces).toHaveLength(3);
  await button('Manage folders').click();
  await expect(links).toContainText('Songs listed');
  await shot('07-manage');
  await expect(links.getByRole('button', { name: 'Review REAPER plugin' })).toHaveCount(0);
  await links.getByRole('button', { name: 'Done' }).click();
  await page.locator('[data-assistant-program-entry]').click();
  const settings = page.getByRole('link', { name: 'Explore REAPER plugin' });
  await expect(page.locator('#studioSetup')).toContainText(finalGoal);
  await page.locator('#studioSetup').getByRole('button', { name: 'Edit studio setup' }).click();
  await expect(page.locator('dialog.studio-interview[open]')).toContainText(finalGoal);
  await page
    .locator('dialog.studio-interview[open]')
    .getByRole('button', { name: 'Close' })
    .click();
  await settings.scrollIntoViewIfNeeded();
  await shot('07a-settings');
  await settings.click();
  await expect(introduction).toBeVisible();
  await button('Review installation').click();
  const tools = page.locator('#specialistSetupJourneyModal');
  const install = tools.getByRole('button', { name: 'Install', exact: true });
  await expect(install).toBeVisible({ timeout: 60000 });
  await expect(tools).toContainText('Your songs stay listed either way');
  await shot('08-reaper-review');
  await install.click();
  const enable = tools.getByRole('button', { name: 'Enable', exact: true });
  const enableStep = tools.getByRole('button', { name: 'Enable plugin', exact: true });
  await expect(enable.or(enableStep).first()).toBeVisible({ timeout: 90000 });
  if (await enableStep.isVisible()) await enableStep.click();
  await expect(enable).toBeVisible({ timeout: 60000 });
  await enable.click();
  await tools.getByRole('button', { name: 'Back to Music Production' }).click({ timeout: 60000 });
  await expect(tools).toBeHidden();
  await expect(button('Read song details')).toBeVisible({ timeout: 20000 });
  expect(changes.some(p => p.includes('fill'))).toBe(false);
  expect((await profile()).profile.templates).toBeUndefined();
  await expect(offer).toHaveCount(0);
  await button('Read song details').click();
  await expect(button('Not now')).toBeVisible();
  await button('Not now').scrollIntoViewIfNeeded();
  await shot('09-reading');
  await button('Not now').click();
  expect((await roots()).roots.filter((r: any) => !r.revoked_at)).toHaveLength(2);
  expect(changes.filter(p => p.endsWith('scans/commit'))).toHaveLength(3);
  expect(changes.some(p => p.includes('fill') && !p.includes('dismiss'))).toBe(false);
  for (const song of files)
    expect(readFileSync(join(home, song, 'mix.rpp'), 'utf8')).toBe('unchanged');
  expect(errors).toEqual([]);
});
