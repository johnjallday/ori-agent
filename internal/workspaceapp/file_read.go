package workspaceapp

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/fileparser"
)

// Only this short-lived sheet crosses the private view boundary. No pathname,
// original document, arbitrary page text or extracted table goes into State.
type fileSheet struct {
	Origin  fileOrigin     `json:"origin"`
	Headers []string       `json:"headers"`
	Rows    [][]string     `json:"rows"`
	Mapping map[string]int `json:"mapping,omitempty"`
	Targets []string       `json:"targets"`
	Receipt string         `json:"receipt"`
}

type fileOrigin struct {
	Format   string `json:"format"`
	Coverage string `json:"coverage"`
	Layout   string `json:"layout"`
	Columns  int    `json:"columns"`
	Count    int    `json:"count"`
	Partial  bool   `json:"partial"`
}

const maxFileRows = 250

var (
	errFile            = errors.New("choose a readable single statement PDF (up to 4 MiB) or a UTF-8 CSV with headers, up to 250 rows and 32 columns (256 KiB)")
	errMapping         = errors.New("check the destination, column mapping and selected rows")
	transactionColumns = []string{"Reference", "Date", "Merchant", "Amount", "Status"}
)

func (s State) fileFields(collection string) ([]Field, error) {
	if s.Active == nil {
		return nil, errMapping
	}
	if collection == "" {
		return s.Active.Fields, nil
	}
	for _, col := range s.Active.Related {
		if col.Name == collection {
			return col.Fields, nil
		}
	}
	return nil, errMapping
}

func (s State) fileTargets(collection string) ([]string, error) {
	fields, err := s.fileFields(collection)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, f := range fields {
		if s.Active.Statements && f.Name == "Reviewed" || f.Kind == "link" {
			continue
		}
		names = append(names, f.Name)
	}
	if s.Active.Statements {
		if !s.Active.DepositsOnly {
			names = append(names, transactionColumns...)
		}
	} else if !slices.Contains(names, "Source ID") {
		names = append(names, "Source ID")
	}
	return names, nil
}

func (s State) readFile(ctx context.Context, c command) (fileSheet, error) {
	var sheet fileSheet
	targets, err := s.fileTargets(c.Collection)
	if err != nil {
		return sheet, err
	}
	data := c.File.Data
	switch c.Mode {
	case "CSV":
		sheet, err = readCSV(data)
	case "PDF":
		if !s.Active.Statements || len(data) > 4<<20 || !bytes.HasPrefix(data, []byte("%PDF-")) {
			return sheet, errFile
		}
		sheet, err = statementPDF(fileparser.ReadInboxDocument(ctx, "statement.pdf", data))
	default:
		return sheet, errFile
	}
	if err != nil {
		return sheet, err
	}
	sheet.Targets = targets
	key, _ := json.Marshal([]any{c.Mode, c.Collection, sheet.Headers, targets})
	digest := sha256.Sum256(key)
	sheet.Origin.Layout = hex.EncodeToString(digest[:])
	sheet.Origin.Columns = len(sheet.Headers)
	sheet.Origin.Count = len(sheet.Rows)
	sheet.Origin.Format = c.Mode
	sheet.Mapping = s.Mappings[sheet.Origin.Layout]
	return sheet, nil
}

func readCSV(data []byte) (fileSheet, error) {
	var sheet fileSheet
	if len(data) > 256<<10 || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return sheet, errFile
	}
	r := csv.NewReader(bytes.NewReader(bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))))
	for i := 0; ; i++ {
		cells, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil || i > maxFileRows || len(cells) > 32 || len(cells) == 0 {
			return sheet, errFile
		}
		for j, v := range cells {
			cells[j] = strings.TrimSpace(v)
			if len(v) > 256 || i == 0 && (cells[j] == "" || len(v) > 80 || slices.Contains(cells[:j], cells[j])) {
				return sheet, errFile
			}
		}
		if i == 0 {
			sheet.Headers = cells
		} else {
			sheet.Rows = append(sheet.Rows, cells)
		}
	}
	if len(sheet.Rows) == 0 {
		return sheet, errFile
	}
	sheet.Origin.Coverage = fmt.Sprintf("%d rows read · export coverage unknown", len(sheet.Rows))
	return sheet, nil
}

// Parse only anchored labels and dated purchase lines. Never interpret links,
// prose, payment claims or PDF actions. A repeated, inconsistent label is not
// a safe way to select an account or a cycle.
var (
	statementLabel = regexp.MustCompile(`(?i)^(account(?: name)?|statement (?:period|month)|period|new balance|statement balance|balance|minimum(?: payment)?(?: due)?|(?:payment )?due date)\s*[:\-]?\s+(.+)$`)
	purchaseLine   = regexp.MustCompile(`(?i)^(\d{4}-\d{2}-\d{2})\s+(?:(\S{1,80})\s+(posted|pending)\s+)?(.{1,80}?)\s+\$?([0-9,]+\.\d{2})$`)
)

func statementPDF(doc fileparser.InboxDocument) (fileSheet, error) {
	var sheet fileSheet
	if doc.Pages < 1 || doc.Text == "" {
		return sheet, errFile
	}
	values := make([]string, 5)
	var ignored int
	for _, line := range strings.Split(doc.Text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "[Page ") {
			continue
		}
		if m := statementLabel.FindStringSubmatch(line); m != nil {
			key, v := strings.ToLower(m[1]), strings.TrimSpace(m[2])
			idx := 0
			switch {
			case strings.Contains(key, "period") || strings.Contains(key, "month"):
				idx = 1
			case strings.Contains(key, "balance"):
				idx = 2
			case strings.Contains(key, "minimum"):
				idx = 3
			case strings.Contains(key, "date"):
				idx = 4
			}
			if idx == 2 || idx == 3 {
				v = statementAmount(v)
			}
			if len(v) > 80 || values[idx] != "" && values[idx] != v {
				return sheet, errFile
			}
			values[idx] = v
			continue
		}
		m := purchaseLine.FindStringSubmatch(line)
		if m == nil || strings.HasPrefix(strings.ToLower(m[4]), "payment") {
			ignored++
			continue
		}
		if len(sheet.Rows) >= maxFileRows {
			return sheet, errFile
		}
		sheet.Rows = append(sheet.Rows, []string{m[2], m[1], m[4], statementAmount(m[5]), strings.ToLower(m[3])})
	}
	if len(sheet.Rows) == 0 && slices.Equal(values, make([]string, 5)) {
		return sheet, errFile
	}
	if len(sheet.Rows) == 0 {
		sheet.Rows = append(sheet.Rows, make([]string, len(transactionColumns)))
	}
	sheet.Headers = append(slices.Clone(columns[:5]), transactionColumns...)
	for i, row := range sheet.Rows {
		sheet.Rows[i] = append(slices.Clone(values), row...)
	}
	sheet.Origin.Partial = doc.Truncated || doc.Missing+doc.Omitted+doc.Unprocessed > 0 || doc.Problem != "" || ignored > 0 || len(doc.OCR) > 0
	sheet.Origin.Coverage = fmt.Sprintf("%d/%d pages read · %d OCR · %d unreadable · %d omitted · %d other lines skipped", doc.Native+len(doc.OCR), doc.Pages, len(doc.OCR), doc.Missing, doc.Unprocessed+doc.Omitted, ignored)
	if doc.Truncated {
		sheet.Origin.Coverage += " · truncated"
	}
	return sheet, nil
}

var groupedDollars = regexp.MustCompile(`^\d{1,3}(,\d{3})+(\.\d{2})?$`)

func statementAmount(v string) string {
	v = strings.TrimPrefix(v, "$")
	if groupedDollars.MatchString(v) {
		return strings.ReplaceAll(v, ",", "")
	}
	return v
}
