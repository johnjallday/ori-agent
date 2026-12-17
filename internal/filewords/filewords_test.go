package filewords

import (
	"slices"
	"testing"
)

func TestWordsKeepsWhatSaysWhatAFileIs(t *testing.T) {
	for name, want := range map[string][]string{
		"hotel-receipt.pdf":                   {"hotel", "receipt"},
		"Hotel Receipt (2).PDF":               {"hotel", "receipt", "2"},
		"Screenshot 2026-12-01 at 10.31.pngx": {"screenshot", "2026", "12", "01", "at", "10", "31"},
		"README":                              nil, // no extension
		".pdf":                                nil, // an extension alone
		"ab-12.pdf":                           nil, // no word of three characters with a letter
		"a-b-c-d-e-f-g-h-i-j-k-l-m.txt":       nil, // more than 12 words
	} {
		if got := Words(name); !slices.Equal(got, want) {
			t.Errorf("Words(%q) = %q, want %q", name, got, want)
		}
	}
}

func TestLeadingAndSharedStopAtTheFirstNumber(t *testing.T) {
	if got := Leading(Words("Screenshot 2026-12-01 at 10.31.png")); !slices.Equal(got, []string{"screenshot"}) {
		t.Fatalf("leading %q", got)
	}
	if got := Leading(Words("2026-tax-return.pdf")); got != nil {
		t.Fatalf("a name that starts with a number has no leading words: %q", got)
	}
	if got := Shared(Words("hotel-receipt.pdf"), Words("hotel-receipt-april.pdf")); !slices.Equal(got, []string{"hotel", "receipt"}) {
		t.Fatalf("shared %q", got)
	}
	if got := Shared(Words("invoice-2024-01.pdf"), Words("invoice-2024-02.pdf")); !slices.Equal(got, []string{"invoice"}) {
		t.Fatalf("shared %q", got)
	}
	if got := Shared(Words("hotel-receipt.pdf"), Words("flight-receipt.pdf")); got != nil {
		t.Fatalf("names that begin differently share nothing: %q", got)
	}
	if got := Shared(Words("an-ox-cart.pdf"), Words("an-ox-plough.pdf")); got != nil {
		t.Fatalf("short words alone are not a start: %q", got)
	}
}
