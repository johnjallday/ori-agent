# Verify connected servers in the Personal Assistant drawer

Use a **disposable demo**. Do not use Apple Notes, a real mailbox, an installed plugin service, or your personal workspace. The notebook here only writes a JSONL call log. Check that log rather than trusting a model's claim that it made a change.

## Set up the branch

1. Run `./scripts/demo-server.sh 18973` with test credentials supplied to that command (for example through `with-keys`). Note the printed `SANDBOX` and URL. Do not enable native MCP. In a second shell, run `./scripts/smoke.sh showfolder http://localhost:18973 hq` and `./scripts/smoke.sh showfolder http://localhost:18973 model claude claude-haiku-4-5`. This hires Atlas and creates My HQ. Use a fresh sandbox for another branch or a different user.
2. Register a stdio server **hq-notebook** in the demo's MCP settings. Use the absolute path to `python3`; its arguments are the absolute path to this checkout's `internal/mcp/testdata/chatwrite/notebook.py` and `$SANDBOX/notebook-calls.jsonl` (expand both paths). In **My HQ → Setup → Tools → MCP**, add the binding with alias **Demo Notebook**, enabled for Atlas. Leave `notebook_search` unclassified and delete tools off. Classify `notebook_add` as a write. For the automated check, create the binding with ID `demo` using `POST /api/workspaces/{hqID}/mcp-bindings` and JSON `{"id":"demo","server_name":"hq-notebook","alias":"Demo Notebook","tool_overrides":{"notebook_add":"write"}}`.
3. Create **Demo Correspondence** with an email/inbox agent named **Inbox Email**. Register **page-notebook** with the same program but `$SANDBOX/page-calls.jsonl`. Connect this one only to Demo Correspondence. No other server should be enabled in either workspace apart from Ori's built-in files binding, which the assistant deliberately excludes.

## Try the drawer

Phone examples from the fixture: [expanded read receipt](hq-assistant-connected-servers/read.png) · [write waiting for confirmation](hq-assistant-connected-servers/waiting.png).

1. On Home open **Personal Assistant**. Ask it to peek at `Fern` in Demo Notebook. Expect an answer, no card, and one log entry. Expand **Read with Demo Notebook: notebook_peek** to inspect the exact title. On a workspace page use the recipient menu to choose the **personal assistant**, not the entry agent. Ask again: the HQ log grows, the page notebook's log does not.
2. Say **Add violets to the demo notebook**. Inspect the server, tool and values on the card; no write should have been logged. Decline, then ask again. Leave this card waiting. Choose **New conversation** (or `/clear`), then use the conversation-title menu → **Continue…** to reopen it. Reload and open it in a second tab. Confirm in one: exactly one matching write, a **Ran** receipt, and a reply below. The other tab cannot run it again.
3. Ask again, then send a different message in that conversation: **Not run**. Turning off the connection or tool before a press gives **Expired** and no write. Restarting the demo server on the same sandbox also expires a waiting card. No action should run on reload.
4. `notebook_record` is marked destructive: the assistant should explain it is off in the HQ toolbox. Enable it in the demo and check the card's delete warning. For `notebook_search`, choose **This tool only reads, don’t ask again**. It runs directly next time; in **My HQ → Map → Atlas → Open the Workshop**, find that tool under Demo Notebook and choose **Ask again**. Its next use should wait on a card. The connection’s delete-tool switches are in the same Workshop.
5. **Send Dana the invoice** still routes to Inbox Email. **Create a workspace for my album** and **remember that I prefer mornings** keep their own reviews. **Run the tests in my repo** offers a hire; it does not execute tests. Refresh Daily Brief: no notebook log entry.

Run the repeatable API/browser checks after setup. For Claude Code, make the CLI available on `PATH`; the demo supports `ORI_CLAUDE_CREDENTIALS_DIR` as a read-only bridge without changing its sandboxed HOME. If using an organization-wide Anthropic key, configure the CLI's `anthropic-workspace-id` custom header in the wrapped process as well. Do not copy credentials or CLI configuration into the worktree. The runner checks the sandbox owner, fixture paths and HQ binding before selecting the Default model. It uses real model calls, changes only demo grants, captures desktop and phone views, and reports each assertion that passed. `edges` or `journey` as a fifth argument reruns only that part.

```sh
node scripts/verify-hq-connected-servers.mjs http://localhost:18973 "$SANDBOX" tasks/evidence-hq-assistant-connected-servers claude
node scripts/verify-hq-connected-servers.mjs http://localhost:18973 "$SANDBOX" tasks/evidence-hq-assistant-connected-servers claude_code
```

HQ chat does not install or connect servers. Folders, Ori Help, unattended runs, Ori's own reviewed actions, and saving a note to the second brain keep their existing behavior. Only call arguments are receipted; there is no persistent tool-result transcript or executable approval.
