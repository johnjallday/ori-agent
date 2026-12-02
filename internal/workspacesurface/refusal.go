package workspacesurface

import "fmt"

// OperationRefusal is a host runtime's refusal of an otherwise valid call,
// with a fixed public code the broker passes to the frame unchanged (for
// example a Home-only read on a workspace that is not a Home).
//
// Only host runtimes construct one. A plugin service's own errors never become
// an OperationRefusal, so nothing a plugin process writes can choose the code
// or the message a frame sees.
type OperationRefusal struct {
	Code    string
	Message string
}

func (r *OperationRefusal) Error() string {
	return fmt.Sprintf("workspace surface operation refused: %s", r.Code)
}

// Public reports the refusal's code and message when they are canonical, so a
// malformed refusal falls back to the broker's generic failure.
func (r *OperationRefusal) Public() (string, string, bool) {
	if r == nil || !canonicalUnavailableCode(r.Code) {
		return "", "", false
	}
	message := boundedText(r.Message, maxDescriptionBytes)
	if message == "" {
		return "", "", false
	}
	return r.Code, message, true
}
