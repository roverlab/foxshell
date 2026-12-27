// Shared settings groups. Each group is a shadcn-style bordered card with a
// hairline footer separator; rows share one rhythm across every settings page.
import { Text, View } from "nsgo";
import { C, FS, FONT_UI, R, shadowSm } from "../theme";

/** Shared rhythm for the page's section captions. */
export { SECTION_CAPTION, PageHeader } from "../ui";

export function Card(props: { children?: any }) {
  return (
    <View
      style={{
        flexDirection: "column",
        backgroundColor: C.bgCard,
        borderWidth: 1,
        borderColor: C.border,
        borderRadius: R.xl,
        boxShadow: shadowSm(),
        overflow: "hidden",
      }}
    >
      {props.children}
    </View>
  );
}

export function Row(props: {
  label: string;
  desc?: string;
  last?: boolean;
  testID?: string;
  alignTop?: boolean;
  compact?: boolean;
  descTestID?: string;
  children?: any;
}) {
  return (
    <View
      testID={props.testID}
      style={{
        minHeight: props.compact ? 46 : 66,
        paddingLeft: 20,
        paddingRight: 20,
        paddingTop: props.compact ? 10 : 16,
        paddingBottom: props.compact ? 10 : 16,
        flexDirection: "row",
        alignItems: props.alignTop ? "flex-start" : "center",
        borderBottomWidth: props.last ? 0 : 1,
        borderBottomColor: C.borderSoft,
      }}
    >
      <View
        style={{
          flexGrow: 1,
          minWidth: 0,
          flexDirection: "column",
          marginRight: 20,
          marginTop: props.alignTop ? 6 : 0,
        }}
      >
        <Text style={{ fontFamily: FONT_UI, fontSize: FS.lg, fontWeight: 600, lineHeight: 20, color: C.text }}>
          {props.label}
        </Text>
        {props.desc ? (
          <Text
            testID={props.descTestID}
            style={{
              marginTop: 4,
              fontFamily: FONT_UI,
              fontSize: FS.md,
              lineHeight: 19,
              color: C.textMuted,
            }}
          >
            {props.desc}
          </Text>
        ) : null}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}>{props.children}</View>
    </View>
  );
}
