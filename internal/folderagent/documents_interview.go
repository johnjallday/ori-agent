package folderagent

import (
	"os"
	"strings"

	"github.com/johnjallday/ori-agent/internal/diridentity"
	"github.com/johnjallday/ori-agent/internal/secondbrain"
	"github.com/johnjallday/ori-agent/internal/sensitive"
)

// DocumentsInterview is projected from a saved first look, never from a new
// directory listing. An empty Folder is an invitation to ask, not a pattern.
type DocumentsInterview struct {
	Folder string `json:"folder,omitempty"`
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
	for _, folder := range rec.Map.Folders {
		if folder.Depth() == 1 && secondbrain.ValidFolderName(folder.Path) && !sensitive.ContainsSecretLikeText(folder.Path) {
			out.Folder = folder.Path
			break
		}
	}
	return out, true
}
