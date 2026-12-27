// Dialogs follow shadcn/ui's dialog language: a rounded popover surface over a
// deep scrim, hairline border, semibold title (with an optional muted icon
// tile), outlined fields, and a muted footer with secondary and primary actions.
// ModalShell / DialogHeader / ModalFooter are shared with the AI and SFTP
// dialogs so every floating panel speaks the same chrome.
import { Overlay, signal, Text, View } from "nsgo";
import { Input } from "nsgo/base";
import { Select } from "nsgo/ui";
import { C, FIELD_H, FONT_MONO, FONT_UI, R, shadowLg } from "../theme";
import { Icon, type IconName } from "../icons";
import { enterStyle, DialogField, FieldBox, FormField, INPUT_TEXT, IconTile, PasswordField, Segmented, UiButton, UiIconButton } from "../ui";
import { AUTH_KEY, AUTH_PASSWORD, normalizeAuthType, type Session, type SSHKey } from "../data";

export interface SessionSpec {
  name: string;
  host: string;
  port: number;
  protocol: string;
  group: string;
  username: string;
  password: string;
  authType: string;
  keyId: string;
}

export function ModalShell(props: {
  testID?: string;
  width: number;
  height?: number;
  zIndex?: number;
  /** Escape closes the dialog (handled while it is the topmost overlay). */
  onEscape?: () => void;
  /** Enter submits the dialog when the shell itself holds focus. */
  onSubmit?: () => void;
  /** Focus the dialog panel on open so Enter works without a text field. */
  autoFocusRoot?: boolean;
  /** Skip the fade/scale entrance (used for dialogs stacked over another one). */
  animate?: boolean;
  children?: any;
}) {
  const animate = props.animate !== false;
  const panelEnter = animate ? enterStyle({ scale: 0.96 }) : () => ({});
  const scrimEnter = animate ? enterStyle({}) : () => ({});
  return (
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: props.zIndex ?? 400 }}>
      <Overlay
        onCancel={props.onEscape}
        pointerEvents="none"
        style={{ position: "absolute", top: 0, left: 0, width: 0, height: 0 }}
      />
      {props.autoFocusRoot ? (
        <Input
          autoFocus={true}
          value=""
          onChange={() => {}}
          onSubmit={() => {
            if (props.onSubmit) props.onSubmit();
          }}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: 1,
            height: 1,
            opacity: 0,
            padding: 0,
          }}
        />
      ) : null}
      <View
        style={[
          {
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: C.scrim,
          },
          scrimEnter(),
        ]}
      />
      <View
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          alignItems: "center",
          justifyContent: "center",
          pointerEvents: "box-none",
          padding: 24,
        }}
      >
        <View
          testID={props.testID}
          style={[
            {
              width: props.width,
              height: props.height,
              maxWidth: "100%",
              maxHeight: "100%",
              backgroundColor: C.bgOverlay,
              borderWidth: 1,
              borderColor: C.border,
              borderRadius: R.xxl,
              boxShadow: shadowLg(),
              flexDirection: "column",
              overflow: "hidden",
              outlineWidth: 0,
            },
            panelEnter(),
          ]}
        >
          {props.children}
        </View>
      </View>
    </View>
  );
}

export function DialogHeader(props: {
  testID?: string;
  icon?: IconName;
  tone?: "neutral" | "accent" | "warn" | "danger";
  title: string;
  subtitle?: string;
  subtitleTestID?: string;
  subtitleMono?: boolean;
  onClose?: () => void;
  closeTestID?: string;
}) {
  return (
    <View
      style={{
        paddingLeft: 22,
        paddingRight: 18,
        paddingTop: 16,
        paddingBottom: 14,
        flexDirection: "row",
        alignItems: "center",
        gap: 11,
        flexShrink: 0,
        borderBottomWidth: 1,
        borderBottomColor: C.borderSoft,
      }}
    >
      {props.icon ? <IconTile icon={props.icon} size={28} iconSize={15} tone={props.tone ?? "accent"} /> : null}
      <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column", gap: 2 }}>
        <Text
          testID={props.testID}
          style={{
            numberOfLines: 1,
            textOverflow: "ellipsis",
            fontFamily: FONT_UI,
            fontSize: 17,
            fontWeight: 600,
            lineHeight: 24,
            letterSpacing: -0.15,
            color: C.text,
          }}
        >
          {props.title}
        </Text>
        {props.subtitle ? (
          <Text
            testID={props.subtitleTestID}
            style={{
              numberOfLines: 1,
              textOverflow: "ellipsis",
              fontFamily: props.subtitleMono ? FONT_MONO : FONT_UI,
              fontSize: props.subtitleMono ? 11 : 12,
              lineHeight: 16,
              letterSpacing: props.subtitleMono ? -0.1 : 0,
              color: C.textMuted,
            }}
          >
            {props.subtitle}
          </Text>
        ) : null}
      </View>
      {props.onClose ? (
        <UiIconButton
          testID={props.closeTestID}
          label="关闭"
          icon="x"
          iconSize={14}
          size={26}
          onPress={props.onClose}
        />
      ) : null}
    </View>
  );
}

export function ModalFooter(props: { hint?: any; children?: any }) {
  return (
    <View
      style={{
        paddingLeft: 20,
        paddingRight: 20,
        paddingTop: 12,
        paddingBottom: 12,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        borderTopWidth: 1,
        borderTopColor: C.borderSoft,
        backgroundColor: C.bgOverlay,
        flexShrink: 0,
      }}
    >
      <View style={{ flexGrow: 1, minWidth: 0 }}>{props.hint}</View>
      {props.children}
    </View>
  );
}

/**
 * The session dialog: creates a new session, or edits an existing one when
 * mode is "edit". 连接 saves and opens the session; 保存 only saves.
 */
export function SessionDialog(props: {
  mode: "new" | "edit";
  initial?: Session;
  keys: () => SSHKey[];
  /** Groups the session can be placed in; an empty value means ungrouped. */
  groups: () => string[];
  onManageKeys: () => void;
  onClose: () => void;
  onSubmit: (spec: SessionSpec, action: "connect" | "save") => void;
}) {
  const init = props.initial;
  const name = signal(init?.name ?? "");
  const host = signal(init?.host ?? "");
  const protocol = signal(init?.protocol ?? "SSH");
  // Empty means "not chosen": the session stays ungrouped.
  const group = signal(init?.group ?? "");
  const port = signal(String(init?.port ?? 22));
  const username = signal(init?.username ?? "root");
  const authType = signal(normalizeAuthType(init?.authType));
  const keyId = signal(init?.keyId ?? "");
  const password = signal(init?.password ?? "");
  const showPass = signal(false);
  const keyError = signal("");

  const keyChosen = () => props.keys().some((k) => k.id === keyId());

  const submit = (action: "connect" | "save") => {
    if (authType() === AUTH_KEY && !keyChosen()) {
      keyError.set("请选择一个用于登录的密钥。");
      return;
    }
    props.onSubmit(
      {
        name: name().trim() || "新建连接",
        host: host().trim(),
        port: Math.max(1, Math.min(65535, parseInt(port(), 10) || 22)),
        protocol: protocol(),
        group: group().trim(),
        username: username().trim() || "root",
        password: password(),
        authType: authType(),
        keyId: authType() === AUTH_KEY ? keyId() : "",
      },
      action,
    );
  };

  return (
    <ModalShell
      testID="new-session-dialog"
      width={452}
      onEscape={props.onClose}
      onSubmit={() => submit("save")}
    >
      <DialogHeader
        testID="dialog-title"
        title={props.mode === "edit" ? "编辑连接" : "新建连接"}
        onClose={props.onClose}
        closeTestID="dialog-close"
      />

      <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 14, paddingBottom: 16, flexDirection: "column", gap: 12 }}>
        <DialogField label="连接名称">
            <Input
              testID="dialog-name"
              autoFocus={true}
              value={name()}
              placeholder="例如：prod-web-01"
              onChange={(e) => name.set(e.value)}
              onSubmit={() => submit("save")}
              style={INPUT_TEXT()}
            />
        </DialogField>

        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
          <DialogField label="主机地址">
              <Input
                testID="dialog-host"
                value={host()}
                placeholder="IP 或域名"
                onChange={(e) => host.set(e.value)}
                onSubmit={() => submit("save")}
                style={INPUT_TEXT()}
              />
          </DialogField>
          <DialogField label="SSH 端口" width={100}>
              <Input
                testID="dialog-port"
                value={port()}
                onChange={(e) => port.set(e.value)}
                onSubmit={() => submit("save")}
                style={INPUT_TEXT()}
              />
          </DialogField>
        </View>

        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
          <DialogField label="用户名">
              <Input
                testID="dialog-username"
                value={username()}
                onChange={(e) => username.set(e.value)}
                onSubmit={() => submit("save")}
                style={INPUT_TEXT()}
              />
          </DialogField>
          <FormField label="所属分组">
            <Select
              testID="dialog-group"
              accessibilityLabel="所属分组（可不选）"
              options={props.groups().map((g) => ({
                value: g,
                label: g,
                testID: `dialog-group-option-${g}`,
              }))}
              value={group()}
              onChange={({ value }) => {
                group.set(value);
              }}
              onClear={() => group.set("")}
              placeholder="不分组"
              empty="还没有分组，可在左侧栏右键新建"
              style={{ height: FIELD_H, width: "100%" }}
            />
          </FormField>
        </View>

        <FormField label="登录方式">
          <Segmented
            fill
            items={[
              { value: AUTH_PASSWORD, label: "密码登录", testID: "dialog-auth-password" },
              { value: AUTH_KEY, label: "密钥登录", testID: "dialog-auth-key" },
            ]}
            value={() => authType()}
            onChange={(v) => {
              authType.set(v);
              keyError.set("");
            }}
          />
        </FormField>

        {authType() === AUTH_PASSWORD ? (
          <FormField label="密码">
            <PasswordField
              inputTestID="dialog-password"
              toggleTestID="dialog-password-eye"
              label="密码"
              value={password()}
              placeholder="可留空，连接时再输入"
              visible={showPass}
              onToggle={() => showPass.set(!showPass())}
              onChange={(v) => password.set(v)}
              onSubmit={() => submit("save")}
            />
          </FormField>
        ) : (
          <FormField label="登录密钥">
            {/* 框架自带的下拉原语：选项列表以浮层锚定在字段下方弹出，
                悬浮显示、不改变布局高度，选中后回填字段。 */}
            <Select
              testID="dialog-key-field"
              options={props.keys().map((k) => ({
                value: k.id,
                label: k.name,
                testID: `dialog-key-option-${k.id}`,
              }))}
              value={keyId()}
              onChange={({ value }) => {
                keyId.set(value);
                keyError.set("");
              }}
              placeholder={props.keys().length > 0 ? "选择密钥" : "还没有保存的密钥"}
              style={{ height: FIELD_H, width: "100%" }}
            />
            <View style={{ marginTop: 8, flexDirection: "row", alignItems: "center" }}>
              <UiButton
                testID="dialog-manage-keys"
                label="管理密钥"
                variant="secondary"
                icon="key-round"
                size="sm"
                onPress={() => props.onManageKeys()}
              />
              {keyError() !== "" ? (
                <Text style={{ marginLeft: 10, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.danger }}>
                  {keyError()}
                </Text>
              ) : null}
            </View>
          </FormField>
        )}

        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
          <DialogField label="连接协议">
              <Text style={{ fontFamily: FONT_UI, fontSize: 13, lineHeight: 20, color: C.textSecondary }}>SSH</Text>
          </DialogField>
        </View>
        <Text style={{ marginTop: 2, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
          支持密码登录和私钥登录。密钥在「管理密钥」中添加（支持 OpenSSH / PEM 格式，加密私钥可保存口令）。端口留空默认 22，用户名留空默认 root。
        </Text>
      </View>

      <ModalFooter>
        <UiButton testID="dialog-cancel" label="取消" variant="secondary" onPress={props.onClose} />
        <UiButton testID="dialog-ok" label="保存" variant="secondary" onPress={() => submit("save")} />
        <UiButton
          testID="dialog-connect"
          label="连接"
          variant="primary"
          onPress={() => submit("connect")}
        />
      </ModalFooter>
    </ModalShell>
  );
}

/** Asks for the SSH password of a session before (re)connecting it. */
export function PasswordDialog(props: {
  endpoint: string;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}) {
  const password = signal("");
  const error = signal("");
  const showPass = signal(false);
  const submit = () => {
    if (password() === "") {
      error.set("请输入密码。");
      return;
    }
    props.onSubmit(password());
  };
  return (
    <ModalShell
      testID="password-dialog"
      width={384}
      onEscape={props.onCancel}
      onSubmit={submit}
    >
      <DialogHeader icon="lock-keyhole" title="输入密码" onClose={props.onCancel} closeTestID="password-close" />
      <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 14, paddingBottom: 16, flexDirection: "column" }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 10,
            paddingBottom: 10,
            backgroundColor: C.bgCard,
            borderWidth: 1,
            borderColor: C.border,
            borderRadius: R.lg,
            marginBottom: 12,
            gap: 9,
          }}
        >
          <View style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
            <Icon name="lock-keyhole" size={15} />
          </View>
          <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column" }}>
            <Text
              testID="password-endpoint"
              style={{
                numberOfLines: 1,
                textOverflow: "ellipsis",
                fontFamily: FONT_MONO,
                fontSize: 12,
                fontWeight: 500,
                lineHeight: 16,
                color: C.text,
              }}
            >
              {props.endpoint}
            </Text>
            <Text style={{ marginTop: 1, fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
              该连接未保存密码
            </Text>
          </View>
        </View>
        <FormField label="密码">
          <PasswordField
            inputTestID="password-input"
            toggleTestID="password-eye"
            label="登录密码"
            value={password()}
            placeholder="请输入登录密码"
            visible={showPass}
            onToggle={() => showPass.set(!showPass())}
            autoFocus={true}
            onChange={(v) => {
              password.set(v);
              if (error() !== "") error.set("");
            }}
            onSubmit={submit}
          />
        </FormField>
        {error() !== "" ? (
          <Text
            testID="password-error"
            style={{ marginTop: 7, fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.danger }}
          >
            {error()}
          </Text>
        ) : null}
      </View>
      <ModalFooter>
        <UiButton testID="password-cancel" label="取消" variant="secondary" onPress={props.onCancel} />
        <UiButton testID="password-ok" label="连接" variant="primary" onPress={submit} />
      </ModalFooter>
    </ModalShell>
  );
}

/** A yes/no confirmation box, used before deleting a saved session. */
export function ConfirmDialog(props: {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ModalShell
      testID="confirm-dialog"
      width={384}
      onEscape={props.onCancel}
      onSubmit={props.onConfirm}
      autoFocusRoot
    >
      <DialogHeader
        icon={props.danger ? "triangle-alert" : "info"}
        tone={props.danger ? "danger" : "accent"}
        title={props.title}
        onClose={props.onCancel}
        closeTestID="confirm-close"
      />
      <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 16, paddingBottom: 18 }}>
        <Text
          testID="confirm-message"
          style={{ fontFamily: FONT_UI, fontSize: 13, lineHeight: 20, color: C.textSecondary }}
        >
          {props.message}
        </Text>
      </View>
      <ModalFooter>
        <UiButton testID="confirm-cancel" label="取消" variant="secondary" onPress={props.onCancel} />
        <UiButton
          testID="confirm-ok"
          label={props.confirmLabel}
          variant={props.danger ? "danger" : "primary"}
          onPress={props.onConfirm}
        />
      </ModalFooter>
    </ModalShell>
  );
}

/** Asks for a group name; used to create and to rename sidebar session groups. */
export function GroupDialog(props: {
  title: string;
  initial?: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const name = signal(props.initial ?? "");
  const error = signal("");
  const submit = () => {
    const v = name().trim();
    if (v === "") {
      error.set("请输入分组名称。");
      return;
    }
    props.onSubmit(v);
  };
  return (
    <ModalShell testID="group-dialog" width={384} onEscape={props.onCancel} onSubmit={submit}>
      <DialogHeader icon="folder" title={props.title} onClose={props.onCancel} closeTestID="group-close" />
      <View style={{ paddingLeft: 20, paddingRight: 20, paddingTop: 14, paddingBottom: 16, flexDirection: "column" }}>
        <DialogField label="分组名称">
            <Input
              testID="group-name"
              autoFocus={true}
              value={name()}
              placeholder="例如：生产环境"
              onChange={(e) => {
                name.set(e.value);
                if (error() !== "") error.set("");
              }}
              onSubmit={submit}
              style={INPUT_TEXT()}
            />
        </DialogField>
        {error() !== "" ? (
          <Text testID="group-error" style={{ marginTop: 7, fontFamily: FONT_UI, fontSize: 12, lineHeight: 16, color: C.danger }}>
            {error()}
          </Text>
        ) : null}
      </View>
      <ModalFooter>
        <UiButton testID="group-cancel" label="取消" variant="secondary" onPress={props.onCancel} />
        <UiButton testID="group-ok" label="保存" variant="primary" onPress={submit} />
      </ModalFooter>
    </ModalShell>
  );
}
