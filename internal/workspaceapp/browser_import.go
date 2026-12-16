package workspaceapp

import (
	"strings"
	"time"
)

const browserSource = "Browser"

// Called once on a disposable decode to explain the changes, then only after
// confirmation against the same revision. Never pass a site to the issuer
// adapter: even a page that says "posted" has no payment or coverage authority.
func (s *State) importReading(p browserProcedure, result observation) ([]string, error) {
	site, name := s.browserTarget(p.Parent)
	if p.Plan.Site != site || p.Name != name || !result.matches(p.Plan) {
		return nil, errMapping
	}
	v := result.Values
	if site == "library" {
		file := &fileRequest{Origin: fileOrigin{Format: browserSource, Coverage: "Selected loan fields", Partial: true, Count: 2}}
		for i, id := range v["Loan ID"] {
			row := map[string]string{"Source ID": id, "Name": v["Title"][i], "Due date": v["Due date"][i], "Returned": v["Returned"][i]}
			for _, f := range s.Active.Fields {
				if _, ok := row[f.Name]; !ok {
					row[f.Name] = ""
				}
			}
			file.Rows = append(file.Rows, row)
		}
		return s.reconcileRows(command{File: file})
	}
	values := map[string]string{"Account": name, "Period": v["Period"][0], "Balance": "", "Minimum": "", "Due date": ""}
	for _, key := range []string{"Balance", "Minimum", "Due date"} {
		if items := v[key]; len(items) > 0 {
			values[key] = items[0]
		}
	}
	var proof Evidence
	var skipped string
	if purchase := v["Purchases"]; len(purchase) > 0 {
		parts := strings.Split(purchase[0], " · ")
		if len(parts) != 3 || strings.TrimSpace(parts[1]) == "" || len(parts[1]) > 80 {
			return nil, errMapping
		}
		amount, ok := cents(parts[2])
		_, err := time.Parse(time.DateOnly, parts[0])
		if !ok || amount == 0 || err != nil {
			return nil, errMapping
		}
		// Keep an observation out of posted totals. This site has exactly one
		// purchase per statement; changed text cannot manufacture a new ID.
		c := Charge{Ref: "browser-cedar-1", Date: parts[0], Merchant: parts[1], Cents: amount, Pending: true}
		for _, r := range s.Records {
			if r.Parent != p.Parent || r.Evidence == nil {
				continue
			}
			for _, old := range r.Evidence.Charges {
				// No cross-provider identity guess, even if only one row looks
				// similar. Explicitly omit this observation in the preview.
				if overlaps(c, old) || old.Ref == c.Ref && r.Values["Period"] == values["Period"] {
					skipped = "Possible overlap · keep saved purchases and corrections. No additional purchase"
				}
			}
			for _, m := range r.Manual {
				if overlaps(c, Charge{Date: m.Date, Merchant: m.Merchant, Cents: m.Cents}) {
					skipped = "Possible manual overlap · keep manual details. No additional purchase"
				}
			}
		}
		if skipped == "" {
			proof.Charges = []Charge{c}
		}
	}
	event := sourceEvent{Source: browserSource, Coverage: "Observation only · " + strings.Join(p.Plan.Fields, ", "), Partial: true}
	if skipped != "" {
		event.Coverage += " · purchase omitted"
	}
	lines, err := s.reconcileStatement(values, proof, p.Parent, false, event, "", "")
	if skipped != "" {
		lines = append(lines, skipped)
	}
	return lines, err
}
