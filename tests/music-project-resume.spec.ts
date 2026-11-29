import { expect, test, type APIResponse } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

// Installed-candidate API checkpoint, not a DAW open or a Dashboard browser test.
//   scripts/reaper-demo.sh test --suite resume --reaper-source ... --music-source ...
const enabled = process.env.ORI_MUSIC_RESUME_ACCEPTANCE === '1';
const order = process.env.ORI_MUSIC_REAPER_INSTALL_ORDER;
const musicID = 'music-project-management';
const reaperID = 'reaper-plugin';
const groups = '/api/workspaces/group-templates';
const quest = '/api/setup-quests/reaper-plugin/reaper_setup';
const proposed = 'Music Production';
test.skip(!enabled, 'requires the isolated resume harness and both candidates');

async function json(response: APIResponse) {
  expect(response.ok(), `${response.status()} ${response.url()}`).toBe(true);
  return response.json();
}

// Each install order starts with an empty owner. Create the Home through a
// different real review, then show that neither path renames an existing Home.
test('the installed pair proposes the new name and reuses the same renamed Home', async ({
  request
}) => {
  const first = JSON.parse(readFileSync(process.env.ORI_MUSIC_REAPER_FIRST_SNAPSHOT!, 'utf8'));
  const final = JSON.parse(readFileSync(process.env.ORI_MUSIC_REAPER_FINAL_SNAPSHOT!, 'utf8'));
  expect(['music-first', 'reaper-first']).toContain(order);
  const firstID = order === 'music-first' ? musicID : reaperID;
  expect(first.plugins.plugins.map((p: { name: string }) => p.name)).toEqual([firstID]);
  expect(first.workspaces.folders || []).toEqual([]);
  expect(final.workspaces.folders || []).toEqual([]);
  const { plugins } = await json(await request.get('/api/plugins'));
  expect(plugins).toHaveLength(2);
  for (const id of [musicID, reaperID]) {
    const source = join(process.env.ORI_MUSIC_REAPER_SANDBOX!, 'plugin-source', id);
    const manifest = JSON.parse(readFileSync(join(source, '.ori-plugin', 'plugin.json'), 'utf8'));
    const installed = plugins.find((p: { name: string }) => p.name === id);
    expect(installed).toMatchObject({ version: manifest.version, enabled: true });
    expect(realpathSync(installed.source)).toBe(realpathSync(source));
  }
  const song = final.project_templates.templates.find(
    (t: { id: string }) => t.id === 'plugin:reaper-plugin:reaper-song'
  );
  expect(song).toMatchObject({
    readiness: { state: 'ready' },
    group_requirement: { policy: 'required', default_home_name: proposed },
    assistant_project: {
      home: { provider_plugin_id: musicID, program_id: 'music-producer-assistant' }
    }
  });
  const catalog = async () => {
    const { group_templates } = await json(await request.get(groups));
    const entries = group_templates.filter(
      (g: { provider?: { plugin_id: string } }) => g.provider?.plugin_id === musicID
    );
    expect(entries).toHaveLength(1);
    return entries[0];
  };
  const group = await catalog();
  expect(group).toMatchObject({
    proposed_group_name: proposed,
    availability: { state: 'creatable' }
  });
  const step = (j: {
    steps: Array<{
      kind: string;
      preparation?: { exists: boolean; name: string; group_id?: string };
    }>;
  }) => j.steps.find(s => s.kind === 'project_connect')?.preparation;
  const list = async () => (await json(await request.get('/api/workspaces'))).folders || [];
  expect(await list()).toEqual([]);
  await json(await request.post('/api/onboarding/skip'));
  const songHomeReview = async () =>
    (
      await json(
        await request.post('/api/workspaces/group-requirement/home/review', {
          data: { template_id: song.id }
        })
      )
    ).group_requirement_review;
  expect(await songHomeReview()).toMatchObject({
    state: 'ready_grouped',
    home_will_be_created: true,
    home_name: proposed
  });
  expect(await list()).toHaveLength(0);
  let homeID: string;
  if (order === 'music-first') {
    const input = {
      group_template_id: group.id,
      revision: group.revision,
      name: group.proposed_group_name
    };
    const { group_template_review: review } = await json(
      await request.post(`${groups}/review`, { data: input })
    );
    expect(review).toMatchObject({ reuse: false, home_name: proposed });
    const { group_template: created } = await json(
      await request.post(`${groups}/commit`, {
        data: { ...input, group_review_token: review.review_token, idempotency_key: randomUUID() }
      })
    );
    homeID = created.home_workspace_id;
  } else {
    const { setup_journey: start } = await json(await request.get(quest));
    const { setup_journey: opened } = await json(
      await request.post(`${quest}/open`, {
        data: { if_revision: start.state_revision, idempotency_key: randomUUID() }
      })
    );
    expect(step(opened)).toMatchObject({ exists: false, name: proposed });
    const actions = `${quest}/runs/${encodeURIComponent(opened.run_id)}/actions`;
    const input = { name: step(opened)!.name };
    const review = await json(
      await request.post(`${actions}/review_create_group`, {
        data: { input, if_revision: opened.state_revision, idempotency_key: randomUUID() }
      })
    );
    expect(review.review.group).toMatchObject({ name: proposed, exists: false });
    const result = await json(
      await request.post(`${actions}/create_group`, {
        data: {
          input,
          if_revision: review.setup_journey.state_revision,
          idempotency_key: randomUUID(),
          review_token: review.review.token
        }
      })
    );
    homeID = step(result.setup_journey)!.group_id!;
  }
  expect(homeID).toBeTruthy();
  expect(await list()).toEqual([
    expect.objectContaining({ id: homeID, name: proposed, kind: 'group' })
  ]);
  const renamed = 'Fixture Mix Room';
  await json(await request.post(`/api/workspaces/${homeID}/rename`, { data: { name: renamed } }));
  const reused = await catalog();
  expect(reused).toMatchObject({
    id: group.id,
    home: { workspace_id: homeID, name: renamed },
    availability: { state: 'reusable' }
  });
  const { group_template_review: review } = await json(
    await request.post(`${groups}/review`, {
      data: { group_template_id: group.id, revision: reused.revision, name: proposed }
    })
  );
  expect(review).toMatchObject({ reuse: true, home_workspace_id: homeID, home_name: renamed });
  expect(await songHomeReview()).toMatchObject({
    state: 'ready_grouped',
    home_workspace_id: homeID,
    home_name: renamed
  });
  expect(await list()).toHaveLength(1);
});
