// 密钥管理 · 列表弹窗：纯文字标题、细线分隔的统一列表、每行一个行首密钥
// 图标与克制的行尾文字操作。图标只用于识别条目与必要控件，让名称和指纹
// 保持为视觉主体。
// 只负责查看已保存的 SSH 密钥，提供「添加密钥」、单条「编辑」与「删除」入口；
// 添加/编辑表单在独立的 KeyEditorDialog 中。
import { Text, View } from "nsgo";
import { C, FS, FONT_MONO, FONT_UI } from "../theme";
import { Badge, IconTile, UiButton } from "../ui";
import { DialogHeader, ModalFooter, ModalShell } from "./Dialog";
import {
  MANAGER_DIALOG_WIDTH,
  ManagerAction,
  ManagerEmptyState,
  ManagerList,
  ManagerListCaption,
  ManagerRow,
} from "./ManagerDialog";
import { uiKey, type SSHKey } from "../data";

function KeyRow(props: { item: () => SSHKey; last: boolean; onEdit: () => void; onDelete: () => void }) {
  const k = () => props.item();
  const ui = () => uiKey(k().name, "key");
  return (
    <ManagerRow testID={`key-row-${ui()}`} last={props.last}>
      <IconTile icon="key-round" size={32} iconSize={15} tone="neutral" />
      <View style={{ flexGrow: 1, minWidth: 0, flexDirection: "column", gap: 3 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            testID={`key-row-name-${ui()}`}
            style={{
              numberOfLines: 1,
              textOverflow: "ellipsis",
              flexShrink: 1,
              fontFamily: FONT_UI,
              fontSize: FS.lg,
              fontWeight: 600,
              lineHeight: 19,
              color: C.text,
            }}
          >
            {k().name || "未命名密钥"}
          </Text>
          {k().passphrase !== "" ? <Badge label="已保存口令" tone="neutral" /> : null}
        </View>
        <Text
          testID={`key-row-fingerprint-${ui()}`}
          style={{
            numberOfLines: 1,
            textOverflow: "ellipsis",
            fontFamily: FONT_MONO,
            fontSize: 11,
            lineHeight: 16,
            letterSpacing: -0.1,
            color: C.textMuted,
          }}
        >
          {k().fingerprint || "未记录指纹"}
        </Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
        <ManagerAction
          testID={`key-edit-${ui()}`}
          text="编辑"
          label={`编辑密钥 ${k().name}`}
          onPress={props.onEdit}
        />
        <ManagerAction
          testID={`key-remove-${ui()}`}
          text="删除"
          label={`删除密钥 ${k().name}`}
          danger
          onPress={props.onDelete}
        />
      </View>
    </ManagerRow>
  );
}

export function KeyListDialog(props: {
  keys: () => SSHKey[];
  onClose: () => void;
  onAdd: () => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const empty = () => props.keys().length === 0;
  return (
    <ModalShell
      testID="key-manager-dialog"
      width={MANAGER_DIALOG_WIDTH}
      zIndex={500}
      onEscape={props.onClose}
    >
      <DialogHeader
        title="密钥管理"
        subtitle="管理已保存的 SSH 密钥，登录时可直接选用"
        onClose={props.onClose}
        closeTestID="key-mgr-close"
      />
      <View
        style={{
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 6,
          paddingBottom: 16,
          flexDirection: "column",
        }}
      >
        {empty() ? (
          <ManagerEmptyState
            testID="key-empty"
            title="还没有保存的密钥"
            desc="点击「添加密钥」读入或粘贴一个私钥，之后即可在连接中选择密钥登录。"
          />
        ) : (
          <>
            <ManagerListCaption label="已保存的密钥" count={`${props.keys().length} 个密钥`} />
            <ManagerList testID="key-list" maxHeight={340}>
              <Each of={props.keys()} key={(k) => k.id}>
                {(item, index) => {
                  const key = () => item();
                  return (
                    <KeyRow
                      item={key}
                      last={index() === props.keys().length - 1}
                      onEdit={() => props.onEdit(key().id)}
                      onDelete={() => props.onDelete(key().id)}
                    />
                  );
                }}
              </Each>
            </ManagerList>
          </>
        )}
      </View>
      <ModalFooter
        hint={
          <Text style={{ fontFamily: FONT_UI, fontSize: 11, lineHeight: 16, color: C.textMuted }}>
            私钥仅保存在本机的加密数据文件中，不依赖原文件位置。
          </Text>
        }
      >
        <UiButton testID="key-mgr-done" label="完成" variant="secondary" onPress={props.onClose} />
        <UiButton testID="key-add" label="添加密钥" variant="primary" onPress={props.onAdd} />
      </ModalFooter>
    </ModalShell>
  );
}
