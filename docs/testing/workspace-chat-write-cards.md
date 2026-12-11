# Verify writes ask first in workspace chat

![Notebook Editor waiting for a decision on notebook_record with title Demo verse](workspace-chat-write-cards/waiting.png)

Use a disposable workspace and call log: the proof of a write is a line from the **server**, not the model's reply.

1. From the feature worktree, `source scripts/wt.sh` in zsh and run `wt demo 8931`. This builds the branch and isolates HOME and data. Configure a workspace entry agent with a working Claude API model. Repeat the read/decline/confirm checks with a brokered Claude Code agent; leave native MCP off.
2. Register a stdio MCP server with the absolute path to `python3` as its command. Its two arguments are the absolute path to `internal/mcp/testdata/chatwrite/notebook.py` in this checkout and an absolute path for a new `calls.jsonl` **inside the demo sandbox**. Connect it to the workspace as **Notebook**. Make it available to the entry agent (check **Manage team → Toolbox**). On a new connection, switch on `notebook_record` under **Delete tools** (the fixture marks it destructive). Leave its chat test tools unclassified; do not give the connection a default `read` class.
3. Open the workspace's conversation. Ask “Call `notebook_peek` once with title Verse.” Expect an answer without a card and one log entry. Ask for `notebook_record` with title Chorus. Expect **Notebook**, `notebook_record`, and `{"title":"Chorus"}` on a card; log unchanged.
4. Reopen the conversation in another tab. Decline: the model should acknowledge that the write did not run. Ask again and confirm: exactly one new log entry should match what the card displayed. The other tab must not be able to run it again. Reopening the conversation shows the settled card.
5. Ask for `notebook_search`. Choose **This tool only reads, don’t ask again**. It runs now and directly next time. The same tool in another workspace still asks. Open **Manage team → Toolbox → Ask again** beside that tool; the next request in the first workspace should wait again.
6. While another write waits, send a different message. The old card should say **Not run**. If you restart Ori while a card waits, it should instead say **Expired**. Neither action should log a write.
7. In a newly created workspace with Ori's files connection, ask to write a draft inside its own folder. The file should appear directly. Link a writable demo folder and request the same write there, then repeat through an own-folder symlink pointing there. Check the displayed paths and decline; neither linked file should appear. Older connections without proof that Ori provisioned them do **not** gain the own-folder exception.

A fully specified `/tool` command is the person's explicit instruction, not a proposed model write. Ori's internal tools, tickets, delegated work, and scheduled and goal runs retain their existing policies. Marking a tool as read updates the existing connection classification, not a chat-only copy.
