package workspaceapp

import (
	"maps"
	"strings"
	"testing"
	"time"
)

func fileBill(account, month string) *fileRequest {
	return &fileRequest{Origin: fileOrigin{Format: "PDF", Count: 2}, Statement: map[string]string{"Account": account, "Period": month, "Balance": "120.00", "Minimum": "20.00", "Due date": "2030-06-20"}, Rows: []map[string]string{
		{"Reference": "a1", "Merchant": "CloudMusic", "Amount": "12.00", "Date": "2030-05-14", "Status": "pending"},
		{"Reference": "a2", "Merchant": "Cafe", "Amount": "5.40", "Date": "2030-05-18", "Status": "posted"},
	}}
}

func TestStatementOverlapPreservesCorrectionsAndStrongerEvidence(t *testing.T) {
	s := statementState(t)
	f := fileBill("Pine Green", "2030-05")
	save := func(f *fileRequest) string {
		t.Helper()
		lines, err := s.importFile(command{File: f})
		if err != nil {
			t.Fatal(err)
		}
		return strings.Join(lines, " ")
	}
	save(f)
	id := s.Records[0].ID
	if err := s.correct(command{Action: "merchant", Mode: "once", ID: id, Values: map[string]string{"ref": "a1", "merchant": "My music"}}); err != nil {
		t.Fatal(err)
	}
	csv := fileBill("pine green", "2030-05")
	csv.Origin.Format = "CSV"
	csv.Statement["Balance"] = ""
	csv.Statement["Minimum"] = ""
	csv.Rows[0]["Status"] = "posted"
	csv.Rows[0]["Date"] = "2030-05-15"
	if !strings.Contains(save(csv), "Pending → posted") {
		t.Fatal("posting not promoted")
	}
	save(f)
	save(csv)
	r := s.Records[0]
	if len(s.Records) != 1 || r.ID != id || len(r.Evidence.Charges) != 2 || r.Evidence.Charges[0].Pending || s.merchant(r, r.Evidence.Charges[0]) != "My music" || r.Values["Balance"] != "120.00" || len(r.History) != 4 {
		t.Fatal("identity, correction or balance lost")
	}
	connect(t, &s, 0)
	step(t, &s, 0, "replay", "")
	p := s.Sources[issuers[0].Account]
	if err := s.procedure(command{Action: "import", Issuer: p.Issuer}, time.Now()); err == nil {
		t.Fatal("matched fictional payment by nickname alone")
	}
	step(t, &s, 0, "replay", "")
	if err := s.procedure(command{Action: "import", Issuer: p.Issuer, ID: id}, time.Now()); err != nil {
		t.Fatal(err)
	}
	refresh(t, &s, 0)
	for range 10 {
		save(csv)
	}
	r = s.Records[0]
	amount, _ := r.remaining()
	if amount != 10000 || len(r.Evidence.Payments) != 1 || len(r.Evidence.Charges) != 3 || len(r.History) != 8 || !r.History[0].Partial {
		t.Fatal("refresh lost or duplicated evidence")
	}
	if err := s.correct(command{Action: "reviewed", ID: id}); err != nil {
		t.Fatal(err)
	}
	csv.Statement["Balance"] = "0"
	csv.Rows[0]["Amount"] = "123.45"
	if !strings.Contains(save(csv), "Conflict") || s.Records[0].Values["Reviewed"] == "true" || s.Records[0].Evidence.Charges[0].Cents != 1200 {
		t.Fatal("conflict not held for review")
	}
	if n, _ := s.Records[0].remaining(); n != 10000 {
		t.Fatal("upload changed issuer evidence")
	}
	save(fileBill("Pine Blue", "2030-05"))
	save(fileBill("Pine Green", "2030-06"))
	if len(s.Records) != 3 {
		t.Fatal("merged separate cycles or accounts")
	}
	for _, r := range s.Records[1:] {
		if n, _ := r.remaining(); n != 12000 {
			t.Fatal("payment crossed statements")
		}
	}
}

func TestConfiguredAccountsAndPurchaseIdentity(t *testing.T) {
	s := statementState(t)
	s.Setup = &setupPlan{Accounts: []account{{"one", "Credit cards", "Oak"}, {"two", "Credit cards", "Elm"}}}
	f := fileBill("Oak", "2030-05")
	f.Rows[1] = maps.Clone(f.Rows[0])
	f.Rows[1]["Reference"] = "b2"
	for _, id := range []string{"", "two"} {
		if _, err := s.importFile(command{Parent: id, File: f}); err == nil {
			t.Fatal("accepted different account")
		}
	}
	c := command{Parent: "one", File: f}
	for range 2 {
		if _, err := s.importFile(c); err != nil {
			t.Fatal(err)
		}
	}
	if len(s.Records) != 1 || s.Records[0].Parent != "one" || len(s.Records[0].Evidence.Charges) != 2 {
		t.Fatal("collapsed same-price purchases")
	}
	f.Rows[1]["Reference"] = "a1"
	if _, err := s.importFile(c); err == nil {
		t.Fatal("ambiguous duplicate")
	}
}

func TestCSVStableIDsAreScopedAndProtectManualChanges(t *testing.T) {
	d := Design{Collection: "Projects", Fields: []Field{{"Name", "text", true}}, Related: []Collection{linkedCollection("Sessions")}}
	s := State{Active: &d, Records: []Record{{ID: "a"}, {ID: "b"}}}
	row := map[string]string{"Source ID": "S1", "Name": "Mix", "Date": "2030-01-01", "Category": "Studio", "Amount": "1", "Completed": "false"}
	f := &fileRequest{Origin: fileOrigin{Format: "CSV", Count: 1}, Rows: []map[string]string{row}}
	c := command{File: f, Collection: "Sessions", Parent: "a"}
	save := func() {
		t.Helper()
		if _, err := s.importFile(c); err != nil {
			t.Fatal(err)
		}
	}
	save()
	first := s.Children[c.Collection][0]
	row["Completed"] = "true"
	save()
	save()
	if len(s.Children[c.Collection]) != 1 || first.Values["Completed"] != "true" {
		t.Fatal("session failed to update")
	}
	c.ID = first.ID
	c.Values = maps.Clone(first.Values)
	c.Values["Name"] = "Correction"
	if err := s.child(c); err != nil {
		t.Fatal(err)
	}
	c.ID = ""
	save()
	c.Parent = "b"
	save()
	row["Source ID"] = "S2"
	save()
	rows := s.Children[c.Collection]
	if len(rows) != 3 || rows[0].Values["Name"] != "Correction" || !rows[0].History[0].Conflict || rows[1].Parent != "b" {
		t.Fatal("cross-project match or correction loss")
	}
}
