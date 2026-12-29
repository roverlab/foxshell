// The About settings page: app identity, version and local data directory.
import { Text, View } from "nsgo";
import { openPath } from "nsgo/desktop";
import { appVersion, localDataDir } from "xshell";
import { C, FS, FONT_MONO, FONT_UI, R, shadowSm } from "../theme";
import { Icon } from "../icons";
import { BrandMark, SECTION_CAPTION, SectionLabel, UiButton } from "../ui";
import { toast } from "../toast";
import { Card, PageHeader, Row } from "./cards";

/** Reported by the Go backend (embedded backend/VERSION resource). */
export const APP_VERSION = appVersion();

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function openLocalDataDir() {
  try {
    void Promise.resolve(openPath(localDataDir())).catch((e) =>
      toast.show(`无法打开本地数据目录：${messageOf(e)}`, "error"),
    );
  } catch (e) {
    toast.show(`无法打开本地数据目录：${messageOf(e)}`, "error");
  }
}

function InfoRow(props: { label: string; value: string; mono?: boolean; last?: boolean }) {
  return (
    <Row label={props.label} last={props.last} compact>
      <Text
        style={{
          fontFamily: props.mono ? FONT_MONO : FONT_UI,
          fontSize: FS.sm,
          lineHeight: 18,
          color: C.text,
        }}
      >
        {props.value}
      </Text>
    </Row>
  );
}

export function AboutPage() {
  return (
    <View testID="about-page" style={{ paddingBottom: 28, flexDirection: "column" }}>
      <PageHeader title="关于" subtitle="原生 SSH 终端、SFTP 客户端与 AI 助手。" />

      <View
        style={[
          {
            paddingLeft: 20,
            paddingRight: 20,
            paddingTop: 20,
            paddingBottom: 20,
            flexDirection: "row",
            alignItems: "center",
            gap: 16,
            backgroundColor: C.bgCard,
            borderWidth: 1,
            borderColor: C.border,
            borderRadius: R.xl,
            boxShadow: shadowSm(),
          },
        ]}
      >
        <BrandMark size={54} testID="about-brand-mark" />
        <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column", gap: 3 }}>
          <Text
            testID="about-name"
            style={{ fontFamily: FONT_UI, fontSize: 20, fontWeight: 600, lineHeight: 28, letterSpacing: -0.2, color: C.text }}
          >
            FoxShell
          </Text>
          <Text testID="about-version" style={{ fontFamily: FONT_MONO, fontSize: 12, lineHeight: 18, color: C.textMuted }}>
            {`版本 ${APP_VERSION}`}
          </Text>
        </View>
      </View>

      <SectionLabel label="应用信息" style={SECTION_CAPTION} />
      <Card>
        <InfoRow label="应用名称" value="FoxShell" />
        <InfoRow label="版本" value={`v${APP_VERSION}`} mono />
        <Row label="本地数据目录" last compact testID="about-data-dir-row">
          <Text
            style={{
              fontFamily: FONT_MONO,
              fontSize: FS.sm,
              lineHeight: 18,
              color: C.text,
            }}
          >
            {"<配置目录>/foxshell"}
          </Text>
          <View style={{ marginLeft: 10 }}>
            <UiButton
              testID="about-open-data-dir"
              label="打开"
              icon="folder"
              size="sm"
              variant="secondary"
              onPress={openLocalDataDir}
            />
          </View>
        </Row>
      </Card>

      <View style={{ marginTop: 16, flexDirection: "row", alignItems: "center", gap: 6 }}>
        <View style={{ width: 12, height: 12 }}>
          <Icon name="info" size={12} color={C.textFaint} />
        </View>
        <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
          基于 NSGo 与 nsgo-tsx 构建
        </Text>
      </View>
    </View>
  );
}
