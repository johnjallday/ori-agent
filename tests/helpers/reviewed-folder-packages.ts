import { expect, type APIRequestContext } from '@playwright/test';

// Disposable sandbox staging only. This is not canonical folder-card review
// evidence; that independent install/update/enable path has its own journey.
// Keep these at the already-reviewed fallback commits in reviewedintegration/entries.go.
export const reviewedFolderSources = {
  music:
    'https://github.com/johnjallday/music-project-management#sha=2e98d840fe9c13debb55398b52703dcb543872de',
  reaper:
    'https://github.com/johnjallday/reaper-plugin#sha=e4b3898ca63c697fd98b371c640b932698dfea0c'
};

export async function stageReviewedFolderPackages(request: APIRequestContext) {
  for (const source of Object.values(reviewedFolderSources)) {
    const preview = await request.post('/api/plugins/install', { data: { source } });
    expect(preview.ok(), await preview.text()).toBeTruthy();
    const install = await request.post('/api/plugins/install', { data: { source, confirm: true } });
    expect(install.ok(), await install.text()).toBeTruthy();
    const { plugin } = await install.json();
    const enable = await request.post(`/api/plugins/${plugin.name}/enable`, { data: {} });
    expect(enable.ok(), await enable.text()).toBeTruthy();
    console.log('Staged sandbox package:', plugin.name, plugin.version, source);
  }
}
