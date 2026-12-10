import { expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './offline-cdn';

// Both doors into the same review use the sandbox home's *actual* Downloads.
export async function downloadsReportDesk(page: Page, sandbox: string, model: string) {
  expect(readFileSync(join(sandbox, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const post = async (url: string, data: unknown) => {
    const r = await page.request.post(url, { data });
    expect(r.ok(), `${url}: ${r.status()}`).toBe(true);
    return r.json();
  };
  const src = join(sandbox, 'home/Downloads');
  const docs = join(sandbox, 'home/Documents');
  const names = [
    'Acme contract.pdf',
    'Receipt 1.pdf',
    'Receipt 2.pdf',
    'Receipt 3.pdf',
    'Demos notes.txt',
    'demo.wav',
    'Notes.md',
    'scan.png',
    'photo.jpg',
    'itinerary.txt',
    'Tickets.csv'
  ];
  for (const sub of ['Archive', 'Photos', 'Project'])
    mkdirSync(join(src, sub), { recursive: true });
  writeFileSync(join(src, 'Project/go.mod'), 'module acme');
  for (const sub of ['Contracts', 'Receipts', 'Music/Demos'])
    mkdirSync(join(docs, sub), { recursive: true });
  for (const name of names) writeFileSync(join(src, name), name);
  const { folder: blank } = await post('/api/workspaces', { name: 'Test library', blank: true });
  await post('/api/agents', { name: 'Downloads Manager', llm_provider: 'claude', model });
  const { folder } = await post('/api/workspaces', {
    name: 'Downloads desk',
    entry_agent_name: 'Downloads Manager'
  });
  const base = `/api/workspaces/${folder.id}/directories`;
  const { directory } = await post(base, { name: 'Downloads', path: src });
  const { directory: documents } = await post(base, { name: 'Documents', path: docs });
  const links = `/api/personal-assistant/folder-agent/${folder.id}/links`;
  await post(`${links}/${directory.id}/look`, {});
  const state = async () =>
    (await (await page.request.get(links)).json()).folder_agents?.[0]?.state;
  await expect.poll(state, { timeout: 90000 }).toBe('reported');
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', route =>
    route.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  await page.setViewportSize({ width: 820, height: 850 });
  await page.goto(`/workspaces/${folder.folder_slug}?mode=map`);
  return { src, docs, names, blank, folder, directory, documents, links, state, post };
}
