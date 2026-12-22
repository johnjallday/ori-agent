package llm

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
)

// checkModelTakesPictures asks Ollama about the model before anything is sent.
// Ollama 0.40.22 answers a picture for a model without vision with a 400 in its
// own words, which is too late for chat, and other versions were not checked.
func (p *OllamaProvider) checkModelTakesPictures(ctx context.Context, model string) error {
	ctx, cancel := context.WithTimeout(ctx, DefaultModelFetchTimeout)
	defer cancel()
	body, err := json.Marshal(map[string]string{"model": model})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.baseURL+"/api/show", bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("failed to ask Ollama about %s: %w", model, err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := p.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("failed to ask Ollama about %s: %w", model, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		text, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<10))
		return ClassifyProviderError(p.Name(),
			fmt.Errorf("ollama API error (status %d): %s", resp.StatusCode, text), resp.StatusCode, "")
	}
	var shown struct {
		Capabilities []string `json:"capabilities"`
		// Versions before 0.6.4 name no capabilities. A vision model there
		// has a projector.
		ProjectorInfo map[string]any `json:"projector_info"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&shown); err != nil {
		return fmt.Errorf("failed to read Ollama's answer about %s: %w", model, err)
	}
	if slices.Contains(shown.Capabilities, "vision") || (len(shown.Capabilities) == 0 && len(shown.ProjectorInfo) > 0) {
		return nil
	}
	return fmt.Errorf("ollama model %s: %w", model, ErrPicturesUnsupported)
}

// checkRequestPictures holds a request to both the list and the model.
func (p *OllamaProvider) checkRequestPictures(ctx context.Context, req ChatRequest) error {
	if err := checkPictures(p.Name(), req.Messages); err != nil {
		return err
	}
	if !hasPictures(req.Messages) {
		return nil
	}
	return p.checkModelTakesPictures(ctx, req.Model)
}
