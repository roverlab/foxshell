package backend

import (
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestLiveResizeShellFollowsPanBeforeRelease(t *testing.T) {
	var ends []float64
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		return LiveResizeShell{
			Side:        "right",
			Width:       372,
			Min:         300,
			Max:         580,
			Gap:         6,
			TestID:      "ai-resizer",
			Label:       "resize",
			OnResizeEnd: func(width float64) { ends = append(ends, width) },
			Children: []core.Node{
				core.View{TestID: "content", Style: core.Style{Width: core.Pct(100), Height: core.Pct(100)}},
			},
		}.Render(cx)
	}, nsgotest.Size(1000, 600))
	width := func() core.Points { return app.Find("id:content").Frame.Size.Width }
	if got := width(); got != 372 {
		t.Fatalf("initial panel width = %v, want 372", got)
	}
	f := app.Touch("id:ai-resizer", core.Point{X: 3, Y: 300})
	f.Move(core.Point{X: -22, Y: 300})
	if got := width(); got != 397 {
		t.Fatalf("panel width while dragging = %v, want 397 before release", got)
	}
	if len(ends) != 0 {
		t.Fatalf("resize end reported before release: %v", ends)
	}
	f.Move(core.Point{X: -62, Y: 300})
	if got := width(); got != 437 {
		t.Fatalf("panel width while dragging further = %v, want 437 before release", got)
	}
	f.Lift()
	if got := width(); got != 437 {
		t.Fatalf("panel width after release = %v, want 437", got)
	}
	if len(ends) != 1 || ends[0] != 437 {
		t.Fatalf("resize end reports = %v, want one report of 437", ends)
	}
}

func TestLiveResizeShellClampsAndRebounds(t *testing.T) {
	var ends []float64
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		return LiveResizeShell{
			Side:        "left",
			Width:       236,
			Min:         200,
			Max:         420,
			Gap:         4,
			TestID:      "sidebar-resizer",
			OnResizeEnd: func(width float64) { ends = append(ends, width) },
			Children: []core.Node{
				core.View{TestID: "content", Style: core.Style{Width: core.Pct(100), Height: core.Pct(100)}},
			},
		}.Render(cx)
	}, nsgotest.Size(1000, 600))
	width := func() core.Points { return app.Find("id:content").Frame.Size.Width }
	f := app.Touch("id:sidebar-resizer", core.Point{X: 2, Y: 300})
	f.Move(core.Point{X: 302, Y: 300})
	if got := width(); got != 420 {
		t.Fatalf("clamped drag width = %v, want 420", got)
	}
	f.Move(core.Point{X: -50, Y: 300})
	if got := width(); got != 200 {
		t.Fatalf("reverse clamped drag width = %v, want 200", got)
	}
	f.Move(core.Point{X: 72, Y: 300})
	if got := width(); got != 306 {
		t.Fatalf("rebounded drag width = %v, want 306 before release", got)
	}
	f.Lift()
	if got := width(); got != 306 {
		t.Fatalf("released width = %v, want 306", got)
	}
	if len(ends) != 1 || ends[0] != 306 {
		t.Fatalf("after drag ends = %v, want one report of 306", ends)
	}
	f2 := app.Touch("id:sidebar-resizer", core.Point{X: 2, Y: 300})
	f2.Move(core.Point{X: 22, Y: 300})
	f2.Lift()
	if len(ends) != 2 || ends[1] != 326 || width() != 326 {
		t.Fatalf("after second drag ends = %v width = %v, want report of 326", ends, width())
	}
}
