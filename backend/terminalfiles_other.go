//go:build !windows && !darwin

package backend

import "errors"

func platformPickTerminalScheme() (string, error) {
	return "", errors.New("当前系统不支持配色方案文件选择框，请使用复制 JSON 后手动保存。")
}

func platformSaveTerminalScheme(string) (string, error) {
	return "", errors.New("当前系统不支持配色方案保存框，请使用复制 JSON 手动保存。")
}
