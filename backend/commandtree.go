package backend

import (
	"fmt"
	"path"
	"strings"
)

type CommandType string

const (
	CommandNormal      CommandType = "normal"
	CommandWrapper     CommandType = "wrapper"
	CommandExecutor    CommandType = "executor"
	CommandInterpreter CommandType = "interpreter"
)

// ParsedCommand holds a normalized command and its statically visible children.
// Args shares the immutable argv backing array. Dynamic and Privileged describe
// the tree for diagnostics; policy is applied separately to each node.
type ParsedCommand struct {
	Name       string
	Args       []string
	Type       CommandType
	Children   []*ParsedCommand
	Dynamic    bool
	Privileged bool

	hazards []string
}

var interpreterRegistry = map[string]bool{
	"sh": true, "bash": true, "zsh": true, "dash": true, "ksh": true, "fish": true,
	"python": true, "python3": true, "node": true, "nodejs": true,
	"perl": true, "ruby": true, "php": true, "lua": true,
	"eval": true, "source": true, ".": true,
}

// Limit expansion here, not during evaluation: a visible command at the
// boundary still receives its own hard-deny checks.
func buildParsedCommand(words []string, depth int) *ParsedCommand {
	if len(words) == 0 {
		return nil
	}
	node := &ParsedCommand{Args: words[1:], Type: CommandNormal}
	if words[0] == "" || strings.Contains(words[0], dynamicWordMarker) {
		node.Dynamic = true
		node.hazards = []string{"命令名称为空或包含动态展开，无法判断风险，需人工确认"}
		return node
	}
	node.Name = strings.ToLower(path.Base(words[0]))
	node.Privileged = node.Name == "sudo" || node.Name == "doas" || node.Name == "su"
	if depth > maxOuterExecutorDepth {
		node.hazards = []string{"外层执行器嵌套层级过深，风险无法自动判断，需人工确认"}
		return node
	}
	if spec, ok := launcherRegistry[node.Name]; ok {
		node.Type = spec.kind
		node.Dynamic = node.Name == "xargs" || node.Name == "parallel"
		node.applyExpansion(spec.parse(node.Args), depth)
	} else if interpreterRegistry[node.Name] {
		node.Type = CommandInterpreter
		node.Dynamic = true
	} else if node.Name == "find" {
		node.Children = findExecChildren(node.Args, depth)
	}
	return node
}

func (node *ParsedCommand) applyExpansion(res outerExecResult, depth int) {
	if res.reason != "" {
		node.hazards = append(node.hazards, res.reason)
	}
	if !res.parsed {
		if res.reason == "" {
			node.hazards = append(node.hazards, "无法解析外层命令，需人工确认")
		}
		return
	}
	if child := buildParsedCommand(res.inner, depth+1); child != nil {
		node.Children = append(node.Children, child)
	}
	if res.shellString == "" {
		return
	}
	if strings.Contains(res.shellString, dynamicWordMarker) {
		node.hazards = append(node.hazards, "外层执行器 "+node.Name+" 的内层命令包含动态展开，无法判断风险，需人工确认")
		node.Dynamic = true
		return
	}
	shell := parseShellProgram(res.shellString, depth+1)
	if shell.parseErr != nil {
		node.hazards = append(node.hazards, "外层执行器 "+node.Name+" 的内层命令语法无法解析，需人工确认")
		node.Dynamic = true
		return
	}
	node.Children = append(node.Children, shell.roots...)
	node.hazards = append(node.hazards, shell.hazards...)
}

func findExecChildren(args []string, depth int) []*ParsedCommand {
	var children []*ParsedCommand
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "-exec", "-execdir", "-ok", "-okdir":
			start := i + 1
			j := start
			for j < len(args) && args[j] != ";" && args[j] != `\;` && !(args[j] == "+" && j > start && args[j-1] == "{}") {
				j++
			}
			if child := buildParsedCommand(args[start:j], depth+1); child != nil {
				children = append(children, child)
			}
			i = j
		}
	}
	return children
}

// Each node owns only its own policy checks. A blacklist match or a wrapper
// hazard must never short-circuit evaluation of the children.
func evaluateParsedCommand(node *ParsedCommand, blacklist commandBlacklist, reasons, blocked *[]string) {
	*reasons = append(*reasons, node.hazards...)
	if node.Name == "" {
		return
	}
	rule := commandRules[node.Name]
	if reason := rule.denial(node.Name, node.Args); reason != "" {
		*blocked = append(*blocked, reason)
	}
	launcher := node.Type == CommandWrapper || node.Type == CommandExecutor
	if blacklist.matches(node.Name) {
		if rule.reason != "" && !launcher {
			*reasons = append(*reasons, "命令 "+node.Name+rule.reason+"，需人工确认")
		} else {
			*reasons = append(*reasons, fmt.Sprintf("命令 %q 在黑名单中，需人工确认", node.Name))
		}
	} else if !launcher {
		*reasons = append(*reasons, rule.confirmation(node.Name, node.Args)...)
	}
	if launcher && len(node.hazards) == 0 {
		if node.Type == CommandExecutor {
			*reasons = append(*reasons, "命令执行器 "+node.Name+" 可能动态执行其他命令，需人工确认")
		} else if len(node.Children) == 0 {
			*reasons = append(*reasons, "外层执行器 "+node.Name+" 缺少可分析的内层命令，需人工确认")
		}
	}
	for _, child := range node.Children {
		evaluateParsedCommand(child, blacklist, reasons, blocked)
	}
}
