package menubar

import (
	"net"
	"testing"
)

// The menu bar app has no login. Its server address decides whether the
// server's request guard treats it as local-only, so it must stay loopback.
func TestServerAddress_IsThisMacOnly(t *testing.T) {
	host, port, err := net.SplitHostPort(serverAddress(8765))
	if err != nil {
		t.Fatalf("serverAddress is not host:port: %v", err)
	}
	if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
		t.Fatalf("menu bar server listens on %q, want a loopback address", host)
	}
	if port != "8765" {
		t.Fatalf("port = %q, want 8765", port)
	}
}
