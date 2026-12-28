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

// scheduleMemoryRelease returns already freed heap pages to the OS shortly
// after conversation content is unloaded. Calls are coalesced so switching or
// closing several tabs costs only one collection.
func scheduleMemoryRelease() {
	memoryRelease.Lock()
	defer memoryRelease.Unlock()
	if memoryRelease.timer != nil {
		return
	}
	memoryRelease.timer = time.AfterFunc(350*time.Millisecond, func() {
		memoryRelease.Lock()
		memoryRelease.timer = nil
		memoryRelease.Unlock()
		debug.FreeOSMemory()
	})
}
