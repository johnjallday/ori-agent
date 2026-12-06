package workspace

import (
	"errors"
	"github.com/johnjallday/ori-agent/internal/mcp"
	"testing"
)

type disconnectRegistry struct {
	names   []mcp.ServerConfig
	removed []string
	fail    bool
}

func (r *disconnectRegistry) UpsertServer(mcp.ServerConfig) error { return nil }
func (r *disconnectRegistry) ListServers() []mcp.ServerConfig     { return r.names }
func (r *disconnectRegistry) RemoveServer(name string) error {
	if r.fail {
		return errors.New("could not stop")
	}
	r.removed = append(r.removed, name)
	return nil
}
func TestHomeDisconnectStopsOnlyReviewedLiveConnections(t *testing.T) {
	const id = "workspace"
	live := RuntimeMCPServerName(id, "filesystem", "files")
	synthetic := RuntimeMCPServerName(id, "filesystem", synthesizedFilesystemBindingID)
	foreign := RuntimeMCPServerName("another", "filesystem", "files")
	for _, tc := range []struct {
		name  string
		extra string
		fail  bool
		want  int
		ok    bool
	}{{"explicit and synthetic", "", false, 2, true}, {"unknown runtime stays put", RuntimeMCPServerName(id, "filesystem", "custom"), false, 0, false}, {"stop failed", "", true, 0, false}} {
		t.Run(tc.name, func(t *testing.T) {
			reg := &disconnectRegistry{names: []mcp.ServerConfig{{Name: live}, {Name: synthetic}, {Name: foreign}}, fail: tc.fail}
			if tc.extra != "" {
				reg.names = append(reg.names, mcp.ServerConfig{Name: tc.extra})
			}
			resolver := NewAgentRuntimeResolver(nil, nil, reg, nil)
			w := &Workspace{ID: id, MCPBindings: []MCPBinding{{ID: "files", ServerName: "filesystem"}}}
			err := resolver.WithHomeDisconnect(id, func(retire func(*Workspace) error) error { return retire(w) })
			if (err == nil) != tc.ok || len(reg.removed) != tc.want {
				t.Fatalf("stopped %v: %v", reg.removed, err)
			}
			for _, name := range reg.removed {
				if name == foreign {
					t.Fatal("touched another workspace")
				}
			}
		})
	}
}
