#!/usr/bin/env node
// A loopback stand-in for a workspace lead's model, for demos of Suggest
// folders on an isolated `wt demo` sandbox. It serves LM Studio's
// OpenAI-compatible API on 127.0.0.1 only, records every request it receives
// as one JSON line, and answers with folder choices from one fixed table: a
// name containing "receipt" goes to the listed folder named Invoices,
// "contract" to Contracts, "plan" to Plans and "notes" to Notes; anything
// else, or a folder that is not listed, stays where it is. It never reads
// the examples or rules it is sent. No paid or live model is involved.
//
// Usage: node scripts/fixture-folder-lead.mjs <port> <record.jsonl>
// Then start the demo server with LM_STUDIO_BASE_URL=http://127.0.0.1:<port>/v1
// and give the lead agent llm_provider "lmstudio", model "fixture-lead".
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [port, record] = process.argv.slice(2);
if (!/^\d+$/.test(port || '') || !record) {
  console.error('Usage: node scripts/fixture-folder-lead.mjs <port> <record.jsonl>');
  process.exit(2);
}

// answer reads the one user message Suggest folders sends: its JSON input.
function answer(body) {
  const message = [...(body.messages || [])].reverse().find(m => m.role === 'user');
  let input;
  try {
    input = JSON.parse(typeof message?.content === 'string' ? message.content : '');
  } catch {
    return { choices: {}, reasons: {} };
  }
  const folders = input.existing_folders || [];
  const listed = name => folders.find(f => f === name || f.endsWith('/' + name)) || '';
  const table = [
    [/receipt/i, 'Invoices', 'Receipts go with the invoices.'],
    [/contract/i, 'Contracts', 'A contract goes with the contracts.'],
    [/plan/i, 'Plans', 'Plans go with the plans.'],
    [/notes/i, 'Notes', 'Notes go with the notes.']
  ];
  const choices = {};
  const reasons = { '': 'The name gives nothing to go on.' };
  for (const file of input.files || []) {
    choices[file.name] = '';
    for (const [pattern, folder, why] of table) {
      const label = pattern.test(file.name) ? listed(folder) : '';
      if (label) {
        choices[file.name] = label;
        reasons[label] = why;
        break;
      }
    }
  }
  return { choices, reasons };
}

const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.method === 'GET') {
    res.end(JSON.stringify({ data: [{ id: 'fixture-lead', object: 'model' }] }));
    return;
  }
  let data = '';
  for await (const chunk of req) data += chunk;
  let body = {};
  try {
    body = JSON.parse(data);
  } catch {
    res.statusCode = 400;
    res.end('{}');
    return;
  }
  appendFileSync(record, JSON.stringify({ at: new Date().toISOString(), body }) + '\n', {
    mode: 0o600
  });
  res.end(
    JSON.stringify({
      id: 'fixture-lead',
      object: 'chat.completion',
      model: 'fixture-lead',
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: JSON.stringify(answer(body)) }
        }
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
    })
  );
});
server.listen(Number(port), '127.0.0.1', () => console.log(`fixture lead on 127.0.0.1:${port}`));
