package llm

import (
	"context"
	"errors"
	"time"
)

// errNoLocalModels says that a local server answered and has no model. It is
// told apart from a server that does not answer: one needs a model, the other
// has to be opened first.
var errNoLocalModels = errors.New("no models found")

// LocalServer is a provider for a model program on this computer, asked at the
// address the provider was registered with.
type LocalServer interface {
	// ServerURL is that address.
	ServerURL() string
	// LookNow asks the program itself, past the short-lived list the provider
	// keeps, and puts the answer in that list's place. running is false when it
	// does not answer; models is empty when it answers and has none.
	LookNow(ctx context.Context) (models []string, running bool)
}

var (
	_ LocalServer = (*OllamaProvider)(nil)
	_ LocalServer = (*OpenAICompatibleLocalProvider)(nil)
)

// ServerURL implements LocalServer.
func (p *OllamaProvider) ServerURL() string { return p.baseURL }

// LookNow implements LocalServer.
func (p *OllamaProvider) LookNow(ctx context.Context) ([]string, bool) {
	models, err := p.fetchAvailableModelsUncached(ctx)
	p.modelCacheMu.Lock()
	defer p.modelCacheMu.Unlock()
	return keepLook(&p.modelCache, &p.modelCacheExpires, models, err)
}

// ServerURL implements LocalServer.
func (p *OpenAICompatibleLocalProvider) ServerURL() string { return p.baseURL }

// LookNow implements LocalServer.
func (p *OpenAICompatibleLocalProvider) LookNow(ctx context.Context) ([]string, bool) {
	models, err := p.fetchAvailableModelsUncached(ctx)
	p.modelCacheMu.Lock()
	defer p.modelCacheMu.Unlock()
	return keepLook(&p.modelCache, &p.modelCacheExpires, models, err)
}

// keepLook puts what a look found in the place of a provider's kept list. A
// program that is gone, or has no model any more, leaves nothing behind, so
// the list of AIs does not go on naming it for a minute.
func keepLook(cache *[]string, expires *time.Time, models []string, err error) ([]string, bool) {
	if err != nil {
		*cache, *expires = nil, time.Time{}
		return nil, errors.Is(err, errNoLocalModels)
	}
	*cache, *expires = models, time.Now().Add(modelListCacheTTL)
	return append([]string(nil), models...), true
}
