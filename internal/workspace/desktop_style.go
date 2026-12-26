package workspace

import "time"

// How the person keeps their Desktop. The first one is where a person who
// never chose starts.
type desktopStyle struct {
	id, said, line string
}

// line is the exact Memory sentence. Changing one would orphan saved choices.
var desktopStyles = []desktopStyle{
	{"now", "keeping only what you’re on now", "Keep only what I am on now on the Desktop: suggest what went two weeks without a change. Never move anything automatically."},
	{"empty", "keeping it empty", "Keep the Desktop empty: suggest everything I have not kept. Never move anything automatically."},
	{"pile", "keeping your pile", "The Desktop is my pile: suggest only finished screenshots and empty folders. Never move anything automatically."},
}

func desktopStyleOf(id string) desktopStyle {
	for _, s := range desktopStyles {
		if s.id == id {
			return s
		}
	}
	return desktopStyle{}
}

// Changed within this long, a thing is still being worked on.
const desktopOnNow = 14 * 24 * time.Hour

// The groups a suggestion can be in. A folder without a suggestion stays in
// desktopFolders: it can still be reviewed one at a time, on request.
const (
	desktopShots   = "Screenshots"
	desktopQuiet   = "Untouched for two weeks"
	desktopRest    = "Everything else"
	desktopEmpty   = "Empty folders"
	desktopFolders = "Folders"
)

// suggest is the one place that decides what gets a suggestion, why, and
// through the group what may be moved or sent to Trash (desktopSelection). The
// browser only shows the result. A choice that cannot be verified suggests
// nothing that depends on it, and never takes the other choice down with it.
func (p desktopPreference) suggest(row *desktopRow, now time.Time) {
	row.Group, row.Suggest, row.Reason = "", false, ""
	changed, dated := row.entry.ModTime, "Last changed "
	if row.Folder != nil {
		row.Group = desktopFolders
		changed, dated = row.Folder.Changed, "Nothing at its top level changed since "
		if row.Folder.Protected || row.Folder.Incomplete {
			return
		}
	}
	if row.Kept || row.WorkID != "" {
		return
	}
	offer := func(group, reason string) { row.Group, row.Suggest, row.Reason = group, true, reason }
	day := changed.Local().Format("2 Jan 2006")
	switch {
	case row.Capture:
		if !p.Unavailable && changed.Before(p.screenshotCutoff(now)) {
			offer(desktopShots, dated+changed.Local().Format("2 Jan 2006, 15:04")+", more than "+p.Wait+" ago")
		}
	case row.Folder != nil && row.Folder.Empty:
		offer(desktopEmpty, "Empty: no files or folders inside")
	case p.StyleUnavailable:
	case p.Style == "empty":
		offer(desktopRest, "You keep your Desktop empty. "+dated+day)
	case p.Style == "now" && changed.Before(now.Add(-desktopOnNow)):
		offer(desktopQuiet, dated+day)
	}
}

// inUse reports recent work that has no suggestion, for the status word.
func (p desktopPreference) inUse(row *desktopRow, now time.Time) bool {
	changed, limit := row.entry.ModTime, now.Add(-desktopOnNow)
	if row.Folder != nil {
		changed = row.Folder.Changed
	}
	if row.Capture && row.WorkID == "" && !p.Unavailable {
		limit = p.screenshotCutoff(now)
	}
	return !row.Kept && !row.Suggest && !changed.Before(limit)
}
