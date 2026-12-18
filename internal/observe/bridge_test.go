package observe

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestChromeHandshake(t *testing.T) {
	for _, tc := range []struct {
		name, protocol, origin, topic string
		dwell                         time.Duration
		accept                        bool
	}{
		{"pair", pairProtocol, ChromeOrigin, "", 0, true},
		{"storage-failed", pairProtocol, ChromeOrigin, "", 0, false},
		{"visit", visitProtocol, ChromeOrigin, "css", 0, true},
		{"brief", visitProtocol, ChromeOrigin, "css", time.Minute, false},
		{"unsupported", visitProtocol, ChromeOrigin, "private", 0, false},
		{"version", "ori-v2-visit", ChromeOrigin, "css", 0, false},
		{"website", visitProtocol, "https://example.org", "css", 0, false},
		{"wrong-key", visitProtocol, ChromeOrigin, "css", 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			key := randomKey()
			result := make(chan string, 1)
			s := httptest.NewServer(bridge{dwell: tc.dwell, open: func(context.Context, bool) grant {
				return grant{key, "web", context.Background(), func(value string) bool { result <- value; return true }}
			}})
			defer s.Close()
			d := websocket.Dialer{Subprotocols: []string{tc.protocol}}
			c, resp, err := d.Dial("ws"+strings.TrimPrefix(s.URL, "http")+ChromePath, http.Header{"Origin": {tc.origin}})
			if resp != nil {
				defer func() { _ = resp.Body.Close() }()
			}
			if tc.name == "version" || tc.name == "website" {
				if err == nil || resp.StatusCode != 403 {
					t.Fatal("bad handshake accepted")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = c.Close() }()
			if err := c.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
				t.Fatal(err)
			}
			_, nonce, err := c.ReadMessage()
			if err != nil {
				t.Fatal(err)
			}
			client := randomKey()
			msg := tc.protocol + ":" + string(nonce) + ":" + client
			if tc.name == "wrong-key" {
				key = randomKey()
			}
			if err := c.WriteMessage(1, []byte(client+":"+mac(key, "client:"+msg))); err != nil {
				t.Fatal(err)
			}
			_, proof, err := c.ReadMessage()
			if tc.name == "wrong-key" {
				if err == nil {
					t.Fatal("bad key accepted")
				}
				return
			}
			if err != nil || string(proof) != "web:"+mac(key, "server:"+msg+":web") {
				t.Fatal("bad server proof")
			}
			want := tc.topic
			if tc.protocol == pairProtocol {
				want = mac(key, "key:"+msg)
				ack := mac(key, "stored:"+msg)
				if !tc.accept {
					ack = "aborted"
				}
				if err := c.WriteMessage(1, []byte(ack)); err != nil {
					t.Fatal(err)
				}
				if tc.accept {
					if _, data, err := c.ReadMessage(); err != nil || string(data) != mac(key, "paired:"+msg) {
						t.Fatal("missing confirmation")
					}
				}
			} else if err := c.WriteMessage(1, []byte(mac(key, "topic:"+msg+":"+tc.topic))); err != nil {
				t.Fatal(err)
			}
			if _, _, err := c.ReadMessage(); err == nil {
				t.Fatal("expected closed socket")
			}
			select {
			case got := <-result:
				if !tc.accept || got != want {
					t.Fatal("unexpected commit")
				}
			default:
				if tc.accept {
					t.Fatal("missing commit")
				}
			}
		})
	}
}
