#!/usr/bin/env bash
# Contract for the two CI cache helpers: ci-go-mod-download.sh retries a
# dropped module download, and ci-trim-go-build-cache.sh keeps exactly the
# build cache entries a run used. Run by scripts/ci's Go tests.

set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd -P)"
download="$script_dir/ci-go-mod-download.sh"
trim="$script_dir/ci-trim-go-build-cache.sh"
fixture_parent="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
fixture_root="$(mktemp -d "$fixture_parent/ori-ci-go-cache.XXXXXX")"

cleanup_fixture() {
	case "$fixture_root" in
	"$fixture_parent"/ori-ci-go-cache.*) rm -rf -- "$fixture_root" ;;
	*) printf 'Refusing to remove unexpected fixture: %s\n' "$fixture_root" >&2 ;;
	esac
}
trap cleanup_fixture EXIT

fail() {
	printf 'ci-go-cache-scripts.test.sh: %s\n' "$*" >&2
	exit 1
}

# --- ci-go-mod-download.sh -------------------------------------------------

# A stub go that logs its arguments and fails its first $STUB_FAILURES calls.
stub_bin="$fixture_root/bin"
mkdir -p "$stub_bin"
cat >"$stub_bin/go" <<'STUB'
#!/bin/sh
printf '%s\n' "$*" >>"$STUB_LOG"
calls=$(wc -l <"$STUB_LOG" | tr -d ' ')
[ "$calls" -gt "${STUB_FAILURES:-0}" ]
STUB
chmod 700 "$stub_bin/go"

run_download() { # failures, then the script's own arguments
	local failures="$1"
	shift
	: >"$fixture_root/go.log"
	PATH="$stub_bin:$PATH" STUB_LOG="$fixture_root/go.log" STUB_FAILURES="$failures" \
		ORI_GO_MOD_DOWNLOAD_PAUSE=0 "$download" "$@" 2>&1
}
calls() { wc -l <"$fixture_root/go.log" | tr -d ' '; }

out="$(run_download 0)" || fail "a first-time success failed: $out"
[[ "$(calls)" == 1 && "$(cat "$fixture_root/go.log")" == "mod download" ]] || fail "a first-time success did not run go mod download exactly once"
[[ "$out" != *"::warning"* ]] || fail "a first-time success warned: $out"

out="$(run_download 2)" || fail "two dropped downloads then a success failed: $out"
[[ "$(calls)" == 3 ]] || fail "expected three attempts, got $(calls)"
[[ "$out" == *"attempt 1 of 3"* && "$out" == *"attempt 2 of 3"* ]] || fail "each retry must be announced: $out"

if out="$(run_download 9)"; then
	fail "three failed downloads passed"
fi
[[ "$(calls)" == 3 ]] || fail "a failing download must stop after three attempts, got $(calls)"
[[ "$out" == *"::error title=Go module download failed::"* ]] || fail "the final failure must be an error annotation: $out"

out="$(run_download 0 -x)" || fail "arguments run failed: $out"
[[ "$(cat "$fixture_root/go.log")" == "mod download -x" ]] || fail "arguments must pass through to go mod download"

# --- ci-trim-go-build-cache.sh ---------------------------------------------

# Portable "seconds since the epoch" -> touch -t stamp (GNU date, then BSD).
stamp() { date -d "@$1" +%Y%m%d%H%M.%S 2>/dev/null || date -r "$1" +%Y%m%d%H%M.%S; }
age() { touch -t "$(stamp "$2")" "$1"; }

now=$(date +%s)
started=$((now - 120))
cache="$fixture_root/go-build"
mkdir -p "$cache/00" "$cache/01" "$cache/02" "$cache/03"

printf 'x' >"$cache/00/unused-a"               # untouched for three hours: removed
printf 'x' >"$cache/00/recent-d"               # 50 minutes old: Go would not refresh it yet, kept
printf 'x' >"$cache/02/written-a"              # written by this run: kept
printf 'x' >"$cache/03/not-an-entry"           # not a cache entry: kept
printf 'x' >"$cache/README"                    # top-level files: kept
printf '1' >"$cache/trim.txt"
mkdir -p "$cache/01/used-exe-d" "$cache/01/stale-exe-d"
printf 'x' >"$cache/01/used-exe-d/a.out"       # an executable entry Go marked used:
printf 'x' >"$cache/01/stale-exe-d/a.out"      # only the directory's time moves

age "$cache/00/unused-a" $((started - 3 * 3600))
age "$cache/00/recent-d" $((started - 50 * 60))
age "$cache/03/not-an-entry" $((started - 3 * 3600))
age "$cache/README" $((started - 3 * 3600))
age "$cache/trim.txt" $((started - 3 * 3600))
age "$cache/01/used-exe-d/a.out" $((started - 3 * 3600))
age "$cache/01/stale-exe-d/a.out" $((started - 3 * 3600))
age "$cache/01/stale-exe-d" $((started - 3 * 3600))

out="$("$trim" "$cache" "$started")" || fail "trim failed: $out"
[[ "$out" == *"Go build cache:"*"MiB before"*"MiB after"* ]] || fail "trim must report the sizes: $out"
[[ ! -e "$cache/00/unused-a" ]] || fail "an entry unused for three hours was kept"
[[ ! -e "$cache/01/stale-exe-d" ]] || fail "an unused executable entry was kept"
for kept in 00/recent-d 02/written-a 03/not-an-entry README trim.txt 01/used-exe-d/a.out; do
	[[ -e "$cache/$kept" ]] || fail "$kept was removed"
done

out="$("$trim" "$fixture_root/no-cache" "$started")" || fail "a missing cache must not fail: $out"
[[ "$out" == *"nothing to trim"* ]] || fail "a missing cache must say so: $out"

for bad in "" "soon" "$((now + 3600))"; do
	if "$trim" "$cache" "$bad" >/dev/null 2>&1; then
		fail "STARTED '$bad' was accepted"
	fi
done

printf 'ci-go-cache-scripts.test.sh: ok\n'
