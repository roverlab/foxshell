# FoxShell 开发与维护参考

> 这是面向开发者和维护者的技术文档，保留目录结构、实现约定、构建命令与测试清单。
> 产品介绍、下载安装与日常使用请回到 [README](../README.md)。
> 文中的界面描述按时间累积，具体以当前源码与测试为准。

FoxShell 是集 SSH 终端、SFTP 文件传输与 AI 助手于一体的本地工作区，基于 [nsgo](https://github.com/nsgo-dev/nsgo) 与 nsgo-tsx 构建（Go 后端 + TSX 界面）。

> 程序名称已改为 `foxshell`。本地加密数据保存在 `<配置目录>/foxshell`，使用 `FOXSHELL-VAULT-V1:` 信封与 `dev.nsgo.foxshell.local-data-vault` 派生密钥；项目仍在开发中，不保留旧名称的存储、加密或界面偏好兼容迁移。

## 界面风格：shadcn/ui（zinc）

前端已整体重构为 shadcn/ui 风格的固定中性锌色视觉系统，主题与基础组件集中在 `ui/theme.ts`、`ui/ui.tsx` 与 `ui/nsgo-theme.yaml`：

- **明暗两套中性色**：深色为 `#09090b` 画布、`#101012`–`#18181b` 表面、`#27272a` 边框/选中态、`#fafafa` 主文字与反色主按钮；浅色为 `#ffffff` 画布、`#fafafa` 侧栏、`#f4f4f5` 次级表面与选中态、`#e4e4e7` 边框、`#18181b` 主文字与主按钮。语义色仅用于状态（成功、警告、危险、信息）。
- **圆角与层次**：圆角收敛为 4 / 6 / 8 / 10 / 14px（控件 6px、内层卡片 8–10px、弹窗与浮层 14px）；使用扁平表面、细描边与克制的 `shadow-xs/sm/lg`，移除旧版的渐变、光晕、内高光与胶囊形常规按钮。
- **基础原语**：`FieldBox`（36px 描边输入框、中性 focus ring）、`UiButton`（反色主按钮、描边次按钮、幽灵按钮、危险实心按钮）、`UiIconButton`、`Switch`（36×20 胶囊轨道）、`Segmented`（shadcn Tabs 风格分段）、`Badge`（`rounded-md`）、`IconTile`、`BrandMark`、`Card` 与 `ModalShell/DialogHeader/ModalFooter`。
- **页面统一**：顶栏、侧栏与 AI 面板头部统一 40px 工具栏与细分隔线；空白工作区改为扁平画布 + 反色品牌标记 + 描边操作卡；AI 回复改用圆角命令卡与 Tabs 风格分段；设置弹窗改为扁平双栏（左侧导航 / 右侧内容 + 底部操作栏）；SFTP、密钥管理与版本管理复用同一主题。
- **保持行为不变**：既有功能、布局区域、交互逻辑、持久化格式、终端独立配色与测试标识保持不变。下文较早段落中残留的“炭黑参考图”具体色值、渐变或圆角描述，以本节及 `ui/theme.ts` 为准。

## 目录结构

根目录只保留入口、模块/应用配置与说明文档；界面与后端分别放在 `ui/` 与 `backend/`，界面源码全部在 `ui/` 内按职责分组。

| 路径 | 说明 |
| --- | --- |
| `main.go` | 唯一根目录 Go 文件：嵌入 `ui/` 源码、注册 Lucide 图标与窗口控制，并挂载 `ui/App.tsx` |
| `nsgo.yaml` / `go.mod` / `go.sum` / `tsconfig.json` | NSGo 应用配置、Go 模块与 TS 配置 |
| `backend/` | Go 后端（独立 `backend` 包），全部通过 `init` 注册到 `xshell` 命名空间 |
| `backend/ai.go` / `agent_session.go` / `commandrisk.go` | OpenAI 兼容配置、SSE 流式对话、工具调用、Agent 会话 UUID、命令风险分类与 PTY 命令执行 |
| `backend/vault.go` / `vault_test.go` | 本地数据加密：`machineid.ProtectedID` 派生密钥 + AES-256-GCM，只读写 `FOXSHELL-VAULT-V1:` 加密文件，拒绝未加密数据 |
| `backend/ai_chats.go` / `ai_chats_test.go` | AI 对话历史按会话/对话分文件持久化：`chats/<会话id>/<对话id>.json` 加密存内容、`chats/<会话id>/index.json` 明文存索引（id、标题、时间、消息数） |
| `backend/sessions.go` / `keys.go` / `filedlg_*.go` | 会话与 SSH 密钥（私钥文本内联）的本地加密持久化、系统文件选择框 |
| `backend/sshconn.go` / `terminalview.go` | SSH 拨号、PTY、终端组件 `Terminal` |
| `backend/sftp.go` / `sftp_remote.go` / `localdir_*.go` | SFTP 浏览、上传/下载、递归删除、远程文本读写、本地默认目录与拖放解析 |
| `backend/sync.go` / `sync_target.go` / `sync_github.go` / `sync_versions.go` | 同步入口、AES-256-GCM + scrypt 通用加解密与 `syncTarget` 抽象：`githubSyncTarget` 通过 Gist REST API 更新同一 Gist 并读取修订，`snapshotSyncTarget` 复用给 WebDAV 与 S3。本机 `sync.json` 另由本机密钥加密落盘。`syncPushIfChanged` 为顶栏快速同步提供条件上传：只比较参与同步的配置内容（会话、密钥、AI 供应商与所选模型），忽略 `updatedAt`、应用/设备元数据、本机 AI 安全设置及顶层列表顺序，确认一致时返回 `unchanged` 且不写入云端；比较失败按已变化处理并照常上传。`syncPush` 仍是无条件上传，供「立即上传」与版本回撤使用。GitLab 同步功能已移除，旧 GitLab 配置在读取时忽略 |
| `backend/sync_snapshots.go` / `sync_webdav.go` / `sync_s3.go` | 时间命名快照同步的共享层 `snapshotStore` 与公共逻辑（`foxshell-sync-<UTC时间>.json` 生成/解析、按时间倒序、上传防重名、最新版本读取、版本校验与删除）；WebDAV 实现 PROPFIND/PUT/GET/DELETE，S3 实现 path-style SigV4 的 ListObjectsV2/GetObject/PutObject/DeleteObject（含分页、前缀过滤） |
| `backend/testmock.go` / `pty_shell.go` | 测试专用 Mock OpenAI / SSH / SFTP / WebDAV / S3 服务与伪终端模拟；仅在 `testing.Testing()` 为真时启动 |
| `ui/App.tsx` | 唯一界面入口：装配会话、标签页、弹窗、SFTP 窗口与 AI 面板 |
| `ui/theme.ts` / `ui/nsgo-theme.yaml` / `icons.tsx` / `ui.tsx` / `data.ts` / `toast.ts` | shadcn/ui zinc 中性主题令牌与明暗模式（无主色调设置）；NSGo 内置控件配色、图标、共享基础组件、类型与轻量 toast |
| `ui/components/` | `TitleBar`（顶栏全部工具与窗口按钮）、`Sidebar`（会话树、分组选中/展开收拢、会话与分组右键管理、会话拖动排序/换分组与「更多」菜单）、`KeyListDialog`（密钥列表）、`KeyEditorDialog`（添加/编辑密钥）、`SyncPasswordDialog`（顶栏立即同步的密码确认）、`Dialog`（共享弹窗外壳与会话/密码/确认/分组弹窗）、`ManagerDialog`（密钥管理用的圆角列表行、空态与操作按钮）、`ToastHost`；`ui/sidebarOrder.ts` 负责左侧栏根级顺序 token（未分组会话与命名分组块可交错）的归一化 |
| `ui/syncStatus.ts` | 顶栏同步状态：未配置 / 尚未同步 / 同步中 / 已同步（含成功时间）/ 同步失败，结果持久化到 `foxshell.sync-meta` |
| `ui/syncConfig.ts` | 前端共享同步辅助：`syncProviderOf` 识别 GitHub / WebDAV / S3，`syncConfigReady` 与 `syncConfigMissingMessage` 统一就绪判断及缺项提示，`syncSnapshotProviderLabel` 提供快照后端显示名；供 `SyncPage`、顶栏 `App`、`syncStatus`、`VersionManager` 复用 |
| `ui/ai/model.ts` / `controller.ts` | AI 数据模型、配置与会话历史归一化/序列化；多会话状态机、流式轮次、工具调用与确认队列 |
| `ui/ai/AIPanel.tsx` / `entries.tsx` | AI 面板（对话标题下拉、新建对话按钮、对话列表、消息/命令卡片、输入区与统计栏；统计栏不显示生成状态文字；界面文案统一使用「对话」，不再与左侧服务器「会话」混用） |
| `ui/settings/` | `SettingsDialog`（统一设置外壳）、`AppearancePage`、`TerminalAppearancePage`（终端外观：方案选择、自定义编辑、复制/导出/导入）、`SyncPage`（含内嵌的 `VersionManager` 版本管理）、`AboutPage`（关于）、`cards.tsx` |
| `ui/terminal/Terminal.tsx` / `appearance.ts` | 终端标签栏、标签拖拽/右键菜单、SSH 终端槽位、SSH/端点/延迟/编码/尺寸状态栏；终端配色方案库（内置方案、自定义方案、校验、JSON 导入导出格式、`Storage` 持久化） |
| `ui/sftp/Sftp.tsx` / `transfer.ts` | SFTP 文件传输窗口（含最小化折叠动画）与传输方向格式化 |
| `tests/app.test.tsx` | 全部 TSX 界面流程测试（`nsgo test` 自动发现） |
| `docs/reference/xshell-ai-static.html` | 主页面重构参照的静态原型；`docs/reference/_shot.png` 为设计过程截图 |

## 功能

- **主页面布局（按参考图重构为炭黑单色界面，保留 `docs/reference/xshell-ai-static.html` 的功能位置）**：
- **42px 顶栏**：与界面融合的 `#161616` 顶栏，左侧为纯白终端标记 + 加粗 `FoxShell`；右侧工具依次为同步状态、切换侧栏、明暗切换（月亮/太阳）、设置、分隔线、窗口最小化 / 最大化 / 关闭（40px 按钮，关闭悬停红底）。密钥管理入口统一放在侧栏「更多 → 密钥管理」；界面不提供主色调调色板入口，顶栏和设置中都没有调色板按钮。
  - **左侧 236px 会话栏**：`#161616` 炭黑侧栏，40px「连接」标题行下方不再放顶部新建按钮，新建连接与新建分组统一放在侧栏右键菜单；其下是 34px 圆角搜索框（`#1a1a1a` 底、左侧搜索图标、占位 `搜索会话…`）；分组树（26px 分组行：手风琴箭头 + 名称 + 右侧数量，未分组会话直接作为根级行且没有默认分组标题；29px 会话行：仅名称、无图标，选中为圆角 `#313131` 中性填充高亮，不再有彩色强调条）；会话行与分组行指针按下即选中（无需等待长按计时或松开，点击与长按同样保持选中；长按分组箭头也只选中不切换展开；选中后可拖动标题调整分组顺序），只有普通点击箭头才切换展开收拢，分组管理与新建分组通过左侧栏右键菜单完成；底部 32px「更多」按钮（省略号图标）及其向上弹出的「密钥管理」菜单。
  - **中间工作区**：终端列与右侧 AI 面板从顶部起并排为两列（AI 面板不再放在终端标签栏下方）；终端列顶部为 38px 标签栏（左侧标签 + `+`；右侧固定「文件」文件夹图标与「AI」星形图标按钮），在线标签的状态圆点使用独立绿色（暗色 `#45d483`、亮色 `#16a34a`），离线为中性灰（暗色 `#6f6f6f`、亮色 `#9a9a9a`），不再继承界面白色高亮；下方终端内容区，28px 状态栏左侧依次为 `SSH | 端点 | 实时终端尺寸（列 × 行）`，尺寸随终端区域或字体变化实时更新，尚未布局时显示 `— × —`；连接延迟固定在最右侧，单元格间细竖线分隔。
  - **中间空状态**：没有任何打开的标签时显示简洁的介绍性空态：中性圆角终端图标、标题「欢迎使用 FoxShell」、一句工作区介绍、三张紧凑的能力卡片（SSH 终端：多标签并发连接；SFTP 传输：上传、下载与编辑；AI 助手：诊断故障与执行命令），下方仅保留「支持密码与密钥登录，连接信息仅保存在本机」提示，不提供「新建连接」按钮（新建连接从左侧栏空白处或分组行的右键菜单、标签栏 `+` 进入）；不再展示旧版品牌横幅、大操作卡片或「配置 AI 服务商」按钮。
- **右侧 372px AI 助手**：42px 头部（`AI 助手` 标签 + 当前会话标题下拉按钮（对话图标 + 标题 + 旋转箭头）+ 右侧 `+` 新建按钮，无面板内收起按钮，收起改由中间「AI」按钮控制）；空会话状态（44px 炭灰圆角图标底片 + 「开始新的对话」+ 说明）；消息区；输入区为 18px 圆角的 `#202020` 卡片（多行输入 + 「完全访问」胶囊开关 + 带状态点的模型胶囊按钮 + 右侧 32px 圆形发送按钮，启用时为 `#f5f5f5` 纯白底黑色箭头，生成中为红色停止键）；32px 底部统计栏（左侧时钟图标 + 轮次/步数，右侧数据库图标 + Token 用量/百分比，最右上下文圆环 + 百分比，悬停或点击显示统计/Token/上下文详情浮层，点击后固定，再次点击胶囊或点击浮层外关闭）；统计栏不显示「AI 正在生成回复…」等状态文字；当前对话尚无消息时统计栏显示为空，不显示任何统计项。
- 会话栏与 AI 面板边界可拖拽并记忆宽度，左侧栏展开/收起状态同样持久化到原生 `Storage`（`foxshell.layout`）；界面严格采用一组固定的中性单色令牌，无主色调/强调色可选，无毛玻璃/主题族等复杂外观。常规操作反馈统一使用上方中央 toast（例如没有可用会话时点击 SFTP：「没有可用的会话：请先新建或选择一个会话。」），不修改页面；顶部全局提示条仅用于本地会话/密钥存储错误，为绝对定位浮层，显示/关闭都不会改变标题栏、工作区或面板高度。
- **会话管理**：左侧连接栏不再提供顶部新建按钮，在侧栏空白处或分组行右键选择「新建连接」创建连接（两个右键菜单中「新建连接」都位于「新建分组」下方）；单击选中会话（用于 AI 历史上下文），双击在独立标签页连接。会话行右键菜单提供「打开会话 / 编辑会话 / 删除会话」；新建/编辑会话中的「所属分组」是下拉选择而不是输入框，选项来自已有分组（可在左侧栏右键新建），可点清除按钮不选，留空即未分组并直接显示为左侧栏根级行，没有默认分组或「全部」兜底。「更多 → 密钥管理」可打开密钥管理，不再提供独立的分组管理页面。「更多」菜单不再有文件夹管理入口；分组管理全部在左侧栏右键完成：右键左侧栏树区域空白处或分组行选择「新建分组」（空分组也保存在本地 `foxshell.groups`），右键分组行还可「重命名分组」「删除分组」（组内会话变为未分组而非删除，带确认/输入弹窗）。会话行与分组行按下鼠标或触点即选中（中性圆角高亮，会话与分组互斥；点击/长按同样选中；长按分组箭头也只选中、不切换展开收拢），只有普通点击分组箭头才展开/收拢。会话保存在本机加密文件 `sessions.json`（Windows 为 `%APPDATA%\foxshell\sessions.json`，其他平台为配置目录下 `foxshell/sessions.json`，可用 `FOXSHELL_SESSIONS_FILE` 覆盖）；冷启动只恢复会话树，不打开标签页。**拖动**：左侧会话行和分组行在**指针按下时立即选中（高亮变色）**，拖动只对被选中的项生效；因此不需要先松开一次点击或等待长按，第一次按住后直接移动即可拖动，未选中前不会移动；拖动时被拖会话行或分组块跟随指针并浮起阴影，其它行或分组块通过原生 `AnimatedValue` 插值平滑让位，松手后先用 130ms `easeOut` 动画滑入目标位置再提交（未移动则缓动回原位）。会话拖动以指针最终位置判定落点：组内拖动调整顺序；只有拖进命名分组的内部（子会话行之间；展开的空分组保留缩进的「暂无会话」占位作为内部落点）才进入该分组，向下放到指针下会话之后、向上放到指针上会话之前；分组标题、未分组根级行、列表上方或下方的空白都属于外层未分组区域，把组内会话拖到标题、列表顶部/底部空白或未分组行即移出分组变为未分组；根级落点按指针位置插入到其它未分组行与整个分组块之间（向上插到目标项之前、向下插到目标项之后），所以未分组会话可以落在两个分组之间，分组也可以落在两个未分组会话之间，未分组会话还能在根级与分组块一起重排。折叠分组没有可见内部，不能直接拖入。拖动仅在搜索框为空时启用，折叠分组内隐藏的会话不参与拖动。选中分组后可拖动其标题改变它在整个根级序列中的位置：整块（标题 + 内部会话/空占位）一起移动，其它根级项（其它分组块以及未分组会话行）按高度让位；分组可以拖到两个未分组会话中间或任意根级位置，顺序写回原生 `Storage` 的 `foxshell.rootOrder`（`g:<分组名>` / `s:<会话id>` token 列表，归并逻辑在 `ui/sidebarOrder.ts`），并同步 `foxshell.groups` 中显式分组的相对顺序，会话归属与桶内顺序不变，空分组也随顺序保存。会话的数组顺序与 `group` 字段仍直接写回加密的 `sessions.json`（`saveSessions`，即同步后端使用的会话数据库）；拖入/移出分组或根级移动时同时更新 `foxshell.rootOrder` 中该会话的 `s:` token 位置。刷新窗口后会话顺序、所属分组、未分组会话与分组的交错根级顺序都保持不变，会话本身随云同步一起传输。未分组会话没有标题行，默认位于命名分组之前，但分组可由拖动放在未分组会话之间或最前/最后（空分组、被拖走最后一个会话的分组保持原位）。搜索、双击打开、右键菜单、折叠分组等原有交互保持不变。
- **本地数据加密**：`sessions.json`（含 SSH 密码）、`keys.json`（私钥文本）、`ai.json`（API Token）、`chats/<会话id>/<对话id>.json`（每个 AI 对话的完整内容与草稿）、`sync.json`（访问令牌/目标 ID/可选同步密码）全部以 AES-256-GCM 加密落盘在 `<配置目录>/foxshell`，文件内容为 `FOXSHELL-VAULT-V1:` + Base64(随机 12 字节 nonce + 密文)，每次保存使用新的随机 nonce；不再以明文 JSON 存盘。唯一例外是 `chats/<会话id>/index.json`：按需求以明文 JSON 保存索引（对话 id、标题、创建/更新时间、消息条数），不包含消息正文或草稿。密钥由 `github.com/denisbrodbeck/machineid` 的 `ProtectedID("dev.nsgo.foxshell.local-data-vault")`（库内部读取系统 MachineGuid / machine-id 并做 HMAC-SHA256，不直接保存原始机器 ID）经 SHA-256 派生，与当前机器绑定：把加密文件复制到另一台机器或篡改文件会提示无法解密，而不是读出错误数据。未加密或旧格式数据会被拒绝读取，不做迁移。界面偏好（显示模式、拖拽宽度、自定义空文件夹名称、同步时间状态）不含敏感信息，通过 NSGo 原生 `Storage` 持久化到原生数据目录的 `storage.json`（键名 `foxshell.*`），不使用 WebView。
- **持久化 ID 使用 UUID**：会话、SSH 密钥、AI 供应商、AI 对话、对话消息与命令条目、OpenCode 对话会话等由应用生成的持久化 ID 一律为 UUID（`newUUID` / `aiNewAgentSession` 经 Go 端生成，会话活跃标签页的运行时 ID 与 testID 不参与持久化）；外部模型 ID 与供应商返回的工具调用 ID 等协议标识保持原样。需要同步的本地文件（`sessions.json`、`keys.json`、`ai.json`）在加载和保存时会删除非 UUID 的应用生成项目并立即重写本地文件（会话对非 UUID 密钥的引用同时清除并回退密码登录，AI 供应商被删后优先保留仍在其他供应商中存在的已选模型，否则回退到可用供应商/模型）；云端下载与版本回撤的载荷也经过同一过滤，避免非 UUID 项再次落盘。
- **标签页**：拖拽排序；右键菜单「复制 / 关闭其它 / 关闭左侧 / 关闭右侧」；每个标签独立 SSH 连接，关闭标签只断开自己的连接。复制与重复双击同一会话会新建连接，但共享该保存会话的 AI 历史（见下）。
- **SSH 终端**：密码或私钥认证，PTY 自适应窗口尺寸，使用 `nsgo/ui/terminal` 渲染真实远程 shell；**终端配色独立于应用界面**——暗色外观逐项采用经典 `XTerm (2)` 配色方案：背景 `#000000`、默认文字 `#e5e5e5`，16 色 ANSI 普通槽位为 `black 000000 / red bb0000 / green 006400 / yellow c8af00 / blue 1e90f5 / magenta bb00bb / cyan 00cdcd / white ebebeb`，加粗槽位取对应 `(bold)` 色值 `555555 / ff5555 / 55ff55 / fff555 / 50beff / ff55ff / 55ffff / ffffff`；亮色默认方案为 GitHub Light（`#ffffff` 底、`#1f2328` 文字、`#0969da` 光标，16 色 ANSI 取 GitHub Light Default 标准值），其余经典明暗方案见下条「终端外观」。两套调色板与固定的光标、选区都不随主题色变化，避免应用界面改动后 `ls` 的目录与可执行文件撞色；应用界面不提供主色调，也不影响终端的任何颜色，明暗切换由 NSGo 即时重绘并保持 SSH 连接（`xshellDarkTheme` / `xshellLightTheme`，见 `backend/terminaltheme.go`）。**加粗色适配**：该经典方案会把 `01;3x`（GNU `ls` 的目录、可执行文件、压缩包等默认都用它）显示为对应 `(bold)` 值，而 nsgo 终端对 SGR 加粗只加粗字体、不会把 ANSI 0–7 槽位切换到 8–15；因此 `xshellDarkTheme` 下发给 nsgo 的 16 色表普通与加粗槽位统一填该方案的 `(bold)` 值 `555555 / ff5555 / 55ff55 / fff555 / 50beff / ff55ff / 55ffff / ffffff`，使 `ls`、`grep`、彩色提示符与参考配色效果一致（直接输出非加粗 ANSI 0–7 时也会显示为对应亮色）。暗色光标取该方案的 `#00ff00` 绿色块光标，选区为取自此方案蓝色的固定色；nsgo 的 `Theme` 只有一个默认前景色，该方案的 `text(bold)=ffffff` 无法单独映射，粗体默认文字仍以 `#e5e5e5` 加粗显示。前端 `setShellTheme` 仅把固定单色高亮传给终端连接/登录占位状态里应用绘制的按钮。底部状态栏右侧显示 SSH keepalive 实测延迟（按 <150ms / <400ms / 其余着色，点击在 1s / 2s / 5s / 10s 间切换刷新间隔）。
- **终端外观（设置 → 终端外观）**：独立于「外观」的设置页，终端配色只在这里管理，仍不随应用界面变化。页面顶部可为「深色外观」「浅色外观」分别选择方案，两个槽位各自在卡片内显示独立的配色预览与当前方案标注，选择器只更新对应槽位；内置经典方案只读：深色默认 `Xterm`（取自经典 `XTerm (2)` 配色），另有 `Solarized Dark`、`Dracula`、`Monokai Classic`、`One Dark`、`Nord`、`Gruvbox Dark`；亮色默认 `GitHub Light`（取自 GitHub Light Default），另有 `Solarized Light`、`One Light`、`One Half Light`、`Tomorrow`、`Gruvbox Light`。方案库按「深色经典 / 浅色经典 / 自定义」标记，不再使用泛化的「浅色默认」名称。方案库只列出方案条目，不在列表里绘制预览；点击任意方案会在与「新建自定义」和编辑相同的弹窗中只读查看名称、界面颜色、16 色 ANSI 色板、预览及使用状态，内置方案可「复制为自定义」，自定义方案可「编辑方案」、复制、复制 JSON、导出或删除。页面右上角「新建自定义」以当前应用外观正在使用的方案为蓝本，也可在查看弹窗中复制任意方案；新自定义方案自动应用到它来源的深/浅色槽位（未分配时应用到当前应用外观），导入的方案也会自动启用。自定义方案可修改名称、背景色、默认文字、光标/光标文字、选区背景/选区文字以及 16 色 ANSI 调色板；颜色使用 `#RRGGBB` 输入，未完成或非法的草稿只显示行内格式提示，不会写坏已保存的有效配色，名称在失焦或回车时提交（1–60 字符）。自定义方案、深/浅色槽位选择均保存在 NSGo 原生 `Storage` 的 `foxshell.terminal.appearance`，修改即时通过 `setTerminalAppearance(darkJSON, lightJSON)` 推送到 `backend/terminaltheme.go` 并让已挂载终端原位重绘、不重连 SSH。支持「复制 JSON」到剪贴板、「导出」为 `.foxshell-theme.json` 文件（Windows 原生保存框，自动加 `.json`）与「导入」JSON 文件（校验 `format="foxshell-terminal-scheme"`、`version=1`、全部颜色及 16 色数量）；删除自定义方案后若正被使用则回退到对应内置默认方案。查看与编辑弹窗由 `SettingsDialog` 渲染在设置外壳之外（与窗口居中对齐），不会随设置页滚动或被裁切。
- **密码登录**：会话未保存密码时弹出密码框；登录失败给出中文错误并支持重新输入。密码与密钥登录严格互斥：选择密码只发密码，选择密钥只发密钥（即使会话里还留有密码）。
- **密钥管理（列表与添加/编辑拆成两个弹窗）**：侧栏「更多 → 密钥管理」或会话编辑里的「管理密钥」打开**密钥列表**（`KeyListDialog`）——每行展示名称、SHA256 指纹、带口令标记以及编辑/删除按钮，底部「完成」与「添加密钥」；点击「添加密钥」或行内铅笔进入独立的**添加/编辑弹窗**（`KeyEditorDialog`），编辑时预填名称、私钥文本、口令并显示当前指纹，取消返回列表，保存校验通过后回到已更新的列表。私钥以原始文本（OpenSSH / PEM）内联保存到 `keys.json`（`FOXSHELL_KEYS_FILE` 覆盖），不依赖文件位置；表单可「选择文件」（Windows 原生 comdlg32 UTF-16、macOS osascript）或直接粘贴，保存前由 Go 端 SSH 解析器校验并生成/更新 SHA256 指纹；编辑保持密钥 ID 不变；删除被引用的密钥会把对应会话回退为密码登录。
- **云同步（设置 → 同步 / 顶栏立即同步）**：支持 **GitHub Gist**、**WebDAV** 与 **S3（兼容 AWS S3 / MinIO / R2 等）**，同步会话、密钥与 AI 供应商配置。GitHub 保存访问令牌与 Gist ID；WebDAV 保存目标目录完整 URL、HTTP Basic 用户名与密码；S3 保存 Endpoint（可留空使用 AWS 默认地址 `https://s3.<Region>.amazonaws.com`）、Region（留空默认 `us-east-1`）、已存在的 Bucket、可选对象键前缀（如 `foxshell/`，留空为 Bucket 根）、Access Key ID 与 Secret Access Key。S3 请求使用 path-style URL 与 AWS Signature Version 4，支持 ListObjectsV2 分页；Bucket 不会自动创建。三种方式的凭据、目标地址与**可选的同步密码**都只保存在本机加密的 `sync.json`（`FOXSHELL_SYNC_FILE` 覆盖，文件权限 0600，文件内容由本机机器密钥加密并经 `saveSyncConfig` 规范化）；WebDAV 登录凭据、S3 密钥与同步加密密码互相独立。同步页底部唯一「保存」提交同步方式、凭据、目录/Bucket/目标 ID 与同步密码，保存后弹窗保持打开；清空「同步密码」并保存只取消本机记住同步密码。上传到云端的同步内容整体以 AES-256-GCM 加密，密钥由同步密码经 scrypt（N=32768）派生（可跨机器解密）；明文信封与加密载荷都记录 `appVersion`（取自嵌入的 `backend/VERSION` 资源）、`deviceName` 与 `platform`。**GitHub Gist** 首次上传自动创建并保存 Gist ID，后续更新同一 Gist。**WebDAV / S3** 使用同一套时间命名快照逻辑：每次上传都新建一个 UTC 时间命名对象 `foxshell-sync-YYYYMMDD-HHMMSS.mmmZ.json`（WebDAV PUT / S3 PutObject），绝不覆盖旧文件，毫秒冲突时递增。默认推送前先拉取合并：快照目标直接列出可识别的版本文件/对象并读取文件名时间最新的一个（空目录/空前缀视为首次上传直接继续），GitHub 按 Gist ID 读取；开启「不合并直接推送」后跳过合并，GitHub 用本地版本覆盖当前 Gist，WebDAV / S3 仍上传为一个新的时间命名版本。下载按 ID 合并，远端覆盖同名项，本地独有项保留，本机安全设置不参与同步；写回本机的数据继续使用本机机器密钥加密。**顶栏同步按钮执行真实同步**：前端共享 `ui/syncConfig.ts` 的 `syncProviderOf / syncConfigReady / syncConfigMissingMessage` 判断各方式的就绪条件（GitHub 访问令牌、WebDAV 地址、S3 Bucket+Access Key+Secret Key），已保存同步密码时直接开始，否则弹窗只收集同步密码（可勾选保存到本机，仅同步成功才保存）；GitHub、WebDAV、S3 的认证/网络/权限/写入失败都会显示红色「同步失败」状态并在顶部中央 toast 给出具体原因。**配置未变化时不上传**：顶栏快速同步在拉取合并（或跳过合并）后调用 `syncPushIfChanged`，读取云端最新密文并与本地按参与同步的配置内容比较（忽略 `updatedAt`、应用版本/设备名/平台、本机 AI 安全设置和顶层列表顺序）；一致时不再 PATCH Gist 或新建 WebDAV/S3 时间命名快照，顶栏仍显示「已同步 · 刚刚」，toast 提示与云端配置一致（未上传新版本）；只有本地确有新增或修改时才上传。缺少目标、云端为空、云端密文无法用当前同步密码解密/解析时一律按已变化处理并照常上传，只有确认完全一致才会跳过。设置页「立即上传」与版本回撤仍走强制 `syncPush`，每次都写入新的版本。GitLab 同步已移除，读取旧 GitLab 配置时忽略且不会误当作其他方式凭据。
- **版本管理（设置 → 同步 页内一并显示）**：GitHub Gist 通过 REST GET 修订记录列出短提交号、时间与摘要；WebDAV 与 S3 共用 `snapshotStore` 之上的列表/读取/删除语义——WebDAV **通过 PROPFIND（Depth: 1）列出目标目录文件**，S3 **通过 ListObjectsV2（带 continuation-token 分页）列出配置前缀下的对象**；两者都只接受纯文件名匹配 `foxshell-sync-<UTC时间>.json` 的直接项（忽略其他文件、嵌套对象、前后缀外对象），按文件名中的时间倒序显示并把时间作为版本时间。可随时回撤任意版本：读取对应 Gist 修订、WebDAV 文件或 S3 对象密文并解密，完整替换本机会话、密钥与 AI 供应商配置（保留本机安全设置），随后立即把恢复后的状态作为最新版本推送——WebDAV / S3 会产生一个新的时间命名快照，旧版本保留。**WebDAV 与 S3 每个版本行都提供「删除」按钮**，经确认后发送 DELETE / DeleteObject 从云端永久移除该版本（本机数据不受影响）；GitHub Gist 修订不支持删除。版本列表在打开同步页、切换同步方式及成功推送后刷新。
- **SFTP**：复用当前会话或选中会话的凭据打开文件传输窗口；本地/远程双栏浏览、路径跳转、传输队列与日志；右键菜单上传/下载（目录递归）、删除（根目录与用户主目录受保护）、编辑远程 UTF-8 文本（上限 1MB）；支持从系统文件管理器拖入本地文件上传到当前远程目录；本地默认目录桌面/下载等因平台而异。窗口标题显示为「会话名 - 文件传输」，不出现第三方产品名称。标题栏的最小化按钮（`sftp-minimize`）会用原生驱动的缩放/位移/淡出动画把窗口收进中间栏标签栏，动画完成后只隐藏遮罩与窗口、不卸载 SFTP 窗口，因此连接、当前目录、日志与进行中的传输都会保留，主界面仍可正常操作；最小化后的「会话名 · 文件传输」标签（`tab-minimized-sftp`）位于中间栏右侧、紧邻「文件 / AI」操作，多个任务按从右往左排列，点击该标签（带展开动画）或「文件」按钮即可恢复原窗口，只有显式关闭才断开 SFTP 连接。
- **外观**：只保留一个设置——**显示模式**（跟随系统 / 浅色 / 深色），不再提供主色调或强调色选择。主题族、毛玻璃/透明度、全局强调色、减弱动态等设置均不存在。更改即时应用并自动保存到 `foxshell.appearance`（仅 `{mode}`，旧版可能残留的 `accent` 字段会被忽略），重启恢复；顶栏月亮/太阳按钮可一键切换亮/暗。界面采用从参考图提取的固定中性单色令牌（`ui/theme.ts`）：暗色以 `#161616` 为页面/顶栏/侧栏，`#202020` 为卡片与 AI 输入卡片，`#282828` 为次按钮与输入胶囊，`#313131` 为选中/悬停，`#f5f5f5` 为主文字与主按钮填充，`#101010` 为主按钮文字，`#d4d4d4/#a3a3a3/#7c7c7c` 为递减的次级文字，细线为 `#292929/#303030/#484848`。**所有主操作按钮**（保存、连接、添加密钥、添加所选、允许执行、重新输入密码、发送等）统一为纯白底黑字，危险操作保持语义红，成功/警告/错误保留语义色。亮色模式采用相反的单色层级：标题栏 `#f4f4f4`、侧栏与面板 `#f7f7f7`、内容画布 `#fafafa`、纯白卡片、`#dedede/#ececec` 中性细线、`#171717` 炭黑文字与 `#171717` 底白字主按钮。NSGo 内置控件（菜单、下拉、复选框等）通过 `nsgo.yaml` 的插件设置 `theme: ui/nsgo-theme.yaml` 使用同一套明暗单色调色板，不再回退到框架默认蓝色。原生 SSH 终端配色完全独立于应用界面，默认使用经典 `XTerm (2)`（暗）与 GitHub Light（亮），可在「终端外观」选择经典或自定义方案；终端连接/登录占位按钮使用固定单色高亮，不影响 shell 的输出、光标与选区。
- **设置与弹窗**：设置弹窗按参考图重构为炭黑双栏——左侧 `#161616` 导航（返回、搜索设置与平铺的页面入口，不再分组：通用 / 终端 / 模型 / 同步 / 安全设置 / 关于，分别对应外观、终端外观、AI 服务商、同步、安全与关于页，图标依次为 `sliders-horizontal` / `square-terminal` / `sparkles` / `refresh-cw` / `shield-check` / `info`），默认打开「通用」（外观）页，右侧为内嵌滚动的 `#202020` 圆角内容面板，底部为关闭/保存操作栏；外观、AI 服务商、同步（含版本管理）、安全、关于页共用同一套间距、字段与卡片节奏。**关于页**展示 FoxShell 的应用名称、版本（与 `nsgo.yaml` 同步）、应用标识、原生运行方式与本地数据目录。会话、密码、确认、分组、密钥管理、探测模型、SFTP 编辑等弹窗共用同一弹窗外壳（大圆角炭黑面板、中性图标标题、细分隔与底部操作栏；探测模型使用独立中性圆角候选行与单色复选框）。密钥管理弹窗复用 `DialogHeader` / `ModalFooter` 与 `ManagerDialog` 组件：560px 宽、圆角 `#202020` 列表行、36px 中性图标底片、行尾编辑/删除图标操作、空态卡片和主按钮样式（「添加密钥」为白底主操作，「完成」为次操作）；独立的分组管理弹窗已移除。
- **AI 服务商与对话**：OpenAI 兼容供应商可新增/切换/删除，配置名称、Base URL、Token、手动添加模型，自动探测模型在独立窗口中以可搜索复选列表选择，确认「添加所选」后才写入；模型选择器支持搜索并按供应商/模型过滤。配置保存在 `ai.json`（`FOXSHELL_AI_CONFIG_FILE` 覆盖）。多轮流式对话逐字显示，最终回复按 GFM Markdown 渲染；工具调用在当前终端交互式 Shell 中执行命令并读取结果继续多步任务，命令卡片可展开查看风险原因与完整输出。请求携带 `stream_options.include_usage`，底部统计栏显示当前对话的轮数/步数、输出速度、累计 Token 与缓存命中率、最近一轮输入占用的上下文环形指示，**不显示「AI 正在生成回复…」等生成状态文字**；对话尚无消息时底部统计栏为空，不显示这些统计。生成期间发送键变为红色停止键。文字支持拖选与浮动「复制」胶囊，完整回答带「复制回答」按钮。
- **AI 模型选择记忆与对话隔离**：在某个对话的模型选择器中选定供应商/模型后，该选择立即绑定到当前对话，并作为最近一次选择保存到 AI 配置，供之后新建的对话（以及每次启动自动进入的空白输入）默认继承；已有其它对话保留各自绑定的模型，不会因新的选择而被改写，切回旧对话时选择器显示并实际使用该对话自己的模型，重启后仍保持。绑定的供应商/模型随对话内容一起加密保存；若某个旧对话绑定的模型已从设置中删除，该对话回退到当前默认模型。升级前没有模型字段的历史对话在载入时固定为当时启动的默认模型。
- **AI 多对话（界面统一称「对话」，底层按服务器会话归档）**：
  - 对话按**保存的服务器会话**归档，不绑定终端标签页；同一保存会话打开的多个标签共享同一份对话列表与当前对话，关闭标签不会丢失历史；不同服务器会话历史互相独立。左侧选中某个保存会话即可查看其历史（即使尚未打开终端），发送消息仍需要该保存会话有可用终端标签。
  - 每次启动应用，首次进入某个服务器会话时都会进入一个全新的空白对话编辑态；空白对话只存在于内存，不进入共享历史、不写入文件。只有产生第一条记录（例如发送首条消息）时才真正创建对话、写入聊天文件并出现在历史列表中。之前保存的历史对话仍保留在下拉列表中可随时查看。
  - 面板头部显示当前对话标题的下拉按钮（点击展开「对话列表」，只统计和显示已有记录的历史对话，如 `N 个对话`，支持切换与删除），右侧有 `+` 新建对话按钮；下拉列表顶部也有「新建对话」入口。列表项显示标题、消息条数与最近更新时间，按最后对话时间从新到旧排序并分页加载（每页 8 条，超过时显示「加载更多（还有 N 个）」，列表高度上限 252）；当前项带中性高亮勾选；没有任何历史记录时显示「暂无历史对话」，搜索无匹配时显示「没有匹配的对话」；空状态显示「开始新的对话」；悬停统计为「对话统计」。
  - 每个已创建的对话独立保存聊天记录、OpenAI 上下文消息、输入草稿、轮次/步数统计与 Token 用量；切换后互不影响。尚未发送的空白输入（含其中的草稿）不落盘、不计入历史；已有记录的对话中保存的草稿随历史保留。首条用户消息自动生成标题（超过 16 个字符截断并加 `…`，界面同时单行省略）。
  - 当前已是空白新对话时再次新建只提示「当前已是新对话」，不会产生重复空白对话；删除对话至少保留一个（提示「至少保留一个对话」）；删除正在生成的对话会取消其流式请求/命令；新建/删除成功提示分别为「已新建对话」「已删除对话」。
  - 等待回复期间切换对话或切换服务器会话，异步回复仍写回发起请求的原对话，不会进入当前显示的新对话。
  - 历史按保存会话与对话分文件存放：只有已有记录的对话才会写入 `chats/<会话id>/<对话id>.json`（该对话的加密内容：聊天记录、上下文消息、草稿、统计等）与 `chats/<会话id>/index.json`（明文索引，只列对话 id、标题、创建/更新时间、消息条数）。空白对话在写入任何文件前就只存在于内存中，因此不会产生空对话文件或索引条目。Windows 根目录为 `%APPDATA%\foxshell\chats`，其他平台为配置目录下 `foxshell/chats`，可用 `FOXSHELL_AI_CHATS_DIR` 覆盖。损坏索引/文件按空历史处理，缺失索引时读取失败；重启时把中断中的输出标记为已停止、未确认命令标记为已拒绝。
  - OpenCode Agent 会话适配：每个 AI 对话创建时生成一次 UUIDv4 并随历史持久化；该对话产生的每次模型 HTTP 请求（包括多轮提问、工具调用后的继续轮次、重启后继续以及从同一保存会话的其它标签发起的提问）都在请求头携带同一个 `x-opencode-session`；只有新建 AI 对话才生成新的 UUID。
- **AI 执行安全**：只读命令直接执行（可配置是否忽略 `/dev/null` 输出重定向），危险/未知命令及黑名单（支持 `*` 通配符）命中命令必须人工确认，未确认时后端也拒绝执行；"完全访问"开关跳过风险检查。安全设置页可配置最大自动执行步数（默认 20）、`/dev/null` 风险开关、危险命令黑名单增删与恢复默认。AI 可获取当前会话主机、用户、系统、Shell 与工作目录。

## 开发与构建

```bash
go tool nsgo dev     # 热重载运行
go tool nsgo check   # 类型检查 + 重新生成 Go 组件声明与 xshell.d.ts
go tool nsgo build   # 构建
go build -o foxshell.exe .   # 直接构建 Windows 可执行文件
```

- **AI 对话按会话、按单条对话懒加载与空闲卸载**：`ui/ai/controller.ts` 启动时不调用 `loadAIChats`；首次查看某个已保存会话时只用 `loadAIChatIndex(sid)` 读取其明文元数据索引（id/标题/时间/条数），不解密任何对话。只有真正打开某条历史对话时才用 `loadAIChatConversation(sid, cid)` 解密并解析这一条；切换到新建对话或其他对话、关闭标签/切走视图后，未被任何视图引用且不在运行的已解析对话立即从内存中移除，跨会话切换时同样释放该会话的索引与缓存。保存用 `saveAIChatConversation(sid, cid, data)` 只写改动的对话文件并更新索引条目，删除用 `deleteAIChatConversation(sid, cid)` 只删对应文件和条目，其他对话不被读取或改写；每次卸载后通过 `releaseMemory`（`backend/memory.go`）合并调度一次 `debug.FreeOSMemory` 归还空闲页。未发送的新建对话只存在于所属视图的 `pendingSig`，关闭标签或切换视图即丢弃，不写盘也不进入历史缓存。`loadAIChats` / `saveAIChats` / `loadAIChatSession` / `saveAIChatSession` 仍保留供全量读写、测试和诊断使用。

### 版本号与发布

- `backend/VERSION` 是应用版本的唯一来源：文件内只写一行不带 `v` 前缀的版本号（例如 `0.1.1`），由 `backend/version.go` 通过 `//go:embed` 嵌入二进制。关于页、`foxshell-sync.json` 的 `appVersion` 与同步载荷都读取这份资源；版本资源格式非法时后端会在启动时直接报错。
- `nsgo.yaml` 的 `version` 仍供 NSGo 打包使用，但不再需要手动同步。发布工作流会把 `backend/VERSION` 盖到本次构建的 `nsgo.yaml`，并校验标签 `vX.Y.Z` 与资源内容一致。
- **发布新版本只改 `backend/VERSION` 一个文件**：提交版本资源后创建同名标签并推送，例如资源为 `0.1.2` 时推送 `v0.1.2`。不要在其他源码、README、文档或测试里写死当前版本号；测试从 `appVersion()` 读取期望值。

## 测试约定（重要）

> **铁律：默认只跑与本次改动直接相关的最小测试范围。禁止在每次改完代码后自动跑全量测试，也不要套用“收尾再跑一次全量”的流程。** 只有用户明确要求“跑全量 / 完整回归”时才运行全量；不要自行扩大测试范围。

1. **只选改动相关的用例**，用 `-run` 精确过滤并加 `-failfast`：
   - Go 后端：`go test -run "TestAIChats" ./backend -failfast`。
   - TSX headless：`go tool nsgo test -run "TestTSX/tests/app.test.tsx/<相关用例名>" -failfast`（Go 测试名中空格以下划线参与匹配，可用前缀过滤）。
   - TSX 原生界面：`go tool nsgo test -target windows -run "TestTSX/tests/app.test.tsx/<同一相关用例名>" -failfast -timeout 3m`。
2. 相关用例通过即停止；不追加无过滤的 `go test ./...`、`go tool nsgo test` 或 `go tool nsgo test -target windows`。
3. `go tool nsgo check`（类型检查）与 `go build -o foxshell.exe .`（构建）属于允许的轻量检查，可在交付前执行。
4. 定位失败时只对失败用例启用 `-screenshots`，不要对整套测试开截图。
5. 汇报验证结果时只写实际运行过的相关用例，不把“未跑全量”写成“全部通过”。

### 测试清单

Go（`go test -run <名> ./backend -failfast`）：

- `TestAIChatsRoundTripAndValidation`、`TestAIChatsEnvOverride`（对话分文件存储、明文索引、加密内容与清理）
- `TestLocalVaultKeyUsesMachineID`、`TestLocalVaultRoundTripTamperAndRejectsPlaintext`、`TestStorageFilesEncryptedAtRest`（本机数据加密、防篡改、拒绝未加密数据与五类存储文件均不落明文）
- `TestAIConfigRoundTripAndCorrupt`、`TestAIConfigEnvOverride`
- `TestSyncVersionsListAndRollbackGitHub`、`TestSyncConfigRoundTrip`、`TestSyncConfigIgnoresRetiredGitLabConfig`、`TestSyncSnapshotFilenameUsesUTCTime`、`TestSnapshotStoreSharedOperationsWithMemoryDouble`、`TestWebDAVSyncPushListPullRollbackDelete`、`TestAWSV4AuthorizationReferenceVector`、`TestS3SyncConfigRoundTrip`、`TestS3SyncPushListPullRollbackDelete`（REST GET 版本列表、按版本回撤与重新推送、配置持久化、共享快照逻辑用内存 `snapshotStore` 单测、WebDAV 集成、SigV4 官方参考向量、S3 配置与上传/分页列表/下载/回撤/删除、旧 GitLab 同步配置不再生效）
- `TestSyncConfigFingerprintOnlySyncedContent`、`TestSyncPushIfChangedSkipsUnchangedGitHub`、`TestSyncMergeThenConditionalPushSkipsUpload`、`TestWebDAVSyncPushIfChangedSkipsUnchangedSnapshots`（配置指纹只覆盖参与同步的内容并忽略元数据、本机 AI 安全设置与顶层顺序；GitHub 与快照目标在配置未变化时跳过上传，有变化才写入，强制上传始终写入，密码变更无法解密时回退上传；默认「先拉取合并再条件上传」在远端更新合并完成后同样跳过上传，本地独有改动仍上传一次）
- `TestSyncFileRecordsAppVersionAndDeviceMetadata`（`foxshell-sync.json` 信封与载荷记录应用版本、设备名称与系统平台）
- `TestSanitizersDropNonUUIDSyncedItems`、`TestStoresDeleteNonUUIDItemsFromDisk`（删除同步本地文件中的非 UUID 会话/密钥/AI 供应商并重写文件，保留外部模型 ID）
- `TestShellThemesIgnoreAccentAndFollowAppearance`、`TestDarkShellThemeMatchesXshellXTerm2`、`TestShellPaletteKeepsDirectoriesAndExecutablesDistinct`、`TestShellAccentPairUpdate`、`TestTerminalAppearanceAcceptsAndValidatesCustomSchemes`、`TestTerminalSchemeFileExportAndRead`（原生终端明暗各自固定配色、独立于应用界面；暗色匹配经典 `XTerm (2)` 的背景、文字、绿色块光标及 `ls` 等加粗输出的 16 色 ANSI 实际显示值；目录蓝与可执行文件绿在明暗模式下保持可区分且对比度足够；连接占位按钮固定单色高亮状态更新；`setTerminalAppearance` 接受完整自定义明暗方案并拒绝非法颜色/缺字段/非 16 色，失败时不部分修改生效主题）
- `TestNewAgentSessionUUID`、`TestAIChatStreamOpenCodeSessionHeader`、`TestAIChatStreamRequiresAgentSession`
- `TestClassifyCommandRisk`、`TestBuildAISystemPromptDisconnected`、`TestBuildOpenAIMessagesWithToolCalls`
- `TestAIProbeModelsAndConnection`、`TestAIProbeModelsEmptyList`
- `TestAIStreamingChatWithToolCalls`、`TestAIStreamingErrorsAndCancel`、`TestAIExecShellEnvCommandConfirmAndStop`
- `TestSessions...`、`TestKeys...`、`TestSFTP...`、`TestSync...`、`TestDialSSH...`、`TestTerminal...`

TSX（`go tool nsgo test -run "TestTSX/tests/app.test.tsx/<相关用例名>" -failfast`）：

- 会话/标签：`cold start with no saved sessions has no tab and no selection`、`adds a session and asks for its password before login`、`cancels the password dialog without connecting`、`saved sessions survive restarts without opening tabs`、`double clicking a saved session opens one independent tab each time`、`dragging tabs reorders both directions and updates the context menu`、`dragging sidebar sessions reorders within a group and persists to the sessions store`、`dragging sidebar sessions across groups changes the group and persists to the sessions store`、`dragging a folder's last session out keeps folder order stable`、`dragging sidebar sessions between ungrouped rows and named groups persists`（仅选中的会话行可拖动、拖动动画、组内排序、跨组换组与未分组根级行排序，写回加密 `sessions.json` 并在新窗口恢复，不写入 `Storage`；交错数组排序与拖走分组最后一个会话都不会改变分组标题顺序）、`sidebar groups select on click, toggle only from the arrow and are managed by right click`（分组点击选中与箭头展开收拢互不影响、右键分组重命名/删除、右键空白处或分组行新建分组与新建连接，删除分组后会话变为未分组）、`long pressing sidebar sessions and groups selects them`（长按会话行/分组行会选中对应项并互斥切换，长按分组箭头只选中不展开收拢）、`collapsed sidebar groups persist across restarts`（分组箭头收拢状态持久化）、`dragging a selected group reorders groups and persists the order`（选中分组后拖动标题调整分组顺序并持久化到 `foxshell.groups`，会话归属不变）、`dragging a selected group between two ungrouped sessions persists the root order`（分组可拖到两个未分组会话中间，根级交错顺序写入 `foxshell.rootOrder` 并在新窗口恢复，成员关系不变）、`session drag enters a group only through its interior and can leave it from outside`（只有拖进分组内部/空分组缩进占位才进入分组，拖到标题或列表外空白即移出为未分组，空分组占位随拖入消失）、`tab context menu copies a tab and closes others, left tabs and right tabs`
- SFTP：`opening SFTP for a session without a stored password asks for one first`、`SFTP reuses the session password, reports a failed login and lets the user retry`、`SFTP context menus upload, download, edit and delete files`、`transfer records point the arrow in the data-flow direction`、`SFTP opens for a session selected in the tree after a restart`
- AI：`available models scroll within settings`、`AI panel collapses, configures providers, searches models and picks the chat model`、`AI streams, runs multi-step commands and follows the active shell tab`、`AI streams partial responses before the answer completes`、`AI keeps following new replies in a long conversation after scrolling`、`AI composer sends with Enter and keeps focus for the next question`、`AI conversation messages offer copy that writes to the clipboard`、`AI reuses one OpenCode session UUID per conversation and creates a new one for a new conversation`、`copied tabs share the saved server session's AI history`、`AI renders GFM markdown replies`、`AI renders the complete last line of a long streamed report`、`AI execution settings configure max steps, dev/null handling and blacklist`、`AI dangerous commands require confirmation and never run when cancelled`、`AI stops a running command and stays usable afterwards`
- AI 多会话（新增）：`AI conversations keep independent history, drafts and round stats; new, switch and delete work`、`AI conversation history and drafts survive restarts while each launch starts fresh`、`AI replies stay in their original conversation after switching away while waiting`
- 外观/弹窗/布局：`appearance settings keep only display mode`、`terminal schemes export as portable JSON and reject invalid files`、`terminal appearance settings create, edit, copy and persist custom schemes`（终端配色 JSON 导入导出格式往返及非法文件拒绝；终端外观页内置方案只读、新建自定义并修改名称/背景/ANSI、非法色值不落盘、复制 JSON/复制方案、重启恢复及删除回退默认）、`main page follows the static HTML chrome, icons and footer menus`、`session dialog picks 所属分组 from sidebar groups and allows leaving it empty`（所属分组下拉来自已有分组、留空保存为空分组）、`key management splits into a list dialog and an add/edit dialog`、`sync page has a single save action in the settings footer`、`dialogs close with escape, submit with enter and report toast feedback`、`key login opens the saved-key picker and records the selection`、`sidebar and AI panel resizers drag and persist widths`、`left sidebar expanded state persists across restarts`、`sync settings include version management and settings include about`、`WebDAV sync lists time-named versions and allows upload, pull and delete`、`S3 sync lists time-named objects and allows upload, pull and delete`
