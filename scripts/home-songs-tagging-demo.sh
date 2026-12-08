#!/usr/bin/env bash
# The home-songs-tagging demo: a Music Production Home whose songs have no tags,
# for the Songs dialog's tagging round (tasks/tasks-home-songs-tagging.md).
#
#   ./scripts/reaper-demo.sh serve --music-source <music checkout> --music-ref v0.10.0 \
#     --sandbox "$TMPDIR/ori-demo.tagging" --port 8938
#   ./scripts/home-songs-tagging-demo.sh seed http://localhost:8938 "$TMPDIR/ori-demo.tagging" [--scale N]
#
# seed: model-free. TestExportHomeSongsTaggingFixture writes the Home into the
#   sandbox and the server's own import API brings it in: the acceptance demo's
#   twenty songs (six in Album One, eleven in Sketches, three in no folder a
#   year older and set up, so the list offers Open on them), or with --scale a
#   Home of N songs (at most 1000). No song has
#   tags, no manager is hired and no reading is confirmed. The music package
#   must declare tags (0.9.0 or newer) for the round to show. Running it again
#   once the Home exists changes nothing.
# serve <port> <sandbox>: rebuild this worktree's server and start it on a
#   sandbox reaper-demo.sh prepared earlier, with the same environment it uses.
#   Foreground; stop it with ./scripts/stop-demo-server.sh <port>.
set -euo pipefail

usage() {
  echo "usage: $0 seed <server-url> <ori-demo-sandbox> [--scale N] | $0 serve <port> <ori-demo-sandbox>" >&2
  exit 2
}

mode="${1:-}"
case "$mode" in
  seed | serve) shift ;;
  *) usage ;;
esac
target="${1:-}"
sandbox="${2:-}"
[[ -n "$target" && -n "$sandbox" && -d "$sandbox" ]] || usage
shift 2
scale=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --scale)
      [[ "${2:-}" =~ ^[0-9]+$ && "${2:-}" -ge 1 && "${2:-}" -le 1000 ]] || usage
      scale="$2"
      shift 2
      ;;
    *) usage ;;
  esac
done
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

root="$sandbox/home-songs-tagging-fixture"
# The fixture writes only into a sandbox this worktree owns. A sandbox given
# to reaper-demo.sh has no owner record yet; one that names another worktree
# is refused by the fixture itself.
owner="$sandbox/.ori-demo-owner"
[[ -e "$owner" ]] || printf 'worktree=%s\n' "$repo" >"$owner"
if [[ ! -d "$root" ]]; then
  (cd "$repo" && ORI_HOME_SONGS_TAGGING_SANDBOX="$sandbox" ORI_HOME_SONGS_TAGGING_SCALE="$scale" \
    go test ./internal/projectlibrary -count=1 -run '^TestExportHomeSongsTaggingFixture$' >/dev/null)
fi

curl -sf -X POST "$url/api/onboarding/skip" >/dev/null || true
for dir in "$root"/exports/*/; do
  body="$(python3 -c 'import json, sys; print(json.dumps({"path": sys.argv[1]}))' "${dir%/}")"
  curl -sf -X POST "$url/api/workspaces/import" -H 'Content-Type: application/json' -d "$body" >/dev/null
done
# The acceptance library's three set-up songs (in no folder) belong to the
# Home, as a real Set up leaves them. A scaled library has none.
if [[ -z "$scale" ]]; then
  for id in song-017 song-018 song-019; do
    curl -sf -X PATCH "$url/api/workspaces/$id-workspace" -H 'Content-Type: application/json' \
      -d '{"parent_id":"songs-home"}' >/dev/null
  done
fi

slug="$(home_slug)"
echo "ok   home-songs-tagging demo seeded: $url/workspaces/$slug"
