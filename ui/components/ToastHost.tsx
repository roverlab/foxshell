// The app-wide toast host: one quiet pill floating at the top center.
// New messages remount the pill so each one fades and slides in, reusing the
// same motion()/EASE tokens as the rest of the interface; the store removes it
// automatically after TOAST_DURATION.
import { Text, View } from "nsgo";
import { C, FONT_UI, R, shadowMenu } from "../theme";
import { Icon, type IconName } from "../icons";
import { enterStyle } from "../ui";
import { toast, type ToastItem } from "../toast";

const TONE_ICON: Record<ToastItem["tone"], IconName> = {
  success: "check",
  error: "triangle-alert",
  info: "info",
};

function toneInk(tone: ToastItem["tone"]): string {
  if (tone === "success") return C.ok;
  if (tone === "error") return C.danger;
  return C.info;
}

/** The badge behind the glyph carries the tone too, so a toast reads at a
 *  glance without relying on the icon shape alone. */
function toneWash(tone: ToastItem["tone"]): string {
  if (tone === "success") return C.okSoft;
  if (tone === "error") return C.dangerSoft;
  return C.infoSoft;
}

function ToastView(props: { item: () => ToastItem }) {
  // Drop in from slightly above, matching the top-center resting position.
  const enter = enterStyle({ scale: 0.98, y: -8 });
  return (
    <View
      testID="toast"
      role="alert"
      accessibilityLiveRegion="polite"
      style={[
        {
          maxWidth: 360,
          minHeight: 38,
          paddingLeft: 11,
          paddingRight: 14,
          paddingTop: 8,
          paddingBottom: 8,
          borderRadius: R.xl,
          backgroundColor: C.bgOverlay,
          borderWidth: 1,
          borderColor: C.border,
          boxShadow: shadowMenu(),
          flexDirection: "row",
          alignItems: "center",
          gap: 9,
        },
        enter(),
      ]}
    >
      <View
        style={{
          width: 20,
          height: 20,
          borderRadius: R.pill,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: toneWash(props.item().tone),
          flexShrink: 0,
        }}
      >
        <Icon name={TONE_ICON[props.item().tone]} size={12} color={toneInk(props.item().tone)} />
      </View>
      <Text
        testID="toast-text"
        style={{
          numberOfLines: 2,
          textOverflow: "ellipsis",
          flexShrink: 1,
          minWidth: 0,
          fontFamily: FONT_UI,
          fontSize: 12,
          fontWeight: 500,
          lineHeight: 18,
          color: C.text,
        }}
      >
        {props.item().message}
      </Text>
    </View>
  );
}

export function ToastHost() {
  const cur = () => toast.current();
  return (
    <View
      style={{
        position: "absolute",
        top: 16,
        left: 0,
        right: 0,
        zIndex: 900,
        alignItems: "center",
        pointerEvents: "none",
      }}
    >
      <Each of={cur() ? [cur()!] : []} key={(item) => String(item.id)}>
        {(item) => <ToastView item={item} />}
      </Each>
    </View>
  );
}
