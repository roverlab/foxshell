package backend

import "github.com/nsgo-dev/nsgo-tsx/pkg/tsx"

// AppVersion is the application version embedded in sync files and shown on
// the About page. Keep it in sync with nsgo.yaml's version.
const AppVersion = "0.1.0"

func appVersion() string {
	return AppVersion
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"appVersion": appVersion,
	})
}
