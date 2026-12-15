package workspaceapp

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"testing"
)

func guided(t *testing.T, h *Handler, c *command, mode, goal string, status int) guideReply {
	t.Helper()
	c.Action = "guide"
	if mode == "activate" {
		c.Action = mode
	}
	c.Mode = mode
	c.Goal = goal
	body, _ := json.Marshal(c)
	r := httptest.NewRequest("POST", "http://localhost:8931/api/workspace-app", bytes.NewReader(body))
	r.RemoteAddr = "127.0.0.1:3210"
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	r.Header.Set("Origin", "http://localhost:8931")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != status {
		t.Fatalf("%s: %d %s", mode, w.Code, w.Body.String())
	}
	var out guideReply
	if status == 200 {
		if bytes.Contains(w.Body.Bytes(), []byte("private-marker")) || json.Unmarshal(w.Body.Bytes(), &out) != nil {
			t.Fatal("unexpected response")
		}
		c.Draft, c.ID, c.Revision, c.Review, c.Proposal = out.Draft, out.ID, out.Revision, out.Review, out.Proposal
	}
	return out
}
func TestGuidedDesignHasOneReviewedVersionAndNoRecordProjection(t *testing.T) {
	h, c := fixture(t)
	first := guided(t, h, &c, "begin", "Track borrowed books with due dates.", 200)
	if first.Focus != "direction" || first.Preview == nil || first.Review != "" || first.Proposal != nil {
		t.Fatal("expected an illustrative preview, not an activatable design", first)
	}
	stale := c
	preview := guided(t, h, &c, "answer", "Both. I lend mine too.", 200)
	if preview.Proposal.Collection != "Books" || len(preview.Proposal.Fields) != 4 {
		t.Fatal(preview)
	}
	guided(t, h, &stale, "answer", "only borrow", 409)
	old := c
	guided(t, h, &c, "revise", "Add a field for author", 200)
	guided(t, h, &old, "activate", "", 409)
	guided(t, h, &c, "revise", "scan covers", 422)
	if out := guided(t, h, &c, "resume", "", 200); len(out.Proposal.Fields) != 5 {
		t.Fatal(out)
	}
	reviewed := c
	guided(t, h, &c, "activate", "", 200)
	if !guided(t, h, &reviewed, "status", "", 200).Applied {
		t.Fatal("lost reply not recovered")
	}
	c.Action = "save"
	c.Values = map[string]string{"Name": "private-marker", "Due date": "2030-06-16", "Returned": "false", "Lent out": "true", "Author": ""}
	c.Revision = call(t, h, c, 200).Revision
	guided(t, h, &c, "status", "", 200)
	guided(t, h, &c, "begin", "Add a dashboard and return form", 200)
	old = c
	guided(t, h, &c, "cancel", "", 200)
	guided(t, h, &old, "activate", "", 409)
	c.Action = "open"
	if got := call(t, h, c, 200); len(got.Records) != 1 || got.Active.Dashboard {
		t.Fatal("cancel affected active design")
	}
}
func TestGuidedChangesPreserveFieldsAndReportOnlyReviewedChanges(t *testing.T) {
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Track borrowed books with due dates. I only borrow.", 200)
	guided(t, h, &c, "revise", "Add field author", 200)
	preview := guided(t, h, &c, "revise", "Remove field author", 200)
	if len(preview.Proposal.Fields) != 3 {
		t.Fatal("optional field retained")
	}
	guided(t, h, &c, "activate", "", 200)
	guided(t, h, &c, "status", "", 200)
	guided(t, h, &c, "begin", "Remove field name", 422)
	review := guided(t, h, &c, "begin", "Add a return form and calculate days remaining", 200)
	if len(review.Changes) != 2 || review.Example == "" || review.Proposal.Form != "Returned" {
		t.Fatal(review)
	}
	noCalc := guided(t, h, &c, "revise", "Remove calculation", 200)
	if noCalc.Proposal.Program != nil || len(noCalc.Changes) != 1 || noCalc.Proposal.Form == "" {
		t.Fatal(noCalc)
	}
	guided(t, h, &c, "revise", "Calculate 999 days early", 422)
	guided(t, h, &c, "revise", "Send records to another workspace", 422)
	if saved := guided(t, h, &c, "resume", "", 200); saved.Proposal.Program != nil || saved.Proposal.Form == "" {
		t.Fatal("lost reviewed form")
	}
}
func TestGuidedDesignAnswersChangeWhatShips(t *testing.T) {
	for _, example := range []struct {
		goal, answer string
		fields       int
	}{{"Track borrowed books with due dates", "I only borrow", 3}, {"Track borrowed books with due dates", "Just build it", 3}, {"Track borrowed books with due dates, I also lend", "", 4}, {"Track borrowed books with due dates and a dashboard", "", 3}} {
		h, c := fixture(t)
		result := guided(t, h, &c, "begin", example.goal, 200)
		if example.answer != "" {
			result = guided(t, h, &c, "answer", example.answer, 200)
		}
		if result.Proposal == nil || len(result.Proposal.Fields) != example.fields {
			t.Fatal(result)
		}
	}
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Review credit card statements", 200)
	if !guided(t, h, &c, "answer", "Manual only", 200).Proposal.ManualOnly {
		t.Fatal("choice ignored")
	}
	guided(t, h, &c, "activate", "", 200)
	c.Action = "explore"
	c.Issuer = issuers[0]
	call(t, h, c, 422)
}
