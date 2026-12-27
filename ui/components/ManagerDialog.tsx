// Shared building blocks for the key manager: one quiet hairline-divided list,
// understated text actions, and an icon-free empty state. List rows may keep
// one leading identity glyph; every other control is typographic.
import { Scroll, signal, Text, View } from "nsgo";
import { C, EASE, FS, FONT_UI, motion, R, scrollTheme } from "../theme";

/** Manager dialogs share one width so switching between them feels steady. */
export const MANAGER_DIALOG_WIDTH = 560;

export function ManagerListCaption(props: { label: string; count: string }) {
  return (
    <View
      style={{
        marginBottom: 10,
        paddingLeft: 4,
        paddingRight: 4,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
      }}
    >
      <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 17, color: C.textMuted }}>
        {props.label}
      </Text>
      <Text style={{ fontFamily: FONT_UI, fontSize: FS.xs, lineHeight: 16, color: C.textFaint }}>{props.count}</Text>
    </View>
  );
}

export function ManagerList(props: { testID: string; maxHeight?: number; children?: any }) {
  return (
    <Scroll
      testID={props.testID}
      scrollbar={scrollTheme()}
      style={{
        maxHeight: props.maxHeight ?? 340,
        backgroundColor: C.bgCard,
        borderWidth: 1,
        borderColor: C.border,
        borderRadius: R.xl,
        overflow: "hidden",
      }}
    >
      <View style={{ flexDirection: "column" }}>{props.children}</View>
    </Scroll>
  );
}

/** Shared empty state: generous whitespace and one quiet block of copy. */
export function ManagerEmptyState(props: { testID: string; title: string; desc: string }) {
  return (
    <View
      testID={props.testID}
      style={{
        flexGrow: 1,
        minHeight: 236,
        paddingLeft: 28,
        paddingRight: 28,
        paddingTop: 32,
        paddingBottom: 36,
        borderRadius: R.xl,
        backgroundColor: C.bgCard,
        borderWidth: 1,
        borderColor: C.border,
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 7,
      }}
    >
      <View style={{ width: 24, height: 1, marginBottom: 9, backgroundColor: C.borderStrong }} />
      <Text style={{ fontFamily: FONT_UI, fontSize: 15, fontWeight: 600, lineHeight: 22, color: C.text }}>
        {props.title}
      </Text>
      <Text
        style={{
          maxWidth: 330,
          fontFamily: FONT_UI,
          fontSize: FS.md,
          lineHeight: 20,
          color: C.textMuted,
          textAlign: "center",
        }}
      >
        {props.desc}
      </Text>
    </View>
  );
}

export function ManagerRow(props: { testID: string; last?: boolean; children?: any }) {
  const hover = signal(false);
  return (
    <View
      testID={props.testID}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        minHeight: 64,
        paddingLeft: 16,
        paddingRight: 12,
        paddingTop: 10,
        paddingBottom: 10,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        backgroundColor: hover() ? C.bgCardHover : "transparent",
        borderBottomWidth: props.last ? 0 : 1,
        borderBottomColor: C.borderSoft,
        transitionProperty: "background-color",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
      }}
    >
      {props.children}
    </View>
  );
}

/** A quiet trailing text action. Destructive ink is reserved for hover so a
 *  healthy list never looks like a wall of warnings. */
export function ManagerAction(props: {
  testID: string;
  text: string;
  label: string;
  onPress: () => void;
  danger?: boolean;
}) {
  const hover = signal(false);
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.label}
      onPress={props.onPress}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={{
        height: 28,
        paddingLeft: 8,
        paddingRight: 8,
        borderRadius: R.md,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hover() ? (props.danger ? C.dangerSoft : C.bgSelected) : "transparent",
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
          fontSize: 12,
          fontWeight: 500,
          lineHeight: 16,
          color: hover() ? (props.danger ? C.danger : C.text) : props.danger ? C.textMuted : C.textSecondary,
        }}
      >
        {props.text}
      </Text>
    </View>
  );
}
