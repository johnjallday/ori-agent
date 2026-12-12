package filesearch

import (
	"context"
	"strings"
	"time"
)

// HistoryEvent is never actionable. Even an exact filename match is not
// evidence that today's file is the object in a historical filing receipt.
type HistoryEvent struct {
	Name    string     `json:"name"`
	When    time.Time  `json:"when"`
	Outcome string     `json:"outcome"`
	Undone  *time.Time `json:"undone,omitempty"`
}

type HistoryLookup func(context.Context, string, WorkspaceMatch, string, string) ([]HistoryEvent, error)

func (s *Service) History(ctx context.Context, owner, source, term string) ([]HistoryEvent, error) {
	term = strings.TrimSpace(term)
	if !goodName(term) || len(term) > 512 || len(source) > 64 {
		return nil, ErrRequest
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Filing == nil {
		return nil, ErrUnavailable
	}
	ss, err := s.visibleSourcesLocked(ctx, owner)
	if err != nil {
		return nil, err
	}
	for _, v := range ss {
		if v.ID == source && v.Workspace != nil && v.State != "unavailable" {
			events, err := s.Filing(ctx, owner, *v.Workspace, v.root, term)
			if err != nil {
				return nil, ErrUnavailable
			}
			return events, nil
		}
	}
	return nil, ErrMissing
}
