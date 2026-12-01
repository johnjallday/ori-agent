package reviewedintegration

import (
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/specialist"
)

func TestBuiltInRegistryMatchesSpecialistConstraintsAndPublishedRelease(t *testing.T) {
	entry, ok := Get(" ORI_REAPER ")
	if !ok {
		t.Fatal("reviewed REAPER integration is missing")
	}
	specialistEntry, ok := specialist.Get("music_production")
	if !ok || specialistEntry.IntegrationKey != entry.Key {
		t.Fatalf("music specialist does not name the reviewed integration: %#v", specialistEntry)
	}
	if entry.ExpectedBlueprintID != "reaper-song" || entry.ExpectedProgramID != "music-producer-assistant" ||
		entry.ExpectedBlueprintID != specialistEntry.SuggestedTemplateID {
		t.Fatalf("registry/specialist identity drift: %#v / %#v", entry, specialistEntry)
	}
	// The floor moves only when a release needs a new host feature, blueprint
	// minimum, program schema or protocol. A change here is a review decision.
	if entry.MinimumVersion != "0.13.0" || entry.MinimumBlueprintVersion != 11 ||
		entry.ExpectedProgramSchema != 1 || entry.ExpectedProtocol != plugin.SurfaceProtocolVersion {
		t.Fatalf("reviewed floor versions drifted: %#v", entry)
	}
	// Use the commit named by the tag, not the tag object or the candidate:
	// the published asset was verified against this commit's manifest.
	if entry.FallbackCommit != "e4b3898ca63c697fd98b371c640b932698dfea0c" {
		t.Fatalf("reviewed fallback commit drifted: %q", entry.FallbackCommit)
	}
	if !entry.ReleaseReady || entry.FallbackSource() != entry.SourceRepository+"#sha="+entry.FallbackCommit {
		t.Fatalf("published release missing immutable fallback source: ready=%v source=%q", entry.ReleaseReady, entry.FallbackSource())
	}
	// What every accepted release must declare: all the v0.13.0 manifest declares
	// except project_facts_v1, which a later release replaces with home_sheet_v1.
	// The owner approved dropping that one (home-sheet); a wider list would refuse
	// that release, and a feature this host lacks is refused before this check.
	// (Sorted, as the registry keeps it.)
	expectedFeatures := []string{
		plugin.HostFeatureBlueprintInputsV1,
		plugin.HostFeatureHomeProfileV1,
		plugin.HostFeatureIndependentProgramHomesV1,
		plugin.HostFeatureResourceWorkspacesV1,
		plugin.HostFeatureSetupQuestsV2,
		plugin.HostFeatureSpecialistSetupJourneyV1,
		plugin.HostFeatureTemplateGroupRequirementsV1,
	}
	if features := strings.Join(entry.RequiredHostFeatures, ","); features != strings.Join(expectedFeatures, ",") {
		t.Errorf("required host features = %q, want %q", features, strings.Join(expectedFeatures, ","))
	}
}

// FR 19: every specialist's integration key names a reviewed integration. The
// specialist package cannot import this one, so the check lives here.
func TestEverySpecialistIntegrationKeyIsReviewed(t *testing.T) {
	keyed := 0
	for _, entry := range specialist.All() {
		if entry.IntegrationKey == "" {
			continue
		}
		keyed++
		if _, ok := Get(entry.IntegrationKey); !ok {
			t.Errorf("specialist %q names unreviewed integration %q", entry.Slug, entry.IntegrationKey)
		}
	}
	if keyed == 0 {
		t.Fatal("no specialist names a reviewed integration")
	}
	reaper, _ := Get("ori_reaper")
	if reaper.InstallQuestID() != "install_ori_reaper" {
		t.Fatalf("install quest id = %q", reaper.InstallQuestID())
	}
}

func TestBuiltInRegistryCarriesInstallQuestCopy(t *testing.T) {
	entry, ok := Get("ori_reaper")
	if !ok {
		t.Fatal("reviewed REAPER integration is missing")
	}
	const explanation = "Ori's REAPER integration is a local integration for Ori, not an audio plug-in, VST, effect, or instrument. It will not appear in REAPER's FX browser."
	if entry.DisplayName != "REAPER" || entry.InstallTitle != "Install Ori REAPER Plugin" || entry.InstallDescription != explanation {
		t.Fatalf("install copy = %q / %q / %q", entry.DisplayName, entry.InstallTitle, entry.InstallDescription)
	}
	if got := entry.PluginName(); got != "Ori REAPER Plugin" {
		t.Fatalf("plugin name = %q", got)
	}
	if got := (Entry{DisplayName: "Thing", InstallTitle: "Set up Thing"}).PluginName(); got != "Thing" {
		t.Fatalf("plugin name without an Install title = %q", got)
	}
}

func TestRegistryNormalizationRejectsUnsafeDisplayCopy(t *testing.T) {
	base, _ := Get("ori_reaper")
	cases := map[string]func(*Entry){
		"empty display name":        func(entry *Entry) { entry.DisplayName = "  " },
		"empty install title":       func(entry *Entry) { entry.InstallTitle = "" },
		"empty install description": func(entry *Entry) { entry.InstallDescription = "" },
		"markup display name":       func(entry *Entry) { entry.DisplayName = "<b>REAPER</b>" },
		"url install title":         func(entry *Entry) { entry.InstallTitle = "Install from https://example.invalid" },
		"markdown link description": func(entry *Entry) { entry.InstallDescription = "See [docs](somewhere)." },
		"control character":         func(entry *Entry) { entry.InstallDescription = "Install\x07now." },
		"format character":          func(entry *Entry) { entry.DisplayName = "REA" + string(rune(0x202E)) + "PER" },
		"multi-line display name":   func(entry *Entry) { entry.DisplayName = "REA\nPER" },
		"multi-line install title":  func(entry *Entry) { entry.InstallTitle = "Install\tplugin" },
		"long display name":         func(entry *Entry) { entry.DisplayName = strings.Repeat("R", MaxDisplayNameBytes+1) },
		"long install title":        func(entry *Entry) { entry.InstallTitle = strings.Repeat("I", MaxInstallTitleBytes+1) },
		"long install description":  func(entry *Entry) { entry.InstallDescription = strings.Repeat("d", MaxInstallDescriptionBytes+1) },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			entry := base.Clone()
			mutate(&entry)
			if _, err := normalize(entry); err == nil {
				t.Fatal("unsafe display copy was accepted")
			}
		})
	}
	trimmed := base.Clone()
	trimmed.DisplayName = "  REAPER  "
	if normalized, err := normalize(trimmed); err != nil || normalized.DisplayName != "REAPER" {
		t.Fatalf("trimmed display name = %q, err = %v", normalized.DisplayName, err)
	}
}

func TestCompareVersionsOrdersBySemanticPrecedence(t *testing.T) {
	cases := []struct {
		left, right string
		order       int
		ok          bool
	}{
		{"0.6.1", "0.6.1", 0, true},
		{"0.6.2", "0.6.1", 1, true},
		{"0.10.0", "0.9.9", 1, true},
		{"1.0.0", "0.99.99", 1, true},
		{"0.6.0", "0.6.1", -1, true},
		{"0.7.0-rc.1", "0.7.0", -1, true},
		{"0.7.0-rc.2", "0.7.0-rc.10", -1, true},
		{"0.7.0-alpha", "0.7.0-beta", -1, true},
		{"0.7.0-1", "0.7.0-alpha", -1, true},
		{"0.7.0-rc", "0.7.0-rc.1", -1, true},
		{"0.6.1+build.5", "0.6.1", 0, true},
		{"unknown", "0.6.1", 0, false},
		{"0.6.1", "", 0, false},
		{"v0.6.1", "0.6.1", 0, false},
	}
	for _, item := range cases {
		order, ok := CompareVersions(item.left, item.right)
		if order != item.order || ok != item.ok {
			t.Errorf("CompareVersions(%q, %q) = %d, %v; want %d, %v", item.left, item.right, order, ok, item.order, item.ok)
		}
	}
	if AtLeast("unknown", "0.6.1") || !AtLeast("0.6.1", "0.6.1") || !AtLeast("0.6.2", "0.6.1") || AtLeast("0.6.0", "0.6.1") {
		t.Fatal("AtLeast must accept only parseable versions at or above the floor")
	}
	if !StableVersion("0.6.1") || !StableVersion("0.6.1+build") || StableVersion("0.7.0-rc.1") || StableVersion("0.7") {
		t.Fatal("StableVersion must reject prerelease suffixes and malformed versions")
	}
}

func TestForPluginAndPinnedSourceIdentifyOnlyExactOfficialCommits(t *testing.T) {
	entry, ok := ForPlugin(" Reaper-Plugin ")
	if !ok || entry.Key != "ori_reaper" {
		t.Fatalf("ForPlugin = %#v, %v", entry, ok)
	}
	if _, ok := ForPlugin("other-plugin"); ok {
		t.Fatal("an unreviewed plugin resolved to an entry")
	}
	commit := strings.Repeat("a", 40)
	for source, want := range map[string]bool{
		entry.PinnedSource(commit):                                 true,
		entry.FallbackSource():                                     true,
		entry.SourceRepository:                                     false,
		entry.SourceRepository + ".git":                            false,
		entry.SourceRepository + "#ref=v0.6.1":                     false,
		entry.SourceRepository + "#sha=" + strings.ToUpper(commit): false,
		entry.SourceRepository + "#sha=" + commit[:39]:             false,
		entry.SourceRepository + "-fork#sha=" + commit:             false,
		"https://github.com/attacker/reaper-plugin#sha=" + commit:  false,
	} {
		if got := entry.IsPinnedSource(source); got != want {
			t.Errorf("IsPinnedSource(%q) = %v, want %v", source, got, want)
		}
	}
}

// Guided setup and the Plugins page update check share this predicate, so the
// boundary rows below hold for both: only the two exact legacy spellings count.
func TestIsUnpinnedOfficialSourceMatchesOnlyTheLegacyOfficialURLs(t *testing.T) {
	entry, ok := Get("ori_reaper")
	if !ok {
		t.Fatal("reviewed REAPER integration is missing")
	}
	repository := entry.SourceRepository
	path := strings.TrimPrefix(repository, "https://github.com/")
	cases := []struct {
		name   string
		source string
		want   bool
	}{
		{"bare URL", repository, true},
		{".git URL", repository + ".git", true},
		{"exact pinned commit", entry.PinnedSource(strings.Repeat("a", 40)), false},
		{"fallback source", entry.FallbackSource(), false},
		{"local path", "/Users/example/reaper-plugin", false},
		{"another repository", "https://github.com/attacker/reaper-plugin", false},
		{"another repository .git", "https://github.com/attacker/reaper-plugin.git", false},
		{"empty", "", false},
		// Known boundary: other spellings of the official repository stay
		// unrecognized, as they are in guided setup.
		{"branch ref", repository + "#ref=main", false},
		{"subdirectory encoding", repository + "#subdir=plugin", false},
		{"ssh", "git@github.com:" + path + ".git", false},
		{"http", "http://github.com/" + path, false},
		{"trailing slash", repository + "/", false},
		{"different letter case", strings.ToUpper(repository), false},
		{"surrounding space", " " + repository + " ", false},
	}
	for _, item := range cases {
		if got := entry.IsUnpinnedOfficialSource(item.source); got != item.want {
			t.Errorf("%s: IsUnpinnedOfficialSource(%q) = %v, want %v", item.name, item.source, got, item.want)
		}
	}
	unset := entry.Clone()
	unset.SourceRepository = ""
	for _, source := range []string{"", ".git"} {
		if unset.IsUnpinnedOfficialSource(source) {
			t.Errorf("an entry without a repository recognized %q", source)
		}
	}
}

func TestRegistryReturnsIndependentCopies(t *testing.T) {
	first, _ := Get("ori_reaper")
	first.RequiredHostFeatures[0] = "changed"
	first.SupportedPlatforms[0] = "changed"
	second, _ := Get("ori_reaper")
	if second.RequiredHostFeatures[0] == "changed" || second.SupportedPlatforms[0] == "changed" {
		t.Fatal("caller mutated built-in reviewed integration registry")
	}
}

func TestRegistryNormalizationRejectsMutableOrConfusedSources(t *testing.T) {
	base, _ := Get("ori_reaper")
	cases := map[string]func(*Entry){
		"ready without pin": func(entry *Entry) {
			entry.FallbackCommit = ""
			entry.ReleaseReady = true
		},
		"malformed pin":       func(entry *Entry) { entry.FallbackCommit = strings.Repeat("z", 40) },
		"malformed minimum":   func(entry *Entry) { entry.MinimumVersion = "latest" },
		"no blueprint floor":  func(entry *Entry) { entry.MinimumBlueprintVersion = 0 },
		"mutable non-github":  func(entry *Entry) { entry.SourceRepository = "https://example.invalid/plugin" },
		"wrong source format": func(entry *Entry) { entry.SourceFormat = plugin.FormatCodex },
		"duplicate capability": func(entry *Entry) {
			entry.RequiredHostFeatures = []string{"assistant_program_v1", "assistant_program_v1"}
		},
		"unsafe platform": func(entry *Entry) { entry.SupportedPlatforms = []string{"../../darwin"} },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			entry := base.Clone()
			mutate(&entry)
			if _, err := normalize(entry); err == nil {
				t.Fatal("invalid reviewed integration entry was accepted")
			}
		})
	}
}
