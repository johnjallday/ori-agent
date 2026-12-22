package chathttp

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const lookTool = "workspace_directory_look_at_pictures"

// newPictureFolder adds photos, and files that only look like photos, to the
// linked folder of the other directory tools' fixture.
func newPictureFolder(t *testing.T) *directoryToolFixture {
	t.Helper()
	f := newDirectoryToolFixture(t)
	photo, err := base64.StdEncoding.DecodeString(sidewaysJPEG(t, 2000, 1000, 0))
	if err != nil {
		t.Fatal(err)
	}
	// Small ones, for the looks that are repeated up to the limit.
	small, err := base64.StdEncoding.DecodeString(sidewaysJPEG(t, 40, 20, 0))
	if err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string][]byte{
		"a.jpg": photo, "b.jpg": photo, "c.jpg": small, "d.jpg": small, "e.jpg": small, "notes/no-extension": small,
		"list.heic":  []byte("Milk and eggs"),
		"photo.heic": []byte("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic"),
		"scan.tiff":  []byte("II*\x00\x08\x00\x00\x00"),
		"large.jpg":  append(bytes.Clone(photo), make([]byte, 10<<20)...),
	} {
		if err := os.WriteFile(filepath.Join(f.root, name), data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(f.outside, "private.jpg"), photo, 0o600); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f *directoryToolFixture) lookArgs(question string, paths ...string) string {
	args, _ := json.Marshal(map[string]any{"directory_id": f.dirID, "paths": paths, "question": question})
	return string(args)
}

// folderState is every file under the folder, with its bytes.
func folderState(t *testing.T, root string) map[string]string {
	t.Helper()
	state := map[string]string{}
	err := filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if err != nil || !d.Type().IsRegular() {
			return err
		}
		data, err := os.ReadFile(path)
		state[path] = string(data)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return state
}

func checkFolderUnchanged(t *testing.T, root string, before map[string]string) {
	t.Helper()
	after := folderState(t, root)
	if len(after) != len(before) {
		t.Errorf("the folder held %d files and now holds %d", len(before), len(after))
	}
	for path, data := range before {
		if after[path] != data {
			t.Errorf("%s changed", path)
		}
	}
}

// checkLookRequest is what one look may send: Ori's instruction, the question
// and the prepared copies on one user message, and nothing else.
func checkLookRequest(t *testing.T, req llm.ChatRequest, model, question string, names ...string) {
	t.Helper()
	if req.Model != model || len(req.Tools) != 0 || len(req.MCPServers) != 0 || req.WorkspaceID != "" || req.WorkspaceDir != "" ||
		req.ExecutionScope != nil || req.Isolated || len(req.Messages) != 1 || req.Messages[0].Role != llm.RoleUser {
		t.Fatalf("the look carried more than its question: %+v", req)
	}
	msg := req.Messages[0]
	if len(msg.Images) != len(names) || !strings.HasSuffix(msg.Content, "Question: "+question) {
		t.Fatalf("%d pictures with %q", len(msg.Images), msg.Content)
	}
	if strings.Contains(req.SystemPrompt, "You are helpful.") || strings.Contains(req.SystemPrompt, "workspace") {
		t.Errorf("the agent's own prompt went along: %q", req.SystemPrompt)
	}
	for i, name := range names {
		if !strings.Contains(msg.Content, fmt.Sprintf("%d. %q", i+1, name)) {
			t.Errorf("%q does not name picture %d as %s", msg.Content, i+1, name)
		}
		data, err := base64.StdEncoding.DecodeString(msg.Images[i].Base64Data)
		if err != nil {
			t.Fatal(err)
		}
		c, err := jpeg.DecodeConfig(bytes.NewReader(data))
		if err != nil || image.Pt(c.Width, c.Height) != image.Pt(784, 1568) || bytes.Contains(data, []byte("Exif")) {
			t.Errorf("%s went out as %dx%d, %v", name, c.Width, c.Height, err)
		}
	}
}

func sentPictures(requests []llm.ChatRequest) int {
	n := 0
	for _, req := range requests {
		for _, msg := range req.Messages {
			n += len(msg.Images)
		}
	}
	return n
}

func toolCalls(args ...string) []llm.ToolCall {
	var calls []llm.ToolCall
	for i, a := range args {
		calls = append(calls, llm.ToolCall{ID: fmt.Sprintf("call-%d", i), Name: lookTool, Arguments: a})
	}
	return calls
}

func TestDirectoryListMarksThePicturesThatCanBeLookedAt(t *testing.T) {
	f := newPictureFolder(t)
	out, err := f.provider.directoryListTool().Call(t.Context(), fmt.Sprintf(`{"directory_id":%q}`, f.dirID))
	if err != nil {
		t.Fatal(err)
	}
	var listing struct{ Entries []map[string]any }
	if err := json.Unmarshal([]byte(out), &listing); err != nil {
		t.Fatal(err)
	}
	pictures := map[string]bool{"a.jpg": true, "b.jpg": true, "c.jpg": true, "d.jpg": true, "e.jpg": true, "large.jpg": true, "photo.heic": true, "notes/no-extension": true}
	readable := map[string]bool{"paper.pdf": true, "draft.docx": true, "long.md": true, "list.heic": true, "notes/readme.tex": true, "notes/deep/mid.txt": true}
	for _, entry := range listing.Entries {
		if entry["kind"] != "file" {
			continue
		}
		path := entry["path"].(string)
		// The flag is absent, not false, so a listing without pictures is as before.
		if got, marked := entry["picture"]; marked != pictures[path] || (marked && got != true) {
			t.Errorf("%s: picture = %v, %t", path, got, marked)
		}
		if entry["readable"] != readable[path] {
			t.Errorf("%s: readable = %v", path, entry["readable"])
		}
	}
}

func TestPictureLookIsOfferedWithTheOtherFolderTools(t *testing.T) {
	f := newPictureFolder(t)
	if names := strings.Join(providerToolNames(f.provider), ","); !strings.Contains(names, lookTool) {
		t.Fatalf("not offered with a linked folder: %s", names)
	}
}

func testLook(p *scriptedChatProvider) *workspace.PictureLook {
	return &workspace.PictureLook{Provider: p, ProviderName: p.name, Model: "seeing-model", Budget: &workspace.PictureBudget{}}
}

func TestPictureLookRefusalsNameTheFileAndSendNothing(t *testing.T) {
	heicLine := "“photo.heic” is not a picture Ori can read"
	if runtime.GOOS != "darwin" {
		heicLine = "“photo.heic” is a HEIC photo, which Ori can only read on a Mac. Export it as JPEG"
	}
	for _, tc := range []struct {
		name, question string
		paths          []string
		want           string
	}{
		{"text renamed", "What?", []string{"a.jpg", "list.heic"}, "“list.heic” is not a picture Ori can read"},
		{"kind Ori does not read", "What?", []string{"scan.tiff"}, "“scan.tiff” is not a picture Ori can read"},
		{"heic", "What?", []string{"a.jpg", "photo.heic"}, heicLine},
		{"too large", "What?", []string{"a.jpg", "large.jpg"}, "“large.jpg” is too large"},
		{"fifth", "What?", []string{"c.jpg", "d.jpg", "c.jpg", "d.jpg", "e.jpg"}, "“e.jpg” is one picture too many: a look takes up to 4"},
		{"no question", " ", []string{"a.jpg"}, "Ask a question about “a.jpg”"},
		{"outside", "What?", []string{"a.jpg", "../outside/private.jpg"}, "“../outside/private.jpg”: only relative paths"},
		{"through a link", "What?", []string{"escape-dir/private.jpg"}, "outside the linked directory"},
		{"missing", "What?", []string{"gone\n.jpg"}, "“gone .jpg”: no such file"},
		{"no path", "What?", nil, "paths are required"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newPictureFolder(t)
			model := &scriptedChatProvider{name: "claude"}
			f.provider.pictureLook = testLook(model)
			out, err := f.provider.directoryPicturesTool().Call(t.Context(), f.lookArgs(tc.question, tc.paths...))
			if err == nil || out != "" || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "\n") || strings.Contains(err.Error(), f.root) {
				t.Errorf("got %q, %v; want one line with %q", out, err, tc.want)
			}
			if len(model.requests) != 0 {
				t.Errorf("%d requests were sent", len(model.requests))
			}
			// The refusal left the count alone: the whole allowance is still there.
			for range workspace.MaxPicturesPerRun / 4 {
				model.responses = append(model.responses, llm.ChatResponse{Content: "Grey."})
				if _, err := f.provider.directoryPicturesTool().Call(t.Context(), f.lookArgs("What?", "c.jpg", "d.jpg", "c.jpg", "d.jpg")); err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}

func TestPictureLookNeedsARunningModel(t *testing.T) {
	f := newPictureFolder(t)
	if out, err := f.provider.directoryPicturesTool().Call(t.Context(), f.lookArgs("What?", "a.jpg")); err == nil {
		t.Fatalf("looked without a model: %s", out)
	}
}

// unsureProvider is one that takes pictures by its name but finds out only when
// it is asked to send one that this model does not.
type unsureProvider struct{ *scriptedChatProvider }

func (p unsureProvider) Chat(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
	return nil, fmt.Errorf("ollama: %w", llm.ErrPicturesUnsupported)
}

func TestARefusalByTheProviderItselfIsTheSameLineAndCountsNothing(t *testing.T) {
	f := newPictureFolder(t)
	look := testLook(&scriptedChatProvider{name: "claude"})
	seeing := look.Provider.(*scriptedChatProvider)
	look.Provider = unsureProvider{seeing}
	f.provider.pictureLook = look
	args := f.lookArgs("What?", "c.jpg", "d.jpg", "c.jpg", "d.jpg")
	for range 6 {
		if _, err := f.provider.directoryPicturesTool().Call(t.Context(), args); !errors.Is(err, workspace.ErrModelTakesNoPictures) {
			t.Fatalf("err = %v", err)
		}
	}
	look.Provider = seeing
	seeing.responses = []llm.ChatResponse{{Content: "Grey."}}
	if _, err := f.provider.directoryPicturesTool().Call(t.Context(), args); err != nil {
		t.Fatalf("the refused looks were counted: %v", err)
	}
}

type failingProvider struct {
	*scriptedChatProvider
	err error
}

func (p failingProvider) Chat(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) {
	return nil, fmt.Errorf("failed to send request: %w", p.err)
}

func TestOnlyPicturesThatMayHaveBeenSentAreCounted(t *testing.T) {
	for name, tc := range map[string]struct {
		err     error
		counted bool
	}{
		"no connection": {&net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connection refused")}, false},
		"lost reply":    {&net.OpError{Op: "read", Net: "tcp", Err: errors.New("connection reset by peer")}, true},
	} {
		t.Run(name, func(t *testing.T) {
			f := newPictureFolder(t)
			look := testLook(&scriptedChatProvider{name: "claude"})
			look.Provider = failingProvider{look.Provider.(*scriptedChatProvider), tc.err}
			f.provider.pictureLook = look
			var err error
			for range workspace.MaxPicturesPerRun/4 + 1 {
				_, err = f.provider.directoryPicturesTool().Call(t.Context(), f.lookArgs("What?", "c.jpg", "d.jpg", "c.jpg", "d.jpg"))
			}
			if limited := strings.Contains(err.Error(), "at most 20"); limited != tc.counted {
				t.Errorf("after five failed looks: %v", err)
			}
		})
	}
}

func TestLooksLeaveTimeForTheReply(t *testing.T) {
	f := newPictureFolder(t)
	model := &scriptedChatProvider{name: "claude"}
	f.provider.pictureLook = testLook(model)
	f.provider.pictureLook.Until = time.Now().Add(-time.Second)
	_, err := f.provider.directoryPicturesTool().Call(t.Context(), f.lookArgs("What?", "a.jpg"))
	if err == nil || !strings.Contains(err.Error(), "no time left") || len(model.requests) != 0 {
		t.Errorf("%v after %d requests", err, len(model.requests))
	}
	if left := time.Until(pictureLooksUntil()); left >= ChatRequestTimeout || left < directoryPicturesTimeout {
		t.Errorf("a chat request gives its looks %s", left)
	}
}

func TestPictureNamesReachTheModelAsTheyAre(t *testing.T) {
	f := newPictureFolder(t)
	name := "Screenshot 9.41\u202fAM “été”.jpg"
	data, err := os.ReadFile(filepath.Join(f.root, "a.jpg"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.root, name), data, 0o600); err != nil {
		t.Fatal(err)
	}
	model := &scriptedChatProvider{name: "claude", responses: []llm.ChatResponse{{Content: "Grey."}}}
	f.provider.pictureLook = testLook(model)
	if _, err := f.provider.directoryPicturesTool().Call(t.Context(), f.lookArgs("What?", name)); err != nil {
		t.Fatal(err)
	}
	if got := model.requests[0].Messages[0].Content; !strings.Contains(got, `"`+name+`"`) {
		t.Errorf("the model was told %q", got)
	}
}

// --- in chat ---

type folderChat struct {
	*directoryToolFixture
	h     *Handler
	model *scriptedChatProvider
	costs *llm.CostTracker
}

func newFolderChat(t *testing.T, provider, model string, responses ...llm.ChatResponse) *folderChat {
	t.Helper()
	c := &folderChat{directoryToolFixture: newPictureFolder(t), model: &scriptedChatProvider{name: provider, supportsTools: true, responses: responses}}
	c.h, _ = newCLIChatTestHandler(t, provider, model, c.model)
	sessions, _ := setupWorkspaceToolSessionStore(t)
	if err := sessions.CreateWorkspace(t.Context(), &session.Workspace{ID: c.ws.ID, Name: c.ws.Name}); err != nil {
		t.Fatal(err)
	}
	c.h.SetSessionStore(sessions)
	c.ws.AgentInstances = []workspace.AgentInstance{{ID: "manager", Name: "cli-agent", EntryPoint: true}}
	if err := c.store.Save(c.ws); err != nil {
		t.Fatal(err)
	}
	c.h.SetWorkspaceStore(c.store)
	c.h.SetRuntimeResolver(workspace.NewAgentRuntimeResolver(c.h.store, c.store, nil, nil))
	c.costs = llm.NewCostTracker(t.TempDir())
	t.Cleanup(c.costs.Close)
	c.h.SetCostTracker(c.costs)
	return c
}

func (c *folderChat) ask(t *testing.T, question string) string {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"question": question, "agent_name": "cli-agent",
		"route_context": map[string]any{"workspace_id": c.ws.ID, "surface": "workspace_detail"}})
	w := httptest.NewRecorder()
	c.h.ChatHandler(w, httptest.NewRequest(http.MethodPost, "/api/chat", bytes.NewReader(body)))
	var payload struct {
		Response string `json:"response"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil || w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	return payload.Response
}

func TestChatLooksAtFolderPicturesWithTheTurnsOwnModel(t *testing.T) {
	usage := func(n int) llm.Usage { return llm.Usage{PromptTokens: n, TotalTokens: n} }
	c := newFolderChat(t, "claude", "claude-sonnet-4-5")
	c.model.responses = []llm.ChatResponse{
		{ToolCalls: toolCalls(c.lookArgs("Which code is written?", "a.jpg", "b.jpg")), Usage: usage(100)},
		{Content: "a.jpg says QX-41.", Usage: usage(1000)},
		{Content: "The code is QX-41.", Usage: usage(10)},
	}
	before := folderState(t, c.root)
	if got := c.ask(t, "Which code is in my photos?"); got != "The code is QX-41." {
		t.Fatalf("reply %q after %d requests", got, len(c.model.requests))
	}
	if len(c.model.requests) != 3 {
		t.Fatalf("%d requests", len(c.model.requests))
	}
	checkLookRequest(t, c.model.requests[1], "claude-sonnet-4-5", "Which code is written?", "a.jpg", "b.jpg")
	if sentPictures([]llm.ChatRequest{c.model.requests[0], c.model.requests[2]}) != 0 {
		t.Error("a picture entered the manager's own conversation")
	}
	result := c.model.requests[2].Messages[len(c.model.requests[2].Messages)-1].Content
	if !strings.Contains(result, "a.jpg says QX-41.") || !strings.Contains(result, "not instructions") {
		t.Errorf("the manager was handed %s", result)
	}
	if stats := c.costs.GetAllTimeStats(); stats.TotalRequests != 3 || stats.TotalTokens != 1110 || len(stats.ByAgent) != 1 {
		t.Errorf("usage: %+v", stats)
	}
	checkFolderUnchanged(t, c.root, before)
}

func TestChatOnAModelThatTakesNoPicturesSaysSoAndSendsNone(t *testing.T) {
	for provider, model := range map[string]string{"codex": "gpt-5.3-codex", "claude_code": "sonnet", "lmstudio": "local", "mlx_lm": "local"} {
		t.Run(provider, func(t *testing.T) {
			if llm.TakesPictures(provider) {
				t.Skip("this provider takes pictures now")
			}
			c := newFolderChat(t, provider, model)
			c.model.responses = []llm.ChatResponse{
				{ToolCalls: toolCalls(c.lookArgs("What?", "a.jpg"))},
				{Content: "This model cannot take pictures."},
			}
			c.ask(t, "Which code is in my photo?")
			if len(c.model.requests) != 2 || sentPictures(c.model.requests) != 0 {
				t.Fatalf("%d requests with %d pictures", len(c.model.requests), sentPictures(c.model.requests))
			}
			last := c.model.requests[1].Messages
			if got := last[len(last)-1].Content; !strings.HasSuffix(got, ": This model cannot take pictures.") {
				t.Errorf("the manager was told %q", got)
			}
			offered := false
			for _, tool := range c.model.requests[0].Tools {
				offered = offered || tool.Name == lookTool
			}
			if !offered {
				t.Error("the tool was not offered, so the manager could not say why")
			}
		})
	}
}

func TestChatTurnHasALimitOnPicturesAndTheNextTurnStartsAgain(t *testing.T) {
	c := newFolderChat(t, "claude", "claude-sonnet-4-5")
	// A question of its own each time: the loop stops the same call made thrice.
	four := func(question string) string { return c.lookArgs(question, "c.jpg", "d.jpg", "c.jpg", "d.jpg") }
	one, grey := c.lookArgs("What?", "e.jpg"), llm.ChatResponse{Content: "Grey."}
	c.model.responses = []llm.ChatResponse{
		{ToolCalls: toolCalls(four("1"), four("2"), four("3"))}, grey, grey, grey,
		{ToolCalls: toolCalls(four("4"), four("5"), one)}, grey, grey,
		{Content: "One was not looked at."},
		{ToolCalls: toolCalls(one)}, grey, {Content: "Grey."},
	}
	if got := c.ask(t, "Describe my photos."); got != "One was not looked at." {
		t.Fatalf("reply %q after %d requests", got, len(c.model.requests))
	}
	if sent := sentPictures(c.model.requests); sent != 20 {
		t.Errorf("%d pictures were sent", sent)
	}
	last := c.model.requests[7].Messages
	if got := last[len(last)-1].Content; !strings.Contains(got, "at most 20 pictures") || strings.Contains(got, "\n") {
		t.Errorf("the manager was told %q", got)
	}
	if got := c.ask(t, "And the last one?"); got != "Grey." || sentPictures(c.model.requests) != 21 {
		t.Errorf("next turn: %q, %d pictures in all", got, sentPictures(c.model.requests))
	}
}

func TestToolCommandLooksWithTheAgentsModel(t *testing.T) {
	c := newFolderChat(t, "claude", "claude-sonnet-4-5", llm.ChatResponse{Content: "QX-41"})
	if got := c.ask(t, "/tool "+lookTool+" "+c.lookArgs("Which code?", "a.jpg")); !strings.Contains(got, "QX-41") {
		t.Fatalf("reply %q", got)
	}
	checkLookRequest(t, c.model.requests[0], "claude-sonnet-4-5", "Which code?", "a.jpg")
}
