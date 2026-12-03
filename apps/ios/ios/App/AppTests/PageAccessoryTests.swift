import SilverhandNative
import UIKit
import WebKit
import XCTest

@testable import App

@MainActor
final class PageAccessoryTests: XCTestCase {
  private func waitForTransitions(in stack: UINavigationController) async throws {
    let deadline = Date().addingTimeInterval(3.0)
    while Date() < deadline {
      if stack.transitionCoordinator == nil {
        return
      }
      try await Task.sleep(nanoseconds: 20_000_000)
    }
  }

  func testPushedSlotUsesSystemBackAndDisablesInteractivePopWhenLeaveGuarded() async throws {
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    let controller = SilverhandNavigationController(loadsWebContent: false)
    window.rootViewController = controller
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
    window.makeKeyAndVisible()
    defer {
      window.isHidden = true
    }
    window.layoutIfNeeded()

    let stack = try XCTUnwrap(controller.selectedViewController as? UINavigationController)
    let chatsBar = PageBarState(
      title: "Chats",
      subtitle: nil,
      titleAction: nil,
      largeTitle: true,
      back: nil,
      actions: []
    )
    let tasksTab = PageBarTab(
      item: BarAction(id: "tasks", label: "Tasks", icon: "", selected: false, dot: false),
      closeLabel: nil
    )
    let channelBar = PageBarState(
      title: "general",
      subtitle: "#silverhand",
      titleAction: nil,
      largeTitle: false,
      back: "Back",
      actions: [],
      tabs: [tasksTab]
    )

    controller.setPageBar(chatsBar, pageKey: "p0")
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s1",
        key: "k0",
        page: "p0",
        stack: ["p0"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: true,
        dark: false
      )
    )
    window.layoutIfNeeded()
    CATransaction.flush()
    try await Task.sleep(nanoseconds: 100_000_000)

    XCTAssertEqual(stack.viewControllers.count, 1)
    let rootSlot = try XCTUnwrap(stack.viewControllers.first as? PageSlotController)
    XCTAssertEqual(rootSlot.pageId, "p0")
    XCTAssertFalse(rootSlot.hidesBottomBarWhenPushed)
    XCTAssertEqual(stack.interactivePopGestureRecognizer?.isEnabled, false)

    // Pre-populate destination bar so push executes immediately without staging wait.
    controller.setPageBar(channelBar, pageKey: "p1")
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s1",
        key: "k1",
        page: "p1",
        stack: ["p0", "p1"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: false,
        dark: false
      )
    )
    window.layoutIfNeeded()

    XCTAssertEqual(stack.viewControllers.count, 2)
    let channelSlot = try XCTUnwrap(stack.viewControllers.last as? PageSlotController)
    XCTAssertEqual(channelSlot.pageId, "p1")
    if controller.verticalBarEdge == nil {
      XCTAssertFalse(channelSlot.hidesBottomBarWhenPushed)
      if #available(iOS 18.0, *) {
        XCTAssertTrue(controller.isTabBarHidden)
      }
      XCTAssertFalse(channelSlot.navigationItem.hidesBackButton)
      XCTAssertNil(channelSlot.navigationItem.leftBarButtonItems)
      XCTAssertEqual(stack.interactivePopGestureRecognizer?.isEnabled, true)
    } else {
      XCTAssertFalse(channelSlot.hidesBottomBarWhenPushed)
      XCTAssertTrue(channelSlot.navigationItem.hidesBackButton)
      XCTAssertEqual(stack.interactivePopGestureRecognizer?.isEnabled, false)
    }
    XCTAssertTrue(channelSlot.pageBar.accessory.superview === channelSlot.view)
    XCTAssertNotNil(rootSlot.webSnapshotView)

    var receivedEvents: [[String: Any]] = []
    controller.onPageBarEvent = { event in
      receivedEvents.append(event)
    }
    let scroll = try XCTUnwrap(
      channelSlot.pageBar.accessory.subviews.compactMap { $0 as? UIScrollView }.first
    )
    let row = try XCTUnwrap(scroll.subviews.compactMap { $0 as? UIStackView }.first)
    let tabButton = try XCTUnwrap(row.arrangedSubviews.first as? UIButton)
    tabButton.sendActions(for: .primaryActionTriggered)
    XCTAssertEqual(receivedEvents.last?["id"] as? String, "tasks")
    XCTAssertEqual(receivedEvents.last?["pageKey"] as? String, "p1")

    // Leave guard switches to JS-controlled back button and disables interactive edge pop.
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s1",
        key: "k1",
        page: "p1",
        stack: ["p0", "p1"],
        compact: true,
        leaveGuarded: true,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: false,
        dark: false
      )
    )
    XCTAssertTrue(channelSlot.navigationItem.hidesBackButton)
    if controller.verticalBarEdge == nil {
      XCTAssertEqual(channelSlot.navigationItem.leftBarButtonItems?.count, 1)
    }
    XCTAssertEqual(stack.interactivePopGestureRecognizer?.isEnabled, false)
  }

  func testDuoFoldUnfoldProjectsSingleRegularRootAndRestoresFullCompactStack() throws {
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    let controller = SilverhandNavigationController(loadsWebContent: false)
    window.rootViewController = controller
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
    window.makeKeyAndVisible()
    defer {
      window.isHidden = true
    }
    window.layoutIfNeeded()

    let stack = try XCTUnwrap(controller.selectedViewController as? UINavigationController)
    for id in ["p0", "p1", "p2"] {
      controller.setPageBar(
        PageBarState(
          title: id,
          subtitle: nil,
          titleAction: nil,
          largeTitle: id == "p0",
          back: id == "p0" ? nil : "Back",
          actions: []
        ),
        pageKey: id
      )
    }

    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-duo",
        key: "k2",
        page: "p2",
        stack: ["p0", "p1", "p2"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: false,
        dark: false
      )
    )
    let compactSlots = try XCTUnwrap(stack.viewControllers as? [PageSlotController])
    XCTAssertEqual(compactSlots.map(\.pageId), ["p0", "p1", "p2"])

    // Unfold Duo -> regular layout projects only the active page slot without destroying p0/p1.
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-duo",
        key: "k2",
        page: "p2",
        stack: ["p0", "p1", "p2"],
        compact: false,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: false,
        dark: false
      )
    )
    let unfoldedSlots = try XCTUnwrap(stack.viewControllers as? [PageSlotController])
    XCTAssertEqual(unfoldedSlots.map(\.pageId), ["p2"])
    XCTAssertTrue(unfoldedSlots.first === compactSlots.last)

    // Fold Duo -> full compact stack is restored with the exact same slot instances.
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-duo",
        key: "k2",
        page: "p2",
        stack: ["p0", "p1", "p2"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: false,
        dark: false
      )
    )
    let refoldedSlots = try XCTUnwrap(stack.viewControllers as? [PageSlotController])
    XCTAssertEqual(refoldedSlots.map(\.pageId), ["p0", "p1", "p2"])
    XCTAssertTrue(zip(compactSlots, refoldedSlots).allSatisfy { $0 === $1 })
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

  func testFourHopConversationStackPreservesSlotsOverlaysAndEmitsPopTo() async throws {
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    let navigation = SilverhandNavigationController(loadsWebContent: false)
    window.rootViewController = navigation
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
    window.isHidden = false
    defer {
      window.isHidden = true
    }
    window.layoutIfNeeded()

    let stack = try XCTUnwrap(navigation.selectedViewController as? UINavigationController)
    var intents: [[String: Any]] = []
    navigation.onIntent = { intent in
      intents.append(intent)
    }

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

    let makeBar = { (title: String, root: Bool) -> PageBarState in
      PageBarState(
        title: title,
        subtitle: nil,
        titleAction: nil,
        largeTitle: root,
        back: root ? nil : "Back",
        actions: []
      )
    }

    let makeComposer = { (key: String) -> ComposerState in
      ComposerState(
        key: key,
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
    }

    // 0. Root Chats (p0)
    navigation.setPageBar(makeBar("Chats", true), pageKey: "p0")
    navigation.syncNavigation(
      NavigationSyncInput(
        session: "s-4hop",
        key: "k0",
        page: "p0",
        stack: ["p0"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 1,
        visible: true,
        dark: false
      )
    )

    try await Task.sleep(nanoseconds: 80_000_000)
    try await waitForTransitions(in: stack)

    // 1. Push DM #1 (p1) — keeps stream + composer mounted inside slot(p1)
    let firstStreamKey = "p1::conv-1"
    let firstDraftKey = "p1::draft-1"
    XCTAssertEqual(
      navigation.applyMessageStreamLayout(
        MessageStreamLayoutState(key: firstStreamKey, frame: nil, visible: true)
      ),
      0
    )
    XCTAssertTrue(navigation.applyMessageStreamContent(makePatch(firstStreamKey, ["m1"])))
    navigation.showComposer(makeComposer(firstDraftKey))
    navigation.setPageBar(makeBar("Shannon", false), pageKey: "p1")
    navigation.syncNavigation(
      NavigationSyncInput(
        session: "s-4hop",
        key: "k1",
        page: "p1",
        stack: ["p0", "p1"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 1,
        visible: false,
        dark: false
      )
    )
    let p1Slot = navigation.slot(forPageId: "p1")
    XCTAssertTrue(navigation.messageStreams[firstStreamKey]?.superview === p1Slot.view)
    XCTAssertTrue(navigation.composers[firstDraftKey]?.superview === p1Slot.view)

    try await Task.sleep(nanoseconds: 160_000_000)
    try await waitForTransitions(in: stack)

    // 2. Push Agent Profile (p2, Web page) — DM #1 stream & composer stay live in slot(p1)!
    navigation.setPageBar(makeBar("Agent", false), pageKey: "p2")
    navigation.syncNavigation(
      NavigationSyncInput(
        session: "s-4hop",
        key: "k2",
        page: "p2",
        stack: ["p0", "p1", "p2"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 1,
        visible: false,
        dark: false
      )
    )
    try await Task.sleep(nanoseconds: 80_000_000)
    try await waitForTransitions(in: stack)
    CATransaction.flush()
    try await Task.sleep(nanoseconds: 100_000_000)
    let p2Slot = navigation.slot(forPageId: "p2")
    XCTAssertEqual(navigation.messageStreams[firstStreamKey]?.isHidden, false)
    XCTAssertNotNil(navigation.composers[firstDraftKey])

    // 3. Push DM #2 (p3) from Agent Profile — independent slot(p3) overlays, p1 untouched!
    let secondStreamKey = "p3::conv-1"
    let secondDraftKey = "p3::draft-1"
    XCTAssertEqual(
      navigation.applyMessageStreamLayout(
        MessageStreamLayoutState(key: secondStreamKey, frame: nil, visible: true)
      ),
      0
    )
    XCTAssertTrue(navigation.applyMessageStreamContent(makePatch(secondStreamKey, ["m1", "m2"])))
    navigation.showComposer(makeComposer(secondDraftKey))
    navigation.setPageBar(makeBar("Shannon", false), pageKey: "p3")
    navigation.syncNavigation(
      NavigationSyncInput(
        session: "s-4hop",
        key: "k3",
        page: "p3",
        stack: ["p0", "p1", "p2", "p3"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 1,
        visible: false,
        dark: false
      )
    )
    try await Task.sleep(nanoseconds: 160_000_000)
    try await waitForTransitions(in: stack)
    let p3Slot = navigation.slot(forPageId: "p3")
    XCTAssertEqual(stack.viewControllers.count, 4)
    XCTAssertEqual(navigation.messageStreams.count, 2)
    XCTAssertEqual(navigation.composers.count, 2)
    XCTAssertTrue(navigation.messageStreams[secondStreamKey]?.superview === p3Slot.view)
    XCTAssertTrue(navigation.composers[secondDraftKey]?.superview === p3Slot.view)
    XCTAssertNotNil(p2Slot.webSnapshotView)

    // 4. Real animated UIKit pop p3 -> p2
    _ = stack.popViewController(animated: true)
    try await Task.sleep(nanoseconds: 50_000_000)
    try await waitForTransitions(in: stack)
    XCTAssertEqual(intents.last?["kind"] as? String, "popTo")
    XCTAssertEqual(intents.last?["target"] as? String, "p2")
    navigation.removeMessageStream(key: secondStreamKey)
    navigation.removeComposer(key: secondDraftKey)

    // 5. Real animated UIKit pop p2 -> p1: DM #1 is immediately ready!
    _ = stack.popViewController(animated: true)
    try await Task.sleep(nanoseconds: 50_000_000)
    try await waitForTransitions(in: stack)
    XCTAssertEqual(intents.last?["kind"] as? String, "popTo")
    XCTAssertEqual(intents.last?["target"] as? String, "p1")
    XCTAssertEqual(navigation.messageStreams[firstStreamKey]?.isHidden, false)
    XCTAssertEqual(navigation.messageStreams[firstStreamKey]?.store.revision, 1)
    XCTAssertEqual(navigation.messageStreams[firstStreamKey]?.store.order, ["m1"])
    XCTAssertNotNil(navigation.composers[firstDraftKey])
  }

  func testAnimatedPushPopReenterKeepsInlineHomeClearanceAndNavigationBar() async throws {
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    let controller = SilverhandNavigationController(loadsWebContent: false)
    window.rootViewController = controller
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
    window.makeKeyAndVisible()
    defer {
      window.isHidden = true
    }
    window.layoutIfNeeded()

    let stack = try XCTUnwrap(controller.selectedViewController as? UINavigationController)
    let nativePopDelegate = stack.interactivePopGestureRecognizer?.delegate

    // 1. Cold launch on Chats root (p0): navigationSync arrives BEFORE setPageBar("p0").
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-anim",
        key: "k0",
        page: "p0",
        stack: ["p0"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: true,
        dark: false
      )
    )
    controller.setPageBar(
      PageBarState(
        title: "Chats",
        subtitle: nil,
        titleAction: nil,
        largeTitle: true,
        back: nil,
        actions: []
      ),
      pageKey: "p0"
    )
    window.layoutIfNeeded()

    if controller.verticalBarEdge == nil {
      if #available(iOS 18.0, *) {
        XCTAssertFalse(controller.isTabBarHidden)
      }
      // Inline root bar must NEVER publish expanded 2-row large-title height (~143pt).
      XCTAssertEqual(
        controller.lastPublishedBarBottom,
        stack.navigationBar.frame.maxY,
        accuracy: 1.0
      )
      XCTAssertLessThan(controller.lastPublishedBarBottom, 118)
    }

    // 2. Animated push Chats (p0) -> Channel (p1)
    controller.setPageBar(
      PageBarState(
        title: "general",
        subtitle: "#silverhand",
        titleAction: "Opens channel settings",
        titleIcon: .glyph(""),
        largeTitle: false,
        back: "Back",
        actions: []
      ),
      pageKey: "p1"
    )
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-anim",
        key: "k1",
        page: "p1",
        stack: ["p0", "p1"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: false,
        dark: false
      )
    )
    try await Task.sleep(nanoseconds: 550_000_000)
    window.layoutIfNeeded()

    XCTAssertEqual(stack.viewControllers.count, 2)
    XCTAssertFalse(stack.isNavigationBarHidden)
    XCTAssertFalse(stack.navigationBar.isHidden)
    // Native UIKit _UINavigationInteractiveTransition delegate must stay intact!
    XCTAssertTrue(stack.interactivePopGestureRecognizer?.delegate === nativePopDelegate)

    // 3. Real animated pop: p1 -> p0.
    // Verify `popGesture` starts enabled on `p1`, and settles disabled on `p0`.
    if controller.verticalBarEdge == nil {
      XCTAssertEqual(stack.interactivePopGestureRecognizer?.isEnabled, true)
    }
    var intents: [[String: Any]] = []
    controller.onIntent = { intent in
      intents.append(intent)
    }
    _ = stack.popViewController(animated: true)
    try await Task.sleep(nanoseconds: 50_000_000)
    try await waitForTransitions(in: stack)
    window.layoutIfNeeded()

    XCTAssertEqual(stack.viewControllers.count, 1)
    if controller.verticalBarEdge == nil {
      XCTAssertEqual(stack.interactivePopGestureRecognizer?.isEnabled, false)
      if #available(iOS 18.0, *) {
        XCTAssertFalse(controller.isTabBarHidden)
      }
    }
    XCTAssertEqual(intents.last?["kind"] as? String, "popTo")
    XCTAssertEqual(intents.last?["target"] as? String, "p0")

    let p0Slot = try XCTUnwrap(stack.topViewController as? PageSlotController)
    // Snapshot stays in place across the native pop until JS echoes `syncNavigation`,
    // preventing a mid-repaint flash on the home sidebar.
    try await Task.sleep(nanoseconds: 50_000_000)
    XCTAssertNotNil(p0Slot.webSnapshotView)

    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-anim",
        key: "k0",
        page: "p0",
        stack: ["p0"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: true,
        dark: false
      )
    )

    // 4. Re-enter Channel (p0 -> p2), even when setPageBar("p2") arrives AFTER
    // the 120ms staged push ceiling (mid-push while transitionCoordinator != nil)!
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-anim",
        key: "k2",
        page: "p2",
        stack: ["p0", "p2"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: false,
        dark: false
      )
    )
    // 4a. Cold async icon path (`p0 -> p2`): `setPageBar("p2")` arrives 70ms after
    // `syncNavigation` (within the 140ms stage ceiling), so `stagePush` holds
    // `pushViewController` until `p2` has its full glass capsules ready on frame 0!
    try await Task.sleep(nanoseconds: 70_000_000)
    XCTAssertEqual(stack.viewControllers.count, 1)
    controller.setPageBar(
      PageBarState(
        title: "general",
        subtitle: "#silverhand",
        titleAction: "Opens channel settings",
        titleIcon: .glyph(""),
        largeTitle: false,
        back: "Back",
        actions: [[BarAction(id: "more", label: "More", icon: "", selected: false, dot: false)]]
      ),
      pageKey: "p2"
    )
    // `checkStagedPushReadiness()` immediately starts the push with `titleView` already attached!
    XCTAssertEqual(stack.viewControllers.count, 2)
    try await Task.sleep(nanoseconds: 50_000_000)
    try await waitForTransitions(in: stack)
    window.layoutIfNeeded()

    XCTAssertEqual(stack.viewControllers.count, 2)
    XCTAssertFalse(stack.isNavigationBarHidden)
    XCTAssertFalse(stack.navigationBar.isHidden)
    XCTAssertEqual(stack.navigationBar.alpha, 1.0, accuracy: 0.01)
    if controller.verticalBarEdge == nil {
      XCTAssertGreaterThan(stack.navigationBar.frame.height, 36)
      XCTAssertGreaterThan(stack.navigationBar.frame.maxY, 80)
      let p2Slot = try XCTUnwrap(stack.topViewController as? PageSlotController)
      XCTAssertFalse(p2Slot.navigationItem.hidesBackButton)
      let titleView = try XCTUnwrap(p2Slot.navigationItem.titleView)
      XCTAssertTrue(titleView.isDescendant(of: stack.navigationBar))
      XCTAssertEqual(stack.interactivePopGestureRecognizer?.isEnabled, true)
    }
  }

  func testDeferredReconcileOnPreviousTabDoesNotStealWebViewAfterTabSwitch() async throws {
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    let controller = SilverhandNavigationController(loadsWebContent: false)
    window.rootViewController = controller
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
    window.makeKeyAndVisible()
    defer {
      window.isHidden = true
    }
    window.layoutIfNeeded()

    let makeBar = { (title: String, root: Bool) -> PageBarState in
      PageBarState(
        title: title,
        subtitle: nil,
        titleAction: nil,
        largeTitle: root,
        back: root ? nil : "Back",
        actions: []
      )
    }

    controller.setPageBar(makeBar("Chats", true), pageKey: "a0")
    controller.setPageBar(makeBar("Thread", false), pageKey: "a2")
    controller.setPageBar(makeBar("Activity", true), pageKey: "b0")

    // 1. Mount Tab A (`chat`) root `a0`.
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-tab-race",
        key: "k-a0",
        page: "a0",
        stack: ["a0"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: true,
        dark: false
      )
    )
    window.layoutIfNeeded()
    try await Task.sleep(nanoseconds: 50_000_000)
    let chatStack = try XCTUnwrap(controller.navigationStack(at: 0))
    let activityStack = try XCTUnwrap(controller.navigationStack(at: 1))

    // 2. Start an animated push on Tab A (`a0 -> a1` via staged readiness), then
    // queue a second stack update (`a0 -> a1 -> a2`) while Tab A's transition is active.
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-tab-race",
        key: "k-a1",
        page: "a1",
        stack: ["a0", "a1"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: false,
        dark: false
      )
    )
    controller.setPageBar(makeBar("Channel", false), pageKey: "a1")
    XCTAssertNotNil(chatStack.transitionCoordinator)

    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-tab-race",
        key: "k-a2",
        page: "a2",
        stack: ["a0", "a1", "a2"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: false,
        dark: false
      )
    )
    XCTAssertTrue(controller.hasPendingDeferredReconcile(forTab: 0))

    // 3. Before Tab A's push finishes, switch to Tab B (`activity` / `b0`).
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-tab-race",
        key: "k-b0",
        page: "b0",
        stack: ["b0"],
        compact: true,
        leaveGuarded: false,
        tab: "activity",
        blocked: false,
        modalVersion: 0,
        visible: true,
        dark: false
      )
    )
    XCTAssertEqual(controller.selectedIndex, 1)
    XCTAssertEqual(controller.currentContentHostSlot?.pageId, "b0")

    // 4. Let Tab A's transition completion run: Tab B must KEEP the shared content view!
    try await Task.sleep(nanoseconds: 550_000_000)
    try await waitForTransitions(in: chatStack)
    try await waitForTransitions(in: activityStack)
    window.layoutIfNeeded()

    XCTAssertFalse(controller.hasPendingDeferredReconcile(forTab: 0))
    XCTAssertEqual(controller.selectedIndex, 1)
    XCTAssertEqual(controller.currentContentHostSlot?.pageId, "b0")

    // 5. Switching back to Tab A restores JS's latest stack (`[a0, a1, a2]`) cleanly.
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-tab-race",
        key: "k-a2",
        page: "a2",
        stack: ["a0", "a1", "a2"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: false,
        dark: false
      )
    )
    window.layoutIfNeeded()

    let restoredChatSlots = try XCTUnwrap(chatStack.viewControllers as? [PageSlotController])
    XCTAssertEqual(restoredChatSlots.map(\.pageId), ["a0", "a1", "a2"])
    XCTAssertEqual(controller.currentContentHostSlot?.pageId, "a2")
  }

  func testCapacitorPluginBridgePreservesHomeBarsAndSecondChannelTitleCapsule() async throws {
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    let controller = SilverhandNavigationController(loadsWebContent: true)
    window.rootViewController = controller
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
    window.makeKeyAndVisible()
    defer {
      window.isHidden = true
    }
    window.layoutIfNeeded()

    let webView = try XCTUnwrap(controller.content?.webView)
    // Load an inert document on the Capacitor origin so Capacitor's `WKUserScript`
    // (`window.Capacitor.nativePromise`) is active without `main.ts` racing test calls.
    webView.stopLoading()
    _ = webView.loadHTMLString(
      "<!doctype html><html><body></body></html>",
      baseURL: URL(string: "capacitor://localhost/")
    )
    for _ in 0..<80 {
      let ready =
        (try? await webView.evaluateJavaScript(
          "typeof window.Capacitor?.nativePromise === 'function' && document.getElementById('root') === null"
        )) as? Bool
      if ready == true {
        break
      }
      try await Task.sleep(nanoseconds: 25_000_000)
    }
    if controller.presentedViewController != nil {
      controller.dismiss(animated: false)
    }

    let callPlugin = { (method: String, options: [String: Any]) async throws -> [String: Any] in
      try await webView.callAsyncJavaScript(
        "return await window.Capacitor.nativePromise('SilverhandClient', method, options)",
        arguments: ["method": method, "options": options],
        in: nil,
        contentWorld: .page
      ) as? [String: Any] ?? [:]
    }

    let stack = try XCTUnwrap(controller.selectedViewController as? UINavigationController)

    // 1. Sync Chats root (`p0`) through the real JS Capacitor bridge.
    _ = try await callPlugin(
      "navigationSync",
      [
        "session": "s-bridge",
        "key": "k0",
        "page": "p0",
        "stack": ["p0"],
        "compact": true,
        "leaveGuarded": false,
        "tab": "chat",
        "blocked": false,
        "modalVersion": 0,
        "visible": true,
        "dark": false,
      ]
    )
    _ = try await callPlugin(
      "pageBar",
      [
        "pageKey": "p0",
        "state": [
          "title": "Chats",
          "largeTitle": true,
          "actions": [],
        ],
      ]
    )
    window.layoutIfNeeded()

    XCTAssertEqual(stack.viewControllers.count, 1)
    XCTAssertFalse(stack.isNavigationBarHidden)
    if controller.verticalBarEdge == nil {
      if #available(iOS 18.0, *) {
        XCTAssertFalse(controller.isTabBarHidden)
      }
      XCTAssertEqual(stack.topViewController?.navigationItem.title, "Chats")
    }

    // 2. Entry #1 into Channel (`p0 -> p1`): `navigationSync` arrives BEFORE `pageBar`!
    _ = try await callPlugin(
      "navigationSync",
      [
        "session": "s-bridge",
        "key": "k1",
        "page": "p1",
        "stack": ["p0", "p1"],
        "compact": true,
        "leaveGuarded": false,
        "tab": "chat",
        "blocked": false,
        "modalVersion": 0,
        "visible": false,
        "dark": false,
      ]
    )
    _ = try await callPlugin(
      "pageBar",
      [
        "pageKey": "p1",
        "state": [
          "title": "general",
          "subtitle": "#silverhand",
          "titleAction": "Opens channel settings",
          "titleIcon": ["glyph": ""],
          "largeTitle": false,
          "back": "Back",
          "actions": [],
        ],
      ]
    )
    try await Task.sleep(nanoseconds: 80_000_000)
    try await waitForTransitions(in: stack)
    window.layoutIfNeeded()

    XCTAssertEqual(stack.viewControllers.count, 2)
    if controller.verticalBarEdge == nil {
      let p1TitleView = try XCTUnwrap(stack.topViewController?.navigationItem.titleView)
      XCTAssertTrue(p1TitleView.isDescendant(of: stack.navigationBar))
    }

    // 3. Pop back to Chats (`p1 -> p0`) and confirm `Chats` + Tab Bar remain visible.
    _ = stack.popViewController(animated: true)
    try await Task.sleep(nanoseconds: 80_000_000)
    try await waitForTransitions(in: stack)
    _ = try await callPlugin(
      "navigationSync",
      [
        "session": "s-bridge",
        "key": "k0",
        "page": "p0",
        "stack": ["p0"],
        "compact": true,
        "leaveGuarded": false,
        "tab": "chat",
        "blocked": false,
        "modalVersion": 0,
        "visible": true,
        "dark": false,
      ]
    )
    window.layoutIfNeeded()

    XCTAssertEqual(stack.viewControllers.count, 1)
    XCTAssertFalse(stack.isNavigationBarHidden)
    if controller.verticalBarEdge == nil {
      if #available(iOS 18.0, *) {
        XCTAssertFalse(controller.isTabBarHidden)
      }
      XCTAssertEqual(stack.topViewController?.navigationItem.title, "Chats")
    }

    // 4. Entry #2 into Channel (`p0 -> p2`) using the real warm-cache order caught in LLDB:
    //    (a) `pageBar(pageKey: "p2", nonEmpty)` arrives FIRST while stack is still `["p0"]`;
    //    (b) `pageBar(pageKey: "p1", state: null)` + `composerRemove` run `pruneUnusedSlots()`
    //        BEFORE `navigationSync` pushes `"p2"`;
    //    (c) `navigationSync(stack: ["p0", "p2"])` arrives LAST with no second `pageBar("p2")`.
    _ = try await callPlugin(
      "pageBar",
      [
        "pageKey": "p2",
        "state": [
          "title": "general",
          "subtitle": "#silverhand",
          "titleAction": "Opens channel settings",
          "titleIcon": ["glyph": ""],
          "largeTitle": false,
          "back": "Back",
          "actions": [
            [
              [
                "id": "search",
                "label": "Search",
                "icon": "magnifyingglass",
              ],
            ],
          ],
          "tabs": [
            [
              "id": "messages",
              "label": "Messages",
              "icon": "bubble.left",
              "selected": true,
            ],
          ],
        ],
      ]
    )
    _ = try await callPlugin(
      "pageBar",
      [
        "pageKey": "p1",
      ]
    )
    _ = try await callPlugin(
      "composerRemove",
      [
        "key": "p1::draft",
      ]
    )
    XCTAssertFalse(controller.hasSlot(forPageId: "p1"))
    XCTAssertTrue(controller.hasSlot(forPageId: "p2"))

    _ = try await callPlugin(
      "navigationSync",
      [
        "session": "s-bridge",
        "key": "k2",
        "page": "p2",
        "stack": ["p0", "p2"],
        "compact": true,
        "leaveGuarded": false,
        "tab": "chat",
        "blocked": false,
        "modalVersion": 0,
        "visible": false,
        "dark": false,
      ]
    )
    try await Task.sleep(nanoseconds: 80_000_000)
    try await waitForTransitions(in: stack)
    window.layoutIfNeeded()

    XCTAssertEqual(stack.viewControllers.count, 2)
    XCTAssertFalse(stack.isNavigationBarHidden)
    let p2Slot = try XCTUnwrap(stack.topViewController as? PageSlotController)
    if controller.verticalBarEdge == nil {
      let p2TitleView = try XCTUnwrap(p2Slot.navigationItem.titleView)
      XCTAssertTrue(p2TitleView.isDescendant(of: stack.navigationBar))
      if #available(iOS 16.0, *) {
        XCTAssertFalse(p2Slot.navigationItem.trailingItemGroups.isEmpty)
      }
      XCTAssertTrue(p2Slot.pageBar.accessory.superview === p2Slot.view)
      XCTAssertGreaterThan(p2Slot.pageBar.accessory.height, 0)
    }
  }

  func testPreSyncedChannelBarSurvivesSlotPruneBindsTopScrollAndHoldsPopSnapshot() async throws {
    let scene = try XCTUnwrap(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    let controller = SilverhandNavigationController(loadsWebContent: false)
    window.rootViewController = controller
    window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
    window.makeKeyAndVisible()
    defer {
      window.isHidden = true
    }
    window.layoutIfNeeded()

    let stack = try XCTUnwrap(controller.selectedViewController as? UINavigationController)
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

    // 1. Mount Chats root (`p0`).
    controller.setPageBar(
      PageBarState(
        title: "Chats",
        subtitle: nil,
        titleAction: nil,
        largeTitle: true,
        back: nil,
        actions: []
      ),
      pageKey: "p0"
    )
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-prune-order",
        key: "k0",
        page: "p0",
        stack: ["p0"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: true,
        dark: false
      )
    )
    window.layoutIfNeeded()
    let p0Slot = controller.slot(forPageId: "p0")

    // 2. Warm channel entry (`p2`): `setPageBar("p2")` arrives BEFORE `syncNavigation`,
    // followed by `pruneUnusedSlots()` from `removeMessageStream("p1::conv")`.
    controller.setPageBar(
      PageBarState(
        title: "general",
        subtitle: "#silverhand",
        titleAction: "Opens channel settings",
        titleIcon: .glyph(""),
        largeTitle: false,
        back: "Back",
        actions: [[BarAction(id: "search", label: "Search", icon: "magnifyingglass", selected: false, dot: false)]],
        tabs: [
          PageBarTab(
            item: BarAction(id: "chat", label: "Chat", icon: "bubble.left", selected: true, dot: false),
            closeLabel: nil
          ),
        ]
      ),
      pageKey: "p2"
    )
    controller.removeMessageStream(key: "p1::conv")
    XCTAssertTrue(controller.hasSlot(forPageId: "p2"))

    let streamKey = "p2::conv"
    XCTAssertEqual(
      controller.applyMessageStreamLayout(
        MessageStreamLayoutState(key: streamKey, frame: nil, visible: true)
      ),
      0
    )
    XCTAssertTrue(controller.applyMessageStreamContent(makePatch(streamKey, ["m1"])))

    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-prune-order",
        key: "k2",
        page: "p2",
        stack: ["p0", "p2"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: false,
        dark: false
      )
    )

    let p2Slot = controller.slot(forPageId: "p2")
    let streamView = try XCTUnwrap(controller.messageStreams[streamKey])
    // `p2` pushes synchronously (`0ms` stage wait) because `pageBar` was already synced
    // and `stream.hasTheme == false` is not blocking layout!
    XCTAssertEqual(stack.viewControllers.count, 2)
    XCTAssertFalse(p2Slot.hidesBottomBarWhenPushed)
    if controller.verticalBarEdge == nil {
      if #available(iOS 18.0, *) {
        XCTAssertTrue(controller.isTabBarHidden)
      }
    }
    if #available(iOS 26.0, *) {
      // Top scroll-edge glass is bound synchronously on `performPush` (0ms delay).
      XCTAssertTrue(p2Slot.contentScrollView(for: .top) === streamView.collectionView)
    }
    try await Task.sleep(nanoseconds: 80_000_000)
    try await waitForTransitions(in: stack)
    window.layoutIfNeeded()

    if controller.verticalBarEdge == nil {
      let titleView = try XCTUnwrap(p2Slot.navigationItem.titleView)
      XCTAssertTrue(titleView.isDescendant(of: stack.navigationBar))
    }
    XCTAssertNotNil(p0Slot.webSnapshotView)

    // 3. Pop back to `p0` and echo `syncNavigation(["p0"])`: `webSnapshotView` must
    // stay mounted past 150ms (covering WebKit's ~57ms layer commit) and clear after fade.
    _ = stack.popViewController(animated: true)
    try await Task.sleep(nanoseconds: 50_000_000)
    try await waitForTransitions(in: stack)
    controller.syncNavigation(
      NavigationSyncInput(
        session: "s-prune-order",
        key: "k0",
        page: "p0",
        stack: ["p0"],
        compact: true,
        leaveGuarded: false,
        tab: "chat",
        blocked: false,
        modalVersion: 0,
        visible: true,
        dark: false
      )
    )
    try await Task.sleep(nanoseconds: 150_000_000)
    XCTAssertNotNil(p0Slot.webSnapshotView)
    XCTAssertEqual(p0Slot.webSnapshotView?.isUserInteractionEnabled, false)

    try await Task.sleep(nanoseconds: 250_000_000)
    XCTAssertNil(p0Slot.webSnapshotView)
  }
}
