package projectlibrary

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func tagAskFixture(t *testing.T) (*runFixture, TagAsk) {
	t.Helper()
	s, scope := seedRoundLibrary(t, []roundSong{{"first", "Mix/first", 1}, {"second", "Mix/second", 2},
		{"tagged", "Mix/tagged", 3}, {"outside", "Elsewhere/outside", 4}})
	file := s.workspaces.(*workspace.FileStore)
	bindTestManager(t, file, scope.HomeID, []workspace.AssistantProgramRoleSpec{managerRole}, []workspace.AssistantRoleBinding{managerBinding})
	s.WithProviderEvidence(func(Scope, *workspace.Workspace) bool { return true })
	if _, err := s.CommitBulkFields(scope, storeEntries(t, s, scope, "tagged"), addTags("Pop"), "seed-pop", "local"); err != nil {
		t.Fatal(err)
	}
	f := &runFixture{file: file, library: s, scope: scope, chat: &scriptedChat{}}
	f.runner = f.newRunner(s)
	f.runner.host.TagField = func(*workspace.Workspace) (WordsField, bool) {
		return WordsField{ID: "tags", Kind: "tags", TagKinds: musicKinds()}, true
	}
	ask := TagAsk{Lead: "Manager", TimeZone: "UTC"}
	for _, row := range roundByKind(t, s, scope).Batch.Rows {
		ask.Rows = append(ask.Rows, TagAskRow{row.ID, row.EntryRevision, row.FieldsRevision})
	}
	return f, ask
}

func tagPicks() llm.ToolCall {
	return toolCall("picks", tagSuggestTool, map[string]any{"songs": []map[string]any{
		{"id": "first", "tags": []string{"#POP", "pop", "not on list", "ROCK"}},
		{"id": "second", "tags": []string{"beat", "pop", "cover", "hiphop", "r&b", "house", "jazz", "electronic", "rock"}},
		{"id": "second", "tags": []string{"sketch"}}, {"id": "outside", "tags": []string{"pop"}},
	}})
}

func TestAskTagsOnlyReturnsBatchWordsWithoutChangingSongs(t *testing.T) {
	f, ask := tagAskFixture(t)
	before := f.doc(t)
	f.runner.host.Rules = func(string) ([]string, error) { return []string{"Prefer mood over genre."}, nil }
	f.chat.steps = append(f.chat.steps, callTools(toolCall("read", "home_library_search", nil),
		toolCall("write", "workspace_note_write", nil), tagPicks()))
	out, err := f.runner.AskTags(t.Context(), f.scope, ask)
	if err != nil || len(out.Suggestions) != 2 || !slices.Equal(out.Suggestions["first"], []string{"Pop", "rock"}) ||
		!slices.Equal(out.Suggestions["second"], []string{"beat", "Pop", "cover", "hiphop", "r&b", "house", "jazz", "electronic"}) {
		t.Fatalf("answer = %+v, %v", out, err)
	}
	if f.chat.calls() != 1 {
		t.Fatal("expected exactly one model call")
	}
	req := f.chat.requests[0]
	if req.MaxTokens != managerRunMaxTokens || len(req.Tools) != 1 || req.Tools[0].Name != tagSuggestTool ||
		!strings.Contains(req.SystemPrompt, "Prefer mood over genre.") || strings.Contains(req.SystemPrompt, "Mix") {
		t.Fatalf("unexpected tool set, rules or instructions: %+v", req)
	}
	user := req.Messages[0].Content
	for _, want := range []string{"<<<TAG-BATCH-", `"name":"first"`, `"folder":"Mix"`, `"last_saved"`, `"mood"`, `"counts_in_folder":[{"value":"Pop","count":1}]`} {
		if !strings.Contains(user, want) {
			t.Errorf("missing %s in %s", want, user)
		}
	}
	if strings.Index(user, "counts_in_folder") > strings.Index(user, "counts_in_base") || !strings.Contains(req.SystemPrompt, "Project details are off") {
		t.Error("missing the folder-first guidance for a round without project details")
	}
	for _, forbidden := range []string{"outside", "tagged", "/Music", "tempo_bpm"} {
		if strings.Contains(user, forbidden) {
			t.Errorf("unexpected %s in reference", forbidden)
		}
	}
	after := f.doc(t)
	if !reflect.DeepEqual(before.Entries, after.Entries) || after.TagList != nil || len(after.Proposals) != 0 ||
		!after.valid(f.scope) || len(after.ProposalRuns) != 1 || after.songsToTag("tags") != 3 || f.library.lastAsked(after) != nil {
		t.Fatal("a suggestion changed the library beyond its receipt")
	}
	if run := after.ProposalRuns[0]; !tagRun(run) || run.Status != runFinished || run.Reason != "" || run.Tokens != 100 ||
		run.Model != "test-model" || run.Rules != 1 || run.Proposals != 0 {
		t.Fatalf("receipt = %+v", run)
	}
	page, err := f.library.Query(f.scope, Search{TagsField: "tags"})
	if err != nil || len(page.Tags) > 0 || page.TagList != nil {
		t.Fatalf("agent query: %+v %v", page, err)
	}
	for _, row := range page.Rows {
		if len(row.Tags) != 0 {
			t.Fatal("an agent got a song's tags")
		}
	}
}

func TestAskTagsRechecksSongsListAndAuthority(t *testing.T) {
	for _, change := range []string{"remove word and tag elsewhere", "unbind", "no kinds", "change revision", "fill without revision", "removed"} {
		t.Run(change, func(t *testing.T) {
			f, ask := tagAskFixture(t)
			if change == "no kinds" {
				f.runner.host.TagField = func(*workspace.Workspace) (WordsField, bool) { return WordsField{ID: "tags", Kind: "tags"}, true }
			}
			f.chat.steps = append(f.chat.steps, func(ctx context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
				switch change {
				case "remove word and tag elsewhere":
					setTagList(t, f.library, f.scope, &TagList{Revision: 1, Removed: []string{"rock"}})
					if _, err := f.library.CommitBulkFields(f.scope, storeEntries(t, f.library, f.scope, "second"), addTags("pop"), "elsewhere", "local"); err != nil {
						t.Fatal(err)
					}
				case "unbind":
					bindTestManager(t, f.file, f.scope.HomeID, nil, nil)
				case "change revision", "fill without revision", "removed":
					_, _, err := f.library.mutate(f.scope, f.doc(t).Revision, operation{key: "changed", action: "seed", digest: "test"}, func(doc *Document) (string, error) {
						switch change {
						case "removed":
							doc.Entries = doc.Entries[1:]
						case "fill without revision":
							o := &sessionEntry(*doc, "first").Observations[0]
							o.Facts = tagFacts(*o, "new")
						default:
							sessionEntry(*doc, "first").Revision++
						}
						return "changed", nil
					})
					if err != nil {
						t.Fatal(err)
					}
				}
				return callTools(tagPicks())(ctx, req)
			})
			out, err := f.runner.AskTags(t.Context(), f.scope, ask)
			if err != nil {
				t.Fatal(err)
			}
			got := out.Suggestions
			switch change {
			case "unbind":
				if len(got) != 0 {
					t.Fatalf("unbound lead: %v", got)
				}
			case "change revision", "fill without revision", "removed":
				if len(got) != 1 || len(got["second"]) != MaxTags {
					t.Fatalf("changed song: %v", got)
				}
			default:
				if !slices.Equal(got["first"], []string{"Pop"}) || (change == "no kinds") != slices.Equal(got["second"], []string{"Pop"}) {
					t.Fatalf("picks: %v", got)
				}
			}
		})
	}
}

func TestAskTagsRefusalsAndLimits(t *testing.T) {
	for _, why := range []string{"no_model", "no_manager", "stale", "token_limit", "model_error", "time_limit", "empty", "busy"} {
		t.Run(why, func(t *testing.T) {
			f, ask := tagAskFixture(t)
			var want error
			switch why {
			case "no_model":
				f.runner.host.Model, want = nil, ErrNoManagerModel
			case "no_manager":
				bindTestManager(t, f.file, f.scope.HomeID, nil, nil)
				want = ErrNoManager
			case "stale":
				ask.Rows[0].ID, want = "outside", ErrConflict
			case "token_limit":
				f.runner.host.TokenBudget = func() int { return 10 }
				f.chat.steps = append(f.chat.steps, callTools(tagPicks()))
			case "model_error":
				f.chat.steps = append(f.chat.steps, func(context.Context, llm.ChatRequest) (*llm.ChatResponse, error) { return nil, errors.New("offline") })
			case "time_limit":
				f.runner.timeout = time.Nanosecond
			case "busy":
				f.chat.steps = append(f.chat.steps, func(ctx context.Context, _ llm.ChatRequest) (*llm.ChatResponse, error) {
					if _, err := f.runner.AskTags(ctx, f.scope, ask); !errors.Is(err, ErrReadBusy) {
						t.Fatalf("concurrent ask: %v", err)
					}
					run, claimed, err := f.library.claimProposalRun(f.scope, ProposalRun{ScanID: "scan-music", Status: runStarted, StartedAt: time.Now()})
					if err != nil || claimed || run.Status != runSkipped {
						t.Fatalf("scan overlapped: %+v %v", run, err)
					}
					return &llm.ChatResponse{}, nil
				})
			}
			out, err := f.runner.AskTags(t.Context(), f.scope, ask)
			if !errors.Is(err, want) || len(out.Suggestions) > 0 {
				t.Fatalf("answer: %+v %v", out, err)
			}
			runs := f.doc(t).ProposalRuns
			if want != nil && f.chat.calls() > 0 || (why == "no_model" || why == "no_manager") && len(runs) != 0 {
				t.Fatal("refusal started a turn")
			}
			if strings.HasSuffix(why, "limit") || why == "model_error" {
				if len(runs) != 1 || runs[0].Reason != why {
					t.Fatalf("receipts: %+v", runs)
				}
			}
			if raw, _ := json.Marshal(runs); strings.Contains(string(raw), "offline") {
				t.Fatal("provider text on receipt")
			}
		})
	}
}
