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

func savedBrowser(t *testing.T) *sourceFixture {
	t.Helper()
	f := browserFixture(t)
	var test response
	f.run(200, &test)
	f.Mode, f.Review = "keep", test.Review
	var saved response
	f.run(200, &saved)
	f.Revision, f.Mode, f.ID, f.Review = saved.Revision, "read", saved.Browser.ID, ""
	return f
}

func TestBrowserReviewRequiresFreshReadAndExactProcedure(t *testing.T) {
	f := savedBrowser(t)
	var preview response
	f.run(200, &preview)
	if preview.Review == "" || len(preview.Changes) == 0 {
		t.Fatal("missing preview")
	}
	f.Mode, f.Review = "discard", preview.Review
	f.run(200, nil)
	f.Mode = "import"
	f.run(409, nil)
	f.Mode = "read"
	f.run(200, &preview)
	id := f.ID
	f.Mode, f.Review, f.ID = "import", preview.Review, "other"
	f.run(409, nil)
	f.ID = id
	f.Values = map[string]string{"Balance": "0.00"}
	f.Preview = &Preview{Proof: Evidence{IssuerComplete: true, Payments: []Payment{{Ref: "fake", Status: "posted", Cents: 7800}}}}
	var saved response
	f.run(200, &saved)
	f.run(409, nil)
	r := saved.Records[0]
	proof := r.Evidence
	if r.Values["Balance"] != "78.00" || len(proof.Payments) != 0 || proof.IssuerComplete || len(proof.Charges) != 1 || !proof.Charges[0].Pending || r.History[0].Source != browserSource {
		t.Fatal("browser overwrote existing values or granted issuer proof")
	}
}

func TestBrowserLockCancelsActiveReadAndReview(t *testing.T) {
	f := savedBrowser(t)
	lock := func() {
		if err := f.Handler.Vault.Lock(t.Context(), f.command.Vault); err != nil {
			t.Fatal(err)
		}
	}
	unlock := func() {
		if err := f.Handler.Vault.Unlock(t.Context(), f.command.Vault, "fixture-only-password"); err != nil {
			t.Fatal(err)
		}
	}
	var reply response
	f.run(200, &reply)
	lock()
	unlock()
	f.Mode, f.Review = "import", reply.Review
	f.run(409, nil)
	out := f.open()
	f.Action, f.Source, f.Mode = "browser", nil, "import"
	f.run(409, nil)
	f.Mode, f.ID = "read", out.Browser.ID
	f.browser.run = func(ctx context.Context, _ readingPlan) observation {
		lock()
		if ctx.Err() == nil {
			t.Fatal("lock left helper running")
		}
		return sampleReading()
	}
	f.run(409, nil)
	unlock()
	if got := f.open(); got.Revision != out.Revision || len(got.Records[0].Evidence.Charges) != 0 {
		t.Fatal("lock allowed import")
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
