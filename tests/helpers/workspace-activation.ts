import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { installLocalCdn } from './offline-cdn';

// Only for an opted-in, fresh loopback demo with the offline design stub.
export async function prepareWorkspaceDemo(page: Page, request: APIRequestContext, model: string) {
  await installLocalCdn(page);
  const post = async (path: string, data = {}) => {
    const r = await request.post('/api/' + path, { data });
    expect(r.ok(), `${path}: ${r.status()}`).toBeTruthy();
  };
  await post('onboarding/skip');
  await post('settings/workspace-root', { workspace_root: '' });
  await post('settings/system-model', { provider: 'lmstudio', model });
  const assistant = async () =>
    (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  const state = await assistant();
  expect(state.state).toBe('needs_hire');
  await post('personal-assistant/hire', {
    request_id: randomUUID(),
    if_version: state.state_version || 0,
    display_name: 'Rowan',
    mandate: 'Help me organize projects.',
    focus_areas: ['plan_my_day']
  });
  await post('personal-assistant/hq', {
    request_id: randomUUID(),
    if_version: (await assistant()).state_version,
    name: 'Demo headquarters',
    timezone: 'UTC'
  });
  const password = randomUUID();
  await post('vault/vaults', { name: 'Demo', vault_password: password });
  return (id: string) => post('vault/unlock', { vault_id: id, vault_password: password });
}
