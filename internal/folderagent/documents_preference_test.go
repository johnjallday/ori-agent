//go:build darwin || linux || freebsd

package folderagent

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/diridentity"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func preferenceFixture(t *testing.T) (*Service, *workspace.MemoryStore) {
	t.Helper()
	base, root := t.TempDir(), t.TempDir()
	info, err := os.Lstat(root)
	if err != nil {
		t.Fatal(err)
	}
	resolver := func(id string) (string, error) { return filepath.Join(base, id), nil }
	store := NewStore(resolver)
	mem := workspace.NewMemoryStore(preferenceFolder(resolver))
	link := GuidedDocumentsLinkPrefix + "ref"
	for _, id := range []string{"one", "two"} {
		rec := &Record{WorkspaceID: id, OwnerUserID: "owner", AgentName: "Manager", AssignedLink: link, TicketID: "ticket", State: StateReported, Map: &foldermap.Map{Version: foldermap.MapVersion, Folders: []foldermap.Folder{{BranchWitness: diridentity.Of(info)}, {Path: "Clients"}}}}
		if err := store.Create(rec); err != nil {
			t.Fatal(err)
		}
	}
	return NewService(Deps{Store: store, OrganizationMemory: mem, AssignedRoot: func(_ context.Context, owner, id, agent, l string) (string, string, bool) {
		return root, "", owner == "owner" && agent == "Manager" && l == link
	}}), mem
}

type preferenceFolder func(string) (string, error)

func (f preferenceFolder) GetFolderPath(id string) (string, error) { return f(id) }

func TestInterviewUsesOneConventionWithoutReviewAccess(t *testing.T) {
	s, mem := preferenceFixture(t)
	ctx := t.Context()
	state := func(id string) InterviewPreference {
		t.Helper()
		p, err := s.InterviewPreference(ctx, "owner", id, "Manager")
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	save := func(id, revision, text string) error {
		return s.SaveInterviewPreference(ctx, "owner", id, "Manager", revision, text)
	}
	p := state("one")
	if err := save("two", p.Revision, "Not my rule"); err == nil {
		t.Fatal("cross-workspace revision accepted")
	}
	if err := save("one", p.Revision, "Only finished work"); err != nil {
		t.Fatal(err)
	}
	chat := func(id string) string { return s.DocumentsChatContext(ctx, "owner", id, "Manager") }
	if !strings.Contains(chat("one"), `report showed a folder named "Clients"`) || !strings.Contains(chat("one"), `You told me (current user-confirmed preference): "Only finished work"`) || strings.Contains(chat("two"), "Only finished work") {
		t.Fatal("chat confused report and preference")
	}
	if state("two").Text != "" {
		t.Fatal("cross-workspace preference")
	}
	snap, err := mem.SnapshotExact("one")
	if err != nil || len(snap.Entries) != 1 {
		t.Fatal(snap, err)
	}
	stale := state("one")
	if err := mem.EditAt("one", 0, workspace.MemoryEntry{Type: workspace.MemoryTypeFeedback, Provenance: "user", Date: "2026-01-01", Text: "Signed work only"}); err != nil {
		t.Fatal(err)
	}
	if state("one").Text != "Signed work only" || save("one", stale.Revision, "overwrite") == nil {
		t.Fatal("lost correction")
	}
	if err := mem.DeleteAt("one", 0); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(chat("one"), "no current organizing preference") || strings.Contains(chat("one"), "Signed work only") {
		t.Fatal("forgotten preference in fresh chat")
	}
	if state("one").Text != "" || save("one", stale.Revision, "resurrect") == nil {
		t.Fatal("lost deletion")
	}
	if _, err := s.OrganizationPreview("owner", "one"); err == nil {
		t.Fatal("interview granted review")
	}
	for _, pair := range [][2]string{{"else", "Manager"}, {"owner", "Other"}} {
		if _, err := s.InterviewPreference(ctx, pair[0], "one", pair[1]); err == nil {
			t.Fatal("wrong principal")
		}
	}
}
func TestExistingHireInterviewUsesTheSavedLeadAndPhysicalDocumentsRoot(t *testing.T) {
	s, _ := preferenceFixture(t)
	ctx := t.Context()
	root, _, _ := s.deps.AssignedRoot(ctx, "owner", "one", "Manager", GuidedDocumentsLinkPrefix+"ref")
	s.deps.AssignedRoot = nil
	anchor := StationAnchor{Root: root, Reference: "ref", LeadID: "lead"}
	s.deps.StationAnchor = func(owner, id, manager string) (StationAnchor, bool) {
		return anchor, owner == "owner" && id == "one" && manager == "Manager"
	}
	s.deps.KnownFolderRoot = knownOnly("documents", root)
	_, err := s.deps.Store.Update("one", func(r *Record) error {
		r.AssignedLink = ""
		r.LooseDocuments = &LooseDocumentObservation{StationBinding: scopeHash(anchor)}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	q, state, ticket, ok := s.HiredInterviewOffer("owner", "one", "Manager")
	if !ok || q.Folder != "Clients" || state != StateReported || ticket != "ticket" {
		t.Fatal("missing offer for saved hire", q, state)
	}
	p, err := s.InterviewPreference(ctx, "owner", "one", "Manager")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SaveInterviewPreference(ctx, "owner", "one", "Manager", p.Revision, "Finished work only"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(s.DocumentsChatContext(ctx, "owner", "one", "Manager"), "Finished work only") {
		t.Fatal("missing saved preference in hired manager chat")
	}
	p, err = s.InterviewPreference(ctx, "owner", "one", "Manager")
	if err != nil {
		t.Fatal(err)
	}
	denied := func() {
		t.Helper()
		if _, _, _, ok := s.HiredInterviewOffer("owner", "one", "Manager"); ok || s.DocumentsChatContext(ctx, "owner", "one", "Manager") != "" || s.SaveInterviewPreference(ctx, "owner", "one", "Manager", p.Revision, "stale") == nil {
			t.Fatal("unverified hire accepted")
		}
	}
	anchor.LeadID = "replacement"
	denied()
	anchor.LeadID = "lead"
	s.deps.KnownFolderRoot = knownOnly("documents", t.TempDir())
	denied()
	s.deps.KnownFolderRoot = knownOnly("documents", root)
	if _, err = s.deps.Store.Update("one", func(r *Record) error { r.Map.Folders[0].BranchWitness = "old-root"; return nil }); err != nil {
		t.Fatal(err)
	}
	denied()
}

func TestInterviewModelReplyIsNotMemory(t *testing.T) {
	s, _ := preferenceFixture(t)
	ctx := t.Context()
	count := 0
	s.deps.ReviewModel = func(string, string) (ReviewProcessor, ReviewChat) {
		return ReviewProcessor{"Claude", "model", "pin"}, reviewChatFunc(func(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
			count++
			if !req.Isolated || !req.SingleAttempt || req.ProviderConfiguration != "pin" || len(req.Tools) != 0 || len(req.Messages) != 1 || !strings.Contains(req.Messages[0].Content, "Clients") {
				t.Fatal("unexpected turn")
			}
			return &llm.ChatResponse{FinishReason: "end_turn", Content: `{"draft":"I keep active proposals loose."}`}, nil
		})
	}
	p, _ := s.InterviewPreference(ctx, "owner", "one", "Manager")
	reply, err := s.AnswerInterview(ctx, "owner", "one", "Manager", p.Revision, "Active proposals stay loose.", "")
	if err != nil || reply.Draft == "" || count != 1 {
		t.Fatal(reply, err)
	}
	after, _ := s.InterviewPreference(ctx, "owner", "one", "Manager")
	if after.Text != "" || after.Revision != p.Revision {
		t.Fatal("reply persisted")
	}
	s.deps.AssignedRoot = nil
	if err := s.SaveInterviewPreference(ctx, "owner", "one", "Manager", p.Revision, reply.Draft); err == nil {
		t.Fatal("revoked context saved")
	}
}
