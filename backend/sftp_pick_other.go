//go:build !windows && !darwin

package backend

import "errors"

func platformPickUploadFile() (string, error) {
	return "", errors.New("当前系统不支持系统文件选择框，请从本地文件列表选择文件上传。")
}

func platformPickDirectory() (string, error) {
	return "", errors.New("当前系统不支持系统文件夹选择框，请在双栏模式下将文件下载到当前本地目录。")
}
