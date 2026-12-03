// Package ruledraft is the inert part of a workspace rule suggestion a model
// can supply. It contains no workspace, source identity or approval authority.
package ruledraft

const Max = 5

type Draft struct {
	Text   string `json:"text"`
	Reason string `json:"reason"`
	File   string `json:"file,omitempty"`
}
