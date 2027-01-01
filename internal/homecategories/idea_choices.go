package homecategories

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
)

// Decisions are opaque host-generated keys. No draft, goal text, label, path,
// model response or access grant is copied into this record. It has its own
// revision so saving the first starter never creates a category survey.
type IdeaChoices struct {
	Revision  string            `json:"-"`
	Saved     map[string]string `json:"saved"`
	Dismissed map[string]bool   `json:"dismissed"`
}

func (s Store) ReadIdeas(ctx context.Context, scope string) (IdeaChoices, error) {
	var c IdeaChoices
	var data string
	err := s.DB.QueryRowContext(ctx, "SELECT revision,document FROM home_categories WHERE scope=?", "ideas:"+scope).Scan(&c.Revision, &data)
	if errors.Is(err, sql.ErrNoRows) {
		return IdeaChoices{Saved: map[string]string{}, Dismissed: map[string]bool{}}, nil
	}
	if err != nil {
		return c, err
	}
	if json.Unmarshal([]byte(data), &c) != nil || c.Revision == "" || c.Saved == nil || c.Dismissed == nil {
		return IdeaChoices{}, errors.New("unreadable idea choices")
	}
	return c, nil
}

// Guard both revisions in the writing statement, including the first save
// racing a scan or a decision from another tab.
func (s Store) SaveIdeas(ctx context.Context, scope, categoryRevision string, c IdeaChoices) error {
	data, err := json.Marshal(c)
	if err != nil {
		return err
	}
	const guard = "COALESCE((SELECT revision FROM home_categories WHERE scope=?),'')=?"
	var result sql.Result
	if c.Revision == "" {
		result, err = s.DB.ExecContext(ctx, "INSERT INTO home_categories(scope,revision,document) SELECT ?,?,? WHERE "+guard+" ON CONFLICT(scope) DO NOTHING", "ideas:"+scope, rand.Text(), string(data), scope, categoryRevision)
	} else {
		result, err = s.DB.ExecContext(ctx, "UPDATE home_categories SET revision=?,document=? WHERE scope=? AND revision=? AND "+guard, rand.Text(), string(data), "ideas:"+scope, c.Revision, scope, categoryRevision)
	}
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return ErrChanged
	}
	return nil
}
