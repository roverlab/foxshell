//go:build !windows && !darwin

package backend

import "errors"

// platformPickTextFile has no implementation on this platform; the manager
// keeps working with pasted key text instead.
func platformPickTextFile() (string, error) {
	return "", errors.New("当前系统不支持系统文件选择框，请直接粘贴私钥内容。")
}
