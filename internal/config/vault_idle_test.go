package config

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestVaultIdleTimeReadsAnUnusableValueAsFifteenMinutes(t *testing.T) {
	for name, tc := range map[string]struct {
		file string
		want time.Duration
	}{
		"no value":         {`{}`, 15 * time.Minute},
		"null":             {`{"vault_idle":null}`, 15 * time.Minute},
		"zero":             {`{"vault_idle":0}`, 15 * time.Minute},
		"empty":            {`{"vault_idle":""}`, 15 * time.Minute},
		"negative":         {`{"vault_idle":-5}`, 15 * time.Minute},
		"a fraction":       {`{"vault_idle":0.5}`, 15 * time.Minute},
		"too long":         {`{"vault_idle":1441}`, 15 * time.Minute},
		"past any number":  {`{"vault_idle":99999999999999999999}`, 15 * time.Minute},
		"another word":     {`{"vault_idle":"Never!"}`, 15 * time.Minute},
		"a list":           {`{"vault_idle":[1]}`, 15 * time.Minute},
		"an object":        {`{"vault_idle":{"minutes":1}}`, 15 * time.Minute},
		"a yes":            {`{"vault_idle":true}`, 15 * time.Minute},
		"one minute":       {`{"vault_idle":"1"}`, time.Minute},
		"a plain number":   {`{"vault_idle":30}`, 30 * time.Minute},
		"the longest":      {`{"vault_idle":"1440"}`, 24 * time.Hour},
		"the person's own": {`{"vault_idle":"never"}`, 0},
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "settings.json")
			if err := os.WriteFile(path, []byte(tc.file[:len(tc.file)-1]+comma(tc.file)+`"vault_root":"/kept"}`), 0o600); err != nil {
				t.Fatal(err)
			}
			manager := NewManager(path)
			if err := manager.Load(); err != nil {
				t.Fatalf("the settings do not load: %v", err)
			}
			if got := manager.GetVaultIdleTime(); got != tc.want {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
			if manager.GetVaultRoot() != "/kept" {
				t.Fatal("another setting was lost")
			}
		})
	}
}

func comma(object string) string {
	if object == "{}" {
		return ""
	}
	return ","
}

func TestVaultIdleTimeIsKeptAndRefusesWhatCannotBeUsed(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	manager := NewManager(path)
	for _, idle := range []time.Duration{time.Minute, 0, time.Hour} {
		if err := manager.SaveVaultIdleTime(idle); err != nil {
			t.Fatal(err)
		}
		again := NewManager(path)
		if err := again.Load(); err != nil {
			t.Fatal(err)
		}
		if got := again.GetVaultIdleTime(); got != idle || manager.GetVaultIdleTime() != idle {
			t.Fatalf("saved %v, read back %v", idle, got)
		}
	}
	for _, idle := range []time.Duration{-time.Minute, time.Second, 90 * time.Second, 25 * time.Hour} {
		if err := manager.SaveVaultIdleTime(idle); err == nil || manager.GetVaultIdleTime() != time.Hour {
			t.Fatalf("%v was taken", idle)
		}
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := manager.SaveVaultIdleTime(0); err == nil || manager.GetVaultIdleTime() != time.Hour {
		t.Fatalf("a choice that could not be saved holds: %v, %v", manager.GetVaultIdleTime(), err)
	}
}
