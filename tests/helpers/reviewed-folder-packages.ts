import { expect, type APIRequestContext } from '@playwright/test';

// Disposable sandbox staging only. This is not canonical folder-card review
// evidence; that independent install/update/enable path has its own journey.
// Keep these at the already-reviewed fallback commits in reviewedintegration/entries.go.
export const reviewedFolderVersions = { music: '0.16.0', reaper: '0.14.0' };
export const reviewedFolderSources = {
  music:
    'https://github.com/johnjallday/music-project-management#sha=69f5dcf25015a4dd30f57062b5aaba6e89d9ded3',
  reaper:
    'https://github.com/johnjallday/reaper-plugin#sha=827c472ffa1c12df9c6389247cd39dab888350f7'
};

// Independent expectation from the published v0.16.0 manifest, not Ori's profile response.
export const music016StudioQuestions = {
  main_daw: 'What’s your main DAW for making music?',
  other_daws: 'Which other DAWs do you use, if any?',
  templates: 'Do you start songs from project templates?',
  template_picks: 'Which templates do you use, and what do you use each one for?',
  template_answers: {
    uses_templates: 'Yes, I start from templates',
    wants_to_try_templates: 'Not yet, but I’d like to try them',
    scratch: 'No, I start songs from scratch'
  },
  resources: 'What do you reach for when you’re making music?',
  workflow: 'How do you usually start a song?',
  goal: 'What would you like to achieve in the studio?',
  review: 'Does this match how you make music?'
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
