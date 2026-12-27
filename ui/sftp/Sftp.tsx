// The SFTP file transfer window: local files on the left, the
// remote server's files on the right, transfer queue and log at the bottom.
// It logs in with the same host, port, user and password as the shell session.
// The chrome matches the shared dialog shell: a quiet title header, hairline
// dividers, monochrome status and a 208px bottom drawer for transfers / logs.
// Connection details are stated once in the header; each pane, row and footer
// carries only the information that belongs to it.
import { computed, cleanup, createAnimatedValue, effect, Scroll, signal, Text, untracked, View } from "nsgo";
import { Input } from "nsgo/base";
import { ContextMenu, MenuItem, MenuSeparator } from "nsgo/ui";
import {
  localDroppedFiles,
  localList,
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
import { C, EASE, FIELD_H, FS, FONT_MONO, FONT_UI, motion, R, scrollTheme, shadowLg } from "../theme";
import { Icon } from "../icons";
import { FieldBox, IconTile, INPUT_TEXT, Segmented, UiButton, UiIconButton } from "../ui";
import { toast } from "../toast";
import { DialogHeader, ModalFooter, ModalShell } from "../components/Dialog";
import { AUTH_KEY, type Session, type SSHKey } from "../data";
import { transferRoute, type TransferDirection } from "./transfer";

type RemoteState = "connecting" | "ready" | "error";
type TransferStatus = "传输中…" | "完成" | "失败";

interface TransferRow {
  id: number;
  name: string;
  status: TransferStatus;
  detail: string;
  progress: string;
  size: string;
  localPath: string;
  direction: TransferDirection;
  remotePath: string;
  speed: string;
  ok: boolean;
}

interface EditorState {
  path: string;
  name: string;
  content: string;
  saving: boolean;
  error: string;
}

const ROW_H = 30;

// The palette is read inside a computed so the SFTP fields follow an
// appearance change instead of freezing the palette they were created with.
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

// modified comes back like "2026/12/22 11:24"; the reference column is 88px
// wide and shows "12-22 11:24".
function formatTime(text: string): string {
  const m = /^\d{4}[-\/](\d{2})[-\/](\d{2})[ T](\d{2}:\d{2})/.exec(text ?? "");
  return m ? `${m[1]}-${m[2]} ${m[3]}` : text ?? "";
}

function joinRemote(dir: string, name: string): string {
  if (dir.endsWith("/")) return dir + name;
  return dir + "/" + name;
}

function pctOf(row: TransferRow): number {
  const n = parseInt(String(row.progress).replace("%", ""), 10);
  if (!Number.isFinite(n)) return row.ok ? 100 : 0;
  return Math.max(0, Math.min(100, n));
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
        if (ev.clickCount >= 2 && entry.isDir) props.onOpen(entry);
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
// click and open directories on a double click.
function FileTable(props: {
  entries: () => FileEntry[];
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
          paddingBottom: 6,
          borderBottomWidth: 1,
          borderBottomColor: C.borderSoft,
          flexShrink: 0,
        }}
      >
        <Text style={{ flexGrow: 1, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, fontWeight: 500, letterSpacing: 0.4, color: C.textMuted }}>名称</Text>
        <Text style={{ width: 76, textAlign: "right", fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, fontWeight: 500, letterSpacing: 0.4, color: C.textMuted }}>大小</Text>
        <Text style={{ width: 88, textAlign: "right", fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, fontWeight: 500, letterSpacing: 0.4, color: C.textMuted }}>修改时间</Text>
      </View>
      <Scroll scrollbar={scrollTheme()} style={{ flexGrow: 1, minHeight: 0, backgroundColor: "transparent" }}>
        <View style={{ flexDirection: "column", paddingTop: 4, paddingBottom: 8 }}>
          <Each of={props.entries()} key={(e) => e.path ?? e.name}>
            {(entry) => {
              const name = () => entry().name ?? "";
              return (
                <FileRow
                  entry={entry}
                  selected={() => props.selected() === name()}
                  onSelect={() => props.onSelect(name())}
                  onOpen={(e) => props.onOpen(e)}
                  menu={props.menu}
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
          {props.entries().length === 0 ? (
            <View style={{ alignItems: "center", justifyContent: "center", paddingTop: 44, paddingBottom: 36, gap: 10 }}>
              <IconTile icon="folder" size={30} iconSize={15} tone="neutral" />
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

function PaneHead(props: {
  label: string;
  loading?: () => boolean;
  /** The remote pane only offers its path bar while the SFTP session is ready. */
  showPath?: () => boolean;
  pathTestID: string;
  upTestID: string;
  upLabel: string;
  refreshTestID: string;
  refreshLabel: string;
  path: () => string;
  onPathChange: (v: string) => void;
  onUp: () => void;
  onGo: () => void;
  onRefresh: () => void;
}) {
  const showPath = () => (props.showPath ? props.showPath() : true);
  return (
    <View style={{ paddingLeft: 12, paddingRight: 12, paddingTop: 14, paddingBottom: 10, flexShrink: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 16, marginBottom: showPath() ? 8 : 0 }}>
        <Text
          style={{
            fontFamily: FONT_UI,
            fontSize: 11,
            fontWeight: 600,
            lineHeight: 16,
            letterSpacing: 0.6,
            color: C.textMuted,
          }}
        >
          {props.label}
        </Text>
        <View style={{ flexGrow: 1 }} />
        {props.loading?.() ? (
          <Text
            testID="sftp-remote-loading"
            style={{
              fontFamily: FONT_UI,
              fontSize: 11,
              lineHeight: 16,
              color: C.textMuted,
              flexShrink: 0,
            }}
          >
            加载中…
          </Text>
        ) : null}
      </View>
      {showPath() ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <UiIconButton
            testID={props.upTestID}
            label={props.upLabel}
            icon="chevron-up"
            size={28}
            iconSize={14}
            radius={R.md}
            onPress={props.onUp}
          />
          <FieldBox height={FIELD_H} style={{ paddingLeft: 10, paddingRight: 10 }}>
            <View style={{ width: 14, height: 14, marginRight: 6 }}>
              <Icon name="folder" size={14} color={C.textMuted} />
            </View>
            <Input
              testID={props.pathTestID}
              value={props.path()}
              onChange={(e) => props.onPathChange(e.value)}
              onSubmit={props.onGo}
              style={inputStyle()}
            />
          </FieldBox>
          <UiIconButton
            testID={props.refreshTestID}
            label={props.refreshLabel}
            icon="refresh-cw"
            size={28}
            iconSize={14}
            radius={R.md}
            onPress={props.onRefresh}
          />
        </View>
      ) : null}
    </View>
  );
}

// ---- The SFTP window ------------------------------------------------------

export function SftpWindow(props: {
  session: () => Session | null;
  keys?: () => SSHKey[];
  /** Plays the collapse animation, then hides the modal layer in place. */
  minimized: () => boolean;
  onMinimize: () => void;
  onClose: () => void;
  onRequestPassword: () => void;
}) {
  const s = untracked(() => props.session());
  if (!s) return null;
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
  const editor = signal<EditorState | null>(null);
  // One stable open-menu state lives here rather than in a row: right-click
  // also selects the row, and a row's own state would be lost on re-render.
  const contextMenu = signal<{ pane: string; name: string } | null>(null);

  let connID = "";
  let home = "/";
  let disposed = false;
  let transferSeq = 0;
  let editRequestSeq = 0;
  let remoteListSeq = 0;

  const appendLog = (line: string) => {
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    logs.set([...logs(), `${hh}:${mm}:${ss}  ${line}`].slice(-300));
  };

  // Errors and one-off results go to the app-wide top-center toast; routine
  // progress lives in the transfer row and the operation log, never both in a
  // second status line.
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
  };

  const remoteEntries = computed(() => remote()?.entries ?? []);
  const localEntries = computed(() => local()?.entries ?? []);
  // Only presence opens or closes the editor overlay. Content edits change
  // the editor object but must not tear down and rebuild the text field.
  const editorOpen = computed(() => editor() !== null);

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
      notifyError(msg);
    } finally {
      if (!disposed && seq === remoteListSeq) remoteLoading.set(false);
    }
  };

  const connect = async () => {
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
      applyRemote(res.listing);
      remoteState.set("ready");
      appendLog(`已连接 ${host}:${port}，远程目录 ${home}`);
    } catch (e) {
      if (disposed) return;
      const msg = errText(e);
      remoteState.set("error");
      remoteError.set(msg);
      notifyError(`连接失败：${msg}`);
    }
  };

  // Open the window: local home on the left and the SFTP session on the right.
  loadLocal("");
  void connect();
  cleanup(() => {
    disposed = true;
    remoteListSeq++;
    if (connID !== "") sftpClose(connID);
  });

  // ---- Minimize / restore motion -------------------------------------------
  // openness runs from 0 (folded into the middle bar's SFTP tab) to 1 (full
  // modal, where a freshly opened window starts). Native-driven values keep
  // the 60fps collapse off the JS thread.
  // The modal stays mounted while stowed, so the live connection and any
  // transfers continue in the background.
  const openness = createAnimatedValue(1);
  const stowed = signal(false);
  const foldX = openness.interpolate({ inputRange: [0, 1], outputRange: [170, 0], extrapolate: "clamp" });
  const foldY = openness.interpolate({ inputRange: [0, 1], outputRange: [-330, 0], extrapolate: "clamp" });
  const foldScale = openness.interpolate({ inputRange: [0, 1], outputRange: [0.1, 1], extrapolate: "clamp" });
  const panelOpacity = openness.interpolate({
    inputRange: [0, 0.72, 1],
    outputRange: [0, 0, 1],
    extrapolate: "clamp",
  });
  let motionSeq = 0;
  effect(() => {
    const minimized = props.minimized();
    const seq = ++motionSeq;
    if (minimized) {
      // pointer-events are already off, so the workspace is usable while the
      // window visibly folds up into the right side of the tab bar.
      void openness.timing(0, { duration: 260, easing: "easeIn" }).then((finished) => {
        if (finished && seq === motionSeq && !disposed && props.minimized()) stowed.set(true);
      });
      return;
    }
    // Restore unfolds from the tab position back to full size.
    stowed.set(false);
    void openness.timing(1, { duration: 300, easing: "easeOut", delay: 30 });
  });

  const patchTransfer = (id: number, patch: Partial<TransferRow>) => {
    transfers.set(transfers().map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const uploadEntry = async (picked: FileEntry) => {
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
    const id = ++transferSeq;
    const started = Date.now();
    transfers.set([
      ...transfers(),
      {
        id,
        name,
        status: "传输中…",
        detail: "",
        progress: "0%",
        size: formatSize(sizeHint),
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
        status: "完成",
        progress: "100%",
        size: formatSize(size),
        remotePath: target,
        speed: formatSpeed(size / secs),
        ok: true,
      });
      toast.show(`上传完成：${name}`);
      appendLog(`上传完成：${target}（${formatSize(size)}）`);
      await loadRemote(remoteDir);
    } catch (e) {
      if (disposed) return;
      const msg = errText(e);
      patchTransfer(id, { status: "失败", detail: msg, progress: "-", speed: "", ok: false });
      notifyError(`上传失败：${msg}`);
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

  const downloadEntry = async (picked: FileEntry) => {
    const name = picked.name ?? "";
    const remoteFile = picked.path ?? "";
    const sizeHint = picked.size ?? 0;
    if (!name || !remoteFile) return;
    const l = local();
    if (remoteState() !== "ready") {
      toast.show("SFTP 尚未连接，无法下载。", "error");
      return;
    }
    if (!l || !l.path) {
      toast.show("本地目录尚未就绪。", "error");
      return;
    }
    const localDir = l.path;
    const id = ++transferSeq;
    const started = Date.now();
    const sep = localDir.indexOf("\\") >= 0 && localDir.indexOf("/") < 0 ? "\\" : "/";
    const localTarget = localDir.endsWith(sep) ? localDir + name : localDir + sep + name;
    transfers.set([
      ...transfers(),
      {
        id,
        name,
        status: "传输中…",
        detail: "",
        progress: "0%",
        size: formatSize(sizeHint),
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
        status: "完成",
        progress: "100%",
        size: formatSize(size),
        localPath: target,
        speed: formatSpeed(size / secs),
        ok: true,
      });
      toast.show(`下载完成：${name}`);
      appendLog(`下载完成：${target}（${formatSize(size)}）`);
      loadLocal(localDir);
    } catch (e) {
      if (disposed) return;
      const msg = errText(e);
      patchTransfer(id, { status: "失败", detail: msg, progress: "-", speed: "", ok: false });
      notifyError(`下载失败：${msg}`);
    }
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
    const dir = r.path ?? home;
    appendLog(`删除开始：${target}`);
    try {
      await sftpDelete(connID, target);
      if (disposed) return;
      toast.show(`已删除${isDir ? "目录" : "文件"}：${name}`);
      appendLog(`删除完成：${target}`);
      await loadRemote(dir);
    } catch (e) {
      if (disposed) return;
      const msg = errText(e);
      notifyError(`删除 ${name} 失败：${msg}`);
    }
  };

  const patchEditor = (patch: Partial<EditorState>) => {
    const cur = editor();
    if (cur) editor.set({ ...cur, ...patch });
  };

  const closeEditor = () => {
    if (editor()?.saving) return;
    editRequestSeq++;
    editor.set(null);
  };

  const openRemoteEditor = async (picked: FileEntry) => {
    const name = picked.name ?? "";
    const target = picked.path ?? "";
    if (!name || !target || picked.isDir) return;
    const seq = ++editRequestSeq;
    try {
      const file = await sftpReadText(connID, target);
      if (disposed || seq !== editRequestSeq) return;
      editor.set({ path: file.path ?? target, name, content: file.content ?? "", saving: false, error: "" });
    } catch (e) {
      if (disposed || seq !== editRequestSeq) return;
      const msg = errText(e);
      notifyError(`无法编辑 ${name}：${msg}`);
    }
  };

  const saveEditor = async () => {
    const cur = editor();
    if (!cur || cur.saving) return;
    const savingState: EditorState = { ...cur, saving: true, error: "" };
    editor.set(savingState);
    try {
      await sftpWriteText(connID, cur.path, cur.content);
      if (disposed) return;
      editor.set(null);
      toast.show(`已保存：${cur.name}`);
      appendLog(`保存完成：${cur.path}`);
      const r = remote();
      await loadRemote(r?.path ?? home);
    } catch (e) {
      if (disposed) return;
      const msg = errText(e);
      editor.set({ ...(editor() ?? savingState), saving: false, error: msg });
      notifyError(`保存失败：${msg}`);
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

  const doneCount = () => transfers().filter((t) => t.status === "完成").length;
  const runningCount = () => transfers().filter((t) => t.status === "传输中…").length;
  const failedCount = () => transfers().filter((t) => t.status === "失败").length;
  const summaryText = () => {
    const total = transfers().length;
    if (total === 0) return "";
    const parts: string[] = [];
    const run = runningCount();
    const fail = failedCount();
    const done = doneCount();
    if (run > 0) parts.push(`${run} 个进行中`);
    if (fail > 0) parts.push(`${fail} 个失败`);
    if (done > 0 || parts.length === 0) parts.push(`${done} 个已完成`);
    return parts.join(" · ");
  };
  const editSaving = () => editor()?.saving ?? false;
  const editContent = () => editor()?.content ?? "";
  const editError = () => editor()?.error ?? "";
  const editPath = () => editor()?.path ?? "";
  const setContextMenuOpen = (pane: string, name: string, open: boolean) => {
    if (open) {
      contextMenu.set({ pane, name });
      return;
    }
    const cur = contextMenu();
    if (cur && cur.pane === pane && cur.name === name) contextMenu.set(null);
  };

  return (
    <View
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 200,
        display: stowed() ? "none" : "flex",
        pointerEvents: props.minimized() ? "none" : "auto",
      }}
    >
      <View
        testID="sftp-scrim"
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.scrim, opacity: openness }}
      />
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", padding: 28 }}>
        <View
          testID="sftp-window"
          onFileDragEnter={() => {
            if (remoteState() === "ready") dragOver.set(true);
          }}
          onFileDragLeave={() => dragOver.set(false)}
          onFileDrop={(e) => {
            dragOver.set(false);
            void uploadDropped(e.uris ?? []);
          }}
          style={{
            width: "100%",
            height: "100%",
            maxWidth: 1080,
            maxHeight: 700,
            backgroundColor: C.bgOverlay,
            borderWidth: 1,
            borderColor: C.border,
            borderRadius: R.xxl,
            boxShadow: shadowLg(),
            flexDirection: "column",
            overflow: "hidden",
            opacity: panelOpacity,
            transform: [{ translateX: foldX }, { translateY: foldY }, { scale: foldScale }],
          }}
        >
          {/* window header */}
          <View
            style={{
              flexShrink: 0,
              paddingLeft: 22,
              paddingRight: 12,
              paddingTop: 16,
              paddingBottom: 14,
              borderBottomWidth: 1,
              borderBottomColor: C.borderSoft,
              flexDirection: "row",
              alignItems: "center",
            }}
          >
            <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column", gap: 2 }}>
              <Text
                testID="sftp-title"
                style={{
                  numberOfLines: 1,
                  textOverflow: "ellipsis",
                  fontFamily: FONT_UI,
                  fontSize: 17,
                  fontWeight: 600,
                  lineHeight: 24,
                  letterSpacing: -0.15,
                  color: C.text,
                }}
              >
                {`${sessionName} - 文件传输`}
              </Text>
              <Text
                testID="sftp-address"
                style={{
                  numberOfLines: 1,
                  textOverflow: "ellipsis",
                  fontFamily: FONT_MONO,
                  fontSize: 11,
                  lineHeight: 16,
                  letterSpacing: -0.1,
                  color: C.textMuted,
                }}
              >
                {`sftp://${username}@${host}:${port}`}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginLeft: 8, flexShrink: 0 }}>
              <UiIconButton
                testID="sftp-minimize"
                label="最小化文件传输窗口"
                icon="minus"
                iconSize={14}
                size={26}
                onPress={props.onMinimize}
              />
              <UiIconButton
                testID="sftp-close"
                label="关闭文件传输窗口"
                icon="x"
                iconSize={14}
                size={26}
                onPress={props.onClose}
              />
            </View>
          </View>

          {/* dual panes + rail */}
          <View style={{ flexGrow: 1, minHeight: 0, flexDirection: "row" }}>
            {/* local pane */}
            <View style={{ flexGrow: 1, flexBasis: 0, minWidth: 0, flexDirection: "column" }}>
              <PaneHead
                label="本地"
                pathTestID="sftp-local-path"
                upTestID="sftp-local-up"
                upLabel="返回上一级"
                refreshTestID="sftp-local-refresh"
                refreshLabel="刷新本地列表"
                path={localPath}
                onPathChange={localPath.set}
                onUp={() => {
                  const p = local()?.parent;
                  if (p) loadLocal(p);
                }}
                onGo={() => loadLocal(localPath().trim())}
                onRefresh={() => refreshSide("local")}
              />
              {localError() !== "" ? (
                <Text style={{ paddingLeft: 14, paddingRight: 14, paddingBottom: 6, fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.danger }}>
                  {localError()}
                </Text>
              ) : null}
              <FileTable
                entries={localEntries}
                selected={localSel}
                onSelect={localSel.set}
                onOpen={(e) => {
                  if (e.path) loadLocal(e.path);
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

            {/* hairline divider between the local and remote panes */}
            <View style={{ width: 1, flexShrink: 0, backgroundColor: C.borderSoft }} />

            {/* remote pane */}
            <View style={{ flexGrow: 1, flexBasis: 0, minWidth: 0, flexDirection: "column" }}>
              <PaneHead
                label="远程"
                loading={remoteLoading}
                showPath={() => remoteState() === "ready"}
                pathTestID="sftp-remote-path"
                upTestID="sftp-remote-up"
                upLabel="返回上一级"
                refreshTestID="sftp-remote-refresh"
                refreshLabel="刷新远程列表"
                path={remotePath}
                onPathChange={remotePath.set}
                onUp={() => {
                  const p = remote()?.parent;
                  if (p) void loadRemote(p);
                }}
                onGo={() => void loadRemote(remotePath().trim())}
                onRefresh={() => refreshSide("remote")}
              />

              {remoteState() === "connecting" ? (
                <View testID="sftp-connecting" style={{ flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 10 }}>
                  <IconTile icon="server" size={34} iconSize={16} tone="neutral" />
                  <Text style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.textMuted }}>
                    正在连接远程主机…
                  </Text>
                </View>
              ) : remoteState() === "error" ? (
                <View testID="sftp-error" style={{ flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 10 }}>
                  <IconTile icon="server" size={34} iconSize={16} tone="danger" />
                  <Text style={{ maxWidth: 320, fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.danger, textAlign: "center" }}>
                    {remoteError()}
                  </Text>
                  <View style={{ marginTop: 4, flexDirection: "row", gap: 8 }}>
                    <UiButton testID="sftp-retry" label="重试" size="sm" variant="secondary" onPress={() => void connect()} />
                    <UiButton testID="sftp-reauth" label="重新输入密码" size="sm" variant="primary" onPress={props.onRequestPassword} />
                  </View>
                </View>
              ) : (
                <FileTable
                  entries={remoteEntries}
                  selected={remoteSel}
                  onSelect={remoteSel.set}
                  onOpen={(e) => {
                    if (e.isDir && e.path) void loadRemote(e.path);
                  }}
                  menu={(entry) => (
                    <>
                      <MenuItem
                        testID="sftp-remote-menu-download"
                        text="下载"
                        icon="download"
                        onSelect={() => void downloadEntry(entry())}
                      />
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
          </View>

          {/* bottom drawer: transfers / logs */}
          <View
            style={{
              height: 208,
              flexShrink: 0,
              flexDirection: "column",
              borderTopWidth: 1,
              borderTopColor: C.border,
              backgroundColor: C.bgFoot,
            }}
          >
            <View
              style={{
                flexShrink: 0,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingLeft: 12,
                paddingRight: 16,
                paddingTop: 9,
                paddingBottom: 9,
                borderBottomWidth: 1,
                borderBottomColor: C.borderSoft,
              }}
            >
              <Segmented
                items={[
                  { value: "transfer", label: "传输记录", testID: "sftp-tab-transfer" },
                  { value: "log", label: "操作日志", testID: "sftp-tab-log" },
                ]}
                value={bottomTab}
                onChange={(v) => bottomTab.set(v === "log" ? "log" : "transfer")}
              />
              <View style={{ flexGrow: 1 }} />
              {summaryText() !== "" ? (
                <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                  {summaryText()}
                </Text>
              ) : null}
            </View>

            {bottomTab() === "transfer" ? (
              <Scroll style={{ flexGrow: 1, minHeight: 0, backgroundColor: "transparent" }}>
                <View style={{ paddingLeft: 8, paddingRight: 8, paddingTop: 6, paddingBottom: 8, flexDirection: "column", gap: 2 }}>
                  {transfers().length === 0 ? (
                    <View style={{ alignItems: "center", justifyContent: "center", paddingTop: 24, paddingBottom: 18, gap: 8 }}>
                      <IconTile icon="upload" size={30} iconSize={15} tone="neutral" />
                      <Text style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.textMuted }}>还没有传输任务</Text>
                    </View>
                  ) : null}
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
                            paddingLeft: 8,
                            paddingRight: 8,
                            paddingTop: 7,
                            paddingBottom: 7,
                            borderRadius: R.md,
                          }}
                        >
                          <IconTile
                            icon={r().direction === "upload" ? "upload" : "download"}
                            size={26}
                            iconSize={13}
                            tone={r().ok ? "neutral" : "danger"}
                          />
                          <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column", gap: 2 }}>
                            <Text
                              style={{
                                numberOfLines: 1,
                                textOverflow: "ellipsis",
                                fontFamily: FONT_UI,
                                fontSize: 13,
                                lineHeight: 18,
                                fontWeight: 500,
                                color: r().ok ? C.text : C.textSecondary,
                              }}
                            >
                              {r().name}
                            </Text>
                            <Text
                              style={{
                                numberOfLines: 1,
                                textOverflow: "ellipsis",
                                fontFamily: FONT_MONO,
                                fontSize: 11,
                                lineHeight: 16,
                                letterSpacing: -0.1,
                                color: r().ok ? C.textMuted : C.danger,
                              }}
                            >
                              {r().ok ? transferRoute(r().direction, r().localPath, r().remotePath) : r().detail || "传输失败"}
                            </Text>
                          </View>
                          <View style={{ width: 128, flexShrink: 0, flexDirection: "column", gap: 4 }}>
                            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                              <Text
                                style={{
                                  fontFamily: FONT_UI,
                                  fontSize: 11,
                                  lineHeight: 16,
                                  fontWeight: !r().ok ? 500 : 400,
                                  color: !r().ok ? C.danger : r().status === "传输中…" ? C.textSecondary : C.textMuted,
                                }}
                              >
                                {r().status === "完成" ? "已完成" : r().status === "失败" ? "失败" : "传输中"}
                              </Text>
                              {r().status === "传输中…" ? (
                                <Text style={{ fontFamily: FONT_MONO, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                                  {pctOf(r()) + "%"}
                                </Text>
                              ) : null}
                            </View>
                            {r().status === "传输中…" ? (
                              <View style={{ height: 3, borderRadius: R.pill, backgroundColor: C.borderSoft, overflow: "hidden" }}>
                                <View
                                  style={{
                                    height: 3,
                                    width: `${pctOf(r())}%`,
                                    borderRadius: R.pill,
                                    backgroundColor: C.accent,
                                  }}
                                />
                              </View>
                            ) : null}
                          </View>
                          <Text style={{ width: 72, flexShrink: 0, textAlign: "right", fontFamily: FONT_MONO, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                            {r().size}
                          </Text>
                          <Text style={{ width: 82, flexShrink: 0, textAlign: "right", fontFamily: FONT_MONO, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
                            {r().speed || "—"}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </Scroll>
            ) : (
              <Scroll style={{ flexGrow: 1, minHeight: 0, backgroundColor: "transparent" }}>
                <View style={{ paddingLeft: 12, paddingRight: 16, paddingTop: 8, paddingBottom: 10, flexDirection: "column" }}>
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
                        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingTop: 4, paddingBottom: 4 }}>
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
            )}
          </View>

          {/* drag-and-drop upload hint: files dropped on the window upload to the current remote directory */}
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
                borderRadius: R.xxl,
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
                {`远程目录 ${remote()?.path ?? home}`}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      {editorOpen() ? (
        <ModalShell
          testID="sftp-editor-dialog"
          width={860}
          height={620}
          zIndex={420}
          onEscape={closeEditor}
        >
          <DialogHeader
            testID="sftp-editor-title"
            icon="pencil"
            title="编辑远程文件"
            subtitle={editPath()}
            subtitleTestID="sftp-editor-path"
            subtitleMono
            onClose={closeEditor}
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
                onChange={(e) => patchEditor({ content: e.value, error: "" })}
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
              onPress={closeEditor}
            />
            <UiButton
              testID="sftp-editor-save"
              label={editSaving() ? "保存中…" : "保存"}
              variant="primary"
              disabled={editSaving()}
              onPress={() => void saveEditor()}
            />
          </ModalFooter>
        </ModalShell>
      ) : null}
    </View>
  );
}
