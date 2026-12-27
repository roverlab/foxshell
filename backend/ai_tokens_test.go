package backend

import "testing"

func TestEstimateAIRequestTokensIncludesSystemPrompt(t *testing.T) {
	if got := estimateAITextTokens(""); got != 0 {
		t.Fatalf("empty estimate = %d, want 0", got)
	}
	if got := estimateAITextTokens("hello world"); got <= 0 {
		t.Fatalf("ascii estimate = %d", got)
	}
	env := AIShellEnv{Connected: true, Host: "10.0.0.5", Port: 2222, Username: "tester", OS: "Linux", Shell: "/bin/bash", Cwd: "/home/tester"}
	systemPrompt := buildAISystemPrompt(env)
	tools := aiToolDefinitions()
	messages := []AIChatMessage{{Role: "user", Content: "run a command"}}
	systemTokens, toolTokens, promptTokens := estimateAIRequestTokens(systemPrompt, tools, messages)
	if systemTokens <= 0 || systemTokens != estimateAITextTokens(systemPrompt) {
		t.Fatalf("system tokens = %d, want %d", systemTokens, estimateAITextTokens(systemPrompt))
	}
	if toolTokens <= 0 {
		t.Fatalf("tool tokens = %d", toolTokens)
	}
	if promptTokens <= systemTokens+toolTokens {
		t.Fatalf("prompt tokens = %d, want system %d + tools %d + messages", promptTokens, systemTokens, toolTokens)
	}
}

func TestApplyAITokenUsageKeepsProviderCounts(t *testing.T) {
	env := AIShellEnv{Connected: true, Host: "h", Username: "u", OS: "Linux", Shell: "/bin/sh", Cwd: "/"}
	prompt := buildAISystemPrompt(env)
	tools := aiToolDefinitions()
	messages := []AIChatMessage{{Role: "user", Content: "hi"}}

	reported := AIUsage{PromptTokens: 120, CompletionTokens: 34, CachedTokens: 96}
	applyAITokenUsage(&reported, prompt, tools, messages, AICompletion{Content: "done"})
	if reported.PromptTokens != 120 || reported.CompletionTokens != 34 || reported.CachedTokens != 96 {
		t.Fatalf("provider counts overwritten: %+v", reported)
	}
	if reported.PromptEstimated || reported.CompletionEstimated || reported.SystemPromptTokens <= 0 || reported.ToolDefinitionTokens <= 0 {
		t.Fatalf("reported usage metadata = %+v", reported)
	}

	missing := AIUsage{}
	applyAITokenUsage(&missing, prompt, tools, messages, AICompletion{Content: "done"})
	if !missing.PromptEstimated || !missing.CompletionEstimated {
		t.Fatalf("missing usage not marked estimated: %+v", missing)
	}
	if missing.PromptTokens <= missing.SystemPromptTokens+missing.ToolDefinitionTokens || missing.CompletionTokens <= 0 {
		t.Fatalf("estimated usage = %+v", missing)
	}
}
