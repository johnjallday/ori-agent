#!/usr/bin/env bash
# Stage exact REAPER and optional Music Project Management candidates, then
# launch an isolated Ori demo.
#
# Usage:
#   ./scripts/reaper-demo.sh                         # manual REAPER demo on port 8931
#   ./scripts/reaper-demo.sh serve --open            # also open the browser
#   ./scripts/reaper-demo.sh test                    # run legacy coordinated specs
#   ./scripts/reaper-demo.sh artifact                # only refresh the root artifact
#   ./scripts/reaper-demo.sh test --music-source DIR --install-order music-first
#   ./scripts/reaper-demo.sh test --install-order reaper-only -- --headed
#   ./scripts/reaper-demo.sh test --suite arrangement --music-source DIR --install-order music-first
#   ./scripts/reaper-demo.sh test --suite studio --music-source DIR --install-order reaper-first

set -euo pipefail

usage() {
	cat <<'EOF'
Usage: ./scripts/reaper-demo.sh [serve|test|artifact] [options] [-- playwright args]

Build and verify an exact clean REAPER candidate. By default, also build Ori,
start it with disposable HOME/ORI_DATA_DIR state, and install and enable the
local plugin so the Reaper Song flow is ready to exercise. With --music-source,
stage the exact Music Project Management commit too and run split-ownership
acceptance in the selected installation order.

Inside a feature worktree whose task list pairs a plugin (its `Paired plugins:`
line), that plugin's prepared worktree is the default source when no option or
environment variable names one (Music not with reaper-only). The chosen sources
are printed first.

Commands:
  serve       Launch the prepared manual demo (default); Ctrl-C stops it.
  test        Launch a disposable server and run the coordinated REAPER specs.
  artifact    Only build, verify, and copy the plugin binary to this worktree.

Options:
  --reaper-source DIR   Clean REAPER plugin candidate worktree.
  --music-source DIR    Clean Music Project Management candidate worktree.
  --music-ref REF       Export this existing Music commit/tag without switching
                        or changing its source checkout (default: HEAD).
  --music-upgrade-source DIR
                        Arrangement or studio suite: a newer clean Music commit.
                        Arrangement: the Home is populated on --music-source and
                        plans once with that older guidance, then is upgraded to
                        this one through its reviewed Home upgrade, which must
                        keep the library and the saved proposal and plan with the
                        new guidance. Studio: a Home with a song on the older
                        commit is upgraded through review, then sets up the Studio.
  --install-order MODE  music-first, reaper-first, or reaper-only. Providing a
                        music source defaults to music-first.
  --suite NAME          legacy (default), guidance, awareness (drawer baseline),
                        arrangement (populated Home: Organize library, collection
                        review, one queued activation; only the model is a
                        scripted loopback fixture, so this is not live judgment),
                        finder (find and resume from a model-free Music map),
                        resume (Home naming and local Recent Projects with a synthetic profile),
                        tidy (Project Tidy's panel over written proposals; no REAPER),
                        or studio (REAPER Studio: the candidate's own readers
                        inspect disposable REAPER folders seeded in the sandbox
                        HOME, then a linked song looks entries up; no model).
  --restart-before-staffing  For guidance: restart after the unstaffed child,
                             then staff/associate and restart once more.
  --port PORT           Server port (default: 8931).
  --sandbox DIR         Use and preserve this data directory instead of a temp one.
  --keep                Preserve the generated temporary sandbox after exit.
  --open                Open the manual demo in the default browser (macOS).
  -h, --help            Show this help.

Environment:
  ORI_REAPER_DEMO_PORT=PORT          Change the default port.
  ORI_KEEP_REAPER_SANDBOX=1         Preserve generated state after exit.
  ORI_REAPER_PLUGIN_SOURCE=DIR      Same as --reaper-source.
  ORI_MUSIC_PLUGIN_SOURCE=DIR       Same as --music-source.
  ORI_MUSIC_REAPER_INSTALL_ORDER=MODE
  ORI_ARRANGEMENT_MODEL_PORT=PORT    Arrangement suite only: loopback port of the
                                    spec's scripted OpenAI-compatible model
                                    (default 18965). Refused if already listening;
                                    the server gets LM_STUDIO_BASE_URL for it.
  ORI_RESUME_MODEL_PORT=PORT         Resume suite's scripted chat port (default 18968).
  ORI_STUDIO_CLOSED_REAPER_PORT=PORT Studio suite only: the Web Remote port the
                                    sandbox's reaper.ini names (default 18967).
                                    Refused if anything listens there, so the
                                    plugin list reads as REAPER closed.

The refreshed binary is written to ./reaper-plugin-darwin-arm64. Candidate
commits are exported into disposable plugin-source paths; only the staged REAPER
manifest is rewritten to use its deterministic bundled artifact. Serve/test
label that copy as local development evidence, not a release-verified integration.
EOF
}

fail() {
	printf 'reaper-demo: %s\n' "$*" >&2
	exit 2
}

mode="serve"
case "${1:-}" in
serve | test | artifact)
	mode="$1"
	shift
	;;
esac

port="${ORI_REAPER_DEMO_PORT:-8931}"
sandbox=""
keep_sandbox="${ORI_KEEP_REAPER_SANDBOX:-0}"
open_browser=0
reaper_source="${ORI_REAPER_PLUGIN_SOURCE:-}"
music_source="${ORI_MUSIC_PLUGIN_SOURCE:-}"
reaper_origin="" music_origin=""
[[ -z "$reaper_source" ]] || reaper_origin="ORI_REAPER_PLUGIN_SOURCE"
[[ -z "$music_source" ]] || music_origin="ORI_MUSIC_PLUGIN_SOURCE"
music_ref="HEAD"
music_upgrade_source=""
install_order="${ORI_MUSIC_REAPER_INSTALL_ORDER:-}"
test_suite="legacy"
restart_before_staffing=0
playwright_args=()

while [[ $# -gt 0 ]]; do
	case "$1" in
	--reaper-source)
		[[ $# -ge 2 ]] || fail "--reaper-source needs a directory"
		reaper_source="$2"
		reaper_origin="--reaper-source"
		shift 2
		;;
	--music-ref)
		[[ $# -ge 2 ]] || fail "--music-ref needs an existing commit or tag"
		music_ref="$2"
		shift 2
		;;
	--music-source)
		[[ $# -ge 2 ]] || fail "--music-source needs a directory"
		music_source="$2"
		music_origin="--music-source"
		shift 2
		;;
	--music-upgrade-source)
		[[ $# -ge 2 ]] || fail "--music-upgrade-source needs a directory"
		music_upgrade_source="$2"
		shift 2
		;;
	--install-order)
		[[ $# -ge 2 ]] || fail "--install-order needs a value"
		install_order="$2"
		shift 2
		;;
	--suite)
		[[ $# -ge 2 ]] || fail "--suite needs a suite name (see --help)"
		test_suite="$2"
		shift 2
		;;
	--restart-before-staffing)
		restart_before_staffing=1
		shift
		;;
	--port)
		[[ $# -ge 2 ]] || fail "--port needs a value"
		port="$2"
		shift 2
		;;
	--sandbox)
		[[ $# -ge 2 ]] || fail "--sandbox needs a directory"
		sandbox="$2"
		keep_sandbox=1
		shift 2
		;;
	--keep)
		keep_sandbox=1
		shift
		;;
	--open)
		open_browser=1
		shift
		;;
	-h | --help)
		usage
		exit 0
		;;
	--)
		shift
		playwright_args=("$@")
		break
		;;
	*)
		fail "unknown argument '$1'"
		;;
	esac
done

script_dir="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(git -C "$script_dir" rev-parse --show-toplevel 2>/dev/null || true)"
# Inside a feature whose task list pairs a plugin, that plugin's worktree is the
# default candidate. A flag or ORI_*_PLUGIN_SOURCE always wins; reaper-only
# takes no Music candidate.
if [[ -n "$repo_root" ]]; then
	# shellcheck source=scripts/lib/paired-plugin-source.sh
	source "$script_dir/lib/paired-plugin-source.sh" || fail "missing scripts/lib/paired-plugin-source.sh"
	paired_from="paired worktree from tasks/tasks-$(basename -- "$repo_root").md"
	if [[ -z "$reaper_source" ]]; then
		reaper_source="$(ori_paired_plugin_source "$repo_root" reaper-plugin)" || \
			fail "REAPER source does not exist; set --reaper-source to the clean candidate worktree"
		[[ -z "$reaper_source" ]] || reaper_origin="$paired_from"
	fi
	if [[ -z "$music_source" && "$install_order" != "reaper-only" ]]; then
		music_source="$(ori_paired_plugin_source "$repo_root" music-project-management)" || \
			fail "music source does not exist; set --music-source to the clean candidate worktree"
		[[ -z "$music_source" ]] || music_origin="$paired_from"
	fi
fi

[[ "$port" =~ ^[0-9]+$ ]] || fail "port must be numeric"
((port >= 1 && port <= 65535)) || fail "port must be between 1 and 65535"
[[ "$keep_sandbox" == "0" || "$keep_sandbox" == "1" ]] || \
	fail "ORI_KEEP_REAPER_SANDBOX must be 0 or 1"
if [[ -n "$install_order" && "$install_order" != "music-first" && "$install_order" != "reaper-first" && "$install_order" != "reaper-only" ]]; then
	fail "--install-order must be music-first, reaper-first, or reaper-only"
fi
[[ "$music_ref" == "HEAD" || -n "$music_source" ]] || fail "--music-ref requires --music-source"
if [[ -n "$music_source" && -z "$install_order" ]]; then
	install_order="music-first"
fi
if [[ "$install_order" == "music-first" || "$install_order" == "reaper-first" ]]; then
	[[ -n "$music_source" ]] || fail "$install_order requires --music-source"
fi
if [[ "$install_order" == "reaper-only" && -n "$music_source" ]]; then
	fail "reaper-only does not accept --music-source"
fi
if [[ "$mode" != "test" && ${#playwright_args[@]} -gt 0 ]]; then
	fail "Playwright arguments are only valid with the test command"
fi
[[ "$test_suite" == "legacy" || "$test_suite" == "guidance" || "$test_suite" == "awareness" || "$test_suite" == "arrangement" || "$test_suite" == "studio" || "$test_suite" == "finder" || "$test_suite" == "resume" || "$test_suite" == "tidy" ]] || fail "--suite needs legacy, guidance, awareness, arrangement, finder, resume, studio or tidy"
if [[ "$test_suite" == "resume" ]]; then
	[[ -z "$sandbox" ]] || fail "the resume suite needs a fresh generated sandbox"
	[[ ! -e /Applications/reaper.ini && ! -L /Applications/reaper.ini ]] || fail "a system portable REAPER configuration cannot be isolated by HOME"
fi
# Studio also serves a manual demo over the same seeded folders.
if [[ "$test_suite" == "studio" ]]; then
	if [[ "$mode" == "artifact" || -z "$music_source" || "$install_order" == "reaper-only" ]]; then
		fail "studio suite requires serve or test with --music-source and a paired installation order"
	fi
	if [[ "$mode" == "serve" && -n "$music_upgrade_source" ]]; then
		fail "--music-upgrade-source is only valid with test"
	fi
elif [[ "$test_suite" != "legacy" && ( "$mode" != "test" || -z "$music_source" || "$install_order" == "reaper-only" ) ]]; then
	fail "$test_suite suite requires test with --music-source and a paired installation order"
fi
# These specs can serve their own scripted model on loopback. Never
# contact or stop whatever already listens there, or use a live API key.
model_port=""
if [[ "$test_suite" == "arrangement" || "$test_suite" == "resume" ]]; then
	model_port="${ORI_ARRANGEMENT_MODEL_PORT:-18965}"
	if [[ "$test_suite" == "resume" ]]; then model_port="${ORI_RESUME_MODEL_PORT:-18968}"; fi
	[[ "$model_port" =~ ^[0-9]+$ ]] || fail "the scripted model port must be numeric"
	((model_port >= 1 && model_port <= 65535)) || fail "the scripted model port must be between 1 and 65535"
	[[ "$model_port" != "$port" ]] || fail "the model fixture port must differ from the Ori port"
	if lsof -nP -t -iTCP:"$model_port" -sTCP:LISTEN >/dev/null 2>&1; then
		fail "model fixture port $model_port is occupied; refusing to contact it"
	fi
fi
# The Studio suite's sandbox reaper.ini names a Web Remote port that must stay
# silent, so the plugin list reads as REAPER closed. Never contact a real one.
closed_reaper_port=""
if [[ "$test_suite" == "studio" ]]; then
	closed_reaper_port="${ORI_STUDIO_CLOSED_REAPER_PORT:-18967}"
	[[ "$closed_reaper_port" =~ ^[0-9]+$ ]] || fail "ORI_STUDIO_CLOSED_REAPER_PORT must be numeric"
	((closed_reaper_port >= 1 && closed_reaper_port <= 65535)) || fail "ORI_STUDIO_CLOSED_REAPER_PORT must be between 1 and 65535"
	[[ "$closed_reaper_port" != "$port" ]] || fail "the closed REAPER port must differ from the Ori port"
	if lsof -nP -t -iTCP:"$closed_reaper_port" -sTCP:LISTEN >/dev/null 2>&1; then
		fail "closed REAPER port $closed_reaper_port is occupied (set ORI_STUDIO_CLOSED_REAPER_PORT)"
	fi
fi
if [[ "$restart_before_staffing" == "1" && "$test_suite" != "guidance" ]]; then
	fail "--restart-before-staffing requires the guidance test suite"
fi
if [[ -n "$music_upgrade_source" && "$test_suite" != "arrangement" && "$test_suite" != "studio" ]]; then
	fail "--music-upgrade-source requires the arrangement or studio test suite"
fi
if [[ "$mode" != "serve" && "$open_browser" -eq 1 ]]; then
	fail "--open is only valid with the serve command"
fi

[[ -n "$repo_root" ]] || fail "must run from an Ori Git worktree"
plugin_root="${reaper_source:-$repo_root/plugins/src/reaper-plugin}"
plugin_root="$(CDPATH= cd -- "$plugin_root" 2>/dev/null && pwd)" || \
	fail "REAPER source does not exist; set --reaper-source to the clean candidate worktree"
printf 'REAPER source: %s (%s)\n' "$plugin_root" "${reaper_origin:-the nested plugins/src/reaper-plugin checkout}"
wrapper="$plugin_root/scripts/with-local-artifact.sh"
verify="$plugin_root/scripts/verify-artifact.sh"
plugin_artifact="$plugin_root/artifacts/reaper-plugin-darwin-arm64"
root_artifact="$repo_root/reaper-plugin-darwin-arm64"

[[ -x "$wrapper" ]] || fail "missing coordinated plugin checkout at $plugin_root"
git -C "$plugin_root" rev-parse --is-inside-work-tree >/dev/null 2>&1 || \
	fail "REAPER source is not a Git worktree"
[[ -z "$(git -C "$plugin_root" status --porcelain --untracked-files=all)" ]] || \
	fail "REAPER source must be clean so its exact commit can be staged"
# ORI_REAPER_PLUGIN_REF optionally stages a released fixture without checking
# out its tag in a shared source; HEAD remains the default for candidate runs.
reaper_revision="$(git -C "$plugin_root" rev-parse --verify --end-of-options "${ORI_REAPER_PLUGIN_REF:-HEAD}^{commit}")" || fail "REAPER ref does not resolve to a commit"
reaper_tree="$(git -C "$plugin_root" rev-parse "${reaper_revision}^{tree}")"

music_root=""
music_revision=""
music_tree=""
if [[ -n "$music_source" ]]; then
	music_root="$(CDPATH= cd -- "$music_source" 2>/dev/null && pwd)" || \
		fail "music source does not exist: $music_source"
	printf 'Music source: %s (%s)\n' "$music_root" "$music_origin"
	git -C "$music_root" rev-parse --is-inside-work-tree >/dev/null 2>&1 || \
		fail "music source is not a Git worktree"
	[[ -z "$(git -C "$music_root" status --porcelain --untracked-files=all)" ]] || \
		fail "music source must be clean so its exact commit can be staged"
	music_revision="$(git -C "$music_root" rev-parse --verify --end-of-options "${music_ref}^{commit}" 2>/dev/null)" || \
		fail "--music-ref does not resolve to an existing commit"
	music_tree="$(git -C "$music_root" rev-parse "${music_revision}^{tree}")"
fi
upgrade_root=""
upgrade_revision=""
if [[ -n "$music_upgrade_source" ]]; then
	upgrade_root="$(CDPATH= cd -- "$music_upgrade_source" 2>/dev/null && pwd)" || \
		fail "music upgrade source does not exist: $music_upgrade_source"
	git -C "$upgrade_root" rev-parse --is-inside-work-tree >/dev/null 2>&1 || \
		fail "music upgrade source is not a Git worktree"
	[[ -z "$(git -C "$upgrade_root" status --porcelain --untracked-files=all)" ]] || \
		fail "music upgrade source must be clean so its exact commit can be staged"
	[[ -x "$upgrade_root/scripts/validate-package.py" ]] || \
		fail "music upgrade candidate has no executable scripts/validate-package.py"
	upgrade_revision="$(git -C "$upgrade_root" rev-parse HEAD)"
	[[ "$upgrade_revision" != "$music_revision" ]] || \
		fail "--music-upgrade-source must be a different commit from --music-source"
fi

# Candidate build helpers rewrite manifests and create artifacts. Execute them
# only inside an export, never in the separately owned source checkout (even
# when the helper promises to restore its manifest on exit).
build_root="$(mktemp -d "${TMPDIR:-/tmp}/ori-reaper-build.XXXXXX")"
trap 'rm -rf -- "$build_root"' EXIT
trap 'exit 130' HUP INT TERM
git -C "$plugin_root" archive "$reaper_revision" | tar -x -C "$build_root"
wrapper="$build_root/scripts/with-local-artifact.sh"
verify="$build_root/scripts/verify-artifact.sh"
plugin_artifact="$build_root/artifacts/reaper-plugin-darwin-arm64"

refresh_artifact() {
	"$verify"
	install -m 0755 "$plugin_artifact" "$root_artifact"
	printf 'REAPER_ARTIFACT=%s\n' "$root_artifact"
	"$root_artifact" version | awk '{ print "REAPER_PLUGIN_VERSION=" $0 }'
}

if [[ "$mode" == "artifact" ]]; then
	# This helper restores the committed manifest immediately after building.
	"$wrapper" true
	refresh_artifact
	exit 0
fi

base_url="http://127.0.0.1:$port"
if curl -fsS -o /dev/null --max-time 1 "$base_url/health" 2>/dev/null; then
	fail "port $port already has an Ori server; choose another with --port"
fi

if [[ "$test_suite" == "finder" || "$test_suite" == "resume" ]]; then
	[[ -z "$sandbox" ]] || fail "the $test_suite suite needs a fresh generated sandbox"
	sandbox="$(mktemp -d "${TMPDIR:-/tmp}/ori-demo.XXXXXX")"
	printf 'worktree=%s\n' "$repo_root" >"$sandbox/.ori-demo-owner"
elif [[ -n "$sandbox" ]]; then
	mkdir -p "$sandbox"
	sandbox="$(CDPATH= cd -- "$sandbox" && pwd)"
else
	sandbox="$(mktemp -d "${TMPDIR:-/tmp}/ori-reaper-demo.XXXXXX")"
fi
mkdir -p "$sandbox/evidence" "$sandbox/plugin-source"
server_log="$sandbox/ori.log"
server_pid=""

cleanup() {
	status=$?
	trap - EXIT HUP INT TERM
	if [[ -n "$server_pid" ]] && kill -0 "$server_pid" 2>/dev/null; then
		kill "$server_pid" 2>/dev/null || true
		wait "$server_pid" 2>/dev/null || true
	fi
	if [[ "$keep_sandbox" == "1" ]]; then
		printf 'Preserved REAPER demo sandbox: %s\n' "$sandbox"
	else
		rm -rf -- "$sandbox"
	fi
	rm -rf -- "$build_root"
	exit "$status"
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM

# Build deterministic service bytes in the disposable export. Export the
# original committed tree for installation, then make only that staged manifest
# point at the verified bundled local bytes.
"$wrapper" true
refresh_artifact
reaper_archive="$sandbox/evidence/reaper-plugin.tar"
bundled_plugin="$sandbox/plugin-source/reaper-plugin"
git -C "$plugin_root" archive --format=tar --output="$reaper_archive" "$reaper_revision"
reaper_archive_sha256="$(shasum -a 256 "$reaper_archive" | awk '{print $1}')"
rm -rf -- "$bundled_plugin"
mkdir -p "$bundled_plugin"
tar -xf "$reaper_archive" -C "$bundled_plugin"
mkdir -p "$bundled_plugin/artifacts"
install -m 0755 "$plugin_artifact" "$bundled_plugin/artifacts/reaper-plugin-darwin-arm64"
python3 - "$bundled_plugin/.ori-plugin/plugin.json" <<'PY'
import json
import sys
from pathlib import Path

path = Path(sys.argv[1])
data = json.loads(path.read_text())
artifact = data["services"][0]["artifacts"][0]
artifact["source"] = {
    "kind": "bundled",
    "path": "artifacts/reaper-plugin-darwin-arm64",
}
path.write_text(json.dumps(data, indent=2) + "\n")
PY
printf '%s\n' "$reaper_revision" >"$sandbox/evidence/reaper-candidate-revision.txt"
printf '%s\n' "$reaper_tree" >"$sandbox/evidence/reaper-candidate-tree.txt"
printf '%s\n' "$reaper_archive_sha256" >"$sandbox/evidence/reaper-candidate-archive-sha256.txt"

bundled_music=""
music_archive_sha256=""
if [[ -n "$music_root" ]]; then
	music_archive="$sandbox/evidence/music-project-management.tar"
	bundled_music="$sandbox/plugin-source/music-project-management"
	git -C "$music_root" archive --format=tar --output="$music_archive" "$music_revision"
	music_archive_sha256="$(shasum -a 256 "$music_archive" | awk '{print $1}')"
	mkdir -p "$bundled_music"
	tar -xf "$music_archive" -C "$bundled_music"
	"$bundled_music/scripts/validate-package.py" "$bundled_music" \
		| tee "$sandbox/evidence/music-package-validation.txt"
	printf '%s\n' "$music_revision" >"$sandbox/evidence/music-candidate-revision.txt"
	printf '%s\n' "$music_tree" >"$sandbox/evidence/music-candidate-tree.txt"
	printf '%s\n' "$music_archive_sha256" >"$sandbox/evidence/music-candidate-archive-sha256.txt"
fi
# The newer Music commit is exported beside the installed one and only swapped
# in by the browser test, which then upgrades the Home through its review.
bundled_upgrade=""
if [[ -n "$upgrade_root" ]]; then
	upgrade_archive="$sandbox/evidence/music-upgrade.tar"
	bundled_upgrade="$sandbox/plugin-upgrade/music-project-management"
	git -C "$upgrade_root" archive --format=tar --output="$upgrade_archive" "$upgrade_revision"
	mkdir -p "$bundled_upgrade"
	tar -xf "$upgrade_archive" -C "$bundled_upgrade"
	"$bundled_upgrade/scripts/validate-package.py" "$bundled_upgrade" \
		| tee "$sandbox/evidence/music-upgrade-validation.txt"
	printf '%s\n' "$upgrade_revision" >"$sandbox/evidence/music-upgrade-revision.txt"
	git -C "$upgrade_root" rev-parse HEAD^{tree} >"$sandbox/evidence/music-upgrade-tree.txt"
fi

# The Studio suite's readers see only these disposable folders in the sandbox
# HOME. Git carries neither a symlink nor a machine port, so both are made here.
if [[ "$test_suite" == "studio" ]]; then
	studio_fixture="$repo_root/tests/fixtures/resource-studio/reaper-folders"
	studio_resource="$sandbox/Library/Application Support/REAPER"
	studio_library="$sandbox/Ori Scripts/reaper"
	[[ ! -e "$studio_resource" && ! -e "$studio_library" ]] || \
		fail "the sandbox already has REAPER folders; use a fresh sandbox"
	mkdir -p "$sandbox/Library/Application Support" "$sandbox/Ori Scripts" "$sandbox/outside"
	cp -R "$studio_fixture/resource" "$studio_resource"
	cp -R "$studio_fixture/ori-scripts" "$studio_library"
	install -m 0644 "$studio_fixture/resource/Scripts/Tools/export_markers.py" "$sandbox/outside/Linked tool.lua"
	ln -s "$sandbox/outside/Linked tool.lua" "$studio_resource/Scripts/Linked tool.lua"
	printf "[reaper]\ncsurf_cnt=1\ncsurf_0=HTTP 0 %s '' 'index.html' 0 ''\n" "$closed_reaper_port" \
		>"$studio_resource/reaper.ini"
fi

cd "$repo_root"
printf 'Building Ori server...\n'
go build -o bin/ori-agent ./cmd/server

start_server() {
	(
		cd "$sandbox"
		# This process-local path authorizes only the exact staged demo copy to
		# satisfy the journey prerequisite. It does not publish or release-verify it.
		exec env HOME="$sandbox" REAPER_PLUGIN_HOME="$sandbox" ORI_DATA_DIR="$sandbox" PORT="$port" ORI_NO_DESKTOP_OPEN=1 \
			ORI_REVIEWED_INTEGRATION_DEV_SOURCE="$bundled_plugin" \
			ORI_REVIEWED_HOME_PROVIDER_DEV_SOURCE="${bundled_music:-}" \
			"$repo_root/bin/ori-agent"
	) >>"$server_log" 2>&1 &
	server_pid=$!

	local ready=0
	for _ in {1..120}; do
		if curl -fsS -o /dev/null --max-time 1 "$base_url/health" 2>/dev/null; then
			ready=1
			break
		fi
		if ! kill -0 "$server_pid" 2>/dev/null; then
			printf 'Ori exited before becoming ready. Log:\n' >&2
			tail -n 80 "$server_log" >&2 || true
			exit 1
		fi
		sleep 0.5
	done
	if ((ready == 0)); then
		printf 'Ori did not become ready. Log:\n' >&2
		tail -n 80 "$server_log" >&2 || true
		exit 1
	fi
}

: >"$server_log"
if [[ "$mode" == test && "$test_suite" == legacy && -n "$install_order" ]]; then
	# The paired creator, like music-home-demo's, needs model metadata to
	# fill a role. This suite makes no inference requests.
	if [[ "$port" == 8944 ]] || lsof -nP -t -iTCP:8944 -sTCP:LISTEN >/dev/null 2>&1; then
		fail "model fixture port 8944 is occupied; refusing to contact it"
	fi
	export LM_STUDIO_BASE_URL=http://127.0.0.1:8944/v1 LM_STUDIO_MODEL=ori-synthetic-model
fi
if [[ -n "$model_port" ]]; then
	# The spec opts into this loopback fixture only for an explicit model turn.
	export LM_STUDIO_BASE_URL="http://127.0.0.1:$model_port/v1"
fi
start_server

install_candidate() {
	local plugin_id="$1"
	local source_path="$2"
	local format="$3"
	local evidence_name="$4"
	local install_body
	install_body="$(python3 - "$source_path" "$format" <<'PY'
import json
import sys
body = {"source": sys.argv[1], "confirm": True}
if sys.argv[2]:
    body["format"] = sys.argv[2]
print(json.dumps(body))
PY
)"
	curl -fsS -X POST "$base_url/api/plugins/install" \
		-H 'Content-Type: application/json' -H 'X-Requested-With: XMLHttpRequest' \
		--data "$install_body" >"$sandbox/evidence/${evidence_name}-install.json"
	curl -fsS -X POST "$base_url/api/plugins/$plugin_id/enable" \
		-H 'X-Requested-With: XMLHttpRequest' \
		>"$sandbox/evidence/${evidence_name}-enable.json"
}

capture_snapshot() {
	local destination="$1"
	python3 - "$base_url" "$destination" <<'PY'
import json
import sys
import urllib.error
import urllib.request

base, destination = sys.argv[1:]
paths = {
    "plugins": "/api/plugins",
    "project_templates": "/api/project-templates",
    "group_templates": "/api/workspaces/group-templates",
    "workspaces": "/api/workspaces",
}
result = {}
for key, path in paths.items():
    with urllib.request.urlopen(base + path, timeout=10) as response:
        result[key] = json.load(response)
# The Set up REAPER quest's own read at this checkpoint. It exists only once
# REAPER is installed, so its absence is recorded rather than treated as a
# failure; reading it creates no Home, workspace, or plugin change.
try:
    with urllib.request.urlopen(base + "/api/setup-quests/reaper-plugin/reaper_setup", timeout=10) as response:
        result["reaper_quest"] = json.load(response)
except urllib.error.HTTPError as error:
    result["reaper_quest"] = {"status": error.code}
with open(destination, "w") as handle:
    json.dump(result, handle, indent=2, sort_keys=True)
PY
}

first_snapshot=""
final_snapshot=""
if [[ -n "$install_order" ]]; then
	case "$install_order" in
	music-first)
		install_candidate music-project-management "$bundled_music" claude first-music
		;;
	reaper-first | reaper-only)
		install_candidate reaper-plugin "$bundled_plugin" "" first-reaper
		;;
	esac
	first_snapshot="$sandbox/evidence/after-first-install.json"
	capture_snapshot "$first_snapshot"
	case "$install_order" in
	music-first)
		install_candidate reaper-plugin "$bundled_plugin" "" second-reaper
		;;
	reaper-first)
		install_candidate music-project-management "$bundled_music" claude second-music
		;;
	esac
	final_snapshot="$sandbox/evidence/after-final-install.json"
	capture_snapshot "$final_snapshot"
elif [[ "$mode" == "serve" ]]; then
	install_candidate reaper-plugin "$bundled_plugin" "" reaper
fi

printf 'SANDBOX=%s\n' "$sandbox"
printf 'ORI_URL=%s\n' "$base_url"
printf 'ORI_LOG=%s\n' "$server_log"
printf 'REAPER_PLUGIN_SOURCE=%s\n' "$bundled_plugin"
printf 'REAPER_PLUGIN_REVISION=%s\n' "$reaper_revision"
printf 'REAPER_PLUGIN_TREE=%s\n' "$reaper_tree"
printf 'REAPER_PLUGIN_ARCHIVE_SHA256=%s\n' "$reaper_archive_sha256"
if [[ -n "$bundled_music" ]]; then
	printf 'MUSIC_PLUGIN_SOURCE=%s\n' "$bundled_music"
	printf 'MUSIC_PLUGIN_REVISION=%s\n' "$music_revision"
	printf 'MUSIC_PLUGIN_TREE=%s\n' "$music_tree"
	printf 'MUSIC_PLUGIN_ARCHIVE_SHA256=%s\n' "$music_archive_sha256"
fi

if [[ "$mode" == "test" ]]; then
	set +e
	if [[ -n "$install_order" ]]; then
		printf 'Running exact Music/REAPER %s acceptance (%s)...\n' "$test_suite" "$install_order"
		playwright_file="tests/music-project-management-home.spec.ts"
		if [[ "$test_suite" == "guidance" ]]; then
			playwright_file="tests/music-home-paired-guidance.spec.ts"
		elif [[ "$test_suite" == "awareness" ]]; then
			playwright_file="tests/personal-assistant-workspace-baseline.spec.ts"
			if [[ "${ORI_WORKSPACE_NEW_HOME_ACCEPTANCE:-0}" == "1" ]]; then
				playwright_file="tests/personal-assistant-workspace-new-home.spec.ts"
			fi
		elif [[ "$test_suite" == "arrangement" ]]; then
			playwright_file="tests/music-home-arrangement-populated.spec.ts"
		elif [[ "$test_suite" == "tidy" ]]; then
			playwright_file="tests/reaper-project-tidy.spec.ts"
		elif [[ "$test_suite" == "studio" ]]; then
			playwright_file="tests/reaper-studio-candidate.spec.ts"
		fi
		suite_env=()
		if [[ "$test_suite" == "resume" ]]; then
			playwright_file="tests/music-project-resume.spec.ts"
			suite_env=(ORI_MUSIC_RESUME_ACCEPTANCE=1 ORI_RESUME_MODEL_PORT="$model_port")
		elif [[ "$test_suite" == "finder" ]]; then
			playwright_file="tests/music-map-finder.spec.ts"
			suite_env=(ORI_MUSIC_FINDER_SANDBOX="$sandbox")
		elif [[ -n "$model_port" ]]; then
			suite_env=(ORI_ARRANGEMENT_MODEL_PORT="$model_port")
		fi
		# With an upgrade source, the installed package is the older one: the
		# main test plans once with its guidance, saves the proposal and stops.
		if [[ -n "$bundled_upgrade" && "$test_suite" == "arrangement" ]]; then
			suite_env+=(ORI_ARRANGEMENT_OLD_GUIDANCE=1)
		fi
		# Studio: the older Home with a song is upgraded to this export in place.
		if [[ "$test_suite" == "studio" ]]; then
			suite_env+=(ORI_STUDIO_CANDIDATE=1)
			if [[ -n "$bundled_upgrade" ]]; then
				suite_env+=(ORI_STUDIO_UPGRADE_PATH="$bundled_upgrade")
			fi
		fi
		env PLAYWRIGHT_BASE_URL="$base_url" \
			${suite_env[@]+"${suite_env[@]}"} \
			ORI_MUSIC_REAPER_ACCEPTANCE=1 \
			ORI_MUSIC_REAPER_CONSTRUCTION_ONLY="$restart_before_staffing" \
			ORI_MUSIC_REAPER_INSTALL_ORDER="$install_order" \
			ORI_REAPER_PLUGIN_PATH="$bundled_plugin" \
			ORI_REAPER_PLUGIN_REVISION="$reaper_revision" \
			ORI_MUSIC_PLUGIN_PATH="$bundled_music" \
			ORI_MUSIC_PLUGIN_REVISION="$music_revision" \
			ORI_MUSIC_REAPER_FIRST_SNAPSHOT="$first_snapshot" \
			ORI_MUSIC_REAPER_FINAL_SNAPSHOT="$final_snapshot" \
			ORI_MUSIC_REAPER_EVIDENCE_DIR="$sandbox/evidence/screenshots" \
			ORI_MUSIC_REAPER_SANDBOX="$sandbox" \
			npx playwright test "$playwright_file" \
			--project=chromium --workers=1 ${playwright_args[@]+"${playwright_args[@]}"}
	else
		printf 'Running coordinated REAPER browser tests...\n'
		env PLAYWRIGHT_BASE_URL="$base_url" \
			ORI_REAPER_PLUGIN_PATH="$bundled_plugin" \
			ORI_REAPER_EVIDENCE_DIR="$sandbox/evidence" \
			ORI_REAPER_EXPECT_DEVELOPMENT_COPY=1 \
			npx playwright test \
			tests/reaper-plugin-surface.spec.ts \
			--project=chromium --workers=1 ${playwright_args[@]+"${playwright_args[@]}"}
	fi
	test_status=$?
	if ((test_status == 0)) && [[ "$restart_before_staffing" == "1" ]]; then
		printf 'Restarting Ori with the exact connected child still unstaffed...\n'
		kill "$server_pid"
		wait "$server_pid" 2>/dev/null || true
		server_pid=""
		printf '\n--- controlled pre-staffing restart ---\n' >>"$server_log"
		start_server
		env PLAYWRIGHT_BASE_URL="$base_url" \
			ORI_MUSIC_REAPER_ACCEPTANCE=1 \
			ORI_MUSIC_REAPER_RESTART_CHECK=1 \
			ORI_MUSIC_REAPER_STAFFING_AFTER_RESTART=1 \
			ORI_MUSIC_REAPER_INSTALL_ORDER="$install_order" \
			ORI_REAPER_PLUGIN_PATH="$bundled_plugin" \
			ORI_REAPER_PLUGIN_REVISION="$reaper_revision" \
			ORI_MUSIC_PLUGIN_PATH="$bundled_music" \
			ORI_MUSIC_PLUGIN_REVISION="$music_revision" \
			ORI_MUSIC_REAPER_EVIDENCE_DIR="$sandbox/evidence/screenshots" \
			ORI_MUSIC_REAPER_SANDBOX="$sandbox" \
			npx playwright test "$playwright_file" \
			--project=chromium --workers=1 --grep 'only a distinct reviewed child staffing action'
		test_status=$?
	fi
	# The arrangement suite has its own restart check: the same sandbox comes back
	# and its saved arrangement, collection and queue are reopened from canonical
	# state with no planning call. An upgrade run has none of these to reopen.
	if ((test_status == 0)) && [[ "$test_suite" == "arrangement" && -z "$bundled_upgrade" ]]; then
		printf 'Restarting Ori to reopen the saved arrangement...\n'
		kill "$server_pid"
		wait "$server_pid" 2>/dev/null || true
		server_pid=""
		printf '\n--- controlled arrangement restart ---\n' >>"$server_log"
		start_server
		env PLAYWRIGHT_BASE_URL="$base_url" \
			${suite_env[@]+"${suite_env[@]}"} \
			ORI_MUSIC_REAPER_ACCEPTANCE=1 \
			ORI_ARRANGEMENT_RESTART_CHECK=1 \
			ORI_MUSIC_REAPER_SANDBOX="$sandbox" \
			npx playwright test "$playwright_file" \
			--project=chromium --workers=1 --grep 'restart reopens' ${playwright_args[@]+"${playwright_args[@]}"}
		test_status=$?
	fi
	# The owner upgrades the Home populated on the older package to the newer
	# Music commit through its own review, then plans with the new guidance.
	if ((test_status == 0)) && [[ -n "$bundled_upgrade" && "$test_suite" == "arrangement" ]]; then
		printf 'Upgrading the Home to the newer Music commit...\n'
		env PLAYWRIGHT_BASE_URL="$base_url" \
			${suite_env[@]+"${suite_env[@]}"} \
			ORI_MUSIC_REAPER_ACCEPTANCE=1 \
			ORI_ARRANGEMENT_UPGRADE_CHECK=1 \
			ORI_MUSIC_PLUGIN_PATH="$bundled_music" \
			ORI_MUSIC_UPGRADE_PATH="$bundled_upgrade" \
			ORI_MUSIC_UPGRADE_REVISION="$upgrade_revision" \
			ORI_MUSIC_REAPER_SANDBOX="$sandbox" \
			npx playwright test "$playwright_file" \
			--project=chromium --workers=1 --grep 'upgrade keeps' ${playwright_args[@]+"${playwright_args[@]}"}
		test_status=$?
	fi
	# The Studio comes back from canonical state: the same catalog revision,
	# notes and song lookups, and the seeded folders still unchanged.
	if ((test_status == 0)) && [[ "$test_suite" == "studio" && -z "$bundled_upgrade" ]]; then
		printf 'Restarting Ori to reopen the Studio catalog...\n'
		kill "$server_pid"
		wait "$server_pid" 2>/dev/null || true
		server_pid=""
		printf '\n--- controlled studio restart ---\n' >>"$server_log"
		start_server
		env PLAYWRIGHT_BASE_URL="$base_url" \
			ORI_MUSIC_REAPER_ACCEPTANCE=1 \
			ORI_STUDIO_CANDIDATE=1 \
			ORI_STUDIO_RESTART_CHECK=1 \
			ORI_MUSIC_REAPER_INSTALL_ORDER="$install_order" \
			ORI_REAPER_PLUGIN_PATH="$bundled_plugin" \
			ORI_MUSIC_PLUGIN_PATH="$bundled_music" \
			ORI_MUSIC_REAPER_EVIDENCE_DIR="$sandbox/evidence/screenshots" \
			ORI_MUSIC_REAPER_SANDBOX="$sandbox" \
			npx playwright test "$playwright_file" \
			--project=chromium --workers=1 --grep 'restart keeps' ${playwright_args[@]+"${playwright_args[@]}"}
		test_status=$?
	fi
	# Only legacy/paired-guidance owns this completed-project restart fixture.
	if ((test_status == 0)) && [[ -n "$install_order" && ( "$test_suite" == "legacy" || "$test_suite" == "guidance" ) ]]; then
		printf 'Restarting Ori against the same isolated candidate state...\n'
		kill "$server_pid"
		wait "$server_pid" 2>/dev/null || true
		server_pid=""
		printf '\n--- controlled acceptance restart ---\n' >>"$server_log"
		start_server
		env PLAYWRIGHT_BASE_URL="$base_url" \
			ORI_MUSIC_REAPER_ACCEPTANCE=1 \
			ORI_MUSIC_REAPER_RESTART_CHECK=1 \
			ORI_MUSIC_REAPER_INSTALL_ORDER="$install_order" \
			ORI_REAPER_PLUGIN_PATH="$bundled_plugin" \
			ORI_REAPER_PLUGIN_REVISION="$reaper_revision" \
			ORI_MUSIC_PLUGIN_PATH="$bundled_music" \
			ORI_MUSIC_PLUGIN_REVISION="$music_revision" \
			ORI_MUSIC_REAPER_EVIDENCE_DIR="$sandbox/evidence/screenshots" \
			ORI_MUSIC_REAPER_SANDBOX="$sandbox" \
			npx playwright test "$playwright_file" \
			--project=chromium --workers=1 --grep 'restart preserves exact candidate identities'
		test_status=$?
	fi
	set -e
	exit "$test_status"
fi

printf '\nREAPER local demo is ready.\n'
printf 'Open: %s\n' "$base_url"
if [[ "$test_suite" == "studio" ]]; then
	printf 'Create a Music Production Home, then Set up REAPER Studio from its card and Inspect resources.\n'
	printf 'The readers see only the sandbox folders: %s and %s.\n' "$studio_resource" "$studio_library"
elif [[ "$install_order" == "music-first" || "$install_order" == "reaper-first" ]]; then
	printf 'Create a Reaper Song workspace and review its independently owned Music Production Home and project team.\n'
elif [[ "$install_order" == "reaper-only" ]]; then
	printf 'Customize Reaper Song for a Home-free standalone project.\n'
else
	printf 'Create a Reaper Song workspace and review its Required Music Production Home and project team.\n'
fi
printf 'Press Ctrl-C to stop the server.\n\n'

if ((open_browser == 1)); then
	command -v open >/dev/null 2>&1 || fail "--open requires the macOS open command"
	open "$base_url"
fi

set +e
wait "$server_pid"
server_status=$?
server_pid=""
set -e
if ((server_status != 0)); then
	printf 'Ori exited with status %d. Log:\n' "$server_status" >&2
	tail -n 80 "$server_log" >&2 || true
fi
exit "$server_status"
