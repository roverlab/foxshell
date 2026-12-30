package backend

import "strings"

const maxOuterExecutorDepth = 16

// outerExecResult is the outcome of parsing one command-launching wrapper.
// inner holds the wrapped command as argv words; shellString holds a wrapped
// command that the wrapper evaluates with a shell (watch, flock -c).
// parsed is false when the wrapper's options cannot be understood safely.
type outerExecResult struct {
	inner       []string
	shellString string
	reason      string
	parsed      bool
}

func wrapperUnparsed(reason string) outerExecResult {
	return outerExecResult{reason: reason}
}

func wrapperConfirm(reason string) outerExecResult {
	return outerExecResult{reason: reason, parsed: true}
}

type launcherSpec struct {
	kind  CommandType
	parse func([]string) outerExecResult
}

// Register the command type and parser together so they cannot drift apart.
var launcherRegistry = map[string]launcherSpec{
	"time":     {CommandWrapper, parseTimeWrapper},
	"timeout":  {CommandWrapper, simpleWrapper("timeout", 1, "--preserve-status --foreground -v --verbose", "-s --signal -k --kill-after")},
	"nice":     {CommandWrapper, simpleWrapper("nice", 0, "--help --version", "-n --adjustment")},
	"ionice":   {CommandWrapper, simpleWrapper("ionice", 0, "-t --ignore --help --version", "-c --class -n --classdata")},
	"stdbuf":   {CommandWrapper, simpleWrapper("stdbuf", 0, "--help --version", "-i --input -o --output -e --error")},
	"setsid":   {CommandWrapper, parseSetsidWrapper},
	"nohup":    {CommandWrapper, parseNohupWrapper},
	"command":  {CommandWrapper, namedParser("command", parseCommandWrapper)},
	"builtin":  {CommandWrapper, namedParser("builtin", parseCommandWrapper)},
	"env":      {CommandWrapper, parseEnvWrapper},
	"sudo":     {CommandWrapper, namedParser("sudo", parsePrivilegeWrapper)},
	"doas":     {CommandWrapper, namedParser("doas", parsePrivilegeWrapper)},
	"watch":    {CommandExecutor, parseWatchWrapper},
	"xargs":    {CommandExecutor, parseXargsWrapper},
	"flock":    {CommandExecutor, parseFlockWrapper},
	"chroot":   {CommandExecutor, parseChrootWrapper},
	"parallel": {CommandExecutor, parseParallelWrapper},
}

func namedParser(name string, parse func(string, []string) outerExecResult) func([]string) outerExecResult {
	return func(args []string) outerExecResult { return parse(name, args) }
}

// simpleWrapper handles transparent launchers with fixed option arity.
// positional counts operands before the command, e.g. timeout's duration.
func simpleWrapper(name string, positional int, flags, values string) func([]string) outerExecResult {
	noValue, withValue := strings.Fields(flags), strings.Fields(values)
	return func(args []string) outerExecResult {
		res := outerExecResult{parsed: true}
		for len(args) > 0 {
			a := args[0]
			if a == "--" {
				args = args[1:]
				break
			}
			if !strings.HasPrefix(a, "-") || a == "-" {
				break
			}
			args = args[1:]
			if optionHasDynamic(a) {
				return wrapperUnparsed(name + " 的选项包含动态展开，需人工确认")
			}
			if name == "ionice" && (a == "-p" || a == "--pid" || strings.HasPrefix(a, "--pid=")) {
				return wrapperConfirm("ionice 修改现有进程的 IO 优先级，需人工确认")
			}
			if hasArg(noValue, a) || (name == "nice" && isAllDigits(a[1:])) {
				continue
			}
			if hasArg(withValue, a) {
				if len(args) == 0 {
					return wrapperUnparsed(name + " 的选项值缺失，需人工确认")
				}
				if optionHasDynamic(args[0]) {
					res.reason = name + " 的选项值包含动态展开，需人工确认"
				}
				args = args[1:]
				continue
			}
			// Attached short value (-oL) or long value (--output=L).
			key, _, attached := strings.Cut(a, "=")
			if a[1] != '-' {
				key, attached = a[:2], len(a) > 2
			}
			if !attached || !hasArg(withValue, key) {
				return wrapperUnparsed(name + " 的选项无法解析，需人工确认")
			}
		}
		if len(args) <= positional {
			return wrapperUnparsed(name + " 缺少可确定的参数或内层命令，需人工确认")
		}
		if hasDynamicArg(args[:positional]) {
			res.reason = name + " 的参数包含动态展开，需人工确认"
		}
		res.inner = args[positional:]
		return res
	}
}

func optionHasDynamic(o string) bool {
	return strings.Contains(o, dynamicWordMarker)
}

// parseTimeWrapper handles /usr/bin/time. The shell `time` keyword is a
// TimeClause and is handled transparently by the AST walker instead.
func parseTimeWrapper(args []string) outerExecResult {
	res := outerExecResult{parsed: true}
	j := 0
	for j < len(args) {
		a := args[j]
		if a == "--" {
			j++
			break
		}
		if !strings.HasPrefix(a, "-") || a == "-" {
			break
		}
		if optionHasDynamic(a) {
			return wrapperUnparsed("time 的选项包含动态展开，需人工确认")
		}
		switch {
		case a == "-p" || a == "--portability" || a == "-q" || a == "--quiet" || a == "-v" || a == "--verbose":
			j++
		case a == "-a" || a == "--append":
			res.reason = "time 可能将计时结果追加写入文件，需人工确认"
			j++
		case a == "-o" || a == "--output":
			res.reason = "time 可能将计时结果写入文件，需人工确认"
			j += 2
		case a == "-f" || a == "--format":
			j += 2
		case (strings.HasPrefix(a, "-o") && len(a) > 2) || strings.HasPrefix(a, "--output="):
			res.reason = "time 可能将计时结果写入文件，需人工确认"
			j++
		case (strings.HasPrefix(a, "-f") && len(a) > 2) || strings.HasPrefix(a, "--format="):
			j++
		default:
			return wrapperUnparsed("time 的选项无法解析，需人工确认")
		}
	}
	if j < len(args) {
		res.inner = args[j:]
	}
	return res
}

func parseSetsidWrapper(args []string) outerExecResult {
	res := outerExecResult{reason: "setsid 可能在新的会话中运行或后台执行命令，需人工确认", parsed: true}
	j := 0
	for j < len(args) {
		a := args[j]
		if a == "--" {
			j++
			break
		}
		if !strings.HasPrefix(a, "-") || a == "-" {
			break
		}
		switch a {
		case "-c", "--ctty", "-f", "--fork", "-w", "--wait", "-h", "--help", "-V", "--version":
			j++
		default:
			return wrapperUnparsed("setsid 的选项无法解析，需人工确认")
		}
	}
	if j < len(args) {
		res.inner = args[j:]
	}
	return res
}

func parseNohupWrapper(args []string) outerExecResult {
	if len(args) == 0 {
		return wrapperConfirm("nohup 可能创建 nohup.out 文件，需人工确认")
	}
	if strings.HasPrefix(args[0], "-") {
		return wrapperUnparsed("nohup 的选项无法解析，需人工确认")
	}
	return outerExecResult{
		inner:  args,
		reason: "nohup 可能创建 nohup.out 文件，需人工确认",
		parsed: true,
	}
}

func parseCommandWrapper(cmd string, args []string) outerExecResult {
	j := 0
	for j < len(args) {
		a := args[j]
		if a == "--" {
			j++
			break
		}
		if a == "-p" {
			j++
			continue
		}
		if a == "-v" || a == "-V" {
			return wrapperConfirm("命令 " + cmd + " 仅查询命令位置，仍需人工确认")
		}
		if strings.HasPrefix(a, "-") {
			return wrapperUnparsed("命令 " + cmd + " 的选项无法解析，需人工确认")
		}
		break
	}
	if j >= len(args) {
		return wrapperConfirm("命令 " + cmd + " 缺少可分析的内层命令，需人工确认")
	}
	return outerExecResult{inner: args[j:], parsed: true}
}

func parseEnvWrapper(args []string) outerExecResult {
	const envReason = `命令 "env" 可能访问敏感信息、网络或修改系统状态，需人工确认`
	res := outerExecResult{reason: envReason, parsed: true}
	j := 0
	for j < len(args) {
		a := args[j]
		if a == "--" {
			j++
			break
		}
		if a == "-S" || a == "--split-string" || strings.HasPrefix(a, "--split-string=") ||
			(strings.HasPrefix(a, "-S") && len(a) > 2) {
			return wrapperUnparsed("env 使用 -S/--split-string 解析命令，风险无法自动判断，需人工确认")
		}
		if a == "-" || a == "-i" || a == "--ignore-environment" || a == "-0" || a == "--null" ||
			a == "-v" || a == "--debug" {
			j++
			continue
		}
		if a == "-u" || a == "--unset" || a == "-C" || a == "--chdir" {
			j += 2
			continue
		}
		if strings.HasPrefix(a, "--unset=") || strings.HasPrefix(a, "--chdir=") ||
			(strings.HasPrefix(a, "-u") && len(a) > 2) || (strings.HasPrefix(a, "-C") && len(a) > 2) {
			j++
			continue
		}
		if strings.HasPrefix(a, "-") {
			return wrapperUnparsed("env 带有选项，无法判断其后续命令风险")
		}
		break
	}
	for j < len(args) && isEnvAssignment(args[j]) {
		j++
	}
	if j < len(args) {
		res.inner = args[j:]
	}
	return res
}

func parseWatchWrapper(args []string) outerExecResult {
	reason := "watch 会重复执行命令，需人工确认"
	direct := false
	j := 0
	for j < len(args) {
		a := args[j]
		if a == "--" {
			j++
			break
		}
		if !strings.HasPrefix(a, "-") || a == "-" {
			break
		}
		if optionHasDynamic(a) {
			return wrapperUnparsed("watch 的选项包含动态展开，需人工确认")
		}
		switch {
		case a == "-n" || a == "--interval" || a == "-q" || a == "--equexit":
			j += 2
		case (strings.HasPrefix(a, "-n") && len(a) > 2) || strings.HasPrefix(a, "--interval=") ||
			strings.HasPrefix(a, "--equexit="):
			j++
		case a == "-x" || a == "--exec":
			direct = true
			j++
		case a == "-b" || a == "--beep" || a == "-c" || a == "--color" || a == "-C" || a == "--no-color" ||
			a == "-d" || a == "--differences" || strings.HasPrefix(a, "--differences=") ||
			a == "-e" || a == "--errexit" || a == "-f" || a == "--follow" ||
			a == "-g" || a == "--chgexit" || a == "-p" || a == "--precise" ||
			a == "-r" || a == "--no-rerun" || a == "-t" || a == "--no-title" ||
			a == "-w" || a == "--no-wrap":
			j++
		default:
			return wrapperUnparsed("watch 的选项无法解析，需人工确认")
		}
	}
	if j >= len(args) {
		return wrapperConfirm(reason)
	}
	if direct {
		return outerExecResult{inner: args[j:], reason: reason, parsed: true}
	}
	return outerExecResult{shellString: strings.Join(args[j:], " "), reason: reason, parsed: true}
}

func parseXargsWrapper(args []string) outerExecResult {
	reason := "xargs 会根据标准输入构造并执行命令，需人工确认"
	j := 0
	for j < len(args) {
		a := args[j]
		if a == "--" {
			j++
			break
		}
		if !strings.HasPrefix(a, "-") || a == "-" {
			break
		}
		if optionHasDynamic(a) {
			return wrapperUnparsed("xargs 的选项包含动态展开，需人工确认")
		}
		if strings.HasPrefix(a, "--") {
			name := a
			if eq := strings.IndexByte(a, '='); eq > 0 {
				name = a[:eq]
			}
			switch name {
			case "--arg-file", "--delimiter", "--eof", "--max-args", "--max-procs", "--max-chars", "--process-slot-var":
				if !strings.Contains(a, "=") {
					j++
				}
				j++
			case "--replace", "--max-lines":
				j++
			case "--null", "--open-tty", "--interactive", "--no-run-if-empty", "--verbose", "--exit", "--show-limits", "--help", "--version":
				j++
			default:
				return wrapperUnparsed("xargs 的选项无法解析，需人工确认")
			}
			continue
		}
		// Short option cluster. Required-value options: a d E I L n P s.
		// Optional-value options: e i l. Flags: 0 o p r t x.
		s := a[1:]
		consumeNext := false
		ok := len(s) > 0
		for k := 0; k < len(s); k++ {
			ch := s[k]
			switch ch {
			case '0', 'o', 'p', 'r', 't', 'x':
				continue
			case 'a', 'd', 'E', 'I', 'L', 'n', 'P', 's':
				if k == len(s)-1 {
					consumeNext = true
				}
				k = len(s)
			case 'e', 'i', 'l':
				k = len(s)
			default:
				ok = false
				k = len(s)
			}
		}
		if !ok {
			return wrapperUnparsed("xargs 的选项无法解析，需人工确认")
		}
		j++
		if consumeNext {
			j++
		}
	}
	if j >= len(args) {
		return wrapperConfirm(reason)
	}
	return outerExecResult{inner: args[j:], reason: reason, parsed: true}
}

func parseFlockWrapper(args []string) outerExecResult {
	reason := "flock 会创建或锁定文件并执行命令，需人工确认"
	res := outerExecResult{reason: reason, parsed: true}
	commandString := ""
	j := 0
	for j < len(args) {
		a := args[j]
		if a == "--" {
			j++
			break
		}
		if !strings.HasPrefix(a, "-") || a == "-" {
			break
		}
		if optionHasDynamic(a) {
			return wrapperUnparsed("flock 的选项包含动态展开，需人工确认")
		}
		switch {
		case a == "-s" || a == "--shared" || a == "-x" || a == "--exclusive" || a == "-n" ||
			a == "--nonblock" || a == "-u" || a == "--unlock" || a == "-o" || a == "--close" ||
			a == "-F" || a == "--no-fork" || a == "-v" || a == "--verbose":
			j++
		case a == "-w" || a == "--wait" || a == "--timeout" || a == "-E" || a == "--conflict-exit-code":
			j += 2
		case a == "-c" || a == "--command":
			if j+1 >= len(args) {
				return wrapperUnparsed("flock 缺少 -c 的命令内容，需人工确认")
			}
			commandString = args[j+1]
			j += 2
		case (strings.HasPrefix(a, "-c") && len(a) > 2) || strings.HasPrefix(a, "--command="):
			commandString = strings.TrimPrefix(strings.TrimPrefix(a, "--command="), "-c")
			j++
		case strings.HasPrefix(a, "--wait=") || strings.HasPrefix(a, "--timeout=") ||
			strings.HasPrefix(a, "--conflict-exit-code="):
			j++
		default:
			return wrapperUnparsed("flock 的选项无法解析，需人工确认")
		}
	}
	if commandString != "" {
		res.shellString = commandString
		return res
	}
	// flock [options] FILE|DIR COMMAND [ARG]...
	if j >= len(args) {
		return res
	}
	j++
	if j < len(args) {
		res.inner = args[j:]
	}
	return res
}

func parseChrootWrapper(args []string) outerExecResult {
	res := outerExecResult{reason: "chroot 可能切换根目录并执行命令，需人工确认", parsed: true}
	j := 0
	for j < len(args) {
		a := args[j]
		if a == "--" {
			j++
			break
		}
		if !strings.HasPrefix(a, "-") || a == "-" {
			break
		}
		if optionHasDynamic(a) {
			return wrapperUnparsed("chroot 的选项包含动态展开，需人工确认")
		}
		switch {
		case a == "--skip-chdir" || a == "--help" || a == "--version":
			j++
		case strings.HasPrefix(a, "--groups=") || strings.HasPrefix(a, "--userspec="):
			j++
		case a == "--groups" || a == "--userspec":
			j += 2
		default:
			return wrapperUnparsed("chroot 的选项无法解析，需人工确认")
		}
	}
	// chroot NEWROOT [COMMAND [ARG]...]
	if j >= len(args) {
		return res
	}
	j++
	if j < len(args) {
		res.inner = args[j:]
	}
	return res
}

var sudoValueOpts = map[string]bool{
	"-u": true, "--user": true, "-g": true, "--group": true,
	"-C": true, "--close-from": true, "-D": true, "--chdir": true,
	"-p": true, "--prompt": true, "-r": true, "--role": true,
	"-t": true, "--type": true, "-T": true, "--command-timeout": true,
	"-U": true, "--other-user": true, "-R": true, "--chroot": true,
}

var sudoFlagOpts = map[string]bool{
	"-A": true, "-b": true, "-E": true, "-H": true, "-i": true,
	"-k": true, "-K": true, "-l": true, "-n": true, "-P": true,
	"-S": true, "-s": true, "-v": true, "-V": true, "-e": true,
}

var doasValueOpts = map[string]bool{"-C": true, "-u": true}

var doasFlagOpts = map[string]bool{"-n": true, "-s": true, "-L": true, "-v": true}

func parsePrivilegeWrapper(cmd string, args []string) outerExecResult {
	var valueOpts, flagOpts map[string]bool
	if cmd == "sudo" {
		valueOpts = sudoValueOpts
		flagOpts = sudoFlagOpts
	} else {
		valueOpts = doasValueOpts
		flagOpts = doasFlagOpts
	}
	j := 0
	for j < len(args) {
		a := args[j]
		if a == "--" {
			j++
			break
		}
		if a == "-" || !strings.HasPrefix(a, "-") {
			break
		}
		if valueOpts[a] {
			j += 2
			continue
		}
		if flagOpts[a] {
			j++
			continue
		}
		if strings.HasPrefix(a, "--") {
			name := a
			if eq := strings.IndexByte(a, '='); eq > 0 {
				name = a[:eq]
			}
			if eq := strings.IndexByte(a, '='); eq > 0 && valueOpts[name] {
				j++
				continue
			}
			if flagOpts[name] {
				j++
				continue
			}
			return wrapperUnparsed("命令 " + cmd + " 的选项无法解析，需人工确认")
		}
		// Short option with an attached value (-uroot) or clustered flags.
		attached := false
		for opt := range valueOpts {
			if len(opt) == 2 && strings.HasPrefix(a, opt) && len(a) > 2 {
				attached = true
				break
			}
		}
		if attached {
			j++
			continue
		}
		clusterOK := len(a) > 2
		for _, ch := range a[1:] {
			if !flagOpts["-"+string(ch)] {
				clusterOK = false
				break
			}
		}
		if clusterOK {
			j++
			continue
		}
		return wrapperUnparsed("命令 " + cmd + " 的选项无法解析，需人工确认")
	}
	if j >= len(args) {
		return wrapperConfirm("命令 " + cmd + " 缺少可分析的内层命令，需人工确认")
	}
	return outerExecResult{inner: args[j:], parsed: true}
}

var parallelValueOpts = map[string]bool{
	"-j": true, "--jobs": true, "-S": true, "--sshlogin": true, "--sshloginfile": true,
	"-a": true, "--arg-file": true, "-C": true, "--colsep": true, "--delimiter": true,
	"-d": true, "-N": true, "--max-args": true, "-n": true, "-L": true, "--max-lines": true,
	"--max-replace-args": true, "--max-chars": true, "-s": true, "--joblog": true,
	"--resume-failed": true, "--retries": true, "--timeout": true, "--delay": true,
	"--load": true, "--memfree": true, "--nice": true, "--results": true,
	"--tagstring": true, "--env": true, "--rpl": true, "--shell": true,
	"--tmpdir": true, "--workdir": true, "--wd": true, "--halt": true,
	"--block": true, "--pipepart": true, "--header": true, "--recstart": true,
	"--recend": true, "--shard": true, "-I": true, "--replace": true,
}

var parallelFlagOpts = map[string]bool{
	"-k": true, "--keep-order": true, "-g": true, "--group": true,
	"-u": true, "--ungroup": true, "--line-buffer": true, "--tag": true,
	"-v": true, "--verbose": true, "--dry-run": true, "--will-cite": true,
	"--gnu": true, "-q": true, "--quote": true, "--plain": true, "--fast": true,
	"-p": true, "--progress": true, "--eta": true, "--bar": true,
	"--transfer": true, "--return": true, "--cleanup": true, "--plus": true,
	"--nonall": true, "--onall": true, "--help": true, "--version": true,
}

func parseParallelWrapper(args []string) outerExecResult {
	const reason = "parallel 会动态构造并执行命令，需人工确认"
	valueOpts := parallelValueOpts
	flagOpts := parallelFlagOpts
	j := 0
	for j < len(args) {
		a := args[j]
		if a == "--" {
			j++
			break
		}
		if a == "-" || !strings.HasPrefix(a, "-") {
			break
		}
		if optionHasDynamic(a) {
			return wrapperUnparsed("parallel 的选项包含动态展开，需人工确认")
		}
		if strings.HasPrefix(a, "--") {
			name := a
			if eq := strings.IndexByte(a, '='); eq > 0 {
				name = a[:eq]
			}
			if valueOpts[name] {
				if strings.Contains(a, "=") {
					j++
				} else {
					j += 2
				}
				continue
			}
			if flagOpts[name] {
				j++
				continue
			}
			return wrapperUnparsed("parallel 的选项无法解析，需人工确认")
		}
		if valueOpts[a] {
			j += 2
			continue
		}
		if flagOpts[a] {
			j++
			continue
		}
		attached := false
		for opt := range valueOpts {
			if len(opt) == 2 && strings.HasPrefix(a, opt) && len(a) > 2 {
				attached = true
				break
			}
		}
		if attached {
			j++
			continue
		}
		return wrapperUnparsed("parallel 的选项无法解析，需人工确认")
	}
	if j >= len(args) {
		return wrapperConfirm(reason)
	}
	rest := args[j:]
	commandArgs := rest
	for i, a := range rest {
		if a == ":::" || a == "::::" || a == ":::::" {
			commandArgs = rest[:i]
			break
		}
	}
	if len(commandArgs) == 0 {
		return wrapperConfirm(reason)
	}
	return outerExecResult{shellString: strings.Join(commandArgs, " "), reason: reason, parsed: true}
}
