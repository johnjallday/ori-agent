package plugin

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/google/uuid"
)

// ChatCandidate is an in-process handle. Neither the model nor the browser
// chooses a path, installed record, executable descriptor, or fingerprint.
type ChatCandidate struct {
	manager          *Manager
	root             string // only this private uuid directory may ever be discarded
	source           string
	Review           TrustReport
	AlreadyInstalled bool
	installed        InstalledPlugin
	treeDigest       string
	installDigest    string // selected manifest root (Codex may use a version subdirectory)
	commit           string
}

var componentName = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$`)

func (m *Manager) chatPool() string { return filepath.Join(m.cloneDir, ".chat-candidates") }
func (m *Manager) PrepareChatCandidate(ctx context.Context, source string) (*ChatCandidate, error) {
	if CanonicalChatLink(source) == "" || m.cloneDir == "" {
		return nil, errors.New("paste a plain HTTPS repository link")
	}
	pool, err := filepath.Abs(m.chatPool())
	if err != nil {
		return nil, err
	}
	if err = os.MkdirAll(pool, 0750); err != nil {
		return nil, err
	}
	root := filepath.Join(pool, uuid.NewString())
	if err = os.Mkdir(root, 0700); err != nil {
		return nil, err
	}
	c := &ChatCandidate{manager: m, source: source, root: root}
	keep := false
	defer func() {
		if !keep {
			_ = c.Discard()
		}
	}()
	if err = fetchChatRepo(ctx, source, root); err != nil {
		return nil, err
	}
	head, err := chatGit(ctx, root, "rev-parse", "--verify", "HEAD")
	if err != nil {
		return nil, err
	}
	c.commit = strings.TrimSpace(string(head))
	m.operationMu.Lock()
	defer m.operationMu.Unlock()
	d, report, digest, err := inspectChatTree(root, source)
	if err != nil {
		return nil, err
	}
	existing, found, err := m.store.Get(d.Name)
	if err != nil {
		return nil, err
	}
	if found {
		if CanonicalChatLink(existing.Source) != CanonicalChatLink(source) {
			return nil, errors.New("another plugin already uses that name; use the Plugins page")
		}
		c.installDigest = digest
		if d.InstallDir != root {
			c.installDigest, err = chatTreeDigest(d.InstallDir)
			if err != nil {
				return nil, err
			}
		}
		_, local, localDigest, err := inspectChatTree(existing.InstallDir, source)
		if err != nil || local.Fingerprint != report.Fingerprint || local.Version != report.Version || localDigest != c.installDigest || existing.ComponentFingerprint != trustedComponentFingerprint(d) || existing.IconPNG != report.IconPNG {
			return nil, errors.New("the installed copy differs from this link; review it on the Plugins page")
		}
		c.AlreadyInstalled = true
		c.installed = existing
		report = local
	}
	c.Review, c.treeDigest = report, digest
	keep = true
	return c, nil
}

func inspectChatTree(root, source string) (PluginDescriptor, TrustReport, string, error) {
	var d PluginDescriptor
	var report TrustReport
	digest, err := chatTreeDigest(root)
	if err != nil {
		return d, report, "", err
	}
	m, err := DetectManifest(root, "")
	if err != nil {
		return d, report, "", errors.New("this repository cannot be installed from chat yet; use the Plugins page")
	}
	if m.contribution != nil {
		return d, report, "", errors.New("this plugin brings more than servers and skills; use the Plugins page")
	}
	for _, raw := range [][]byte{m.raw.Skills, m.raw.MCPServers} {
		if path, ok := jsonString(raw); ok && !filepath.IsLocal(path) {
			return d, report, "", errors.New("plugin component is outside the bundle; use the Plugins page")
		}
	}
	d, err = Normalize(m, source)
	if err != nil || len(d.MCPServers) == 0 || !componentName.MatchString(d.Name) {
		return d, report, "", errors.New("this plugin cannot be installed from chat; use the Plugins page")
	}
	for _, s := range d.MCPServers {
		if !componentName.MatchString(s.Name) {
			return d, report, "", errors.New("unsupported server name; use the Plugins page")
		}
	}
	if err = prepareTrustedBlueprints(&d); err != nil {
		return d, report, "", errors.New("could not inspect plugin contents; use the Plugins page")
	}
	return d, BuildTrustReport(d), digest, nil
}

// A trust fingerprint covers registered components, but editing a JS file
// without changing its command must also invalidate a waiting chat card.
func chatTreeDigest(root string) (string, error) {
	h := sha256.New()
	var bytesLeft int64 = chatTreeLimit
	count := 0
	base, err := os.OpenRoot(root)
	if err != nil {
		return "", err
	}
	defer func() { _ = base.Close() }()
	err = fs.WalkDir(base.FS(), ".", func(rel string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if rel == ".git" && d.IsDir() {
			return filepath.SkipDir
		}
		if d.IsDir() {
			return nil
		}
		if !d.Type().IsRegular() {
			return errors.New("only regular files can be previewed in chat")
		}
		count++
		info, err := d.Info()
		if err != nil {
			return err
		}
		if count > chatFileLimit || info.Size() > bytesLeft {
			return errors.New("plugin exceeds chat preview size limit")
		}
		if _, err = fmt.Fprintf(h, "%q:%o:%d:", filepath.ToSlash(rel), info.Mode().Perm()&0111, info.Size()); err != nil {
			return err
		}
		f, err := base.Open(rel)
		if err != nil {
			return err
		}
		n, err := io.Copy(h, io.LimitReader(f, info.Size()+1))
		closeErr := f.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
		if n != info.Size() {
			return ErrSourceChanged
		}
		bytesLeft -= n
		return nil
	})
	if err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (c *ChatCandidate) Discard() error {
	m := c.manager
	m.operationMu.Lock()
	defer m.operationMu.Unlock()
	return m.discardChatRoot(c.root)
}
func (m *Manager) discardChatRoot(root string) error {
	pool, err := filepath.Abs(m.chatPool())
	if err != nil {
		return err
	}
	if filepath.Dir(root) != pool || !isChatDir(filepath.Base(root)) {
		return errors.New("not a card-owned directory")
	}
	installed, err := m.store.List()
	if err != nil {
		return err
	}
	for _, p := range installed {
		path, err := filepath.Abs(p.InstallDir)
		if err != nil {
			return err
		}
		if path == root || strings.HasPrefix(path, root+string(filepath.Separator)) {
			return nil
		}
	}
	return os.RemoveAll(root)
}
func isChatDir(name string) bool {
	id, err := uuid.Parse(name)
	return err == nil && id.String() == name
}

// CleanChatCandidates runs once before chat is served. The database holds
// display receipts, not resumable approvals; installed execution roots survive.
func (m *Manager) CleanChatCandidates() error {
	m.operationMu.Lock()
	defer m.operationMu.Unlock()
	pool, err := filepath.Abs(m.chatPool())
	if err != nil {
		return err
	}
	dirs, err := os.ReadDir(pool)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var failed error
	for _, d := range dirs {
		if d.IsDir() && isChatDir(d.Name()) {
			failed = errors.Join(failed, m.discardChatRoot(filepath.Join(pool, d.Name())))
		}
	}
	return failed
}
