package folderagent

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/fileparser"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A favorite is a shortcut to a saved name, not a durable file capability.
func (d *DocumentsLook) changeFavorite(q DocumentsChoice) error {
	if len(q.Folders) != 0 || q.Name == "" {
		return ErrWrongState
	}
	i := slices.Index(d.Favorites, q.Name)
	if q.Action == "unfavorite" {
		if i < 0 {
			return ErrWrongState
		}
		d.Favorites = slices.Delete(d.Favorites, i, i+1)
		return nil
	}
	if i >= 0 || len(d.Favorites) >= 32 {
		return ErrWrongState
	}
	rows, name := d.Files, q.Name
	if parent, child, nested := strings.Cut(name, "/"); nested {
		rows, name = d.Listed[parent].Names, child
	}
	if !slices.ContainsFunc(rows, func(n ObservedName) bool { return !n.Folder && n.Name == name }) {
		return ErrWrongState
	}
	d.Favorites = append(d.Favorites, q.Name)
	return nil
}

// One local excerpt from one loose document. A first look, a favorite or a
// group can never be submitted as the approval. An offer dies on restart.
type documentReadOffer struct {
	proof   string
	expires time.Time
}

type DocumentRead struct {
	Approval  string `json:"approval,omitempty"`
	Text      string `json:"text,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
}

func (s *Service) documentReadScope(owner, id, revision, name string) (EverydayLook, workspace.SourceVersion, error) {
	r, a, err := s.documentsSnapshot(owner, id)
	if err != nil || r.documentsSummary().Revision != revision || !reviewableDocumentName(name) || strings.ContainsAny(name, "/\\") {
		return a, workspace.SourceVersion{}, ErrWrongState
	}
	v := r.DocumentsLook.Versions[name]
	access, err := s.organizationAccess(owner, r)
	if err != nil || access.Root != a.Root || access.Binding != strings.Join([]string{a.Instance, a.Reference, a.Binding}, "\x00") || v.Identity == "" || v.Bytes > fileparser.ReviewFileBytes || v.Links != 1 || v.Placeholder {
		return a, v, ErrWrongState
	}
	return a, v, nil
}

func (s *Service) ReadDocumentOnce(ctx context.Context, owner, id, revision, name, approval string) (DocumentRead, error) {
	var no DocumentRead
	a, version, err := s.documentReadScope(owner, id, revision, name)
	if err != nil || ctx.Err() != nil {
		return no, ErrWrongState
	}
	proof := documentsRef(owner, id, revision, name)
	now := s.deps.Now()
	s.mu.Lock()
	if approval == "" {
		defer s.mu.Unlock()
		if s.documentReads == nil {
			s.documentReads = make(map[string]documentReadOffer)
		}
		for key, offer := range s.documentReads {
			if !offer.expires.After(now) || offer.proof == proof {
				delete(s.documentReads, key)
			}
		}
		if len(s.documentReads) >= 64 {
			return no, ErrUnavailable
		}
		key := newToken()
		s.documentReads[key] = documentReadOffer{proof, now.Add(5 * time.Minute)}
		return DocumentRead{Approval: key}, nil
	}
	offer := s.documentReads[approval]
	delete(s.documentReads, approval)
	s.mu.Unlock()
	if offer.proof != proof || !offer.expires.After(now) {
		return no, ErrWrongState
	}
	file, err := workspace.ReadVersionedFile(a.Root, name, fileparser.ReviewFileBytes, a.Identity, version)
	if err != nil {
		return no, ErrWrongState
	}
	excerpt, err := fileparser.ExtractReviewExcerpt(ctx, name, file.Data)
	if err != nil || excerpt.Text == "" {
		return no, ErrUnavailable
	}
	if current, v, err := s.documentReadScope(owner, id, revision, name); err != nil || current != a || v != version || ctx.Err() != nil {
		return no, ErrWrongState
	}
	return DocumentRead{Text: excerpt.Text, Truncated: excerpt.Truncated}, nil
}
