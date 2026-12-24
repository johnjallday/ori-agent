import { createServer, type Server } from 'node:http';
import { once } from 'node:events';

export type LookRequest = { kind: 'look' | 'documents'; model: string; agent: string; at: number };

// Stands in for the managers' models on the lmstudio provider, for first looks:
// the bounded turn that may list folders, and Documents' one names-only call.
// It counts how many are open at once, so a spec can check that a line of looks
// sends one at a time. Everything else Ori asks is answered and kept apart in
// `other`. Start the server with LM_STUDIO_BASE_URL=http://127.0.0.1:<port>/v1.
export async function looksModel(
  models: string[],
  port = Number(new URL(process.env.LM_STUDIO_BASE_URL || 'http://127.0.0.1:8942').port)
) {
  const looks: LookRequest[] = [];
  const other: string[] = [];
  const waiting: (() => void)[] = [];
  let held = false;
  let open = 0;
  let most = 0;
  let fails: (request: LookRequest) => boolean = () => false;

  const server: Server = createServer(async (req, res) => {
    const send = (body: unknown, code = 200) => {
      if (res.destroyed) return;
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/v1/models')
      return send({ data: models.map(id => ({ id, object: 'model' })) });
    let text = '';
    for await (const chunk of req) text += chunk;
    const request = JSON.parse(text);
    const reply = (content: string) =>
      send({
        model: request.model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }]
      });
    const system = String(request.messages?.[0]?.content || '');
    const agent = system.match(/^You are (.+?), the agent for a folder/)?.[1];
    const documents =
      system.startsWith('You are the owner’s Documents manager') ||
      system.startsWith("You are the owner's Documents manager");
    if (!agent && !documents) {
      other.push(system.slice(0, 80));
      return reply('Fine.');
    }
    const look: LookRequest = {
      kind: documents ? 'documents' : 'look',
      model: request.model,
      agent: agent || 'Documents',
      at: Date.now()
    };
    looks.push(look);
    most = Math.max(most, ++open);
    // A held request ends with its caller, as when Ori stops.
    if (held)
      await new Promise<void>(go => {
        waiting.push(go);
        res.on('close', go);
      });
    open--;
    if (fails(look)) return send({ error: { message: 'stand-in failure' } }, 400);
    if (!documents)
      return reply('## What it is\nA folder of projects.\n\n## Next\nKeep the names in one style.');
    const sent = JSON.parse(String(request.messages.at(-1).content));
    const name = [...(sent.folders_by_id_starting_at_1 || []), ...(sent.loose_files || [])][0];
    reply(
      JSON.stringify({
        observation: `${name} looks like something you keep by hand.`,
        question: 'How do you usually look for these?',
        next: [],
        groups: []
      })
    );
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return {
    looks,
    other,
    most: () => most,
    open: () => open,
    hold: () => (held = true),
    // Lets the one request that is open go, and keeps holding the next.
    step: () => waiting.shift()?.(),
    release() {
      held = false;
      for (const go of waiting.splice(0)) go();
    },
    fail: (which: typeof fails) => (fails = which),
    async stop() {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    }
  };
}
