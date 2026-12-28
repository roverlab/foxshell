package backend

import (
	"testing"

	bterm "github.com/nsgo-dev/nsgo/base/terminal"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestTerminalMenuItemLeadingIcons(t *testing.T) {
	leading := map[bterm.Action]core.Node{}
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		for _, action := range []bterm.Action{
			bterm.CopyToClipboard,
			bterm.PasteFromClipboard,
			bterm.SelectAll,
			bterm.ClearScreen,
		} {
			leading[action] = terminalMenuItemLeading(cx, action)
		}
		return core.View{
			Style: core.Style{Width: core.Pct(100), Height: core.Pct(100)},
			Children: []core.Node{
				core.View{
					TestID:   "copy-icon",
					Style:    core.Style{Width: core.Pt(14), Height: core.Pt(14)},
					Children: []core.Node{leading[bterm.CopyToClipboard]},
				},
				core.View{
					TestID:   "paste-icon",
					Style:    core.Style{Width: core.Pt(14), Height: core.Pt(14)},
					Children: []core.Node{leading[bterm.PasteFromClipboard]},
				},
			},
		}
	}, nsgotest.Size(100, 100))

	for _, id := range []string{"copy-icon", "paste-icon"} {
		wrapper := app.Find("id:" + id)
		if len(wrapper.Children) != 1 {
			t.Fatalf("%s children = %+v, want one icon", id, wrapper.Children)
		}
		icon := wrapper.Children[0]
		if icon.Kind != nsgotest.KindCanvas || icon.Frame.Size != (core.Size{Width: 14, Height: 14}) {
			t.Fatalf("%s = kind %v size %v, want 14x14 canvas icon", id, icon.Kind, icon.Frame.Size)
		}
	}

	copyIcon, ok := leading[bterm.CopyToClipboard].(core.Icon)
	if !ok || copyIcon.SVG == nil {
		t.Fatalf("copy leading = %#v, want an SVG icon", leading[bterm.CopyToClipboard])
	}
	pasteIcon, ok := leading[bterm.PasteFromClipboard].(core.Icon)
	if !ok || pasteIcon.SVG == nil {
		t.Fatalf("paste leading = %#v, want an SVG icon", leading[bterm.PasteFromClipboard])
	}
	if copyIcon.SVG == pasteIcon.SVG {
		t.Fatal("paste icon reuses the copy glyph, want the clipboard-paste glyph")
	}
	if leading[bterm.SelectAll] != nil || leading[bterm.ClearScreen] != nil {
		t.Fatalf("unexpected leading icons for select-all/clear: %#v %#v",
			leading[bterm.SelectAll], leading[bterm.ClearScreen])
	}
}
