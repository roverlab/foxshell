// 顶栏沿用现有功能顺序：左侧反色品牌标记 + FoxShell；右侧依次为同步状态、
// 切换侧栏、明暗切换、设置、分隔线、最小化 / 最大化 / 关闭。外观采用
// shadcn/ui 的扁平工具栏：下方一条中性细线，同步状态为 outlined 小按钮。
import { effect, signal, Text, View } from "nsgo";
import { TitleBar as NativeTitleBar } from "nsgo/base";
import { Window } from "nsgo/desktop";
import { hideWindowControls, showWindowControls } from "xshell";
import { appearance, C, currentAppearance, EASE, FS, FONT_UI, M, motion, motionSlow, R, shadowXs } from "../theme";
import { Icon, type IconName } from "../icons";
import { BrandMark, UiIconButton } from "../ui";
import { syncStatus } from "../syncStatus";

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
    else Window.close();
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

export function TitleBar(props: {
  sidebarOpen: () => boolean;
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
  onSync: () => void;
}) {
  const hoverSync = signal(false);
  const toggleTheme = () => appearance.setMode(currentAppearance() === "dark" ? "light" : "dark");
  const syncTone = () => syncStatus.tone();
  const syncInk = () => (syncTone() === "danger" ? C.danger : syncTone() === "ok" || syncTone() === "busy" ? C.ok : C.textMuted);
  // 顶栏的窗口按钮由本组件绘制，挂载时隐藏 NSGo 原生按钮，卸载时恢复。
  effect(() => {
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
        paddingLeft: 16,
        paddingRight: 4,
        flexShrink: 0,
      }}
    >
      {/* 左侧品牌 */}
      <View
        desktop={{ windowDrag: true }}
        style={{ flexDirection: "row", alignItems: "center", height: M.titleH, flexShrink: 0 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
          <BrandMark size={26} />
          <Text style={{ fontFamily: FONT_UI, fontSize: 14, fontWeight: 600, lineHeight: 20, letterSpacing: -0.1, color: C.text }}>
            FoxShell
          </Text>
          <View style={{ width: 1, height: 12, marginLeft: 2, marginRight: 2, backgroundColor: C.borderStrong, flexShrink: 0 }} />
          <Text style={{ fontFamily: FONT_UI, fontSize: FS.xs, fontWeight: 400, lineHeight: 16, letterSpacing: 0.2, color: C.textMuted }}>
            本地工作区
          </Text>
        </View>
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
          testID="titlebar-sidebar-toggle"
          label="切换侧栏"
          icon="panel-left"
          active={props.sidebarOpen()}
          onPress={props.onToggleSidebar}
        />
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

        <View style={{ width: 1, height: 16, marginLeft: 6, marginRight: 6, backgroundColor: C.border, flexShrink: 0 }} />

        <View testID="titlebar-window-controls" style={{ flexDirection: "row", alignItems: "center", height: M.titleH, marginLeft: 2 }}>
          <WindowButton testID="window-minimize" label="最小化" kind="min" />
          <WindowButton testID="window-maximize" label="最大化" kind="max" />
          <WindowButton testID="window-close" label="关闭" kind="close" />
        </View>
      </View>
    </NativeTitleBar>
  );
}
