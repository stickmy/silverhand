# iOS 原生消息流设计方案（v1）

## 1. 背景与目标

`apps/ios` 目前已将聊天页外围几乎全部原生化（导航栏、Tab bar、Duo 竖向 bar、`SilverhandComposer`、picker、activity 细条、`SilverhandContextMenu`、`SilverhandImagePreview`、`SilverhandSelectionBar`、横幅、Toast、筛选 sheet、登录页），留在 `WKWebView` 中的核心区域只剩**中间的消息列表**（`MessageScroller` / `MessageList` / `MessageItem`）。

当前体验瓶颈集中在三点：
1. **键盘联动延迟**：`ComposerView` 已在 UIKit 内跟随 `keyboardLayoutGuide` 运动，但消息列表在 `WKWebView` 内等待 `metrics` 过 bridge → CSS 变量 → JS `ResizeObserver` 补偿 `scrollTop`，存在 1–3 帧延迟，且无法实现原生 Messages 级别的交互式下拉收键盘（`keyboardDismissMode = .interactive`）。
2. **长对话性能与内存**：`MessageScroller` 将整个已加载窗口（100+ 条含代码块与表格的 Markdown）挂成真实 DOM，未做 cell 复用。
3. **跨姿态一致性**：iPhone / 折叠 Duo / 展开 Duo / iPad 需要在滚动手感与视觉语言上保持一致，不能在 Duo 折叠与展开之间发生剧烈样式跳变。

### 已锁定决策

| 维度 | 决策 |
| :--- | :--- |
| **数据与逻辑归属** | Web（`@silverhand/app-ui`）继续作为唯一真相：WS 实时收敛、TanStack Query 缓存、双向分页与 `around` 跳转、已读/未读、权限、乐观发送、i18n、离屏长图导出全留在 Web。 |
| **原生覆盖范围** | **compact（iPhone / 折叠 Duo）与 wide（iPad / 展开 Duo 多 pane）共用同一套原生 `MessageStreamView`**。Tasks / Files tab、侧栏、设置页等不重叠区域维持 Web，不整端重写。 |
| **Markdown 解析归属** | **Swift 后台并发线程**使用 Apple 官方 `swift-markdown`（`cmark-gfm`）解析 Markdown 结构，配合 Swift 侧 `remark-refs` 扫描镜像与双端共享 JSON 回归用例（依据 `#3169` 实测数据）。 |
| **主题与视觉语言** | 原生消息流只实现**一套克制的 iOS 浅/深色布局**（不复刻 5 套桌面主题美术细节），宽屏时消费 Web 下发的 ~12 个语义颜色 token 以无缝贴合旁边的 Web 侧栏与 Header。 |
| **长按与文本选区** | 保持现有交互：长按直接触发 `SilverhandContextMenu`，局部选字通过菜单进入文本选区 sheet，不启用 cell 内 `UITextView.isSelectable`。 |

---

## 2. 整体架构与视图层级

### 2.1 职责切分

```text
┌──────────────────────────────────────────────────────────────────────────┐
│  @silverhand/app-ui (WKWebView — 唯一业务真相)                            │
│  WS 收敛 / TanStack Query / 分页与 around / 未读 / 权限 / 乐观态 / i18n   │
│  MessageList ──▶ NativeMessageStreamBridge (增量 diff + ResizeObserver)  │
└───────────────────────────────┬──────────────────────────▲───────────────┘
                                │ MessageStreamPatch       │ MessageStreamEvent
                                ▼ (Capacitor Bridge)       │ ({kind, key, id, ...})
┌──────────────────────────────────────────────────────────────────────────┐
│  apps/ios (UIKit — 渲染、解析、排版、滚动、键盘同帧联动)                  │
│  SilverhandNavigationController                                          │
│   ├── WKWebView (底层：侧栏 / Header / Tasks / Files / 离屏导出)          │
│   ├── messageStreams: [String: MessageStreamView]  (按 streamKey 配对)    │
│   │    ├── MessageMarkdownEngine (swift-markdown + SilverhandRefScanner) │
│   │    ├── MessageLayoutEngine   (后台并发 CoreText 预排 + 高度缓存)      │
│   │    └── UICollectionView      (cell 复用 / 反向分页锚定 / 120fps)      │
│   ├── composers: [String: ComposerView]            (同 key 一对一联动)    │
│   ├── selectionBar / pageBar / titlebar / banner / toast                 │
│   └── 独立原生 Modal/Sheet (ImagePreview / HtmlAttachmentPreview / Menu) │
└──────────────────────────────────────────────────────────────────────────┘
```

### 2.2 `SilverhandNavigationController` 视图栈顺序（从底到顶）

1. `content.view`（`WKWebView`，承载侧栏、频道 Header、Tasks/Files tab、非聊天页与离屏长图导出）。
2. `messageStreams[key]`（`MessageStreamView`）：
   - **compact**：铺满 `pageArea`，顶部与底部分别通过 `contentInset` 让出原生 `pageBar` / `PageAccessory` 与配对的 `ComposerView`（或 `SelectionBarView`）。
   - **wide（iPad / 展开 Duo）**：按 Web 下发的 `StreamFrame(left, top, width, height)` 精准贴合对应 pane 内的消息流插槽，**强制 `clipsToBounds = true`**，绝不越界覆盖侧栏、分隔条或 pane Header。
3. `composers[key]` / `selectionBar`（浮在对应消息流之上）。
4. `pageBar` / `PageAccessory` / `titlebar` / `banner` / `toast`。

### 2.3 键盘同帧联动与 `setContentScrollView`

- **配对关系**：`MessageStreamView` 与 `ComposerView` 共用同一 `streamKey`（频道为 `channelId`，Thread 为 `threadRootId`）。
- **同帧更新**：`ComposerView` 高度变化或跟随 `keyboardLayoutGuide` 上下动画时，直接在同一 UIKit 布局周期回调配对的 `MessageStreamView.updateBottomClearance(reserve:animated:)`，同步更新 `collectionView.contentInset.bottom`、`verticalScrollIndicatorInsets.bottom`，若读者原本停在底部（`atBottom == true`）则在同帧保持贴底，彻底消除 bridge 往返的 1–3 帧滞后。
- **宽屏多 pane 隔离**：沿用 `SilverhandNavigationController.editingComposer` 规则，只有当前正在编辑的那个 pane 的 `MessageStreamView` 随键盘抬起，旁边其它 pane 的消息流不动。
- **跟手收键盘**：`collectionView.keyboardDismissMode = .interactive`（配合 `ComposerView` 跟随键盘手势），向下拖拽消息流触碰输入框上沿时，输入框与键盘随手指 1:1 下滑收起。
- **iOS 26 顶部玻璃贴合**：compact 下当前活跃的 `MessageStreamView` 展示时，将其 `collectionView` 注册到 `PageHost.setContentScrollView(_:for: .top)`，让系统导航栏与顶部 edge effect 直接响应原生 `UIScrollView`，不再在 `WKWebView` 内查找最大的 `WKChildScrollView`。

---

## 3. 宽屏、Duo 与浮层遮挡治理

原生 `UIView` 始终绘制在 `WKWebView` 之上，这是宽屏与 Duo 必须前置闭合的结构性约束。

### 3.1 为什么不需要重写 Tasks / Files / 侧栏 / 搜索

逐一盘点宽屏下与消息流的关系：

| 表面 | 与消息区的位置关系 | 处理方案 |
| :--- | :--- | :--- |
| Tasks / Files tab | 与消息区互斥 | 切出 Messages tab 时 `visible = false`，直接隐藏对应 `MessageStreamView` 露出 WebView。 |
| 左侧栏（常规展开） | 与消息区并排不重叠 | `StreamFrame` 避开侧栏宽度，严格 `clipsToBounds`。 |
| 频道 Header / 底部框 | 上下并排不重叠 | `StreamFrame.top` 从 Header 下沿起算。 |
| 长按 / 右键消息菜单 | 盖在消息区上方 | 已有原生 `SilverhandContextMenu`。 |
| 图片预览 | 全屏覆盖 | 已有原生 `SilverhandImagePreview`。 |
| Dialog / Modal（成员、删除、设置等） | 全屏遮罩 | 已有 `modalScope → blocked`，`SilverhandNavigationController.applyBlocked()` 同步隐藏所有 `messageStreams`（与 `composers` 同机制）。 |
| **频道 Header 菜单 / Task 状态菜单** | **从 Header 向下压过消息区** | 统一转调现有原生 `contextMenu.show`（`UIMenu`），复用同一份 `menuSections`，不走被遮挡的 Radix Dropdown。 |
| **全局搜索弹层 / 侧栏 peek 浮层 / 其余 Radix Popover** | **压过消息区** | 引入轻量的 `streamCoverScope`（区分于 `modalScope`：不隐藏原生顶部 bar，仅通知被覆盖的 `MessageStreamView` 暂时让位或隐藏）。 |

### 3.2 侧滑返回、分隔条拖拽与 Duo 折叠切换

- **Compact 侧滑返回（Web `PageStack`）**：复用现有 `pageBarBackProgress(progress)` 通道，在 `SilverhandNavigationController` 内同步调用活跃 `MessageStreamView.setBackProgress(progress)`，实时施加 `transform.translationX`（与 `ComposerView.setBackProgress` 同帧），避免侧滑时原生列表定在原地。
- **宽屏拖分隔条改宽**：Web `ResizeObserver` 推送新 `StreamFrame`；原生更新 frame 时通过 `CATransaction.setDisableActions(true)` 禁用隐式动画，宽度变化后从布局缓存按新宽度重算并恢复当前阅读锚点。
- **Duo 折叠 ↔ 展开**：与 `composers` 相同，`messageStreams` 不在 `native.reset`（compact/regular 切换触发）时销毁，只在 `sessionInvalidated` 或显式 `remove(key)` 时清理，保证展开/折叠不断流、不丢滚动位置。
- **主题无缝衔接**：Web 每次主题切换或初始化时，从 `getComputedStyle(document.documentElement)` 读取 ~12 个语义色值并随 `palette` 下发给原生，使宽屏下消息流与旁边 Web 侧栏、Header 之间无色差接缝。

---

## 4. Bridge 协议契约（`@silverhand/client`）

遵循 `packages/client/src/platform/types.ts` 现有风格，新增 `MessageStreamCapability` 与 `HtmlPreviewCapability`（或扩展 `FilesCapability`）。

### 4.1 增量同步协议（Web → Native）

每次窗口更新只传**完整顺序 ID 数组 + 新增/变更行（`upserts`）+ 删除 ID（`removes`）**，绝不重复传输未变更的消息。

```ts
export interface StreamFrame {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MessageStreamPalette {
  dark: boolean;
  /** Hex / rgba colors sampled from active CSS tokens for seamless wide-screen seams. */
  background: string;
  elevated: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  ownBubble: string;
  ownText: string;
  otherSurface: string;
  accent: string;
  danger: string;
  highlightFlash: string;
}

export type StreamScrollCommand =
  | { kind: "bottom"; animated: boolean }
  | { kind: "row"; id: string; align: "start" | "center"; flash?: boolean };

export interface MessageStreamSync {
  key: string;
  /** Monotonic per-stream revision; native ignores stale packets. */
  revision: number;
  /** Null in compact layout (fills pageArea); pane-relative rect in wide layout. */
  frame: StreamFrame | null;
  /** False when another tab (Tasks/Files) is active or a Web cover overlaps the stream. */
  visible: boolean;
  restAt: "bottom" | "top";
  palette: MessageStreamPalette;
  /** Ordered row IDs currently in the loaded window (oldest → newest). */
  order?: string[];
  /** Rows added or whose `rowHash` changed since last acknowledged sync. */
  upserts?: StreamRowSnapshot[];
  /** Row IDs dropped from the window. */
  removes?: string[];
  scroll?: StreamScrollCommand;
  edges: {
    hasMoreBefore: boolean;
    loadingBefore: boolean;
    hasMoreAfter: boolean;
    loadingAfter: boolean;
    isAtTail: boolean;
    hasNewerLiveGap: boolean;
    jumpToLatestLabel: string;
  };
  selection?: {
    active: boolean;
    selectedIds: string[];
  };
  loading?: boolean;
  empty?: { title: string; description?: string };
}
```

### 4.2 行模型快照（`StreamRowSnapshot`）

覆盖 `packages/app-ui` 现有全部消息流元素；**所有需要 i18n 拼接的文案均由 Web 侧算好下发**，Swift 不维护第二套业务文案。

```ts
export type StreamRowSnapshot =
  | { kind: "day_divider"; id: string; label: string }
  | { kind: "unread_divider"; id: string; label: string }
  | { kind: "message"; id: string; rowHash: string; data: StreamMessageData }
  | { kind: "system_row"; id: string; rowHash: string; data: StreamSystemRowData }
  | { kind: "activity_cluster"; id: string; rowHash: string; data: StreamActivityClusterData };

export interface StreamMessageData {
  messageId: string;
  /** Optimistic client id when pending/failed. */
  clientId?: string;
  state: "committed" | "pending" | "failed";
  failedLabel?: string;
  retryLabel?: string;
  isOwn: boolean;
  /** Consecutive message from same author within grouping window. */
  grouped: boolean;
  author: {
    kind: "human" | "agent" | "system";
    id: string;
    handle: string;
    displayName: string;
    /** API path or stable asset key; native fetches via ClientSession + disk cache. */
    avatarPath?: string;
    /** Fallback initials / runtime icon key when no avatar image exists. */
    fallbackGlyph?: string;
  };
  timeLabel: string;
  editedLabel?: string;
  /** Raw Markdown source parsed in Swift background queue via swift-markdown. */
  content: string;
  /** Whether `#123` bare task refs resolve as chips or stay literal. */
  taskReferences: "resolve" | "raw";
  /** Tiny per-message entity resolution map for chips inside `content`. */
  refs: StreamMessageRefs;
  attachments?: StreamAttachmentItem[];
  reactions?: Array<{ emoji: string; count: number; reacted: boolean }>;
  linkedTask?: {
    id: string;
    number: number;
    title: string;
    status: string;
    statusColor: string;
    assigneeName?: string;
    canMutate: boolean;
  };
  options?: {
    multi: boolean;
    disabled: boolean;
    items: Array<{ id: string; label: string; selected: boolean; count?: number }>;
    submitLabel?: string;
    withdrawLabel?: string;
    canWithdraw: boolean;
  };
  threadSummary?: {
    rootMessageId: string;
    countLabel: string;
    lastReplyLabel?: string;
    unread: boolean;
    participantAvatarPaths: string[];
  };
  replyPreview?: {
    authorName: string;
    excerpt: string;
    targetMessageId: string;
  };
}

export interface StreamMessageRefs {
  mentions?: Record<string, { kind: "human" | "agent"; id: string; label: string }>;
  channels?: Record<string, { id: string; title: string }>;
  conversations?: Record<string, { id: string; title: string }>;
  tasks?: Record<string, { id: string; number: number; title: string; status: string; statusColor: string }>;
}

export interface StreamAttachmentItem {
  id: string;
  kind: "image" | "html" | "file";
  filename: string;
  sizeLabel: string;
  mimeType?: string;
  width?: number;
  height?: number;
  /** Relative API download path; native fetches via ClientSession without base64 over bridge. */
  downloadPath: string;
}

export interface StreamSystemSegment {
  text: string;
  tone?: "muted" | "primary" | "badge";
  badgeColor?: string;
  action?:
    | { kind: "task"; id: string }
    | { kind: "message"; id: string }
    | { kind: "channel"; id: string }
    | { kind: "conversation"; id: string }
    | { kind: "author"; authorKind: "human" | "agent"; id: string };
}

export interface StreamSystemRowData {
  layout: "inline" | "info";
  segments: StreamSystemSegment[];
  timeLabel?: string;
}

export interface StreamActivityClusterData {
  summaryLabel: string;
  expanded: boolean;
  rows: StreamSystemRowData[];
}
```

### 4.3 事件回传（Native → Web）

```ts
export type MessageStreamEvent =
  | { kind: "reachTop"; key: string }
  | { kind: "reachBottom"; key: string }
  | { kind: "atBottomChange"; key: string; atBottom: boolean }
  | { kind: "topRowChange"; key: string; rowId: string }
  | { kind: "jumpToLatest"; key: string }
  | { kind: "longPress"; key: string; messageId: string; x: number; y: number }
  | { kind: "tapAuthorName"; key: string; handle: string }
  | { kind: "tapAuthorAvatar"; key: string; authorKind: "human" | "agent"; id: string }
  | { kind: "tapRef"; key: string; refKind: "mention" | "channel" | "conv" | "task" | "locator" | "url"; id: string }
  | { kind: "tapAttachment"; key: string; messageId: string; attachmentId: string }
  | { kind: "tapReaction"; key: string; messageId: string; emoji: string }
  | { kind: "tapLinkedTask"; key: string; taskId: string }
  | { kind: "tapLinkedTaskStatus"; key: string; taskId: string; x: number; y: number }
  | { kind: "tapOption"; key: string; messageId: string; optionId: string }
  | { kind: "submitOptions"; key: string; messageId: string; optionIds: string[] }
  | { kind: "withdrawAnswer"; key: string; messageId: string }
  | { kind: "tapThreadSummary"; key: string; rootMessageId: string }
  | { kind: "tapLocateMessage"; key: string; messageId: string }
  | { kind: "toggleCluster"; key: string; clusterId: string }
  | { kind: "toggleSelect"; key: string; messageId: string }
  | { kind: "retryPending"; key: string; clientId: string }
  | { kind: "copyCode"; key: string; text: string };

export interface MessageStreamCapability {
  sync(patch: MessageStreamSync): Promise<void>;
  remove(key: string): Promise<void>;
  subscribe(handler: (event: MessageStreamEvent) => void): Promise<() => void>;
}
```

---

## 5. Swift 原生渲染、解析与并发预排引擎

代码统一组织在 `apps/ios/ios/App/App/MessageStream/` 下：

### 5.1 解析与双端一致性（`MessageMarkdownEngine` + `SilverhandRefScanner`）

1. **Markdown 结构**：引入 Apple 官方 `swift-markdown`（`0.9.0+`，底层 C `cmark-gfm`），将每条消息的 `content` 解析为有序块列表：
   - `paragraph` / `heading`（转为富文本 `NSAttributedString`，含粗/斜/删除线/行内代码/外链/行内 chip）
   - `codeBlock`（语言标签 + 轻量词法着色 + 横向滚动 + Copy 按钮）
   - `mermaidBlock`（见 §5.4）
   - `blockquote`（左侧竖线 + 嵌套块）
   - `list`（有序/无序 + 任务勾选框）
   - `table`（横向 `UIScrollView` 内嵌表格视图）
   - `thematicBreak`
2. **自定义行内语法镜像（`SilverhandRefScanner`）**：
   - 镜像 `packages/app-ui/src/features/messages/model/remark-refs.ts` 与 `reference-href.ts`（合计 450 行）的扫描规则：在非 `inlineCode` / 非 `codeBlock` / 非已有 `link` 的文本节点内识别 `@handle`、`#channel`、`#conv:<id>`、`#task:<n>`、裸 `#<n>`，以及 `<silverhand://...>` bare autolink，结合 `StreamMessageRefs` 查表生成带自定义属性与点击命中区间的 chip run。
   - **一致性守卫**：新增共享测试集 `packages/shared/fixtures/markdown-refs.json`，同时由 Vitest（`remark-refs`）与 Swift 测试（`SilverhandRefScannerTests`）断言完全一致的 token 序列，杜绝双端语法漂移。
3. **超大消息保护**：沿用 `MESSAGE_RENDER_BUDGET_BYTES` 预算，超过阈值的单条超长消息直接降级为纯文本预览 + 展开，避免巨型日志拖垮排版。

### 5.2 后台并发预排与缓存（`MessageLayoutEngine`）

- 收到 `MessageStreamSync` 的 `upserts` 后，**绝不在主线程解析或排版**：
  1. 在后台并发队列（`TaskGroup` / `DispatchQueue.concurrentPerform`）并行完成：`swift-markdown` 解析 → `SilverhandRefScanner` → 构建 `NSAttributedString` → CoreText 测量每个块的精确高度。
  2. 写入按 `(rowId, rowHash, roundedWidth, paletteHash)` 为键的 LRU 布局缓存。
  3. 回到主线程一次性应用 `UICollectionViewDiffableDataSource` 快照。
- 滚动热路径（`cellForItemAt` / `sizeForItemAt`）只做 O(1) 缓存读取与子视图复用，**0 JS、0 Bridge、0 解析、0 重复测量**。

### 5.3 滚动容器与反向分页锚定（`MessageStreamLayout`）

- 使用 UIKit `UICollectionView` + 定制布局（不使用 SwiftUI `List` / `LazyVStack`）：
  - **顶部加载旧消息（prepend）零跳动**：在 `performBatchUpdates` 前记录首个可见 item 的 `(id, offsetFromTop)`，插入旧页后同步补偿 `contentOffset.y`，视觉上完全静止。
  - **短对话对齐（`restAt`）**：`restAt == .bottom`（Channel）时通过动态顶部 inset 将短内容贴紧输入框上方；`restAt == .top`（Thread）时从顶栏下方自然向下排布。
  - **定位跳转与高亮闪烁**：收到 `scroll: { kind: "row", id, align, flash: true }` 时滚动到对应 indexPath 并执行一次短暂背景闪烁动画（对应搜索结果、`answer_to`、通知跳转）。
  - **回到底部胶囊**：`!atBottom || !edges.isAtTail` 时在输入框上方居中显示原生玻璃胶囊按钮，点击发 `jumpToLatest`（当 `!isAtTail` 时由 Web 重置到最新窗口，否则原生直接滚到底）。

### 5.4 Mermaid 图表与 HTML 附件

- **Mermaid 图表（内联直接成图）**：
  - 头部统一沿用代码块 chrome（`mermaid` 标签 + 切换「源码 / 图表」+ 复制 + 放大按钮），解析失败自动降级展示源码块。
  - **Phase 0 先做 1 天实测选型**：拿仓库真实长流程图、时序图、状态图及中文节点实测 **`lukilabs/beautiful-mermaid-swift`** 与 **`2389-research/MermaidKit`** 的排版准确度、中文宽度与包体增量。
    - 实测达标 → 直接接入纯 Swift 库原生矢量绘制（零 JS 依赖）。
    - 若中文宽度或边缘语法有明显差距 → 退回备选路径：复用 WebView 现成的 `renderMermaidSvg`（同一套 `mermaid.js` + `securityLevel: strict`）离屏输出 `@3x` PNG 存入本地缓存，原生 `MermaidBlockView` 直接显示高清图，点放大复用 `SilverhandImagePreview`。两条路对 UI 和协议完全透明。
- **HTML 附件（独立隔离 `WKWebView` 预览）**：
  - 消息流内只渲染普通原生文件卡片（文件名、大小、图标）。
  - 点击后弹出独立原生 `HtmlAttachmentPreviewController`（`pageSheet` / 全屏），内嵌独立 `WKWebView`：
    - `WKWebsiteDataStore.nonPersistent()`（零 cookie、零 storage、零主 App 凭证）；
    - `loadHTMLString(cspWrappedHtml, baseURL: nil)`（opaque origin + 复用现有 `htmlPreviewSrcDoc` CSP 规则，阻断外网与越权访问）；
    - 自带系统双指捏合缩放与原生关闭 / 分享栏。

### 5.5 媒体下载、多选与长图导出

- **头像与图片附件**：绝不经 JS bridge 传 base64。原生通过现有 `ClientSession`（复用同源鉴权、generation 丢弃与 401 处理）直接拉取图片，落入内存 `NSCache` + 磁盘 `Caches/silverhand-media/` 缓存。
- **叠放图片栈**：≥2 张图片默认按现有产品设计叠成一摞（第 2、3 张旋转垫底、角标张数），点开原地平铺 + 「收起」，点单图拉起现有 `SilverhandImagePreview`。
- **多选与保存长图**：多选模式开启时原生给消息行叠加勾选态，底栏复用现有 `SilverhandSelectionBar`；点「保存图片」回传 `save` 事件，由 Web 侧继续使用现有离屏 `message-screenshot-view` 渲染 PNG 并交原生 `previewPng` 预览分享，零重复实现。

---

## 6. 性能基线与预算（`#3169` 实测数据）

使用 500 条真实体量 Silverhand 混合样本（60% 短消息含 refs / 25% 结构化中等汇报 / 15% 含 GFM 表格与多代码块的长 Agent 报告；100 条 ≈ 111 KB UTF-8，500 条 ≈ 553 KB），在 Apple Silicon 上实测真实 `packages/app-ui` `remark` 链（Apple `jsc`）对比 Swift 6.4 Release `swift-markdown 0.9.0` + CoreText（宽度 330pt）：

| 批量 | JS `remark` 紧凑 AST → Swift（并发） | 原文 → Swift `swift-markdown`（并发） |
| :--- | :--- | :--- |
| **首屏 24 条** | 载荷 33.6KB / JS 6ms（冷 17ms）/ 解码 0.97ms / 排版 3.62ms → **~10.6ms** | 载荷 23.7KB / 解码 0.09ms / 解析 0.45ms / 解析+排版 3.62ms → **~3.8ms** |
| **一页 100 条** | 载荷 161.1KB（raw mdast 593.6KB）/ JS 20ms / 解码 4.09ms / 排版 12.90ms → **~37.0ms** | 载荷 110.6KB / 解码 0.37ms / 解析 1.60ms / 解析+排版 12.33ms → **~13.0ms** |
| **200 条大频道** | 载荷 322.3KB / JS 33ms / 解码 8.13ms / 排版 23.31ms → **~64.4ms** | 载荷 221.3KB / 解码 0.68ms / 解析 2.62ms / 解析+排版 22.59ms → **~23.8ms** |
| **500 条压力** | 载荷 805.9KB / JS 78ms / 解码 20.02ms / 排版 54.14ms → **~152.2ms** | 载荷 553.4KB / 解码 1.63ms / 解析 6.23ms / 解析+排版 53.91ms → **~56.7ms** |
| **快速滚动缓存命中** | 500 次高度查询 **0.009ms** | 500 次高度查询 **0.009ms** |

### 性能红线（验收目标）

- 快速抛滑（500 条富消息）：主线程 0 JS / 0 解析，ProMotion 稳 120fps。
- 首屏 24 条端到端上屏（真机）：< 16ms（不掉帧），主线程仅承担 `applySnapshot`。
- 翻页 100 条后台准备：主线程占用 < 4ms，prepend 锚点偏移 0pt。

---

## 7. 分阶段实施计划

### Phase 0：前置选型与双端语法基线
- 实测 `beautiful-mermaid-swift` 与 `MermaidKit` 对仓库真实 Mermaid 样本（含中文节点、长流程图）的渲染效果与包体，定案 Mermaid 实现路径。
- 建立 `packages/shared/fixtures/markdown-refs.json` 共享用例，落地 `SilverhandRefScanner` 并跑通 Vitest + `swift test` 双端一致测试。

### Phase 1：核心消息流与手感闭环（真机先验滚动与键盘）
- 在 `@silverhand/client`、`apps/ios/src/` 与 `SilverhandClientPlugin.swift` 落地 `MessageStreamCapability` 增量协议。
- 实现 `MessageStreamView`（UIKit `UICollectionView` + `MessageMarkdownEngine` + `MessageLayoutEngine` + 反向分页锚定）。
- 支持基础内容：人类/Agent 消息气泡、分组续行、日期/未读分割线、Markdown 段落/标题/列表/引用/代码块（带 Copy）/表格/行内 chip、乐观发送与失败重试、回到底部按钮。
- 接通 `SilverhandComposer` 同帧键盘联动 + `keyboardDismissMode = .interactive`、现有 `SilverhandContextMenu`（含菜单内文本选区）、compact 侧滑返回同步。
- **阶段门禁**：在真机与模拟器验证滚动帧率、跟手收键盘与双向翻页零跳动。

### Phase 2：富卡片与多媒体补齐
- 叠放图片栈（`ClientSession` 直下缓存 + 接现有 `SilverhandImagePreview`）、文件附件卡片。
- `HtmlAttachmentPreviewController`（独立隔离 `WKWebView` + CSP）。
- `MermaidBlockView`（按 Phase 0 结论落地，支持切源码 / 复制 / 放大 / 失败降级）。
- 业务卡片：Reactions 胶囊、Linked Task Card（含状态切换菜单）、Message Options（单选/多选/撤回）、Thread Replies 摘要块、引用回复预览、System Row 与可折叠 Activity Cluster。

### Phase 3：宽屏多 pane、多选与 Duo 细打磨
- 宽屏多 pane `StreamFrame` 实时同步 + `MessageStreamPalette` 语义色同步（无缝贴合 Web 侧栏与 Header）。
- 宽屏浮层治理：频道 Header 菜单与 Task 状态切换转原生 `UIMenu`；全局搜索弹层 / 侧栏 peek / 其余 Web Popover 接入 `streamCoverScope`。
- 多选勾选模式（接现有 `SilverhandSelectionBar` + Web 离屏长图导出）。
- 跳转定位闪烁（搜索 / 通知 / `answer_to`）与 iPhone Duo 折叠/展开真机回归验收。

---

## 8. 实施前待确认项

1. **iPad 接妙控键盘/触控板时的 hover 快捷操作条**：原生消息行是否只需支持右键/长按弹出 `SilverhandContextMenu`（最简洁），还是需要额外用 `UIHoverGestureRecognizer` 在原生 cell 上画桌面同款 hover 快捷条？
2. **Phase 1 开发期切换方式**：直接替换 iOS 默认消息流逐步补全，还是在 Phase 1–2 完成全部富卡片前先挂一个设置/编译开关（待 Phase 2 全功能齐备再设为默认）？
