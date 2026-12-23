import { createServer, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';

export type SentFolder = { id?: string; folder: string; in?: string; holds?: string };
type Suggestion = { id?: string; label: string; reason: string };

// Stands in for the assistant's model on the lmstudio provider, for the one
// turn that reads folder names. It keeps every names request it got, so a spec
// can check what left Ori, and answers what the spec says. Start the server
// with LM_STUDIO_BASE_URL=http://127.0.0.1:<port>/v1.
export async function namesModel(
  models: string[],
  port = Number(new URL(process.env.LM_STUDIO_BASE_URL || 'http://127.0.0.1:8942').port)
) {
  const requests: any[] = [];
  const waiting: (() => void)[] = [];
  let held = false;
  let dropped = 0;
  let server: Server | null = null;
  let answer: (folders: SentFolder[]) => Suggestion[] | string = () => [];

  const send = (res: ServerResponse, body: unknown) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const folders = (request: any): SentFolder[] =>
    request.messages
      .at(-1)
      .content.split('\n')
      .slice(1, -1)
      .map((line: string) => JSON.parse(line));

  async function start() {
    server = createServer(async (req, res) => {
      if (req.url === '/v1/models')
        return send(res, { data: models.map(id => ({ id, object: 'model' })) });
      let text = '';
      for await (const chunk of req) text += chunk;
      const request = JSON.parse(text);
      const reply = (content: string) =>
        send(res, {
          model: request.model,
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }]
        });
      // Anything else Ori asks its default model for is no part of this.
      if (!String(request.messages?.[0]?.content).includes('one block of folders'))
        return reply('Fine.');
      requests.push(request);
      res.on('close', () => {
        if (!res.writableEnded) dropped++;
      });
      if (held) await new Promise<void>(go => waiting.push(go));
      const said = answer(folders(request));
      reply(typeof said === 'string' ? said : JSON.stringify({ suggestions: said }));
    });
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  }
  await start();
  return {
    requests,
    folders,
    start,
    // How many requests Ori hung up on before they were answered.
    dropped: () => dropped,
    say: (next: typeof answer) => (answer = next),
    // Suggests these folders by the handle each was sent with.
    suggest: (...named: [name: string, label: string, reason: string][]) =>
      (answer = sent =>
        named.flatMap(([name, label, reason]) => {
          const id = sent.find(folder => folder.folder === name)?.id;
          return id ? [{ id, label, reason }] : [];
        })),
    hold: () => (held = true),
    release() {
      held = false;
      for (const go of waiting.splice(0)) go();
    },
    async stop() {
      if (!server) return;
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
      server = null;
    }
  };
}
