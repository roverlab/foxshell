// 密钥管理 · 添加/编辑弹窗：独立表单页。新增或修改一个 SSH 私钥，保存前由
// Go 端 validateKeyData 实时解析校验并生成指纹；取消后返回密钥列表。
import { signal, Text, View } from "nsgo";
import { Input } from "nsgo/base";
import { localPickTextFile, localReadTextFile, newUUID, validateKeyData, type KeyCheckResult } from "xshell";
import { C, FIELD_H, FS, FONT_MONO, FONT_UI, R } from "../theme";
import { DialogField, FieldBox, FormField, INPUT_TEXT, PasswordField, UiButton } from "../ui";
import { DialogHeader, ModalFooter, ModalShell } from "./Dialog";
import { MANAGER_DIALOG_WIDTH } from "./ManagerDialog";
import type { SSHKey } from "../data";

function fileName(path: string): string {
  const parts = path.trim().split(/[\\/]/);
  return parts.length > 0 ? parts[parts.length - 1] : "";
}

export function KeyEditorDialog(props: {
  mode: "add" | "edit";
  initial?: SSHKey;
  keys: () => SSHKey[];
  onCancel: () => void;
  onSave: (key: SSHKey) => void;
}) {
  const initial = props.initial;
  const name = signal(initial?.name ?? "");
  const keyContent = signal(initial?.privateKey ?? "");
  const filePath = signal("");
  const passphrase = signal(initial?.passphrase ?? "");
  const showPass = signal(false);
  const error = signal("");
  const saving = signal(false);
  const reading = signal(false);
  const isEdit = () => props.mode === "edit";

  const readKeyFile = () => {
    if (reading()) return;
    reading.set(true);
    error.set("");
    let picked = "";
    void Promise.resolve(localPickTextFile())
      .then((path) => {
        if (!reading()) return "";
        if (!path || path.trim() === "") {
          // User cancelled the system dialog; leave the form unchanged.
          reading.set(false);
          return "";
        }
        picked = path.trim();
        filePath.set(picked);
        if (name().trim() === "") name.set(fileName(picked));
        return Promise.resolve(localReadTextFile(picked));
      })
      .then((content) => {
        if (!reading()) return;
        if (content !== undefined && content !== "") {
          keyContent.set(content);
          error.set("");
        }
        reading.set(false);
      })
      .catch((e) => {
        if (reading()) {
          reading.set(false);
          error.set(String(e instanceof Error ? e.message : e));
        }
      });
  };

  const save = () => {
    if (saving() || reading()) return;
    if (keyContent().trim() === "") {
      error.set("请粘贴私钥内容，或点「选择文件」读入私钥文件。");
      return;
    }
    saving.set(true);
    error.set("");
    void Promise.resolve(validateKeyData(keyContent(), passphrase()))
      .then((res: KeyCheckResult) => {
        if (!saving()) return;
        if (!res.ok) {
          saving.set(false);
          error.set(res.error || "私钥校验失败。");
          return;
        }
        const label =
          name().trim() ||
          (filePath().trim() !== "" ? fileName(filePath()) : "") ||
          initial?.name ||
          "密钥";
        const id = isEdit() && initial ? initial.id : newUUID();
        saving.set(false);
        props.onSave({
          id,
          name: label,
          privateKey: keyContent(),
          passphrase: passphrase(),
          fingerprint: res.fingerprint ?? "",
        });
      })
      .catch((e) => {
        if (saving()) {
          saving.set(false);
          error.set(String(e));
        }
      });
  };

  return (
    <ModalShell
      testID="key-editor-dialog"
      width={MANAGER_DIALOG_WIDTH}
      zIndex={520}
      onEscape={props.onCancel}
      onSubmit={save}
    >
      <DialogHeader
        testID="key-editor-title"
        title={isEdit() ? "编辑密钥" : "添加密钥"}
        subtitle={
          isEdit()
            ? `修改「${initial?.name || "未命名密钥"}」的名称、私钥内容或口令`
            : "读入或粘贴一个 SSH 私钥，校验通过后加密保存到本机"
        }
        onClose={props.onCancel}
        closeTestID="key-editor-close"
      />
      <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 14, paddingBottom: 16, flexDirection: "column", gap: 12 }}>
        <DialogField label="密钥名称">
            <Input
              testID="key-name-input"
              autoFocus={true}
              value={name()}
              placeholder="例如：prod-web-key"
              onChange={(e) => {
                name.set(e.value);
                if (error() !== "") error.set("");
              }}
              onSubmit={save}
              style={INPUT_TEXT()}
            />
        </DialogField>

        <FormField label="私钥文件">
          <FieldBox height={FIELD_H} style={{ paddingLeft: 6, paddingRight: 10 }}>
            <UiButton
              testID="key-pick-file"
              label={reading() ? "读取中…" : "选择文件"}
              size="sm"
              variant="secondary"
              onPress={readKeyFile}
            />
            <Text
              testID="key-file-path"
              style={{
                marginLeft: 8,
                numberOfLines: 1,
                textOverflow: "ellipsis",
                flexGrow: 1,
                minWidth: 0,
                fontFamily: FONT_MONO,
                fontSize: FS.xs,
                lineHeight: 15,
                color: filePath() !== "" ? C.textSecondary : C.textMuted,
              }}
            >
              {filePath() !== "" ? filePath() : "可选：从系统文件框读入，或直接在下方粘贴"}
            </Text>
          </FieldBox>
        </FormField>

        <FormField
          label="私钥内容（OpenSSH / PEM 格式）"
          hint="私钥仅保存在本机的加密数据文件中，不依赖原文件位置；修改后保存前会重新校验。"
        >
          <FieldBox height={122} style={{ paddingLeft: 10, paddingRight: 10, paddingTop: 7, paddingBottom: 7, alignItems: "flex-start" }}>
            <Input
              testID="key-content-input"
              multiline={true}
              value={keyContent()}
              placeholder={"-----BEGIN OPENSSH PRIVATE KEY-----\n…"}
              onChange={(e) => {
                keyContent.set(e.value);
                if (error() !== "") error.set("");
              }}
              style={{
                ...INPUT_TEXT(),
                height: 106,
                fontFamily: FONT_MONO,
                fontSize: 11,
                lineHeight: 16,
                letterSpacing: -0.1,
              }}
            />
          </FieldBox>
        </FormField>

        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
          <FormField label="密钥口令（加密私钥时填写）" style={{ flexGrow: 1 }}>
            <PasswordField
              inputTestID="key-passphrase-input"
              toggleTestID="key-pass-eye"
              label="密钥口令"
              value={passphrase()}
              placeholder="私钥未加密时留空"
              visible={showPass}
              onToggle={() => showPass.set(!showPass())}
              onChange={(v) => {
                passphrase.set(v);
                if (error() !== "") error.set("");
              }}
              onSubmit={save}
            />
          </FormField>
        </View>

        {isEdit() && initial?.fingerprint ? (
          <Text
            testID="key-fingerprint"
            style={{
              numberOfLines: 1,
              textOverflow: "ellipsis",
              fontFamily: FONT_MONO,
              fontSize: FS.xs,
              lineHeight: 15,
              color: C.textMuted,
            }}
          >
            {`当前指纹：${initial.fingerprint}`}
          </Text>
        ) : null}

        {error() !== "" ? (
          <View
            style={{
              paddingLeft: 10,
              paddingRight: 10,
              paddingTop: 8,
              paddingBottom: 8,
              borderRadius: R.md,
              backgroundColor: C.dangerSoft,
              borderWidth: 1,
              borderColor: C.dangerLine,
            }}
          >
            <Text testID="key-error" style={{ fontFamily: FONT_UI, fontSize: 12, lineHeight: 18, color: C.danger }}>
              {error()}
            </Text>
          </View>
        ) : null}
      </View>
      <ModalFooter
        hint={
          <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
            保存前会校验私钥格式；设置了口令的私钥需要填写正确口令。
          </Text>
        }
      >
        <UiButton testID="key-editor-cancel" label="取消" variant="secondary" onPress={props.onCancel} />
        <UiButton
          testID="key-save"
          label={saving() ? "校验中…" : isEdit() ? "保存修改" : "添加密钥"}
          variant="primary"
          disabled={saving() || reading()}
          onPress={save}
        />
      </ModalFooter>
    </ModalShell>
  );
}
