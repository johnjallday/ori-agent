package savedlinks

import (
	"math/big"
	"path"
	"regexp"
	"strings"
)

// These say what a Google Maps address is, as maps-links.js does for the page.
// testdata/maps-links.json holds both to the same answers.
var (
	mapsHost = regexp.MustCompile(`^(?:www\.|maps\.)?google\.(?:com|cat|[a-z]{2}|com?\.[a-z]{2})$`)
	// The id of one place, as a long address carries it: !1s0x…:0x… or ftid=.
	// The second number is the one a cid= address has, in decimal.
	mapsFeature = regexp.MustCompile(`(?i)(?:!1s|[?&]ftid=)0x[0-9a-f]{1,16}:0x([0-9a-f]{1,16})\b`)
	mapsCID     = regexp.MustCompile(`[?&]cid=([0-9]{1,20})\b`)
)

// IsLongMapsAddress reports a Google Maps address by its host and path. The
// short hosts are left out: such an address says nothing about where it leads.
func IsLongMapsAddress(host, path string) bool {
	return mapsHost.MatchString(host) && (strings.HasPrefix(host, "maps.") || inMaps(path))
}

func inMaps(path string) bool { return path == "/maps" || strings.HasPrefix(path, "/maps/") }

// isMapsLink reports whether a link that passed CheckAddress leads to Google
// Maps. Host is what CheckAddress returned for it.
func isMapsLink(raw, host string) bool {
	if strings.Contains(raw, `\`) {
		return false
	}
	where := pathOf(raw)
	return IsLongMapsAddress(host, where) || host == "maps.app.goo.gl" || host == "goo.gl" && inMaps(where)
}

// pathOf returns the path of an address as a browser reads it. It does not use
// url.Parse, which refuses some addresses that a browser opens.
func pathOf(raw string) string {
	_, rest, _ := strings.Cut(raw, "://")
	i := strings.IndexAny(rest, "/?#")
	if i < 0 {
		return ""
	}
	where := rest[i:]
	if i := strings.IndexAny(where, "?#"); i >= 0 {
		where = where[:i]
	}
	if strings.Contains(where, "/.") {
		return path.Clean(where)
	}
	return where
}

// featureOf returns the id Google gives one place when a long Maps address
// carries exactly one, or "". The same place has many addresses, so an equal id
// is a reason to ask, never to join.
func featureOf(raw string) string {
	host, err := CheckAddress(raw)
	if err != nil || !isMapsLink(raw, host) {
		return ""
	}
	raw = unescape(raw)
	found := map[string]bool{}
	for base, matches := range map[int][][]string{
		16: mapsFeature.FindAllStringSubmatch(raw, -1),
		10: mapsCID.FindAllStringSubmatch(raw, -1),
	} {
		for _, match := range matches {
			if id, ok := new(big.Int).SetString(match[1], base); ok && id.Sign() != 0 {
				found[id.String()] = true
			}
		}
	}
	if len(found) != 1 {
		return ""
	}
	for id := range found {
		return id
	}
	return ""
}
