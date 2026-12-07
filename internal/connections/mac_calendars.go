package connections

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// MacCalendarsFileName is the file, under the data dir's connections folder,
// that holds each user's connection to the calendars on this Mac. Settings
// reset names the same path (internal/settingsreset).
const MacCalendarsFileName = "mac-calendars.json"

// macCalendarsVersion is the file's format version.
const macCalendarsVersion = 1

// MacCalendarConnection is one user's connection to the calendars on this Mac:
// which calendars they ticked and when they connected. Calendar IDs and the
// macOS permission belong to this Mac, so the record lives only in Ori's data
// dir: never in a workspace, never in the Workspace Directory, never anywhere
// that is copied to another machine.
type MacCalendarConnection struct {
	CalendarIDs []string  `json:"calendar_ids"`
	ConnectedAt time.Time `json:"connected_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type macCalendarsFile struct {
	Version     int                              `json:"version"`
	Connections map[string]MacCalendarConnection `json:"connections"`
}

// MacCalendarStore keeps the connections to the calendars on this Mac, one per
// user, in one small JSON file in the data dir.
type MacCalendarStore struct {
	mu   sync.Mutex
	path string
}

// NewMacCalendarStore returns a store rooted at dataDir.
func NewMacCalendarStore(dataDir string) *MacCalendarStore {
	return &MacCalendarStore{path: filepath.Join(dataDir, "connections", MacCalendarsFileName)}
}

// PersistencePath reports the file without reading it.
func (s *MacCalendarStore) PersistencePath() string { return s.path }

// Get returns userID's connection. ok is false when the user has none.
func (s *MacCalendarStore) Get(userID string) (MacCalendarConnection, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	file, err := s.read()
	if err != nil {
		return MacCalendarConnection{}, false, err
	}
	conn, ok := file.Connections[macCalendarsKey(userID)]
	if !ok {
		return MacCalendarConnection{}, false, nil
	}
	conn.CalendarIDs = slices.Clone(conn.CalendarIDs)
	return conn, true, nil
}

// Save stores userID's ticked calendars. The first save records when the user
// connected; a later one (the ticks changed) keeps that time. At least one
// calendar must be ticked.
func (s *MacCalendarStore) Save(userID string, calendarIDs []string, now time.Time) (MacCalendarConnection, error) {
	ids := cleanCalendarIDs(calendarIDs)
	if len(ids) == 0 {
		return MacCalendarConnection{}, errors.New("connections: at least one calendar must be ticked")
	}
	now = now.UTC()

	s.mu.Lock()
	defer s.mu.Unlock()
	file, err := s.read()
	if err != nil {
		return MacCalendarConnection{}, err
	}
	key := macCalendarsKey(userID)
	conn, existed := file.Connections[key]
	if !existed || conn.ConnectedAt.IsZero() {
		conn.ConnectedAt = now
	}
	conn.CalendarIDs = ids
	conn.UpdatedAt = now
	file.Connections[key] = conn
	if err := s.write(file); err != nil {
		return MacCalendarConnection{}, err
	}
	conn.CalendarIDs = slices.Clone(ids)
	return conn, nil
}

// Delete removes userID's connection. Removing one that does not exist is not
// an error. The file goes away with the last connection.
func (s *MacCalendarStore) Delete(userID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	file, err := s.read()
	if err != nil {
		return err
	}
	key := macCalendarsKey(userID)
	if _, ok := file.Connections[key]; !ok {
		return nil
	}
	delete(file.Connections, key)
	if len(file.Connections) == 0 {
		if err := os.Remove(s.path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("remove mac calendar connections: %w", err)
		}
		return nil
	}
	return s.write(file)
}

func (s *MacCalendarStore) read() (macCalendarsFile, error) {
	file := macCalendarsFile{Version: macCalendarsVersion, Connections: map[string]MacCalendarConnection{}}
	data, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return file, nil
	}
	if err != nil {
		return file, fmt.Errorf("read mac calendar connections: %w", err)
	}
	if err := json.Unmarshal(data, &file); err != nil {
		return file, fmt.Errorf("decode mac calendar connections: %w", err)
	}
	if file.Connections == nil {
		file.Connections = map[string]MacCalendarConnection{}
	}
	return file, nil
}

// write commits the file atomically (temp file + rename) with owner-only
// permissions.
func (s *MacCalendarStore) write(file macCalendarsFile) error {
	file.Version = macCalendarsVersion
	data, err := json.MarshalIndent(file, "", "  ")
	if err != nil {
		return fmt.Errorf("encode mac calendar connections: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o750); err != nil {
		return fmt.Errorf("create connection dir: %w", err)
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return fmt.Errorf("write mac calendar connections: %w", err)
	}
	if err := os.Rename(tmp, s.path); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("commit mac calendar connections: %w", err)
	}
	return nil
}

// macCalendarsKey is the user's key in the file. An empty user is the local
// single user, and the key ignores case, the way workspace ownership does.
func macCalendarsKey(userID string) string {
	key := strings.ToLower(strings.TrimSpace(userID))
	if key == "" {
		return "local"
	}
	return key
}

// cleanCalendarIDs trims, drops empty and repeated IDs, and keeps the order.
func cleanCalendarIDs(ids []string) []string {
	out := make([]string, 0, len(ids))
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out
}
