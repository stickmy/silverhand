import Foundation

/// Pure incremental state store for one native message stream pane.
/// Accepts monotonic `MessageStreamSync` patches (`order + upserts + removes`)
/// and produces the current ordered `[StreamRowSnapshot]` without full resends.
public struct MessageStreamStore: Equatable, Sendable {
  public private(set) var key: String = ""
  public private(set) var revision: Int = -1
  public private(set) var frame: StreamFrame?
  public private(set) var visible: Bool = false
  public private(set) var underlay: Bool = false
  public private(set) var restAt: String = "bottom"
  public private(set) var palette: MessageStreamPalette?
  public private(set) var order: [String] = []
  public private(set) var rowsById: [String: StreamRowSnapshot] = [:]
  public private(set) var edges: StreamEdges?
  public private(set) var selection: StreamSelectionState?
  public private(set) var loading: Bool = false
  public private(set) var empty: StreamEmptyState?
  public private(set) var committedOrder: [String] = []
  public private(set) var pendingChangedRowIds: Set<String> = []
  public private(set) var pendingReconfigureAll: Bool = false
  public private(set) var pendingScrollCommand: StreamScrollCommand?

  public init() {}

  public struct ApplyOutcome: Equatable, Sendable {
    public let accepted: Bool
    public let changedRowIds: Set<String>
    public let orderChanged: Bool
    public let paletteChanged: Bool
    public let selectionChanged: Bool
    public let scrollCommand: StreamScrollCommand?
  }

  public struct PendingCommit: Equatable, Sendable {
    public let changedRowIds: Set<String>
    public let reconfigureAll: Bool
    public let scrollCommand: StreamScrollCommand?
    public let didPrepend: Bool
    public let wasEmpty: Bool
  }

  public mutating func apply(_ patch: MessageStreamSync) -> ApplyOutcome {
    if patch.key == key && patch.revision <= revision {
      return ApplyOutcome(
        accepted: false,
        changedRowIds: [],
        orderChanged: false,
        paletteChanged: false,
        selectionChanged: false,
        scrollCommand: nil
      )
    }

    let isStreamSwitch = !key.isEmpty && key != patch.key
    if isStreamSwitch {
      rowsById.removeAll(keepingCapacity: true)
      order.removeAll(keepingCapacity: true)
      committedOrder.removeAll(keepingCapacity: true)
      pendingChangedRowIds.removeAll(keepingCapacity: true)
      pendingReconfigureAll = false
      pendingScrollCommand = nil
    }

    let paletteChanged = palette != patch.palette
    let selectionChanged = selection != patch.selection

    key = patch.key
    revision = patch.revision
    frame = patch.frame
    visible = patch.visible
    underlay = patch.underlay ?? false
    restAt = patch.restAt
    palette = patch.palette
    edges = patch.edges
    selection = patch.selection
    loading = patch.loading ?? false
    empty = patch.empty

    var changedRowIds: Set<String> = []
    if let removes = patch.removes {
      for id in removes {
        if rowsById.removeValue(forKey: id) != nil {
          changedRowIds.insert(id)
        }
      }
    }

    if let upserts = patch.upserts {
      for row in upserts {
        if rowsById[row.id]?.effectiveHash != row.effectiveHash {
          changedRowIds.insert(row.id)
        }
        rowsById[row.id] = row
      }
    }

    var orderChanged = isStreamSwitch
    if let nextOrder = patch.order {
      if nextOrder != order {
        order = nextOrder
        orderChanged = true
      }
      // Drop any orphan rows no longer referenced by `order`
      let live = Set(nextOrder)
      for existingId in rowsById.keys where !live.contains(existingId) {
        rowsById.removeValue(forKey: existingId)
      }
    }

    pendingChangedRowIds.formUnion(changedRowIds)
    if paletteChanged || selectionChanged {
      pendingReconfigureAll = true
    }
    if let scroll = patch.scroll {
      pendingScrollCommand = scroll
    }

    return ApplyOutcome(
      accepted: true,
      changedRowIds: changedRowIds,
      orderChanged: orderChanged,
      paletteChanged: paletteChanged,
      selectionChanged: selectionChanged,
      scrollCommand: patch.scroll
    )
  }

  public var orderedRows: [StreamRowSnapshot] {
    order.compactMap { rowsById[$0] }
  }

  /// Live rows modified since the last committed snapshot, in display order.
  public var pendingChangedRows: [StreamRowSnapshot] {
    if pendingChangedRowIds.isEmpty { return [] }
    return order.compactMap { id in
      pendingChangedRowIds.contains(id) ? rowsById[id] : nil
    }
  }

  /// Drains accumulated dirty rows, reconfigure flags, and scroll commands once
  /// the collection view actually applies the snapshot. Keeps changes from
  /// superseded async prepare passes from being silently dropped.
  public mutating func takePendingCommit() -> PendingCommit {
    let wasEmpty = committedOrder.isEmpty
    let prevFirstId = committedOrder.first
    let didPrepend = !wasEmpty && prevFirstId != nil && order.first != prevFirstId
      && order.contains(prevFirstId!)
    let commit = PendingCommit(
      changedRowIds: pendingChangedRowIds.intersection(order),
      reconfigureAll: pendingReconfigureAll,
      scrollCommand: pendingScrollCommand,
      didPrepend: didPrepend,
      wasEmpty: wasEmpty
    )
    pendingChangedRowIds.removeAll(keepingCapacity: true)
    pendingReconfigureAll = false
    pendingScrollCommand = nil
    committedOrder = order
    return commit
  }
}
