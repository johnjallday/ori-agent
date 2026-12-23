package workspace

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A code Quick setup's card asks for: pairing with it also chooses "When the
// browser finishes".

func (f *helpFixture) choosingCode(t *testing.T) string {
	t.Helper()
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.PairDownloadsBrowser, "", map[string]any{"choose_browser": true})
	var status chromeStatus
	if err := json.Unmarshal(out.Body.Bytes(), &status); err != nil || out.Code != http.StatusOK || len(status.Code) != 64 {
		t.Fatalf("no code that chooses: %d %s", out.Code, out.Body.String())
	}
	return status.Code
}

func TestDownloadsChromeCodeCanChooseTheBrowser(t *testing.T) {
	f := newHelpFixture(t)
	f.choose(t, HelpOnRequest)
	// The same Downloads, linked by another workspace too: one choice.
	if err := f.store.Save(newTestWorkspace("second", "Second desk")); err != nil {
		t.Fatal(err)
	}
	f.update(t, "second", func(ws *Workspace) error {
		return ws.AddDirectoryReference(DirectoryReference{ID: "also", Name: "Downloads", Path: f.root})
	})
	f.recheck()
	url := f.chromeURL(t)
	code := f.choosingCode(t)
	if status := f.status(t); status.Mode != HelpOnRequest {
		t.Fatalf("asking for the code chose: %+v", status)
	}
	// From here no page of Ori asks anything until the notice is there.
	key, ok := pairWith(t, url, code)
	if !ok {
		t.Fatal("the code did not pair")
	}
	f.add(t, "Invoice 1042.pdf")
	if answer := reportTo(t, url, key, filepath.Join(f.root, "Invoice 1042.pdf")); answer != "want" {
		t.Fatalf("the first report was answered %q", answer)
	}
	if notice := f.notice(t, 1); notice.Name != "Invoice 1042.pdf" {
		t.Fatalf("notice %+v", notice)
	}
	if status := f.status(t); status.Mode != HelpOnBrowser || status.Browser != browserReady {
		t.Fatalf("after pairing: %+v", status)
	}
	if status := f.browser(t, nil); !status.Connected || !status.Wants || status.Pairing {
		t.Fatalf("after pairing: %+v", status)
	}
	// The choice is saved for every link, and the wish nowhere.
	for _, id := range []string{f.id, "second"} {
		ws, err := f.store.Get(id)
		if err != nil {
			t.Fatal(err)
		}
		if state, err := f.h.linkedMoves.downloadHelp(ws.DirectoryReferences); err != nil || state.mode != HelpOnBrowser {
			t.Fatalf("%s holds %+v, %v", id, state, err)
		}
	}
	if data, _ := os.ReadFile(f.h.linkedMoves.path); strings.Contains(string(data), "choose") || strings.Contains(string(data), code) {
		t.Fatal("the wish or its code was saved")
	}
	f.unlinkFirst(t)
	f.restart(t)
	if status := f.status(t); status.Mode != HelpOnBrowser {
		t.Fatalf("the choice did not outlive its first link and a restart: %+v", status)
	}
}

// Whatever ends the code ends the wish, and the choice stays what it was.
func TestDownloadsChromeChoosingEndsWithItsCode(t *testing.T) {
	expire := func(t *testing.T, f *helpFixture) {
		s := f.h.downloadHelp
		s.mu.Lock()
		s.chrome.invite.until = time.Now().Add(-time.Second)
		s.mu.Unlock()
	}
	for name, end := range map[string]func(t *testing.T, f *helpFixture, url, code string){
		"expired":      func(t *testing.T, f *helpFixture, _, _ string) { expire(t, f) },
		"cancelled":    func(t *testing.T, f *helpFixture, _, _ string) { f.browser(t, f.h.CancelDownloadsBrowser) },
		"disconnected": func(t *testing.T, f *helpFixture, _, _ string) { f.browser(t, f.h.DisconnectDownloadsBrowser) },
		"a newer code": func(t *testing.T, f *helpFixture, _, _ string) { f.chromeCode(t) },
		"Ori stopped":  func(t *testing.T, f *helpFixture, _, _ string) { f.restart(t) },
		"unfinished by Chrome": func(t *testing.T, f *helpFixture, url, code string) {
			talk, answer := openChrome(t, url, chromePairProtocol, code)
			if answer != "pair" {
				t.Fatal("the code was not claimed")
			}
			talk.send("aborted")
			talk.closed()
		},
		"expired while Chrome used it": func(t *testing.T, f *helpFixture, url, code string) {
			talk, answer := openChrome(t, url, chromePairProtocol, code)
			if answer != "pair" {
				t.Fatal("the code was not claimed")
			}
			expire(t, f)
			talk.send(chromeMAC(code, "stored:"+talk.transcript))
			talk.closed()
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newHelpFixture(t)
			f.choose(t, HelpOnRequest)
			url := f.chromeURL(t)
			code := f.choosingCode(t)
			end(t, f, url, code)
			if _, ok := pairWith(t, url, code); ok {
				t.Fatal("the code still pairs")
			}
			if status := f.browser(t, nil); status.Connected {
				t.Fatalf("connected: %+v", status)
			}
			if status := f.status(t); status.Mode != HelpOnRequest {
				t.Fatalf("the choice changed: %+v", status)
			}
			// The next plain code does not inherit the wish.
			key := f.pairChrome(t, url)
			f.add(t, "Plain.pdf")
			if answer := reportTo(t, url, key, filepath.Join(f.root, "Plain.pdf")); answer != "skip" {
				t.Fatalf("a plain code: Ori answered %q", answer)
			}
			if status := f.status(t); status.Mode != HelpOnRequest || f.browser(t, nil).Wants {
				t.Fatalf("a plain code chose: %+v", status)
			}
		})
	}
}

func TestDownloadsChromeChoosingOverAnEarlierPairing(t *testing.T) {
	f := newHelpFixture(t)
	url := f.chromeURL(t)
	old := f.pairChrome(t, url)
	f.choose(t, HelpOnReturn)
	code := f.choosingCode(t)
	if status := f.browser(t, nil); !status.Connected || !status.Pairing || f.status(t).Mode != HelpOnReturn {
		t.Fatalf("the earlier pairing did not hold: %+v", status)
	}
	key, ok := pairWith(t, url, code)
	if !ok || f.status(t).Mode != HelpOnBrowser {
		t.Fatal("pairing again did not choose")
	}
	f.add(t, "Again.pdf")
	location := filepath.Join(f.root, "Again.pdf")
	if answer := reportTo(t, url, old, location); answer != "" {
		t.Fatalf("the earlier key was answered %q", answer)
	}
	if answer := reportTo(t, url, key, location); answer != "want" {
		t.Fatalf("the new key was answered %q", answer)
	}

	// Chosen before, and paused for want of Chrome: it resumes.
	f.browser(t, f.h.DisconnectDownloadsBrowser)
	if status := f.status(t); status.Mode != HelpOnBrowser || status.Browser != browserDisconnected {
		t.Fatalf("not paused: %+v", status)
	}
	if key, ok = pairWith(t, url, f.choosingCode(t)); !ok {
		t.Fatal("did not pair")
	}
	f.add(t, "Resumed.pdf")
	if answer := reportTo(t, url, key, filepath.Join(f.root, "Resumed.pdf")); answer != "want" {
		t.Fatalf("after resuming Ori answered %q", answer)
	}
}

// Downloads out of reach, or a reset under way, when Chrome uses the code.
func TestDownloadsChromeChoosesNothingWhenItCannotPair(t *testing.T) {
	for name, block := range map[string]func(t *testing.T, f *helpFixture) (undo func()){
		"out of reach": func(t *testing.T, f *helpFixture) func() {
			if err := os.Rename(f.root, f.root+"-away"); err != nil {
				t.Fatal(err)
			}
			return func() {
				if err := os.Rename(f.root+"-away", f.root); err != nil {
					t.Fatal(err)
				}
			}
		},
		"a reset under way": func(t *testing.T, f *helpFixture) func() {
			for f.gate.TryFence(t.Context()) != nil {
				time.Sleep(5 * time.Millisecond)
			}
			return func() {} // a status is still answered
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newHelpFixture(t)
			f.choose(t, HelpOnRequest)
			url := f.chromeURL(t)
			code := f.choosingCode(t)
			undo := block(t, f)
			_, ok := pairWith(t, url, code)
			undo()
			if ok {
				t.Fatal("paired")
			}
			if saved, err := f.h.linkedMoves.chromePairing(); err != nil || saved != nil {
				t.Fatalf("a pairing was saved: %+v, %v", saved, err)
			}
			if status := f.status(t); status.Mode != HelpOnRequest {
				t.Fatalf("the choice changed: %+v", status)
			}
		})
	}
}

// The pairing is saved and the choice cannot be: Chrome stays paired, and
// every answer names the choice that still stands.
func TestDownloadsChromeStaysPairedWhenTheChoiceIsNotSaved(t *testing.T) {
	f := newHelpFixture(t)
	f.choose(t, HelpOnRequest)
	url := f.chromeURL(t)
	code := f.choosingCode(t)
	store := f.h.linkedMoves
	dir := filepath.Dir(store.path)
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) }) // #nosec G302 -- a directory
	failed := false
	// The store asks for the time only to date a choice, just before it saves.
	store.now = func() time.Time {
		failed = true
		if err := os.Chmod(dir, 0o500); err != nil { // #nosec G302 -- a directory
			t.Error(err)
		}
		return time.Now()
	}
	key, ok := pairWith(t, url, code)
	if err := os.Chmod(dir, 0o700); err != nil { // #nosec G302 -- a directory
		t.Fatal(err)
	}
	store.now = time.Now
	if !ok || !failed {
		t.Fatalf("Chrome was not told it is paired (%v), or the choice was never tried (%v)", ok, failed)
	}
	status := f.browser(t, nil)
	if !status.Connected || !status.Reachable || status.Wants || status.Failure != "" || f.status(t).Mode != HelpOnRequest {
		t.Fatalf("after a choice that was not saved: %+v", status)
	}
	f.add(t, "Unsaved.pdf")
	if answer := reportTo(t, url, key, filepath.Join(f.root, "Unsaved.pdf")); answer != "skip" {
		t.Fatalf("Ori answered %q", answer)
	}
	f.restart(t)
	if saved, _ := f.h.linkedMoves.chromePairing(); saved == nil || saved.Key != key || f.status(t).Mode != HelpOnRequest {
		t.Fatal("the pairing did not hold, or a choice appeared")
	}
}

// Only /pair takes a field, and only this one.
func TestDownloadsChromeActionsRefuseOtherFields(t *testing.T) {
	f := newHelpFixture(t)
	for name, call := range map[string]struct {
		handler http.HandlerFunc
		body    any
	}{
		"pair, another field": {f.h.PairDownloadsBrowser, map[string]any{"mode": HelpOnBrowser}},
		"pair, one more":      {f.h.PairDownloadsBrowser, map[string]any{"choose_browser": true, "mode": HelpOnBrowser}},
		"pair, not a yes":     {f.h.PairDownloadsBrowser, map[string]any{"choose_browser": "true"}},
		"cancel":              {f.h.CancelDownloadsBrowser, map[string]any{"choose_browser": true}},
		"disconnect":          {f.h.DisconnectDownloadsBrowser, map[string]any{"choose_browser": true}},
		"folder":              {f.h.PutDownloadsExtension, map[string]any{"choose_browser": true}},
	} {
		if out, _ := proposalCall(t, f.linkedOpenFixture, call.handler, "", call.body); out.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, out.Code, out.Body.String())
		}
	}
	if status := f.browser(t, nil); status.Pairing {
		t.Fatalf("a refused request made a code: %+v", status)
	}
}
