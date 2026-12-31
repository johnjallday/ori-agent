package sessionhttp

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"reflect"
	"slices"
	"strings"

	"github.com/johnjallday/ori-agent/internal/folderagent"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const (
	topicAnswered = "answered"
	topicSkipped  = "skipped"
	// topicOpen holds only a skipped follow-up. Its question is still open.
	topicOpen = "open"

	maxGuideTopics = 48
)

// A guideTopic remembers how the owner dealt with one question of a guide
// review. It is kept so the question stays quiet, never as guidance: the
// answer itself is in BASE.md, and a skipped question has none. No topic
// reaches the manager's chat, the model or Memory.
type guideTopic struct {
	Question folderagent.DocumentsQuestion `json:"question"`
	State    string                        `json:"state"`
	// Choice is the one-based choice the owner picked. FollowUp is about its
	// follow-up.
	Choice   int    `json:"choice,omitempty"`
	FollowUp string `json:"follow_up,omitempty"`
}

type storedGuideTopic struct {
	guideTopic
	Evidence folderagent.DocumentsEvidence `json:"evidence"`
}

func (t guideTopic) valid() bool {
	if !t.Question.Valid() || !slices.Contains([]string{topicAnswered, topicSkipped, topicOpen}, t.State) {
		return false
	}
	if t.FollowUp == "" {
		return t.State != topicOpen && (t.Choice == 0 || t.State == topicAnswered && t.Choice > 0 && t.Choice <= len(t.Question.Choices))
	}
	return (t.FollowUp == topicSkipped || t.FollowUp == topicAnswered && t.State == topicAnswered) && t.State != topicSkipped &&
		t.Choice > 0 && t.Choice <= len(t.Question.Choices) && t.Question.Choices[t.Choice-1].FollowUp != nil
}

func validGuideTopics(topics []guideTopic, evidence *folderagent.DocumentsEvidence) bool {
	return len(topics) <= maxGuideTopics && !slices.ContainsFunc(topics, func(t guideTopic) bool { return !t.valid() }) &&
		(evidence == nil || evidence.Valid())
}

type rowReader interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

// Topics belong to the owner, the workspace and the exact folder. A new
// manager inherits them. Another folder starts with none.
func readGuideTopics(ctx context.Context, db rowReader, owner, id, root string) ([]storedGuideTopic, error) {
	var saved, raw string
	err := db.QueryRowContext(ctx, `SELECT root, state FROM base_guide_topics WHERE owner_id=? AND base_id=?`, owner, id).Scan(&saved, &raw)
	if errors.Is(err, sql.ErrNoRows) || err == nil && saved != root {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var topics []storedGuideTopic
	if err := json.Unmarshal([]byte(raw), &topics); err != nil {
		return nil, err
	}
	return topics, nil
}

// keepsFollowUp reports whether the owner gave the same answer again to a
// question that kept its skipped follow-up quiet.
func (t guideTopic) keepsFollowUp(old guideTopic) bool {
	return t.State == topicAnswered && t.FollowUp == "" && t.Choice > 0 && old.FollowUp == topicSkipped && old.Choice > 0 &&
		t.Question.Choices[t.Choice-1].FollowUp == nil &&
		strings.EqualFold(t.Question.Choices[t.Choice-1].Name, old.Question.Choices[old.Choice-1].Name)
}

func sameMatter(a, b guideTopic) bool {
	return folderagent.SameDocumentsMatter(a.Question.Names(), b.Question.Names())
}

// settleTopics puts the owner's latest choices over the earlier ones.
func settleTopics(saved []storedGuideTopic, latest []guideTopic, evidence *folderagent.DocumentsEvidence) []storedGuideTopic {
	saved = slices.Clone(saved)
	for _, t := range latest {
		t.Question.Changed = ""
		next := storedGuideTopic{guideTopic: t}
		if i := slices.IndexFunc(saved, func(old storedGuideTopic) bool { return sameMatter(old.guideTopic, t) }); i >= 0 {
			old := saved[i]
			next.Evidence = old.Evidence
			switch {
			case t.State == topicOpen && old.State != topicOpen:
				// Nothing is saved yet, so the settled answer and what it was
				// based on stay. The skip counts only for that same answer.
				if old.State == topicAnswered && old.Choice > 0 &&
					strings.EqualFold(old.Question.Choices[old.Choice-1].Name, t.Question.Choices[t.Choice-1].Name) {
					old.Question.Choices = slices.Clone(old.Question.Choices)
					old.Question.Choices[old.Choice-1].FollowUp = t.Question.Choices[t.Choice-1].FollowUp
					old.FollowUp = topicSkipped
					saved[i] = old
				}
				continue
			case t.keepsFollowUp(old.guideTopic):
				// The follow-up was kept quiet this time. It is still skipped.
				next.Question.Choices = slices.Clone(t.Question.Choices)
				next.Question.Choices[t.Choice-1].FollowUp = old.Question.Choices[old.Choice-1].FollowUp
				next.FollowUp = topicSkipped
			}
		}
		if evidence != nil && len(evidence.Known) > 0 {
			next.Evidence = evidence.For(t.Question.Names())
		}
		saved = slices.DeleteFunc(saved, func(old storedGuideTopic) bool { return sameMatter(old.guideTopic, t) })
		saved = append(saved, next)
	}
	if extra := len(saved) - maxGuideTopics; extra > 0 {
		saved = saved[extra:]
	}
	return saved
}

// leaveOutTopics marks an answer that is no longer in the guide as skipped.
// The owner removed it, so it is unresolved, and it stays quiet until they
// come back to it. An answer under a new heading is still an answer.
func leaveOutTopics(topics []storedGuideTopic, guide *projectGuide) {
	for i := range topics {
		t := &topics[i]
		if t.State != topicAnswered || slices.ContainsFunc(guide.Projects, func(p guideProject) bool { return p.Title == t.Question.Section }) {
			continue
		}
		if at := slices.IndexFunc(guide.Projects, func(p guideProject) bool { return t.Question.SettledIn(p.Description) }); at >= 0 {
			t.Question.Section = guide.Projects[at].Title
			continue
		}
		t.State, t.Choice, t.FollowUp = topicSkipped, 0, ""
	}
}

// writeGuideTopics runs in the transaction of the save it belongs to, so an
// answer is never settled by a guide that was not saved.
func writeGuideTopics(ctx context.Context, tx *sql.Tx, ws *workspace.Workspace, g *baseGuide) error {
	if g.root == "" {
		return nil
	}
	saved, err := readGuideTopics(ctx, tx, ws.OwnerUserID, ws.ID, g.root)
	if err != nil {
		saved = nil // unreadable: replaced by what the owner just chose
	}
	topics := settleTopics(saved, g.settling, g.evidence)
	if g.publishing {
		leaveOutTopics(topics, g.Guide)
	}
	if err == nil && reflect.DeepEqual(saved, topics) {
		return nil
	}
	raw, err := json.Marshal(topics)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO base_guide_topics(owner_id,base_id,root,state) VALUES(?,?,?,?)
		ON CONFLICT(owner_id,base_id) DO UPDATE SET root=excluded.root,state=excluded.state`, ws.OwnerUserID, ws.ID, g.root, string(raw))
	return err
}

// skipGuideTopics records a dismissal at once, before any guide is saved. It
// changes neither the guide nor what the manager may use. A stale page cannot
// dismiss an answer saved since it opened.
func (h *Handler) skipGuideTopics(w http.ResponseWriter, r *http.Request, ws *workspace.Workspace, g *baseGuide, a guideAction) {
	if g.root == "" || len(a.Topics) == 0 || slices.ContainsFunc(a.Topics, func(t guideTopic) bool { return t.State == topicAnswered }) {
		_ = orihttp.RespondBadRequest(w, "Choose a question to skip.")
		return
	}
	g.settling, g.evidence = a.Topics, a.Evidence
	err := h.store.DB().InTransaction(r.Context(), func(tx *sql.Tx) error {
		var revision string
		if err := tx.QueryRowContext(r.Context(), `SELECT COALESCE((SELECT revision FROM base_guides WHERE owner_id=? AND base_id=?), '')
			FROM workspaces WHERE id=? AND owner_user_id=? AND status='active' AND version=?`,
			ws.OwnerUserID, ws.ID, ws.ID, ws.OwnerUserID, ws.Version).Scan(&revision); err != nil {
			return err
		}
		if revision != g.savedRevision {
			return sql.ErrNoRows
		}
		return writeGuideTopics(r.Context(), tx, ws, g)
	})
	if err == nil {
		g, err = h.readManagerGuide(r.Context(), ws, ws.OwnerUserID)
	}
	if errors.Is(err, sql.ErrNoRows) {
		_ = orihttp.RespondConflict(w, guideChanged)
	} else if err != nil {
		_ = orihttp.RespondInternalError(w, "Couldn’t save that you skipped this question.")
	} else {
		_ = orihttp.RespondSuccess(w, g)
	}
}

// askOnlyOpen drops the questions the owner already dealt with. Only evidence
// that really changed reopens an answer, and nothing but the owner reopens a
// skipped question. When Ori cannot tell, it asks nothing.
func (h *Handler) askOnlyOpen(ctx context.Context, owner, id string, guide *folderagent.DocumentsGuide) {
	proposed := guide.Questions
	guide.Questions = nil
	ws, err := h.workspaceTaskStore.Get(id)
	if err != nil || ws == nil || ws.ID != id || ws.OwnerUserID != owner {
		return
	}
	g, err := h.readManagerGuide(ctx, ws, owner)
	if err != nil || g.root == "" || g.topicsError != nil {
		return
	}
	for _, q := range proposed {
		if len(guide.Questions) == folderagent.MaxDocumentsQuestions {
			return
		}
		if g.open(&q, guide.Evidence) {
			guide.Questions = append(guide.Questions, q)
		}
	}
}

func (g *baseGuide) open(q *folderagent.DocumentsQuestion, evidence folderagent.DocumentsEvidence) bool {
	for _, t := range g.topics {
		if !folderagent.SameDocumentsMatter(t.Question.Names(), q.Names()) {
			continue
		}
		if t.State == topicSkipped {
			return false
		}
		if t.FollowUp == topicSkipped {
			q.Choices = slices.Clone(q.Choices)
			for i := range q.Choices {
				q.Choices[i].FollowUp = nil
			}
		}
		// The answer lived in BASE.md. Without the file there is no answer.
		if t.State != topicAnswered || g.FileStatus == "new" || g.FileStatus == "missing" {
			continue
		}
		name, candidate := evidence.Changed(q.Names(), t.Evidence)
		if name == "" {
			return false
		}
		q.Changed = "“" + name + "” holds a different kind of file since you answered this."
		if candidate {
			q.Changed = "“" + name + "” is new since you answered this."
		}
	}
	return true
}
