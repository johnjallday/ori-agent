package awayreview

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func referenceView(t *testing.T, s *Service, id string, filter ReferenceFilter) View {
	t.Helper()
	v, err := s.Do(t.Context(), "me", Request{Action: "references", Review: id, References: &filter})
	if err != nil || v.References == nil {
		t.Fatal(v, err)
	}
	return v
}

func TestReferenceCountSpansUnchangedPagesWithoutSharing(t *testing.T) {
	s, scopes, _ := connectionFixture(t)
	s.host.Assistant = nil
	for i := range referencePage {
		name := fmt.Sprintf("Plan-%d.txt", i)
		if err := os.WriteFile(filepath.Join(scopes["desktop"].Root.Path, name), []byte("Secret. Project: XYZ-91"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	reviewAll(t, s, "first", "")
	endReview(t, s)
	reviewAll(t, s, "repeat", "")
	for _, id := range []string{"first", "repeat"} {
		v := historyView(t, s, id)
		idx := v.References
		data, _ := json.Marshal(v)
		if !idx.Approved || idx.Incomplete || idx.Count != referencePage+3 || len(idx.Items) != 0 || len(v.Folders[2].Findings) != pageSize || strings.Contains(string(data), "XYZ-91") {
			t.Fatal(string(data))
		}
		v = referenceView(t, s, id, ReferenceFilter{})
		idx = v.References
		if len(v.Folders) != 0 || v.Discovery != nil || idx.Next != referencePage || len(idx.Items) != referencePage || idx.Items[0].Reference != idx.Items[1].Reference {
			t.Fatal(v)
		}
		data, _ = json.Marshal(v)
		for _, forbidden := range []string{"Secret", "Project:", "understanding", "category", "Witness", "summary"} {
			if strings.Contains(string(data), forbidden) {
				t.Fatal(string(data))
			}
		}
		tail := referenceView(t, s, id, ReferenceFilter{Offset: idx.Next}).References
		if tail.Next != 0 || len(tail.Items) != 3 || tail.Count != idx.Count {
			t.Fatal(tail)
		}
		last := tail.Items[2]
		q := ReferenceFilter{Search: "  " + strings.ToUpper(last.Filename) + "  ", Key: "desktop"}
		found := referenceView(t, s, id, q).References
		if found.Count != idx.Count || found.Matched != 1 || found.Items[0] != last {
			t.Fatal("filtered only the first page", found)
		}
		q = ReferenceFilter{Search: "oak-4", Key: "downloads"}
		if scoped := referenceView(t, s, id, q).References; scoped.Matched != 1 || scoped.Items[0].Key != "downloads" {
			t.Fatal(scoped)
		}
		if secret := referenceView(t, s, id, ReferenceFilter{Search: "Secret"}).References; secret.Matched != 0 {
			t.Fatal("searched a passage", secret)
		}
	}
}

func TestReferenceCountDistinguishesEmptyMetadataAndPartial(t *testing.T) {
	s, scope, _ := reviewFixture(t, map[string]string{"No label.txt": "OAK-413"})
	if idx := historyView(t, s, "").References; !idx.Approved || idx.Incomplete || idx.Count != 0 {
		t.Fatal(idx)
	}
	endReview(t, s)
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "partial.txt"), []byte("Ref: OAK-914. "+strings.Repeat("more ", 40000)), 0600); err != nil {
		t.Fatal(err)
	}
	reviewAgain(t, s, scope, "partial", true)
	if idx := historyView(t, s, "partial").References; !idx.Incomplete || idx.Count != 1 {
		t.Fatal(idx)
	}
	if idx := historyView(t, s, "run").References; idx.Count != 0 {
		t.Fatal("old visit acquired new file", idx)
	}
	endReview(t, s)
	reviewAgain(t, s, scope, "meta", false)
	if idx := historyView(t, s, "").References; idx.Approved || idx.Count != 0 {
		t.Fatal(idx)
	}
	if idx := referenceView(t, s, "partial", ReferenceFilter{}).References; !idx.Incomplete || idx.Count != 0 {
		t.Fatal(idx)
	}
}

func TestPrivateReferenceUsesExactCurrentFileWithoutAssistant(t *testing.T) {
	s, scopes, _ := connectionFixture(t)
	reviewAll(t, s, "first", "")
	s.host.Assistant = nil
	row := referenceView(t, s, "first", ReferenceFilter{Key: "downloads"}).References.Items[0]
	q := FileRequest{Key: row.Key, Workspace: row.Workspace, Ref: &row.Ref, Source: "reference"}
	u := inspectFile(t, s, q)[0].Understanding
	if len(u.Sources) != 1 || u.Sources["reference"].Text != "Reference: oak-413" || u.CitedReference() != row.Reference {
		t.Fatal(u)
	}
	scopes["downloads"].Instance = "replacement"
	refused(t, s, "me", q)
	if v := historyView(t, s, "first"); v.References.Count != 2 || v.Folders[1].Progress.Total != 1 {
		t.Fatal(v)
	}
	scopes["downloads"].Instance = "downloads"
	path := filepath.Join(scopes["downloads"].Root.Path, row.Filename)
	if err := os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("Reference: oak-413"), 0600); err != nil {
		t.Fatal(err)
	}
	refused(t, s, "me", q)
	if idx := referenceView(t, s, "first", ReferenceFilter{}).References; idx.Count != 2 || len(idx.Items) != 2 {
		t.Fatal(idx)
	}
}

func TestReferenceTabsKeepPrivateEvidenceSeparateFromComparison(t *testing.T) {
	s, _, _ := connectionFixture(t)
	reviewAll(t, s, "first", "")
	v := shareFolders(t, s, map[string]SharedFields{"documents": {Category: true}, "downloads": {Category: true}})
	q := Request{Action: "connections", Review: "first"}
	shared, err := s.Do(t.Context(), "me", q)
	if err != nil || shared.References != nil || shared.Folders != nil || len(shared.Discovery.Connections) != 1 {
		t.Fatal(shared, err)
	}
	data, _ := json.Marshal(shared)
	if strings.Contains(string(data), "Private.txt") || strings.Contains(string(data), "Secret") {
		t.Fatal(string(data))
	}
	old := connectionFile(t, v, "downloads")
	private := func() FileRequest {
		before := s.host.Assistant
		s.host.Assistant = func(context.Context, string) Assistant {
			t.Fatal("recipient lookup while searching")
			return Assistant{}
		}
		defer func() { s.host.Assistant = before }()
		v := referenceView(t, s, "first", ReferenceFilter{Key: "downloads"})
		if v.Discovery != nil || v.References.Count != 3 || v.References.Matched != 1 {
			t.Fatal(v)
		}
		row := v.References.Items[0]
		return FileRequest{Key: row.Key, Workspace: row.Workspace, Ref: &row.Ref, Source: "reference"}
	}
	invoice := private()
	if _, err := s.Do(t.Context(), "me", Request{Action: "withdraw", Revision: shared.Revision, Withdraw: "downloads"}); err != nil {
		t.Fatal(err)
	}
	refused(t, s, "me", old)
	if *private().Ref != *invoice.Ref || inspectFile(t, s, invoice)[0].Understanding.CitedReference() == "" {
		t.Fatal("withdrawing invalidated private access")
	}
	invoice.Source = ""
	change(t, s, invoice, FileEdit{Action: "forget"})
	refused(t, s, "me", invoice)
	if index := referenceView(t, s, "first", ReferenceFilter{}).References; index.Count != 2 {
		t.Fatal(index)
	}
}

func TestReferenceListRequiresOwnerAndSelectedReview(t *testing.T) {
	s, _, _ := reviewFixture(t, map[string]string{"Estimate.txt": "Project: OAK-413"})
	q := Request{Action: "references", Review: "run", References: &ReferenceFilter{}}
	if _, err := s.Do(t.Context(), "other", q); !errors.Is(err, ErrChanged) {
		t.Fatal(err)
	}
	for _, r := range []Request{
		{Action: "connections"},
		{Action: "connections", Review: "run", References: q.References},
		{Action: "references", References: q.References},
		{Action: "references", Review: "run"},
		{Action: "references", Review: "run", References: &ReferenceFilter{Offset: -1}},
		{Action: "references", Review: "run", References: &ReferenceFilter{Key: "other"}},
		{Action: "summary", References: q.References},
	} {
		if _, err := s.Do(t.Context(), "me", r); !errors.Is(err, ErrChanged) {
			t.Fatal(r, err)
		}
	}
}
