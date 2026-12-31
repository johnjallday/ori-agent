import { createServer } from 'node:http';

type Scenario = {
  mode?: 'success' | 'failure' | 'ambiguous' | 'ordinary';
  createNow?: boolean;
  name?: string;
  // Override the synthetic model reply, not the build session or wizard.
  reply?: Record<string, unknown>;
};

// The only synthetic integration: a local OpenAI-compatible model endpoint.
// Build sessions, held selections and creator gates remain real.
// Use only an isolated app with LM_STUDIO_BASE_URL=http://127.0.0.1:8940/v1
// and LM_STUDIO_MODEL=ori-synthetic-model. Never change production settings.
export async function startWorkspaceBuildModel(
  options: {
    nonBuildReply?: Record<string, unknown>;
    // Only synthetic Documents names, never an agent prompt or transcript.
    documentsReply?: (
      folders: string[],
      inside?: unknown,
      guide?: boolean
    ) => Record<string, unknown> | Promise<Record<string, unknown>>;
    excerptsReply?: (rows: { name: string; text: string }[]) => Record<string, unknown>;
    nonBuildText?: string;
    forbiddenMarker?: string;
    guideMarker?: string;
    // One chat turn of an agent that was offered tools: say something, or call one.
    chatReply?: (turn: {
      tools: string[];
      system: string;
      last: { role: string; content: string };
    }) => { text?: string; call?: { name: string; arguments: unknown } } | undefined;
  } = {}
) {
  let sequence = 0;
  let buildCalls = 0;
  let markerSeen = false;
  let guideTurns = 0;
  let scenario: Scenario = {};
  let barrier: { started: () => void; wait: Promise<void>; release: () => void } | undefined;
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.method === 'GET') {
      response.end(
        JSON.stringify({
          object: 'list',
          data: [{ id: 'ori-synthetic-model', object: 'model', owned_by: 'fixture' }]
        })
      );
      return;
    }
    // Classify without retaining/logging prompts. HQ background work may also
    // use this synthetic endpoint; count it separately from build inference.
    let payload = '';
    for await (const chunk of request) payload += chunk.toString();
    if (options.forbiddenMarker && payload.includes(options.forbiddenMarker)) markerSeen = true;
    if (
      options.guideMarker &&
      payload.includes('Owner-approved Base guide') &&
      payload.includes(options.guideMarker)
    )
      guideTurns++;
    const isBuild =
      payload.includes('workspace_build_reply') ||
      payload.includes('Right now you are setting up a new workspace');
    sequence++;
    if (isBuild) buildCalls++;
    const selected = isBuild ? { ...scenario } : {};
    const held = isBuild ? barrier : undefined;
    held?.started();
    if (held) await held.wait;
    const suffix = `${Date.now()}-${sequence}`;
    const ambiguous = selected.mode === 'ambiguous';
    const reply = {
      say: ambiguous
        ? 'The metadata does not establish what you want to do.'
        : 'Suggested a blank notebook workspace. Review and edit it before creating.',
      ask: {
        question: ambiguous ? 'What would you like to do with this folder?' : '',
        choices: ambiguous
          ? [
              { id: 'organize', label: 'Organize files' },
              { id: 'project', label: 'Work on a project' }
            ]
          : [],
        allow_free_text: true
      },
      patch: {
        set: ambiguous ? ['none'] : ['blueprint_id', 'name', 'description', 'goal', 'team'],
        blueprint_id: '',
        name: selected.name || `Synthetic project ${suffix}`,
        description: 'Synthetic folder review fixture',
        goal: 'Review synthetic inbox files',
        inputs: [],
        parent_id: '',
        ask_folder: false,
        tags: [],
        color: '',
        team: {
          mode: 'agentless',
          roles: [],
          saved_agents: [],
          agents: []
        }
      },
      why: [],
      alternatives: [],
      ready: !ambiguous,
      create_now: selected.createNow === true
    };
    let documentsReply;
    if (options.documentsReply && payload.includes('folders_by_id_starting_at_1')) {
      const names = JSON.parse(JSON.parse(payload).messages.at(-1).content);
      documentsReply = await options.documentsReply(names.folders_by_id_starting_at_1);
    }
    // First look uses literal names. Reuse fixtures that also exercise the
    // older numbered Library batches without changing their contract.
    if (
      (options.documentsReply || options.nonBuildReply) &&
      payload.includes('folder_names') &&
      payload.includes('loose_files')
    ) {
      const { folder_names: folders, context_by_folder } = JSON.parse(
        JSON.parse(payload).messages.at(-1).content
      );
      const answer =
        (await options.documentsReply?.(
          folders,
          context_by_folder,
          payload.includes('You look after the Documents folder')
        )) || options.nonBuildReply;
      if (answer)
        documentsReply = JSON.parse(
          JSON.stringify(answer, (field, entries) =>
            (field === 'folders' || field === 'next') && Array.isArray(entries)
              ? entries.map(id => (typeof id === 'number' ? folders[id - 1] : id))
              : entries
          )
        );
    }
    if (options.excerptsReply && payload.includes('Which folders do these excerpts connect?')) {
      documentsReply = options.excerptsReply(
        JSON.parse(JSON.parse(payload).messages.at(-1).content)
      );
    }
    const chat = options.chatReply && payload.includes('"tools"') ? JSON.parse(payload) : undefined;
    const said = chat?.messages
      ? options.chatReply!({
          tools: (chat.tools || []).map((t: { function: { name: string } }) => t.function.name),
          system: chat.messages
            .filter((m: { role: string }) => m.role === 'system')
            .map((m: { content: string }) => m.content)
            .join('\n'),
          last: chat.messages.at(-1)
        })
      : undefined;
    response.end(
      JSON.stringify({
        id: 'synthetic',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: 'ori-synthetic-model',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: said
                ? said.text || ''
                : !isBuild && options.nonBuildText !== undefined
                  ? options.nonBuildText
                  : selected.mode === 'failure'
                    ? 'not valid JSON'
                    : JSON.stringify(
                        isBuild
                          ? selected.reply || reply
                          : documentsReply || options.nonBuildReply || reply
                      ),
              ...(said?.call && {
                tool_calls: [
                  {
                    id: `call-${suffix}`,
                    type: 'function',
                    function: {
                      name: said.call.name,
                      arguments: JSON.stringify(said.call.arguments)
                    }
                  }
                ]
              })
            },
            finish_reason: said?.call ? 'tool_calls' : 'stop'
          }
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
      })
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(8940, '127.0.0.1', resolve);
  });
  const stop = async () => {
    barrier?.release();
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  };
  return Object.assign(stop, {
    markerSeen: () => markerSeen,
    guideTurns: () => guideTurns,
    calls: () => buildCalls,
    totalCalls: () => sequence,
    scenario(value: Scenario = {}) {
      scenario = value;
    },
    // Tests wait for admission, then release explicitly. No timing/reply-order
    // assumptions; all calls made while held share the same barrier.
    hold() {
      let announce!: () => void, release!: () => void;
      const started = new Promise<void>(resolve => {
        announce = resolve;
      });
      const wait = new Promise<void>(resolve => {
        release = resolve;
      });
      barrier = { started: announce, wait, release };
      return {
        started,
        release: () => {
          release();
          barrier = undefined;
        }
      };
    }
  });
}
