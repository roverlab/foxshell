package backend

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
)

// Terminal appearance schemes are portable JSON documents, not secrets. The
// interface stores them with the other appearance preferences in Storage and
// uses these helpers only for explicit import/export through native dialogs.
const maxTerminalSchemeFileSize = 1 << 20

// Dialog seams keep file writing testable without opening native UI.
var (
	pickTerminalSchemePath = platformPickTerminalScheme
	saveTerminalSchemePath = platformSaveTerminalScheme
)

// localPickTerminalScheme shows the system open dialog and returns the chosen
// path ("" when cancelled). The context parameter makes the binding async.
func localPickTerminalScheme(ctx context.Context) (string, error) {
	return pickTerminalSchemePath()
}

// localReadTerminalScheme reads one exported scheme file. The limit keeps a
// mistaken large file from being loaded into the settings page.
func localReadTerminalScheme(path string) (string, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return "", errors.New("请选择要导入的配色方案文件。")
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("无法读取配色方案文件：%v", err)
	}
	if info.IsDir() {
		return "", errors.New("所选路径是一个目录，请选择配色方案文件。")
	}
	if info.Size() > maxTerminalSchemeFileSize {
		return "", errors.New("配色方案文件超过 1 MB，无法导入。")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("无法读取配色方案文件：%v", err)
	}
	return string(data), nil
}

// localSaveTerminalScheme asks for a destination, then writes the exported
// JSON as UTF-8. It returns the written path, or "" when the dialog is
// cancelled.
func localSaveTerminalScheme(ctx context.Context, defaultName, content string) (string, error) {
	if len(content) == 0 {
		return "", errors.New("没有可导出的配色内容。")
	}
	if len(content) > maxTerminalSchemeFileSize {
		return "", errors.New("配色内容超过 1 MB，无法导出。")
	}
	path, err := saveTerminalSchemePath(defaultName)
	if err != nil {
		return "", err
	}
	path = strings.TrimSpace(path)
	if path == "" {
		return "", nil // cancelled
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		return "", fmt.Errorf("无法写入配色方案文件：%v", err)
	}
	return path, nil
}
