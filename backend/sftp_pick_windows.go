//go:build windows

package backend

import (
	"fmt"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	shell32                  = windows.NewLazySystemDLL("shell32.dll")
	ole32                    = windows.NewLazySystemDLL("ole32.dll")
	user32                   = windows.NewLazySystemDLL("user32.dll")
	procSHBrowseForFolderW   = shell32.NewProc("SHBrowseForFolderW")
	procSHGetPathFromIDListW = shell32.NewProc("SHGetPathFromIDListW")
	procCoTaskMemFree        = ole32.NewProc("CoTaskMemFree")
	procCoInitializeEx       = ole32.NewProc("CoInitializeEx")
	procCoUninitialize       = ole32.NewProc("CoUninitialize")
	procGetForegroundWindow  = user32.NewProc("GetForegroundWindow")
	procGetAncestor          = user32.NewProc("GetAncestor")
)

const (
	bifReturnOnlyFSDirs     = 0x0001
	bifNewDialogStyle       = 0x0040
	coinitApartmentThreaded = 0x0002
	gaRoot                  = 2
	sFalse                  = 0x1
	rpcEChangedMode         = 0x80010106
)

// browseInfoW mirrors BROWSEINFOW from shlobj_core.h.
type browseInfoW struct {
	Owner        uintptr
	Root         uintptr
	DisplayName  *uint16
	Title        *uint16
	Flags        uint32
	Callback     uintptr
	CallbackData uintptr
	Image        int32
}

// dialogOwnerWindow returns the foreground window's top-level handle so the
// system dialogs are owned by the window the user is looking at. An owned
// dialog is always stacked above its owner and does not disappear behind the
// main window when this binding runs on a background goroutine.
func dialogOwnerWindow() uintptr {
	hwnd, _, _ := procGetForegroundWindow.Call()
	if hwnd == 0 {
		return 0
	}
	if root, _, _ := procGetAncestor.Call(hwnd, gaRoot); root != 0 {
		return root
	}
	return hwnd
}

// comCall runs fn on a locked OS thread with COM initialized in the
// apartment-threaded model, which the shell dialogs require. Only an
// initialization made here is balanced with CoUninitialize.
func comCall(fn func() error) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hr, _, _ := procCoInitializeEx.Call(0, coinitApartmentThreaded)
	code := uint32(hr)
	if code != 0 && code != sFalse && code != rpcEChangedMode {
		return fmt.Errorf("无法初始化系统对话框（错误码 0x%08X）。", code)
	}
	if code == 0 || code == sFalse {
		defer procCoUninitialize.Call()
	}
	return fn()
}

func platformPickUploadFile() (string, error) {
	var picked string
	err := comCall(func() error {
		filter := []uint16{}
		filter = append(filter, utf16Z("所有文件 (*.*)\x00*.*")...)
		filter = append(filter, 0)
		title, err := windows.UTF16PtrFromString("选择要上传的文件")
		if err != nil {
			return err
		}
		buf := make([]uint16, 32768)
		var ofn openFileNameW
		ofn.StructSize = uint32(unsafe.Sizeof(ofn))
		ofn.Owner = dialogOwnerWindow()
		ofn.Filter = &filter[0]
		ofn.Title = title
		ofn.File = &buf[0]
		ofn.MaxFile = uint32(len(buf))
		ofn.Flags = ofnFileMustExist | ofnPathMustExist | ofnHideReadOnly | ofnNoChangeDir

		r, _, _ := procGetOpenFileNameW.Call(uintptr(unsafe.Pointer(&ofn)))
		if r == 0 {
			code, _, _ := procCommDlgErr.Call()
			if code == 0 {
				return nil
			}
			return fmt.Errorf("无法打开文件选择框（错误码 %d）。", code)
		}
		picked = windows.UTF16ToString(buf)
		return nil
	})
	if err != nil {
		return "", err
	}
	return picked, nil
}

func platformPickDirectory() (string, error) {
	var picked string
	err := comCall(func() error {
		title, err := windows.UTF16PtrFromString("选择下载位置")
		if err != nil {
			return err
		}
		display := make([]uint16, 260)
		var bi browseInfoW
		bi.Owner = dialogOwnerWindow()
		bi.Title = title
		bi.DisplayName = &display[0]
		bi.Flags = bifReturnOnlyFSDirs | bifNewDialogStyle
		pidl, _, _ := procSHBrowseForFolderW.Call(uintptr(unsafe.Pointer(&bi)))
		if pidl == 0 {
			// The shell folder picker has no structured cancel code; a null PIDL
			// means no folder was chosen (typically the user pressed Cancel).
			return nil
		}
		defer procCoTaskMemFree.Call(pidl)
		buf := make([]uint16, 32768)
		ok, _, _ := procSHGetPathFromIDListW.Call(pidl, uintptr(unsafe.Pointer(&buf[0])))
		if ok == 0 {
			return fmt.Errorf("无法读取所选文件夹的路径。")
		}
		picked = windows.UTF16ToString(buf)
		return nil
	})
	if err != nil {
		return "", err
	}
	return picked, nil
}
