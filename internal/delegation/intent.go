// Package delegation recognizes a request for work, not permission to do it.
package delegation

import (
	"regexp"
	"strings"
)

type Offer struct {
	Cadence string `json:"cadence,omitempty"`
	Day     int    `json:"day"`
	Clarify bool   `json:"clarify,omitempty"`
}

var (
	polite      = regexp.MustCompile(`^(?:(?:can|could|would|will) you |i(?:'d like| want| need) you to |please )+(?:please )?`)
	work        = regexp.MustCompile(`^(?:compare|analy[sz]e|investigate|research|audit|summari[sz]e|review|evaluate|draft|prepare|compile|write|produce|put together|make|create|generate|give me|send me|run|check|look through|go through|schedule)\b`)
	product     = regexp.MustCompile(`\b(?:reports?|quotes?|estimates?|bids?|files?|proposals?|documents?|contracts?|options|vendors?|plans?|briefings?|summar(?:y|ies)|downloads|cleanup|analysis|invoices?|spreadsheets?|recommendations?|in depth|in (?:the )?background)\b`)
	existing    = regexp.MustCompile(`\b(?:tickets?|tasks?|backlog|reminders?|meetings?|appointments?|calendar|alarm|timers?|hire|follow[- ]?up)\b|^(?:create|make|prepare) (?:a |an |the )?(?:workspace|agent|note|folder)\b|^(?:draft|write|send) (?:a |an |the )?(?:email|message|reply)\b`)
	negative    = regexp.MustCompile(`\b(?:don't|do not|never|without (?:running|starting|scheduling)|just (?:answer|explain|chat)|hypothetically|instead of|if i)\b`)
	weekly      = regexp.MustCompile(`\b(?:(?:every|each|on) (sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?|(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s|weekly|(?:each|every) week)\b`)
	daily       = regexp.MustCompile(`\b(?:daily|(?:every|each) (?:day|morning|evening|night))\b`)
	weekday     = regexp.MustCompile(`\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?\b`)
	leadingTime = regexp.MustCompile(`^(?:at )?\d{1,2}(?::\d{2})?\s*(?:am|pm)?[, ]+`)
	unsupported = regexp.MustCompile(`\b(?:monthly|hourly|yearly|every other|every \d+|weekdays|weekends|every month)\b`)
	ambiguous   = regexp.MustCompile(`^(?:do|handle|take care of|run|schedule|work on|review|compare) (?:this|it|that|them|these)(?: for me)?[.?!]?$`)
)

// Recognize looks only at the current user's words. Existing explicit controls
// (including slash commands and Prepare a ticket) keep their own single owner.
func Recognize(text string) *Offer {
	s := strings.Join(strings.Fields(strings.ToLower(strings.ReplaceAll(text, "’", "'"))), " ")
	if len(s) == 0 || len(s) > 4000 || existing.MatchString(s) || negative.MatchString(s) {
		return nil
	}
	s = polite.ReplaceAllString(s, "")
	if existing.MatchString(s) || strings.HasPrefix(s, "write a short ") || strings.HasPrefix(s, "make a list ") {
		return nil
	}
	if ambiguous.MatchString(s) {
		return &Offer{Clarify: true}
	}
	o := &Offer{Day: 1}
	d, w := daily.FindString(s), weekly.FindString(s)
	if d != "" {
		o.Cadence = "daily"
	}
	if w != "" || (weekday.MatchString(s) && strings.Contains(s, "cleanup report")) {
		o.Cadence = "weekly"
		if day := weekday.FindStringSubmatch(s); day != nil {
			for i, name := range []string{"sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"} {
				if day[1] == name {
					o.Day = i
				}
			}
		}
	}
	body := strings.TrimLeft(strings.TrimPrefix(strings.TrimPrefix(s, d), w), ", ")
	if body != s {
		body = polite.ReplaceAllString(leadingTime.ReplaceAllString(body, ""), "")
	}
	if !work.MatchString(body) {
		return nil
	}
	if d != "" && w != "" || len(weekday.FindAllString(s, -1)) > 1 || unsupported.MatchString(s) {
		return &Offer{Clarify: true}
	}
	// Summarizing a note, document or linked file is an existing in-chat
	// reader action. A source noun alone isn't a request to hand it off.
	if o.Cadence == "" && (strings.HasPrefix(body, "summarize ") || strings.HasPrefix(body, "summarise ")) &&
		!strings.Contains(body, "in the background") && !strings.Contains(body, "in depth") {
		return nil
	}
	// A deliverable mentioned only in a later clause isn't enough to
	// redirect an existing multi-step discussion or hire request.
	first, _, _ := strings.Cut(body, " and ")
	if o.Cadence == "" && !product.MatchString(first) && !strings.HasPrefix(body, "research ") {
		return nil
	}
	return o
}

func (o Offer) Answer() string {
	if o.Clarify {
		return "What outcome do you want, and is this one-time or recurring?"
	}
	if o.Cadence != "" {
		return "I can set up a recurring review. Check the timing and access first. Nothing is scheduled yet."
	}
	return "An agent can work on this while we chat. You’ll review who does it and what they can read before anything starts."
}
