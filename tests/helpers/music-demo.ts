import { expect, type APIRequestContext } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { freshGuidedHQ } from './fresh-guided-hq';
import { looksModel } from './looks-model';

// Verify ownership before creating even an empty folder. The server's HOME
// and the plugin install must both belong to this checkout's disposable demo.
export async function freshMusicDemo(
  request: APIRequestContext,
  baseURL: string | undefined,
  sandbox: string
) {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  for (const name of ['Music', 'Downloads', 'Desktop', 'Documents', 'Studio'])
    mkdirSync(join(home, name), { recursive: true });

  const model = await looksModel(['stand-in-one']);
  try {
    await freshGuidedHQ(request);
    const res = await request.post('/api/settings/system-model', {
      data: { provider: 'lmstudio', model: 'stand-in-one' }
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    return { home, model };
  } catch (error) {
    await model.stop();
    throw error;
  }
}
