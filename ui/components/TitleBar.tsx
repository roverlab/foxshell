// 顶栏采用参考布局的左上角：最左是侧栏开关，紧接「文件」与「关于」菜单，
// 右侧依次为同步状态、明暗切换、
// 设置、分隔线、最小化 / 最大化 / 关闭；产品标识移到侧栏顶部（Sidebar）。
// 外观采用 shadcn/ui 的扁平工具栏：下方一条中性细线，同步状态为 outlined
// 小按钮。macOS 的窗口按钮在左上角：保留系统原生红绿灯，不绘制右侧的自绘
// 窗口按钮，也不隐藏原生按钮；NSGo 的 TitleBar 会在红绿灯宽度内自动让位，
// 让侧栏开关与「关于」菜单落在它们右侧。
import { effect, platform, signal, Text, View } from "nsgo";
import { TitleBar as NativeTitleBar } from "nsgo/base";
import { Menu, type MenuItem, Window } from "nsgo/desktop";
import { checkForUpdate } from "nsgo/updater";
import { hideWindowControls, requestQuit, showWindowControls } from "xshell";
import { appearance, C, currentAppearance, EASE, FS, FONT_UI, M, motion, motionSlow, R, shadowXs } from "../theme";
import { Icon, type IconName } from "../icons";
import { UiIconButton } from "../ui";
import { syncStatus } from "../syncStatus";
import { aboutMenuItems, fileMenuItems } from "../titlebarMenu";

function TitleTool(props: {
  testID: string;
  label: string;
  icon: IconName;
  onPress: () => void;
  active?: boolean;
}) {
  return (
    <UiIconButton
      testID={props.testID}
      label={props.label}
      icon={props.icon}
      size={M.toolbarControlH}
      iconSize={15}
      radius={R.control}
      active={() => !!props.active}
      onPress={props.onPress}
    />
  );
}

function WindowButton(props: { testID: string; label: string; kind: "min" | "max" | "close" }) {
  const hover = signal(false);
  const closeHot = () => props.kind === "close" && hover();
  const fire = () => {
    if (props.kind === "min") Window.minimize();
    else if (props.kind === "max") Window.toggleMaximize();
    // 关闭按钮即退出程序：走 NSGo 的退出请求（不是直接 Quit），退出守卫才能
    // 在仍有标签页时先让界面确认；没有标签页时请求直接得到批准并退出。
    // 原生关闭按钮与 Alt+F4 仍由同一守卫在系统关闭请求到达时拦截。
    else requestQuit();
  };
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.label}
      onPress={fire}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        width: 40,
        height: M.titleH,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: closeHot() ? C.dangerSolid : hover() ? C.bgHover : "transparent",
        transitionProperty: "background-color",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
        flexShrink: 0,
      }}
    >
      <Icon
        name={props.kind === "min" ? "minus" : props.kind === "max" ? "square" : "x"}
        size={props.kind === "max" ? 10 : 11}
        color={closeHot() ? C.dangerText : hover() ? C.text : C.textMuted}
      />
    </View>
  );
}

function NativePopupMenuButton(props: {
  testID: string;
  label: string;
  accessibilityLabel: string;
  items: () => MenuItem[];
}) {
  const hover = signal(false);
  const open = signal(false);
  const show = async (pointerX: number) => {
    if (open()) return;
    open.set(true);
    try {
      // pagePosition 是根视图坐标，已经包含顶栏左侧（以及 macOS 红绿灯）的
      // 让位；以点击位置向左推回按钮左缘，让菜单贴着按钮下沿展开。
      await Menu.popup(props.items(), { x: Math.max(6, Math.round(pointerX - 24)), y: M.titleH });
    } finally {
      open.set(false);
    }
  };
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      onPress={(e) => {
        void show(e.pagePosition.x);
      }}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        height: M.toolbarControlH,
        paddingLeft: 9,
        paddingRight: 9,
        borderRadius: R.control,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: open() ? C.bgSelected : hover() ? C.bgHover : "transparent",
        cursor: "pointer",
        transitionProperty: "background-color",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          fontFamily: FONT_UI,
          fontSize: FS.md,
          fontWeight: 500,
          lineHeight: 18,
          color: open() || hover() ? C.text : C.textSecondary,
          flexShrink: 0,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

export function TitleBar(props: {
  onToggleSidebar: () => void;
  onOpenAbout: () => void;
  onNewConnection: () => void;
  onImportConfig: () => void;
  onExportConfig: () => void;
  onOpenSettings: () => void;
  onSync: () => void;
}) {
  const hoverSync = signal(false);
  const isMac = platform.os === "macos";
  const toggleTheme = () => appearance.setMode(currentAppearance() === "dark" ? "light" : "dark");
  const syncTone = () => syncStatus.tone();
  const syncInk = () => (syncTone() === "danger" ? C.danger : syncTone() === "ok" || syncTone() === "busy" ? C.ok : C.textMuted);
  // Windows / Linux 的窗口按钮由本组件绘制，挂载时隐藏 NSGo 原生按钮，卸载时
  // 恢复。macOS 保留原生红绿灯，因此不隐藏原生按钮。
  effect(() => {
    if (isMac) return;
    hideWindowControls();
    return () => showWindowControls();
  });

  return (
    <NativeTitleBar
      testID="titlebar"
      style={{
        height: M.titleH,
        minHeight: M.titleH,
        maxHeight: M.titleH,
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: C.bgTitlebar,
        borderBottomWidth: 1,
        borderBottomColor: C.border,
        paddingLeft: 12,
        paddingRight: 4,
        flexShrink: 0,
      }}
    >
      {/* 左上角：侧栏开关；macOS 上由 TitleBar 在原生红绿灯之后让位。 */}
      <View
        desktop={{ windowDrag: false }}
        style={{ flexDirection: "row", alignItems: "center", gap: 4, height: M.titleH, flexShrink: 0 }}
      >
        <TitleTool
          testID="titlebar-sidebar-toggle"
          label="切换侧栏"
          icon="panel-left"
          onPress={props.onToggleSidebar}
        />
        <NativePopupMenuButton
          testID="titlebar-file-menu"
          label="文件"
          accessibilityLabel="文件菜单"
          items={() =>
            fileMenuItems({
              onNewConnection: props.onNewConnection,
              onImportConfig: props.onImportConfig,
              onExportConfig: props.onExportConfig,
            })
          }
        />
        <NativePopupMenuButton
          testID="titlebar-about-menu"
          label="关于"
          accessibilityLabel="关于菜单"
          items={() =>
            aboutMenuItems({
              onOpenAbout: props.onOpenAbout,
              onCheckUpdate: () => checkForUpdate(),
              onQuit: () => requestQuit(),
            })
          }
        />
      </View>

      {/* 右侧工具区：严格按 HTML 顺序排列 */}
      <View
        desktop={{ windowDrag: false }}
        style={{ marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 2, height: M.titleH, flexShrink: 0 }}
      >
        <View
          testID="titlebar-sync"
          accessibilityLabel={`立即同步：${syncStatus.label()}`}
          onPress={props.onSync}
          onMouseEnter={() => hoverSync.set(true)}
          onMouseLeave={() => hoverSync.set(false)}
          style={{
            height: M.toolbarControlH,
            marginRight: 8,
            paddingLeft: 10,
            paddingRight: 11,
            borderRadius: R.control,
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
            backgroundColor: hoverSync() ? C.secondaryHover : C.secondaryBg,
            borderWidth: 1,
            borderColor: hoverSync() ? C.borderStrong : C.border,
            boxShadow: shadowXs(),
            cursor: "pointer",
            transitionProperty: "background-color, border-color",
            transitionDuration: motion(),
            transitionTimingFunction: EASE,
            flexShrink: 0,
          }}
        >
          <View
            testID="titlebar-sync-dot"
            style={{
              width: 6,
              height: 6,
              borderRadius: R.pill,
              backgroundColor: syncInk(),
              opacity: syncTone() === "busy" ? 0.6 : 1,
              transform: [{ scale: syncTone() === "busy" ? 1.35 : 1 }],
              transitionProperty: "transform, opacity",
              transitionDuration: motionSlow(),
              transitionTimingFunction: EASE,
              flexShrink: 0,
            }}
          />
          <Text
            testID="titlebar-sync-text"
            style={{
              fontFamily: FONT_UI,
              fontSize: FS.sm,
              fontWeight: 500,
              lineHeight: 16,
              color: syncTone() === "danger" ? C.danger : hoverSync() ? C.text : C.textSecondary,
              flexShrink: 0,
            }}
          >
            {syncStatus.label()}
          </Text>
        </View>

        <TitleTool
          testID="titlebar-theme-toggle"
          label={currentAppearance() === "dark" ? "切换到浅色外观" : "切换到深色外观"}
          icon={currentAppearance() === "dark" ? "moon" : "sun"}
          onPress={toggleTheme}
        />
        <TitleTool
          testID="open-settings"
          label="设置"
          icon="settings"
          onPress={props.onOpenSettings}
        />

        {isMac ? null : (
          <View style={{ width: 1, height: 16, marginLeft: 6, marginRight: 6, backgroundColor: C.border, flexShrink: 0 }} />
        )}

        {isMac ? null : (
          <View testID="titlebar-window-controls" style={{ flexDirection: "row", alignItems: "center", height: M.titleH, marginLeft: 2 }}>
            <WindowButton testID="window-minimize" label="最小化" kind="min" />
            <WindowButton testID="window-maximize" label="最大化" kind="max" />
            <WindowButton testID="window-close" label="关闭" kind="close" />
          </View>
        )}
      </View>
    </NativeTitleBar>
  );
}
