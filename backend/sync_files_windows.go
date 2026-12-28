//go:build windows

package backend

import (
	"fmt"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

func syncFileFilter() []uint16 {
	filter := []uint16{}
	filter = append(filter, utf16Z("FoxShell 配置文件 (*.json)\x00*.json")...)
	filter = append(filter, utf16Z("所有文件 (*.*)\x00*.*")...)
	return append(filter, 0)
}

func platformPickSyncFile() (string, error) {
	filter := syncFileFilter()
	title, err := windows.UTF16PtrFromString("导入配置")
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
		return "", fmt.Errorf("无法打开配置文件选择框（错误码 %d）。", code)
	}
	return windows.UTF16ToString(buf), nil
}

func platformSaveSyncFile(defaultName string) (string, error) {
	filter := syncFileFilter()
	title, err := windows.UTF16PtrFromString("导出配置")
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
		return "", fmt.Errorf("无法打开配置文件保存框（错误码 %d）。", code)
	}
	return windows.UTF16ToString(buf), nil
}
