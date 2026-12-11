package plugin

import (
	"net/url"
	"regexp"
	"strings"
)

var chatRepoAddress = regexp.MustCompile(`^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9_.~-]+)+/?$`)

// CanonicalChatLink is deliberately narrower than the Plugins page's source
// syntax. Keep path case, port and all segments; fold only host, / and .git.
func CanonicalChatLink(address string) string {
	if len(address) > 2048 || !chatRepoAddress.MatchString(address) {
		return ""
	}
	u, err := url.Parse(address)
	if err != nil || u.Hostname() == "" {
		return ""
	}
	p := strings.TrimSuffix(strings.TrimSuffix(u.Path, "/"), ".git")
	for _, s := range strings.Split(strings.TrimPrefix(p, "/"), "/") {
		if s == "" || s == "." || s == ".." {
			return ""
		}
	}
	return "https://" + strings.ToLower(u.Host) + p
}
