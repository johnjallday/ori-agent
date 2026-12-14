package projectlibrary

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"time"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
)

// Filling a sheet's rows through an app plugin's declared operation
// (docs/architecture/home-sheet.md). The host resolves each row's file from its
// own listing, holds it open through the call and checks it again afterwards;
// every returned cell passes the column's declared type and limits. Only a
// reviewed plugin's filler is ever called: there is no operating-system sandbox
// on the plugin process, so the reviewed list is the gate.

const (
	// maxFillCallBytes and maxFillBytes bound the listed size of one call and of
	// one fill.
	maxFillCallBytes int64 = 64 << 20
	fillCallTimeout        = 60 * time.Second
	// maxFillFolderEntries is the most entries of one row's folder the host lists
	// again to find its dated file.
	maxFillFolderEntries = 5000
)

// maxFillBytes is a variable so a test can lower it.
var maxFillBytes int64 = 4 << 30

// FillCaller calls one plugin's declared filler with the host's input and
// returns its output after the host's schema, size and time checks.
type FillCaller func(ctx context.Context, installed plugin.InstalledPlugin, input json.RawMessage) (json.RawMessage, error)

var (
	errFillAuthority = errors.New("the Base's consent or the fed folder changed")
	// errFillCall means a call failed or answered outside the contract: its rows
	// failed this time and nothing from it is kept.
	errFillCall = errors.New("the filler's call failed")
	// errFillBytes means the fill has reached its size limit.
	errFillBytes = errors.New("the fill reached its size limit")
)

// filler is one reviewed, enabled plugin's filler for one Home's sheet. Its
// fields are unexported and fillersFrom is the only way to one, so no other path
// reaches a call.
type filler struct {
	plugin  plugin.InstalledPlugin
	batch   int
	skill   string
	columns []string
}

// fillersFrom are the fillers the host may call for a Home's sheet, by format:
// installed plugins that are enabled, on the reviewed list, and declare a filler
// for exactly this Home, program and sheet schema. When two declare one format
// the first by plugin name fills it.
func fillersFrom(installed []plugin.InstalledPlugin, scope Scope, sheet *homesheet.Declaration) map[string]filler {
	fillers := map[string]filler{}
	if sheet == nil {
		return fillers
	}
	sorted := append([]plugin.InstalledPlugin(nil), installed...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Name < sorted[j].Name })
	for _, candidate := range sorted {
		if !plugin.DeclaresSheetFill(candidate) {
			continue
		}
		if _, reviewed := reviewedintegration.ForPlugin(candidate.Name); !reviewed {
			continue
		}
		ref := candidate.WorkspaceSurfaces.SheetFill
		batch := plugin.SheetFillBatchFiles(candidate)
		if batch < 1 || ref.Home.ProviderPluginID != scope.ProviderID || ref.Home.ProgramID != scope.ProgramID ||
			ref.Home.SheetSchemaVersion != sheet.SchemaVersion {
			continue
		}
		var columns []string
		for _, id := range ref.Columns {
			if column, declared := sheet.Column(id); declared && columnSaved(column) {
				columns = append(columns, id)
			}
		}
		if len(columns) == 0 {
			continue
		}
		for _, format := range ref.Formats {
			if _, taken := fillers[format]; !taken {
				fillers[format] = filler{plugin: candidate, batch: min(batch, plugin.SheetFillMaxFilesPerCall), skill: ref.Skill, columns: columns}
			}
		}
	}
	return fillers
}

// fillRow is one row of a fill: an entry, the observation that dates it, and,
// once resolved, its dated file. An entry with several project files is still
// one row: its dated file is read first, as the row; its other files are read
// after every row's dated file, each standing in a call as a copy of the row
// (Other).
type fillRow struct {
	EntryID        string
	RootID         string
	Relative       string
	FolderIdentity string
	Format         string
	Alternates     []string
	SavedAt        time.Time
	File           FactsSource
	// Dated says the file that dates the row is to be read. Others says its
	// other project files are; Held are those that already hold numbers, by
	// name, which are not read again.
	Dated, Others bool
	Held          []string
	// Other marks a copy of the row that stands for one of its other files:
	// File is that file, and what it gives is kept beside the row's own facts,
	// numbers only.
	Other bool
}

// groups are the consent groups, of those given, this filler has a column in.
func (f filler) groups(sheet *homesheet.Declaration, of []string) []string {
	var groups []string
	for _, id := range f.columns {
		column, _ := sheet.Column(id)
		if slices.Contains(of, column.ConsentGroup) && !slices.Contains(groups, column.ConsentGroup) {
			groups = append(groups, column.ConsentGroup)
		}
	}
	return groups
}

// rowsToFill are the kept entries with a project file that has no saved value
// yet for one of the groups (the file that dates the entry, or, for the details
// group, one of its other files) and whose format a filler of that group
// covers, newest first. No folder is read.
func rowsToFill(doc Document, inactive map[string]bool, fillers map[string]filler, sheet *homesheet.Declaration, groups []string) []fillRow {
	roots := activeRoots(doc, inactive)
	var rows []fillRow
	for _, entry := range doc.KeptEntries() {
		dated := datedObservation(entry, roots)
		if dated == nil || dated.Project != nil { // a project folder is never read inside
			continue
		}
		with, covered := fillers[dated.Format]
		if !covered {
			continue
		}
		wanted := with.groups(sheet, groups)
		row := fillRow{EntryID: entry.ID, RootID: dated.RootID, Relative: dated.RelativeFolder,
			FolderIdentity: dated.FileIdentity, Format: dated.Format, Alternates: slices.Clone(dated.Alternates),
			SavedAt: dated.FileModifiedAt}
		row.Dated = len(wanted) > 0 && groupsWanted(*dated, wanted)
		row.Others = slices.Contains(wanted, homesheet.GroupDetails) && otherFilesWanted(*dated)
		if !row.Dated && !row.Others {
			continue
		}
		for _, held := range dated.OtherFacts {
			row.Held = append(row.Held, held.ReadFrom.File)
		}
		rows = append(rows, row)
	}
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if a.RootID != b.RootID {
			return a.RootID < b.RootID
		}
		if a.Format != b.Format {
			return a.Format < b.Format
		}
		return a.SavedAt.After(b.SavedAt)
	})
	return rows
}

// activeRoots are the document's fed folders that are neither revoked nor
// inactive, by ID.
func activeRoots(doc Document, inactive map[string]bool) map[string]bool {
	roots := make(map[string]bool, len(doc.Roots))
	for _, root := range doc.Roots {
		if root.RevokedAt == nil && !inactive[root.ID] {
			roots[root.ID] = true
		}
	}
	return roots
}

// datedObservation is the usable observation of an entry, in an active fed
// folder, whose file was saved last: the one that dates the entry. Nil when the
// entry has none.
func datedObservation(entry Entry, roots map[string]bool) *Observation {
	var dated *Observation
	for i := range entry.Observations {
		observed := &entry.Observations[i]
		if !roots[observed.RootID] || !usableObservation(*observed) {
			continue
		}
		if dated == nil || observed.FileModifiedAt.After(dated.FileModifiedAt) {
			dated = observed
		}
	}
	return dated
}

// otherFilesWanted says a usable, dated observation has another project file
// with no numbers yet and room to keep them. It counts names only (no folder is
// read): its project files less the one that dates it, against the files that
// hold numbers. A file past the cap is never wanted.
func otherFilesWanted(observed Observation) bool {
	if !usableObservation(observed) || observed.FileModifiedAt.IsZero() || len(observed.OtherFacts) >= maxOtherFileFacts {
		return false
	}
	files := 0
	for _, name := range observed.Alternates {
		if factsFile(observed.Format, name) {
			files++
		}
	}
	return files-1 > len(observed.OtherFacts)
}

// resolveRowNoGate finds a row's dated file again, by the listing's own rule in
// the row's own folder, through the pinned walk. The caller holds the root gate.
// false: the folder no longer holds what the listing saw.
func resolveRowNoGate(ctx context.Context, root Root, row *fillRow) bool {
	found, ok := relistRowNoGate(ctx, root, *row)
	if !ok {
		return false
	}
	row.File = *found.DatedFile
	return true
}

// relistRowNoGate lists a row's folder again and answers only when it still
// holds what the listing saw: the same format, the same project files and the
// same save time, dated by a file.
func relistRowNoGate(ctx context.Context, root Root, row fillRow) (Candidate, bool) {
	entries, partial, err := readPinnedDirectory(ctx, root, row.Relative, row.FolderIdentity, maxFillFolderEntries)
	if err != nil || partial {
		return Candidate{}, false
	}
	found, ok := recognizedProject(row.Relative, row.FolderIdentity, entries)
	if !ok || found.DatedFile == nil || found.Format != row.Format || !slices.Equal(found.Alternates, row.Alternates) ||
		!found.FileModifiedAt.Equal(row.SavedAt) {
		return Candidate{}, false
	}
	return found, true
}

// otherFilesNoGate are a row's other project files to read now, each as a copy
// of the row: the listed files of its format less the one that dates it and
// those that already hold numbers, newest saved first, as many as there is room
// to keep. The caller holds the root gate. false: the folder no longer holds
// what the listing saw.
func otherFilesNoGate(ctx context.Context, root Root, row fillRow) ([]fillRow, bool) {
	found, ok := relistRowNoGate(ctx, root, row)
	if !ok {
		return nil, false
	}
	room := maxOtherFileFacts - len(row.Held)
	var others []fillRow
	for _, file := range found.Files {
		if len(others) >= room {
			break
		}
		if file.File == found.DatedFile.File || slices.Contains(row.Held, file.File) || !factsFile(row.Format, file.File) {
			continue
		}
		other := row
		other.File, other.Other = file, true
		others = append(others, other)
	}
	return others, true
}

type fillFileInput struct {
	ID     int    `json:"id"`
	Format string `json:"format"`
	Path   string `json:"path"`
	Size   int64  `json:"size"`
}

type fillInput struct {
	SchemaVersion int             `json:"schema_version"`
	Columns       []string        `json:"columns"`
	MaxFileBytes  int64           `json:"max_file_bytes"`
	Files         []fillFileInput `json:"files"`
}

type fillOutput struct {
	SchemaVersion int `json:"schema_version"`
	Files         []struct {
		ID     int                        `json:"id"`
		Result string                     `json:"result"`
		Cells  map[string]json.RawMessage `json:"cells"`
	} `json:"files"`
}

// Results a filler gives for one file.
const (
	fillResultRead       = "read"
	fillResultTooLarge   = "too_large"
	fillResultUnreadable = "unreadable"
)

// rowOutcome is one row after a call: what to save, or why it has nothing.
type rowOutcome struct {
	row    fillRow
	reason string // "" when read
	read   *rowRead
}

// fillBatch fills rows of one fed folder and one format in one call. The caller
// holds the root gate and has resolved the rows, whose sizes together fit one
// call. A call error fails every row of the batch and keeps nothing of it.
func fillBatch(ctx context.Context, root Root, rows []fillRow, with filler, sheet *homesheet.Declaration, columns []string,
	grant fillGrant, call FillCaller) ([]rowOutcome, error) {
	type held struct {
		row  fillRow
		file *os.File
	}
	var outcomes []rowOutcome
	var open []held
	defer func() {
		for _, h := range open {
			_ = h.file.Close()
		}
	}()
	names := false
	for _, id := range columns {
		column, _ := sheet.Column(id)
		names = names || column.ConsentGroup == homesheet.GroupNames
	}
	input := fillInput{SchemaVersion: fillSchemaVersion, Columns: columns, MaxFileBytes: maxFillFileBytes}
	for _, row := range rows {
		file, err := openPinnedProjectFile(root, row.Relative, row.FolderIdentity, row.File)
		if err != nil {
			outcomes = append(outcomes, rowOutcome{row: row, reason: RowChanged})
			continue
		}
		input.Files = append(input.Files, fillFileInput{ID: len(open), Format: row.Format, Size: row.File.Size,
			// Built only from the root, the row's folder and its dated file.
			Path: filepath.Join(root.Path, filepath.FromSlash(row.Relative), row.File.File)})
		open = append(open, held{row: row, file: file})
	}
	if len(open) == 0 {
		return outcomes, nil
	}
	encoded, err := json.Marshal(input)
	if err != nil {
		return nil, errFillCall
	}
	callCtx, cancel := context.WithTimeout(ctx, fillCallTimeout)
	raw, err := call(callCtx, with.plugin, encoded)
	cancel()
	if err != nil {
		return nil, errors.Join(errFillCall, err)
	}
	var output fillOutput
	if json.Unmarshal(raw, &output) != nil || output.SchemaVersion != fillSchemaVersion || len(output.Files) != len(open) {
		return nil, errFillCall
	}
	byID := make(map[int]int, len(output.Files))
	for i, result := range output.Files {
		if _, duplicate := byID[result.ID]; duplicate || result.ID < 0 || result.ID >= len(open) {
			return nil, errFillCall
		}
		byID[result.ID] = i
	}
	for id, h := range open {
		// The held file and a fresh open must still be the file the listing saw,
		// after the plugin read it by path.
		if !pinnedFileStillMatches(h.file, h.row.File) || !rowFileMatches(root, h.row) {
			outcomes = append(outcomes, rowOutcome{row: h.row, reason: RowChanged})
			continue
		}
		result := output.Files[byID[id]]
		switch result.Result {
		case fillResultTooLarge, fillResultUnreadable:
			outcomes = append(outcomes, rowOutcome{row: h.row, reason: result.Result,
				read: &rowRead{fillRow: h.row, NotRead: result.Result, Names: names && grant.allows(homesheet.GroupNames)}})
		case fillResultRead:
			read := &rowRead{fillRow: h.row, Asked: columns, Names: names && grant.allows(homesheet.GroupNames), Cells: map[string]homesheet.Cell{}}
			whole := true
			for _, id := range columns {
				column, _ := sheet.Column(id)
				// A cell of a group the consent does not cover is dropped,
				// whatever the plugin returned.
				if !grant.allows(column.ConsentGroup) {
					continue
				}
				cell, ok := column.Check(result.Cells[id])
				if ok {
					read.Cells[id] = cell
				}
				// A list is answered even when it is empty: without it, "no names"
				// and "not read" would be the same.
				whole = whole && (ok || !column.IsList())
			}
			if !whole {
				outcomes = append(outcomes, rowOutcome{row: h.row, reason: RowFailed})
				continue
			}
			outcomes = append(outcomes, rowOutcome{row: h.row, read: read})
		default: // failed, or anything else
			outcomes = append(outcomes, rowOutcome{row: h.row, reason: RowFailed})
		}
	}
	return outcomes, nil
}

// rowFileMatches opens the row's file again through the pinned walk and checks
// it is still the listed file.
func rowFileMatches(root Root, row fillRow) bool {
	file, err := openPinnedProjectFile(root, row.Relative, row.FolderIdentity, row.File)
	if err != nil {
		return false
	}
	defer func() { _ = file.Close() }()
	return pinnedFileStillMatches(file, row.File)
}
