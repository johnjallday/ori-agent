import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { freshGuidedHQ } from './fresh-guided-hq';

export const FOLDERS = ['Music', 'Studio', 'Sketches', 'Archive'];
export const PER_FOLDER = 12;
const headers = { 'X-Requested-With': 'XMLHttpRequest' };

export function client(request: APIRequestContext) {
  const answer = async (response: Awaited<ReturnType<APIRequestContext['get']>>) => {
    expect(response.ok(), response.url() + ' ' + (await response.text())).toBeTruthy();
    return response.json();
  };
  return {
    get: async (url: string) => answer(await request.get(url)),
    post: async (url: string, data: object) => answer(await request.post(url, { data, headers }))
  };
}

// A disposable server only: its HOME must be the sandbox this run was given.
export async function sandboxHome(request: APIRequestContext, sandbox: string) {
  const { home_dir } = await client(request).get('/api/settings/system-paths');
  const home = realpathSync(home_dir);
  const root = realpathSync(sandbox);
  expect(home === root || home.startsWith(root + sep)).toBe(true);
  return home;
}

export const songName = (folder: string, i: number) =>
  `${folder} ${String(i + 1).padStart(2, '0')}`;

/** The seeded project files whose bytes are not the ones the seed wrote. */
export const changedFiles = (home: string) =>
  FOLDERS.flatMap(folder =>
    Array.from({ length: PER_FOLDER }, (_, i) => songName(folder, i))
      .map(name => [name, join(home, folder, name, name + '.rpp')])
      .filter(([name, path]) => readFileSync(path, 'utf8') !== 'unchanged ' + name)
      .map(([name]) => name)
  );

/** Four folders of twelve projects, an HQ to scan from, and one empty Base. */
export async function seedMusicBase(request: APIRequestContext, sandbox: string) {
  const { get, post } = client(request);
  const home = await sandboxHome(request, sandbox);
  // Reserve each new fixture tree exclusively before writing through it.
  // A pre-existing folder or symlink is never a disposable fixture.
  for (const folder of FOLDERS) mkdirSync(join(home, folder));
  for (const folder of FOLDERS)
    for (let i = 0; i < PER_FOLDER; i++) {
      const name = songName(folder, i);
      mkdirSync(join(home, folder, name));
      writeFileSync(join(home, folder, name, name + '.rpp'), 'unchanged ' + name, { flag: 'wx' });
    }
  await freshGuidedHQ(request);
  const template = (await get('/api/workspaces/group-templates')).group_templates.find(
    (t: any) => t.provider?.plugin_id === 'music-project-management'
  );
  const input = {
    group_template_id: template.id,
    revision: template.revision,
    name: 'Shortlist Base'
  };
  const review = await post('/api/workspaces/group-templates/review', input);
  const created = await post('/api/workspaces/group-templates/commit', {
    ...input,
    group_review_token: review.group_template_review.review_token,
    idempotency_key: 'music-shortlist-base'
  });
  return { home, ...(await findBase(request)), id: created.group_template.home_workspace_id };
}

export async function findBase(request: APIRequestContext) {
  const { folders } = await client(request).get('/api/workspaces');
  const base = folders.find((f: any) => f.name === 'Shortlist Base');
  return { id: base.id as string, slug: base.folder_slug as string };
}

/** The owner's own scan, so the link dialog can suggest the four folders. */
export async function rememberScan(page: Page, request: APIRequestContext, id: string) {
  const { status } = await client(request).get('/api/personal-hq/status');
  await page.evaluate(
    async ({ id, hq }) => {
      const response = await fetch('/api/personal-assistant/everyday-folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hq, action: 'scan' })
      });
      const lines = (await response.text()).trim().split('\n');
      const scan = lines.map(line => JSON.parse(line)).find(line => line.scan)?.scan;
      sessionStorage.setItem('ori.music.scan.' + id, scan.token);
    },
    { id, hq: status.workspace.id }
  );
}
