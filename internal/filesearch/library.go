package filesearch

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/fileparser"
)

// A library grant is local to the profile. No agent, workspace export or
// filename query can use its content. Only the owner's library UI projects it.
type LibraryRequest struct {
	Passage  int          `json:"passage,omitempty"`
	Decision string       `json:"decision,omitempty"`
	HQ       string       `json:"hq,omitempty"`
	View     *LibraryEdit `json:"view,omitempty"`
	Document string       `json:"document,omitempty"`
	Version  string       `json:"version,omitempty"`
	Question string       `json:"question,omitempty"`
	Token    string       `json:"token,omitempty"`

	Action     string   `json:"action"`
	Workspace  string   `json:"workspace"`
	Source     string   `json:"source,omitempty"`
	Generation int      `json:"generation,omitempty"`
	Epoch      string   `json:"epoch,omitempty"`
	Exclude    []string `json:"exclude,omitempty"`
	Term       string   `json:"term,omitempty"`
}
type LibraryFolder struct {
	Changes []string `json:"changes,omitempty"`
	Source
	Epoch     string            `json:"epoch,omitempty"`
	Exclude   []string          `json:"exclude,omitempty"`
	Checked   int64             `json:"checked,omitempty"`
	Partial   bool              `json:"partial,omitempty"`
	Indexing  bool              `json:"indexing,omitempty"`
	Documents []LibraryDocument `json:"documents,omitempty"`
}
type LibraryDocument struct {
	Category string `json:"category,omitempty"`
	Edition  string `json:"edition,omitempty"`
	Related  string `json:"related,omitempty"`

	ID          string `json:"id"`
	Path        string `json:"path"`
	Version     string `json:"version,omitempty"`
	Status      string `json:"status"`
	Missing     []int  `json:"missing_pages,omitempty"`
	Unprocessed int    `json:"unprocessed_pages,omitempty"`
	Pages       int    `json:"pages,omitempty"`
}
type LibraryHit struct {
	Source   string          `json:"source"`
	Document LibraryDocument `json:"document"`
	fileparser.Passage
}

// FolderShelf is a local shortcut into the manager's report. Unlike a
// LibraryView it has no indexed documents or cross-workspace references.
type FolderShelf struct {
	Ungrouped int              `json:"ungrouped"`
	More      bool             `json:"more,omitempty"`
	Pending   int              `json:"pending,omitempty"`
	Items     []FolderShortcut `json:"items,omitempty"`
	Review    bool             `json:"review,omitempty"`
}

type FolderShortcut struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

type LibraryResult struct {
	FolderShelf  *FolderShelf         `json:"folder_shelf,omitempty"`
	Overview     *LibraryOverview     `json:"overview,omitempty"`
	Deadlines    []LibraryDeadline    `json:"deadlines,omitempty"`
	Health       []string             `json:"health,omitempty"`
	Ticket       string               `json:"ticket,omitempty"`
	HQ           string               `json:"hq,omitempty"`
	Preference   string               `json:"preference,omitempty"`
	Views        []LibraryView        `json:"views,omitempty"`
	Destinations []LibraryDestination `json:"destinations,omitempty"`
	References   []LibraryReference   `json:"references,omitempty"`

	Preview *LibraryPreview `json:"preview,omitempty"`
	Answers []LibraryAnswer `json:"answers,omitempty"`

	Folders []LibraryFolder `json:"folders"`
	Hits    []LibraryHit    `json:"hits,omitempty"`
	More    bool            `json:"more,omitempty"`
}

// Separate on-disk structures keep raw witnesses and unrequested text out of
// every projection, including coverage, search, and stale-answer responses.
type libraryFile struct {
	LibraryDocument
	Witness, Chain    string
	Modified, Changed int64
	Text              []fileparser.Passage
}
type libraryIndex struct {
	Changes []string
	Answers []LibraryAnswer
	Checked int64
	Partial bool
	Files   []libraryFile
}

func digest(s string) string { sum := sha256.Sum256([]byte(s)); return hex.EncodeToString(sum[:]) }
func excludedPath(path string, exclude []string) bool {
	for _, p := range exclude {
		if inside(path, p) {
			return true
		}
	}
	return false
}
func validExclusions(paths []string) bool {
	if len(paths) > 32 {
		return false
	}
	for _, p := range paths {
		if !filepath.IsLocal(p) || p == "." || filepath.Clean(p) != p || !goodName(p) || strings.TrimSpace(p) != p || len(p) > 512 || strings.Contains(p, "\\") {
			return false
		}
	}
	return true
}
func (s *Service) cancelLibraryLocked(id string) {
	for owner, approval := range s.libraryApprovals {
		if approval.source == id {
			delete(s.libraryApprovals, owner)
		}
	}
	if cancel := s.libraryJobs[id]; cancel != nil {
		cancel()
		delete(s.libraryJobs, id)
	}
}

func (s *Service) libraryFolderLocked(ctx context.Context, v Source) (LibraryFolder, libraryIndex, error) {
	f := LibraryFolder{Source: v, Indexing: s.libraryJobs[v.ID] != nil}
	var idx libraryIndex
	var exclusions, raw string
	err := s.DB.QueryRowContext(ctx, `SELECT epoch,exclusions,snapshot FROM library_sources WHERE source=?`, v.ID).Scan(&f.Epoch, &exclusions, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return f, idx, nil
	}
	if err != nil || json.Unmarshal([]byte(exclusions), &f.Exclude) != nil || !validExclusions(f.Exclude) || json.Unmarshal([]byte(raw), &idx) != nil {
		return f, idx, ErrUnavailable
	}
	if v.State != "unavailable" {
		f.Changes = idx.Changes
	}
	f.Checked, f.Partial = idx.Checked, idx.Partial || idx.Checked == 0
	return f, idx, nil
}

func (s *Service) Library(ctx context.Context, owner string, r LibraryRequest) (LibraryResult, error) {
	var out LibraryResult
	if owner == "" || r.Workspace == "" || len(r.Workspace) > 128 {
		return out, ErrRequest
	}
	if s.Librarian == nil {
		return out, ErrMissing
	}
	var lead string
	if r.Action != "references" {
		lead = s.Librarian(ctx, owner, r.Workspace)
		if lead == "" {
			return out, ErrMissing
		}
	}
	release, err := s.Gate.Enter()
	if err != nil {
		return out, ErrUnavailable
	}
	defer release()
	switch r.Action {
	case "index", "revoke":
		if err = s.changeLibrary(ctx, owner, r); err != nil {
			return out, err
		}
	case "preview", "answer":
		return s.libraryAsk(ctx, owner, lead, r)
	case "collect", "shelves", "references":
		result, err := s.libraryShelves(ctx, owner, lead, r)
		if err == nil && r.Action != "references" && s.FolderShelf != nil {
			result.FolderShelf = s.FolderShelf(owner, r.Workspace)
		}
		return result, err
	case "board", "overview":
		board, err := s.libraryBoard(ctx, owner, r)
		if err != nil || r.Action == "board" {
			return board, err
		}
		// Never send passages, document versions or decision IDs to Overview.
		for _, date := range board.Deadlines {
			if s.LibraryReviewed == nil || !s.LibraryReviewed(ctx, owner, date.ID) {
				board.Overview.Dates = append(board.Overview.Dates, date.Date)
				if len(board.Overview.Dates) == 3 {
					break
				}
			}
		}
		if s.FolderShelf != nil {
			board.Overview.FolderShelf = s.FolderShelf(owner, r.Workspace)
		}
		return LibraryResult{Overview: board.Overview}, nil
	case "confirm":
		return s.confirmDeadline(ctx, owner, r)
	case "state", "answers":
	case "search":
		if strings.TrimSpace(r.Term) == "" || utf8.RuneCountInString(r.Term) > 128 {
			return out, ErrRequest
		}
	default:
		return out, ErrRequest
	}
	result, err := s.libraryResult(ctx, owner, r)
	if err == nil && r.Action == "search" && s.FolderShelf != nil {
		if shelf := s.FolderShelf(owner, r.Workspace); shelf != nil {
			term := folded(strings.TrimSpace(r.Term))
			var matches FolderShelf
			for _, item := range shelf.Items {
				if strings.Contains(folded(item.Title), term) {
					matches.Items = append(matches.Items, item)
				}
			}
			if len(matches.Items) > 0 {
				result.FolderShelf = &matches
			}
		}
	}
	return result, err
}

// Last-known results are a filename-only feature. A disconnected volume
// remains unavailable to Documents, including saved answers and collections.
func (s *Service) librarySourcesLocked(ctx context.Context, owner string) ([]Source, error) {
	ss, err := s.visibleSourcesLocked(ctx, owner)
	for i := range ss {
		if ss[i].State == "offline" {
			ss[i].State = "unavailable"
			ss[i].Reason = "Reconnect the original drive to use Documents."
		}
	}
	return ss, err
}

func (s *Service) libraryResult(ctx context.Context, owner string, r LibraryRequest) (LibraryResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out LibraryResult
	ss, err := s.librarySourcesLocked(ctx, owner)
	if err != nil {
		return out, err
	}
	term := folded(strings.Join(strings.Fields(r.Term), " "))
	for _, v := range ss {
		f, idx, err := s.libraryFolderLocked(ctx, v)
		if err != nil {
			return LibraryResult{}, err
		}
		if r.Action == "answers" {
			out.Answers = append(out.Answers, currentAnswers(f, idx)...)
		}
		if v.State == "unavailable" {
			f.Partial = true
		} else {
			for _, doc := range idx.Files {
				if excludedPath(doc.Path, f.Exclude) {
					continue
				}
				if r.Action == "search" {
					if _, _, err := libraryRead(v, doc, false); err != nil {
						doc.Status = "changed or unavailable"
						f.Partial = true
					} else {
						for _, p := range doc.Text {
							if strings.Contains(folded(p.Text), term) {
								if len(out.Hits) == 50 {
									out.More = true
									break
								}
								out.Hits = append(out.Hits, LibraryHit{v.ID, doc.LibraryDocument, p})
							}
						}
					}
				}
				f.Documents = append(f.Documents, doc.LibraryDocument)
			}
		}
		out.Folders = append(out.Folders, f)
	}
	return out, nil
}

// Consent is recorded before any read. A change of exclusions discards all
// previous text immediately. Rechecks keep the prior baseline until publication.
func (s *Service) startLibrary(ctx context.Context, owner string, r LibraryRequest) (LibraryFolder, libraryIndex, error) {
	var f LibraryFolder
	var idx libraryIndex
	ss, err := s.sourcesLocked(ctx, owner, false)
	if err != nil {
		return f, idx, err
	}
	i := slices.IndexFunc(ss, func(v Source) bool { return v.ID == r.Source })
	if i < 0 {
		return f, idx, ErrMissing
	}
	f, idx, err = s.libraryFolderLocked(ctx, ss[i])
	if err != nil || f.Epoch != r.Epoch {
		return f, idx, ErrMissing
	}
	if r.Action == "revoke" {
		if f.Epoch == "" {
			return f, idx, ErrMissing
		}
		if _, err = s.DB.ExecContext(ctx, `DELETE FROM library_sources WHERE source=? AND epoch=?`, f.ID, f.Epoch); err != nil {
			return f, idx, ErrUnavailable
		}
		s.cancelLibraryLocked(f.ID)
		return f, idx, nil
	}
	if f.Generation != r.Generation || !s.current(f.Source) || !validExclusions(r.Exclude) {
		return f, idx, ErrRequest
	}
	if !slices.Equal(f.Exclude, r.Exclude) {
		idx = libraryIndex{}
	}
	f.Exclude = r.Exclude
	f.Epoch = rand.Text()
	exclusions, _ := json.Marshal(r.Exclude)
	raw, err := json.Marshal(idx)
	if err != nil {
		return f, idx, ErrUnavailable
	}
	_, err = s.DB.ExecContext(ctx, `INSERT INTO library_sources(source,epoch,exclusions,snapshot) VALUES(?,?,?,?)
 ON CONFLICT(source) DO UPDATE SET epoch=excluded.epoch,exclusions=excluded.exclusions,snapshot=excluded.snapshot`, f.ID, f.Epoch, string(exclusions), string(raw))
	if err != nil {
		return f, idx, ErrUnavailable
	}
	s.cancelLibraryLocked(f.ID)
	return f, idx, nil
}
func (s *Service) changeLibrary(ctx context.Context, owner string, r LibraryRequest) error {
	s.mu.Lock()
	f, previous, err := s.startLibrary(ctx, owner, r)
	if err != nil || r.Action == "revoke" {
		s.mu.Unlock()
		return err
	}
	job, cancel := context.WithTimeout(ctx, 90*time.Second)
	stop := context.AfterFunc(s.life, cancel)
	s.libraryJobs[f.ID] = cancel
	s.wg.Add(1)
	s.mu.Unlock()
	defer func() { stop(); cancel(); s.wg.Done() }()
	var idx libraryIndex
	select {
	case s.librarySerial <- struct{}{}:
		idx = scanLibrary(job, f)
		idx.Answers = previous.Answers
		idx.Changes = compareLibrary(previous, idx)
		<-s.librarySerial
	case <-job.Done():
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var epoch string
	if s.DB.QueryRowContext(context.WithoutCancel(ctx), `SELECT epoch FROM library_sources WHERE source=?`, f.ID).Scan(&epoch) != nil || epoch != f.Epoch {
		return ErrMissing
	}
	delete(s.libraryJobs, f.ID)
	if ctx.Err() != nil || s.life.Err() != nil || !s.current(f.Source) {
		return ErrMissing
	}
	if job.Err() != nil {
		idx.Partial = true
	}
	raw, err := json.Marshal(idx)
	if err != nil {
		return ErrUnavailable
	}
	res, err := s.DB.ExecContext(ctx, `UPDATE library_sources SET snapshot=? WHERE source=? AND epoch=? AND EXISTS(SELECT 1 FROM filename_sources WHERE id=? AND owner=? AND witness=?)`, string(raw), f.ID, f.Epoch, f.ID, owner, f.witness)
	if err != nil {
		return ErrUnavailable
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return ErrMissing
	}
	return nil
}

func scanLibrary(ctx context.Context, f LibraryFolder) libraryIndex {
	idx := libraryIndex{Checked: time.Now().Unix()}
	budget := 4 << 20
	err := walkExcept(ctx, f.Source, f.Exclude, true, func(rows []entry) error {
		for _, e := range rows {
			if len(idx.Files) >= 256 || budget <= 0 || ctx.Err() != nil {
				return ErrLimit
			}
			identity := strings.Split(e.witness, ":")
			if len(identity) != 6 {
				return ErrMissing
			}
			d := libraryFile{Witness: e.witness, Chain: e.chain, Modified: e.modified}
			d.ID = digest(f.ID + "\x00" + f.witness + "\x00" + strings.Join(identity[:4], ":"))
			d.Path = e.relative
			d.Status = "unsupported"
			if fileparser.SupportsLibraryFile(d.Path) {
				d.Status = "unreadable"
				data, changed, err := libraryRead(f.Source, d, true)
				if err == nil {
					d.Version = digest(string(data))
					d.Changed = changed
					read := fileparser.ReadLibraryFile(ctx, d.Path, data)
					// Native reads and OCR can take seconds. Do not publish text if
					// the approved file or its parent chain changed meanwhile.
					if _, _, err := libraryRead(f.Source, d, false); err != nil {
						d.Status, d.Version = "changed or unavailable", ""
					} else {
						d.Status, d.Pages, d.Missing, d.Text = read.Status, read.Pages, read.Missing, read.Passages
						d.Unprocessed = read.Unprocessed
					}
					for _, p := range d.Text {
						budget -= len(p.Text)
					}
				}
			}
			idx.Files = append(idx.Files, d)
		}
		return nil
	})
	idx.Partial = err != nil
	return idx
}
