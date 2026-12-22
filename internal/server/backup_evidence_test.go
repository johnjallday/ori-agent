package server

import (
	"testing"

	"github.com/johnjallday/ori-agent/internal/backuprecovery"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
)

func TestBackupEvidenceFromFact(t *testing.T) {
	if got := backupEvidenceFromFact(nil); got.OwnFolder {
		t.Fatal("no fact read as a folder", got)
	}
	for name, c := range map[string]struct {
		fact    dailybrief.ProtectionFact
		unknown bool
	}{
		"fresh":                {dailybrief.ProtectionFact{State: backuprecovery.CoverageCovered, Fresh: true}, false},
		"overdue":              {dailybrief.ProtectionFact{State: backuprecovery.CoverageCovered, Overdue: true}, false},
		"not covered":          {dailybrief.ProtectionFact{State: backuprecovery.CoverageNotCovered}, false},
		"unknown":              {dailybrief.ProtectionFact{State: backuprecovery.CoverageUnknown}, true},
		"a folder went unread": {dailybrief.ProtectionFact{State: backuprecovery.CoverageCovered}, true},
	} {
		got := backupEvidenceFromFact(&c.fact)
		if !got.OwnFolder || got.Unknown != c.unknown || got.Fresh != c.fact.Fresh || got.Overdue != c.fact.Overdue {
			t.Errorf("%s: %+v", name, got)
		}
	}
}
