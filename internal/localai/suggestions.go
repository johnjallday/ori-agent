package localai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/device"
	"github.com/johnjallday/ori-agent/internal/logger"
)

const (
	// suggestionsURL is the one address the list is fetched from. It is fixed
	// here: nothing a person, a request or a setting says changes it.
	suggestionsURL = "https://raw.githubusercontent.com/johnjallday/ori-agent/main/" + device.LocalModelsFile
	// SuggestionsFile, in the data directory, keeps when Ori last asked and
	// what it got.
	SuggestionsFile = "local_model_suggestions.json"

	suggestionsEvery   = 24 * time.Hour
	suggestionsTimeout = 5 * time.Second
	suggestionsMaxSize = 64 << 10
)

// Suggestions is the list of models Ori suggests now: the one it fetched in the
// last day, or the one it carries.
type Suggestions struct {
	path   string
	client *http.Client
	now    func() time.Time
	mu     sync.Mutex // one refresh at a time; the next one finds its record
}

// suggestionsRecord is SuggestionsFile. List is missing when the attempt
// brought nothing Ori can use.
type suggestionsRecord struct {
	AttemptedAt time.Time       `json:"attempted_at"`
	List        json.RawMessage `json:"list,omitempty"`
}

// NewSuggestions keeps its record in dataDir. A nil transport is Go's own.
func NewSuggestions(dataDir string, transport http.RoundTripper) *Suggestions {
	return &Suggestions{
		path: filepath.Join(dataDir, SuggestionsFile),
		client: &http.Client{
			Transport:     transport,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		now: time.Now,
	}
}

// Current is the list that holds now. It asks nobody.
func (s *Suggestions) Current() device.LocalModels {
	if record, err := s.read(); err == nil && s.holds(record) && len(record.List) > 0 {
		// Checked again: the file could have been changed since.
		if models, err := device.ParseLocalModels(record.List); err == nil {
			return models
		}
	}
	return device.CarriedLocalModels()
}

// Refresh fetches the list, for a person who just opened the local choice. It
// asks once a day at most, and an attempt that failed is that day's too. It
// reports nothing: whatever goes wrong, Current has a list.
func (s *Suggestions) Refresh(ctx context.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, err := s.read()
	if err != nil || s.holds(record) {
		return
	}
	// Kept before Ori asks, so that a restart half way does not ask again. An
	// attempt that cannot be kept is not made.
	record = suggestionsRecord{AttemptedAt: s.now()}
	if err := s.write(record); err != nil {
		logger.Warn("Could not keep when the model suggestions were asked for", logger.Fields{"error": err.Error()})
		return
	}
	// A page that closes meanwhile does not use up the day's attempt.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), suggestionsTimeout)
	defer cancel()
	list, err := s.fetch(ctx)
	if err == nil {
		record.List = list
		err = s.write(record)
	}
	if err != nil {
		logger.Info("Using the model suggestions Ori carries", logger.Fields{"reason": err.Error()})
	}
}

// fetch asks for the file as anybody would: nothing in the request is about the
// person, this computer or this Ori.
func (s *Suggestions) fetch(ctx context.Context) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, suggestionsURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "ori-agent")
	// Go asks a second time when a connection it kept turns out closed.
	req.Close = true
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, suggestionsMaxSize+1))
	if err != nil {
		return nil, err
	}
	if len(data) > suggestionsMaxSize {
		return nil, errors.New("the list is too large")
	}
	if _, err := device.ParseLocalModels(data); err != nil {
		return nil, err
	}
	return data, nil
}

// holds tells whether the day of that attempt is still running. A clock that
// was set back a little changes nothing; one that was far ahead does not keep
// Ori from asking.
func (s *Suggestions) holds(record suggestionsRecord) bool {
	return s.now().Sub(record.AttemptedAt).Abs() < suggestionsEvery
}

// read answers with an empty record when there is none, or none that makes sense.
func (s *Suggestions) read() (suggestionsRecord, error) {
	data, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return suggestionsRecord{}, nil
	}
	if err != nil {
		return suggestionsRecord{}, err
	}
	var record suggestionsRecord
	if json.Unmarshal(data, &record) != nil {
		return suggestionsRecord{}, nil
	}
	return record, nil
}

func (s *Suggestions) write(record suggestionsRecord) error {
	data, err := json.Marshal(record)
	if err != nil {
		return err
	}
	// Renamed into place, so that Current never reads half a file.
	file, err := os.CreateTemp(filepath.Dir(s.path), "."+SuggestionsFile+"-*")
	if err != nil {
		return err
	}
	_, err = file.Write(data)
	if err = errors.Join(err, file.Close()); err == nil {
		err = os.Rename(file.Name(), s.path)
	}
	if err != nil {
		_ = os.Remove(file.Name())
	}
	return err
}
