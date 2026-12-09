import { test, expect } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';
import { notesLocation } from './helpers/notes-setup';

// Controlled HTTP outcomes that cannot reliably be timed on a real disk.
// The real create, read and recovery are exercised in the separate fresh specs.
const url = '**/api/personal-assistant/second-brain';
const empty = {
  status: 'not_connected',
  detected: [{ id: 'detected-1', name: 'Fixture', path: '/fixture', parent: 'Demo' }]
};
test.beforeEach(async ({ page }) => {
  await installLocalCdn(page);
  await page.route(url + '*', r => r.fulfill({ json: { second_brain: empty } }));
});
test('no default requires a parent; unknown model and empty vault fail closed; retry only the failed read', async ({
  page
}) => {
  let disclosure = false;
  await page.route('**/api/settings/system-model', r =>
    r.fulfill({ status: disclosure ? 200 : 503, json: disclosure ? { configured: false } : {} })
  );
  let attempts = 0;
  const ids: string[] = [];
  const connected = {
    status: 'connected',
    source: { id: 'source', name: 'Fixture', origin: 'connected' }
  };
  await page.route(url + '/connect', async r => {
    const body = r.request().postDataJSON();
    ids.push(body.request_id);
    expect(body).toEqual({ detected_id: 'detected-1', request_id: expect.any(String) });
    if (++attempts === 1)
      return r.fulfill({
        status: 400,
        json: { no_notes: true, error: 'No Markdown notes in this fixture.' }
      });
    return r.fulfill({ json: { second_brain: connected, look_id: 'first' } });
  });
  let retries = 0;
  let release!: () => void;
  const wait = new Promise<void>(done => {
    release = done;
  });
  let finished = false;
  await page.route(url + '/look', async r => {
    if (r.request().method() === 'POST') {
      retries++;
      return r.fulfill({ json: { look: { state: 'running', look_id: 'next' } } });
    }
    if (!retries)
      return r.fulfill({
        json: {
          look: {
            state: 'failed',
            look_id: 'first',
            result: { failure: 'Could not finish the fixture read.' }
          }
        }
      });
    await wait;
    await r.fulfill({
      json: {
        look: {
          state: 'finished',
          look_id: 'next',
          result: { counts: { notes: 1, open_items: 0, done: 0 } }
        }
      }
    });
    finished = true;
  });
  const wizard = await notesLocation(page);
  await expect(wizard.getByLabel('Folder name')).toHaveValue('My Notes');
  await expect(wizard.getByRole('button', { name: 'Set it up' })).toBeDisabled();
  await wizard.getByLabel('A folder I already have').check();
  await wizard.getByRole('button', { name: /Fixture · in Demo/ }).click();
  const read = wizard.getByRole('button', { name: 'Read it' });
  await expect(wizard).toContainText('couldn’t check which model');
  await expect(read).toBeDisabled();
  disclosure = true;
  await wizard.getByRole('button', { name: 'Check model again' }).click();
  await expect(wizard).toContainText('No model is set');
  await read.click();
  await expect(wizard).toContainText('No Markdown notes in this fixture.');
  expect(attempts).toBe(1);
  await read.click();
  await expect(wizard.getByRole('heading', { name: 'Fixture is connected' })).toBeVisible();
  await expect(wizard).toContainText('Could not finish the fixture read.');
  expect(ids[1]).toBe(ids[0]);
  await wizard.getByRole('button', { name: 'Try again' }).click();
  await expect(wizard.locator('.notes-wizard-work li')).toHaveText([
    /^✓.*Find the Markdown/,
    /^○.*read-only/,
    /^○.*summary/,
    /^✓.*My HQ/
  ]);
  await page.keyboard.press('Escape');
  await expect(wizard).toHaveCount(0);
  release();
  await expect.poll(() => finished).toBe(true);
  expect(retries).toBe(1);
  expect(attempts).toBe(2);
  await expect(wizard).toHaveCount(0);
  await expect(page.locator('#personalAssistantPanel')).toBeHidden();
});
