package standin

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
)

// kept is what the real Beeper also remembers when it is closed and opened.
type kept struct {
	Clients map[string]string
	Tokens  []*Token
	Sent    []Sent
}

// Save writes what the stand-in remembers to a file.
func (b *Beeper) Save(path string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	data, err := json.Marshal(kept{Clients: b.clients, Tokens: b.tokens, Sent: b.sent})
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o600)
}

// Load reads what Save wrote. A file that is not there is a first start.
func (b *Beeper) Load(path string) error {
	data, err := os.ReadFile(path) // #nosec G304 -- the demo's own file, named by who starts it
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var was kept
	if err := json.Unmarshal(data, &was); err != nil {
		return err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if was.Clients != nil {
		b.clients = was.Clients
	}
	b.tokens, b.sent = was.Tokens, was.Sent
	return nil
}
