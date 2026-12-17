import { expect, type APIRequestContext } from '@playwright/test';

// Disposable sandbox staging only. This is not canonical folder-card review
// evidence; that independent install/update/enable path has its own journey.
// Keep these at the already-reviewed fallback commits in reviewedintegration/entries.go.
export const reviewedFolderVersions = { music: '0.15.0', reaper: '0.14.0' };
export const reviewedFolderSources = {
  music:
    'https://github.com/johnjallday/music-project-management#sha=7890e9bfbd29c3cf685b1dd5e0dc89684c3f4c9a',
  reaper:
    'https://github.com/johnjallday/reaper-plugin#sha=827c472ffa1c12df9c6389247cd39dab888350f7'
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
