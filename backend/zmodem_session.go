package backend

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"

	"foxshell/backend/zmodem"
)

// Terminal-side ZMODEM (rz/sz) support.
//
// A remote `rz` or `sz` prints a ZMODEM header into the PTY. The bridge sits
// between the SSH shell and the terminal emulator: while idle it forwards
// output to the terminal unchanged and remembers a few trailing bytes so a
// header split across reads is still recognised. Once a request is detected
// the protocol stream is handed to a transfer session; keyboard input is
// swallowed (Ctrl+C cancels) until the session ends, and any bytes read past
// the protocol are then returned to the terminal in order.
//
// lrzsz waits a bounded time for the client: rz re-sends ZRINIT for roughly
// 50 seconds and sz waits about 60 seconds after its ZFILE. The pickers run
// synchronously on the transfer goroutine; taking longer than these limits
// means the remote side may already have exited, so no bytes must be written
// (they would be fed to the shell as if typed).
const (
	zmodemUploadPatience   = 45 * time.Second
	zmodemDownloadPatience = 50 * time.Second

	// After a cancel sequence the remote rz/sz still needs a moment to exit.
	// Keep consuming its output and keep the keyboard gated until the flow has
	// been quiet for cancelDrainQuiet, with an overall cap.
	zmodemCancelDrainQuiet = 500 * time.Millisecond
	zmodemCancelDrainMax   = 3 * time.Second

	// If a session is slow to consume data, stop reading the shell once this
	// much is queued; SSH flow control makes the remote wait.
	zmodemMaxQueue = 4 << 20
)

var errZmodemDeclined = errors.New("没有选择")

var zmodemTransferSeq atomic.Int64

// zmodemBridges maps a tab key to the bridge of its mounted terminal so the
// UI's cancel button can find the active transfer.
var zmodemBridges sync.Map

// zmodemEvent is the JSON state streamed to the terminal's OnZmodem callback.
type zmodemEvent struct {
	ID         int64    `json:"id"`
	Kind       string   `json:"kind"` // "upload" (rz) or "download" (sz)
	Phase      string   `json:"phase"`
	Name       string   `json:"name"`
	Done       int64    `json:"done"`
	Total      int64    `json:"total"`
	FilesDone  int      `json:"filesDone"`
	FilesTotal int      `json:"filesTotal"`
	Speed      int64    `json:"speed"`
	Message    string   `json:"message,omitempty"`
	Folder     string   `json:"folder,omitempty"`
	Saved      []string `json:"saved,omitempty"`
	Skipped    []string `json:"skipped,omitempty"`
}

// zmodemShell is the byte stream the bridge pumps. *sshConn satisfies it.
type zmodemShell interface {
	io.ReadWriteCloser
}

type zmodemBridge struct {
	out     *io.PipeWriter
	onEvent func(zmodemEvent)

	// wmu orders writes of terminal output (normal chunks and leftovers).
	wmu sync.Mutex

	// mu only guards bookkeeping; never hold it while writing the terminal or
	// the shell, because the terminal emulator may write an answer back into
	// the shell from its read goroutine.
	mu      sync.Mutex
	space   *sync.Cond
	det     zmodem.Detector
	active  *zmodemSession
	readErr error
	closed  bool
}

type zmodemSession struct {
	kind    zmodem.Kind
	prefix  []byte
	started time.Time
	conn    zmodemShell
	ctx     context.Context
	cancel  context.CancelFunc
	notify  chan struct{}
	lost    atomic.Bool // the SSH connection ended mid-session

	// Protected by the bridge's mu.
	queue  [][]byte
	queued int
}

func newZmodemBridge(out *io.PipeWriter, onEvent func(zmodemEvent)) *zmodemBridge {
	b := &zmodemBridge{out: out, onEvent: onEvent}
	b.space = sync.NewCond(&b.mu)
	return b
}

func (b *zmodemBridge) emit(ev zmodemEvent) {
	if b.onEvent != nil {
		b.onEvent(ev)
	}
}

func signalZmodem(ch chan struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}

// attach resets the per-connection state before pumping a new SSH session.
func (b *zmodemBridge) attach() {
	b.mu.Lock()
	b.readErr = nil
	b.det.Reset()
	b.mu.Unlock()
}

// pump moves output from conn to the terminal, handing detected ZMODEM
// sessions their stream until the connection ends.
func (b *zmodemBridge) pump(conn zmodemShell) {
	readErr := error(io.ErrClosedPipe)
	defer func() { b.detach(conn, readErr) }()
	buf := make([]byte, 32*1024)
	for {
		n, err := conn.Read(buf)
		if n > 0 {
			if !b.deliver(conn, buf[:n]) {
				return
			}
		}
		if err != nil {
			readErr = err
			return
		}
	}
}

// chunk is borrowed until deliver returns. Only asynchronous transfers need a copy.
func (b *zmodemBridge) deliver(conn zmodemShell, chunk []byte) bool {
	b.mu.Lock()
	for !b.closed && b.active != nil && b.active.queued > zmodemMaxQueue {
		b.space.Wait()
	}
	if b.closed {
		b.mu.Unlock()
		return false
	}
	if s := b.active; s != nil {
		s.queue = append(s.queue, bytes.Clone(chunk))
		s.queued += len(chunk)
		signalZmodem(s.notify)
		b.mu.Unlock()
		return true
	}
	kind, show, prefix := b.det.Scan(chunk)
	if kind == 0 {
		b.mu.Unlock()
		return b.writeTerminal(chunk)
	}
	ctx, cancel := context.WithCancel(context.Background())
	s := &zmodemSession{
		kind:    kind,
		prefix:  bytes.Clone(prefix),
		started: time.Now(),
		conn:    conn,
		ctx:     ctx,
		cancel:  cancel,
		notify:  make(chan struct{}, 1),
	}
	b.active = s
	b.mu.Unlock()
	if show > 0 && !b.writeTerminal(chunk[:show]) {
		s.cancel()
		return false
	}
	go b.runTransfer(s)
	return true
}

func (b *zmodemBridge) writeTerminal(p []byte) bool {
	if len(p) == 0 {
		return true
	}
	b.wmu.Lock()
	defer b.wmu.Unlock()
	_, err := b.out.Write(p)
	return err == nil
}

// detach runs when the pump ends (EOF, error, or closed terminal). An active
// session is cancelled and unlinked immediately so data from a later
// connection can never be queued into a dead session.
func (b *zmodemBridge) detach(conn zmodemShell, readErr error) {
	b.mu.Lock()
	if b.active != nil && b.active.conn == conn {
		s := b.active
		b.active = nil
		b.readErr = readErr
		s.lost.Store(true)
		s.cancel()
		signalZmodem(s.notify)
	}
	b.space.Broadcast()
	b.mu.Unlock()
}

func (b *zmodemBridge) stream(s *zmodemSession, gateSend bool) zmodem.Stream {
	var send io.Writer = s.conn
	if gateSend {
		// The upload sender may be streaming a large file when the user
		// cancels; checking the context on every write makes Ctrl+C responsive
		// between acknowledgements. runUpload sends the cancel sequence itself
		// after Run returns.
		send = zmodemCtxWriter{ctx: s.ctx, w: s.conn}
	}
	return zmodem.Stream{
		Send: send,
		Recv: func(ctx context.Context) ([]byte, error) {
			for {
				if err := ctx.Err(); err != nil {
					return nil, err
				}
				b.mu.Lock()
				if len(s.queue) > 0 {
					chunk := s.queue[0]
					s.queue[0] = nil
					s.queue = s.queue[1:]
					s.queued -= len(chunk)
					b.space.Broadcast()
					b.mu.Unlock()
					return chunk, nil
				}
				err := b.readErr
				active := b.active == s
				b.mu.Unlock()
				if err != nil {
					return nil, err
				}
				if !active {
					return nil, zmodem.ErrCancelled
				}
				select {
				case <-s.notify:
				case <-ctx.Done():
					return nil, ctx.Err()
				}
			}
		},
	}
}

type zmodemCtxWriter struct {
	ctx context.Context
	w   io.Writer
}

func (w zmodemCtxWriter) Write(p []byte) (int, error) {
	if err := w.ctx.Err(); err != nil {
		return 0, err
	}
	return w.w.Write(p)
}

// handleInput reports whether the bytes were consumed by the active transfer.
// Any input other than Ctrl+C is dropped while a transfer runs.
func (b *zmodemBridge) handleInput(p []byte) bool {
	b.mu.Lock()
	s := b.active
	b.mu.Unlock()
	if s == nil {
		return false
	}
	if bytes.IndexByte(p, 0x03) >= 0 {
		s.cancel()
	}
	return true
}

func (b *zmodemBridge) cancelActive() {
	b.mu.Lock()
	s := b.active
	b.mu.Unlock()
	if s != nil {
		s.cancel()
	}
}

// shutdown is called when the terminal is disposed.
func (b *zmodemBridge) shutdown() {
	b.mu.Lock()
	b.closed = true
	if b.active != nil {
		b.active.cancel()
		signalZmodem(b.active.notify)
	}
	b.space.Broadcast()
	b.mu.Unlock()
}

// finish ends a session and returns bytes read beyond the protocol (and any
// queued chunks) to the terminal, in order. Abandoned sessions pass
// keepQueued=false: the queue then usually holds ZMODEM frames (for example
// repeated ZRINIT headers sent while the picker was open) that must not leak
// into the terminal.
func (b *zmodemBridge) finish(s *zmodemSession, leftover []byte, keepQueued bool) {
	b.wmu.Lock()
	defer b.wmu.Unlock()
	b.mu.Lock()
	if b.active != s {
		b.mu.Unlock()
		return
	}
	rest := s.queue
	s.queue = nil
	s.queued = 0
	b.active = nil
	b.det.Reset()
	b.space.Broadcast()
	b.mu.Unlock()
	if len(leftover) > 0 {
		_, _ = b.out.Write(leftover)
	}
	if !keepQueued {
		return
	}
	for _, chunk := range rest {
		_, _ = b.out.Write(chunk)
	}
}

// finishAbandoned drains the remote side until it goes quiet before handing
// the terminal back, so early keystrokes are not swallowed by an exiting rz/sz.
func (b *zmodemBridge) finishAbandoned(s *zmodemSession, leftover []byte) {
	go func() {
		b.discardQueue(s)
		drained := b.drainUntilQuiet(s)
		b.finish(s, append(leftover, drained...), false)
	}()
}

// discardQueue drops data received before the cancel took effect (usually
// in-flight ZMODEM frames) so that only output produced while the remote side
// exits reaches the terminal.
func (b *zmodemBridge) discardQueue(s *zmodemSession) {
	b.mu.Lock()
	if b.active == s {
		s.queue = nil
		s.queued = 0
		b.space.Broadcast()
	}
	b.mu.Unlock()
}

func (b *zmodemBridge) drainUntilQuiet(s *zmodemSession) []byte {
	stream := b.stream(s, false)
	deadline := time.Now().Add(zmodemCancelDrainMax)
	var drained []byte
	for {
		remain := time.Until(deadline)
		if remain <= 0 {
			break
		}
		quiet := zmodemCancelDrainQuiet
		if remain < quiet {
			quiet = remain
		}
		ctx, cancel := context.WithTimeout(context.Background(), quiet)
		chunk, err := stream.Recv(ctx)
		cancel()
		if err != nil {
			break
		}
		drained = append(drained, chunk...)
	}
	return drained
}

func (b *zmodemBridge) runTransfer(s *zmodemSession) {
	if s.kind == zmodem.Upload {
		b.runUpload(s)
		return
	}
	b.runDownload(s)
}

func (b *zmodemBridge) emitFinal(ev zmodemEvent, phase, message, folder string, saved, skipped []string) {
	ev.Phase = phase
	ev.Message = message
	ev.Folder = folder
	ev.Saved = saved
	ev.Skipped = skipped
	ev.Speed = 0
	b.emit(ev)
}

// ---- rz: local files -> remote ---------------------------------------------

func (b *zmodemBridge) runUpload(s *zmodemSession) {
	prog := newZmodemProgress(b, zmodemEvent{
		ID:    zmodemTransferSeq.Add(1),
		Kind:  "upload",
		Phase: "picking",
	})
	prog.send()

	paths, pickErr := pickZmodemUploadFiles()
	if time.Since(s.started) > zmodemUploadPatience {
		b.emitFinal(prog.ev, "error", "远端 rz 已不再等待，请重新运行 rz。", "", nil, nil)
		b.finish(s, nil, false)
		return
	}
	if pickErr == nil && len(paths) == 0 {
		pickErr = errZmodemDeclined
	}
	if pickErr != nil || s.ctx.Err() != nil {
		// The remote side is still waiting while the picker runs; once the
		// connection is gone no cancel sequence must be written to a new
		// shell, so only the local state is finished.
		if s.lost.Load() {
			b.emitFinal(prog.ev, "error", "上传失败：SSH 连接已断开。", "", nil, nil)
		} else if pickErr != nil && !errors.Is(pickErr, errZmodemDeclined) {
			b.emitFinal(prog.ev, "error", "无法选择上传文件："+pickErr.Error(), "", nil, nil)
		} else {
			b.emitFinal(prog.ev, "cancelled", "已取消上传。", "", nil, nil)
		}
		if !s.lost.Load() {
			_ = zmodem.Cancel(s.conn)
		}
		b.finishAbandoned(s, nil)
		return
	}

	var files []zmodem.File
	var skippedDirs []string
	var totalBytes int64
	for _, raw := range paths {
		p := strings.TrimSpace(raw)
		if p == "" {
			continue
		}
		info, statErr := os.Stat(p)
		if statErr != nil {
			b.emitFinal(prog.ev, "error", "无法读取上传文件："+statErr.Error(), "", nil, nil)
			_ = zmodem.Cancel(s.conn)
			b.finishAbandoned(s, nil)
			return
		}
		if info.IsDir() {
			skippedDirs = append(skippedDirs, info.Name())
			continue
		}
		if info.Size() >= 1<<32 {
			b.emitFinal(prog.ev, "error", "文件过大（ZMODEM 协议上限 4 GiB）："+info.Name(), "", nil, nil)
			_ = zmodem.Cancel(s.conn)
			b.finishAbandoned(s, nil)
			return
		}
		files = append(files, zmodem.File{
			FileInfo: zmodem.FileInfo{
				Name:    filepath.Base(p),
				Size:    info.Size(),
				ModTime: info.ModTime(),
				Mode:    info.Mode(),
			},
			Open: func() (io.ReadSeekCloser, error) { return os.Open(p) },
		})
		totalBytes += info.Size()
	}
	if len(files) == 0 {
		b.emitFinal(prog.ev, "error", "没有可上传的文件。", "", nil, nil)
		_ = zmodem.Cancel(s.conn)
		b.finishAbandoned(s, nil)
		return
	}

	prog.ev.Name = files[0].Name
	prog.ev.Total = totalBytes
	prog.ev.FilesTotal = len(files)
	prog.ev.Phase = "active"
	prog.send()

	indexByName := make(map[string]int, len(files))
	for i, f := range files {
		if _, exists := indexByName[f.Name]; !exists {
			indexByName[f.Name] = i
		}
	}
	var skipped []string
	var skippedMu sync.Mutex
	sender := &zmodem.Sender{
		Progress: func(info zmodem.FileInfo, done int64) {
			idx := indexByName[info.Name]
			var base int64
			for i := 0; i < idx && i < len(files); i++ {
				base += max(files[i].Size, 0)
			}
			prog.update(info.Name, base+done, totalBytes, idx, len(files))
		},
		Skipped: func(f zmodem.FileInfo) {
			skippedMu.Lock()
			skipped = append(skipped, f.Name)
			skippedMu.Unlock()
		},
	}
	leftover, err := sender.Run(s.ctx, b.stream(s, true), s.prefix, files)
	userCancelled := s.ctx.Err() != nil
	lost := s.lost.Load()
	s.cancel()
	if err != nil {
		if userCancelled {
			_ = zmodem.Cancel(s.conn)
		}
		b.finishAbandoned(s, leftover)
	} else {
		b.finish(s, leftover, true)
	}

	skippedMu.Lock()
	skippedCopy := append([]string(nil), skipped...)
	skippedMu.Unlock()
	ev := prog.ev
	phase := "done"
	var msg string
	switch {
	case err == nil:
		uploaded := len(files) - len(skippedCopy)
		if uploaded < 0 {
			uploaded = 0
		}
		ev.Done = ev.Total
		ev.FilesDone = len(files)
		if uploaded == 0 && len(skippedCopy) > 0 {
			msg = "远端已存在同名文件，未上传任何文件。"
			if len(skippedCopy) > 0 {
				msg += "已跳过：" + strings.Join(skippedCopy, "、")
			}
		} else {
			msg = fmt.Sprintf("已上传 %d 个文件", uploaded)
			if len(skippedCopy) > 0 {
				msg += fmt.Sprintf("；远端已存在而跳过 %d 个：%s", len(skippedCopy), strings.Join(skippedCopy, "、"))
			}
		}
		if len(skippedDirs) > 0 {
			msg += "（已跳过文件夹：" + strings.Join(skippedDirs, "、") + "）"
		}
	case lost:
		phase, msg = "error", "上传失败：SSH 连接已断开。"
	case userCancelled || errors.Is(err, context.Canceled) || errors.Is(err, zmodem.ErrCancelled):
		phase, msg = "cancelled", "已取消上传。"
	case errors.Is(err, zmodem.ErrTimeout):
		phase, msg = "error", "上传超时：远端长时间没有响应。"
	case errors.Is(err, zmodem.ErrRejected):
		phase, msg = "error", "上传失败：远端拒绝接收文件。"
	case errors.Is(err, zmodem.ErrCommandRefused):
		phase, msg = "error", "已拒绝远端要求在本机执行命令的请求。"
	case errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.ErrClosedPipe):
		phase, msg = "error", "上传失败：SSH 连接已断开。"
	default:
		phase, msg = "error", "上传失败："+err.Error()
	}
	b.emitFinal(ev, phase, msg, "", nil, skippedCopy)
}

// ---- sz: remote files -> local ---------------------------------------------

func (b *zmodemBridge) runDownload(s *zmodemSession) {
	prog := newZmodemProgress(b, zmodemEvent{
		ID:    zmodemTransferSeq.Add(1),
		Kind:  "download",
		Phase: "picking",
	})
	prog.send()

	var (
		dir      string
		saved    []string
		doneFile int
	)
	receiver := &zmodem.Receiver{
		Accept: func(info zmodem.FileInfo) (zmodem.Sink, error) {
			if s.ctx.Err() != nil {
				return nil, zmodem.ErrCancelled
			}
			if dir == "" {
				askedAt := time.Now()
				chosen, err := pickZmodemDownloadDir()
				if err != nil {
					return nil, fmt.Errorf("无法选择保存位置：%w", err)
				}
				if time.Since(askedAt) > zmodemDownloadPatience {
					return nil, zmodem.ErrAbandon
				}
				chosen = strings.TrimSpace(chosen)
				if chosen == "" {
					return nil, errZmodemDeclined
				}
				if st, statErr := os.Stat(chosen); statErr != nil || !st.IsDir() {
					return nil, errors.New("所选保存位置不是有效文件夹。")
				}
				dir = chosen
			}
			sink, err := newLocalZmodemSink(dir, info, func(path string) {
				saved = append(saved, path)
				doneFile++
			})
			if err != nil {
				return nil, err
			}
			prog.reset(info.Name)
			prog.ev.Total = info.Size
			prog.ev.FilesDone = doneFile
			prog.ev.FilesTotal = 0
			prog.ev.Phase = "active"
			prog.send()
			return sink, nil
		},
		Progress: func(info zmodem.FileInfo, done int64) {
			prog.update(info.Name, done, info.Size, doneFile, 0)
		},
	}
	leftover, err := receiver.Run(s.ctx, b.stream(s, false), s.prefix)
	cancelled := s.ctx.Err() != nil
	lost := s.lost.Load()
	s.cancel()
	if err != nil {
		b.finishAbandoned(s, leftover)
	} else {
		b.finish(s, leftover, true)
	}

	ev := prog.ev
	phase := "done"
	var msg string
	switch {
	case err == nil:
		if len(saved) > 0 {
			ev.FilesDone = len(saved)
			ev.Done = ev.Total
			msg = fmt.Sprintf("已接收 %d 个文件，保存到：%s", len(saved), dir)
		} else {
			msg = "接收完成。"
		}
	case lost:
		phase, msg = "error", "接收失败：SSH 连接已断开。"
	case errors.Is(err, errZmodemDeclined):
		phase, msg = "cancelled", "已取消接收。"
	case errors.Is(err, zmodem.ErrAbandon):
		phase, msg = "error", "远端 sz 已不再等待，请重新运行 sz。"
	case cancelled || errors.Is(err, zmodem.ErrCancelled) || errors.Is(err, context.Canceled):
		phase, msg = "cancelled", "已取消接收。"
	case errors.Is(err, zmodem.ErrTimeout):
		phase, msg = "error", "接收超时：远端长时间没有响应。"
	case errors.Is(err, zmodem.ErrCommandRefused):
		phase, msg = "error", "已拒绝远端要求在本机执行命令的请求。"
	case errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.ErrClosedPipe):
		phase, msg = "error", "接收失败：SSH 连接已断开。"
	default:
		phase, msg = "error", "接收失败："+err.Error()
	}
	b.emitFinal(ev, phase, msg, dir, saved, nil)
}

// ---- local sink -------------------------------------------------------------

// localZmodemSink writes into a hidden temporary file in the chosen folder
// and commits it under a non-existing name, so existing files are never
// overwritten and an aborted transfer leaves no partial file behind.
type localZmodemSink struct {
	f       *os.File
	tmp     string
	dir     string
	name    string
	modTime time.Time
	onSaved func(string)
	closed  bool
}

func newLocalZmodemSink(dir string, info zmodem.FileInfo, onSaved func(string)) (zmodem.Sink, error) {
	f, err := os.CreateTemp(dir, ".foxzmodem-*.part")
	if err != nil {
		return nil, fmt.Errorf("无法在保存位置创建文件：%w", err)
	}
	return &localZmodemSink{
		f:       f,
		tmp:     f.Name(),
		dir:     dir,
		name:    zmodemLocalFileName(info.Name),
		modTime: info.ModTime,
		onSaved: onSaved,
	}, nil
}

func (s *localZmodemSink) Write(p []byte) (int, error) { return s.f.Write(p) }

func (s *localZmodemSink) Commit() error {
	if s.closed {
		return nil
	}
	s.closed = true
	tmp := s.tmp
	if err := s.f.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	_ = os.Chmod(tmp, 0o644)
	if !s.modTime.IsZero() {
		_ = os.Chtimes(tmp, s.modTime, s.modTime)
	}
	final, err := s.commitPath(tmp)
	_ = os.Remove(tmp)
	if err != nil {
		return err
	}
	if s.onSaved != nil {
		s.onSaved(final)
	}
	return nil
}

func (s *localZmodemSink) commitPath(tmp string) (string, error) {
	ext := filepath.Ext(s.name)
	base := strings.TrimSuffix(s.name, ext)
	for i := 0; i < 10000; i++ {
		name := s.name
		if i > 0 {
			name = fmt.Sprintf("%s (%d)%s", base, i, ext)
		}
		final := filepath.Join(s.dir, name)
		err := os.Link(tmp, final)
		if err == nil {
			return final, nil
		}
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		// Filesystems without hard links: fall back to an exclusive copy so
		// an existing file still cannot be overwritten.
		if cerr := copyExclusive(tmp, final); cerr == nil {
			return final, nil
		} else if errors.Is(cerr, fs.ErrExist) {
			continue
		} else {
			return "", fmt.Errorf("无法保存文件：%w", cerr)
		}
	}
	return "", fmt.Errorf("保存位置已有过多同名文件，无法保存 %s。", s.name)
}

func copyExclusive(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	_, cerr := io.Copy(out, in)
	if closeErr := out.Close(); cerr == nil {
		cerr = closeErr
	}
	if cerr != nil {
		_ = os.Remove(dst)
		return cerr
	}
	return nil
}

func (s *localZmodemSink) Abort() {
	if s.closed {
		return
	}
	s.closed = true
	_ = s.f.Close()
	_ = os.Remove(s.tmp)
}

// zmodemLocalFileName keeps the sanitising done by the protocol package and
// also replaces characters Windows cannot store in a file name.
func zmodemLocalFileName(name string) string {
	name = zmodem.SafeName(name)
	name = strings.Map(func(r rune) rune {
		switch r {
		case '<', '>', ':', '"', '|', '?', '*':
			return '_'
		}
		return r
	}, name)
	name = strings.TrimRight(strings.TrimSpace(name), ". ")
	if name == "" || name == "." || name == ".." {
		return "未命名文件"
	}
	return name
}

// ---- progress events --------------------------------------------------------

type zmodemProgress struct {
	bridge    *zmodemBridge
	ev        zmodemEvent
	lastSent  time.Time
	speedAt   time.Time
	speedDone int64
	speed     int64
	lastFile  string
}

func newZmodemProgress(b *zmodemBridge, ev zmodemEvent) *zmodemProgress {
	return &zmodemProgress{bridge: b, ev: ev}
}

func (p *zmodemProgress) reset(name string) {
	p.lastFile = name
	p.ev.Name = name
	p.ev.Done = 0
	p.speed = 0
	p.speedAt = time.Time{}
	p.speedDone = 0
	p.lastSent = time.Time{}
}

func (p *zmodemProgress) send() {
	now := time.Now()
	p.lastSent = now
	p.ev.Speed = p.speed
	p.bridge.emit(p.ev)
}

func (p *zmodemProgress) update(name string, done, total int64, filesDone, filesTotal int) {
	now := time.Now()
	if name != p.lastFile {
		p.lastFile = name
		p.ev.Name = name
		p.speed = 0
		p.speedAt = time.Time{}
		p.speedDone = done
		p.lastSent = time.Time{}
	}
	p.ev.Done = done
	p.ev.Total = total
	p.ev.FilesDone = filesDone
	p.ev.FilesTotal = filesTotal
	if p.speedAt.IsZero() {
		p.speedAt = now
		p.speedDone = done
	} else if elapsed := now.Sub(p.speedAt); elapsed >= 400*time.Millisecond {
		if delta := done - p.speedDone; delta >= 0 {
			p.speed = int64(float64(delta) / elapsed.Seconds())
		} else {
			p.speed = 0
		}
		p.speedAt = now
		p.speedDone = done
	}
	if now.Sub(p.lastSent) >= 100*time.Millisecond {
		p.lastSent = now
		p.ev.Speed = p.speed
		p.ev.Phase = "active"
		p.bridge.emit(p.ev)
	}
}

// ---- bindings ---------------------------------------------------------------

func cancelTerminalTransfer(tabID string) {
	v, ok := zmodemBridges.Load(strings.TrimSpace(tabID))
	if !ok {
		return
	}
	v.(*zmodemBridge).cancelActive()
}

// emitZmodemEventForTest lets the TSX tests drive the terminal's transfer bar
// without a real remote rz/sz peer. Registered only in test binaries.
func emitZmodemEventForTest(tabID, raw string) {
	v, ok := zmodemBridges.Load(strings.TrimSpace(tabID))
	if !ok {
		return
	}
	var ev zmodemEvent
	if err := json.Unmarshal([]byte(raw), &ev); err != nil {
		return
	}
	v.(*zmodemBridge).emit(ev)
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"cancelTerminalTransfer": cancelTerminalTransfer,
	})
}
