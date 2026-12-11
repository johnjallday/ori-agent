import { expect, test, type Page, type APIResponse } from '@playwright/test';
import { join } from 'node:path';
import { configureIsolatedChromium } from './isolated-chromium';
import { readFileSync, realpathSync } from 'node:fs';

export const evidence = 'tasks/evidence-downloads-living-workspace';
const sandbox = process.env.ORI_MAILROOM_SANDBOX;

export function requireMailroomDemo() {
  test.skip(!sandbox || process.platform !== 'darwin', 'Needs a fresh isolated Mac wt demo');
  test.describe.configure({ retries: 0, timeout: 90000 });
  configureIsolatedChromium();
}

export async function json(r: APIResponse) {
  expect(r.ok(), `${r.url()} ${r.status()}: ${(await r.text()).slice(0, 280)}`).toBeTruthy();
  return r.json();
}

// Never create a file before confirming both worktree and running server.
export async function demoHome(page: Page) {
  const home = realpathSync(sandbox!);
  expect(home).toMatch(/\/ori-demo\.[^/]+$/);
  expect(readFileSync(join(home, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const settings = await json(await page.request.get('/api/settings/workspace-root'));
  expect(settings.default_workspace_root).toBe(join(home, 'Ori Workspaces'));
  return home;
}
