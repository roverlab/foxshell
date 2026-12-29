package backend

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strings"
	"unicode/utf8"

	"github.com/pkg/sftp"
)

// maxRemoteTextBytes caps the simple remote text editor. The whole document
// is kept in memory and mirrored by the TSX editor, so a small ceiling keeps
// accidental binary or log files from freezing the UI.
const maxRemoteTextBytes = 1 << 20

// SftpTextFile is the UTF-8 document returned by sftpReadText for editing.
type SftpTextFile struct {
	Path    string
	Content string
}

// resolveRemoteTarget turns a listed remote path or a user-typed relative
// path into a clean absolute path under the session's remote home.
func resolveRemoteTarget(sess *sftpSession, raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("远程路径不能为空。")
	}
	if !strings.HasPrefix(raw, "/") {
		raw = path.Join(sess.home, raw)
	}
	return path.Clean(raw), nil
}

// sftpReadText reads a remote text file for the simple editor. Only UTF-8
// content without NUL bytes up to maxRemoteTextBytes is accepted; anything
// else is reported instead of showing garbled binary data.
func sftpReadText(ctx context.Context, connID, remotePath string) (SftpTextFile, error) {
	if err := ctx.Err(); err != nil {
		return SftpTextFile{}, err
	}
	sess, err := lookupSftp(connID)
	if err != nil {
		return SftpTextFile{}, err
	}
	target, err := resolveRemoteTarget(sess, remotePath)
	if err != nil {
		return SftpTextFile{}, err
	}
	sess, info, err := sftpFirst(ctx, connID, sess, func(s *sftpSession) (os.FileInfo, error) { return s.sc.Stat(target) })
	if err != nil {
		return SftpTextFile{}, fmt.Errorf("无法读取远程文件 %s：%v", target, err)
	}
	if info.IsDir() {
		return SftpTextFile{}, fmt.Errorf("%s 是目录，无法作为文本编辑。", target)
	}
	if info.Size() > maxRemoteTextBytes {
		return SftpTextFile{}, fmt.Errorf("文件大小为 %d 字节，超过在线编辑上限（1 MB）。", info.Size())
	}
	f, err := sess.sc.Open(target)
	if err != nil {
		return SftpTextFile{}, fmt.Errorf("打开远程文件 %s 失败：%v", target, err)
	}
	data, readErr := io.ReadAll(io.LimitReader(f, maxRemoteTextBytes+1))
	closeErr := f.Close()
	if readErr != nil {
		return SftpTextFile{}, fmt.Errorf("读取远程文件 %s 失败：%v", target, readErr)
	}
	if closeErr != nil {
		return SftpTextFile{}, fmt.Errorf("读取远程文件 %s 失败：%v", target, closeErr)
	}
	if err := ctx.Err(); err != nil {
		return SftpTextFile{}, err
	}
	if len(data) > maxRemoteTextBytes {
		return SftpTextFile{}, errors.New("文件超过在线编辑上限（1 MB），无法打开。")
	}
	if bytes.IndexByte(data, 0) >= 0 || !utf8.Valid(data) {
		return SftpTextFile{}, errors.New("该文件不是 UTF-8 纯文本，暂不支持在线编辑。")
	}
	return SftpTextFile{Path: target, Content: string(data)}, nil
}

// sftpWriteText overwrites an existing remote file with the editor's UTF-8
// content and returns the number of bytes written.
func sftpWriteText(ctx context.Context, connID, remotePath, content string) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	sess, err := lookupSftp(connID)
	if err != nil {
		return 0, err
	}
	target, err := resolveRemoteTarget(sess, remotePath)
	if err != nil {
		return 0, err
	}
	if len(content) > maxRemoteTextBytes {
		return 0, errors.New("保存内容超过在线编辑上限（1 MB），未写入远程文件。")
	}
	sess, info, err := sftpFirst(ctx, connID, sess, func(s *sftpSession) (os.FileInfo, error) { return s.sc.Stat(target) })
	if err != nil {
		return 0, fmt.Errorf("无法读取远程文件 %s：%v", target, err)
	}
	if info.IsDir() {
		return 0, fmt.Errorf("%s 是目录，无法写入文本。", target)
	}
	f, err := sess.sc.OpenFile(target, os.O_WRONLY|os.O_TRUNC)
	if err != nil {
		return 0, fmt.Errorf("打开远程文件 %s 失败：%v", target, err)
	}
	n, copyErr := io.Copy(&ctxWriter{ctx: ctx, w: f}, strings.NewReader(content))
	closeErr := f.Close()
	if copyErr != nil {
		return int(n), fmt.Errorf("保存 %s 失败：%v", target, copyErr)
	}
	if closeErr != nil {
		return int(n), fmt.Errorf("保存 %s 失败：%v", target, closeErr)
	}
	return int(n), nil
}

// sftpDelete removes a remote file, symlink, or directory. Directories are
// removed recursively from their children upward; the root and the session's
// home directory are always refused.
func sftpDelete(ctx context.Context, connID, remotePath string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	sess, err := lookupSftp(connID)
	if err != nil {
		return err
	}
	target, err := resolveRemoteTarget(sess, remotePath)
	if err != nil {
		return err
	}
	if target == "/" || target == sess.home {
		return errors.New("不能删除远程根目录或当前用户的主目录。")
	}
	sess, info, err := sftpFirst(ctx, connID, sess, func(s *sftpSession) (os.FileInfo, error) { return s.sc.Lstat(target) })
	if err != nil {
		return fmt.Errorf("无法访问远程路径 %s：%v", target, err)
	}
	if target == sess.home {
		return errors.New("不能删除远程根目录或当前用户的主目录。")
	}
	if err := removeRemoteEntry(ctx, sess.sc, target, info); err != nil {
		return err
	}
	return nil
}

func removeRemoteEntry(ctx context.Context, sc *sftp.Client, target string, info os.FileInfo) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	// Lstat does not follow symlinks, so a link to a directory is removed as
	// a link instead of walking and deleting its target.
	if info.IsDir() {
		children, err := sc.ReadDir(target)
		if err != nil {
			return fmt.Errorf("无法读取远程目录 %s：%v", target, err)
		}
		for _, child := range children {
			childPath := path.Join(target, child.Name())
			childInfo, err := sc.Lstat(childPath)
			if err != nil {
				return fmt.Errorf("无法访问远程路径 %s：%v", childPath, err)
			}
			if err := removeRemoteEntry(ctx, sc, childPath, childInfo); err != nil {
				return err
			}
		}
		if err := sc.RemoveDirectory(target); err != nil {
			return fmt.Errorf("删除远程目录 %s 失败：%v", target, err)
		}
		return nil
	}
	if err := sc.Remove(target); err != nil {
		return fmt.Errorf("删除远程路径 %s 失败：%v", target, err)
	}
	return nil
}
