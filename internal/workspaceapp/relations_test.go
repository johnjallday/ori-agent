package workspaceapp

import (
	"context"
	"testing"
)

func TestLinkedCollectionKeepsExistingIdentities(t *testing.T) {
	h, c := fixture(t)
	guided(t, h, &c, "begin", "Track books with author and price", 200)
	guided(t, h, &c, "activate", "", 200)
	c.Action = "save"
	c.Values = map[string]string{"Name": "private-marker", "Author": "", "Price": ""}
	c.Revision = call(t, h, c, 200).Revision
	both := call(t, h, c, 200)
	parent := both.Records[1].ID
	guided(t, h, &c, "status", "", 200)
	q := guided(t, h, &c, "begin", "Add linked loans", 200)
	if q.Review == "" || q.Proposal.Related[0].Name != "Loans" {
		t.Fatal(q)
	}
	guided(t, h, &c, "revise", "Add linked loans", 422)
	guided(t, h, &c, "revise", "Add linked books", 422)
	guided(t, h, &c, "activate", "", 200)
	c.Action, c.Collection = "save", "Loans"
	c.Values = map[string]string{"Name": "Reader", "Due date": "2030-01-01", "Category": "", "Returned": "false"}
	for _, invalid := range []string{"", "private-marker", "elsewhere"} {
		c.Parent = invalid
		call(t, h, c, 422)
	}
	c.Parent = parent
	child := call(t, h, c, 200)
	c.ID, c.Collection, c.Parent, c.Revision = parent, "", "", child.Revision
	c.Action = "delete"
	call(t, h, c, 422)
	c.Action, c.Values = "save", both.Records[1].Values
	c.Values["Name"] = "Corrected"
	out := call(t, h, c, 200)
	if out.Children["Loans"][0].Parent != parent || out.Records[1].ID != parent || !out.Records[1].Corrected || len(out.Records) != 2 {
		t.Fatal(out)
	}
	if _, err := out.pack(context.Background(), true); err == nil {
		t.Fatal("exported extension")
	}
	old := *out.Active
	old.Related = nil
	if old.validate(out.Active) == nil {
		t.Fatal("dropped collection")
	}
}

func TestChargeLinksAreScopedToObservedStatement(t *testing.T) {
	s := statementState(t)
	connect(t, &s, 0)
	refresh(t, &s, 0)
	id := s.Records[0].ID
	c := command{ID: id, Mode: "include", Values: map[string]string{"ref": "a1", "category": "Music"}}
	if s.linkCharge(c) == nil {
		t.Fatal("unreviewed capability")
	}
	s.Active.Transactions = true
	if err := s.linkCharge(c); err != nil {
		t.Fatal(err)
	}
	refresh(t, &s, 0)
	step(t, &s, 0, "portal", "next")
	refresh(t, &s, 0)
	if s.Records[0].ID != id || s.Records[0].Evidence.Links["a1"].Category != "Music" || len(s.Records[1].Evidence.Links) != 0 {
		t.Fatal("misattributed link")
	}
	proof := s.Records[0].Evidence
	proof.Charges[0].Pending = true
	if s.linkCharge(c) == nil {
		t.Fatal("pending charge")
	}
	proof.Charges[0].Pending = false
	proof.Charges = append(proof.Charges, proof.Charges[0])
	if s.linkCharge(c) == nil {
		t.Fatal("ambiguous charge")
	}
}
