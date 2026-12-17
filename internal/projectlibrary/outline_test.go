package projectlibrary

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/toolapi"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// outlineDoc is a listed library with n candidates in groups of ten.
func outlineDoc(n int) Document {
	doc := Document{Roots: []Root{{ID: "root", Path: "/private/secret/Collection", Revision: 1, FileIdentity: "x", ApprovedAt: time.Now()}}}
	for i := range n {
		doc.Entries = append(doc.Entries, Entry{ID: fmt.Sprintf("e%d", i), Observations: []Observation{{RootID: "root",
			RelativeFolder: fmt.Sprintf("Work/Group %03d/Item %03d", i/10, i), FileIdentity: fmt.Sprintf("f%d", i),
			Availability: "available", Alternates: []string{"secret-file.rpp"},
			FileModifiedAt: time.Date(2026, 11, 1+i%28, 12, 0, 0, 0, time.UTC)}}})
	}
	return doc
}

func TestOutlineHasOneSizeAndShapeAtAnyLibrarySize(t *testing.T) {
	t.Parallel()
	for _, n := range []int{6, 60, 500, 5000} {
		doc := outlineDoc(n)
		outline := doc.outline(nil)
		encoded, err := json.Marshal(outline)
		if err != nil || len(encoded) > maxOutlineBytes || len(outline.Nodes) > maxOutlineNodes {
			t.Fatalf("%d candidates: %d bytes, %d nodes, %v", n, len(encoded), len(outline.Nodes), err)
		}
		if outline.Nodes[0].Name != "Collection" || outline.Nodes[0].Candidates != n || outline.Nodes[0].Parent != "" {
			t.Fatalf("%d candidates: top node %+v", n, outline.Nodes[0])
		}
		text := string(encoded)
		for _, leak := range []string{"/private", "secret", ".rpp", "Work/"} {
			if strings.Contains(text, leak) {
				t.Fatalf("%d candidates: the outline holds %q", n, leak)
			}
		}
		if n > 12*10 && !outline.Truncated {
			t.Fatalf("%d candidates: a cut outline does not say so", n)
		}
		// Every folder can still be reached, one branch at a time.
		seen := map[string]bool{}
		var open func(id string)
		open = func(id string) {
			for page := 0; ; page++ {
				branch, err := doc.openBranch(nil, id, page)
				if err != nil {
					t.Fatal(err)
				}
				for _, node := range branch.Nodes[1:] {
					if !seen[node.ID] {
						seen[node.ID] = true
						if node.Subfolders > 0 {
							open(node.ID)
						}
					}
				}
				if branch.NextPage == 0 {
					return
				}
			}
		}
		open(outline.Nodes[0].ID)
		if want := n + (n+9)/10 + 1; n <= 500 && len(seen) != want {
			t.Fatalf("%d candidates: reached %d folders of %d", n, len(seen), want)
		}
	}
}

func TestOutlineCountsLevelsRulingsAndWhatIsUnruled(t *testing.T) {
	doc := outlineDoc(30)
	doc.Entries = append(doc.Entries, Entry{ID: "loose", Observations: []Observation{{RootID: "root", RelativeFolder: "Loose",
		FileIdentity: "l", Availability: "ambiguous"}}}, Entry{ID: "gone", Observations: []Observation{{RootID: "root",
		RelativeFolder: "Gone", FileIdentity: "g", Availability: "unavailable"}}})
	at := time.Now()
	doc.Readings = []FolderReading{{SchemaVersion: 1, RootID: "root", Revision: 1,
		Rulings: []Ruling{{Branch: "Work/Group 001", Verdict: VerdictLeftOut, Reason: ReasonOther, ConfirmedAt: at}},
		Pins:    []ReadingPin{{Branch: "Loose", Kind: pinDeclined, At: at}}}}
	byName := map[string]OutlineNode{}
	for _, node := range doc.outline(nil).Nodes {
		byName[node.Name] = node
	}
	work := byName["Work"]
	if work.Candidates != 30 || work.Subfolders != 3 || work.Unruled != 20 || work.NewestSaved != "2026-11-28" ||
		len(work.Levels) != 1 || work.Levels[0] != (OutlineLevel{Level: 1, Folders: 3, Candidates: 30}) {
		t.Fatalf("Work = %+v", work)
	}
	if top := byName["Collection"]; len(top.Levels) != 2 || top.Levels[0] != (OutlineLevel{Level: 1, Folders: 1, Candidates: 30}) ||
		top.Levels[1] != (OutlineLevel{Level: 2, Folders: 3, Candidates: 30}) || top.Candidates != 31 {
		t.Fatalf("top = %+v", top)
	}
	if group := byName["Group 001"]; group.Ruling != VerdictLeftOut || group.Unruled != 0 || len(group.Levels) != 0 {
		t.Fatalf("Group 001 = %+v", group)
	}
	if loose := byName["Loose"]; !loose.Candidate || !loose.OwnerDecided || loose.Unruled != 0 {
		t.Fatalf("Loose = %+v", loose)
	}
	if _, listed := byName["Gone"]; listed {
		t.Fatal("a folder that is no longer found is in the outline")
	}
	// A disconnected fed folder is not outlined, and its IDs no longer resolve.
	id := branchID("root", "Work")
	if _, err := doc.openBranch(map[string]bool{"root": true}, id, 0); !errors.Is(err, ErrUnknownOutlineID) {
		t.Fatalf("inactive folder: %v", err)
	}
	if outline := doc.outline(map[string]bool{"root": true}); len(outline.Nodes) != 0 {
		t.Fatalf("inactive folder: %+v", outline)
	}
}

func TestSuggestedRulingsTakeOnlyWhatTheOutlineGave(t *testing.T) {
	doc := outlineDoc(30)
	second := Root{ID: "second", Path: "/other", Revision: 1, FileIdentity: "y", ApprovedAt: time.Now()}
	doc.Roots = append(doc.Roots, second)
	doc.Entries = append(doc.Entries, Entry{ID: "s", Observations: []Observation{{RootID: "second", RelativeFolder: "Here",
		FileIdentity: "s", Availability: "available"}}})
	work := branchID("root", "Work")
	if rootID, rulings, err := doc.resolveRulings(nil, []RulingInput{{ID: work, Verdict: VerdictKept, GroupLevel: 1}}); err != nil ||
		rootID != "root" || rulings[0].Branch != "Work" || rulings[0].GroupLevel != 1 {
		t.Fatalf("resolve = %q %+v %v", rootID, rulings, err)
	}
	for name, inputs := range map[string][]RulingInput{
		"nothing":           {},
		"a path":            {{ID: "Work/Group 001", Verdict: VerdictLeftOut, Reason: ReasonOther}},
		"an absolute path":  {{ID: "/private/secret", Verdict: VerdictLeftOut, Reason: ReasonOther}},
		"an invented ID":    {{ID: "o_000000000000", Verdict: VerdictLeftOut, Reason: ReasonOther}},
		"a folder not here": {{ID: branchID("root", "Nowhere"), Verdict: VerdictLeftOut, Reason: ReasonOther}},
		"a free reason":     {{ID: work, Verdict: VerdictLeftOut, Reason: "because"}},
		"no reason":         {{ID: work, Verdict: VerdictLeftOut}},
		"a level not shown": {{ID: work, Verdict: VerdictKept, GroupLevel: 2}},
		"a level left out":  {{ID: work, Verdict: VerdictLeftOut, Reason: ReasonOther, GroupLevel: 1}},
		"a long note":       {{ID: work, Verdict: VerdictKept, Note: strings.Repeat("x", 121)}},
		"the same folder":   {{ID: work, Verdict: VerdictKept}, {ID: work, Verdict: VerdictLeftOut, Reason: ReasonOther}},
		"two fed folders":   {{ID: work, Verdict: VerdictKept}, {ID: branchID("second", "Here"), Verdict: VerdictKept}},
		"too many":          make([]RulingInput, maxSuggestedRulings+1),
	} {
		if _, _, err := doc.resolveRulings(nil, inputs); !errors.Is(err, ErrUnknownOutlineID) && !errors.Is(err, ErrSuggestionRefused) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// readingTools is the chat adapter's two tools over the real Store methods.
func readingTools(store *Store) func(ManagerAuthority) []toolapi.Tool {
	return func(authority ManagerAuthority) []toolapi.Tool {
		return []toolapi.Tool{
			runTestTool{"home_library_outline", func(_ context.Context, raw string) (string, error) {
				var in struct {
					ID   string `json:"id"`
					Page int    `json:"page"`
				}
				_ = json.Unmarshal([]byte(raw), &in)
				outline, err := store.OutlineForManager(authority, in.ID, in.Page)
				encoded, _ := json.Marshal(outline)
				return string(encoded), err
			}},
			runTestTool{"home_library_suggest_reading", func(_ context.Context, raw string) (string, error) {
				var in struct {
					Rulings []RulingInput `json:"rulings"`
				}
				_ = json.Unmarshal([]byte(raw), &in)
				saved, err := store.SuggestReading(authority, in.Rulings, "model-key")
				encoded, _ := json.Marshal(map[string]any{"suggestion_id": saved.ID})
				return string(encoded), err
			}},
			runTestTool{"home_library_search", func(context.Context, string) (string, error) { return "{}", nil }},
		}
	}
}

func readingRunFixture(t *testing.T) *runFixture {
	t.Helper()
	f := newRunFixture(t)
	f.runner.settle = 0
	f.runner.host.Tools = readingTools(f.library)
	f.runner.host.Guidance = func(context.Context, ManagerAuthority) string { return "Leave out what looks like a template." }
	return f
}

func TestTheTurnAfterAScanGetsACountTheToolsAndThePackagesGuidance(t *testing.T) {
	f := readingRunFixture(t)
	var suggested string
	f.chat.steps = []func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error){
		callTools(toolCall("1", "home_library_outline", map[string]any{})),
		func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
			var outline Outline
			if err := json.Unmarshal([]byte(request.Messages[len(request.Messages)-1].Content), &outline); err != nil || len(outline.Nodes) < 2 {
				t.Fatalf("outline to the model: %v %s", err, request.Messages[len(request.Messages)-1].Content)
			}
			suggested = outline.Nodes[1].ID
			return callTools(toolCall("2", "home_library_suggest_reading", map[string]any{"rulings": []RulingInput{
				{ID: suggested, Verdict: VerdictLeftOut, Reason: ReasonTemplate}}}),
				toolCall("3", "home_library_suggest_reading", map[string]any{"rulings": []RulingInput{
					{ID: outline.Nodes[0].ID, Verdict: VerdictLeftOut, Reason: ReasonOther}}}))(ctx, request)
		},
	}
	run, err := f.runner.Run(context.Background(), f.scope.HomeID, f.scanID)
	if err != nil || run.Status != runFinished || run.Reason != "" || run.Proposals != 0 || run.Tokens != 200 {
		t.Fatalf("run = %+v %v", run, err)
	}
	// Two model calls, and no third: a saved reading is this turn's suggestion.
	if f.chat.calls() != 2 {
		t.Fatalf("model calls = %d", f.chat.calls())
	}
	request := f.chat.requests[0]
	if !strings.Contains(request.SystemPrompt, "Leave out what looks like a template.") ||
		!strings.Contains(request.Messages[0].Content, "4 listed candidates in the fed folder that was just scanned have no ruling yet") {
		t.Fatalf("prompt: %s\n%s", request.SystemPrompt, request.Messages[0].Content)
	}
	for _, tool := range request.Tools {
		if !managerReadingTools[tool.Name] {
			t.Fatalf("the reading phase carries %q", tool.Name)
		}
	}
	late := ManagerAuthority{HomeID: f.scope.HomeID, AgentInstanceID: "local-manager", AgentName: "Manager",
		Run: ManagerRunContext{ScanID: f.scanID, Model: "test-model"}}
	if _, err := f.library.SuggestReading(late, []RulingInput{{ID: branchID(f.doc(t).Digest.RootID, ""), Verdict: VerdictKept}}, "again"); err == nil {
		t.Fatal("one turn saved two suggestions")
	}
	doc := f.doc(t)
	reading := doc.reading(doc.Digest.RootID)
	if reading == nil || reading.Suggestion == nil || reading.Suggestion.ScanID != f.scanID ||
		reading.Suggestion.AgentName != "Manager" || len(reading.Rulings) != 0 || len(doc.KeptEntries()) != len(doc.Entries) {
		t.Fatalf("reading = %+v", reading)
	}
	// The suggestion still matches, so the next scan does not ask again.
	next := scanRoot(t, f.roots, f.scope, doc.Digest.RootID, "second-scan").ID
	calls := f.chat.calls()
	if _, err := f.runner.Run(context.Background(), f.scope.HomeID, next); err != nil {
		t.Fatal(err)
	}
	if again := f.chat.requests[calls]; strings.Contains(again.Messages[0].Content, "no ruling yet") {
		t.Fatal("asked again while a matching suggestion waits")
	}
}

// A Home that reads details still gets its brief: after the reading, in a
// conversation without the reading's tools or the package's guidance, under the
// caps both phases share.
func TestABriefTurnReadsFirstThenWritesItsBriefUnderSharedCaps(t *testing.T) {
	start := func(steps ...func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error)) (*runFixture, ProposalRun) {
		f := newBriefFixture(t)
		f.runner.settle = 0
		brief := f.runner.host.Tools
		f.runner.host.Tools = func(authority ManagerAuthority) []toolapi.Tool {
			return append(brief(authority), readingTools(f.library)(authority)[:2]...)
		}
		f.runner.host.Guidance = func(context.Context, ManagerAuthority) string { return "Leave out what looks like a template." }
		f.chat.steps = steps
		run, err := f.runner.Run(context.Background(), f.scope.HomeID, f.scanID)
		if err != nil {
			t.Fatal(err)
		}
		return f, run
	}
	suggest := func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
		var outline Outline
		if err := json.Unmarshal([]byte(request.Messages[len(request.Messages)-1].Content), &outline); err != nil {
			t.Fatal(err)
		}
		return callTools(toolCall("2", "home_library_suggest_reading", map[string]any{"rulings": []RulingInput{
			{ID: outline.Nodes[0].ID, Verdict: VerdictKept}}}))(ctx, request)
	}
	saveBrief := callTools(toolCall("3", "home_library_save_brief", map[string]any{"text": goodBrief}))
	f, run := start(callTools(toolCall("1", "home_library_outline", map[string]any{})), suggest, saveBrief)
	doc := f.doc(t)
	if run.Status != runFinished || run.Reason != "" || run.Mode != RunModeBrief || run.Tokens != 300 ||
		doc.CollectionBrief == nil || doc.reading(doc.Digest.RootID).Suggestion == nil || f.forbidden.Load() {
		t.Fatalf("run = %+v, brief %+v", run, doc.CollectionBrief)
	}
	second := f.chat.requests[2]
	if strings.Contains(second.SystemPrompt, "template") || len(second.Messages) != 1 {
		t.Fatalf("the brief carries the reading: %s", second.SystemPrompt)
	}
	for _, tool := range second.Tools {
		if managerReadingTools[tool.Name] {
			t.Fatalf("the brief phase carries %q", tool.Name)
		}
	}
	// The reading may use half of the turn's calls; the brief still has its own.
	outline := callTools(toolCall("1", "home_library_outline", map[string]any{}))
	f, run = start(outline, outline, outline, saveBrief)
	if f.doc(t).CollectionBrief == nil || run.Status != runFinished || f.chat.calls() != managerReadingMaxSteps+1 {
		t.Fatalf("after three outlines: %+v, %d calls", run, f.chat.calls())
	}
	// No suggestion is fine, and leaves the rest of the turn alone.
	f, run = start(func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
		return &llm.ChatResponse{Content: "Nothing is clear."}, nil
	}, saveBrief)
	if doc := f.doc(t); doc.CollectionBrief == nil || doc.reading(doc.Digest.RootID) != nil || run.Status != runFinished {
		t.Fatalf("no suggestion: %+v", run)
	}
	// Tokens are one budget: a reading that spent it leaves none for the brief.
	f, run = start(func(ctx context.Context, request llm.ChatRequest) (*llm.ChatResponse, error) {
		response, err := callTools(toolCall("1", "home_library_outline", map[string]any{}))(ctx, request)
		response.Usage.TotalTokens = DefaultManagerTokenBudget + 1
		return response, err
	}, saveBrief)
	if f.doc(t).CollectionBrief != nil || run.Reason != "token_limit" || f.chat.calls() != 1 {
		t.Fatalf("over budget: %+v, %d calls", run, f.chat.calls())
	}
}

func TestWithoutGuidanceUncoveredCandidatesOrAModelThereIsNoReadingInTheTurn(t *testing.T) {
	offered := func(f *runFixture) bool {
		for _, tool := range f.chat.requests[0].Tools {
			if managerReadingTools[tool.Name] {
				return true
			}
		}
		return strings.Contains(f.chat.requests[0].Messages[0].Content, "no ruling yet")
	}
	f := readingRunFixture(t)
	f.runner.host.Guidance = func(context.Context, ManagerAuthority) string { return " " }
	if _, err := f.runner.Run(context.Background(), f.scope.HomeID, f.scanID); err != nil || offered(f) {
		t.Fatalf("offered without the package's guidance: %v", err)
	}
	f = readingRunFixture(t)
	f.noSheet = true
	if _, err := f.runner.Run(context.Background(), f.scope.HomeID, f.scanID); err != nil || offered(f) {
		t.Fatalf("offered in a Home with no sheet: %v", err)
	}
	f = readingRunFixture(t)
	doc := f.doc(t)
	saved, _, err := f.library.saveReadingSuggestion(f.scope, doc.Digest.RootID, suggestionAuthor{instanceID: "i", name: "Manager"},
		[]SuggestedRuling{{Branch: "", Verdict: VerdictKept}}, "all", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := f.library.ConfirmReading(f.scope, doc.Digest.RootID, saved.ID, []string{branchID(doc.Digest.RootID, "")}, "c"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.runner.Run(context.Background(), f.scope.HomeID, f.scanID); err != nil || offered(f) {
		t.Fatalf("offered with every candidate ruled: %v", err)
	}
	// Another scan of the same batch is running: its own turn decides.
	f = readingRunFixture(t)
	f.runner.settle = 20 * time.Millisecond
	f.runner.host.Guidance = func(context.Context, ManagerAuthority) string {
		t.Error("a half-listed library was offered")
		return "x"
	}
	if err := f.file.Update(f.scope.HomeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		var doc Document
		if err := json.Unmarshal(state.ProjectLibrary, &doc); err != nil {
			return err
		}
		running := doc.Scans[len(doc.Scans)-1]
		running.ID, running.Status, running.FinishedAt, running.ResultDigest = "next", "running", nil, ""
		running.KnownScopes = nil
		doc.Scans = append(doc.Scans, running)
		encoded, err := json.Marshal(doc)
		if err != nil {
			return err
		}
		state.ProjectLibrary = encoded
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.runner.Run(context.Background(), f.scope.HomeID, f.scanID); err != nil || offered(f) {
		t.Fatalf("offered during a batch of scans: %v", err)
	}
	f = readingRunFixture(t)
	f.runner.host.Model = func(context.Context, string, string) (ManagerChat, string, error) { return nil, "", ErrNoManagerModel }
	run, err := f.runner.Run(context.Background(), f.scope.HomeID, f.scanID)
	if err != nil || run.Reason != "no_model" {
		t.Fatalf("no model: %+v %v", run, err)
	}
	if doc := f.doc(t); len(doc.Readings) != 0 || len(doc.KeptEntries()) != len(doc.Entries) {
		t.Fatal("with no model, something other than every candidate is kept")
	}
}

func TestOnlyTheBoundManagerReadsTheOutlineOrSuggests(t *testing.T) {
	f := readingRunFixture(t)
	bound := ManagerAuthority{HomeID: f.scope.HomeID, AgentInstanceID: "local-manager", AgentName: "Manager"}
	outline, err := f.library.OutlineForManager(bound, "", 0)
	if err != nil || len(outline.Nodes) == 0 {
		t.Fatalf("bound manager: %v", err)
	}
	input := []RulingInput{{ID: outline.Nodes[0].ID, Verdict: VerdictKept}}
	for name, authority := range map[string]ManagerAuthority{
		"another instance": {HomeID: f.scope.HomeID, AgentInstanceID: "other", AgentName: "Manager"},
		"another agent":    {HomeID: f.scope.HomeID, AgentInstanceID: "local-manager", AgentName: "Someone"},
		"no home":          {AgentInstanceID: "local-manager", AgentName: "Manager"},
	} {
		if _, err := f.library.OutlineForManager(authority, "", 0); err == nil {
			t.Errorf("%s read the outline", name)
		}
		if _, err := f.library.SuggestReading(authority, input, "k"); err == nil {
			t.Errorf("%s suggested", name)
		}
	}
	if _, err := f.library.SuggestReading(bound, input, ""); !errors.Is(err, ErrSuggestionRefused) {
		t.Fatalf("no request key: %v", err)
	}
	first, err := f.library.SuggestReading(bound, input, "k")
	if err != nil || first.Replay || first.Rulings != 1 {
		t.Fatalf("suggest = %+v %v", first, err)
	}
	if again, err := f.library.SuggestReading(bound, input, "k"); err != nil || !again.Replay || again.ID != first.ID {
		t.Fatalf("replay = %+v %v", again, err)
	}
	// A Home whose package declares no sheet has neither, and no sheet manager.
	f.noSheet = true
	if _, err := f.library.OutlineForManager(bound, "", 0); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("outline with no sheet: %v", err)
	}
	if _, err := f.library.SuggestReading(bound, input, "k3"); !errors.Is(err, ErrUnavailable) || f.library.SheetManager(bound) {
		t.Fatalf("suggestion with no sheet: %v", err)
	}
	f.noSheet = false
	// After the Manager is unbound, neither works, and a finished turn files nothing.
	late := bound
	late.Run = ManagerRunContext{ScanID: f.scanID, Model: "m"}
	if _, err := f.library.SuggestReading(late, input, ""); err == nil {
		t.Fatal("a turn with no started receipt saved a suggestion")
	}
	if err := f.file.Update(f.scope.HomeID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.HomeBindings = workspace.AssistantRoleBindingSet{StateRevision: state.HomeBindings.StateRevision + 1}
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.library.SuggestReading(bound, input, "k2"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("unbound manager suggested: %v", err)
	}
}

// The reading code is generic: it names no application, no file extension, no
// sheet column and no noun for a project (requirement 49).
func TestReadingCodeNamesNoApplicationFormatColumnOrProjectNoun(t *testing.T) {
	forbidden := []string{"reaper", ".rpp", "ableton", "logic pro", "tempo", "bpm", "track", "marker", "region",
		"length_seconds", "song", "album", "music"}
	for _, pattern := range []string{"reading.go", "reading_write.go", "reading_turn.go", "reading_review.go", "reading_pairs.go", "outline.go",
		"../chathttp/workspace_library_reading_tools.go", "../sessionhttp/assistant_library_reading.go"} {
		files, err := filepath.Glob(pattern)
		if err != nil || len(files) != 1 {
			t.Fatalf("%s matches %d files: %v", pattern, len(files), err)
		}
		source, err := os.ReadFile(files[0]) // #nosec G304 -- package sources
		if err != nil {
			t.Fatal(err)
		}
		lower := strings.ToLower(string(source))
		for _, word := range forbidden {
			if strings.Contains(lower, word) {
				t.Errorf("%s names %q", files[0], word)
			}
		}
	}
}
