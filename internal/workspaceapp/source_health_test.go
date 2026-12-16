package workspaceapp

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestSourceHealthPartialQuotaAndSharedRejection(t *testing.T) {
	f := newSourceFixture(t)
	f.connect()
	f.body = feedSample(1750000000, "-10.00", "Shop")
	ok := f.do("refresh", 200)
	last := ok.Accounts[0].LastGood
	if last == nil || ok.Accounts[1].LastGood != nil || ok.Accounts[1].Gap == "" {
		t.Fatal("incorrect freshness")
	}
	f.body = strings.Replace(f.body, `"errlist":[]`, `"errlist":[{"code":"con.auth","conn_id":"south","msg":"private-id"}]`, 1)
	partial := f.do("refresh", 200)
	if len(partial.Rows) != 3 || !strings.Contains(partial.Accounts[1].Gap, "Reauthorize") || partial.Accounts[0].Gap != "" {
		t.Fatal("institution error applied to whole grant")
	}
	for _, status := range []int{429, 402, 503} {
		f.statusCode = status
		result := f.do("refresh", 200)
		if len(result.Rows) != 0 || result.Accounts[0].Gap == "" || !result.Accounts[0].LastGood.Equal(*partial.Accounts[0].LastGood) || result.Accounts[0].Balance != "-987.65" {
			t.Fatal("lost last good read", status)
		}
	}
	f.statusCode = 200
	f.do("refresh", 200)
	f.confirm(feedChoice{0, "2030-05", "new"})
	old := *f.Source
	f.statusCode = 403
	rejected := f.do("refresh", 200)
	if rejected.Status != revoked || rejected.Accounts[1].Gap != revoked || rejected.Accounts[0].Gap != revoked || rejected.Review != "" {
		t.Fatal("did not invalidate whole grant")
	}
	before := f.calls
	f.do("refresh", 409)
	f.Source = &old
	f.do("import-feed", 409)
	f.Source.Receipt = rejected.Receipt
	f.do("import-feed", 409)
	f.open()
	if f.do("status", 200).Status != revoked || f.calls != before {
		t.Fatal("revoked grant reused")
	}
	f.statusCode, f.body = 200, sampleAccounts
	if f.connect().Status != "Connected" {
		t.Fatal("reconnect failed")
	}
	f.Source = &old
	f.do("import-feed", 409)
}

func TestSourceDisconnectAndSeparateRemoval(t *testing.T) {
	f := newSourceFixture(t)
	f.connect()
	f.body = feedSample(1750000000, "-10.00", "Shop")
	f.do("refresh", 200)
	f.accept(feedChoice{0, "2030-05", "new"})
	f.do("status", 200)
	f.do("review-removal", 409)
	f.do("disconnect", 200)
	if len(f.open().Records[1].Evidence.Charges) != 1 {
		t.Fatal("disconnected purchase lost")
	}
	f.do("status", 200)
	f.do("remove-feed", 409)
	f.do("review-removal", 200)
	old := f.Source.Review
	f.do("cancel-removal", 200)
	f.Source.Review = old
	f.do("remove-feed", 409)
	if len(f.open().Records[1].Evidence.Charges) != 1 {
		t.Fatal("cancel removed purchase")
	}
	f.do("status", 200)
	f.do("review-removal", 200)
	f.do("remove-feed", 200)
	out := f.open()
	if len(out.Records) != 2 || len(out.Records[1].Evidence.Charges) != 0 || out.Records[1].Values["Balance"] != "78.00" || f.calls != 3 {
		t.Fatal("removed wrong data")
	}
}

func TestSourceLockCancelsReadAndInvalidatesPendingImport(t *testing.T) {
	f := newSourceFixture(t)
	f.connect()
	f.body = feedSample(1750000000, "-10.00", "Shop")
	f.do("refresh", 200)
	f.confirm(feedChoice{0, "2030-05", "new"})
	old := f.command
	f.feeds.client.transport = fakeBridge(func(r *http.Request) *http.Response {
		if err := f.Handler.Vault.Lock(t.Context(), f.command.Vault); err != nil {
			t.Fatal(err)
		}
		if r.Context().Err() == nil {
			t.Fatal("read survived lock")
		}
		return bridgeResponse(403, "")
	})
	f.do("refresh", 409)
	f.feeds.client.transport = fakeBridge(func(*http.Request) *http.Response { t.Fatal("read after lock"); return nil })
	f.do("refresh", 423)
	f.command = old
	f.do("import-feed", 423)
	if err := f.Handler.Vault.Unlock(t.Context(), f.command.Vault, "fixture-only-password"); err != nil {
		t.Fatal(err)
	}
	f.do("import-feed", 409)
	if len(f.open().Records[1].Evidence.Charges) != 0 {
		t.Fatal("stale purchase")
	}
	f.do("status", 200)
	f.do("refresh", 409)
}

func TestSourceMissingFieldsDoNotReplaceLastGood(t *testing.T) {
	now := time.Now().UTC()
	old := now.Add(-time.Hour)
	b := sourceBinding{Connection: "c", Account: "a", Health: sourceHealth{LastGood: &old, Balance: "10.00"}}
	set := bridgeSet{Connections: []bridgeConnection{{"c", "North"}}, Accounts: []bridgeAccount{{Connection: "c", ID: "a", Currency: "USD", Transactions: []bridgeTransaction{{ID: "dup", Amount: "-1"}, {ID: "dup", Amount: "-2"}, {ID: "valid", Amount: "-2", Description: "Shop", Posted: now.Unix()}}}}}
	if rows := b.observe(set, now, 10); len(rows) != 1 || b.Health.Gap == "" || b.Health.LastGood != &old || b.Health.Balance != "10.00" {
		t.Fatal("partial feed overwritten")
	}
}
