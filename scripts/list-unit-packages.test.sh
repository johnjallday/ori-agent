#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd -P)"
repo_root="$(cd "$script_dir/.." && pwd -P)"
lister="$script_dir/list-unit-packages.sh"

output="$(cd "$repo_root" && "$lister")"
platform_output="$(cd "$repo_root" && "$lister" --platform)"

assert_excluded() {
	local pattern="$1"
	if grep -q "$pattern" <<<"$output"; then
		printf 'Expected %s to be excluded from the unit-package selection.\n' "$pattern" >&2
		exit 1
	fi
}

assert_included() {
	local pattern="$1"
	if ! grep -q "$pattern" <<<"$output"; then
		printf 'Expected %s to be included in the unit-package selection.\n' "$pattern" >&2
		exit 1
	fi
}

assert_platform_included() {
	local pattern="$1"
	if ! grep -q "$pattern" <<<"$platform_output"; then
		printf 'Expected %s to be included in the --platform selection.\n' "$pattern" >&2
		exit 1
	fi
}

assert_platform_excluded() {
	local pattern="$1"
	if grep -q "$pattern" <<<"$platform_output"; then
		printf 'Expected %s to be excluded from the --platform selection.\n' "$pattern" >&2
		exit 1
	fi
}

# Characterizes the exact bugs this selection contract fixes: root `go list
# ./...` can traverse into vendored frontend dependencies, and a bare
# `/tests$` suffix filter matches none of the nested integration/e2e/user
# suites because they all live one or more directories below tests/.
assert_excluded 'node_modules'
assert_excluded 'ori-agent/tests/e2e$'
assert_excluded 'ori-agent/tests/integration$'
assert_excluded 'ori-agent/tests/fixtures$'
assert_excluded 'ori-agent/tests/helpers$'
assert_excluded 'ori-agent/tests/user/scenarios$'
assert_excluded 'ori-agent/tests/user/workflows$'
assert_excluded 'ori-agent/test/smoke/local-models$'

# Intended application scope survives, without a hidden toolbox dependency.
assert_included 'ori-agent/internal/llm$'
assert_included 'ori-agent/cmd/server$'
assert_excluded 'ori-agent/tools/herdr-devflow/'
assert_excluded 'ori-devtools'

# --platform is what the macOS CI leg runs. It must keep every package that
# carries per-GOOS source (derived from the files the toolchain excludes for
# the host) plus the packages whose darwin-only tests `go list` cannot see,
# and it must stay narrow: the moment a platform-neutral package like
# internal/chathttp leaks back in, the leg is re-running the ubuntu suite
# at 10x the cost, which is the whole thing this scope exists to stop.
assert_platform_included 'ori-agent/internal/platform$'
assert_platform_included 'ori-agent/internal/location$'          # wifi_darwin.go vs wifi_linux.go
assert_platform_included 'ori-agent/cmd/menubar$'
assert_platform_included 'ori-agent/cmd/server$'
assert_platform_included 'ori-agent/internal/backuprecovery$'      # _darwin_arm64 provider and helper
assert_platform_included 'ori-agent/internal/workspacecontinuity$' # rename_darwin.go vs rename_linux.go
assert_platform_excluded 'ori-agent/tools/herdr-devflow/'
assert_platform_excluded 'ori-devtools'
assert_platform_included 'ori-agent/internal/sessionhttp$'       # Darwin-only Documents tests
assert_platform_excluded 'ori-agent/internal/chathttp$'
assert_platform_excluded 'ori-agent/internal/llm$'
assert_platform_excluded 'node_modules'
# Variants that exist only for Windows (or behind opt-in tags) compile to the
# same code on darwin and linux, so the ubuntu leg already covers them. These
# three were the heaviest packages the old "host excluded a file" rule let in.
assert_platform_excluded 'ori-agent/internal/projectlibrary$'          # !darwin && !linux fallbacks
assert_platform_excluded 'ori-agent/internal/personalassistant$'       # _windows.go only
assert_platform_excluded 'ori-agent/internal/testutil/processfixture$' # //go:build race constant

if [[ "$(wc -l <<<"$platform_output")" -ge "$(wc -l <<<"$output")" ]]; then
	printf 'Expected the --platform selection to be a strict subset of the full one.\n' >&2
	exit 1
fi

if "$lister" --bogus >/dev/null 2>&1; then
	printf 'Expected an unknown flag to be rejected.\n' >&2
	exit 1
fi

printf 'list-unit-packages tests passed\n'
