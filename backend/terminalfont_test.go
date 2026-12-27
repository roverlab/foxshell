package backend

import (
	"runtime"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
)

func TestTerminalFontUsesFixedPitchForEachPlatform(t *testing.T) {
	for _, tc := range []struct {
		goos string
		want string
	}{
		{goos: "windows", want: "Consolas"},
		{goos: "darwin", want: core.FontMonospace},
		{goos: "linux", want: core.FontMonospace},
	} {
		got := terminalFont(tc.goos)
		if got.Family != tc.want {
			t.Errorf("terminalFont(%q).Family = %q, want %q", tc.goos, got.Family, tc.want)
		}
		if got.Size != core.Points(14.5) {
			t.Errorf("terminalFont(%q).Size = %v, want 14.5", tc.goos, got.Size)
		}
		if tc.goos != "windows" && got.Family == "Consolas" {
			t.Errorf("terminalFont(%q) must not request Windows-only Consolas", tc.goos)
		}
	}
}

func TestCurrentTerminalFontIsMonospace(t *testing.T) {
	font := currentTerminalFont()
	if font.Family == "" {
		t.Fatal("terminal font family is empty")
	}
	if runtime.GOOS != "windows" && font.Family != core.FontMonospace {
		t.Fatalf("terminal font on %s = %q, want platform monospace", runtime.GOOS, font.Family)
	}
}
