// The app's TSX tests: nsgo test runs them headless, or on a platform
// with -target. Tests in this file share the test binary's temporary
// sessions file, so each test creates its own uniquely named sessions.
import { expect, open, test } from "nsgo/test";
import { testDropSSH } from "xshell";
import { loadAIConfig, loadAIChats, saveAIChats, saveAIConfig, testAIChatModels, testAIOpenCodeSessions, testSftpLocalDir, testSetSftpDelayMs, testSetPickDirectoryResult, testWebDAVURL, testS3Endpoint, saveKeys, saveSessions, loadSessions, saveSyncConfig, loadSyncConfig, syncPush, getTerminalFont, setTerminalFont, listTerminalFonts, appVersion } from "xshell";
import { testEmitZmodemState, testEmitTerminalOutput, testTerminalFocused } from "xshell";

import { transferRoute } from "../ui/sftp/transfer";
import { uiKey } from "../ui/data";
import {
  COMMAND_OUTPUT_EXPANDED_LINES,
  COMMAND_OUTPUT_PREVIEW_CHARS,
  COMMAND_OUTPUT_PREVIEW_LINES,
  commandOutputExpanded,
  commandOutputPreview,
} from "../ui/ai/commandOutput";
import { parseLayoutPrefs } from "../ui/theme";
import {
  LIGHT_DEFAULT_ID,
  TERMINAL_APPEARANCE_KEY,
  XSHELL_XTERM2_ID,
  cloneSchemeData,
  normalizeHexColor,
  parseTerminalScheme,
  serializeTerminalScheme,
  terminalAppearance,
} from "../ui/terminal/appearance";
import { aboutMenuItems, fileMenuItems } from "../ui/titlebarMenu";
import { formatBytes, parseZmodemState, zmodemDetail, zmodemPercent, zmodemTitle } from "../ui/terminal/zmodem";

declare module "xshell" {
  export function testDropSSH(id: string): void;
  export function loadAIChats(): string;
  export function saveAIChats(data: string): void;
  export function testSftpLocalDir(): string;
  export function testSetSftpDelayMs(ms: number): void;
  export function testSetPickDirectoryResult(dir: string): void;
  export function testEmitZmodemState(tabId: string, state: string): void;
  export function testEmitTerminalOutput(tabId: string, text: string): void;
  export function testTerminalFocused(tabId: string): boolean;
  export function testAIOpenCodeSessions(reset?: boolean): string[];
  export function testAIChatModels(reset: boolean): string[];
  export function testWebDAVURL(): string;
  export function testS3Endpoint(): string;
}

type TestApp = Awaited<ReturnType<typeof open>>;

interface SessionInput {
  name: string;
  host?: string;
  port?: string;
  username?: string;
  password?: string;
}

// openNewSessionDialog opens 新建连接 from the sidebar blank-area context menu.
async function openNewSessionDialog(app: TestApp) {
  await app.rightClick("id:session-tree-blank");
  await app.waitFor("id:tree-menu-new-session");
  await app.press("id:tree-menu-new-session");
  await app.waitFor("id:new-session-dialog");
}

// fillSession opens 新建连接 from the sidebar context menu and fills in the dialog.
async function fillSession(app: TestApp, spec: SessionInput) {
  await openNewSessionDialog(app);
  await app.clear("id:dialog-name");
  await app.type("id:dialog-name", spec.name);
  if (spec.host !== undefined) await app.type("id:dialog-host", spec.host);
  if (spec.port !== undefined) {
    await app.clear("id:dialog-port");
    await app.type("id:dialog-port", spec.port);
  }
  if (spec.username !== undefined) {
    await app.clear("id:dialog-username");
    await app.type("id:dialog-username", spec.username);
  }
  if (spec.password !== undefined) await app.type("id:dialog-password", spec.password);
}

async function saveSession(app: TestApp, spec: SessionInput) {
  await fillSession(app, spec);
  await app.press("id:dialog-ok");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.waitFor(`id:session-${spec.name}`);
}

test("cold start with no saved sessions has no tab and no selection", async () => {
  const app = await openWide();
  await app.waitFor("id:terminal-empty");
  // Nothing is stored yet: no session in the tree, no tab open, no selection.
  expect(app.shows("id:sidebar")).toBe(true);
  expect(app.shows("id:terminal-empty")).toBe(true);
  // The no-tab middle pane gives a short introduction and capability overview,
  // without a 新建连接 action or any of the old composer or shortcuts.
  expect(hasText(app, "欢迎使用 FoxShell")).toBe(true);
  expect(hasText(app, "连接服务器，在一个工作区里完成终端操作、文件传输与 AI 辅助。")).toBe(true);
  expect(app.shows("id:terminal-empty-features")).toBe(true);
  expect(hasText(app, "SSH 终端")).toBe(true);
  expect(hasText(app, "SFTP 传输")).toBe(true);
  expect(hasText(app, "诊断故障与执行命令")).toBe(true);
  expect(hasText(app, "支持密码与密钥登录，连接信息仅保存在本机")).toBe(true);
  expect(app.shows("id:terminal-empty-new")).toBe(false);
  expect(app.shows("id:terminal-empty-composer")).toBe(false);
  expect(app.shows("id:terminal-empty-settings")).toBe(false);
  expect(hasText(app, "FoxShell · 本地工作区")).toBe(false);
  expect(hasText(app, "连接工作区")).toBe(false);
  expect(hasText(app, "配置 AI 服务商")).toBe(false);
  expect(app.shows("id:new-session-dialog")).toBe(false);
});

test("SFTP without a usable session reports through the top-center toast only", async () => {
  const app = await openWide();
  await app.waitFor("id:terminal-empty");
  // A freshly opened app has neither a selected session nor an open tab.
  await app.press("id:tool-sftp");
  await app.waitFor("id:toast");
  expect(app.texts()).toContain("没有可用的连接：请先打开一个连接标签。");
  // The page is untouched: no top infobar, no SFTP window and no dialog.
  expect(app.shows("id:infobar")).toBe(false);
  expect(app.shows("id:sftp-window")).toBe(false);
  expect(app.shows("id:new-session-dialog")).toBe(false);
});

test("adds a session and asks for its password before login", async () => {
  const app = await openWide();
  await fillSession(app, {
    name: "demo-box",
    host: "127.0.0.1",
    port: "2222",
    username: "alice",
  });
  await app.press("id:dialog-connect");
  await app.waitFor("id:new-session-dialog", { state: "gone" });

  // The session is in the tree, a tab opened for it, and the terminal pane
  // asks for the password.
  expect(app.texts()).toContain("demo-box");
  await app.waitFor("id:terminal-demo-box-status");
  expect(app.texts()).toContain("需要密码才能登录此会话");

  // Enter the password; the dialog reports the endpoint and closes on 确定.
  await app.press("id:terminal-demo-box-login");
  await app.waitFor("id:password-dialog");
  expect(app.value("id:password-endpoint")).toBe("alice@127.0.0.1:2222");

  // An empty password is refused inline.
  await app.press("id:password-ok");
  expect(app.shows("id:password-error")).toBe(true);

  await app.type("id:password-input", "secret");
  await app.press("id:password-ok");
  await app.waitFor("id:password-dialog", { state: "gone" });

  // It tried to log in with the password: the closed port is reported.
  await app.waitFor("id:terminal-demo-box-status");
  await app.waitUntil(() => app.texts().indexOf("连接被拒绝，请检查主机地址和端口。") >= 0);
});

test("cancels the password dialog without connecting", async () => {
  const app = await openWide();
  await fillSession(app, { name: "cancel-box", host: "127.0.0.1", port: "2222", username: "alice" });
  await app.press("id:dialog-connect");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.waitFor("id:terminal-cancel-box-status");
  await app.press("id:terminal-cancel-box-login");
  await app.waitFor("id:password-dialog");
  await app.press("id:password-cancel");
  await app.waitFor("id:password-dialog", { state: "gone" });
  expect(app.shows("id:terminal-cancel-box-status")).toBe(true);
});

test("saved sessions survive restarts without opening tabs", async () => {
  const app = await openWide();
  await fillSession(app, {
    name: "persist-box",
    host: "10.0.0.8",
    port: "2200",
    username: "bob",
  });
  // 确定 only saves: the session is listed and selected, but no tab opens.
  await app.press("id:dialog-ok");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.waitFor("id:session-persist-box");
  expect(app.shows("id:terminal-empty")).toBe(true);
  expect(app.shows("id:terminal-persist-box-status")).toBe(false);

  // Reopening the app restores the session from disk, still with no tab.
  const reopened = await openWide();
  await reopened.waitFor("id:session-persist-box");
  expect(reopened.texts()).toContain("persist-box");
  expect(reopened.shows("id:terminal-empty")).toBe(true);
  expect(reopened.shows("id:terminal-persist-box-status")).toBe(false);

  // Editing the session writes the new values to disk.
  await reopened.press("id:session-persist-box");
  await reopened.rightClick("id:session-persist-box");
  await reopened.waitFor("id:session-menu-edit");
  await reopened.press("id:session-menu-edit");
  await reopened.waitFor("id:new-session-dialog");
  await reopened.clear("id:dialog-name");
  await reopened.type("id:dialog-name", "persist-renamed");
  await reopened.type("id:dialog-host", ".example");
  await reopened.press("id:dialog-ok");
  await reopened.waitFor("id:new-session-dialog", { state: "gone" });

  const third = await openWide();
  await third.waitFor("id:session-persist-renamed");
  expect(third.texts()).toContain("persist-renamed");
  await third.press("id:session-persist-renamed");
  // The session context menu opens the editor with the persisted fields.
  await third.rightClick("id:session-persist-renamed");
  await third.waitFor("id:session-menu-edit");
  await third.press("id:session-menu-edit");
  await third.waitFor("id:new-session-dialog");
  expect(third.value("id:dialog-name")).toBe("persist-renamed");
  expect(third.value("id:dialog-host")).toBe("10.0.0.8.example");
  expect(third.value("id:dialog-username")).toBe("bob");
  await third.press("id:dialog-cancel");
  await third.waitFor("id:new-session-dialog", { state: "gone" });

  // Deleting the session is persisted too.
  await third.rightClick("id:session-persist-renamed");
  await third.waitFor("id:session-menu-delete");
  await third.press("id:session-menu-delete");
  await third.waitFor("id:confirm-dialog");
  await third.press("id:confirm-ok");
  await third.waitFor("id:confirm-dialog", { state: "gone" });
  expect(third.shows("id:session-persist-renamed")).toBe(false);

  const fourth = await openWide();
  await fourth.waitFor("id:sidebar");
  expect(fourth.shows("id:session-persist-renamed")).toBe(false);
  expect(fourth.texts().indexOf("persist-renamed")).toBe(-1);
});

test("duplicating a session creates a new UUID copy with a name suffix", async () => {
  const app = await openWide();
  await saveSession(app, {
    name: "dup-source",
    host: "10.0.0.42",
    port: "2222",
    username: "alice",
  });
  const raw = loadSessions();
  const original = raw.find((s) => s.name === "dup-source");
  expect(original).toBeTruthy();

  await app.rightClick("id:session-dup-source");
  await app.waitFor("id:session-menu-duplicate");
  await app.press("id:session-menu-duplicate");
  await app.waitFor("id:session-dup-source-副本");

  const after = loadSessions();
  expect(after.length).toBe(raw.length + 1);
  const copy = after.find((s) => s.name === "dup-source 副本");
  expect(copy).toBeTruthy();
  expect(copy?.id).not.toBe(original?.id);
  expect(String(copy?.id)).toMatch(/^[0-9a-fA-F-]{36}$/);
  expect(copy?.host).toBe(original?.host);
  expect(copy?.port).toBe(original?.port);
  expect(copy?.username).toBe(original?.username);
  expect(copy?.password).toBe(original?.password);
  expect(copy?.authType).toBe(original?.authType);
  expect(copy?.keyId).toBe(original?.keyId);
  expect(after.findIndex((s) => s.name === "dup-source 副本")).toBe(
    after.findIndex((s) => s.name === "dup-source") + 1,
  );

  const reopened = await open("../App.tsx");
  await reopened.waitFor("id:session-dup-source-副本");
  expect(reopened.texts()).toContain("dup-source 副本");
});

test("double clicking a saved session opens extra tabs with fresh terminals", async () => {
  const app = await openWide();
  await connectMockSession(app, "multi-open");
  await app.waitFor("id:tab-multi-open");
  await app.waitFor("id:tab-dot-online-multi-open");
  expect(app.shows("id:terminal-empty")).toBe(false);

  // A second double click opens another tab with its own fresh SSH connection
  // and terminal; the previous tab's shell state is not reused.
  await app.press("id:session-multi-open");
  await app.press("id:session-multi-open");
  await app.waitFor("id:tab-multi-open-2");
  expect(app.shows("id:tab-dot-online-multi-open-2")).toBe(true);
  expect(app.shows("id:terminal-multi-open")).toBe(true);
  expect(app.shows("id:terminal-multi-open-2")).toBe(true);

  // A third open gets its own terminal too.
  await app.press("id:session-multi-open");
  await app.press("id:session-multi-open");
  await app.waitFor("id:tab-multi-open-3");
  expect(app.shows("id:tab-dot-online-multi-open-3")).toBe(true);
  expect(app.shows("id:terminal-multi-open-3")).toBe(true);
  expect(app.count("id:session-multi-open")).toBe(1);

  // Closing one tab leaves the other two terminals online and mounted.
  await app.press("id:tab-close-multi-open");
  await app.waitFor("id:tab-multi-open", { state: "gone" });
  expect(app.shows("id:tab-multi-open-2")).toBe(true);
  expect(app.shows("id:tab-multi-open-3")).toBe(true);
  expect(app.shows("id:terminal-multi-open-2")).toBe(true);
  expect(app.shows("id:tab-dot-online-multi-open-2")).toBe(true);
  expect(app.shows("id:tab-dot-online-multi-open-3")).toBe(true);

  await app.press("id:tab-multi-open-2");
  await app.press("id:tab-close-multi-open-2");
  await app.waitFor("id:tab-multi-open-2", { state: "gone" });
  expect(app.shows("id:tab-multi-open-3")).toBe(true);
  expect(app.shows("id:tab-dot-online-multi-open-3")).toBe(true);
  expect(app.shows("id:terminal-multi-open-3")).toBe(true);
});

test("terminal scrollback keeps a draggable scrollbar after output stops", async () => {
  const app = await openWide();
  await connectMockSession(app, "scroll-box");
  testEmitTerminalOutput("scroll-box", "scrollback line\r\n".repeat(300));
  const bar = "id:terminal-scroll-box-scrollbar";
  await app.waitFor(bar);
  await app.wait(1200);
  expect(app.shows(bar)).toBe(true);
  await app.drag(bar, { x: 0, y: 180 });
  expect(testTerminalFocused("scroll-box")).toBe(true);
});

test("background terminal output marks the tab until activated", async () => {
  const app = await openWide();
  await connectMockSession(app, "tab-notify-a");
  await connectMockSession(app, "tab-notify-b");

  // Both tabs are online; the first one is brought back to the foreground.
  await app.press("id:tab-tab-notify-a");
  await app.waitFor("id:tab-dot-online-tab-notify-a");
  await app.wait(150);
  await app.waitUntil(() => testTerminalFocused("tab-notify-a"), { timeout: 5000 });

  // Output from the background shell replaces its green dot with the blue
  // unread marker while the foreground tab stays online.
  testEmitTerminalOutput("tab-notify-b", "background output\r\n");
  await app.waitFor("id:tab-dot-unread-tab-notify-b");
  expect(testTerminalFocused("tab-notify-a")).toBe(true);
  expect(testTerminalFocused("tab-notify-b")).toBe(false);
  expect(app.shows("id:tab-dot-online-tab-notify-b")).toBe(false);
  expect(app.shows("id:tab-dot-online-tab-notify-a")).toBe(true);
  expect(app.shows("id:tab-dot-unread-tab-notify-a")).toBe(false);

  // Output in the foreground never raises the unread state.
  testEmitTerminalOutput("tab-notify-a", "foreground output\r\n");
  await app.wait(150);
  expect(app.shows("id:tab-dot-online-tab-notify-a")).toBe(true);
  expect(app.shows("id:tab-dot-unread-tab-notify-a")).toBe(false);

  // Activating the tab acknowledges the output and restores its green dot.
  await app.press("id:tab-tab-notify-b");
  await app.waitFor("id:tab-dot-online-tab-notify-b");
  expect(app.shows("id:tab-dot-unread-tab-notify-b")).toBe(false);
  await app.press("id:tab-tab-notify-a");
  await app.waitFor("id:tab-dot-online-tab-notify-a");
  expect(app.shows("id:tab-dot-online-tab-notify-b")).toBe(true);
  expect(app.shows("id:tab-dot-unread-tab-notify-b")).toBe(false);

  // A disconnected background tab keeps the offline dot even when its final
  // output had already marked it unread.
  testEmitTerminalOutput("tab-notify-b", "last output\r\n");
  await app.waitFor("id:tab-dot-unread-tab-notify-b");
  testDropSSH("tab-notify-b");
  await app.waitFor("id:tab-dot-offline-tab-notify-b");
  expect(app.shows("id:tab-dot-unread-tab-notify-b")).toBe(false);
});

test("switching tabs returns keyboard focus to the active terminal", async () => {
  const app = await openWide();
  await connectMockSession(app, "focus-a");
  await connectMockSession(app, "focus-b");
  await app.waitUntil(() => testTerminalFocused("focus-b"), { timeout: 5000 });

  // Clicking a tab must focus that tab's terminal, not leave the keyboard on
  // the tab strip or the previously active (hidden) terminal.
  await app.press("id:tab-focus-a");
  await app.waitUntil(() => testTerminalFocused("focus-a"), { timeout: 5000 });
  expect(testTerminalFocused("focus-b")).toBe(false);

  await app.press("id:tab-focus-b");
  await app.waitUntil(() => testTerminalFocused("focus-b"), { timeout: 5000 });
  expect(testTerminalFocused("focus-a")).toBe(false);
});

test("background output cannot steal focus during repeated tab switches", async () => {
  const app = await openWide();
  await connectMockSession(app, "focus-flood-a");
  await connectMockSession(app, "focus-flood-b");

  await app.press("id:tab-focus-flood-a");
  await app.waitUntil(() => testTerminalFocused("focus-flood-a"), { timeout: 5000 });

  for (let i = 0; i < 8; i += 1) {
    testEmitTerminalOutput("focus-flood-b", `background output ${i}\r\n`);
    await app.press("id:tab-focus-flood-a");
    await app.waitUntil(() => testTerminalFocused("focus-flood-a"), { timeout: 5000 });
    expect(testTerminalFocused("focus-flood-b")).toBe(false);
  }
});

test("background AI streaming does not steal focus from another tab shell", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await connectMockSession(app, "ai-focus-a");
  await connectMockSession(app, "ai-focus-b");
  await app.press("id:tab-ai-focus-a");
  await app.press("id:ai-toggle");
  await app.waitFor("id:ai-panel");
  await sendAIMessage(app, "stream-report");
  await app.waitUntil(() => hasText(app, "我使用的"), { timeout: 4000 });
  await app.press("id:tab-ai-focus-b");
  await app.waitUntil(() => testTerminalFocused("ai-focus-b"), { timeout: 5000 });
  for (let i = 0; i < 10; i += 1) {
    await app.wait(80);
    expect(testTerminalFocused("ai-focus-b")).toBe(true);
    expect(testTerminalFocused("ai-focus-a")).toBe(false);
  }
  // Returning to the streaming tab gives its own shell focus, not the composer.
  await app.press("id:tab-ai-focus-a");
  await app.waitUntil(() => testTerminalFocused("ai-focus-a"), { timeout: 5000 });
  expect(testTerminalFocused("ai-focus-b")).toBe(false);
  await app.press("id:tab-ai-focus-b");
  await app.waitUntil(() => testTerminalFocused("ai-focus-b"), { timeout: 5000 });
  expect(testTerminalFocused("ai-focus-a")).toBe(false);
  await waitIdle(app);
});

test("dragging tabs reorders both directions and updates the context menu", async () => {
  const app = await openWide();
  for (const name of ["drag-a", "drag-long-name", "drag-c"]) {
    await saveSession(app, { name, host: "127.0.0.1", port: "1" });
    await app.press(`id:session-${name}`);
    await app.press(`id:session-${name}`);
    await app.waitFor(`id:tab-${name}`);
  }
  await app.dragTo("id:tab-drag-a", "id:tab-drag-c");
  await app.rightClick("id:tab-drag-a");
  await app.waitFor("id:tab-menu-close-right");
  expect(app.enabled("id:tab-menu-close-right")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor("id:tab-menu-copy", { state: "gone" });
  await app.dragTo("id:tab-drag-c", "id:tab-drag-long-name");
  await app.rightClick("id:tab-drag-c");
  await app.waitFor("id:tab-menu-close-left");
  expect(app.enabled("id:tab-menu-close-left")).toBe(false);
  await app.press("id:tab-menu-close-right");
  await app.waitFor("id:tab-drag-a", { state: "gone" });
  expect(app.shows("id:tab-drag-long-name")).toBe(false);
  expect(app.shows("id:tab-drag-c")).toBe(true);
});

test("tab context menu copies a tab and closes others, left tabs and right tabs", async () => {
  const app = await openWide();
  for (const suffix of ["a", "b", "c", "d"]) {
    await saveSession(app, { name: `tab-menu-${suffix}`, host: "127.0.0.1", port: "1" });
  }
  // Double-click saved sessions in order: a, b, c, d (d active).
  for (const suffix of ["a", "b", "c", "d"]) {
    await app.press(`id:session-tab-menu-${suffix}`);
    await app.press(`id:session-tab-menu-${suffix}`);
    await app.waitFor(`id:tab-tab-menu-${suffix}`);
  }

  // Right-clicking the leftmost tab disables 关闭左侧 but keeps the rest.
  await app.rightClick("id:tab-tab-menu-a");
  await app.waitFor("id:tab-menu-copy");
  expect(app.texts()).toContain("复制会话");
  expect(app.texts()).toContain("关闭当前");
  expect(app.texts()).toContain("关闭其它");
  expect(app.texts()).toContain("关闭左侧");
  expect(app.texts()).toContain("关闭右侧");
  expect(app.enabled("id:tab-menu-copy")).toBe(true);
  expect(app.enabled("id:tab-menu-close-current")).toBe(true);
  expect(app.enabled("id:tab-menu-close-others")).toBe(true);
  expect(app.enabled("id:tab-menu-close-left")).toBe(false);
  expect(app.enabled("id:tab-menu-close-right")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:tab-menu-copy", { state: "gone" });

  // The rightmost tab cannot close anything to its right.
  await app.rightClick("id:tab-tab-menu-d");
  await app.waitFor("id:tab-menu-close-right");
  expect(app.enabled("id:tab-menu-close-left")).toBe(true);
  expect(app.enabled("id:tab-menu-close-right")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor("id:tab-menu-close-right", { state: "gone" });

  // 复制 inserts a fresh tab for the same saved session right after its source
  // and makes it active, even when the source itself was not active.
  await app.rightClick("id:tab-tab-menu-b");
  await app.waitFor("id:tab-menu-copy");
  await app.press("id:tab-menu-copy");
  await app.waitFor("id:tab-tab-menu-b-2");
  await app.waitFor("id:tab-dot-offline-tab-menu-b-2");

  // Order is now a, b, b-2, c, d with b-2 active. 关闭右侧 on b closes the
  // copied tab and everything after it, then activates b as the survivor.
  await app.rightClick("id:tab-tab-menu-b");
  await app.waitFor("id:tab-menu-close-right");
  expect(app.enabled("id:tab-menu-close-right")).toBe(true);
  await app.press("id:tab-menu-close-right");
  await app.waitFor("id:tab-tab-menu-b-2", { state: "gone" });
  expect(app.shows("id:tab-tab-menu-c")).toBe(false);
  expect(app.shows("id:tab-tab-menu-d")).toBe(false);
  expect(app.shows("id:tab-tab-menu-a")).toBe(true);
  expect(app.shows("id:tab-tab-menu-b")).toBe(true);

  // Make a second fresh copy of b: [a, b, b-2], b-2 active again.
  await app.rightClick("id:tab-tab-menu-b");
  await app.waitFor("id:tab-menu-copy");
  await app.press("id:tab-menu-copy");
  await app.waitFor("id:tab-tab-menu-b-2");

  // 关闭左侧 on b removes only a; b and the active copied tab stay open.
  await app.rightClick("id:tab-tab-menu-b");
  await app.waitFor("id:tab-menu-close-left");
  expect(app.enabled("id:tab-menu-close-left")).toBe(true);
  await app.press("id:tab-menu-close-left");
  await app.waitFor("id:tab-tab-menu-a", { state: "gone" });
  expect(app.shows("id:tab-tab-menu-b")).toBe(true);
  expect(app.shows("id:tab-tab-menu-b-2")).toBe(true);

  // 关闭其它 on the inactive original b keeps b alone and activates it.
  await app.rightClick("id:tab-tab-menu-b");
  await app.waitFor("id:tab-menu-close-others");
  expect(app.enabled("id:tab-menu-close-others")).toBe(true);
  await app.press("id:tab-menu-close-others");
  await app.waitFor("id:tab-tab-menu-b-2", { state: "gone" });
  expect(app.shows("id:tab-tab-menu-b")).toBe(true);

  // With a single tab left 复制会话 and 关闭当前 stay enabled.
  await app.rightClick("id:tab-tab-menu-b");
  await app.waitFor("id:tab-menu-copy");
  expect(app.enabled("id:tab-menu-copy")).toBe(true);
  expect(app.enabled("id:tab-menu-close-current")).toBe(true);
  expect(app.enabled("id:tab-menu-close-others")).toBe(false);
  expect(app.enabled("id:tab-menu-close-left")).toBe(false);
  expect(app.enabled("id:tab-menu-close-right")).toBe(false);
  await app.press("id:tab-menu-close-current");
  await app.waitFor("id:tab-tab-menu-b", { state: "gone" });
});

test("opening files for a session without a stored password asks for one first", async () => {
  const app = await openWide();
  await fillSession(app, { name: "sftp-nopass", host: "127.0.0.1", port: "1" });
  await app.press("id:dialog-connect");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.waitFor("id:session-sftp-nopass");
  // 标签栏「文件」在缺少凭据时先请求密码，不提前创建文件工作区。
  await app.press("id:tool-sftp");
  await app.waitFor("id:password-dialog");
  expect(app.value("id:password-endpoint")).toBe("root@127.0.0.1:1");

  // 取消后不创建文件工作区。
  await app.press("id:password-cancel");
  await app.waitFor("id:password-dialog", { state: "gone" });
  expect(app.shows("id:file-toolbar")).toBe(false);
  expect(app.shows("id:terminal-sftp-nopass-status")).toBe(true);
});

test("the file panel embeds in the tab, reports a failed SFTP login and lets the user retry", async () => {
  const app = await openWide();
  await fillSession(app, {
    name: "sftp-box",
    host: "127.0.0.1",
    port: "1",
    password: "secret",
  });
  await app.press("id:dialog-connect");
  await app.waitFor("id:new-session-dialog", { state: "gone" });

  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-sftp-box");
  // 文件面板嵌入当前连接工作区：没有独立弹窗与遮罩，终端仍可使用。
  expect(app.shows("id:sftp-scrim")).toBe(false);
  expect(app.shows("id:sftp-window")).toBe(false);
  expect(app.shows("id:terminal-pane")).toBe(true);
  expect(app.shows("id:file-toolbar")).toBe(true);

  // 已保存的密码被复用；端口未开放的错误只显示在文件区域内。
  await app.waitFor("id:sftp-error");
  expect(app.texts()).toContain("连接被拒绝，请检查主机地址和端口。");
  expect(app.shows("id:terminal-pane")).toBe(true);

  // 重新输入密码只会重连该 Tab 的 SFTP 工作区。
  await app.press("id:sftp-reauth");
  await app.waitFor("id:password-dialog");
  expect(app.value("id:password-endpoint")).toBe("root@127.0.0.1:1");
  await app.type("id:password-input", "new-secret");
  await app.press("id:password-ok");
  await app.waitFor("id:password-dialog", { state: "gone" });
  await app.waitFor("id:sftp-error");

  // 收起文件面板后终端恢复可用。
  await app.press("id:sftp-close");
  await app.waitFor("id:file-panel-sftp-box", { state: "gone" });
  expect(app.shows("id:terminal-pane")).toBe(true);
  expect(app.shows("id:sidebar")).toBe(true);
});

test("SFTP context menus upload, download, edit and delete files", async () => {
  const app = await openWide();
  await fillSession(app, {
    name: "sftp-actions",
    host: "127.0.0.1",
    port: "38902",
    username: "tester",
    password: "s3cret",
  });
  await app.press("id:dialog-connect");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-sftp-actions");
  await app.waitFor("id:sftp-remote-entry-notes.txt");

  // 工具栏提供上传、双栏切换与收起；下载入口在远程文件右键菜单。
  expect(app.shows("id:sftp-upload")).toBe(true);
  expect(app.shows("id:sftp-dual")).toBe(true);
  expect(app.shows("id:sftp-download")).toBe(false);
  // 右侧文件栏默认只展示远程文件。
  expect(app.shows("id:sftp-local-pane")).toBe(false);

  // 单栏模式没有可见的本地目录：下载先让用户选择目标文件夹，再完成传输。
  const localFixture = testSftpLocalDir();
  testSetPickDirectoryResult(`${localFixture}/picked`);
  try {
    await app.rightClick("id:sftp-remote-entry-notes.txt");
    await app.waitFor("id:sftp-remote-menu-download");
    // 单栏模式没有本地栏目标，「下载」即选择保存位置，不再重复显示「下载到…」。
    expect(app.shows("id:sftp-remote-menu-download-to")).toBe(false);
    await app.press("id:sftp-remote-menu-download");
    await waitForText(app, "下载完成：notes.txt");
    expect(hasText(app, "下载失败")).toBe(false);
  } finally {
    testSetPickDirectoryResult("");
  }

  await app.press("id:sftp-dual");
  await app.waitFor("id:sftp-local-pane");

  // 单栏下载的目标文件夹里已经出现该文件。
  await app.clear("id:sftp-local-path");
  await app.type("id:sftp-local-path", `${localFixture}/picked`);
  await app.submit("id:sftp-local-path");
  await app.waitFor("id:sftp-local-entry-notes.txt");

  // Local files offer upload on right-click. Point the local pane at the
  // mock test fixture so the test never touches the user's real Desktop.
  await app.clear("id:sftp-local-path");
  await app.type("id:sftp-local-path", localFixture);
  await app.submit("id:sftp-local-path");
  await app.waitFor("id:sftp-local-entry-upload-me.txt");
  await app.rightClick("id:sftp-local-entry-upload-me.txt");
  await app.waitFor("id:sftp-local-menu-upload");
  expect(app.enabled("id:sftp-local-menu-upload")).toBe(true);
  await app.press("id:sftp-local-menu-upload");
  await app.waitFor("id:sftp-remote-entry-upload-me.txt", { timeout: 8000 });
  expect(hasText(app, "上传完成：upload-me.txt")).toBe(true);
  // 再次上传同名文件必须先确认覆盖，并明确目标服务器与完整远程路径。
  await app.rightClick("id:sftp-local-entry-upload-me.txt");
  await app.waitFor("id:sftp-local-menu-upload");
  await app.press("id:sftp-local-menu-upload");
  await app.waitFor("id:confirm-dialog");
  expect(hasText(app, "覆盖远程文件？")).toBe(true);
  expect(hasText(app, "/upload-me.txt")).toBe(true);
  await app.press("id:confirm-cancel");
  await app.waitFor("id:confirm-dialog", { state: "gone" });

  // Remote files offer download / edit / delete.
  await app.rightClick("id:sftp-remote-entry-notes.txt");
  await app.waitFor("id:sftp-remote-menu-download");
  expect(app.shows("id:sftp-remote-menu-download-to")).toBe(true);
  expect(app.enabled("id:sftp-remote-menu-download")).toBe(true);
  expect(app.enabled("id:sftp-remote-menu-edit")).toBe(true);
  expect(app.enabled("id:sftp-remote-menu-delete")).toBe(true);
  await app.press("id:sftp-remote-menu-edit");
  await app.waitFor("id:sftp-editor-dialog");
  expect(app.value("id:sftp-editor-input")).toBe("hello mock sftp\n第二行\n");
  await app.clear("id:sftp-editor-input");
  await app.type("id:sftp-editor-input", "edited content");
  // 有未保存修改时取消编辑会先确认；拒绝放弃则保留编辑器与修改内容。
  await app.press("id:sftp-editor-cancel");
  await app.waitFor("id:confirm-dialog");
  expect(hasText(app, "放弃未保存的修改？")).toBe(true);
  await app.press("id:confirm-cancel");
  await app.waitFor("id:confirm-dialog", { state: "gone" });
  expect(app.shows("id:sftp-editor-dialog")).toBe(true);
  expect(app.value("id:sftp-editor-input")).toBe("edited content");
  await app.press("id:sftp-editor-save");
  await app.waitFor("id:sftp-editor-dialog", { state: "gone" });
  expect(hasText(app, "已保存：notes.txt")).toBe(true);

  // Reopening reads the saved text back from the remote file.
  await app.rightClick("id:sftp-remote-entry-notes.txt");
  await app.waitFor("id:sftp-remote-menu-edit");
  await app.press("id:sftp-remote-menu-edit");
  await app.waitFor("id:sftp-editor-dialog");
  expect(app.value("id:sftp-editor-input")).toBe("edited content");
  await app.press("id:sftp-editor-cancel");
  await app.waitFor("id:sftp-editor-dialog", { state: "gone" });

  // Directories cannot be text-edited, but they can be downloaded or deleted.
  await app.rightClick("id:sftp-remote-entry-docs");
  await app.waitFor("id:sftp-remote-menu-download");
  expect(app.enabled("id:sftp-remote-menu-download")).toBe(true);
  expect(app.enabled("id:sftp-remote-menu-edit")).toBe(false);
  expect(app.enabled("id:sftp-remote-menu-delete")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("id:sftp-remote-menu-download", { state: "gone" });

  // Download the edited file into the mock local fixture's downloads folder.
  await app.clear("id:sftp-local-path");
  await app.type("id:sftp-local-path", `${localFixture}/downloads`);
  await app.submit("id:sftp-local-path");
  await app.rightClick("id:sftp-remote-entry-notes.txt");
  await app.waitFor("id:sftp-remote-menu-download");
  await app.press("id:sftp-remote-menu-download");
  await app.waitFor("id:sftp-local-entry-notes.txt", { timeout: 8000 });
  expect(hasText(app, "下载完成：notes.txt")).toBe(true);
  // 下载到已有同名文件的本地目录时同样先确认覆盖。
  await app.rightClick("id:sftp-remote-entry-notes.txt");
  await app.waitFor("id:sftp-remote-menu-download");
  await app.press("id:sftp-remote-menu-download");
  await app.waitFor("id:confirm-dialog");
  expect(hasText(app, "覆盖本地文件？")).toBe(true);
  await app.press("id:confirm-cancel");
  await app.waitFor("id:confirm-dialog", { state: "gone" });

  // Delete a remote file; the refreshed remote listing drops the row.
  await app.rightClick("id:sftp-remote-entry-delete-me.txt");
  await app.waitFor("id:sftp-remote-menu-delete");
  await app.press("id:sftp-remote-menu-delete");
  // 删除前确认并展示完整的远程路径。
  await app.waitFor("id:confirm-dialog");
  expect(hasText(app, "/delete-me.txt")).toBe(true);
  await app.press("id:confirm-ok");
  await app.waitFor("id:sftp-remote-entry-delete-me.txt", { state: "gone" });
  expect(hasText(app, "已删除文件：delete-me.txt")).toBe(true);
});

test("SFTP panes show a parent-directory row and no toolbar up button", async () => {
  const app = await openWide();
  await startMockSession(app, "sftp-parent-row");
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-sftp-parent-row");
  await app.waitFor("id:sftp-remote-entry-notes.txt");
  const rootPath = app.value("id:sftp-remote-path");
  await app.press("id:sftp-dual");
  await app.waitFor("id:sftp-local-pane");

  // 本地目录首行显示 ".."，双击进入上级目录；顶部没有向上箭头按钮。
  const fixture = testSftpLocalDir();
  await app.clear("id:sftp-local-path");
  await app.type("id:sftp-local-path", `${fixture}/downloads`);
  await app.submit("id:sftp-local-path");
  await app.waitFor("id:sftp-local-entry-..");
  expect(app.shows("id:sftp-local-up")).toBe(false);
  expect(app.shows("id:sftp-local-entry-..")).toBe(true);
  expect((app.value("id:sftp-local-path") ?? "").replace(/\\/g, "/")).toBe(`${fixture.replace(/\\/g, "/")}/downloads`);
  // ".." 不是真实文件：没有右键菜单包装，也没有上传菜单。
  expect(app.shows("id:sftp-local-context-..")).toBe(false);
  await app.press("id:sftp-local-entry-..");
  await app.press("id:sftp-local-entry-..");
  await app.waitFor("id:sftp-local-entry-upload-me.txt");
  expect(app.value("id:sftp-local-path")).toBe(fixture);
  expect(app.shows("id:sftp-local-entry-..")).toBe(true);

  // 远程子目录同样用 ".." 返回上一级，且不提供下载/编辑/删除菜单。
  await app.clear("id:sftp-remote-path");
  await app.type("id:sftp-remote-path", `${rootPath}/docs`);
  await app.submit("id:sftp-remote-path");
  await app.waitFor("id:sftp-remote-entry-guide.md");
  expect(app.shows("id:sftp-remote-up")).toBe(false);
  expect(app.shows("id:sftp-remote-entry-..")).toBe(true);
  expect(app.shows("id:sftp-remote-context-..")).toBe(false);
  await app.press("id:sftp-remote-entry-..");
  await app.press("id:sftp-remote-entry-..");
  await app.waitFor("id:sftp-remote-entry-docs");
  expect(app.value("id:sftp-remote-path")).toBe(rootPath);
});

test("the file panel opens in the right column, hides AI and preserves live state", async () => {
  const app = await openWide();
  await startMockSession(app, "file-layout");
  await app.waitFor("id:ai-panel");
  expect(app.shows("id:terminal-pane")).toBe(true);
  expect(app.shows("id:file-toolbar")).toBe(false);

  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-file-layout");
  await app.waitFor("id:sftp-remote-entry-notes.txt");
  // 文件面板在右侧显示，AI 自动关闭，终端保持可用；默认只显示远程列表。
  expect(app.shows("id:terminal-pane")).toBe(true);
  expect(app.shows("id:ai-panel")).toBe(false);
  expect(app.shows("id:file-title")).toBe(true);
  expect(hasText(app, "文件管理")).toBe(true);
  expect(app.shows("id:sftp-local-pane")).toBe(false);
  expect(app.shows("id:sftp-scrim")).toBe(false);
  // 单栏也能输入目录并回车切换。
  expect(app.shows("id:sftp-remote-path")).toBe(true);
  const rootPath = app.value("id:sftp-remote-path");
  await app.clear("id:sftp-remote-path");
  await app.type("id:sftp-remote-path", `${rootPath}/docs`);
  await app.submit("id:sftp-remote-path");
  await app.waitFor("id:sftp-remote-entry-guide.md");
  // 顶部文件栏不再有向上箭头；子目录列表用 ".." 行返回上一级目录。
  expect(app.shows("id:sftp-remote-up")).toBe(false);
  expect(app.shows("id:sftp-remote-entry-..")).toBe(true);
  await app.press("id:sftp-remote-entry-..");
  await app.press("id:sftp-remote-entry-..");
  await app.waitFor("id:sftp-remote-entry-docs");
  expect(app.value("id:sftp-remote-path")).toBe(rootPath);
  // 默认折叠传输记录，只保留一行摘要。
  expect(app.shows("id:sftp-tab-log")).toBe(false);

  // 进入子目录，随后收起/重新打开应恢复同一目录与同一连接。
  await app.press("id:sftp-remote-entry-docs");
  await app.press("id:sftp-remote-entry-docs");
  await app.waitFor("id:sftp-remote-entry-guide.md");
  const docsPath = app.value("id:sftp-remote-path");

  await app.press("id:sftp-dual");
  await app.waitFor("id:sftp-local-pane");
  // 双栏自动占满中间 + 右侧全部宽度，终端隐藏但连接不中断。
  expect(app.shows("id:terminal-pane")).toBe(false);
  expect(app.shows("id:sftp-resizer")).toBe(false);
  expect(app.shows("id:sftp-remote-path")).toBe(true);
  expect(app.shows("id:sftp-local-path")).toBe(true);
  expect(app.shows("id:sftp-local-up")).toBe(false);
  expect(app.shows("id:sftp-close")).toBe(false);
  // 终端在后台保持连接，不因面板切换而重连或断开。
  expect(app.shows("id:tab-dot-online-file-layout")).toBe(true);

  await app.press("id:sftp-dual");
  await app.waitFor("id:sftp-local-pane", { state: "gone" });
  expect(app.shows("id:terminal-pane")).toBe(true);
  expect(app.shows("id:ai-panel")).toBe(false);
  expect(app.value("id:sftp-remote-path")).toBe(docsPath);
  expect(app.shows("id:tab-dot-online-file-layout")).toBe(true);
  expect(app.shows("id:sftp-tab-log")).toBe(false);

  // 再次点击「文件」收起面板，整个右侧栏隐藏（不自动切到 AI）；文件连接仍在后台。
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-file-layout", { state: "gone" });
  expect(app.shows("id:terminal-pane")).toBe(true);
  expect(app.shows("id:ai-panel")).toBe(false);

  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-file-layout");
  expect(app.shows("id:ai-panel")).toBe(false);
  expect(app.value("id:sftp-remote-path")).toBe(docsPath);
});

test("sidebar session menu omits open file and the file button still opens the right-side panel", async () => {
  const app = await openWide();
  await saveSession(app, {
    name: "direct-file",
    host: "127.0.0.1",
    port: "38902",
    username: "tester",
    password: "s3cret",
  });
  await app.waitFor("id:session-direct-file");
  await app.rightClick("id:session-direct-file");
  await app.waitFor("id:session-menu-open");
  expect(hasText(app, "打开终端")).toBe(true);
  expect(app.shows("id:session-menu-open-file")).toBe(false);
  expect(hasText(app, "打开文件")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor("id:session-menu-open", { state: "gone" });

  // 双击连接进入终端后，通过标签栏「文件」打开右侧文件栏。
  await app.press("id:session-direct-file");
  await app.press("id:session-direct-file");
  await app.waitFor("id:tab-direct-file");
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-direct-file");
  await app.waitFor("id:sftp-remote-entry-notes.txt");

  // 右侧文件栏：默认单栏远程，终端保持连接且 AI 关闭。
  expect(app.shows("id:sftp-local-pane")).toBe(false);
  expect(app.shows("id:terminal-pane")).toBe(true);
  expect(app.shows("id:ai-panel")).toBe(false);
  await app.waitFor("id:tab-dot-online-direct-file", { timeout: 8000 });
  expect(app.shows("id:file-toolbar")).toBe(true);
  expect(app.shows("id:sftp-remote-entry-notes.txt")).toBe(true);
});

test("dragging the file panel divider updates and persists the column width", async () => {
  const app = await openWide();
  await startMockSession(app, "file-drag-split");
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-file-drag-split");
  await app.waitFor("id:sftp-resizer");
  const readWidth = () => Number(JSON.parse(app.storage()["foxshell.layout"] ?? "{}").aiWidth ?? 372);
  const before = readWidth();
  await app.drag("id:sftp-resizer", { x: -70, y: 0 });
  await app.wait(80);
  const after = readWidth();
  expect(after).toBeGreaterThan(before);
  await app.drag("id:sftp-resizer", { x: 50, y: 0 });
  await app.wait(80);
  expect(readWidth()).toBeLessThan(after);
  // 调整分栏尺寸不会重连终端。
  expect(app.shows("id:tab-dot-online-file-drag-split")).toBe(true);
  expect(app.shows("id:terminal-pane")).toBe(true);
});

test("AI and SFTP are mutually exclusive in the right column", async () => {
  const app = await openWide();
  await startMockSession(app, "file-ai-toggle");
  await app.waitFor("id:ai-panel");
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-file-ai-toggle");
  expect(app.shows("id:ai-panel")).toBe(false);
  expect(app.shows("id:terminal-pane")).toBe(true);

  // 点击 AI：收起文件栏并展开 AI。
  await app.press("id:ai-toggle");
  expect(app.shows("id:ai-panel")).toBe(true);
  expect(app.shows("id:file-panel-file-ai-toggle")).toBe(false);

  // 用户主动收起 AI 后，文件面板保持收起。
  await app.press("id:ai-toggle");
  await app.waitFor("id:ai-panel", { state: "gone" });
  expect(app.shows("id:file-panel-file-ai-toggle")).toBe(false);
  // 在 SFTP 展开时收起 SFTP，也只隐藏右侧栏，不自动展开 AI。
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-file-ai-toggle");
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-file-ai-toggle", { state: "gone" });
  expect(app.shows("id:ai-panel")).toBe(false);
  // 再次点击「文件」显示 SFTP 并关闭 AI。
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-file-ai-toggle");
  expect(app.shows("id:ai-panel")).toBe(false);
  await app.press("id:ai-toggle");
  await app.waitFor("id:ai-panel");
  expect(app.shows("id:file-panel-file-ai-toggle")).toBe(false);
  expect(app.shows("id:terminal-pane")).toBe(true);
});

test("all connection tabs start with panels closed and panels stay independent per tab", async () => {
  const app = await openWide();
  await connectMockSession(app, "panel-scope");
  expect(app.shows("id:ai-panel")).toBe(false);
  expect(app.shows("id:file-toolbar")).toBe(false);

  // The first tab opens AI explicitly; this state belongs only to this tab.
  await app.press("id:ai-toggle");
  await app.waitFor("id:ai-panel");

  // Second tab starts with neither the file panel nor the AI panel open.
  await app.press("id:session-panel-scope");
  await app.press("id:session-panel-scope");
  await app.waitFor("id:tab-panel-scope-2");
  await app.waitFor("id:tab-dot-online-panel-scope-2", { timeout: 8000 });
  expect(app.shows("id:ai-panel")).toBe(false);
  expect(app.shows("id:file-toolbar")).toBe(false);

  // Opening AI in the second tab does not affect the first tab.
  await app.press("id:ai-toggle");
  await app.waitFor("id:ai-panel");
  await app.press("id:tab-panel-scope");
  await app.waitFor("id:ai-panel");
  expect(app.shows("id:file-toolbar")).toBe(false);

  // The first tab opens its own file panel and closes only its own AI panel.
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-panel-scope");
  await app.waitFor("id:sftp-remote-entry-notes.txt");
  expect(app.shows("id:ai-panel")).toBe(false);

  // The second tab still shows its AI panel and no file panel.
  await app.press("id:tab-panel-scope-2");
  await app.waitFor("id:ai-panel");
  expect(app.shows("id:file-toolbar")).toBe(false);

  // Opening files in the second tab closes only that tab's AI panel.
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-panel-scope-2");
  await app.waitFor("id:sftp-remote-entry-notes.txt");
  expect(app.shows("id:ai-panel")).toBe(false);

  // Switching back restores the first tab's open file panel; AI stays hidden.
  await app.press("id:tab-panel-scope");
  await app.waitFor("id:file-panel-panel-scope");
  expect(app.shows("id:ai-panel")).toBe(false);

  // Reopening AI in the first tab collapses only its own file panel.
  await app.press("id:ai-toggle");
  await app.waitFor("id:ai-panel");
  expect(app.shows("id:file-panel-panel-scope")).toBe(false);
  expect(app.shows("id:file-toolbar")).toBe(false);

  // The second tab's file panel is untouched.
  await app.press("id:tab-panel-scope-2");
  await app.waitFor("id:file-panel-panel-scope-2");
  expect(app.shows("id:ai-panel")).toBe(false);

  // Closing every tab removes the AI panel entirely; the AI toggle cannot
  // open a panel without a connection tab to attach it to.
  await app.press("id:tab-close-panel-scope-2");
  await app.waitFor("id:tab-panel-scope-2", { state: "gone" });
  await app.press("id:tab-close-panel-scope");
  await app.waitFor("id:tab-panel-scope", { state: "gone" });
  expect(app.shows("id:ai-panel")).toBe(false);
  expect(app.shows("id:file-toolbar")).toBe(false);
  await app.press("id:ai-toggle");
  await app.waitFor("id:toast");
  expect(hasText(app, "没有可用的连接：请先打开一个连接标签。")).toBe(true);
  expect(app.shows("id:ai-panel")).toBe(false);
});

test("multiple connection tabs keep independent file workspaces for the same server", async () => {
  const app = await openWide();
  await startMockSession(app, "file-split-tab");
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-file-split-tab");
  await app.waitFor("id:sftp-remote-entry-docs");
  await app.press("id:sftp-remote-entry-docs");
  await app.press("id:sftp-remote-entry-docs");
  await app.waitFor("id:sftp-remote-entry-guide.md");
  const firstPath = app.value("id:sftp-remote-path");

  // 同一保存会话打开第二个终端 Tab：新工作区默认不展开文件面板。
  await app.press("id:session-file-split-tab");
  await app.press("id:session-file-split-tab");
  await app.waitFor("id:tab-file-split-tab-2");
  await app.waitFor("id:tab-dot-online-file-split-tab-2", { timeout: 8000 });
  expect(app.shows("id:file-toolbar")).toBe(false);

  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-file-split-tab-2");
  await app.waitFor("id:sftp-remote-entry-docs");
  const secondPath = app.value("id:sftp-remote-path");
  expect(secondPath).not.toBe(firstPath);

  // 切回第一个 Tab：原目录与列表仍在；第二个 Tab 的工作区保持隐藏但挂载。
  await app.press("id:tab-file-split-tab");
  await app.waitFor("id:file-panel-file-split-tab");
  expect(app.value("id:sftp-remote-path")).toBe(firstPath);
  expect(app.shows("id:sftp-remote-entry-guide.md")).toBe(true);
  expect(app.shows("id:file-panel-file-split-tab-2")).toBe(false);

  await app.press("id:tab-file-split-tab-2");
  await app.waitFor("id:file-panel-file-split-tab-2");
  expect(app.value("id:sftp-remote-path")).toBe(secondPath);
  expect(app.shows("id:sftp-remote-entry-docs")).toBe(true);
});

test("a transfer continues while collapsed or switching tabs and closing warns first", async () => {
  const app = await openWide();
  await startMockSession(app, "file-bg");
  await app.press("id:tool-sftp");
  await app.waitFor("id:file-panel-file-bg");
  await app.waitFor("id:sftp-remote-entry-notes.txt");

  // 第二个同会话 Tab 用来验证切换连接后传输仍在原目标继续。
  await app.press("id:session-file-bg");
  await app.press("id:session-file-bg");
  await app.waitFor("id:tab-file-bg-2");
  await app.waitFor("id:tab-dot-online-file-bg-2", { timeout: 8000 });
  await app.press("id:tab-file-bg");
  await app.waitFor("id:file-panel-file-bg");

  await app.press("id:sftp-dual");
  await app.waitFor("id:sftp-local-pane");
  await app.clear("id:sftp-local-path");
  await app.type("id:sftp-local-path", testSftpLocalDir());
  await app.submit("id:sftp-local-path");
  await app.waitFor("id:sftp-local-entry-bg-upload.txt");

  testSetSftpDelayMs(2500);
  try {
    await app.rightClick("id:sftp-local-entry-bg-upload.txt");
    await app.waitFor("id:sftp-local-menu-upload");
    await app.press("id:sftp-local-menu-upload");
    await app.waitFor("id:tab-transfer-file-bg");
    await waitForText(app, "↑1");

    // 收起文件面板：传输继续，Tab 上的轻量状态提示仍在。
    await app.press("id:tool-sftp");
    await app.waitFor("id:file-panel-file-bg", { state: "gone" });
    expect(app.shows("id:terminal-pane")).toBe(true);
    expect(app.shows("id:tab-transfer-file-bg")).toBe(true);

    // 切到另一个连接再回来：文件连接和传输目标都不变。
    await app.press("id:tab-file-bg-2");
    expect(app.shows("id:file-toolbar")).toBe(false);
    await app.press("id:tab-file-bg");
    expect(app.shows("id:tab-transfer-file-bg")).toBe(true);

    // 关闭仍在传输的连接：先确认，取消后 Tab 与任务都保留。
    await app.press("id:tab-close-file-bg");
    await app.waitFor("id:confirm-dialog");
    expect(hasText(app, "关闭连接？")).toBe(true);
    expect(hasText(app, "正在传输，关闭连接将中断传输")).toBe(true);
    await app.press("id:confirm-cancel");
    await app.waitFor("id:confirm-dialog", { state: "gone" });
    expect(app.shows("id:tab-file-bg")).toBe(true);

    // 重新展开文件面板；完成提示包含服务器名称，Tab 状态提示消失。
    await app.press("id:tool-sftp");
    await app.waitFor("id:file-panel-file-bg");
    await waitForText(app, "上传完成：bg-upload.txt（file-bg）");
    await app.waitFor("id:tab-transfer-file-bg", { state: "gone", timeout: 8000 });
    await app.waitFor("id:sftp-remote-entry-bg-upload.txt", { timeout: 8000 });
  } finally {
    testSetSftpDelayMs(0);
  }
});

// ---- AI assistant ----------------------------------------------------------

function openWide() {
  return open("../App.tsx", { width: 1600, height: 900 });
}

function hasText(app: TestApp, substr: string): boolean {
  return app.texts().some((t) => t.indexOf(substr) >= 0);
}

async function waitForText(app: TestApp, substr: string) {
  await app.waitUntil(() => hasText(app, substr), { timeout: 8000 });
}

async function waitIdle(app: TestApp) {
  await app.waitUntil(() => !app.shows("id:ai-stop"), { timeout: 8000 });
}

// configureMockAI points the AI settings at the test-only OpenAI-compatible
// mock on 127.0.0.1:38901 and selects a manually added model.
async function configureMockAI(app: TestApp, model: string) {
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  // Let the settings shell settle before pressing a navigation tab.
  await app.wait(320);
  await app.press("id:ai-tab-providers");
  await app.waitFor("id:ai-provider");
  await app.clear("id:ai-provider");
  await app.type("id:ai-provider", "Mock Provider");
  await app.clear("id:ai-base-url");
  await app.type("id:ai-base-url", "http://127.0.0.1:38901/v1");
  await app.clear("id:ai-token");
  await app.type("id:ai-token", "test-token");
  await app.clear("id:ai-model-input");
  await app.type("id:ai-model-input", model);
  await app.press("id:ai-model-add");
  await app.press("id:ai-save");
  // Saving keeps the settings dialog open; closing is explicit.
  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });
}

async function connectMockSession(app: TestApp, name: string) {
  await fillSession(app, {
    name,
    host: "127.0.0.1",
    port: "38902",
    username: "tester",
    password: "s3cret",
  });
  await app.press("id:dialog-connect");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.waitFor(`id:tab-dot-online-${name}`, { timeout: 8000 });
}

async function startMockSession(app: TestApp, name: string) {
  await connectMockSession(app, name);
  if (!app.shows("id:ai-panel")) {
    await app.press("id:ai-toggle");
    await app.waitFor("id:ai-panel");
  }
}

test("SSH reconnect waits for Enter in the same terminal", async () => {
  const app = await openWide();
  await startMockSession(app, "retry-box");
  await app.press("id:terminal-retry-box-screen");
  testDropSSH("retry-box");
  await app.waitFor("id:tab-dot-offline-retry-box");
  await app.keyboard.press("x");
  expect(app.shows("id:tab-dot-offline-retry-box")).toBe(true);
  await app.keyboard.press("enter");
  await app.waitFor("id:tab-dot-online-retry-box", { timeout: 8000 });
  expect(app.shows("id:terminal-slot-retry-box-k0")).toBe(true);
  expect(app.shows("id:terminal-retry-box-reconnect")).toBe(false);
  expect(app.shows("id:password-dialog")).toBe(false);
});

async function sendAIMessage(app: TestApp, text: string) {
  await app.clear("id:ai-input");
  await app.type("id:ai-input", text);
  await app.press("id:ai-send");
}

test("available models scroll within settings", async () => {
  const app = await openWide();
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-providers");
  await app.waitFor("id:ai-model-input");
  for (let i = 1; i <= 8; i++) {
    await app.type("id:ai-model-input", `scroll-${i}`);
    await app.submit("id:ai-model-input");
  }
  await app.scroll("id:ai-model-list", 150);
  await app.press("id:ai-model-remove-scroll-8");
  expect(app.shows("id:ai-model-scroll-8")).toBe(false);
  await app.type("id:ai-model-search", "scroll-1");
  await app.waitFor("id:ai-model-scroll-1");
});

test("AI panel collapses, configures providers, searches models and picks the chat model", async () => {
  const app = await openWide();
  // The AI panel needs an owning connection tab.
  await startMockSession(app, "ai-provider-config");
  await app.waitFor("id:ai-panel");
  expect(app.shows("id:ai-empty")).toBe(true);

  // Collapsing hides the panel completely; the tab bar's AI entry opens it again.
  await app.press("id:ai-toggle");
  await app.waitFor("id:ai-panel", { state: "gone" });
  expect(app.shows("id:ai-rail")).toBe(false);
  await app.press("id:ai-toggle");
  await app.waitFor("id:ai-panel");

  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-providers");
  await app.waitFor("id:ai-provider");
  await app.clear("id:ai-provider");
  await app.type("id:ai-provider", "Mock Provider");
  await app.clear("id:ai-base-url");
  await app.type("id:ai-base-url", "http://127.0.0.1:38901/v1");
  await app.clear("id:ai-token");
  await app.type("id:ai-token", "test-token");

  // Auto-detect models in a separate window; nothing is auto-added.
  await app.press("id:ai-probe");
  await app.waitFor("id:ai-probe-dialog", { timeout: 8000 });
  expect(hasText(app, "探测成功")).toBe(true);
  expect(app.shows("id:ai-candidate-box")).toBe(false);
  expect(app.shows("id:ai-model-mock-tool")).toBe(false);
  expect(app.shows("id:ai-candidate-mock-chat")).toBe(true);
  expect(app.shows("id:ai-candidate-mock-tool")).toBe(true);
  expect(app.shows("id:ai-candidate-mock-stream")).toBe(true);
  expect(hasText(app, "请勾选要添加的模型")).toBe(true);
  expect(app.value("id:ai-probe-search")).toBe("");

  // Cancelling the window discards tentative checks.
  await app.clear("id:ai-probe-search");
  await app.type("id:ai-probe-search", "mock-tool");
  await app.waitUntil(() => app.shows("id:ai-candidate-mock-tool") && !app.shows("id:ai-candidate-mock-chat"));
  await app.press("id:ai-candidate-mock-tool");
  expect(hasText(app, "已选择 1 个模型")).toBe(true);
  expect(app.shows("id:ai-model-mock-tool")).toBe(false);
  await app.press("id:ai-probe-cancel");
  await app.waitFor("id:ai-probe-dialog", { state: "gone" });
  expect(app.shows("id:ai-model-mock-tool")).toBe(false);

  // Probe again and tick models across searched subsets. The modal search only
  // filters its list; checks survive query changes until 添加所选 is pressed.
  await app.press("id:ai-probe");
  await app.waitFor("id:ai-probe-dialog", { timeout: 8000 });
  expect(app.value("id:ai-probe-search")).toBe("");
  expect(hasText(app, "请勾选要添加的模型")).toBe(true);

  await app.type("id:ai-probe-search", "tool");
  await app.waitUntil(() => app.shows("id:ai-candidate-mock-tool") && !app.shows("id:ai-candidate-mock-chat"));
  await app.press("id:ai-candidate-mock-tool");
  expect(hasText(app, "已选择 1 个模型")).toBe(true);
  expect(app.shows("id:ai-model-mock-tool")).toBe(false);

  await app.clear("id:ai-probe-search");
  await app.type("id:ai-probe-search", "chat");
  await app.waitUntil(() => app.shows("id:ai-candidate-mock-chat") && !app.shows("id:ai-candidate-mock-tool"));
  await app.press("id:ai-candidate-mock-chat");
  expect(hasText(app, "已选择 2 个模型")).toBe(true);

  // No match shows an empty state; clearing the search brings every result back.
  await app.clear("id:ai-probe-search");
  await app.type("id:ai-probe-search", "no-such-model");
  await app.waitFor("id:ai-probe-empty");
  expect(app.shows("id:ai-candidate-mock-tool")).toBe(false);
  await app.press("id:ai-probe-search-clear");
  await app.waitFor("id:ai-candidate-mock-stream");
  expect(hasText(app, "已选择 2 个模型")).toBe(true);

  // Confirming adds every checked model (even ones hidden by the current
  // search) to the provider.
  await app.press("id:ai-probe-confirm");
  await app.waitFor("id:ai-probe-dialog", { state: "gone" });
  await app.waitFor("id:ai-model-mock-tool");
  await app.waitFor("id:ai-model-mock-chat");
  expect(app.shows("id:ai-model-mock-stream")).toBe(false);
  await app.waitUntil(() => hasText(app, "已添加 2 个模型"));
  await app.waitUntil(() => hasText(app, "2 个"));

  // Manually add a fallback model.
  await app.clear("id:ai-model-search");
  await app.clear("id:ai-model-input");
  await app.type("id:ai-model-input", "manual-x");
  await app.press("id:ai-model-add");
  expect(app.shows("id:ai-model-manual-x")).toBe(true);
  await app.waitUntil(() => hasText(app, "3 个"));

  // Remove an added model from the provider.
  await app.clear("id:ai-model-input");
  await app.type("id:ai-model-input", "temp-model");
  await app.press("id:ai-model-add");
  await app.waitFor("id:ai-model-temp-model");
  await app.waitUntil(() => hasText(app, "4 个"));
  await app.press("id:ai-model-remove-temp-model");
  await app.waitUntil(() => !app.shows("id:ai-model-temp-model"));
  await app.waitUntil(() => hasText(app, "3 个"));

  // Probing again marks already-added models as disabled checks. The select-all
  // control only affects models not already added and respects the search.
  await app.press("id:ai-probe");
  await app.waitFor("id:ai-probe-dialog", { timeout: 8000 });
  expect(app.enabled("id:ai-candidate-mock-tool")).toBe(false);
  expect(app.enabled("id:ai-candidate-mock-chat")).toBe(false);
  expect(app.enabled("id:ai-candidate-mock-stream")).toBe(true);
  expect(app.enabled("id:ai-probe-select-all")).toBe(true);

  await app.type("id:ai-probe-search", "stream");
  await app.waitUntil(() => app.shows("id:ai-candidate-mock-stream") && !app.shows("id:ai-candidate-mock-tool"));
  await app.press("id:ai-probe-select-all");
  expect(hasText(app, "已选择 1 个模型")).toBe(true);
  await app.press("id:ai-probe-confirm");
  await app.waitFor("id:ai-probe-dialog", { state: "gone" });
  await app.waitFor("id:ai-model-mock-stream");
  expect(app.shows("id:ai-model-mock-tool")).toBe(true);
  expect(app.shows("id:ai-model-mock-chat")).toBe(true);
  await app.waitUntil(() => hasText(app, "已添加 1 个模型"));
  await app.waitUntil(() => hasText(app, "4 个"));

  // Test the API connection.
  await app.press("id:ai-test");
  await app.waitUntil(() => hasText(app, "连接成功"), { timeout: 20000 });

  // Add a second provider; each provider keeps its own model list.
  await app.press("id:ai-provider-add");
  await app.waitFor("id:ai-provider-item-new");
  await app.clear("id:ai-provider");
  await app.type("id:ai-provider", "Backup Provider");
  await app.clear("id:ai-base-url");
  await app.type("id:ai-base-url", "http://127.0.0.1:38901/v1");
  await app.clear("id:ai-token");
  await app.type("id:ai-token", "backup-token");
  await app.clear("id:ai-model-input");
  await app.type("id:ai-model-input", "backup-model");
  await app.press("id:ai-model-add");
  await app.waitFor("id:ai-model-backup-model");
  expect(app.shows("id:ai-model-mock-tool")).toBe(false);

  // Switching the edited provider shows its own models.
  await app.press("id:ai-provider-item-mock-provider");
  await app.waitFor("id:ai-model-mock-tool");
  expect(app.shows("id:ai-model-backup-model")).toBe(false);

  await app.press("id:ai-save");
  await app.waitFor("id:toast");
  expect(hasText(app, "AI 配置已保存")).toBe(true);
  expect(app.shows("id:ai-config-dialog")).toBe(true);
  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });
  // Configured providers do not pick an active one; chat defaults to the
  // first available model and the model is chosen in the panel while chatting.
  await app.waitUntil(() => hasText(app, "mock-tool"));
  expect(hasText(app, "Mock Provider ·")).toBe(false);

  // Choose another provider's model for the conversation.
  await app.press("id:ai-model-picker-btn");
  await app.waitFor("id:ai-model-picker");
  expect(hasText(app, "Mock Provider")).toBe(true);
  expect(hasText(app, "Backup Provider")).toBe(true);
  expect(app.shows("id:ai-pick-mock-provider-mock-chat")).toBe(true);
  expect(app.shows("id:ai-pick-backup-provider-backup-model")).toBe(true);
  // The chat model picker filters providers and models by keyword.
  await app.type("id:ai-picker-search", "backup");
  await app.waitUntil(() => !app.shows("id:ai-pick-mock-provider-mock-chat") && app.shows("id:ai-pick-backup-provider-backup-model"));
  await app.clear("id:ai-picker-search");
  await app.type("id:ai-picker-search", "zzz-no-such-model");
  await app.waitFor("id:ai-picker-no-match");
  await app.press("id:ai-picker-search-clear");
  await app.waitFor("id:ai-pick-mock-provider-mock-chat");
  await app.press("id:ai-pick-backup-provider-backup-model");
  await app.waitFor("id:ai-model-picker", { state: "gone" });
  await app.waitUntil(() => hasText(app, "backup-model"));

  // Reopening the app restores providers and the chat model choice.
  const reopened = await openWide();
  await reopened.waitFor("id:session-ai-provider-config");
  await reopened.press("id:session-ai-provider-config");
  await reopened.press("id:session-ai-provider-config");
  await reopened.waitFor("id:tab-ai-provider-config", { timeout: 8000 });
  expect(reopened.shows("id:ai-panel")).toBe(false);
  await reopened.press("id:ai-toggle");
  await reopened.waitFor("id:ai-panel");
  await reopened.waitUntil(() => hasText(reopened, "backup-model"));
  await reopened.press("id:ai-model-picker-btn");
  await reopened.waitFor("id:ai-model-picker");
  await reopened.press("id:ai-pick-mock-provider-manual-x");
  await reopened.waitFor("id:ai-model-picker", { state: "gone" });
  await reopened.waitUntil(() => hasText(reopened, "manual-x"));

  // Deleting the provider used by the chat selection falls back to the
  // remaining provider's first model.
  await reopened.press("id:ai-model-picker-btn");
  await reopened.waitFor("id:ai-model-picker");
  await reopened.press("id:ai-pick-backup-provider-backup-model");
  await reopened.waitFor("id:ai-model-picker", { state: "gone" });
  await reopened.waitUntil(() => hasText(reopened, "backup-model"));
  await reopened.press("id:open-settings");
  await reopened.waitFor("id:ai-config-dialog");
  await reopened.press("id:ai-tab-providers");
  await reopened.waitFor("id:ai-provider-item-backup-provider");
  await reopened.press("id:ai-provider-item-backup-provider");
  await reopened.waitFor("id:ai-model-backup-model");
  await reopened.press("id:ai-provider-delete");
  await reopened.waitUntil(() => !reopened.shows("id:ai-provider-item-backup-provider"));
  expect(reopened.shows("id:ai-provider-item-mock-provider")).toBe(true);
  await reopened.press("id:ai-save");
  expect(reopened.shows("id:ai-config-dialog")).toBe(true);
  await reopened.press("id:ai-config-close");
  await reopened.waitFor("id:ai-config-dialog", { state: "gone" });
  await reopened.waitUntil(() => hasText(reopened, "mock-tool"));
});

test("AI remembers the last selected model for new chats without changing existing conversations", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  // Add a second model to the same provider so conversations can pin different choices.
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-providers");
  await app.waitFor("id:ai-provider");
  await app.clear("id:ai-model-input");
  await app.type("id:ai-model-input", "mock-chat");
  await app.press("id:ai-model-add");
  await app.waitFor("id:ai-model-mock-chat");
  await app.press("id:ai-save");
  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });

  await startMockSession(app, "ai-model-binding");
  expect(app.value("id:ai-model-label")).toBe("mock-tool");
  testAIChatModels(true);

  // Conversation A uses the current default and then pins mock-chat.
  await sendAIMessage(app, "first model question");
  await waitForText(app, "Mock 回复：first model question");
  await waitIdle(app);
  expect(testAIChatModels(false)).toEqual(["mock-tool"]);
  testAIChatModels(true);
  await app.press("id:ai-model-picker-btn");
  await app.waitFor("id:ai-model-picker");
  await app.press("id:ai-pick-mock-provider-mock-chat");
  await app.waitFor("id:ai-model-picker", { state: "gone" });
  await app.waitUntil(() => app.value("id:ai-model-label") === "mock-chat");
  expect(loadAIConfig().chatModel).toBe("mock-chat");
  await sendAIMessage(app, "second model question");
  await waitForText(app, "Mock 回复：second model question");
  await waitIdle(app);
  expect(testAIChatModels(false)).toEqual(["mock-chat"]);
  testAIChatModels(true);

  // A new conversation inherits that last choice.
  await app.press("id:ai-session-new");
  await app.waitFor("id:ai-empty");
  await app.waitUntil(() => app.value("id:ai-model-label") === "mock-chat");
  await sendAIMessage(app, "new conversation first");
  await waitForText(app, "Mock 回复：new conversation first");
  await waitIdle(app);
  expect(testAIChatModels(false)).toEqual(["mock-chat"]);
  testAIChatModels(true);

  // Changing the model in the new conversation updates only that chat and the
  // remembered default for future chats.
  await app.press("id:ai-model-picker-btn");
  await app.waitFor("id:ai-model-picker");
  await app.press("id:ai-pick-mock-provider-mock-tool");
  await app.waitFor("id:ai-model-picker", { state: "gone" });
  await app.waitUntil(() => app.value("id:ai-model-label") === "mock-tool");
  expect(loadAIConfig().chatModel).toBe("mock-tool");
  await sendAIMessage(app, "new conversation second");
  await waitForText(app, "Mock 回复：new conversation second");
  await waitIdle(app);
  expect(testAIChatModels(false)).toEqual(["mock-tool"]);
  testAIChatModels(true);

  // Returning to A shows and sends with A's own mock-chat binding, not the
  // newer global default chosen in the other conversation.
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  expect(hasText(app, "2 个对话")).toBe(true);
  await app.press("id:ai-session-item-2");
  await app.waitFor("id:ai-session-menu", { state: "gone" });
  await waitForText(app, "Mock 回复：second model question");
  expect(app.value("id:ai-model-label")).toBe("mock-chat");
  await sendAIMessage(app, "first conversation third");
  await waitForText(app, "Mock 回复：first conversation third");
  await waitIdle(app);
  expect(testAIChatModels(false)).toEqual(["mock-chat"]);
  testAIChatModels(true);
  expect(loadAIConfig().chatModel).toBe("mock-tool");

  // Restart: a fresh conversation gets the remembered default, while both old
  // conversations keep their own persisted model bindings.
  const reopened = await openWide();
  await reopened.waitFor("id:session-ai-model-binding");
  await reopened.press("id:session-ai-model-binding");
  await reopened.press("id:session-ai-model-binding");
  await reopened.waitFor("id:tab-ai-model-binding", { timeout: 8000 });
  expect(reopened.shows("id:ai-panel")).toBe(false);
  await reopened.press("id:ai-toggle");
  await reopened.waitFor("id:ai-panel");
  await reopened.waitUntil(() => reopened.value("id:ai-model-label") === "mock-tool");
  await reopened.press("id:ai-session-btn");
  await reopened.waitFor("id:ai-session-menu");
  // The fresh launch stays an unsent blank composer and is not listed.
  expect(hasText(reopened, "2 个对话")).toBe(true);
  const titles = [1, 2].map((n) => reopened.value(`id:ai-session-title-${n}`));
  const indexA = titles.findIndex((t) => (t ?? "").indexOf("first model") >= 0);
  const indexB = titles.findIndex((t) => (t ?? "").indexOf("new conversation") >= 0);
  expect(indexA).toBeGreaterThanOrEqual(0);
  expect(indexB).toBeGreaterThanOrEqual(0);
  await reopened.press(`id:ai-session-item-${indexA + 1}`);
  await reopened.waitFor("id:ai-session-menu", { state: "gone" });
  await waitForText(reopened, "Mock 回复：second model question");
  expect(reopened.value("id:ai-model-label")).toBe("mock-chat");

  await reopened.press("id:ai-session-btn");
  await reopened.waitFor("id:ai-session-menu");
  // Re-find B dynamically in the recorded history.
  const afterA = [1, 2].map((n) => reopened.value(`id:ai-session-title-${n}`) ?? "");
  const indexBNow = afterA.findIndex((t) => t.indexOf("new conversation") >= 0);
  expect(indexBNow).toBeGreaterThanOrEqual(0);
  await reopened.press(`id:ai-session-item-${indexBNow + 1}`);
  await reopened.waitFor("id:ai-session-menu", { state: "gone" });
  await waitForText(reopened, "Mock 回复：new conversation second");
  expect(reopened.value("id:ai-model-label")).toBe("mock-tool");
});

test("AI streams, runs multi-step commands and follows the active shell tab", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-multi-a");

  // The model requests two commands in sequence and the assistant keeps
  // going after reading each result.
  await sendAIMessage(app, "run-multistep");
  await waitForText(app, "多步任务完成");
  expect(hasText(app, "1 轮 3 步")).toBe(true);
  expect(hasText(app, "cd /tmp")).toBe(true);
  expect(hasText(app, "pwd")).toBe(true);
  expect(hasText(app, "已完成")).toBe(true);
  // Completed command cards collapse command details and output together.
  expect(app.shows("id:ai-cmd-body-*")).toBe(false);

  // A second shell tab gets its own environment and empty conversation.
  await startMockSession(app, "ai-multi-b");
  expect(app.shows("id:ai-empty")).toBe(true);

  // Switching back restores tab A's conversation.
  await app.press("id:tab-ai-multi-a");
  await waitForText(app, "多步任务完成");
  expect(hasText(app, "cd /tmp")).toBe(true);
});

test("AI command output renders bounded inline excerpts and expands without a nested scroller", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-output-inline");

  await sendAIMessage(app, "帮我快速检查一下服务器的健康状况，重点关注磁盘、内存和 nginx。");
  await waitForText(app, "暂时没有发现需要处理的异常");
  await waitIdle(app);
  expect(app.shows("id:ai-cmd-body-*")).toBe(false);

  // Open the nginx command card. Its long output starts as a short excerpt so
  // the reply below keeps its own selectable area.
  await app.press("id:ai-cmd-toggle >> nth=2");
  await app.waitUntil(() => hasText(app, "● nginx.service"));
  expect(hasText(app, "● nginx.service")).toBe(true);
  expect(hasText(app, "Loaded: loaded")).toBe(true);
  expect(hasText(app, "Main PID: 842")).toBe(false);
  expect(app.shows("label:展开输出（12 行）")).toBe(true);
  expect(hasText(app, "展开输出（12 行）")).toBe(true);

  // Native desktop backends drag-select with the mouse. Dragging on the reply
  // below the expanded card must select that reply, never the command output
  // above it. Headless runs have no native text selection, so they skip this
  // assertion (the chip only appears where the platform supports it).
  await app.drag("text:/检查完成/", { x: 100, y: 0 });
  await app.wait(300);
  if (app.shows("id:ai-selection-copy")) {
    await app.press("label:复制选中内容");
    await app.wait(80);
    const selected = app.clipboard() ?? "";
    expect(selected).toContain("运行正常");
    expect(selected).not.toContain("nginx");
  }

  // Expanding shows the rest inline; the reply stays in the transcript.
  await app.press("label:展开输出（12 行）");
  await app.waitUntil(() => hasText(app, "worker process"));
  expect(hasText(app, "Main PID: 842")).toBe(true);
  expect(hasText(app, "CPU: 12ms")).toBe(true);
  expect(hasText(app, "暂时没有发现需要处理的异常")).toBe(true);
  expect(app.shows("label:收起输出")).toBe(true);

  // Copying always copies the complete output, not just the visible excerpt.
  await app.press("label:复制完整命令输出");
  await app.wait(30);
  const copied = app.clipboard() ?? "";
  expect(copied).toContain("CPU: 12ms");
  expect(copied).toContain("nginx: worker process");
  await app.waitFor("id:toast");
  expect(hasText(app, "已复制命令输出")).toBe(true);

  // Collapsing the excerpt again keeps the compact card.
  await app.press("label:收起输出");
  await app.waitUntil(() => !hasText(app, "Main PID: 842"));
  expect(hasText(app, "展开输出（12 行）")).toBe(true);
});

test("command output excerpts are bounded by lines and characters without losing content", () => {
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  const preview = commandOutputPreview(lines.join("\r\n") + "\r\n\r\n");
  expect(preview.totalLines).toBe(20);
  expect(preview.shownLines).toBe(COMMAND_OUTPUT_PREVIEW_LINES);
  expect(preview.omittedLines).toBe(20 - COMMAND_OUTPUT_PREVIEW_LINES);
  expect(preview.truncated).toBe(true);
  expect(preview.text).toBe(lines.slice(0, COMMAND_OUTPUT_PREVIEW_LINES).join("\n"));
  expect(preview.text).not.toContain("line 8");

  // Short outputs are shown whole, including a single line near the limit.
  const short = commandOutputPreview("alpha\nbeta\n");
  expect(short.text).toBe("alpha\nbeta");
  expect(short.truncated).toBe(false);
  expect(short.omittedLines).toBe(0);
  expect(commandOutputPreview("")).toMatchObject({ text: "", totalLines: 0, truncated: false });

  // A single huge line is cut on characters without splitting a surrogate pair.
  const huge = "a".repeat(COMMAND_OUTPUT_PREVIEW_CHARS - 1) + "😀tail";
  const clipped = commandOutputPreview(huge);
  expect(clipped.truncated).toBe(true);
  expect(clipped.shownLines).toBe(1);
  expect(clipped.omittedLines).toBe(0);
  expect(clipped.text.length).toBeLessThanOrEqual(COMMAND_OUTPUT_PREVIEW_CHARS);
  expect(clipped.text.endsWith("a")).toBe(true);

  // The expanded inline excerpt is larger but still bounded; the full output
  // remains available for copying.
  const many = Array.from({ length: COMMAND_OUTPUT_EXPANDED_LINES + 25 }, (_, i) => `row ${i + 1}`);
  const expanded = commandOutputExpanded(many.join("\n"));
  expect(expanded.shownLines).toBe(COMMAND_OUTPUT_EXPANDED_LINES);
  expect(expanded.omittedLines).toBe(25);
  expect(expanded.truncated).toBe(true);
  expect(expanded.text).not.toContain(`row ${COMMAND_OUTPUT_EXPANDED_LINES + 1}`);
  expect(commandOutputExpanded("one\ntwo").text).toBe("one\ntwo");
});

test("AI streams partial responses before the answer completes", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-stream-partial");

  await sendAIMessage(app, "stream-slow");
  await app.waitUntil(() => hasText(app, "第一段"), { timeout: 4000 });
  expect(hasText(app, "第一段第二段")).toBe(false);
  expect(app.shows("id:ai-stop")).toBe(true);
  // 底部统计栏始终保留轮次/Token/上下文，但不显示「AI 正在生成回复…」状态文字。
  expect(app.shows("id:ai-statusbar")).toBe(true);
  expect(app.shows("id:ai-status")).toBe(false);
  expect(hasText(app, "AI 正在生成回复")).toBe(false);
  expect(app.shows("id:ai-stats")).toBe(true);
  expect(app.shows("id:ai-tokens")).toBe(true);
  expect(app.shows("id:ai-context")).toBe(true);
  // The reply being streamed does not offer a whole-message copy button yet.
  expect(app.count("label:复制回答")).toBe(0);
  await waitForText(app, "第一段第二段");
  await waitIdle(app);
  await app.wait(260);
  expect(app.count("label:复制回答")).toBe(1);
});

test("AI token statistics include the system prompt", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-token-stats");

  await sendAIMessage(app, "stream-usage");
  await waitForText(app, "用量回复");
  await waitIdle(app);

  // Draft edits must keep the last response's cache and context percentages.
  const percentages = () => app.texts().filter((text) => /^\d+%$/.test(text)).join(",");
  const reported = percentages();
  expect(reported).toContain("51%");
  expect(reported).toContain("2%");
  await app.type("id:ai-input", "下一条未发送的消息");
  expect(percentages()).toBe(reported);
  await app.clear("id:ai-input");
  expect(percentages()).toBe(reported);

  // The provider reports 2,000 prompt + 12 completion tokens. Its prompt
  // count already covers the system prompt; the popover shows that share as
  // an estimate alongside the other token categories.
  await app.hover("id:ai-tokens");
  await app.waitFor("id:ai-tokens-popover");
  let texts = app.texts();
  expect(texts).toContain("2,012 tok");
  const systemRow = texts.indexOf("其中系统提示词");
  expect(systemRow >= 0).toBe(true);
  expect(texts[systemRow + 1]).toMatch(/^~[0-9][0-9,]* tok$/);
  expect(texts).toContain("1,024 tok");
  expect(texts).toContain("12 tok");

  // The context breakdown attributes a non-zero estimate to the system
  // prompt and tool definitions, with the rest of the provider prompt count
  // shown as conversation messages.
  await app.hover("id:ai-context");
  await app.waitFor("id:ai-context-popover");
  texts = app.texts();
  const contextSystem = texts.indexOf("系统提示词");
  expect(contextSystem >= 0).toBe(true);
  expect(texts[contextSystem + 1]).toMatch(/^~[0-9][0-9.]*K?$/);
  const contextTools = texts.indexOf("工具定义");
  expect(contextTools >= 0).toBe(true);
  expect(texts[contextTools + 1]).toMatch(/^~[0-9][0-9.]*K?$/);
  const contextMessages = texts.indexOf("对话消息");
  expect(contextMessages >= 0).toBe(true);
  expect(texts[contextMessages + 1]).toMatch(/^~[0-9][0-9.]*K?$/);
  expect(texts[contextSystem + 1]).not.toBe("—");

  // 点击胶囊可固定详情；再点一次或点击浮层外关闭，浮层之间可直接切换。
  await app.press("id:ai-context");
  await app.waitFor("id:ai-context-popover");
  await app.press("id:ai-context");
  await app.waitFor("id:ai-context-popover", { state: "gone" });

  await app.press("id:ai-stats");
  await app.waitFor("id:ai-stats-popover");
  await app.press("id:ai-tokens");
  await app.waitFor("id:ai-tokens-popover");
  expect(app.shows("id:ai-stats-popover")).toBe(false);

  await app.press("id:ai-stats-backdrop");
  await app.waitFor("id:ai-tokens-popover", { state: "gone" });
});

test("AI keeps following new replies in a long conversation after scrolling", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-follow");

  // Fill the conversation beyond one viewport. Every new reply must keep the
  // transcript at its end instead of leaving the newest turn below the fold.
  const helloReplies = () => app.texts().filter((t) => t.indexOf("你好，我是 Mock AI") >= 0).length;
  let replies = helloReplies();
  for (let round = 0; round < 10; round += 1) {
    const before = replies;
    await sendAIMessage(app, "stream-hello");
    await app.waitUntil(() => app.value("id:ai-input") === "", { timeout: 2000 });
    await waitIdle(app);
    await app.waitUntil(() => helloReplies() > before, { timeout: 8000 });
    replies = helloReplies();
  }
  // Let the last settled (non-streaming) Markdown layout commit before the
  // transcript is scrolled up through history.
  await app.wait(120);

  // There is no return-to-bottom control in the panel.
  await app.scroll("id:ai-conversation-scroll", -260);
  expect(app.shows("id:ai-follow-bottom")).toBe(false);
  expect(hasText(app, "回到底部")).toBe(false);

  // Sending from the keyboard still accepts the question and automatically
  // follows the new turn; no manual return button is shown at any point.
  await app.press("id:ai-input");
  await app.type("id:ai-input", "stream-hello");
  await app.submit("id:ai-input");
  await app.waitUntil(() => app.value("id:ai-input") === "", { timeout: 2000 });
  await waitIdle(app);
  await app.waitUntil(() => helloReplies() > replies, { timeout: 8000 });
  expect(app.value("id:ai-input")).toBe("");
  expect(app.shows("id:ai-follow-bottom")).toBe(false);
  expect(hasText(app, "回到底部")).toBe(false);

  // Switching to a new shell tab shows its empty conversation; switching
  // back restores tab A's conversation and keeps it pinned to the newest end.
  await startMockSession(app, "ai-follow-b");
  await app.waitFor("id:ai-empty");
  expect(app.shows("id:ai-follow-bottom")).toBe(false);
  await app.press("id:tab-ai-follow");
  await app.waitFor("id:ai-conversation-scroll");
  await waitForText(app, "你好，我是 Mock AI");
  expect(app.shows("id:ai-follow-bottom")).toBe(false);
});

test("AI composer sends with Enter and keeps focus for the next question", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-composer");

  // Type the first question into the composer.
  await app.press("id:ai-input");
  await app.type("id:ai-input", "first question");

  // Enter submits the draft; the input clears and keeps focus so
  // the next question can be typed without clicking the field again.
  await app.keyboard.press("enter");
  await waitForText(app, "Mock 回复");
  await waitIdle(app);
  expect(app.value("id:ai-input")).toBe("");
  // The field kept focus: typing and a hardware Enter send the next turn
  // without pressing the field or the send button again.
  await app.type("id:ai-input", "stream-hello");
  await app.keyboard.press("enter");
  await waitForText(app, "你好，我是 Mock AI");
  await waitIdle(app);
  expect(app.value("id:ai-input")).toBe("");
});

test("AI conversation messages offer copy that writes to the clipboard", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-copy");
  await sendAIMessage(app, "stream-hello");
  await waitForText(app, "你好，我是 Mock AI");
  await waitIdle(app);
  await app.wait(260);

  // Only the complete assistant reply offers a copy button; the user's
  // question has none (arbitrary text is copied from the selection chip).
  expect(app.count("label:复制回答")).toBe(1);
  expect(app.shows("id:ai-copy-m1")).toBe(false);

  // The assistant reply is copied without markup or the streaming caret.
  await app.press("label:复制回答");
  await app.wait(30);
  expect(app.clipboard()).toContain("你好，我是 Mock AI");
  await app.waitFor("id:toast");
  expect(hasText(app, "已复制回答")).toBe(true);
});

test("AI reuses one OpenCode session UUID per conversation and creates a new one for a new conversation", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-open-session-a");
  testAIOpenCodeSessions(true);

  const helloReplies = () => app.texts().filter((t) => t.indexOf("你好，我是 Mock AI") >= 0).length;
  const waitForNextHello = async (seen: () => number): Promise<void> => {
    const before = seen();
    await sendAIMessage(app, "stream-hello");
    await app.waitUntil(() => app.value("id:ai-input") === "", { timeout: 2000 });
    await waitIdle(app);
    await app.waitUntil(() => seen() > before, { timeout: 8000 });
  };

  // Conversation A: two independent turns reuse its UUID.
  await waitForNextHello(helloReplies);
  await waitForNextHello(helloReplies);

  // A multi-step tool task makes three chat completion HTTP requests in the
  // same conversation; all of them must carry A's UUID too.
  await sendAIMessage(app, "run-multistep");
  await waitForText(app, "多步任务完成");
  await waitIdle(app);

  // Conversation B is new: its own UUID, stable across its requests.
  await startMockSession(app, "ai-open-session-b");
  await waitForNextHello(helloReplies);
  await waitForNextHello(helloReplies);

  // Returning to conversation A is the same Agent session, not a new one.
  await app.press("id:tab-ai-open-session-a");
  await app.waitFor("id:ai-conversation-scroll");
  await waitForNextHello(helloReplies);

  const headers = testAIOpenCodeSessions(false);
  expect(headers).toHaveLength(8);
  for (const sessionID of headers) {
    expect(sessionID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  }
  const sessionA = headers[0];
  for (let i = 0; i < 5; i += 1) expect(headers[i]).toBe(sessionA);
  const sessionB = headers[5];
  expect(sessionB === sessionA).toBe(false);
  expect(headers[6]).toBe(sessionB);
  expect(headers[7]).toBe(sessionA);
});

test("cloned tabs open fresh terminals and keep saved history but not the active conversation", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-copy-source");
  testAIOpenCodeSessions(true);

  // Conversation H1 is a finished history entry; H2 is created next and stays
  // the original tab's active conversation.
  await sendAIMessage(app, "shared history one");
  await waitForText(app, "Mock 回复：shared history one");
  await waitIdle(app);
  await app.press("id:ai-session-new");
  await app.waitFor("id:ai-empty");
  await sendAIMessage(app, "original active two");
  await waitForText(app, "Mock 回复：original active two");
  await waitIdle(app);

  // 复制 opens a new tab with its own fresh SSH connection and terminal,
  // not an alias of the original tab's live shell.
  await app.rightClick("id:tab-ai-copy-source");
  await app.waitFor("id:tab-menu-copy");
  await app.press("id:tab-menu-copy");
  await app.waitFor("id:tab-ai-copy-source-2");
  await app.waitFor("id:tab-dot-online-ai-copy-source-2");
  expect(app.shows("id:tab-dot-online-ai-copy-source")).toBe(true);
  expect(app.shows("id:terminal-ai-copy-source")).toBe(true);
  expect(app.shows("id:terminal-ai-copy-source-2")).toBe(true);

  // The cloned tab defaults to both the file panel and the AI panel closed.
  expect(app.shows("id:ai-panel")).toBe(false);
  expect(app.shows("id:file-toolbar")).toBe(false);
  await app.press("id:ai-toggle");
  await app.waitFor("id:ai-panel");

  // The clone starts with its own empty current conversation, not the active
  // H2 used by the original tab.
  expect(app.shows("id:ai-empty")).toBe(true);
  expect(app.shows("id:ai-session-title")).toBe(false);
  expect(app.value("id:ai-input")).toBe("");

  // Shared history is visible: the clone sees H1, while its own blank composer
  // is not listed and H2 remains private to the original tab using it.
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  expect(hasText(app, "1 个对话")).toBe(true);
  let titles = [1].map((n) => app.value(`id:ai-session-title-${n}`) ?? "");
  const sharedRow = titles.findIndex((t) => t.indexOf("shared history") >= 0);
  expect(sharedRow).toBeGreaterThanOrEqual(0);
  expect(titles.some((t) => t.indexOf("original active") >= 0)).toBe(false);
  await app.press(`id:ai-session-item-${sharedRow + 1}`);
  await app.waitFor("id:ai-session-menu", { state: "gone" });
  await waitForText(app, "Mock 回复：shared history one");

  // Switching to the original tab still shows only its own H2 conversation.
  await app.press("id:tab-ai-copy-source");
  await waitForText(app, "Mock 回复：original active two");
  expect(hasText(app, "Mock 回复：shared history one")).toBe(false);

  // Continuing H1 in the clone keeps the original H2 intact, reuses H1's
  // OpenCode session UUID, and leaves the already-created H2 on its own UUID.
  await app.press("id:tab-ai-copy-source-2");
  await waitForText(app, "Mock 回复：shared history one");
  await sendAIMessage(app, "continued in clone");
  await waitForText(app, "Mock 回复：continued in clone");
  await waitIdle(app);
  const headers = testAIOpenCodeSessions(false);
  expect(headers).toHaveLength(3);
  expect(headers[1] === headers[0]).toBe(false);
  expect(headers[2]).toBe(headers[0]);

  // Closing the clone keeps the original tab's connection online. H1 is
  // released back to shared history while H2 stays on the original tab.
  await app.press("id:tab-close-ai-copy-source-2");
  await app.waitFor("id:tab-ai-copy-source-2", { state: "gone" });
  expect(app.shows("id:ai-conversation-scroll")).toBe(true);
  await waitForText(app, "Mock 回复：original active two");
  expect(app.shows("id:tab-dot-online-ai-copy-source")).toBe(true);
  expect(app.shows("id:terminal-ai-copy-source")).toBe(true);
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  expect(hasText(app, "2 个对话")).toBe(true);
  titles = [1, 2].map((n) => app.value(`id:ai-session-title-${n}`) ?? "");
  expect(titles.some((t) => t.indexOf("shared history") >= 0)).toBe(true);
  expect(titles.some((t) => t.indexOf("original active") >= 0)).toBe(true);
});

test("AI conversations keep independent history, drafts and round stats; new, switch and delete work", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-conv-basic");
  testAIOpenCodeSessions(true);

  // A freshly opened app starts on a new empty conversation.
  expect(app.shows("id:ai-session-title")).toBe(false);
  expect(app.shows("id:ai-empty")).toBe(true);
  // Empty conversation keeps the 32px footer slot blank without stats or status text.
  expect(app.shows("id:ai-statusbar")).toBe(true);
  expect(app.shows("id:ai-stats")).toBe(false);
  expect(app.shows("id:ai-tokens")).toBe(false);
  expect(app.shows("id:ai-context")).toBe(false);
  expect(hasText(app, "0 轮 0 步")).toBe(false);

  // The first user message becomes the conversation title automatically.
  await sendAIMessage(app, "first question");
  await waitForText(app, "Mock 回复：first question");
  await waitIdle(app);
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  expect(app.value("id:ai-session-title-1")).toBe("first question");
  await app.press("id:ai-session-backdrop");
  await app.waitFor("id:ai-session-menu", { state: "gone" });
  expect(hasText(app, "1 轮 1 步")).toBe(true);

  // A draft belongs to the conversation it was typed in.
  await app.type("id:ai-input", "draft one");
  expect(app.value("id:ai-input")).toBe("draft one");

  // The history list has a 新建会话 entry; the header + button is present too.
  expect(app.shows("id:ai-session-new")).toBe(true);
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  expect(hasText(app, "1 个对话")).toBe(true);
  expect(app.shows("id:ai-session-item-1")).toBe(true);
  expect(app.shows("id:ai-session-item-2")).toBe(false);
  expect(app.value("id:ai-session-title-1")).toBe("first question");
  await app.press("id:ai-session-menu-new");
  await app.waitFor("id:ai-session-menu", { state: "gone" });

  // The new conversation starts blank with zero rounds; its draft is its own.
  await app.waitFor("id:ai-empty");
  expect(app.shows("id:ai-session-title")).toBe(false);
  expect(app.value("id:ai-input")).toBe("");
  expect(app.shows("id:ai-stats")).toBe(false);
  expect(app.shows("id:ai-tokens")).toBe(false);
  expect(app.shows("id:ai-context")).toBe(false);
  await app.type("id:ai-input", "temp draft");
  expect(app.value("id:ai-input")).toBe("temp draft");

  // Pressing + while already on a blank new conversation does not create another.
  await app.press("id:ai-session-new");
  await app.waitUntil(() => hasText(app, "当前已是新对话"));

  // The blank composer is not a conversation yet: even with a typed draft it
  // is absent from history and does not create a second record.
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  expect(hasText(app, "1 个对话")).toBe(true);
  expect(app.shows("id:ai-session-item-1")).toBe(true);
  expect(app.shows("id:ai-session-item-2")).toBe(false);
  expect(app.value("id:ai-session-title-1")).toBe("first question");
  await app.press("id:ai-session-item-1");
  await app.waitFor("id:ai-session-menu", { state: "gone" });

  // Switching back restores the first conversation's transcript, draft and stats.
  await waitForText(app, "Mock 回复：first question");
  expect(app.shows("id:ai-session-title")).toBe(false);
  expect(app.value("id:ai-input")).toBe("draft one");
  expect(hasText(app, "1 轮 1 步")).toBe(true);
  expect(hasText(app, "Mock 回复：second conversation question")).toBe(false);

  // A new blank composer starts empty; sending its first message creates the
  // second conversation and records it in history.
  await app.press("id:ai-session-new");
  await app.waitFor("id:ai-empty");
  expect(app.value("id:ai-input")).toBe("");
  // A long first message is trimmed with an ellipsis in the title.
  await app.type("id:ai-input", "second conversation question");
  await app.press("id:ai-send");
  await waitForText(app, "Mock 回复：second conversation question");
  await waitIdle(app);
  expect(hasText(app, "1 轮 1 步")).toBe(true);
  expect(hasText(app, "Mock 回复：first question")).toBe(false);

  // The header shows a 历史 button rather than the current conversation title,
  // and the history popover searches conversation names.
  expect(app.shows("id:ai-session-title")).toBe(false);
  expect(hasText(app, "历史")).toBe(true);
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  await app.waitFor("id:ai-session-search");
  expect(app.shows("id:ai-session-item-1")).toBe(true);
  expect(app.shows("id:ai-session-item-2")).toBe(true);
  await app.type("id:ai-session-search", "second");
  await app.waitUntil(() => !app.shows("id:ai-session-item-2"));
  expect(app.value("id:ai-session-title-1")).toBe("second conversat…");
  await app.clear("id:ai-session-search");
  await app.type("id:ai-session-search", "nomatch-xyz");
  await app.waitFor("id:ai-session-no-match");
  expect(app.shows("id:ai-session-item-1")).toBe(false);
  await app.press("id:ai-session-search-clear");
  await app.waitUntil(() => app.shows("id:ai-session-item-2"));

  // Delete the second conversation from the list; the first stays.
  await app.press("id:ai-session-delete-1");
  await app.waitUntil(() => !app.shows("id:ai-session-item-2"));
  expect(hasText(app, "1 个对话")).toBe(true);
  expect(app.value("id:ai-session-title-1")).toBe("first question");

  // The final remaining conversation cannot be deleted.
  await app.press("id:ai-session-delete-1");
  await app.waitUntil(() => hasText(app, "至少保留一个对话"));
  expect(app.shows("id:ai-session-item-1")).toBe(true);

  // Both conversations used their own OpenCode session UUIDs.
  const headers = testAIOpenCodeSessions(false);
  expect(headers).toHaveLength(2);
  expect(headers[1] === headers[0]).toBe(false);
});

test("AI conversation history and drafts survive restarts while each launch starts fresh", async () => {
  const name = "ai-conv-persist";
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, name);
  testAIOpenCodeSessions(true);

  await sendAIMessage(app, "remember this question");
  await waitForText(app, "Mock 回复：remember this question");
  await waitIdle(app);
  await app.type("id:ai-input", "saved draft");
  expect(app.value("id:ai-input")).toBe("saved draft");

  // Reopen the app: each launch begins on a fresh unsent blank composer that
  // is not listed, while the previous recorded conversation remains in history.
  const reopened = await openWide();
  await reopened.waitFor(`id:session-${name}`);
  await reopened.press(`id:session-${name}`);
  await reopened.press(`id:session-${name}`);
  await reopened.waitFor(`id:tab-${name}`, { timeout: 8000 });
  expect(reopened.shows("id:ai-panel")).toBe(false);
  await reopened.press("id:ai-toggle");
  await reopened.waitFor("id:ai-panel");
  await reopened.waitFor("id:ai-empty");
  expect(reopened.shows("id:ai-empty")).toBe(true);
  await reopened.press("id:ai-session-btn");
  await reopened.waitFor("id:ai-session-menu");
  expect(hasText(reopened, "1 个对话")).toBe(true);
  expect(reopened.shows("id:ai-session-item-2")).toBe(false);
  await reopened.press("id:ai-session-item-1");
  await reopened.waitFor("id:ai-session-menu", { state: "gone" });

  // The old transcript, its title, round stats and draft are restored.
  await waitForText(reopened, "Mock 回复：remember this question");
  expect(reopened.shows("id:ai-session-title")).toBe(false);
  expect(reopened.value("id:ai-input")).toBe("saved draft");
  expect(hasText(reopened, "1 轮 1 步")).toBe(true);

  // Switching to another tab starts its own blank current conversation; the
  // restored history is shared, so the old conversation can be resumed in it.
  await reopened.press("id:ai-session-new");
  await reopened.waitFor("id:ai-empty");
  await reopened.type("id:ai-input", "other view draft");
  expect(reopened.value("id:ai-input")).toBe("other view draft");
  await reopened.press(`id:ai-session-btn`);
  await reopened.waitFor("id:ai-session-menu");
  expect(hasText(reopened, "1 个对话")).toBe(true);
  await reopened.press("id:ai-session-backdrop");
  await reopened.waitFor("id:ai-session-menu", { state: "gone" });
  await reopened.press("id:ai-session-btn");
  await reopened.waitFor("id:ai-session-menu");
  await reopened.press("id:ai-session-item-1");
  await reopened.waitFor("id:ai-session-menu", { state: "gone" });
  expect(reopened.shows("id:ai-session-title")).toBe(false);
  await reopened.press("id:ai-session-btn");
  await reopened.waitFor("id:ai-session-menu");
  expect(hasText(reopened, "1 个对话")).toBe(true);
  const historyTitles = [1].map((n) => reopened.value(`id:ai-session-title-${n}`) ?? "");
  const oldRow = historyTitles.findIndex((t) => t.indexOf("remember this") >= 0);
  expect(oldRow).toBeGreaterThanOrEqual(0);
  await reopened.press(`id:ai-session-item-${oldRow + 1}`);
  await reopened.waitFor("id:ai-session-menu", { state: "gone" });
  await waitForText(reopened, "Mock 回复：remember this question");
  expect(reopened.value("id:ai-input")).toBe("saved draft");
  await reopened.clear("id:ai-input");
  await reopened.type("id:ai-input", "second question after restart");
  await reopened.press("id:ai-send");
  await waitForText(reopened, "Mock 回复：second question after restart");
  await waitIdle(reopened);
  expect(hasText(reopened, "2 轮 2 步")).toBe(true);
  // A new conversation in the same tab starts blank without the old transcript.
  await reopened.press("id:ai-session-new");
  await reopened.waitFor("id:ai-empty");
  expect(hasText(reopened, "Mock 回复：remember this question")).toBe(false);

  const headers = testAIOpenCodeSessions(false);
  expect(headers).toHaveLength(2);
  expect(headers[1]).toBe(headers[0]);
});

test("clicking a sidebar connection does not change the AI conversation; switching tabs does", async () => {
  const first = "ai-tab-only-first";
  const second = "ai-tab-only-second";
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, first);
  await sendAIMessage(app, "first tab question");
  await waitForText(app, "Mock 回复：first tab question");
  await waitIdle(app);

  // Creating a second saved connection only selects its sidebar row; opening
  // a tab requires a double click.
  await fillSession(app, { name: second, host: "127.0.0.1", port: "38902", username: "tester", password: "s3cret" });
  await app.press("id:dialog-ok");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.waitFor(`id:session-${second}`);
  expect(app.shows(`id:tab-${second}`)).toBe(false);
  expect(hasText(app, "Mock 回复：first tab question")).toBe(true);

  // Single-clicking the other saved connection changes only the sidebar
  // selection, leaving the visible conversation untouched.
  await app.press(`id:session-${second}`);
  await app.wait(150);
  expect(hasText(app, "Mock 回复：first tab question")).toBe(true);
  expect(hasText(app, "0 个对话")).toBe(false);

  // Opening and activating a tab for it switches the AI conversation.
  await app.press(`id:session-${second}`);
  await app.waitFor(`id:tab-${second}`, { timeout: 8000 });
  // A second connection tab starts with the AI panel closed.
  expect(app.shows("id:ai-panel")).toBe(false);
  await app.press("id:ai-toggle");
  await app.waitFor("id:ai-panel");
  await app.waitFor("id:ai-empty");
  expect(hasText(app, "Mock 回复：first tab question")).toBe(false);

  // Clicking the first connection in the tree again still does not switch;
  // clicking its tab restores the first conversation.
  await app.press(`id:session-${first}`);
  await app.wait(150);
  await app.waitFor("id:ai-empty");
  await app.press(`id:tab-${first}`);
  await waitForText(app, "Mock 回复：first tab question");
});

test("AI unloads an inactive session's history and discards an unowned new conversation", async () => {
  const firstName = "ai-unload-one";
  const secondName = "ai-unload-two";
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, firstName);
  await sendAIMessage(app, "keep across unload");
  await waitForText(app, "Mock 回复：keep across unload");
  await waitIdle(app);

  // A fresh unsent conversation lives only in its tab. Starting another new
  // conversation replaces it, and typing a draft there must not leak into the
  // blank composer shown after the tab closes.
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  await app.press("id:ai-session-new");
  await app.waitFor("id:ai-session-menu", { state: "gone" });
  await app.waitFor("id:ai-empty");
  await app.type("id:ai-input", "draft owned by the closed tab");
  expect(app.value("id:ai-input")).toBe("draft owned by the closed tab");
  await app.press(`id:tab-close-${firstName}`);
  await app.waitFor(`id:tab-${firstName}`, { state: "gone" });
  // With no tab left the AI panel is hidden; its draft disappears with it.
  expect(app.shows("id:ai-panel")).toBe(false);
  expect(app.shows("id:ai-input")).toBe(false);

  // Closing the first tab leaves it with no view, so its parsed history is
  // dropped. Opening a tab for it again reloads the saved conversation.
  await startMockSession(app, secondName);
  await app.waitFor("id:ai-empty");
  expect(app.value("id:ai-input")).toBe("");
  await app.press(`id:session-${firstName}`);
  await app.press(`id:session-${firstName}`);
  await app.waitFor(`id:tab-${firstName}`, { timeout: 8000 });
  if (!app.shows("id:ai-panel")) {
    await app.press("id:ai-toggle");
    await app.waitFor("id:ai-panel");
  }
  await app.waitFor("id:ai-session-btn");
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  expect(hasText(app, "1 个对话")).toBe(true);
  await app.press("id:ai-session-item-1");
  await app.waitFor("id:ai-session-menu", { state: "gone" });
  await waitForText(app, "Mock 回复：keep across unload");
});

test("AI history sorts by last conversation time and loads more in pages within a bounded height", async () => {
  const name = "ai-history-paging";
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, name);
  await waitIdle(app);

  // Seed ten saved conversations for this session with known updatedAt times.
  const sid: string = loadSessions().find((s) => s.name === name)?.id ?? "";
  const base = Date.now() - 120_000;
  const docs = Array.from({ length: 10 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    title: `topic-${String(i + 1).padStart(2, "0")}`,
    entries: [{ id: "e1", kind: "message", role: "user", content: `question ${i + 1}` }],
    draft: "",
    usage: { lastPrompt: 0, totalPrompt: 0, totalCompletion: 0, tokPerSec: 0 },
    chatProvider: "Mock Provider",
    chatModel: "mock-tool",
    agentSessionId: `agent-${i + 1}`,
    messages: [],
    createdAt: base,
    updatedAt: base + i * 1000,
  }));
  saveAIChats(JSON.stringify({ version: 1, sessions: { [sid]: docs } }));

  const reopened = await openWide();
  await reopened.waitFor(`id:session-${name}`);
  await reopened.press(`id:session-${name}`);
  await reopened.press(`id:session-${name}`);
  await reopened.waitFor(`id:tab-${name}`, { timeout: 8000 });
  expect(reopened.shows("id:ai-panel")).toBe(false);
  await reopened.press("id:ai-toggle");
  await reopened.waitFor("id:ai-panel");
  await reopened.waitFor("id:ai-empty");
  await reopened.press("id:ai-session-btn");
  await reopened.waitFor("id:ai-session-menu");
  // The fresh launch stays an unsent blank composer, so only the ten recorded
  // conversations are listed.
  expect(hasText(reopened, "10 个对话")).toBe(true);
  // Newest recorded conversations first (updatedAt descending).
  expect(reopened.value("id:ai-session-title-1")).toBe("topic-10");
  expect(reopened.value("id:ai-session-title-2")).toBe("topic-09");
  expect(reopened.value("id:ai-session-title-3")).toBe("topic-08");
  expect(reopened.shows("id:ai-session-item-8")).toBe(true);
  expect(reopened.shows("id:ai-session-item-9")).toBe(false);
  expect(reopened.shows("id:ai-session-load-more")).toBe(true);
  expect(hasText(reopened, "加载更多（还有 2 个）")).toBe(true);

  // One more page of 8 brings the remaining 2 conversations into view.
  await reopened.press("id:ai-session-load-more");
  await reopened.waitUntil(() => reopened.shows("id:ai-session-item-10"));
  expect(reopened.value("id:ai-session-title-8")).toBe("topic-03");
  expect(reopened.value("id:ai-session-title-9")).toBe("topic-02");
  expect(reopened.value("id:ai-session-title-10")).toBe("topic-01");
  expect(reopened.shows("id:ai-session-load-more")).toBe(false);
});

test("AI long conversations keep a bounded transcript window and load older pages on demand", async () => {
  const name = "ai-window-paging";
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, name);
  await waitIdle(app);

  // Seed one long saved conversation with 100 entries and the matching model
  // context. The reopened app must decrypt only the newest bounded window.
  const sid: string = loadSessions().find((s) => s.name === name)?.id ?? "";
  const entries = Array.from({ length: 100 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    kind: "message",
    role: i % 2 === 0 ? "user" : "assistant",
    content: `long-message-${String(i).padStart(3, "0")}`,
  }));
  const messages = entries.map((e) => ({ role: e.role, content: e.content }));
  const base = Date.now() - 60_000;
  const docs = [
    {
      id: "00000000-0000-4000-8000-000000000201",
      title: "window-long",
      entries,
      draft: "",
      usage: { lastPrompt: 0, lastCompletion: 0, lastCached: 0, lastSystemPromptTokens: 0, lastToolDefinitionTokens: 0, tokPerSec: 0, totalPrompt: 0, totalCompletion: 0, totalCached: 0, totalSystemPromptTokens: 0, estimated: false },
      chatProvider: "",
      chatModel: "",
      agentSessionId: "agent-window",
      messages,
      createdAt: base,
      updatedAt: base + 1000,
    },
    {
      id: "00000000-0000-4000-8000-000000000202",
      title: "interrupted-window",
      entries: [entries[0], ...entries.slice(1, 41).map((e) => ({ ...e, role: "assistant", content: "", streaming: true }))],
      messages: [],
      createdAt: base,
      updatedAt: base,
    },
  ];
  saveAIChats(JSON.stringify({ version: 1, sessions: { [sid]: docs } }));

  const reopened = await openWide();
  await reopened.waitFor(`id:session-${name}`);
  await reopened.press(`id:session-${name}`);
  await reopened.press(`id:session-${name}`);
  await reopened.waitFor(`id:tab-${name}`, { timeout: 8000 });
  expect(reopened.shows("id:ai-panel")).toBe(false);
  await reopened.press("id:ai-toggle");
  await reopened.waitFor("id:ai-panel");
  await reopened.waitFor("id:ai-empty");
  await reopened.press("id:ai-session-btn");
  await reopened.waitFor("id:ai-session-menu");
  await reopened.press("id:ai-session-item-1");
  await reopened.waitFor("id:ai-session-menu", { state: "gone" });
  await waitForText(reopened, "long-message-099");

  // Only the newest 40 entries are resident/rendered; the full totals survive
  // in the small metadata so stats stay accurate.
  expect(hasText(reopened, "long-message-060")).toBe(true);
  expect(hasText(reopened, "long-message-099")).toBe(true);
  expect(hasText(reopened, "long-message-059")).toBe(false);
  expect(hasText(reopened, "long-message-000")).toBe(false);
  expect(reopened.shows("id:ai-load-older")).toBe(true);
  expect(hasText(reopened, "加载更早消息（还有 60 条）")).toBe(true);
  expect(hasText(reopened, "50 轮 0 步")).toBe(true);

  // Scroll up and click: one earlier page (20..59) replaces the live view.
  await reopened.scroll("id:ai-conversation-scroll", -5000);
  await reopened.press("id:ai-load-older");
  await reopened.waitFor("id:ai-history-status");
  await waitForText(reopened, "long-message-020");
  expect(hasText(reopened, "long-message-059")).toBe(true);
  expect(hasText(reopened, "long-message-060")).toBe(false);
  expect(hasText(reopened, "long-message-019")).toBe(false);
  expect(hasText(reopened, "正在查看历史消息（第 21–60 条 / 共 100 条）")).toBe(true);
  expect(reopened.shows("id:ai-back-to-latest")).toBe(true);
  expect(hasText(reopened, "加载更早消息（还有 20 条）")).toBe(true);
  expect(hasText(reopened, "50 轮 0 步")).toBe(true);

  // The next page reaches the earliest entries; the older button disappears.
  await reopened.scroll("id:ai-conversation-scroll", -5000);
  await reopened.press("id:ai-load-older");
  await waitForText(reopened, "long-message-000");
  expect(hasText(reopened, "long-message-019")).toBe(true);
  expect(hasText(reopened, "long-message-020")).toBe(false);
  expect(hasText(reopened, "正在查看历史消息（第 1–20 条 / 共 100 条）")).toBe(true);
  expect(reopened.shows("id:ai-load-older")).toBe(false);
  expect(reopened.shows("id:ai-history-earliest")).toBe(true);

  // Returning to the latest conversation restores only the bounded live tail.
  await reopened.press("id:ai-back-to-latest");
  await reopened.waitUntil(() => reopened.shows("id:ai-conversation-scroll") && hasText(reopened, "long-message-099"));
  expect(hasText(reopened, "long-message-060")).toBe(true);
  expect(hasText(reopened, "long-message-059")).toBe(false);
  expect(reopened.shows("id:ai-history-status")).toBe(false);
  expect(reopened.shows("id:ai-history-earliest")).toBe(false);
  expect(hasText(reopened, "加载更早消息（还有 60 条）")).toBe(true);

  // Starting a new conversation in the tab shows a blank composer; resuming
  // the long conversation from history lets us continue it.
  await reopened.press("id:ai-session-new");
  await reopened.waitFor("id:ai-empty");
  await reopened.press("id:ai-session-btn");
  await reopened.waitFor("id:ai-session-menu");
  await reopened.press("id:ai-session-item-1");
  await reopened.waitFor("id:ai-session-menu", { state: "gone" });
  await waitForText(reopened, "long-message-099");
  await reopened.type("id:ai-input", "after-window");
  await reopened.press("id:ai-send");
  await waitForText(reopened, "Mock 回复：after-window");
  await waitIdle(reopened);
  expect(hasText(reopened, "51 轮 1 步")).toBe(true);
  expect(hasText(reopened, "long-message-000")).toBe(false);
  expect(hasText(reopened, "加载更早消息（还有 62 条）")).toBe(true);
  const raw = loadAIChats();
  const saved = JSON.parse(raw).sessions?.[sid]?.find((c: any) => c.id === "00000000-0000-4000-8000-000000000201");
  expect(saved.entries).toHaveLength(102);
  expect(saved.entries[0].content).toBe("long-message-000");
  expect(saved.entries[99].content).toBe("long-message-099");
  expect(saved.entries[100].content).toBe("after-window");
  expect(saved.messages).toHaveLength(102);
  expect(saved.messages[100].content).toBe("after-window");

  // A page of interrupted replies must not hide navigation to the question.
  await reopened.press("id:ai-session-btn");
  await reopened.waitFor("id:ai-session-menu");
  await reopened.press("text:interrupted-window");
  await reopened.waitFor("id:ai-session-menu", { state: "gone" });
  await waitForText(reopened, "已停止生成");
  await reopened.scroll("id:ai-conversation-scroll", -5000);
  await reopened.press("id:ai-load-older");
  await waitForText(reopened, "long-message-000");
  expect(hasText(reopened, "正在查看历史消息（第 1–1 条 / 共 41 条）")).toBe(true);
  await reopened.press("id:ai-back-to-latest");
  await waitForText(reopened, "已停止生成");
});

test("AI creates and writes a conversation only after its first record", async () => {
  const name = "ai-lazy-create";
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, name);

  const sid: string = loadSessions().find((s) => s.name === name)?.id ?? "";
  const stored = () => {
    const raw = loadAIChats();
    const doc = raw ? JSON.parse(raw) : { sessions: {} };
    return doc.sessions?.[sid] ?? [];
  };
  expect(stored()).toHaveLength(0);

  // A fresh blank composer has no history entry and nothing on disk.
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  expect(hasText(app, "0 个对话")).toBe(true);
  await app.waitFor("id:ai-session-empty");
  expect(hasText(app, "暂无历史对话")).toBe(true);
  expect(app.shows("id:ai-session-item-1")).toBe(false);
  expect(app.shows("id:ai-session-load-more")).toBe(false);
  await app.press("id:ai-session-backdrop");
  await app.waitFor("id:ai-session-menu", { state: "gone" });

  // Typing a draft does not create, list or write a conversation.
  await app.type("id:ai-input", "unsent draft only");
  expect(app.value("id:ai-input")).toBe("unsent draft only");
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  expect(hasText(app, "0 个对话")).toBe(true);
  await app.waitFor("id:ai-session-empty");
  expect(app.shows("id:ai-session-item-1")).toBe(false);
  expect(stored()).toHaveLength(0);
  await app.press("id:ai-session-backdrop");
  await app.waitFor("id:ai-session-menu", { state: "gone" });

  // Sending the first message produces a record: now it is created, written
  // to file and shown in history.
  await sendAIMessage(app, "lazy record");
  await waitForText(app, "Mock 回复：lazy record");
  await waitIdle(app);
  expect(stored()).toHaveLength(1);
  expect(stored()[0].title).toBe("lazy record");
  expect(stored()[0].entries.length).toBeGreaterThanOrEqual(2);
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  expect(hasText(app, "1 个对话")).toBe(true);
  expect(app.value("id:ai-session-title-1")).toBe("lazy record");
  await app.press("id:ai-session-backdrop");
  await app.waitFor("id:ai-session-menu", { state: "gone" });

  // The next new conversation starts blank again and is neither listed nor
  // written while it only holds an unsent draft.
  await app.press("id:ai-session-new");
  await app.waitFor("id:ai-empty");
  await app.type("id:ai-input", "second unsent draft");
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  expect(hasText(app, "1 个对话")).toBe(true);
  expect(app.value("id:ai-session-title-1")).toBe("lazy record");
  expect(app.shows("id:ai-session-item-2")).toBe(false);
  expect(stored()).toHaveLength(1);
});

test("AI replies stay in their original conversation after switching away while waiting", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-conv-async");

  // Start a slow stream, then switch to a new conversation before it finishes.
  await sendAIMessage(app, "stream-slow");
  await waitForText(app, "第一段");
  await app.press("id:ai-session-new");
  await app.waitFor("id:ai-empty");
  expect(app.shows("id:ai-session-title")).toBe(false);
  expect(app.shows("id:ai-stats")).toBe(false);
  expect(app.shows("id:ai-tokens")).toBe(false);
  expect(app.shows("id:ai-context")).toBe(false);

  // Enough time passes for the original stream to finish.
  await app.wait(1600);
  // The visible new conversation stays empty; the reply was not appended here.
  expect(app.shows("id:ai-empty")).toBe(true);
  expect(hasText(app, "第一段第二段")).toBe(false);
  expect(app.shows("id:ai-stats")).toBe(false);
  expect(app.shows("id:ai-tokens")).toBe(false);
  expect(app.shows("id:ai-context")).toBe(false);

  // The finished reply lives in the original conversation only.
  await app.press("id:ai-session-btn");
  await app.waitFor("id:ai-session-menu");
  // The unsent blank composer is not listed; only the recorded conversation is.
  expect(hasText(app, "1 个对话")).toBe(true);
  await app.press("id:ai-session-item-1");
  await app.waitFor("id:ai-session-menu", { state: "gone" });
  await waitForText(app, "第一段第二段");
  await waitIdle(app);
  expect(hasText(app, "1 轮 1 步")).toBe(true);

  // A fresh composer still starts blank after the reply completed elsewhere.
  await app.press("id:ai-session-new");
  await app.waitFor("id:ai-empty");
  expect(hasText(app, "第一段第二段")).toBe(false);
});

test("AI renders GFM markdown replies", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-markdown");

  await sendAIMessage(app, "stream-markdown");
  await waitForText(app, "服务状态");
  await waitForText(app, "open-ai-canvas");
  await waitIdle(app);

  // Headings, emphasis, lists, tasks, tables, quotes and code blocks render
  // as formatted content rather than raw Markdown markers.
  expect(hasText(app, "服务状态")).toBe(true);
  expect(hasText(app, "正常运行")).toBe(true);
  expect(hasText(app, "已完成任务")).toBe(true);
  expect(hasText(app, "67334584a68a68b5")).toBe(true);
  expect(hasText(app, "注意：仅测试数据。")).toBe(true);
  expect(hasText(app, "echo ok")).toBe(true);
  expect(hasText(app, "# 服务状态")).toBe(false);
  expect(hasText(app, "**正常**")).toBe(false);
  expect(hasText(app, "| 服务 |")).toBe(false);
  expect(hasText(app, "```bash")).toBe(false);

  // Links (inline, HTML, table, reference-style and angle-bracket autolinks)
  // render as clickable labels instead of raw Markdown source.
  expect(hasText(app, "文档")).toBe(true);
  expect(hasText(app, "HTML 链接")).toBe(true);
  expect(hasText(app, "表格链接")).toBe(true);
  expect(hasText(app, "参考链接")).toBe(true);
  expect(hasText(app, "https://auto.example")).toBe(true);
  expect(hasText(app, "[文档](https://example.com)")).toBe(false);
  expect(hasText(app, "[ref]: https://reference.example")).toBe(false);
});

test("AI renders the complete last line of a long streamed report", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-long-report");

  // The mock streams a long multi-paragraph answer in small chunks, so the
  // Markdown view is repeatedly re-laid out while the panel follows the end.
  await sendAIMessage(app, "stream-report");
  await waitForText(app, "给出结论。");
  await waitIdle(app);
  expect(hasText(app, "我会按顺序继续排查并给出结论。")).toBe(true);

  // The answer is settled as a normal, non-streaming Markdown document, and
  // growing the composer (which shortens the transcript viewport) keeps it
  // pinned to the bottom rather than covering the final lines.
  await app.press("id:ai-input");
  await app.type("id:ai-input", "请继续查看每个容器的详细指标、镜像版本和最近一次重启时间，并整理成一份完整报告。");
  await app.waitUntil(() => app.shows("id:ai-input") && app.value("id:ai-input") !== "");
  expect(hasText(app, "给出结论。")).toBe(true);
});

test("AI execution settings configure max steps, dev/null handling and blacklist", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");

  // The execution settings page has defaults: 20 steps and the built-in
  // dangerous command blacklist. Shell redirections are always confirmed.
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-exec");
  await app.waitFor("id:ai-exec-page");
  expect(app.value("id:ai-max-steps")).toBe("20");
  expect(app.value("id:ai-command-timeout")).toBe("60");
  expect(app.shows("id:ai-blacklist-item-rm")).toBe(true);
  expect(app.shows("id:ai-blacklist-item-sudo")).toBe(true);
  expect(app.shows("id:ai-blacklist-item-docker")).toBe(false);

  // Invalid step counts are rejected without closing the dialog.
  await app.clear("id:ai-max-steps");
  await app.type("id:ai-max-steps", "0");
  await app.press("id:ai-save");
  await app.waitFor("id:ai-exec-error");
  expect(app.shows("id:ai-config-dialog")).toBe(true);
  await app.clear("id:ai-max-steps");
  await app.type("id:ai-max-steps", "20");
  await app.clear("id:ai-command-timeout");
  await app.type("id:ai-command-timeout", "0");
  await app.press("id:ai-save");
  await app.waitFor("id:ai-exec-error");
  expect(app.shows("id:ai-config-dialog")).toBe(true);
  expect(hasText(app, "命令执行超时必须")).toBe(true);

  // Set 2 steps and add a wildcard blacklist entry, then test add/remove.
  await app.clear("id:ai-max-steps");
  await app.type("id:ai-max-steps", "2");
  await app.clear("id:ai-command-timeout");
  await app.type("id:ai-command-timeout", "45");
  await app.clear("id:ai-blacklist-input");
  await app.type("id:ai-blacklist-input", "docker*");
  await app.press("id:ai-blacklist-add");
  await app.waitFor("id:ai-blacklist-item-docker*");
  await app.clear("id:ai-blacklist-input");
  await app.type("id:ai-blacklist-input", "watch*");
  await app.press("id:ai-blacklist-add");
  await app.scroll("id:ai-blacklist-list", 1000);
  await app.waitFor("id:ai-blacklist-item-watch*");
  await app.press("id:ai-blacklist-remove-watch*");
  await app.waitUntil(() => !app.shows("id:ai-blacklist-item-watch*"));
  await app.press("id:ai-save");
  expect(app.shows("id:ai-config-dialog")).toBe(true);
  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });

  // The configured step limit stops the multi-step run early.
  await startMockSession(app, "ai-settings");
  await sendAIMessage(app, "run-multistep");
  await waitForText(app, "已达到最大自动执行步数（2 步）");
  expect(hasText(app, "多步任务完成")).toBe(false);
  expect(hasText(app, "1 轮 2 步")).toBe(true);
  await waitIdle(app);

  // A blacklisted command requires confirmation.
  await sendAIMessage(app, "run-docker");
  await app.waitFor("id:ai-confirm-cancel");
  await app.press("id:ai-confirm-cancel");
  await waitForText(app, "已取消执行 docker 命令。");
  await waitIdle(app);

  // A redirection explicitly targeting /dev/null is recognized as safe and
  // does not require confirmation.
  await sendAIMessage(app, "run-devnull");
  await waitForText(app, "devnull 命令已执行完成。");
  expect(app.shows("id:ai-confirm-ok")).toBe(false);
  await waitIdle(app);

  // Settings survive a restart; restore defaults for the other tests.
  const reopened = await openWide();
  await reopened.waitFor("id:terminal-empty");
  expect(reopened.shows("id:ai-panel")).toBe(false);
  await reopened.press("id:open-settings");
  await reopened.waitFor("id:ai-config-dialog");
  await reopened.press("id:ai-tab-exec");
  await reopened.waitFor("id:ai-exec-page");
  expect(reopened.value("id:ai-max-steps")).toBe("2");
  expect(reopened.value("id:ai-command-timeout")).toBe("45");
  expect(reopened.shows("id:ai-blacklist-item-docker*")).toBe(true);
  await reopened.clear("id:ai-max-steps");
  await reopened.type("id:ai-max-steps", "20");
  await reopened.clear("id:ai-command-timeout");
  await reopened.type("id:ai-command-timeout", "60");
  await reopened.press("id:ai-blacklist-remove-docker*");
  await reopened.waitUntil(() => !reopened.shows("id:ai-blacklist-item-docker*"));
  await reopened.press("id:ai-save");
  expect(reopened.shows("id:ai-config-dialog")).toBe(true);
  await reopened.press("id:ai-config-close");
  await reopened.waitFor("id:ai-config-dialog", { state: "gone" });
});

test("AI dangerous commands require confirmation and never run when cancelled", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-danger");

  await sendAIMessage(app, "run-danger");
  await app.waitFor("id:ai-confirm-ok");
  expect(hasText(app, "rm -rf /tmp/ai-danger")).toBe(true);
  expect(hasText(app, "可能删除文件或目录")).toBe(true);
  expect(hasText(app, "主机：127.0.0.1")).toBe(true);
  expect(hasText(app, "目录：")).toBe(true);
  expect(app.shows("id:ai-confirm-ok")).toBe(true);

  // Deny: the command entry is marked denied and nothing was executed.
  await app.press("id:ai-confirm-cancel");
  await waitForText(app, "已取消执行");
  await waitIdle(app);
  expect(hasText(app, "已拒绝")).toBe(true);
  expect(hasText(app, "removed")).toBe(false);

  // Allow: now the command executes and its result returns to the AI.
  await sendAIMessage(app, "run-danger");
  await app.waitFor("id:ai-confirm-ok");
  await app.press("id:ai-confirm-ok");
  await waitForText(app, "删除命令已执行完成");
  await waitIdle(app);
  // Completed command cards collapse the command and result together.
  expect(hasText(app, "removed")).toBe(false);
  await app.press("id:ai-cmd-toggle >> nth=1");
  await waitForText(app, "removed");
  expect(hasText(app, "删除命令已执行完成")).toBe(true);

  // Full access mode skips the risk check and runs the command directly.
  await app.press("id:ai-execution-mode");
  await app.waitFor("id:ai-execution-mode-option-full");
  await app.press("id:ai-execution-mode-option-full");
  await sendAIMessage(app, "run-danger");
  await app.waitUntil(() => hasText(app, "删除命令已执行完成"), { timeout: 8000 });
  await waitIdle(app);
  expect(app.shows("id:ai-confirm-dialog")).toBe(false);
  expect(app.shows("id:ai-confirm-ok")).toBe(false);

  // Turning it off restores confirmation for dangerous commands.
  await app.press("id:ai-execution-mode");
  await app.waitFor("id:ai-execution-mode-option-auto");
  await app.press("id:ai-execution-mode-option-auto");
  await sendAIMessage(app, "run-danger");
  await app.waitFor("id:ai-confirm-cancel");
  await app.press("id:ai-confirm-cancel");
});

test("manual approval mode asks before every command including safe ones", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-ask-mode");

  await app.press("id:ai-execution-mode");
  await app.waitFor("id:ai-execution-mode-option-ask");
  await app.press("id:ai-execution-mode-option-ask");
  await sendAIMessage(app, "run-safe");
  await app.waitFor("id:ai-confirm-ok");
  expect(hasText(app, "echo ai-safe")).toBe(true);
  expect(hasText(app, "当前为手动确认模式")).toBe(true);
  await app.press("id:ai-confirm-cancel");
  await waitForText(app, "已取消执行");
  await waitIdle(app);
  expect(app.shows("id:ai-confirm-ok")).toBe(false);
});

test("AI stops a running command and stays usable afterwards", async () => {
  const app = await openWide();
  await configureMockAI(app, "mock-tool");
  await startMockSession(app, "ai-stop");

  await sendAIMessage(app, "run-sleep");
  await waitForText(app, "sleep 100");
  // While streaming, the composer's send button is the stop button.
  expect(hasText(app, "执行中")).toBe(true);
  expect(app.shows("id:ai-stop")).toBe(true);
  await app.press("id:ai-stop");
  await app.waitUntil(() => hasText(app, "已停止"), { timeout: 8000 });

  // The panel accepts the next message after the stop.
  await sendAIMessage(app, "stream-hello");
  await waitForText(app, "你好，我是 Mock AI");
  await waitIdle(app);
});

test("appearance settings keep only display mode", async () => {
  const app = await openWide();
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.wait(320);
  // Settings opens on the appearance tab by default.
  await app.waitFor("id:appearance-page");
  expect(app.shows("id:ai-provider")).toBe(false);
  // Navigation is a flat list of pages: no 通用 / 安全 / 其他 group headings.
  expect(app.texts().filter((t) => t === "通用").length).toBe(1);
  expect(app.texts().filter((t) => t === "安全").length).toBe(0);
  expect(app.texts().filter((t) => t === "其他").length).toBe(0);

  // Defaults to dark; the old configurable primary/accent colour is gone.
  expect(app.shows("id:appearance-mode-dark-check")).toBe(true);
  expect(app.shows("id:appearance-accent-blue")).toBe(false);
  expect(app.shows("id:appearance-accent-amber")).toBe(false);
  expect(hasText(app, "强调色")).toBe(false);
  expect(hasText(app, "主色调")).toBe(false);
  expect(hasText(app, "当前：钢蓝")).toBe(false);

  // Theme families, transparency/glass, global accent and reduced motion are gone.
  expect(app.shows("id:appearance-theme-btn")).toBe(false);
  expect(app.shows("id:appearance-glass")).toBe(false);
  expect(app.shows("id:appearance-global-accent")).toBe(false);
  expect(app.shows("id:appearance-reduce-motion")).toBe(false);
  expect(hasText(app, "毛玻璃")).toBe(false);
  expect(hasText(app, "动态效果")).toBe(false);

  // Switch appearance mode to light and back to dark.
  await app.press("id:appearance-mode-light");
  await app.waitFor("id:appearance-mode-light-check");
  expect(JSON.parse(app.storage()["foxshell.appearance"] ?? "{}")).toEqual({ mode: "light" });
  await app.press("id:appearance-mode-dark");
  await app.waitFor("id:appearance-mode-dark-check");

  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });
  // With no connection tab open the AI panel stays hidden.
  expect(app.shows("id:ai-panel")).toBe(false);

  // The title-bar quick switch toggles light/dark and persists the mode.
  await app.press("id:titlebar-theme-toggle");
  await app.wait(60);
  expect(JSON.parse(app.storage()["foxshell.appearance"] ?? "{}").mode).toBe("light");
  await app.press("id:titlebar-theme-toggle");
  await app.wait(60);
  expect(JSON.parse(app.storage()["foxshell.appearance"] ?? "{}").mode).toBe("dark");
  expect(JSON.parse(app.storage()["foxshell.appearance"] ?? "{}").accent).toBeUndefined();
});

test("general settings pick a terminal font from installed fonts for the current system", async () => {
  const installed = JSON.parse(String(listTerminalFonts())) as Array<{ name: string; monospace?: boolean }>;
  expect(Array.isArray(installed)).toBe(true);
  const baseline = {
    windows: { family: "Consolas", size: 14.5 },
    macos: { family: "monospace", size: 14.5 },
  };
  setTerminalFont(JSON.stringify(baseline));

  const app = await openWide();
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");

  // Terminal fonts live in 通用 (the default page); there is no Windows/macOS
  // switcher because the page always edits the running system's slot.
  await app.waitFor("id:appearance-page");
  await app.waitFor("id:terminal-font-section");
  expect(app.shows("id:terminal-font-os-windows")).toBe(false);
  expect(app.shows("id:terminal-font-os-macos")).toBe(false);
  await app.press("id:ai-tab-terminal-appearance");
  await app.waitFor("id:terminal-appearance-page");
  expect(app.shows("id:terminal-font-section")).toBe(false);
  await app.press("id:ai-tab-appearance");
  await app.waitFor("id:appearance-page");
  await app.waitFor("id:terminal-font-section");

  const isAscii = (text: string) => /^[\x20-\x7E]+$/.test(text);
  const target =
    [...installed].reverse().find((f) => !f.monospace && isAscii(f.name)) ??
    [...installed].reverse().find((f) => isAscii(f.name)) ??
    installed[0];
  if (target) {
    const other = [...installed]
      .reverse()
      .find((f) => f.name !== target.name && !f.name.toLowerCase().includes(target.name.toLowerCase()));
    await app.press("id:terminal-font-family");

    // Filtering is local and case-insensitive; a query with no matches shows
    // the empty state, and clearing restores the installed list.
    await app.type("label:筛选字体…", "zzz-no-such-font-zzz");
    await app.waitUntil(() => hasText(app, "没有匹配的字体"));
    await app.clear("label:筛选字体…");
    await app.type("label:筛选字体…", target.name);
    const targetID = `id:terminal-font-option-${uiKey(target.name, "font")}`;
    await app.waitFor(targetID);
    if (other) {
      const otherID = `id:terminal-font-option-${uiKey(other.name, "font")}`;
      await app.waitUntil(() => !app.shows(otherID));
    }
    await app.wait(100);

    await app.press(targetID);
    await app.waitFor(targetID, { state: "gone" });
    expect(hasText(app, target.name)).toBe(true);
  } else {
    await app.press("id:terminal-font-family");
    await app.type("label:筛选字体…", "zzz-no-such-font-zzz");
    await app.waitUntil(() => hasText(app, "未获取到系统已安装字体"));
    await app.keyboard.press("escape");
  }

  await app.clear("id:terminal-font-size");
  await app.type("id:terminal-font-size", "16");
  await app.press("id:ai-save");
  await app.waitFor("id:toast");
  expect(hasText(app, "终端字体设置已保存")).toBe(true);

  const saved = JSON.parse(String(getTerminalFont()));
  const slot = saved.windows.size === 16 ? "windows" : "macos";
  expect(saved[slot].size).toBe(16);
  if (target) expect(saved[slot].family).toBe(target.name);
  const otherSlot = slot === "windows" ? "macos" : "windows";
  expect(saved[otherSlot]).toEqual(baseline[otherSlot]);

  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });
  setTerminalFont(JSON.stringify(baseline));
});

test("sync scope persists and restore scope is chosen independently", async () => {
  saveSyncConfig({
    provider: "webdav",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: testWebDAVURL(),
    webDAVUsername: "dav-user",
    webDAVPassword: "dav-app-password",
    password: "webdav-sync-password",
    skipMerge: true,
    scope: { sessions: true, keys: true, models: true },
  });
  const app = await openWide();
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-sync");
  await app.waitFor("id:sync-scope-row");
  expect(app.shows("id:sync-scope-sessions")).toBe(true);
  expect(app.shows("id:sync-scope-keys")).toBe(true);
  expect(app.shows("id:sync-scope-models")).toBe(true);
  await app.press("id:sync-scope-models");
  await app.press("id:ai-save");
  await app.waitUntil(() => loadSyncConfig()?.scope?.models === false);
  expect(loadSyncConfig()?.scope).toEqual({ sessions: true, keys: true, models: false });

  // A restore dialog resets to all three, regardless of the sync scope.
  await app.waitUntil(() => app.texts().some((t) => /^20\d{6}-\d{6}\.\d{3}Z$/.test(t)), { timeout: 8000 });
  const firstVersion = app.texts().find((t) => /^20\d{6}-\d{6}\.\d{3}Z$/.test(t)) ?? "";
  await app.press(`id:version-rollback-${firstVersion}`);
  await app.waitFor("id:restore-scope-picker");
  expect(app.shows("id:restore-scope-sessions")).toBe(true);
  expect(app.shows("id:restore-scope-keys")).toBe(true);
  expect(app.shows("id:restore-scope-models")).toBe(true);
  await app.press("id:restore-scope-cancel");
  await app.waitFor("id:restore-scope-picker", { state: "gone" });

  saveSyncConfig({
    provider: "github",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: "",
    webDAVUsername: "",
    webDAVPassword: "",
    password: "",
    skipMerge: false,
    scope: { sessions: true, keys: true, models: true },
  });
});

test("execution mode setting applies to new conversations only", async () => {
  const app = await openWide();
  await startMockSession(app, "ai-exec-default");
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-exec");
  await app.waitFor("id:ai-execution-mode-default");
  await app.press("id:ai-execution-mode-default");
  await app.waitFor("id:ai-execution-mode-default-option-ask");
  await app.press("id:ai-execution-mode-default-option-ask");
  expect(hasText(app, "Ask for Approval")).toBe(true);
  await app.press("id:ai-save");
  await app.waitUntil(() => loadAIConfig()?.executionMode === "ask");
  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });

  await app.press("id:ai-session-new");
  expect(hasText(app, "开始新的对话")).toBe(true);
  saveAIConfig({ ...loadAIConfig(), executionMode: "auto" });
});

test("terminal schemes export as portable JSON and reject invalid files", async () => {
  const builtins = terminalAppearance.schemes().filter((s) => s.builtin);
  const darkClassics = builtins.filter((s) => s.tone === "dark");
  const lightClassics = builtins.filter((s) => s.tone === "light");
  expect(darkClassics.length).toBeGreaterThanOrEqual(5);
  expect(lightClassics.length).toBeGreaterThanOrEqual(5);
  expect(new Set(builtins.map((s) => s.id)).size).toBe(builtins.length);
  expect(new Set(builtins.map((s) => s.name)).size).toBe(builtins.length);
  expect(builtins.some((s) => s.name.indexOf("默认") >= 0)).toBe(false);
  for (const name of ["Xterm", "Solarized Dark", "Dracula", "Monokai Classic", "One Dark", "Nord", "Gruvbox Dark"]) {
    expect(darkClassics.some((s) => s.name === name)).toBe(true);
  }
  for (const name of ["GitHub Light", "Solarized Light", "One Light", "One Half Light", "Tomorrow", "Gruvbox Light"]) {
    expect(lightClassics.some((s) => s.name === name)).toBe(true);
  }
  expect(terminalAppearance.scheme(LIGHT_DEFAULT_ID)?.name).toBe("GitHub Light");
  for (const classic of builtins) {
    expect(classic.palette.length).toBe(16);
    expect(classic.palette.every((c) => normalizeHexColor(c) === c)).toBe(true);
    expect(cloneSchemeData(classic).palette).toEqual(classic.palette);
  }

  const builtin = terminalAppearance.scheme(XSHELL_XTERM2_ID)!;
  const data = cloneSchemeData(builtin, "Ocean Theme");
  expect(data.background).toBe("#000000");
  expect(data.palette[4]).toBe("#50beff");
  expect(normalizeHexColor(" #A1B2C3 ")).toBe("#a1b2c3");
  expect(normalizeHexColor("#12345")).toBe(null);
  expect(normalizeHexColor("not-a-color")).toBe(null);

  const exported = serializeTerminalScheme({ ...data, id: "custom-test", builtin: false });
  expect(exported).toContain('"format": "foxshell-terminal-scheme"');
  expect(exported).toContain('"version": 1');
  expect(parseTerminalScheme(exported)).toEqual(data);

  const invalid = [
    "not json",
    JSON.stringify({ format: "other", version: 1, scheme: data }),
    JSON.stringify({ format: "foxshell-terminal-scheme", version: 2, scheme: data }),
    JSON.stringify({ format: "foxshell-terminal-scheme", version: 1, scheme: { ...data, palette: data.palette.slice(0, 15) } }),
    JSON.stringify({ format: "foxshell-terminal-scheme", version: 1, scheme: { ...data, palette: [...data.palette.slice(0, 15), "#xyzxyz"] } }),
    JSON.stringify({ format: "foxshell-terminal-scheme", version: 1, scheme: { ...data, name: "   " } }),
    JSON.stringify({ format: "foxshell-terminal-scheme", version: 1, scheme: { ...data, selection: "blue" } }),
  ];
  let rejected = 0;
  for (const raw of invalid) {
    try {
      parseTerminalScheme(raw);
    } catch {
      rejected += 1;
    }
  }
  expect(rejected).toBe(invalid.length);
});

test("terminal appearance settings create, edit, copy and persist custom schemes", async () => {
  const builtinCount = terminalAppearance.schemes().filter((s) => s.builtin).length;
  const app = await openWide();
  await app.waitFor("id:terminal-empty");
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.waitFor("id:ai-tab-terminal-appearance");
  await app.wait(220);
  await app.press("id:ai-tab-terminal-appearance");
  await app.waitFor("id:terminal-appearance-page");

  // Dark and light app appearances have their own preview and caption. Both
  // are visible together and reflect the schemes currently assigned to them.
  await waitForText(app, "Xterm · 深色经典（只读）");
  await waitForText(app, "GitHub Light · 浅色经典（只读）");
  await app.waitFor("id:terminal-appearance-dark-preview");
  await app.waitFor("id:terminal-appearance-light-preview");
  expect(hasText(app, "浅色默认")).toBe(false);
  // The library starts on the current appearance group: seven classic dark
  // schemes with Xterm active, and six light classics behind their tab.
  await app.waitFor("id:terminal-library-tab-dark-check");
  await app.waitFor("id:terminal-scheme-item-builtin-xshell-xterm2");
  await app.waitFor("id:terminal-scheme-item-builtin-solarized-dark");
  expect(app.shows("id:terminal-scheme-item-builtin-github-light")).toBe(false);
  // The library is a plain list: viewing and custom actions live in modals.
  expect(app.shows("id:terminal-scheme-edit")).toBe(false);
  expect(app.shows("id:terminal-scheme-delete")).toBe(false);
  expect(app.shows("id:terminal-scheme-editor")).toBe(false);
  expect(app.shows("id:terminal-scheme-viewer")).toBe(false);
  await app.press("id:terminal-library-tab-light");
  await app.waitFor("id:terminal-library-tab-light-check");
  await app.waitFor("id:terminal-scheme-item-builtin-github-light");
  await app.waitFor("id:terminal-scheme-item-builtin-github-light-name");
  await app.waitFor("id:terminal-scheme-item-builtin-solarized-light");
  await app.press("id:terminal-library-tab-dark");
  await app.waitFor("id:terminal-library-tab-dark-check");

  // 新建自定义 opens a modal draft seeded from the selected Xterm scheme.
  // Nothing is stored or applied while the draft is being edited.
  await app.press("id:terminal-scheme-new");
  await app.waitFor("id:terminal-scheme-editor");
  await waitForText(app, "新建自定义方案");
  await app.waitFor("id:terminal-scheme-name");
  expect(app.value("id:terminal-scheme-name")).toBe("自定义方案");
  expect(app.value("id:terminal-color-background")).toBe("#000000");
  await app.clear("id:terminal-scheme-name");
  await app.type("id:terminal-scheme-name", "Ocean Theme");
  await app.clear("id:terminal-color-background");
  await app.type("id:terminal-color-background", "#102030");
  await app.scroll("id:terminal-scheme-editor-scroll", 260);
  await app.clear("id:terminal-color-ansi-4");
  await app.type("id:terminal-color-ansi-4", "#3399ff");
  await app.waitUntil(() => app.value("id:terminal-color-ansi-4") === "#3399ff");
  expect((JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY] ?? "{}").custom ?? []).length).toBe(0);

  // Invalid drafts are flagged inline, block saving, and never reach storage.
  await app.clear("id:terminal-color-ansi-4");
  await app.type("id:terminal-color-ansi-4", "12");
  expect(app.value("id:terminal-color-ansi-4")).toBe("12");
  await app.waitFor("id:terminal-color-ansi-4-error");
  await app.press("id:terminal-scheme-editor-save");
  await app.waitFor("id:terminal-scheme-editor-error");
  await app.waitFor("id:terminal-scheme-editor");
  expect((JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY] ?? "{}").custom ?? []).length).toBe(0);
  await app.clear("id:terminal-color-ansi-4");
  await app.type("id:terminal-color-ansi-4", "#3399ff");
  expect(app.value("id:terminal-color-ansi-4")).toBe("#3399ff");
  expect(app.shows("id:terminal-color-ansi-4-error")).toBe(false);

  // Saving the modal commits the new custom scheme and applies it to the
  // draft's dark slot; the library switches to the custom group. The real
  // terminal and Storage change only after the settings footer 保存.
  await app.press("id:terminal-scheme-editor-save");
  await app.waitFor("id:terminal-scheme-editor", { state: "gone" });
  await app.wait(120);
  expect((JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY] ?? "{}").custom ?? []).length).toBe(0);
  await app.waitFor("id:terminal-library-tab-custom-check");
  await app.press("id:ai-save");
  await app.waitUntil(() => {
    const stored = JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY] ?? "{}");
    const custom = stored.custom?.[0];
    return (
      typeof stored.darkId === "string" &&
      stored.darkId.indexOf("custom-") === 0 &&
      custom?.name === "Ocean Theme" &&
      custom?.background === "#102030" &&
      custom?.palette?.[4] === "#3399ff"
    );
  });
  const customId = JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY]).custom[0].id as string;
  await app.waitFor(`id:terminal-scheme-item-${customId}`);
  await waitForText(app, "Ocean Theme · 自定义方案");
  await waitForText(app, "GitHub Light · 浅色经典（只读）");
  // The custom action row is no longer printed on the page.
  expect(app.shows("id:terminal-scheme-edit")).toBe(false);
  expect(app.shows("id:terminal-scheme-delete")).toBe(false);
  await app.wait(160);

  // Clicking a library entry opens the read-only viewer modal, showing the
  // saved values, palette and preview without exposing editable fields.
  await app.press(`id:terminal-scheme-item-${customId}`);
  await app.waitFor("id:terminal-scheme-viewer");
  await waitForText(app, "查看配色方案");
  await app.waitFor("id:terminal-scheme-viewer-preview");
  expect(app.value("id:terminal-scheme-name")).toBe("Ocean Theme");
  expect(app.value("id:terminal-color-background")).toBe("#102030");
  expect(app.shows("id:terminal-scheme-editor")).toBe(false);
  await app.press("id:terminal-scheme-viewer-done");
  await app.waitFor("id:terminal-scheme-viewer", { state: "gone" });
  await app.wait(160);

  // 「编辑方案」 in the viewer opens the editor modal: Cancel discards every
  // draft change and returns to the library.
  await app.press(`id:terminal-scheme-item-${customId}`);
  await app.waitFor("id:terminal-scheme-viewer");
  await app.press("id:terminal-scheme-edit");
  await app.waitFor("id:terminal-scheme-editor");
  await app.waitFor("id:terminal-scheme-viewer", { state: "gone" });
  await waitForText(app, "编辑配色方案");
  expect(app.value("id:terminal-scheme-name")).toBe("Ocean Theme");
  expect(app.value("id:terminal-color-background")).toBe("#102030");
  await app.clear("id:terminal-scheme-name");
  await app.type("id:terminal-scheme-name", "Discard Me");
  await app.clear("id:terminal-color-background");
  await app.type("id:terminal-color-background", "#abcdef");
  await app.press("id:terminal-scheme-editor-cancel");
  await app.waitFor("id:terminal-scheme-editor", { state: "gone" });
  await app.wait(160);
  expect(JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY]).custom[0].name).toBe("Ocean Theme");
  expect(JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY]).custom[0].background).toBe("#102030");
  await waitForText(app, "Ocean Theme · 自定义方案");

  // Save updates the existing custom scheme in place instead of duplicating.
  await app.press(`id:terminal-scheme-item-${customId}`);
  await app.waitFor("id:terminal-scheme-viewer");
  await app.press("id:terminal-scheme-edit");
  await app.waitFor("id:terminal-scheme-editor");
  await app.clear("id:terminal-scheme-name");
  await app.type("id:terminal-scheme-name", "Ocean Blue");
  await app.clear("id:terminal-color-background");
  await app.type("id:terminal-color-background", "#203040");
  await app.press("id:terminal-scheme-editor-save");
  await app.waitFor("id:terminal-scheme-editor", { state: "gone" });
  await waitForText(app, "Ocean Blue · 自定义方案");
  expect(JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY]).custom[0].name).toBe("Ocean Theme");
  await app.press("id:ai-save");
  await app.waitUntil(() => {
    const stored = JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY] ?? "{}");
    return (
      stored.custom?.length === 1 &&
      stored.custom[0].id === customId &&
      stored.custom[0].name === "Ocean Blue" &&
      stored.custom[0].background === "#203040" &&
      stored.custom[0].palette?.[4] === "#3399ff"
    );
  });
  await app.wait(160);

  // Copying the scheme to the clipboard from its viewer exports saved values.
  await app.press(`id:terminal-scheme-item-${customId}`);
  await app.waitFor("id:terminal-scheme-viewer");
  await app.press("id:terminal-scheme-copy-json");
  await app.waitUntil(() => (app.clipboard() ?? "").includes("foxshell-terminal-scheme"));
  expect(app.clipboard() ?? "").toContain("Ocean Blue");
  expect(app.clipboard() ?? "").toContain('"background": "#203040"');
  expect(app.clipboard() ?? "").toContain('"#3399ff"');

  // 复制 in the viewer opens the editor with a "副本" draft; saving creates another
  // custom scheme and moves the source's dark slot to the new copy.
  await app.press("id:terminal-scheme-copy");
  await app.waitFor("id:terminal-scheme-editor");
  await app.waitFor("id:terminal-scheme-viewer", { state: "gone" });
  await waitForText(app, "复制为自定义方案");
  expect(app.value("id:terminal-scheme-name")).toBe("Ocean Blue 副本");
  await app.clear("id:terminal-color-background");
  await app.type("id:terminal-color-background", "#405060");
  await app.press("id:terminal-scheme-editor-save");
  await app.waitFor("id:terminal-scheme-editor", { state: "gone" });
  await app.press("id:ai-save");
  await app.waitUntil(() => JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY]).custom?.length === 2);
  const copyId = JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY]).custom[1].id as string;
  expect(copyId).not.toBe(customId);
  expect(JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY]).darkId).toBe(copyId);
  expect(JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY]).custom[1].background).toBe("#405060");
  await app.waitUntil(() => hasText(app, `${builtinCount + 2} 个方案`));
  await waitForText(app, "Ocean Blue 副本 · 自定义方案");
  await waitForText(app, "GitHub Light · 浅色经典（只读）");

  // The library, active scheme and remembered edits survive a restart.
  const reopened = await open("../App.tsx", { width: 1600, height: 900, storage: { ...app.storage() } });
  await reopened.waitFor("id:terminal-empty");
  await reopened.press("id:open-settings");
  await reopened.waitFor("id:ai-config-dialog");
  await reopened.waitFor("id:ai-tab-terminal-appearance");
  await reopened.wait(220);
  await reopened.press("id:ai-tab-terminal-appearance");
  await reopened.waitFor("id:terminal-appearance-page");
  await reopened.waitFor("id:terminal-library-tab-custom-check");
  await waitForText(reopened, "Ocean Blue 副本 · 自定义方案");
  await waitForText(reopened, "GitHub Light · 浅色经典（只读）");
  await reopened.press(`id:terminal-scheme-item-${copyId}`);
  await reopened.waitFor("id:terminal-scheme-viewer");
  expect(reopened.value("id:terminal-scheme-name")).toBe("Ocean Blue 副本");
  expect(reopened.value("id:terminal-color-background")).toBe("#405060");
  await reopened.press("id:terminal-scheme-edit");
  await reopened.waitFor("id:terminal-scheme-editor");
  expect(reopened.value("id:terminal-scheme-name")).toBe("Ocean Blue 副本");
  expect(reopened.value("id:terminal-color-background")).toBe("#405060");
  expect(reopened.value("id:terminal-color-ansi-4")).toBe("#3399ff");
  await reopened.press("id:terminal-scheme-editor-cancel");
  await reopened.waitFor("id:terminal-scheme-editor", { state: "gone" });
  await reopened.wait(160);

  // Deleting the active custom scheme falls back to the default dark scheme;
  // any other custom scheme can then be selected and deleted as well.
  await reopened.press(`id:terminal-scheme-item-${copyId}`);
  await reopened.waitFor("id:terminal-scheme-viewer");
  await reopened.press("id:terminal-scheme-delete");
  await reopened.waitFor("id:terminal-scheme-viewer", { state: "gone" });
  await reopened.wait(160);
  await reopened.press("id:ai-save");
  await reopened.waitUntil(() => {
    const stored = JSON.parse(reopened.storage()[TERMINAL_APPEARANCE_KEY] ?? "{}");
    return stored.darkId === XSHELL_XTERM2_ID && stored.custom?.length === 1;
  });
  await reopened.waitFor("id:terminal-library-tab-dark-check");
  await waitForText(reopened, "Xterm · 深色经典（只读）");
  await waitForText(reopened, "GitHub Light · 浅色经典（只读）");
  expect(reopened.shows("id:terminal-scheme-edit")).toBe(false);
  await reopened.press("id:terminal-library-tab-custom");
  await reopened.waitFor("id:terminal-library-tab-custom-check");
  await reopened.wait(160);
  const remaining = JSON.parse(reopened.storage()[TERMINAL_APPEARANCE_KEY]).custom[0].id as string;
  await reopened.press(`id:terminal-scheme-item-${remaining}`);
  await reopened.waitFor("id:terminal-scheme-viewer");
  await reopened.press("id:terminal-scheme-delete");
  await reopened.waitFor("id:terminal-scheme-viewer", { state: "gone" });
  await reopened.press("id:ai-save");
  await reopened.waitUntil(() => JSON.parse(reopened.storage()[TERMINAL_APPEARANCE_KEY] ?? "{}").custom?.length === 0);
  expect(JSON.parse(reopened.storage()[TERMINAL_APPEARANCE_KEY]).lightId).toBe(LIGHT_DEFAULT_ID);
  await reopened.wait(200);
  await reopened.press("id:ai-config-close");
  await reopened.waitFor("id:ai-config-dialog", { state: "gone" });
});

test("terminal appearance selectors preview the chosen dark and light schemes", async () => {
  const app = await openWide();
  await app.waitFor("id:terminal-empty");
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.waitFor("id:ai-tab-terminal-appearance");
  await app.wait(220);
  await app.press("id:ai-tab-terminal-appearance");
  await app.waitFor("id:terminal-appearance-page");
  await waitForText(app, "Xterm · 深色经典（只读）");
  await waitForText(app, "GitHub Light · 浅色经典（只读）");
  await app.waitFor("id:terminal-appearance-dark-preview");
  await app.waitFor("id:terminal-appearance-light-preview");

  // Choosing a dark scheme immediately updates only the dark preview in the
  // settings draft, without touching the live terminal or persisted schemes.
  await app.press("id:terminal-appearance-dark-scheme");
  await app.waitFor("id:terminal-appearance-option-builtin-dracula");
  await app.press("id:terminal-appearance-option-builtin-dracula");
  await waitForText(app, "Dracula · 深色经典（只读）");
  expect(hasText(app, "Xterm · 深色经典（只读）")).toBe(false);
  expect(hasText(app, "GitHub Light · 浅色经典（只读）")).toBe(true);
  expect(JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY] ?? "{}").darkId ?? XSHELL_XTERM2_ID).toBe(XSHELL_XTERM2_ID);

  // Choosing a light scheme only switches the light preview; the dark preview
  // continues to show Dracula, and neither reaches Storage before 保存.
  await app.press("id:terminal-appearance-light-scheme");
  await app.waitFor("id:terminal-appearance-option-builtin-solarized-light");
  await app.press("id:terminal-appearance-option-builtin-solarized-light");
  await waitForText(app, "Solarized Light · 浅色经典（只读）");
  expect(hasText(app, "Dracula · 深色经典（只读）")).toBe(true);
  expect(hasText(app, "GitHub Light · 浅色经典（只读）")).toBe(false);
  expect(JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY] ?? "{}").lightId ?? LIGHT_DEFAULT_ID).toBe(LIGHT_DEFAULT_ID);
  await app.press("id:ai-save");
  await app.waitUntil(
    () => JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY] ?? "{}").lightId === "builtin-solarized-light",
  );
  expect(JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY]).darkId).toBe("builtin-dracula");

  // A built-in library entry opens the same modal chrome read-only: its saved
  // values and preview are shown, but editing/deleting is not offered. The
  // primary action copies it into a new custom-scheme draft.
  await app.press("id:terminal-scheme-item-builtin-dracula");
  await app.waitFor("id:terminal-scheme-viewer");
  await waitForText(app, "查看配色方案");
  expect(app.shows("id:terminal-scheme-editor")).toBe(false);
  expect(app.shows("id:terminal-scheme-edit")).toBe(false);
  expect(app.shows("id:terminal-scheme-delete")).toBe(false);
  expect(app.value("id:terminal-scheme-name")).toBe("Dracula");
  expect(app.value("id:terminal-color-background")).toBe("#282a36");
  expect(app.value("id:terminal-color-ansi-4")).toBe("#bd93f9");
  await app.press("id:terminal-scheme-viewer-close");
  await app.waitFor("id:terminal-scheme-viewer", { state: "gone" });
  // Let the native window finish dismissing the modal before hitting the page.
  await app.wait(160);

  await app.press("id:terminal-scheme-item-builtin-dracula");
  await app.waitFor("id:terminal-scheme-viewer");
  await app.press("id:terminal-scheme-copy");
  await app.waitFor("id:terminal-scheme-editor");
  await app.waitFor("id:terminal-scheme-viewer", { state: "gone" });
  await waitForText(app, "复制为自定义方案");
  expect(app.value("id:terminal-scheme-name")).toBe("Dracula 副本");
  expect(app.value("id:terminal-color-background")).toBe("#282a36");
  await app.press("id:terminal-scheme-editor-cancel");
  await app.waitFor("id:terminal-scheme-editor", { state: "gone" });
  expect((JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY] ?? "{}").custom ?? []).length).toBe(0);
  await app.wait(160);

  // Restore the defaults through the same selectors so later tests start clean.
  await app.press("id:terminal-appearance-dark-scheme");
  await app.waitFor("id:terminal-appearance-option-builtin-xshell-xterm2");
  await app.press("id:terminal-appearance-option-builtin-xshell-xterm2");
  await waitForText(app, "Xterm · 深色经典（只读）");
  expect(hasText(app, "Solarized Light · 浅色经典（只读）")).toBe(true);
  await app.press("id:terminal-appearance-light-scheme");
  await app.waitFor("id:terminal-appearance-option-builtin-github-light");
  await app.press("id:terminal-appearance-option-builtin-github-light");
  await waitForText(app, "GitHub Light · 浅色经典（只读）");
  expect(hasText(app, "Xterm · 深色经典（只读）")).toBe(true);
  await app.press("id:ai-save");
  await app.waitUntil(() => {
    const stored = JSON.parse(app.storage()[TERMINAL_APPEARANCE_KEY] ?? "{}");
    return stored.darkId === XSHELL_XTERM2_ID && stored.lightId === LIGHT_DEFAULT_ID;
  });
  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });
});

test("transfer records point the arrow in the data-flow direction", async () => {
  const local = "C:\\Users\\demo\\Desktop\\report.txt";
  const remote = "/root/report.txt";
  // Upload reads from the local pane and writes to the remote pane.
  expect(transferRoute("upload", local, remote)).toBe(`${local} → ${remote}`);
  // Download reads from the remote pane and writes to the local pane.
  expect(transferRoute("download", local, remote)).toBe(`${remote} → ${local}`);
});

test("dialogs close with escape, submit with enter and report toast feedback", async () => {
  const app = await openWide();
  // Escape closes a modal without touching its fields.
  await openNewSessionDialog(app);
  await app.keyboard.press("escape");
  await app.waitFor("id:new-session-dialog", { state: "gone" });

  // Enter in any field saves the session and shows a toast.
  await fillSession(app, { name: "keys-box", host: "127.0.0.1", port: "1", username: "alice" });
  await app.submit("id:dialog-name");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.waitFor("id:toast");
  expect(hasText(app, "已保存连接：keys-box")).toBe(true);
  await app.waitFor("id:toast", { state: "gone", timeout: 6000 });

  // Enter confirms a focused confirmation box; the deletion reports a toast.
  await app.press("id:session-keys-box");
  await app.rightClick("id:session-keys-box");
  await app.waitFor("id:session-menu-delete");
  await app.press("id:session-menu-delete");
  await app.waitFor("id:confirm-dialog");
  await app.wait(50);
  await app.keyboard.press("enter");
  await app.waitFor("id:confirm-dialog", { state: "gone" });
  await app.waitFor("id:session-keys-box", { state: "gone" });
  await app.waitFor("id:toast");
  expect(hasText(app, "已删除连接：keys-box")).toBe(true);
});

test("key login opens the saved-key picker and records the selection", async () => {
  const id = "6898accd-3657-45cf-bd92-2558580f74a7";
  await saveKeys([{ id, name: "repro-key", privateKey: "repro-private-key", passphrase: "", fingerprint: "SHA256:repro" }]);
  const app = await open("../App.tsx");
  await openNewSessionDialog(app);
  await app.wait(120);
  await app.press("id:dialog-auth-key");
  await app.waitFor("id:dialog-key-field", { timeout: 5000 });
  await app.wait(120);
  await app.press("id:dialog-key-field");
  const option = `id:dialog-key-option-${id}`;
  await app.waitFor(option, { timeout: 5000 });
  await app.press(option);
  await app.waitFor(option, { state: "gone" });
  expect(hasText(app, "repro-key")).toBe(true);
});

const TEST_PRIVATE_KEY = [
  "-----BEGIN OPENSSH PRIVATE KEY-----",
  "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtz",
  "c2gtZWQyNTUxOQAAACDVDyh34nYRrhqvrtWroI3USNPFvLAehueODQ+Gfb+uXQAA",
  "AJjz3v6M897+jAAAAAtzc2gtZWQyNTUxOQAAACDVDyh34nYRrhqvrtWroI3USNPF",
  "vLAehueODQ+Gfb+uXQAAAED3UTLU6OSq8WRt6ZPOSvo7SiQvifW9LqSyD19lScyH",
  "7tUPKHfidhGuGq+u1augjdRI08W8sB6G544ND4Z9v65dAAAADnhzaGVsbC1haS10",
  "ZXN0AQIDBAUGBw==",
  "-----END OPENSSH PRIVATE KEY-----",
].join("\n");

test("key management splits into a list dialog and an add/edit dialog", async () => {
  await saveKeys([]);
  const app = await openWide();
  await app.press("id:side-more");
  await app.waitFor("id:side-more-menu");
  await app.press("id:side-key-manage");
  await app.waitFor("id:key-manager-dialog");
  expect(hasText(app, "密钥管理")).toBe(true);
  expect(app.shows("id:key-empty")).toBe(true);
  expect(app.shows("id:key-editor-dialog")).toBe(false);

  // 「添加密钥」opens the separate editor page; cancelling returns to the list.
  await app.press("id:key-add");
  await app.waitFor("id:key-editor-dialog");
  expect(app.shows("id:key-manager-dialog")).toBe(false);
  expect(app.value("id:key-editor-title")).toBe("添加密钥");
  expect(app.value("id:key-name-input")).toBe("");
  expect(app.value("id:key-content-input")).toBe("");
  await app.press("id:key-editor-cancel");
  await app.waitFor("id:key-editor-dialog", { state: "gone" });
  await app.waitFor("id:key-manager-dialog");

  // Save a validated key from the add page and return to the updated list.
  await app.press("id:key-add");
  await app.waitFor("id:key-editor-dialog");
  await app.type("id:key-name-input", "prod-key");
  await app.press("id:key-content-input");
  await app.paste("id:key-content-input", { text: TEST_PRIVATE_KEY });
  await app.press("id:key-save");
  await app.waitFor("id:key-editor-dialog", { state: "gone", timeout: 8000 });
  await app.waitFor("id:key-manager-dialog");
  await app.waitFor("id:key-row-prod-key");
  expect(app.value("id:key-row-name-prod-key")).toBe("prod-key");
  expect(app.shows("id:key-row-prod-key")).toBe(true);
  expect(hasText(app, "SHA256:")).toBe(true);

  // Editing opens the same editor page prefilled; the key id stays stable.
  await app.press("id:key-edit-prod-key");
  await app.waitFor("id:key-editor-dialog");
  expect(app.value("id:key-editor-title")).toBe("编辑密钥");
  expect(app.value("id:key-name-input")).toBe("prod-key");
  expect(app.value("id:key-content-input")).toContain("BEGIN OPENSSH PRIVATE KEY");
  expect(app.shows("id:key-fingerprint")).toBe(true);
  await app.clear("id:key-name-input");
  await app.type("id:key-name-input", "prod-key-renamed");
  await app.press("id:key-save");
  await app.waitFor("id:key-editor-dialog", { state: "gone", timeout: 8000 });
  await app.waitFor("id:key-row-prod-key-renamed");
  expect(app.value("id:key-row-name-prod-key-renamed")).toBe("prod-key-renamed");

  // Deleting is an action of the list page and leaves the empty state.
  await app.press("id:key-remove-prod-key-renamed");
  await app.waitFor("id:key-row-prod-key-renamed", { state: "gone" });
  await app.waitFor("id:key-empty");
  await app.press("id:key-mgr-done");
  await app.waitFor("id:key-manager-dialog", { state: "gone" });
});

test("sync page has a single save action in the settings footer", async () => {
  const app = await openWide();
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-sync");
  await app.waitFor("id:sync-page");

  // No second 「保存配置」 row/button inside the page: only the footer 保存.
  expect(app.shows("id:sync-save")).toBe(false);
  expect(app.shows("id:sync-save-row")).toBe(false);
  expect(hasText(app, "保存配置")).toBe(false);

  await app.clear("id:sync-token");
  await app.type("id:sync-token", "test-sync-token");
  await app.clear("id:sync-gist-id");
  await app.type("id:sync-gist-id", "gist-abc-123");
  await app.clear("id:sync-password");
  await app.type("id:sync-password", "saved-sync-secret");
  await app.press("id:ai-save");
  await app.waitFor("id:toast");
  expect(hasText(app, "同步配置已保存")).toBe(true);
  expect(app.shows("id:ai-config-dialog")).toBe(true);
  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });

  // The footer save persisted the sync fields to the local sync config.
  const reopened = await openWide();
  await reopened.press("id:open-settings");
  await reopened.waitFor("id:ai-config-dialog");
  await reopened.press("id:ai-tab-sync");
  await reopened.waitFor("id:sync-page");
  expect(reopened.value("id:sync-token")).toBe("test-sync-token");
  expect(reopened.value("id:sync-gist-id")).toBe("gist-abc-123");
  expect(reopened.value("id:sync-password")).toBe("saved-sync-secret");

  // Restore an empty sync config so later runs stay clean.
  await reopened.clear("id:sync-token");
  await reopened.clear("id:sync-gist-id");
  await reopened.clear("id:sync-password");
  await reopened.press("id:ai-save");
  await reopened.waitFor("id:toast");
  expect(reopened.shows("id:ai-config-dialog")).toBe(true);
  await reopened.press("id:ai-config-close");
  await reopened.waitFor("id:ai-config-dialog", { state: "gone" });
});

test("title bar sync performs a real sync and reports failures", async () => {
  saveSyncConfig({ token: "", gistId: "", baseURL: "" });
  const app = await openWide();
  await app.waitFor("id:titlebar-sync");

  // No sync service configured: clicking sync reports the failure instead of
  // pretending that everything is synced.
  await app.press("id:titlebar-sync");
  await app.waitFor("id:toast");
  await app.waitUntil(() => hasText(app, "同步失败：尚未配置同步服务"));
  expect(hasText(app, "已同步")).toBe(false);
  await app.waitFor("id:toast", { state: "gone", timeout: 6000 });

  // Configured but unreachable backend: the password dialog leads to a real
  // sync attempt; the error is shown in a toast and the title-bar state turns
  // into 「同步失败」 with a danger dot.
  saveSyncConfig({ token: "bad-token", gistId: "", baseURL: "http://127.0.0.1:1" });
  await app.press("id:titlebar-sync");
  await app.waitFor("id:sync-quick-dialog");
  expect(app.shows("id:sync-quick-detail")).toBe(false);
  expect(hasText(app, "GitHub Gist ·")).toBe(false);
  expect(hasText(app, "目标 ")).toBe(false);
  await app.wait(80);
  await app.press("id:sync-quick-ok");
  expect(app.shows("id:sync-quick-error")).toBe(true);
  await app.type("id:sync-quick-password", "sync-secret");
  await app.press("id:sync-quick-ok");
  await app.waitFor("id:sync-quick-dialog", { state: "gone" });
  await app.waitUntil(() => hasText(app, "同步失败："), { timeout: 8000 });
  await app.waitUntil(() => app.value("id:titlebar-sync-text") === "同步失败");
  expect(hasText(app, "同步完成")).toBe(false);
  await app.waitFor("id:toast", { state: "gone", timeout: 6000 });

  // With a saved sync password the top-bar sync runs immediately: no password
  // dialog, and the real network failure is still reported.
  saveSyncConfig({
    token: "bad-token",
    gistId: "",
    baseURL: "http://127.0.0.1:1",
    password: "saved-secret",
  });
  await app.press("id:titlebar-sync");
  await app.wait(150);
  expect(app.shows("id:sync-quick-dialog")).toBe(false);
  await app.waitUntil(() => hasText(app, "同步失败："), { timeout: 8000 });
  expect(app.shows("id:sync-quick-dialog")).toBe(false);

  // Leave the shared test sync config unconfigured for later tests.
  saveSyncConfig({ token: "", gistId: "", baseURL: "", password: "" });
});

test("session dialog picks 所属分组 from sidebar groups and allows leaving it empty", async () => {
  const app = await openWide();
  const folder = "分组选择测试";
  await app.waitFor("id:sidebar");

  // There is no standalone group manager: right-clicking the sidebar's blank
  // area opens a context menu that creates a named group.
  expect(app.shows("id:side-folder-manage")).toBe(false);
  expect(app.shows("id:folder-manager-dialog")).toBe(false);
  await app.rightClick("id:session-tree");
  await app.waitFor("id:tree-menu-new-group");
  await app.press("id:tree-menu-new-group");
  await app.waitFor("id:group-dialog");
  await app.type("id:group-name", folder);
  await app.press("id:group-ok");
  await app.waitFor("id:group-dialog", { state: "gone" });
  await app.waitFor(`id:tree-row-g:${folder}`);
  await app.waitUntil(() => JSON.parse(app.storage()["foxshell.groups"] ?? "[]").indexOf(folder) >= 0);

  // New session: 所属分组 is a dropdown (no text input), choose the group.
  await openNewSessionDialog(app);
  await app.type("id:dialog-name", "分组选择会话");
  await app.type("id:dialog-host", "10.0.0.9");
  await app.wait(80);
  await app.press("id:dialog-group");
  await app.waitFor(`id:dialog-group-option-${folder}`);
  await app.press(`id:dialog-group-option-${folder}`);
  await app.waitFor(`id:dialog-group-option-${folder}`, { state: "gone" });
  await app.press("id:dialog-ok");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.waitFor("id:session-分组选择会话");
  expect(loadSessions().find((s) => s.name === "分组选择会话")?.group).toBe(folder);

  // New session: leaving 所属分组 unselected stores an empty group. There is
  // no default group header; the ungrouped session is a plain root row.
  await openNewSessionDialog(app);
  await app.type("id:dialog-name", "不分组会话");
  await app.type("id:dialog-host", "10.0.0.10");
  await app.press("id:dialog-ok");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.waitFor("id:session-不分组会话");
  expect(loadSessions().find((s) => s.name === "不分组会话")?.group).toBe("");
  expect(app.shows(`id:tree-row-g:${folder}`)).toBe(true);
  expect(app.shows("id:tree-row-g:会话")).toBe(false);
  expect(app.shows("id:tree-row-g:全部")).toBe(false);
  expect(hasText(app, "全部")).toBe(false);

  // Editing the ungrouped session keeps the field empty / valid without input.
  await app.rightClick("id:session-不分组会话");
  await app.waitFor("id:session-menu-edit");
  await app.press("id:session-menu-edit");
  await app.waitFor("id:new-session-dialog");
  await app.wait(80);
  await app.press("id:dialog-group");
  await app.waitFor(`id:dialog-group-option-${folder}`);
  await app.keyboard.press("escape");
  await app.press("id:dialog-ok");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  expect(loadSessions().find((s) => s.name === "不分组会话")?.group).toBe("");
});

test("main page follows the static HTML chrome, icons and footer menus", async () => {
  const app = await openWide();
  await app.waitFor("id:titlebar");
  expect(hasText(app, "FoxShell")).toBe(true);

  // Title bar: the sidebar toggle sits at the top-left, followed on the right
  // by sync, theme, settings, separator and window controls. Keys live in the
  // sidebar 「更多」 menu; there is no colour picker in the title bar or
  // anywhere else in the app.
  for (const id of [
    "titlebar-sync",
    "titlebar-sidebar-toggle",
    "titlebar-theme-toggle",
    "open-settings",
    "titlebar-window-controls",
    "window-minimize",
    "window-maximize",
    "window-close",
  ]) {
    expect(app.shows(`id:${id}`)).toBe(true);
  }
  expect(app.shows("id:titlebar-accent")).toBe(false);
  expect(app.shows("id:titlebar-keys")).toBe(false);
  expect(app.shows("id:titlebar-brand-mark")).toBe(false);

  // Left sidebar: the brand row sits at its top, followed by the title bar with
  // a collapsed search button,
  // tree and 「更多」 menu footer. The top 新建连接 button is gone; creating a
  // connection lives in the right-click menu.
  expect(app.shows("id:sidebar-brand")).toBe(true);
  expect(app.shows("id:sidebar-brand-mark")).toBe(true);
  expect(app.shows("id:sidebar-brand-badge")).toBe(false);
  expect(hasText(app, "WORKSPACE")).toBe(false);
  expect(app.shows("id:tool-new")).toBe(false);
  expect(app.shows("id:session-search-open")).toBe(true);
  expect(app.shows("id:session-search")).toBe(false);
  expect(app.shows("id:side-more")).toBe(true);
  expect(app.shows("id:side-more-menu")).toBe(false);
  expect(app.shows("id:properties")).toBe(false);

  await app.press("id:session-search-open");
  await app.waitFor("id:session-search");
  expect(app.shows("id:session-search-open")).toBe(false);
  await app.press("id:search-close");
  await app.waitFor("id:session-search", { state: "gone" });
  expect(app.shows("id:session-search-open")).toBe(true);

  await app.press("id:side-more");
  await app.waitFor("id:side-more-menu");
  expect(app.shows("id:side-key-manage")).toBe(true);
  // Group management no longer has a standalone page or a 「更多」 entry; it
  // lives in the sidebar's right-click menus instead.
  expect(app.shows("id:side-folder-manage")).toBe(false);
  expect(app.shows("id:folder-manager-dialog")).toBe(false);
  expect(hasText(app, "文件夹管理")).toBe(false);
  await app.press("id:side-more-backdrop");
  await app.waitFor("id:side-more-menu", { state: "gone" });

  // The sidebar 「更多」 menu still opens the key manager dialog.
  await app.press("id:side-more");
  await app.waitFor("id:side-more-menu");
  await app.press("id:side-key-manage");
  await app.waitFor("id:key-manager-dialog");
  await app.wait(320);
  await app.press("id:key-mgr-close");
  await app.waitFor("id:key-manager-dialog", { state: "gone" });
  // The sidebar toggle collapses and restores the sidebar.
  await app.press("id:titlebar-sidebar-toggle");
  await app.waitFor("id:sidebar", { state: "gone" });
  expect(app.shows("id:sidebar-brand")).toBe(false);
  await app.press("id:titlebar-sidebar-toggle");
  await app.waitFor("id:sidebar");
  expect(app.shows("id:sidebar-brand")).toBe(true);

  // With no connection tab open, the AI panel is not attached and stays hidden;
  // the AI toggle cannot open it without a tab.
  expect(app.shows("id:ai-panel")).toBe(false);
  expect(app.shows("id:ai-session-btn")).toBe(false);
  expect(app.shows("id:ai-session-new")).toBe(false);
  expect(app.shows("id:ai-panel-close")).toBe(false);
  await app.press("id:ai-toggle");
  await app.waitFor("id:toast");
  expect(hasText(app, "没有可用的连接：请先打开一个连接标签。")).toBe(true);
  expect(app.shows("id:ai-panel")).toBe(false);
});

test("brand marks use the embedded fox artwork in the sidebar and About", async () => {
  const app = await openWide();
  await app.waitFor("id:titlebar");
  expect(app.shows("id:sidebar-brand-mark")).toBe(true);

  // The mark follows the appearance switch without leaving the sidebar brand row.
  await app.press("id:titlebar-theme-toggle");
  await app.waitUntil(() => JSON.parse(app.storage()["foxshell.appearance"] ?? "{}").mode === "light");
  expect(app.shows("id:sidebar-brand-mark")).toBe(true);

  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-about");
  await app.waitFor("id:about-page");
  expect(app.shows("id:about-brand-mark")).toBe(true);
});

test("macOS keeps native traffic lights and moves the sidebar toggle beside them", async () => {
  const app = await open("../App.tsx", { width: 1600, height: 900, platform: "macos" });
  await app.waitFor("id:titlebar");
  // A -target windows test binary runs on the real Windows desktop and ignores
  // the simulated platform above, so only the headless run (and a real Mac)
  // exercises the native traffic-light branch this test covers.
  if (app.shows("id:titlebar-window-controls")) return;
  // The native traffic lights take the top-left corner, so macOS renders no
  // Windows-style window buttons on the right; the sidebar toggle remains in
  // the title bar (inset past the lights by NSGo's TitleBar) and the brand
  // lives in the sidebar below it.
  expect(app.shows("id:titlebar-sidebar-toggle")).toBe(true);
  expect(app.shows("id:titlebar-brand-mark")).toBe(false);
  expect(app.shows("id:titlebar-window-controls")).toBe(false);
  expect(app.shows("id:window-minimize")).toBe(false);
  expect(app.shows("id:window-maximize")).toBe(false);
  expect(app.shows("id:window-close")).toBe(false);
  expect(app.shows("id:sidebar-brand-mark")).toBe(true);

  // The toggle still collapses and restores the sidebar on macOS.
  await app.press("id:titlebar-sidebar-toggle");
  await app.waitFor("id:sidebar", { state: "gone" });
  expect(app.shows("id:sidebar-brand")).toBe(false);
  await app.press("id:titlebar-sidebar-toggle");
  await app.waitFor("id:sidebar");
  expect(app.shows("id:sidebar-brand-mark")).toBe(true);
});

test("the About menu on the left opens About, checks for updates and offers quit", async () => {
  const app = await openWide();
  await app.waitFor("id:titlebar-about-menu");
  app.onUpdateCheck(() => ({ shown: false }));

  await app.press("id:titlebar-about-menu");
  // Native popup menus appear only in a -target desktop run; headless opens
  // none, so the items themselves are covered by the pure test below.
  for (let i = 0; i < 20 && !app.menu(); i++) await app.wait(50);
  if (!app.menu()) return;
  const labels = (app.menu() ?? []).map((item) => item.label);
  expect(labels).toContain("关于 FoxShell");
  expect(labels).toContain("检查更新…");
  expect(labels).toContain("退出");

  // Choosing About opens the settings dialog directly on the About page.
  await app.chooseMenuItem("关于 FoxShell");
  await app.waitFor("id:ai-config-dialog");
  await app.waitFor("id:about-page");
  expect(app.shows("id:about-page")).toBe(true);
  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });

  // The update item asks NSGo to run a user-requested update check.
  await app.press("id:titlebar-about-menu");
  await app.waitUntil(() => (app.menu() ?? []).some((item) => item.label === "检查更新…"));
  await app.chooseMenuItem("检查更新…");
  await app.waitUntil(() => app.updateChecks().length === 1);
  expect(app.updateChecks()).toEqual([{ background: false }]);
});

test("About opens the local data directory with the Open button", async () => {
  const app = await open("../App.tsx", { width: 1600, height: 900, platform: "windows" });
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-about");
  await app.waitFor("id:about-page");
  expect(hasText(app, "<配置目录>/foxshell")).toBe(false);
  await app.press("id:about-open-data-dir");
  await app.wait(100);
  expect(hasText(app, "无法打开本地数据目录")).toBe(false);
  expect(app.shows("id:about-page")).toBe(true);
});

test("About checks for updates through the NSGo built-in updater", async () => {
  const app = await openWide();
  app.onUpdateCheck(() => ({ shown: false, version: "9.9.9", notes: "测试更新说明" }));
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-about");
  await app.waitFor("id:about-page");
  await app.waitFor("id:about-version-row");
  expect(app.shows("id:about-update-row")).toBe(false);
  expect(app.shows("id:about-update-status")).toBe(true);

  await app.press("id:about-check-update");
  await app.waitUntil(() => app.updateChecks().length === 1);
  expect(app.updateChecks()).toEqual([{ background: false }]);
  // The status label reflects the release NSGo's updater found.
  await waitForText(app, "发现新版本 v9.9.9");
});

test("About menu items map to About, update check and quit actions", () => {
  const hits: string[] = [];
  const items = aboutMenuItems({
    onOpenAbout: () => hits.push("about"),
    onCheckUpdate: () => hits.push("update"),
    onQuit: () => hits.push("quit"),
  });
  const labels = items.map((item) => ("label" in item && item.label ? item.label : "type" in item ? item.type : ""));
  expect(labels).toEqual(["关于 FoxShell", "检查更新…", "separator", "退出"]);
  const quit = items[3];
  expect("role" in quit ? quit.role : "").toBe("quit");
  for (const item of items) {
    if ("onSelect" in item && item.onSelect) item.onSelect();
  }
  expect(hits).toEqual(["about", "update", "quit"]);
});

test("File menu items map to new connection, import and export", () => {
  const hits: string[] = [];
  const items = fileMenuItems({
    onNewConnection: () => hits.push("new"),
    onImportConfig: () => hits.push("import"),
    onExportConfig: () => hits.push("export"),
  });
  const labels = items.map((item) => ("label" in item && item.label ? item.label : "type" in item ? item.type : ""));
  expect(labels).toEqual(["新建连接", "separator", "导入配置", "导出配置"]);
  for (const item of items) {
    if ("onSelect" in item && item.onSelect) item.onSelect();
  }
  expect(hits).toEqual(["new", "import", "export"]);
});

test("closing the window with an open tab asks before ending the app", async () => {
  const app = await openWide();
  await startMockSession(app, "quit-guard-tab");
  await app.waitFor("id:tab-quit-guard-tab");

  await app.press("id:window-close");
  // Headless has no native window to close; the Go quit-guard tests cover the
  // guard itself, and a -target desktop run exercises this real close button.
  let prompted = false;
  for (let i = 0; i < 20; i++) {
    if (app.shows("id:confirm-dialog")) {
      prompted = true;
      break;
    }
    await app.wait(50);
  }
  if (!prompted) return;
  expect(hasText(app, "已连接 1 个选项卡或正在进行工作。")).toBe(true);
  expect(hasText(app, "关闭所有标签并结束程序？")).toBe(true);
  expect(hasText(app, "关闭并退出")).toBe(true);

  // Cancelling keeps the app and its tab open.
  await app.press("id:confirm-cancel");
  await app.waitFor("id:confirm-dialog", { state: "gone" });
  expect(app.shows("id:tab-quit-guard-tab")).toBe(true);
  expect(app.shows("id:titlebar")).toBe(true);

  // Closing again while the tab is still open prompts again.
  await app.press("id:window-close");
  await app.waitFor("id:confirm-dialog");
  expect(hasText(app, "已连接 1 个选项卡或正在进行工作。")).toBe(true);
  expect(hasText(app, "关闭所有标签并结束程序？")).toBe(true);
  await app.press("id:confirm-cancel");
  await app.waitFor("id:confirm-dialog", { state: "gone" });
});

test("sidebar and AI panel resizers drag and persist widths", async () => {
  const app = await openWide();
  await startMockSession(app, "panel-resize-scope");
  await app.waitFor("id:ai-panel");
  const read = () => JSON.parse(app.storage()["foxshell.layout"] ?? "{}") as { sidebarWidth?: number; aiWidth?: number };
  const start = read();
  const sidebar0 = start.sidebarWidth ?? 236;
  const ai0 = start.aiWidth ?? 372;

  await app.drag("id:sidebar-resizer", { x: 60, y: 0 });
  await app.wait(50);
  expect(read().sidebarWidth).toBe(sidebar0 + 60);
  await app.drag("id:sidebar-resizer", { x: -60, y: 0 });
  await app.wait(50);
  expect(read().sidebarWidth).toBe(sidebar0);

  await app.drag("id:ai-resizer", { x: -50, y: 0 });
  await app.wait(50);
  expect(read().aiWidth).toBe(ai0 + 50);
  await app.drag("id:ai-resizer", { x: 50, y: 0 });
  await app.wait(50);
  expect(read().aiWidth).toBe(ai0);
});

test("abnormal saved layouts reset every layout value to defaults", async () => {
  const defaults = { sidebarWidth: 236, aiWidth: 372, sidebarOpen: true, collapsedGroups: {} };
  const readLayout = (target: TestApp) => JSON.parse(target.storage()["foxshell.layout"] ?? "{}");
  const invalid = [
    "{not json",
    "null",
    "[]",
    JSON.stringify({ sidebarWidth: 236 }),
    JSON.stringify({ sidebarWidth: 9999, aiWidth: 372, sidebarOpen: false, collapsedGroups: { 测试: true } }),
    JSON.stringify({ sidebarWidth: 236, aiWidth: 372.5, sidebarOpen: "yes", collapsedGroups: { 测试: true } }),
    JSON.stringify({ sidebarWidth: 236, aiWidth: 372, sidebarOpen: false, collapsedGroups: { "": true } }),
    JSON.stringify({ sidebarWidth: 236, aiWidth: 372, sidebarOpen: false, collapsedGroups: { 测试: "yes" } }),
  ];
  for (const raw of invalid) {
    // A bad field must not be clamped or merged: even the valid sidebar/AI
    // widths and open state in the same snapshot reset together.
    const app = await open("../App.tsx", { width: 1600, height: 900, storage: { "foxshell.layout": raw } });
    await app.waitFor("id:titlebar");
    await app.waitUntil(() => JSON.stringify(readLayout(app)) === JSON.stringify(defaults));
    expect(readLayout(app)).toEqual(defaults);
    expect(app.shows("id:sidebar")).toBe(true);
  }

  // Valid persisted layout values, including collapsed named groups and
  // omitted optional fields, survive hydration unchanged.
  const saved = { sidebarWidth: 237, aiWidth: 401, sidebarOpen: false, collapsedGroups: { 测试: true } };
  const app = await open("../App.tsx", {
    width: 1600,
    height: 900,
    storage: { "foxshell.layout": JSON.stringify(saved) },
  });
  await app.waitFor("id:titlebar");
  await app.waitUntil(() => readLayout(app).aiWidth === 401);
  expect(readLayout(app)).toEqual(saved);
});

test("layout preference parsing rejects malformed snapshots as a whole", () => {
  expect(parseLayoutPrefs(JSON.stringify({ sidebarWidth: 237, aiWidth: 401, sidebarOpen: false, collapsedGroups: { 测试: true } }))).toEqual({
    sidebarWidth: 237,
    aiWidth: 401,
    sidebarOpen: false,
    collapsedGroups: { 测试: true },
  });
  // Optional fields default; an explicit false means expanded and is dropped.
  expect(parseLayoutPrefs(JSON.stringify({ sidebarWidth: 420, aiWidth: 300, collapsedGroups: { 测试: false } }))).toEqual({
    sidebarWidth: 420,
    aiWidth: 300,
    sidebarOpen: true,
    collapsedGroups: {},
  });
  for (const raw of [
    "",
    "{",
    "null",
    "[]",
    "42",
    JSON.stringify({ aiWidth: 372 }),
    JSON.stringify({ sidebarWidth: 199, aiWidth: 372 }),
    JSON.stringify({ sidebarWidth: 236, aiWidth: 581 }),
    JSON.stringify({ sidebarWidth: "236", aiWidth: 372 }),
    JSON.stringify({ sidebarWidth: 236, aiWidth: 372, sidebarOpen: 0 }),
    JSON.stringify({ sidebarWidth: 236, aiWidth: 372, collapsedGroups: [] }),
    JSON.stringify({ sidebarWidth: 236, aiWidth: 372, collapsedGroups: { "": true } }),
    JSON.stringify({ sidebarWidth: 236, aiWidth: 372, collapsedGroups: { 测试: 1 } }),
  ]) {
    expect(parseLayoutPrefs(raw)).toBe(null);
  }
});

test("left sidebar expanded state persists across restarts", async () => {
  const app = await openWide();
  await app.waitFor("id:sidebar");
  expect(JSON.parse(app.storage()["foxshell.layout"] ?? "{}").sidebarOpen).not.toBe(false);

  await app.press("id:titlebar-sidebar-toggle");
  await app.waitFor("id:sidebar", { state: "gone" });
  await app.wait(60);
  expect(JSON.parse(app.storage()["foxshell.layout"] ?? "{}").sidebarOpen).toBe(false);

  const reopened = await open("../App.tsx", { width: 1600, height: 900, storage: { ...app.storage() } });
  await reopened.waitFor("id:titlebar");
  await reopened.waitUntil(() => !reopened.shows("id:sidebar"));
  expect(JSON.parse(reopened.storage()["foxshell.layout"] ?? "{}").sidebarOpen).toBe(false);

  await reopened.press("id:titlebar-sidebar-toggle");
  await reopened.waitFor("id:sidebar");
  await reopened.wait(60);
  expect(JSON.parse(reopened.storage()["foxshell.layout"] ?? "{}").sidebarOpen).toBe(true);
});

test("collapsed sidebar groups persist across restarts", async () => {
  const group = "折叠状态分组";
  const name = "折叠状态持久化会话";
  saveSessions([
    {
      id: "12121212-1212-4121-8121-121212121212",
      name,
      group,
      host: "127.0.0.1",
      port: 2222,
      protocol: "SSH",
      username: "alice",
      password: "",
    },
  ]);
  const app = await openWide();
  await app.waitFor(`id:tree-row-g:${group}`);
  await app.waitFor(`id:session-${name}`);

  const collapsedInStorage = (target: TestApp): boolean | undefined =>
    JSON.parse(target.storage()["foxshell.layout"] ?? "{}").collapsedGroups?.[group];

  // 只有点击分组箭头才收拢：组内会话隐藏，分组行保留，收拢状态写入布局偏好。
  await app.press(`id:tree-toggle-g:${group}`);
  await app.waitFor(`id:session-${name}`, { state: "gone" });
  expect(app.shows(`id:tree-row-g:${group}`)).toBe(true);
  await app.waitUntil(() => collapsedInStorage(app) === true);

  // 重启后该分组仍保持收拢，组内会话不会展开。
  const reopened = await open("../App.tsx", { width: 1600, height: 900, storage: { ...app.storage() } });
  await reopened.waitFor("id:sidebar");
  await reopened.waitFor(`id:tree-row-g:${group}`);
  await reopened.waitUntil(() => !reopened.shows(`id:session-${name}`));
  expect(collapsedInStorage(reopened)).toBe(true);

  // 再次展开后会话重新出现，并从已收拢集合中移除。
  await reopened.press(`id:tree-toggle-g:${group}`);
  await reopened.waitFor(`id:session-${name}`);
  await reopened.waitUntil(() => collapsedInStorage(reopened) === undefined);
});

test("sidebar groups select on click, toggle only from the arrow and are managed by right click", async () => {
  const app = await openWide();
  const group = "右键分组管理";
  const renamed = "重命名后的分组";
  const sessionName = "分组内会话";
  await app.waitFor("id:sidebar");

  // Right-clicking blank sidebar space opens the only group-creation entry.
  await app.rightClick("id:session-tree");
  await app.waitFor("id:tree-menu-new-group");
  await app.press("id:tree-menu-new-group");
  await app.waitFor("id:group-dialog");
  await app.wait(350);
  await app.type("id:group-name", group);
  await app.wait(120);
  await app.press("id:group-ok");
  await app.waitFor("id:group-dialog", { state: "gone" });
  await app.waitFor(`id:tree-row-g:${group}`);
  await app.waitUntil(() => JSON.parse(app.storage()["foxshell.groups"] ?? "[]").indexOf(group) >= 0);

  // Put one session in the group.
  await openNewSessionDialog(app);
  await app.wait(350);
  await app.clear("id:dialog-name");
  await app.type("id:dialog-name", sessionName);
  await app.wait(100);
  await app.clear("id:dialog-host");
  await app.type("id:dialog-host", "10.0.0.20");
  await app.wait(100);
  await app.press("id:dialog-group");
  await app.waitFor(`id:dialog-group-option-${group}`);
  await app.press(`id:dialog-group-option-${group}`);
  await app.waitFor(`id:dialog-group-option-${group}`, { state: "gone" });
  await app.press("id:dialog-ok");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.waitFor(`id:session-${sessionName}`);
  expect(loadSessions().find((s) => s.name === sessionName)?.group).toBe(group);

  const groupColor = (name: string) => app.spanStyle(`id:tree-row-g:${name} >> text:${name}`).color;
  const idle = groupColor(group);

  // Clicking the group row selects it (highlight changes) without collapsing it.
  await app.press(`id:group-select-${group}`);
  await app.wait(260);
  const selected = groupColor(group);
  expect(selected).not.toBe(idle);
  expect(app.shows(`id:session-${sessionName}`)).toBe(true);

  // Only the arrow toggles: collapsing hides the child and keeps the group
  // selected; the arrow expands it again.
  await app.press(`id:tree-toggle-g:${group}`);
  await app.waitFor(`id:session-${sessionName}`, { state: "gone" });
  expect(app.shows(`id:tree-row-g:${group}`)).toBe(true);
  expect(groupColor(group)).toBe(selected);
  await app.press(`id:tree-toggle-g:${group}`);
  await app.waitFor(`id:session-${sessionName}`);
  expect(groupColor(group)).toBe(selected);

  // Right-clicking the group opens its manager menu.
  await app.rightClick(`id:tree-row-g:${group}`);
  await app.waitFor("id:group-menu-rename");
  expect(app.shows("id:group-menu-new")).toBe(true);
  expect(app.shows("id:group-menu-new-session")).toBe(true);
  expect(app.shows("id:group-menu-delete")).toBe(true);
  expect(hasText(app, "新建分组")).toBe(true);
  expect(hasText(app, "新建连接")).toBe(true);
  expect(hasText(app, "重命名分组")).toBe(true);
  expect(hasText(app, "删除分组")).toBe(true);
  // The group menu's 新建连接 opens the same new-connection dialog.
  await app.press("id:group-menu-new-session");
  await app.waitFor("id:new-session-dialog");
  await app.press("id:dialog-cancel");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.rightClick(`id:tree-row-g:${group}`);
  await app.waitFor("id:group-menu-rename");
  await app.press("id:group-menu-rename");
  await app.waitFor("id:group-dialog");
  await app.wait(350);
  expect(app.value("id:group-name")).toBe(group);
  await app.clear("id:group-name");
  await app.type("id:group-name", renamed);
  await app.press("id:group-ok");
  await app.waitFor("id:group-dialog", { state: "gone" });
  await app.waitFor(`id:tree-row-g:${renamed}`);
  expect(app.shows(`id:tree-row-g:${group}`)).toBe(false);
  expect(loadSessions().find((s) => s.name === sessionName)?.group).toBe(renamed);
  await app.waitUntil(
    () => JSON.stringify(JSON.parse(app.storage()["foxshell.groups"] ?? "[]")) === JSON.stringify([renamed]),
  );
  // The renamed group is still the selected one.
  expect(groupColor(renamed)).toBe(selected);

  // Clicking a session moves the selection back to the session; the group is
  // no longer highlighted.
  await app.press(`id:session-${sessionName}`);
  await app.wait(260);
  expect(groupColor(renamed)).toBe(idle);

  // Deleting the group from its context menu asks for confirmation and moves
  // its sessions to ungrouped instead of deleting them.
  await app.rightClick(`id:tree-row-g:${renamed}`);
  await app.waitFor("id:group-menu-delete");
  await app.press("id:group-menu-delete");
  await app.waitFor("id:confirm-dialog");
  await app.wait(350);
  expect(hasText(app, "未分组")).toBe(true);
  await app.press("id:confirm-ok");
  await app.waitFor("id:confirm-dialog", { state: "gone" });
  await app.waitUntil(() => !app.shows(`id:tree-row-g:${renamed}`));
  await app.waitFor(`id:session-${sessionName}`);
  expect(loadSessions().find((s) => s.name === sessionName)?.group).toBe("");
  await app.waitUntil(() => JSON.parse(app.storage()["foxshell.groups"] ?? "[]").length === 0);

  // The ungrouped session is still selectable and has no default group header.
  await app.press(`id:session-${sessionName}`);
  expect(app.shows("id:tree-row-g:会话")).toBe(false);
  expect(app.shows("id:tree-row-g:全部")).toBe(false);
});

test("long pressing sidebar sessions and groups selects them", async () => {
  const group = "长按分组选中测试";
  const sessionName = "长按会话选中测试";
  saveSessions([
    {
      id: "71717171-7171-4717-8717-717171717171",
      name: sessionName,
      group,
      host: "10.0.4.1",
      port: 22,
      protocol: "SSH",
      username: "root",
      password: "",
    },
  ]);
  const app = await openWide();
  await app.waitFor(`id:session-${sessionName}`);
  const sessionColor = () => app.spanStyle(`id:session-menu-${sessionName} >> text:${sessionName}`).color;
  const groupColor = () => app.spanStyle(`id:tree-row-g:${group} >> text:${group}`).color;
  const idleSession = sessionColor();
  const idleGroup = groupColor();

  // Long pressing a session row selects it (highlight changes) just like a
  // click, without needing a completed press/release.
  await app.longPress(`id:session-${sessionName}`);
  await app.wait(260);
  const selectedSession = sessionColor();
  expect(selectedSession).not.toBe(idleSession);

  // Long pressing a group row selects the group and moves the selection away
  // from the session; the group stays expanded because the arrow was not
  // pressed.
  await app.longPress(`id:group-select-${group}`);
  await app.wait(260);
  expect(sessionColor()).toBe(idleSession);
  expect(groupColor()).not.toBe(idleGroup);
  expect(app.shows(`id:session-${sessionName}`)).toBe(true);

  // Long pressing the arrow also selects the group; it does not toggle the
  // expanded state.
  await app.press(`id:session-${sessionName}`);
  await app.wait(260);
  expect(sessionColor()).not.toBe(idleSession);
  await app.longPress(`id:tree-toggle-g:${group}`);
  await app.wait(260);
  expect(sessionColor()).toBe(idleSession);
  expect(groupColor()).not.toBe(idleGroup);
  expect(app.shows(`id:session-${sessionName}`)).toBe(true);
});

test("sync settings include version management and settings include about", async () => {
  saveSyncConfig({ token: "", gistId: "", baseURL: "", password: "", skipMerge: false });
  const app = await openWide();
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");

  // Version management is shown inside the Sync page, not as a separate tab.
  expect(app.shows("id:ai-tab-versions")).toBe(false);
  await app.press("id:ai-tab-sync");
  await app.waitFor("id:sync-page");
  await app.waitFor("id:version-manager");
  expect(hasText(app, "版本管理")).toBe(true);
  expect(app.shows("id:version-config-hint")).toBe(true);
  expect(app.shows("id:version-empty")).toBe(true);

  // GitHub Gist remains the default; WebDAV and S3 are the snapshot targets.
  expect(app.shows("id:sync-provider-row")).toBe(true);
  expect(app.shows("id:sync-provider-github")).toBe(true);
  expect(app.shows("id:sync-provider-webdav")).toBe(true);
  expect(app.shows("id:sync-provider-s3")).toBe(true);
  expect(app.shows("id:sync-token")).toBe(true);
  expect(app.shows("id:sync-webdav-url")).toBe(false);
  expect(app.shows("id:sync-provider-gitlab")).toBe(false);
  expect(hasText(app, "GitLab")).toBe(false);
  expect(hasText(app, "Snippet")).toBe(false);

  // Switching to WebDAV swaps in its URL / Basic credentials fields while the
  // version manager stays embedded on the same page.
  await app.press("id:sync-provider-webdav");
  await app.waitFor("id:sync-webdav-url");
  expect(app.shows("id:version-manager")).toBe(true);
  expect(app.shows("id:sync-token")).toBe(false);
  expect(app.shows("id:sync-gist-id")).toBe(false);
  expect(app.shows("id:sync-webdav-username")).toBe(true);
  expect(app.shows("id:sync-webdav-password")).toBe(true);
  expect(hasText(app, "WebDAV 地址")).toBe(true);
  await app.type("id:sync-webdav-url", "https://dav.example.com/foxshell/");
  await app.type("id:sync-webdav-username", "alice");
  await app.type("id:sync-webdav-password", "webdav-app-secret");

  // Direct pushing is a persisted setting on the same page; it is off by default.
  expect(app.shows("id:sync-skip-merge")).toBe(true);
  await app.press("id:sync-skip-merge");
  await app.press("id:ai-save");
  await app.waitFor("id:toast");
  expect(hasText(app, "同步配置已保存")).toBe(true);
  const saved = loadSyncConfig();
  expect(saved?.provider).toBe("webdav");
  expect(saved?.webDAVURL).toBe("https://dav.example.com/foxshell/");
  expect(saved?.webDAVUsername).toBe("alice");
  expect(saved?.webDAVPassword).toBe("webdav-app-secret");
  expect(saved?.skipMerge).toBe(true);
  expect(app.shows("id:ai-config-dialog")).toBe(true);

  // S3 has its own credentials/endpoint fields and persists them independently
  // from the WebDAV settings above.
  await app.press("id:sync-provider-s3");
  await app.waitFor("id:sync-s3-endpoint");
  expect(app.shows("id:sync-webdav-url")).toBe(false);
  for (const id of [
    "sync-s3-region",
    "sync-s3-bucket",
    "sync-s3-prefix",
    "sync-s3-access-key",
    "sync-s3-secret-key",
  ]) {
    expect(app.shows(`id:${id}`)).toBe(true);
  }
  await app.type("id:sync-s3-endpoint", "https://s3.us-east-1.amazonaws.com");
  await app.type("id:sync-s3-region", "us-east-1");
  await app.type("id:sync-s3-bucket", "foxshell-test-bucket");
  await app.type("id:sync-s3-prefix", "backups/foxshell/");
  await app.type("id:sync-s3-access-key", "TESTACCESSKEY");
  await app.type("id:sync-s3-secret-key", "s3-secret-value");
  await app.press("id:ai-save");
  await app.waitUntil(() => loadSyncConfig()?.provider === "s3");
  const s3Saved = loadSyncConfig();
  expect(s3Saved?.s3Endpoint).toBe("https://s3.us-east-1.amazonaws.com");
  expect(s3Saved?.s3Region).toBe("us-east-1");
  expect(s3Saved?.s3Bucket).toBe("foxshell-test-bucket");
  expect(s3Saved?.s3Prefix).toBe("backups/foxshell/");
  expect(s3Saved?.s3AccessKey).toBe("TESTACCESSKEY");
  expect(s3Saved?.s3SecretKey).toBe("s3-secret-value");

  await app.press("id:ai-tab-about");
  await app.waitFor("id:about-page");
  expect(hasText(app, "关于")).toBe(true);
  expect(hasText(app, "FoxShell")).toBe(true);
  expect(hasText(app, "版本 " + appVersion())).toBe(true);
  expect(hasText(app, "应用标识")).toBe(false);
  expect(hasText(app, "dev.nsgo.foxshell")).toBe(false);
  expect(hasText(app, "运行方式")).toBe(false);
  expect(hasText(app, "原生应用")).toBe(false);
  expect(hasText(app, "本地数据目录")).toBe(true);
  expect(app.shows("id:about-data-dir-row")).toBe(true);
  expect(app.shows("id:about-open-data-dir")).toBe(true);
  expect(hasText(app, "打开")).toBe(true);

  // Restore the shared sync config for later tests.
  saveSyncConfig({
    provider: "github",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: "",
    webDAVUsername: "",
    webDAVPassword: "",
    s3Endpoint: "",
    s3Region: "",
    s3Bucket: "",
    s3Prefix: "",
    s3AccessKey: "",
    s3SecretKey: "",
    password: "",
    skipMerge: false,
  });
});

test("WebDAV sync lists time-named versions and allows upload, pull and delete", async () => {
  const davURL = testWebDAVURL();
  saveSyncConfig({
    provider: "webdav",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: davURL,
    webDAVUsername: "dav-user",
    webDAVPassword: "dav-app-password",
    password: "webdav-sync-password",
    skipMerge: true,
  });
  const app = await openWide();
  await app.waitFor("id:titlebar-sync");
  expect(app.value("id:titlebar-sync-text")).not.toBe("未配置同步");
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-sync");
  await app.waitFor("id:sync-page");
  await app.waitFor("id:sync-webdav-url");

  // History is the WebDAV directory listing: the mock server's two
  // timestamp-named files appear as versions, while unrelated files do not.
  const older = "20250101-010203.000Z";
  const newer = "20250102-040506.789Z";
  await app.waitFor(`id:version-row-${newer}`, { timeout: 8000 });
  expect(app.shows(`id:version-row-${older}`)).toBe(true);
  expect(hasText(app, "not-a-sync-file.txt")).toBe(false);
  expect(hasText(app, "GitLab")).toBe(false);

  // WebDAV versions (unlike Gist revisions) have an explicit delete action.
  await app.press(`id:version-delete-${older}`);
  await app.waitFor("id:confirm-dialog");
  expect(hasText(app, "删除历史版本")).toBe(true);
  expect(hasText(app, "永久删除")).toBe(true);
  await app.press("id:confirm-ok");
  await app.waitFor(`id:version-row-${older}`, { state: "gone", timeout: 8000 });
  expect(hasText(app, `已删除版本 ${older}`)).toBe(true);
  expect(app.shows(`id:version-row-${newer}`)).toBe(true);

  // Uploading creates a new timestamp-named file and refreshes the list.
  await app.press("id:sync-push");
  await app.waitUntil(() => hasText(app, "已直接推送"), { timeout: 8000 });
  expect(hasText(app, "foxshell-sync-")).toBe(true);
  await app.waitUntil(() => {
    const versions = app.texts().filter((t) => /^20\d{6}-\d{6}\.\d{3}Z$/.test(t));
    return versions.includes(newer) && versions.some((v) => v !== newer);
  }, { timeout: 8000 });
  await app.waitFor("id:toast", { state: "gone", timeout: 6000 });

  // Pull reads the newest WebDAV file and decrypts it with the sync password.
  await app.press("id:sync-pull");
  await app.waitUntil(() => hasText(app, "已下载合并") || hasText(app, "云端与本地一致"), { timeout: 8000 });
  expect(hasText(app, "下载失败")).toBe(false);

  // The title-bar quick sync uses the same WebDAV path with the saved password.
  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });
  await app.press("id:titlebar-sync");
  await app.waitUntil(() => hasText(app, "同步完成：与云端配置一致，未上传新版本"), { timeout: 8000 });
  await app.waitUntil(() => app.value("id:titlebar-sync-text") === "已同步 · 刚刚");
  await app.waitFor("id:toast", { state: "gone", timeout: 6000 });

  // Changing the local configuration makes the next quick sync upload again;
  // repeating it without changes skips the upload once more.
  await saveSession(app, { name: "webdav-quick-change", host: "10.0.0.21", username: "root" });
  await app.press("id:titlebar-sync");
  await app.waitUntil(() => hasText(app, "同步完成：已上传新版本"), { timeout: 8000 });
  await app.waitFor("id:toast", { state: "gone", timeout: 6000 });
  await app.press("id:titlebar-sync");
  await app.waitUntil(() => hasText(app, "同步完成：与云端配置一致，未上传新版本"), { timeout: 8000 });
  await app.waitUntil(() => app.value("id:titlebar-sync-text") === "已同步 · 刚刚");

  saveSyncConfig({
    provider: "github",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: "",
    webDAVUsername: "",
    webDAVPassword: "",
    password: "",
    skipMerge: false,
  });
});

test("WebDAV version history pages with load more", async () => {
  const davURL = testWebDAVURL();
  const cfg = {
    provider: "webdav",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: davURL,
    webDAVUsername: "dav-user",
    webDAVPassword: "dav-app-password",
    password: "webdav-sync-password",
    skipMerge: true,
  };
  saveSyncConfig(cfg);
  saveSessions([]);
  // Seed more than two pages (10 each) of encrypted snapshots.
  for (let i = 0; i < 21; i++) {
    await syncPush(cfg);
  }
  const app = await openWide();
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-sync");
  await app.waitFor("id:sync-page");
  await app.waitFor("id:version-load-more", { timeout: 8000 });
  const shown = () => app.texts().filter((t) => /^20\d{6}-\d{6}\.\d{3}Z$/.test(t));
  // Only the first page is loaded and rendered initially.
  expect(shown().length).toBe(10);

  await app.scroll("id:sync-page-scroll", 6000);
  await app.press("id:version-load-more");
  await app.waitUntil(() => shown().length === 20, { timeout: 8000 });
  expect(app.shows("id:version-load-more")).toBe(true);
  await app.scroll("id:sync-page-scroll", 6000);
  await app.press("id:version-load-more");
  await app.waitUntil(() => shown().length > 20, { timeout: 8000 });
  expect(app.shows("id:version-load-more")).toBe(false);

  // Deleting a version keeps the already-loaded pages instead of collapsing
  // back to the first page.
  await app.scroll("id:sync-page-scroll", -6000);
  const target = shown()[0];
  await app.press(`id:version-delete-${target}`);
  await app.waitFor("id:confirm-dialog");
  await app.press("id:confirm-ok");
  await app.waitFor(`id:version-row-${target}`, { state: "gone", timeout: 8000 });
  await app.waitUntil(() => shown().length > 20, { timeout: 8000 });
  expect(app.shows("id:version-load-more")).toBe(false);

  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });
  saveSyncConfig({
    provider: "github",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: "",
    webDAVUsername: "",
    webDAVPassword: "",
    password: "",
    skipMerge: false,
  });
});

test("restoring a historical version updates local data only without pushing", async () => {
  const davURL = testWebDAVURL();
  saveSessions([]);
  // Seed one real encrypted snapshot via upload, then restore it locally and
  // verify the cloud version list stays unchanged (no merge/push on restore).
  saveSyncConfig({
    provider: "webdav",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: davURL,
    webDAVUsername: "dav-user",
    webDAVPassword: "dav-app-password",
    password: "webdav-sync-password",
    skipMerge: true,
  });
  const seed = await openWide();
  await saveSession(seed, { name: "restore-source", host: "10.0.0.77", username: "root" });
  await seed.press("id:open-settings");
  await seed.waitFor("id:ai-config-dialog");
  await seed.press("id:ai-tab-sync");
  await seed.waitFor("id:sync-page");
  await seed.press("id:sync-push");
  await seed.waitUntil(() => hasText(seed, "已直接推送"), { timeout: 8000 });
  await seed.waitFor("id:ai-config-close");
  await seed.press("id:ai-config-close");
  await seed.waitFor("id:ai-config-dialog", { state: "gone" });

  // Require restore to actually repopulate the local store from our snapshot.
  saveSessions([]);
  const versionTexts = (a: TestApp) => a.texts().filter((t) => /^20\d{6}-\d{6}\.\d{3}Z$/.test(t));
  saveSyncConfig({
    provider: "webdav",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: davURL,
    webDAVUsername: "dav-user",
    webDAVPassword: "dav-app-password",
    password: "webdav-sync-password",
    skipMerge: true,
  });
  const app = await openWide();
  await app.waitFor("id:open-settings");
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-sync");
  await app.waitFor("id:sync-page");
  await app.waitUntil(() => versionTexts(app).length >= 1, { timeout: 8000 });
  const versionsBefore = versionTexts(app);
  const target = versionsBefore[0];

  await app.press(`id:version-rollback-${target}`);
  await app.waitFor("id:restore-scope-picker");
  expect(app.shows("id:restore-scope-sessions")).toBe(true);
  expect(app.shows("id:restore-scope-keys")).toBe(true);
  expect(app.shows("id:restore-scope-models")).toBe(true);
  expect(hasText(app, "恢复到历史版本")).toBe(true);
  expect(hasText(app, "不会推送到云端")).toBe(true);
  await app.press("id:restore-scope-confirm");
  await app.waitFor("id:restore-scope-picker", { state: "gone" });
  await app.waitFor("id:toast");
  expect(hasText(app, "未推送到云端")).toBe(true);
  expect(loadSessions().map((s) => s.name)).toEqual(["restore-source"]);
  // The cloud version list is unchanged: restoring did not create a new snapshot.
  expect(versionTexts(app)).toEqual(versionsBefore);

  saveSyncConfig({
    provider: "github",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: "",
    webDAVUsername: "",
    webDAVPassword: "",
    password: "",
    skipMerge: false,
  });
});

test("S3 sync lists time-named objects and allows upload, pull and delete", async () => {
  const endpoint = testS3Endpoint();
  saveSyncConfig({
    provider: "s3",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: "",
    webDAVUsername: "",
    webDAVPassword: "",
    s3Endpoint: endpoint,
    s3Region: "us-east-1",
    s3Bucket: "sync-bucket",
    s3Prefix: "foxshell-test/",
    s3AccessKey: "s3-test-access",
    s3SecretKey: "s3-test-secret",
    password: "s3-sync-password",
    skipMerge: true,
  });
  const app = await openWide();
  await app.waitFor("id:titlebar-sync");
  expect(app.value("id:titlebar-sync-text")).not.toBe("未配置同步");
  await app.press("id:open-settings");
  await app.waitFor("id:ai-config-dialog");
  await app.press("id:ai-tab-sync");
  await app.waitFor("id:sync-page");
  await app.waitFor("id:sync-s3-endpoint");
  expect(app.value("id:sync-s3-bucket")).toBe("sync-bucket");

  // S3 history is a ListObjectsV2 listing under the configured prefix. Only
  // timestamp-named sync objects appear; ordinary keys are ignored.
  const older = "20250101-010203.000Z";
  const newer = "20250102-040506.789Z";
  await app.waitFor(`id:version-row-${newer}`, { timeout: 8000 });
  expect(app.shows(`id:version-row-${older}`)).toBe(true);
  expect(hasText(app, "notes.txt")).toBe(false);

  // Snapshot objects have explicit delete, backed by S3 DeleteObject.
  await app.press(`id:version-delete-${older}`);
  await app.waitFor("id:confirm-dialog");
  expect(hasText(app, "S3 存储")).toBe(true);
  await app.press("id:confirm-ok");
  await app.waitFor(`id:version-row-${older}`, { state: "gone", timeout: 8000 });
  expect(hasText(app, `已删除版本 ${older}`)).toBe(true);
  expect(app.shows(`id:version-row-${newer}`)).toBe(true);

  // Uploading uses PutObject with a new timestamp-named key.
  await app.press("id:sync-push");
  await app.waitUntil(() => hasText(app, "已直接推送"), { timeout: 8000 });
  expect(hasText(app, "foxshell-sync-")).toBe(true);
  await app.waitUntil(() => {
    const versions = app.texts().filter((t) => /^20\d{6}-\d{6}\.\d{3}Z$/.test(t));
    return versions.includes(newer) && versions.some((v) => v !== newer);
  }, { timeout: 8000 });
  await app.waitFor("id:toast", { state: "gone", timeout: 6000 });

  // Pull reads the newest S3 object by its timestamp name.
  await app.press("id:sync-pull");
  await app.waitUntil(() => hasText(app, "已下载合并") || hasText(app, "云端与本地一致"), { timeout: 8000 });
  expect(hasText(app, "下载失败")).toBe(false);

  // The title-bar quick sync uses the same S3 path with the saved password.
  await app.press("id:ai-config-close");
  await app.waitFor("id:ai-config-dialog", { state: "gone" });
  await app.press("id:titlebar-sync");
  await app.waitUntil(() => hasText(app, "同步完成：与云端配置一致，未上传新版本"), { timeout: 8000 });
  await app.waitUntil(() => app.value("id:titlebar-sync-text") === "已同步 · 刚刚");

  saveSyncConfig({
    provider: "github",
    token: "",
    gistId: "",
    baseURL: "",
    webDAVURL: "",
    webDAVUsername: "",
    webDAVPassword: "",
    s3Endpoint: "",
    s3Region: "",
    s3Bucket: "",
    s3Prefix: "",
    s3AccessKey: "",
    s3SecretKey: "",
    password: "",
    skipMerge: false,
  });
});

test("opening files from the tab bar works for a saved session after a restart", async () => {
  const name = "sftp-selected-after-restart";
  const app = await openWide();
  await fillSession(app, {
    name,
    host: "127.0.0.1",
    port: "38902",
    username: "tester",
    password: "s3cret",
  });
  await app.press("id:dialog-ok");
  await app.waitFor("id:new-session-dialog", { state: "gone" });
  await app.waitFor(`id:session-${name}`);

  const reopened = await openWide();
  await reopened.waitFor(`id:session-${name}`);
  // 单击只选中会话，不创建连接。
  await reopened.press(`id:session-${name}`);
  expect(reopened.shows("id:file-toolbar")).toBe(false);
  // 双击打开终端，再从标签栏「文件」显示右侧文件栏。
  await reopened.press(`id:session-${name}`);
  await reopened.waitFor(`id:tab-${name}`);
  await reopened.press("id:tool-sftp");
  await reopened.waitFor(`id:file-panel-${name}`, { timeout: 8000 });
  await reopened.waitFor("id:sftp-remote-entry-notes.txt", { timeout: 8000 });
  expect(reopened.shows("id:terminal-pane")).toBe(true);
  expect(reopened.shows("id:ai-panel")).toBe(false);
});

test("dragging sidebar sessions reorders within a group and persists to the sessions store", async () => {
  const group = "拖拽顺序分组";
  const ids = ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "cccccccc-cccc-4ccc-8ccc-cccccccccccc"];
  saveSessions([
    { id: ids[0], name: "dnd-order-a1", group, host: "10.0.0.1", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: ids[2], name: "dnd-order-b1", group: "拖拽顺序其他组", host: "10.0.0.3", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: ids[1], name: "dnd-order-a2", group, host: "10.0.0.2", port: 22, protocol: "SSH", username: "root", password: "" },
  ]);
  const names = ["dnd-order-a1", "dnd-order-a2", "dnd-order-b1"];
  const uiOrder = (target: TestApp) => {
    const texts = target.texts();
    return names.slice().sort((a, b) => texts.indexOf(a) - texts.indexOf(b));
  };
  const groupOrder = (target: TestApp) => {
    const texts = target.texts();
    return [group, "拖拽顺序其他组"].sort((a, b) => texts.indexOf(a) - texts.indexOf(b));
  };
  const saved = () => loadSessions().map((s) => ({ name: s.name, group: s.group }));
  const app = await openWide();
  await app.waitFor("id:session-dnd-order-a2");
  expect(uiOrder(app)).toEqual(["dnd-order-a1", "dnd-order-a2", "dnd-order-b1"]);
  expect(groupOrder(app)).toEqual([group, "拖拽顺序其他组"]);

  // Pressing an unselected row down selects it immediately, so the very first
  // drag (with no prior click or long-press wait) can move it. Dropping the
  // first row onto the second row's center swaps the two.
  await app.dragTo("id:session-dnd-order-a1", "id:session-dnd-order-a2");
  await app.waitUntil(() => {
    const list = saved().map((s) => s.name);
    return list.indexOf("dnd-order-a2") >= 0 && list.indexOf("dnd-order-a2") < list.indexOf("dnd-order-a1");
  }, { timeout: 5000 });
  expect(saved()).toEqual([
    { name: "dnd-order-a2", group },
    { name: "dnd-order-a1", group },
    { name: "dnd-order-b1", group: "拖拽顺序其他组" },
  ]);
  await app.waitUntil(() => uiOrder(app).join("|") === "dnd-order-a2|dnd-order-a1|dnd-order-b1");
  expect(groupOrder(app)).toEqual([group, "拖拽顺序其他组"]);

  // Order is in the encrypted sessions store, not in UI preference Storage.
  const storage = JSON.stringify(app.storage());
  for (const name of names) expect(storage.indexOf(name)).toBe(-1);
  for (const id of ids) expect(storage.indexOf(id)).toBe(-1);

  // A fresh window with fresh Storage restores the same order from disk.
  const reopened = await openWide();
  await reopened.waitFor("id:session-dnd-order-a1");
  expect(uiOrder(reopened)).toEqual(["dnd-order-a2", "dnd-order-a1", "dnd-order-b1"]);
  expect(groupOrder(reopened)).toEqual([group, "拖拽顺序其他组"]);
});

test("dragging sidebar sessions across groups changes the group and persists to the sessions store", async () => {
  const groupA = "拖拽换组甲";
  const groupB = "拖拽换组乙";
  const ids = ["dddddddd-dddd-4ddd-8ddd-dddddddddddd", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "ffffffff-ffff-4fff-8fff-ffffffffffff"];
  saveSessions([
    { id: ids[0], name: "dnd-group-a1", group: groupA, host: "10.0.0.11", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: ids[1], name: "dnd-group-a2", group: groupA, host: "10.0.0.12", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: ids[2], name: "dnd-group-b1", group: groupB, host: "10.0.0.13", port: 22, protocol: "SSH", username: "root", password: "" },
  ]);
  const names = ["dnd-group-a1", "dnd-group-a2", "dnd-group-b1"];
  const uiOrder = (target: TestApp) => {
    const texts = target.texts();
    return names.slice().sort((a, b) => texts.indexOf(a) - texts.indexOf(b));
  };
  const saved = () => loadSessions().map((s) => ({ name: s.name, group: s.group }));
  const app = await openWide();
  await app.waitFor("id:session-dnd-group-a2");
  expect(uiOrder(app)).toEqual(["dnd-group-a1", "dnd-group-a2", "dnd-group-b1"]);

  // Drop the first session of group A onto a session inside group B: only
  // B's interior accepts it, placing it after the session under the pointer
  // (moving down) and leaving A's order intact.
  await app.press("id:session-dnd-group-a1");
  await app.dragTo("id:session-dnd-group-a1", "id:session-dnd-group-b1");
  await app.waitUntil(() => saved().find((s) => s.name === "dnd-group-a1")?.group === groupB, { timeout: 5000 });
  expect(saved()).toEqual([
    { name: "dnd-group-a2", group: groupA },
    { name: "dnd-group-b1", group: groupB },
    { name: "dnd-group-a1", group: groupB },
  ]);
  await app.waitUntil(() => uiOrder(app).join("|") === "dnd-group-a2|dnd-group-b1|dnd-group-a1");

  // Drag B's last session up onto A's remaining session: it changes group and
  // position again, and the result survives a fresh window from the database.
  await app.press("id:session-dnd-group-b1");
  await app.dragTo("id:session-dnd-group-b1", "id:session-dnd-group-a2");
  await app.waitUntil(() => saved().find((s) => s.name === "dnd-group-b1")?.group === groupA, { timeout: 5000 });
  expect(saved()).toEqual([
    { name: "dnd-group-b1", group: groupA },
    { name: "dnd-group-a2", group: groupA },
    { name: "dnd-group-a1", group: groupB },
  ]);
  await app.waitUntil(() => uiOrder(app).join("|") === "dnd-group-b1|dnd-group-a2|dnd-group-a1");

  const storage = JSON.stringify(app.storage());
  for (const name of names) expect(storage.indexOf(name)).toBe(-1);

  const reopened = await openWide();
  await reopened.waitFor("id:session-dnd-group-b1");
  expect(uiOrder(reopened)).toEqual(["dnd-group-b1", "dnd-group-a2", "dnd-group-a1"]);
  expect(hasText(reopened, groupA)).toBe(true);
  expect(hasText(reopened, groupB)).toBe(true);
});

test("dragging a folder's last session out keeps folder order stable", async () => {
  const groupA = "拖拽保序甲";
  const groupB = "拖拽保序乙";
  saveSessions([
    { id: "abababab-abab-4aba-8aba-abababababab", name: "drag-keep-a1", group: groupA, host: "10.0.0.31", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: "acacacac-acac-4aca-8aca-acacacacacac", name: "drag-keep-b1", group: groupB, host: "10.0.0.32", port: 22, protocol: "SSH", username: "root", password: "" },
  ]);
  const storage = { "foxshell.groups": JSON.stringify([groupA, groupB]) };
  const app = await open("../App.tsx", { width: 1600, height: 900, storage: { ...storage } });
  await app.waitFor("id:session-drag-keep-a1");
  const groupOrder = (target: TestApp) => {
    const texts = target.texts();
    return [groupA, groupB].sort((a, b) => texts.indexOf(a) - texts.indexOf(b));
  };
  const sessionOrder = (target: TestApp) => {
    const texts = target.texts();
    return ["drag-keep-a1", "drag-keep-b1"].sort((a, b) => texts.indexOf(a) - texts.indexOf(b));
  };
  expect(groupOrder(app)).toEqual([groupA, groupB]);

  // Dropping A's only session inside B's interior empties A, which stays a
  // real group (its header now shows an empty interior) above B instead of
  // being pushed to the end. The session lands after the child it was dropped
  // on, since the drag moved downward.
  await app.press("id:session-drag-keep-a1");
  await app.dragTo("id:session-drag-keep-a1", "id:session-drag-keep-b1");
  await app.waitUntil(() => loadSessions().find((s) => s.name === "drag-keep-a1")?.group === groupB, { timeout: 5000 });
  expect(loadSessions().map((s) => ({ name: s.name, group: s.group }))).toEqual([
    { name: "drag-keep-b1", group: groupB },
    { name: "drag-keep-a1", group: groupB },
  ]);
  await app.waitUntil(() => sessionOrder(app).join("|") === "drag-keep-b1|drag-keep-a1");
  expect(groupOrder(app)).toEqual([groupA, groupB]);
  // Folder order lives in its existing folder preference; dragging sessions
  // did not rewrite folder settings and only persisted sessions to the store.
  expect(app.storage()["foxshell.groups"]).toBe(JSON.stringify([groupA, groupB]));

  const reopened = await open("../App.tsx", { width: 1600, height: 900, storage: { ...app.storage() } });
  await reopened.waitFor("id:session-drag-keep-a1");
  expect(groupOrder(reopened)).toEqual([groupA, groupB]);
  expect(sessionOrder(reopened)).toEqual(["drag-keep-b1", "drag-keep-a1"]);
});

test("dragging sidebar sessions between ungrouped rows and named groups persists", async () => {
  const group = "拖拽未分组目标";
  saveSessions([
    { id: "10101010-1010-4010-8010-101010101010", name: "dnd-root-u1", group: "", host: "10.0.1.1", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: "20202020-2020-4020-8020-202020202020", name: "dnd-root-u2", group: "", host: "10.0.1.2", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: "30303030-3030-4030-8030-303030303030", name: "dnd-root-g1", group, host: "10.0.1.3", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: "40404040-4040-4040-8040-404040404040", name: "dnd-root-g2", group, host: "10.0.1.4", port: 22, protocol: "SSH", username: "root", password: "" },
  ]);
  const names = ["dnd-root-u1", "dnd-root-u2", "dnd-root-g1", "dnd-root-g2"];
  const uiOrder = (target: TestApp) => {
    const texts = target.texts();
    return names.slice().sort((a, b) => texts.indexOf(a) - texts.indexOf(b));
  };
  const saved = () => loadSessions().map((s) => ({ name: s.name, group: s.group }));
  const app = await openWide();
  await app.waitFor("id:session-dnd-root-g2");
  expect(uiOrder(app)).toEqual(["dnd-root-u1", "dnd-root-u2", "dnd-root-g1", "dnd-root-g2"]);

  // Ungrouped sessions are plain root rows, yet still reorder by dragging.
  await app.press("id:session-dnd-root-u2");
  await app.dragTo("id:session-dnd-root-u2", "id:session-dnd-root-u1");
  await app.waitUntil(() => saved().map((s) => s.name).join("|") === "dnd-root-u2|dnd-root-u1|dnd-root-g1|dnd-root-g2", { timeout: 5000 });
  expect(saved()).toEqual([
    { name: "dnd-root-u2", group: "" },
    { name: "dnd-root-u1", group: "" },
    { name: "dnd-root-g1", group },
    { name: "dnd-root-g2", group },
  ]);
  await app.waitUntil(() => uiOrder(app).join("|") === "dnd-root-u2|dnd-root-u1|dnd-root-g1|dnd-root-g2");

  // Dragging a grouped session above the first ungrouped root row takes it
  // out of its group and puts it at the very top of the ungrouped bucket.
  await app.press("id:session-dnd-root-g1");
  await app.dragTo("id:session-dnd-root-g1", "id:session-dnd-root-u2");
  await app.waitUntil(() => saved().find((s) => s.name === "dnd-root-g1")?.group === "", { timeout: 5000 });
  expect(saved()).toEqual([
    { name: "dnd-root-g1", group: "" },
    { name: "dnd-root-u2", group: "" },
    { name: "dnd-root-u1", group: "" },
    { name: "dnd-root-g2", group },
  ]);
  await app.waitUntil(() => uiOrder(app).join("|") === "dnd-root-g1|dnd-root-u2|dnd-root-u1|dnd-root-g2");

  // Dropping an ungrouped row inside the group (onto its session row) joins
  // that group, after the child it was dropped on because the drag moved down.
  await app.press("id:session-dnd-root-u1");
  await app.dragTo("id:session-dnd-root-u1", "id:session-dnd-root-g2");
  await app.waitUntil(() => saved().find((s) => s.name === "dnd-root-u1")?.group === group, { timeout: 5000 });
  expect(saved()).toEqual([
    { name: "dnd-root-g1", group: "" },
    { name: "dnd-root-u2", group: "" },
    { name: "dnd-root-g2", group },
    { name: "dnd-root-u1", group },
  ]);
  await app.waitUntil(() => uiOrder(app).join("|") === "dnd-root-g1|dnd-root-u2|dnd-root-g2|dnd-root-u1");

  const reopened = await openWide();
  await reopened.waitFor("id:session-dnd-root-g2");
  expect(uiOrder(reopened)).toEqual(["dnd-root-g1", "dnd-root-u2", "dnd-root-g2", "dnd-root-u1"]);
  expect(saved()).toEqual([
    { name: "dnd-root-g1", group: "" },
    { name: "dnd-root-u2", group: "" },
    { name: "dnd-root-g2", group },
    { name: "dnd-root-u1", group },
  ]);
});

test("dragging a selected group reorders groups and persists the order", async () => {
  const groupA = "拖拽分组排序甲";
  const groupB = "拖拽分组排序乙";
  const groupC = "拖拽分组排序丙";
  saveSessions([
    { id: "51515151-5151-4515-8515-515151515151", name: "dnd-grp-a1", group: groupA, host: "10.0.2.1", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: "52525252-5252-4525-8525-525252525252", name: "dnd-grp-a2", group: groupA, host: "10.0.2.2", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: "53535353-5353-4535-8535-535353535353", name: "dnd-grp-b1", group: groupB, host: "10.0.2.3", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: "54545454-5454-4545-8545-545454545454", name: "dnd-grp-c1", group: groupC, host: "10.0.2.4", port: 22, protocol: "SSH", username: "root", password: "" },
  ]);
  const storage = { "foxshell.groups": JSON.stringify([groupA, groupB, groupC]) };
  const app = await open("../App.tsx", { width: 1600, height: 900, storage: { ...storage } });
  await app.waitFor("id:session-dnd-grp-c1");
  const names = ["dnd-grp-a1", "dnd-grp-a2", "dnd-grp-b1", "dnd-grp-c1"];
  const groupOrder = (target: TestApp) => {
    const texts = target.texts();
    return [groupA, groupB, groupC].slice().sort((a, b) => texts.indexOf(a) - texts.indexOf(b));
  };
  const sessionOrder = (target: TestApp) => {
    const texts = target.texts();
    return names.slice().sort((a, b) => texts.indexOf(a) - texts.indexOf(b));
  };
  const storedGroups = (target: TestApp) => JSON.parse(target.storage()["foxshell.groups"] ?? "[]");
  await app.waitUntil(() => JSON.stringify(storedGroups(app)) === JSON.stringify([groupA, groupB, groupC]));
  expect(groupOrder(app)).toEqual([groupA, groupB, groupC]);
  expect(sessionOrder(app)).toEqual(["dnd-grp-a1", "dnd-grp-a2", "dnd-grp-b1", "dnd-grp-c1"]);

  // Pressing an unselected group row down selects it immediately, so the very
  // first drag moves it without a prior click or long-press wait. Drag B's
  // header down past C: the whole B block moves below C and its sessions
  // travel with it.
  await app.dragTo(`id:group-select-${groupB}`, `id:tree-row-g:${groupC}`);
  await app.waitUntil(
    () => JSON.stringify(storedGroups(app)) === JSON.stringify([groupA, groupC, groupB]),
    { timeout: 5000 },
  );
  await app.wait(180);
  expect(groupOrder(app)).toEqual([groupA, groupC, groupB]);
  expect(sessionOrder(app)).toEqual(["dnd-grp-a1", "dnd-grp-a2", "dnd-grp-c1", "dnd-grp-b1"]);
  expect(loadSessions().map((s) => ({ name: s.name, group: s.group }))).toEqual([
    { name: "dnd-grp-a1", group: groupA },
    { name: "dnd-grp-a2", group: groupA },
    { name: "dnd-grp-b1", group: groupB },
    { name: "dnd-grp-c1", group: groupC },
  ]);

  // Select C and drag it upward above A.
  await app.press(`id:group-select-${groupC}`);
  await app.dragTo(`id:group-select-${groupC}`, `id:tree-row-g:${groupA}`);
  await app.waitUntil(
    () => JSON.stringify(storedGroups(app)) === JSON.stringify([groupC, groupA, groupB]),
    { timeout: 5000 },
  );
  await app.wait(180);
  expect(groupOrder(app)).toEqual([groupC, groupA, groupB]);
  expect(sessionOrder(app)).toEqual(["dnd-grp-c1", "dnd-grp-a1", "dnd-grp-a2", "dnd-grp-b1"]);

  // The order is a UI preference in foxshell.groups and survives a new window.
  const reopened = await open("../App.tsx", { width: 1600, height: 900, storage: { ...app.storage() } });
  await reopened.waitFor("id:session-dnd-grp-c1");
  await reopened.waitUntil(() => JSON.stringify(storedGroups(reopened)) === JSON.stringify([groupC, groupA, groupB]));
  expect(groupOrder(reopened)).toEqual([groupC, groupA, groupB]);
  expect(sessionOrder(reopened)).toEqual(["dnd-grp-c1", "dnd-grp-a1", "dnd-grp-a2", "dnd-grp-b1"]);
});

test("dragging a selected group between two ungrouped sessions persists the root order", async () => {
  const groupA = "根级混排分组甲";
  const groupB = "根级混排分组乙";
  saveSessions([
    { id: "81818181-8181-4818-8818-818181818181", name: "dnd-mix-u1", group: "", host: "10.0.5.1", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: "82828282-8282-4828-8828-828282828282", name: "dnd-mix-u2", group: "", host: "10.0.5.2", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: "83838383-8383-4838-8838-838383838383", name: "dnd-mix-a1", group: groupA, host: "10.0.5.3", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: "84848484-8484-4848-8848-848484848484", name: "dnd-mix-b1", group: groupB, host: "10.0.5.4", port: 22, protocol: "SSH", username: "root", password: "" },
  ]);
  const storage = { "foxshell.groups": JSON.stringify([groupA, groupB]) };
  const app = await open("../App.tsx", { width: 1600, height: 900, storage: { ...storage } });
  await app.waitFor("id:session-dnd-mix-b1");
  await app.waitUntil(() => JSON.parse(app.storage()["foxshell.groups"] ?? "[]").length === 2);
  const names = ["dnd-mix-u1", "dnd-mix-u2", "dnd-mix-a1", "dnd-mix-b1"];
  const uiOrder = (target: TestApp) => {
    const texts = target.texts();
    return names.slice().sort((a, b) => texts.indexOf(a) - texts.indexOf(b));
  };
  const rootTokens = (target: TestApp) => JSON.parse(target.storage()["foxshell.rootOrder"] ?? "[]");
  const before = [
    { name: "dnd-mix-u1", group: "" },
    { name: "dnd-mix-u2", group: "" },
    { name: "dnd-mix-a1", group: groupA },
    { name: "dnd-mix-b1", group: groupB },
  ];
  const saved = () => loadSessions().map((s) => ({ name: s.name, group: s.group }));
  expect(saved()).toEqual(before);
  expect(uiOrder(app)).toEqual(["dnd-mix-u1", "dnd-mix-u2", "dnd-mix-a1", "dnd-mix-b1"]);

  // Default order: both ungrouped sessions first, then A and B. Select A and
  // drag its header up onto the second ungrouped session: moving up inserts
  // before that session, so A lands between u1 and u2.
  await app.press(`id:group-select-${groupA}`);
  await app.dragTo(`id:group-select-${groupA}`, "id:session-dnd-mix-u2");
  const between = ["s:81818181-8181-4818-8818-818181818181", `g:${groupA}`, "s:82828282-8282-4828-8828-828282828282", `g:${groupB}`];
  await app.waitUntil(() => JSON.stringify(rootTokens(app)) === JSON.stringify(between), { timeout: 5000 });
  await app.wait(180);
  const texts = app.texts();
  expect(texts.indexOf("dnd-mix-u1")).toBeLessThan(texts.indexOf(groupA));
  expect(texts.indexOf(groupA)).toBeLessThan(texts.indexOf("dnd-mix-u2"));
  expect(texts.indexOf("dnd-mix-u2")).toBeLessThan(texts.indexOf(groupB));
  expect(texts.indexOf(groupB)).toBeLessThan(texts.indexOf("dnd-mix-b1"));
  expect(uiOrder(app)).toEqual(["dnd-mix-u1", "dnd-mix-a1", "dnd-mix-u2", "dnd-mix-b1"]);
  // Group membership and the session store are untouched; the group list
  // keeps A before B, only the interleaved root token order changed.
  expect(saved()).toEqual(before);
  expect(JSON.parse(app.storage()["foxshell.groups"] ?? "[]")).toEqual([groupA, groupB]);

  // The mixed order survives a fresh window using the same UI preferences.
  const reopened = await open("../App.tsx", { width: 1600, height: 900, storage: { ...app.storage() } });
  await reopened.waitFor("id:session-dnd-mix-u2");
  await reopened.waitUntil(() => JSON.stringify(rootTokens(reopened)) === JSON.stringify(between));
  const again = reopened.texts();
  expect(again.indexOf("dnd-mix-u1")).toBeLessThan(again.indexOf(groupA));
  expect(again.indexOf(groupA)).toBeLessThan(again.indexOf("dnd-mix-u2"));
  expect(again.indexOf("dnd-mix-u2")).toBeLessThan(again.indexOf(groupB));
  expect(uiOrder(reopened)).toEqual(["dnd-mix-u1", "dnd-mix-a1", "dnd-mix-u2", "dnd-mix-b1"]);
  expect(saved()).toEqual(before);
});

test("session drag enters a group only through its interior and can leave it from outside", async () => {
  const groupA = "拖拽规则甲";
  const groupB = "拖拽规则乙";
  const ids = [
    "61616161-6161-4616-8616-616161616161",
    "62626262-6262-4626-8626-626262626262",
    "63636363-6363-4636-8636-636363636363",
    "64646464-6464-4646-8646-646464646464",
  ];
  saveSessions([
    { id: ids[0], name: "dnd-rule-u", group: "", host: "10.0.3.1", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: ids[1], name: "dnd-rule-a1", group: groupA, host: "10.0.3.2", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: ids[2], name: "dnd-rule-a2", group: groupA, host: "10.0.3.3", port: 22, protocol: "SSH", username: "root", password: "" },
    { id: ids[3], name: "dnd-rule-b1", group: groupB, host: "10.0.3.4", port: 22, protocol: "SSH", username: "root", password: "" },
  ]);
  const storage = { "foxshell.groups": JSON.stringify([groupA, groupB]) };
  const app = await open("../App.tsx", { width: 1600, height: 900, storage: { ...storage } });
  await app.waitFor("id:session-dnd-rule-b1");
  await app.waitUntil(() => JSON.parse(app.storage()["foxshell.groups"] ?? "[]").length === 2);
  const saved = () => loadSessions().map((s) => ({ name: s.name, group: s.group }));
  const uiOrder = (target: TestApp) => {
    const texts = target.texts();
    return ["dnd-rule-u", "dnd-rule-a1", "dnd-rule-a2", "dnd-rule-b1"].slice().sort((a, b) => texts.indexOf(a) - texts.indexOf(b));
  };
  const initial = [
    { name: "dnd-rule-u", group: "" },
    { name: "dnd-rule-a1", group: groupA },
    { name: "dnd-rule-a2", group: groupA },
    { name: "dnd-rule-b1", group: groupB },
  ];
  expect(saved()).toEqual(initial);
  expect(uiOrder(app)).toEqual(["dnd-rule-u", "dnd-rule-a1", "dnd-rule-a2", "dnd-rule-b1"]);

  // Dropping an ungrouped session on a group header is outside the group: it
  // must not join the group. It stays an ungrouped root item and is placed
  // after the group block (moving down), in the shared root order.
  await app.press("id:session-dnd-rule-u");
  await app.dragTo("id:session-dnd-rule-u", `id:tree-row-g:${groupA}`);
  await app.wait(260);
  expect(saved()).toEqual(initial);
  await app.waitUntil(() => uiOrder(app).join("|") === "dnd-rule-a1|dnd-rule-a2|dnd-rule-u|dnd-rule-b1");
  expect(JSON.parse(app.storage()["foxshell.rootOrder"] ?? "[]")).toEqual([
    `g:${groupA}`,
    `s:${ids[0]}`,
    `g:${groupB}`,
  ]);

  // Dragging it back up between the sessions inside group A is what enters
  // the group; moving up inserts before the session under the pointer.
  await app.press("id:session-dnd-rule-u");
  await app.dragTo("id:session-dnd-rule-u", "id:session-dnd-rule-a2");
  await app.waitUntil(() => saved().find((s) => s.name === "dnd-rule-u")?.group === groupA, { timeout: 5000 });
  expect(saved()).toEqual([
    { name: "dnd-rule-a1", group: groupA },
    { name: "dnd-rule-u", group: groupA },
    { name: "dnd-rule-a2", group: groupA },
    { name: "dnd-rule-b1", group: groupB },
  ]);
  await app.waitUntil(() => uiOrder(app).join("|") === "dnd-rule-a1|dnd-rule-u|dnd-rule-a2|dnd-rule-b1");

  // Dragging a grouped session out onto its group's header (outside the
  // interior) leaves the group and puts it back in the root sequence before
  // the group block (moving up).
  await app.press("id:session-dnd-rule-a1");
  await app.dragTo("id:session-dnd-rule-a1", `id:tree-row-g:${groupA}`);
  await app.waitUntil(() => saved().find((s) => s.name === "dnd-rule-a1")?.group === "", { timeout: 5000 });
  expect(saved()).toEqual([
    { name: "dnd-rule-a1", group: "" },
    { name: "dnd-rule-u", group: groupA },
    { name: "dnd-rule-a2", group: groupA },
    { name: "dnd-rule-b1", group: groupB },
  ]);
  await app.waitUntil(() => uiOrder(app).join("|") === "dnd-rule-a1|dnd-rule-u|dnd-rule-a2|dnd-rule-b1");
  expect(JSON.parse(app.storage()["foxshell.rootOrder"] ?? "[]")).toEqual([
    `s:${ids[1]}`,
    `g:${groupA}`,
    `g:${groupB}`,
  ]);

  // Dragging a grouped session past the bottom of the list (into the blank
  // area below every group) also pulls it out to the ungrouped root, placed
  // after every root item (including the group block it left).
  await app.press("id:session-dnd-rule-b1");
  await app.drag("id:session-dnd-rule-b1", { x: 0, y: 160 });
  await app.waitUntil(() => saved().find((s) => s.name === "dnd-rule-b1")?.group === "", { timeout: 5000 });
  expect(saved()).toEqual([
    { name: "dnd-rule-a1", group: "" },
    { name: "dnd-rule-b1", group: "" },
    { name: "dnd-rule-u", group: groupA },
    { name: "dnd-rule-a2", group: groupA },
  ]);
  await app.waitUntil(() => uiOrder(app).join("|") === "dnd-rule-a1|dnd-rule-u|dnd-rule-a2|dnd-rule-b1");
  expect(JSON.parse(app.storage()["foxshell.rootOrder"] ?? "[]")).toEqual([
    `s:${ids[1]}`,
    `g:${groupA}`,
    `g:${groupB}`,
    `s:${ids[3]}`,
  ]);
  // B is now empty but stays a named group; its expanded interior shows the
  // indented placeholder instead of disappearing.
  expect(app.shows(`id:tree-row-g:${groupB}`)).toBe(true);
  expect(app.shows(`id:tree-empty-g:${groupB}`)).toBe(true);
  expect(hasText(app, "暂无连接")).toBe(true);

  // That indented empty interior is a real drop target: dropping the
  // ungrouped session inside B's placeholder enters B, and the placeholder is
  // replaced by the member row.
  await app.press("id:session-dnd-rule-b1");
  await app.dragTo("id:session-dnd-rule-b1", `id:tree-empty-g:${groupB}`);
  await app.waitUntil(() => saved().find((s) => s.name === "dnd-rule-b1")?.group === groupB, { timeout: 5000 });
  expect(saved()).toEqual([
    { name: "dnd-rule-a1", group: "" },
    { name: "dnd-rule-u", group: groupA },
    { name: "dnd-rule-a2", group: groupA },
    { name: "dnd-rule-b1", group: groupB },
  ]);
  await app.waitUntil(() => uiOrder(app).join("|") === "dnd-rule-a1|dnd-rule-u|dnd-rule-a2|dnd-rule-b1");
  await app.waitUntil(() => !app.shows(`id:tree-empty-g:${groupB}`));

  const reopened = await open("../App.tsx", { width: 1600, height: 900, storage: { ...app.storage() } });
  await reopened.waitFor("id:session-dnd-rule-b1");
  expect(saved()).toEqual([
    { name: "dnd-rule-a1", group: "" },
    { name: "dnd-rule-u", group: groupA },
    { name: "dnd-rule-a2", group: groupA },
    { name: "dnd-rule-b1", group: groupB },
  ]);
  expect(uiOrder(reopened)).toEqual(["dnd-rule-a1", "dnd-rule-u", "dnd-rule-a2", "dnd-rule-b1"]);
});

test("status bar follows the live terminal grid as the pane resizes", async () => {
  const app = await openWide();
  await startMockSession(app, "status-size-live");
  const grids = () => app.texts().filter((t) => /^\d+ × \d+$/.test(t));
  await app.waitUntil(() => grids().length === 1, { timeout: 8000 });
  const wide = grids()[0];
  await app.setViewport(1100, 700);
  await app.waitUntil(() => {
    const now = grids();
    return now.length === 1 && now[0] !== wide;
  }, { timeout: 5000 });
  expect(grids()[0] === wide).toBe(false);
});

// The README screenshot: a populated connection tree, a live mock shell and an
// AI assistant that inspected it with three read-only commands. The mock SSH
// and OpenAI servers only exist in test binaries; no real server is contacted.
// Regenerate on Windows (writes assets/screenshots/shell-and-ai.png):
//   go tool nsgo test -target windows -screenshots assets/screenshots -failfast -timeout 3m -run "TestTSX/tests/app.test.tsx/README_demo_shows_shell_and_AI_assistant_working_together"
test("README demo shows shell and AI assistant working together", async () => {
  const groupStaging = "预发环境";
  const groupLab = "个人实验室";
  const providerId = "9f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
  saveSessions([
    { id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d", name: "prod-web-01", group: "", host: "10.0.0.11", port: 22, protocol: "SSH", username: "deploy", password: "demo" },
    { id: "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e", name: "prod-db-01", group: "", host: "10.0.0.12", port: 22, protocol: "SSH", username: "deploy", password: "demo" },
    { id: "0f7a5c1e-2b3d-4e5f-8a6b-7c8d9e0f1a2b", name: "staging-api", group: groupStaging, host: "127.0.0.1", port: 38902, protocol: "SSH", username: "tester", password: "s3cret" },
    { id: "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f", name: "build-runner", group: groupStaging, host: "10.0.0.23", port: 22, protocol: "SSH", username: "ci", password: "demo" },
    { id: "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a", name: "home-lab", group: groupLab, host: "192.168.1.50", port: 22, protocol: "SSH", username: "tester", password: "demo" },
  ]);
  // Seed the saved model selection directly so the demo opens on a clean
  // workspace, without a settings dialog or a "configuration saved" toast.
  saveAIConfig({
    providers: [
      {
        id: providerId,
        name: "DeepSeek",
        baseURL: "http://127.0.0.1:38901/v1",
        apiToken: "test-token",
        models: [{ id: "deepseek-chat", name: "deepseek-chat", manual: true }],
      },
    ],
    chatProvider: providerId,
    chatModel: "deepseek-chat",
    maxSteps: 20,
    commandTimeoutSeconds: 60,
    executionMode: "auto",
  });
  const app = await open("../App.tsx", {
    width: 1600,
    height: 900,
    colorScheme: "dark",
    storage: { "foxshell.groups": JSON.stringify([groupStaging, groupLab]) },
  });
  await app.waitFor("id:session-staging-api");
  expect(app.shows("id:ai-panel")).toBe(false);

  // Double-clicking the saved connection opens a live terminal for it.
  await app.press("id:session-staging-api");
  await app.press("id:session-staging-api");
  await app.waitFor("id:tab-dot-online-staging-api", { timeout: 8000 });
  // The tab starts with AI closed; the demo opens it explicitly.
  expect(app.shows("id:ai-panel")).toBe(false);
  await app.press("id:ai-toggle");
  await app.waitFor("id:ai-panel");
  expect(app.value("id:ai-model-label")).toBe("deepseek-chat");
  // Native input lands after the new tab's terminal and AI panel have taken
  // focus; wait for the opening animations instead of typing into a moving UI.
  await app.wait(700);

  await sendAIMessage(app, "帮我快速检查一下服务器的健康状况，重点关注磁盘、内存和 nginx。");
  await waitForText(app, "暂时没有发现需要处理的异常");
  await waitIdle(app);
  // The safe read-only checks, including systemctl status, ran automatically
  // and are shown as completed.
  expect(hasText(app, "df -h /")).toBe(true);
  expect(hasText(app, "free -h")).toBe(true);
  expect(hasText(app, "systemctl status nginx")).toBe(true);
  expect(hasText(app, "已完成")).toBe(true);
  // Let the terminal and the assistant's finished Markdown frame repaint fully
  // before the native screenshot is taken.
  await app.wait(1800);

  await app.screenshot("shell-and-ai");
});

test("zmodem state parsing and formatting helpers", () => {
  expect(parseZmodemState("not json")).toBeNull();
  expect(parseZmodemState("")).toBeNull();
  expect(parseZmodemState(JSON.stringify({ kind: "upload", phase: "bogus" }))).toBeNull();
  const parsed = parseZmodemState(
    JSON.stringify({ id: 3, kind: "download", phase: "active", name: "a.bin", done: 2048, total: 8192, filesDone: 1, filesTotal: 3, speed: 512 }),
  );
  expect(parsed).not.toBeNull();
  if (!parsed) return;
  expect(parsed.kind).toBe("download");
  expect(parsed.name).toBe("a.bin");
  expect(formatBytes(0)).toBe("0 B");
  expect(formatBytes(1536)).toBe("1.50 KB");
  expect(formatBytes(5 * 1024 * 1024)).toBe("5.00 MB");
  expect(zmodemPercent(parsed)).toBe(25);
  expect(zmodemTitle(parsed)).toBe("正在接收");
  expect(zmodemDetail(parsed)).toBe("2.00 KB / 8.00 KB · 25% · 512 B/s · 2/3");
});

test("terminal zmodem progress bar cancels and reports completion", async () => {
  const app = await openWide();
  await startMockSession(app, "zmodem-bar");

  // Choosing files for rz.
  testEmitZmodemState(
    "zmodem-bar",
    JSON.stringify({ id: 1, kind: "upload", phase: "picking", name: "", done: 0, total: 0, filesDone: 0, filesTotal: 0, speed: 0 }),
  );
  await app.waitFor("id:zmodem-bar");
  await waitForText(app, "选择要上传的文件…");
  expect(app.shows("id:zmodem-cancel")).toBe(true);

  // Active upload: name, bytes, percentage, speed and file position.
  testEmitZmodemState(
    "zmodem-bar",
    JSON.stringify({ id: 1, kind: "upload", phase: "active", name: "report.bin", done: 512 * 1024, total: 1024 * 1024, filesDone: 0, filesTotal: 2, speed: 128 * 1024 }),
  );
  await waitForText(app, "report.bin");
  await waitForText(app, "50%");
  await waitForText(app, "1/2");
  expect(app.texts().some((t) => t.includes("512 KB / 1.00 MB"))).toBe(true);

  // Pressing cancel while a transfer is active must not close the bar by itself.
  await app.press("id:zmodem-cancel");
  expect(app.shows("id:zmodem-bar")).toBe(true);

  // A final event removes the bar and surfaces the result as a toast.
  testEmitZmodemState(
    "zmodem-bar",
    JSON.stringify({ id: 1, kind: "upload", phase: "done", name: "report.bin", done: 1024 * 1024, total: 1024 * 1024, filesDone: 2, filesTotal: 2, speed: 0, message: "已上传 2 个文件" }),
  );
  await app.waitFor("id:zmodem-bar", { state: "gone" });
  await waitForText(app, "已上传 2 个文件");

  // An sz download state uses the download direction and formats its progress.
  testEmitZmodemState(
    "zmodem-bar",
    JSON.stringify({ id: 2, kind: "download", phase: "active", name: "logs.tar.gz", done: 1024, total: 4096, filesDone: 0, filesTotal: 0, speed: 0 }),
  );
  await app.waitFor("id:zmodem-bar");
  await waitForText(app, "正在接收");
  await waitForText(app, "logs.tar.gz");
  await waitForText(app, "25%");
  // A malformed event is ignored and leaves the running bar intact.
  testEmitZmodemState("zmodem-bar", "not json");
  expect(app.shows("id:zmodem-bar")).toBe(true);
  testEmitZmodemState(
    "zmodem-bar",
    JSON.stringify({ id: 2, kind: "download", phase: "error", name: "logs.tar.gz", done: 1024, total: 4096, filesDone: 0, filesTotal: 0, speed: 0, message: "接收失败：SSH 连接已断开。" }),
  );
  await app.waitFor("id:zmodem-bar", { state: "gone" });
  await waitForText(app, "接收失败：SSH 连接已断开。");
});
