package main

import (
	"sync"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/desktop"
)

// quitGuard 在主窗口即将因用户操作而关闭或退出时，根据是否仍有打开的
// 终端标签页决定直接退出还是先让界面显示确认对话框。
//
// Go 侧只保存标签页数量与一次待回答的延迟退出请求；确认界面由 TSX 的
// App 组件绘制，用户选择后再通过 resolveQuitRequest 告诉 NSGo 继续退出
// 还是取消。强制退出（系统注销/关机等）永远不拦截。
type quitGuardState struct {
	mu       sync.Mutex
	tabs     int
	ask      func(int)
	pending  func(bool)
	prompted bool
}

var windowQuitGuard quitGuardState

// requestAppQuit asks to end the app the same way a Quit menu item does, so
// the quit guard gets to confirm first when tabs are still open.
func requestAppQuit(cx *core.Scope) {
	desktop.RequestQuit(cx)
}

// installQuitGuard is called once by the root App component. ask runs on the
// UI thread and shows the in-app confirmation dialog.
func installQuitGuard(cx *core.Scope, ask func(int)) {
	g := &windowQuitGuard
	g.mu.Lock()
	g.tabs = 0
	g.ask = ask
	g.pending = nil
	g.prompted = false
	g.mu.Unlock()
	desktop.OnQuitRequest(cx, g.onQuitRequest)
}

// setOpenTabCount keeps the guard in sync with the terminal tabs the UI holds.
func setOpenTabCount(n int) {
	if n < 0 {
		n = 0
	}
	g := &windowQuitGuard
	g.mu.Lock()
	g.tabs = n
	g.mu.Unlock()
}

// resolveQuitRequest answers the deferred quit request: true lets the app
// close, false keeps it running. Calling it with no pending request is a no-op.
func resolveQuitRequest(allow bool) {
	g := &windowQuitGuard
	g.mu.Lock()
	answer := g.pending
	g.pending = nil
	g.prompted = false
	g.mu.Unlock()
	if answer != nil {
		answer(allow)
	}
}

func (g *quitGuardState) onQuitRequest(q *desktop.QuitRequest) {
	if q.Forced() {
		return
	}
	g.mu.Lock()
	if g.tabs <= 0 || g.ask == nil {
		// Nothing open to lose: let the close/quit go ahead immediately.
		g.mu.Unlock()
		return
	}
	if g.prompted {
		// A confirmation is already showing; keep the app open instead of
		// stacking a second dialog over it.
		g.mu.Unlock()
		q.Cancel()
		return
	}
	g.prompted = true
	g.pending = q.Defer()
	count := g.tabs
	ask := g.ask
	g.mu.Unlock()
	ask(count)
}
