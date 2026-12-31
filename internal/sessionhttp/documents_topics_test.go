package sessionhttp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func taughtDocuments(t *testing.T) (*Handler, *workspace.Workspace, map[string]string) {
	t.Helper()
	h, roots := everydayFixture(t)
	h.SetHireLookCheck(func(*http.Request) bool { return true })
	h.currentUserID = func(context.Context) (string, error) { return userprofile.LocalUserID, nil }
	ws, err := h.workspaceTaskStore.Get(staffedEveryday(t, h, 0).WorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	return h, ws, roots
}

func matter(wording string, names ...string) folderagent.DocumentsQuestion {
	q := folderagent.DocumentsQuestion{Section: "Mixes", Question: wording}
	for _, name := range names {
		q.Choices = append(q.Choices, folderagent.DocumentsAnswer{Name: name, Guidance: "Use " + name + " for approved work."})
	}
	return q
}

func seen(kinds map[string][]string, names ...string) *folderagent.DocumentsEvidence {
	e := &folderagent.DocumentsEvidence{Kinds: kinds}
	for _, name := range names {
		sum := sha256.Sum256([]byte(strings.ToLower(name)))
		e.Known = append(e.Known, hex.EncodeToString(sum[:6]))
	}
	return e
}

func mixGuide(title, description string) *projectGuide {
	return &projectGuide{Name: "Documents", Scope: "context", guideReport: guideReport{Overview: "Recording work.", First: 1, Reason: "Review this first."}, Projects: []guideProject{{title, description}}}
}

func askedAgain(t *testing.T, h *Handler, ws *workspace.Workspace, evidence *folderagent.DocumentsEvidence, questions ...folderagent.DocumentsQuestion) []folderagent.DocumentsQuestion {
	t.Helper()
	guide := &folderagent.DocumentsGuide{Questions: questions, Evidence: *evidence}
	h.askOnlyOpen(t.Context(), ws.OwnerUserID, ws.ID, guide)
	return guide.Questions
}

func TestGuideTopicsStayQuietUntilTheEvidenceChanges(t *testing.T) {
	h, ws, _ := taughtDocuments(t)
	first := matter("Which holds client-ready mixes?", "Prints", "Exports")
	was := seen(map[string][]string{"Prints": {"audio"}}, "Prints", "Exports")
	if got := askedAgain(t, h, ws, was, first); len(got) != 1 || got[0].Changed != "" {
		t.Fatal(got)
	}
	g := getGuide(t, h, ws.ID, 200)
	save := guideAction{Action: "save_documents_guide", Revision: g.Revision, WriteFile: true, Guide: mixGuide("Mixes", "Use Prints for approved work."),
		Topics: []guideTopic{{Question: first, State: topicAnswered}}, Evidence: was}
	welcomePost(t, ws.ID, h.BaseGuide, save, 200, &g)
	if len(g.Topics) != 1 || g.Topics[0].State != topicAnswered {
		t.Fatal(g.Topics)
	}
	reworded := matter("Where are the finished mixes?", "exports", "prints")
	later := seen(map[string][]string{"Prints": {"audio", "document"}}, "Prints", "Exports", "Finals", "Taxes")
	if got := askedAgain(t, h, ws, later, reworded); len(got) != 0 {
		t.Fatal("a paraphrase came back", got)
	}
	added := askedAgain(t, h, ws, later, matter("Which is final?", "Prints", "Exports", "Finals"))
	if len(added) != 1 || !strings.Contains(added[0].Changed, "“Finals” is new") {
		t.Fatal(added)
	}
	other := askedAgain(t, h, ws, seen(map[string][]string{"Prints": {"image"}}, "Prints", "Exports"), first)
	if len(other) != 1 || !strings.Contains(other[0].Changed, "different kind of file") {
		t.Fatal(other)
	}
	// The answer went with its file, so there is nothing to keep quiet about.
	if err := os.Remove(g.FilePath); err != nil {
		t.Fatal(err)
	}
	if got := askedAgain(t, h, ws, later, reworded); len(got) != 1 {
		t.Fatal("an answer outlived its guide", got)
	}
}

func TestSkippedGuideTopicWaitsForTheOwner(t *testing.T) {
	h, ws, _ := taughtDocuments(t)
	first := matter("Which holds client-ready mixes?", "Prints", "Exports")
	g := getGuide(t, h, ws.ID, 200)
	skip := guideAction{Action: "skip_guide_topic", Revision: g.Revision, Topics: []guideTopic{{Question: first, State: topicSkipped}}}
	var after baseGuide
	welcomePost(t, ws.ID, h.BaseGuide, skip, 200, &after)
	if after.Revision != g.Revision || after.FileStatus != "new" || after.Guide != nil || len(after.Topics) != 1 {
		t.Fatal("a skip changed the guide", after)
	}
	lead, _ := ws.FindUniqueAgentInstance(ws.EntryAgentName(), "")
	if chat := h.BaseGuideContext(t.Context(), ws.OwnerUserID, ws.ID, ws.EntryAgentName(), lead.ID); chat != "" {
		t.Fatal("a skip reached chat", chat)
	}
	changed := seen(map[string][]string{"Prints": {"image"}}, "Prints", "Exports", "Finals")
	if got := askedAgain(t, h, ws, changed, matter("Again?", "Prints", "Exports", "Finals"), matter("Papers?", "Reading", "Library")); len(got) != 1 || got[0].Question != "Papers?" {
		t.Fatal("a skipped question came back", got)
	}
	// A later save of something else leaves it skipped.
	save := guideAction{Action: "save_documents_guide", Revision: g.Revision, WriteFile: true, Guide: mixGuide("Receipts", "Ask for the year.")}
	welcomePost(t, ws.ID, h.BaseGuide, save, 200, &g)
	if len(g.Topics) != 1 || g.Topics[0].State != topicSkipped {
		t.Fatal(g.Topics)
	}
	// Only the owner's own answer settles it.
	save.Action, save.Revision = "replace_documents_guide", g.Revision
	save.Guide = mixGuide("Mixes", "Use Prints for approved work.")
	save.Topics = []guideTopic{{Question: first, State: topicAnswered}}
	welcomePost(t, ws.ID, h.BaseGuide, save, 200, &g)
	if len(g.Topics) != 1 || g.Topics[0].State != topicAnswered {
		t.Fatal(g.Topics)
	}
	// Removing the answer from the guide leaves the matter unresolved.
	save.Revision, save.Topics, save.Guide = g.Revision, nil, mixGuide("Receipts", "Ask for the year.")
	welcomePost(t, ws.ID, h.BaseGuide, save, 200, &g)
	if g.Topics[0].State != topicSkipped {
		t.Fatal(g.Topics)
	}
}

func TestSkippedFollowUpKeepsItsQuestionOpen(t *testing.T) {
	h, ws, _ := taughtDocuments(t)
	first := matter("Which holds client-ready mixes?", "Prints", "Exports")
	follow := matter("Both formats?", "Prints", "Exports")
	first.Choices[0].FollowUp = &follow
	g := getGuide(t, h, ws.ID, 200)
	skip := guideAction{Action: "skip_guide_topic", Revision: g.Revision, Topics: []guideTopic{{Question: first, State: topicOpen, Choice: 1, FollowUp: topicSkipped}}}
	welcomePost(t, ws.ID, h.BaseGuide, skip, 200, &g)
	evidence := seen(nil, "Prints", "Exports")
	if got := askedAgain(t, h, ws, evidence, first); len(got) != 1 || got[0].Choices[0].FollowUp != nil || first.Choices[0].FollowUp == nil {
		t.Fatal(got)
	}
	asked := first
	asked.Choices = matter("", "Prints", "Exports").Choices
	save := guideAction{Action: "save_documents_guide", Revision: g.Revision, WriteFile: true, Guide: mixGuide("Mixes", "Use Prints for approved work."),
		Topics: []guideTopic{{Question: asked, State: topicAnswered, Choice: 1}}, Evidence: evidence}
	welcomePost(t, ws.ID, h.BaseGuide, save, 200, &g)
	if topic := g.Topics[0]; topic.State != topicAnswered || topic.FollowUp != topicSkipped || topic.Question.Choices[0].FollowUp == nil {
		t.Fatal("the skipped follow-up can no longer be revisited", topic)
	}
	// Skipping a follow-up to an answer that was never saved leaves the saved
	// answer and its evidence alone.
	other := matter("Which is final?", "Prints", "Exports", "Finals")
	other.Choices[2].FollowUp = &follow
	skip = guideAction{Action: "skip_guide_topic", Revision: g.Revision, Topics: []guideTopic{{Question: other, State: topicOpen, Choice: 3, FollowUp: topicSkipped}},
		Evidence: seen(nil, "Prints", "Exports", "Finals")}
	welcomePost(t, ws.ID, h.BaseGuide, skip, 200, &g)
	if topic := g.Topics[0]; len(g.Topics) != 1 || topic.State != topicAnswered || topic.Choice != 1 || len(topic.Question.Choices) != 2 {
		t.Fatal("an unsaved answer replaced the saved one", g.Topics)
	}
	again := askedAgain(t, h, ws, seen(nil, "Prints", "Exports", "Finals"), other)
	if len(again) != 1 || again[0].Changed == "" {
		t.Fatal("an answer nobody saved settled the new candidate", again)
	}
	// Another answer lets go of the follow-up and keeps every candidate.
	save.Action, save.Revision, save.Evidence = "replace_documents_guide", g.Revision, seen(nil, "Prints", "Exports", "Finals")
	save.Guide = mixGuide("Mixes", "Use Finals for approved work.")
	save.Topics = []guideTopic{{Question: again[0], State: topicAnswered, Choice: 3}}
	welcomePost(t, ws.ID, h.BaseGuide, save, 200, &g)
	if topic := g.Topics[0]; topic.FollowUp != "" || topic.Choice != 3 || len(topic.Question.Choices) != 3 || topic.Question.Choices[0].FollowUp != nil {
		t.Fatal("the new answer kept what belonged to the old one", topic)
	}
}

func TestGuideTopicFollowsItsAnswerToAnotherHeading(t *testing.T) {
	h, ws, _ := taughtDocuments(t)
	first := matter("Which holds client-ready mixes?", "Prints", "Exports")
	// Any title the guide accepts can hold an answer.
	first.Section = "Mixes <final>"
	g := getGuide(t, h, ws.ID, 200)
	save := guideAction{Action: "save_documents_guide", Revision: g.Revision, WriteFile: true, Guide: mixGuide(first.Section, "Prints, Exports — Use Prints for approved work."),
		Topics: []guideTopic{{Question: first, State: topicAnswered, Choice: 1}}, Evidence: seen(nil, "Prints", "Exports")}
	welcomePost(t, ws.ID, h.BaseGuide, save, 200, &g)
	save.Action, save.Revision, save.Topics = "replace_documents_guide", g.Revision, nil
	save.Guide = mixGuide("Audio", "Prints, Exports — Use Prints for approved work.")
	welcomePost(t, ws.ID, h.BaseGuide, save, 200, &g)
	if topic := g.Topics[0]; topic.State != topicAnswered || topic.Question.Section != "Audio" {
		t.Fatal("a new heading undid the answer", topic)
	}
	// Naming one of the folders elsewhere does not settle the choice.
	save.Revision, save.Guide = g.Revision, mixGuide("Customs", "Exports holds shipping forms.")
	welcomePost(t, ws.ID, h.BaseGuide, save, 200, &g)
	if g.Topics[0].State != topicSkipped {
		t.Fatal(g.Topics)
	}
}

// The answer is the last write of a save. When it fails, neither the new guide
// nor the answer counts, in the file or in chat.
func TestFailedDocumentsSaveKeepsTheEarlierGuideAndAnswer(t *testing.T) {
	h, ws, _ := taughtDocuments(t)
	first := matter("Which holds client-ready mixes?", "Prints", "Exports")
	evidence := seen(nil, "Prints", "Exports")
	g := getGuide(t, h, ws.ID, 200)
	save := guideAction{Action: "save_documents_guide", Revision: g.Revision, WriteFile: true, Guide: mixGuide("Mixes", "Use Prints for approved work."),
		Topics: []guideTopic{{Question: first, State: topicAnswered, Choice: 1}}, Evidence: evidence}
	welcomePost(t, ws.ID, h.BaseGuide, save, 200, &g)
	lead, _ := ws.FindUniqueAgentInstance(ws.EntryAgentName(), "")
	chat := func() string {
		return h.BaseGuideContext(t.Context(), ws.OwnerUserID, ws.ID, ws.EntryAgentName(), lead.ID)
	}
	file, err := os.ReadFile(g.FilePath)
	if err != nil {
		t.Fatal(err)
	}
	told := chat()
	if !strings.Contains(told, "Use Prints") {
		t.Fatal(told)
	}
	if _, err := h.store.DB().ExecContext(t.Context(), "CREATE TRIGGER reject_topics BEFORE UPDATE ON base_guide_topics BEGIN SELECT RAISE(ABORT, 'refused'); END"); err != nil {
		t.Fatal(err)
	}
	save.Action, save.Revision, save.Guide = "replace_documents_guide", g.Revision, mixGuide("Mixes", "Use Exports for approved work.")
	save.Topics = []guideTopic{{Question: first, State: topicAnswered, Choice: 2}}
	welcomePost(t, ws.ID, h.BaseGuide, save, 500, nil)
	if now, err := os.ReadFile(g.FilePath); err != nil || string(now) != string(file) {
		t.Fatal("a failed save changed BASE.md", err, string(now))
	}
	if after := getGuide(t, h, ws.ID, 200); after.Revision != g.Revision || len(after.Topics) != 1 || after.Topics[0].Choice != 1 || chat() != told {
		t.Fatal("a failed save changed the guide", after.Topics, chat())
	}
}

func TestGuideTopicsBelongToTheOwnerAndFolder(t *testing.T) {
	h, ws, _ := taughtDocuments(t)
	first := matter("Which holds client-ready mixes?", "Prints", "Exports")
	g := getGuide(t, h, ws.ID, 200)
	welcomePost(t, ws.ID, h.BaseGuide, guideAction{Action: "skip_guide_topic", Revision: g.Revision, Topics: []guideTopic{{Question: first, State: topicSkipped}}}, 200, nil)
	read := func(owner, root string) int {
		topics, err := readGuideTopics(t.Context(), h.store.DB(), owner, ws.ID, root)
		if err != nil {
			t.Fatal(err)
		}
		return len(topics)
	}
	live, err := h.readManagerGuide(t.Context(), ws, ws.OwnerUserID)
	if err != nil {
		t.Fatal(err)
	}
	if read(ws.OwnerUserID, live.root) != 1 || read("someone-else", live.root) != 0 || read(ws.OwnerUserID, "another-folder") != 0 {
		t.Fatal("topic scope")
	}
	guide := &folderagent.DocumentsGuide{Questions: []folderagent.DocumentsQuestion{matter("Papers?", "Reading", "Library")}, Evidence: *seen(nil, "Reading", "Library")}
	h.askOnlyOpen(t.Context(), "someone-else", ws.ID, guide)
	if len(guide.Questions) != 0 {
		t.Fatal("another owner was asked")
	}
	// When Ori cannot read what was skipped, it asks nothing.
	if _, err := h.store.DB().ExecContext(t.Context(), `UPDATE base_guide_topics SET state='{'`); err != nil {
		t.Fatal(err)
	}
	if got := askedAgain(t, h, ws, seen(nil, "Reading", "Library"), matter("Papers?", "Reading", "Library")); len(got) != 0 {
		t.Fatal(got)
	}
	if getGuide(t, h, ws.ID, 200).FileStatus != "new" {
		t.Fatal("unreadable topics hid the guide")
	}
}

func TestStaleOrCrossedGuideTopicsAreRefused(t *testing.T) {
	h, ws, _ := taughtDocuments(t)
	first := matter("Which holds client-ready mixes?", "Prints", "Exports")
	old := getGuide(t, h, ws.ID, 200)
	skipped := []guideTopic{{Question: first, State: topicSkipped}}
	answered := []guideTopic{{Question: first, State: topicAnswered}}
	broken := matter("Which?", "Prints")
	for _, bad := range []guideAction{
		{Action: "skip_guide_topic"},
		{Action: "skip_guide_topic", Topics: answered},
		{Action: "skip_guide_topic", Topics: skipped, WriteFile: true},
		{Action: "skip_guide_topic", Topics: []guideTopic{{Question: broken, State: topicSkipped}}},
		{Action: "skip_guide_topic", Topics: []guideTopic{{Question: first, State: topicOpen, Choice: 1, FollowUp: topicSkipped}}},
		{Action: "skip_guide_topic", Topics: []guideTopic{{Question: first, State: "settled"}}},
		{Action: "open_guide_folder", Topics: skipped},
	} {
		bad.Revision = old.Revision
		welcomePost(t, ws.ID, h.BaseGuide, bad, 400, nil)
	}
	save := guideAction{Action: "save_documents_guide", Revision: old.Revision, WriteFile: true, Guide: mixGuide("Mixes", "Use Prints for approved work."), Topics: answered}
	welcomePost(t, ws.ID, h.BaseGuide, save, 200, nil)
	// An older tab can neither dismiss that answer nor replace it.
	welcomePost(t, ws.ID, h.BaseGuide, guideAction{Action: "skip_guide_topic", Revision: old.Revision, Topics: skipped}, 409, nil)
	save.Topics = skipped
	welcomePost(t, ws.ID, h.BaseGuide, save, 409, nil)
	g := getGuide(t, h, ws.ID, 200)
	if len(g.Topics) != 1 || g.Topics[0].State != topicAnswered {
		t.Fatal(g.Topics)
	}
	// A save that fails after an outside edit settles nothing.
	if err := os.WriteFile(g.FilePath, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	save.Action, save.Revision = "replace_documents_guide", g.Revision
	save.Topics = []guideTopic{{Question: matter("Papers?", "Reading", "Library"), State: topicAnswered}}
	welcomePost(t, ws.ID, h.BaseGuide, save, 409, nil)
	if g = getGuide(t, h, ws.ID, 200); len(g.Topics) != 1 || g.FileStatus != "changed" {
		t.Fatal(g.Topics, g.FileStatus)
	}
}
