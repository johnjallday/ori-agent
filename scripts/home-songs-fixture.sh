#!/usr/bin/env bash
#
# home-songs-fixture.sh — give a running, isolated demo server the
# songs-first Music Production Home (home-songs-first demos).
#
# Usage: ./scripts/home-songs-fixture.sh <base-url> <sandbox>
#
# The sandbox is the server's disposable HOME/ORI_DATA_DIR, directly inside
# $TMPDIR and named ori-demo.*, with a .ori-demo-owner marker naming this
# worktree, and with a Music Project Management release that declares a file
# tree installed (./scripts/reaper-demo.sh serve --music-source … --sandbox …).
# It writes DIR/home-songs-fixture (two linked folders of songs, a disconnected one
# and one no station links), exports the Home, its two stations, two set-up
# songs and a member workspace, and imports them through the server's own API.
# Nothing outside the sandbox is written.
set -euo pipefail

fail() {
	printf 'home-songs-fixture: %s\n' "$*" >&2
	exit 1
}

base_url="${1:-}"
sandbox="${2:-}"
[[ -n "$base_url" && -n "$sandbox" ]] || fail "usage: $0 <base-url> <sandbox>"
[[ -d "$sandbox" && "$(basename "$sandbox")" == ori-demo.* ]] || fail "the sandbox must be an existing ori-demo.* directory"
[[ -f "$sandbox/.ori-demo-owner" ]] || fail "the sandbox has no .ori-demo-owner marker"
curl -fsS -o /dev/null "$base_url/health" || fail "no server answers at $base_url"

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"
if [[ ! -d "$sandbox/home-songs-fixture" ]]; then
	ORI_HOME_SONGS_SANDBOX="$sandbox" go test ./internal/projectlibrary -count=1 -run '^TestExportHomeSongsFixture$'
fi

post() {
	curl -fsS -X "$1" "$base_url$2" -H 'Content-Type: application/json' -d "$3" >/dev/null ||
		fail "$1 $2 was refused"
}

curl -fsS -o /dev/null -X POST "$base_url/api/onboarding/skip" || true
# The Home's export holds its stations, songs and member under it; one import
# brings the whole tree with its parents.
if ! curl -fsS -o /dev/null "$base_url/api/workspaces/songs-home"; then
	post POST /api/workspaces/import "{\"path\":\"$sandbox/home-songs-fixture/exports/music-production-home\"}"
fi
for id in songs-station songs-station-2 songs-album-1 songs-night-drive songs-session-notes; do
	curl -fsS -o /dev/null "$base_url/api/workspaces/$id" || fail "the import has no $id"
done
printf 'Songs-first Home ready: %s/workspaces/music-production-home\n' "$base_url"
