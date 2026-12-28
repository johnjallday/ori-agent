package personalassistant

import (
	"context"
	"strings"
)

// MemorySelection pins one approved wording, not a browser-supplied value.
type MemorySelection struct {
	ID       string `json:"id"`
	Version  int64  `json:"version"`
	Revision string `json:"revision_id"`
}

func exportable(item KnowledgeItem) bool {
	return item.State == KnowledgeApproved && item.Prepared == nil &&
		item.Target != nil && item.Target.Kind == "memory" && item.CurrentRevisionID != "" &&
		!retiredKnowledgeSource(item.SourceKind)
}

// SelectedMemory re-reads the canonical entries for both preview and confirmation.
// Manual export does not depend on a model, a provider choice, or prompt space.
func (s *KnowledgeLearningService) SelectedMemory(ctx context.Context, userID string, selected []MemorySelection) ([]string, error) {
	if s == nil || s.store == nil || s.memory == nil {
		return nil, ErrRepairNeeded
	}
	if len(selected) == 0 || len(selected) > knowledgeMaxItems {
		return nil, ErrConflict
	}
	binding, err := s.store.resolve(ctx, userID)
	if err != nil {
		return nil, err
	}
	doc, err := s.store.Read(ctx, userID)
	if err != nil {
		return nil, err
	}
	snapshot, err := s.memory.SnapshotExact(binding.HQWorkspaceID)
	if err != nil {
		return nil, err
	}
	eligible := make(map[MemorySelection]KnowledgeItem)
	for _, item := range doc.Items {
		if exportable(item) {
			eligible[MemorySelection{item.ID, item.Version, item.CurrentRevisionID}] = item
		}
	}
	values := make([]string, 0, len(selected))
	for _, ref := range selected {
		item, ok := eligible[ref]
		if !ok {
			return nil, ErrConflict
		}
		delete(eligible, ref)
		value, unavailable := s.canonicalReviewText(ctx, binding, snapshot, item)
		if unavailable != "" || strings.TrimSpace(value) == "" {
			return nil, ErrConflict
		}
		values = append(values, value)
	}
	latest, err := s.store.Read(ctx, userID)
	if err != nil {
		return nil, err
	}
	if !latest.Present || doc.Version != latest.Version || s.store.checkBinding(ctx, binding) != nil {
		return nil, ErrConflict
	}
	return values, nil
}
