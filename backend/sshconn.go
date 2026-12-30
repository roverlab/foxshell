package backend

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	ptyssh "golang.org/x/crypto/ssh/foxshell"
)

// sshConn adapts an SSH session's shell (run in a remote PTY) to the
// io.ReadWriteCloser the terminal emulator reads and writes, and tells the
// remote side the window size as the view changes.
type sshConn struct {
	client  *ptyssh.Client
	session *ptyssh.Session
	stdin   io.WriteCloser
	out     *io.PipeReader
	outW    *io.PipeWriter
	once    sync.Once
	wmu     sync.Mutex
	hookMu  sync.Mutex
	onOut   func([]byte)
	display *terminalOutputFilter
}

// Bulk transfers use the upstream 2 MiB SSH channel window.
func dialSSHClient(host string, port int, user, password, keyData, keyPass string, timeout time.Duration) (*ssh.Client, error) {
	auth, err := sshAuthMethods(password, keyData, keyPass)
	if err != nil {
		return nil, err
	}
	return dialAuthenticated(host, port, timeout, func(tcp net.Conn, addr string) (*ssh.Client, error) {
		sc, chans, reqs, err := ssh.NewClientConn(tcp, addr, &ssh.ClientConfig{
			User: user, Auth: auth, HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		})
		if err != nil {
			return nil, err
		}
		return ssh.NewClient(sc, chans, reqs), nil
	})
}

func dialAuthenticated[T any](host string, port int, timeout time.Duration, handshake func(net.Conn, string) (*T, error)) (*T, error) {
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	if port <= 0 {
		port = 22
	}
	addr := net.JoinHostPort(strings.TrimSpace(host), fmt.Sprintf("%d", port))

	tcp, err := net.DialTimeout("tcp", addr, timeout)
	if err != nil {
		return nil, err
	}
	// Bound the SSH handshake too: the dial timeout only covers TCP.
	_ = tcp.SetDeadline(time.Now().Add(timeout))
	client, err := handshake(tcp, addr)
	if err != nil {
		_ = tcp.Close()
		return nil, err
	}
	_ = tcp.SetDeadline(time.Time{})
	return client, nil
}

// sshAuthMethods builds the SSH auth list for exactly one credential: a
// configured key (raw PEM / OpenSSH text) means public-key auth only;
// otherwise password auth. No fallback is attempted — the session's login
// mode decides.
func sshAuthMethods(password, keyData, keyPass string) ([]ssh.AuthMethod, error) {
	if strings.TrimSpace(keyData) != "" {
		signer, err := parsePrivateKey([]byte(keyData), []byte(keyPass))
		if err != nil {
			return nil, errors.New(describeKeyError(err))
		}
		return []ssh.AuthMethod{ssh.PublicKeys(signer)}, nil
	}
	if strings.TrimSpace(password) != "" {
		return []ssh.AuthMethod{ssh.Password(password)}, nil
	}
	return nil, errors.New("没有可用的登录凭据：请配置密码或私钥。")
}

// dialSSH opens an SSH connection and starts the remote shell in a PTY,
// ready for the terminal emulator.
func dialSSH(host string, port int, user, password, keyData, keyPass string, timeout time.Duration) (*sshConn, error) {
	// Bound the server's send credit at channel open, before output can
	// accumulate in TCP or a downstream router. Do not throttle local reads.
	var auth ptyssh.AuthMethod
	switch {
	case strings.TrimSpace(keyData) != "":
		var signer ptyssh.Signer
		var err error
		if keyPass == "" {
			signer, err = ptyssh.ParsePrivateKey([]byte(keyData))
		} else {
			signer, err = ptyssh.ParsePrivateKeyWithPassphrase([]byte(keyData), []byte(keyPass))
		}
		if err != nil {
			return nil, errors.New(describeKeyError(err))
		}
		auth = ptyssh.PublicKeys(signer)
	case strings.TrimSpace(password) != "":
		auth = ptyssh.Password(password)
	default:
		return nil, errors.New("没有可用的登录凭据：请配置密码或私钥。")
	}
	client, err := dialAuthenticated(host, port, timeout, func(tcp net.Conn, addr string) (*ptyssh.Client, error) {
		sc, chans, reqs, err := ptyssh.NewClientConn(tcp, addr, &ptyssh.ClientConfig{
			User: user, Auth: []ptyssh.AuthMethod{auth}, HostKeyCallback: ptyssh.InsecureIgnoreHostKey(),
		})
		if err != nil {
			return nil, err
		}
		return ptyssh.NewClient(sc, chans, reqs), nil
	})
	if err != nil {
		return nil, err
	}

	session, err := client.NewSession()
	if err != nil {
		_ = client.Close()
		return nil, err
	}
	modes := ptyssh.TerminalModes{
		ptyssh.ECHO:          1,
		ptyssh.TTY_OP_ISPEED: 14400,
		ptyssh.TTY_OP_OSPEED: 14400,
	}
	if err := session.RequestPty("xterm-256color", 24, 80, modes); err != nil {
		_ = session.Close()
		_ = client.Close()
		return nil, err
	}
	stdin, err := session.StdinPipe()
	if err != nil {
		_ = session.Close()
		_ = client.Close()
		return nil, err
	}
	stdout, err := session.StdoutPipe()
	if err != nil {
		_ = session.Close()
		_ = client.Close()
		return nil, err
	}
	stderr, err := session.StderrPipe()
	if err != nil {
		_ = session.Close()
		_ = client.Close()
		return nil, err
	}
	if err := session.Shell(); err != nil {
		_ = session.Close()
		_ = client.Close()
		return nil, err
	}

	pr, pw := io.Pipe()
	c := &sshConn{client: client, session: session, stdin: stdin, out: pr, outW: pw, display: &terminalOutputFilter{}}
	// Merge stdout and stderr into one stream: the terminal has one screen.
	var wg sync.WaitGroup
	wg.Add(2)
	copyPump := func(r io.Reader) {
		defer wg.Done()
		buf := make([]byte, 32<<10)
		for {
			n, err := r.Read(buf)
			if n > 0 {
				raw := buf[:n]
				// Advance display state before the raw hook wakes the next command.
				shown := c.display.filter(raw)
				c.emitOutput(raw)
				if len(shown) > 0 {
					if _, werr := pw.Write(shown); werr != nil {
						return
					}
				}
			}
			if err != nil {
				return
			}
		}
	}
	go copyPump(stdout)
	go copyPump(stderr)
	go func() {
		wg.Wait()
		_ = pw.Close()
		_ = session.Wait()
		_ = client.Close()
	}()
	return c, nil
}

func (c *sshConn) Read(p []byte) (int, error) { return c.out.Read(p) }

func (c *sshConn) Write(p []byte) (int, error) {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	return c.stdin.Write(p)
}

// SetOutputHook registers a listener for raw PTY output; the AI assistant
// uses it to capture output of commands run in this terminal's shell.
func (c *sshConn) SetOutputHook(fn func([]byte)) {
	c.hookMu.Lock()
	c.onOut = fn
	c.hookMu.Unlock()
}

func (c *sshConn) emitOutput(p []byte) {
	c.hookMu.Lock()
	fn := c.onOut
	c.hookMu.Unlock()
	if fn != nil {
		fn(p)
	}
}

// ---- AI terminal marker filter ---------------------------------------------

// terminalOutputFilter strips the marker lines the AI command protocol prints
// into the terminal's PTY so the user never sees placeholder tokens. Only the
// terminal display stream passes through it; the AI capture hook reads raw
// output before filtering.
type terminalOutputFilter struct {
	mu      sync.Mutex
	buf     []byte
	begin   string
	end     string
	command string
	started bool
}

func (f *terminalOutputFilter) beginCommand(begin, end, command string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.begin, f.end, f.command = begin, end, command
	f.buf, f.started = nil, false
}

func (f *terminalOutputFilter) recoverCommand(begin string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.begin == begin {
		f.begin, f.end, f.command, f.buf = "", "", "", nil
	}
}

func (f *terminalOutputFilter) filter(p []byte) []byte {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.begin == "" {
		return p
	}
	f.buf = append(f.buf, p...)
	var out []byte
	if !f.started {
		idx := bytes.Index(f.buf, []byte(f.begin))
		if idx < 0 {
			f.retainPrefix(f.begin)
			return nil
		}
		f.buf = f.buf[idx+len(f.begin):]
		f.started = true
		if f.command != "" {
			cmd := strings.ReplaceAll(f.command, "\r\n", "\n")
			out = append(out, strings.ReplaceAll(cmd, "\n", "\r\n")+"\r\n"...)
		}
	}

	marker := f.end + " "
	idx := bytes.Index(f.buf, []byte(marker))
	if idx < 0 {
		keep := f.prefixLength(marker)
		if f.command != "" {
			out = append(out, f.buf[:len(f.buf)-keep]...)
		}
		f.retainPrefix(marker)
		return out
	}
	if f.command != "" {
		out = append(out, f.buf[:idx]...)
	}
	f.buf = f.buf[idx:]
	nl := bytes.IndexByte(f.buf, '\n')
	if nl < 0 {
		return out
	}
	if f.command == "" {
		// The probe used the already-visible prompt. Let the next prompt
		// redraw on that same line rather than appending to it.
		out = append(out, '\r', '\x1b', '[', 'K')
	}
	out = append(out, f.buf[nl+1:]...)
	f.begin, f.end, f.command, f.buf = "", "", "", nil
	return out
}

func (f *terminalOutputFilter) prefixLength(marker string) int {
	for n := min(len(f.buf), len(marker)-1); n > 0; n-- {
		if bytes.HasSuffix(f.buf, []byte(marker[:n])) {
			return n
		}
	}
	return 0
}

func (f *terminalOutputFilter) retainPrefix(marker string) {
	n := f.prefixLength(marker)
	f.buf = append(f.buf[:0], f.buf[len(f.buf)-n:]...)
}

// Resize tells the remote PTY the new grid size, as terminal.View does when
// its bounds change.
func (c *sshConn) Resize(cols, rows int) error {
	if cols <= 0 || rows <= 0 {
		return nil
	}
	return c.session.WindowChange(rows, cols)
}

func (c *sshConn) Close() error {
	c.once.Do(func() {
		_ = c.stdin.Close()
		_ = c.session.Close()
		_ = c.client.Close()
		_ = c.outW.CloseWithError(io.EOF)
		_ = c.out.CloseWithError(io.EOF)
	})
	return nil
}

// describeSSHError turns the common connection failures into a message a
// user can act on.
func describeSSHError(err error) string {
	if err == nil {
		return ""
	}
	if errors.Is(err, os.ErrDeadlineExceeded) {
		return "连接超时，请检查主机地址和网络。"
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return "连接超时，请检查主机地址和网络。"
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return "无法解析主机名，请检查主机地址。"
	}
	var opErr *net.OpError
	if errors.As(err, &opErr) && strings.Contains(opErr.Err.Error(), "refused") {
		return "连接被拒绝，请检查主机地址和端口。"
	}
	msg := err.Error()
	switch {
	case strings.Contains(msg, "unable to authenticate"):
		return "登录失败：凭据被拒绝，请检查用户名、密码或私钥。"
	case strings.Contains(msg, "connection refused"):
		return "连接被拒绝，请检查主机地址和端口。"
	case strings.Contains(msg, "no such host"):
		return "无法解析主机名，请检查主机地址。"
	case strings.Contains(msg, "i/o timeout"), strings.Contains(msg, "deadline exceeded"):
		return "连接超时，请检查主机地址和网络。"
	case strings.Contains(msg, "handshake failed"):
		return "SSH 握手失败：" + msg
	}
	return "连接失败：" + msg
}
