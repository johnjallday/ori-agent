package mcp

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestDeleteToolClassification(t *testing.T) {
	for _, tc := range []struct {
		name                    string
		read, destructive, want bool
	}{
		{"delete_note", false, false, true}, {"removeLabel", false, false, true}, {"TRASH-file", false, false, true}, {"object.destroy", false, false, true}, {"purge all", false, false, true}, {"secureWIPE", false, false, true}, {"XMLDeleteNote", false, false, true}, {"clear", false, true, true}, {"delete_item", true, true, false}, {"list_deleted_notes", false, false, false}, {"untrash_message", false, false, false}, {"removeable", false, false, false}, {"put", false, false, false},
	} {
		if got := IsDeleteTool(tc.name, tc.read, tc.destructive); got != tc.want {
			t.Errorf("%q = %t, want %t", tc.name, got, tc.want)
		}
	}
}

type demoDeletePolicy struct{ p DeletePolicy }

func (s *demoDeletePolicy) CurrentDeletePolicy() (DeletePolicy, error) { return s.p, nil }
func TestDeletePolicyFiltersRealListAndHeldAdapter(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("requires python3")
	}
	log := filepath.Join(t.TempDir(), "calls.jsonl")
	reg := NewRegistry()
	src := &demoDeletePolicy{DeletePolicy{Protected: true, Connection: "Notebook"}}
	cfg := ServerConfig{Name: "notebook", Command: python, Args: []string{"testdata/deletepolicy/notebook.py", log}, DeletePolicySource: src}
	if err := reg.AddServer(cfg); err != nil {
		t.Fatal(err)
	}
	if err := reg.StartServer(cfg.Name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reg.StopServer(cfg.Name) })
	tools, off, err := reg.GetToolsWithOffNames(cfg.Name)
	if err != nil || len(tools) != 2 || len(off) != 2 {
		t.Fatal(tools, off, err)
	}
	if _, err := reg.CallTool(t.Context(), cfg.Name, "clear_page", nil); err == nil || !strings.Contains(err.Error(), "Notebook") {
		t.Fatal(err)
	}
	src.p.Enabled = []string{"delete_item"}
	tools, _, err = reg.GetToolsWithOffNames(cfg.Name)
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range tools {
		if tool.Definition().Name == "delete_item" {
			if _, err := tool.Call(t.Context(), "{}"); err != nil {
				t.Fatal(err)
			}
			src.p.Enabled = nil
			if _, err := tool.Call(t.Context(), "{}"); err == nil {
				t.Fatal("held adapter ran after revoke")
			}
		}
	}
	data, err := os.ReadFile(log)
	if err != nil || strings.Count(string(data), "\n") != 1 {
		t.Fatal(string(data), err)
	}
	src.p.Enabled = []string{"delete_item"}
	if err := os.WriteFile(log+".hidden", nil, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.CallTool(t.Context(), cfg.Name, "delete_item", nil); err == nil {
		t.Fatal("missing tool ran")
	}
	if err := os.Remove(log + ".hidden"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(log+".updated", nil, 0600); err != nil {
		t.Fatal(err)
	}
	tools, off, err = reg.GetToolsWithOffNames(cfg.Name)
	if err != nil || !slices.Contains(off, OffTool{"purge_all", "Notebook"}) || !slices.Contains(off, OffTool{"write_item", "Notebook"}) || len(tools) != 3 {
		t.Fatal(off, err)
	}
	for _, tool := range tools {
		if tool.Definition().Name == "summarize" {
			return
		}
	}
	t.Fatal("missing ordinary new tool")
}
