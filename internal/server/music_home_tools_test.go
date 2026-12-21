package server

import (
	"context"
	"encoding/json"
	"errors"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/setupjourney"
)

// fakeIntegrationReader is the reviewed integration adapter's read and its
// read-only review, as the install quest sees them.
type fakeIntegrationReader struct {
	read      setupjourney.CanonicalStepRead
	readErr   error
	reviewErr error
	reviewed  []setupjourney.ActionID
}

func (f *fakeIntegrationReader) Read(context.Context, setupjourney.ReadScope) (setupjourney.CanonicalStepRead, error) {
	return f.read, f.readErr
}

func (f *fakeIntegrationReader) Review(_ context.Context, _ setupjourney.ReadScope, action setupjourney.ActionID, _ json.RawMessage) (setupjourney.ActionReviewMaterial, error) {
	f.reviewed = append(f.reviewed, action)
	if f.reviewErr != nil {
		return setupjourney.ActionReviewMaterial{}, f.reviewErr
	}
	shown := *f.read.Integration
	shown.Trust = &plugin.TrustReport{Name: shown.PluginID, Fingerprint: "fp-" + shown.ExpectedVersion, MCPCommands: []string{"tools → bin/tool"}}
	return setupjourney.ActionReviewMaterial{Integration: &shown}, nil
}

// readerOnly has no review: an adapter that cannot disclose its release.
type readerOnly struct {
	read setupjourney.CanonicalStepRead
}

func (r readerOnly) Read(context.Context, setupjourney.ReadScope) (setupjourney.CanonicalStepRead, error) {
	return r.read, nil
}

func musicFacts(shapes ...foldermap.ShapeCount) foldermap.Facts {
	return foldermap.Facts{Shapes: shapes, Portfolio: &foldermap.Portfolio{Shape: folderdigest.ShapeAudio, Count: 8, HomeProviderKey: "music_project_management"}}
}

// The integration comes from the songs the look found, through the host's
// table: the largest song format that a reviewed integration opens. A folder
// of formats none opens gets no step.
func TestSongsIntegrationComesFromWhatTheLookFound(t *testing.T) {
	for _, tc := range []struct {
		name   string
		facts  foldermap.Facts
		key    string
		songs  int
		wantOK bool
	}{
		{"mostly reaper", musicFacts(foldermap.ShapeCount{Shape: folderdigest.ShapeAudio, Format: "reaper", Count: 7},
			foldermap.ShapeCount{Shape: folderdigest.ShapeAudio, Format: "logic", Count: 1}), "ori_reaper", 7, true},
		{"mostly logic", musicFacts(foldermap.ShapeCount{Shape: folderdigest.ShapeAudio, Format: "logic", Count: 5},
			foldermap.ShapeCount{Shape: folderdigest.ShapeAudio, Format: "reaper", Count: 2}), "ori_reaper", 2, true},
		{"logic only", musicFacts(foldermap.ShapeCount{Shape: folderdigest.ShapeAudio, Format: "logic", Count: 4}), "", 0, false},
		{"another shape", musicFacts(foldermap.ShapeCount{Shape: "code", Format: "reaper", Count: 3}), "", 0, false},
		{"nothing found", foldermap.Facts{}, "", 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			entry, songs, ok := songsIntegration(tc.facts)
			if ok != tc.wantOK || entry.Key != tc.key || songs != tc.songs {
				t.Fatalf("songsIntegration = %q %d %v, want %q %d %v", entry.Key, songs, ok, tc.key, tc.songs, tc.wantOK)
			}
		})
	}
}

func reaperProjection(installed string, enabled bool) *setupjourney.IntegrationProjection {
	entry, _ := reviewedintegration.Get("ori_reaper")
	return &setupjourney.IntegrationProjection{Key: entry.Key, PluginID: entry.PluginID, Publisher: entry.PublisherLabel,
		SourceLabel: entry.SourceLabel, SourceURL: entry.SourceRepository, ExpectedVersion: entry.MinimumVersion, MinimumVersion: entry.MinimumVersion,
		ReleaseChecked: true, InstalledVersion: installed, Enabled: enabled, SupportedPlatforms: entry.SupportedPlatforms,
		RequiredHostFeatures: entry.RequiredHostFeatures, StateRevision: "rev-" + installed}
}

// The card reads the install quest's own state, never its journey rows, and
// takes the release a step would put in place from the quest's own review.
func TestBaseToolsReadsTheInstallQuestsOwnState(t *testing.T) {
	facts := musicFacts(foldermap.ShapeCount{Shape: folderdigest.ShapeAudio, Format: "reaper", Count: 7})
	tools := func(reader setupjourney.CanonicalReader) *baseTools {
		return (&musicHomeChoices{b: &ServerBuilder{reviewedIntegrationReader: reader}}).tools(t.Context(), "local", facts, nil)
	}

	ready := tools(&fakeIntegrationReader{read: setupjourney.CanonicalStepRead{Complete: true, Integration: reaperProjection("0.15.0", true)}})
	if !ready.ready() || ready.runs() || ready.disclosure() != nil || ready.Installed != "0.15.0" {
		t.Fatalf("ready tools need no step: %+v", ready)
	}
	if _, ok := ready.step("songs"); ok {
		t.Fatal("ready tools must not be a step")
	}

	for _, tc := range []struct {
		action    setupjourney.ActionID
		installed string
		step      string
		version   string
		title     string
	}{
		{setupjourney.ActionReviewInstall, "", personalassistant.FolderInstallInstall, "0.15.0", "Install Ori REAPER Plugin"},
		{setupjourney.ActionReviewEnable, "0.15.0", personalassistant.FolderInstallEnable, "0.15.0", "Turn on Ori REAPER Plugin"},
		{setupjourney.ActionReviewUpdate, "0.14.2", personalassistant.FolderInstallUpdate, "0.15.0", "Update Ori REAPER Plugin"},
	} {
		reader := &fakeIntegrationReader{read: setupjourney.CanonicalStepRead{AvailableActions: []setupjourney.ActionID{tc.action, setupjourney.ActionManageIntegration},
			Integration: reaperProjection(tc.installed, false)}}
		got := tools(reader)
		if got.Step != tc.step || got.Version != tc.version || got.Fingerprint != "fp-0.15.0" || got.Songs != 7 || !slices.Equal(reader.reviewed, []setupjourney.ActionID{tc.action}) {
			t.Fatalf("%s: tools = %+v, reviewed %v", tc.action, got, reader.reviewed)
		}
		step, ok := got.step("songs")
		if !ok || step.Kind != "tools" || step.Title != tc.title || !strings.Contains(step.Detail, "Lets Ori open the 7 REAPER songs here.") {
			t.Fatalf("%s: step = %+v", tc.action, step)
		}
		shown := got.disclosure()
		if shown == nil || shown.Step != tc.step || shown.Why != "" || !strings.Contains(shown.About, "not an audio plug-in") ||
			!strings.Contains(shown.Scope, "do not install or open the desktop REAPER app") || shown.Trust == nil ||
			!slices.Equal(shown.Platforms, []string{"darwin/arm64"}) || shown.Publisher != "Ori" || shown.SourceURL == "" || shown.MinimumVersion != "0.15.0" {
			t.Fatalf("%s: the card must show what the install review shows: %+v", tc.action, shown)
		}
	}

	// A step whose release cannot be disclosed is never offered.
	for name, reader := range map[string]setupjourney.CanonicalReader{
		"read fails":     &fakeIntegrationReader{readErr: errors.New("offline")},
		"review fails":   &fakeIntegrationReader{read: setupjourney.CanonicalStepRead{AvailableActions: []setupjourney.ActionID{setupjourney.ActionReviewInstall}, Integration: reaperProjection("", false)}, reviewErr: setupjourney.ErrConflict},
		"cannot review":  readerOnly{read: setupjourney.CanonicalStepRead{AvailableActions: []setupjourney.ActionID{setupjourney.ActionReviewInstall}, Integration: reaperProjection("", false)}},
		"not a reviewed": &fakeIntegrationReader{read: setupjourney.CanonicalStepRead{BlockedReason: setupjourney.ReasonIntegrationIdentityMismatch, Integration: reaperProjection("9.9.9", true)}},
	} {
		got := tools(reader)
		if got.runs() || got.Step != toolsUnavailable || got.Why == "" || got.disclosure().Trust != nil || got.disclosure().Why != got.Why {
			t.Fatalf("%s: tools = %+v", name, got)
		}
		if _, ok := got.step("songs"); ok {
			t.Fatalf("%s: no step may run", name)
		}
	}

	// Another platform: no step, and the card says where it runs.
	unsupported := tools(&fakeIntegrationReader{read: setupjourney.CanonicalStepRead{BlockedReason: setupjourney.ReasonIntegrationUnsupported, Integration: reaperProjection("", false)}})
	want := "runs only on Macs with Apple silicon, so set-up does not install it and its assistant is not hired."
	if runtime.GOOS+"/"+runtime.GOARCH == "darwin/arm64" {
		want = "No release of Ori REAPER Plugin runs on this version of Ori, so set-up does not install it"
	}
	if unsupported.runs() || !strings.Contains(unsupported.Why, want) {
		t.Fatalf("unsupported = %+v", unsupported)
	}

	// No song a reviewed integration opens: nothing at all.
	logic := musicFacts(foldermap.ShapeCount{Shape: folderdigest.ShapeAudio, Format: "logic", Count: 8})
	if got := (&musicHomeChoices{b: &ServerBuilder{reviewedIntegrationReader: &fakeIntegrationReader{}}}).tools(t.Context(), "local", logic, nil); got != nil {
		t.Fatalf("a folder of songs no reviewed integration opens has no tools: %+v", got)
	}
}

func reaperAssistant() *baseAssistant {
	return &baseAssistant{RoleID: "reaper-assistant", Label: "REAPER Assistant", AgentRole: "specialist",
		Name: "REAPER Assistant", TeamDigest: strings.Repeat("c", 64)}
}

// The card draws the Base's assistant beside the lead, its hire after the
// tools, and the switch's words; both are marked as what the switch leaves out.
func TestBaseSetupChoiceDrawsTheAssistantBesideTheLead(t *testing.T) {
	p, decl := withSecondRequiredRole(baseSetupIntent())
	p.Tools, p.Assistant = reaperTools(personalassistant.FolderInstallInstall), reaperAssistant()
	got := (&musicHomeChoices{}).setupChoice(p, decl)
	var kinds []string
	for _, step := range got.Plan.Steps {
		kinds = append(kinds, step.Kind)
		if step.Optional != (step.Kind == "assistant") {
			t.Fatalf("only the hire is optional: %+v", step)
		}
	}
	if strings.Join(kinds, " ") != "base lead hire tools assistant songs" {
		t.Fatalf("steps = %v", kinds)
	}
	hire := got.Plan.Steps[4]
	if hire.Title != "Hire REAPER Assistant" || hire.Chip != "claude-sonnet-5-5" || !strings.Contains(hire.Detail, "joins the songs you put on the map from here") {
		t.Fatalf("hire step = %+v", hire)
	}
	after := got.Plan.After.Agents
	if len(after) != 3 || !after[0].Lead || after[1].Name != "REAPER Assistant" || !after[1].New || !after[1].Optional ||
		after[1].Role != "Hired with the Base" || after[1].AgentRole != "specialist" || after[2].Name != "Mix Engineer" || after[2].Optional {
		t.Fatalf("after = %+v", after)
	}
	row := got.Plan.Assistant
	if row == nil || row.Name != "REAPER Assistant" || row.Title != "Hire REAPER Assistant with the Base" ||
		!strings.Contains(row.Detail, "joins the songs you put on the map from this Base") || !strings.Contains(row.Detail, "Turn that off any time in Team and settings") ||
		row.OffTitle != "No REAPER Assistant" || !strings.Contains(row.OffDetail, "The Base offers to add it later") {
		t.Fatalf("assistant row = %+v", row)
	}
	// No assistant to offer: no row, no step, no face.
	p.Assistant = nil
	if got := (&musicHomeChoices{}).setupChoice(p, decl); got.Plan.Assistant != nil || len(got.Plan.After.Agents) != 2 {
		t.Fatalf("no assistant: %+v", got.Plan)
	}
}

func songAssistant() *baseAssistant {
	return &baseAssistant{RoleID: "song-assistant", Label: "Song Assistant", AgentRole: "orchestrator",
		Name: "Song Assistant", TeamDigest: strings.Repeat("e", 64), Own: true}
}

// A folder of only songs from apps with no plugin of their own (plain-song-team
// R26 to R29): no tools step, the Base's own team's Song Assistant beside the
// lead, and no app named that the folder does not hold.
func TestBaseSetupChoiceForAFolderWithoutAnAppPlugin(t *testing.T) {
	p, decl := baseSetupIntent()
	p.Tools, p.Assistant = nil, songAssistant()
	got := (&musicHomeChoices{}).setupChoice(p, decl)
	var kinds []string
	for _, step := range got.Plan.Steps {
		kinds = append(kinds, step.Kind)
	}
	if strings.Join(kinds, " ") != "base lead assistant songs" || got.Plan.Tools != nil {
		t.Fatalf("steps = %v, tools = %+v", kinds, got.Plan.Tools)
	}
	if row := got.Plan.Assistant; row == nil || row.Title != "Hire Song Assistant with the Base" {
		t.Fatalf("assistant row = %+v", got.Plan.Assistant)
	}
	encoded, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.ToLower(string(encoded)), "reaper") {
		t.Fatalf("the card names an app the folder does not hold: %s", encoded)
	}
}

// A folder of both kinds hires both assistants: one row and one switch cover
// both, each has its step and its face, and the digest binds the second.
func TestBaseSetupChoiceForAFolderOfBothKinds(t *testing.T) {
	p, decl := baseSetupIntent()
	p.Tools, p.Assistant, p.SongAssistant = reaperTools(personalassistant.FolderInstallInstall), reaperAssistant(), songAssistant()
	got := (&musicHomeChoices{}).setupChoice(p, decl)
	hires := 0
	for _, step := range got.Plan.Steps {
		if step.Kind == "assistant" {
			hires++
		}
	}
	row := got.Plan.Assistant
	if hires != 2 || row == nil || row.Title != "Hire REAPER Assistant and Song Assistant with the Base" ||
		row.OffTitle != "No REAPER Assistant or Song Assistant" {
		t.Fatalf("hires = %d, row = %+v", hires, row)
	}
	faces := 0
	for _, agent := range got.Plan.After.Agents {
		if agent.Optional {
			faces++
		}
	}
	if faces != 2 {
		t.Fatalf("after = %+v", got.Plan.After.Agents)
	}
	without := p
	without.SongAssistant = nil
	if without.setupDigest() == p.setupDigest() {
		t.Fatal("the second assistant is not in the digest")
	}
	// A card with no second assistant keeps the digest it always had.
	if without.setupDigest() != func() string { q := without; return q.setupDigest() }() {
		t.Fatal("digest is not stable")
	}
}

// The press is bound to the assistant the card showed, and the Base's record
// names what the Map can finish: the tools the card installs and the assistant
// it approved (never with the switch off).
func TestBaseSetupBindsAndRecordsTheAssistant(t *testing.T) {
	p, _ := baseSetupIntent()
	p.Tools, p.Assistant = reaperTools(personalassistant.FolderInstallInstall), reaperAssistant()
	first := p.setupDigest()
	for name, change := range map[string]func(*baseAssistant){
		"name":  func(a *baseAssistant) { a.Name = "REAPER Assistant 2" },
		"team":  func(a *baseAssistant) { a.TeamDigest = strings.Repeat("d", 64) },
		"role":  func(a *baseAssistant) { a.RoleID = "other" },
		"label": func(a *baseAssistant) { a.Label = "Song Assistant" },
	} {
		q := p
		a := *p.Assistant
		change(&a)
		q.Assistant = &a
		if q.setupDigest() == first {
			t.Errorf("%s: the digest did not change", name)
		}
	}
	q := p
	q.Assistant = nil
	if q.setupDigest() == first {
		t.Error("an assistant that went away must change the digest")
	}

	record := baseSetupRecord(p)
	if record == nil || record.Tools != "ori_reaper" || record.Assistant == nil || record.Assistant.Name != "REAPER Assistant" ||
		record.Assistant.TeamDigest != p.Assistant.TeamDigest || !record.Open() {
		t.Fatalf("record = %+v", record)
	}
	off := p
	off.Assistant = nil // the switch turned off
	if record := baseSetupRecord(off); record == nil || record.Assistant != nil || record.Tools != "ori_reaper" {
		t.Fatalf("switched off: %+v", record)
	}
	ready := p
	ready.Tools = &baseTools{Entry: p.Tools.Entry, Songs: 7}
	if record := baseSetupRecord(ready); record == nil || record.Tools != "" || record.Assistant == nil {
		t.Fatalf("tools already in place: %+v", record)
	}
	odd := p
	a := *p.Assistant
	a.Label = "Song/Assistant"
	odd.Assistant = &a
	if record := baseSetupRecord(odd); record == nil || record.Assistant != nil || record.Tools != "ori_reaper" || record.Folder != "Ori Music Demo" {
		t.Fatalf("an assistant the record cannot keep leaves only it out: %+v", record)
	}
}

// The press runs nothing for tools that are ready, absent or blocked, and a
// step it cannot run says so without stopping the Base.
func TestBaseToolsInstallSaysWhatItDidNotDo(t *testing.T) {
	choices := &musicHomeChoices{b: &ServerBuilder{}}
	entry, _ := reviewedintegration.Get("ori_reaper")
	if ok, line := choices.installTools(t.Context(), "local", "ws", nil, ""); ok || line != "" {
		t.Fatalf("no tools: %v %q", ok, line)
	}
	if ok, line := choices.installTools(t.Context(), "local", "ws", &baseTools{Entry: entry}, ""); !ok || line != "" {
		t.Fatalf("ready tools: %v %q", ok, line)
	}
	if ok, line := choices.installTools(t.Context(), "local", "ws", &baseTools{Entry: entry, Step: toolsUnavailable, Why: "x"}, ""); ok || line != "" {
		t.Fatalf("blocked tools: %v %q", ok, line)
	}
	install := &baseTools{Entry: entry, Step: personalassistant.FolderInstallInstall, Version: entry.MinimumVersion, Fingerprint: "fp"}
	if ok, line := choices.installTools(t.Context(), "local", "ws", install, ""); ok || line != "Ori REAPER Plugin could not be installed. Putting songs on the map asks for it again." {
		t.Fatalf("a failed install: %v %q", ok, line)
	}
	if _, line := choices.installTools(t.Context(), "local", "ws", install, "REAPER Assistant"); line != "Ori REAPER Plugin could not be installed, so REAPER Assistant was not hired. Finish it from the Map." {
		t.Fatalf("a failed install with an assistant: %q", line)
	}
}
