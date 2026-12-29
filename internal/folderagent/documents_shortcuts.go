package folderagent

import (
	"context"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/fileparser"
	"github.com/johnjallday/ori-agent/internal/folderpath"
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
	preview bool
}

type DocumentRead struct {
	Receipt   string `json:"receipt,omitempty"`
	Approval  string `json:"approval,omitempty"`
	Text      string `json:"text,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
}

func eligibleExcerpt(name string, v workspace.SourceVersion) bool {
	return v.Identity != "" && v.Bytes <= fileparser.ReviewFileBytes && v.Links == 1 && !v.Placeholder && reviewableDocumentName(name) && !strings.ContainsAny(name, "/\\")
}

func (s *Service) documentReadScope(owner, id, revision, name string) (EverydayLook, workspace.SourceVersion, error) {
	r, a, err := s.documentsSnapshot(owner, id)
	if err != nil || r.documentsSummary().Revision != revision {
		return a, workspace.SourceVersion{}, ErrWrongState
	}
	v := r.DocumentsLook.Versions[name]
	access, err := s.organizationAccess(owner, r)
	if err != nil || access.Root != a.Root || access.Binding != strings.Join([]string{a.Instance, a.Reference, a.Binding}, "\x00") || !eligibleExcerpt(name, v) {
		return a, v, ErrWrongState
	}
	if s.deps.DocumentsProtected != nil {
		for _, root := range s.deps.DocumentsProtected() {
			if folderpath.RootsOverlap(filepath.Join(a.Root, name), root) {
				return a, v, ErrWrongState
			}
		}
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
	if approval == "" {
		key, err := s.documentOffer(proof, false)
		return DocumentRead{Approval: key}, err
	}
	if !s.checkDocumentOffer(approval, proof, true) {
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
	// A receipt witnesses the exact bytes of a local read. It is never a
	// send approval. No document text is stored in the offer table.
	receipt, err := s.documentOffer(excerptProof(owner, id, revision, name, excerpt.Text), false)
	if err != nil {
		return no, err
	}
	return DocumentRead{Text: excerpt.Text, Truncated: excerpt.Truncated, Receipt: receipt}, nil
}

func excerptProof(owner, id, revision, name, text string) string {
	return scopeHash([]string{"local-excerpt", owner, id, revision, name, text})
}

func (s *Service) documentOffer(proof string, preview bool) (string, error) {
	now := s.deps.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.documentReads == nil {
		s.documentReads = make(map[string]documentReadOffer)
	}
	// Changing any of 96 checkboxes can issue a new preview. Evict an
	// old preview under pressure, never an outstanding local read.
	oldest := ""
	for key, offer := range s.documentReads {
		if !offer.expires.After(now) || offer.proof == proof {
			delete(s.documentReads, key)
		} else if offer.preview && (oldest == "" || offer.expires.Before(s.documentReads[oldest].expires)) {
			oldest = key
		}
	}
	if len(s.documentReads) >= 64 {
		if oldest == "" {
			return "", ErrUnavailable
		}
		delete(s.documentReads, oldest)
	}
	key := newToken()
	s.documentReads[key] = documentReadOffer{proof, now.Add(5 * time.Minute), preview}
	return key, nil
}

func (s *Service) checkDocumentOffer(key, proof string, consume bool) bool {
	now := s.deps.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	offer, ok := s.documentReads[key]
	if !ok || offer.proof != proof || !offer.expires.After(now) {
		return false
	}
	if consume {
		delete(s.documentReads, key)
	}
	return true
}
