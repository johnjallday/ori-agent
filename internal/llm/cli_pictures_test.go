package llm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func testJPEG(t *testing.T, shade uint8) []byte {
	t.Helper()
	m := image.NewGray(image.Rect(0, 0, 16, 8))
	for i := range m.Pix {
		m.Pix[i] = shade
	}
	m.SetGray(1, 1, color.Gray{Y: 255 - shade})
	var b bytes.Buffer
	if err := jpeg.Encode(&b, m, nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func attached(pictures ...[]byte) []ImageAttachment {
	var out []ImageAttachment
	for _, data := range pictures {
		out = append(out, ImageAttachment{MimeType: "image/jpeg", Base64Data: base64.StdEncoding.EncodeToString(data)})
	}
	return out
}

// pictureTemp gives the test a temporary folder of its own to look for
// leftovers in.
func pictureTemp(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	return dir
}

func pictureFoldersIn(t *testing.T, dir string) []string {
	t.Helper()
	found, err := filepath.Glob(filepath.Join(dir, pictureFolderPrefix+"*"))
	if err != nil {
		t.Fatal(err)
	}
	return found
}

func codexModels(modalities string) func(context.Context, string) ([]byte, error) {
	return func(context.Context, string) ([]byte, error) {
		return []byte(`{"models":[{"slug":"gpt-other","input_modalities":["text","image"]},{"slug":"gpt-test"` + modalities + `}]}`), nil
	}
}

// pictureCodex is a codex stand-in that records its arguments, one a line, its
// stdin, and every picture file with the modes of the file and its folder.
// Then it runs script.
func pictureCodex(t *testing.T, script string) (*CodexProvider, string) {
	t.Helper()
	record := t.TempDir()
	cli := fakeCLI(t, "codex", `record="`+record+`"
printf '%s\n' "$@" > "$record/args"
cat > "$record/stdin"
n=0
while [ $# -gt 0 ]; do
  case "$1" in
    --output-last-message) out="$2"; shift ;;
    --image) n=$((n+1)); cp "$2" "$record/picture-$n"; ls -ld "$(dirname "$2")" "$2" | cut -c1-10 >> "$record/modes"; shift ;;
  esac
  shift
done
`+script)
	return &CodexProvider{cliPath: cli, listModels: codexModels(`,"input_modalities":["text","image"]`)}, record
}

func recorded(t *testing.T, record, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(record, name))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

const codexFinal = `printf '%s' '{"kind":"final","content":"seen","tool_name":"","arguments_json":"{}"}' > "$out"`

func TestCodexIsHandedEveryPictureAndNothingElseChanges(t *testing.T) {
	temp := pictureTemp(t)
	first, second, third := testJPEG(t, 10), testJPEG(t, 90), testJPEG(t, 170)
	// A later round of a turn: the pictures are on earlier messages.
	call := NewAssistantMessage("")
	call.ToolCalls = []ToolCall{{ID: "call-1", Name: "memory_write", Arguments: "{}"}}
	messages := []Message{
		NewUserMessageWithImages("two photos", attached(first, second)),
		call,
		NewToolMessage("call-1", "saved"),
		NewUserMessageWithImages("one more", attached(third)),
	}
	plain := slices.Clone(messages)
	plain[0], plain[3] = NewUserMessage("two photos"), NewUserMessage("one more")

	provider, record := pictureCodex(t, codexFinal)
	args := map[bool][]string{}
	folders := map[string]bool{}
	for _, withPictures := range []bool{false, true, true} {
		req := ChatRequest{Model: "gpt-test", SystemPrompt: "rules", Messages: plain, Tools: claudeBrokeredTestTools}
		if withPictures {
			req.Messages = messages
		}
		resp, err := provider.Chat(t.Context(), req)
		if err != nil || resp.Content != "seen" {
			t.Fatalf("%+v, %v", resp, err)
		}
		if left := pictureFoldersIn(t, temp); len(left) != 0 {
			t.Fatalf("left behind: %v", left)
		}
		run := strings.Split(strings.TrimSpace(recorded(t, record, "args")), "\n")
		// The schema and reply files have a new name every run.
		for i, arg := range run {
			if arg == "--output-schema" || arg == "--output-last-message" {
				run[i+1] = "FILE"
			}
			if arg == "--image" {
				folders[filepath.Dir(run[i+1])] = true
			}
		}
		args[withPictures] = run
	}

	run := args[true]
	if len(folders) != 2 {
		t.Fatalf("two runs used the folders %v", folders)
	}
	for folder := range folders {
		if filepath.Dir(folder) != temp {
			t.Errorf("the pictures were in %s", folder)
		}
	}
	if run[0] != "exec" || run[1] != "--ephemeral" || !slices.Equal([]string{run[2], run[4], run[6]}, []string{"--image", "--image", "--image"}) {
		t.Fatalf("arguments: %q", run)
	}
	for i, n := range []int{3, 5, 7} {
		if want := fmt.Sprintf("picture-%d.jpg", i+1); filepath.Base(run[n]) != want {
			t.Errorf("picture %d is %s", i+1, run[n])
		}
	}
	if !strings.HasPrefix(run[8], "-") || run[len(run)-1] != "-" {
		t.Errorf("an argument could be read as one more picture: %q", run)
	}
	if rest := append([]string{run[0]}, run[8:]...); !slices.Equal(rest, args[false]) {
		t.Errorf("a picture changed the other arguments:\n%q\n%q", rest, args[false])
	}
	for i, want := range [][]byte{first, second, third} {
		if got := recorded(t, record, fmt.Sprintf("picture-%d", i+1)); got != string(want) {
			t.Errorf("picture %d is not the copy that was handed over", i+1)
		}
	}
	for i, mode := range strings.Fields(recorded(t, record, "modes")) {
		if want := []string{"drwx------", "-rw-------"}[i%2]; mode != want {
			t.Errorf("mode %s, want %s", mode, want)
		}
	}
	for _, want := range []string{
		"two photos\nPictures attached to this message: [Image #1], [Image #2]\n\nAssistant:",
		"one more\nPictures attached to this message: [Image #3]\n",
	} {
		if !strings.Contains(recorded(t, record, "stdin"), want) {
			t.Errorf("the prompt does not say %q", want)
		}
	}
}

func TestCodexPicturesAreGoneHoweverTheRunEnds(t *testing.T) {
	for _, tc := range []struct {
		name, script string
		timeout      time.Duration
		stop         bool
		want         func(error) bool
	}{
		{name: "failed", script: "echo refused >&2; exit 1", want: func(err error) bool { return strings.Contains(err.Error(), "refused") }},
		{name: "signal", script: "kill -TERM $$; sleep 5", want: func(err error) bool {
			typed, ok := AsProviderError(err)
			return ok && typed.Category == CategoryInterrupted
		}},
		{name: "deadline", script: `touch "$record/ready"; exec sleep 20`, timeout: time.Second, want: func(err error) bool { return errors.Is(err, context.DeadlineExceeded) }},
		{name: "stopped", script: `touch "$record/ready"; exec sleep 20`, stop: true, want: func(err error) bool { return errors.Is(err, context.Canceled) }},
		// An installed CLI can be a launcher; its child holds the output open.
		{name: "stopped launcher", script: `sleep 20 & child=$!; echo $child > "$record/child"; trap 'kill $child' TERM; touch "$record/ready"; wait $child; wait $child`,
			stop: true, want: func(err error) bool { return errors.Is(err, context.Canceled) }},
		{name: "stopped launcher that tells its child nothing", script: `sleep 20 & touch "$record/ready"; wait`,
			stop: true, want: func(err error) bool { return errors.Is(err, context.Canceled) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			temp := pictureTemp(t)
			provider, record := pictureCodex(t, tc.script)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			if tc.timeout > 0 {
				ctx, cancel = context.WithTimeout(ctx, tc.timeout)
				defer cancel()
			}
			if tc.stop {
				go func() {
					for range 500 {
						if _, err := os.Stat(filepath.Join(record, "ready")); err == nil {
							break
						}
						time.Sleep(10 * time.Millisecond)
					}
					cancel()
				}()
			}
			started := time.Now()
			_, err := provider.Chat(ctx, ChatRequest{Model: "gpt-test", Messages: []Message{NewUserMessageWithImages("?", attached(testJPEG(t, 10)))}})
			if err == nil || !tc.want(err) {
				t.Fatalf("error: %v", err)
			}
			if took := time.Since(started); took > 15*time.Second {
				t.Errorf("the run was waited for: %s", took)
			}
			if child, err := os.ReadFile(filepath.Join(record, "child")); err == nil {
				// #nosec G204 -- a process id the stand-in wrote.
				if exec.Command("kill", "-0", strings.TrimSpace(string(child))).Run() == nil {
					t.Error("the launcher's child is still running")
				}
			}
			if recorded(t, record, "picture-1") == "" {
				t.Fatal("the run never had the picture")
			}
			if left := pictureFoldersIn(t, temp); len(left) != 0 {
				t.Fatalf("left behind: %v", left)
			}
		})
	}
}

func TestCLIsAreNotStartedWithAPictureTheyWouldDrop(t *testing.T) {
	good := []Message{NewUserMessageWithImages("?", attached(testJPEG(t, 10)))}
	codex := func(models func(context.Context, string) ([]byte, error)) Provider {
		return &CodexProvider{cliPath: fakeCLI(t, "codex", "echo started >&2; exit 9"), listModels: models}
	}
	sees := codexModels(`,"input_modalities":["text","image"]`)
	claude := &ClaudeCodeProvider{cliPath: fakeCLI(t, "claude", "echo started >&2; exit 9")}
	for _, tc := range []struct {
		name     string
		provider Provider
		req      ChatRequest
		refused  bool // ErrPicturesUnsupported, not some other error
		temp     string
	}{
		{name: "codex, text-only model", provider: codex(codexModels(`,"input_modalities":["text"]`)), req: ChatRequest{Model: "gpt-test"}, refused: true},
		{name: "codex, no model named", provider: codex(codexModels(`,"input_modalities":["text"]`)), refused: true},
		{name: "codex, models unreadable", provider: codex(func(context.Context, string) ([]byte, error) { return nil, errors.New("no") }), req: ChatRequest{Model: "gpt-test"}},
		{name: "codex, no models listed", provider: codex(func(context.Context, string) ([]byte, error) { return []byte(`{}`), nil }), req: ChatRequest{Model: "gpt-test"}},
		{name: "codex, isolated", provider: codex(sees), req: ChatRequest{Model: "gpt-test", Isolated: true}, refused: true},
		{name: "codex, native MCP", provider: codex(sees), req: ChatRequest{Model: "gpt-test", WorkspaceID: "ws"}, refused: true},
		{name: "codex, scoped", provider: codex(sees), req: ChatRequest{Model: "gpt-test", WorkspaceID: "ws", ExecutionScope: &CLIExecutionScope{}}, refused: true},
		{name: "codex, unreadable picture", provider: codex(sees), req: ChatRequest{Model: "gpt-test", Messages: pictureMessages()}},
		{name: "codex, comma in the path", provider: codex(sees), req: ChatRequest{Model: "gpt-test"}, temp: "a,b"},
		{name: "claude, isolated", provider: claude, req: ChatRequest{Model: "sonnet", Isolated: true}, refused: true},
		{name: "claude, native MCP", provider: claude, req: ChatRequest{Model: "sonnet", WorkspaceID: "ws"}, refused: true},
		{name: "claude, scoped", provider: claude, req: ChatRequest{Model: "sonnet", WorkspaceID: "ws", ExecutionScope: &CLIExecutionScope{}}, refused: true},
		{name: "claude, unreadable picture", provider: claude, req: ChatRequest{Model: "sonnet", Messages: pictureMessages()}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			temp := pictureTemp(t)
			if tc.temp != "" {
				temp = filepath.Join(temp, tc.temp)
				if err := os.Mkdir(temp, 0o700); err != nil {
					t.Fatal(err)
				}
				t.Setenv("TMPDIR", temp)
			}
			if tc.req.Messages == nil {
				tc.req.Messages = good
			}
			check := func(call string, err error) {
				t.Helper()
				if err == nil || strings.Contains(err.Error(), "started") || errors.Is(err, ErrPicturesUnsupported) != tc.refused {
					t.Errorf("%s: %v", call, err)
				}
				if left := pictureFoldersIn(t, temp); len(left) != 0 {
					t.Errorf("%s left %v", call, left)
				}
			}
			_, err := tc.provider.Chat(t.Context(), tc.req)
			check("Chat", err)
			if s, ok := tc.provider.(StructuredOutputProvider); ok && !tc.req.Isolated {
				_, err := s.ChatWithStructuredOutput(t.Context(), StructuredOutputRequest{Model: tc.req.Model, Messages: tc.req.Messages,
					Schema: map[string]any{"type": "object"}, WorkspaceID: tc.req.WorkspaceID, ExecutionScope: tc.req.ExecutionScope})
				check("ChatWithStructuredOutput", err)
			}
		})
	}
}

func TestCodexModelThatIsNotListedOrSaysNothingTakesPictures(t *testing.T) {
	for _, model := range []string{"gpt-test", "gpt-unlisted"} {
		if err := CheckModelTakesPictures(t.Context(), "codex", &CodexProvider{listModels: codexModels("")}, model); err != nil {
			t.Errorf("%s: %v", model, err)
		}
	}
}

// Codex CLI 0.179.0 gives a name it does not list the settings of the listed
// model it starts with, and then drops the picture.
func TestCodexModelNamedAfterATextOnlyOneIsRefused(t *testing.T) {
	provider := &CodexProvider{listModels: func(context.Context, string) ([]byte, error) {
		return []byte(`{"models":[{"slug":"gpt-t","input_modalities":["text"]},{"slug":"gpt-t-eyes","input_modalities":["text","image"]}]}`), nil
	}}
	for model, refused := range map[string]bool{
		"gpt-t": true, "gpt-t-2026": true, "openai/gpt-t": true, "openai/gpt-t-2026": true,
		"gpt-t-eyes": false, "gpt-t-eyes-2026": false, "openai/gpt-t-eyes": false, "other": false,
	} {
		if err := CheckModelTakesPictures(t.Context(), "codex", provider, model); errors.Is(err, ErrPicturesUnsupported) != refused {
			t.Errorf("%s: %v", model, err)
		}
	}
}

func TestIsolatedReviewRefusesAPicture(t *testing.T) {
	p, pin, req, record := codexReviewFixture(t, `printf 'done' > "$out"`)
	req.Messages[0].Images = attached(testJPEG(t, 10))
	if _, err := p.SendIsolatedReview(t.Context(), pin, req, 42); !errors.Is(err, ErrPicturesUnsupported) {
		t.Fatalf("error: %v", err)
	}
	if _, err := os.Stat(filepath.Join(record, "runs")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("the CLI was started")
	}
}

func TestClaudeCodeIsHandedEveryPictureAndNothingElseChanges(t *testing.T) {
	temp := pictureTemp(t)
	first, second := testJPEG(t, 10), testJPEG(t, 90)
	record := t.TempDir()
	const envelope = `{"kind":"final","content":"seen","tool_name":"","arguments_json":"{}"}`
	cli := fakeCLI(t, "claude", `record="`+record+`"
printf '%s\0' "$@" > "$record/args"
cat > "$record/stdin"
echo '{"type":"system","subtype":"init"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"\"type\":\"result\""}]}}'
echo '{"type":"result","is_error":false,"result":"plain","structured_output":`+envelope+`}'
echo '{"type":"system","subtype":"after"}'
`)
	provider := &ClaudeCodeProvider{cliPath: cli}
	args := map[bool][]string{}
	for _, withPictures := range []bool{false, true} {
		req := ChatRequest{Model: "sonnet", ReasoningEffort: "low", Tools: claudeBrokeredTestTools, Messages: []Message{
			NewUserMessage("two photos"), NewUserMessage("thanks")}}
		if withPictures {
			req.Messages[0] = NewUserMessageWithImages("two photos", attached(first, second))
			resp, err := provider.Chat(t.Context(), req)
			if err != nil || resp.Content != "seen" {
				t.Fatalf("%+v, %v", resp, err)
			}
		} else {
			// This stand-in answers in stream-json, which a text run does not read.
			_, _ = provider.Chat(t.Context(), req)
			if in := recorded(t, record, "stdin"); in != "" {
				t.Errorf("a run with no picture has stdin: %q", in)
			}
		}
		args[withPictures] = strings.Split(strings.TrimSuffix(recorded(t, record, "args"), "\x00"), "\x00")
	}
	want := slices.Clone(args[false][:len(args[false])-1])
	if want[1] != "--output-format" || want[2] != "json" {
		t.Fatalf("today's arguments: %q", want)
	}
	want[2] = "stream-json"
	want = append(want, "--input-format", "stream-json", "--verbose", "--no-session-persistence")
	if !slices.Equal(args[true], want) {
		t.Errorf("arguments:\n%q\nwant\n%q", args[true], want)
	}

	var input struct {
		Type    string
		Message struct {
			Role    string
			Content []struct {
				Type, Text string
				Source     struct {
					Type      string
					MediaType string `json:"media_type"`
					Data      []byte
				}
			}
		}
	}
	if err := json.Unmarshal([]byte(recorded(t, record, "stdin")), &input); err != nil {
		t.Fatal(err)
	}
	blocks := input.Message.Content
	if input.Type != "user" || input.Message.Role != "user" || len(blocks) != 5 {
		t.Fatalf("input: %+v", input)
	}
	for i, data := range [][]byte{first, second} {
		label, picture := blocks[2*i], blocks[2*i+1]
		if label.Text != pictureLabel(i+1) || picture.Type != "image" || picture.Source.Type != "base64" ||
			picture.Source.MediaType != "image/jpeg" || !bytes.Equal(picture.Source.Data, data) {
			t.Errorf("picture %d: %+v %s", i+1, label, picture.Source.MediaType)
		}
	}
	if !strings.Contains(blocks[4].Text, "two photos\nPictures attached to this message: [Image #1], [Image #2]\n\nUser:\nthanks") ||
		!strings.Contains(blocks[4].Text, "Available brokered tools") {
		t.Errorf("prompt: %s", blocks[4].Text)
	}
	if left := pictureFoldersIn(t, temp); len(left) != 0 {
		t.Errorf("a file was written: %v", left)
	}
}

func TestClaudeCodePictureRunKeepsTodaysReplies(t *testing.T) {
	const noise = `echo '{"type":"system","subtype":"init","cwd":"/private"}'` + "\n"
	for _, tc := range []struct {
		name, script, want, err string
		interrupted             bool
	}{
		{name: "plain", script: `echo '{"type":"result","result":"a cat"}'`, want: "a cat"},
		{name: "the CLI's refusal", script: `echo '{"type":"result","is_error":true,"result":"API Error: 400 no image input"}'; exit 1`, err: "API Error: 400 no image input: exit status 1"},
		{name: "refused, exit 0", script: `echo '{"type":"result","is_error":true,"result":"Credit balance is too low"}'`, err: "Credit balance is too low"},
		{name: "stderr", script: "echo 'bad option' >&2; exit 1", err: "bad option: exit status 1"},
		{name: "no result, failed", script: "exit 3", err: "claude CLI failed: exit status 3"},
		{name: "no result, exit 0", script: "exit 0", err: "claude CLI returned empty response"},
		{name: "interrupted", script: `echo '{"type":"result","is_error":true,"terminal_reason":"aborted_streaming","errors":["x"]}'`, err: "aborted_streaming", interrupted: true},
		{name: "signal", script: "kill -TERM $$; sleep 5", err: "claude CLI failed", interrupted: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &ClaudeCodeProvider{cliPath: fakeCLI(t, "claude", "cat >/dev/null\n"+noise+tc.script)}
			resp, err := p.Chat(t.Context(), ChatRequest{Model: "sonnet", Messages: []Message{NewUserMessageWithImages("?", attached(testJPEG(t, 10)))}})
			if tc.err == "" {
				if err != nil || resp.Content != tc.want {
					t.Fatalf("%+v, %v", resp, err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.err) || strings.Contains(err.Error(), "/private") {
				t.Fatalf("error: %v", err)
			}
			typed, ok := AsProviderError(err)
			if interrupted := ok && typed.Category == CategoryInterrupted; interrupted != tc.interrupted {
				t.Fatalf("interrupted %v: %v", interrupted, err)
			}
		})
	}
}

func TestStoppingOriRemovesPicturesOfRunsStillGoing(t *testing.T) {
	temp := pictureTemp(t)
	t.Cleanup(func() { livePictureFolders.closed = false })
	folder, err := newPictureFolder([][]byte{testJPEG(t, 10)})
	if err != nil {
		t.Fatal(err)
	}
	RemoveCLIPictures()
	if left := pictureFoldersIn(t, temp); len(left) != 0 {
		t.Fatalf("left behind: %v", left)
	}
	if _, err := newPictureFolder([][]byte{testJPEG(t, 10)}); err == nil {
		t.Fatal("a run that starts during shutdown wrote its pictures")
	}
	folder.remove() // the run returning afterwards
}

// The helper is this test binary, started again to hold a folder until it is
// killed: only a real process shows what the system does with its lock.
func TestAbandonedPicturesAreRemovedAtTheNextStart(t *testing.T) {
	if os.Getenv("ORI_TEST_HOLD_PICTURES") == "1" {
		folder, err := newPictureFolder([][]byte{testJPEG(t, 10)})
		if err != nil {
			t.Fatal(err)
		}
		fmt.Println("HELD " + folder.dir)
		time.Sleep(time.Minute)
		return
	}
	temp := pictureTemp(t)
	hold := func() (*exec.Cmd, string) {
		t.Helper()
		// #nosec G204 -- this test binary.
		cmd := exec.Command(os.Args[0], "-test.run=^TestAbandonedPicturesAreRemovedAtTheNextStart$", "-test.v")
		cmd.Env = append(os.Environ(), "ORI_TEST_HOLD_PICTURES=1")
		out, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
		for lines := bufio.NewScanner(out); lines.Scan(); {
			if dir, ok := strings.CutPrefix(lines.Text(), "HELD "); ok {
				return cmd, dir
			}
		}
		t.Fatal("the helper held no folder")
		return nil, ""
	}
	killed, abandoned := hold()
	if err := killed.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = killed.Wait()
	if _, err := os.Stat(filepath.Join(abandoned, "picture-1.jpg")); err != nil {
		t.Fatalf("a hard kill left nothing to clean up: %v", err)
	}
	_, inUse := hold()

	// Things that only look like Ori's.
	write := func(path string) string {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("mine"), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	elsewhere := t.TempDir()
	target := write(filepath.Join(elsewhere, "picture-1.jpg"))
	write(filepath.Join(elsewhere, "in-use"))
	link := filepath.Join(temp, pictureFolderPrefix+"link")
	if err := os.Symlink(elsewhere, link); err != nil {
		t.Fatal(err)
	}
	write(filepath.Join(temp, pictureFolderPrefix+"mixed", "in-use"))
	starting := filepath.Join(temp, pictureFolderPrefix+"starting")
	empty := filepath.Join(temp, pictureFolderPrefix+"empty")
	for _, dir := range []string{starting, empty} {
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(empty, old, old); err != nil {
		t.Fatal(err)
	}
	unlocked := filepath.Dir(write(filepath.Join(temp, pictureFolderPrefix+"unlocked", "picture-1.jpg")))
	keep := []string{
		filepath.Join(inUse, "picture-1.jpg"), target, link, starting,
		write(filepath.Join(temp, pictureFolderPrefix+"mixed", "holiday.jpg")),
		write(filepath.Join(temp, "other", "picture-1.jpg")),
		write(filepath.Join(temp, pictureFolderPrefix+"file")),
	}

	RemoveAbandonedCLIPictures()

	for _, gone := range []string{abandoned, empty, unlocked} {
		if _, err := os.Lstat(gone); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s is still there: %v", gone, err)
		}
	}
	for _, path := range keep {
		if _, err := os.Lstat(path); err != nil {
			t.Errorf("removed: %v", err)
		}
	}
}
