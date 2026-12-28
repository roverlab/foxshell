package backend

import (
	"encoding/json"
	"reflect"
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

func TestTerminalFontPerPlatformPreference(t *testing.T) {
	old := terminalFontState
	prefPath := t.TempDir() + "/storage.json"
	t.Setenv("FOXSHELL_UI_PREFERENCES_FILE", prefPath)
	defer func() { terminalFontState = old }()
	terminalFontState = terminalFontPref{
		Windows: defaultTerminalFontSetting("windows"),
		MacOS:   defaultTerminalFontSetting("darwin"),
	}

	payload := `{"windows":{"family":"Cascadia Mono","size":16},"macos":{"family":"Menlo","size":13}}`
	out, err := setTerminalFont(payload)
	if err != nil || out != payload {
		t.Fatalf("setTerminalFont = %q, %v", out, err)
	}
	if got := terminalFont("windows"); got.Family != "Cascadia Mono" || got.Size != core.Points(16) {
		t.Fatalf("windows font = %+v", got)
	}
	if got := terminalFont("darwin"); got.Family != "Menlo" || got.Size != core.Points(13) {
		t.Fatalf("darwin font = %+v", got)
	}
	if got := getTerminalFont(nil); got != payload {
		t.Fatalf("getTerminalFont = %q", got)
	}
	if _, err := setTerminalFont(`{"windows":{"family":"X","size":99}}`); err == nil {
		t.Fatal("invalid size should be rejected")
	}
	if got := terminalFont("windows"); got.Family != "Cascadia Mono" || got.Size != core.Points(16) {
		t.Fatalf("failed set changed live font = %+v", got)
	}
	terminalFontState = terminalFontPref{
		Windows: defaultTerminalFontSetting("windows"),
		MacOS:   defaultTerminalFontSetting("darwin"),
	}
	loadTerminalFontPreference()
	if got := terminalFont("darwin"); got.Family != "Menlo" || got.Size != core.Points(13) {
		t.Fatalf("reloaded font = %+v", got)
	}
}

func TestEncodeTerminalFontsFiltersSymbolFonts(t *testing.T) {
	families := []core.SystemFontFamily{
		{Name: "Consolas", Monospace: true, Latin: true},
		{Name: "Segoe UI", Monospace: false, Latin: true},
		{Name: "Segoe UI Emoji", Monospace: false, Latin: false},
		{Name: "  ", Monospace: false, Latin: true},
	}
	var got []terminalFontChoice
	if err := json.Unmarshal([]byte(encodeTerminalFonts(families)), &got); err != nil {
		t.Fatalf("encodeTerminalFonts returned invalid JSON: %v", err)
	}
	want := []terminalFontChoice{
		{Name: "Consolas", Monospace: true},
		{Name: "Segoe UI", Monospace: false},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("encodeTerminalFonts = %+v, want %+v", got, want)
	}
	if got := encodeTerminalFonts(nil); got != "[]" {
		t.Fatalf("encodeTerminalFonts(nil) = %q, want []", got)
	}
	// Platforms that cannot tell which fonts have Latin letters keep every
	// named family instead of dropping all of them.
	unflagged := []core.SystemFontFamily{{Name: "Menlo"}, {Name: "PingFang SC"}}
	var all []terminalFontChoice
	if err := json.Unmarshal([]byte(encodeTerminalFonts(unflagged)), &all); err != nil {
		t.Fatalf("encodeTerminalFonts without flags returned invalid JSON: %v", err)
	}
	if len(all) != 2 || all[0].Name != "Menlo" || all[1].Name != "PingFang SC" {
		t.Fatalf("encodeTerminalFonts without flags = %+v", all)
	}
}
