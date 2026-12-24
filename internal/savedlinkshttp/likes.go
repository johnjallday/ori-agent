package savedlinkshttp

import (
	"net/http"

	"github.com/johnjallday/ori-agent/internal/savedlinks"
)

// maxKeepLikes is the largest body of a Keep of likes: 5,000 of them, each with
// an address of some 100 bytes, a name of at most 800 and a time.
const maxKeepLikes = 6 << 20

// keepLikes writes the likes of the accounts that were ticked. The page read
// them out of a file the person chose; the file itself never comes here. It is
// the only route for likes, and it contacts nothing.
func (h *Handler) keepLikes(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Likes []savedlinks.Like `json:"likes"`
	}
	h.changeUpTo(maxKeepLikes, w, r, &in, func(owner string) error {
		library, made, err := h.store.KeepLikes(r.Context(), owner, in.Likes)
		return respondKept(w, library, made, err)
	})
}
