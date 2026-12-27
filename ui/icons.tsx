// Application icon set. Every glyph is an unmodified Lucide icon
// (https://lucide.dev, ISC license) bundled with NSGo and registered by name
// in main.go. This module only adapts the official pack to the app's theme
// colour and layout box; no glyph paths are drawn here.

import { View } from "nsgo";
import type { ViewStyle } from "nsgo";
import { Icon as SvgIcon } from "nsgo/ui";
import { C } from "./theme";

/** Every Lucide icon registered for this app in main.go. */
export type IconName =
  | "activity"
  | "arrow-up"
  | "chart-no-axes-column-increasing"
  | "check"
  | "chevron-down"
  | "chevron-right"
  | "chevron-up"
  | "circle-x"
  | "clock"
  | "copy"
  | "database"
  | "download"
  | "ellipsis"
  | "eye"
  | "eye-off"
  | "file"
  | "folder"
  | "git-commit-horizontal"
  | "info"
  | "key-round"
  | "link"
  | "lock-keyhole"
  | "message-square"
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
 * A Lucide icon in a fixed square box, painted in the app's secondary ink by
 * default. The glyph stays crisp at any size because NSGo draws Lucide's SVG
 * document as vectors.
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
