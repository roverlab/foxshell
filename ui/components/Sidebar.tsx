// 会话侧栏采用 shadcn/ui 的紧凑中性导航列：
// 顶部「连接」标题、搜索框，分组树（分组 + 纯名称会话行；未分组会话直接
// 位于根级，没有默认分组），底部「更多」菜单（密钥管理）。点击分组可选中，
// 只有箭头切换展开收拢；新建连接、分组管理与新建分组都在侧栏右键菜单中
// 完成。选中行使用中性圆角高亮，不再绘制彩色强调条。
import { type AnimatedNode, type AnimatedValue, computed, createAnimatedValue, Scroll, signal, Text, View } from "nsgo";
import { Input } from "nsgo/base";
import { ContextMenu, MenuItem, MenuSeparator } from "nsgo/ui";
import { C, EASE, FS, FONT_MONO, FONT_UI, layout, motion, R, scrollTheme, shadowMenu } from "../theme";
import { uiKey, type Session } from "../data";
import { groupNameFromToken, groupToken, sessionIdFromToken, sessionToken } from "../sidebarOrder";
import { Icon } from "../icons";
import { BrandMark, EmptyHeading, FieldBox, INPUT_TEXT, UiIconButton, WorkspaceBar, WorkspaceTitle } from "../ui";

// 每行都有独立的上下呼吸间距（ROW_GAP）：会话行可见高度 32px、分组标题 32px，
// 外层槽位 = 可见高度 + 上下间距。外层槽位是拖动动画位移、命中与落点几何的
// 统一单位；会话槽位间距 34px，分组槽位间距 34px。
const GROUP_H = 32;
const ROW_GAP = 1;
const SESSION_H = 32;
const SESSION_SLOT_H = SESSION_H + ROW_GAP * 2;
const GROUP_SLOT_H = GROUP_H + ROW_GAP * 2;
// Neighbour rows begin easing toward the free slot shortly before the dragged
// row crosses their center, then reach the full slot at the crossing.
const DRAG_RAMP = 20;
const DRAG_EASE = 4;

interface TreeGeometry {
  heights: number[];
  tops: number[];
}

interface TreeRowData {
  key: string;
  kind: "group" | "group-empty" | "session";
  label: string;
  group?: string;
  sessionId?: string;
  count?: number;
}

function buildRows(
  collapsed: Record<string, boolean>,
  query: string,
  sessions: Session[],
  rootOrder: string[],
): TreeRowData[] {
  const rows: TreeRowData[] = [];
  const q = query.trim().toLowerCase();
  const matches = (s: Session) =>
    q === "" ||
    s.name.toLowerCase().indexOf(q) >= 0 ||
    s.host.toLowerCase().indexOf(q) >= 0 ||
    s.username.toLowerCase().indexOf(q) >= 0;
  const byId = new Map<string, Session>();
  for (const s of sessions) byId.set(s.id, s);
  // Root items are ungrouped sessions and named groups interleaved in the
  // saved root order; a group block owns its header and its interior rows.
  for (const token of rootOrder) {
    const groupName = groupNameFromToken(token);
    if (groupName !== "") {
      const g = groupName;
      const total = sessions.filter((s) => s.group === g).length;
      const inGroup = sessions.filter((s) => s.group === g && matches(s));
      if (q !== "" && inGroup.length === 0) continue;
      const isCollapsed = q === "" && !!collapsed[g];
      rows.push({
        key: `g:${g}`,
        kind: "group",
        label: g,
        group: g,
        count: q === "" ? total : inGroup.length,
      });
      if (isCollapsed) continue;
      // An expanded group always owns an indented interior, even while empty:
      // that interior (never the header) is the drop target for its sessions.
      if (inGroup.length === 0) {
        rows.push({ key: `e:${g}`, kind: "group-empty", label: "", group: g });
      }
      for (const s of inGroup) {
        rows.push({ key: `s:${s.id}`, kind: "session", label: s.name, group: g, sessionId: s.id });
      }
      continue;
    }
    const id = sessionIdFromToken(token);
    const s = byId.get(id);
    if (s && s.group === "" && matches(s)) {
      rows.push({ key: `s:${s.id}`, kind: "session", label: s.name, group: "", sessionId: s.id });
    }
  }
  return rows;
}

function treeRowHeight(row: TreeRowData): number {
  return row.kind === "group" ? GROUP_SLOT_H : SESSION_SLOT_H;
}

function treeGeometry(rows: TreeRowData[]): TreeGeometry {
  const heights = rows.map(treeRowHeight);
  const tops: number[] = [];
  let y = 0;
  for (const height of heights) {
    tops.push(y);
    y += height;
  }
  return { heights, tops };
}

interface SessionDrop {
  group: string;
  index: number;
  /** For a root drop: insertion slot among the other root items. */
  rootSlot?: number;
}

function sessionIndexBefore(rows: TreeRowData[], from: number, group: string): number {
  return rows
    .slice(0, from)
    .filter((row) => row.kind === "session" && (row.group ?? "") === group).length;
}

function isRootRow(row: TreeRowData): boolean {
  return row.kind === "group" || (row.kind === "session" && (row.group ?? "") === "");
}

interface RootItem {
  kind: "session" | "group";
  token: string;
  name: string;
  rowStart: number;
  rowEnd: number;
  height: number;
  center: number;
}

// The root sequence mixes ungrouped session rows and whole named-group blocks
// (header + interior). A group can therefore sit between two ungrouped rows.
function rootItemGeometry(rows: TreeRowData[], heights: number[], tops: number[]): RootItem[] {
  const items: RootItem[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.kind === "group") {
      let end = i + 1;
      while (end < rows.length && !isRootRow(rows[end])) end += 1;
      const top = tops[i];
      const bottom = end < rows.length ? tops[end] : tops[rows.length - 1] + heights[heights.length - 1];
      const name = row.group ?? "";
      items.push({
        kind: "group",
        token: groupToken(name),
        name,
        rowStart: i,
        rowEnd: end,
        height: bottom - top,
        center: top + GROUP_SLOT_H / 2,
      });
      continue;
    }
    if (row.kind === "session" && (row.group ?? "") === "") {
      const id = row.sessionId ?? "";
      items.push({
        kind: "session",
        token: sessionToken(id),
        name: id,
        rowStart: i,
        rowEnd: i + 1,
        height: SESSION_SLOT_H,
        center: tops[i] + SESSION_SLOT_H / 2,
      });
    }
  }
  return items;
}

// resolveSessionDrop reads the pointer's final vertical position as a place in
// the tree instead of treating every row as an insertion slot:
// - the interior of a named group (its child session rows, or the indented
//   placeholder of an expanded empty group) is the only place that enters or
//   keeps membership in that group;
// - outside every interior the session is a root item: ungrouped sessions and
//   named groups share one root order, so leaving a group can land anywhere
//   between ungrouped rows and group blocks (including above/below the list).
// Within a group interior or the root sequence, moving down inserts after the
// item under the pointer and moving up inserts before it.
function resolveSessionDrop(
  rows: TreeRowData[],
  heights: number[],
  tops: number[],
  from: number,
  dy: number,
): SessionDrop | null {
  const dragged = rows[from];
  if (!dragged || dragged.kind !== "session") return null;
  const sourceGroup = dragged.group ?? "";
  if (dy === 0) {
    return {
      group: sourceGroup,
      index: sessionIndexBefore(rows, from, sourceGroup),
      rootSlot: sourceGroup === "" ? rootItemGeometry(rows, heights, tops).findIndex((item) => item.token === sessionToken(dragged.sessionId ?? "")) : undefined,
    };
  }

  const y = tops[from] + SESSION_SLOT_H / 2 + dy;
  const total = rows.length > 0 ? tops[rows.length - 1] + heights[heights.length - 1] : 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].kind !== "group") continue;
    const headerTop = tops[i];
    const headerBottom = headerTop + GROUP_SLOT_H;
    let end = i + 1;
    while (end < rows.length && !isRootRow(rows[end])) end += 1;
    const blockEnd = end < rows.length ? tops[end] : total;
    if (y >= headerBottom && y < blockEnd) {
      const group = rows[i].group ?? "";
      let count = 0;
      for (let j = 0; j < rows.length; j++) {
        const row = rows[j];
        if (j === from || row.kind !== "session" || (row.group ?? "") !== group) continue;
        const center = tops[j] + SESSION_SLOT_H / 2;
        if (dy > 0 ? center <= y + 0.01 : center < y - 0.01) count += 1;
      }
      return { group, index: count };
    }
  }
  // Outside every group interior: place the ungrouped session among the root
  // items (other ungrouped rows and whole group blocks).
  const draggedToken = sessionToken(dragged.sessionId ?? "");
  const items = rootItemGeometry(rows, heights, tops);
  const others = items.filter((item) => !(sourceGroup === "" && item.token === draggedToken));
  let slot = 0;
  for (const item of others) {
    if (dy > 0 ? item.center <= y + 0.01 : item.center < y - 0.01) slot += 1;
  }
  let ungroupedIndex = 0;
  for (let k = 0; k < slot; k++) {
    if (others[k].kind === "session") ungroupedIndex += 1;
  }
  return { group: "", index: ungroupedIndex, rootSlot: slot };
}

function GroupRow(props: {
  row: () => TreeRowData;
  collapsed: () => Record<string, boolean>;
  selected: () => string;
  offset: () => AnimatedNode | number;
  dragEnabled: () => boolean;
  onDrag: (group: string, x: AnimatedValue) => void;
  onDrop: (group: string, x: AnimatedValue, dy: number) => Promise<void>;
  onToggle: (group: string) => void;
  onSelect: (group: string) => void;
  onNewSession: () => void;
  onNewGroup: () => void;
  onRenameGroup: (group: string) => void;
  onDeleteGroup: (group: string) => void;
}) {
  const hover = signal(false);
  const menuOpen = signal(false);
  const dragY = createAnimatedValue(0);
  const dragging = signal(false);
  const r = () => props.row();
  const group = () => r().group ?? "";
  const isCollapsed = () => !!props.collapsed()[group()];
  const isSelected = () => props.selected() === group();
  const item = (
    <View
      testID={`tree-row-${r().key}`}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        height: GROUP_H,
        marginTop: ROW_GAP,
        marginBottom: ROW_GAP,
        flexDirection: "row",
        alignItems: "stretch",
        flexShrink: 0,
        borderRadius: R.md,
        backgroundColor: dragging() ? C.bgSelected : isSelected() ? C.bgSelected : hover() ? C.bgHover : "transparent",
        boxShadow: dragging() ? shadowMenu() : [],
        cursor: "pointer",
        transitionProperty: "background-color, border-color",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
        transform: [{ translateY: dragging() ? dragY : props.offset() }],
        zIndex: dragging() ? 20 : 0,
      }}
    >
      {/* 只有箭头负责展开/收拢；点击分组名称或数量选中该分组。 */}
      <View
        testID={`tree-toggle-g:${group()}`}
        accessibilityLabel={isCollapsed() ? `展开分组 ${group()}` : `收起分组 ${group()}`}
        onPress={() => props.onToggle(group())}
        onLongPress={() => {
          if (dragging()) return;
          props.onSelect(group());
        }}
        style={{
          width: 25,
          height: GROUP_H,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          paddingLeft: 8,
        }}
      >
        <View
          style={{
            width: 11,
            height: 11,
            alignItems: "center",
            justifyContent: "center",
            transform: [{ rotate: isCollapsed() ? "-90deg" : "0deg" }],
            transitionProperty: "transform",
            transitionDuration: motion(),
            transitionTimingFunction: EASE,
          }}
        >
          <Icon
            name="chevron-down"
            size={11}
            color={isSelected() || hover() ? C.textSecondary : C.textFaint}
          />
        </View>
      </View>
      <View
        testID={`group-select-${uiKey(group(), "group")}`}
        accessibilityLabel={`分组 ${group()}`}
        onPressDown={() => props.onSelect(group())}
        onPress={() => props.onSelect(group())}
        onLongPress={() => {
          if (dragging()) return;
          props.onSelect(group());
        }}
        pan={{ y: dragY }}
        panActivation={{ activeOffsetY: 6 }}
        onPanStart={() => {
          // Like sessions, only the selected group row can be dragged; a click
          // on another group selects it first.
          if (!props.dragEnabled() || !isSelected()) return;
          dragging.set(true);
          hover.set(false);
          props.onDrag(group(), dragY);
        }}
        onPanEnd={async (e) => {
          if (!dragging()) {
            dragY.set(0);
            return;
          }
          await props.onDrop(group(), dragY, e.cancelled ? 0 : e.translation.y);
          dragging.set(false);
        }}
        style={{
          flexGrow: 1,
          minWidth: 0,
          height: GROUP_H,
          flexDirection: "row",
          alignItems: "center",
          paddingRight: 8,
          gap: 6,
        }}
      >
        <Text
          testID={`tree-group-label-${uiKey(group(), "group")}`}
          style={{
            numberOfLines: 1,
            textOverflow: "ellipsis",
            flexGrow: 1,
            minWidth: 0,
            fontFamily: FONT_UI,
            fontSize: 12,
            lineHeight: 16,
            fontWeight: isSelected() ? 600 : 500,
            letterSpacing: 0,
            color: isSelected() ? C.text : hover() ? C.textSecondary : C.textMuted,
            transitionProperty: "color",
            transitionDuration: motion(),
          }}
        >
          {r().label}
        </Text>
        <View
          style={{
            height: 18,
            minWidth: 20,
            paddingLeft: 5,
            paddingRight: 5,
            borderRadius: R.sm,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: isSelected() ? C.bgActive : "transparent",
          }}
        >
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: 11,
              lineHeight: 15,
              fontVariant: ["tabular-nums"],
              fontWeight: isSelected() ? 500 : 400,
              color: isSelected() ? C.textSecondary : C.textFaint,
            }}
          >
            {r().count ?? 0}
          </Text>
        </View>
      </View>
    </View>
  );
  return (
    <ContextMenu
      testID={`group-menu-${uiKey(group(), "group")}`}
      open={menuOpen()}
      onOpenChange={({ open }) => menuOpen.set(open)}
      trigger={item}
    >
      <MenuItem
        testID="group-menu-new"
        text="新建分组"
        icon="folder"
        onSelect={() => props.onNewGroup()}
      />
      <MenuItem
        testID="group-menu-new-session"
        text="新建连接"
        icon="plus"
        onSelect={() => props.onNewSession()}
      />
      <MenuSeparator />
      <MenuItem
        testID="group-menu-rename"
        text="重命名分组"
        icon="pencil"
        onSelect={() => props.onRenameGroup(group())}
      />
      <MenuItem
        testID="group-menu-delete"
        text="删除分组"
        icon="trash"
        onSelect={() => props.onDeleteGroup(group())}
      />
    </ContextMenu>
  );
}

// 展开的空分组仍保留缩进的内部区域：会话只有拖进这里（或分组内其它会话
// 行之间）才进入分组，分组标题本身属于外层，不是进入分组的落点。
function EmptyGroupRow(props: {
  row: () => TreeRowData;
  offset: () => AnimatedNode | number;
}) {
  const r = () => props.row();
  const group = () => r().group ?? "";
  return (
    <View
      testID={`tree-empty-g:${group()}`}
      style={{
        height: SESSION_SLOT_H,
        width: "100%",
        paddingTop: ROW_GAP,
        paddingBottom: ROW_GAP,
        flexShrink: 0,
        transform: [{ translateY: props.offset() }],
      }}
    >
      <View
        style={{
          height: SESSION_H,
          width: "100%",
          borderRadius: R.md,
          flexDirection: "row",
          alignItems: "center",
          paddingLeft: 25,
          paddingRight: 9,
        }}
      >
        <Text style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.textFaint }}>
          暂无连接
        </Text>
      </View>
    </View>
  );
}

function SessionRow(props: {
  row: () => TreeRowData;
  selected: () => string;
  resolve: (id: string) => Session | null;
  offset: () => AnimatedNode | number;
  dragEnabled: () => boolean;
  onDrag: (x: AnimatedValue) => void;
  onDrop: (x: AnimatedValue, dy: number) => Promise<void>;
  onSelect: (id: string) => void;
  onOpenSession: (s: Session) => void;
  onOpenFileSession: (s: Session) => void;
  onEditSession: (s: Session) => void;
  onDuplicateSession: (s: Session) => void;
  onDeleteSession: (s: Session) => void;
}) {
  const hover = signal(false);
  const menuOpen = signal(false);
  const dragY = createAnimatedValue(0);
  const dragging = signal(false);
  const r = () => props.row();
  const session = () => props.resolve(r().sessionId ?? "");
  const isSelected = () => props.selected() === r().sessionId;
  const ui = () => uiKey(r().label, "session");
  const item = (
    <View
      style={{
        height: SESSION_SLOT_H,
        width: "100%",
        paddingTop: ROW_GAP,
        paddingBottom: ROW_GAP,
        flexShrink: 0,
        transform: [{ translateY: dragging() ? dragY : props.offset() }],
        zIndex: dragging() ? 20 : 0,
      }}
    >
      <View
        onMouseEnter={() => hover.set(true)}
        onMouseLeave={() => hover.set(false)}
        style={{
          height: SESSION_H,
          width: "100%",
          borderRadius: R.md,
          flexDirection: "row",
          alignItems: "center",
          // 服务器节点缩进到分组标题文字位置：分组行 8 + 箭头 11 + 间距 6 = 25。
          paddingLeft: 25,
          paddingRight: 9,
          backgroundColor: dragging() ? C.bgSelected : isSelected() ? C.bgSelected : hover() ? C.bgHover : "transparent",
          boxShadow: dragging() ? shadowMenu() : [],
          cursor: "pointer",
          transitionProperty: dragging() ? undefined : "background-color",
          transitionDuration: motion(),
          transitionTimingFunction: EASE,
        }}
      >
        <Text
          style={{
            numberOfLines: 1,
            textOverflow: "ellipsis",
            flexGrow: 1,
            minWidth: 0,
            fontFamily: FONT_UI,
            fontSize: 13,
            lineHeight: 18,
            fontWeight: isSelected() || hover() ? 500 : 400,
            letterSpacing: 0,
            color: isSelected() || hover() || dragging() ? C.text : C.textSecondary,
          }}
        >
          {r().label}
        </Text>
        <View
          testID={`session-${ui()}`}
          accessibilityLabel={r().label}
          onPressDown={() => {
            const s = session();
            if (s) props.onSelect(s.id);
          }}
          onPress={(ev) => {
            if (dragging()) return;
            const s = session();
            if (!s) return;
            props.onSelect(s.id);
            if (ev.clickCount > 0 && ev.clickCount % 2 === 0) props.onOpenSession(s);
          }}
          onLongPress={() => {
            if (dragging()) return;
            const s = session();
            if (s) props.onSelect(s.id);
          }}
          pan={{ y: dragY }}
          panActivation={{ activeOffsetY: 6 }}
          onPanStart={() => {
            // Only the selected (highlighted) session row can be dragged;
            // clicking another row first selects it.
            if (!props.dragEnabled() || !isSelected()) return;
            dragging.set(true);
            hover.set(false);
            props.onDrag(dragY);
          }}
          onPanEnd={async (e) => {
            if (!dragging()) {
              dragY.set(0);
              return;
            }
            await props.onDrop(dragY, e.cancelled ? 0 : e.translation.y);
            dragging.set(false);
          }}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 1 }}
        />
      </View>
    </View>
  );
  return (
    <ContextMenu
      testID={`session-menu-${ui()}`}
      open={menuOpen()}
      onOpenChange={({ open }) => menuOpen.set(open)}
      trigger={item}
    >
      <MenuItem
        testID="session-menu-open"
        text="打开终端"
        icon="square-terminal"
        onSelect={() => {
          const s = session();
          if (s) props.onOpenSession(s);
        }}
      />
      <MenuItem
        testID="session-menu-open-file"
        text="打开文件"
        icon="folder"
        onSelect={() => {
          const s = session();
          if (s) props.onOpenFileSession(s);
        }}
      />
      <MenuSeparator />
      <MenuItem
        testID="session-menu-edit"
        text="编辑连接"
        icon="pencil"
        onSelect={() => {
          const s = session();
          if (s) props.onEditSession(s);
        }}
      />
      <MenuItem
        testID="session-menu-duplicate"
        text="复制连接"
        icon="copy"
        onSelect={() => {
          const s = session();
          if (s) props.onDuplicateSession(s);
        }}
      />
      <MenuItem
        testID="session-menu-delete"
        text="删除连接"
        icon="trash"
        onSelect={() => {
          const s = session();
          if (s) props.onDeleteSession(s);
        }}
      />
    </ContextMenu>
  );
}

function MoreMenuItem(props: { testID: string; label: string; icon: "folder" | "key-round"; onPress: () => void }) {
  const hover = signal(false);
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.label}
      onPress={props.onPress}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        height: 32,
        width: "100%",
        paddingLeft: 9,
        paddingRight: 9,
        borderRadius: R.control,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        backgroundColor: hover() ? C.bgHover : "transparent",
        transitionProperty: "background-color",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
      }}
    >
      <Icon name={props.icon} size={15} color={hover() ? C.text : C.textMuted} />
      <Text style={{ fontFamily: FONT_UI, fontSize: FS.md, lineHeight: 18, color: hover() ? C.text : C.textSecondary }}>
        {props.label}
      </Text>
    </View>
  );
}

/** 侧栏顶部的产品标识：狐狸标识 + FoxShell 字标。 */
function SidebarBrand() {
  return (
    <View
      testID="sidebar-brand"
      style={{
        flexDirection: "row",
        alignItems: "center",
        flexShrink: 0,
        paddingLeft: 12,
        paddingRight: 8,
        paddingTop: 12,
        paddingBottom: 8,
        gap: 7,
      }}
    >
      <BrandMark size={24} testID="sidebar-brand-mark" />
      <Text
        testID="sidebar-brand-name"
        style={{
          numberOfLines: 1,
          textOverflow: "ellipsis",
          fontFamily: FONT_UI,
          fontSize: 18,
          fontWeight: 700,
          lineHeight: 24,
          letterSpacing: -0.2,
          color: C.text,
          flexShrink: 1,
        }}
      >
        FoxShell
      </Text>
    </View>
  );
}

export function Sidebar(props: {
  sessions: () => Session[];
  rootOrder: () => string[];
  selected: () => string;
  selectedGroup: () => string;
  onSelect: (id: string) => void;
  onSelectGroup: (group: string) => void;
  onOpenSession: (s: Session) => void;
  onOpenFileSession: (s: Session) => void;
  onNewSession: () => void;
  onEditSession: (s: Session) => void;
  onDuplicateSession: (s: Session) => void;
  onDeleteSession: (s: Session) => void;
  onMoveSession: (id: string, group: string, index: number, rootOrder?: string[]) => void;
  onReorderRoot: (order: string[]) => void;
  onNewGroup: () => void;
  onRenameGroup: (group: string) => void;
  onDeleteGroup: (group: string) => void;
  onManageKeys: () => void;
}) {
  const collapsed = layout.collapsedGroups;
  const query = signal("");
  const searchOpen = signal(false);
  const blankMenuOpen = signal(false);
  const hoverMore = signal(false);
  const moreOpen = signal(false);

  const rows = computed(() => buildRows(collapsed(), query(), props.sessions(), props.rootOrder()));
  const resolve = (id: string): Session | null => props.sessions().find((s) => s.id === id) ?? null;
  const preview = signal(new Map<string, AnimatedNode | number>());
  // Snapshot of the rows the active gesture started on, used for geometry and
  // for guarding the commit if data changed during the drop animation.
  let dragRows: TreeRowData[] | null = null;
  let dragGroup: { rows: TreeRowData[]; items: RootItem[]; from: number } | null = null;

  const startDrag = (id: string, x: AnimatedValue) => {
    const list = rows();
    const from = list.findIndex((row) => row.kind === "session" && row.sessionId === id);
    if (from < 0) return;
    dragRows = list;
    const { heights, tops } = treeGeometry(list);
    const top = tops[from];
    const center = top + SESSION_SLOT_H / 2;
    const offsets = new Map<string, AnimatedNode | number>();
    for (let j = 0; j < list.length; j++) {
      if (j === from) continue;
      const row = list[j];
      if (j > from) {
        // Rows below ease up by one session slot as the dragged row crosses them.
        const boundary = tops[j] + heights[j] / 2 - center;
        offsets.set(
          row.key,
          x.interpolate({
            inputRange: [boundary - DRAG_RAMP, boundary - DRAG_EASE],
            outputRange: [0, -SESSION_SLOT_H],
            extrapolate: "clamp",
            easing: "easeInOut",
          }),
        );
      } else {
        // A group header moves down only once the insertion point is above it,
        // which happens when the dragged row crosses the row before the header.
        const boundaryRow = row.kind === "group" ? j - 1 : j;
        if (boundaryRow < 0) continue;
        const boundary = tops[boundaryRow] + heights[boundaryRow] / 2 - center;
        offsets.set(
          row.key,
          x.interpolate({
            inputRange: [boundary + DRAG_EASE, boundary + DRAG_RAMP],
            outputRange: [SESSION_SLOT_H, 0],
            extrapolate: "clamp",
            easing: "easeInOut",
          }),
        );
      }
    }
    preview.set(offsets);
  };

  const dropSession = async (id: string, x: AnimatedValue, dy: number) => {
    const list = dragRows ?? rows();
    dragRows = null;
    const from = list.findIndex((row) => row.kind === "session" && row.sessionId === id);
    if (from < 0) {
      preview.set(new Map());
      x.set(0);
      return;
    }
    const { heights, tops } = treeGeometry(list);
    const top = tops[from];
    const dragged = list[from];
    const sourceGroup = dragged.group ?? "";
    const drop = resolveSessionDrop(list, heights, tops, from, dy);
    const originalIndex = sessionIndexBefore(list, from, sourceGroup);
    const gesturePreview = preview();
    if (!drop) {
      await x.timing(0, { duration: 130, easing: "easeOut" });
      if (preview() !== gesturePreview) return;
      preview.set(new Map());
      x.set(0);
      return;
    }
    // Root items mix ungrouped sessions and whole group blocks. Compute the
    // next root token order for every destination: joining/leaving a group
    // adds/removes the session token, while a root drop moves it to its slot.
    const items = rootItemGeometry(list, heights, tops);
    const baseTokens = items.map((item) => item.token);
    const token = sessionToken(id);
    let nextRoot: string[];
    if (drop.group === "") {
      const without = baseTokens.filter((t) => t !== token);
      const slot = Math.max(0, Math.min(drop.rootSlot ?? without.length, without.length));
      nextRoot = [...without.slice(0, slot), token, ...without.slice(slot)];
    } else {
      nextRoot = sourceGroup === "" ? baseTokens.filter((t) => t !== token) : baseTokens.slice();
    }
    const sameRoot =
      nextRoot.length === baseTokens.length && nextRoot.every((t, i) => t === baseTokens[i]);
    const sameTarget =
      drop.group === "" ? sameRoot : drop.group === sourceGroup && drop.index === originalIndex;
    if (sameTarget) {
      // Snap back with the same eased timing; interpolated neighbours follow x
      // back to zero so a released drag never jumps into place.
      await x.timing(0, { duration: 130, easing: "easeOut" });
      if (preview() !== gesturePreview) return;
      preview.set(new Map());
      x.set(0);
      return;
    }

    // Translate the logical destination into an insertion slot among the
    // other rows. A root destination counts the rows of the other root items
    // ahead of its slot; a named group receives the row just after its header
    // and the members that stay ahead of it.
    const others = list.filter((_, i) => i !== from);
    let to: number;
    if (drop.group === "") {
      const otherItems = items.filter(
        (item) => !(sourceGroup === "" && item.kind === "session" && item.token === token),
      );
      const slot = Math.max(0, Math.min(drop.rootSlot ?? otherItems.length, otherItems.length));
      to = 0;
      for (let k = 0; k < slot; k++) {
        const item = otherItems[k];
        let count = item.rowEnd - item.rowStart;
        // The dragged child leaves its group block's remaining rows behind.
        if (item.kind === "group" && item.name === sourceGroup && sourceGroup !== "") count -= 1;
        to += count;
      }
    } else {
      const headerAt = others.findIndex((row) => row.kind === "group" && (row.group ?? "") === drop.group);
      to = headerAt < 0 ? from : headerAt + 1 + drop.index;
    }

    // Hold neighbours at their final preview slots while the dragged row
    // finishes sliding into its new position. Group headers and the empty
    // group placeholder are shorter than session slots, so each row's own
    // height keeps the handoff seamless.
    const finalOffsets = new Map<string, AnimatedNode | number>();
    for (let j = 0; j < list.length; j++) {
      if (j === from) continue;
      let offset = 0;
      if (to > from && j > from && j <= to) offset = -SESSION_SLOT_H;
      else if (to < from && j >= to && j < from) offset = SESSION_SLOT_H;
      finalOffsets.set(list[j].key, offset);
    }
    const targetTop =
      to < from ? tops[to] : to > from ? tops[to] + heights[to] - SESSION_SLOT_H : top;
    preview.set(finalOffsets);
    if (targetTop !== top) await x.timing(targetTop - top, { duration: 130, easing: "easeOut" });
    if (preview() !== finalOffsets) return;
    preview.set(new Map());
    x.set(0);
    const current = rows();
    const unchanged = current.length === list.length && current.every((row, i) => row.key === list[i].key);
    if (!unchanged) return;
    props.onMoveSession(id, drop.group, drop.index, nextRoot);
  };

  // 分组拖动：在根级序列里调整分组顺序。根级项既包括其它分组块，也包括
  // 未分组会话，因此分组可以被拖到两个未分组会话之间；内部会话归属不变。
  // 被选中的分组整块（标题 + 内部行）跟随指针，其它根级项按高度让位。
  const startGroupDrag = (group: string, x: AnimatedValue) => {
    const list = rows();
    const { heights, tops } = treeGeometry(list);
    const items = rootItemGeometry(list, heights, tops);
    const from = items.findIndex((item) => item.kind === "group" && item.name === group);
    if (from < 0) return;
    dragGroup = { rows: list, items, from };
    const dragged = items[from];
    const offsets = new Map<string, AnimatedNode | number>();
    // 被拖动分组的内部行随标题一起跟随指针（标题行由 GroupRow 的 dragY 驱动）。
    for (let j = dragged.rowStart + 1; j < dragged.rowEnd; j++) offsets.set(list[j].key, x);
    for (let k = 0; k < items.length; k++) {
      if (k === from) continue;
      const item = items[k];
      const boundary = item.center - dragged.center;
      const node =
        k > from
          ? x.interpolate({
              inputRange: [boundary - DRAG_RAMP, boundary - DRAG_EASE],
              outputRange: [0, -dragged.height],
              extrapolate: "clamp",
              easing: "easeInOut",
            })
          : x.interpolate({
              inputRange: [boundary + DRAG_EASE, boundary + DRAG_RAMP],
              outputRange: [dragged.height, 0],
              extrapolate: "clamp",
              easing: "easeInOut",
            });
      for (let j = item.rowStart; j < item.rowEnd; j++) offsets.set(list[j].key, node);
    }
    preview.set(offsets);
  };

  const dropGroup = async (group: string, x: AnimatedValue, dy: number) => {
    const gesture = dragGroup;
    dragGroup = null;
    const gesturePreview = preview();
    if (!gesture || gesture.items[gesture.from]?.name !== group) {
      await x.timing(0, { duration: 130, easing: "easeOut" });
      if (preview() !== gesturePreview) return;
      preview.set(new Map());
      x.set(0);
      return;
    }
    const { rows: list, items, from } = gesture;
    const dragged = items[from];
    const center = dragged.center + dy;
    let to = from;
    if (dy > 0) {
      for (let k = from + 1; k < items.length; k++) {
        if (center >= items[k].center - 0.01) to = k;
        else break;
      }
    } else if (dy < 0) {
      for (let k = from - 1; k >= 0; k--) {
        if (center <= items[k].center + 0.01) to = k;
        else break;
      }
    }
    if (to === from) {
      await x.timing(0, { duration: 130, easing: "easeOut" });
      if (preview() !== gesturePreview) return;
      preview.set(new Map());
      x.set(0);
      return;
    }

    const finalOffsets = new Map<string, AnimatedNode | number>();
    for (let k = 0; k < items.length; k++) {
      if (k === from) continue;
      const item = items[k];
      let offset = 0;
      if (to > from && k > from && k <= to) offset = -dragged.height;
      else if (to < from && k >= to && k < from) offset = dragged.height;
      for (let j = item.rowStart; j < item.rowEnd; j++) finalOffsets.set(list[j].key, offset);
    }
    // 被拖动分组的内部行继续跟随 dragY 滑到最终位置。
    for (let j = dragged.rowStart + 1; j < dragged.rowEnd; j++) finalOffsets.set(list[j].key, x);
    let delta = 0;
    if (to > from) {
      for (let k = from + 1; k <= to; k++) delta += items[k].height;
    } else {
      for (let k = to; k < from; k++) delta -= items[k].height;
    }
    preview.set(finalOffsets);
    await x.timing(delta, { duration: 130, easing: "easeOut" });
    if (preview() !== finalOffsets) return;
    preview.set(new Map());
    x.set(0);
    const current = rows();
    const unchanged = current.length === list.length && current.every((row, i) => row.key === list[i].key);
    if (!unchanged) return;
    const order = items.map((item) => item.token);
    const [moved] = order.splice(from, 1);
    order.splice(to, 0, moved);
    props.onReorderRoot(order);
  };

  return (
    <View
      testID="sidebar"
      style={{
        position: "relative",
        width: "100%",
        flexShrink: 0,
        backgroundColor: C.bgSidebar,
        borderRightWidth: 1,
        borderRightColor: C.border,
        flexDirection: "column",
        height: "100%",
        overflow: "hidden",
      }}
    >
      {/* 顶部产品标识（参考布局的左上角品牌区）。 */}
      <SidebarBrand />

      {/* 顶部标题：搜索默认隐藏，点右侧搜索按钮后整行切换为搜索框。 */}
      {searchOpen() ? (
        <WorkspaceBar style={{ paddingLeft: 10, paddingRight: 8, gap: 6 }}>
          <FieldBox
            grow={false}
            style={{
              flexGrow: 1,
              flexShrink: 1,
              height: 30,
              paddingLeft: 11,
              paddingRight: 4,
              gap: 8,
            }}
          >
            <Icon name="search" size={14} color={C.textMuted} />
            <Input
              testID="session-search"
              accessibilityLabel="搜索连接"
              value={query()}
              placeholder="搜索会话"
              onChange={(e) => query.set(e.value)}
              style={INPUT_TEXT()}
            />
            <UiIconButton
              testID="search-close"
              label="关闭搜索"
              icon="x"
              size={22}
              iconSize={12}
              onPress={() => {
                query.set("");
                searchOpen.set(false);
              }}
            />
          </FieldBox>
        </WorkspaceBar>
      ) : (
        <WorkspaceBar style={{ paddingLeft: 14, paddingRight: 10, gap: 8 }}>
          <WorkspaceTitle label="连接" />
          <View style={{ flexGrow: 1 }} />
          <UiIconButton
            testID="session-search-open"
            label="搜索连接"
            icon="search"
            size={24}
            iconSize={14}
            onPress={() => searchOpen.set(true)}
          />
        </WorkspaceBar>
      )}

      {/* 会话树：右键分组管理该分组或新建连接/分组，右键空白处新建连接/分组。 */}
      <ContextMenu
        testID="sidebar-tree-menu"
        open={blankMenuOpen()}
        onOpenChange={({ open }) => blankMenuOpen.set(open)}
        style={{ flexGrow: 1, minHeight: 0, flexDirection: "column" }}
        trigger={
          <Scroll
            testID="session-tree"
            scrollbar={scrollTheme()}
            style={{ flexGrow: 1, minHeight: 0, backgroundColor: "transparent", paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 12 }}
          >
            <View style={{ flexDirection: "column", paddingTop: 4 }}>
              {rows().map((row) => {
                const current = () => {
                  const all = rows();
                  return all.find((x) => x.key === row.key) ?? row;
                };
                if (row.kind === "group") {
                  return (
                    <GroupRow
                      row={current}
                      collapsed={collapsed}
                      selected={props.selectedGroup}
                      offset={() => preview().get(row.key) ?? 0}
                      dragEnabled={() => query().trim() === ""}
                      onDrag={(group, x) => startGroupDrag(group, x)}
                      onDrop={(group, x, dy) => dropGroup(group, x, dy)}
                      onToggle={(group) => layout.toggleGroupCollapsed(group)}
                      onSelect={props.onSelectGroup}
                      onNewSession={props.onNewSession}
                      onNewGroup={props.onNewGroup}
                      onRenameGroup={props.onRenameGroup}
                      onDeleteGroup={props.onDeleteGroup}
                    />
                  );
                }
                if (row.kind === "group-empty") {
                  return <EmptyGroupRow row={current} offset={() => preview().get(row.key) ?? 0} />;
                }
                return (
                  <SessionRow
                    row={current}
                    selected={props.selected}
                    resolve={resolve}
                    offset={() => preview().get(row.key) ?? 0}
                    dragEnabled={() => query().trim() === ""}
                    onDrag={(x) => startDrag(row.sessionId ?? "", x)}
                    onDrop={(x, dy) => dropSession(row.sessionId ?? "", x, dy)}
                    onSelect={props.onSelect}
                    onOpenSession={props.onOpenSession}
                    onOpenFileSession={props.onOpenFileSession}
                    onEditSession={props.onEditSession}
                    onDuplicateSession={props.onDuplicateSession}
                    onDeleteSession={props.onDeleteSession}
                  />
                );
              })}
              {rows().length === 0 ? (
                <View style={{ paddingTop: 44, paddingLeft: 12, paddingRight: 12, alignItems: "center" }}>
                  <EmptyHeading
                    size="sm"
                    icon={query().trim() !== "" ? "search" : "server"}
                    title={query().trim() !== "" ? "没有匹配的连接" : "还没有保存的连接"}
                    description={query().trim() !== "" ? "换个关键词试试，或清空搜索。" : "在空白处右键选择「新建连接」，保存你的第一个 SSH 连接。"}
                  />
                </View>
              ) : null}
            </View>
            {/* 列表下方的留白也属于右键空白区域，用来新建连接或分组。 */}
            <View testID="session-tree-blank" style={{ flexGrow: 1, minHeight: 48 }} />
          </Scroll>
        }
      >
        <MenuItem
          testID="tree-menu-new-group"
          text="新建分组"
          icon="folder"
          onSelect={() => props.onNewGroup()}
        />
        <MenuItem
          testID="tree-menu-new-session"
          text="新建连接"
          icon="plus"
          onSelect={() => props.onNewSession()}
        />
      </ContextMenu>

      {/* 底部「更多」菜单 */}
      {moreOpen() ? (
        <View
          testID="side-more-backdrop"
          onPress={() => moreOpen.set(false)}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 70 }}
        />
      ) : null}
      <View
        style={{
          position: "relative",
          zIndex: 75,
          flexDirection: "row",
          alignItems: "center",
          gap: 2,
          paddingLeft: 10,
          paddingRight: 10,
          paddingTop: 8,
          paddingBottom: 8,
          borderTopWidth: 1,
          borderTopColor: C.border,
          flexShrink: 0,
        }}
      >
        <View style={{ position: "relative" }}>
          <View
            testID="side-more"
            accessibilityLabel="更多"
            onPress={() => moreOpen.set(!moreOpen())}
            onMouseEnter={() => hoverMore.set(true)}
            onMouseLeave={() => hoverMore.set(false)}
            style={{
              height: 32,
              paddingLeft: 10,
              paddingRight: 10,
              borderRadius: R.control,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              backgroundColor: moreOpen() ? C.bgSelected : hoverMore() ? C.bgHover : "transparent",
              cursor: "pointer",
              transitionProperty: "background-color",
              transitionDuration: motion(),
              transitionTimingFunction: EASE,
            }}
          >
            <Icon name="ellipsis" size={15} color={hoverMore() || moreOpen() ? C.text : C.textSecondary} />
            <Text style={{ fontFamily: FONT_UI, fontSize: FS.md, fontWeight: 500, lineHeight: 18, color: hoverMore() || moreOpen() ? C.text : C.textSecondary }}>
              更多
            </Text>
          </View>
          {moreOpen() ? (
            <View
              testID="side-more-menu"
              style={{
                position: "absolute",
                left: 0,
                bottom: 34,
                width: 180,
                padding: 5,
                borderRadius: R.lg,
                backgroundColor: C.bgOverlay,
                borderWidth: 1,
                borderColor: C.border,
                boxShadow: shadowMenu(),
                zIndex: 80,
                flexDirection: "column",
                gap: 1,
              }}
            >
              <MoreMenuItem
                testID="side-key-manage"
                label="密钥管理"
                icon="key-round"
                onPress={() => {
                  moreOpen.set(false);
                  props.onManageKeys();
                }}
              />
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}
