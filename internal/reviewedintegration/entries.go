package reviewedintegration

// This file is inert host-owned allowlist data. Each entry is a reviewed floor:
// Ori installs the latest stable release at or above MinimumVersion and falls
// back to FallbackCommit when that release cannot be resolved. A fallback commit
// is recorded only after verifying the published asset against that commit's
// manifest. See docs/reaper-integration.md for the release verification evidence.
//
// When a Home provider's floor moves, the floor it replaces joins its
// EarlierFloors (at most four), so a Base still below the new floor can step
// through it in the reviewed Base upgrade (independent-program-homes.md §5.1).
var builtInEntries = mustRegistry([]Entry{
	{
		Key: "ori_reaper", PluginID: "reaper-plugin", MinimumVersion: "0.15.0",
		DisplayName:  "REAPER",
		InstallTitle: "Install Ori REAPER Plugin",
		InstallDescription: "Ori's REAPER integration is a local integration for Ori, not an audio plug-in, VST, " +
			"effect, or instrument. It will not appear in REAPER's FX browser.",
		SourceRepository: "https://github.com/johnjallday/reaper-plugin",
		FallbackCommit:   "1318eb908e5a5be27ab10356919b79a39db916bd", SourceFormat: reviewedClaudeFormat,
		PublisherLabel: "Ori", SourceLabel: "johnjallday/reaper-plugin",
		ExpectedBlueprintID: "reaper-song", MinimumBlueprintVersion: 12,
		ExpectedProgramID: "music-producer-assistant", ExpectedProgramSchema: 1,
		RequiredHostFeatures: []string{
			"independent_program_homes_v1",
			"specialist_setup_journey_v1",
			"setup_quests_v2",
			"template_group_requirements_v1",
			"blueprint_inputs_v1",
			"home_profile_v1",
			"resource_workspaces_v1",
			"home_sheet_v1",
		},
		ExpectedProtocol: 1, SupportedPlatforms: []string{"darwin/arm64"},
		ReleaseReady: true,
	},
})

// Presentation only: first compatible Ori and local service facts from the
// tagged manifests. Missing or changed releases get the expanded disclosure.
var setupPreviews = map[string]setupPreview{
	"reaper-plugin": {
		firstOri: "0.0.138", // home_sheet_v1
		purpose:  "REAPER project access and live control",
		service:  "reaper-service", transport: "mcp_stdio",
		executable: "reaper-plugin-darwin-arm64 serve",
		artifact:   "reaper-plugin-darwin-arm64", platform: "darwin/arm64",
		capability: "reaper-live-control", label: "REAPER Live Control",
		screens: []string{"REAPER Live Control", "Tidy up project"},
		digests: map[string]string{
			"0.14.0": "145f13282667d2aac2c16221c3c3f51dc367e5a91f99b54c2827fee84e9f84b2",
			"0.14.1": "96c8a9e2b89df058071f6af94091c8dc952627a5ad61099edcd3967404be035a",
			"0.14.2": "7c00e14de41e12b9685cb213d69f8745d34fe0fa7350a4f02785579f1219e7a4",
			"0.15.0": "1f0b5c67c196552cd9c1edf62faf5a367824f0a9cfc295a3a304d4b1dddae02c",
		},
	},
}

// builtInHomeProviders are reviewed plugins that contribute only an independent
// Assistant Program Home. Same floor rule as above; a content-only release has
// no platform asset, so its fallback commit is verified against the published
// tag. See docs/architecture/independent-program-homes.md for release evidence.
var builtInHomeProviders = mustHomeProviders([]HomeProvider{
	{
		Key: "music_project_management", PluginID: "music-project-management", MinimumVersion: "0.17.0",
		DisplayName:      "Music Project Management",
		SourceRepository: "https://github.com/johnjallday/music-project-management",
		FallbackCommit:   "a705b198e60a038d356b271f4a9650813152fe58", SourceFormat: reviewedClaudeFormat,
		PublisherLabel: "Ori", SourceLabel: "johnjallday/music-project-management",
		ProgramID: "music-producer-assistant", HomeSchemaVersion: 1,
		RequiredHostFeatures: []string{
			"independent_program_homes_v1",
			"home_profile_v1",
			"resource_workspaces_v1",
			"project_card_words_v1",
			"home_creation_name_v1",
			"home_sheet_v1",
			"plugin_dashboard_tree_v1",
			"project_card_tags_field_v1",
			"plugin_dashboard_v1",
			"plugin_dashboard_page_and_tree_v1",
			"plugin_dashboard_home_labels_v1",
			"plugin_dashboard_screens_v1",
			"plugin_dashboard_list_screen_v1",
			"plugin_dashboard_home_fill_v1",
			"home_display_words_v1",
			"project_card_tag_kinds_v1",
			"template_group_requirements_v1",
			"home_project_teams_v1",
			"home_setup_intro_v1",
			"home_overview_v1",
			"home_manager_actions_v1",
			"home_studio_questions_v1",
		},
		ExpectedProtocol: 1,
		ReleaseReady:     true,
		EarlierFloors: []HomeProviderFloor{
			// 0.16.1 replaces 0.16.0 here: the same Base declaration and
			// features (it added only the package icon), at the newer commit.
			{
				Version: "0.16.1", FallbackCommit: "0f598a2008c479bfe4b3ff92a51b8212121a8854",
				RequiredHostFeatures: []string{
					"independent_program_homes_v1",
					"home_profile_v1",
					"resource_workspaces_v1",
					"project_card_words_v1",
					"home_creation_name_v1",
					"home_sheet_v1",
					"plugin_dashboard_tree_v1",
					"project_card_tags_field_v1",
					"plugin_dashboard_v1",
					"plugin_dashboard_page_and_tree_v1",
					"plugin_dashboard_home_labels_v1",
					"plugin_dashboard_screens_v1",
					"plugin_dashboard_list_screen_v1",
					"plugin_dashboard_home_fill_v1",
					"home_display_words_v1",
					"project_card_tag_kinds_v1",
					"template_group_requirements_v1",
					"home_project_teams_v1",
					"home_setup_intro_v1",
					"home_overview_v1",
					"home_manager_actions_v1",
					"home_studio_questions_v1",
				},
			},
			{
				Version: "0.15.0", FallbackCommit: "7890e9bfbd29c3cf685b1dd5e0dc89684c3f4c9a",
				RequiredHostFeatures: []string{
					"independent_program_homes_v1",
					"home_profile_v1",
					"resource_workspaces_v1",
					"project_card_words_v1",
					"home_creation_name_v1",
					"home_sheet_v1",
					"plugin_dashboard_tree_v1",
					"project_card_tags_field_v1",
					"plugin_dashboard_v1",
					"plugin_dashboard_page_and_tree_v1",
					"plugin_dashboard_home_labels_v1",
					"plugin_dashboard_screens_v1",
					"plugin_dashboard_list_screen_v1",
					"plugin_dashboard_home_fill_v1",
					"home_display_words_v1",
					"project_card_tag_kinds_v1",
					"template_group_requirements_v1",
					"home_project_teams_v1",
					"home_setup_intro_v1",
					"home_overview_v1",
					"home_manager_actions_v1",
				},
			},
			// Keep both sides of the 0.12.0 rename. A Base on 0.10.0 must first
			// review the 0.11.0 dashboard change. From 0.12.0 it can skip 0.13 and 0.14.
			{
				Version: "0.12.0", FallbackCommit: "50842eb34da8cd76c329edb2bac84975962d6834",
				RequiredHostFeatures: []string{
					"independent_program_homes_v1",
					"home_profile_v1",
					"resource_workspaces_v1",
					"project_card_words_v1",
					"home_creation_name_v1",
					"home_sheet_v1",
					"plugin_dashboard_tree_v1",
					"project_card_tags_field_v1",
					"plugin_dashboard_v1",
					"plugin_dashboard_page_and_tree_v1",
					"plugin_dashboard_home_labels_v1",
					"plugin_dashboard_screens_v1",
					"plugin_dashboard_list_screen_v1",
					"plugin_dashboard_home_fill_v1",
					"home_display_words_v1",
				},
			},
			{
				Version: "0.11.0", FallbackCommit: "b925062ab9ff82f22abe47298c2e73f8f92d305b",
				RequiredHostFeatures: []string{
					"independent_program_homes_v1",
					"home_profile_v1",
					"resource_workspaces_v1",
					"project_card_words_v1",
					"home_creation_name_v1",
					"home_sheet_v1",
					"plugin_dashboard_tree_v1",
					"project_card_tags_field_v1",
					"plugin_dashboard_v1",
					"plugin_dashboard_page_and_tree_v1",
					"plugin_dashboard_home_labels_v1",
					"plugin_dashboard_screens_v1",
					"plugin_dashboard_list_screen_v1",
					"plugin_dashboard_home_fill_v1",
				},
			},
		},
	},
}, builtInEntries)
