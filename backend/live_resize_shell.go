package backend

import (
	"math"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
	"github.com/nsgo-dev/nsgo/core"
)

// LiveResizeShell wraps one resizable side (the left sidebar or the right AI
// panel) in TSX. The pan drag is handled in Go: every native GestureChanged
// move updates a Go width signal that only restyles the shell and its panel,
// exactly like the tab drag keeps its motion native until the drop. TSX is
// only notified once at the end to persist the width.
type LiveResizeShell struct {
	// Width is the starting/controlled width of the wrapped panel in points.
	Width float64
	Min   float64
	Max   float64
	// Side places the wrapped panel on the left (sidebar) or right (AI panel).
	Side string
	// Gap is the splitter band's width; zero uses 6pt.
	Gap float64
	// TestID and Label name the splitter for tests and assistive technology.
	TestID string
	Label  string
	// Colors for the gutter and the hairline (hex strings, optional).
	GapColor    string
	HoverColor  string
	ActiveColor string
	// OnResizeEnd receives the final width once the drag finishes.
	OnResizeEnd func(float64)
	// FullWidth makes the shell fill the remaining row without a resize handle.
	FullWidth bool
	Children    []core.Node
}

func resizeShellColor(s string) core.Color {
	if s == "" {
		return 0
	}
	c, err := core.ParseColor(s)
	if err != nil {
		return 0
	}
	return c
}

// Render implements core.Node.
func (r LiveResizeShell) Render(cx *core.Scope) core.Node {
	gap := core.Points(r.Gap)
	if gap <= 0 {
		gap = 6
	}
	minW, maxW := r.Min, r.Max
	if maxW <= 0 || maxW < minW {
		maxW = math.MaxFloat32
	}
	startWidth := core.Points(r.Width)
	if startWidth < core.Points(minW) {
		startWidth = core.Points(minW)
	}
	if startWidth > core.Points(maxW) {
		startWidth = core.Points(maxW)
	}
	width := core.NewSignal(cx, core.Points(math.Round(float64(startWidth))))
	dragging := core.NewSignal(cx, false)
	hover := core.NewSignal(cx, false)
	start := width.GetUntracked()

	gapColor := resizeShellColor(r.GapColor)
	hoverColor := resizeShellColor(r.HoverColor)
	activeColor := resizeShellColor(r.ActiveColor)
	side := r.Side
	if side != "right" {
		side = "left"
	}
	target := func(translation core.Points) core.Points {
		d := float64(translation)
		if side == "right" {
			d = -d
		}
		w := math.Round(float64(start) + d)
		if w < minW {
			w = minW
		}
		if w > maxW {
			w = maxW
		}
		return core.Points(w)
	}
	onPan := func(e core.PanEvent) {
		switch e.Phase {
		case core.GestureBegan:
			start = width.GetUntracked()
			dragging.Set(true)
		case core.GestureEnded:
			next := target(e.Translation.X)
			width.Set(next)
			dragging.Set(false)
			if r.OnResizeEnd != nil {
				r.OnResizeEnd(float64(next))
			}
		case core.GestureCancelled:
			width.Set(start)
			dragging.Set(false)
		case core.GestureChanged:
			width.Set(target(e.Translation.X))
		}
	}

	panelStyle := func() core.Style {
		if r.FullWidth {
			return core.Style{
				FlexGrow: 1,
				MinWidth: core.Pt(0),
				Height:   core.Pct(100),
				Overflow: core.Hidden,
			}
		}
		return core.Style{
			Width:      core.Pt(width.Get()),
			Height:     core.Pct(100),
			FlexShrink: core.NoShrink,
			Overflow:   core.Hidden,
		}
	}
	hairlineStyle := func() core.Style {
		color := core.Color(0)
		if dragging.Get() {
			color = activeColor
		} else if hover.Get() {
			color = hoverColor
		}
		return core.Style{
			Width:        core.Pt(2),
			Height:       core.Pct(100),
			CornerRadius: 1,
			Background:   color,
		}
	}
	panel := core.View{
		StyleFunc: panelStyle,
		Children:  r.Children,
	}
	hairline := core.View{StyleFunc: hairlineStyle}
	handle := core.View{
		TestID:          r.TestID,
		Role:            core.RoleAdjustable,
		Label:           r.Label,
		PanActivation:   core.PanActivation{ActiveOffsetX: 2},
		OnPan:           onPan,
		OnMouseEnter:    func(core.MouseEvent) { hover.Set(true) },
		OnMouseLeave:    func(core.MouseEvent) { hover.Set(false) },
		StyleFunc: func() core.Style {
			if r.FullWidth {
				return core.Style{Width: core.Pt(0), Height: core.Pct(100), Overflow: core.Hidden}
			}
			return core.Style{
				Width:          core.Pt(gap),
				Height:         core.Pct(100),
				FlexShrink:     core.NoShrink,
				AlignItems:     core.AlignCenter,
				JustifyContent: core.JustifyCenter,
				Cursor:         core.CursorColResize,
			}
		},
		Children: []core.Node{hairline},
	}
	children := []core.Node{panel, handle}
	if side == "right" {
		children = []core.Node{handle, panel}
	}
	return core.View{
		StyleFunc: func() core.Style {
			if r.FullWidth {
				return core.Style{
					FlexGrow:   1,
					MinWidth:   core.Pt(0),
					Height:     core.Pct(100),
					Direction:  core.Row,
					Background: gapColor,
				}
			}
			return core.Style{
				Width:         core.Pt(width.Get() + core.Points(gap)),
				Height:        core.Pct(100),
				FlexShrink:    core.NoShrink,
				Direction:     core.Row,
				Background:    gapColor,
			}
		},
		Children: children,
	}
}

func init() {
	tsx.Register("xshell", map[string]core.Node{
		"LiveResizeShell": LiveResizeShell{},
	})
}
