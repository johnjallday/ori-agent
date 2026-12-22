package chathttp

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/fileparser"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A HEIC is decoded in a worker, which is this binary started again.
func TestMain(m *testing.M) {
	if handled, code := fileparser.RunReviewPDFWorker(os.Args[1:]); handled {
		os.Exit(code)
	}
	os.Exit(m.Run())
}

// sidewaysJPEG is a w x h photo stored on its side: upright, it is h x w. pad
// makes the file larger without changing the picture.
func sidewaysJPEG(t *testing.T, w, h, pad int) string {
	t.Helper()
	m := image.NewRGBA(image.Rect(0, 0, w, h))
	for i := range m.Pix {
		m.Pix[i] = 200
	}
	m.Set(0, 0, color.Black)
	var b bytes.Buffer
	if err := jpeg.Encode(&b, m, nil); err != nil {
		t.Fatal(err)
	}
	exif := "Exif\x00\x00MM\x00\x2a\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06\x00\x00\x00\x00\x00\x00"
	out := binary.BigEndian.AppendUint16([]byte("\xff\xd8\xff\xe1"), uint16(len(exif)+2))
	out = append(append(out, exif...), b.Bytes()[2:]...)
	return base64.StdEncoding.EncodeToString(append(out, make([]byte, pad)...))
}

type pictureChat struct {
	h        *Handler
	provider *scriptedChatProvider
	tools    *[]string
	sessions session.HybridStore
	id       string
	events   *workspace.EventBus
}

func newPictureChat(t *testing.T, provider, model string) *pictureChat {
	t.Helper()
	c := &pictureChat{provider: &scriptedChatProvider{name: provider, supportsTools: true, responses: []llm.ChatResponse{{Content: "I see it."}}}}
	c.h, c.tools = newCLIChatTestHandler(t, provider, model, c.provider)
	c.sessions, _ = setupWorkspaceToolSessionStore(t)
	c.h.SetSessionStore(c.sessions)
	c.events = workspace.NewEventBus(16, 100)
	c.h.SetProjectTemplateDeps(nil, c.events)
	s := &session.Session{AgentName: "cli-agent", Title: "Photos"}
	if err := c.sessions.CreateSession(t.Context(), s); err != nil {
		t.Fatal(err)
	}
	c.id = s.ID
	return c
}

func (c *pictureChat) post(t *testing.T, question string, files ...UploadedFile) (int, map[string]any) {
	t.Helper()
	body, err := json.Marshal(map[string]any{"question": question, "agent_name": "cli-agent", "files": files})
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, "/api/chat", bytes.NewReader(body))
	r.Header.Set("X-Session-ID", c.id)
	w := httptest.NewRecorder()
	c.h.ChatHandler(w, r)
	var payload map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatalf("%d: %s", w.Code, w.Body)
	}
	return w.Code, payload
}

func (c *pictureChat) stored(t *testing.T) []session.Message {
	t.Helper()
	s, err := c.sessions.GetSession(t.Context(), c.id)
	if err != nil {
		t.Fatal(err)
	}
	return s.Messages
}

// checkNotSent is what every refusal must be: one line, and no trace.
func (c *pictureChat) checkNotSent(t *testing.T, code int, payload map[string]any, want string) {
	t.Helper()
	line, _ := payload["message"].(string)
	details, _ := payload["details"].(map[string]any)
	if code != http.StatusUnprocessableEntity || details["not_sent"] != true || !strings.Contains(line, want) || strings.Contains(line, "\n") {
		t.Errorf("%d %v, want one line with %q", code, payload, want)
	}
	if len(c.provider.requests) != 0 || len(*c.tools) != 0 {
		t.Errorf("%d model requests, %d tool calls", len(c.provider.requests), len(*c.tools))
	}
	if stored := c.stored(t); len(stored) != 0 {
		t.Errorf("the conversation kept %+v", stored)
	}
	if events := c.events.GetHistory(nil, 100); len(events) != 0 {
		t.Errorf("the message was announced: %+v", events)
	}
}

func TestAttachedPhotosReachTheModelAsPreparedCopies(t *testing.T) {
	c := newPictureChat(t, "claude", "claude-sonnet-4-5")
	// Two photos, over the old 1 MB limit, one with no declared type.
	wide, tall := sidewaysJPEG(t, 2000, 1000, 6<<20), sidewaysJPEG(t, 100, 400, 0)
	code, payload := c.post(t, "what is the weather in these photos?",
		UploadedFile{Name: "IMG_0001.JPG", Type: "image/jpeg", Content: wide},
		UploadedFile{Name: "notes.txt", Type: "text/plain", Content: "Milk and eggs"},
		UploadedFile{Name: "IMG_0002.heic", Content: tall})
	if code != http.StatusOK || payload["response"] != "I see it." || len(c.provider.requests) != 1 {
		t.Fatalf("%d %v after %d requests", code, payload, len(c.provider.requests))
	}
	last := c.provider.requests[0].Messages[len(c.provider.requests[0].Messages)-1]
	if len(last.Images) != 2 {
		t.Fatalf("%d pictures were sent", len(last.Images))
	}
	for i, want := range []image.Point{{784, 1568}, {400, 100}} {
		data, err := base64.StdEncoding.DecodeString(last.Images[i].Base64Data)
		if err != nil {
			t.Fatal(err)
		}
		m, err := jpeg.DecodeConfig(bytes.NewReader(data))
		if err != nil || last.Images[i].MimeType != "image/jpeg" || m.Width != want.X || m.Height != want.Y {
			t.Errorf("picture %d: %s %dx%d, %v", i, last.Images[i].MimeType, m.Width, m.Height, err)
		}
		if bytes.Contains(data, []byte("Exif")) {
			t.Errorf("picture %d carries its metadata", i)
		}
	}
	if !strings.Contains(last.Content, "Milk and eggs") || strings.Contains(last.Content, "IMG_000") || len(last.Content) > 1000 {
		t.Errorf("text sent: %.300s", last.Content)
	}
	stored := c.stored(t)
	if len(stored) != 2 || stored[0].Content != "what is the weather in these photos?" {
		t.Errorf("stored: %+v", stored)
	}
}

func TestPictureIsNotSentToAProviderThatCannotTakeIt(t *testing.T) {
	photo := UploadedFile{Name: "photo.jpg", Type: "image/jpeg", Content: sidewaysJPEG(t, 40, 20, 0)}
	for provider, model := range map[string]string{
		"lmstudio": "local", "mlx_lm": "local",
	} {
		for _, question := range []string{"What does it say?", `/tool record_fact {"fact":"x"}`, "what is the weather in Paris"} {
			t.Run(provider+" "+question, func(t *testing.T) {
				c := newPictureChat(t, provider, model)
				code, payload := c.post(t, question, photo)
				c.checkNotSent(t, code, payload, "This model cannot take pictures.")
			})
		}
	}
}

// chatOnFakeCodex is a chat on the real Codex provider with a stand-in for the
// CLI. Its first run asks for a tool and its second answers; each adds a line
// to the returned file for every picture it could read.
func chatOnFakeCodex(t *testing.T, modalities string) (*pictureChat, string) {
	t.Helper()
	dir := t.TempDir()
	script := `#!/bin/sh
dir="` + dir + `"
if [ "$1" = debug ]; then echo '{"models":[{"slug":"gpt-5.3-codex","input_modalities":` + modalities + `}]}'; exit; fi
[ "$1" = exec ] || exit 1
echo run >> "$dir/runs"
run=$(wc -l < "$dir/runs" | tr -d ' ')
while [ $# -gt 0 ]; do
  case "$1" in
    --output-last-message) out="$2"; shift ;;
    --image) [ -s "$2" ] && echo "$run $2" >> "$dir/pictures"; shift ;;
  esac
  shift
done
cat > "$dir/stdin-$run"
if [ "$run" = 1 ]; then
  echo '{"kind":"tool_call","content":"","tool_name":"record_fact","arguments_json":"{\"fact\":\"x\"}"}' > "$out"
else
  echo '{"kind":"final","content":"I see it.","tool_name":"","arguments_json":"{}"}' > "$out"
fi
`
	if err := os.WriteFile(filepath.Join(dir, "codex"), []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	c := newPictureChat(t, "codex", "gpt-5.3-codex")
	provider, err := llm.NewCodexProvider()
	if err != nil {
		t.Fatal(err)
	}
	c.h.llmFactory.Register("codex", provider)
	return c, dir
}

func TestEveryRoundOfACLITurnHasThePicture(t *testing.T) {
	c, dir := chatOnFakeCodex(t, `["text","image"]`)
	code, payload := c.post(t, "What does it say?", UploadedFile{Name: "holiday.heic.jpg", Content: sidewaysJPEG(t, 40, 20, 0)})
	if code != http.StatusOK || payload["response"] != "I see it." || len(*c.tools) != 1 {
		t.Fatalf("%d %v after %d tool calls", code, payload, len(*c.tools))
	}
	data, err := os.ReadFile(filepath.Join(dir, "pictures"))
	if err != nil {
		t.Fatal(err)
	}
	first, second, _ := strings.Cut(strings.TrimSpace(string(data)), "\n")
	first, firstRun := strings.CutPrefix(first, "1 ")
	second, secondRun := strings.CutPrefix(second, "2 ")
	if !firstRun || !secondRun || first == second || strings.Contains(string(data), "holiday") {
		t.Fatalf("the runs had: %s", data)
	}
	for _, path := range []string{first, second} {
		if _, err := os.Stat(filepath.Dir(path)); !os.IsNotExist(err) {
			t.Errorf("%s was left behind: %v", path, err)
		}
	}
	prompt, err := os.ReadFile(filepath.Join(dir, "stdin-2"))
	if err != nil {
		t.Fatal(err)
	}
	question := strings.Index(string(prompt), "What does it say?\nPictures attached to this message: [Image #1]")
	if question < 0 || question > strings.Index(string(prompt), "Brokered tool request:") {
		t.Errorf("the second round does not say which message the picture came with:\n%s", prompt)
	}
}

func TestCodexModelWithoutVisionGetsTheSameLine(t *testing.T) {
	c, dir := chatOnFakeCodex(t, `["text"]`)
	code, payload := c.post(t, "What does it say?", UploadedFile{Name: "photo.jpg", Content: sidewaysJPEG(t, 40, 20, 0)})
	c.checkNotSent(t, code, payload, "This model cannot take pictures.")
	if _, err := os.Stat(filepath.Join(dir, "runs")); !os.IsNotExist(err) {
		t.Errorf("the CLI was run: %v", err)
	}
}

func TestOllamaModelWithoutVisionGetsTheSameLine(t *testing.T) {
	var paths []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		_, _ = io.WriteString(w, `{"capabilities":["completion"]}`)
	}))
	defer server.Close()
	c := newPictureChat(t, "ollama", "smollm2:135m")
	c.h.llmFactory.Register("ollama", llm.NewOllamaProvider(llm.ProviderConfig{BaseURL: server.URL}))
	code, payload := c.post(t, "What does it say?", UploadedFile{Name: "photo.jpg", Content: sidewaysJPEG(t, 40, 20, 0)})
	c.checkNotSent(t, code, payload, "This model cannot take pictures.")
	if len(paths) != 1 || paths[0] != "/api/show" {
		t.Errorf("Ollama was asked for %v", paths)
	}
}

func TestPictureThatCannotBePreparedIsRefusedByName(t *testing.T) {
	header := []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x27\x10\x00\x00\x27\x10\x08\x02\x00\x00\x00")
	header = binary.BigEndian.AppendUint32(header, crc32.ChecksumIEEE(header[12:]))
	heic := base64.StdEncoding.EncodeToString([]byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic"))
	heicLine := "not a picture Ori can read"
	if runtime.GOOS != "darwin" {
		heicLine = "Export it as JPEG"
	}
	for _, tc := range []struct {
		file UploadedFile
		want string
	}{
		{UploadedFile{Name: "list.heic", Content: base64.StdEncoding.EncodeToString([]byte("Milk and eggs"))}, "not a picture Ori can read"},
		{UploadedFile{Name: "list.heic", Type: "text/plain", Content: "Milk, eggs & bread"}, "not a picture Ori can read"},
		{UploadedFile{Name: "scan.tiff", Type: "image/tiff", Content: "SUkqAA=="}, "not a picture Ori can read"},
		{UploadedFile{Name: "huge.png", Type: "image/png", Content: base64.StdEncoding.EncodeToString(header)}, "50 megapixels"},
		{UploadedFile{Name: "broken", Content: heic}, heicLine},
	} {
		t.Run(tc.file.Name, func(t *testing.T) {
			c := newPictureChat(t, "claude", "claude-sonnet-4-5")
			good := UploadedFile{Name: "good.jpg", Content: sidewaysJPEG(t, 40, 20, 0)}
			code, payload := c.post(t, "What does it say?", good, tc.file)
			c.checkNotSent(t, code, payload, "“"+tc.file.Name+"”")
			c.checkNotSent(t, code, payload, tc.want)
		})
	}
}

func TestWordsThatAskForAMissingCapabilityStillReachTheModelWithAPicture(t *testing.T) {
	const question = "Send me the code in this photo"
	if !isSendCommunicationRequest(strings.ToLower(question)) {
		t.Fatal("the sentence no longer takes the capability-recovery path")
	}
	c := newPictureChat(t, "claude", "claude-sonnet-4-5")
	_, payload := c.post(t, question, UploadedFile{Name: "photo.jpg", Content: sidewaysJPEG(t, 40, 20, 0)})
	if len(c.provider.requests) != 1 || payload["response"] != "I see it." {
		t.Fatalf("%d requests, %v", len(c.provider.requests), payload)
	}
}

// The assistant can see the picture; the specialist its words match may not.
func TestPictureIsHandedOnOnlyToASpecialistThatCanSeeIt(t *testing.T) {
	for provider, handedOn := range map[string]bool{"claude": true, "lmstudio": false} {
		t.Run(provider, func(t *testing.T) {
			h := newChatHandlerForOpenAppTests(t)
			model := &scriptedChatProvider{name: "claude", responses: []llm.ChatResponse{{Content: "I see it."}}}
			factory := llm.NewFactory()
			factory.Register("claude", model)
			factory.Register("lmstudio", &scriptedChatProvider{name: "lmstudio"})
			h.SetLLMFactory(factory)
			for name, on := range map[string]string{"Atlas": "claude", "Desktop Launcher": provider} {
				ag, _ := h.store.GetAgent(name)
				ag.Settings.Provider, ag.Settings.Model = on, map[string]string{"claude": "claude-sonnet-4-5", "lmstudio": "local"}[on]
				if err := h.store.SetAgent(name, ag); err != nil {
					t.Fatal(err)
				}
			}
			body, _ := json.Marshal(map[string]any{"question": "open safari", "files": []UploadedFile{{Name: "photo.jpg", Content: sidewaysJPEG(t, 40, 20, 0)}}})
			w := httptest.NewRecorder()
			h.ChatHandler(w, httptest.NewRequest(http.MethodPost, "/api/chat", bytes.NewReader(body)))
			if got := strings.Contains(w.Body.String(), "specialist_handoff"); got != handedOn || (len(model.requests) == 0) != handedOn {
				t.Fatalf("%d requests, %d %s", len(model.requests), w.Code, w.Body)
			}
		})
	}
}

func TestMessageTooLargeForTheServerIsRefusedInWords(t *testing.T) {
	c := newPictureChat(t, "claude", "claude-sonnet-4-5")
	body := io.MultiReader(strings.NewReader(`{"question":"`), strings.NewReader(strings.Repeat("a", maxChatBodyBytes)), strings.NewReader(`"}`))
	w := httptest.NewRecorder()
	c.h.ChatHandler(w, httptest.NewRequest(http.MethodPost, "/api/chat", body))
	if w.Code != http.StatusRequestEntityTooLarge || !strings.Contains(w.Body.String(), messageTooLargeLine) || !strings.Contains(w.Body.String(), `"not_sent":true`) {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if four := 4 * base64.StdEncoding.EncodedLen(10<<20); four > maxChatBodyBytes {
		t.Fatalf("four full attachments need %d bytes", four)
	}
}

func TestMessageWithoutAPictureIsUnchanged(t *testing.T) {
	for _, provider := range []string{"codex", "claude"} {
		c := newPictureChat(t, provider, map[string]string{"codex": "gpt-5.3-codex", "claude": "claude-sonnet-4-5"}[provider])
		code, payload := c.post(t, "Summarize", UploadedFile{Name: "logo.svg", Type: "image/svg+xml", Content: "<svg/>"}, UploadedFile{Name: "a.txt", Type: "text/plain", Content: "Milk"})
		if code != http.StatusOK || len(c.provider.requests) != 1 {
			t.Fatalf("%s: %d %v", provider, code, payload)
		}
		last := c.provider.requests[0].Messages[len(c.provider.requests[0].Messages)-1]
		want := fmt.Sprintf("Here are the uploaded documents:\n\n=== File: logo.svg ===\n<svg/>\n\n=== File: a.txt ===\nMilk\n\nUser's question about the documents:\n%s", "Summarize")
		if last.Content != want || len(last.Images) != 0 {
			t.Errorf("%s sent %q", provider, last.Content)
		}
	}
}
