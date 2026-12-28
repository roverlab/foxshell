//go:build !windows && !darwin

package backend

import "errors"

func platformPickSyncFile() (string, error) {
	return "", errors.New("当前系统不支持配置文件选择框。")
}

func platformSaveSyncFile(string) (string, error) {
	return "", errors.New("当前系统不支持配置文件保存框。")
}
