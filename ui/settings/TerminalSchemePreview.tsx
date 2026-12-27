// A small live terminal mock used by the scheme library preview and the editor
// dialog. It paints the scheme's actual background, foreground, cursor,
// selection and ANSI colours without touching a real SSH session.
import { Text, View } from "nsgo";
import { C, FONT_MONO, R } from "../theme";
import type { TerminalScheme } from "../terminal/appearance";

export function TerminalSchemePreview(props: { scheme: () => TerminalScheme; compact?: () => boolean; testID?: string }) {
  const s = () => props.scheme();
  const compact = () => (props.compact ? props.compact() : false);
  const color = (index: number) => () => s().palette[index] ?? s().foreground;
  return (
    <View
      testID={props.testID ?? "terminal-appearance-preview"}
      style={{
        backgroundColor: s().background,
        borderRadius: R.lg,
        borderWidth: 1,
        borderColor: C.borderStrong,
        paddingLeft: compact() ? 10 : 14,
        paddingRight: compact() ? 10 : 14,
        paddingTop: 10,
        paddingBottom: compact() ? 10 : 12,
        flexDirection: "column",
        gap: 4,
      }}
    >
      <View style={{ flexDirection: "row" }}>
        <Text style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 18, color: s().foreground }}>root@debian:~# </Text>
        <Text style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 18, fontWeight: 600, color: s().foreground }}>ls --color</Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: compact() ? 10 : 14 }}>
        <Text style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 18, fontWeight: 600, color: color(2)() }}>deploy.sh</Text>
        <Text style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 18, fontWeight: 600, color: color(4)() }}>open-ai-canvas</Text>
        <Text style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 18, fontWeight: 600, color: color(6)() }}>current</Text>
        <Text style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 18, fontWeight: 600, color: color(1)() }}>backup.sql.gz</Text>
        <Text style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 18, fontWeight: 600, color: color(3)() }}>notice.txt</Text>
        <Text style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 18, fontWeight: 600, color: color(5)() }}>image.iso</Text>
        <Text style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 18, color: s().foreground }}>README.md</Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Text style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 18, color: s().foreground }}>root@debian:~# </Text>
        <View style={{ width: 7, height: 15, marginLeft: 1, backgroundColor: s().cursor }} />
        <View style={{ width: 3 }} />
        <View style={{ width: 24, height: 15, backgroundColor: s().selection, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 15, color: s().selectionText }}>ls</Text>
        </View>
      </View>
    </View>
  );
}
