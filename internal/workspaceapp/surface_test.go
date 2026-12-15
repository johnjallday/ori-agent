package workspaceapp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"
)

func TestOverviewProofRequiresNavigationAndBoundVault(t *testing.T) {
	h, c := fixture(t)
	const base = "http://localhost:8931/"
	r := httptest.NewRequest("GET", base+"workspace-surface/one/view", nil)
	r.RemoteAddr = "127.0.0.1:1234"
	r.SetPathValue("workspace", c.Workspace)
	pinned, epoch := h.Vault.WorkspaceView(r.Context(), c.Vault)
	r.SetPathValue("view", h.viewID("local", c.Workspace, c.Vault, epoch))
	r.Header.Set("Sec-Fetch-Site", "same-origin")
	r.Header.Set("Sec-Fetch-Mode", "navigate")
	r.Header.Set("Sec-Fetch-Dest", "iframe")
	proof := h.FrameProof(r)
	if proof == "" {
		t.Fatal("expected iframe proof")
	}
	for header, value := range map[string]string{"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "document", "Origin": "null"} {
		other := r.Clone(r.Context())
		other.Header.Set(header, value)
		if h.FrameProof(other) != "" {
			t.Fatal(header)
		}
	}
	use := func(p, origin string, cmd command, status int) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"proof": p, "command": cmd})
		frame := httptest.NewRequest("POST", base+"api/workspace-surface", bytes.NewReader(body))
		frame.RemoteAddr = r.RemoteAddr
		frame.Header.Set("Sec-Fetch-Mode", "cors")
		frame.Header.Set("Content-Type", "text/plain")
		frame.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		h.Surface(w, frame)
		if w.Code != status || w.Header().Get("Cache-Control") != "no-store" || (w.Header().Get("Access-Control-Allow-Origin") == "null") != (status != 403) {
			t.Fatalf("%s: %d", cmd.Action, w.Code)
		}
	}
	c.Action = "open"
	use(proof, "null", c, 200)
	use("", "null", c, 403)
	use(proof, "http://localhost:8931", c, 403)
	use(proof+"a", "null", c, 403)
	other := c
	other.Workspace = "two"
	use(proof, "null", other, 403)
	other = c
	other.Vault = "other"
	use(proof, "null", other, 403)
	other = c
	other.Destination = "unreviewed"
	use(proof, "null", other, 403)
	other = c
	other.Action = "guide"
	use(proof, "null", other, 403)
	if err := h.Vault.Lock(context.Background(), c.Vault); err != nil {
		t.Fatal(err)
	}
	use(proof, "null", c, 423)
	if err := h.Vault.Unlock(r.Context(), c.Vault, "fixture-only-password"); err != nil {
		t.Fatal(err)
	}
	use(proof, "null", c, 403)
	if _, _, err := h.Vault.WorkspaceApp(pinned, c.Vault, "local", c.Workspace, 0, []byte(`{}`)); err == nil {
		t.Fatal("stale in-flight write survived lock and unlock")
	}
	_, epoch = h.Vault.WorkspaceView(r.Context(), c.Vault)
	r.SetPathValue("view", h.viewID("local", c.Workspace, c.Vault, epoch))
	use(h.FrameProof(r), "null", c, 200)
}
