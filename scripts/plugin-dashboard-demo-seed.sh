#!/usr/bin/env bash
#
# plugin-dashboard-demo-seed.sh — seed a running, ISOLATED demo server with the
# plugin dashboards acceptance state, through Ori's real HTTP APIs.
#
# Usage:
#   ./scripts/plugin-dashboard-demo-seed.sh PORT SANDBOX
#
# PORT is a demo server started with ./scripts/demo-server.sh (or `wt demo`);
# SANDBOX is that server's sandbox directory (its SANDBOX= line), which must be
# under $TMPDIR. The script:
#
#   1. copies examples/plugins/dashboard-demo (the Home and its dashboard) and
#      examples/plugins/dashboard-demo-projects (the project blueprint) into
#      SANDBOX/plugin-src/ (installs point at these disposable copies, so they
#      can be edited for the update check);
#   2. previews each install, confirms it with the reviewed fingerprint, and
#      enables it;
#   3. creates the Demo Home from the plugin's Home declaration and two
#      projects in it ("First Song", "Second Song") through grouped creation;
#   4. adds two tickets to the Home and the stock user dashboard to its folder;
#   5. creates an ordinary workspace, "Plain Workspace", without the plugin;
#   6. writes SANDBOX/plugin-src/ori-plugin-v0.2.0.json and
#      claude-plugin-v0.2.0.json: the same plugin at 0.2.0 with the
#      workspace.notes data group added, for the "update asks again" check.
#
# It prints the Home id and page URLs. Nothing is written outside SANDBOX.
set -euo pipefail

port="${1:-}"
sandbox="${2:-}"
if [[ ! "$port" =~ ^[0-9]+$ || -z "$sandbox" || ! -d "$sandbox" ]]; then
	echo "usage: $0 PORT SANDBOX (SANDBOX is the demo server's sandbox under \$TMPDIR)" >&2
	exit 2
fi
sandbox="$(cd "$sandbox" && pwd -P)"
tmp="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
case "$sandbox" in
"$tmp"/*) ;;
*)
	echo "refusing: $sandbox is not under \$TMPDIR ($tmp)" >&2
	exit 2
	;;
esac
command -v jq >/dev/null || {
	echo "jq is required" >&2
	exit 2
}

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
base="http://localhost:$port"
src="$sandbox/plugin-src/dashboard-demo"

api() {
	local method="$1" path="$2" body="${3:-}"
	if [[ -n "$body" ]]; then
		curl -fsS -X "$method" "$base$path" -H 'Content-Type: application/json' -d "$body"
	else
		curl -fsS -X "$method" "$base$path"
	fi
}

echo "== copying the example plugins into the sandbox"
mkdir -p "$sandbox/plugin-src"
projects="$sandbox/plugin-src/dashboard-demo-projects"
rm -rf "$src" "$projects"
cp -R "$repo/examples/plugins/dashboard-demo" "$src"
cp -R "$repo/examples/plugins/dashboard-demo-projects" "$projects"

echo "== installing each (preview, then confirm the reviewed candidate) and enabling"
for dir in "$src" "$projects"; do
	fingerprint="$(api POST /api/plugins/install "$(jq -cn --arg s "$dir" '{source:$s, confirm:false}')" | jq -r '.trust.Fingerprint')"
	name="$(api POST /api/plugins/install "$(jq -cn --arg s "$dir" --arg f "$fingerprint" '{source:$s, confirm:true, fingerprint:$f}')" | jq -r '.plugin.name')"
	api POST "/api/plugins/$name/enable" >/dev/null
done

echo "== creating the Demo Home"
template="plugin:dashboard-demo-projects:demo-project"
token="$(api POST /api/workspaces/group-requirement/home/review "$(jq -cn --arg t "$template" '{template_id:$t}')" | jq -r '.group_requirement_review.review_token')"
home_id="$(api POST /api/workspaces/group-requirement/home/commit \
	"$(jq -cn --arg t "$template" --arg k "$token" '{template_id:$t, group_review_token:$k, idempotency_key:"seed-demo-home"}')" |
	jq -r '.group_requirement.home_workspace_id')"

echo "== creating two projects in the Home"
count=0
for name in "First Song" "Second Song"; do
	count=$((count + 1))
	review="$(api POST /api/workspaces "$(jq -cn --arg n "$name" --arg t "$template" '{name:$n, template_id:$t, group_requirement_review:true}')")"
	token="$(jq -r '[.. | .review_token? // empty][0]' <<<"$review")"
	# Each project's commit needs its own idempotency key.
	key="seed-project-$count"
	api POST /api/workspaces \
		"$(jq -cn --arg n "$name" --arg t "$template" --arg k "$token" --arg i "$key" '{name:$n, template_id:$t, group_review_token:$k, idempotency_key:$i}')" >/dev/null
done

echo "== adding tickets and the user's own dashboard to the Home"
for title in "Mix the first song" "Pick a release date"; do
	api POST "/api/workspaces/$home_id/tickets" "$(jq -cn --arg t "$title" '{state:"ready", title:$t}')" >/dev/null
done
home_folder="$(api GET "/api/workspaces/$home_id" | jq -r '[.. | .sidecar_path? // empty][0]')"
case "$home_folder" in
"$sandbox"/* | /private"$sandbox"/*) ;;
*)
	echo "refusing: the Home folder $home_folder is not inside the sandbox" >&2
	exit 2
	;;
esac
mkdir -p "$home_folder/.ori/dashboard"
cp "$repo"/docs/examples/workspace-dashboard/* "$home_folder/.ori/dashboard/"

echo "== creating an ordinary workspace"
api POST /api/workspaces '{"name":"Plain Workspace"}' >/dev/null

echo "== writing the 0.2.0 manifests (adds workspace.notes)"
jq '.version = "0.2.0" | .dashboard.reads += ["workspace.notes"]' "$src/.ori-plugin/plugin.json" >"$sandbox/plugin-src/ori-plugin-v0.2.0.json"
jq '.version = "0.2.0"' "$src/.claude-plugin/plugin.json" >"$sandbox/plugin-src/claude-plugin-v0.2.0.json"

echo "HOME_ID=$home_id"
api GET /api/workspaces | jq -r '[.. | objects | select(has("id") and has("folder_slug"))] | unique_by(.id) | .[] | "\(.name)\t'"$base"'/workspaces/\(.folder_slug)"'
