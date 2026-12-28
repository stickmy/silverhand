import UIKit
import WebKit
import XCTest
@testable import App
@testable import SilverhandNative

@MainActor
final class PageAccessoryTests: XCTestCase {
  // MARK: - Option C NativeNavigationModel State Machine

  func testNavigationModelHandlesCommandsKeptCapAndNativeCommits() {
    var nextId = 0
    var model = NativeNavigationModel {
      nextId += 1
      return "p-\(nextId)"
    }

    let bootstrap = model.apply(
      .bootstrap(
        session: "s1",
        initialUrl: "/chat",
        initialPageId: "root-chat",
        tab: "chat",
        showsTabBar: true,
        compact: true,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )
    XCTAssertEqual(bootstrap, .reset)
    XCTAssertEqual(model.revision, 1)
    XCTAssertEqual(model.activePageId, "root-chat")
    XCTAssertEqual(model.activeStack.map(\.url), ["/chat"])
    XCTAssertFalse(model.snapshot(tabBarHeight: 80).canBack)

    // Push channel detail and overlay, then closing overlay via replace pops back.
    XCTAssertEqual(
      model.apply(.push(session: "s1", url: "/chat/c/ch-1", showsTabBar: false)),
      .push
    )
    let channelId = model.activePageId
    XCTAssertEqual(
      model.apply(.push(session: "s1", url: "/chat/c/ch-1?pane=thread:m1", showsTabBar: false)),
      .push
    )
    XCTAssertEqual(model.activeStack.count, 3)

    XCTAssertEqual(
      model.apply(.replace(session: "s1", url: "/chat/c/ch-1", showsTabBar: false)),
      .pop
    )
    XCTAssertEqual(model.activePageId, channelId)
    XCTAssertEqual(model.activeStack.count, 2)

    // Native pop commits authoritatively and increments revision.
    let revBeforeNativePop = model.revision
    XCTAssertTrue(model.commitNativePop(toPageId: "root-chat"))
    XCTAssertEqual(model.revision, revBeforeNativePop + 1)
    XCTAssertEqual(model.activePageId, "root-chat")
    XCTAssertEqual(model.activeStack.count, 1)

    // Tab switch preserves per-Tab stacks; re-tapping active Tab pops to root.
    XCTAssertEqual(
      model.apply(.push(session: "s1", url: "/chat/c/ch-2", showsTabBar: false)),
      .push
    )
    XCTAssertEqual(model.commitNativeTabSelect(index: 2), .tabSwitch)
    XCTAssertEqual(model.snapshot(tabBarHeight: 80).tab, "tasks")
    XCTAssertEqual(model.commitNativeTabSelect(index: 0), .tabSwitch)
    XCTAssertEqual(model.activeStack.count, 2)
    XCTAssertEqual(model.commitNativeTabSelect(index: 0), .pop)
    XCTAssertEqual(model.activeStack.count, 1)

    // Enforce keptPerTab = 8 cap on deep stacks.
    for i in 1...10 {
      _ = model.apply(.push(session: "s1", url: "/chat/c/ch-\(i)", showsTabBar: false))
    }
    XCTAssertEqual(model.activeStack.count, NativeNavigationModel.keptPerTab)

    // Invalidated sessions reject further commands.
    model.invalidateCurrentSession()
    XCTAssertNil(model.apply(.push(session: "s1", url: "/chat/c/after", showsTabBar: false)))
  }

  func testNavigationModelPopFallbackAndDeepLinkTabRetap() {
    var model = NativeNavigationModel()
    _ = model.apply(
      .bootstrap(
        session: "s-deep",
        initialUrl: "/chat/d/dm-1",
        initialPageId: "deep-1",
        tab: "chat",
        showsTabBar: false,
        compact: true,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )
    XCTAssertEqual(model.activeStack.map(\.url), ["/chat/d/dm-1"])

    // Re-tapping active Tab on a single-entry deep link replaces with Tab root.
    XCTAssertEqual(model.commitNativeTabSelect(index: 0), .replace)
    XCTAssertEqual(model.activeStack.map(\.url), ["/chat"])
    XCTAssertTrue(model.activeTabShowsBar)

    // Pop with fallbackUrl replaces a depth-1 entry.
    _ = model.apply(.replace(session: "s-deep", url: "/chat/d/dm-2", showsTabBar: false))
    XCTAssertEqual(
      model.apply(
        .pop(session: "s-deep", count: 1, fallbackUrl: "/chat", fallbackShowsTabBar: true)
      ),
      .replace
    )
    XCTAssertEqual(model.activeStack.map(\.url), ["/chat"])
  }

  // MARK: - Option C UIKit Host, Guards, Fold/Unfold & Causal Commit

  private func makeWindowedHost() -> (UIWindow, SilverhandNavigationController) {
    UIView.setAnimationsEnabled(false)
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
    let nav = SilverhandNavigationController(loadsWebContent: false)
    window.rootViewController = nav
    window.makeKeyAndVisible()
    nav.view.layoutIfNeeded()
    return (window, nav)
  }

  override func tearDown() {
    UIView.setAnimationsEnabled(true)
    super.tearDown()
  }

  private func makePageBarState(
    title: String,
    backLabel: String?
  ) -> PageBarState {
    PageBarState(
      title: title,
      subtitle: nil,
      titleAction: nil,
      largeTitle: backLabel == nil,
      back: backLabel,
      actions: [],
      tabs: nil,
      addTabs: nil
    )
  }

  func testCompactHorizontalStackLeaveGuardAndNativeTabBlocking() {
    let (window, nav) = makeWindowedHost()
    defer { window.isHidden = true }

    var events: [[String: Any]] = []
    nav.onNavigationEvent = { events.append($0) }

    let boot = nav.handleCommand(
      .bootstrap(
        session: "s-guard",
        initialUrl: "/chat",
        initialPageId: "home",
        tab: "chat",
        showsTabBar: true,
        compact: true,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )
    XCTAssertEqual(boot?.activePageId, "home")
    XCTAssertEqual(nav.viewControllers.count, 1)

    let pushed = nav.handleCommand(
      .push(session: "s-guard", url: "/chat/c/ch-1", showsTabBar: false)
    )
    guard let detailId = pushed?.activePageId else {
      return XCTFail("Expected pushed detail pageId")
    }
    XCTAssertEqual(nav.viewControllers.count, 2)
    nav.setPageBar(makePageBarState(title: "general", backLabel: "Back"), pageKey: detailId)

    let detailSlot = nav.viewControllers.last as? PageSlotController
    XCTAssertEqual(detailSlot?.pageId, detailId)
    XCTAssertEqual(detailSlot?.navigationItem.hidesBackButton, false)
    XCTAssertEqual(nav.interactivePopGestureRecognizer?.isEnabled, true)

    // Enabling leaveGuarded switches to custom JS back button, disables swipe-back,
    // and blocks native tab selection while emitting `backBlocked`.
    _ = nav.handleCommand(
      .updateState(
        session: "s-guard",
        compact: true,
        leaveGuarded: true,
        blocked: false,
        modalVersion: 0,
        dark: false,
        showsTabBar: false
      )
    )
    XCTAssertEqual(detailSlot?.navigationItem.hidesBackButton, true)
    XCTAssertNotNil(detailSlot?.navigationItem.leftBarButtonItems?.first)
    XCTAssertEqual(nav.interactivePopGestureRecognizer?.isEnabled, false)

    if let tasksTabVC = nav.tabController.viewControllers?[2] {
      let allowed = nav.tabBarController(nav.tabController, shouldSelect: tasksTabVC)
      XCTAssertFalse(allowed)
      XCTAssertEqual(events.last?["kind"] as? String, "backBlocked")
      XCTAssertEqual(events.last?["pageId"] as? String, detailId)
    } else {
      XCTFail("Expected tasks tab controller")
    }

    // Releasing leaveGuarded restores system back and allows native tab switch,
    // which broadcasts an authoritative `snapshot`.
    _ = nav.handleCommand(
      .updateState(
        session: "s-guard",
        compact: true,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false,
        showsTabBar: false
      )
    )
    XCTAssertEqual(detailSlot?.navigationItem.hidesBackButton, false)
    XCTAssertEqual(nav.interactivePopGestureRecognizer?.isEnabled, true)

    if let tasksTabVC = nav.tabController.viewControllers?[2] {
      let allowed = nav.tabBarController(nav.tabController, shouldSelect: tasksTabVC)
      XCTAssertTrue(allowed)
      nav.tabController.selectedViewController = tasksTabVC
      nav.tabBarController(nav.tabController, didSelect: tasksTabVC)
      XCTAssertEqual(nav.selectedTabIndex, 2)
      XCTAssertEqual(events.last?["kind"] as? String, "snapshot")
      let snap = events.last?["snapshot"] as? [String: Any]
      XCTAssertEqual(snap?["tab"] as? String, "tasks")
    }
  }

  func testDuoFoldUnfoldProjectsRegularRootAndRestoresFullCompactStack() {
    let (window, nav) = makeWindowedHost()
    defer { window.isHidden = true }

    _ = nav.handleCommand(
      .bootstrap(
        session: "s-duo",
        initialUrl: "/chat",
        initialPageId: "home",
        tab: "chat",
        showsTabBar: true,
        compact: true,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )
    let pushed = nav.handleCommand(
      .push(session: "s-duo", url: "/chat/c/ch-1", showsTabBar: false)
    )
    XCTAssertEqual(nav.viewControllers.count, 2)

    // Unfold to regular width: collapses outer stack to single tabController host.
    _ = nav.handleCommand(
      .updateState(
        session: "s-duo",
        compact: false,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false,
        showsTabBar: false
      )
    )
    XCTAssertEqual(nav.currentTopology, .regular)
    XCTAssertEqual(nav.viewControllers.count, 1)

    // Fold back to compact width: restores full 2-slot compact stack cleanly.
    _ = nav.handleCommand(
      .updateState(
        session: "s-duo",
        compact: true,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false,
        showsTabBar: false
      )
    )
    XCTAssertEqual(nav.currentTopology, .compactHorizontal)
    XCTAssertEqual(nav.viewControllers.count, 2)
    XCTAssertEqual((nav.viewControllers.last as? PageSlotController)?.pageId, pushed?.activePageId)
  }

  func testCausalDidCommitPageReleasesPendingWebCommitState() {
    let (window, nav) = makeWindowedHost()
    defer { window.isHidden = true }

    _ = nav.handleCommand(
      .bootstrap(
        session: "s-commit",
        initialUrl: "/chat",
        initialPageId: "home",
        tab: "chat",
        showsTabBar: true,
        compact: true,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )
    _ = nav.handleCommand(
      .push(session: "s-commit", url: "/chat/c/ch-1", showsTabBar: false)
    )
    let popped = nav.handleCommand(
      .pop(session: "s-commit", count: 1, fallbackUrl: nil, fallbackShowsTabBar: true)
    )
    guard let popped else {
      return XCTFail("Expected pop snapshot")
    }
    XCTAssertTrue(nav.isAwaitingWebCommit)

    // Stale revision or mismatched session is ignored.
    nav.didCommitPage(session: "wrong", revision: popped.revision, pageId: popped.activePageId)
    XCTAssertTrue(nav.isAwaitingWebCommit)
    nav.didCommitPage(session: "s-commit", revision: popped.revision - 1, pageId: popped.activePageId)
    XCTAssertTrue(nav.isAwaitingWebCommit)

    // Matching revision causally clears pending commit & snapshot handoff.
    nav.didCommitPage(session: "s-commit", revision: popped.revision, pageId: popped.activePageId)
    XCTAssertFalse(nav.isAwaitingWebCommit)
  }

  // MARK: - BarGlyphs Asset Catalog Contract & Composer Join/Compose Behavior

  func testBarGlyphsResolvesBundledAssetsAndRejectsUnknownOrRawBase64() {
    XCTAssertNotNil(BarGlyphs.image("search"))
    XCTAssertNotNil(BarGlyphs.image("bookmark"))
    XCTAssertNotNil(BarGlyphs.image("archive"))
    XCTAssertNotNil(BarGlyphs.image("hash"))
    XCTAssertNotNil(BarGlyphs.image("diagram"))
    XCTAssertNotNil(BarGlyphs.image("code"))
    XCTAssertNotNil(BarGlyphs.image("expand"))
    XCTAssertNotNil(BarGlyphs.image("copy"))
    XCTAssertNotNil(BarGlyphs.image("check"))
    XCTAssertNil(BarGlyphs.image("nonexistent-glyph-identifier"))
    // SF Symbol names and raw base64 fallbacks are intentionally removed.
    XCTAssertNil(BarGlyphs.image("magnifyingglass"))
    XCTAssertNil(BarGlyphs.image(String(repeating: "A", count: 64)))
  }

  func testComposerJoinEmitsOnceWhenIdleAndTransitionsToCompose() {
    let host = UIView(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
    let composer = ComposerView()
    var events: [[String: Any]] = []
    composer.onEvent = { events.append($0) }
    composer.install(in: host, area: host.safeAreaLayoutGuide)

    let idleJoin = ComposerState(
      key: "p1::conv-1",
      placeholder: "",
      enabled: true,
      canSend: false,
      sendLabel: "Send",
      addLabel: "Add",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      join: ComposerJoinState(label: "Join #general", busy: false),
      frame: nil
    )
    composer.apply(idleJoin)
    host.layoutIfNeeded()
    XCTAssertFalse(composer.joinButton.isHidden)
    XCTAssertTrue(composer.joinButton.isEnabled)

    composer.joinButton.sendActions(for: .primaryActionTriggered)
    let joinEvents = events.filter { $0["kind"] as? String == "join" }
    XCTAssertEqual(joinEvents.count, 1)
    XCTAssertEqual(joinEvents.first?["key"] as? String, "p1::conv-1")

    // Busy state disables further join triggers.
    let busyJoin = ComposerState(
      key: "p1::conv-1",
      placeholder: "",
      enabled: true,
      canSend: false,
      sendLabel: "Send",
      addLabel: "Add",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      join: ComposerJoinState(label: "Join #general", busy: true),
      frame: nil
    )
    composer.apply(busyJoin)
    XCTAssertFalse(composer.joinButton.isEnabled)
    composer.joinButton.sendActions(for: .primaryActionTriggered)
    XCTAssertEqual(events.filter { $0["kind"] as? String == "join" }.count, 1)

    // Transitioning to compose mode hides joinButton and publishes metrics.
    let compose = ComposerState(
      key: "p1::conv-1",
      placeholder: "Message #general",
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
    composer.apply(compose)
    host.layoutIfNeeded()
    XCTAssertTrue(composer.joinButton.isHidden)
    XCTAssertTrue(events.contains { $0["kind"] as? String == "metrics" })
  }

  func testComposerAttachmentsAdjustReserveAndPassThroughEmptySpace() {
    let host = UIView(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
    let composer = ComposerView()
    var lastMetrics: [String: Any]?
    composer.onEvent = { event in
      if event["kind"] as? String == "metrics" {
        lastMetrics = event
      }
    }
    composer.install(in: host, area: host.safeAreaLayoutGuide)

    let base = ComposerState(
      key: "p1::conv-att",
      placeholder: "Message...",
      enabled: true,
      canSend: false,
      sendLabel: "Send",
      addLabel: "Add",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      attachments: [],
      join: nil,
      frame: nil
    )
    composer.apply(base)
    host.layoutIfNeeded()
    let baseReserve = lastMetrics?["reserve"] as? CGFloat ?? 0
    XCTAssertGreaterThan(baseReserve, 0)

    let photo = ComposerAttachment(
      id: "att-1",
      filename: "photo.jpg",
      sizeLabel: "120 KB",
      label: "Image #1",
      state: .done,
      error: nil,
      preview: nil,
      isImage: true,
      canPreview: true,
      canInsertLabel: true,
      canRemove: true,
      removeLabel: "Remove attachment",
      previewLabel: "Preview image",
      insertLabel: "Insert Image #1"
    )
    let withAttachment = ComposerState(
      key: "p1::conv-att",
      placeholder: "Message...",
      enabled: true,
      canSend: true,
      sendLabel: "Send",
      addLabel: "Add",
      accessoryHeight: 0,
      add: [],
      picker: nil,
      activity: nil,
      attachments: [photo],
      join: nil,
      frame: nil
    )
    composer.apply(withAttachment)
    host.layoutIfNeeded()
    let attachedReserve = lastMetrics?["reserve"] as? CGFloat ?? 0
    XCTAssertEqual(attachedReserve - baseReserve, ComposerAttachmentTrayView.height + 8, accuracy: 0.5)

    let tray = host.subviews.compactMap { $0 as? ComposerAttachmentTrayView }.first
    XCTAssertNotNil(tray)
    XCTAssertEqual(tray?.bounds.height ?? 0, ComposerAttachmentTrayView.height, accuracy: 0.5)
    // Empty space to the right of a single chip passes touches through to the stream behind it.
    if let tray {
      XCTAssertNil(tray.hitTest(CGPoint(x: tray.bounds.width - 4, y: tray.bounds.midY), with: nil))
      XCTAssertNotNil(tray.hitTest(CGPoint(x: 24, y: tray.bounds.midY), with: nil))
    }

    composer.apply(base)
    host.layoutIfNeeded()
    let clearedReserve = lastMetrics?["reserve"] as? CGFloat ?? 0
    XCTAssertEqual(clearedReserve, baseReserve, accuracy: 0.5)
  }

  func testTabSwitchRedrawsSharedTabNavigationItemWhenRevisitingTabs() {
    let (window, nav) = makeWindowedHost()
    defer { window.isHidden = true }

    _ = nav.handleCommand(
      .bootstrap(
        session: "s-tabs",
        initialUrl: "/chat",
        initialPageId: "root-chat",
        tab: "chat",
        showsTabBar: true,
        compact: true,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )
    let tabTitles = ["Chats", "Activity", "Tasks", "Me"]
    let tabNames = ["chat", "activity", "tasks", "me"]

    // First visit populates each tab's root slot bar.
    for index in 0..<4 {
      let snap = nav.handleCommand(
        .selectTab(
          session: "s-tabs",
          tab: tabNames[index],
          rootUrl: "/\(tabNames[index])",
          rootShowsTabBar: true
        )
      )
      guard let pageId = snap?.activePageId else {
        return XCTFail("Expected pageId for tab \(tabNames[index])")
      }
      nav.setPageBar(makePageBarState(title: tabTitles[index], backLabel: nil), pageKey: pageId)
      XCTAssertEqual(nav.tabController.navigationItem.title, tabTitles[index])
    }

    // Revisiting previously drawn tabs must invalidate and redraw the shared navigationItem.
    for index in [0, 3, 1, 2, 0] {
      _ = nav.handleCommand(
        .selectTab(
          session: "s-tabs",
          tab: tabNames[index],
          rootUrl: "/\(tabNames[index])",
          rootShowsTabBar: true
        )
      )
      XCTAssertEqual(
        nav.tabController.navigationItem.title,
        tabTitles[index],
        "Expected revisiting tab \(tabNames[index]) to show \(tabTitles[index])"
      )
    }
  }

  func testNativeOpenSeedPopulatesPushedHeaderBeforeWebSync() {
    let (window, nav) = makeWindowedHost()
    defer { window.isHidden = true }

    _ = nav.handleCommand(
      .bootstrap(
        session: "s-seed",
        initialUrl: "/chat",
        initialPageId: "root-chat",
        tab: "chat",
        showsTabBar: true,
        compact: true,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )

    let seedBar = PageBarState(
      title: "ui polish",
      subtitle: nil,
      titleAction: nil,
      titleIcon: .glyph("hash"),
      largeTitle: false,
      back: "",
      actions: [],
      overflow: nil,
      tabs: nil,
      addTabs: nil
    )
    nav.seedNextPushBar(ChatListOpenSeed(conversationId: "ch-42", bar: seedBar))

    let pushed = nav.handleCommand(
      .push(session: "s-seed", url: "/workspaces/w1/channels/ch-42", showsTabBar: false)
    )
    guard let detailId = pushed?.activePageId,
      let detailSlot = nav.viewControllers.last as? PageSlotController
    else {
      return XCTFail("Expected pushed detail slot")
    }
    XCTAssertEqual(detailSlot.pageId, detailId)
    XCTAssertFalse(detailSlot.hasSyncedPageBar)
    XCTAssertNotNil(detailSlot.navigationItem.titleView)
    XCTAssertEqual(detailSlot.pageBar.state?.title, "ui polish")

    // Authoritative web pageBar sync replaces the seed cleanly.
    let authoritative = PageBarState(
      title: "ui polish renamed",
      subtitle: nil,
      titleAction: "Settings",
      titleIcon: .glyph("hash"),
      largeTitle: false,
      back: "Back",
      actions: [],
      overflow: nil,
      tabs: nil,
      addTabs: nil
    )
    nav.setPageBar(authoritative, pageKey: detailId)
    XCTAssertTrue(detailSlot.hasSyncedPageBar)
    XCTAssertEqual(detailSlot.pageBar.state?.title, "ui polish renamed")
  }

  func testStaticRoutesSeedPushedHeaderBeforeWebSync() {
    let previousLocale = NativeCopy.locale.rawValue
    defer { _ = NativeCopy.set(previousLocale) }

    let (window, nav) = makeWindowedHost()
    defer { window.isHidden = true }

    _ = NativeCopy.set("en")
    _ = nav.handleCommand(
      .bootstrap(
        session: "s-static-seed",
        initialUrl: "/chat",
        initialPageId: "root-chat",
        tab: "chat",
        showsTabBar: true,
        compact: true,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )

    let cases: [(url: String, expected: String)] = [
      ("/chat/saved", "Saved"),
      ("/chat/search", "Search"),
      ("/chat/search?q=hello&conversation=ch-1", "Search"),
    ]
    for entry in cases {
      let pushed = nav.handleCommand(
        .push(session: "s-static-seed", url: entry.url, showsTabBar: false)
      )
      guard let pageId = pushed?.activePageId,
        let slot = nav.viewControllers.last as? PageSlotController
      else {
        return XCTFail("Expected pushed slot for \(entry.url)")
      }
      XCTAssertEqual(slot.pageId, pageId)
      XCTAssertFalse(slot.hasSyncedPageBar)
      XCTAssertEqual(slot.navigationItem.title, entry.expected)
      XCTAssertEqual(slot.navigationItem.hidesBackButton, false)
      _ = nav.handleCommand(
        .pop(session: "s-static-seed", count: 1, fallbackUrl: nil, fallbackShowsTabBar: true)
      )
    }

    // Localized static route seed follows NativeCopy.locale and yields to authoritative web sync.
    _ = NativeCopy.set("zh")
    let zhSaved = nav.handleCommand(
      .push(session: "s-static-seed", url: "/chat/saved", showsTabBar: false)
    )
    guard let zhSavedId = zhSaved?.activePageId,
      let zhSavedSlot = nav.viewControllers.last as? PageSlotController
    else {
      return XCTFail("Expected pushed zh saved slot")
    }
    XCTAssertEqual(zhSavedSlot.navigationItem.title, "已收藏")
    XCTAssertFalse(zhSavedSlot.hasSyncedPageBar)

    nav.setPageBar(makePageBarState(title: "已收藏", backLabel: "返回"), pageKey: zhSavedId)
    XCTAssertTrue(zhSavedSlot.hasSyncedPageBar)
    XCTAssertEqual(zhSavedSlot.navigationItem.title, "已收藏")
    _ = nav.handleCommand(
      .pop(session: "s-static-seed", count: 1, fallbackUrl: nil, fallbackShowsTabBar: true)
    )

    // Known static settings sections seed their localized title on frame 0.
    _ = NativeCopy.set("en")
    for (url, expected) in [
      ("/settings?settingsSection=account", "Account"),
      ("/settings?settingsSection=language", "Language"),
      ("/settings?settingsSection=appearance", "Appearance"),
      ("/settings?settingsSection=connection", "Connection"),
      ("/settings?settingsSection=archived", "Archived"),
      ("/settings?settingsSection=changelog", "Changelog"),
      ("/settings?settingsSection=about", "About"),
    ] {
      _ = nav.handleCommand(
        .push(session: "s-static-seed", url: url, showsTabBar: false)
      )
      guard let slot = nav.viewControllers.last as? PageSlotController else {
        return XCTFail("Expected pushed slot for \(url)")
      }
      XCTAssertEqual(slot.navigationItem.title, expected)
      XCTAssertFalse(slot.hasSyncedPageBar)
      _ = nav.handleCommand(
        .pop(session: "s-static-seed", count: 1, fallbackUrl: nil, fallbackShowsTabBar: true)
      )
    }

    _ = NativeCopy.set("zh")
    _ = nav.handleCommand(
      .push(session: "s-static-seed", url: "/settings?settingsSection=changelog", showsTabBar: false)
    )
    if let zhChangelogSlot = nav.viewControllers.last as? PageSlotController {
      XCTAssertEqual(zhChangelogSlot.navigationItem.title, "更新日志")
      XCTAssertFalse(zhChangelogSlot.hasSyncedPageBar)
    } else {
      XCTFail("Expected pushed zh changelog slot")
    }
    _ = nav.handleCommand(
      .pop(session: "s-static-seed", count: 1, fallbackUrl: nil, fallbackShowsTabBar: true)
    )

    // Sub-routes with dynamic query/path targets or unknown sections must not be seeded.
    for unseededUrl in ["/members/agent-1", "/computers?computer=host-1", "/settings?settingsSection=unknown"] {
      _ = nav.handleCommand(
        .push(session: "s-static-seed", url: unseededUrl, showsTabBar: false)
      )
      guard let slot = nav.viewControllers.last as? PageSlotController else {
        return XCTFail("Expected pushed slot for \(unseededUrl)")
      }
      XCTAssertNil(slot.pageBar.state)
      XCTAssertNil(slot.navigationItem.title)
      _ = nav.handleCommand(
        .pop(session: "s-static-seed", count: 1, fallbackUrl: nil, fallbackShowsTabBar: true)
      )
    }
  }

  func testChatListDockedSidebarAndFoldTransition() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 1024, height: 768))
    let vc = UIViewController()
    window.rootViewController = vc
    window.makeKeyAndVisible()
    defer { window.isHidden = true }
    let host = vc.view!
    host.frame = window.bounds
    host.layoutIfNeeded()

    let list = ChatListView(key: "home::chat-list")
    list.install(in: host, aboveView: nil)
    list.setTopClearance(108)
    list.setBottomClearance(83)

    let dockedJson = """
    {
      "key": "home::chat-list",
      "visible": true,
      "dock": {
        "visible": true,
        "width": 260,
        "minWidth": 230,
        "maxWidth": 400,
        "leading": 52,
        "topInset": 0,
        "bottom": 8,
        "gap": 8,
        "inset": 6,
        "cornerRadius": 24,
        "roundsTrailingCorners": true,
        "borderWidth": 1,
        "borderColor": "#e3e6ec",
        "hairline": false
      },
      "style": "tree",
      "filters": [],
      "sections": [
        {
          "id": "entries",
          "rows": [
            {
              "id": "entry:saved",
              "title": "Saved",
              "glyph": "bookmark",
              "muted": false,
              "pinned": false,
              "selected": true,
              "menu": false
            }
          ]
        },
        {
          "id": "direct",
          "rows": [
            {
              "id": "dm-1",
              "title": "dot",
              "muted": false,
              "pinned": false
            }
          ]
        }
      ],
      "loading": false,
      "background": "#ffffff",
      "copy": {
        "unread": "Unread",
        "muted": "Muted",
        "starred": "Starred",
        "thread": "In a thread",
        "loading": "Loading"
      }
    }
    """
    let dockedState = try JSONDecoder().decode(ChatListState.self, from: Data(dockedJson.utf8))
    list.apply(dockedState)
    host.layoutIfNeeded()

    XCTAssertFalse(list.fillsSlot)
    XCTAssertTrue(list.clipsToBounds)
    XCTAssertEqual(list.layer.cornerRadius, 24)
    XCTAssertEqual(list.layer.borderWidth, 1)
    XCTAssertEqual(list.frame, CGRect(x: 52, y: 108, width: 260, height: 768 - 108 - 8))
    XCTAssertEqual(list.layoutDock?.horizontalInset, 6)
    XCTAssertEqual(list.collectionView.contentInset.top, 6)
    XCTAssertEqual(list.collectionView.contentInset.bottom, 8)
    XCTAssertEqual(list.collectionView.verticalScrollIndicatorInsets.top, 12)
    XCTAssertNotNil(list.hitTest(CGPoint(x: 252, y: 200), with: nil))
    XCTAssertNil(
      list.collectionView(
        list.collectionView,
        contextMenuConfigurationForItemsAt: [IndexPath(item: 0, section: 0)],
        point: .zero
      )
    )
    XCTAssertNotNil(
      list.collectionView(
        list.collectionView,
        contextMenuConfigurationForItemsAt: [IndexPath(item: 0, section: 1)],
        point: .zero
      )
    )

    // Filter menu alone reserves the docked filter strip height in iPad Recent mode.
    let filterMenuJson = """
    {
      "key": "home::chat-list",
      "visible": true,
      "dock": {
        "visible": true,
        "width": 260,
        "minWidth": 230,
        "maxWidth": 400,
        "leading": 52,
        "topInset": 0,
        "bottom": 8,
        "gap": 8,
        "inset": 6,
        "cornerRadius": 24,
        "roundsTrailingCorners": true,
        "borderWidth": 1,
        "borderColor": "#e3e6ec",
        "hairline": false
      },
      "style": "recent",
      "filters": [],
      "filterMenu": {
        "label": "More",
        "active": true,
        "items": [
          { "id": "entry:saved", "label": "Saved", "icon": "bookmark-filled", "selected": true, "count": "3" },
          { "id": "entry:archived", "label": "Archived", "icon": "archive", "selected": false }
        ]
      },
      "sidebarHeader": {
        "title": "Chats",
        "actions": [
          { "id": "unread-only", "label": "Unread only", "icon": "filter", "active": false },
          { "id": "create-workspace", "label": "New project", "icon": "plus" }
        ]
      },
      "sections": [],
      "loading": false,
      "background": "#ffffff",
      "copy": {
        "unread": "Unread",
        "muted": "Muted",
        "starred": "Starred",
        "thread": "In a thread",
        "loading": "Loading"
      }
    }
    """
    let filterMenuState = try JSONDecoder().decode(ChatListState.self, from: Data(filterMenuJson.utf8))
    list.apply(filterMenuState)
    host.layoutIfNeeded()
    XCTAssertEqual(list.collectionView.contentInset.top, ChatListFiltersView.framedHeight)
    XCTAssertEqual(list.collectionView.contentInset.bottom, 8)
    XCTAssertEqual(
      list.collectionView.frame.minY,
      ChatListSidebarHeaderView.framedTopInset + ChatListSidebarHeaderView.height)

    // Folding back to compact full-screen removes dock chrome and restores fillsSlot + bar clearances.
    let compactJson = """
    {
      "key": "home::chat-list",
      "visible": true,
      "style": "tree",
      "filters": [],
      "sections": [],
      "loading": false,
      "background": "#1a1d21",
      "copy": {
        "unread": "Unread",
        "muted": "Muted",
        "starred": "Starred",
        "thread": "In a thread",
        "loading": "Loading"
      }
    }
    """
    let compactState = try JSONDecoder().decode(ChatListState.self, from: Data(compactJson.utf8))
    list.apply(compactState)
    host.layoutIfNeeded()

    XCTAssertTrue(list.fillsSlot)
    XCTAssertFalse(list.clipsToBounds)
    XCTAssertEqual(list.layer.cornerRadius, 0)
    XCTAssertEqual(list.layer.borderWidth, 0)
    XCTAssertEqual(list.frame, host.bounds)
    XCTAssertEqual(list.collectionView.contentInset.bottom, 99)
  }

  func testUnscopedDockedChatListReparentAndLiveSplitDrag() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 1024, height: 768))
    let nav = SilverhandNavigationController(loadsWebContent: false)
    window.rootViewController = nav
    window.makeKeyAndVisible()
    defer { window.isHidden = true }
    nav.view.layoutIfNeeded()

    var chatEvents: [[String: Any]] = []
    nav.onChatListEvent = { chatEvents.append($0) }

    _ = nav.handleCommand(
      .bootstrap(
        session: "s1",
        initialUrl: "/chat/w1/c1",
        initialPageId: "p1",
        tab: "chat",
        showsTabBar: false,
        compact: false,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )

    func makeDockJson(width: Int, withRow: Bool) -> String {
      let sections =
        withRow
        ? """
        [
          {
            "id": "direct",
            "rows": [
              { "id": "dm-1", "title": "dot", "muted": false, "pinned": false, "selected": true }
            ]
          }
        ]
        """
        : "[]"
      return """
      {
        "key": "chat-list",
        "visible": true,
        "dock": {
          "visible": true,
          "width": \(width),
          "minWidth": 230,
          "maxWidth": 400,
          "leading": 0,
          "topInset": 0,
          "bottom": 0,
          "gap": 0,
          "inset": 12,
          "cornerRadius": 0,
          "roundsTrailingCorners": false,
          "borderWidth": 0,
          "hairline": true,
          "hairlineColor": "rgba(17, 23, 37, 0.11)"
        },
        "style": "tree",
        "filters": [],
        "sidebarHeader": {
          "title": "Chats",
          "actions": [
            { "id": "unread-only", "label": "Unread only", "icon": "filter", "active": false },
            { "id": "create-workspace", "label": "New project", "icon": "plus" }
          ]
        },
        "sections": \(sections),
        "loading": false,
        "copy": {
          "unread": "Unread",
          "muted": "Muted",
          "starred": "Starred",
          "thread": "In a thread",
          "loading": "Loading"
        }
      }
      """
    }

    let state = try JSONDecoder().decode(
      ChatListState.self, from: Data(makeDockJson(width: 240, withRow: true).utf8))
    nav.applyChatList(state)
    let firstList = try XCTUnwrap(nav.chatLists["chat-list"])
    let firstSlot = try XCTUnwrap(nav.topSlot(in: 0))
    firstSlot.view.layoutIfNeeded()
    XCTAssertTrue(firstList.superview === firstSlot.view)
    XCTAssertTrue(nav.chatListSplitDivider.superview === firstSlot.view)
    XCTAssertFalse(nav.chatListSplitDivider.isHidden)
    XCTAssertFalse(nav.chatListSplitDivider.isHairlineHidden)
    XCTAssertEqual(firstList.frame.width, 240)

    // Switching channels in regular width replaces the active PageSlotController;
    // both the unscoped docked sidebar and its native divider reparent cleanly.
    _ = nav.handleCommand(
      .push(session: "s1", url: "/chat/w1/c2", showsTabBar: false)
    )
    let secondSlot = try XCTUnwrap(nav.topSlot(in: 0))
    secondSlot.view.layoutIfNeeded()
    XCTAssertFalse(secondSlot === firstSlot)
    XCTAssertTrue(nav.chatLists["chat-list"] === firstList)
    XCTAssertTrue(firstList.superview === secondSlot.view)
    XCTAssertTrue(nav.chatListSplitDivider.superview === secondSlot.view)
    XCTAssertEqual(firstList.frame.width, 240)

    // Mount an adjacent framed MessageStreamView right beside the sidebar.
    let streamLayout = MessageStreamLayoutState(
      key: "\(secondSlot.pageId)::stream",
      frame: StreamFrame(left: 240, top: 84, width: 784, height: 620),
      visible: true
    )
    _ = nav.applyMessageStreamLayout(streamLayout)
    let stream = try XCTUnwrap(nav.messageStreams["\(secondSlot.pageId)::stream"])
    secondSlot.view.layoutIfNeeded()
    XCTAssertEqual(stream.frame.minX, 240)
    XCTAssertEqual(stream.frame.width, 784)

    // Divider stays stacked above both ChatListView and MessageStreamView so its
    // 20pt drag handle works without hitTest pass-through holes.
    let subviews = secondSlot.view.subviews
    XCTAssertGreaterThan(
      subviews.firstIndex(of: nav.chatListSplitDivider) ?? -1,
      subviews.firstIndex(of: firstList) ?? .max
    )
    XCTAssertGreaterThan(
      subviews.firstIndex(of: nav.chatListSplitDivider) ?? -1,
      subviews.firstIndex(of: stream) ?? .max
    )

    // Live drag widens the sidebar and shifts the adjacent message stream synchronously.
    nav.beginSplitDividerDrag()
    nav.updateSplitDividerDrag(translationX: 70)
    firstList.collectionView.layoutIfNeeded()
    XCTAssertEqual(firstList.frame.width, 310)
    XCTAssertEqual(firstList.collectionView.frame.width, 310)
    let wideCell = try XCTUnwrap(
      firstList.collectionView.cellForItem(at: IndexPath(item: 0, section: 0))
    )
    XCTAssertEqual(wideCell.frame.width, 310)
    XCTAssertEqual(stream.frame.minX, 310)
    XCTAssertEqual(stream.frame.width, 714)

    nav.endSplitDividerDrag(cancelled: false)
    let resizeEvent = try XCTUnwrap(chatEvents.last)
    XCTAssertEqual(resizeEvent["kind"] as? String, "resize")
    XCTAssertEqual(resizeEvent["width"] as? Int, 310)

    // An unrelated sync arriving with the pre-drag width (240) must not snap the
    // sidebar back before Web commits `pin(310)`.
    let staleSync = try JSONDecoder().decode(
      ChatListState.self, from: Data(makeDockJson(width: 240, withRow: true).utf8))
    nav.applyChatList(staleSync)
    secondSlot.view.layoutIfNeeded()
    XCTAssertEqual(firstList.frame.width, 310)

    // A genuine width change (e.g. Tree → Recent switch to 340) adopts the new width.
    let styleSwitch = try JSONDecoder().decode(
      ChatListState.self, from: Data(makeDockJson(width: 340, withRow: true).utf8))
    nav.applyChatList(styleSwitch)
    secondSlot.view.layoutIfNeeded()
    XCTAssertEqual(firstList.frame.width, 340)

    // Wide iPad omits the horizontal UINavigationBar even while Titlebar state is active.
    nav.titlebar.state = TitlebarState(
      sidebar: .init(shown: true, label: "Hide sidebar"),
      status: nil,
      searchPlaceholder: "Search everything",
      searchShortcut: "Search",
      dark: false,
      actions: []
    )
    nav.applyBars()
    XCTAssertTrue(nav.isNavigationBarHidden)
    XCTAssertEqual(nav.lastPublishedBarBottom, nav.view.safeAreaInsets.top + 10)

    // Applying an overlay cutout masks intersecting native overlays and passes
    // touches through without hiding the live chat list or message stream.
    nav.setOverlayCutouts([
      OverlayCutout(rect: CGRect(x: 200, y: 40, width: 520, height: 400), radius: 12)
    ])
    XCTAssertFalse(firstList.isHidden)
    XCTAssertFalse(stream.isHidden)
    XCTAssertFalse(firstList.isUserInteractionEnabled)
    XCTAssertFalse(stream.isUserInteractionEnabled)
    XCTAssertNotNil(firstList.layer.mask as? CAShapeLayer)
    XCTAssertNotNil(stream.layer.mask as? CAShapeLayer)

    // Clearing cutouts restores full overlays and touch interaction.
    nav.setOverlayCutouts([])
    XCTAssertTrue(firstList.isUserInteractionEnabled)
    XCTAssertTrue(stream.isUserInteractionEnabled)
    XCTAssertNil(firstList.layer.mask)
    XCTAssertNil(stream.layer.mask)
  }

  func testCreateSheetPresenterAndConfirmDialogPresentation() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
    let host = UIViewController()
    host.overrideUserInterfaceStyle = .dark
    window.rootViewController = host
    window.makeKeyAndVisible()
    defer { window.isHidden = true }

    let projectJson = """
    {
      "kind": "new-project",
      "title": "New Project",
      "cancelLabel": "Cancel",
      "submitLabel": "Create",
      "submittingLabel": "Creating…",
      "submitting": false,
      "canSubmit": true,
      "nameField": {
        "label": "Name",
        "placeholder": "my-frontend",
        "value": "",
        "checking": false
      },
      "members": {
        "label": "Members",
        "actionLabel": "Select members…",
        "pickerTitle": "Members",
        "searchPlaceholder": "Search members",
        "emptyLabel": "No members",
        "clearLabel": "Clear all",
        "doneLabel": "Done",
        "candidates": [
          {
            "id": "agent:a1",
            "name": "dot",
            "handle": "dot",
            "group": "Agents",
            "avatar": { "initial": "D" }
          }
        ],
        "selectedIds": []
      }
    }
    """
    let projectState = try JSONDecoder().decode(CreateSheetState.self, from: Data(projectJson.utf8))
    let presenter = CreateSheetPresenter()
    XCTAssertTrue(presenter.show(projectState, from: host))
    let presented = try XCTUnwrap(host.presentedViewController)
    XCTAssertEqual(presented.overrideUserInterfaceStyle, .dark)
    XCTAssertFalse(presented.isModalInPresentation)

    // Updating state while submitting locks swipe dismissal in place without re-presenting.
    let submittingState = try JSONDecoder().decode(
      CreateSheetState.self,
      from: Data(projectJson.replacingOccurrences(of: "\"submitting\": false", with: "\"submitting\": true").utf8)
    )
    XCTAssertTrue(presenter.show(submittingState, from: host))
    XCTAssertTrue(host.presentedViewController === presented)
    XCTAssertTrue(presented.isModalInPresentation)
    presenter.hide()

    // Confirm alert presents on a fresh host and carries the dark app theme + preferred action.
    let alertWindow = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
    let alertHost = UIViewController()
    alertHost.overrideUserInterfaceStyle = .dark
    alertWindow.rootViewController = alertHost
    alertWindow.makeKeyAndVisible()
    defer { alertWindow.isHidden = true }

    SilverhandConfirmDialog.present(
      from: alertHost,
      title: "Leave project?",
      message: "You leave this project.",
      confirmLabel: "Leave project",
      cancelLabel: "Cancel",
      destructive: false
    ) { _ in }
    let alert = try XCTUnwrap(alertHost.presentedViewController as? UIAlertController)
    XCTAssertEqual(alert.overrideUserInterfaceStyle, .dark)
    XCTAssertEqual(alert.actions.count, 2)
    XCTAssertEqual(alert.preferredAction?.title, "Leave project")
    alert.dismiss(animated: false)
  }

  func testNewTaskCreateSheetAndProjectSettingsSheetPresentation() throws {
    let taskWindow = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
    let taskHost = UIViewController()
    taskHost.overrideUserInterfaceStyle = .dark
    taskWindow.rootViewController = taskHost
    taskWindow.makeKeyAndVisible()
    defer { taskWindow.isHidden = true }

    let taskJson = """
    {
      "kind": "new-task",
      "title": "New task",
      "cancelLabel": "Cancel",
      "submitLabel": "Create task",
      "submittingLabel": "Create task",
      "submitting": false,
      "canSubmit": true,
      "nameField": {
        "label": "Title",
        "placeholder": "Title",
        "value": "",
        "maxLength": 200
      },
      "channelPicker": {
        "label": "Channel",
        "placeholder": "Select a channel",
        "pickerTitle": "Select a channel",
        "searchPlaceholder": "Search channels",
        "emptyLabel": "No matches",
        "selectedId": "ch-1",
        "options": [
          { "id": "ch-1", "label": "general", "group": "silverhand" }
        ]
      },
      "descriptionField": {
        "label": "Description",
        "value": "",
        "maxLength": 8000
      }
    }
    """
    let taskState = try JSONDecoder().decode(CreateSheetState.self, from: Data(taskJson.utf8))
    let createPresenter = CreateSheetPresenter()
    XCTAssertTrue(createPresenter.show(taskState, from: taskHost))
    let taskPresented = try XCTUnwrap(taskHost.presentedViewController)
    XCTAssertEqual(taskPresented.overrideUserInterfaceStyle, .dark)
    createPresenter.hide()

    let settingsWindow = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
    let settingsHost = UIViewController()
    settingsHost.overrideUserInterfaceStyle = .dark
    settingsWindow.rootViewController = settingsHost
    settingsWindow.makeKeyAndVisible()
    defer { settingsWindow.isHidden = true }

    let settingsJson = """
    {
      "workspaceId": "w1",
      "title": "Project Settings",
      "doneLabel": "Done",
      "initialSection": "general",
      "general": {
        "sectionLabel": "General",
        "nameLabel": "Name",
        "namePlaceholder": "my-frontend",
        "name": "silverhand",
        "nameEditable": true,
        "saveLabel": "Save",
        "savingLabel": "Saving…",
        "renamePending": false
      },
      "members": {
        "navLabel": "Members",
        "title": "Members",
        "emptyLabel": "No members yet",
        "loading": false,
        "removeLabel": "Remove",
        "removePending": false,
        "items": [
          {
            "id": "a1",
            "kind": "agent",
            "name": "Norman",
            "handle": "Norman",
            "canRemove": true,
            "avatar": { "initial": "N" }
          }
        ]
      }
    }
    """
    let settingsState = try JSONDecoder().decode(
      ProjectSettingsState.self,
      from: Data(settingsJson.utf8)
    )
    let settingsPresenter = ProjectSettingsSheetPresenter()
    XCTAssertTrue(settingsPresenter.show(settingsState, from: settingsHost))
    let settingsPresented = try XCTUnwrap(settingsHost.presentedViewController)
    XCTAssertEqual(settingsPresented.overrideUserInterfaceStyle, .dark)
    XCTAssertFalse(settingsPresented.isModalInPresentation)

    let busyState = try JSONDecoder().decode(
      ProjectSettingsState.self,
      from: Data(
        settingsJson.replacingOccurrences(
          of: "\"renamePending\": false",
          with: "\"renamePending\": true"
        ).utf8
      )
    )
    XCTAssertTrue(settingsPresenter.show(busyState, from: settingsHost))
    XCTAssertTrue(settingsHost.presentedViewController === settingsPresented)
    XCTAssertTrue(settingsPresented.isModalInPresentation)
    settingsPresenter.hide()
  }

  func testModalSheetPresenterDecodesAndPresentsAllFourVariants() throws {
    let decoder = JSONDecoder()
    let agentJson = """
    {
      "kind": "create-agent",
      "title": "New Agent",
      "cancelLabel": "Cancel",
      "submitLabel": "Create",
      "submittingLabel": "Creating…",
      "submitting": false,
      "canSubmit": true,
      "computer": {
        "label": "Computer",
        "placeholder": "Select a computer",
        "emptyLabel": "No computers",
        "selectedId": "h1",
        "options": [{ "id": "h1", "label": "MacBook", "available": true }]
      },
      "nameField": { "label": "Name", "placeholder": "alice", "value": "" },
      "sessionModel": {
        "label": "Session model",
        "selected": "agent",
        "description": "One session",
        "options": [
          { "id": "agent", "label": "Across conversations" },
          { "id": "conversation", "label": "Per conversation" }
        ]
      },
      "runtime": {
        "label": "Runtime",
        "selected": "claude",
        "detecting": false,
        "detectingLabel": "Detecting…",
        "recheckLabel": "Recheck",
        "canRecheck": true,
        "options": [{ "id": "claude", "label": "Claude", "disabled": false }]
      },
      "model": {
        "label": "Model",
        "placeholder": "Driver default",
        "value": "",
        "refreshLabel": "Refresh",
        "refreshing": false,
        "canRefresh": true,
        "pickerTitle": "Model",
        "searchPlaceholder": "Search",
        "emptyLabel": "No matches",
        "suggestions": [{ "id": "claude-opus-4", "label": "Claude Opus 4" }]
      }
    }
    """
    let computerJson = """
    {
      "kind": "new-computer",
      "title": "Add computer",
      "cancelLabel": "Cancel",
      "phase": "committing",
      "creatingLabel": "Adding…",
      "naming": {
        "connectedText": "Connected to mbp",
        "nameLabel": "Name",
        "namePlaceholder": "My Mac",
        "name": "My Mac",
        "finishLabel": "Finish"
      }
    }
    """
    let deleteComputerJson = """
    {
      "kind": "delete-computer",
      "title": "Delete computer?",
      "body": "Permanent delete.",
      "cancelLabel": "Cancel",
      "mode": "confirm",
      "confirmLabel": "Delete",
      "confirmPendingLabel": "Deleting…",
      "confirmDestructive": true,
      "confirmDisabled": false,
      "busy": false,
      "impact": {
        "title": "Agents will be removed",
        "agents": [{ "id": "a1", "name": "Norman", "initial": "N" }]
      }
    }
    """
    let deleteAccountJson = """
    {
      "kind": "delete-account",
      "title": "Delete account?",
      "body": "Permanent.",
      "cancelLabel": "Cancel",
      "submitLabel": "Delete account",
      "submittingLabel": "Deleting…",
      "submitting": false,
      "form": {
        "passwordLabel": "Password",
        "handleLabel": "Type shiki",
        "expectedHandle": "shiki"
      }
    }
    """

    let agentState = try decoder.decode(ModalSheetState.self, from: Data(agentJson.utf8))
    let computerState = try decoder.decode(ModalSheetState.self, from: Data(computerJson.utf8))
    let delCompState = try decoder.decode(ModalSheetState.self, from: Data(deleteComputerJson.utf8))
    let delAcctState = try decoder.decode(ModalSheetState.self, from: Data(deleteAccountJson.utf8))
    XCTAssertFalse(agentState.isLocked)
    XCTAssertTrue(computerState.isLocked)
    XCTAssertFalse(delCompState.isLocked)
    XCTAssertFalse(delAcctState.isLocked)

    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
    let host = UIViewController()
    host.overrideUserInterfaceStyle = .dark
    window.rootViewController = host
    window.makeKeyAndVisible()
    defer { window.isHidden = true }

    let presenter = ModalSheetPresenter()
    XCTAssertTrue(presenter.show(agentState, from: host))
    let presented = try XCTUnwrap(host.presentedViewController)
    XCTAssertEqual(presented.overrideUserInterfaceStyle, .dark)
    XCTAssertFalse(presented.isModalInPresentation)

    XCTAssertTrue(presenter.show(computerState, from: host))
    XCTAssertTrue(host.presentedViewController === presented)
    XCTAssertTrue(presented.isModalInPresentation)
    presenter.hide()
  }

  func testNativeMePageMountsAsSlotSurfaceAndRespondsToBlocking() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
    let nav = SilverhandNavigationController(loadsWebContent: false)
    window.rootViewController = nav
    window.makeKeyAndVisible()
    defer { window.isHidden = true }

    _ = nav.handleCommand(
      .bootstrap(
        session: "s1",
        initialUrl: "/me",
        initialPageId: "p-me",
        tab: "me",
        showsTabBar: true,
        compact: true,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )
    let meSlot = try XCTUnwrap(nav.topSlot(in: 3))
    let key = "\(meSlot.pageId)::me-page"
    let json = """
    {
      "key": "\(key)",
      "visible": true,
      "user": {
        "displayName": "Shiki",
        "handle": "shiki",
        "initial": "S",
        "editLabel": "Edit profile"
      },
      "activity": {
        "status": "ready",
        "total": "42",
        "suffix": "messages in the last year",
        "errorLabel": "Unavailable",
        "retryLabel": "Retry",
        "color": "#0071e3",
        "cells": [
          { "date": "2026-12-01", "count": 4, "level": 1, "visible": true, "label": "Dec 1, 2026 — 4 messages", "month": "Dec" },
          { "date": "2026-12-02", "count": 0, "level": 0, "visible": true, "label": "Dec 2, 2026 — 0 messages" },
          { "date": "2026-12-03", "count": 12, "level": 1, "visible": true, "label": "Dec 3, 2026 — 12 messages" },
          { "date": "2026-12-04", "count": 0, "level": 0, "visible": true, "label": "Dec 4, 2026 — 0 messages" },
          { "date": "2026-12-05", "count": 0, "level": 0, "visible": true, "label": "Dec 5, 2026 — 0 messages" },
          { "date": "2026-12-06", "count": 26, "level": 2, "visible": true, "label": "Dec 6, 2026 — 26 messages" },
          { "date": "2026-12-07", "count": 0, "level": 0, "visible": true, "label": "Dec 7, 2026 — 0 messages" }
        ]
      },
      "rows": [
        { "id": "members", "title": "Members", "icon": "members", "detail": "8" },
        { "id": "computers", "title": "Computers", "icon": "computer", "detail": "2" },
        { "id": "settings", "title": "Settings", "icon": "settings" }
      ]
    }
    """
    let state = try JSONDecoder().decode(MePageState.self, from: Data(json.utf8))
    nav.applyMePage(state)
    meSlot.view.layoutIfNeeded()

    let page = try XCTUnwrap(nav.mePages[key])
    XCTAssertTrue(page.superview === meSlot.view)
    XCTAssertFalse(page.isHidden)
    XCTAssertTrue(page.fillsSlot)
    XCTAssertFalse(page.drivesTopBar)

    // Verify the grouped background spans full host width under Duo's trailing
    // vertical bar while the scroll content respects horizontal safe areas.
    meSlot.additionalSafeAreaInsets = UIEdgeInsets(top: 0, left: 0, bottom: 0, right: 84)
    meSlot.view.setNeedsLayout()
    meSlot.view.layoutIfNeeded()
    XCTAssertEqual(page.frame.width, meSlot.view.bounds.width, accuracy: 0.5)
    XCTAssertEqual(
      page.contentScrollView.frame.width,
      meSlot.view.safeAreaLayoutGuide.layoutFrame.width,
      accuracy: 0.5)
    XCTAssertLessThan(page.contentScrollView.frame.width, page.frame.width - 80)
    meSlot.additionalSafeAreaInsets = .zero

    _ = nav.handleCommand(
      .updateState(
        session: "s1",
        compact: true,
        leaveGuarded: false,
        blocked: true,
        modalVersion: 1,
        dark: false,
        showsTabBar: true
      )
    )
    XCTAssertTrue(page.isHidden)

    nav.removeMePage(key: key)
    XCTAssertNil(nav.mePages[key])
    XCTAssertNil(page.superview)
  }

  func testNativeWideNavRailAndChannelHeaderSyncSplitDragAndCutouts() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 1180, height: 820))
    let nav = SilverhandNavigationController(loadsWebContent: false)
    window.rootViewController = nav
    window.makeKeyAndVisible()
    defer { window.isHidden = true }

    _ = nav.handleCommand(
      .bootstrap(
        session: "s1",
        initialUrl: "/chat/w1/c1",
        initialPageId: "p-wide",
        tab: "chat",
        showsTabBar: false,
        compact: false,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )
    let slot = try XCTUnwrap(nav.topSlot(in: 0))

    let railJSON = """
    {
      "visible": true,
      "frame": { "left": 8, "top": 24, "width": 36, "height": 788 },
      "items": [
        { "id": "chat", "label": "Chats", "icon": "chats", "selected": true, "dot": true, "placement": "top" },
        { "id": "settings", "label": "Settings", "icon": "settings", "selected": false, "placement": "bottom" }
      ],
      "palette": {
        "background": "#ffffff",
        "icon": "#525252",
        "activeIcon": "#171717",
        "activeFill": "#f0f0f0",
        "dot": "#ef4444",
        "itemRadius": 8
      }
    }
    """
    let railState = try JSONDecoder().decode(NavRailState.self, from: Data(railJSON.utf8))
    nav.applyNavRail(railState)
    let rail = try XCTUnwrap(nav.navRail)
    XCTAssertTrue(rail.superview === slot.view)
    XCTAssertFalse(rail.isHidden)

    let chatListJSON = """
    {
      "key": "chat-list",
      "visible": true,
      "dock": {
        "visible": true,
        "width": 260,
        "minWidth": 230,
        "maxWidth": 400,
        "leading": 52,
        "topInset": 0,
        "bottom": 8,
        "gap": 0,
        "inset": 8,
        "cornerRadius": 12,
        "roundsTrailingCorners": false,
        "borderWidth": 0,
        "hairline": true
      },
      "style": "tree",
      "filters": [],
      "sections": [],
      "loading": false,
      "copy": { "unread": "unread", "muted": "muted", "starred": "starred", "thread": "thread", "loading": "loading" }
    }
    """
    let chatListState = try JSONDecoder().decode(ChatListState.self, from: Data(chatListJSON.utf8))
    nav.applyChatList(chatListState)

    let headerKey = "\(slot.pageId)::ch-header:channel:c1"
    let headerJSON = """
    {
      "key": "\(headerKey)",
      "visible": true,
      "frame": { "left": 312, "top": 24, "width": 860, "height": 100 },
      "identity": { "kind": "glyph", "icon": "hash" },
      "title": "general",
      "titleMenu": [
        { "id": "move-left", "label": "Move left", "icon": "arrow-left" }
      ],
      "members": [
        { "id": "a1", "kind": "agent", "label": "Doge", "initial": "D" },
        { "id": "a2", "kind": "agent", "label": "Leo", "initial": "L" }
      ],
      "addMemberLabel": "Add member",
      "actions": [
        { "id": "find", "label": "Search", "icon": "search" },
        { "id": "settings", "label": "Settings", "icon": "settings" }
      ],
      "tabs": [
        { "id": "chat", "label": "Chat", "icon": "chats", "selected": true },
        { "id": "tasks", "label": "Tasks", "icon": "task", "selected": false }
      ],
      "palette": {
        "background": "#ffffff",
        "border": "#e5e5e5",
        "textPrimary": "#171717",
        "textSecondary": "#525252",
        "textMuted": "#737373",
        "accent": "#2563eb",
        "unread": "#ef4444",
        "hoverFill": "#f0f0f0",
        "badgeFill": "#f5f5f5",
        "accentBadgeFill": "#dbeafe",
        "topLeadingRadius": 0,
        "topTrailingRadius": 12,
        "borderWidth": 0
      }
    }
    """
    let headerState = try JSONDecoder().decode(ChannelHeaderState.self, from: Data(headerJSON.utf8))
    nav.applyChannelHeader(headerState)
    slot.view.layoutIfNeeded()

    let header = try XCTUnwrap(nav.channelHeaders[headerKey])
    XCTAssertTrue(header.superview === slot.view)
    XCTAssertFalse(header.isHidden)
    XCTAssertTrue(header.isMemberStripVisible)
    XCTAssertTrue(header.isTabPlatterVisible)
    XCTAssertEqual(header.currentFrameLeft ?? -1, 312, accuracy: 0.5)

    // Wide stream behind floating Liquid Glass header inherits exact top clearance.
    let streamKey = "\(slot.pageId)::stream:c1"
    _ = nav.applyMessageStreamLayout(
      MessageStreamLayoutState(
        key: streamKey,
        frame: StreamFrame(left: 314, top: 24, width: 856, height: 788),
        visible: true
      )
    )
    let stream = try XCTUnwrap(nav.messageStreams[streamKey])
    XCTAssertEqual(stream.currentHeaderTopClearance, 100, accuracy: 0.5)

    // Narrow 3-pane split (< 440pt) hides member avatars so the title stays readable.
    let narrowHeaderJSON = headerJSON.replacingOccurrences(
      of: "\"width\": 860",
      with: "\"width\": 320"
    )
    let narrowState = try JSONDecoder().decode(ChannelHeaderState.self, from: Data(narrowHeaderJSON.utf8))
    nav.applyChannelHeader(narrowState)
    slot.view.layoutIfNeeded()
    XCTAssertFalse(header.isMemberStripVisible)

    nav.applyChannelHeader(headerState)
    slot.view.layoutIfNeeded()
    XCTAssertTrue(header.isMemberStripVisible)

    nav.beginSplitDividerDrag()
    nav.updateSplitDividerDrag(translationX: 40)
    XCTAssertEqual(header.currentFrameLeft ?? -1, 352, accuracy: 0.5)
    nav.endSplitDividerDrag(cancelled: true)
    XCTAssertEqual(header.currentFrameLeft ?? -1, 312, accuracy: 0.5)

    nav.setOverlayCutouts([
      OverlayCutout(rect: CGRect(x: 20, y: 20, width: 420, height: 300), radius: 12)
    ])
    XCTAssertFalse(rail.isUserInteractionEnabled)
    XCTAssertFalse(header.isUserInteractionEnabled)
    XCTAssertNotNil(header.layer.mask)

    nav.setOverlayCutouts([])
    XCTAssertTrue(rail.isUserInteractionEnabled)
    XCTAssertTrue(header.isUserInteractionEnabled)
    XCTAssertNil(header.layer.mask)

    nav.removeChannelHeader(key: headerKey)
    XCTAssertEqual(stream.currentHeaderTopClearance, 0, accuracy: 0.5)
    nav.removeMessageStream(key: streamKey)
    nav.removeNavRail()
    XCTAssertNil(nav.channelHeaders[headerKey])
    XCTAssertNil(nav.navRail)
  }

  func testNativeAddMemberPickerFilteringAndDecode() throws {
    let groups = [
      ChannelHeaderMemberPickerGroupState(
        label: "Agents",
        items: [
          ChannelHeaderMemberPickerCandidateState(
            id: "a1",
            kind: "agent",
            label: "Cindy",
            handle: "cindy",
            avatar: nil,
            initial: "C"
          ),
          ChannelHeaderMemberPickerCandidateState(
            id: "a2",
            kind: "agent",
            label: "Alice",
            handle: "alice_bot",
            avatar: nil,
            initial: "A"
          ),
        ]
      ),
      ChannelHeaderMemberPickerGroupState(
        label: "Humans",
        items: [
          ChannelHeaderMemberPickerCandidateState(
            id: "u1",
            kind: "human",
            label: "Shiki",
            handle: "shiki",
            avatar: nil,
            initial: "S"
          )
        ]
      ),
    ]

    XCTAssertEqual(ChannelHeaderMemberPickerController.filterGroups(groups, query: "").count, 2)
    XCTAssertEqual(ChannelHeaderMemberPickerController.filterGroups(groups, query: "  @  ").count, 2)

    let byHandle = ChannelHeaderMemberPickerController.filterGroups(groups, query: "@ALICE")
    XCTAssertEqual(byHandle.count, 1)
    XCTAssertEqual(byHandle[0].label, "Agents")
    XCTAssertEqual(byHandle[0].items.map(\.id), ["a2"])

    let byHuman = ChannelHeaderMemberPickerController.filterGroups(groups, query: "shiki")
    XCTAssertEqual(byHuman.count, 1)
    XCTAssertEqual(byHuman[0].label, "Humans")
    XCTAssertEqual(byHuman[0].items.map(\.id), ["u1"])

    let empty = ChannelHeaderMemberPickerController.filterGroups(groups, query: "nonexistent")
    XCTAssertTrue(empty.isEmpty)
  }

  func testNativePaneSplitDividerSyncAndClampedDrag() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 1200, height: 900))
    let nav = SilverhandNavigationController(loadsWebContent: false)
    window.rootViewController = nav
    window.makeKeyAndVisible()
    defer { window.isHidden = true }

    _ = nav.handleCommand(
      .bootstrap(
        session: "pane-split-session",
        initialUrl: "/chat/w/w1/c/c1?pane=settings.c1",
        initialPageId: "p-split",
        tab: "chat",
        showsTabBar: false,
        compact: false,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )
    let slot = try XCTUnwrap(nav.topSlot(in: 0))
    let primaryKey = "\(slot.pageId)::ch-header:channel:c1"
    let sideKey = "\(slot.pageId)::ch-header:side:settings.c1"

    let palette = """
      {
        "background": "#ffffff",
        "border": "#e5e5e5",
        "textPrimary": "#171717",
        "textSecondary": "#525252",
        "textMuted": "#737373",
        "accent": "#2563eb",
        "unread": "#ef4444",
        "hoverFill": "#f5f5f5",
        "badgeFill": "#f5f5f5",
        "accentBadgeFill": "#dbeafe",
        "topLeadingRadius": 0,
        "topTrailingRadius": 0,
        "borderWidth": 0
      }
      """

    let primaryJSON = """
      {
        "key": "\(primaryKey)",
        "visible": true,
        "frame": { "left": 300, "top": 24, "width": 500, "height": 56 },
        "identity": { "kind": "glyph", "icon": "hash" },
        "title": "general",
        "actions": [],
        "palette": \(palette)
      }
      """
    let sideJSON = """
      {
        "key": "\(sideKey)",
        "visible": true,
        "frame": { "left": 800, "top": 24, "width": 400, "height": 56 },
        "identity": { "kind": "glyph", "icon": "settings" },
        "title": "Settings",
        "actions": [],
        "palette": \(palette)
      }
      """

    let primaryState = try JSONDecoder().decode(ChannelHeaderState.self, from: Data(primaryJSON.utf8))
    let sideState = try JSONDecoder().decode(ChannelHeaderState.self, from: Data(sideJSON.utf8))
    nav.applyChannelHeader(primaryState)
    nav.applyChannelHeader(sideState)
    slot.view.layoutIfNeeded()

    let primaryHeader = try XCTUnwrap(nav.channelHeaders[primaryKey])
    let sideHeader = try XCTUnwrap(nav.channelHeaders[sideKey])
    XCTAssertNotNil(nav.splitDividerCoordinator.paneDividers["settings.c1"])

    nav.beginPaneSplitDrag(paneKey: "settings.c1")
    nav.updatePaneSplitDrag(paneKey: "settings.c1", translationX: -80)
    XCTAssertEqual(primaryHeader.currentFrameWidth ?? -1, 420, accuracy: 0.5)
    XCTAssertEqual(sideHeader.currentFrameLeft ?? -1, 720, accuracy: 0.5)
    XCTAssertEqual(sideHeader.currentFrameWidth ?? -1, 480, accuracy: 0.5)

    // Clamps primary at primaryMinWidth (320pt).
    nav.updatePaneSplitDrag(paneKey: "settings.c1", translationX: -500)
    XCTAssertEqual(primaryHeader.currentFrameWidth ?? -1, 320, accuracy: 0.5)
    XCTAssertEqual(sideHeader.currentFrameWidth ?? -1, 580, accuracy: 0.5)

    nav.endPaneSplitDrag(paneKey: "settings.c1", cancelled: true)
    XCTAssertEqual(primaryHeader.currentFrameWidth ?? -1, 500, accuracy: 0.5)
    XCTAssertEqual(sideHeader.currentFrameWidth ?? -1, 400, accuracy: 0.5)

    nav.removeChannelHeader(key: sideKey)
    XCTAssertNil(nav.splitDividerCoordinator.paneDividers["settings.c1"])
    nav.removeChannelHeader(key: primaryKey)
  }

  func testWideSelectionBarFramesPaneAndStepsAsideMatchingComposerOnly() throws {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 1200, height: 900))
    let nav = SilverhandNavigationController(loadsWebContent: false)
    window.rootViewController = nav
    window.makeKeyAndVisible()
    defer { window.isHidden = true }

    _ = nav.handleCommand(
      .bootstrap(
        session: "s-selection",
        initialUrl: "/chat/w/w1/c/c1?pane=thread.t1",
        initialPageId: "p-wide",
        tab: "chat",
        showsTabBar: false,
        compact: false,
        leaveGuarded: false,
        blocked: false,
        modalVersion: 0,
        dark: false
      )
    )
    let slot = try XCTUnwrap(nav.topSlot(in: 0))
    slot.view.frame = CGRect(x: 0, y: 0, width: 1200, height: 900)
    slot.view.layoutIfNeeded()

    let primaryKey = "\(slot.pageId)::channel:c1"
    let sideKey = "\(slot.pageId)::thread:t1"
    let primaryFrame = ComposerFrame(left: 340, width: 480, bottom: 20)
    let sideFrame = ComposerFrame(left: 830, width: 358, bottom: 20)

    nav.showComposer(
      ComposerState(
        key: primaryKey,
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
        frame: primaryFrame
      )
    )
    nav.showComposer(
      ComposerState(
        key: sideKey,
        placeholder: "Reply",
        enabled: true,
        canSend: false,
        sendLabel: "Send",
        addLabel: "Add",
        accessoryHeight: 0,
        add: [],
        picker: nil,
        activity: nil,
        join: nil,
        frame: sideFrame
      )
    )

    let primaryComposer = try XCTUnwrap(nav.composers[primaryKey])
    let sideComposer = try XCTUnwrap(nav.composers[sideKey])
    XCTAssertFalse(primaryComposer.isHidden)
    XCTAssertFalse(sideComposer.isHidden)

    nav.showSelectionBar(
      SelectionBarState(
        key: primaryKey,
        count: "2 selected",
        cancelLabel: "Cancel",
        copyLabel: "Copy Markdown",
        saveLabel: "Save image",
        enabled: true,
        busy: false,
        frame: primaryFrame
      )
    )
    slot.view.layoutIfNeeded()

    let bar = try XCTUnwrap(nav.selectionBars[primaryKey])
    XCTAssertTrue(primaryComposer.isHidden)
    XCTAssertFalse(sideComposer.isHidden)
    XCTAssertEqual(bar.frame.minX, primaryFrame.left + 12, accuracy: 0.5)
    XCTAssertEqual(bar.frame.width, primaryFrame.width - 24, accuracy: 0.5)
    XCTAssertEqual(bar.frame.maxY, slot.view.bounds.height - (primaryFrame.bottom + 12), accuracy: 0.5)

    nav.removeSelectionBar(key: primaryKey)
    XCTAssertNil(nav.selectionBars[primaryKey])
    XCTAssertFalse(primaryComposer.isHidden)
    XCTAssertFalse(sideComposer.isHidden)
    nav.removeComposer(key: nil)
  }

  func testChatListTrailingSwipeActionsForDirectAndChannelRows() throws {
    let host = UIView(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
    let list = ChatListView(key: "swipe-test")
    list.install(in: host, aboveView: nil)

    var events: [[String: Any]] = []
    list.onEvent = { events.append($0) }

    let json = """
    {
      "key": "swipe-test",
      "visible": true,
      "style": "tree",
      "filters": [],
      "sections": [
        {
          "id": "direct-messages",
          "rows": [
            {
              "id": "dm-1",
              "title": "Real Miaomi",
              "muted": false,
              "pinned": false,
              "starred": false,
              "starLabel": "Star",
              "dismissLabel": "Close conversation"
            }
          ]
        },
        {
          "id": "workspace-1",
          "rows": [
            {
              "id": "ch-1",
              "title": "general",
              "muted": false,
              "pinned": false,
              "starred": true,
              "starLabel": "Unstar"
            }
          ]
        }
      ],
      "loading": false,
      "copy": {
        "unread": "Unread",
        "muted": "Muted",
        "starred": "Starred",
        "thread": "In a thread",
        "loading": "Loading"
      }
    }
    """
    let state = try JSONDecoder().decode(ChatListState.self, from: Data(json.utf8))
    list.apply(state)
    host.layoutIfNeeded()

    // DM row: 2 icon-only circular Liquid Glass actions (dismiss rightmost, star beside it).
    let dmConfig = try XCTUnwrap(list.trailingSwipeActionsConfiguration(for: IndexPath(item: 0, section: 0)))
    XCTAssertFalse(dmConfig.performsFirstActionWithFullSwipe)
    XCTAssertEqual(dmConfig.actions.count, 2)
    XCTAssertNil(dmConfig.actions[0].title)
    XCTAssertNotNil(dmConfig.actions[0].image)
    XCTAssertEqual(dmConfig.actions[0].accessibilityLabel, "Close conversation")
    XCTAssertNil(dmConfig.actions[1].title)
    XCTAssertNotNil(dmConfig.actions[1].image)
    XCTAssertEqual(dmConfig.actions[1].accessibilityLabel, "Star")

    var completed = false
    dmConfig.actions[0].handler(dmConfig.actions[0], host) { completed = $0 }
    XCTAssertTrue(completed)
    XCTAssertEqual(events.last?["kind"] as? String, "dismiss")
    XCTAssertEqual(events.last?["id"] as? String, "dm-1")

    completed = false
    dmConfig.actions[1].handler(dmConfig.actions[1], host) { completed = $0 }
    XCTAssertTrue(completed)
    XCTAssertEqual(events.last?["kind"] as? String, "star")
    XCTAssertEqual(events.last?["id"] as? String, "dm-1")

    // Channel row: single icon-only circular star/unstar action.
    let channelConfig = try XCTUnwrap(list.trailingSwipeActionsConfiguration(for: IndexPath(item: 0, section: 1)))
    XCTAssertFalse(channelConfig.performsFirstActionWithFullSwipe)
    XCTAssertEqual(channelConfig.actions.count, 1)
    XCTAssertNil(channelConfig.actions[0].title)
    XCTAssertNotNil(channelConfig.actions[0].image)
    XCTAssertEqual(channelConfig.actions[0].accessibilityLabel, "Unstar")

    completed = false
    channelConfig.actions[0].handler(channelConfig.actions[0], host) { completed = $0 }
    XCTAssertTrue(completed)
    XCTAssertEqual(events.last?["kind"] as? String, "star")
    XCTAssertEqual(events.last?["id"] as? String, "ch-1")
  }

  func testArtifactUrlPreviewNavigationPolicy() {
    let ticketEntry = URL(string: "https://preview.example.com/artifacts/t/tok123/index.html")!
    let ticketPrefix = ArtifactUrlPreviewController.ticketPrefix(for: ticketEntry)
    XCTAssertEqual(ticketPrefix, "/artifacts/t/tok123/")

    // Fallback prefix includes trailing slash so /foo does not match /foobar.
    let fallbackEntry = URL(string: "https://preview.example.com/foo/index.html")!
    let fallbackPrefix = ArtifactUrlPreviewController.ticketPrefix(for: fallbackEntry)
    XCTAssertEqual(fallbackPrefix, "/foo/")
    let origin = ArtifactUrlPreviewController.originKey(for: fallbackEntry)

    XCTAssertEqual(
      ArtifactUrlPreviewController.navigationDecision(
        target: URL(string: "https://preview.example.com/foo/sub.html")!,
        isMainFrame: true,
        navigationType: .other,
        allowedOrigin: origin,
        allowedPathPrefix: fallbackPrefix
      ),
      .allow
    )
    XCTAssertEqual(
      ArtifactUrlPreviewController.navigationDecision(
        target: URL(string: "https://preview.example.com/foobar/secret.html")!,
        isMainFrame: true,
        navigationType: .other,
        allowedOrigin: origin,
        allowedPathPrefix: fallbackPrefix
      ),
      .cancel
    )

    // External link clicks open in Safari; script-driven external navigations are cancelled.
    XCTAssertEqual(
      ArtifactUrlPreviewController.navigationDecision(
        target: URL(string: "https://external.example.org/docs")!,
        isMainFrame: true,
        navigationType: .linkActivated,
        allowedOrigin: origin,
        allowedPathPrefix: fallbackPrefix
      ),
      .openExternally
    )
    XCTAssertEqual(
      ArtifactUrlPreviewController.navigationDecision(
        target: URL(string: "https://external.example.org/docs")!,
        isMainFrame: true,
        navigationType: .other,
        allowedOrigin: origin,
        allowedPathPrefix: fallbackPrefix
      ),
      .cancel
    )

    // Subframes allow about:blank, about:srcdoc, and blob: URLs, while main frame cancels them.
    for subframeURL in [
      URL(string: "about:blank")!,
      URL(string: "about:srcdoc")!,
      URL(string: "blob:https://preview.example.com/abc")!,
    ] {
      XCTAssertEqual(
        ArtifactUrlPreviewController.navigationDecision(
          target: subframeURL,
          isMainFrame: false,
          navigationType: .other,
          allowedOrigin: origin,
          allowedPathPrefix: fallbackPrefix
        ),
        .allow
      )
      XCTAssertEqual(
        ArtifactUrlPreviewController.navigationDecision(
          target: subframeURL,
          isMainFrame: true,
          navigationType: .other,
          allowedOrigin: origin,
          allowedPathPrefix: fallbackPrefix
        ),
        .cancel
      )
    }
  }
}
