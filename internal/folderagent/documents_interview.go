package folderagent

import (
	"os"
	"strings"

	"github.com/johnjallday/ori-agent/internal/diridentity"
	"github.com/johnjallday/ori-agent/internal/folderlook"
	"github.com/johnjallday/ori-agent/internal/secondbrain"
	"github.com/johnjallday/ori-agent/internal/sensitive"
)

// DocumentsInterview is projected from a saved first look, never from a new
// directory listing. An empty Folder is an invitation to ask, not a pattern.
type DocumentsInterview struct {
	Folder   string `json:"folder,omitempty"`
	Question string `json:"question,omitempty"`
}

// InterviewFromReport requires the matching live, receipt-verified Documents
// assignment. The map's own root witness also has to match the current inode.
func InterviewFromReport(rec *Record, agent, link, root string) (DocumentsInterview, bool) {
	var out DocumentsInterview
	if rec == nil || !strings.HasPrefix(link, GuidedDocumentsLinkPrefix) || rec.AssignedLink != link || rec.AgentName != agent || rec.TicketID == "" || rec.Map == nil || (rec.State != StateReported && rec.State != StateKept && !completed(rec)) {
		return out, false
	}
	walked, ok := rec.Map.Folder("")
	info, err := os.Lstat(root) // #nosec G304 G703 -- stat only, server-resolved verified Documents anchor.
	if err != nil || !info.IsDir() || !ok || walked.BranchWitness == "" || walked.BranchWitness != diridentity.Of(info) {
		return out, false
	}
	return interviewObservation(rec), true
}

// HiredInterviewOffer reads only the saved report. Do not load the setup plan
// or a model catalog just to decide whether to draw the action.
func (s *Service) HiredInterviewOffer(owner, id, manager string) (DocumentsInterview, State, string, bool) {
	if s == nil || s.deps.Store == nil || owner == "" || manager == "" {
		return DocumentsInterview{}, "", "", false
	}
	r, err := s.deps.Store.Read(id)
	if err == nil && r.WorkspaceID == id && r.OwnerUserID == owner && r.AgentName == manager {
		if q, ok := s.hiredDocumentsInterview(r); ok {
			return q, r.State, r.TicketID, true
		}
	}
	return DocumentsInterview{}, "", "", false
}

// hiredDocumentsInterview uses the original folder hire's saved lead/reference
// binding, current lead and physical root. It checks metadata only: no station,
// content grant, listing or new look is required. Never use it as a fallback
// for an assigned look whose own authority no longer verifies.
func (s *Service) hiredDocumentsInterview(rec *Record) (DocumentsInterview, bool) {
	if rec == nil || rec.TicketID == "" {
		return DocumentsInterview{}, false
	}
	_, root, ok := s.hiredStation(rec)
	if !ok || ResolveRootIdentity(root, s.deps.KnownFolderRoot).Policy != folderlook.RootDocuments {
		return DocumentsInterview{}, false
	}
	return interviewObservation(rec), true
}

func interviewObservation(rec *Record) DocumentsInterview {
	var out DocumentsInterview
	for _, folder := range rec.Map.Folders {
		if folder.Depth() == 1 && secondbrain.ValidFolderName(folder.Path) && !sensitive.ContainsSecretLikeText(folder.Path) {
			out.Folder = folder.Path
			break
		}
	}
	return out
}
