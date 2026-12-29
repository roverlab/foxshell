// The About settings page: app identity, version and local data directory.
import { Text, View } from "nsgo";
import { openPath } from "nsgo/desktop";
import { checkForUpdate, status } from "nsgo/updater";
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

function formatCheckTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// NSGo owns the update check and its native prompts. This label only reflects
// the updater state it publishes, so it never claims a result the built-in
// updater did not report.
function updateStatusText(): string {
  try {
    const s = status();
    if (s.phase === "downloading") {
      return s.total > 0 ? `正在下载更新 ${Math.round(s.fraction * 100)}%` : "正在下载更新…";
    }
    if (s.phase === "installing") return "正在安装更新…";
    if (s.available) return `发现新版本 v${s.available}`;
    if (s.capability.managed === "development") return "开发版本不参与更新检查";
    if (s.capability.managed === "store") return "由应用商店提供更新";
    if (s.capability.managed === "channel") return "由当前发行渠道提供更新";
    if (s.capability.managed === "unavailable") return "当前版本未配置更新源";
    if (s.lastCheck) return `已是最新版本 · 上次检查 ${formatCheckTime(s.lastCheck)}`;
    return s.automaticChecks ? "自动检查已开启（每天一次）" : "尚未检查更新";
  } catch {
    return "暂时无法读取更新状态";
  }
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
        <Row label="更新" compact testID="about-update-row">
          <Text
            testID="about-update-status"
            style={{
              numberOfLines: 1,
              textOverflow: "ellipsis",
              fontFamily: FONT_UI,
              fontSize: FS.sm,
              lineHeight: 18,
              color: C.textMuted,
            }}
          >
            {updateStatusText()}
          </Text>
          <View style={{ marginLeft: 10 }}>
            <UiButton
              testID="about-check-update"
              label="检查更新"
              icon="refresh-cw"
              size="sm"
              variant="secondary"
              onPress={() => checkForUpdate()}
            />
          </View>
        </Row>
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
