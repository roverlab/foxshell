package backend

import (
	"encoding/json"
	"math"
	"unicode"
)

// estimateAITextTokens approximates how many model tokens a piece of text
// occupies. It is intentionally tokenizer-agnostic: CJK runes count roughly
// one token each, ASCII letters/digits about four characters per token, and
// punctuation/whitespace add a small allowance for formatting tokens. The UI
// marks these values as estimates with a leading "~".
func estimateAITextTokens(text string) int {
	if text == "" {
		return 0
	}
	units := 0.0
	for _, r := range text {
		switch {
		case r == '\n' || r == '\r':
			units += 0.5
		case unicode.IsSpace(r):
			units += 0.1
		case r > 0x7f:
			units += 1.0
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			units += 0.25
		default:
			units += 0.5
		}
	}
	n := int(math.Ceil(units))
	if n < 1 {
		n = 1
	}
	return n
}

// estimateAIRequestTokens splits one chat request into the estimated input
// token counts shown in the context popover: the system prompt, the tool
// definitions, and the full prompt (all three parts plus chat framing).
func estimateAIRequestTokens(systemPrompt string, tools []map[string]any, messages []AIChatMessage) (systemTokens, toolTokens, promptTokens int) {
	systemTokens = estimateAITextTokens(systemPrompt)
	if len(tools) > 0 {
		if raw, err := json.Marshal(tools); err == nil {
			toolTokens = estimateAITextTokens(string(raw))
		}
	}
	promptTokens = systemTokens + toolTokens
	for _, m := range messages {
		promptTokens += 4 // role / message framing
		promptTokens += estimateAITextTokens(m.Role)
		promptTokens += estimateAITextTokens(m.Content)
		if m.ToolCallId != "" {
			promptTokens += estimateAITextTokens(m.ToolCallId) + 1
		}
		if m.ToolName != "" {
			promptTokens += estimateAITextTokens(m.ToolName) + 1
		}
		for _, call := range m.ToolCalls {
			promptTokens += 6 // tool_call object framing
			promptTokens += estimateAITextTokens(call.Id)
			promptTokens += estimateAITextTokens(call.Name)
			promptTokens += estimateAITextTokens(call.Arguments)
		}
	}
	return
}

// estimateAICompletionTokens approximates the generated output, including any
// tool calls requested by the model.
func estimateAICompletionTokens(content string, calls []AIToolCall) int {
	n := estimateAITextTokens(content)
	for _, call := range calls {
		n += 6 + estimateAITextTokens(call.Id) + estimateAITextTokens(call.Name) + estimateAITextTokens(call.Arguments)
	}
	return n
}

// applyAITokenUsage fills the locally known parts of usage. Provider-reported
// totals already include the system prompt and tool definitions; they stay
// authoritative. Only when a provider omits a prompt/completion count (some
// OpenAI-compatible endpoints ignore stream_options.include_usage) does the
// estimate become the count, with the estimated flag set for the UI.
func applyAITokenUsage(usage *AIUsage, systemPrompt string, tools []map[string]any, messages []AIChatMessage, completion AICompletion) {
	systemTokens, toolTokens, promptTokens := estimateAIRequestTokens(systemPrompt, tools, messages)
	usage.SystemPromptTokens = systemTokens
	usage.ToolDefinitionTokens = toolTokens
	if usage.PromptTokens <= 0 {
		usage.PromptTokens = promptTokens
		usage.PromptEstimated = true
	}
	if usage.CompletionTokens <= 0 {
		usage.CompletionTokens = estimateAICompletionTokens(completion.Content, completion.ToolCalls)
		usage.CompletionEstimated = true
	}
}
