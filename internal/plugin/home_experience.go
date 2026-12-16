package plugin

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"image/png"
	"io"
	"os"
	"slices"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

const maxHomeArtworkBytes = 1 << 20

func HasHomeExperienceFeatures(features []string) bool {
	return slices.Contains(features, HostFeatureHomeSetupIntroV1) && slices.Contains(features, HostFeatureHomeOverviewV1) && slices.Contains(features, HostFeatureHomeManagerActionsV1)
}

// Resolve before any component is registered, while the inspected package is
// available. The declaration (including the image digest) is fingerprinted.
// Only verified raster data travels with the transient preview.
func inspectHomeArtwork(root string, contribution *SurfaceContribution) error {
	for _, home := range contribution.AssistantProgramHomes {
		if home.Experience == nil {
			continue
		}
		image, err := readHomeArtwork(root, home.Experience.Artwork)
		if err != nil {
			return contributionError(CodeAssetPathInvalid, "assistant_program_home:"+home.ID, "artwork", "expected a matching, bounded local PNG", err)
		}
		home.Experience.Artwork.VerifiedPNG = image
	}
	return nil
}

func readHomeArtwork(root string, art projecttemplates.HomeArtwork) (string, error) {
	invalid := errors.New("invalid Base artwork")
	if _, err := containedPluginComponent(root, art.Path, false); err != nil {
		return "", invalid
	}
	// Resolve under the open root as well as refusing symlinks above. A file
	// replaced between the checks still has to match the reviewed checksum.
	dir, err := os.OpenRoot(root)
	if err != nil {
		return "", invalid
	}
	defer func() { _ = dir.Close() }()
	file, err := dir.Open(art.Path)
	if err != nil {
		return "", invalid
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(io.LimitReader(file, maxHomeArtworkBytes+1))
	if err != nil || len(data) > maxHomeArtworkBytes {
		return "", invalid
	}
	digest := sha256.Sum256(data)
	if hex.EncodeToString(digest[:]) != art.SHA256 {
		return "", invalid
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width > 1600 || cfg.Height > 1600 {
		return "", invalid
	}
	reader := bytes.NewReader(data)
	if _, err = png.Decode(reader); err != nil || reader.Len() != 0 {
		return "", invalid
	}
	return base64.StdEncoding.EncodeToString(data), nil
}

// InstalledHomeExperience rechecks stored assets, including after restart.
// It never falls back to a different provider or a newer package.
func InstalledHomeExperience(installed []InstalledPlugin, owner *workspace.AssistantProgramHomeOwner) *projecttemplates.HomeExperience {
	record, home := matchingIndependentHome(installed, owner)
	if record == nil || home == nil {
		return nil
	}
	return verifiedExperience(*record, home)
}

// VerifiedSetupHome projects the exact installed declaration for a reviewed
// development setup preview, before a new Base has its own provider pin.
func VerifiedSetupHome(record InstalledPlugin, home *projecttemplates.AssistantProgramHome) *projecttemplates.AssistantProgramHome {
	if home == nil || home.Experience == nil {
		return home
	}
	copy := projecttemplates.CloneAssistantProgramHome(*home)
	copy.Experience = verifiedExperience(record, home)
	if copy.Experience == nil {
		return nil
	}
	return &copy
}

func verifiedExperience(record InstalledPlugin, home *projecttemplates.AssistantProgramHome) *projecttemplates.HomeExperience {
	c := record.WorkspaceSurfaces
	if home.Experience == nil || !independentContributionActive(record) || c.SchemaVersion != SurfaceSchemaVersion ||
		c.Name != record.Name || c.Version != record.Version || !HasHomeExperienceFeatures(c.RequiresHostFeatures) ||
		!HostSupportsFeatures(c.RequiresHostFeatures) || home.Experience.Validate() != nil {
		return nil
	}
	data, err := readHomeArtwork(record.InstallDir, home.Experience.Artwork)
	if err != nil {
		return nil
	}
	e := home.Experience.Clone()
	e.Artwork.VerifiedPNG = data
	return e
}
