import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const evidence = 'tasks/evidence-group-selected-hire-later';

async function workspace(request: APIRequestContext, id: string) {
  const response = await request.get(`/api/workspaces/${id}`);
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}

async function seed(request: APIRequestContext, name: string, extra = {}) {
  const response = await request.post('/api/workspaces', { data: { name, ...extra } });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()).folder;
}

async function selectOnMap(page: Page, ids: string[]) {
  for (const id of ids) {
    await page.locator(`.ws-map-tile[data-ws-id="${id}"] [data-ws-check]`).click();
  }
  await page.getByRole('button', { name: 'Group selected', exact: true }).click();
  return page.getByRole('dialog', { name: 'Group selected' });
}

async function agentNames(request: APIRequestContext) {
  const response = await request.get('/api/agents/dashboard/list?sort_by=name&order=asc');
  expect(response.ok()).toBeTruthy();
  const data = await response.json();
  return (Array.isArray(data) ? data : data.agents)
    .map((agent: { name: string }) => agent.name)
    .sort();
}

test('group selected on Map, visit a member, cancel hiring, then fill only the group role', async ({
  page,
  request
}) => {
  await request.post('/api/onboarding/skip');
  const a = await seed(request, '1234', { blank: true });
  const b = await seed(request, 'ASEF', { blank: true });
  const before = await Promise.all([a, b].map(item => workspace(request, item.id)));
  const agents = await agentNames(request);
  for (const member of before) expect(member.agent_instances).toHaveLength(1);
  let groupID = '';
  try {
    await page.goto('/');
    const dialog = await selectOnMap(page, [a.id, b.id]);
    await expect(dialog.getByLabel('Group name')).toBeFocused();
    await expect(dialog).toContainText('1234, ASEF');
    await dialog.getByLabel('Group name').fill('Client work');
    await page.screenshot({ path: `${evidence}/map-selection.png` });
    const create = page.waitForResponse(
      r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/workspaces'
    );
    await dialog.getByRole('button', { name: 'Create group' }).click();
    const created = (await (await create).json()).folder;
    groupID = created.id;
    const open = page.getByRole('button', { name: 'Open group', exact: true });
    await expect(open).toBeVisible();
    await expect(page.locator(`.ws-map-district[data-group-id="${groupID}"]`)).toBeVisible();
    await page.screenshot({ path: `${evidence}/map-grouped.png` });
    await open.click();
    const hire = page.getByRole('button', { name: 'Hire a group manager', exact: true });
    await expect(hire).toBeVisible();
    await expect(page.locator('[role="dialog"]:visible')).toHaveCount(0);
    await expect(page.locator(`[data-member-id="${b.id}"]:visible`)).toBeVisible();
    await page.screenshot({ path: `${evidence}/group-members.png` });
    await page.locator(`[data-member-id="${a.id}"]:visible`).click();
    await expect(page).toHaveURL(new RegExp(`/workspaces/${a.folder_slug}`));
    await page.goBack();
    await page.reload();
    await hire.click();
    const form = page.locator('#addAgentModal');
    await expect(form).toContainText('not the contents of its member workspaces');
    await expect(form.locator('[data-agent-create-field="name"]')).toBeFocused();
    await page.screenshot({ path: `${evidence}/hire-review.png` });
    await form.locator('.btn-close').click();
    await expect(form).toBeHidden();
    expect(await agentNames(request)).toEqual(agents);
    expect((await workspace(request, groupID)).agent_instances || []).toEqual([]);
    await hire.click();
    await form.getByRole('button', { name: 'Hire manager' }).click();
    await expect(form).toBeHidden();
    await expect(hire).toHaveCount(0);
    const updated = await workspace(request, groupID);
    expect(updated.agent_instances).toEqual([
      expect.objectContaining({ role_id: 'group-manager', entry_point: true })
    ]);
    expect(await agentNames(request)).toEqual([...agents, updated.agent_instances[0].name].sort());
    for (const member of before) {
      const after = await workspace(request, member.id);
      expect(after.parent_id).toBe(groupID);
      expect(after.agent_instances).toEqual(member.agent_instances);
    }
    await page.screenshot({ path: `${evidence}/group-staffed.png` });
  } finally {
    for (const id of [groupID, a.id, b.id].filter(Boolean))
      await request.delete(`/api/workspaces/${id}?confirm=true`);
  }
});
