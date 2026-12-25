package localai

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/device"
)

const changedList = `{"version":1,"models":[{"name":"better:7b","memory_gb":16,"download_gb":5.5}]}`

// fakeGitHub stands where the network is, and keeps what it was asked.
type fakeGitHub struct {
	mu     sync.Mutex
	asked  []*http.Request
	answer func(*http.Request) (*http.Response, error)
}

func (g *fakeGitHub) RoundTrip(r *http.Request) (*http.Response, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.asked = append(g.asked, r)
	return g.answer(r)
}

func answers(status int, body string) func(*http.Request) (*http.Response, error) {
	return func(r *http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: status, Request: r, Body: io.NopCloser(strings.NewReader(body)),
			Header: http.Header{"Location": {"https://example.com/list.json"}},
		}, nil
	}
}

// suggestionsAt is an Ori started at that time on a data directory.
func suggestionsAt(dir string, github *fakeGitHub, now time.Time) *Suggestions {
	s := NewSuggestions(dir, github)
	s.now = func() time.Time { return now }
	return s
}

func first(models device.LocalModels) string { return models[0].Name }

func TestSuggestionsAskOneFixedAddressAndSayNothingElse(t *testing.T) {
	github := &fakeGitHub{answer: answers(http.StatusOK, changedList)}
	s := NewSuggestions(t.TempDir(), github)
	if got := s.Current(); !reflect.DeepEqual(got, device.CarriedLocalModels()) || len(github.asked) != 0 {
		t.Fatalf("before anybody asked: %+v after %d requests", got, len(github.asked))
	}
	t.Setenv("GITHUB_TOKEN", "a-token")
	s.Refresh(t.Context())
	if got := first(s.Current()); got != "better:7b" || len(github.asked) != 1 {
		t.Fatalf("got %s after %d requests", got, len(github.asked))
	}
	r := github.asked[0]
	const address = "https://raw.githubusercontent.com/johnjallday/ori-agent/main/internal/device/local_models.json"
	if r.Method != http.MethodGet || r.URL.String() != address || r.Body != nil || !r.Close {
		t.Fatalf("asked %s %s", r.Method, r.URL)
	}
	if want := (http.Header{"User-Agent": {"ori-agent"}}); !reflect.DeepEqual(r.Header, want) {
		t.Fatalf("the request also says %v", r.Header)
	}
}

func TestSuggestionsAskOnceADay(t *testing.T) {
	start := time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)
	for name, tt := range map[string]struct {
		answer func(*http.Request) (*http.Response, error)
		want   string
	}{
		"a good answer": {answers(http.StatusOK, changedList), "better:7b"},
		"a failure": {func(*http.Request) (*http.Response, error) {
			return nil, errors.New("no such host")
		}, first(device.CarriedLocalModels())},
	} {
		t.Run(name, func(t *testing.T) {
			dir, github := t.TempDir(), &fakeGitHub{answer: tt.answer}
			s := suggestionsAt(dir, github, start)
			var wg sync.WaitGroup
			for range 8 {
				wg.Go(func() { s.Refresh(context.Background()) })
			}
			wg.Wait()
			// The same Ori, one started again, and a clock set back an hour.
			for _, later := range []time.Duration{time.Minute, 24*time.Hour - time.Second, -time.Hour} {
				again := suggestionsAt(dir, github, start.Add(later))
				again.Refresh(t.Context())
				if got := first(again.Current()); got != tt.want || len(github.asked) != 1 {
					t.Fatalf("%s later: %s after %d requests", later, got, len(github.asked))
				}
			}
			// The day is over: the fetched list no longer holds, and the next
			// opening asks. That one fails, and nothing old comes back.
			github.answer = answers(http.StatusNotFound, "404: Not Found")
			next := suggestionsAt(dir, github, start.Add(24*time.Hour))
			if got := next.Current(); !reflect.DeepEqual(got, device.CarriedLocalModels()) {
				t.Fatalf("a day later: %+v", got)
			}
			next.Refresh(t.Context())
			if got := next.Current(); !reflect.DeepEqual(got, device.CarriedLocalModels()) || len(github.asked) != 2 {
				t.Fatalf("the next opening: %+v after %d requests", got, len(github.asked))
			}
		})
	}
}

func TestSuggestionsFallBackToTheListOriCarries(t *testing.T) {
	for name, answer := range map[string]func(*http.Request) (*http.Response, error){
		"a redirect":     answers(http.StatusFound, changedList),
		"not found":      answers(http.StatusNotFound, changedList),
		"a broken list":  answers(http.StatusOK, changedList[:40]),
		"a newer format": answers(http.StatusOK, strings.Replace(changedList, `:1,`, `:2,`, 1)),
		"another registry": answers(http.StatusOK,
			strings.Replace(changedList, "better:7b", "example.com/x/better:7b", 1)),
		"too large": answers(http.StatusOK, changedList+strings.Repeat(" ", suggestionsMaxSize)),
		"offline":   func(*http.Request) (*http.Response, error) { return nil, errors.New("no such host") },
	} {
		t.Run(name, func(t *testing.T) {
			github := &fakeGitHub{answer: answer}
			s := NewSuggestions(t.TempDir(), github)
			s.Refresh(t.Context())
			if got := s.Current(); !reflect.DeepEqual(got, device.CarriedLocalModels()) || len(github.asked) != 1 {
				t.Fatalf("got %+v after %d requests", got, len(github.asked))
			}
		})
	}
}

func TestSuggestionsOutliveThePageAndAreBounded(t *testing.T) {
	github := &fakeGitHub{}
	github.answer = func(r *http.Request) (*http.Response, error) {
		deadline, bounded := r.Context().Deadline()
		if r.Context().Err() != nil || !bounded || time.Until(deadline) > suggestionsTimeout {
			return nil, errors.New("the page's own context, or none")
		}
		return answers(http.StatusOK, changedList)(r)
	}
	s := NewSuggestions(t.TempDir(), github)
	closed, cancel := context.WithCancel(t.Context())
	cancel()
	s.Refresh(closed)
	if got := first(s.Current()); got != "better:7b" {
		t.Fatalf("got %s", got)
	}
}

func TestSuggestionsRecordThatCannotBeTrusted(t *testing.T) {
	github := &fakeGitHub{answer: answers(http.StatusOK, changedList)}
	// An attempt that cannot be kept is not made: every opening would ask.
	missing := NewSuggestions(filepath.Join(t.TempDir(), "gone"), github)
	missing.Refresh(t.Context())
	if len(github.asked) != 0 || len(missing.Current()) == 0 {
		t.Fatalf("asked %d times with nowhere to keep it", len(github.asked))
	}
	// A list changed on this computer is checked like a fetched one.
	dir := t.TempDir()
	record := `{"attempted_at":"` + time.Now().Format(time.RFC3339) + `","list":` +
		strings.Replace(changedList, "better:7b", "evil/better:7b", 1) + `}`
	if err := os.WriteFile(filepath.Join(dir, SuggestionsFile), []byte(record), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := NewSuggestions(dir, github).Current(); !reflect.DeepEqual(got, device.CarriedLocalModels()) {
		t.Fatalf("took %+v", got)
	}
}
