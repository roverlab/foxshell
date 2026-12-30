package backend

import (
	"io"
	"testing"
	"time"
)

// A layout change in another tab or panel resizes every mounted terminal view.
// Background PTYs must keep that size pending so the shell is not sent a
// SIGWINCH whose prompt repaint would look like new output.
func TestTerminalBackgroundResizeWaitsForActivation(t *testing.T) {
	srv := startTestShell(t, "tester", "s3cret")
	conn, err := dialSSH("127.0.0.1", srv.port(), "tester", "s3cret", "", "", 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	r, w := io.Pipe()
	defer r.Close()
	defer w.Close()
	sess := &terminalSession{PipeReader: r, done: make(chan struct{}), conn: conn}

	size := func() (int, int) {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		return srv.cols, srv.rows
	}
	waitSize := func(wantCols, wantRows int) {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for {
			cols, rows := size()
			if cols == wantCols && rows == wantRows {
				return
			}
			if time.Now().After(deadline) {
				t.Fatalf("remote PTY size = %dx%d, want %dx%d", cols, rows, wantCols, wantRows)
			}
			time.Sleep(5 * time.Millisecond)
		}
	}

	// Layout changes while in the background stay local.
	if err := sess.Resize(100, 30); err != nil {
		t.Fatal(err)
	}
	time.Sleep(80 * time.Millisecond)
	if cols, rows := size(); cols != 80 || rows != 24 {
		t.Fatalf("background resize reached remote PTY: %dx%d", cols, rows)
	}

	// Switching to the tab flushes the newest pending grid.
	sess.setActive(true)
	waitSize(100, 30)

	// Resizes while active go straight to the remote PTY.
	if err := sess.Resize(120, 40); err != nil {
		t.Fatal(err)
	}
	waitSize(120, 40)

	// Leaving the tab stops forwarding again until it is activated.
	sess.setActive(false)
	if err := sess.Resize(90, 25); err != nil {
		t.Fatal(err)
	}
	time.Sleep(80 * time.Millisecond)
	if cols, rows := size(); cols != 120 || rows != 40 {
		t.Fatalf("background resize reached remote PTY: %dx%d", cols, rows)
	}
	sess.setActive(true)
	waitSize(90, 25)
}
