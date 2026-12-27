// Package projectlibrary keeps metadata-only, Home-owned project catalog state.
// No catalog record itself grants access to source folders or child workspaces.
package projectlibrary

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

const (
	SchemaVersion            = 1 // New libraries stay v1 until an explicit arrangement/collection write.
	ArrangementSchemaVersion = 2
	maxDocumentBytes         = 8 << 20
	maxRoots                 = 64
	maxEntries               = 5000
	maxScans                 = 512
	maxKnownScopes           = 1024
	maxSessions              = 4096
	maxProposals             = 256  // Agent suggestions are bounded; expired entries are pruned only on a later proposal.
	maxReviews               = 4096 // Keep consumed reviews for replay; bounded by the 8-MiB Home record.
	maxOperations            = 8192 // Never evict a retryable consequence to make a replay unsafe.
)

var (
	ErrUnavailable    = errors.New("project library Base is unavailable")
	ErrNotInitialized = errors.New("project library has not been initialized")
	ErrCorrupt        = errors.New("project library record is invalid")
	ErrConflict       = errors.New("project library changed; review again")
	ErrLimit          = errors.New("project library storage limit reached")
	ErrMirrorDiverged = errors.New("project library Base mirrors disagree; repair before writing")
	// ErrPickCanceled means the user dismissed the native chooser. It is an
	// answer, not a failure: nothing was chosen and nothing changed.
	ErrPickCanceled = errors.New("project library folder choice was canceled")
)

// UnavailableReason says why a folder or root action could not proceed, so the
// browser can give a cause that a new pick can or cannot fix instead of one
// catch-all. It never carries a path.
type UnavailableReason string

const (
	// ReasonPickerUnavailable: this host cannot open a native folder chooser.
	ReasonPickerUnavailable UnavailableReason = "picker_unavailable"
	// ReasonHomeUnavailable: the Home could not be found (for example removed
	// while a chooser was open). Choosing a folder again cannot fix it.
	ReasonHomeUnavailable UnavailableReason = "home_unavailable"
	// ReasonProviderUnavailable: the Home's installed package is missing,
	// replaced, or not writable, so the library is read-only.
	ReasonProviderUnavailable UnavailableReason = "provider_unavailable"
)

// unavailableWith is ErrUnavailable with a reason: errors.Is(err, ErrUnavailable)
// stays true, so existing callers and tests keep treating it the same way.
type unavailableWith struct{ reason UnavailableReason }

func (e unavailableWith) Error() string        { return ErrUnavailable.Error() }
func (e unavailableWith) Is(target error) bool { return target == ErrUnavailable }

func unavailable(reason UnavailableReason) error { return unavailableWith{reason: reason} }

// ReasonOf returns why err is an unavailability, or "" when it carries no reason.
func ReasonOf(err error) UnavailableReason {
	var typed unavailableWith
	if errors.As(err, &typed) {
		return typed.reason
	}
	return ""
}

// Scope is supplied by a host-authenticated caller, never from request JSON.
type Scope struct {
	OwnerUserID string
	HomeID      string
	ProviderID  string
	ProgramID   string
}

func (s Scope) valid() bool {
	return s.OwnerUserID != "" && s.HomeID != "" && s.ProviderID != "" && s.ProgramID != "" &&
		strings.TrimSpace(s.OwnerUserID) == s.OwnerUserID && strings.TrimSpace(s.HomeID) == s.HomeID &&
		strings.TrimSpace(s.ProviderID) == s.ProviderID && strings.TrimSpace(s.ProgramID) == s.ProgramID &&
		validText(s.OwnerUserID, 160) && validText(s.HomeID, 160) &&
		validText(s.ProviderID, 160) && validText(s.ProgramID, 160)
}

// Document is stored in the Home's canonical assistant-program envelope. Its
// independent revision covers observations as well as reviewed user edits.
type Document struct {
	SchemaVersion int            `json:"schema_version"`
	OwnerUserID   string         `json:"owner_user_id"`
	HomeID        string         `json:"home_id"`
	ProviderID    string         `json:"provider_id"`
	ProgramID     string         `json:"program_id"`
	Revision      int64          `json:"revision"`
	Roots         []Root         `json:"roots,omitempty"`
	Entries       []Entry        `json:"entries,omitempty"`
	Scans         []Scan         `json:"scans,omitempty"`
	Digest        *LibraryDigest `json:"library_digest,omitempty"`
	// NewSongs are the songs the digest's scan created, on a Base with a tags
	// field (lead-brings-up-tags); nil otherwise.
	NewSongs     *NewSongs     `json:"new_songs,omitempty"`
	ProposalRuns []ProposalRun `json:"proposal_runs,omitempty"`
	// FactsReads are an earlier Ori's read turns: decoded, never written or shown.
	FactsReads   []FactsReadRun           `json:"facts_reads,omitempty"`
	Dismissals   []ProposalDismissal      `json:"proposal_dismissals,omitempty"`
	Sessions     []StudioSession          `json:"sessions,omitempty"`
	Queue        *ActivationQueue         `json:"activation_queue,omitempty"`
	QueueHistory []ActivationQueueOutcome `json:"queue_history,omitempty"`
	Proposals    []ManagerProposal        `json:"proposals,omitempty"`
	Reviews      []ReviewReceipt          `json:"reviews,omitempty"`
	Operations   []OperationReceipt       `json:"operations,omitempty"`
	// CollectionBrief is the Manager's description of the library after the
	// latest scan whose turn wrote one (Homes that read song facts only).
	CollectionBrief *CollectionBrief    `json:"collection_brief,omitempty"`
	Arrangements    []Arrangement       `json:"arrangements,omitempty"`
	Collections     []LogicalCollection `json:"collections,omitempty"`
	// BulkFieldReceipts are the per-song outcomes of the latest bulk field
	// edits, kept so a retried request returns its first result. Bounded;
	// older documents have none.
	BulkFieldReceipts []BulkFieldReceipt `json:"bulk_field_receipts,omitempty"`
	// Readings are the Home's readings of its fed folders, at most one each.
	// None: every listed candidate is kept.
	Readings []FolderReading `json:"readings,omitempty"`
	// FillRequests are the newest fill requests and their receipts.
	FillRequests []FillRequest `json:"fill_requests,omitempty"`
	// TagList is what the owner changed about the Base's list of tag words by
	// kind (tags-by-kind); nil until the first change. Only the owner's
	// presses write it.
	TagList *TagList `json:"tag_list,omitempty"`
	// NoteSongs relate the Base's ideas and references to its songs. Only the
	// owner's presses write them, and only the owner's reads show them.
	NoteSongs []NoteSong `json:"note_songs,omitempty"`
}

type Root struct {
	ID            string     `json:"id"`
	Path          string     `json:"path"` // Server-only. Never expose in agent search results.
	FileIdentity  string     `json:"file_identity"`
	Revision      int64      `json:"revision"`
	ApprovedAt    time.Time  `json:"approved_at"`
	RevokedAt     *time.Time `json:"revoked_at,omitempty"`
	LastCheckedAt *time.Time `json:"last_checked_at,omitempty"`
}

type Observation struct {
	RootID         string    `json:"root_id"`
	RelativeFolder string    `json:"relative_folder"`
	FileIdentity   string    `json:"file_identity"`
	Format         string    `json:"format"`
	Alternates     []string  `json:"alternates,omitempty"`
	ScanID         string    `json:"scan_id"`
	ScannedAt      time.Time `json:"scanned_at"`
	LastCheckedAt  time.Time `json:"last_checked_at,omitempty"`
	FileModifiedAt time.Time `json:"file_modified_at,omitempty"`
	// Availability "ambiguous" is a folder that holds project files of more
	// than one app, which set-up asks about. MixedFormats is set with it.
	Availability string `json:"availability"`
	// MixedFormats says this "ambiguous" was written under that rule. Earlier
	// scans also wrote "ambiguous" for several files of one app, which is no
	// longer a question; decodeDocument reads those as available.
	MixedFormats bool `json:"mixed_formats,omitempty"`
	// Facts are the song's tempo, length and track count, and, under a consent
	// that covers names, its track names, markers and regions, read by a
	// consenting Home's fact pass from the file that dates the song. Nil: not read.
	Facts *ObservedFacts `json:"facts,omitempty"`
	// OtherFacts are the same three numbers for the song's other project files
	// of its format, each with the exact file it came from: a song with several
	// project files is read file by file, not only the one that dates it. Names
	// are never kept for these. At most maxOtherFileFacts, one for a file.
	OtherFacts []FileFacts `json:"other_facts,omitempty"`
	// MovedFrom says where this song was recorded before the scan that found
	// its folder here (a relink, library-upkeep FR8). Nil: it did not move, or
	// the observation was stored before relinks existed.
	MovedFrom *MovedFrom `json:"moved_from,omitempty"`
	// Project is set when this song is one project folder of several that sit
	// side by side in RelativeFolder (side-by-side-songs): the song is that
	// project folder alone, known by its own identity. RelativeFolder and
	// FileIdentity stay the folder's, the place the song is listed from, so no
	// reader lists inside the project. Alternates is then exactly its name. Nil
	// for every other song: the song is the folder, as before.
	Project *ObservedProject `json:"project,omitempty"`
}

// ObservedProject is the one project folder a side-by-side song is: its name
// in the folder and the identity the listing saw. A same-named replacement is
// another project, never this song.
type ObservedProject struct {
	Name     string `json:"name"`
	Identity string `json:"identity"`
}

func (p *ObservedProject) valid(o Observation) bool {
	if p == nil {
		return true
	}
	fileType, bundle, ok := folderdigest.ProjectFormatFileType(o.Format)
	return ok && bundle && p.Name != "" && filepath.Base(p.Name) == p.Name && validText(p.Name, 240) &&
		strings.EqualFold(filepath.Ext(p.Name), fileType) && folderdigest.IsProjectBundle(p.Name) &&
		p.Identity != "" && validText(p.Identity, 160) && len(o.Alternates) == 1 && o.Alternates[0] == p.Name &&
		!o.MixedFormats && o.Facts == nil && len(o.OtherFacts) == 0
}

// placeKey is where an observation's song is listed: its folder, and for a
// side-by-side song the project folder in it. Two songs never share one.
func (o Observation) placeKey() string {
	key := o.RootID + "\x00" + o.RelativeFolder + "\x00" + o.FileIdentity
	if o.Project != nil {
		key += "\x00" + o.Project.Name + "\x00" + o.Project.Identity
	}
	return key
}

// songPath is the song's own place below its root, in slash form: its folder,
// or for a side-by-side song its project folder in that folder. Grouping by
// folder reads it, so the side-by-side folder is its songs' folder.
func (o Observation) songPath() string {
	folder := filepath.ToSlash(o.RelativeFolder)
	if o.Project == nil {
		return folder
	}
	if folder == "" {
		return o.Project.Name
	}
	return folder + "/" + o.Project.Name
}

// SongName is songName for a caller outside the package: the name the list
// gives this song when the owner typed none.
func (o Observation) SongName(rootPath string) string { return o.songName(rootPath) }

// songName is the name a song is listed under when the owner typed none: a
// side-by-side song's project folder without its file type, else its folder's
// name (the root's own for a song at the root).
func (o Observation) songName(rootPath string) string {
	if o.Project != nil {
		return strings.TrimSuffix(o.Project.Name, filepath.Ext(o.Project.Name))
	}
	if o.RelativeFolder == "" {
		return filepath.Base(rootPath)
	}
	return filepath.Base(o.RelativeFolder)
}

// MovedFrom is the previous place of a relinked observation and the scan that
// found the move. It is history for the shelf note, never a path to act on.
type MovedFrom struct {
	RootID         string `json:"root_id"`
	RelativeFolder string `json:"relative_folder"`
	ScanID         string `json:"scan_id"`
}

func (m *MovedFrom) valid(o Observation) bool {
	return m.RootID != "" && validText(m.RootID, 160) && validRelative(m.RelativeFolder) &&
		m.ScanID != "" && validText(m.ScanID, 160) &&
		(m.RootID != o.RootID || m.RelativeFolder != o.RelativeFolder)
}

// ObservedFacts are one song's facts and the exact project file they came from.
// A later scan reads the file again only when that file changed.
type ObservedFacts struct {
	SongFacts
	// Names are the song's track names, markers and regions, read only under a
	// consent that covers names. Nil: the file was read under numbers only (a
	// later consent that covers names reads it once more). Non-nil, even empty:
	// it was read under names. Kept apart from SongFacts so nothing that shows
	// the numbers can show the names.
	Names *SongNames `json:"names,omitempty"`
	// NotRead says why this file gave nothing: NotReadTooLarge (over a size cap)
	// or NotReadUnreadable (not a project of its format, or malformed). The
	// numbers and Names are then empty. The file is not read again until it
	// changes, since ReadFrom names it. A format with no reading grammar at all
	// has no record: that is known from the format and never stored.
	NotRead  string      `json:"not_read,omitempty"`
	ReadFrom FactsSource `json:"read_from"`
}

// Why a project file was not read, as stored in ObservedFacts.NotRead.
const (
	NotReadTooLarge   = "too_large"
	NotReadUnreadable = "unreadable"
)

// FactsSource names a project file by its listing: base name, identity, size
// and save time. Any difference means the facts are no longer this file's.
type FactsSource struct {
	File       string    `json:"file"`
	Identity   string    `json:"identity"`
	Size       int64     `json:"size"`
	ModifiedAt time.Time `json:"modified_at"`
}

// FileFacts are the three numbers of one project file that does not date its
// song, and the exact file they came from. NotRead is why the file gave none,
// as in ObservedFacts.
type FileFacts struct {
	SongFacts
	NotRead  string      `json:"not_read,omitempty"`
	ReadFrom FactsSource `json:"read_from"`
}

// maxOtherFileFacts is how many of a song's other project files keep facts.
const maxOtherFileFacts = 31

// Facts are valid only for a project file of the observation's format, one of
// the observation's listed files of that format.
func (f *ObservedFacts) valid(o Observation) bool {
	return f.SongFacts.valid() && notReadValid(f.NotRead, f.empty() && f.Names == nil) && f.Names.valid() &&
		f.ReadFrom.validOn(o, f.NotRead)
}

// validOn says a source names one of the observation's listed files of its
// format, by the listing's own values. Only a file that was too large to read
// may be larger than the read cap.
func (s FactsSource) validOn(o Observation, notRead string) bool {
	sizeOK := s.Size >= 0 && (s.Size <= maxSongFileBytes || notRead == NotReadTooLarge)
	return s.File != "" && filepath.Base(s.File) == s.File && validText(s.File, 240) &&
		factsFile(o.Format, s.File) && slices.Contains(o.Alternates, s.File) &&
		s.Identity != "" && validText(s.Identity, 160) &&
		sizeOK && !s.ModifiedAt.IsZero()
}

// notReadValid: NotRead is empty or one of the two reasons, and a file that was
// not read holds nothing (holdsNothing).
func notReadValid(notRead string, holdsNothing bool) bool {
	switch notRead {
	case "":
		return true
	case NotReadTooLarge, NotReadUnreadable:
		return holdsNothing
	}
	return false
}

// otherFactsValid: each is a listed file's, no file twice, none the file the
// song's own facts came from, and no more than the cap.
func (o Observation) otherFactsValid() bool {
	if len(o.OtherFacts) > maxOtherFileFacts {
		return false
	}
	seen := make(map[string]bool, len(o.OtherFacts)+1)
	if o.Facts != nil {
		seen[o.Facts.ReadFrom.File] = true
	}
	for _, facts := range o.OtherFacts {
		if seen[facts.ReadFrom.File] || !facts.valid() || !notReadValid(facts.NotRead, facts.empty()) ||
			!facts.ReadFrom.validOn(o, facts.NotRead) {
			return false
		}
		seen[facts.ReadFrom.File] = true
	}
	return true
}

func (s FactsSource) sameFile(other FactsSource) bool {
	return s.File == other.File && s.Identity == other.Identity && s.Size == other.Size &&
		s.ModifiedAt.Equal(other.ModifiedAt)
}

func (f *ObservedFacts) clone() *ObservedFacts {
	if f == nil {
		return nil
	}
	copied := *f
	copied.Names = f.Names.clone()
	return &copied
}

// Milestone preserves the legacy Home's stable milestone ID, due date and
// completion state rather than flattening an edited checklist into labels.
type Milestone struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	DueDate  string `json:"due_date,omitempty"`
	Complete bool   `json:"complete,omitempty"`
}

type Fields struct {
	DisplayName        string      `json:"display_name"`
	Purpose            string      `json:"purpose,omitempty"`
	Stage              string      `json:"stage,omitempty"`
	Status             string      `json:"status,omitempty"`
	Priority           *int        `json:"priority,omitempty"`
	NextAction         string      `json:"next_action,omitempty"`
	SessionDate        string      `json:"session_date,omitempty"`
	ReleaseDate        string      `json:"release_date,omitempty"`
	ArchiveReviewState string      `json:"archive_review_state,omitempty"`
	Milestones         []Milestone `json:"milestones,omitempty"`
	Blockers           []string    `json:"blockers,omitempty"`
	Deliverables       []string    `json:"deliverables,omitempty"`
	// Extra holds the plugin-declared fields (PRD #792 FR28): declaration id →
	// lines. The host never interprets them; whether an id is declared is
	// checked where the declaration is known, so a package change never loses
	// the owner's words.
	Extra     map[string][]string `json:"extra,omitempty"`
	Revision  int64               `json:"revision"`
	Author    string              `json:"author,omitempty"`
	Source    string              `json:"source,omitempty"`
	UpdatedAt time.Time           `json:"updated_at,omitempty"`
}

type ExactLink struct {
	WorkspaceID string `json:"workspace_id"`
	LinkID      string `json:"link_id"`
	Revision    int64  `json:"revision"`
}

type Entry struct {
	ID           string        `json:"id"`
	Revision     int64         `json:"revision"`
	Observations []Observation `json:"observations,omitempty"`
	Link         *ExactLink    `json:"link,omitempty"` // Current authority is always rechecked against the project.
	Fields       Fields        `json:"fields"`
	// TagsPassedAt is when the owner passed this song in a tagging round
	// (Skip, a save that left it without a tag, or Not now after an Open):
	// later sittings offer the oldest passes first. The song still counts
	// as untagged. It is the owner's choice only: not a tag, never
	// shown as one, never projected to a model, and it changes neither
	// revision. Absent until set.
	TagsPassedAt *time.Time `json:"tags_passed_at,omitempty"`
	// StarredAt is when the owner put this song on the Base's shortlist
	// (SetStar). Like TagsPassedAt it is the owner's mark only: never
	// projected to a model or a plugin page, and it changes neither revision.
	StarredAt *time.Time `json:"starred_at,omitempty"`
}

type ScanScope struct {
	ID             string `json:"id"`
	RelativeFolder string `json:"relative_folder"`
	FileIdentity   string `json:"file_identity"`
}

type Scan struct {
	IncludeSubfolders bool        `json:"include_subfolders,omitempty"`
	ID                string      `json:"id"`
	RootID            string      `json:"root_id"`
	RootRevision      int64       `json:"root_revision"`
	RootDigest        string      `json:"root_digest,omitempty"`
	Scope             string      `json:"scope,omitempty"`
	ScopeID           string      `json:"scope_id,omitempty"`
	ScopeIdentity     string      `json:"scope_identity,omitempty"`
	KnownScopes       []ScanScope `json:"known_scopes,omitempty"`
	ProviderRevision  int64       `json:"provider_revision,omitempty"`
	ResultDigest      string      `json:"result_digest,omitempty"`
	Status            string      `json:"status"`
	StartedAt         time.Time   `json:"started_at"`
	FinishedAt        *time.Time  `json:"finished_at,omitempty"`
	EntriesSeen       int         `json:"entries_seen"`
	SkippedLinks      int         `json:"skipped_links"`
	SkippedOther      int         `json:"skipped_other"`
	PartialReason     string      `json:"partial_reason,omitempty"`
}

type StudioSession struct {
	ID          string                 `json:"id"`
	EntryID     string                 `json:"entry_id"`
	Revision    int64                  `json:"revision"`
	Goal        string                 `json:"goal"`
	Outcome     string                 `json:"outcome,omitempty"` // Desired outcome, not observed DAW progress.
	TimeMinutes int                    `json:"time_minutes,omitempty"`
	PlannedDate string                 `json:"planned_date,omitempty"`
	ActualDate  string                 `json:"actual_date,omitempty"`
	Recap       string                 `json:"recap,omitempty"`
	Decisions   []string               `json:"decisions,omitempty"`
	Blockers    []string               `json:"blockers,omitempty"`
	Next        string                 `json:"next_action,omitempty"`
	Author      string                 `json:"author"`
	Source      string                 `json:"source,omitempty"`
	SharedFrom  *ExactLink             `json:"shared_from_project,omitempty"` // User-entered recap only; historical, never live authority.
	Handoff     *ManagerHandoffReceipt `json:"handoff_citation,omitempty"`    // Historical Home receipt, not a current or completed child Ticket.
	State       string                 `json:"state"`
	CreatedAt   time.Time              `json:"created_at,omitempty"`
	AcceptedAt  *time.Time             `json:"accepted_at,omitempty"`
	UpdatedAt   time.Time              `json:"updated_at"`
}

// ActivationBinding persists only server-derived identities and the creator's
// review digests. A browser sees the review projection, never this binding or
// a path-based selection. A creator retry is tied to one deterministic run ID.
type ActivationBinding struct {
	// Only the owner-confirmed passive path can consume this review.
	ProjectReview       string    `json:"project_review,omitempty"`
	ScanDigest          string    `json:"scan_digest,omitempty"`
	StarWitness         string    `json:"star_witness,omitempty"`
	EntryID             string    `json:"entry_id"`
	EntryRevision       int64     `json:"entry_revision"`
	RootID              string    `json:"root_id"`
	RootRevision        int64     `json:"root_revision"`
	RelativeFolder      string    `json:"relative_folder"`
	FolderIdentity      string    `json:"folder_identity"`
	ProjectFile         string    `json:"project_file"`
	ProjectFileIdentity string    `json:"project_file_identity"`
	WorkspaceName       string    `json:"workspace_name"`
	BlueprintID         string    `json:"blueprint_id"`
	ProviderFingerprint string    `json:"provider_fingerprint"`
	ProviderGeneration  uint64    `json:"provider_generation"`
	ProviderInstalledAt time.Time `json:"provider_installed_at,omitempty"`
	CreatorInputDigest  string    `json:"creator_input_digest"`
	CreatorOwnerDigest  string    `json:"creator_owner_digest"`
	MapChoice           string    `json:"map_choice,omitempty"`
	MapSection          string    `json:"map_section,omitempty"`
	MapLabel            string    `json:"map_label,omitempty"`
	// Goal is the normalized goal the project is created with, part of the
	// creator's reviewed input; empty creates it without one, as before.
	Goal string `json:"goal,omitempty"`
	// ProjectFolder says the song is one project folder of several side by
	// side: ProjectFile is that folder (bound by ProjectFileIdentity) and the
	// workspace's work folder is the project folder itself, never the folder it
	// sits in. Absent for every other song.
	ProjectFolder bool `json:"project_folder,omitempty"`
}

// maxActivationGoalRunes is the creator's own bound on a project's goal.
const maxActivationGoalRunes = 300

// normalizeActivationGoal folds a goal to one line, as the creator does.
func normalizeActivationGoal(goal string) string {
	return strings.Join(strings.Fields(goal), " ")
}

func validActivationGoal(goal string) bool {
	return goal == normalizeActivationGoal(goal) && utf8.RuneCountInString(goal) <= maxActivationGoalRunes &&
		validText(goal, 4*maxActivationGoalRunes)
}

func (b ActivationBinding) valid() bool {
	return ((b.ProjectReview == "" && b.ScanDigest == "" && b.StarWitness == "") || (validDigest(b.ProjectReview) && validDigest(b.ScanDigest) && b.MapChoice == "home" && validText(b.StarWitness, 80))) && (b.MapChoice == "" || b.MapChoice == "home" || validDigest(b.MapChoice)) && (b.MapSection == "" || validDigest(b.MapSection)) && validText(b.MapLabel, 255) && validActivationGoal(b.Goal) && b.EntryID != "" && validText(b.EntryID, 160) && b.EntryRevision > 0 &&
		b.RootID != "" && validText(b.RootID, 160) && b.RootRevision > 0 &&
		validRelative(b.RelativeFolder) && b.FolderIdentity != "" && validText(b.FolderIdentity, 160) &&
		b.ProjectFile != "" && len(b.ProjectFile) <= 255 && validText(b.ProjectFile, 255) &&
		b.ProjectFileIdentity != "" && validText(b.ProjectFileIdentity, 160) &&
		filepath.Base(b.ProjectFile) == b.ProjectFile && !strings.ContainsAny(b.ProjectFile, `/\\`) &&
		b.WorkspaceName != "" && validText(b.WorkspaceName, 128) &&
		b.BlueprintID != "" && validText(b.BlueprintID, 160) &&
		validDigest(b.ProviderFingerprint) && b.ProviderGeneration > 0 &&
		validDigest(b.CreatorInputDigest) && validDigest(b.CreatorOwnerDigest)
}

type ReviewReceipt struct {
	Collection       *CollectionReviewWitness `json:"collection,omitempty"`
	Activation       *ActivationBinding       `json:"activation,omitempty"`
	Token            string                   `json:"token"`
	Action           string                   `json:"action"`
	Digest           string                   `json:"digest"`
	Revision         int64                    `json:"revision"`
	TargetID         string                   `json:"target_id,omitempty"`
	FieldsRevision   int64                    `json:"fields_revision,omitempty"`
	EntryRevision    int64                    `json:"entry_revision,omitempty"`
	ProviderRevision int64                    `json:"provider_revision,omitempty"`
	SharedFrom       *ExactLink               `json:"shared_from_project,omitempty"` // Pinned, reviewed user disclosure; not a project read grant.
	Handoff          *ManagerHandoffReceipt   `json:"handoff_citation,omitempty"`
	ExpiresAt        time.Time                `json:"expires_at"`
	ConsumedAt       *time.Time               `json:"consumed_at,omitempty"`
	// SplitDigest binds a scan review to the rows it showed would become their
	// songs (side-by-side-songs). Absent when the review showed none.
	SplitDigest string `json:"split_digest,omitempty"`
}

type OperationReceipt struct {
	Key           string    `json:"key"`
	Action        string    `json:"action"`
	Digest        string    `json:"digest"`
	ConsequenceID string    `json:"consequence_id"`
	Revision      int64     `json:"revision"`
	RecordedAt    time.Time `json:"recorded_at"`
}

func validText(s string, max int) bool {
	if len(s) > max || !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if r < ' ' || r == 0x7f {
			return false
		}
	}
	return true
}

func validRelative(s string) bool {
	if s == "" {
		return true // the selected root itself
	}
	if !validText(s, 1024) || filepath.IsAbs(s) || filepath.Clean(s) != s || s == "." {
		return false
	}
	for _, part := range strings.Split(filepath.ToSlash(s), "/") {
		if part == "" || part == "." || part == ".." || strings.Contains(part, "\\") {
			return false
		}
	}
	return true
}

func validDigest(s string) bool {
	if len(s) != 64 {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}

func validDate(s string) bool {
	if s == "" {
		return true
	}
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

func (f Fields) valid() bool {
	if !validText(f.DisplayName, 160) || !validText(f.Purpose, 240) ||
		!validText(f.NextAction, 240) || !validText(f.Author, 160) || !validText(f.Source, 80) ||
		!validDate(f.SessionDate) || !validDate(f.ReleaseDate) || f.Revision < 0 ||
		len(f.Milestones) > 16 || len(f.Blockers) > 16 || len(f.Deliverables) > 16 {
		return false
	}
	if f.Priority != nil && (*f.Priority < 0 || *f.Priority > 5) {
		return false
	}
	if f.Stage != "" && !projecttemplates.KnownProjectStage(f.Stage) {
		return false
	}
	switch f.Status {
	case "", "planning", "active", "on_hold", "complete", "archived":
	default:
		return false
	}
	switch f.ArchiveReviewState {
	case "", "not_ready", "ready", "reviewed":
	default:
		return false
	}
	seenMilestones := map[string]bool{}
	for _, milestone := range f.Milestones {
		if milestone.ID == "" || seenMilestones[milestone.ID] || !validText(milestone.ID, 160) ||
			milestone.Label == "" || !validText(milestone.Label, 240) || !validDate(milestone.DueDate) {
			return false
		}
		seenMilestones[milestone.ID] = true
	}
	if !validExtraFields(f.Extra) {
		return false
	}
	for _, list := range [][]string{f.Blockers, f.Deliverables} {
		for _, item := range list {
			if item == "" || !validText(item, 240) {
				return false
			}
		}
	}
	return true
}

func (d Document) valid(scope Scope) bool {
	if !scope.valid() || (d.SchemaVersion != SchemaVersion && d.SchemaVersion != ArrangementSchemaVersion) || d.Revision < 1 ||
		d.OwnerUserID != scope.OwnerUserID || d.HomeID != scope.HomeID ||
		d.ProviderID != scope.ProviderID || d.ProgramID != scope.ProgramID ||
		len(d.Roots) > maxRoots || len(d.Entries) > maxEntries || len(d.Scans) > maxScans ||
		len(d.Sessions) > maxSessions || len(d.Proposals) > maxProposals || len(d.QueueHistory) > maxQueueOutcomes ||
		len(d.Reviews) > maxReviews || len(d.Operations) > maxOperations || !d.TagList.valid() || !noteSongsValid(d.NoteSongs) {
		return false
	}
	roots := make(map[string]bool, len(d.Roots))
	for _, r := range d.Roots {
		if r.ID == "" || roots[r.ID] || !filepath.IsAbs(r.Path) || filepath.Clean(r.Path) != r.Path ||
			!validText(r.Path, 4096) || !validText(r.FileIdentity, 160) || r.FileIdentity == "" ||
			r.Revision < 1 || r.ApprovedAt.IsZero() {
			return false
		}
		roots[r.ID] = true
	}
	entries := make(map[string]bool, len(d.Entries))
	for _, e := range d.Entries {
		if e.ID == "" || entries[e.ID] || e.Revision < 1 || !e.Fields.valid() ||
			(len(e.Observations) == 0 && e.Link == nil) || len(e.Observations) > maxRoots ||
			(e.TagsPassedAt != nil && e.TagsPassedAt.IsZero()) || (e.StarredAt != nil && e.StarredAt.IsZero()) {
			return false
		}
		entries[e.ID] = true
		if e.Link != nil && (e.Link.WorkspaceID == "" || e.Link.LinkID == "" || e.Link.Revision < 1) {
			return false
		}
		seenRoots := map[string]bool{}
		for _, o := range e.Observations {
			if !roots[o.RootID] || seenRoots[o.RootID] || !validRelative(o.RelativeFolder) ||
				o.FileIdentity == "" || !validText(o.FileIdentity, 160) || o.ScanID == "" || o.ScannedAt.IsZero() ||
				len(o.Alternates) > 64 || (o.Facts != nil && !o.Facts.valid(o)) || !o.otherFactsValid() ||
				(o.MovedFrom != nil && !o.MovedFrom.valid(o)) || !o.Project.valid(o) {
				return false
			}
			if !folderdigest.KnownProjectFormat(o.Format) {
				return false
			}
			switch o.Availability {
			case "available", "unavailable", "ambiguous", "revoked_source", "not_scanned":
			default:
				return false
			}
			if o.MixedFormats && o.Availability != "ambiguous" {
				return false
			}
			seenRoots[o.RootID] = true
			for _, alternate := range o.Alternates {
				if alternate == "" || filepath.Base(alternate) != alternate || !validText(alternate, 240) {
					return false
				}
			}
		}
	}
	scans := map[string]bool{}
	for _, scan := range d.Scans {
		if scan.ID == "" || scans[scan.ID] || !roots[scan.RootID] || scan.RootRevision < 1 ||
			!validRelative(scan.Scope) || (scan.Scope != "" && (scan.IncludeSubfolders || scan.ScopeID == "" || scan.ScopeIdentity == "")) ||
			(scan.Scope == "" && (scan.ScopeID != "" || scan.ScopeIdentity != "")) ||
			len(scan.KnownScopes) > maxKnownScopes || scan.StartedAt.IsZero() || scan.ProviderRevision < 0 ||
			!validDigest(scan.RootDigest) || (scan.ResultDigest != "" && !validDigest(scan.ResultDigest)) ||
			scan.EntriesSeen < 0 || scan.EntriesSeen > scanEntryLimit ||
			scan.SkippedLinks < 0 || scan.SkippedOther < 0 || !validText(scan.PartialReason, 120) {
			return false
		}
		switch scan.Status {
		case "running":
			if scan.FinishedAt != nil || scan.ResultDigest != "" {
				return false
			}
		case "interrupted":
			if scan.FinishedAt == nil {
				return false
			}
		case "complete", "partial", "failed", "cancelled":
			if scan.FinishedAt == nil || !validDigest(scan.ResultDigest) {
				return false
			}
		default:
			return false
		}
		if scan.FinishedAt != nil && scan.FinishedAt.Before(scan.StartedAt) {
			return false
		}
		scans[scan.ID] = true
		knownIDs := map[string]bool{}
		for _, known := range scan.KnownScopes {
			if known.ID == "" || knownIDs[known.ID] || known.FileIdentity == "" ||
				known.RelativeFolder == "" || !validRelative(known.RelativeFolder) ||
				(scan.Scope != "" && !strings.HasPrefix(known.RelativeFolder, scan.Scope+string(filepath.Separator))) {
				return false
			}
			knownIDs[known.ID] = true
		}
	}
	for _, e := range d.Entries {
		for _, o := range e.Observations {
			if !scans[o.ScanID] {
				return false
			}
		}
	}
	if d.Digest != nil && !d.Digest.valid(d.Scans) {
		return false
	}
	if !d.NewSongs.valid(d.Digest) {
		return false
	}
	if !proposalRunsValid(d.ProposalRuns, scans) || !dismissalsValid(d.Dismissals) || !factsReadsValid(d.FactsReads) {
		return false
	}
	if d.CollectionBrief != nil && !d.CollectionBrief.valid(scans) {
		return false
	}
	sessions := map[string]bool{}
	for _, session := range d.Sessions {
		if session.ID == "" || sessions[session.ID] || !entries[session.EntryID] || session.Revision < 1 ||
			!validText(session.Goal, 500) || !validText(session.Outcome, 500) ||
			!validText(session.Recap, 2000) || !validText(session.Next, 240) ||
			!validText(session.Author, 160) || !validDate(session.PlannedDate) || !validDate(session.ActualDate) ||
			session.TimeMinutes < 0 || session.TimeMinutes > 480 || len(session.Decisions) > 16 ||
			len(session.Blockers) > 16 || session.UpdatedAt.IsZero() ||
			(session.AcceptedAt != nil && (session.AcceptedAt.IsZero() || session.AcceptedAt.After(session.UpdatedAt))) ||
			(!session.CreatedAt.IsZero() && session.CreatedAt.After(session.UpdatedAt)) ||
			(session.Source != "" && session.Source != "reviewed_user") ||
			(session.SharedFrom != nil && (!validHistoricalLink(scope.HomeID, session.SharedFrom) || session.Recap == "")) ||
			(session.Handoff != nil && (session.SharedFrom == nil || !validHandoffCitation(session.Handoff, session.SharedFrom))) {
			return false
		}
		for _, list := range [][]string{session.Decisions, session.Blockers} {
			for _, item := range list {
				if item == "" || !validText(item, 240) {
					return false
				}
			}
		}
		switch session.State {
		case "draft", "reviewed", "accepted", "cancelled":
		default:
			return false
		}
		sessions[session.ID] = true
	}
	if d.Queue != nil && (!d.Queue.valid() || (d.SchemaVersion == SchemaVersion && len(d.Queue.IDs) < 2)) {
		return false
	}
	queueIDs := map[string]bool{}
	if d.Queue != nil {
		queueIDs[d.Queue.ID] = true
	}
	for _, outcome := range d.QueueHistory {
		if !outcome.valid() || queueIDs[outcome.ID] || (d.SchemaVersion == SchemaVersion && outcome.SelectedCount < 2) {
			return false
		}
		queueIDs[outcome.ID] = true
	}
	proposals := map[string]bool{}
	for _, proposal := range d.Proposals {
		if proposal.ID == "" || proposals[proposal.ID] || !validText(proposal.ID, 160) ||
			(proposal.Kind != "root_review" && !entries[proposal.EntryID]) || proposal.FieldsRevision < 0 || proposal.BindingRevision < 1 ||
			proposal.AgentInstanceID == "" || !validText(proposal.AgentInstanceID, 160) ||
			proposal.AgentName == "" || !validText(proposal.AgentName, 160) ||
			!validText(proposal.Reason, 500) || !validDigest(proposal.Digest) ||
			proposal.CreatedAt.IsZero() || !proposal.ExpiresAt.After(proposal.CreatedAt) ||
			!proposal.provenanceValid() ||
			(proposal.DismissedAt != nil && proposal.DismissedAt.Before(proposal.CreatedAt)) {
			return false
		}
		if a := proposal.GroupAdvice; a != nil && (proposal.Kind != "project_review" || proposal.ScanID == "" || !validDigest(a.Section) || a.Reason == "" || !validText(a.Reason, 300)) {
			return false
		}
		if proposal.Kind != ProposalKindFields && (proposal.ProposedFields != nil || proposal.ProposerKind != "" ||
			proposal.ProposerWorkspaceID != "" || proposal.WithdrawnAt != nil) {
			return false
		}
		switch proposal.Kind {
		case ProposalKindFields:
			if !fieldsProposalShapeValid(proposal) {
				return false
			}
		case "": // Existing saved next-action suggestions retain their original digest.
			if proposal.SessionID != "" || proposal.SessionRevision != 0 || proposal.Recap != "" ||
				proposal.RootSetDigest != "" || proposal.EntryRevision != 0 || proposal.Goal != nil || proposal.GoalSessionCount != 0 ||
				proposal.NextAction == "" || !validText(proposal.NextAction, 240) {
				return false
			}
		case "root_review":
			if proposal.SessionID != "" || proposal.SessionRevision != 0 || proposal.Recap != "" ||
				proposal.EntryID != "" || proposal.EntryRevision != 0 || proposal.FieldsRevision != 0 ||
				proposal.NextAction != "" || proposal.Goal != nil || proposal.GoalSessionCount != 0 ||
				!validDigest(proposal.RootSetDigest) {
				return false
			}
		case "project_review":
			if proposal.SessionID != "" || proposal.SessionRevision != 0 || proposal.Recap != "" ||
				proposal.RootSetDigest != "" || proposal.EntryRevision < 1 || proposal.FieldsRevision != 0 || proposal.NextAction != "" ||
				proposal.Goal != nil || proposal.GoalSessionCount != 0 {
				return false
			}
		case "session_goal":
			if proposal.SessionID != "" || proposal.SessionRevision != 0 || proposal.Recap != "" ||
				proposal.RootSetDigest != "" || proposal.EntryRevision < 1 || proposal.FieldsRevision != 0 || proposal.NextAction != "" ||
				proposal.Goal == nil || !proposal.Goal.valid() || proposal.Goal.PlannedDate != "" ||
				proposal.GoalSessionCount < 0 || proposal.GoalSessionCount > maxSessions {
				return false
			}
		case "session_recap":
			if proposal.RootSetDigest != "" || proposal.EntryRevision < 1 || proposal.NextAction != "" ||
				proposal.Goal != nil || proposal.GoalSessionCount != 0 ||
				proposal.SessionID == "" || !validText(proposal.SessionID, 160) || proposal.SessionRevision < 1 ||
				!(RecapInput{Recap: proposal.Recap}).valid() {
				return false
			}
		default:
			return false
		}
		proposals[proposal.ID] = true
	}
	used := map[string]bool{}
	for _, review := range d.Reviews {
		if !validCollectionReview(review, d.SchemaVersion) || review.Token == "" || used[review.Token] || review.Action == "" || review.Digest == "" ||
			review.Revision < 0 || review.FieldsRevision < 0 || review.EntryRevision < 0 || review.ProviderRevision < 0 ||
			(review.Action == "edit_fields" && review.TargetID == "") || review.ExpiresAt.IsZero() ||
			(review.Action == "activate_project" && (review.Activation == nil || !review.Activation.valid() || review.TargetID == "")) ||
			(review.Activation != nil && (review.Action != "activate_project" || !review.Activation.valid())) ||
			(review.SharedFrom != nil && (review.Action != "accept_session_recap" || !validHistoricalLink(scope.HomeID, review.SharedFrom))) ||
			(review.Handoff != nil && (review.SharedFrom == nil || !validHandoffCitation(review.Handoff, review.SharedFrom))) ||
			(review.SplitDigest != "" && (!validDigest(review.SplitDigest) || !strings.HasPrefix(review.Action, "scan_"))) {
			return false
		}
		used[review.Token] = true
	}
	used = map[string]bool{}
	for _, op := range d.Operations {
		if op.Key == "" || used[op.Key] || op.Action == "" || op.Digest == "" ||
			op.Revision < 1 || op.Revision > d.Revision || op.RecordedAt.IsZero() {
			return false
		}
		used[op.Key] = true
	}
	if !validBulkFieldReceipts(d.BulkFieldReceipts) || !readingsValid(d.Readings, roots) || !fillRequestsValid(d.FillRequests) {
		return false
	}
	return d.validArrangements()
}

// The canonical workspace envelope persists raw JSON, so re-decoding here
// rejects unknown fields even when an older workspace envelope permits them.
func decodeDocument(raw json.RawMessage, scope Scope) (Document, error) {
	if len(raw) == 0 || len(raw) > maxDocumentBytes {
		return Document{}, ErrCorrupt
	}
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.DisallowUnknownFields()
	var doc Document
	if err := decoder.Decode(&doc); err != nil || !doc.valid(scope) {
		return Document{}, ErrCorrupt
	}
	if doc.SchemaVersion == SchemaVersion {
		var fields map[string]json.RawMessage
		if json.Unmarshal(raw, &fields) != nil {
			return Document{}, ErrCorrupt
		}
		for name := range fields {
			if strings.EqualFold(name, "arrangements") || strings.EqualFold(name, "collections") {
				return Document{}, ErrCorrupt
			}
		}
	}
	var tail any
	if err := decoder.Decode(&tail); !errors.Is(err, io.EOF) {
		return Document{}, ErrCorrupt
	}
	doc.readEarlierAmbiguity()
	return doc, nil
}

// readEarlierAmbiguity reads an "ambiguous" observation stored before several
// project files of one app stopped being a question. With several files it was
// almost always that, so it reads as available. With one file it can only have
// been a folder of more than one app, which is what "ambiguous" still means.
// (A folder of both kinds reads as available until its next scan; set-up looks
// at the folder itself and still asks.) Nothing is written here: the next write
// of the document stores what was read.
func (d *Document) readEarlierAmbiguity() {
	for e := range d.Entries {
		observations := d.Entries[e].Observations
		for o := range observations {
			observed := &observations[o]
			if observed.Availability != "ambiguous" || observed.MixedFormats {
				continue
			}
			if len(observed.Alternates) > 1 {
				observed.Availability = "available"
			} else {
				observed.MixedFormats = true
			}
		}
	}
}
