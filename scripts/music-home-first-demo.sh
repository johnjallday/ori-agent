#!/usr/bin/env bash
# Exercise the conversion against exported, unmodified release fixtures. The
# caller supplies Claude API access to the sandbox server (e.g. with-keys).
# With MUSIC_SOURCE, ORI_HOME_FIRST_MUSIC_REF picks the music commit or tag
# to stage (default v0.16.1); HEAD stages a candidate worktree's commit.
set -euo pipefail
umask 027
[[ ( $# == 2 || $# == 3 ) && "$1" =~ ^[0-9]+$ ]] || { echo 'usage: music-home-first-demo.sh PORT REAPER_SOURCE [MUSIC_SOURCE]' >&2; exit 2; }
port=$1; reaper=$2; download=1; music_args=(--install-order reaper-only)
if [[ $# == 3 ]]; then music_args=(--music-source "$3" --music-ref "${ORI_HOME_FIRST_MUSIC_REF:-v0.16.1}"); download=0; fi
[[ -n "${ANTHROPIC_API_KEY:-}" ]] || { echo 'Supply Claude API access for the disposable demo.' >&2; exit 2; }
cd "$(dirname "$0")/.."
if lsof -nP -t -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then echo 'port in use' >&2; exit 1; fi
sandbox=$(mktemp -d "${TMPDIR:-/tmp}/ori-home-first.XXXXXX"); echo "SANDBOX=$sandbox"
mkdir "$sandbox/fixture" "$sandbox/second"; scripts/folder-agent-fixtures.sh "$sandbox/fixture" >/dev/null
# The optional planning and song details journeys use parseable local
# projects. The standard setup and download journeys keep the original fixtures.
journey=${ORI_HOME_FIRST_EXPERIENCE:-}
if [[ -n "$journey" ]]; then
  [[ $download == 0 && ( "$journey" == manual || "$journey" == details ) ]] || { echo 'Choose manual or details and supply a local Music source.' >&2; exit 2; }
  demo="$sandbox/fixture/Ori Music Demo"
  for file in "$demo"/Albums/*/*.rpp "$demo"/"Picker Songs"/*/*.rpp; do
    tempo=120
    case "$file" in
      */Album-1/*) tempo=115 ;;
      */Album-5/*) tempo=130 ;;
      */Track-2/*) printf 'invalid project\n' > "$file"; continue ;;
    esac
    printf '<REAPER_PROJECT 0.1 "7.28" 1
  TEMPO %s 4 4
  MARKER 1 4 Intro 0
  <TRACK
    NAME "Lead Vox"
    <ITEM
      POSITION 1
      LENGTH 9.5
    >
  >
>
' "$tempo" > "$file"
  done
fi
cp -R "$sandbox/fixture/Ori Music Demo" "$sandbox/second/Ori Music Demo"
NO_BROWSER=1 ORI_REAPER_PLUGIN_REF=v0.15.0 scripts/reaper-demo.sh serve --port "$port" --reaper-source "$reaper" "${music_args[@]}" --keep --sandbox "$sandbox" >"$sandbox/staging.log" 2>&1 & server=$!
stop(){ kill -TERM "$server" 2>/dev/null || true; wait "$server" || true; }; trap stop EXIT; trap 'exit 130' INT; trap 'exit 143' TERM
for _ in $(seq 1 240); do grep -Fq 'Press Ctrl-C' "$sandbox/staging.log" && break; kill -0 "$server" 2>/dev/null || { echo "See $sandbox/staging.log" >&2; exit 1; }; sleep 1; done
grep -Fq 'Press Ctrl-C' "$sandbox/staging.log" || { echo 'sandbox did not start' >&2; exit 1; }
model=${ORI_HOME_FIRST_MODEL:-claude-sonnet-4-6}
scripts/folder-agent-demo-setup.sh "http://localhost:$port" --provider claude --model "$model"
scripts/e2e.sh --port "$port" --env "ORI_HOME_FIRST_SANDBOX=$sandbox" --env "ORI_HOME_FIRST_MODEL=$model" --env "ORI_HOME_FIRST_DOWNLOAD=$download" --env "ORI_HOME_FIRST_EXPERIENCE=$journey" tests/music-home-first.spec.ts -- --workers=1 --output "$sandbox/browser"
