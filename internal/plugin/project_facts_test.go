package plugin

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// assistant-reads-projects 4.1, 4.2: an app plugin's project reader, declared
// in its manifest and called by the host for the files the host names.

// projectFactsOperationJSON is the reader operation the cross-repository
// contract describes (tasks/companion-reaper-plugin-assistant-reads-projects.md):
// a batch of files the host resolved in, one bounded result per file out.
const projectFactsOperationJSON = `{
  "id": "project.facts.read",
  "input_schema": {
    "type": "object",
    "properties": {
      "schema_version": {"type": "integer", "minimum": 1, "maximum": 1},
      "names": {"type": "boolean"},
      "max_file_bytes": {"type": "integer", "minimum": 1, "maximum": 33554432},
      "files": {
        "type": "array", "minItems": 1, "maxItems": 8,
        "items": {
          "type": "object",
          "properties": {
            "id": {"type": "integer", "minimum": 0, "maximum": 7},
            "format": {"type": "string", "minLength": 1, "maxLength": 64},
            "path": {"type": "string", "minLength": 1, "maxLength": 4096},
            "size": {"type": "integer", "minimum": 0}
          },
          "required": ["id", "format", "path", "size"],
          "additionalProperties": false
        }
      }
    },
    "required": ["schema_version", "names", "max_file_bytes", "files"],
    "additionalProperties": false
  },
  "output_schema": {
    "type": "object",
    "properties": {
      "schema_version": {"type": "integer", "minimum": 1, "maximum": 1},
      "files": {
        "type": "array", "maxItems": 8,
        "items": {
          "type": "object",
          "properties": {
            "id": {"type": "integer", "minimum": 0, "maximum": 7},
            "result": {"type": "string", "enum": ["read", "too_large", "unreadable", "failed"], "maxLength": 16},
            "tempo_bpm": {"type": "number", "minimum": 0, "maximum": 960},
            "tempo_varies": {"type": "boolean"},
            "length_seconds": {"type": "number", "minimum": 0, "maximum": 360000},
            "track_count": {"type": "integer", "minimum": 0, "maximum": 10000},
            "tracks": {"type": "array", "maxItems": 128, "items": {"type": "string", "minLength": 1, "maxLength": 80}},
            "tracks_left_out": {"type": "integer", "minimum": 0, "maximum": 1048576},
            "markers": {
              "type": "array", "maxItems": 128,
              "items": {
                "type": "object",
                "properties": {
                  "name": {"type": "string", "maxLength": 80},
                  "at": {"type": "number", "minimum": 0, "maximum": 360000},
                  "end": {"type": "number", "minimum": 0, "maximum": 360000}
                },
                "required": ["at"],
                "additionalProperties": false
              }
            },
            "markers_left_out": {"type": "integer", "minimum": 0, "maximum": 1048576}
          },
          "required": ["id", "result"],
          "additionalProperties": false
        }
      }
    },
    "required": ["schema_version", "files"],
    "additionalProperties": false
  },
  "max_output_bytes": 262144,
  "timeout_class": "long",
  "policy": "read_only",
  "scopes": []
}`

// projectFactsContributionJSON is the canonical fixture as an app plugin that
// declares a project reader for the made-up format "zzfmt".
func projectFactsContributionJSON(t *testing.T, mutate func(root map[string]any)) []byte {
	t.Helper()
	var root map[string]any
	if err := json.Unmarshal(canonicalSurfaceFixture(t), &root); err != nil {
		t.Fatal(err)
	}
	var operation map[string]any
	if err := json.Unmarshal([]byte(projectFactsOperationJSON), &operation); err != nil {
		t.Fatal(err)
	}
	service := root["services"].([]any)[0].(map[string]any)
	service["operations"] = append(service["operations"].([]any), operation)
	features, _ := root["requires_host_features"].([]any)
	root["requires_host_features"] = append(features, HostFeatureProjectFactsV1)
	root["project_facts"] = map[string]any{"service_id": "demo-service", "operation": "project.facts.read", "formats": []any{"zzfmt"}}
	if mutate != nil {
		mutate(root)
	}
	encoded, err := json.Marshal(root)
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}

// readerOperation is the reader operation inside a mutated fixture's root.
func readerOperation(root map[string]any) map[string]any {
	for _, raw := range root["services"].([]any)[0].(map[string]any)["operations"].([]any) {
		if operation := raw.(map[string]any); operation["id"] == "project.facts.read" {
			return operation
		}
	}
	return nil
}

// A release of before the sheet still loads, with the key it declares; nothing
// calls what it names.
func TestProjectFactsReferenceIsAccepted(t *testing.T) {
	contribution, err := ParseSurfaceContribution(projectFactsContributionJSON(t, nil))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	ref := contribution.ProjectFacts
	if ref == nil || ref.ServiceID != "demo-service" || ref.Operation != "project.facts.read" || !slices.Equal(ref.Formats, []string{"zzfmt"}) {
		t.Fatalf("reader reference = %+v", ref)
	}
	// A plugin that names no reader is unchanged.
	plain, err := ParseSurfaceContribution(canonicalSurfaceFixture(t))
	if err != nil || plain.ProjectFacts != nil {
		t.Fatalf("canonical fixture reader = %+v err = %v", plain.ProjectFacts, err)
	}
	if encoded, _ := json.Marshal(plain); strings.Contains(string(encoded), "project_facts") {
		t.Fatalf("a plugin without the key encodes it: %s", encoded)
	}
}

func TestProjectFactsReferenceFailsClosed(t *testing.T) {
	ref := func(root map[string]any) map[string]any { return root["project_facts"].(map[string]any) }
	tests := map[string]struct {
		mutate func(root map[string]any)
		code   ContributionErrorCode
	}{
		"feature omitted": {func(root map[string]any) {
			features := root["requires_host_features"].([]any)
			root["requires_host_features"] = features[:len(features)-1]
		}, CodeHostFeatureUnsupported},
		"unknown service":   {func(root map[string]any) { ref(root)["service_id"] = "other-service" }, CodeComponentUnknown},
		"unknown operation": {func(root map[string]any) { ref(root)["operation"] = "project.facts.write" }, CodeComponentUnknown},
		// Reading never changes anything: an operation that can is refused.
		"not read_only":       {func(root map[string]any) { ref(root)["operation"] = "runtime.repair" }, CodeOperationPolicyInvalid},
		"not the long class":  {func(root map[string]any) { readerOperation(root)["timeout_class"] = "fast" }, CodeContributionInvalid},
		"too little output":   {func(root map[string]any) { readerOperation(root)["max_output_bytes"] = 32767 }, CodeContributionInvalid},
		"asks for a scope":    {func(root map[string]any) { readerOperation(root)["scopes"] = []any{"workspace_project_read"} }, CodeContributionInvalid},
		"no formats":          {func(root map[string]any) { ref(root)["formats"] = []any{} }, CodeContributionInvalid},
		"a repeated format":   {func(root map[string]any) { ref(root)["formats"] = []any{"zzfmt", "zzfmt"} }, CodeContributionInvalid},
		"an extension":        {func(root map[string]any) { ref(root)["formats"] = []any{".zz"} }, CodeContributionInvalid},
		"nine formats":        {func(root map[string]any) { ref(root)["formats"] = []any{"a", "b", "c", "d", "e", "f", "g", "h", "i"} }, CodeContributionInvalid},
		"unknown key":         {func(root map[string]any) { ref(root)["path"] = "/Applications" }, CodeContributionInvalid},
		"formats not a list":  {func(root map[string]any) { ref(root)["formats"] = "zzfmt" }, CodeContributionInvalid},
		"formats omitted":     {func(root map[string]any) { delete(ref(root), "formats") }, CodeContributionInvalid},
		"empty declaration":   {func(root map[string]any) { root["project_facts"] = map[string]any{} }, CodeContributionInvalid},
		"reader named by GUI": {func(root map[string]any) { ref(root)["operation"] = "" }, CodeComponentUnknown},
	}
	for name, tc := range tests {
		t.Run(name, func(t *testing.T) {
			_, err := ParseSurfaceContribution(projectFactsContributionJSON(t, tc.mutate))
			var contributionErr *ContributionError
			if !errors.As(err, &contributionErr) || contributionErr.Code != tc.code {
				t.Fatalf("err = %v, want %s", err, tc.code)
			}
		})
	}
}

// An older host is refused before install, and a release that needs a feature
// this host lacks reads as "needs a newer host" even when it also carries a key
// this host has never heard of, so the resolver steps down to an older release.
func TestProjectFactsNeedsANewerHostOnAnOlderOne(t *testing.T) {
	contribution, err := ParseSurfaceContribution(projectFactsContributionJSON(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	older := slices.DeleteFunc(HostFeatures(), func(feature string) bool { return feature == HostFeatureProjectFactsV1 })
	if err := contribution.ValidateForHost(SurfaceProtocolVersion, older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("older host = %v", err)
	}
	future := projectFactsContributionJSON(t, func(root map[string]any) {
		root["requires_host_features"] = append(root["requires_host_features"].([]any), "future_feature_v1")
		root["future_key"] = map[string]any{"anything": true}
	})
	if _, err := ParseSurfaceContribution(future); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("a release needing a newer host = %v, want host feature unsupported", err)
	}
	// An unknown key with only known features is still a broken manifest.
	broken := projectFactsContributionJSON(t, func(root map[string]any) { root["future_key"] = true })
	if _, err := ParseSurfaceContribution(broken); !ContributionErrorIs(err, CodeContributionInvalid) {
		t.Fatalf("an unknown key = %v, want invalid", err)
	}
}

func TestProjectFactsSchemaListsTheFeatureAndTheKey(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("schema", "workspace-surface-v1.schema.json"))
	if err != nil {
		t.Fatal(err)
	}
	var schema struct {
		Properties map[string]struct {
			Items struct {
				Enum []string `json:"enum"`
			} `json:"items"`
		} `json:"properties"`
		Defs map[string]json.RawMessage `json:"$defs"`
	}
	if err := json.Unmarshal(data, &schema); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(schema.Properties["requires_host_features"].Items.Enum, HostFeatures()) {
		t.Fatalf("schema features %v, host features %v", schema.Properties["requires_host_features"].Items.Enum, HostFeatures())
	}
	if _, ok := schema.Properties["project_facts"]; !ok || schema.Defs["projectFacts"] == nil {
		t.Fatal("the schema does not describe project_facts")
	}
}
