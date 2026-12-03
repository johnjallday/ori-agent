package plugin

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/outsidefetch"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// withKeys declares hosts, keys and the three features they need.
func withKeys(hosts []map[string]any, keys ...map[string]any) func(map[string]any) {
	return func(document map[string]any) {
		document["requires_host_features"] = []string{HostFeaturePluginDashboardV1, HostFeaturePluginDashboardHostsV1, HostFeaturePluginDashboardKeysV1}
		dashboard := document["dashboard"].(map[string]any)
		dashboard["hosts"], dashboard["keys"] = hosts, keys
	}
}

func apiKey(id, hostName, header, prefix string) map[string]any {
	key := map[string]any{"id": id, "label": "Example API key", "host": hostName, "header": header}
	if prefix != "" {
		key["prefix"] = prefix
	}
	return key
}

var exampleHosts = []map[string]any{host("api.example.com", "numbers"), host("date.nager.at", "holidays")}

func TestDashboardKeysParseAndAppearInThePublicProjection(t *testing.T) {
	contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(withKeys(exampleHosts,
		apiKey("example", "api.example.com", "Authorization", "Bearer "),
		apiKey("holidays", "date.nager.at", "X-Api-Key", ""),
	)))
	if err != nil {
		t.Fatalf("keys refused: %v", err)
	}
	keys := contribution.Dashboard.OutsideKeys()
	want := []outsidefetch.Key{
		{ID: "example", Host: "api.example.com", Header: "Authorization", Prefix: "Bearer "},
		{ID: "holidays", Host: "date.nager.at", Header: "X-Api-Key"},
	}
	if !slices.Equal(keys, want) {
		t.Fatalf("keys = %+v", keys)
	}
	public, _ := json.Marshal(contribution.Public())
	if !strings.Contains(string(public), `"keys":[{"id":"example","label":"Example API key","host":"api.example.com","header":"Authorization","prefix":"Bearer "}`) {
		t.Fatalf("public projection = %s", public)
	}
}

func TestDashboardKeysRequireTheirHostFeature(t *testing.T) {
	missing := dashboardOnlyManifest(func(document map[string]any) {
		withHosts(exampleHosts...)(document)
		document["dashboard"].(map[string]any)["keys"] = []map[string]any{apiKey("example", "api.example.com", "Authorization", "")}
	})
	if _, err := ParseSurfaceContribution(missing); !ContributionErrorIs(err, CodeHostFeatureUnsupported) ||
		!strings.Contains(err.Error(), HostFeaturePluginDashboardKeysV1) {
		t.Fatalf("keys without their feature error = %v", err)
	}
	contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(withKeys(exampleHosts, apiKey("example", "api.example.com", "Authorization", ""))))
	if err != nil {
		t.Fatal(err)
	}
	older := slices.DeleteFunc(HostFeatures(), func(feature string) bool { return feature == HostFeaturePluginDashboardKeysV1 })
	if err := contribution.ValidateForHost(SurfaceProtocolVersion, older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("an older host accepted dashboard keys: %v", err)
	}
}

// PRD 30 and the group's boundaries: up to 4 keys, each for one declared
// host, in a header that does not change where or how the request goes.
func TestDashboardKeysAreValidatedStrictly(t *testing.T) {
	ok := func(id string) map[string]any { return apiKey(id, "api.example.com", "Authorization", "Bearer ") }
	if _, err := ParseSurfaceContribution(dashboardOnlyManifest(withKeys(exampleHosts, ok("a"), ok("b"), ok("c"), ok("d")))); err != nil {
		t.Fatalf("four keys refused: %v", err)
	}
	labelled := func(label string) map[string]any {
		key := ok("example")
		key["label"] = label
		return key
	}
	cases := map[string]struct {
		keys []map[string]any
		code ContributionErrorCode
	}{
		"five keys":          {[]map[string]any{ok("a"), ok("b"), ok("c"), ok("d"), ok("e")}, CodeContributionInvalid},
		"duplicate id":       {[]map[string]any{ok("a"), ok("a")}, CodeComponentDuplicate},
		"upper-case id":      {[]map[string]any{ok("Example")}, CodeContributionInvalid},
		"empty id":           {[]map[string]any{ok("")}, CodeContributionInvalid},
		"undeclared host":    {[]map[string]any{apiKey("x", "evil.example.org", "Authorization", "")}, CodeComponentUnknown},
		"host header":        {[]map[string]any{apiKey("x", "api.example.com", "Host", "")}, CodeContributionInvalid},
		"cookie header":      {[]map[string]any{apiKey("x", "api.example.com", "Cookie", "")}, CodeContributionInvalid},
		"connection header":  {[]map[string]any{apiKey("x", "api.example.com", "Connection", "")}, CodeContributionInvalid},
		"proxy header":       {[]map[string]any{apiKey("x", "api.example.com", "Proxy-Authorization", "")}, CodeContributionInvalid},
		"forwarded header":   {[]map[string]any{apiKey("x", "api.example.com", "X-Forwarded-Host", "")}, CodeContributionInvalid},
		"user agent header":  {[]map[string]any{apiKey("x", "api.example.com", "User-Agent", "")}, CodeContributionInvalid},
		"header with space":  {[]map[string]any{apiKey("x", "api.example.com", "Api Key", "")}, CodeContributionInvalid},
		"header line break":  {[]map[string]any{apiKey("x", "api.example.com", "X-Key\r\nHost", "")}, CodeContributionInvalid},
		"prefix line break":  {[]map[string]any{apiKey("x", "api.example.com", "Authorization", "Bearer\r\n")}, CodeContributionInvalid},
		"long prefix":        {[]map[string]any{apiKey("x", "api.example.com", "Authorization", strings.Repeat("p", 33))}, CodeContributionInvalid},
		"no label":           {[]map[string]any{labelled("")}, CodeContributionInvalid},
		"long label":         {[]map[string]any{labelled(strings.Repeat("a", 61))}, CodeContributionInvalid},
		"control in a label": {[]map[string]any{labelled("API\nkey")}, CodeContributionInvalid},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseSurfaceContribution(dashboardOnlyManifest(withKeys(exampleHosts, tc.keys...))); !ContributionErrorIs(err, tc.code) {
				t.Fatalf("error = %v, want %s", err, tc.code)
			}
		})
	}
	// A key may not carry a value, or anything else the schema does not name.
	extra := ok("example")
	extra["value"] = "sk-live"
	if _, err := ParseSurfaceContribution(dashboardOnlyManifest(withKeys(exampleHosts, extra))); err == nil {
		t.Fatal("a key with a value in the manifest was accepted")
	}
}

// The key is part of the trusted fingerprint, so a release that adds a key or
// moves one to another host is reviewed again (PRD 39).
func TestDashboardKeysChangeTheTrustedFingerprint(t *testing.T) {
	fingerprint := func(keys ...map[string]any) string {
		t.Helper()
		contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(withKeys(exampleHosts, keys...)))
		if err != nil {
			t.Fatal(err)
		}
		return trustedComponentFingerprint(PluginDescriptor{WorkspaceSurfaces: contribution})
	}
	none := fingerprint()
	added := fingerprint(apiKey("example", "api.example.com", "Authorization", ""))
	moved := fingerprint(apiKey("example", "date.nager.at", "Authorization", ""))
	header := fingerprint(apiKey("example", "api.example.com", "X-Api-Key", ""))
	if none == added || added == moved || added == header {
		t.Fatalf("fingerprints did not change: %s %s %s %s", none, added, moved, header)
	}
}

func TestSchemaDescribesDashboardKeys(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("schema", "workspace-surface-v1.schema.json"))
	if err != nil {
		t.Fatal(err)
	}
	var schema struct {
		Defs map[string]struct {
			Properties map[string]struct {
				MaxItems int `json:"maxItems"`
				Items    struct {
					AdditionalProperties *bool          `json:"additionalProperties"`
					Required             []string       `json:"required"`
					Properties           map[string]any `json:"properties"`
				} `json:"items"`
			} `json:"properties"`
		} `json:"$defs"`
	}
	if err := json.Unmarshal(data, &schema); err != nil {
		t.Fatal(err)
	}
	keys, ok := schema.Defs["dashboard"].Properties["keys"]
	if !ok || keys.MaxItems != outsidefetch.MaxKeys {
		t.Fatalf("dashboard keys schema = %+v", keys)
	}
	if keys.Items.AdditionalProperties == nil || *keys.Items.AdditionalProperties ||
		!slices.Equal(keys.Items.Required, []string{"id", "label", "host", "header"}) {
		t.Fatalf("dashboard key item schema is open or incomplete: %+v", keys.Items)
	}
	if !strings.Contains(string(data), `"`+HostFeaturePluginDashboardKeysV1+`"`) {
		t.Fatal("the schema does not list the keys host feature")
	}
}

// PRD 36 and success metric 4: the install prompt lists every key in the
// manifest with the host it is sent to, and nothing else.
func TestInstallPromptListsEveryKeyWithItsHostAndNothingElse(t *testing.T) {
	contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(withKeys(exampleHosts,
		apiKey("example", "api.example.com", "Authorization", "Bearer "),
		apiKey("holidays", "date.nager.at", "X-Api-Key", ""),
	)))
	if err != nil {
		t.Fatal(err)
	}
	contribution.Dashboard.Keys[1].Label = "Holiday API key"
	report := BuildTrustReport(PluginDescriptor{Name: "dashboard-demo", WorkspaceSurfaces: contribution})
	want := []KeyDisclosure{
		{ID: "example", Label: "Example API key", Host: "api.example.com", Header: "Authorization"},
		{ID: "holidays", Label: "Holiday API key", Host: "date.nager.at", Header: "X-Api-Key"},
	}
	if report.Dashboard == nil || !slices.Equal(report.Dashboard.Keys, want) {
		t.Fatalf("disclosed keys = %+v", report.Dashboard)
	}
	rendered := report.String()
	lines := []string{}
	for _, line := range strings.Split(rendered, "\n") {
		if strings.Contains(line, " — sent to ") {
			lines = append(lines, strings.TrimSpace(line))
		}
	}
	if !slices.Equal(lines, []string{"- Example API key — sent to api.example.com", "- Holiday API key — sent to date.nager.at"}) ||
		!strings.Contains(rendered, "Asks for these keys:") {
		t.Fatalf("prompt = %s", rendered)
	}
	// A plugin without keys says nothing about keys.
	plain, err := ParseSurfaceContribution(dashboardOnlyManifest(withHosts(exampleHosts...)))
	if err != nil {
		t.Fatal(err)
	}
	if text := BuildTrustReport(PluginDescriptor{Name: "dashboard-demo", WorkspaceSurfaces: plain}).String(); strings.Contains(text, "keys") {
		t.Fatalf("a plugin without keys mentions keys: %s", text)
	}
}

// The page names a key and chooses nothing else: the keys, with their hosts
// and headers, come from the registration.
func TestDashboardOutsideFetchPassesTheNamedKeyAndTheDeclaredKeys(t *testing.T) {
	contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(withKeys(exampleHosts,
		apiKey("example", "api.example.com", "Authorization", "Bearer "),
	)))
	if err != nil {
		t.Fatal(err)
	}
	installed := installedDashboardPlugin(t, true)
	installed.WorkspaceSurfaces = contribution
	registry := workspacesurface.NewRegistry()
	lifecycle := NewSurfaceLifecycle(registry, nil)
	fetcher := &fakeFetcher{response: outsidefetch.Response{Status: 200, ContentType: "text/plain", Body: "ok"}}
	lifecycle.SetOutsideFetcher(fetcher)
	if err := lifecycle.RegisterInstalled(installed); err != nil {
		t.Fatal(err)
	}
	binding, ok := registry.Binding(DashboardKey("dashboard-demo"))
	if !ok {
		t.Fatal("dashboard has no binding")
	}
	for _, input := range []string{
		`{"url":"https://api.example.com/v1","key":"example"}`,
		`{"url":"https://api.example.com/v1","key":"undeclared"}`,
		`{"url":"https://api.example.com/v1"}`,
	} {
		if _, err := binding.Runtime.Invoke(t.Context(), workspacesurface.Invocation{
			Workspace: workspacesurface.WorkspaceContext{WorkspaceID: "ws-7"}, Operation: outsidefetch.OperationID, Input: json.RawMessage(input),
		}); err != nil {
			t.Fatal(err)
		}
	}
	if len(fetcher.calls) != 3 {
		t.Fatalf("calls = %d", len(fetcher.calls))
	}
	wantKeys := []outsidefetch.Key{{ID: "example", Host: "api.example.com", Header: "Authorization", Prefix: "Bearer "}}
	for index, wantID := range []string{"example", "undeclared", ""} {
		call := fetcher.calls[index]
		if call.KeyID != wantID || !slices.Equal(call.Keys, wantKeys) || call.PluginID != "dashboard-demo" {
			t.Fatalf("call %d = %+v", index, call)
		}
	}
}
