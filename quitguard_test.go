package main

import (
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

// startQuitGuardApp mounts the real FoxShell UI headlessly and waits for its
// title bar, which means the Go quit guard and the tab-count sync have run.
func startQuitGuardApp(t *testing.T) *nsgotest.App {
	t.Helper()
	app := nsgotest.Start(t, Root, nsgotest.Environment(core.Environment{OS: core.OSMacOS, Idiom: core.IdiomDesktop, Locale: "zh-CN"}))
	app.WaitFor("id:titlebar", 5*time.Second)
	app.WaitFor("id:sidebar-brand", 5*time.Second)
	return app
}

func appHasText(app *nsgotest.App, substr string) bool {
	for _, text := range app.Texts() {
		if strings.Contains(text, substr) {
			return true
		}
	}
	return false
}

func TestQuitGuardWithoutTabsQuitsImmediately(t *testing.T) {
	app := startQuitGuardApp(t)
	app.RequestQuit(false)
	if app.Quits != 1 {
		t.Fatalf("Quits = %d, want 1 without open tabs", app.Quits)
	}
	if app.Exists("id:confirm-dialog") {
		t.Fatal("a confirmation dialog showed without open tabs")
	}
}

func TestQuitGuardForcedQuitBypassesConfirmation(t *testing.T) {
	app := startQuitGuardApp(t)
	setOpenTabCount(3)
	defer setOpenTabCount(0)
	app.RequestQuit(true)
	if app.Quits != 1 {
		t.Fatalf("Quits = %d, want 1 for a forced quit", app.Quits)
	}
	if app.Exists("id:confirm-dialog") {
		t.Fatal("a confirmation dialog showed for a forced quit")
	}
}

func TestQuitGuardPromptsWithTabsThenCancelsOrQuits(t *testing.T) {
	app := startQuitGuardApp(t)
	setOpenTabCount(2)
	defer setOpenTabCount(0)

	app.RequestQuit(false)
	app.WaitFor("id:confirm-dialog", 5*time.Second)
	if app.Quits != 0 {
		t.Fatalf("Quits = %d while the confirmation is pending", app.Quits)
	}
	if !appHasText(app, "已连接 2 个选项卡或正在进行工作。") || !appHasText(app, "关闭所有标签并结束程序？") {
		t.Fatalf("confirmation text missing; screen texts: %v", app.Texts())
	}

	// A second quit request while the dialog is open keeps the app running and
	// does not stack another prompt.
	app.RequestQuit(false)
	app.WaitFor("id:confirm-dialog", 5*time.Second)
	if app.Quits != 0 {
		t.Fatalf("Quits = %d after a repeated request while prompting", app.Quits)
	}

	// Cancel keeps the app and its tabs open.
	app.Press("id:confirm-cancel")
	app.WaitForGone("id:confirm-dialog", 5*time.Second)
	app.Settle()
	if app.Quits != 0 {
		t.Fatalf("Quits = %d after canceling", app.Quits)
	}

	// Closing again prompts again; confirming lets the quit proceed.
	app.RequestQuit(false)
	app.WaitFor("id:confirm-dialog", 5*time.Second)
	app.Press("id:confirm-ok")
	app.WaitUntil(5*time.Second, func() bool { return app.Quits == 1 })
}
