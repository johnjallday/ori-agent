package llm

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/openai/openai-go/v3"
	"github.com/openai/openai-go/v3/option"
)

const testPicture = "cGljdHVyZQ=="

func pictureMessages() []Message {
	return []Message{NewUserMessageWithImages("What is this?", []ImageAttachment{{MimeType: "image/jpeg", Base64Data: testPicture}})}
}

func TestProvidersOffTheListRefuseAPictureAndSendNothing(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls++ }))
	defer server.Close()
	// Neither CLI is started: a zero provider would fail with another error.
	for _, p := range []Provider{
		&CodexProvider{},
		&ClaudeCodeProvider{},
		NewLMStudioProvider(ProviderConfig{BaseURL: server.URL}),
		NewMLXLMProvider(ProviderConfig{BaseURL: server.URL}),
	} {
		t.Run(p.Name(), func(t *testing.T) {
			if TakesPictures(p.Name()) {
				t.Fatal("on the list")
			}
			if resp, err := p.Chat(t.Context(), ChatRequest{Model: "m", Messages: pictureMessages()}); resp != nil || !errors.Is(err, ErrPicturesUnsupported) {
				t.Errorf("Chat: %v, %v", resp, err)
			}
			if s, ok := p.(StructuredOutputProvider); ok {
				if resp, err := s.ChatWithStructuredOutput(t.Context(), StructuredOutputRequest{Model: "m", Messages: pictureMessages()}); resp != nil || !errors.Is(err, ErrPicturesUnsupported) {
					t.Errorf("ChatWithStructuredOutput: %v, %v", resp, err)
				}
			}
			if err := CheckModelTakesPictures(t.Context(), p.Name(), p, "m"); !errors.Is(err, ErrPicturesUnsupported) {
				t.Errorf("CheckModelTakesPictures: %v", err)
			}
		})
	}
	if calls != 0 {
		t.Fatalf("%d requests were made", calls)
	}
}

func TestPictureListNamesEveryProvider(t *testing.T) {
	want := map[string]bool{
		"claude": true, "gemini": true, "openai": true, "ollama": true,
		"codex": false, "claude_code": false, "lmstudio": false, "mlx_lm": false,
	}
	if len(takesPictures) != len(want) {
		t.Fatalf("the list names %d providers", len(takesPictures))
	}
	for name, takes := range want {
		if got, named := takesPictures[name]; !named || got != takes {
			t.Errorf("%s: %v", name, got)
		}
	}
	if TakesPictures("something_new") {
		t.Error("an unknown provider takes pictures")
	}
}

func TestPictureOutsideAUserMessageIsRefused(t *testing.T) {
	messages := pictureMessages()
	messages[0].Role = RoleTool
	if err := checkPictures("claude", messages); err == nil {
		t.Fatal("the picture would have been dropped")
	}
}

// openAIContents returns what each request sent as its last message's content.
func openAIContents(t *testing.T, send func(*OpenAIProvider) error) json.RawMessage {
	t.Helper()
	var content json.RawMessage
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		content = body.Messages[len(body.Messages)-1].Content
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"ok"}}]}`)
	}))
	defer server.Close()
	p := NewOpenAIProvider(ProviderConfig{APIKey: "test"})
	p.client = openai.NewClient(option.WithAPIKey("test"), option.WithBaseURL(server.URL), option.WithMaxRetries(0))
	if err := send(p); err != nil {
		t.Fatal(err)
	}
	return content
}

func TestOpenAICarriesPicturesInBothOfItsCalls(t *testing.T) {
	for name, send := range map[string]func(*OpenAIProvider, []Message) error{
		"chat": func(p *OpenAIProvider, m []Message) error {
			_, err := p.Chat(t.Context(), ChatRequest{Model: "gpt-4o", Messages: m})
			return err
		},
		"structured": func(p *OpenAIProvider, m []Message) error {
			_, err := p.ChatWithStructuredOutput(t.Context(), StructuredOutputRequest{
				Model: "gpt-4o", Messages: m, SchemaName: "s", Schema: map[string]any{"type": "object"},
			})
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			got := string(openAIContents(t, func(p *OpenAIProvider) error { return send(p, pictureMessages()) }))
			if !strings.Contains(got, `"data:image/jpeg;base64,`+testPicture+`"`) || !strings.Contains(got, "What is this?") {
				t.Errorf("with a picture: %s", got)
			}
			got = string(openAIContents(t, func(p *OpenAIProvider) error { return send(p, []Message{NewUserMessage("Hello")}) }))
			if got != `"Hello"` {
				t.Errorf("without a picture the content is no longer plain text: %s", got)
			}
		})
	}
}

func TestOllamaAsksWhetherTheModelTakesPictures(t *testing.T) {
	for _, tc := range []struct {
		name, show string
		status     int
		refused    bool
		failed     bool
	}{
		{name: "vision", show: `{"capabilities":["completion","vision"]}`},
		{name: "text only", show: `{"capabilities":["completion"]}`, refused: true},
		{name: "older Ollama, vision", show: `{"projector_info":{"clip.has_vision_encoder":true}}`},
		{name: "older Ollama, text only", show: `{}`, refused: true},
		{name: "no such model", show: `{"error":"model not found"}`, status: http.StatusNotFound, failed: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var paths []string
			var chat ollamaRequest
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				paths = append(paths, r.URL.Path)
				if r.URL.Path == "/api/show" {
					if tc.status != 0 {
						w.WriteHeader(tc.status)
					}
					_, _ = io.WriteString(w, tc.show)
					return
				}
				if err := json.NewDecoder(r.Body).Decode(&chat); err != nil {
					t.Error(err)
				}
				_, _ = io.WriteString(w, `{"message":{"role":"assistant","content":"a cat"},"done":true}`)
			}))
			defer server.Close()
			p := NewOllamaProvider(ProviderConfig{BaseURL: server.URL})

			_, err := p.Chat(t.Context(), ChatRequest{Model: "m", Messages: pictureMessages()})
			switch {
			case tc.refused != errors.Is(err, ErrPicturesUnsupported):
				t.Fatalf("refused %v: %v", tc.refused, err)
			case tc.refused || tc.failed:
				if err == nil || len(paths) != 1 {
					t.Fatalf("%v after %v", err, paths)
				}
				if _, err := p.StreamChat(t.Context(), ChatRequest{Model: "m", Messages: pictureMessages()}); err == nil {
					t.Fatal("the stream was sent")
				}
			case err != nil || len(chat.Messages) != 1 || len(chat.Messages[0].Images) != 1:
				t.Fatalf("%v, sent %+v", err, chat.Messages)
			}

			paths = nil
			if _, err := p.Chat(t.Context(), ChatRequest{Model: "m", Messages: []Message{NewUserMessage("Hello")}}); err != nil || len(paths) != 1 || paths[0] != "/api/chat" {
				t.Fatalf("a message with no picture: %v, %v", paths, err)
			}
		})
	}
}
