// The AI controller owns provider config, the visible conversation state and
// the streaming/tool-call orchestration. Conversations are keyed by the saved
// server session (not by a terminal tab): every tab of the same saved server
// sees the same history, closing a tab keeps the history, and each launch
// starts on a fresh blank conversation while older ones stay in the list.
import { effect, signal, untracked } from "nsgo";
import {
  aiCancelChat,
  aiChatStream,
  aiExecCommand,
  aiGetEnv,
  aiNewAgentSession,
  aiPause,
  aiPrepareCommand,
  aiRevokeCommandConfirmation,
  aiStopCommand,
  newUUID,
  releaseMemory,
  saveAIConfig,
} from "xshell";
import { toast } from "../toast";
import {
  AI_WINDOW_MAX_BYTES,
  AI_WINDOW_MAX_ENTRIES,
  applyEntryWindow,
  blankConversation,
  CONVERSATION_DEFAULT_TITLE,
  emptyEnv,
  errText,
  loadStoredChatIndex,
  loadStoredConversationMessages,
  loadStoredConversationWindow,
  makeConversationTitle,
  normalizeBlacklistEntries,
  normalizeChatSelection,
  normalizeEnv,
  normalizeExecutionMode,
  normalizeProvider,
  persistConversationUpdate,
  readStoredAIConfig,
  removeStoredConversation,
  resolveChatSelection,
  type AIChatMessageData,
  type AIConfigData,
  type AIConfirmRequest,
  type AIController,
  type AIConversation,
  type ConversationMeta,
  type AIEntry,
  type AIExecutionMode,
  type AIMessageEntry,
  type AIProviderData,
  type AIShellEnvData,
  type AIState,
  type StoredConversationWindow,
} from "./model";

export interface AIContext {
  /** Saved server session that currently owns the AI panel, or "" for none. */
  sessionId: () => string;
  /** Active tab (or virtual saved-session browser) owning the visible chat. */
  viewId: () => string;
  /** Terminal tab able to execute commands for that saved server session. */
  execTabId: (sessionId: string) => string;
  /** Whether the AI panel is open for the active view. */
  panelOpen: () => boolean;
  /** Open or close the AI panel for the active view only. */
  setPanelOpen: (open: boolean) => void;
}

interface ViewState {
  sessionId: string;
  activeId: string;
}

interface AIHistoryPage {
  viewId: string;
  sessionId: string;
  conversationId: string;
  entries: AIEntry[];
  start: number;
  end: number;
  total: number;
}

function restoredConversationFromWindow(
  win: StoredConversationWindow,
  fallback: { providerId: string; model: string },
): AIConversation {
  const created = win.createdAt || Date.now();
  const c = blankConversation(
    win.id,
    win.agentSessionId || aiNewAgentSession(),
    created,
    fallback.providerId,
    fallback.model,
  );
  // Conversations saved before per-conversation model binding adopt the
  // default that was active when the app loaded, then keep it independent.
  if (win.chatProvider !== "" && win.chatModel !== "") {
    c.chatProvider = win.chatProvider;
  c.chatModel = win.chatModel;
  }
  if (win.executionMode !== undefined) c.executionMode = win.executionMode;
  c.title = win.title || CONVERSATION_DEFAULT_TITLE;
  c.entries = win.entries;
  c.entryStart = win.start;
  c.entryCount = win.start + win.entries.length;
  c.turnsCount = win.turns;
  c.stepsCount = win.steps;
  c.draft = win.draft;
  c.usage = win.usage;
  c.createdAt = created;
  c.updatedAt = win.updatedAt || created;
  return c;
}

export function createAIController(ctx: AIContext): AIController {
  const stored = readStoredAIConfig();
  const launchSelection = { providerId: stored.cfg.chatProvider, model: stored.cfg.chatModel };
  const configSig = signal<AIConfigData>(stored.cfg);
  const configErrorSig = signal(stored.error);
  const configOpenSig = signal(false);
  const confirmSig = signal<AIConfirmRequest | null>(null);
  const chatsSig = signal<Record<string, AIConversation[]>>({});
  // A read-only older page loaded on demand while the resident conversation
  // keeps its own bounded live tail. Only one page is held at a time.
  const historySig = signal<AIHistoryPage | null>(null);
  // Lightweight per-session history metadata. Conversation content stays on
  // disk until a tab shows that conversation.
  const metasSig = signal<Record<string, ConversationMeta[]>>({});
  // One unsent composer conversation per view. It lives only in memory: it is
  // not shared, not listed in history and never written until it has a record.
  const pendingSig = signal<Record<string, AIConversation>>({});
  const viewsSig = signal<Record<string, ViewState>>({});
  const envsSig = signal<Record<string, AIShellEnvData>>({});

  // Chat histories load per saved session the first time that session is
  // viewed, and only as metadata: no conversation content is decrypted until
  // its tab activates it. Nothing here touches disk at controller creation.
  const loadedSessions = new Set<string>();
  // Conversations whose content changed and still need to be written back.
  const dirtyConversations = new Set<string>();
  // Full model context waiting to be persisted. It lives outside the reactive
  // conversation state and is released as soon as it reaches the encrypted file.
  const pendingMessages = new Map<string, AIChatMessageData[]>();
  let storeError = "";
  let lastPersistError = "";
  // Conversation id -> tab view that initiated its running turn. Used to keep
  // a still-running conversation private to that tab and to cancel only its
  // own work when the tab closes.
  const turnOrigins = new Map<string, string>();

  const confirmQueue: AIConfirmRequest[] = [];
  const confirmResolvers: Record<string, (allow: boolean) => void> = {};

  // ---- Conversation storage ------------------------------------------------

  const memoryKey = (sid: string, cid: string): string => `${sid}:${cid}`;

  const clearHistory = (): void => {
    if (historySig() === null) return;
    historySig.set(null);
  };

  const rememberMessages = (sid: string, cid: string, msgs: AIChatMessageData[]): void => {
    pendingMessages.set(memoryKey(sid, cid), msgs);
  };

  const rememberMeta = (sid: string, c: AIConversation): void => {
    const current = metasSig()[sid] ?? [];
    const entry: ConversationMeta = {
      id: c.id,
      title: c.title || CONVERSATION_DEFAULT_TITLE,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      entryCount: c.entryCount,
    };
    const idx = current.findIndex((m) => m.id === c.id);
    if (idx >= 0) {
      const old = current[idx];
      if (
        old.title === entry.title &&
        old.createdAt === entry.createdAt &&
        old.updatedAt === entry.updatedAt &&
        old.entryCount === entry.entryCount
      ) {
        return;
      }
      const next = current.slice();
      next[idx] = entry;
      metasSig.set({ ...metasSig(), [sid]: next });
      return;
    }
    metasSig.set({ ...metasSig(), [sid]: [entry, ...current] });
  };

  const placeholderConversation = (meta: ConversationMeta): AIConversation => {
    const c = blankConversation(meta.id, "", meta.updatedAt, "", "");
    c.title = meta.title;
    c.createdAt = meta.createdAt;
    c.updatedAt = meta.updatedAt;
    c.storedEntryCount = meta.entryCount;
    return c;
  };

  // Metadata placeholders merged with the conversations whose content is
  // currently resident. Used by the history list and delete/switch checks.
  const historyConversations = (sid: string): AIConversation[] => {
    const metas = metasSig()[sid] ?? [];
    const resident = chatsSig()[sid] ?? [];
    const byId = new Map<string, AIConversation>();
    for (const c of resident) byId.set(c.id, c);
    const seen = new Set<string>();
    const out: AIConversation[] = [];
    for (const meta of metas) {
      seen.add(meta.id);
      out.push(byId.get(meta.id) ?? placeholderConversation(meta));
    }
    for (const c of resident) {
      if (!seen.has(c.id)) out.push(c);
    }
    return out;
  };

  const ensureSessionChats = (sid: string): void => {
    if (!sid || loadedSessions.has(sid)) return;
    loadedSessions.add(sid);
    const loaded = loadStoredChatIndex(sid);
    if (loaded.error) {
      storeError = loaded.error;
      if (!configErrorSig()) configErrorSig.set(loaded.error);
    }
    metasSig.set({ ...metasSig(), [sid]: loaded.entries });
  };

  const ensureConversationLoaded = (sid: string, cid: string): AIConversation | null => {
    const resident = (chatsSig()[sid] ?? []).find((c) => c.id === cid);
    if (resident) return resident;
    const loaded = loadStoredConversationWindow(sid, cid, -1, AI_WINDOW_MAX_ENTRIES, AI_WINDOW_MAX_BYTES);
    if (loaded.error) {
      storeError = loaded.error;
      configErrorSig.set(loaded.error);
      return null;
    }
    if (!loaded.window) return null;
    const full = restoredConversationFromWindow(loaded.window, launchSelection);
    if (full.entries.length === 0 && full.entryCount === 0) return null;
    const all = chatsSig();
    const list = all[sid] ?? [];
    chatsSig.set({ ...all, [sid]: [...list.filter((c) => c.id !== cid), full] });
    rememberMeta(sid, full);
    return full;
  };

  // Each tab view gets its own unsent blank composer in memory. Saved
  // conversations from the session remain shared history unless another tab
  // currently holds one.
  const ensureView = (viewId: string, sid: string): AIConversation | null => {
    if (!viewId || !sid) return null;
    const views = viewsSig();
    const existingView = views[viewId];
    if (existingView && existingView.sessionId === sid) {
      const pending = pendingSig()[viewId];
      if (pending && pending.id === existingView.activeId) return pending;
      return (chatsSig()[sid] ?? []).find((c) => c.id === existingView.activeId) ?? null;
    }
    ensureSessionChats(sid);
    const cur = configSig();
    const fresh = blankConversation(newUUID(), aiNewAgentSession(), Date.now(), cur.chatProvider, cur.chatModel);
    fresh.executionMode = cur.executionMode;
    clearHistory();
    pendingSig.set({ ...pendingSig(), [viewId]: fresh });
    viewsSig.set({ ...views, [viewId]: { sessionId: sid, activeId: fresh.id } });
    return fresh;
  };

  const persistNow = () => {
    if (dirtyConversations.size === 0 && pendingMessages.size === 0) return;
    const chats = chatsSig();
    const completed: string[] = [];
    let failure = "";
    for (const key of Array.from(dirtyConversations)) {
      const sep = key.indexOf(":");
      const sid = key.slice(0, sep);
      const cid = key.slice(sep + 1);
      const conversation = (chats[sid] ?? []).find((c) => c.id === cid);
      if (!conversation || conversation.entryCount === 0) {
        completed.push(key);
        continue;
      }
      try {
        const patch: Parameters<typeof persistConversationUpdate>[2] = {
          title: conversation.title,
          draft: conversation.draft,
          usage: conversation.usage,
          chatProvider: conversation.chatProvider,
          chatModel: conversation.chatModel,
          agentSessionId: conversation.agentSessionId,
          executionMode: conversation.executionMode,
          createdAt: conversation.createdAt,
          updatedAt: conversation.updatedAt,
          entryStart: conversation.entryStart,
          entries: conversation.entries,
        };
        const msgs = pendingMessages.get(key);
        if (msgs) patch.messages = msgs;
        persistConversationUpdate(sid, cid, patch);
        if (msgs) pendingMessages.delete(key);
        rememberMeta(sid, conversation);
        completed.push(key);
      } catch (e) {
        failure = errText(e);
        break;
      }
    }
    for (const key of completed) dirtyConversations.delete(key);
    if (failure === "") {
      for (const key of Array.from(pendingMessages.keys())) {
        const sep = key.indexOf(":");
        const sid = key.slice(0, sep);
        const cid = key.slice(sep + 1);
        const msgs = pendingMessages.get(key) ?? [];
        try {
          persistConversationUpdate(sid, cid, { messages: msgs });
          pendingMessages.delete(key);
        } catch (e) {
          failure = errText(e);
          break;
        }
      }
    }
    if (failure === "") {
      lastPersistError = "";
    } else if (failure !== lastPersistError) {
      lastPersistError = failure;
      toast.show(`保存 AI 对话失败：${failure}`, "error");
    }
  };

  const findConversation = (sid: string, cid: string): AIConversation | null => {
    const list = chatsSig()[sid];
    if (!list) return null;
    return list.find((c) => c.id === cid) ?? null;
  };

  // Apply a changed entry list through the bounded-window helper so every
  // patch path (send, stream, tool cards, expand toggle) stays bounded and
  // keeps entryStart/entryCount/stat totals consistent.
  const stabilizeConversation = (prev: AIConversation, next: AIConversation): AIConversation => {
    if (next === prev || next.entries === prev.entries) return next;
    return applyEntryWindow(prev, next);
  };

  const patchConversation = (
    sid: string,
    cid: string,
    fn: (c: AIConversation) => AIConversation,
    save: boolean,
  ): AIConversation | null => {
    // Unsent composer conversations live in pendingSig. Editing the draft or
    // model only changes that memory state; the first record promotes the
    // conversation into shared history and persists it.
    const pendingNow = pendingSig();
    for (const viewId of Object.keys(pendingNow)) {
      const pending = pendingNow[viewId];
      if (pending.id !== cid) continue;
      const updated = stabilizeConversation(pending, fn(pending));
      if (updated === pending) return updated;
      if (updated.entryCount === 0 || updated.entries.length === 0) {
        pendingSig.set({ ...pendingNow, [viewId]: updated });
        return updated;
      }
      const rest = { ...pendingNow };
      delete rest[viewId];
      pendingSig.set(rest);
      const list = chatsSig()[sid] ?? [];
      chatsSig.set({ ...chatsSig(), [sid]: [updated, ...list.filter((c) => c.id !== cid)] });
      dirtyConversations.add(memoryKey(sid, cid));
      if (save) persistNow();
      return updated;
    }
    const all = chatsSig();
    const list = all[sid];
    if (!list) return null;
    const idx = list.findIndex((c) => c.id === cid);
    if (idx < 0) return null;
    const updated = stabilizeConversation(list[idx], fn(list[idx]));
    if (updated === list[idx]) return updated;
    const conversations = list.slice();
    conversations[idx] = updated;
    chatsSig.set({ ...all, [sid]: conversations });
    dirtyConversations.add(memoryKey(sid, cid));
    if (save) persistNow();
    return updated;
  };

  const patchEntry = (
    sid: string,
    cid: string,
    entryId: string,
    fn: (e: AIEntry) => AIEntry,
    save: boolean,
  ) => {
    patchConversation(
      sid,
      cid,
      (c) => ({ ...c, entries: c.entries.map((e) => (e.id === entryId ? fn(e) : e)) }),
      save,
    );
  };

  const activeConversation = (): AIConversation | null => {
    const sid = ctx.sessionId();
    const viewId = ctx.viewId();
    if (!sid || !viewId) return null;
    const view = viewsSig()[viewId];
    if (!view || view.sessionId !== sid) return null;
    const pending = pendingSig()[viewId];
    if (pending && pending.id === view.activeId) return pending;
    return (chatsSig()[sid] ?? []).find((c) => c.id === view.activeId) ?? null;
  };

  const currentExecutionMode = (): AIExecutionMode =>
    normalizeExecutionMode(activeConversation()?.executionMode ?? configSig().executionMode);

  const setExecutionMode = (mode: AIExecutionMode) => {
    const next = normalizeExecutionMode(mode);
    const sid = ctx.sessionId();
    const active = activeConversation();
    if (!sid || !active) return;
    patchConversation(sid, active.id, (c) => ({ ...c, executionMode: next }), true);
  };

  const activeHistoryPage = (): AIHistoryPage | null => {
    const page = historySig();
    if (!page) return null;
    if (page.viewId !== ctx.viewId() || page.sessionId !== ctx.sessionId()) return null;
    const active = activeConversation();
    if (!active || active.id !== page.conversationId) return null;
    return page;
  };

  const displayedWindow = (
    active: AIConversation,
  ): { entries: AIEntry[]; start: number; end: number; total: number; browsing: boolean } => {
    const page = activeHistoryPage();
    if (page) {
      return {
        entries: page.entries,
        start: page.start,
        end: page.end,
        total: Math.max(page.total, active.entryCount),
        browsing: true,
      };
    }
    return {
      entries: active.entries,
      start: active.entryStart,
      end: active.entryStart + active.entries.length,
      total: Math.max(active.entryCount, active.entryStart + active.entries.length),
      browsing: false,
    };
  };

  // Load one bounded page immediately before the currently displayed window.
  // Older pages replace the previous history page, so browsing never grows the
  // resident transcript beyond the live tail plus one page.
  const loadOlder = (): void => {
    const sid = ctx.sessionId();
    const viewId = ctx.viewId();
    const active = activeConversation();
    if (!sid || !viewId || !active) return;
    const shown = displayedWindow(active);
    if (shown.start <= 0) return;
    const loaded = loadStoredConversationWindow(sid, active.id, shown.start, AI_WINDOW_MAX_ENTRIES, AI_WINDOW_MAX_BYTES);
    if (loaded.error) {
      toast.show(loaded.error, "error");
      return;
    }
    if (!loaded.window || loaded.window.entries.length === 0) {
      toast.show("没有更早的消息了", "info");
      return;
    }
    historySig.set({
      viewId,
      sessionId: sid,
      conversationId: active.id,
      entries: loaded.window.entries,
      start: loaded.window.start,
      end: loaded.window.end,
      total: Math.max(loaded.window.total, active.entryCount),
    });
  };

  const backToLatest = (): void => {
    clearHistory();
  };

  // History shared by all tabs of a saved session, minus conversations that
  // are currently active in another tab or still running there. Only
  // conversations with records exist here; blank composers stay in memory.
  const visibleConversations = (viewId: string, sid: string): AIConversation[] => {
    const conversations = historyConversations(sid);
    const views = viewsSig();
    const out: AIConversation[] = [];
    for (const c of conversations) {
      if (c.entryCount === 0 && (c.storedEntryCount ?? 0) === 0) continue;
      let activeElsewhere = false;
      for (const otherId of Object.keys(views)) {
        if (otherId === viewId) continue;
        const other = views[otherId];
        if (other.sessionId === sid && other.activeId === c.id) {
          activeElsewhere = true;
          break;
        }
      }
      if (activeElsewhere) continue;
      if (c.busy && turnOrigins.get(c.id) !== viewId) continue;
      out.push(c);
    }
    return out;
  };

  // Drop parsed conversation content that no view shows and that is not
  // running. Metadata stays so the history list can still show every entry.
  const unloadDormantConversations = (sid: string): void => {
    persistNow();
    const all = chatsSig();
    const list = all[sid];
    if (!list || list.length === 0) return;
    const views = viewsSig();
    const pending = pendingSig();
    const keep = new Set<string>();
    for (const viewId of Object.keys(views)) {
      const view = views[viewId];
      if (view.sessionId === sid) keep.add(view.activeId);
      const p = pending[viewId];
      if (p && p.id) keep.add(p.id);
    }
    const remaining = list.filter(
      (c) => keep.has(c.id) || c.busy || dirtyConversations.has(memoryKey(sid, c.id)),
    );
    if (remaining.length === list.length) return;
    const next = { ...all };
    if (remaining.length > 0) next[sid] = remaining;
    else delete next[sid];
    chatsSig.set(next);
  };

  // ---- Environment ---------------------------------------------------------

  const fetchEnv = async (tabId: string): Promise<AIShellEnvData> => {
    let env: AIShellEnvData;
    try {
      env = normalizeEnv(await aiGetEnv(tabId));
    } catch (e) {
      env = { ...emptyEnv(), error: errText(e) };
    }
    envsSig.set({ ...envsSig(), [tabId]: env });
    return env;
  };

  const activeTabId = (): string => {
    const sid = ctx.sessionId();
    return sid ? ctx.execTabId(sid) : "";
  };

  const refreshEnv = async (tabId?: string) => {
    const id = tabId ?? activeTabId();
    if (!id) return;
    await fetchEnv(id);
  };

  // ---- Config --------------------------------------------------------------

  const persistConfig = (next: AIConfigData) => {
    configSig.set(next);
    try {
      saveAIConfig(next);
      configErrorSig.set("");
    } catch (e) {
      configErrorSig.set(`保存本地 AI 配置失败：${errText(e)}`);
    }
  };

  const saveConfig = (cfg: AIConfigData) => {
    const providers = cfg.providers
      .map((p) => normalizeProvider(p, newUUID()))
      .filter((p) => p.name !== "" || p.baseURL !== "" || p.apiToken !== "" || p.models.length > 0);
    const chat = normalizeChatSelection(providers, cfg.chatProvider, cfg.chatModel);
    const rawSteps = Number(cfg.maxSteps);
    const rawTimeout = Number(cfg.commandTimeoutSeconds);
    persistConfig({
      providers,
      chatProvider: chat.providerId,
      chatModel: chat.model,
      maxSteps: Number.isFinite(rawSteps) && rawSteps >= 1 ? Math.min(1000, Math.round(rawSteps)) : 20,
      commandTimeoutSeconds: Number.isFinite(rawTimeout) && rawTimeout >= 1 ? Math.min(3600, Math.round(rawTimeout)) : 60,
      blacklist: normalizeBlacklistEntries(cfg.blacklist),
      executionMode: normalizeExecutionMode(cfg.executionMode),
    });
    toast.show("AI 配置已保存");
  };

  const selectChatModel = (providerId: string, model: string) => {
    const cur = configSig();
    const chat = normalizeChatSelection(cur.providers, providerId, model);
    if (chat.providerId !== providerId || chat.model !== model) return;
    const sid = ctx.sessionId();
    const active = activeConversation();
    if (sid && active) {
      // Apply the picker choice to the conversation being viewed and persist
      // it there only. Other conversations keep their own bound model.
      patchConversation(
        sid,
        active.id,
        (c) => ({ ...c, chatProvider: chat.providerId, chatModel: chat.model }),
        true,
      );
    }
    // The last explicit choice becomes the default for newly created chats.
    persistConfig({ ...cur, chatProvider: chat.providerId, chatModel: chat.model });
  };

  const openConfig = () => configOpenSig.set(true);
  const closeConfig = () => configOpenSig.set(false);
  const reloadConfig = () => {
    const next = readStoredAIConfig();
    configSig.set(next.cfg);
    configErrorSig.set(next.error || storeError);
  };

  // ---- Confirmation queue --------------------------------------------------

  const askConfirm = (req: AIConfirmRequest): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      confirmResolvers[req.entryId] = resolve;
      if (!confirmSig()) confirmSig.set(req);
      else confirmQueue.push(req);
    });

  const resolveConfirm = (allow: boolean) => {
    const cur = confirmSig();
    if (!cur) return;
    const resolver = confirmResolvers[cur.entryId];
    delete confirmResolvers[cur.entryId];
    const next = confirmQueue.shift() ?? null;
    confirmSig.set(next);
    if (resolver) resolver(allow);
  };

  const cancelConfirms = (predicate: (req: AIConfirmRequest) => boolean) => {
    for (let i = confirmQueue.length - 1; i >= 0; i -= 1) {
      const req = confirmQueue[i];
      if (!predicate(req)) continue;
      confirmQueue.splice(i, 1);
      const resolver = confirmResolvers[req.entryId];
      delete confirmResolvers[req.entryId];
      if (resolver) resolver(false);
    }
    let guard = 0;
    for (;;) {
      const cur = confirmSig();
      if (!cur || !predicate(cur) || guard > 1000) break;
      guard += 1;
      resolveConfirm(false);
    }
  };

  // ---- Conversation operations --------------------------------------------

  const newConversation = () => {
    const sid = ctx.sessionId();
    const viewId = ctx.viewId();
    if (!sid || !viewId) {
      toast.show("请先选择或打开一个服务器连接", "info");
      return;
    }
    ensureView(viewId, sid);
    const active = activeConversation();
    if (active && active.entryCount === 0) {
      toast.show("当前已是新对话", "info");
      return;
    }
    clearHistory();
    const id = newUUID();
    const cur = configSig();
    const fresh = blankConversation(id, aiNewAgentSession(), Date.now(), cur.chatProvider, cur.chatModel);
    fresh.executionMode = cur.executionMode;
    pendingSig.set({ ...pendingSig(), [viewId]: fresh });
    viewsSig.set({ ...viewsSig(), [viewId]: { sessionId: sid, activeId: fresh.id } });
    unloadDormantConversations(sid);
    // A running turn keeps its conversation resident on purpose; otherwise the
    // previous conversation/pending composer are now unreachable. Release their
    // pages after the new conversation has painted.
    if (!(chatsSig()[sid] ?? []).some((c) => c.busy)) {
      try {
        releaseMemory();
      } catch {
        // Best effort: Go can still collect the objects on its later GC cycles.
      }
    }
    toast.show("已新建对话");
  };

  const switchConversation = (id: string) => {
    const sid = ctx.sessionId();
    const viewId = ctx.viewId();
    if (!sid || !viewId) return;
    ensureView(viewId, sid);
    const view = viewsSig()[viewId];
    if (!view || view.activeId === id) return;
    // A conversation active in another tab (or still running there) is not
    // offered as shared history and cannot be taken over.
    if (!visibleConversations(viewId, sid).some((c) => c.id === id)) return;
    if (!ensureConversationLoaded(sid, id)) return;
    clearHistory();
    const pending = pendingSig();
    if (pending[viewId]) {
      const rest = { ...pending };
      delete rest[viewId];
      pendingSig.set(rest);
    }
    viewsSig.set({ ...viewsSig(), [viewId]: { ...view, activeId: id } });
    unloadDormantConversations(sid);
  };

  const stopConversationRuntime = (c: AIConversation) => {
    if (c.execId) aiStopCommand(c.execId);
    if (c.streamId) aiCancelChat(c.streamId);
  };

  const deleteConversation = (id: string) => {
    const sid = ctx.sessionId();
    const viewId = ctx.viewId();
    if (!sid || !viewId) return;
    ensureView(viewId, sid);
    const view = viewsSig()[viewId];
    const list = historyConversations(sid);
    const visible = visibleConversations(viewId, sid);
    if (!view || !visible.some((c) => c.id === id)) return;
    if (visible.length <= 1) {
      toast.show("至少保留一个对话", "info");
      return;
    }
    const target = list.find((c) => c.id === id);
    if (!target) return;
    const visibleIndex = visible.findIndex((c) => c.id === id);
    cancelConfirms((req) => req.sessionId === sid && req.conversationId === id);
    stopConversationRuntime(target);
    turnOrigins.delete(id);
    pendingMessages.delete(memoryKey(sid, id));
    if (activeHistoryPage()?.conversationId === id) clearHistory();
    try {
      removeStoredConversation(sid, id);
    } catch (e) {
      toast.show(`删除 AI 对话失败：${errText(e)}`, "error");
      return;
    }
    dirtyConversations.delete(memoryKey(sid, id));
    const nextMetas = (metasSig()[sid] ?? []).filter((m) => m.id !== id);
    const allMetas = { ...metasSig() };
    if (nextMetas.length > 0) allMetas[sid] = nextMetas;
    else delete allMetas[sid];
    metasSig.set(allMetas);
    const all = chatsSig();
    const conversations = (all[sid] ?? []).filter((c) => c.id !== id);
    const nextChats = { ...all };
    if (conversations.length > 0) nextChats[sid] = conversations;
    else delete nextChats[sid];
    chatsSig.set(nextChats);
    const remainingVisible = visible.filter((c) => c.id !== id);
    let activeId = view.activeId;
    if (view.activeId === id) {
      activeId = remainingVisible[Math.min(Math.max(visibleIndex, 0), remainingVisible.length - 1)].id;
      ensureConversationLoaded(sid, activeId);
    }
    viewsSig.set({ ...viewsSig(), [viewId]: { ...view, activeId } });
    unloadDormantConversations(sid);
    toast.show("已删除对话");
  };

  const toggleEntry = (entryId: string) => {
    const sid = ctx.sessionId();
    const active = activeConversation();
    if (!sid || !active) return;
    const page = activeHistoryPage();
    if (page) {
      let changed = false;
      const entries = page.entries.map((e) => {
        if (e.id !== entryId || e.kind !== "command") return e;
        changed = true;
        return { ...e, expanded: !e.expanded };
      });
      if (changed) historySig.set({ ...page, entries });
      return;
    }
    patchEntry(
      sid,
      active.id,
      entryId,
      (e) => (e.kind === "command" ? { ...e, expanded: !e.expanded } : e),
      false,
    );
  };

  const setInput = (value: string) => {
    const sid = ctx.sessionId();
    const active = activeConversation();
    if (!sid || !active) return;
    patchConversation(sid, active.id, (c) => ({ ...c, draft: value }), true);
  };

  // ---- Streaming turn ------------------------------------------------------

  const appendMessage = (
    sid: string,
    cid: string,
    role: "user" | "assistant",
    content: string,
    opts?: { error?: boolean; stopped?: boolean },
    save = true,
  ): string => {
    const entry: AIMessageEntry = {
      id: newUUID(),
      kind: "message",
      role,
      content,
      error: opts?.error,
      stopped: opts?.stopped,
    };
    patchConversation(
      sid,
      cid,
      (c) => ({ ...c, updatedAt: Date.now(), entries: [...c.entries, entry] }),
      save,
    );
    return entry.id;
  };

  const turnCurrent = (sid: string, cid: string, tabId: string): boolean => {
    const c = findConversation(sid, cid);
    return !!c && c.busy && c.execTabId === tabId;
  };

  const runTurn = async (
    sid: string,
    cid: string,
    tabId: string,
    cfg: AIProviderData,
    model: string,
    msgs: AIChatMessageData[],
    agentSessionId: string,
  ) => {
    const rawMax = Number(configSig().maxSteps);
    const MAX_STEPS = Number.isFinite(rawMax) && rawMax >= 1 ? Math.min(1000, Math.round(rawMax)) : 20;
    for (let step = 0; step < MAX_STEPS; step += 1) {
      if (!turnCurrent(sid, cid, tabId)) return;
      const env = await fetchEnv(tabId);
      if (!turnCurrent(sid, cid, tabId)) return;

      const streamId = `${tabId}#${newUUID()}`;
      const assistantEntryId = newUUID();
      let streamingContent = "";
      patchConversation(
        sid,
        cid,
        (c) => ({
          ...c,
          streamId,
          phase: "AI 正在生成回复…",
          updatedAt: Date.now(),
          entries: [
            ...c.entries,
            { id: assistantEntryId, kind: "message", role: "assistant", content: "", streaming: true, modelCall: true },
          ],
        }),
        false,
      );

      // Smooth typewriter reveal: deltas accumulate into streamTarget while
      // the visible text catches up one step per Go-timed pause.
      let streamTarget = "";
      let streamShown = 0;
      let pumpRunning = false;
      let revealStopped = false;
      const revealWaiters: Array<() => void> = [];
      const settleReveal = () => {
        const waiters = revealWaiters.splice(0, revealWaiters.length);
        for (const w of waiters) w();
      };
      const updateStreamEntry = () => {
        const visible = streamTarget.slice(0, streamShown);
        patchConversation(
          sid,
          cid,
          (c) => {
            if (c.streamId !== streamId) return c;
            return {
              ...c,
              entries: c.entries.map((e) =>
                e.id === assistantEntryId && e.kind === "message" ? { ...e, content: visible } : e,
              ),
            };
          },
          false,
        );
      };
      const pumpReveal = async () => {
        if (pumpRunning) return;
        pumpRunning = true;
        while (!revealStopped && streamShown < streamTarget.length) {
          const remaining = streamTarget.length - streamShown;
          const stepN = remaining > 300 ? Math.ceil(remaining / 30) : remaining > 60 ? 2 : 1;
          streamShown = Math.min(streamTarget.length, streamShown + stepN);
          updateStreamEntry();
          if (streamShown < streamTarget.length) {
            try {
              await aiPause(20);
            } catch (e) {
              break;
            }
          }
        }
        pumpRunning = false;
        if (!revealStopped && streamShown >= streamTarget.length) settleReveal();
      };
      const onDelta = (delta: string) => {
        streamingContent += delta;
        streamTarget += delta;
        if (!pumpRunning && streamShown < streamTarget.length) void pumpReveal();
      };
      const finishReveal = () => {
        revealStopped = true;
        if (streamShown < streamTarget.length) {
          streamShown = streamTarget.length;
          updateStreamEntry();
        }
        settleReveal();
      };
      const waitReveal = async () => {
        if (streamShown >= streamTarget.length && !pumpRunning) return;
        if (!pumpRunning && streamShown < streamTarget.length) void pumpReveal();
        await new Promise<void>((resolve) => {
          if (streamShown >= streamTarget.length && !pumpRunning) {
            resolve();
            return;
          }
          revealWaiters.push(resolve);
        });
      };

      let comp: {
        content?: string;
        toolCalls?: unknown[];
        finishReason?: string;
        usage?: {
          promptTokens?: number;
          completionTokens?: number;
          cachedTokens?: number;
          systemPromptTokens?: number;
          toolDefinitionTokens?: number;
          promptEstimated?: boolean;
          completionEstimated?: boolean;
        };
      };
      const streamStarted = Date.now();
      try {
        comp = await aiChatStream(streamId, agentSessionId, cfg, model, msgs, env, onDelta);
      } catch (e) {
        finishReveal();
        const msg = errText(e);
        const stopped = msg.indexOf("已停止") >= 0;
        patchConversation(
          sid,
          cid,
          (c) => ({
            ...c,
            busy: false,
            phase: stopped ? "已停止" : "",
            streamId: "",
            updatedAt: Date.now(),
            entries: c.entries.map((entry) => {
              if (entry.id !== assistantEntryId || entry.kind !== "message") return entry;
              if (stopped) {
                return {
                  ...entry,
                  streaming: false,
                  stopped: true,
                  content: entry.content ? entry.content + "\n[已停止生成]" : "已停止生成",
                };
              }
              return {
                ...entry,
                streaming: false,
                error: true,
                content: entry.content ? entry.content + "\n请求失败：" + msg : "请求失败：" + msg,
              };
            }),
          }),
          true,
        );
        return;
      }

      await waitReveal();
      // A conversation closed or tab dropped mid-stream no longer owns this
      // turn; its stopped state was already recorded.
      if (!findConversation(sid, cid)) return;
      const curAfterStream = findConversation(sid, cid);
      if (curAfterStream && curAfterStream.streamId !== streamId) return;

      const usage = comp.usage;
      if (usage && ((usage.promptTokens ?? 0) > 0 || (usage.completionTokens ?? 0) > 0)) {
        const secs = Math.max(0.5, (Date.now() - streamStarted) / 1000);
        const prompt = usage.promptTokens ?? 0;
        const completion = usage.completionTokens ?? 0;
        const cached = usage.cachedTokens ?? 0;
        const systemPrompt = usage.systemPromptTokens ?? 0;
        const toolDefinitions = usage.toolDefinitionTokens ?? 0;
        const promptEstimated = !!usage.promptEstimated;
        const completionEstimated = !!usage.completionEstimated;
        patchConversation(
          sid,
          cid,
          (c) => ({
            ...c,
            usage: {
              lastPrompt: prompt,
              lastCompletion: completion,
              lastCached: cached,
              lastSystemPromptTokens: systemPrompt,
              lastToolDefinitionTokens: toolDefinitions,
              tokPerSec: completion > 0 ? Math.round(completion / secs) : 0,
              totalPrompt: c.usage.totalPrompt + prompt,
              totalCompletion: c.usage.totalCompletion + completion,
              totalCached: c.usage.totalCached + cached,
              totalSystemPromptTokens: c.usage.totalSystemPromptTokens + systemPrompt,
              estimated: c.usage.estimated || promptEstimated || completionEstimated,
            },
          }),
          false,
        );
      }
      const content = String(comp.content ?? streamingContent);
      const rawCalls = Array.isArray(comp.toolCalls) ? comp.toolCalls : [];
      const calls: Array<{ id: string; name: string; arguments: string }> = [];
      for (const item of rawCalls) {
        const c = (item ?? {}) as Record<string, unknown>;
        const name = String(c.name ?? "").trim();
        if (!name) continue;
        calls.push({ id: String(c.id ?? "").trim(), name, arguments: String(c.arguments ?? "") });
      }
      if (!findConversation(sid, cid)) return;

      patchConversation(
        sid,
        cid,
        (c) => ({
          ...c,
          streamId: "",
          entries: c.entries
            .filter((e) => !(e.id === assistantEntryId && e.kind === "message" && content === "" && calls.length > 0))
            .map((e) =>
              e.id === assistantEntryId && e.kind === "message"
                ? { ...e, content: content || e.content, streaming: false }
                : e,
            ),
        }),
        false,
      );

      if (calls.length === 0) {
        if (content === "") {
          patchConversation(
            sid,
            cid,
            (c) => ({
              ...c,
              busy: false,
              phase: "",
              updatedAt: Date.now(),
              entries: c.entries.map((e) =>
                e.id === assistantEntryId && e.kind === "message"
                  ? { ...e, streaming: false, error: true, content: "AI 未返回任何内容，请检查模型配置后重试。" }
                  : e,
              ),
            }),
            true,
          );
          return;
        }
        msgs.push({ role: "assistant", content });
        rememberMessages(sid, cid, msgs);
        patchConversation(
          sid,
          cid,
          (c) => ({
            ...c,
            busy: false,
            phase: "",
            updatedAt: Date.now(),
          }),
          true,
        );
        return;
      }

      msgs.push({ role: "assistant", content, toolCalls: calls });
      rememberMessages(sid, cid, msgs);

      let stopped = false;
      for (let i = 0; i < calls.length; i += 1) {
        const call = calls[i];
        const callId = call.id || `call_${i + 1}`;
        if (stopped) {
          msgs.push({ role: "tool", toolCallId: callId, toolName: call.name, content: "命令已停止，未执行。" });
          rememberMessages(sid, cid, msgs);
          continue;
        }
        if (!turnCurrent(sid, cid, tabId)) return;
        if (call.name !== "run_shell_command") {
          appendMessage(sid, cid, "assistant", `AI 请求了不支持的工具：${call.name}`, { error: true });
          msgs.push({ role: "tool", toolCallId: callId, toolName: call.name, content: `未知工具：${call.name}` });
          rememberMessages(sid, cid, msgs);
          continue;
        }
        let command = "";
        let parseError = "";
        try {
          const args = JSON.parse(call.arguments || "{}") as Record<string, unknown>;
          if (typeof args?.command === "string") command = args.command;
          else parseError = "工具参数缺少 command 字段";
        } catch (e) {
          parseError = `工具参数不是有效的 JSON：${errText(e)}`;
        }
        if (parseError || command.trim() === "") {
          const msg = parseError || "命令为空，未执行。";
          appendMessage(sid, cid, "assistant", `AI 工具调用无效：${msg}`, { error: true });
          msgs.push({ role: "tool", toolCallId: callId, toolName: call.name, content: `工具调用无效：${msg}` });
          rememberMessages(sid, cid, msgs);
          continue;
        }

        const mode = currentExecutionMode();
        const full = mode === "full";
        let reasons: string[] = [];
        let needsConfirm = false;
        let blocked = false;
        let confirmationToken = "";
        let host = "";
        let cwd = "";
        let prepareError = "";
        if (!full) {
          const prep = await aiPrepareCommand(tabId, sid, command, mode);
          const risk = (prep?.risk ?? {}) as { reasons?: unknown[]; requiresConfirm?: boolean; blocked?: boolean };
          reasons = Array.isArray(risk.reasons) ? risk.reasons.map((r) => String(r)) : [];
          blocked = !!risk.blocked;
          needsConfirm = !!risk.requiresConfirm && !blocked;
          confirmationToken = String(prep?.confirmationToken ?? "");
          host = String(prep?.host ?? "");
          cwd = String(prep?.cwd ?? "");
          prepareError = String(prep?.error ?? "");
          if (!blocked && prepareError === "" && needsConfirm && confirmationToken === "") {
            prepareError = "未能生成命令确认凭证，命令未执行。";
          }
        } else {
          const env = envsSig()[tabId];
          host = env?.host ?? "";
          cwd = env?.cwd ?? "";
        }
        const entryId = newUUID();

        // Blocked commands never reach the confirmation UI and never receive
        // a confirmation token. Preparation failures (for example a closed
        // session) are likewise reported without running the command.
        if (blocked || prepareError !== "") {
          const deniedByPolicy = blocked;
          const output = deniedByPolicy ? "该命令属于高危操作，已被安全策略禁止执行。" : prepareError;
          patchConversation(
            sid,
            cid,
            (c) => ({
              ...c,
              phase: deniedByPolicy ? "AI 正在继续思考…" : "命令无法执行",
              updatedAt: Date.now(),
              entries: [
                ...c.entries,
                {
                  id: entryId,
                  kind: "command",
                  command,
                  host,
                  cwd,
                  status: deniedByPolicy ? "denied" : "failed",
                  riskReasons: reasons,
                  output,
                  exitCode: -1,
                  expanded: false,
                },
              ],
            }),
            true,
          );
          const content = deniedByPolicy
            ? `该命令已被安全策略禁止执行，未运行。原因：${reasons.join("；")}`
            : `命令无法执行，未运行：${prepareError}`;
          msgs.push({ role: "tool", toolCallId: callId, toolName: call.name, content });
          rememberMessages(sid, cid, msgs);
          continue;
        }

        patchConversation(
          sid,
          cid,
          (c) => ({
            ...c,
            phase: needsConfirm ? "等待用户确认危险命令…" : "正在执行命令…",
            updatedAt: Date.now(),
            entries: [
              ...c.entries,
              {
                id: entryId,
                kind: "command",
                command,
                host,
                cwd,
                status: needsConfirm ? "awaiting" : "running",
                riskReasons: reasons,
                output: "",
                exitCode: -1,
                expanded: false,
              },
            ],
          }),
          true,
        );

        if (needsConfirm) {
          const allowed = await askConfirm({
            tabId,
            sessionId: sid,
            conversationId: cid,
            entryId,
            command,
            reasons,
            host,
            cwd,
          });
          if (!turnCurrent(sid, cid, tabId)) {
            aiRevokeCommandConfirmation(confirmationToken);
            return;
          }
          if (!allowed) {
            aiRevokeCommandConfirmation(confirmationToken);
            patchEntry(
              sid,
              cid,
              entryId,
              (e) => (e.kind === "command" ? { ...e, status: "denied", output: "用户拒绝执行该命令。" } : e),
              true,
            );
            msgs.push({ role: "tool", toolCallId: callId, toolName: call.name, content: "用户拒绝执行该命令，未执行。" });
            rememberMessages(sid, cid, msgs);
            patchConversation(sid, cid, (c) => ({ ...c, phase: "AI 正在继续思考…" }), false);
            continue;
          }
        }

        const execId = `${tabId}#${newUUID()}`;
        patchConversation(sid, cid, (c) => ({ ...c, execId, phase: "正在执行命令…" }), false);
        patchEntry(sid, cid, entryId, (e) => (e.kind === "command" ? { ...e, status: "running" } : e), false);

        let out = "";
        let exitCode = -1;
        let isStopped = false;
        let newCwd = "";
        try {
          const r = await aiExecCommand(execId, tabId, sid, command, confirmationToken, mode);
          out = String(r.output ?? "");
          exitCode = Number(r.exitCode ?? 0);
          isStopped = !!r.stopped;
          newCwd = String(r.cwd ?? "");
        } catch (e) {
          out = errText(e);
          exitCode = -1;
        }
        const curAfterExec = findConversation(sid, cid);
        if (!curAfterExec) return;
        // The terminal tab closing cleared the runtime ids and stopped the
        // command; do not continue this tool round.
        if (curAfterExec.execId !== execId) return;

        if (isStopped) {
          msgs.push({
            role: "tool",
            toolCallId: callId,
            toolName: call.name,
            content: "命令已被用户停止。\n输出:\n" + (out || "(无输出)"),
          });
          rememberMessages(sid, cid, msgs);
          patchConversation(
            sid,
            cid,
            (c) => ({
              ...c,
              execId: "",
              phase: "命令已停止",
              updatedAt: Date.now(),
              entries: c.entries.map((e) =>
                e.id === entryId && e.kind === "command"
                  ? { ...e, status: "stopped", output: out, exitCode: -1, expanded: false }
                  : e,
              ),
            }),
            true,
          );
          stopped = true;
          continue;
        }

        const ok = exitCode === 0;
        if (newCwd) {
          const envs = envsSig();
          const prev = envs[tabId];
          if (prev) envsSig.set({ ...envs, [tabId]: { ...prev, cwd: newCwd } });
        }
        msgs.push({
          role: "tool",
          toolCallId: callId,
          toolName: call.name,
          content: formatToolResult(command, out, exitCode, newCwd),
        });
        rememberMessages(sid, cid, msgs);
        patchConversation(
          sid,
          cid,
          (c) => ({
            ...c,
            execId: "",
            updatedAt: Date.now(),
            entries: c.entries.map((e) =>
              e.id === entryId && e.kind === "command"
                ? { ...e, status: ok ? "done" : "failed", output: out, exitCode, expanded: false }
                : e,
            ),
          }),
          true,
        );
      }

      if (stopped) {
        patchConversation(
          sid,
          cid,
          (c) => ({ ...c, busy: false, phase: "已停止", updatedAt: Date.now() }),
          true,
        );
        return;
      }
      patchConversation(sid, cid, (c) => ({ ...c, phase: "等待 AI 继续处理…" }), false);
    }
    if (findConversation(sid, cid)) {
      appendMessage(sid, cid, "assistant", `已达到最大自动执行步数（${MAX_STEPS} 步），已停止继续调用命令。`, { error: true });
      patchConversation(sid, cid, (c) => ({ ...c, busy: false, phase: "", updatedAt: Date.now() }), true);
    }
  };

  const formatToolResult = (command: string, output: string, exitCode: number, cwd: string): string => {
    const text = output && output.length > 0 ? output : "(无输出)";
    return `命令: ${command}\n退出码: ${exitCode}\n当前工作目录: ${cwd || "(未知)"}\n输出:\n${text}`;
  };

  const send = async () => {
    const sid = ctx.sessionId();
    const viewId = ctx.viewId();
    if (!sid || !viewId) return;
    ensureView(viewId, sid);
    const active = activeConversation();
    if (!active) return;
    const cid = active.id;
    const text = active.draft.trim();
    if (!text) return;
    if (active.busy) return;
    const tabId = ctx.execTabId(sid);
    if (!tabId) return;
    clearHistory();

    const title =
      active.entryCount === 0 || active.title === CONVERSATION_DEFAULT_TITLE
        ? makeConversationTitle(text)
        : active.title;
    const sel = resolveChatSelection(configSig(), active.chatProvider, active.chatModel);
    if (!sel || !sel.provider.baseURL.trim()) {
      const updated = patchConversation(
        sid,
        cid,
        (c) => ({
          ...c,
          title,
          draft: "",
          updatedAt: Date.now(),
          entries: [
            ...c.entries,
            { id: newUUID(), kind: "message", role: "user", content: text },
            {
              id: newUUID(),
              kind: "message",
              role: "assistant",
              content: "请先在 AI 设置中配置供应商（Base URL）并在模型列表添加模型，然后在面板顶部选择要使用的模型。",
              error: true,
            },
          ],
        }),
        true,
      );
      if (updated) configOpenSig.set(true);
      return;
    }

    const loadedMessages =
      active.entryCount > 0
        ? loadStoredConversationMessages(sid, cid)
        : { messages: [] as AIChatMessageData[], error: "" };
    if (loadedMessages.error) {
      toast.show(loadedMessages.error, "error");
      return;
    }
    const msgs = loadedMessages.messages.slice();
    msgs.push({ role: "user", content: text });
    let agentSessionId = active.agentSessionId;
    if (!agentSessionId) {
      agentSessionId = aiNewAgentSession();
    }
    rememberMessages(sid, cid, msgs);
    patchConversation(
      sid,
      cid,
      (c) => ({
        ...c,
        title,
        draft: "",
        agentSessionId,
        busy: true,
        beforeTurn: { turnsCount: c.turnsCount, stepsCount: c.stepsCount, usage: c.usage },
        phase: "正在准备请求…",
        streamId: "",
        execId: "",
        execTabId: tabId,
        updatedAt: Date.now(),
            entries: [...c.entries, { id: newUUID(), kind: "message", role: "user", content: text }],
      }),
      true,
    );
    turnOrigins.set(cid, viewId);
    await runTurn(sid, cid, tabId, sel.provider, sel.model, msgs, agentSessionId);
    // The turn closure owns the full model context; once the turn is over it
    // must not stay referenced by the idle conversation in interface memory.
    persistNow();
    if (!findConversation(sid, cid)?.busy) pendingMessages.delete(memoryKey(sid, cid));
  };

  const stop = () => {
    const active = activeConversation();
    if (!active || !active.busy) return;
    stopConversationRuntime(active);
  };

  const dropTab = (viewId: string) => {
    if (!viewId) return;
    const views = viewsSig();
    const view = views[viewId];
    if (!view) return;
    cancelConfirms((req) => turnOrigins.get(req.conversationId) === viewId);
    const sid = view.sessionId;
    const all = chatsSig();
    const list = all[sid] ?? [];
    let changed = false;
    let conversations = list.map((c) => {
      if (!c.busy || turnOrigins.get(c.id) !== viewId) return c;
      if (c.streamId) aiCancelChat(c.streamId);
      if (c.execId) aiStopCommand(c.execId);
      changed = true;
      dirtyConversations.add(memoryKey(sid, c.id));
      return {
        ...c,
        busy: false,
        phase: "已停止",
        streamId: "",
        execId: "",
        execTabId: "",
        updatedAt: Date.now(),
      };
    });
    // The view's unsent composer is dropped with it and never persisted.
    const pending = pendingSig();
    if (pending[viewId]) {
      const rest = { ...pending };
      delete rest[viewId];
      pendingSig.set(rest);
    }
    const nextViews = { ...views };
    delete nextViews[viewId];
    viewsSig.set(nextViews);
    if (historySig()?.viewId === viewId) clearHistory();
    if (changed) {
      chatsSig.set({ ...all, [sid]: conversations });
      persistNow();
    }
    unloadDormantConversations(sid);
    unloadSessionIfIdle(sid);
  };

  // Once no tab refers to a session, its parsed conversations are dropped;
  // viewing it again reloads from disk.
  const unloadSessionIfIdle = (sid: string): void => {
    if (!sid || ctx.sessionId() === sid) return;
    const views = viewsSig();
    for (const key of Object.keys(views)) {
      if (views[key].sessionId === sid) return;
    }
    persistNow();
    for (const key of dirtyConversations) {
      if (key.startsWith(sid + ":")) return;
    }
    if (historySig()?.sessionId === sid) clearHistory();
    for (const key of Array.from(pendingMessages.keys())) {
      if (key.startsWith(sid + ":")) pendingMessages.delete(key);
    }
    const all = chatsSig();
    const metas = metasSig();
    if (sid in all) {
      const list = all[sid] ?? [];
      for (const c of list) turnOrigins.delete(c.id);
      const next = { ...all };
      delete next[sid];
      chatsSig.set(next);
    }
    if (sid in metas) {
      const nextMetas = { ...metas };
      delete nextMetas[sid];
      metasSig.set(nextMetas);
    }
    loadedSessions.delete(sid);
  };

  let currentViewId = "";
  const activateView = () => {
    const sid = ctx.sessionId();
    const viewId = ctx.viewId();
    const page = historySig();
    if (page && (page.sessionId !== sid || page.viewId !== viewId)) clearHistory();
    currentViewId = viewId;
    if (sid && viewId) ensureView(viewId, sid);
    const connId = sid ? ctx.execTabId(sid) : "";
    if (connId) void fetchEnv(connId);
  };
  const onTabActivated = (_tabId?: string) => {
    activateView();
  };

  // Whenever the saved session or the viewing tab changes, allocate that
  // view's fresh conversation and refresh the shared connection environment.
  effect(() => {
    const sid = ctx.sessionId();
    const viewId = ctx.viewId();
    if (!sid || !viewId) {
      untracked(() => {
        if (currentViewId !== "") {
          const stale = currentViewId;
          currentViewId = "";
          dropTab(stale);
        }
      });
      return;
    }
    untracked(() => activateView());
  });

  const activeState = (): AIState => {
    const active = activeConversation();
    const env = envsSig()[activeTabId()] ?? emptyEnv();
    if (!active) {
      return { ...blankConversation("", ""), env };
    }
    return { ...active, env };
  };

  return {
    config: configSig,
    configError: configErrorSig,
    executionMode: currentExecutionMode,
    setExecutionMode,
    panelOpen: () => ctx.panelOpen(),
    configOpen: configOpenSig,
    confirm: confirmSig,
    input: () => activeConversation()?.draft ?? "",
    activeTabId,
    sessionId: () => ctx.sessionId(),
    entries: () => {
      const active = activeConversation();
      if (!active) return [];
      return displayedWindow(active).entries;
    },
    windowInfo: () => {
      const active = activeConversation();
      if (!active) return { start: 0, end: 0, total: 0, browsing: false };
      const shown = displayedWindow(active);
      return { start: shown.start, end: shown.end, total: shown.total, browsing: shown.browsing };
    },
    loadOlder,
    backToLatest,
    activeState,
    activeConversationId: () => activeConversation()?.id ?? "",
    conversations: () => {
      const sid = ctx.sessionId();
      const viewId = ctx.viewId();
      if (!sid || !viewId) return [];
      return visibleConversations(viewId, sid).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    togglePanel: () => ctx.setPanelOpen(!ctx.panelOpen()),
    setPanelOpen: (open: boolean) => ctx.setPanelOpen(open),
    openConfig,
    closeConfig,
    reloadConfig,
    saveConfig,
    selectChatModel,
    setInput,
    send,
    stop,
    resolveConfirm,
    toggleEntry,
    newConversation,
    switchConversation,
    deleteConversation,
    onTabActivated,
    dropTab,
    refreshEnv,
  };
}
