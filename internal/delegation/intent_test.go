package delegation

import "testing"

func TestRecognize(t *testing.T) {
	for _, text := range []string{"What is 2+2?", "Compare 4 and 5", "Should I compare two quotes?", "Open Downloads", "Set a daily alarm", "Don't compare these files", "Prepare a ticket to review quotes every Friday", "Write an email about my report", "Create a workspace for reports", "How do I run a weekly review?", "/ask compare quotes", `“Compare quotes” is a phrase`, "Remember to check my calendar daily"} {
		if Recognize(text) != nil {
			t.Errorf("took over %q", text)
		}
	}
	for text, want := range map[string]Offer{
		"Could you please compare the two authorized quotes?": {Day: 1},
		"Every Friday, prepare a cleanup report":              {Cadence: "weekly", Day: 5},
		"Every Friday at 9:30 am, please prepare a report":    {Cadence: "weekly", Day: 5},
		"Run a Downloads report on Sundays":                   {Cadence: "weekly", Day: 0},
		"Check sales daily":                                   {Cadence: "daily", Day: 1},
		"Handle this":                                         {Clarify: true},
		"Prepare a report every other week":                   {Clarify: true},
		"Run a report every Friday and Monday":                {Clarify: true},
	} {
		if got := Recognize(text); got == nil || *got != want {
			t.Errorf("%s: got %+v want %+v", text, got, want)
		}
	}
}
