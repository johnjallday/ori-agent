package personalassistant

import (
	"crypto/sha256"
	"encoding/hex"
)

func reconfirmApprovalID(requestID string) string {
	sum := sha256.Sum256([]byte("reconfirm:" + requestID))
	return "reconfirm-approve-" + hex.EncodeToString(sum[:16])
}
