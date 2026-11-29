package plugin

import (
	"context"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"

	"github.com/johnjallday/ori-agent/internal/workspacecontinuity"
)

const recentService = "reaper-service"
const recentOperation = "project.recents.read"

//go:embed schema/project-recents-read-v1.json
var recentContract []byte

var ErrRecentProjectsIncomplete = errors.New("REAPER’s last-written list could not be checked completely")

func sameRecentsSchema(a, b json.RawMessage) bool {
	var x, y any
	return workspacecontinuity.DecodeDocument(a, &x, 16<<10) == nil && workspacecontinuity.DecodeDocument(b, &y, 16<<10) == nil && reflect.DeepEqual(x, y)
}

// This operation has no frame, agent, runtime, profile or other caller-selected
// binding. Check also when registering a manifest, not just before a Home call.
func recentDeclaration(c *SurfaceContribution) (present, valid bool) {
	if c == nil || c.Name != "reaper-plugin" {
		return false, true
	}
	var want ContributedOperation
	for _, s := range c.Services {
		for _, op := range s.Operations {
			if op.ID != recentOperation {
				continue
			}
			if present || s.ID != recentService || s.Transport != "mcp_stdio" || s.ProtocolVersion != 1 ||
				json.Unmarshal(recentContract, &want) != nil || op.Policy != want.Policy || op.TimeoutClass != want.TimeoutClass ||
				op.MaxOutputBytes != want.MaxOutputBytes || len(op.Scopes) != 0 ||
				!sameRecentsSchema(op.InputSchema, want.InputSchema) || !sameRecentsSchema(op.OutputSchema, want.OutputSchema) {
				return true, false
			}
			present = true
		}
	}
	if !present {
		return false, true
	}
	refs := *c
	refs.Services = nil
	b, err := json.Marshal(refs)
	var value any
	return true, err == nil && json.Unmarshal(b, &value) == nil && !mentionsRecentOperation(value)
}
func mentionsRecentOperation(v any) bool {
	switch x := v.(type) {
	case string:
		return x == recentOperation
	case []any:
		for _, item := range x {
			if mentionsRecentOperation(item) {
				return true
			}
		}
	case map[string]any:
		for k, item := range x {
			if k == recentOperation || mentionsRecentOperation(item) {
				return true
			}
		}
	}
	return false
}

func DeclaresREAPERRecents(p InstalledPlugin) bool {
	c := p.WorkspaceSurfaces
	if !p.Enabled || p.Name != "reaper-plugin" || c == nil || c.Name != p.Name || c.Version != p.Version || c.SchemaVersion != 1 || c.Protocol != (ProtocolRange{Min: 1, Max: 1}) || p.Generation == 0 || p.ComponentFingerprint == "" || len(p.MCPServers) != 0 {
		return false
	}
	present, ok := recentDeclaration(c)
	if !present || !ok {
		return false
	}
	var resolved *ResolvedArtifact
	for i := range p.ResolvedArtifacts {
		a := &p.ResolvedArtifacts[i]
		if a.ServiceID != recentService {
			continue
		}
		if resolved != nil || !a.Available || !filepath.IsAbs(a.ManagedPath) || !lowerHex(a.SHA256, 32) || a.OS != runtime.GOOS || a.Arch != runtime.GOARCH {
			return false
		}
		resolved = a
	}
	if resolved == nil {
		return false
	}
	for _, service := range c.Services {
		if service.ID != recentService || service.Entrypoint.ArtifactID != resolved.ArtifactID {
			continue
		}
		for _, a := range service.Artifacts {
			if a.ID == resolved.ArtifactID && a.OS == resolved.OS && a.Arch == resolved.Arch && a.SHA256 == resolved.SHA256 && a.Size > 0 && a.Size == resolved.Size {
				return true
			}
		}
	}
	return false
}

// REAPERRecents is a machine-level comparison, not a generic agent operation.
// Transport/schema/parser errors collapse to a fixed error; none of the input
// keys, untrusted output, or provider diagnostics belong in logs or UI.
func (l *SurfaceLifecycle) REAPERRecents(ctx context.Context, p InstalledPlugin, nonce string, keys []string) ([]int, error) {
	if !DeclaresREAPERRecents(p) || !lowerHex(nonce, 16) || len(keys) < 1 || len(keys) > 256 {
		return nil, ErrRecentProjectsIncomplete
	}
	seen := map[string]bool{}
	for _, k := range keys {
		if !lowerHex(k, 32) || seen[k] {
			return nil, ErrRecentProjectsIncomplete
		}
		seen[k] = true
	}
	input, err := json.Marshal(struct {
		Nonce string   `json:"nonce"`
		Keys  []string `json:"candidate_keys"`
	}{nonce, keys})
	if err != nil {
		return nil, ErrRecentProjectsIncomplete
	}
	out, err := l.machineReadOnlyCall(ctx, p, recentService, recentOperation, input)
	if err != nil {
		return nil, ErrRecentProjectsIncomplete
	}
	return checkedRecentIndices(out, len(keys))
}
func lowerHex(s string, bytes int) bool {
	if len(s) != bytes*2 || s != strings.ToLower(s) {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}
func checkedRecentIndices(out json.RawMessage, count int) ([]int, error) {
	var answer struct {
		Complete bool  `json:"complete"`
		Indices  []int `json:"indices"`
	}
	if workspacecontinuity.DecodeDocument(out, &answer, 4096) != nil || !answer.Complete || answer.Indices == nil || len(answer.Indices) > 99 {
		return nil, ErrRecentProjectsIncomplete
	}
	seen := map[int]bool{}
	for _, i := range answer.Indices {
		if i < 0 || i >= count || seen[i] {
			return nil, ErrRecentProjectsIncomplete
		}
		seen[i] = true
	}
	return answer.Indices, nil
}
