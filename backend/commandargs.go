package backend

import (
	"path"
	"strings"
)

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

func firstNonFlag(args []string) (string, []string) {
	for i, a := range args {
		if !strings.HasPrefix(a, "-") {
			return strings.ToLower(a), args[i+1:]
		}
	}
	return "", nil
}

func checkFindArgs(args []string) []string {
	if hasArg(args, "-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls") {
		return []string{"find 带有删除或执行类参数，可能批量修改文件"}
	}
	if hasDynamicArg(args) {
		return []string{"find 参数包含动态展开，无法判断是否会删除或执行命令"}
	}
	return nil
}

func checkSedArgs(args []string) []string {
	if hasDynamicArg(args) {
		return []string{"sed 参数包含动态展开，无法判断脚本或选项，需人工确认"}
	}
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
}

func checkAwkArgs(args []string) []string {
	if hasDynamicArg(args) {
		return []string{"awk 参数包含动态展开，无法判断脚本内容，需人工确认"}
	}
	joined := strings.ToLower(strings.Join(args, " "))
	if strings.Contains(joined, "system(") || strings.Contains(joined, "getline") || strings.ContainsAny(joined, ">|") {
		return []string{"awk 脚本可能执行外部命令或读写文件"}
	}
	return nil
}

func checkTarArgs(args []string) []string {
	if hasDynamicArg(args) {
		return []string{"tar 参数包含动态展开，无法判断是否仅为列表操作"}
	}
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
}

func checkUnzipArgs(args []string) []string {
	if hasDynamicArg(args) {
		return []string{"unzip 参数包含动态展开，无法判断是否仅为列表操作"}
	}
	if hasArg(args, "-l", "-Z") {
		return nil
	}
	return []string{"unzip 可能解压并写入或覆盖文件"}
}

func checkGitArgs(args []string) []string {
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
		if hasArg(rest, "--get", "--get-all", "--list", "-l") {
			return nil
		}
		if hasDynamicArg(rest) {
			return []string{"git config 参数包含动态展开，无法判断是读取还是修改配置"}
		}
		if len(rest) == 1 && !strings.HasPrefix(rest[0], "-") {
			return nil
		}
		return []string{"git config 可能修改配置"}
	default:
		return []string{"git 子命令 " + sub + " 可能修改仓库状态，需人工确认"}
	}
}

func checkSystemctlArgs(args []string) []string {
	sub, _ := firstNonFlag(args)
	switch sub {
	case "status", "is-active", "is-enabled", "is-failed", "list-units", "list-unit-files", "show", "cat":
		return nil
	default:
		return []string{"systemctl 可能修改服务状态"}
	}
}

func checkIpArgs(args []string) []string {
	sub, rest := firstNonFlag(args)
	switch sub {
	case "addr", "address", "a", "route", "r", "link", "l", "neigh", "neighbor", "n", "rule", "ru", "tunnel", "tun":
		if hasDynamicArg(rest) {
			return []string{"ip 参数包含动态展开，无法判断是否修改网络配置"}
		}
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
}

func checkIfconfigArgs(args []string) []string {
	if hasDynamicArg(args) {
		return []string{"ifconfig 参数包含动态展开，无法判断是否修改网络接口配置"}
	}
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
}

func checkMountArgs(args []string) []string {
	if len(args) > 0 {
		return []string{"mount 带参数时可能挂载或修改挂载点"}
	}
	return nil
}

func checkHostnameArgs(args []string) []string {
	for _, a := range args {
		if !strings.HasPrefix(a, "-") {
			return []string{"hostname 指定名称时可能修改主机名"}
		}
	}
	return nil
}

// Each allowed option records whether it consumes a value.
var curlOptions = map[string]bool{
	"-s": false, "-S": false, "-L": false, "-I": false, "-i": false, "-v": false,
	"-f": false, "-k": false, "-4": false, "-6": false, "-g": false, "--head": false,
	"--silent": false, "--show-error": false, "--location": false, "--fail": false,
	"--insecure": false, "--compressed": false, "--verbose": false, "--get": false,
	"-H": true, "--header": true, "-A": true, "--user-agent": true, "-u": true,
	"--user": true, "-m": true, "--max-time": true, "--connect-timeout": true,
	"--retry": true, "-b": true, "--cookie": true, "-w": true, "--write-out": true,
}

func checkCurlArgs(args []string) []string {
	if hasDynamicArg(args) {
		return []string{"curl 参数包含动态展开，无法判断是否会写入文件或修改远程状态"}
	}
	for j := 0; j < len(args); j++ {
		a := args[j]
		if !strings.HasPrefix(a, "-") || a == "-" {
			continue
		}
		name := a
		if eq := strings.IndexByte(a, '='); eq > 0 {
			name = a[:eq]
		}
		takesValue, allowed := curlOptions[name]
		if !allowed {
			return []string{"curl 带有可能写入文件或修改远程状态的选项（" + name + "）"}
		}
		if takesValue && !strings.Contains(a, "=") {
			j++
		}
	}
	return nil
}

func checkDockerArgs(args []string) []string {
	sub, rest := firstNonFlag(args)
	switch sub {
	case "ps", "images", "logs", "inspect", "version", "info", "stats":
		if sub == "logs" && hasDynamicArg(args) {
			return []string{"docker logs 参数包含动态展开，无法判断是否会持续跟随输出"}
		}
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
}

func checkKubectlArgs(args []string) []string {
	sub, rest := firstNonFlag(args)
	switch sub {
	case "get", "describe", "logs", "version", "explain", "api-resources", "cluster-info":
		if sub == "logs" && hasDynamicArg(args) {
			return []string{"kubectl logs 参数包含动态展开，无法判断是否会持续跟随输出"}
		}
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
}

func checkJournalctlArgs(args []string) []string {
	if hasDynamicArg(args) {
		return []string{"journalctl 参数包含动态展开，无法判断是否修改日志或持续跟随"}
	}
	for _, a := range args {
		low := strings.ToLower(a)
		if strings.HasPrefix(low, "--vacuum") || hasArg([]string{low}, "--rotate", "--flush", "--sync", "--relinquish-var", "--smart-relinquish-var", "--setup-keys", "--update-catalog", "-f", "--follow") {
			return []string{"journalctl 带有可能修改日志或持续跟随的选项"}
		}
	}
	return nil
}

func checkDmesgArgs(args []string) []string {
	if hasDynamicArg(args) {
		return []string{"dmesg 参数包含动态展开，无法判断是否清空日志或持续跟随"}
	}
	for _, a := range args {
		low := strings.ToLower(a)
		if hasArg([]string{low}, "-c", "--clear", "-C", "--read-clear", "-n", "--console-level", "-D", "--console-off", "-E", "--console-on", "-f", "--follow", "-w", "--follow-new") {
			return []string{"dmesg 带有可能清空日志、修改控制台或持续跟随的选项"}
		}
	}
	return nil
}

func checkPingArgs(args []string) []string {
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

func hasUploadFileArg(args []string) bool {
	for _, a := range args {
		if a == "--upload-file" || a == "-T" || strings.HasPrefix(a, "--upload-file=") || (strings.HasPrefix(a, "-T") && len(a) > 2) {
			return true
		}
	}
	return false
}
