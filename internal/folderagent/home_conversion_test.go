package folderagent

import "testing"

func TestHomeChoiceUsesOnlyTheReportedLinkedFolder(t *testing.T) {
	b := newBecomeHarness(t)
	b.svc.deps.HomeFirst = true
	v, err := b.svc.ViewAt(t.Context(), "me", b.key)
	if err != nil || !v.HomeFirst {
		t.Fatalf("linked Home offer missing: %v", err)
	}
	rec, root, witness, err := b.svc.HomeSource("me", b.key)
	if err != nil || root != b.root || witness == "" || rec.Link != b.key.Link {
		t.Fatalf("linked source %q, %q: %v", root, witness, err)
	}
	if _, _, _, err = b.svc.HomeSource("another owner", b.key); err == nil {
		t.Fatal("read another owner's report")
	}
	b.host.set(func() { b.host.witness[b.key.Link] = "new" })
	if _, _, _, err = b.svc.HomeSource("me", b.key); err == nil {
		t.Fatal("accepted a different folder")
	}
	b.noWorkspaceWideEffects(t)
}
