package backend

import (
	"fmt"
	"strings"
)

// The editable default blacklist is independent of mandatory denials.
// checkArgs can require confirmation; denyArgs cannot be overridden by approval.
type commandRule struct {
	level            riskLevel
	reason           string
	blockReason      string
	defaultBlacklist bool
	checkArgs        func([]string) []string
	denyArgs         func(string, []string) string
}

func (rule commandRule) denial(name string, args []string) string {
	if strings.HasPrefix(name, "mkfs.") {
		name, rule = "mkfs", commandRules["mkfs"]
	}
	if rule.level == riskBlock {
		reason := rule.blockReason
		if reason == "" {
			reason = rule.reason
		}
		return "高危操作（" + name + "）：" + reason + "，禁止直接执行"
	}
	if rule.denyArgs != nil {
		return rule.denyArgs(name, args)
	}
	return ""
}

func (rule commandRule) confirmation(name string, args []string) []string {
	if rule.level == riskSafe {
		if rule.checkArgs != nil {
			return rule.checkArgs(args)
		}
		return nil
	}
	if rule.reason != "" {
		return []string{"命令 " + name + rule.reason + "，需人工确认"}
	}
	if rule.level == riskConfirm {
		return []string{fmt.Sprintf("命令 %q 可能访问敏感信息、网络或修改系统状态，需人工确认", name)}
	}
	return []string{fmt.Sprintf("无法判断命令 %q 的风险，需人工确认", name)}
}

func denyRootRemove(_ string, args []string) string {
	if isRecursiveForceRootRemove(args) {
		return "高危操作（rm -rf /）：可能递归强制删除根目录，禁止直接执行"
	}
	return ""
}

func denyUpload(_ string, args []string) string {
	if hasUploadFileArg(args) {
		return "高危操作（curl 上传）：可能将本地文件发送到外部，禁止直接执行"
	}
	return ""
}

func denyInline(flag byte, kind string) func(string, []string) string {
	return func(name string, args []string) string {
		if shortFlagHas(args, flag) {
			return fmt.Sprintf("高危操作（%s -%c）：可能执行任意内联%s，禁止直接执行", name, flag, kind)
		}
		return ""
	}
}

var (
	denyShellCode  = denyInline('c', "脚本")
	denyPythonCode = denyInline('c', "代码")
	denyEvalCode   = denyInline('e', "代码")
	denyPHPCode    = denyInline('r', "代码")
)

func denyNodeCode(name string, args []string) string {
	if shortFlagHas(args, 'p') || hasArg(args, "--eval", "--print") {
		return "高危操作（" + name + " -e）：可能执行任意内联代码，禁止直接执行"
	}
	return denyEvalCode(name, args)
}

var commandRules = map[string]commandRule{
	"ls":           {level: riskSafe},
	"dir":          {level: riskSafe},
	"ll":           {level: riskSafe},
	"pwd":          {level: riskSafe},
	"cd":           {level: riskSafe},
	"pushd":        {level: riskSafe},
	"popd":         {level: riskSafe},
	"cat":          {level: riskSafe},
	"tac":          {level: riskSafe},
	"head":         {level: riskSafe},
	"tail":         {level: riskSafe},
	"echo":         {level: riskSafe},
	"printf":       {level: riskSafe},
	"uname":        {level: riskSafe},
	"whoami":       {level: riskSafe},
	"id":           {level: riskSafe},
	"groups":       {level: riskSafe},
	"date":         {level: riskSafe},
	"cal":          {level: riskSafe},
	"hostname":     {level: riskSafe, checkArgs: checkHostnameArgs},
	"df":           {level: riskSafe},
	"du":           {level: riskSafe},
	"free":         {level: riskSafe},
	"uptime":       {level: riskSafe},
	"ps":           {level: riskSafe},
	"pgrep":        {level: riskSafe},
	"env":          {level: riskConfirm},
	"printenv":     {level: riskConfirm},
	"which":        {level: riskSafe},
	"whereis":      {level: riskSafe},
	"type":         {level: riskSafe},
	"file":         {level: riskSafe},
	"stat":         {level: riskSafe},
	"wc":           {level: riskSafe},
	"grep":         {level: riskSafe},
	"egrep":        {level: riskSafe},
	"fgrep":        {level: riskSafe},
	"rg":           {level: riskSafe},
	"strings":      {level: riskSafe},
	"sort":         {level: riskSafe},
	"uniq":         {level: riskSafe},
	"cut":          {level: riskSafe},
	"tr":           {level: riskSafe},
	"diff":         {level: riskSafe},
	"cmp":          {level: riskSafe},
	"md5sum":       {level: riskSafe},
	"sha1sum":      {level: riskSafe},
	"sha256sum":    {level: riskSafe},
	"tree":         {level: riskSafe},
	"realpath":     {level: riskSafe},
	"basename":     {level: riskSafe},
	"dirname":      {level: riskSafe},
	"readlink":     {level: riskSafe},
	"journalctl":   {level: riskSafe, checkArgs: checkJournalctlArgs},
	"dmesg":        {level: riskSafe, checkArgs: checkDmesgArgs},
	"lsblk":        {level: riskSafe},
	"blkid":        {level: riskSafe},
	"lscpu":        {level: riskSafe},
	"lsusb":        {level: riskSafe},
	"lspci":        {level: riskSafe},
	"netstat":      {level: riskSafe},
	"ss":           {level: riskSafe},
	"ping":         {level: riskSafe, checkArgs: checkPingArgs},
	"clear":        {level: riskSafe},
	"history":      {level: riskConfirm},
	"exit":         {level: riskConfirm},
	"true":         {level: riskSafe},
	"false":        {level: riskSafe},
	"test":         {level: riskSafe},
	"expr":         {level: riskSafe},
	"bc":           {level: riskSafe},
	"sleep":        {level: riskSafe},
	"seq":          {level: riskSafe},
	"findmnt":      {level: riskSafe},
	"find":         {level: riskSafe, reason: "可能批量修改、删除或执行命令", checkArgs: checkFindArgs},
	"curl":         {level: riskSafe, reason: "可能发送会修改远程状态或写入文件的请求", checkArgs: checkCurlArgs, denyArgs: denyUpload},
	"tar":          {level: riskSafe, checkArgs: checkTarArgs},
	"unzip":        {level: riskSafe, checkArgs: checkUnzipArgs},
	"sed":          {level: riskSafe, reason: "可能原地修改文件", checkArgs: checkSedArgs},
	"awk":          {level: riskSafe, reason: "可能执行任意代码或写入文件", checkArgs: checkAwkArgs},
	"git":          {level: riskSafe, checkArgs: checkGitArgs},
	"systemctl":    {level: riskSafe, checkArgs: checkSystemctlArgs},
	"ip":           {level: riskSafe, checkArgs: checkIpArgs},
	"ifconfig":     {level: riskSafe, checkArgs: checkIfconfigArgs},
	"mount":        {level: riskSafe, checkArgs: checkMountArgs},
	"docker":       {level: riskSafe, reason: "可能修改容器或镜像", checkArgs: checkDockerArgs},
	"kubectl":      {level: riskSafe, reason: "可能修改 Kubernetes 资源", checkArgs: checkKubectlArgs},
	"rm":           {level: riskConfirm, reason: "可能删除文件或目录", defaultBlacklist: true, denyArgs: denyRootRemove},
	"rmdir":        {level: riskConfirm, reason: "可能删除目录", defaultBlacklist: true},
	"unlink":       {level: riskConfirm, reason: "可能删除文件", defaultBlacklist: true},
	"del":          {level: riskConfirm, reason: "可能删除文件", defaultBlacklist: true},
	"erase":        {level: riskConfirm, reason: "可能删除文件", defaultBlacklist: true},
	"shred":        {level: riskConfirm, reason: "可能彻底擦除文件", defaultBlacklist: true},
	"mv":           {level: riskConfirm, reason: "可能移动或覆盖文件", defaultBlacklist: true},
	"cp":           {level: riskConfirm, reason: "可能覆盖或创建文件", defaultBlacklist: true},
	"install":      {level: riskConfirm, reason: "可能覆盖或创建文件", defaultBlacklist: true},
	"ln":           {level: riskConfirm, reason: "可能创建或覆盖链接", defaultBlacklist: true},
	"mkdir":        {level: riskConfirm, reason: "可能创建目录", defaultBlacklist: true},
	"touch":        {level: riskConfirm, reason: "可能创建或修改文件时间", defaultBlacklist: true},
	"tee":          {level: riskConfirm, reason: "可能写入或覆盖文件", defaultBlacklist: true},
	"truncate":     {level: riskConfirm, reason: "可能清空或改变文件大小", defaultBlacklist: true},
	"dd":           {level: riskConfirm, reason: "可能覆盖磁盘或文件数据", defaultBlacklist: true},
	"mkfs":         {level: riskBlock, reason: "可能格式化文件系统", defaultBlacklist: true},
	"fdisk":        {level: riskBlock, reason: "可能修改磁盘分区", defaultBlacklist: true},
	"parted":       {level: riskBlock, reason: "可能修改磁盘分区", defaultBlacklist: true},
	"chmod":        {level: riskConfirm, reason: "可能修改文件权限", defaultBlacklist: true},
	"chown":        {level: riskConfirm, reason: "可能修改文件所有者", defaultBlacklist: true},
	"chgrp":        {level: riskConfirm, reason: "可能修改文件所属组", defaultBlacklist: true},
	"setfacl":      {level: riskConfirm, reason: "可能修改文件访问控制列表", defaultBlacklist: true},
	"chattr":       {level: riskConfirm, reason: "可能修改文件属性", defaultBlacklist: true},
	"kill":         {level: riskConfirm, reason: "可能终止进程", defaultBlacklist: true},
	"pkill":        {level: riskConfirm, reason: "可能批量终止进程", defaultBlacklist: true},
	"killall":      {level: riskConfirm, reason: "可能批量终止进程", defaultBlacklist: true},
	"reboot":       {level: riskBlock, reason: "可能重启系统", defaultBlacklist: true},
	"shutdown":     {level: riskBlock, reason: "可能关闭系统", defaultBlacklist: true},
	"halt":         {level: riskBlock, reason: "可能关闭系统", defaultBlacklist: true},
	"poweroff":     {level: riskBlock, reason: "可能关闭系统", defaultBlacklist: true},
	"init":         {level: riskConfirm, reason: "可能改变系统运行级别", defaultBlacklist: true},
	"apt":          {level: riskConfirm, reason: "可能安装、卸载或更新软件包", defaultBlacklist: true},
	"apt-get":      {level: riskConfirm, reason: "可能安装、卸载或更新软件包", defaultBlacklist: true},
	"yum":          {level: riskConfirm, reason: "可能安装、卸载或更新软件包", defaultBlacklist: true},
	"dnf":          {level: riskConfirm, reason: "可能安装、卸载或更新软件包", defaultBlacklist: true},
	"pacman":       {level: riskConfirm, reason: "可能安装、卸载或更新软件包", defaultBlacklist: true},
	"zypper":       {level: riskConfirm, reason: "可能安装、卸载或更新软件包", defaultBlacklist: true},
	"npm":          {level: riskConfirm, reason: "可能安装、卸载或修改依赖", defaultBlacklist: true},
	"yarn":         {level: riskConfirm, reason: "可能安装、卸载或修改依赖", defaultBlacklist: true},
	"pnpm":         {level: riskConfirm, reason: "可能安装、卸载或修改依赖", defaultBlacklist: true},
	"pip":          {level: riskConfirm, reason: "可能安装、卸载或修改依赖", defaultBlacklist: true},
	"pip3":         {level: riskConfirm, reason: "可能安装、卸载或修改依赖", defaultBlacklist: true},
	"gem":          {level: riskConfirm, reason: "可能安装、卸载或修改依赖", defaultBlacklist: true},
	"cargo":        {level: riskConfirm, reason: "可能修改构建产物或依赖", defaultBlacklist: true},
	"go":           {level: riskConfirm, reason: "可能修改构建产物或下载依赖", defaultBlacklist: true},
	"make":         {level: riskConfirm, reason: "可能执行构建并写入文件", defaultBlacklist: true},
	"cmake":        {level: riskConfirm, reason: "可能执行构建并写入文件", defaultBlacklist: true},
	"useradd":      {level: riskBlock, blockReason: "可能创建系统用户", reason: "可能修改系统用户", defaultBlacklist: true},
	"userdel":      {level: riskBlock, reason: "可能删除系统用户", defaultBlacklist: true},
	"usermod":      {level: riskConfirm, reason: "可能修改系统用户", defaultBlacklist: true},
	"passwd":       {level: riskBlock, reason: "可能修改账户密码", defaultBlacklist: true},
	"visudo":       {level: riskConfirm, reason: "可能修改 sudo 配置", defaultBlacklist: true},
	"crontab":      {level: riskConfirm, reason: "可能修改计划任务", defaultBlacklist: true},
	"iptables":     {level: riskBlock, reason: "可能修改防火墙规则", defaultBlacklist: true},
	"ip6tables":    {level: riskBlock, reason: "可能修改防火墙规则", defaultBlacklist: true},
	"ufw":          {level: riskBlock, reason: "可能修改防火墙规则", defaultBlacklist: true},
	"firewall-cmd": {level: riskBlock, reason: "可能修改防火墙规则", defaultBlacklist: true},
	"systemd":      {level: riskConfirm, reason: "可能修改系统服务状态", defaultBlacklist: true},
	"service":      {level: riskConfirm, reason: "可能修改系统服务状态", defaultBlacklist: true},
	"wget":         {level: riskBlock, blockReason: "可能下载并写入文件或向外部发送请求", reason: "可能下载并写入文件", defaultBlacklist: true},
	"zip":          {level: riskConfirm, reason: "可能创建或覆盖压缩包", defaultBlacklist: true},
	"7z":           {level: riskConfirm, reason: "可能创建、修改或覆盖压缩包", defaultBlacklist: true},
	"eval":         {level: riskBlock, blockReason: "可能执行任意内联命令", reason: "可能执行任意命令", defaultBlacklist: true},
	"exec":         {level: riskBlock, blockReason: "可能替换当前 Shell 进程", reason: "可能执行任意命令", defaultBlacklist: true},
	"sudo":         {level: riskBlock, reason: "可能以更高权限执行命令", defaultBlacklist: true},
	"su":           {level: riskBlock, reason: "可能切换用户身份", defaultBlacklist: true},
	"doas":         {level: riskBlock, reason: "可能以更高权限执行命令", defaultBlacklist: true},
	"sh":           {level: riskConfirm, reason: "可能执行任意脚本或命令", defaultBlacklist: true, denyArgs: denyShellCode},
	"bash":         {level: riskConfirm, reason: "可能执行任意脚本或命令", defaultBlacklist: true, denyArgs: denyShellCode},
	"zsh":          {level: riskConfirm, reason: "可能执行任意脚本或命令", defaultBlacklist: true, denyArgs: denyShellCode},
	"dash":         {level: riskConfirm, reason: "可能执行任意脚本或命令", defaultBlacklist: true, denyArgs: denyShellCode},
	"ksh":          {level: riskConfirm, reason: "可能执行任意脚本或命令", defaultBlacklist: true, denyArgs: denyShellCode},
	"fish":         {level: riskConfirm, reason: "可能执行任意脚本或命令", defaultBlacklist: true, denyArgs: denyShellCode},
	"source":       {level: riskConfirm, reason: "可能执行任意脚本", defaultBlacklist: true},
	".":            {level: riskConfirm, reason: "可能执行任意脚本", defaultBlacklist: true},
	"python":       {level: riskConfirm, reason: "可能执行任意代码", defaultBlacklist: true, denyArgs: denyPythonCode},
	"python3":      {level: riskConfirm, reason: "可能执行任意代码", defaultBlacklist: true, denyArgs: denyPythonCode},
	"node":         {level: riskConfirm, reason: "可能执行任意代码", defaultBlacklist: true, denyArgs: denyNodeCode},
	"perl":         {level: riskConfirm, reason: "可能执行任意代码", defaultBlacklist: true, denyArgs: denyEvalCode},
	"ruby":         {level: riskConfirm, reason: "可能执行任意代码", defaultBlacklist: true, denyArgs: denyEvalCode},
	"php":          {level: riskConfirm, reason: "可能执行任意代码", defaultBlacklist: true, denyArgs: denyPHPCode},
	"lua":          {level: riskConfirm, reason: "可能执行任意代码", defaultBlacklist: true, denyArgs: denyEvalCode},
	"nodejs":       {level: riskConfirm, denyArgs: denyNodeCode},
}
