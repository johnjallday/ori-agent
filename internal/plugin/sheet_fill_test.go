package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

const sheetFillOperationJSON = `{
  "id": "sheet.fill",
  "input_schema": {
    "type": "object",
    "properties": {
      "schema_version": {"type": "integer", "minimum": 1, "maximum": 1},
      "columns": {"type": "array", "minItems": 1, "maxItems": 16, "items": {"type": "string", "minLength": 1, "maxLength": 64}},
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
    "required": ["schema_version", "columns", "max_file_bytes", "files"],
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
            "cells": {
              "type": "object",
              "properties": {
                "weight_kg": {"type": "number", "minimum": 1, "maximum": 960},
                "labels": {
                  "type": "object",
                  "properties": {
                    "items": {"type": "array", "maxItems": 128, "items": {"type": "string", "maxLength": 80}},
                    "left_out": {"type": "integer", "minimum": 0, "maximum": 1048576}
                  },
                  "required": ["items", "left_out"],
                  "additionalProperties": false
                }
              },
              "required": [],
              "additionalProperties": false
            }
          },
          "required": ["id", "result"],
          "additionalProperties": false
        }
      }
    },
    "required": ["schema_version", "files"],
    "additionalProperties": false
  },
  "max_output_bytes": 262144, "timeout_class": "long", "policy": "read_only", "scopes": []
}`

func sheetFillContributionJSON(t *testing.T, mutate func(root, fill, operation map[string]any)) []byte {
	t.Helper()
	var root map[string]any
	if err := json.Unmarshal(projectFactsContributionJSON(t, nil), &root); err != nil {
		t.Fatal(err)
	}
	delete(root, "project_facts")
	features := []any{}
	for _, feature := range root["requires_host_features"].([]any) {
		if feature != HostFeatureProjectFactsV1 {
			features = append(features, feature)
		}
	}
	root["requires_host_features"] = append(features, HostFeatureHomeSheetV1)
	var operation map[string]any
	if err := json.Unmarshal([]byte(sheetFillOperationJSON), &operation); err != nil {
		t.Fatal(err)
	}
	service := root["services"].([]any)[0].(map[string]any)
	operations := []any{operation}
	for _, existing := range service["operations"].([]any) {
		if existing.(map[string]any)["id"] != "project.facts.read" {
			operations = append(operations, existing)
		}
	}
	service["operations"] = operations
	fill := map[string]any{"schema_version": 1, "service_id": service["id"], "operation": "sheet.fill",
		"formats": []any{"zzfmt"}, "skill": "fill-skill",
		"home":    map[string]any{"provider_plugin_id": "home-package", "program_id": "some-home", "sheet_schema_version": 1},
		"columns": []any{"weight_kg", "labels"}}
	root["sheet_fill"] = fill
	if mutate != nil {
		mutate(root, fill, operation)
	}
	encoded, err := json.Marshal(root)
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}

func TestSheetFillIsAcceptedAndReported(t *testing.T) {
	contribution, err := ParseSurfaceContribution(sheetFillContributionJSON(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	installed := InstalledPlugin{Enabled: true, WorkspaceSurfaces: contribution}
	if !DeclaresSheetFill(installed) || SheetFillBatchFiles(installed) != 8 || DeclaresProjectFacts(installed) {
		t.Fatalf("fill = %+v", contribution.SheetFill)
	}
	ref := contribution.SheetFill
	if ref.Skill != "fill-skill" || ref.Home.ProgramID != "some-home" || !slices.Equal(ref.Columns, []string{"weight_kg", "labels"}) {
		t.Fatalf("ref = %+v", ref)
	}
	installed.Enabled = false
	if DeclaresSheetFill(installed) || SheetFillBatchFiles(installed) != 0 {
		t.Fatal("a disabled plugin still fills")
	}
	// The output limit bounds the batch.
	contribution.Services[0].Operations[0].MaxOutputBytes = 3 * SheetFillBytesPerFile
	if got := SheetFillBatchFiles(InstalledPlugin{Enabled: true, WorkspaceSurfaces: contribution}); got != 3 {
		t.Fatalf("batch = %d", got)
	}
}

func TestSheetFillInstallRefusals(t *testing.T) {
	for name, change := range map[string]func(root, fill, operation map[string]any){
		"without the feature": func(root, fill, _ map[string]any) {
			root["requires_host_features"] = []any{HostFeatureProjectFactsV1}
		},
		"an unknown key":       func(_, fill, _ map[string]any) { fill["extra"] = true },
		"another schema":       func(_, fill, _ map[string]any) { fill["schema_version"] = 2 },
		"no formats":           func(_, fill, _ map[string]any) { fill["formats"] = []any{} },
		"a duplicate format":   func(_, fill, _ map[string]any) { fill["formats"] = []any{"a", "a"} },
		"a path as a format":   func(_, fill, _ map[string]any) { fill["formats"] = []any{"/a"} },
		"no columns":           func(_, fill, _ map[string]any) { fill["columns"] = []any{} },
		"a duplicate column":   func(_, fill, _ map[string]any) { fill["columns"] = []any{"a", "a"} },
		"an uncanonical skill": func(_, fill, _ map[string]any) { fill["skill"] = "Fill Skill" },
		"no home":              func(_, fill, _ map[string]any) { fill["home"] = map[string]any{"sheet_schema_version": 1} },
		"another sheet schema": func(_, fill, _ map[string]any) { fill["home"].(map[string]any)["sheet_schema_version"] = 2 },
		"an unknown service":   func(_, fill, _ map[string]any) { fill["service_id"] = "nowhere" },
		"an unknown operation": func(_, fill, _ map[string]any) { fill["operation"] = "sheet.erase" },
		"a writing operation":  func(_, _, operation map[string]any) { operation["policy"] = "reversible" },
		"a quick operation":    func(_, _, operation map[string]any) { operation["timeout_class"] = "fast" },
		"too little output":    func(_, _, operation map[string]any) { operation["max_output_bytes"] = SheetFillBytesPerFile - 1 },
		"a scope":              func(_, _, operation map[string]any) { operation["scopes"] = []any{"workspace_project_read"} },
	} {
		_, err := ParseSurfaceContribution(sheetFillContributionJSON(t, change))
		var refused *ContributionError
		if !errors.As(err, &refused) {
			t.Errorf("%s was accepted: %v", name, err)
			continue
		}
		// Refused for what it says, not by something else in the manifest.
		feature := name == "without the feature" && refused.Code == CodeHostFeatureUnsupported && refused.Component == "manifest"
		unknown := name == "an unknown key" && refused.Component == "manifest"
		if !feature && !unknown && refused.Component != "sheet_fill" {
			t.Errorf("%s was refused elsewhere: %v", name, err)
		}
	}
	// Old and new may not be confused: an older host steps down instead of failing.
	data := sheetFillContributionJSON(t, nil)
	older := slices.DeleteFunc(HostFeatures(), func(feature string) bool { return feature == HostFeatureHomeSheetV1 })
	if err := requiredFeaturesKnown(data, older); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("an older host = %v, want host_feature_unsupported", err)
	}
}

// A manifest from before the feature is stored byte-identical: the new keys are
// omitted, so an installed release keeps its fingerprint.
func TestSheetKeysAreOmittedFromOlderManifests(t *testing.T) {
	contribution, err := ParseSurfaceContribution(projectFactsContributionJSON(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	home, err := ParseSurfaceContribution(projectCardContributionJSON(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range []any{contribution, home} {
		encoded, err := json.Marshal(value)
		if err != nil || strings.Contains(string(encoded), "sheet") {
			t.Fatalf("encoded = %s %v", encoded, err)
		}
	}
}

func TestProjectSheetRequiresTheFeatureAndIsInTheDigest(t *testing.T) {
	declare := func(features ...any) []byte {
		return projectCardContributionJSON(t, func(root, home, _ map[string]any) {
			root["requires_host_features"] = append(root["requires_host_features"].([]any), features...)
			home["project_sheet"] = map[string]any{"schema_version": 1, "columns": []any{
				map[string]any{"id": "heavy", "type": "flag", "consent_group": "details"}}}
		})
	}
	if _, err := ParseSurfaceContribution(declare()); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
		t.Fatalf("without the feature = %v", err)
	}
	contribution, err := ParseSurfaceContribution(declare(HostFeatureHomeSheetV1))
	if err != nil {
		t.Fatal(err)
	}
	home := contribution.AssistantProgramHomes[0]
	if home.ProjectSheet == nil || home.ProjectSheet.Columns[0].Type != homesheet.TypeFlag {
		t.Fatalf("sheet = %+v", home.ProjectSheet)
	}
	plain := projecttemplates.CloneAssistantProgramHome(home)
	plain.ProjectSheet = nil
	if projecttemplates.AssistantProgramHomeDigest(plain) == projecttemplates.AssistantProgramHomeDigest(home) {
		t.Fatal("the section does not change the declaration digest")
	}
	clone := projecttemplates.CloneAssistantProgramHome(home)
	clone.ProjectSheet.Columns[0].ID = "light"
	if home.ProjectSheet.Columns[0].ID != "heavy" {
		t.Fatal("the clone shares the section")
	}
	refused := projectCardContributionJSON(t, func(root, home, _ map[string]any) {
		root["requires_host_features"] = append(root["requires_host_features"].([]any), HostFeatureHomeSheetV1)
		home["project_sheet"] = map[string]any{"schema_version": 1, "columns": []any{
			map[string]any{"id": "when", "type": "date", "consent_group": "details"}}}
	})
	if _, err := ParseSurfaceContribution(refused); err == nil {
		t.Fatal("an unknown column type was installed")
	}
}

func TestSheetFillCallsTheDeclaredFillerWithItsLimits(t *testing.T) {
	const input = `{"schema_version":1,"columns":["weight_kg"],"max_file_bytes":33554432,"files":[{"id":0,"format":"zzfmt","path":"/work/One/One.zz","size":12}]}`
	process := &factsProcess{output: json.RawMessage(`{"schema_version":1,"files":[{"id":0,"result":"read","cells":{"weight_kg":120.5,"labels":{"items":["Kick"],"left_out":0}}}]}`)}
	contribution, err := ParseSurfaceContribution(sheetFillContributionJSON(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	installed := installedSurfacePlugin(t, true, true)
	installed.WorkspaceSurfaces = contribution
	lifecycle := NewSurfaceLifecycle(nil, workspacesurface.NewServiceManager(func(spec workspacesurface.ServiceSpec) workspacesurface.ServiceProcess {
		process.specs = append(process.specs, spec)
		return process
	}))
	output, err := lifecycle.SheetFill(context.Background(), installed, json.RawMessage(input))
	if err != nil || !strings.Contains(string(output), `"weight_kg":120.5`) {
		t.Fatalf("output = %s %v", output, err)
	}
	if _, err := lifecycle.SheetFill(context.Background(), installed, json.RawMessage(`{"schema_version":1}`)); err == nil {
		t.Fatal("an input outside the declared schema was sent")
	}
	process.output = json.RawMessage(`{"schema_version":1,"files":[{"id":0,"result":"read","cells":{"shape":"round"}}]}`)
	if _, err := lifecycle.SheetFill(context.Background(), installed, json.RawMessage(input)); err == nil {
		t.Fatal("an undeclared column was returned")
	}
	if _, err := (*SurfaceLifecycle)(nil).SheetFill(context.Background(), installed, json.RawMessage(input)); !errors.Is(err, ErrSheetFillUnavailable) {
		t.Fatalf("no lifecycle: %v", err)
	}
	installed.Enabled = false
	if _, err := lifecycle.SheetFill(context.Background(), installed, json.RawMessage(input)); !errors.Is(err, ErrSheetFillUnavailable) {
		t.Fatalf("disabled: %v", err)
	}
}
