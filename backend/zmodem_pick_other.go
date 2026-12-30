//go:build !windows && !darwin

package backend

import "errors"

func platformPickZmodemFiles() ([]string, error) {
	return nil, errors.New("当前系统不支持多文件选择框，无法通过 rz 上传文件。")
}
