package workspace

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type downloadRequestFixture struct {
	*inboxChatFixture
	drafts []string
	reply  string
}

func newDownloadRequest(t *testing.T) *downloadRequestFixture {
	t.Helper()
	f := &downloadRequestFixture{inboxChatFixture: newInboxChat(t), reply: `{"subject":"Invoice 1042","message":"Hi Sarah,\n\nCould you approve it?\n\nThanks,"}`}
	f.model.Draft = func(_ context.Context, input string) (string, error) {
		f.drafts = append(f.drafts, input)
		return f.reply, nil
	}
	return f
}

func (f *downloadRequestFixture) ask(t *testing.T, req downloadRequestBody, want int) downloadRequestReply {
	t.Helper()
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.DownloadRequest, "", req)
	if out.Code != want || out.Header().Get("Cache-Control") != "no-store" || strings.Contains(out.Body.String(), "PRIVATE") {
		t.Fatalf("got %d, want %d: %s", out.Code, want, out.Body)
	}
	var reply downloadRequestReply
	if want == http.StatusOK {
		decodeAnswer(t, out, &reply)
	}
	return reply
}

type downloadStreamEnd struct {
	Status  int
	Message string
	Files   []inboxEvidence
}

// stream asks as the page does and returns the stream's last record.
func (f *downloadRequestFixture) stream(t *testing.T, req downloadRequestBody) downloadStreamEnd {
	t.Helper()
	out, _ := proposalCall(t, f.linkedOpenFixture, func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set("Accept", "application/x-ndjson")
		f.h.DownloadRequest(w, r)
	}, "", req)
	lines := strings.Split(strings.TrimSpace(out.Body.String()), "\n")
	var end downloadStreamEnd
	if len(lines) < 2 || strings.Contains(out.Body.String(), "PRIVATE") || json.Unmarshal([]byte(lines[len(lines)-1]), &end) != nil {
		t.Fatalf("not a progress stream: %s", out.Body)
	}
	return end
}

func (f *downloadRequestFixture) sent() int { return len(f.calls) + len(f.drafts) }

func (r downloadRequestReply) allow(req downloadRequestBody) downloadRequestBody {
	req.ID, req.Token, req.Read = r.ID, r.Allow, true
	return req
}

func (r downloadRequestReply) withoutReading(req downloadRequestBody) downloadRequestBody {
	req.ID, req.Token, req.Read = r.ID, r.Without, false
	return req
}

func TestDownloadRequestReviewsFirstThenReadsOnce(t *testing.T) {
	f := newDownloadRequest(t)
	req := downloadRequestBody{Item: f.items["A.txt"], Task: downloadAnswer, Request: "What does it say?"}
	review := f.ask(t, req, 200)
	if f.sent() != 0 || review.Lead != "Avery" || review.Provider != "reviewed" || review.Model != "model" ||
		review.Allow == "" || review.Without != "" || review.File.Status != "Not read" || review.Answer != "" {
		t.Fatalf("a review read, sent or offered something else: %+v", review)
	}
	if review.Expires > time.Now().Add(linkedSelectionTTL).Unix() {
		t.Fatal("a permission outlives its listing")
	}
	done := f.ask(t, review.allow(req), 200)
	if done.Answer != "first answer" || done.File.Status != "Read · extracted text" || done.Partial || done.DraftFrom == nil || done.Allow+done.Without != "" {
		t.Fatalf("unexpected answer: %+v", done)
	}
	if len(f.calls) != 1 || !strings.Contains(f.calls[0], "PRIVATE") || !strings.Contains(f.calls[0], `"question":"What does it say?"`) || !strings.Contains(f.calls[0], `"reading_allowed":true`) {
		t.Fatalf("unexpected payload: %v", f.calls)
	}
	for _, secret := range []string{f.root, "Song.rpp", review.Allow, req.Item.Selection} {
		if strings.Contains(f.calls[0], secret) {
			t.Fatalf("unapproved field: %s", secret)
		}
	}
	// One permission, one request: the same press again is refused unread.
	f.ask(t, review.allow(req), 409)
	if f.sent() != 1 {
		t.Fatal("a used permission was sent again")
	}
}

func TestDownloadRequestPermissionHoldsForNothingElse(t *testing.T) {
	f := newDownloadRequest(t)
	req := downloadRequestBody{Item: f.items["A.txt"], Task: downloadDraftEmail, Request: "Email Sarah"}
	review := f.ask(t, req, 200)
	if review.Allow == "" || review.Without == "" || review.Allow == review.Without {
		t.Fatal("a draft offers reading and not reading, apart")
	}
	for name, change := range map[string]func(*downloadRequestBody){
		"another request":         func(r *downloadRequestBody) { r.Request = "Email everyone" },
		"another task":            func(r *downloadRequestBody) { r.Task = downloadAnswer },
		"another file":            func(r *downloadRequestBody) { r.Item = f.items["B.md"] },
		"another id":              func(r *downloadRequestBody) { r.ID = "00000000-0000-0000-0000-000000000000" },
		"a summary put in":        func(r *downloadRequestBody) { r.Summary, r.Read = "PRIVATE", false },
		"a move permission":       func(r *downloadRequestBody) { r.Token = r.Item.Selection },
		"no reading turned on":    func(r *downloadRequestBody) { r.Token = review.Without },
		"reading turned off":      func(r *downloadRequestBody) { r.Read = false },
		"an expired listing":      func(r *downloadRequestBody) { r.Item.Selection = "1.expired" },
		"an invented review time": func(r *downloadRequestBody) { r.Token = "9" + r.Token },
	} {
		t.Run(name, func(t *testing.T) {
			changed := review.allow(req)
			change(&changed)
			f.ask(t, changed, 409)
		})
	}
	for name, invalid := range map[string]downloadRequestBody{
		"reading without a review": {Item: req.Item, Task: req.Task, Request: req.Request, Read: true},
		"an id without a token":    {Item: req.Item, Task: req.Task, Request: req.Request, ID: review.ID},
		"a summary that reads":     {Item: req.Item, Task: req.Task, Request: req.Request, ID: review.ID, Token: review.Allow, Summary: "text", Read: true},
		"a summary to answer from": {Item: req.Item, Task: downloadAnswer, Request: req.Request, Summary: "text"},
		"an unknown task":          {Item: req.Item, Task: "send", Request: req.Request},
		"an empty request":         {Item: req.Item, Task: req.Task, Request: " \n"},
		"a long request":           {Item: req.Item, Task: req.Task, Request: strings.Repeat("x", downloadRequestBytes+1)},
		"a path outside":           {Item: linkedMoveBodyItem{Path: "../A.txt", Selection: req.Item.Selection}, Task: req.Task, Request: req.Request},
	} {
		t.Run(name, func(t *testing.T) { f.ask(t, invalid, 400) })
	}
	if f.sent() != 0 {
		t.Fatal("sent something nobody allowed")
	}
	// None of those refusals spent it, and either choice spends both.
	f.ask(t, review.withoutReading(req), 200)
	f.ask(t, review.allow(req), 409)
	if len(f.drafts) != 1 || strings.Contains(f.drafts[0], "PRIVATE") || !strings.Contains(f.drafts[0], "Not read") {
		t.Fatalf("a draft without reading: %v", f.drafts)
	}
}

func TestDownloadRequestPressedTwiceAtOnceIsSentOnce(t *testing.T) {
	var used usedPermissions
	now := time.Now()
	var wg sync.WaitGroup
	results := make(chan bool, 32)
	for range 32 {
		wg.Go(func() { results <- used.spend("one", now.Add(time.Minute).Unix(), now) })
	}
	wg.Wait()
	close(results)
	won := 0
	for ok := range results {
		if ok {
			won++
		}
	}
	if won != 1 {
		t.Fatalf("%d uses of one permission", won)
	}
	later := now.Add(2 * time.Minute)
	if !used.spend("two", later.Add(time.Minute).Unix(), later) || len(used.used) != 1 {
		t.Fatal("expired permissions are kept")
	}
}

func TestDownloadRequestRefusesWhatChangedSinceTheReview(t *testing.T) {
	for name, change := range map[string]func(*testing.T, *downloadRequestFixture){
		"another endpoint":  func(_ *testing.T, f *downloadRequestFixture) { f.model.Pin = "elsewhere" },
		"another model":     func(_ *testing.T, f *downloadRequestFixture) { f.model.Model = "bigger" },
		"the app default":   func(_ *testing.T, f *downloadRequestFixture) { f.model.AppDefault = true },
		"the Codex CLI":     func(_ *testing.T, f *downloadRequestFixture) { f.model.CodexCLI = true },
		"no model any more": func(_ *testing.T, f *downloadRequestFixture) { f.model = InboxModel{} },
		"not my Downloads":  func(_ *testing.T, f *downloadRequestFixture) { f.h.SetOwnDownloads(func(string) bool { return false }) },
		"another agent": func(t *testing.T, f *downloadRequestFixture) {
			f.h.SetInboxModel(func(string, string) InboxModel { return f.model })
			if err := f.store.Update(f.id, func(ws *Workspace) error {
				if err := ws.AddAgent("Casey"); err != nil {
					return err
				}
				return ws.SetEntryAgentName("Casey")
			}); err != nil {
				t.Fatal(err)
			}
		},
		"a replaced file": func(t *testing.T, f *downloadRequestFixture) {
			p := filepath.Join(f.root, "A.txt")
			if err := os.Rename(p, p+".old"); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, []byte("PRIVATE replacement"), 0600); err != nil {
				t.Fatal(err)
			}
		},
		"a file that left": func(t *testing.T, f *downloadRequestFixture) {
			if err := os.Remove(filepath.Join(f.root, "A.txt")); err != nil {
				t.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newDownloadRequest(t)
			req := downloadRequestBody{Item: f.items["A.txt"], Task: downloadDraftEmail, Request: "Email Sarah"}
			review := f.ask(t, req, 200)
			change(t, f)
			f.ask(t, review.allow(req), 409)
			f.ask(t, review.withoutReading(req), 409)
			if f.sent() != 0 {
				t.Fatal("sent after a change")
			}
		})
	}
}

func TestDownloadRequestChecksAgainRightBeforeSending(t *testing.T) {
	f := newDownloadRequest(t)
	req := downloadRequestBody{Item: f.items["A.txt"], Task: downloadAnswer, Request: "Read it"}
	ref, err := f.h.linkedFileSource(f.id, "project")
	if err != nil {
		t.Fatal(err)
	}
	during := func(change func(update string)) error {
		review, err := f.h.downloadRequest(t.Context(), ref, req, func(string) {})
		if err != nil {
			t.Fatal(err)
		}
		_, err = f.h.downloadRequest(t.Context(), ref, review.allow(req), change)
		return err
	}
	if err := during(func(string) { f.model.Pin = "elsewhere" }); err != errDownloadRequestChanged {
		t.Fatalf("model changed while reading: %v", err)
	}
	f.model.Pin = "endpoint"
	if err := during(func(update string) {
		if strings.Contains(update, "Waiting") {
			if err := os.WriteFile(filepath.Join(f.root, "A.txt"), []byte("replacement"), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}); err != errDownloadRequestChanged {
		t.Fatalf("file changed while reading: %v", err)
	}
	if f.sent() != 0 {
		t.Fatal("sent after a change")
	}
}

func TestDownloadRequestCancelledWhileReadingSendsNothing(t *testing.T) {
	f := newDownloadRequest(t)
	req := downloadRequestBody{Item: f.items["A.txt"], Task: downloadAnswer, Request: "Read it"}
	ref, err := f.h.linkedFileSource(f.id, "project")
	if err != nil {
		t.Fatal(err)
	}
	review, err := f.h.downloadRequest(t.Context(), ref, req, func(string) {})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	if _, err := f.h.downloadRequest(ctx, ref, review.allow(req), func(string) { cancel() }); err != errDownloadRequestChanged || f.sent() != 0 {
		t.Fatalf("sent after Cancel: %v", err)
	}
	// It is spent all the same: trying again asks again.
	f.ask(t, review.allow(req), 409)
}

func TestDownloadRequestSaysWhatItCannotRead(t *testing.T) {
	f := newDownloadRequest(t)
	for name, want := range map[string]string{"C.zip": "Ori can’t read ZIP files.", "D.csv": "This file is over 16 MiB, more than Ori reads."} {
		req := downloadRequestBody{Item: f.items[name], Task: downloadAnswer, Request: "Summarize"}
		if review := f.ask(t, req, 200); review.Unreadable != want || review.Allow+review.Without != "" {
			t.Errorf("%s: %+v", name, review)
		}
		req.Task = downloadDraftEmail
		review := f.ask(t, req, 200)
		if review.Unreadable != want || review.Allow != "" || review.Without == "" {
			t.Errorf("%s draft: %+v", name, review)
		}
		f.ask(t, review.withoutReading(req), 200)
	}
	if got := downloadUnreadable(inboxEvidence{Name: "notes.txt"}); got != "This file is empty." {
		t.Errorf("empty file: %q", got)
	}
	if got := downloadUnreadable(inboxEvidence{Name: "Makefile", Bytes: 1}); got != "Ori can’t read this type of file." {
		t.Errorf("no extension: %q", got)
	}
	// E.txt only turns out to be unreadable once it is read.
	calls := f.sent()
	req := downloadRequestBody{Item: f.items["E.txt"], Task: downloadDraftEmail, Request: "Email Sarah"}
	review := f.ask(t, req, 200)
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.DownloadRequest, "", review.allow(req))
	if out.Code != 422 || !strings.Contains(out.Body.String(), "nothing was sent") || f.sent() != calls {
		t.Fatalf("an unreadable file: %d %s", out.Code, out.Body)
	}
	f.ask(t, review.withoutReading(req), 409) // never falls back by itself
}

func TestDownloadRequestReportsAPartialRead(t *testing.T) {
	f := newDownloadRequest(t)
	long := filepath.Join(f.root, "B.md")
	if err := os.WriteFile(long, []byte(strings.Repeat("line of text\n", 40000)), 0600); err != nil {
		t.Fatal(err)
	}
	f.relist(t)
	req := downloadRequestBody{Item: f.items["B.md"], Task: downloadAnswer, Request: "Summarize"}
	done := f.ask(t, f.ask(t, req, 200).allow(req), 200)
	if !done.Partial || !strings.HasPrefix(done.File.Status, "Read · truncated") {
		t.Fatalf("a shortened read was not reported: %+v", done.File)
	}
	// The summary of a part stays one when a draft uses it, and cannot drop it.
	draft := downloadRequestBody{Item: req.Item, Task: downloadDraftEmail, Request: done.DraftFrom.Request, Summary: done.Answer, ID: done.DraftFrom.ID, Token: done.DraftFrom.Token}
	f.ask(t, draft, 409)
	draft.Partial = true
	if got := f.ask(t, draft, 200); !got.Partial || len(f.drafts) != 1 || !strings.Contains(f.drafts[0], "covers only part of this file") {
		t.Fatalf("the partial read was forgotten: %+v %v", got, f.drafts)
	}
}

func TestDownloadRequestPermissionExpires(t *testing.T) {
	f := newDownloadRequest(t)
	ref, err := f.h.linkedFileSource(f.id, "project")
	if err != nil {
		t.Fatal(err)
	}
	root, id, err := openLinkedRoot(ref.Path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = root.Close() }()
	info, err := root.Lstat("A.txt")
	if err != nil {
		t.Fatal(err)
	}
	// A listing that ends in a moment, signed as the server signs one.
	expires := time.Now().Add(2 * time.Second).Unix()
	item := linkedMoveBodyItem{Path: "A.txt", Selection: f.h.signLinked(ref, id, "A.txt", "inbox-chat-file", sourceVersion(info), expires)}
	req := downloadRequestBody{Item: item, Task: downloadDraftEmail, Request: "Email Sarah"}
	review := f.ask(t, req, 200)
	if review.Expires != expires {
		t.Fatalf("a permission outlives its listing: %d, want %d", review.Expires, expires)
	}
	for time.Now().Unix() < expires {
		time.Sleep(50 * time.Millisecond)
	}
	f.ask(t, review.allow(req), 409)
	f.ask(t, review.withoutReading(req), 409)
	if f.sent() != 0 {
		t.Fatal("sent with an expired permission")
	}
}

func TestDownloadRequestDraftsFromTheAnswerWithoutReading(t *testing.T) {
	f := newDownloadRequest(t)
	req := downloadRequestBody{Item: f.items["A.txt"], Task: downloadAnswer, Request: "Summarize"}
	done := f.ask(t, f.ask(t, req, 200).allow(req), 200)
	draft := downloadRequestBody{Item: req.Item, Task: downloadDraftEmail, Request: done.DraftFrom.Request, Summary: done.Answer, ID: done.DraftFrom.ID, Token: done.DraftFrom.Token}
	edited := draft
	edited.Summary = "another summary"
	f.ask(t, edited, 409)
	f.model.Model = "bigger"
	f.ask(t, draft, 409) // never handed to another model
	f.model.Model = "model"
	got := f.ask(t, draft, 200)
	if got.EmailDraft == nil || got.EmailDraft.Subject != "Invoice 1042" || got.File.Status != "Not read" {
		t.Fatalf("unexpected draft: %+v", got)
	}
	if len(f.drafts) != 1 || !strings.Contains(f.drafts[0], `"summary":"first answer"`) || strings.Contains(f.drafts[0], "PRIVATE") || strings.Contains(f.drafts[0], "excerpt") {
		t.Fatalf("the file was read again: %v", f.drafts)
	}
	f.ask(t, draft, 409)
	// With another agent or model the person is asked about the summary itself,
	// and there is still nothing that reads.
	review := f.ask(t, downloadRequestBody{Item: req.Item, Task: downloadDraftEmail, Request: "Email Sarah", Summary: done.Answer}, 200)
	if review.Allow != "" || review.Without == "" {
		t.Fatalf("a draft from a summary offered a read: %+v", review)
	}
}

func TestDownloadRequestFailureKeepsTheReceiptAndLeaksNothing(t *testing.T) {
	f := newDownloadRequest(t)
	f.model.Send = func(context.Context, string) (string, error) {
		return "", errors.New("PRIVATE provider diagnostic")
	}
	req := downloadRequestBody{Item: f.items["A.txt"], Task: downloadAnswer, Request: "Summarize"}
	review := f.ask(t, req, 200)
	// The page asks for progress, so the refusal is the stream's last record.
	last := f.stream(t, review.allow(req))
	if last.Status != 503 || len(last.Files) != 1 || last.Files[0].Status != "Read · extracted text" || last.Files[0].Text != "" {
		t.Fatalf("a failure without what was read: %+v", last)
	}
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.DownloadRequest, "", review.allow(req)) // a failure is never resent
	if out.Code != 409 || !strings.Contains(out.Body.String(), `"permission_used"`) {
		t.Fatalf("a spent permission: %d %s", out.Code, out.Body)
	}
	f.reply = "I can’t write that email."
	req.Task = downloadDraftEmail
	out, _ = proposalCall(t, f.linkedOpenFixture, f.h.DownloadRequest, "", f.ask(t, req, 200).allow(req))
	if out.Code != 503 || !strings.Contains(out.Body.String(), "usable draft") || strings.Contains(out.Body.String(), "can’t write that") {
		t.Fatalf("a reply that is no draft: %d %s", out.Code, out.Body)
	}
}

func TestDownloadRequestWithoutAModelOffersTheSetup(t *testing.T) {
	f := newDownloadRequest(t)
	req := downloadRequestBody{Item: f.items["A.txt"], Task: downloadAnswer, Request: "Summarize"}
	f.model = InboxModel{Setup: &InboxModelSetup{DownloadLead: DownloadLead{Lead: "Avery", WorkspaceCopy: true}, Reason: "Choose a model.", Providers: []string{"claude"}}}
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.DownloadRequest, "", req)
	var body struct {
		Code    string
		Details InboxModelSetup
	}
	if out.Code != 503 || json.Unmarshal(out.Body.Bytes(), &body) != nil || body.Code != "inbox_model_required" || body.Details.Lead != "Avery" || strings.Contains(out.Body.String(), "allow") {
		t.Fatalf("unexpected setup response: %d %s", out.Code, out.Body)
	}
}

func TestParseDownloadDraft(t *testing.T) {
	fence := "```"
	for name, test := range map[string]struct{ reply, subject, message string }{
		"plain":                {`{"subject":"A","message":"Hi,\n\nText"}`, "A", "Hi,\n\nText"},
		"fenced":               {fence + "json\n{\"subject\":\"A\",\"message\":\"Text\"}\n" + fence, "A", "Text"},
		"a subject in lines":   {`{"subject":" A\r\nBcc: x@example.com ","message":"Text"}`, "A Bcc: x@example.com", "Text"},
		"a recipient it added": {`{"to":"x@example.com","subject":"A","message":"Text"}`, "A", "Text"},
		"a blank for a name":   {`{"subject":"A","message":"Hi,\n\nThanks,\n[Your Name]"}`, "A", "Hi,\n\nThanks,"},
		"a bracket in text":    {`{"subject":"A","message":"See [name of file]\nThanks,"}`, "A", "See [name of file]\nThanks,"},
	} {
		if got, ok := parseDownloadDraft(test.reply); !ok || got.Subject != test.subject || got.Message != test.message {
			t.Errorf("%s: %+v %v", name, got, ok)
		}
	}
	for _, reply := range []string{"", "no", "{}", `{"subject":"A"}`, `{"subject":"","message":"Text"}`, `{"subject":"A","message":" "}`, `{"subject":["A"],"message":"Text"}`, "} {"} {
		if got, ok := parseDownloadDraft(reply); ok {
			t.Errorf("accepted %q as %+v", reply, got)
		}
	}
}
