package sessionhttp

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestBaseGroupReviewBindsOnlySelectedNamesAndMembership(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	var keys []string
	for _, title := range []string{"Wood", "Wood", "Private", "https://example.org", "See /private/home", "www.example.com", "private-client.ai?token=abc", "private-client.ai", "See private-client.design"} {
		id := uuid.NewString()
		keys = append(keys, "note:"+id)
		if code, _, _ := postCollected(t, h, ws.ID, map[string]string{"id": id, "kind": "idea", "title": title, "text": "secret"}); code != 200 {
			t.Fatal(code)
		}
	}
	welcomePost(t, ws.ID, h.BaseGuide, guideAction{Action: "pause", Revision: g.Revision, Step: 1, Preferences: &basePreferences{Purpose: "secret draft"}}, 200, &g)
	a := guideAction{Action: "group_preview", Revision: g.Revision, Organize: &groupRequest{}}
	call := func(status int, out any) { t.Helper(); welcomePost(t, ws.ID, h.BaseGuide, a, status, out) }
	call(503, nil)
	calls, pin := 0, "original"
	h.SetWelcomePlanner(func(id, manager string) WelcomePlanner {
		return WelcomePlanner{Provider: "local", Model: "m", Pin: pin, Send: func(_ context.Context, instructions, payload string) (string, error) {
			calls++
			if id != ws.ID || manager != g.Manager || instructions != groupInstructions(2) || payload != `["Wood","Wood"]` {
				t.Fatalf("unreviewed payload: %s", payload)
			}
			return `["A","B"]`, nil
		}}
	})
	var review groupReview
	call(200, &review)
	if len(review.Labels) != 3 || review.Provider != "local" || review.Model != "m" || calls != 0 {
		t.Fatalf("review: %+v", review)
	}
	a.Organize.Snapshot = review.Snapshot
	a.Organize.Selection = keys[:2]
	call(200, &review)
	a.Action = "group_suggest"
	a.Review = review.Review
	a.Organize.Selection = keys[1:3]
	call(409, nil)
	a.Organize.Selection = keys[:2]
	pin = "changed"
	call(409, nil)
	pin = "original"
	var result groupRequest
	call(200, &result)
	if calls != 1 || len(result.Groups) != 2 {
		t.Fatal("wrong request count or proposal")
	}
	a.Action = "group_apply"
	a.Organize.Groups = result.Groups
	a.Organize.Proof = result.Proof
	a.Organize.Groups[0], a.Organize.Groups[1] = result.Groups[1], result.Groups[0]
	call(409, nil)
	a.Organize.Groups[0], a.Organize.Groups[1] = result.Groups[1], result.Groups[0]
	a.Organize.Groups[0].Name = "Renamed"
	c, _ := h.readCollection(t.Context(), ws.OwnerUserID, ws.ID)
	if len(c.Groups) > 0 {
		t.Fatal("applied before confirmation")
	}
	call(200, nil)
	call(409, nil)
	c, err := h.readCollection(t.Context(), ws.OwnerUserID, ws.ID)
	if err != nil || !reflect.DeepEqual(c.Groups, map[string]string{keys[0]: "Renamed", keys[1]: "B"}) || calls != 1 {
		t.Fatalf("changed excluded or wrong group: %+v %v", c, err)
	}
	if got := getGuide(t, h, ws.ID, 200); got.Draft == nil || got.Draft.Purpose != "secret draft" {
		t.Fatal("lost draft")
	}
}

func TestBaseGroupBoundaries(t *testing.T) {
	var labels []groupLabel
	var keys []string
	for range 21 {
		key := uuid.NewString()
		keys = append(keys, key)
		labels = append(labels, groupLabel{key, "File", "Same name"})
	}
	if selectedGroupTitles(labels, keys) != nil || len(selectedGroupTitles(labels, keys[:20])) != 20 || selectedGroupTitles(labels, []string{keys[0], keys[0]}) != nil {
		t.Fatal("selection limit or duplicate key")
	}
	if got := parseGroups(`["A","B","a"]`); len(got) != 2 || !reflect.DeepEqual(got[0].Items, []int{1, 3}) {
		t.Fatal("positional membership lost")
	}
	for _, raw := range []string{`["A"]`, `["A","B","C"]`, `["A",""]`, `["A",null]`, `["A","B"] trailing`, strings.Repeat("x", WelcomeReplyBytes+1)} {
		if membershipProof("abc", parseGroups(raw), 2) != "" {
			t.Fatal("accepted invalid plan")
		}
	}
}

func TestBaseGroupSuggestionRechecksAfterSend(t *testing.T) {
	h, ws, g := newGuidedBase(t)
	id := uuid.NewString()
	if code, _, _ := postCollected(t, h, ws.ID, map[string]string{"id": id, "kind": "idea", "title": "First"}); code != 200 {
		t.Fatal(code)
	}
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		return WelcomePlanner{Provider: "local", Model: "m", Pin: "m", Send: func(ctx context.Context, _, _ string) (string, error) {
			if err := h.store.DeleteNote(ctx, id); err != nil {
				t.Fatal(err)
			}
			return `["One"]`, nil
		}}
	})
	a := guideAction{Action: "group_preview", Revision: g.Revision, Organize: &groupRequest{}}
	var p groupReview
	welcomePost(t, ws.ID, h.BaseGuide, a, 200, &p)
	a.Action, a.Review = "group_suggest", p.Review
	a.Organize.Snapshot, a.Organize.Selection = p.Snapshot, p.Selection
	welcomePost(t, ws.ID, h.BaseGuide, a, 409, nil)
}

func TestBaseGroupLabelsFollowRoomTagPrecedence(t *testing.T) {
	h, ws, _ := newGuidedBase(t)
	id := uuid.NewString()
	note := &session.WorkspaceNote{ID: id, WorkspaceID: ws.ID, Name: "Plan", Tags: []string{session.NoteTagBaseResource, session.NoteTagBaseIdea}}
	if err := h.store.CreateNote(t.Context(), note); err != nil {
		t.Fatal(err)
	}
	labels, _, err := h.groupLabels(t.Context(), ws)
	if err != nil || len(labels) != 1 || labels[0].Kind != "Note" || labels[0].Key != "note:"+id {
		t.Fatalf("wrong note: %+v %v", labels, err)
	}
}

func TestBaseGroupRefusesRelinkEvenWithSameFolderName(t *testing.T) {
	h, base, g := newGuidedBase(t)
	id := uuid.NewString()
	original := testProjectFolder(t, t.TempDir(), "Atlas", "go.mod")
	replacement := testProjectFolder(t, t.TempDir(), "Atlas", "go.mod")
	if err := h.workspaceTaskStore.Update(base.ID, func(w *workspace.Workspace) error {
		return w.AddDirectoryReference(workspace.DirectoryReference{ID: id, Name: "Atlas", Path: original, BaseProjectMarker: "Go module"})
	}); err != nil {
		t.Fatal(err)
	}
	h.SetWelcomePlanner(func(string, string) WelcomePlanner {
		return WelcomePlanner{Provider: "test", Model: "one", Pin: "pin", Send: func(context.Context, string, string) (string, error) { t.Fatal("sent after relink"); return "", nil }}
	})
	ws, err := h.workspaceTaskStore.Get(base.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err = h.saveCollection(t.Context(), ws, baseCollection{Interest: "code", Stars: map[string]bool{id: true}, Groups: map[string]string{"folder:" + id: "Work"}}); err != nil {
		t.Fatal(err)
	}
	a := guideAction{Action: "group_preview", Revision: g.Revision, Organize: &groupRequest{}}
	var p groupReview
	welcomePost(t, base.ID, h.BaseGuide, a, 200, &p)
	if len(p.Selection) != 1 {
		t.Fatalf("review %+v", p)
	}
	if err = h.workspaceTaskStore.Update(base.ID, func(w *workspace.Workspace) error {
		dir, err := w.GetDirectoryReference(id)
		if err != nil {
			return err
		}
		dir.Path = replacement
		return w.UpdateDirectoryReference(*dir)
	}); err != nil {
		t.Fatal(err)
	}
	a.Action, a.Review = "group_suggest", p.Review
	a.Organize.Snapshot, a.Organize.Selection = p.Snapshot, p.Selection
	welcomePost(t, base.ID, h.BaseGuide, a, 409, nil)
	ws, err = h.workspaceTaskStore.Get(base.ID)
	if err != nil {
		t.Fatal(err)
	}
	ref, err := ws.GetDirectoryReference(id)
	if err != nil || ref.BaseItemID() == id || ref.BaseProjectMarker != "" {
		t.Fatal("old identity survived relink")
	}
	next, err := h.reviewGroups(t.Context(), ws, &g, groupRequest{})
	if err != nil || len(next.Selection) != 1 || next.Selection[0] != "folder:"+ref.BaseItemID() || next.collection.Stars[ref.BaseItemID()] || next.collection.Groups[next.Selection[0]] != "" {
		t.Fatalf("inherited old collection: %v %+v", err, next)
	}
}
