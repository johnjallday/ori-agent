package plugin

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// SheetFillRef is the manifest's `sheet_fill` (docs/architecture/home-sheet.md):
// the one read-only service operation that fills a Home's sheet from the
// project files the host names, for the formats it covers and the columns it
// can fill of one Home's sheet. The columns' types and limits are the Home's.
// Skill is the role skill the fill run is given. The host joins on these
// declared strings and names no application, format or column itself.
type SheetFillRef struct {
	SchemaVersion int           `json:"schema_version"`
	ServiceID     string        `json:"service_id"`
	Operation     string        `json:"operation"`
	Formats       []string      `json:"formats"`
	Skill         string        `json:"skill"`
	Home          SheetFillHome `json:"home"`
	Columns       []string      `json:"columns"`
}

// SheetFillHome is the one Home declaration whose sheet the plugin fills.
type SheetFillHome struct {
	ProviderPluginID   string `json:"provider_plugin_id"`
	ProgramID          string `json:"program_id"`
	SheetSchemaVersion int    `json:"sheet_schema_version"`
}

// ErrSheetFillUnavailable means the installed plugin has no usable filler right
// now: it declares none, it is disabled, or its service artifact is not
// available on this computer.
var ErrSheetFillUnavailable = errors.New("plugin has no sheet fill operation")

// Bounds of a sheet_fill declaration and of one call.
const (
	// MaxSheetFillFormats bounds the formats one filler covers.
	MaxSheetFillFormats = 8
	// SheetFillMaxFilesPerCall is the most files one call carries.
	SheetFillMaxFilesPerCall = 8
	// SheetFillBytesPerFile is the output a filler must allow per file: two lists
	// at their longest and every other column is about 31 KB.
	SheetFillBytesPerFile = 32768
)

// validateSheetFill requires the reference to name a declared service and one of
// its read_only operations with the long timeout class, no scopes and room for
// at least one file's output; 1 to 8 distinct canonical formats; a canonical
// Home, skill and 1 to 16 distinct column IDs. Reading files never changes
// anything, so no other policy can be named here.
func validateSheetFill(ref *SheetFillRef, services map[string]*ContributedService) error {
	if ref == nil {
		return nil
	}
	const component = "sheet_fill"
	refuse := func(field, reason string) error {
		return contributionError(CodeContributionInvalid, component, field, reason, nil)
	}
	if ref.SchemaVersion != homesheet.SchemaVersion {
		return refuse("schema_version", "schema_version must be 1")
	}
	if !distinctIDs(ref.Formats, MaxSheetFillFormats) {
		return refuse("formats", "a filler covers 1 to 8 distinct canonical formats")
	}
	if !distinctIDs(ref.Columns, homesheet.MaxColumns) {
		return refuse("columns", "a filler fills 1 to 16 distinct canonical columns")
	}
	if !canonicalIDValue(ref.Skill) {
		return refuse("skill", "the fill skill is not a canonical identifier")
	}
	if !canonicalIDValue(ref.Home.ProviderPluginID) || !canonicalIDValue(ref.Home.ProgramID) {
		return refuse("home", "the Home is not a canonical identifier")
	}
	if ref.Home.SheetSchemaVersion != homesheet.SchemaVersion {
		return refuse("home", "the sheet schema must be 1")
	}
	service := services[ref.ServiceID]
	if service == nil {
		return contributionError(CodeComponentUnknown, component, "service_id", "filler references an unknown service", nil)
	}
	for _, operation := range service.Operations {
		if operation.ID != ref.Operation {
			continue
		}
		if operation.Policy != string(workspacesurface.PolicyReadOnly) {
			return contributionError(CodeOperationPolicyInvalid, component, "operation", "filler must be read_only", nil)
		}
		if operation.TimeoutClass != string(workspacesurface.TimeoutLong) {
			return refuse("operation", "filler must use the long timeout class")
		}
		if operation.MaxOutputBytes < SheetFillBytesPerFile {
			return refuse("operation", "filler must allow at least 32768 output bytes")
		}
		if len(operation.Scopes) > 0 {
			return refuse("operation", "filler must request no scopes")
		}
		return nil
	}
	return contributionError(CodeComponentUnknown, component, "operation", "filler is not declared by that service", nil)
}

// distinctIDs says values are 1 to most distinct canonical identifiers.
func distinctIDs(values []string, most int) bool {
	if len(values) == 0 || len(values) > most {
		return false
	}
	seen := make(map[string]struct{}, len(values))
	for _, value := range values {
		if !canonicalIDValue(value) {
			return false
		}
		if _, duplicate := seen[value]; duplicate {
			return false
		}
		seen[value] = struct{}{}
	}
	return true
}

// DeclaresSheetFill reports whether an installed, enabled plugin names a filler.
// It runs nothing, and says nothing about whether the host may call it: that is
// the reviewed list's decision, made by the caller.
func DeclaresSheetFill(installed InstalledPlugin) bool {
	return installed.Enabled && installed.WorkspaceSurfaces != nil && installed.WorkspaceSurfaces.SheetFill != nil
}

// SheetFillBatchFiles is how many files one call to the plugin's filler may
// carry: what its declared output limit leaves room for, at most 8; 0 when it
// declares no usable filler.
func SheetFillBatchFiles(installed InstalledPlugin) int {
	if !DeclaresSheetFill(installed) {
		return 0
	}
	ref := installed.WorkspaceSurfaces.SheetFill
	for _, service := range installed.WorkspaceSurfaces.Services {
		if service.ID != ref.ServiceID {
			continue
		}
		for _, operation := range service.Operations {
			if operation.ID == ref.Operation {
				return min(SheetFillMaxFilesPerCall, operation.MaxOutputBytes/SheetFillBytesPerFile)
			}
		}
	}
	return 0
}

// SheetFill calls the installed plugin's declared filler once and returns its
// output after the host's checks: the declared input schema, timeout class,
// output byte limit and output schema. The call is machine-level: no workspace,
// project, grant or scope. Which files to read, whether the plugin may be called
// at all, and what to keep of the output are the caller's.
func (l *SurfaceLifecycle) SheetFill(ctx context.Context, installed InstalledPlugin, input json.RawMessage) (json.RawMessage, error) {
	if l == nil || l.services == nil || !DeclaresSheetFill(installed) {
		return nil, ErrSheetFillUnavailable
	}
	ref := installed.WorkspaceSurfaces.SheetFill
	output, err := l.machineReadOnlyCall(ctx, installed, ref.ServiceID, ref.Operation, input)
	if errors.Is(err, errMachineOperationUnavailable) {
		return nil, ErrSheetFillUnavailable
	}
	return output, err
}
