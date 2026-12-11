package server

import (
	"context"
	"errors"

	"github.com/johnjallday/ori-agent/internal/agenthttp"
	"github.com/johnjallday/ori-agent/internal/assistantcontext"
	"github.com/johnjallday/ori-agent/internal/foldercontext"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspacearrangement"
)

// personalAssistantConversationStore is the part of the canonical session
// store a hired-assistant conversation uses.
type personalAssistantConversationStore interface {
	CreateSession(ctx context.Context, session *session.Session) error
	GetSession(ctx context.Context, id string) (*session.Session, error)
	AddMessage(ctx context.Context, sessionID string, message *session.Message) error
	GetMessages(ctx context.Context, sessionID string) ([]session.Message, error)
	ListSessions(ctx context.Context, filter *session.SessionFilter, opts *session.ListOptions) (*session.ListResult, error)
	DeleteSession(ctx context.Context, id string) error
}

// personalAssistantConversationAdapter presents canonical Sessions as the
// hired assistant's conversations. It holds no state of its own: a
// conversation is a Session, a turn is a Message, and deleting the session
// with the existing controls deletes the conversation. Scope checks live in
// agenthttp, which decides the owner from the relationship on every request.
type personalAssistantConversationAdapter struct {
	store personalAssistantConversationStore
}

func conversationRecord(id, workspaceID, agentName, title string, count int, sess *session.Session) agenthttp.PersonalAssistantConversationRecord {
	record := agenthttp.PersonalAssistantConversationRecord{
		ID: id, WorkspaceID: workspaceID, AgentName: agentName, Title: title, MessageCount: count,
	}
	if sess != nil {
		record.UpdatedAt = sess.UpdatedAt
		record.ContextEpoch = sess.ContextEpoch
	}
	return record
}

func (a personalAssistantConversationAdapter) Create(ctx context.Context, workspaceID, agentName, title string) (agenthttp.PersonalAssistantConversationRecord, error) {
	sess := &session.Session{Title: title, AgentName: agentName, FolderID: workspaceID}
	if err := a.store.CreateSession(ctx, sess); err != nil {
		return agenthttp.PersonalAssistantConversationRecord{}, err
	}
	return conversationRecord(sess.ID, sess.FolderID, sess.AgentName, sess.Title, sess.MessageCount, sess), nil
}

func (a personalAssistantConversationAdapter) Get(ctx context.Context, id string) (agenthttp.PersonalAssistantConversationRecord, error) {
	sess, err := a.store.GetSession(ctx, id)
	if errors.Is(err, session.ErrSessionNotFound) || (err == nil && sess == nil) {
		return agenthttp.PersonalAssistantConversationRecord{}, agenthttp.ErrPersonalAssistantConversationNotFound
	}
	if err != nil {
		return agenthttp.PersonalAssistantConversationRecord{}, err
	}
	return conversationRecord(sess.ID, sess.FolderID, sess.AgentName, sess.Title, sess.MessageCount, sess), nil
}

func (a personalAssistantConversationAdapter) ReadConversationOwner(ctx context.Context, id string, owner assistantcontext.SaveOwner) (agenthttp.PersonalAssistantConversationRecord, error) {
	reader, ok := a.store.(session.AssistantConversationOwnerStore)
	if !ok {
		return agenthttp.PersonalAssistantConversationRecord{}, errors.New("canonical conversation owner reader unavailable")
	}
	sess, err := reader.ReadAssistantConversationOwner(ctx, id, owner)
	if errors.Is(err, session.ErrSessionNotFound) {
		return agenthttp.PersonalAssistantConversationRecord{}, agenthttp.ErrPersonalAssistantConversationNotFound
	}
	if errors.Is(err, session.ErrFolderContextConflict) {
		return agenthttp.PersonalAssistantConversationRecord{}, agenthttp.ErrPersonalAssistantConversationOwnerChanged
	}
	if err != nil || sess == nil {
		return agenthttp.PersonalAssistantConversationRecord{}, errors.New("canonical conversation owner unavailable")
	}
	return agenthttp.PersonalAssistantConversationRecord{ID: sess.ID, WorkspaceID: sess.FolderID, AgentName: sess.AgentName, MessageCount: sess.MessageCount, UpdatedAt: sess.UpdatedAt, ContextEpoch: sess.ContextEpoch}, nil
}

func (a personalAssistantConversationAdapter) Messages(ctx context.Context, id string) ([]agenthttp.PersonalAssistantConversationMessage, error) {
	messages, err := a.store.GetMessages(ctx, id)
	if err != nil {
		return nil, err
	}
	return folderConversationMessages(messages), nil
}

func (a personalAssistantConversationAdapter) Append(ctx context.Context, id, role, content string) (agenthttp.PersonalAssistantConversationMessage, error) {
	message := &session.Message{Role: session.MessageRole(role), Content: content}
	if err := a.store.AddMessage(ctx, id, message); err != nil {
		if errors.Is(err, session.ErrSessionNotFound) {
			return agenthttp.PersonalAssistantConversationMessage{}, agenthttp.ErrPersonalAssistantConversationNotFound
		}
		return agenthttp.PersonalAssistantConversationMessage{}, err
	}
	return agenthttp.PersonalAssistantConversationMessage{
		ID: message.ID, Role: role, Content: content, CreatedAt: message.CreatedAt,
	}, nil
}

func (a personalAssistantConversationAdapter) AppendAttributedTurn(ctx context.Context, id string, owner assistantcontext.SaveOwner, event *foldercontext.Event, revision, user, answer string, attribution *assistantcontext.Attribution) ([]agenthttp.PersonalAssistantConversationMessage, error) {
	store, ok := a.store.(session.AssistantTurnStore)
	if !ok {
		return nil, errors.New("canonical attributed turn writer unavailable")
	}
	messages, err := store.AppendAttributedTurn(ctx, id, owner, event, revision, user, answer, attribution)
	if errors.Is(err, session.ErrFolderContextConflict) {
		return nil, agenthttp.ErrPersonalAssistantFolderConflict
	}
	if errors.Is(err, session.ErrSessionNotFound) {
		return nil, agenthttp.ErrPersonalAssistantConversationNotFound
	}
	return folderConversationMessages(messages), err
}

func (a personalAssistantConversationAdapter) AppendHQTurn(ctx context.Context, id string, owner assistantcontext.SaveOwner, user, answer string, attribution *assistantcontext.Attribution, reads []session.ServerRead) ([]agenthttp.PersonalAssistantConversationMessage, error) {
	store, ok := a.store.(interface {
		AppendHQTurn(context.Context, string, assistantcontext.SaveOwner, string, string, *assistantcontext.Attribution, []session.ServerRead) ([]session.Message, error)
	})
	if !ok {
		return nil, errors.New("HQ reply writer unavailable")
	}
	messages, err := store.AppendHQTurn(ctx, id, owner, user, answer, attribution, reads)
	return folderConversationMessages(messages), err
}

// SupportsArrangementStorage reports writer wiring, not database health. Both
// proposal and clarification completion must exist before metadata is shared.
func (a personalAssistantConversationAdapter) SupportsArrangementStorage() bool {
	_, drafts := a.store.(session.AssistantArrangementStore)
	_, discussion := a.store.(session.AssistantTurnStore)
	return drafts && discussion
}

func (a personalAssistantConversationAdapter) AppendArrangementTurn(ctx context.Context, id string, owner assistantcontext.SaveOwner, event *foldercontext.Event, revision, user, answer string, attribution *assistantcontext.Attribution, record workspacearrangement.Record) ([]agenthttp.PersonalAssistantConversationMessage, error) {
	store, ok := a.store.(session.AssistantArrangementStore)
	if !ok {
		return nil, errors.New("canonical arrangement writer unavailable")
	}
	messages, err := store.AppendArrangementTurn(ctx, id, owner, event, revision, user, answer, attribution, record)
	if errors.Is(err, session.ErrFolderContextConflict) {
		return nil, agenthttp.ErrPersonalAssistantFolderConflict
	}
	if errors.Is(err, session.ErrSessionNotFound) {
		return nil, agenthttp.ErrPersonalAssistantConversationNotFound
	}
	return folderConversationMessages(messages), err
}

func (a personalAssistantConversationAdapter) ListArrangementRefs(ctx context.Context, id string, owner assistantcontext.SaveOwner) ([]agenthttp.PersonalAssistantArrangementRef, error) {
	store, ok := a.store.(session.AssistantArrangementStore)
	if !ok {
		return nil, errors.New("canonical arrangement reader unavailable")
	}
	refs, err := store.ListAssistantArrangementRefs(ctx, id, owner)
	if err != nil {
		return nil, err
	}
	out := make([]agenthttp.PersonalAssistantArrangementRef, 0, len(refs))
	for _, ref := range refs {
		out = append(out, agenthttp.PersonalAssistantArrangementRef{ID: ref.ID, MessageID: ref.MessageID, Revision: ref.Revision, State: ref.State, ContextCurrent: ref.ContextCurrent})
	}
	return out, nil
}

func (a personalAssistantConversationAdapter) ReadArrangementSummary(ctx context.Context, id string, owner assistantcontext.SaveOwner, recordID string) (*agenthttp.PersonalAssistantArrangementHistory, error) {
	store, ok := a.store.(session.AssistantArrangementStore)
	if !ok {
		return nil, errors.New("canonical arrangement reader unavailable")
	}
	saved, err := store.ReadAssistantArrangement(ctx, id, owner, recordID)
	if err != nil {
		return nil, err
	}
	summary, err := saved.Record.Summarize()
	if err != nil {
		return nil, err
	}
	return &agenthttp.PersonalAssistantArrangementHistory{Arrangement: summary, ConversationID: saved.ConversationID, MessageID: saved.MessageID, ContextCurrent: saved.ContextCurrent}, nil
}

func (a personalAssistantConversationAdapter) executionStore() (session.AssistantArrangementExecutionStore, session.AssistantArrangementStore, error) {
	execution, ok := a.store.(session.AssistantArrangementExecutionStore)
	records, readable := a.store.(session.AssistantArrangementStore)
	if !ok || !readable {
		return nil, nil, errors.New("canonical arrangement execution store unavailable")
	}
	return execution, records, nil
}

func arrangementEffect(effect session.AssistantArrangementEffect) agenthttp.PersonalAssistantArrangementEffect {
	return agenthttp.PersonalAssistantArrangementEffect{
		Operation: effect.Operation, RecordRevision: effect.RecordRevision, OfferID: effect.OfferID, MessageID: effect.MessageID, State: effect.State,
		WorkspaceID: effect.WorkspaceID, Route: effect.Route, Workspaces: effect.Workspaces, ReceiptDigest: effect.ReceiptDigest,
	}
}

func sessionArrangementEffect(effect agenthttp.PersonalAssistantArrangementEffect) session.AssistantArrangementEffect {
	return session.AssistantArrangementEffect{
		Operation: effect.Operation, RecordRevision: effect.RecordRevision, OfferID: effect.OfferID, MessageID: effect.MessageID, State: effect.State,
		WorkspaceID: effect.WorkspaceID, Route: effect.Route, Workspaces: effect.Workspaces, ReceiptDigest: effect.ReceiptDigest,
	}
}

func (a personalAssistantConversationAdapter) ReadArrangementExecution(ctx context.Context, id string, owner assistantcontext.SaveOwner, recordID string) (*agenthttp.PersonalAssistantSavedArrangement, error) {
	execution, records, err := a.executionStore()
	if err != nil {
		return nil, err
	}
	saved, err := records.ReadAssistantArrangement(ctx, id, owner, recordID)
	if err != nil {
		return nil, err
	}
	effects, err := execution.ListAssistantArrangementEffects(ctx, id, owner, recordID)
	if err != nil {
		return nil, err
	}
	out := &agenthttp.PersonalAssistantSavedArrangement{Record: saved.Record, MessageID: saved.MessageID, StateVersion: saved.StateVersion, Imported: saved.Imported, ContextCurrent: saved.ContextCurrent}
	for _, effect := range effects {
		out.Effects = append(out.Effects, arrangementEffect(effect))
	}
	return out, nil
}

func (a personalAssistantConversationAdapter) BindArrangementReview(ctx context.Context, id string, owner assistantcontext.SaveOwner, review agenthttp.PersonalAssistantArrangementReview) ([]agenthttp.PersonalAssistantConversationMessage, error) {
	execution, _, err := a.executionStore()
	if err != nil {
		return nil, err
	}
	messages, err := execution.BindAssistantArrangementReview(ctx, id, owner, session.AssistantArrangementReview{
		RecordID: review.RecordID, RecordRevision: review.RecordRevision, Operation: review.Operation, FolderRevision: review.FolderRevision, Event: review.Event,
	})
	if errors.Is(err, session.ErrFolderContextConflict) {
		return nil, agenthttp.ErrPersonalAssistantFolderConflict
	}
	if err != nil {
		return nil, err
	}
	return folderConversationMessages(messages), nil
}

func (a personalAssistantConversationAdapter) ReconcileArrangementEffect(ctx context.Context, id string, owner assistantcontext.SaveOwner, recordID string, expected, next agenthttp.PersonalAssistantArrangementEffect) error {
	execution, _, err := a.executionStore()
	if err != nil {
		return err
	}
	return execution.ReconcileAssistantArrangementEffect(ctx, id, owner, recordID, sessionArrangementEffect(expected), sessionArrangementEffect(next))
}

func (a personalAssistantConversationAdapter) DeclineArrangement(ctx context.Context, id string, owner assistantcontext.SaveOwner, recordID string, expected int64) (workspacearrangement.Record, error) {
	execution, _, err := a.executionStore()
	if err != nil {
		return workspacearrangement.Record{}, err
	}
	return execution.DeclineAssistantArrangement(ctx, id, owner, recordID, expected)
}

func (a personalAssistantConversationAdapter) DiscardUnansweredArrangementConversation(ctx context.Context, id string, owner assistantcontext.SaveOwner) error {
	store, ok := a.store.(session.AssistantArrangementCleanup)
	if !ok {
		return errors.New("guarded arrangement cleanup unavailable")
	}
	return store.DiscardUnansweredArrangementConversation(ctx, id, owner)
}

// Discard deletes a session that Create just made and whose first turn could
// not be stored, so a failed first turn leaves no empty conversation behind.
func (a personalAssistantConversationAdapter) Discard(ctx context.Context, id string) error {
	return a.store.DeleteSession(ctx, id)
}

func (a personalAssistantConversationAdapter) List(ctx context.Context, workspaceID, agentName string, limit int) ([]agenthttp.PersonalAssistantConversationRecord, error) {
	result, err := a.store.ListSessions(ctx,
		&session.SessionFilter{AgentName: agentName, FolderID: &workspaceID},
		&session.ListOptions{Limit: limit, Sort: session.SortByUpdatedDesc})
	if err != nil {
		return nil, err
	}
	if result == nil {
		return nil, nil
	}
	out := make([]agenthttp.PersonalAssistantConversationRecord, 0, len(result.Sessions))
	for _, item := range result.Sessions {
		record := conversationRecord(item.ID, item.FolderID, item.AgentName, item.Title, item.MessageCount, nil)
		record.UpdatedAt = item.UpdatedAt
		out = append(out, record)
	}
	return out, nil
}
