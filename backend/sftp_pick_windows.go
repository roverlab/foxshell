//go:build windows

package backend

import (
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	shell32                  = windows.NewLazySystemDLL("shell32.dll")
	ole32                    = windows.NewLazySystemDLL("ole32.dll")
	procSHBrowseForFolderW   = shell32.NewProc("SHBrowseForFolderW")
	procSHGetPathFromIDListW = shell32.NewProc("SHGetPathFromIDListW")
	procCoTaskMemFree        = ole32.NewProc("CoTaskMemFree")
)

const (
	bifReturnOnlyFSDirs = 0x0001
	bifNewDialogStyle   = 0x0040
)

// browseInfoW mirrors BROWSEINFOW from shlobj_core.h.
type browseInfoW struct {
	Owner          uintptr
	Root           uintptr
	DisplayName    *uint16
	Title          *uint16
	Flags          uint32
	Callback       uintptr
	CallbackData   uintptr
	Image          int32
}

func platformPickUploadFile() (string, error) {
	filter := []uint16{}
	filter = append(filter, utf16Z("所有文件 (*.*)\x00*.*")...)
	filter = append(filter, 0)
	title, err := windows.UTF16PtrFromString("选择要上传的文件")
	if err != nil {
		return "", err
	}
	buf := make([]uint16, 32768)
	var ofn openFileNameW
	ofn.StructSize = uint32(unsafe.Sizeof(ofn))
	ofn.Filter = &filter[0]
	ofn.Title = title
	ofn.File = &buf[0]
	ofn.MaxFile = uint32(len(buf))
	ofn.Flags = ofnFileMustExist | ofnPathMustExist | ofnHideReadOnly | ofnNoChangeDir

	r, _, _ := procGetOpenFileNameW.Call(uintptr(unsafe.Pointer(&ofn)))
	if r == 0 {
		code, _, _ := procCommDlgErr.Call()
		if code == 0 {
			return "", nil
		}
		return "", fmt.Errorf("无法打开文件选择框（错误码 %d）。", code)
	}
	return windows.UTF16ToString(buf), nil
}

func platformPickDirectory() (string, error) {
	title, err := windows.UTF16PtrFromString("选择下载位置")
	if err != nil {
		return "", err
	}
	display := make([]uint16, 260)
	var bi browseInfoW
	bi.Title = title
	bi.DisplayName = &display[0]
	bi.Flags = bifReturnOnlyFSDirs | bifNewDialogStyle
	pidl, _, _ := procSHBrowseForFolderW.Call(uintptr(unsafe.Pointer(&bi)))
	if pidl == 0 {
		// The shell folder picker has no structured cancel code; a null PIDL
		// means no folder was chosen (typically the user pressed Cancel).
		return "", nil
	}
	defer procCoTaskMemFree.Call(pidl)
	buf := make([]uint16, 32768)
	ok, _, _ := procSHGetPathFromIDListW.Call(pidl, uintptr(unsafe.Pointer(&buf[0])))
	if ok == 0 {
		return "", fmt.Errorf("无法读取所选文件夹的路径。")
	}
	return windows.UTF16ToString(buf), nil
}
