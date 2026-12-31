package chathttp

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type fakeTeacher struct {
	teaches, suggests bool
	asked             [4]string
}

func (f *fakeTeacher) GuideTeaching(_ context.Context, owner, id, name, instance string) (bool, bool) {
	f.asked = [4]string{owner, id, name, instance}
	return f.teaches, f.suggests
}

func (f *fakeTeacher) CheckGuideUpdate(_ context.Context, _, _, _, _, section, guidance string) (string, error) {
	if guidance == "" {
		return "", errors.New("guidance must be one line")
	}
	return "Canonical " + section, nil
}

type taughtChat struct {
	*untaggedFixture
	teacher *fakeTeacher
	store   session.HybridStore
	record  *chatTurnRecord
}

func newTaughtChat(t *testing.T) *taughtChat {
	t.Helper()
	file, err := workspace.NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home := workspace.NewWorkspace(workspace.CreateWorkspaceParams{Name: "Documents"})
	home.OwnerUserID = "local"
	if err := file.Save(home); err != nil {
		t.Fatal(err)
	}
	store, _ := setupWorkspaceToolSessionStore(t)
	now := time.Now()
	if err := store.CreateWorkspace(t.Context(), &session.Workspace{ID: home.ID, Name: home.Name, CreatedAt: now, UpdatedAt: now}); err != nil {
		t.Fatal(err)
	}
	for id, agent := range map[string]string{"first": "Lead", "other": "Someone else"} {
		if err := store.CreateSession(t.Context(), &session.Session{ID: id, Title: "Mixes", AgentName: agent, FolderID: home.ID, CreatedAt: now, UpdatedAt: now}); err != nil {
			t.Fatal(err)
		}
	}
	c := &taughtChat{teacher: &fakeTeacher{teaches: true, suggests: true}, store: store}
	c.untaggedFixture = &untaggedFixture{file: file, home: home, h: &Handler{workspaceStore: file, userProvider: userprofile.LocalUserProvider{}, sessionStore: store}}
	c.h.SetGuideTeacher(c.teacher)
	return c
}

// ask runs what ChatHandler does for a turn, after change adjusts it.
func (c *taughtChat) ask(change func(*untaggedTurn)) (*untaggedTurn, string) {
	turn := c.turn("first", "help")
	turn.route.Origin = replyOfferPanelOrigin
	if change != nil {
		change(turn)
	}
	ctx, record := withChatTurn(context.Background())
	turn.r, c.record = turn.r.WithContext(ctx), record
	teaching := c.h.guideTeachingFor(ctx, turn.r, turn.requested, turn.route, turn.who, turn.ag, turn.session)
	c.h.attachGuideUpdate(turn.r, turn.requested, turn.route, turn.who, turn.ag, turn.session, teaching)
	return turn, c.h.guideTeachingPrompt(ctx, teaching, turn.ag, turn.session)
}

func TestGuideToolOnlyInTheOwnersDrawerChatWithTheDocumentsManager(t *testing.T) {
	c := newTaughtChat(t)
	turn, prompt := c.ask(nil)
	if !toolNames(turn.ag.WorkspaceTools)["propose_guide_update"] || !strings.Contains(prompt, "propose_guide_update") {
		t.Fatal(prompt)
	}
	if c.teacher.asked != [4]string{"local", c.home.ID, "Lead", "lead-instance"} {
		t.Fatal(c.teacher.asked)
	}
	for _, rule := range []string{"ask one short question", "Never present a guess", "never gives permission to open, send, share, move or change a file", "never say BASE.md changed"} {
		if !strings.Contains(prompt, rule) {
			t.Errorf("missing %q", rule)
		}
	}
	for name, change := range map[string]func(*untaggedTurn){
		"global":       func(turn *untaggedTurn) { turn.ag.WorkspaceCopy = false },
		"other origin": func(turn *untaggedTurn) { turn.r.Header.Set("Origin", "https://example.com") },
		"ticket":       func(turn *untaggedTurn) { turn.route.TaskID = "other" },
		"no session":   func(turn *untaggedTurn) { turn.session = "" },
		"former":       func(turn *untaggedTurn) { turn.session = "other" },
		"unbound":      func(turn *untaggedTurn) { turn.ag.WorkspaceTools.SetExecutingInstanceID("") },
		"background":   func(turn *untaggedTurn) { turn.ag.WorkspaceTools.ownerHomeChat = false },
	} {
		if turn, prompt := c.ask(change); prompt != "" || toolNames(turn.ag.WorkspaceTools)["propose_guide_update"] {
			t.Errorf("leaked to %s", name)
		}
	}
	// Outside the drawer, or over a file the owner must approve first, the
	// manager follows the same rules and points to Teach.
	for name, suggests := range map[string]bool{"page": true, "unapproved": false} {
		c.teacher.suggests = suggests
		turn, prompt := c.ask(func(turn *untaggedTurn) {
			if name == "page" {
				turn.route.Origin = ""
			}
		})
		if toolNames(turn.ag.WorkspaceTools)["propose_guide_update"] || strings.Contains(prompt, "propose_guide_update") || !strings.Contains(prompt, "“Teach Lead”") {
			t.Errorf("%s: %s", name, prompt)
		}
	}
	c.teacher.teaches = false
	if _, prompt := c.ask(nil); prompt != "" {
		t.Fatal("another workspace got the Documents guidance")
	}
}

func TestGuideSuggestionIsCheckedStoredWithTheReplyAndRemembered(t *testing.T) {
	c := newTaughtChat(t)
	turn, _ := c.ask(nil)
	ctx := turn.r.Context()
	call := func(args string) error {
		_, err := turn.ag.WorkspaceTools.guideUpdateTool().Call(ctx, args)
		return err
	}
	if call(`{"section":"mixes","guidance":" "}`) == nil {
		t.Fatal("an empty change was accepted")
	}
	c.teacher.suggests = false
	if call(`{"section":"mixes","guidance":"Use Exports."}`) == nil {
		t.Fatal("the guide changed hands during the turn")
	}
	c.teacher.suggests = true
	if err := call(`{"section":"mixes","guidance":" Use Exports. "}`); err != nil {
		t.Fatal(err)
	}
	if call(`{"section":"other","guidance":"Something else."}`) == nil {
		t.Fatal("two suggestions in one reply")
	}
	c.h.storeMessageInSession(ctx, "first", "user", "No, clients get Exports.")
	c.h.storeMessageInSession(ctx, "first", "assistant", "Got it.")
	payload := attachReplyRecord(ctx, map[string]any{})
	update, ok := payload["guide_update"].(*session.GuideUpdate)
	if !ok || update.MessageID != payload["message_id"] || update.WorkspaceID != c.home.ID || update.Section != "Canonical mixes" || update.Guidance != "Use Exports." {
		t.Fatal(payload)
	}
	updates := c.store.(session.GuideUpdateStore)
	if _, prompt := c.ask(nil); strings.Contains(prompt, "dismissed") {
		t.Fatal(prompt)
	}
	if done, err := updates.DeclineGuideUpdate(ctx, "first", update.MessageID); !done || err != nil {
		t.Fatal(done, err)
	}
	if _, prompt := c.ask(nil); !strings.Contains(prompt, `dismissed your last suggestion for "Canonical mixes": "Use Exports."`) {
		t.Fatal(prompt)
	}

	// A reply the host had to write itself, or an empty one, carries none.
	for _, content := range []string{"Host sentence.", "  "} {
		turn, _ := c.ask(nil)
		ctx := turn.r.Context()
		if _, err := turn.ag.WorkspaceTools.guideUpdateTool().Call(ctx, `{"section":"mixes","guidance":"Use Finals."}`); err != nil {
			t.Fatal(err)
		}
		if strings.TrimSpace(content) != "" {
			c.record.dropOffer()
		}
		c.h.storeMessageInSession(ctx, "first", "assistant", content)
		if got := attachReplyRecord(ctx, map[string]any{}); got["guide_update"] != nil {
			t.Fatal(content, got)
		}
	}
	if last, err := updates.LatestGuideUpdate(t.Context(), "first"); err != nil || last.MessageID != update.MessageID {
		t.Fatal(last, err)
	}
	if !onlyReplyOffer([]llm.ToolCall{{Name: "propose_guide_update"}}) {
		t.Fatal("the text beside a suggestion is the reply")
	}
}
