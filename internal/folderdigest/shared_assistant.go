package folderdigest

// An app may opt into one shared hire for two exact, distinct seats. A
// recognized project format or a reader alone does not imply this contract.
type assistantPolicy struct {
	ProjectVersion int
	ProjectTeam    string
	Catalog        AssistantSeat
	Legacy         AssistantLegacy
}

type AssistantSeat struct {
	BlueprintID string
	Version     int
	TeamID      string
	RoleID      string
}

// AssistantLegacy limits which original declarations may be reviewed for a
// switch. This is not an install recommendation or a change to a saved pin.
type AssistantLegacy struct {
	CatalogVersion int
	CatalogDigest  string
	Releases       [3]string
}

// SharedAssistant is host-only metadata. An installation, a verified hire
// and permission to use either seat must still be established separately.
type SharedAssistant struct {
	Name, HomePluginID, ProgramID, PluginID string
	Project, Catalog                        AssistantSeat
	Legacy                                  AssistantLegacy
}

func SharedAssistantForHome(providerID, programID string) (SharedAssistant, bool) {
	app, _ := ProjectAppForHome(providerID, programID)
	return app.sharedAssistant()
}

func SharedAssistantForReader(pluginID string) (SharedAssistant, bool) {
	app, _ := ProjectAppForReader(pluginID)
	return app.sharedAssistant()
}

func (app ProjectApp) sharedAssistant() (SharedAssistant, bool) {
	p := app.assistant
	c := p.Catalog
	if p.ProjectVersion <= 0 || p.ProjectTeam == "" || c.Version <= 0 || c.BlueprintID == "" || c.TeamID == "" || c.RoleID == "" ||
		c.BlueprintID == app.BlueprintID || c.TeamID == p.ProjectTeam || c.RoleID == app.ProjectRole {
		return SharedAssistant{}, false
	}
	return SharedAssistant{
		Name: app.Name, HomePluginID: app.HomePluginID, ProgramID: app.ProgramID, PluginID: app.ReaderPluginID,
		Project: AssistantSeat{BlueprintID: app.BlueprintID, Version: p.ProjectVersion, TeamID: p.ProjectTeam, RoleID: app.ProjectRole},
		Catalog: c, Legacy: p.Legacy,
	}, true
}
