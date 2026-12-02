import UIKit
import XCTest

@testable import App

@MainActor
final class PageAccessoryTests: XCTestCase {
  func testSwipeSnapshotHidesLiveTabsAndRestoresTheirActions() throws {
    let bar = PageAccessory(frame: CGRect(x: 0, y: 0, width: 390, height: PageAccessory.tabsHeight))
    let tasks = PageBarTab(
      item: BarAction(id: "tasks", label: "Tasks", icon: "", selected: false, dot: false),
      closeLabel: nil)
    bar.update(title: nil, titleButton: nil, tabs: [tasks], add: nil, enabled: true)
    bar.setSwipeHidden(true)
    XCTAssertTrue(bar.isHidden)

    // The destination can publish its tab list while the swipe snapshot is still visible.
    bar.update(title: nil, titleButton: nil, tabs: nil, add: nil, enabled: true)
    bar.update(title: nil, titleButton: nil, tabs: [tasks], add: nil, enabled: true)
    bar.setSwipeHidden(false)
    bar.layoutIfNeeded()

    let scroll = try XCTUnwrap(bar.subviews.compactMap { $0 as? UIScrollView }.first)
    let row = try XCTUnwrap(scroll.subviews.compactMap { $0 as? UIStackView }.first)
    let button = try XCTUnwrap(row.arrangedSubviews.first as? UIButton)
    var tapped: String?
    bar.onEvent = { tapped = $0["id"] as? String }
    XCTAssertFalse(bar.isHidden)
    button.sendActions(for: .primaryActionTriggered)
    XCTAssertEqual(tapped, "tasks")
  }
}
