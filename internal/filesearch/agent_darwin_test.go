package filesearch

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestApprovedAgentMetadataIsSingleUseAndScoped(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	dir := filepath.Join(f.docs, "Private project")
	must(t, os.Mkdir(dir, 0700))
	for _, name := range []string{"Vocals.wav", "Other.wav", "Vocals.txt"} {
		must(t, os.WriteFile(filepath.Join(dir, name), []byte("never send body"), 0600))
	}
	v, err := f.choose(t, "documents")
	must(t, err)
	f.wg.Wait()
	provider := "verified provider"
	calls := 0
	var payload string
	f.ResolveAgent = func(_ context.Context, owner string, target AgentTarget) (Recipient, SelectEvidence, error) {
		return Recipient{Workspace: "music", Instance: "lead", Name: "Atlas", Provider: provider, Model: "m"}, func(_ context.Context, text string) (int, error) { calls++; payload = text; return 1, nil }, nil
	}
	q := AgentRequest{Source: v.ID, Target: AgentTarget{Kind: "manager", Workspace: "music"}, Term: "VOCALS", Filters: Filters{Type: "WAV"}}
	if _, err = f.ReviewAgentSearch(ctx, "local", q); err != ErrMissing {
		t.Fatal("manager could see personal folder")
	}
	q.Target = AgentTarget{Kind: "hq"}
	preview := func() AgentPreview {
		p, e := f.ReviewAgentSearch(ctx, "local", q)
		must(t, e)
		if len(p.Items) != 1 || p.Token == "" || p.Provider != provider {
			t.Fatal(p)
		}
		return p
	}
	p := preview()
	f.DeclineAgentSearch("local", p.Token)
	if _, err = f.ShareAgentSearch(ctx, "local", p.Token); err != ErrChoice || calls != 0 {
		t.Fatal("decline sent metadata")
	}
	p = preview()
	provider = "other"
	if _, err = f.ShareAgentSearch(ctx, "local", p.Token); err != ErrChoice || calls != 0 {
		t.Fatal("model changed after review")
	}
	p = preview()
	if _, err = f.ShareAgentSearch(ctx, "other", p.Token); err != ErrChoice {
		t.Fatal("cross-owner share")
	}
	choice, err := f.ShareAgentSearch(ctx, "local", p.Token)
	must(t, err)
	expected, err := json.Marshal(p.Items)
	must(t, err)
	if choice != 1 || calls != 1 || payload != string(expected) {
		t.Fatal("provider did not get exactly reviewed items")
	}
	for _, forbidden := range []string{"Private project", "/", "Other.wav", "Vocals.txt", "never send body", v.ID, p.Token, "VOCALS"} {
		if strings.Contains(payload, forbidden) {
			t.Fatal("unexpected provider field", forbidden)
		}
	}
	if _, err = f.ShareAgentSearch(ctx, "local", p.Token); err != ErrChoice || calls != 1 {
		t.Fatal("replay")
	}
	p = preview()
	must(t, f.Remove(ctx, "local", v.ID))
	if _, err = f.ShareAgentSearch(ctx, "local", p.Token); err != ErrChoice || calls != 1 {
		t.Fatal("revoked permission survived")
	}
}

func TestAgentFilingHistoryNeverSendsDestinationOrFollowsAnUnlink(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	linked := true
	f.ValidLink = func(string, string, WorkspaceMatch) bool { return linked }
	legacyLink(t, f, "local", "music", f.docs)
	c := reviewPick(t, f, f.docs)
	link, err := f.Connect(ctx, "local", c.ID, "music", "ref-music", true)
	must(t, err)
	f.wg.Wait()
	when := time.Now().UTC()
	f.Filing = func(context.Context, string, WorkspaceMatch, string, string) ([]HistoryEvent, error) {
		return []HistoryEvent{{Name: "Screenshot.png", When: when, Outcome: "Filed to Private/Screenshot.png"}}, nil
	}
	calls := 0
	f.ResolveAgent = func(context.Context, string, AgentTarget) (Recipient, SelectEvidence, error) {
		return Recipient{Workspace: "music", Instance: "1", Name: "Manager", Provider: "provider", Model: "m"}, func(_ context.Context, text string) (int, error) {
			if strings.Contains(text, "Private") {
				t.Fatal("raw path sent")
			}
			calls++
			return 1, nil
		}, nil
	}
	q := AgentRequest{Source: link.Source, Term: "Screenshot", Target: AgentTarget{Kind: "manager", Workspace: "music"}, History: true}
	p, err := f.ReviewAgentSearch(ctx, "local", q)
	must(t, err)
	if len(p.Local) != 1 || !strings.Contains(p.Local[0], "Private") || p.Items[0].Filed == nil {
		t.Fatal(p)
	}
	_, err = f.ShareAgentSearch(ctx, "local", p.Token)
	must(t, err)
	p, err = f.ReviewAgentSearch(ctx, "local", q)
	must(t, err)
	linked = false
	if _, err = f.ShareAgentSearch(ctx, "local", p.Token); err != ErrChoice || calls != 1 {
		t.Fatal("manager retained detached source")
	}
}
