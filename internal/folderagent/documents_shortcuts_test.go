package folderagent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDocumentShortcutsNeverAuthorizeReadsAndOneTimeApprovalCannotReplay(t *testing.T) {
	l, a, v := documentsFixture(t, "Invoices")
	s, ctx := l.svc, t.Context()
	file := filepath.Join(a.Root, "Invoices", "bill.txt")
	if err := os.WriteFile(file, []byte("private"), 0o600); err != nil {
		t.Fatal(err)
	}
	apply := func(q DocumentsChoice) (DocumentsSummary, error) {
		q.Revision = v.Revision
		return s.ChooseDocuments(ctx, a.Owner, a.WorkspaceID, q)
	}
	fav := DocumentsChoice{Action: "favorite", Name: "Invoices/bill.txt"}
	if _, err := apply(fav); err == nil {
		t.Fatal("favorite outside report")
	}
	var err error
	v, err = apply(DocumentsChoice{Action: "list", Folders: []string{"Invoices"}})
	if err != nil {
		t.Fatal(err)
	}
	v, err = apply(fav)
	if err != nil || len(v.Favorites) != 1 {
		t.Fatal(err)
	}
	if _, err := apply(fav); err == nil {
		t.Fatal("duplicate favorite")
	}
	fav.Action = "unfavorite"
	v, err = apply(fav)
	if err != nil || len(v.Favorites) != 0 {
		t.Fatal(err)
	}
	if _, err := s.ReadDocumentOnce(ctx, a.Owner, a.WorkspaceID, v.Revision, fav.Name, ""); err == nil {
		t.Fatal("favorite became read access")
	}
}

func TestDocumentExcerptRequiresCurrentVersionBindingAndUnusedApproval(t *testing.T) {
	l, a, _ := documentsFixture(t)
	s, ctx := l.svc, t.Context()
	file := filepath.Join(a.Root, "bill.txt")
	if err := os.WriteFile(file, []byte("private"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Take a fresh witnessed snapshot containing the loose file.
	_, err := s.deps.Store.Update(a.WorkspaceID, func(r *Record) error { m, e := s.listDocumentsRoot(r, a.Root); r.Map = m; return e })
	if err != nil {
		t.Fatal(err)
	}
	v, err := s.DocumentsFirstLook(a.Owner, a.WorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	read := func(key string) (DocumentRead, error) {
		return s.ReadDocumentOnce(ctx, a.Owner, a.WorkspaceID, v.Revision, "bill.txt", key)
	}
	if _, err := read(""); err == nil {
		t.Fatal("listing became a read grant")
	}
	s.deps.DocumentsAccess = func(owner, id string) (DocumentsAccess, error) {
		return DocumentsAccess{Root: a.Root, Lead: a.Agent, Binding: strings.Join([]string{a.Instance, a.Reference, a.Binding}, "\x00")}, nil
	}
	offer, err := read("")
	if err != nil || offer.Text != "" || offer.Approval == "" {
		t.Fatal(offer, err)
	}
	got, err := read(offer.Approval)
	if err != nil || got.Text != "private" {
		t.Fatal(got, err)
	}
	if _, err := read(offer.Approval); err == nil {
		t.Fatal("approval reused")
	}
	offer, err = read("")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("different"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := read(offer.Approval); err == nil {
		t.Fatal("replacement read")
	}
}
