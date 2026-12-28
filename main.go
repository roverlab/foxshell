// Command foxshell is an NSGo app written in TSX. The Go backend lives in
// backend/ and registers its functions on import; the interface lives in ui/
// with ui/App.tsx as its entry. nsgo dev and nsgo build compile the TSX ahead;
// go run and go test compile it as it starts.
package main

import (
	"embed"

	_ "foxshell/backend"
	"github.com/nsgo-dev/nsgo"
	"github.com/nsgo-dev/nsgo-tsx/pkg/compiler"
	_ "github.com/nsgo-dev/nsgo-tsx/pkg/textview"
	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
	tsxui "github.com/nsgo-dev/nsgo-tsx/pkg/ui"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/desktop"
	"github.com/nsgo-dev/nsgo/icons/lucide"
)

//go:embed ui nsgo.yaml
var src embed.FS

// Root is the app: what App.tsx mounts.
var Root = compiler.App(src, "ui/App.tsx")

// init bridges the few desktop-window calls the TSX surface does not expose
// yet, so the app can draw its own caption buttons, and registers the Lucide
// icons (https://lucide.dev, ISC license) that the interface uses. Only the
// icons named here are linked into the binary.
func init() {
	tsxui.Icons(map[string]func() *core.SVG{
		"activity":                        lucide.Activity,
		"arrow-up":                        lucide.ArrowUp,
		"chart-no-axes-column-increasing": lucide.ChartNoAxesColumnIncreasing,
		"check":                           lucide.Check,
		"chevron-down":                    lucide.ChevronDown,
		"chevron-right":                   lucide.ChevronRight,
		"chevron-up":                      lucide.ChevronUp,
		"circle-x":                        lucide.CircleX,
		"clock":                           lucide.Clock,
		"copy":                            lucide.Copy,
		"database":                        lucide.Database,
		"download":                        lucide.Download,
		"ellipsis":                        lucide.Ellipsis,
		"eye":                             lucide.Eye,
		"eye-off":                         lucide.EyeOff,
		"file":                            lucide.File,
		"folder":                          lucide.Folder,
		"git-commit-horizontal":           lucide.GitCommitHorizontal,
		"info":                            lucide.Info,
		"key-round":                       lucide.KeyRound,
		"link":                            lucide.Link,
		"lock-keyhole":                    lucide.LockKeyhole,
		"message-square":                  lucide.MessageSquare,
		"minus":                           lucide.Minus,
		"moon":                            lucide.Moon,
		"panel-left-close":                lucide.PanelLeftClose,
		"panel-left":                      lucide.PanelLeft,
		"panel-right-close":               lucide.PanelRightClose,
		"pencil":                          lucide.Pencil,
		"plus":                            lucide.Plus,
		"refresh-cw":                      lucide.RefreshCw,
		"rotate-ccw":                      lucide.RotateCcw,
		"search":                          lucide.Search,
		"server":                          lucide.Server,
		"settings":                        lucide.Settings,
		"shield-alert":                    lucide.ShieldAlert,
		"shield-check":                    lucide.ShieldCheck,
		"sliders-horizontal":              lucide.SlidersHorizontal,
		"sparkles":                        lucide.Sparkles,
		"square":                          lucide.Square,
		"square-terminal":                 lucide.SquareTerminal,
		"sun":                             lucide.Sun,
		"terminal":                        lucide.Terminal,
		"trash":                           lucide.Trash,
		"triangle-alert":                  lucide.TriangleAlert,
		"upload":                          lucide.Upload,
		"x":                               lucide.X,
	})
	tsx.RegisterFunctions("xshell", map[string]any{
		"hideWindowControls": func(cx *core.Scope) {
			desktop.SetWindowControls(cx, core.WindowControls{Hidden: true})
		},
		"showWindowControls": func(cx *core.Scope) {
			desktop.SetWindowControls(cx, core.WindowControls{})
		},
	})
}

func main() {
	releaseIdleMemory()
	nsgo.Run(Root,
		nsgo.WindowSize(1200, 760),
		nsgo.WindowTitleBar(core.TitleBarHidden, 40),
	)
}
