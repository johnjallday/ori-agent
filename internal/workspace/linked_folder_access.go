package workspace

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Write access to linked folders.
//
// A linked folder is read-only to agents unless the person asked for more when
// linking it. What they then get is one entry, keyed by the link's ID, on the
// filesystem connection the workspace's agents already write through: the same
// connection, tools and classification that reach the workspace's own files,
// with one more folder. There is no second record of access and no second
// write tool.
//
// It is an entry beside the connection's own roots rather than one more root
// because:
//
//   - the runtime honors it only while the link it names still exists at that
//     path, so nothing that removes a link can leave its access behind;
//   - roots are rewritten when a workspace's own folder moves, and a folder
//     elsewhere on the machine would be dropped from them;
//   - the workspace's own folder stays the first root, which is what a tool
//     call's relative path is resolved against.
//
// It is an entry on the existing connection rather than a connection of its
// own because tool names resolve to the first connection that offers them: a
// second connection's write_file would never be reached.
//
// MCPBinding.Config is machine-local (see splitWorkspaceLocalConfig), so a
// grant never leaves this machine with an exported or copied workspace.

// Access values of a linked folder, and of the request that links one.
const (
	LinkedFolderWrite = "write"
	LinkedFolderRead  = "read"
)

// linkedFoldersConfigKey is the MCPBinding.Config entry holding the grants.
const linkedFoldersConfigKey = "linked_folders"

// linkedFolderWriteTool stands for "can change files" wherever access is
// computed: a connection that offers it offers the rest of the write tools.
const linkedFolderWriteTool = "write_file"

// workspaceFilesWriteTools are the filesystem MCP server's tools that change
// files. None of them deletes. The Add dialog's sentence about linked folders
// is worded from this list (retire-workspace-resources FR-10).
var workspaceFilesWriteTools = []string{
	"write_file", "append_file", "edit_file", "create_directory", "move_file", "copy_file",
}

// linkedFolderGrant is one linked folder agents may change.
type linkedFolderGrant struct {
	// Path is the folder's resolved path when access was granted. A link whose
	// path no longer matches it, or a path that has since become a symbolic
	// link to somewhere else, grants nothing.
	Path string `json:"path"`
	// Carried marks access the folder already had through the connection Ori
	// synthesizes for a workspace without one, written down unchanged when a
	// real connection took its place.
	Carried bool `json:"carried,omitempty"`
}

// LinkedFolderRefusal says why a folder could not be linked for writing. It is
// not an error: the folder is linked read-only and the person is told why.
type LinkedFolderRefusal struct {
	Code   string `json:"code"`
	Reason string `json:"reason"`
}

const (
	LinkedFolderRefusedProtected  = "protected_folder"
	LinkedFolderRefusedAnchored   = "anchored_folder"
	LinkedFolderRefusedFiling     = "filing_folder"
	LinkedFolderRefusedRestricted = "restricted_folder"
	LinkedFolderRefusedLinked     = "linked_read_only"
	LinkedFolderRefusedToolsOff   = "file_tools_off"
)

func isFilesystemBinding(b MCPBinding) bool {
	return strings.EqualFold(strings.TrimSpace(b.ServerName), "filesystem") && b.IsRuntimeMCP()
}

// linkedFolderGrants reads a connection's grants by link ID.
func linkedFolderGrants(b MCPBinding) map[string]linkedFolderGrant {
	raw, ok := b.Config[linkedFoldersConfigKey]
	if !ok || !isFilesystemBinding(b) {
		return nil
	}
	data, err := json.Marshal(raw)
	if err != nil {
		return nil
	}
	var grants map[string]linkedFolderGrant
	if json.Unmarshal(data, &grants) != nil {
		// An unreadable record grants nothing.
		return nil
	}
	for id, grant := range grants {
		if strings.TrimSpace(id) == "" || !filepath.IsAbs(grant.Path) {
			delete(grants, id)
		}
	}
	return grants
}

func setLinkedFolderGrants(b *MCPBinding, grants map[string]linkedFolderGrant) {
	config := make(map[string]any, len(b.Config)+1)
	for key, value := range b.Config {
		if key != linkedFoldersConfigKey {
			config[key] = value
		}
	}
	if len(grants) > 0 {
		config[linkedFoldersConfigKey] = grants
	}
	b.Config = config
	b.UpdatedAt = time.Now()
}

// liveLinkedFolderRoots are the folders a connection's grants open right now:
// the link exists, is an ordinary link, still points at the granted path, and
// that path is still the folder itself rather than a link to another one.
func liveLinkedFolderRoots(refs []DirectoryReference, b MCPBinding) []string {
	grants := linkedFolderGrants(b)
	if len(grants) == 0 {
		return nil
	}
	var roots []string
	for _, ref := range refs {
		grant, ok := grants[ref.ID]
		if !ok || strings.TrimSpace(ref.Purpose) != "" || filepath.Clean(ref.Path) != filepath.Clean(grant.Path) ||
			pathInProjectFolder(grant.Path) {
			continue
		}
		path := filepath.Clean(grant.Path)
		if !grant.Carried {
			if resolved, err := filepath.EvalSymlinks(path); err != nil || resolved != path {
				continue
			}
		}
		roots = append(roots, path)
	}
	sort.Strings(roots)
	return roots
}

// linkedFolderConnection is where a new grant goes.
type linkedFolderConnection struct {
	bindingID string
	// create is set when the workspace has no connection to add to; carried
	// are the links the synthesized connection covered until now.
	create  bool
	carried []DirectoryReference
}

// linkedFolderConnection picks the connection whose write tools the
// workspace's agents reach. It must be called before the new link is added.
func (w *Workspace) linkedFolderConnection() (linkedFolderConnection, *LinkedFolderRefusal) {
	bindings := w.GetMCPBindings()
	hasFilesystem := false
	for _, b := range bindings {
		if !isFilesystemBinding(b) {
			continue
		}
		hasFilesystem = true
		if b.Enabled && b.ToolAllowed(linkedFolderWriteTool) {
			return linkedFolderConnection{bindingID: b.ID}, nil
		}
	}
	for _, b := range bindings {
		if isBuiltinWorkspaceFilesBinding(b) {
			// Switched off or narrowed by the person: linking a folder is not a
			// way around it.
			return linkedFolderConnection{}, &LinkedFolderRefusal{Code: LinkedFolderRefusedToolsOff,
				Reason: "File changes are turned off in this workspace’s tool connections."}
		}
	}
	conn := linkedFolderConnection{create: true}
	if !hasFilesystem && w.allowsImplicitFilesystem() {
		for _, ref := range w.DirectoryReferences {
			if strings.TrimSpace(ref.Purpose) == "" && filepath.IsAbs(ref.Path) {
				conn.carried = append(conn.carried, ref)
			}
		}
	}
	return conn, nil
}

// linkFolderForWriting adds dir as a link agents can change, both in the
// caller's one store update. dir.Path must already be resolved.
func (w *Workspace) linkFolderForWriting(dir DirectoryReference) (*LinkedFolderRefusal, error) {
	conn, refusal := w.linkedFolderConnection()
	if err := w.AddDirectoryReference(dir); err != nil {
		return nil, err
	}
	if refusal != nil {
		return refusal, nil
	}
	return nil, w.grantLinkedFolder(conn, dir)
}

func (w *Workspace) grantLinkedFolder(conn linkedFolderConnection, dir DirectoryReference) error {
	grant := linkedFolderGrant{Path: filepath.Clean(dir.Path)}
	if !conn.create {
		binding, ok := w.GetMCPBinding(conn.bindingID)
		if !ok {
			return fmt.Errorf("file connection %s is no longer in this workspace", conn.bindingID)
		}
		grants := linkedFolderGrants(*binding)
		if grants == nil {
			grants = map[string]linkedFolderGrant{}
		}
		grants[dir.ID] = grant
		setLinkedFolderGrants(binding, grants)
		return w.UpsertMCPBinding(*binding)
	}

	grants := map[string]linkedFolderGrant{dir.ID: grant}
	for _, ref := range conn.carried {
		grants[ref.ID] = linkedFolderGrant{Path: filepath.Clean(ref.Path), Carried: true}
	}
	tools := append(append([]string(nil), workspaceFilesReadTools...), workspaceFilesWriteTools...)
	binding := MCPBinding{
		ID: uuid.NewString(), ServerName: "filesystem", Alias: WorkspaceFilesBindingAlias, ManagedFiles: true, Enabled: true,
		AllowedTools: tools, CreatedAt: time.Now(), UpdatedAt: time.Now(),
	}
	if len(conn.carried) > 0 {
		// The connection it replaces offered every tool.
		binding.AllowedTools = nil
	}
	setLinkedFolderGrants(&binding, grants)
	if err := w.UpsertProvisionedMCPBinding(binding); err != nil {
		return err
	}
	return w.offerConnectionToToolboxes(binding.ID, tools, len(conn.carried) > 0)
}

// offerConnectionToToolboxes adds a connection made by linking a folder to the
// Toolboxes that were never narrowed: the ones migration wrote down. A Toolbox
// a person edited, or an agent whose connections were limited, keeps exactly
// what it has. everyone also covers those, when the new connection only takes
// over what every agent already reached.
func (w *Workspace) offerConnectionToToolboxes(bindingID string, tools []string, everyone bool) error {
	versions := map[string]int64{}
	for _, instance := range w.GetAgentInstances() {
		definition, recipe, ok, err := w.ResolveAssignedToolbox(instance.ID)
		if err != nil || !ok || definition.Archived() || !w.toolboxTakesNewConnection(instance.ID, definition, everyone) {
			continue
		}
		version, saved := versions[definition.ID]
		if !saved {
			if recipe.Version != definition.Version {
				continue
			}
			refs := append(append([]ToolboxMCPRef(nil), recipe.MCPBindings...),
				ToolboxMCPRef{BindingID: bindingID, AllowedTools: append([]string(nil), tools...)})
			updated, err := w.SaveToolboxVersion(definition.ID, recipe.Skills, refs, "", "Ori")
			if err != nil {
				return err
			}
			version = updated.Version
			versions[definition.ID] = version
		}
		if _, err := w.SetToolboxAssignment(AgentToolboxAssignment{
			AgentInstanceID: instance.ID, ToolboxID: definition.ID, ToolboxVersion: version,
			Provenance: definition.Provenance, Actor: "Ori",
		}); err != nil {
			return err
		}
	}
	return nil
}

func (w *Workspace) toolboxTakesNewConnection(instanceID string, definition ToolboxDefinition, everyone bool) bool {
	if everyone {
		return true
	}
	_, limited := w.GetAgentMCPAccess(instanceID)
	return !limited && definition.Provenance == ToolboxProvenanceMigration
}

// removeLinkedFolderGrantLocked drops one link's access. A connection that
// existed only to carry links goes with its last one: a filesystem connection
// without a folder cannot start, and would stop its agents from running.
func (w *Workspace) removeLinkedFolderGrantLocked(dirID string) bool {
	removed := false
	kept := w.MCPBindings[:0]
	for _, b := range w.MCPBindings {
		grants := linkedFolderGrants(b)
		if _, ok := grants[dirID]; !ok {
			kept = append(kept, b)
			continue
		}
		removed = true
		delete(grants, dirID)
		if len(grants) == 0 && len(extractFilesystemRootsFromBinding(b)) == 0 {
			id := strings.ToLower(strings.TrimSpace(b.ID))
			for i := range w.AgentMCPAccess {
				w.AgentMCPAccess[i].EnabledBindingIDs = removeNormalizedValue(w.AgentMCPAccess[i].EnabledBindingIDs, id)
			}
			continue
		}
		setLinkedFolderGrants(&b, grants)
		kept = append(kept, b)
	}
	w.MCPBindings = kept
	return removed
}

// GrantAnchorWrite lets the workspace's agents change files in its anchored
// folder, the way a link made writable does: one grant, keyed by the anchor's
// own reference, on the file connection agents write through (made here when
// the workspace has none). It is the hand-off's ticked line only: a folder
// handed to a workspace of its own from a link its agents could change
// (linked-folder-becomes-place PRD 44). The read-only connection creation made
// over the anchor stays; it reaches the same one folder.
func (w *Workspace) GrantAnchorWrite() error {
	if w == nil {
		return errors.New("no workspace")
	}
	ref, err := w.GetDirectoryReference(w.AnchorDirectoryReferenceID())
	if err != nil || ref == nil || !filepath.IsAbs(ref.Path) || strings.TrimSpace(ref.Purpose) != "" {
		return errors.New("the workspace has no anchored folder")
	}
	conn, refusal := w.linkedFolderConnection()
	if refusal != nil {
		return errors.New(refusal.Reason)
	}
	return w.grantLinkedFolder(conn, *ref)
}

// NarrowLinkedFolders takes write access away from every link that overlaps
// folder, and names those links. A folder that becomes managed on purpose
// (Filing, an anchor) is never left writable by an earlier link.
func (w *Workspace) NarrowLinkedFolders(folder string) []string {
	if w == nil {
		return nil
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	var names []string
	for _, ref := range w.DirectoryReferences {
		if foldersOverlap(ref.Path, folder) && w.removeLinkedFolderGrantLocked(ref.ID) {
			names = append(names, ref.Name)
		}
	}
	return names
}

// hasLinkedFolderGrant reports whether the link was given write access.
func (w *Workspace) hasLinkedFolderGrant(dirID string) bool {
	for _, b := range w.GetMCPBindings() {
		if _, ok := linkedFolderGrants(b)[dirID]; ok {
			return true
		}
	}
	return false
}

// moveLinkedFolderGrant follows a link whose folder was relinked to a new path
// that passed the same checks as a new link.
func (w *Workspace) moveLinkedFolderGrant(dirID, path string) error {
	for _, b := range w.GetMCPBindings() {
		grants := linkedFolderGrants(b)
		if _, ok := grants[dirID]; !ok {
			continue
		}
		grants[dirID] = linkedFolderGrant{Path: filepath.Clean(path)}
		setLinkedFolderGrants(&b, grants)
		if err := w.UpsertMCPBinding(b); err != nil {
			return err
		}
	}
	return nil
}

func (w *Workspace) dropLinkedFolderGrant(dirID string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.removeLinkedFolderGrantLocked(dirID)
}

// instanceReaches reports whether one agent instance may call tool on a
// connection, by the same selection the runtime resolver makes.
func (w *Workspace) instanceReaches(instanceID string, b MCPBinding, tool string) bool {
	return w.instanceSelectsBinding(instanceID, b, tool)
}

// An empty tool asks only whether the saved selection includes the connection.
// It performs no discovery, materialization or registry operations.
func (w *Workspace) instanceSelectsBinding(instanceID string, b MCPBinding, tool string) bool {
	if !b.Enabled || (tool != "" && !b.ToolAllowed(tool)) {
		return false
	}
	_, recipe, assigned, err := w.ResolveAssignedToolbox(instanceID)
	if err != nil {
		return false
	}
	if assigned {
		if b.ID == synthesizedFilesystemBindingID {
			return true // core: present whatever the Toolbox selects
		}
		for _, ref := range recipe.MCPBindings {
			if !strings.EqualFold(strings.TrimSpace(ref.BindingID), strings.TrimSpace(b.ID)) {
				continue
			}
			if ref.InheritsBindingTools {
				return true
			}
			for _, allowed := range ref.AllowedTools {
				if (tool == "" && b.ToolAllowed(allowed)) || strings.EqualFold(strings.TrimSpace(allowed), tool) {
					return true
				}
			}
		}
		return false
	}
	entry, limited := w.GetAgentMCPAccess(instanceID)
	ids, explicit := legacyAllowedMCPBindingIDs(entry, limited)
	return b.legacyAccessAllowed(ids, explicit)
}

// HasLinkedFolderWrite reports whether a link was made for agents to change and
// one of them has the connection that allows it.
func (w *Workspace) HasLinkedFolderWrite(dirID string) bool {
	return w != nil && w.linkedFolderGrantReached(dirID)
}

// LinkedFolderPromptGuide tells an agent how to work in the folders a prompt
// marks access="write". They are written with the same tools as the workspace's
// own files, which is not something their names say.
const LinkedFolderPromptGuide = `Folders marked access="write" were linked for you to work in: change files there with write_file, edit_file, create_directory and move_file, always with the folder's full path. Read them with workspace_directory_read. Every other linked folder is read-only.`

// agentsReach reports whether an agent of this workspace may call tool on a
// connection. With no agent yet, it is what the first one will get.
func (w *Workspace) agentsReach(b MCPBinding, tool string) bool {
	instances := w.GetAgentInstances()
	if len(instances) == 0 {
		return b.Enabled && b.ToolAllowed(tool)
	}
	for _, instance := range instances {
		if w.instanceReaches(instance.ID, b, tool) {
			return true
		}
	}
	return false
}

// AgentsCanChangeFolder reports whether agents of this workspace can change
// files in folder, from the workspace's connections as they stand.
func (w *Workspace) AgentsCanChangeFolder(folder string) bool {
	return w.connectionsChangeFolder(folder, func(b MCPBinding) bool { return w.agentsReach(b, linkedFolderWriteTool) })
}

func (w *Workspace) connectionsChangeFolder(folder string, reached func(MCPBinding) bool) bool {
	if w == nil || !filepath.IsAbs(folder) {
		return false
	}
	bindings := w.GetMCPBindings()
	if synthesized := synthesizeFilesystemBinding(bindings, w); synthesized != nil {
		bindings = append(bindings, *synthesized)
	}
	for _, b := range bindings {
		if !isFilesystemBinding(b) || !b.Enabled || !b.ToolAllowed(linkedFolderWriteTool) || !reached(b) {
			continue
		}
		roots := append(extractFilesystemRootsFromBinding(b), liveLinkedFolderRoots(w.DirectoryReferences, b)...)
		for _, root := range roots {
			if folderContains(root, folder) {
				return true
			}
		}
	}
	return false
}

// LinkedFolderView is what a linked folder looks like to the person.
type LinkedFolderView struct {
	// Access is "write" when agents can change files there, else "read".
	Access string `json:"access"`
	// Missing reports that the folder cannot be found on this machine.
	Missing bool `json:"missing,omitempty"`
	// Internal marks the workspace's own folder, which is not a linked folder.
	Internal bool `json:"internal,omitempty"`
	// Project marks a link that is itself one project folder: Files shows it as
	// one row and never opens it.
	Project bool `json:"project,omitempty"`
}

// ViewLinkedFolder describes one link. ownFolder is the workspace's own folder.
func (w *Workspace) ViewLinkedFolder(ref DirectoryReference, ownFolder string) LinkedFolderView {
	view := LinkedFolderView{Access: LinkedFolderRead}
	view.Internal = ownFolder != "" && isPathWithin(filepath.Clean(ref.Path), filepath.Clean(ownFolder))
	info, err := os.Stat(ref.Path) // #nosec G304 G703 -- a folder the user linked; existence-only presentation
	view.Missing = err != nil || !info.IsDir()
	view.Project = pathInProjectFolder(ref.Path)
	// A folder that is away keeps the access it was given: the label must not
	// change because a drive is unplugged.
	if w.AgentsCanChangeFolder(ref.Path) || (view.Missing && w.linkedFolderGrantReached(ref.ID)) {
		view.Access = LinkedFolderWrite
	}
	return view
}

// linkedFolderGrantReached is AgentsCanChangeFolder for a folder that is away:
// the grant is there and an agent has the connection that holds it.
func (w *Workspace) linkedFolderGrantReached(dirID string) bool {
	for _, b := range w.GetMCPBindings() {
		if _, ok := linkedFolderGrants(b)[dirID]; ok && w.agentsReach(b, linkedFolderWriteTool) {
			return true
		}
	}
	return false
}

// LinkedFolderPreview is what linking a folder here would let agents do, before
// any folder is chosen. The chosen folder may still be refused.
type LinkedFolderPreview struct {
	Access string `json:"access"`
	// Commander reports that the workspace's commander is among the agents who
	// could change files.
	Commander bool   `json:"commander,omitempty"`
	Reason    string `json:"reason,omitempty"`
	// Look says that linking a folder here from a door starts the lead's look
	// at it (link-folder-look); the dialog says so only then. Set by the
	// handler that has the folder agent, never by the workspace itself.
	Look bool `json:"look,omitempty"`
}

// PreviewLinkedFolder reports what a new writable link would grant.
func (w *Workspace) PreviewLinkedFolder() LinkedFolderPreview {
	conn, refusal := w.linkedFolderConnection()
	if refusal != nil {
		return LinkedFolderPreview{Access: LinkedFolderRead, Reason: refusal.Reason}
	}
	reaches := func(instanceID string) bool {
		if !conn.create {
			binding, ok := w.GetMCPBinding(conn.bindingID)
			return ok && w.instanceReaches(instanceID, *binding, linkedFolderWriteTool)
		}
		definition, recipe, assigned, err := w.ResolveAssignedToolbox(instanceID)
		if err != nil {
			return false
		}
		if !assigned {
			_, limited := w.GetAgentMCPAccess(instanceID)
			return !limited
		}
		return !definition.Archived() && recipe.Version == definition.Version &&
			w.toolboxTakesNewConnection(instanceID, definition, len(conn.carried) > 0)
	}
	commander := strings.TrimSpace(w.EntryAgentName())
	instances := w.GetAgentInstances()
	preview := LinkedFolderPreview{Access: LinkedFolderRead}
	if len(instances) == 0 {
		preview.Access = LinkedFolderWrite
	}
	for _, instance := range instances {
		if !reaches(instance.ID) {
			continue
		}
		preview.Access = LinkedFolderWrite
		if commander != "" && strings.EqualFold(strings.TrimSpace(instance.Name), commander) {
			preview.Commander = true
		}
	}
	if preview.Access == LinkedFolderRead {
		preview.Reason = "No agent here has file tools."
	}
	return preview
}

// restrictedFolder is a folder whose access was narrowed on purpose.
type restrictedFolder struct {
	path   string
	code   string
	reason string
}

// restrictedFolders lists the folders a new link may not loosen: the anchored
// folder, what Filing manages, what another connection narrows to reading, what
// a capability keeps to itself, and (own) the folders this workspace already
// has linked read-only, other than the link except.
func restrictedFolders(w *Workspace, own bool, except string) []restrictedFolder {
	if w == nil {
		return nil
	}
	whose := "this workspace’s"
	if !own {
		name := strings.TrimSpace(w.Name)
		if name == "" {
			name = "another workspace"
		}
		whose = name + "’s"
	}
	var out []restrictedFolder
	seen := map[string]bool{}
	add := func(path, code, reason string) {
		path = strings.TrimSpace(path)
		if !filepath.IsAbs(path) || seen[path] {
			return
		}
		seen[path] = true
		out = append(out, restrictedFolder{path: filepath.Clean(path), code: code, reason: reason})
	}
	refPath := func(id string) string {
		if ref, err := w.GetDirectoryReference(id); err == nil {
			return ref.Path
		}
		return ""
	}
	filingBindings := map[string]bool{}
	// Refuse an unprojected, still-owned root, never a name or stale path.
	const filingReason = "It overlaps a reserved folder."
	if filing, ok := w.GetInstalledCapability(CapabilityFileJanitor); ok {
		for _, resource := range filing.ResourcesOfKind(ResourceDirectoryReference) {
			add(refPath(resource.ID), LinkedFolderRefusedFiling, filingReason)
		}
		for _, resource := range filing.ResourcesOfKind(ResourceMCPBinding) {
			filingBindings[strings.ToLower(strings.TrimSpace(resource.ID))] = true
		}
	}
	for _, b := range w.GetMCPBindings() {
		if isFilesystemBinding(b) && filingBindings[strings.ToLower(strings.TrimSpace(b.ID))] {
			for _, root := range extractFilesystemRootsFromBinding(b) {
				add(root, LinkedFolderRefusedFiling, filingReason)
			}
		}
	}
	// A workspace that became a linked folder's place keeps the write access
	// its link had (linked-folder-becomes-place PRD 37): its anchored folder is
	// still closed to new links, but never called read-only (PRD 40).
	anchored := refPath(w.AnchorDirectoryReferenceID())
	anchoredReason := "It overlaps " + whose + " anchored folder, which agents can only read."
	if anchored != "" && w.connectionsChangeFolder(anchored, func(MCPBinding) bool { return true }) {
		anchoredReason = "It overlaps " + whose + " anchored folder."
	}
	add(anchored, LinkedFolderRefusedAnchored, anchoredReason)
	for _, b := range w.GetMCPBindings() {
		// The builtin connection narrowed or switched off says nothing about a
		// particular folder; linkedFolderConnection answers for it.
		if !isFilesystemBinding(b) || b.AllowsAllTools() || b.ToolAllowed(linkedFolderWriteTool) || isBuiltinWorkspaceFilesBinding(b) {
			continue
		}
		for _, root := range extractFilesystemRootsFromBinding(b) {
			add(root, LinkedFolderRefusedRestricted, "It overlaps a folder agents may only read in "+strings.TrimSuffix(whose, "’s")+".")
		}
	}
	for _, ref := range w.DirectoryReferences {
		switch {
		case strings.TrimSpace(ref.Purpose) != "":
			add(ref.Path, LinkedFolderRefusedRestricted, "It overlaps a folder "+strings.TrimSuffix(whose, "’s")+" keeps for browsing only.")
		case own && ref.ID != except && !w.connectionsChangeFolder(ref.Path, func(MCPBinding) bool { return true }):
			add(ref.Path, LinkedFolderRefusedLinked,
				fmt.Sprintf("It overlaps %s, which is already linked read-only. Unlink that folder first.", ref.Name))
		}
	}
	return out
}

func refusalForOverlap(folder string, restricted []restrictedFolder) *LinkedFolderRefusal {
	for _, r := range restricted {
		if foldersOverlap(folder, r.path) {
			return &LinkedFolderRefusal{Code: r.code, Reason: r.reason}
		}
	}
	return nil
}

func foldersOverlap(a, b string) bool { return folderContains(a, b) || folderContains(b, a) }

// SameFolder reports whether a and b name one folder on disk, whatever their
// spelling, symbolic links or case.
func SameFolder(a, b string) bool { return folderContains(a, b) && folderContains(b, a) }

// FilingHoldsFolder reports whether folder is, or lies inside, a folder Filing
// manages here: one of Filing's own folder references or a root of its file
// connection (hire-starts-look: never looked at by a hire or Look around).
func (w *Workspace) FilingHoldsFolder(folder string) bool {
	for _, r := range restrictedFolders(w, true, "") {
		if r.code == LinkedFolderRefusedFiling && folderContains(r.path, folder) {
			return true
		}
	}
	return false
}

// folderContains reports whether child is parent or lies inside it on disk. A
// different spelling, a symbolic link or a case-insensitive volume does not
// hide an overlap, and a folder that is away right now is compared by name.
func folderContains(parent, child string) bool {
	if !filepath.IsAbs(parent) || !filepath.IsAbs(child) {
		return false
	}
	parent, child = filesLocation(parent), filesLocation(child)
	if isPathWithin(strings.ToLower(child), strings.ToLower(parent)) {
		return true
	}
	parentInfo, err := os.Stat(parent) // #nosec G304 G703 -- compared by identity only, never read
	if err != nil {
		return false
	}
	for p := child; ; p = filepath.Dir(p) {
		if info, err := os.Stat(p); err == nil && os.SameFile(parentInfo, info) { // #nosec G304 G703 -- compared by identity only, never read
			return true
		}
		if p == filepath.Dir(p) {
			return false
		}
	}
}
