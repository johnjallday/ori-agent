package dailybrief

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
)

type fakeContactsSource struct {
	rows  []BriefContact
	asked []string
	// hangs makes the source take no notice of its limit.
	hangs time.Duration
}

func (f *fakeContactsSource) BriefContacts(_ context.Context, userID, localDate string) []BriefContact {
	f.asked = append(f.asked, userID+" "+localDate)
	time.Sleep(f.hangs)
	return f.rows
}

type recordingChat struct {
	fakeChatCompleter
	saw string
}

func (r *recordingChat) Chat(ctx context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
	seen, _ := json.Marshal(req)
	r.saw += string(seen)
	return r.fakeChatCompleter.Chat(ctx, req)
}

func contentOf(t *testing.T, result GenerationResult) BriefContent {
	t.Helper()
	var content BriefContent
	if err := json.Unmarshal([]byte(result.ContentJSON), &content); err != nil {
		t.Fatal(err)
	}
	return content
}

// Every way a brief can come about has the same rows, the model is told of none
// of them, and nothing the model writes under that name is kept.
func TestSynthesizer_ContactsAreTheHostsOnEveryPath(t *testing.T) {
	now := time.Date(2026, 3, 10, 12, 0, 0, 0, time.UTC)
	snap := sampleSnapshot(now)
	withBackup := snap
	withBackup.BackupIncomplete = true
	rows := []BriefContact{{Key: "row-key-1", Kind: ContactBirthday, Day: "2026-03-14"}, {Key: "row-key-2", Kind: ContactQuiet}}
	answer := func(contacts string) *recordingChat {
		return &recordingChat{fakeChatCompleter: fakeChatCompleter{response: &llm.ChatResponse{Content: `{"opening_summary":"Hello."` + contacts + `}`}}}
	}
	for name, c := range map[string]struct {
		snap    Snapshot
		chat    *recordingChat
		opening string
	}{
		"no model":        {snap: snap},
		"backups":         {snap: withBackup, chat: answer("")},
		"model error":     {snap: snap, chat: &recordingChat{fakeChatCompleter: fakeChatCompleter{err: errors.New("down")}}},
		"model":           {snap: snap, chat: answer(""), opening: "Hello."},
		"model adds rows": {snap: snap, chat: answer(`,"contacts":[{"key":"made-up","kind":"birthday","day":"2026-03-10"}]`), opening: "Hello."},
		"another shape":   {snap: snap, chat: answer(`,"contacts":"Mina has a birthday"`), opening: "Hello."},
	} {
		t.Run(name, func(t *testing.T) {
			generate := func(source ContactsSource) BriefContent {
				s := &Synthesizer{Resolver: resolverFor(c.snap, nil, nil), Contacts: source}
				if c.chat != nil {
					s.Chat = c.chat
				}
				result, err := s.Generate(t.Context(), GenerationRequest{UserID: "robin", LocalDate: "2026-03-10"}, Config{})
				if err != nil {
					t.Fatal(err)
				}
				return contentOf(t, result)
			}
			source := &fakeContactsSource{rows: rows}
			got := generate(source)
			if !reflect.DeepEqual(got.Contacts, rows) || !reflect.DeepEqual(source.asked, []string{"robin 2026-03-10"}) {
				t.Fatalf("%+v, asked %v", got.Contacts, source.asked)
			}
			if c.opening != "" && got.OpeningSummary != c.opening {
				t.Fatalf("opening %q", got.OpeningSummary)
			}
			// Without rows it is otherwise the same brief, with no gap.
			for _, none := range []ContactsSource{nil, &fakeContactsSource{}} {
				without := generate(none)
				if len(without.Contacts) != 0 {
					t.Fatalf("%+v", without.Contacts)
				}
				without.Contacts = rows
				if !reflect.DeepEqual(without, got) {
					t.Fatalf("the section changed the rest:\n%+v\n%+v", without, got)
				}
			}
			if c.chat != nil {
				for _, never := range []string{"row-key", "2026-03-14", "birthday"} {
					if strings.Contains(c.chat.saw, never) {
						t.Errorf("the model saw %q", never)
					}
				}
			}
		})
	}
}

type slowChat struct {
	fakeChatCompleter
	takes time.Duration
}

func (c *slowChat) Chat(ctx context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
	time.Sleep(c.takes)
	return c.fakeChatCompleter.Chat(ctx, req)
}

// Rows found in time are in the brief, however long its model then takes. More
// than once, for a choice between two things that are ready is made at random.
func TestSynthesizer_ContactsWaitForASlowModel(t *testing.T) {
	for range 30 {
		synctest.Test(t, func(t *testing.T) {
			s := &Synthesizer{
				Resolver: resolverFor(sampleSnapshot(time.Now()), nil, nil),
				Chat:     &slowChat{fakeChatCompleter{response: &llm.ChatResponse{Content: `{"opening_summary":"Hello."}`}}, time.Minute},
				Contacts: &fakeContactsSource{rows: []BriefContact{{Key: "k", Kind: ContactQuiet}}, hangs: time.Second},
			}
			result, err := s.Generate(t.Context(), GenerationRequest{}, Config{})
			if err != nil {
				t.Fatal(err)
			}
			if content := contentOf(t, result); len(content.Contacts) != 1 || content.OpeningSummary != "Hello." {
				t.Fatalf("%+v", content)
			}
		})
	}
}

func TestSynthesizer_ContactsHoldUpTheBriefNoLongerThanTheirLimit(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := &Synthesizer{
			Resolver: resolverFor(sampleSnapshot(time.Now()), nil, nil),
			Contacts: &fakeContactsSource{rows: []BriefContact{{Key: "k", Kind: ContactQuiet}}, hangs: time.Hour},
		}
		started := time.Now()
		result, err := s.Generate(t.Context(), GenerationRequest{}, Config{})
		if err != nil || result.Status != GenerationSucceeded {
			t.Fatalf("%v %v", result.Status, err)
		}
		if waited := time.Since(started); waited > contactsLimit+contactsGrace {
			t.Fatalf("the brief waited %s", waited)
		}
		if content := contentOf(t, result); len(content.Contacts) != 0 || len(content.DataGaps) != 0 || len(content.NeedsAttention) != 1 {
			t.Fatalf("%+v", content)
		}
		time.Sleep(time.Hour) // let the source end inside the bubble
	})
}
