package folderagent

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/johnjallday/ori-agent/internal/directoryid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// EverydayHQ and EverydayRoot share the chooser's host configuration without
// entering the choose/hire flow (which includes a first look).
func (s *Service) EverydayHQ(ctx context.Context, owner string) string {
	if s == nil || s.deps.ActiveHQ == nil || owner == "" {
		return ""
	}
	return s.deps.ActiveHQ(ctx, owner)
}

func (s *Service) EverydayRoot(key string) (string, error) {
	if s == nil || s.deps.KnownFolderRoot == nil {
		return "", ErrUnavailable
	}
	return s.deps.KnownFolderRoot(key)
}

// EverydayHome is the home folder Quick setup may look across when the person
// allows it. It is never itself a folder to connect.
func (s *Service) EverydayHome() (string, error) {
	if s == nil || s.deps.HomeRoot == nil {
		return "", ErrUnavailable
	}
	return s.deps.HomeRoot()
}

// EverydayModels reuses the folder card's vetted choices, without changing
// the system default or starting the ordinary folder hire's automatic look.
func (s *Service) EverydayModels(ctx context.Context) []HireModel {
	if s == nil || s.deps.Hiring == nil {
		return nil
	}
	return s.deps.Hiring.Models(ctx)
}

const EverydayRootKey = workspace.EverydayRootKey

// EverydayLook names the exact dormant connection and seat the owner may
// opt into. This is deliberately separate from workspace creation.
type EverydayLook struct {
	Owner, WorkspaceID, Agent, Instance, Reference, Root, Identity, Binding string
}

func (look EverydayLook) Review() string {
	body, _ := json.Marshal(look)
	return fmt.Sprintf("everyday:%x", sha256.Sum256(body))
}

// ReviewEverydayLook is also run under the pin write lock. Never reactivate
// a customized connection, override another toolbox or grant another seat.
func ReviewEverydayLook(ws *workspace.Workspace) (EverydayLook, bool) {
	var no EverydayLook
	if ws == nil || ws.OwnerUserID == "" || ws.ParentID != "" || ws.Kind == "group" || ws.GetStatus() != workspace.StatusActive || ws.SharedData[workspace.EverydayVacancyKey] != nil || len(ws.AgentInstances) != 1 || len(ws.MCPBindings) != 1 {
		return no, false
	}
	lead, ok := ws.FindUniqueAgentInstance(ws.EntryAgentName(), "")
	if !ok || lead == nil || lead.ID == "" || lead.Name == "" {
		return no, false
	}
	ref, err := ws.GetDirectoryReference(ws.AnchorDirectoryReferenceID())
	if err != nil || ref == nil || ref.Purpose != "" || ref.WorkspaceID != ws.ID || ref.ID == "" {
		return no, false
	}
	identity, _ := ws.SharedData[EverydayRootKey].(string)
	if identity == "" || directoryid.At(ref.Path) != identity {
		return no, false
	}
	b := ws.MCPBindings[0]
	allowed := append(ListingTools(), "read_file", "read_text_file", "read_media_file", "read_multiple_files")
	config, _ := json.Marshal(b.Config)
	want, _ := json.Marshal(map[string][]string{"roots": {ref.Path}})
	if b.ID == "" || b.Alias != workspace.AnchorFolderMCPAlias || b.ServerName != "filesystem" || b.Enabled || !b.ExplicitAccess || !b.IsRuntimeMCP() ||
		b.DeleteToolMode != workspace.DeleteToolsProvisioned || b.DefaultSideEffect != workspace.SideEffectRead || len(b.Scope)+len(b.ToolOverrides)+len(b.EnabledDeleteTools) != 0 ||
		string(config) != string(want) || !slices.Equal(b.AllowedTools, allowed) {
		return no, false
	}
	if _, exists := ws.GetToolbox("folder-agent-" + lead.ID); exists {
		return no, false
	}
	if _, explicit := ws.GetAgentMCPAccess(lead.ID); explicit {
		return no, false
	}
	if a, assigned := ws.GetToolboxAssignment(lead.ID); assigned {
		// Restart can make the initial empty seat explicit. No other
		// assignment may be replaced by the first-look pin.
		d, exists := ws.GetToolbox(a.ToolboxID)
		if !exists || !ws.ToolboxMigration.Migrated() || a.Provenance != workspace.ToolboxProvenanceMigration || a.Actor != "startup-migration" || a.ToolboxVersion != 1 || d.Version != 1 || d.Provenance != a.Provenance || d.Actor != a.Actor || d.Status != workspace.ToolboxStatusActive || len(d.MCPBindings)+len(d.Skills) != 0 {
			return no, false
		}
	}
	return EverydayLook{Owner: ws.OwnerUserID, WorkspaceID: ws.ID, Agent: lead.Name, Instance: lead.ID, Reference: ref.ID, Root: ref.Path, Identity: identity, Binding: b.ID}, true
}

func (s *Service) StartEverydayLook(ctx context.Context, look EverydayLook) error {
	return s.startCreatedAnchor(ctx, look.Owner, look.WorkspaceID, look.Agent, &look)
}
