import SilverhandNative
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

    // Swiping back from a page with accessory tabs slides the accessory horizontally
    // with the leaving page while fading the shared navigation bar in place.
    CATransaction.flush()
    try await Task.sleep(nanoseconds: 80_000_000)
    let viewsBeforeSwipe = Set(controller.view.subviews.map(ObjectIdentifier.init))
    controller.setBackProgress(0.4)
    let swipeSnapshots = controller.view.subviews.filter {
      !viewsBeforeSwipe.contains(ObjectIdentifier($0))
    }
    XCTAssertEqual(swipeSnapshots.count, 2)
    let expectedSlideX = controller.view.bounds.width * 0.4
    XCTAssertTrue(
      swipeSnapshots.contains { abs($0.transform.tx - expectedSlideX) < 0.5 && abs($0.alpha - 1) < 0.01 }
    )
    XCTAssertTrue(
      swipeSnapshots.contains { abs($0.transform.tx) < 0.5 && abs($0.alpha - 0.6) < 0.01 }
    )
    controller.setBackProgress(nil)
  }

  func testOptimisticSwipeCommitAbsorbsJsConfirmationAndRollsBackOnDecline() throws {
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    let controller = SilverhandNavigationController()
    window.rootViewController = controller
    window.isHidden = false
    defer {
      window.isHidden = true
    }
    window.layoutIfNeeded()

    let composerState = ComposerState(
      key: "dm_leo",
      placeholder: "Message",
      enabled: true,
      canSend: false,
      sendLabel: "Send",
      addLabel: "Add",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      join: nil,
      frame: nil
    )
    controller.showComposer(composerState)
    window.layoutIfNeeded()
    let composer = try XCTUnwrap(controller.composers["dm_leo"])
    XCTAssertFalse(composer.isHidden)

    // Declined optimistic commit (`setBackProgress(nil)` before JS confirms) restores live overlays.
    controller.setBackProgress(0.35)
    controller.beginPageTransition(
      kind: "back",
      from: 0.35,
      duration: 0.25,
      optimisticSwipeCommit: true
    )
    XCTAssertTrue(composer.isHidden)
    controller.setBackProgress(nil)
    XCTAssertFalse(composer.isHidden)
    XCTAssertEqual(composer.transform, .identity)

    // Confirmed optimistic commit absorbs follow-up JS `beginPageTransition` without cancelling.
    controller.setBackProgress(0.4)
    controller.beginPageTransition(
      kind: "back",
      from: 0.4,
      duration: 0.25,
      optimisticSwipeCommit: true
    )
    XCTAssertTrue(composer.isHidden)
    controller.beginPageTransition(kind: "back", from: 0.4, duration: 0.25)
    controller.setBackProgress(nil)
    XCTAssertTrue(composer.isHidden)
  }

  func testComposerJoinCapsuleEmitsJoinAndMorphsInPlaceToCompose() throws {
    let host = UIView(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
    let area = UILayoutGuide()
    host.addLayoutGuide(area)
    NSLayoutConstraint.activate([
      area.leadingAnchor.constraint(equalTo: host.leadingAnchor),
      area.trailingAnchor.constraint(equalTo: host.trailingAnchor),
      area.topAnchor.constraint(equalTo: host.topAnchor),
      area.bottomAnchor.constraint(equalTo: host.bottomAnchor),
    ])

    let composer = ComposerView()
    var events: [[String: Any]] = []
    composer.onEvent = { event in
      events.append(event)
    }
    composer.install(in: host, area: area)

    let joinIdle = ComposerState(
      key: "ch_onboarding",
      placeholder: "",
      enabled: true,
      canSend: false,
      sendLabel: "",
      addLabel: "",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      join: ComposerJoinState(label: "Join #Onboarding", busy: false),
      frame: nil
    )
    composer.apply(joinIdle)
    host.layoutIfNeeded()

    XCTAssertFalse(composer.joinButton.isHidden)
    XCTAssertTrue(composer.joinButton.isEnabled)
    XCTAssertEqual(composer.joinButton.accessibilityLabel, "Join #Onboarding")
    XCTAssertEqual(composer.joinButton.frame, composer.bounds)
    XCTAssertEqual(composer.bounds.height, 44, accuracy: 0.5)
    XCTAssertEqual(composer.frame.midX, host.bounds.midX, accuracy: 0.5)
    XCTAssertGreaterThanOrEqual(composer.bounds.width, 136)
    XCTAssertLessThan(composer.bounds.width, 260)
    let idleJoinWidth = composer.bounds.width

    XCTAssertEqual(composer.joinButton.configuration?.background.backgroundColor, .clear)
    XCTAssertNil(composer.joinButton.configuration?.image)
    if #available(iOS 26.0, *) {
      let backdrop = try XCTUnwrap(composer.subviews.first as? UIVisualEffectView)
      let glass = try XCTUnwrap(backdrop.effect as? UIGlassEffect)
      XCTAssertTrue(glass.isInteractive)
    }
    let initialMetrics = events.last { $0["kind"] as? String == "metrics" }
    let initialReserve = try XCTUnwrap(initialMetrics?["reserve"] as? CGFloat)
    let initialRest = try XCTUnwrap(initialMetrics?["rest"] as? CGFloat)
    XCTAssertEqual(initialRest, initialReserve, accuracy: 0.5)
    XCTAssertGreaterThan(initialReserve, 44)

    composer.joinButton.sendActions(for: .primaryActionTriggered)
    let joinEvents = events.filter { $0["kind"] as? String == "join" }
    XCTAssertEqual(joinEvents.count, 1)
    XCTAssertEqual(joinEvents.first?["key"] as? String, "ch_onboarding")

    let joinBusy = ComposerState(
      key: "ch_onboarding",
      placeholder: "",
      enabled: false,
      canSend: false,
      sendLabel: "",
      addLabel: "",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      join: ComposerJoinState(label: "Joining…", busy: true),
      frame: nil
    )
    composer.apply(joinBusy)
    host.layoutIfNeeded()
    XCTAssertFalse(composer.joinButton.isEnabled)
    XCTAssertEqual(composer.joinButton.configuration?.showsActivityIndicator, true)
    XCTAssertEqual(composer.bounds.width, idleJoinWidth, accuracy: 0.5)
    XCTAssertEqual(composer.frame.midX, host.bounds.midX, accuracy: 0.5)
    composer.joinButton.sendActions(for: .primaryActionTriggered)
    XCTAssertEqual(events.filter { $0["kind"] as? String == "join" }.count, 1)

    events.removeAll()
    let composeMode = ComposerState(
      key: "ch_onboarding",
      placeholder: "Message",
      enabled: true,
      canSend: false,
      sendLabel: "Send",
      addLabel: "Add",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      join: nil,
      frame: nil
    )
    composer.apply(composeMode)
    host.layoutIfNeeded()

    XCTAssertTrue(composer.joinButton.isHidden)
    XCTAssertEqual(composer.frame.minX, 12, accuracy: 0.5)
    XCTAssertEqual(composer.bounds.width, 390 - 24, accuracy: 0.5)
    XCTAssertGreaterThan(composer.bounds.height, 50)
    if #available(iOS 26.0, *) {
      let backdrop = try XCTUnwrap(composer.subviews.first as? UIVisualEffectView)
      let glass = try XCTUnwrap(backdrop.effect as? UIGlassEffect)
      XCTAssertFalse(glass.isInteractive)
    }
    let morphedMetrics = events.last { $0["kind"] as? String == "metrics" }
    let morphedReserve = try XCTUnwrap(morphedMetrics?["reserve"] as? CGFloat)
    let morphedRest = try XCTUnwrap(morphedMetrics?["rest"] as? CGFloat)
    XCTAssertEqual(morphedRest, morphedReserve, accuracy: 0.5)
    XCTAssertEqual(
      morphedReserve - initialReserve,
      composer.bounds.height - 44,
      accuracy: 0.5
    )

    // Long channel titles clamp cleanly inside the screen's 12pt side insets.
    let longJoin = ComposerState(
      key: "ch_long",
      placeholder: "",
      enabled: true,
      canSend: false,
      sendLabel: "",
      addLabel: "",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      join: ComposerJoinState(
        label: "Join #ios-native-message-stream-dogfooding-announcements",
        busy: false
      ),
      frame: nil
    )
    composer.apply(longJoin)
    host.layoutIfNeeded()
    XCTAssertEqual(composer.frame.minX, 12, accuracy: 0.5)
    XCTAssertEqual(composer.bounds.width, 390 - 24, accuracy: 0.5)
    XCTAssertEqual(composer.bounds.height, 44, accuracy: 0.5)

    // Multi-pane frames center the compact Join pill over the pane and expand across it on join.
    let paneFrame = ComposerFrame(left: 320, width: 480, bottom: 16)
    let paneJoin = ComposerState(
      key: "ch_pane",
      placeholder: "",
      enabled: true,
      canSend: false,
      sendLabel: "",
      addLabel: "",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      join: ComposerJoinState(label: "Join #design", busy: false),
      frame: paneFrame
    )
    composer.apply(paneJoin)
    host.layoutIfNeeded()
    XCTAssertEqual(composer.frame.midX, 320 + 240, accuracy: 0.5)
    XCTAssertLessThan(composer.bounds.width, 240)
    XCTAssertEqual(composer.bounds.height, 44, accuracy: 0.5)

    let paneCompose = ComposerState(
      key: "ch_pane",
      placeholder: "Message #design",
      enabled: true,
      canSend: false,
      sendLabel: "Send",
      addLabel: "Add",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      join: nil,
      frame: paneFrame
    )
    composer.apply(paneCompose)
    host.layoutIfNeeded()
    XCTAssertEqual(composer.frame.minX, 320 + 12, accuracy: 0.5)
    XCTAssertEqual(composer.bounds.width, 480 - 24, accuracy: 0.5)
  }

  func testComposerWindowedJoinToComposeSpringMorph() async throws {
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    let root = UIViewController()
    window.rootViewController = root
    window.isHidden = false
    defer {
      window.isHidden = true
    }
    window.layoutIfNeeded()

    let host = root.view!
    let composer = ComposerView()
    composer.install(in: host, area: host.safeAreaLayoutGuide)

    let joinState = ComposerState(
      key: "ch_live",
      placeholder: "",
      enabled: true,
      canSend: false,
      sendLabel: "",
      addLabel: "",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      join: ComposerJoinState(label: "Join #Onboarding", busy: false),
      frame: nil
    )
    composer.apply(joinState)
    host.layoutIfNeeded()

    let joinWidth = composer.bounds.width
    XCTAssertEqual(composer.bounds.height, 44, accuracy: 0.5)
    XCTAssertLessThan(joinWidth, host.bounds.width - 80)

    let composeState = ComposerState(
      key: "ch_live",
      placeholder: "Message",
      enabled: true,
      canSend: false,
      sendLabel: "Send",
      addLabel: "Add",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      join: nil,
      frame: nil
    )
    composer.apply(composeState)

    let fullWidth = host.safeAreaLayoutGuide.layoutFrame.width - 24
    XCTAssertEqual(composer.bounds.width, fullWidth, accuracy: 0.5)
    XCTAssertGreaterThan(composer.bounds.height, 50)

    // Follow-up sync mid-morph must not snap crossfading state or corrupt bounds.
    let followUpCompose = ComposerState(
      key: "ch_live",
      placeholder: "Message #Onboarding",
      enabled: true,
      canSend: true,
      sendLabel: "Send",
      addLabel: "Add",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      join: nil,
      frame: nil
    )
    composer.apply(followUpCompose)
    try await Task.sleep(nanoseconds: 450_000_000)

    XCTAssertTrue(composer.joinButton.isHidden)
    XCTAssertEqual(composer.bounds.width, fullWidth, accuracy: 0.5)
  }

  func testDuplicateConversationStackFramesPreserveUnderlyingStreamOnBack() throws {
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    let navigation = SilverhandNavigationController()
    window.rootViewController = navigation
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
    window.isHidden = false
    defer {
      window.isHidden = true
    }
    window.layoutIfNeeded()

    let makePatch = { (key: String, rowIds: [String]) -> MessageStreamSync in
      let rowsPayload = rowIds.map { id in
        """
        {"kind":"day_divider","id":"\(id)","label":"\(id)","v":"\(id)"}
        """
      }.joined(separator: ",")
      let json = """
      {
        "key": "\(key)",
        "base": 0,
        "revision": 1,
        "order": [\(rowIds.map { "\"\($0)\"" }.joined(separator: ","))],
        "upserts": [\(rowsPayload)]
      }
      """
      return try! JSONDecoder().decode(MessageStreamSync.self, from: Data(json.utf8))
    }

    // 1. DM #1 mounts on page p1
    let firstKey = "p1::conv-1"
    XCTAssertEqual(
      navigation.applyMessageStreamLayout(
        MessageStreamLayoutState(key: firstKey, frame: nil, visible: true, underlay: false)
      ),
      0
    )
    XCTAssertTrue(navigation.applyMessageStreamContent(makePatch(firstKey, ["m1"])))

    // 2. Push Agent Profile -> DM #1 hides in stack
    XCTAssertEqual(
      navigation.applyMessageStreamLayout(
        MessageStreamLayoutState(key: firstKey, frame: nil, visible: false, underlay: false)
      ),
      1
    )

    // 3. Push DM #2 from Agent Profile -> mounts on page p3
    let secondKey = "p3::conv-1"
    XCTAssertEqual(
      navigation.applyMessageStreamLayout(
        MessageStreamLayoutState(key: secondKey, frame: nil, visible: true, underlay: false)
      ),
      0
    )
    XCTAssertTrue(navigation.applyMessageStreamContent(makePatch(secondKey, ["m1", "m2"])))
    XCTAssertEqual(navigation.messageStreams.count, 2)
    XCTAssertTrue(navigation.messageStreams[firstKey]?.isHidden == true)
    XCTAssertTrue(navigation.messageStreams[secondKey]?.isHidden == false)

    // 4. First Back (DM #2 -> Agent Profile) unmounts only p3::conv-1
    navigation.removeMessageStream(key: secondKey)
    XCTAssertNil(navigation.messageStreams[secondKey])
    XCTAssertNotNil(navigation.messageStreams[firstKey])
    XCTAssertEqual(navigation.messageStreams[firstKey]?.store.order, ["m1"])

    // 5. Second Back (Agent Profile -> DM #1) restores p1::conv-1 with intact revision and rows
    let restoredRevision = navigation.applyMessageStreamLayout(
      MessageStreamLayoutState(key: firstKey, frame: nil, visible: true, underlay: false)
    )
    XCTAssertEqual(restoredRevision, 1)
    XCTAssertEqual(navigation.messageStreams[firstKey]?.isHidden, false)
    XCTAssertEqual(navigation.messageStreams[firstKey]?.store.order, ["m1"])
  }
}
