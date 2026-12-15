package foldermap

import "testing"

// The folder map behind Set it up and the Base card takes FL Studio and Pro
// Tools songs as projects and an app's own backup folder as none: listed, not
// walked into, not counted (fl-studio-pro-tools-songs 1, 10, 15).
func TestWalk_BackupFoldersAreListedButNoProjects(t *testing.T) {
	root := build(t,
		"Projects/A/A.flp",
		"Projects/B/B.flp",
		"Projects/C/C.flp",
		"Projects/D/D.flp",
		"Projects/Backup/A (autosave).flp",
		"Projects/Backup/Older/B (autosave).flp",
		"Sessions/One/One.ptx",
		"Sessions/One/Session File Backups/One.bak.001.ptx",
	)
	m, facts := walk(t, root)
	backup, ok := m.Folder("Projects/Backup")
	if !ok || backup.State != StateClosed || backup.IsProject() || backup.Format != "" || backup.MarkerFiles != 0 || backup.Files != 1 {
		t.Fatalf("FL Studio's backup folder: %+v", backup)
	}
	if _, walked := m.Folder("Projects/Backup/Older"); walked {
		t.Fatal("the walk went into a backup folder")
	}
	if _, walked := m.Folder("Sessions/One/Session File Backups"); walked {
		t.Fatal("the walk went into a session folder")
	}
	formats := map[string]int{}
	for _, member := range facts.Members {
		formats[member.Format]++
		if member.Name == "Backup" {
			t.Fatalf("a backup folder is a project: %+v", facts.Members)
		}
	}
	if formats["fl-studio"] != 4 || formats["pro-tools"] != 1 || len(facts.Members) != 5 {
		t.Fatalf("members by format: %v", formats)
	}
	if facts.Portfolio == nil || facts.Portfolio.Count != 5 {
		t.Fatalf("five songs of two apps make a Base: %+v", facts.Portfolio)
	}

	// A map saved before .ptx was a project walked the session folder and left
	// its backups unopened; continuing it lists the folder it sits in to tell.
	old := build(t, "Song/Song.ptx", "Song/Session File Backups/Song.bak.001.ptx")
	saved := &Map{Version: MapVersion, Folders: []Folder{{Path: "", State: StateWalked, Subfolders: 1},
		{Path: "Song", State: StateWalked, Files: 1, Subfolders: 1}, {Path: "Song/Session File Backups", State: StateUnopened}}}
	if err := Continue(old, saved, nil, Options{}); err != nil {
		t.Fatal(err)
	}
	if continued, _ := saved.Folder("Song/Session File Backups"); continued.State != StateClosed || continued.IsProject() {
		t.Fatalf("Pro Tools' backups on a continued map: %+v", continued)
	}

	// Four songs and FL Studio's backup folder are four, short of a Base.
	root = build(t, "A/A.flp", "B/B.flp", "C/C.flp", "D/D.flp", "Backup/A (autosave).flp")
	if _, facts = walk(t, root); facts.Portfolio != nil || len(facts.Members) != 4 {
		t.Fatalf("four songs and a backup folder: %+v", facts)
	}
}
