package workspaceapp

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Component is a closed composition, not a program. It can only group by a
// declared date, use one trusted aggregate and reveal local evidence. There
// are no templates, event handlers, selectors or user-supplied destinations.
type Component struct {
	Date   string `json:"date"`
	Metric string `json:"metric"`
	Days   int    `json:"days"`
	View   string `json:"view"`
}

var errComponent = errors.New("use an upcoming payments or deadlines component with a date, a 1–90 day window and a list or chart. Only local source details are available")
var upcoming = regexp.MustCompile(`^(?:add|show|create|build|change to) (?:a |an )?(?:([0-9]{1,2})[ -]day )?upcoming[ -](payments?|deadlines?|returns?|dates?)(?: (list|chart))?(?: component)?[.!]?$`)

func (d *Design) composeComponent(text string) (bool, error) {
	if text == "remove component" || text == "remove the component" {
		d.Component = nil
		return true, nil
	}
	m := upcoming.FindStringSubmatch(text)
	if m == nil {
		if strings.Contains(text, "component") || strings.Contains(text, "upcoming") {
			return true, errComponent
		}
		return false, nil
	}
	c := &Component{Date: d.first("date"), Metric: "count", Days: 30, View: "list"}
	if m[1] != "" {
		c.Days, _ = strconv.Atoi(m[1])
	}
	if m[3] != "" {
		c.View = m[3]
	}
	if strings.HasPrefix(m[2], "payment") {
		c.Metric = "remaining"
	}
	d.Component = c
	d.HideSummary = false
	return true, d.validateComponent()
}

func (d Design) validateComponent() error {
	c := d.Component
	if c == nil {
		return nil
	}
	if !slices.Contains([]string{"chart", "list"}, c.View) || c.Days < 1 || c.Days > 90 || c.Date == "" || c.Date != d.first("date") {
		return errComponent
	}
	if d.Statements && c.Metric != "remaining" || !d.Statements && c.Metric != "count" {
		return errComponent
	}
	return nil
}

func (c *Component) describe() string {
	if c == nil {
		return "none"
	}
	return fmt.Sprintf("%d-day %s by %s (%s)", c.Days, c.View, c.Date, c.Metric)
}
