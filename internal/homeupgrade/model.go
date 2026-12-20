// Package homeupgrade moves every Home pinned to an installed Home provider
// package, and the projects linked to those Homes, onto one exact newer
// release of that package. It implements the owner-reviewed, guidance-only
// upgrade in docs/architecture/independent-program-homes.md §6.1: review
// (read-only), commit (claim → replace → rebind → agents → succeeded), and
// recovery of an operation interrupted by a crash.
package homeupgrade

import (
	"context"
	"errors"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const (
	reviewTTL = 10 * time.Minute
	// Bounds keep the persisted plan small; a real owner has a handful of Homes.
	maxHomes           = 32
	maxProjectsPerHome = 256
)

// Operation statuses. claimed, replaced and reconcile_required hold the
// package's single active slot.
const (
	StatusClaimed           = "claimed"
	StatusReplaced          = "replaced"
	StatusReconcileRequired = "reconcile_required"
	StatusSucceeded         = "succeeded"
	StatusCancelled         = "cancelled"
)

// Refusals. Code maps each to a stable API code.
var (
	ErrUnavailable     = errors.New("the Base package upgrade is unavailable")
	ErrNoHomes         = errors.New("no Base uses this package")
	ErrCurrent         = errors.New("no newer release of this package is available")
	ErrNotGuidanceOnly = errors.New("the newer release changes more than Base guidance")
	ErrOtherOwner      = errors.New("a Base that uses this package belongs to another owner")
	ErrPinMismatch     = errors.New("a Base or linked project is not pinned to the installed release")
	ErrMirrorsDisagree = errors.New("the saved copies of a Base or linked project disagree")
	ErrRepairActive    = errors.New("a project role repair for a linked project is in progress")
	ErrUpgradeActive   = errors.New("another upgrade of this package is in progress or needs reconciliation")
	ErrReviewStale     = errors.New("the review expired or no longer matches; review the upgrade again")
	ErrTooLarge        = errors.New("too many Bases or linked projects for one upgrade")
	// ErrReconcileRequired means the operation stopped with records it cannot
	// account for; the affected Homes stay read-only until the owner reconciles.
	ErrReconcileRequired = errors.New("the upgrade stopped and needs reconciliation")
)

// Code is the stable API code for a refusal.
func Code(err error) string {
	for _, known := range []struct {
		err  error
		code string
	}{
		{ErrNoHomes, "home_upgrade_no_homes"}, {ErrCurrent, "home_upgrade_current"},
		{ErrNotGuidanceOnly, "home_upgrade_not_guidance_only"}, {ErrOtherOwner, "home_upgrade_other_owner"},
		{ErrPinMismatch, "home_upgrade_pin_mismatch"}, {ErrMirrorsDisagree, "home_upgrade_mirrors_disagree"},
		{ErrRepairActive, "home_upgrade_repair_active"}, {ErrUpgradeActive, "home_upgrade_active"},
		{ErrReviewStale, "home_upgrade_review_stale"}, {ErrTooLarge, "home_upgrade_too_large"},
		{ErrReconcileRequired, "home_upgrade_reconcile_required"},
	} {
		if errors.Is(err, known.err) {
			return known.code
		}
	}
	return "home_upgrade_unavailable"
}

// Target is the release the Plugins page would install for a plugin, inspected
// without installing: a reviewed release from its pinned source, or a local
// install's recorded source (Source empty).
type Target struct {
	Source     string
	Format     plugin.SourceFormat
	Inspection plugin.ReplacementTarget
}

// Plugins is the host's plugin manager seen by the upgrade.
type Plugins interface {
	List() ([]plugin.InstalledPlugin, error)
	// Target resolves and inspects, newest first, the releases newer than the
	// installed one that the upgrade may move onto, offers each loadable one to
	// accept, and returns the first accept takes. For a reviewed install these
	// are its reviewed releases and, while it is below the floor, the floors
	// its provider moved past; otherwise the recorded source. It returns
	// ErrCurrent when nothing newer is taken, and accept's own error or a
	// failed verification otherwise (tags-by-kind 2.1).
	Target(ctx context.Context, installed plugin.InstalledPlugin, accept func(Target) (bool, error)) (Target, error)
	// Replace installs exactly target through the ordinary replacement path,
	// which consults the replacement guard.
	Replace(ctx context.Context, name string, target Target) error
}

// Profiles is the global agent library.
type Profiles interface {
	GetAgent(name string) (*agent.Agent, bool)
	UpdateAgent(name string, updateFn func(*agent.Agent) error) error
}

// Plan is everything one upgrade will do, derived only from installed and
// inspected package evidence and the Homes' own records. Its digest binds a
// review to a commit.
type Plan struct {
	OwnerID         string        `json:"owner_id"`
	PluginID        string        `json:"plugin_id"`
	FromVersion     string        `json:"from_version"`
	FromFingerprint string        `json:"from_fingerprint"`
	FromGeneration  uint64        `json:"from_generation"`
	ToVersion       string        `json:"to_version"`
	ToFingerprint   string        `json:"to_fingerprint"`
	Programs        []PlanProgram `json:"programs"`
	Homes           []PlanHome    `json:"homes"`
	// TrashedHomes keep their old pin and stay read-only if restored.
	TrashedHomes int `json:"trashed_homes"`
	// Bind the review separately from the runtime fingerprint used by owners.
	ReviewFingerprint string `json:"review_fingerprint,omitempty"`
	// An artwork-only update must not be described as new Base guidance.
	IconChanged bool `json:"icon_changed,omitempty"`
	// DashboardChange says what the release does to the plugin's dashboard
	// declaration as a whole: "added", "changed", "removed", or "" when it is
	// the same.
	DashboardChange string `json:"dashboard_change,omitempty"`
	// DashboardPageChange and DashboardTreeChange say the same of each part a
	// dashboard may declare: its full-page tab, and the columns it adds to the
	// Files tab. The review words each part on its own, so a release that adds
	// a tab beside columns it already had says only that. The review lists the
	// new tab and everything it reads in full.
	DashboardPageChange string `json:"dashboard_page_change,omitempty"`
	DashboardTreeChange string `json:"dashboard_tree_change,omitempty"`
}

// Dashboard change kinds.
const (
	DashboardAdded   = "added"
	DashboardChanged = "changed"
	DashboardRemoved = "removed"
)

// PlanProgram is one Home declaration the package contributes.
type PlanProgram struct {
	AddsExperience       bool                                     `json:"adds_experience,omitempty"`
	AddsStudioQuestions  bool                                     `json:"adds_studio_questions,omitempty"`
	ReviewedDeclarations *workspace.ReviewedHomeDeclarations      `json:"reviewed_declarations,omitempty"`
	DisplayWords         []projecttemplates.HomeDisplayWordChange `json:"display_words,omitempty"`
	// AddedDefaultHomeName is disclosed in the review but is not a rebind operation.
	AddedDefaultHomeName string                                  `json:"added_default_home_name,omitempty"`
	ProgramID            string                                  `json:"program_id"`
	From                 workspace.AssistantProgramHomeOwner     `json:"from"`
	ToDeclarationDigest  string                                  `json:"to_declaration_digest"`
	RolePrompts          []projecttemplates.HomeRolePromptChange `json:"role_prompts"`
	// AddsHomeProfile says the newer release adds a profile card to this Home
	// declaration; HomeProfileTitle is the card's declared title. The card is
	// empty after the upgrade: nothing is detected or read until the owner
	// opens it.
	AddsHomeProfile  bool   `json:"adds_home_profile,omitempty"`
	HomeProfileTitle string `json:"home_profile_title,omitempty"`
	// AddsProjectCard says the newer release adds the package's words for
	// this Home's project card and roster (PRD #792 FR10); ProjectCardNoun and
	// ProjectCardNounPlural are the declared words, and ProjectCardWords is the
	// snapshot the commit writes on each Home with the pin.
	AddsProjectCard       bool                        `json:"adds_project_card,omitempty"`
	ProjectCardNoun       string                      `json:"project_card_noun,omitempty"`
	ProjectCardNounPlural string                      `json:"project_card_noun_plural,omitempty"`
	ProjectCardWords      *workspace.ProjectCardWords `json:"project_card_words,omitempty"`
	// AddsProjectCardFields are fields the newer release appends to a card
	// this Home declaration already has (home-songs-style); each is empty on
	// every project after the upgrade. ProjectCardNoun and
	// ProjectCardNounPlural then hold the newer card's words, and
	// ProjectCardWords its snapshot.
	AddsProjectCardFields []PlanProjectCardField `json:"adds_project_card_fields,omitempty"`
	// AddsProjectSheet says the newer release adds the Home's sheet, the columns
	// its Manager can ask an app's plugin to fill in. The upgrade reads nothing;
	// ProjectSheetNounPlural is the release's own word for its projects.
	AddsProjectSheet       bool   `json:"adds_project_sheet,omitempty"`
	ProjectSheetNounPlural string `json:"project_sheet_noun_plural,omitempty"`
	// AddsResourceAttachments are resource workspaces the newer release lets
	// this Home have. Nothing is created, staffed or read by the upgrade; the
	// owner sets one up afterwards.
	AddsResourceAttachments []PlanResourceAttachment `json:"adds_resource_attachments,omitempty"`
	// TagKinds says what the newer release brings to the card's tags field's
	// kinds (tags-by-kind R31), for the review: "Tags get kinds: Genre, Type,
	// Mood, with 19 starter words." Nothing is written for it: every song
	// keeps its tags, and each Base draws its list from the installed release.
	TagKinds *PlanTagKinds `json:"tag_kinds,omitempty"`
	// AddsProjectTeam is the song team the newer release adds for this Base
	// (plain-song-team R31, R32): songs of the apps it names can be put on the
	// map. Nothing is put on the map, created or hired by the upgrade.
	AddsProjectTeam *PlanProjectTeam `json:"adds_project_team,omitempty"`
}

// PlanProjectTeam is an added song team as the review names it: its role
// labels, by the host table's names for its file types the apps whose
// projects it takes, and the newer card's plural noun for those projects
// (empty when the Base declares no card).
type PlanProjectTeam struct {
	BlueprintID string   `json:"blueprint_id"`
	RoleLabels  []string `json:"role_labels,omitempty"`
	Apps        []string `json:"apps,omitempty"`
	NounPlural  string   `json:"noun_plural,omitempty"`
}

// PlanTagKinds is the kinds an upgrade brings to the tags field labelled
// FieldLabel: Added when it had none, the labels of the kinds that arrive, and
// how many starter words arrive.
type PlanTagKinds struct {
	FieldLabel string `json:"field_label"`
	// Noun is the newer card's word for one project, for the review.
	Noun  string   `json:"noun,omitempty"`
	Added bool     `json:"added,omitempty"`
	Kinds []string `json:"kinds,omitempty"`
	Words int      `json:"words"`
}

// PlanProjectCardField is one appended card field, in the package's words.
type PlanProjectCardField struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Kind  string `json:"kind"`
}

// PlanResourceAttachment is one added resource attachment, in the Home
// package's own words.
type PlanResourceAttachment struct {
	ProviderPluginID string `json:"provider_plugin_id"`
	BlueprintID      string `json:"blueprint_id"`
	Label            string `json:"label"`
	Description      string `json:"description"`
}

// PlanHome is one affected Home.
type PlanHome struct {
	HomeID        string        `json:"home_id"`
	Name          string        `json:"name"`
	ProgramID     string        `json:"program_id"`
	StateRevision int64         `json:"state_revision"`
	Projects      []PlanProject `json:"projects"`
	Agents        []PlanAgent   `json:"agents"`
	// Description is what a wording release that changes the type description
	// does to this Home's own description: DescriptionReplace while it still
	// equals the older type description, DescriptionKeep once the owner edited
	// it, and "" when the type description does not change.
	Description string `json:"description,omitempty"`
}

// Description actions. The commit checks again at its write, so a
// description edited after the review is kept.
const (
	DescriptionReplace = "replace"
	DescriptionKeep    = "keep"
)

// PlanProject is one project linked to an affected Home.
type PlanProject struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Agent prompt actions. An agent's prompt is replaced only while it still
// equals the old role prompt exactly; an edited prompt is kept.
const (
	AgentReplace = "replace"
	AgentKeep    = "keep"
	AgentMissing = "missing"
)

// PlanAgent is one agent staffed in a Home role whose prompt changes. Its
// profile and its Home copy are decided separately.
type PlanAgent struct {
	RoleID    string `json:"role_id"`
	RoleLabel string `json:"role_label"`
	AgentName string `json:"agent_name"`
	Profile   string `json:"profile"`
	HomeCopy  string `json:"home_copy"`
}

// Review is a plan the owner may commit until it expires.
type Review struct {
	Token     string             `json:"token"`
	ExpiresAt time.Time          `json:"expires_at"`
	Plan      Plan               `json:"plan"`
	Trust     plugin.TrustReport `json:"trust"`
}

// Operation is the durable record of one committed upgrade.
type Operation struct {
	ID               string    `json:"id"`
	PluginID         string    `json:"plugin_id"`
	Status           string    `json:"status"`
	Plan             Plan      `json:"plan"`
	TargetGeneration uint64    `json:"target_generation,omitempty"`
	Outcome          Outcome   `json:"outcome"`
	CreatedAt        time.Time `json:"created_at"`
	UpdatedAt        time.Time `json:"updated_at"`
}

// Outcome is what the operation actually did, or why it stopped.
type Outcome struct {
	Reason string         `json:"reason,omitempty"`
	Agents []AgentOutcome `json:"agents,omitempty"`
}

// AgentOutcome is what happened to one staffed agent's prompt.
type AgentOutcome struct {
	HomeID    string `json:"home_id"`
	RoleID    string `json:"role_id"`
	AgentName string `json:"agent_name"`
	Profile   string `json:"profile"`
	HomeCopy  string `json:"home_copy"`
}

// What became of a review whose commit started no operation.
const (
	// ReviewPending: not committed, and still committable. A commit may not
	// have arrived yet, may still be checking the release before its claim,
	// or was refused before it claimed anything.
	ReviewPending = "pending"
	// ReviewExpired: never committed, and it never can be now.
	ReviewExpired = "expired"
	// ReviewUnknown: there is no such review for this owner and package.
	ReviewUnknown = "unknown"
)

// Attempt is what became of the commit of one review: the operation it
// started, or, when there is none, the review's own state. A review is
// consumed in the same transaction that creates its operation, so it names
// at most one operation and never another review's.
type Attempt struct {
	Operation *Operation
	Review    string
}

// Active reports whether the operation still holds its package's slot.
func (o Operation) Active() bool {
	return o.Status == StatusClaimed || o.Status == StatusReplaced || o.Status == StatusReconcileRequired
}
