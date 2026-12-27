package backend

import (
	"runtime"

	"github.com/nsgo-dev/nsgo/core"
)

// terminalFontPoints is the terminal grid's point size. It must stay the same
// for measurement and drawing: the terminal lays glyphs out on a fixed cell
// grid.
const terminalFontPoints = core.Points(14.5)

// platformMonoFont returns the monospace family used for terminal cells.
// Consolas is only available on Windows; naming it elsewhere makes the
// renderer fall back to a proportional UI font, so drawn text no longer
// matches the grid and the cursor drifts away from the input. Other platforms
// use NSGo's platform fixed-pitch family (monospace) instead.
func platformMonoFont(goos string) string {
	if goos == "windows" {
		return "Consolas"
	}
	return core.FontMonospace
}

// terminalFont is the font passed to the terminal view. Its family and size
// are used both to measure one cell and to draw every run of text.
func terminalFont(goos string) core.Font {
	return core.Font{Family: platformMonoFont(goos), Size: terminalFontPoints}
}

func currentTerminalFont() core.Font {
	return terminalFont(runtime.GOOS)
}
