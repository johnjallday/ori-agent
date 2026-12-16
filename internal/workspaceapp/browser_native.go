package workspaceapp

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"unicode"
)

// This is a closed vocabulary, not a URL, selector or script language.
// No workspace identifiers, owner data or tokens cross into the helper.
type readingPlan struct {
	Site   string   `json:"site"`
	Layout int      `json:"layout"`
	Fields []string `json:"fields"`
}

type observation struct {
	Plan   readingPlan         `json:"plan"`
	Values map[string][]string `json:"values"`
	Stop   string              `json:"stop,omitempty"`
}

func (o observation) matches(request readingPlan) bool {
	p := o.Plan
	if p.Site != request.Site || p.Layout < 1 || p.Layout > 2 || o.Stop != "" || len(p.Fields) != len(o.Values) {
		return false
	}
	if request.Layout != 0 && (request.Layout != p.Layout || !slices.Equal(request.Fields, p.Fields)) {
		return false
	}
	allowed, count := []string{"Period", "Balance", "Minimum", "Due date", "Purchases"}, 1
	switch p.Site {
	case "card":
		if len(p.Fields) < 2 || !slices.Contains(p.Fields, "Period") {
			return false
		}
	case "library":
		allowed, count = []string{"Loan ID", "Title", "Due date", "Returned"}, 2
		if len(p.Fields) != len(allowed) {
			return false
		}
	default:
		return false
	}
	for i, k := range p.Fields {
		if !slices.Contains(allowed, k) || slices.Contains(p.Fields[:i], k) || len(o.Values[k]) != count {
			return false
		}
		for _, v := range o.Values[k] {
			if len(v) == 0 || len(v) > 120 || slices.ContainsFunc([]rune(v), unicode.IsControl) {
				return false
			}
		}
	}
	return true
}

var readerBinary = "ori-reader"
var readerScenario = func(readingPlan) []string { return nil }

func nativeReaderPath() string {
	if runtime.GOOS != "darwin" || runtime.GOARCH != "arm64" || os.Getenv("ORI_DISABLE_READER") == "1" {
		return ""
	}
	self, err := os.Executable()
	if err != nil || !filepath.IsAbs(self) {
		return ""
	}
	path := filepath.Join(filepath.Dir(self), readerBinary)
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode()&0o111 == 0 || info.Mode()&0o022 != 0 {
		return ""
	}
	return path
}

func runNativeReader(ctx context.Context, plan readingPlan) observation {
	failed := observation{Stop: "closed"}
	path := nativeReaderPath()
	if path == "" {
		return observation{Stop: "unsupported"}
	}
	// #nosec G204 -- only the fixed sibling of the running server, never PATH or request input.
	cmd := exec.CommandContext(ctx, path, readerScenario(plan)...)
	cmd.Env = []string{"HOME=" + os.Getenv("HOME"), "TMPDIR=" + os.TempDir()}
	cmd.Dir = "/"
	// Keep stdin open as a parent-liveness lease. Never attach a terminal or
	// relay diagnostics: even a failing WebKit process is not a log source.
	in, err := cmd.StdinPipe()
	if err != nil {
		return failed
	}
	defer func() { _ = in.Close() }()
	out, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		return failed
	}
	if json.NewEncoder(in).Encode(plan) != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return failed
	}
	data, err := io.ReadAll(io.LimitReader(out, 8193))
	if err != nil || len(data) > 8192 {
		_ = cmd.Process.Kill()
	}
	if cmd.Wait() != nil || err != nil || len(data) > 8192 || ctx.Err() != nil {
		return failed
	}
	var result observation
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if dec.Decode(&result) != nil || dec.Decode(new(any)) != io.EOF {
		return failed
	}
	return result
}
