package outsidefetch

import (
	"encoding/json"
	"strconv"
	"strings"

	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// OperationID is the bridge operation a dashboard calls to fetch from one of
// its declared hosts. A plugin may not give one of its own operations this id.
const OperationID = "outside.fetch"

// MaxOutputBytes bounds the operation's output: a 1 MB body plus the JSON
// escaping ordinary text needs. A response whose encoding is larger still is
// refused as too_large. Plugin manifests stay capped at 256 KiB per
// operation; only this host-built operation goes above it.
const MaxOutputBytes = 4 << 20

// reservedSuffixes are names that never resolve to a public service, so a
// manifest cannot declare them (the address policy would refuse them anyway).
var reservedSuffixes = []string{
	".localhost", ".local", ".internal", ".lan", ".home", ".test", ".invalid",
	".example", ".arpa", ".onion", ".localdomain", ".home.arpa", ".corp",
}

// ValidHost reports whether host is an exact public host name a manifest may
// declare: lowercase ASCII letters, digits, hyphens and dots, at least two
// labels, no port, no wildcard, no IP address and no local-only name. The
// manifest validator and the fetcher both use it, so a host the user sees in
// the prompt is exactly the one Ori will contact.
func ValidHost(host string) bool {
	if host == "" || len(host) > 253 || strings.HasPrefix(host, ".") || strings.HasSuffix(host, ".") {
		return false
	}
	labels := strings.Split(host, ".")
	if len(labels) < 2 {
		return false
	}
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for index := 0; index < len(label); index++ {
			ch := label[index]
			if (ch < 'a' || ch > 'z') && (ch < '0' || ch > '9') && ch != '-' {
				return false
			}
		}
	}
	// A numeric last label is an IP address or nothing at all.
	if _, err := strconv.Atoi(labels[len(labels)-1]); err == nil {
		return false
	}
	for _, suffix := range reservedSuffixes {
		if strings.HasSuffix("."+host, suffix) {
			return false
		}
	}
	return true
}

var (
	inputSchema = json.RawMessage(`{"type":"object","properties":{` +
		`"url":{"type":"string","minLength":1,"maxLength":` + strconv.Itoa(MaxURLBytes) + `},` +
		`"reuse_seconds":{"type":"integer","minimum":0,"maximum":` + strconv.Itoa(MaxReuseSeconds) + `},` +
		// Any short name is accepted here so that one the plugin did not
		// declare gets its own code, key_not_declared, from the fetcher.
		`"key":{"type":"string","minLength":1,"maxLength":` + strconv.Itoa(MaxKeyIDBytes) + `}` +
		`},"required":["url"],"additionalProperties":false}`)
	outputSchema = json.RawMessage(`{"type":"object","properties":{` +
		`"status":{"type":"integer","minimum":100,"maximum":599},` +
		`"content_type":{"type":"string","maxLength":256},` +
		`"body":{"type":"string","maxLength":` + strconv.Itoa(MaxResponseBytes) + `},` +
		`"reused":{"type":"boolean"}` +
		`},"required":["status","content_type","body","reused"],"additionalProperties":false}`)
)

// Operation is the trusted broker policy for outside.fetch. It reads nothing
// from Ori and changes nothing, so it is read-only and needs no confirmation;
// what it may contact is limited by the declared hosts instead.
func Operation() workspacesurface.Operation {
	return workspacesurface.Operation{
		ID:             OperationID,
		InputSchema:    append(json.RawMessage(nil), inputSchema...),
		OutputSchema:   append(json.RawMessage(nil), outputSchema...),
		MaxOutputBytes: MaxOutputBytes,
		// The fetch itself gives up after 10 seconds, inside the broker's
		// 15-second normal deadline, so the page sees timed_out rather than
		// the broker's generic timeout.
		Timeout: workspacesurface.TimeoutNormal,
		Policy:  workspacesurface.PolicyReadOnly,
	}
}
