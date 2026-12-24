package settingshttp

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

// keyVerdict is what a provider said about a key someone is saving.
type keyVerdict int

const (
	// keyUnchecked: the provider gave no clear answer (unreachable, busy, or a
	// key too narrow to list models). It is never reported as a wrong key.
	keyUnchecked keyVerdict = iota
	keyAccepted
	keyRefused
	// keyNeedsWorkspace: an Anthropic key for a whole organization, which works
	// only on requests that name a workspace, and none is set.
	keyNeedsWorkspace
)

// keyChecker asks one provider ("openai", "claude" or "gemini") about a key.
// workspaceID is the Anthropic workspace its requests will name, or "".
type keyChecker func(ctx context.Context, provider, key, workspaceID string) keyVerdict

const keyCheckTimeout = 8 * time.Second

// checkProviderKey lists the provider's models with the key: the one request
// all three providers authenticate and none of them bills. Only a refusal of
// the key itself is a refusal; everything else leaves the key unchecked. The
// key travels in a header, and nothing here logs it or returns it.
func checkProviderKey(ctx context.Context, provider, key, workspaceID string) keyVerdict {
	key = strings.TrimSpace(key)
	if key == "" {
		return keyUnchecked
	}
	// A key with a space or a non-ASCII character cannot be sent, by this check
	// or by any later request.
	if strings.ContainsFunc(key, func(r rune) bool { return r <= ' ' || r > '~' }) {
		return keyRefused
	}
	endpoint, headers := keyCheckRequest(provider, key)
	if endpoint == "" {
		return keyUnchecked
	}
	ctx, cancel := context.WithTimeout(ctx, keyCheckTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return keyUnchecked
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	if provider == "claude" && workspaceID != "" {
		req.Header.Set("anthropic-workspace-id", workspaceID)
	}
	client := &http.Client{
		// A redirect would carry the key's header to another address.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Do(req)
	if err != nil {
		return keyUnchecked
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusOK {
		return keyAccepted
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if keyWasRefused(resp.StatusCode, body) {
		return keyRefused
	}
	if provider == "claude" && workspaceID == "" && resp.StatusCode == http.StatusBadRequest &&
		strings.Contains(string(body), "anthropic-workspace-id") {
		return keyNeedsWorkspace
	}
	return keyUnchecked
}

// keyCheckRequest goes where the provider's own requests go, so a configured
// endpoint override is asked instead of the public API.
func keyCheckRequest(provider, key string) (string, map[string]string) {
	base := func(env, fallback string) string {
		if value := strings.TrimSpace(os.Getenv(env)); value != "" {
			return strings.TrimRight(value, "/")
		}
		return fallback
	}
	switch provider {
	case "openai":
		return base("OPENAI_BASE_URL", "https://api.openai.com/v1") + "/models",
			map[string]string{"Authorization": "Bearer " + key}
	case "claude":
		return base("ANTHROPIC_BASE_URL", "https://api.anthropic.com") + "/v1/models?limit=1",
			map[string]string{"x-api-key": key, "anthropic-version": "2023-06-01"}
	case "gemini":
		return "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
			map[string]string{"x-goog-api-key": key}
	}
	return "", nil
}

// keyWasRefused reads a failed answer. OpenAI and Anthropic answer 401 for a
// key they do not know; Gemini answers 400 with the reason API_KEY_INVALID. A
// working OpenAI key without permission to list models can also answer 401,
// and says it is missing a scope.
func keyWasRefused(status int, body []byte) bool {
	switch status {
	case http.StatusUnauthorized:
		text := strings.ToLower(string(body))
		return !strings.Contains(text, "insufficient permissions") && !strings.Contains(text, "missing scopes")
	case http.StatusBadRequest:
		var answer struct {
			Error struct {
				Details []struct {
					Reason string `json:"reason"`
				} `json:"details"`
			} `json:"error"`
		}
		if json.Unmarshal(body, &answer) != nil {
			return false
		}
		for _, detail := range answer.Error.Details {
			if detail.Reason == "API_KEY_INVALID" {
				return true
			}
		}
	}
	return false
}

// keyRefusal is the answer to a save whose key the provider refused. Nothing
// was stored and no provider was registered.
type keyRefusal struct {
	Success  bool   `json:"success"`
	Error    string `json:"error"`
	Code     string `json:"code"`
	Provider string `json:"provider"`
}

// checkSubmittedKeys asks about every key in one save before any is stored. It
// writes the refusal and returns false when a provider refused its key;
// otherwise it returns the providers that gave no clear answer.
func (h *Handler) checkSubmittedKeys(w http.ResponseWriter, r *http.Request, openAI, anthropic, gemini, workspaceID string) ([]string, bool) {
	unchecked := []string{}
	refuse := func(provider, code, message string) ([]string, bool) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(keyRefusal{Error: message, Code: code, Provider: provider})
		return nil, false
	}
	for _, item := range []struct{ provider, label, key string }{
		{"openai", "OpenAI", openAI},
		{"claude", "Anthropic", anthropic},
		{"gemini", "Gemini", gemini},
	} {
		// A setup token is not a key: exchanging it for one is its own check.
		if item.key == "" || strings.HasPrefix(strings.TrimSpace(item.key), "sk-ant-oat01-") {
			continue
		}
		switch h.checkKey(r.Context(), item.provider, item.key, workspaceID) {
		case keyRefused:
			return refuse(item.provider, "key_refused",
				item.label+" did not accept that key, so nothing was saved. Check it and try again.")
		case keyNeedsWorkspace:
			return refuse(item.provider, "key_needs_workspace",
				"That Anthropic key needs a workspace ID, so nothing was saved. Save the ID in Settings first, then the key.")
		case keyUnchecked:
			unchecked = append(unchecked, item.provider)
		}
	}
	return unchecked, true
}
