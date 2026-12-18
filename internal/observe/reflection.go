package observe

import (
	"context"
	"sort"
	"time"

	"github.com/johnjallday/ori-agent/internal/vault"
)

type reflection struct {
	Topic string   `json:"topic"`
	Week  int      `json:"week"`
	Days  []string `json:"days"`
}

// Partition local calendar days into non-overlapping seven-day windows
// ending today. Recurrence is per topic; coincidence is never a relationship.
func reflections(now time.Time, days map[string]map[string]bool) []reflection {
	var result []reflection
	for week := 0; week*7 < 90; week++ {
		byTopic := make(map[string][]string)
		for i := 6; i >= 0; i-- {
			day := now.AddDate(0, 0, -7*week-i).Format(time.DateOnly)
			for topic, seen := range days[day] {
				if seen && topics[topic] != "" {
					byTopic[topic] = append(byTopic[topic], day)
				}
			}
		}
		for topic, dates := range byTopic {
			if len(dates) >= 2 {
				result = append(result, reflection{topic, week, dates})
			}
		}
	}
	sort.Slice(result, func(i, j int) bool {
		a, b := result[i], result[j]
		if a.Week != b.Week {
			return a.Week < b.Week
		}
		if len(a.Days) != len(b.Days) {
			return len(a.Days) > len(b.Days)
		}
		return a.Topic < b.Topic
	})
	return result
}

// Memory is deliberately text-only. No source topic, supporting dates,
// original wording, or draft is passed to the Global memory journal.
type Memory interface {
	Version(ctx context.Context, hq string) (int64, error)
	Save(ctx context.Context, version int64, requestID, text string, authorize func() error) error
}

type review struct {
	id, view      string
	memoryVersion int64
	until         time.Time
}

func (s *Service) begin(v *snapshot, index int, items []reflection) (string, error) {
	if s.Memory == nil || index < 0 || index >= len(items) {
		return "", vault.ErrPermissionDenied
	}
	version, err := s.Memory.Version(v.ctx, v.HQ)
	if err != nil || version < 1 {
		return "", vault.ErrPermissionDenied
	}
	s.review = review{randomKey(), s.version(v), version, s.now().Add(5 * time.Minute)}
	return s.review.id, nil
}

func (s *Service) confirm(v *snapshot, q request) error {
	r := s.review
	if s.Memory == nil || q.Review == "" || q.Review != r.id || r.view != s.version(v) || !s.now().Before(r.until) || q.Text == "" {
		return vault.ErrAppChanged
	}
	s.review = review{}
	// Never hold the service or Vault lock over a potentially blocking
	// knowledge file lock. Re-authorize at the actual transfer instead.
	s.mu.Unlock()
	defer s.mu.Lock()
	version, err := s.Memory.Version(v.ctx, v.HQ)
	if err != nil || version != r.memoryVersion {
		return vault.ErrAppChanged
	}
	return s.Memory.Save(v.ctx, version, r.id, q.Text, func() error {
		s.mu.Lock()
		defer s.mu.Unlock()
		fresh, err := s.read(v.ctx, v.destination)
		if err != nil || r.view != s.version(fresh) || !s.now().Before(r.until) {
			return vault.ErrAppChanged
		}
		return nil
	})
}
