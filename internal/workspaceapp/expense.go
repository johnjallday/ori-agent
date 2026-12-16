package workspaceapp

import (
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
)

// A local expense is owned by one statement, outside its replaceable issuer
// evidence. It has no posting reference, payment status or remembered alias.
type manualExpense struct {
	ID        string `json:"id"`
	Merchant  string `json:"merchant"`
	Date      string `json:"date"`
	Cents     int64  `json:"cents"`
	Category  string `json:"category,omitempty"`
	Corrected bool   `json:"corrected,omitempty"`
}

var errExpense = errors.New("choose a statement and enter a merchant, date and positive amount with up to two decimals")

func (s *State) expense(c command) error {
	if s.Active == nil || !s.Active.Transactions || c.Parent == "" {
		return errExpense
	}
	index := slices.IndexFunc(s.Records, func(r Record) bool { return r.ID == c.Parent && r.Evidence != nil })
	if index < 0 {
		return errExpense
	}
	r := &s.Records[index]
	at := slices.IndexFunc(r.Manual, func(v manualExpense) bool { return v.ID == c.ID })
	if c.ID != "" && at < 0 {
		return errExpense
	}
	if c.Mode == "remove" && at >= 0 {
		r.reopen()
		for key, link := range r.Evidence.Feed {
			if link.Manual == c.ID {
				delete(r.Evidence.Feed, key)
			}
		}
		r.Manual = slices.Delete(r.Manual, at, at+1)
		return nil
	}
	amount, ok := cents(strings.TrimSpace(c.Values["amount"]))
	merchant := strings.TrimSpace(c.Values["merchant"])
	if nonPurchase.MatchString(merchant) {
		return errors.New("payments and statement balances are not purchases. Use Record payment for payment history")
	}
	category := strings.TrimSpace(c.Values["category"])
	date := c.Values["date"]
	_, err := time.Parse(time.DateOnly, date)
	if c.Mode != "" || len(c.Values) != 4 || !ok || amount == 0 || err != nil || merchant == "" || len(merchant) > 80 || len(category) > 80 {
		return errExpense
	}
	if _, present := c.Values["category"]; !present {
		return errExpense
	}
	next := manualExpense{ID: c.ID, Merchant: merchant, Date: date, Cents: amount, Category: category, Corrected: at >= 0}
	if at >= 0 {
		old := r.Manual[at]
		old.Corrected = true
		if old == next {
			return nil
		}
		r.Manual[at] = next
	} else {
		if len(r.Manual) >= 500 {
			return errors.New("this statement is full")
		}
		next.ID = uuid.NewString()
		r.Manual = append(r.Manual, next)
	}
	r.reopen()
	return nil
}
