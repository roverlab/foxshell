package backend

import (
	"context"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
)

// localPickUploadFile shows the system open-file dialog for the file manager's
// upload button. An empty string means the user cancelled.
func localPickUploadFile(ctx context.Context) (string, error) {
	return platformPickUploadFile()
}

// localPickDirectory shows the system folder chooser so a download can target
// a directory other than the one currently listed in the local pane.
func localPickDirectory(ctx context.Context) (string, error) {
	return platformPickDirectory()
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"localPickUploadFile": localPickUploadFile,
		"localPickDirectory":  localPickDirectory,
	})
}
