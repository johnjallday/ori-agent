package projecttemplates

import (
	"bytes"
	"encoding/json"
	"errors"
	"slices"
)

// ErrHomeUpgradeNotGuidanceOnly refuses a newer Home declaration that changes
// anything but role prompts. Such a release is a different Home, not an
// upgrade an existing Home can be moved onto.
var ErrHomeUpgradeNotGuidanceOnly = errors.New("the newer Base declaration changes more than role prompts")

// HomeRolePromptChange is one Home role whose system prompt differs between
// the installed and the newer release.
type HomeRolePromptChange struct {
	RoleID string `json:"role_id"`
	Label  string `json:"label"`
	Old    string `json:"old"`
	New    string `json:"new"`
}

// HomeDisplayWordChange describes one reviewed wording change, not a
// workspace rename. Label identifies the field or role for the review.
type HomeDisplayWordChange struct {
	Label string `json:"label"`
	Old   string `json:"old"`
	New   string `json:"new"`
}

// HomeUpgradeChange is what an accepted newer release of one Home declaration
// changes for a Home that already exists.
type HomeUpgradeChange struct {
	AddsExperience      bool
	AddsStudioQuestions bool
	DisplayWords        []HomeDisplayWordChange
	// AddedDefaultHomeName is shown in the review, never written to a workspace.
	AddedDefaultHomeName string
	// RolePrompts are the roles whose system prompt changed, in declaration order.
	RolePrompts []HomeRolePromptChange
	// AddsHomeProfile is true when the newer release adds a profile card the
	// installed one does not have; HomeProfileTitle is that card's title.
	AddsHomeProfile  bool
	HomeProfileTitle string
	// AddsProjectCard is true when the newer release adds a `project_card`
	// words section the installed one does not have (PRD #792 FR10);
	// ProjectCardNoun and ProjectCardNounPlural are its declared words.
	AddsProjectCard       bool
	ProjectCardNoun       string
	ProjectCardNounPlural string
	// AddedProjectCardFields are fields the newer release appends after every
	// field of a card both releases declare, in declaration order
	// (home-songs-style). ProjectCardNoun and ProjectCardNounPlural then hold
	// the newer card's words, for the review.
	AddedProjectCardFields []ProjectCardField
	// AddsTagsField is true when a tags field arrives, appended or inside an
	// added card: the release may then start requiring
	// project_card_tags_field_v1.
	AddsTagsField bool
	// AddsProjectSheet is true when the newer release adds a `project_sheet`
	// section the installed one does not have; ProjectSheetNounPlural is the
	// release's own word for its projects, from its project_card.
	AddsProjectSheet       bool
	ProjectSheetNounPlural string
	// AddedResourceAttachments are resource attachments the newer release
	// appends after every existing attachment, in declaration order.
	AddedResourceAttachments []AssistantProgramAllowedProjectAttachment
	// AddedProjectAttachments are song-team attachments the newer release
	// appends after every existing attachment (plain-song-team). Accepting the
	// change is the caller's to decide: the Base update takes only one, and only
	// when it names the one team the release itself adds for this Base.
	AddedProjectAttachments []AssistantProgramAllowedProjectAttachment
	// TagKinds says what the newer release brings to the card's tags field's
	// kinds (tags-by-kind R30, R31): kinds where there were none (on a field
	// both declare, an appended field or an added card), or starter words and
	// kinds appended after the old ones. Nil when the kinds do not change. The
	// release may then start requiring project_card_tag_kinds_v1 (R32).
	TagKinds *HomeTagKindsChange
}

// HomeTagKindsChange is what an upgrade brings to a tags field's kinds, for
// the review: the field's label, whether the field had no kinds before, the
// labels of the kinds that arrive, and how many starter words arrive.
type HomeTagKindsChange struct {
	FieldLabel string
	Added      bool
	Kinds      []string
	Words      int
}

// tagKindsArrival is the change of kinds arriving where there were none.
func tagKindsArrival(field ProjectCardField) *HomeTagKindsChange {
	if field.TagKinds == nil {
		return nil
	}
	change := &HomeTagKindsChange{FieldLabel: field.Label, Added: true, Words: field.TagKinds.WordCount()}
	for _, kind := range *field.TagKinds {
		change.Kinds = append(change.Kinds, kind.Label)
	}
	return change
}

// tagKindsExtension accepts a tags field both releases declare with the same
// id, label and kind whose kinds arrive or grow only at the end (R30): every
// old kind keeps its id, label and place and its words are the first of the
// new ones; new kinds come after the old. It returns the change (nil when the
// kinds are equal) and false for any other difference, which the byte
// comparison then refuses.
func tagKindsExtension(current, next ProjectCardField) (*HomeTagKindsChange, bool) {
	if current.ID != next.ID || current.Label != next.Label || current.Kind != next.Kind ||
		current.Kind != ProjectCardFieldTags || current.TagKinds.Equal(next.TagKinds) {
		return nil, false
	}
	if current.TagKinds == nil {
		return tagKindsArrival(next), next.TagKinds != nil
	}
	if !current.TagKinds.Extends(next.TagKinds) {
		return nil, false
	}
	change := &HomeTagKindsChange{FieldLabel: next.Label, Words: next.TagKinds.WordCount() - current.TagKinds.WordCount()}
	for _, kind := range (*next.TagKinds)[len(*current.TagKinds):] {
		change.Kinds = append(change.Kinds, kind.Label)
	}
	return change, true
}

// AcceptedHomeChange compares two releases of one Home declaration and accepts
// the following differences, alone or together:
//
//   - reviewed display wording, only when the release requires that host feature;
//   - guidance only: role prompts changed (GuidanceOnlyHomeChange);
//   - additive creation default: a suggestion for future groups, not a change
//     to the station name or the name of any workspace;
//   - additive profile: the newer release adds a `home_profile` section and
//     the installed one has none, or supplies the first studio questions
//     without changing any of the profile rows;
//   - additive project-card words: the newer release adds a `project_card`
//     section and the installed one has none (PRD #792 FR10);
//   - additive sheet: the newer release adds a `project_sheet` section and the
//     installed one has none;
//   - additive resource attachment: the newer release appends resource
//     attachments after the installed ones, which stay byte-identical and in
//     the same order;
//   - additive project-card fields: both releases declare a `project_card`
//     and the newer one appends fields after the installed ones, which stay
//     identical and in the same order (home-songs-style);
//   - additive tag kinds: a tags field both releases declare, with the same
//     id, label and kind, gains kinds where it had none, or keeps its kinds
//     and only appends starter words to a kind or kinds after the others
//     (tags-by-kind). A removed, renamed, reordered or moved kind or word is
//     still refused.
//
// Anything else is ErrHomeUpgradeNotGuidanceOnly: a profile, project-card or
// sheet section that was changed or removed (a card field removed, renamed,
// reordered or re-kinded, a changed noun), an existing attachment that was
// widened, reordered or removed, an appended project attachment, or any other
// difference. Every addition is inert for the Homes it reaches: a card that
// reads nothing until it is opened, words that only rename what is shown, a
// field that stays empty until the owner fills it, and an allowance that
// creates nothing until the owner sets the resource workspace up.
func AcceptedHomeChange(current, next AssistantProgramHome, allowDisplayWords bool) (HomeUpgradeChange, error) {
	change := HomeUpgradeChange{}
	// The first experience can be adopted only by reviewed rebind. Keep
	// changes and removals in the ordinary byte-for-byte comparison.
	if current.Experience == nil && next.Experience != nil {
		if next.Experience.Validate() != nil {
			return HomeUpgradeChange{}, ErrHomeUpgradeNotGuidanceOnly
		}
		change.AddsExperience = true
		next.Experience = nil
	}
	if allowDisplayWords {
		// Record each difference and restore just that field on the comparison
		// copy. All other fields, including role IDs and order, still have to
		// pass the original comparison below.
		review := func(label, old string, proposed *string) {
			if old != *proposed {
				change.DisplayWords = append(change.DisplayWords, HomeDisplayWordChange{Label: label, Old: old, New: *proposed})
				*proposed = old
			}
		}
		review("Workspace type", current.StationName, &next.StationName)
		review("Type description", current.StationDescription, &next.StationDescription)
		review("Hiring title", current.HireTitle, &next.HireTitle)
		review("Hiring description", current.HireDescription, &next.HireDescription)
		review("Unavailable message", current.DisabledMessage, &next.DisabledMessage)
		if len(current.Roles) != len(next.Roles) {
			return HomeUpgradeChange{}, ErrHomeUpgradeNotGuidanceOnly
		}
		next.Roles = slices.Clone(next.Roles)
		for i, role := range current.Roles {
			if role.ID != next.Roles[i].ID {
				return HomeUpgradeChange{}, ErrHomeUpgradeNotGuidanceOnly
			}
			review(role.Label+" description", role.Description, &next.Roles[i].Description)
		}
	}
	if current.ProjectCard != nil && next.ProjectCard != nil {
		// Kinds arriving on, or appended to, a tags field both releases
		// declare (tags-by-kind R30): set the old kinds back on a copy, so the
		// rest of the card is still compared byte for byte below.
		for index := range min(len(current.ProjectCard.Fields), len(next.ProjectCard.Fields)) {
			kinds, ok := tagKindsExtension(current.ProjectCard.Fields[index], next.ProjectCard.Fields[index])
			if !ok {
				continue
			}
			change.TagKinds = kinds
			card := next.ProjectCard.Clone()
			card.Fields[index].TagKinds = current.ProjectCard.Fields[index].TagKinds.Clone()
			next.ProjectCard = card
		}
		if appended := appendedProjectCardFields(current.ProjectCard, next.ProjectCard); len(appended) > 0 {
			change.AddedProjectCardFields = appended
			change.ProjectCardNoun, change.ProjectCardNounPlural = next.ProjectCard.Noun, next.ProjectCard.NounPlural
			for _, field := range appended {
				change.AddsTagsField = change.AddsTagsField || field.Kind == ProjectCardFieldTags
				if field.Kind == ProjectCardFieldTags && change.TagKinds == nil {
					change.TagKinds = tagKindsArrival(field)
				}
			}
			// Set the appended fields aside on a copy (the section is shared
			// with the caller); the rest of the card is compared byte for byte
			// with the declaration below.
			card := next.ProjectCard.Clone()
			card.Fields = card.Fields[:len(current.ProjectCard.Fields)]
			next.ProjectCard = card
		}
	}
	if current.DefaultHomeName == "" && next.DefaultHomeName != "" {
		change.AddedDefaultHomeName = next.DefaultHomeName
		next.DefaultHomeName = ""
	}
	if p := next.HomeProfile; p != nil && p.StudioQuestions != nil && (current.HomeProfile == nil || current.HomeProfile.StudioQuestions == nil) {
		if !p.StudioQuestions.valid() || len(p.Fields) != HomeProfileMaxFields {
			return HomeUpgradeChange{}, ErrHomeUpgradeNotGuidanceOnly
		}
		change.AddsStudioQuestions = true
		next.HomeProfile = p.Clone()
		next.HomeProfile.StudioQuestions = nil
	}
	if current.HomeProfile == nil && next.HomeProfile != nil {
		change.AddsHomeProfile, change.HomeProfileTitle = true, next.HomeProfile.Title
		// Set the added section aside; everything else must still be
		// guidance-only.
		next.HomeProfile = nil
	}
	if current.ProjectCard == nil && next.ProjectCard != nil {
		change.AddsProjectCard = true
		change.ProjectCardNoun, change.ProjectCardNounPlural = next.ProjectCard.Noun, next.ProjectCard.NounPlural
		change.AddsTagsField = next.ProjectCard.DeclaresTagsField()
		for _, field := range next.ProjectCard.Fields {
			if field.Kind == ProjectCardFieldTags {
				change.TagKinds = tagKindsArrival(field)
			}
		}
		next.ProjectCard = nil
	}
	if current.ProjectSheet == nil && next.ProjectSheet != nil {
		change.AddsProjectSheet = true
		if next.ProjectCard != nil {
			change.ProjectSheetNounPlural = next.ProjectCard.NounPlural
		} else if current.ProjectCard != nil {
			change.ProjectSheetNounPlural = current.ProjectCard.NounPlural
		} else if change.AddsProjectCard {
			change.ProjectSheetNounPlural = change.ProjectCardNounPlural
		}
		next.ProjectSheet = nil
	}
	if added := len(next.AllowedProjectAttachments) - len(current.AllowedProjectAttachments); added > 0 {
		appended := next.AllowedProjectAttachments[len(current.AllowedProjectAttachments):]
		for _, attachment := range appended {
			if attachment.IsResource() {
				change.AddedResourceAttachments = append(change.AddedResourceAttachments, attachment)
			} else {
				change.AddedProjectAttachments = append(change.AddedProjectAttachments, attachment)
			}
		}
		// The existing entries are compared byte for byte below with the
		// rest of the declaration, so only an append is set aside.
		next.AllowedProjectAttachments = next.AllowedProjectAttachments[:len(current.AllowedProjectAttachments):len(current.AllowedProjectAttachments)]
	}
	prompts, err := GuidanceOnlyHomeChange(current, next)
	if err != nil {
		return HomeUpgradeChange{}, err
	}
	change.RolePrompts = prompts
	return change, nil
}

// appendedProjectCardFields returns the fields next declares after all of
// current's, when current's are next's first fields exactly and in order; nil
// otherwise, which leaves any other difference to the byte comparison.
func appendedProjectCardFields(current, next *ProjectCardDeclaration) []ProjectCardField {
	if len(next.Fields) <= len(current.Fields) {
		return nil
	}
	for index, field := range current.Fields {
		if !SameProjectCardField(next.Fields[index], field) {
			return nil
		}
	}
	return append([]ProjectCardField(nil), next.Fields[len(current.Fields):]...)
}

// GuidanceOnlyHomeChange compares two releases of one Home declaration. They
// must be byte-identical once every role's system prompt is set aside; it
// returns the roles whose prompt changed, in declaration order.
func GuidanceOnlyHomeChange(current, next AssistantProgramHome) ([]HomeRolePromptChange, error) {
	if len(current.Roles) != len(next.Roles) {
		return nil, ErrHomeUpgradeNotGuidanceOnly
	}
	withoutPrompts := func(home AssistantProgramHome) ([]byte, error) {
		home.Roles = append([]AssistantProgramHomeRole(nil), home.Roles...)
		for i := range home.Roles {
			home.Roles[i].SystemPrompt = ""
		}
		return json.Marshal(home)
	}
	before, err := withoutPrompts(current)
	if err != nil {
		return nil, err
	}
	after, err := withoutPrompts(next)
	if err != nil {
		return nil, err
	}
	if !bytes.Equal(before, after) {
		return nil, ErrHomeUpgradeNotGuidanceOnly
	}
	var changes []HomeRolePromptChange
	for i := range current.Roles {
		if current.Roles[i].SystemPrompt != next.Roles[i].SystemPrompt {
			changes = append(changes, HomeRolePromptChange{RoleID: current.Roles[i].ID,
				Label: current.Roles[i].Label, Old: current.Roles[i].SystemPrompt, New: next.Roles[i].SystemPrompt})
		}
	}
	return changes, nil
}
