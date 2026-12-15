import { createServer } from 'node:http';
import { once } from 'node:events';

// An opt-in wire check for the disposable demo only. No live accounts or
// provider credentials. Only bounded design choices reach the real local
// model. Refuse background inference; never print prompts or private values.
export async function watchDesignModel(model: string, privateMarker: string, offline = false) {
  const observed: { calls: number; leaked: boolean; other: number; unexpected: boolean } = {
    calls: 0,
    leaked: false,
    other: 0,
    unexpected: false
  };
  const ordinary = new Set<string>();
  let invalidNext = false;
  const server = createServer(async (req, res) => {
    const send = (body: unknown, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/v1/models') return send({ data: [{ id: model, object: 'model' }] });
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST') return send({}, 404);
    let body = '';
    for await (const chunk of req) body += chunk;
    if (body.includes(privateMarker)) {
      observed.leaked = true;
      return send({}, 403);
    }
    try {
      const data = JSON.parse(body);
      const properties = data.response_format?.json_schema?.schema?.properties;
      if (
        !(properties?.collection && (properties.question || properties.fields)) &&
        !properties?.source
      ) {
        observed.other++;
        if (
          /As a workspace designer|Design one tracker|Suggest only new fields|The owner already borrows|Choose the next design question|Reply with one JSON object containing only focus|WorkspaceDesignDraft|workspace-builder|preview_workspace|apply_changes|define_collection|build_view|build_tool/.test(
            body
          )
        )
          observed.unexpected = true;
        const last = data.messages?.at(-1);
        const stage = String(last?.content || '').match(
          /Reading check (before|cancelled|failed|after|interrupted)/
        )?.[1];
        if (stage && last.role === 'user') ordinary.add(stage);
        return send({
          model,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: stage ? `Reading reply ${stage}.` : 'I can help with that.'
              },
              finish_reason: 'stop'
            }
          ]
        });
      }
      if (
        data.model !== model ||
        data.tools?.length ||
        data.messages?.length !== 2 ||
        data.max_tokens !== 192 ||
        body.length > 2048
      ) {
        observed.unexpected = true;
        return send({}, 400);
      }
      if (offline || invalidNext) {
        invalidNext = false;
        return send({
          model,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'invalid output' },
              finish_reason: 'stop'
            }
          ]
        });
      }
      observed.calls++;
      const started = Date.now();
      const reply = await fetch('http://127.0.0.1:1234/v1/chat/completions', {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(26000)
      });
      if (!reply.ok) return send({}, reply.status);
      const result = await reply.json();
      console.log(
        'Local design call',
        observed.calls,
        body.length,
        'bytes',
        result.usage?.prompt_tokens,
        'in',
        result.usage?.completion_tokens,
        'out',
        Date.now() - started,
        'ms'
      );
      send(result);
    } catch {
      send({}, 503);
    }
  });
  server.listen(8940, '127.0.0.1');
  await once(server, 'listening');
  return {
    observed,
    ordinary,
    malformedOnce() {
      invalidNext = true;
    },
    close() {
      server.closeAllConnections();
      server.close();
    }
  };
}
