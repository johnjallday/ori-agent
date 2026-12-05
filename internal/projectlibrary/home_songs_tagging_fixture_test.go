package projectlibrary

import (
	"fmt"
	"os"
	"strconv"
	"testing"
)

// taggingAcceptanceSongs are the home-songs-tagging acceptance demo's twenty
// songs, none with tags: six in Album One (saved most recently), eleven in
// Sketches (the three saved earliest are "ambient sketch 4", "ambient sketch
// 5" and "old sketch"; "lo-fi idea 3" says a tag of two words) and three in no
// folder, saved a year before all the others and set up.
func taggingAcceptanceSongs() []habitsSong {
	var songs []habitsSong
	for i, name := range []string{"Harbor Lights", "Glass Hours", "Paper Moons", "Low Tide", "Night Drive", "Second Wind"} {
		songs = append(songs, habitsSong{rel: "Album One/" + name, daysAgo: 2 + i})
	}
	for i, name := range []string{"sketch 1", "beat idea", "lo-fi idea 3", "piano loop", "vocal take", "drum jam",
		"sketch 7", "bass line", "ambient sketch 4", "ambient sketch 5", "old sketch"} {
		songs = append(songs, habitsSong{rel: "Sketches/" + name, daysAgo: 30 + i})
	}
	// Set up, so the list offers Open on them (song-017 to song-019).
	for i, name := range []string{"Voice Memo", "Loose Idea", "Dust Motes"} {
		songs = append(songs, habitsSong{rel: name, daysAgo: 400 + i, setUp: true})
	}
	return songs
}

// taggingScaleSongs is a Home of n songs over forty folders and the loose
// songs of three years, for the round at scale.
func taggingScaleSongs(n int) []habitsSong {
	songs := make([]habitsSong, 0, n)
	for i := range n {
		rel := fmt.Sprintf("Folder %02d/song %04d", i%40, i)
		if i%10 == 9 {
			rel = fmt.Sprintf("loose %04d", i)
		}
		songs = append(songs, habitsSong{rel: rel, daysAgo: (i * 7) % 1100})
	}
	return songs
}

// TestExportHomeSongsTaggingFixture exports the tagging round's demo Home for
// the real import API (scripts/home-songs-tagging-demo.sh): the acceptance
// library, or ORI_HOME_SONGS_TAGGING_SCALE songs. No song has tags, no
// manager is hired and no reading is confirmed.
func TestExportHomeSongsTaggingFixture(t *testing.T) {
	raw := os.Getenv("ORI_HOME_SONGS_TAGGING_SANDBOX")
	if raw == "" {
		t.Skip("disposable Music Home demo only")
	}
	songs := taggingAcceptanceSongs()
	if scale, _ := strconv.Atoi(os.Getenv("ORI_HOME_SONGS_TAGGING_SCALE")); scale > 0 {
		songs = taggingScaleSongs(scale)
	}
	exportSongsHomeFixture(t, raw, "home-songs-tagging-fixture", songs, nil)
}
