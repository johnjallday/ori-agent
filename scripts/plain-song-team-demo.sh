#!/usr/bin/env bash
# The plain-song-team demo: a Music Production Base whose library holds REAPER
# songs, Ableton sets, one Logic project in its own folder and one folder of
# Logic projects side by side, none on the map (tasks/tasks-plain-song-team.md,
# acceptance demo journey 1).
#
#   ./scripts/reaper-demo.sh serve --reaper-source <reaper checkout> \
#     --music-source <music candidate worktree> --sandbox "$TMPDIR/ori-demo.plain" --port 8931 --keep
#   ./scripts/plain-song-team-demo.sh seed http://localhost:8931 "$TMPDIR/ori-demo.plain"
#
# seed: model-free. TestExportPlainSongTeamFixture writes the Base into the
#   sandbox, pinned to the installed music candidate, and the server's own
#   import API brings it in. Running it again once the Base exists changes
#   nothing. Nothing outside the sandbox is written.
set -euo pipefail

usage() {
  echo "usage: $0 seed <server-url> <ori-demo-sandbox> [--update|--side-by-side|--fl-pro-tools]" >&2
  exit 2
}
[[ "${1:-}" == seed && -n "${2:-}" && -n "${3:-}" && -d "${3:-}" ]] || usage
url="$2"
sandbox="$(cd "$3" && pwd)"
# --update: journey 3's Base instead, on the release the sandbox installed
# (stage it with --music-ref v0.13.0): REAPER songs in "Album One", one of
# them on the map, and songs with tags and a key.
# --side-by-side: the side-by-side-songs acceptance Base: "Logic Sessions"
# listed as one row with tags, a Key and a pass; "Low Tide" (one Logic project,
# tagged, with a Key); "Harbor Lights" (one Logic project) on the map; REAPER
# and Ableton songs. A new folder of seven Logic projects is made at
# <sandbox>/side-by-side-new/New Sessions for the owner to link.
# --fl-pro-tools: the fl-studio-pro-tools-songs acceptance Base, as an older Ori
# left it: Night Drive (REAPER), Glass Hours (Live) and its own "Backup" listed
# as a song tagged "keeper", Paper Moons (Live, tagged "ambient", with an FL
# Studio project saved beside it since) and a "Backup" of Live sets beside the
# songs. On disk only: "Loose Beats", loose FL Studio projects with FL Studio's
# "Backup". A new folder of five Pro Tools sessions (each with its "Session
# File Backups") and two FL Studio songs is made at
# <sandbox>/fl-pro-tools-new/Sessions for the owner to link.
journey=both
case "${4:-}" in
  "") ;;
  --update) journey=update ;;
  --side-by-side) journey=side-by-side ;;
  --fl-pro-tools) journey=fl-pro-tools ;;
  *) usage ;;
esac
case "$(basename "$sandbox")" in
  ori-demo.*) ;;
  *)
    echo "refusing: $sandbox is not a disposable ori-demo sandbox" >&2
    exit 2
    ;;
esac
repo="$(git rev-parse --show-toplevel)"
curl -fsS -o /dev/null "$url/health" || { echo "no server answers at $url" >&2; exit 2; }

home_slug() {
  curl -sf "$url/api/workspaces/songs-home" |
    python3 -c 'import json, sys; w = json.load(sys.stdin); w = w.get("workspace", w); print(w.get("folder_slug") or w.get("slug") or "")'
}
if slug="$(home_slug 2>/dev/null)" && [[ -n "$slug" ]]; then
  echo "ok   already seeded: $url/workspaces/$slug"
  exit 0
fi

owner="$sandbox/.ori-demo-owner"
[[ -e "$owner" ]] || printf 'worktree=%s\n' "$repo" >"$owner"
root="$sandbox/plain-song-team-fixture"
if [[ ! -d "$root" ]]; then
  (cd "$repo" && ORI_PLAIN_SONG_TEAM_SANDBOX="$sandbox" ORI_PLAIN_SONG_TEAM_JOURNEY="$journey" \
    go test ./internal/projectlibrary -count=1 -run '^TestExportPlainSongTeamFixture$' >/dev/null)
fi
curl -sf -X POST "$url/api/onboarding/skip" >/dev/null || true
for dir in "$root"/exports/*/; do
  body="$(python3 -c 'import json, sys; print(json.dumps({"path": sys.argv[1]}))' "${dir%/}")"
  curl -sf -X POST "$url/api/workspaces/import" -H 'Content-Type: application/json' -d "$body" >/dev/null
done
# The song on the map belongs to the Base, as a real Set up leaves it.
if [[ "$journey" == update || "$journey" == side-by-side ]]; then
  curl -sf -X PATCH "$url/api/workspaces/song-000-workspace" -H 'Content-Type: application/json' \
    -d '{"parent_id":"songs-home"}' >/dev/null
fi
slug="$(home_slug)"
echo "ok   plain-song-team demo seeded: $url/workspaces/$slug"
