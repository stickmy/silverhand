import CoreGraphics
import Foundation

/// Parses and lays out rows. Thread-safe: parse results are cached by
/// `(content, refs, resolveTasks)` so a reaction or reply-count change never
/// re-parses Markdown, and layouts are pure functions of their inputs.
public final class RowLayoutEngine: @unchecked Sendable {
  public struct Request: @unchecked Sendable {
    public let row: StreamRowSnapshot
    public let viewState: RowViewState

    public init(row: StreamRowSnapshot, viewState: RowViewState) {
      self.row = row
      self.viewState = viewState
    }
  }

  /// Everything shared by every row of one layout pass.
  public struct Context: @unchecked Sendable {
    public let width: CGFloat
    public let selectionActive: Bool
    public let env: StreamLayoutEnvironment
    public let copy: RowLayoutBuilder.Copy

    public init(
      width: CGFloat, selectionActive: Bool, env: StreamLayoutEnvironment,
      copy: RowLayoutBuilder.Copy
    ) {
      self.width = width
      self.selectionActive = selectionActive
      self.env = env
      self.copy = copy
    }

    /// Two contexts produce identical layouts for identical rows iff their keys match.
    public var key: ContextKey {
      ContextKey(width: width, selectionActive: selectionActive, theme: env.theme)
    }
  }

  public struct ContextKey: Hashable, Sendable {
    public let width: CGFloat
    public let selectionActive: Bool
    public let theme: StreamTheme
  }

  private struct ParseKey: Hashable {
    let content: String
    let refs: StreamMessageRefs
    let resolveTasks: Bool
  }

  private let lock = NSLock()
  private var parsed: [ParseKey: [ParsedMessageBlock]] = [:]
  private var parseOrder: [ParseKey] = []
  private let parseLimit: Int

  public init(parseLimit: Int = 1200) {
    self.parseLimit = parseLimit
  }

  public func parse(content: String, refs: StreamMessageRefs, resolveTasks: Bool)
    -> [ParsedMessageBlock]
  {
    let key = ParseKey(content: content, refs: refs, resolveTasks: resolveTasks)
    lock.lock()
    if let hit = parsed[key] {
      lock.unlock()
      return hit
    }
    lock.unlock()
    let blocks = MessageMarkdownEngine.parse(
      content: content, refs: refs, resolveTasks: resolveTasks)
    lock.lock()
    if parsed[key] == nil {
      parseOrder.append(key)
      if parseOrder.count > parseLimit {
        // FIFO eviction in chunks keeps the bookkeeping O(1) amortized.
        let drop = parseOrder.count - parseLimit + parseLimit / 4
        for evicted in parseOrder.prefix(drop) {
          parsed.removeValue(forKey: evicted)
        }
        parseOrder.removeFirst(drop)
      }
    }
    parsed[key] = blocks
    lock.unlock()
    return blocks
  }

  public func layout(_ request: Request, context: Context) -> RowLayout {
    let row = request.row
    let env = context.env
    switch row.kind {
    case .dayDivider, .unreadDivider:
      return RowLayoutBuilder.divider(
        rowId: row.id, version: row.version, label: row.label ?? "",
        unread: row.kind == .unreadDivider, width: context.width, env: env
      )
    case .message:
      guard let msg = row.message else { return placeholder(row, context) }
      let blocks = parse(
        content: msg.content, refs: msg.refs, resolveTasks: msg.taskReferences != "raw")
      return RowLayoutBuilder.message(
        rowId: row.id, version: row.version, message: msg, blocks: blocks,
        width: context.width, selectionActive: context.selectionActive,
        viewState: request.viewState, copy: context.copy, env: env
      )
    case .systemRow:
      guard let sys = row.systemRow else { return placeholder(row, context) }
      var blocks: [ParsedMessageBlock] = []
      if let card = sys.collapsibleMarkdown,
        request.viewState.systemExpanded ?? (card.defaultExpanded ?? false)
      {
        blocks = parse(
          content: card.markdown, refs: card.refs ?? StreamMessageRefs(), resolveTasks: true)
      }
      return RowLayoutBuilder.system(
        rowId: row.id, version: row.version, row: sys, collapsibleBlocks: blocks,
        width: context.width, viewState: request.viewState, env: env
      )
    case .activityCluster:
      guard let cluster = row.cluster else { return placeholder(row, context) }
      return RowLayoutBuilder.cluster(
        rowId: row.id, version: row.version, cluster: cluster, width: context.width, env: env)
    }
  }

  /// Lays out many rows concurrently. Safe to call from any thread.
  public func layoutBatch(_ requests: [Request], context: Context) -> [RowLayout] {
    guard !requests.isEmpty else { return [] }
    if requests.count == 1 {
      return [layout(requests[0], context: context)]
    }
    let results = UnsafeMutableBufferPointer<RowLayout?>.allocate(capacity: requests.count)
    results.initialize(repeating: nil)
    defer {
      results.deinitialize()
      results.deallocate()
    }
    DispatchQueue.concurrentPerform(iterations: requests.count) { idx in
      results[idx] = layout(requests[idx], context: context)
    }
    return results.map { $0! }
  }

  private func placeholder(_ row: StreamRowSnapshot, _ context: Context) -> RowLayout {
    RowLayoutBuilder.divider(
      rowId: row.id, version: row.version, label: "", unread: false, width: context.width,
      env: context.env)
  }
}
