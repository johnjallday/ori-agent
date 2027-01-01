package folderdigest

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/diridentity"
)

// Bounds for one look across a home folder. The depth is Scan's own: a place
// is read as deep as a folder a person picks. The limit is for the whole
// survey, and the entry cap for one place, so one huge folder cannot use up
// every other folder's turn.
const (
	SurveyMaxEntries = 20000
	// SurveyLimit is the one time limit of a survey.
	SurveyLimit = 20 * time.Second
	// SurveyPatience is how long, in all, a survey waits for listings that do
	// not answer. macOS holds a listing back while it asks the person about
	// Desktop, Documents or Downloads, so that time is not charged to the limit.
	SurveyPatience = 2 * time.Minute
	// surveyGrace is how long a listing may take before it counts as waiting.
	surveyGrace = time.Second
)

// SurveyLevels is how many folders deep, counting the place itself, a survey
// lists. Anything further down is reported as not looked at.
const SurveyLevels = DefaultMaxDepth + 1

// SurveyEnd says why a survey ended before it had looked everywhere.
type SurveyEnd string

const (
	SurveyComplete SurveyEnd = ""
	SurveyStopped  SurveyEnd = "stopped"
	SurveyTimedOut SurveyEnd = "limit"
)

// SurveyState says how far one place was read. The states are never merged:
// an unread folder is not an empty one.
type SurveyState string

const (
	SurveyRead       SurveyState = "read"
	SurveyPartial    SurveyState = "partial"
	SurveyRefused    SurveyState = "refused"
	SurveyUnanswered SurveyState = "unanswered"
	SurveyMissing    SurveyState = "missing"
	SurveyInCloud    SurveyState = "cloud"
	SurveyPassedOver SurveyState = "passed" // a root that is one of Skip's
	SurveyDepthLimit SurveyState = "depth"
	SurveyEntryLimit SurveyState = "entries"
	SurveyOtherDrive SurveyState = "drive"
	SurveyChanged    SurveyState = "changed"
)

var (
	errSurveyEnded      = errors.New("folderdigest: the survey ended")
	errSurveyUnanswered = errors.New("folderdigest: the listing did not answer")
)

// SurveyRoot is a folder the caller already offers and wants read as itself.
// The folders directly inside it are places of their own.
type SurveyRoot struct{ Key, Path string }

// SurveyProgress is what a survey is doing. Folder is a name, never a path.
type SurveyProgress struct {
	Folder      string
	Done, Total int
	// Waiting says the folder's listing has not answered for a while, as when
	// macOS is asking the person about it.
	Waiting bool
}

// SurveyOptions tunes one survey. Zero values take the bounds above.
type SurveyOptions struct {
	Roots []SurveyRoot
	// SelectedOnly lists just Roots. Never list home, detect installed apps or
	// infer additional roots. Keep ordinary file types for local grouping.
	SelectedOnly bool
	// NamesOnly lists selected roots and their immediate folders without
	// collecting file information or walking any child.
	NamesOnly bool
	// Expected pins an explicitly picked Home child across the chooser and scan.
	Expected map[string]string
	// Skip holds folders that are passed over wherever they are found: the
	// host's own. They are compared by identity, never by name.
	Skip       []string
	Limit      time.Duration
	Patience   time.Duration
	MaxEntries int
	Progress   func(SurveyProgress)

	grace    time.Duration
	list     func(string) ([]os.DirEntry, error)
	dataless func(os.FileInfo) bool
}

// Holding is one kind of project a place holds, and how many. Project files
// are counted by the file; a kind marked by its folder, by the folder.
type Holding struct {
	Shape  Shape
	Format string
	Count  int
	// Words says it from the host table: "12 code projects".
	Words string
}

// SurveyFolder is a folder directly inside a place.
type SurveyFolder struct {
	Name  string
	Holds []Holding
}

// SurveyPlace is one folder a survey came to: a root, a folder directly in the
// home folder, or a folder directly inside a root.
type SurveyPlace struct {
	// Key is the root's key, "" for every other place.
	Key  string
	Name string
	Path string
	// In is the key of the root the place sits in, "" for one in the home.
	In       string
	Identity string
	State    SurveyState
	// Unlisted says the folder itself was never listed, so that it holds
	// nothing known was not found out.
	Unlisted bool
	// Elsewhere says a root does not lie directly in the home folder: it is on
	// another disk or deeper down, or it is the home folder itself.
	Elsewhere bool
	Holds     []Holding
	// For selected locations, the root's own clues exclude its children.
	Direct    []Holding
	FileTypes map[string]int
	// Counts from the existing root listing only. These are filename hints,
	// never an eligibility check or a request to open the files.
	LooseFiles, Screenshots int
	// Inside are the folders directly inside a place in the home folder, without
	// those that could not be listed. A root's are places of their own.
	Inside []SurveyFolder
	// Empty says the folder was listed and holds nothing visible.
	Empty bool
	// Newest is the latest change seen among what Holds counts.
	Newest time.Time
}

// Projects is how many projects of every kind the place holds.
func (p SurveyPlace) Projects() int {
	total := 0
	for _, holding := range p.Holds {
		total += holding.Count
	}
	return total
}

// SurveyLeftOut is what a survey did not look at.
type SurveyLeftOut struct {
	Library, Hidden, Cloud, Links, Drives, Deeper bool
	// Refused counts folders the system would not list, at any level.
	Refused int
	// Unfinished counts places that were not read, or not to their end.
	Unfinished int
}

// Survey is one look across a home folder: names and counts, and nothing that
// was opened.
type Survey struct {
	Places []SurveyPlace
	// Only the local Categories review uses directory-level diagnostics.
	Gaps map[SurveyState]*SurveyGap `json:"-"`
	// Nothing counts the folders directly in the home folder that were read and
	// hold nothing the table recognizes.
	Nothing int
	LeftOut SurveyLeftOut
	Apps    []InstalledApp
	End     SurveyEnd
}

type SurveyGap struct {
	Paths []string
	More  bool
}

// Bound the saved detail for large trees. For cloud files retain only the
// enclosing directory, never individual file names or raw OS errors.
func (v *surveyor) gap(reason SurveyState, path string) {
	if !v.opts.SelectedOnly || path == "" {
		return
	}
	if v.out.Gaps == nil {
		v.out.Gaps = make(map[SurveyState]*SurveyGap)
	}
	g := v.out.Gaps[reason]
	if g == nil {
		g = &SurveyGap{}
		v.out.Gaps[reason] = g
	}
	if slices.Contains(g.Paths, path) {
		return
	}
	if len(g.Paths) >= 100 {
		g.More = true
		return
	}
	g.Paths = append(g.Paths, path)
}

func newSurveyor(ctx context.Context, home string, opts SurveyOptions) (*surveyor, error) {
	if opts.NamesOnly && !opts.SelectedOnly {
		return nil, errors.New("folder name discovery requires selected locations")
	}
	info, err := os.Lstat(home)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, ErrNotDirectory
	}
	if opts.Limit <= 0 {
		opts.Limit = SurveyLimit
	}
	if opts.Patience <= 0 {
		opts.Patience = SurveyPatience
	}
	if opts.MaxEntries <= 0 {
		opts.MaxEntries = SurveyMaxEntries
	}
	if opts.grace <= 0 {
		opts.grace = surveyGrace
	}
	if opts.list == nil && !opts.SelectedOnly {
		opts.list = os.ReadDir
	}
	if opts.dataless == nil {
		opts.dataless = isDatalessFolder
	}
	if opts.Progress == nil {
		opts.Progress = func(SurveyProgress) {}
	}
	v := &surveyor{ctx: ctx, opts: opts, start: time.Now(), home: info, device: device(info), seen: map[string]bool{diridentity.Of(info): true}}
	skipPaths := opts.Skip
	if !opts.SelectedOnly {
		skipPaths = append(ApplicationDirectories(home), skipPaths...)
	}
	for _, path := range skipPaths {
		if skip, statErr := os.Stat(path); statErr == nil && !os.SameFile(skip, info) {
			v.skip = append(v.skip, skip)
		}
	}
	return v, nil
}

// HomeFolderChoices lists only the immediate eligible directories. No
// child listings, filename clues or application inventory are collected.
func HomeFolderChoices(ctx context.Context, home string, skip []string) ([]SurveyPlace, error) {
	v, err := newSurveyor(ctx, home, SurveyOptions{
		SelectedOnly: true, Skip: append(ApplicationDirectories(home), skip...),
	})
	if err != nil {
		return nil, err
	}
	v.opts.list = selectedListing(home, v.home)
	entries, err := v.read(home)
	if err != nil {
		return nil, err
	}
	places := v.places(entries, home, true)
	if info, err := os.Lstat(home); err != nil || !os.SameFile(info, v.home) {
		return nil, fs.ErrPermission
	}
	return places, ctx.Err()
}

// SurveyHome looks across home for folders worth adding. It is Scan's walk run
// over each place in turn, under one limit: the same markers, skips, links and
// placeholders, and no file is opened. Cancelling ctx ends it with what it has.
// Only a home folder that cannot be listed is an error.
func SurveyHome(ctx context.Context, home string, opts SurveyOptions) (Survey, error) {
	v, err := newSurveyor(ctx, home, opts)
	if err != nil {
		return Survey{}, err
	}
	info := v.home
	var entries []os.DirEntry
	if !opts.SelectedOnly {
		entries, err = v.read(home)
		if errors.Is(err, errSurveyEnded) {
			return v.finish(), nil
		}
		if err != nil {
			return Survey{}, err
		}
		v.out.Apps = DetectInstalledApps(home)
	}

	roots := make([]os.FileInfo, len(opts.Roots))
	for i, root := range opts.Roots {
		if root.Path == "" {
			continue
		}
		if rootInfo, statErr := os.Lstat(root.Path); statErr == nil && rootInfo.IsDir() {
			if opts.SelectedOnly && os.SameFile(rootInfo, info) {
				continue
			}
			roots[i] = rootInfo
			v.seen[diridentity.Of(rootInfo)] = true
		}
	}
	places := v.places(entries, home, true)
	v.progress.Total = len(opts.Roots) + len(places)
	listed := make(map[string]bool)
	for i, root := range opts.Roots {
		if opts.SelectedOnly {
			if v.over() {
				for _, pending := range opts.Roots[i:] {
					v.gap(SurveyPartial, pending.Path)
				}
				break
			}
			if id := directoryid.At(root.Path); id != "" {
				if listed[id] {
					continue
				}
				listed[id] = true
			}
		}
		v.root(root, roots[i])
	}
	for _, place := range places {
		v.place(place, nil)
	}
	return v.finish(), nil
}

type surveyor struct {
	ctx      context.Context
	opts     SurveyOptions
	start    time.Time
	waited   time.Duration
	home     os.FileInfo
	device   string
	skip     []os.FileInfo
	seen     map[string]bool
	progress SurveyProgress
	timedOut bool
	out      Survey
}

// over reports whether the survey was stopped or its limit has passed.
func (v *surveyor) over() bool {
	if v.ctx.Err() != nil {
		return true
	}
	if time.Since(v.start)-v.waited > v.opts.Limit {
		v.timedOut = true
	}
	return v.timedOut
}

func (v *surveyor) finish() Survey {
	switch {
	case v.ctx.Err() != nil:
		v.out.End = SurveyStopped
	case v.timedOut:
		v.out.End = SurveyTimedOut
	}
	return v.out
}

// read lists one folder. The listing runs beside the survey, because macOS
// holds it back while it asks the person: the survey can then say it is
// waiting, leave when it is stopped, and give up when nobody answers. A listing
// left behind ends by itself once it is answered.
func (v *surveyor) read(dir string) ([]os.DirEntry, error) {
	if v.over() {
		return nil, errSurveyEnded
	}
	type listing struct {
		entries []os.DirEntry
		err     error
	}
	answer := make(chan listing, 1)
	list := v.opts.list
	go func() {
		entries, err := list(dir)
		answer <- listing{entries, err}
	}()
	timer := time.NewTimer(v.opts.grace)
	defer timer.Stop()
	select {
	case got := <-answer:
		return got.entries, got.err
	case <-v.ctx.Done():
		return nil, errSurveyEnded
	case <-timer.C:
	}
	since := time.Now()
	defer func() {
		v.waited += time.Since(since)
		v.report(v.progress.Folder, false)
	}()
	v.report(v.progress.Folder, true)
	timer.Reset(max(v.opts.Patience-v.waited, 0))
	select {
	case got := <-answer:
		return got.entries, got.err
	case <-v.ctx.Done():
		return nil, errSurveyEnded
	case <-timer.C:
		return nil, errSurveyUnanswered
	}
}

func (v *surveyor) report(folder string, waiting bool) {
	v.progress.Folder, v.progress.Waiting = folder, waiting
	v.opts.Progress(v.progress)
}

// packageExtensions mark folders macOS shows as one file: applications, plug-ins
// and other apps' libraries. A survey never goes into one.
var packageExtensions = map[string]bool{
	".app": true, ".appex": true, ".bundle": true, ".framework": true, ".plugin": true, ".xpc": true, ".pkg": true,
	".component": true, ".vst": true, ".vst3": true, ".aaxplugin": true, ".band": true, ".rtfd": true, ".playground": true,
	".photoslibrary": true, ".photolibrary": true, ".musiclibrary": true, ".tvlibrary": true, ".imovielibrary": true,
	".fcpbundle": true, ".sparsebundle": true,
}

// admit decides whether a folder an entry names may be entered at all, and
// notes what was passed over. It stats the folder and nothing in it. unseen says
// the folder holds something of the person's that was not looked at.
func (v *surveyor) admit(dir string, entry os.DirEntry) (admitted, unseen bool) {
	if v.opts.SelectedOnly && IsGeneratedDirectory(entry.Name()) {
		return false, false
	}
	if packageExtensions[strings.ToLower(filepath.Ext(entry.Name()))] {
		return false, false
	}
	info, err := entry.Info()
	if err != nil || !info.IsDir() {
		if v.opts.NamesOnly {
			v.gap(stateFor(err), filepath.Join(dir, entry.Name()))
		}
		return false, false
	}
	if v.opts.dataless(info) {
		v.out.LeftOut.Cloud = true
		v.gap(SurveyInCloud, filepath.Join(dir, entry.Name()))
		return false, true
	}
	if device(info) != v.device {
		v.out.LeftOut.Drives = true
		v.gap(SurveyOtherDrive, filepath.Join(dir, entry.Name()))
		return false, true
	}
	if v.skipped(info) {
		return false, false
	}
	if identity := diridentity.Of(info); identity != "" {
		if v.seen[identity] {
			return false, false
		}
		v.seen[identity] = true
	}
	return true, false
}

// IsGeneratedDirectory covers unambiguous tooling and archive artifacts.
// General names like bin, logs or Projects may be useful to the person.
func IsGeneratedDirectory(name string) bool {
	switch name {
	case "__pycache__", "__MACOSX", "node_modules":
		return true
	}
	return false
}

func (v *surveyor) skipped(info os.FileInfo) bool {
	return slices.ContainsFunc(v.skip, func(skip os.FileInfo) bool { return os.SameFile(skip, info) })
}

func (v *surveyor) identity(path string) string {
	if v.opts.SelectedOnly {
		return directoryid.Generation(path)
	}
	return directoryid.At(path)
}

// places lists the folders of one listing that are places, by Scan's rules for
// what it goes into. home is true for the home folder's own listing.
func (v *surveyor) places(entries []os.DirEntry, dir string, home bool) []SurveyPlace {
	var found []SurveyPlace
	for _, entry := range entries {
		name := entry.Name()
		switch {
		case entry.Type()&os.ModeSymlink != 0:
			v.out.LeftOut.Links = v.out.LeftOut.Links || home
			continue
		case v.opts.NamesOnly && !entry.IsDir():
			continue
		case strings.HasSuffix(name, ".icloud"):
			v.out.LeftOut.Cloud = true
			v.gap(SurveyInCloud, dir)
			continue
		case !entry.IsDir():
			continue
		case strings.HasPrefix(name, "."):
			v.out.LeftOut.Hidden = v.out.LeftOut.Hidden || home
			continue
		case IsSkippedFolder(name):
			v.out.LeftOut.Library = v.out.LeftOut.Library || home && name == "Library"
			continue
		case IsProjectBundle(name):
			continue
		}
		if ok, _ := v.admit(dir, entry); ok {
			// Taken before the place is read: what is there later may be another.
			path := filepath.Join(dir, name)
			found = append(found, SurveyPlace{Name: name, Path: path, Identity: v.identity(path)})
		}
	}
	return found
}

// selectedListing confines every listing to the selected directory, even
// if a subfolder is replaced with a symlink after admission. Open inside
// read's cancellable operation: a permission prompt can delay OpenRoot too.
func selectedListing(path string, expected os.FileInfo) func(string) ([]os.DirEntry, error) {
	return func(dir string) ([]os.DirEntry, error) {
		rel, err := filepath.Rel(path, dir)
		if err != nil || !filepath.IsLocal(rel) {
			return nil, fs.ErrPermission
		}
		root, err := os.OpenRoot(path) // #nosec G304 G703 -- selected host location, checked by identity before listing
		if err != nil {
			return nil, err
		}
		defer func() { _ = root.Close() }()
		info, err := root.Stat(".")
		if err != nil || !os.SameFile(info, expected) {
			return nil, fs.ErrPermission
		}
		child, err := root.Lstat(rel)
		if err != nil || !child.IsDir() {
			return nil, fs.ErrPermission
		}
		return fs.ReadDir(root.FS(), filepath.ToSlash(rel))
	}
}

// root reads a folder the caller already offers: what lies directly in it, and
// every folder in it as a place of its own.
func (v *surveyor) root(root SurveyRoot, info os.FileInfo) {
	place := SurveyPlace{Key: root.Key, Name: filepath.Base(root.Path), Path: root.Path, State: SurveyMissing}
	defer func() { v.progress.Done++ }()
	parent, statErr := os.Stat(filepath.Dir(root.Path))
	place.Elsewhere = statErr != nil || !os.SameFile(parent, v.home)
	if info == nil {
		v.gap(SurveyMissing, root.Path)
		v.out.Places = append(v.out.Places, place)
		return
	}
	place.Identity = v.identity(root.Path)
	if expected := v.opts.Expected[root.Path]; expected != "" && place.Identity != expected {
		v.gap(SurveyChanged, root.Path)
		place.Unlisted = true
		v.out.Places = append(v.out.Places, place)
		return
	}
	if v.skipped(info) {
		v.gap(SurveyPassedOver, root.Path)
		place.State = SurveyPassedOver
		v.out.Places = append(v.out.Places, place)
		return
	}
	if v.opts.dataless(info) {
		// Listing it would make the system download it.
		place.State = SurveyInCloud
		v.gap(SurveyInCloud, root.Path)
		v.out.LeftOut.Cloud = true
		v.out.Places = append(v.out.Places, place)
		return
	}
	if v.opts.list == nil {
		v.opts.list = selectedListing(root.Path, info)
		defer func() { v.opts.list = nil }()
	}
	v.report(place.Name, false)
	entries, err := v.read(root.Path)
	t := &tally{survey: v}
	if err != nil {
		t.unread(root.Path, err)
		place.State, place.Unlisted = stateFor(err), true
		if place.State != SurveyRefused {
			v.out.LeftOut.Unfinished++
		}
		v.out.Places = append(v.out.Places, place)
		return
	}
	place.Empty = !anyVisible(entries)
	if !v.opts.NamesOnly && (root.Key == "desktop" || root.Key == "downloads") {
		for _, entry := range entries {
			name := entry.Name()
			if !entry.Type().IsRegular() || strings.HasPrefix(name, ".") || strings.HasSuffix(name, ".icloud") {
				continue
			}
			place.LooseFiles++
			if root.Key == "desktop" && IsScreenshotName(name) {
				place.Screenshots++
			}
		}
	}
	// A root is a place to keep things in, whatever lies loose in it: one stray
	// package.json does not close Documents as a project of its own.
	var held map[string]bool
	if !v.opts.NamesOnly {
		t.enter(root.Path, entries)
		held = t.frames[len(t.frames)-1]
		if v.opts.SelectedOnly {
			place.Direct, place.FileTypes = holdings(t.total), t.fileTypes
		}
	}
	index := len(v.out.Places)
	v.out.Places = append(v.out.Places, place)
	place.State = SurveyRead
	// The folders are on the root's own disk, which need not be the home's.
	home := v.device
	v.device = device(info)
	for _, child := range v.places(entries, root.Path, false) {
		if v.opts.SelectedOnly && v.over() {
			place.State = SurveyPartial
			v.gap(SurveyPartial, root.Path)
			break
		}
		child.In = root.Key
		if v.opts.NamesOnly {
			// The name itself is the complete observation. In particular a
			// library's presets or a project's data never consume scan budget.
			if child.Identity == "" || v.identity(child.Path) != child.Identity {
				v.gap(SurveyChanged, child.Path)
				place.State = SurveyPartial
				continue
			}
			child.State = SurveyRead
			v.out.Places = append(v.out.Places, child)
			continue
		}
		child = v.place(child, held)
		for _, holding := range child.Holds {
			t.add(holding.Shape, holding.Format, "", holding.Count, child.Newest)
		}
		if child.State != SurveyRead {
			place.State = SurveyPartial
		}
	}
	v.device = home
	if v.opts.SelectedOnly && v.identity(root.Path) != place.Identity {
		v.gap(SurveyChanged, root.Path)
		// The displayed path no longer names the folder that was read.
		v.out.Places = v.out.Places[:index+1]
		place.State, place.Unlisted = SurveyPartial, true
	}
	place.Holds, place.Newest = holdings(t.total), t.newest
	v.out.Places[index] = place
}

// place walks one place with Scan's own walk and records what it holds.
func (v *surveyor) place(place SurveyPlace, parent map[string]bool) SurveyPlace {
	if place.In == "" {
		defer func() { v.progress.Done++ }()
	}
	v.report(place.Name, false)
	t := &tally{survey: v, frames: []map[string]bool{parent}, names: place.In == ""}
	s := &scanner{opts: Options{MaxEntries: v.opts.MaxEntries}.withDefaults(), start: v.start, tally: t}
	err := s.walk(place.Path, 0, nil, nil, true, "")
	switch {
	case err != nil:
		t.unread(place.Path, err)
		place.State, place.Unlisted = stateFor(err), true
	case s.partialReason != "" || t.missed:
		place.State = SurveyPartial
		if s.partialReason == PartialTime {
			v.gap(SurveyPartial, place.Path)
		}
	default:
		place.State = SurveyRead
	}
	if v.opts.SelectedOnly && v.identity(place.Path) != place.Identity {
		v.gap(SurveyChanged, place.Path)
		place.State, place.Unlisted = SurveyPartial, true
	}
	v.out.LeftOut.Deeper = v.out.LeftOut.Deeper || t.deeper
	place.Holds, place.Newest = holdings(t.total), t.newest
	place.FileTypes = t.fileTypes
	for i, name := range t.inside {
		place.Inside = append(place.Inside, SurveyFolder{Name: name, Holds: holdings(t.byChild[i])})
	}
	switch {
	case s.partialReason != "" || t.cut:
		v.out.LeftOut.Unfinished++
	case place.State != SurveyRead: // refused, wholly or in part
	case place.In == "" && len(place.Holds) == 0 && !t.unseen:
		v.out.Nothing++
	}
	v.out.Places = append(v.out.Places, place)
	return place
}

func stateFor(err error) SurveyState {
	switch {
	case errors.Is(err, fs.ErrPermission):
		return SurveyRefused
	case errors.Is(err, errSurveyUnanswered):
		return SurveyUnanswered
	case errors.Is(err, fs.ErrNotExist):
		return SurveyMissing
	}
	return SurveyPartial
}

func anyVisible(entries []os.DirEntry) bool {
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), ".") {
			return true
		}
	}
	return false
}

// device is the volume part of a folder's identity ("" where there is none).
func device(info os.FileInfo) string {
	volume, _, _ := strings.Cut(diridentity.Of(info), ":")
	return volume
}

type holdingKey struct {
	shape  Shape
	format string
}

type holdingCount struct {
	count int
	label string
}

type holdingCounts map[holdingKey]holdingCount

// tally counts one place's projects while Scan's walk goes through it.
type tally struct {
	survey *surveyor
	// frames hold, for each folder the walk is inside, the project formats that
	// lie directly in it: an app's backup folder is known by what surrounds it.
	frames []map[string]bool
	// names records the folders directly inside the place, with what they hold.
	names     bool
	inside    []string
	byChild   []holdingCounts
	total     holdingCounts
	fileTypes map[string]int
	newest    time.Time
	// unseen says something in the place is only in the cloud or on another drive.
	unseen bool
	deeper bool
	// missed says a folder in the place was not listed; cut, that it was not
	// because the system refused it.
	missed, cut bool
}

func (t *tally) unread(dir string, err error) {
	t.missed = true
	t.survey.gap(stateFor(err), dir)
	// Only the place is entered: the folder that was not listed is the one just
	// admitted directly inside it.
	if last := len(t.inside) - 1; t.names && len(t.frames) == 2 && last >= 0 {
		t.inside, t.byChild = t.inside[:last], t.byChild[:last]
	}
	if errors.Is(err, fs.ErrPermission) {
		t.survey.out.LeftOut.Refused++
	} else {
		t.cut = true
	}
}

func (t *tally) add(shape Shape, format, label string, count int, newest time.Time) {
	key := holdingKey{shape, format}
	note := func(counts *holdingCounts) {
		if *counts == nil {
			*counts = holdingCounts{}
		}
		held := (*counts)[key]
		held.count += count
		if held.label == "" {
			held.label = label
		}
		(*counts)[key] = held
	}
	note(&t.total)
	if len(t.byChild) > 0 {
		note(&t.byChild[len(t.byChild)-1])
	}
	if newest.After(t.newest) {
		t.newest = newest
	}
}

// admit is asked before the walk goes into a folder.
func (t *tally) admit(dir string, entry os.DirEntry, depth int) bool {
	ok, unseen := t.survey.admit(dir, entry)
	t.unseen = t.unseen || unseen
	if !ok {
		return false
	}
	if depth == 0 && t.names {
		t.inside = append(t.inside, entry.Name())
		t.byChild = append(t.byChild, nil)
	}
	return true
}

// enter counts what one folder's listing says it holds, and reports whether the
// walk goes on into it. A folder marked as a project by the folder itself (a
// repository, a vault, a manuscript) is one project, and its insides are its
// own; an app's backup folder holds none. Every enter has its leave.
func (t *tally) enter(dir string, entries []os.DirEntry) bool {
	held := map[string]bool{}
	type project struct {
		marker Marker
		when   time.Time
	}
	var projects []project
	var folder *project
	for _, entry := range entries {
		if entry.Type()&os.ModeSymlink != 0 {
			continue
		}
		if strings.HasSuffix(entry.Name(), ".icloud") {
			t.survey.gap(SurveyInCloud, dir)
			t.unseen, t.survey.out.LeftOut.Cloud = true, true
			continue
		}
		if t.survey.opts.SelectedOnly && entry.Type().IsRegular() && !strings.HasPrefix(entry.Name(), ".") {
			ext := strings.ToLower(filepath.Ext(entry.Name()))
			if ext != "" && len(ext) <= 12 {
				if t.fileTypes == nil {
					t.fileTypes = make(map[string]int)
				}
				t.fileTypes[ext]++
			}
		}
		marker, ok := MatchMarker(entry.Name(), entry.IsDir())
		if !ok {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		if marker.ProjectFormat == "" {
			if folder == nil || markerRank(marker) < markerRank(folder.marker) {
				folder = &project{marker, info.ModTime()}
			}
			continue
		}
		if strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		if isDataless(info) || t.survey.opts.dataless(info) {
			t.survey.gap(SurveyInCloud, dir)
			t.unseen, t.survey.out.LeftOut.Cloud = true, true
			continue
		}
		if !entry.IsDir() && !info.Mode().IsRegular() {
			continue
		}
		held[marker.ProjectFormat] = true
		projects = append(projects, project{marker, info.ModTime()})
	}
	var parent map[string]bool
	if len(t.frames) > 0 {
		parent = t.frames[len(t.frames)-1]
	}
	t.frames = append(t.frames, held)
	if IsBackupFolder(filepath.Base(dir), held, parent) {
		return false
	}
	for _, found := range projects {
		t.add(found.marker.Shape, found.marker.ProjectFormat, found.marker.Label, 1, found.when)
	}
	if folder == nil || len(projects) > 0 {
		return true
	}
	t.add(folder.marker.Shape, "", folder.marker.Label, 1, folder.when)
	if t.names && len(t.frames) == 2 {
		for _, inside := range entries {
			if !inside.IsDir() || strings.HasPrefix(inside.Name(), ".") || IsSkippedFolder(inside.Name()) || IsProjectBundle(inside.Name()) {
				continue
			}
			// The same names as anywhere else: what a survey passes over is not
			// named because it lies in a project.
			if ok, _ := t.survey.admit(dir, inside); ok {
				t.inside = append(t.inside, inside.Name())
				t.byChild = append(t.byChild, nil)
			}
		}
	}
	return false
}

func (t *tally) leave() { t.frames = t.frames[:len(t.frames)-1] }

// holdings puts the largest kind first, in the table's words.
func holdings(counts holdingCounts) []Holding {
	var out []Holding
	for key, held := range counts {
		out = append(out, Holding{Shape: key.shape, Format: key.format, Count: held.count, Words: holdingWords(key, held)})
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Count != b.Count {
			return a.Count > b.Count
		}
		if a.Shape != b.Shape {
			return a.Shape < b.Shape
		}
		return a.Format < b.Format
	})
	return out
}

// holdingWords names a kind from the host table alone: the app a format belongs
// to, the setup or blueprint of a shape, else the marker's own label.
func holdingWords(key holdingKey, held holdingCount) string {
	noun := held.label
	if app := ProjectFormatAppName(key.format); app != "" {
		noun = app + " project"
	} else if row, ok := CapabilityForShape(key.shape); ok && key.format == "" {
		switch {
		case row.Builtin != nil:
			noun = row.Builtin.DisplayName
		case row.Blueprint.Label != "":
			noun = strings.ToLower(row.Blueprint.Label[:1]) + row.Blueprint.Label[1:]
		case noun == "" && len(row.Markers) > 0:
			noun = row.Markers[0].Label
		}
	}
	return plural(held.count, noun)
}

// SurveyWords is what a place holds in one line: its two largest kinds.
func SurveyWords(holds []Holding) string {
	switch len(holds) {
	case 0:
		return ""
	case 1:
		return holds[0].Words
	}
	return fmt.Sprintf("%s and %s", holds[0].Words, holds[1].Words)
}

// RankPlaces orders places with Rank: the most recently changed first, then the
// most projects, then by path.
func RankPlaces(places []SurveyPlace) []SurveyPlace {
	candidates := make([]Candidate, len(places))
	byPath := make(map[string]SurveyPlace, len(places))
	for i, place := range places {
		candidates[i] = Candidate{Name: place.Path, NewestModTime: place.Newest, FileCount: place.Projects()}
		byPath[place.Path] = place
	}
	out := make([]SurveyPlace, 0, len(places))
	for _, candidate := range Rank(candidates) {
		out = append(out, byPath[candidate.Name])
	}
	return out
}

var desktopCapture = regexp.MustCompile(`(?i)^(screenshot|screen shot)[ _-]\d{4}[-_](0[1-9]|1[0-2])[-_](0[1-9]|[12]\d|3[01])( at |[ _-])([01]?\d|2[0-3])[.:_-][0-5]\d[.:_-][0-5]\d([ \x{202F}]?[ap]m)?( \(\d+\))?\.(png|jpe?g|heic)$`)

// IsScreenshotName matches the timestamped capture names the Desktop workbench
// recognizes. Age, file type and protection checks belong to the live review.
func IsScreenshotName(name string) bool { return desktopCapture.MatchString(name) }
