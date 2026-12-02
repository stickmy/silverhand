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
    bar.onEvent = { event in
      tapped = event["id"] as? String
    }
    XCTAssertFalse(bar.isHidden)
    button.sendActions(for: .primaryActionTriggered)
    XCTAssertEqual(tapped, "tasks")
  }

  func testEdgeSwipeHidesLiveNavigationBarAndRestoresItAfterCancelOrPop() async throws {
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    let controller = SilverhandNavigationController()
    window.rootViewController = controller
    window.isHidden = false
    defer {
      window.isHidden = true
    }
    window.layoutIfNeeded()

    let stack = try XCTUnwrap(controller.selectedViewController as? UINavigationController)
    let threadBar = PageBarState(
      title: "Thread",
      subtitle: "#general",
      titleAction: nil,
      largeTitle: false,
      back: "Back",
      actions: []
    )
    let tasks = PageBarTab(
      item: BarAction(id: "tasks", label: "Tasks", icon: "", selected: false, dot: false),
      closeLabel: nil
    )
    let channelBar = PageBarState(
      title: "general",
      subtitle: nil,
      titleAction: nil,
      largeTitle: false,
      back: "Chats",
      actions: [],
      tabs: [tasks]
    )

    controller.pageBar.state = threadBar
    controller.applyBars()
    window.layoutIfNeeded()
    CATransaction.flush()
    // Let the render server commit one frame so snapshotView(afterScreenUpdates: false) has pixels.
    try await Task.sleep(nanoseconds: 100_000_000)
    XCTAssertFalse(stack.navigationBar.isHidden)
    XCTAssertEqual(stack.navigationBar.layer.opacity, 1)

    // Cancelled swipe restores the live navigation bar via endSwipe().
    controller.setBackProgress(0.4)
    XCTAssertTrue(stack.navigationBar.isHidden)
    XCTAssertEqual(stack.navigationBar.layer.opacity, 1)
    controller.setBackProgress(nil)
    XCTAssertFalse(stack.navigationBar.isHidden)
    CATransaction.flush()
    try await Task.sleep(nanoseconds: 50_000_000)

    // Completed swipe crosses into another page's bars (fade == true) and still unhides the bar.
    controller.setBackProgress(0.6)
    XCTAssertTrue(stack.navigationBar.isHidden)
    controller.pageBar.state = channelBar
    controller.applyBars()
    window.layoutIfNeeded()
    XCTAssertFalse(stack.navigationBar.isHidden)
    XCTAssertFalse(controller.pageBar.accessory.isHidden)
  }
}
