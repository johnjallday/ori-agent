import { expect, type APIRequestContext } from '@playwright/test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { seedRecentLibrary } from './music-recent-fixture';
import { libraryJSON as json } from './project-library-browser-fixture';

// The pair, Home, binding, session, grants, tool loop and private reader are
// real. Only the model replies are scripted; no credential or DAW is used.
export async function recentManagerChat(request: APIRequestContext) {
  const { check, list, ini } = await seedRecentLibrary(request);
  const model = 'synthetic-music-manager';
  const home = '/api/workspaces/finder-home';
  type CatalogRow = { id: string; name: string };
  type Projection = {
    rows: CatalogRow[];
    state: string;
    reason?: string;
    source: string;
    last_checked: string;
    has_more: boolean;
  };
  type Tool = {
    function: { name: string; parameters: { properties: { view?: { enum: string[] } } } };
  };
  type Message = { role: string; content: string; tool_call_id?: string };
  const calls: Array<{ offered: boolean; record?: Projection }> = [];
  let ownerRoute = ''; // Comes from the owner's actual, renamed Home, never from its display name.
  const http = createServer(async (req, res) => {
    const send = (payload: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (req.method === 'GET' && req.url?.endsWith('/models'))
      return send({ object: 'list', data: [{ id: model, object: 'model' }] });
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) return send({}, 404);
    try {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body: { tools?: Tool[]; messages: Message[] } = JSON.parse(raw);
      const offered =
        body.tools?.some(
          t =>
            t.function?.name === 'home_library_search' &&
            t.function.parameters.properties.view?.enum?.includes('recent_projects')
        ) || false;
      const messages = body.messages.filter(m => m.role === 'tool');
      const result = (name: string) => {
        const m = messages.find(m => m.tool_call_id === name);
        return m ? JSON.parse(m.content) : undefined;
      };
      const record: Projection | undefined = result('recents');
      const detail: { row: { next_action: string } } | undefined = result('next');
      calls.push({ offered, record });
      const tool = (id: string, name: string, args: unknown) => ({
        role: 'assistant',
        content: null,
        tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }]
      });
      const routed = body.messages.some(
        m =>
          m.role === 'system' && String(m.content).includes(`[Refresh from REAPER](${ownerRoute})`)
      );
      let message: ReturnType<typeof tool> | { role: string; content: string } = {
        role: 'assistant',
        content: routed ? `Refresh from REAPER: ${ownerRoute}` : 'No shared Recent Projects view.'
      };
      if (record && !detail)
        message = tool('next', 'home_library_detail', { entry_id: record.rows[0].id });
      else if (record && detail)
        message = {
          role: 'assistant',
          content: `${record.rows[0].name} matched ${record.source}. Last checked: ${record.last_checked} (${record.state}), not an open time. Your saved next step: ${detail.row.next_action}`
        };
      else if (offered)
        message = tool('recents', 'home_library_search', { view: 'recent_projects' });
      return send({
        id: 'fixture',
        object: 'chat.completion',
        created: 1,
        model,
        choices: [
          { index: 0, finish_reason: 'tool_calls' in message ? 'tool_calls' : 'stop', message }
        ],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 }
      });
    } catch {
      return send({ error: { message: 'Unexpected fixture traffic' } }, 500);
    }
  });
  // Bind exclusively BEFORE configuring the model. Never query a listener
  // belonging to another session, even if it appeared since shell preflight.
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(Number(process.env.ORI_RESUME_MODEL_PORT), '127.0.0.1', resolve);
  });
  try {
    let v = await check('view');
    if (v.enabled) v = await check('forget', v.epoch);
    list();
    v = await check('allow', v.epoch);
    v = await check('refresh', v.epoch);
    expect(v.state).toBe('matches');
    // If chat secretly rereads REAPER, its answer would now be empty.
    ini('[reaper]\nnumrecent=0\n');
    await json(
      await request.post('/api/settings/system-model', { data: { provider: 'lmstudio', model } })
    );
    await json(
      await request.put(`${home}/roles/portfolio_manager`, {
        data: { mode: 'create', name: 'Fixture Portfolio Manager' }
      })
    );
    await json(await request.post(`${home}/rename`, { data: { name: 'Session Writing Room' } }));
    const ws = await json(await request.get(home));
    expect(ws.name).toBe('Session Writing Room');
    ownerRoute = `/workspaces/${ws.folder_slug}?mode=details#reaper-recent-projects`;
    const manager = ws.agent_instances.find(
      (i: { role_id: string }) => i.role_id === 'portfolio_manager'
    ).name;
    const { session } = await json(
      await request.post('/api/sessions', {
        data: { agent_name: manager, title: 'Synthetic music question', folder_id: ws.id }
      })
    );
    const ask = (question = 'What did I open last?') =>
      request.post('/api/chat', {
        headers: {
          'X-Session-ID': session.id,
          Origin: new URL(process.env.PLAYWRIGHT_BASE_URL!).origin
        },
        data: {
          agent_name: manager,
          question,
          route_context: {
            surface: 'workspace_detail',
            workspace_id: ws.id,
            page_path: `/workspaces/${ws.folder_slug}`
          }
        }
      });
    expect((await json(await ask())).response).toContain('No shared');
    expect(calls.some(c => c.offered)).toBe(false);
    v = await check('share', v.epoch);
    const direct = await json(await ask('/tool home_library_search {"view":"recent_projects"}'));
    expect(direct).toMatchObject({ direct_tool_call: true, success: false });
    expect(JSON.stringify(direct)).not.toContain('Night Drive');
    const answer = await json(await ask());
    expect(answer.response).toContain('Night Drive');
    expect(answer.response).toContain('Comp the bridge.');
    expect(answer.response).toContain(`Last checked: ${v.last_checked} (matches)`);
    const projection = calls.find(c => c.record)?.record;
    expect(projection).toEqual({
      state: 'matches',
      source: v.source,
      last_checked: v.last_checked,
      has_more: false,
      rows: v.rows.map(({ id, name }: CatalogRow) => ({ id, name }))
    });
    expect(answer.toolCalls.map((c: { function: string }) => c.function)).toEqual([
      'home_library_search',
      'home_library_detail'
    ]);
    for (const word of ['Night Drive', 'Comp the bridge.', '"EP"', v.epoch])
      expect(JSON.stringify(answer.toolCalls)).not.toContain(word);
    expect(answer.action_receipts || []).toHaveLength(0);
    // A real project-role chat gets the Home link, not its sibling list or
    // a private reader tool, even while sharing with the Manager is on.
    const song = '/api/workspaces/finder-child';
    await json(
      await request.put(`${song}/roles/reaper-assistant`, {
        data: { mode: 'create', name: 'Fixture REAPER Assistant' }
      })
    );
    const child = await json(await request.get(song));
    const childAgent = child.agent_instances.find(
      (i: { role_id: string }) => i.role_id === 'reaper-assistant'
    ).name;
    const askSong = async (song: { id: string; folder_slug: string }, agent: string) => {
      const { session } = await json(
        await request.post('/api/sessions', {
          data: { agent_name: agent, folder_id: song.id, title: 'Synthetic Song question' }
        })
      );
      const start = calls.length;
      const { response } = await json(
        await request.post('/api/chat', {
          headers: {
            'X-Session-ID': session.id,
            Origin: new URL(process.env.PLAYWRIGHT_BASE_URL!).origin
          },
          data: {
            agent_name: agent,
            question: 'Where can I refresh recent projects?',
            route_context: {
              surface: 'workspace_detail',
              workspace_id: song.id,
              page_path: `/workspaces/${song.folder_slug}`
            }
          }
        })
      );
      expect(calls.length).toBeGreaterThan(start);
      expect(calls.slice(start).some(c => c.offered || c.record)).toBe(false);
      return response;
    };
    expect(await askSong(child, childAgent)).toContain(ownerRoute);

    // Create a Home-free Song by explicit variant, review and commit. The
    // same question must not borrow a neighboring Home's navigation hint.
    const { template } = await json(
      await request.post('/api/project-templates/plugin%3Areaper-plugin%3Areaper-song/variants', {
        data: {
          name: 'Fixture standalone Song',
          group_requirement: {
            schema_version: 2,
            policy: 'none',
            assistant_project_id: 'reaper-song-team'
          }
        }
      })
    );
    const soloAgent = 'Fixture Solo REAPER Assistant';
    const soloInput = {
      name: 'Fixture Solo Song',
      template_id: template.id,
      group_composition: 'standalone',
      role_staffing: [
        {
          role_id: 'reaper-assistant',
          mode: 'create',
          name: soloAgent,
          provider: 'lmstudio',
          model
        }
      ]
    };
    const { group_requirement_review: review } = await json(
      await request.post('/api/workspaces', {
        data: { ...soloInput, group_requirement_review: true }
      })
    );
    expect(review.state).toBe('ready_standalone');
    const { folder: solo } = await json(
      await request.post('/api/workspaces', {
        data: {
          ...soloInput,
          group_review_token: review.review_token,
          idempotency_key: randomUUID()
        }
      })
    );
    expect(
      (await json(await request.get(`/api/workspaces/${solo.id}/assistant-program`))).available
    ).toBe(false);
    expect(await askSong(solo, soloAgent)).toBe('No shared Recent Projects view.');
    const after = await check('view');
    expect(after.last_checked).toBe(v.last_checked);
    expect(after.rows).toEqual(v.rows);
    await json(await request.post('/api/plugins/reaper-plugin/disable'));
    expect((await json(await ask())).response).toContain(`Last checked: ${v.last_checked} (stale)`);
    // Offline Forget must also work after the Home package itself is lost;
    // no still-authorized titles may be returned with both packages disabled.
    await json(await request.post('/api/plugins/music-project-management/disable'));
    expect(await check('view')).toMatchObject({
      available: false,
      state: 'stale',
      rows: [],
      last_checked: v.last_checked
    });
    const forgotten = await check('forget', v.epoch);
    expect(forgotten).toMatchObject({ enabled: false, shared: false, state: 'unknown', rows: [] });
    await json(await request.post('/api/plugins/music-project-management/enable'));
    const count = calls.length;
    expect((await json(await ask())).response).toContain('No shared');
    expect(calls.slice(count).some(c => c.offered)).toBe(false);
    await json(await request.post('/api/plugins/reaper-plugin/enable'));
  } finally {
    http.closeAllConnections();
    await new Promise<void>(resolve => http.close(() => resolve()));
  }
}
