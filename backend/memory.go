package backend

import (
	"runtime/debug"
	"sync"
	"time"
)

var memoryRelease = struct {
	sync.Mutex
	timer *time.Timer
}{}

// scheduleMemoryRelease returns the heap pages of the conversation that just
// became unreachable to the OS, after the new conversation has painted. Calls
// are coalesced and deliberately delayed so switching/new-chat animations and
// the first frame do not pay for a full collection.
func scheduleMemoryRelease() {
	memoryRelease.Lock()
	defer memoryRelease.Unlock()
	if memoryRelease.timer != nil {
		return
	}
	memoryRelease.timer = time.AfterFunc(500*time.Millisecond, func() {
		memoryRelease.Lock()
		memoryRelease.timer = nil
		memoryRelease.Unlock()
		debug.FreeOSMemory()
	})
}
