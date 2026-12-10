package folderagent

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/foldermap"
	"github.com/johnjallday/ori-agent/internal/llm"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

// A finished report offers a look only where the look has a job, named for it
// (look-further-with-a-job); first match wins.
func TestLookOffer_EachCaseNamesItsJob(t *testing.T) {
	finished := &TurnReceipt{Status: TurnFinished}
	words := &folderlook.Sections{WhatItIs: "A folder of songs."}
	cases := []struct {
		name  string
		rec   Record
		want  string
		label string
		line  string
	}{{
		name:  "a failed look",
		rec:   Record{State: StateFailed, Failure: "Ori could not list this folder."},
		want:  LookRetry,
		label: "Try again",
	}, {
		name: "the lead asked, with folders left unopened",
		rec: Record{State: StateReported, Turn: finished, Sections: &folderlook.Sections{WhatItIs: "Songs.", Question: "Which is current?"},
			Facts: foldermap.Facts{Unopened: []string{"a", "b"}}},
		want: LookQuestion,
	}, {
		name:  "no model, and the walk ran out too",
		rec:   Record{State: StateReported, Turn: &TurnReceipt{Status: TurnSkipped, Reason: SkipNoModel}, Facts: foldermap.Facts{Unopened: []string{"a", "b"}}},
		want:  LookAskLead,
		label: "Ask Studio Manager to look",
		line:  "Studio Manager has not looked at this folder itself yet.",
	}, {
		name:  "interrupted",
		rec:   Record{State: StateKept, Turn: &TurnReceipt{Status: TurnSkipped, Reason: SkipInterrupted}},
		want:  LookAskLead,
		label: "Ask Studio Manager to look",
		line:  "Studio Manager has not looked at this folder itself yet.",
	}, {
		name:  "out of time before its sentence",
		rec:   Record{State: StateReported, Turn: &TurnReceipt{Status: TurnFinished, Reason: folderlook.ReasonTimeLimit}},
		want:  LookAskLead,
		label: "Ask Studio Manager to look",
		line:  "Studio Manager ran out of time before it finished this report.",
	}, {
		name:  "at its limit before its sentence",
		rec:   Record{State: StateSetUp, Turn: &TurnReceipt{Status: TurnFinished, Reason: folderlook.ReasonStepLimit}, Sections: &folderlook.Sections{Goal: "Finish the album."}},
		want:  LookAskLead,
		label: "Ask Studio Manager to look",
		line:  "Studio Manager reached its limit for one look before it finished this report.",
	}, {
		name: "out of time, but its sentence is there",
		rec:  Record{State: StateReported, Turn: &TurnReceipt{Status: TurnFinished, Reason: folderlook.ReasonTimeLimit}, Sections: words},
	}, {
		name:  "carried over from another look",
		rec:   Record{State: StateReported, CarriedOver: true, Turn: finished, Sections: words},
		want:  LookAskLead,
		label: "Ask Studio Manager to look",
		line:  "This report was carried over from another look.",
	}, {
		name:  "three folders left, all named",
		rec:   Record{State: StateReported, Turn: finished, Sections: words, Facts: foldermap.Facts{Unopened: []string{"ori-rc", "Filed", "Old/Klim"}}},
		want:  LookFolders,
		label: "Look in these 3 folders",
		line:  "Not opened yet: ori-rc, Filed, Klim.",
	}, {
		name:  "one folder left",
		rec:   Record{State: StateReported, Turn: finished, Sections: words, Facts: foldermap.Facts{Unopened: []string{"Filed"}}},
		want:  LookFolders,
		label: "Look in 1 more folder",
		line:  "Not opened yet: Filed.",
	}, {
		name: "more folders left than the report names",
		rec: Record{State: StateReported, Turn: finished, Sections: words,
			Facts: foldermap.Facts{Unopened: []string{"a", "b", "c", "d", "e", "f", "g"}}},
		want:  LookFolders,
		label: "Look in 7 more folders",
		line:  "7 more folders are not opened yet.",
	}, {
		name:  "two folders that share a name",
		rec:   Record{State: StateReported, Turn: finished, Sections: words, Facts: foldermap.Facts{Unopened: []string{"Music/Old", "Photos/Old"}}},
		want:  LookFolders,
		label: "Look in 2 more folders",
		line:  "2 more folders are not opened yet.",
	}, {
		// A large folder is never opened by a look: it is no job for one.
		name: "only a large folder left",
		rec:  Record{State: StateReported, Turn: finished, Sections: words, Facts: foldermap.Facts{Large: []string{"Photos"}}},
	}, {
		name: "everything opened, the lead looked, no question",
		rec:  Record{State: StateSetUp, Turn: finished, Sections: words, Setup: &Setup{Status: personalassistant.FolderSetupDone}},
	}, {
		// A record from before turn receipts says nothing about the lead.
		name: "an old record with no turn receipt",
		rec:  Record{State: StateReported},
	}}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tc.rec.AgentName = "Studio Manager"
			got := lookOffer(&tc.rec)
			if tc.want == "" {
				if got != nil {
					t.Fatalf("offer = %+v, want none", got)
				}
				return
			}
			if got == nil || got.Case != tc.want || got.Label != tc.label || got.Line != tc.line {
				t.Fatalf("offer = %+v, want %s %q %q", got, tc.want, tc.label, tc.line)
			}
		})
	}
}

// The view carries the offer, the look_further action exactly with it, the
// unopened folders apart from the large ones, and the look's own time.
func TestLookOffer_ViewDrawsNoLookWhereThereIsNoJob(t *testing.T) {
	h := newHarness(t, demo(t))
	withTurns(h, &scriptedTurns{responses: []*llm.ChatResponse{{Content: "What it is: A folder of songs."}}})
	view := h.start(t, "")
	stamp := time.Date(2026, 12, 6, 14, 5, 0, 0, time.UTC)
	_, err := h.svc.deps.Store.Update(view.WorkspaceID, func(r *Record) error {
		r.Map.Updated = stamp
		r.Facts.Unopened, r.Facts.Large = nil, nil
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	report, _ := h.svc.View(context.Background(), "u1", view.WorkspaceID)
	if report.WhatItIs == "" || report.Look != nil || strings.Contains(strings.Join(report.Actions, ","), ActionLookFurther) {
		t.Fatalf("what %q look %+v actions %v", report.WhatItIs, report.Look, report.Actions)
	}
	if !report.LookedAt.Equal(stamp) {
		t.Fatalf("looked at %v, want the walk's stamp %v", report.LookedAt, stamp)
	}
	// Keep moves the record's updated_at, never the look's time.
	kept, err := h.svc.Keep(context.Background(), "u1", view.WorkspaceID)
	if err != nil || !kept.LookedAt.Equal(stamp) || kept.Look != nil {
		t.Fatalf("kept: %v looked %v look %+v", err, kept.LookedAt, kept.Look)
	}
	// A large folder is named apart; it is not counted for a look.
	_, _ = h.svc.deps.Store.Update(view.WorkspaceID, func(r *Record) error {
		r.Facts.Unopened, r.Facts.Large = []string{"Albums/Old"}, []string{"Stems"}
		return nil
	})
	more, _ := h.svc.View(context.Background(), "u1", view.WorkspaceID)
	if strings.Join(more.NextFolders, ",") != "Old" || strings.Join(more.LargeFolders, ",") != "Stems" {
		t.Fatalf("next %v large %v", more.NextFolders, more.LargeFolders)
	}
	if more.Look == nil || more.Look.Label != "Look in 1 more folder" || more.Look.Folders != 1 || strings.Join(more.Actions, ",") != "set_up,look_further" {
		t.Fatalf("look %+v actions %v", more.Look, more.Actions)
	}
}

// An older report's planned agents are refreshed by a look, so the refusal
// names the look's button when the card has one, and none when it has none.
func TestOlderReportSentence_NamesOnlyAButtonTheCardHas(t *testing.T) {
	noModel := &Record{State: StateReported, AgentName: "Studio Manager", Turn: &TurnReceipt{Status: TurnSkipped, Reason: SkipNoModel}}
	if got := olderReportSentence(noModel); got != "Press “Ask Studio Manager to look” to refresh this older report before editing its planned agents." {
		t.Fatalf("with a button: %q", got)
	}
	looked := &Record{State: StateReported, AgentName: "Studio Manager", Turn: &TurnReceipt{Status: TurnFinished},
		Sections: &folderlook.Sections{WhatItIs: "Songs."}}
	if got := olderReportSentence(looked); got != "This older report's planned agents cannot be edited." {
		t.Fatalf("without a button: %q", got)
	}
}

// The carried-over plan's sentence names the look's button, and only when
// the card shows it.
func TestCarriedOverDefaultReason_NamesOnlyAButtonTheCardHas(t *testing.T) {
	rec := Record{State: StateReported, AgentName: "Studio Manager", CarriedOver: true, Turn: &TurnReceipt{Status: TurnFinished},
		Sections: &folderlook.Sections{WhatItIs: "Songs."}, Map: &foldermap.Map{Version: foldermap.MapVersion}}
	if got := BuildPlan(rec, nil).DefaultReason; got != "This is Ori's default plan. Ask Studio Manager to look, and it makes its own." {
		t.Fatalf("carried: %q", got)
	}
	rec.Sections = &folderlook.Sections{WhatItIs: "Songs.", Question: "Which album is current?"}
	if got := BuildPlan(rec, nil).DefaultReason; got != "This is Ori's default plan." {
		t.Fatalf("carried with a question: %q", got)
	}
}
