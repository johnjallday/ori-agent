//go:build darwin && cgo

package main

import (
	"encoding/json"
	"strings"
	"testing"
)

// The reads write every flag (subscribed, birthdays, all_day, recurring,
// canceled, self) through oriBool. A boxed C comparison is a number, written as
// 1 or 0, and Go refuses to decode a number into a bool: on a real Mac that
// made every calendar list, and every day with an event, unreadable while the
// fake store's tests passed.
func TestFlagsAreWrittenAsJSONBooleans(t *testing.T) {
	raw := boolProbe()
	if raw == nil {
		t.Fatal("the probe wrote nothing")
	}
	if strings.ContainsAny(string(raw), "01") {
		t.Fatalf("flags written as numbers: %s", raw)
	}
	var got struct {
		Comparison bool `json:"comparison"`
		LogicalOr  bool `json:"logical_or"`
		Property   bool `json:"property"`
	}
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("flags do not decode as bools: %v (%s)", err, raw)
	}
	if !got.Comparison || got.LogicalOr || got.Property {
		t.Fatalf("flags = %+v, want comparison true, logical_or false, property false (%s)", got, raw)
	}
}
