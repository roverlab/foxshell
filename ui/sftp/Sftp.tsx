// The SFTP workspace embedded in one connection tab, shown in a right-side
// column mutually exclusive with the AI assistant panel. The component stays
// mounted while collapsed or while another tab is active, so its SFTP
// connection, directories, selections, editor and transfers survive every
// layout change. It is only unmounted when its owning connection tab closes.
import { computed, cleanup, effect, Scroll, signal, Text, untracked, View } from "nsgo";
import { Input } from "nsgo/base";
import { ContextMenu, MenuItem, MenuSeparator, Tooltip } from "nsgo/ui";
import {
  localDroppedFiles,
  localList,
  localPickDirectory,
  localPickUploadFile,
  sftpClose,
  sftpDelete,
  sftpDownload,
  sftpList,
  sftpOpen,
  sftpReadText,
  sftpUpload,
  sftpWriteText,
  type DirListing,
  type FileEntry,
} from "xshell";
import { C, EASE, FS, FONT_MONO, FONT_UI, motion, R, scrollTheme } from "../theme";
import { Icon, type IconName } from "../icons";
import { FieldBox, INPUT_TEXT, IconTile, UiButton, UiIconButton } from "../ui";
import { toast } from "../toast";
import { DialogHeader, ModalFooter, ModalShell } from "../components/Dialog";
import { AUTH_KEY, type FilePanelMode, type Session, type SSHKey } from "../data";
import type { TransferDirection } from "./transfer";

type RemoteState = "connecting" | "ready" | "error";
type TransferStatus = "进行中" | "已完成" | "失败";

interface TransferRow {
  id: number;
  name: string;
  status: TransferStatus;
  detail: string;
  size: string;
  localPath: string;
  direction: TransferDirection;
  remotePath: string;
  speed: string;
  ok: boolean;
}

export interface FileConfirmOptions {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
}

/** App-level confirmation service; resolves true when the user confirms. */
export type FileConfirm = (options: FileConfirmOptions) => Promise<boolean>;

export interface FileWorkspaceStatus {
  running: number;
  uploads: number;
  downloads: number;
  unsaved: boolean;
}

export interface FileEditorOverlayState {
  owner: string;
  path: string;
  name: string;
  content: string;
  saving: boolean;
  error: string;
  dirty: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

// The editor dialog is rendered at the app root so it covers the whole window
// even when the file panel is only a 40% dock or sits inside a hidden tab.
export const fileEditorOverlay = signal<FileEditorOverlayState | null>(null);

export function FileEditorDialog() {
  const cur = (): FileEditorOverlayState | null => fileEditorOverlay();
  const editSaving = () => cur()?.saving ?? false;
  const editContent = () => cur()?.content ?? "";
  const editError = () => cur()?.error ?? "";
  const editPath = () => cur()?.path ?? "";
  const close = () => {
    const state = cur();
    if (state) state.onCancel();
  };
  return (
    <If when={fileEditorOverlay() !== null}>
      {() => (
        <ModalShell
          testID="sftp-editor-dialog"
          width={860}
          height={620}
          zIndex={420}
          onEscape={close}
        >
          <DialogHeader
            testID="sftp-editor-title"
            icon="pencil"
            title="编辑远程文件"
            subtitle={editPath()}
            subtitleTestID="sftp-editor-path"
            subtitleMono
            onClose={close}
            closeTestID="sftp-editor-close"
          />
          <View
            style={{
              flexGrow: 1,
              minHeight: 0,
              flexDirection: "column",
              gap: 8,
              paddingLeft: 20,
              paddingRight: 20,
              paddingTop: 6,
              paddingBottom: 14,
            }}
          >
            {editError() !== "" ? (
              <View
                testID="sftp-editor-error"
                style={{
                  flexShrink: 0,
                  paddingLeft: 10,
                  paddingRight: 10,
                  paddingTop: 7,
                  paddingBottom: 7,
                  borderRadius: R.md,
                  backgroundColor: C.dangerSoft,
                  borderWidth: 1,
                  borderColor: C.dangerLine,
                }}
              >
                <Text style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.danger }}>{editError()}</Text>
              </View>
            ) : null}
            <View
              style={{
                flexGrow: 1,
                minHeight: 0,
                backgroundColor: C.bgInput,
                borderWidth: 1,
                borderColor: C.border,
                borderRadius: R.lg,
                paddingLeft: 12,
                paddingRight: 8,
                paddingTop: 8,
                paddingBottom: 8,
              }}
            >
              <Input
                testID="sftp-editor-input"
                multiline={true}
                scrollbar={true}
                autoFocus={true}
                value={editContent()}
                onChange={(e) => {
                  const state = cur();
                  if (state) state.onChange(e.value);
                }}
                style={{
                  ...INPUT_TEXT(),
                  flexGrow: 1,
                  minHeight: 0,
                  height: undefined,
                  fontFamily: FONT_MONO,
                  fontSize: FS.sm,
                  lineHeight: 19,
                }}
              />
            </View>
          </View>
          <ModalFooter
            hint={
              <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textFaint }}>
                UTF-8 纯文本 · 保存后直接写回远程文件
              </Text>
            }
          >
            <UiButton
              testID="sftp-editor-cancel"
              label="取消"
              variant="secondary"
              disabled={editSaving()}
              onPress={close}
            />
            <UiButton
              testID="sftp-editor-save"
              label={editSaving() ? "保存中…" : "保存"}
              variant="primary"
              disabled={editSaving()}
              onPress={() => {
                const state = cur();
                if (state) state.onSave();
              }}
            />
          </ModalFooter>
        </ModalShell>
      )}
    </If>
  );
}

const ROW_H = 30;

const inputStyle = computed(() => ({
  ...INPUT_TEXT(),
  fontFamily: FONT_MONO,
  fontSize: FS.sm,
  lineHeight: 18,
  letterSpacing: -0.1,
}));

function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

function formatSize(bytes: number): string {
  const n = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (n < 1024) return `${n} Byte`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[u]}`;
}

function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "";
  return `${formatSize(Math.round(bytesPerSec))}/s`;
}

// modified comes back like "2026/12/22 11:24"; show "12-22 11:24".
function formatTime(text: string): string {
  const m = /^\d{4}[-\/](\d{2})[-\/](\d{2})[ T](\d{2}:\d{2})/.exec(text ?? "");
  return m ? `${m[1]}-${m[2]} ${m[3]}` : text ?? "";
}

function joinRemote(dir: string, name: string): string {
  if (dir.endsWith("/")) return dir + name;
  return dir + "/" + name;
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] ?? p;
}

function samePath(a: string, b: string): boolean {
  const norm = (v: string) => v.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

// A directory listing shows a leading ".." row for its parent directory,
// except at a filesystem root where no parent exists.
function withParentEntry(listing: DirListing | null): FileEntry[] {
  const entries = listing?.entries ?? [];
  const parent = listing?.parent ?? "";
  if (!parent) return entries;
  return [{ name: "..", path: parent, size: 0, isDir: true, isLink: false, modified: "" }, ...entries];
}

// ---- Building blocks ------------------------------------------------------

function FileRow(props: {
  entry: () => FileEntry;
  selected: () => boolean;
  onSelect: () => void;
  onOpen: (e: FileEntry) => void;
  menu?: (entry: () => FileEntry) => any;
  menuOpen?: () => boolean;
  onMenuOpenChange?: (open: boolean) => void;
  testPrefix: string;
}) {
  const hover = signal(false);
  const e = () => props.entry();
  const name = () => e().name ?? "";
  const iconColor = () => {
    if (props.selected()) return C.text;
    return e().isDir ? C.textSecondary : C.textMuted;
  };
  const row = (
    <View
      testID={`${props.testPrefix}-entry-${name()}`}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      onPress={(ev) => {
        const entry = e();
        props.onSelect();
        if (ev.clickCount >= 2) props.onOpen(entry);
      }}
      style={{
        height: ROW_H,
        marginLeft: 4,
        marginRight: 4,
        paddingLeft: 8,
        paddingRight: 8,
        borderRadius: R.md,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        backgroundColor: props.selected() ? C.bgSelected : hover() ? C.bgHover : "transparent",
        cursor: "pointer",
        transitionProperty: "background-color",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
        overflow: "hidden",
      }}
    >
      <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7, overflow: "hidden" }}>
        <View style={{ width: 14, height: 14, flexShrink: 0 }}>
          <Icon name={e().isDir ? "folder" : e().isLink ? "link" : "file"} size={14} color={iconColor()} />
        </View>
        <Text
          style={{
            numberOfLines: 1,
            textOverflow: "ellipsis",
            flexGrow: 1,
            fontFamily: FONT_UI,
            fontSize: 13,
            lineHeight: 18,
            fontWeight: props.selected() ? 500 : 400,
            color: props.selected() ? C.text : C.textSecondary,
          }}
        >
          {name()}
        </Text>
      </View>
      <Text
        style={{
          width: 76,
          numberOfLines: 1,
          textAlign: "right",
          fontFamily: FONT_MONO,
          fontSize: 11,
          lineHeight: 16,
          letterSpacing: -0.1,
          color: C.textMuted,
        }}
      >
        {e().isDir ? "" : formatSize(e().size ?? 0)}
      </Text>
      <Text
        style={{
          width: 88,
          numberOfLines: 1,
          textAlign: "right",
          fontFamily: FONT_MONO,
          fontSize: 11,
          lineHeight: 16,
          letterSpacing: -0.1,
          color: C.textMuted,
        }}
      >
        {formatTime(e().modified ?? "")}
      </Text>
    </View>
  );
  if (!props.menu) return row;
  return (
    <ContextMenu
      testID={`${props.testPrefix}-context-${name()}`}
      open={props.menuOpen ? props.menuOpen() : false}
      onOpenChange={({ open }) => {
        if (props.onMenuOpenChange) props.onMenuOpenChange(open);
      }}
      trigger={row}
    >
      {props.menu(e)}
    </ContextMenu>
  );
}

// FileTable is one pane's column header and scrollable rows. Rows select on a
// click and open (directories: enter, files: edit) on a double click.
function FileTable(props: {
  entries: () => FileEntry[];
  isEmpty?: () => boolean;
  selected: () => string;
  onSelect: (name: string) => void;
  onOpen: (e: FileEntry) => void;
  menu?: (entry: () => FileEntry) => any;
  menuState?: () => { pane: string; name: string } | null;
  onMenuOpenChange?: (pane: string, name: string, open: boolean) => void;
  testPrefix: string;
  emptyText?: string;
}) {
  return (
    <View style={{ flexGrow: 1, minHeight: 0, flexDirection: "column" }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 4,
          paddingBottom: 4,
          borderBottomWidth: 1,
          borderBottomColor: C.borderSoft,
          flexShrink: 0,
        }}
      >
        <Text style={{ flexGrow: 1, minWidth: 0, numberOfLines: 1, textOverflow: "ellipsis", fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, fontWeight: 500, letterSpacing: 0.4, color: C.textMuted }}>名称</Text>
        <Text style={{ width: 76, textAlign: "right", fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, fontWeight: 500, letterSpacing: 0.4, color: C.textMuted }}>大小</Text>
        <Text style={{ width: 88, textAlign: "right", fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, fontWeight: 500, letterSpacing: 0.4, color: C.textMuted }}>修改时间</Text>
      </View>
      <Scroll scrollbar={scrollTheme()} style={{ flexGrow: 1, minHeight: 0, backgroundColor: "transparent" }}>
        <View style={{ flexDirection: "column", paddingTop: 2, paddingBottom: 6 }}>
          <Each of={props.entries()} key={(e) => e.path ?? e.name}>
            {(entry) => {
              const name = () => entry().name ?? "";
              return (
                <FileRow
                  entry={entry}
                  selected={() => props.selected() === name()}
                  onSelect={() => props.onSelect(name())}
                  onOpen={(e) => props.onOpen(e)}
                  menu={name() === ".." ? undefined : props.menu}
                  menuOpen={() => {
                    const cur = props.menuState ? props.menuState() : null;
                    return !!cur && cur.pane === props.testPrefix && cur.name === name();
                  }}
                  onMenuOpenChange={(open) => {
                    if (props.onMenuOpenChange) props.onMenuOpenChange(props.testPrefix, name(), open);
                  }}
                  testPrefix={props.testPrefix}
                />
              );
            }}
          </Each>
          {(props.isEmpty ? props.isEmpty() : props.entries().length === 0) ? (
            <View style={{ alignItems: "center", justifyContent: "center", paddingTop: 30, paddingBottom: 24, gap: 8 }}>
              <IconTile icon="folder" size={28} iconSize={14} tone="neutral" />
              <Text style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.textMuted }}>
                {props.emptyText ?? "此目录为空"}
              </Text>
            </View>
          ) : null}
        </View>
      </Scroll>
    </View>
  );
}

function TipButton(props: {
  testID: string;
  tip: string;
  icon: IconName;
  onPress: () => void;
  active?: () => boolean;
  tone?: "default" | "danger" | "accent";
}) {
  return (
    <Tooltip
      text={props.tip}
      placement="bottom"
      trigger={
        <UiIconButton
          testID={props.testID}
          label={props.tip}
          icon={props.icon}
          size={28}
          iconSize={15}
          radius={R.md}
          active={props.active}
          tone={props.tone}
          onPress={props.onPress}
        />
      }
    />
  );
}

// Compact per-pane path header used by the dual local/remote layout.
function PaneHead(props: {
  label: string;
  loading?: () => boolean;
  pathTestID: string;
  refreshTestID: string;
  refreshLabel: string;
  path: () => string;
  onPathChange: (v: string) => void;
  onGo: () => void;
  onRefresh: () => void;
}) {
  return (
    <View
      style={{
        height: 36,
        flexShrink: 0,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingLeft: 10,
        paddingRight: 8,
        borderBottomWidth: 1,
        borderBottomColor: C.borderSoft,
      }}
    >
      <Text
        style={{
          width: 52,
          flexShrink: 0,
          fontFamily: FONT_UI,
          fontSize: 11,
          fontWeight: 600,
          lineHeight: 16,
          letterSpacing: 0.4,
          color: C.textMuted,
        }}
      >
        {props.label}
      </Text>
      <FieldBox height={28} style={{ paddingLeft: 8, paddingRight: 8 }}>
        <View style={{ width: 13, height: 13, marginRight: 5 }}>
          <Icon name="folder" size={13} color={C.textMuted} />
        </View>
        <Input
          testID={props.pathTestID}
          value={props.path()}
          onChange={(e) => props.onPathChange(e.value)}
          onSubmit={props.onGo}
          style={inputStyle()}
        />
      </FieldBox>
      {props.loading?.() ? (
        <Text testID="sftp-remote-loading" style={{ flexShrink: 0, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
          加载中
        </Text>
      ) : null}
      <UiIconButton
        testID={props.refreshTestID}
        label={props.refreshLabel}
        icon="refresh-cw"
        size={26}
        iconSize={14}
        radius={R.md}
        onPress={props.onRefresh}
      />
    </View>
  );
}

// ---- One tab's file workspace --------------------------------------------

export function SftpWorkspace(props: {
  tabId: string;
  session: () => Session | null;
  keys?: () => SSHKey[];
  active: () => boolean;
  mode: () => FilePanelMode;
  localVisible: () => boolean;
  initialDir?: string;
  onDirChange?: (dir: string) => void;
  onToggleLocal: () => void;
  onCollapse: () => void;
  onRequestPassword: () => void;
  onStatus: (status: FileWorkspaceStatus) => void;
  confirm: FileConfirm;
}) {
  const s = untracked(() => props.session());
  if (!s) return null;
  const owner = props.tabId;
  const sessionName = s.name;
  const host = s.host;
  const port = s.port;
  const username = s.username;
  const password = s.password;
  // Login mode is exclusive: a key session never sends the stored password.
  const useKey = s.authType === AUTH_KEY;
  const key = useKey ? (props.keys ? props.keys().find((k) => k.id === s.keyId) ?? null : null) : null;
  const keyData = key?.privateKey ?? "";
  const keyPass = key?.passphrase ?? "";

  const local = signal<DirListing | null>(null);
  const remote = signal<DirListing | null>(null);
  const localSel = signal("");
  const remoteSel = signal("");
  const localPath = signal("");
  const remotePath = signal("");
  const remoteState = signal<RemoteState>("connecting");
  const remoteLoading = signal(false);
  const remoteError = signal("");
  const localError = signal("");
  const dragOver = signal(false);
  const transfers = signal<TransferRow[]>([]);
  const logs = signal<string[]>([]);
  const bottomTab = signal<"transfer" | "log">("transfer");
  const drawerOpen = signal(false);
  // One stable open-menu state lives here rather than in a row: right-click
  // also selects the row, and a row's own state would be lost on re-render.
  const contextMenu = signal<{ pane: string; name: string } | null>(null);

  let connID = "";
  let home = "/";
  let disposed = false;
  let transferSeq = 0;
  let editRequestSeq = 0;
  let remoteListSeq = 0;

  const localShown = () => props.localVisible();
  const visible = () => props.active() && props.mode() !== "collapsed";

  const appendLog = (line: string) => {
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    logs.set([...logs(), `${hh}:${mm}:${ss}  ${line}`].slice(-300));
  };

  const notifyError = (msg: string) => {
    toast.show(msg, "error");
    appendLog(msg);
  };

  const loadLocal = (dir: string) => {
    try {
      const l = localList(dir);
      local.set(l);
      localPath.set(l.path ?? "");
      localSel.set("");
      localError.set("");
    } catch (e) {
      const msg = errText(e);
      localError.set(msg);
      notifyError(msg);
    }
  };

  const applyRemote = (l: DirListing) => {
    remote.set(l);
    remotePath.set(l.path ?? "");
    remoteSel.set("");
    if (l.path) props.onDirChange?.(l.path);
  };

  const remoteEntries = computed(() => withParentEntry(remote()));
  const localEntries = computed(() => withParentEntry(local()));

  const loadRemote = async (dir: string) => {
    if (remoteState() !== "ready" || connID === "") return;
    const seq = ++remoteListSeq;
    remoteLoading.set(true);
    try {
      const l = await sftpList(connID, dir);
      if (disposed || seq !== remoteListSeq) return;
      applyRemote(l);
    } catch (e) {
      if (disposed || seq !== remoteListSeq) return;
      const msg = errText(e);
      // The backend reports a missing/closed SFTP session with this wording.
      // Surface the reconnect/retry state in the file area only; the shell and
      // AI helper are untouched.
      if (msg.indexOf("SFTP 连接已断开") >= 0) {
        remoteState.set("error");
        remoteError.set(msg);
      }
      notifyError(msg);
    } finally {
      if (!disposed && seq === remoteListSeq) remoteLoading.set(false);
    }
  };

  const connect = async () => {
    if (connID !== "") {
      sftpClose(connID);
      connID = "";
    }
    remoteState.set("connecting");
    remoteError.set("");
    appendLog(`正在连接 ${username}@${host}:${port} ...`);
    try {
      const res = await sftpOpen(host, port, username, useKey ? "" : password, keyData, keyPass);
      if (disposed) {
        if (res.connID) sftpClose(res.connID);
        return;
      }
      connID = res.connID ?? "";
      home = res.home ?? "/";
      remoteListSeq++;
      remoteLoading.set(false);
      const startDir = (props.initialDir ?? "").trim();
      remoteState.set("ready");
      if (startDir && res.listing?.path && startDir !== res.listing.path) {
        applyRemote(res.listing);
        void loadRemote(startDir);
      } else {
        applyRemote(res.listing);
      }
      appendLog(`已连接 ${host}:${port}，远程目录 ${home}`);
    } catch (e) {
      if (disposed) return;
      const msg = errText(e);
      remoteState.set("error");
      remoteError.set(msg);
      appendLog(`连接失败：${msg}`);
    }
  };

  // Opening the workspace starts the local listing and the SFTP connection.
  loadLocal("");
  void connect();
  cleanup(() => {
    disposed = true;
    remoteListSeq++;
    editRequestSeq++;
    if (connID !== "") sftpClose(connID);
    if (fileEditorOverlay()?.owner === owner) fileEditorOverlay.set(null);
  });

  // Editor state lives at app level so its modal can cover the window; this
  // host owns the actual save/close behaviour for its own SFTP connection.
  let lastStatus = "";
  effect(() => {
    const rows = transfers();
    const ed = fileEditorOverlay();
    const running = rows.filter((r) => r.status === "进行中");
    const next: FileWorkspaceStatus = {
      running: running.length,
      uploads: running.filter((r) => r.direction === "upload").length,
      downloads: running.filter((r) => r.direction === "download").length,
      unsaved: !!ed && ed.owner === owner && ed.dirty,
    };
    const key = JSON.stringify(next);
    if (key === lastStatus) return;
    lastStatus = key;
    props.onStatus(next);
  });

  const patchTransfer = (id: number, patch: Partial<TransferRow>) => {
    transfers.set(transfers().map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const patchEditor = (patch: Partial<FileEditorOverlayState>) => {
    const cur = fileEditorOverlay();
    if (!cur || cur.owner !== owner) return;
    fileEditorOverlay.set({ ...cur, ...patch });
  };

  const saveEditor = async () => {
    const cur = fileEditorOverlay();
    if (!cur || cur.owner !== owner || cur.saving) return;
    const savingState: FileEditorOverlayState = { ...cur, saving: true, error: "" };
    fileEditorOverlay.set(savingState);
    try {
      await sftpWriteText(connID, cur.path, cur.content);
      if (disposed || fileEditorOverlay()?.owner !== owner) return;
      fileEditorOverlay.set(null);
      toast.show(`已保存：${cur.name}（${sessionName}）`);
      appendLog(`保存完成：${cur.path}`);
      const r = remote();
      await loadRemote(r?.path ?? home);
    } catch (e) {
      if (disposed) return;
      const msg = errText(e);
      patchEditor({ saving: false, error: msg });
      notifyError(`保存失败：${msg}`);
    }
  };

  const closeEditor = async () => {
    const cur = fileEditorOverlay();
    if (!cur || cur.owner !== owner || cur.saving) return;
    if (cur.dirty) {
      const ok = await props.confirm({
        title: "放弃未保存的修改？",
        message: `${cur.path}\n有尚未保存的修改，关闭后这些修改将丢失。`,
        confirmLabel: "放弃修改",
        danger: true,
      });
      if (!ok) return;
      if (disposed) return;
    }
    if (fileEditorOverlay()?.owner === owner) fileEditorOverlay.set(null);
    editRequestSeq++;
  };

  const openRemoteEditor = async (picked: FileEntry) => {
    const name = picked.name ?? "";
    const target = picked.path ?? "";
    if (!name || !target || picked.isDir) return;
    const seq = ++editRequestSeq;
    try {
      const file = await sftpReadText(connID, target);
      if (disposed || seq !== editRequestSeq) return;
      fileEditorOverlay.set({
        owner,
        path: file.path ?? target,
        name,
        content: file.content ?? "",
        saving: false,
        error: "",
        dirty: false,
        onChange: (value: string) =>
          patchEditor({ content: value, dirty: true, error: "" }),
        onSave: () => void saveEditor(),
        onCancel: () => void closeEditor(),
      });
    } catch (e) {
      if (disposed || seq !== editRequestSeq) return;
      const msg = errText(e);
      notifyError(`无法编辑 ${name}：${msg}`);
    }
  };

  const uploadEntry = async (picked: { name?: string; path?: string; size?: number }) => {
    const name = picked.name ?? "";
    const localFile = picked.path ?? "";
    const sizeHint = picked.size ?? 0;
    if (!name || !localFile) return;
    const r = remote();
    if (remoteState() !== "ready" || !r) {
      toast.show("SFTP 尚未连接，无法上传。", "error");
      return;
    }
    const remoteDir = r.path ?? home;
    const remoteTarget = joinRemote(remoteDir, name);
    // Overwrite only after an explicit confirmation naming the target server
    // and full remote path.
    if ((r.entries ?? []).some((e) => e.name === name)) {
      const ok = await props.confirm({
        title: "覆盖远程文件？",
        message: `服务器 ${sessionName} 的目标目录中已存在同名项目：\n${remoteTarget}\n继续上传将覆盖它。`,
        confirmLabel: "覆盖并上传",
        danger: true,
      });
      if (!ok || disposed) return;
    }
    const current = remote();
    if (remoteState() !== "ready" || !current || (current.path ?? home) !== remoteDir) {
      // The directory changed while the confirmation was open; never silently
      // redirect the upload to a different directory.
      toast.show("远程目录已变化，请重新上传。", "info");
      return;
    }
    const id = ++transferSeq;
    const started = Date.now();
    transfers.set([
      ...transfers(),
      {
        id,
        name,
        status: "进行中",
        detail: "",
        size: sizeHint > 0 ? formatSize(sizeHint) : "—",
        localPath: localFile,
        direction: "upload",
        remotePath: remoteTarget,
        speed: "",
        ok: true,
      },
    ]);
    bottomTab.set("transfer");
    appendLog(`上传开始：${localFile} → ${remoteTarget}`);
    try {
      const res = await sftpUpload(connID, localFile, remoteDir);
      if (disposed) return;
      const secs = Math.max(0.001, (Date.now() - started) / 1000);
      const size = res.size ?? 0;
      const target = res.remotePath ?? remoteTarget;
      patchTransfer(id, {
        status: "已完成",
        size: formatSize(size),
        remotePath: target,
        speed: formatSpeed(size / secs),
        ok: true,
      });
      toast.show(`上传完成：${name}（${sessionName}）`);
      appendLog(`上传完成：${target}（${formatSize(size)}）`);
      await loadRemote(remoteDir);
    } catch (e) {
      if (disposed) return;
      const msg = errText(e);
      patchTransfer(id, { status: "失败", detail: msg, speed: "", ok: false });
      notifyError(`上传失败：${msg}`);
    }
  };

  const uploadPicked = async () => {
    if (remoteState() !== "ready") {
      toast.show("SFTP 尚未连接，无法上传。", "error");
      return;
    }
    try {
      const picked = await localPickUploadFile();
      const localFile = String(picked ?? "").trim();
      if (localFile === "" || disposed) return;
      await uploadEntry({ name: baseName(localFile), path: localFile, size: 0 });
    } catch (e) {
      if (disposed) return;
      notifyError(`无法选择上传文件：${errText(e)}`);
    }
  };

  // uploadDropped uploads files dragged in from outside the app (Explorer,
  // Finder, desktop) to the current remote directory, one after another.
  const uploadDropped = async (uris: string[]) => {
    if (remoteState() !== "ready") {
      toast.show("SFTP 尚未连接，无法上传。", "error");
      return;
    }
    const dropped = localDroppedFiles(uris);
    const files = dropped.filter((f) => !f.error && !f.isDir && (f.path ?? "") !== "");
    const skippedDirs = dropped.filter((f) => f.error === "" && f.isDir).map((f) => f.name ?? "");
    const errors = dropped.filter((f) => (f.error ?? "") !== "");
    if (dropped.length === 0) return;
    if (files.length === 0) {
      if (skippedDirs.length > 0) {
        toast.show(`暂不支持上传文件夹：${skippedDirs.join("、")}`, "info");
        appendLog(`拖放上传已忽略文件夹：${skippedDirs.join("、")}`);
      } else if (errors.length > 0) {
        notifyError(errors[0].error ?? "无法读取拖入的文件。");
      }
      return;
    }
    for (const f of files) {
      await uploadEntry({ name: f.name ?? "", path: f.path ?? "", size: f.size ?? 0 });
    }
    if (skippedDirs.length > 0 || errors.length > 0) {
      const parts: string[] = [`已上传 ${files.length} 个文件`];
      if (skippedDirs.length > 0) parts.push(`已跳过文件夹：${skippedDirs.join("、")}`);
      if (errors.length > 0) parts.push(`无法读取：${errors.map((f) => f.name ?? f.path ?? "").join("、")}`);
      appendLog(`拖放上传：${parts.join("；")}`);
      toast.show(parts.join("；"), errors.length > 0 ? "error" : "info");
    }
  };

  const downloadEntry = async (picked: FileEntry, chosenDir?: string) => {
    const name = picked.name ?? "";
    const remoteFile = picked.path ?? "";
    const sizeHint = picked.size ?? 0;
    if (!name || !remoteFile) return;
    if (remoteState() !== "ready") {
      toast.show("SFTP 尚未连接，无法下载。", "error");
      return;
    }
    let localDir = chosenDir ?? "";
    if (localDir === "") {
      const l = local();
      if (localShown() && l && l.path) {
        localDir = l.path;
      } else {
        // Single-column mode has no visible local destination: ask the user
        // to choose one instead of guessing.
        localDir = await pickDownloadDirectory();
        if (localDir === "" || disposed) return;
      }
    }
    let listing: DirListing | null = null;
    try {
      listing = localList(localDir);
    } catch (e) {
      notifyError(`无法使用本地目录 ${localDir}：${errText(e)}`);
      return;
    }
    if (!listing || !listing.path) {
      notifyError("本地目录尚未就绪。");
      return;
    }
    localDir = listing.path;
    if ((listing.entries ?? []).some((e) => e.name === name)) {
      const ok = await props.confirm({
        title: "覆盖本地文件？",
        message: `本地目录中已存在同名项目：\n${joinRemote(localDir, name)}\n继续下载将覆盖它。`,
        confirmLabel: "覆盖并下载",
        danger: true,
      });
      if (!ok || disposed) return;
    }
    const id = ++transferSeq;
    const started = Date.now();
    const sep = localDir.indexOf("\\") >= 0 && localDir.indexOf("/") < 0 ? "\\" : "/";
    const localTarget = localDir.endsWith(sep) ? localDir + name : localDir + sep + name;
    transfers.set([
      ...transfers(),
      {
        id,
        name,
        status: "进行中",
        detail: "",
        size: sizeHint > 0 ? formatSize(sizeHint) : "—",
        localPath: localTarget,
        direction: "download",
        remotePath: remoteFile,
        speed: "",
        ok: true,
      },
    ]);
    bottomTab.set("transfer");
    appendLog(`下载开始：${remoteFile} → ${localTarget}`);
    try {
      const res = await sftpDownload(connID, remoteFile, localDir);
      if (disposed) return;
      const secs = Math.max(0.001, (Date.now() - started) / 1000);
      const size = res.size ?? 0;
      const target = res.localPath ?? localTarget;
      patchTransfer(id, {
        status: "已完成",
        size: formatSize(size),
        localPath: target,
        speed: formatSpeed(size / secs),
        ok: true,
      });
      toast.show(`下载完成：${name}（${sessionName}）`);
      appendLog(`下载完成：${target}（${formatSize(size)}）`);
      const cur = local();
      if (!cur || !cur.path || samePath(cur.path, localDir)) loadLocal(localDir);
    } catch (e) {
      if (disposed) return;
      const msg = errText(e);
      patchTransfer(id, { status: "失败", detail: msg, speed: "", ok: false });
      notifyError(`下载失败：${msg}`);
    }
  };

  const pickDownloadDirectory = async (): Promise<string> => {
    try {
      const picked = await localPickDirectory();
      return String(picked ?? "").trim();
    } catch (e) {
      if (!disposed) notifyError(`无法选择下载位置：${errText(e)}`);
      return "";
    }
  };

  const downloadToPicked = async (picked: FileEntry) => {
    const dir = await pickDownloadDirectory();
    if (dir === "" || disposed) return;
    await downloadEntry(picked, dir);
  };

  const deleteEntry = async (picked: FileEntry) => {
    const name = picked.name ?? "";
    const target = picked.path ?? "";
    const isDir = !!picked.isDir;
    if (!name || !target) return;
    const r = remote();
    if (remoteState() !== "ready" || !r) {
      toast.show("SFTP 尚未连接，无法删除。", "error");
      return;
    }
    const ok = await props.confirm({
      title: isDir ? "删除远程目录？" : "删除远程文件？",
      message: `服务器 ${sessionName}\n${target}${isDir ? "\n目录及其中的全部内容将被递归删除，此操作无法恢复。" : "\n此操作无法恢复。"}`,
      confirmLabel: "删除",
      danger: true,
    });
    if (!ok || disposed) return;
    const dir = r.path ?? home;
    appendLog(`删除开始：${target}`);
    try {
      await sftpDelete(connID, target);
      if (disposed) return;
      toast.show(`已删除${isDir ? "目录" : "文件"}：${name}（${sessionName}）`);
      appendLog(`删除完成：${target}`);
      await loadRemote(dir);
    } catch (e) {
      if (disposed) return;
      const msg = errText(e);
      notifyError(`删除 ${name} 失败：${msg}`);
    }
  };

  const refreshSide = (side: "local" | "remote") => {
    if (side === "local") {
      const l = local();
      loadLocal(l?.path ?? "");
    } else if (remoteState() === "ready") {
      const r = remote();
      void loadRemote(r?.path ?? home);
    }
  };

  const runningRows = () => transfers().filter((t) => t.status === "进行中");
  const runningCount = () => runningRows().length;
  const summaryText = () => {
    const total = transfers().length;
    if (total === 0) return "";
    const parts: string[] = [];
    const run = runningCount();
    const fail = transfers().filter((t) => t.status === "失败").length;
    const done = transfers().filter((t) => t.status === "已完成").length;
    if (run > 0) parts.push(`${run} 个进行中`);
    if (fail > 0) parts.push(`${fail} 个失败`);
    if (done > 0 || parts.length === 0) parts.push(`${done} 个已完成`);
    return parts.join(" · ");
  };
  const runningSummary = () => {
    const r = runningRows()[0];
    if (!r) return "";
    return `正在${r.direction === "upload" ? "上传" : "下载"} ${r.name}`;
  };
  const setContextMenuOpen = (pane: string, name: string, open: boolean) => {
    if (open) {
      contextMenu.set({ pane, name });
      return;
    }
    const cur = contextMenu();
    if (cur && cur.pane === pane && cur.name === name) contextMenu.set(null);
  };

  const remotePane = (
    <View style={{ flexGrow: 1, flexBasis: 0, minWidth: 0, flexDirection: "column" }}>
      <PaneHead
        label="远程文件"
        loading={remoteLoading}
        pathTestID="sftp-remote-path"
        refreshTestID="sftp-remote-refresh"
        refreshLabel="刷新远程文件列表"
        path={remotePath}
        onPathChange={remotePath.set}
        onGo={() => {
          if (remoteState() !== "ready") return;
          void loadRemote(remotePath().trim());
        }}
        onRefresh={() => refreshSide("remote")}
      />
      {remoteState() === "connecting" ? (
        <View testID="sftp-connecting" style={{ flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 20, gap: 8 }}>
          <IconTile icon="server" size={32} iconSize={15} tone="neutral" />
          <Text testID="sftp-connecting-text" style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.textMuted }}>
            正在连接远程文件系统…
          </Text>
        </View>
      ) : remoteState() === "error" ? (
        <View testID="sftp-error" style={{ flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 20, gap: 8 }}>
          <IconTile icon="server" size={32} iconSize={15} tone="danger" />
          <Text style={{ fontFamily: FONT_UI, fontSize: 13, lineHeight: 18, fontWeight: 500, color: C.text }}>
            SFTP 连接失败
          </Text>
          <Text style={{ maxWidth: 360, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.danger, textAlign: "center" }}>
            {remoteError()}
          </Text>
          <Text style={{ maxWidth: 360, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted, textAlign: "center" }}>
            终端与 AI 助手不受影响，可继续使用。
          </Text>
          <View style={{ marginTop: 2, flexDirection: "row", gap: 8 }}>
            <UiButton testID="sftp-retry" label="重新连接" size="sm" variant="secondary" onPress={() => void connect()} />
            <UiButton testID="sftp-reauth" label="重新输入密码" size="sm" variant="secondary" onPress={props.onRequestPassword} />
            <UiButton testID="sftp-error-collapse" label="收起" size="sm" variant="secondary" onPress={props.onCollapse} />
          </View>
        </View>
      ) : (
        <FileTable
          entries={remoteEntries}
          isEmpty={() => (remote()?.entries ?? []).length === 0}
          selected={remoteSel}
          onSelect={remoteSel.set}
          onOpen={(e) => {
            if (e.isDir && e.path) void loadRemote(e.path);
            else if (!e.isDir) void openRemoteEditor(e);
          }}
          menu={(entry) => (
            <>
              <MenuItem
                testID="sftp-remote-menu-download"
                text="下载"
                icon="download"
                onSelect={() => void downloadEntry(entry())}
              />
              {localShown() ? (
                <MenuItem
                  testID="sftp-remote-menu-download-to"
                  text="下载到…"
                  icon="download"
                  onSelect={() => void downloadToPicked(entry())}
                />
              ) : null}
              <MenuItem
                testID="sftp-remote-menu-edit"
                text="编辑"
                icon="pencil"
                disabled={entry().isDir}
                onSelect={() => void openRemoteEditor(entry())}
              />
              <MenuSeparator />
              <MenuItem
                testID="sftp-remote-menu-delete"
                text="删除"
                icon="trash"
                variant="danger"
                onSelect={() => void deleteEntry(entry())}
              />
            </>
          )}
          menuState={contextMenu}
          onMenuOpenChange={setContextMenuOpen}
          testPrefix="sftp-remote"
          emptyText="此目录为空"
        />
      )}
    </View>
  );

  return (
    <View
      testID={`file-panel-${owner}`}
      onFileDragEnter={() => {
        if (remoteState() === "ready") dragOver.set(true);
      }}
      onFileDragLeave={() => dragOver.set(false)}
      onFileDrop={(e) => {
        dragOver.set(false);
        void uploadDropped(e.uris ?? []);
      }}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        display: visible() ? "flex" : "none",
        flexDirection: "column",
        backgroundColor: C.bgCanvas,
        overflow: "hidden",
      }}
    >
      {/* Compact file toolbar */}
      <View
        testID="file-toolbar"
        style={{
          height: 38,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingLeft: 8,
          paddingRight: 6,
          backgroundColor: C.bgPanel,
          borderBottomWidth: 1,
          borderBottomColor: C.borderSoft,
        }}
      >
        <Text
          testID="file-title"
          style={{
            flexShrink: 0,
            fontFamily: FONT_UI,
            fontSize: FS.md,
            fontWeight: 600,
            lineHeight: 18,
            color: C.text,
          }}
        >
          文件管理
        </Text>
        <View style={{ flexGrow: 1, minWidth: 0 }} />
        <TipButton
          testID="sftp-upload"
          tip={`上传文件到 ${remotePath() || home}`}
          icon="upload"
          onPress={() => void uploadPicked()}
        />
        <TipButton
          testID="sftp-dual"
          tip={localShown() ? "缩小显示" : "全屏显示"}
          icon={localShown() ? "minimize-2" : "maximize-2"}
          active={localShown}
          onPress={props.onToggleLocal}
        />
        {!localShown() ? (
          <TipButton
            testID="sftp-close"
            tip="收起文件面板（保留连接、目录与传输）"
            icon="panel-right-close"
            onPress={props.onCollapse}
          />
        ) : null}
      </View>

      {/* Local + remote panes */}
      <View style={{ flexGrow: 1, minHeight: 0, flexDirection: "row" }}>
        <View
          testID="sftp-local-pane"
          style={
            localShown()
              ? { flexGrow: 1, flexBasis: 0, minWidth: 0, flexDirection: "column" }
              : { display: "none", width: 0, flexGrow: 0, flexShrink: 0 }
          }
        >
            <PaneHead
              label="本地文件"
              pathTestID="sftp-local-path"
              refreshTestID="sftp-local-refresh"
              refreshLabel="刷新本地文件列表"
              path={localPath}
              onPathChange={localPath.set}
              onGo={() => loadLocal(localPath().trim())}
              onRefresh={() => refreshSide("local")}
            />
            {localError() !== "" ? (
              <Text style={{ paddingLeft: 14, paddingRight: 14, paddingTop: 4, paddingBottom: 4, fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.danger }}>
                {localError()}
              </Text>
            ) : null}
            <FileTable
              entries={localEntries}
              isEmpty={() => (local()?.entries ?? []).length === 0}
              selected={localSel}
              onSelect={localSel.set}
              onOpen={(e) => {
                if (e.isDir && e.path) loadLocal(e.path);
              }}
              menu={(entry) => (
                <MenuItem
                  testID="sftp-local-menu-upload"
                  text="上传"
                  icon="upload"
                  disabled={remoteState() !== "ready"}
                  onSelect={() => void uploadEntry(entry())}
                />
              )}
              menuState={contextMenu}
              onMenuOpenChange={setContextMenuOpen}
              testPrefix="sftp-local"
              emptyText="此目录为空"
            />
        </View>
        <View
          testID="sftp-pane-divider"
          style={localShown() ? { width: 1, flexShrink: 0, backgroundColor: C.borderSoft } : { display: "none", width: 0, flexShrink: 0 }}
        />
        <View
          testID="sftp-remote-pane"
          style={{ flexGrow: 1, flexBasis: 0, minWidth: 0, flexDirection: "column" }}
        >
          {remotePane}
        </View>
      </View>

      {/* Transfer record / operation log drawer */}
      <View
        testID="sftp-drawer"
        style={{
          height: drawerOpen() ? 140 : 30,
          flexShrink: 0,
          flexDirection: "column",
          borderTopWidth: 1,
          borderTopColor: C.border,
          backgroundColor: C.bgFoot,
        }}
      >
        <View
          style={{
            height: 30,
            flexShrink: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingLeft: 6,
            paddingRight: 10,
            borderBottomWidth: drawerOpen() ? 1 : 0,
            borderBottomColor: C.borderSoft,
          }}
        >
          <UiIconButton
            testID="sftp-drawer-toggle"
            label={drawerOpen() ? "折叠传输记录" : "展开传输记录"}
            icon={drawerOpen() ? "chevron-down" : "chevron-right"}
            size={22}
            iconSize={13}
            radius={R.sm}
            onPress={() => drawerOpen.set(!drawerOpen())}
          />
          <View
            testID="sftp-tab-transfer"
            accessibilityLabel="传输记录"
            onPress={() => {
              bottomTab.set("transfer");
              drawerOpen.set(true);
            }}
            style={{ paddingLeft: 4, paddingRight: 6, height: 24, justifyContent: "center", cursor: "pointer" }}
          >
            <Text
              style={{
                fontFamily: FONT_UI,
                fontSize: 12,
                lineHeight: 16,
                fontWeight: bottomTab() === "transfer" ? 500 : 400,
                color: bottomTab() === "transfer" ? C.text : C.textMuted,
              }}
            >
              {`传输记录 (${transfers().length})`}
            </Text>
          </View>
          {drawerOpen() ? (
            <View
              testID="sftp-tab-log"
              accessibilityLabel="操作日志"
              onPress={() => bottomTab.set("log")}
              style={{ paddingLeft: 6, paddingRight: 6, height: 24, justifyContent: "center", cursor: "pointer" }}
            >
              <Text
                style={{
                  fontFamily: FONT_UI,
                  fontSize: 12,
                  lineHeight: 16,
                  fontWeight: bottomTab() === "log" ? 500 : 400,
                  color: bottomTab() === "log" ? C.text : C.textMuted,
                }}
              >
                操作日志
              </Text>
            </View>
          ) : null}
          <View style={{ flexGrow: 1, minWidth: 6 }} />
          {!drawerOpen() ? (
            <>
              {runningSummary() !== "" ? (
                <Text testID="sftp-drawer-running" style={{ numberOfLines: 1, textOverflow: "ellipsis", fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textSecondary, flexShrink: 1 }}>
                  {runningSummary()}
                </Text>
              ) : null}
              {transfers().length > 0 && summaryText() !== "" ? (
                <Text testID="sftp-drawer-summary" style={{ flexShrink: 0, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                  {summaryText()}
                </Text>
              ) : null}
            </>
          ) : (
            <>
              {summaryText() !== "" ? (
                <Text style={{ flexShrink: 0, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                  {summaryText()}
                </Text>
              ) : null}
              {bottomTab() === "log" && logs().length > 0 ? (
                <UiButton
                  testID="sftp-log-clear"
                  label="清空记录"
                  size="xs"
                  variant="ghost"
                  onPress={() => logs.set([])}
                />
              ) : null}
            </>
          )}
        </View>

        {drawerOpen() ? (
          bottomTab() === "transfer" ? (
            <Scroll scrollbar={scrollTheme()} style={{ flexGrow: 1, minHeight: 0, backgroundColor: "transparent" }}>
              <View style={{ paddingLeft: 10, paddingRight: 10, paddingTop: 4, paddingBottom: 6, flexDirection: "column", gap: 1 }}>
                {transfers().length === 0 ? (
                  <View style={{ alignItems: "center", justifyContent: "center", paddingTop: 16, paddingBottom: 12, flexDirection: "row", gap: 8 }}>
                    <IconTile icon="upload" size={26} iconSize={13} tone="neutral" />
                    <Text style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.textMuted }}>还没有传输任务</Text>
                  </View>
                ) : (
                  <>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 4, paddingRight: 4, paddingBottom: 3 }}>
                      <Text style={{ flexGrow: 1, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>文件名称</Text>
                      <Text style={{ width: 36, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>方向</Text>
                      <Text style={{ width: 76, textAlign: "right", fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>大小</Text>
                      <Text style={{ width: 56, textAlign: "right", fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>状态</Text>
                      <Text style={{ width: 72, textAlign: "right", fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>速度</Text>
                    </View>
                    <Each of={transfers()} key={(r) => String(r.id)}>
                      {(row) => {
                        const r = () => row();
                        return (
                          <View
                            testID={`sftp-transfer-${r().id}`}
                            accessibilityLabel={`${r().direction === "upload" ? "上传" : "下载"} ${r().name}`}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: 10,
                              paddingLeft: 4,
                              paddingRight: 4,
                              paddingTop: 4,
                              paddingBottom: 4,
                              borderRadius: R.sm,
                            }}
                          >
                            <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7 }}>
                              <Icon name={r().direction === "upload" ? "upload" : "download"} size={13} color={r().ok ? C.textSecondary : C.danger} />
                              <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column" }}>
                                <Text
                                  style={{
                                    numberOfLines: 1,
                                    textOverflow: "ellipsis",
                                    fontFamily: FONT_UI,
                                    fontSize: 12,
                                    lineHeight: 16,
                                    fontWeight: 500,
                                    color: r().ok ? C.text : C.textSecondary,
                                  }}
                                >
                                  {r().name}
                                </Text>
                                {!r().ok && r().detail !== "" ? (
                                  <Text style={{ numberOfLines: 1, textOverflow: "ellipsis", fontFamily: FONT_UI, fontSize: 11, lineHeight: 14, color: C.danger }}>
                                    {r().detail}
                                  </Text>
                                ) : null}
                              </View>
                            </View>
                            <Text style={{ width: 36, flexShrink: 0, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                              {r().direction === "upload" ? "上传" : "下载"}
                            </Text>
                            <Text style={{ width: 76, flexShrink: 0, textAlign: "right", fontFamily: FONT_MONO, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                              {r().size}
                            </Text>
                            <Text
                              style={{
                                width: 56,
                                flexShrink: 0,
                                textAlign: "right",
                                fontFamily: FONT_UI,
                                fontSize: 11,
                                lineHeight: 16,
                                fontWeight: r().status === "失败" ? 500 : 400,
                                color: r().status === "失败" ? C.danger : r().status === "进行中" ? C.textSecondary : C.textMuted,
                              }}
                            >
                              {r().status}
                            </Text>
                            <Text style={{ width: 72, flexShrink: 0, textAlign: "right", fontFamily: FONT_MONO, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                              {r().speed || "—"}
                            </Text>
                          </View>
                        );
                      }}
                    </Each>
                  </>
                )}
              </View>
            </Scroll>
          ) : (
            <Scroll scrollbar={scrollTheme()} style={{ flexGrow: 1, minHeight: 0, backgroundColor: "transparent" }}>
              <View style={{ paddingLeft: 12, paddingRight: 16, paddingTop: 6, paddingBottom: 8, flexDirection: "column" }}>
                {logs().length === 0 ? (
                  <Text style={{ paddingLeft: 4, paddingTop: 4, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textMuted }}>
                    暂无日志
                  </Text>
                ) : null}
                <Each of={logs()} key="index">
                  {(line) => {
                    const raw = () => line();
                    const match = () => /^(\d{2}:\d{2}:\d{2})  (.*)$/.exec(raw());
                    return (
                      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingTop: 3, paddingBottom: 3 }}>
                        {match() ? (
                          <Text
                            style={{
                              width: 54,
                              flexShrink: 0,
                              fontFamily: FONT_MONO,
                              fontSize: 11,
                              lineHeight: 18,
                              letterSpacing: -0.1,
                              color: C.textFaint,
                            }}
                          >
                            {match()![1]}
                          </Text>
                        ) : null}
                        <Text
                          style={{
                            flexGrow: 1,
                            minWidth: 0,
                            fontFamily: match() ? FONT_UI : FONT_MONO,
                            fontSize: 12,
                            lineHeight: 18,
                            letterSpacing: match() ? 0 : -0.1,
                            color: C.textSecondary,
                          }}
                        >
                          {match() ? match()![2] : raw()}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
          )
        ) : null}
      </View>

      {/* Drag-and-drop upload hint */}
      {dragOver() ? (
        <View
          testID="sftp-drop-overlay"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 40,
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            backgroundColor: C.accentSoft,
            borderWidth: 2,
            borderColor: C.accent,
            pointerEvents: "none",
          }}
        >
          <Icon name="upload" size={24} color={C.accent} />
          <Text style={{ fontFamily: FONT_UI, fontSize: 14, fontWeight: 600, lineHeight: 20, color: C.accent }}>
            松开以上传文件
          </Text>
          <Text
            style={{
              numberOfLines: 1,
              textOverflow: "ellipsis",
              maxWidth: "80%",
              fontFamily: FONT_MONO,
              fontSize: 11,
              lineHeight: 16,
              color: C.textSecondary,
            }}
          >
            {`${sessionName} · 远程目录 ${remote()?.path ?? home}`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
