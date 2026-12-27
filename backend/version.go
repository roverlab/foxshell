package backend

import (
	_ "embed"
	"fmt"
	"regexp"
	"strings"

	"github.com/nsgo-dev/nsgo-tsx/pkg/tsx"
)

// versionResource is the single source of truth for the application version.
// It is embedded into the binary at build time, so a release only edits this
// file; the release workflow stamps nsgo.yaml from it for packaging metadata.
//
//go:embed VERSION
var versionResource string

var appVersionPattern = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$`)

// parseAppVersion validates the embedded version resource. Surrounding
// whitespace (such as a trailing newline or CRLF) is ignored.
func parseAppVersion(raw string) string {
	version := strings.TrimSpace(raw)
	if !appVersionPattern.MatchString(version) {
		panic(fmt.Sprintf("backend/VERSION must contain a semantic version, got %q", version))
	}
	return version
}

// AppVersion is the application version embedded in sync files and shown on
// the About page. It is parsed once from the embedded VERSION resource.
var AppVersion = parseAppVersion(versionResource)

func appVersion() string {
	return AppVersion
}

func init() {
	tsx.RegisterFunctions("xshell", map[string]any{
		"appVersion": appVersion,
	})
}
