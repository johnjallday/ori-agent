// Package workspacemap owns the current user's coordinate-based Workspace Map
// layout: where each workspace and group building sits in world space, where
// that user's camera is pointing, and whether snapping is enabled.
//
// The boundary of this package is deliberate (PRD #292 FR-5, FR-6, FR-104).
// Everything here is presentation geometry for one user. No type in this
// package can express a parent, an order index, a status, a designation, a file,
// or any other workspace semantic field, so a map operation has no vocabulary
// for mutating the workspace record it points at. Hierarchy stays with Tree and
// the workspace store; a workspace's own internal CanvasLayout stays with
// session.CanvasLayout and /api/workspaces/{id}/layout.
//
// World coordinates are viewport-independent logical units (FR-2). They are not
// CSS pixels, not percentages of the current viewport, not grid column numbers,
// and not DOM offsets, so the same saved layout renders identically on Home and
// on /workspaces at any container size.
package workspacemap

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

// SchemaVersion is the layout format this build writes, and the only version it
// reads without deliberate migration or rejection (FR-14).
const SchemaVersion = 1

// Safe world bounds. V1 is an expanding world, not an infinite or procedurally
// generated one (FR-12), so every persisted coordinate must land inside a
// finite, documented range. The range is far larger than any realistic layout —
// it exists to keep arithmetic, rendering, and bounds fitting well behaved
// rather than to constrain how a user arranges their map.
const (
	MinCoordinate = -1_000_000.0
	MaxCoordinate = 1_000_000.0
)

// Zoom clamp (FR-38). Usable between 10% and 200%.
//
// The floor was 50% until #307. Fit All's promise is that it shows everything
// (FR-40), and a layout spread wider than two viewports cannot be shown at
// 50%, so the map now frames — and lets a user zoom — out to 10%. The camera
// that produces has to be storable, or the view a user deliberately left the
// map on is rejected on save and snaps back on reload. 10% is still a floor:
// one stray coordinate must not persist a camera that renders the map as a dot.
const (
	MinZoom     = 0.1
	MaxZoom     = 2.0
	DefaultZoom = 1.0
)

// SnapStep is the one logical snap step, in world units, shared by candidate
// placement math and the visible background grid at 100% zoom (FR-58). The map
// stylesheet draws its grid at the same 38-unit rhythm; changing one without
// the other makes snapped anchors drift off the grid a user can see.
const SnapStep = 38.0

// DefaultSnapToGrid is the snap preference a brand-new layout starts with
// (FR-57).
const DefaultSnapToGrid = true

// District frame geometry (#346 FR-43, FR-44). A group district resolves one
// effective world-space rectangle; only a user-chosen *minimum* rectangle is
// ever stored, and it must be large enough to hold the district header and an
// empty-group presentation.
//
// The minimums mirror one map cell in internal/web/static/js/modules/workspace-map.js
// (CELL_W x CELL_H). They are duplicated rather than derived because the server
// must be able to refuse an impossible rectangle without knowing anything about
// the client's rendering, and a silent drift between the two is caught by the
// browser tests that assert an empty district is exactly one cell.
const (
	MinFrameWidth  = 176.0
	MinFrameHeight = 170.0
)

// Bounded input sizes (FR-100). A patch is a partial update, so these caps are
// generous for real use and still keep a malformed or hostile request from
// turning into unbounded work or an unbounded stored record.
const (
	// MaxOperationsPerPatch caps how many operations one PATCH may carry.
	MaxOperationsPerPatch = 8
	// MaxPositionsPerOperation caps one operation's position map. It must stay
	// large enough for a group translation over a big cluster and for an exact
	// restore of a pre-reset layout.
	MaxPositionsPerOperation = 2000
	// MaxPositionsPerLayout caps how many anchors one user's stored layout may
	// hold in total.
	MaxPositionsPerLayout = 5000
	// MaxGroupPresentationsPerLayout caps how many group districts one user may
	// have customized presentation for (#346 FR-182). A district exists only for
	// a top-level group, so this is far above any realistic hierarchy.
	MaxGroupPresentationsPerLayout = 1000
	// MaxRequestBytes caps the decoded size of one layout request body.
	MaxRequestBytes = 1 << 20
	// MaxNodeIDLength caps an individual node identifier.
	MaxNodeIDLength = 256
)

// ReservedHQSiteID is the client-side identifier for the reserved "Personal HQ
// not created / needs repair" site. It is a rendering placeholder, not a
// workspace, so it gets a stable deterministic anchor on the map but must never
// be persisted as if it were a workspace ID (FR-30).
const ReservedHQSiteID = "__personal_hq_site__"

// AgentNodePrefix marks an anchor that belongs to an agent drawn on a group's
// own map rather than to a workspace. The full identifier is
// "agent:<workspace id>:<agent key>": the owning workspace is what ownership is
// checked against, and the key only has to be stable for the client that
// draws it. Agent anchors live in the same layout as buildings so they share
// its revisions, conflict handling, and Reset layout.
const AgentNodePrefix = "agent:"

// AgentNodeID builds the anchor identifier for one agent of a workspace.
func AgentNodeID(workspaceID, agentKey string) string {
	return AgentNodePrefix + workspaceID + ":" + agentKey
}

// ParseAgentNodeID splits an agent anchor identifier into its owning workspace
// and agent key, and reports whether id is an agent anchor at all. A malformed
// agent identifier (no workspace or no key) reports true with empty parts, so
// callers refuse it instead of treating it as a workspace ID.
func ParseAgentNodeID(id string) (workspaceID, agentKey string, isAgent bool) {
	if !strings.HasPrefix(id, AgentNodePrefix) {
		return "", "", false
	}
	workspaceID, agentKey, ok := strings.Cut(strings.TrimPrefix(id, AgentNodePrefix), ":")
	if !ok || strings.TrimSpace(workspaceID) == "" || strings.TrimSpace(agentKey) == "" {
		return "", "", true
	}
	return workspaceID, agentKey, true
}

// Errors returned for input this package refuses to persist. Callers map these
// to bounded 4xx responses rather than letting malformed geometry reach the
// stored record (FR-100).
var (
	// ErrInvalidPatch marks a structurally invalid patch: no operations, an
	// unknown operation kind, or fields that do not belong to the stated kind.
	ErrInvalidPatch = errors.New("invalid workspace map patch")
	// ErrStaleLayout protects placement plans computed from free space.
	ErrStaleLayout = errors.New("workspace map layout changed")
	// ErrPatchTooLarge marks a patch that exceeds a documented bound.
	ErrPatchTooLarge = errors.New("workspace map patch exceeds size limit")
	// ErrInvalidCoordinate marks a non-finite or out-of-safe-range coordinate.
	ErrInvalidCoordinate = errors.New("invalid workspace map coordinate")
	// ErrInvalidZoom marks a non-finite or out-of-range zoom level.
	ErrInvalidZoom = errors.New("invalid workspace map zoom")
	// ErrInvalidNodeID marks an empty, oversized, or reserved node identifier.
	ErrInvalidNodeID = errors.New("invalid workspace map node id")
	// ErrUnsupportedSchemaVersion marks a stored record written by a layout
	// format this build does not read.
	ErrUnsupportedSchemaVersion = errors.New("unsupported workspace map schema version")
	// ErrInvalidFrame marks a district rectangle that is missing, non-finite,
	// non-positive, below the documented minimum, or outside the safe world.
	ErrInvalidFrame = errors.New("invalid workspace map group frame")
	// ErrUnsupportedPreset marks an accent or theme identifier that is not in
	// this build's curated catalog. Presets are app-defined identifiers, never
	// caller-supplied CSS (#346 FR-125, FR-194).
	ErrUnsupportedPreset = errors.New("unsupported workspace map district preset")
)

// Point is one node's anchor in world space (FR-3). A workspace or group is
// anchored by its immutable ID, never by its name, its position in a list, or
// its place in the hierarchy.
type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// IsFinite reports whether both components are real numbers.
func (p Point) IsFinite() bool {
	return isFinite(p.X) && isFinite(p.Y)
}

// InSafeRange reports whether the point is finite and inside the documented
// world bounds (FR-12).
func (p Point) InSafeRange() bool {
	return p.IsFinite() &&
		p.X >= MinCoordinate && p.X <= MaxCoordinate &&
		p.Y >= MinCoordinate && p.Y <= MaxCoordinate
}

// Translate returns the point moved by a world-space delta. Group cluster
// movement applies one identical delta to every member so relative spacing is
// preserved exactly (FR-86).
func (p Point) Translate(delta Point) Point {
	return Point{X: p.X + delta.X, Y: p.Y + delta.Y}
}

// Viewport is the camera: a world-space center plus a zoom level (FR-43).
// Storing a world center rather than a scroll offset is what lets one saved
// camera survive different container sizes, Home versus /workspaces, and a
// window resize without moving any building.
type Viewport struct {
	CenterX float64 `json:"center_x"`
	CenterY float64 `json:"center_y"`
	Zoom    float64 `json:"zoom"`
}

// DefaultViewport is the camera used when no valid viewport is stored (FR-45).
// Surfaces normally replace it with a Fit All result once content is measured.
func DefaultViewport() Viewport {
	return Viewport{CenterX: 0, CenterY: 0, Zoom: DefaultZoom}
}

// IsValid reports whether the viewport is finite, inside the world bounds, and
// within the persisted zoom range.
func (v Viewport) IsValid() bool {
	return isFinite(v.CenterX) && isFinite(v.CenterY) && isFinite(v.Zoom) &&
		v.CenterX >= MinCoordinate && v.CenterX <= MaxCoordinate &&
		v.CenterY >= MinCoordinate && v.CenterY <= MaxCoordinate &&
		v.Zoom >= MinZoom && v.Zoom <= MaxZoom
}

// Bounds is an axis-aligned world-space rectangle. It describes content extent
// and safe limits; it is presentation geometry only and never rewrites a node
// coordinate (FR-10, FR-84).
type Bounds struct {
	MinX float64 `json:"min_x"`
	MinY float64 `json:"min_y"`
	MaxX float64 `json:"max_x"`
	MaxY float64 `json:"max_y"`
}

// SafeBounds is the documented world rectangle every persisted coordinate must
// fall inside.
func SafeBounds() Bounds {
	return Bounds{MinX: MinCoordinate, MinY: MinCoordinate, MaxX: MaxCoordinate, MaxY: MaxCoordinate}
}

// Contains reports whether the point lies inside the rectangle, edges included.
func (b Bounds) Contains(p Point) bool {
	return p.IsFinite() && p.X >= b.MinX && p.X <= b.MaxX && p.Y >= b.MinY && p.Y <= b.MaxY
}

// Layout is one user's whole map state: node anchors, camera, snap preference,
// the format version it was written in, and the server-issued revision that
// orders concurrent updates (FR-15).
//
// Revision is issued by the store on every accepted write. A client echoes the
// revision it received so a stale tab can be recognised, and every accepted
// write returns the revision it produced (FR-102).
type Layout struct {
	SchemaVersion int              `json:"schema_version"`
	Revision      int64            `json:"revision"`
	Positions     map[string]Point `json:"positions"`
	// Groups carries per-group district presentation, keyed by immutable group
	// ID (#346 FR-173). A group absent from this map renders with
	// DefaultGroupPresentation, so an existing schema-version-1 layout — which
	// has no group rows at all — upgrades to compact automatic districts with no
	// migration of its positions, viewport, snap preference, or revision
	// (FR-175).
	Groups     map[string]GroupPresentation `json:"groups"`
	Viewport   *Viewport                    `json:"viewport,omitempty"`
	SnapToGrid bool                         `json:"snap_to_grid"`
	UpdatedAt  time.Time                    `json:"updated_at,omitzero"`
}

// NewLayout returns the layout a user starts with before they have moved
// anything: no saved anchors, no saved districts, no saved camera, snapping
// enabled (FR-57).
func NewLayout() Layout {
	return Layout{
		SchemaVersion: SchemaVersion,
		Revision:      0,
		Positions:     map[string]Point{},
		Groups:        map[string]GroupPresentation{},
		SnapToGrid:    DefaultSnapToGrid,
	}
}

// IsSupportedSchemaVersion reports whether this build reads a stored layout of
// the given version. Version 0 is treated as unwritten rather than corrupt, so
// a record that predates versioning reads as a fresh layout (FR-14).
func IsSupportedSchemaVersion(version int) bool {
	return version == 0 || version == SchemaVersion
}

// OpKind names one explicit partial operation. Every write to a layout is one
// of these; there is no "replace the whole layout" verb, because a stale tab
// sending its full snapshot is exactly how unrelated coordinates get erased
// (FR-96, FR-101).
type OpKind string

const (
	// OpSetPositions merges the given anchors into the stored layout, leaving
	// every other anchor untouched. This is what a single drop sends.
	OpSetPositions OpKind = "set_positions"
	// OpSetViewport stores the latest settled camera. Camera saves are
	// debounced and best-effort: failing one must never disturb committed
	// building positions (FR-44, FR-108).
	OpSetViewport OpKind = "set_viewport"
	// OpSetPreferences stores map preferences — in V1, the snap toggle (FR-57).
	OpSetPreferences OpKind = "set_preferences"
	// OpTranslateGroup moves a group's whole visual cluster by one world-space
	// delta. The client sends only the group and the delta; the server resolves
	// the group's current descendants from the workspace store and commits the
	// whole cluster in one transaction or none of it (FR-86, FR-87).
	OpTranslateGroup OpKind = "translate_group"
	// OpReset clears every custom node anchor so deterministic fallback
	// placement takes over. It preserves the snap preference and touches no
	// workspace record (FR-110, FR-111).
	OpReset OpKind = "reset"
	// OpRestorePositions replaces the entire anchor set with an exact snapshot,
	// atomically. This is how the in-session Undo after a reset puts the
	// pre-reset layout back as one unit, without a permanent history table
	// (FR-112). Unlike OpSetPositions it does not merge: anchors absent from
	// the snapshot are removed.
	//
	// It restores anchors ONLY. Since #346 a layout also has district geometry,
	// and an Undo that put the buildings back while leaving every district
	// automatic and expanded would not be the layout the user had. Use
	// OpRestoreGeometry for that; this kind stays for callers that genuinely
	// mean "anchors, nothing else".
	OpRestorePositions OpKind = "restore_positions"
	// OpRestoreGeometry replaces the whole layout GEOMETRY with an exact
	// snapshot, atomically: node anchors, custom frames, sizing modes, and
	// collapsed states together (#346 FR-187).
	//
	// Appearance is deliberately absent. Reset never cleared an accent or a
	// theme, so an Undo of it has nothing to put back, and carrying appearance
	// in the snapshot would let a stale Undo silently revert a colour the user
	// chose after the reset (FR-186).
	OpRestoreGeometry OpKind = "restore_geometry"

	// --- group district presentation (#346 FR-173, FR-178) ---
	//
	// Each of these targets exactly one group and changes exactly one facet of
	// its presentation. They are separate verbs rather than one "save the
	// district" call for the same reason the position ops are partial: a tab
	// that resized a district must not also re-assert a collapse state or an
	// accent it read ten minutes ago.

	// OpSetGroupFrame stores a user-chosen minimum rectangle and switches the
	// district to custom sizing (FR-42).
	OpSetGroupFrame OpKind = "set_group_frame"
	// OpFitGroupToContents returns a district to automatic sizing and discards
	// its stored minimum rectangle. It changes nothing else — not a member
	// coordinate, not the camera, not the collapse state, not the appearance
	// (FR-40, FR-41).
	OpFitGroupToContents OpKind = "fit_group_to_contents"
	// OpSetGroupCollapsed stores whether the district renders as a compact
	// summary. The expanded frame is preserved while collapsed (FR-114).
	OpSetGroupCollapsed OpKind = "set_group_collapsed"
	// OpSetGroupAppearance stores a curated accent and/or district theme.
	OpSetGroupAppearance OpKind = "set_group_appearance"
	// OpResetGroupAppearance restores the default accent and theme without
	// touching geometry, sizing mode, collapse state, members, or coordinates
	// (FR-137).
	OpResetGroupAppearance OpKind = "reset_group_appearance"
)

// groupPresentationKinds is the set of operations that address one group's
// district presentation. They share validation and, in the store, share the
// single per-group row they write.
func (k OpKind) isGroupPresentation() bool {
	switch k {
	case OpSetGroupFrame, OpFitGroupToContents, OpSetGroupCollapsed,
		OpSetGroupAppearance, OpResetGroupAppearance:
		return true
	default:
		return false
	}
}

// Operation is one explicit partial change. The Kind field selects which of the
// remaining fields carry meaning; Validate rejects a payload that sets fields
// belonging to another kind, so an ambiguous request fails loudly instead of
// silently doing part of what it looked like it asked for.
type Operation struct {
	Kind OpKind `json:"op"`

	// Positions carries anchors for OpSetPositions and OpRestorePositions.
	Positions map[string]Point `json:"positions,omitempty"`
	// Viewport carries the camera for OpSetViewport.
	Viewport *Viewport `json:"viewport,omitempty"`
	// SnapToGrid carries the snap preference for OpSetPreferences. It is a
	// pointer so "not mentioned" stays distinguishable from "set to false".
	SnapToGrid *bool `json:"snap_to_grid,omitempty"`
	// GroupID names the group OpTranslateGroup moves, or whose district
	// presentation a group operation changes.
	GroupID string `json:"group_id,omitempty"`
	// Delta is the world-space offset OpTranslateGroup applies to the group
	// anchor and to every visible descendant anchor.
	Delta *Point `json:"delta,omitempty"`
	// Frame carries the user-chosen minimum rectangle for OpSetGroupFrame.
	Frame *Frame `json:"frame,omitempty"`
	// Collapsed carries the target state for OpSetGroupCollapsed. It is a
	// pointer so "not mentioned" stays distinguishable from "set to false".
	Collapsed *bool `json:"collapsed,omitempty"`
	// Accent and Theme carry curated preset identifiers for
	// OpSetGroupAppearance. At least one must be present; an empty string means
	// "leave this one alone" rather than "clear it".
	Accent string `json:"accent,omitempty"`
	Theme  string `json:"theme,omitempty"`
	// Groups carries the district geometry snapshot for OpRestoreGeometry,
	// keyed by group ID. Districts absent from it are reset, exactly as anchors
	// absent from Positions are removed.
	Groups map[string]GroupGeometry `json:"groups,omitempty"`
}

// SetPositions builds a merge operation for one or more dropped nodes.
func SetPositions(positions map[string]Point) Operation {
	return Operation{Kind: OpSetPositions, Positions: positions}
}

// SetViewport builds a camera-save operation.
func SetViewport(viewport Viewport) Operation {
	return Operation{Kind: OpSetViewport, Viewport: &viewport}
}

// SetSnapToGrid builds a snap-preference operation.
func SetSnapToGrid(enabled bool) Operation {
	return Operation{Kind: OpSetPreferences, SnapToGrid: &enabled}
}

// TranslateGroup builds a cluster-move operation for one group.
func TranslateGroup(groupID string, delta Point) Operation {
	return Operation{Kind: OpTranslateGroup, GroupID: groupID, Delta: &delta}
}

// Reset builds the operation that clears every custom node anchor.
func Reset() Operation {
	return Operation{Kind: OpReset}
}

// RestorePositions builds the atomic exact-restore operation used by Undo.
func RestorePositions(positions map[string]Point) Operation {
	return Operation{Kind: OpRestorePositions, Positions: positions}
}

// RestoreGeometry builds the atomic exact-restore operation used by Undo after
// a reset: anchors and district geometry together, appearance untouched.
func RestoreGeometry(positions map[string]Point, groups map[string]GroupGeometry) Operation {
	if groups == nil {
		groups = map[string]GroupGeometry{}
	}
	return Operation{Kind: OpRestoreGeometry, Positions: positions, Groups: groups}
}

// SetGroupFrame builds the operation a committed manual resize sends.
func SetGroupFrame(groupID string, frame Frame) Operation {
	return Operation{Kind: OpSetGroupFrame, GroupID: groupID, Frame: &frame}
}

// FitGroupToContents builds the Fit to contents operation.
func FitGroupToContents(groupID string) Operation {
	return Operation{Kind: OpFitGroupToContents, GroupID: groupID}
}

// SetGroupCollapsed builds the collapse/expand operation.
func SetGroupCollapsed(groupID string, collapsed bool) Operation {
	return Operation{Kind: OpSetGroupCollapsed, GroupID: groupID, Collapsed: &collapsed}
}

// SetGroupAppearance builds an accent and/or theme operation. An empty string
// leaves that facet unchanged.
func SetGroupAppearance(groupID, accent, theme string) Operation {
	return Operation{Kind: OpSetGroupAppearance, GroupID: groupID, Accent: accent, Theme: theme}
}

// ResetGroupAppearance builds the Use default appearance operation.
func ResetGroupAppearance(groupID string) Operation {
	return Operation{Kind: OpResetGroupAppearance, GroupID: groupID}
}

// Patch is one bounded partial update. Operations apply in order within a
// single transaction and produce a single new revision (FR-97).
type Patch struct {
	IfRevision *int64      `json:"if_revision,omitempty"`
	Operations []Operation `json:"operations"`
}

// Result is what an accepted write returns: the committed canonical values and
// the revision they produced, so the client reconciles against what the server
// actually stored rather than against what it hoped it stored (FR-102).
//
// Positions holds only the anchors this write committed, not the whole layout.
// After OpReset it is empty; after OpRestorePositions it is the restored set.
//
// Groups likewise holds only the districts this write touched, each as the
// canonical record now stored — including the facets the operation did not
// mention, so the client reconciles one whole district rather than merging a
// fragment into a state it may already have wrong (FR-190).
type Result struct {
	SchemaVersion int                          `json:"schema_version"`
	Revision      int64                        `json:"revision"`
	Positions     map[string]Point             `json:"positions"`
	Groups        map[string]GroupPresentation `json:"groups,omitempty"`
	Viewport      *Viewport                    `json:"viewport,omitempty"`
	SnapToGrid    bool                         `json:"snap_to_grid"`
}

// NormalizePatch validates a decoded patch and returns a normalized copy safe to
// persist. It never clamps a caller's numbers into range: an out-of-range
// coordinate is a bounded client error, because silently relocating a building
// the user did not move is worse than refusing the write (FR-100).
//
// Normalization is limited to rounding away float noise and trimming node IDs.
func NormalizePatch(patch Patch) (Patch, error) {
	if len(patch.Operations) == 0 {
		return Patch{}, fmt.Errorf("%w: no operations", ErrInvalidPatch)
	}
	if len(patch.Operations) > MaxOperationsPerPatch {
		return Patch{}, fmt.Errorf("%w: %d operations exceeds %d", ErrPatchTooLarge, len(patch.Operations), MaxOperationsPerPatch)
	}
	normalized := Patch{IfRevision: patch.IfRevision, Operations: make([]Operation, 0, len(patch.Operations))}
	for i, op := range patch.Operations {
		normalizedOp, err := NormalizeOperation(op)
		if err != nil {
			return Patch{}, fmt.Errorf("operation %d: %w", i, err)
		}
		normalized.Operations = append(normalized.Operations, normalizedOp)
	}
	return normalized, nil
}

// NormalizeOperation validates one operation and returns a normalized copy.
func NormalizeOperation(op Operation) (Operation, error) {
	switch op.Kind {
	case OpSetPositions, OpRestorePositions:
		if err := allowFields(op, "positions"); err != nil {
			return Operation{}, err
		}
		positions, err := normalizePositions(op.Positions)
		if err != nil {
			return Operation{}, err
		}
		// A merge with nothing to merge is a caller mistake; an exact restore
		// of an empty set is meaningful (it clears the layout).
		if op.Kind == OpSetPositions && len(positions) == 0 {
			return Operation{}, fmt.Errorf("%w: %s requires at least one position", ErrInvalidPatch, op.Kind)
		}
		return Operation{Kind: op.Kind, Positions: positions}, nil

	case OpSetViewport:
		if err := allowFields(op, "viewport"); err != nil {
			return Operation{}, err
		}
		if op.Viewport == nil {
			return Operation{}, fmt.Errorf("%w: %s requires viewport", ErrInvalidPatch, op.Kind)
		}
		viewport, err := normalizeViewport(*op.Viewport)
		if err != nil {
			return Operation{}, err
		}
		return Operation{Kind: op.Kind, Viewport: &viewport}, nil

	case OpSetPreferences:
		if err := allowFields(op, "snap_to_grid"); err != nil {
			return Operation{}, err
		}
		if op.SnapToGrid == nil {
			return Operation{}, fmt.Errorf("%w: %s requires a preference", ErrInvalidPatch, op.Kind)
		}
		snap := *op.SnapToGrid
		return Operation{Kind: op.Kind, SnapToGrid: &snap}, nil

	case OpTranslateGroup:
		if err := allowFields(op, "group_id", "delta"); err != nil {
			return Operation{}, err
		}
		groupID, err := NormalizeNodeID(op.GroupID)
		if err != nil {
			return Operation{}, err
		}
		if op.Delta == nil {
			return Operation{}, fmt.Errorf("%w: %s requires delta", ErrInvalidPatch, op.Kind)
		}
		delta := *op.Delta
		if !delta.IsFinite() {
			return Operation{}, fmt.Errorf("%w: delta is not finite", ErrInvalidCoordinate)
		}
		// The delta itself only has to be a sane distance; the resulting
		// coordinates are validated against the safe world after translation,
		// where the store knows each descendant's current anchor.
		if math.Abs(delta.X) > worldSpan || math.Abs(delta.Y) > worldSpan {
			return Operation{}, fmt.Errorf("%w: delta out of safe range", ErrInvalidCoordinate)
		}
		delta = roundPoint(delta)
		return Operation{Kind: op.Kind, GroupID: groupID, Delta: &delta}, nil

	case OpReset:
		if err := allowFields(op); err != nil {
			return Operation{}, err
		}
		return Operation{Kind: OpReset}, nil

	case OpRestoreGeometry:
		if err := allowFields(op, "positions", "groups"); err != nil {
			return Operation{}, err
		}
		positions, err := normalizePositions(op.Positions)
		if err != nil {
			return Operation{}, err
		}
		if len(op.Groups) > MaxGroupPresentationsPerLayout {
			return Operation{}, fmt.Errorf("%w: %d districts exceeds %d",
				ErrPatchTooLarge, len(op.Groups), MaxGroupPresentationsPerLayout)
		}
		groups := make(map[string]GroupGeometry, len(op.Groups))
		for rawID, geometry := range op.Groups {
			groupID, err := NormalizeNodeID(rawID)
			if err != nil {
				return Operation{}, err
			}
			if _, duplicate := groups[groupID]; duplicate {
				return Operation{}, fmt.Errorf("%w: duplicate group id %q", ErrInvalidPatch, groupID)
			}
			clean, err := NormalizeGroupGeometry(geometry)
			if err != nil {
				return Operation{}, fmt.Errorf("group %q: %w", groupID, err)
			}
			groups[groupID] = clean
		}
		// An empty restore is meaningful — it is the state a reset produces —
		// so unlike OpSetPositions there is no "requires at least one" rule.
		return Operation{Kind: op.Kind, Positions: positions, Groups: groups}, nil

	case OpSetGroupFrame:
		if err := allowFields(op, "group_id", "frame"); err != nil {
			return Operation{}, err
		}
		groupID, err := NormalizeNodeID(op.GroupID)
		if err != nil {
			return Operation{}, err
		}
		if op.Frame == nil {
			return Operation{}, fmt.Errorf("%w: %s requires frame", ErrInvalidPatch, op.Kind)
		}
		frame, err := NormalizeFrame(*op.Frame)
		if err != nil {
			return Operation{}, err
		}
		return Operation{Kind: op.Kind, GroupID: groupID, Frame: &frame}, nil

	case OpFitGroupToContents, OpResetGroupAppearance:
		if err := allowFields(op, "group_id"); err != nil {
			return Operation{}, err
		}
		groupID, err := NormalizeNodeID(op.GroupID)
		if err != nil {
			return Operation{}, err
		}
		return Operation{Kind: op.Kind, GroupID: groupID}, nil

	case OpSetGroupCollapsed:
		if err := allowFields(op, "group_id", "collapsed"); err != nil {
			return Operation{}, err
		}
		groupID, err := NormalizeNodeID(op.GroupID)
		if err != nil {
			return Operation{}, err
		}
		if op.Collapsed == nil {
			return Operation{}, fmt.Errorf("%w: %s requires collapsed", ErrInvalidPatch, op.Kind)
		}
		collapsed := *op.Collapsed
		return Operation{Kind: op.Kind, GroupID: groupID, Collapsed: &collapsed}, nil

	case OpSetGroupAppearance:
		if err := allowFields(op, "group_id", "accent", "theme"); err != nil {
			return Operation{}, err
		}
		groupID, err := NormalizeNodeID(op.GroupID)
		if err != nil {
			return Operation{}, err
		}
		normalized := Operation{Kind: op.Kind, GroupID: groupID}
		if strings.TrimSpace(op.Accent) != "" {
			accent, err := NormalizeAccent(op.Accent)
			if err != nil {
				return Operation{}, err
			}
			normalized.Accent = accent
		}
		if strings.TrimSpace(op.Theme) != "" {
			theme, err := NormalizeTheme(op.Theme)
			if err != nil {
				return Operation{}, err
			}
			normalized.Theme = theme
		}
		// "Change nothing" is a caller mistake, not a no-op to store: it would
		// still consume a revision and tell the client something was committed.
		if normalized.Accent == "" && normalized.Theme == "" {
			return Operation{}, fmt.Errorf("%w: %s requires accent or theme", ErrInvalidPatch, op.Kind)
		}
		return normalized, nil

	default:
		return Operation{}, fmt.Errorf("%w: unknown operation %q", ErrInvalidPatch, op.Kind)
	}
}

// NormalizeNodeID validates and trims a workspace or group identifier. It
// refuses the reserved Personal HQ site, which is a rendering placeholder with a
// deterministic anchor rather than a persistable workspace (FR-30).
func NormalizeNodeID(id string) (string, error) {
	trimmed := strings.TrimSpace(id)
	if trimmed == "" {
		return "", fmt.Errorf("%w: empty", ErrInvalidNodeID)
	}
	if len(trimmed) > MaxNodeIDLength {
		return "", fmt.Errorf("%w: longer than %d characters", ErrInvalidNodeID, MaxNodeIDLength)
	}
	if trimmed == ReservedHQSiteID {
		return "", fmt.Errorf("%w: %q is a reserved map site, not a workspace", ErrInvalidNodeID, trimmed)
	}
	if strings.ContainsFunc(trimmed, isControlRune) {
		return "", fmt.Errorf("%w: contains control characters", ErrInvalidNodeID)
	}
	return trimmed, nil
}

// NormalizePoint validates a single anchor and returns it rounded for storage.
func NormalizePoint(p Point) (Point, error) {
	if !p.IsFinite() {
		return Point{}, fmt.Errorf("%w: not finite", ErrInvalidCoordinate)
	}
	rounded := roundPoint(p)
	if !rounded.InSafeRange() {
		return Point{}, fmt.Errorf("%w: (%g, %g) outside [%g, %g]", ErrInvalidCoordinate, p.X, p.Y, MinCoordinate, MaxCoordinate)
	}
	return rounded, nil
}

// SanitizePoint is the tolerant read-side counterpart of NormalizePoint. It
// reports whether a stored anchor is usable instead of returning an error, so a
// single corrupt row degrades to fallback placement for that one node while
// every valid sibling stays exactly where the user put it (FR-22).
func SanitizePoint(p Point) (Point, bool) {
	sanitized, err := NormalizePoint(p)
	if err != nil {
		return Point{}, false
	}
	return sanitized, true
}

// SanitizeViewport is the tolerant read-side counterpart for the camera. An
// unusable stored camera drops to the default/Fit All view rather than making
// valid buildings unreachable (FR-45).
func SanitizeViewport(v Viewport) (Viewport, bool) {
	sanitized, err := normalizeViewport(v)
	if err != nil {
		return Viewport{}, false
	}
	return sanitized, true
}

func normalizePositions(positions map[string]Point) (map[string]Point, error) {
	if len(positions) > MaxPositionsPerOperation {
		return nil, fmt.Errorf("%w: %d positions exceeds %d", ErrPatchTooLarge, len(positions), MaxPositionsPerOperation)
	}
	normalized := make(map[string]Point, len(positions))
	for rawID, point := range positions {
		id, err := NormalizeNodeID(rawID)
		if err != nil {
			return nil, err
		}
		if _, duplicate := normalized[id]; duplicate {
			return nil, fmt.Errorf("%w: duplicate node id %q", ErrInvalidPatch, id)
		}
		normalizedPoint, err := NormalizePoint(point)
		if err != nil {
			return nil, fmt.Errorf("node %q: %w", id, err)
		}
		normalized[id] = normalizedPoint
	}
	return normalized, nil
}

func normalizeViewport(v Viewport) (Viewport, error) {
	if !isFinite(v.CenterX) || !isFinite(v.CenterY) {
		return Viewport{}, fmt.Errorf("%w: viewport center is not finite", ErrInvalidCoordinate)
	}
	if !isFinite(v.Zoom) {
		return Viewport{}, fmt.Errorf("%w: not finite", ErrInvalidZoom)
	}
	center, err := NormalizePoint(Point{X: v.CenterX, Y: v.CenterY})
	if err != nil {
		return Viewport{}, err
	}
	if v.Zoom < MinZoom || v.Zoom > MaxZoom {
		return Viewport{}, fmt.Errorf("%w: %g outside [%g, %g]", ErrInvalidZoom, v.Zoom, MinZoom, MaxZoom)
	}
	return Viewport{CenterX: center.X, CenterY: center.Y, Zoom: roundZoom(v.Zoom)}, nil
}

// presentFields reports which optional fields an operation actually carries.
// Every optional field on Operation is listed here exactly once, so a field
// added to the struct without being claimed by some kind is refused by default
// rather than silently accepted everywhere (FR-180).
func presentFields(op Operation) map[string]bool {
	return map[string]bool{
		"positions":    len(op.Positions) > 0,
		"viewport":     op.Viewport != nil,
		"snap_to_grid": op.SnapToGrid != nil,
		"group_id":     strings.TrimSpace(op.GroupID) != "",
		"delta":        op.Delta != nil,
		"frame":        op.Frame != nil,
		"collapsed":    op.Collapsed != nil,
		"accent":       strings.TrimSpace(op.Accent) != "",
		"theme":        strings.TrimSpace(op.Theme) != "",
		"groups":       op.Groups != nil,
	}
}

// allowFields fails an operation that carries a field belonging to a different
// operation kind. An ambiguous payload is refused whole rather than applied in
// part, so a caller never gets half of what its JSON appeared to ask for.
func allowFields(op Operation, allowed ...string) error {
	permitted := make(map[string]bool, len(allowed))
	for _, name := range allowed {
		permitted[name] = true
	}
	present := presentFields(op)
	names := make([]string, 0, len(present))
	for name := range present {
		names = append(names, name)
	}
	// Sorted so the same malformed payload always names the same field first.
	sort.Strings(names)
	for _, name := range names {
		if present[name] && !permitted[name] {
			return fmt.Errorf("%w: %s does not accept %s", ErrInvalidPatch, op.Kind, name)
		}
	}
	return nil
}

// worldSpan is the widest single move the safe world can express, used to reject
// an absurd group delta before any descendant lookup happens.
const worldSpan = MaxCoordinate - MinCoordinate

// coordinateScale rounds stored coordinates to three decimals. Free placement
// needs sub-unit precision; it does not need float noise from repeated
// screen-to-world conversions accumulating in the database.
const coordinateScale = 1000.0

// zoomScale rounds stored zoom to four decimals.
const zoomScale = 10000.0

func roundPoint(p Point) Point {
	return Point{X: roundTo(p.X, coordinateScale), Y: roundTo(p.Y, coordinateScale)}
}

func roundZoom(zoom float64) float64 {
	return roundTo(zoom, zoomScale)
}

// roundTo rounds to the given scale and normalizes negative zero, so an anchor
// dragged just left of the origin stores as 0 rather than -0.
func roundTo(value, scale float64) float64 {
	rounded := math.Round(value*scale) / scale
	if rounded == 0 {
		return 0
	}
	return rounded
}

func isFinite(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0)
}

func isControlRune(r rune) bool {
	return r < 0x20 || r == 0x7f
}
