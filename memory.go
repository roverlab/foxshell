package main

import (
	"runtime/debug"
	"time"
)

// releaseIdleMemory gives heap pages freed after startup back to the OS once
// the first frame has settled. It deliberately sets no heap limit or GC
// target: startup memory is reduced at the source by the precompiled, split
// bundle, and this only returns pages the runtime already no longer uses.
func releaseIdleMemory() {
	time.AfterFunc(2500*time.Millisecond, debug.FreeOSMemory)
}
