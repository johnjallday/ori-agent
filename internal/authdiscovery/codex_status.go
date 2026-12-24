package authdiscovery

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

// CodexLoginStatus exposes only login mode, never credentials or account identity.
// Unlike DiscoverCodexToken, this path never refreshes, exchanges or writes tokens.
type CodexLoginStatus struct {
	SignedIn bool
	APIKey   bool
}

// ReadCodexLoginStatus checks the CLI's local stores with a caller-owned deadline.
func ReadCodexLoginStatus(ctx context.Context, home string) (CodexLoginStatus, error) {
	status, _, err := codexLocalLogin(ctx, home)
	return status, err
}

// CodexReviewLoginBinding is an opaque, in-memory comparison for a reviewed
// subscription call. Never switch to API-key billing or carry a review across
// a sign-in change. Even a token refresh can require a fresh review.
func CodexReviewLoginBinding(ctx context.Context, home string) string {
	_, binding, _ := codexLocalLogin(ctx, home)
	return binding
}

func codexLocalLogin(ctx context.Context, home string) (CodexLoginStatus, string, error) {
	return readCodexLoginStatus(home, func() ([]byte, error) { return readCodexKeychain(ctx, home) })
}

// readCodexKeychain returns the CLI's Keychain entry, or os.ErrNotExist when
// there is none.
func readCodexKeychain(ctx context.Context, home string) ([]byte, error) {
	if runtime.GOOS != "darwin" {
		return nil, os.ErrNotExist
	}
	account := computeCodexKeychainAccount(home)
	// #nosec G204 -- fixed macOS security subcommand; account is a hash of the trusted local Codex home, passed as an argument without a shell.
	cmd := exec.CommandContext(ctx, "security", "find-generic-password", "-s", CodexCliKeychainService, "-a", account, "-w")
	data, err := cmd.Output()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) && exitErr.ExitCode() == 44 {
		return nil, os.ErrNotExist // errSecItemNotFound
	}
	return data, err
}

func readCodexLoginStatus(home string, keychain func() ([]byte, error)) (CodexLoginStatus, string, error) {
	// #nosec G304 -- caller supplies the trusted local Codex home; filename is fixed.
	data, fileErr := os.ReadFile(filepath.Join(home, CodexCliAuthFilename))
	if fileErr == nil {
		return parseCodexLoginStatus(data)
	}
	if !errors.Is(fileErr, os.ErrNotExist) {
		return CodexLoginStatus{}, "", errors.New("codex login file is unreadable")
	}
	data, err := keychain()
	if errors.Is(err, os.ErrNotExist) {
		return CodexLoginStatus{}, "", nil
	}
	if err != nil {
		return CodexLoginStatus{}, "", errors.New("codex login status is unavailable")
	}
	return parseCodexLoginStatus(data)
}

func parseCodexLoginStatus(data []byte) (CodexLoginStatus, string, error) {
	var auth struct {
		Mode   string `json:"auth_mode"`
		APIKey string `json:"OPENAI_API_KEY"`
		Tokens struct {
			AccessToken string `json:"access_token"`
		} `json:"tokens"`
	}
	if json.Unmarshal(data, &auth) != nil {
		return CodexLoginStatus{}, "", errors.New("codex login data is unreadable")
	}
	// A sign-in that names its mode is taken at its word: one made with ChatGPT
	// can carry a key beside its tokens and still runs on the plan.
	apiKey := auth.Mode == "apikey" || (auth.Mode == "" && auth.APIKey != "")
	status := CodexLoginStatus{SignedIn: apiKey || auth.Tokens.AccessToken != "", APIKey: apiKey}
	if !status.SignedIn || status.APIKey {
		return status, "", nil
	}
	digest := sha256.Sum256(data)
	return status, hex.EncodeToString(digest[:]), nil
}
