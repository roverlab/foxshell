package backend

import (
	"strings"
	"testing"
)

func TestTerminalOutputFilterStripsAIMarkers(t *testing.T) {
	const begin, end = "__XS_AI_B_123__", "__XS_AI_E_123__"
	for _, tc := range []struct{ name, cmd, output, want string }{
		{"normal", "echo hello\necho world", "hello\r\n\r\nworld\r\n", "echo hello\r\necho world\r\nhello\r\n\r\nworld\r\n$ "},
		{"no output", "cd /tmp", "", "cd /tmp\r\n$ "},
		{"no trailing newline", "printf hello", "hello", "printf hello\r\nhello$ "},
		{"probe", "", "probe output\r\n", "\r\x1b[K$ "},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &terminalOutputFilter{}
			f.beginCommand(begin, end, tc.cmd)
			stream := "\x1b[?2004l\rprintf wrapper\r\n" + begin + tc.output + end + " 0 /tmp\r\n$ "
			var got strings.Builder
			for i := range len(stream) {
				got.Write(f.filter([]byte{stream[i]}))
			}
			if got.String() != tc.want {
				t.Fatalf("filtered = %q, want %q", got.String(), tc.want)
			}
			manual := "__XS_AI_E_123__ literal\r\n"
			if got := string(f.filter([]byte(manual))); got != manual {
				t.Fatalf("manual output changed: %q", got)
			}
		})
	}
}
