// Shared shadcn/ui-style primitives: compact 6px controls, flat inverse-ink
// primary actions, outlined secondary buttons, ghost icon buttons, bordered
// inputs with a neutral focus ring, pill switches and a muted segmented tabs
// track. Every component keeps its testID on the pressable node so the
// interface tests keep working across restyles.
import { computed, signal, Text, View } from "nsgo";
import { Input } from "nsgo/base";
import {
  C,
  EASE,
  FIELD_H,
  FS,
  FONT_MONO,
  FONT_UI,
  M,
  motion,
  R,
  shadowXs,
} from "./theme";
import { Icon, type IconName } from "./icons";

/** Entrance motion for dialogs and panels: fade in with a slight scale (and
 *  optional offset), reusing motion()/EASE. */
export function enterStyle(from?: { scale?: number; x?: number; y?: number }) {
  const fromScale = from?.scale ?? 1;
  const fromX = from?.x ?? 0;
  const fromY = from?.y ?? 0;
  const shown = signal(false);
  const settled = signal(false);
  // Keep the animation on requestAnimationFrame alone (no timer owned by a
  // render slice): after the entrance finishes the layer is dropped so
  // long-lived panels (AI side panel, terminal tabs) do not keep their
  // scrollable children under a transformed, transitioned layer.
  let frames = 0;
  let start = 0;
  const step = (ts?: number) => {
    frames += 1;
    const now = typeof ts === "number" ? ts : Date.now();
    if (start === 0) start = now;
    if (frames === 2) shown.set(true);
    if (now - start >= 260) {
      settled.set(true);
      return;
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  return (): any => {
    if (settled()) return {};
    const steps: any[] = [];
    if (fromX !== 0) steps.push({ translateX: shown() ? 0 : fromX });
    if (fromY !== 0) steps.push({ translateY: shown() ? 0 : fromY });
    if (fromScale !== 1) steps.push({ scale: shown() ? 1 : fromScale });
    return {
      opacity: shown() ? 1 : 0,
      transform: steps,
      transitionProperty: "opacity, transform",
      transitionDuration: motion(),
      transitionTimingFunction: EASE,
    };
  };
}

/** Shared input/body text: 13px on a 20px line. The palette is read inside a
 *  computed, so the style object is rebuilt whenever the appearance changes
 *  instead of freezing the palette it was created with. */
export const INPUT_TEXT = computed(() => ({
  flexGrow: 1,
  minWidth: 0,
  height: 20,
  paddingLeft: 0,
  paddingRight: 0,
  fontFamily: FONT_UI,
  fontSize: FS.md,
  lineHeight: 20,
  color: C.text,
  placeholderColor: C.textMuted,
  selectionColor: C.accent,
  caretColor: C.accent,
  backgroundColor: "transparent",
  borderWidth: 0,
  outlineWidth: 0,
}));

/** Keep focus treatment consistent for regular fields and the AI composer. */
export function fieldFocusStyle() {
  return {
    borderColor: C.ring,
    boxShadow: [{ x: 0, y: 0, blur: 0, spread: 3, color: C.ringSoft }],
  };
}

/** A 36px bordered field shell shared by single-line text inputs. */
export function FieldBox(props: {
  children?: any;
  width?: number;
  height?: number;
  grow?: boolean;
  style?: any;
  testID?: string;
  accessibilityLabel?: string;
  onPress?: () => void;
}) {
  const hover = signal(false);
  const height = () => Math.max(28, props.height ?? FIELD_H);
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      style={[
        {
          width: props.width,
          flexGrow: props.grow === false ? 0 : props.width !== undefined ? 0 : 1,
          minWidth: 0,
          height: height(),
          backgroundColor: hover() ? C.bgInputHover : C.bgInput,
          borderWidth: 1,
          borderColor: hover() ? C.borderStrong : C.border,
          borderRadius: R.md,
          boxShadow: [],
          flexDirection: "row",
          alignItems: "center",
          paddingLeft: 12,
          paddingRight: 12,
          transitionProperty: "background-color, border-color, box-shadow",
          transitionDuration: motion(),
          transitionTimingFunction: EASE,
        },
        props.style ?? {},
      ]}
      focusWithinStyle={{
        ...fieldFocusStyle(),
        backgroundColor: C.bgInput,
      }}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
    >
      {props.children}
    </View>
  );
}

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "soft";

export function UiButton(props: {
  testID?: string;
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  variant?: ButtonVariant;
  size?: "xs" | "compact" | "sm" | "md" | "lg";
  disabled?: boolean;
  active?: () => boolean;
  icon?: IconName;
  style?: any;
}) {
  const hover = signal(false);
  const variant = () => props.variant ?? "secondary";
  const enabled = () => !props.disabled;
  const size = () => props.size ?? "md";
  const height = () => (size() === "lg" ? 40 : size() === "md" ? FIELD_H : size() === "sm" ? 32 : size() === "compact" ? M.toolbarControlH : 24);
  const px = () => (size() === "lg" ? 18 : size() === "md" ? 14 : size() === "sm" ? 12 : size() === "compact" ? 10 : 8);
  const radius = () => (size() === "xs" ? R.sm : R.control);
  const fontSize = () => (size() === "lg" ? 14 : size() === "md" ? 13 : 12);
  const iconSize = () => (size() === "lg" ? 16 : size() === "md" || size() === "compact" ? 14 : 13);
  const active = () => props.active?.() ?? false;
  const hot = () => hover() && enabled();
  const bg = () => {
    const v = variant();
    if (v === "primary") return hot() ? C.primaryHover : C.primaryBg;
    if (v === "danger") return hot() ? C.dangerSolidHover : C.dangerSolid;
    if (v === "ghost") return active() ? C.bgSelected : hot() ? C.bgHover : "transparent";
    if (v === "soft") return hot() ? C.bgActive : C.bgSunken;
    return hot() ? C.secondaryHover : C.secondaryBg;
  };
  const edge = () => {
    const v = variant();
    if (v === "secondary") return hot() ? C.borderStrong : C.border;
    return "transparent";
  };
  const color = () => {
    const v = variant();
    if (v === "primary") return C.primaryText;
    if (v === "danger") return C.dangerText;
    if (v === "ghost") return hot() || active() ? C.text : C.textSecondary;
    return C.text;
  };
  const elevation = () => {
    if (!enabled() || variant() === "ghost" || variant() === "soft") return [];
    return shadowXs();
  };
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onPress={() => {
        if (enabled()) props.onPress();
      }}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={[
        {
          height: height(),
          paddingLeft: px(),
          paddingRight: px(),
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          backgroundColor: bg(),
          borderRadius: radius(),
          borderWidth: 1,
          borderColor: edge(),
          opacity: enabled() ? 1 : 0.4,
          boxShadow: elevation(),
          cursor: enabled() ? "pointer" : "default",
          transitionProperty: "background-color, border-color, box-shadow, opacity",
          transitionDuration: motion(),
          transitionTimingFunction: EASE,
          flexShrink: 0,
        },
        props.style ?? {},
      ]}
    >
      {props.icon ? (
        <View style={{ width: iconSize(), height: iconSize() }}>
          <Icon name={props.icon} size={iconSize()} color={color()} />
        </View>
      ) : null}
      <Text
        style={{
          fontFamily: FONT_UI,
          fontSize: fontSize(),
          fontWeight: 500,
          lineHeight: fontSize() + 6,
          color: color(),
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

export function UiIconButton(props: {
  testID?: string;
  label: string;
  icon: IconName;
  onPress: () => void;
  size?: number;
  iconSize?: number;
  radius?: number;
  tone?: "default" | "danger" | "accent";
  active?: () => boolean;
  style?: any;
}) {
  const hover = signal(false);
  const box = () => props.size ?? 24;
  const isActive = () => (props.active ? props.active() : false);
  const bg = () => {
    if (props.tone === "danger" && hover()) return C.dangerSoft;
    if (isActive()) return C.bgSelected;
    return hover() ? C.bgHover : "transparent";
  };
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.label}
      onPress={props.onPress}
      onMouseEnter={() => hover.set(true)}
      onMouseLeave={() => hover.set(false)}
      style={[
        {
          width: box(),
          height: box(),
          borderRadius: props.radius ?? R.md,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: bg(),
          cursor: "pointer",
          transitionProperty: "background-color",
          transitionDuration: motion(),
          transitionTimingFunction: EASE,
          flexShrink: 0,
        },
        props.style ?? {},
      ]}
    >
      <Icon
        name={props.icon}
        size={props.iconSize ?? (box() >= 28 ? 16 : 14)}
        color={
          props.tone === "danger" && hover()
            ? C.danger
            : props.tone === "accent" && isActive()
              ? C.accent
              : hover() || isActive()
                ? C.text
                : C.textSecondary
        }
      />
    </View>
  );
}

/** A small flat status dot (no glow; colour communicates state on its own). */
export function Dot(props: { testID?: string; color: string; size?: number; glow?: boolean; glowColor?: string; ring?: boolean; style?: any }) {
  const s = () => props.size ?? 6;
  return (
    <View
      testID={props.testID}
      style={[
        {
          width: s(),
          height: s(),
          borderRadius: s() / 2,
          backgroundColor: props.color,
          flexShrink: 0,
        },
        props.style ?? {},
      ]}
    />
  );
}

/** shadcn Switch: 36×20 primary track with a 16px thumb, `compact` uses 28×16
 *  for dense toolbars. Off is muted; on is the inverse ink with a dark thumb
 *  in dark mode and a white thumb in light mode. */
export function Switch(props: { testID?: string; on: () => boolean; onToggle: () => void; warn?: boolean; label?: string; compact?: boolean }) {
  const on = () => props.on();
  const track = () => {
    if (on()) return props.warn ? C.warn : C.primaryBg;
    return C.switchOff;
  };
  const w = () => (props.compact ? 28 : 36);
  const h = () => (props.compact ? 16 : 20);
  const pad = () => 2;
  const knob = () => h() - pad() * 2;
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.label ?? "开关"}
      onPress={props.onToggle}
      style={{
        width: w(),
        height: h(),
        borderRadius: h() / 2,
        paddingLeft: pad(),
        paddingRight: pad(),
        backgroundColor: track(),
        borderWidth: 0,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: on() ? "flex-end" : "flex-start",
        cursor: "pointer",
        transitionProperty: "background-color, border-color",
        transitionDuration: motion(),
        transitionTimingFunction: EASE,
        flexShrink: 0,
      }}
    >
      <View
        style={{
          width: knob(),
          height: knob(),
          borderRadius: knob() / 2,
          backgroundColor: on() ? C.switchKnobOn : C.switchKnob,
          boxShadow: [
            {
              x: 0,
              y: 1,
              blur: 2,
              spread: 0,
              color: "rgba(0,0,0,0.28)",
            },
          ],
        }}
      />
    </View>
  );
}

/** shadcn Tabs-style segmented control: muted 36px track, 3px inset and a
 *  crisp surface-coloured active tab. */
export function Segmented(props: {
  testID?: string;
  items: Array<{ value: string; label: string; testID?: string; checkTestID?: string }>;
  value: () => string;
  onChange: (value: string) => void;
  fill?: boolean;
  style?: any;
}) {
  return (
    <View
      testID={props.testID}
      style={[
        {
          height: 36,
          padding: 3,
          flexDirection: "row",
          alignItems: "center",
          borderRadius: R.lg,
          backgroundColor: C.bgSelected,
          borderWidth: 0,
          flexShrink: 0,
        },
        props.fill ? { flexGrow: 1, flexBasis: 0 } : {},
        props.style ?? {},
      ]}
    >
      {props.items.map((item) => {
        const chosen = () => props.value() === item.value;
        return (
          <View
            testID={item.testID}
            accessibilityLabel={item.label}
            onPress={() => props.onChange(item.value)}
            style={{
              height: 28,
              paddingLeft: props.fill ? 0 : 12,
              paddingRight: props.fill ? 0 : 12,
              flexGrow: props.fill ? 1 : 0,
              flexBasis: props.fill ? 0 : undefined,
              borderRadius: R.md,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: chosen() ? C.segmentThumb : "transparent",
              borderWidth: 0,
              boxShadow: chosen() ? shadowXs() : [],
              cursor: "pointer",
              transitionProperty: "background-color, border-color, box-shadow",
              transitionDuration: motion(),
              transitionTimingFunction: EASE,
            }}
          >
            {chosen() && item.checkTestID ? (
              <View testID={item.checkTestID} style={{ width: 1, height: 1, opacity: 0.01 }} />
            ) : null}
            <Text
              style={{
                fontFamily: FONT_UI,
                fontSize: 12,
                lineHeight: 16,
                fontWeight: chosen() ? 600 : 500,
                color: chosen() ? C.text : C.textMuted,
              }}
            >
              {item.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** shadcn Badge: 22px rounded-md label with a restrained border. The accent
 *  tone uses the inverse primary fill; semantic tones keep a quiet wash. */
export function Badge(props: { label: string; tone?: "neutral" | "accent" | "info" | "success" | "warning" | "danger"; testID?: string }) {
  const tone = () => {
    switch (props.tone) {
      case "accent":
        return { ink: C.primaryText, wash: C.primaryBg, edge: C.primaryBg };
      case "info":
        return { ink: C.info, wash: C.infoSoft, edge: C.infoLine };
      case "success":
        return { ink: C.ok, wash: C.okSoft, edge: C.okLine };
      case "warning":
        return { ink: C.warn, wash: C.warnSoft, edge: C.warnLine };
      case "danger":
        return { ink: C.danger, wash: C.dangerSoft, edge: C.dangerLine };
      default:
        return { ink: C.textSecondary, wash: C.secondaryBg, edge: C.border };
    }
  };
  return (
    <View
      testID={props.testID}
      style={{
        height: 22,
        paddingLeft: 8,
        paddingRight: 8,
        borderRadius: R.md,
        backgroundColor: tone().wash,
        borderWidth: 1,
        borderColor: tone().edge,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 14, fontWeight: 500, letterSpacing: 0.05, color: tone().ink }}>{props.label}</Text>
    </View>
  );
}

/** A labelled field shell: 13px label and one 36px FieldBox with a uniform
 *  8px gap, used wherever a dialog or settings form needs an input/select. */
export function DialogField(props: {
  label: string;
  children?: any;
  width?: number;
  hint?: string;
  style?: any;
  fieldStyle?: any;
}) {
  return (
    <FormField label={props.label} width={props.width} hint={props.hint} style={props.style}>
      <FieldBox height={FIELD_H} style={props.fieldStyle}>
        {props.children}
      </FieldBox>
    </FormField>
  );
}

/** A labelled form row: caption, control, optional hint. Shared by every
 *  dialog and settings form so field rhythm stays identical across panels. */
export function FormField(props: { label: string; children?: any; hint?: string; width?: number; style?: any }) {
  return (
    <View
      style={[
        {
          width: props.width,
          flexGrow: props.width !== undefined ? 0 : 1,
          minWidth: 0,
          flexDirection: "column",
          gap: 7,
        },
        props.style ?? {},
      ]}
    >
      <Text style={{ fontFamily: FONT_UI, fontSize: 13, fontWeight: 500, lineHeight: 18, color: C.text }}>
        {props.label}
      </Text>
      {props.children}
      {props.hint ? (
        <Text style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.textMuted }}>{props.hint}</Text>
      ) : null}
    </View>
  );
}

/** A quiet rounded tile for a leading glyph (panel empty states, headers). */
export function IconTile(props: {
  icon: IconName;
  size?: number;
  iconSize?: number;
  tone?: "neutral" | "accent" | "warn" | "danger";
  style?: any;
}) {
  const box = () => props.size ?? 32;
  const bg = () =>
    props.tone === "warn" ? C.warnSoft : props.tone === "danger" ? C.dangerSoft : C.bgSunken;
  const ink = () =>
    props.tone === "accent"
      ? C.text
      : props.tone === "warn"
        ? C.warn
        : props.tone === "danger"
          ? C.danger
          : C.textSecondary;
  const edge = () =>
    props.tone === "warn" ? C.warnLine : props.tone === "danger" ? C.dangerLine : C.border;
  return (
    <View
      style={[
        {
          width: box(),
          height: box(),
          borderRadius: box() >= 44 ? R.xl : box() >= 32 ? R.lg : R.md,
          backgroundColor: bg(),
          borderWidth: 1,
          borderColor: edge(),
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        },
        props.style ?? {},
      ]}
    >
      <Icon name={props.icon} size={props.iconSize ?? Math.round(box() * 0.5)} color={ink()} />
    </View>
  );
}

/**
 * The FoxShell product mark: a compact inverse-ink tile with the terminal
 * glyph. Shared by the title bar, the empty workspace and About so the brand
 * reads as one object everywhere.
 */
export function BrandMark(props: { size?: number; style?: any }) {
  const box = () => props.size ?? 28;
  const glyph = () => Math.round(box() * 0.54);
  return (
    <View
      style={[
        {
          width: box(),
          height: box(),
          borderRadius: Math.max(6, Math.round(box() * 0.27)),
          backgroundColor: C.brandTop,
          borderWidth: 0,
          boxShadow: shadowXs(),
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        },
        props.style ?? {},
      ]}
    >
      <Icon name="square-terminal" size={glyph()} color={C.brandInk} />
    </View>
  );
}

/** The aligned toolbar strip across the sidebar, terminal and AI panel. */
export function WorkspaceBar(props: { testID?: string; children?: any; style?: any }) {
  return (
    <View testID={props.testID} style={[{
      height: M.tabH,
      flexShrink: 0,
      minWidth: 0,
      flexDirection: "row",
      alignItems: "center",
      backgroundColor: C.bgTitlebar,
      borderBottomWidth: 1,
      borderBottomColor: C.border,
    }, props.style ?? {}]}>
      {props.children}
    </View>
  );
}

/** Text hierarchy shared by the two panel headers on either side of the tabs. */
export function WorkspaceTitle(props: { label: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 0 }}>
      <Text style={{ fontFamily: FONT_UI, fontSize: FS.md, fontWeight: 600, lineHeight: 18, color: C.text }}>
        {props.label}
      </Text>
    </View>
  );
}

/** Shared empty-state hierarchy; the workspace may opt into the larger title. */
export function EmptyHeading(props: { icon: IconName; title: string; description: string; descriptionTestID?: string; size?: "sm" | "lg" }) {
  const size = () => props.size;
  return (
    <View style={{ alignItems: "center", flexDirection: "column", width: "100%" }}>
      <IconTile icon={props.icon} size={size() === "sm" ? 36 : 48} iconSize={size() === "sm" ? 16 : 22} tone="accent" />
      <Text style={{
        marginTop: size() === "sm" ? 12 : 16,
        fontFamily: FONT_UI,
        fontSize: size() === "sm" ? FS.md : size() === "lg" ? FS.title : FS.xl,
        fontWeight: 600,
        lineHeight: size() === "sm" ? 18 : size() === "lg" ? 28 : 22,
        color: C.text,
        textAlign: "center",
      }}>{props.title}</Text>
      <Text testID={props.descriptionTestID} style={{
        marginTop: size() === "sm" ? 4 : 6,
        maxWidth: size() === "sm" ? 190 : size() === "lg" ? 420 : 306,
        fontFamily: FONT_UI,
        fontSize: size() === "sm" ? FS.sm : FS.md,
        lineHeight: size() === "sm" ? 19 : 21,
        color: C.textMuted,
        textAlign: "center",
      }}>{props.description}</Text>
    </View>
  );
}

/** The footer strip shared by the terminal workspace and the AI panel. */
export function StatusBar(props: { testID?: string; children?: any; style?: any }) {
  return (
    <View
      testID={props.testID}
      style={[
        {
          height: M.statusH,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingLeft: 14,
          paddingRight: 14,
          backgroundColor: C.bgFoot,
          borderTopWidth: 1,
          borderTopColor: C.borderSoft,
          overflow: "hidden",
        },
        props.style ?? {},
      ]}
    >
      {props.children}
    </View>
  );
}

/** One segment inside a StatusBar; `divider` draws the hairline between segments. */
export function StatusField(props: { testID?: string; divider?: boolean; style?: any; children?: any; onPress?: () => void; accessibilityLabel?: string }) {
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          flexShrink: 0,
          minWidth: 0,
          paddingLeft: props.divider ? 12 : 0,
          borderLeftWidth: props.divider ? 1 : 0,
          borderLeftColor: C.borderSoft,
        },
        props.style ?? {},
      ]}
    >
      {props.children}
    </View>
  );
}

/** 11px status-line text: monospace for values, strong for the leading label. */
export function StatusText(props: {
  testID?: string;
  text: string;
  mono?: boolean;
  strong?: boolean;
  color?: string;
  style?: any;
}) {
  return (
    <Text
      testID={props.testID}
      style={[
        {
          numberOfLines: 1,
          textOverflow: "ellipsis",
          flexShrink: 1,
          minWidth: 0,
          fontFamily: props.mono ? FONT_MONO : FONT_UI,
          fontSize: 12,
          lineHeight: 16,
          fontWeight: props.strong ? 600 : 400,
          fontVariant: ["tabular-nums"],
          color: props.color ?? (props.strong ? C.text : C.textSecondary),
        },
        props.style ?? {},
      ]}
    >
      {props.text}
    </Text>
  );
}

/** A compact muted section caption used above groups and settings cards. */
export function SectionLabel(props: { label: string; style?: any }) {
  return (
    <Text
      style={[
        {
          fontFamily: FONT_UI,
          fontSize: 12,
          fontWeight: 600,
          lineHeight: 16,
          letterSpacing: 0.25,
          color: C.textMuted,
        },
        props.style ?? {},
      ]}
    >
      {props.label}
    </Text>
  );
}

/** Shared rhythm for section captions in settings pages. */
export const SECTION_CAPTION = { marginTop: 24, marginBottom: 10, fontSize: 12, letterSpacing: 0.25 };

/** Shared settings page header: 24px title plus a quiet muted subtitle. */
export function PageHeader(props: { title: string; subtitle?: string; style?: any }) {
  return (
    <View style={[{ flexDirection: "column", marginBottom: 16 }, props.style ?? {}]}>
      <Text
        style={{
          fontFamily: FONT_UI,
          fontSize: 24,
          fontWeight: 600,
          lineHeight: 30,
          letterSpacing: -0.35,
          color: C.text,
        }}
      >
        {props.title}
      </Text>
      {props.subtitle ? (
        <Text style={{ marginTop: 5, fontFamily: FONT_UI, fontSize: FS.md, lineHeight: 20, color: C.textMuted }}>
          {props.subtitle}
        </Text>
      ) : null}
    </View>
  );
}

/** Shared 32px password/masked field with a trailing visibility toggle. */
export function PasswordField(props: {
  testID?: string;
  inputTestID?: string;
  toggleTestID?: string;
  label?: string;
  value: string;
  placeholder?: string;
  visible: () => boolean;
  onToggle: () => void;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  autoFocus?: boolean;
  style?: any;
}) {
  return (
    <FieldBox testID={props.testID} style={props.style}>
      <Input
        testID={props.inputTestID}
        accessibilityLabel={props.label}
        autoFocus={props.autoFocus}
        masked={!props.visible()}
        value={props.value}
        placeholder={props.placeholder ?? "请输入…"}
        onChange={(e) => props.onChange(e.value)}
        onSubmit={props.onSubmit}
        style={INPUT_TEXT()}
      />
      <UiIconButton
        testID={props.toggleTestID}
        label={props.visible() ? "隐藏密码" : "显示密码"}
        icon={props.visible() ? "eye-off" : "eye"}
        size={24}
        iconSize={14}
        radius={R.sm}
        onPress={props.onToggle}
      />
    </FieldBox>
  );
}
