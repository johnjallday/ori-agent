package vault

import (
	"errors"
	"strings"

	"github.com/johnjallday/ori-agent/internal/mackeychain"
)

const (
	darwinKeychainService = "ori-agent"

	// The entries stay with security(1), as writer and reader, in every build.
	// An entry Ori made by calling the Keychain itself would answer only that
	// one build: docs/MACOS_SIGNING.md, "The Keychain is not protected by
	// signing".
	darwinKeychainMessage = "Kept in the macOS Keychain through the security tool. Other programs run by this Mac user can read these entries, and macOS does not ask: an entry only Ori could read would stop answering Ori after every update."
)

// errDarwinKeychainWrite replaces an error whose text repeats the value.
var errDarwinKeychainWrite = errors.New("vault: macOS Keychain refused the write")

type darwinKeychainStore struct {
	runner    commandRunner
	namespace string
}

func newDarwinKeychainStore(runner commandRunner, namespace string) SecretStore {
	return &darwinKeychainStore{runner: runner, namespace: namespace}
}

func (s *darwinKeychainStore) Get(key SecretKey) (string, error) {
	output, err := s.runner.Run("", "security", "find-generic-password", "-s", darwinKeychainService, "-a", s.account(key), "-w")
	if err != nil {
		if isDarwinSecretNotFoundError(err) {
			return "", ErrSecretNotFound
		}
		return "", err
	}
	return strings.TrimSpace(string(output)), nil
}

func (s *darwinKeychainStore) Set(key SecretKey, value string) error {
	value = strings.TrimSpace(value)
	if value == "" {
		return s.Delete(key)
	}
	line, err := mackeychain.AddCommand(darwinKeychainService, s.account(key), value)
	if err != nil {
		return err
	}
	if _, err := s.runner.Run(line, "security", "-i"); err != nil {
		if mackeychain.SafeOutput(err.Error(), value) == "" {
			return errDarwinKeychainWrite
		}
		return err
	}
	return nil
}

func (s *darwinKeychainStore) Delete(key SecretKey) error {
	_, err := s.runner.Run("", "security", "delete-generic-password", "-s", darwinKeychainService, "-a", s.account(key))
	if isDarwinSecretNotFoundError(err) {
		return nil
	}
	return err
}

func isDarwinSecretNotFoundError(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "could not be found") || strings.Contains(message, "could not find")
}

func (s *darwinKeychainStore) Status() StoreStatus {
	return StoreStatus{
		Backend:   BackendDarwinKeychain,
		Available: true,
		Writable:  true,
		Locked:    false,
		Message:   darwinKeychainMessage,
	}
}

func (s *darwinKeychainStore) account(key SecretKey) string {
	return s.namespace + ":" + string(key)
}
