import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import { goToFiles } from './helpers/home-destination';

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

// Permanently remove only this test's newly-created fixtures. Trashing a
// nested child keeps a restorable parent link, so it isn't teardown.
async function removeFixtures(request: APIRequestContext, ids: string[]) {
  for (const id of ids.filter(Boolean)) {
    const response = await request.delete(
      `/api/workspaces/${id}?confirm=true&delete_sessions=true`
    );
    expect(response.ok(), await response.text()).toBeTruthy();
  }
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

test('group selected on Map, cancel required setup, visit a member, then hire and enter the group', async ({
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
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    for (const member of before)
      expect((await workspace(request, member.id)).parent_id || '').toBe('');
    await page.getByRole('button', { name: 'Group selected', exact: true }).click();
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
    const form = page.getByRole('dialog', { name: 'Hire a group manager' });
    await expect(form).toBeVisible();
    await expect(page.locator('#workspaceCommandView')).toHaveCount(0);
    await page.reload();
    await expect(form).toContainText('not the contents of its member workspaces');
    await expect(form.locator('[data-agent-create-field="name"]')).toBeFocused();
    await page.screenshot({ path: `${evidence}/hire-review.png` });
    await form.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page).toHaveURL(/\/\?view=map$/);
    await page.locator(`.ws-map-tile[data-ws-id="${a.id}"]`).press('Enter');
    await expect(page).toHaveURL(new RegExp(`/workspaces/${a.folder_slug}`));
    await expect(page.locator('#workspaceCommandView')).toBeVisible();
    expect(await agentNames(request)).toEqual(agents);
    expect((await workspace(request, groupID)).agent_instances || []).toEqual([]);
    await page.goto(`/workspaces/${created.folder_slug}`);
    await form.getByRole('button', { name: 'Hire manager' }).click();
    await expect(page.locator(`[data-member-id="${b.id}"]:visible`)).toBeVisible();
    await expect(form).toHaveCount(0);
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
    await removeFixtures(request, [groupID, a.id, b.id]);
  }
});

// Inject only a refused PATCH and a lost PATCH. The parent, created group,
// successful move, status refresh and all roster reads are the real server.
test('nested partial placement keeps its parent and names moved, refused and unverified members', async ({
  page,
  request
}) => {
  await request.post('/api/onboarding/skip');
  const parent = await seed(request, 'Studio', { kind: 'group', unstaffed_group: true });
  const members = [];
  for (const name of ['Mixing', 'Mastering', 'Stems'])
    members.push(await seed(request, name, { parent_id: parent.id }));
  let nestedID = '';
  try {
    const hired = await request.put(`/api/workspaces/${parent.id}/roles/group-manager`, {
      data: { mode: 'create', name: `Studio Lead ${parent.id}` }
    });
    expect(hired.ok(), await hired.text()).toBeTruthy();
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`/workspaces/${parent.folder_slug}?mode=map`);
    const dialog = await selectOnMap(
      page,
      members.map(member => member.id)
    );
    await expect(dialog).toContainText('inside Studio');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('html')).toHaveAttribute('data-bs-theme', 'dark');
    await dialog.getByLabel('Group name').fill('Production');
    await expect(dialog).toBeInViewport();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
    await page.screenshot({ path: `${evidence}/nested-mobile.png` });
    let creates = 0;
    page.on('request', r => {
      if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/workspaces') creates++;
    });
    await page.route(`**/api/workspaces/${members[1].id}`, route =>
      route.request().method() === 'PATCH'
        ? route.fulfill({ status: 409, json: { error: 'Cannot move this workspace' } })
        : route.continue()
    );
    await page.route(`**/api/workspaces/${members[2].id}`, route =>
      route.request().method() === 'PATCH' ? route.abort('connectionreset') : route.continue()
    );
    const created = page.waitForResponse(
      r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/workspaces'
    );
    await dialog.getByRole('button', { name: 'Create group' }).click();
    nestedID = (await (await created).json()).folder.id;
    await expect(dialog).toContainText(
      'Moved: Mixing. Could not move: Mastering. Could not verify: Stems.'
    );
    await expect(dialog.getByRole('link', { name: 'Open group' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Create group' })).toHaveCount(0);
    await page.screenshot({ path: `${evidence}/partial-placement.png` });
    await dialog.getByRole('button', { name: 'Close' }).click();
    expect(creates).toBe(1);
    expect((await workspace(request, nestedID)).parent_id).toBe(parent.id);
    for (const [i, member] of members.entries())
      expect((await workspace(request, member.id)).parent_id).toBe(i === 0 ? nestedID : parent.id);
    await expect(page).toHaveURL(new RegExp(`/workspaces/${parent.folder_slug}`));
  } finally {
    await removeFixtures(request, [...members.map(m => m.id), nestedID, parent.id]);
  }
});

test('Tree keeps a checked child inside its checked parent', async ({ page, request }) => {
  await request.post('/api/onboarding/skip');
  const parent = await seed(request, 'Original group', { kind: 'group', unstaffed_group: true });
  const member = await seed(request, 'Inside', { parent_id: parent.id });
  let outerID = '';
  try {
    await page.goto('/');
    await goToFiles(page);
    const row = (id: string) => page.locator(`[data-tree-row="${id}"]`);
    if (!(await row(member.id).isVisible()))
      await page.locator(`[data-tree-toggle="${parent.id}"]`).click();
    // Checking a group in Tree also checks its descendants.
    await row(parent.id)
      .locator('.cockpit-tree-name')
      .click({ modifiers: ['ControlOrMeta'] });
    await expect(row(member.id)).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: 'Group selected', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Group selected' });
    await expect(dialog).toContainText('Original group, Inside');
    await dialog.getByLabel('Group name').fill('Outer group');
    const created = page.waitForResponse(
      r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/workspaces'
    );
    await dialog.getByRole('button', { name: 'Create group' }).click();
    outerID = (await (await created).json()).folder.id;
    await expect(dialog).toBeHidden();
    expect((await workspace(request, parent.id)).parent_id).toBe(outerID);
    expect((await workspace(request, member.id)).parent_id).toBe(parent.id);
    await expect(row(outerID)).toBeVisible();
    await page.screenshot({ path: `${evidence}/tree-hierarchy.png` });
  } finally {
    await removeFixtures(request, [member.id, parent.id, outerID]);
  }
});
