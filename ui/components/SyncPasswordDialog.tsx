// 顶栏「立即同步」的密码确认弹窗：只在本地没有已保存同步密码时出现，
// 不展示云端目标信息。真正的上传/下载与错误处理在 App 中执行，本弹窗只收集密码。
import { signal, Text, View } from "nsgo";
import { C, FONT_UI } from "../theme";
import { FormField, PasswordField, Switch, UiButton } from "../ui";
import { DialogHeader, ModalFooter, ModalShell } from "./Dialog";

export function SyncPasswordDialog(props: {
  onSubmit: (password: string, remember: boolean) => void;
  onCancel: () => void;
}) {
  const password = signal("");
  const error = signal("");
  const show = signal(false);
  const remember = signal(true);
  const submit = () => {
    if (password() === "") {
      error.set("请输入同步密码。");
      return;
    }
    props.onSubmit(password(), remember());
  };
  return (
    <ModalShell
      testID="sync-quick-dialog"
      width={420}
      zIndex={460}
      onEscape={props.onCancel}
      onSubmit={submit}
    >
      <DialogHeader
        icon="refresh-cw"
        title="立即同步"
        subtitle="输入同步密码，先合并云端更改，再上传本地配置"
        onClose={props.onCancel}
        closeTestID="sync-quick-close"
      />
      <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 14, paddingBottom: 16, flexDirection: "column" }}>
        <FormField label="同步密码" hint="密码仅在本机用于加解密，不会上传到云端；勾选下方选项且同步成功后才会保存到本机。">
          <PasswordField
            inputTestID="sync-quick-password"
            toggleTestID="sync-quick-eye"
            label="同步密码"
            value={password()}
            placeholder="输入同步密码"
            visible={show}
            onToggle={() => show.set(!show())}
            autoFocus={true}
            onChange={(v) => {
              password.set(v);
              if (error() !== "") error.set("");
            }}
            onSubmit={submit}
          />
        </FormField>
        <View
          style={{
            marginTop: 10,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingLeft: 2,
            paddingRight: 2,
          }}
        >
          <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column", gap: 1 }}>
            <Text style={{ fontFamily: FONT_UI, fontSize: 12, fontWeight: 500, lineHeight: 17, color: C.textSecondary }}>
              保存同步密码到本机
            </Text>
            <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
              同步成功后加密保存在本机；以后顶栏立即同步不再弹窗，可在 设置 → 同步 中清空取消保存。
            </Text>
          </View>
          <Switch
            testID="sync-quick-remember"
            compact={true}
            label="保存同步密码到本机"
            on={remember}
            onToggle={() => remember.set(!remember())}
          />
        </View>
        {error() !== "" ? (
          <Text testID="sync-quick-error" style={{ marginTop: 7, fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.danger }}>
            {error()}
          </Text>
        ) : null}
      </View>
      <ModalFooter
        hint={
            <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
              失败会显示具体原因，顶栏状态将显示「同步失败」。
          </Text>
        }
      >
        <UiButton testID="sync-quick-cancel" label="取消" variant="secondary" onPress={props.onCancel} />
        <UiButton testID="sync-quick-ok" label="开始同步" variant="primary" icon="refresh-cw" onPress={submit} />
      </ModalFooter>
    </ModalShell>
  );
}
