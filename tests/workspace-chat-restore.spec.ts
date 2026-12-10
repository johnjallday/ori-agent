import { expect, test, type Page } from '@playwright/test';
import { assertSandbox } from './helpers/ui-consistency';
import { installLocalCdn } from './helpers/offline-cdn';

// Real session and workspace APIs; no provider call. Use an empty, disposable
// demo because designation of Personal HQ is profile-wide.
test('the legacy panel restores only the conversation for its page', async ({
  context,
  request
}) => {
  test.skip(!process.env.ORI_UI_SANDBOX, 'Requires a fresh, marked demo sandbox');
  await assertSandbox(request);
  const get = async (url: string) => {
    const res = await request.get(url);
    expect(res.ok(), url).toBeTruthy();
    return res.json();
  };
  const post = async (url: string, data: object) => {
    const res = await request.post(url, { data });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  };
  expect((await get('/api/workspaces')).folders || []).toHaveLength(0);
  expect((await get('/api/sessions')).sessions || []).toHaveLength(0);
  await post('/api/onboarding/skip', {});
  const workspace = async (name: string) =>
    (await post('/api/workspaces', { name, blank: true, create_template_agents: true })).folder;
  const a = await workspace('Atlas');
  const b = await workspace('Birch');
  const hq = await workspace('Home Base');
  await post('/api/personal-hq/replace', { workspace_id: hq.id });
  expect((await get('/api/personal-hq/status')).status.workspace_id).toBe(hq.id);
  // Staffed workspaces can receive a greeting chat. Start with no eligible
  // conversation in B or HQ, without assuming how many greetings were made.
  for (const greeting of (await get('/api/sessions')).sessions || []) {
    expect([a.id, b.id, hq.id]).toContain(greeting.folder_id);
    expect((await request.delete(`/api/sessions/${greeting.id}`)).ok()).toBeTruthy();
  }
  const conversation = async (folder_id: string, agent_name: string, content: string) => {
    const { session } = await post('/api/sessions', { folder_id, agent_name, title: content });
    await post(`/api/sessions/${session.id}/messages`, { role: 'user', content });
    return session.id as string;
  };
  const marker = 'Atlas: save the redwood menu';
  const idA = await conversation(a.id, 'Atlas Manager', marker);
  const forbidden: string[] = [];
  const visit = async (slug?: string, excludeA = false) => {
    const p = await context.newPage();
    await installLocalCdn(p);
    if (excludeA)
      p.on('request', req => {
        const url = new URL(req.url());
        if (
          url.pathname.startsWith(`/api/sessions/${idA}`) ||
          (url.pathname === '/api/orchestration/tasks' &&
            url.searchParams.get('workspace_id') === a.id)
        ) {
          forbidden.push(url.pathname + url.search);
        }
      });
    await p.goto(slug ? `/workspaces/${slug}` : '/');
    // Check after session init (including fallback), not just first paint.
    await p.waitForFunction(() => !!(window as any).sessionManager?.pollTimer);
    return p;
  };
  const empty = async (p: Page) => {
    expect(await p.evaluate(() => (window as any).sessionManager.getActiveSessionId())).toBeNull();
    await expect(p.locator('#chatArea')).toHaveText('');
    await expect(p.locator('#chatAgentName')).not.toHaveText('Atlas Manager');
    expect(forbidden).toEqual([]);
  };
  const restored = async () => {
    const p = await visit(a.folder_slug);
    expect(await p.evaluate(() => (window as any).sessionManager.getActiveSessionId())).toBe(idA);
    await expect(p.locator('#chatAgentName')).toHaveText('Atlas Manager');
    await expect(p.locator('#chatArea')).toContainText(marker);
    await expect(p.locator('#chatPanel')).toHaveAttribute('aria-hidden', 'true');
    return p;
  };
  const first = await restored();
  await first.evaluate(async id => {
    await (window as any).sessionManager.switchToSession(id);
    localStorage.setItem('activeSessionId', id); // pointer left by a pre-upgrade tab
  }, idA);
  await expect(first.locator('#chatPanel')).toHaveAttribute('aria-hidden', 'false');
  await first.close();
  const birch = await visit(b.folder_slug, true);
  await empty(birch);
  const personalHQ = await visit(hq.folder_slug, true);
  await empty(personalHQ);
  await personalHQ.close();
  const idB = await conversation(b.id, 'Birch Manager', 'Birch: count inventory');
  await birch.evaluate(async id => {
    const manager = (window as any).sessionManager;
    await manager.loadSessions();
    await manager.switchToSession(id);
  }, idB);
  await expect(birch.locator('#chatArea')).toContainText('Birch: count inventory');
  await (await restored()).close();
  birch.once('dialog', dialog => dialog.accept());
  expect(await birch.evaluate(id => (window as any).sessionManager.deleteSession(id), idB)).toBe(
    true
  );
  await empty(birch);
  await expect(birch.locator('#chatPanel')).toHaveAttribute('aria-hidden', 'false');
  await (await restored()).close();
  await empty(await visit(undefined, true));
});
