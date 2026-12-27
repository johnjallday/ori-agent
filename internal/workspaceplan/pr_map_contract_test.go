package workspaceplan

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// The PR map is written by whoever follows the planning skill and read by
// `wt map` in the companion repository. Ori has no reader of its own, so these
// checks pin the bytes and the rules both sides work from, not a parser.

func prMapFixture(t *testing.T) string {
	t.Helper()
	return readTestdata(t, "devtools-pr-map.md")
}

// epicPRMapFixture is the map `reading-list`, marked to land on its own branch.
// A consumer saves it as tasks/map-reading-list.md, since the mark names the
// map's own name and the file is where that name comes from.
func epicPRMapFixture(t *testing.T) string {
	t.Helper()
	return readTestdata(t, "devtools-pr-map-epic.md")
}

func readTestdata(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", name)) // #nosec G304 -- fixed test fixture names
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// prMapPart returns the skill's PR map part with its examples cut out of the
// rules: first the map into `dev`, then the map that lands on its own branch.
// The examples have "## " headings of their own, so the part ends with its
// file, not at the next heading.
func prMapPart(t *testing.T) (rules string, examples []string) {
	t.Helper()
	_, part, ok := strings.Cut(planningSkillFile(t, filepath.Join("references", "pr-map.md")), "\n## Part 3: PR map\n")
	if !ok {
		t.Fatal("the planning skill no longer describes the PR map")
	}
	var prose []string
	for {
		before, rest, ok := strings.Cut(part, "```markdown\n")
		if !ok {
			prose = append(prose, part)
			break
		}
		example, after, ok := strings.Cut(rest, "```\n")
		if !ok {
			t.Fatal("a PR map example is not closed")
		}
		prose = append(prose, before)
		examples = append(examples, example)
		part = after
	}
	if len(examples) != 2 {
		t.Fatalf("want two PR map examples, the map into `dev` and the map that lands on its own branch, got %d", len(examples))
	}
	return strings.Join(strings.Fields(strings.Join(prose, "\n")), " "), examples
}

// A planner copies the skill's example and the companion tests the fixture, so
// the two are the same bytes.
func TestPRMapExampleInTheSkillIsTheDevtoolsFixture(t *testing.T) {
	_, examples := prMapPart(t)
	if want := prMapFixture(t); examples[0] != want {
		t.Fatalf("the skill's PR map example and testdata/devtools-pr-map.md drifted apart; change both, then tell the companion owner which line changed\nskill:\n%s\nfixture:\n%s", examples[0], want)
	}
}

// The marked map is a second example and a second fixture, read by the same
// consumer, so a map that lands on its own branch is copied and tested from the
// same bytes too.
func TestEpicPRMapExampleInTheSkillIsTheDevtoolsFixture(t *testing.T) {
	_, examples := prMapPart(t)
	if want := epicPRMapFixture(t); examples[1] != want {
		t.Fatalf("the skill's marked PR map example and testdata/devtools-pr-map-epic.md drifted apart; change both, then tell the companion owner which line changed\nskill:\n%s\nfixture:\n%s", examples[1], want)
	}
}

func TestPRMapRulesStateTheLinesDevtoolsRead(t *testing.T) {
	rules, _ := prMapPart(t)
	for _, required := range []string{
		// When it is saved, where, and what saving does not do.
		"only when a person has agreed a plan of two or more PRs",
		"which stays read-only",
		"saving it is this skill's step",
		// The recommendation belongs to the proposal, not a new approval or file format.
		"If one reviewable PR suffices, explain why and propose its commit groups instead of a map.",
		"For multiple PRs, explain each split before recommending delivery.",
		"Check **Needs** and **Touches** together before naming PRs that can run in parallel.",
		"Fold steps without such a decision into commit groups. Preserve already approved maps.",
		"For every proposed map, include **Recommended delivery: Standard** or **Recommended delivery: Epic**. Explain the choice in one sentence",
		"**Standard** if every PR is useful, verifiable and safe to ship even if the rest never land.",
		"**Epic** if the changes must ship together or the person wants one combined review.",
		"Present the map and its delivery strategy together and wait for one `Go` before saving.",
		"Omit the mark for Standard. Use the `Lands on:` line below only for an approved Epic.",
		"`tasks/map-<name>.md` in the `ori-agent-dev` worktree",
		"not copied into feature worktrees",
		"Saving a map starts nothing",
		"which a person runs to plan and start the PRs that are free. At most three PRs of a map are under way at once; the person runs it again for the rest",
		// The one approval covers every task list, so the person is told, also
		// about a map they agreed before anyone could say so.
		"The agreed map, and the yes to that command's one question, are then the `Go` for each task list. " +
			"Tell the person so when you present a map, and also when you save one they agreed before, such as in a workshop",
		"The answer to a planner that stopped is not progress: it belongs in the PR's entry",
		"A PR that itself needs work in another repository is planned by hand",
		"never save over another map of that name",
		// `wt map go` would otherwise be read as showing a map of that name.
		"A map cannot be named `go` or `next`",
		"never write progress into the map",
		// `wt map` asks one repository about PRs into one branch: `dev`, or the
		// map's own epic.
		"Every PR in a map is an Ori PR, into `dev` or, in a map that lands on its own branch, into that map's epic.",
		"Work that merges in another repository gets no section",
		// The four lines `wt map` reads. Each of these phrases is one it refuses
		// a map over, so a reworded rule sends planners into that refusal.
		"refuses a map that gets one wrong",
		"Keep each on one line, however long",
		"`## PR <n>. <title>`, with each number used once",
		"A near miss such as `## PR 2: <title>` is refused",
		"`Feature: ` and the slug in backticks, directly under the heading with nothing after it, and unique in the map",
		"lower-case letters, digits and hyphens, start with a letter or digit, and have at most 80 characters",
		"`- **Needs:** ` and `nothing`, or the PRs that must merge first as `PR <n>` separated by commas, then a full stop",
		// A list wrapped onto a second line would otherwise lose a PR unseen.
		"The full stop is required",
		"Anything after that full stop is a note for people",
		// A need on a later PR that shares its file would leave both stuck.
		"A PR needs only lower-numbered PRs of the same map",
		"`- **Touches:** ` and `nothing shared`, or repository paths in backticks separated by commas, with nothing after them, not even a full stop",
		"Paths compare exactly",
		// What the reader cannot refuse, because the wrong line is still valid.
		"renumber the headings and every **Needs** line together",
		"A PR planned from an Issue takes the Issue's name, `<number>-<slug>`: put that name in the map when you plan it",
		// The order of the checks decides which reason a person is shown.
		"A PR waits while one it needs has not merged. Otherwise it is held while a PR that touches the same file has a lower number and has not merged, or has any number and is already open or being built. Otherwise it is free to start.",
		// Two saved lists over one file would otherwise hold each other for good.
		"Between two PRs that have not started, only the lower number holds the other, even when the higher one already has a task list",
		"`wt map go` never starts the same feature twice, even after its branch is gone, and never takes up a feature again whose planning file and branch are both gone. " +
			"To have such a PR done again, give it a new `Feature: ` name in the map. " +
			"A stopped PR keeps its name: remove the `Stopped: ` line, not the file",
	} {
		if !strings.Contains(rules, required) {
			t.Errorf("the PR map rules are missing %q", required)
		}
	}
}

// The fixture has to keep the cases the companion is checked on. Once PR 1 has
// merged, PR 2 is free and PR 3 is held by PR 2 over one shared file.
func TestPRMapFixtureCoversEveryFormOfALineDevtoolsRead(t *testing.T) {
	fixture := prMapFixture(t)
	checkPRMapEntries(t, "testdata/devtools-pr-map.md", fixture, map[string]prMapEntry{
		"1": {needs: "nothing.", touches: "`internal/readinglist/store.go`"},
		"2": {needs: "PR 1.", touches: "`internal/readinglist/store.go`, `internal/readinglist/routes.go`"},
		"3": {needs: "PR 1.", touches: "`internal/readinglist/routes.go`"},
		"4": {needs: "PR 2, PR 3. Also a mail account on the test Mac, which no PR can add.", touches: "nothing shared"},
	})
	// A section that is not a PR proves the reader skips it.
	if !strings.Contains(fixture, "\n## Order\n") {
		t.Error("the fixture lost its section that is not a PR")
	}
	// A map without the mark is a map into `dev`, and the fixture proves it.
	if strings.Contains(strings.ToLower(fixture), "lands on") {
		t.Error("the map into `dev` must carry no `Lands on:` line")
	}
}

// The marked fixture has to keep the case the acceptance run is built on: PR 2
// needs PR 1, both do real work in one file, and the mark sits on a line of its
// own before the first PR, naming the map's own branch.
func TestEpicPRMapFixtureMarksItsOwnBranch(t *testing.T) {
	fixture := epicPRMapFixture(t)
	checkPRMapEntries(t, "testdata/devtools-pr-map-epic.md", fixture, map[string]prMapEntry{
		"1": {needs: "nothing.", touches: "`internal/readinglist/store.go`"},
		"2": {needs: "PR 1.", touches: "`internal/readinglist/store.go`, `internal/readinglist/routes.go`"},
	})

	mark, firstPR := -1, -1
	for i, line := range strings.Split(fixture, "\n") {
		if strings.Contains(strings.ToLower(line), "lands on") {
			if mark >= 0 {
				t.Errorf("the mark appears twice: line %d", i+1)
			}
			mark = i
			// The whole line is the mark: the map's own name, `reading-list`,
			// in backticks, with nothing after it.
			if line != "Lands on: `epic/reading-list`" {
				t.Errorf("want the line exactly as the skill gives it, got %q", line)
			}
		}
		if strings.HasPrefix(line, "## PR ") && firstPR < 0 {
			firstPR = i
		}
	}
	if mark < 0 || firstPR < 0 || mark > firstPR {
		t.Errorf("want the mark before the first PR section, got the mark at %d and the first PR at %d", mark, firstPR)
	}
}

type prMapEntry struct {
	needs, touches string
	labels         []string
}

// checkPRMapEntries reads the PR sections of a map the way the skill states
// the lines `wt map` reads, and compares each PR's Needs and Touches.
func checkPRMapEntries(t *testing.T, name, fixture string, want map[string]prMapEntry) {
	t.Helper()
	heading := regexp.MustCompile(`^## PR ([1-9][0-9]*)\. \S.*$`)
	feature := regexp.MustCompile("^Feature: `[a-z0-9][a-z0-9-]{0,79}`$")

	entries := map[string]*prMapEntry{}
	features := map[string]bool{}
	var current *prMapEntry
	lines := strings.Split(fixture, "\n")
	for i, line := range lines {
		if strings.HasPrefix(line, "## ") {
			current = nil
			match := heading.FindStringSubmatch(line)
			if match == nil {
				continue
			}
			if entries[match[1]] != nil {
				t.Errorf("%s: PR %s appears twice", name, match[1])
			}
			if slug := lines[i+1]; !feature.MatchString(slug) || features[slug] {
				t.Errorf("%s: PR %s: want its own feature line directly under the heading, got %q", name, match[1], slug)
			} else {
				features[slug] = true
			}
			current = &prMapEntry{}
			entries[match[1]] = current
			continue
		}
		label, value, ok := strings.Cut(strings.TrimPrefix(line, "- **"), ":** ")
		if current == nil || !ok {
			continue
		}
		current.labels = append(current.labels, label)
		switch label {
		case "Needs":
			current.needs = value
		case "Touches":
			current.touches = value
		}
	}

	for number, want := range want {
		got := entries[number]
		if got == nil {
			t.Errorf("%s lost PR %s", name, number)
			continue
		}
		if got.needs != want.needs || got.touches != want.touches {
			t.Errorf("%s: PR %s: got Needs %q and Touches %q, want %q and %q", name, number, got.needs, got.touches, want.needs, want.touches)
		}
		if labels := strings.Join(got.labels, ", "); labels != "You get, In, Out, Check, Needs, Touches" {
			t.Errorf("%s: PR %s: lines are %s", name, number, labels)
		}
	}
	if len(entries) != len(want) {
		t.Errorf("want %d PRs in %s, got %d", len(want), name, len(entries))
	}
}

// mapPlanningMode returns the mode a `wt map go` planner is sent to by its
// heading, with the example of a stopped starter cut out of the rules.
func mapPlanningMode(t *testing.T) (rules, example string) {
	t.Helper()
	_, mode, ok := strings.Cut(planningSkillFile(t, filepath.Join("references", "map-runs.md")), "\n## Map planning mode\n")
	if !ok {
		t.Fatal("the planning skill lost the rules `wt map go` sends a planner to")
	}
	mode, _, _ = strings.Cut(mode, "\n## ")
	before, rest, ok := strings.Cut(mode, "```text\n")
	if !ok {
		t.Fatal("map planning mode has no example of a stopped starter")
	}
	example, after, ok := strings.Cut(rest, "```\n")
	if !ok {
		t.Fatal("the stopped starter example is not closed")
	}
	return strings.Join(strings.Fields(before+after), " "), example
}

// A planner that stops writes one line that `wt map` and `wt map go` read. The
// skill shows it in the first lines of a starter, and the companion reads the
// same bytes.
func TestMapPlannerStoppedExampleIsTheDevtoolsFixture(t *testing.T) {
	_, example := mapPlanningMode(t)
	data, err := os.ReadFile(filepath.Join("testdata", "devtools-map-planner-stopped.md"))
	if err != nil {
		t.Fatal(err)
	}
	if want := string(data); example != want {
		t.Fatalf("the skill's stopped starter and testdata/devtools-map-planner-stopped.md drifted apart; change both, then tell the companion owner which line changed\nskill:\n%s\nfixture:\n%s", example, want)
	}

	lines := strings.Split(example, "\n")
	marker := -1
	for i, line := range lines {
		if strings.Contains(line, "ori-devflow: planning-starter") {
			marker = i
		}
	}
	// The marker is what keeps `wt start` from building a stopped PR.
	if marker < 0 || marker+1 >= len(lines) {
		t.Fatal("the stopped starter lost its planning-starter marker")
	}
	if reason, ok := strings.CutPrefix(lines[marker+1], "Stopped: "); !ok || strings.TrimSpace(reason) == "" {
		t.Errorf("want `Stopped: ` and a reason directly under the marker, got %q", lines[marker+1])
	}
}

// Nobody is there while a map planner works, and its saved file starts a
// builder by itself. Both make the wording stricter than for `wt plan`. Rules
// that are only right as a whole are pinned as a whole: a phrase out of one of
// them would still be there after the rule was turned around.
func TestMapPlanningModePlansOnePRWithoutAPersonAndStartsNothing(t *testing.T) {
	rules, _ := mapPlanningMode(t)
	for _, required := range []string{
		"`wt map go <name>` launches this mode for one PR of a saved PR map",
		"names the map file, the PR number and the feature",
		"that is the `Go` for this task list: do not present it or wait for approval. Nobody is there to answer, so ask nothing",
		"Find the PR's entry by its feature, not by its number",
		// An epic map's planner reads the code its PR will be cut from, and
		// still writes its task list where `wt start` copies it from.
		"The code is in `ori-agent-dev`. A map that lands on its own branch is the exception: " +
			"read the code in the checkout of its epic that your prompt names, which holds the PRs of the map that have merged. Write nothing there.",
		"`tasks/tasks-<feature>.md`, under the entry's feature name",
		// The companion classifies a checkbox line by these words: without
		// them an unattended agent would take GitHub's merge as its own step.
		"In a map that lands on its own branch, the opening paragraph says the PR goes into `epic/<name>`, not `dev`. " +
			"The merge's checkbox line reads `Merge: GitHub squash-merges the open PR into epic/<name> once its required checks pass`, " +
			"and the line under it says that `wt map go` finishes it, or a person runs `wt done <feature>`, and that it is not an agent step. " +
			"Keep \"squash-merges\" and \"open PR\" on the checkbox line",
		"There is no PRD and no Issue",
		"never `worktree-only`",
		"Do not edit the map",
		// `tasks/` is not in Git, and the save without the marker is what
		// `wt map go` waits for.
		"Keep the marker and the `PR map:` line in every draft you save. " +
			"4. Read the file again right before every save. When it is gone, has no marker, or differs from what you last read or saved, " +
			"somebody else has taken it over: save nothing and end.",
		"Make the save that removes the marker complete, and the last thing you do: " +
			"the builder starts from the file as soon as the marker is gone, and later edits never reach it. " +
			"No line of the final list begins with `Stopped: `, which would keep it from starting.",
		// When a person is needed, no list is written.
		"Do not write a task list when a person would have to decide something first. Stop when: " +
			"- the map has no entry with your feature any more; " +
			"- the entry no longer fits the code: the work is already there, what it builds on is missing or changed, or it does not fit one PR; " +
			"- the entry leaves open what a person would get, and the code does not settle it; " +
			"- the note after **Needs** names something that is not in place, or that you cannot check and the entry does not call done; " +
			"- the PR needs work in another repository, a paired plugin included, or you cannot tell whether it does. " +
			"`wt map go` confirms `wt start` by itself, so no person would see which other repository the builder may write to; " +
			"- the PR needs real work in a file where another PR of the map will do real work too, as that PR's whole entry reads. " +
			"It is no reason to stop when one of the two needs the other, when the other has merged, or when both list the file in **Touches**: " +
			"then `wt map` keeps them apart. To stop, keep the whole starter, add one line directly under the marker with the reason in one sentence, and end.",
		// A stopped PR has to have a way on.
		"The PR stays stopped until they remove the line. The next planner knows only the map and the code, " +
			"so they first write the answer into the PR's entry; then the next `wt map go` plans it again.",
		"Never implement, create a branch or worktree, or run `wt start` or `wt map go`",
	} {
		if !strings.Contains(rules, required) {
			t.Errorf("map planning mode is missing %q", required)
		}
	}

	flat := strings.Join(strings.Fields(taskPlanningProtocol(t)), " ")
	for _, required := range []string{
		// The shared rules a map planner reads next must not send it back to waiting.
		"In _Map planning mode_ the `Go` came with the map, so skip this step",
		"A PR planned in _Map planning mode_ has only the second",
		"In planning-only mode, saving the approved task list ends the session's assigned work. " +
			"In map planning mode, the save that removes the marker ends it, or the `Stopped: ` line; a draft does not.",
		// `wt plan` keeps its own mode and its wait for a person.
		"`wt plan --issue <N>` launches this mode",
		"Stop after the approved task list is saved; a person or a separate handoff action starts implementation",
	} {
		if !strings.Contains(flat, required) {
			t.Errorf("the planning protocol is missing %q", required)
		}
	}
}

// skillHeadings returns the headings of SKILL.md as the companion finds them:
// ATX headings outside code blocks, by their text. It looks in no other file.
func skillHeadings(t *testing.T) []string {
	t.Helper()
	heading := regexp.MustCompile(`^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$`)
	fenceMark := regexp.MustCompile("^ {0,3}(`{3,}|~{3,})(.*)$")
	var headings []string
	fence := ""
	for _, line := range strings.Split(planningSkillFile(t, "SKILL.md"), "\n") {
		if mark := fenceMark.FindStringSubmatch(line); mark != nil {
			if fence == "" {
				fence = mark[1]
			} else if strings.HasPrefix(mark[1], fence) && strings.TrimSpace(mark[2]) == "" {
				fence = ""
			}
			continue
		}
		if match := heading.FindStringSubmatch(line); fence == "" && match != nil {
			headings = append(headings, match[1])
		}
	}
	return headings
}

// promptedSection returns the rules a prompt sends a builder to by their
// heading, up to the next heading, with line wrapping flattened.
func promptedSection(t *testing.T, heading string) string {
	t.Helper()
	_, section, ok := strings.Cut(planningSkillFile(t, filepath.Join("references", "map-runs.md")), "\n## "+heading+"\n")
	if !ok {
		t.Fatalf("the planning skill lost the rules for the heading %q that a prompt names", heading)
	}
	section, _, _ = strings.Cut(section, "\n## ")
	return strings.Join(strings.Fields(section), " ")
}

// mapCatchUp returns the section a builder that is behind a merge is sent to.
func mapCatchUp(t *testing.T) string {
	t.Helper()
	return promptedSection(t, "Map catch-up")
}

// The companion names `Map catch-up` in its prompt and, before it sends one,
// looks for that heading in the builder's own worktree. It finds headings the
// way this does, so the words must be a heading of their own, once, outside
// every example. `Map checks failed` is sent and looked for the same way.
func TestMapCatchUpIsAHeadingTheCompanionFinds(t *testing.T) {
	requireHeadingOnce(t, "Map catch-up")
}

func TestMapChecksFailedIsAHeadingTheCompanionFinds(t *testing.T) {
	requireHeadingOnce(t, "Map checks failed")
}

func requireHeadingOnce(t *testing.T, words string) {
	t.Helper()
	found := 0
	for _, heading := range skillHeadings(t) {
		if heading == words {
			found++
		}
	}
	if found != 1 {
		t.Fatalf("want the heading `%s` once outside code blocks, found it %d times", words, found)
	}
}

// branchRewrites are the words no prompted section may use outside the one
// sentence that forbids them: a stop must leave the branch as it was, and the
// stash is shared by every worktree.
var branchRewrites = []string{"rebase", "reset", "force", "+HEAD", "push -f", "git pull", "stash"}

// A builder whose PR into the epic needs a fix gets at most one prompt,
// with nobody watching and auto-merge armed: whatever it pushes can merge
// without a person. So it fixes only its own change, never makes a check
// easier to pass, and leaves reruns, auto-merge and the merge alone. Rules that
// only hold as a whole are pinned as a whole.
func TestMapChecksFailedFixesInsideThePRAndNeverWeakensACheck(t *testing.T) {
	section := promptedSection(t, "Map checks failed")
	for _, required := range []string{
		"`wt map go <name>` sends a builder here with one prompt, only in a map that lands on its own branch.",
		// Neither withholding nor refusing a rerun means it failed twice.
		"It does so when a required check failed on the builder's open PR into `epic/<name>`. " +
			"A retry was withheld by policy (including code failures), refused by GitHub, or ran and failed on the same commit.",
		// What the prompt carries: names and paths, and the checks by name.
		"The prompt says which, and names this heading, your worktree, the map file, your feature, the pull request and the failed checks. " +
			"It comes at most once for each commit at the head of your branch.",
		"Auto-merge stays armed: when the checks pass on a commit you push, GitHub merges the PR, and the map goes on.",
		"Fix it, then go back to what you were doing before the prompt",
		"Start from a clean worktree, as in _Map catch-up_.",
		"Read the failed jobs, for example with `gh run view <run> --log-failed`, and find what failed and why.",
		"Fix it inside the PR's scope, and rerun the checks for the files you changed (_Validation cadence_).",
		// The PR is open, so the push goes to its own branch only.
		"Commit the fix and push it with `git push origin HEAD`, which pushes this branch to its own name only.",
		"Add a findings entry: the failed checks, the cause, the fix, and the checks you ran with their counts.",
		"Never weaken or skip a check to get past it: do not change a workflow, skip or delete a test, or loosen an assertion or a time limit.",
		// One rerun per commit is the command's, and the merge is GitHub's.
		"Do not rerun jobs, turn auto-merge on or off, merge, or edit the open PR on GitHub: those belong to the command and to a person.",
		"Stop in any of these cases: " +
			"- the worktree holds uncommitted work that does not complete a group; " +
			"- the failure lies outside your change, such as a flaky test, a runner that never started, or a failure the epic already had; " +
			"- the fix would change what your feature does, or reach outside the PR's scope; " +
			"- you cannot make the checks pass; " +
			"- the push is refused. " +
			"To stop, push nothing, and say in one sentence, in your reply and in the findings log, what a person has to settle. " +
			"The map waits at your PR for a person, and nothing asks you again about the same commit.",
		"Do not edit the map, and do not run `wt map go`, `wt start`, `wt pr` or `wt done`.",
	} {
		if !strings.Contains(section, required) {
			t.Errorf("map checks failed is missing %q", required)
		}
	}
	rest := strings.ToLower(strings.Replace(section, "Never rebase, reset or force-push", "", 1))
	// Any way to rerun, arm or merge from the command line, in any spelling.
	ways := []string{"--no-verify", "--skip-checks", "gh run rerun", "rerun-failed-jobs", "/rerun", "gh pr merge", "--auto", "automerge", "auto merge", "--admin", "t.skip"}
	for _, forbidden := range append(ways, branchRewrites...) {
		if strings.Contains(rest, forbidden) {
			t.Errorf("map checks failed tells a builder about %q outside the sentence that forbids it", forbidden)
		}
	}
}

// A marked map changes who merges: GitHub into the epic, a person into `dev`.
// The rules say how a person marks a map, what `wt map` refuses, and what the
// one yes to `wt map go` then covers, so the wording a planner copies and the
// behavior a person agrees to are pinned together.
func TestPRMapRulesSayHowAMapLandsOnItsOwnBranch(t *testing.T) {
	rules, _ := prMapPart(t)
	for _, required := range []string{
		"A map can land on its own branch. Use it for work a person wants to review as one. " +
			"GitHub merges the map's PRs into the epic, and a person merges the epic into `dev`.",
		// The mark is a line `wt map` reads, so its wording is part of the shape.
		"Mark the map with the line ``Lands on: `epic/<name>` `` on a line of its own, before the first PR section, " +
			"where `<name>` is the map's own name, as in `tasks/map-<name>.md`.",
		"`wt map` reads that line too: a near miss, or another name, refuses the map.",
		// The companion refuses any line that starts like the mark, anywhere in
		// the map, so the rule a planner reads is the one wt map applies.
		"It reads every line of the map that starts with `Lands on`, in any case, even after list, quote, heading, emphasis or code marks, " +
			"so begin no other line with those words. " +
			"A map without such a line lands on `dev`, and nothing above changes for it.",
		"Sections with any other heading, and prose outside the PR sections, are for people and are not read, " +
			"except a line that starts like the mark of a map that lands on its own branch (below).",
		// A PR already into `dev` would be counted unmerged by the epic and
		// never started again, so a map under way cannot be marked.
		"Mark a map before any of its PRs starts: `wt map` refuses a marked map with a PR that is open into `dev` or has merged there, and names that PR.",
		"(`internal/workspaceplan/testdata/devtools-pr-map-epic.md`), so change the two together",
		// The yes covers what its preview showed, and a deleted epic is a
		// person's to recreate, as the companion does.
		"For a marked map, the one yes to `wt map go <name>` covers every PR its preview shows, " +
			"and the command stays in the foreground until the final PR is open. " +
			"A PR added to the map after the yes waits for a new run, with its own yes:",
		"It creates `epic/<name>` from `dev` the first time, and keeps a checkout of the epic that nobody works in, where planners read the code. " +
			"An epic deleted under an open map is never created again: the map waits until a person recreates it.",
		// Without a rule that makes the epic wait, arming would merge at once.
		"Each PR is planned against the epic, cut from it and opened into it. " +
			"`wt pr` arms GitHub's auto-merge on it as a squash, and only when GitHub's rules for the epic make it wait for the required checks. " +
			"A PR of a marked map is never cut from `dev` or opened into it.",
		"When a PR merges into the epic, the command finishes it as `wt done` would, asks the PRs now behind it to catch up (_Map catch-up_), and plans and starts what was freed.",
		"it defers `dev` until all children merge, except for a blocking dependency a person identifies by child and commit or a confirmed integration conflict.",
		"Keep an open sync; a conflict or a manually closed, still-needed sync needs a person.",
		// The intake is the one PR the command itself arms, and `dev` reaches
		// the epic only through it.
		"It takes in `dev` through a PR of its own into the epic, and arms auto-merge on that PR as a merge commit, never a squash, under the same rule. " +
			"Nobody merges or pushes into the epic directly.",
		"the command retries failed jobs once per head only for confirmed transient infrastructure failures and their dependent checks. " +
			"Code failures go straight to the builder. It asks at most once per head (_Map checks failed_). " +
			"Uncertain results or an unavailable builder need a person.",
		// The one PR into `dev` stays a person's merge.
		"The first confirmed pass that sees all children merged records the `dev` commit once. " +
			"Resume with that same target even if `dev` advances. Skip the sync if the epic already contains it. " +
			"Only once the epic contains the target does the command open one PR from the epic into `dev`, " +
			"which names each PR of the map and quotes what the map said it was for (above). " +
			"Nothing arms it: a person reviews the whole map there and merges it with a merge commit, never a squash, " +
			"so each PR of the map stays one commit on `dev`.",
		// No timer and no background job: the map moves only in a person's terminal.
		"Ctrl-C ends the wait, and the same command goes on from there. The map moves only while the command runs.",
	} {
		if !strings.Contains(rules, required) {
			t.Errorf("the PR map rules are missing %q", required)
		}
	}
}

// The final PR of a marked map quotes the map, so the person who reviews it
// reads what was wanted in the map's own words, not in a report written from
// what was built. The companion copies three things: everything above the
// first PR section without the mark, and each PR's **You get** and **Check**
// bullet. Nothing is refused over them, so the rules and both examples are
// what keeps a map saying them.
func TestPRMapSaysWhyAndWhatTheFinalPRQuotes(t *testing.T) {
	rules, _ := prMapPart(t)
	for _, required := range []string{
		"Say why above the first PR section. " +
			"After the line that says when the map was agreed and where its PRs merge, write one paragraph that begins `Why:`.",
		"the problem the work answers and what is true once the whole map has landed, in the person's own words where the workshop has them",
		"`tasks/` is not in Git, so months later it is the only record of what was wanted",
		// A reason written from a guess would be quoted as what was agreed.
		"If you do not know why, ask before you save; never make a reason up.",
		"Its final PR quotes the map as it stood when that PR opened: everything above the first PR section without the mark, " +
			"and each PR's **You get** and **Check** beside its pull request.",
		// Nothing keeps the map as it was agreed, so the rule does not claim it.
		"A map edited during the run is quoted as edited.",
		"So write each of the two as one bullet, `- **You get:** ` and `- **Check:** `",
		// `tasks/` never left the Mac; these words now do.
		"The final PR is on GitHub, as public as the repository: " +
			"put nothing above the first PR section or in those two bullets that must stay on this Mac.",
		// A map saved before this rule has no such paragraph and still runs.
		"`wt map` refuses nothing over these words: a map without them has a final PR that says less.",
	} {
		if !strings.Contains(rules, required) {
			t.Errorf("the PR map rules are missing %q", required)
		}
	}

	for name, fixture := range map[string]string{
		"testdata/devtools-pr-map.md":      prMapFixture(t),
		"testdata/devtools-pr-map-epic.md": epicPRMapFixture(t),
	} {
		opening, sections, found := strings.Cut(fixture, "\n## PR ")
		if !found {
			t.Errorf("%s has no PR section", name)
			continue
		}
		// One paragraph, on one line, between blank lines: what the companion
		// quotes is then the paragraph a person wrote, whole.
		var why []string
		lines := strings.Split(opening, "\n")
		for i, line := range lines {
			if !strings.HasPrefix(line, "Why: ") {
				continue
			}
			why = append(why, line)
			if i == 0 || lines[i-1] != "" || (i+1 < len(lines) && lines[i+1] != "") {
				t.Errorf("%s: the `Why:` paragraph is not set off by blank lines", name)
			}
		}
		if len(why) != 1 || !strings.Contains(why[0], "Once the map has landed") {
			t.Errorf("%s: want one `Why:` paragraph above the first PR section that says what is true once the map has landed, got %q", name, why)
		}
		if strings.Contains(sections, "\nWhy: ") {
			t.Errorf("%s: a `Why:` paragraph inside a PR section is not quoted as the map's", name)
		}
		// Each bullet the companion quotes is there once in every PR section,
		// on one line.
		for _, section := range strings.Split(sections, "\n## ") {
			if !strings.Contains(section, "\nFeature: `") {
				continue
			}
			for _, label := range []string{"- **You get:** ", "- **Check:** "} {
				if strings.Count(section, "\n"+label) != 1 {
					t.Errorf("%s: PR %s: want one %q bullet", name, strings.SplitN(section, "\n", 2)[0], strings.TrimSpace(label))
				}
			}
		}
	}
}

// The final PR of a marked map also repeats, under each PR, what its builder
// wrote for the person who checks it: the words of `## Start` and `## Try on
// this Mac`, and `## Second read` folded below them. The companion finds each
// section by its heading, reads it to the next heading of that level or above,
// and sets the words again itself. Nothing is refused over a description, so
// the rules and the example description are what keeps a builder writing
// sections that can be repeated.
func TestFinalPRRepeatsHowEachPRSaysToTryIt(t *testing.T) {
	rules, _ := prMapPart(t)
	for _, required := range []string{
		"The final PR also repeats how to try each PR. " +
			"Under each PR stand the words of the `## Start` and `## Try on this Mac` sections of that PR's description, " +
			"with its `## Second read` folded below them.",
		// Why the steps are repeated at all: the PRs of such a map merge unread.
		"Nobody reads a PR that merges into the epic by itself, so the final PR is where a person follows those steps",
	} {
		if !strings.Contains(rules, required) {
			t.Errorf("the PR map rules are missing %q", required)
		}
	}
	body := protocolSection(t, "PR body and manual test guide")
	for _, required := range []string{
		"A PR of a map that lands on its own branch has its three sections read a second time: " +
			"`wt map` repeats them in the map's final PR.",
		// The steps are followed later, on another branch, beside other PRs'.
		"A person follows them there on the epic's branch, later, with the other PRs' steps beside them. So write them to stand alone.",
		"never \"this worktree\", a file that only the feature's worktree holds, or \"as above\"",
		// How the companion finds where a section ends.
		"Keep each heading at the start of its own line and outside a code block, " +
			"and put no heading of that level or above inside a section: the section ends there.",
		// Nothing else tells the companion where the steps stop.
		"Begin what follows the three with a `## ` heading of its own, or the final PR repeats it as steps.",
		"A section the description lacks is missing from the final PR, and nothing is refused.",
		// The companion sets the words itself, and knows only so much.
		"`wt map` does not pass those words on as Markdown: it sets them again itself, " +
			"so that a slip in one PR's steps cannot hide the PRs after it.",
		"Write the three with paragraphs, numbered or bulleted lists, bold, code and links, which come out as you wrote them.",
		"A table, a picture or a tag is shown as it was typed.",
		"Keep each section under 8000 characters: a longer one is pointed at, not repeated.",
	} {
		if !strings.Contains(body, required) {
			t.Errorf("the PR body rules are missing %q", required)
		}
	}

	// The example description follows the rules the companion reads by: the
	// three headings once each, in order, at the start of the description, and
	// every section ended by the next "## " heading.
	const name = "testdata/devtools-pr-body.md"
	fixture := readTestdata(t, "devtools-pr-body.md")
	var headings []string
	for _, line := range strings.Split(fixture, "\n") {
		if strings.HasPrefix(line, "#") {
			headings = append(headings, line)
		}
		// The example is written with what the companion sets again as it was
		// written. A tag, a table, a quote or a picture would be shown as typed.
		if marked := strings.TrimLeft(line, " \t"); strings.HasPrefix(marked, "<") || strings.HasPrefix(marked, "|") ||
			strings.HasPrefix(marked, ">") || strings.Contains(marked, "![") {
			t.Errorf("%s: %q is shown as it was typed in the final PR; keep the example to paragraphs, lists, bold, code and links", name, line)
		}
	}
	want := []string{"## Second read", "## Start", "## Try on this Mac"}
	if len(headings) <= len(want) || !slices.Equal(headings[:len(want)], want) {
		t.Fatalf("%s: headings are %q, want it to open with %q and go on to a fourth", name, headings, want)
	}
	if !strings.HasPrefix(fixture, want[0]+"\n") {
		t.Errorf("%s: the description does not open with %q", name, want[0])
	}
	for _, heading := range headings[len(want):] {
		// A fourth heading is what shows that a section ends at the next one.
		if !strings.HasPrefix(heading, "## ") || slices.Contains(want, heading) {
			t.Errorf("%s: heading %q repeats one of the three or is not at their level", name, heading)
		}
	}
	section := func(heading string) string {
		_, rest, _ := strings.Cut(fixture, heading+"\n")
		rest, _, _ = strings.Cut(rest, "\n## ")
		return strings.TrimSpace(rest)
	}

	read := section("## Second read")
	if !regexp.MustCompile(`(?m)^Real files: \S`).MatchString(read) {
		t.Errorf("%s: the second read has no `Real files:` line", name)
	}
	// It says how the read ran and how many findings it had, and gives each an
	// outcome: one fixed with its test, one left open with the reason.
	if !regexp.MustCompile(`\b[0-9]+ findings?\.`).MatchString(read) ||
		!strings.Contains(read, "**Fixed.**") || !strings.Contains(read, "**Open.**") {
		t.Errorf("%s: the second read wants a count of findings, one fixed and one open:\n%s", name, read)
	}

	start := strings.Split(section("## Start"), "\n")
	if start[0] != "Empty" && start[0] != "On Boarded" {
		t.Errorf("%s: the first line of Start is %q, want exactly `Empty` or `On Boarded`", name, start[0])
	}
	if len(start) > 2 {
		t.Errorf("%s: Start has %d lines, want the start and at most one sentence on why", name, len(start))
	}

	try := section("## Try on this Mac")
	steps := regexp.MustCompile(`(?m)^([0-9]+)\. \S`).FindAllStringSubmatch(try, -1)
	if len(steps) < 4 || len(steps) > 5 {
		t.Errorf("%s: Try on this Mac has %d numbered steps, want four or five", name, len(steps))
	}
	for i, step := range steps {
		if step[1] != strconv.Itoa(i+1) {
			t.Errorf("%s: step %d is numbered %s", name, i+1, step[1])
		}
	}
	// After the steps: what cannot be reached by hand, and the test for it.
	if _, after, found := strings.Cut(try, "\n\n"); !found || !strings.Contains(after, "Not reachable by hand: ") || !strings.Contains(after, "`Test") {
		t.Errorf("%s: Try on this Mac does not end with what cannot be reached by hand and the test that covers it", name)
	}
	// Written to stand alone: the final PR is read on another branch, later.
	for _, section := range []string{read, strings.Join(start, "\n"), try} {
		if len(section) > 8000 {
			t.Errorf("%s: a section of %d characters is pointed at in the final PR, not repeated", name, len(section))
		}
		for _, banned := range []string{"this worktree", "as above", "tasks/"} {
			if strings.Contains(strings.ToLower(section), banned) {
				t.Errorf("%s: %q does not stand alone in the final PR", name, banned)
			}
		}
	}
}

// Auto-merge is armed only on PRs into a marked map's epic: by `wt pr` on a PR
// of the map, and by `wt map go` on the PR that takes `dev` into the epic.
// Every mention of auto-merge in the protocol, in any spelling, and every word
// that arms something, is pinned, so a new one, such as an instruction to arm a
// PR into `dev`, fails here and has to be read against that one exception.
func TestAutoMergeIsArmedOnlyOnPRsIntoAMarkedEpic(t *testing.T) {
	commits := protocolSection(t, "Commits, PRs, and epics")
	for _, required := range []string{
		"Never enable auto-merge, run `gh pr merge`, or push to `dev`.",
		"The one exception is a map marked to land on its own epic (_Part 3: PR map_): " +
			"`wt pr` itself arms auto-merge on a PR into that epic, `wt map go` arms it on the PR that takes `dev` into the epic, " +
			"and GitHub merges each once its required checks pass. " +
			"Nothing arms auto-merge on a PR into `dev`, and a builder never arms, merges or reruns anything itself.",
		// The epic of a marked map takes in `dev` only through a PR.
		"A PR map can land on its own epic too (_Part 3: PR map_). " +
			"There `wt map go` takes `dev` in through a PR, and nobody merges or pushes into that epic directly.",
	} {
		if !strings.Contains(commits, required) {
			t.Errorf("commits, PRs, and epics is missing %q", required)
		}
	}
	execution := protocolSection(t, "Continuous execution")
	if want := "Opening the PR authorizes nothing else: no auto-merge beyond what `wt pr` and `wt map go` arm themselves on PRs into a marked map's epic"; !strings.Contains(execution, want) {
		t.Errorf("the PR readiness gate is missing %q", want)
	}
	bindings := protocolSection(t, "Ori bindings")
	if want := "PR: `wt pr [feature]`, targeting `dev`, or the epic of a map that lands on its own branch"; !strings.Contains(bindings, want) {
		t.Errorf("the Ori bindings are missing %q", want)
	}

	flat := strings.Join(strings.Fields(taskPlanningProtocol(t)), " ")
	lower := strings.ToLower(flat)
	// Each line is one mention: where it is, and why it may be there.
	mentions := []string{
		"Never enable auto-merge",                               // the rule
		"`wt pr` itself arms auto-merge",                        // its one exception
		"Nothing arms auto-merge on a PR into `dev`",            // the exception's limit
		"no auto-merge beyond what `wt pr` and `wt map go` arm", // the readiness gate
		"`wt pr` arms GitHub's auto-merge on it",                // the marked map in Part 3
		"arms auto-merge on that PR as a merge commit",          // the intake in Part 3
		"Auto-merge stays armed",                                // map checks failed
		"turn auto-merge on or off",                             // map checks failed
	}
	for _, mention := range mentions {
		if !strings.Contains(flat, mention) {
			t.Errorf("the protocol lost the mention %q", mention)
		}
	}
	if got := len(regexp.MustCompile(`auto[- ]?merg`).FindAllString(lower, -1)); got != len(mentions) {
		t.Errorf("the protocol mentions auto-merge %d times in any spelling, want %d; read the new one against the one exception, then pin it here", got, len(mentions))
	}
	// The flag that merges at once when GitHub could merge now, and the
	// command that merges, appear only where they are forbidden.
	if got := strings.Count(lower, "--auto"); got != 0 {
		t.Errorf("the protocol names --auto %d times, want 0", got)
	}
	if got := strings.Count(lower, "gh pr merge"); got != 1 {
		t.Errorf("the protocol names gh pr merge %d times, want only the rule that forbids it", got)
	}
	// Every word that arms something: the ones above, a PR that stays
	// armed, and the unrelated harness guard.
	arming := []string{
		"`wt map go` arms it on the PR that takes `dev` into the epic", // the exception's intake
		"a builder never arms, merges or reruns anything itself",       // the exception's limit
		"Nothing arms it: a person reviews the whole map there",        // the final PR in Part 3
		"must be explicitly armed for the authorized session",          // the harness guard
	}
	for _, mention := range arming {
		if !strings.Contains(flat, mention) {
			t.Errorf("the protocol lost the mention %q", mention)
		}
	}
	// "Nothing arms auto-merge", "`wt pr` itself arms", "`wt pr` arms", "and
	// arms auto-merge", "arm themselves" and "stays armed" are counted with
	// the mentions above.
	const armingWithAutoMerge = 6
	if got := len(regexp.MustCompile(`\b(arm|arms|armed|arming)\b`).FindAllString(lower, -1)); got != len(arming)+armingWithAutoMerge {
		t.Errorf("the protocol arms something %d times, want %d; read the new one against the one exception, then pin it here", got, len(arming)+armingWithAutoMerge)
	}
}

// A builder gets the prompt once for each merge, with nobody watching. It
// merges `dev` in and never rewrites its branch, and it stops for a person
// rather than change what a PR does. Rules that only hold as a whole are pinned
// as a whole.
func TestMapCatchUpMergesDevInAndStopsForAPerson(t *testing.T) {
	section := mapCatchUp(t)
	for _, required := range []string{
		"`wt map go <name>`, or the step after `wt done`, sends a builder here with one prompt.",
		"when another PR of the builder's map has merged into the map's base over a file both PRs list in **Touches**, and this PR's branch does not hold that merge. " +
			"The base is `dev`, or `epic/<name>` when the map has the line ``Lands on: `epic/<name>` `` (_Part 3: PR map_).",
		// What the prompt carries: names and paths, never text from the map.
		"The prompt names this heading, your worktree, the map file, your feature, and each merged PR with the files you share. It comes once for each merge.",
		"The tool never merges, pushes or otherwise changes your branch.",
		// Behind is a fact from Git, and `wt map` looks at these two tips.
		"Git decides when you have caught up: `wt map` shows the PR as behind until the merge is in your pushed branch once a PR is open, or in your local branch before that.",
		"Catch up, then go back to what you were doing before the prompt",
		// One commit per parent group stays the rule; a merge over work in
		// progress would mix the two.
		"Start from a clean worktree. If uncommitted work completes a parent group, commit it as that group's commit, as usual. " +
			"Any other uncommitted work is a reason to stop.",
		// --no-commit alone cannot stop a fast-forward, after which there is
		// nothing to abort.
		"Run `git fetch origin <base>`, then `git merge --no-ff --no-commit origin/<base>`, with the map's base: `dev`, or `epic/<name>`. " +
			"That way nothing is committed, and the branch does not move until you commit. " +
			"Never rebase, reset or force-push: every commit already on the branch stays as it is. " +
			// The epic takes in `dev` through a PR of its own; a branch of the map
			// that merged dev itself would carry dev's commits into the epic twice.
			"Never merge `origin/dev` into a branch of a map that lands on its own branch: the epic takes in `dev` itself.",
		"Resolve each conflict so that both the merged PR's change and your feature hold.",
		"Rerun the checks for the files your branch changes and for every file a conflict touched (_Validation cadence_). " +
			"Fix what the merge broke inside the merge itself.",
		// `wt start` leaves origin/dev as a new branch's upstream, so a push
		// that follows it could reach dev.
		"Commit the merge. When a PR is open for the branch, push it with `git push origin HEAD`, which pushes this branch to its own name only. " +
			"A branch with no PR yet stays local: `wt pr` pushes it later and runs the full gate.",
		"Add a findings entry: the merged PRs, each conflict and how you resolved it, and the checks you ran with their counts.",
		"Do not edit the open PR on GitHub: a person may have changed it there.",
		"Stop in any of these cases: " +
			"- the worktree holds uncommitted work that does not complete a group; " +
			"- resolving a conflict would change what your feature or the merged PR does; " +
			"- you cannot make the checks pass; " +
			"- the push is refused. " +
			"To stop before the merge is committed, run `git merge --abort`, so the branch is as it was. " +
			"A merge that was committed before a refused push stays as it is, unpushed. " +
			"Then say in one sentence, in your reply and in the findings log, what a person has to settle.",
		"The PR stays behind, so `wt map` keeps showing it, and nothing asks you again.",
		"Do not edit the map, and do not run `wt map go`, `wt start` or `wt done`.",
	} {
		if !strings.Contains(section, required) {
			t.Errorf("map catch-up is missing %q", required)
		}
	}
	// A stop must leave the branch as it was. Outside the one sentence that
	// forbids them, no word may send a builder to rewrite the branch or touch
	// the stash every worktree shares, so an added "or rebase instead" fails.
	rest := strings.Replace(section, "Never rebase, reset or force-push", "", 1)
	for _, forbidden := range branchRewrites {
		if strings.Contains(rest, forbidden) {
			t.Errorf("map catch-up tells a builder about %q outside the sentence that forbids it", forbidden)
		}
	}
}

// A person's merge moves a map, and only a person's command moves it on: the
// step after `wt done` asks once, and its no leaves the command to run later.
func TestPRMapMovesOnlyWhenAPersonFinishesAMerge(t *testing.T) {
	rules, _ := prMapPart(t)
	for _, required := range []string{
		"A person's merge moves the map. When they finish a merged PR of a map with `wt done`, " +
			"it says which PR of which map merged, what that freed, and which open or building PRs of the map are now behind it over a file both list in **Touches**. " +
			"Then it asks once. Yes brings the dev checkout up to date when it safely can, and asks the builder of each PR that is behind to catch up (_Map catch-up_). " +
			"Then it plans and starts what was freed, as `wt map go <name>` does. " +
			"No, or no terminal, changes nothing and prints `wt map go <name>`. " +
			"After a merge finished any other way, `wt map go <name>` does the same by hand. " +
			"Nothing moves a map without one of those commands, and the merge itself stays a person's. " +
			"A map that lands on its own branch is the one exception: there GitHub merges each PR into the epic, and the command moves the map while it runs (below).",
		// `next` stays a name no map can have.
		"`next` stays reserved, though there is no `wt map next`",
	} {
		if !strings.Contains(rules, required) {
			t.Errorf("the PR map rules are missing %q", required)
		}
	}
}

// A sequence of dependent milestones can stay with the same builder. Apply
// the grouping test before choosing a map, including for shared files.
func TestTaskPlanningStartsWithOneBuilderAndOneDemo(t *testing.T) {
	section := protocolSection(t, "Commits, PRs, and epics")
	for _, required := range []string{
		"Start with one builder and one acceptance demo.",
		"Keep dependent changes to the same files together by default.",
		"If the only reason to wait for a merge is to start the next group, use a commit.",
		"Prefer parallel work across independent features.",
	} {
		if !strings.Contains(section, required) {
			t.Errorf("missing proposal rule: %q", required)
		}
	}
}

// Serialized PRs may form a chain, but only one that starts each PR from a
// `dev` that already holds what it needs. Work that must land together keeps
// the epic as its default.
func TestTaskPlanningAllowsAChainOfPRsWithoutStacking(t *testing.T) {
	section := protocolSection(t, "Commits, PRs, and epics")
	for _, required := range []string{
		"The default is one feature, one branch, and one PR targeting `dev`.",
		"When proposing new work, explain the grouping before work starts",
		"Keep one reviewable outcome in one PR with separate commits for its groups.",
		"Split for independent review, rollout or rollback",
		"not permission to change approved maps, Issue identities or existing branches.",
		"Keep every member number in an approved Issue bundle.",
		"that must land together, default to one long-lived `epic/<name>` branch",
		"Split directly into serialized PRs to `dev` only when every slice is:",
		"Independently shippable and verifiable",
		"Started only after every slice it needs has merged, from a `dev` that holds them, and never built on an unmerged PR",
		"slices that do real work in the same file go one after the other",
	} {
		if !strings.Contains(section, required) {
			t.Errorf("the serialized PR rule is missing %q", required)
		}
	}
}

// The single-PR proposal comes before any map instructions. Neither path
// saves a file from the workshop.
func TestWorkshopProposesAMapWithoutSavingIt(t *testing.T) {
	root, err := repositoryRoot()
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(root, ".agents", "skills", "workshop", "SKILL.md")) // #nosec G304 -- fixed repository test path
	if err != nil {
		t.Fatal(err)
	}
	workshop := strings.Join(strings.Fields(string(data)), " ")
	proposal, multiPR, found := strings.Cut(workshop, "Only if the work needs two or more PRs")
	if !found {
		t.Fatal("the workshop must make the map conditional on needing multiple PRs")
	}
	for _, required := range []string{
		"Apply [the grouping rule](../task-planning/SKILL.md#commits-prs-and-epics) before proposing a map.",
		"If one PR suffices, show its commit groups instead of a map.",
	} {
		if !strings.Contains(proposal, required) {
			t.Errorf("before laying out a map the workshop must say %q", required)
		}
	}
	for _, required := range []string{
		"Stop at the proposal. This workshop is read-only.",
		"Do not write notes or prototypes to disk",
		// The reason is known in the workshop and nowhere else, so the proposal
		// carries it to the map.
		"Open the proposed map with why the work matters. Describe the problem it answers and what is true once all of it has landed, in the user's own words where you have them",
		"the PRs it needs, and any file it and another PR in the map both do real work in",
		"include the [delivery recommendation](../task-planning/references/pr-map.md#part-3-pr-map) in the proposal",
		"an agreed map of two or more PRs kept",
		"[task-planning skill](../task-planning/SKILL.md) as a separate step. That skill decides which artifact the request calls for and only it saves a map.",
	} {
		if !strings.Contains(multiPR, required) {
			t.Errorf("the workshop skill after the split condition is missing %q", required)
		}
	}
}

// The companion arms auto-merge on a PR into an epic once any active ruleset
// requires one check there, so the ruleset a person imports is what keeps a
// map's PRs from merging into the epic before every check `dev` requires has
// passed. It is tracked, it requires the five checks, it has no bypass, and each
// check is still a job CI runs: a renamed job would leave the epic waiting for
// a check that never reports.
func TestEpicRulesetRequiresTheChecksDevRequires(t *testing.T) {
	root, err := repositoryRoot()
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(root, "docs", "epic-ruleset.json")) // #nosec G304 -- fixed repository test path
	if err != nil {
		t.Fatal(err)
	}
	var ruleset struct {
		Target       string            `json:"target"`
		Enforcement  string            `json:"enforcement"`
		BypassActors []json.RawMessage `json:"bypass_actors"`
		Conditions   struct {
			RefName struct {
				Include []string `json:"include"`
				Exclude []string `json:"exclude"`
			} `json:"ref_name"`
		} `json:"conditions"`
		Rules []struct {
			Type       string `json:"type"`
			Parameters struct {
				Strict   bool `json:"strict_required_status_checks_policy"`
				OnCreate bool `json:"do_not_enforce_on_create"`
				Checks   []struct {
					Context       string `json:"context"`
					IntegrationID int    `json:"integration_id"`
				} `json:"required_status_checks"`
			} `json:"parameters"`
		} `json:"rules"`
	}
	if err := json.Unmarshal(data, &ruleset); err != nil {
		t.Fatal(err)
	}
	if ruleset.Target != "branch" || ruleset.Enforcement != "active" || len(ruleset.BypassActors) != 0 {
		t.Errorf("the ruleset is %s, %s, with %d bypass actors; want an active branch ruleset nobody bypasses", ruleset.Target, ruleset.Enforcement, len(ruleset.BypassActors))
	}
	if include := ruleset.Conditions.RefName.Include; !slices.Equal(include, []string{"refs/heads/epic/**"}) || len(ruleset.Conditions.RefName.Exclude) != 0 {
		t.Errorf("the ruleset covers %v, excluding %v; want refs/heads/epic/** only", include, ruleset.Conditions.RefName.Exclude)
	}
	if len(ruleset.Rules) != 1 || ruleset.Rules[0].Type != "required_status_checks" {
		t.Fatalf("want exactly one rule, required_status_checks, got %+v", ruleset.Rules)
	}
	rule := ruleset.Rules[0].Parameters
	// Not strict: a PR need not be up to date with the epic. Not enforced on
	// create: `wt map go` creates the epic from `dev`.
	if rule.Strict || !rule.OnCreate {
		t.Errorf("strict = %v, enforced on create = %v; want neither", rule.Strict, !rule.OnCreate)
	}
	want := []string{"Lint", "Frontend Lint", "Build (macos-latest, go.mod)", "Unit Tests (macos-latest, go.mod)", "Unit Tests (ubuntu-latest, go.mod)"}
	var got []string
	for _, check := range rule.Checks {
		got = append(got, check.Context)
		// GitHub Actions' app, so only CI can report the check.
		if check.IntegrationID != 15368 {
			t.Errorf("check %q comes from integration %d, want GitHub Actions (15368)", check.Context, check.IntegrationID)
		}
	}
	if !slices.Equal(got, want) {
		t.Errorf("the ruleset requires %v, want %v", got, want)
	}

	ci, err := os.ReadFile(filepath.Join(root, ".github", "workflows", "ci.yml")) // #nosec G304 -- fixed repository test path
	if err != nil {
		t.Fatal(err)
	}
	for _, job := range []string{"name: Lint\n", "name: Frontend Lint\n", "name: Build (macos-latest, go.mod)\n", "name: Unit Tests\n"} {
		if !strings.Contains(string(ci), "    "+job) {
			t.Errorf("CI has no job %q, so the ruleset would wait for a check that never reports", strings.TrimSpace(job))
		}
	}

	docs, err := os.ReadFile(filepath.Join(root, "docs", "devtools.md")) // #nosec G304 -- fixed repository test path
	if err != nil {
		t.Fatal(err)
	}
	flat := strings.Join(strings.Fields(string(docs)), " ")
	for _, required := range []string{
		"The ruleset is a person's to import, from `docs/epic-ruleset.json`",
		"requires the five checks `dev` requires: `Lint`, `Frontend Lint`, `Build (macos-latest, go.mod)`, `Unit Tests (macos-latest, go.mod)` and `Unit Tests (ubuntu-latest, go.mod)`.",
		"The tool arms on any one required check, so a ruleset made by hand must require all five.",
	} {
		if !strings.Contains(flat, required) {
			t.Errorf("docs/devtools.md is missing %q", required)
		}
	}
}
