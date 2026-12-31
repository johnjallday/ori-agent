package sessionhttp

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// suggested is a conversation of agentName in ws whose reply carries a
// suggested change to the guide.
func suggested(t *testing.T, h *Handler, ws *workspace.Workspace, agentName, id, section, guidance string) session.GuideUpdate {
	t.Helper()
	now := time.Now()
	if err := h.store.CreateSession(t.Context(), &session.Session{ID: id, Title: "Mixes", AgentName: agentName, FolderID: ws.ID, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	return suggestAgain(t, h, ws, id, section, guidance)
}

func suggestAgain(t *testing.T, h *Handler, ws *workspace.Workspace, id, section, guidance string) session.GuideUpdate {
	t.Helper()
	reply := &session.Message{Role: session.RoleAssistant, Content: "Understood."}
	if err := h.store.AddMessage(t.Context(), id, reply); err != nil {
		t.Fatal(err)
	}
	update := session.GuideUpdate{MessageID: reply.ID, WorkspaceID: ws.ID, Section: section, Guidance: guidance}
	if err := h.store.(session.GuideUpdateStore).SaveGuideUpdate(t.Context(), update); err != nil {
		t.Fatal(err)
	}
	return update
}

func waiting(t *testing.T, h *Handler, id string) *session.GuideUpdate {
	t.Helper()
	sess, err := h.store.GetSession(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	view, ok := h.sessionReplyView(t.Context(), sess).(sessionView)
	if !ok {
		t.Fatal("no reply records")
	}
	return view.GuideUpdate
}

func decline(t *testing.T, h *Handler, id, message string) int {
	t.Helper()
	w := httptest.NewRecorder()
	h.HandleSessions(w, httptest.NewRequest(http.MethodPost, "/api/sessions/"+id+"/guide-update/decline", strings.NewReader(`{"message_id":"`+message+`"}`)))
	return w.Code
}

func TestGuideSuggestionChangesNothingUntilTheOwnerSavesIt(t *testing.T) {
	h, ws, _ := taughtDocuments(t)
	manager := ws.EntryAgentName()
	g := getGuide(t, h, ws.ID, 200)
	save := guideAction{Action: "save_documents_guide", Revision: g.Revision, WriteFile: true, Guide: mixGuide("Mixes", "Use Prints for approved work.")}
	welcomePost(t, ws.ID, h.BaseGuide, save, 200, &g)
	before, err := os.ReadFile(g.FilePath)
	if err != nil {
		t.Fatal(err)
	}
	first := suggested(t, h, ws, manager, "chat", "Mixes", "Use Exports.")
	if got := waiting(t, h, "chat"); got == nil || *got != (session.GuideUpdate{MessageID: first.MessageID, WorkspaceID: ws.ID, Section: "Mixes", Guidance: "Use Exports.", State: "open"}) {
		t.Fatal(got)
	}
	if decline(t, h, "another", first.MessageID) != 200 || waiting(t, h, "chat") == nil {
		t.Fatal("another conversation dismissed it")
	}
	if decline(t, h, "chat", first.MessageID) != 200 || waiting(t, h, "chat") != nil {
		t.Fatal("dismissed suggestion came back")
	}
	same := func(why string) {
		t.Helper()
		if now, _ := os.ReadFile(g.FilePath); string(now) != string(before) || getGuide(t, h, ws.ID, 200).Revision != g.Revision {
			t.Fatal(why)
		}
	}
	same("dismissing changed the guide")
	apply := guideAction{Action: "replace_documents_guide", Revision: g.Revision, WriteFile: true, Guide: mixGuide("Mixes", "Use Exports."), Update: first.MessageID}
	welcomePost(t, ws.ID, h.BaseGuide, apply, 410, nil)

	// A revised suggestion waits through a stale save, then settles once.
	revised := suggestAgain(t, h, ws, "chat", "Mixes", "Use Exports when I say final.")
	apply.Update, apply.Revision = revised.MessageID, "stale"
	welcomePost(t, ws.ID, h.BaseGuide, apply, 409, nil)
	same("a stale window changed the guide")
	if waiting(t, h, "chat") == nil {
		t.Fatal("a failed save settled the suggestion")
	}
	apply.Revision, apply.Guide = g.Revision, mixGuide("Mixes", "Exports, but only files I called final.") // the owner's own edit
	welcomePost(t, ws.ID, h.BaseGuide, apply, 200, &g)
	if g.Guide.Projects[0].Description != "Exports, but only files I called final." || waiting(t, h, "chat") != nil {
		t.Fatal(g.Guide)
	}
	apply.Revision = g.Revision
	welcomePost(t, ws.ID, h.BaseGuide, apply, 410, nil)
	if decline(t, h, "chat", revised.MessageID) != 200 {
		t.Fatal("late dismissal failed")
	}
	last, err := h.store.(session.GuideUpdateStore).LatestGuideUpdate(t.Context(), "chat")
	if err != nil || last.State != session.GuideUpdateSaved {
		t.Fatal(last, err)
	}
}

func TestGuideSuggestionBelongsToTheCurrentManagersConversation(t *testing.T) {
	h, ws, _ := taughtDocuments(t)
	g := getGuide(t, h, ws.ID, 200)
	save := guideAction{Action: "save_documents_guide", Revision: g.Revision, WriteFile: true, Guide: mixGuide("Mixes", "Use Prints.")}
	now := time.Now()
	other := &workspace.Workspace{ID: "another-workspace"}
	if err := h.store.CreateWorkspace(t.Context(), &session.Workspace{ID: other.ID, Name: "Another", CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	for _, update := range []session.GuideUpdate{
		suggested(t, h, ws, "Someone else", "former", "Mixes", "Use Exports."),
		suggested(t, h, other, ws.EntryAgentName(), "elsewhere", "Mixes", "Use Exports."),
	} {
		save.Update = update.MessageID
		welcomePost(t, ws.ID, h.BaseGuide, save, 410, nil)
	}
	save.Action, save.Guide, save.WriteFile = "open_guide_folder", nil, false
	welcomePost(t, ws.ID, h.BaseGuide, save, 400, nil)
	if getGuide(t, h, ws.ID, 200).FileStatus != "new" {
		t.Fatal("a refused save wrote the guide")
	}
}

func TestOnlyTheCurrentDocumentsManagerMaySuggest(t *testing.T) {
	h, ws, _ := taughtDocuments(t)
	manager := ws.EntryAgentName()
	lead, _ := ws.FindUniqueAgentInstance(manager, "")
	teaching := func(owner, name, instance string) [2]bool {
		teaches, suggests := h.GuideTeaching(t.Context(), owner, ws.ID, name, instance)
		return [2]bool{teaches, suggests}
	}
	check := func(section, guidance string) (string, error) {
		return h.CheckGuideUpdate(t.Context(), ws.OwnerUserID, ws.ID, manager, lead.ID, section, guidance)
	}
	if teaching(ws.OwnerUserID, manager, lead.ID) != [2]bool{true, true} {
		t.Fatal("the manager can't suggest before a guide exists")
	}
	for _, wrong := range [][3]string{{"someone-else", manager, lead.ID}, {ws.OwnerUserID, "Another", lead.ID}, {ws.OwnerUserID, manager, "another"}, {ws.OwnerUserID, manager, ""}} {
		if teaching(wrong[0], wrong[1], wrong[2]) != [2]bool{} {
			t.Fatal(wrong)
		}
	}
	if title, err := check(" Client mixes ", "Use Prints."); err != nil || title != "Client mixes" {
		t.Fatal(title, err)
	}
	guide := mixGuide("Mixes", "Use Prints.")
	for _, title := range []string{"Taxes", "Papers", "Photos", "Drafts", "Travel"} {
		guide.Projects = append(guide.Projects, guideProject{title, "Ask me."})
	}
	g := getGuide(t, h, ws.ID, 200)
	welcomePost(t, ws.ID, h.BaseGuide, guideAction{Action: "save_documents_guide", Revision: g.Revision, WriteFile: true, Guide: guide}, 200, &g)
	if title, err := check("mixes", "Use Exports."); err != nil || title != "Mixes" {
		t.Fatal(title, err)
	}
	for name, bad := range map[string][2]string{
		"unchanged": {"MIXES", "Use Prints."}, "full": {"Recipes", "Ask me."}, "path": {"Mixes/final", "Use Exports."},
		"empty": {"Mixes", ""}, "long": {"Mixes", strings.Repeat("a", 241)}, "lines": {"Mixes", "Use\nExports."},
	} {
		if title, err := check(bad[0], bad[1]); err == nil {
			t.Error(name, title)
		}
	}
	// A file the owner hasn't approved is theirs to review first.
	if err := os.WriteFile(g.FilePath, mixGuide("Mixes", "Changed outside Ori.").markdown(), 0600); err != nil {
		t.Fatal(err)
	}
	if teaching(ws.OwnerUserID, manager, lead.ID) != [2]bool{true, false} {
		t.Fatal("suggested over an unapproved file")
	}
	if _, err := check("Mixes", "Use Exports."); err == nil {
		t.Fatal("suggested over an unapproved file")
	}
}

func TestAGeneralBaseTakesNoGuideSuggestion(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	welcomePost(t, ws.ID, h.BaseGuide, guideAction{Action: "preview_guide_file", Revision: g.Revision, Update: "message"}, 400, nil)
	if teaches, _ := h.GuideTeaching(t.Context(), ws.OwnerUserID, ws.ID, "Alex", guideInstance(ws, ws.OwnerUserID)); teaches {
		t.Fatal("a general Base got the Documents guidance")
	}
}
