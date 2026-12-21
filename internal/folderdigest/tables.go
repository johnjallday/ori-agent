package folderdigest

// The host owns recognition and capability metadata. Plugins and model output
// cannot register rows. Order preserves marker precedence within a folder.
// Tools without a project marker live in the final, shape-less row.
type CapabilityRow struct {
	Shape     Shape
	Markers   []Marker
	Tools     []Tool
	Blueprint ShapeBlueprint
	Offer     *CapabilityOffer
	// Builtin is a setup the host carries out itself (see builtin.go). A row has
	// an Offer or a Builtin, never both: an Offer always names an installable
	// integration.
	Builtin *BuiltinCapability
}

// CapabilityOffer is optional. Its fields include the legacy specialist
// presentation metadata so that the same row feeds both old and new callers.
type CapabilityOffer struct {
	Slug                string
	AppPatterns         [][]string
	DisplayName         string
	SpecialistName      string
	OfferCopy           OfferCopy
	FocusAreas          []FocusOption
	AssignmentLabels    []AssignmentLabel
	AssignmentSteps     []AssignmentStep
	SuggestedTemplateID string
	Suggestion          Suggestion
	CapabilityOrder     []string
	IntegrationKey      string
	IntegrationName     string
	// ProjectExtensions gates per-project offers within a shared shape.
	// Other audio tools still count toward the shape's Home portfolio.
	ProjectExtensions []string
	HomeProviderKey   string
	HomeProviderName  string
	// HomeName is what the shape's Home is called before the provider is
	// installed to name it.
	HomeName string
}

type OfferCopy struct {
	Headline     string `json:"headline"`
	Question     string `json:"question"`
	AcceptLabel  string `json:"accept_label"`
	DeclineLabel string `json:"decline_label"`
	AcceptedNote string `json:"accepted_note"`
	ManualLabel  string `json:"manual_label"`
}

type FocusOption struct {
	Value    string `json:"value"`
	Label    string `json:"label"`
	Selected bool   `json:"selected"`
}

type AssignmentLabel struct {
	Type        string `json:"type"`
	Label       string `json:"label"`
	Placeholder string `json:"placeholder"`
	AddLabel    string `json:"add_label"`
}

type AssignmentStep struct {
	Index  int    `json:"index"`
	Title  string `json:"title"`
	Legend string `json:"legend"`
}

type Suggestion struct {
	Title       string `json:"title"`
	Body        string `json:"body"`
	ActionLabel string `json:"action_label"`
	ActionRoute string `json:"action_route"`
}

var capabilityRows = []CapabilityRow{
	{
		Shape: ShapeAudio,
		Markers: []Marker{
			{Name: "*.rpp", Kind: MarkerGlob, Shape: ShapeAudio, Label: "REAPER session", ProjectFormat: "reaper", LinkedDesktopDocument: true,
				SummaryTitle:    "Summarize the REAPER session: tracks, overview and one next step",
				SummaryGuidance: "For this saved session report its actual track names, a supported session overview, and one evidence-based next step. A single saved session does not establish edit history, recent edits, audio quality, or listening results."},
			{Name: "*.logicx", Kind: MarkerGlob, Shape: ShapeAudio, Label: "Logic Pro project", ProjectFormat: "logic", ProjectBundle: true},
			// Live keeps older copies of a set in "Backup" inside the project
			// folder once the set is saved a second time (Ableton's help, "Backup
			// Sets").
			{Name: "*.als", Kind: MarkerGlob, Shape: ShapeAudio, Label: "Ableton Live set", ProjectFormat: "ableton", LinkedDesktopDocument: true,
				Backup: BackupFolder{Name: "Backup"}},
			// FL Studio and Pro Tools come after the three above, so a folder an
			// existing Base lists keeps the format it was listed in. Pro Tools is
			// the .ptx session only; the older .ptf and .pts are not songs.
			//
			// FL Studio keeps backups in "Backup" in its Projects folder, beside
			// the songs, or inside a project's data folder when its setting says
			// so (Image-Line's manual, File settings). Pro Tools' Auto Backup
			// keeps "Session File Backups" inside the session folder (tutorials;
			// no page of Avid's was found). Files opens either in the Mac's
			// default app, as it does a REAPER session or a Live set.
			{Name: "*.flp", Kind: MarkerGlob, Shape: ShapeAudio, Label: "FL Studio project", ProjectFormat: "fl-studio", LinkedDesktopDocument: true,
				Backup: BackupFolder{Name: "Backup", Anywhere: true}},
			{Name: "*.ptx", Kind: MarkerGlob, Shape: ShapeAudio, Label: "Pro Tools session", ProjectFormat: "pro-tools", LinkedDesktopDocument: true,
				Backup: BackupFolder{Name: "Session File Backups"}},
		},
		Tools: []Tool{
			{Match: ToolByExtension, Value: ".rpp", ToolID: "reaper", ToolName: "REAPER", HypothesisText: "REAPER may be one of the tools you use.",
				AppBundles: []string{"REAPER.app", "REAPER64.app"}, TemplateFolders: []string{"ProjectTemplates", "TrackTemplates"},
				resume: resumePolicy{
					HomePluginID: "music-project-management", ProgramID: "music-producer-assistant", ManagerRole: "portfolio_manager", HomeSince: "0.6.0",
					ReaderPluginID: "reaper-plugin", ServiceID: "reaper-service", ReaderSince: "0.13.0", ProjectRole: "reaper-assistant", BlueprintSince: 11,
					BundleID: "com.cockos.reaper", TeamID: "Y3T58622SG",
					assistant: assistantPolicy{
						ProjectVersion: 12, ProjectTeam: "reaper-song-team",
						Catalog: AssistantSeat{BlueprintID: "reaper-studio", Version: 2, TeamID: "reaper-studio-team", RoleID: "reaper-studio-assistant"},
						// The original catalog team declaration, normalized from 0.14.2.
						Legacy: AssistantLegacy{CatalogVersion: 1, CatalogDigest: "1ba08221c91d33e876cdc247ffa8c87753484007206fc95f83850958f3d33628",
							Releases: [3]string{"0.14.0", "0.14.1", "0.14.2"}},
					},
				}},
			{Match: ToolByExtension, Value: ".logicx", ToolID: "logic-pro", ToolName: "Logic Pro", HypothesisText: "Logic Pro may be one of the tools you use.",
				AppBundles: []string{"Logic Pro.app", "Logic Pro X.app"}},
			// Ori may open a Base's sets in Live, and nothing else. The identity
			// was read from Ableton Live 11 Suite (11.3.43) on 2026-12-14. Live
			// writes analysis files into its own app folder, so a used copy
			// fails the full check; it gets the program check.
			{Match: ToolByExtension, Value: ".als", ToolID: "ableton-live", ToolName: "Ableton Live", HypothesisText: "Ableton Live may be one of the tools you use.",
				AppBundles: []string{"Ableton Live*.app"},
				open: openPolicy{
					HomePluginID: "music-project-management", ProgramID: "music-producer-assistant",
					BundleID: "com.ableton.live", TeamID: "MWR434WD94", Check: AppCheckProgram, Copies: CopiesNewest,
				}},
			// Neither app was installed where its signed identity or the name of
			// its app folder could be read, so Ori opens no song in either and
			// never reports either as installed.
			{Match: ToolByExtension, Value: ".flp", ToolID: "fl-studio", ToolName: "FL Studio", HypothesisText: "FL Studio may be one of the tools you use."},
			{Match: ToolByExtension, Value: ".ptx", ToolID: "pro-tools", ToolName: "Pro Tools", HypothesisText: "Pro Tools may be one of the tools you use."},
		},
		Blueprint: ShapeBlueprint{Shape: ShapeAudio, BlueprintID: "reaper-song", Label: "REAPER song"},
		Offer: &CapabilityOffer{
			Slug: "music_production", AppPatterns: [][]string{{"reaper"}},
			DisplayName: "music projects", SpecialistName: "Reaper Producer",
			OfferCopy: OfferCopy{
				Headline:    "I found REAPER on this Mac.",
				Question:    "Want me to help with your music projects?",
				AcceptLabel: "Yes, help with my music", DeclineLabel: "No thanks",
				AcceptedNote: "Let's connect a REAPER project so I can include real studio updates.",
				ManualLabel:  "I work on music",
			},
			FocusAreas: []FocusOption{
				{Value: "plan_my_day", Label: "Plan my studio day", Selected: true},
				{Value: "track_songs_in_progress", Label: "Track songs in progress", Selected: true},
				{Value: "chase_collaborator_handoffs", Label: "Chase collaborator handoffs", Selected: true},
				{Value: "keep_release_dates_visible", Label: "Keep release and session dates visible"},
				{Value: "organize_project_files", Label: "Keep project files organized"},
				{Value: "something_else", Label: "Something else"},
			},
			AssignmentLabels: []AssignmentLabel{
				{Type: "priority", Label: "Song or project in progress", Placeholder: "Which track are you on?", AddLabel: "Add a song or project"},
				{Type: "i_owe", Label: "Something I owe a collaborator", Placeholder: "What did you promise?", AddLabel: "Add something I owe"},
				{Type: "waiting_on", Label: "Waiting on (mix, master, feature)", Placeholder: "What are you waiting for?", AddLabel: "Add something I’m waiting on"},
				{Type: "fixed_commitment", Label: "Release or session date", Placeholder: "Release, session, or deadline to keep visible", AddLabel: "Add a release or session date"},
			},
			AssignmentSteps: []AssignmentStep{
				{Index: 0, Title: "Songs in progress", Legend: "What are you working on right now?"},
				{Index: 1, Title: "Owed and waiting", Legend: "What do you owe a collaborator—or what are you waiting on?"},
				{Index: 2, Title: "Release and session dates", Legend: "Dates to keep visible"},
			},
			SuggestedTemplateID: "reaper-song", IntegrationKey: "ori_reaper", IntegrationName: "REAPER", ProjectExtensions: []string{".rpp"}, HomeProviderKey: "music_project_management", HomeProviderName: "Music Project Management", HomeName: "Music Production Base",
			Suggestion: Suggestion{
				Title:       "Set up your music projects",
				Body:        "Install the Ori REAPER plugin, create your music production group, then create a workspace for a new or existing project. There is no project monitoring or studio team until workspace setup is confirmed. Live access is approved and verified separately for each workspace.",
				ActionLabel: "Continue reviewed setup", ActionRoute: "/personal-assistant?setup=specialist",
			},
			CapabilityOrder: []string{"projects", "folders", "calendar", "email"},
		},
	},
	{
		Shape: ShapeManuscript,
		Markers: []Marker{
			{Name: "main.tex", Kind: MarkerFile, Shape: ShapeManuscript, Label: "LaTeX manuscript"},
			{Name: "chapters", Kind: MarkerDir, Shape: ShapeManuscript, Label: "chapters folder"},
			{Name: "outline.md", Kind: MarkerFile, Shape: ShapeManuscript, Label: "outline"},
		},
		Tools:     []Tool{{Match: ToolByExtension, Value: ".tex", ToolID: "latex", ToolName: "LaTeX", HypothesisText: "LaTeX may be one of the tools you use."}},
		Blueprint: ShapeBlueprint{Shape: ShapeManuscript, BlueprintID: "writing-project", Label: "Writing project"},
	},
	{
		Shape:     ShapeCorpus,
		Markers:   []Marker{{Name: "*.bib", Kind: MarkerGlob, Shape: ShapeCorpus, Label: "bibliography"}},
		Tools:     []Tool{{Match: ToolByExtension, Value: ".bib", ToolID: "reference-manager", ToolName: "a reference manager", HypothesisText: "A reference manager may be one of the tools you use."}},
		Blueprint: ShapeBlueprint{Shape: ShapeCorpus, BlueprintID: "research-project", Label: "Research project"},
	},
	{
		Shape:   ShapeNotes,
		Markers: []Marker{{Name: ".obsidian", Kind: MarkerDir, Shape: ShapeNotes, Label: "Obsidian vault"}},
		Tools:   []Tool{{Match: ToolByMarker, Value: ".obsidian", AppNames: []string{"Obsidian"}, ToolID: "obsidian", ToolName: "Obsidian", HypothesisText: "Obsidian may be one of the tools you use to keep notes."}},
	},
	{
		Shape: ShapeCode,
		Markers: []Marker{
			{Name: "go.mod", Kind: MarkerFile, Shape: ShapeCode, Label: "Go module"},
			{Name: "package.json", Kind: MarkerFile, Shape: ShapeCode, Label: "Node.js package"},
			{Name: "Cargo.toml", Kind: MarkerFile, Shape: ShapeCode, Label: "Rust crate"},
			{Name: "pyproject.toml", Kind: MarkerFile, Shape: ShapeCode, Label: "Python project"},
			{Name: "requirements.txt", Kind: MarkerFile, Shape: ShapeCode, Label: "Python project"},
			{Name: "*.xcodeproj", Kind: MarkerGlob, Shape: ShapeCode, Label: "Xcode project"},
			{Name: ".git", Kind: MarkerEntry, Shape: ShapeCode, Label: "git repository", Repository: true},
		},
		Tools: []Tool{
			{Match: ToolByExtension, Value: ".ipynb", ToolID: "jupyter", ToolName: "Jupyter", HypothesisText: "Jupyter may be one of the tools you use."},
			{Match: ToolByMarker, Value: "go.mod", ToolID: "go", ToolName: "Go", HypothesisText: "Go may be one of the tools you use."},
			{Match: ToolByMarker, Value: "package.json", ToolID: "nodejs", ToolName: "Node.js", HypothesisText: "Node.js may be one of the tools you use."},
			{Match: ToolByApp, AppNames: []string{"Visual Studio Code"}, ToolID: "vscode", ToolName: "Visual Studio Code", HypothesisText: "Visual Studio Code may be one of the tools you use for development."},
		},
		Blueprint: ShapeBlueprint{Shape: ShapeCode, BlueprintID: "code-project", Label: "Code project"},
		Builtin: &BuiltinCapability{
			Recipe: BuiltinSoftwareProject, Version: 1,
			DisplayName: "software project", Workspace: "Code project workspace",
			Question:    "Want me to set this up as a software project?",
			AcceptLabel: "Review setup", DeclineLabel: "No thanks",
		},
	},
	{
		// The fallback below every recognized project and collection (IsInbox).
		// It has no markers and no tools on purpose: no file name makes a folder
		// an inbox, and nothing is installed for it.
		Shape: ShapeInbox,
		Builtin: &BuiltinCapability{
			Recipe: BuiltinInboxFolder, Version: 1,
			DisplayName: "inbox folder", Workspace: "Folder workspace",
			Question:    "Want a workspace manager for this folder?",
			AcceptLabel: "Review setup", DeclineLabel: "No thanks",
		},
	},
	{
		Tools: []Tool{
			{Match: ToolByExtension, Value: ".fig", AppNames: []string{"Figma"}, ToolID: "figma", ToolName: "Figma", HypothesisText: "Figma may be one of the tools you use for visual planning."},
			{Match: ToolByExtension, Value: ".psd", ToolID: "photoshop", ToolName: "Photoshop", HypothesisText: "Photoshop may be one of the tools you use."},
		},
	},
}

// AllCapabilities returns detached host rows. Callers cannot mutate the
// authoritative table, even through nested slices or offer copy.
func AllCapabilities() []CapabilityRow {
	out := make([]CapabilityRow, len(capabilityRows))
	for i, row := range capabilityRows {
		out[i] = cloneCapability(row)
	}
	return out
}

func cloneTools(tools []Tool) []Tool {
	out := append([]Tool(nil), tools...)
	for i := range out {
		out[i].AppNames = append([]string(nil), tools[i].AppNames...)
		out[i].AppBundles = append([]string(nil), tools[i].AppBundles...)
		out[i].TemplateFolders = append([]string(nil), tools[i].TemplateFolders...)
	}
	return out
}

func cloneCapability(row CapabilityRow) CapabilityRow {
	row.Markers = append([]Marker(nil), row.Markers...)
	row.Tools = cloneTools(row.Tools)
	if row.Offer != nil {
		offer := *row.Offer
		offer.AppPatterns = make([][]string, len(row.Offer.AppPatterns))
		for i, pattern := range row.Offer.AppPatterns {
			offer.AppPatterns[i] = append([]string(nil), pattern...)
		}
		offer.FocusAreas = append([]FocusOption(nil), offer.FocusAreas...)
		offer.AssignmentLabels = append([]AssignmentLabel(nil), offer.AssignmentLabels...)
		offer.AssignmentSteps = append([]AssignmentStep(nil), offer.AssignmentSteps...)
		offer.CapabilityOrder = append([]string(nil), offer.CapabilityOrder...)
		offer.ProjectExtensions = append([]string(nil), offer.ProjectExtensions...)
		row.Offer = &offer
	}
	if row.Builtin != nil {
		builtin := *row.Builtin
		row.Builtin = &builtin
	}
	return row
}

func CapabilityForShape(shape Shape) (CapabilityRow, bool) {
	if shape == "" {
		return CapabilityRow{}, false
	}
	for _, row := range capabilityRows {
		if row.Shape == shape {
			return cloneCapability(row), true
		}
	}
	return CapabilityRow{}, false
}

// Legacy lookups derive from the same rows; preserve their ordering and
// identity for existing scan callers (including marker rank and pointers).
var Markers, Tools, ShapeBlueprints = deriveTables()

func deriveTables() ([]Marker, []Tool, []ShapeBlueprint) {
	var markers []Marker
	var tools []Tool
	var blueprints []ShapeBlueprint
	for _, row := range capabilityRows {
		markers = append(markers, row.Markers...)
		// Legacy tool lookups must not alias the reviewed bundle names.
		tools = append(tools, cloneTools(row.Tools)...)
		if row.Blueprint.BlueprintID != "" {
			blueprints = append(blueprints, row.Blueprint)
		}
	}
	return markers, tools, blueprints
}

// extensionKinds turns an extension into the plain word a reason line uses
// ("14 LaTeX files"). Anything missing falls back to the upper-cased
// extension ("3 MOV files").
var extensionKinds = map[string]string{
	".tex": "LaTeX", ".bib": "BibTeX", ".pdf": "PDF", ".docx": "Word", ".doc": "Word",
	".md": "Markdown", ".txt": "text", ".rtf": "rich text", ".epub": "EPUB",
	".xlsx": "Excel", ".pptx": "PowerPoint", ".csv": "CSV", ".json": "JSON",
	".xml": "XML", ".html": "HTML", ".yaml": "YAML", ".yml": "YAML",
	".go": "Go", ".py": "Python", ".js": "JavaScript", ".ts": "TypeScript",
	".swift": "Swift", ".rs": "Rust", ".java": "Java", ".rb": "Ruby", ".c": "C",
	".h": "C header", ".css": "CSS", ".sh": "shell", ".ipynb": "notebook",
	".rpp": "REAPER", ".flp": "FL Studio", ".ptx": "Pro Tools", ".wav": "WAV", ".aif": "AIFF", ".aiff": "AIFF", ".mp3": "MP3",
	".flac": "FLAC", ".mid": "MIDI", ".jpg": "JPEG", ".jpeg": "JPEG", ".png": "PNG",
	".heic": "HEIC", ".gif": "GIF", ".svg": "SVG", ".psd": "Photoshop", ".fig": "Figma",
	".mov": "video", ".mp4": "video", ".zip": "ZIP", ".dmg": "disk image", ".pkg": "installer",
}
