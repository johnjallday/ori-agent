import { expect, type APIRequestContext } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import {
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  writeFileSync,
  readFileSync,
  realpathSync
} from 'node:fs';
import { join } from 'node:path';
import { libraryJSON } from './project-library-browser-fixture';

// The service checks the fixed application directory before the per-user
// config. A temporary HOME alone cannot authorize testing the real reader.
function isolated() {
  const sandbox = realpathSync(process.env.ORI_MUSIC_REAPER_SANDBOX!);
  expect(readFileSync(join(sandbox, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  expect(
    lstatSync('/Applications/reaper.ini', { throwIfNoEntry: false }),
    'portable config, including a dangling link, is not isolated'
  ).toBeUndefined();
  return sandbox;
}
export async function seedRecentLibrary(request: APIRequestContext) {
  const sandbox = isolated();
  const { plugins } = await libraryJSON(await request.get('/api/plugins'));
  for (const id of ['music-project-management', 'reaper-plugin']) {
    const p = plugins.find((item: { name: string }) => item.name === id);
    expect(p?.enabled).toBe(true);
    expect(realpathSync(p.install_dir)).toBe(join(sandbox, 'plugin-source', id));
  }
  const root = join(sandbox, 'finder-fixture');
  if (!existsSync(root))
    execFileSync(
      'go',
      ['test', './internal/projectlibrary', '-count=1', '-run', '^TestExportMapFinderFixture$'],
      { env: { ...process.env, ORI_MUSIC_FINDER_SANDBOX: sandbox } }
    );
  if (!(await request.get('/api/workspaces/finder-home')).ok()) {
    await libraryJSON(await request.post('/api/onboarding/skip'));
    for (const name of [
      'music-production-home',
      'ep-workspace',
      'old-workspace',
      'first-light-workspace'
    ]) {
      await libraryJSON(
        await request.post('/api/workspaces/import', {
          data: { path: join(root, 'exports', name) }
        })
      );
    }
  }
  const api = '/api/workspaces/finder-home/assistant-program/library';
  const post = (action: string, epoch?: string) => {
    isolated();
    return request.post(`${api}/recent-projects`, {
      headers: { Origin: new URL(process.env.PLAYWRIGHT_BASE_URL!).origin },
      data: { action, epoch }
    });
  };
  const check = async (action: string, epoch?: string) => libraryJSON(await post(action, epoch));
  const a = join(root, 'Songs', 'First Light', 'Night Drive', 'Take.rpp');
  const b = join(root, 'Songs', 'EP', 'Night Drive', 'Take.rpp');
  const c = join(root, 'Songs', 'Coda', 'Night Drive', 'Take.rpp');
  const foreign = join(root, 'Unlisted', 'Take.rpp');
  const config = join(sandbox, 'Library', 'Application Support', 'REAPER');
  const ini = (text: string) => {
    isolated();
    mkdirSync(config, { recursive: true, mode: 0o750 });
    expect(realpathSync(config)).toBe(config);
    const fd = openSync(
      join(config, 'reaper.ini'),
      constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_TRUNC,
      0o600
    );
    try {
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
  };
  const list = () =>
    ini(
      `[reaper]\nnumrecent=5\n[Recent]\nrecent03=${a}\nrecent01=${c}\nrecent05=${b}\nrecent02=${b}\nrecent04=${foreign}\n`
    );
  return { post, check, api, ini, list };
}
