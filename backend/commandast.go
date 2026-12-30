package backend

import (
	"strings"

	"mvdan.cc/sh/v3/syntax"
)

// dynamicWordMarker stands in for a word part whose value is only known at
// runtime (parameter/arithmetic expansion, command substitution, process
// substitution or extended glob). NUL cannot appear in a shell word, so it
// can never collide with a literal argument.
const dynamicWordMarker = "\x00"

type wordInfo struct {
	text   string
	static bool
}

// wordInfoOf renders one shell word for the existing argument rule table.
// Fully literal words are dequoted (so `sed -n '1,5p'` yields "1,5p");
// runtime-expanded words keep any literal prefix/suffix (for example the
// "-i" in -i$SUFFIX) and carry dynamicWordMarker for the unknown part.
func wordInfoOf(w *syntax.Word) wordInfo {
	if w == nil {
		return wordInfo{static: true}
	}
	return wordPartsInfo(w.Parts)
}

func wordPartsInfo(parts []syntax.WordPart) wordInfo {
	var b strings.Builder
	static := true
	for _, part := range parts {
		switch p := part.(type) {
		case *syntax.Lit:
			b.WriteString(p.Value)
		case *syntax.SglQuoted:
			b.WriteString(p.Value)
		case *syntax.DblQuoted:
			inner := wordPartsInfo(p.Parts)
			b.WriteString(inner.text)
			if !inner.static {
				static = false
			}
		default:
			b.WriteString(dynamicWordMarker)
			static = false
		}
	}
	return wordInfo{text: b.String(), static: static}
}

func hasDynamicArg(args []string) bool {
	for _, a := range args {
		if strings.Contains(a, dynamicWordMarker) {
			return true
		}
	}
	return false
}

// analyzeRedirect classifies one AST redirect. Only redirections that discard
// to /dev/null and file-descriptor duplication/closing ([n]>&m, [n]<&m,
// [n]>&-) are provably free of file writes; every other target (including
// [n]>&file and a word that only expands at runtime) requires confirmation.
func analyzeRedirect(r *syntax.Redirect) []string {
	if r == nil {
		return nil
	}
	target := wordInfoOf(r.Word)
	switch r.Op {
	case syntax.DplIn, syntax.DplOut:
		if target.static && (isAllDigits(target.text) || target.text == "-") {
			return nil
		}
		if r.Op == syntax.DplOut && target.static && isDevNullTarget(target.text) {
			return nil
		}
		if r.Op == syntax.DplOut {
			return []string{"包含输出重定向，可能覆盖或修改文件"}
		}
		return []string{"包含输入重定向，可能读取文件或注入内容"}
	case syntax.Hdoc, syntax.DashHdoc, syntax.WordHdoc:
		return []string{"包含输入重定向或 Here-doc，风险无法自动判断"}
	case syntax.RdrOut, syntax.AppOut, syntax.RdrClob, syntax.AppClob,
		syntax.RdrAll, syntax.RdrAllClob, syntax.AppAll, syntax.AppAllClob:
		if target.static && isDevNullTarget(target.text) {
			return nil
		}
		return []string{"包含输出重定向，可能覆盖或修改文件"}
	case syntax.RdrIn:
		if target.static && isDevNullTarget(target.text) {
			return nil
		}
		return []string{"包含输入重定向，可能读取文件或注入内容"}
	case syntax.RdrInOut:
		if target.static && isDevNullTarget(target.text) {
			return nil
		}
		return []string{"包含输入输出重定向，可能读写文件"}
	default:
		return []string{"包含无法识别的重定向，风险无法自动判断"}
	}
}

// callExprWords converts one AST simple command into the argv words used by
// the rule table. Environment assignments before the command are separate
// Assign nodes and are not arguments; nested substitutions inside them and
// inside arguments are visited by the surrounding syntax.Walk.
func callExprWords(c *syntax.CallExpr) (words []string, dynamic bool, ok bool) {
	if c == nil || len(c.Args) == 0 {
		return nil, false, false
	}
	first := wordInfoOf(c.Args[0])
	if !first.static {
		return nil, true, false
	}
	words = make([]string, 0, len(c.Args))
	words = append(words, first.text)
	for _, arg := range c.Args[1:] {
		words = append(words, wordInfoOf(arg).text)
	}
	return words, false, true
}

// parsedShellProgram is the structural part of one parsed shell program plus
// its simple commands as ParsedCommand roots.
type parsedShellProgram struct {
	roots    []*ParsedCommand
	hazards  []string
	parseErr error
}

// parseShellProgram parses a command with mvdan.cc/sh's Bash parser and walks
// the resulting AST. Structural constructs that cannot be proven read-only
// become hazards, and every simple command (including nested command
// substitutions, subshells, loops and function bodies) becomes a root for the
// later risk evaluation.
func parseShellProgram(command string, depth int) parsedShellProgram {
	parser := syntax.NewParser(syntax.Variant(syntax.LangBash))
	file, err := parser.Parse(strings.NewReader(command), "")
	if err != nil {
		return parsedShellProgram{parseErr: err}
	}
	var result parsedShellProgram
	addHazard := func(s string) {
		if s != "" {
			result.hazards = append(result.hazards, s)
		}
	}
	syntax.Walk(file, func(node syntax.Node) bool {
		switch n := node.(type) {
		case *syntax.Stmt:
			if n.Background || n.Coprocess || n.Disown {
				addHazard("包含后台执行，命令可能在后台继续运行或修改状态")
			}
		case *syntax.Redirect:
			for _, reason := range analyzeRedirect(n) {
				addHazard(reason)
			}
		case *syntax.CallExpr:
			words, dynamic, ok := callExprWords(n)
			if !ok {
				if dynamic {
					addHazard("命令名称包含动态展开，无法判断风险，需人工确认")
				}
				break
			}
			if parsed := buildParsedCommand(words, depth); parsed != nil {
				result.roots = append(result.roots, parsed)
			}
		case *syntax.CmdSubst:
			addHazard("包含命令替换，可能执行额外命令")
		case *syntax.ProcSubst:
			addHazard("包含进程替换，风险无法自动判断")
		case *syntax.Subshell:
			addHazard("包含子 shell 或命令分组，风险无法自动判断")
		case *syntax.Block:
			addHazard("包含命令分组，风险无法自动判断")
		case *syntax.IfClause, *syntax.WhileClause, *syntax.ForClause, *syntax.CaseClause, *syntax.RepeatClause, *syntax.TryClause:
			addHazard("包含 Shell 控制结构，风险无法自动判断")
		case *syntax.FuncDecl:
			addHazard("包含函数定义，风险无法自动判断")
		case *syntax.TestClause:
			addHazard("包含 Shell 测试表达式，风险无法自动判断")
		case *syntax.ArithmCmd:
			addHazard("包含算术命令，可能修改变量，风险无法自动判断")
		case *syntax.LetClause:
			addHazard("包含 let 算术命令，可能修改变量，需人工确认")
		case *syntax.DeclClause:
			addHazard("包含变量声明命令，可能修改 Shell 状态，需人工确认")
		case *syntax.CoprocClause:
			addHazard("包含后台执行，命令可能在后台继续运行或修改状态")
		}
		return true
	})
	return result
}

// analyzeShellCommand parses a command with mvdan.cc/sh's Bash parser and
// walks the resulting AST. Every simple command at any nesting depth is
// classified, and structural constructs that cannot be proven read-only are
// reported as confirmation reasons. It returns ordinary reasons and hard-block
// reasons separately; parseErr is non-nil when the shell syntax is invalid.
func analyzeShellCommand(command string, opts AICommandRiskOptions) (reasons, blocked []string, parseErr error) {
	program := parseShellProgram(command, 0)
	if program.parseErr != nil {
		return nil, nil, program.parseErr
	}
	if len(program.roots) == 0 && len(program.hazards) == 0 {
		return []string{"未识别到可执行命令，需人工确认"}, nil, nil
	}
	reasons = program.hazards
	blacklist := opts.matcher()
	for _, root := range program.roots {
		evaluateParsedCommand(root, blacklist, &reasons, &blocked)
	}
	return reasons, blocked, nil
}
