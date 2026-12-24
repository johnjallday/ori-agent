#!/usr/bin/env bash
# Explicit offline pairing. Stage only candidate wrappers/project adapters into
# disposable Git repos; all outward effects are fakes, never installed tools.
set -euo pipefail
ori=""
devtools=""
fixtures_only=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --ori|--devtools)
      [[ $# -ge 2 && "$2" == /* ]] || { echo "$1 requires an absolute candidate path" >&2; exit 2; }
      if [[ "$1" == --ori ]]; then ori="$2"; else devtools="$2"; fi
      shift 2 ;;
    --fixtures-only) fixtures_only=1; shift ;;
    *) echo 'Usage: bash scripts/devtools-integration.test.sh --ori PATH --devtools PATH [--fixtures-only]' >&2; exit 2 ;;
  esac
done
[[ -n "$ori" && -n "$devtools" ]] || { echo 'Both candidate paths are required' >&2; exit 2; }
ori="$(CDPATH= cd -- "$ori" && pwd -P)"
devtools="$(CDPATH= cd -- "$devtools" && pwd -P)"
[[ "$ori" != "$devtools" ]] || { echo 'Ori and tool roots must differ' >&2; exit 2; }
[[ "$(< "$devtools/devtools-contract")" == ori-devtools-v1 ]] || { echo 'Incompatible companion contract' >&2; exit 2; }
# go test passes when no test has the name, so a renamed one must not look paired.
paired_test() {
  local root="$1" package="$2" name="$3" output status=0
  shift 3
  output="$(cd "$root" && GOWORK=off GOFLAGS=-mod=readonly go test "$@" "$package" -run "^$name\$" -count=1 -v 2>&1)" || status=$?
  printf '%s\n' "$output"
  [[ "$status" == 0 ]] || return "$status"
  [[ "$output" == *"--- PASS: $name ("* ]] || { echo "$name did not run in $root ($package)" >&2; return 1; }
}
cmp "$ori/internal/workspaceplan/testdata/devtools-approved-tasks.md" \
    "$devtools/tools/herdr-devflow/internal/agents/testdata/approved-tasks.md"
paired_test "$ori" ./internal/workspaceplan TestApprovedTaskListMatchesDevtoolsFixture
paired_test "$devtools" ./tools/herdr-devflow/internal/agents TestApprovedOriTaskListIsImmediatelyActionableByWtHandoff
printf 'PASS: paired artifact bytes, producer, and next-actionable-task consumer\n'
cmp "$ori/internal/workspaceplan/testdata/devtools-pr-map.md" \
    "$devtools/tools/herdr-devflow/internal/prmap/testdata/devtools-pr-map.md"
paired_test "$ori" ./internal/workspaceplan TestPRMapExampleInTheSkillIsTheDevtoolsFixture
paired_test "$devtools" ./tools/herdr-devflow/internal/prmap TestOriPRMapFixtureShowsWhereEachPRStands
printf 'PASS: paired PR map bytes, planning skill example, and wt map consumer\n'
cmp "$ori/internal/workspaceplan/testdata/devtools-map-planner-stopped.md" \
    "$devtools/tools/herdr-devflow/internal/prmap/testdata/devtools-map-planner-stopped.md"
paired_test "$ori" ./internal/workspaceplan TestMapPlannerStoppedExampleIsTheDevtoolsFixture
paired_test "$devtools" ./tools/herdr-devflow/internal/prmap TestOriStoppedStarterShowsItsReason
# The prompt sends a planner to a mode of Ori's skill by its heading.
paired_test "$ori" ./internal/workspaceplan TestMapPlanningModePlansOnePRWithoutAPersonAndStartsNothing
paired_test "$devtools" ./tools/herdr-devflow/internal/agents TestMapPlannerPromptNamesOriMapPlanningMode
printf 'PASS: paired stopped starter bytes, map planning mode, and wt map go prompt\n'
# A builder behind a merge of its map is sent to a section of Ori's skill by
# its heading, which the companion looks for in the builder's own worktree.
paired_test "$ori" ./internal/workspaceplan TestMapCatchUpIsAHeadingTheCompanionFinds
paired_test "$ori" ./internal/workspaceplan TestMapCatchUpMergesDevInAndStopsForAPerson
paired_test "$devtools" ./tools/herdr-devflow/internal/agents TestMapCatchUpPromptNamesOriMapCatchUp
printf 'PASS: paired map catch-up heading, its rules, and the catch-up prompt\n'
# A map marked to land on its own branch: the same bytes on both sides, the
# mark read only when it is exactly the mark, its planner reading the epic's
# checkout, auto-merge armed only when GitHub makes the PR wait for its checks,
# and a whole run by hand to one final PR into dev.
cmp "$ori/internal/workspaceplan/testdata/devtools-pr-map-epic.md" \
    "$devtools/tools/herdr-devflow/internal/prmap/testdata/devtools-pr-map-epic.md"
paired_test "$ori" ./internal/workspaceplan TestEpicPRMapExampleInTheSkillIsTheDevtoolsFixture
paired_test "$ori" ./internal/workspaceplan TestEpicPRMapFixtureMarksItsOwnBranch
paired_test "$devtools" ./tools/herdr-devflow/internal/prmap TestOriEpicPRMapFixtureLandsOnItsOwnBranch
paired_test "$ori" ./internal/workspaceplan TestPRMapRulesSayHowAMapLandsOnItsOwnBranch
paired_test "$devtools" ./tools/herdr-devflow/internal/prmap TestTheMarkIsReadOnlyWhenItIsExactlyTheMark
paired_test "$devtools" ./tools/herdr-devflow/internal/agents TestEpicMapPlannerReadsTheEpicsCheckout
paired_test "$ori" ./internal/workspaceplan TestAutoMergeIsArmedOnlyOnPRsIntoAMarkedEpic
paired_test "$ori" ./internal/workspaceplan TestEpicRulesetRequiresTheChecksDevRequires
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestEpicPRIsArmedOnlyWhenGitHubMakesItWaitForItsChecks
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestEpicMapLandsByHandAndOpensOneFinalPR
paired_test "$devtools" ./tools/herdr-devflow/internal/worktree TestRecordedBaseGoesWithItsBranch
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestEpicDeletedWhileAPlannerWorksIsToldApartAtTheStart
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestIntakeLeftoversAreFinishedAndAPersonsIntakeIsLeftAlone
printf 'PASS: paired marked map bytes, the mark, the epic planner, arming, and the run by hand\n'
# The final PR quotes the map: the words above the first PR section and each
# PR's You get and Check, which Ori's rules and both examples keep in a map.
paired_test "$ori" ./internal/workspaceplan TestPRMapSaysWhyAndWhatTheFinalPRQuotes
paired_test "$devtools" ./tools/herdr-devflow/internal/prmap TestOriMapFixturesSayWhatTheFinalPRQuotes
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestFinalPRQuotesWhatTheMapSaidItWasFor
printf 'PASS: paired why paragraph, quoted bullets, and the final PR that quotes them\n'
# The final PR also repeats how each PR's builder said to try it. Ori owns the
# three headings a description opens with; the companion finds each section by
# its heading, in the same example description.
cmp "$ori/internal/workspaceplan/testdata/devtools-pr-body.md" \
    "$devtools/tools/herdr-devflow/internal/prmap/testdata/devtools-pr-body.md"
paired_test "$ori" ./internal/workspaceplan TestFinalPRRepeatsHowEachPRSaysToTryIt
paired_test "$ori" ./internal/workspaceplan TestTaskPlanningPRBodyCarriesWhatAPersonChecksOnTheirMac
paired_test "$devtools" ./tools/herdr-devflow/internal/prmap TestOriPullRequestFixtureSaysHowToTryIt
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestFinalPRRepeatsHowToTryEachPR
printf 'PASS: paired description bytes, its three headings, and the final PR that repeats them\n'
# A marked map keeps going to its final PR. Actionable failures send the
# builder to a heading in its own skill, as Map catch-up does.
paired_test "$ori" ./internal/workspaceplan TestMapChecksFailedIsAHeadingTheCompanionFinds
paired_test "$ori" ./internal/workspaceplan TestMapChecksFailedFixesInsideThePRAndNeverWeakensACheck
paired_test "$devtools" ./tools/herdr-devflow/internal/agents TestMapChecksFailedPromptNamesOriMapChecksFailed
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestMarkedMapKeepsGoingToOneFinalPR
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestKeepGoingWaitsForAPersonWhereOnlyAPersonCanMoveIt
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestKeepGoingNamesAConflictWithTheEpicForAPerson
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestKeepGoingNamesAnIntakeThatConflicts
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestKeepGoingFinishesAPRThatMergedWhileItWasNotRunning
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestWtDoneFromMapRunsInItsOwnShell
# A failed required check triggers investigation, not a blanket retry. Include
# implicit skips downstream of Ori's unit guards and the protected download
# wrapper: a smaller graph with inline downloads missed both cases.
# Add one test virtually, without writing to the companion or making its
# internal packages a dependency of Ori's own Go module.
(
  overlay="$(mktemp)"
  trap 'rm -f "$overlay"' EXIT
  python3 - "$ori" "$devtools" > "$overlay" <<'PY'
import json, sys
from pathlib import Path
ori, tools = map(Path, sys.argv[1:])
test = tools / 'tools/herdr-devflow/internal/github/ori_paired_retry_test.go'
if test.exists():
    sys.exit(f'Refusing to shadow companion test: {test}')
print(json.dumps({'Replace': {str(test): str(ori / 'scripts/testdata/devtools-retry_test.go.txt')}}))
PY
  ORI_RETRY_ROOT="$ori" paired_test "$devtools" ./tools/herdr-devflow/internal/github TestOriRetryInputs "-overlay=$overlay"
)
paired_test "$devtools" ./tools/herdr-devflow/internal/github TestRetryGuardGraphAndMixedEvidence
paired_test "$devtools" ./tools/herdr-devflow/internal/github TestRetryImplicitDownstreamSkips
paired_test "$devtools" ./tools/herdr-devflow/internal/github TestRetryDownloadCommand
paired_test "$devtools" ./tools/herdr-devflow/internal/github TestRetryRecognizesOnlyDeclaredMatrixJobs
paired_test "$devtools" ./tools/herdr-devflow/internal/github TestTransferLogMustBeTheFailedStep
paired_test "$devtools" ./tools/herdr-devflow/internal/github TestWrapperLogRequiresVerifiedTransfer
paired_test "$devtools" ./tools/herdr-devflow/internal/github TestRetryPagesCheckCountsAndAllFailures
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestMarkedRetryRechecksAtTheWriteBoundary
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestActionableFailureSkipsRetryAcrossRestart
printf 'PASS: paired retry evidence, write-boundary checks, and code-failure handoff\n'
# At most one retry round and one builder prompt per head, even after a restart.
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestRerunWaitsUntilEveryRunHoldingAFailedCheckHasFinished
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestUnconfirmedRerunIsJudgedFromItsRecord
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestAskWhoseSendIsNotConfirmedIsNeverSentAgain
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestHeadThatMovedBackIsNeitherRerunNorAskedAgain
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestTheYesCoversOnlyThePRsItsPreviewShowed
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestIntakeFollowsMergesIntoTheEpicNotDevsMoves
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestPlannerIsLaunchedOnceForEachPRInEachRun
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestTheStepAfterWtDoneMakesOnePassForAMarkedMap
# Ordinary merges unblock work without taking in dev. The first confirmed
# all-merged pass pins the target, even with an earlier intake still open.
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestDeferredDevAndExplicitDependency
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestNoFollowUpIntakeForAnOrdinaryChildMerge
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestFinalTargetWaitsForTheOpenIntake
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestTargetBeforeCleanupAndRestart
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestAfterDoneCapturesEvenWithAnOpenIntake
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestIntakeCollisionAndUncertainWriteWait
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestFinalPRWaitsUntilTheEpicHoldsEveryMergeCommit
# The one pass shows only what it does; unmarked maps keep their order.
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestTheStepAfterWtDonePreviewsOnlyWhatItsOnePassDoes
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestTheStepAfterWtDoneKeepsTheOrderOfMapsWithoutTheMark
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestRerunOfSeveralRunsIsJudgedRunByRun
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestLaunchThatFailedSaysItCouldNotBeLaunched
# Reconcile lost answers without opening another PR.
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestIntakeWhoseAnswerWasLostIsGoneOnWithNotRepeated
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestOwedIntakeIsPaidByTheIntakeAdoptedAfterALostAnswer
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestLaunchThatFailedOnALaterRunSaysItCouldNotBeLaunched
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestRunThatDoesNotKeepGoingPreviewsNoFinish
paired_test "$devtools" ./tools/herdr-devflow/internal/app TestFailedLineMatchesTheChecksByName
printf 'PASS: paired map checks failed heading, its rules and prompt, and the map that keeps going\n'
if [[ "$fixtures_only" == 0 ]]; then
  (cd "$devtools" && python3 scripts/lifecycle.test.py --ori "$ori")
  printf 'PASS: exact Ori wrappers/adapters + selected companion lifecycle (fake outward effects)\n'
else
  printf 'Fixture-only: lifecycle not requested\n'
fi
