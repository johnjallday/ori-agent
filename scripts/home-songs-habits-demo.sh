#!/usr/bin/env bash
# The home-songs-habits demo: a Music Production Home whose linked folder the
# manager reads back as pictures (tasks/tasks-home-songs-habits.md).
#
#   ./scripts/reaper-demo.sh serve --music-source <music checkout> \
#     --reaper-source <reaper checkout> --sandbox "$TMPDIR/ori-demo.habits" --port 8937
#   ./scripts/home-songs-habits-demo.sh seed http://localhost:8937 "$TMPDIR/ori-demo.habits" [--scale 200|500] [--suggest]
#
# seed: model-free. TestExportHomeSongsHabitsFixture writes the Home into the
#   sandbox and the server's own import API brings it in: the acceptance demo's
#   forty songs (three albums, two clients' folders, six older versions beside
#   loose songs, thirteen loose songs over three years), or with --scale a
#   library of 200 (22 older versions) or 500 (55). No reading is confirmed.
#   --suggest adds a scripted suggestion (the albums and clients as groups), for
#   a demo with no model. Running it again once the Home exists changes nothing.
# serve <port> <sandbox>: rebuild this worktree's server and start it on a
#   sandbox reaper-demo.sh prepared earlier, with the same environment it uses.
#   Foreground; stop it with ./scripts/stop-demo-server.sh <port>.
set -euo pipefail

usage() {
  echo "usage: $0 seed <server-url> <ori-demo-sandbox> [--scale 200|500] [--suggest] | $0 serve <port> <ori-demo-sandbox>" >&2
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
suggest=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --scale)
      [[ "${2:-}" == 200 || "${2:-}" == 500 ]] || usage
      scale="$2"
      shift 2
      ;;
    --suggest)
      suggest=1
      shift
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

root="$sandbox/home-songs-habits-fixture"
# The fixture writes only into a sandbox this worktree owns. A sandbox given
# to reaper-demo.sh has no owner record yet; one that names another worktree
# is refused by the fixture itself.
owner="$sandbox/.ori-demo-owner"
[[ -e "$owner" ]] || printf 'worktree=%s\n' "$repo" >"$owner"
if [[ ! -d "$root" ]]; then
  (cd "$repo" && ORI_HOME_SONGS_HABITS_SANDBOX="$sandbox" ORI_HOME_SONGS_HABITS_SCALE="$scale" \
    ORI_HOME_SONGS_HABITS_SUGGEST="$suggest" \
    go test ./internal/projectlibrary -count=1 -run '^TestExportHomeSongsHabitsFixture$' >/dev/null)
fi

curl -sf -X POST "$url/api/onboarding/skip" >/dev/null || true
for dir in "$root"/exports/*/; do
  body="$(python3 -c 'import json, sys; print(json.dumps({"path": sys.argv[1]}))' "${dir%/}")"
  curl -sf -X POST "$url/api/workspaces/import" -H 'Content-Type: application/json' -d "$body" >/dev/null
done
# The acceptance library's one set-up song belongs to the Home, as a real Set
# up leaves it. A scaled library has none.
if [[ -z "$scale" ]]; then
  curl -sf -X PATCH "$url/api/workspaces/song-000-workspace" -H 'Content-Type: application/json' \
    -d '{"parent_id":"songs-home"}' >/dev/null
fi

slug="$(home_slug)"
echo "ok   home-songs-habits demo seeded: $url/workspaces/$slug"
