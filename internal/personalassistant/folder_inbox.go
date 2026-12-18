package personalassistant

import (
	"context"
	"fmt"
	"strings"
)

// FolderInboxIntent is everything a reviewed inbox-folder setup promised, in a
// form the run checks before each effect: which folder, which workspace name,
// and the exact reviewed team plan the creation is held to. It is part of
// what the plan digest covers and never leaves the server. It holds no path
// and no model witness: the first batch is a metadata-only scan, so nothing
// about it waits on a model.
type FolderInboxIntent struct {
	HireOnly      bool   `json:"hire_only,omitempty"` // fresh hire via placement; never the legacy grant/scan runner
	WorkspaceName string `json:"workspace_name"`
	// SubjectKey and SubjectIdentity witness the one directory the review was
	// about: its canonical path's key and the directory itself.
	SubjectKey      string `json:"subject_key"`
	SubjectIdentity string `json:"subject_identity"`
	// The ordinary manager declaration, or the original blueprint on a legacy run.
	BlueprintID      string           `json:"blueprint_id"`
	BlueprintVersion int              `json:"blueprint_version"`
	BlueprintDigest  string           `json:"blueprint_digest"`
	PlanRevision     string           `json:"plan_revision"`
	Agent            FolderInboxAgent `json:"agent"`
	// Conversation is the conversation revision the review belongs to.
	Conversation string `json:"conversation,omitempty"`
}

// FolderInboxAgent is the single reviewed role, created or assigned.
type FolderInboxAgent struct {
	RoleID          string `json:"role_id"`
	Name            string `json:"name"`
	Action          string `json:"action"`
	Provider        string `json:"provider,omitempty"`
	Model           string `json:"model,omitempty"`
	ModelConfigured bool   `json:"model_configured,omitempty"`
	ConfigDigest    string `json:"config_digest"`
	Warning         string `json:"warning,omitempty"`
}

// Validate checks an inbox intent's shape: the host declaration, one
// agent created or reused, bounded text and no path. It does not check the
// intent against anything on disk.
func (i FolderInboxIntent) Validate() error {
	ordinaryHire := i.HireOnly && i.BlueprintID == "blank"
	if (!ordinaryHire && i.BlueprintID != "file-janitor") || i.BlueprintVersion < 1 || strings.TrimSpace(i.BlueprintDigest) == "" || strings.TrimSpace(i.PlanRevision) == "" {
		return fmt.Errorf("%w: inbox blueprint", errFolderDigestInvalid)
	}
	switch i.Agent.Action {
	case FolderSoftwareCreate, FolderSoftwareReuse:
	default:
		return fmt.Errorf("%w: inbox agent action", errFolderDigestInvalid)
	}
	if strings.TrimSpace(i.Agent.Name) == "" || strings.TrimSpace(i.Agent.RoleID) == "" || strings.TrimSpace(i.Agent.ConfigDigest) == "" {
		return fmt.Errorf("%w: inbox agent", errFolderDigestInvalid)
	}
	if validateFolderKey(i.SubjectKey) != nil || strings.TrimSpace(i.SubjectIdentity) == "" || validateFolderName(i.WorkspaceName) != nil {
		return fmt.Errorf("%w: inbox subject", errFolderDigestInvalid)
	}
	for _, text := range []string{i.BlueprintDigest, i.PlanRevision, i.SubjectIdentity, i.Agent.RoleID, i.Agent.Name,
		i.Agent.Provider, i.Agent.Model, i.Agent.ConfigDigest, i.Conversation} {
		if len(text) > 200 || strings.ContainsAny(text, "\\\x00\r\n") || strings.HasPrefix(text, "/") || strings.HasPrefix(text, "~") {
			return fmt.Errorf("%w: inbox intent text", errFolderDigestInvalid)
		}
	}
	if len(i.Agent.Warning) > 500 || strings.ContainsAny(i.Agent.Warning, "\x00\r\n") {
		return fmt.Errorf("%w: inbox agent warning", errFolderDigestInvalid)
	}
	return nil
}

// IsInboxOffer identifies a root reviewed as an inbox folder.
func IsInboxOffer(offer FolderOffer) bool { return isInboxOffer(offer) }

type folderSubjectPathKey struct{}

// withFolderSubjectPath carries the folder a review is about to a plan read,
// for a review that is only being described and is not stored yet: the held
// selection names it. The path never leaves the server.
func withFolderSubjectPath(ctx context.Context, path string) context.Context {
	return context.WithValue(ctx, folderSubjectPathKey{}, path)
}

// planRequest carries the private subject path for inbox root checks and a
// project's bounded entry-file metadata review. It never reaches the browser.
func (s *FolderDigestService) planRequest(ctx context.Context, userID string, offer FolderOffer) FolderSetupRequest {
	req := s.setupRequest(ctx, userID, offer)
	if !isInboxOffer(offer) && !isProjectCapabilityOffer(offer) {
		return req
	}
	if path, _ := ctx.Value(folderSubjectPathKey{}).(string); strings.TrimSpace(path) != "" {
		req.Path = path
	} else if path, err := s.subjectPathOf(userID, offer); err == nil {
		req.Path = path
	}
	return req
}
