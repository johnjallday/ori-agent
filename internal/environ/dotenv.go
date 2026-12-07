package environ

import (
	"bufio"
	"os"
	"strings"
)

// DotEnvDirVar names the folder whose .env the server reads instead of the
// current directory's. The branch server's Mac app mode sets it to the
// checkout (scripts/branch-server.sh, ORI_BRANCH_MAC_APP=1): an app opened
// through macOS starts in /, not in the checkout `go run` starts in.
const DotEnvDirVar = "ORI_DOTENV_DIR"

// DotEnvDir is the folder LoadDotEnv should read: ORI_DOTENV_DIR when set,
// otherwise the current directory.
func DotEnvDir() string {
	if dir := os.Getenv(DotEnvDirVar); dir != "" {
		return dir
	}
	return "."
}

// LoadDotEnv reads a .env file (if present) from the given directory and
// applies KEY=VALUE lines to the process environment via os.Setenv, skipping
// any key that is already set so real environment variables always take
// precedence over the file. This lets `go run ./cmd/server` pick up local
// secrets (e.g. ORI_GOOGLE_CONNECTION_CLIENT_ID/_SECRET) without requiring
// them to be exported in the shell every session. Missing files are silently
// ignored — .env is optional.
func LoadDotEnv(dir string) {
	path := dir + "/.env"
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer func() { _ = f.Close() }()

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		if len(value) >= 2 && (value[0] == '"' && value[len(value)-1] == '"' || value[0] == '\'' && value[len(value)-1] == '\'') {
			value = value[1 : len(value)-1]
		}
		if key == "" {
			continue
		}
		if _, exists := os.LookupEnv(key); exists {
			continue
		}
		_ = os.Setenv(key, value)
	}
}
