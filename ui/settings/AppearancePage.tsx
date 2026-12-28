// The 通用 settings page holds the display mode (follow system / light / dark)
// and the terminal font preference. Display mode applies immediately; terminal
// fonts commit with the dialog's 保存 button. The interface has no configurable
// brand colour — highlights and primary actions use the fixed monochrome
// palette.
import { Text, View } from "nsgo";
import { C, FS, FONT_UI, appearance } from "../theme";
import { Segmented } from "../ui";
import { Card, PageHeader, Row } from "./cards";
import { TerminalFontSection } from "./TerminalFontSection";

export function AppearancePage(props: { registerSave?: (save: () => boolean) => void }) {
  return (
    <View testID="appearance-page" style={{ paddingBottom: 28, flexDirection: "column" }}>
      <PageHeader title="外观" subtitle="选择显示模式，更改即时生效并自动保存。" />

      <Card>
        <Row label="显示模式" desc="浅色、深色或跟随系统外观。" last>
          <Segmented
            value={() => appearance.mode()}
            onChange={(v) => appearance.setMode(v as "system" | "light" | "dark")}
            items={[
              { value: "system", label: "跟随系统", testID: "appearance-mode-system", checkTestID: "appearance-mode-system-check" },
              { value: "light", label: "浅色", testID: "appearance-mode-light", checkTestID: "appearance-mode-light-check" },
              { value: "dark", label: "深色", testID: "appearance-mode-dark", checkTestID: "appearance-mode-dark-check" },
            ]}
          />
        </Row>
      </Card>

      <TerminalFontSection registerSave={props.registerSave} />

      <View style={{ marginTop: 14, flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={{ fontFamily: FONT_UI, fontSize: FS.xs, lineHeight: 16, color: C.textMuted }}>
          外观与终端字体设置保存在本地，应用重启后继续生效
        </Text>
      </View>
    </View>
  );
}
