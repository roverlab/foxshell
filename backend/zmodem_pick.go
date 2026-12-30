package backend

import (
	"context"
	"sync/atomic"
)

// pickZmodemFilesOverride lets tests answer the multi-file chooser used by
// rz (ZMODEM upload) without opening a native dialog.
var pickZmodemFilesOverride atomic.Pointer[func() ([]string, error)]

func setPickZmodemFilesOverride(fn func() ([]string, error)) {
	if fn == nil {
		pickZmodemFilesOverride.Store(nil)
		return
	}
	pickZmodemFilesOverride.Store(&fn)
}

// pickZmodemUploadFiles shows the system open-file dialog with multi-select
// enabled. A nil or empty result means the user cancelled.
func pickZmodemUploadFiles() ([]string, error) {
	if fn := pickZmodemFilesOverride.Load(); fn != nil {
		return (*fn)()
	}
	return platformPickZmodemFiles()
}

// pickZmodemDownloadDir asks where an sz transfer should save its files. It
// shares the folder chooser (and its test seam) with the SFTP file manager.
func pickZmodemDownloadDir() (string, error) {
	return localPickDirectory(context.Background())
}
