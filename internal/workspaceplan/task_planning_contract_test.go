package workspaceplan

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// These are documentation contract checks, not proof of an agent's runtime
// behavior. Keep the protocol canonical without making the app load the skill.
//
// The protocol is SKILL.md and the reference files beside it. A rule may move
// between them, so most checks read them all as one text.
func taskPlanningProtocol(t *testing.T) string {
	t.Helper()
	files := []string{planningSkillFile(t, "SKILL.md")}
	for _, name := range planningReferences(t) {
		files = append(files, planningSkillFile(t, filepath.Join("references", name)))
	}
	return strings.Join(files, "\n")
}

func planningSkillDir(t *testing.T) string {
	t.Helper()
	root, err := repositoryRoot()
	if err != nil {
		t.Fatal(err)
	}
	return filepath.Join(root, ".agents", "skills", "task-planning")
}

func planningSkillFile(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(planningSkillDir(t), name)) // #nosec G304 -- fixed repository test path
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func planningReferences(t *testing.T) []string {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join(planningSkillDir(t), "references"))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

// An agent opens a reference file only because SKILL.md sends it there. So each
// file has one row in the table of who reads what, each section that row names
// is a heading of that file and of no other reference, and each heading a
// companion's prompt names leads on to the file that holds the rules.
func TestPlanningSkillSendsAReaderToEveryReferenceFile(t *testing.T) {
	skill := planningSkillFile(t, "SKILL.md")
	_, table, ok := strings.Cut(skill, "\n## Which files to read\n")
	if !ok {
		t.Fatal("the planning skill no longer says which files to read")
	}
	table, _, _ = strings.Cut(table, "\n## ")

	row := regexp.MustCompile(`(?m)^\| [^|]+ \| \[([a-z-]+\.md)\]\(references/([a-z-]+\.md)\) \| ([^|]+) \|$`)
	italic := regexp.MustCompile(`_([^_]+)_`)
	sections := map[string][]string{}
	for _, match := range row.FindAllStringSubmatch(table, -1) {
		name := match[2]
		if match[1] != name || sections[name] != nil {
			t.Errorf("want one row for references/%s, under its own name: %q", name, match[0])
		}
		for _, section := range italic.FindAllStringSubmatch(match[3], -1) {
			sections[name] = append(sections[name], section[1])
		}
	}
	if rows := strings.Count(table, "\n| ") - 2; rows != len(sections) {
		t.Errorf("the table has %d rows and names %d files; each row names one file", rows, len(sections))
	}

	references := planningReferences(t)
	for _, name := range references {
		if len(sections[name]) == 0 {
			t.Errorf("no row of the table sends a reader to the sections of references/%s", name)
		}
	}
	for name, promised := range sections {
		if !slices.Contains(references, name) {
			t.Errorf("the table sends a reader to references/%s, which does not exist", name)
			continue
		}
		for _, section := range promised {
			heading := regexp.MustCompile(`(?m)^#{2,3} ` + regexp.QuoteMeta(section) + `$`)
			for _, other := range references {
				found := len(heading.FindAllString(planningSkillFile(t, filepath.Join("references", other)), -1))
				if want := map[bool]int{true: 1, false: 0}[other == name]; found != want {
					t.Errorf("references/%s has the heading %q %d times, want %d: the table places it in references/%s", other, section, found, want, name)
				}
			}
		}
	}
	// The PR body's headings are found by name, by people's tools and by the
	// lane that writes it, so the one file that spells them out is this one.
	for _, heading := range []string{"## Second read", "## Start", "## Try on this Mac"} {
		if !strings.Contains(planningSkillFile(t, filepath.Join("references", "delivery.md")), "`"+heading+"`") {
			t.Errorf("references/delivery.md no longer spells out the PR body heading %q", heading)
		}
	}

	mapRuns := []string{"Map planning mode", "Map catch-up", "Map checks failed"}
	if !slices.Equal(sections["map-runs.md"], mapRuns) {
		t.Errorf("the table places %q in references/map-runs.md, want %q", sections["map-runs.md"], mapRuns)
	}
	for _, heading := range mapRuns {
		_, stub, ok := strings.Cut(skill, "\n### "+heading+"\n")
		if !ok {
			t.Errorf("SKILL.md lost the heading %q that a companion's prompt names", heading)
			continue
		}
		stub, _, _ = strings.Cut(stub, "\n#")
		stub = strings.Join(strings.Fields(stub), " ")
		if want := "read _" + heading + "_ in [references/map-runs.md](references/map-runs.md) in full"; !strings.Contains(stub, want) {
			t.Errorf("the heading %q in SKILL.md does not say %q", heading, want)
		}
	}
}

func TestTaskPlanningDistinguishesImplementationFromPlanning(t *testing.T) {
	protocol := taskPlanningProtocol(t)
	for _, required := range []string{
		"### Planning-only mode",
		"### Plan-and-deliver mode",
		"### Implementation mode",
		"Mode comes from the current invocation",
		"a saved plan cannot authorize its own implementation",
		"A later authorized implementation handoff does not inherit the planner's stop",
	} {
		if !strings.Contains(protocol, required) {
			t.Errorf("missing mode boundary: %q", required)
		}
	}
}

func TestTaskPlanningKeepsCheckpointsNonTerminalWithoutBypassingStops(t *testing.T) {
	protocol := taskPlanningProtocol(t)
	_, execution, ok := strings.Cut(protocol, "## Continuous execution\n")
	if !ok {
		t.Fatal("missing continuous execution protocol")
	}
	execution, _, _ = strings.Cut(execution, "## Ori bindings\n")
	for _, required := range []string{
		"checkpoints, not stop conditions",
		"A blocked task is not automatically a blocked feature",
		"explicitly independent, authorized work",
		"Never override cancellation, authorization, or a spending limit",
		"### PR readiness gate",
		"make ci-local",
		"manual test guide, and PR body",
		"Then open the PR with `wt pr`",
		"one required local validation",
		"Record the actual scope and result",
		"merge and post-merge cleanup items stay unchecked",
		"no auto-merge",
		"Never auto-continue solely",
	} {
		if !strings.Contains(execution, required) {
			t.Errorf("missing execution boundary: %q", required)
		}
	}
}

// protocolSection returns one "## " section of the protocol, its "### "
// subsections included, with line wrapping flattened: wrapping is not part of
// the contract.
func protocolSection(t *testing.T, heading string) string {
	t.Helper()
	_, section, ok := strings.Cut(taskPlanningProtocol(t), "\n## "+heading+"\n")
	if !ok {
		t.Fatalf("missing protocol section: %s", heading)
	}
	section, _, _ = strings.Cut(section, "\n## ")
	return strings.Join(strings.Fields(section), " ")
}

// Every PR a builder opens is read once, before `wt pr`, by a reader with a
// fresh context. The read stays independent of the builder's account of the
// work, is never claimed when it did not run, and adds neither a third pause
// nor a second full gate.
func TestTaskPlanningSecondReadPrecedesEveryPR(t *testing.T) {
	section := protocolSection(t, "Second read")
	for _, required := range []string{
		"fresh context",
		"diff against its merge base",
		"the task list file itself",
		"the findings log, the test guide and PR body drafts, the evidence folder and commit messages",
		"findings only",
		"`0 findings`",
		"`Real files:`",
		"whether it can be undone",
		"The reader edits nothing",
		"with a test where a test can show it",
		"list it as open with the reason",
		"zero is reported as zero",
		"The full gate still runs once, inside `wt pr`",
		"adds no pause and no extra full gate",
		"the same rule holds for Claude, Codex and Pi",
		"a fork inherits the conversation and is not fresh",
		"separate fresh pass",
		"not a second read",
		"NOT RUN",
		"never present the PR as read",
		// Anything committed after the read ships unread unless it says so.
		"after the acceptance demo and the permission sweep",
		"is named in `## Second read` as unread",
		// Saved memory is the one account the harness itself still passes on.
		"write nothing about the branch's work there before the read",
		// A limit stops the builder; it is not a reason to open the PR unread.
		"the early stop under _Continuous execution_, so stop before `wt pr`",
		"Never start the reader some other way to get past a limit",
	} {
		if !strings.Contains(section, required) {
			t.Errorf("second read is missing %q", required)
		}
	}

	// Part 2 holds the template, whose own "## " lines would end a section
	// cut early, so the standing step is found in the whole protocol.
	flat := strings.Join(strings.Fields(taskPlanningProtocol(t)), " ")
	if !strings.Contains(flat, "**The delivery group:** the acceptance demo and complete user journeys; the permission sweep; the _Second read_ of the committed branch") {
		t.Error("the delivery group's standing steps lost the second read")
	}
	lanes := protocolSection(t, "Execution topology and delegation")
	for _, required := range []string{"**Second read:**", "never run inline"} {
		if !strings.Contains(lanes, required) {
			t.Errorf("standard lanes are missing %q", required)
		}
	}

	execution := protocolSection(t, "Continuous execution")
	if !strings.Contains(execution, "There are exactly two planned pauses") {
		t.Error("continuous execution no longer limits the planned pauses to two")
	}
	read := strings.Index(execution, "The second read ran on the committed branch")
	open := strings.Index(execution, "Then open the PR with `wt pr`")
	if read < 0 || open < 0 || read > open {
		t.Error("the PR readiness gate does not require the second read before `wt pr`")
	}
	if !strings.Contains(execution, "A NOT RUN read is unresolved") {
		t.Error("the PR readiness gate could count a NOT RUN second read as a read")
	}
	if !strings.Contains(execution, "Any later commit other than its fixes is named as unread") {
		t.Error("the PR readiness gate lets commits made after the second read pass as read")
	}
}

// A person checks a PR by clicking through the running branch on their own
// Mac. The PR body's three headings are spelled exactly because tools find
// them by name, and the user-level task-scribe takes the shape of the PR body
// and the test guide from the passage that names both, so the file names and
// both phrases stay in one section.
func TestTaskPlanningPRBodyCarriesWhatAPersonChecksOnTheirMac(t *testing.T) {
	section := protocolSection(t, "PR body and manual test guide")
	previous := -1
	// The numbered list defines the body; the headings appear again in prose.
	for _, heading := range []string{"1. `## Second read`:", "2. `## Start`:", "3. `## Try on this Mac`:"} {
		index := strings.Index(section, heading)
		if index < 0 || index <= previous {
			t.Errorf("missing or out-of-order PR body heading: %s", heading)
		}
		previous = index
	}
	for _, required := range []string{
		"PR body",
		"manual test guide",
		"`tasks/pr-body-<feature>.md`",
		"`tasks/test-guide-<feature>.md`",
		"keeps its name and place",
		"word for word as in the PR body",
		"exactly `Empty` or `On Boarded`",
		"`Empty` is the branch's default start",
		"onboarding done, assistant hired, default model set and HQ built",
		"always for a change to onboarding or hiring itself",
		"says how to reach the step it changed",
		"`CLAUDE.md` says how to start a branch",
		"four or five numbered steps",
		"most important first",
		"never fixture names",
		"an awkward case",
		"cannot be reached by hand",
		"never in the Try list",
	} {
		if !strings.Contains(section, required) {
			t.Errorf("PR body and manual test guide are missing %q", required)
		}
	}
	// The six-part guide is replaced, not kept beside the new shape.
	if strings.Contains(section, "Explicitly out-of-scope behavior") {
		t.Error("the manual test guide still carries its old six-part structure")
	}
	// On Boarded is a named start; the switch that makes it belongs to the
	// branch-server guidance in CLAUDE.md, so the protocol never names one.
	if strings.Contains(taskPlanningProtocol(t), "ORI_BRANCH") {
		t.Error("the protocol names a branch-server switch; point at CLAUDE.md instead")
	}

	execution := protocolSection(t, "Continuous execution")
	for _, required := range []string{
		"the body's three sections filled in",
		"--body-file tasks/pr-body-<feature>.md",
		// Replacing the filled body must not lose the Issues `wt done` closes.
		"Carry over every `Closes #N`, `Fixes #N` or `Resolves #N` line",
	} {
		if !strings.Contains(execution, required) {
			t.Errorf("the PR readiness gate is missing %q", required)
		}
	}
}

func TestTaskPlanningScopesValidationWithoutDeferringRiskChecks(t *testing.T) {
	protocol := taskPlanningProtocol(t)
	for _, tc := range []struct {
		heading  string
		required []string
	}{
		{
			heading: "Validation cadence",
			required: []string{
				"Write focused tests alongside behavior changes",
				"not mechanically after every edit or step",
				"Check risky foundations before dependent work",
				"one validation checkpoint",
				"full required `make ci-local` gate",
				"`wt pr`'s mandatory pre-push checks",
				"Scoped checks never replace the final gate",
			},
		},
		{
			heading: "Demo checkpoints",
			required: []string{
				"not the entire feature again",
				"complete user journeys and browser/layout/theme matrix for delivery",
				"fixture evidence does not prove live behavior",
			},
		},
	} {
		t.Run(tc.heading, func(t *testing.T) {
			_, section, ok := strings.Cut(protocol, "## "+tc.heading+"\n")
			if !ok {
				t.Fatalf("missing protocol section: %s", tc.heading)
			}
			section, _, _ = strings.Cut(section, "\n## ")
			section = strings.Join(strings.Fields(section), " ")
			for _, required := range tc.required {
				if !strings.Contains(section, required) {
					t.Errorf("missing validation boundary: %q", required)
				}
			}
		})
	}
}

func TestTaskPlanningKeepsRelatedWorkWithOneBuilder(t *testing.T) {
	list := protocolSection(t, "Part 2: Task list")
	if !strings.Contains(list, "Keep the whole journey in one task list with one acceptance demo.") {
		t.Error("the task list should group related capabilities before choosing models")
	}
	owners := protocolSection(t, "Execution topology and delegation")
	if !strings.Contains(owners, "Keep the same builder through implementation, integration and delivery.") {
		t.Error("a milestone must not require another builder")
	}
	log := protocolSection(t, "Findings log")
	for _, field := range []string{
		"implementation start time in UTC",
		"At PR opening append the UTC time",
		"human interventions",
		"second-read findings before fixes (`NOT RUN` if unavailable)",
	} {
		if !strings.Contains(log, field) {
			t.Errorf("missing delivery observation in the findings log: %q", field)
		}
	}
}

// taskListTemplate returns the first fenced markdown block: the default task
// list shape a planner copies.
func taskListTemplate(t *testing.T) string {
	t.Helper()
	_, template, ok := strings.Cut(planningSkillFile(t, filepath.Join("references", "task-list.md")), "```markdown\n")
	if !ok {
		t.Fatal("missing task list template")
	}
	template, _, ok = strings.Cut(template, "\n```")
	if !ok {
		t.Fatal("unterminated task list template")
	}
	return template
}

// The default task list states outcomes, not steps. Devtools progress and
// handoff previews read top-level checkbox lines, so groups stay checkboxes;
// sub-tasks and the standing validation, demo, and commit steps stay out.
func TestTaskPlanningDefaultTemplateStatesOutcomesNotSteps(t *testing.T) {
	template := taskListTemplate(t)
	for _, required := range []string{
		"## Tasks",
		"- [ ] 1.0 ",
		"Boundaries:",
		"## Acceptance demo",
		"## Dependencies and ownership",
		"- Companion dependencies: `[required / not required / unresolved]`",
		"- Deep-model hotspots:",
	} {
		if !strings.Contains(template, required) {
			t.Errorf("default task list is missing %q", required)
		}
	}
	for _, line := range strings.Split(template, "\n") {
		if strings.HasPrefix(line, " ") && strings.HasPrefix(strings.TrimSpace(line), "- [") {
			t.Errorf("default task list prescribes a sub-task: %q", line)
		}
	}
	for _, step := range []string{"Validate:", "Demo:", "Commit:", "Permission sweep", "## Relevant Files", "## Execution Topology"} {
		if strings.Contains(template, step) {
			t.Errorf("default task list restates a standing step or dropped section: %q", step)
		}
	}

	protocol := taskPlanningProtocol(t)
	for _, required := range []string{
		"### Standing steps",
		"### When to add sub-tasks",
		"Sub-tasks are the exception",
		"stays valid: follow its items as written",
		"## Findings log",
		"The builder owns the steps, not the scope",
	} {
		if !strings.Contains(protocol, required) {
			t.Errorf("missing lean task list rule: %q", required)
		}
	}
}

// The devtools read specific lines of a task list: the builder's agent and
// model, which `wt start`, a remote Start and the Away dispatcher launch on,
// and each checkbox line, which they classify to decide what an unattended
// agent may continue with. Those parsers live in the companion repository, so
// the wording they depend on is pinned here.
func TestTaskPlanningTemplateKeepsTheLinesDevtoolsRead(t *testing.T) {
	lines := strings.Split(taskListTemplate(t), "\n")

	// Each label starts exactly one line and its value is the backticked rest
	// of that line: a trailing period or prose would become part of the value.
	for _, label := range []string{"Implementation agent: `", "Implementation model: `"} {
		var matches []string
		for _, line := range lines {
			if strings.HasPrefix(line, label) {
				matches = append(matches, line)
			}
		}
		if len(matches) != 1 || !strings.HasSuffix(matches[0], "`") {
			t.Errorf("want exactly one %q line ending in a backtick, got %q", label, matches)
		}
	}

	// A checkbox line with no sub-tasks is the unit the devtools classify. The
	// last agent group must read as opening a PR, and the merge line must hold
	// `open PR →`, or an unattended agent would be told they are safe work. The
	// companion knows a person's merge by that phrase or by "squash-merge", and
	// a PR into `dev` is not squashed.
	var agentGroups []string
	var merge string
	for _, line := range lines {
		switch {
		case strings.HasPrefix(line, "- [ ] ") && strings.Contains(line, "`Model: "):
			agentGroups = append(agentGroups, line)
		case strings.HasPrefix(line, "- [ ] "):
			merge = line
		}
	}
	if len(agentGroups) < 2 {
		t.Fatalf("want at least two agent groups with model chips, got %q", agentGroups)
	}
	if last := agentGroups[len(agentGroups)-1]; !strings.Contains(strings.ToLower(last), "open a pr") {
		t.Errorf("the last agent group's checkbox line does not say it opens a PR: %q", last)
	}
	for _, implementation := range agentGroups[:len(agentGroups)-1] {
		if strings.Contains(strings.ToLower(implementation), "open a pr") {
			t.Errorf("an implementation group's checkbox line reads as opening a PR: %q", implementation)
		}
	}
	if !strings.Contains(merge, "open PR →") {
		t.Errorf("the merge checkbox line lost the wording that marks it a person's step: %q", merge)
	}
	if !strings.Contains(merge, "with a merge commit") || strings.Contains(merge, "squash") {
		t.Errorf("the merge checkbox line does not say that a PR lands on `dev` as a merge commit: %q", merge)
	}

	protocol := taskPlanningProtocol(t)
	for _, required := range []string{
		"### The builder model",
		"`wt start` and a remote Start use that line",
		"strongest chip among the implementation groups, capped at `opus`",
		"## Relevant Files",
	} {
		if !strings.Contains(strings.Join(strings.Fields(protocol), " "), required) {
			t.Errorf("missing builder-model or devtools rule: %q", required)
		}
	}
	// Chips and the launch line use aliases; a versioned name goes stale.
	for _, stale := range []string{"Sonnet 5", "Opus 5", "Haiku 4.5", "Fable 5"} {
		if strings.Contains(protocol, stale) {
			t.Errorf("the protocol names a model version: %q", stale)
		}
	}
}

func TestTaskPlanningTemplateSeparatesOpeningThePRFromTheMerge(t *testing.T) {
	template := taskListTemplate(t)
	// Line wrapping is not part of the contract.
	flat := strings.Join(strings.Fields(template), " ")
	for _, required := range []string{
		".agents/skills/task-planning/SKILL.md",
		"this document defines scope, not permission to start",
	} {
		if !strings.Contains(flat, required) {
			t.Errorf("missing canonical delegation: %q", required)
		}
	}
	// Opening the PR ends the last agent group; the merge and cleanup are a
	// separate group that belongs to a person.
	previous := -1
	for _, checkpoint := range []string{
		"- [ ] 1.0 First vertical outcome",
		"Verify the journey and open a PR",
		"verify the gate, then open the PR with `wt pr`",
		"- [ ] 4.0 Merge: open PR → a person reviews it and merges it to `dev` with a merge commit",
		"`wt done <feature>`",
		"Not an agent step",
	} {
		index := strings.Index(flat, checkpoint)
		if index < 0 || index <= previous {
			t.Fatalf("missing or out-of-order delivery checkpoint: %q", checkpoint)
		}
		previous = index
	}
	for _, stale := range []string{"planning-starter", "this session stops", "planning-only mode"} {
		if strings.Contains(strings.ToLower(template), stale) {
			t.Errorf("reusable task list contains session-specific planning instruction: %q", stale)
		}
	}
}
