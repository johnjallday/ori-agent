// Harmless, dependency-free stdio MCP fixture. No access to Notes or user files.
const readline = require('node:readline');
const fs = require('node:fs');
const tools = [
  ['read_demo', { readOnlyHint: true }],
  ['write_demo', { readOnlyHint: false }],
  ['delete_demo', { destructiveHint: true }]
].map(([name, annotations]) => ({ name, annotations, inputSchema: { type: 'object' } }));
readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id == null) return;
  let result = {};
  if (method === 'initialize') {
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'notebook', version: '1' }
    };
  } else if (method === 'tools/list') {
    result = { tools };
  } else if (method === 'tools/call') {
    if (process.env.ORI_FIXTURE_CALL_LOG)
      fs.appendFileSync(process.env.ORI_FIXTURE_CALL_LOG, `${params.name}\n`);
    result = { content: [{ type: 'text', text: 'demo notebook: violets' }] };
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
});
