package workspaceapp

import (
	"crypto/hmac"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Neither File nor its receipts enter a model, the scheduler or the Vault.
// A mapping stores only destination keys and column positions, indexed by a
// digest of the exact header order and the active collection's fields.
type fileRequest struct {
	Data      []byte              `json:"data,omitempty"`
	Origin    fileOrigin          `json:"origin"`
	Receipt   string              `json:"receipt,omitempty"`
	Mapping   map[string]int      `json:"mapping,omitempty"`
	Remember  bool                `json:"remember,omitempty"`
	Statement map[string]string   `json:"statement,omitempty"`
	Rows      []map[string]string `json:"rows,omitempty"`
}

func fileAction(action string) bool {
	return action == "read-file" || action == "check-file" || action == "save-file"
}

func (h *Handler) fileReceipt(c command, version int64, value any) string {
	data, _ := json.Marshal([]any{version, c.Revision, c.Collection, c.Parent, value})
	return h.frameMAC("file/v1", c.Scope, string(data))
}

// Return true only for a confirmed import. All other paths (including the
// dry run on a disposable decode) stop before the shared encrypted CAS.
func (h *Handler) handleFile(w http.ResponseWriter, r *http.Request, owner string, ws *workspace.Workspace, c command, out *response) bool {
	if c.File == nil || c.Scope == "" || out.Active == nil {
		conflict(w)
		return false
	}
	ctx := r.Context()
	if c.Action == "read-file" {
		sheet, err := out.readFile(ctx, c)
		if err != nil {
			bad(w, 422, err.Error())
			return false
		}
		if h.check(ctx, owner, c, false) != nil {
			conflict(w)
			return false
		}
		sheet.Receipt = h.fileReceipt(c, ws.Version, sheet.Origin)
		send(w, sheet)
		return false
	}
	if len(c.File.Data) != 0 || !hmac.Equal([]byte(c.File.Receipt), []byte(h.fileReceipt(c, ws.Version, c.File.Origin))) {
		conflict(w)
		return false
	}
	review := h.fileReceipt(c, ws.Version, c.File)
	if c.Action == "save-file" && !hmac.Equal([]byte(c.Review), []byte(review)) {
		conflict(w)
		return false
	}
	changes, err := out.importFile(c)
	if err != nil {
		bad(w, 422, err.Error())
		return false
	}
	if c.Action == "check-file" {
		send(w, map[string]any{"review": review, "changes": changes})
		return false
	}
	return true
}

func (s *State) importFile(c command) ([]string, error) {
	f := c.File
	targets, err := s.fileTargets(c.Collection)
	if err != nil || len(f.Rows) > f.Origin.Count || len(f.Rows) > maxFileRows {
		return nil, errMapping
	}
	used := map[int]bool{}
	for k, i := range f.Mapping {
		if !slices.Contains(targets, k) || used[i] || i < 0 || i >= f.Origin.Columns {
			return nil, errMapping
		}
		used[i] = true
	}
	if f.Remember {
		if s.Mappings == nil {
			s.Mappings = map[string]map[string]int{}
		}
		if len(s.Mappings) >= 32 && s.Mappings[f.Origin.Layout] == nil {
			return nil, errors.New("mapping limit reached. Import without remembering this layout")
		}
		s.Mappings[f.Origin.Layout] = f.Mapping
	}
	if s.Active.Statements {
		return s.importStatement(c)
	}
	if len(f.Statement) > 0 || len(f.Rows) == 0 || (c.Collection == "") != (c.Parent == "") {
		return nil, errMapping
	}
	fields, _ := s.fileFields(c.Collection)
	var changes []string
	for i, row := range f.Rows {
		values := maps.Clone(row)
		delete(values, "Source ID")
		for _, field := range fields {
			if field.Kind == "link" && values[field.Name] != "" {
				return nil, errMapping
			}
		}
		if c.Collection == "" {
			err = s.put("", values)
		} else {
			err = s.child(command{Collection: c.Collection, Parent: c.Parent, Values: values})
		}
		if err != nil {
			return nil, fmt.Errorf("selected row %d: %w", i+1, err)
		}
		rows := s.Records
		if c.Collection != "" {
			rows = s.Children[c.Collection]
		}
		rows[len(rows)-1].Source = f.Origin.Format
		changes = append(changes, "Add · "+values[fields[0].Name])
	}
	return changes, nil
}

func (s *State) importStatement(c command) ([]string, error) {
	f := c.File
	v := maps.Clone(f.Statement)
	deposit := s.Active.DepositsOnly
	if s.Setup != nil && len(s.Setup.Accounts) > 0 {
		at := slices.IndexFunc(s.Setup.Accounts, func(a account) bool { return a.ID == c.Parent })
		if at < 0 || s.Setup.Accounts[at].Name != v["Account"] {
			return nil, errSetup
		}
		deposit = s.Setup.Accounts[at].Kind != "Credit cards"
	} else if c.Parent != "" || privateInput.MatchString(v["Account"]) {
		return nil, errors.New("choose an account nickname, not a number or credential")
	}
	if deposit && len(f.Rows) > 0 {
		return nil, errStatement
	}
	var proof Evidence
	var changes []string
	for i, row := range f.Rows {
		amount, ok := cents(statementAmount(row["Amount"]))
		ref, name, status := strings.TrimSpace(row["Reference"]), strings.TrimSpace(row["Merchant"]), row["Status"]
		_, err := time.Parse(time.DateOnly, row["Date"])
		if !ok || err != nil || name == "" || len(name) > 80 || len(ref) > 80 || status != "pending" && status != "posted" {
			return nil, fmt.Errorf("selected purchase %d: check merchant, date, amount and pending or posted status", i+1)
		}
		if ref == "" {
			ref = fmt.Sprintf("row-%d", i+1)
		}
		proof.Charges = append(proof.Charges, Charge{Ref: ref, Merchant: name, Cents: amount, Date: row["Date"], Pending: status == "pending"})
		changes = append(changes, fmt.Sprintf("%s · %s · %s · %s", ref, name, money(amount), status))
	}
	for _, k := range []string{"Balance", "Minimum"} {
		if v[k] != "" {
			v[k] = statementAmount(v[k])
		}
	}
	for _, old := range s.Records {
		if strings.EqualFold(strings.TrimSpace(v["Account"]), old.Values["Account"]) && strings.TrimSpace(v["Period"]) == old.Values["Period"] {
			return nil, errors.New("statement already exists. Review the overlap first")
		}
	}
	if err := s.saveStatement("", f.Origin.Format, v, proof, c.Parent, deposit); err != nil {
		return nil, err
	}
	return append([]string{v["Account"] + " · " + v["Period"] + " · Balance " + v["Balance"]}, changes...), nil
}
