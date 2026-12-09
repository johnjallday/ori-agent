#!/usr/bin/env bash
#
# base-learn-demo.sh — serve an isolated Music Production Base whose songs can
# really be filled in, and keep it running for a person (or a demo agent) to
# drive.
#
# Usage: ./scripts/base-learn-demo.sh PORT REAPER_SOURCE [MUSIC_SOURCE]
#
# What it leaves on http://localhost:PORT:
#   - REAPER plugin v0.14.0 (ORI_REAPER_PLUGIN_REF overrides) and the music
#     package's committed HEAD (MUSIC_SOURCE, else the paired worktree), staged
#     by scripts/reaper-demo.sh into a fresh $TMPDIR/ori-base-learn.* sandbox.
#   - "Ori Music Demo" from scripts/folder-agent-fixtures.sh, with its seven
#     REAPER projects rewritten as small valid ones (so a fill reads them) and
#     its one Logic Pro project that nothing reads.
#   - A Base set up from that folder by the folder agent's one press over the
#     API: the tools installed, the assistant hired, the songs listed, never
#     asked about song details. The lead's question is answered Not now unless
#     ORI_BASE_DEMO_ASK=1.
#
# The caller supplies Claude API access to the sandbox server (e.g. with-keys);
# the folder agent's look is one real model turn. ORI_BASE_DEMO_MODEL picks the
# model (default claude-sonnet-5-5). Ctrl-C stops the server; the sandbox stays
# for `wt done`'s sweep.
set -euo pipefail
umask 027

[[ ($# == 2 || $# == 3) && "$1" =~ ^[0-9]+$ ]] || {
	echo 'usage: base-learn-demo.sh PORT REAPER_SOURCE [MUSIC_SOURCE]' >&2
	exit 2
}
port=$1
reaper=$2
music_args=()
[[ $# == 3 ]] && music_args=(--music-source "$3")
[[ -n "${ANTHROPIC_API_KEY:-}" ]] || {
	echo 'Supply Claude API access for the disposable demo (with-keys).' >&2
	exit 2
}
model=${ORI_BASE_DEMO_MODEL:-claude-sonnet-5-5}
cd "$(dirname "$0")/.."
if lsof -nP -t -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
	echo "port $port is in use" >&2
	exit 1
fi
sandbox=$(mktemp -d "${TMPDIR:-/tmp}/ori-base-learn.XXXXXX")
[[ -d "$sandbox" ]] || { echo 'no sandbox' >&2; exit 1; }
echo "SANDBOX=$sandbox"

# The fixture, with real projects in place of its stubs.
mkdir "$sandbox/fixture"
scripts/folder-agent-fixtures.sh "$sandbox/fixture" >/dev/null
demo="$sandbox/fixture/Ori Music Demo"
# project FILE TEMPO SECONDS TRACK...
project() {
	local file="$1" tempo="$2" seconds="$3"
	shift 3
	{
		printf '<REAPER_PROJECT 0.1 "7.28/macOS-arm64" 1764500000\n'
		printf '  TEMPO %s 4 4\n' "$tempo"
		printf '  MARKER 1 8 "Verse" 0 0 1 R {00000000-0000-0000-0000-000000000001} 0\n'
		for track in "$@"; do
			printf '  <TRACK\n    NAME "%s"\n    <ITEM\n      POSITION 0\n      LENGTH %s\n    >\n  >\n' "$track" "$seconds"
		done
		printf '>\n'
	} >"$file"
}
project "$demo/Albums/Album-1/Song.rpp" 88 241 Kick Snare Bass Keys Vocal Pad Guitar Choir
project "$demo/Albums/Album-2/Song.rpp" 84 178 Kick Bass Vocal Keys Pad Strings
project "$demo/Albums/Album-3/Song.rpp" 110 192 Kick Snare Hat Bass Synth Vocal Pad Lead FX Choir
project "$demo/Albums/Album-4/Song.rpp" 96 320 Drums Bass Guitar Keys Vocal Harmony Pad Strings Brass FX Perc Lead
project "$demo/Albums/Album-5/Song.rpp" 126 245 Kick Snare Bass Synth Vocal Pad Lead Arp FX Perc Hat Clap
project "$demo/Albums/Album-5/Alternate.rpp" 124 230 Kick Snare Bass Synth Vocal Pad
project "$demo/Picker Songs/Track-1/Song.rpp" 120 107 Kick Snare Bass Lead Pad FX
project "$demo/Picker Songs/Track-2/Song.rpp" 100 150 Kick Bass Keys Vocal Pad Guitar Strings Choir

# Stage and serve.
NO_BROWSER=1 ORI_REAPER_PLUGIN_REF=${ORI_REAPER_PLUGIN_REF:-v0.14.0} scripts/reaper-demo.sh serve \
	--port "$port" --reaper-source "$reaper" ${music_args[@]+"${music_args[@]}"} --keep --sandbox "$sandbox" \
	>"$sandbox/staging.log" 2>&1 &
server=$!
stop() {
	kill -TERM "$server" 2>/dev/null || true
	wait "$server" 2>/dev/null || true
}
trap stop EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for _ in $(seq 1 300); do
	grep -Fq 'Press Ctrl-C' "$sandbox/staging.log" && break
	kill -0 "$server" 2>/dev/null || { echo "staging failed: see $sandbox/staging.log" >&2; exit 1; }
	sleep 1
done
grep -Fq 'Press Ctrl-C' "$sandbox/staging.log" || { echo "the sandbox did not start: $sandbox/staging.log" >&2; exit 1; }
url="http://localhost:$port"
scripts/folder-agent-demo-setup.sh "$url" --provider claude --model "$model" >/dev/null

# The Base, set up from the folder by the folder agent's one press.
field() { python3 -I -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
post() { curl -fsS -X POST "$url$1" -H 'Content-Type: application/json' -d "$2"; }
get() { curl -fsS "$url$1"; }
agent=/api/personal-assistant/folder-agent
quoted=$(printf '%s' "$demo" | python3 -I -c 'import json,sys; print(json.dumps(sys.stdin.read()))')
selection=$(post /api/folder-picker/select-path "{\"path\":$quoted}" | field 'd["selection_token"]')
choice=$(post "$agent/choose" "{\"selection_token\":\"$selection\"}" | field 'd["card"]["choice_token"]')
workspace=$(post "$agent/start" "{\"choice_token\":\"$choice\",\"hire\":{\"name\":\"Demo Manager\",\"provider\":\"claude\",\"model\":\"$model\"}}" |
	field 'd["folder_agent"]["workspace_id"]')
base="$agent/$workspace"
state=''
for _ in $(seq 1 150); do
	state=$(get "$base" | field 'd["folder_agent"].get("state","")')
	[[ "$state" == reported ]] && break
	sleep 1
done
[[ "$state" == reported ]] || { echo "the folder agent did not report (state $state)" >&2; exit 1; }
if [[ "$(get "$base" | field '(d["folder_agent"].get("premise") or {}).get("state","")')" == asked ]]; then
	post "$base/premise" '{"answer":"confirmed"}' >/dev/null
fi
digest=$(post "$base/music-home/draw" '{}' | field 'd.get("digest") or (d.get("plan") or {}).get("digest","")')
[[ "$digest" =~ ^[0-9a-f]{64}$ ]] || { echo 'no Base set-up plan to confirm' >&2; exit 1; }
route=$(post "$base/music-home/confirm" "{\"plan_digest\":\"$digest\"}" | field 'd.get("route","")')
library="/api/workspaces/$workspace/assistant-program/library"
for _ in $(seq 1 60); do
	[[ "$(get "$library/summary" | field 'd.get("fill_offer",{}).get("rows",0)')" -gt 0 ]] && break
	sleep 1
done
if [[ "${ORI_BASE_DEMO_ASK:-}" != 1 ]]; then
	post "$library/song-details/offer" '{"request_id":"base-learn-demo-not-now"}' >/dev/null
fi
echo "BASE=$url${route%%\?*}"
get "$library/summary" | field '"OFFER=" + json.dumps({"fill_offer": d.get("fill_offer"), "fill_question": d.get("fill_question"), "fill": d.get("fill")})'
echo "ready: $url (Ctrl-C stops it)"
wait "$server"
