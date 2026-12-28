// AI data model, config normalisation, conversation persistence shapes and
// helpers shared by the controller and the AI views. No UI or backend bindings
// live here beyond reading the local AI configuration through "xshell".
import {
  deleteAIChatConversation,
  loadAIConfig,
  loadAIChatConversation,
  loadAIChatIndex,
  newUUID,
  saveAIChatConversation,
} from "xshell";

// ---- Provider / config types ----------------------------------------------

export interface AIModelData {
  id: string;
  name: string;
  manual: boolean;
}

export interface AIProviderData {
  id: string;
  name: string;
  baseURL: string;
  apiToken: string;
  models: AIModelData[];
}

export interface AIConfigData {
  providers: AIProviderData[];
  chatProvider: string;
  chatModel: string;
  maxSteps: number;
  devNullRedirectHazard: boolean;
  blacklist: string[];
}

export interface AIToolCallData {
  id: string;
  name: string;
  arguments: string;
}

export interface AIChatMessageData {
  role: string;
  content: string;
  toolCallId?: string;
  toolName?: string;
  toolCalls?: AIToolCallData[];
}

export interface AIShellEnvData {
  connected: boolean;
  host: string;
  port: number;
  username: string;
  os: string;
  shell: string;
  cwd: string;
  error: string;
}

// ---- Chat entries ---------------------------------------------------------

export interface AIMessageEntry {
  id: string;
  kind: "message";
  role: "user" | "assistant";
  content: string;
  streaming?: boolean;
  error?: boolean;
  stopped?: boolean;
}

export interface AICommandEntry {
  id: string;
  kind: "command";
  command: string;
  status: "awaiting" | "running" | "done" | "failed" | "denied" | "stopped";
  riskReasons: string[];
  output: string;
  exitCode: number;
  expanded?: boolean;
}

export type AIEntry = AIMessageEntry | AICommandEntry;

// ---- Conversations --------------------------------------------------------

export interface AIUsageStat {
  // most recent completed round
  lastPrompt: number;
  lastCompletion: number;
  lastCached: number;
  lastSystemPromptTokens: number;
  lastToolDefinitionTokens: number;
  tokPerSec: number;
  // accumulated across the conversation
  totalPrompt: number;
  totalCompletion: number;
  totalCached: number;
  totalSystemPromptTokens: number;
  /** True when any accumulated count fell back to a local estimate. */
  estimated: boolean;
}

export function blankUsage(): AIUsageStat {
  return {
    lastPrompt: 0,
    lastCompletion: 0,
    lastCached: 0,
    lastSystemPromptTokens: 0,
    lastToolDefinitionTokens: 0,
    tokPerSec: 0,
    totalPrompt: 0,
    totalCompletion: 0,
    totalCached: 0,
    totalSystemPromptTokens: 0,
    estimated: false,
  };
}

/**
 * One AI conversation. Everything except the runtime fields is persisted so a
 * reopened app can show the whole transcript, keep its model context, round
 * statistics and token accounting. Runtime fields (busy / phase / active
 * stream and command ids) belong to the running turn only.
 */
export interface AIConversation {
  id: string;
  title: string;
  entries: AIEntry[];
  draft: string;
  usage: AIUsageStat;
  /** Provider/model chosen for this conversation. Empty means "use the
   *  current last-selected default" (e.g. a fresh chat before first config). */
  chatProvider: string;
  chatModel: string;
  /** OpenCode Agent session UUID: stable for every request in this conversation. */
  agentSessionId: string;
  /** OpenAI-format message history used to continue the conversation. */
  messages: AIChatMessageData[];
  createdAt: number;
  updatedAt: number;

  busy: boolean;
  phase: string;
  streamId: string;
  execId: string;
  /** Terminal tab whose shell executes commands for the active turn. */
  execTabId: string;
  /** Entry count from the session index while only metadata is in memory. */
  storedEntryCount?: number;
}

export interface ConversationMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  entryCount: number;
}

export interface AIState extends AIConversation {
  env: AIShellEnvData;
}

export interface AIConfirmRequest {
  tabId: string;
  sessionId: string;
  conversationId: string;
  entryId: string;
  command: string;
  reasons: string[];
}

export interface AIController {
  config: () => AIConfigData;
  configError: () => string;
  fullAccess: () => boolean;
  toggleFullAccess: () => void;
  panelOpen: () => boolean;
  configOpen: () => boolean;
  confirm: () => AIConfirmRequest | null;
  input: () => string;
  /** Terminal tab used to execute commands for the current server session. */
  activeTabId: () => string;
  /** Saved server session that owns the visible AI conversations. */
  sessionId: () => string;
  entries: () => AIEntry[];
  activeState: () => AIState;
  activeConversationId: () => string;
  conversations: () => AIConversation[];
  togglePanel: () => void;
  openConfig: () => void;
  closeConfig: () => void;
  reloadConfig: () => void;
  saveConfig: (cfg: AIConfigData) => void;
  selectChatModel: (providerId: string, model: string) => void;
  setInput: (value: string) => void;
  send: () => Promise<void>;
  stop: () => void;
  resolveConfirm: (allow: boolean) => void;
  toggleEntry: (entryId: string) => void;
  newConversation: () => void;
  switchConversation: (id: string) => void;
  deleteConversation: (id: string) => void;
  onTabActivated: (tabId: string) => void;
  dropTab: (tabId: string) => void;
  refreshEnv: (tabId?: string) => Promise<void>;
}

// ---- Helpers ---------------------------------------------------------------

export function errText(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) {
    const m = (e as { message?: unknown }).message;
    if (m !== undefined && m !== null && String(m) !== "") return String(m);
  }
  return String(e);
}

export function emptyEnv(): AIShellEnvData {
  return { connected: false, host: "", port: 0, username: "", os: "", shell: "", cwd: "", error: "" };
}

export function normalizeEnv(raw: unknown): AIShellEnvData {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    connected: !!r.connected,
    host: String(r.host ?? ""),
    port: Number(r.port ?? 0) || 0,
    username: String(r.username ?? ""),
    os: String(r.os ?? ""),
    shell: String(r.shell ?? ""),
    cwd: String(r.cwd ?? ""),
    error: String(r.error ?? ""),
  };
}

export function emptyConfig(): AIConfigData {
  return { providers: [], chatProvider: "", chatModel: "", maxSteps: 20, devNullRedirectHazard: false, blacklist: [] };
}

export function normalizeBlacklistEntries(raw: unknown): string[] {
  const items = Array.isArray(raw) ? raw : [];
  const out: string[] = [];
  const seen: Record<string, boolean> = {};
  for (const item of items) {
    const entry = String(item ?? "").trim().toLowerCase();
    if (!entry || seen[entry]) continue;
    seen[entry] = true;
    out.push(entry);
  }
  out.sort();
  return out;
}

export function emptyProvider(id: string): AIProviderData {
  return { id, name: "", baseURL: "", apiToken: "", models: [] };
}

export function normalizeModels(raw: unknown): AIModelData[] {
  const rawModels = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
  const models: AIModelData[] = [];
  const seen: Record<string, boolean> = {};
  for (const m of rawModels) {
    const id = String(m?.id ?? "").trim();
    if (!id || seen[id]) continue;
    seen[id] = true;
    models.push({
      id,
      name: String(m?.name ?? "").trim() || id,
      manual: !!m?.manual,
    });
  }
  return models;
}

export function normalizeProvider(raw: unknown, fallbackId: string): AIProviderData {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    id: String(r.id ?? "").trim() || fallbackId,
    name: String(r.name ?? "").trim(),
    baseURL: String(r.baseURL ?? "").trim(),
    apiToken: String(r.apiToken ?? ""),
    models: normalizeModels(r.models),
  };
}

export function nextProviderId(): string {
  return newUUID();
}

export function normalizeChatSelection(providers: AIProviderData[], providerId: string, model: string): { providerId: string; model: string } {
  const pid = String(providerId ?? "").trim();
  const mid = String(model ?? "").trim();
  for (const p of providers) {
    if (p.id !== pid) continue;
    if (mid !== "" && p.models.some((m) => m.id === mid)) return { providerId: pid, model: mid };
    break;
  }
  for (const p of providers) {
    if (p.models.length > 0) return { providerId: p.id, model: p.models[0].id };
  }
  return { providerId: "", model: "" };
}

export function normalizeConfig(raw: unknown): AIConfigData {
  const r = (raw ?? {}) as Record<string, unknown>;
  const rawProviders = Array.isArray(r.providers) ? (r.providers as unknown[]) : [];
  const providers: AIProviderData[] = [];
  const seen: Record<string, boolean> = {};
  for (let i = 0; i < rawProviders.length; i += 1) {
    let p = normalizeProvider(rawProviders[i], newUUID());
    while (seen[p.id]) p = { ...p, id: nextProviderId() };
    seen[p.id] = true;
    providers.push(p);
  }
  const chat = normalizeChatSelection(providers, String(r.chatProvider ?? ""), String(r.chatModel ?? ""));
  const rawSteps = Number(r.maxSteps ?? 20);
  const maxSteps = Number.isFinite(rawSteps) && rawSteps >= 1 ? Math.min(1000, Math.round(rawSteps)) : 20;
  return {
    providers,
    chatProvider: chat.providerId,
    chatModel: chat.model,
    maxSteps,
    devNullRedirectHazard: !!r.devNullRedirectHazard,
    blacklist: normalizeBlacklistEntries(r.blacklist),
  };
}

export function chatSelectionOf(cfg: AIConfigData): { provider: AIProviderData; model: string } | null {
  const provider = cfg.providers.find((p) => p.id === cfg.chatProvider);
  if (!provider || !cfg.chatModel) return null;
  if (!provider.models.some((m) => m.id === cfg.chatModel)) return null;
  return { provider, model: cfg.chatModel };
}

/**
 * Resolve the model a conversation should use. A conversation keeps its own
 * provider/model once assigned; only when it has none (or its pinned choice
 * was removed from settings) does it fall back to the last-selected default.
 */
export function resolveChatSelection(
  cfg: AIConfigData,
  providerId: string,
  model: string,
): { provider: AIProviderData; model: string } | null {
  const pid = String(providerId ?? "").trim();
  const mid = String(model ?? "").trim();
  if (pid !== "" && mid !== "") {
    const provider = cfg.providers.find((p) => p.id === pid);
    if (provider && provider.models.some((m) => m.id === mid)) return { provider, model: mid };
  }
  return chatSelectionOf(cfg);
}

export function providerLabel(p: AIProviderData): string {
  return p.name || p.baseURL || "未命名供应商";
}

export function readStoredAIConfig(): { cfg: AIConfigData; error: string } {
  try {
    return { cfg: normalizeConfig(loadAIConfig()), error: "" };
  } catch (e) {
    return { cfg: emptyConfig(), error: `读取本地 AI 配置失败：${errText(e)}` };
  }
}

// ---- Conversation helpers --------------------------------------------------

export const CONTEXT_WINDOW = 128_000;
export const CONVERSATION_DEFAULT_TITLE = "新对话";

/** Compact token counts the way the status bar shows them: 343K, 23M. */
export function fmtTok(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, "") + "M";
  if (n >= 1_000) return Math.round(n / 1000) + "K";
  return String(n);
}

/** The first message becomes the title, trimmed to 16 characters with an ellipsis. */
export function makeConversationTitle(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  if (chars.length === 0) return CONVERSATION_DEFAULT_TITLE;
  return chars.length > 16 ? chars.slice(0, 16).join("") + "…" : clean;
}

export function blankConversation(
  id: string,
  agentSessionId: string,
  now = Date.now(),
  chatProvider = "",
  chatModel = "",
): AIConversation {
  return {
    id,
    title: CONVERSATION_DEFAULT_TITLE,
    entries: [],
    draft: "",
    usage: blankUsage(),
    chatProvider,
    chatModel,
    agentSessionId,
    messages: [],
    createdAt: now,
    updatedAt: now,
    busy: false,
    phase: "",
    streamId: "",
    execId: "",
    execTabId: "",
  };
}

// ---- Conversation persistence ---------------------------------------------

export interface StoredConversation {
  id: string;
  title: string;
  entries: AIEntry[];
  draft: string;
  usage: AIUsageStat;
  chatProvider: string;
  chatModel: string;
  agentSessionId: string;
  messages: AIChatMessageData[];
  createdAt: number;
  updatedAt: number;
}

export interface StoredChats {
  version: 1;
  sessions: Record<string, StoredConversation[]>;
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeUsage(raw: unknown): AIUsageStat {
  const u = (raw ?? {}) as Record<string, unknown>;
  return {
    lastPrompt: num(u.lastPrompt),
    lastCompletion: num(u.lastCompletion),
    lastCached: num(u.lastCached),
    lastSystemPromptTokens: num(u.lastSystemPromptTokens),
    lastToolDefinitionTokens: num(u.lastToolDefinitionTokens),
    tokPerSec: num(u.tokPerSec),
    totalPrompt: num(u.totalPrompt),
    totalCompletion: num(u.totalCompletion),
    totalCached: num(u.totalCached),
    totalSystemPromptTokens: num(u.totalSystemPromptTokens),
    estimated: !!u.estimated,
  };
}

function normalizeMessages(raw: unknown): AIChatMessageData[] {
  const items = Array.isArray(raw) ? raw : [];
  const out: AIChatMessageData[] = [];
  for (const item of items) {
    const m = (item ?? {}) as Record<string, unknown>;
    const role = String(m.role ?? "");
    if (!role) continue;
    const msg: AIChatMessageData = { role, content: String(m.content ?? "") };
    if (typeof m.toolCallId === "string" && m.toolCallId !== "") msg.toolCallId = m.toolCallId;
    if (typeof m.toolName === "string" && m.toolName !== "") msg.toolName = m.toolName;
    if (Array.isArray(m.toolCalls)) {
      const calls: AIToolCallData[] = [];
      for (const c of m.toolCalls as Array<Record<string, unknown>>) {
        const name = String(c?.name ?? "").trim();
        if (!name) continue;
        calls.push({ id: String(c.id ?? ""), name, arguments: String(c.arguments ?? "") });
      }
      if (calls.length > 0) msg.toolCalls = calls;
    }
    out.push(msg);
  }
  return out;
}

/**
 * Restore entries from disk. A turn interrupted by closing the app must not
 * come back as an endlessly spinning "streaming" message or "running" command.
 */
export function restoreEntries(raw: unknown): AIEntry[] {
  const items = Array.isArray(raw) ? raw : [];
  const out: AIEntry[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    const id = String(e.id ?? "");
    if (!id) continue;
    if (e.kind === "message") {
      const role = e.role === "user" ? "user" : "assistant";
      const content = String(e.content ?? "");
      const streaming = !!e.streaming;
      if (streaming && content === "") continue;
      const msg: AIMessageEntry = { id, kind: "message", role, content };
      if (e.error) msg.error = true;
      if (e.stopped || streaming) msg.stopped = true;
      out.push(msg);
    } else if (e.kind === "command") {
      let status = String(e.status ?? "failed");
      if (status === "running") status = "failed";
      if (status === "awaiting") status = "denied";
      if (!["awaiting", "running", "done", "failed", "denied", "stopped"].includes(status)) status = "failed";
      const reasons = Array.isArray(e.riskReasons) ? (e.riskReasons as unknown[]).map((r) => String(r)) : [];
      let output = String(e.output ?? "");
      if (status === "denied" && output === "") output = "应用重启前未确认，命令未执行。";
      out.push({
        id,
        kind: "command",
        command: String(e.command ?? ""),
        status: status as AICommandEntry["status"],
        riskReasons: reasons,
        output,
        exitCode: num(e.exitCode, -1),
        expanded: !!e.expanded,
      });
    }
  }
  return out;
}

/** Parse the persisted JSON document; corrupt or missing data yields no history. */
export function restoreStore(raw: string): Record<string, StoredConversation[]> {
  const out: Record<string, StoredConversation[]> = {};
  if (!raw || raw.trim() === "") return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  const root = (parsed ?? {}) as Record<string, unknown>;
  const sessions = (root.sessions ?? {}) as Record<string, unknown>;
  if (!sessions || typeof sessions !== "object") return out;
  for (const sid of Object.keys(sessions)) {
    const list = Array.isArray(sessions[sid]) ? (sessions[sid] as unknown[]) : [];
    const convs: StoredConversation[] = [];
    const seen: Record<string, boolean> = {};
    for (const item of list) {
      const c = (item ?? {}) as Record<string, unknown>;
      let id = String(c.id ?? "").trim();
      if (!id || seen[id]) id = newUUID();
      while (seen[id]) id = newUUID();
      seen[id] = true;
      const entries = restoreEntries(c.entries);
      const draft = String(c.draft ?? "");
      if (entries.length === 0 && draft === "") continue;
      let title = String(c.title ?? "").trim() || CONVERSATION_DEFAULT_TITLE;
      if (title === CONVERSATION_DEFAULT_TITLE) {
        const firstUser = entries.find((e) => e.kind === "message" && e.role === "user") as AIMessageEntry | undefined;
        if (firstUser && firstUser.content.trim() !== "") title = makeConversationTitle(firstUser.content);
      }
      convs.push({
        id,
        title,
        entries,
        draft,
        usage: normalizeUsage(c.usage),
        chatProvider: typeof c.chatProvider === "string" ? c.chatProvider.trim() : "",
        chatModel: typeof c.chatModel === "string" ? c.chatModel.trim() : "",
        agentSessionId: String(c.agentSessionId ?? ""),
        messages: normalizeMessages(c.messages),
        createdAt: num(c.createdAt, Date.now()),
        updatedAt: num(c.updatedAt, Date.now()),
      });
    }
    if (convs.length > 0) out[sid] = convs;
  }
  return out;
}

/** Load only the metadata index of one saved session; no conversation is decrypted. */
export function loadStoredChatIndex(sid: string): { entries: ConversationMeta[]; error: string } {
  try {
    const raw = loadAIChatIndex(sid) as unknown as string;
    if (!raw || raw.trim() === "") return { entries: [], error: "" };
    const parsed = JSON.parse(raw) as { conversations?: unknown };
    const list = Array.isArray(parsed?.conversations) ? parsed.conversations : [];
    const entries: ConversationMeta[] = [];
    const seen: Record<string, boolean> = {};
    for (const item of list) {
      const e = (item ?? {}) as Record<string, unknown>;
      const id = String(e.id ?? "").trim();
      if (!id || seen[id]) continue;
      seen[id] = true;
      entries.push({
        id,
        title: String(e.title ?? "").trim() || CONVERSATION_DEFAULT_TITLE,
        createdAt: num(e.createdAt, 0),
        updatedAt: num(e.updatedAt, 0),
        entryCount: Math.max(0, Math.floor(num(e.entryCount, 0))),
      });
    }
    return { entries, error: "" };
  } catch (e) {
    return { entries: [], error: `读取本地 AI 对话索引失败：${errText(e)}` };
  }
}

/** Decrypt and parse one conversation on demand. */
export function loadStoredConversation(
  sid: string,
  cid: string,
): { conversation: StoredConversation | null; error: string } {
  try {
    const raw = loadAIChatConversation(sid, cid) as unknown as string;
    if (!raw || raw.trim() === "") return { conversation: null, error: "" };
    const list = restoreStore(raw)[sid] ?? [];
    return { conversation: list.find((c) => c.id === cid) ?? list[0] ?? null, error: "" };
  } catch (e) {
    return { conversation: null, error: `读取本地 AI 对话失败：${errText(e)}` };
  }
}

export function serializeConversation(c: AIConversation): StoredConversation {
  return {
    id: c.id,
    title: c.title,
    entries: c.entries.map((e) => {
      if (e.kind === "message") {
        const out: AIMessageEntry = { id: e.id, kind: "message", role: e.role, content: e.content };
        if (e.error) out.error = true;
        if (e.stopped) out.stopped = true;
        return out;
      }
      return { ...e, expanded: false };
    }),
    draft: c.draft,
    usage: { ...c.usage },
    chatProvider: c.chatProvider,
    chatModel: c.chatModel,
    agentSessionId: c.agentSessionId,
    messages: c.messages.map((m) => ({
      ...m,
      ...(m.toolCalls ? { toolCalls: m.toolCalls.map((t) => ({ ...t })) } : {}),
    })),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

/** Conversations worth keeping on disk: only ones that already have a record. */
export function persistableConversations(list: AIConversation[]): AIConversation[] {
  return list.filter((c) => c.entries.length > 0);
}

/** Persist one changed conversation without touching other files. */
export function persistConversation(sid: string, cid: string, conversation: StoredConversation): void {
  const doc: StoredChats = { version: 1, sessions: { [sid]: [conversation] } };
  saveAIChatConversation(sid, cid, JSON.stringify(doc));
}

export function removeStoredConversation(sid: string, cid: string): void {
  deleteAIChatConversation(sid, cid);
}
