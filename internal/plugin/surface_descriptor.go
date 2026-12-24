package plugin

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

const (
	OriManifestDir  = ".ori-plugin"
	OriManifestFile = "plugin.json"

	SurfaceSchemaVersion   = 1
	SurfaceProtocolVersion = 1
	maxSurfaceManifestSize = 1 << 20
)

type ContributionErrorCode string

const (
	CodeContributionInvalid       ContributionErrorCode = "contribution_invalid"
	CodeIdentityMismatch          ContributionErrorCode = "plugin_identity_mismatch"
	CodeBaseManifestRequired      ContributionErrorCode = "plugin_base_manifest_required"
	CodeProtocolRangeInvalid      ContributionErrorCode = "protocol_range_invalid"
	CodeProtocolIncompatible      ContributionErrorCode = "protocol_incompatible"
	CodeComponentDuplicate        ContributionErrorCode = "component_id_duplicate"
	CodeComponentUnknown          ContributionErrorCode = "component_reference_unknown"
	CodeAssetPathInvalid          ContributionErrorCode = "asset_path_invalid"
	CodePlacementUnsupported      ContributionErrorCode = "surface_placement_unsupported"
	CodeArtifactInvalid           ContributionErrorCode = "artifact_invalid"
	CodeArtifactPlatformDuplicate ContributionErrorCode = "artifact_platform_duplicate"
	CodeOperationSchemaInvalid    ContributionErrorCode = "operation_schema_invalid"
	CodeOperationPolicyInvalid    ContributionErrorCode = "operation_policy_invalid"
	CodeOperationLimitInvalid     ContributionErrorCode = "operation_limit_invalid"
	CodeScopeUnknown              ContributionErrorCode = "scope_unknown"
	CodeHostFeatureUnsupported    ContributionErrorCode = "host_feature_unsupported"
)

const (
	HostFeatureAssistantProgramV1       = "assistant_program_v1"
	HostFeatureSpecialistSetupJourneyV1 = "specialist_setup_journey_v1"
	// HostFeatureSetupQuestsV2 is the four-step project_setup quest contract.
	// setup_quests_v1 (the retired five-step shape) is no longer supported, so
	// a manifest requiring it fails like any unknown feature.
	HostFeatureSetupQuestsV2               = "setup_quests_v2"
	HostFeatureTemplateGroupRequirementsV1 = "template_group_requirements_v1"
	// HostFeatureBlueprintInputsV1 is the typed `inputs` declaration a blueprint
	// uses to ask for values at creation time. A host that does not advertise it
	// decodes such a manifest strictly and rejects the whole blueprint, so a
	// plugin release that uses inputs declares this feature and is refused
	// before install rather than landing as an unusable blueprint.
	HostFeatureBlueprintInputsV1 = "blueprint_inputs_v1"
	// HostFeatureBlueprintIntakeV1 gates the inert intake declaration and its
	// bundled skill/source-review contract for plugin blueprints.
	HostFeatureBlueprintIntakeV1         = "blueprint_intake_v1"
	HostFeatureIndependentProgramHomesV1 = "independent_program_homes_v1"
	// HostFeatureHomeProfileV1 gates a Home declaration's `home_profile` section
	// and a project plugin's `home_profile_facts` operation. An older host
	// decodes either key strictly and rejects the whole package, so a release
	// that uses one declares this feature and is refused before install.
	HostFeatureHomeProfileV1 = "home_profile_v1"
	// HostFeatureResourceWorkspacesV1 gates resource workspaces: a Home
	// attachment's workspace_kind/label/description, a blueprint team's
	// workspace_kind, and a top-level `resource_catalog`. An older host rejects
	// those fields strictly, so a release that uses them is refused before
	// install and its resolver steps down to an older release.
	HostFeatureResourceWorkspacesV1 = "resource_workspaces_v1"
	// HostFeatureProjectCardWordsV1 gates a Home declaration's `project_card`
	// section: the package's words for the project card, the Home roster and
	// the facts line. An older host decodes the key strictly and rejects the
	// whole package, so a release that declares it requires this feature.
	HostFeatureProjectCardWordsV1 = "project_card_words_v1"
	// HostFeatureProjectFactsV1 gates a project plugin's `project_facts`: the
	// read-only operation that reads the project files the host names and returns
	// each song's facts. An older host decodes the key strictly and rejects the
	// whole package, so a release that declares it requires this feature.
	HostFeatureProjectFactsV1 = "project_facts_v1"
	// HostFeatureHomeCreationNameV1 gates a new-group default without changing
	// the pinned station_name of any existing independent Home.
	HostFeatureHomeCreationNameV1 = "home_creation_name_v1"
	// HostFeatureHomeDisplayWordsV1 permits reviewed type and staffing copy
	// changes in existing Bases. It never changes a workspace's name.
	HostFeatureHomeDisplayWordsV1 = "home_display_words_v1"
	// HostFeatureHomeSheetV1 gates a Home declaration's `project_sheet` section
	// and an app plugin's `sheet_fill` operation, which replaces `project_facts`.
	// An older host decodes either key strictly and rejects the whole package, so
	// a release that uses one declares this feature and its resolver steps down.
	HostFeatureHomeSheetV1 = "home_sheet_v1"
	// HostFeaturePluginDashboardV1 gates a top-level `dashboard`: the plugin's
	// own page, shown as an extra workspace tab in the same sandboxed frame as a
	// user dashboard. An older host decodes the key strictly and rejects the
	// whole package, so a release that declares one requires this feature.
	HostFeaturePluginDashboardV1 = "plugin_dashboard_v1"
	// HostFeaturePluginDashboardHostsV1 gates a dashboard's `hosts`: the
	// outside services its page may ask Ori to fetch from. It is required in
	// addition to plugin_dashboard_v1.
	HostFeaturePluginDashboardHostsV1 = "plugin_dashboard_hosts_v1"
	// HostFeaturePluginDashboardKeysV1 gates a dashboard's `keys`: keys the
	// user gives Ori, which Ori sends to one declared host each. It is
	// required in addition to plugin_dashboard_hosts_v1.
	HostFeaturePluginDashboardKeysV1 = "plugin_dashboard_keys_v1"
	// HostFeaturePluginDashboardTreeV1 gates a dashboard's `file_tree`: columns
	// Ori adds to the Files tab on the plugin's own Home, drawn by Ori with no
	// plugin code. A tree does not require plugin_dashboard_v1, which gates the
	// page kind. An older host rejects the whole package before decoding it.
	HostFeaturePluginDashboardTreeV1 = "plugin_dashboard_tree_v1"
	// HostFeatureProjectCardTagsFieldV1 gates a `project_card` field of kind
	// `tags`: a few short values per project in the owner's own words, which
	// Ori offers back, adds to or removes from many projects at once and groups
	// the list by. Only the owner sets them. An older host rejects the whole
	// package before decoding it.
	HostFeatureProjectCardTagsFieldV1 = "project_card_tags_field_v1"
	// HostFeaturePluginDashboardPageAndTreeV1 gates a dashboard that declares
	// both kinds: a page of its own and a `file_tree`. It is required in
	// addition to plugin_dashboard_v1 and plugin_dashboard_tree_v1. A host that
	// knows those two but not this one refuses the pair as invalid, so a release
	// that declares both requires this feature and its resolver steps down.
	HostFeaturePluginDashboardPageAndTreeV1 = "plugin_dashboard_page_and_tree_v1"
	// HostFeaturePluginDashboardHomeLabelsV1 gates a dashboard page that reads
	// `home.labels`: each project's tags and the name of the folder it is
	// grouped under, the owner's own words. A host without the feature does not
	// know the data group and refuses it as unknown, so a release that reads it
	// requires this feature and its resolver steps down.
	HostFeaturePluginDashboardHomeLabelsV1 = "plugin_dashboard_home_labels_v1"
	// HostFeaturePluginDashboardScreensV1 gates a dashboard's `screens`: the
	// screens of Ori's own its page may ask Ori to show, such as Ori's screen
	// for one project. A host without the feature decodes the key strictly and
	// rejects the whole package, so a release that declares any requires this
	// feature and its resolver steps down.
	HostFeaturePluginDashboardScreensV1 = "plugin_dashboard_screens_v1"
	// HostFeaturePluginDashboardListScreenV1 gates the `home.project_list`
	// screen: Ori's own list of a Home's projects, which a page that declares
	// it stands in front of (the workspace page then leaves Ori's own button
	// for that list out). It is required in addition to
	// plugin_dashboard_screens_v1. A host that knows that feature but not this
	// screen refuses the screen as unknown, so a release that declares it
	// requires this feature and its resolver steps down.
	HostFeaturePluginDashboardListScreenV1 = "plugin_dashboard_list_screen_v1"
	// HostFeaturePluginDashboardHomeFillV1 gates both halves of a page that
	// leads a Base's owner to filling in its projects: the `home.fill` read
	// (how the filling stands, in counts and fixed codes) and the `home.fill`
	// screen (Ori's own question about it). Both arrived together, so one
	// feature covers them. A host without it does not know the group or the
	// screen and would refuse them as unknown, so a release that uses either
	// requires this feature and its resolver steps down.
	HostFeaturePluginDashboardHomeFillV1 = "plugin_dashboard_home_fill_v1"
	// HostFeatureProjectCardTagKindsV1 gates `tag_kinds` on a `project_card`
	// tags field: kinds (such as a genre or a mood) with starter words the host
	// offers by kind wherever the owner picks tags, and each Base's own list of
	// them, which only the owner changes. It is required in addition to
	// project_card_tags_field_v1. A host without it reads the required features
	// before the strict decode, so a release that declares kinds is "needs a
	// newer host" there and its resolver steps down.
	HostFeatureProjectCardTagKindsV1 = "project_card_tag_kinds_v1"
	// HostFeatureHomeProjectTeamsV1 lets a Base's package ship one project team
	// for that Base, and means this host picks each project's team by its file
	// type when a Base allows more than one. A package whose blueprint names a
	// Base the same package declares must require it (ResolvePluginBlueprints);
	// a host without it refuses the release and its resolver steps down.
	HostFeatureHomeProjectTeamsV1 = "home_project_teams_v1"
	// A v1 experience is installed as a whole. Older hosts step down before
	// decoding an unknown declaration or adopting any of its panels.
	HostFeatureHomeSetupIntroV1     = "home_setup_intro_v1"
	HostFeatureHomeOverviewV1       = "home_overview_v1"
	HostFeatureHomeManagerActionsV1 = "home_manager_actions_v1"
	// HostFeatureHomeStudioQuestionsV1 allows pinned studio interview copy,
	// not executable steps or access to any of the owner's answers.
	HostFeatureHomeStudioQuestionsV1 = "home_studio_questions_v1"
	// HostFeatureResourceCatalogSurfaceV1 gates a top-level
	// `resource_catalog_surface`: the one pop-up a resource catalog's plugin may
	// open from the catalog page of each workspace bound to that catalog. It is
	// required in addition to resource_workspaces_v1. An older host decodes the
	// key strictly and rejects the whole package, so a release that declares it
	// requires this feature and its resolver steps down.
	HostFeatureResourceCatalogSurfaceV1 = "resource_catalog_surface_v1"
	// HostFeatureProjectStageV1 gates `host_context: ["project_stage"]` on an
	// operation: the host then adds the stage the owner gave the workspace's own
	// project in its Base to that operation's context. An older host decodes the
	// key strictly and rejects the whole package, so a release that asks requires
	// this feature and its resolver steps down.
	HostFeatureProjectStageV1 = "project_stage_v1"
)

// MaxRequiredHostFeatures bounds a manifest's requires_host_features. It was 8
// until the reviewed music Home package required exactly 8, then 16 until that
// package required all 16 and its plain song team needed two more. A manifest
// over the bound is refused as host_feature_unsupported, so a host with the
// older bound steps down from a release that needs more, as it does from one
// naming a feature it lacks. A reviewed floor names at most as many.
const MaxRequiredHostFeatures = 24

// hostFeatures is what this build advertises. It is the one list: a second copy
// somewhere else drifts the moment a feature is added, and a plugin requiring
// the missing one then installs cleanly while its blueprints stay quietly
// inactive. Callers that need to answer "can this host run that contribution?"
// use HostFeatures or ValidateForHost rather than writing the set out again.
var hostFeatures = []string{
	HostFeatureAssistantProgramV1,
	HostFeatureSpecialistSetupJourneyV1,
	HostFeatureSetupQuestsV2,
	HostFeatureTemplateGroupRequirementsV1,
	HostFeatureBlueprintInputsV1,
	HostFeatureBlueprintIntakeV1,
	HostFeatureIndependentProgramHomesV1,
	HostFeatureHomeProfileV1,
	HostFeatureResourceWorkspacesV1,
	HostFeatureProjectCardWordsV1,
	HostFeatureProjectFactsV1,
	HostFeatureHomeCreationNameV1,
	HostFeatureHomeSheetV1,
	HostFeaturePluginDashboardV1,
	HostFeaturePluginDashboardHostsV1,
	HostFeaturePluginDashboardKeysV1,
	HostFeaturePluginDashboardTreeV1,
	HostFeatureProjectCardTagsFieldV1,
	HostFeaturePluginDashboardPageAndTreeV1,
	HostFeaturePluginDashboardHomeLabelsV1,
	HostFeaturePluginDashboardScreensV1,
	HostFeaturePluginDashboardListScreenV1,
	HostFeaturePluginDashboardHomeFillV1,
	HostFeatureHomeDisplayWordsV1,
	HostFeatureProjectCardTagKindsV1,
	HostFeatureHomeProjectTeamsV1,
	HostFeatureHomeSetupIntroV1,
	HostFeatureHomeOverviewV1,
	HostFeatureHomeManagerActionsV1,
	HostFeatureHomeStudioQuestionsV1,
	HostFeatureResourceCatalogSurfaceV1,
	HostFeatureProjectStageV1,
}

// HostFeatures returns the features this build advertises, newest last.
func HostFeatures() []string {
	return append([]string(nil), hostFeatures...)
}

// HostSupportsFeatures reports whether this build advertises every required
// feature, rejecting a duplicate the way ValidateForHost does.
func HostSupportsFeatures(required []string) bool {
	available := make(map[string]struct{}, len(hostFeatures))
	for _, feature := range hostFeatures {
		available[feature] = struct{}{}
	}
	seen := make(map[string]struct{}, len(required))
	for _, feature := range required {
		feature = strings.TrimSpace(feature)
		if _, ok := available[feature]; !ok {
			return false
		}
		if _, duplicate := seen[feature]; duplicate {
			return false
		}
		seen[feature] = struct{}{}
	}
	return true
}

// ContributionError is safe to project during local plugin validation. It
// identifies the rejected component/field without including filesystem paths,
// command lines, artifact bytes, or raw service errors.
type ContributionError struct {
	Code      ContributionErrorCode
	Component string
	Field     string
	Reason    string
	Err       error
}

func (e *ContributionError) Error() string {
	location := strings.Trim(strings.TrimSpace(e.Component)+"."+strings.TrimSpace(e.Field), ".")
	if location == "" {
		location = "contribution"
	}
	if e.Reason != "" {
		return fmt.Sprintf("plugin surface %s: %s (%s)", location, e.Reason, e.Code)
	}
	return fmt.Sprintf("plugin surface %s is invalid (%s)", location, e.Code)
}

func (e *ContributionError) Unwrap() error { return e.Err }

type ProtocolRange struct {
	Min int `json:"min"`
	Max int `json:"max,omitempty"`
}

type ManifestIdentity struct {
	Format  SourceFormat
	Name    string
	Version string
}

// ValidateContributionIdentity requires one portable Claude/Codex identity and
// rejects confusion between any present host manifests and the Ori contribution.
func ValidateContributionIdentity(contribution *SurfaceContribution, identities []ManifestIdentity) error {
	if contribution == nil || len(identities) == 0 {
		return contributionError(CodeBaseManifestRequired, "manifest", "identity", "an Ori contribution requires a Claude or Codex base manifest", nil)
	}
	wantName := strings.ToLower(strings.TrimSpace(contribution.Name))
	wantVersion := strings.TrimSpace(contribution.Version)
	for _, identity := range identities {
		name := strings.ToLower(strings.TrimSpace(identity.Name))
		version := strings.TrimSpace(identity.Version)
		if name == "" || version == "" || name != wantName || version != wantVersion {
			return contributionError(CodeIdentityMismatch, "manifest", "identity", "Claude, Codex, and Ori name/version must match", nil)
		}
	}
	return nil
}

type SurfaceContribution struct {
	SchemaVersion        int                     `json:"schema_version"`
	Name                 string                  `json:"name"`
	Version              string                  `json:"version"`
	Protocol             ProtocolRange           `json:"protocol"`
	RequiresHostFeatures []string                `json:"requires_host_features,omitempty"`
	Capabilities         []ContributedCapability `json:"capabilities,omitempty"`
	Services             []ContributedService    `json:"services,omitempty"`
	// HomeProfileFacts names the one read-only operation that reports facts
	// about this plugin's own application for a Home profile. A manifest that
	// declares it must require the home_profile_v1 host feature.
	HomeProfileFacts *HomeProfileFactsRef `json:"home_profile_facts,omitempty"`
	// ProjectFacts names the one read-only operation that reads the project
	// files the host names, for the formats it lists. A manifest that declares it
	// must require the project_facts_v1 host feature.
	ProjectFacts *ProjectFactsRef `json:"project_facts,omitempty"`
	// SheetFill names the one read-only operation that fills a Home's sheet from
	// the project files the host names. A manifest that declares it must require
	// the home_sheet_v1 host feature.
	SheetFill *SheetFillRef `json:"sheet_fill,omitempty"`
	// ResourceCatalog is a resource workspace's catalog declaration, held raw
	// so it is decoded by its own strict reader (duplicate keys included). A
	// manifest that declares it must require resource_workspaces_v1.
	ResourceCatalog json.RawMessage `json:"resource_catalog,omitempty"`
	// CatalogSurface is the pop-up that catalog's page offers. A manifest that
	// declares it must require resource_catalog_surface_v1.
	CatalogSurface        *ContributedCatalogSurface              `json:"resource_catalog_surface,omitempty"`
	Blueprints            []ContributedBlueprint                  `json:"blueprints,omitempty"`
	AssistantProgramHomes []projecttemplates.AssistantProgramHome `json:"assistant_program_homes,omitempty"`
	SetupQuests           []SetupQuest                            `json:"setup_quests,omitempty"`
	// Dashboard is the plugin's one full-page workspace tab, or its declared
	// file tree. It needs no service. A manifest that declares a page must
	// require plugin_dashboard_v1, and one that declares a tree
	// plugin_dashboard_tree_v1.
	Dashboard *ContributedDashboard `json:"dashboard,omitempty"`
}

type ContributedCapability struct {
	ID              string                      `json:"id"`
	Version         int                         `json:"version"`
	Display         ContributionDisplay         `json:"display"`
	ServiceID       string                      `json:"service_id,omitempty"`
	Surfaces        []ContributedSurface        `json:"surfaces,omitempty"`
	RuntimeProvider *ContributedRuntimeProvider `json:"runtime_provider"`
	AgentOperations []string                    `json:"agent_operations,omitempty"`
}

type ContributionDisplay struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
}

type ContributedSurface struct {
	ID                  string                    `json:"id"`
	Label               string                    `json:"label"`
	Description         string                    `json:"description,omitempty"`
	Icon                ContributionIcon          `json:"icon"`
	Placement           string                    `json:"placement"`
	EntryAsset          string                    `json:"entry_asset"`
	Modal               ContributionModal         `json:"modal"`
	StatusOperation     string                    `json:"status_operation,omitempty"`
	Operations          []string                  `json:"operations,omitempty"`
	Polling             ContributionPolling       `json:"polling"`
	HostIntents         ContributionHostIntents   `json:"host_intents"`
	TaskTemplates       []ContributedTaskTemplate `json:"task_templates,omitempty"`
	DefaultTaskTemplate string                    `json:"default_task_template,omitempty"`
}

type ContributionIcon struct {
	Kind  string `json:"kind"`
	Value string `json:"value"`
}

type ContributionModal struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

type ContributionPolling struct {
	MapSeconds  int `json:"map_seconds"`
	OpenSeconds int `json:"open_seconds"`
}

type ContributionHostIntents struct {
	// AskOri is retired. It is still decoded (the strict decode rejects an
	// unknown key, so dropping it would stop older releases mounting) but the
	// host never advertises or honors it.
	AskOri       ContributionAskOri    `json:"ask_ori"`
	OpenSetup    ContributionOpenSetup `json:"open_setup"`
	Confirmation bool                  `json:"confirmation"`
	State        bool                  `json:"state"`
	Close        bool                  `json:"close"`
}

type ContributionAskOri struct {
	RequiredCapabilities []string `json:"required_capabilities,omitempty"`
}

type ContributionOpenSetup struct {
	ProviderID string `json:"provider_id,omitempty"`
}

type ContributedTaskTemplate struct {
	ID                   string          `json:"id"`
	Label                string          `json:"label"`
	Description          string          `json:"description,omitempty"`
	Title                string          `json:"title"`
	Instructions         string          `json:"instructions"`
	RequiredCapabilities []string        `json:"required_capabilities"`
	AutoStart            bool            `json:"auto_start"`
	InputSchema          json.RawMessage `json:"input_schema"`
}

type ContributedRuntimeProvider struct {
	ID             string                    `json:"id"`
	RequirementKey string                    `json:"requirement_key"`
	Operations     RuntimeProviderOperations `json:"operations"`
	Scopes         []string                  `json:"scopes,omitempty"`
}

type RuntimeProviderOperations struct {
	Prerequisites string `json:"prerequisites"`
	Readiness     string `json:"readiness"`
	LiveStatus    string `json:"live_status"`
	Verify        string `json:"verify"`
	Repair        string `json:"repair"`
}

type ContributedService struct {
	ID              string                 `json:"id"`
	Transport       string                 `json:"transport"`
	ProtocolVersion int                    `json:"protocol_version"`
	Entrypoint      ServiceEntrypoint      `json:"entrypoint"`
	Artifacts       []ContributedArtifact  `json:"artifacts"`
	Operations      []ContributedOperation `json:"operations"`
}

type ServiceEntrypoint struct {
	ArtifactID string   `json:"artifact_id"`
	Args       []string `json:"args,omitempty"`
}

type ContributedArtifact struct {
	ID     string         `json:"id"`
	OS     string         `json:"os"`
	Arch   string         `json:"arch"`
	Source ArtifactSource `json:"source"`
	SHA256 string         `json:"sha256"`
	Size   int64          `json:"size"`
}

type ArtifactSource struct {
	Kind string `json:"kind"`
	Path string `json:"path,omitempty"`
	URL  string `json:"url,omitempty"`
}

type ContributedOperation struct {
	ID             string          `json:"id"`
	InputSchema    json.RawMessage `json:"input_schema"`
	OutputSchema   json.RawMessage `json:"output_schema"`
	MaxOutputBytes int             `json:"max_output_bytes"`
	TimeoutClass   string          `json:"timeout_class"`
	Policy         string          `json:"policy"`
	Scopes         []string        `json:"scopes,omitempty"`
	// HostContext names what the host tells this operation beyond the context
	// every operation gets. Its one name is HostContextProjectStage.
	HostContext []string `json:"host_context,omitempty"`
}

type ContributedBlueprint struct {
	ID           string   `json:"id"`
	Version      int      `json:"version"`
	Manifest     string   `json:"manifest"`
	Skeleton     string   `json:"skeleton"`
	Capabilities []string `json:"capabilities"`
}

// PublicContribution is the executable-free projection suitable for list and
// preview APIs after trust details have been reported separately.
type PublicContribution struct {
	Protocol              ProtocolRange                `json:"protocol"`
	Capabilities          []PublicCapability           `json:"capabilities,omitempty"`
	Blueprints            []PublicBlueprint            `json:"blueprints,omitempty"`
	AssistantProgramHomes []PublicAssistantProgramHome `json:"assistant_program_homes,omitempty"`
	Dashboard             *PublicDashboard             `json:"dashboard,omitempty"`
	CatalogSurface        *PublicCatalogSurface        `json:"resource_catalog_surface,omitempty"`
}

type PublicCapability struct {
	ID       string              `json:"id"`
	Version  int                 `json:"version"`
	Display  ContributionDisplay `json:"display"`
	Surfaces []PublicSurface     `json:"surfaces,omitempty"`
}

type PublicSurface struct {
	ID          string              `json:"id"`
	Label       string              `json:"label"`
	Description string              `json:"description,omitempty"`
	Icon        ContributionIcon    `json:"icon"`
	Placement   string              `json:"placement"`
	Modal       ContributionModal   `json:"modal"`
	Polling     ContributionPolling `json:"polling"`
}

type PublicBlueprint struct {
	ID      string `json:"id"`
	Version int    `json:"version"`
}

type PublicAssistantProgramHome struct {
	ID          string `json:"id"`
	Version     int    `json:"version"`
	StationName string `json:"station_name"`
}

func ParseSurfaceContribution(data []byte) (*SurfaceContribution, error) {
	if len(bytes.TrimSpace(data)) == 0 || len(data) > maxSurfaceManifestSize {
		return nil, contributionError(CodeContributionInvalid, "manifest", "", "manifest is empty or exceeds 1 MiB", nil)
	}
	// A release that needs a host feature this build lacks may also use a key
	// this build does not know, which the strict decode below would report as a
	// broken manifest. Read the required features first, leniently, so such a
	// release is "needs a newer host" and the resolver steps down to an older
	// one (assistant-reads-projects).
	if err := requiredFeaturesKnown(data, hostFeatures); err != nil {
		return nil, err
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	var contribution SurfaceContribution
	if err := decoder.Decode(&contribution); err != nil || decoder.Decode(&struct{}{}) != io.EOF {
		return nil, contributionError(CodeContributionInvalid, "manifest", "", "manifest contains an unknown field or invalid JSON", err)
	}
	if err := contribution.Validate(); err != nil {
		return nil, err
	}
	return &contribution, nil
}

// requiredFeaturesKnown reads only a manifest's requires_host_features and
// reports a feature this host does not advertise as CodeHostFeatureUnsupported.
// A manifest whose features cannot be read this way is left to the strict
// decode, which says what is wrong with it.
func requiredFeaturesKnown(data []byte, available []string) error {
	var head struct {
		RequiresHostFeatures []string `json:"requires_host_features"`
	}
	if json.Unmarshal(data, &head) != nil {
		return nil
	}
	known := make(map[string]struct{}, len(available))
	for _, feature := range available {
		known[feature] = struct{}{}
	}
	for _, feature := range head.RequiresHostFeatures {
		if _, ok := known[strings.TrimSpace(feature)]; !ok {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", unavailableHostFeatureReason(feature), nil)
		}
	}
	return nil
}

// hostFeatureName is the shape of every host feature name, so a refusal may
// repeat a manifest's unknown name without echoing arbitrary text.
var hostFeatureName = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

// unavailableHostFeatureReason names the first required feature this host
// lacks, so the owner sees which Ori feature the package needs. A name that is
// not shaped like a feature is not repeated.
func unavailableHostFeatureReason(feature string) string {
	feature = strings.TrimSpace(feature)
	if !hostFeatureName.MatchString(feature) {
		return "a required host feature is unavailable"
	}
	return "a required host feature is unavailable: " + feature
}

func (c *SurfaceContribution) Validate() error {
	return c.ValidateForHost(SurfaceProtocolVersion, hostFeatures)
}

// ValidateForHost applies the same strict contribution validation against an
// explicit host contract. Compatibility tests use it to prove that a plugin
// requiring a newer feature fails before any registration on an older host.
func (c *SurfaceContribution) ValidateForHost(protocolVersion int, hostFeatures []string) error {
	if c == nil {
		return contributionError(CodeContributionInvalid, "manifest", "", "manifest is required", nil)
	}
	if c.SchemaVersion != SurfaceSchemaVersion {
		return contributionError(CodeContributionInvalid, "manifest", "schema_version", "schema_version must be 1", nil)
	}
	if strings.TrimSpace(c.Name) == "" || strings.TrimSpace(c.Version) == "" || c.Name != strings.TrimSpace(c.Name) || c.Version != strings.TrimSpace(c.Version) {
		return contributionError(CodeContributionInvalid, "manifest", "identity", "name and version are required and canonical", nil)
	}
	maximum := c.Protocol.Max
	if maximum == 0 {
		maximum = c.Protocol.Min
		c.Protocol.Max = maximum
	}
	if c.Protocol.Min < 1 || maximum < c.Protocol.Min {
		return contributionError(CodeProtocolRangeInvalid, "manifest", "protocol", "protocol range is invalid", nil)
	}
	if protocolVersion < 1 || c.Protocol.Min > protocolVersion || maximum < protocolVersion {
		return contributionError(CodeProtocolIncompatible, "manifest", "protocol", "protocol range does not include the host version", nil)
	}
	if len(c.RequiresHostFeatures) > MaxRequiredHostFeatures {
		return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "too many host features are required", nil)
	}
	availableHostFeatures := make(map[string]struct{}, len(hostFeatures))
	for _, feature := range hostFeatures {
		feature = strings.TrimSpace(feature)
		if feature != "" {
			availableHostFeatures[feature] = struct{}{}
		}
	}
	seenHostFeatures := make(map[string]struct{}, len(c.RequiresHostFeatures))
	for _, feature := range c.RequiresHostFeatures {
		feature = strings.TrimSpace(feature)
		if _, available := availableHostFeatures[feature]; !available {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", unavailableHostFeatureReason(feature), nil)
		}
		if _, duplicate := seenHostFeatures[feature]; duplicate {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "required host features must be unique", nil)
		}
		seenHostFeatures[feature] = struct{}{}
	}
	if len(c.Capabilities) == 0 && len(c.Services) == 0 && len(c.Blueprints) == 0 && len(c.AssistantProgramHomes) == 0 && c.Dashboard == nil {
		return contributionError(CodeContributionInvalid, "manifest", "components", "at least one contribution is required", nil)
	}
	if len(c.Capabilities) > 16 || len(c.Services) > 8 || len(c.Blueprints) > 16 || len(c.AssistantProgramHomes) > projecttemplates.AssistantProgramHomeMaxEntries {
		return contributionError(CodeContributionInvalid, "manifest", "components", "component count exceeds v1 limits", nil)
	}
	if len(c.AssistantProgramHomes) > 0 {
		if err := canonicalID("manifest", "name", c.Name); err != nil {
			return err
		}
		if _, declared := seenHostFeatures[HostFeatureIndependentProgramHomesV1]; !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "assistant_program_homes requires independent_program_homes_v1", nil)
		}
	}
	for _, home := range c.AssistantProgramHomes {
		if home.Experience != nil && !HasHomeExperienceFeatures(c.RequiresHostFeatures) {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "a Base experience requires home_setup_intro_v1, home_overview_v1 and home_manager_actions_v1", nil)
		}
		if _, declared := seenHostFeatures[HostFeatureHomeCreationNameV1]; home.DefaultHomeName != "" && !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "default_home_name on a Base requires home_creation_name_v1", nil)
		}
	}
	for _, home := range c.AssistantProgramHomes {
		profile := home.HomeProfile
		if profile == nil {
			continue
		}
		if _, declared := seenHostFeatures[HostFeatureHomeProfileV1]; !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "home_profile requires home_profile_v1", nil)
		}
		if profile.StudioQuestions != nil {
			if _, declared := seenHostFeatures[HostFeatureHomeStudioQuestionsV1]; !declared {
				return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "studio_questions requires home_studio_questions_v1", nil)
			}
			if !profile.SupportsStudio(c.Name, home.ID) {
				return contributionError(CodeContributionInvalid, "manifest", "studio_questions", "studio_questions requires a Music Base with all four profile rows", nil)
			}
		}
	}
	for index := range c.AssistantProgramHomes {
		if c.AssistantProgramHomes[index].ProjectCard == nil {
			continue
		}
		if _, declared := seenHostFeatures[HostFeatureProjectCardWordsV1]; !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "project_card requires project_card_words_v1", nil)
		}
		if _, declared := seenHostFeatures[HostFeatureProjectCardTagsFieldV1]; c.AssistantProgramHomes[index].ProjectCard.DeclaresTagsField() && !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "a project_card tags field requires project_card_tags_field_v1", nil)
		}
		if _, declared := seenHostFeatures[HostFeatureProjectCardTagKindsV1]; c.AssistantProgramHomes[index].ProjectCard.DeclaresTagKinds() && !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "tag_kinds on a project_card tags field requires project_card_tag_kinds_v1", nil)
		}
	}
	if c.HomeProfileFacts != nil {
		if _, declared := seenHostFeatures[HostFeatureHomeProfileV1]; !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "home_profile_facts requires home_profile_v1", nil)
		}
	}
	if c.ProjectFacts != nil {
		if _, declared := seenHostFeatures[HostFeatureProjectFactsV1]; !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "project_facts requires project_facts_v1", nil)
		}
	}
	for index := range c.AssistantProgramHomes {
		if c.AssistantProgramHomes[index].ProjectSheet == nil {
			continue
		}
		if _, declared := seenHostFeatures[HostFeatureHomeSheetV1]; !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "project_sheet requires home_sheet_v1", nil)
		}
	}
	if c.SheetFill != nil {
		if _, declared := seenHostFeatures[HostFeatureHomeSheetV1]; !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "sheet_fill requires home_sheet_v1", nil)
		}
	}
	if c.declaresResourceWorkspaceFields() {
		if _, declared := seenHostFeatures[HostFeatureResourceWorkspacesV1]; !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "resource workspace declarations require resource_workspaces_v1", nil)
		}
	}
	if c.CatalogSurface != nil {
		if _, declared := seenHostFeatures[HostFeatureResourceCatalogSurfaceV1]; !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "resource_catalog_surface requires resource_catalog_surface_v1", nil)
		}
	}
	if c.asksForHostContext() {
		if _, declared := seenHostFeatures[HostFeatureProjectStageV1]; !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "host_context on an operation requires project_stage_v1", nil)
		}
	}
	// A declared tree alone needs only its own feature, and a page alone only
	// the page's. A dashboard that declares both needs both and the feature for
	// the pair, which is checked first so the refusal names it.
	if c.Dashboard.HasFileTree() && c.Dashboard.HasPage() {
		if _, declared := seenHostFeatures[HostFeaturePluginDashboardPageAndTreeV1]; !declared {
			// Page fields that make no page are a malformed tree on every host.
			// That stays contribution_invalid, as it was before a page could sit
			// beside a tree, so a release resolver rejects the release rather
			// than stepping down from it as one that needs a newer host.
			if c.Dashboard.Label == "" || c.Dashboard.EntryAsset == "" {
				return contributionError(CodeContributionInvalid, "dashboard", "file_tree", "a file tree takes a label, entry asset, data groups, operations, hosts or keys only as a whole page beside it", nil)
			}
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "a dashboard with both a page and a file_tree requires plugin_dashboard_page_and_tree_v1", nil)
		}
	}
	if c.Dashboard.HasFileTree() {
		if _, declared := seenHostFeatures[HostFeaturePluginDashboardTreeV1]; !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "a dashboard file_tree requires plugin_dashboard_tree_v1", nil)
		}
	}
	if c.Dashboard.HasPage() {
		if _, declared := seenHostFeatures[HostFeaturePluginDashboardV1]; !declared {
			return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "dashboard requires plugin_dashboard_v1", nil)
		}
		if len(c.Dashboard.Hosts) > 0 {
			if _, declared := seenHostFeatures[HostFeaturePluginDashboardHostsV1]; !declared {
				return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "dashboard hosts require plugin_dashboard_hosts_v1", nil)
			}
		}
		if len(c.Dashboard.Keys) > 0 {
			if _, declared := seenHostFeatures[HostFeaturePluginDashboardKeysV1]; !declared {
				return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "dashboard keys require plugin_dashboard_keys_v1", nil)
			}
		}
		if c.Dashboard.ReadsHomeLabels() {
			if _, declared := seenHostFeatures[HostFeaturePluginDashboardHomeLabelsV1]; !declared {
				return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "a dashboard that reads home.labels requires plugin_dashboard_home_labels_v1", nil)
			}
		}
		if c.Dashboard.AsksForScreens() {
			if _, declared := seenHostFeatures[HostFeaturePluginDashboardScreensV1]; !declared {
				return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "dashboard screens require plugin_dashboard_screens_v1", nil)
			}
		}
		if c.Dashboard.AsksForProjectList() {
			if _, declared := seenHostFeatures[HostFeaturePluginDashboardListScreenV1]; !declared {
				return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "the home.project_list screen requires plugin_dashboard_list_screen_v1", nil)
			}
		}
		if c.Dashboard.UsesHomeFill() {
			if _, declared := seenHostFeatures[HostFeaturePluginDashboardHomeFillV1]; !declared {
				return contributionError(CodeHostFeatureUnsupported, "manifest", "requires_host_features", "the home.fill read and screen require plugin_dashboard_home_fill_v1", nil)
			}
		}
	}
	if err := validateSetupQuests(c); err != nil {
		return contributionError(CodeContributionInvalid, "manifest", "setup_quests", "setup quest declarations are invalid", err)
	}
	if _, valid := recentDeclaration(c); !valid {
		return contributionError(CodeContributionInvalid, "services", recentOperation, "the recent-project reader must be private and match its v1 contract", nil)
	}
	return validateContributionComponents(c)
}

func (c SurfaceContribution) Public() PublicContribution {
	out := PublicContribution{Protocol: c.Protocol}
	for _, capability := range c.Capabilities {
		public := PublicCapability{ID: capability.ID, Version: capability.Version, Display: capability.Display}
		for _, surface := range capability.Surfaces {
			public.Surfaces = append(public.Surfaces, PublicSurface{
				ID: surface.ID, Label: surface.Label, Description: surface.Description,
				Icon: surface.Icon, Placement: surface.Placement, Modal: surface.Modal, Polling: surface.Polling,
			})
		}
		out.Capabilities = append(out.Capabilities, public)
	}
	for _, blueprint := range c.Blueprints {
		out.Blueprints = append(out.Blueprints, PublicBlueprint{ID: blueprint.ID, Version: blueprint.Version})
	}
	for _, home := range c.AssistantProgramHomes {
		out.AssistantProgramHomes = append(out.AssistantProgramHomes, PublicAssistantProgramHome{ID: home.ID, Version: home.Version, StationName: home.StationName})
	}
	if c.Dashboard != nil {
		public := c.Dashboard.Public()
		out.Dashboard = &public
	}
	if surface := c.CatalogSurface; surface != nil {
		out.CatalogSurface = &PublicCatalogSurface{Label: surface.Label, Description: surface.Description, Icon: surface.Icon, Modal: surface.Modal}
	}
	return out
}

func validateContributionComponents(c *SurfaceContribution) error {
	services := make(map[string]*ContributedService, len(c.Services))
	for index := range c.Services {
		service := &c.Services[index]
		component := "service:" + service.ID
		if err := canonicalID(component, "id", service.ID); err != nil {
			return err
		}
		if _, duplicate := services[service.ID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "id", "service id is duplicated", nil)
		}
		services[service.ID] = service
		if err := validateService(service); err != nil {
			return err
		}
	}
	if err := validateHomeProfileFacts(c.HomeProfileFacts, services); err != nil {
		return err
	}
	if err := validateProjectFacts(c.ProjectFacts, services); err != nil {
		return err
	}
	if err := validateSheetFill(c.SheetFill, services); err != nil {
		return err
	}
	if err := validateResourceCatalog(c, services); err != nil {
		return err
	}
	if err := validateCatalogSurface(c, services); err != nil {
		return err
	}
	if err := validateDashboard(c); err != nil {
		return err
	}

	capabilities := make(map[string]struct{}, len(c.Capabilities))
	for index := range c.Capabilities {
		capability := &c.Capabilities[index]
		component := "capability:" + capability.ID
		if err := canonicalID(component, "id", capability.ID); err != nil {
			return err
		}
		if _, duplicate := capabilities[capability.ID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "id", "capability id is duplicated", nil)
		}
		capabilities[capability.ID] = struct{}{}
		if err := validateCapabilityContribution(capability, services); err != nil {
			return err
		}
	}

	if err := validateHostContext(c); err != nil {
		return err
	}

	homes := make(map[string]struct{}, len(c.AssistantProgramHomes))
	for index := range c.AssistantProgramHomes {
		home := &c.AssistantProgramHomes[index]
		if err := projecttemplates.NormalizeAssistantProgramHome(home); err != nil {
			reason := "Assistant Program Base declaration is invalid"
			// A refused tag kind or starter word is named, so the package's
			// author can see which (tags-by-kind R2).
			var kinds *projecttemplates.TagKindsError
			if errors.As(err, &kinds) {
				reason += ": " + kinds.Detail
			}
			return contributionError(CodeContributionInvalid, "assistant_program_home:"+home.ID, "declaration", reason, err)
		}
		if _, duplicate := homes[home.ID]; duplicate {
			return contributionError(CodeComponentDuplicate, "assistant_program_home:"+home.ID, "id", "Assistant Program Base id is duplicated", nil)
		}
		homes[home.ID] = struct{}{}
	}

	blueprints := make(map[string]struct{}, len(c.Blueprints))
	for index := range c.Blueprints {
		blueprint := &c.Blueprints[index]
		component := "blueprint:" + blueprint.ID
		if err := canonicalID(component, "id", blueprint.ID); err != nil {
			return err
		}
		if _, duplicate := blueprints[blueprint.ID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "id", "blueprint id is duplicated", nil)
		}
		blueprints[blueprint.ID] = struct{}{}
		if blueprint.Version < 1 || !safeContributionPath(blueprint.Manifest) || !safeContributionPath(blueprint.Skeleton) {
			return contributionError(CodeAssetPathInvalid, component, "path", "blueprint paths or version are invalid", nil)
		}
		for _, capabilityID := range blueprint.Capabilities {
			if _, exists := capabilities[capabilityID]; !exists {
				return contributionError(CodeComponentUnknown, component, "capabilities", "blueprint references an unknown capability", nil)
			}
		}
	}
	return nil
}

func validateService(service *ContributedService) error {
	component := "service:" + service.ID
	if service.Transport != "mcp_stdio" || service.ProtocolVersion != SurfaceProtocolVersion {
		return contributionError(CodeContributionInvalid, component, "transport", "service must use MCP stdio protocol v1", nil)
	}
	if len(service.Artifacts) == 0 || len(service.Artifacts) > 16 || len(service.Operations) == 0 || len(service.Operations) > 128 {
		return contributionError(CodeContributionInvalid, component, "components", "service artifact/operation count is invalid", nil)
	}
	artifacts := make(map[string]struct{}, len(service.Artifacts))
	platforms := make(map[string]struct{}, len(service.Artifacts))
	for _, artifact := range service.Artifacts {
		if err := canonicalID("artifact:"+artifact.ID, "id", artifact.ID); err != nil {
			return err
		}
		if _, duplicate := artifacts[artifact.ID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "artifacts", "artifact id is duplicated", nil)
		}
		artifacts[artifact.ID] = struct{}{}
		platform := strings.ToLower(strings.TrimSpace(artifact.OS)) + "/" + strings.ToLower(strings.TrimSpace(artifact.Arch))
		if artifact.OS == "" || artifact.Arch == "" {
			return contributionError(CodeArtifactInvalid, "artifact:"+artifact.ID, "platform", "artifact platform is required", nil)
		}
		if _, duplicate := platforms[platform]; duplicate {
			return contributionError(CodeArtifactPlatformDuplicate, component, "artifacts", "artifact platform is duplicated", nil)
		}
		platforms[platform] = struct{}{}
		if !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(artifact.SHA256) || artifact.Size < 1 {
			return contributionError(CodeArtifactInvalid, "artifact:"+artifact.ID, "digest", "artifact digest or size is invalid", nil)
		}
		switch artifact.Source.Kind {
		case "bundled":
			if !safeContributionPath(artifact.Source.Path) || artifact.Source.URL != "" {
				return contributionError(CodeAssetPathInvalid, "artifact:"+artifact.ID, "source.path", "bundled artifact path is invalid", nil)
			}
		case "https":
			if !strings.HasPrefix(artifact.Source.URL, "https://") || artifact.Source.Path != "" {
				return contributionError(CodeArtifactInvalid, "artifact:"+artifact.ID, "source.url", "artifact URL must use HTTPS", nil)
			}
		default:
			return contributionError(CodeArtifactInvalid, "artifact:"+artifact.ID, "source.kind", "artifact source kind is unsupported", nil)
		}
	}
	if _, exists := artifacts[service.Entrypoint.ArtifactID]; !exists {
		return contributionError(CodeComponentUnknown, component, "entrypoint.artifact_id", "entrypoint references an unknown artifact", nil)
	}
	if len(service.Entrypoint.Args) > 32 {
		return contributionError(CodeContributionInvalid, component, "entrypoint.args", "too many entrypoint arguments", nil)
	}
	for _, arg := range service.Entrypoint.Args {
		if len(arg) > 256 || strings.ContainsRune(arg, 0) {
			return contributionError(CodeContributionInvalid, component, "entrypoint.args", "entrypoint argument is invalid", nil)
		}
	}
	operations := make(map[string]struct{}, len(service.Operations))
	for index := range service.Operations {
		operation := &service.Operations[index]
		if err := canonicalID("operation:"+operation.ID, "id", operation.ID); err != nil {
			return err
		}
		if _, duplicate := operations[operation.ID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "operations", "operation id is duplicated", nil)
		}
		operations[operation.ID] = struct{}{}
		if err := validateOperationContribution(operation); err != nil {
			return err
		}
	}
	return nil
}

func validateCapabilityContribution(capability *ContributedCapability, services map[string]*ContributedService) error {
	component := "capability:" + capability.ID
	if capability.Version < 1 || invalidText(capability.Display.Name, 120, false) || invalidText(capability.Display.Description, 500, true) {
		return contributionError(CodeContributionInvalid, component, "display", "capability version or display text is invalid", nil)
	}
	var service *ContributedService
	if capability.ServiceID != "" {
		service = services[capability.ServiceID]
		if service == nil {
			return contributionError(CodeComponentUnknown, component, "service_id", "capability references an unknown service", nil)
		}
	}
	operationSet := make(map[string]struct{})
	if service != nil {
		for _, operation := range service.Operations {
			operationSet[operation.ID] = struct{}{}
		}
	}
	seenSurfaces := make(map[string]struct{}, len(capability.Surfaces))
	for _, surface := range capability.Surfaces {
		if err := canonicalID("surface:"+surface.ID, "id", surface.ID); err != nil {
			return err
		}
		if _, duplicate := seenSurfaces[surface.ID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "surfaces", "surface id is duplicated", nil)
		}
		seenSurfaces[surface.ID] = struct{}{}
		requirementKey := ""
		if capability.RuntimeProvider != nil {
			requirementKey = capability.RuntimeProvider.RequirementKey
		}
		if err := validateSurfaceContribution(component, surface, operationSet, requirementKey); err != nil {
			return err
		}
	}
	for _, operationID := range capability.AgentOperations {
		if _, exists := operationSet[operationID]; !exists {
			return contributionError(CodeComponentUnknown, component, "agent_operations", "agent operation is unknown", nil)
		}
	}
	if capability.RuntimeProvider != nil {
		if service == nil {
			return contributionError(CodeComponentUnknown, component, "runtime_provider", "runtime provider requires a service", nil)
		}
		provider := capability.RuntimeProvider
		if err := canonicalID("provider:"+provider.ID, "id", provider.ID); err != nil {
			return err
		}
		if err := canonicalID("provider:"+provider.ID, "requirement_key", provider.RequirementKey); err != nil {
			return err
		}
		for _, operationID := range []string{provider.Operations.Prerequisites, provider.Operations.Readiness, provider.Operations.LiveStatus, provider.Operations.Verify, provider.Operations.Repair} {
			if _, exists := operationSet[operationID]; !exists {
				return contributionError(CodeComponentUnknown, "provider:"+provider.ID, "operations", "provider operation is unknown", nil)
			}
		}
		for _, scope := range provider.Scopes {
			if !knownSymbolicScope(scope) {
				return contributionError(CodeScopeUnknown, "provider:"+provider.ID, "scopes", "provider scope is unknown", nil)
			}
		}
	}
	return nil
}

func validateSurfaceContribution(capability string, surface ContributedSurface, operations map[string]struct{}, requirementKey string) error {
	component := capability + "/surface:" + surface.ID
	if invalidText(surface.Label, 120, false) || invalidText(surface.Description, 500, true) {
		return contributionError(CodeContributionInvalid, component, "display", "surface text is invalid", nil)
	}
	if surface.Placement != "map_modal" && surface.Placement != "project_entry" {
		return contributionError(CodePlacementUnsupported, component, "placement", "placement is unsupported", nil)
	}
	if !safeContributionPath(surface.EntryAsset) || path.Ext(surface.EntryAsset) != ".html" {
		return contributionError(CodeAssetPathInvalid, component, "entry_asset", "entry asset must be a safe relative HTML path", nil)
	}
	if surface.Icon.Kind != "host" || !canonicalIDValue(surface.Icon.Value) {
		return contributionError(CodeContributionInvalid, component, "icon", "host icon token is invalid", nil)
	}
	if surface.Modal.Width < 320 || surface.Modal.Width > 1600 || surface.Modal.Height < 240 || surface.Modal.Height > 1200 {
		return contributionError(CodeContributionInvalid, component, "modal", "modal dimensions are invalid", nil)
	}
	if surface.Polling.MapSeconds < 5 || surface.Polling.MapSeconds > 60 || surface.Polling.OpenSeconds < 1 || surface.Polling.OpenSeconds > 60 {
		return contributionError(CodeContributionInvalid, component, "polling", "polling interval is invalid", nil)
	}
	seen := make(map[string]struct{}, len(surface.Operations))
	for _, operationID := range surface.Operations {
		if _, exists := operations[operationID]; !exists {
			return contributionError(CodeComponentUnknown, component, "operations", "surface operation is unknown", nil)
		}
		if _, duplicate := seen[operationID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "operations", "surface operation is duplicated", nil)
		}
		seen[operationID] = struct{}{}
	}
	if surface.StatusOperation != "" {
		if _, declared := seen[surface.StatusOperation]; !declared {
			return contributionError(CodeComponentUnknown, component, "status_operation", "status operation is not declared on the surface", nil)
		}
	}
	for _, capabilityID := range surface.HostIntents.AskOri.RequiredCapabilities {
		if !canonicalIDValue(capabilityID) {
			return contributionError(CodeContributionInvalid, component, "host_intents.ask_ori", "retired ask_ori capability id is invalid", nil)
		}
	}
	if providerID := surface.HostIntents.OpenSetup.ProviderID; providerID != "" && !canonicalIDValue(providerID) {
		return contributionError(CodeContributionInvalid, component, "host_intents.open_setup", "Setup provider id is invalid", nil)
	}
	seenTemplates := make(map[string]struct{}, len(surface.TaskTemplates))
	for _, template := range surface.TaskTemplates {
		if err := validateContributedTaskTemplate(component, template, requirementKey); err != nil {
			return err
		}
		if _, duplicate := seenTemplates[template.ID]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "task_templates", "task template is duplicated", nil)
		}
		seenTemplates[template.ID] = struct{}{}
	}
	if surface.DefaultTaskTemplate != "" {
		if _, exists := seenTemplates[surface.DefaultTaskTemplate]; !exists {
			return contributionError(CodeComponentUnknown, component, "default_task_template", "default task template is unknown", nil)
		}
	}
	if surface.Placement == "project_entry" && (len(surface.TaskTemplates) == 0 || surface.DefaultTaskTemplate == "") {
		return contributionError(CodeContributionInvalid, component, "task_templates", "project_entry requires a default task template", nil)
	}
	return nil
}

func validateContributedTaskTemplate(component string, template ContributedTaskTemplate, requirementKey string) error {
	if !canonicalIDValue(template.ID) || invalidText(template.Label, 120, false) || invalidText(template.Description, 500, true) ||
		invalidTaskText(template.Title, 300) || invalidTaskText(template.Instructions, 16<<10) {
		return contributionError(CodeContributionInvalid, component, "task_templates", "task template metadata is invalid", nil)
	}
	if len(template.RequiredCapabilities) == 0 || len(template.RequiredCapabilities) > 16 {
		return contributionError(CodeContributionInvalid, component, "task_templates.required_capabilities", "task capabilities are invalid", nil)
	}
	seen := make(map[string]struct{}, len(template.RequiredCapabilities))
	for _, capability := range template.RequiredCapabilities {
		if !canonicalIDValue(capability) || capability != requirementKey {
			return contributionError(CodeContributionInvalid, component, "task_templates.required_capabilities", "task capability is not owned by this contribution", nil)
		}
		if _, duplicate := seen[capability]; duplicate {
			return contributionError(CodeComponentDuplicate, component, "task_templates.required_capabilities", "task capability is duplicated", nil)
		}
		seen[capability] = struct{}{}
	}
	if len(template.InputSchema) == 0 || len(template.InputSchema) > 16<<10 || validateOperationSchema(template.InputSchema) != nil {
		return contributionError(CodeOperationSchemaInvalid, component, "task_templates.input_schema", "task variable schema is invalid", nil)
	}
	return nil
}

func invalidTaskText(value string, maximum int) bool {
	if !utf8.ValidString(value) || strings.TrimSpace(value) != value || value == "" || len(value) > maximum {
		return true
	}
	for _, r := range value {
		if r == 0 || r == 0x7f || r < 0x20 && r != '\n' && r != '\t' {
			return true
		}
	}
	return false
}

func validateOperationContribution(operation *ContributedOperation) error {
	component := "operation:" + operation.ID
	if operation.MaxOutputBytes < 1 || operation.MaxOutputBytes > 256<<10 {
		return contributionError(CodeOperationLimitInvalid, component, "max_output_bytes", "output limit is invalid", nil)
	}
	if operation.TimeoutClass != "fast" && operation.TimeoutClass != "normal" && operation.TimeoutClass != "long" {
		return contributionError(CodeOperationLimitInvalid, component, "timeout_class", "timeout class is invalid", nil)
	}
	if operation.Policy != "read_only" && operation.Policy != "reversible" && operation.Policy != "confirmation_required" {
		return contributionError(CodeOperationPolicyInvalid, component, "policy", "policy class is invalid", nil)
	}
	if err := validateOperationSchema(operation.InputSchema); err != nil {
		return contributionError(CodeOperationSchemaInvalid, component, "input_schema", "input schema is invalid", err)
	}
	if err := validateOperationSchema(operation.OutputSchema); err != nil {
		return contributionError(CodeOperationSchemaInvalid, component, "output_schema", "output schema is invalid", err)
	}
	for _, scope := range operation.Scopes {
		if !knownSymbolicScope(scope) {
			return contributionError(CodeScopeUnknown, component, "scopes", "operation scope is unknown", nil)
		}
	}
	return nil
}

var canonicalContributionID = regexp.MustCompile(`^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$`)

func canonicalID(component, field, value string) error {
	if !canonicalIDValue(value) {
		return contributionError(CodeContributionInvalid, component, field, "identifier is not canonical", nil)
	}
	return nil
}

func canonicalIDValue(value string) bool {
	return len(value) >= 1 && len(value) <= 64 && canonicalContributionID.MatchString(value)
}

func safeContributionPath(value string) bool {
	if value == "" || strings.ContainsAny(value, `\%`+"\x00") || strings.HasPrefix(value, "/") {
		return false
	}
	clean := path.Clean(value)
	return clean == value && clean != "." && !strings.HasPrefix(clean, "../")
}

func invalidText(value string, maximum int, allowEmpty bool) bool {
	if !utf8.ValidString(value) || value != strings.TrimSpace(value) || len(value) > maximum || (!allowEmpty && value == "") {
		return true
	}
	for _, r := range value {
		if r < 0x20 || (r >= 0x7f && r <= 0x9f) {
			return true
		}
	}
	return false
}

func knownSymbolicScope(scope string) bool {
	switch scope {
	case "plugin_data_write", "workspace_project_read", "workspace_project_write":
		return true
	default:
		return false
	}
}

func contributionError(code ContributionErrorCode, component, field, reason string, err error) error {
	return &ContributionError{Code: code, Component: component, Field: field, Reason: reason, Err: err}
}

func ContributionErrorIs(err error, code ContributionErrorCode) bool {
	var descriptorErr *ContributionError
	return errors.As(err, &descriptorErr) && descriptorErr.Code == code
}
