package backend

import (
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"io"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	bterm "github.com/nsgo-dev/nsgo/base/terminal"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// testShell is a tiny in-process SSH server: it accepts one password, a PTY
// and a shell that prints a prompt and echoes what it is sent. It records
// the PTY size the client asked for so resize can be checked.
type testShell struct {
	user, pass string
	ln         net.Listener

	mu       sync.Mutex
	cols     int
	rows     int
	term     string
	received []string
	// root is the SFTP subsystem's working directory, when set.
	root string
	// execFn answers SSH exec requests when set; nil refuses exec.
	execFn func(command string) (output string, exitCode uint32)
	// pty, when set, emulates the interactive shell protocol the AI
	// assistant uses instead of echoing input.
	pty         *fakePTYShell
	interactive func(ssh.Channel)
}

func startTestShell(t *testing.T, user, pass string) *testShell {
	t.Helper()
	return startTestShellAt(t, "127.0.0.1:0", user, pass)
}

func startTestShellAt(t *testing.T, addr, user, pass string) *testShell {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatalf("signer: %v", err)
	}
	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, pw []byte) (*ssh.Permissions, error) {
			if c.User() == user && string(pw) == pass {
				return nil, nil
			}
			return nil, errors.New("invalid credentials")
		},
	}
	cfg.AddHostKey(signer)

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	s := &testShell{user: user, pass: pass, ln: ln}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			nc, err := ln.Accept()
			if err != nil {
				return
			}
			go s.serveConn(nc, cfg)
		}
	}()
	return s
}

func (s *testShell) port() int { return s.ln.Addr().(*net.TCPAddr).Port }

func (s *testShell) serveConn(nc net.Conn, cfg *ssh.ServerConfig) {
	sc, chans, reqs, err := ssh.NewServerConn(nc, cfg)
	if err != nil {
		_ = nc.Close()
		return
	}
	defer sc.Close()
	go ssh.DiscardRequests(reqs)
	for newCh := range chans {
		if newCh.ChannelType() != "session" {
			_ = newCh.Reject(ssh.UnknownChannelType, "only session")
			continue
		}
		ch, requests, err := newCh.Accept()
		if err != nil {
			continue
		}
		go s.serveSession(ch, requests)
	}
}

func (s *testShell) serveSession(ch ssh.Channel, requests <-chan *ssh.Request) {
	defer ch.Close()
	for req := range requests {
		switch req.Type {
		case "pty-req":
			var p struct {
				Term         string
				Cols, Rows   uint32
				Width, Heigh uint32
				Modes        string
			}
			if err := ssh.Unmarshal(req.Payload, &p); err == nil {
				s.mu.Lock()
				s.term, s.cols, s.rows = p.Term, int(p.Cols), int(p.Rows)
				s.mu.Unlock()
			}
			_ = req.Reply(true, nil)
		case "window-change":
			var p struct{ Cols, Rows, Width, Height uint32 }
			if err := ssh.Unmarshal(req.Payload, &p); err == nil {
				s.mu.Lock()
				s.cols, s.rows = int(p.Cols), int(p.Rows)
				s.mu.Unlock()
			}
		case "shell":
			_ = req.Reply(true, nil)
			go func() {
				s.mu.Lock()
				emu := s.pty
				interactive := s.interactive
				s.mu.Unlock()
				if interactive != nil {
					interactive(ch)
					return
				}
				if emu != nil {
					buf := make([]byte, 4096)
					for {
						n, err := ch.Read(buf)
						if err != nil {
							return
						}
						if out := emu.FeedInput(buf[:n]); out != "" {
							_, _ = ch.Write([]byte(out))
						}
					}
				}
				_, _ = ch.Write([]byte("welcome to test shell\r\n$ "))
				buf := make([]byte, 1024)
				for {
					n, err := ch.Read(buf)
					if err != nil {
						return
					}
					text := string(buf[:n])
					s.mu.Lock()
					s.received = append(s.received, text)
					s.mu.Unlock()
					_, _ = ch.Write([]byte(text))
				}
			}()
		case "exec":
			var p struct{ Command string }
			if err := ssh.Unmarshal(req.Payload, &p); err != nil {
				_ = req.Reply(false, nil)
				continue
			}
			s.mu.Lock()
			fn := s.execFn
			s.mu.Unlock()
			if fn == nil {
				_ = req.Reply(false, nil)
				continue
			}
			_ = req.Reply(true, nil)
			go func(cmd string) {
				out, code := fn(cmd)
				if out != "" {
					_, _ = ch.Write([]byte(out))
				}
				_, _ = ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{code}))
				_ = ch.Close()
			}(p.Command)
		case "signal":
			// Signal requests are accepted and ignored by the fake shell; the
			// client closes the channel to stop a long command.
			_ = req.Reply(true, nil)
		case "subsystem":
			var p struct{ Name string }
			if err := ssh.Unmarshal(req.Payload, &p); err == nil && p.Name == "sftp" {
				_ = req.Reply(true, nil)
				s.mu.Lock()
				root := s.root
				s.mu.Unlock()
				var opts []sftp.ServerOption
				if root != "" {
					opts = append(opts, sftp.WithServerWorkingDirectory(root))
				}
				server, err := sftp.NewServer(ch, opts...)
				if err != nil {
					_ = ch.Close()
					return
				}
				_ = server.Serve()
				_ = server.Close()
				return
			}
			_ = req.Reply(false, nil)
		default:
			_ = req.Reply(false, nil)
		}
	}
}

func (s *testShell) sizes() (cols, rows int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cols, s.rows
}

// readUntil reads from r until cond holds or the deadline passes.
func readUntil(t *testing.T, r io.Reader, cond func(string) bool, timeout time.Duration) string {
	t.Helper()
	type result struct {
		text string
		err  error
	}
	done := make(chan result, 1)
	go func() {
		var sb strings.Builder
		buf := make([]byte, 256)
		for {
			if cond(sb.String()) {
				done <- result{text: sb.String()}
				return
			}
			n, err := r.Read(buf)
			if n > 0 {
				sb.Write(buf[:n])
			}
			if err != nil {
				done <- result{text: sb.String(), err: err}
				return
			}
		}
	}()
	select {
	case res := <-done:
		if !cond(res.text) {
			t.Fatalf("stream ended before condition held: %q (err=%v)", res.text, res.err)
		}
		return res.text
	case <-time.After(timeout):
		t.Fatalf("timed out waiting for output")
		return ""
	}
}

func TestDialSSHShellEchoAndResize(t *testing.T) {
	srv := startTestShell(t, "tester", "s3cret")
	conn, err := dialSSH("127.0.0.1", srv.port(), "tester", "s3cret", "", "", 5*time.Second)
	if err != nil {
		t.Fatalf("dialSSH: %v", err)
	}
	defer conn.Close()

	srv.mu.Lock()
	termName := srv.term
	srv.mu.Unlock()
	if termName != "xterm-256color" {
		t.Fatalf("pty term = %q, want xterm-256color", termName)
	}

	readUntil(t, conn, func(s string) bool { return strings.Contains(s, "welcome to test shell") }, 3*time.Second)

	if _, err := conn.Write([]byte("echo hi\r")); err != nil {
		t.Fatalf("write: %v", err)
	}
	got := readUntil(t, conn, func(s string) bool { return strings.Contains(s, "echo hi") }, 3*time.Second)
	if !strings.Contains(got, "echo hi") {
		t.Fatalf("shell output = %q, want echoed input", got)
	}

	if err := conn.Resize(120, 40); err != nil {
		t.Fatalf("resize: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		cols, rows := srv.sizes()
		if cols == 120 && rows == 40 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("remote pty size = %dx%d, want 120x40", cols, rows)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestDialSSHWrongPassword(t *testing.T) {
	srv := startTestShell(t, "tester", "s3cret")
	_, err := dialSSH("127.0.0.1", srv.port(), "tester", "wrong", "", "", 5*time.Second)
	if err == nil {
		t.Fatal("dialSSH succeeded with a wrong password")
	}
	if msg := describeSSHError(err); !strings.Contains(msg, "凭据被拒绝") {
		t.Fatalf("describeSSHError = %q", msg)
	}
}

func TestDialSSHConnectionRefused(t *testing.T) {
	// Grab a free port and close it so the dial is refused.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()

	_, err = dialSSH("127.0.0.1", port, "tester", "x", "", "", 3*time.Second)
	if err == nil {
		t.Fatal("dialSSH succeeded on a closed port")
	}
	if msg := describeSSHError(err); !strings.Contains(msg, "连接被拒绝") {
		t.Fatalf("describeSSHError = %q (raw: %v)", msg, err)
	}
}

// TestTerminalOverSSH runs the real terminal emulator (nsgo/ui/terminal's
// session) over the SSH connection and checks that the remote shell's
// output lands on its screen and typed input reaches the shell.
func TestTerminalOverSSH(t *testing.T) {
	srv := startTestShell(t, "tester", "s3cret")
	conn, err := dialSSH("127.0.0.1", srv.port(), "tester", "s3cret", "", "", 5*time.Second)
	if err != nil {
		t.Fatalf("dialSSH: %v", err)
	}
	term, err := bterm.New(bterm.Options{Conn: conn})
	if err != nil {
		_ = conn.Close()
		t.Skipf("terminal emulator unavailable: %v", err)
	}
	defer term.Close()

	term.Resize(100, 30)
	waitFor := func(cond func() bool, what string) {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for !cond() {
			if time.Now().After(deadline) {
				t.Fatalf("timed out waiting for %s; screen:\n%s", what, term.Text())
			}
			time.Sleep(15 * time.Millisecond)
		}
	}
	waitFor(func() bool { return strings.Contains(term.Text(), "welcome to test shell") }, "shell banner")
	if _, err := conn.Write([]byte("ls\r")); err != nil {
		t.Fatalf("write to shell: %v", err)
	}
	waitFor(func() bool { return strings.Contains(term.Text(), "ls") }, "typed command echoed")
}

// TestTerminalComponent drives the Terminal component itself: it starts with
// a placeholder asking for a password, raises OnReconnect when its login
// button is pressed, and mounts ui/terminal's view once a password connects
// it to the test shell.
func TestTerminalComponent(t *testing.T) {
	srv := startTestShell(t, "tester", "s3cret")

	var reconnects []string
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		return Terminal{
			Host:     "127.0.0.1",
			Port:     srv.port(),
			Username: "tester",
			Password: "s3cret",
			TestID:   "term",
			OnReconnect: func(reason string) {
				reconnects = append(reconnects, reason)
			},
		}
	}, nsgotest.Size(900, 560), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))

	deadline := time.Now().Add(5 * time.Second)
	for len(app.Query("id:term-screen")) == 0 {
		if time.Now().After(deadline) {
			t.Fatalf("terminal view never mounted; texts=%v", app.Texts())
		}
		app.Settle()
		time.Sleep(20 * time.Millisecond)
	}
	if len(reconnects) != 0 {
		t.Fatalf("OnReconnect called unexpectedly: %v", reconnects)
	}
}

func TestTerminalEnterKeepsOutput(t *testing.T) {
	r, out := io.Pipe()
	s := &terminalSession{PipeReader: r, done: make(chan struct{})}
	term, err := bterm.New(bterm.Options{Conn: s})
	if err != nil {
		t.Fatal(err)
	}
	defer term.Close()
	defer out.Close()
	s.attachTerm(term)
	go func() {
		// A saved cursor in the login banner must not be restored on disconnect.
		io.WriteString(out, "Linux server\x1b7 Debian x86_64\r\n\r\nWelcome to the server\r\n\r\nLast login: yesterday\r\nroot@server:~# ")
		if s.waitForEnter(out, "Session disconnected") {
			io.WriteString(out, "new login\r\n")
		}
	}()
	waitText := func(want string) {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for !strings.Contains(term.Text(), want) {
			if time.Now().After(deadline) {
				t.Fatalf("missing %q in %q", want, term.Text())
			}
			time.Sleep(time.Millisecond)
		}
	}
	waitText("[Press Enter to reconnect]")
	if !strings.Contains(term.Text(), "root@server:~#\n[Session disconnected]\n[Press Enter to reconnect]") {
		t.Fatalf("disconnect should follow the prompt on separate lines: %q", term.Text())
	}
	term.SendKey("enter")
	waitText("new login")
	text := term.Text()
	for _, line := range []string{"Linux server Debian x86_64", "Welcome to the server", "Last login: yesterday", "root@server:~#", "[Session disconnected]", "[Press Enter to reconnect]", "[Reconnecting…]", "new login"} {
		_, rest, ok := strings.Cut(text, line)
		if !ok {
			t.Fatalf("expected %q in order: %q", line, term.Text())
		}
		text = rest
	}
}

func TestTerminalSizeChangeEvent(t *testing.T) {
	srv := startTestShell(t, "tester", "s3cret")

	var mu sync.Mutex
	var sizes [][2]int
	var app *nsgotest.App
	next := func() ([2]int, bool) {
		mu.Lock()
		defer mu.Unlock()
		if len(sizes) == 0 {
			return [2]int{}, false
		}
		return sizes[len(sizes)-1], true
	}
	waitSize := func(cond func([2]int) bool) [2]int {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for {
			app.Settle()
			if size, ok := next(); ok && cond(size) {
				return size
			}
			if time.Now().After(deadline) {
				got, _ := next()
				t.Fatalf("terminal size never matched; last = %v", got)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	app = nsgotest.Start(t, func(cx *core.Scope) core.Node {
		return Terminal{
			Host:     "127.0.0.1",
			Port:     srv.port(),
			Username: "tester",
			Password: "s3cret",
			TestID:   "term",
			OnSizeChange: func(cols, rows int) {
				mu.Lock()
				sizes = append(sizes, [2]int{cols, rows})
				mu.Unlock()
			},
		}
	}, nsgotest.Size(900, 560), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))

	initial := waitSize(func(size [2]int) bool { return size[0] > 0 && size[1] > 0 })
	app.Resize(700, 420)
	resized := waitSize(func(size [2]int) bool { return size != initial })
	if resized[0] >= initial[0] || resized[1] >= initial[1] {
		t.Fatalf("size after shrinking = %v, want both dimensions smaller than %v", resized, initial)
	}
}

// TestTerminalSizeChangeWhenSiblingPanelUnmounts mirrors hiding the AI panel:
// the terminal's own window size never changes, only the sibling column in the
// row disappears, widening the terminal in place. Its grid, canvas and PTY
// winsize must follow without reconnecting SSH.
func TestTerminalSizeChangeWhenSiblingPanelUnmounts(t *testing.T) {
	srv := startTestShell(t, "tester", "s3cret")

	var mu sync.Mutex
	var sizes [][2]int
	var app *nsgotest.App
	var rootScope *core.Scope
	var toggle func()
	next := func() ([2]int, bool) {
		mu.Lock()
		defer mu.Unlock()
		if len(sizes) == 0 {
			return [2]int{}, false
		}
		return sizes[len(sizes)-1], true
	}
	waitSize := func(cond func([2]int) bool) [2]int {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for {
			app.Settle()
			if size, ok := next(); ok && cond(size) {
				return size
			}
			if time.Now().After(deadline) {
				got, _ := next()
				t.Fatalf("terminal size never matched; last = %v", got)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	app = nsgotest.Start(t, func(cx *core.Scope) core.Node {
		rootScope = cx
		shown := core.NewSignal(cx, true)
		toggle = func() { shown.Set(!shown.GetUntracked()) }
		return core.View{
			Style: core.Style{Direction: core.Row, Width: core.Pct(100), Height: core.Pct(100)},
			Children: []core.Node{
				core.View{
					StyleFunc: func() core.Style {
						if !shown.Get() {
							return core.Style{Width: core.Pt(0), Height: core.Pct(100)}
						}
						return core.Style{Width: core.Pt(372), Height: core.Pct(100)}
					},
				},
				Terminal{
					Host:     "127.0.0.1",
					Port:     srv.port(),
					Username: "tester",
					Password: "s3cret",
					TestID:   "term",
					OnSizeChange: func(cols, rows int) {
						mu.Lock()
						sizes = append(sizes, [2]int{cols, rows})
						mu.Unlock()
					},
				}.Render(cx),
			},
		}
	}, nsgotest.Size(900, 560), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))

	initial := waitSize(func(size [2]int) bool { return size[0] > 0 && size[1] > 0 })
	rootScope.Post(func() { toggle() })
	widened := waitSize(func(size [2]int) bool { return size[0] > initial[0] })
	if widened[1] != initial[1] {
		t.Fatalf("rows changed after hiding panel: %v -> %v", initial, widened)
	}
}

func TestTerminalComponentNeedsPassword(t *testing.T) {
	var reasons []string
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		return Terminal{
			Host:     "127.0.0.1",
			Port:     22,
			Username: "tester",
			Password: "",
			TestID:   "term",
			OnReconnect: func(reason string) {
				reasons = append(reasons, reason)
			},
		}
	}, nsgotest.Size(900, 560), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop}))

	app.WaitFor("id:term-status", 2*time.Second)
	if !strings.Contains(strings.Join(app.Texts(), "|"), "需要密码才能登录此会话") {
		t.Fatalf("placeholder texts = %v", app.Texts())
	}
	app.Press("id:term-login")
	app.Settle()
	if len(reasons) != 1 || reasons[0] != "password" {
		t.Fatalf("OnReconnect reasons = %v, want [password]", reasons)
	}
}

func TestSSHLatency(t *testing.T) {
	srv := startTestShell(t, "tester", "s3cret")
	conn, err := dialSSH("127.0.0.1", srv.port(), "tester", "s3cret", "", "", 5*time.Second)
	if err != nil {
		t.Fatalf("dialSSH: %v", err)
	}
	defer conn.Close()

	// Without a registered shell handle the probe reports the tab as offline.
	if _, err := sshLatency("tab-latency"); err == nil {
		t.Fatal("sshLatency on unregistered tab should fail")
	}

	handle := registerAIShell("tab-latency", conn, "127.0.0.1", srv.port(), "tester")
	if handle == nil {
		t.Fatal("registerAIShell returned nil")
	}
	defer unregisterAIShell("tab-latency", handle)

	ms, err := sshLatency("tab-latency")
	if err != nil {
		t.Fatalf("sshLatency: %v", err)
	}
	if ms < 0 || ms > 3000 {
		t.Fatalf("latency = %dms, out of plausible range", ms)
	}
}
