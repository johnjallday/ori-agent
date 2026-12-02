package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/outsidefetch"
	"github.com/johnjallday/ori-agent/internal/workspacedashboard"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// withHosts declares outside hosts and the feature that gates them.
func withHosts(hosts ...map[string]any) func(map[string]any) {
	return func(document map[string]any) {
		document["requires_host_features"] = []string{HostFeaturePluginDashboardV1, HostFeaturePluginDashboardHostsV1}
		document["dashboard"].(map[string]any)["hosts"] = hosts
	}
}

func host(name, reason string) map[string]any {
	return map[string]any{"host": name, "reason": reason}
}

func TestDashboardHostsParseAndAppearInThePublicProjection(t *testing.T) {
	contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(withHosts(
		host("api.example.com", "streaming numbers for each song"),
		host("date.nager.at", "upcoming public holidays"),
	)))
	if err != nil {
		t.Fatalf("hosts refused: %v", err)
	}
	if got := contribution.Dashboard.HostNames(); !slices.Equal(got, []string{"api.example.com", "date.nager.at"}) {
		t.Fatalf("hosts = %v", got)
	}
	public, _ := json.Marshal(contribution.Public())
	if !strings.Contains(string(public), `"hosts":[{"host":"api.example.com","reason":"streaming numbers for each song"}`) {
		t.Fatalf("public projection = %s", public)
	}
}

// Hosts need their own feature on top of plugin_dashboard_v1, and an Ori
// without it refuses them like any unsupported feature.
func TestDashboardHostsRequireTheirHostFeature(t *testing.T) {
	missing := dashboardOnlyManifest(func(document map[string]any) {
		document["dashboard"].(map[string]any)["hosts"] = []map[string]any{host("api.example.com", "numbers")}
	})
	if _, err := ParseSurfaceContribution(missing); !ContributionErrorIs(err, CodeHostFeatureUnsupported) ||
		!strings.Contains(err.Error(), HostFeaturePluginDashboardHostsV1) {
		t.Fatalf("hosts without their feature error = %v", err)
	}
	contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(withHosts(host("api.example.com", "numbers"))))
	if err != nil {
		t.Fatal(err)
	}
	older := slices.DeleteFunc(HostFeatures(), func(feature string) bool { return feature == HostFeaturePluginDashboardHostsV1 })
	if err := contribution.ValidateForHost(SurfaceProtocolVersion, older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("an older host accepted dashboard hosts: %v", err)
	}
}

// PRD 18: up to 8 exact hosts, each with a reason of at most 80 characters.
func TestDashboardHostsAreValidatedStrictly(t *testing.T) {
	nine := make([]map[string]any, 0, 9)
	for _, name := range []string{"a", "b", "c", "d", "e", "f", "g", "h", "i"} {
		nine = append(nine, host(name+".example.com", "numbers"))
	}
	eight := nine[:8]
	if _, err := ParseSurfaceContribution(dashboardOnlyManifest(withHosts(eight...))); err != nil {
		t.Fatalf("eight hosts refused: %v", err)
	}
	if _, err := ParseSurfaceContribution(dashboardOnlyManifest(withHosts(host("api.example.com", strings.Repeat("é", 80))))); err != nil {
		t.Fatalf("an 80-character reason refused: %v", err)
	}
	cases := map[string]struct {
		hosts []map[string]any
		code  ContributionErrorCode
	}{
		"nine hosts":         {nine, CodeContributionInvalid},
		"wildcard":           {[]map[string]any{host("*.example.com", "numbers")}, CodeContributionInvalid},
		"scheme":             {[]map[string]any{host("https://api.example.com", "numbers")}, CodeContributionInvalid},
		"port":               {[]map[string]any{host("api.example.com:443", "numbers")}, CodeContributionInvalid},
		"path":               {[]map[string]any{host("api.example.com/v1", "numbers")}, CodeContributionInvalid},
		"upper case":         {[]map[string]any{host("API.example.com", "numbers")}, CodeContributionInvalid},
		"ip address":         {[]map[string]any{host("93.184.216.34", "numbers")}, CodeContributionInvalid},
		"single label":       {[]map[string]any{host("localhost", "numbers")}, CodeContributionInvalid},
		"local name":         {[]map[string]any{host("nas.local", "numbers")}, CodeContributionInvalid},
		"duplicate":          {[]map[string]any{host("api.example.com", "numbers"), host("api.example.com", "again")}, CodeComponentDuplicate},
		"no reason":          {[]map[string]any{host("api.example.com", "")}, CodeContributionInvalid},
		"long reason":        {[]map[string]any{host("api.example.com", strings.Repeat("a", 81))}, CodeContributionInvalid},
		"padded reason":      {[]map[string]any{host("api.example.com", " numbers")}, CodeContributionInvalid},
		"control in reason":  {[]map[string]any{host("api.example.com", "num\nbers")}, CodeContributionInvalid},
		"empty host":         {[]map[string]any{host("", "numbers")}, CodeContributionInvalid},
		"trailing dot":       {[]map[string]any{host("api.example.com.", "numbers")}, CodeContributionInvalid},
		"internal name":      {[]map[string]any{host("db.internal", "numbers")}, CodeContributionInvalid},
		"underscore in name": {[]map[string]any{host("my_api.example.com", "numbers")}, CodeContributionInvalid},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := ParseSurfaceContribution(dashboardOnlyManifest(withHosts(tc.hosts...))); !ContributionErrorIs(err, tc.code) {
				t.Fatalf("error = %v, want %s", err, tc.code)
			}
		})
	}
	// An unknown key inside a host is refused by the strict decoder.
	extra := dashboardOnlyManifest(withHosts(map[string]any{"host": "api.example.com", "reason": "numbers", "key": "x"}))
	if _, err := ParseSurfaceContribution(extra); err == nil {
		t.Fatal("a host with an unknown key was accepted")
	}
}

func TestDashboardServiceOperationMayNotBeNamedOutsideFetch(t *testing.T) {
	var document map[string]any
	if err := json.Unmarshal(canonicalSurfaceFixture(t), &document); err != nil {
		t.Fatal(err)
	}
	document["requires_host_features"] = []string{HostFeaturePluginDashboardV1}
	service := document["services"].([]any)[0].(map[string]any)
	operation := service["operations"].([]any)[0].(map[string]any)
	original := operation["id"].(string)
	operation["id"] = outsidefetch.OperationID
	capability := document["capabilities"].([]any)[0].(map[string]any)
	capability["surfaces"], capability["agent_operations"], capability["runtime_provider"] = []any{}, []any{}, nil
	document["dashboard"] = map[string]any{
		"label": "Releases", "entry_asset": "ui/dashboard.html",
		"service_id": service["id"], "operations": []string{outsidefetch.OperationID},
	}
	data, _ := json.Marshal(document)
	if strings.Contains(string(data), `"`+original+`"`) {
		t.Fatalf("fixture still references %q", original)
	}
	if _, err := ParseSurfaceContribution(data); !ContributionErrorIs(err, CodeComponentDuplicate) ||
		!strings.Contains(err.Error(), "outside.fetch") {
		t.Fatalf("service operation named outside.fetch error = %v", err)
	}
}

func TestSchemaDescribesDashboardHosts(t *testing.T) {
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
	hosts, ok := schema.Defs["dashboard"].Properties["hosts"]
	if !ok || hosts.MaxItems != outsidefetch.MaxHosts {
		t.Fatalf("dashboard hosts schema = %+v", hosts)
	}
	if hosts.Items.AdditionalProperties == nil || *hosts.Items.AdditionalProperties ||
		!slices.Equal(hosts.Items.Required, []string{"host", "reason"}) {
		t.Fatalf("dashboard host item schema is open or incomplete: %+v", hosts.Items)
	}
}

// fakeFetcher records what the runtime passes and answers with a fixed result.
type fakeFetcher struct {
	calls    []outsidefetch.Request
	response outsidefetch.Response
	err      error
}

func (f *fakeFetcher) Fetch(_ context.Context, request outsidefetch.Request) (outsidefetch.Response, error) {
	f.calls = append(f.calls, request)
	return f.response, f.err
}

func registeredHostsDashboard(t *testing.T, fetcher OutsideFetcher, reads []string, hosts ...map[string]any) (workspacesurface.RegisteredSurface, workspacesurface.Binding) {
	t.Helper()
	contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(func(document map[string]any) {
		if len(hosts) > 0 {
			withHosts(hosts...)(document)
		}
		if len(reads) > 0 {
			document["dashboard"].(map[string]any)["reads"] = reads
		}
	}))
	if err != nil {
		t.Fatal(err)
	}
	installed := installedDashboardPlugin(t, true)
	installed.WorkspaceSurfaces = contribution
	registry := workspacesurface.NewRegistry()
	lifecycle := NewSurfaceLifecycle(registry, nil)
	lifecycle.SetDashboardDataRuntime(&recordingDataRuntime{})
	lifecycle.SetOutsideFetcher(fetcher)
	if err := lifecycle.RegisterInstalled(installed); err != nil {
		t.Fatal(err)
	}
	surface, ok := registry.Surface(DashboardKey("dashboard-demo"))
	if !ok {
		t.Fatal("dashboard not registered")
	}
	binding, ok := registry.Binding(surface.Key)
	if !ok {
		t.Fatal("dashboard has no binding")
	}
	return surface, binding
}

func TestDashboardWithHostsGetsOutsideFetchBoundToItsOwnHosts(t *testing.T) {
	fetcher := &fakeFetcher{response: outsidefetch.Response{Status: 200, ContentType: "application/json", Body: `{"n":1}`}}
	surface, binding := registeredHostsDashboard(t, fetcher, []string{"workspace.tickets"}, host("api.example.com", "numbers"))
	want := []string{workspacedashboard.OpTasksList, outsidefetch.OperationID}
	if !slices.Equal(surface.Surface.OperationIDs, want) || surface.Surface.ConfirmationEnabled {
		t.Fatalf("operations = %v confirmation = %v", surface.Surface.OperationIDs, surface.Surface.ConfirmationEnabled)
	}
	operation := binding.Operations[outsidefetch.OperationID]
	expected := outsidefetch.Operation()
	if operation.Policy != workspacesurface.PolicyReadOnly || operation.MaxOutputBytes != expected.MaxOutputBytes ||
		string(operation.InputSchema) != string(expected.InputSchema) {
		t.Fatalf("outside.fetch policy = %+v", operation)
	}

	result, err := binding.Runtime.Invoke(t.Context(), workspacesurface.Invocation{
		Workspace: workspacesurface.WorkspaceContext{WorkspaceID: "ws-7"},
		Operation: outsidefetch.OperationID,
		Input:     json.RawMessage(`{"url":"https://api.example.com/v1","reuse_seconds":30}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if string(result.Output) != `{"status":200,"content_type":"application/json","body":"{\"n\":1}","reused":false}` {
		t.Fatalf("output = %s", result.Output)
	}
	if len(fetcher.calls) != 1 {
		t.Fatalf("fetcher calls = %d", len(fetcher.calls))
	}
	call := fetcher.calls[0]
	// Identity, version and hosts come from the registration; only the URL and
	// the reuse window come from the page.
	if call.PluginID != "dashboard-demo" || call.Version != "abc123" || call.WorkspaceID != "ws-7" ||
		!slices.Equal(call.Hosts, []string{"api.example.com"}) || call.URL != "https://api.example.com/v1" || call.ReuseSeconds != 30 {
		t.Fatalf("fetch request = %+v", call)
	}
	if err := workspacesurface.ValidateOperationOutput(operation, result.Output); err != nil {
		t.Fatalf("output does not match the schema: %v", err)
	}
}

func TestDashboardOutsideFetchKeepsTheFetchersCodes(t *testing.T) {
	fetcher := &fakeFetcher{err: &workspacesurface.OperationRefusal{Code: outsidefetch.CodeBlockedAddress, Message: "private"}}
	_, binding := registeredHostsDashboard(t, fetcher, nil, host("api.example.com", "numbers"))
	invoke := func() error {
		_, err := binding.Runtime.Invoke(t.Context(), workspacesurface.Invocation{
			Operation: outsidefetch.OperationID, Input: json.RawMessage(`{"url":"https://api.example.com/"}`),
		})
		return err
	}
	var refusal *workspacesurface.OperationRefusal
	if err := invoke(); !errors.As(err, &refusal) || refusal.Code != outsidefetch.CodeBlockedAddress {
		t.Fatalf("refusal = %v", err)
	}
	// Any other failure is reported as network_error, never passed through.
	fetcher.err = errors.New("dial tcp 10.0.0.4:443: secret detail")
	if err := invoke(); !errors.As(err, &refusal) || refusal.Code != outsidefetch.CodeNetworkError || strings.Contains(refusal.Message, "10.0.0.4") {
		t.Fatalf("other failure = %v", err)
	}
	// A body whose encoding cannot fit the operation output is too_large.
	fetcher.err = nil
	fetcher.response = outsidefetch.Response{Status: 200, ContentType: "text/plain", Body: strings.Repeat("\x01", outsidefetch.MaxResponseBytes)}
	if err := invoke(); !errors.As(err, &refusal) || refusal.Code != outsidefetch.CodeTooLarge {
		t.Fatalf("oversized output = %v", err)
	}
}

func TestDashboardWithoutHostsHasNoOutsideFetch(t *testing.T) {
	fetcher := &fakeFetcher{}
	surface, binding := registeredHostsDashboard(t, fetcher, []string{"workspace.tickets"})
	if slices.Contains(surface.Surface.OperationIDs, outsidefetch.OperationID) {
		t.Fatalf("operations = %v", surface.Surface.OperationIDs)
	}
	if _, ok := binding.Operations[outsidefetch.OperationID]; ok {
		t.Fatal("binding grants outside.fetch without hosts")
	}
	if _, err := binding.Runtime.Invoke(t.Context(), workspacesurface.Invocation{
		Operation: outsidefetch.OperationID, Input: json.RawMessage(`{"url":"https://api.example.com/"}`),
	}); err == nil || len(fetcher.calls) != 0 {
		t.Fatalf("outside.fetch ran without hosts: %v (calls %d)", err, len(fetcher.calls))
	}
}

// PRD 28 and 29, success metric 5: the install prompt lists every data group
// and host the manifest declares, and nothing else, and says plainly that the
// plugin can send what it reads to those hosts.
func TestTrustReportListsEveryHostAndSaysReadsCanBeSent(t *testing.T) {
	declared := []map[string]any{host("api.example.com", "streaming numbers for each song"), host("date.nager.at", "upcoming public holidays")}
	contribution, err := ParseSurfaceContribution(dashboardOnlyManifest(func(document map[string]any) {
		withHosts(declared...)(document)
		document["dashboard"].(map[string]any)["reads"] = []string{"home.projects", "workspace.tickets"}
	}))
	if err != nil {
		t.Fatal(err)
	}
	report := BuildTrustReport(PluginDescriptor{Name: "dashboard-demo", SourceFormat: FormatClaude, WorkspaceSurfaces: contribution})
	disclosure := report.Dashboard
	if disclosure == nil || !disclosure.SendsReads {
		t.Fatalf("disclosure = %+v", disclosure)
	}
	var hosts, reads []string
	for _, entry := range disclosure.Hosts {
		hosts = append(hosts, entry.Host+" — "+entry.Reason)
	}
	for _, group := range disclosure.Reads {
		reads = append(reads, group.ID)
	}
	if !slices.Equal(hosts, []string{"api.example.com — streaming numbers for each song", "date.nager.at — upcoming public holidays"}) ||
		!slices.Equal(reads, []string{"home.projects", "workspace.tickets"}) {
		t.Fatalf("hosts = %v reads = %v", hosts, reads)
	}
	text := report.String()
	for _, want := range []string{"Contacts these outside services", "api.example.com — streaming numbers for each song", DashboardSendsReadsNotice} {
		if !strings.Contains(text, want) {
			t.Fatalf("report text lacks %q:\n%s", want, text)
		}
	}

	// Hosts with nothing read: no warning about sending what it reads.
	quiet, err := ParseSurfaceContribution(dashboardOnlyManifest(withHosts(declared[0])))
	if err != nil {
		t.Fatal(err)
	}
	if d := BuildDashboardDisclosure(quiet); d == nil || d.SendsReads || len(d.Hosts) != 1 {
		t.Fatalf("hosts-only disclosure = %+v", d)
	}
	// Reads with no hosts: no hosts heading, no warning.
	readsOnly, err := ParseSurfaceContribution(dashboardOnlyManifest(func(document map[string]any) {
		document["dashboard"].(map[string]any)["reads"] = []string{"workspace.tickets"}
	}))
	if err != nil {
		t.Fatal(err)
	}
	if d := BuildDashboardDisclosure(readsOnly); d == nil || d.SendsReads || len(d.Hosts) != 0 {
		t.Fatalf("reads-only disclosure = %+v", d)
	}
	if text := BuildTrustReport(PluginDescriptor{Name: "x", SourceFormat: FormatClaude, WorkspaceSurfaces: readsOnly}).String(); strings.Contains(text, "outside services") {
		t.Fatalf("reads-only report mentions outside services:\n%s", text)
	}
}

// PRD 39: adding a host changes the trusted fingerprint, so an update that
// adds one asks again before it works.
func TestAddingAHostChangesTheTrustedFingerprint(t *testing.T) {
	before, err := ParseSurfaceContribution(dashboardOnlyManifest(withHosts(host("api.example.com", "numbers"))))
	if err != nil {
		t.Fatal(err)
	}
	after, err := ParseSurfaceContribution(dashboardOnlyManifest(withHosts(host("api.example.com", "numbers"), host("date.nager.at", "holidays"))))
	if err != nil {
		t.Fatal(err)
	}
	fingerprint := func(c *SurfaceContribution) string {
		return trustedComponentFingerprint(PluginDescriptor{Name: "dashboard-demo", Version: "0.1.0", SourceFormat: FormatClaude, WorkspaceSurfaces: c})
	}
	if fingerprint(before) == fingerprint(after) {
		t.Fatal("adding a host did not change the trusted fingerprint")
	}
}
