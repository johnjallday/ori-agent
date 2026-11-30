//go:build darwin || linux || freebsd

package folderagent

import (
	"os"
	"testing"

	"github.com/johnjallday/ori-agent/internal/diridentity"
	"github.com/johnjallday/ori-agent/internal/foldermap"
)

func TestInterviewUsesOneSavedObservationAndRequiresMatchingRoot(t *testing.T) {
	root := t.TempDir()
	info, err := os.Lstat(root)
	if err != nil {
		t.Fatal(err)
	}
	link := GuidedDocumentsLinkPrefix + "ref"
	rec := &Record{AgentName: "Manager", AssignedLink: link, TicketID: "ticket", State: StateReported, Map: &foldermap.Map{Folders: []foldermap.Folder{{BranchWitness: diridentity.Of(info)}, {Path: "Clients/Acme"}}}}
	ask := func() (DocumentsInterview, bool) { return InterviewFromReport(rec, "Manager", link, root) }
	if q, ok := ask(); !ok || q.Folder != "" {
		t.Fatalf("sparse: %+v", q)
	}
	rec.Map.Folders = append(rec.Map.Folders, foldermap.Folder{Path: "Clients"})
	if q, ok := ask(); !ok || q.Folder != "Clients" {
		t.Fatal(q)
	}
	if _, ok := InterviewFromReport(rec, "Manager", link, t.TempDir()); ok {
		t.Fatal("different root")
	}
	rec.State = StateLooking
	if _, ok := ask(); ok {
		t.Fatal("unfinished report")
	}
}
