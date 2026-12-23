import Foundation

/// Content baseline for one native message stream.
///
/// Web computes deltas against the last revision native acknowledged. A patch
/// whose `base` does not match `revision` cannot be applied (native lost its
/// state, or a previous patch failed to decode), so the store answers
/// `.resync` and Web re-sends a full snapshot (`base == 0`).
public struct MessageStreamStore: Equatable, Sendable {
  public let key: String
  public private(set) var revision: Int = 0
  public private(set) var chrome: MessageStreamChrome?
  public private(set) var order: [String] = []
  public private(set) var rowsById: [String: StreamRowSnapshot] = [:]

  /// Order last handed to the collection view.
  public private(set) var committedOrder: [String] = []
  /// Rows whose content changed since the last commit (need relayout + reconfigure).
  public private(set) var pendingChangedRowIds: Set<String> = []
  /// Rows whose selection state flipped since the last commit (reconfigure only).
  public private(set) var pendingSelectionRowIds: Set<String> = []
  /// Theme or content-width change: every row needs a new layout.
  public private(set) var pendingRelayoutAll = false
  public private(set) var pendingScrollCommand: StreamScrollCommand?

  public init(key: String) {
    self.key = key
  }

  public enum ApplyResult: Equatable, Sendable {
    case applied(changedRowIds: Set<String>, orderChanged: Bool, chromeChanged: Bool)
    case resync
  }

  public struct PendingCommit: Equatable, Sendable {
    public let changedRowIds: Set<String>
    public let selectionRowIds: Set<String>
    public let relayoutAll: Bool
    public let scrollCommand: StreamScrollCommand?
    public let wasEmpty: Bool
  }

  public var palette: MessageStreamPalette? { chrome?.palette }
  public var wallpaper: MessageStreamWallpaper? { chrome?.wallpaper }
  public var edges: StreamEdges? { chrome?.edges }
  public var selection: StreamSelectionState? { chrome?.selection }
  public var restAt: StreamRestAt { chrome?.restAt ?? .bottom }
  public var loading: Bool { chrome?.loading ?? false }
  public var empty: StreamEmptyState? { chrome?.empty }
  public var selectionActive: Bool { chrome?.selection?.active ?? false }

  public func isSelected(_ messageId: String) -> Bool {
    guard let selection = chrome?.selection, selection.active else { return false }
    return selection.selectedIds.contains(messageId)
  }

  public mutating func apply(_ patch: MessageStreamSync) -> ApplyResult {
    guard patch.key == key else { return .resync }
    let isSnapshot = patch.base == 0
    if !isSnapshot && patch.base != revision {
      return .resync
    }

    var changedRowIds: Set<String> = []
    var orderChanged = false

    if isSnapshot {
      // Full snapshot: rows absent from the snapshot are dropped; rows whose
      // version is unchanged keep their identity (and cached layout).
      let nextOrder = patch.order ?? []
      var nextRows: [String: StreamRowSnapshot] = [:]
      nextRows.reserveCapacity(nextOrder.count)
      let upsertsById = Dictionary(
        (patch.upserts ?? []).map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
      for id in nextOrder {
        if let row = upsertsById[id] {
          if rowsById[id]?.version != row.version {
            changedRowIds.insert(id)
          }
          nextRows[id] = row
        } else if let kept = rowsById[id] {
          nextRows[id] = kept
        }
      }
      orderChanged = nextOrder != order
      order = nextOrder
      rowsById = nextRows
    } else {
      for id in patch.removes ?? [] where rowsById.removeValue(forKey: id) != nil {
        changedRowIds.insert(id)
      }
      for row in patch.upserts ?? [] {
        if rowsById[row.id]?.version != row.version {
          changedRowIds.insert(row.id)
        }
        rowsById[row.id] = row
      }
      if let nextOrder = patch.order {
        if nextOrder != order {
          order = nextOrder
          orderChanged = true
        }
        let live = Set(nextOrder)
        for existingId in rowsById.keys where !live.contains(existingId) {
          rowsById.removeValue(forKey: existingId)
        }
      }
    }

    var chromeChanged = false
    if let next = patch.chrome, next != chrome {
      chromeChanged = true
      let previous = chrome
      if previous?.palette != next.palette {
        pendingRelayoutAll = true
      }
      let wasActive = previous?.selection?.active ?? false
      let isActive = next.selection?.active ?? false
      if wasActive != isActive {
        // Entering/leaving selection shifts the content column.
        pendingRelayoutAll = true
      } else if isActive {
        let before = Set(previous?.selection?.selectedIds ?? [])
        let after = Set(next.selection?.selectedIds ?? [])
        pendingSelectionRowIds.formUnion(before.symmetricDifference(after))
      }
      chrome = next
    }

    revision = patch.revision
    pendingChangedRowIds.formUnion(changedRowIds)
    if let scroll = patch.scroll {
      pendingScrollCommand = scroll
    }
    return .applied(
      changedRowIds: changedRowIds, orderChanged: orderChanged, chromeChanged: chromeChanged)
  }

  public var orderedRows: [StreamRowSnapshot] {
    order.compactMap { rowsById[$0] }
  }

  /// Live rows modified since the last commit, in display order.
  public var pendingChangedRows: [StreamRowSnapshot] {
    if pendingChangedRowIds.isEmpty {
      return []
    }
    return order.compactMap { id in
      guard pendingChangedRowIds.contains(id) else { return nil }
      return rowsById[id]
    }
  }

  /// Drains accumulated changes once the collection view applies the snapshot,
  /// so changes from a superseded async layout pass are never dropped.
  public mutating func takePendingCommit() -> PendingCommit {
    let live = Set(order)
    let commit = PendingCommit(
      changedRowIds: pendingChangedRowIds.intersection(live),
      selectionRowIds: pendingSelectionRowIds.intersection(live),
      relayoutAll: pendingRelayoutAll,
      scrollCommand: pendingScrollCommand,
      wasEmpty: committedOrder.isEmpty
    )
    pendingChangedRowIds.removeAll(keepingCapacity: true)
    pendingSelectionRowIds.removeAll(keepingCapacity: true)
    pendingRelayoutAll = false
    pendingScrollCommand = nil
    committedOrder = order
    return commit
  }
}
