package llm

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
)

// BoundedTextProvider adds the limits needed by cost-reserved, one-call text
// operations. Implementations honor ChatRequest.MaxTokens and do not repair,
// downgrade or retry a SingleAttempt Chat request. Isolation is still a separate
// capability check. CLI providers without an enforceable output cap do not
// implement this contract, even if they can disable their tools.
//
// The fingerprint binds the actual configured destination, without exposing
// endpoint paths, credentials or local filenames. Reading it does no I/O.
type BoundedTextProvider interface {
	Provider
	BoundedTextConfiguration() string
}

var ErrProviderConfigurationChanged = errors.New("reviewed provider configuration changed")

func checkTextConfiguration(req ChatRequest, actual string) error {
	if req.ProviderConfiguration != "" && req.ProviderConfiguration != actual {
		return ErrProviderConfigurationChanged
	}
	return nil
}

func textConfiguration(parts ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return hex.EncodeToString(sum[:])
}

func openAITextConfiguration(apiKey string) string {
	return textConfiguration("openai", os.Getenv("OPENAI_BASE_URL"), os.Getenv("OPENAI_ORG_ID"), os.Getenv("OPENAI_PROJECT_ID"), apiKey)
}

func (p *OpenAIProvider) BoundedTextConfiguration() string {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.textConfiguration
}

func (p *ClaudeProvider) BoundedTextConfiguration() string {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.textConfiguration
}

func (p *GeminiProvider) BoundedTextConfiguration() string {
	return textConfiguration(p.Name(), p.baseURL, p.apiKey)
}

func (p *OllamaProvider) BoundedTextConfiguration() string {
	return textConfiguration(p.Name(), p.baseURL)
}

func (p *OpenAICompatibleLocalProvider) BoundedTextConfiguration() string {
	return textConfiguration(p.Name(), p.baseURL)
}

// ReviewedTextDestination binds a visible origin to the same configuration
// used for the request. Never display credentials, query strings or API paths.
func ReviewedTextDestination(provider BoundedTextProvider) (string, string) {
	var endpoint string
	pin := provider.BoundedTextConfiguration()
	switch p := provider.(type) {
	case *ClaudeProvider:
		return p.DirectTextDestination()
	case *OpenAIProvider:
		endpoint = os.Getenv("OPENAI_BASE_URL")
		_, key := p.snapshot()
		if pin != openAITextConfiguration(key) {
			return "", ""
		}
		if endpoint == "" {
			endpoint = "https://api.openai.com"
		}
	case *OllamaProvider:
		endpoint = p.baseURL
	case *OpenAICompatibleLocalProvider:
		endpoint = p.baseURL
	case *GeminiProvider:
		endpoint = p.baseURL
	default:
		return "", ""
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Scheme != "https" && (u.Scheme != "http" || u.Hostname() != "localhost" && !net.ParseIP(u.Hostname()).IsLoopback()) {
		return "", ""
	}
	return provider.Name() + " (" + u.Scheme + "://" + u.Host + ")", pin
}

// Only the reviewed transport can receive a pinned request, including on
// HTTP 307/308. Leave ordinary provider behavior unchanged.
func reviewedClient(client *http.Client, configuration string) *http.Client {
	if configuration == "" || client == nil {
		return client
	}
	pinned := *client
	pinned.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &pinned
}
