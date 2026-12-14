package http

import (
	"net/http/httptest"
	"testing"
)

func TestSandboxPostPathReachesOnlyProofVerifier(t *testing.T) {
	g := newRequestGuard(RequestGuardConfig{LocalOnly: true, SandboxedPostPath: "/api/proof"})
	r := httptest.NewRequest("POST", "http://localhost:8931/api/proof", nil)
	r.RemoteAddr = "127.0.0.1:8552"
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	r.Header.Set("Origin", "null")
	r.Header.Set("Sec-Fetch-Mode", "cors")
	if g.refusal(r) != "" || newRequestGuard(RequestGuardConfig{}).refusal(r) != RefusedCrossOrigin {
		t.Fatal("not opt in")
	}
	for header, value := range map[string]string{"Authorization": "example", "Cookie": "foo=1", "Origin": "http://another.invalid", "Sec-Fetch-Mode": "navigate"} {
		other := r.Clone(r.Context())
		other.Header.Set(header, value)
		if g.refusal(other) != RefusedCrossOrigin {
			t.Fatal(header)
		}
	}
	for _, path := range []string{"/api/proof/", "/api/proof?x", "/api/other", "/api/%70roof"} {
		other := r.Clone(r.Context())
		other.URL = httptest.NewRequest("POST", path, nil).URL
		if g.refusal(other) != RefusedCrossOrigin {
			t.Fatal(path)
		}
	}
	r.Method = "GET"
	if g.refusal(r) != RefusedCrossOrigin {
		t.Fatal("accepted GET")
	}
	r.Method = "POST"
	r.Host = "elsewhere.invalid"
	if g.refusal(r) != RefusedHost {
		t.Fatal("host")
	}
	r.RemoteAddr = "192.0.2.55:8666"
	if g.refusal(r) != RefusedRemotePeer {
		t.Fatal("peer")
	}
}
