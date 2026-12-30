//go:build windows

package backend

import (
	"fmt"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	ofnAllowMultiSelect = 0x00000200
	ofnExplorer         = 0x00080000
)

// platformPickZmodemFiles shows the Win32 open-file dialog with multi-select
// for the rz upload flow. Cancellation is (nil, nil).
func platformPickZmodemFiles() ([]string, error) {
	var picked []string
	err := comCall(func() error {
		filter := []uint16{}
		filter = append(filter, utf16Z("所有文件 (*.*)\x00*.*")...)
		filter = append(filter, 0)
		title, err := windows.UTF16PtrFromString("选择要上传的文件")
		if err != nil {
			return err
		}
		buf := make([]uint16, 65536)
		var ofn openFileNameW
		ofn.StructSize = uint32(unsafe.Sizeof(ofn))
		ofn.Owner = dialogOwnerWindow()
		ofn.Filter = &filter[0]
		ofn.Title = title
		ofn.File = &buf[0]
		ofn.MaxFile = uint32(len(buf))
		ofn.Flags = ofnFileMustExist | ofnPathMustExist | ofnHideReadOnly | ofnNoChangeDir | ofnAllowMultiSelect | ofnExplorer

		r, _, _ := procGetOpenFileNameW.Call(uintptr(unsafe.Pointer(&ofn)))
		if r == 0 {
			code, _, _ := procCommDlgErr.Call()
			if code == 0 {
				return nil
			}
			return fmt.Errorf("无法打开文件选择框（错误码 %d）。", code)
		}
		picked = parseWindowsOpenFileList(buf)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return picked, nil
}

// parseWindowsOpenFileList decodes the multi-select OPENFILENAME buffer:
// with one selection it holds the full path; with several it holds the
// directory followed by each file name, entries separated by NUL.
func parseWindowsOpenFileList(buf []uint16) []string {
	var parts []string
	for i := 0; i < len(buf); {
		j := i
		for j < len(buf) && buf[j] != 0 {
			j++
		}
		if j == i {
			break
		}
		parts = append(parts, windows.UTF16ToString(buf[i:j]))
		i = j + 1
	}
	if len(parts) == 0 {
		return nil
	}
	if len(parts) == 1 {
		return parts
	}
	dir := parts[0]
	out := make([]string, 0, len(parts)-1)
	for _, name := range parts[1:] {
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		if filepath.IsAbs(name) {
			out = append(out, name)
			continue
		}
		out = append(out, filepath.Join(dir, name))
	}
	return out
}
