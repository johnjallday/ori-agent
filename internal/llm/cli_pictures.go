package llm

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"image/jpeg"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/logger"
)

// Pictures for the two CLI providers.
//
// Both CLIs drop a picture they cannot use and answer as if nothing had been
// attached, with exit code 0 (Codex CLI 0.179.0, Claude Code 2.1.355). So
// everything that could make them drop one is checked before they are started.

// cliPictures returns the pictures of a request, in order, as the bytes to
// hand over. textOnly says the run is the provider's ordinary text-only one;
// no other posture has been shown to carry a picture within its limits, so any
// other refuses.
func cliPictures(provider string, messages []Message, textOnly bool) ([][]byte, error) {
	if err := checkPictures(provider, messages); err != nil {
		return nil, err
	}
	var pictures [][]byte
	for _, msg := range messages {
		for _, img := range msg.Images {
			if !textOnly {
				return nil, fmt.Errorf("%s, in this kind of run: %w", provider, ErrPicturesUnsupported)
			}
			data, err := base64.StdEncoding.DecodeString(img.Base64Data)
			if err == nil {
				_, err = jpeg.Decode(bytes.NewReader(data))
			}
			if err != nil {
				return nil, fmt.Errorf("%s: nothing was sent, because picture %d is not a JPEG that can be read: %w", provider, len(pictures)+1, err)
			}
			pictures = append(pictures, data)
		}
	}
	return pictures, nil
}

// pictureLabel is how a picture is named to the model. It is Codex's own name
// for a picture handed over with --image.
func pictureLabel(n int) string { return fmt.Sprintf("[Image #%d]", n) }

// writePictureNote says, inside the transcript, which pictures came with a
// message: they travel ahead of the transcript, not in it. seen is how many
// earlier messages carried; it returns the new count.
func writePictureNote(b *strings.Builder, msg Message, seen int) int {
	for i := range msg.Images {
		if i == 0 {
			b.WriteString("\nPictures attached to this message: ")
		} else {
			b.WriteString(", ")
		}
		seen++
		b.WriteString(pictureLabel(seen))
	}
	return seen
}

const (
	pictureFolderPrefix = "ori-cli-pictures-"
	pictureFolderLock   = "in-use"
)

var pictureFolderFile = regexp.MustCompile(`^(in-use|picture-[0-9]+\.jpg)$`)

// pictureFolder holds the pictures of one CLI run, readable by the owner only.
// Its lock is held for as long as the run lasts, and the system releases it if
// Ori is killed, so a folder whose lock is free belongs to no running Ori.
type pictureFolder struct {
	dir   string
	paths []string
	lock  *os.File
}

var livePictureFolders = struct {
	sync.Mutex
	closed  bool
	folders map[*pictureFolder]bool
}{folders: map[*pictureFolder]bool{}}

// newPictureFolder writes the pictures to a new folder. The caller removes it.
func newPictureFolder(pictures [][]byte) (*pictureFolder, error) {
	base, err := filepath.Abs(os.TempDir())
	if err != nil {
		return nil, fmt.Errorf("picture folder: %w", err)
	}
	// Codex reads a comma as the end of one path and the start of the next.
	if strings.Contains(base, ",") {
		return nil, fmt.Errorf("picture folder: the temporary folder's path has a comma, which the Codex CLI cannot take: %s", base)
	}
	livePictureFolders.Lock()
	defer livePictureFolders.Unlock()
	if livePictureFolders.closed {
		return nil, errors.New("picture folder: Ori is shutting down")
	}
	// Another Ori that is just starting can take a folder for an abandoned one
	// before it is locked. That one is lost, and the next try gets a new one.
	for try := 0; ; try++ {
		folder, err := writePictureFolder(base, pictures)
		if err == nil {
			livePictureFolders.folders[folder] = true
			return folder, nil
		}
		if try == 2 {
			return nil, fmt.Errorf("picture folder: %w", err)
		}
	}
}

func writePictureFolder(base string, pictures [][]byte) (folder *pictureFolder, err error) {
	dir, err := os.MkdirTemp(base, pictureFolderPrefix+"*")
	if err != nil {
		return nil, err
	}
	folder = &pictureFolder{dir: dir}
	defer func() {
		if err != nil {
			folder.discard()
		}
	}()
	// #nosec G304 -- a fixed name in the folder just made.
	folder.lock, err = os.OpenFile(filepath.Join(dir, pictureFolderLock), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := holdPictureFolder(folder.lock); err != nil {
		return nil, err
	}
	for i, data := range pictures {
		path := filepath.Join(dir, fmt.Sprintf("picture-%d.jpg", i+1))
		if err := os.WriteFile(path, data, 0o600); err != nil {
			return nil, err
		}
		folder.paths = append(folder.paths, path)
	}
	return folder, nil
}

// remove deletes the folder. Calling it again does nothing.
func (f *pictureFolder) remove() {
	livePictureFolders.Lock()
	defer livePictureFolders.Unlock()
	if livePictureFolders.folders[f] {
		delete(livePictureFolders.folders, f)
		f.discard()
	}
}

// discard deletes the pictures ahead of the lock, so that being cut short
// never leaves one without it. The lock is closed before it is deleted:
// Windows cannot delete an open file.
func (f *pictureFolder) discard() {
	for _, path := range f.paths {
		_ = os.Remove(path) // RemoveAll tries again and reports it
	}
	if f.lock != nil {
		_ = f.lock.Close()
	}
	if err := os.RemoveAll(f.dir); err != nil {
		logger.Warn("Could not remove a temporary picture folder", logger.Fields{"folder": f.dir, "error": err})
	}
}

// RemoveCLIPictures deletes the pictures of every run still going and lets no
// new run write any. It is for the end of the process, which can come before a
// run has returned.
func RemoveCLIPictures() {
	livePictureFolders.Lock()
	defer livePictureFolders.Unlock()
	livePictureFolders.closed = true
	for folder := range livePictureFolders.folders {
		delete(livePictureFolders.folders, folder)
		folder.discard()
	}
}

// RemoveAbandonedCLIPictures deletes the picture folders an Ori that was
// killed left behind. It leaves alone a folder another Ori is using, and
// anything that is not exactly what Ori writes there.
func RemoveAbandonedCLIPictures() {
	entries, err := os.ReadDir(os.TempDir())
	if err != nil {
		return
	}
	for _, entry := range entries {
		// IsDir is false for a link to a folder.
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), pictureFolderPrefix) {
			continue
		}
		dir := filepath.Join(os.TempDir(), entry.Name())
		if err := removeAbandonedPictureFolder(dir); err != nil {
			logger.Warn("Could not remove an abandoned picture folder", logger.Fields{"folder": dir, "error": err})
		}
	}
}

func removeAbandonedPictureFolder(dir string) error {
	info, err := os.Lstat(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !ownPictureFolder(info) {
		return nil
	}
	files, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, file := range files {
		if !file.Type().IsRegular() || !pictureFolderFile.MatchString(file.Name()) {
			return nil
		}
	}
	lock, err := openAbandonedLock(filepath.Join(dir, pictureFolderLock))
	switch {
	case errors.Is(err, fs.ErrNotExist):
		// Ori writes the lock first and deletes it last, so pictures without
		// one are nobody's. An empty folder may be about to get its lock.
		if len(files) == 0 && time.Since(info.ModTime()) <= time.Minute {
			return nil
		}
	case err != nil:
		return err
	default:
		defer func() { _ = lock.Close() }()
		if holdPictureFolder(lock) != nil {
			return nil // in use
		}
	}
	// The lock goes last, as in discard. The Ori that made the folder may be
	// deleting it at the same moment, so a file already gone is no error.
	slices.SortFunc(files, func(a, b fs.DirEntry) int {
		return strings.Compare(b.Name(), a.Name())
	})
	for _, file := range files {
		if err := os.Remove(filepath.Join(dir, file.Name())); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	if err := os.Remove(dir); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}
