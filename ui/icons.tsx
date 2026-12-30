// Application icon set. Every Lucide glyph is an unmodified icon
// (https://lucide.dev, ISC license) bundled with NSGo, while the FoxShell
// brand marks are the local SVG artwork in ui/assets; all are registered by
// name in main.go. This module only adapts the pack to the app's theme colour
// and layout box; no glyph paths are drawn here.

import { View } from "nsgo";
import type { ViewStyle } from "nsgo";
import { Icon as SvgIcon } from "nsgo/ui";
import { C } from "./theme";

/** Every Lucide icon registered for this app in main.go. */
export type IconName =
  | "activity"
  | "arrow-left"
  | "arrow-right"
  | "arrow-up"
  | "chart-no-axes-column-increasing"
  | "check"
  | "chevron-down"
  | "chevron-right"
  | "chevron-up"
  | "circle-alert"
  | "circle-x"
  | "clock"
  | "columns-2"
  | "copy"
  | "database"
  | "download"
  | "ellipsis"
  | "eye"
  | "eye-off"
  | "file"
  | "folder"
  | "fox-mark"
  | "git-commit-horizontal"
  | "info"
  | "key-round"
  | "link"
  | "lock-keyhole"
  | "maximize-2"
  | "message-square"
  | "minimize-2"
  | "minus"
  | "moon"
  | "panel-left-close"
  | "panel-left"
  | "panel-right-close"
  | "pencil"
  | "plus"
  | "refresh-cw"
  | "rotate-ccw"
  | "search"
  | "server"
  | "settings"
  | "shield-alert"
  | "shield-check"
  | "sliders-horizontal"
  | "sparkles"
  | "square"
  | "square-terminal"
  | "sun"
  | "terminal"
  | "trash"
  | "triangle-alert"
  | "upload"
  | "x";

export interface IconProps {
  name: IconName;
  size?: number;
  style?: ViewStyle;
  testID?: string;
  color?: string;
}

/**
 * An application icon in a fixed square box, painted in the requested ink
 * (the app's secondary ink by default). The glyph stays crisp at any size
 * because NSGo draws each registered SVG document as vectors.
 */
export function Icon(props: IconProps) {
  const size = () => props.size ?? 22;
  const tint = () => props.color ?? C.textSecondary;
  return (
    <View
      testID={props.testID}
      style={[
        {
          width: size(),
          height: size(),
          flexShrink: 0,
          alignItems: "center",
          justifyContent: "center",
        },
        props.style ?? {},
      ]}
    >
      <SvgIcon name={props.name} size={size()} color={tint()} />
    </View>
  );
}
