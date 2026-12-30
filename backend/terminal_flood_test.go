package backend

import (
	"bytes"
	"io"
	"net"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	bterm "github.com/nsgo-dev/nsgo/base/terminal"
	"golang.org/x/crypto/ssh"
)

func TestTerminalFloodCtrlC(t *testing.T) {
	testTerminalFloodCtrlC(t, false)
}

func TestTerminalFloodLimitedSSH(t *testing.T) {
	testTerminalFloodCtrlC(t, true)
}

// Queue encrypted server traffic before a 3 Mbit/s bottleneck. The reverse
// direction remains unthrottled, so Ctrl+C can overtake pending output.
func limitedSSHPort(t *testing.T, srv *testShell) int {
	t.Helper()
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		client, err := ln.Accept()
		if err != nil {
			return
		}
		defer client.Close()
		server, err := net.Dial("tcp", srv.ln.Addr().String())
		if err != nil {
			return
		}
		defer server.Close()
		go func() { io.Copy(server, client); server.Close() }()
		queue := make(chan []byte, 768)
		done := make(chan struct{})
		defer close(done)
		go func() {
			defer close(queue)
			for {
				p := make([]byte, 4096)
				n, err := server.Read(p)
				if n > 0 {
					select {
					case queue <- p[:n]:
					case <-done:
						return
					}
				}
				if err != nil {
					return
				}
			}
		}()
		var next time.Time
		for p := range queue {
			if now := time.Now(); now.After(next) {
				next = now
			}
			next = next.Add(time.Second * time.Duration(len(p)) / 375000)
			time.Sleep(time.Until(next))
			if _, err := client.Write(p); err != nil {
				return
			}
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port
}

func testTerminalFloodCtrlC(t *testing.T, limited bool) {
	t.Helper()
	srv := startTestShell(t, "tester", "s3cret")
	interrupted := make(chan byte, 1)
	srv.mu.Lock()
	srv.interactive = func(ch ssh.Channel) {
		stop := make(chan struct{})
		go func() {
			var key [1]byte
			if _, err := io.ReadFull(ch, key[:]); err == nil {
				interrupted <- key[0]
			}
			close(stop)
		}()
		block := bytes.Repeat([]byte("Hello World\r\n"), 2048)
		for {
			select {
			case <-stop:
				_, _ = io.WriteString(ch, "^C\r\nready$ ")
				return
			default:
				if _, err := ch.Write(block); err != nil {
					return
				}
			}
		}
	}
	srv.mu.Unlock()
	port := srv.port()
	if limited {
		port = limitedSSHPort(t, srv)
	}
	conn, err := dialSSH("127.0.0.1", port, "tester", "s3cret", "", "", 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	var raw atomic.Int64
	conn.SetOutputHook(func(p []byte) { raw.Add(int64(len(p))) })
	r, w := io.Pipe()
	bridge := newZmodemBridge(w, nil)
	s := &terminalSession{PipeReader: r, done: make(chan struct{}), conn: conn, bridge: bridge}
	term, err := bterm.New(bterm.Options{Conn: s})
	if err != nil {
		t.Fatal(err)
	}
	defer term.Close()
	defer w.Close()
	term.Resize(120, 36)
	go bridge.pump(conn)
	deadline := time.Now().Add(5 * time.Second)
	threshold := int64(4 << 20)
	if limited {
		threshold = 256 << 10
	}
	for raw.Load() < threshold {
		if time.Now().After(deadline) {
			t.Fatal("flood did not start")
		}
		time.Sleep(time.Millisecond)
	}
	before := raw.Load()
	start := time.Now()
	if !term.SendKey("ctrl+c") {
		t.Fatal("Ctrl+C not queued")
	}
	select {
	case key := <-interrupted:
		if key != 3 {
			t.Fatalf("received key %x", key)
		}
		t.Logf("SSH server received Ctrl+C after %s", time.Since(start))
	case <-time.After(2 * time.Second):
		t.Fatal("interrupt stalled")
	}
	for !strings.Contains(term.Text(), "ready$") {
		if time.Since(start) > 10*time.Second {
			t.Fatal("prompt stalled")
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Logf("prompt visible in emulator after %s; %d more bytes", time.Since(start), raw.Load()-before)
	if limited && time.Since(start) > time.Second {
		t.Fatal("prompt took longer than one second")
	}
}
