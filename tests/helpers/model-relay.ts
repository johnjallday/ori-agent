import { createServer } from 'node:http';
import { once } from 'node:events';

export type Relayed = { body: any; status: number; from: number; to: number };

// Stands between Ori and a real provider for a run that has to show what Ori
// sent: it keeps each model request's body, never a header, and when it
// was open. Start the server with the provider's base URL set to
// http://127.0.0.1:<port>.
export async function modelRelay(port: number, upstream: string) {
  const sent: Relayed[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers))
      if (value && !['host', 'connection', 'content-length', 'accept-encoding'].includes(name))
        headers.set(name, String(value));
    let kept: Relayed | undefined;
    if (req.method === 'POST') {
      kept = { body: JSON.parse(body.toString()), status: 0, from: Date.now(), to: 0 };
      sent.push(kept);
    }
    try {
      const answer = await fetch(upstream + req.url, {
        method: req.method,
        headers,
        body: req.method === 'POST' ? body : undefined
      });
      if (kept) kept.status = answer.status;
      res.writeHead(answer.status, {
        'Content-Type': answer.headers.get('content-type') || 'application/json'
      });
      for await (const chunk of answer.body ?? []) res.write(chunk);
    } catch {
      if (!res.headersSent) res.writeHead(502);
    }
    if (kept) kept.to = Date.now();
    res.end();
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return {
    sent,
    stop: () =>
      new Promise<void>(done => {
        server.close(() => done());
        server.closeAllConnections();
      })
  };
}
