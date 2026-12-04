#!/usr/bin/env bash
# The Songs dialog demo (tasks/prd-home-songs-list.md, Part B).
#
#   ./scripts/reaper-demo.sh serve --music-source <music checkout> \
#     --reaper-source <reaper checkout> --sandbox "$TMPDIR/ori-demo.songs" --port 8936
#   ./scripts/home-songs-demo.sh seed http://localhost:8936 "$TMPDIR/ori-demo.songs"
#
# seed: model-free. TestExportHomeSongsDialogFixture writes a Music Production Home
#   with fourteen songs, six in each of two albums and two loose, last saved in
#   at least three years (three set up, the numbers learned for all but one),
#   into the sandbox, and the server's own import API brings it in.
#   Running it again once the Home exists changes nothing.
# serve <port> <sandbox>: rebuild this worktree's server and start it on a
#   sandbox reaper-demo.sh prepared earlier (reaper-demo.sh cannot reinstall
#   into a kept sandbox), with the same environment it uses. Foreground; stop
#   it with ./scripts/stop-demo-server.sh <port>.
set -euo pipefail

usage() {
  echo "usage: $0 seed <server-url> <ori-demo-sandbox> | $0 serve <port> <ori-demo-sandbox>" >&2
  exit 2
}

mode="${1:-}"
case "$mode" in
  seed | serve) shift ;;
  http*) mode=seed ;; # the first form of this script
  *) usage ;;
esac
target="${1:-}"
sandbox="${2:-}"
[[ -n "$target" && -n "$sandbox" && -d "$sandbox" ]] || usage
case "$(basename "$sandbox")" in
  ori-demo.*) ;;
  *)
    echo "refusing: $sandbox is not a disposable ori-demo sandbox" >&2
    exit 2
    ;;
esac
sandbox="$(cd "$sandbox" && pwd)"
repo="$(git rev-parse --show-toplevel)"

if [[ "$mode" == serve ]]; then
  [[ "$target" =~ ^[0-9]+$ ]] || usage
  [[ -d "$sandbox/plugin-source/music-project-management" ]] ||
    { echo "no staged music plugin in $sandbox: prepare it with reaper-demo.sh serve first" >&2; exit 2; }
  if curl -fsS -o /dev/null --max-time 1 "http://127.0.0.1:$target/health" 2>/dev/null; then
    echo "port $target already has an Ori server" >&2
    exit 2
  fi
  (cd "$repo" && go build -o bin/ori-agent ./cmd/server)
  cd "$sandbox"
  exec env HOME="$sandbox" REAPER_PLUGIN_HOME="$sandbox" ORI_DATA_DIR="$sandbox" PORT="$target" ORI_NO_DESKTOP_OPEN=1 \
    ORI_REVIEWED_INTEGRATION_DEV_SOURCE="$sandbox/plugin-source/reaper-plugin" \
    ORI_REVIEWED_HOME_PROVIDER_DEV_SOURCE="$sandbox/plugin-source/music-project-management" \
    "$repo/bin/ori-agent"
fi

url="$target"
home_slug() {
  curl -sf "$url/api/workspaces/songs-home" |
    python3 -c 'import json, sys; w = json.load(sys.stdin); w = w.get("workspace", w); print(w.get("folder_slug") or w.get("slug") or "")'
}

if slug="$(home_slug 2>/dev/null)" && [[ -n "$slug" ]]; then
  echo "ok   already seeded: $url/workspaces/$slug"
  exit 0
fi

root="$sandbox/home-songs-dialog-fixture"
# The fixture writes only into a sandbox this worktree owns. A sandbox given
# to reaper-demo.sh has no owner record yet; one that names another worktree
# is refused by the fixture itself.
owner="$sandbox/.ori-demo-owner"
[[ -e "$owner" ]] || printf 'worktree=%s\n' "$repo" >"$owner"
if [[ ! -d "$root" ]]; then
  (cd "$repo" && ORI_HOME_SONGS_DIALOG_SANDBOX="$sandbox" go test ./internal/projectlibrary -count=1 -run '^TestExportHomeSongsDialogFixture$' >/dev/null)
fi

curl -sf -X POST "$url/api/onboarding/skip" >/dev/null || true
for dir in "$root"/exports/*/; do
  body="$(python3 -c 'import json, sys; print(json.dumps({"path": sys.argv[1]}))' "${dir%/}")"
  curl -sf -X POST "$url/api/workspaces/import" -H 'Content-Type: application/json' -d "$body" >/dev/null
done
# The set-up songs belong to the Home, as a real Set up leaves them.
for child in night-drive-song paper-moons-song harbor-lights-song; do
  curl -sf -X PATCH "$url/api/workspaces/$child" -H 'Content-Type: application/json' \
    -d '{"parent_id":"songs-home"}' >/dev/null
done

slug="$(home_slug)"
echo "ok   Songs dialog demo seeded: $url/workspaces/$slug"
