package llm

import (
	"errors"
	"os"
	"path/filepath"
)

// ToolMissing reports whether p runs a command-line tool that is no longer
// where Ori found it. It is false for every other provider.
func ToolMissing(p Provider) bool {
	tool, ok := p.(interface{ toolPath() string })
	if !ok || !filepath.IsAbs(tool.toolPath()) {
		return false
	}
	_, err := os.Stat(tool.toolPath())
	return errors.Is(err, os.ErrNotExist)
}

func (p *CodexProvider) toolPath() string      { return p.cliPath }
func (p *ClaudeCodeProvider) toolPath() string { return p.cliPath }
