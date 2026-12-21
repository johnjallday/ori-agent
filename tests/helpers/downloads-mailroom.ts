import { expect, test, type Page, type APIResponse } from '@playwright/test';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { readFileSync, realpathSync } from 'node:fs';

// A real text-bearing PDF, one page for each entry. Keep the text ASCII so
// string offsets are byte offsets, without parentheses and in short lines.
export function textPDF(lines: string[]) {
  let pdf = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f '];
  const kids = lines.map((_, i) => `${4 + 2 * i} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${lines.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  for (const line of lines) {
    // Text past the page's right edge is cut off, as it is on paper.
    const stream = `BT /F 12 Tf 72 720 Td (${line.split('\n').join(') Tj 0 -18 Td (')}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
    );
  }
  for (const [i, body] of objects.entries()) {
    offsets.push(`${String(pdf.length).padStart(10, '0')} 00000 n `);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  return `${pdf}xref\n0 ${offsets.length}\n${offsets.join('\n')}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

export type ModelTurn = { model: string; system: string; input: any; raw: string };

// A model server on this Mac, in the shape LM Studio answers in. It records
// everything Ori sends, so a test can say that nothing left. Start the demo
// with LM_STUDIO_BASE_URL=http://127.0.0.1:<port>/v1.
export async function localModel(port: number, models = ['fixture-small', 'fixture-large']) {
  const turns: ModelTurn[] = [];
  const fixture = {
    turns,
    // What the model says next: a reply, or a status to fail with.
    reply: async (_turn: ModelTurn): Promise<string | number> => 'A short answer.',
    close: () =>
      new Promise<void>(done => {
        server.close(() => done());
        server.closeAllConnections();
      })
  };
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url?.endsWith('/models'))
      return void res.end(JSON.stringify({ data: models.map(id => ({ id, object: 'model' })) }));
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const turn = {
      model: body.model,
      system: body.messages[0].content,
      input: JSON.parse(body.messages.at(-1).content),
      raw
    };
    turns.push(turn);
    const said = await fixture.reply(turn);
    if (res.destroyed) return;
    if (typeof said === 'number') return void res.writeHead(said).end('{"error":"fixture"}');
    res.end(
      JSON.stringify({
        id: 'fixture',
        object: 'chat.completion',
        model: body.model,
        choices: [
          { index: 0, message: { role: 'assistant', content: said }, finish_reason: 'stop' }
        ],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 }
      })
    );
  });
  await new Promise<void>((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
  return fixture;
}

export const evidence = 'tasks/evidence-downloads-living-workspace';
const sandbox = process.env.ORI_MAILROOM_SANDBOX;

export function requireMailroomDemo() {
  test.skip(!sandbox || process.platform !== 'darwin', 'Needs a fresh isolated Mac wt demo');
  test.describe.configure({ retries: 0, timeout: 90000 });
}

export async function json(r: APIResponse) {
  expect(r.ok(), `${r.url()} ${r.status()}: ${(await r.text()).slice(0, 280)}`).toBeTruthy();
  return r.json();
}

// Never create a file before confirming both worktree and running server.
export async function demoHome(page: Page) {
  const home = realpathSync(sandbox!);
  expect(home).toMatch(/\/ori-(demo|e2e)\.[^/]+$/);
  expect(readFileSync(join(home, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const settings = await json(await page.request.get('/api/settings/workspace-root'));
  expect(settings.default_workspace_root).toBe(join(home, 'Ori Workspaces'));
  return home;
}
