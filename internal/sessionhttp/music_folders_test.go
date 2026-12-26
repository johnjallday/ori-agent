package sessionhttp

import (
	"encoding/json"
	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMusicPlacesUsesOnlyReviewedREAPERCountsWithoutRepeatingTheParent(t *testing.T) {
	holds := []folderdigest.Holding{{Shape: folderdigest.ShapeAudio, Format: "reaper", Count: 3}, {Shape: folderdigest.ShapeAudio, Format: "logic", Count: 2}}
	survey := folderdigest.Survey{Places: []folderdigest.SurveyPlace{
		{Path: "/docs", Key: "documents", Identity: "a", State: folderdigest.SurveyRead, Holds: holds},
		{Path: "/docs/Albums", In: "documents", Identity: "b", State: folderdigest.SurveyPartial, Holds: holds},
		{Path: "/never", Identity: "c", State: folderdigest.SurveyRefused, Holds: holds},
		{Path: "/unlisted", Identity: "d", Unlisted: true, State: folderdigest.SurveyRead, Holds: holds},
		{Path: "/other", Identity: "e", State: folderdigest.SurveyRead, Holds: holds[1:]},
		{Path: "/unknown", State: folderdigest.SurveyRead, Holds: holds},
	}}
	scan := newEverydayScan(survey)
	if len(scan.music) != 1 || scan.music[0].path != "/docs/Albums" || scan.music[0].songs != 3 {
		t.Fatalf("unexpected suggestions: %+v", scan.music)
	}
	raw, err := json.Marshal(scan)
	if err != nil || strings.Contains(string(raw), "/docs/Albums") {
		t.Fatal("scan disclosed a Music path")
	}
	survey.End = folderdigest.SurveyStopped
	if len(musicPlaces(survey)) != 0 {
		t.Fatal("kept suggestions from a stopped scan")
	}
}

func TestMusicFolderSelectionCannotChangeOwnerBaseOrDirectory(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "Albums")
	if err := os.Mkdir(dir, 0750); err != nil {
		t.Fatal(err)
	}
	p := musicFolder{owner: "me", home: "home", Key: "choice", Path: dir, identity: directoryid.At(dir)}
	if path, id, err := p.PortfolioRoot(t.Context(), "me", "choice", "home"); err != nil || path != dir || id == "" {
		t.Fatal("selection unavailable", err)
	}
	for _, parts := range [][3]string{{"other", "choice", "home"}, {"me", "new", "home"}, {"me", "choice", "other"}} {
		if _, _, err := p.PortfolioRoot(t.Context(), parts[0], parts[1], parts[2]); err == nil {
			t.Fatal("wrong selection accepted")
		}
	}
	if err := os.Rename(dir, dir+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(dir, 0750); err != nil {
		t.Fatal(err)
	}
	if _, _, err := p.PortfolioRoot(t.Context(), "me", "choice", "home"); err == nil {
		t.Fatal("replacement directory accepted")
	}
}
