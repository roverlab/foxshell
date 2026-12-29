package backend

import (
	"context"
	"sync/atomic"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
)

// pickDirectoryOverride lets the test bindings answer the folder chooser
// without opening a system dialog. Production builds leave it nil.
var pickDirectoryOverride atomic.Pointer[func() (string, error)]

func setPickDirectoryOverride(fn func() (string, error)) {
	if fn == nil {
		pickDirectoryOverride.Store(nil)
		return
	}
	pickDirectoryOverride.Store(&fn)
}

// localPickUploadFile shows the system open-file dialog for the file manager's
// upload button. An empty string means the user cancelled.
func localPickUploadFile(ctx context.Context) (string, error) {
	return platformPickUploadFile()
}

// localPickDirectory shows the system folder chooser so a download can target
// a directory other than the one currently listed in the local pane.
func localPickDirectory(ctx context.Context) (string, error) {
	if fn := pickDirectoryOverride.Load(); fn != nil {
		return (*fn)()
	}
	return platformPickDirectory()
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"localPickUploadFile": localPickUploadFile,
		"localPickDirectory":  localPickDirectory,
	})
}
