import { expect, test } from '@playwright/test';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// First run with --rev <pre-feature SHA> and HQ_UPGRADE_PHASE=seed, then
// reuse that exact owned sandbox with --sandbox <dir> and phase=verify.
const phase = process.env.HQ_UPGRADE_PHASE;
test.skip(!['seed', 'verify'].includes(phase || ''), 'requires two isolated server builds');

test('a pre-feature HQ keeps its connected Notes, buildings, drag and links', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  if (phase === 'seed') {
    await freshGuidedHQ(request, { includeNotes: true });
    expect(
      (await request.post('/api/personal-hq/first-visit-state', { data: { state: 'done' } })).ok()
    ).toBeTruthy();
  }
  const { status } = await (await request.get('/api/personal-hq/status')).json();
  expect(status.valid).toBe(true);
  expect(status.workspace.shared_data.hq_built_stations).toBeUndefined();
  if (phase === 'seed') {
    expect(
      (
        await request.put('/api/orchestration/workspace/station-layout', {
          data: {
            workspace_id: status.workspace_id,
            station_positions: { email: { x: 0.74, y: 0.62 } }
          }
        })
      ).ok()
    ).toBeTruthy();
  }
  const path = '/workspaces/' + status.workspace.folder_slug;
  await page.goto(path + '?mode=map');
  const grounds = page.getByRole('region', { name: 'HQ grounds' });
  await expect(grounds.locator('[data-cmd-hq-station]')).toHaveCount(6);
  await expect(grounds.locator('[data-cmd-hq-station="email"]')).toHaveAttribute(
    'style',
    /74\.00%.*62\.00%/
  );
  const { second_brain: notes } = await (
    await request.get('/api/personal-assistant/second-brain')
  ).json();
  expect(notes.status).toBe('connected');
  await grounds.locator('[data-cmd-hq-station="second-brain"]').press('Enter');
  await expect(page.getByRole('button', { name: /Quick note/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.goto(path + '?mode=map&station=daily-brief');
  await expect(page.getByRole('button', { name: 'Close Daily Brief' })).toBeVisible();
  if (phase === 'verify') {
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Add a station' }).click();
    await expect(
      page.getByRole('dialog', { name: 'Add a station' }).getByText('Built', { exact: true })
    ).toHaveCount(5);
    await expect(page.getByRole('button', { name: 'Build station' })).toBeDisabled();
    await page.screenshot({ path: 'tasks/evidence-buildable-hq-stations/legacy-catalog.png' });
  }
});
