// Package observe accepts one short-lived, mutually authenticated Chrome visit
// at a time per socket. It never accepts a URL, title, client date or free text.
package observe

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

const (
	ChromePath    = "/api/observe/chrome"
	ChromeOrigin  = "chrome-extension://amhhnjmofbhfbooglifmahhfjcfhemjo"
	pairProtocol  = "ori-v1-pair"
	visitProtocol = "ori-v1-visit"
)

var topics = map[string]string{"css": "web", "javascript": "web", "python": "python", "library": "python"}

func randomKey() string {
	var buf [32]byte
	rand.Read(buf[:])
	return hex.EncodeToString(buf[:])
}

func mac(key, message string) string {
	h := hmac.New(sha256.New, []byte(key))
	h.Write([]byte(message))
	return hex.EncodeToString(h.Sum(nil))
}

// ChromeRequest is also the only cross-origin exception at the socket guard.
func ChromeRequest(r *http.Request) bool {
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	host, _, hostErr := net.SplitHostPort(r.Host)
	return err == nil && hostErr == nil && net.ParseIP(peer).IsLoopback() && host == "127.0.0.1" &&
		r.Method == http.MethodGet && r.URL.RequestURI() == ChromePath && len(r.Header.Values("Origin")) == 1 &&
		r.Header.Get("Origin") == ChromeOrigin && websocket.IsWebSocketUpgrade(r)
}

// An authorization is pinned before sending the challenge. finish rechecks
// the same authorization at commit, even after a quick lock/unlock.
type grant struct {
	key        string
	categories string
	valid      context.Context
	finish     func(string) bool
}

type bridge struct {
	open  func(context.Context, bool) grant
	dwell time.Duration
}

func (b bridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	mode := r.Header.Get("Sec-WebSocket-Protocol")
	if !ChromeRequest(r) || (mode != pairProtocol && mode != visitProtocol) {
		http.Error(w, "Observe unavailable", http.StatusForbidden)
		return
	}
	up := websocket.Upgrader{CheckOrigin: ChromeRequest, Subprotocols: []string{mode}}
	c, err := up.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer func() { _ = c.Close() }()
	c.SetReadLimit(140)
	deadline := time.Now().Add(20 * time.Second)
	if c.SetReadDeadline(deadline) != nil || c.SetWriteDeadline(deadline) != nil {
		return
	}
	pair := mode == pairProtocol
	g := b.open(r.Context(), pair)
	nonce := randomKey()
	if g.key == "" || c.WriteMessage(websocket.TextMessage, []byte(nonce)) != nil {
		return
	}
	if !pair {
		stop := context.AfterFunc(g.valid, func() { _ = c.Close() })
		defer stop()
	}
	kind, data, err := c.ReadMessage()
	client, proof, ok := strings.Cut(string(data), ":")
	transcript := mode + ":" + nonce + ":" + client
	if err != nil || kind != websocket.TextMessage || !ok || len(client) != 64 || !hmac.Equal([]byte(proof), []byte(mac(g.key, "client:"+transcript))) {
		return
	}
	start := time.Now()
	proof = g.categories + ":" + mac(g.key, "server:"+transcript+":"+g.categories)
	if c.WriteMessage(websocket.TextMessage, []byte(proof)) != nil {
		return
	}
	kind, data, err = c.ReadMessage()
	if pair {
		// Don't revoke a working pairing until Chrome has durably saved the replacement.
		if err == nil && kind == websocket.TextMessage && hmac.Equal(data, []byte(mac(g.key, "stored:"+transcript))) && g.finish(mac(g.key, "key:"+transcript)) {
			_ = c.WriteMessage(websocket.TextMessage, []byte(mac(g.key, "paired:"+transcript)))
		}
		return
	}
	if err != nil || kind != websocket.TextMessage || time.Since(start) < b.dwell {
		return
	}
	for topic := range topics {
		if hmac.Equal(data, []byte(mac(g.key, "topic:"+transcript+":"+topic))) {
			g.finish(topic)
			return
		}
	}
}
