import Foundation

/// Decides which stale rows to lay out in the next background pass.
///
/// Rows the reader can see are laid out first and committed together; the
/// rest keep their previous layout on screen (stale width or content, but
/// off screen) and are laid out afterwards in bounded batches, each pass
/// abandoning work as soon as the width or theme changes again. A width
/// change (rotation, Duo / iPad split resize) therefore costs one viewport of
/// layout before the stream follows, not the whole loaded history.
public enum StreamLayoutPlanner {
  public struct Plan: Equatable, Sendable {
    /// Rows to lay out in this pass, in display order.
    public let rows: [String]
    /// Commit as soon as this pass lands, even though stale rows remain
    /// (they keep showing their previous layout until a later pass).
    public let commitEarly: Bool

    public init(rows: [String], commitEarly: Bool) {
      self.rows = rows
      self.commitEarly = commitEarly
    }

    public static let none = Plan(rows: [], commitEarly: false)
  }

  /// - Parameters:
  ///   - order: display order.
  ///   - isStale: whether a row lacks a layout for the current context and version.
  ///   - hasPrevious: whether a row has a displayed layout it can keep meanwhile.
  ///   - priority: rows near the viewport or targeted by a pending scroll.
  ///   - eagerLimit: at or below this many stale rows, lay them all out at once.
  ///   - batchSize: the size of each background batch after the priority pass.
  public static func plan(
    order: [String],
    isStale: (String) -> Bool,
    hasPrevious: (String) -> Bool,
    priority: Set<String>,
    eagerLimit: Int = 24,
    batchSize: Int = 96
  ) -> Plan {
    let stale = order.filter(isStale)
    if stale.isEmpty {
      return .none
    }
    if stale.count <= eagerLimit {
      return Plan(rows: stale, commitEarly: false)
    }
    // Rows that must be exact before the next commit: visible ones, and new
    // rows with nothing to show yet.
    let required = stale.filter { id in
      priority.contains(id) || !hasPrevious(id)
    }
    if !required.isEmpty {
      return Plan(rows: required, commitEarly: required.count < stale.count)
    }
    return Plan(rows: Array(stale.prefix(batchSize)), commitEarly: false)
  }
}
