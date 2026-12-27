//go:build windows

package backend

import (
	"fmt"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	comdlg32             = windows.NewLazySystemDLL("comdlg32.dll")
	procGetOpenFileNameW = comdlg32.NewProc("GetOpenFileNameW")
	procCommDlgErr       = comdlg32.NewProc("CommDlgExtendedError")
)

const (
	ofnHideReadOnly  = 0x4
	ofnNoChangeDir   = 0x8
	ofnPathMustExist = 0x800
	ofnFileMustExist = 0x1000
)

// openFileNameW mirrors the Win32 OPENFILENAMEW struct; the field layout must
// match the amd64 C layout exactly (unsafe.Sizeof is asserted at runtime).
type openFileNameW struct {
	StructSize      uint32
	Owner           uintptr
	Instance        uintptr
	Filter          *uint16
	CustomFilter    *uint16
	MaxCustomFilter uint32
	FilterIndex     uint32
	File            *uint16
	MaxFile         uint32
	FileTitle       *uint16
	MaxFileTitle    uint32
	InitialDir      *uint16
	Title           *uint16
	Flags           uint32
	FileOffset      uint16
	FileExtension   uint16
	DefaultExt      *uint16
	CustData        uintptr
	Hook            uintptr
	TemplateName    *uint16
	// PVReserved / DWReserved / FlagsEx close the struct per the modern
	// Windows header (_WIN32_WINNT >= 0x0500). Without them StructSize would
	// be 136 and GetOpenFileNameW fails with CDERR_STRUCTSIZE.
	PVReserved uintptr
	DWReserved uint32
	FlagsEx    uint32
}

// utf16Z encodes s as UTF-16 with a trailing NUL. Interior NULs are kept:
// the file-dialog filter is a list of "label\0pattern" entries terminated by
// an extra NUL.
func utf16Z(s string) []uint16 {
	return append(utf16.Encode([]rune(s)), 0)
}

// platformPickTextFile shows the system "open file" dialog (comdlg32) and
// returns the chosen path, or "" when the user cancels. Everything crosses
// the boundary as UTF-16 (the W API family), so paths with Chinese or any
// other non-ASCII characters round-trip exactly.
func platformPickTextFile() (string, error) {
	filter := []uint16{}
	filter = append(filter, utf16Z("私钥文件 (*.pem;*.key;*.id_rsa;*.ed25519;*.ppk)\x00*.pem;*.key;*.id_rsa;*.ed25519;*.ppk")...)
	filter = append(filter, utf16Z("所有文件 (*.*)\x00*.*")...)
	filter = append(filter, 0) // list terminator

	title, err := windows.UTF16PtrFromString("选择私钥文件")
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
			// FALSE + CommDlgExtendedError()==0 means the user cancelled.
			return "", nil
		}
		return "", fmt.Errorf("无法打开文件选择框（错误码 %d）。", code)
	}
	return windows.UTF16ToString(buf), nil
}
