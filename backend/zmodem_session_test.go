package backend

import (
	"bytes"
	"context"
	"crypto/rand"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"foxshell/backend/zmodem"
)

// zmodemTestConn is one end of an in-memory terminal connection: bytes sent
// by the "remote" (toBridge) are read by the bridge pump, and bytes the bridge
// writes (fromBridge) are read by the remote zmodem.Stream.
type zmodemTestConn struct {
	toBridge   chan []byte
	fromBridge chan []byte
}

func (c *zmodemTestConn) Read(p []byte) (int, error) {
	b, ok := <-c.toBridge
	if !ok {
		return 0, io.EOF
	}
	return copy(p, b), nil
}

func (c *zmodemTestConn) Write(p []byte) (int, error) {
	c.fromBridge <- append([]byte(nil), p...)
	return len(p), nil
}

func (c *zmodemTestConn) Close() error { return nil }

type zmodemTestWriter func([]byte) (int, error)

func (f zmodemTestWriter) Write(p []byte) (int, error) { return f(p) }

func (c *zmodemTestConn) remoteStream() zmodem.Stream {
	return zmodem.Stream{
		Send: zmodemTestWriter(func(p []byte) (int, error) {
			c.toBridge <- append([]byte(nil), p...)
			return len(p), nil
		}),
		Recv: func(ctx context.Context) ([]byte, error) {
			select {
			case b := <-c.fromBridge:
				return b, nil
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		},
	}
}

type zmodemEventLog struct {
	mu    sync.Mutex
	all   []zmodemEvent
	final chan zmodemEvent
}

func newZmodemEventLog() *zmodemEventLog {
	return &zmodemEventLog{final: make(chan zmodemEvent, 8)}
}

func (l *zmodemEventLog) onEvent(ev zmodemEvent) {
	l.mu.Lock()
	l.all = append(l.all, ev)
	l.mu.Unlock()
	if ev.Phase == "done" || ev.Phase == "error" || ev.Phase == "cancelled" {
		select {
		case l.final <- ev:
		default:
		}
	}
}

func (l *zmodemEventLog) waitFinal(t *testing.T, timeout time.Duration) zmodemEvent {
	t.Helper()
	select {
	case ev := <-l.final:
		return ev
	case <-time.After(timeout):
		l.mu.Lock()
		all := append([]zmodemEvent(nil), l.all...)
		l.mu.Unlock()
		t.Fatalf("no final ZMODEM event within %v; events = %+v", timeout, all)
		return zmodemEvent{}
	}
}

type zmodemTerminalLog struct {
	mu      sync.Mutex
	buf     bytes.Buffer
	updated chan struct{}
}

func startZmodemTerminalReader(r *io.PipeReader) *zmodemTerminalLog {
	l := &zmodemTerminalLog{updated: make(chan struct{}, 1)}
	go func() {
		b := make([]byte, 4096)
		for {
			n, err := r.Read(b)
			if n > 0 {
				l.mu.Lock()
				l.buf.Write(b[:n])
				l.mu.Unlock()
				select {
				case l.updated <- struct{}{}:
				default:
				}
			}
			if err != nil {
				return
			}
		}
	}()
	return l
}

func (l *zmodemTerminalLog) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.String()
}

func (l *zmodemTerminalLog) waitContains(t *testing.T, want string, timeout time.Duration) string {
	t.Helper()
	deadline := time.After(timeout)
	for {
		got := l.String()
		if strings.Contains(got, want) {
			return got
		}
		select {
		case <-l.updated:
		case <-deadline:
			t.Fatalf("terminal output %q never contained %q", got, want)
			return got
		}
	}
}

func newZmodemTestRig(t *testing.T) (*zmodemTestConn, *zmodemBridge, *zmodemEventLog, *zmodemTerminalLog) {
	t.Helper()
	termR, termW := io.Pipe()
	termLog := startZmodemTerminalReader(termR)
	evLog := newZmodemEventLog()
	bridge := newZmodemBridge(termW, evLog.onEvent)
	conn := &zmodemTestConn{
		toBridge:   make(chan []byte, 4096),
		fromBridge: make(chan []byte, 4096),
	}
	t.Cleanup(func() {
		bridge.shutdown()
		close(conn.toBridge)
		_ = termW.Close()
		_ = termR.Close()
	})
	go func() {
		bridge.attach()
		bridge.pump(conn)
	}()
	return conn, bridge, evLog, termLog
}

func zmodemRandomBytes(t *testing.T, n int) []byte {
	t.Helper()
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return b
}

func zmodemFileFromPath(t *testing.T, path string) zmodem.File {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	return zmodem.File{
		FileInfo: zmodem.FileInfo{
			Name:    filepath.Base(path),
			Size:    info.Size(),
			ModTime: info.ModTime(),
			Mode:    info.Mode(),
		},
		Open: func() (io.ReadSeekCloser, error) { return os.Open(path) },
	}
}

// sz (remote sender) -> local receiver, through the terminal bridge.
func TestZmodemBridgeReceivesSzFiles(t *testing.T) {
	localDir := t.TempDir()
	remoteDir := t.TempDir()
	setPickDirectoryOverride(func() (string, error) { return localDir, nil })
	t.Cleanup(func() { setPickDirectoryOverride(nil) })
	conn, _, evLog, termLog := newZmodemTestRig(t)

	report := zmodemRandomBytes(t, 256*1024+5)
	note := []byte("hello zmodem\n第二行\n")
	if err := os.WriteFile(filepath.Join(remoteDir, "report.bin"), report, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(remoteDir, "note.txt"), note, 0o644); err != nil {
		t.Fatal(err)
	}
	// An existing local file keeps its contents; the received one is numbered.
	if err := os.WriteFile(filepath.Join(localDir, "report.bin"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	files := []zmodem.File{
		zmodemFileFromPath(t, filepath.Join(remoteDir, "report.bin")),
		zmodemFileFromPath(t, filepath.Join(remoteDir, "note.txt")),
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	remoteErr := make(chan error, 1)
	go func() {
		_, err := (&zmodem.Sender{}).Run(ctx, conn.remoteStream(), nil, files)
		remoteErr <- err
	}()

	ev := evLog.waitFinal(t, 15*time.Second)
	if err := <-remoteErr; err != nil {
		t.Fatalf("remote sz failed: %v", err)
	}
	if ev.Kind != "download" || ev.Phase != "done" {
		t.Fatalf("final event = %+v, want download/done", ev)
	}
	if ev.Folder != localDir || len(ev.Saved) != 2 {
		t.Fatalf("final event folder/saved = %q / %v", ev.Folder, ev.Saved)
	}
	if !strings.Contains(ev.Message, "已接收 2 个文件") {
		t.Fatalf("final message = %q", ev.Message)
	}
	if old, _ := os.ReadFile(filepath.Join(localDir, "report.bin")); string(old) != "old" {
		t.Fatalf("existing report.bin was overwritten: %q", old)
	}
	if got, _ := os.ReadFile(filepath.Join(localDir, "report (1).bin")); !bytes.Equal(got, report) {
		t.Fatalf("report (1).bin content mismatch: got %d bytes, want %d", len(got), len(report))
	}
	if got, _ := os.ReadFile(filepath.Join(localDir, "note.txt")); !bytes.Equal(got, note) {
		t.Fatalf("note.txt content mismatch: %q", got)
	}
	if leftovers, _ := filepath.Glob(filepath.Join(localDir, ".foxzmodem-*.part")); len(leftovers) != 0 {
		t.Fatalf("temporary files left behind: %v", leftovers)
	}

	// The terminal only sees normal output, before and after the transfer.
	conn.toBridge <- []byte("prompt$ ")
	if out := termLog.waitContains(t, "prompt$ ", 3*time.Second); out != "prompt$ " {
		t.Fatalf("terminal output was polluted by protocol data: %q", out)
	}
}

// rz (remote receiver) <- local sender, through the terminal bridge.
func TestZmodemBridgeUploadsRzFiles(t *testing.T) {
	localDir := t.TempDir()
	dataA := zmodemRandomBytes(t, 300*1024+1)
	dataB := []byte("第二个文件\n")
	pathA := filepath.Join(localDir, "a.bin")
	pathB := filepath.Join(localDir, "b.txt")
	if err := os.WriteFile(pathA, dataA, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(pathB, dataB, 0o644); err != nil {
		t.Fatal(err)
	}
	setPickZmodemFilesOverride(func() ([]string, error) { return []string{pathA, pathB}, nil })
	t.Cleanup(func() { setPickZmodemFilesOverride(nil) })

	conn, _, evLog, termLog := newZmodemTestRig(t)
	var mu sync.Mutex
	files := map[string][]byte{}
	receiver := &zmodem.Receiver{
		Accept: func(info zmodem.FileInfo) (zmodem.Sink, error) {
			return &memZmodemSink{mu: &mu, name: info.Name, files: files}, nil
		},
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	remoteErr := make(chan error, 1)
	go func() {
		_, err := receiver.Run(ctx, conn.remoteStream(), nil)
		remoteErr <- err
	}()

	ev := evLog.waitFinal(t, 15*time.Second)
	if err := <-remoteErr; err != nil {
		t.Fatalf("remote rz failed: %v", err)
	}
	if ev.Kind != "upload" || ev.Phase != "done" {
		t.Fatalf("final event = %+v, want upload/done", ev)
	}
	if ev.FilesDone != 2 || ev.FilesTotal != 2 {
		t.Fatalf("final file counts = %d/%d, want 2/2", ev.FilesDone, ev.FilesTotal)
	}
	if !strings.Contains(ev.Message, "已上传 2 个文件") {
		t.Fatalf("final message = %q", ev.Message)
	}
	mu.Lock()
	gotA, okA := files["a.bin"]
	gotB, okB := files["b.txt"]
	mu.Unlock()
	if !okA || !bytes.Equal(gotA, dataA) {
		t.Fatalf("a.bin mismatch: present=%v got=%d want=%d", okA, len(gotA), len(dataA))
	}
	if !okB || !bytes.Equal(gotB, dataB) {
		t.Fatalf("b.txt mismatch: present=%v got=%q", okB, gotB)
	}
	conn.toBridge <- []byte("prompt$ ")
	if out := termLog.waitContains(t, "prompt$ ", 3*time.Second); out != "prompt$ " {
		t.Fatalf("terminal output was polluted by protocol data: %q", out)
	}
}

type memZmodemSink struct {
	mu    *sync.Mutex
	name  string
	files map[string][]byte
	buf   bytes.Buffer
}

func (s *memZmodemSink) Write(p []byte) (int, error) { return s.buf.Write(p) }

func (s *memZmodemSink) Commit() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.files[s.name] = append([]byte(nil), s.buf.Bytes()...)
	return nil
}

func (s *memZmodemSink) Abort() {}

// While the file picker is open, keystrokes are gated; Ctrl+C cancels and
// keyboard input returns to the shell once the remote side has been drained.
func TestZmodemBridgeCancelWhileChoosingFilesGatesInput(t *testing.T) {
	conn, bridge, evLog, termLog := newZmodemTestRig(t)
	picked := make(chan struct{})
	release := make(chan struct{}, 1)
	setPickZmodemFilesOverride(func() ([]string, error) {
		close(picked)
		<-release
		return []string{filepath.Join(t.TempDir(), "late.bin")}, nil
	})
	t.Cleanup(func() {
		select {
		case release <- struct{}{}:
		default:
		}
		setPickZmodemFilesOverride(nil)
	})

	receiver := &zmodem.Receiver{Accept: func(zmodem.FileInfo) (zmodem.Sink, error) {
		return &memZmodemSink{mu: new(sync.Mutex), name: "x", files: map[string][]byte{}}, nil
	}}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	remoteDone := make(chan error, 1)
	go func() {
		_, err := receiver.Run(ctx, conn.remoteStream(), nil)
		remoteDone <- err
	}()

	select {
	case <-picked:
	case <-time.After(5 * time.Second):
		t.Fatal("upload picker was never opened for remote rz")
	}
	if !bridge.handleInput([]byte("ls\r")) {
		t.Fatal("keyboard input should be consumed while a transfer is active")
	}
	select {
	case b := <-conn.fromBridge:
		t.Fatalf("keystrokes leaked to the remote shell: %q", b)
	default:
	}
	// A repeated ZRINIT header arriving while the picker is open is queued as
	// protocol data; aborting must not dump it into the terminal.
	conn.toBridge <- []byte("**\x18B0100000023be50\r\x8a\x11")
	time.Sleep(30 * time.Millisecond)
	if !bridge.handleInput([]byte{0x03}) {
		t.Fatal("Ctrl+C should be consumed to cancel the transfer")
	}
	release <- struct{}{}

	ev := evLog.waitFinal(t, 8*time.Second)
	if ev.Kind != "upload" || ev.Phase != "cancelled" {
		t.Fatalf("final event = %+v, want upload/cancelled", ev)
	}
	select {
	case <-remoteDone:
	case <-time.After(5 * time.Second):
		t.Fatal("remote rz did not exit after cancel")
	}
	deadline := time.Now().Add(6 * time.Second)
	for {
		bridge.mu.Lock()
		active := bridge.active
		bridge.mu.Unlock()
		if active == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("bridge never released the cancelled session")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if bridge.handleInput([]byte("ls\r")) {
		t.Fatal("keyboard input should reach the shell again after the transfer")
	}
	conn.toBridge <- []byte("prompt$ ")
	if out := termLog.waitContains(t, "prompt$ ", 3*time.Second); out != "prompt$ " {
		t.Fatalf("terminal output after cancel = %q", out)
	}
}

func TestLocalZmodemSinkAvoidsOverwriteAndCleansUp(t *testing.T) {
	dir := t.TempDir()
	existing := filepath.Join(dir, "report.bin")
	if err := os.WriteFile(existing, []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	var saved string
	sink, err := newLocalZmodemSink(dir, zmodem.FileInfo{
		Name:    "report.bin",
		Size:    3,
		ModTime: time.Unix(1700000000, 0),
	}, func(path string) { saved = path })
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sink.Write([]byte("new")); err != nil {
		t.Fatal(err)
	}
	if err := sink.Commit(); err != nil {
		t.Fatal(err)
	}
	wantSaved := filepath.Join(dir, "report (1).bin")
	if saved != wantSaved {
		t.Fatalf("saved path = %q, want %q", saved, wantSaved)
	}
	if old, _ := os.ReadFile(existing); string(old) != "old" {
		t.Fatalf("existing file overwritten: %q", old)
	}
	if got, _ := os.ReadFile(wantSaved); string(got) != "new" {
		t.Fatalf("committed content = %q, want new", got)
	}
	if info, err := os.Stat(wantSaved); err != nil || !info.ModTime().Equal(time.Unix(1700000000, 0)) {
		t.Fatalf("mod time = %v err=%v, want 1700000000", info, err)
	}

	aborted, err := newLocalZmodemSink(dir, zmodem.FileInfo{Name: "partial.bin"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := aborted.Write([]byte("half")); err != nil {
		t.Fatal(err)
	}
	aborted.Abort()
	if _, err := os.Stat(filepath.Join(dir, "partial.bin")); !os.IsNotExist(err) {
		t.Fatalf("aborted transfer left the final file behind: %v", err)
	}
	if leftovers, _ := filepath.Glob(filepath.Join(dir, ".foxzmodem-*.part")); len(leftovers) != 0 {
		t.Fatalf("temporary files left behind: %v", leftovers)
	}
	if got := zmodemLocalFileName("a:b?.txt"); got != "a_b_.txt" {
		t.Fatalf("zmodemLocalFileName replaced wrong: %q", got)
	}
}
