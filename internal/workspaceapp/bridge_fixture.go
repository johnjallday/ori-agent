//go:build sourcefixture

package workspaceapp

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"time"
)

// For the disposable Playwright journey only. This build has no live
// transport and no configurable endpoint, including on unexpected requests.
func init() { defaultBridge.transport = &fictionalBridge{} }

type fictionalBridge struct{ reads atomic.Int32 }

func (f *fictionalBridge) RoundTrip(r *http.Request) (*http.Response, error) {
	reply := func(code int, body string) (*http.Response, error) {
		return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
	}
	if r.Method == "POST" && r.URL.Path == "/simplefin/claim/ori-fiction" {
		return reply(200, "https://fiction:demo-only@bridge.simplefin.org/simplefin")
	}
	if r.Method != "GET" || r.URL.Path != "/simplefin/accounts" {
		return reply(403, "")
	}
	var read int32
	if r.URL.Query().Get("balances-only") != "1" {
		read = f.reads.Add(1)
		switch read {
		case 6:
			return reply(429, "")
		case 7:
			return nil, io.ErrUnexpectedEOF
		case 9:
			return reply(403, "")
		}
	}
	now := time.Now().UTC()
	var accounts []bridgeAccount
	var connections []map[string]string
	issues := []map[string]string{}
	for i, name := range []string{"Cedar", "Alder", "Aspen", "Birch", "Unselected", "Euro"} {
		id := fmt.Sprintf("fiction-%d", i)
		connections = append(connections, map[string]string{"conn_id": id, "name": name + " Union"})
		a := bridgeAccount{ID: id, Connection: id, Name: "Example card", Currency: "USD", AsOf: now.Unix(), Balance: fmt.Sprintf("%d.00", 100+read)}
		if i == 5 {
			a.Currency = "EUR"
		}
		if read == 5 && i == 1 {
			issues = append(issues, map[string]string{"conn_id": id, "code": "con.auth"})
			continue
		}
		if read > 0 {
			when := now.Add(-time.Hour).Unix()
			tx := bridgeTransaction{ID: "charge", Description: name + " Books", Amount: "-12.50", Posted: when, Transacted: when}
			if read <= 2 && i == 0 {
				tx.Pending = true
				tx.Posted = 0
			}
			a.Transactions = []bridgeTransaction{tx}
		}
		accounts = append(accounts, a)
	}
	data, _ := json.Marshal(map[string]any{"errlist": issues, "accounts": accounts, "connections": connections})
	return reply(200, string(data))
}
