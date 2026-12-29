package sessionhttp

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/fileparser"
	"github.com/johnjallday/ori-agent/internal/types"
)

func TestBaseLookTwoDecisionsForOneVersionedExcerpt(t *testing.T) {
	h, ws, a, atlas := lookFixture(t)
	name := filepath.Join(atlas, "Roadmap.md")
	body := "Talk to the speakers on Tuesday. " + strings.Repeat("Plan. ", 300)
	for file, data := range map[string]string{"Roadmap.md": body, "Checklist.txt": "Private checklist", "Artwork.png": "Unsupported"} {
		if err := os.WriteFile(filepath.Join(atlas, file), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	calls := 0
	var preview, excerpt lookPreview
	pin := "primary"
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		return WelcomePlanner{Provider: "local", Model: "test", Pin: pin, Send: func(_ context.Context, system, payload string) (string, error) {
			calls++
			if calls == 1 && system == lookInstructions && payload == preview.Payload && !strings.Contains(payload, "Tuesday") {
				return exampleAdvice, nil
			}
			if calls != 2 || system != excerptInstructions || payload != excerpt.Payload || strings.Contains(payload, "Checklist") || strings.Contains(payload, "go.mod") {
				t.Fatal("unexpected send", payload)
			}
			return `{"answer":"Ask your speakers on Tuesday.","quote":"Talk to the speakers on Tuesday."}`, nil
		}}
	})
	call := func(code int, out any) { t.Helper(); welcomePost(t, ws.ID, h.BaseGuide, a, code, out) }
	a = inspectFixture(t, h, ws, a)
	call(200, &preview)
	a.Action, a.Review = "look_suggest", preview.Review
	var proposal lookProposal
	call(200, &proposal)
	if len(proposal.Documents) != 2 || proposal.Documents[1].Proof == "" || proposal.Documents[1].Reason == "" {
		t.Fatalf("unexpected choices %+v", proposal)
	}
	a.Action = "look_read"
	q := &lookInvestigation{Question: proposal.Question, Proof: proposal.Documents[1].Proof, Document: 1}
	a.Look.Investigate = q
	call(409, nil) // folder
	q.Document = 2
	call(409, nil) // unsupported
	q.Document = proposal.Documents[0].ID
	call(409, nil) // another readable candidate with the wrong proof
	q.Document = proposal.Documents[1].ID
	q.Question += "edited"
	call(409, nil)
	q.Question = proposal.Question
	call(200, &excerpt)
	var quote struct {
		Title, Excerpt string
		Truncated      bool
	}
	if err := json.Unmarshal([]byte(excerpt.Payload), &quote); err != nil || quote.Title != "Roadmap.md" || !quote.Truncated || len(quote.Excerpt) != fileparser.ReviewExcerptBytes || !strings.HasPrefix(quote.Excerpt, "Talk to") || calls != 1 {
		t.Fatalf("unexpected excerpt %+v", quote)
	}
	a.Action = "look_follow"
	q.Excerpt, q.Truncated = quote.Excerpt, true
	call(409, nil) // the first review cannot approve an excerpt
	a.Review = excerpt.Review
	q.Document = proposal.Documents[0].ID
	call(409, nil)
	q.Document = proposal.Documents[1].ID
	q.Excerpt = "unreviewed"
	call(409, nil)
	q.Excerpt = quote.Excerpt
	pin = "changed"
	call(409, nil)
	pin = "primary"
	var response lookAnswer
	call(200, &response)
	if response.Quote != "Talk to the speakers on Tuesday." || calls != 2 {
		t.Fatal("missing grounded response")
	}
	info, err := os.Stat(name)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(name, name+".original"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(name, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	call(409, nil)
	a.Action, a.Review = "look_read", preview.Review
	q.Excerpt, q.Truncated = "", false
	call(409, nil)
	if calls != 2 {
		t.Fatal("sent stale excerpt")
	}
}

func TestBaseLookManagerDisabledAfterPreview(t *testing.T) {
	h, ws, a, _ := lookFixture(t)
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		return WelcomePlanner{Provider: "local", Model: "test", Pin: "one", Send: func(context.Context, string, string) (string, error) {
			t.Fatal("sent to disabled manager")
			return "", nil
		}}
	})
	a = inspectFixture(t, h, ws, a)
	var p lookPreview
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &p)
	agent, ok, err := h.workspaceStore.GetWorkspaceAgent(ws.ID, "Alex")
	if !ok || err != nil {
		t.Fatal(err)
	}
	agent.Status = types.AgentStatusDisabled
	if err = h.workspaceStore.SaveWorkspaceAgent(ws.ID, "Alex", agent); err != nil {
		t.Fatal(err)
	}
	a.Action, a.Review = "look_suggest", p.Review
	welcomePost(t, ws.ID, h.BaseGuide, a, 404, nil)
}

func TestBaseLookRequiresVerbatimSupport(t *testing.T) {
	for _, raw := range []string{`{"answer":"Invented","quote":"missing"}`, `{"answer":"Invented","quote":" "}`, `{"answer":"ok","quote":"here","tool":"read"}`, `{"answer":"ok","quote":"here"} trailing`} {
		if parseLookAnswer(raw, "here") != nil {
			t.Fatal(raw)
		}
	}
}

func TestBaseLookDocumentsFollowTheQuestionAndCitedProject(t *testing.T) {
	l := lookResult{
		Labels: []lookEntry{
			{Title: "Atlas", Kind: "Folder"},
			{Title: "Home", Kind: "Folder"},
			{Title: "Roadmap.md", Kind: "File", Parent: 1},
			{Title: "Household expenses.csv", Kind: "File", Parent: 2},
			{Title: "Roadmap.md", Kind: "File", Parent: 2},
			{Title: "Shopping.csv", Kind: "File", Parent: 1},
		},
		sources: make([]lookFile, 6),
	}
	for i := 2; i < len(l.sources); i++ {
		l.sources[i].Relative = l.Labels[i].Title
		l.sources[i].Version.Bytes = 32
	}
	p := lookPreview{Positions: []int{1, 2, 3, 4, 5, 6}, Review: "review"}
	a := lookAdvice{Question: "What are the Atlas launch milestones?", Choices: []lookChoice{{Evidence: []int{1, 4}}}}
	if docs := l.documents(p, a); len(docs) != 1 || docs[0].ID != 3 || !strings.Contains(docs[0].Reason, "milestones") {
		t.Fatal(docs)
	}
	a.Question = "Which Home documents explain household expenses?"
	if docs := l.documents(p, a); len(docs) != 2 || docs[0].ID != 4 || !strings.Contains(docs[0].Reason, "title") || docs[1].ID != 5 {
		t.Fatal(docs)
	}
	a.Question = "Which part deserves a closer look?"
	a.Choices[0].Evidence = []int{3}
	if docs := l.documents(p, a); len(docs) != 1 || docs[0].ID != 3 {
		t.Fatal(docs)
	}
	a.Question = "Compare Atlas with Household expenses.csv and Roadmap.md?"
	if docs := l.documents(p, a); len(docs) != 1 || docs[0].ID != 3 {
		t.Fatal("selected a document from outside the named project", docs)
	}
}

func TestBaseLookQuestionCanCompareDocumentsWithASiblingFolder(t *testing.T) {
	l := lookResult{
		Labels: []lookEntry{
			{Title: "Atlas", Kind: "Folder"},
			{Title: "Briefs", Kind: "Folder", Parent: 1},
			{Title: "Roadmap.md", Kind: "File", Parent: 1},
			{Title: "Launch checklist.txt", Kind: "File", Parent: 1},
			{Title: "Other plan.md", Kind: "File", Parent: 1},
		},
		sources: make([]lookFile, 5),
	}
	for i := 2; i < len(l.sources); i++ {
		l.sources[i].Relative = l.Labels[i].Title
		l.sources[i].Version.Bytes = 32
	}
	p := lookPreview{Positions: []int{1, 2, 3, 4, 5}, Review: "review"}
	a := lookAdvice{Question: "Which should I prioritize first, Launch checklist.txt, Roadmap.md, or the Briefs subfolder?"}
	if docs := l.documents(p, a); len(docs) != 2 || docs[0].ID != 3 || docs[1].ID != 4 {
		t.Fatal(docs)
	}
}
