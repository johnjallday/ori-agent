#!/usr/bin/env bash
# Real demo, APFS, owner, parser, ticket events, timer and restart. Simulate
# Mac sensors and hold one synthetic read open until cancellation. Pass
# --files for file understanding, --managers for preferences and recorded AI,
# --history for the report, --connections for sharing, --references for the explorer,
# --scan for ordinary scans, --question for custom Discovery Reports, or
# --chat-scan for private requests in both drawer conversations, or --chosen
# for one-time scans with a simulated native picker, --saved for saved scans, --collections for private smart collections,
# --categories for category tickets, or --entries for Scan files from a search or workspace.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
port="${1:-19831}"
mode="${2:-}"
[[ -z $mode || $mode == --files || $mode == --managers || $mode == --history || $mode == --connections || $mode == --references || $mode == --scan || $mode == --question || $mode == --chat-scan || $mode == --chosen || $mode == --saved || $mode == --collections || $mode == --entries || $mode == --categories ]] || exit 2
[[ $(uname -s) == Darwin && $port =~ ^[0-9]+$ ]] || exit 2
if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null; then
  echo "Port $port is busy." >&2
  exit 2
fi
unset WORKSPACE_DIR AGENT_STORE_PATH CODEX_HOME ANTHROPIC_API_KEY OPENAI_API_KEY GEMINI_API_KEY USE_OLLAMA
export ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_OPEN=0 ORI_DEMO_NO_CODEX=1 ORI_KEEP_DEMO_SANDBOX=1 ORI_DEMO_REQUIRE_FREE_PORT=1 ORI_DEV_SCRIPTED_TASK_RUNS=1
run=$(mktemp -d "$(pwd -P)/tmp-away.XXXXXX")
echo "Preserved demo and logs: $run"
export TMPDIR="$run" ORI_AWAY_TEST_ROOT="$run" ORI_AWAY_INTERRUPT=1
python3 - "$run" "$mode" <<'PY'
import json, pathlib, sys
root = pathlib.Path.cwd()
run = pathlib.Path(sys.argv[1])
reader = root / 'internal/filesearch/library_darwin.go'
original = reader.read_text()
line = 'return r.file.Read(p[:min(len(p), 64<<10)])'
assert original.count(line) == 1
# Go discovers even gitignored *.go files during ./... checks.
barrier = run / 'reader.go.fixture'
barrier.write_text(original.replace(line, '''
    n, err := r.file.Read(p[:min(len(p), 64<<10)])
    home, _ := os.UserHomeDir()
    root := os.Getenv("ORI_AWAY_TEST_ROOT")
    if filepath.IsAbs(root) && filepath.Dir(filepath.Dir(home)) == root {
        if _, err := os.Stat(filepath.Join(home, "inspection-only")); err == nil {
            if err := os.WriteFile(filepath.Join(home, "unexpected-read"), []byte("read"), 0600); err != nil { return 0, err }
        }
    }
    if n > 0 && r.ctx.Done() != nil && os.Getenv("ORI_AWAY_INTERRUPT") == "1" && filepath.IsAbs(root) && filepath.Dir(filepath.Dir(home)) == root && r.file.Name() == filepath.Join(home, "Documents", "sample-299.md") {
        if err := os.WriteFile(filepath.Join(home, "reading"), []byte("in flight"), 0600); err != nil { return 0, err }
        <-r.ctx.Done()
        return n, r.ctx.Err()
    }
    return n, err'''))
replace = {
    str(reader): str(barrier),
    str(root / 'internal/awayreview/mac_darwin.go'): str(root / 'internal/awayreview/testdata/sensors.go.fixture')
}
if sys.argv[2] == '--categories':
    # Count the actual listings, independently of the results that make
    # it into the report. No tracing code ships in the application.
    source = root / 'internal/homecategories/away.go'
    trace = run / 'category-trace.go.fixture'
    mark = 'page.entries = append(page.entries, entries...)'
    assert source.read_text().count(mark) == 1
    trace.write_text(source.read_text().replace(mark, """
        {
        home, err := os.UserHomeDir()
        if err != nil || filepath.Dir(filepath.Dir(home)) != os.Getenv("ORI_AWAY_TEST_ROOT") { panic("not isolated") }
        log, err := os.OpenFile(filepath.Join(home, "ticket-listings"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
        if err != nil { panic(err) }
        if _, err = log.WriteString(loc.Path + "\\n"); err != nil { panic(err) }
        if err = log.Close(); err != nil { panic(err) }
        if _, hold := os.Stat(filepath.Join(home, "hold-ticket")); hold == nil {
            <-ctx.Done()
            return nil, false, ctx.Err()
        }
        }
        """ + mark))
    replace[str(source)] = str(trace)
if sys.argv[2] in ('--chosen', '--saved', '--collections'):
    replace[str(root / 'internal/server/search_folder_picker.go')] = str(root / 'internal/server/testdata/scan_picker.go.fixture')
    # Record actual directory listings and content reads, not just the
    # survivors in the report. Only synthetic files in the disposable HOME.
    walker = root / 'internal/filesearch/walk_darwin.go'
    listing = run / 'listing.go.fixture'
    mark = 'names, readErr := dir.Readdirnames(64)'
    assert walker.read_text().count(mark) == 1
    listing.write_text(walker.read_text().replace(mark, 'if away != nil { traceAccess("list", dir.Name()) }; ' + mark) + '''
func traceAccess(kind, path string) {
    home, _ := os.UserHomeDir()
    root := os.Getenv("ORI_AWAY_TEST_ROOT")
    if !filepath.IsAbs(root) || filepath.Dir(filepath.Dir(home)) != root { panic("not isolated") }
    log, err := os.OpenFile(filepath.Join(home, "scan-reads"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
    if err != nil { panic(err) }
    defer log.Close()
    fmt.Fprintln(log, kind, path)
}
''')
    replace[str(walker)] = str(listing)
    mark = 'n, err := r.file.Read('
    assert barrier.read_text().count(mark) == 1
    barrier.write_text(barrier.read_text().replace(mark, '''
    traceAccess("read", r.file.Name())
    if filepath.Base(r.file.Name()) == "Hold.txt" {
        <-r.ctx.Done()
        traceAccess("cancelled", r.file.Name())
        return 0, r.ctx.Err()
    }
    ''' + mark))
if sys.argv[2] in ('--managers', '--history', '--connections', '--references', '--scan', '--question', '--chat-scan', '--chosen', '--saved', '--collections'):
    replace[str(root / 'internal/server/away_analyzer.go')] = str(root / 'internal/server/testdata/away_analyzer.go.fixture')
if sys.argv[2] == '--chat-scan':
    # Exercise the chat path too: fail the test on any unapproved send,
    # then verify one explicit disclosure without contacting a live model.
    wiring = root / 'internal/server/file_search.go'
    original = wiring.read_text()
    line = 'ScanProcessor: b.chatScanProcessor,'
    assert original.count(line) == 1
    recording = run / 'chat-processor.go.fixture'
    recording.write_text(original.replace(line, 'ScanProcessor: func(awayreview.Requester) awayreview.Processor { return b.awayAnalyzer() },'))
    replace[str(wiring)] = str(recording)
(run / 'overlay.json').write_text(json.dumps({'Replace': replace}))
PY
# wt demo owns the normal build path. Protect it even if startup fails
# before the demo creates its marker, or this script is interrupted.
[[ ! -L bin/ori-agent ]] || exit 2
if [[ -f bin/ori-agent ]]; then cp -p bin/ori-agent "$run/original"; fi
home='' server=''
stop() {
  local pid
  pid=$(lsof -nP -t -iTCP:"$port" -sTCP:LISTEN) || return 0
  lsof -a -p "$pid" -d cwd -Fn | grep -Fxq "n$home/data" || return 1
  ./scripts/stop-demo-server.sh "$port"
  wait "$server" || true
}
cleanup() {
  if [[ -n $home ]]; then stop || true; fi
  if [[ -n $server ]] && kill -0 "$server" 2>/dev/null; then
    kill "$server" 2>/dev/null || true
    wait "$server" || true
  fi
  if [[ -f $run/original ]]; then mv -f "$run/original" bin/ori-agent; else rm -f bin/ori-agent; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
export GOFLAGS="-overlay=$run/overlay.json"
zsh -c 'source scripts/wt.sh && wt demo "$1"' demo "$port" >"$run/demo.log" 2>&1 &
server=$!
for _ in {1..180}; do
  compgen -G "$run/ori-demo.*/.ori-demo-owner" >/dev/null && break
  kill -0 "$server" 2>/dev/null || break
  sleep 1
done
homes=("$run"/ori-demo.*/.ori-demo-owner)
[[ ${#homes[@]} == 1 && -f ${homes[0]} ]] || { echo 'Demo did not start.' >&2; exit 1; }
grep -Fxq "worktree=$(pwd -P)" "${homes[0]}"
home="${homes[0]%/*}"
phase() {
  local spec=tests/away-file-review.spec.ts
  if [[ $mode == --categories ]]; then spec=tests/category-away.spec.ts; fi
  if [[ $mode == --files ]]; then spec=tests/file-understanding.spec.ts; fi
  if [[ $mode == --managers ]]; then spec=tests/file-manager-intelligence.spec.ts; fi
  if [[ $mode == --history ]]; then spec=tests/while-you-were-away.spec.ts; fi
  if [[ $mode == --connections ]]; then spec=tests/connected-discoveries.spec.ts; fi
  if [[ $mode == --references ]]; then spec=tests/discovered-references.spec.ts; fi
  if [[ $mode == --scan || $mode == --question || $mode == --chat-scan || $mode == --saved || $mode == --collections || $mode == --entries ]]; then spec=tests/file-scanner.spec.ts; fi
  if [[ $mode == --chosen ]]; then spec=tests/chosen-folder.spec.ts; fi
  ./scripts/e2e.sh --wait 180 --port "$port" --env "ORI_AWAY_DEMO=$home" --env "ORI_AWAY_STEP=$1" "$spec" -- --retries=0 --reporter=line
}
if [[ $mode == --categories ]]; then
  phase categories
elif [[ $mode == --chosen ]]; then
  phase pick
  phase volume
  exit 0
elif [[ $mode == --chat-scan ]]; then
  phase chat-scan
  exit 0
elif [[ $mode == --entries ]]; then
  phase entries
  exit 0
elif [[ $mode == --collections ]]; then
  phase collections
elif [[ $mode == --saved ]]; then
  phase saved
elif [[ $mode == --question ]]; then
  phase question
elif [[ $mode == --scan ]]; then
  phase scan
elif [[ $mode == --managers ]]; then
  phase learn
  phase interrupt-ai
elif [[ $mode == --history || $mode == --connections || $mode == --references ]]; then
  phase report
elif [[ $mode == --files ]]; then
  phase edit
else
  phase activate
  phase report
  phase interrupt
fi
stop
unset ORI_AWAY_INTERRUPT
./scripts/demo-server.sh "$port" "$home" >"$run/restart.log" 2>&1 &
server=$!
if [[ $mode == --categories ]]; then
  phase categories-restart
elif [[ $mode == --collections ]]; then
  phase collections-restart
elif [[ $mode == --saved ]]; then
  phase saved-restart
elif [[ -n $mode ]]; then
  if [[ $mode == --question ]]; then phase question-restart; else phase restart; fi
  [[ -f $home/home/inspection-only && ! -e $home/home/unexpected-read ]] || { echo 'Unexpected content read during inspection.' >&2; exit 1; }
else
  phase resume
fi
