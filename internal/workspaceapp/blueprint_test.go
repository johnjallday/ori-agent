package workspaceapp

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"
	"time"
)

func TestWorkspaceAppBlueprintRoundTrip(t *testing.T) {
	h, c := fixture(t)
	ctx := context.Background()
	s := statementState(t)
	connect(t, &s, 0)
	refresh(t, &s, 0)
	step(t, &s, 0, "source", "automatic")
	s.Preferences = map[string]string{"CloudMusic": "marker-secret"}
	s.Routine = &Routine{Mode: "automatic", Monthly: true, Zone: "America/Chicago", Next: time.Now()}
	s.log(time.Now(), "marker-run")
	n, e := h.store(ctx, "local", c, &s, false)
	if e != nil {
		t.Fatal(e)
	}
	c.Revision = n
	c.Action = "package"
	data, e := s.pack(ctx, true)
	if e != nil {
		t.Fatal(e)
	}
	for _, value := range []string{"marker", "CloudMusic", "Pine", "a1", "automatic", "2030-", "America", s.Records[0].ID, "pine.invalid"} {
		if bytes.Contains(data, []byte(value)) {
			t.Fatal("leak", value)
		}
	}
	c.Action = "unpack"
	c.Workspace = "two"
	c.Revision = 0
	c.Package = string(data)
	pending := call(t, h, c, 200)
	c.Action = "open"
	if out := call(t, h, c, 200); out.Active != nil || out.Revision != 0 {
		t.Fatal("import activated")
	}
	c.Action = "apply"
	c.Proposal, c.Review = pending.Proposal, pending.Review
	out := call(t, h, c, 200)
	if len(out.Sources) != 0 || len(out.Records) != 0 || out.Routine != nil || out.ToolMode != "off" || out.Active.Requires.Frequency != "monthly" || len(out.Active.Requires.Columns) != 7 {
		t.Fatal("inherited trust or lost requirements")
	}
	connect(t, &out.State, 0)
	refresh(t, &out.State, 0)
	if len(out.Records) != 1 {
		t.Fatal("fresh setup")
	}
}
func TestWorkspaceAppBlueprintRefusesEmbeddedState(t *testing.T) {
	ctx := context.Background()
	s := statementState(t)
	data, _ := s.pack(ctx, true)
	for _, input := range [][]byte{bytes.Replace(data, []byte(`"version":1`), []byte(`"version":1,"records":[]`), 1), bytes.Replace(data, []byte(`"version":1`), []byte(`"version":2`), 1), bytes.Replace(data, []byte(`"version":1`), []byte(`"version":2,"version":1`), 1)} {
		if !json.Valid(input) {
			t.Fatal("test input")
		}
		if _, e := unpack(ctx, input, true); e == nil {
			t.Fatal("unsafe import")
		}
	}
	s.Active.Collection = "Private Marker"
	if _, e := s.pack(ctx, true); e == nil {
		t.Fatal("private prose")
	}
	d, e := localDesign("Track borrowed books with due dates and calculate days remaining", nil)
	if e != nil {
		t.Fatal(e)
	}
	s = State{Active: &d}
	if _, e = s.pack(ctx, false); e == nil {
		t.Fatal("no isolation")
	}
	d.Program.Code = append(d.Program.Code, "host")
	if _, e = s.pack(ctx, true); e == nil {
		t.Fatal("unchecked program")
	}
}
