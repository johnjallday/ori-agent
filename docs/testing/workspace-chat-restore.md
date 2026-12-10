# Verify workspace chat restore

Use a **fresh disposable demo**. This test designates a Personal HQ and creates real local sessions. It does not need a provider, API key, or plugin.

```sh
sandbox=$(mktemp -d "${TMPDIR:-/tmp}/ori-demo.XXXXXX")
WORKSPACE_DIR="$sandbox/Workspaces" ./scripts/demo-server.sh 8931 "$sandbox"
```

From the same worktree in another shell, substitute the server's printed `SANDBOX` path:

```sh
ORI_UI_SANDBOX=/path/to/ori-demo.XXXXXX PLAYWRIGHT_BASE_URL=http://127.0.0.1:8931 \
  npx playwright test tests/workspace-chat-restore.spec.ts --project=chromium --headed
```

The test refuses a nonempty workspace/session list. It creates Atlas, Birch, and Home Base (HQ), removes their greeting sessions, and seeds recognizable messages through the session API. Use `--debug` instead of `--headed` to step through the checks:

1. On `/workspaces/atlas`, the legacy drawer can open the Atlas conversation. A legacy global pointer names that session.
2. In fresh Birch and Home Base tabs, inspect `#chatArea` **while the drawer is closed**: its text is empty, `sessionManager.getActiveSessionId()` is `null`, and `#chatAgentName` does not name the Atlas manager. In Network, neither tab should request `/api/sessions/<Atlas-session-id>` or its files, or `/api/orchestration/tasks?workspace_id=<Atlas-workspace-id>`.
3. Select a Birch conversation, then revisit Atlas. The cached Atlas message and agent are back without opening `#chatPanel` (`aria-hidden="true"`).
4. Delete Birch's active conversation, leaving only Atlas's. The already-open Birch drawer stays open but empty. A new Atlas tab still has its conversation. Plain Home (`/`) must not select Atlas either.

For the unresolved-route, legacy tab key, and moved/deleted-ID cases, run `node --test internal/web/static/js/modules/session-restore.test.js`. This changes automatic selection, not permissions, explicit chat selection, or stored transcripts.
