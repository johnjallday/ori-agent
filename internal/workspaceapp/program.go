package workspaceapp

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Program is a straight-line stack machine. No strings, jumps, host calls,
// heap, ambient clocks or constants outside a small integer range. The host
// supplies today and projects exactly the declared columns into numeric slots.
type Program struct {
	Inputs []string `json:"inputs"`
	Code   []string `json:"code"`
}

var errProgram = errors.New("the calculation failed its isolated tests. Keep the current version or remove the calculation")
var days = regexp.MustCompile(`\b([0-9]{1,3}) days?\b`)
var formRequest = regexp.MustCompile(`\bform\b`)
var calculationRequest = regexp.MustCompile(`\b(?:days (?:early|remaining|until|left)|calculate|overdue)\b`)

func (d Design) first(kind string) string {
	for _, f := range d.Fields {
		if f.Kind == kind {
			return f.Name
		}
	}
	return ""
}
func (d *Design) extend(text string) error {
	if formRequest.MatchString(text) || strings.Contains(text, "mark returned") {
		d.Form = d.first("check")
		if d.Form == "" {
			return errors.New("which check field should the form complete? Add one first")
		}
	}
	if strings.Contains(text, "first") && d.first("check") != "" {
		d.PendingFirst = true
	}
	if strings.Contains(text, " view") || strings.Contains(text, "dashboard") || strings.Contains(text, "chart") || strings.Contains(text, "first") {
		d.Dashboard = true
	}
	if calculationRequest.MatchString(text) {
		date := d.first("date")
		if date == "" {
			return errors.New("add a date field to calculate time remaining")
		}
		p := &Program{Inputs: []string{date}, Code: []string{"input0", "today", "subtract"}}
		if m := days.FindStringSubmatch(text); m != nil {
			p.Code = append(p.Code, "days:"+m[1], "subtract")
		}
		if done := d.first("check"); done != "" {
			p.Inputs = append(p.Inputs, done)
			p.Code = append(p.Code, "input1", "unless-done")
		}
		d.Program = p
	}
	if strings.Contains(text, "remove calculation") {
		d.Program = nil
	}
	return nil
}
func (p *Program) execute(ctx context.Context, inputs []string, today time.Time) (string, error) {
	if p == nil || len(p.Code) == 0 || len(p.Code) > 16 || len(inputs) < 1 || len(inputs) > 2 || len(inputs) != len(p.Inputs) || len(inputs[0]) != 10 {
		return "", errProgram
	}
	deadline := time.Now().Add(5 * time.Millisecond)
	date, e := time.Parse(time.DateOnly, inputs[0])
	if e != nil {
		return "", errProgram
	}
	var stack [4]int64
	n := 0
	for pc, op := range p.Code {
		if ctx.Err() != nil || time.Now().After(deadline) || len(op) > 16 {
			return "", errProgram
		}
		if op == "subtract" || op == "unless-done" {
			if n < 2 {
				return "", errProgram
			}
			n--
			if op == "subtract" {
				stack[n-1] -= stack[n]
			} else {
				if pc != len(p.Code)-1 || n != 1 || stack[n] < 0 || stack[n] > 1 {
					return "", errProgram
				}
				if stack[n] == 1 {
					return "Complete", nil
				}
			}
			continue
		}
		if n == len(stack) {
			return "", errProgram
		}
		switch op {
		case "today":
			stack[n] = time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, time.UTC).Unix() / 86400
		case "input0":
			stack[n] = date.Unix() / 86400
		case "input1":
			if len(inputs) != 2 || inputs[1] != "false" && inputs[1] != "true" {
				return "", errProgram
			}
			stack[n] = 0 // The previous subtraction may have used this slot.
			if inputs[1] == "true" {
				stack[n] = 1
			}
		default:
			if !strings.HasPrefix(op, "days:") {
				return "", errProgram
			}
			v, e := strconv.Atoi(op[5:])
			if e != nil || v < 0 || v > 365 {
				return "", errProgram
			}
			stack[n] = int64(v)
		}
		n++
	}
	if n != 1 {
		return "", errProgram
	}
	return fmt.Sprintf("%d days remaining", stack[0]), nil
}

// Require the normal case to compute the stated result, not merely to run.
// Also exercise absent, malformed and completed inputs before every activation.
func (d Design) test(ctx context.Context, available bool) (string, error) {
	if d.Form != "" && !slices.ContainsFunc(d.Fields, func(f Field) bool { return f.Kind == "check" && f.Name == d.Form }) {
		return "", errDesign
	}
	p := d.Program
	if p == nil {
		return "", nil
	}
	if !available || len(p.Inputs) < 1 || len(p.Inputs) > 2 || p.Inputs[0] == "" || p.Inputs[0] != d.first("date") {
		return "", errProgram
	}
	now := time.Date(2030, 5, 25, 0, 0, 0, 0, time.UTC)
	args := []string{"2030-06-01"}
	code := []string{"input0", "today", "subtract"}
	offset := 0
	if len(p.Code) > 3 && strings.HasPrefix(p.Code[3], "days:") {
		v, e := strconv.Atoi(p.Code[3][5:])
		if e != nil || v < 0 || v > 365 {
			return "", errProgram
		}
		offset = v
		code = append(code, "days:"+strconv.Itoa(v), "subtract")
	}
	if len(p.Inputs) == 2 {
		if p.Inputs[1] == "" || p.Inputs[1] != d.first("check") {
			return "", errProgram
		}
		args = append(args, "true")
		code = append(code, "input1", "unless-done")
		if v, e := p.execute(ctx, args, now); e != nil || v != "Complete" {
			return "", errProgram
		}
		args[1] = "false"
	}
	if !slices.Equal(p.Code, code) {
		return "", errProgram
	}
	result, e := p.execute(ctx, args, now)
	if e != nil || result != fmt.Sprintf("%d days remaining", 7-offset) {
		return "", errProgram
	}
	for _, bad := range []string{"", "2030-02-31"} {
		args[0] = bad
		if _, e := p.execute(ctx, args, now); e == nil {
			return "", errProgram
		}
	}
	return result, nil
}
func (s State) calculate(ctx context.Context, now time.Time, available bool) (map[string]string, error) {
	if s.Active == nil || s.Active.Program == nil || !available || (s.ToolMode != "ask" && s.ToolMode != "automatic") {
		return nil, errProgram
	}
	p := s.Active.Program
	result := map[string]string{}
	for _, r := range s.Records {
		args := make([]string, len(p.Inputs))
		for i, k := range p.Inputs {
			args[i] = r.Values[k]
		}
		v, e := p.execute(ctx, args, now)
		if e != nil {
			v = "Check inputs"
		}
		result[r.ID] = v
	}
	return result, nil
}
func (s *State) complete(id string) error {
	if s.Active == nil || s.Active.Form == "" {
		return errRecord
	}
	for i, r := range s.Records {
		if r.ID == id {
			s.Records[i].Values[s.Active.Form] = "true"
			if s.Records[i].ImportKey != "" {
				s.Records[i].Corrected = true
			}
			s.Records[i].Updated = time.Now().UTC()
			return nil
		}
	}
	return errRecord
}
