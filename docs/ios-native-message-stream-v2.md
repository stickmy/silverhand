# iOS 原生消息流 v2：排版引擎与同步引擎

> 承接 [`ios-native-message-stream-v1.md`](./ios-native-message-stream-v1.md)。v1 的职责划分不变（Web 管数据、权限、导航、i18n；原生管渲染、手势、键盘同帧联动），本篇只替换两处实现：**原生排版**与 **Web→原生的同步协议**。复核依据见 #task:3180，实现见 #task:3181。

## 1. 终态约束（不变量）

1. **量高度和画文字用同一份排版结果。** 原生文本一律用 CoreText 排版：先由 `CTFramesetter` 生成 `TextLayout`，量高度和绘制都直接用它，不存在"量的时候一套、画的时候一套"的第二条路径。
2. **滚动热路径不排版。** `cellForItem` 只把已算好的 `RowLayout` 摆到视图上；不做 Markdown 解析、不构建 attributed string、不跑 Auto Layout 测量。
3. **行高是精确值，不是估算值。** 列表布局 `StreamListLayout` 用 `RowLayout.height` 前缀和定位；prepend 锚点、贴底、高度变化都按精确几何补偿，不靠多轮校正收敛。
4. **增量的生成也是增量的。** Web 只重新投影真正变了的行；每行带一个短摘要 `v`，原生凭它判断要不要重排。
5. **基线以原生确认为准。** Web 只有收到原生 ack 才推进基线；原生基线对不上（视图被重建、patch 解码失败）就回 `resync`，Web 整份重发。

## 2. 模块划分

```text
packages/app-ui  (Web)
  model/native-message-stream-projector.ts   逐行缓存、投影与摘要
  model/native-stream-sync.ts         协议引擎：layout 车道 latest-wins；content 车道有序 + ack/resync
  components/channel-view/native-message-stream.tsx      装配：数据 → 投影 → 引擎

apps/ios/native  (SilverhandNative，纯 CoreText/CoreGraphics，可 swift test)
  MessageStream/MessageStreamModels.swift    协议模型（layout / content / chrome 三段）
  MessageStream/MessageStreamStore.swift     content 基线：base/revision 校验、resync
  MessageStream/Layout/StreamTheme.swift     palette → 解析后的颜色与字体
  MessageStream/Layout/TextLayout.swift      CoreText 排版、绘制、命中测试、pill/删除线
  MessageStream/Layout/InlineTextBuilder.swift  ParsedInlineRun → CoreText attributed string
  MessageStream/Layout/BodyLayout.swift      Markdown blocks → 扁平定位元素
  MessageStream/Layout/RowLayout.swift       message / system / cluster / divider 整行布局
  MessageStream/Layout/RowLayoutEngine.swift 解析缓存 + 并发排版
  MessageStream/Layout/StreamLayoutPlanner.swift  每轮后台排哪些行：视口优先，其余分批
  MessageStream/Layout/StreamListGeometry.swift  前缀和、可见区间、锚点

apps/ios/ios/App/App  (UIKit 渲染)
  SilverhandMessageStream.swift   MessageStreamView：按精确行高提交、锚点、贴底
  SilverhandMessageLayout.swift  UICollectionViewLayout，精确高度；StreamCanvasView 绘制面（小画布直绘，大画布 CATiledLayer）
  SilverhandMessageCells.swift    哑渲染 cell：按 RowLayout 摆放
  SilverhandMessageBlocks.swift   TextLayoutView / 代码块 / 表格 / Mermaid / 附加卡片（frame 布局）
```

## 3. 同步协议（v2）

```ts
interface MessageStreamCapability {
  /** 几何车道：latest-wins，不排在 content 后面。 */
  layout(input: MessageStreamLayout): Promise<void>;
  /** 内容车道：同一时刻只有一个 patch 在途，按 ack 推进基线。 */
  sync(patch: MessageStreamSync): Promise<MessageStreamAck>;
  remove(key: string): Promise<void>;
  subscribe(handler: (event: MessageStreamEvent) => void): Promise<() => void>;
}
type MessageStreamAck = { revision: number } | { resync: true };
```

- 完整字段定义见 `packages/client/src/platform/types.ts`。布局更新传递窗格位置与可见状态。内容更新携带基线和新版本号，按需传递消息顺序、变更行、删除项、滚动命令和显示状态。基线为 0 时发送完整快照。
- 行快照里的 `rowHash`（整行 JSON）被移除，换成 `v`：用两个 32 位累加器对变更行生成 base36 摘要。
- iOS 桥把 patch 序列化成一个 JSON 字符串传过去，Swift 端只 `JSONDecoder` 解一次。
- 复制代码由原生直接写 `UIPasteboard`，再回传 `codeCopied` 事件，由 Web 弹 i18n toast。
- `resync` 分两种处理：对增量回 `resync` 表示原生丢了基线，不是故障，Web 立即重发完整快照；对完整快照回 `resync`（原生暂时没有宿主）或桥调用失败，才按 250 ms 起、最长 4 s 的指数退避重试。

## 4. 原生排版流水线

1. **content patch 到达**：store 校验 base，算出脏行；`RowLayoutEngine` 在后台并发完成解析（按 `content + refs` 缓存）和排版（按 `rowId + v + 宽度 + 主题 + 视图状态` 缓存）。
2. **提交**：`StreamLayoutPlanner` 决定每轮排哪些行。待排行不多（≤ 24）时一次排完再提交。待排行很多时，先排视口上下各一屏（贴底时是末尾两屏）、滚动命令的目标行，以及屏幕上还没有任何布局的新行，排完立即提交；其余行暂时沿用屏幕上的旧布局，之后每批 96 行在后台补排，全部完成后再提交一次，提交时保留锚点或贴底。每轮开始前重新计算视口，所以用户滚到还没补排的位置，那几行会进入下一轮的优先集合。排版期间宽度或主题再次变化，未完成的批次作废，从新视口重新开始。
3. **cell**：从已提交快照取得布局并展示。滚动不触发排版。
4. **宽度变化**（旋转、Duo / iPad 分屏拖动）：按第 2 条的视口优先规则重排，等待时间是一屏的排版量，不随已加载的历史长度增长。
5. **视图状态切换**：展开内容时只让对应行的布局失效。
6. **Mermaid**：在排版阶段由后台渲染（只渲染一次，按 `source + dark` 缓存），高度在提交前已经确定。
7. **选择模式**：进入或退出会改变内容宽度，触发全量重排（同样视口优先）；在选择模式内勾选单条，只 reconfigure 状态变化的那几行。
8. **绘制**：`StreamCanvasView` 按画布像素大小选择绘制面。位图不超过 16 MB、单边不超过 4096 px 时同步绘制到一张位图；超过时改用 `CATiledLayer`，只绘制和保留屏幕附近的分块，超长消息、超宽代码行和大表格的内存不再随内容尺寸增长。`TextLayout` 绘制时跳过裁剪区外的行，所以每个分块只付出本块内文字的绘制开销。

## 5. 删除项

- `rowHash` 字段，以及 `MessageStreamRenderCache` 以整行 JSON 为键的缓存。
- `TappableRichTextView`（UITextView + TextKit1 `RoundedPillLayoutManager`）、`MessageAttributedBuilder` 这套 UIKit attributed 构建。
- `UICollectionViewCompositionalLayout` 的 `.estimated(64)` 自适应高度，以及为它打的补丁：`contentSize` KVO 贴底、`scrollToBottom` 两轮校正、`relayoutVisibleCellsInPlace`。
- `SilverhandMediaCache` 里的 Mermaid 渲染（移到 package 的 `MermaidRenderCache`）。
- 选项回答、撤回在事件处理里直接调 `api` 的写法（改为复用 `use-answer-message.ts` 的同一实现）。

## 6. 风险

- **视觉一致性**：CoreText 绘制会替换 UITextView 渲染，字号、行距、pill 外观以现有常量为准，需要真机对照截图。
- **CJK 与 emoji 回退字体**：CoreText 会自动做字体回退；量和画用同一个 `CTFrame`，所以两者一定一致。
- **首屏延迟**：首次窗口内有未缓存的 Mermaid 图时会推迟首次提交，按目前的使用频率可以接受。
- **分块异步绘制**：大画布的分块在后台线程绘制，快速滑进一条超长消息时，分块可能晚一两帧出现。只有超过阈值的画布走这条路径，普通消息仍然同步绘制。
- **补排期间的旧布局**：宽度变化后、补排完成前，视口外的行仍是旧宽度的布局。用户滚到这些行时，会先看到旧布局，下一轮再换成新布局。

## 7. iPhone 12 Pro 滚动对照

在同一台 iPhone 12 Pro（iOS 27.0.1）上，对照提交 `044f23c43` 和本次实现。两组均使用 Swift 优化编译、同一组 200 条本地消息。每条消息含中文、表格和代码块。每版新建三次消息流，首批数据交给原生后等到出现可见 cell，再以每秒 3,600 pt 连续滚动 6 秒。每轮记录了 83 次主线程 cell 配置。

| 指标                                    |    原实现 |  本次实现 |
| --------------------------------------- | --------: | --------: |
| 提交数据到首个可见 cell，三轮中位数     |  107.5 ms |   66.3 ms |
| 主线程 cell 配置耗时，每轮 p95 的中位数 |  14.84 ms |   1.77 ms |
| 三轮分别错过的 60 Hz 刷新周期           | 3 / 3 / 3 | 0 / 0 / 0 |

刷新周期由 CADisplayLink 相邻时间戳估算。数据反映原生消息列表在这个固定负载下的表现。网络等待、Mermaid 首次渲染、图片下载和整机 GPU 合成耗时没有纳入这组测量。

后续补齐视口优先重排与大画布分块绘制后，在同一台 iPhone 12 Pro 上补测两项：

| 场景                                                            | 全量同步重排 / 单张位图 | 视口优先 / 分块绘制 |
| --------------------------------------------------------------- | ----------------------: | ------------------: |
| 600 条已展示消息宽度从 390 pt 变到 844 pt，首屏跟随耗时（三轮） |      130 / 169 / 165 ms |     26 / 33 / 31 ms |
| 单条约 45,000 pt 超长消息上屏后的进程 `phys_footprint` 增量     |                  +78 MB |              +10 MB |
