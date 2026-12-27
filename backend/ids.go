package backend

import (
	"github.com/google/uuid"
	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
)

// newUUID returns a fresh random UUID for app-generated entity ids. The TSX
// interface uses it for ids that are persisted locally (and therefore synced)
// so they stay globally unique across machines instead of being derived from
// display names or small per-list counters.
func newUUID() string {
	return uuid.NewString()
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"newUUID": newUUID,
	})
}
