package workspace

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/diridentity"
	"github.com/johnjallday/ori-agent/internal/mcp"
)

// HomeConversionTarget is server-held review material, not a directory grant.
// The source path is checked while disconnecting it and is never saved on the Home.
type HomeConversionTarget struct {
	WorkspaceID, Owner, Lead, LeadInstance, Reference, Source, Witness string
	AccessDigest                                                       string
	Version                                                            int64
}

// HomeConversionAccessDigest binds the whole roster and the access controls
// being retired or retained. A portable mirror with a different shape at the
// same version must not be normalized into the reviewed shape by this write.
func HomeConversionAccessDigest(w *Workspace) string {
	// SQLite materializes absent top-level access lists as empty slices. Use
	// the workspace wire format (omitempty) rather than hashing null vs [].
	material := Workspace{AgentInstances: w.GetAgentInstances(), DirectoryReferences: w.DirectoryReferences, MCPBindings: w.GetMCPBindings(), AgentMCPAccess: w.AgentMCPAccess, AgentSkillAccess: w.AgentSkillAccess, Toolboxes: w.Toolboxes, ToolboxAssignments: w.ToolboxAssignments, SharedData: map[string]any{AnchorDirectoryReferenceIDKey: w.AnchorDirectoryReferenceID(), PrimaryDirectoryIDKey: w.SharedData[PrimaryDirectoryIDKey]}}
	data, err := json.Marshal(&material)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

var ErrHomeConversionChanged = errors.New("the workspace, its work folder or its manager changed; review Base setup again")
var ErrHomeConversionAccess = errors.New("this workspace has other access or active setup that cannot safely be carried into a Base")

// planHomeDisconnect accepts only the ordinary source reference, the optional
// reference to Ori's own directory, and their stock filesystem connections.
// No mutation on a refusal. A retained workspace-files connection is narrowed,
// never recreated: a removed or disabled connection must stay that way.
func planHomeDisconnect(w *Workspace, t HomeConversionTarget, own string) ([]DirectoryReference, []MCPBinding, error) {
	if w == nil || w.ID != t.WorkspaceID || t.Owner == "" || w.OwnerUserID != t.Owner || w.Version != t.Version || t.AccessDigest == "" || t.AccessDigest != HomeConversionAccessDigest(w) || w.EntryAgentName() != t.Lead || t.Reference == "" || t.Witness == "" || !filepath.IsAbs(own) || !filepath.IsAbs(t.Source) || foldersOverlap(own, t.Source) {
		return nil, nil, ErrHomeConversionChanged
	}
	lead, ok := w.FindUniqueAgentInstance(t.Lead, "")
	if !ok || lead.ID != t.LeadInstance || lead.ID == "" {
		return nil, nil, ErrHomeConversionChanged
	}
	if _, _, busy := OpenTicket(w); busy {
		return nil, nil, ErrPromoteActiveWork
	}
	// An installation-only binding slot can restore private connection settings.
	// A review of the visible folder is not consent to drop or carry that slot.
	if w.WorkspaceLocalConfigID != "" {
		return nil, nil, ErrHomeConversionAccess
	}
	if w.Kind == groupWorkspaceKind || w.ParentID != "" || w.GetStatus() != StatusActive || w.Designation != "" || w.GetAssistantProgramState() != nil || w.GetAssistantProjectLink() != nil || w.Shape() == ShapeImported || w.ProjectPath != "" || w.AllowNativeMCPCLI || w.MissionEnabled || len(w.ScheduledTasks) > 0 || len(w.InstalledCapabilities) > 0 || w.RuntimeState != nil || len(w.SkillBindings) > 0 || len(w.Folders) > 0 || w.SetupWizardProgress != nil || w.PendingPlan != nil || len(w.DynamicAgentRequests) != 0 {
		return nil, nil, ErrHomeConversionAccess
	}
	if p := w.GetTemplateProvenance(); p != nil && (!p.Builtin || p.TemplateID != "blank" || p.AssistantProgram != nil || p.GroupRequirement != nil || p.PluginOwner != nil || p.UserTemplateOwner != nil) {
		return nil, nil, ErrHomeConversionAccess
	}
	if anchor := w.AnchorDirectoryReferenceID(); anchor != "" && anchor != t.Reference {
		return nil, nil, ErrHomeConversionAccess
	}
	if real, err := filepath.EvalSymlinks(t.Source); err != nil || real != t.Source {
		return nil, nil, ErrHomeConversionChanged
	}
	info, err := os.Lstat(t.Source) // #nosec G304 G703 -- exact host-resolved reference and physical witness are rechecked.
	if err != nil || !info.IsDir() || diridentity.Of(info) != t.Witness {
		return nil, nil, ErrHomeConversionChanged
	}
	found := false
	var refs []DirectoryReference
	for _, ref := range w.DirectoryReferences {
		if ref.Purpose != "" || ref.WorkspaceID != w.ID {
			return nil, nil, ErrHomeConversionAccess
		}
		switch {
		case ref.ID == t.Reference:
			if found || ref.Path != t.Source {
				return nil, nil, ErrHomeConversionChanged
			}
			found = true
		case ref.Path == own && len(refs) == 0:
			ref.Path = filepath.Join(own, FilesDir)
			refs = append(refs, ref)
		default:
			return nil, nil, ErrHomeConversionAccess
		}
	}
	if !found {
		return nil, nil, ErrHomeConversionChanged
	}
	var bindings []MCPBinding
	for _, b := range w.GetMCPBindings() {
		if !isFilesystemBinding(b) || b.ID == "" || len(b.Scope) != 0 || len(b.CapabilityMappings) != 0 {
			return nil, nil, ErrHomeConversionAccess
		}
		for field := range b.Config {
			if field != "roots" && field != linkedFoldersConfigKey {
				return nil, nil, ErrHomeConversionAccess
			}
		}
		grants := linkedFolderGrants(b)
		if raw, ok := b.Config[linkedFoldersConfigKey]; ok {
			// Unlike a runtime read, an edit must not drop malformed or future grants.
			encoded, err := json.Marshal(raw)
			if err != nil {
				return nil, nil, ErrHomeConversionAccess
			}
			parsed := map[string]linkedFolderGrant{}
			dec := json.NewDecoder(bytes.NewReader(encoded))
			dec.DisallowUnknownFields()
			if dec.Decode(&parsed) != nil || len(parsed) != 1 || parsed[t.Reference].Path != t.Source {
				return nil, nil, ErrHomeConversionAccess
			}
		}
		// Check the literal roots: do not normalize an unrecognized entry away.
		var roots []string
		switch raw := b.Config["roots"].(type) {
		case []string:
			roots = raw
		case []any:
			for _, item := range raw {
				s, ok := item.(string)
				if !ok {
					return nil, nil, ErrHomeConversionAccess
				}
				roots = append(roots, s)
			}
		case nil:
		default:
			return nil, nil, ErrHomeConversionAccess
		}
		switch {
		case b.Alias == AnchorFolderMCPAlias && w.AnchorDirectoryReferenceID() == t.Reference && slices.Equal(roots, []string{t.Source}):
		case isBuiltinWorkspaceFilesBinding(b) && len(roots) == 0 && len(grants) == 1:
		case isBuiltinWorkspaceFilesBinding(b) && slices.Equal(roots, []string{own}):
			b.Config = map[string]any{"roots": []string{filepath.Join(own, FilesDir), filepath.Join(own, NotesDir)}}
			bindings = append(bindings, b)
		default:
			return nil, nil, ErrHomeConversionAccess
		}
	}
	if len(refs) != 0 && len(bindings) == 0 && synthesizeFilesystemBinding(w.GetMCPBindings(), w) == nil {
		return nil, nil, ErrHomeConversionAccess // dropping the last explicit binding would enable a new implicit one
	}
	return refs, bindings, nil
}

func ReviewHomeDisconnect(w *Workspace, t HomeConversionTarget, own string) error {
	_, _, err := planHomeDisconnect(w, t, own)
	return err
}

// ConvertIndependentHome publishes the disconnect and pinned provider identity
// in one fenced workspace update, under the same uniqueness lock as creation.
// No child, role, root, or scan. Never reuses another Home. retire stops the
// old runtime connections before the update is published and before staffing.
// setup, when not nil, is the one-press set-up's record (folder name only),
// written in the same update so a Base never exists without it.
func (s *AssistantProgramStore) ConvertIndependentHome(t HomeConversionTarget, declaration *AssistantProgramDeclaration, owner AssistantProgramHomeOwner, words *ProjectCardWords, receipt string, setup *HomeSetupProgress, retire func(*Workspace) error) (*Workspace, error) {
	if s == nil || s.store == nil || !owner.Valid() || !lowerHex(receipt, 64) || declaration == nil || declaration.SchemaVersion != AssistantProgramSchemaVersion || declaration.ID != owner.ProgramID || retire == nil || (setup != nil && !setup.Open()) {
		return nil, ErrAssistantProgramUnavailable
	}
	resolver, ok := s.store.(FolderResolver)
	if !ok {
		return nil, ErrHomeConversionAccess
	}
	own, err := resolver.GetFolderPath(t.WorkspaceID)
	if err != nil {
		return nil, err
	}
	key := AssistantProgramKey{OwnerUserID: t.Owner, PluginID: owner.PluginID, ProgramID: owner.ProgramID}.Normalize()
	assistantProgramProvisionMu.Lock()
	defer assistantProgramProvisionMu.Unlock()
	// Unlike ordinary lookup, absence must be proven even when a row is unreadable.
	ids, err := s.store.List()
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		ws, e := s.store.Get(id)
		if e != nil || ws == nil {
			return nil, ErrAssistantProgramUnavailable
		}
		if state := ws.GetAssistantProgramState(); state != nil && state.Key.Normalize() == key {
			return nil, ErrHomeConversionChanged
		}
	}
	err = s.store.Update(t.WorkspaceID, func(w *Workspace) error {
		refs, bindings, err := planHomeDisconnect(w, t, own)
		if err != nil {
			return err
		}
		if m, ok := s.store.(MirrorWorkspaceProvider); ok {
			other, mirrored, e := m.GetMirrorWorkspace(w.ID)
			if e != nil {
				return e
			}
			if mirrored {
				if e = ReviewHomeDisconnect(other, t, own); e != nil {
					return ErrWorkspaceMirrorsDiverged
				}
			}
		}
		// Do not turn a pre-existing symlink into a root for the group or its children.
		for _, sub := range []string{FilesDir, NotesDir, SubWorkspacesDir} {
			path := filepath.Join(own, sub)
			// #nosec G304 G703 -- fixed subdirectory of the store-resolved sidecar
			if err := os.Mkdir(path, 0o750); err != nil && !errors.Is(err, os.ErrExist) {
				return err
			}
			fi, err := os.Lstat(path) // #nosec G304 G703 -- verify the store-resolved content directory, rejecting symlinks.
			if err != nil || !fi.IsDir() {
				return fmt.Errorf("%w: invalid workspace content directory", ErrHomeConversionAccess)
			}
		}
		if err := retire(w); err != nil {
			return err
		}
		w.DirectoryReferences, w.MCPBindings = refs, bindings
		delete(w.SharedData, AnchorDirectoryReferenceIDKey)
		if primary, _ := w.SharedData[PrimaryDirectoryIDKey].(string); primary == t.Reference {
			delete(w.SharedData, PrimaryDirectoryIDKey)
		}
		w.Kind = groupWorkspaceKind
		w.SetAssistantProgramState(&AssistantProgramState{SchemaVersion: AssistantProgramStateSchemaVersion, StateRevision: 1, Key: key, Declaration: CloneAssistantProgramDeclaration(declaration), PluginAvailable: true, HomeProvider: &owner, ProjectCardWords: projectCardWordsForPin(&owner, words), ConversionReceipt: receipt, ConvertedAt: time.Now().UTC(), HomeSetup: setup.Clone()})
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.store.Get(t.WorkspaceID)
}

// lockHomeRuntime orders the disconnect against resolves that read the old
// workspace before materializing its connections (including synthetic ones).
var homeRuntimeLocks LockTable

func (r *AgentRuntimeResolver) WithHomeDisconnect(id string, fn func(func(*Workspace) error) error) error {
	if r == nil {
		return ErrHomeConversionAccess
	}
	unlock := homeRuntimeLocks.Lock(id)
	defer unlock()
	return fn(func(before *Workspace) error {
		bindings := before.GetMCPBindings()
		bindings = append(bindings, MCPBinding{ID: synthesizedFilesystemBindingID, ServerName: "filesystem"})
		registry, ok := r.mcpRegistry.(interface {
			ListServers() []mcp.ServerConfig
			RemoveServer(string) error
		})
		if !ok {
			return ErrHomeConversionAccess
		}
		known := map[string]bool{}
		for _, binding := range bindings {
			known[RuntimeMCPServerName(id, binding.ServerName, binding.ID)] = true
		}
		var retiring []string
		for _, server := range registry.ListServers() {
			if !strings.HasPrefix(server.Name, "ws:"+id+":mcp:") {
				continue
			}
			if !known[server.Name] {
				return ErrHomeConversionAccess
			}
			retiring = append(retiring, server.Name)
		}
		for _, name := range retiring {
			if err := registry.RemoveServer(name); err != nil {
				return err
			}
		}
		return nil
	})
}
