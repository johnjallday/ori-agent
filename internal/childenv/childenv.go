// Package childenv decides which environment variables a program Ori starts is
// given. Ori's own environment can hold provider keys, the vault passphrase and
// its ORI_ settings, so an MCP server or a CLI model run gets a short fixed list
// of what any program needs, plus what was named for it, instead of all of it.
package childenv

import (
	"os"
	"runtime"
	"sort"
	"strings"

	"github.com/johnjallday/ori-agent/internal/logger"
)

// sharedNames is what a program needs to run at all: where programs and the home
// folder are, language, the temporary folder, proxies, certificates and the XDG
// base folders. Add a name only when a program cannot run without it and it can
// never carry a credential.
var sharedNames = []string{
	"PATH", "HOME", "USER", "LOGNAME", "SHELL",
	"LANG", "LANGUAGE", "TZ",
	"TMPDIR", "TMP", "TEMP",
	"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
	"http_proxy", "https_proxy", "all_proxy", "no_proxy",
	"SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
	"XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR",
	"XDG_CONFIG_DIRS", "XDG_DATA_DIRS",
}

// localePrefix covers LC_ALL, LC_CTYPE and the other locale categories.
const localePrefix = "LC_"

// windowsNames is what a Windows program cannot start without.
var windowsNames = []string{
	"SystemRoot", "SystemDrive", "ComSpec", "PATHEXT",
	"USERPROFILE", "USERNAME", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles",
}

// What each CLI needs, beyond the shared list, to find the login its own sign-in
// saved. A provider key is never on these lists, even where the CLI would accept
// one: a run uses the login or fails as not signed in.
var (
	// CodexSignIn: the Codex home, when it is not ~/.codex.
	CodexSignIn = []string{"CODEX_HOME"}
	// ClaudeSignIn: Claude Code's folder, when it is not ~/.claude.
	ClaudeSignIn = []string{"CLAUDE_CONFIG_DIR"}
	// GeminiSignIn: the folder that holds .gemini when it is not the home folder,
	// and the project a Google Workspace login is refused without.
	GeminiSignIn = []string{"GEMINI_CLI_HOME", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_PROJECT_ID"}
)

// Build returns the environment for a child process: from Ori's own environment
// the shared list and the given names, each only when Ori has it, and then set,
// whose values win. The result has one entry for each name, sorted, and is never
// nil, because exec.Cmd takes a nil Env to mean "inherit everything".
func Build(names []string, set map[string]string) []string {
	return build(runtime.GOOS, os.Environ(), names, set)
}

// Names lists the variable names in env, sorted, without their values.
func Names(env []string) []string {
	names := make([]string, 0, len(env))
	for _, entry := range env {
		if name, _, ok := strings.Cut(entry, "="); ok && name != "" {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	return names
}

// LogStart writes the one line each start logs: what is started, its name, and
// the names of the variables it is given.
func LogStart(message, name string, env []string) {
	logger.Info(message, logger.Fields{"name": name, "env_names": strings.Join(Names(env), " ")})
}

// Lookup finds name in set the way the system compares variable names: without
// case on Windows.
func Lookup(set map[string]string, name string) (string, bool) {
	return lookup(runtime.GOOS, set, name)
}

func lookup(goos string, set map[string]string, name string) (string, bool) {
	if value, ok := set[name]; ok || goos != "windows" {
		return value, ok
	}
	for _, key := range sortedKeys(set) {
		if strings.EqualFold(key, name) {
			return set[key], true
		}
	}
	return "", false
}

func build(goos string, environ, names []string, set map[string]string) []string {
	key := func(name string) string {
		if goos == "windows" {
			return strings.ToUpper(name)
		}
		return name
	}
	allowed := make(map[string]bool)
	allow := func(list []string) {
		for _, name := range list {
			allowed[key(name)] = true
		}
	}
	allow(sharedNames)
	if goos == "windows" {
		allow(windowsNames)
	}
	allow(names)

	entries := make(map[string]string)
	for _, entry := range environ {
		// Windows keeps per-drive folders in entries such as "=C:=C:\dir".
		name, _, ok := strings.Cut(entry, "=")
		if !ok || name == "" {
			continue
		}
		k := key(name)
		if _, seen := entries[k]; seen || (!allowed[k] && !strings.HasPrefix(k, localePrefix)) {
			continue
		}
		entries[k] = entry
	}
	for _, name := range sortedKeys(set) {
		if name == "" || strings.Contains(name, "=") {
			continue
		}
		entries[key(name)] = name + "=" + set[name]
	}

	env := make([]string, 0, len(entries))
	for _, entry := range entries {
		env = append(env, entry)
	}
	sort.Strings(env)
	return env
}

func sortedKeys(set map[string]string) []string {
	keys := make([]string, 0, len(set))
	for name := range set {
		keys = append(keys, name)
	}
	sort.Strings(keys)
	return keys
}
