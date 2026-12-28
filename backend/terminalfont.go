package backend

import (
	"encoding/json"
	"errors"
	"runtime"
	"strings"

	"github.com/nsgo-dev/nsgo/core"
)

// terminalFontPoints is the default terminal grid's point size. It stays the
// same for measurement and drawing: the terminal lays glyphs out on a fixed
// cell grid.
const terminalFontPoints = core.Points(14.5)

const (
	minTerminalFontSize = 8.0
	maxTerminalFontSize = 32.0
	terminalFontPrefKey = "foxshell.terminal.font"
)

// platformMonoFont returns the default monospace family used for terminal
// cells. Consolas is only available on Windows; naming it elsewhere makes the
// renderer fall back to a proportional UI font, so drawn text no longer
// matches the grid and the cursor drifts away from the input. Other platforms
// use NSGo's platform fixed-pitch family (monospace) instead.
func platformMonoFont(goos string) string {
	if goos == "windows" {
		return "Consolas"
	}
	return core.FontMonospace
}

type terminalFontPref struct {
	Windows terminalFontSetting `json:"windows"`
	MacOS   terminalFontSetting `json:"macos"`
}

type terminalFontSetting struct {
	Family string  `json:"family"`
	Size   float64 `json:"size"`
}

// terminalFontChoice is one installed family exposed to the settings font
// picker. Only the fields the picker displays are serialized.
type terminalFontChoice struct {
	Name      string `json:"name"`
	Monospace bool   `json:"monospace"`
}

var (
	terminalFontState = terminalFontPref{
		Windows: terminalFontSetting{Family: platformMonoFont("windows"), Size: float64(terminalFontPoints)},
		MacOS:   terminalFontSetting{Family: platformMonoFont("darwin"), Size: float64(terminalFontPoints)},
	}
)

func defaultTerminalFontSetting(goos string) terminalFontSetting {
	return terminalFontSetting{Family: platformMonoFont(goos), Size: float64(terminalFontPoints)}
}

// normalizeTerminalFontSetting validates a family/size pair and fills empty
// values with the platform default. An invalid size is rejected rather than
// silently clamped so a bad preference never reaches the grid.
func normalizeTerminalFontSetting(goos string, s terminalFontSetting) (terminalFontSetting, error) {
	def := defaultTerminalFontSetting(goos)
	family := strings.TrimSpace(s.Family)
	if len([]rune(family)) > 100 || strings.ContainsAny(family, "\r\n") {
		return terminalFontSetting{}, errors.New("终端字体名称无效。")
	}
	if family == "" {
		family = def.Family
	}
	size := s.Size
	if size == 0 {
		size = def.Size
	}
	if size < minTerminalFontSize || size > maxTerminalFontSize {
		return terminalFontSetting{}, errors.New("终端字号必须在 8 到 32 之间。")
	}
	return terminalFontSetting{Family: family, Size: size}, nil
}

// setTerminalFont updates the per-platform terminal font preference. Invalid
// input is rejected as a whole so the previously valid font stays active.
func setTerminalFont(jsonPayload string) (string, error) {
	var pref terminalFontPref
	if err := json.Unmarshal([]byte(jsonPayload), &pref); err != nil {
		return "", errors.New("终端字体配置格式无效。")
	}
	win, err := normalizeTerminalFontSetting("windows", pref.Windows)
	if err != nil {
		return "", err
	}
	mac, err := normalizeTerminalFontSetting("darwin", pref.MacOS)
	if err != nil {
		return "", err
	}
	next := terminalFontPref{Windows: win, MacOS: mac}
	data, err := json.Marshal(next)
	if err != nil {
		return "", err
	}
	terminalFontState = next
	if err := localSetPreference(terminalFontPrefKey, string(data)); err != nil {
		return "", err
	}
	notifyShellSchemeWatchers()
	return string(data), nil
}

func loadTerminalFontPreference() {
	raw, err := localGetPreference(terminalFontPrefKey)
	if err != nil || strings.TrimSpace(raw) == "" {
		return
	}
	var pref terminalFontPref
	if err := json.Unmarshal([]byte(raw), &pref); err != nil {
		return
	}
	win, err := normalizeTerminalFontSetting("windows", pref.Windows)
	if err != nil {
		return
	}
	mac, err := normalizeTerminalFontSetting("darwin", pref.MacOS)
	if err != nil {
		return
	}
	terminalFontState = terminalFontPref{Windows: win, MacOS: mac}
}

func init() {
	loadTerminalFontPreference()
}

// terminalFont is the font passed to the terminal view. Its family and size
// are used both to measure one cell and to draw every run of text.
func terminalFont(goos string) core.Font {
	s := defaultTerminalFontSetting(goos)
	if goos == "windows" {
		s = terminalFontState.Windows
	} else {
		s = terminalFontState.MacOS
	}
	return core.Font{Family: s.Family, Size: core.Points(s.Size)}
}

func currentTerminalFont() core.Font {
	return terminalFont(runtime.GOOS)
}

// encodeTerminalFonts turns the host's font families into the JSON list the
// settings picker filters. Symbol and emoji fonts without Latin letters are
// left out when the platform reports that information; everything else keeps
// the platform's order (normalized, case-insensitively sorted by name).
func encodeTerminalFonts(families []core.SystemFontFamily) string {
	hasLatin := false
	for _, f := range families {
		if f.Latin {
			hasLatin = true
			break
		}
	}
	out := make([]terminalFontChoice, 0, len(families))
	for _, f := range families {
		name := strings.TrimSpace(f.Name)
		if name == "" {
			continue
		}
		if hasLatin && !f.Latin {
			continue
		}
		out = append(out, terminalFontChoice{Name: name, Monospace: f.Monospace})
	}
	data, err := json.Marshal(out)
	if err != nil {
		return "[]"
	}
	return string(data)
}

// listTerminalFonts returns the host's installed font families as JSON so the
// settings page can filter them locally while the user types. It is only
// called when the font picker mounts; the system enumeration is not on a hot
// path.
func listTerminalFonts() string {
	return encodeTerminalFonts(core.SystemFonts())
}

// terminalFontPlatform returns the running system's OS name so the settings
// page edits the exact slot terminalFont reads on this machine.
func terminalFontPlatform() string {
	return runtime.GOOS
}
