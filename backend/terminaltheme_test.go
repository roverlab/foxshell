package backend

import (
	"encoding/json"
	"math"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
)

func colorChannels(c core.Color) (r, g, b float64) {
	v := uint32(c)
	return float64((v >> 24) & 0xff), float64((v >> 16) & 0xff), float64((v >> 8) & 0xff)
}

func colorDistance(a, b core.Color) float64 {
	ar, ag, ab := colorChannels(a)
	br, bg, bb := colorChannels(b)
	return math.Hypot(math.Hypot(ar-br, ag-bg), ab-bb)
}

func linearChannel(v float64) float64 {
	s := v / 255
	if s <= 0.04045 {
		return s / 12.92
	}
	return math.Pow((s+0.055)/1.055, 2.4)
}

func contrastRatio(a, b core.Color) float64 {
	ar, ag, ab := colorChannels(a)
	br, bg, bb := colorChannels(b)
	al := 0.2126*linearChannel(ar) + 0.7152*linearChannel(ag) + 0.0722*linearChannel(ab)
	bl := 0.2126*linearChannel(br) + 0.7152*linearChannel(bg) + 0.0722*linearChannel(bb)
	return (math.Max(al, bl) + 0.05) / (math.Min(al, bl) + 0.05)
}

func TestShellThemesIgnoreAccentAndFollowAppearance(t *testing.T) {
	dark := xshellDarkTheme("#93a8d1")
	light := xshellLightTheme("#3d7191")

	// Dark follows Xshell's XTerm (2) scheme; light has its own independent
	// pale-canvas scheme. Both stay defined for every accent.
	if dark.Background != core.RGB(shellDarkBackground) || dark.Foreground != core.RGB(shellDarkForeground) {
		t.Fatalf("dark theme colors = bg %v fg %v", dark.Background, dark.Foreground)
	}
	if light.Background != core.RGB(shellLightBackground) || light.Foreground != core.RGB(shellLightForeground) {
		t.Fatalf("light theme colors = bg %v fg %v", light.Background, light.Foreground)
	}
	if *dark == *light {
		t.Fatal("dark and light appearances must use different terminal schemes")
	}
	if dark.Selection == dark.Background || light.Selection == light.Background {
		t.Fatal("selection must remain visible against the terminal canvas")
	}
	if dark.Cursor == 0 || light.Cursor == 0 {
		t.Fatal("cursor must be defined for both appearances")
	}

	// Every accent preset (including the green and teal ones that used to turn
	// directories into executable green) must leave the complete theme alone.
	for _, accent := range []string{
		"#93a8d1", "#3d7191", // steel blue
		"#5fb3a6", "#0f857a", // teal
		"#6fbf73", "#1b8a4b", // green
		"#d9a441", "#b45309", // amber
		"#d97757", "#c2410c", // orange
		"#9b8cd8", "#6d4fc4", // violet
		"#D9A441", "not-a-color", "",
	} {
		if got := xshellDarkTheme(accent); *got != *dark {
			t.Errorf("dark terminal theme changed with accent %q", accent)
		}
		if got := xshellLightTheme(accent); *got != *light {
			t.Errorf("light terminal theme changed with accent %q", accent)
		}
	}
}

func TestDarkShellThemeMatchesXshellXTerm2(t *testing.T) {
	dark := xshellDarkTheme("#d9a441")
	if dark.Background != core.RGB(0x000000) || dark.Foreground != core.RGB(0xe5e5e5) {
		t.Fatalf("dark theme background/foreground = %v/%v, want Xshell XTerm (2) 000000/e5e5e5",
			dark.Background, dark.Foreground)
	}
	if dark.Cursor != core.RGB(0x00ff00) {
		t.Fatalf("dark cursor = 0x%06x, want Xshell screenshot lime 00ff00", uint32(dark.Cursor)>>8)
	}

	// Xshell renders SGR bold foreground codes (01;3x, as used by GNU ls for
	// directories, executables and archives) with the "(bold)" scheme values.
	// NSGo never promotes Palette[0..7] to Palette[8..15] for bold, so the
	// effective theme carries the XTerm (2) bold values in both halves.
	bold := [8]core.Color{
		core.RGB(0x555555), // black(bold)
		core.RGB(0xff5555), // red(bold)
		core.RGB(0x55ff55), // green(bold)
		core.RGB(0xfff555), // yellow(bold)
		core.RGB(0x50beff), // blue(bold)
		core.RGB(0xff55ff), // magenta(bold)
		core.RGB(0x55ffff), // cyan(bold)
		core.RGB(0xffffff), // white(bold)
	}
	for i := range dark.Palette {
		want := bold[i%8]
		if dark.Palette[i] != want {
			t.Errorf("dark palette[%d] = 0x%06x, want Xshell XTerm (2) bold 0x%06x",
				i, uint32(dark.Palette[i])>>8, uint32(want)>>8)
		}
	}
}

func TestShellPaletteKeepsDirectoriesAndExecutablesDistinct(t *testing.T) {
	check := func(name string, bg core.Color, palette [16]core.Color) {
		t.Helper()
		folders := []struct {
			label string
			slot  int
		}{
			{"normal directory blue", 4},
			{"bright directory blue", 12},
		}
		executables := []struct {
			label string
			slot  int
		}{
			{"normal executable green", 2},
			{"bright executable green", 10},
		}

		for _, exe := range executables {
			c := palette[exe.slot]
			r, g, b := colorChannels(c)
			if !(g > r && g > b) {
				t.Errorf("%s %s (palette[%d] = 0x%06x) is not green-dominant", name, exe.label, exe.slot, uint32(c)>>8)
			}
			if ratio := contrastRatio(c, bg); ratio < 3 {
				t.Errorf("%s %s contrast against canvas = %.2f, want >= 3", name, exe.label, ratio)
			}
		}
		for _, dir := range folders {
			c := palette[dir.slot]
			r, g, b := colorChannels(c)
			if !(b > r && b > g) {
				t.Errorf("%s %s (palette[%d] = 0x%06x) is not blue-dominant", name, dir.label, dir.slot, uint32(c)>>8)
			}
			if ratio := contrastRatio(c, bg); ratio < 3 {
				t.Errorf("%s %s contrast against canvas = %.2f, want >= 3", name, dir.label, ratio)
			}
			for _, exe := range executables {
				if d := colorDistance(c, palette[exe.slot]); d < 80 {
					t.Errorf("%s %s and %s are too close (RGB distance %.1f, want >= 80)", name, dir.label, exe.label, d)
				}
			}
		}
	}

	check("dark", core.RGB(shellDarkBackground), xshellDarkTheme("").Palette)
	check("light", core.RGB(shellLightBackground), xshellLightTheme("").Palette)
}

func TestShellAccentPairUpdate(t *testing.T) {
	oldDark, oldLight := shellAccentPair()
	defer setShellAccentPair(oldDark, oldLight)

	if !setShellAccentPair("#D9A441", "#A66A12") {
		t.Fatal("valid accent pair reported no change")
	}
	if d, l := shellAccentPair(); d != "#d9a441" || l != "#a66a12" {
		t.Fatalf("accent pair = %q %q", d, l)
	}
	if setShellAccentPair("bogus", "") {
		t.Fatal("invalid accent values changed the pair")
	}
	if d, l := shellAccentPair(); d != "#d9a441" || l != "#a66a12" {
		t.Fatalf("invalid input altered pair: %q %q", d, l)
	}
}

func TestTerminalAppearanceAcceptsAndValidatesCustomSchemes(t *testing.T) {
	oldDark, oldLight := shellSchemePair()
	defer func() {
		shellSchemeState.Lock()
		shellSchemeState.dark, shellSchemeState.light = oldDark, oldLight
		shellSchemeState.Unlock()
	}()

	palette := make([]string, 16)
	for i := range palette {
		palette[i] = "#123456"
	}
	darkJSON, err := json.Marshal(shellSchemeSpec{
		Background: "#010203", Foreground: "#f0f1f2",
		Cursor: "#aa0000", CursorText: "#000000",
		Selection: "#112233", SelectionText: "#ffffff",
		Palette: palette,
	})
	if err != nil {
		t.Fatal(err)
	}
	lightSpec := shellSchemeSpec{
		Background: "#fefefe", Foreground: "#111111",
		Cursor: "#222222", CursorText: "#fefefe",
		Selection: "#cceeff", SelectionText: "#111111",
		Palette: palette,
	}
	lightSpec.Palette = append([]string(nil), palette...)
	lightSpec.Palette[4] = "#0044ff"
	lightJSON, err := json.Marshal(lightSpec)
	if err != nil {
		t.Fatal(err)
	}

	if err := setTerminalAppearance(nil, string(darkJSON), string(lightJSON)); err != nil {
		t.Fatalf("valid custom schemes rejected: %v", err)
	}
	dark, light := shellSchemePair()
	if dark.Background != core.RGB(0x010203) || dark.Foreground != core.RGB(0xf0f1f2) ||
		dark.Cursor != core.RGB(0xaa0000) || dark.CursorText != core.RGB(0x000000) ||
		dark.Selection != core.RGB(0x112233) || dark.SelectionText != core.RGB(0xffffff) ||
		dark.Palette[0] != core.RGB(0x123456) {
		t.Fatalf("custom dark scheme not applied: %+v", dark)
	}
	if light.Background != core.RGB(0xfefefe) || light.Palette[4] != core.RGB(0x0044ff) {
		t.Fatalf("custom light scheme not applied: bg %v blue %v", light.Background, light.Palette[4])
	}
	if changed, err := setShellSchemePair(string(darkJSON), string(lightJSON)); err != nil || changed {
		t.Fatalf("identical schemes reported changed=%v err=%v", changed, err)
	}

	invalidColor := `{"background":"#xyzxyz","foreground":"#ffffff","cursor":"#ffffff","cursorText":"#000000","selection":"#123456","selectionText":"#ffffff","palette":[` +
		`"#000000","#111111","#222222","#333333","#444444","#555555","#666666","#777777","#888888","#999999","#aaaaaa","#bbbbbb","#cccccc","#dddddd","#eeeeee","#ffffff"]}`
	beforeDark, beforeLight := shellSchemePair()
	if err := setTerminalAppearance(nil, invalidColor, string(lightJSON)); err == nil {
		t.Fatal("invalid colour was accepted")
	}
	if err := setTerminalAppearance(nil, string(darkJSON), `{"background":"#ffffff"}`); err == nil {
		t.Fatal("incomplete scheme was accepted")
	}
	afterDark, afterLight := shellSchemePair()
	if afterDark != beforeDark || afterLight != beforeLight {
		t.Fatal("invalid scheme partially changed the active themes")
	}
}
