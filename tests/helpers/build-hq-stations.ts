import { expect, type APIRequestContext } from '@playwright/test';

// Populate only what this scenario exercises; a building grants no access.
export async function buildHQStations(
  request: APIRequestContext,
  workspaceID: string,
  ...keys: string[]
) {
  for (const station of keys) {
    const result = await request.post('/api/personal-hq/stations', {
      data: { workspace_id: workspaceID, station }
    });
    expect(result.ok(), `${station}: ${await result.text()}`).toBeTruthy();
  }
}
