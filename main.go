// Command foxshell is an NSGo app written in TSX. The Go backend lives in
// backend/ and registers its functions on import; the interface lives in ui/
// with App.tsx as its entry. nsgo dev and nsgo build compile the TSX ahead;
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

//go:embed App.tsx ui nsgo.yaml
var src embed.FS

// 随应用嵌入的狐狸品牌标识：透明底矢量图，填充为 currentColor，
// 由界面按当前主题的主文字色着色，不单独维护品牌颜色。
//
//go:embed ui/assets/fox-mark.svg
var foxMarkSVG []byte

// Root is the app: what App.tsx mounts.
var Root = compiler.App(src, "App.tsx")

// init bridges the few desktop-window calls the TSX surface does not expose
// yet, so the app can draw its own caption buttons, and registers the Lucide
// icons (https://lucide.dev, ISC license) that the interface uses. Only the
// icons named here are linked into the binary. The FoxShell brand mark is
// parsed once from the embedded SVG artwork so the UI can keep it vector.
func init() {
	foxMark := core.MustParseSVG(foxMarkSVG)
	tsxui.Icons(map[string]func() *core.SVG{
		"activity":                        lucide.Activity,
		"arrow-left":                      lucide.ArrowLeft,
		"arrow-right":                     lucide.ArrowRight,
		"arrow-up":                        lucide.ArrowUp,
		"chart-no-axes-column-increasing": lucide.ChartNoAxesColumnIncreasing,
		"check":                           lucide.Check,
		"chevron-down":                    lucide.ChevronDown,
		"chevron-right":                   lucide.ChevronRight,
		"chevron-up":                      lucide.ChevronUp,
		"circle-alert":                    lucide.CircleAlert,
		"circle-x":                        lucide.CircleX,
		"clock":                           lucide.Clock,
		"columns-2":                       lucide.Columns2,
		"copy":                            lucide.Copy,
		"database":                        lucide.Database,
		"download":                        lucide.Download,
		"ellipsis":                        lucide.Ellipsis,
		"eye":                             lucide.Eye,
		"eye-off":                         lucide.EyeOff,
		"file":                            lucide.File,
		"folder":                          lucide.Folder,
		"fox-mark":                        func() *core.SVG { return foxMark },
		"git-commit-horizontal":           lucide.GitCommitHorizontal,
		"info":                            lucide.Info,
		"key-round":                       lucide.KeyRound,
		"link":                            lucide.Link,
		"lock-keyhole":                    lucide.LockKeyhole,
		"maximize-2":                      lucide.Maximize2,
		"message-square":                  lucide.MessageSquare,
		"minimize-2":                      lucide.Minimize2,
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
		// 关闭确认：界面告知当前标签页数量，退出请求到达时由 Go 侧的
		// OnQuitRequest 暂停退出并回调界面显示确认对话框。
		"installQuitGuard":   installQuitGuard,
		"setOpenTabCount":    setOpenTabCount,
		"resolveQuitRequest": resolveQuitRequest,
		"requestQuit":        requestAppQuit,
	})
}

func main() {
	nsgo.Run(Root,
		nsgo.WindowSize(1200, 760),
		// 隐藏系统标题栏后自绘顶栏（M.titleH = 42）；macOS 的原生红绿灯由
		// NSGo 按这个高度在左上角垂直居中，系统窗口按钮的位置保持不变。
		nsgo.WindowTitleBar(core.TitleBarHidden, 42),
	)
}
