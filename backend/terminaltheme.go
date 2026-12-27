package backend

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"

	bterm "github.com/nsgo-dev/nsgo/base/terminal"
	"github.com/nsgo-dev/nsgo/core"
)

// The native SSH terminal owns its colour scheme: the dark appearance uses
// Xshell's built-in XTerm (2) colour scheme verbatim, while light appearances
// keep a separate fixed palette chosen for the pale canvas. Light/dark is
// chosen by NSGo's terminal view from the app appearance, so toggling the
// mode repaints in place without reconnecting the SSH session.
//
// The app accent deliberately does not take part in the terminal scheme.
// Mapping ANSI slots such as blue (directories) or cyan (links) to the accent
// makes ordinary shell output change meaning with the theme: green or teal
// accents, for example, turn directories into almost the same colour as
// green executables. The accent pair below is only for app-drawn buttons in
// the connection/login placeholder, never for the terminal's own colours.

const (
	defaultShellAccentDark  = "#93a8d1"
	defaultShellAccentLight = "#426f91"

	// Xshell XTerm (2): background=000000, text=e5e5e5.
	shellDarkBackground = 0x000000
	shellDarkForeground = 0xe5e5e5
	// GitHub Light (default light scheme): background=ffffff, text=1f2328.
	shellLightBackground = 0xffffff
	shellLightForeground = 0x1f2328
)

var shellAccentState = struct {
	sync.RWMutex
	dark  string
	light string
}{dark: defaultShellAccentDark, light: defaultShellAccentLight}

func normalizeShellAccent(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "#")
	if len(s) != 6 {
		return "", false
	}
	if _, err := strconv.ParseUint(s, 16, 32); err != nil {
		return "", false
	}
	return "#" + strings.ToLower(s), true
}

func shellAccentPair() (string, string) {
	shellAccentState.RLock()
	defer shellAccentState.RUnlock()
	return shellAccentState.dark, shellAccentState.light
}

// setShellAccentPair stores a new accent pair; it reports whether anything
// changed. Invalid values are ignored so a theme update can never break the
// terminal.
func setShellAccentPair(dark, light string) bool {
	shellAccentState.Lock()
	defer shellAccentState.Unlock()
	changed := false
	if d, ok := normalizeShellAccent(dark); ok && d != shellAccentState.dark {
		shellAccentState.dark = d
		changed = true
	}
	if l, ok := normalizeShellAccent(light); ok && l != shellAccentState.light {
		shellAccentState.light = l
		changed = true
	}
	return changed
}

var shellThemeWatch = struct {
	sync.Mutex
	next    int
	signals map[int]*core.Signal[int]
}{signals: map[int]*core.Signal[int]{}}

// watchShellTheme returns a revision signal read only by the connection/login
// placeholder's dynamic node. Accent changes refresh its buttons; a live
// terminal never subscribes, so the SSH shell is neither rebuilt nor recoloured
// when the application accent changes.
func watchShellTheme(cx *core.Scope) (*core.Signal[int], func()) {
	rev := core.NewSignal(cx, 0)
	shellThemeWatch.Lock()
	id := shellThemeWatch.next
	shellThemeWatch.next++
	shellThemeWatch.signals[id] = rev
	shellThemeWatch.Unlock()
	return rev, func() {
		shellThemeWatch.Lock()
		delete(shellThemeWatch.signals, id)
		shellThemeWatch.Unlock()
	}
}

func notifyShellThemeWatchers() {
	shellThemeWatch.Lock()
	list := make([]*core.Signal[int], 0, len(shellThemeWatch.signals))
	for _, s := range shellThemeWatch.signals {
		list = append(list, s)
	}
	shellThemeWatch.Unlock()
	for _, s := range list {
		s.Update(func(n int) int { return n + 1 })
	}
}

// shellSchemeState holds the complete terminal themes selected in Settings →
// 终端外观. Each theme is pushed as JSON by the interface and replaces the
// built-in scheme for its appearance; the two slots never depend on the app
// accent.
var shellSchemeState = struct {
	sync.RWMutex
	dark  *bterm.Theme
	light *bterm.Theme
}{
	dark:  xshellDarkTheme(""),
	light: xshellLightTheme(""),
}

// shellSchemeSpec is the wire format shared with ui/terminal/appearance.ts.
// Palette carries the 16 colours NSGo actually renders (bold variants already
// applied where the source scheme needs them).
type shellSchemeSpec struct {
	Background    string   `json:"background"`
	Foreground    string   `json:"foreground"`
	Cursor        string   `json:"cursor"`
	CursorText    string   `json:"cursorText"`
	Selection     string   `json:"selection"`
	SelectionText string   `json:"selectionText"`
	Palette       []string `json:"palette"`
}

func shellSchemeColor(label, raw string) (core.Color, error) {
	s, ok := normalizeShellAccent(raw)
	if !ok {
		return 0, fmt.Errorf("%s不是有效的 #RRGGBB 颜色", label)
	}
	return core.RGB(parseHexColor(s, 0)), nil
}

// parseShellScheme validates a complete custom terminal theme. A partial or
// malformed scheme is rejected as a whole so a bad edit can never leave the
// terminal with missing colors.
func parseShellScheme(raw string) (*bterm.Theme, error) {
	var spec shellSchemeSpec
	if err := json.Unmarshal([]byte(raw), &spec); err != nil {
		return nil, fmt.Errorf("配色数据无法解析")
	}
	var bg, fg, cursor, cursorText, selection, selectionText core.Color
	fields := []struct {
		label string
		raw   string
		dst   *core.Color
	}{
		{"背景色", spec.Background, &bg},
		{"默认文字色", spec.Foreground, &fg},
		{"光标色", spec.Cursor, &cursor},
		{"光标文字色", spec.CursorText, &cursorText},
		{"选区背景色", spec.Selection, &selection},
		{"选区文字色", spec.SelectionText, &selectionText},
	}
	for _, f := range fields {
		value, err := shellSchemeColor(f.label, f.raw)
		if err != nil {
			return nil, err
		}
		*f.dst = value
	}
	if len(spec.Palette) != 16 {
		return nil, fmt.Errorf("ANSI 调色板需要 16 个颜色，实际为 %d 个", len(spec.Palette))
	}
	var palette [16]core.Color
	for i, rawColor := range spec.Palette {
		value, err := shellSchemeColor(fmt.Sprintf("ANSI 颜色 %d ", i), rawColor)
		if err != nil {
			return nil, err
		}
		palette[i] = value
	}
	return &bterm.Theme{
		Foreground:    fg,
		Background:    bg,
		Cursor:        cursor,
		CursorText:    cursorText,
		Selection:     selection,
		SelectionText: selectionText,
		Palette:       palette,
	}, nil
}

func shellSchemePair() (*bterm.Theme, *bterm.Theme) {
	shellSchemeState.RLock()
	defer shellSchemeState.RUnlock()
	return shellSchemeState.dark, shellSchemeState.light
}

// setShellSchemePair parses both appearance schemes before committing either,
// then reports whether the rendered colours changed.
func setShellSchemePair(darkJSON, lightJSON string) (bool, error) {
	dark, err := parseShellScheme(darkJSON)
	if err != nil {
		return false, fmt.Errorf("深色终端配色无效：%w", err)
	}
	light, err := parseShellScheme(lightJSON)
	if err != nil {
		return false, fmt.Errorf("浅色终端配色无效：%w", err)
	}
	shellSchemeState.Lock()
	changed := *shellSchemeState.dark != *dark || *shellSchemeState.light != *light
	if changed {
		shellSchemeState.dark = dark
		shellSchemeState.light = light
	}
	shellSchemeState.Unlock()
	return changed, nil
}

var shellSchemeWatch = struct {
	sync.Mutex
	next    int
	signals map[int]*core.Signal[int]
}{signals: map[int]*core.Signal[int]{}}

// watchShellScheme is read only by live terminal views. Custom scheme edits
// rebuild the terminal's colours in place while the SSH session stays alive.
func watchShellScheme(cx *core.Scope) (*core.Signal[int], func()) {
	rev := core.NewSignal(cx, 0)
	shellSchemeWatch.Lock()
	id := shellSchemeWatch.next
	shellSchemeWatch.next++
	shellSchemeWatch.signals[id] = rev
	shellSchemeWatch.Unlock()
	return rev, func() {
		shellSchemeWatch.Lock()
		delete(shellSchemeWatch.signals, id)
		shellSchemeWatch.Unlock()
	}
}

func notifyShellSchemeWatchers() {
	shellSchemeWatch.Lock()
	list := make([]*core.Signal[int], 0, len(shellSchemeWatch.signals))
	for _, s := range shellSchemeWatch.signals {
		list = append(list, s)
	}
	shellSchemeWatch.Unlock()
	for _, s := range list {
		s.Update(func(n int) int { return n + 1 })
	}
}

// setTerminalAppearance receives the resolved dark and light terminal themes
// from Settings → 终端外观. It is independent of setShellTheme, which only
// carries the app accent for connection-placeholder buttons.
func setTerminalAppearance(_ *core.Scope, darkJSON, lightJSON string) error {
	changed, err := setShellSchemePair(darkJSON, lightJSON)
	if err != nil {
		return err
	}
	if changed {
		notifyShellSchemeWatchers()
	}
	return nil
}

// setShellTheme is called from the interface whenever the accent setting is
// loaded or changed. It updates the accent used by connection-placeholder
// buttons and nudges mounted terminal views to refresh that placeholder.
// Terminal output, cursor and selection do not depend on this value.
func setShellTheme(_ *core.Scope, darkAccent, lightAccent string) {
	if !setShellAccentPair(darkAccent, lightAccent) {
		return
	}
	notifyShellThemeWatchers()
}

func parseHexColor(hex string, fallback uint32) uint32 {
	s := strings.TrimPrefix(strings.TrimSpace(hex), "#")
	if len(s) != 6 {
		return fallback
	}
	n, err := strconv.ParseUint(s, 16, 32)
	if err != nil {
		return fallback
	}
	return uint32(n)
}

// mixHex blends a and b (0xRRGGBB) with t=0 returning a and t=1 returning b.
func mixHex(a, b uint32, t float64) uint32 {
	if t < 0 {
		t = 0
	}
	if t > 1 {
		t = 1
	}
	ch := func(v uint32, shift uint) uint32 {
		return (v >> shift) & 0xff
	}
	mix := func(x, y uint32, shift uint) uint32 {
		return uint32(float64(ch(x, shift))*(1-t) + float64(ch(y, shift))*t + 0.5)
	}
	return mix(a, b, 16)<<16 | mix(a, b, 8)<<8 | mix(a, b, 0)
}

func shellThemeAccent(hex string, fallback uint32) uint32 {
	s, ok := normalizeShellAccent(hex)
	if !ok {
		return fallback
	}
	return parseHexColor(s, fallback)
}

// Xshell's XTerm (2) scheme has normal and "(bold)" values for each ANSI
// colour:
//
//	normal: 000000 bb0000 006400 c8af00 1e90f5 bb00bb 00cdcd ebebeb
//	bold:   555555 ff5555 55ff55 fff555 50beff ff55ff 55ffff ffffff
//
// Xshell draws a foreground colour with SGR bold (01;3x, which GNU ls uses for
// directories, executables, archives and more) using the matching "(bold)"
// value. NSGo's terminal resolves SGR bold to Palette[i], adds a bold font and
// never promotes it to Palette[i+8]. Passing the normal values here therefore
// made every listed file, grep match and coloured prompt darker than Xshell.
//
// shellDarkPalette is what we hand to NSGo so the rendered colours match
// Xshell: the scheme's "(bold)" values fill both halves of the 16-colour
// table. The trade-off is that non-bold ANSI colours 30-37 also use the bold
// variant, because NSGo gives the theme no way to distinguish the two.
// The application accent is never applied here.
var shellDarkPalette = [16]core.Color{
	core.RGB(0x555555), // 0 black
	core.RGB(0xff5555), // 1 red: archives
	core.RGB(0x55ff55), // 2 green: executable files
	core.RGB(0xfff555), // 3 yellow
	core.RGB(0x50beff), // 4 blue: directories
	core.RGB(0xff55ff), // 5 magenta
	core.RGB(0x55ffff), // 6 cyan: symbolic links
	core.RGB(0xffffff), // 7 white
	core.RGB(0x555555), // 8 black (bold)
	core.RGB(0xff5555), // 9 red (bold)
	core.RGB(0x55ff55), // 10 green (bold)
	core.RGB(0xfff555), // 11 yellow (bold)
	core.RGB(0x50beff), // 12 blue (bold)
	core.RGB(0xff55ff), // 13 magenta (bold)
	core.RGB(0x55ffff), // 14 cyan (bold)
	core.RGB(0xffffff), // 15 white (bold)
}

// shellLightPalette is the default light scheme, GitHub Light (iTerm2-Color-
// Schemes / GitHub Light Default): sixteen canonical ANSI colours on white.
// It is independent of the app accent; light-appearance users can pick any
// other classic or custom scheme in Settings → 终端外观.
var shellLightPalette = [16]core.Color{
	core.RGB(0x1f2328), // 0 black
	core.RGB(0xcf222e), // 1 red: archives
	core.RGB(0x116329), // 2 green: executable files
	core.RGB(0x4d2d00), // 3 yellow
	core.RGB(0x0969da), // 4 blue: directories
	core.RGB(0x8250df), // 5 magenta
	core.RGB(0x1b7c83), // 6 cyan: symbolic links
	core.RGB(0x59636e), // 7 white
	core.RGB(0x393f46), // 8 bright black
	core.RGB(0xa40e26), // 9 bright red
	core.RGB(0x1a7f37), // 10 bright green
	core.RGB(0x633c01), // 11 bright yellow
	core.RGB(0x218bff), // 12 bright blue
	core.RGB(0xa475f9), // 13 bright magenta
	core.RGB(0x3192aa), // 14 bright cyan
	core.RGB(0x818b98), // 15 bright white
}

// xshellDarkTheme is Xshell's dark XTerm (2) scheme: a pure black canvas,
// e5e5e5 default text, the lime block cursor seen in Xshell, and the effective
// 16-colour palette described on shellDarkPalette. NSGo's Theme has a single
// default foreground, so Xshell's text(bold)=ffffff is not separately
// selectable. The selection is a fixed tint of the scheme's blue.
// The accent argument is intentionally ignored.
func xshellDarkTheme(_ string) *bterm.Theme {
	bg := uint32(shellDarkBackground)
	fg := uint32(shellDarkForeground)
	return &bterm.Theme{
		Foreground:    core.RGB(fg),
		Background:    core.RGB(bg),
		Cursor:        core.RGB(0x00ff00),
		CursorText:    core.RGB(bg),
		Selection:     core.RGB(mixHex(bg, 0x1e90f5, 0.38)),
		SelectionText: core.RGB(fg),
		Palette:       shellDarkPalette,
	}
}

// xshellLightTheme is the default light terminal scheme: GitHub Light on a
// white canvas with its blue cursor and light-blue selection. The accent
// argument is intentionally ignored.
func xshellLightTheme(_ string) *bterm.Theme {
	bg := uint32(shellLightBackground)
	fg := uint32(shellLightForeground)
	return &bterm.Theme{
		Foreground:    core.RGB(fg),
		Background:    core.RGB(bg),
		Cursor:        core.RGB(0x0969da),
		CursorText:    core.RGB(0xffffff),
		Selection:     core.RGB(0xb6e3ff),
		SelectionText: core.RGB(fg),
		Palette:       shellLightPalette,
	}
}
