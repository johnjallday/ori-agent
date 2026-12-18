# Workspace messages

Home shows unread lead messages. It does not surface capability reviews, ordinary chat notifications, library proposals or ticket attention. The API retains the `review` field for compatibility, with state `not_applicable`. Historical reviews are managed [inside the workspace](../file-curator-guidance.md).

## Delivery and authority

`internal/workspaceupdates` enrolls eligible creations for the current owner, workspace and unique lead instance. Delivery waits for wizard readiness when required. `POST /api/workspaces/{id}/lead-conversation/open` uses the same delivery boundary on entry. No setup, scan or model work runs to recover a missing introduction.

`EnsureLeadConversation` commits the message, receipt and exact update identity together. The saved introduction and an eligible later assessment are revisions 1 and 2, not arbitrary event cursors. Migration 088 preserves historical messages and receipts without unread backfill. A replacement lead, moved session, ownership transfer, missing or trashed workspace cannot adopt an old receipt.

Startup hints and a 30-second worker revisit at most 32 enrollments per keyset pass. Reset’s WorkGate covers admission through commit; shutdown joins the worker before closing stores. `workspace_welcome_enrollments` and `workspace_welcome_messages` are application records, not portable authority.

## HTTP and presentation

All reads use the trusted current-user provider and `Cache-Control: no-store`. Caller-supplied owner claims never select authority.

| Route | Behavior |
| --- | --- |
| `GET /api/workspaces/{id}/updates` | Inert summary with ID, slug, label, observation time and welcome state. |
| `POST /api/workspaces/{id}/updates/seen` | Exact `{session_id, message_id, revision}` acknowledges only that delivered message. Monotonic server time; idempotent. |
| `GET /api/workspace-updates?after=<id>&limit=100` | ID-keyset page, limit 1–100, returns `{items, has_more, next_after?}`. A cursor cannot acknowledge anything. |

A welcome is `ready`, `not_applicable` or `unavailable`. A ready zero may mean suppressed delivery; an unreadable destination is not a zero. A single read rechecks ownership/version and retries once on benign change. Aggregate reads select up to 101 IDs and recheck the page’s owner, lifecycle and version. Stale labels cannot authorize navigation or acknowledgement.

Opening a workspace or clicking a badge does not mark a message seen. The conversation must actually display the identified message. A failed acknowledgement leaves it unread until a later successful delivery of the acknowledgement.
