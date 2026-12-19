package awayreview

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/filesearch"
	"github.com/johnjallday/ori-agent/internal/filewords"
)

type Preference struct {
	ID         string `json:"id"`
	Pattern    string `json:"pattern"`
	Suggestion string `json:"suggestion"`
	Example    string `json:"example"`
}

type Learning struct {
	Enabled bool         `json:"enabled"`
	Locked  bool         `json:"locked,omitempty"`
	Preview string       `json:"preview,omitempty"`
	Matches []Preference `json:"matches,omitempty"`
	CanSave bool         `json:"can_save,omitempty"`
	stale   []string
}

func nameWords(path string) []string {
	name := filepath.Base(path)
	if filepath.Ext(name) == "" {
		name += ".away"
	}
	return filewords.Words(name)
}

func matchesWords(path, pattern string) bool {
	return pattern != "" && strings.Contains(" "+strings.Join(nameWords(path), " ")+" ", " "+pattern+" ")
}

// Suggest a pattern the owner could actually save, even for a numeric
// prefix, a name without a suffix, or a word beyond the byte limit.
func previewPattern(path string) string {
	words := nameWords(path)
	if leading := filewords.Leading(words); len(leading) > 0 {
		words = leading
	}
	pair := words[:min(len(words), 2)]
	if pattern := strings.Join(pair, " "); len(pattern) <= maxPatternBytes && filewords.Meaningful(pair) {
		return pattern
	}
	for _, w := range words {
		if len(w) <= maxPatternBytes && filewords.Meaningful([]string{w}) {
			return w
		}
	}
	return ""
}

const maxPatternBytes = 100

func (s *Service) preferences(ctx context.Context, owner string, scope Scope, sel Selection, d *Finding, c Choices) error {
	l := &d.Advice.Learning
	l.Locked = sel.Key == "downloads" && !c.DownloadLearning
	if err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM away_learning WHERE owner=? AND workspace=?)`, owner, scope.Workspace).Scan(&l.Enabled); err != nil {
		return err
	}
	l.Enabled = l.Enabled && !l.Locked
	if l.Enabled {
		l.Preview = previewPattern(d.Path)
		l.CanSave = l.Preview != ""
	}
	// Reading a rule is not authority to name its source. Require an exact,
	// current observation at the same depth, even on the saved records page.
	rows, err := s.db.QueryContext(ctx, `SELECT p.id,p.path,p.pattern,p.suggestion,f.version FROM away_preferences p
	 JOIN away_files f ON f.owner=p.owner AND f.scope=p.scope AND f.contents=p.contents AND f.path=p.path
	 WHERE p.owner=? AND p.scope=? AND p.contents=? AND f.result<>'' AND json_extract(f.result,'$.status')<>'skipped'
	 ORDER BY length(p.pattern) DESC,p.rowid DESC`, owner, sel.Proof, d.Contents)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	type candidate struct {
		p    Preference
		file filesearch.AwayFile
	}
	var candidates []candidate
	for rows.Next() {
		var p Preference
		var raw string
		if err := rows.Scan(&p.ID, &p.Example, &p.Pattern, &p.Suggestion, &raw); err != nil {
			return err
		}
		if !matchesWords(d.Path, p.Pattern) {
			continue
		}
		var file filesearch.AwayFile
		if err := json.Unmarshal([]byte(raw), &file); err != nil {
			return err
		}
		candidates = append(candidates, candidate{p, file})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, example := range candidates {
		if scope.Root.Current(ctx, example.file) {
			l.Matches = append(l.Matches, example.p)
		} else {
			l.stale = append(l.stale, example.p.ID)
		}
	}
	if l.Enabled && len(l.Matches) > 0 && d.Corrections["category"] == "" {
		p := l.Matches[0]
		a := d.Advice
		a.Reasons = append(a.Reasons, "Your preference suggests “"+p.Suggestion+"” because the filename contains “"+p.Pattern+"”.")
		if c.Desktop == "" && c.Destination == "" {
			a.Title = "Consider “" + p.Suggestion + "”"
		}
	}
	return nil
}

func validDecision(text string) bool {
	return strings.TrimSpace(text) != "" && utf8.RuneCountInString(text) <= 240 && strings.IndexFunc(text, unicode.IsControl) < 0
}

func changedOne(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return ErrChanged
	}
	return nil
}

// Scope, example and editable rule IDs all come from the fresh projection.
func (s *Service) editLearning(ctx context.Context, owner string, f Folder, d Finding, e FileEdit) error {
	l := d.Advice.Learning
	if e.Peer != nil || e.Field != "" || e.Value != "" {
		return ErrChanged
	}
	switch e.Action {
	case "learn", "stop-learning":
		if e.Preference != nil || l.Locked {
			return ErrChanged
		}
		if e.Action == "learn" && !l.Enabled {
			return changedOne(s.db.ExecContext(ctx, `INSERT OR IGNORE INTO away_learning VALUES(?,?)`, owner, f.Workspace))
		}
		if e.Action == "stop-learning" && l.Enabled {
			return changedOne(s.db.ExecContext(ctx, `DELETE FROM away_learning WHERE owner=? AND workspace=?`, owner, f.Workspace))
		}
	case "revise", "forget-preference":
		p := e.Preference
		if p == nil || p.Example != "" {
			return ErrChanged
		}
		for _, current := range l.Matches {
			if current.ID != p.ID {
				continue
			}
			if e.Action == "forget-preference" && p.Pattern == "" && p.Suggestion == "" {
				return changedOne(s.db.ExecContext(ctx, `DELETE FROM away_preferences WHERE owner=? AND scope=? AND id=?`, owner, f.Proof, p.ID))
			}
			if e.Action == "revise" && l.Enabled && p.valid(current.Example) {
				return changedOne(s.db.ExecContext(ctx, `UPDATE OR IGNORE away_preferences SET pattern=?,suggestion=? WHERE owner=? AND scope=? AND id=?`, p.Pattern, p.Suggestion, owner, f.Proof, p.ID))
			}
		}
	}
	return ErrChanged
}

func (p Preference) valid(example string) bool {
	return p.Example == "" && validDecision(p.Suggestion) && len(p.Pattern) <= maxPatternBytes &&
		filewords.Meaningful(strings.Fields(p.Pattern)) && matchesWords(example, p.Pattern) && p.Pattern == strings.TrimSpace(p.Pattern)
}

func (s *Service) savePreference(ctx context.Context, owner string, f Folder, d Finding, value string, p Preference) error {
	if !d.Advice.Learning.Enabled || p.ID != "" || !p.valid(d.Path) {
		return ErrChanged
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	// A missing example is hidden and cannot be edited. Allow an explicit
	// replacement of that exact pattern, never overwrite another live rule.
	for _, id := range d.Advice.Learning.stale {
		if _, err = tx.ExecContext(ctx, `DELETE FROM away_preferences WHERE id=? AND owner=? AND scope=? AND contents=? AND pattern=?`, id, owner, f.Proof, d.Contents, p.Pattern); err != nil {
			return err
		}
	}
	if err = changedOne(tx.ExecContext(ctx, `INSERT OR IGNORE INTO away_preferences(id,owner,scope,contents,path,pattern,suggestion)
	 SELECT ?,?,?,?,?,?,? WHERE (SELECT count(*) FROM away_preferences WHERE owner=? AND scope=?)<64`, uuid.NewString(), owner, f.Proof, d.Contents, d.Path, p.Pattern, p.Suggestion, owner, f.Proof)); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, putDecision, owner, f.Proof, d.Contents, d.Path, d.Path, "category", value); err != nil {
		return err
	}
	return tx.Commit()
}
