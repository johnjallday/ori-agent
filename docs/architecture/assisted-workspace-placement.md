# Assisted folder placement

**Current contract:** Review and place a manager-only workspace. The linked
folder stays in place; no folder access, scan or monitoring is approved. See
[reviewed folder manager hire](../api/API_REFERENCE.md#reviewed-folder-manager-hire).
Saved scan preparations cannot be resumed. Existing workspace placement and
receipt recovery do not imply permission to provision anything.

## Geometry, fallback and layout repair

`beginPlacement` has explicit `reviewed-setup` mode for this host: a valid
primary background click or Enter is the final consent to create the reviewed
workspace. The toolbar’s **Hire and create workspace here**
is the equivalent keyboard/touch control, not an additional required step.
Ordinary create mode keeps its existing semantics; legacy `draft` mode remains
selection-only. All modes use the same collision/snap/camera rules.

Both assistant entries open the full canonical review first. **Place & create
on map** discloses the consequence of the next click and is available only
with saved, current terms. Navigation flushes edits and rechecks the same
editor/review after modal suspension; navigation itself creates nothing.

While choosing a point there is no setup/confirmation side panel or modal
backdrop. Only the Draft building and map toolbar remain, explicitly saying
click/Enter creates the workspace, and position does not join a district. Hover,
arrow nudges and panning change geometry only. **Back to review** / Escape
returns to the same choices and last preview, without creation. Input/control
keys stay with their focused controls, not the canvas.

The click callback rechecks current editor, live map, review, dirty/in-flight
edits and accepted state before calling the existing preparation owner. A
changed review or definite refusal returns to full review, never an automatic
second attempt with new terms. Pending/uncertain/accepted work locks geometry
and keeps its original claim. The panel appears only for progress, recovery
or result after the click. Switching views can expose that same status without
continuing or undoing setup.

**Use automatic placement** is the no-map alternative, including on narrow
screens, at 200% zoom, or with an unavailable map. It preserves material edits,
clears a manually requested point and exposes the same explicit final action
in the full review. It does not confirm anything itself. Leave position to the
existing automatic layout; never invent a coordinate or district membership.

After canonical proof of a created workspace, the owner passes its returned ID
and exact chosen coordinate to `commitPlacement` before normal navigation.
Introduce a narrow preparation outcome callback rather than a second creator.
A layout failure does not undo setup or recreate anything. Show setup result
and position result independently. Position repair only updates layout for that
verified existing workspace, with fresh collision checks; it cannot move it into
a group or retry creation. Never silently substitute a nearby position.
Late layout replies may preserve a real committed position, but cannot clear,
select over, or change the Move mode of a replacement placement session.

## Return and recovery matrix

| Event | Required behavior |
| --- | --- |
| Back / switch map ↔ compact | Keep the current draft, valid candidate and deliberate mode; no effects. |
| Cancel before acceptance | Abandon the destination draft; source remains retired, no grant/profile/workspace/Filed/scan/watch. New setup requires an explicit new review. |
| Close / refresh before acceptance | Keep recoverable canonical draft; coordinate may be lost. No automatic confirmation or inference. |
| Unrelated open/preparing build | Explain conflict, preserve both source and existing build; user resolves it explicitly. |
| Expired folder / restart before acceptance | Keep edits; require trusted re-pick and fresh review. No snapshot/path restoration. |
| Lost confirmation response | Read canonical claim/status, retain accepted request; show uncertainty if unreadable. Never ordinary-create or adopt by name. |
| Partial accepted setup | Keep created resources and expose existing exact-operation recovery. Status reads never continue work. |
| Close after acceptance | Closing is not undo; retain operation and canonical recovery action. |
| Position failure | Setup survives; explicit position-only repair, no recreation/reparenting. |
| Reopen consumed history | Verified result/recovery only; no task replay and no live old setup prompt. |
| Newer unrelated conversation | Ignore late UI navigation/completion callbacks; never consume its attachment. |

Completion is derived from observed membership and ordinary creation
receipts. Reuse the verified completion adapter and retire only the exact source
attachment/prompt. Do not treat the planned role, a reserved ID or an HTTP 200
with malformed content as success.

## Verification boundary

Characterize ordinary map confirmation and existing exact edited preparation
before extending them. Cover no-provider admission, source-vs-build races,
fail-closed interrupted handoff, unrelated open/preparing builds, expiry,
identity changes, late responses, replay and ordinary-create bypass at the
server boundary. Real-server acceptance must count resources/grants/
watches and check source bytes, not just stub receipts. Prototype fixtures are
inert test-only pages and cannot be enabled by a production URL parameter.
The accessibility suite checks actual Chrome tab zoom in a disposable profile
and captures its complete renderer surface, not a CSS-zoom substitute. The
separate expiry spec waits for the real server-issued 30-minute hold deadline;
its seed/review passes neither change the clock nor fabricate a selection.

Use isolated HOME/data, synthetic directories and explicit no-provider launch.
The assistant conversation stays open behind this review and is only suspended
once the user chooses the Map; see the map-first handoff in
[unified workspace placement](unified-workspace-placement.md).

Desktop native picker and actual 200% zoom checks remain required observations,
not claims inferred from scripted picker responses. Before confirming, a
reviewer must identify the workspace, agent, folder, first action and monitoring
state from the primary surface (A12); this is a walkthrough, not a statistical
UX improvement claim.
