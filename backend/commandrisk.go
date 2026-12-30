package backend

import (
	"path"
	"slices"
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

type riskLevel string

const (
	riskSafe       riskLevel = "safe"
	riskConfirm    riskLevel = "confirm"
	riskBlock      riskLevel = "block"
	riskFullAccess riskLevel = "full_access"
)

func newCommandRisk(level riskLevel, reasons ...string) AICommandRisk {
	return AICommandRisk{Level: string(level), RequiresConfirm: level == riskConfirm, Blocked: level == riskBlock, Reasons: reasons}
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

// AICommandRiskOptions tunes command risk classification from the local AI
// configuration.
type AICommandRiskOptions struct {
	// Blacklist holds command names (or path.Match patterns) that always
	// require confirmation, even when the built-in rules would allow them.
	Blacklist []string
}

var defaultBlacklistTemplate = func() []string {
	var names []string
	for name, rule := range commandRules {
		if rule.defaultBlacklist {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	return names
}()

func defaultAIBlacklist() []string {
	return append([]string(nil), defaultBlacklistTemplate...)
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

type commandBlacklist struct {
	exact    map[string]bool
	patterns []string
}

var defaultMatcher = compileBlacklist(defaultBlacklistTemplate)

func (opts AICommandRiskOptions) matcher() commandBlacklist {
	if slices.Equal(opts.Blacklist, defaultBlacklistTemplate) {
		return defaultMatcher
	}
	return compileBlacklist(opts.Blacklist)
}

func compileBlacklist(entries []string) commandBlacklist {
	var list commandBlacklist
	if len(entries) == 0 {
		return list
	}
	list.exact = make(map[string]bool, len(entries))
	for _, raw := range entries {
		entry := strings.ToLower(strings.TrimSpace(raw))
		if strings.ContainsAny(entry, "*?[") {
			list.patterns = append(list.patterns, entry)
		} else if entry != "" {
			list.exact[entry] = true
		}
	}
	return list
}

func (list commandBlacklist) matches(name string) bool {
	if list.exact[name] {
		return true
	}
	for _, pattern := range list.patterns {
		if ok, _ := path.Match(pattern, name); ok {
			return true
		}
	}
	return false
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
		return newCommandRisk(riskConfirm, "命令为空，无法判断风险")
	}
	// Structure (pipes, lists, redirections, substitutions, background jobs,
	// compound commands) comes from the mvdan.cc/sh AST; the resulting simple
	// commands are passed to the command and argument rules below.
	reasons, blockedReasons, parseErr := analyzeShellCommand(trimmed, opts)
	if parseErr != nil {
		return newCommandRisk(riskConfirm, "Shell 语法解析失败，无法判断命令风险，需人工确认")
	}
	if len(blockedReasons) > 0 {
		allReasons := dedupeStrings(append(blockedReasons, reasons...))
		return newCommandRisk(riskBlock, allReasons...)
	}
	if len(reasons) > 0 {
		return newCommandRisk(riskConfirm, dedupeStrings(reasons)...)
	}
	return newCommandRisk(riskSafe)
}
