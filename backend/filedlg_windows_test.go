//go:build windows

package backend

import (
	"testing"
	"unsafe"
)

func TestOpenFileNameWLayout(t *testing.T) {
	// GetOpenFileNameW validates StructSize against the C sizeof; a mismatch
	// silently fails the call. OPENFILENAMEW is 152 bytes on windows/amd64.
	if got := unsafe.Sizeof(openFileNameW{}); got != 152 {
		t.Fatalf("sizeof(openFileNameW) = %d, want 152", got)
	}
}

func TestUtf16ZKeepsInteriorNul(t *testing.T) {
	got := utf16Z("a\x00b")
	want := []uint16{'a', 0, 'b', 0}
	if len(got) != len(want) {
		t.Fatalf("utf16Z length = %d, want %d", len(got), len(want))
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("utf16Z[%d] = %d, want %d", i, got[i], want[i])
		}
	}
}
