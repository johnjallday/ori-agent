package filejanitor

import (
	"os"
	"path/filepath"
	"testing"
)

func returnFixture(t *testing.T) (*Service, string) {
	t.Helper()
	s, _, home := installedService(t)
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("USERPROFILE", home)
	root := mkdir(t, filepath.Join(home, "Documents"))
	if _, err := s.ConfirmSetup(SetupRequest{WorkspaceID: "ws-1", Path: root}); err != nil {
		t.Fatal(err)
	}
	return s, root
}
func scanDocuments(t *testing.T, s *Service) bool {
	t.Helper()
	_, created, err := s.ScanNow("ws-1", ScanSourceManual)
	if err != nil {
		t.Fatal(err)
	}
	return created
}
func returnView(t *testing.T, s *Service) ReturnReview {
	t.Helper()
	v, err := s.ReadReturnReview(t.Context(), "local", "ws-1")
	if err != nil {
		t.Fatal(err)
	}
	return v
}
func acknowledge(t *testing.T, s *Service, v ReturnReview) {
	t.Helper()
	if err := s.MarkReturnReviewed(t.Context(), "local", "ws-1", v.Scan); err != nil {
		t.Fatal(err)
	}
}
func TestReturnReviewUsesReviewedScanNotLastScanOrLastBatch(t *testing.T) {
	s, root := returnFixture(t)
	if v := returnView(t, s); v.Scan != "" {
		t.Fatal("invented legacy baseline")
	}
	agedFile(t, root, "first.pdf", 10)
	scanDocuments(t, s)
	first := returnView(t, s)
	if first.Baseline || len(first.Files) != 1 {
		t.Fatal(first)
	}
	acknowledge(t, s, first)
	agedFile(t, root, "receipt.pdf", 12)
	scanDocuments(t, s)
	unseen := returnView(t, s)
	if scanDocuments(t, s) {
		t.Fatal("deduplicated scan created a batch")
	}
	v := returnView(t, s)
	if !v.Baseline || v.EmptyFolder || v.Scan == unseen.Scan || len(v.Files) != 2 || v.Files[1].Change != "new" {
		t.Fatal(v)
	}
	if err := s.MarkReturnReviewed(t.Context(), "local", "ws-1", unseen.Scan); err == nil {
		t.Fatal("acknowledged obsolete scan")
	}
	acknowledge(t, s, v)
	if again := returnView(t, s); !again.Reviewed || again.Files[1].Change != "new" {
		t.Fatal("reopening erased comparison", again)
	}
	if _, err := s.ReadReturnReview(t.Context(), "another-owner", "ws-1"); err == nil {
		t.Fatal("foreign review disclosed")
	}
}
func TestReturnReviewEmptyPartialAndFailedScans(t *testing.T) {
	s, root := returnFixture(t)
	settings, _ := s.store.LoadSettings("ws-1")
	if err := os.Remove(filepath.Join(root, settings.FilingRootName)); err != nil {
		t.Fatal(err)
	}
	scanDocuments(t, s)
	empty := returnView(t, s)
	if !empty.EmptyFolder || empty.Partial || len(empty.Files) > 0 {
		t.Fatal(empty)
	}
	if err := os.Rename(root, root+"-gone"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.ScanNow("ws-1", ScanSourceManual); err == nil {
		t.Fatal("missing root scanned")
	}
	state, _ := s.store.LoadScanState("ws-1")
	if state.ReturnHistory.Latest.ID != empty.Scan {
		t.Fatal("failed scan replaced snapshot")
	}
	h := returnHistory{Baseline: &returnScan{Partial: true}, Latest: returnScan{Files: []returnFile{{Fingerprint: Fingerprint{Name: "maybe.pdf"}}}}}
	if h.view(ScanState{}).Files[0].Change != "unknown" {
		t.Fatal("partial baseline claimed new")
	}
}
