//go:build windows

package backend

import (
	"fmt"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

var procGetSaveFileNameW = comdlg32.NewProc("GetSaveFileNameW")

const ofnOverwritePrompt = 0x2

func terminalSchemeFilter() []uint16 {
	filter := []uint16{}
	filter = append(filter, utf16Z("终端配色方案 (*.json)\x00*.json")...)
	filter = append(filter, utf16Z("所有文件 (*.*)\x00*.*")...)
	return append(filter, 0)
}

// platformPickTerminalScheme opens the native file picker for importing a
// terminal appearance JSON document. Cancellation is ("", nil).
func platformPickTerminalScheme() (string, error) {
	filter := terminalSchemeFilter()
	title, err := windows.UTF16PtrFromString("导入终端配色方案")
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
		return "", fmt.Errorf("无法打开配色方案选择框（错误码 %d）。", code)
	}
	return windows.UTF16ToString(buf), nil
}

// platformSaveTerminalScheme opens the native Save As dialog with a default
// .json filename. Cancellation is ("", nil).
func platformSaveTerminalScheme(defaultName string) (string, error) {
	filter := terminalSchemeFilter()
	title, err := windows.UTF16PtrFromString("导出终端配色方案")
	if err != nil {
		return "", err
	}
	defaultExt, err := windows.UTF16PtrFromString("json")
	if err != nil {
		return "", err
	}
	buf := make([]uint16, 32768)
	encoded := utf16.Encode([]rune(defaultName))
	if len(encoded) >= len(buf) {
		return "", fmt.Errorf("默认文件名过长")
	}
	copy(buf, encoded)
	var ofn openFileNameW
	ofn.StructSize = uint32(unsafe.Sizeof(ofn))
	ofn.Filter = &filter[0]
	ofn.Title = title
	ofn.File = &buf[0]
	ofn.MaxFile = uint32(len(buf))
	ofn.DefaultExt = defaultExt
	ofn.Flags = ofnOverwritePrompt | ofnPathMustExist | ofnHideReadOnly | ofnNoChangeDir

	r, _, _ := procGetSaveFileNameW.Call(uintptr(unsafe.Pointer(&ofn)))
	if r == 0 {
		code, _, _ := procCommDlgErr.Call()
		if code == 0 {
			return "", nil
		}
		return "", fmt.Errorf("无法打开配色方案保存框（错误码 %d）。", code)
	}
	return windows.UTF16ToString(buf), nil
}
