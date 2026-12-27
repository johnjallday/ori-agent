package sessionhttp

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"unicode"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type musicProjectOptions struct {
	Base        string   `json:"base"`
	Destination string   `json:"destination"`
	Name        string   `json:"name"`
	Folder      string   `json:"folder,omitempty"`
	Files       []string `json:"files,omitempty"`
	Role        string   `json:"role,omitempty"`
	Assistant   string   `json:"assistant,omitempty"`
	Route       string   `json:"route,omitempty"`
	Version     string   `json:"version,omitempty"`
}

// These values never come from a browser. In particular the folder shown on
// the page isn't a path selection token.
type projectOffer struct {
	musicProjectOptions
	choice                                  projectlibrary.ProjectChoice
	reviewedParent                          os.FileInfo
	teamVersion, baseVersion, sourceWitness string
}

type musicItemRef struct {
	ID      string `json:"id"`
	Version string `json:"version"`
}

type musicProjectDraft struct {
	EntryID   string         `json:"entry_id"`
	Version   string         `json:"version"`
	File      string         `json:"file"`
	Access    string         `json:"access"`
	Assistant string         `json:"assistant"`
	Name      string         `json:"name"`
	Goal      string         `json:"goal"`
	Copies    []musicItemRef `json:"copies"`
}

func musicNoteVersion(n *session.WorkspaceNote) string {
	tags := slices.Clone(n.Tags)
	slices.Sort(tags)
	return musicDigest(n.ID, n.WorkspaceID, n.Name, n.Content, tags, n.CreatedAt.UTC(), n.UpdatedAt.UTC())
}

func musicDigest(parts ...any) string {
	data, err := json.Marshal(parts)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (h *Handler) projectRoute(scope projectlibrary.Scope, id string) (string, error) {
	child, err := h.workspaceTaskStore.Get(id)
	if err != nil || child == nil || child.ID != id || child.Status != workspace.StatusActive ||
		child.OwnerUserID != scope.OwnerUserID || !workspace.IsCanonicalWorkspaceSlug(child.FolderSlug) ||
		(!isMusicBase(scope) && child.ParentID != scope.HomeID) ||
		!workspace.WorkspaceInsideStation(h.workspaceTaskStore.Get, child, scope.HomeID) {
		return "", projectlibrary.ErrConflict
	}
	return "/workspaces/" + url.PathEscape(child.FolderSlug), nil
}

func (h *Handler) projectBaseVersion(scope projectlibrary.Scope, home *workspace.Workspace, offer *projectOffer) error {
	if !isMusicBase(scope) {
		return h.interestDestination(scope, home, offer)
	}
	if home == nil || home.Status != workspace.StatusActive || !h.assistantLibraryProviderEvidence(scope, home) {
		return projectlibrary.ErrUnavailable
	}
	destination := home.FolderSlug
	if h.workspaceStore != nil {
		path, err := h.workspaceStore.GetFolderPath(home.ID)
		if err != nil {
			return err
		}
		destination = path
	}
	state := home.GetAssistantProgramState()
	offer.Destination = destination
	offer.baseVersion = musicDigest(scope, home.Name, home.ParentID, home.FolderSlug, home.Kind, destination,
		state.HomeProvider, state.GroupTemplate, home.CreatedAt)
	return nil
}

func (h *Handler) projectTeamOffer(scope projectlibrary.Scope, home *workspace.Workspace, blueprint string, offer *projectOffer) error {
	shared, ok := h.blueprintSharingTeam(scope, home, blueprint)
	if !ok || len(shared.team.Roles) != 1 {
		return projectlibrary.ErrUnavailable
	}
	team := shared.team
	offer.Role = team.Roles[0].Label
	var definition string
	consent := home.GetAssistantProgramState().StaffingConsentFor(team.PluginID, team.BlueprintID)
	if consent != nil {
		if consent.Validate() != nil || (consent.Active() && consent.TeamDigest != team.Digest) {
			return projectlibrary.ErrConflict
		}
		// The tracking list grows as this very assignment is settled; it is
		// not a change of hire, role or approval.
		copy := *consent
		copy.Roles = slices.Clone(consent.Roles)
		for i := range copy.Roles {
			copy.Roles[i].Copies = nil
		}
		consent = &copy
		if consent.Active() && h.projectStaffing != nil && h.assistantWorkspaceRoleStaffer != nil {
			if role, ok := consent.Role(team.Roles[0].ID); ok && role.AgentName != "" {
				offer.sourceWitness, definition = h.projectStaffing.SharedSource(home.ID, shared.staffing(), role.AgentName)
				if offer.sourceWitness != "" {
					offer.Assistant = role.AgentName
				}
			}
		}
	}
	// Only an unconfirmed choice depends on the process-local witness.
	// Recovery compares the same approved hire and private definition,
	// then passes the newly resolved witness to the guarded assignment.
	offer.teamVersion = musicDigest(team.Digest, consent, definition)
	return nil
}

func (h *Handler) projectOptions(ctx context.Context, scope projectlibrary.Scope, home *workspace.Workspace, entry string) (projectOffer, error) {
	var offer projectOffer
	offer.Base = home.Name
	if entry != "" {
		if !isMusicBase(scope) {
			return offer, projectlibrary.ErrUnavailable
		}
		_, inspector := h.assistantLibraryActivatorWithInspector()
		if inspector == nil {
			return offer, projectlibrary.ErrUnavailable
		}
		choice, err := inspector.ChooseProject(ctx, scope, entry)
		if err != nil {
			return offer, err
		}
		if choice.WorkspaceID != "" {
			offer.Route, err = h.projectRoute(scope, choice.WorkspaceID)
			return offer, err
		}
		offer.choice = choice
		offer.Name, offer.Folder, offer.Files = choice.Name, choice.Folder, choice.Files
		if err = h.projectTeamOffer(scope, home, choice.Blueprint, &offer); err != nil {
			return offer, err
		}
	}
	if err := h.projectBaseVersion(scope, home, &offer); err != nil {
		return offer, err
	}
	offer.Version = musicDigest(offer.baseVersion, offer.choice.Version, offer.teamVersion, offer.sourceWitness, offer.Name, offer.Files, offer.Folder)
	return offer, nil
}

func (d musicProjectDraft) matches(offer projectOffer) bool {
	if offer.Route != "" || d.Version == "" || d.Version != offer.Version || d.Name == "" || strings.TrimSpace(d.Name) != d.Name ||
		len(d.Name) > 128 || strings.ContainsFunc(d.Name, unicode.IsControl) || len([]rune(d.Goal)) > 300 ||
		strings.Join(strings.Fields(d.Goal), " ") != d.Goal || strings.ContainsFunc(d.Goal, unicode.IsControl) {
		return false
	}
	if d.EntryID == "" {
		return offer.Folder == "" && d.File == "" && d.Access == "none" && d.Assistant == ""
	}
	return d.Access == "project_folder" && offer.Folder != "" && slices.Contains(offer.Files, d.File) &&
		(d.Assistant == "" || d.Assistant == offer.Assistant)
}

// An explicit selection is bound to both bytes and metadata. Listing a note
// or knowing another workspace's note ID never authorizes a copy or share.
func (h *Handler) reviewedMusicItems(ctx context.Context, homeID string, refs []musicItemRef) ([]*session.WorkspaceNote, error) {
	if len(refs) > 50 {
		return nil, projectlibrary.ErrLimit
	}
	var notes []*session.WorkspaceNote
	seen := make(map[string]bool)
	for _, ref := range refs {
		if ref.ID == "" || seen[ref.ID] || ref.Version == "" {
			return nil, projectlibrary.ErrConflict
		}
		seen[ref.ID] = true
		n, err := h.store.GetNote(ctx, ref.ID)
		if err != nil || n == nil || n.WorkspaceID != homeID || n.VaultRef != nil || collectedKind(n.Tags) == "" || musicNoteVersion(n) != ref.Version || collectedFromNote(n).Clipped {
			return nil, projectlibrary.ErrConflict
		}
		notes = append(notes, n)
	}
	return notes, nil
}

func (h *Handler) MusicProjectOptions(w http.ResponseWriter, r *http.Request) {
	scope, home, ok := h.baseCollectionScope(w, r)
	if !ok {
		return
	}
	var input struct {
		EntryID string `json:"entry_id"`
	}
	if !decodeLibraryAction(w, r, &input) {
		return
	}
	offer, err := h.projectOptions(r.Context(), scope, home, input.EntryID)
	if err != nil {
		if err == workspace.ErrMaxNestingDepthExceeded {
			respondCollected(w, http.StatusConflict, "nesting_limit", "This Base is at the nesting limit. Move it up a level before starting a project.")
			return
		}
		if !isMusicBase(scope) {
			respondCollected(w, http.StatusConflict, "unavailable", "Check this Base and its workspace folder before trying again.")
			return
		}
		respondCollected(w, http.StatusConflict, "unavailable", "Check the song’s link, project folder, plugins and team in this Base before trying again.")
		return
	}
	_ = orihttp.RespondSuccess(w, offer.musicProjectOptions)
}
