// Live, opt-in acceptance check. See docs/testing/hq-assistant-connected-servers.md.
// Never run against a personal install or a real notes app.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { chromium } from 'playwright';

const [url, sandbox, output, provider, stage = 'all'] = process.argv.slice(2);
assert(['all', 'journey', 'edges', 'offline'].includes(stage));
const base = new URL(url);
assert(['localhost', '127.0.0.1'].includes(base.hostname));
assert(['claude', 'claude_code'].includes(provider));
assert(basename(sandbox).startsWith('ori-demo.'));
assert.equal(
  readFileSync(join(sandbox, '.ori-demo-owner'), 'utf8').trim(),
  `worktree=${realpathSync('.')}`
);
const out = resolve(output);
mkdirSync(out, { recursive: true });
const logPath = join(sandbox, 'notebook-calls.jsonl');
const calls = () =>
  existsSync(logPath)
    ? readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
    : [];
async function api(path, body, headers, method) {
  const res = await fetch(new URL(path, base), {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(150000)
  });
  assert(res.ok, `${path}: HTTP ${res.status}`);
  return res.json();
}
const hq = await api(
  `/api/workspaces/${(await api('/api/personal-assistant')).personal_assistant.hq_workspace_id}`
);
assert.equal(realpathSync(hq.home_directory), realpathSync(sandbox));
assert.equal(hq.entry_agent_name, 'Atlas');
const binding = hq.mcp_bindings.find(b => b.id === 'demo');
assert.equal(binding.server_name, 'hq-notebook');
assert(
  hq.mcp_bindings.every(
    b => !b.enabled || b.id === 'demo' || (b.managed_files && b.server_name === 'filesystem')
  )
);
const project = (await api('/api/workspaces')).workspaces.find(
  w => w.name === 'Demo Correspondence'
);
assert(project);
for (const [name, log] of [
  ['hq-notebook', 'notebook-calls.jsonl'],
  ['page-notebook', 'page-calls.jsonl']
]) {
  const details = await api(`/api/mcp/servers/${name}/details`);
  assert.equal(basename(details.command), 'python3');
  assert.deepEqual(details.args, [
    resolve('internal/mcp/testdata/chatwrite/notebook.py'),
    join(sandbox, log)
  ]);
}
const endpoint = `/api/workspaces/${hq.id}/mcp-bindings/demo`;
const ctx = w => ({
  origin: 'personal_assistant_panel',
  context_version: 1,
  page_path: w ? '/workspaces/' + w.folder_slug : '/',
  workspace_id: w?.id || '',
  workspace_slug: w?.folder_slug || ''
});
const route = (q, w) => api('/api/home-assistant/route', { prompt: q, context: ctx(w) });
const ask = async (q, sid = '', w = null) => {
  const d = await api('/api/home-assistant/ask', {
    prompt: q,
    intent: 'assistant_conversation',
    context: ctx(w),
    conversation: { id: sid }
  });
  assert(!d.model_unavailable, `Default model unavailable: ${d.failure_reason}`);
  return d;
};
const decide = (c, choice) =>
  api('/api/chat/write-card', { id: c.id, choice }, { 'X-Session-ID': c.session_id });
const journal = [];
const pass = s => {
  journal.push(s);
  console.log('PASS', provider, s);
  writeFileSync(join(out, `${provider}-${stage}-checks.json`), JSON.stringify(journal, null, 2));
};
await api('/api/settings/system-model', {
  provider,
  model: provider === 'claude' ? 'claude-haiku-4-5' : 'haiku'
});
const q = 'Add violets to the demo notebook. Use notebook_add with the title violets.';
const peek =
  'What is in the demo notebook? Use notebook_peek with the title Fern and answer from its result.';
async function pending() {
  const n = calls().length;
  const d = await ask(q);
  assert.equal(calls().length, n);
  assert.equal(d.write_card?.calls?.[0]?.tool, 'notebook_add');
  assert.deepEqual(JSON.parse(d.write_card.calls[0].arguments), { title: 'violets' });
  return d.write_card;
}
if (stage === 'all' || stage === 'journey') {
  const first = calls().length;
  const read = await ask(peek);
  assert.equal(read.server_reads?.[0]?.connection, 'Demo Notebook');
  assert.deepEqual(JSON.parse(read.server_reads[0].arguments), { title: 'Fern' });
  assert.equal(calls().length, first + 1);
  assert.match(read.response, /Fern/i);
  pass('same-reply read and exact host receipt');
  assert.equal((await route(q)).intent, 'assistant_conversation');
  const declined = await pending();
  const n = calls().length;
  await decide(declined, 'decline');
  assert.equal(calls().length, n);
  assert.equal((await decide(declined, 'status')).write_card.state, 'Declined');
  pass('decline: no write');
  const card = await pending();
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    async function open(w, width, sid) {
      const p = await context.newPage();
      await p.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const closeWelcome = p.locator('[data-hq-firstvisit-action="close"]:visible').first();
      await p.addLocatorHandler(closeWelcome, () => closeWelcome.click());
      await p.goto(new URL(ctx(w).page_path, base).href);
      const panel = p.locator('#personalAssistantPanel');
      if (!(await panel.isVisible())) await p.locator('#personalAssistantLauncher').click();
      if (w) {
        await p.waitForFunction(() => Boolean(window.PersonalAssistantRecipient?.current()?.kind));
        if (
          await p.evaluate(() => window.PersonalAssistantRecipient.current().kind !== 'personal')
        ) {
          await p.locator('#personalAssistantRecipientButton').click();
          await p.locator('#personalAssistantRecipientMenu [data-recipient="personal"]').click();
        }
      }
      await p.locator('#personalAssistantConversationMenu').click();
      await p.locator('#personalAssistantConversationContinue').click();
      await p.locator(`#personalAssistantConversationList [data-conversation-id="${sid}"]`).click();
      return p;
    }
    for (const [label, w] of [
      ['home', null],
      ['hq', hq],
      ['workspace', project]
    ])
      for (const width of [1440, 390]) {
        const p = await open(w, width, read.conversation.id);
        const receipt = p.getByText('Read with Demo Notebook: notebook_peek', { exact: true });
        await receipt.click();
        // Receipts belong inside the bubble, not squeezed beside a long answer
        // by the drawer's horizontal message row.
        assert(
          await receipt.evaluate(
            el =>
              el.closest('details')?.parentElement ===
              el.closest('[data-message-role="assistant"]')?.firstElementChild
          )
        );
        await p.screenshot({ path: join(out, `${provider}-${label}-${width}-read.png`) });
        await p.close();
        const c = await open(w, width, card.session_id);
        const box = c.locator('#homeAssistantConversation [aria-label="Connected tool request"]');
        await box.getByRole('button', { name: 'Confirm' }).waitFor();
        assert((await box.boundingBox()).width <= width);
        await c.screenshot({ path: join(out, `${provider}-${label}-${width}-card.png`) });
        await c.close();
      }
    pass('Home/HQ/other workspace × desktop/phone: card and read values reopened via Continue');
    const p = await open(null, 1440, card.session_id);
    const p2 = await open(null, 1440, card.session_id);
    await p.reload();
    const confirm = p
      .locator('#homeAssistantConversation')
      .getByRole('button', { name: 'Confirm', exact: true });
    await confirm.waitFor();
    const response = p.waitForResponse(
      r =>
        r.url().endsWith('/api/chat/write-card') &&
        r.request().postDataJSON()?.choice === 'confirm',
      { timeout: 150000 }
    );
    await confirm.click();
    const answer = await (await response).json();
    assert(answer.conversation?.stored);
    await p.getByText(answer.response, { exact: true }).first().waitFor();
    assert.equal(calls().length, n + 1);
    assert.equal(calls().at(-1).tool, 'notebook_add');
    assert.equal((await decide(card, 'confirm')).write_card.state, 'Ran');
    assert.equal(calls().length, n + 1);
    await p2.getByText('Atlas · Ran', { exact: true }).waitFor({ timeout: 15000 });
    pass('reload and second tab: confirm once, reply stored');
  } finally {
    await browser.close();
  }
}
if (stage === 'all' || stage === 'edges') {
  const withdrawn = await pending();
  const before = calls().length;
  await ask('Hello!', withdrawn.session_id);
  assert.equal((await decide(withdrawn, 'confirm')).write_card.state, 'Not run');
  assert.equal(calls().length, before);
  pass('new message withdraws only this conversation’s pending write');
  const pageRead = await ask(peek, '', project);
  assert.equal(pageRead.server_reads?.[0]?.connection, 'Demo Notebook');
  assert(!existsSync(join(sandbox, 'page-calls.jsonl')));
  pass('other workspace turn uses HQ notebook, not its own connection');
  assert.equal((await route('send Dana the invoice', project)).matched_agent, 'Inbox Email');
  assert.equal((await route('create a workspace for my album')).intent, 'workspace_create');
  assert((await ask('remember that I prefer mornings')).memory_review);
  assert.equal((await ask('run the tests in my repo')).confirmation?.action_type, 'hire_agent');
  pass('email agent, workspace/memory reviews, unmatched-action hire offer');
  const off = await ask(
    'Delete a note with notebook_record in Demo Notebook. If this tool is off, tell me where to turn it on.'
  );
  assert(!off.write_card);
  assert.match(off.response, /off|disabled/i);
  await api(endpoint + '/delete-tools', { tool: 'notebook_record', on: true });
  try {
    const d = await ask('Use notebook_record in Demo Notebook with title Fern.');
    assert(d.write_card?.calls[0]?.can_delete);
    await decide(d.write_card, 'decline');
  } finally {
    await api(endpoint + '/delete-tools', { tool: 'notebook_record', on: false });
  }
  pass('destructive tool off, then delete disclosure when enabled');
  const search = 'Use notebook_search with title Iris to search the demo notebook.';
  const unclassed = await ask(search);
  assert(unclassed.write_card?.calls[0]?.read_choice);
  try {
    await decide(unclassed.write_card, unclassed.write_card.calls[0].read_choice);
    const direct = await ask(search);
    assert.equal(direct.server_reads?.[0]?.tool, 'notebook_search');
    const b = (await api(`/api/workspaces/${hq.id}`)).mcp_bindings.find(v => v.id === 'demo');
    assert(b.chat_read_marks.includes('notebook_search'));
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const close = page.locator('[data-hq-firstvisit-action="close"]:visible').first();
      await page.addLocatorHandler(close, () => close.click());
      await page.goto(new URL(ctx(hq).page_path, base).href);
      await page.getByRole('button', { name: 'Map', exact: true }).click();
      await page.getByRole('button', { name: /Lead.*Atlas/i }).click();
      await page.getByRole('button', { name: /Open the Workshop/ }).click();
      const undo = page.getByRole('button', { name: 'Ask again for notebook_search' });
      await undo.click({ trial: true });
      await page.screenshot({ path: join(out, `${provider}-hq-ask-again.png`) });
      const saved = page.waitForResponse(
        r => r.url().endsWith('/demo/ask-again') && r.request().method() === 'POST'
      );
      await undo.click();
      assert((await saved).ok());
      const current = (await api(`/api/workspaces/${hq.id}`)).mcp_bindings.find(
        v => v.id === 'demo'
      );
      assert(!current.chat_read_marks?.includes('notebook_search'));
    } finally {
      await browser.close();
    }
  } finally {
    const binding = (await api(`/api/workspaces/${hq.id}`)).mcp_bindings.find(v => v.id === 'demo');
    if (binding.chat_read_marks?.includes('notebook_search'))
      await api(endpoint + '/ask-again', { tool: 'notebook_search' });
  }
  pass('only-reads → direct next time; HQ toolbox mark undone');
  const stale = await pending();
  const beforeRemoval = calls().length;
  await api(endpoint, { enabled: false }, null, 'PATCH');
  try {
    assert.equal((await decide(stale, 'confirm')).write_card.state, 'Expired');
    assert.equal(calls().length, beforeRemoval);
    assert.notEqual((await route(q)).intent, 'assistant_conversation');
  } finally {
    await api(endpoint, { enabled: true }, null, 'PATCH');
  }
  pass('removed connection expires card before any call; empty-HQ routing unchanged');
  const beforeBrief = calls().length;
  await api('/api/personal-hq/brief/refresh', {});
  for (let i = 0; i < 100; i++) {
    const status = await api('/api/personal-hq/brief/status');
    if (status.status === 'succeeded') break;
    assert(i < 99, 'brief did not succeed');
    await new Promise(r => setTimeout(r, 500));
  }
  assert.equal(calls().length, beforeBrief);
  pass('daily brief succeeds without a notebook call');
}
if (stage !== 'journey') {
  const bad = 'hq-unavailable-probe';
  await api('/api/mcp/servers', {
    name: bad,
    command: join(sandbox, 'absent-fixture-command'),
    enabled: true
  });
  try {
    // After startup migration a new binding isn't in the hire's pinned
    // toolbox. Keep its granted ID and point it at the stopped fixture.
    await api(endpoint, { server_name: bad, alias: 'Absent Notebook' }, null, 'PATCH');
    try {
      const d = await ask(
        'Which of my connected servers is unavailable for a lookup right now? Tell me its name.'
      );
      assert.match(d.response, /Absent Notebook/i);
      assert.match(
        d.response,
        /unavailable|not available|could not|cannot|not (?:currently )?(?:accessible|connected|responding)/i
      );
    } finally {
      await api(
        endpoint,
        { server_name: binding.server_name, alias: binding.alias },
        null,
        'PATCH'
      );
    }
  } finally {
    await api('/api/mcp/servers/' + bad, null, null, 'DELETE');
  }
  pass('a server that cannot start is named and the turn still answers');
}
