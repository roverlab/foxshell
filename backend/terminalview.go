package backend

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
	"github.com/nsgo-dev/nsgo/base"
	bterm "github.com/nsgo-dev/nsgo/base/terminal"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
	uiterminal "github.com/nsgo-dev/nsgo/ui/terminal"
)

// Terminal is the Go component the app's tabs render: it opens an SSH
// session to the given host with a password and shows the remote shell
// using nsgo/ui/terminal. While the session is not connected yet (or
// cannot connect) it draws a placeholder and, when the user must log in or
// retry, raises OnReconnect so the TSX side can ask for a password.
type Terminal struct {
	Host     string
	Port     int
	Username string
	Password string
	// PrivateKey and KeyPassphrase enable public-key authentication: the
	// private key file path and, when the key is encrypted, its passphrase.
	PrivateKey    string
	KeyPassphrase string
	TestID        string
	// TabID identifies the shell tab so the AI assistant can attach to this
	// connection and run commands in its environment.
	TabID string
	// OnReconnect reports that the user asked to enter a password or sign in
	// again ("password" for a missing password, "retry" after a failure).
	OnReconnect func(reason string)
	// OnReady reports that the SSH connection and terminal are ready.
	OnReady func()
	// OnDisconnected reports a shell exit while its tab is still mounted.
	OnDisconnected func()
	// Active reports whether this tab is currently visible. Background output
	// reports through OnOutput once until the tab becomes active again.
	Active func() bool
	// OnOutput reports that new shell output arrived while this tab was in the
	// background. The visible tab never raises it.
	OnOutput func()
	// OnZmodem streams JSON transfer state for terminal rz/sz (ZMODEM) so
	// the interface can show progress and the final result.
	OnZmodem func(state string)
	// OnSizeChange reports the terminal's live grid, in columns and rows,
	// whenever the mounted view lays it out at a new size.
	OnSizeChange func(cols, rows int)
}

type terminalSession struct {
	*io.PipeReader
	mu     sync.Mutex
	closed bool
	conn   *sshConn
	term   *bterm.Terminal
	bridge *zmodemBridge
	retry  chan struct{}
	done   chan struct{}
	// active mirrors the tab visibility prop on the UI thread. A background
	// output burst raises OnOutput once; returning to the tab re-arms it.
	active         atomic.Bool
	outputNotified atomic.Bool
	focused        atomic.Bool
	focus          func()
	onOutput       func()
	// resizeScheduled coalesces view size changes into one deferred check.
	resizeScheduled atomic.Bool
	// resizeMu guards the latest grid requested by the mounted view and the
	// grid already sent to the remote PTY.
	resizeMu sync.Mutex
	wantCols int
	wantRows int
	sentCols int
	sentRows int
}

// activeTerminal is the single terminal that is allowed to own native
// keyboard focus.  Background terminal views stay mounted for their
// scrollback, so a stale native input sink can still emit a focus event after
// its tab was hidden.  Keeping the active session here lets that event be
// redirected immediately instead of leaving focus on a different tab.
var activeTerminal atomic.Pointer[terminalSession]

// Observe the borrowed pipe buffer instead of asking the emulator to clone
// every output packet for a callback that only needs to know it arrived.
func (s *terminalSession) Read(p []byte) (int, error) {
	n, err := s.PipeReader.Read(p)
	if n > 0 {
		s.notifyOutput()
	}
	return n, err
}

func (s *terminalSession) notifyOutput() {
	if s.onOutput == nil || s.active.Load() {
		return
	}
	if !s.outputNotified.CompareAndSwap(false, true) {
		return
	}
	s.onOutput()
}

// setActive records tab visibility. Returning to the foreground re-arms the
// unread notification and flushes the grid the background view asked for.
func (s *terminalSession) setActive(active bool) {
	wasActive := s.active.Swap(active)
	if !active {
		// The terminal remains mounted in background tabs, and hiding its
		// container does not always produce a native blur event. Clear the
		// ownership marker explicitly so a background tab can never remain
		// eligible to receive shell input.
		s.focused.Store(false)
		activeTerminal.CompareAndSwap(s, nil)
		return
	}
	activeTerminal.Store(s)
	s.outputNotified.Store(false)
	if wasActive {
		return
	}
	// Flush the pending grid off the UI thread: the SSH write can wait on
	// transport flow control while the shell is flooding output.
	go func() {
		s.resizeMu.Lock()
		defer s.resizeMu.Unlock()
		if s.active.Load() {
			_ = s.forwardResizeLocked()
		}
	}()
}

func (s *terminalSession) isClosed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closed
}

// Keep the emulator and scrollback alive across SSH EOF. Only the focused
// terminal's input stream can acknowledge a disconnect, never a global key.
func (s *terminalSession) Write(p []byte) (int, error) {
	// A mounted background terminal can retain a native input sink focus for a
	// frame when its containing tab is hidden.  Never let that stale sink write
	// into its SSH session: only the currently active tab is allowed to consume
	// keyboard input. Returning len(p) keeps the input widget responsive while
	// making the inactive tab an absolute input no-op.
	if !s.active.Load() {
		return len(p), nil
	}
	s.mu.Lock()
	c := s.conn
	b := s.bridge
	if s.retry != nil && len(p) == 1 && (p[0] == '\r' || p[0] == '\n') {
		close(s.retry)
		s.retry = nil
	}
	s.mu.Unlock()
	if b != nil && b.handleInput(p) {
		// A ZMODEM transfer owns the stream: keystrokes are dropped and
		// Ctrl+C cancels, instead of corrupting the protocol data.
		return len(p), nil
	}
	if c != nil {
		// A write error must not stop the emulator's input queue permanently.
		if _, err := c.Write(p); err != nil {
			_ = c.Close()
		}
	}
	return len(p), nil
}

func (s *terminalSession) Resize(cols, rows int) error {
	if cols <= 0 || rows <= 0 {
		return nil
	}
	s.resizeMu.Lock()
	s.wantCols, s.wantRows = cols, rows
	s.resizeMu.Unlock()
	// A layout change mounts while tabs switch. Defer the remote resize a
	// frame so a tab that just went to the background never receives it;
	// resizing a background PTY sends SIGWINCH and its prompt repaint would
	// look like new output. The active tab still gets the latest grid.
	if s.resizeScheduled.CompareAndSwap(false, true) {
		go func() {
			time.Sleep(10 * time.Millisecond)
			s.resizeScheduled.Store(false)
			s.resizeMu.Lock()
			defer s.resizeMu.Unlock()
			if s.active.Load() {
				_ = s.forwardResizeLocked()
			}
		}()
	}
	return nil
}

func (s *terminalSession) forwardResizeLocked() error {
	if s.wantCols <= 0 || s.wantRows <= 0 || !s.active.Load() {
		return nil
	}
	if s.wantCols == s.sentCols && s.wantRows == s.sentRows {
		return nil
	}
	s.mu.Lock()
	c := s.conn
	closed := s.closed
	s.mu.Unlock()
	if c == nil || closed {
		return nil
	}
	if err := c.Resize(s.wantCols, s.wantRows); err != nil {
		return err
	}
	s.sentCols, s.sentRows = s.wantCols, s.wantRows
	return nil
}

// resetSize prepares a freshly opened PTY: the previous connection's applied
// grid is gone and the pending view size is sent if this tab is active.
func (s *terminalSession) resetSize(cols, rows int) {
	s.resizeMu.Lock()
	defer s.resizeMu.Unlock()
	s.sentCols, s.sentRows = 0, 0
	if s.wantCols <= 0 || s.wantRows <= 0 {
		s.wantCols, s.wantRows = cols, rows
	}
	_ = s.forwardResizeLocked()
}

func (s *terminalSession) attachTerm(t *bterm.Terminal) bool {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		_ = t.Close()
		return false
	}
	s.term = t
	s.mu.Unlock()
	return true
}

func (s *terminalSession) getTerm() *bterm.Terminal {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.term
}

func (s *terminalSession) Close() error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	close(s.done)
	c := s.conn
	b := s.bridge
	s.mu.Unlock()
	if b != nil {
		b.shutdown()
	}
	_ = s.PipeReader.Close()
	if c != nil {
		_ = c.Close()
	}
	return nil
}

func (s *terminalSession) waitForEnter(out io.Writer, reason string) bool {
	// Cancel any partial escape sequence and let the reader consume the last
	// SSH output. DECRST 1049 also restores a saved cursor on the main screen.
	io.WriteString(out, "\x18")
	if s.getTerm().AltScreen() {
		io.WriteString(out, "\x1b[?1049l")
	}
	io.WriteString(out, "\x1b[?25h\x1b[0m\r\n\x1b[91m["+reason+"]\x1b[0m\r\n")
	retry := make(chan struct{})
	s.mu.Lock()
	s.retry = retry
	s.mu.Unlock()
	io.WriteString(out, "\x1b[93m[Press Enter to reconnect]\x1b[0m\r\n")
	select {
	case <-s.done:
		return false
	case <-retry:
		io.WriteString(out, "\r\n\x1b[96m[Reconnecting…]\x1b[0m\r\n")
		return !s.isClosed()
	}
}

const statusFont = "Microsoft YaHei UI"

func statusText(content string, size core.Points, color uint32) core.Text {
	return core.Text{
		Content: content,
		Style: core.Style{
			FontFamily: statusFont,
			FontSize:   size,
			Color:      core.RGB(color),
			TextAlign:  core.TextAlignCenter,
		},
	}
}

func statusMonoText(content string, size core.Points, color uint32) core.Text {
	return core.Text{
		Content: content,
		Style: core.Style{
			FontFamily: platformMonoFont(runtime.GOOS),
			FontSize:   size,
			Color:      core.RGB(color),
			TextAlign:  core.TextAlignCenter,
		},
	}
}

// terminalMenuItemLeading draws the leading icons of the terminal's default
// right-click menu. Copy and paste are a pair, so both carry a glyph.
func terminalMenuItemLeading(cx *core.Scope, action bterm.Action) core.Node {
	var glyph func() *core.SVG
	switch action {
	case bterm.CopyToClipboard:
		glyph = lucide.Copy
	case bterm.PasteFromClipboard:
		glyph = lucide.ClipboardPaste
	default:
		return nil
	}
	return core.Icon{
		SVGFunc: glyph,
		Style:   core.Style{Width: core.Pt(14), Height: core.Pt(14)},
		StyleFunc: func() core.Style {
			return core.Style{Color: ui.ColorsOf(cx).Muted()}
		},
	}
}

// Render implements core.Node.
func (t Terminal) Render(cx *core.Scope) core.Node {
	port := t.Port
	if port <= 0 {
		port = 22
	}
	username := strings.TrimSpace(t.Username)
	if username == "" {
		username = "root"
	}
	host := strings.TrimSpace(t.Host)
	endpoint := fmt.Sprintf("%s@%s", username, net.JoinHostPort(host, strconv.Itoa(port)))
	label := strings.TrimSpace(t.TestID)
	if label == "" {
		label = "terminal"
	}
	terminalBarID.Provide(cx, label+"-scrollbar")
	cx.SetScrollbars(terminalBars{})
	tabKey := strings.TrimSpace(t.TabID)
	if tabKey == "" {
		tabKey = label
	}
	onReconnect := t.OnReconnect
	onReady := t.OnReady
	onOutput := t.OnOutput
	onZmodem := t.OnZmodem
	onSizeChange := t.OnSizeChange

	initialStatus, initialMessage := "need-password", ""
	switch {
	case t.Password == "" && strings.TrimSpace(t.PrivateKey) == "":
		// Wait for the user to provide credentials.
	case host == "":
		initialStatus, initialMessage = "error", "主机地址不能为空。"
	default:
		initialStatus = "connecting"
	}

	status := core.NewSignal(cx, initialStatus)
	message := core.NewSignal(cx, initialMessage)
	r, out := io.Pipe()
	sess := &terminalSession{PipeReader: r, done: make(chan struct{})}
	sess.active.Store(true)
	bridge := newZmodemBridge(out, func(ev zmodemEvent) {
		if onZmodem == nil {
			return
		}
		data, err := json.Marshal(ev)
		if err != nil {
			return
		}
		state := string(data)
		cx.Post(func() { onZmodem(state) })
	})
	sess.bridge = bridge
	if tabKey != "" {
		zmodemBridges.Store(tabKey, bridge)
		terminalSessions.Store(tabKey, sess)
	}
	cx.Cleanup(func() {
		sess.active.Store(false)
		sess.focused.Store(false)
		activeTerminal.CompareAndSwap(sess, nil)
		if tabKey != "" {
			zmodemBridges.CompareAndDelete(tabKey, bridge)
			terminalSessions.CompareAndDelete(tabKey, sess)
		}
		_ = sess.Close()
		if term := sess.getTerm(); term != nil {
			_ = term.Close()
		}
	})

	if initialStatus == "connecting" {
		dial := func() (*sshConn, error) {
			return dialSSH(host, port, username, t.Password, t.PrivateKey, t.KeyPassphrase, 15*time.Second)
		}
		go func() {
			defer out.Close()
			conn, err := dial()
			if err != nil {
				if sess.isClosed() {
					return
				}
				cx.Post(func() {
					if sess.isClosed() {
						return
					}
					message.Set(describeSSHError(err))
					status.Set("error")
				})
				return
			}
			if sess.isClosed() {
				_ = conn.Close()
				return
			}
			sess.onOutput = func() {
				cx.Post(func() {
					if !sess.isClosed() {
						onOutput()
					}
				})
			}
			term, err := bterm.New(bterm.Options{Conn: sess})
			if err != nil {
				_ = conn.Close()
				if sess.isClosed() {
					return
				}
				cx.Post(func() {
					if sess.isClosed() {
						return
					}
					message.Set("终端初始化失败：" + err.Error())
					status.Set("error")
				})
				return
			}
			if !sess.attachTerm(term) {
				_ = conn.Close()
				return
			}
			for {
				sess.mu.Lock()
				if sess.closed {
					sess.mu.Unlock()
					_ = conn.Close()
					return
				}
				sess.conn = conn
				sess.mu.Unlock()
				cols, rows := term.Size()
				sess.resetSize(cols, rows)
				handle := registerAIShell(tabKey, conn, host, port, username)
				cx.Post(func() {
					if !sess.isClosed() {
						status.Set("ready")
						if onReady != nil {
							onReady()
						}
					}
				})
				bridge.attach()
				bridge.pump(conn)
				unregisterAIShell(tabKey, handle)
				sess.mu.Lock()
				sess.conn = nil
				sess.mu.Unlock()
				_ = conn.Close()
				if sess.isClosed() {
					return
				}
				cx.Post(func() {
					if !sess.isClosed() && t.OnDisconnected != nil {
						t.OnDisconnected()
					}
				})
				reason := "Session disconnected"
				for {
					if !sess.waitForEnter(out, reason) {
						return
					}
					conn, err = dial()
					if err == nil {
						break
					}
					reason = "Reconnection failed"
				}
			}
		}()
	}

	statusView := func(cx *core.Scope, title, detail, action string) core.Node {
		light := !cx.Env().Dark()
		darkAccent, lightAccent := shellAccentPair()
		bg := uint32(shellDarkBackground)
		titleColor := uint32(0xe8eaec)
		dimColor := uint32(0x7d8085)
		accentHex := darkAccent
		onAccent := uint32(0x0b1218)
		if light {
			bg = shellLightBackground
			titleColor = shellLightForeground
			dimColor = 0x737b86
			accentHex = lightAccent
			onAccent = 0xffffff
		}
		accent := shellThemeAccent(accentHex, parseHexColor(defaultShellAccentDark, 0x93a8d1))
		accentHover := mixHex(accent, 0xffffff, 0.14)
		if light {
			accentHover = mixHex(accent, 0x000000, 0.1)
		}
		children := []core.Node{
			statusMonoText(endpoint, 11.5, dimColor),
			core.View{Style: core.Style{Height: core.Pt(14)}},
			statusText(title, 17, titleColor),
		}
		if detail != "" {
			children = append(children, core.View{Style: core.Style{Height: core.Pt(9)}},
				statusText(detail, 12.5, dimColor))
		}
		if action != "" && onReconnect != nil {
			children = append(children, core.View{
				TestID: label + "-login",
				OnPress: func(core.PressEvent) {
					onReconnect("password")
				},
				Style: core.Style{
					Margin:         core.Edges{Top: 22},
					Padding:        core.Symmetric(8, 20),
					CornerRadius:   8,
					BorderWidth:    0,
					Background:     core.RGB(accent),
					Hover:          &core.Style{Background: core.RGB(accentHover)},
					AlignItems:     core.AlignCenter,
					JustifyContent: core.JustifyCenter,
				},
				Children: []core.Node{statusText(action, 13, onAccent)},
			})
		}
		return core.View{
			TestID: label + "-status",
			Style: core.Style{
				FlexGrow:       1,
				Width:          core.Pct(100),
				Height:         core.Pct(100),
				Direction:      core.Column,
				AlignItems:     core.AlignCenter,
				JustifyContent: core.JustifyCenter,
				Background:     core.RGB(bg),
				Padding:        core.All(24),
			},
			Children: children,
		}
	}

	// Accent changes only refresh the app-drawn placeholder below (its login
	// buttons use the UI accent). The terminal view's own colours come from
	// the accent-free light/dark schemes and do not change with the accent.
	themeRev, unwatchTheme := watchShellTheme(cx)
	cx.Cleanup(unwatchTheme)
	schemeRev, unwatchScheme := watchShellScheme(cx)
	cx.Cleanup(unwatchScheme)
	// Every tab's terminal stays mounted so background output keeps flowing.
	// AutoFocus only reaches the view as it mounts; returning to an existing
	// tab must move the keyboard focus here explicitly or Ctrl+C goes to the
	// previously focused view instead of the visible shell.
	focusRef := &bterm.Ref{}
	sess.focus = focusRef.Focus
	// The dynamic view below is rebuilt whenever the tab visibility or the
	// terminal scheme changes, and a Dynamic disposes the scope it built with.
	// Focus requests must be posted on this component scope, which outlives
	// those rebuilds; posting on the dynamic scope drops them during the
	// multiple updates a tab switch and background AI streaming trigger.
	focusScope := cx
	wasActive := true
	return core.Dynamic(func(cx *core.Scope) core.Node {
		_ = schemeRev.Get()
		isActive := true
		if t.Active != nil {
			isActive = t.Active()
		}
		becameActive := isActive && !wasActive
		wasActive = isActive
		sess.setActive(isActive)
		if becameActive {
			focusScope.Post(func() {
				if sess.active.Load() {
					focusRef.Focus()
				}
			})
		}
		if status.Get() == "ready" {
			term := sess.getTerm()
			if term == nil {
				return core.Dynamic(func(inner *core.Scope) core.Node {
					return statusView(inner, "终端尚未就绪", "", "")
				})
			}
			darkTheme, lightTheme := shellSchemePair()
			return uiterminal.View{
				Terminal:  term,
				Ref:       focusRef,
				TestID:    label,
				Label:     "SSH 终端",
				AutoFocus: isActive,
				// Background terminals remain mounted for independent scrollback,
				// but must not be able to accept keyboard focus or input.
				ReadOnly: !isActive,
				OnFocus: func() {
					if sess.active.Load() {
						sess.focused.Store(true)
						return
					}
					// A hidden tab's native input sink may still report focus for
					// one frame. Redirect it to the currently active terminal.
					if active := activeTerminal.Load(); active != nil && active != sess && active.focus != nil {
						active.focus()
					}
				},
				OnBlur: func() {
					sess.focused.Store(false)
				},
				Font:                currentTerminalFont(),
				Theme:               lightTheme,
				DarkTheme:           darkTheme,
				Padding:             bterm.Padding{X: core.Points(12), Y: core.Points(6)},
				AllowClipboardWrite: true,
				OnSizeChange:        onSizeChange,
				MenuItemLeading:     terminalMenuItemLeading,
				Style:               core.Style{FlexGrow: 1, Width: core.Pct(100), Height: core.Pct(100)},
			}
		}
		// Placeholder states follow the appearance (light/dark) and accent live
		// through the inner dynamic node, without subscribing the terminal view
		// itself to appearance changes.
		return core.Dynamic(func(inner *core.Scope) core.Node {
			_ = themeRev.Get()
			switch status.Get() {
			case "connecting":
				return statusView(inner, "正在连接 "+endpoint+" ...", "", "")
			case "error":
				return statusView(inner, message.Get(), "请检查主机、端口、用户名和密码后重试。", "重新登录")
			default:
				return statusView(inner, "需要密码才能登录此会话", "点击下方按钮输入密码。", "输入密码登录")
			}
		})
	})
}

// The terminal owns its Scroll. NSGo's surface-wide factory must leave other
// views alone, including views that rely on their platform indicator.
var terminalBarID = core.NewKey("foxshell.terminal.scrollbar", "")

type terminalBars struct{}

func (terminalBars) Scrollbar(cx *core.Scope, target *core.Ref, horizontal bool) core.Node {
	id := terminalBarID.Use(cx)
	if horizontal || id == "" {
		return nil
	}
	return base.Scrollbar{
		TestID: id, Label: "终端滚动条",
		Scroll:         func() *core.Ref { return target },
		Mode:           func() base.ScrollbarMode { return base.ScrollbarAlways },
		MinThumbLength: func() core.Points { return 36 },
		Style: core.Style{
			Position: core.Absolute, Top: core.Pt(0), Bottom: core.Pt(0), Right: core.Pt(0),
			Width: core.Pt(12), Padding: core.All(2),
		},
		ThumbStyle: core.Style{Background: core.RGB(0x888888), CornerRadius: 4},
	}
}

func init() {
	tsx.Register("xshell", map[string]core.Node{"Terminal": Terminal{}},
		tsx.Event("OnSizeChange", "cols", "rows"),
		tsx.Event("OnZmodem", "state"),
		tsx.Event("OnOutput"),
	)
	tsx.RegisterFunctions("xshell", map[string]any{
		"setShellTheme":           setShellTheme,
		"setTerminalAppearance":   setTerminalAppearance,
		"relayoutTerminals":       relayoutTerminals,
		"localPickTerminalScheme": localPickTerminalScheme,
		"localReadTerminalScheme": localReadTerminalScheme,
		"localSaveTerminalScheme": localSaveTerminalScheme,
		"getTerminalFont":         getTerminalFont,
		"setTerminalFont":         setTerminalFont,
		"listTerminalFonts":       listTerminalFonts,
		"terminalFontPlatform":    terminalFontPlatform,
	})
}

// terminalSessions maps a tab key to its mounted terminal so test binaries can
// feed output and signal the same notification as the real shell stream.
var terminalSessions sync.Map

func emitTerminalOutputForTest(tabID, text string) {
	v, ok := terminalSessions.Load(strings.TrimSpace(tabID))
	if !ok {
		return
	}
	sess := v.(*terminalSession)
	if term := sess.getTerm(); term != nil && text != "" {
		term.Feed([]byte(text))
		sess.notifyOutput()
	}
}

func terminalFocusedForTest(tabID string) bool {
	v, ok := terminalSessions.Load(strings.TrimSpace(tabID))
	if !ok {
		return false
	}
	return v.(*terminalSession).focused.Load()
}

func getTerminalFont(_ *core.Scope) string {
	win, err := normalizeTerminalFontSetting("windows", terminalFontState.Windows)
	if err != nil {
		win = defaultTerminalFontSetting("windows")
	}
	mac, err := normalizeTerminalFontSetting("darwin", terminalFontState.MacOS)
	if err != nil {
		mac = defaultTerminalFontSetting("darwin")
	}
	data, _ := json.Marshal(terminalFontPref{Windows: win, MacOS: mac})
	return string(data)
}

// relayoutTerminals asks every mounted terminal to repaint in place with its
// current frame. Hiding or showing the AI panel changes the terminal column's
// width through layout alone: the terminal's canvas draw effect may not be
// retriggered on the native incremental-damage path, leaving the grid, PTY
// winsize and status-bar size stale. Bumping the scheme watcher's revision
// forces a redraw without reconnecting SSH or changing any colours.
func relayoutTerminals(_ *core.Scope) {
	notifyShellSchemeWatchers()
}
