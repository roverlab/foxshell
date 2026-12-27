// Settings → 终端外观: dark and light app appearances each pick a terminal
// scheme and show their own live preview underneath the selector. The library
// is a plain list grouped into classic dark, classic light and custom schemes:
// clicking an entry opens the shared read-only viewer modal, where a copied or
// edited draft opens the editor modal. Only saved schemes reach the backend.
import { Clipboard, signal, Text, View } from "nsgo";
import { Select } from "nsgo/ui";
import { localPickTerminalScheme, localReadTerminalScheme, localSaveTerminalScheme } from "xshell";
import { C, currentAppearance, EASE, FONT_UI, motion, R, shadowSm } from "../theme";
import { Icon } from "../icons";
import { Badge, IconTile, Segmented, UiButton } from "../ui";
import { toast } from "../toast";
import {
  cloneSchemeData,
  parseTerminalScheme,
  serializeTerminalScheme,
  type TerminalAppearanceDraft,
  type TerminalScheme,
  type TerminalSchemeData,
} from "../terminal/appearance";
import { TerminalSchemeDialog, TerminalSchemeViewer, type SchemeEditorRequest } from "./TerminalSchemeDialog";
import { TerminalSchemePreview } from "./TerminalSchemePreview";

type LibraryTab = "dark" | "light" | "custom";

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function availableName(base: string, draft: TerminalAppearanceDraft): string {
  const names = new Set(draft.schemes().map((s) => s.name));
  const stem = base.replace(/[\r\n\t]+/g, " ").trim() || "自定义方案";
  if (!names.has(stem)) return stem;
  for (let i = 2; i < 10000; i++) {
    const candidate = `${stem} ${i}`;
    if (!names.has(candidate)) return candidate;
  }
  return `${stem} ${Date.now()}`;
}

function SlotCard(props: {
  testID: string;
  previewTestID: string;
  captionTestID: string;
  label: string;
  desc: string;
  previewLabel: string;
  icon: "moon" | "sun";
  scheme: () => TerminalScheme;
  value: () => string;
  options: Array<{ value: string; label: string; testID?: string }>;
  onChange: (value: string) => void;
}) {
  const s = () => props.scheme();
  const summary = () =>
    `${s().name} · ${
      s().builtin ? (s().tone === "light" ? "浅色经典（只读）" : "深色经典（只读）") : "自定义方案"
    }`;
  return (
    <View
      testID={props.testID}
      style={{
        flexGrow: 1,
        flexBasis: 0,
        minWidth: 0,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 12,
        paddingBottom: 14,
        flexDirection: "column",
        gap: 10,
        borderRadius: R.xl,
        borderWidth: 1,
        borderColor: C.border,
        backgroundColor: C.bgCard,
        boxShadow: shadowSm(),
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <IconTile icon={props.icon} size={30} iconSize={15} tone="neutral" />
        <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column", gap: 1 }}>
          <Text style={{ fontFamily: FONT_UI, fontSize: 13, fontWeight: 600, lineHeight: 18, color: C.text }}>
            {props.label}
          </Text>
          <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>{props.desc}</Text>
        </View>
      </View>
      <Select
        testID={props.testID === "terminal-appearance-dark-row" ? "terminal-appearance-dark-scheme" : "terminal-appearance-light-scheme"}
        accessibilityLabel={`${props.label}配色方案`}
        options={props.options}
        value={props.value()}
        onChange={({ value }) => props.onChange(value)}
        style={{ height: 36, width: "100%" }}
      />
      <View style={{ height: 1, backgroundColor: C.borderSoft }} />
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ flexShrink: 0, fontFamily: FONT_UI, fontSize: 11, fontWeight: 500, lineHeight: 16, color: C.textSecondary }}>
          {props.previewLabel}
        </Text>
        <Text
          testID={props.captionTestID}
          style={{
            flexShrink: 1,
            minWidth: 0,
            numberOfLines: 1,
            textOverflow: "ellipsis",
            textAlign: "right",
            fontFamily: FONT_UI,
            fontSize: 11,
            lineHeight: 16,
            color: C.textMuted,
          }}
        >
          {summary()}
        </Text>
      </View>
      <TerminalSchemePreview testID={props.previewTestID} scheme={props.scheme} compact={() => true} />
    </View>
  );
}

function SchemeCard(props: {
  testID: string;
  scheme: () => TerminalScheme;
  activeDark: () => boolean;
  activeLight: () => boolean;
  onPress: () => void;
}) {
  const hover = signal(false);
  const s = () => props.scheme();
  return (
    <View
      testID={props.testID}
      accessibilityLabel={s().name}
      onPress={props.onPress}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        flexGrow: 1,
        flexBasis: "46%",
        minWidth: 260,
        minHeight: 62,
        paddingLeft: 12,
        paddingRight: 10,
        paddingTop: 10,
        paddingBottom: 10,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        borderRadius: R.lg,
        borderWidth: 1,
        borderColor: hover() ? C.borderStrong : C.border,
        backgroundColor: hover() ? C.bgCardHover : C.bgCard,
        cursor: "pointer",
        transitionProperty: "background-color, border-color",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
      }}
    >
      <IconTile icon="terminal" size={30} iconSize={15} tone="neutral" />
      <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column", gap: 4 }}>
        <Text
          testID={`${props.testID}-name`}
          style={{
            numberOfLines: 1,
            textOverflow: "ellipsis",
            fontFamily: FONT_UI,
            fontSize: 13,
            fontWeight: 500,
            lineHeight: 18,
            color: C.text,
          }}
        >
          {s().name}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
          {s().builtin ? (
            <Badge label={s().tone === "light" ? "浅色经典" : "深色经典"} tone="neutral" />
          ) : (
            <Badge label="自定义" tone="neutral" />
          )}
          {props.activeDark() ? <Badge label="深色使用中" tone="accent" /> : null}
          {props.activeLight() ? <Badge label="浅色使用中" tone="info" /> : null}
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
        <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: hover() ? C.text : C.textMuted }}>查看</Text>
        <Icon name="chevron-right" size={14} color={hover() ? C.text : C.textMuted} />
      </View>
    </View>
  );
}

/**
 * Owns the terminal-appearance page state. SettingsDialog creates it once and
 * hands it to both the page (inside the scrollable settings body) and the
 * overlay (outside the settings ModalShell, so dialogs centre on the window
 * instead of scrolling or clipping with the page).
 */
export function createTerminalAppearanceController(draft: TerminalAppearanceDraft) {
  const initialAppearance = currentAppearance();
  const initialSelected = initialAppearance === "light" ? draft.lightId() : draft.darkId();
  const initialScheme = draft.scheme(initialSelected);
  const initialTab: LibraryTab = initialScheme
    ? initialScheme.builtin
      ? (initialScheme.tone ?? initialAppearance)
      : "custom"
    : initialAppearance;
  const libraryTab = signal<LibraryTab>(initialTab);
  const importing = signal(false);
  const editor = signal<SchemeEditorRequest | null>(null);
  const viewingId = signal<string | null>(null);

  // 新建自定义方案以当前应用外观正在使用的终端方案为蓝本。
  const baseScheme = (): TerminalScheme =>
    currentAppearance() === "light" ? draft.lightScheme() : draft.darkScheme();
  const viewedScheme = (): TerminalScheme | undefined => {
    const id = viewingId();
    return id ? draft.scheme(id) : undefined;
  };
  const schemesOf = (tab: LibraryTab): TerminalScheme[] => {
    const all = draft.schemes();
    if (tab === "custom") return all.filter((s) => !s.builtin);
    return all.filter((s) => s.builtin && s.tone === tab);
  };
  const visibleSchemes = (): TerminalScheme[] => schemesOf(libraryTab());
  const openViewer = (id: string) => {
    if (draft.scheme(id)) viewingId.set(id);
  };

  const options = () =>
    draft.schemes().map((s) => ({
      value: s.id,
      label: s.name,
      testID: `terminal-appearance-option-${s.id}`,
    }));

  const adopt = (created: TerminalScheme, source?: TerminalScheme) => {
    if (source) {
      const usedByDark = source.id === draft.darkId();
      const usedByLight = source.id === draft.lightId();
      if (usedByDark && !usedByLight) {
        draft.setDark(created.id);
        return;
      }
      if (usedByLight && !usedByDark) {
        draft.setLight(created.id);
        return;
      }
      if (source.tone === "light") {
        draft.setLight(created.id);
        return;
      }
      if (source.tone === "dark") {
        draft.setDark(created.id);
        return;
      }
    }
    if (currentAppearance() === "dark") draft.setDark(created.id);
    else draft.setLight(created.id);
  };

  const openCreate = (kind: "new" | "copy", sourceOverride?: TerminalScheme) => {
    try {
      const source = sourceOverride ?? baseScheme();
      const isCopy = kind === "copy";
      const stem = source.name.length > 54 ? source.name.slice(0, 54) : source.name;
      const name = availableName(isCopy ? `${stem} 副本` : "自定义方案", draft);
      const initial = cloneSchemeData(source, name);
      editor.set({
        mode: "create",
        sourceId: source.id,
        heading: isCopy ? "复制为自定义方案" : "新建自定义方案",
        subtitle: isCopy
          ? `基于「${source.name}」复制，可修改名称与颜色后保存。`
          : `基于「${source.name}」创建，保存后加入自定义方案并立即应用。`,
        initial,
      });
    } catch (e) {
      toast.show(`${kind === "copy" ? "复制" : "新建"}失败：${messageOf(e)}`, "error");
    }
  };

  const openEdit = (scheme: TerminalScheme) => {
    if (scheme.builtin) return;
    try {
      editor.set({
        mode: "edit",
        id: scheme.id,
        heading: "编辑配色方案",
        subtitle: `编辑「${scheme.name}」，保存后立即更新正在使用它的终端。`,
        initial: cloneSchemeData(scheme),
      });
    } catch (e) {
      toast.show(`无法打开编辑器：${messageOf(e)}`, "error");
    }
  };

  const saveEditor = (data: TerminalSchemeData) => {
    const request = editor();
    if (!request) return;
    if (request.mode === "edit" && request.id) {
      draft.updateCustom(request.id, data);
      editor.set(null);
      libraryTab.set("custom");
      toast.show(`已暂存配色方案「${data.name}」，点击下方「保存」生效`);
      return;
    }
    const source = request.sourceId ? draft.scheme(request.sourceId) : undefined;
    const created = draft.addCustom(data);
    adopt(created, source);
    editor.set(null);
    libraryTab.set("custom");
    toast.show(`已暂存「${created.name}」，点击下方「保存」生效`);
  };

  const copyJSON = (scheme: TerminalScheme) => {
    try {
      const content = serializeTerminalScheme(scheme);
      void Clipboard.writeText(content).then(
        () => toast.show(`已复制「${scheme.name}」的配色 JSON`),
        () => toast.show("复制失败，请重试。", "error"),
      );
    } catch (e) {
      toast.show(`复制失败：${messageOf(e)}`, "error");
    }
  };

  const importScheme = () => {
    if (importing()) return;
    importing.set(true);
    void Promise.resolve(localPickTerminalScheme())
      .then((path) => {
        const picked = typeof path === "string" ? path.trim() : "";
        if (!picked) return; // cancelled
        const raw = localReadTerminalScheme(picked);
        const data = parseTerminalScheme(String(raw));
        const created = draft.addCustom(data);
        adopt(created);
        libraryTab.set("custom");
        toast.show(`已导入「${created.name}」，点击下方「保存」生效`);
      })
      .catch((e) => toast.show(`导入失败：${messageOf(e)}`, "error"))
      .finally(() => importing.set(false));
  };

  const exportScheme = (scheme: TerminalScheme) => {
    let content = "";
    try {
      content = serializeTerminalScheme(scheme);
    } catch (e) {
      toast.show(`导出失败：${messageOf(e)}`, "error");
      return;
    }
    const safe = scheme.name.replace(/[\\/:*?"<>|]/g, "_").trim() || "terminal-scheme";
    void Promise.resolve(localSaveTerminalScheme(`${safe}.foxshell-theme.json`, content))
      .then((path) => {
        if (typeof path === "string" && path.trim() !== "") toast.show(`已导出「${scheme.name}」`);
      })
      .catch((e) => toast.show(`导出失败：${messageOf(e)}`, "error"));
  };

  const removeScheme = (scheme: TerminalScheme) => {
    if (scheme.builtin) return;
    draft.removeCustom(scheme.id);
    viewingId.set(null);
    const fallback = baseScheme();
    libraryTab.set(fallback.builtin ? (fallback.tone ?? "dark") : "custom");
    toast.show(`已暂存删除「${scheme.name}」，点击下方「保存」生效`);
  };

  const counts = () => ({
    dark: schemesOf("dark").length,
    light: schemesOf("light").length,
    custom: schemesOf("custom").length,
  });
  const tabs = () => {
    const c = counts();
    return [
      { value: "dark", label: `深色经典 ${c.dark}`, testID: "terminal-library-tab-dark", checkTestID: "terminal-library-tab-dark-check" },
      { value: "light", label: `浅色经典 ${c.light}`, testID: "terminal-library-tab-light", checkTestID: "terminal-library-tab-light-check" },
      { value: "custom", label: `自定义 ${c.custom}`, testID: "terminal-library-tab-custom", checkTestID: "terminal-library-tab-custom-check" },
    ];
  };

  // Accessor (not a plain const) so the modal reacts when viewingId changes.
  const openedScheme = () => viewedScheme();

  return {
    libraryTab,
    importing,
    editor,
    viewingId,
    visibleSchemes,
    options,
    openViewer,
    openCreate,
    openEdit,
    saveEditor,
    copyJSON,
    importScheme,
    exportScheme,
    removeScheme,
    tabs,
    openedScheme,
  };
}

export function TerminalAppearanceOverlay(props: {
  controller: ReturnType<typeof createTerminalAppearanceController>;
  draft: TerminalAppearanceDraft;
}) {
  const {
    editor,
    viewingId,
    openedScheme,
    saveEditor,
    openEdit,
    openCreate,
    copyJSON,
    exportScheme,
    removeScheme,
  } = props.controller;
  const draft = props.draft;
  return (
    <>
      {editor() ? (
        <TerminalSchemeDialog
          request={editor()!}
          onCancel={() => editor.set(null)}
          onSave={saveEditor}
        />
      ) : null}
      {openedScheme() ? (
        <TerminalSchemeViewer
          scheme={openedScheme()!}
          activeDark={draft.darkId() === openedScheme()!.id}
          activeLight={draft.lightId() === openedScheme()!.id}
          onClose={() => viewingId.set(null)}
          onEdit={(scheme) => {
            viewingId.set(null);
            openEdit(scheme);
          }}
          onCopy={(scheme) => {
            viewingId.set(null);
            openCreate("copy", scheme);
          }}
          onCopyJSON={copyJSON}
          onExport={exportScheme}
          onDelete={removeScheme}
        />
      ) : null}
    </>
  );
}

export function TerminalAppearancePage(props: {
  controller: ReturnType<typeof createTerminalAppearanceController>;
  draft: TerminalAppearanceDraft;
}) {
  const {
    libraryTab,
    importing,
    visibleSchemes,
    options,
    openViewer,
    openCreate,
    importScheme,
    tabs,
  } = props.controller;
  const draft = props.draft;

  return (
    <View testID="terminal-appearance-page" style={{ paddingBottom: 24, flexDirection: "column" }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 14, marginBottom: 16 }}>
          <View style={{ flexShrink: 1, minWidth: 0, flexDirection: "column" }}>
            <Text style={{ fontFamily: FONT_UI, fontSize: 24, fontWeight: 600, lineHeight: 30, letterSpacing: -0.35, color: C.text }}>
              终端外观
            </Text>
            <Text style={{ marginTop: 5, fontFamily: FONT_UI, fontSize: 13, lineHeight: 20, color: C.textMuted, maxWidth: 460 }}>
              终端配色独立于应用界面。为深色、浅色外观分别选择方案，或从经典方案复制并定制自己的配色。
            </Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0, marginTop: 2 }}>
            <UiButton
              testID="terminal-scheme-import"
              label={importing() ? "导入中…" : "导入"}
              icon="upload"
              size="sm"
              variant="secondary"
              disabled={importing()}
              onPress={importScheme}
            />
            <UiButton
              testID="terminal-scheme-new"
              label="新建自定义"
              icon="plus"
              size="sm"
              variant="primary"
              onPress={() => openCreate("new")}
            />
          </View>
        </View>

        <View style={{ flexDirection: "row", alignItems: "stretch", gap: 12 }}>
          <SlotCard
            testID="terminal-appearance-dark-row"
            previewTestID="terminal-appearance-dark-preview"
            captionTestID="terminal-appearance-dark-caption"
            label="深色外观"
            desc="应用为深色时自动使用"
            previewLabel="深色预览"
            icon="moon"
            scheme={() => draft.darkScheme()}
            value={() => draft.darkId()}
            options={options()}
            onChange={(value) => draft.setDark(value)}
          />
          <SlotCard
            testID="terminal-appearance-light-row"
            previewTestID="terminal-appearance-light-preview"
            captionTestID="terminal-appearance-light-caption"
            label="浅色外观"
            desc="应用为浅色时自动使用"
            previewLabel="浅色预览"
            icon="sun"
            scheme={() => draft.lightScheme()}
            value={() => draft.lightId()}
            options={options()}
            onChange={(value) => draft.setLight(value)}
          />
        </View>

        <View style={{ marginTop: 18, marginBottom: 8, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={{ fontFamily: FONT_UI, fontSize: 13, fontWeight: 600, lineHeight: 18, color: C.text }}>
            配色方案库
          </Text>
          <Text testID="terminal-scheme-count" style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
            {draft.schemes().length} 个方案
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 10 }}>
          <Segmented
            value={() => libraryTab()}
            onChange={(value) => libraryTab.set(value as LibraryTab)}
            items={tabs()}
          />
          <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
            {libraryTab() === "custom"
              ? "点击方案可在弹窗中查看；自定义方案可编辑、导出或删除"
              : "点击方案可在弹窗中查看；内置经典方案只读，可复制后修改"}
          </Text>
        </View>

        {visibleSchemes().length === 0 ? (
          <View
            testID="terminal-library-empty"
            style={{
              paddingTop: 24,
              paddingBottom: 24,
              paddingLeft: 18,
              paddingRight: 18,
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              borderRadius: R.xl,
              borderWidth: 1,
              borderColor: C.border,
              backgroundColor: C.bgCard,
              flexDirection: "column",
            }}
          >
            <IconTile icon="terminal" size={34} iconSize={17} tone="accent" />
            <Text style={{ fontFamily: FONT_UI, fontSize: 13, fontWeight: 500, lineHeight: 18, color: C.textSecondary }}>
              还没有自定义方案
            </Text>
            <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 17, color: C.textMuted, textAlign: "center" }}>
              点击右上角「新建自定义」或导入已有的配色文件；也可以在上方选择一套经典方案，点击「查看」后复制为自定义方案。
            </Text>
          </View>
        ) : (
          <View testID="terminal-scheme-library" style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            <Each of={visibleSchemes()} key={(s) => s.id}>
              {(item) => (
                <SchemeCard
                  testID={`terminal-scheme-item-${item().id}`}
                  scheme={() => item()}
                  activeDark={() => draft.darkId() === item().id}
                  activeLight={() => draft.lightId() === item().id}
                  onPress={() => openViewer(item().id)}
                />
              )}
            </Each>
          </View>
        )}

        <View style={{ marginTop: 12, flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
            选择或修改的方案仅在本页预览，点击下方「保存」后才会应用到真实终端并写入本地；点击方案库中的方案可在弹窗中查看色值与色板。导出文件为 .foxshell-theme.json，可在其他设备上导入。
          </Text>
        </View>
    </View>
  );
}
