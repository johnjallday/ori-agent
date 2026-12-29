import { createServer, request } from 'node:http';
import { once } from 'node:events';

// Opt-in loopback relay for an isolated demo. Pass through the real local
// model's replies unchanged and keep only its chat requests in memory.
export async function observeLocalManager(endpoint: string) {
  const url = new URL(endpoint);
  if (
    url.origin !== endpoint ||
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.port === '11434'
  )
    throw Error('Choose a separate loopback OLLAMA_BASE_URL for the demo');
  const turns: {
    model: string;
    messages: { role: string; content: string }[];
    tools?: unknown[];
  }[] = [];
  const server = createServer(async (req, res) => {
    if (
      !['/api/chat', '/api/tags', '/api/show', '/api/ps', '/api/version'].includes(req.url || '')
    ) {
      res.writeHead(404).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === '/api/chat') turns.push(JSON.parse(body));
    const next = request(
      {
        hostname: '127.0.0.1',
        port: 11434,
        path: req.url,
        method: req.method,
        headers: { 'content-type': 'application/json' }
      },
      reply => {
        res.writeHead(reply.statusCode || 502, reply.headers);
        reply.pipe(res);
      }
    );
    next.on('error', () => res.writeHead(502).end());
    res.on('close', () => next.destroy());
    next.end(body);
  });
  server.listen(Number(url.port), '127.0.0.1');
  await once(server, 'listening');
  return {
    turns,
    stop: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    }
  };
}
