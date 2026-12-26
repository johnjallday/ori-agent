#!/usr/bin/env bash
#
# e2e-goal-suggestions.sh — run tests/workspace-goal-suggestions.spec.ts in a
# real browser against an isolated demo server backed by the fixture model.
#
# Usage:
#   ./scripts/e2e-goal-suggestions.sh [--upgrade|--lead-welcome|--backup-check|--move-hold|--ticket-move|--plan-next-run] [--port PORT] [--fixture-port PORT] [--tail N] [-- playwright args]
# --lead-welcome runs the proactive lead conversation journey using the same
# isolated host and fixture review; it never calls a live provider.
# --upgrade runs the stock-template upgrade journey before/after a real server
# restart in the same disposable sandbox instead of the ordinary goal suite.
# --backup-check runs the journey of Ori's backup check. Between its phases the
# server is stopped and invented stored evidence is written into the sandbox
# (internal/backuprecovery/evidence_seed_test.go): first a fresh backup of one
# made-up folder, then an overdue one. The Keychain is off in this mode.
#
# --move-hold runs the journey of the hold on a ticket's move, in the same three
# phases and with the same invented evidence as --backup-check.
#
# --ticket-move runs the review, Move and Undo of a ticket's move over made-up
# folders, with a server restart between the move and its Undo.
#
# --plan-next-run runs the questions a goal run asks, their answers, and the line
# that says the manager can plan the next step.
#
# This:
#
#   1. makes a new sandbox under $TMPDIR,
#   2. starts scripts/fixture-ollama.py on --fixture-port; every goal run is
#      answered with the sandbox file mission-response.txt, which the spec
#      rewrites between runs, and held for a few seconds so a run is visibly
#      in flight,
#   3. starts scripts/demo-server.sh on the sandbox (HOME and ORI_DATA_DIR both
#      redirected; it also builds the working tree) with OLLAMA_BASE_URL
#      pointing at the fixture,
#   4. runs the spec, stops the server and the fixture by PID, and prints PASS
#      or FAIL.
#
# No real model is called: CODEX_HOME is dropped so no signed-in provider is
# registered. Both ports must be free: nothing already listening is stopped.
# The sandbox is left under $TMPDIR (its path is printed) so a failure can be
# read. Marked folders expire after 72 idle hours.

set -euo pipefail

port=8967
fixture_port=11530
tail_lines=40
upgrade=0
lead_welcome=0
backup_check=0
backup_spec=tests/backup-check-ticket.spec.ts
ticket_move=0
plan_next_run=0
mission_delay=10
pw_args=()
while [[ $# -gt 0 ]]; do
	case "$1" in
	--backup-check)
		# Counted, so that --backup-check with --move-hold is refused below.
		backup_check=$((backup_check + 1))
		mission_delay=1
		shift
		;;
	--move-hold)
		backup_check=$((backup_check + 1))
		backup_spec=tests/ticket-move-hold.spec.ts
		mission_delay=1
		shift
		;;
	--ticket-move)
		ticket_move=1
		mission_delay=1
		shift
		;;
	--plan-next-run)
		plan_next_run=1
		mission_delay=3
		shift
		;;
	--lead-welcome)
		lead_welcome=1
		shift
		;;
	--upgrade)
		upgrade=1
		shift
		;;
	--port)
		port="${2:-}"
		shift 2
		;;
	--fixture-port)
		fixture_port="${2:-}"
		shift 2
		;;
	--tail)
		tail_lines="${2:-}"
		shift 2
		;;
	--)
		shift
		pw_args=("$@")
		break
		;;
	-h | --help)
		echo "usage: $0 [--upgrade|--lead-welcome|--backup-check|--move-hold|--ticket-move|--plan-next-run] [--port PORT] [--fixture-port PORT] [--tail N] [-- playwright args]"
		echo "Runs tests/workspace-goal-suggestions.spec.ts against an isolated demo"
		echo "server and the fixture model. See the header of this script."
		exit 0
		;;
	*)
		echo "unknown option: $1" >&2
		exit 2
		;;
	esac
done
if ((upgrade + lead_welcome + backup_check + ticket_move + plan_next_run > 1)); then
	echo "choose one of --upgrade, --lead-welcome, --backup-check, --move-hold, --ticket-move and --plan-next-run" >&2
	exit 2
fi
for value in "$port" "$fixture_port" "$tail_lines"; do
	[[ "$value" =~ ^[0-9]+$ ]] || {
		echo "--port, --fixture-port and --tail must be numbers, got '$value'" >&2
		exit 2
	}
done

repo_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
[[ -n "$repo_root" ]] || {
	echo "must run inside a git worktree" >&2
	exit 2
}
cd "$repo_root"

for p in "$port" "$fixture_port"; do
	if lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1; then
		echo "port $p is in use; pick another with --port / --fixture-port" >&2
		exit 2
	fi
done

tmp_root="${TMPDIR:-/tmp}"
tmp_root="${tmp_root%/}"
sandbox="$tmp_root/ori-goal-e2e-$(date +%Y%m%d-%H%M%S)-$$"
if [[ -e "$sandbox" ]]; then
	echo "$sandbox already exists" >&2
	exit 2
fi
mkdir -m 700 "$sandbox"
source "$repo_root/scripts/lib/local-scratch.sh"
ori_hold_scratch "$sandbox" new "$repo_root/scripts/local_cache.py"
# An empty or missing sandbox would start the server in the worktree itself.
[[ -n "$sandbox" && -d "$sandbox" ]] || {
	echo "could not create a sandbox under $tmp_root" >&2
	exit 2
}
echo "SANDBOX=$sandbox"
printf '{"items": []}\n' >"$sandbox/mission-response.txt"

unset CODEX_HOME

fixture_pid=""
cleanup() {
	./scripts/stop-demo-server.sh "$port" >/dev/null 2>&1 || true
	if [[ -n "$fixture_pid" ]]; then
		kill "$fixture_pid" >/dev/null 2>&1 || true
	fi
}
trap cleanup EXIT

python3 scripts/fixture-ollama.py --port "$fixture_port" \
	--log "$sandbox/fixture-requests.jsonl" \
	--mission-response "$sandbox/mission-response.txt" \
	--mission-delay "$mission_delay" >"$sandbox/fixture.log" 2>&1 &
fixture_pid=$!

run_phase() {
	local phase="$1" spec="$2" result=0
	log="$sandbox/playwright-$phase.log"
	OLLAMA_BASE_URL="http://127.0.0.1:$fixture_port" \
		./scripts/demo-server.sh "$port" "$sandbox" >"$sandbox/server-$phase.log" 2>&1 &
	./scripts/e2e.sh --port "$port" --wait 300 --tail 0 \
		--env "ORI_GOAL_E2E_SANDBOX=$sandbox" --env "ORI_GOAL_PHASE=$phase" \
		"$spec" -- --workers=1 ${pw_args[@]+"${pw_args[@]}"} >"$log" 2>&1 || result=$?
	./scripts/stop-demo-server.sh "$port" >/dev/null 2>&1 || true
	if [[ "$tail_lines" != "0" ]]; then tail -n "$tail_lines" "$log"; else cat "$log"; fi
	return "$result"
}

# seed_backup writes the invented backup the spec described in seed-$1.json. The
# server must be stopped.
seed_backup() {
	(cd "$sandbox" && HOME="$sandbox" ORI_DATA_DIR="$sandbox" \
		ORI_BACKUP_EVIDENCE_SEED="$sandbox/seed-$1.json" \
		./seed.test -test.v -test.run '^TestSeedInventedEvidence$')
}

status=0
if [[ "$backup_check" == "1" ]]; then
	export ORI_DISABLE_NATIVE_SECRET_STORE=1 ORI_VAULT_PASSPHRASE=fixture-only
	python3 -B scripts/local_cache.py run go test -trimpath -c -o "$sandbox/seed.test" ./internal/backuprecovery
	spec="$backup_spec"
	run_phase before "$spec" && seed_backup fresh && run_phase covered "$spec" &&
		seed_backup overdue && run_phase overdue "$spec" || status=$?
elif [[ "$ticket_move" == "1" ]]; then
	spec=tests/ticket-move-review.spec.ts
	run_phase move "$spec" && run_phase undo "$spec" || status=$?
elif [[ "$plan_next_run" == "1" ]]; then
	run_phase questions tests/plan-next-run.spec.ts || status=$?
elif [[ "$lead_welcome" == "1" ]]; then
	run_phase welcome tests/workspace-lead-welcome.spec.ts || status=$?
elif [[ "$upgrade" == "1" ]]; then
	if run_phase before tests/stock-template-upgrade.spec.ts; then
		run_phase after tests/stock-template-upgrade.spec.ts || status=$?
	else
		status=$?
	fi
else
	run_phase main tests/workspace-goal-suggestions.spec.ts || status=$?
fi
cleanup
if [[ "$status" == "0" ]]; then
	echo "PASS  workspace goal suggestions"
else
	echo "FAIL  workspace goal suggestions (exit $status; full log: $log)"
fi
exit "$status"
