package personalassistant

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/followup"
	"github.com/johnjallday/ori-agent/internal/secondbrain"
)

func TestUpdateCaptureUsesWholeSelectedRevisionAndOriginalDate(t *testing.T) {
	ctx := t.Context()
	h, vault := createdHarness(t)
	s := h.service
	view, err := s.ConnectionStatus(ctx, "local")
	if err != nil {
		t.Fatal(err)
	}
	ref := view.BrowseRef
	text := "Long capture\n" + strings.Repeat("木", 3900) + "\nfinal line"
	created, err := s.CaptureForSource(ctx, "local", text, "long-note", ref)
	if err != nil {
		t.Fatal(err)
	}
	name := filepath.Base(created.Note)
	file := filepath.Join(vault, created.Note)
	if err := os.Chmod(file, 0600); err != nil {
		t.Fatal(err)
	}
	read := func() SecondBrainPreviewView {
		p, err := s.Preview(ctx, "local", "inbox", name, ref)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	p := read()
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		if p.Capture != nil {
			t.Fatal("offered edit without guarded publication")
		}
		return
	}
	if !p.Truncated || p.Capture == nil || p.Capture.Text != text {
		t.Fatal("expected full editable capture alongside clipped preview")
	}
	in := CaptureEdit{SourceRef: ref, Name: name, Revision: p.Capture.Revision, Text: "changed prose\n- [ ] added"}
	stale := in
	stale.SourceRef = strings.Repeat("0", 64)
	if !errors.Is(s.UpdateCapture(ctx, "local", stale), ErrSecondBrainBrowseStale) {
		t.Fatal("wrong connection accepted")
	}
	if err := s.UpdateCapture(ctx, "local", in); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(file); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("edit widened note permissions")
	}
	got := read()
	if got.Capture.Text != in.Text || got.Capture.Date != p.Capture.Date || got.Capture.Revision == in.Revision {
		t.Fatal("updated the wrong content, date or revision")
	}
	if err := s.UpdateCapture(ctx, "local", in); !errors.Is(err, secondbrain.ErrCaptureChanged) {
		t.Fatal("stale Ori revision", err)
	}
	in.Revision = got.Capture.Revision
	if err := os.WriteFile(file, []byte("external change"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateCapture(ctx, "local", in); !errors.Is(err, secondbrain.ErrCaptureChanged) {
		t.Fatal("external edit", err)
	}
	if b, err := os.ReadFile(file); err != nil || string(b) != "external change" {
		t.Fatal("external edit overwritten")
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateCapture(ctx, "local", in); !errors.Is(err, secondbrain.ErrCaptureChanged) {
		t.Fatal("missing note", err)
	}
	if _, err := os.Lstat(file); !os.IsNotExist(err) {
		t.Fatal("note recreated")
	}
	if all, err := h.followUps.List(ctx, followup.Filter{UserID: "local"}); err != nil || len(all) != 0 {
		t.Fatal("unexpected follow-ups after editing", err)
	}
	if len(h.tickets.made) != 0 {
		t.Fatal("edit made a ticket")
	}
}
