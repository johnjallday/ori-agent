package llm

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// takesPictures is the one list of which providers take pictures. A provider
// named true sends every picture of a request to its model; one named false, or
// not named, refuses a request that carries a picture.
var takesPictures = map[string]bool{
	"claude":      true,
	"gemini":      true,
	"openai":      true,
	"ollama":      true, // the model itself may not: see OllamaProvider.checkModelTakesPictures
	"codex":       true, // the model itself may not: see CodexProvider.checkModelTakesPictures
	"claude_code": true,
	"lmstudio":    false,
	"mlx_lm":      false,
}

// ErrPicturesUnsupported says a request carried a picture its model cannot
// take. Nothing was sent, the text included.
var ErrPicturesUnsupported = errors.New("this model cannot take pictures")

// TakesPictures reports whether a provider, by its registered name, takes pictures.
func TakesPictures(provider string) bool {
	return takesPictures[strings.ToLower(strings.TrimSpace(provider))]
}

// checkPictures refuses a request whose pictures would not all reach the model.
// Every provider calls it before it sends anything.
func checkPictures(provider string, messages []Message) error {
	for _, msg := range messages {
		if len(msg.Images) == 0 {
			continue
		}
		if !TakesPictures(provider) {
			return fmt.Errorf("%s: %w", provider, ErrPicturesUnsupported)
		}
		if msg.Role != RoleUser {
			// The APIs take a picture only from the user, so one anywhere else
			// would be dropped.
			return fmt.Errorf("%s: a picture can only be sent in a user message", provider)
		}
	}
	return nil
}

func hasPictures(messages []Message) bool {
	for _, msg := range messages {
		if len(msg.Images) > 0 {
			return true
		}
	}
	return false
}

// modelPictureChecker is a provider that takes pictures with some of its models only
// and can ask which.
type modelPictureChecker interface {
	checkModelTakesPictures(ctx context.Context, model string) error
}

// CheckModelTakesPictures returns ErrPicturesUnsupported when a picture cannot
// be sent to this model: its provider is not on the list, or the provider says
// so of the model. Any other error means the provider could not be asked.
// provider may be nil when only its name is known.
func CheckModelTakesPictures(ctx context.Context, name string, provider Provider, model string) error {
	if !TakesPictures(name) {
		return fmt.Errorf("%s: %w", name, ErrPicturesUnsupported)
	}
	if checker, ok := provider.(modelPictureChecker); ok {
		return checker.checkModelTakesPictures(ctx, model)
	}
	return nil
}
