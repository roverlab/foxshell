package backend

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path"
	"path/filepath"
	goruntime "runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// fileTimeLayout is how listings show modification times, as Xftp does.
const fileTimeLayout = "2006/01/02 15:04"

// FileEntry is one row of a local or remote directory listing.
type FileEntry struct {
	Name     string
	Path     string
	Size     int64
	IsDir    bool
	IsLink   bool
	Modified string
}

// DirListing is a directory's contents, for either side of the SFTP window.
type DirListing struct {
	Path    string
	Parent  string
	Name    string
	Entries []FileEntry
}

// SftpConnectResult is what sftpOpen returns once the remote SFTP subsystem
// answers: the connection handle later calls use, and the initial listing.
type SftpConnectResult struct {
	ConnID  string
	Home    string
	Listing DirListing
}

// TransferResult reports what an upload or download moved.
type TransferResult struct {
	LocalPath  string
	RemotePath string
	Size       int64
	Files      int
}

type sftpSession struct {
	client  *ssh.Client
	sc      *sftp.Client
	home    string
	redial  func() (*sftpSession, error)
	retryMu sync.Mutex
}

var (
	sftpMu       sync.Mutex
	sftpSessions = map[string]*sftpSession{}
	sftpSeq      atomic.Uint64
	// sftpTestDelayMs is only ever set through the test-only binding in
	// testmock.go so UI tests can observe in-flight background transfers.
	sftpTestDelayMs atomic.Int64
)

func sftpTransferTestPause() {
	if ms := sftpTestDelayMs.Load(); ms > 0 {
		time.Sleep(time.Duration(ms) * time.Millisecond)
	}
}

func lookupSftp(connID string) (*sftpSession, error) {
	sftpMu.Lock()
	defer sftpMu.Unlock()
	sess := sftpSessions[connID]
	if sess == nil {
		return nil, errors.New("SFTP 连接已断开，请重新连接。")
	}
	return sess, nil
}

// sftpOpen dials the host with the same credentials as the shell session
// (private key text when keyData is set, password otherwise), starts the SFTP
// subsystem and lists the remote working directory.
func sftpOpen(ctx context.Context, host string, port int, username, password, keyData, keyPass string) (SftpConnectResult, error) {
	if err := ctx.Err(); err != nil {
		return SftpConnectResult{}, err
	}
	host = strings.TrimSpace(host)
	if host == "" {
		return SftpConnectResult{}, errors.New("主机地址不能为空。")
	}
	if port <= 0 {
		port = 22
	}
	username = strings.TrimSpace(username)
	if username == "" {
		username = "root"
	}
	dial := func() (*sftpSession, error) {
		return dialSftp(host, port, username, password, keyData, keyPass)
	}
	sess, err := dial()
	if err != nil {
		return SftpConnectResult{}, err
	}
	sess.redial = dial
	connID := fmt.Sprintf("sftp-%d", sftpSeq.Add(1))
	sftpMu.Lock()
	sftpSessions[connID] = sess
	sftpMu.Unlock()

	listing, err := remoteListing(ctx, sess, sess.home)
	if err != nil {
		sftpClose(connID)
		return SftpConnectResult{}, err
	}
	return SftpConnectResult{ConnID: connID, Home: sess.home, Listing: listing}, nil
}

func dialSftp(host string, port int, username, password, keyData, keyPass string) (*sftpSession, error) {
	client, err := dialSSHClient(host, port, username, password, keyData, keyPass, 15*time.Second)
	if err != nil {
		return nil, errors.New(describeSSHError(err))
	}
	sc, err := sftp.NewClient(client)
	if err != nil {
		_ = client.Close()
		return nil, fmt.Errorf("服务器未提供 SFTP 子系统：%v", err)
	}
	home, err := sc.Getwd()
	if err != nil || home == "" {
		home = "/"
	}
	return &sftpSession{client: client, sc: sc, home: path.Clean(home)}, nil
}

// Retry only the opening read of a user operation, never a mutation or partial transfer.
func sftpFirst[T any](ctx context.Context, id string, sess *sftpSession, read func(*sftpSession) (T, error)) (*sftpSession, T, error) {
	value, err := read(sess)
	if err == nil || ctx.Err() != nil || !(errors.Is(err, sftp.ErrSSHFxConnectionLost) || errors.Is(err, sftp.ErrSSHFxNoConnection) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrClosedPipe)) {
		return sess, value, err
	}
	next, err := sess.reconnect(ctx, id)
	if err != nil {
		return sess, value, err
	}
	value, err = read(next)
	return next, value, err
}

func (s *sftpSession) reconnect(ctx context.Context, id string) (*sftpSession, error) {
	// Concurrent operations on the same stale handle share one replacement.
	s.retryMu.Lock()
	defer s.retryMu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if current, err := lookupSftp(id); current != s {
		return current, err
	}
	next, err := s.redial()
	if err != nil {
		return nil, err
	}
	next.redial = s.redial
	sftpMu.Lock()
	if sftpSessions[id] != s { // Workspace closed while dialing.
		sftpMu.Unlock()
		next.close()
		return nil, errors.New("SFTP 连接已断开，请重新连接。")
	}
	sftpSessions[id] = next
	sftpMu.Unlock()
	s.close()
	return next, ctx.Err()
}

// sftpClose ends one SFTP connection; other connections stay open.
func sftpClose(connID string) {
	sftpMu.Lock()
	sess := sftpSessions[connID]
	delete(sftpSessions, connID)
	sftpMu.Unlock()
	if sess == nil {
		return
	}
	sess.close()
}

func (sess *sftpSession) close() {
	_ = sess.sc.Close()
	_ = sess.client.Close()
}

// sftpList returns the remote directory dir, its home when empty. A relative
// path resolves against the remote home directory.
func sftpList(ctx context.Context, connID, dir string) (DirListing, error) {
	if err := ctx.Err(); err != nil {
		return DirListing{}, err
	}
	sess, err := lookupSftp(connID)
	if err != nil {
		return DirListing{}, err
	}
	_, listing, err := sftpFirst(ctx, connID, sess, func(s *sftpSession) (DirListing, error) {
		return remoteListing(ctx, s, dir)
	})
	return listing, err
}

// maxSymlinkStatWorkers bounds concurrent Stat calls when resolving symlinks
// in a directory listing. Each Stat is a full SSH round trip, so running them
// in parallel avoids one RTT per link on high-latency connections.
const maxSymlinkStatWorkers = 8

func remoteListing(ctx context.Context, sess *sftpSession, dir string) (DirListing, error) {
	sc := sess.sc
	dir = strings.TrimSpace(dir)
	if dir == "" {
		dir = sess.home
	}
	if !strings.HasPrefix(dir, "/") {
		dir = path.Join(sess.home, dir)
	}
	dir = path.Clean(dir)
	// Go straight to ReadDir to save one round trip; only when it fails do we
	// Stat the target to keep the "file path lists its parent" behaviour.
	infos, err := sc.ReadDirContext(ctx, dir)
	if err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return DirListing{}, ctxErr
		}
		if fi, statErr := sc.Stat(dir); statErr == nil && !fi.IsDir() {
			dir = path.Dir(dir)
			infos, err = sc.ReadDirContext(ctx, dir)
		}
		if err != nil {
			return DirListing{}, fmt.Errorf("无法读取远程目录 %s：%w", dir, err)
		}
	}
	if err := ctx.Err(); err != nil {
		return DirListing{}, err
	}

	// Resolve symlink targets concurrently, writing to distinct indices.
	linkDirs := make([]bool, len(infos))
	links := make([]int, 0)
	for i, info := range infos {
		if info.Mode()&os.ModeSymlink != 0 {
			links = append(links, i)
		}
	}
	if len(links) > 0 {
		workers := maxSymlinkStatWorkers
		if len(links) < workers {
			workers = len(links)
		}
		jobs := make(chan int)
		var wg sync.WaitGroup
		for w := 0; w < workers; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for i := range jobs {
					if ctx.Err() != nil {
						return
					}
					if target, statErr := sc.Stat(path.Join(dir, infos[i].Name())); statErr == nil {
						linkDirs[i] = target.IsDir()
					}
				}
			}()
		}
		for _, i := range links {
			if ctx.Err() != nil {
				break
			}
			select {
			case jobs <- i:
			case <-ctx.Done():
			}
		}
		close(jobs)
		wg.Wait()
	}
	if err := ctx.Err(); err != nil {
		return DirListing{}, err
	}

	entries := make([]FileEntry, 0, len(infos))
	for i, info := range infos {
		name := info.Name()
		full := path.Join(dir, name)
		isLink := info.Mode()&os.ModeSymlink != 0
		isDir := info.IsDir()
		if isLink {
			isDir = linkDirs[i]
		}
		entries = append(entries, FileEntry{
			Name:     name,
			Path:     full,
			Size:     info.Size(),
			IsDir:    isDir,
			IsLink:   isLink,
			Modified: info.ModTime().Format(fileTimeLayout),
		})
	}
	sortEntries(entries)
	parent := ""
	if dir != "/" {
		parent = path.Dir(dir)
		if parent == "." {
			parent = "/"
		}
	}
	name := path.Base(dir)
	if dir == "/" {
		name = "/"
	}
	return DirListing{Path: dir, Parent: parent, Name: name, Entries: entries}, nil
}

// localHome is the local pane's starting directory: the current user's
// Desktop on Windows, Downloads on macOS, and the user's home directory on
// other systems. It is also where downloads land when no local directory is
// given.
func localHome() string {
	if dir := platformLocalDir(); dir != "" {
		return filepath.Clean(dir)
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		home = "."
	}
	return filepath.Clean(home)
}

// DroppedLocalFile is one file dropped onto the SFTP window from outside the
// app, resolved to its local path so the upload can read it.
type DroppedLocalFile struct {
	Name  string
	Path  string
	Size  int64
	IsDir bool
	Error string
}

// localFilePathFromURL turns a file: URL (the form OnFileDrop delivers) into
// a local path. On Windows a drive letter URL like file:///C:/a.txt becomes
// C:\a.txt, and a URL with a host is a UNC path.
func localFilePathFromURL(raw string, windows bool) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("无效的文件地址：%s", raw)
	}
	if u.Scheme == "" && u.Host == "" && u.Path != "" {
		return filepath.FromSlash(u.Path), nil
	}
	if u.Scheme != "file" {
		return "", fmt.Errorf("不支持的地址：%s", raw)
	}
	if u.Opaque != "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return "", fmt.Errorf("无效的文件地址：%s", raw)
	}
	p := u.Path
	if !strings.HasPrefix(p, "/") {
		return "", fmt.Errorf("文件地址不是绝对路径：%s", raw)
	}
	local := u.Host == "" || strings.EqualFold(u.Host, "localhost")
	if !windows {
		if !local {
			return "", fmt.Errorf("文件地址不在本机：%s", raw)
		}
		return p, nil
	}
	drive := len(p) >= 3 && p[2] == ':' && 'a' <= p[1]|0x20 && p[1]|0x20 <= 'z'
	switch {
	case drive && local:
		p = p[1:]
	case u.Host != "":
		p = "//" + u.Host + p
	}
	return strings.ReplaceAll(p, "/", `\`), nil
}

// localDroppedFiles resolves the file: URLs a drag-and-drop delivered to local
// paths and their basic metadata, for uploading them over SFTP.
func localDroppedFiles(uris []string) []DroppedLocalFile {
	windows := goruntime.GOOS == "windows"
	out := make([]DroppedLocalFile, 0, len(uris))
	for _, raw := range uris {
		p, err := localFilePathFromURL(raw, windows)
		if err != nil {
			out = append(out, DroppedLocalFile{Path: raw, Error: err.Error()})
			continue
		}
		p = filepath.Clean(p)
		f := DroppedLocalFile{Name: filepath.Base(p), Path: p}
		fi, err := os.Stat(p)
		if err != nil {
			f.Error = fmt.Sprintf("无法访问本地文件 %s：%v", p, err)
			out = append(out, f)
			continue
		}
		f.IsDir = fi.IsDir()
		f.Size = fi.Size()
		out = append(out, f)
	}
	return out
}

// localList returns the local directory dir, the platform default local
// directory (localHome) when empty.
func localList(dir string) (DirListing, error) {
	dir = strings.TrimSpace(dir)
	if dir == "" {
		dir = localHome()
	}
	dir = filepath.Clean(dir)
	fi, err := os.Stat(dir)
	if err != nil {
		return DirListing{}, fmt.Errorf("无法访问本地目录 %s：%v", dir, err)
	}
	if !fi.IsDir() {
		dir = filepath.Dir(dir)
	}
	des, err := os.ReadDir(dir)
	if err != nil {
		return DirListing{}, fmt.Errorf("无法读取本地目录 %s：%v", dir, err)
	}
	entries := make([]FileEntry, 0, len(des))
	for _, de := range des {
		info, err := de.Info()
		if err != nil {
			continue
		}
		full := filepath.Join(dir, de.Name())
		isLink := de.Type()&os.ModeSymlink != 0
		isDir := de.IsDir()
		if isLink {
			if target, err := os.Stat(full); err == nil {
				isDir = target.IsDir()
			}
		}
		entries = append(entries, FileEntry{
			Name:     de.Name(),
			Path:     full,
			Size:     info.Size(),
			IsDir:    isDir,
			IsLink:   isLink,
			Modified: info.ModTime().Format(fileTimeLayout),
		})
	}
	sortEntries(entries)
	parent := filepath.Dir(dir)
	if parent == dir {
		parent = ""
	}
	name := filepath.Base(dir)
	if parent == "" {
		name = dir
	}
	return DirListing{Path: dir, Parent: parent, Name: name, Entries: entries}, nil
}

// sortEntries puts directories first, then sorts both groups by name.
func sortEntries(entries []FileEntry) {
	sort.SliceStable(entries, func(i, j int) bool {
		a, b := entries[i], entries[j]
		if a.IsDir != b.IsDir {
			return a.IsDir
		}
		return strings.ToLower(a.Name) < strings.ToLower(b.Name)
	})
}

// sftpUpload copies a local file, or a local folder recursively, into the
// remote directory remoteDir.
func sftpUpload(ctx context.Context, connID, localPath, remoteDir string) (TransferResult, error) {
	if err := ctx.Err(); err != nil {
		return TransferResult{}, err
	}
	sess, err := lookupSftp(connID)
	if err != nil {
		return TransferResult{}, err
	}
	localPath = filepath.Clean(strings.TrimSpace(localPath))
	info, err := os.Stat(localPath)
	if err != nil {
		return TransferResult{}, fmt.Errorf("无法读取本地路径 %s：%v", localPath, err)
	}
	// Upload can start with a destructive Create, so check before writing.
	sess, _, err = sftpFirst(ctx, connID, sess, func(s *sftpSession) (string, error) { return s.sc.Getwd() })
	if err != nil {
		return TransferResult{}, err
	}
	remoteDir = strings.TrimSpace(remoteDir)
	if remoteDir == "" {
		remoteDir = sess.home
	}
	remoteDir = path.Clean(remoteDir)
	remoteBase := path.Join(remoteDir, filepath.Base(localPath))
	sc := sess.sc

	if !info.IsDir() {
		if info.Mode()&os.ModeSymlink != 0 {
			return TransferResult{}, fmt.Errorf("暂不支持上传符号链接：%s", localPath)
		}
		n, err := uploadFile(ctx, sc, localPath, remoteBase)
		if err != nil {
			return TransferResult{}, err
		}
		return TransferResult{LocalPath: localPath, RemotePath: remoteBase, Size: n, Files: 1}, nil
	}

	var total int64
	files := 0
	err = filepath.Walk(localPath, func(p string, fi os.FileInfo, werr error) error {
		if werr != nil {
			return werr
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		rel, err := filepath.Rel(localPath, p)
		if err != nil {
			return err
		}
		remotePath := remoteBase
		if rel != "." {
			remotePath = path.Join(remoteBase, filepath.ToSlash(rel))
		}
		if fi.IsDir() {
			if err := sc.MkdirAll(remotePath); err != nil {
				return fmt.Errorf("创建远程目录 %s 失败：%v", remotePath, err)
			}
			return nil
		}
		if !fi.Mode().IsRegular() {
			return nil
		}
		n, err := uploadFile(ctx, sc, p, remotePath)
		if err != nil {
			return err
		}
		total += n
		files++
		return nil
	})
	res := TransferResult{LocalPath: localPath, RemotePath: remoteBase, Size: total, Files: files}
	if err != nil {
		return res, fmt.Errorf("上传失败：%v", err)
	}
	return res, nil
}

func uploadFile(ctx context.Context, sc *sftp.Client, localPath, remotePath string) (int64, error) {
	in, err := os.Open(localPath)
	if err != nil {
		return 0, fmt.Errorf("打开本地文件 %s 失败：%v", localPath, err)
	}
	defer in.Close()
	if dir := path.Dir(remotePath); dir != "." && dir != "/" {
		if err := sc.MkdirAll(dir); err != nil {
			return 0, fmt.Errorf("创建远程目录 %s 失败：%v", dir, err)
		}
	}
	out, err := sc.Create(remotePath)
	if err != nil {
		return 0, fmt.Errorf("创建远程文件 %s 失败：%v", remotePath, err)
	}
	sftpTransferTestPause()
	n, copyErr := io.Copy(&ctxWriter{ctx: ctx, w: out}, in)
	closeErr := out.Close()
	if copyErr != nil {
		return n, fmt.Errorf("上传 %s 失败：%v", filepath.Base(localPath), copyErr)
	}
	if closeErr != nil {
		return n, fmt.Errorf("上传 %s 失败：%v", filepath.Base(localPath), closeErr)
	}
	return n, nil
}

// sftpDownload copies a remote file, or a remote folder recursively, into
// the local directory localDir.
func sftpDownload(ctx context.Context, connID, remotePath, localDir string) (TransferResult, error) {
	if err := ctx.Err(); err != nil {
		return TransferResult{}, err
	}
	sess, err := lookupSftp(connID)
	if err != nil {
		return TransferResult{}, err
	}
	remotePath = strings.TrimSpace(remotePath)
	if remotePath == "" {
		return TransferResult{}, errors.New("没有选择远程文件。")
	}
	if !strings.HasPrefix(remotePath, "/") {
		remotePath = path.Join(sess.home, remotePath)
	}
	remotePath = path.Clean(remotePath)
	sess, fi, err := sftpFirst(ctx, connID, sess, func(s *sftpSession) (os.FileInfo, error) { return s.sc.Stat(remotePath) })
	sc := sess.sc
	if err != nil {
		return TransferResult{}, fmt.Errorf("无法读取远程路径 %s：%v", remotePath, err)
	}
	localDir = strings.TrimSpace(localDir)
	if localDir == "" {
		localDir = localHome()
	}
	localDir = filepath.Clean(localDir)
	localBase := filepath.Join(localDir, path.Base(remotePath))

	if !fi.IsDir() {
		if err := os.MkdirAll(localDir, 0o755); err != nil {
			return TransferResult{}, fmt.Errorf("创建本地目录 %s 失败：%v", localDir, err)
		}
		n, err := downloadFile(ctx, sc, remotePath, localBase)
		if err != nil {
			return TransferResult{}, err
		}
		return TransferResult{LocalPath: localBase, RemotePath: remotePath, Size: n, Files: 1}, nil
	}

	var total int64
	files := 0
	var walk func(remote, local string) error
	walk = func(remote, local string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		info, err := sc.Stat(remote)
		if err != nil {
			return fmt.Errorf("无法读取远程路径 %s：%v", remote, err)
		}
		if !info.IsDir() {
			n, err := downloadFile(ctx, sc, remote, local)
			if err != nil {
				return err
			}
			total += n
			files++
			return nil
		}
		if err := os.MkdirAll(local, 0o755); err != nil {
			return fmt.Errorf("创建本地目录 %s 失败：%v", local, err)
		}
		children, err := sc.ReadDir(remote)
		if err != nil {
			return fmt.Errorf("无法读取远程目录 %s：%v", remote, err)
		}
		for _, child := range children {
			if err := walk(path.Join(remote, child.Name()), filepath.Join(local, child.Name())); err != nil {
				return err
			}
		}
		return nil
	}
	err = walk(remotePath, localBase)
	res := TransferResult{LocalPath: localBase, RemotePath: remotePath, Size: total, Files: files}
	if err != nil {
		return res, fmt.Errorf("下载失败：%v", err)
	}
	return res, nil
}

func downloadFile(ctx context.Context, sc *sftp.Client, remotePath, localPath string) (int64, error) {
	in, err := sc.Open(remotePath)
	if err != nil {
		return 0, fmt.Errorf("打开远程文件 %s 失败：%v", remotePath, err)
	}
	defer in.Close()
	if dir := filepath.Dir(localPath); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return 0, fmt.Errorf("创建本地目录 %s 失败：%v", dir, err)
		}
	}
	out, err := os.Create(localPath)
	if err != nil {
		return 0, fmt.Errorf("创建本地文件 %s 失败：%v", localPath, err)
	}
	sftpTransferTestPause()
	n, copyErr := io.Copy(&ctxWriter{ctx: ctx, w: out}, in)
	closeErr := out.Close()
	if copyErr != nil {
		return n, fmt.Errorf("下载 %s 失败：%v", path.Base(remotePath), copyErr)
	}
	if closeErr != nil {
		return n, fmt.Errorf("下载 %s 失败：%v", path.Base(remotePath), closeErr)
	}
	return n, nil
}

// ctxWriter checks for cancellation before each write so a transfer stops
// promptly when the app closes.
type ctxWriter struct {
	ctx context.Context
	w   io.Writer
}

func (c *ctxWriter) Write(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.w.Write(p)
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"localHome":         localHome,
		"localList":         localList,
		"localDroppedFiles": localDroppedFiles,
		"sftpOpen":          sftpOpen,
		"sftpClose":         sftpClose,
		"sftpList":          sftpList,
		"sftpUpload":        sftpUpload,
		"sftpDownload":      sftpDownload,
		"sftpDelete":        sftpDelete,
		"sftpReadText":      sftpReadText,
		"sftpWriteText":     sftpWriteText,
	})
}
