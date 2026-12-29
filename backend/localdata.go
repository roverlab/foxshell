package backend

import (
	"fmt"
	"os"
	"path/filepath"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
)

// localDataDir returns the directory holding the encrypted local stores and
// UI preferences. It is created on demand so the About page can always open
// it in the system file manager.
func localDataDir() (string, error) {
	base, err := configBaseDir()
	if err != nil {
		return "", err
	}
	return ensureLocalDataDir(base)
}

func ensureLocalDataDir(base string) (string, error) {
	dir := filepath.Join(base, appStorageDirName)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", fmt.Errorf("无法创建本地数据目录：%v", err)
	}
	return dir, nil
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"localDataDir": localDataDir,
	})
}
