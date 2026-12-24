package sessionhttp

import (
	"cmp"
	"context"
	"crypto/sha256"
	"fmt"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/folderagent"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// everydayPlaceKey is a found folder's key. It comes from the folder alone, so
// it is the same on every scan and can be made again from a saved workspace.
func everydayPlaceKey(path, identity string) string {
	return "found-" + fmt.Sprintf("%x", sha256.Sum256([]byte("found\x00"+path+"\x00"+identity)))[:24]
}

// addedPlace recognizes a workspace Quick setup made for a found folder, with no
// scan held. Such a workspace's ID was made from the folder's found key and the
// HQ, so only the same folder under the same HQ gives that ID again. One of the
// three whose folder has since moved was made from its own key, and never
// matches: having no known kind today is not evidence of having been found.
//
// The place carries the identity recorded then. foundFolder compares it with
// what is at the path now.
func (h *Handler) addedPlace(ws *workspace.Workspace, owner, hq string) (everydayPlace, bool) {
	var no everydayPlace
	if ws == nil || owner == "" || hq == "" || ws.OwnerUserID != owner || (ws.Status != "" && ws.Status != workspace.StatusActive) {
		return no, false
	}
	identity, _ := ws.SharedData[everydayRootKey].(string)
	ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
	if identity == "" || err != nil || ref == nil {
		return no, false
	}
	place := everydayPlace{key: everydayPlaceKey(ref.Path, identity), path: ref.Path, identity: identity}
	if ws.ID != everydayID(place.row().witness(owner, hq)) {
		return no, false
	}
	// A place that has since become one of the three is that folder's row.
	switch h.folderManager.KnownRootPolicy(ref.Path) {
	case folderlook.RootDocuments, folderlook.RootDownloads, folderlook.RootDesktop:
		return no, false
	}
	return place, true
}

func (place everydayPlace) row() everydayFolder {
	return everydayFolder{Key: place.key, Name: filepath.Base(place.path), Path: place.path, identity: place.identity, found: true}
}

// addedPlaces are the found folders Quick setup made workspaces of, in a stable
// order. It reads saved workspaces, never a folder's contents.
func (h *Handler) addedPlaces(owner, hq string) []everydayPlace {
	ids, _ := h.workspaceStore.List()
	var places []everydayPlace
	for _, id := range ids {
		ws, err := h.workspaceStore.Get(id)
		if err != nil {
			continue
		}
		if place, ok := h.addedPlace(ws, owner, hq); ok {
			places = append(places, place)
		}
	}
	slices.SortFunc(places, func(a, b everydayPlace) int {
		return cmp.Or(
			strings.Compare(strings.ToLower(filepath.Base(a.path)), strings.ToLower(filepath.Base(b.path))),
			strings.Compare(a.path, b.path))
	})
	return places
}

// openPlaceRole says a found place's role is still open, for Home's way back
// into Quick setup. It checks the saved workspace and the anchor's identity.
func (h *Handler) openPlaceRole(ws *workspace.Workspace, owner string) bool {
	if ws.SharedData[workspace.EverydayVacancyKey] == nil || ws.ParentID != "" || !h.OrdinaryWorkspace(ws) {
		return false
	}
	hq := h.folderManager.EverydayHQ(context.Background(), owner)
	place, ok := h.addedPlace(ws, owner, hq)
	return ok && directoryid.At(place.path) == place.identity && place.row().vacancy(ws, owner, hq) != ""
}

// everydayAgent is one of the person's own agents a found place can have.
type everydayAgent struct {
	folderagent.HireAgent
	Character string `json:"character,omitempty"`
	witness   string
}

// everydayAgents are the agents the folder hire card offers, without any that is
// a workspace's own manager: that one leaves for the Trash with its workspace,
// and no other workspace's chat may address it.
func (h *Handler) everydayAgents(ctx context.Context, owner string, profiles store.StaffingSnapshot) []everydayAgent {
	var agents []everydayAgent
	for _, offered := range h.folderManager.EverydayAgents(ctx, owner) {
		index := slices.IndexFunc(profiles.Profiles, func(p store.StaffingProfile) bool { return p.Name == offered.Name })
		profile, ok := h.agentStore.GetAgent(offered.Name)
		if index < 0 || !ok || profile == nil || profile.WorkspaceManager != nil {
			continue
		}
		agent := everydayAgent{HireAgent: offered, witness: profiles.Profiles[index].Witness}
		if profile.Appearance != nil && profile.Appearance.Mode == types.AppearanceModeCharacter {
			agent.Character = profile.Appearance.CharacterCatalogID()
		}
		agents = append(agents, agent)
	}
	return agents
}

// proposeManagers fills in what the card opens on for each found place with an
// open role: a name the hire accepts, the ordinary brief, and a face. It returns
// the person's own agents to choose from instead.
func (h *Handler) proposeManagers(ctx context.Context, owner string, rows []everydayFolder) []everydayAgent {
	var open []*everydayFolder
	var worn []string
	for i := range rows {
		if row := &rows[i]; row.HireReview != "" && row.found {
			open = append(open, row)
		} else if row.HireReview != "" {
			worn = append(worn, row.Character)
		}
	}
	if len(open) == 0 || h.agentStore == nil {
		return nil
	}
	profiles := store.ReadStaffingSnapshot(ctx, h.agentStore)
	agents := h.everydayAgents(ctx, owner, profiles)
	taken := map[string]bool{}
	for _, name := range h.agentStore.ListAgents() {
		taken[strings.ToLower(name)] = true
	}
	faces := h.folderManager.EverydayCharacters(ctx, len(open), worn)
	for i, row := range open {
		row.Brief = folderagent.WorkspaceManagerBrief("")
		row.Character = faces[i]
		// A hire that stopped halfway made this profile for this very role.
		if pending, ok := h.pendingEverydayProfile(*row, profiles); ok && pending.Name != "" {
			row.ManagerName = pending.Name
			if profile, ok := h.agentStore.GetAgent(pending.Name); ok && profile != nil && profile.Metadata != nil && profile.Metadata.Description != "" {
				row.Brief = profile.Metadata.Description
			}
			continue
		}
		first := managerName(row.Name, "")
		for _, agent := range agents {
			if strings.EqualFold(agent.Name, first) {
				row.Existing = agent.Name
			}
		}
		name := first
		for n := 2; taken[strings.ToLower(name)]; n++ {
			name = managerName(row.Name, " "+strconv.Itoa(n))
		}
		taken[strings.ToLower(name)] = true
		row.ManagerName = name
	}
	return agents
}

// managerName is "<Folder> Manager" within the rules a hired name has, whatever
// the folder is called.
func managerName(folder, suffix string) string {
	suffix = " Manager" + suffix
	clean := strings.Map(func(r rune) rune {
		if strings.ContainsRune(`/\:`, r) || unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return ' '
		}
		return r
	}, strings.ToValidUTF8(folder, " "))
	words := []rune(strings.Join(strings.Fields(clean), " "))
	if room := folderagent.AgentNameMaxRunes - len([]rune(suffix)); len(words) > room {
		words = words[:room]
	}
	if name := strings.TrimSpace(string(words)); name != "" {
		return name + suffix
	}
	return "Folder" + suffix
}

// foundLook is the first look a found place can start: made by Quick setup
// under this HQ, still on its folder, with the manager it has now.
func (h *Handler) foundLook(owner, hq, id string) (folderagent.EverydayLook, bool) {
	var no folderagent.EverydayLook
	ws, err := h.anchorStore().Get(id)
	if err != nil {
		return no, false
	}
	place, ok := h.addedPlace(ws, owner, hq)
	if !ok || h.folderManager.KnownRootPolicy(place.path) != folderlook.RootOrdinary {
		return no, false
	}
	look, ok := h.anchoredLook(owner, id, true)
	if !ok {
		return no, false
	}
	row := h.foundFolder(place, h.everydayGuards(), owner, hq, "")
	if row.Problem != "" || row.WorkspaceID != id || row.Manager != look.Agent || row.Path != look.Root || row.identity != look.Identity {
		return no, false
	}
	return look, true
}

// lookState is where a found place's look stands once there is one, and whether
// it waits for other looks to end.
func (h *Handler) lookState(owner, id string) (state string, waiting bool) {
	rec, err := h.folderManager.Record(owner, id)
	if err != nil {
		return "", false
	}
	return string(rec.State), h.folderManager.WaitingTurn(rec.Key())
}

// stillRowsFolder checks, inside the attach commit, that the workspace is still
// on the row's own folder: its known kind, or the rule for a found place.
func (h *Handler) stillRowsFolder(ws *workspace.Workspace, ref *workspace.DirectoryReference, row *everydayFolder, owner, hq string) bool {
	if !row.found {
		return h.knownAnchorKind(ws, ref) == row.Key
	}
	place, ok := h.addedPlace(ws, owner, hq)
	return ok && place.key == row.Key && directoryid.At(place.path) == row.identity
}
