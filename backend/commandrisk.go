package backend

import (
	"fmt"
	"path"
	"sort"
	"strings"
	"unicode"
)

// AICommandRisk is the safety verdict for one shell command the model asks
// to run. Only "safe" commands may run without asking the user; everything
// the classifier cannot prove harmless, including unknown commands, asks.
type AICommandRisk struct {
	Level           string
	RequiresConfirm bool
	Blocked         bool
	Reasons         []string
}

// safeCommands are read-only inspection/navigation commands that may run
// without confirmation. Anything not here requires confirmation by default.
var safeCommands = map[string]bool{
	"ls": true, "dir": true, "ll": true, "pwd": true, "cd": true,
	"pushd": true, "popd": true, "cat": true, "tac": true, "head": true,
	"tail": true, "echo": true, "printf": true, "uname": true, "whoami": true,
	"id": true, "groups": true, "date": true, "cal": true, "hostname": true,
	"df": true, "du": true, "free": true, "uptime": true, "ps": true,
	"pgrep": true, "env": true, "printenv": true, "which": true, "whereis": true,
	"type": true, "file": true, "stat": true, "wc": true, "grep": true,
	"egrep": true, "fgrep": true, "rg": true, "strings": true, "sort": true,
	"uniq": true, "cut": true, "tr": true, "diff": true, "cmp": true,
	"md5sum": true, "sha1sum": true, "sha256sum": true, "tree": true,
	"realpath": true, "basename": true, "dirname": true, "readlink": true,
	"journalctl": true, "dmesg": true, "lsblk": true, "blkid": true,
	"lscpu": true, "lsusb": true, "lspci": true, "netstat": true, "ss": true,
	"ping": true, "clear": true, "history": true, "exit": true,
	"true": true, "false": true, "test": true, "expr": true, "bc": true, "sleep": true,
	"seq": true, "findmnt": true, "find": true, "curl": true, "tar": true, "unzip": true,
	"sed": true, "awk": true, "git": true, "systemctl": true, "ip": true,
	"ifconfig": true, "mount": true, "docker": true, "kubectl": true,
}

// confirmationOnlyCommands can expose credentials or sensitive command
// history to the model even when they do not modify anything. Other tools
// with risky options/subcommands are handled by the specific rules below.
var confirmationOnlyCommands = map[string]bool{
	"env": true, "printenv": true, "history": true, "exit": true,
}

// blockedCommands are destructive or privilege-changing operations that are
// denied outright. The explicit full-access mode remains the only bypass.
var blockedCommands = map[string]string{
	"sudo":         "可能以更高权限执行命令",
	"su":           "可能切换用户身份",
	"doas":         "可能以更高权限执行命令",
	"fdisk":        "可能修改磁盘分区",
	"parted":       "可能修改磁盘分区",
	"shutdown":     "可能关闭系统",
	"reboot":       "可能重启系统",
	"halt":         "可能关闭系统",
	"poweroff":     "可能关闭系统",
	"useradd":      "可能创建系统用户",
	"userdel":      "可能删除系统用户",
	"passwd":       "可能修改账户密码",
	"iptables":     "可能修改防火墙规则",
	"ip6tables":    "可能修改防火墙规则",
	"ufw":          "可能修改防火墙规则",
	"firewall-cmd": "可能修改防火墙规则",
	"wget":         "可能下载并写入文件或向外部发送请求",
	"eval":         "可能执行任意内联命令",
	"exec":         "可能替换当前 Shell 进程",
}

var destructiveReasons = map[string]string{
	"rm":           "可能删除文件或目录",
	"rmdir":        "可能删除目录",
	"unlink":       "可能删除文件",
	"del":          "可能删除文件",
	"erase":        "可能删除文件",
	"shred":        "可能彻底擦除文件",
	"mv":           "可能移动或覆盖文件",
	"cp":           "可能覆盖或创建文件",
	"install":      "可能覆盖或创建文件",
	"ln":           "可能创建或覆盖链接",
	"mkdir":        "可能创建目录",
	"touch":        "可能创建或修改文件时间",
	"tee":          "可能写入或覆盖文件",
	"truncate":     "可能清空或改变文件大小",
	"dd":           "可能覆盖磁盘或文件数据",
	"mkfs":         "可能格式化文件系统",
	"fdisk":        "可能修改磁盘分区",
	"parted":       "可能修改磁盘分区",
	"chmod":        "可能修改文件权限",
	"chown":        "可能修改文件所有者",
	"chgrp":        "可能修改文件所属组",
	"setfacl":      "可能修改文件访问控制列表",
	"chattr":       "可能修改文件属性",
	"kill":         "可能终止进程",
	"pkill":        "可能批量终止进程",
	"killall":      "可能批量终止进程",
	"reboot":       "可能重启系统",
	"shutdown":     "可能关闭系统",
	"halt":         "可能关闭系统",
	"poweroff":     "可能关闭系统",
	"init":         "可能改变系统运行级别",
	"apt":          "可能安装、卸载或更新软件包",
	"apt-get":      "可能安装、卸载或更新软件包",
	"yum":          "可能安装、卸载或更新软件包",
	"dnf":          "可能安装、卸载或更新软件包",
	"pacman":       "可能安装、卸载或更新软件包",
	"zypper":       "可能安装、卸载或更新软件包",
	"npm":          "可能安装、卸载或修改依赖",
	"yarn":         "可能安装、卸载或修改依赖",
	"pnpm":         "可能安装、卸载或修改依赖",
	"pip":          "可能安装、卸载或修改依赖",
	"pip3":         "可能安装、卸载或修改依赖",
	"gem":          "可能安装、卸载或修改依赖",
	"cargo":        "可能修改构建产物或依赖",
	"go":           "可能修改构建产物或下载依赖",
	"make":         "可能执行构建并写入文件",
	"cmake":        "可能执行构建并写入文件",
	"useradd":      "可能修改系统用户",
	"userdel":      "可能删除系统用户",
	"usermod":      "可能修改系统用户",
	"passwd":       "可能修改账户密码",
	"visudo":       "可能修改 sudo 配置",
	"crontab":      "可能修改计划任务",
	"iptables":     "可能修改防火墙规则",
	"ip6tables":    "可能修改防火墙规则",
	"ufw":          "可能修改防火墙规则",
	"firewall-cmd": "可能修改防火墙规则",
	"systemd":      "可能修改系统服务状态",
	"service":      "可能修改系统服务状态",
	"docker":       "可能修改容器或镜像",
	"kubectl":      "可能修改 Kubernetes 资源",
	"curl":         "可能发送会修改远程状态或写入文件的请求",
	"wget":         "可能下载并写入文件",
	"zip":          "可能创建或覆盖压缩包",
	"7z":           "可能创建、修改或覆盖压缩包",
	"eval":         "可能执行任意命令",
	"exec":         "可能执行任意命令",
	"sudo":         "可能以更高权限执行命令",
	"su":           "可能切换用户身份",
	"doas":         "可能以更高权限执行命令",
	"sh":           "可能执行任意脚本或命令",
	"bash":         "可能执行任意脚本或命令",
	"zsh":          "可能执行任意脚本或命令",
	"dash":         "可能执行任意脚本或命令",
	"ksh":          "可能执行任意脚本或命令",
	"fish":         "可能执行任意脚本或命令",
	"source":       "可能执行任意脚本",
	".":            "可能执行任意脚本",
	"python":       "可能执行任意代码",
	"python3":      "可能执行任意代码",
	"node":         "可能执行任意代码",
	"perl":         "可能执行任意代码",
	"ruby":         "可能执行任意代码",
	"php":          "可能执行任意代码",
	"lua":          "可能执行任意代码",
	"awk":          "可能执行任意代码或写入文件",
	"find":         "可能批量修改、删除或执行命令",
	"sed":          "可能原地修改文件",
}

// splitShellCommand tokenizes a shell line into simple command segments
// (split on ; && || | newline) and collects structural hazards such as
// redirections, command substitution, background jobs and subshells.
func splitShellCommand(command string) (segments [][]string, hazards []string) {
	return splitShellCommandWith(command, false)
}

func splitShellCommandWith(command string, devNullHazard bool) (segments [][]string, hazards []string) {
	var words []string
	var cur strings.Builder
	inWord := false
	inSingle, inDouble := false, false
	escaped := false
	atWordStart := true
	addHazard := func(s string) {
		for _, h := range hazards {
			if h == s {
				return
			}
		}
		hazards = append(hazards, s)
	}
	flushWord := func() {
		if inWord {
			words = append(words, cur.String())
			cur.Reset()
			inWord = false
		}
		atWordStart = true
	}
	flushSegment := func() {
		flushWord()
		if len(words) > 0 {
			segments = append(segments, words)
			words = nil
		}
	}
	runes := []rune(command)
	for i := 0; i < len(runes); i++ {
		r := runes[i]
		if escaped {
			cur.WriteRune(r)
			inWord = true
			atWordStart = false
			escaped = false
			continue
		}
		if inSingle {
			if r == '\'' {
				inSingle = false
			} else {
				cur.WriteRune(r)
			}
			inWord = true
			atWordStart = false
			continue
		}
		if inDouble {
			switch r {
			case '"':
				inDouble = false
			case '\\':
				if i+1 < len(runes) {
					next := runes[i+1]
					if next == '"' || next == '\\' || next == '$' || next == '`' {
						i++
						cur.WriteRune(next)
					} else {
						cur.WriteRune(r)
					}
				} else {
					cur.WriteRune(r)
				}
			case '`':
				addHazard("包含命令替换，可能执行额外命令")
				cur.WriteRune(r)
			case '$':
				if i+1 < len(runes) && runes[i+1] == '(' {
					addHazard("包含命令替换，可能执行额外命令")
				}
				cur.WriteRune(r)
			default:
				cur.WriteRune(r)
			}
			inWord = true
			atWordStart = false
			continue
		}
		switch r {
		case '\\':
			escaped = true
			inWord = true
			atWordStart = false
		case '\'':
			inSingle = true
			inWord = true
			atWordStart = false
		case '"':
			inDouble = true
			inWord = true
			atWordStart = false
		case '`':
			addHazard("包含命令替换，可能执行额外命令")
			cur.WriteRune(r)
			inWord = true
			atWordStart = false
		case '$':
			if i+1 < len(runes) && runes[i+1] == '(' {
				addHazard("包含命令替换，可能执行额外命令")
			}
			cur.WriteRune(r)
			inWord = true
			atWordStart = false
		case '#':
			if atWordStart {
				// A shell comment runs to the end of the line.
				for i+1 < len(runes) && runes[i+1] != '\n' {
					i++
				}
				flushWord()
				continue
			}
			cur.WriteRune(r)
			inWord = true
			atWordStart = false
		case ' ', '\t', '\r':
			flushWord()
		case '\n', ';':
			flushSegment()
		case '&':
			if i+1 < len(runes) && runes[i+1] == '&' {
				i++
				flushSegment()
			} else if i+1 < len(runes) && runes[i+1] == '>' {
				// &> redirects both stdout and stderr.
				i++
				if i+1 < len(runes) && (runes[i+1] == '>' || runes[i+1] == '|') {
					i++
				}
				target := consumeRedirectTarget(runes, &i)
				if devNullHazard || !isDevNullTarget(target) {
					addHazard("包含输出重定向，可能覆盖或修改文件")
				}
				flushWord()
			} else {
				addHazard("包含后台执行，命令可能在后台继续运行或修改状态")
				flushSegment()
			}
		case '|':
			if i+1 < len(runes) && runes[i+1] == '|' {
				i++
				flushSegment()
			} else {
				flushSegment()
			}
		case '>':
			if inWord && isAllDigits(cur.String()) {
				// A leading fd number such as 2> is not an argument.
				cur.Reset()
				inWord = false
				atWordStart = true
			}
			if i+1 < len(runes) && (runes[i+1] == '>' || runes[i+1] == '|') {
				i++
			}
			target := consumeRedirectTarget(runes, &i)
			if devNullHazard || !isDevNullTarget(target) {
				addHazard("包含输出重定向，可能覆盖或修改文件")
			}
			flushWord()
		case '<':
			if i+1 < len(runes) && runes[i+1] == '<' {
				// << / <<< (here-doc or here-string) always carry their own
				// input text and cannot be treated as a /dev/null discard.
				i++
				addHazard("包含输入重定向或 Here-doc，风险无法自动判断")
				flushWord()
				continue
			}
			target := consumeRedirectTarget(runes, &i)
			if devNullHazard || !isDevNullTarget(target) {
				addHazard("包含输入重定向，可能读取文件或注入内容")
			}
			flushWord()
		case '(', ')':
			addHazard("包含子 shell 或命令分组，风险无法自动判断")
			flushWord()
		case '{', '}':
			nextIsBoundary := i+1 >= len(runes) || unicode.IsSpace(runes[i+1]) || runes[i+1] == ';' || runes[i+1] == '\n'
			if atWordStart || nextIsBoundary {
				addHazard("包含命令分组，风险无法自动判断")
				flushWord()
			} else {
				cur.WriteRune(r)
				inWord = true
				atWordStart = false
			}
		default:
			cur.WriteRune(r)
			inWord = true
			atWordStart = false
		}
	}
	flushSegment()
	return segments, hazards
}

func isAllDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// consumeRedirectTarget reads the word following a redirection operator and
// advances *i to its last rune, so the target is not mistaken for a command
// argument.
func consumeRedirectTarget(runes []rune, i *int) string {
	j := *i + 1
	for j < len(runes) && (runes[j] == ' ' || runes[j] == '\t') {
		j++
	}
	var sb strings.Builder
	for j < len(runes) {
		r := runes[j]
		if r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == ';' || r == '&' || r == '|' || r == ')' || r == '>' || r == '<' {
			break
		}
		if r == '\'' || r == '"' {
			quote := r
			j++
			for j < len(runes) && runes[j] != quote {
				sb.WriteRune(runes[j])
				j++
			}
			if j < len(runes) {
				j++
			}
			continue
		}
		if r == '\\' && j+1 < len(runes) {
			j++
			sb.WriteRune(runes[j])
			j++
			continue
		}
		sb.WriteRune(r)
		j++
	}
	*i = j - 1
	return sb.String()
}

func isDevNullTarget(target string) bool {
	target = strings.TrimSpace(target)
	return target != "" && path.Clean(target) == "/dev/null"
}

func isEnvAssignment(word string) bool {
	eq := strings.IndexByte(word, '=')
	if eq <= 0 {
		return false
	}
	name := word[:eq]
	for i, r := range name {
		if r == '_' || unicode.IsLetter(r) || (i > 0 && unicode.IsDigit(r)) {
			continue
		}
		return false
	}
	return true
}

func hasArg(args []string, targets ...string) bool {
	for _, a := range args {
		for _, t := range targets {
			if a == t {
				return true
			}
		}
	}
	return false
}

func shortFlagHas(args []string, char byte) bool {
	for _, a := range args {
		if len(a) > 1 && a[0] == '-' && a[1] != '-' && strings.IndexByte(a, char) > 0 {
			return true
		}
	}
	return false
}

func argsContainAny(args []string, subs ...string) bool {
	for _, a := range args {
		low := strings.ToLower(a)
		for _, s := range subs {
			if low == s || strings.HasPrefix(low, s+"=") {
				return true
			}
		}
	}
	return false
}

func firstNonFlag(args []string) (string, []string) {
	for i, a := range args {
		if !strings.HasPrefix(a, "-") {
			return strings.ToLower(a), args[i+1:]
		}
	}
	return "", nil
}

// AICommandRiskOptions tunes command risk classification from the local AI
// configuration.
type AICommandRiskOptions struct {
	// Blacklist holds command names (or path.Match patterns) that always
	// require confirmation, even when the built-in rules would allow them.
	Blacklist []string
}

// defaultAIBlacklist is the built-in dangerous command list shown in the
// settings page: destructive commands that are never allowed outright.
// Commands with safe subcommands (docker, git, sed, ...) are handled by the
// specific rules below unless the user adds them to the blacklist.
func defaultAIBlacklist() []string {
	out := make([]string, 0, len(destructiveReasons))
	for name := range destructiveReasons {
		if safeCommands[name] {
			continue
		}
		out = append(out, name)
	}
	sort.Strings(out)
	return out
}

// normalizeBlacklist trims, lowercases and dedupes user-provided blacklist
// entries.
func normalizeBlacklist(list []string) []string {
	out := make([]string, 0, len(list))
	seen := map[string]bool{}
	for _, raw := range list {
		entry := strings.ToLower(strings.TrimSpace(raw))
		if entry == "" || seen[entry] {
			continue
		}
		seen[entry] = true
		out = append(out, entry)
	}
	sort.Strings(out)
	return out
}

func defaultCommandRiskOptions() AICommandRiskOptions {
	return AICommandRiskOptions{Blacklist: defaultAIBlacklist()}
}

func blacklistMatch(cmd string, blacklist []string) bool {
	low := strings.ToLower(cmd)
	for _, raw := range blacklist {
		entry := strings.ToLower(strings.TrimSpace(raw))
		if entry == "" {
			continue
		}
		if strings.ContainsAny(entry, "*?[") {
			if ok, err := path.Match(entry, low); err == nil && ok {
				return true
			}
			continue
		}
		if entry == low {
			return true
		}
	}
	return false
}

// segmentRisk returns confirm reasons for one simple command; empty means
// the command is safe to run without asking the user.
func segmentRisk(words []string) []string {
	return segmentRiskWith(words, defaultCommandRiskOptions())
}

func segmentRiskWith(words []string, opts AICommandRiskOptions) []string {
	i := 0
	for i < len(words) && isEnvAssignment(words[i]) {
		i++
	}
	if i >= len(words) {
		return nil
	}
	cmd := strings.ToLower(path.Base(words[i]))
	args := words[i+1:]

	if blacklistMatch(cmd, opts.Blacklist) {
		if reason, ok := destructiveReasons[cmd]; ok {
			return []string{"命令 " + cmd + reason + "，需人工确认"}
		}
		return []string{fmt.Sprintf("命令 %q 在黑名单中，需人工确认", cmd)}
	}
	if confirmationOnlyCommands[cmd] {
		if reason, ok := destructiveReasons[cmd]; ok {
			return []string{"命令 " + cmd + reason + "，需人工确认"}
		}
		return []string{fmt.Sprintf("命令 %q 可能访问敏感信息、网络或修改系统状态，需人工确认", cmd)}
	}

	if cmd == "env" {
		// env with a command wraps another command; only bare env/assignments
		// is a safe read-only listing.
		for _, a := range args {
			if strings.HasPrefix(a, "-") {
				return []string{"env 带有选项，无法判断其后续命令风险"}
			}
			if !isEnvAssignment(a) {
				return []string{"env 包装了其他命令，无法判断其风险"}
			}
		}
		return nil
	}
	if !safeCommands[cmd] {
		if reason, ok := destructiveReasons[cmd]; ok {
			return []string{"命令 " + cmd + reason + "，需人工确认"}
		}
		return []string{fmt.Sprintf("无法判断命令 %q 的风险，需人工确认", cmd)}
	}

	switch cmd {
	case "find":
		if hasArg(args, "-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls") {
			return []string{"find 带有删除或执行类参数，可能批量修改文件"}
		}
		return nil
	case "sed":
		if !hasArg(args, "-n") {
			return []string{"sed 未使用 -n 时可能写入或执行脚本，需人工确认"}
		}
		script := ""
		for _, a := range args {
			if a == "--in-place" || strings.HasPrefix(a, "--in-place=") {
				return []string{"sed 可能原地修改文件"}
			}
			if len(a) > 1 && a[0] == '-' && a[1] != '-' && strings.IndexByte(a, 'i') > 0 {
				return []string{"sed 带有 -i 参数，可能原地修改文件"}
			}
			if a == "-e" || strings.HasPrefix(a, "-e") || strings.HasPrefix(a, "--expression") || a == "-f" || strings.HasPrefix(a, "-f") || strings.HasPrefix(a, "--file") {
				return []string{"sed 使用 -e/-f 时风险无法自动判断，需人工确认"}
			}
		}
		for _, a := range args {
			if strings.HasPrefix(a, "-") {
				continue
			}
			script = a
			break
		}
		if strings.ContainsAny(strings.ToLower(script), "ew") {
			return []string{"sed 脚本可能执行命令或写入文件，需人工确认"}
		}
		return nil
	case "awk":
		joined := strings.ToLower(strings.Join(args, " "))
		if strings.Contains(joined, "system(") || strings.Contains(joined, "getline") || strings.ContainsAny(joined, ">|") {
			return []string{"awk 脚本可能执行外部命令或读写文件"}
		}
		return nil
	case "tar":
		listOnly := hasArg(args, "--list")
		for _, a := range args {
			if len(a) > 1 && a[0] == '-' && a[1] != '-' {
				flags := a[1:]
				if strings.IndexByte(flags, 't') >= 0 && !strings.ContainsAny(flags, "cxrudA") {
					listOnly = true
				}
				if strings.ContainsAny(flags, "cxrudA") {
					return []string{"tar 可能创建、解压或修改文件"}
				}
			}
		}
		if !listOnly {
			return []string{"tar 未明确仅为列表操作，可能创建、解压或修改文件"}
		}
		return nil
	case "unzip":
		if hasArg(args, "-l", "-Z") {
			return nil
		}
		return []string{"unzip 可能解压并写入或覆盖文件"}
	case "git":
		sub, rest := "", []string(nil)
		for j := 0; j < len(args); j++ {
			a := args[j]
			if a == "-C" || a == "--git-dir" || a == "--work-tree" || a == "--namespace" {
				j++
				continue
			}
			if strings.HasPrefix(a, "-") {
				if a == "-c" {
					return []string{"git -c 可临时修改配置，需人工确认"}
				}
				continue
			}
			sub = strings.ToLower(a)
			rest = args[j+1:]
			break
		}
		switch sub {
		case "", "status", "log", "diff", "show", "rev-parse", "describe", "blame", "ls-files", "ls-tree", "shortlog", "grep":
			if sub == "" && len(args) > 0 {
				return []string{"git 命令风险无法判断"}
			}
			return nil
		case "branch":
			if hasArg(rest, "-d", "-D", "-m", "-M", "-c", "-C", "--delete", "--move", "--copy") || shortFlagHas(rest, 'd') || shortFlagHas(rest, 'D') {
				return []string{"git branch 可能删除、移动或复制分支"}
			}
			for _, a := range rest {
				if !strings.HasPrefix(a, "-") {
					return []string{"git branch 指定名称时可能创建新分支"}
				}
			}
			return nil
		case "tag":
			if len(rest) == 0 || hasArg(rest, "-l", "--list") {
				return nil
			}
			return []string{"git tag 可能创建、删除或修改标签"}
		case "remote":
			if len(rest) == 0 {
				return nil
			}
			switch strings.ToLower(rest[0]) {
			case "-v", "--verbose", "show", "get-url":
				return nil
			}
			return []string{"git remote 可能修改远程仓库配置"}
		case "config":
			if hasArg(rest, "--get", "--get-all", "--list", "-l") || (len(rest) == 1 && !strings.HasPrefix(rest[0], "-")) {
				return nil
			}
			return []string{"git config 可能修改配置"}
		default:
			return []string{"git 子命令 " + sub + " 可能修改仓库状态，需人工确认"}
		}
	case "systemctl":
		sub, _ := firstNonFlag(args)
		switch sub {
		case "status", "is-active", "is-enabled", "is-failed", "list-units", "list-unit-files", "show", "cat":
			return nil
		default:
			return []string{"systemctl 可能修改服务状态"}
		}
	case "ip":
		sub, rest := firstNonFlag(args)
		switch sub {
		case "addr", "address", "a", "route", "r", "link", "l", "neigh", "neighbor", "n", "rule", "ru", "tunnel", "tun":
			for _, a := range rest {
				switch strings.ToLower(a) {
				case "set", "add", "del", "delete", "change", "replace", "flush", "append":
					return []string{"ip 命令可能修改网络配置"}
				}
			}
			return nil
		default:
			return []string{"ip 子命令可能修改网络配置"}
		}
	case "ifconfig":
		for _, a := range args {
			low := strings.ToLower(a)
			if a == "-a" || a == "-s" || a == "-v" {
				continue
			}
			if strings.HasPrefix(a, "-") {
				return []string{"ifconfig 选项风险无法判断"}
			}
			switch low {
			case "up", "down", "add", "del", "delete", "netmask", "mtu", "promisc", "arp":
				return []string{"ifconfig 可能修改网络接口配置"}
			}
		}
		return nil
	case "mount":
		if len(args) > 0 {
			return []string{"mount 带参数时可能挂载或修改挂载点"}
		}
		return nil
	case "hostname":
		for _, a := range args {
			if !strings.HasPrefix(a, "-") {
				return []string{"hostname 指定名称时可能修改主机名"}
			}
		}
		return nil
	case "curl":
		skipValue := map[string]bool{"-H": true, "--header": true, "-A": true, "--user-agent": true, "-u": true, "--user": true, "-m": true, "--max-time": true, "--connect-timeout": true, "--retry": true, "-b": true, "--cookie": true, "-w": true, "--write-out": true}
		safeFlags := map[string]bool{"-s": true, "-S": true, "-L": true, "-I": true, "-i": true, "-v": true, "-f": true, "-k": true, "-4": true, "-6": true, "-g": true, "--head": true, "--silent": true, "--show-error": true, "--location": true, "--fail": true, "--insecure": true, "--compressed": true, "--verbose": true, "-H": true, "--header": true, "-A": true, "--user-agent": true, "-u": true, "--user": true, "-m": true, "--max-time": true, "--connect-timeout": true, "--retry": true, "-b": true, "--cookie": true, "-w": true, "--write-out": true, "--get": true}
		for j := 0; j < len(args); j++ {
			a := args[j]
			if !strings.HasPrefix(a, "-") || a == "-" {
				continue
			}
			name := a
			if eq := strings.IndexByte(a, '='); eq > 0 {
				name = a[:eq]
			}
			if !safeFlags[name] {
				return []string{"curl 带有可能写入文件或修改远程状态的选项（" + name + "）"}
			}
			if skipValue[name] && !strings.Contains(a, "=") {
				j++
			}
		}
		return nil
	case "docker":
		sub, rest := firstNonFlag(args)
		switch sub {
		case "ps", "images", "logs", "inspect", "version", "info", "stats":
			if sub == "stats" && !hasArg(args, "--no-stream") {
				// stats without --no-stream keeps running until stopped.
				return []string{"docker stats 未指定 --no-stream 会持续运行"}
			}
			if sub == "logs" && (shortFlagHas(args, 'f') || hasArg(args, "--follow")) {
				return []string{"docker logs 跟随输出会持续运行"}
			}
			return nil
		case "system":
			sub2, _ := firstNonFlag(rest)
			switch sub2 {
			case "df", "info":
				// Read-only inspection subcommands.
				return nil
			default:
				return []string{"docker system 子命令可能清理或修改容器、镜像与数据"}
			}
		default:
			return []string{"docker 子命令可能修改容器或镜像状态"}
		}
	case "kubectl":
		sub, rest := firstNonFlag(args)
		switch sub {
		case "get", "describe", "logs", "version", "explain", "api-resources", "cluster-info":
			if sub == "logs" && (shortFlagHas(args, 'f') || hasArg(args, "--follow")) {
				return []string{"kubectl logs 跟随输出会持续运行"}
			}
			return nil
		case "config":
			sub2, _ := firstNonFlag(rest)
			if sub2 == "view" {
				return nil
			}
			return []string{"kubectl config 可能修改集群配置"}
		default:
			return []string{"kubectl 子命令可能修改集群资源"}
		}
	case "journalctl":
		for _, a := range args {
			low := strings.ToLower(a)
			if strings.HasPrefix(low, "--vacuum") || hasArg([]string{low}, "--rotate", "--flush", "--sync", "--relinquish-var", "--smart-relinquish-var", "--setup-keys", "--update-catalog", "-f", "--follow") {
				return []string{"journalctl 带有可能修改日志或持续跟随的选项"}
			}
		}
		return nil
	case "dmesg":
		for _, a := range args {
			low := strings.ToLower(a)
			if hasArg([]string{low}, "-c", "--clear", "-C", "--read-clear", "-n", "--console-level", "-D", "--console-off", "-E", "--console-on", "-f", "--follow", "-w", "--follow-new") {
				return []string{"dmesg 带有可能清空日志、修改控制台或持续跟随的选项"}
			}
		}
		return nil
	case "ping":
		limited := false
		for _, a := range args {
			low := strings.ToLower(a)
			if hasArg([]string{low}, "-f", "--flood") {
				return []string{"ping 使用洪水模式可能造成网络压力"}
			}
			if strings.HasPrefix(low, "-c") || strings.HasPrefix(low, "-w") || strings.HasPrefix(low, "-W") || strings.HasPrefix(low, "--count") || strings.HasPrefix(low, "--deadline") {
				limited = true
			}
		}
		if !limited {
			return []string{"ping 未限制次数或超时，可能持续运行"}
		}
		return nil
	}
	// Options of common read-only commands that can still change files.
	if cmd == "hostname" || cmd == "clear" || cmd == "exit" {
		return nil
	}
	return nil
}

func dedupeStrings(items []string) []string {
	out := make([]string, 0, len(items))
	seen := map[string]bool{}
	for _, s := range items {
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

// hasDanglingShellOperator reports leading/trailing control operators or an
// unterminated escape. Control characters inside quotes are literal text.
func hasDanglingShellOperator(command string) bool {
	var quote byte
	escaped := false
	last := byte(0)
	for i := 0; i < len(command); i++ {
		c := command[i]
		if escaped {
			escaped = false
			last = c
			continue
		}
		if quote != 0 {
			if c == '\\' && quote == '"' {
				escaped = true
				continue
			}
			if c == quote {
				quote = 0
			}
			last = c
			continue
		}
		switch c {
		case '\\':
			escaped = true
		case '\'', '"':
			quote = c
		case ' ', '\t', '\r', '\n':
			continue
		default:
			last = c
		}
	}
	if escaped || quote != 0 {
		return true
	}
	if last == '|' || last == '&' || last == ';' {
		return true
	}
	trimmed := strings.TrimSpace(command)
	return strings.HasPrefix(trimmed, "|") || strings.HasPrefix(trimmed, "&") || strings.HasPrefix(trimmed, ";")
}

func isRootDeleteTarget(target string) bool {
	cleaned := path.Clean(target)
	return cleaned == "/" || strings.HasPrefix(cleaned, "/*")
}

func isRecursiveForceRootRemove(args []string) bool {
	recursive, force := false, false
	for _, a := range args {
		if a == "--" {
			continue
		}
		if strings.HasPrefix(a, "--") {
			switch a {
			case "--recursive":
				recursive = true
			case "--force":
				force = true
			}
			continue
		}
		if strings.HasPrefix(a, "-") && len(a) > 1 {
			if strings.ContainsAny(a[1:], "rR") {
				recursive = true
			}
			if strings.Contains(a[1:], "f") {
				force = true
			}
		}
	}
	if !recursive || !force {
		return false
	}
	for _, a := range args {
		if a == "--" || strings.HasPrefix(a, "-") {
			continue
		}
		if isRootDeleteTarget(a) {
			return true
		}
	}
	return false
}

func hasShortFlag(args []string, flag string) bool {
	for _, a := range args {
		if a == flag {
			return true
		}
	}
	return false
}

// hasShortOption reports whether a short option (including a combined option
// cluster such as -ec or -lc) contains letter.
func hasShortOption(args []string, letter byte) bool {
	for _, a := range args {
		if len(a) > 1 && a[0] == '-' && a[1] != '-' && strings.IndexByte(a[1:], letter) >= 0 {
			return true
		}
	}
	return false
}

func hasUploadFileArg(args []string) bool {
	for _, a := range args {
		if a == "--upload-file" || a == "-T" || strings.HasPrefix(a, "--upload-file=") || (strings.HasPrefix(a, "-T") && len(a) > 2) {
			return true
		}
	}
	return false
}

// blockedCommandReasons returns hard-deny reasons for destructive or
// privilege-changing commands. Unlike ordinary risky commands these cannot
// be approved with a one-time confirmation token.
func blockedCommandReasons(words []string) []string {
	i := 0
	for i < len(words) && isEnvAssignment(words[i]) {
		i++
	}
	if i >= len(words) {
		return nil
	}
	cmd := strings.ToLower(path.Base(words[i]))
	args := words[i+1:]
	if reason, ok := blockedCommands[cmd]; ok {
		return []string{"高危操作（" + cmd + "）：" + reason + "，禁止直接执行"}
	}
	if cmd == "mkfs" || strings.HasPrefix(cmd, "mkfs.") {
		return []string{"高危操作（mkfs）：可能格式化文件系统，禁止直接执行"}
	}
	if cmd == "env" {
		for j := 0; j < len(args); j++ {
			a := args[j]
			if strings.HasPrefix(a, "-") {
				if a == "-u" || a == "--unset" {
					j++
				}
				continue
			}
			if isEnvAssignment(a) {
				continue
			}
			return blockedCommandReasons(args[j:])
		}
		return nil
	}
	if cmd == "rm" && isRecursiveForceRootRemove(args) {
		return []string{"高危操作（rm -rf /）：可能递归强制删除根目录，禁止直接执行"}
	}
	if cmd == "curl" && hasUploadFileArg(args) {
		return []string{"高危操作（curl 上传）：可能将本地文件发送到外部，禁止直接执行"}
	}
	switch cmd {
	case "sh", "bash", "zsh", "dash", "ksh", "fish":
		if hasShortOption(args, 'c') {
			return []string{"高危操作（" + cmd + " -c）：可能执行任意内联脚本，禁止直接执行"}
		}
	case "python", "python3":
		if hasShortOption(args, 'c') {
			return []string{"高危操作（" + cmd + " -c）：可能执行任意内联代码，禁止直接执行"}
		}
	case "node", "nodejs":
		if hasShortOption(args, 'e') || hasShortOption(args, 'p') || hasShortFlag(args, "--eval") || hasShortFlag(args, "--print") {
			return []string{"高危操作（" + cmd + " -e）：可能执行任意内联代码，禁止直接执行"}
		}
	case "perl", "ruby", "lua":
		if hasShortOption(args, 'e') {
			return []string{"高危操作（" + cmd + " -e）：可能执行任意内联代码，禁止直接执行"}
		}
	case "php":
		if hasShortOption(args, 'r') {
			return []string{"高危操作（php -r）：可能执行任意内联代码，禁止直接执行"}
		}
	}
	return nil
}

// classifyCommandRisk decides whether a command may run directly or must be
// confirmed by the user. It errs on the side of confirmation: unknown
// commands, shell constructs and modifying commands all require a human.
func classifyCommandRisk(command string) AICommandRisk {
	return classifyCommandRiskWith(command, defaultCommandRiskOptions())
}

// classifyCommandRiskWith classifies a command using the given options; the
// command is only analyzed, never modified for execution.
func classifyCommandRiskWith(command string, opts AICommandRiskOptions) AICommandRisk {
	trimmed := strings.TrimSpace(command)
	if trimmed == "" {
		return AICommandRisk{Level: "confirm", RequiresConfirm: true, Reasons: []string{"命令为空，无法判断风险"}}
	}
	// Redirections whose target is explicitly /dev/null are harmless discards
	// and stay eligible for automatic execution. Any other redirection remains
	// a hazard and therefore requires explicit confirmation.
	segments, hazards := splitShellCommandWith(trimmed, false)
	reasons := append([]string(nil), hazards...)
	if len(segments) == 0 && len(hazards) == 0 {
		reasons = append(reasons, "无法解析命令，需人工确认")
	}
	if hasDanglingShellOperator(trimmed) {
		reasons = append(reasons, "Shell 连接符位置不完整，风险无法自动判断")
	}
	blockedReasons := []string{}
	for _, seg := range segments {
		blockedReasons = append(blockedReasons, blockedCommandReasons(seg)...)
		reasons = append(reasons, segmentRiskWith(seg, opts)...)
	}
	if len(segments) == 0 && len(hazards) > 0 {
		reasons = append(reasons, "命令结构无法完整解析，需人工确认")
	}
	blockedReasons = dedupeStrings(blockedReasons)
	reasons = dedupeStrings(reasons)
	if len(blockedReasons) > 0 {
		allReasons := dedupeStrings(append(blockedReasons, reasons...))
		return AICommandRisk{Level: "block", Blocked: true, RequiresConfirm: false, Reasons: allReasons}
	}
	if len(reasons) > 0 {
		return AICommandRisk{Level: "confirm", RequiresConfirm: true, Reasons: reasons}
	}
	return AICommandRisk{Level: "safe", RequiresConfirm: false}
}
