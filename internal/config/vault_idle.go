package config

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// DefaultVaultIdleTime is how long a browser may go without using a vault
// before its password is asked for again, until the person chooses otherwise.
const DefaultVaultIdleTime = 15 * time.Minute

// MaxVaultIdleMinutes is the longest time that can be chosen short of never.
const MaxVaultIdleMinutes = 24 * 60

const vaultIdleNever = "never"

// VaultIdleSetting is the saved choice: a number of whole minutes, "never", or
// empty when nothing was chosen. Never is a word and not zero, so that a value
// that is missing, damaged or left at zero cannot switch the idle time off.
type VaultIdleSetting string

// UnmarshalJSON accepts anything. A value that cannot be used reads as no
// choice, and does not stop the rest of the settings from loading.
func (v *VaultIdleSetting) UnmarshalJSON(data []byte) error {
	*v = ""
	text := strings.TrimSpace(string(data))
	var quoted string
	if json.Unmarshal(data, &quoted) == nil {
		text = quoted
	}
	if text == vaultIdleNever {
		*v = vaultIdleNever
	} else if minutes, err := strconv.Atoi(text); err == nil && validVaultIdleMinutes(minutes) {
		*v = VaultIdleSetting(strconv.Itoa(minutes))
	}
	return nil
}

// Duration is the idle time the choice stands for. Zero is never.
func (v VaultIdleSetting) Duration() time.Duration {
	if v == vaultIdleNever {
		return 0
	}
	if minutes, err := strconv.Atoi(string(v)); err == nil && validVaultIdleMinutes(minutes) {
		return time.Duration(minutes) * time.Minute
	}
	return DefaultVaultIdleTime
}

func validVaultIdleMinutes(minutes int) bool {
	return minutes >= 1 && minutes <= MaxVaultIdleMinutes
}

// GetVaultIdleTime returns how long a browser may go without using a vault
// before its password is asked for again. Zero is never.
func (m *Manager) GetVaultIdleTime() time.Duration {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.settings.VaultIdle.Duration()
}

// SaveVaultIdleTime saves the person's choice. Zero is never. A choice that
// cannot be saved is not kept in memory either.
func (m *Manager) SaveVaultIdleTime(idle time.Duration) error {
	choice := VaultIdleSetting(vaultIdleNever)
	if idle != 0 {
		minutes := int(idle / time.Minute)
		if idle%time.Minute != 0 || !validVaultIdleMinutes(minutes) {
			return fmt.Errorf("vault idle time must be 1 to %d whole minutes, or never", MaxVaultIdleMinutes)
		}
		choice = VaultIdleSetting(strconv.Itoa(minutes))
	}
	m.mu.Lock()
	previous := m.settings.VaultIdle
	m.settings.VaultIdle = choice
	m.mu.Unlock()
	if err := m.Save(); err != nil {
		m.mu.Lock()
		m.settings.VaultIdle = previous
		m.mu.Unlock()
		return err
	}
	return nil
}
