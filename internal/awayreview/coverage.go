package awayreview

import (
	"context"
	"database/sql"
	"errors"
)

type Progress struct {
	Total       int    `json:"total"`
	Remaining   int    `json:"remaining"`
	Reused      int    `json:"reused"`
	Incomplete  int    `json:"incomplete"`
	Warning     string `json:"warning,omitempty"`
	Unavailable int    `json:"unavailable,omitempty"`
	Stale       int    `json:"stale,omitempty"`
}

func (s *Service) coverage(ctx context.Context, owner, id string, f *Folder) error {
	var p Progress
	err := s.db.QueryRowContext(ctx, `SELECT problem,unavailable FROM away_coverage WHERE owner=? AND scope=? AND run=?`, owner, f.Proof, id).Scan(&p.Warning, &p.Unavailable)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if p.Warning == revoked {
		f.Problem = revoked
		return nil
	}
	err = s.db.QueryRowContext(ctx, `SELECT count(*),count(*) FILTER(WHERE priority<?),count(*) FILTER(WHERE reused),count(*) FILTER(WHERE priority=?) FROM away_files WHERE owner=? AND scope=? AND run=?`, finished, retryNextTime, owner, f.Proof, id).Scan(&p.Total, &p.Remaining, &p.Reused, &p.Incomplete)
	if err != nil {
		return err
	}
	f.Progress = &p
	return nil
}
