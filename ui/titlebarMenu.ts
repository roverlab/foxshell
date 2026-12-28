// 顶栏左上角「文件」「关于」原生弹出菜单的条目定义。与界面分离，方便测试
// 条目与回调的对应关系。
import type { MenuItem } from "nsgo/desktop";

export interface FileMenuActions {
  onNewConnection: () => void;
  onImportConfig: () => void;
  onExportConfig: () => void;
}

export function fileMenuItems(actions: FileMenuActions): MenuItem[] {
  return [
    { label: "新建连接", onSelect: actions.onNewConnection },
    { type: "separator" },
    { label: "导入配置", onSelect: actions.onImportConfig },
    { label: "导出配置", onSelect: actions.onExportConfig },
  ];
}

export interface TitlebarMenuActions {
  onOpenAbout: () => void;
  onCheckUpdate: () => void;
  onQuit: () => void;
}

export function aboutMenuItems(actions: TitlebarMenuActions): MenuItem[] {
  return [
    { label: "关于 FoxShell", onSelect: actions.onOpenAbout },
    { label: "检查更新…", onSelect: actions.onCheckUpdate },
    { type: "separator" },
    { label: "退出", role: "quit", onSelect: actions.onQuit },
  ];
}
