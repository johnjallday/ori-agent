package plugin

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"

	"github.com/johnjallday/ori-agent/internal/mcp"
)

// Confirm installs under the same operation lock as the Plugins page. Do not
// publish a new installation to the synced plugin list until the workspace
// callback has committed. The callback must not re-enter Manager.
func (c *ChatCandidate) Confirm(ctx context.Context, connect func(InstalledPlugin, []mcp.ServerConfig) error) error {
	changed := errors.New("the plugin changed after preview; ask for a new card")
	// Recheck only the advertised ref, never pull, download another candidate,
	// or dispatch anything but the exact tree saved with this card.
	if err := withChatGitRemote(ctx, c.source, func(ctx context.Context, url string) error {
		head, err := chatGit(ctx, filepath.Dir(c.root), "ls-remote", "--exit-code", "--", url, "HEAD")
		if err != nil {
			return err
		}
		fields := strings.Fields(string(head))
		if len(fields) != 2 || fields[0] != c.commit || fields[1] != "HEAD" {
			return changed
		}
		return nil
	}); err != nil {
		return changed
	}
	m := c.manager
	m.operationMu.Lock()
	defer m.operationMu.Unlock()
	old, found, err := m.store.Get(c.Review.Name)
	if err != nil {
		return err
	}
	if found != c.AlreadyInstalled || found && !reflect.DeepEqual(old, c.installed) {
		return changed
	}
	check := func(root, expectedDigest string) (PluginDescriptor, error) {
		d, report, digest, err := inspectChatTree(root, c.source)
		if err != nil || digest != expectedDigest || report.Name != c.Review.Name || report.Version != c.Review.Version || report.Fingerprint != c.Review.Fingerprint {
			return d, changed
		}
		return d, nil
	}
	d, err := check(c.root, c.treeDigest)
	if err != nil {
		return err
	}
	if found {
		d, err = check(old.InstallDir, c.installDigest)
		if err != nil {
			return err
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	record := old
	if !found {
		record, err = m.installDescriptor(d, c.source, func(report TrustReport) bool {
			return report.Fingerprint == c.Review.Fingerprint && report.Name == c.Review.Name && report.Version == c.Review.Version
		}, false)
		if err != nil {
			return err
		}
	}
	enabledHere := false
	if !record.Enabled {
		err = m.setEnabled(record.Name, true)
		if err == nil {
			enabledHere = true
			record.Enabled = true
		}
	}
	if err == nil {
		var configs []mcp.ServerConfig
		for _, s := range d.MCPServers {
			configs = append(configs, ToServerConfig(d.Name, s, d.InstallDir))
		}
		err = connect(record, configs)
	}
	if err != nil {
		if enabledHere {
			if undo := m.setEnabled(record.Name, false); undo != nil {
				err = errors.Join(err, fmt.Errorf("check the enabled state of %q on the Plugins page: %w", record.Name, undo))
			}
		}
		if !found {
			if undo := m.uninstall(record.Name, false); undo != nil {
				err = errors.Join(err, fmt.Errorf("remove %q on the Plugins page: %w", record.Name, undo))
			}
		}
		return err
	}
	if !found {
		m.notifyChange(PluginInstalled, record)
	}
	return nil
}
