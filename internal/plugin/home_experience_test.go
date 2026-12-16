package plugin

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

func writingPackage(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	if err := os.CopyFS(root, os.DirFS("testdata/writing-base")); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestHomeExperienceInspectionAndExactProvider(t *testing.T) {
	root := writingPackage(t)
	manager := NewManager(&fakeRegistrar{}, t.TempDir(), "")
	preview, trust, err := manager.Inspect(root, FormatClaude)
	if err != nil {
		t.Fatal(err)
	}
	home := preview.WorkspaceSurfaces.AssistantProgramHomes[0]
	if home.Experience.Artwork.VerifiedPNG == "" || home.Experience.SetupIntro.Title != "Create a Writing Base?" {
		t.Fatal("missing preview")
	}
	if records, err := manager.List(); err != nil || len(records) != 0 {
		t.Fatal("preview registered a package")
	}
	data, _ := json.Marshal(preview.WorkspaceSurfaces.Public())
	if bytes.Contains(data, []byte("artwork")) || bytes.Contains(data, []byte("manager_actions")) {
		t.Fatalf("public metadata exposed private declaration: %s", data)
	}
	record, err := manager.Install(root, FormatClaude, func(report TrustReport) bool { return report.Fingerprint == trust.Fingerprint })
	if err != nil {
		t.Fatal(err)
	}
	owner := workspace.AssistantProgramHomeOwner{PluginID: record.Name, PluginVersion: record.Version, ProgramID: home.ID, HomeSchemaVersion: home.SchemaVersion, HomeVersion: home.Version, DeclarationDigest: projecttemplates.AssistantProgramHomeDigest(home), PluginGeneration: record.EvidenceGeneration(), ComponentFingerprint: record.ComponentFingerprint}
	if InstalledHomeExperience([]InstalledPlugin{record}, &owner) != nil {
		t.Fatal("disabled install")
	}
	if err := manager.SetEnabled(record.Name, true); err != nil {
		t.Fatal(err)
	}
	installed, err := manager.List()
	if err != nil || len(installed) != 1 {
		t.Fatalf("installed %v: %v", installed, err)
	}
	stored := installed[0].WorkspaceSurfaces.AssistantProgramHomes[0]
	if stored.Experience.Artwork.VerifiedPNG != "" {
		t.Fatal("preview bytes persisted")
	}
	view := InstalledHomeExperience(installed, &owner)
	if view == nil || view.Artwork.VerifiedPNG != home.Experience.Artwork.VerifiedPNG || view.Overview.Panels[0] != "team" {
		t.Fatal("approved declaration did not resolve")
	}
	view.Overview.Panels[0] = "changed"
	view.ManagerActions.Suggestions[0].Label = "changed"
	if stored.Experience.Overview.Panels[0] != "team" || stored.Experience.ManagerActions.Suggestions[0].Label == "changed" {
		t.Fatal("projected slices alias stored declaration")
	}
	for name, mutate := range map[string]func(*workspace.AssistantProgramHomeOwner){
		"provider":    func(p *workspace.AssistantProgramHomeOwner) { p.PluginID = "other" },
		"program":     func(p *workspace.AssistantProgramHomeOwner) { p.ProgramID = "other" },
		"version":     func(p *workspace.AssistantProgramHomeOwner) { p.PluginVersion = "1.0.0" },
		"schema":      func(p *workspace.AssistantProgramHomeOwner) { p.HomeSchemaVersion++ },
		"generation":  func(p *workspace.AssistantProgramHomeOwner) { p.PluginGeneration++ },
		"fingerprint": func(p *workspace.AssistantProgramHomeOwner) { p.ComponentFingerprint = strings.Repeat("b", 64) },
		"digest":      func(p *workspace.AssistantProgramHomeOwner) { p.DeclarationDigest = strings.Repeat("a", 64) },
	} {
		pin := owner
		mutate(&pin)
		if InstalledHomeExperience(installed, &pin) != nil {
			t.Errorf("accepted wrong %s", name)
		}
	}
	if InstalledHomeExperience(append(installed, installed...), &owner) != nil || InstalledHomeExperience(installed, nil) != nil {
		t.Fatal("ambiguous owner")
	}
	if err := os.WriteFile(filepath.Join(root, home.Experience.Artwork.Path), []byte("different"), 0600); err != nil {
		t.Fatal(err)
	}
	if InstalledHomeExperience(installed, &owner) != nil || VerifiedSetupHome(installed[0], &stored) != nil {
		t.Fatal("substituted artwork")
	}
}

func TestHomeExperienceRefusesArtSwappedDuringConfirmation(t *testing.T) {
	root := writingPackage(t)
	manager := NewManager(&fakeRegistrar{}, t.TempDir(), "")
	_, err := manager.Install(root, FormatClaude, func(TrustReport) bool {
		writeFile(t, filepath.Join(root, "artwork/paper.png"), "replacement")
		return true
	})
	if !errors.Is(err, ErrSourceChanged) {
		t.Fatalf("expected source changed, got %v", err)
	}
	if list, err := manager.List(); err != nil || len(list) != 0 {
		t.Fatalf("partial installation: %v, %v", list, err)
	}
}

func TestHomeExperienceRefusesBeforeRegistration(t *testing.T) {
	for name, mutate := range map[string]func(*projecttemplates.HomeExperience){
		"version":            func(e *projecttemplates.HomeExperience) { e.SchemaVersion++ },
		"traversal":          func(e *projecttemplates.HomeExperience) { e.Artwork.Path = "artwork/../paper.png" },
		"remote":             func(e *projecttemplates.HomeExperience) { e.Artwork.Path = "https://example.org/paper.png" },
		"executable":         func(e *projecttemplates.HomeExperience) { e.Artwork.Path = "artwork/paper.svg" },
		"unbound":            func(e *projecttemplates.HomeExperience) { e.Artwork.SHA256 = strings.Repeat("0", 64) },
		"alt":                func(e *projecttemplates.HomeExperience) { e.Artwork.Alt = "" },
		"script":             func(e *projecttemplates.HomeExperience) { e.SetupIntro.Title = "<script>read()</script>" },
		"oversized":          func(e *projecttemplates.HomeExperience) { e.SetupIntro.Intro = strings.Repeat("A", 241) },
		"panel":              func(e *projecttemplates.HomeExperience) { e.Overview.Panels[0] = "files" },
		"duplicate":          func(e *projecttemplates.HomeExperience) { e.Overview.Stages[1] = e.Overview.Stages[0] },
		"unsupported action": func(e *projecttemplates.HomeExperience) { e.ManagerActions.Suggestions[1].Action = "install" },
		"wrong evidence":     func(e *projecttemplates.HomeExperience) { e.ManagerActions.Suggestions[1].Action = "recap" },
		"duplicate evidence": func(e *projecttemplates.HomeExperience) {
			e.ManagerActions.Suggestions[0] = e.ManagerActions.Suggestions[1]
		},
		"duplicate benefits": func(e *projecttemplates.HomeExperience) { e.SetupIntro.Benefits[1] = e.SetupIntro.Benefits[0] },
		"duplicate steps":    func(e *projecttemplates.HomeExperience) { e.ManagerActions.Steps[2] = e.ManagerActions.Steps[0] },
		"missing plan":       func(e *projecttemplates.HomeExperience) { e.ManagerActions.Steps = nil },
	} {
		t.Run(name, func(t *testing.T) {
			root := writingPackage(t)
			descriptor, err := Load(root, "", FormatClaude)
			if err != nil {
				t.Fatal(err)
			}
			mutate(descriptor.WorkspaceSurfaces.AssistantProgramHomes[0].Experience)
			data, err := json.Marshal(descriptor.WorkspaceSurfaces)
			if err != nil {
				t.Fatal(err)
			}
			writeFile(t, filepath.Join(root, OriManifestDir, OriManifestFile), string(data))
			rejectExperience(t, root)
		})
	}
}

func rejectExperience(t *testing.T, root string) {
	t.Helper()
	manager := NewManager(&fakeRegistrar{}, t.TempDir(), "")
	_, err := manager.Install(root, FormatClaude, func(TrustReport) bool { t.Fatal("unsafe package reached confirmation"); return true })
	if err == nil {
		t.Fatal("unsafe package installed")
	}
	if records, listErr := manager.List(); listErr != nil || len(records) != 0 {
		t.Fatal("partial registration")
	}
}

func TestHomeExperienceRequiresAllFeaturesAndKnownKeys(t *testing.T) {
	d, err := Load("testdata/writing-base", "", FormatClaude)
	if err != nil {
		t.Fatal(err)
	}
	c := d.WorkspaceSurfaces
	for _, feature := range c.RequiresHostFeatures[1:] {
		without := func(features []string) []string {
			return slices.DeleteFunc(slices.Clone(features), func(f string) bool { return f == feature })
		}
		if err := c.ValidateForHost(1, without(HostFeatures())); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
			t.Errorf("older host accepted %s", feature)
		}
		other := *c
		other.RequiresHostFeatures = without(c.RequiresHostFeatures)
		if err := other.Validate(); !ContributionErrorIs(err, CodeHostFeatureUnsupported) {
			t.Errorf("ungated %s", feature)
		}
	}
	data, _ := json.Marshal(c)
	if _, err := ParseSurfaceContribution(bytes.Replace(data, []byte(`"setup_intro":{`), []byte(`"setup_intro":{"script":"run",`), 1)); err == nil {
		t.Fatal("unknown extension")
	}
	home := c.AssistantProgramHomes[0]
	home.Experience = nil
	plain, _ := json.Marshal(home)
	if bytes.Contains(plain, []byte("experience")) {
		t.Fatal("legacy digest changed")
	}
}

func TestHomeArtworkRefusesInvalidFilesWithMatchingChecksums(t *testing.T) {
	root := writingPackage(t)
	original := filepath.Join(root, "artwork/paper.png")
	data, err := os.ReadFile(original)
	if err != nil {
		t.Fatal(err)
	}
	var oversized bytes.Buffer
	if err := png.Encode(&oversized, image.NewGray(image.Rect(0, 0, 1601, 2))); err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string][]byte{"invalid": []byte("<svg/>"), "dimensions": oversized.Bytes(), "truncated": data[:38], "trailing": append(slices.Clone(data), 1), "size": make([]byte, maxHomeArtworkBytes+1), "symlink": data} {
		rel := "artwork/" + name + ".png"
		path := filepath.Join(root, rel)
		if name == "symlink" {
			if err := os.Symlink(original, path); err != nil {
				t.Fatal(err)
			}
		} else if err := os.WriteFile(path, content, 0600); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(content)
		art := projecttemplates.HomeArtwork{Path: rel, SHA256: hex.EncodeToString(sum[:])}
		if _, err := readHomeArtwork(root, art); err == nil {
			t.Errorf("accepted %s", name)
		}
	}
}
