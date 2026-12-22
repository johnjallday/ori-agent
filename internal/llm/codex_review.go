package llm

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/authdiscovery"
	"github.com/johnjallday/ori-agent/internal/childenv"
)

var ErrCodexReviewLogin = errors.New("isolated Codex review requires a subscription sign-in")

// CanReviewIsolated checks local isolation without opening the login store.
func (p *CodexProvider) CanReviewIsolated() error {
	if err := codexUserInstructions(); err != nil {
		return err
	}
	if !filepath.IsAbs(codexHomeDir()) || !p.IsolatedChatAvailable() {
		return ErrIsolationUnsupported
	}
	return nil
}

// IsolatedReviewBinding identifies the local Codex installation and sign-in,
// not the remote endpoint. This intentionally does not implement
// BoundedTextProvider: the CLI controls its transport and generation budget.
func (p *CodexProvider) IsolatedReviewBinding() (string, error) {
	if err := p.CanReviewIsolated(); err != nil {
		return "", err
	}
	home, err := filepath.EvalSymlinks(codexHomeDir())
	if err != nil {
		return "", ErrIsolationUnsupported
	}
	path, err := filepath.EvalSymlinks(p.cliPath)
	if err != nil {
		return "", ErrIsolationUnsupported
	}
	info, err := os.Stat(path) // #nosec G703 -- resolved installed CLI from exec.LookPath, never a request path.
	if err != nil || !info.Mode().IsRegular() {
		return "", ErrIsolationUnsupported
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	login := authdiscovery.CodexReviewLoginBinding(ctx, codexHomeDir())
	if login == "" {
		return "", ErrCodexReviewLogin
	}
	return textConfiguration("codex-isolated-review-v1", path, strconv.FormatInt(info.Size(), 10),
		strconv.FormatInt(info.ModTime().UnixNano(), 10), home, login), nil
}

// SendIsolatedReview invokes only the isolated path. Keep credentials from
// other providers, endpoint overrides and tracing settings out of the child.
// Codex can echo its entire input on stderr, so never capture either stream
// or use stdout as a fallback for a missing final message.
func (p *CodexProvider) SendIsolatedReview(ctx context.Context, binding string, req ChatRequest, maxBytes int) (string, error) {
	if binding == "" || !req.Isolated || !req.SingleAttempt || req.MaxTokens != 0 || req.ProviderConfiguration != "" ||
		len(req.Messages) != 1 || req.Messages[0].Role != RoleUser || maxBytes <= 0 {
		return "", ErrIsolationUnsupported
	}
	if _, err := cliPictures(p.Name(), req.Messages, false); err != nil {
		return "", err
	}
	if err := CheckIsolatedRequest(req); err != nil {
		return "", err
	}
	run, err := p.prepareIsolated(ctx, req.Model, req.SystemPrompt, req.ReasoningEffort)
	if err != nil {
		return "", err
	}
	defer run.cleanup()
	out := filepath.Join(run.files, "reply.txt")
	// #nosec G204 -- installed Codex CLI with the same fixed, tool-free arguments as isolated Chat. Evidence goes only on stdin.
	cmd := exec.CommandContext(ctx, p.cliPath, run.args(out)...)
	cmd.Dir = run.dir
	cmd.Stdin = strings.NewReader(buildCodexPrompt("", req.Messages))
	cmd.Env = []string{"CODEX_HOME=" + codexHomeDir(), "CODEX_SQLITE_HOME=" + run.files, "RUST_LOG=off"}
	for _, key := range []string{"HOME", "PATH", "USER", "TMPDIR", "LANG", "SystemRoot"} {
		if value, ok := os.LookupEnv(key); ok {
			cmd.Env = append(cmd.Env, key+"="+value)
		}
	}
	if actual, err := p.IsolatedReviewBinding(); err != nil || actual != binding {
		return "", ErrProviderConfigurationChanged
	}
	childenv.LogStart("Starting CLI model run", "codex review", cmd.Env)
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", errors.New("isolated Codex review failed")
	}
	file, err := os.Open(out) // #nosec G304 G703 -- fixed filename in this invocation's private scratch folder.
	if err != nil {
		return "", errors.New("no final Codex message")
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(io.LimitReader(file, int64(maxBytes)+1))
	if err != nil || len(data) > maxBytes || len(data) == 0 {
		return "", errors.New("invalid Codex reply size")
	}
	return strings.TrimSpace(string(data)), nil
}
