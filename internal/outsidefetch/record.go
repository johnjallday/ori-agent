package outsidefetch

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/logger"
)

// The request record (plugin dashboards PRD 37, 38). Ori writes one entry for
// every outside request that reaches its one outbound point, sent or refused.
// An entry never holds a key, a query string, a response body or headers.
const (
	// MaxRecorded is how many entries the plugin's details page shows.
	MaxRecorded = 200
	// recordCompactAt is when a plugin's file is cut back to MaxRecorded, so
	// each file stays bounded without a rewrite on every request.
	recordCompactAt = 2 * MaxRecorded
	maxRecordPath   = 300
)

// RecordEntry is one outside request a plugin's page asked for.
type RecordEntry struct {
	At          time.Time `json:"at"`
	PluginID    string    `json:"plugin_id"`
	WorkspaceID string    `json:"workspace_id"`
	Host        string    `json:"host"`
	// Path is the address's path without its query string or fragment.
	Path string `json:"path"`
	// Status is the host's HTTP status when it answered; Code is Ori's fixed
	// refusal code otherwise. Exactly one is set.
	Status int    `json:"status,omitempty"`
	Code   string `json:"code,omitempty"`
	// Size is the length of the body passed to the page, in bytes.
	Size        int  `json:"size"`
	KeyAttached bool `json:"key_attached"`
}

// Recorder keeps the request record. Record must not fail the request.
type Recorder interface {
	Record(RecordEntry)
}

// recordTarget is the host and path an entry shows for a raw address: the
// checked address when there is one, otherwise whatever host and path can be
// read from what the page sent (never its user, password or query).
func recordTarget(raw string, checked *url.URL) (string, string) {
	target := checked
	if target == nil {
		parsed, err := url.Parse(raw)
		if err != nil {
			return "", ""
		}
		target = parsed
	}
	path := target.EscapedPath()
	if path == "" && target.Host != "" {
		path = "/"
	}
	return boundedText(strings.ToLower(target.Hostname()), 253), boundedText(path, maxRecordPath)
}

func boundedText(text string, limit int) string {
	if !utf8.ValidString(text) {
		return ""
	}
	if len(text) <= limit {
		return text
	}
	cut := limit
	for cut > 0 && !utf8.RuneStart(text[cut]) {
		cut--
	}
	return text[:cut] + "…"
}

// RequestLog keeps each plugin's request record in its own file under one
// directory, newest last, cut back to the newest MaxRecorded entries whenever
// it reaches twice that.
type RequestLog struct {
	dir string
	now func() time.Time

	mu     sync.Mutex
	counts map[string]int
}

// NewRequestLog keeps records under dir, which is created when first needed.
func NewRequestLog(dir string) *RequestLog {
	return &RequestLog{dir: dir, now: time.Now, counts: map[string]int{}}
}

// path names a plugin's file by a digest of its id, so no plugin name can
// reach outside the directory.
func (l *RequestLog) path(pluginID string) string {
	digest := sha256.Sum256([]byte(pluginID))
	return filepath.Join(l.dir, hex.EncodeToString(digest[:16])+".jsonl")
}

// Record appends one entry. A failure is logged without the entry and never
// reaches the page.
func (l *RequestLog) Record(entry RecordEntry) {
	if l == nil || entry.PluginID == "" {
		return
	}
	if entry.At.IsZero() {
		entry.At = l.now()
	}
	entry.At = entry.At.UTC()
	line, err := json.Marshal(entry)
	if err != nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if err := l.appendLocked(entry.PluginID, append(line, '\n')); err != nil {
		logger.Warn("An outside request could not be recorded", logger.Fields{"plugin": entry.PluginID, "error_type": fmt.Sprintf("%T", err)})
	}
}

func (l *RequestLog) appendLocked(pluginID string, line []byte) error {
	if err := os.MkdirAll(l.dir, 0o750); err != nil {
		return err
	}
	path := l.path(pluginID)
	count, known := l.counts[pluginID]
	if !known {
		entries, err := readRecord(path)
		if err != nil {
			return err
		}
		count = len(entries)
	}
	// #nosec G304 -- path is the record directory joined with a hex digest.
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := file.Write(line); err != nil {
		_ = file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	count++
	if count >= recordCompactAt {
		kept, err := l.compactLocked(path)
		if err != nil {
			return err
		}
		count = kept
	}
	l.counts[pluginID] = count
	return nil
}

// compactLocked rewrites a file with only its newest MaxRecorded entries.
func (l *RequestLog) compactLocked(path string) (int, error) {
	entries, err := readRecord(path)
	if err != nil {
		return 0, err
	}
	if len(entries) > MaxRecorded {
		entries = entries[len(entries)-MaxRecorded:]
	}
	var buffer bytes.Buffer
	for _, entry := range entries {
		line, err := json.Marshal(entry)
		if err != nil {
			return 0, err
		}
		buffer.Write(line)
		buffer.WriteByte('\n')
	}
	temporary := path + ".tmp"
	if err := os.WriteFile(temporary, buffer.Bytes(), 0o600); err != nil {
		return 0, err
	}
	if err := os.Rename(temporary, path); err != nil {
		_ = os.Remove(temporary)
		return 0, err
	}
	return len(entries), nil
}

// readRecord reads a file's entries, oldest first, skipping a damaged line.
func readRecord(path string) ([]RecordEntry, error) {
	// #nosec G304 -- path is the record directory joined with a hex digest.
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer func() { _ = file.Close() }()
	var entries []RecordEntry
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 0, 4096), 64<<10)
	for scanner.Scan() {
		var entry RecordEntry
		if json.Unmarshal(scanner.Bytes(), &entry) == nil {
			entries = append(entries, entry)
		}
	}
	return entries, scanner.Err()
}

// List returns a plugin's newest MaxRecorded entries, newest first.
func (l *RequestLog) List(pluginID string) ([]RecordEntry, error) {
	if l == nil {
		return nil, nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	entries, err := readRecord(l.path(pluginID))
	if err != nil {
		return nil, err
	}
	if len(entries) > MaxRecorded {
		entries = entries[len(entries)-MaxRecorded:]
	}
	newest := make([]RecordEntry, 0, len(entries))
	for index := len(entries) - 1; index >= 0; index-- {
		newest = append(newest, entries[index])
	}
	return newest, nil
}

// DeletePlugin removes a plugin's record. Ori calls it when the plugin is
// uninstalled.
func (l *RequestLog) DeletePlugin(pluginID string) error {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.counts, pluginID)
	if err := os.Remove(l.path(pluginID)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
