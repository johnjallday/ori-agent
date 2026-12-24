package plugin

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
)

// TrustReport enumerates everything a plugin will register or expose, shown to
// the user before install (PRD req #15). Install proceeds only on explicit
// confirmation; declining makes no changes.
type TrustReport struct {
	Name                  string
	Author                string `json:",omitempty"`
	IconPNG               string `json:",omitempty"`
	Format                SourceFormat
	MCPCommands           []string // "<namespaced server> → <resolved command>"
	Skills                []string
	SurfaceCapabilities   []string
	Surfaces              []SurfaceDisclosure
	Services              []ServiceDisclosure
	Operations            []OperationDisclosure
	Artifacts             []ArtifactDisclosure
	SymbolicScopes        []string
	Blueprints            []string
	AssistantProgramHomes []string
	// Dashboard is the plugin's full-page tab and what it may read. It is
	// built from the same `dashboard` declaration the broker enforces.
	Dashboard   *DashboardDisclosure
	Unsupported []UnsupportedComponent
	Warnings    []string // e.g. binary-missing
	// Version and Fingerprint identify exactly the candidate this report
	// describes. A confirmation that echoes Fingerprint installs only that
	// candidate: a source that changed after the review is refused.
	Version     string
	Fingerprint string
}

// DashboardDisclosure is the install prompt's account of a plugin dashboard.
// A declared file tree sets FileTree; a page sets Label and what follows it. A
// dashboard that declares both sets both, and each is worded as it is alone.
type DashboardDisclosure struct {
	// FileTree is a declared tree: the column headings it adds to the Files tab
	// on the plugin's own Home, in order.
	FileTree *FileTreeDisclosure `json:",omitempty"`
	Label    string
	Reads    []DataGroupDisclosure
	// Screens are the screens of Ori's own the page may ask Ori to show, in
	// the plain words of workspacedashboard.Screens.
	Screens []ScreenDisclosure `json:",omitempty"`
	// ServiceID and Operations are set when the page may call the plugin's
	// own operations through its background program.
	ServiceID  string
	Operations []string
	// Hosts are the outside services the page may ask Ori to fetch from, each
	// with the reason the author gave.
	Hosts []HostDisclosure
	// SendsReads is set when the page both reads workspace data and contacts
	// outside hosts: a request's address can carry what it read (PRD 29).
	SendsReads bool
	// Keys are the keys the user is asked to give Ori, each with the one host
	// it is sent to (PRD 36).
	Keys []KeyDisclosure
}

// HasPage reports a disclosure that describes a page of the plugin's own: one
// with no tree, or a tree beside a named tab.
func (d *DashboardDisclosure) HasPage() bool {
	return d != nil && (d.FileTree == nil || d.Label != "")
}

// FileTreeDisclosure is a declared tree in the install prompt: the headings of
// the columns it adds. The words around them (Ori draws it, the plugin runs no
// code in it and is sent nothing, the Home opens on it) are the host's.
type FileTreeDisclosure struct {
	Columns []string
}

// FileTreeDisclosureSummary is the one sentence every screen that describes a
// declared tree says after its column headings.
const FileTreeDisclosureSummary = "The Base opens on that tab. Ori draws it: the plugin runs no code in it and nothing is sent to the plugin."

// KeyDisclosure is one key in the install prompt: what it is called and the
// host Ori sends it to, in which header.
type KeyDisclosure struct {
	ID     string
	Label  string
	Host   string
	Header string
}

// DashboardSendsReadsNotice is the plain statement shown with the hosts when
// a dashboard also reads workspace data.
const DashboardSendsReadsNotice = "This plugin can send what it reads to these services."

// HostDisclosure is one outside service in the install prompt.
type HostDisclosure struct {
	Host   string
	Reason string
}

// DataGroupDisclosure is one data group in plain words.
type DataGroupDisclosure struct {
	ID     string
	Label  string
	Detail string
}

// ScreenDisclosure is one screen of Ori's own in plain words.
type ScreenDisclosure struct {
	ID     string
	Label  string
	Detail string
}

// DashboardScreensHeading and DashboardScreensNotice are what every screen
// that describes a page's `screens` says before and after the list.
const (
	DashboardScreensHeading = "Can ask Ori to show"
	DashboardScreensNotice  = "Ori draws that screen. The page changes nothing through it."
)

// BuildDashboardDisclosure describes a contribution's dashboard, or returns
// nil when it has none. The install prompt and the plugin's details page both
// use it, so they always show the same list.
func BuildDashboardDisclosure(contribution *SurfaceContribution) *DashboardDisclosure {
	if contribution == nil || contribution.Dashboard == nil {
		return nil
	}
	dashboard := contribution.Dashboard
	disclosure := &DashboardDisclosure{}
	if dashboard.HasFileTree() {
		disclosure.FileTree = &FileTreeDisclosure{Columns: dashboard.FileTree.Labels()}
	}
	if !dashboard.HasPage() {
		return disclosure
	}
	disclosure.Label, disclosure.ServiceID = dashboard.Label, dashboard.ServiceID
	disclosure.Operations = append([]string(nil), dashboard.Operations...)
	for _, id := range dashboard.Reads {
		group, ok := workspacedashboard.LookupDataGroup(id)
		if !ok {
			continue
		}
		disclosure.Reads = append(disclosure.Reads, DataGroupDisclosure{ID: group.ID, Label: group.Label, Detail: group.Detail})
	}
	for _, id := range dashboard.Screens {
		screen, ok := workspacedashboard.LookupScreen(id)
		if !ok {
			continue
		}
		disclosure.Screens = append(disclosure.Screens, ScreenDisclosure{ID: screen.ID, Label: screen.Label, Detail: screen.Detail})
	}
	for _, host := range dashboard.Hosts {
		disclosure.Hosts = append(disclosure.Hosts, HostDisclosure(host))
	}
	disclosure.SendsReads = len(disclosure.Reads) > 0 && len(disclosure.Hosts) > 0
	for _, key := range dashboard.Keys {
		disclosure.Keys = append(disclosure.Keys, KeyDisclosure{ID: key.ID, Label: key.Label, Host: key.Host, Header: key.Header})
	}
	return disclosure
}

type SurfaceDisclosure struct {
	Capability string
	ID         string
	Label      string
	EntryAsset string
	BrowserUI  bool
}

type ServiceDisclosure struct {
	ID         string
	Transport  string
	Executable string
	Platforms  []string
}

type OperationDisclosure struct {
	Service string
	ID      string
	Policy  string
	Timeout string
	Scopes  []string
}

type ArtifactDisclosure struct {
	Service  string
	ID       string
	Platform string
	Source   string
	SHA256   string
	Size     int64
}

// ConfirmFunc returns true to proceed with installation. It receives the report
// so a CLI/UI can render the disclosure (supplied by the HTTP/UI layer).
type ConfirmFunc func(TrustReport) bool

// DisplayCommand preserves argument boundaries and makes control characters
// visible. This is disclosure text, not a command to pass to a shell.
func DisplayCommand(command string, args []string) string {
	words := append([]string{command}, args...)
	for i, v := range words {
		if v == "" || strings.ContainsAny(v, `"'\`) || strings.ContainsFunc(v, func(r rune) bool { return unicode.IsSpace(r) || !unicode.IsPrint(r) }) {
			words[i] = strconv.Quote(v)
		}
	}
	return strings.Join(words, " ")
}

// BuildTrustReport produces the install disclosure for a descriptor, resolving
// the exact commands each MCP server will run and flagging missing binaries.
func BuildTrustReport(d PluginDescriptor) TrustReport {
	r := TrustReport{
		Name: d.Name, Format: d.SourceFormat, Unsupported: d.Unsupported,
		Author: d.Author, IconPNG: d.icon.png,
		Version: d.Version, Fingerprint: reviewFingerprint(d),
		Dashboard: BuildDashboardDisclosure(d.WorkspaceSurfaces),
	}
	for _, spec := range d.MCPServers {
		cmd, args := resolveCommand(spec, d.InstallDir)
		full := DisplayCommand(cmd, args)
		name := NamespacedServerName(d.Name, spec.Name)
		r.MCPCommands = append(r.MCPCommands, fmt.Sprintf("%s → %s", name, full))
		if len(spec.Env) > 0 {
			r.Warnings = append(r.Warnings, fmt.Sprintf("%s: the plugin supplies %d environment settings to this command", name, len(spec.Env)))
		}
		if !CommandAvailable(cmd) {
			r.Warnings = append(r.Warnings, fmt.Sprintf("%s: command not found — install the binary, then enable", name))
		}
	}
	for _, s := range d.Skills {
		r.Skills = append(r.Skills, s.Name)
	}
	if contribution := d.WorkspaceSurfaces; contribution != nil {
		for _, capability := range contribution.Capabilities {
			r.SurfaceCapabilities = append(r.SurfaceCapabilities, capability.ID+" — "+capability.Display.Name)
			for _, surface := range capability.Surfaces {
				r.Surfaces = append(r.Surfaces, SurfaceDisclosure{
					Capability: capability.ID, ID: surface.ID, Label: surface.Label,
					EntryAsset: surface.EntryAsset, BrowserUI: true,
				})
			}
		}
		// A catalog's pop-up is browser code like any other screen's.
		if surface := contribution.CatalogSurface; surface != nil {
			r.Surfaces = append(r.Surfaces, SurfaceDisclosure{
				Capability: CatalogSurfaceCapabilityID, ID: CatalogSurfaceID, Label: surface.Label,
				EntryAsset: surface.EntryAsset, BrowserUI: true,
			})
		}
		for _, service := range contribution.Services {
			platforms := make([]string, 0, len(service.Artifacts))
			for _, artifact := range service.Artifacts {
				platform := artifact.OS + "/" + artifact.Arch
				platforms = append(platforms, platform)
				source := artifact.Source.URL
				if source == "" {
					source = artifact.Source.Path
				}
				r.Artifacts = append(r.Artifacts, ArtifactDisclosure{
					Service: service.ID, ID: artifact.ID, Platform: platform,
					Source: source, SHA256: artifact.SHA256, Size: artifact.Size,
				})
			}
			r.Services = append(r.Services, ServiceDisclosure{
				ID: service.ID, Transport: service.Transport,
				Executable: service.Entrypoint.ArtifactID + " " + strings.Join(service.Entrypoint.Args, " "),
				Platforms:  platforms,
			})
			for _, operation := range service.Operations {
				r.Operations = append(r.Operations, OperationDisclosure{
					Service: service.ID, ID: operation.ID, Policy: operation.Policy,
					Timeout: operation.TimeoutClass, Scopes: append([]string(nil), operation.Scopes...),
				})
				r.SymbolicScopes = append(r.SymbolicScopes, operation.Scopes...)
			}
		}
		for _, blueprint := range contribution.Blueprints {
			r.Blueprints = append(r.Blueprints, blueprint.ID)
		}
		for _, home := range contribution.AssistantProgramHomes {
			description := home.ID + " — " + home.StationName
			if home.Experience != nil {
				description += " · Guided setup and Overview with private suggestions drawn by Ori"
			}
			r.AssistantProgramHomes = append(r.AssistantProgramHomes, description)
		}
		r.SymbolicScopes = uniqueSorted(r.SymbolicScopes)
	}
	return r
}

// String renders a human-readable disclosure (used by CLIs and tests).
func uniqueSorted(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
	for _, value := range values {
		if value == "" {
			continue
		}
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	sort.Strings(out)
	return out
}

func (r TrustReport) String() string {
	var b strings.Builder
	fmt.Fprintf(&b, "Plugin %q (%s) will register:\n", r.Name, r.Format)
	if len(r.MCPCommands) > 0 {
		b.WriteString("  MCP servers (run as local commands):\n")
		for _, c := range r.MCPCommands {
			fmt.Fprintf(&b, "    - %s\n", c)
		}
	}
	if len(r.Skills) > 0 {
		fmt.Fprintf(&b, "  Skills: %s\n", strings.Join(r.Skills, ", "))
	}
	if len(r.Surfaces) > 0 {
		b.WriteString("  Sandboxed browser surfaces (executable UI code):\n")
		for _, surface := range r.Surfaces {
			fmt.Fprintf(&b, "    - %s/%s — %s (%s)\n", surface.Capability, surface.ID, surface.Label, surface.EntryAsset)
		}
	}
	if len(r.Services) > 0 {
		b.WriteString("  Native plugin services (trusted local code execution):\n")
		for _, service := range r.Services {
			fmt.Fprintf(&b, "    - %s → %s via %s [%s]\n", service.ID, service.Executable, service.Transport, strings.Join(service.Platforms, ", "))
		}
	}
	if len(r.Operations) > 0 {
		b.WriteString("  Declared operations:\n")
		for _, operation := range r.Operations {
			fmt.Fprintf(&b, "    - %s/%s — %s, %s", operation.Service, operation.ID, operation.Policy, operation.Timeout)
			if len(operation.Scopes) > 0 {
				fmt.Fprintf(&b, ", scopes: %s", strings.Join(operation.Scopes, ", "))
			}
			b.WriteByte('\n')
		}
	}
	if len(r.Artifacts) > 0 {
		b.WriteString("  Verified platform artifacts:\n")
		for _, artifact := range r.Artifacts {
			fmt.Fprintf(&b, "    - %s/%s — %s, sha256 %s, %d bytes\n", artifact.Service, artifact.ID, artifact.Platform, artifact.SHA256, artifact.Size)
		}
	}
	if len(r.Blueprints) > 0 {
		fmt.Fprintf(&b, "  Workspace blueprints: %s\n", strings.Join(r.Blueprints, ", "))
	}
	if len(r.AssistantProgramHomes) > 0 {
		fmt.Fprintf(&b, "  Independent Assistant Program Bases: %s\n", strings.Join(r.AssistantProgramHomes, ", "))
	}
	if d := r.Dashboard; d != nil && d.FileTree != nil {
		fmt.Fprintf(&b, "  Adds columns to the Files tab on its Base: %s\n", strings.Join(d.FileTree.Columns, ", "))
		fmt.Fprintf(&b, "    %s\n", FileTreeDisclosureSummary)
	}
	if d := r.Dashboard; d.HasPage() {
		fmt.Fprintf(&b, "  Adds a full-page tab: %q\n", d.Label)
		if len(d.Reads) > 0 {
			b.WriteString("    Reads from the workspace it is opened in:\n")
			for _, group := range d.Reads {
				fmt.Fprintf(&b, "      - %s — %s\n", group.Label, group.Detail)
			}
		}
		if len(d.Screens) > 0 {
			fmt.Fprintf(&b, "    %s:\n", DashboardScreensHeading)
			for _, screen := range d.Screens {
				fmt.Fprintf(&b, "      - %s — %s\n", screen.Label, screen.Detail)
			}
			fmt.Fprintf(&b, "      %s\n", DashboardScreensNotice)
		}
		if len(d.Hosts) > 0 {
			b.WriteString("    Contacts these outside services:\n")
			for _, host := range d.Hosts {
				fmt.Fprintf(&b, "      - %s — %s\n", host.Host, host.Reason)
			}
			if d.SendsReads {
				fmt.Fprintf(&b, "      %s\n", DashboardSendsReadsNotice)
			}
		}
		if len(d.Keys) > 0 {
			b.WriteString("    Asks for these keys:\n")
			for _, key := range d.Keys {
				fmt.Fprintf(&b, "      - %s — sent to %s\n", key.Label, key.Host)
			}
		}
		if len(d.Operations) > 0 {
			fmt.Fprintf(&b, "    Calls its own operations: %s/%s\n", d.ServiceID, strings.Join(d.Operations, ", "))
		}
	}
	if len(r.Unsupported) > 0 {
		b.WriteString("  Skipped (not yet supported):\n")
		for _, u := range r.Unsupported {
			fmt.Fprintf(&b, "    - %s: %s\n", u.Kind, u.Detail)
		}
	}
	for _, w := range r.Warnings {
		fmt.Fprintf(&b, "  ! %s\n", w)
	}
	return b.String()
}
