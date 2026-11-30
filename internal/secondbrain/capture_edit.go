package secondbrain

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// CaptureSnapshot is the full editable part of a proven Quick note, not its
// preview. The creation footer is server-owned and never accepted from a form.
type CaptureSnapshot struct {
	Text     string `json:"text"`
	Date     string `json:"date"`
	Revision string `json:"revision"`
}

var ErrCaptureChanged = errors.New("secondbrain: the opened capture changed or is no longer available")

func captureRevision(name string, content []byte, info os.FileInfo) string {
	return bodyHash(fmt.Appendf(nil, "%s\x00%s\x00%d\x00%d\x00%s", name, directoryid.Witness(info), info.ModTime().UnixNano(), info.Mode().Perm(), content))
}

// Called only after the whole capture marker and body have been verified.
func captureSnapshot(name string, content, body []byte, info os.FileInfo) *CaptureSnapshot {
	if !canExchangeCapture || directoryid.Witness(info) == "" || info.Mode().Perm()&0200 == 0 {
		return nil
	}
	const footer = "\n\nCaptured by Ori on "
	raw := string(body)
	i := strings.LastIndex(raw, footer)
	if i <= 0 || !strings.HasSuffix(raw, ".\n") {
		return nil
	}
	date := strings.TrimSuffix(raw[i+len(footer):], ".\n")
	if _, err := time.Parse(time.DateOnly, date); err != nil || !utf8.ValidString(raw) || utf8.RuneCountInString(raw[:i]) > MaxCaptureRunes {
		return nil
	}
	return &CaptureSnapshot{Text: raw[:i], Date: date, Revision: captureRevision(name, content, info)}
}

// UpdateCapture only replaces an existing file. The caller serializes Ori's
// writes with connection changes; other editors need not take that lock.
func (w *Writer) UpdateCapture(name, revision, text string) error {
	if _, err := PreviewRel(PreviewInbox, name); err != nil {
		return err
	}
	root, err := pinFolder(w.root)
	if err != nil {
		return ErrCaptureChanged
	}
	defer func() { _ = root.Close() }()
	dir, err := pinOneFolder(root, FolderInbox, false)
	if err != nil {
		return ErrCaptureChanged
	}
	defer func() { _ = dir.Close() }()
	content, info, err := readProvableFile(dir, name)
	if err != nil {
		return ErrCaptureChanged
	}
	mark := ReadMark(content)
	if !mark.OwnedByOri || mark.Kind != NoteKindCapture {
		return ErrCaptureChanged
	}
	_, body, _ := cutFrontmatter(content[len(markerOpen):])
	opened := captureSnapshot(name, content, body, info)
	if opened == nil || opened.Revision != revision {
		return ErrCaptureChanged
	}
	date, _ := time.Parse(time.DateOnly, opened.Date)
	capture, err := NewCapture(text, date)
	if err != nil {
		return err
	}
	next := RenderNote(NoteKindCapture, capture.Body)
	// A capture made private in the user's editor stays private, including its stage.
	temp, err := writeTemp(dir, next, info.Mode().Perm()&noteFileMode)
	if err != nil {
		return err
	}
	return replaceCapture(dir, temp, name, revision, next)
}

// Swap rather than rename: the kernel must find *both* names. Verify the
// displaced revision before releasing it. If an editor won the race, put its
// version back. Never unlink a displaced file if rollback itself failed.
func replaceCapture(dir *os.Root, temp, name, revision string, next []byte) error {
	parent, err := dir.Open(".")
	if err != nil {
		_ = dir.Remove(temp)
		return err
	}
	defer func() { _ = parent.Close() }()
	staged, err := dir.Lstat(temp)
	if err != nil {
		return err
	}
	if err := exchangeCapture(parent, temp, name); err != nil {
		_ = dir.Remove(temp)
		if errors.Is(err, os.ErrNotExist) {
			return ErrCaptureChanged
		}
		return err
	}
	displaced, info, err := readProvableFile(dir, temp)
	if err != nil || captureRevision(name, displaced, info) != revision {
		// After rollback temp normally holds our own staged bytes. A second
		// external replacement could have won meanwhile: retain those bytes.
		current, currentInfo, readErr := readProvableFile(dir, name)
		if readErr == nil && os.SameFile(staged, currentInfo) && bytes.Equal(current, next) && exchangeCapture(parent, temp, name) == nil {
			if removed, now, err := readProvableFile(dir, temp); err == nil && os.SameFile(staged, now) && bytes.Equal(removed, next) {
				_ = dir.Remove(temp)
			}
		}
		return ErrCaptureChanged
	}
	return dir.Remove(temp)
}
