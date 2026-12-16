package workspaceapp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type sourceFixture struct {
	*Handler
	command
	t          *testing.T
	calls      int
	statusCode int
	body       string
}

const sampleAccounts = `{"connections":[{"name":"North","conn_id":"north"},{"name":"Other","conn_id":"south"}],"errlist":[],"accounts":[{"conn_id":"north","name":"Local name","currency":"USD","id":"private-id"},{"conn_id":"south","name":"Second","currency":"USD","id":"private-id"},{"conn_id":"north","name":"Unselected","currency":"USD","id":"discarded"},{"conn_id":"north","name":"Euro","currency":"EUR","id":"euro"}]}`

func newSourceFixture(t *testing.T) *sourceFixture {
	h, c := fixture(t)
	s := State{Active: &Design{Statements: true, Fields: statementFields, Collection: "Statements"}, Setup: &setupPlan{Accounts: []account{{"a", "Credit cards", "Local name"}, {"b", "Credit cards", "Second"}}}}
	for _, a := range s.Setup.Accounts {
		s.Records = append(s.Records, newStatement(map[string]string{"Account": a.Name, "Period": "2030-05", "Balance": "78.00", "Minimum": "12.00", "Due date": "2030-06-10", "Reviewed": "true"}, "Manual", a.ID, false))
	}
	var err error
	c.Revision, err = h.store(t.Context(), "local", c, &s, false)
	if err != nil {
		t.Fatal(err)
	}
	c.surface = "private-frame"
	f := &sourceFixture{Handler: h, command: c, t: t, statusCode: 200, body: sampleAccounts}
	h.feeds.client.transport = fakeBridge(func(r *http.Request) *http.Response {
		f.calls++
		if r.Method == "POST" {
			return bridgeResponse(200, fakeAccess)
		}
		return bridgeResponse(f.statusCode, f.body)
	})
	f.open()
	return f
}
func (f *sourceFixture) run(code int, dst any) string {
	f.t.Helper()
	ctx, epoch := f.Handler.Vault.WorkspaceView(f.t.Context(), f.command.Vault)
	f.epoch = epoch
	r := httptest.NewRequestWithContext(ctx, "POST", "/api/workspace-surface", nil)
	w := httptest.NewRecorder()
	f.execute(w, r, "local", f.command)
	if w.Code != code {
		f.t.Fatalf("%s/%s: %d not %d", f.Action, f.Mode, w.Code, code)
	}
	text := w.Body.String()
	if strings.Contains(text, "fiction-only") || strings.Contains(text, "private-id") || strings.Contains(text, "discarded") {
		f.t.Fatal("secret or provider identifier leaked")
	}
	if code == 200 && dst != nil && json.Unmarshal(w.Body.Bytes(), dst) != nil {
		f.t.Fatal("invalid response")
	}
	return text
}
func (f *sourceFixture) open() response {
	f.Action, f.Scope, f.Source = "open", "", nil
	var out response
	f.run(200, &out)
	f.Revision, f.Scope = out.Revision, out.Scope
	f.Action = "connection"
	f.Source = &sourceRequest{}
	return out
}
func (f *sourceFixture) do(mode string, code int) sourceReply {
	f.t.Helper()
	f.Mode = mode
	var reply sourceReply
	f.run(code, &reply)
	f.Source.Token = ""
	if code == 200 {
		if reply.Receipt != "" {
			f.Source.Receipt = reply.Receipt
		}
		f.Source.Review = reply.Review
	}
	return reply
}
func (f *sourceFixture) discover() sourceReply {
	f.do("status", 200)
	f.Source.Token = setupToken("https://bridge.simplefin.org/simplefin/claim/fake")
	return f.do("discover", 200)
}
func (f *sourceFixture) connect() sourceReply {
	f.discover()
	f.Source.Parents = []string{"b", "a", "", ""}
	return f.do("bind", 200)
}
func TestSourceSetupRequiresPrivateExplicitSelection(t *testing.T) {
	f := newSourceFixture(t)
	f.surface = ""
	f.Scope = ""
	f.do("status", 403)
	f.surface = "private-frame"
	f.open()
	f.do("status", 200)
	f.Source.Token = "123456"
	f.do("discover", 422)
	if f.calls != 0 {
		t.Fatal("invalid setup contacted provider")
	}
	list := f.discover()
	if len(list.Options) != 4 || list.Options[3].Problem == "" || list.Review == "" {
		t.Fatal("unsupported account not flagged")
	}
	for _, parents := range [][]string{{"", "", "", ""}, {"a", "a", "", ""}, {"", "", "", "a"}, {"unknown", "", "", ""}} {
		f.Source.Parents = parents
		f.do("bind", 422)
	}
	f.do("cancel-setup", 200)
	f.Source.Review = list.Review
	f.Source.Parents = []string{"a", "", "", ""}
	f.do("bind", 422)
	if f.do("status", 200).Status != "" {
		t.Fatal("saved on cancellation")
	}
	saved := f.connect()
	if len(saved.Accounts) != 2 || saved.Accounts[0].Parent != "b" || saved.Accounts[1].Parent != "a" {
		t.Fatal("ignored explicit bindings")
	}
	ctx, _ := f.Handler.Vault.WorkspaceView(t.Context(), f.command.Vault)
	ws, _ := f.Workspaces.Get(f.Workspace)
	data, _, err := f.Handler.Vault.WorkspaceSource(ctx, f.command.Vault, "local", ws.ID, ws.CreatedAt.UTC().Format(time.RFC3339Nano), 0, nil)
	if err != nil || !strings.Contains(string(data), "private-id") || strings.Contains(string(data), "discarded") || strings.Contains(string(data), "Unselected") {
		t.Fatal("wrong retention")
	}
	if out := f.open(); out.Revision != 1 || len(out.Records) != 2 || f.calls != 4 {
		t.Fatal("changed ledger or unexpected read")
	}
}
