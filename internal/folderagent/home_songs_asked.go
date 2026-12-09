package folderagent

import "context"

// HomeSongsAsked says a folder whose Set it up run placed it in this Home made
// its own offer to learn the songs: the offer still waits, the owner answered it
// (Learn them or Not now), or its reading runs. The Home's lead then does not ask
// as well (lead-asks-to-learn), so a Home is asked once. It reads records only;
// nothing is granted or changed.
func (s *Service) HomeSongsAsked(ctx context.Context, homeID string) bool {
	if s == nil || s.deps.Workspaces == nil || s.deps.Store == nil || homeID == "" {
		return false
	}
	ids, err := s.deps.Workspaces.IDs()
	if err != nil {
		return false
	}
	for _, id := range ids {
		rec, err := s.deps.Store.Read(id)
		if err != nil || rec == nil || !rec.OffersSongs || songsHome(rec) != homeID {
			continue
		}
		if rec.SongsAnswer != "" || learningRunning(rec) {
			return true
		}
		if offer := s.songsOffer(ctx, rec); offer != nil && offer.Update == "" {
			return true
		}
	}
	return false
}
