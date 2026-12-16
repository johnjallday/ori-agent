package workspaceapp

import (
	"context"
	"strings"
	"testing"
)

func sampleReading() observation {
	return observation{Plan: readingPlan{"card", 1, []string{"Period", "Balance", "Minimum", "Due date", "Purchases"}}, Values: map[string][]string{
		"Period": {"2030-05"}, "Balance": {"120.00"}, "Minimum": {"20.00"}, "Due date": {"2030-06-05"}, "Purchases": {"2030-05-12 · Cedar Books · 12.50"},
	}}
}

func browserFixture(t *testing.T) *sourceFixture {
	t.Helper()
	f := newSourceFixture(t)
	f.Action, f.Source, f.Mode, f.Parent = "browser", nil, "teach", "a"
	f.browser.run = func(_ context.Context, p readingPlan) observation {
		if p.Site != "card" {
			t.Fatal("unapproved site")
		}
		return sampleReading()
	}
	return f
}

func TestBrowserTeachingBindsTestAndStoresOnlyPlan(t *testing.T) {
	f := browserFixture(t)
	f.Parent = "missing"
	f.run(422, nil)
	f.Parent = "a"
	var reply struct {
		Reading observation
		Review  string
	}
	f.run(200, &reply)
	if reply.Review == "" || !reply.Reading.matches(readingPlan{Site: "card"}) {
		t.Fatal("missing test result")
	}
	f.Mode, f.Review = "keep", reply.Review
	f.Parent = "b"
	f.run(409, nil)
	f.Parent = "a"
	f.surface = "another"
	f.run(409, nil)
	f.surface = "private-frame"
	f.Mode = "discard"
	f.run(200, nil)
	f.Mode = "keep"
	f.run(409, nil)
	f.Mode = "teach"
	f.run(200, &reply)
	f.Mode, f.Review = "keep", reply.Review
	f.run(200, nil)
	f.run(409, nil)
	out := f.open()
	if out.Browser == nil || out.Browser.Parent != "a" || len(out.Records) != 2 || out.Revision != 2 {
		t.Fatal("wrong destination or test imported records")
	}
	data, _, err := f.Handler.Vault.WorkspaceApp(t.Context(), f.command.Vault, "local", f.Workspace, 0, nil)
	if err != nil || strings.Contains(string(data), "Cedar Books") || strings.Contains(string(data), reply.Review) {
		t.Fatal("test preview persisted")
	}
	blueprint, err := out.pack(t.Context(), true)
	if err != nil || strings.Contains(string(blueprint), "Purchases") || strings.Contains(string(blueprint), out.Browser.ID) {
		t.Fatal("reading plan exported")
	}
}

func TestBrowserRefusesStandaloneAndUnexpectedData(t *testing.T) {
	f := browserFixture(t)
	f.Scope = ""
	call(t, f.Handler, f.command, 403)
	for _, mutate := range []func(*observation){
		func(o *observation) { o.Values["password"] = []string{"unexpected"} },
		func(o *observation) { o.Plan.Layout = 3 },
		func(o *observation) { o.Plan.Site = "library" },
		func(o *observation) { o.Plan.Fields[0] = "input" },
		func(o *observation) { o.Plan.Fields[0] = "Balance" },
		func(o *observation) { o.Values["Period"] = []string{"ambiguous", "row"} },
	} {
		o := sampleReading()
		mutate(&o)
		if o.matches(readingPlan{Site: "card"}) {
			t.Fatal("accepted unexpected data")
		}
	}
}
