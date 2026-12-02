import XCTest

@testable import SilverhandNative

final class StreamLayoutPlannerTests: XCTestCase {
  private let order = (0..<300).map { String($0) }

  func testFewStaleRowsAreLaidOutTogether() {
    let stale: Set<String> = ["3", "150", "299"]
    let plan = StreamLayoutPlanner.plan(
      order: order,
      isStale: { stale.contains($0) },
      hasPrevious: { _ in true },
      priority: []
    )
    XCTAssertEqual(plan, .init(rows: ["3", "150", "299"], commitEarly: false))
  }

  func testWidthChangeLaysOutTheViewportFirstAndCommitsEarly() {
    let visible = Set((280..<300).map { String($0) })
    let plan = StreamLayoutPlanner.plan(
      order: order,
      isStale: { _ in true },
      hasPrevious: { _ in true },
      priority: visible
    )
    XCTAssertEqual(plan.rows, (280..<300).map { String($0) })
    XCTAssertTrue(plan.commitEarly)
  }

  func testRowsWithNothingOnScreenAreAlwaysRequired() {
    // A prepended page has no previous layout: it cannot be deferred.
    let fresh = Set((0..<50).map { String($0) })
    let plan = StreamLayoutPlanner.plan(
      order: order,
      isStale: { _ in true },
      hasPrevious: { !fresh.contains($0) },
      priority: ["299"]
    )
    XCTAssertEqual(plan.rows, (0..<50).map { String($0) } + ["299"])
    XCTAssertTrue(plan.commitEarly)
  }

  func testOffscreenRowsFollowInBatchesWithoutEarlyCommits() {
    var stale = Set(order)
    var passes = 0
    while true {
      let plan = StreamLayoutPlanner.plan(
        order: order,
        isStale: { stale.contains($0) },
        hasPrevious: { _ in true },
        priority: [],
        eagerLimit: 24,
        batchSize: 96
      )
      if plan.rows.isEmpty {
        break
      }
      XCTAssertFalse(plan.commitEarly)
      XCTAssertLessThanOrEqual(plan.rows.count, 96)
      stale.subtract(plan.rows)
      passes += 1
    }
    XCTAssertEqual(passes, 4)
    XCTAssertTrue(stale.isEmpty)
  }

  func testNothingStaleMeansNothingToDo() {
    let plan = StreamLayoutPlanner.plan(
      order: order,
      isStale: { _ in false },
      hasPrevious: { _ in true },
      priority: Set(order)
    )
    XCTAssertEqual(plan, .none)
  }
}
