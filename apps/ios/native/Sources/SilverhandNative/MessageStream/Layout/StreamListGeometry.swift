import CoreGraphics
import Foundation

/// Exact vertical geometry of a stream: row heights, their prefix sums, and
/// the anchor math used to keep the reader's position stable across inserts,
/// prepends, and height changes. Pure value type; owned by the main thread.
public struct StreamListGeometry: Equatable, Sendable {
  public private(set) var ids: [String] = []
  public private(set) var heights: [CGFloat] = []
  /// `offsets[i]` is the top of row `i`; `offsets.count == ids.count + 1`.
  public private(set) var offsets: [CGFloat] = [0]
  private var indexById: [String: Int] = [:]

  public init() {}

  public init(ids: [String], heights: [CGFloat]) {
    precondition(ids.count == heights.count)
    self.ids = ids
    self.heights = heights
    rebuild()
  }

  public var count: Int { ids.count }
  public var totalHeight: CGFloat { offsets.last ?? 0 }

  public func index(of id: String) -> Int? { indexById[id] }

  public func frame(at index: Int, width: CGFloat) -> CGRect {
    CGRect(x: 0, y: offsets[index], width: width, height: heights[index])
  }

  /// First row whose bottom edge is below `y`.
  public func firstIndex(atOrBelow y: CGFloat) -> Int {
    guard !ids.isEmpty else { return 0 }
    var lo = 0
    var hi = ids.count - 1
    while lo < hi {
      let mid = (lo + hi) / 2
      if offsets[mid + 1] <= y {
        lo = mid + 1
      } else {
        hi = mid
      }
    }
    return lo
  }

  /// Indices of rows intersecting `[minY, maxY)`.
  public func indices(in minY: CGFloat, _ maxY: CGFloat) -> Range<Int> {
    guard !ids.isEmpty, maxY > minY else { return 0..<0 }
    let first = firstIndex(atOrBelow: max(0, minY))
    var last = first
    while last < ids.count && offsets[last] < maxY {
      last += 1
    }
    return first..<max(first, last)
  }

  public mutating func replace(ids: [String], heights: [CGFloat]) {
    precondition(ids.count == heights.count)
    self.ids = ids
    self.heights = heights
    rebuild()
  }

  /// Updates heights in place; returns true when anything changed.
  @discardableResult
  public mutating func setHeights(_ updates: [String: CGFloat]) -> Bool {
    var changed = false
    for (id, h) in updates {
      guard let idx = indexById[id], abs(heights[idx] - h) > 0.01 else { continue }
      heights[idx] = h
      changed = true
    }
    if changed {
      rebuildOffsets()
    }
    return changed
  }

  // MARK: Anchors

  public struct Anchor: Equatable, Sendable {
    public let id: String
    /// Distance from the viewport's top edge (content-offset space) to the row's top.
    public let offsetInViewport: CGFloat
  }

  /// The first row at or below `viewportTop` (content coordinates).
  public func anchor(viewportTop: CGFloat) -> Anchor? {
    guard !ids.isEmpty else { return nil }
    let idx = firstIndex(atOrBelow: viewportTop)
    return Anchor(id: ids[idx], offsetInViewport: offsets[idx] - viewportTop)
  }

  /// The viewport top that puts `anchor` back where it was; nil if the row is gone.
  public func viewportTop(restoring anchor: Anchor) -> CGFloat? {
    guard let idx = indexById[anchor.id] else { return nil }
    return offsets[idx] - anchor.offsetInViewport
  }

  private mutating func rebuild() {
    indexById = Dictionary(uniqueKeysWithValues: ids.enumerated().map { ($1, $0) })
    rebuildOffsets()
  }

  private mutating func rebuildOffsets() {
    var offsets = [CGFloat](repeating: 0, count: heights.count + 1)
    var acc: CGFloat = 0
    for (i, h) in heights.enumerated() {
      offsets[i] = acc
      acc += h
    }
    offsets[heights.count] = acc
    self.offsets = offsets
  }
}
