package filesearch

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
