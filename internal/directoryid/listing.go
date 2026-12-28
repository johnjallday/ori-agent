package directoryid

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"strconv"
	"strings"
)

var listingKey = []byte(rand.Text())

// ListingStamp lets two inert reads agree about the very same folder seen
// under the very same link. Never expose a device/inode or accept a stamp as
// an access token. Restarting the host deliberately invalidates all stamps.
func ListingStamp(owner, link, relative, rootIdentity, folderIdentity string) string {
	if owner == "" || link == "" || relative == "" || rootIdentity == "" || folderIdentity == "" {
		return ""
	}
	mac := hmac.New(sha256.New, listingKey)
	mac.Write([]byte(strings.Join([]string{owner, link, relative, rootIdentity, folderIdentity}, "\x00")))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// FileListingStamp binds a Files row to the metadata the listing observed.
// Both the directory reader (device:inode) and scanner (volume:inode:birth)
// have the same inode under this link. A stamp never authorizes a write.
func FileListingStamp(owner, link, relative, identity string, modified, changed int64) string {
	_, suffix, ok := strings.Cut(identity, ":")
	inode, _, _ := strings.Cut(suffix, ":")
	if !ok || inode == "" || changed == 0 {
		return ""
	}
	return ListingStamp(owner, link, relative, "file/"+inode, strconv.FormatInt(modified, 10)+":"+strconv.FormatInt(changed, 10))
}
